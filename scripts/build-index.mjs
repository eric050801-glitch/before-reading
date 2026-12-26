// 由 data/books/*.json 產生 data/index.json。內容沒變就不重寫檔案。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data/books');
const out = path.join(root, 'data/index.json');
const order = JSON.parse(fs.readFileSync(path.join(root, 'data/categories.json'), 'utf8')).map((c) => c.id);
const rank = (c) => { const i = order.indexOf(c); return i < 0 ? order.length : i; };
const FIELDS = ['id', 'title', 'altTitles', 'originalTitle', 'author', 'authorOriginal', 'year', 'yearLabel', 'language',
  'languageCode', 'category', 'classNo', 'tags', 'difficulty', 'oneLiner', 'chapterCount', 'chapterUnit', 'publicDomain', 'spoiler'];

const books = [];
let failed = 0;
for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    b.chapterCount = b.chapters.length;
    books.push(Object.fromEntries(FIELDS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]])));
  } catch (e) {
    failed++;
    console.error(`略過 ${name}：${e.message}`);
  }
}
books.sort((a, b) => rank(a.category) - rank(b.category) || (a.id < b.id ? -1 : 1));

const lines = books.map((b) => JSON.stringify(b)).join(',\n');
const generated = crypto.createHash('sha1').update(lines).digest('hex').slice(0, 12);
const text = `{"generated":"${generated}","books":[\n${lines}\n]}\n`;
if (failed) { process.exitCode = 1; }
else if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== text) fs.writeFileSync(out, text);
console.log(`data/index.json：${books.length} 本`);
