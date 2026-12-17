const router = require('express').Router();
const { z } = require('zod');
const { query, tx } = require('../db');
const { ah, HttpError, isUuid, likeEscape } = require('../utils');
const { optionalAuth, requireAuth, requireRole } = require('../middleware/auth');
const { createMessage, emitMessage } = require('../services/messages');
const { broadcast, emit } = require('../realtime');
const { isOurUrl, removeByUrls } = require('../storage');

const SELECT = `select p.*, t.name_am as type_am, t.name_en as type_en, t.hidden as type_hidden
                from products p join types t on t.id = p.type_id`;

// Role-aware output. Customers never receive code, prices or stock counts.
function shape(p, role) {
  const out = {
    id: p.id,
    name: p.name,
    name_en: p.name_en,
    description: p.description,
    description_en: p.description_en,
    type_id: p.type_id,
    type_am: p.type_am,
    type_en: p.type_en,
    gender: p.gender,
    images: p.images,
    created_at: p.created_at,
    in_stock: p.stock > 0,
  };
  if (role === 'admin' || role === 'owner') {
    out.code = p.code;
    out.sell_price = p.sell_price;
    out.stock = p.stock;
    out.hidden = p.hidden;
    out.type_hidden = p.type_hidden;
  }
  if (role === 'owner') out.buy_price = p.buy_price;
  return out;
}

const base = {
  name: z.string().trim().min(1).max(120),
  name_en: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  description: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
  description_en: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
  type_id: z.string().uuid(),
  gender: z.enum(['boys', 'girls', 'both']),
  code: z.string().trim().min(1).max(40),
  buy_price: z.coerce.number().min(0).max(1e9),
  sell_price: z.coerce.number().min(0).max(1e9),
  stock: z.coerce.number().int().min(0).max(100000),
  hidden: z.boolean().optional(),
  images: z.array(z.string().url().max(600).refine(isOurUrl, 'invalid_image')).max(10),
};
const createSchema = z.object(base);
const updateSchema = z.object(base).partial();

async function getOne(id) {
  const { rows } = await query(`${SELECT} where p.id = $1`, [id]);
  return rows[0];
}

router.get(
  '/',
  optionalAuth,
  ah(async (req, res) => {
    const role = req.user && req.user.role;
    const staff = role === 'admin' || role === 'owner';
    const where = [];
    const params = [];
    const add = (sql, v) => {
      params.push(v);
      where.push(sql.split('$$').join('$' + params.length));
    };

    if (!(role === 'owner' && req.query.all === '1')) where.push('p.hidden = false and t.hidden = false');
    if (req.query.gender === 'boys' || req.query.gender === 'girls') add('p.gender = any($$::text[])', [req.query.gender, 'both']);
    if (isUuid(req.query.type)) add('p.type_id = $$', req.query.type);
    if (typeof req.query.ids === 'string') {
      const ids = req.query.ids.split(',').filter(isUuid).slice(0, 100);
      add('p.id = any($$::uuid[])', ids);
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const like = `%${likeEscape(req.query.q.trim().slice(0, 60))}%`;
      add(
        `(p.name ilike $$ or coalesce(p.name_en,'') ilike $$ or coalesce(p.description,'') ilike $$ or coalesce(p.description_en,'') ilike $$${staff ? ' or p.code ilike $$' : ''})`,
        like
      );
    }
    const sql = `${SELECT} ${where.length ? 'where ' + where.join(' and ') : ''} order by p.created_at desc limit 500`;
    const { rows } = await query(sql, params);
    res.json(rows.map((p) => shape(p, role)));
  })
);

// The "ask price" text: everything about the product except the price (the owner answers with the price).
async function askText(p, lang) {
  const en = lang === 'en';
  const genderLabel = { boys: en ? 'Boys' : 'ወንዶች', girls: en ? 'Girls' : 'ሴቶች', both: en ? 'Boys & Girls' : 'ለሁለቱም' }[p.gender];
  const lines = [
    'ABUGIDA',
    en ? 'Price inquiry' : 'የዋጋ ጥያቄ',
    '',
    `${en ? 'Product' : 'ምርት'}: ${en && p.name_en ? p.name_en : p.name}`,
    `${en ? 'Code' : 'ኮድ'}: ${p.code}`,
    `${en ? 'Type' : 'ዓይነት'}: ${en ? p.type_en : p.type_am}`,
    `${en ? 'For' : 'ለ'}: ${genderLabel}`,
  ];
  const desc = en ? p.description_en || p.description : p.description || p.description_en;
  if (desc) lines.push(`${en ? 'Description' : 'ማብራሪያ'}: ${desc}`);
  return lines.join('\n');
}

// Telegram "Ask price" link (for visitors who are not logged in).
router.get(
  '/:id/ask',
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const p = await getOne(req.params.id);
    if (!p || p.hidden || p.type_hidden) throw new HttpError(404, 'not_found');
    const { rows } = await query("select value from settings where key = 'tg_username'");
    const username = (rows[0] && rows[0].value) || '';
    const text = await askText(p, req.query.lang === 'en' ? 'en' : 'am');
    res.json({ text, username, url: username ? `https://t.me/${username}?text=${encodeURIComponent(text)}` : null });
  })
);

// "Ask price" for logged-in customers / admins: posts the product photo + info into their chat with the owner.
router.post(
  '/:id/ask-chat',
  requireAuth,
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    if (req.user.role === 'owner') throw new HttpError(400, 'use_thread');
    const p = await getOne(req.params.id);
    if (!p || p.hidden || p.type_hidden) throw new HttpError(404, 'not_found');
    const text = await askText(p, req.body && req.body.lang === 'en' ? 'en' : 'am');
    const msg = await tx((c) =>
      createMessage(c, {
        threadId: req.user.id,
        senderId: req.user.id,
        body: text,
        images: (p.images || []).slice(0, 1),
        meta: { shared: true, product_id: p.id }, // the photo belongs to the catalog: never delete the file with the message
      })
    );
    emitMessage('message:new', msg);
    res.status(201).json(msg);
  })
);

router.get(
  '/:id',
  optionalAuth,
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const role = req.user && req.user.role;
    const p = await getOne(req.params.id);
    if (!p) throw new HttpError(404, 'not_found');
    if ((p.hidden || p.type_hidden) && role !== 'owner' && role !== 'admin') throw new HttpError(404, 'not_found');
    res.json(shape(p, role));
  })
);

router.post(
  '/',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const d = createSchema.parse(req.body);
    const id = await tx(async (c) => {
      const { rows } = await c.query(
        `insert into products (name, name_en, description, description_en, type_id, gender, code, buy_price, sell_price, stock, hidden, images)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [d.name, d.name_en, d.description, d.description_en, d.type_id, d.gender, d.code, d.buy_price, d.sell_price, d.stock, d.hidden ?? d.stock === 0, d.images]
      );
      if (d.stock > 0)
        await c.query('insert into stock_log (product_id, delta, unit_cost, reason) values ($1,$2,$3,$4)', [rows[0].id, d.stock, d.buy_price, 'created']);
      return rows[0].id;
    });
    broadcast('catalog:changed');
    res.status(201).json(shape(await getOne(id), 'owner'));
  })
);

router.patch(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const id = req.params.id;
    if (!isUuid(id)) throw new HttpError(404, 'not_found');
    const d = updateSchema.parse(req.body);
    if (!Object.keys(d).length) throw new HttpError(400, 'nothing_to_update');

    const old = await tx(async (c) => {
      const { rows } = await c.query('select * from products where id = $1 for update', [id]);
      const prev = rows[0];
      if (!prev) throw new HttpError(404, 'not_found');
      const data = { ...d };
      if (data.stock === 0 && prev.stock > 0 && data.hidden === undefined) data.hidden = true;

      // column names come only from the zod schema keys above (whitelist), values are parameters
      const sets = [];
      const vals = [];
      for (const [k, v] of Object.entries(data)) {
        vals.push(v);
        sets.push(`${k} = $${vals.length}`);
      }
      sets.push('updated_at = now()');
      vals.push(id);
      await c.query(`update products set ${sets.join(', ')} where id = $${vals.length}`, vals);

      if (data.stock !== undefined && data.stock !== prev.stock)
        await c.query('insert into stock_log (product_id, delta, unit_cost, reason) values ($1,$2,$3,$4)', [
          id,
          data.stock - prev.stock,
          data.buy_price ?? prev.buy_price,
          'edit',
        ]);
      return prev;
    });

    if (d.images) await removeByUrls(old.images.filter((u) => !d.images.includes(u)));
    broadcast('catalog:changed');
    emit('owners', 'stock:changed');
    res.json(shape(await getOne(id), 'owner'));
  })
);

router.patch(
  '/:id/hidden',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z.object({ hidden: z.boolean() }).parse(req.body);
    const { rowCount } = await query('update products set hidden = $1, updated_at = now() where id = $2', [d.hidden, req.params.id]);
    if (!rowCount) throw new HttpError(404, 'not_found');
    broadcast('catalog:changed');
    res.json({ ok: true });
  })
);

router.delete(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query('delete from products where id = $1 returning images', [req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    await removeByUrls(rows[0].images);
    broadcast('catalog:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
module.exports.shape = shape;
module.exports.SELECT = SELECT;
