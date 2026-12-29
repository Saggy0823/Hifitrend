import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt, createHash, createHmac, timingSafeEqual, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { mailConfigured, sendMail } from './mailer.mjs';

const scrypt = promisify(scryptCb);
const here = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(here, '..');
const envPath = path.join(here, '.env');
if (fs.existsSync(envPath)) {
  for (const row of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = row.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';
const baseUrl = process.env.BASE_URL || `http://localhost:${port}`;
const production = process.env.NODE_ENV === 'production';
if (production && (!process.env.DEMO_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD === 'HiFiDemo!2026')) throw new Error('Set a unique DEMO_ADMIN_PASSWORD before starting production mode.');
const db = new DatabaseSync(path.join(here, 'store.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE COLLATE NOCASE, phone TEXT UNIQUE, phone_verified INTEGER NOT NULL DEFAULT 0, password_hash TEXT, role TEXT NOT NULL DEFAULT 'customer', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS otp_codes (phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, image_url TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, category_id TEXT REFERENCES categories(id), description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL, compare_at INTEGER, color TEXT NOT NULL DEFAULT '', visual TEXT NOT NULL DEFAULT 'rose', sizes TEXT NOT NULL DEFAULT 'EU 36 / UK 2,EU 37 / UK 3,EU 38 / UK 4,EU 39 / UK 5,EU 40 / UK 6,EU 41 / UK 7,EU 42 / UK 8,EU 43 / UK 9,EU 44 / UK 10,EU 46 / UK 11', stock INTEGER NOT NULL DEFAULT 0, featured INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS addresses (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL DEFAULT 'Home', full_name TEXT NOT NULL, phone TEXT NOT NULL, line1 TEXT NOT NULL, line2 TEXT NOT NULL DEFAULT '', city TEXT NOT NULL, region TEXT NOT NULL, postal TEXT NOT NULL, country TEXT NOT NULL DEFAULT 'US', is_default INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'processing', payment_method TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'pending', subtotal INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0, shipping INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL, offer_code TEXT, address_json TEXT NOT NULL, stripe_session_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS order_items (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, product_id TEXT NOT NULL, product_name TEXT NOT NULL, size TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS banners (id TEXT PRIMARY KEY, eyebrow TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', cta_text TEXT NOT NULL DEFAULT 'Shop now', cta_href TEXT NOT NULL DEFAULT '#shop', visual TEXT NOT NULL DEFAULT 'rose', active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, value INTEGER NOT NULL, min_order INTEGER NOT NULL DEFAULT 0, starts_at INTEGER NOT NULL DEFAULT 0, ends_at INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, is_public INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS newsletter_subscribers (email TEXT PRIMARY KEY COLLATE NOCASE, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS orders_user_created ON orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
`);

const existingProductColumns=db.prepare('PRAGMA table_info(products)').all().map(column=>column.name);if(!existingProductColumns.includes('image_url'))db.exec("ALTER TABLE products ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");if(!existingProductColumns.includes('image_urls'))db.exec("ALTER TABLE products ADD COLUMN image_urls TEXT NOT NULL DEFAULT '[]'");if(!existingProductColumns.includes('video_urls'))db.exec("ALTER TABLE products ADD COLUMN video_urls TEXT NOT NULL DEFAULT '[]'");
const existingOfferColumns=db.prepare('PRAGMA table_info(offers)').all().map(column=>column.name);if(!existingOfferColumns.includes('is_public'))db.exec('ALTER TABLE offers ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1');
const existingUserColumns=db.prepare('PRAGMA table_info(users)').all().map(column=>column.name);if(!existingUserColumns.includes('phone_verified'))db.exec('ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0');
const existingCategoryColumns=db.prepare('PRAGMA table_info(categories)').all().map(column=>column.name);if(!existingCategoryColumns.includes('image_url'))db.exec("ALTER TABLE categories ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");

const now = () => Date.now();
const cents = value => Math.max(0, Math.round(Number(value || 0) * 100));
const dollars = value => Number(value || 0) / 100;
const sha = value => createHash('sha256').update(String(value)).digest('hex');
const safeEqual = (a, b) => { const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b)); return aa.length === bb.length && timingSafeEqual(aa, bb); };
const id = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const slugify = text => String(text || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);

function seed() {
  if (!get('SELECT id FROM categories LIMIT 1')) {
    const rows = [
      ['cat_sneakers', 'Shoes', 'shoes', 'Everyday pairs and standout sneaker styles.', 1],
      ['cat_apparel', 'Sunglasses', 'sunglasses', 'Statement shades for every day.', 2],
      ['cat_accessories', 'Watches', 'watches', 'Distinctive timepieces and accessories.', 4],
      ['cat_frames', 'Frames', 'frames', 'Eyewear frames and optical styles.', 3]
    ];
    for (const [a,b,c,d,e] of rows) run('INSERT INTO categories(id,name,slug,description,sort_order) VALUES(?,?,?,?,?)', a,b,c,d,e);
  }
  if (!get('SELECT id FROM products LIMIT 1')) {
    const products = [
      ['p_rose_01','jordan-travis-scott-shy-pink','Jordan 1 x Travis Scott Shy Pink','cat_sneakers','Pink and ivory low-top sneaker. Demo listing based on the visible HiFi Trend catalog.',399900,799900,'Pink / Ivory','sneaker',16,1],
      ['p_chalkline','jordan-travis-scott-tropical-pink','Jordan 1 x Travis Scott Tropical Pink','cat_sneakers','Pink colorway low-top sneaker from the store’s visible trending selection.',399900,799900,'Tropical Pink','sneaker',12,1],
      ['p_afterglow','jordan-1-low-shy-pink-166','Jordan 1 Low Travis Scott Shy Pink With Box & Extra Laces 166','cat_sneakers','Low-top sneaker listing with box and extra laces, modeled from the visible store listing.',349800,599800,'Shy Pink','sneaker',10,1],
      ['p_nightshift','miu-miu-4149-black-peach','Miu Miu 4149 Black Peach','cat_apparel','Black frame eyewear with a peach detail. Demo visual; product authenticity not verified.',99900,669800,'Black / Peach','frames',20,1],
      ['p_care-kit','maybach-gold-black-7340','Maybach Gold Black 7340','cat_apparel','Gold and black statement eyewear from the visible catalog.',99900,559800,'Gold / Black','frames',15,0],
      ['p_y360','ysl-1860-blue-shaded','YSL 1860 Blue Shaded','cat_frames','Blue shaded frame style from the current visible catalog.',100000,319900,'Blue Shaded','frames',14,1],
      ['p_ap_gold','audemars-piguet-gold-black','Audemars Piguet Gold Black','cat_accessories','Gold and black watch style listed by HiFi Trend.',199900,850000,'Gold / Black','watch',8,1],
      ['p_ap_silver','audemars-piguet-silver-green','Audemars Piguet Silver Green','cat_accessories','Silver and green watch style listed by HiFi Trend.',199900,850000,'Silver / Green','watch',8,0],
      ['p_rayban','rey-ban-brown-chocolate-4925','Rey Ban Brown Chocolate 4925','cat_apparel','Brown lens eyewear style from the visible catalog.',99900,559800,'Brown / Chocolate','frames',18,0],
      ['p_oncloud','on-cloud-5-black-waterproof','On Cloud 5 Black Waterproof','cat_sneakers','Black waterproof sneaker listing from the visible catalog.',380000,2610000,'Black','sneaker',9,1]
    ];
    for (const p of products) run('INSERT INTO products(id,slug,name,category_id,description,price,compare_at,color,visual,stock,featured,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', ...p, now());
  }
  if (!get('SELECT id FROM banners LIMIT 1')) run('INSERT INTO banners(id,eyebrow,title,body,cta_text,cta_href,visual,active,sort_order) VALUES(?,?,?,?,?,?,?,?,?)', 'banner_main','HIFI TREND 17 / NEW DROPS','Fresh finds.\nBig energy.','Explore trending sneakers, sunglasses, frames and watches at HiFi Trend 17.','Shop new arrivals','#shop','blue',1,1);
  for (const [key,value] of [['store_name','HIFI TREND 17'],['announcement','Shoes · sunglasses · frames · watches'],['shipping_threshold','0'],['shipping_flat','0'],['currency','INR'],['support_phone','8490919498'],['support_email','eyezone1272@gmail.com'],['support_hours','11:00 - 8:00, Monday - Saturday'],['catalog_notice','Sample demo catalog. Confirm product authenticity, inventory, offers and delivery terms with the store.']]) run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)',key,value);
  const shoeSizes='EU 36 / UK 2,EU 37 / UK 3,EU 38 / UK 4,EU 39 / UK 5,EU 40 / UK 6,EU 41 / UK 7,EU 42 / UK 7.5,EU 43 / UK 8.5,EU 44 / UK 9,EU 45 / UK 10,EU 46 / UK 11';
  run("UPDATE products SET sizes=? WHERE category_id='cat_sneakers'",shoeSizes);
  run("UPDATE products SET sizes='One size' WHERE category_id IN ('cat_apparel','cat_frames','cat_accessories')");
}
async function migrateExistingFormeDemo() {
  const brand=get("SELECT value FROM settings WHERE key='store_name'");
  if(!brand||brand.value!=='FORME'||get("SELECT value FROM settings WHERE key='hifitrend_migrated'"))return;
  db.exec('BEGIN IMMEDIATE');try{
    run("UPDATE categories SET name='Shoes',slug='shoes',description='Everyday pairs and standout sneaker styles.',sort_order=1 WHERE id='cat_sneakers'");
    run("UPDATE categories SET name='Sunglasses',slug='sunglasses',description='Statement shades for every day.',sort_order=2 WHERE id='cat_apparel'");
    run("UPDATE categories SET name='Watches',slug='watches',description='Distinctive timepieces and accessories.',sort_order=4 WHERE id='cat_accessories'");
    run("INSERT OR IGNORE INTO categories(id,name,slug,description,sort_order) VALUES('cat_frames','Frames','frames','Eyewear frames and optical styles.',3)");
    const rows=[
      ['p_rose_01','jordan-travis-scott-shy-pink','Jordan 1 x Travis Scott Shy Pink','cat_sneakers','Pink and ivory low-top sneaker. Demo listing based on the visible HiFi Trend catalog.',399900,799900,'Pink / Ivory','sneaker',16,1],
      ['p_chalkline','jordan-travis-scott-tropical-pink','Jordan 1 x Travis Scott Tropical Pink','cat_sneakers','Pink colorway low-top sneaker from the store’s visible trending selection.',399900,799900,'Tropical Pink','sneaker',12,1],
      ['p_afterglow','jordan-1-low-shy-pink-166','Jordan 1 Low Travis Scott Shy Pink With Box & Extra Laces 166','cat_sneakers','Low-top sneaker listing with box and extra laces, modeled from the visible store listing.',349800,599800,'Shy Pink','sneaker',10,1],
      ['p_nightshift','miu-miu-4149-black-peach','Miu Miu 4149 Black Peach','cat_apparel','Black frame eyewear with a peach detail. Demo visual; product authenticity not verified.',99900,669800,'Black / Peach','frames',20,1],
      ['p_care-kit','maybach-gold-black-7340','Maybach Gold Black 7340','cat_apparel','Gold and black statement eyewear from the visible catalog.',99900,559800,'Gold / Black','frames',15,0]
    ];
    for(const p of rows)run('UPDATE products SET slug=?,name=?,category_id=?,description=?,price=?,compare_at=?,color=?,visual=?,stock=?,featured=? WHERE id=?',p[1],p[2],p[3],p[4],p[5],p[6],p[7],p[8],p[9],p[10],p[0]);
    const added=[
      ['p_y360','ysl-1860-blue-shaded','YSL 1860 Blue Shaded','cat_frames','Blue shaded frame style from the visible catalog.',100000,319900,'Blue Shaded','frames',14,1],
      ['p_ap_gold','audemars-piguet-gold-black','Audemars Piguet Gold Black','cat_accessories','Gold and black watch style listed by HiFi Trend.',199900,850000,'Gold / Black','watch',8,1],
      ['p_ap_silver','audemars-piguet-silver-green','Audemars Piguet Silver Green','cat_accessories','Silver and green watch style listed by HiFi Trend.',199900,850000,'Silver / Green','watch',8,0],
      ['p_rayban','rey-ban-brown-chocolate-4925','Rey Ban Brown Chocolate 4925','cat_apparel','Brown lens eyewear style from the visible catalog.',99900,559800,'Brown / Chocolate','frames',18,0],
      ['p_oncloud','on-cloud-5-black-waterproof','On Cloud 5 Black Waterproof','cat_sneakers','Black waterproof sneaker listing from the visible catalog.',380000,2610000,'Black','sneaker',9,1]
    ];
    for(const p of added)run('INSERT OR IGNORE INTO products(id,slug,name,category_id,description,price,compare_at,color,visual,stock,featured,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',...p,now());
    run("UPDATE banners SET eyebrow='HIFI TREND 17 / NEW DROPS',title='Fresh finds.\\nBig energy.',body='Explore trending sneakers, sunglasses, frames and watches at HiFi Trend 17.',cta_text='Shop new arrivals',cta_href='#shop',visual='blue' WHERE id='banner_main'");
    run("UPDATE offers SET code='HIFI10-DEMO',active=0 WHERE id='offer_welcome'");
    const shoeSizes='EU 36 / UK 2,EU 37 / UK 3,EU 38 / UK 4,EU 39 / UK 5,EU 40 / UK 6,EU 41 / UK 7,EU 42 / UK 7.5,EU 43 / UK 8.5,EU 44 / UK 9,EU 45 / UK 10,EU 46 / UK 11';
    run("UPDATE products SET sizes=? WHERE category_id='cat_sneakers'",shoeSizes);
    run("UPDATE products SET sizes='One size' WHERE category_id IN ('cat_apparel','cat_frames','cat_accessories')");
    run("UPDATE products SET active=0 WHERE id NOT IN ('p_rose_01','p_chalkline','p_afterglow','p_nightshift','p_care-kit','p_y360','p_ap_gold','p_ap_silver','p_rayban','p_oncloud')");
    for(const [key,value]of[['store_name','HIFI TREND 17'],['announcement','Shoes · sunglasses · frames · watches'],['shipping_threshold','0'],['shipping_flat','0'],['currency','INR'],['support_phone','8490919498'],['support_email','eyezone1272@gmail.com'],['support_hours','11:00 - 8:00, Monday - Saturday'],['catalog_notice','Sample demo catalog. Confirm product authenticity, inventory, offers and delivery terms with the store.'],['hifitrend_migrated','1']])run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,value);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}
}
await (async () => {
  const email = (process.env.DEMO_ADMIN_EMAIL || 'admin@hifitrend17.demo').toLowerCase();
  const password = process.env.DEMO_ADMIN_PASSWORD || 'HiFiDemo!2026';
  const oldDefault=get('SELECT id FROM users WHERE email=?','admin@forme.demo');
  if(oldDefault&&!get('SELECT id FROM users WHERE email=?',email)){const salt=randomBytes(16).toString('hex'),key=await scrypt(password,salt,64);run('UPDATE users SET name=?,email=?,password_hash=? WHERE id=?','HiFi Trend Admin',email,`${salt}:${key.toString('hex')}`,oldDefault.id)}
  const found = get('SELECT id FROM users WHERE email=?', email);
  if (!found && !get("SELECT id FROM users WHERE role='admin'")) {
    const salt = randomBytes(16).toString('hex');
    const key = await scrypt(password, salt, 64);
    run('INSERT INTO users(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)', id('usr'), 'HiFi Trend Admin', email, `${salt}:${key.toString('hex')}`, 'admin', now());
  }
})();
seed();
await migrateExistingFormeDemo();
if(production){for(const a of all("SELECT id,password_hash FROM users WHERE role='admin'")){const [salt,hash]=String(a.password_hash).split(':');if(hash&&safeEqual((await scrypt('HiFiDemo!2026',salt,64)).toString('hex'),hash)){const fresh=randomBytes(16).toString('hex');run('UPDATE users SET password_hash=? WHERE id=?',`${fresh}:${(await scrypt(process.env.DEMO_ADMIN_PASSWORD,fresh,64)).toString('hex')}`,a.id);run('DELETE FROM sessions WHERE user_id=?',a.id)}}}
const extendedCategories=[
  ['cat_sandals','Sandals & Slides','sandals','Sandals, slides, and clogs.',5],['cat_tops','T-Shirts & Polos','t-shirts-polos','Everyday tees and polos.',6],['cat_shirts','Shirts & Tops','shirts-tops','Easy layers and shirts.',7],['cat_trousers','Jeans & Trousers','jeans-trousers','Denim and tailored bottoms.',8],['cat_shorts','Shorts','shorts','Warm-weather essentials.',9],['cat_joggers','Joggers','joggers','Relaxed joggers and track pants.',10],['cat_jackets','Jackets','jackets','Light layers and outerwear.',11],['cat_sets','Tracksuits & Sets','tracksuits-sets','Coordinated sets.',12],['cat_ethnic','Ethnic Wear','ethnic-wear','Occasion-ready Indian wear.',13],['cat_nightwear','Nightwear','nightwear','Comfort layers for home.',14],['cat_bags','Bags','bags','Bags for work and weekends.',15],['cat_wallets','Wallets','wallets','Everyday wallets.',16],['cat_belts','Belts','belts','Finishing details.',17],['cat_perfumes','Perfumes','perfumes','Fragrance picks.',18],['cat_kids','Kids','kids','Everyday picks for kids.',19],['cat_ladies','Ladies','ladies','Styles selected for her.',20],['cat_combos','Combos','combos','Curated multi-piece sets.',21]
];
for(const c of extendedCategories)run('INSERT OR IGNORE INTO categories(id,name,slug,description,sort_order) VALUES(?,?,?,?,?)',...c);
const demoSizes={shoe:'EU 36 / UK 2,EU 37 / UK 3,EU 38 / UK 4,EU 39 / UK 5,EU 40 / UK 6,EU 41 / UK 7,EU 42 / UK 7.5,EU 43 / UK 8.5,EU 44 / UK 10,EU 46 / UK 11',wear:'S,M,L,XL,XXL',one:'One size'};
const extendedProducts=[
  ['sample_metro_runner','Metro Runner Knit','cat_sneakers',1899,2899,'Stone / Ecru','sneaker','shoe'],['sample_court_low','Court Low Canvas','cat_sneakers',1499,2199,'Chalk / Olive','sneaker','shoe'],['sample_trail_form','Trail Form Runner','cat_sneakers',2499,3499,'Charcoal / Sand','sneaker','shoe'],['sample_classic_derby','Classic Form Derby','cat_sneakers',2299,3299,'Black','sneaker','shoe'],
  ['sample_cloud_slide','Cloud Slide Sandal','cat_sandals',799,1199,'Bone','sneaker','one'],['sample_ridge_clog','Ridge Clog','cat_sandals',1199,1699,'Moss','sneaker','shoe'],['sample_weekend_slide','Weekend Slide','cat_sandals',699,999,'Black','sneaker','shoe'],
  ['sample_core_tee','Core Cotton Tee','cat_tops',699,999,'White','apparel','wear'],['sample_boxy_tee','Boxy Heavyweight Tee','cat_tops',899,1299,'Washed Black','apparel','wear'],['sample_pique_polo','Pique Polo','cat_tops',1199,1699,'Navy','apparel','wear'],['sample_ribbed_top','Ribbed Everyday Top','cat_tops',999,1499,'Stone','apparel','wear'],
  ['sample_oxford_shirt','Oxford Everyday Shirt','cat_shirts',1599,2299,'Sky','apparel','wear'],['sample_camp_shirt','Relaxed Camp Shirt','cat_shirts',1399,1999,'Sage','apparel','wear'],['sample_linen_top','Linen Blend Shirt','cat_shirts',1799,2499,'Natural','apparel','wear'],
  ['sample_straight_denim','Straight Fit Denim','cat_trousers',1999,2799,'Mid Blue','apparel','wear'],['sample_tapered_trouser','Tapered Easy Trouser','cat_trousers',1799,2499,'Charcoal','apparel','wear'],['sample_wide_denim','Relaxed Wide Denim','cat_trousers',2199,3099,'Deep Indigo','apparel','wear'],
  ['sample_utility_short','Utility Short','cat_shorts',999,1499,'Olive','apparel','wear'],['sample_easy_short','Easy Cotton Short','cat_shorts',899,1299,'Sand','apparel','wear'],
  ['sample_track_jogger','Everyday Track Jogger','cat_joggers',1299,1899,'Black','apparel','wear'],['sample_fleece_jogger','Fleece Lounge Jogger','cat_joggers',1499,2099,'Heather Grey','apparel','wear'],
  ['sample_light_jacket','Lightweight Field Jacket','cat_jackets',2899,3999,'Olive','apparel','wear'],['sample_zip_layer','Zip Through Layer','cat_jackets',2399,3399,'Ink','apparel','wear'],
  ['sample_track_set','Track Form Set','cat_sets',3299,4499,'Black / Chalk','apparel','wear'],['sample_cord_set','Soft Cord Co-ord Set','cat_sets',2799,3799,'Clay','apparel','wear'],
  ['sample_kurta_set','Textured Kurta Set','cat_ethnic',2499,3499,'Ivory','apparel','wear'],['sample_cotton_kurta','Everyday Cotton Kurta','cat_ethnic',1599,2299,'Indigo','apparel','wear'],
  ['sample_sleep_set','Soft Cotton Sleep Set','cat_nightwear',1399,1999,'Blue Stripe','apparel','wear'],['sample_lounge_robe','Light Lounge Robe','cat_nightwear',1799,2499,'Sand','apparel','wear'],
  ['sample_weekender_bag','Canvas Weekender Bag','cat_bags',2299,3199,'Olive','bag','one'],['sample_crossbody_bag','Compact Crossbody Bag','cat_bags',1499,2199,'Black','bag','one'],
  ['sample_fold_wallet','Fold Wallet','cat_wallets',799,1199,'Brown','accessory','one'],['sample_card_wallet','Slim Card Wallet','cat_wallets',599,899,'Black','accessory','one'],
  ['sample_leather_belt','Everyday Belt','cat_belts',899,1299,'Brown','accessory','one'],
  ['sample_cedar_scent','Cedar Day Eau de Parfum','cat_perfumes',1899,2599,'50 ml','perfume','one'],['sample_citrus_scent','Citrus After Hours Eau de Parfum','cat_perfumes',1699,2399,'50 ml','perfume','one'],
  ['sample_kids_runner','Kids Everyday Runner','cat_kids',1299,1899,'Grey / Blue','sneaker','shoe'],['sample_ladies_tote','Soft Structure Mini Tote','cat_ladies',1999,2799,'Chocolate','bag','one'],
  ['sample_weekend_combo','Weekend Essentials Combo','cat_combos',2199,2999,'Assorted','accessory','one'],['sample_tee_combo','Two Tee Set','cat_combos',1199,1699,'White / Black','apparel','wear']
];
if(!get("SELECT value FROM settings WHERE key='single_product_mode'"))for(const [pid,name,category,price,mrp,color,visual,sizeKind]of extendedProducts){const slug=pid.replace(/^sample_/,''),sizes=sizeKind==='shoe'?demoSizes.shoe:sizeKind==='wear'?demoSizes.wear:demoSizes.one;run('INSERT OR IGNORE INTO products(id,slug,name,category_id,description,price,compare_at,color,visual,sizes,stock,featured,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',pid,slug,name,category,`Demo sample listing for the Hifitrend website concept. Replace with owner-verified product details, photography, price, and stock before launch.`,price*100,mrp*100,color,visual,sizes,12,0,1,now());}
if(!get("SELECT value FROM settings WHERE key='hifitrend_catalog_v2'")){const allowed=new Set(['p_rose_01','p_chalkline','p_afterglow','p_nightshift','p_care-kit','p_y360','p_ap_gold','p_ap_silver','p_rayban','p_oncloud',...extendedProducts.map(product=>product[0])]);db.exec('BEGIN IMMEDIATE');try{for(const product of all('SELECT id FROM products WHERE active=1'))if(!allowed.has(product.id))run('UPDATE products SET active=0 WHERE id=?',product.id);run("INSERT INTO settings(key,value) VALUES('hifitrend_catalog_v2','1')");db.exec('COMMIT')}catch(error){db.exec('ROLLBACK');throw error}}

function json(res, status, value, headers = {}) {
  const data = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(data), ...headers });
  res.end(data);
}
function cached(req,res,value){const etag=`"${sha(JSON.stringify(value)).slice(0,24)}"`;if(req.headers['if-none-match']===etag){res.writeHead(304,{ETag:etag,'Cache-Control':'no-cache'});return res.end()}json(res,200,value,{ETag:etag,'Cache-Control':'no-cache'})}
function error(res, status, message, extra = {}) { json(res, status, { error: message, ...extra }); }
function cookieMap(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map(part => { const i = part.indexOf('='); return i < 0 ? ['', ''] : [part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())]; }).filter(([key]) => key)); }
function sessionCookie(token, age = 60 * 60 * 24 * 7) { return `sid=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${production ? '; Secure' : ''}`; }
async function body(req, limit = 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw Object.assign(new Error('Request is too large.'), { status: 413 }); chunks.push(chunk); }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error('Send valid JSON.'), { status: 400 }); }
}
function requireUser(req, res, role = 'customer') {
  const token = cookieMap(req).sid;
  if (!token) { error(res, 401, 'Sign in to continue.'); return null; }
  const user = get('SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', sha(token), now());
  if (!user) { error(res, 401, 'Your session has expired. Sign in again.'); return null; }
  if (role === 'admin' && user.role !== 'admin') { error(res, 403, 'Admin access is required.'); return null; }
  return user;
}
function isAdmin(req) { const token=cookieMap(req).sid; return !!token && !!get("SELECT 1 AS x FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.role='admin'", sha(token), now()); }
function createSession(userId, res) {
  const token = randomBytes(32).toString('base64url'); const t = now();
  run('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)', sha(token), userId, t + 7 * 86400000, t);
  return sessionCookie(token);
}
function cleanProduct(p) { return { id:p.id,slug:p.slug,name:p.name,categoryId:p.category_id,description:p.description,price:dollars(p.price),compareAt:p.compare_at ? dollars(p.compare_at) : null,color:p.color,visual:p.visual,imageUrl:p.image_url||'',imageUrls:JSON.parse(p.image_urls||'[]'),videoUrls:JSON.parse(p.video_urls||'[]'),sizes:p.sizes.split(',').map(s=>s.trim()),stock:p.stock,featured:!!p.featured,active:!!p.active }; }
function cleanOrder(o) { const advanceAmount=o.payment_method==='advance_cod'?Math.min(o.total,15000):0;return { id:o.id,status:o.status,paymentMethod:o.payment_method,paymentStatus:o.payment_status,advanceAmount:dollars(advanceAmount),balanceDue:dollars(o.payment_method==='advance_cod'?Math.max(0,o.total-advanceAmount):o.payment_method==='cod'?o.total:0),subtotal:dollars(o.subtotal),discount:dollars(o.discount),shipping:dollars(o.shipping),total:dollars(o.total),offerCode:o.offer_code,address:JSON.parse(o.address_json),createdAt:o.created_at,items:all('SELECT product_name AS name,size,quantity,unit_price AS unitPrice FROM order_items WHERE order_id=?',o.id).map(x=>({...x,unitPrice:dollars(x.unitPrice)})) }; }
function settings() { return Object.fromEntries(all("SELECT key,value FROM settings WHERE key<>'recovery_key_applied'").map(x=>[x.key,x.value])); }
function cleanAddress(a) { return { id:a.id,label:a.label,fullName:a.full_name,phone:a.phone,line1:a.line1,line2:a.line2,city:a.city,region:a.region,postal:a.postal,country:a.country,isDefault:!!a.is_default }; }
function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email); }
function requiredString(value, max = 120) { return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max; }
function validateAddress(a) {
  if (!a || !requiredString(a.fullName,100) || !requiredString(a.phone,30) || !requiredString(a.line1,160) || !requiredString(a.city,100) || !requiredString(a.region,100) || !requiredString(a.postal,24) || !requiredString(a.country,2)) return false;
  return true;
}
function offerFor(code) {
  if (!code) return null;
  return get('SELECT * FROM offers WHERE code=? COLLATE NOCASE AND active=1 AND is_public=1 AND (starts_at=0 OR starts_at<=?) AND (ends_at=0 OR ends_at>=?)', String(code).trim(),now(),now()) || null;
}
function applyDiscount(offer, subtotal) {
  if (!offer || subtotal < offer.min_order) return 0;
  return Math.min(subtotal, offer.kind === 'percent' ? Math.floor(subtotal * offer.value / 100) : offer.value);
}

db.exec('CREATE TABLE IF NOT EXISTS admin_key (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS password_resets (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)');
async function hashSecret(value){const salt=randomBytes(16).toString('hex');return `${salt}:${(await scrypt(value,salt,64)).toString('hex')}`}
async function matches(value,stored){const [salt,hash]=String(stored||'').split(':');return !!hash&&safeEqual((await scrypt(value,salt,64)).toString('hex'),hash)}
const validKey=k=>/^\S{24}$/.test(k)&&new Set(k).size>=10;
db.exec('CREATE TABLE IF NOT EXISTS reset_tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)');
// Owner's recovery key, stored only as a salted scrypt hash. Applied once, so a later key change is kept.
if(!get("SELECT 1 AS x FROM settings WHERE key='recovery_key_applied'")){
  run('INSERT OR REPLACE INTO admin_key(id,hash) VALUES(1,?)','62ec4fede8b42c16606a83461a7985d1:df1ebfd72118567e8ce37a759899ecc1abafd6e9c61d68d67685f8cd2f585b83eb159cc0813874a959e2aa1410d51f0941196960957a37535699fa709280c08e');
  run("INSERT INTO settings(key,value) VALUES('recovery_key_applied','1')");
}
const otpSends=new Map();
// A short-lived, single-use pass that proves the email code or recovery key was checked.
function issueResetToken(userId){const token=randomBytes(32).toString('base64url');run('DELETE FROM reset_tokens WHERE user_id=? OR expires_at<?',userId,now());run('INSERT INTO reset_tokens(token_hash,user_id,expires_at) VALUES(?,?,?)',sha(token),userId,now()+10*60000);return token}
async function accountApi(req,res,p){
  if(p==='/api/auth/forgot'){
    const d=await body(req),email=String(d.email||'').trim().toLowerCase();
    if(!validEmail(email)||email.length>200)return error(res,400,'Enter a valid email address.');
    if(production&&!mailConfigured())return error(res,503,'Password reset email is not set up yet. Contact the store.');
    const recent=(otpSends.get(email)||[]).filter(t=>t>now()-3600000);
    if(recent.length&&now()-recent.at(-1)<60000)return error(res,429,'Wait a minute before asking for another code.');
    if(recent.length>=5)return error(res,429,'Too many code requests. Try again in an hour.');
    otpSends.set(email,[...recent,now()]);
    const user=get("SELECT id,email FROM users WHERE email=? AND role='customer'",email);
    if(user){
      const code=String(randomInt(0,1000000)).padStart(6,'0');
      run('INSERT OR REPLACE INTO password_resets(user_id,hash,expires_at,attempts) VALUES(?,?,?,0)',user.id,await hashSecret(code),now()+10*60000);
      // Not awaited, so response time does not reveal whether the account exists.
      if(mailConfigured())sendMail({to:user.email,subject:'Your HiFi Trend password reset code',text:`Your password reset code is ${code}\n\nIt expires in 10 minutes. If you did not ask for it, ignore this email.`}).catch(e=>console.error('Reset email failed:',e.message));
      else console.log(`[demo, no SMTP set] Password reset code for ${user.email}: ${code}`);
    }
    return json(res,200,{message:'If an account uses that email, we sent it a 6-digit code.'});
  }
  if(p==='/api/auth/forgot/verify'){
    const d=await body(req),email=String(d.email||'').trim().toLowerCase(),code=String(d.code||'').trim();
    const fail=()=>error(res,401,'That code is not correct or has expired.');
    const user=get("SELECT id FROM users WHERE email=? AND role='customer'",email);if(!user)return fail();
    // Count the attempt before the slow hash check so parallel guesses cannot slip past the limit.
    if(!run('UPDATE password_resets SET attempts=attempts+1 WHERE user_id=? AND attempts<5 AND expires_at>?',user.id,now()).changes)return fail();
    const stored=get('SELECT hash FROM password_resets WHERE user_id=?',user.id)?.hash;
    if(!await matches(code,stored))return fail();
    if(!run('DELETE FROM password_resets WHERE user_id=? AND hash=?',user.id,stored).changes)return fail();
    return json(res,200,{token:issueResetToken(user.id)});
  }
  if(p==='/api/admin/forgot/verify'){
    const d=await body(req),stored=get('SELECT hash FROM admin_key WHERE id=1')?.hash;
    if(!stored)return error(res,409,'No recovery key is set. Run node set-recovery-key.mjs on the server.');
    if(!await matches(String(d.key||'').trim(),stored))return error(res,403,'The recovery key is not correct.');
    const user=get("SELECT id,email FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");
    return json(res,200,{token:issueResetToken(user.id),email:user.email});
  }
  if(p==='/api/auth/reset'){
    const d=await body(req),password=String(d.password||''),tokenHash=sha(String(d.token||''));
    if(password.length<8||password.length>200)return error(res,400,'Use a password with at least 8 characters.');
    const hashed=await hashSecret(password);
    const row=get('SELECT user_id FROM reset_tokens WHERE token_hash=? AND expires_at>?',tokenHash,now());
    if(!row)return error(res,401,'This reset session has expired. Start again.');
    run('DELETE FROM reset_tokens WHERE token_hash=?',tokenHash);
    run('UPDATE users SET password_hash=? WHERE id=?',hashed,row.user_id);run('DELETE FROM password_resets WHERE user_id=?',row.user_id);run('DELETE FROM sessions WHERE user_id=?',row.user_id);
    return json(res,200,{message:'Password changed. Sign in with your new password.'});
  }
  const admin=requireUser(req,res,'admin');if(!admin)return;const d=await body(req);
  const stored=get('SELECT hash FROM admin_key WHERE id=1')?.hash;
  if(!stored)return error(res,409,'Set the recovery key first: run node set-recovery-key.mjs on the server.');
  if(!await matches(String(d.key||''),stored))return error(res,403,'The recovery key is not correct.');
  const name=String(d.name||'').trim(),email=String(d.email||'').trim().toLowerCase(),phone=String(d.phone||'').replace(/[\s()-]/g,''),password=String(d.password||''),newKey=String(d.newKey||'');
  if(!requiredString(name,100)||!validEmail(email)||(phone&&!/^\+?[1-9]\d{7,14}$/.test(phone)))return error(res,400,'Enter a name, a valid email and, if used, a phone with country code.');
  if(password&&(password.length<8||password.length>200))return error(res,400,'Use a password with at least 8 characters.');
  if(newKey&&!validKey(newKey))return error(res,400,'A new key needs exactly 24 characters, no spaces, with at least 10 different ones.');
  if(get('SELECT id FROM users WHERE (email=? OR phone=?) AND id<>?',email,phone||null,admin.id))return error(res,409,'Another account already uses that email or phone.');
  run('UPDATE users SET name=?,email=?,phone=? WHERE id=?',name,email,phone||null,admin.id);
  if(password){run('UPDATE users SET password_hash=? WHERE id=?',await hashSecret(password),admin.id);run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?',admin.id,sha(cookieMap(req).sid))}
  if(newKey)run('UPDATE admin_key SET hash=? WHERE id=1',await hashSecret(newKey));
  return json(res,200,{user:get('SELECT id,name,email,phone,role FROM users WHERE id=?',admin.id)});
}
const hits=new Map();
const limits={'/api/auth/login':[10,15],'/api/auth/register':[5,60],'/api/auth/otp/start':[10,15],'/api/auth/otp/verify':[10,15],'/api/newsletter':[5,60],'/api/auth/reset':[5,15],'/api/auth/forgot':[5,15],'/api/auth/forgot/verify':[10,15],'/api/admin/login':[5,15],'/api/admin/forgot/verify':[5,15],'/api/admin/account':[8,15]};
function limited(req,p){const rule=req.method==='POST'&&limits[p];if(!rule)return false;const key=`${req.socket.remoteAddress} ${p}`,t=now();let h=hits.get(key);if(!h||h.until<t){h={n:0,until:t+rule[1]*60000};hits.set(key,h)}return ++h.n>rule[0]}
const oauthStates = new Map();
const otpStarts = new Map();
async function handleApi(req, res, url) {
  const p = url.pathname, method = req.method;
  if(method==='POST'&&['/api/auth/forgot','/api/auth/forgot/verify','/api/admin/forgot/verify','/api/auth/reset','/api/admin/account'].includes(p))return accountApi(req,res,p);
  if (method === 'GET' && p === '/api/health') return json(res,200,{ok:true,database:'sqlite'});
  if (method === 'GET' && p === '/api/store') {
    const cfg=settings();
    return cached(req,res,{settings:cfg,categories:all('SELECT id,name,slug,description,image_url AS imageUrl FROM categories WHERE active=1 ORDER BY sort_order,name'),products:all('SELECT * FROM products WHERE active=1 ORDER BY featured DESC,created_at DESC').map(cleanProduct),banners:all('SELECT id,eyebrow,title,body,cta_text AS ctaText,cta_href AS ctaHref,visual FROM banners WHERE active=1 ORDER BY sort_order'),offers:all('SELECT code,kind,value,min_order AS minOrder,ends_at AS endsAt FROM offers WHERE active=1 AND is_public=1 AND (starts_at=0 OR starts_at<=?) AND (ends_at=0 OR ends_at>=?)',now(),now()).map(o=>({...o,value:o.kind==='fixed'?dollars(o.value):o.value,minOrder:dollars(o.minOrder)})),features:{demo:!production,google:!!(process.env.GOOGLE_CLIENT_ID&&process.env.GOOGLE_CLIENT_SECRET),sms:!!(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_FROM)||!production,stripe:!!(process.env.STRIPE_SECRET_KEY&&process.env.STRIPE_WEBHOOK_SECRET)}});
  }
  if (method === 'POST' && p === '/api/auth/register') {
    const data=await body(req); const email=String(data.email||'').trim().toLowerCase(); const name=String(data.name||'').trim(); const password=String(data.password||'');const phone=String(data.phone||'').trim().replace(/[\s()-]/g,'');
    if (!requiredString(name,100) || !validEmail(email) || password.length<8 || password.length>200 || (phone&&!/^\+?[1-9]\d{7,14}$/.test(phone))) return error(res,400,'Enter your name, a valid email, an optional phone with country code, and a password with at least 8 characters.');
    if (get('SELECT id FROM users WHERE email=?',email)) return error(res,409,'An account already uses this email. Sign in instead.');
    if(phone&&get('SELECT id FROM users WHERE phone=?',phone))return error(res,409,'An account already uses this phone number. Sign in with phone or use another number.');
    const salt=randomBytes(16).toString('hex'); const hash=await scrypt(password,salt,64);
    const userId=id('usr');run('INSERT INTO users(id,name,email,phone,password_hash,role,created_at) VALUES(?,?,?,?,?,?,?)',userId,name,email,phone||null,`${salt}:${hash.toString('hex')}`,'customer',now());
    const user=get('SELECT id,name,email,phone,role FROM users WHERE id=?',userId);return json(res,201,{user},{'Set-Cookie':createSession(userId,res)});
  }
  if (method === 'POST' && (p === '/api/auth/login' || p === '/api/admin/login')) {
    const data=await body(req);const email=String(data.email||'').trim().toLowerCase();const password=String(data.password||'');const user=get('SELECT * FROM users WHERE email=?',email);
    let valid=false;if(user?.password_hash){const [salt,expected]=user.password_hash.split(':');const actual=await scrypt(password,salt,64);valid=safeEqual(actual.toString('hex'),expected)}
    const adminPage=p==='/api/admin/login';
    if(!valid||(adminPage&&user.role!=='admin'))return error(res,401,'Email or password is incorrect.');
    if(!adminPage&&user.role==='admin')return error(res,403,'Store admins sign in on the admin login page.');
    return json(res,200,{user:{id:user.id,name:user.name,email:user.email,phone:user.phone,role:user.role}},{'Set-Cookie':createSession(user.id,res)});
  }
  if (method === 'POST' && p === '/api/auth/demo-google') {
    if(production)return error(res,404,'Demo sign-in is disabled.');let user=get('SELECT * FROM users WHERE email=?','google.demo@forme.demo');if(!user){const userId=id('usr');run('INSERT INTO users(id,name,email,role,created_at) VALUES(?,?,?,?,?)',userId,'Google Demo Guest','google.demo@forme.demo','customer',now());user=get('SELECT * FROM users WHERE id=?',userId)}if(user.role==='admin')return error(res,403,'Store admins sign in on the admin login page.');return json(res,200,{user:{id:user.id,name:user.name,email:user.email,phone:user.phone,role:user.role},demo:true},{'Set-Cookie':createSession(user.id,res)});
  }
  if (method === 'POST' && p === '/api/auth/otp/start') {
    if(production&&!(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_FROM))return error(res,503,'SMS login is not configured.');
    const data=await body(req);const phone=String(data.phone||'').trim().replace(/[\s()-]/g,'');if(!/^\+?[1-9]\d{7,14}$/.test(phone))return error(res,400,'Enter a valid phone number with country code.');
    const prior=(otpStarts.get(phone)||[]).filter(t=>t>now()-60*60*1000);if(prior.length>=5)return error(res,429,'Too many code requests. Wait before trying again.');prior.push(now());otpStarts.set(phone,prior);
    const code=process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_FROM?String(randomInt(100000,1000000)):'123456';
    const salt=randomBytes(12).toString('hex');run('INSERT OR REPLACE INTO otp_codes(phone,code_hash,expires_at,attempts,created_at) VALUES(?,?,?,?,?)',phone,`${salt}:${sha(`${salt}:${code}`)}`,now()+5*60*1000,0,now());
    if(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_FROM){const credentials=Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');const form=new URLSearchParams({To:phone,From:process.env.TWILIO_FROM,Body:`Your HiFi Trend verification code is ${code}. It expires in 5 minutes.`});const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`,{method:'POST',headers:{Authorization:`Basic ${credentials}`,'Content-Type':'application/x-www-form-urlencoded'},body:form});if(!response.ok)return error(res,502,'SMS provider could not send a code. Check its configuration.');return json(res,200,{message:'A verification code was sent.'});}
    if(production)return error(res,503,'SMS login is not configured.');return json(res,200,{message:'Demo code generated.',demoCode:code});
  }
  if (method === 'POST' && p === '/api/auth/otp/verify') {
    const data=await body(req);const phone=String(data.phone||'').trim().replace(/[\s()-]/g,'');const code=String(data.code||'');const record=get('SELECT * FROM otp_codes WHERE phone=?',phone);
    if(!record||record.expires_at<now())return error(res,400,'That code has expired. Request a new one.');
    if(record.attempts>=5)return error(res,429,'Too many incorrect codes. Request another code.');
    const [salt,hash]=record.code_hash.split(':');if(!safeEqual(sha(`${salt}:${code}`),hash)){run('UPDATE otp_codes SET attempts=attempts+1 WHERE phone=?',phone);return error(res,401,'That code is not correct.');}
    run('DELETE FROM otp_codes WHERE phone=?',phone);let user=get('SELECT * FROM users WHERE phone=?',phone);
    if(user&&(user.role==='admin'||(!user.phone_verified&&user.email)))return error(res,403,'Sign in with email and password for this account.');
    if(!user){const userId=id('usr');run('INSERT INTO users(id,name,phone,phone_verified,role,created_at) VALUES(?,?,?,?,?,?)',userId,'HiFi Trend Customer',phone,1,'customer',now());user=get('SELECT * FROM users WHERE id=?',userId)}else if(!user.phone_verified)run('UPDATE users SET phone_verified=1 WHERE id=?',user.id);
    return json(res,200,{user:{id:user.id,name:user.name,email:user.email,phone:user.phone,role:user.role}},{'Set-Cookie':createSession(user.id,res)});
  }
  if (method === 'POST' && p === '/api/auth/logout') { const token=cookieMap(req).sid;if(token)run('DELETE FROM sessions WHERE token_hash=?',sha(token));return json(res,200,{ok:true},{'Set-Cookie':sessionCookie('',0)}); }
  if (method === 'GET' && p === '/api/me') {
    const user=requireUser(req,res);if(!user)return;const addresses=all('SELECT * FROM addresses WHERE user_id=? ORDER BY is_default DESC',user.id).map(cleanAddress);const orders=all('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 30',user.id).map(cleanOrder);return json(res,200,{user,addresses,orders});
  }
  if (method === 'PUT' && p === '/api/me') {
    const user=requireUser(req,res);if(!user)return;if(user.role==='admin')return error(res,403,'Change admin details in Admin, Store settings, using the recovery key.');const data=await body(req);if(!requiredString(data.name,100))return error(res,400,'Name is required.');const phone=String(data.phone===undefined?(user.phone||''):data.phone).trim().replace(/[\s()-]/g,'');if(phone&&!/^\+?[1-9]\d{7,14}$/.test(phone))return error(res,400,'Enter a valid phone number with country code, like +91 98765 43210.');if(phone&&get('SELECT id FROM users WHERE phone=? AND id<>?',phone,user.id))return error(res,409,'Another account already uses this phone number.');run('UPDATE users SET name=?,phone=?,phone_verified=CASE WHEN phone=? THEN phone_verified ELSE 0 END WHERE id=?',data.name.trim(),phone||null,phone||null,user.id);return json(res,200,{user:get('SELECT id,name,email,phone,role FROM users WHERE id=?',user.id)});
  }
  if (p === '/api/addresses' && method === 'POST') {
    const user=requireUser(req,res);if(!user)return;const a=await body(req);if(!validateAddress(a))return error(res,400,'Complete the required address fields.');const addressId=id('addr');db.exec('BEGIN IMMEDIATE');try{if(a.isDefault)run('UPDATE addresses SET is_default=0 WHERE user_id=?',user.id);run('INSERT INTO addresses(id,user_id,label,full_name,phone,line1,line2,city,region,postal,country,is_default) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',addressId,user.id,String(a.label||'Home').slice(0,40),a.fullName.trim(),a.phone.trim(),a.line1.trim(),String(a.line2||'').trim(),a.city.trim(),a.region.trim(),a.postal.trim(),String(a.country||'US').toUpperCase(),a.isDefault?1:0);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}return json(res,201,{address:cleanAddress(get('SELECT * FROM addresses WHERE id=?',addressId))});
  }
  const addressMatch=p.match(/^\/api\/addresses\/([a-zA-Z0-9_-]+)$/);
  if(addressMatch&&(method==='PUT'||method==='DELETE')){const user=requireUser(req,res);if(!user)return;const address=get('SELECT * FROM addresses WHERE id=? AND user_id=?',addressMatch[1],user.id);if(!address)return error(res,404,'Address not found.');if(method==='DELETE'){run('DELETE FROM addresses WHERE id=?',address.id);return json(res,200,{ok:true})}const a=await body(req);if(!validateAddress(a))return error(res,400,'Complete the required address fields.');db.exec('BEGIN IMMEDIATE');try{if(a.isDefault)run('UPDATE addresses SET is_default=0 WHERE user_id=?',user.id);run('UPDATE addresses SET label=?,full_name=?,phone=?,line1=?,line2=?,city=?,region=?,postal=?,country=?,is_default=? WHERE id=? AND user_id=?',String(a.label||'Home').slice(0,40),a.fullName.trim(),a.phone.trim(),a.line1.trim(),String(a.line2||'').trim(),a.city.trim(),a.region.trim(),a.postal.trim(),String(a.country||'US').toUpperCase(),a.isDefault?1:0,address.id,user.id);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}return json(res,200,{address:cleanAddress(get('SELECT * FROM addresses WHERE id=?',address.id))})}
  if (method === 'GET' && p === '/api/orders') {const user=requireUser(req,res);if(!user)return;return json(res,200,{orders:all('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC',user.id).map(cleanOrder)})}
  if (method === 'POST' && p === '/api/checkout') {
    const user=requireUser(req,res);if(!user)return;const data=await body(req);if(!['cod','advance_cod','card'].includes(data.paymentMethod))return error(res,400,'Choose a supported payment method.');if(data.paymentMethod==='card'&&!(process.env.STRIPE_SECRET_KEY&&process.env.STRIPE_WEBHOOK_SECRET))return error(res,503,'Card checkout needs both Stripe secrets. Choose pay on delivery for this demo.');if(!validateAddress(data.address))return error(res,400,'Add a complete delivery address first.');if(!Array.isArray(data.items)||!data.items.length||data.items.length>30)return error(res,400,'Your bag is empty or invalid.');
    let subtotal=0;const lines=[],wanted={};for(const raw of data.items){const product=get('SELECT * FROM products WHERE id=? AND active=1',String(raw.productId||''));const qty=Number(raw.quantity);const size=String(raw.size||'');if(!product||!Number.isInteger(qty)||qty<1||qty>10||!product.sizes.split(',').includes(size))return error(res,400,'A product, quantity or size in your bag is no longer available.');wanted[product.id]=(wanted[product.id]||0)+qty;if(product.stock<wanted[product.id])return error(res,409,`${product.name} has only ${product.stock} left.`);subtotal+=product.price*qty;lines.push({product,qty,size})}
    const offer=offerFor(data.offerCode);if(data.offerCode&&!offer)return error(res,400,'That offer code is not available.');const discount=applyDiscount(offer,subtotal);if(offer&&subtotal<offer.min_order)return error(res,400,`Your order needs to reach ${money(offer.min_order)} to use this code.`);
    const cfg=settings(),threshold=Number(cfg.shipping_threshold??0),shipping=subtotal-discount>=threshold?0:Number(cfg.shipping_flat??0),total=subtotal-discount+shipping;const orderId=id('ord');const address={label:String(data.address.label||'Delivery').slice(0,40),fullName:data.address.fullName.trim(),phone:data.address.phone.trim(),line1:data.address.line1.trim(),line2:String(data.address.line2||'').trim(),city:data.address.city.trim(),region:data.address.region.trim(),postal:data.address.postal.trim(),country:String(data.address.country||'US').toUpperCase()};const method=String(data.paymentMethod||'card');
    db.exec('BEGIN IMMEDIATE');try{for(const line of lines){const current=get('SELECT stock FROM products WHERE id=?',line.product.id);if(current.stock<line.qty)throw Object.assign(new Error(`${line.product.name} is no longer in stock.`),{status:409})}run('INSERT INTO orders(id,user_id,status,payment_method,payment_status,subtotal,discount,shipping,total,offer_code,address_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',orderId,user.id,method==='card'?'awaiting_payment':'processing',method,method==='cod'?'pending':method==='advance_cod'?'advance_due_demo':'unpaid',subtotal,discount,shipping,total,offer?.code||null,JSON.stringify(address),now());for(const line of lines){run('UPDATE products SET stock=stock-? WHERE id=?',line.qty,line.product.id);run('INSERT INTO order_items(id,order_id,product_id,product_name,size,quantity,unit_price) VALUES(?,?,?,?,?,?,?)',id('itm'),orderId,line.product.id,line.product.name,line.size,line.qty,line.product.price)}db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');return error(res,e.status||409,e.message)}
    if(method==='cod'||method==='advance_cod')return json(res,201,{order:cleanOrder(get('SELECT * FROM orders WHERE id=?',orderId)),demo:method==='advance_cod'});
    if(!process.env.STRIPE_SECRET_KEY){db.exec('BEGIN IMMEDIATE');for(const line of lines)run('UPDATE products SET stock=stock+? WHERE id=?',line.qty,line.product.id);run("UPDATE orders SET status='payment_setup_required' WHERE id=?",orderId);db.exec('COMMIT');return error(res,503,'Card checkout needs STRIPE_SECRET_KEY. Choose pay on delivery for this demo.');}
    try{const params=new URLSearchParams();params.set('mode','payment');params.set('success_url',`${baseUrl}/storefront/?paid=${encodeURIComponent(orderId)}`);params.set('cancel_url',`${baseUrl}/storefront/?cancelled=${encodeURIComponent(orderId)}`);params.set('client_reference_id',orderId);params.set('metadata[order_id]',orderId);if(user.email)params.set('customer_email',user.email);params.set('line_items[0][quantity]','1');params.set('line_items[0][price_data][currency]','inr');params.set('line_items[0][price_data][unit_amount]',String(total));params.set('line_items[0][price_data][product_data][name]',`HiFi Trend order ${orderId}`);const response=await fetch('https://api.stripe.com/v1/checkout/sessions',{method:'POST',headers:{Authorization:`Bearer ${process.env.STRIPE_SECRET_KEY}`,'Content-Type':'application/x-www-form-urlencoded'},body:params});const result=await response.json();if(!response.ok)throw new Error(result.error?.message||'Stripe checkout could not be created.');run('UPDATE orders SET stripe_session_id=? WHERE id=?',result.id,orderId);return json(res,201,{checkoutUrl:result.url,orderId})}catch(e){db.exec('BEGIN IMMEDIATE');for(const line of lines)run('UPDATE products SET stock=stock+? WHERE id=?',line.qty,line.product.id);run("UPDATE orders SET status='payment_setup_required' WHERE id=?",orderId);db.exec('COMMIT');return error(res,502,e.message)}
  }
  if (p === '/api/reviews' && method === 'GET') {
    const pid=url.searchParams.get('product')||'';const product=get('SELECT name FROM products WHERE id=? AND active=1',pid);if(!product)return error(res,404,'Product not found.');
    const token=cookieMap(req).sid;const viewer=token?get('SELECT u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?',sha(token),now()):null;const admin=viewer?.role==='admin';
    let reviews=all(`SELECT id,author,rating,comment,verified,approved,created_at AS createdAt FROM reviews WHERE product_id=? ${admin?'':'AND approved=1'} ORDER BY created_at DESC LIMIT 100`,pid);
    // Layout samples: never stored, never shown in production, always labelled
    if(!reviews.length&&!production)reviews=[[5,`Sample text: a buyer could describe how ${product.name} looks in person.`],[4,`Sample text: a buyer could comment on the delivery and packing of ${product.name}.`]].map(([rating,comment],i)=>({id:'sample'+i,author:'Sample review',rating,comment,sample:true,approved:1}));
    return json(res,200,{reviews,admin});
  }
  if (p === '/api/reviews' && method === 'POST') {
    const user=requireUser(req,res);if(!user)return;const data=await body(req);const rating=Number(data.rating),comment=String(data.comment||'').trim(),pid=String(data.productId||'');
    if(!get('SELECT id FROM products WHERE id=? AND active=1',pid))return error(res,404,'Product not found.');
    if(!Number.isInteger(rating)||rating<1||rating>5)return error(res,400,'Choose 1 to 5 stars.');
    if(comment.length<10||comment.length>600)return error(res,400,'Write between 10 and 600 characters.');
    if(get('SELECT id FROM reviews WHERE product_id=? AND user_id=?',pid,user.id))return error(res,409,'You have already reviewed this product.');
    const bought=get("SELECT 1 AS x FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.user_id=? AND i.product_id=? AND o.status='delivered'",user.id,pid);
    run('INSERT INTO reviews(id,product_id,user_id,author,rating,comment,verified,created_at) VALUES(?,?,?,?,?,?,?,?)',id('rev'),pid,user.id,String(user.name||'Customer').split(' ')[0].slice(0,40),rating,comment,bought?1:0,now());
    return json(res,201,{message:'Thanks! Your review will appear after the store approves it.'});
  }
  if (p.startsWith('/api/reviews/') && (method==='PATCH'||method==='DELETE')) {
    if(!requireUser(req,res,'admin'))return;const rid=p.split('/').pop();
    run(method==='PATCH'?'UPDATE reviews SET approved=1 WHERE id=?':'DELETE FROM reviews WHERE id=?',rid);return json(res,200,{ok:true});
  }
  if (p === '/api/wishlist' && (method==='GET'||method==='PUT')) {
    const user=requireUser(req,res);if(!user)return;
    if(method==='PUT'){const data=await body(req);if(!Array.isArray(data.ids))return error(res,400,'Send a list of products.');const ids=[...new Set(data.ids.map(String))].slice(0,200);db.exec('BEGIN IMMEDIATE');try{run('DELETE FROM wishlist WHERE user_id=?',user.id);for(const x of ids)if(get('SELECT 1 AS x FROM products WHERE id=?',x))run('INSERT INTO wishlist(user_id,product_id) VALUES(?,?)',user.id,x);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}}
    return json(res,200,{ids:all('SELECT product_id AS id FROM wishlist WHERE user_id=?',user.id).map(x=>x.id)});
  }
  if (method === 'POST' && p === '/api/newsletter') {const data=await body(req);const email=String(data.email||'').trim().toLowerCase();if(!validEmail(email))return error(res,400,'Enter a valid email address.');run('INSERT OR IGNORE INTO newsletter_subscribers(email,created_at) VALUES(?,?)',email,now());return json(res,200,{message:'You’re on the list. Look out for a note from Hifitrend.'})}
  if (p === '/api/admin' || p.startsWith('/api/admin/')) {
    const admin=requireUser(req,res,'admin');if(!admin)return;
    if(method==='GET'&&p==='/api/admin'){const totals={products:get('SELECT COUNT(*) AS n FROM products WHERE active=1').n,categories:get('SELECT COUNT(*) AS n FROM categories WHERE active=1').n,customers:get("SELECT COUNT(*) AS n FROM users WHERE role='customer'").n,orders:get('SELECT COUNT(*) AS n FROM orders').n,revenue:dollars(get("SELECT COALESCE(SUM(total),0) AS n FROM orders WHERE status<>'cancelled' AND (payment_status='paid' OR payment_method='cod')").n),subscribers:get('SELECT COUNT(*) AS n FROM newsletter_subscribers').n};return json(res,200,{totals,products:all('SELECT * FROM products ORDER BY created_at DESC').map(cleanProduct),categories:all('SELECT *,image_url AS imageUrl FROM categories ORDER BY sort_order,name'),banners:all('SELECT * FROM banners ORDER BY sort_order'),offers:all('SELECT *,is_public AS isPublic FROM offers ORDER BY code'),orders:all('SELECT * FROM orders ORDER BY created_at DESC LIMIT 100').map(o=>({...cleanOrder(o),customer:get('SELECT name,email,phone FROM users WHERE id=?',o.user_id)})),customers:all("SELECT id,name,email,phone,created_at AS createdAt FROM users WHERE role='customer' ORDER BY created_at DESC LIMIT 100"),subscribers:all('SELECT email,created_at AS createdAt FROM newsletter_subscribers ORDER BY created_at DESC LIMIT 200')})}
    if(method==='POST'&&p==='/api/admin/uploads'){
      const data=await body(req,42*1024*1024),match=/^data:(image\/(?:jpeg|png|webp)|video\/(?:mp4|webm));base64,([A-Za-z0-9+/=]+)$/.exec(String(data.data||''));
      if(!match)return error(res,400,'Choose a JPEG, PNG, WebP, MP4 or WebM file.');
      const mimeType=match[1],bytes=Buffer.from(match[2],'base64'),isVideo=mimeType.startsWith('video/'),maxBytes=isVideo?30*1024*1024:4*1024*1024;
      if(!bytes.length||bytes.length>maxBytes)return error(res,413,isVideo?'Product videos must be 30 MB or smaller.':'Product images must be 4 MB or smaller.');
      let ext='',valid=false;if(mimeType==='image/jpeg'){ext='jpg';valid=bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff}else if(mimeType==='image/png'){ext='png';valid=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))}else if(mimeType==='image/webp'){ext='webp';valid=bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'}else if(mimeType==='video/mp4'){ext='mp4';valid=bytes.toString('ascii',4,8)==='ftyp'}else if(mimeType==='video/webm'){ext='webm';valid=bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))}
      if(!valid)return error(res,400,'The selected file does not match its media type.');const filename=`${randomBytes(16).toString('hex')}.${ext}`,directory=path.join(here,'uploads');fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,filename),bytes);const url=`/storefront/uploads/${filename}`;return json(res,201,isVideo?{videoUrl:url}:{imageUrl:url});
    }
    if(method==='POST'&&p==='/api/admin/settings'){const data=await body(req);for(const key of ['store_name','announcement','shipping_threshold','shipping_flat','support_phone','support_email','support_hours','store_address','instagram_url'])if(data[key]!==undefined)run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,String(data[key]).slice(0,160));return json(res,200,{settings:settings()})}
    const match=p.match(/^\/api\/admin\/(products|categories|banners|offers|orders)(?:\/([\w-]+))?$/);if(!match)return error(res,404,'Admin endpoint not found.');const [,collection,itemId]=match;
    if(method==='POST'||method==='PUT'){const data=await body(req);if(collection==='products'){const name=String(data.name||'').trim(),price=cents(data.price),stock=Number(data.stock||0),categoryId=data.categoryId||null;if(!requiredString(name,120)||price<100||!Number.isInteger(stock)||stock<0||stock>100000)return error(res,400,'Enter a product name, valid price and stock quantity.');if(categoryId&&!get('SELECT id FROM categories WHERE id=?',categoryId))return error(res,400,'Choose an existing category.');const imageUrl=String(data.imageUrl||''),imageUrls=Array.isArray(data.imageUrls)?data.imageUrls.slice(0,5).map(String):imageUrl?[imageUrl]:[],videoUrls=Array.isArray(data.videoUrls)?data.videoUrls.slice(0,2).map(String):[];if(imageUrls.some(url=>!/^\/storefront\/uploads\/[a-f0-9]{32}\.(?:jpg|png|webp)$/.test(url)))return error(res,400,'Upload product photos from this device.');if(videoUrls.some(url=>!/^\/storefront\/uploads\/[a-f0-9]{32}\.(?:mp4|webm)$/.test(url)))return error(res,400,'Upload product videos from this device.');const mainImage=imageUrls[0]||imageUrl,values=[String(data.slug||slugify(name)),name,categoryId,String(data.description||'').slice(0,2000),price,data.compareAt?cents(data.compareAt):null,String(data.color||'').slice(0,120),String(data.visual||'sneaker').slice(0,30),mainImage,JSON.stringify(imageUrls),JSON.stringify(videoUrls),Array.isArray(data.sizes)?data.sizes.join(','):String(data.sizes||'EU 36 / UK 2,EU 37 / UK 3,EU 38 / UK 4,EU 39 / UK 5,EU 40 / UK 6,EU 41 / UK 7,EU 42 / UK 8,EU 43 / UK 9,EU 44 / UK 10,EU 46 / UK 11'),stock,data.featured?1:0,data.active===false?0:1];try{if(itemId)run('UPDATE products SET slug=?,name=?,category_id=?,description=?,price=?,compare_at=?,color=?,visual=?,image_url=?,image_urls=?,video_urls=?,sizes=?,stock=?,featured=?,active=? WHERE id=?',...values,itemId);else{const newId=id('prd');run('INSERT INTO products(id,slug,name,category_id,description,price,compare_at,color,visual,image_url,image_urls,video_urls,sizes,stock,featured,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',newId,...values,now())}}catch(e){return error(res,409,'That product slug is already in use.')}return json(res,200,{ok:true})}
      if(collection==='categories'){const name=String(data.name||'').trim(),imageUrl=String(data.imageUrl||'');if(!requiredString(name,100))return error(res,400,'Category name is required.');if(imageUrl&&!/^\/storefront\/uploads\/[a-f0-9]{32}\.(?:jpg|png|webp)$/.test(imageUrl))return error(res,400,'Upload a category image from this device.');const values=[name,String(data.slug||slugify(name)),String(data.description||'').slice(0,500),data.active===false?0:1,Number(data.sortOrder||0),imageUrl];try{if(itemId)run('UPDATE categories SET name=?,slug=?,description=?,active=?,sort_order=?,image_url=? WHERE id=?',...values,itemId);else run('INSERT INTO categories(id,name,slug,description,active,sort_order,image_url) VALUES(?,?,?,?,?,?,?)',id('cat'),...values)}catch(e){return error(res,409,'That category slug already exists.')}return json(res,200,{ok:true})}
      if(collection==='banners'){const title=String(data.title||'').trim();if(!requiredString(title,140))return error(res,400,'Banner title is required.');const values=[String(data.eyebrow||'').slice(0,100),title,String(data.body||'').slice(0,500),String(data.ctaText||'Shop now').slice(0,60),String(data.ctaHref||'#shop').slice(0,200),String(data.visual||'rose').slice(0,30),data.active===false?0:1,Number(data.sortOrder||0)];if(itemId)run('UPDATE banners SET eyebrow=?,title=?,body=?,cta_text=?,cta_href=?,visual=?,active=?,sort_order=? WHERE id=?',...values,itemId);else run('INSERT INTO banners(id,eyebrow,title,body,cta_text,cta_href,visual,active,sort_order) VALUES(?,?,?,?,?,?,?,?,?)',id('ban'),...values);return json(res,200,{ok:true})}
      if(collection==='offers'){const code=String(data.code||'').trim().toUpperCase(),kind=data.kind==='fixed'?'fixed':'percent',value=Number(data.value),storedValue=kind==='fixed'?cents(value):value,minOrder=cents(data.minOrder),isPublic=data.isPublic===false?0:1;if(!/^[A-Z0-9_-]{3,30}$/.test(code)||!Number.isFinite(value)||value<=0||value>(kind==='percent'?100:1000000))return error(res,400,'Enter a valid offer code and discount.');const values=[code,kind,storedValue,minOrder,Number(data.startsAt||0),Number(data.endsAt||0),data.active===false?0:1,isPublic];try{if(itemId)run('UPDATE offers SET code=?,kind=?,value=?,min_order=?,starts_at=?,ends_at=?,active=?,is_public=? WHERE id=?',...values,itemId);else run('INSERT INTO offers(id,code,kind,value,min_order,starts_at,ends_at,active,is_public) VALUES(?,?,?,?,?,?,?,?,?)',id('off'),...values)}catch(e){return error(res,409,'That offer code is already in use.')}return json(res,200,{ok:true})}}
    if(method==='DELETE'&&itemId){if(collection==='products')run('UPDATE products SET active=0 WHERE id=?',itemId);else if(collection==='categories'){if(get('SELECT id FROM products WHERE category_id=?',itemId))return error(res,409,'Move products out of this category before deleting it.');run('DELETE FROM categories WHERE id=?',itemId)}else if(collection==='banners')run('DELETE FROM banners WHERE id=?',itemId);else if(collection==='offers')run('DELETE FROM offers WHERE id=?',itemId);return json(res,200,{ok:true})}
    if(method==='PATCH'&&collection==='orders'&&itemId){const data=await body(req);const allowed=['processing','packed','shipped','delivered','cancelled'];if(!allowed.includes(data.status))return error(res,400,'Choose a valid order status.');const order=get('SELECT * FROM orders WHERE id=?',itemId);if(!order)return error(res,404,'Order not found.');if(order.status==='cancelled')return error(res,409,'A cancelled order cannot be reopened. Create a new order.');if(data.status==='cancelled'&&order.status!=='payment_setup_required'){db.exec('BEGIN IMMEDIATE');for(const line of all('SELECT product_id,quantity FROM order_items WHERE order_id=?',itemId))run('UPDATE products SET stock=stock+? WHERE id=?',line.quantity,line.product_id);run('UPDATE orders SET status=? WHERE id=?',data.status,itemId);db.exec('COMMIT')}else run('UPDATE orders SET status=? WHERE id=?',data.status,itemId);return json(res,200,{ok:true})}
    return error(res,405,'This admin action is not available.');
  }
  return error(res,404,'API route not found.');
}

function verifyStripe(raw, header) {
  if(!process.env.STRIPE_WEBHOOK_SECRET||!header)return false;const pieces=Object.fromEntries(header.split(',').map(part=>part.split('=')));const timestamp=Number(pieces.t);if(!timestamp||Math.abs(Date.now()/1000-timestamp)>300||!pieces.v1)return false;const expected=createHmac('sha256',process.env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${raw}`).digest('hex');return safeEqual(expected,pieces.v1);
}
async function webhook(req,res){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>1024*1024)return error(res,413,'Webhook too large.');chunks.push(c)}const raw=Buffer.concat(chunks);if(!verifyStripe(raw,req.headers['stripe-signature']))return error(res,400,'Invalid Stripe signature.');const event=JSON.parse(raw.toString('utf8'));const session=event.data?.object;const orderId=session?.metadata?.order_id||session?.client_reference_id;if(event.type==='checkout.session.completed'&&orderId)run("UPDATE orders SET payment_status='paid',status='processing' WHERE id=?",orderId);if(event.type==='checkout.session.expired'&&orderId){const order=get('SELECT * FROM orders WHERE id=?',orderId);if(order&&order.payment_status!=='paid'&&order.status!=='cancelled'){db.exec('BEGIN IMMEDIATE');for(const line of all('SELECT product_id,quantity FROM order_items WHERE order_id=?',orderId))run('UPDATE products SET stock=stock+? WHERE id=?',line.quantity,line.product_id);run("UPDATE orders SET status='cancelled',payment_status='expired' WHERE id=?",orderId);db.exec('COMMIT')}}return json(res,200,{received:true})}

async function googleStart(res){if(!process.env.GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET)return error(res,503,'Google sign-in is not configured for this demo.');const state=randomBytes(24).toString('base64url');oauthStates.set(state,now()+10*60*1000);const callback=`${baseUrl}/auth/google/callback`;const target=new URL('https://accounts.google.com/o/oauth2/v2/auth');target.search=new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID,redirect_uri:callback,response_type:'code',scope:'openid email profile',state,prompt:'select_account'}).toString();res.writeHead(302,{Location:target.toString(),'Set-Cookie':`oauth_state=${state}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${production?'; Secure':''}`});res.end()}
async function googleCallback(req,res,url){const state=url.searchParams.get('state')||'',cookie=cookieMap(req).oauth_state,expires=oauthStates.get(state);oauthStates.delete(state);if(!state||state!==cookie||!expires||expires<now())return error(res,400,'Google sign-in state expired. Start again.');if(url.searchParams.get('error'))return error(res,401,'Google sign-in was cancelled.');const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:url.searchParams.get('code')||'',client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,redirect_uri:`${baseUrl}/auth/google/callback`,grant_type:'authorization_code'})});const tokens=await tokenResponse.json();if(!tokenResponse.ok)return error(res,502,'Google could not complete sign-in.');const profileResponse=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:`Bearer ${tokens.access_token}`}});const profile=await profileResponse.json();if(!profileResponse.ok||!profile.email_verified)return error(res,401,'Google did not return a verified email.');let user=get('SELECT * FROM users WHERE email=?',String(profile.email).toLowerCase());if(!user){const userId=id('usr');run('INSERT INTO users(id,name,email,role,created_at) VALUES(?,?,?,?,?)',userId,String(profile.name||'HiFi Trend Customer').slice(0,100),String(profile.email).toLowerCase(),'customer',now());user=get('SELECT * FROM users WHERE id=?',userId)}if(user.role==='admin')return error(res,403,'Store admins sign in on the admin login page.');const cookieValue=createSession(user.id,null);res.writeHead(302,{Location:'/storefront/?signed_in=google', 'Set-Cookie':cookieValue});res.end()}

const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.mp4':'video/mp4','.webm':'video/webm','.svg':'image/svg+xml','.ico':'image/x-icon'};
async function staticFile(req,res,url){let pathname;try{pathname=decodeURIComponent(url.pathname)}catch{return error(res,400,'Invalid URL path.')}if(pathname==='/')pathname='/storefront/index.html';if(pathname==='/storefront'||pathname==='/storefront/')pathname='/storefront/index.html';if(pathname.startsWith('/storefront/')){const local=pathname.slice('/storefront/'.length);if(!['index.html','admin-login.html','help.html','app.css','app.js'].includes(local)&&!/^uploads\/[a-f0-9]{32}\.(?:jpg|png|webp|mp4|webm)$/.test(local))return error(res,404,'Page not found.')}else if(pathname.startsWith('/assets/')){const safeAsset=/^\/assets\/A_premium,_ultra-realistic_luxury_sneaker_70158ec8_frames\/frame_\d{4}\.jpg$/.test(pathname);if(!safeAsset)return error(res,404,'Asset not found.')}else return error(res,404,'Page not found.');const file=path.resolve(siteRoot,`.${pathname}`);if(!file.startsWith(siteRoot+path.sep)&&file!==siteRoot)return error(res,403,'Forbidden.');let actual=file;if(fs.existsSync(actual)&&fs.statSync(actual).isDirectory())actual=path.join(actual,'index.html');if(!fs.existsSync(actual)||!fs.statSync(actual).isFile())return error(res,404,'Page not found.');const ext=path.extname(actual).toLowerCase(),stat=fs.statSync(actual),baseHeaders={'Content-Type':mime[ext]||'application/octet-stream','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','Cache-Control':ext==='.jpg'?'public, max-age=31536000, immutable':'no-cache'};if(ext==='.mp4'||ext==='.webm'){baseHeaders['Accept-Ranges']='bytes';const range=req.headers.range;if(range){const match=range.match(/^bytes=(\d*)-(\d*)$/);if(!match)return res.writeHead(416,{'Content-Range':`bytes */${stat.size}`}).end();let start=match[1]?Number(match[1]):Math.max(0,stat.size-Number(match[2]||0)),end=match[2]&&match[1]?Number(match[2]):stat.size-1;if(!match[1]&&match[2])end=stat.size-1;if(start>end||start>=stat.size||end>=stat.size)return res.writeHead(416,{'Content-Range':`bytes */${stat.size}`}).end();res.writeHead(206,{...baseHeaders,'Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${stat.size}`});if(req.method==='HEAD')return res.end();return fs.createReadStream(actual,{start,end}).pipe(res)}baseHeaders['Content-Length']=stat.size}const etag=`W/"${stat.size}-${Math.round(stat.mtimeMs)}"`;baseHeaders.ETag=etag;if(req.headers['if-none-match']===etag){res.writeHead(304,baseHeaders);return res.end()}res.writeHead(200,baseHeaders);if(req.method==='HEAD')return res.end();fs.createReadStream(actual).pipe(res)}

db.exec(`CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, user_id TEXT NOT NULL, author TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, approved INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE(product_id,user_id))`);
db.exec('CREATE TABLE IF NOT EXISTS wishlist (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, product_id TEXT NOT NULL, PRIMARY KEY(user_id,product_id))');
const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');if(production)res.setHeader('Strict-Transport-Security','max-age=15552000');if(limited(req,url.pathname))return error(res,429,'Too many attempts. Wait a few minutes and try again.');if(req.method==='OPTIONS'){res.writeHead(204,{'Allow':'GET,POST,PUT,PATCH,DELETE,OPTIONS'});return res.end()}if(url.pathname==='/stripe/webhook'&&req.method==='POST')return await webhook(req,res);if(url.pathname==='/auth/google'&&req.method==='GET')return await googleStart(res);if(url.pathname==='/auth/google/callback'&&req.method==='GET')return await googleCallback(req,res,url);if(url.pathname.startsWith('/api/'))return await handleApi(req,res,url);if(/^\/storefront\/(?:terms|privacy|faq|support)\/?$/.test(url.pathname))url.pathname='/storefront/help.html';if(/^\/storefront\/admin\/login\/?$/.test(url.pathname))url.pathname='/storefront/admin-login.html';else if(/^\/storefront\/admin\/?$/.test(url.pathname)&&!isAdmin(req)){res.writeHead(302,{Location:'/storefront/admin/login/','Cache-Control':'no-store'});return res.end()}if(/^\/storefront\/(?:shop|categories|account|profile|cart|wishlist|orders|admin|checkout)\/?$/.test(url.pathname)||/^\/storefront\/product\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname))url.pathname='/storefront/index.html';return await staticFile(req,res,url)}catch(e){console.error(e);if(!res.headersSent)error(res,e.status||500,e.status?e.message:'Something went wrong. Check the server log.');else res.end()}});
server.listen(port,host,()=>console.log(`HiFi Trend demo running at ${baseUrl}/storefront/`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close(()=>{db.close();process.exit(0)})});

function money(value){return `₹${dollars(value).toLocaleString('en-IN',{maximumFractionDigits:2})}`}
