const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const hpp = require('hpp');
const rateLimit = require('express-rate-limit');
const { ZodError } = require('zod');
const config = require('./config');
const realtime = require('./realtime');
const { HttpError } = require('./utils');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || config.frontendUrls.includes(origin)),
    credentials: true,
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(hpp());
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store'); // responses depend on who is asking
  next();
});
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 400, standardHeaders: true, legacyHeaders: false, message: { error: 'too_many_requests' } }));

app.get('/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/banks', require('./routes/banks'));
app.use('/api/types', require('./routes/types'));
app.use('/api/products', require('./routes/products'));
app.use('/api/favorites', require('./routes/favorites'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/users', require('./routes/users'));
app.use('/api/stock', require('./routes/stock'));
app.use('/api/sales', require('./routes/sales'));
app.use('/api/finance', require('./routes/finance'));

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof ZodError) {
    const issue = err.issues[0] || {};
    const msg = typeof issue.message === 'string' && /^[a-z_]+$/.test(issue.message) ? issue.message : 'validation';
    return res.status(400).json({ error: msg, field: (issue.path || []).join('.') });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, ...(!config.isProd && err.detail ? { detail: String(err.detail).slice(0, 300) } : {}) });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'file_too_large' });
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'too_many_files' });
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'bad_request' });
  if (err.code === '23505') {
    const c = err.constraint || '';
    const code = c.includes('code') ? 'code_taken' : c.includes('phone') ? 'phone_taken' : c.includes('types') ? 'type_exists' : 'duplicate';
    return res.status(409).json({ error: code });
  }
  if (err.code === '23503') return res.status(400).json({ error: 'invalid_reference' });
  if (err.code === '23514' || err.code === '22P02') return res.status(400).json({ error: 'validation' });
  console.error(err); // details stay in the server log, never in the response
  res.status(500).json({ error: 'server_error' });
});

const server = http.createServer(app);
realtime.init(server);
require('./storage').ensureBucket();
server.listen(config.port, () => console.log(`ABUGIDA API + realtime listening on :${config.port}`));
