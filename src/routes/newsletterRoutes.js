// src/routes/newsletterRoutes.js  (mounted at /api/newsletters)
const express = require('express');
const router = express.Router();
const c = require('../controllers/newsletterController');
const { authenticateAdmin, requireRole } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { asyncHandler } = require('../middleware/errorHandler');

// External cron (secret header, no login).
router.post('/cron', rateLimit({ windowMs: 60 * 1000, max: 10 }), asyncHandler(c.cron));

// Everything below needs an admin login.
router.use(authenticateAdmin);
router.get('/manage', asyncHandler(c.list));
router.get('/manage/:id', asyncHandler(c.get));
router.post('/generate', asyncHandler(c.generate));
router.put('/manage/:id', asyncHandler(c.edit));
router.post('/manage/:id/regenerate', asyncHandler(c.regenerate));
router.post('/manage/:id/test', asyncHandler(c.test));
router.get('/manage/:id/stats', asyncHandler(c.stats));

// Sending, deleting and settings are owner-only (they reach real subscribers / change automation).
router.post('/manage/:id/send', requireRole('owner'), asyncHandler(c.send));
router.delete('/manage/:id', requireRole('owner'), asyncHandler(c.remove));
router.get('/settings', asyncHandler(c.getSettings));
router.put('/settings', requireRole('owner'), asyncHandler(c.saveSettings));
router.post('/subscribers/backfill', requireRole('owner'), asyncHandler(c.backfill));

module.exports = router;
