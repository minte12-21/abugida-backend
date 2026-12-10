const { z } = require('zod');

// wrap async route handlers so errors reach the error middleware
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// 0911223344 / +251911223344 / 251911223344 / 911223344  ->  0911223344
function normalizePhone(raw) {
  let d = String(raw || '').replace(/[^\d]/g, '');
  if (d.startsWith('251') && d.length === 12) d = '0' + d.slice(3);
  else if (d.length === 9 && /^[79]/.test(d)) d = '0' + d;
  return /^0[79]\d{8}$/.test(d) ? d : null;
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === 'string' && uuidRe.test(v);

const phoneZ = z.string().transform((v) => normalizePhone(v)).refine((v) => !!v, 'invalid_phone');
const pinZ = z.string().regex(/^\d{4,6}$/, 'invalid_pin');
const tgZ = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .transform((v) => (v ? v.replace(/^@/, '') : null))
  .refine((v) => !v || /^[A-Za-z0-9_]{3,32}$/.test(v), 'invalid_telegram');
const textZ = (max) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    telegram: u.telegram,
    description: u.description,
    avatar_url: u.avatar_url,
    role: u.role,
    created_at: u.created_at,
  };
}

// escape LIKE wildcards in user search text
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

module.exports = { ah, HttpError, normalizePhone, isUuid, phoneZ, pinZ, tgZ, textZ, publicUser, likeEscape };
