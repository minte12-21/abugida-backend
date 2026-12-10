const router = require('express').Router();
const { z } = require('zod');
const { query, tx } = require('../db');
const { ah, HttpError, isUuid, phoneZ, pinZ, tgZ, textZ, publicUser } = require('../utils');
const { optionalAuth, requireAuth, requireRole, signToken } = require('../middleware/auth');
const { createUser, notify } = require('../services/users');
const { createMessage, emitMessage, SELECT: MSG_SELECT } = require('../services/messages');
const { emit } = require('../realtime');

const orderSchema = z.object({
  items: z
    .array(z.object({ product_id: z.string().uuid(), qty: z.coerce.number().int().min(1).max(99) }))
    .min(1)
    .max(30),
  description: textZ(500),
  contact: z.object({ name: z.string().trim().min(1).max(80), phone: phoneZ, pin: pinZ, telegram: tgZ }).optional(),
});

// Create an order. Guests pass `contact`; this creates their account in the same step.
router.post(
  '/',
  optionalAuth,
  ah(async (req, res) => {
    const d = orderSchema.parse(req.body);
    let user = req.user;
    let token = null;
    if (user && user.role === 'owner') throw new HttpError(403, 'owner_cannot_order');

    // merge duplicate product ids
    const qtyById = new Map();
    d.items.forEach((i) => qtyById.set(i.product_id, Math.min(99, (qtyById.get(i.product_id) || 0) + i.qty)));
    const ids = [...qtyById.keys()];

    const { rows: products } = await query(
      `select p.id, p.name, p.name_en, p.code, p.sell_price, p.gender, p.images, t.name_am as type_am, t.name_en as type_en
       from products p join types t on t.id = p.type_id
       where p.id = any($1::uuid[]) and p.hidden = false and t.hidden = false`,
      [ids]
    );
    if (products.length !== ids.length) throw new HttpError(400, 'product_unavailable');

    if (!user) {
      if (!d.contact) throw new HttpError(401, 'login_required');
      user = await createUser({ ...d.contact, description: null, role: 'user' });
      token = signToken(user.id);
      emit('owners', 'users:changed');
    }

    const items = products.map((p) => ({
      product_id: p.id,
      name: p.name,
      name_en: p.name_en,
      qty: qtyById.get(p.id),
      type_am: p.type_am,
      type_en: p.type_en,
      gender: p.gender,
      image: p.images[0] || null,
      code: p.code, // visible to owner only (stripped for customers below)
      sell_price: p.sell_price,
    }));

    const { order, message, notification } = await tx(async (c) => {
      const { rows } = await c.query('insert into orders (user_id, items, description) values ($1,$2,$3) returning *', [
        user.id,
        JSON.stringify(items),
        d.description,
      ]);
      const order = rows[0];
      const lines = items.map((i) => `• ${i.name} × ${i.qty}`);
      const body = ['🛒', ...lines, d.description ? `\n${d.description}` : ''].join('\n').trim();
      const message = await createMessage(c, {
        threadId: user.id,
        senderId: user.id,
        body,
        images: items.map((i) => i.image).filter(Boolean).slice(0, 10),
        kind: 'order',
        meta: {
          orderId: order.id,
          status: 'new',
          items: items.map((i) => ({ name: i.name, name_en: i.name_en, qty: i.qty, type_am: i.type_am, type_en: i.type_en, gender: i.gender })),
        },
      });
      const notification = await notify(c, user.id, 'ትዕዛዝዎ ደርሶናል · Order received', lines.join('\n'), '/orders');
      return { order, message, notification };
    });

    emitMessage('message:new', message);
    emit('u:' + user.id, 'orders:changed');
    emit('owners', 'orders:changed');
    emit('u:' + user.id, 'notification:new', notification);

    res.status(201).json({ order: { ...order, items: items.map(stripStaff) }, token, user: token ? publicUser(user) : undefined });
  })
);

const stripStaff = (i) => {
  const { code, sell_price, ...rest } = i;
  return rest;
};

router.get(
  '/',
  requireAuth,
  ah(async (req, res) => {
    const { rows } = await query('select * from orders where user_id = $1 order by created_at desc limit 100', [req.user.id]);
    res.json(rows.map((o) => ({ ...o, items: o.items.map(stripStaff) })));
  })
);

router.get(
  '/all',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const { rows } = await query(
      `select o.*, u.name as user_name, u.phone as user_phone, u.telegram as user_telegram
       from orders o join users u on u.id = o.user_id
       order by o.created_at desc limit 300`
    );
    res.json(rows);
  })
);

// Orders the owner has not opened yet (drives the red badge). Opening the orders page or the customer's chat marks them seen.
router.get(
  '/unseen',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const { rows } = await query('select count(*) as n from orders where not seen_by_owner');
    res.json({ count: rows[0].n });
  })
);

router.post(
  '/seen',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const d = z.object({ user_id: z.string().uuid().optional() }).parse(req.body || {});
    const r = d.user_id
      ? await query('update orders set seen_by_owner = true where user_id = $1 and not seen_by_owner', [d.user_id])
      : await query('update orders set seen_by_owner = true where not seen_by_owner');
    if (r.rowCount) emit('owners', 'orders:changed');
    res.json({ ok: true });
  })
);

const STATUS_TEXT = {
  confirmed: 'ትዕዛዝዎ ተረጋግጧል · Your order is confirmed',
  delivered: 'ትዕዛዝዎ ደርሷል · Your order is delivered',
  cancelled: 'ትዕዛዝዎ ተሰርዟል · Your order was cancelled',
};

router.patch(
  '/:id/status',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z.object({ status: z.enum(['new', 'confirmed', 'delivered', 'cancelled']) }).parse(req.body);
    const { rows } = await query('update orders set status = $1 where id = $2 returning *', [d.status, req.params.id]);
    const order = rows[0];
    if (!order) throw new HttpError(404, 'not_found');

    // keep the order card in the chat in sync
    await query(
      `update messages set meta = jsonb_set(meta, '{status}', to_jsonb($1::text)) where kind = 'order' and meta->>'orderId' = $2`,
      [d.status, order.id]
    );
    const msgs = await query(`${MSG_SELECT} where m.kind = 'order' and m.meta->>'orderId' = $1`, [order.id]);
    msgs.rows.forEach((m) => emitMessage('message:updated', m));

    if (STATUS_TEXT[d.status]) {
      const n = await notify(
        require('../db').pool,
        order.user_id,
        STATUS_TEXT[d.status],
        null,
        '/orders'
      );
      emit('u:' + order.user_id, 'notification:new', n);
    }
    emit('u:' + order.user_id, 'orders:changed');
    emit('owners', 'orders:changed');
    res.json(order);
  })
);

module.exports = router;
