require('dotenv').config();

const need = (k) => {
  if (!process.env[k]) throw new Error(`Missing environment variable ${k} (see .env.example)`);
  return process.env[k];
};

const isProd = process.env.NODE_ENV === 'production';
const jwtSecret = need('JWT_SECRET');
if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

module.exports = {
  isProd,
  port: Number(process.env.PORT) || 4000,
  databaseUrl: need('DATABASE_URL'),
  pgSsl: process.env.PGSSL !== 'disable',
  supabaseUrl: need('SUPABASE_URL').replace(/\/$/, ''),
  supabaseKey: need('SUPABASE_SERVICE_ROLE_KEY'),
  bucket: process.env.SUPABASE_BUCKET || 'abugida',
  jwtSecret,
  frontendUrls: (process.env.FRONTEND_URL || 'http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean),
};
