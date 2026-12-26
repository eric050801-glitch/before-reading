// 批次產生 15 分鐘雙人 Podcast 講稿（data/podcasts/<id>.json）。零相依，需 Node 20+。
// 用法：
//   GEMINI_API_KEY=... node scripts/expand-book-script.mjs --ids atomic-habits,on-liberty
//   OPENAI_API_KEY=... node scripts/expand-book-script.mjs --category brain --limit 5 --skip-existing
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const booksDir = path.join(root, 'data/books');
const outDir = path.join(root, 'data/podcasts');

const SIMPLIFIED = /[们这个说为会对时过还进现实发经从应关间问题种样学习体认识让给经济历变义门东车长马鸟鱼龙书乐买卖读写头见观觉语请论证调该谁谈议讨训记设访许诉词试话详误货质贵费资赏赛赶轻较轮输边达迁远连迟选遗释钱银错键锁镜闭闲闻阅队阳阴阶际陆险随难页顶项顺须顾预领频颗颜风飞饭饮馆验]/u;
const CLICHE = /本章探討|本書探討|深入剖析|帶領讀者|信息|視頻|軟件|網絡|質量管理|默認|\p{Extended_Pictographic}/gu;

const HOSTS = [
  { id: 'A', name: '小安', voice: 'zh-TW-HsiaoChenNeural' },
  { id: 'B', name: '小宇', voice: 'zh-TW-HsiaoYuNeural' },
];

function parseArgs(argv) {
  const opts = { ids: null, category: '', limit: 0, skipExisting: false, concurrency: 2, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ids') opts.ids = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--category') opts.category = argv[++i] ?? '';
    else if (a === '--limit') opts.limit = Number(argv[++i]) || 0;
    else if (a === '--skip-existing') opts.skipExisting = true;
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`未知參數：${a}`);
  }
  return opts;
}

function selectBooks(opts) {
  let ids = opts.ids ?? fs.readdirSync(booksDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  if (opts.category) {
    ids = ids.filter((id) => {
      const file = path.join(booksDir, `${id}.json`);
      if (!fs.existsSync(file)) return false;
      const b = JSON.parse(fs.readFileSync(file, 'utf8'));
      return b.category === opts.category;
    });
  }
  if (opts.skipExisting) ids = ids.filter((id) => !fs.existsSync(path.join(outDir, `${id}.json`)));
  if (opts.limit > 0) ids = ids.slice(0, opts.limit);
  return ids;
}

function buildPrompt(book) {
  return `請根據以下書籍資料，寫一份約 15 分鐘（繁體中文 3,300 到 4,200 字）的雙人 Podcast 說書講稿。

主持人：
- A：小安（活潑、善於提問與帶入日常情境）
- B：小宇（冷靜、善於拆解論證與點出研究限制）

節目名稱：「讀前說書」。

規則：
1. 只使用台灣繁體中文與台灣用語（資訊、品質、影片、程式、網路），全形標點，引號用「」或『』。
2. 嚴禁簡體字、emoji，以及空泛套話（本章探討、本書探討、深入剖析、帶領讀者、作者透過）。
3. 只能依據下面提供的書籍資料與已知事實撰寫，不要編造數字、實驗或書中未提及的章節細節。不要抄原書句子。
4. 結構分成 5 到 6 段（sections）：開場破題、核心框架、關鍵機制與案例、延伸應用或進階章節、爭議與限制、總結（適不適合借、怎麼讀）。
5. 只輸出一個合法的 JSON 物件，不要加任何說明文字：
{
  "sections": [
    {
      "title": "段落標題",
      "lines": [
        { "speaker": "A", "text": "自然口語台詞" },
        { "speaker": "B", "text": "自然口語台詞" }
      ]
    }
  ]
}

書籍資料：
${JSON.stringify({
    id: book.id,
    title: book.title,
    originalTitle: book.originalTitle,
    author: book.author,
    year: book.year,
    oneLiner: book.oneLiner,
    guide: book.guide,
    philosophy: book.philosophy,
    keyPoints: book.keyPoints,
    concepts: book.concepts,
    structureNote: book.structureNote,
    chapters: book.chapters,
    forWhom: book.forWhom,
    howToRead: book.howToRead,
    critique: book.critique,
    related: book.related,
    publicDomain: book.publicDomain,
  }, null, 2)}`;
}

async function callLLM(prompt) {
  if (process.env.GEMINI_API_KEY) {
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.7 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  }
  if (process.env.OPENAI_API_KEY) {
    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        temperature: 0.7,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return json.choices?.[0]?.message?.content ?? '';
  }
  throw new Error('請設定 GEMINI_API_KEY 或 OPENAI_API_KEY 環境變數');
}

function parseAndValidate(book, rawText) {
  const fence = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const src = (fence ? fence[1] : rawText).trim();
  const a = src.indexOf('{');
  const b = src.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('回覆找不到 JSON 物件');
  const parsed = JSON.parse(src.slice(a, b + 1));
  if (!Array.isArray(parsed.sections) || parsed.sections.length < 2 || parsed.sections.length > 20) {
    throw new Error('sections 數量不符（應為 2–20）');
  }
  const sections = parsed.sections.map((s, si) => {
    if (!s?.title?.trim()) throw new Error(`sections[${si}] 缺少 title`);
    if (!Array.isArray(s.lines) || !s.lines.length) throw new Error(`sections[${si}] lines 為空`);
    const lines = s.lines.map((l, li) => {
      if (!['A', 'B'].includes(l?.speaker)) throw new Error(`sections[${si}].lines[${li}] speaker 須為 A 或 B`);
      if (typeof l.text !== 'string' || !l.text.trim()) throw new Error(`sections[${si}].lines[${li}] text 為空`);
      return { speaker: l.speaker, text: l.text.trim() };
    });
    return { title: s.title.trim(), startSec: 0, lines };
  });
  const prose = sections.flatMap((s) => [s.title, ...s.lines.map((l) => l.text)]).join('');
  const simplified = [...new Set([...prose].filter((ch) => SIMPLIFIED.test(ch)))];
  if (simplified.length) throw new Error(`混入疑似簡體字：${simplified.join('')}`);
  const cliche = prose.match(CLICHE);
  if (cliche) throw new Error(`命中禁用詞或 emoji：${[...new Set(cliche)].join('、')}`);
  return {
    id: book.id,
    title: book.title,
    format: 'dialogue',
    hosts: HOSTS,
    audio: null,
    durationSec: 0,
    sections,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ids = selectBooks(opts);
  console.log(`準備處理 ${ids.length} 本${opts.dryRun ? '（dry-run）' : ''}`);
  if (opts.dryRun) {
    console.log(ids.join('\n'));
    return;
  }
  if (!ids.length) return;
  if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY) {
    throw new Error('請先設定 GEMINI_API_KEY 或 OPENAI_API_KEY');
  }
  fs.mkdirSync(outDir, { recursive: true });

  let ok = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      try {
        const book = JSON.parse(fs.readFileSync(path.join(booksDir, `${id}.json`), 'utf8'));
        const raw = await callLLM(buildPrompt(book));
        const script = parseAndValidate(book, raw);
        const chars = script.sections.reduce(
          (n, s) => n + [...s.title].length + s.lines.reduce((m, l) => m + [...l.text].length, 0),
          0,
        );
        fs.writeFileSync(path.join(outDir, `${id}.json`), `${JSON.stringify(script, null, 2)}\n`);
        ok++;
        console.log(`ok   ${id}（${script.sections.length} 段，${chars} 字）`);
      } catch (e) {
        failed++;
        console.error(`FAIL ${id}: ${e.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, ids.length) }, worker));
  execFileSync(process.execPath, [path.join(root, 'scripts/build-podcasts.mjs')], { stdio: 'inherit' });
  console.log(`完成：${ok} 成功，${failed} 失敗`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e.message); process.exit(1); });
