// src/middleware/security.js
// Dependency-free security headers + strict CORS.
// (A Content-Security-Policy is deliberately NOT set here: the site loads Bootstrap, fonts,
//  Editor.js and embeds from several CDNs, and a wrong CSP would silently break pages.
//  Add one once the site has been tested end to end.)
function securityHeaders(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self)');
  res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
}

function corsOptions() {
  const site = process.env.SITE_URL;
  if (!site) return { origin: true, credentials: true }; // dev / unconfigured: previous behaviour
  const allowed = new Set();
  try {
    const u = new URL(site);
    allowed.add(u.origin);
    allowed.add(`${u.protocol}//${u.hostname.startsWith('www.') ? u.hostname.slice(4) : 'www.' + u.hostname}${u.port ? ':' + u.port : ''}`);
  } catch (_) { /* ignore */ }
  String(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((o) => allowed.add(o));
  return {
    credentials: true,
    origin(origin, cb) {
      // No Origin header = same-origin navigation, curl, or a webhook. Browsers always send it cross-site.
      if (!origin || allowed.has(origin) || (process.env.NODE_ENV !== 'production' && /^http:\/\/localhost(:\d+)?$/.test(origin))) return cb(null, true);
      return cb(null, false);
    },
  };
}

module.exports = { securityHeaders, corsOptions };
