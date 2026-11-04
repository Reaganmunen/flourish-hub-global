// src/routes/orderRoutes.js
const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const { authenticateAdmin, attachCustomerIfPresent, requireCustomer } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { asyncHandler } = require('../middleware/errorHandler');

// Mounted at /api/orders.
const checkoutLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 15, message: 'Too many checkout attempts. Please wait a few minutes.' });
const lookupLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 40, message: 'Too many lookups. Please wait a few minutes.' });

router.post('/checkout', checkoutLimit, attachCustomerIfPresent, asyncHandler(orderController.checkout));
router.post('/confirm', lookupLimit, asyncHandler(orderController.confirm));
router.get('/lookup/:orderNumber', lookupLimit, attachCustomerIfPresent, asyncHandler(orderController.getByOrderNumber));
router.get('/mine', requireCustomer, asyncHandler(orderController.listMine));

// ---- Admin (fixed paths BEFORE /manage/:id) ----
router.get('/manage/stats', authenticateAdmin, asyncHandler(orderController.stats));
router.get('/manage/export.csv', authenticateAdmin, asyncHandler(orderController.exportCsv));
router.get('/manage', authenticateAdmin, asyncHandler(orderController.listAll));
router.get('/manage/:id', authenticateAdmin, asyncHandler(orderController.getById));
router.put('/manage/:id/status', authenticateAdmin, asyncHandler(orderController.updateStatus));
router.put('/manage/:id/fulfillment', authenticateAdmin, asyncHandler(orderController.updateFulfillment));
router.post('/manage/:id/resend', authenticateAdmin, asyncHandler(orderController.resendEmail));

module.exports = router;
