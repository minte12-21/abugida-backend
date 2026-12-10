// Creates (or promotes) the owner account from OWNER_* env values.   npm run seed:owner
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { normalizePhone } = require('../utils');

(async () => {
  const phone = normalizePhone(process.env.OWNER_PHONE);
  const pin = process.env.OWNER_PIN || '';
  if (!phone) throw new Error('OWNER_PHONE is not a valid Ethiopian mobile number (e.g. 0911223344)');
  if (!/^\d{4,6}$/.test(pin)) throw new Error('OWNER_PIN must be 4-6 digits');
  const hash = await bcrypt.hash(pin, 10);
  await pool.query(
    `insert into users (name, phone, pin_hash, role) values ($1,$2,$3,'owner')
     on conflict (phone) do update set role = 'owner', pin_hash = excluded.pin_hash`,
    [process.env.OWNER_NAME || 'Owner', phone, hash]
  );
  console.log(`Owner ready. Log in with phone ${phone} and your PIN.`);
  await pool.end();
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
