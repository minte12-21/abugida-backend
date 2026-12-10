const router = require('express').Router();
const { z } = require('zod');
const { query, tx } = require('../db');
const { ah, HttpError, isUuid } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { broadcast, emit } = require('../realtime');
const { shape, SELECT } = require('./products');

// Stock overview. Admin sees the same list read-only (no buying price).
router.get(
  '/',
  ...requireRole('admin', 'owner'),
  ah(async (req, res) => {
    const { rows } = await query(`${SELECT} order by p.created_at desc limit 1000`);
    res.json(rows.map((p) => shape(p, req.user.role)));
  })
);

// delta can be positive (add stock) or negative (decrease). Hits 0 -> product becomes hidden automatically.
router.post(
  '/:id/adjust',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z.object({ delta: z.coerce.number().int().min(-100000).max(100000).refine((n) => n !== 0, 'invalid_delta') }).parse(req.body);

    const stock = await tx(async (c) => {
      const { rows } = await c.query('select id, stock, buy_price from products where id = $1 for update', [req.params.id]);
      const p = rows[0];
      if (!p) throw new HttpError(404, 'not_found');
      const next = p.stock + d.delta;
      if (next < 0) throw new HttpError(400, 'stock_below_zero');
      await c.query('update products set stock = $1, hidden = (hidden or $2), updated_at = now() where id = $3', [next, next === 0, p.id]);
      await c.query('insert into stock_log (product_id, delta, unit_cost, reason) values ($1,$2,$3,$4)', [
        p.id,
        d.delta,
        p.buy_price,
        d.delta > 0 ? 'restock' : 'adjust',
      ]);
      return next;
    });
    broadcast('catalog:changed');
    emit('owners', 'stock:changed');
    emit('admins', 'stock:changed');
    res.json({ stock });
  })
);

module.exports = router;
