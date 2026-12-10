// Runs supabase/schema.sql against DATABASE_URL.   npm run db:init
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../../supabase/schema.sql'), 'utf8');
  await pool.query(sql);
  console.log('Schema applied.');
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
