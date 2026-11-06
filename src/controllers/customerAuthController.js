// src/controllers/customerAuthController.js
const bcrypt = require('bcrypt');
const customerModel = require('../models/customerModel');
const { query } = require('../config/db');
const { signAccessToken } = require('../utils/tokens');
const mailer = require('../utils/mailer');
const orderModel = require('../models/orderModel');
const contentAccessModel = require('../models/contentAccessModel');
const downloadTokenModel = require('../models/downloadTokenModel');
const config = require('../utils/config');

// Customers get a simpler single access-token flow (no refresh/rotation).
// Lower stakes than admin accounts, and it keeps guest checkout simple.
// Their token lives much longer than the 15 minute admin token, otherwise a
// logged-in shopper silently turns into a guest while the browser still
// thinks they are signed in.
const CUSTOMER_TOKEN_EXPIRES = process.env.JWT_CUSTOMER_EXPIRES || '30d';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanEmail(value) {
  return String(value || '').trim().toLowerCase();
}

async function register(req, res) {
  const email = cleanEmail(req.body.email);
  const { password, fullName, phone } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
  if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

  const existing = await customerModel.findByEmail(email);
  if (existing && existing.password_hash) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let customer;
  if (existing) {
    // They checked out as a guest before, so upgrade that record to a full account.
    customer = existing;
    await query(
      `UPDATE customers SET password_hash = $2, full_name = COALESCE($3, full_name), phone = COALESCE($4, phone) WHERE id = $1`,
      [existing.id, passwordHash, fullName || null, phone || null]
    );
  } else {
    customer = await customerModel.create({ email, passwordHash, fullName: fullName || null, phone: phone || null });
  }

  const accessToken = signAccessToken({ sub: customer.id, email, type: 'customer' }, CUSTOMER_TOKEN_EXPIRES);
  mailer.sendWelcome({ email, fullName: fullName || customer.full_name }); // fire and forget
  res.status(201).json({
    accessToken,
    customer: { id: customer.id, email, fullName: fullName || customer.full_name || null },
  });
}

async function login(req, res) {
  const email = cleanEmail(req.body.email);
  const { password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });

  const customer = await customerModel.findByEmail(email);
  if (!customer || !customer.password_hash) return res.status(401).json({ error: 'Invalid credentials' });

  const valid = await bcrypt.compare(password, customer.password_hash);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

  const accessToken = signAccessToken(
    { sub: customer.id, email: customer.email, type: 'customer' },
    CUSTOMER_TOKEN_EXPIRES
  );
  res.json({
    accessToken,
    customer: { id: customer.id, email: customer.email, fullName: customer.full_name },
  });
}

async function me(req, res) {
  const customer = await customerModel.findById(req.customer.id);
  res.json({ customer });
}

// ---------------- profile, address book, library ----------------
async function updateProfile(req, res) {
  const fullName = req.body.fullName === undefined ? undefined : String(req.body.fullName).trim().slice(0, 120);
  const phone = req.body.phone === undefined ? undefined : String(req.body.phone).replace(/[^\d+\s()-]/g, '').slice(0, 25);
  res.json({ customer: await customerModel.updateProfile(req.customer.id, { fullName, phone }) });
}

async function listAddresses(req, res) {
  res.json({ addresses: await customerModel.listAddresses(req.customer.id) });
}

async function addAddress(req, res) {
  const b = req.body;
  const clip = (v, n) => String(v ?? '').trim().slice(0, n);
  const addr = {
    label: clip(b.label, 40) || 'Home', recipientName: clip(b.recipientName, 120), phone: clip(b.phone, 25).replace(/[^\d+\s()-]/g, ''),
    line1: clip(b.line1, 160), line2: clip(b.line2, 160), city: clip(b.city, 80),
    stateRegion: clip(b.stateRegion, 80), postalCode: clip(b.postalCode, 20), country: clip(b.country, 80), isDefault: !!b.isDefault,
  };
  if (!addr.line1 || !addr.city || !addr.country) return res.status(400).json({ error: 'Address line 1, city and country are required' });
  res.status(201).json({ address: await customerModel.addAddress(req.customer.id, addr) });
}

async function removeAddress(req, res) {
  const gone = await customerModel.deleteAddress(req.customer.id, req.params.id);
  if (!gone) return res.status(404).json({ error: 'Address not found' });
  res.json({ message: 'Deleted' });
}

async function makeDefaultAddress(req, res) {
  await customerModel.setDefaultAddress(req.customer.id, req.params.id);
  res.json({ message: 'Default address updated' });
}

/** "My library": purchased digital books (fresh download links) + unlocked articles/podcasts. */
async function library(req, res) {
  const orders = (await orderModel.listForCustomer(req.customer.id))
    .filter((o) => ['paid', 'fulfilled'].includes(o.status) && !o.dispute_status);
  const books = [];
  for (const o of orders) {
    const items = await orderModel.getItems(o.id);
    for (const it of items) {
      if (it.item_type !== 'book' || !it.book_id || !it.is_digital) continue;
      const { rows } = await query(`SELECT is_digital, digital_file_id FROM books WHERE id = $1`, [it.book_id]);
      if (!rows[0] || !rows[0].is_digital || !rows[0].digital_file_id) continue;
      const tok = await downloadTokenModel.ensureForOrderItem(it.id);
      books.push({ title: it.title_snapshot, orderNumber: o.order_number, purchasedAt: o.created_at,
        downloadUrl: tok ? `${config.siteUrl()}/api/downloads/${tok.token}` : null });
    }
  }
  const content = await contentAccessModel.listLibrary(req.customer.id);
  res.json({ books, content });
}

module.exports = { register, login, me, updateProfile, listAddresses, addAddress, removeAddress, makeDefaultAddress, library };
