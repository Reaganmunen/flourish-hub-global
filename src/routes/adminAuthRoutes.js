// src/routes/adminAuthRoutes.js
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateAdmin, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { rateLimit } = require('../middleware/rateLimit');
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many login attempts. Please wait 15 minutes.' });

// Mounted at /api/admin/auth by mainRoute.js
router.post('/login', loginLimit, asyncHandler(authController.login));
router.post('/refresh', asyncHandler(authController.refresh));
router.post('/logout', asyncHandler(authController.logout));
router.get('/me', authenticateAdmin, asyncHandler(authController.me));

// Only an existing owner can create more admin accounts.
router.post('/register', authenticateAdmin, requireRole('owner'), asyncHandler(authController.register));
router.get('/users', authenticateAdmin, requireRole('owner'), asyncHandler(authController.listAdmins));

module.exports = router;
