// Run once from the storefront folder: node set-recovery-key.mjs
// Lost the key? node set-recovery-key.mjs --replace
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync } from 'node:crypto';
import readline from 'node:readline/promises';

const db = new DatabaseSync('store.db');
db.exec('CREATE TABLE IF NOT EXISTS admin_key (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL)');
if (db.prepare('SELECT 1 FROM admin_key').get() && !process.argv.includes('--replace')) {
  console.log('A recovery key is already set. Change it in Admin > Store settings.');
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let key = (await rl.question('Type a 24-character key, or press Enter to generate one: ')).trim();
rl.close();
const generated = !key;
if (generated) key = randomBytes(18).toString('base64url');
if (!/^\S{24}$/.test(key) || new Set(key).size < 10) {
  console.log('The key needs exactly 24 characters, no spaces, with at least 10 different ones.');
  process.exit(1);
}
const salt = randomBytes(16).toString('hex');
db.prepare('INSERT OR REPLACE INTO admin_key(id,hash) VALUES(1,?)').run(`${salt}:${scryptSync(key, salt, 64).toString('hex')}`);
db.close();
console.log(generated ? `Your recovery key: ${key}\nWrite it down now. It cannot be shown again.` : 'Recovery key saved.');
