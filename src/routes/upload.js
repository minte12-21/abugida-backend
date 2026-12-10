const router = require('express').Router();
const multer = require('multer');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { ah, HttpError } = require('../utils');
const { requireAuth } = require('../middleware/auth');
const { uploadBuffer } = require('../storage');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 10 } });
const limiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 80, standardHeaders: true, legacyHeaders: false, message: { error: 'too_many_uploads' } });

// Never trust the client's mime type / file name: detect the real image type from the file header.
function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (b.subarray(0, 3).toString('latin1') === 'GIF') return { ext: 'gif', mime: 'image/gif' };
  return null;
}

const FOLDERS = {
  products: ['owner'],
  sales: ['admin', 'owner'],
  chat: ['user', 'admin', 'owner'],
  avatars: ['admin', 'owner'],
};

router.post(
  '/',
  requireAuth,
  limiter,
  upload.array('files', 10),
  ah(async (req, res) => {
    const folder = String(req.query.folder || 'chat');
    if (!FOLDERS[folder]) throw new HttpError(400, 'invalid_folder');
    if (!FOLDERS[folder].includes(req.user.role)) throw new HttpError(403, 'forbidden');
    if (!req.files || !req.files.length) throw new HttpError(400, 'no_files');

    const month = new Date().toISOString().slice(0, 7);
    const urls = [];
    for (const f of req.files) {
      const type = sniff(f.buffer);
      if (!type) throw new HttpError(400, 'invalid_image');
      urls.push(await uploadBuffer(`${folder}/${month}/${crypto.randomUUID()}.${type.ext}`, f.buffer, type.mime));
    }
    res.status(201).json({ urls });
  })
);

module.exports = router;
