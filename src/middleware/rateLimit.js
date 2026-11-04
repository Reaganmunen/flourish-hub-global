// src/middleware/rateLimit.js
// Small in-memory limiter. Each rateLimit() call has its own counters. Per process,
// which is fine for a single server instance. (Needs app.set('trust proxy', ...) behind a proxy.)
function rateLimit({ windowMs = 10 * 60 * 1000, max = 6, message = 'Too many requests. Please try again in a few minutes.' } = {}) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  }, windowMs).unref();

  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.reset <= now) { hits.set(key, { count: 1, reset: now + windowMs }); return next(); }
    entry.count += 1;
    if (entry.count > max) return res.status(429).json({ error: message });
    next();
  };
}
module.exports = { rateLimit };
