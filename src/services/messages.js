const { emit } = require('../realtime');

const SELECT = `select m.*, u.name as sender_name, u.role as sender_role
                from messages m left join users u on u.id = m.sender_id`;

// fromOwner = true when the owner wrote it (then the owner has "read" it, the customer has not)
async function createMessage(client, { threadId, senderId, body = null, images = [], kind = 'text', meta = null, fromOwner = false }) {
  const { rows } = await client.query(
    `insert into messages (thread_id, sender_id, body, images, kind, meta, read_by_owner, read_by_user)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [threadId, senderId, body, images, kind, meta ? JSON.stringify(meta) : null, fromOwner, !fromOwner]
  );
  const full = await client.query(`${SELECT} where m.id = $1`, [rows[0].id]);
  return full.rows[0];
}

function emitMessage(event, msg) {
  emit('u:' + msg.thread_id, event, msg);
  emit('owners', event, msg);
}

module.exports = { SELECT, createMessage, emitMessage };
