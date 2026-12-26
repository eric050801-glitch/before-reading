// 載入 data/*.json 並快取、整理使用者貼上的大綱、站內搜尋。

// 單檔版（例如沒有 fetch 的沙盒）可以先把資料放在 globalThis.DUQIAN_DATA
const inline = () => globalThis.DUQIAN_DATA ?? {};
const cache = new Map();

async function getJson(path) {
  if (!cache.has(path)) {
    const p = fetch(path).then((r) => { if (!r.ok) throw new Error(`${path} ${r.status}`); return r.json(); });
    cache.set(path, p);
    p.catch(() => cache.delete(path));
  }
  return cache.get(path);
}

export const catalog = { books: [], byId: new Map(), categories: [] };

export async function loadCatalog() {
  const [index, categories] = await Promise.all([
    inline().index ?? getJson('data/index.json'),
    inline().categories ?? getJson('data/categories.json'),
  ]);
  catalog.books = index.books;
  catalog.byId = new Map(index.books.map((b) => [b.id, b]));
  catalog.categories = categories;
}

export const category = (id) => catalog.categories.find((c) => c.id === id) ?? { id: '', name: '未分類' };

// 四十多類全列出來太長，分成八組。選組名等於選組內全部；順序就是畫面順序
export const GROUPS = { mind: '心理與腦', compute: '電腦與 AI', phys: '物理', stem: '數理與科學', humanities: '人文與社會', money: '經濟與商業', fiction: '小說', life: '生活' };
export const inCategory = (b, id) => !id || b.category === id || (id in GROUPS && category(b.category).group === id);

export async function loadBook(id) {
  return inline().books?.[id] ?? getJson(`data/books/${encodeURIComponent(id)}.json`);
}

export async function loadLibraries() {
  try {
    const list = inline().libraries ?? await getJson('data/libraries.json');
    return Array.isArray(list) ? list.filter((l) => l && typeof l.name === 'string') : null;
  } catch { return null; }
}

const LIST_ID = /^[a-z0-9-]+$/i;

// 榜單只有榜單頁和書籍頁用得到，不放進啟動流程；載不到回 null，下次再試
export async function loadLists() {
  try {
    const lists = inline().lists ?? await getJson('data/lists.json');
    if (!Array.isArray(lists)) return null;
    return lists.filter((l) => l && LIST_ID.test(l.id ?? '') && typeof l.name === 'string' && Array.isArray(l.items))
      .map((l) => ({ ...l, items: l.items.filter((i) => i && typeof i.title === 'string' && i.title.trim()) }));
  } catch { return null; }
}

// 期刊和導讀只有期刊頁用得到，載不到回 null
async function loadArray(name, path, ok) {
  try {
    const rows = inline()[name] ?? await getJson(path);
    return Array.isArray(rows) ? rows.filter((r) => r && LIST_ID.test(r.id ?? '') && ok(r)) : null;
  } catch { return null; }
}
export const loadJournals = () => loadArray('journals', 'data/journals.json', (j) => typeof j.name === 'string');
export const loadDigests = () => loadArray('digests', 'data/digests.json', (d) => typeof d.title === 'string' && Array.isArray(d.items));

// Podcast 講稿索引與單本講稿（只有收錄在索引裡的書才會去抓，避免多餘 404）
export async function loadPodcastIndex() {
  try {
    const idx = inline().podcastIndex ?? await getJson('data/podcasts/index.json');
    return idx && typeof idx.podcasts === 'object' ? idx : null;
  } catch { return null; }
}
export async function loadPodcast(id, lang = 'zh') {
  try {
    const file = lang === 'en' ? `${encodeURIComponent(id)}.en.json` : `${encodeURIComponent(id)}.json`;
    const cacheKey = lang === 'en' ? `${id}.en` : id;
    return inline().podcasts?.[cacheKey] ?? await getJson(`data/podcasts/${file}`);
  } catch { return null; }
}
export function podcastMeta(index, id, lang = 'zh') {
  const entry = index?.podcasts?.[id];
  if (!entry || typeof entry !== 'object') return null;
  if ('zh' in entry || 'en' in entry) return entry[lang] ?? null;
  return lang === 'zh' && entry.format ? entry : null;
}

export function normalize(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/[\s\p{P}\p{S}]/gu, '');
}

export function searchBooks(books, q, { lang = '', difficulty = '', cat = '' } = {}) {
  const needle = normalize(q);
  return books.filter((b) => {
    if (lang && b.language !== lang) return false;
    if (difficulty && String(b.difficulty) !== difficulty) return false;
    if (!inCategory(b, cat)) return false;
    if (!needle) return true;
    // 欄位之間用換行隔開，避免跨欄位誤中
    return [b.title, ...(b.altTitles ?? []), b.originalTitle, b.author, b.authorOriginal, ...(b.tags ?? []), b.oneLiner]
      .map(normalize).join('\n').includes(needle);
  });
}

// 把貼上或匯入的大綱整理成固定形狀；errors 會指出是哪個欄位
export function sanitizeOutline(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['最外層要是一個 JSON 物件 { … }'], book: null };
  const text = (v, field, required = false) => {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (required || (v !== undefined && v !== null && typeof v !== 'string')) errors.push(`${field} 要是非空的文字`);
    return '';
  };
  const list = (v, field, required, fn) => {
    if (v === undefined || v === null) { if (required) errors.push(`缺少 ${field}（要是陣列）`); return []; }
    if (!Array.isArray(v) || (required && !v.length)) { errors.push(`${field} 要是${required ? '非空的' : ''}陣列`); return []; }
    return v.slice(0, 200).map((x, i) => fn(x ?? {}, `${field}[${i}]`));
  };
  const strings = (v, field, required) => list(v, field, required, (x, f) => text(x, f, true));
  const book = {
    oneLiner: text(raw.oneLiner, 'oneLiner', true),
    guide: strings(raw.guide, 'guide', true),
    philosophy: strings(raw.philosophy, 'philosophy'),
    keyPoints: list(raw.keyPoints, 'keyPoints', true, (k, f) => ({ title: text(k.title, `${f}.title`, true), text: text(k.text, `${f}.text`, true) })),
    concepts: list(raw.concepts, 'concepts', false, (k, f) => ({ term: text(k.term, `${f}.term`, true), text: text(k.text, `${f}.text`, true) })),
    chapters: list(raw.chapters, 'chapters', true, (c, f) => ({
      no: text(c.no, `${f}.no`), title: text(c.title, `${f}.title`, true), originalTitle: text(c.originalTitle, `${f}.originalTitle`),
      part: text(c.part, `${f}.part`), outline: text(c.outline, `${f}.outline`, true), points: strings(c.points, `${f}.points`),
    })),
    grouped: raw.grouped === true,
    spoiler: raw.spoiler === true,
  };
  for (const k of ['originalTitle', 'authorOriginal', 'structureNote', 'chapterUnit', 'forWhom', 'howToRead', 'critique']) book[k] = text(raw[k], k);
  if ([1, 2, 3].includes(raw.difficulty)) book.difficulty = raw.difficulty;
  else if (raw.difficulty !== undefined) errors.push('difficulty 要是 1、2 或 3');
  const status = raw.toc?.status ?? 'recalled';
  if (!['verified', 'partial', 'recalled'].includes(status)) errors.push('toc.status 要是 verified、partial 或 recalled');
  book.toc = { status, source: typeof raw.toc?.source === 'string' ? raw.toc.source : null };
  return { errors, book: errors.length ? null : book };
}

export function parsePasted(input) {
  let s = String(input).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) return { errors: ['找不到 JSON 物件，請把 AI 回覆的 { … } 整段貼上'], book: null };
  try { return sanitizeOutline(JSON.parse(s.slice(a, b + 1))); }
  catch (e) { return { errors: [`JSON 格式錯誤：${e.message}`], book: null }; }
}
