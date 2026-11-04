// src/routes/mediaRoutes.js
const express = require('express');
const router = express.Router();
const mediaController = require('../controllers/mediaController');
const { authenticateAdmin } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { asyncHandler } = require('../middleware/errorHandler');

// Mounted at /api/admin/media - every media action is admin-only.
router.get('/config', authenticateAdmin, mediaController.uploadConfig);
router.post('/presign', authenticateAdmin, asyncHandler(mediaController.presign));
router.post('/complete', authenticateAdmin, asyncHandler(mediaController.complete));
router.post('/', authenticateAdmin, upload.single('file'), asyncHandler(mediaController.upload));
router.get('/', authenticateAdmin, asyncHandler(mediaController.list));
router.get('/:id/url', authenticateAdmin, asyncHandler(mediaController.openUrl));
router.delete('/:id', authenticateAdmin, asyncHandler(mediaController.remove));

module.exports = router;
