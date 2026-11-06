// src/controllers/bookController.js
const slugify = require('slugify');
const bookModel = require('../models/bookModel');
const taxonomyModel = require('../models/taxonomyModel');
const config = require('../utils/config');
// One store currency for the whole shop (STORE_CURRENCY). Showing the same value that checkout charges.
const withCurrency = (b) => ({ ...b, currency: config.currency() });

/**
 * Validates the edition flags + per-edition prices and works out the headline price_cents
 * (the lowest enabled price, used for "From ..." labels and sorting). Returns { error } or { fields }.
 * `existing` is the stored book when updating, so a partial update still validates against the full picture.
 */
function resolveFormats(body, existing) {
  const touched = ['isDigital', 'isPhysical', 'digitalPriceCents', 'physicalPriceCents', 'priceCents']
    .some((k) => body[k] !== undefined);
  if (existing && !touched) return { fields: {} };

  const isDigital = body.isDigital !== undefined ? !!body.isDigital : !!existing?.is_digital;
  const isPhysical = body.isPhysical !== undefined ? !!body.isPhysical : !!existing?.is_physical;
  if (!isDigital && !isPhysical) return { error: 'Tick at least one edition: Digital or Physical' };

  const num = (v, fallback) => {
    const raw = v !== undefined ? v : fallback;
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : NaN;
  };
  const digital = isDigital ? num(body.digitalPriceCents, existing?.digital_price_cents ?? existing?.price_cents) : null;
  const physical = isPhysical ? num(body.physicalPriceCents, existing?.physical_price_cents ?? existing?.price_cents) : null;
  if (isDigital && (digital === null || Number.isNaN(digital))) return { error: 'Enter a price for the digital edition' };
  if (isPhysical && (physical === null || Number.isNaN(physical))) return { error: 'Enter a price for the physical edition' };

  const enabled = [digital, physical].filter((v) => v !== null);
  return {
    fields: {
      isDigital, isPhysical,
      digitalPriceCents: digital, physicalPriceCents: physical,
      priceCents: Math.min(...enabled),
    },
  };
}

async function create(req, res) {
  const body = req.body;
  const slug = slugify(body.slug || body.title || '', { lower: true, strict: true });
  if (!slug) return res.status(400).json({ error: 'A title is required' });
  if (body.status === 'published' && !body.publishedAt) body.publishedAt = new Date();

  const formats = resolveFormats(body, null);
  if (formats.error) return res.status(400).json({ error: formats.error });

  const book = await bookModel.create({
    ...body,
    ...formats.fields,
    slug,
    currency: config.currency(),
    createdBy: req.admin.id,
  });

  if (body.categoryIds?.length) await taxonomyModel.setCategories('book', book.id, body.categoryIds);
  if (body.tagIds?.length) await taxonomyModel.setTags('book', book.id, body.tagIds);

  res.status(201).json({ book: withCurrency(book) });
}

async function update(req, res) {
  const body = req.body;
  if (body.slug) body.slug = slugify(body.slug, { lower: true, strict: true });
  if (body.status === 'published' && !body.publishedAt) {
    const existing = await bookModel.findById(req.params.id);
    if (existing && !existing.published_at) body.publishedAt = new Date();
  }

  const current = await bookModel.findById(req.params.id);
  if (!current) return res.status(404).json({ error: 'Book not found' });
  const formats = resolveFormats(body, current);
  if (formats.error) return res.status(400).json({ error: formats.error });

  const book = await bookModel.update(req.params.id, { ...body, ...formats.fields });
  if (!book) return res.status(404).json({ error: 'Book not found' });

  if (body.categoryIds) await taxonomyModel.setCategories('book', book.id, body.categoryIds);
  if (body.tagIds) await taxonomyModel.setTags('book', book.id, body.tagIds);

  res.json({ book });
}

/** Admin detail view - includes the protected digital_file_id, unlike getPublicBySlug. */
async function getById(req, res) {
  const book = await bookModel.findById(req.params.id);
  if (!book) return res.status(404).json({ error: 'Book not found' });
  const [categories, tags] = await Promise.all([
    taxonomyModel.getCategoriesFor('book', book.id),
    taxonomyModel.getTagsFor('book', book.id),
  ]);
  res.json({ book: withCurrency(book), categories, tags });
}

/** Public storefront detail - strips the internal file reference. */
async function getPublicBySlug(req, res) {
  const book = await bookModel.findBySlug(req.params.slug);
  if (!book || book.status !== 'published') return res.status(404).json({ error: 'Book not found' });
  const { digital_file_id, ...publicBook } = book;
  const [categories, tags] = await Promise.all([
    taxonomyModel.getCategoriesFor('book', book.id),
    taxonomyModel.getTagsFor('book', book.id),
  ]);
  res.json({ book: withCurrency(publicBook), categories, tags });
}

async function list(req, res) {
  const { status, categoryId, search, page, pageSize } = req.query;
  const books = await bookModel.list({
    status, categoryId, search,
    page: Number(page) || 1,
    pageSize: Number(pageSize) || 20,
  });
  res.json({ books: books.map(withCurrency) });
}

async function listPublic(req, res) {
  const { categoryId, search, page, pageSize } = req.query;
  const rows = await bookModel.list({
    categoryId, search, publishedOnly: true,
    page: Number(page) || 1,
    pageSize: Math.min(Number(pageSize) || 20, 100),
  });
  // The public listing used to include digital_file_id, which the detail
  // route deliberately strips. Keep both consistent.
  const books = rows.map(({ digital_file_id, ...publicBook }) => withCurrency(publicBook));
  res.json({ books });
}

async function remove(req, res) {
  const book = await bookModel.remove(req.params.id);
  if (!book) return res.status(404).json({ error: 'Book not found' });
  res.json({ message: 'Deleted' });
}

module.exports = { create, update, getById, getPublicBySlug, list, listPublic, remove };
