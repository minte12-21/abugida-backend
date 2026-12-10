const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../db');
const { ah } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const KEYS = ['tg_username', 'hours', 'location', 'support_phone'];

router.get(
  '/',
  ah(async (req, res) => {
    const { rows } = await query('select key, value from settings where key = any($1::text[])', [KEYS]);
    const out = Object.fromEntries(KEYS.map((k) => [k, '']));
    rows.forEach((r) => (out[r.key] = r.value));
    res.json(out);
  })
);

router.put(
  '/',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const shape = Object.fromEntries(KEYS.map((k) => [k, z.string().trim().max(200).optional()]));
    const d = z.object(shape).parse(req.body);
    for (const [k, v] of Object.entries(d)) {
      const val = k === 'tg_username' ? v.replace(/^@/, '') : v;
      await query(
        'insert into settings (key, value) values ($1,$2) on conflict (key) do update set value = excluded.value',
        [k, val]
      );
    }
    broadcast('settings:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
