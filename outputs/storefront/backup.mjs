// Run from the storefront folder: node backup.mjs
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const dir=`backups/${new Date().toISOString().replace(/[:.]/g,'-')}`;
fs.mkdirSync(dir,{recursive:true});
const db=new DatabaseSync('store.db');
db.exec(`VACUUM INTO '${dir}/store.db'`);
db.close();
if(fs.existsSync('uploads'))fs.cpSync('uploads',`${dir}/uploads`,{recursive:true});
console.log('Backup saved to',dir);
