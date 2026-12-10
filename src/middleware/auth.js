const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');
const { ah } = require('../utils');

const signToken = (userId) => jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '30d' });

// Always re-load the user so deleted users / changed roles take effect immediately.
async function loadUser(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    const p = jwt.verify(h.slice(7), config.jwtSecret);
    const { rows } = await query(
      'select id, name, phone, role, telegram, description, avatar_url, created_at from users where id = $1',
      [p.sub]
    );
    return rows[0] || null;
  } catch (_) {
    return null;
  }
}

const optionalAuth = ah(async (req, res, next) => {
  req.user = await loadUser(req);
  next();
});

const requireAuth = ah(async (req, res, next) => {
  const u = await loadUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  req.user = u;
  next();
});

const requireRole = (...roles) => [
  requireAuth,
  (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'forbidden' })),
];

module.exports = { signToken, optionalAuth, requireAuth, requireRole };
