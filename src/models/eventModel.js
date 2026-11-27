// src/models/eventModel.js
// Events and campaigns. The owner types times in a chosen time zone ("2027-03-14T10:00"
// in Africa/Nairobi); Postgres converts that to a real timestamp on the way in and back
// to the same local string on the way out, so no date library is needed in Node.
const { query } = require('../config/db');

const LOCAL_FMT = `'YYYY-MM-DD"T"HH24:MI'`;

// One definition of "what an event looks like" for every read.
//   starts_local / ends_local : the times as typed, for the admin form
//   effective_end             : when the item stops being "upcoming". Uses ends_at, or the
//                               end of the start day in the event's own time zone, so a
//                               7 pm event doesn't vanish at 7:00 pm. NULL = ongoing.
//   sort_at                   : what the lists are ordered by
const BASE = `
  SELECT e.*,
         m.file_url AS image_url,
         to_char(e.starts_at AT TIME ZONE e.timezone, ${LOCAL_FMT}) AS starts_local,
         to_char(e.ends_at   AT TIME ZONE e.timezone, ${LOCAL_FMT}) AS ends_local,
         COALESCE(
           e.ends_at,
           ((date_trunc('day', e.starts_at AT TIME ZONE e.timezone) + interval '1 day') AT TIME ZONE e.timezone)
         ) AS effective_end,
         COALESCE(e.starts_at, e.created_at) AS sort_at
  FROM events e
  LEFT JOIN media_library m ON m.id = e.featured_image_id`;

const SELECT = `SELECT * FROM (${BASE}) x`;
const STILL_ON = `(x.effective_end IS NULL OR x.effective_end >= now())`;

/**
 * scope: 'upcoming' (published or cancelled, not over yet)
 *        'past'     (over; the public site hides cancelled ones)
 *        'drafts'   (admin only)
 */
function scopeWhere(scope, publicOnly) {
  if (scope === 'drafts') return `x.status = 'draft'`;
  if (scope === 'past') {
    const statuses = publicOnly ? `x.status = 'published'` : `x.status IN ('published', 'cancelled')`;
    return `${statuses} AND x.effective_end < now()`;
  }
  return `x.status IN ('published', 'cancelled') AND ${STILL_ON}`;
}

async function list({ scope = 'upcoming', kind, publicOnly = false, page = 1, pageSize = 20 } = {}) {
  const conditions = [scopeWhere(scope, publicOnly)];
  const params = [];
  if (kind) { params.push(kind); conditions.push(`x.kind = $${params.length}`); }
  params.push(pageSize, (page - 1) * pageSize);
  const order = scope === 'past' ? 'x.sort_at DESC' : scope === 'drafts' ? 'x.updated_at DESC' : 'x.sort_at ASC';
  const { rows } = await query(
    `${SELECT} WHERE ${conditions.join(' AND ')}
     ORDER BY ${order}, x.id
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function counts() {
  const { rows } = await query(
    `SELECT
       COUNT(*) FILTER (WHERE x.status IN ('published', 'cancelled') AND ${STILL_ON})::int          AS upcoming,
       COUNT(*) FILTER (WHERE x.status = 'draft')::int                                               AS drafts,
       COUNT(*) FILTER (WHERE x.status IN ('published', 'cancelled') AND x.effective_end < now())::int AS past
     FROM (${BASE}) x`
  );
  return rows[0];
}

async function findById(id) {
  const { rows } = await query(`${SELECT} WHERE x.id = $1`, [id]);
  return rows[0] || null;
}

async function findBySlug(slug) {
  const { rows } = await query(`${SELECT} WHERE x.slug = $1`, [slug]);
  return rows[0] || null;
}

async function slugTaken(slug, ignoreId = null) {
  const { rows } = await query(`SELECT 1 FROM events WHERE slug = $1 AND id <> $2`, [slug, ignoreId || 0]);
  return rows.length > 0;
}

/** The one item shown in the site-wide announcement bar (soonest first). */
async function findAnnouncement() {
  const { rows } = await query(
    `${SELECT}
     WHERE x.status = 'published' AND x.announce = true AND ${STILL_ON}
     ORDER BY x.sort_at ASC, x.id
     LIMIT 1`
  );
  return rows[0] || null;
}

async function create(d) {
  const { rows } = await query(
    `INSERT INTO events
       (title, slug, kind, status, format, summary, description,
        starts_at, ends_at, timezone,
        location, price_label, cta_label, cta_url,
        featured_image_id, is_featured, announce, announce_text)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7,
        ($8::timestamp AT TIME ZONE $10::text), ($9::timestamp AT TIME ZONE $10::text), $10::text,
        $11, $12, $13, $14,
        $15, $16, $17, $18)
     RETURNING id`,
    [
      d.title, d.slug, d.kind || 'event', d.status || 'draft', d.format || 'in_person',
      d.summary || null, d.description || null,
      d.startsAtLocal || null, d.endsAtLocal || null, d.timezone || 'Africa/Nairobi',
      d.location || null, d.priceLabel || null, d.ctaLabel || null, d.ctaUrl || null,
      d.featuredImageId || null, !!d.isFeatured, !!d.announce, d.announceText || null,
    ]
  );
  return findById(rows[0].id);
}

const FIELD_MAP = {
  title: 'title', slug: 'slug', kind: 'kind', status: 'status', format: 'format',
  summary: 'summary', description: 'description', location: 'location',
  priceLabel: 'price_label', ctaLabel: 'cta_label', ctaUrl: 'cta_url',
  featuredImageId: 'featured_image_id', isFeatured: 'is_featured',
  announce: 'announce', announceText: 'announce_text',
};

async function update(id, data) {
  const existing = await findById(id);
  if (!existing) return null;

  const fields = [];
  const params = [];
  for (const [key, col] of Object.entries(FIELD_MAP)) {
    if (data[key] === undefined) continue;
    params.push(data[key] === '' ? null : data[key]);
    fields.push(`${col} = $${params.length}`);
  }

  // Start, end and time zone always travel together, because the zone decides what
  // the typed local times mean. Anything not sent keeps its current value.
  if (data.startsAtLocal !== undefined || data.endsAtLocal !== undefined || data.timezone !== undefined) {
    const tz = data.timezone ?? existing.timezone;
    const startLocal = data.startsAtLocal !== undefined ? (data.startsAtLocal || null) : existing.starts_local;
    const endLocal = data.endsAtLocal !== undefined ? (data.endsAtLocal || null) : existing.ends_local;
    params.push(startLocal); const a = params.length;
    params.push(endLocal);   const b = params.length;
    params.push(tz);         const c = params.length;
    fields.push(
      `starts_at = ($${a}::timestamp AT TIME ZONE $${c}::text)`,
      `ends_at = ($${b}::timestamp AT TIME ZONE $${c}::text)`,
      `timezone = $${c}::text`
    );
  }

  if (!fields.length) return existing;
  fields.push('updated_at = now()');
  params.push(id);
  await query(`UPDATE events SET ${fields.join(', ')} WHERE id = $${params.length}`, params);
  return findById(id);
}

async function remove(id) {
  const { rows } = await query(`DELETE FROM events WHERE id = $1 RETURNING *`, [id]);
  return rows[0] || null;
}

module.exports = { list, counts, findById, findBySlug, slugTaken, findAnnouncement, create, update, remove };
