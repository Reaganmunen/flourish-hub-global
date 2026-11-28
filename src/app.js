// src/app.js
// Builds and configures the Express app. Does NOT call .listen() - that's server.js's job.
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const path = require('path');

const mainRoute = require('./routes/mainRoute');
const webhookRoutes = require('./routes/webhookRoutes');
const { errorHandler } = require('./middleware/errorHandler');
const { securityHeaders, corsOptions } = require('./middleware/security');

const app = express();
const PROJECT_ROOT = path.join(__dirname, '..');
const isProd = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
// Behind Render / Railway / Cloudflare the real visitor IP arrives in X-Forwarded-For.
// Without this every visitor shares one IP and the rate limiter blocks everybody at once.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);

// Force HTTPS in production (the platform terminates TLS and tells us via X-Forwarded-Proto).
if (isProd) {
  app.use((req, res, next) => {
    if (req.secure || req.path === '/api/health') return next();
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  });
}

app.use(securityHeaders);
app.use(cors(corsOptions()));
app.use(morgan(isProd ? 'combined' : 'dev'));
app.use(cookieParser());

// IMPORTANT: payment webhooks need the raw request body to verify the signature, so
// they are mounted BEFORE express.json().
app.use('/api/webhooks', webhookRoutes);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// PUBLIC files only (covers, thumbnails, gallery). Private files (digital books, podcast media)
// live outside this folder and are only reachable through signed links / the download route.
app.use('/uploads', express.static(path.join(PROJECT_ROOT, process.env.UPLOAD_DIR || 'uploads'), { maxAge: '7d', index: false }));

app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));
app.use('/api', mainRoute);

// Frontend (storefront + admin). Must come after /api so API paths are never treated as files.
app.use(express.static(path.join(PROJECT_ROOT, 'public')));

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errorHandler);

// Newsletter automation (weekly/monthly digest + event spotlights). Switch the timer off with
// NEWSLETTER_SCHEDULER=off, e.g. when an external cron calls /api/newsletters/cron instead.
if (process.env.NEWSLETTER_SCHEDULER !== 'off' && process.env.NODE_ENV !== 'test') {
  require('./services/newsletterScheduler').start();
}

module.exports = app;
