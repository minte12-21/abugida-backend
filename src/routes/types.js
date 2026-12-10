const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../db');
const { ah, HttpError, isUuid } = require('../utils');
const { optionalAuth, requireRole } = require('../middleware/auth');
const { broadcast } = require('../realtime');

// Oldest first -> the newest type appears at the END of the list.
router.get(
  '/',
  optionalAuth,
  ah(async (req, res) => {
    const isOwner = req.user && req.user.role === 'owner';
    const all = isOwner && req.query.all === '1';
    const g = req.query.gender;
    const genders = g === 'boys' || g === 'girls' ? [g, 'both'] : null;
    const { rows } = await query(
      `select t.id, t.name_am, t.name_en, t.hidden, t.created_at,
         (select p.images[1] from products p
            where p.type_id = t.id and (p.hidden = false or $2) and cardinality(p.images) > 0
              and ($1::text[] is null or p.gender = any($1::text[]))
            order by p.created_at desc limit 1) as cover,
         (select count(*) from products p
            where p.type_id = t.id and (p.hidden = false or $2)
              and ($1::text[] is null or p.gender = any($1::text[]))) as count
       from types t
       where $2
          or (t.hidden = false and (
                $1::text[] is null
                or exists (select 1 from products p where p.type_id = t.id and p.hidden = false and p.gender = any($1::text[]))
                or not exists (select 1 from products p where p.type_id = t.id and p.hidden = false)
          ))
       order by t.created_at asc`,
      [genders, all]
    );
    res.json(rows);
  })
);

const nameZ = z.string().trim().min(1).max(60);

router.post(
  '/',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const d = z.object({ name_am: nameZ.optional(), name_en: nameZ.optional() }).parse(req.body);
    if (!d.name_am && !d.name_en) throw new HttpError(400, 'name_required');
    const { rows } = await query('insert into types (name_am, name_en) values ($1,$2) returning *', [
      d.name_am || d.name_en,
      d.name_en || d.name_am,
    ]);
    broadcast('catalog:changed');
    res.status(201).json(rows[0]);
  })
);

router.patch(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z.object({ name_am: nameZ.optional(), name_en: nameZ.optional(), hidden: z.boolean().optional() }).parse(req.body);
    const sets = [];
    const vals = [];
    for (const [k, v] of Object.entries(d)) {
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    vals.push(req.params.id);
    const { rows } = await query(`update types set ${sets.join(', ')} where id = $${vals.length} returning *`, vals);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    broadcast('catalog:changed');
    res.json(rows[0]);
  })
);

router.delete(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query('select count(*) as n from products where type_id = $1', [req.params.id]);
    if (rows[0].n > 0) throw new HttpError(409, 'type_has_products');
    await query('delete from types where id = $1', [req.params.id]);
    broadcast('catalog:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
