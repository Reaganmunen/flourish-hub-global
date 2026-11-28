// src/services/newsletterScheduler.js
// Wakes up every 10 minutes and asks the newsletter service "is anything due?".
// The service is idempotent (unique period keys), so running this on two instances,
// or also hitting POST /api/newsletters/cron from an outside cron, is harmless.
//
// On hosts that put the app to sleep (free tiers), the in-process timer can't fire while
// asleep - point a free external cron (cron-job.org, GitHub Actions, Render cron job) at
// POST /api/newsletters/cron every 15-30 minutes instead. See NEWSLETTER.md.
const service = require('./newsletterService');

const EVERY_MS = 10 * 60 * 1000;
let started = false;

function start() {
  if (started) return;
  started = true;
  const tick = () => service.runDue().catch((err) => console.error('Newsletter tick failed:', err));
  setTimeout(tick, 60 * 1000).unref();          // first check a minute after boot
  setInterval(tick, EVERY_MS).unref();
  console.log('Newsletter scheduler started (checks every 10 minutes).');
}

module.exports = { start };
