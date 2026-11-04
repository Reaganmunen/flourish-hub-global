// server.js
require('dotenv').config();

// Fail fast in production if something essential is missing, instead of failing on the first customer.
if (process.env.NODE_ENV === 'production') {
  const required = ['DATABASE_URL', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'SITE_URL'];
  const provider = (process.env.PAYMENT_PROVIDER || 'paystack').toLowerCase();
  if (provider === 'paystack') required.push('PAYSTACK_SECRET_KEY');
  if (provider === 'stripe') required.push('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_SUCCESS_URL', 'STRIPE_CANCEL_URL');
  if ((process.env.STORAGE_DRIVER || 'local') === 'r2') {
    required.push('R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_PUBLIC_BUCKET', 'R2_PRIVATE_BUCKET', 'R2_PUBLIC_URL');
  }
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('Missing required environment variables:', missing.join(', '));
    process.exit(1);
  }
  if (!process.env.SMTP_HOST) console.warn('SMTP_* not set: order and enquiry emails are DISABLED.');
  if ((process.env.STORAGE_DRIVER || 'local') === 'local') console.warn('STORAGE_DRIVER=local: uploaded files will be lost on hosts with an ephemeral disk (Render/Railway/Fly). Use r2.');
}

const app = require('./src/app');
const { pool } = require('./src/config/db');

const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`FlourishHub running on port ${PORT}`);
});

async function shutdown(signal) {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
