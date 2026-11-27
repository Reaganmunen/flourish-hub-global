// src/routes/eventRoutes.js
const express = require('express');
const router = express.Router();
const eventController = require('../controllers/eventController');
const { authenticateAdmin } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

// Mounted at /api/events.

// ---- Public ----
router.get('/', asyncHandler(eventController.listPublic));
router.get('/announcement', asyncHandler(eventController.getAnnouncement));
router.get('/slug/:slug', asyncHandler(eventController.getPublicBySlug));

// ---- Admin ----
router.get('/manage', authenticateAdmin, asyncHandler(eventController.list));
router.get('/manage/:id', authenticateAdmin, asyncHandler(eventController.getById));
router.post('/', authenticateAdmin, asyncHandler(eventController.create));
router.put('/:id', authenticateAdmin, asyncHandler(eventController.update));
router.delete('/:id', authenticateAdmin, asyncHandler(eventController.remove));

module.exports = router;
