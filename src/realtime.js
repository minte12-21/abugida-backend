const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const config = require('./config');
const { query } = require('./db');

let io = null;

function init(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: config.frontendUrls, credentials: true },
    maxHttpBufferSize: 1e5,
  });

  // Auth is optional: anonymous visitors still get public catalog updates.
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      if (token) {
        const payload = jwt.verify(token, config.jwtSecret);
        const { rows } = await query('select id, role from users where id = $1', [payload.sub]);
        if (rows[0]) socket.data.user = rows[0];
      }
    } catch (_) {
      /* invalid token -> treated as anonymous */
    }
    next();
  });

  io.on('connection', (socket) => {
    socket.join('public');
    const u = socket.data.user;
    if (u) {
      socket.join('u:' + u.id);
      if (u.role === 'owner') socket.join('owners');
      if (u.role === 'admin') socket.join('admins');
    }
  });
  return io;
}

const emit = (room, event, payload = {}) => io && io.to(room).emit(event, payload);
const broadcast = (event, payload = {}) => io && io.emit(event, payload);

module.exports = { init, emit, broadcast };
