// src/routes/fileRoutes.js
// Local-driver equivalent of an R2 signed URL: /api/files/:id?exp=&dl=&sig=
// res.sendFile supports HTTP Range, so audio/video seeking works.
const express = require('express');
const router = express.Router();
const fs = require('fs');
const mediaModel = require('../models/mediaModel');
const storage = require('../utils/storage');
const { asyncHandler } = require('../middleware/errorHandler');

router.get('/:id', asyncHandler(async (req, res) => {
  const { exp, dl, sig } = req.query;
  if (!storage.verifyLocalSig(req.params.id, exp, dl, sig)) return res.status(403).json({ error: 'This link has expired' });
  const media = await mediaModel.findById(req.params.id);
  if (!media || media.storage_driver !== 'local') return res.status(404).json({ error: 'File not found' });
  const file = storage.localPathFor(media);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File not found' });
  res.set('Cache-Control', 'private, max-age=0');
  res.type(media.mime_type || 'application/octet-stream');
  if (dl) res.attachment(media.original_file_name || media.file_name);
  res.sendFile(file);
}));

module.exports = router;
