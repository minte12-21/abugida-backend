// Demo types + products with random placeholder images (picsum.photos).   npm run seed:demo
// Delete them later from the Owner board and upload real photos.
const { pool } = require('../db');

const types = [
  ['ሹራብ', 'Sweater'],
  ['ሱሪ', 'Trouser'],
  ['ቀሚስ', 'Dress'],
  ['ጫማ', 'Shoes'],
  ['ኮፍያ', 'Hat'], // intentionally empty: shows the "coming soon" state
];

const amDesc = {
  'SW-001': 'ለንቁ ልጆች ለስላሳና ሞቅ ያለ ሁዲ።',
  'DR-001': 'ለትንሿ ልዕልትዎ የሚያምር ቀሚስ።',
  'SH-001': 'ለንቁ ልጆች ምቹ ጫማ።',
  'TR-001': 'ለወንዶችና ለሴቶች ዘመናዊ ሱሪ።',
  'TR-002': 'ጠንካራ የጂንስ ሱሪ።',
  'SW-002': 'ሞቅ ያለ የተሰፋ ሹራብ።',
  'DR-002': 'ለበዓል የሚሆን በአበባ ዲዛይን የተሠራ ቀሚስ።',
  'SH-002': 'ለሩጫና ለጨዋታ ቀላል ጫማ።',
};

const products = [
  ['የልጆች ሁዲ', 'Kids Hoodie', 'Soft and warm hoodie for active kids.', 'Sweater', 'boys', 'SW-001', 450, 750, 12],
  ['የሴቶች ቀሚስ', 'Girls Dress', 'Beautiful dress for our little princess.', 'Dress', 'girls', 'DR-001', 500, 850, 8],
  ['የልጆች ጫማ', 'Kids Shoes', 'Comfortable shoes for active kids.', 'Shoes', 'both', 'SH-001', 600, 950, 15],
  ['የልጆች ሱሪ', 'Kids Trouser', 'Stylish trousers for boys and girls.', 'Trouser', 'both', 'TR-001', 350, 600, 20],
  ['የወንዶች ጂንስ', 'Boys Jeans', 'Durable denim jeans.', 'Trouser', 'boys', 'TR-002', 400, 700, 10],
  ['የሴቶች ሹራብ', 'Girls Sweater', 'Cozy knitted sweater.', 'Sweater', 'girls', 'SW-002', 420, 720, 9],
  ['የበዓል ቀሚስ', 'Holiday Dress', 'Floral holiday dress with a bow.', 'Dress', 'girls', 'DR-002', 700, 1200, 5],
  ['የስፖርት ጫማ', 'Sport Sneakers', 'Light sneakers for running and play.', 'Shoes', 'boys', 'SH-002', 650, 1050, 11],
];

(async () => {
  const typeIds = {};
  for (const [am, en] of types) {
    const { rows } = await pool.query(
      `insert into types (name_am, name_en) values ($1,$2)
       on conflict ((lower(name_en))) do update set name_am = excluded.name_am returning id`,
      [am, en]
    );
    typeIds[en] = rows[0].id;
    await new Promise((r) => setTimeout(r, 15)); // keep distinct created_at ordering
  }
  let i = 0;
  for (const [name, name_en, description, type, gender, code, buy, sell, stock] of products) {
    i++;
    const images = [1, 2, 3].map((n) => `https://picsum.photos/seed/abugida-${code}-${n}/700/700`);
    const { rows } = await pool.query(
      `insert into products (name, name_en, description, description_en, type_id, gender, code, buy_price, sell_price, stock, images)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (code) do nothing returning id`,
      [name, name_en, amDesc[code] || description, description, typeIds[type], gender, code, buy, sell, stock, images]
    );
    if (rows[0])
      await pool.query("insert into stock_log (product_id, delta, unit_cost, reason) values ($1,$2,$3,'created')", [rows[0].id, stock, buy]);
    await new Promise((r) => setTimeout(r, 15));
  }
  console.log('Demo data added.');
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
