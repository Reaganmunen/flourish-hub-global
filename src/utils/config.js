// src/utils/config.js
// One place for env-driven settings so controllers don't each re-read process.env.
const siteUrl = () => String(process.env.SITE_URL || 'http://localhost:' + (process.env.PORT || 5000)).replace(/\/+$/, '');

module.exports = {
  siteUrl,
  currency: () => String(process.env.STORE_CURRENCY || 'USD').toUpperCase(),
  paymentProvider: () => String(process.env.PAYMENT_PROVIDER || 'paystack').toLowerCase(),
  storageDriver: () => String(process.env.STORAGE_DRIVER || 'local').toLowerCase(),
  shipping: () => ({
    domesticCountry: String(process.env.SHIPPING_DOMESTIC_COUNTRY || 'Kenya'),
    domesticCents: Number(process.env.SHIPPING_DOMESTIC_CENTS ?? process.env.SHIPPING_FLAT_CENTS) || 0,
    internationalCents: Number(process.env.SHIPPING_INTERNATIONAL_CENTS ?? process.env.SHIPPING_FLAT_CENTS) || 0,
  }),
  shippingFor(country) {
    const s = this.shipping();
    const same = String(country || '').trim().toLowerCase() === s.domesticCountry.toLowerCase();
    return same ? s.domesticCents : s.internationalCents;
  },
  downloadExpiryDays: () => Number(process.env.DOWNLOAD_EXPIRY_DAYS) || 7,
  downloadMax: () => Number(process.env.DOWNLOAD_MAX) || 5,
};
