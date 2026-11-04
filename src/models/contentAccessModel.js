// src/models/contentAccessModel.js
const { query } = require('../config/db');
const { generateOpaqueToken } = require('../utils/tokens');

/**
 * Grant access after a payment succeeds. Logged-in customers get a
 * permanent grant (expires_at NULL). Guests get a bearer access_token
 * with an expiry - the checkout confirmation email carries a link
 * containing this token so they don't need an account.
 */
async function grant({ orderItemId, customerId, guestEmail, contentType, postId, podcastId, guestExpiryDays = 30 }, client) {
  const run = client ? client.query.bind(client) : query;
  const isGuest = !customerId;
  const accessToken = isGuest ? generateOpaqueToken() : null;
  const expiresAt = isGuest ? new Date(Date.now() + guestExpiryDays * 24 * 60 * 60 * 1000) : null;

  const { rows } = await run(
    `INSERT INTO content_access
       (order_item_id, customer_id, guest_email, content_type, post_id, podcast_id, access_token, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING *`,
    [
      orderItemId, customerId || null, guestEmail || null, contentType,
      postId || null, podcastId || null, accessToken, expiresAt,
    ]
  );
  return rows[0];
}

async function findByCustomerAndContent(customerId, contentType, contentId) {
  const col = contentType === 'post' ? 'post_id' : 'podcast_id';
  const { rows } = await query(
    `SELECT * FROM content_access
     WHERE customer_id = $1 AND content_type = $2 AND ${col} = $3
     LIMIT 1`,
    [customerId, contentType, contentId]
  );
  return rows[0] || null;
}

async function findValidByToken(token, contentType, contentId) {
  const col = contentType === 'post' ? 'post_id' : 'podcast_id';
  const { rows } = await query(
    `SELECT * FROM content_access
     WHERE access_token = $1 AND content_type = $2 AND ${col} = $3
       AND (expires_at IS NULL OR expires_at > now())
     LIMIT 1`,
    [token, contentType, contentId]
  );
  return rows[0] || null;
}

async function listForCustomer(customerId) {
  const { rows } = await query(
    `SELECT * FROM content_access WHERE customer_id = $1 ORDER BY granted_at DESC`,
    [customerId]
  );
  return rows;
}

/** Guests: extend the personal link's life (called after we have verified order email) and return the token. */
async function refreshGuestToken(orderItemId, days = 30) {
  const { rows } = await query(
    `UPDATE content_access SET expires_at = now() + ($2 || ' days')::interval
     WHERE order_item_id = $1 AND access_token IS NOT NULL RETURNING access_token`,
    [orderItemId, String(days)]
  );
  return rows[0]?.access_token || null;
}

async function revokeForOrder(orderId) {
  await query(`DELETE FROM content_access WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = $1)`, [orderId]);
}

/** Everything a logged-in customer has unlocked, with titles and slugs for linking. */
async function listLibrary(customerId) {
  const { rows } = await query(
    `SELECT ca.content_type, ca.granted_at, p.title AS post_title, p.slug AS post_slug,
            pc.title AS podcast_title, pc.slug AS podcast_slug, pc.type AS podcast_type
     FROM content_access ca
     LEFT JOIN posts p ON p.id = ca.post_id
     LEFT JOIN podcasts pc ON pc.id = ca.podcast_id
     WHERE ca.customer_id = $1 ORDER BY ca.granted_at DESC`,
    [customerId]
  );
  return rows.map((r) => (r.content_type === 'post'
    ? { type: 'post', title: r.post_title, slug: r.post_slug, grantedAt: r.granted_at }
    : { type: 'podcast', title: r.podcast_title, slug: r.podcast_slug, mediaType: r.podcast_type, grantedAt: r.granted_at }));
}

module.exports = { grant, findByCustomerAndContent, findValidByToken, listForCustomer, refreshGuestToken, revokeForOrder, listLibrary };
