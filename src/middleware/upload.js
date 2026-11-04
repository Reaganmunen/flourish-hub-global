// src/middleware/upload.js
// Multer (server-side upload) is the fallback path, used when STORAGE_DRIVER=local.
// With STORAGE_DRIVER=r2 the browser uploads straight to Cloudflare R2 using a
// presigned URL (see mediaController.presign) so big videos never touch this server.
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..', '..');
// PUBLIC files (covers, thumbnails, gallery): served by express.static at /uploads.
const uploadDir = path.join(root, process.env.UPLOAD_DIR || 'uploads');
// PRIVATE files (digital books, podcast media): NOT served statically, only through
// signed /api/files links or the gated download route.
const privateDir = path.join(root, process.env.PRIVATE_UPLOAD_DIR || 'uploads_private');
[uploadDir, privateDir].forEach((d) => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, privateDir), // land private first; controller moves public files
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
    cb(null, `${unique}${ext}`);
  },
});

const maxSizeBytes = (Number(process.env.MAX_UPLOAD_MB) || 200) * 1024 * 1024;
const upload = multer({ storage, limits: { fileSize: maxSizeBytes } });

/** Maps a mime type to the media_type enum used in the DB. */
function resolveMediaType(mimeType) {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType === 'application/pdf' || mimeType === 'application/epub+zip' || mimeType.includes('document')) return 'document';
  return 'other';
}

module.exports = { upload, uploadDir, privateDir, resolveMediaType };
