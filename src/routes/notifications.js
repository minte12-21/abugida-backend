const router = require('express').Router();
const { query } = require('../db');
const { ah } = require('../utils');
const { requireAuth } = require('../middleware/auth');

router.get(
  '/',
  requireAuth,
  ah(async (req, res) => {
    const { rows } = await query('select * from notifications where user_id = $1 order by created_at desc limit 100', [req.user.id]);
    res.json(rows);
  })
);

router.get(
  '/count',
  requireAuth,
  ah(async (req, res) => {
    const { rows } = await query('select count(*) as n from notifications where user_id = $1 and not read', [req.user.id]);
    res.json({ count: rows[0].n });
  })
);

router.post(
  '/read-all',
  requireAuth,
  ah(async (req, res) => {
    await query('update notifications set read = true where user_id = $1 and not read', [req.user.id]);
    res.json({ ok: true });
  })
);

module.exports = router;
