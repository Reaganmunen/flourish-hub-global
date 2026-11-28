// src/utils/brevo.js
// Thin client for Brevo's REST API (v3). Brevo handles the list, the sending, the
// unsubscribe links, bounces and open/click stats. Zoho keeps handling orders and
// enquiries (src/utils/mailer.js) - the two never overlap.
//
// Needs Node 18+ (global fetch). No extra npm packages.
//
//   BREVO_API_KEY=xkeysib-...
//   BREVO_LIST_ID=3                       numeric id of the subscribers list in Brevo
//   BREVO_SENDER_EMAIL=news@yourdomain.org  must be a verified sender in Brevo
//   BREVO_SENDER_NAME=FlourishHub
//   BREVO_REPLY_TO=hello@yourdomain.org   (optional; replies land in your Zoho inbox)
const BASE = 'https://api.brevo.com/v3';

const listId = () => Number(process.env.BREVO_LIST_ID) || 0;
const configured = () => !!(process.env.BREVO_API_KEY && listId());

async function call(method, path, body) {
  if (!process.env.BREVO_API_KEY) {
    const err = new Error('BREVO_API_KEY is not set');
    err.status = 503;
    throw err;
  }
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { /* non-JSON body */ }
  if (!res.ok) {
    const err = new Error(`Brevo ${method} ${path} failed (${res.status}): ${(data && data.message) || text.slice(0, 200)}`);
    err.status = res.status;
    err.code = data && data.code;
    throw err;
  }
  return data;
}

/** Add or update one contact on the newsletter list. */
async function upsertContact({ email, firstName, resubscribe = false }) {
  const body = {
    email,
    listIds: [listId()],
    updateEnabled: true,
    attributes: firstName ? { FIRSTNAME: firstName } : undefined,
  };
  // Only lift the blocklist flag when the person has just asked to come back.
  if (resubscribe) body.emailBlacklisted = false;
  return call('POST', '/contacts', body);
}

/** Take someone off the list (used when we unsubscribe them from our side). */
async function removeFromList(email) {
  return call('POST', `/contacts/lists/${listId()}/contacts/remove`, { emails: [email] });
}

/** Bulk-load contacts (used once to back-fill existing newsletter sign-ups). */
async function importContacts(contacts) {
  return call('POST', '/contacts/import', {
    jsonBody: contacts.map((c) => ({ email: c.email, attributes: c.firstName ? { FIRSTNAME: c.firstName } : {} })),
    listIds: [listId()],
    updateExistingContacts: true,
    emptyContactsAttributes: false,
  });
}

function campaignBody({ name, subject, preheader, html, scheduledAt }) {
  const body = {
    name,
    subject,
    previewText: preheader || undefined,
    sender: {
      name: process.env.BREVO_SENDER_NAME || 'FlourishHub',
      email: process.env.BREVO_SENDER_EMAIL,
    },
    htmlContent: html,
    recipients: { listIds: [listId()] },
    utmCampaignValue: 'flourishhub-newsletter',
  };
  if (process.env.BREVO_REPLY_TO) body.replyTo = process.env.BREVO_REPLY_TO;
  if (scheduledAt && new Date(scheduledAt).getTime() > Date.now() + 60 * 1000) {
    body.scheduledAt = new Date(scheduledAt).toISOString();
  }
  return body;
}

async function createCampaign(fields) {
  if (!process.env.BREVO_SENDER_EMAIL) throw new Error('BREVO_SENDER_EMAIL is not set');
  const data = await call('POST', '/emailCampaigns', campaignBody(fields));
  return data.id;
}

async function updateCampaign(id, fields) {
  const { sender, recipients, ...rest } = campaignBody(fields); // keep sender/list as created
  return call('PUT', `/emailCampaigns/${id}`, { ...rest, sender, recipients });
}

const sendNow = (id) => call('POST', `/emailCampaigns/${id}/sendNow`);
const sendTest = (id, emails) => call('POST', `/emailCampaigns/${id}/sendTest`, { emailTo: emails });

async function getCampaignStats(id) {
  const data = await call('GET', `/emailCampaigns/${id}?statistics=globalStats`);
  const s = (data && data.statistics && data.statistics.globalStats) || {};
  return {
    status: data && data.status,
    sent: s.sent || 0,
    delivered: s.delivered || 0,
    uniqueViews: s.uniqueViews || 0,
    uniqueClicks: s.uniqueClicks || 0,
    unsubscriptions: s.unsubscriptions || 0,
    hardBounces: s.hardBounces || 0,
    softBounces: s.softBounces || 0,
    complaints: s.complaints || 0,
  };
}

module.exports = {
  configured, listId, upsertContact, removeFromList, importContacts,
  createCampaign, updateCampaign, sendNow, sendTest, getCampaignStats,
};
