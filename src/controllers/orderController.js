// src/controllers/orderController.js
// Security rule #1 of checkout: NEVER trust a price, title or shipping amount from the
// browser. The cart only supplies { itemType, id, quantity }; everything else is looked
// up here on the server.
const orderModel = require('../models/orderModel');
const bookModel = require('../models/bookModel');
const postModel = require('../models/postModel');
const podcastModel = require('../models/podcastModel');
const customerModel = require('../models/customerModel');
const paystack = require('../utils/paystack');
const config = require('../utils/config');
const crypto = require('crypto');
const { createCheckoutSession } = require('../utils/stripe');
const { verifyTurnstile } = require('../utils/turnstile');
const { markOrderPaid, buildOrderLinks, sendPaidEmails } = require('../services/orderFulfillment');
const { fulfillStripeSession } = require('./paymentController');
const mailer = require('../utils/mailer');

const MAX_QTY_PER_ITEM = 99;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function badItem(id) { return httpError(400, `Cart item ${id} is invalid or unavailable`); }

async function resolveCartItem(cartItem) {
  const { itemType, id } = cartItem;
  const quantity = Number(cartItem.quantity === undefined ? 1 : cartItem.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY_PER_ITEM) {
    throw httpError(400, 'Quantity must be a whole number between 1 and ' + MAX_QTY_PER_ITEM);
  }
  if (itemType === 'book') {
    const book = await bookModel.findById(id);
    if (!book || book.status !== 'published') throw badItem(id);
    // The customer picks an edition; the price for it always comes from the database.
    let format = String(cartItem.format || '').toLowerCase();
    if (!format) {
      if (book.is_digital && !book.is_physical) format = 'digital';
      else if (book.is_physical && !book.is_digital) format = 'physical';
      else throw httpError(400, `Please choose Digital or Print for "${book.title}"`);
    }
    if (format !== 'digital' && format !== 'physical') throw badItem(id);
    if (format === 'digital' && !book.is_digital) throw httpError(400, `"${book.title}" is not available as a digital edition`);
    if (format === 'physical' && !book.is_physical) throw httpError(400, `"${book.title}" is not available as a print edition`);

    const isDigital = format === 'digital';
    const unitPriceCents = isDigital
      ? (book.digital_price_cents ?? book.price_cents)
      : (book.physical_price_cents ?? book.price_cents);
    if (!isDigital && book.physical_stock_qty !== null && book.physical_stock_qty < quantity) {
      throw httpError(409, `"${book.title}" does not have enough stock`);
    }
    return {
      itemType: 'book', bookId: book.id, titleSnapshot: `${book.title} (${isDigital ? 'Digital' : 'Print'})`,
      unitPriceCents, quantity: isDigital ? 1 : quantity, isDigital,
    };
  }
  if (itemType === 'post') {
    const post = await postModel.findById(id);
    if (!post || post.status !== 'published' || !post.is_premium) throw badItem(id);
    return { itemType: 'post', postId: post.id, titleSnapshot: post.title, unitPriceCents: post.price_cents, quantity: 1, isDigital: true };
  }
  if (itemType === 'podcast') {
    const podcast = await podcastModel.findById(id);
    if (!podcast || podcast.status !== 'published' || !podcast.is_premium) throw badItem(id);
    return { itemType: 'podcast', podcastId: podcast.id, titleSnapshot: podcast.title, unitPriceCents: podcast.price_cents, quantity: 1, isDigital: true };
  }
  throw badItem(id);
}

/** Validate + normalise the delivery block sent from the cart. */
function cleanDelivery(body) {
  const a = body.shippingAddress || {};
  const address = {
    recipientName: clip(a.recipientName || body.guestFullName, 120),
    line1: clip(a.line1, 160), line2: clip(a.line2, 160),
    city: clip(a.city, 80), stateRegion: clip(a.stateRegion, 80),
    postalCode: clip(a.postalCode, 20), country: clip(a.country, 80),
  };
  const phone = clip(body.contactPhone || a.phone, 25).replace(/[^\d+\s()-]/g, '');
  return { address, phone, notes: clip(body.deliveryNotes, 500) };
}

async function checkout(req, res) {
  const { items, guestFullName } = req.body;
  const guestEmail = clip(req.body.guestEmail, 200).toLowerCase();
  if (!Array.isArray(items) || !items.length || items.length > 30) return res.status(400).json({ error: 'items array is required' });

  if (!(await verifyTurnstile(req.body.turnstileToken, req.ip))) {
    return res.status(400).json({ error: 'Please complete the security check and try again' });
  }

  const customerId = req.customer?.id || null;
  const emailForOrder = req.customer?.email || guestEmail;
  if (!customerId && !guestEmail) return res.status(400).json({ error: 'Please enter your email address to check out as a guest' });
  if (!EMAIL_RE.test(emailForOrder)) return res.status(400).json({ error: 'Please enter a valid email address' });

  // Card-testing guard: too many unpaid checkouts from one email or IP in the last hour.
  const recent = await orderModel.countRecentPending({ email: emailForOrder, ip: req.ip });
  if (recent >= 6) return res.status(429).json({ error: 'Too many unfinished checkouts. Please complete or wait before trying again.' });

  if (!customerId) await customerModel.findOrCreateGuest(guestEmail, guestFullName);

  const resolved = await Promise.all(items.map(resolveCartItem));
  const anyPhysical = resolved.some((it) => it.itemType === 'book' && !it.isDigital);
  const delivery = cleanDelivery(req.body);

  if (anyPhysical) {
    const a = delivery.address;
    if (!(a.line1 && a.city && a.country)) return res.status(400).json({ error: 'A shipping address is required for physical books' });
    if (!a.recipientName) return res.status(400).json({ error: 'Please enter the recipient name for delivery' });
    if (delivery.phone.replace(/\D/g, '').length < 9) return res.status(400).json({ error: 'Please enter a phone number the courier can call' });
  }

  const currency = config.currency();
  const shippingCents = anyPhysical ? config.shippingFor(delivery.address.country) : 0;
  const { order, items: orderItems } = await orderModel.createWithItems({
    customerId,
    guestEmail: customerId ? null : emailForOrder,
    guestFullName: customerId ? null : clip(guestFullName, 120),
    items: resolved,
    shippingAddress: anyPhysical ? delivery.address : null,
    billingAddress: anyPhysical ? delivery.address : null,
    shippingCents, currency,
    contactPhone: delivery.phone || null,
    deliveryNotes: anyPhysical ? delivery.notes || null : null,
    clientIp: req.ip || null,
  });

  try {
    let checkoutUrl;
    if (config.paymentProvider() === 'stripe') {
      const session = await createCheckoutSession(order, orderItems);
      await orderModel.attachStripeSession(order.id, { sessionId: session.id });
      await orderModel.attachPayment(order.id, { provider: 'stripe', reference: session.id });
      checkoutUrl = session.url;
    } else {
      const reference = `${order.order_number}-${crypto.randomBytes(4).toString('hex')}`;
      const tx = await paystack.initializeTransaction({
        email: emailForOrder, amountCents: order.total_cents, currency: order.currency, reference,
        callbackUrl: `${config.siteUrl()}/checkout-success.html`,
        metadata: { order_id: order.id, order_number: order.order_number },
      });
      await orderModel.attachPayment(order.id, { provider: 'paystack', reference });
      checkoutUrl = tx.authorization_url;
    }
    res.status(201).json({ orderId: order.id, orderNumber: order.order_number, checkoutUrl });
  } catch (err) {
    await orderModel.updateStatus(order.id, 'cancelled');
    throw err;
  }
}

/**
 * Called by the thank-you page. Re-checks the payment SERVER-TO-SERVER with the provider
 * and fulfils if it really succeeded. Nothing the browser says is trusted.
 */
async function confirm(req, res) {
  const reference = clip(req.body.reference || req.body.sessionId, 200);
  if (!reference) return res.status(400).json({ error: 'reference is required' });

  const order = await orderModel.findByPaymentReference(reference);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  let status = order.status;
  if (order.status === 'pending') {
    if (order.payment_provider === 'paystack') {
      const tx = await paystack.verifyTransaction(reference);
      if (tx.status === 'success') {
        await markOrderPaid(order, {
          provider: 'paystack', reference, amountCents: tx.amount, currency: tx.currency,
          methodType: tx.channel, raw: { id: tx.id, channel: tx.channel, status: tx.status, paid_at: tx.paid_at },
        });
      } else if (tx.status === 'failed' || tx.status === 'abandoned') {
        status = tx.status;
      }
    } else if (order.payment_provider === 'stripe') {
      const { getStripe } = require('../utils/stripe');
      const session = await getStripe().checkout.sessions.retrieve(reference);
      await fulfillStripeSession(session);
    }
    const fresh = await orderModel.findById(order.id);
    if (fresh.status !== 'pending') status = fresh.status;
  }

  const items = await orderModel.getItems(order.id);
  res.json({
    status, orderNumber: order.order_number,
    paid: ['paid', 'fulfilled'].includes(status) && !order.dispute_status,
    hasPhysical: orderModel.hasPhysical(items),
  });
}

/** What a customer is allowed to see about their own order. */
async function buildCustomerView(order) {
  const items = await orderModel.getItems(order.id);
  const { downloads, content } = await buildOrderLinks(order, items);
  const safe = {
    order_number: order.order_number, status: order.status, currency: order.currency,
    subtotal_cents: order.subtotal_cents, shipping_cents: order.shipping_cents, tax_cents: order.tax_cents,
    total_cents: order.total_cents, created_at: order.created_at, paid_at: order.paid_at,
    shipping_address: order.shipping_address, contact_phone: order.contact_phone, delivery_notes: order.delivery_notes,
    fulfillment_status: order.fulfillment_status, tracking_carrier: order.tracking_carrier,
    tracking_number: order.tracking_number, shipped_at: order.shipped_at, delivered_at: order.delivered_at,
    has_physical: orderModel.hasPhysical(items), refunded_or_disputed: !!order.dispute_status,
  };
  return { order: safe, items, downloads, content };
}

async function getByOrderNumber(req, res) {
  const order = await orderModel.findByOrderNumber(req.params.orderNumber);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (req.customer) {
    if (order.customer_id && String(order.customer_id) !== String(req.customer.id)) {
      return res.status(403).json({ error: 'Not your order' });
    }
    if (!order.customer_id) {
      // A logged-in shopper looking up a guest order must still prove the email.
      const given = String(req.query.email || '').trim().toLowerCase();
      if (!given || given !== String(order.guest_email || '').toLowerCase()) {
        return res.status(403).json({ error: 'Email confirmation required to view this order' });
      }
    }
  } else {
    let orderEmail = order.guest_email;
    if (!orderEmail && order.customer_id) {
      const owner = await customerModel.findById(order.customer_id);
      orderEmail = owner && owner.email;
    }
    const given = String(req.query.email || '').trim().toLowerCase();
    if (!given || !orderEmail || given !== String(orderEmail).trim().toLowerCase()) {
      return res.status(403).json({ error: 'Email confirmation required to view this order' });
    }
  }
  res.json(await buildCustomerView(order));
}

async function listMine(req, res) {
  const orders = await orderModel.listForCustomer(req.customer.id);
  res.json({ orders: orders.map((o) => ({
    order_number: o.order_number, status: o.status, currency: o.currency, total_cents: o.total_cents,
    created_at: o.created_at, fulfillment_status: o.fulfillment_status,
  })) });
}

// ------------------------------- Admin -------------------------------------
async function listAll(req, res) {
  const { status, page, pageSize, q, fulfillment, kind } = req.query;
  const { orders, total } = await orderModel.listAdmin({
    status, q: q ? String(q).slice(0, 80) : undefined, fulfillment, kind,
    page: Math.max(Number(page) || 1, 1), pageSize: Math.min(Number(pageSize) || 30, 100),
  });
  res.json({ orders, total });
}

async function getById(req, res) {
  const order = await orderModel.getAdminDetail(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const items = await orderModel.getItems(order.id);
  const { query } = require('../config/db');
  const payments = (await query(`SELECT id, provider, provider_reference, amount_cents, currency, status, payment_method_type, created_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC`, [order.id])).rows;
  const downloads = (await query(
    `SELECT oi.id AS order_item_id, COALESCE(SUM(dt.download_count),0)::int AS used, MAX(dt.max_downloads) AS max
     FROM order_items oi LEFT JOIN download_tokens dt ON dt.order_item_id = oi.id WHERE oi.order_id = $1 GROUP BY oi.id`, [order.id])).rows;
  res.json({ order, items, payments, downloads });
}

const STATUSES = ['pending', 'paid', 'fulfilled', 'cancelled'];
async function updateStatus(req, res) {
  const { status } = req.body;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const order = await orderModel.updateStatus(req.params.id, status);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json({ order });
}

const FULFILLMENT = ['processing', 'shipped', 'delivered'];
async function updateFulfillment(req, res) {
  const { fulfillmentStatus, trackingCarrier, trackingNumber, adminNotes, notifyCustomer } = req.body;
  if (fulfillmentStatus && !FULFILLMENT.includes(fulfillmentStatus)) return res.status(400).json({ error: 'Invalid fulfilment status' });
  const before = await orderModel.findById(req.params.id);
  if (!before) return res.status(404).json({ error: 'Order not found' });
  if (['pending', 'cancelled'].includes(before.status) && fulfillmentStatus) {
    return res.status(409).json({ error: 'This order has not been paid, so it cannot be shipped' });
  }
  const order = await orderModel.updateFulfillment(req.params.id, {
    fulfillmentStatus, trackingCarrier: trackingCarrier === undefined ? undefined : clip(trackingCarrier, 80),
    trackingNumber: trackingNumber === undefined ? undefined : clip(trackingNumber, 120),
    adminNotes: adminNotes === undefined ? undefined : clip(adminNotes, 2000),
  });
  if (notifyCustomer && fulfillmentStatus && fulfillmentStatus !== before.fulfillment_status && fulfillmentStatus !== 'processing') {
    const detail = await orderModel.getAdminDetail(order.id);
    mailer.sendShippingUpdate({ order: detail, items: await orderModel.getItems(order.id) });
  }
  res.json({ order });
}

async function resendEmail(req, res) {
  const order = await orderModel.findById(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (!['paid', 'fulfilled'].includes(order.status)) return res.status(409).json({ error: 'Only paid orders can be re-sent' });
  await sendPaidEmails(order.id, { adminAlert: false });
  res.json({ message: 'Confirmation email sent' });
}

async function stats(req, res) { res.json(await orderModel.stats(config.currency())); }

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
async function exportCsv(req, res) {
  const rows = await orderModel.exportRows({ status: req.query.status, kind: req.query.kind, fulfillment: req.query.fulfillment });
  const head = ['Order', 'Placed', 'Paid at', 'Status', 'Fulfilment', 'Customer', 'Email', 'Phone', 'Currency', 'Subtotal', 'Shipping', 'Total',
    'Type', 'Recipient', 'Address', 'City', 'Region', 'Country', 'Carrier', 'Tracking', 'Provider', 'Reference'];
  const lines = [head.join(',')];
  for (const o of rows) {
    const a = o.shipping_address || {};
    lines.push([
      o.order_number, o.created_at?.toISOString?.() || o.created_at, o.paid_at?.toISOString?.() || '', o.status, o.fulfillment_status || '',
      o.customer_name || '', o.customer_email || '', o.contact_phone || '', o.currency,
      (o.subtotal_cents / 100).toFixed(2), (o.shipping_cents / 100).toFixed(2), (o.total_cents / 100).toFixed(2),
      [o.has_physical ? 'physical' : '', o.has_digital ? 'digital' : ''].filter(Boolean).join('+'),
      a.recipientName || '', [a.line1, a.line2].filter(Boolean).join(' '), a.city || '', a.stateRegion || '', a.country || '',
      o.tracking_carrier || '', o.tracking_number || '', o.payment_provider || '', o.payment_reference || '',
    ].map(csvCell).join(','));
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="flourishhub-orders-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}

module.exports = {
  checkout, confirm, getByOrderNumber, listMine, listAll, getById, updateStatus, updateFulfillment,
  resendEmail, stats, exportCsv,
};
