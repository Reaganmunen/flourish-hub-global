// src/controllers/podcastController.js
const slugify = require('slugify');
const podcastModel = require('../models/podcastModel');
const taxonomyModel = require('../models/taxonomyModel');
const mediaModel = require('../models/mediaModel');
const storage = require('../utils/storage');

/** Turn a pasted YouTube / Vimeo / Spotify link into its embeddable player URL (or null). */
function toEmbedUrl(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{6,20})/) || [])[1];
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'youtu.be') { const id = u.pathname.slice(1).split('/')[0]; return id ? `https://www.youtube-nocookie.com/embed/${id}` : null; }
  if (host === 'vimeo.com') { const id = (u.pathname.match(/\/(\d{5,12})/) || [])[1]; return id ? `https://player.vimeo.com/video/${id}` : null; }
  if (host === 'open.spotify.com') {
    const m = u.pathname.match(/\/(episode|show)\/([A-Za-z0-9]+)/);
    return m ? `https://open.spotify.com/embed/${m[1]}/${m[2]}` : null;
  }
  return null;
}

/**
 * Describe a pasted external link as a "link card": provider, watch URL (opens on the
 * provider's site), embed URL (for the on-site popup player) and, for YouTube, an
 * auto thumbnail. Returns null when the link is missing/unsupported.
 */
function describeExternal(raw) {
  const embedUrl = toEmbedUrl(raw);
  if (!embedUrl) return null;
  let m = embedUrl.match(/youtube-nocookie\.com\/embed\/([\w-]+)/);
  if (m) return { provider: 'youtube', id: m[1], embedUrl, watchUrl: `https://www.youtube.com/watch?v=${m[1]}`, thumbnailUrl: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` };
  m = embedUrl.match(/player\.vimeo\.com\/video\/(\d+)/);
  if (m) return { provider: 'vimeo', id: m[1], embedUrl, watchUrl: `https://vimeo.com/${m[1]}`, thumbnailUrl: null };
  if (embedUrl.includes('open.spotify.com')) return { provider: 'spotify', id: null, embedUrl, watchUrl: String(raw), thumbnailUrl: null };
  return null;
}

/** Validates body.externalUrl in place. Returns an error string or null. */
function checkExternal(body, isPremium) {
  if (body.externalUrl === undefined) return null;
  body.externalUrl = String(body.externalUrl || '').trim() || null;
  if (!body.externalUrl) return null;
  if (isPremium) return 'Members-only episodes must use an uploaded file. A YouTube/Vimeo/Spotify link can be opened by anyone.';
  if (!toEmbedUrl(body.externalUrl)) return 'Please paste a YouTube, Vimeo or Spotify episode link (https://...)';
  return null;
}

async function create(req, res) {
  const body = req.body;
  const slug = slugify(body.slug || body.title || '', { lower: true, strict: true });
  if (!slug) return res.status(400).json({ error: 'A title is required' });
  if (body.status === 'published' && !body.publishedAt) body.publishedAt = new Date();
  const extErr = checkExternal(body, !!body.isPremium);
  if (extErr) return res.status(400).json({ error: extErr });

  const podcast = await podcastModel.create({ ...body, slug, uploadedBy: req.admin.id });

  if (body.categoryIds?.length) await taxonomyModel.setCategories('podcast', podcast.id, body.categoryIds);
  if (body.tagIds?.length) await taxonomyModel.setTags('podcast', podcast.id, body.tagIds);

  res.status(201).json({ podcast });
}

async function update(req, res) {
  const body = req.body;
  if (body.slug) body.slug = slugify(body.slug, { lower: true, strict: true });
  const current = await podcastModel.findById(req.params.id);
  if (!current) return res.status(404).json({ error: 'Podcast not found' });
  const extErr = checkExternal(body, body.isPremium !== undefined ? !!body.isPremium : current.is_premium);
  if (extErr) return res.status(400).json({ error: extErr });
  if (body.status === 'published' && !body.publishedAt) {
    const existing = current;
    if (existing && !existing.published_at) body.publishedAt = new Date();
  }

  const podcast = await podcastModel.update(req.params.id, body);
  if (!podcast) return res.status(404).json({ error: 'Podcast not found' });

  if (body.categoryIds) await taxonomyModel.setCategories('podcast', podcast.id, body.categoryIds);
  if (body.tagIds) await taxonomyModel.setTags('podcast', podcast.id, body.tagIds);

  res.json({ podcast });
}

async function getById(req, res) {
  const podcast = await podcastModel.findById(req.params.id);
  if (!podcast) return res.status(404).json({ error: 'Podcast not found' });
  const [categories, tags] = await Promise.all([
    taxonomyModel.getCategoriesFor('podcast', podcast.id),
    taxonomyModel.getTagsFor('podcast', podcast.id),
  ]);
  res.json({ podcast, categories, tags });
}

async function loadPodcastBySlug(req, res, next) {
  const podcast = await podcastModel.findBySlug(req.params.slug);
  if (!podcast || podcast.status !== 'published') return res.status(404).json({ error: 'Podcast not found' });
  req.item = podcast;
  next();
}

/**
 * Public detail - swaps media_id for preview_media_id when the viewer lacks
 * access, and (now that podcastModel resolves ids to real URLs) does the
 * same for media_url/preview_media_url. This second swap matters: without
 * it, a locked episode's payload would still carry the FULL episode's
 * playable URL even while media_id correctly pointed at the preview -
 * the frontend would only need to read the wrong field to bypass the gate.
 */
async function playbackUrl(mediaId) {
  if (!mediaId) return null;
  const media = await mediaModel.findById(mediaId);
  // Public files return their normal URL; private files get a signed URL valid for 6 hours
  // (long enough for a full listening session, including seeking).
  return media ? storage.accessUrl(media, { expiresIn: 6 * 3600 }) : null;
}

async function getPublicBySlug(req, res) {
  const podcast = req.item;
  const [categories, tags] = await Promise.all([
    taxonomyModel.getCategoriesFor('podcast', podcast.id),
    taxonomyModel.getTagsFor('podcast', podcast.id),
  ]);

  const payload = { ...podcast };
  if (podcast.is_premium && !req.hasFullAccess) {
    payload.media_id = podcast.preview_media_id;
    payload.media_url = await playbackUrl(podcast.preview_media_id);
    payload.transcript = null;
    payload.locked = true;
    payload.embed_url = null;
    payload.video_link = null;
  } else {
    payload.media_url = await playbackUrl(podcast.media_id);
    payload.embed_url = toEmbedUrl(podcast.external_url);
    payload.video_link = describeExternal(podcast.external_url);
    payload.locked = false;
  }
  delete payload.preview_media_id;
  delete payload.preview_media_url;
  delete payload.external_url;

  res.set('Cache-Control', 'no-store');
  res.json({ podcast: payload, categories, tags });
}

async function list(req, res) {
  const { type, status, isPremium, page, pageSize } = req.query;
  const podcasts = await podcastModel.list({
    type, status,
    isPremium: isPremium === undefined ? undefined : isPremium === 'true',
    page: Number(page) || 1,
    pageSize: Number(pageSize) || 20,
  });
  res.json({ podcasts });
}

async function listPublic(req, res) {
  const { type, page, pageSize } = req.query;
  const podcasts = await podcastModel.list({
    type, publishedOnly: true,
    page: Number(page) || 1,
    pageSize: Number(pageSize) || 20,
  });
  // Episodes that are just a YouTube link and have no uploaded thumbnail use YouTube's own.
  // (Links are only allowed on free episodes, so nothing gated is exposed here.)
  const out = podcasts.map(({ external_url, ...rest }) => {
    if (!rest.thumbnail_url && !rest.is_premium) {
      const d = describeExternal(external_url);
      if (d && d.thumbnailUrl) rest.thumbnail_url = d.thumbnailUrl;
    }
    return rest;
  });
  res.json({ podcasts: out });
}

async function remove(req, res) {
  const podcast = await podcastModel.remove(req.params.id);
  if (!podcast) return res.status(404).json({ error: 'Podcast not found' });
  res.json({ message: 'Deleted' });
}

module.exports = {
  create, update, getById, loadPodcastBySlug, getPublicBySlug, list, listPublic, remove,
};