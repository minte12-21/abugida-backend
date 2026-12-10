const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { query } = require('../db');
const { ah, HttpError, phoneZ, pinZ, tgZ, textZ, publicUser } = require('../utils');
const { signToken, requireAuth } = require('../middleware/auth');
const { createUser } = require('../services/users');
const { isOurUrl } = require('../storage');
const { emit } = require('../realtime');

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_attempts' },
});

const DUMMY_HASH = bcrypt.hashSync('000000', 10); // keeps login timing similar for unknown phones

router.post(
  '/register',
  limiter,
  ah(async (req, res) => {
    const d = z
      .object({
        name: z.string().trim().min(1).max(80),
        phone: phoneZ,
        pin: pinZ,
        telegram: tgZ,
        description: textZ(500),
      })
      .parse(req.body);
    const user = await createUser({ ...d, role: 'user' });
    emit('owners', 'users:changed');
    res.status(201).json({ token: signToken(user.id), user: publicUser(user) });
  })
);

router.post(
  '/login',
  limiter,
  ah(async (req, res) => {
    const d = z.object({ phone: phoneZ, pin: z.string().max(12) }).parse(req.body);
    const { rows } = await query('select * from users where phone = $1', [d.phone]);
    const u = rows[0];
    const ok = await bcrypt.compare(d.pin, u ? u.pin_hash : DUMMY_HASH);
    if (!u || !ok) throw new HttpError(401, 'invalid_credentials');
    res.json({ token: signToken(u.id), user: publicUser(u) });
  })
);

router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

router.patch(
  '/me',
  requireAuth,
  ah(async (req, res) => {
    const d = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        phone: phoneZ.optional(), // NEW: allow changing the phone number
        telegram: tgZ,
        description: textZ(500),
        avatar_url: z.string().url().max(500).refine(isOurUrl, 'invalid_image').optional().nullable(),
        current_pin: z.string().max(12).optional(),
        new_pin: pinZ.optional(),
      })
      .parse(req.body);

    // profile photos are for the owner and admins only
    if (req.user.role === 'user' && d.avatar_url) throw new HttpError(403, 'forbidden');

    const { rows: me } = await query('select pin_hash, phone from users where id = $1', [req.user.id]);

    // NEW: changing the phone (the login ID) needs the current PIN and a free number
    const phoneChanged = d.phone !== undefined && d.phone !== me[0].phone;
    if (phoneChanged) {
      if (!d.current_pin || !(await bcrypt.compare(d.current_pin, me[0].pin_hash))) throw new HttpError(403, 'wrong_pin');
      const taken = await query('select 1 from users where phone = $1 and id <> $2', [d.phone, req.user.id]);
      if (taken.rows[0]) throw new HttpError(409, 'phone_taken');
    }

    if (d.new_pin) {
      if (!d.current_pin || !(await bcrypt.compare(d.current_pin, me[0].pin_hash))) throw new HttpError(403, 'wrong_pin');
      await query('update users set pin_hash = $1 where id = $2', [await bcrypt.hash(d.new_pin, 10), req.user.id]);
    }

    const sets = [];
    const vals = [];
    const body = req.body || {};
    if (d.name !== undefined) { vals.push(d.name); sets.push(`name = $${vals.length}`); }
    if (phoneChanged) { vals.push(d.phone); sets.push(`phone = $${vals.length}`); }
    if ('telegram' in body) { vals.push(d.telegram); sets.push(`telegram = $${vals.length}`); }
    if ('description' in body) { vals.push(d.description); sets.push(`description = $${vals.length}`); }
    if ('avatar_url' in body) { vals.push(d.avatar_url || null); sets.push(`avatar_url = $${vals.length}`); }
    if (sets.length) {
      vals.push(req.user.id);
      await query(`update users set ${sets.join(', ')} where id = $${vals.length}`, vals);
      emit('owners', 'users:changed');
    }
    const { rows } = await query('select * from users where id = $1', [req.user.id]);
    res.json({ user: publicUser(rows[0]) });
  })
);

module.exports = router;