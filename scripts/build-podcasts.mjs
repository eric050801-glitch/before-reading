// 由 data/podcasts/*.json 產生 data/podcasts/index.json。內容沒變就不重寫檔案。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data/podcasts');
const out = path.join(dir, 'index.json');

fs.mkdirSync(dir, { recursive: true });

const podcasts = {};
let failed = 0;

const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.json') && f !== 'index.json')
  .sort();

for (const name of files) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const id = name.slice(0, -5);
    const chars = (p.sections ?? []).reduce(
      (sum, s) => sum + [...(s.title ?? '')].length + (s.lines ?? []).reduce((n, l) => n + [...(l.text ?? '')].length, 0),
      0,
    );
    podcasts[id] = {
      durationSec: Number.isInteger(p.durationSec) && p.durationSec >= 0 ? p.durationSec : 0,
      chars,
      audio: typeof p.audio === 'string' && /^https:\/\//.test(p.audio) ? p.audio : null,
      format: p.format ?? 'dialogue',
      hosts: (p.hosts ?? []).map((h) => h.name).filter(Boolean),
      sectionCount: (p.sections ?? []).length,
    };
  } catch (e) {
    failed++;
    console.error(`略過 ${name}：${e.message}`);
  }
}

const entries = Object.entries(podcasts).map(([id, v]) => `"${id}":${JSON.stringify(v)}`).join(',\n');
const generated = crypto.createHash('sha1').update(entries).digest('hex').slice(0, 12);
const text = `{"generated":"${generated}","podcasts":{\n${entries}\n}}\n`;

if (failed) {
  process.exitCode = 1;
} else if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== text) {
  fs.writeFileSync(out, text);
}
console.log(`data/podcasts/index.json：${files.length} 份`);
