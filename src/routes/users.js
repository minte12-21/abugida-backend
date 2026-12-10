const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query } = require('../db');
const { ah, HttpError, isUuid, phoneZ, pinZ, tgZ, textZ, publicUser, likeEscape } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { createUser } = require('../services/users');
const { removeByUrls } = require('../storage');
const { emit } = require('../realtime');

// Owner-only. The PIN hash is never returned.
router.use(...requireRole('owner'));

const COUNTS = `(select count(*) from orders o where o.user_id = u.id) as orders_count,
                (select count(*) from favorites f where f.user_id = u.id) as favorites_count`;
const COLS = 'u.id, u.name, u.phone, u.telegram, u.description, u.avatar_url, u.role, u.created_at';

router.get(
  '/',
  ah(async (req, res) => {
    const params = [];
    let where = "where u.role <> 'owner'";
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      params.push(`%${likeEscape(req.query.q.trim().slice(0, 60))}%`);
      where += ` and (u.name ilike $1 or u.phone ilike $1 or coalesce(u.telegram,'') ilike $1)`;
    }
    const { rows } = await query(`select ${COLS}, ${COUNTS} from users u ${where} order by u.created_at desc limit 500`, params);
    res.json(rows);
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query(`select ${COLS}, ${COUNTS} from users u where u.id = $1`, [req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    res.json(rows[0]);
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    const d = z
      .object({
        name: z.string().trim().min(1).max(80),
        phone: phoneZ,
        pin: pinZ,
        role: z.enum(['user', 'admin']).default('user'),
        telegram: tgZ,
        description: textZ(500),
      })
      .parse(req.body);
    const user = await createUser(d);
    emit('owners', 'users:changed');
    res.status(201).json(publicUser(user));
  })
);

router.patch(
  '/:id',
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        phone: phoneZ.optional(),
        role: z.enum(['user', 'admin']).optional(),
        telegram: tgZ,
        description: textZ(500),
        pin: pinZ.optional(),
      })
      .parse(req.body);
    const { rows } = await query('select id, role from users where id = $1', [req.params.id]);
    if (!rows[0] || rows[0].role === 'owner') throw new HttpError(404, 'not_found');

    const body = req.body || {};
    const sets = [];
    const vals = [];
    const put = (col, v) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if (d.name !== undefined) put('name', d.name);
    if (d.phone !== undefined) put('phone', d.phone);
    if (d.role !== undefined) put('role', d.role);
    if ('telegram' in body) put('telegram', d.telegram);
    if ('description' in body) put('description', d.description);
    if (d.pin) put('pin_hash', await bcrypt.hash(d.pin, 10));
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    vals.push(req.params.id);
    await query(`update users set ${sets.join(', ')} where id = $${vals.length}`, vals);
    const out = await query(`select ${COLS}, ${COUNTS} from users u where u.id = $1`, [req.params.id]);
    emit('owners', 'users:changed');
    emit('u:' + req.params.id, 'session:changed');
    res.json(out.rows[0]);
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query('select id, role, avatar_url from users where id = $1', [req.params.id]);
    if (!rows[0] || rows[0].role === 'owner') throw new HttpError(404, 'not_found');

    // clean up their uploaded chat images (order messages only hold catalog photos, which stay)
    const imgs = await query("select unnest(images) as url from messages where thread_id = $1 and kind = 'text'", [req.params.id]);
    await query('delete from users where id = $1', [req.params.id]);
    await removeByUrls([...imgs.rows.map((r) => r.url), rows[0].avatar_url].filter(Boolean));
    emit('owners', 'users:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
