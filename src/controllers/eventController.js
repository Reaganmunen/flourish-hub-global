// src/controllers/eventController.js
const slugify = require('slugify');
const eventModel = require('../models/eventModel');
const mediaModel = require('../models/mediaModel');

const KINDS = ['event', 'campaign'];
const STATUSES = ['draft', 'published', 'cancelled'];
const FORMATS = ['in_person', 'online', 'hybrid'];
const TABS = ['upcoming', 'drafts', 'past'];

const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
// Registration links: a full web address, a mailto: link, or a path on this site.
// Anything else (javascript:, data:, //evil.com) is refused.
const LINK_RE = /^(https?:\/\/|mailto:|\/(?!\/))/i;

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function validTimezone(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch (_) { return false; }
}

/**
 * Checks and cleans the fields that were sent. Returns { data } or { error }.
 * `existing` is the current row on updates, so rules that depend on several fields
 * (an event needs a start; the end can't be before the start) see the final result.
 */
function normalise(body, existing) {
  const has = (key) => body[key] !== undefined;
  const d = {};

  if (has('title')) {
    d.title = clip(body.title, 160);
    if (!d.title) return { error: 'Add a title so visitors know what this is.' };
  }
  if (has('kind')) {
    if (!KINDS.includes(body.kind)) return { error: 'Choose whether this is an event or a campaign.' };
    d.kind = body.kind;
  }
  if (has('status')) {
    if (!STATUSES.includes(body.status)) return { error: 'Choose Draft, Published or Cancelled.' };
    d.status = body.status;
  }
  if (has('format')) {
    if (!FORMATS.includes(body.format)) return { error: 'Choose in person, online or both.' };
    d.format = body.format;
  }
  if (has('timezone')) {
    d.timezone = clip(body.timezone, 60);
    if (!validTimezone(d.timezone)) return { error: 'That time zone is not recognised. Pick one from the list.' };
  }

  for (const [key, label] of [['startsAtLocal', 'start'], ['endsAtLocal', 'end']]) {
    if (!has(key)) continue;
    const value = String(body[key] || '').trim();
    if (value && !LOCAL_RE.test(value)) return { error: `The ${label} date and time are not valid. Pick them again.` };
    d[key] = value || null;
  }

  if (has('summary')) d.summary = clip(body.summary, 280);
  if (has('description')) d.description = clip(body.description, 8000);
  if (has('location')) d.location = clip(body.location, 200);
  if (has('priceLabel')) d.priceLabel = clip(body.priceLabel, 60);
  if (has('ctaLabel')) d.ctaLabel = clip(body.ctaLabel, 40);
  if (has('announceText')) d.announceText = clip(body.announceText, 140);
  if (has('ctaUrl')) {
    d.ctaUrl = clip(body.ctaUrl, 500);
    if (d.ctaUrl && !LINK_RE.test(d.ctaUrl)) {
      return { error: 'The registration link must start with https://, or be a path on this site such as /contact.html.' };
    }
  }
  if (has('isFeatured')) d.isFeatured = !!body.isFeatured;
  if (has('announce')) d.announce = !!body.announce;
  if (has('featuredImageId')) d.featuredImageId = body.featuredImageId || null;

  // Rules that need the final values.
  const kind = d.kind ?? existing?.kind ?? 'event';
  const startLocal = has('startsAtLocal') ? d.startsAtLocal : existing?.starts_local;
  const endLocal = has('endsAtLocal') ? d.endsAtLocal : existing?.ends_local;
  if (kind === 'event' && !startLocal) return { error: 'Add a start date and time for this event.' };
  if (startLocal && endLocal && endLocal < startLocal) return { error: 'The end must be after the start.' };

  return { data: d };
}

async function checkPoster(featuredImageId) {
  if (!featuredImageId) return null;
  const media = await mediaModel.findById(featuredImageId);
  if (!media) return 'That poster is not in the media library. Upload it again.';
  if (media.file_type !== 'image') return 'The poster must be an image.';
  return null;
}

async function uniqueSlug(base, ignoreId) {
  const root = slugify(base || '', { lower: true, strict: true }) || 'event';
  let slug = root;
  let n = 1;
  while (await eventModel.slugTaken(slug, ignoreId)) { n += 1; slug = `${root}-${n}`; }
  return slug;
}

// ---------------- Public ----------------

async function listPublic(req, res) {
  const { when, kind, page, pageSize } = req.query;
  const events = await eventModel.list({
    scope: when === 'past' ? 'past' : 'upcoming',
    kind: KINDS.includes(kind) ? kind : undefined,
    publicOnly: true,
    page: Math.max(Number(page) || 1, 1),
    pageSize: Math.min(Number(pageSize) || 20, 50),
  });
  res.json({ events });
}

async function getPublicBySlug(req, res) {
  const event = await eventModel.findBySlug(req.params.slug);
  if (!event || event.status === 'draft') return res.status(404).json({ error: 'Event not found' });
  res.json({ event });
}

/** The item for the announcement bar shown across the site, or null. */
async function getAnnouncement(req, res) {
  const event = await eventModel.findAnnouncement();
  // The bar appears on every page, so let the browser and any CDN reuse the answer briefly.
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ event });
}

// ---------------- Admin ----------------

async function list(req, res) {
  const { tab, page, pageSize } = req.query;
  const [events, counts] = await Promise.all([
    eventModel.list({
      scope: TABS.includes(tab) ? tab : 'upcoming',
      page: Math.max(Number(page) || 1, 1),
      pageSize: Math.min(Number(pageSize) || 30, 100),
    }),
    eventModel.counts(),
  ]);
  res.json({ events, counts });
}

async function getById(req, res) {
  const event = await eventModel.findById(req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found' });
  res.json({ event });
}

async function create(req, res) {
  const { data, error } = normalise({ kind: 'event', ...req.body });
  if (error) return res.status(400).json({ error });
  if (!data.title) return res.status(400).json({ error: 'Add a title so visitors know what this is.' });

  const posterError = await checkPoster(data.featuredImageId);
  if (posterError) return res.status(400).json({ error: posterError });

  data.slug = await uniqueSlug(req.body.slug || data.title);
  const event = await eventModel.create(data);
  res.status(201).json({ event });
}

async function update(req, res) {
  const existing = await eventModel.findById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Event not found' });

  const { data, error } = normalise(req.body, existing);
  if (error) return res.status(400).json({ error });

  const posterError = await checkPoster(data.featuredImageId);
  if (posterError) return res.status(400).json({ error: posterError });

  // A blank slug means "leave it as it is"; a changed one must stay unique.
  const requested = clip(req.body.slug, 160);
  if (requested) data.slug = await uniqueSlug(requested, existing.id);

  const event = await eventModel.update(existing.id, data);
  res.json({ event });
}

async function remove(req, res) {
  const event = await eventModel.remove(req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found' });
  res.json({ message: 'Deleted' });
}

module.exports = { listPublic, getPublicBySlug, getAnnouncement, list, getById, create, update, remove };
