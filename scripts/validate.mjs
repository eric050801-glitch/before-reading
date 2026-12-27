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
    if (n < 50 || n > 240) warn(`chapters[${i}] outline ${n} 字`);
    if (!Array.isArray(c?.points) || c.points.length < 1 || c.points.length > 3) err(`chapters[${i}] points 應為 1–3 條`);
  });
  for (const r of list('related', 2, 5)) {
    if (r === id) err('related 指到自己');
    if (!known.has(r)) err(`related 不存在：${r}`);
  }
  for (const f of list('fullText', 0, 4)) if (!isText(f?.name) || !/^https:\/\//.test(f?.url ?? '')) err('fullText 要有 name 與 https 網址');
  if (b.fullText?.length && !b.publicDomain) err('非公有領域不可放 fullText');
  if (!['verified', 'partial', 'recalled'].includes(b.toc?.status)) err('toc.status 要是 verified、partial 或 recalled');
  if (b.toc?.edition !== undefined && !isText(b.toc.edition)) err('toc.edition 要是非空文字');
  if (['verified', 'partial'].includes(b.toc?.status) && !/^https?:\/\/\S+$/.test(b.toc?.source ?? '') && !isText(b.toc?.edition)) err('verified、partial 必須附來源網址，或寫明比對的是原書哪一版');

  const { originalTitle, authorOriginal, altTitles, fullText, toc, ...rest } = b;
  const prose = JSON.stringify({ ...rest, chapters: b.chapters?.map(({ originalTitle: _, ...c }) => c) });
  const bad = [...new Set([...prose].filter((ch) => SIMPLIFIED.test(ch)))];
  if (bad.length) warn(`疑似簡體字：${bad.join('')}`);
  const cliche = prose.match(/本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu);
  if (cliche) warn(`用語檢查：${[...new Set(cliche)].join('、')}`);
}

console.log(`檢查 ${ids.length} 本：${errors} 個錯誤，${warnings} 個提醒`);

// 榜單只在檢查全部時一起看，指定 id 時的行為不變
function checkLists() {
  let bad = 0;
  let notes = 0;
  const err = (where, m) => { bad++; console.log(`✗ ${where}: ${m}`); };
  const warn = (where, m) => { notes++; console.log(`! ${where}: ${m}`); };
  const file = path.join(root, 'data/lists.json');
  let lists;
  try { lists = read(file); } catch (e) { err('lists.json', `無法讀取：${e.message}`); return 1; }
  if (!Array.isArray(lists)) { err('lists.json', '最外層要是陣列'); return 1; }

  const seen = new Set();
  lists.forEach((l, n) => {
    const at = `lists/${l?.id ?? n}`;
    if (!/^[a-z0-9-]+$/.test(l?.id ?? '')) err(at, 'id 只能用小寫英數與連字號');
    if (seen.has(l?.id)) err(at, 'id 重複');
    seen.add(l?.id);
    for (const k of ['name', 'publisher', 'about', 'sourceName']) if (!isText(l?.[k])) err(at, `缺少 ${k}`);
    if (l?.year !== null && !Number.isInteger(l?.year)) err(at, 'year 要是整數或 null');
    if (!['ranking', 'award', 'recommendation', 'bestseller'].includes(l?.kind)) err(at, 'kind 要是 ranking、award、recommendation 或 bestseller');
    for (const k of ['ranked', 'complete']) if (typeof l?.[k] !== 'boolean') err(at, `${k} 要是 true/false`);
    if (l?.asOf !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(l.asOf)) err(at, 'asOf 要是 YYYY-MM-DD');
    if (!/^https:\/\/\S+$/.test(l?.source ?? '')) err(at, 'source 要是 https 網址');
    if (!Array.isArray(l?.items) || !l.items.length) { err(at, 'items 要是非空陣列'); return; }
    l.items.forEach((item, i) => {
      const where = `${at} items[${i}]`;
      for (const k of ['title', 'author']) if (!isText(item?.[k])) err(where, `缺少 ${k}`);
      const has = ['rank', 'year'].filter((k) => item?.[k] !== undefined);
      if (has.length > 1) err(where, 'rank 與 year 只能有一個');
      if (l.ranked && item?.rank === undefined) err(where, '有名次的榜單每一條都要有 rank');
      for (const k of has) if (!Number.isInteger(item[k])) err(where, `${k} 要是整數`);
      if (item?.rank !== undefined && l.ranked === false) err(where, 'ranked 為 false 的榜單不應有 rank');
      if (item?.id !== undefined && !known.has(item.id)) err(where, `id 不存在：${item.id}`);
    });

    // 原文書名與網址不檢查用字
    const prose = JSON.stringify([l.name, l.publisher, l.about, l.sourceName, l.items.map((i) => [i?.title, i?.author])]);
    const simplified = [...new Set([...prose].filter((ch) => SIMPLIFIED.test(ch)))];
    if (simplified.length) warn(at, `疑似簡體字：${simplified.join('')}`);
    const cliche = prose.match(/本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu);
    if (cliche) warn(at, `用語檢查：${[...new Set(cliche)].join('、')}`);
  });
  console.log(`檢查榜單 ${lists.length} 份：${bad} 個錯誤，${notes} 個提醒`);
  return bad;
}

// 期刊與導讀：欄位、網址、互相參照
function checkPeriodicals() {
  let bad = 0;
  const err = (where, m) => { bad++; console.log(`✗ ${where}: ${m}`); };
  const load = (name) => { try { return read(path.join(root, 'data', name)); } catch (e) { err(name, `無法讀取：${e.message}`); return []; } };
  const journals = load('journals.json');
  const digests = load('digests.json');
  const ids = new Set();
  const unique = (id, at) => { if (!/^[a-z0-9-]+$/.test(id ?? '')) err(at, 'id 只能用小寫英數與連字號'); if (ids.has(id)) err(at, 'id 重複'); ids.add(id); };
  const fields = ['general', 'physics', 'mind', 'compute', 'life', 'math', 'chem', 'money', 'society'];
  const https = /^https:\/\/\S+$/;
  const wording = (where, value) => {
    const text = JSON.stringify(value);
    const simplified = [...new Set([...text].filter((ch) => SIMPLIFIED.test(ch)))];
    if (simplified.length) console.log(`! ${where}: 疑似簡體字：${simplified.join('')}`);
    const cliche = text.match(/本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu);
    if (cliche) console.log(`! ${where}: 用語檢查：${[...new Set(cliche)].join('、')}`);
  };
  for (const j of journals) {
    const at = `journals/${j?.id}`;
    unique(j?.id, at);
    for (const k of ['name', 'publisher', 'language', 'frequency', 'access', 'about', 'read', 'caution']) if (!isText(j?.[k])) err(at, `缺少 ${k}`);
    if (!['tw', 'intl'].includes(j.place)) err(at, 'place 要是 tw 或 intl');
    if (!fields.includes(j.field)) err(at, `field 不存在：${j.field}`);
    if (!['journal', 'magazine', 'web', 'preprint', 'conference'].includes(j.kind)) err(at, `kind 不存在：${j.kind}`);
    if (![1, 2, 3].includes(j.level)) err(at, 'level 要是 1、2、3');
    if (j.since !== null && !Number.isInteger(j.since)) err(at, 'since 要是整數或 null');
    if (j.issn !== null && !/^\d{4}-\d{3}[\dX]$/.test(j.issn ?? '')) err(at, `issn 格式不對：${j.issn}`);
    for (const k of ['home', 'latest']) if (!https.test(j[k] ?? '')) err(at, `${k} 要是 https 網址`);
    wording(at, { ...j, original: '' });
  }
  for (const d of digests) {
    const at = `digests/${d?.id}`;
    unique(d?.id, at);
    for (const k of ['title', 'about']) if (!isText(d?.[k])) err(at, `缺少 ${k}`);
    if (d.month !== null && !/^\d{4}-\d{2}$/.test(d.month ?? '')) err(at, 'month 要是 YYYY-MM 或 null');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.asOf ?? '')) err(at, 'asOf 要是 YYYY-MM-DD');
    for (const id of d.journals ?? []) if (!journals.some((j) => j.id === id)) err(at, `期刊不存在：${id}`);
    if (!Array.isArray(d.items) || !d.items.length) { err(at, 'items 要是非空陣列'); continue; }
    d.items.forEach((p, i) => {
      for (const k of ['title', 'original', 'where', 'date', 'field', 'summary']) if (!isText(p?.[k])) err(`${at} items[${i}]`, `缺少 ${k}`);
      if (!https.test(p?.url ?? '')) err(`${at} items[${i}]`, 'url 要是 https 網址');
      wording(`${at} items[${i}]`, { ...p, original: '' });
    });
  }
  console.log(`檢查期刊 ${journals.length} 種、導讀 ${digests.length} 份：${bad} 個錯誤`);
  return bad;
}

// 檢查 Podcast 講稿與索引（支援中文 <id>.json 與英文 <id>.en.json）
function checkPodcasts() {
  let bad = 0;
  let notes = 0;
  const err = (where, m) => { bad++; console.log(`✗ ${where}: ${m}`); };
  const warn = (where, m) => { notes++; console.log(`! ${where}: ${m}`); };
  const pdir = path.join(root, 'data/podcasts');
  if (!fs.existsSync(pdir)) { console.log('檢查 Podcast 0 份：0 個錯誤，0 個提醒'); return 0; }
  const files = fs.readdirSync(pdir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  const seen = new Set();
  for (const name of files) {
    const isEn = name.endsWith('.en.json');
    const id = isEn ? name.slice(0, -8) : name.slice(0, -5);
    const lang = isEn ? 'en' : 'zh';
    const at = `podcasts/${id}[${lang}]`;
    let p;
    try { p = read(path.join(pdir, name)); } catch (e) { err(at, `JSON 無法解析：${e.message}`); continue; }
    seen.add(`${id}:${lang}`);
    if (p.id !== id) err(at, `id 與檔名不符（${p.id}）`);
    if (!allIds.has(id)) err(at, `找不到對應書籍：${id}`);
    if (isEn && p.lang !== 'en') err(at, '英文講稿須標記 lang: "en"');
    if (!isText(p.title)) err(at, '缺少 title');
    if (!['dialogue', 'monologue'].includes(p.format)) err(at, 'format 要是 dialogue 或 monologue');
    if (!Array.isArray(p.hosts) || !p.hosts.length || p.hosts.some((h) => !isText(h?.id) || !isText(h?.name))) {
      err(at, 'hosts 要是非空陣列，每項須含 id 與 name');
    }
    const hostIds = new Set((p.hosts ?? []).map((h) => h?.id));
    const provider = p.provider ?? 'script';
    if (!['script', 'notebooklm'].includes(provider)) err(at, `provider 要是 script 或 notebooklm（目前 ${p.provider}）`);
    const isNotebookLM = provider === 'notebooklm';
    if (isNotebookLM) {
      if (!/^https:\/\/\S+$/.test(p.audio ?? '')) err(at, 'notebooklm 講稿必須附有效的 https audio 網址');
      if (!Number.isInteger(p.durationSec) || p.durationSec <= 0) err(at, 'notebooklm 講稿 durationSec 須為正整數');
    } else {
      if (p.audio !== null && !/^https:\/\/\S+$/.test(p.audio ?? '')) err(at, 'audio 要是 null 或 https 網址');
      if (!Number.isInteger(p.durationSec) || p.durationSec < 0) err(at, 'durationSec 要是非負整數');
    }
    const minSections = isNotebookLM ? 0 : 2;
    if (!Array.isArray(p.sections) || p.sections.length < minSections || p.sections.length > 20) {
      err(at, `sections 應為 ${minSections}–20 段，目前 ${p.sections?.length ?? 0}`);
      continue;
    }
    let chars = 0;
    const texts = [p.title];
    p.sections.forEach((s, si) => {
      if (!isText(s?.title)) err(`${at} sections[${si}]`, '缺少 title');
      if (!Number.isInteger(s?.startSec) || s.startSec < 0) err(`${at} sections[${si}]`, 'startSec 要是非負整數');
      if (!Array.isArray(s?.lines) || !s.lines.length) { err(`${at} sections[${si}]`, 'lines 要是非空陣列'); return; }
      texts.push(s.title);
      chars += len(s.title);
      s.lines.forEach((l, li) => {
        if (!hostIds.has(l?.speaker)) err(`${at} sections[${si}].lines[${li}]`, `speaker 不在 hosts 中：${l?.speaker}`);
        if (!isText(l?.text)) err(`${at} sections[${si}].lines[${li}]`, '缺少 text');
        else { texts.push(l.text); chars += len(l.text); }
      });
    });
    const prose = texts.join(isEn ? ' ' : '\n');
    if (isEn) {
      if (!isNotebookLM) {
        const words = texts.slice(1).join(' ').trim().split(/\s+/).filter(Boolean).length;
        if (words < 1500) warn(at, `英文講稿合計 ${words} 字（words），偏短（建議 ≥ 1500 words）`);
      }
      const emoji = prose.match(/\p{Extended_Pictographic}/gu);
      if (emoji) warn(at, `用語檢查：${[...new Set(emoji)].join('、')}`);
    } else {
      if (!isNotebookLM && chars < 2400) warn(at, `講稿合計 ${chars} 字，偏短（建議 ≥ 2400 字）`);
      const simplified = [...new Set([...prose].filter((ch) => SIMPLIFIED.test(ch)))];
      if (simplified.length) warn(at, `疑似簡體字：${simplified.join('')}`);
      const cliche = prose.match(/本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu);
      if (cliche) warn(at, `用語檢查：${[...new Set(cliche)].join('、')}`);
    }
  }
  const indexFile = path.join(pdir, 'index.json');
  if (!fs.existsSync(indexFile)) {
    err('podcasts/index.json', '檔案不存在，請執行 npm run build:podcasts');
  } else {
    try {
      const idx = read(indexFile);
      const indexed = new Set();
      for (const [id, entry] of Object.entries(idx?.podcasts ?? {})) {
        if (entry && typeof entry === 'object' && ('zh' in entry || 'en' in entry)) {
          for (const l of Object.keys(entry)) indexed.add(`${id}:${l}`);
        } else {
          indexed.add(`${id}:zh`);
        }
      }
      for (const key of seen) if (!indexed.has(key)) err('podcasts/index.json', `缺少 ${key}`);
      for (const key of indexed) if (!seen.has(key)) err('podcasts/index.json', `多出不存在的 ${key}`);
    } catch (e) { err('podcasts/index.json', `無法讀取：${e.message}`); }
  }
  console.log(`檢查 Podcast ${files.length} 份：${bad} 個錯誤，${notes} 個提醒`);
  return bad;
}

const listErrors = process.argv.length > 2 ? 0 : checkLists() + checkPeriodicals() + checkPodcasts();
process.exit(errors || listErrors ? 1 : 0);
