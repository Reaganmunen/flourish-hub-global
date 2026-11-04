// src/utils/storage.js
// One interface for "where do files live".
//   STORAGE_DRIVER=local : files on this server's disk (fine for development)
//   STORAGE_DRIVER=r2    : Cloudflare R2 (S3 compatible, free 10 GB, no egress fees)
//
// Two kinds of file:
//   public  - covers, thumbnails, gallery. Anyone may fetch (R2 public bucket / CDN).
//   private - digital books, podcast & video media. Never public. Handed out only
//             as short-lived signed URLs after we have checked the person's access.
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const { uploadDir, privateDir } = require('../middleware/upload');

// ---- allowed file types, by purpose ----------------------------------------
const IMAGE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
const VIDEO = ['video/mp4', 'video/webm', 'video/quicktime'];
const AUDIO = ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/webm'];
const BOOK = ['application/pdf', 'application/epub+zip'];

const PURPOSES = {
  image:   { visibility: 'public',  types: IMAGE },
  gallery: { visibility: 'public',  types: [...IMAGE, ...VIDEO] },
  book:    { visibility: 'private', types: BOOK },
  podcast: { visibility: 'private', types: [...AUDIO, ...VIDEO] },
  general: { visibility: null,      types: [...IMAGE, ...VIDEO, ...AUDIO, ...BOOK] },
};

/** Decide visibility + validate the mime type for an upload. Throws 400 on a bad type. */
function classify(purpose, mimeType) {
  const rule = PURPOSES[purpose] || PURPOSES.general;
  if (!rule.types.includes(mimeType)) {
    const err = new Error(`That file type (${mimeType || 'unknown'}) is not allowed here`);
    err.status = 400;
    throw err;
  }
  // "general" uploads: images are public, everything else stays private.
  const visibility = rule.visibility || (IMAGE.includes(mimeType) ? 'public' : 'private');
  return { visibility };
}

// ---- R2 ---------------------------------------------------------------------
const isR2 = () => config.storageDriver() === 'r2';
let _client = null;
function r2() {
  if (_client) return _client;
  const { S3Client } = require('@aws-sdk/client-s3');
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw Object.assign(new Error('File storage is not configured (missing R2 settings)'), { status: 503 });
  }
  _client = new S3Client({
    region: 'auto',
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    // Newer SDK versions add CRC32 checksum params to presigned URLs, which R2 rejects
    // when the browser PUTs the file. These two settings switch that off.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return _client;
}
const bucketFor = (visibility) => (visibility === 'public' ? process.env.R2_PUBLIC_BUCKET : process.env.R2_PRIVATE_BUCKET);

function safeName(name) {
  const ext = path.extname(String(name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
  const base = path.basename(String(name || 'file'), path.extname(String(name || '')))
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'file';
  return base + ext;
}

function makeKey(visibility, fileName) {
  const year = new Date().getFullYear();
  return `${visibility}/${year}/${crypto.randomBytes(8).toString('hex')}-${safeName(fileName)}`;
}
const KEY_RE = /^(public|private)\/\d{4}\/[a-f0-9]{16}-[a-z0-9._-]+$/;
const visibilityOfKey = (key) => (KEY_RE.test(String(key)) ? key.split('/')[0] : null);

async function presignUpload({ key, contentType }) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  const visibility = visibilityOfKey(key);
  const url = await getSignedUrl(
    r2(),
    new PutObjectCommand({ Bucket: bucketFor(visibility), Key: key, ContentType: contentType }),
    { expiresIn: 60 * 30 }
  );
  return url;
}

async function headObject(key) {
  const { HeadObjectCommand } = require('@aws-sdk/client-s3');
  const visibility = visibilityOfKey(key);
  const out = await r2().send(new HeadObjectCommand({ Bucket: bucketFor(visibility), Key: key }));
  return { size: Number(out.ContentLength), contentType: out.ContentType };
}

function publicUrlForKey(key) {
  const base = String(process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
  if (!base) throw Object.assign(new Error('R2_PUBLIC_URL is not set'), { status: 503 });
  return `${base}/${key}`;
}

// ---- local signed links (dev / fallback) --------------------------------------
function signingSecret() { return process.env.FILE_SIGNING_SECRET || process.env.JWT_ACCESS_SECRET || 'dev-only-secret'; }
function localSig(id, exp, dl) {
  return crypto.createHmac('sha256', signingSecret()).update(`${id}.${exp}.${dl || ''}`).digest('hex');
}
function verifyLocalSig(id, exp, dl, sig) {
  if (!exp || Number(exp) < Date.now() / 1000) return false;
  const expected = Buffer.from(localSig(id, exp, dl));
  const given = Buffer.from(String(sig || ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
function localPathFor(media) {
  const dir = media.visibility === 'private' ? privateDir : uploadDir;
  return path.join(dir, path.basename(media.file_name));
}

// ---- public API used by controllers -------------------------------------------
/**
 * Short-lived URL for a PRIVATE file (or any file). `downloadName` forces a
 * "Save as" download; omit it for in-browser playback.
 */
async function signedUrl(media, { expiresIn = 3600, downloadName } = {}) {
  if (media.storage_driver === 'r2') {
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
    const params = { Bucket: bucketFor(media.visibility), Key: media.storage_key };
    if (downloadName) params.ResponseContentDisposition = `attachment; filename="${safeName(downloadName)}"`;
    return getSignedUrl(r2(), new GetObjectCommand(params), { expiresIn });
  }
  const exp = Math.floor(Date.now() / 1000) + expiresIn;
  const dl = downloadName ? '1' : '';
  return `/api/files/${media.id}?exp=${exp}&dl=${dl}&sig=${localSig(media.id, exp, dl)}`;
}

/** URL a viewer can use right now: public file_url, or a fresh signed URL for private files. */
async function accessUrl(media, opts) {
  if (!media) return null;
  if (media.visibility !== 'private') return media.file_url;
  return signedUrl(media, opts);
}

async function removeStored(media) {
  try {
    if (media.storage_driver === 'r2') {
      const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
      await r2().send(new DeleteObjectCommand({ Bucket: bucketFor(media.visibility), Key: media.storage_key }));
    } else {
      fs.unlink(localPathFor(media), (err) => { if (err && err.code !== 'ENOENT') console.error('unlink failed:', err.message); });
    }
  } catch (err) {
    console.error('Failed to delete stored file:', err.message);
  }
}

/** Local driver: move an uploaded temp file into the public dir when it is a public file. */
function placeLocalFile(file, visibility) {
  if (visibility === 'public') fs.renameSync(path.join(privateDir, file.filename), path.join(uploadDir, file.filename));
}

module.exports = {
  PURPOSES, classify, isR2, makeKey, visibilityOfKey, presignUpload, headObject, publicUrlForKey,
  signedUrl, accessUrl, removeStored, placeLocalFile, localPathFor, verifyLocalSig,
};
