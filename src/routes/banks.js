const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../db');
const { ah, HttpError, isUuid } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const schema = z.object({
  bank_name: z.string().trim().min(1).max(100),
  account_number: z.string().trim().min(1).max(60),
  account_holder: z.string().trim().min(1).max(120),
});

// public: shown at the top of the customer's cart
router.get(
  '/',
  ah(async (req, res) => {
    const { rows } = await query('select id, bank_name, account_number, account_holder from bank_accounts order by created_at asc');
    res.json(rows);
  })
);

router.post(
  '/',
  ...requireRole('owner'),
  ah(async (req, res) => {
    const d = schema.parse(req.body);
    const { rows } = await query(
      'insert into bank_accounts (bank_name, account_number, account_holder) values ($1,$2,$3) returning id, bank_name, account_number, account_holder',
      [d.bank_name, d.account_number, d.account_holder]
    );
    broadcast('banks:changed');
    res.status(201).json(rows[0]);
  })
);

router.patch(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    const d = schema.parse(req.body);
    const { rows } = await query(
      'update bank_accounts set bank_name = $1, account_number = $2, account_holder = $3 where id = $4 returning id, bank_name, account_number, account_holder',
      [d.bank_name, d.account_number, d.account_holder, req.params.id]
    );
    if (!rows[0]) throw new HttpError(404, 'not_found');
    broadcast('banks:changed');
    res.json(rows[0]);
  })
);

router.delete(
  '/:id',
  ...requireRole('owner'),
  ah(async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
    await query('delete from bank_accounts where id = $1', [req.params.id]);
    broadcast('banks:changed');
    res.json({ ok: true });
  })
);

module.exports = router;
