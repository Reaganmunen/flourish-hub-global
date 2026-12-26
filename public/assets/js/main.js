/* ============================================================
   FlourishHub: shared chrome for public pages
   Every page has <header id="site-header"></header> and
   <footer id="site-footer"></footer> placeholders; this fills
   them in so the nav and footer only need to be maintained in one place.
   Set window.ACTIVE_NAV before this script runs to highlight the
   current section. Keys: about, team, programmes, rise, horizons, academy, heart, impact, gallery,
   resources, articles, podcasts, events, shop, partner, contact.
   ============================================================ */

/* Contact details shown on the Contact page and in the footer.
   Anything left empty is simply not shown. Fill these in with the
   official details once they are confirmed. */
const SITE = {
  name: 'FlourishHub',
  fullName: 'FlourishHub | The Centre for Human Flourishing',
  tagline: 'Catalysing Human Flourishing. Unlocking Potential. Transforming Lives.',
  contact: {
    email: 'jackywegoki@flourishhubglobal.com',
    phone: '+254 721 299 385',
    location: '',
    website: '',
  },
  social: {
    
    facebook: '',
    instagram: '',
    linkedin: '',
    x: '',
    youtube: '',
    tiktok: '',
  },
};

function renderHeader() {
  const host = document.getElementById('site-header');
  if (!host) return;
  const active = window.ACTIVE_NAV || '';
  const customer = AUTH.getCustomer();

  const link = (href, label, key) =>
    `<a href="${href}" class="${active === key ? 'active' : ''}">${label}</a>`;
  const group = (label, keys, children) => `
    <div class="nav-group ${keys.includes(active) ? 'has-active' : ''}">
      <button type="button" class="nav-group-btn" aria-haspopup="true" aria-expanded="false">${label} <i class="bi bi-chevron-down"></i></button>
      <div class="nav-drop">${children}</div>
    </div>`;

  host.innerHTML = `
    <div class="nav-inner">
      <a href="/index.html" class="brand-mark">
        <img src="/assets/images/logo-flourishhub.jpeg" alt="FlourishHub logo" class="brand-logo-img">
        <span class="brand-text">FlourishHub<small>The Centre for Human Flourishing</small></span>
      </a>
      <nav class="nav-links" id="nav-links" aria-label="Main">
        ${group('About', ['about', 'team'],
          link('/about.html', 'About Us', 'about') +
          link('/team.html', 'Our Team', 'team'))}
        ${group('Divisions', ['div-academy', 'div-research', 'div-restoration', 'div-media', 'impact', 'gallery', 'resources', 'articles', 'podcasts'],
          link('/flourishing-academy.html', 'Flourishing Academy', 'div-academy') +
          link('/research-publications.html', 'Research and Publications', 'div-research') +
          link('/restoration-centre.html', 'Restoration Centre', 'div-restoration') +
          link('/media-communications.html', 'Media and Communications', 'div-media'))}
        ${group('Programmes', ['programmes', 'rise', 'horizons', 'academy', 'heart'],
          link('/programmes.html', 'All Programmes', 'programmes') +
          link('/rise-and-flourish.html', 'Rise &amp; Flourish', 'rise') +
          link('/new-horizons-101.html', 'New Horizons 101', 'horizons') +
          link('/academy.html', 'Peace &amp; Leadership Academy', 'academy') +
          link('/heart-program.html', 'The HEART Program', 'heart'))}
        ${link('/events.html', 'Events', 'events')}
        ${link('/shop.html', 'Shop', 'shop')}
        ${link('/contact.html', 'Contact', 'contact')}
        <a href="/partner.html" class="nav-cta ${active === 'partner' ? 'active' : ''}">Partner With Us</a>
      </nav>
      <div class="nav-actions">
        <a href="${customer ? '/account.html' : '/login.html'}" class="nav-icon-link" title="${customer ? 'My account' : 'Log in'}" aria-label="${customer ? 'My account' : 'Log in'}">
          <i class="bi bi-person"></i>
        </a>
        <a href="/cart.html" class="nav-icon-link" title="Bag" aria-label="Shopping bag">
          <i class="bi bi-bag"></i>
          <span class="cart-badge">0</span>
        </a>
        <button class="nav-toggle" id="nav-toggle" aria-label="Menu" aria-expanded="false"><i class="bi bi-list"></i></button>
      </div>
    </div>`;

  const links = document.getElementById('nav-links');
  const toggle = document.getElementById('nav-toggle');
  toggle.addEventListener('click', () => {
    const open = links.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  // Dropdown groups: click to open (works on touch), close on outside click or Escape.
  const groups = Array.from(host.querySelectorAll('.nav-group'));
  const closeAll = (except) => groups.forEach((g) => {
    if (g !== except) { g.classList.remove('open'); g.querySelector('.nav-group-btn').setAttribute('aria-expanded', 'false'); }
  });
  groups.forEach((g) => {
    const btn = g.querySelector('.nav-group-btn');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = g.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
      closeAll(g);
    });
  });
  document.addEventListener('click', () => closeAll());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAll(); });

  updateCartBadge();
}

function socialLinks() {
  const icons = { facebook: 'facebook', instagram: 'instagram', linkedin: 'linkedin', x: 'twitter-x', youtube: 'youtube', tiktok: 'tiktok' };
  return Object.entries(SITE.social)
    .filter(([, url]) => url)
    .map(([k, url]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" aria-label="${k}"><i class="bi bi-${icons[k] || 'link-45deg'}"></i></a>`)
    .join('');
}

function renderFooter() {
  const host = document.getElementById('site-footer');
  if (!host) return;
  const social = socialLinks();
  const c = SITE.contact;
  host.innerHTML = `
    <div class="container-folio">
      <div class="row gy-4">
        <div class="col-12 col-lg-3">
          <div class="brand-mark" style="color:#fff; font-size:1.2rem; margin-bottom:1rem;">
            <img src="/assets/images/logo-flourishhub.jpeg" alt="FlourishHub logo" class="brand-logo-img" style="filter:none;">
            <span class="brand-text">FlourishHub<small>The Centre for Human Flourishing</small></span>
          </div>
          <p style="color:#b4b5bd; font-size:0.9rem; max-width:34ch;">Catalysing human flourishing. Unlocking potential. Transforming lives. We equip people to grow with purpose, lead with integrity, build peace and create meaningful impact.</p>
          <p style="color:#fff; font-style:italic; font-size:0.95rem;">FlourishHub… nourishing to flourish.</p>
          ${social ? `<div class="foot-social">${social}</div>` : ''}
        </div>
        <div class="col-6 col-md">
          <h5>About</h5>
          <div class="d-flex flex-column gap-2">
            <a href="/about.html">About Us</a>
            <a href="/team.html">Our Team</a>
            <a href="/impact.html">Impact &amp; Stories</a>
          </div>
        </div>
        <div class="col-6 col-md">
          <h5>Divisions</h5>
          <div class="d-flex flex-column gap-2">
            <a href="/flourishing-academy.html">Flourishing Academy</a>
            <a href="/research-publications.html">Research and Publications</a>
            <a href="/restoration-centre.html">Restoration Centre</a>
            <a href="/media-communications.html">Media and Communications</a>
          </div>
        </div>
        <div class="col-6 col-md">
          <h5>Programmes</h5>
          <div class="d-flex flex-column gap-2">
            <a href="/programmes.html">All Programmes</a>
            <a href="/rise-and-flourish.html">Rise &amp; Flourish</a>
            <a href="/new-horizons-101.html">New Horizons 101</a>
            <a href="/academy.html">Peace &amp; Leadership Academy</a>
            <a href="/heart-program.html">The HEART Program</a>
          </div>
        </div>
        <div class="col-6 col-md">
          <h5>Get involved</h5>
          <div class="d-flex flex-column gap-2">
            <a href="/partner.html">Partner With Us</a>
            <a href="/events.html">Events and campaigns</a>
            <a href="/articles.html">Resources</a>
            <a href="/podcasts.html">Podcasts</a>
            <a href="/gallery.html">Gallery</a>
            <a href="/contact.html">Contact</a>
          </div>
        </div>
        <div class="col-6 col-md">
          <h5>Shop</h5>
          <div class="d-flex flex-column gap-2">
            <a href="/shop.html">Books</a>
            <a href="/account.html">My account</a>
            <a href="/order-lookup.html">Track an order</a>
            <a href="/cart.html">My bag</a>
          </div>
        </div>
        <div class="col-6 col-md">
          <h5>Contact</h5>
          <div class="d-flex flex-column gap-2 foot-contact">
            ${c.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : ''}
            ${c.phone ? `<a href="tel:${escapeHtml(c.phone.replace(/\s+/g, ''))}">${escapeHtml(c.phone)}</a>` : ''}
            ${c.location ? `<span>${escapeHtml(c.location)}</span>` : ''}
            <a href="/contact.html">Send an enquiry</a>
          </div>
        </div>
      </div>
      <div class="foot-note d-flex justify-content-between flex-wrap gap-2">
        <span>&copy; ${new Date().getFullYear()} FlourishHub. All rights reserved. Home of The African Garden Centre for Learning and Transformation.</span>
        <span class="foot-legal"><a href="/privacy.html">Privacy Notice</a><a href="/safeguarding.html">Safeguarding</a><a href="/admin/login.html">Staff login</a></span>
      </div>
    </div>`;
}

/* Shared enquiry form handler used by Contact, Partner and the newsletter box.
   formEl needs inputs named name, organization, email, phone, topic, message, consent
   (any can be missing) plus a hidden "website" honeypot field. */
async function submitEnquiry(formEl, source, { successMessage, resetOnSuccess = true } = {}) {
  const btn = formEl.querySelector('button[type="submit"], button:not([type])');
  const data = { source };
  new FormData(formEl).forEach((value, key) => { data[key] = value; });
  data.consent = !!(formEl.elements.consent && formEl.elements.consent.checked);
  const original = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
  try {
    await api('/contact', { method: 'POST', body: data, auth: false });
    toast(successMessage || 'Thank you. We have received your message.');
    if (resetOnSuccess) formEl.reset();
    return true;
  } catch (err) {
    toast(err.message || 'Could not send your message. Please try again.', false);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = original; }
  }
}

/* ============================================================
   Announcement bar
   One line above the header promoting the event or campaign the owner switched on
   with "Show in the announcement bar". The last answer is kept for 5 minutes in
   sessionStorage so the bar paints at once on the next page instead of popping in.
   A visitor who closes it doesn't see that announcement again this session.
   Skipped on the checkout, cart and sign-in pages so it never competes with a purchase.
   ============================================================ */
const ANNOUNCE_SKIP = ['/cart.html', '/checkout-success.html', '/checkout-cancel.html', '/login.html', '/register.html'];

function paintAnnouncement(ev) {
  const header = document.getElementById('site-header');
  const existing = document.querySelector('.announce-bar');
  if (existing) existing.remove();
  if (!header || !ev) return;
  try { if (sessionStorage.getItem('fh_announce_closed') === String(ev.id)) return; } catch (_) {}

  let text = ev.announce_text;
  if (!text) {
    let when = '';
    if (ev.starts_at) {
      try { when = ', ' + new Intl.DateTimeFormat('en-GB', { timeZone: ev.timezone, day: 'numeric', month: 'long' }).format(new Date(ev.starts_at)); } catch (_) {}
    }
    text = ev.title + when;
  }

  const bar = document.createElement('div');
  bar.className = 'announce-bar';
  bar.innerHTML = `
    <a class="announce-link" href="/event.html?slug=${encodeURIComponent(ev.slug)}">${escapeHtml(text)}<span class="announce-more">Find out more</span></a>
    <button type="button" class="announce-close" aria-label="Dismiss announcement"><i class="bi bi-x-lg"></i></button>`;
  bar.querySelector('.announce-close').addEventListener('click', () => {
    try { sessionStorage.setItem('fh_announce_closed', String(ev.id)); } catch (_) {}
    bar.remove();
  });
  header.parentNode.insertBefore(bar, header);
}

async function renderAnnouncement() {
  if (ANNOUNCE_SKIP.includes(location.pathname)) return;
  try {
    const cached = JSON.parse(sessionStorage.getItem('fh_announce') || 'null');
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) { paintAnnouncement(cached.event); return; }
  } catch (_) {}
  try {
    const { event } = await api('/events/announcement', { auth: false });
    try { sessionStorage.setItem('fh_announce', JSON.stringify({ at: Date.now(), event })); } catch (_) {}
    paintAnnouncement(event);
  } catch (_) { /* no bar is better than a broken page */ }
}

document.addEventListener('DOMContentLoaded', () => {
  renderHeader();
  renderFooter();
  renderAnnouncement();
});
/* ---- Thumbnail fallback (used by podcast pages) ----
   Tries other YouTube thumbnail sizes, then falls back to a local drawn placeholder (no external site). */
const THUMB_FALLBACK_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#1b1d22"/><circle cx="8" cy="4.5" r="1.6" fill="none" stroke="#6b6f76" stroke-width=".18"/><path d="M7.5 3.9v1.2l1-.6z" fill="#6b6f76"/></svg>');
function thumbFallback(img) {
  const m = (img.src || '').match(/^(https:\/\/i\.ytimg\.com\/vi\/[\w-]+\/)([\w]+)\.jpg/);
  const order = ['hqdefault', 'mqdefault', 'sddefault', 'maxresdefault', '0', '1', 'default'];
  if (m) {
    const tried = (img.dataset.tried || '').split(',').filter(Boolean);
    tried.push(m[2]);
    const next = order.find((n) => !tried.includes(n));
    if (next) { img.dataset.tried = tried.join(','); img.src = `${m[1]}${next}.jpg`; return; }
  }
  img.onerror = null; img.src = THUMB_FALLBACK_SVG;
}
// A YouTube "not found" thumbnail can still load as a tiny 120x90 gray image; treat that as a failure too.
function thumbCheck(img) { if (img.naturalWidth && img.naturalWidth <= 120 && /ytimg\.com\/vi\/[\w-]+\/(hq|mq|sd|maxres)default/.test(img.src)) thumbFallback(img); }
