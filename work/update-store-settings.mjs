import { DatabaseSync } from 'node:sqlite';
const db=new DatabaseSync('outputs/storefront/store.db');
db.prepare("INSERT INTO settings(key,value) VALUES('shipping_threshold','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
db.prepare("INSERT INTO settings(key,value) VALUES('shipping_flat','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
db.prepare("INSERT INTO settings(key,value) VALUES('store_address','') ON CONFLICT(key) DO NOTHING").run();
db.prepare("INSERT INTO settings(key,value) VALUES('instagram_url','') ON CONFLICT(key) DO NOTHING").run();
db.close();
