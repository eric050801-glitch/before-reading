// 上網查書：先 Open Library，失敗再試 Google Books。
const TIMEOUT = 10000;

export class SearchError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

async function getJson(url, outer, limit = TIMEOUT) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, limit);
  const abort = () => ctrl.abort();
  outer.addEventListener('abort', abort);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new SearchError(res.status === 429 ? 'ratelimit' : 'http');
    return await res.json();
  } catch (e) {
    if (outer.aborted) throw new SearchError('cancelled');
    if (e instanceof SearchError) throw e;
    throw new SearchError(timedOut ? 'timeout' : navigator.onLine === false ? 'offline' : 'blocked');
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', abort);
  }
}

// 期刊最新文章：Crossref 允許瀏覽器直接查。更正啟事之類的不列
const NOISE = /^(author |publisher )?(correction|erratum|corrigendum|retraction|editorial board|issue information|table of contents|in this issue)/i;
// Crossref 忙的時候要十幾秒，所以等久一點，同一次開啟內查過就不再查
const articles = new Map();
export async function latestArticles(issn, signal) {
  if (articles.has(issn)) return articles.get(issn);
  const today = new Date().toISOString().slice(0, 10);
  const d = await getJson(`https://api.crossref.org/journals/${encodeURIComponent(issn)}/works?filter=type:journal-article,until-pub-date:${today}&sort=published&order=desc&rows=50&select=DOI,title,published,volume,issue`, signal, 30000);
  const decode = (s) => new DOMParser().parseFromString(s, 'text/html').documentElement.textContent ?? '';
  const items = (d.message?.items ?? []).map((x) => ({
    // 標題裡會夾 <i>、<sub> 之類的標記與 HTML 實體
    title: decode(String(x.title?.[0] ?? '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim(),
    date: (x.published?.['date-parts']?.[0] ?? []).map((n) => String(n).padStart(2, '0')).join('-'),
    volume: x.volume, issue: x.issue,
    url: x.DOI ? `https://doi.org/${String(x.DOI).split('/').map(encodeURIComponent).join('/')}` : '',
  })).filter((x) => x.title && x.url && !NOISE.test(x.title)).slice(0, 30);
  articles.set(issn, items);
  return items;
}

const LANGS = { chi: ['中文', 'zh'], zho: ['中文', 'zh'], zh: ['中文', 'zh'], eng: ['英文', 'en'], en: ['英文', 'en'], jpn: ['日文', 'ja'], ja: ['日文', 'ja'],
  fre: ['法文', 'fr'], fr: ['法文', 'fr'], ger: ['德文', 'de'], de: ['德文', 'de'], kor: ['韓文', 'ko'], ko: ['韓文', 'ko'], spa: ['西班牙文', 'es'], es: ['西班牙文', 'es'] };

function item(title, authors, year, langs, isbn) {
  // 多語版本時列表順序沒有意義，只有單一語言才採用
  const [language, languageCode] = (langs?.length === 1 && LANGS[String(langs[0]).split('-')[0]]) || ['', ''];
  return {
    title: String(title ?? ''), author: (Array.isArray(authors) ? authors.slice(0, 3) : []).join('、'),
    year: Number.isInteger(year) ? year : null, language, languageCode, isbn: String(isbn ?? ''),
  };
}

async function openLibrary(q, signal) {
  // Open Library 不收三個字以下的一般查詢，但中文書名常常只有兩個字，改成指定書名欄位就可以
  const text = [...q].length < 3 ? `title:"${q.replace(/["\\]/g, '')}"` : q;
  const d = await getJson(`https://openlibrary.org/search.json?q=${encodeURIComponent(text)}&limit=20&fields=key,title,author_name,first_publish_year,language,isbn`, signal);
  return { source: 'Open Library', items: (d.docs ?? []).map((x) => item(x.title, x.author_name, x.first_publish_year, x.language, x.isbn?.[0])).filter((x) => x.title) };
}

async function googleBooks(q, signal) {
  const d = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=20`, signal);
  return {
    source: 'Google Books',
    items: (d.items ?? []).map(({ volumeInfo: v = {} }) => item(v.title, v.authors, parseInt(v.publishedDate, 10), v.language ? [v.language] : [], v.industryIdentifiers?.[0]?.identifier)).filter((x) => x.title),
  };
}

export async function searchOnline(q, signal) {
  let first;
  try {
    first = await openLibrary(q, signal);
    if (first.items.length) return first;
  } catch (e) {
    if (e.kind === 'cancelled' || e.kind === 'offline') throw e;
    first = e;
  }
  // 查不到也換 Google Books 再試一次，它的中文書比較多
  try { return await googleBooks(q, signal); } catch (second) {
    if (second.kind === 'cancelled') throw second;
    if (!(first instanceof SearchError)) return first;
    // 任一邊是限流或逾時，比「被擋」更能說明狀況
    const kinds = [first.kind, second.kind];
    throw new SearchError(['ratelimit', 'timeout', 'offline', 'blocked', 'http'].find((k) => kinds.includes(k)));
  }
}
