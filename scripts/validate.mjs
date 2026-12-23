// 檢查書籍資料格式。用法：node scripts/validate.mjs [id ...]（不給 id 就檢查全部）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data/books');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const categories = new Set(read(path.join(root, 'data/categories.json')).map((c) => c.id));
const allIds = new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
// 撰寫期間 related 可能指向還沒寫好的書；給 PLAN 環境變數就用分派表當作合法 id
const known = process.env.PLAN ? new Set(read(process.env.PLAN).map((p) => p.id)) : allIds;
const ids = process.argv.slice(2).length ? process.argv.slice(2) : [...allIds].sort();

// 只存在於簡體的常用字；出現就代表混入簡體
const SIMPLIFIED = /[们这个说为会对时过还进现实发经从应关间问题种样学习体认识让给经济历变义门东车长马鸟鱼龙书乐买卖读写头见观觉语请论证调该谁谈议讨训记设访许诉词试话详误货质贵费资赏赛赶轻较轮输边达迁远连迟选遗释钱银错键锁镜闭闲闻阅队阳阴阶际陆险随难页顶项顺须顾预领频颗颜风飞饭饮馆验]/u;
const len = (s) => [...(s ?? '')].length;
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

let errors = 0;
let warnings = 0;

for (const id of ids) {
  const err = (m) => { errors++; console.log(`✗ ${id}: ${m}`); };
  const warn = (m) => { warnings++; console.log(`! ${id}: ${m}`); };
  const file = path.join(dir, `${id}.json`);
  if (!fs.existsSync(file)) { err('檔案不存在'); continue; }
  let b;
  try { b = read(file); } catch (e) { err(`JSON 無法解析：${e.message}`); continue; }

  if (b.id !== id) err(`id 與檔名不符（${b.id}）`);
  for (const k of ['title', 'author', 'language', 'languageCode', 'oneLiner', 'structureNote', 'chapterUnit', 'forWhom', 'howToRead', 'critique'])
    if (!isText(b[k])) err(`缺少 ${k}`);
  if (!Number.isInteger(b.year)) err('year 必須是整數');
  if (!categories.has(b.category)) err(`category 不存在：${b.category}`);
  if (b.classNo !== null && !/^\d{3}$/.test(b.classNo ?? '')) err('classNo 要是三位數字串或 null');
  if (![1, 2, 3].includes(b.difficulty)) err('difficulty 要是 1、2、3');
  if (len(b.oneLiner) > 45) warn(`oneLiner ${len(b.oneLiner)} 字，偏長`);
  for (const k of ['grouped', 'publicDomain', 'spoiler']) if (typeof b[k] !== 'boolean') err(`${k} 要是 true/false`);

  const list = (k, min, max) => {
    if (!Array.isArray(b[k])) { err(`${k} 要是陣列`); return []; }
    if (b[k].length < min || b[k].length > max) err(`${k} 有 ${b[k].length} 條，應為 ${min}–${max}`);
    return b[k];
  };
  list('tags', 3, 6);
  const total = (a) => a.reduce((n, s) => n + len(s), 0);
  const g = total(list('guide', 3, 4)); if (g < 240 || g > 560) warn(`guide 合計 ${g} 字`);
  const p = total(list('philosophy', 2, 3)); if (p < 100 || p > 340) warn(`philosophy 合計 ${p} 字`);
  for (const k of list('keyPoints', 5, 8)) if (!isText(k?.title) || !isText(k?.text)) err('keyPoints 缺 title 或 text');
  for (const k of list('concepts', 3, 6)) if (!isText(k?.term) || !isText(k?.text)) err('concepts 缺 term 或 text');
  list('chapters', 2, 45).forEach((c, i) => {
    if (!isText(c?.no) || !isText(c?.title) || !isText(c?.outline)) err(`chapters[${i}] 缺 no、title 或 outline`);
    const n = len(c?.outline);
    if (n < 70 || n > 240) warn(`chapters[${i}] outline ${n} 字`);
    if (!Array.isArray(c?.points) || c.points.length < 1 || c.points.length > 3) err(`chapters[${i}] points 應為 1–3 條`);
  });
  for (const r of list('related', 2, 5)) {
    if (r === id) err('related 指到自己');
    if (!known.has(r)) err(`related 不存在：${r}`);
  }
  for (const f of list('fullText', 0, 4)) if (!isText(f?.name) || !/^https:\/\//.test(f?.url ?? '')) err('fullText 要有 name 與 https 網址');
  if (b.fullText?.length && !b.publicDomain) err('非公有領域不可放 fullText');
  if (!['verified', 'partial', 'recalled'].includes(b.toc?.status)) err('toc.status 要是 verified、partial 或 recalled');
  if (['verified', 'partial'].includes(b.toc?.status) && !/^https?:\/\//.test(b.toc?.source ?? '')) err('verified、partial 必須附來源網址');

  const { originalTitle, authorOriginal, altTitles, fullText, toc, ...rest } = b;
  const prose = JSON.stringify({ ...rest, chapters: b.chapters?.map(({ originalTitle: _, ...c }) => c) });
  const bad = [...new Set([...prose].filter((ch) => SIMPLIFIED.test(ch)))];
  if (bad.length) warn(`疑似簡體字：${bad.join('')}`);
  const cliche = prose.match(/本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu);
  if (cliche) warn(`用語檢查：${[...new Set(cliche)].join('、')}`);
}

console.log(`檢查 ${ids.length} 本：${errors} 個錯誤，${warnings} 個提醒`);
process.exit(errors ? 1 : 0);
