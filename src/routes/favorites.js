const router = require('express').Router();
const { query } = require('../db');
const { ah, HttpError, isUuid } = require('../utils');
const { requireAuth } = require('../middleware/auth');
const { emit } = require('../realtime');
const { shape, SELECT } = require('./products');

router.get(
  '/ids',
  requireAuth,
  ah(async (req, res) => {
    const { rows } = await query('select product_id from favorites where user_id = $1', [req.user.id]);
    res.json(rows.map((r) => r.product_id));
  })
);

router.get(
  '/',
  requireAuth,
  ah(async (req, res) => {
    const { rows } = await query(
      `${SELECT} join favorites f on f.product_id = p.id
       where f.user_id = $1 and p.hidden = false and t.hidden = false
       order by f.created_at desc`,
      [req.user.id]
    );
    res.json(rows.map((p) => shape(p, req.user.role)));
  })
);

router.post(
  '/:id',
  requireAuth,
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    await query(
      `insert into favorites (user_id, product_id)
       select $1, id from products where id = $2
       on conflict do nothing`,
      [req.user.id, req.params.id]
    );
    emit('u:' + req.user.id, 'favorites:changed');
    res.json({ ok: true });
  })
);

router.delete(
  '/:id',
  requireAuth,
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    await query('delete from favorites where user_id = $1 and product_id = $2', [req.user.id, req.params.id]);
    emit('u:' + req.user.id, 'favorites:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
