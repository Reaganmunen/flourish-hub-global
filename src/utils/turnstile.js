// src/utils/turnstile.js
// Cloudflare Turnstile (free CAPTCHA alternative). Skipped entirely when
// TURNSTILE_SECRET_KEY is not set, so local development keeps working.
async function verifyTurnstile(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret, response: String(token) });
    if (ip) body.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body, signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    return !!data.success;
  } catch (err) {
    console.error('Turnstile check failed:', err.message);
    return false;
  }
}
module.exports = { verifyTurnstile };
