// src/controllers/downloadController.js
const { query } = require('../config/db');
const downloadTokenModel = require('../models/downloadTokenModel');
const mediaModel = require('../models/mediaModel');
const storage = require('../utils/storage');

async function download(req, res) {
  const used = await downloadTokenModel.consume(req.params.token);
  if (!used) return res.status(410).json({ error: 'This download link is invalid, expired, or has been used up. Open your order page to get a fresh link.' });
  if (!used.book_id) return res.status(404).json({ error: 'File not found' });

  const { rows } = await query(`SELECT digital_file_id FROM books WHERE id = $1`, [used.book_id]);
  const media = rows[0]?.digital_file_id ? await mediaModel.findById(rows[0].digital_file_id) : null;
  if (!media) return res.status(404).json({ error: 'File not found' });

  const name = media.original_file_name || media.file_name;
  res.set('Cache-Control', 'no-store');
  if (media.storage_driver === 'r2') {
    // Send the browser straight to Cloudflare with a 5 minute signed URL: no bandwidth through our server.
    const url = await storage.signedUrl(media, { expiresIn: 300, downloadName: name });
    return res.redirect(302, url);
  }
  res.download(storage.localPathFor(media), name);
}

module.exports = { download };
