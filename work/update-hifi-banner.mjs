import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('outputs/storefront/store.db');
db.prepare("UPDATE banners SET title=? WHERE id='banner_main'").run('Fresh finds.\\nBig energy.');
db.close();
