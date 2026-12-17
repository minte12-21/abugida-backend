const router = require('express').Router();
const { z } = require('zod');
const { query, pool, tx } = require('../db');
const { ah, HttpError, isUuid } = require('../utils');
const { requireAuth, requireRole } = require('../middleware/auth');
const { createMessage, emitMessage, SELECT } = require('../services/messages');
const { notify } = require('../services/users');
const { emit } = require('../realtime');
const { isOurUrl, removeByUrls } = require('../storage');

const LIST = (n = 300) => `select * from (${SELECT} where m.thread_id = $1 order by m.created_at desc limit ${n}) x order by created_at asc`;

router.get(
  '/unread',
  requireAuth,
  ah(async (req, res) => {
    const owner = req.user.role === 'owner';
    const { rows } = await query(
      owner
        ? 'select count(*) as n from messages where not read_by_owner'
        : 'select count(*) as n from messages where thread_id = $1 and not read_by_user',
      owner ? [] : [req.user.id]
    );
    res.json({ count: rows[0].n });
  })
);

// Owner inbox: every customer/admin with last message + unread count, newest conversation first
router.get(
  '/threads',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const { rows } = await query(
      `select u.id, u.name, u.phone, u.role, u.avatar_url,
              lm.body, lm.kind, cardinality(lm.images) as image_count, lm.created_at as last_at,
              (select count(*) from messages m where m.thread_id = u.id and not m.read_by_owner) as unread
       from users u
       left join lateral (
         select body, kind, images, created_at from messages where thread_id = u.id order by created_at desc limit 1
       ) lm on true
       where u.role <> 'owner'
       order by lm.created_at desc nulls last, u.created_at desc`
    );
    res.json(rows);
  })
);

// A customer's / admin's own conversation with the owner (oldest first, newest at the bottom)
router.get(
  '/mine',
  requireAuth,
  ah(async (req, res) => {
    if (req.user.role === 'owner') throw new HttpError(400, 'use_thread');
    const { rows } = await query(LIST(), [req.user.id]);
    const upd = await query('update messages set read_by_user = true where thread_id = $1 and not read_by_user', [req.user.id]);
    if (upd.rowCount) emit('u:' + req.user.id, 'message:read');
    res.json(rows);
  })
);

router.get(
  '/thread/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query(LIST(), [req.params.id]);
    const upd = await query('update messages set read_by_owner = true where thread_id = $1 and not read_by_owner', [req.params.id]);
    if (upd.rowCount) emit('owners', 'message:read');
    const seen = await query('update orders set seen_by_owner = true where user_id = $1 and not seen_by_owner', [req.params.id]);
    if (seen.rowCount) emit('owners', 'orders:changed');
    res.json(rows);
  })
);

const sendSchema = z
  .object({
    text: z.string().trim().max(4000).optional().nullable(),
    images: z.array(z.string().url().max(600).refine(isOurUrl, 'invalid_image')).max(10).optional(),
    thread_id: z.string().uuid().optional(),
  })
  .refine((d) => (d.text && d.text.length) || (d.images && d.images.length), 'empty_message');

router.post(
  '/',
  requireAuth,
  ah(async (req, res) => {
    const d = sendSchema.parse(req.body);
    const owner = req.user.role === 'owner';
    let target = null;
    let threadId = req.user.id;
    if (owner) {
      if (!d.thread_id) throw new HttpError(400, 'thread_required');
      const { rows } = await query("select id, role from users where id = $1 and role <> 'owner'", [d.thread_id]);
      if (!rows[0]) throw new HttpError(404, 'not_found');
      target = rows[0];
      threadId = target.id;
    }

    const { msg, note } = await tx(async (c) => {
      const msg = await createMessage(c, {
        threadId,
        senderId: req.user.id,
        body: d.text || null,
        images: d.images || [],
        fromOwner: owner,
      });
      let note = null;
      if (owner) {
        const snippet = d.text ? d.text.slice(0, 80) : '📷';
        note = await notify(c, threadId, 'አዲስ መልዕክት · New message', snippet, target.role === 'admin' ? '/admin/chat' : '/chat');
      }
      return { msg, note };
    });
    emitMessage('message:new', msg);
    if (note) emit('u:' + threadId, 'notification:new', note);
    res.status(201).json(msg);
  })
);

// Only the owner can delete messages or single images
router.delete(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const { rows } = await query('delete from messages where id = $1 returning id, thread_id, images, kind, meta', [req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    // product photos inside order messages are shared with the catalog: never delete those files
    if (rows[0].kind !== 'order' && !(rows[0].meta && rows[0].meta.shared)) await removeByUrls(rows[0].images);
    emitMessage('message:deleted', { id: rows[0].id, thread_id: rows[0].thread_id });
    res.json({ ok: true });
  })
);

router.post(
  '/:id/remove-image',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = z.object({ url: z.string().url().max(600) }).parse(req.body);
    const { rows } = await query('select * from messages where id = $1', [req.params.id]);
    const m = rows[0];
    if (!m || !m.images.includes(d.url)) throw new HttpError(404, 'not_found');
    const images = m.images.filter((u) => u !== d.url);
    if (m.kind !== 'order' && !(m.meta && m.meta.shared)) await removeByUrls([d.url]);
    if (!images.length && !m.body) {
      await query('delete from messages where id = $1', [m.id]);
      emitMessage('message:deleted', { id: m.id, thread_id: m.thread_id });
      return res.json({ deleted: true });
    }
    await query('update messages set images = $1 where id = $2', [images, m.id]);
    const full = await query(`${SELECT} where m.id = $1`, [m.id]);
    emitMessage('message:updated', full.rows[0]);
    res.json({ ok: true });
  })
);

module.exports = router;
