// src/controllers/mediaController.js
const mediaModel = require('../models/mediaModel');
const storage = require('../utils/storage');
const config = require('../utils/config');
const { resolveMediaType } = require('../middleware/upload');

const R2_MAX_MB = Number(process.env.R2_MAX_UPLOAD_MB) || 2048;

/** Tells the admin pages which upload path to use. */
function uploadConfig(req, res) {
  res.json({
    driver: config.storageDriver(),
    directUpload: storage.isR2(),
    maxUploadMb: storage.isR2() ? R2_MAX_MB : Number(process.env.MAX_UPLOAD_MB) || 200,
  });
}

/** Step 1 of direct-to-R2 upload: validate, then hand back a presigned PUT URL. */
async function presign(req, res) {
  if (!storage.isR2()) return res.status(400).json({ error: 'Direct upload is only used with R2 storage' });
  const { fileName, mimeType, size, purpose } = req.body;
  if (!fileName || !mimeType) return res.status(400).json({ error: 'fileName and mimeType are required' });
  if (Number(size) > R2_MAX_MB * 1024 * 1024) return res.status(413).json({ error: `File is larger than ${R2_MAX_MB} MB` });

  const { visibility } = storage.classify(purpose, mimeType);
  const key = storage.makeKey(visibility, fileName);
  const uploadUrl = await storage.presignUpload({ key, contentType: mimeType });
  res.json({ uploadUrl, key, visibility, headers: { 'Content-Type': mimeType } });
}

/** Step 2: the browser finished the PUT; confirm the object exists, then record it. */
async function complete(req, res) {
  if (!storage.isR2()) return res.status(400).json({ error: 'Direct upload is only used with R2 storage' });
  const { key, fileName, mimeType, altText, purpose } = req.body;
  const visibility = storage.visibilityOfKey(key);
  if (!visibility) return res.status(400).json({ error: 'Invalid file key' });
  const expected = storage.classify(purpose, mimeType).visibility;
  if (expected !== visibility) return res.status(400).json({ error: 'File type does not match its destination' });

  let head;
  try { head = await storage.headObject(key); }
  catch (_) { return res.status(400).json({ error: 'The upload did not finish. Please try again.' }); }
  if (head.size > R2_MAX_MB * 1024 * 1024) return res.status(413).json({ error: 'File too large' });

  const media = await mediaModel.create({
    fileName: key,
    originalFileName: fileName || key,
    fileUrl: visibility === 'public' ? storage.publicUrlForKey(key) : `/private/${key}`,
    fileType: resolveMediaType(mimeType),
    mimeType,
    fileSizeBytes: head.size,
    altText,
    uploadedBy: req.admin.id,
    visibility, storageDriver: 'r2', storageKey: key,
  });
  res.status(201).json({ media });
}

/** Fallback upload through this server (STORAGE_DRIVER=local). */
async function upload(req, res) {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const fs = require('fs');
  const path = require('path');
  const { privateDir } = require('../middleware/upload');

  let visibility;
  try { ({ visibility } = storage.classify(req.body.purpose, req.file.mimetype)); }
  catch (err) { fs.unlink(path.join(privateDir, req.file.filename), () => {}); throw err; }

  storage.placeLocalFile(req.file, visibility);
  const media = await mediaModel.create({
    fileName: req.file.filename,
    originalFileName: req.file.originalname,
    fileUrl: visibility === 'public' ? `/uploads/${req.file.filename}` : `/private/${req.file.filename}`,
    fileType: resolveMediaType(req.file.mimetype),
    mimeType: req.file.mimetype,
    fileSizeBytes: req.file.size,
    altText: req.body.altText,
    uploadedBy: req.admin.id,
    visibility, storageDriver: 'local', storageKey: null,
  });
  res.status(201).json({ media });
}

async function list(req, res) {
  const { fileType, page, pageSize } = req.query;
  const media = await mediaModel.list({ fileType, page: Number(page) || 1, pageSize: Number(pageSize) || 30 });
  res.json({ media });
}

/** Admin: open a private file (signed, 10 minutes). */
async function openUrl(req, res) {
  const media = await mediaModel.findById(req.params.id);
  if (!media) return res.status(404).json({ error: 'Not found' });
  const url = await storage.accessUrl(media, { expiresIn: 600 });
  res.json({ url });
}

async function remove(req, res) {
  const media = await mediaModel.findById(req.params.id);
  if (!media) return res.status(404).json({ error: 'Not found' });
  await mediaModel.remove(media.id);
  await storage.removeStored(media);
  res.json({ message: 'Deleted' });
}

module.exports = { uploadConfig, presign, complete, upload, list, openUrl, remove };
