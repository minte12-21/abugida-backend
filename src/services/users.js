const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { HttpError } = require('../utils');

async function createUser({ name, phone, pin, telegram = null, description = null, role = 'user' }, client = pool) {
  const hash = await bcrypt.hash(pin, 10);
  try {
    const { rows } = await client.query(
      `insert into users (name, phone, pin_hash, telegram, description, role)
       values ($1,$2,$3,$4,$5,$6)
       returning id, name, phone, role, telegram, description, avatar_url, created_at`,
      [name, phone, hash, telegram, description, role]
    );
    return rows[0];
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'phone_taken');
    throw e;
  }
}

async function notify(client, userId, title, body = null, link = null) {
  const { rows } = await client.query(
    'insert into notifications (user_id, title, body, link) values ($1,$2,$3,$4) returning *',
    [userId, title, body, link]
  );
  return rows[0];
}

module.exports = { createUser, notify };
