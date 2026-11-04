// src/models/downloadTokenModel.js
// Secure, expiring, limited-use links for the FILE behind a purchased digital book.
const { query } = require('../config/db');
const { generateOpaqueToken } = require('../utils/tokens');
const config = require('../utils/config');

async function create({ orderItemId, expiryDays = config.downloadExpiryDays(), maxDownloads = config.downloadMax() }, client) {
  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);
  const run = client ? client.query.bind(client) : query;
  const { rows } = await run(
    `INSERT INTO download_tokens (order_item_id, token, expires_at, max_downloads)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [orderItemId, token, expiresAt, maxDownloads]
  );
  return rows[0];
}

/**
 * Atomically use up one download. Succeeds only if the link is unexpired, not exhausted,
 * and the order is still paid and not under a payment dispute. Returns { book_id, ... } or null.
 */
async function consume(token) {
  const { rows } = await query(
    `UPDATE download_tokens dt SET download_count = dt.download_count + 1
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE dt.token = $1 AND dt.order_item_id = oi.id
       AND dt.expires_at > now() AND dt.download_count < dt.max_downloads
       AND o.status IN ('paid','fulfilled') AND o.dispute_status IS NULL
     RETURNING dt.id, oi.book_id`,
    [token]
  );
  return rows[0] || null;
}

/** Return a currently usable token for an order item, or mint a fresh one (capped at 10 per item). */
async function ensureForOrderItem(orderItemId) {
  const { rows } = await query(
    `SELECT * FROM download_tokens WHERE order_item_id = $1 AND expires_at > now() AND download_count < max_downloads
     ORDER BY created_at DESC LIMIT 1`,
    [orderItemId]
  );
  if (rows[0]) return rows[0];
  const count = (await query(`SELECT COUNT(*)::int AS n FROM download_tokens WHERE order_item_id = $1`, [orderItemId])).rows[0].n;
  if (count >= 10) return null;
  return create({ orderItemId });
}

async function revokeForOrder(orderId) {
  await query(
    `UPDATE download_tokens SET expires_at = now() - interval '1 second'
     WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = $1)`,
    [orderId]
  );
}

async function listForOrderItem(orderItemId) {
  const { rows } = await query(`SELECT * FROM download_tokens WHERE order_item_id = $1 ORDER BY created_at DESC`, [orderItemId]);
  return rows;
}

module.exports = { create, consume, ensureForOrderItem, revokeForOrder, listForOrderItem };
