// src/models/newsletterModel.js
// Issues, subscribers and automation settings.
const { query } = require('../config/db');

// ---- settings --------------------------------------------------------------
const DEFAULT_SETTINGS = {
  enabled: false,            // master switch for the automatic digest + event spotlights
  autoSend: false,           // false = create a draft and email the owner to approve; true = send straight away
  cadence: 'weekly',         // weekly | biweekly | monthly
  weekday: 5,                // 0 = Sunday ... 6 = Saturday (weekly / biweekly)
  dayOfMonth: 1,             // 1-28 (monthly)
  hour: 9,                   // local hour (0-23) the digest becomes due
  timezone: 'Africa/Nairobi',
  eventSpotlight: true,      // auto-announce an event shortly before it starts
  spotlightDaysAhead: 7,
  eventsAheadDays: 30,       // how far ahead the digest's "coming up" section looks
};

async function getSettings() {
  const { rows } = await query('SELECT key, value FROM newsletter_settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) out[r.key] = r.value;
  return out;
}

async function saveSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    await query(
      `INSERT INTO newsletter_settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)]
    );
  }
  return getSettings();
}

// ---- issues ----------------------------------------------------------------
async function insertIssue(d) {
  const { rows } = await query(
    `INSERT INTO newsletters
       (period_key, kind, status, edition_number, edition_name, theme, subject, preheader, html, content, copy, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12)
     ON CONFLICT (period_key) DO NOTHING
     RETURNING *`,
    [d.periodKey, d.kind || 'digest', d.status || 'draft', d.editionNumber || null, d.editionName || null,
      d.theme || null, d.subject || null, d.preheader || null, d.html || null,
      JSON.stringify(d.content || {}), JSON.stringify(d.copy || {}), d.error || null]
  );
  return rows[0] || null; // null = this period_key already exists
}

async function findById(id) {
  const { rows } = await query('SELECT * FROM newsletters WHERE id = $1', [id]);
  return rows[0] || null;
}

async function list({ page = 1, pageSize = 20 } = {}) {
  const { rows } = await query(
    `SELECT id, kind, status, edition_number, edition_name, subject, brevo_campaign_id,
            scheduled_at, sent_at, stats, error, created_at
     FROM newsletters ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize]
  );
  return rows;
}

const COLS = {
  subject: 'subject', preheader: 'preheader', html: 'html', copy: 'copy', content: 'content',
  editionName: 'edition_name', theme: 'theme', status: 'status', error: 'error',
  brevoCampaignId: 'brevo_campaign_id', scheduledAt: 'scheduled_at', sentAt: 'sent_at', stats: 'stats',
};
const JSON_COLS = new Set(['copy', 'content', 'stats']);

async function update(id, patch) {
  const sets = [];
  const params = [];
  for (const [k, col] of Object.entries(COLS)) {
    if (patch[k] === undefined) continue;
    params.push(JSON_COLS.has(k) && patch[k] !== null ? JSON.stringify(patch[k]) : patch[k]);
    sets.push(`${col} = $${params.length}${JSON_COLS.has(k) ? '::jsonb' : ''}`);
  }
  if (!sets.length) return findById(id);
  params.push(id);
  const { rows } = await query(
    `UPDATE newsletters SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
    params
  );
  return rows[0] || null;
}

/** Atomically claim an issue for sending. Returns the row, or null if someone else has it / it is not sendable. */
async function claimForSending(id) {
  const { rows } = await query(
    `UPDATE newsletters SET status = 'sending', error = NULL, updated_at = now()
     WHERE id = $1 AND status IN ('draft', 'failed') RETURNING *`,
    [id]
  );
  return rows[0] || null;
}

async function removeIfUnsent(id) {
  const { rows } = await query(
    `DELETE FROM newsletters WHERE id = $1 AND status IN ('draft', 'failed', 'skipped') RETURNING id`,
    [id]
  );
  return rows[0] || null;
}

async function nextEditionNumber() {
  const { rows } = await query(
    `SELECT COALESCE(MAX(edition_number), 0) + 1 AS n FROM newsletters WHERE status <> 'skipped'`
  );
  return rows[0].n;
}

/** Last digest that actually went out or is waiting (not skipped/failed): defines "what's new since". */
async function lastRealDigest() {
  const { rows } = await query(
    `SELECT * FROM newsletters WHERE kind = 'digest' AND status IN ('draft','scheduled','sending','sent')
     ORDER BY created_at DESC LIMIT 1`
  );
  return rows[0] || null;
}

async function hasKey(periodKey) {
  const { rows } = await query('SELECT 1 FROM newsletters WHERE period_key = $1', [periodKey]);
  return rows.length > 0;
}

// ---- subscribers -----------------------------------------------------------
async function upsertSubscriber({ email, firstName, source }) {
  const { rows } = await query(
    `INSERT INTO newsletter_subscribers (email, first_name, source)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET
       first_name      = COALESCE(EXCLUDED.first_name, newsletter_subscribers.first_name),
       status          = 'subscribed',
       unsubscribed_at = NULL,
       updated_at      = now()
     RETURNING *`,
    [email, firstName || null, source || 'website']
  );
  return rows[0];
}

/** Back-fill helper: adds the person only if we have never seen them (never resubscribes anyone). */
async function insertSubscriberIfAbsent({ email, firstName, source }) {
  await query(
    `INSERT INTO newsletter_subscribers (email, first_name, source) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING`,
    [email, firstName || null, source || 'legacy-enquiry']
  );
}

async function getSubscriber(email) {
  const { rows } = await query('SELECT * FROM newsletter_subscribers WHERE email = $1', [email]);
  return rows[0] || null;
}

async function markSynced(email, error = null) {
  await query(
    `UPDATE newsletter_subscribers SET brevo_synced_at = CASE WHEN $2::text IS NULL THEN now() ELSE brevo_synced_at END,
            sync_error = $2, updated_at = now() WHERE email = $1`,
    [email, error]
  );
}

async function setSubscriberStatus(email, status) {
  await query(
    `UPDATE newsletter_subscribers
     SET status = $2, unsubscribed_at = CASE WHEN $2 = 'subscribed' THEN NULL ELSE now() END, updated_at = now()
     WHERE email = $1`,
    [email, status]
  );
}

async function subscriberCounts() {
  const { rows } = await query(
    `SELECT status, COUNT(*)::int AS n FROM newsletter_subscribers GROUP BY status`
  );
  const out = { subscribed: 0, unsubscribed: 0, bounced: 0, complained: 0 };
  rows.forEach((r) => { out[r.status] = r.n; });
  const { rows: pending } = await query(
    `SELECT COUNT(*)::int AS n FROM newsletter_subscribers WHERE status = 'subscribed' AND brevo_synced_at IS NULL`
  );
  out.notSynced = pending[0].n;
  return out;
}

/** Everyone who ticked the website newsletter box before this system existed. */
async function legacySignups() {
  const { rows } = await query(
    `SELECT DISTINCT ON (lower(email)) lower(email) AS email, NULLIF(split_part(COALESCE(name, ''), ' ', 1), '') AS first_name
     FROM enquiries WHERE source = 'newsletter' AND email IS NOT NULL
     ORDER BY lower(email), created_at DESC`
  );
  return rows;
}

async function unsyncedSubscribers() {
  const { rows } = await query(
    `SELECT email, first_name FROM newsletter_subscribers WHERE status = 'subscribed' AND brevo_synced_at IS NULL`
  );
  return rows;
}

async function markManySynced(emails) {
  if (!emails.length) return;
  await query(
    `UPDATE newsletter_subscribers SET brevo_synced_at = now(), sync_error = NULL WHERE email = ANY($1::text[])`,
    [emails]
  );
}

module.exports = {
  DEFAULT_SETTINGS, getSettings, saveSettings,
  insertIssue, findById, list, update, claimForSending, removeIfUnsent, nextEditionNumber, lastRealDigest, hasKey,
  upsertSubscriber, insertSubscriberIfAbsent, getSubscriber, markSynced, setSubscriberStatus, subscriberCounts,
  legacySignups, unsyncedSubscribers, markManySynced,
};
