// 由 data/podcasts/*.json（含 *.en.json）產生決定性的 data/podcasts/index.json。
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
    const isEn = name.endsWith('.en.json');
    const id = isEn ? name.slice(0, -8) : name.slice(0, -5);
    const lang = isEn ? 'en' : 'zh';
    const joined = (p.sections ?? []).map((s) => `${s.title ?? ''} ${(s.lines ?? []).map((l) => l.text ?? '').join(' ')}`).join(' ');
    const chars = (p.sections ?? []).reduce(
      (sum, s) => sum + [...(s.title ?? '')].length + (s.lines ?? []).reduce((n, l) => n + [...(l.text ?? '')].length, 0),
      0,
    );
    const words = joined.trim() ? joined.trim().split(/\s+/).length : 0;
    if (!podcasts[id]) podcasts[id] = {};
    podcasts[id][lang] = {
      durationSec: Number.isInteger(p.durationSec) && p.durationSec >= 0 ? p.durationSec : 0,
      chars,
      words,
      audio: typeof p.audio === 'string' && /^https:\/\//.test(p.audio) ? p.audio : null,
      format: p.format ?? 'dialogue',
      provider: p.provider ?? 'script',
      hosts: (p.hosts ?? []).map((h) => h.name).filter(Boolean),
      sectionCount: (p.sections ?? []).length,
    };
  } catch (e) {
    failed++;
    console.error(`略過 ${name}：${e.message}`);
  }
}

const sortedIds = Object.keys(podcasts).sort();
const entries = sortedIds.map((id) => {
  const langs = ['zh', 'en'].filter((l) => podcasts[id][l]);
  const inner = langs.map((l) => `"${l}":${JSON.stringify(podcasts[id][l])}`).join(',');
  return `"${id}":{${inner}}`;
}).join(',\n');

const generated = crypto.createHash('sha1').update(entries).digest('hex').slice(0, 12);
const text = `{"generated":"${generated}","podcasts":{\n${entries}\n}}\n`;

if (failed) {
  process.exitCode = 1;
} else if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== text) {
  fs.writeFileSync(out, text);
}
console.log(`data/podcasts/index.json：${sortedIds.length} 本，共 ${files.length} 份講稿`);
