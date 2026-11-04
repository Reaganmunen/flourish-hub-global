// src/utils/paystack.js
// Paystack Kenya: hosted checkout (cards + M-Pesa). Card/phone details are
// entered on Paystack's page, never on our server (keeps us at PCI SAQ-A).
// Amounts are always in the smallest unit (cents), same as our *_cents columns.
const crypto = require('crypto');
const BASE = 'https://api.paystack.co';

function secret() {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw Object.assign(new Error('Payments are not configured yet'), { status: 503 });
  return key;
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === false) {
    const err = new Error(data.message || `Paystack error (${res.status})`);
    err.status = 502;
    throw err;
  }
  return data.data;
}

async function initializeTransaction({ email, amountCents, currency, reference, callbackUrl, metadata }) {
  return call('POST', '/transaction/initialize', {
    email,
    amount: Number(amountCents),
    currency: String(currency).toUpperCase(),
    reference,
    callback_url: callbackUrl,
    metadata,
  });
}

function verifyTransaction(reference) {
  return call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
}

/** Paystack signs the RAW body with HMAC-SHA512 using the secret key. */
function verifyWebhookSignature(rawBody, signature) {
  if (!signature || !process.env.PAYSTACK_SECRET_KEY) return false;
  const expected = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { initializeTransaction, verifyTransaction, verifyWebhookSignature };
