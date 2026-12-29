import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('outputs/storefront/store.db');
const r=db.prepare("UPDATE products SET active=0 WHERE id NOT IN ('p_rose_01','p_chalkline','p_afterglow','p_nightshift','p_care-kit','p_y360','p_ap_gold','p_ap_silver','p_rayban','p_oncloud')").run();
console.log(`Hid ${r.changes} leftover FORME demo product(s).`);
db.close();
