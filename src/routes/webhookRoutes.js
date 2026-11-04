// src/routes/webhookRoutes.js
// Raw body is required for signature verification, so app.js mounts this BEFORE express.json().
const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');

// Mounted at /api/webhooks
router.post('/paystack', express.raw({ type: '*/*', limit: '1mb' }), paymentController.handlePaystackWebhook);
router.post('/stripe', express.raw({ type: 'application/json' }), paymentController.handleStripeWebhook);

module.exports = router;
