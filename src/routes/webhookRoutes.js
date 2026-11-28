// src/routes/webhookRoutes.js
// Raw body is required for signature verification, so app.js mounts this BEFORE express.json().
const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const newsletterController = require('../controllers/newsletterController');

// Mounted at /api/webhooks
router.post('/paystack', express.raw({ type: '*/*', limit: '1mb' }), paymentController.handlePaystackWebhook);
router.post('/stripe', express.raw({ type: 'application/json' }), paymentController.handleStripeWebhook);
// Brevo (newsletter unsubscribes / bounces). Plain JSON, protected by ?token=BREVO_WEBHOOK_SECRET.
router.post('/brevo', express.json({ limit: '1mb' }), newsletterController.brevoWebhook);

module.exports = router;
