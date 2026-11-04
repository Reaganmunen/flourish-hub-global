// src/routes/customerAuthRoutes.js
const express = require('express');
const router = express.Router();
const c = require('../controllers/customerAuthController');
const { requireCustomer } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { asyncHandler } = require('../middleware/errorHandler');

// Mounted at /api/customers
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 12, message: 'Too many attempts. Please wait 15 minutes.' });
const registerLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, message: 'Too many sign-ups from this network. Please try later.' });

router.post('/auth/register', registerLimit, asyncHandler(c.register));
router.post('/auth/login', loginLimit, asyncHandler(c.login));
router.get('/auth/me', requireCustomer, asyncHandler(c.me));

router.put('/profile', requireCustomer, asyncHandler(c.updateProfile));
router.get('/addresses', requireCustomer, asyncHandler(c.listAddresses));
router.post('/addresses', requireCustomer, asyncHandler(c.addAddress));
router.delete('/addresses/:id', requireCustomer, asyncHandler(c.removeAddress));
router.put('/addresses/:id/default', requireCustomer, asyncHandler(c.makeDefaultAddress));
router.get('/library', requireCustomer, asyncHandler(c.library));

module.exports = router;
