const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { requireAuth } = require('../auth');

const router = express.Router();

// Files used to be written straight to disk (public/uploads/...). A hosting
// platform's free tier wipes local disk on every restart/redeploy, so
// uploads now go to Cloudflare R2 (S3-compatible object storage) instead —
// same account you already set up for Nova's domain. Falls back to writing
// to disk when R2 isn't configured, so local development with no cloud
// accounts set up still works exactly like before.
const r2Configured =
  process.env.R2_ACCOUNT_ID &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY &&
  process.env.R2_BUCKET &&
  process.env.R2_PUBLIC_URL;

let s3 = null;
if (r2Configured) {
  s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
}

// Local-disk fallback (only used when R2 env vars are absent).
const fs = require('fs');
const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads');
if (!r2Configured) fs.mkdirSync(uploadDir, { recursive: true });

// multer.memoryStorage() hands us the file as a Buffer (req.file.buffer)
// instead of writing it to disk, so we can upload that buffer straight to
// R2. When R2 isn't configured we write the buffer to disk ourselves below.
const storage = multer.memoryStorage();

async function saveFile(file, folder) {
  const ext = path.extname(file.originalname).toLowerCase();
  const key = `${folder}/${crypto.randomUUID()}${ext}`;

  if (r2Configured) {
    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      })
    );
    const base = process.env.R2_PUBLIC_URL.replace(/\/$/, '');
    return `${base}/${key}`;
  }

  const filename = `${crypto.randomUUID()}${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), file.buffer);
  return `/uploads/${filename}`;
}

const ALLOWED = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED.has(ext)) return cb(new Error('Only image files are allowed (png, jpg, gif, webp)'));
    cb(null, true);
  },
});

router.post('/', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file uploaded' });
    try {
      const url = await saveFile(req.file, 'images');
      res.json({ url });
    } catch (e) {
      console.error('upload failed:', e);
      res.status(502).json({ error: 'upload failed, try again' });
    }
  });
});

// A separate, larger-limit endpoint for short video clips (story videos).
// Kept apart from the image route above so the 5MB image cap (paired with
// client-side compression) doesn't have to be loosened for everyone just to
// fit video.
const ALLOWED_VIDEO = new Set(['.mp4', '.webm', '.mov']);
const uploadVideo = multer({
  storage,
  limits: { fileSize: 40 * 1024 * 1024 }, // 40MB — a short story clip
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_VIDEO.has(ext)) return cb(new Error('Only video files are allowed (mp4, webm, mov)'));
    cb(null, true);
  },
});

router.post('/video', requireAuth, (req, res) => {
  uploadVideo.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file uploaded' });
    try {
      const url = await saveFile(req.file, 'videos');
      res.json({ url });
    } catch (e) {
      console.error('upload failed:', e);
      res.status(502).json({ error: 'upload failed, try again' });
    }
  });
});

// A general "share a file" endpoint for chat, up to 20MB. Returns the
// original filename and size too, since document bubbles show those
// instead of a thumbnail.
// This is an ALLOW-list on purpose: a block-list let .html / .svg / .js
// files through, and those run scripts when opened from our own domain
// (stored XSS that could steal a login token).
const ALLOWED_DOC_EXT = new Set([
  '.pdf', '.txt', '.csv', '.md', '.rtf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
  '.zip', '.rar', '.7z',
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.mp3', '.m4a', '.wav', '.ogg', '.mp4', '.mov', '.webm',
]);
const uploadDocument = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_DOC_EXT.has(ext)) return cb(new Error('That file type is not allowed'));
    cb(null, true);
  },
});

router.post('/document', requireAuth, (req, res) => {
  uploadDocument.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file uploaded' });
    try {
      const url = await saveFile(req.file, 'documents');
      res.json({ url, name: req.file.originalname, size: req.file.size });
    } catch (e) {
      console.error('upload failed:', e);
      res.status(502).json({ error: 'upload failed, try again' });
    }
  });
});

module.exports = router;
