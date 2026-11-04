// src/utils/mailer.js
// Transactional email over SMTP, tuned for Zoho Mail (works with any SMTP host).
// Never throws: a mail problem must never break checkout or a contact form.
//
// Zoho settings (see DEPLOYMENT.md):
//   SMTP_HOST=smtp.zoho.com   (smtp.zoho.eu / smtp.zoho.in / smtppro.zoho.com depending on your data centre / plan)
//   SMTP_PORT=465             (SSL)  or 587 (STARTTLS)
//   SMTP_USER=orders@yourdomain.org
//   SMTP_PASS=<Zoho application-specific password>
//   SMTP_FROM="FlourishHub <orders@yourdomain.org>"   (must be the account or one of its aliases)
const config = require('./config');
let transporter = null;

function getTransporter() {
  if (transporter !== null) return transporter || null;
  try {
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) { transporter = false; return null; }
    const nodemailer = require('nodemailer');
    const port = Number(process.env.SMTP_PORT) || 465;
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      pool: true, maxConnections: 2,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    });
    return transporter;
  } catch (err) {
    console.error('Mailer disabled:', err.message);
    transporter = false;
    return null;
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const fmt = (cents, currency) => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(cents) / 100); }
  catch (_) { return `${currency} ${(Number(cents) / 100).toFixed(2)}`; }
};

async function sendMail({ to, subject, html, text, replyTo }) {
  const t = getTransporter();
  if (!t || !to) return false;
  try {
    await t.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to, subject, html, text, replyTo,
    });
    return true;
  } catch (err) {
    console.error(`Email "${subject}" to ${to} failed:`, err.message);
    return false;
  }
}

function layout(heading, inner) {
  return `<!doctype html><html><body style="margin:0;background:#f4f4f6;font-family:Arial,Helvetica,sans-serif;color:#1c1d21;">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px;">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #e3e4e8;">
      <tr><td style="padding:22px 28px;border-bottom:3px solid #b3123b;"><strong style="font-size:18px;">FlourishHub</strong><br><span style="font-size:12px;color:#6b6f76;">The Centre for Human Flourishing</span></td></tr>
      <tr><td style="padding:28px;font-size:15px;line-height:1.55;">
        <h2 style="margin:0 0 14px;font-size:20px;">${esc(heading)}</h2>
        ${inner}
      </td></tr>
      <tr><td style="padding:16px 28px;background:#fafafb;font-size:12px;color:#6b6f76;">
        You are receiving this email because of an action on ${esc(config.siteUrl())}. Questions? Just reply to this email.
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}

const button = (url, label) =>
  `<a href="${esc(url)}" style="display:inline-block;background:#b3123b;color:#fff;text-decoration:none;padding:10px 18px;border-radius:3px;font-weight:bold;font-size:14px;">${esc(label)}</a>`;

function addressText(a) {
  if (!a) return '';
  return [a.recipientName, a.line1, a.line2, [a.city, a.stateRegion].filter(Boolean).join(', '), a.postalCode, a.country].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
async function sendOrderConfirmation({ order, items, downloads = [], content = [], accountLink = false }) {
  const to = order.guest_email || order.customer_email;
  if (!to) return false;
  const cur = order.currency;
  const rows = items.map((i) => `<tr><td style="padding:6px 0;">${esc(i.title_snapshot)} &times; ${i.quantity}</td><td align="right" style="padding:6px 0;">${esc(fmt(i.line_total_cents, cur))}</td></tr>`).join('');
  const hasPhysical = !!order.has_physical;
  const trackUrl = `${config.siteUrl()}/order-lookup.html?order=${encodeURIComponent(order.order_number)}`;

  let inner = `<p>Thank you${order.guest_full_name ? ', ' + esc(order.guest_full_name.split(' ')[0]) : ''}! We have received your payment for order <strong>${esc(order.order_number)}</strong>.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e4e8;border-bottom:1px solid #e3e4e8;margin:14px 0;">${rows}
    ${Number(order.shipping_cents) > 0 ? `<tr><td style="padding:6px 0;color:#6b6f76;">Shipping</td><td align="right">${esc(fmt(order.shipping_cents, cur))}</td></tr>` : ''}
    <tr><td style="padding:8px 0;"><strong>Total paid</strong></td><td align="right"><strong>${esc(fmt(order.total_cents, cur))}</strong></td></tr></table>`;

  if (downloads.length) {
    inner += `<h3 style="margin:20px 0 8px;font-size:16px;">Your digital downloads</h3>`;
    inner += downloads.map((d) => `<p style="margin:8px 0;">${esc(d.title)}<br>${button(d.url, 'Download')}</p>`).join('');
    inner += `<p style="font-size:13px;color:#6b6f76;">Download links expire after ${config.downloadExpiryDays()} days and work ${config.downloadMax()} times. You can always get a fresh link from the order page below.</p>`;
  }
  if (content.length) {
    inner += `<h3 style="margin:20px 0 8px;font-size:16px;">Your members&rsquo; content</h3>`;
    inner += content.map((c) => `<p style="margin:8px 0;">${esc(c.title)}<br>${button(c.url, 'Open')}</p>`).join('');
    if (!accountLink) inner += `<p style="font-size:13px;color:#6b6f76;">These links are personal to you. Please do not share them.</p>`;
  }
  if (hasPhysical) {
    inner += `<h3 style="margin:20px 0 8px;font-size:16px;">Delivery</h3>
    <p style="white-space:pre-line;margin:0 0 8px;">${esc(addressText(order.shipping_address))}${order.contact_phone ? '\nPhone: ' + esc(order.contact_phone) : ''}</p>
    <p style="font-size:13px;color:#6b6f76;">We will email you again when your parcel is on its way.</p>`;
  }
  inner += `<p style="margin-top:22px;">${button(trackUrl, 'View my order')}</p>`;

  return sendMail({
    to,
    subject: `Your FlourishHub order ${order.order_number}`,
    html: layout('Order confirmed', inner),
    text: `Thank you! Order ${order.order_number} is confirmed.\n\n` +
      downloads.map((d) => `${d.title}: ${d.url}`).join('\n') + (downloads.length ? '\n\n' : '') +
      content.map((c) => `${c.title}: ${c.url}`).join('\n') + (content.length ? '\n\n' : '') +
      `View your order: ${trackUrl}`,
  });
}

async function sendShippingUpdate({ order, items }) {
  const to = order.guest_email || order.customer_email;
  if (!to) return false;
  const trackUrl = `${config.siteUrl()}/order-lookup.html?order=${encodeURIComponent(order.order_number)}`;
  const shipped = order.fulfillment_status === 'delivered' ? 'has been delivered' : 'is on its way';
  const inner = `<p>Good news: your order <strong>${esc(order.order_number)}</strong> ${shipped}.</p>
    ${order.tracking_carrier || order.tracking_number ? `<p><strong>Courier:</strong> ${esc(order.tracking_carrier || '-')}<br><strong>Tracking / reference:</strong> ${esc(order.tracking_number || '-')}</p>` : ''}
    <p style="white-space:pre-line;color:#6b6f76;">${esc(addressText(order.shipping_address))}</p>
    <p>${items.filter((i) => !i.is_digital || i.item_type === 'book').map((i) => esc(i.title_snapshot) + ' &times; ' + i.quantity).join('<br>')}</p>
    <p style="margin-top:20px;">${button(trackUrl, 'Track my order')}</p>`;
  return sendMail({
    to,
    subject: `Your order ${order.order_number} ${shipped}`,
    html: layout('Order update', inner),
    text: `Your order ${order.order_number} ${shipped}. ${order.tracking_number ? 'Tracking: ' + order.tracking_number : ''}\n${trackUrl}`,
  });
}

async function notifyAdminNewOrder({ order, items }) {
  const to = process.env.ORDER_NOTIFY_TO || process.env.ENQUIRY_NOTIFY_TO;
  if (!to) return false;
  const cur = order.currency;
  const inner = `<p>New paid order <strong>${esc(order.order_number)}</strong> for <strong>${esc(fmt(order.total_cents, cur))}</strong>.</p>
    <p>${items.map((i) => esc(i.title_snapshot) + ' &times; ' + i.quantity).join('<br>')}</p>
    <p>Customer: ${esc(order.guest_full_name || '')} ${esc(order.guest_email || order.customer_email || '')}${order.contact_phone ? '<br>Phone: ' + esc(order.contact_phone) : ''}</p>
    ${order.has_physical ? `<p><strong>Needs shipping to:</strong><br><span style="white-space:pre-line;">${esc(addressText(order.shipping_address))}</span></p>` : '<p>Digital only: delivered automatically.</p>'}
    <p>${button(config.siteUrl() + '/admin/orders.html', 'Open orders')}</p>`;
  return sendMail({ to, subject: `New order ${order.order_number}${order.has_physical ? ' (ship)' : ''}`, html: layout('New order', inner), text: `New order ${order.order_number}` });
}

async function notifyNewEnquiry(enquiry) {
  const to = process.env.ENQUIRY_NOTIFY_TO;
  if (!to) return false;
  const lines = [
    `Type: ${enquiry.source}`, `Topic: ${enquiry.topic || '-'}`, `Name: ${enquiry.name || '-'}`,
    `Organisation: ${enquiry.organization || '-'}`, `Email: ${enquiry.email}`, `Phone: ${enquiry.phone || '-'}`,
    '', enquiry.message || '(no message)',
  ];
  return sendMail({
    to, replyTo: enquiry.email,
    subject: `New FlourishHub ${enquiry.source} enquiry${enquiry.topic ? ': ' + enquiry.topic : ''}`,
    text: lines.join('\n'),
  });
}

async function sendEnquiryAutoReply(enquiry) {
  if (!enquiry.email) return false;
  const newsletter = enquiry.source === 'newsletter';
  const inner = newsletter
    ? `<p>Thank you for subscribing. You will hear from us soon.</p>`
    : `<p>Hello ${esc((enquiry.name || '').split(' ')[0] || 'there')},</p><p>Thank you for getting in touch. We have received your message and will reply as soon as we can, usually within 2 working days.</p>`;
  return sendMail({
    to: enquiry.email,
    subject: newsletter ? 'Welcome to FlourishHub' : 'We received your message',
    html: layout(newsletter ? 'Welcome' : 'Message received', inner),
    text: newsletter ? 'Thank you for subscribing to FlourishHub.' : 'Thank you for contacting FlourishHub. We will reply soon.',
  });
}

async function sendWelcome({ email, fullName }) {
  const inner = `<p>Hello ${esc((fullName || '').split(' ')[0] || 'there')}, your FlourishHub account is ready.</p>
    <p>Your account keeps your orders, saved delivery addresses and any books or members&rsquo; content you buy.</p>
    <p>${button(config.siteUrl() + '/account.html', 'Go to my account')}</p>`;
  return sendMail({ to: email, subject: 'Welcome to FlourishHub', html: layout('Welcome', inner), text: `Your FlourishHub account is ready: ${config.siteUrl()}/account.html` });
}

module.exports = { sendMail, notifyNewEnquiry, sendEnquiryAutoReply, sendOrderConfirmation, sendShippingUpdate, notifyAdminNewOrder, sendWelcome };
