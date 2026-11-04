// src/controllers/paymentController.js
// Webhooks from the payment provider. Signature-verified, amount-checked, idempotent.
// The browser redirect (thank-you page) never marks anything paid by itself; it only
// asks /api/orders/confirm, which re-verifies with the provider server-to-server.
const paystack = require('../utils/paystack');
const orderModel = require('../models/orderModel');
const { markOrderPaid, handleReversal } = require('../services/orderFulfillment');

// ---------------------------- Paystack ---------------------------------------
async function handlePaystackWebhook(req, res) {
  const signature = req.headers['x-paystack-signature'];
  if (!paystack.verifyWebhookSignature(req.body, signature)) {
    console.error('Paystack webhook: bad signature');
    return res.status(400).send('Invalid signature');
  }
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch (_) { return res.status(400).send('Bad payload'); }

  try {
    const data = event.data || {};
    if (event.event === 'charge.success') {
      const order = await orderModel.findByPaymentReference(data.reference);
      if (order) {
        await markOrderPaid(order, {
          provider: 'paystack', reference: data.reference,
          amountCents: data.amount, currency: data.currency,
          methodType: data.channel, raw: { id: data.id, channel: data.channel, status: data.status, paid_at: data.paid_at },
        });
      } else console.error('Paystack webhook: no order for reference', data.reference);
    } else if (event.event === 'charge.dispute.create' || event.event === 'refund.processed') {
      const ref = data.transaction?.reference || data.transaction_reference || data.reference;
      const order = ref ? await orderModel.findByPaymentReference(ref) : null;
      if (order) {
        const kind = event.event === 'refund.processed' ? 'refunded' : 'disputed';
        await handleReversal(order, kind, `Paystack reported ${event.event} for reference ${ref}.`);
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Paystack webhook error:', err);
    res.status(500).json({ error: 'Webhook handler failed' }); // Paystack retries on non-200
  }
}

// ---------------------------- Stripe (optional) -------------------------------
async function handleStripeWebhook(req, res) {
  const { getStripe } = require('../utils/stripe');
  const stripe = getStripe();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Stripe webhook signature failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await fulfillStripeSession(event.data.object);
        break;
      case 'checkout.session.expired': {
        const order = await orderModel.findByStripeSessionId(event.data.object.id);
        if (order && order.status === 'pending') await orderModel.updateStatus(order.id, 'cancelled');
        break;
      }
      case 'charge.dispute.created': {
        const pi = event.data.object.payment_intent;
        const order = pi ? await orderModel.findByPaymentIntentId(pi) : null;
        if (order) await handleReversal(order, 'disputed', 'Stripe reported a chargeback/dispute.');
        break;
      }
      case 'charge.refunded': {
        const pi = event.data.object.payment_intent;
        const order = pi ? await orderModel.findByPaymentIntentId(pi) : null;
        if (order) await handleReversal(order, 'refunded', 'Stripe reported a refund.');
        break;
      }
      default: break;
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook error:', err);
    res.status(500).json({ error: 'Webhook handler failed' });
  }
}

async function fulfillStripeSession(session) {
  const order = await orderModel.findByStripeSessionId(session.id);
  if (!order) { console.error(`No order found for Stripe session ${session.id}`); return { ok: false }; }
  // Delayed methods complete the session before the money arrives: wait for async_payment_succeeded.
  if (session.payment_status && !['paid', 'no_payment_required'].includes(session.payment_status)) return { ok: false, pending: true };
  return markOrderPaid(order, {
    provider: 'stripe', reference: session.id, intentId: session.payment_intent,
    amountCents: session.amount_total, currency: session.currency,
    methodType: session.payment_method_types?.[0], raw: { id: session.id, payment_status: session.payment_status },
  });
}

module.exports = { handlePaystackWebhook, handleStripeWebhook, fulfillStripeSession };
