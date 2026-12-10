const router = require('express').Router();
const { z } = require('zod');
const { query, tx } = require('../db');
const { ah, HttpError } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { broadcast, emit } = require('../realtime');
const { isOurUrl } = require('../storage');
const { ethToGregIso, isValidEth } = require('../ethiopian');

const SALE_SELECT = `select s.*, u.name as sold_by from sales s left join users u on u.id = s.created_by`;

// Admin never receives buying price / profit.
function shape(s, role) {
  const out = {
    id: s.id,
    product_id: s.product_id,
    product_name: s.product_name,
    product_code: s.product_code,
    qty: s.qty,
    unit_price: s.unit_price,
    total: s.qty * s.unit_price,
    sold_at: s.sold_at,
    sold_eth: s.sold_eth,
    buyer_name: s.buyer_name,
    buyer_phone: s.buyer_phone,
    screenshot_url: s.screenshot_url,
    txn_ref: s.txn_ref,
    sold_by: s.sold_by,
    created_at: s.created_at,
  };
  if (role === 'owner') {
    out.unit_cost = s.unit_cost;
    out.profit = (s.unit_price - s.unit_cost) * s.qty;
  }
  return out;
}

router.get(
  '/',
  ...requireRole('admin', 'owner'),
  ah(async (req, res) => {
    const { rows } = await query(`${SALE_SELECT} order by s.sold_at desc, s.created_at desc limit 1000`);
    res.json(rows.map((s) => shape(s, req.user.role)));
  })
);

const saleSchema = z.object({
  product_id: z.string().uuid(),
  qty: z.coerce.number().int().min(1).max(100000),
  unit_price: z.coerce.number().min(0).max(1e9),
  eth: z.object({ y: z.coerce.number().int(), m: z.coerce.number().int(), d: z.coerce.number().int() }),
  buyer_name: z.string().trim().min(1).max(100),
  buyer_phone: z.string().trim().max(30).optional().nullable().transform((v) => v || null),
  screenshot_url: z.string().url().max(600).refine(isOurUrl, 'invalid_image').optional().nullable(),
  txn_ref: z.string().trim().max(300).optional().nullable().transform((v) => v || null),
});

router.post(
  '/',
  ...requireRole('admin', 'owner'),
  ah(async (req, res) => {
    const d = saleSchema.parse(req.body);
    if (!isValidEth(d.eth.y, d.eth.m, d.eth.d)) throw new HttpError(400, 'invalid_date');
    const soldAt = ethToGregIso(d.eth.y, d.eth.m, d.eth.d);

    const id = await tx(async (c) => {
      const { rows } = await c.query('select * from products where id = $1 for update', [d.product_id]);
      const p = rows[0];
      if (!p) throw new HttpError(404, 'not_found');
      if (p.stock < d.qty) throw new HttpError(409, 'not_enough_stock');
      const next = p.stock - d.qty;
      // stock reached 0 -> product is hidden automatically (owner can re-show it manually)
      await c.query('update products set stock = $1, hidden = (hidden or $2), updated_at = now() where id = $3', [next, next === 0, p.id]);
      const ins = await c.query(
        `insert into sales (product_id, product_name, product_code, qty, unit_price, unit_cost, sold_at, sold_eth,
                            buyer_name, buyer_phone, screenshot_url, txn_ref, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [p.id, p.name, p.code, d.qty, d.unit_price, p.buy_price, soldAt, `${d.eth.y}-${d.eth.m}-${d.eth.d}`, d.buyer_name, d.buyer_phone, d.screenshot_url || null, d.txn_ref, req.user.id]
      );
      await c.query('insert into stock_log (product_id, delta, unit_cost, reason) values ($1,$2,$3,$4)', [p.id, -d.qty, p.buy_price, 'sold']);
      return ins.rows[0].id;
    });

    const out = await query(`${SALE_SELECT} where s.id = $1`, [id]);
    broadcast('catalog:changed');
    ['owners', 'admins'].forEach((r) => {
      emit(r, 'sales:changed');
      emit(r, 'stock:changed');
    });
    res.status(201).json(shape(out.rows[0], req.user.role));
  })
);

module.exports = router;
