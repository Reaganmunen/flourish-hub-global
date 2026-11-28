// src/utils/newsletterTemplate.js
// Turns an issue's items + written copy into email-safe HTML (tables, inline styles).
// Every issue rotates through a different colour theme so the newsletter feels fresh,
// and the lead story gets a big image while the rest sit in compact cards.
//
// Brevo merge tags used (Brevo replaces these per recipient at send time):
//   {{ unsubscribe }}   one-click unsubscribe link (Brevo REQUIRES one in every campaign)
//   {{ mirror }}        "view in browser" link
//   {{ contact.FIRSTNAME | default: "friend" }}
const config = require('./config');

const THEMES = [
  { id: 'ember',   bg: '#faf4f1', ink: '#1c1d21', muted: '#6b6f76', accent: '#b3123b', band: '#b3123b', bandInk: '#ffffff', soft: '#f7e3e8', motif: '&#10022;' },
  { id: 'sage',    bg: '#f1f6f2', ink: '#1b241f', muted: '#5f6e65', accent: '#2f6b4f', band: '#2f6b4f', bandInk: '#ffffff', soft: '#dfeee5', motif: '&#10059;' },
  { id: 'dusk',    bg: '#f3f2f9', ink: '#1d1b2e', muted: '#6a6785', accent: '#4b3f8f', band: '#2d2a5a', bandInk: '#ffffff', soft: '#e3e0f4', motif: '&#9790;' },
  { id: 'sunrise', bg: '#fff8ee', ink: '#2a1f12', muted: '#7a6a55', accent: '#c2410c', band: '#f5a524', bandInk: '#2a1700', soft: '#ffe9c7', motif: '&#9728;' },
];

const pickTheme = (number) => THEMES[Math.abs(Number(number) || 0) % THEMES.length];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = "Arial,Helvetica,sans-serif";

function ctaButton(url, label, t) {
  return `<a href="${esc(url)}" style="display:inline-block;background:${t.accent};color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:4px;font-family:${SANS};font-weight:bold;font-size:14px;">${esc(label)}</a>`;
}

function leadCard(item, blurb, t) {
  return `
  <tr><td style="padding:8px 32px 8px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e6e3e0;border-radius:6px;overflow:hidden;">
      ${item.imageUrl ? `<tr><td><a href="${esc(item.url)}"><img src="${esc(item.imageUrl)}" width="536" alt="${esc(item.title)}" style="display:block;width:100%;max-width:536px;height:auto;border:0;"></a></td></tr>` : ''}
      <tr><td style="padding:22px 24px 24px;">
        <div style="font-family:${SANS};font-size:11px;letter-spacing:1.6px;text-transform:uppercase;color:${t.accent};font-weight:bold;">${esc(item.kicker)}</div>
        <h2 style="margin:8px 0 8px;font-family:${SERIF};font-size:24px;line-height:1.25;color:${t.ink};font-weight:normal;"><a href="${esc(item.url)}" style="color:${t.ink};text-decoration:none;">${esc(item.title)}</a></h2>
        ${item.when ? `<div style="font-family:${SANS};font-size:13px;color:${t.muted};margin-bottom:8px;">${esc(item.when)}${item.where ? ' &middot; ' + esc(item.where) : ''}</div>` : ''}
        <p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:1.6;color:${t.ink};">${esc(blurb)}</p>
        ${ctaButton(item.url, item.cta, t)}
      </td></tr>
    </table>
  </td></tr>`;
}

function compactCard(item, blurb, t) {
  const img = item.imageUrl
    ? `<td width="120" valign="top" class="fh-thumb" style="padding-right:16px;"><a href="${esc(item.url)}"><img src="${esc(item.imageUrl)}" width="120" alt="${esc(item.title)}" style="display:block;width:120px;height:auto;border:0;border-radius:4px;"></a></td>`
    : '';
  return `
  <tr><td style="padding:6px 32px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #e6e3e0;"><tr>
      <td style="padding:14px 0 18px;">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          ${img}
          <td valign="top" class="fh-text">
            <div style="font-family:${SANS};font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:${t.accent};font-weight:bold;">${esc(item.kicker)}</div>
            <div style="margin:5px 0 5px;font-family:${SERIF};font-size:19px;line-height:1.3;"><a href="${esc(item.url)}" style="color:${t.ink};text-decoration:none;">${esc(item.title)}</a></div>
            ${item.when ? `<div style="font-family:${SANS};font-size:13px;color:${t.muted};margin-bottom:5px;">${esc(item.when)}${item.where ? ' &middot; ' + esc(item.where) : ''}</div>` : ''}
            <div style="font-family:${SANS};font-size:14px;line-height:1.55;color:${t.ink};">${esc(blurb)}</div>
            <div style="margin-top:8px;"><a href="${esc(item.url)}" style="font-family:${SANS};font-size:13px;font-weight:bold;color:${t.accent};text-decoration:none;">${esc(item.cta)} &rarr;</a></div>
          </td>
        </tr></table>
      </td>
    </tr></table>
  </td></tr>`;
}

function sectionHeading(title, t) {
  return `<tr><td style="padding:26px 32px 4px;"><div style="font-family:${SERIF};font-size:13px;letter-spacing:2px;text-transform:uppercase;color:${t.muted};border-bottom:2px solid ${t.accent};display:inline-block;padding-bottom:5px;">${esc(title)}</div></td></tr>`;
}

/**
 * render({ issue: { number, kind, theme }, content: { sections:[{key, items:[...]}] }, copy })
 * -> full HTML string
 */
function render({ number, kind, themeId, content, copy }) {
  const t = THEMES.find((x) => x.id === themeId) || pickTheme(number);
  const site = config.siteUrl();
  const logo = `${site}/assets/images/logo-flourishhub.jpeg`;
  const sections = (content.sections || []).filter((s) => s.items && s.items.length);
  const blurbOf = (i) => (copy.item_blurbs && copy.item_blurbs[i.id]) || String(i.text || '').slice(0, 160);

  let first = true;
  const body = sections.map((s) => {
    const heading = (copy.section_titles && copy.section_titles[s.key]) || s.title;
    const cards = s.items.map((i) => {
      if (first) { first = false; return leadCard(i, blurbOf(i), t); }
      return compactCard(i, blurbOf(i), t);
    }).join('');
    return sectionHeading(heading, t) + cards;
  }).join('');

  const opening = (copy.opening || []).map((p, idx) =>
    `<p style="margin:0 0 14px;font-family:${SANS};font-size:16px;line-height:1.65;color:${t.ink};">${idx === 0 ? `Hello {{ contact.FIRSTNAME | default: "friend" }}, ` : ''}${esc(p)}</p>`).join('');

  const kindLabel = kind === 'event_spotlight' ? 'Save the date' : `Issue ${number}`;

  const reflect = copy.reflection ? `
  <tr><td style="padding:30px 32px 8px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:${t.soft};border-radius:6px;"><tr><td style="padding:24px 26px;">
      <div style="font-family:${SANS};font-size:11px;letter-spacing:1.8px;text-transform:uppercase;color:${t.accent};font-weight:bold;">Pause &amp; reflect</div>
      <p style="margin:8px 0 ${copy.micro_practice ? '16px' : '0'};font-family:${SERIF};font-size:20px;line-height:1.4;color:${t.ink};font-style:italic;">${esc(copy.reflection)}</p>
      ${copy.micro_practice ? `<div style="font-family:${SANS};font-size:11px;letter-spacing:1.8px;text-transform:uppercase;color:${t.accent};font-weight:bold;">One small thing to try</div>
      <p style="margin:6px 0 0;font-family:${SANS};font-size:15px;line-height:1.6;color:${t.ink};">${esc(copy.micro_practice)}</p>` : ''}
    </td></tr></table>
  </td></tr>` : '';

  const address = process.env.NEWSLETTER_FOOTER_ADDRESS || '';
  const signoff = process.env.NEWSLETTER_SIGNOFF || '';

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${esc(copy.subject || 'FlourishHub')}</title>
<style>
  @media only screen and (max-width:620px){
    .fh-wrap{width:100% !important;}
    .fh-thumb{display:block !important;width:100% !important;padding:0 0 12px 0 !important;}
    .fh-thumb img{width:100% !important;}
    .fh-text{display:block !important;width:100% !important;}
    .fh-pad{padding-left:20px !important;padding-right:20px !important;}
  }
</style></head>
<body style="margin:0;padding:0;background:${t.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${t.bg};">${esc(copy.preheader || '')}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table width="100%" cellpadding="0" cellspacing="0" style="background:${t.bg};"><tr><td align="center" style="padding:20px 10px;">
  <table width="600" cellpadding="0" cellspacing="0" class="fh-wrap" style="width:600px;max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden;">
    <tr><td style="padding:18px 32px;border-bottom:1px solid #eeeae6;">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td><a href="${esc(site)}" style="text-decoration:none;"><img src="${esc(logo)}" height="36" alt="FlourishHub" style="vertical-align:middle;border:0;height:36px;width:auto;"> <span style="font-family:${SERIF};font-size:18px;color:${t.ink};vertical-align:middle;margin-left:6px;">FlourishHub</span></a></td>
        <td align="right" style="font-family:${SANS};font-size:12px;"><a href="{{ mirror }}" style="color:${t.muted};text-decoration:underline;">View in browser</a></td>
      </tr></table>
    </td></tr>
    <tr><td style="background:${t.band};padding:38px 32px;text-align:center;">
      <div style="font-size:26px;line-height:1;color:${t.bandInk};opacity:.9;">${t.motif}</div>
      <div style="margin-top:12px;font-family:${SANS};font-size:12px;letter-spacing:3px;text-transform:uppercase;color:${t.bandInk};opacity:.85;">${esc(kindLabel)}</div>
      <h1 style="margin:8px 0 0;font-family:${SERIF};font-size:34px;line-height:1.15;font-weight:normal;color:${t.bandInk};">${esc(copy.edition_name || 'FlourishHub')}</h1>
    </td></tr>
    <tr><td style="padding:30px 32px 6px;" class="fh-pad">${opening}</td></tr>
    ${body}
    ${reflect}
    <tr><td style="padding:30px 32px 10px;" class="fh-pad">
      <p style="margin:0;font-family:${SERIF};font-size:17px;line-height:1.5;color:${t.ink};">${esc(copy.closing || '')}</p>
      ${signoff ? `<p style="margin:6px 0 0;font-family:${SANS};font-size:14px;color:${t.muted};">${esc(signoff)}</p>` : ''}
    </td></tr>
    <tr><td style="padding:22px 32px 28px;background:#faf9f8;border-top:1px solid #eeeae6;font-family:${SANS};font-size:12px;line-height:1.6;color:${t.muted};text-align:center;" class="fh-pad">
      You are receiving this because you subscribed at <a href="${esc(site)}" style="color:${t.muted};">${esc(site.replace(/^https?:\/\//, ''))}</a>.<br>
      Just reply to this email if you would like to say hello.<br>
      ${address ? esc(address) + '<br>' : ''}
      <a href="{{ unsubscribe }}" style="color:${t.muted};text-decoration:underline;">Unsubscribe</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

module.exports = { render, pickTheme, THEMES };
