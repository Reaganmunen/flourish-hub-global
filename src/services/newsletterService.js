// src/services/newsletterService.js
// The brain of the newsletter system.
//
//   subscribe()      website sign-up  -> local table + Brevo list
//   createIssue()    gather what is new -> AI writes the copy -> HTML -> saved as a draft
//   sendIssue()      draft -> Brevo campaign -> sent to the whole list (or scheduled)
//   runDue()         called by the scheduler / cron endpoint: creates the digest and event
//                    spotlights when they are due, and sends them if autoSend is on
//
// Zoho (src/utils/mailer.js) is only used here to email the OWNER "a draft is ready to review".
const { query } = require('../config/db');
const config = require('../utils/config');
const eventModel = require('../models/eventModel');
const nl = require('../models/newsletterModel');
const brevo = require('../utils/brevo');
const ai = require('../utils/newsletterAI');
const tpl = require('../utils/newsletterTemplate');
const { sendMail } = require('../utils/mailer');

const DAY = 24 * 60 * 60 * 1000;
const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const absUrl = (u) => {
  if (!u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  return config.siteUrl() + (u.startsWith('/') ? u : '/' + u);
};
const plain = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, n) => plain(s).slice(0, n);

function localParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = {};
  f.formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    day: Number(p.day),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

function whenText(ev) {
  if (!ev.starts_at) return 'Ongoing';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: ev.timezone, weekday: 'short', day: 'numeric', month: 'long',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
    }).format(new Date(ev.starts_at));
  } catch (_) { return ''; }
}

function eventItem(ev) {
  const where = ev.format === 'online' ? 'Online' : ev.format === 'hybrid' ? [ev.location, 'also online'].filter(Boolean).join(' & ') : ev.location || '';
  return {
    id: `event:${ev.id}`,
    kicker: ev.kind === 'campaign' ? 'Campaign' : 'Event',
    title: ev.title,
    url: `${config.siteUrl()}/event.html?slug=${encodeURIComponent(ev.slug)}`,
    text: clip(ev.summary || ev.description, 400),
    imageUrl: absUrl(ev.image_url),
    when: whenText(ev),
    where,
    cta: ev.cta_label || 'See the details',
  };
}

// ---------------------------------------------------------------------------
// gathering content
// ---------------------------------------------------------------------------
async function gatherDigest(since, settings) {
  const [posts, pods, books, evRows] = await Promise.all([
    query(
      `SELECT p.id, p.title, p.slug, p.excerpt, p.is_premium, m.file_url AS image_url
       FROM posts p LEFT JOIN media_library m ON m.id = p.featured_image_id
       WHERE p.status = 'published' AND p.published_at > $1 AND p.published_at <= now()
       ORDER BY p.published_at DESC LIMIT 4`, [since]),
    query(
      `SELECT p.id, p.title, p.slug, p.description, p.type, p.duration_seconds, m.file_url AS image_url
       FROM podcasts p LEFT JOIN media_library m ON m.id = p.thumbnail_id
       WHERE p.status = 'published' AND p.published_at > $1 AND p.published_at <= now()
       ORDER BY p.published_at DESC LIMIT 3`, [since]),
    query(
      `SELECT b.id, b.title, b.slug, b.subtitle, b.description, m.file_url AS image_url
       FROM books b LEFT JOIN media_library m ON m.id = b.cover_image_id
       WHERE b.status = 'published' AND b.published_at > $1 AND b.published_at <= now()
       ORDER BY b.published_at DESC LIMIT 2`, [since]),
    eventModel.list({ scope: 'upcoming', publicOnly: true, pageSize: 20 }),
  ]);

  const horizon = Date.now() + (Number(settings.eventsAheadDays) || 30) * DAY;
  const events = evRows
    .filter((e) => e.status === 'published' && (!e.starts_at || new Date(e.starts_at).getTime() <= horizon))
    .slice(0, 4);
  const newEvents = events.filter((e) => new Date(e.created_at) > since).length;

  const site = config.siteUrl();
  const sections = {
    posts: {
      key: 'posts', title: 'Fresh reading',
      items: posts.rows.map((r) => ({
        id: `post:${r.id}`, kicker: r.is_premium ? "Members' article" : 'Article', title: r.title,
        url: `${site}/article.html?slug=${encodeURIComponent(r.slug)}`, text: clip(r.excerpt, 400),
        imageUrl: absUrl(r.image_url), cta: 'Read more',
      })),
    },
    podcasts: {
      key: 'podcasts', title: 'Listen in',
      items: pods.rows.map((r) => {
        const mins = r.duration_seconds ? ` \u00b7 ${Math.max(1, Math.round(r.duration_seconds / 60))} min` : '';
        const video = r.type === 'video';
        return {
          id: `podcast:${r.id}`, kicker: (video ? 'Video' : 'Episode') + mins, title: r.title,
          url: `${site}/podcast.html?slug=${encodeURIComponent(r.slug)}`, text: clip(r.description, 400),
          imageUrl: absUrl(r.image_url), cta: video ? 'Watch now' : 'Listen now',
        };
      }),
    },
    events: { key: 'events', title: 'Come along', items: events.map(eventItem) },
    books: {
      key: 'books', title: 'On the shelf',
      items: books.rows.map((r) => ({
        id: `book:${r.id}`, kicker: 'New book', title: r.title,
        url: `${site}/book.html?slug=${encodeURIComponent(r.slug)}`,
        text: clip([r.subtitle, r.description].filter(Boolean).join('. '), 400),
        imageUrl: absUrl(r.image_url), cta: 'Take a look',
      })),
    },
  };

  // Rotate which kind of content leads, so consecutive issues don't look the same.
  const orders = [['posts', 'podcasts', 'events', 'books'], ['podcasts', 'posts', 'events', 'books'], ['events', 'posts', 'podcasts', 'books']];
  const order = orders[(await nl.nextEditionNumber()) % orders.length];

  return {
    since: since.toISOString(),
    newCount: posts.rows.length + pods.rows.length + books.rows.length + newEvents,
    sections: order.map((k) => sections[k]).filter((s) => s.items.length),
  };
}

// ---------------------------------------------------------------------------
// creating issues
// ---------------------------------------------------------------------------
function renderIssue(issue, copy) {
  return tpl.render({
    number: issue.edition_number, kind: issue.kind, themeId: issue.theme, content: issue.content, copy,
  });
}

async function notifyReview(issue, note) {
  const to = process.env.NEWSLETTER_REVIEW_TO || process.env.ORDER_NOTIFY_TO || process.env.ENQUIRY_NOTIFY_TO;
  if (!to) return false;
  const url = `${config.siteUrl()}/admin/newsletters.html`;
  return sendMail({
    to,
    subject: `Newsletter ready to review: ${issue.subject}`,
    text: `${note ? note + '\n\n' : ''}A new newsletter draft is ready.\n\nSubject: ${issue.subject}\n\nReview, edit and send it here: ${url}`,
    html: `<p>${note ? `<strong>${String(note).replace(/</g, '&lt;')}</strong><br><br>` : ''}A new newsletter draft is ready.</p><p><strong>${String(issue.subject).replace(/</g, '&lt;')}</strong></p><p><a href="${url}">Review, edit and send it</a></p>`,
  });
}

/**
 * kind: 'digest' | 'event_spotlight'
 * trigger: 'auto' (scheduler: skips quietly when empty, may auto-send) | 'manual' (admin button: throws if empty)
 */
async function createIssue({ kind = 'digest', periodKey, eventId, sinceDays, trigger = 'manual' }) {
  const settings = await nl.getSettings();
  const number = await nl.nextEditionNumber();
  let content;

  if (kind === 'event_spotlight') {
    const ev = await eventModel.findById(eventId);
    if (!ev || ev.status !== 'published') throw httpError(400, 'Choose a published event or campaign.');
    content = { newCount: 1, sections: [{ key: 'events', title: 'Come along', items: [eventItem(ev)] }] };
  } else {
    let since;
    if (sinceDays) since = new Date(Date.now() - Number(sinceDays) * DAY);
    else {
      const last = await nl.lastRealDigest();
      since = last ? new Date(last.created_at) : new Date(Date.now() - 30 * DAY);
    }
    content = await gatherDigest(since, settings);
    if (!content.newCount) {
      if (trigger === 'auto') {
        await nl.insertIssue({ periodKey, kind, status: 'skipped', error: 'Nothing new to include this time' });
        return { skipped: true, reason: 'nothing new' };
      }
      throw httpError(400, 'Nothing new has been published in that period, so there is nothing to put in a digest.');
    }
  }

  const copy = await ai.writeCopy({ kind, number, content });
  const theme = tpl.pickTheme(number).id;
  const draft = { edition_number: number, kind, theme, content };
  const issue = await nl.insertIssue({
    periodKey: periodKey || `manual:${Date.now()}`,
    kind, status: 'draft', editionNumber: number, editionName: copy.edition_name, theme,
    subject: copy.subject, preheader: copy.preheader, html: renderIssue(draft, copy), content, copy,
  });
  if (!issue) return { skipped: true, reason: 'already created' };

  if (trigger === 'auto') {
    if (settings.autoSend && brevo.configured()) {
      try { await sendIssue({ id: issue.id }); }
      catch (err) { console.error('Auto-send failed:', err.message); await notifyReview(issue, `Automatic send failed (${err.message}). The draft is saved.`); }
    } else {
      await notifyReview(issue, !brevo.configured() ? 'Brevo is not configured yet, so nothing was sent.' : '');
    }
  }
  return { issue: await nl.findById(issue.id) };
}

/** Owner edited the words: keep the items, re-render the HTML. */
async function editIssue(id, edits) {
  const issue = await nl.findById(id);
  if (!issue) throw httpError(404, 'Newsletter not found');
  if (!['draft', 'failed'].includes(issue.status)) throw httpError(409, 'Only drafts can be edited.');
  const copy = { ...issue.copy };
  const text = (v, max) => String(v).trim().slice(0, max);
  if (edits.subject !== undefined) copy.subject = text(edits.subject, 150);
  if (edits.preheader !== undefined) copy.preheader = text(edits.preheader, 200);
  if (edits.edition_name !== undefined) copy.edition_name = text(edits.edition_name, 60);
  if (edits.opening !== undefined) copy.opening = String(edits.opening).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).slice(0, 4);
  if (edits.reflection !== undefined) copy.reflection = text(edits.reflection, 400);
  if (edits.micro_practice !== undefined) copy.micro_practice = text(edits.micro_practice, 400);
  if (edits.closing !== undefined) copy.closing = text(edits.closing, 250);
  return nl.update(id, {
    copy, subject: copy.subject, preheader: copy.preheader, editionName: copy.edition_name, html: renderIssue(issue, copy),
  });
}

/** Ask the AI for a fresh take on the same content. */
async function regenerateIssue(id) {
  const issue = await nl.findById(id);
  if (!issue) throw httpError(404, 'Newsletter not found');
  if (!['draft', 'failed'].includes(issue.status)) throw httpError(409, 'Only drafts can be rewritten.');
  const copy = await ai.writeCopy({ kind: issue.kind, number: issue.edition_number + 1, content: issue.content });
  return nl.update(id, {
    copy, subject: copy.subject, preheader: copy.preheader, editionName: copy.edition_name, html: renderIssue(issue, copy),
  });
}

// ---------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------
async function ensureCampaign(issue, scheduledAt) {
  const fields = {
    name: `FH #${issue.id} ${issue.subject}`.slice(0, 120),
    subject: issue.subject, preheader: issue.preheader, html: issue.html, scheduledAt,
  };
  if (issue.brevo_campaign_id) {
    await brevo.updateCampaign(issue.brevo_campaign_id, fields);
    return issue.brevo_campaign_id;
  }
  const campaignId = await brevo.createCampaign(fields);
  await nl.update(issue.id, { brevoCampaignId: campaignId });
  return campaignId;
}

async function sendTest(id, emails) {
  if (!brevo.configured()) throw httpError(503, 'Brevo is not configured (BREVO_API_KEY / BREVO_LIST_ID).');
  const issue = await nl.findById(id);
  if (!issue) throw httpError(404, 'Newsletter not found');
  if (!['draft', 'failed'].includes(issue.status)) throw httpError(409, 'Test emails can only be sent for drafts.');
  const campaignId = await ensureCampaign(issue);
  await brevo.sendTest(campaignId, emails);
  return { sentTo: emails };
}

async function sendIssue({ id, scheduledAt }) {
  const claimed = await nl.claimForSending(id);
  if (!claimed) throw httpError(409, 'This newsletter has already been sent, or is being sent.');
  try {
    if (!brevo.configured()) throw new Error('Brevo is not configured (BREVO_API_KEY / BREVO_LIST_ID).');
    const when = scheduledAt && new Date(scheduledAt).getTime() > Date.now() + 2 * 60 * 1000 ? new Date(scheduledAt) : null;
    const campaignId = await ensureCampaign(claimed, when);
    if (!when) await brevo.sendNow(campaignId);
    return await nl.update(id, {
      status: when ? 'scheduled' : 'sent', sentAt: when ? null : new Date(), scheduledAt: when, error: null,
    });
  } catch (err) {
    await nl.update(id, { status: 'failed', error: String(err.message).slice(0, 500) });
    throw err;
  }
}

/** Pull delivery stats from Brevo. Also marks a scheduled issue as sent once Brevo has sent it. */
async function refreshStats(id) {
  const issue = await nl.findById(id);
  if (!issue || !issue.brevo_campaign_id) throw httpError(404, 'This newsletter has not been sent yet.');
  const stats = await brevo.getCampaignStats(issue.brevo_campaign_id);
  const patch = { stats };
  if (issue.status === 'scheduled' && stats.status === 'sent') { patch.status = 'sent'; patch.sentAt = issue.scheduled_at || new Date(); }
  return nl.update(id, patch);
}

// ---------------------------------------------------------------------------
// subscribers
// ---------------------------------------------------------------------------
async function subscribe({ email, name, source = 'website' }) {
  const firstName = String(name || '').trim().split(/\s+/)[0] || null;
  const prior = await nl.getSubscriber(email);
  await nl.upsertSubscriber({ email, firstName, source });
  if (!brevo.configured()) return { synced: false };
  try {
    await brevo.upsertContact({ email, firstName, resubscribe: !!prior && prior.status !== 'subscribed' });
    await nl.markSynced(email);
    return { synced: true };
  } catch (err) {
    console.error(`Brevo sync failed for ${email}:`, err.message);
    await nl.markSynced(email, String(err.message).slice(0, 300));
    return { synced: false };
  }
}

/** Brevo marketing webhook -> keep our mirror in step (unsubscribes, bounces, spam complaints). */
async function handleBrevoEvent({ event, email }) {
  if (!email) return;
  const map = {
    unsubscribe: 'unsubscribed', unsubscribed: 'unsubscribed',
    hardBounce: 'bounced', hard_bounce: 'bounced', blocked: 'bounced',
    spam: 'complained', complaint: 'complained',
  };
  const status = map[event];
  if (status) await nl.setSubscriberStatus(String(email).toLowerCase(), status);
}

/** One-off: pull in earlier website newsletter sign-ups and push everyone not yet in Brevo. */
async function backfill() {
  if (!brevo.configured()) throw httpError(503, 'Brevo is not configured (BREVO_API_KEY / BREVO_LIST_ID).');
  const legacy = await nl.legacySignups();
  for (const s of legacy) await nl.insertSubscriberIfAbsent({ email: s.email, firstName: s.first_name, source: 'legacy-enquiry' });
  const pending = await nl.unsyncedSubscribers();
  let pushed = 0;
  for (let i = 0; i < pending.length; i += 500) {
    const chunk = pending.slice(i, i + 500);
    await brevo.importContacts(chunk.map((c) => ({ email: c.email, firstName: c.first_name })));
    await nl.markManySynced(chunk.map((c) => c.email));
    pushed += chunk.length;
  }
  return { foundInEnquiries: legacy.length, pushedToBrevo: pushed };
}

// ---------------------------------------------------------------------------
// the automatic part
// ---------------------------------------------------------------------------
function digestDueKey(s, now, last) {
  const lp = localParts(now, s.timezone);
  if (lp.hour < Number(s.hour)) return null;
  const minGapDays = { weekly: 5, biweekly: 12, monthly: 25 }[s.cadence] || 5;
  if (last && (now - new Date(last.created_at)) / DAY < minGapDays) return null;
  const dayMatches = s.cadence === 'monthly' ? lp.day === Number(s.dayOfMonth) : lp.weekday === Number(s.weekday);
  return dayMatches ? `digest:${lp.date}` : null;
}

let running = false;
/** Safe to call as often as you like (scheduler every 10 min, or an external cron). */
async function runDue() {
  if (running) return { skipped: 'already running' };
  running = true;
  const log = [];
  try {
    const s = await nl.getSettings();
    if (!s.enabled) return { skipped: 'automation is switched off' };
    const now = new Date();

    const key = digestDueKey(s, now, await nl.lastRealDigest());
    if (key && !(await nl.hasKey(key))) {
      const r = await createIssue({ kind: 'digest', periodKey: key, trigger: 'auto' });
      log.push({ digest: key, ...(r.skipped ? { skipped: r.reason } : { issueId: r.issue.id, status: r.issue.status }) });
    }

    if (s.eventSpotlight && localParts(now, s.timezone).hour >= Number(s.hour)) {
      const { rows } = await query(
        `SELECT id FROM events
         WHERE status = 'published' AND kind = 'event' AND starts_at > now()
           AND starts_at <= now() + make_interval(days => $1::int)
         ORDER BY starts_at`, [Number(s.spotlightDaysAhead) || 7]);
      for (const ev of rows) {
        const evKey = `event:${ev.id}`;
        if (await nl.hasKey(evKey)) continue;
        const r = await createIssue({ kind: 'event_spotlight', periodKey: evKey, eventId: ev.id, trigger: 'auto' });
        log.push({ spotlight: evKey, ...(r.skipped ? { skipped: r.reason } : { issueId: r.issue.id, status: r.issue.status }) });
      }
    }

    // Scheduled sends: once their time has passed, ask Brevo and flip them to "sent".
    const { rows: due } = await query(
      `SELECT id FROM newsletters WHERE status = 'scheduled' AND scheduled_at < now() - interval '5 minutes'`);
    for (const d of due) { try { await refreshStats(d.id); } catch (err) { console.error('Stats refresh failed:', err.message); } }

    return { ran: true, log };
  } catch (err) {
    console.error('Newsletter runDue failed:', err);
    return { error: err.message, log };
  } finally {
    running = false;
  }
}

module.exports = {
  subscribe, handleBrevoEvent, backfill,
  createIssue, editIssue, regenerateIssue, sendTest, sendIssue, refreshStats, runDue,
};
