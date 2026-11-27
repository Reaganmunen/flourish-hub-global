/* ============================================================
   FlourishHub events: shared helpers
   Used by events.html, event.html, the homepage "Coming up" block and the admin.
   Needs api.js first (api, qs, escapeHtml).

   Times: the API sends each event's real start/end (ISO, UTC) plus the IANA time zone it
   was entered in. Everything is formatted IN THAT ZONE, so an in-person event shows the
   venue's local time to every visitor, wherever they are.
   ============================================================ */

const EVENT_FORMATS = { in_person: 'In person', online: 'Online', hybrid: 'In person and online' };

/* ---------- dates ---------- */
function evFmt(iso, tz, opts) {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }).format(new Date(iso)); }
  catch (_) { return new Intl.DateTimeFormat('en-GB', opts).format(new Date(iso)); }
}
function evDayKey(iso, tz) { return evFmt(iso, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }); }

/** Where an event is in its life: cancelled, past, upcoming, live (running now) or ongoing (no dates). */
function evState(ev) {
  if (ev.status === 'cancelled') return 'cancelled';
  const now = Date.now();
  const start = ev.starts_at ? Date.parse(ev.starts_at) : null;
  const end = ev.effective_end ? Date.parse(ev.effective_end) : null;
  if (end !== null && end < now) return 'past';
  if (start !== null && start > now) return 'upcoming';
  return start === null ? 'ongoing' : 'live';
}

/** { date, time } as display text. Either can be '' when it does not apply. */
function evWhen(ev) {
  const tz = ev.timezone;
  if (!ev.starts_at) {
    return { date: ev.ends_at ? 'Until ' + evFmt(ev.ends_at, tz, { day: 'numeric', month: 'long', year: 'numeric' }) : 'Ongoing', time: '' };
  }
  const hasEnd = !!ev.ends_at;
  const sameDay = !hasEnd || evDayKey(ev.starts_at, tz) === evDayKey(ev.ends_at, tz);
  const clock = (iso, zone) => evFmt(iso, tz, { hour: 'numeric', minute: '2-digit', hour12: true, ...(zone ? { timeZoneName: 'short' } : {}) });

  if (sameDay) {
    return {
      date: evFmt(ev.starts_at, tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      time: hasEnd ? `${clock(ev.starts_at)} to ${clock(ev.ends_at, true)}` : clock(ev.starts_at, true),
    };
  }
  const sameYear = evFmt(ev.starts_at, tz, { year: 'numeric' }) === evFmt(ev.ends_at, tz, { year: 'numeric' });
  const from = evFmt(ev.starts_at, tz, sameYear ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' });
  const to = evFmt(ev.ends_at, tz, { day: 'numeric', month: 'long', year: 'numeric' });
  return { date: `${from} to ${to}`, time: `Starts ${clock(ev.starts_at, true)}` };
}

/** Short date for compact lists, e.g. "14 Mar 2027". */
function evShortDate(ev) {
  if (!ev.starts_at) return ev.ends_at ? 'Until ' + evFmt(ev.ends_at, ev.timezone, { day: 'numeric', month: 'short' }) : 'Ongoing';
  return evFmt(ev.starts_at, ev.timezone, { day: 'numeric', month: 'short', year: 'numeric' });
}

function evPlace(ev) {
  return [EVENT_FORMATS[ev.format], ev.location].filter(Boolean).join(', ');
}

/* ---------- links ---------- */
function evUrl(ev) { return '/event.html?slug=' + encodeURIComponent(ev.slug); }

/** Same rule the server applies. Anything else is dropped rather than rendered. */
function evSafeLink(url) { return /^(https?:\/\/|mailto:|\/(?!\/))/i.test(url || '') ? url : ''; }

function evCta(ev, cls) {
  const state = evState(ev);
  const href = evSafeLink(ev.cta_url);
  if (!href || state === 'cancelled' || state === 'past') return '';
  const label = ev.cta_label || (ev.kind === 'campaign' ? 'Get involved' : 'Reserve your spot');
  const external = /^https?:\/\//i.test(href) && !href.startsWith(location.origin);
  return `<a href="${escapeHtml(href)}" class="btn-folio ${cls || 'btn-folio-primary'}"${external ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(label)}</a>`;
}

/* ---------- pieces of markup ---------- */

/** The poster the owner uploaded; otherwise the date (or "Campaign") set in type on solid colour. */
function evPoster(ev) {
  if (ev.image_url) {
    return `<div class="ev-poster"><img src="${escapeHtml(ev.image_url)}" alt="Poster for ${escapeHtml(ev.title)}" loading="lazy"></div>`;
  }
  const tone = ev.kind === 'campaign' ? ' is-campaign' : '';
  if (ev.starts_at) {
    return `<div class="ev-poster is-type${tone}" aria-hidden="true"><span class="ev-poster-day">${evFmt(ev.starts_at, ev.timezone, { day: 'numeric' })}</span><span class="ev-poster-month">${evFmt(ev.starts_at, ev.timezone, { month: 'long', year: 'numeric' })}</span></div>`;
  }
  return `<div class="ev-poster is-type${tone}" aria-hidden="true"><span class="ev-poster-day">Campaign</span></div>`;
}

function evFacts(ev) {
  const when = evWhen(ev);
  const rows = [
    ['Date', when.date],
    ['Time', when.time],
    ['Where', evPlace(ev)],
    ['Cost', ev.price_label],
  ].filter(([, value]) => value);
  return `<dl class="ev-facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}</dl>`;
}

function evStatusLine(ev) {
  const state = evState(ev);
  if (state === 'cancelled') return '<p class="ev-cancelled">This has been cancelled.</p>';
  if (state === 'live') return '<p class="ev-live">Happening now.</p>';
  return '';
}

/** Live "Starts in 12 days 4 hours..." line. Call startCountdowns(root) after inserting. */
function evCountdown(ev) {
  return evState(ev) === 'upcoming' && ev.starts_at
    ? `<p class="ev-count" role="timer" data-start="${escapeHtml(ev.starts_at)}"></p>`
    : '';
}

function startCountdowns(root) {
  (root || document).querySelectorAll('.ev-count[data-start]').forEach((el) => {
    if (el._timer) return;
    const target = Date.parse(el.dataset.start);
    const unit = (n, word) => `<span class="ev-num">${n}</span> ${word}${n === 1 ? '' : 's'}`;
    const tick = () => {
      // The list is re-rendered when the filter changes; stop timers on elements that are gone.
      if (!el.isConnected) { clearInterval(el._timer); return; }
      let s = Math.floor((target - Date.now()) / 1000);
      if (s <= 0) { el.textContent = 'Starting now'; clearInterval(el._timer); return; }
      const d = Math.floor(s / 86400); s %= 86400;
      const h = Math.floor(s / 3600); s %= 3600;
      const m = Math.floor(s / 60); s %= 60;
      el.innerHTML = `Starts in ${unit(d, 'day')} ${unit(h, 'hour')} ${unit(m, 'minute')} ${unit(s, 'second')}`;
    };
    tick();
    el._timer = setInterval(tick, 1000);
  });
}

/* ---------- blocks ---------- */

/** The lead event: big poster, facts, countdown and call to action. */
function evFeatured(ev, headingTag) {
  const h = headingTag || 'h2';
  return `
    <article class="ev-featured">
      <a class="ev-featured-media" href="${evUrl(ev)}" tabindex="-1" aria-hidden="true">${evPoster(ev)}</a>
      <div class="ev-featured-body">
        <${h}><a href="${evUrl(ev)}">${escapeHtml(ev.title)}</a></${h}>
        ${evCountdown(ev)}
        ${evFacts(ev)}
        ${ev.summary ? `<p class="ev-summary">${escapeHtml(ev.summary)}</p>` : ''}
        ${evStatusLine(ev)}
        <div class="ev-actions">${evCta(ev) || `<a href="${evUrl(ev)}" class="btn-folio btn-folio-primary">See details</a>`}${evCta(ev) ? `<a href="${evUrl(ev)}" class="ev-link">Details</a>` : ''}</div>
      </div>
    </article>`;
}

/** A row in the "Coming up" list. */
function evRow(ev) {
  const cancelled = ev.status === 'cancelled';
  return `
    <article class="ev-row${cancelled ? ' is-cancelled' : ''}">
      <a class="ev-row-media" href="${evUrl(ev)}" tabindex="-1" aria-hidden="true">${evPoster(ev)}</a>
      <div class="ev-row-body">
        <h3><a href="${evUrl(ev)}">${escapeHtml(ev.title)}</a></h3>
        ${evFacts(ev)}
        ${ev.summary ? `<p class="ev-summary">${escapeHtml(ev.summary)}</p>` : ''}
        ${evStatusLine(ev)}
        <div class="ev-actions">${evCta(ev) ? evCta(ev) + `<a href="${evUrl(ev)}" class="ev-link">Details</a>` : `<a href="${evUrl(ev)}" class="ev-link">See details</a>`}</div>
      </div>
    </article>`;
}

/** Compact item: a date block beside the title and place. Used on the homepage and the event page. */
function evMini(ev) {
  const tone = ev.kind === 'campaign' ? ' is-campaign' : '';
  const date = ev.starts_at
    ? `<span class="ev-mini-day">${evFmt(ev.starts_at, ev.timezone, { day: 'numeric' })}</span><span>${evFmt(ev.starts_at, ev.timezone, { month: 'short' })}</span>`
    : '<span class="ev-mini-day">&infin;</span><span>Ongoing</span>';
  return `
    <a class="ev-mini" href="${evUrl(ev)}">
      <span class="ev-mini-date${tone}" aria-hidden="true">${date}</span>
      <span>
        <span class="ev-mini-title">${escapeHtml(ev.title)}</span>
        <span class="ev-mini-meta">${escapeHtml(evShortDate(ev))}${evPlace(ev) ? ', ' + escapeHtml(evPlace(ev)) : ''}</span>
      </span>
    </a>`;
}

/** A line in the "Past events" list. */
function evPastRow(ev) {
  return `
    <a class="ev-past-row" href="${evUrl(ev)}">
      <span class="ev-past-date">${escapeHtml(evShortDate(ev))}</span>
      <span class="ev-past-title">${escapeHtml(ev.title)}</span>
      <span class="ev-past-place">${escapeHtml(evPlace(ev))}</span>
    </a>`;
}

/** Picks the lead item: the first one the owner marked as featured, else the soonest. Cancelled items never lead. */
function evPickLead(events) {
  const live = events.filter((e) => e.status === 'published');
  return live.find((e) => e.is_featured) || live[0] || null;
}

/* ---------- homepage block ---------- */
/* <section id="home-events" hidden> ... <div data-slot></div></section>
   Stays hidden when nothing is scheduled, so the homepage never shows an empty "Coming up". */
async function initHomeEvents() {
  const host = document.getElementById('home-events');
  if (!host) return;
  let events = [];
  try { ({ events } = await api('/events' + qs({ when: 'upcoming', pageSize: 8 }), { auth: false })); } catch (_) { return; }
  const lead = evPickLead(events);
  if (!lead) return;
  const rest = events.filter((e) => e !== lead && e.status === 'published').slice(0, 2);
  host.querySelector('[data-slot]').innerHTML =
    evFeatured(lead) + (rest.length ? `<div class="ev-more">${rest.map(evMini).join('')}</div>` : '');
  const st = evState(lead);
  const actions = host.querySelector('.ev-actions');
  if (actions && st !== 'past' && st !== 'cancelled') {
    actions.insertAdjacentHTML('beforeend', `<a href="${evUrl(lead)}#delegate" class="btn-folio btn-folio-crimson">Register as a delegate</a>`);
  }
  host.hidden = false;
  startCountdowns(host);
}
