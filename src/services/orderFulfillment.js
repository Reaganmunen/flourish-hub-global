// src/services/orderFulfillment.js
// The ONE place an order becomes "paid". Called from the payment webhooks and from
// the "confirm" endpoint the thank-you page hits. Safe to call many times (idempotent).
//
// Fraud/abuse defences implemented here:
//   1. Amount + currency reported by the provider must equal what WE stored on the order.
//   2. An atomic "claim" UPDATE (WHERE status='pending') so two simultaneous webhook
//      deliveries cannot both fulfil (no double download links / double stock deduction).
//   3. Everything (paid flag, payment row, access grants, stock) commits as one transaction.
const { withTransaction, query } = require('../config/db');
const orderModel = require('../models/orderModel');
const downloadTokenModel = require('../models/downloadTokenModel');
const contentAccessModel = require('../models/contentAccessModel');
const { generateOpaqueToken } = require('../utils/tokens');
const mailer = require('../utils/mailer');
const config = require('../utils/config');

async function flagOrder(orderId, flag, note) {
  await query(
    `UPDATE orders SET dispute_status = $2,
       admin_notes = COALESCE(admin_notes || E'\n', '') || $3 WHERE id = $1`,
    [orderId, flag, `[${new Date().toISOString()}] ${note}`]
  );
}

async function markOrderPaid(order, { provider, reference, amountCents, currency, methodType, intentId, raw }) {
  if (Number(amountCents) !== Number(order.total_cents) || String(currency).toUpperCase() !== String(order.currency).toUpperCase()) {
    console.error(`Payment mismatch on ${order.order_number}: got ${amountCents} ${currency}, expected ${order.total_cents} ${order.currency}`);
    await flagOrder(order.id, 'amount_mismatch', `Payment of ${amountCents} ${currency} did not match order total ${order.total_cents} ${order.currency}. NOT fulfilled. Check the ${provider} dashboard.`);
    return { ok: false, reason: 'amount_mismatch' };
  }

  const result = await withTransaction(async (client) => {
    const claim = await client.query(
      `UPDATE orders SET status = 'paid', paid_at = now(), payment_provider = $2,
              payment_reference = COALESCE(payment_reference, $3),
              stripe_payment_intent_id = COALESCE($4, stripe_payment_intent_id)
       WHERE id = $1 AND status IN ('pending','cancelled') RETURNING *`,
      [order.id, provider, reference, intentId || null]
    );
    if (!claim.rows[0]) return { already: true };
    const paid = claim.rows[0];

    await client.query(
      `INSERT INTO payments (order_id, stripe_payment_intent_id, amount_cents, currency, status,
                             payment_method_type, raw_response, provider, provider_reference)
       VALUES ($1,$2,$3,$4,'succeeded',$5,$6,$7,$8)`,
      [paid.id, intentId || null, amountCents, String(currency).toUpperCase(), methodType || null,
        raw ? JSON.stringify(raw) : null, provider, reference]
    );

    const items = (await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [paid.id])).rows;
    const warnings = [];
    for (const item of items) {
      if (item.item_type === 'book') {
        const book = item.book_id ? (await client.query(`SELECT * FROM books WHERE id = $1`, [item.book_id])).rows[0] : null;
        // The edition the customer bought is stored on the order item.
        const grantsDownload = !!item.is_digital;
        const shipsPhysical = !item.is_digital;
        if (grantsDownload) await downloadTokenModel.create({ orderItemId: item.id }, client);
        if (shipsPhysical) {
          const upd = await client.query(
            `UPDATE books SET physical_stock_qty = physical_stock_qty - $2
             WHERE id = $1 AND physical_stock_qty IS NOT NULL AND physical_stock_qty >= $2`,
            [item.book_id, item.quantity]
          );
          const tracked = book && book.physical_stock_qty !== null;
          if (tracked && upd.rowCount === 0) warnings.push(`Low/insufficient stock for "${item.title_snapshot}" - check availability before shipping.`);
        }
      } else if (item.item_type === 'post' || item.item_type === 'podcast') {
        await contentAccessModel.grant({
          orderItemId: item.id, customerId: paid.customer_id, guestEmail: paid.guest_email,
          contentType: item.item_type,
          postId: item.item_type === 'post' ? item.post_id : null,
          podcastId: item.item_type === 'podcast' ? item.podcast_id : null,
        }, client);
      }
    }
    if (orderModel.hasPhysical(items)) {
      await client.query(`UPDATE orders SET fulfillment_status = 'processing' WHERE id = $1`, [paid.id]);
    }
    if (warnings.length) {
      await client.query(`UPDATE orders SET admin_notes = COALESCE(admin_notes || E'\n', '') || $2 WHERE id = $1`, [paid.id, warnings.join('\n')]);
    }
    return { already: false, orderId: paid.id };
  });

  if (!result.already) {
    // Emails are sent after the transaction and can never undo or fail the payment.
    sendPaidEmails(result.orderId).catch((e) => console.error('Order email error:', e.message));
  }
  return { ok: true, already: result.already };
}

/** Customer email + new-order alert. Also used by the admin "Resend" button. */
async function sendPaidEmails(orderId, { adminAlert = true } = {}) {
  const order = await orderModel.getAdminDetail(orderId);
  if (!order) return;
  const items = await orderModel.getItems(orderId);
  const { downloads, content } = await buildOrderLinks(order, items);
  await mailer.sendOrderConfirmation({ order, items, downloads, content, accountLink: !!order.customer_id });
  if (adminAlert) await mailer.notifyAdminNewOrder({ order, items });
}

/**
 * Fresh, working links for a paid order: download URLs for digital books and page URLs
 * for members' content. Caller must already have checked the viewer may see this order.
 */
async function buildOrderLinks(order, items) {
  const downloads = [];
  const content = [];
  if (!['paid', 'fulfilled'].includes(order.status) || order.dispute_status) return { downloads, content };
  const site = config.siteUrl();

  for (const item of items) {
    if (item.item_type === 'book' && item.book_id) {
      const { rows } = await query(`SELECT is_digital, digital_file_id FROM books WHERE id = $1`, [item.book_id]);
      if (item.is_digital && rows[0] && rows[0].is_digital && rows[0].digital_file_id) {
        const tok = await downloadTokenModel.ensureForOrderItem(item.id);
        downloads.push({ itemId: item.id, title: item.title_snapshot, url: tok ? `${site}/api/downloads/${tok.token}` : null });
      }
    } else if (item.item_type === 'post' || item.item_type === 'podcast') {
      const table = item.item_type === 'post' ? 'posts' : 'podcasts';
      const id = item.item_type === 'post' ? item.post_id : item.podcast_id;
      const { rows } = await query(`SELECT slug FROM ${table} WHERE id = $1`, [id]);
      if (!rows[0]) continue;
      const page = item.item_type === 'post' ? 'article.html' : 'podcast.html';
      let url = `${site}/${page}?slug=${encodeURIComponent(rows[0].slug)}`;
      if (!order.customer_id) {
        const token = await contentAccessModel.refreshGuestToken(item.id, 30);
        if (token) url += `&access_token=${token}`;
      }
      content.push({ itemId: item.id, type: item.item_type, title: item.title_snapshot, url });
    }
  }
  return { downloads, content };
}

/** Refund / chargeback: stop access immediately and tell the admin. */
async function handleReversal(order, kind, note) {
  await flagOrder(order.id, kind, note);
  await downloadTokenModel.revokeForOrder(order.id);
  await contentAccessModel.revokeForOrder(order.id);
  const to = process.env.ORDER_NOTIFY_TO || process.env.ENQUIRY_NOTIFY_TO;
  if (to) {
    mailer.sendMail({
      to, subject: `Payment ${kind} on order ${order.order_number}`,
      text: `${note}\n\nDownload links and members' access for this order were switched off automatically.\n${config.siteUrl()}/admin/orders.html`,
    });
  }
}

module.exports = { markOrderPaid, buildOrderLinks, sendPaidEmails, handleReversal };
