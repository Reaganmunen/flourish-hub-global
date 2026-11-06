/* ============================================================
   FlourishHub API client
   Talks to the Express backend at /api. Assumes this frontend is
   served from the same origin (see app.js commented-out static
   mount) so relative URLs + cookies (for admin refresh) just work.
   ============================================================ */

const API_BASE = '/api';

// ---- token storage ----
// Admin session lives in sessionStorage (short-lived, per-tab).
// Customer session lives in localStorage (persist across visits).
function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
}
function readSessionJson(key) {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (_) { return null; }
}
// True when a JWT's exp claim has passed. Used so a stale customer login is
// dropped locally instead of the site showing "logged in" while every
// request is silently treated as a guest.
function tokenExpired(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return !!payload.exp && payload.exp * 1000 < Date.now();
  } catch (_) { return false; }
}

const AUTH = {
  getAdminToken: () => sessionStorage.getItem('fh_admin_token'),
  setAdminToken: (t) => t ? sessionStorage.setItem('fh_admin_token', t) : sessionStorage.removeItem('fh_admin_token'),
  getAdmin: () => readSessionJson('fh_admin'),
  setAdmin: (a) => a ? sessionStorage.setItem('fh_admin', JSON.stringify(a)) : sessionStorage.removeItem('fh_admin'),

  getCustomerToken() {
    const t = localStorage.getItem('fh_customer_token');
    if (t && tokenExpired(t)) { this.logoutCustomer(); return null; }
    return t;
  },
  setCustomerToken: (t) => t ? localStorage.setItem('fh_customer_token', t) : localStorage.removeItem('fh_customer_token'),
  getCustomer() { return this.getCustomerToken() ? readJson('fh_customer') : null; },
  setCustomer: (c) => c ? localStorage.setItem('fh_customer', JSON.stringify(c)) : localStorage.removeItem('fh_customer'),

  logoutCustomer() { this.setCustomerToken(null); this.setCustomer(null); },
  logoutAdmin() { this.setAdminToken(null); this.setAdmin(null); },
};

/**
 * api(path, opts)
 * opts.admin  = true  -> send admin bearer token
 * opts.auth   = false -> send no Authorization header at all (public route)
 * opts.isForm = true  -> body is a FormData (file upload), don't JSON-encode
 */
async function api(path, opts = {}) {
  const { method = 'GET', body, admin = false, auth = true, isForm = false, retry = true } = opts;
  const headers = {};
  if (!isForm) headers['Content-Type'] = 'application/json';
  if (auth) {
    const token = admin ? AUTH.getAdminToken() : AUTH.getCustomerToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
  }

  const res = await fetch(API_BASE + path, {
    method,
    headers,
    credentials: 'include',
    body: body === undefined ? undefined : (isForm ? body : JSON.stringify(body)),
  });

  let data = null;
  try { data = await res.json(); } catch (_) { /* no body, e.g. file download */ }

  // Admin access tokens are short-lived (15m). Try one silent refresh
  // via the httpOnly refresh cookie before giving up.
  if (res.status === 401 && admin && retry) {
    const refreshed = await tryRefreshAdmin();
    if (refreshed) return api(path, { ...opts, retry: false });
  }

  // A rejected customer token means the login has lapsed. Clear it so the
  // header, cart and account page all agree the visitor is logged out.
  if (res.status === 401 && !admin && auth && AUTH.getCustomerToken()) AUTH.logoutCustomer();

  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function tryRefreshAdmin() {
  try {
    const res = await fetch(API_BASE + '/admin/auth/refresh', { method: 'POST', credentials: 'include' });
    if (!res.ok) return false;
    const data = await res.json();
    AUTH.setAdminToken(data.accessToken);
    return true;
  } catch (_) {
    return false;
  }
}

// ---- formatting helpers ----
// Store-wide settings from /api/config (currency, payment provider, shipping, Turnstile key).
// The currency is cached in localStorage so prices format correctly on the very first paint.
const STORE = { currency: localStorage.getItem('fh_currency') || 'USD', config: null };
const CONFIG_READY = fetch(API_BASE + '/config').then((r) => r.json()).then((c) => {
  STORE.config = c;
  if (c.currency) { STORE.currency = c.currency; try { localStorage.setItem('fh_currency', c.currency); } catch (_) {} }
  return c;
}).catch(() => ({}));

function money(cents, currency) {
  if (cents === null || cents === undefined) return '';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || STORE.currency }).format(cents / 100);
}
/** Price of one edition of a book, in cents (falls back to the headline price for older rows). */
function bookEditionPrice(book, format) {
  return format === 'digital'
    ? (book.digital_price_cents ?? book.price_cents)
    : (book.physical_price_cents ?? book.price_cents);
}
/** Shop-card price: one price, or "From X" when the digital and print prices differ. */
function bookPriceLabel(book) {
  const prices = [];
  if (book.is_digital) prices.push(bookEditionPrice(book, 'digital'));
  if (book.is_physical) prices.push(bookEditionPrice(book, 'physical'));
  if (!prices.length) prices.push(book.price_cents);
  const low = Math.min(...prices);
  const differ = prices.some((p) => p !== low);
  return (differ ? 'From ' : '') + money(low, book.currency);
}
function formatDate(d) {
  if (!d) return '';
  return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}
function qs(params) {
  const usp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') usp.set(k, v); });
  const s = usp.toString();
  return s ? `?${s}` : '';
}
function mediaUrl(url) { return url || ''; }
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function toast(msg, ok = true) {
  let el = document.querySelector('.toast-folio');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast-folio';
    document.body.appendChild(el);
  }
  el.style.background = ok ? 'var(--ink)' : 'var(--crimson)';
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}
