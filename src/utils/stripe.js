// src/utils/stripe.js
// Stripe is optional now (PAYMENT_PROVIDER=stripe). The client is created
// lazily so the app boots fine when no Stripe key is configured.
require('dotenv').config();
let client = null;

function getStripe() {
  if (!client) {
    const Stripe = require('stripe');
    client = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return client;
}

async function createCheckoutSession(order, items) {
  const cur = order.currency.toLowerCase();
  const line_items = items.map((item) => ({
    price_data: { currency: cur, product_data: { name: item.title_snapshot }, unit_amount: item.unit_price_cents },
    quantity: item.quantity,
  }));
  if (Number(order.shipping_cents) > 0) {
    line_items.push({
      price_data: { currency: cur, product_data: { name: 'Shipping' }, unit_amount: Number(order.shipping_cents) },
      quantity: 1,
    });
  }
  const success = process.env.STRIPE_SUCCESS_URL;
  const successUrl = success + (success.includes('?') ? '&' : '?') + 'session_id={CHECKOUT_SESSION_ID}';
  return getStripe().checkout.sessions.create({
    mode: 'payment',
    line_items,
    customer_email: order.guest_email || undefined,
    success_url: successUrl,
    cancel_url: process.env.STRIPE_CANCEL_URL,
    metadata: { order_id: String(order.id), order_number: order.order_number },
  });
}

module.exports = { get stripe() { return getStripe(); }, getStripe, createCheckoutSession };
