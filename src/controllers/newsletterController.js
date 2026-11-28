// src/controllers/newsletterController.js
const crypto = require('crypto');
const nl = require('../models/newsletterModel');
const service = require('../services/newsletterService');
const brevo = require('../utils/brevo');
const ai = require('../utils/newsletterAI');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

async function list(req, res) {
  const [newsletters, subscribers, settings] = await Promise.all([
    nl.list({ page: Math.max(Number(req.query.page) || 1, 1), pageSize: 30 }),
    nl.subscriberCounts(),
    nl.getSettings(),
  ]);
  res.json({
    newsletters, subscribers, settings,
    brevoConfigured: brevo.configured(),
    aiConfigured: ai.configured(),
  });
}

async function get(req, res) {
  const issue = await nl.findById(req.params.id);
  if (!issue) return res.status(404).json({ error: 'Newsletter not found' });
  res.json({ newsletter: issue });
}

async function generate(req, res) {
  const kind = req.body.kind === 'event_spotlight' ? 'event_spotlight' : 'digest';
  const result = await service.createIssue({
    kind, trigger: 'manual',
    eventId: Number(req.body.eventId) || undefined,
    sinceDays: Math.min(Math.max(Number(req.body.sinceDays) || 14, 1), 120),
  });
  res.status(201).json({ newsletter: result.issue });
}

async function edit(req, res) {
  res.json({ newsletter: await service.editIssue(req.params.id, req.body || {}) });
}

async function regenerate(req, res) {
  res.json({ newsletter: await service.regenerateIssue(req.params.id) });
}

async function test(req, res) {
  const emails = [].concat(req.body.emails || req.body.email || [])
    .map((e) => String(e).trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)).slice(0, 5);
  if (!emails.length) return res.status(400).json({ error: 'Enter at least one valid email address.' });
  res.json(await service.sendTest(req.params.id, emails));
}

async function send(req, res) {
  const scheduledAt = req.body.scheduledAt ? new Date(req.body.scheduledAt) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) return res.status(400).json({ error: 'That date is not valid.' });
  res.json({ newsletter: await service.sendIssue({ id: req.params.id, scheduledAt }) });
}

async function stats(req, res) {
  res.json({ newsletter: await service.refreshStats(req.params.id) });
}

async function remove(req, res) {
  const gone = await nl.removeIfUnsent(req.params.id);
  if (!gone) return res.status(409).json({ error: 'Only drafts, failed and skipped issues can be deleted.' });
  res.json({ message: 'Deleted' });
}

async function getSettings(req, res) {
  res.json({ settings: await nl.getSettings() });
}

async function saveSettings(req, res) {
  const b = req.body || {};
  const patch = {};
  const bool = (k) => { if (b[k] !== undefined) patch[k] = !!b[k]; };
  const int = (k, min, max) => { if (b[k] !== undefined) patch[k] = Math.min(Math.max(parseInt(b[k], 10) || 0, min), max); };
  bool('enabled'); bool('autoSend'); bool('eventSpotlight');
  int('weekday', 0, 6); int('dayOfMonth', 1, 28); int('hour', 0, 23);
  int('spotlightDaysAhead', 1, 30); int('eventsAheadDays', 7, 120);
  if (['weekly', 'biweekly', 'monthly'].includes(b.cadence)) patch.cadence = b.cadence;
  if (b.timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); patch.timezone = String(b.timezone); }
    catch (_) { return res.status(400).json({ error: 'Unknown time zone.' }); }
  }
  res.json({ settings: await nl.saveSettings(patch) });
}

async function backfill(req, res) {
  res.json(await service.backfill());
}

/** External cron hook: POST /api/newsletters/cron with header  x-cron-secret: <CRON_SECRET> */
async function cron(req, res) {
  if (!process.env.CRON_SECRET) return res.status(503).json({ error: 'CRON_SECRET is not set on the server.' });
  if (!safeEqual(req.headers['x-cron-secret'], process.env.CRON_SECRET)) return res.status(401).json({ error: 'Bad secret' });
  res.json(await service.runDue());
}

/** Brevo marketing webhook: POST /api/webhooks/brevo?token=<BREVO_WEBHOOK_SECRET> (events: unsubscribed, hard bounce, spam). */
async function brevoWebhook(req, res) {
  if (!process.env.BREVO_WEBHOOK_SECRET || !safeEqual(req.query.token, process.env.BREVO_WEBHOOK_SECRET)) {
    return res.status(401).json({ error: 'Bad token' });
  }
  const events = Array.isArray(req.body) ? req.body : [req.body];
  for (const e of events) {
    try { await service.handleBrevoEvent({ event: e && e.event, email: e && e.email }); }
    catch (err) { console.error('Brevo webhook event failed:', err.message); }
  }
  res.json({ ok: true });
}

module.exports = { list, get, generate, edit, regenerate, test, send, stats, remove, getSettings, saveSettings, backfill, cron, brevoWebhook };
