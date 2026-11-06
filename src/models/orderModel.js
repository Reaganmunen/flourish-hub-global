// src/models/orderModel.js
const { query, withTransaction } = require('../config/db');

function generateOrderNumber() {
  const year = new Date().getFullYear();
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `ORD-${year}-${rand}`;
}

/**
 * Creates an order + its order_items atomically, computing totals from
 * the items so the client can never smuggle in a fake total_cents.
 * `items` = [{ itemType, bookId?, postId?, podcastId?, titleSnapshot,
 *              unitPriceCents, quantity, isDigital }]
 */
async function createWithItems(args) {
  // Order numbers are random 6 digit values, so two orders can occasionally
  // collide. Retry with a fresh number instead of failing the checkout.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await insertOrder(args);
    } catch (err) {
      const isNumberClash = err.code === '23505' && /order_number/.test(`${err.constraint || ''} ${err.detail || ''}`);
      if (!isNumberClash || attempt === 4) throw err;
    }
  }
}

async function insertOrder({ customerId, guestEmail, guestFullName, items, shippingAddress, billingAddress, shippingCents = 0, taxCents = 0, currency = 'USD', contactPhone = null, deliveryNotes = null, clientIp = null }) {
  return withTransaction(async (client) => {
    const subtotal = items.reduce((sum, it) => sum + it.unitPriceCents * it.quantity, 0);
    const total = subtotal + shippingCents + taxCents;
    const orderNumber = generateOrderNumber();

    const orderRes = await client.query(
      `INSERT INTO orders
         (order_number, customer_id, guest_email, guest_full_name, status,
          subtotal_cents, tax_cents, shipping_cents, total_cents, currency,
          shipping_address, billing_address, contact_phone, delivery_notes, client_ip)
       VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        orderNumber, customerId || null, guestEmail || null, guestFullName || null,
        subtotal, taxCents, shippingCents, total, currency,
        shippingAddress ? JSON.stringify(shippingAddress) : null,
        billingAddress ? JSON.stringify(billingAddress) : null,
        contactPhone || null, deliveryNotes || null, clientIp || null,
      ]
    );
    const order = orderRes.rows[0];

    const insertedItems = [];
    for (const it of items) {
      const lineTotal = it.unitPriceCents * it.quantity;
      const itemRes = await client.query(
        `INSERT INTO order_items
           (order_id, item_type, book_id, post_id, podcast_id, title_snapshot,
            unit_price_cents, quantity, is_digital, line_total_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
          order.id, it.itemType, it.bookId || null, it.postId || null, it.podcastId || null,
          it.titleSnapshot, it.unitPriceCents, it.quantity, it.isDigital !== false, lineTotal,
        ]
      );
      insertedItems.push(itemRes.rows[0]);
    }

    return { order, items: insertedItems };
  });
}

async function findById(id) {
  const { rows } = await query(`SELECT * FROM orders WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function findByOrderNumber(orderNumber) {
  const { rows } = await query(`SELECT * FROM orders WHERE order_number = $1`, [orderNumber]);
  return rows[0] || null;
}

async function findByStripeSessionId(sessionId) {
  const { rows } = await query(`SELECT * FROM orders WHERE stripe_checkout_session_id = $1`, [sessionId]);
  return rows[0] || null;
}

async function attachStripeSession(orderId, { sessionId, paymentIntentId }) {
  const { rows } = await query(
    `UPDATE orders SET stripe_checkout_session_id = $2, stripe_payment_intent_id = $3
     WHERE id = $1 RETURNING *`,
    [orderId, sessionId, paymentIntentId || null]
  );
  return rows[0];
}

async function updateStatus(orderId, status) {
  const { rows } = await query(
    `UPDATE orders SET status = $2 WHERE id = $1 RETURNING *`,
    [orderId, status]
  );
  return rows[0] || null;
}

async function getItems(orderId) {
  const { rows } = await query(`SELECT * FROM order_items WHERE order_id = $1`, [orderId]);
  return rows;
}

async function listForCustomer(customerId) {
  const { rows } = await query(
    `SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC`,
    [customerId]
  );
  return rows;
}

const PHYS = `EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.item_type = 'book' AND oi.is_digital = false)`;
const DIGI = `EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND (oi.item_type IN ('post','podcast')
              OR (oi.item_type = 'book' AND EXISTS (SELECT 1 FROM books b WHERE b.id = oi.book_id AND b.is_digital))))`;

/** Items that ship a physical parcel (print-only and print+digital books). */
function hasPhysical(items) { return items.some((i) => i.item_type === 'book' && !i.is_digital); }

async function attachPayment(orderId, { provider, reference }) {
  const { rows } = await query(
    `UPDATE orders SET payment_provider = $2, payment_reference = $3 WHERE id = $1 RETURNING *`,
    [orderId, provider, reference]
  );
  return rows[0];
}

async function findByPaymentReference(reference) {
  const { rows } = await query(`SELECT * FROM orders WHERE payment_reference = $1`, [reference]);
  return rows[0] || null;
}

async function findByPaymentIntentId(intentId) {
  const { rows } = await query(`SELECT * FROM orders WHERE stripe_payment_intent_id = $1`, [intentId]);
  return rows[0] || null;
}

/** Card-testing guard: how many unpaid checkouts did this email / IP start recently? */
async function countRecentPending({ email, ip, minutes = 60 }) {
  const { rows } = await query(
    `SELECT COUNT(*)::int AS n FROM orders
     WHERE status = 'pending' AND created_at > now() - ($3 || ' minutes')::interval
       AND ((guest_email IS NOT NULL AND lower(guest_email) = lower($1)) OR ($2::text IS NOT NULL AND client_ip = $2))`,
    [email || '', ip || null, String(minutes)]
  );
  return rows[0].n;
}

async function listAll({ status, page = 1, pageSize = 30 } = {}) {
  const { orders } = await listAdmin({ status, page, pageSize });
  return orders;
}

/** Admin list with search + filters. Returns { orders, total }. */
async function listAdmin({ status, q, fulfillment, kind, page = 1, pageSize = 30 } = {}) {
  // Admin only ever sees PAID orders (paid or fulfilled). Unpaid/pending/cancelled checkouts are hidden.
  const cond = [`o.status IN ('paid','fulfilled')`];
  const params = [];
  if (status === 'paid' || status === 'fulfilled') { params.push(status); cond.push(`o.status = $${params.length}`); }
  if (q) {
    params.push(`%${q}%`);
    const n = params.length;
    cond.push(`(o.order_number ILIKE $${n} OR o.guest_email ILIKE $${n} OR o.guest_full_name ILIKE $${n}
                OR c.email ILIKE $${n} OR c.full_name ILIKE $${n} OR o.contact_phone ILIKE $${n})`);
  }
  if (kind === 'physical') cond.push(PHYS);
  if (kind === 'digital') cond.push(DIGI);
  if (fulfillment === 'to_ship') cond.push(`${PHYS} AND o.status = 'paid' AND COALESCE(o.fulfillment_status,'processing') = 'processing'`);
  if (fulfillment === 'shipped') cond.push(`o.fulfillment_status = 'shipped'`);
  if (fulfillment === 'delivered') cond.push(`o.fulfillment_status = 'delivered'`);
  if (fulfillment === 'disputed') cond.push(`o.dispute_status IS NOT NULL`);
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';

  const base = `FROM orders o LEFT JOIN customers c ON c.id = o.customer_id ${where}`;
  const total = (await query(`SELECT COUNT(*)::int AS n ${base}`, params)).rows[0].n;

  const p2 = [...params, pageSize, (page - 1) * pageSize];
  const { rows } = await query(
    `SELECT o.*, COALESCE(o.guest_email, c.email) AS customer_email, COALESCE(o.guest_full_name, c.full_name) AS customer_name,
            ${PHYS} AS has_physical, ${DIGI} AS has_digital,
            (SELECT COALESCE(SUM(oi.quantity),0)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
     ${base}
     ORDER BY o.created_at DESC LIMIT $${p2.length - 1} OFFSET $${p2.length}`,
    p2
  );
  return { orders: rows, total };
}

async function getAdminDetail(id) {
  const { rows } = await query(
    `SELECT o.*, COALESCE(o.guest_email, c.email) AS customer_email, COALESCE(o.guest_full_name, c.full_name) AS customer_name,
            c.phone AS customer_phone, ${PHYS} AS has_physical, ${DIGI} AS has_digital
     FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function updateFulfillment(id, { fulfillmentStatus, trackingCarrier, trackingNumber, adminNotes }) {
  const { rows } = await query(
    `UPDATE orders SET
       fulfillment_status = COALESCE($2, fulfillment_status),
       tracking_carrier   = COALESCE($3, tracking_carrier),
       tracking_number    = COALESCE($4, tracking_number),
       admin_notes        = COALESCE($5, admin_notes),
       shipped_at   = CASE WHEN $2 IN ('shipped','delivered') THEN COALESCE(shipped_at, now()) ELSE shipped_at END,
       delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END,
       status       = CASE WHEN $2 = 'delivered' AND status = 'paid' THEN 'fulfilled' ELSE status END
     WHERE id = $1 RETURNING *`,
    [id, fulfillmentStatus || null, trackingCarrier ?? null, trackingNumber ?? null, adminNotes ?? null]
  );
  return rows[0] || null;
}

async function stats(currency) {
  const { rows } = await query(
    `SELECT
       COUNT(*) FILTER (WHERE status IN ('paid','fulfilled'))::int AS paid_orders,
       COALESCE(SUM(total_cents) FILTER (WHERE status IN ('paid','fulfilled')), 0)::bigint AS revenue_cents,
       COALESCE(SUM(total_cents) FILTER (WHERE status IN ('paid','fulfilled') AND COALESCE(paid_at, created_at) > now() - interval '30 days'), 0)::bigint AS revenue_30d_cents,
       COUNT(*) FILTER (WHERE status = 'pending' AND created_at > now() - interval '2 days')::int AS pending_recent,
       COUNT(*) FILTER (WHERE dispute_status IS NOT NULL)::int AS disputes
     FROM orders o WHERE currency = $1`,
    [currency]
  );
  const toShip = (await query(
    `SELECT COUNT(*)::int AS n FROM orders o
     WHERE ${PHYS} AND o.status = 'paid' AND COALESCE(o.fulfillment_status,'processing') = 'processing'`
  )).rows[0].n;
  const top = (await query(
    `SELECT oi.title_snapshot AS title, SUM(oi.quantity)::int AS qty, SUM(oi.line_total_cents)::bigint AS revenue_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.status IN ('paid','fulfilled') AND o.currency = $1
     GROUP BY oi.title_snapshot ORDER BY SUM(oi.line_total_cents) DESC LIMIT 5`,
    [currency]
  )).rows;
  return { ...rows[0], to_ship: toShip, top_items: top, currency };
}

async function exportRows({ status, kind, fulfillment } = {}) {
  const { orders } = await listAdmin({ status, kind, fulfillment, page: 1, pageSize: 5000 });
  return orders;
}

module.exports = {
  createWithItems, findById, findByOrderNumber, findByStripeSessionId, attachStripeSession, updateStatus, getItems,
  listForCustomer, listAll, listAdmin, getAdminDetail, updateFulfillment, stats, exportRows,
  attachPayment, findByPaymentReference, findByPaymentIntentId, countRecentPending, hasPhysical,
};
