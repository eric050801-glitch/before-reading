// 上網查書：先 Open Library，失敗再試 Google Books。
const TIMEOUT = 10000;

export class SearchError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

async function getJson(url, outer) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, TIMEOUT);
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

export async function searchOnline(q, signal) {
  const query = encodeURIComponent(q);
  try {
    const d = await getJson(`https://openlibrary.org/search.json?q=${query}&limit=20&fields=key,title,author_name,first_publish_year,language,cover_i,isbn,edition_count,subject`, signal);
    return { source: 'Open Library', items: (d.docs ?? []).map((x) => item(x.title, x.author_name, x.first_publish_year, x.language, x.isbn?.[0])).filter((x) => x.title) };
  } catch (first) {
    if (first.kind === 'cancelled' || first.kind === 'offline') throw first;
    try {
      const d = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${query}&maxResults=20`, signal);
      return {
        source: 'Google Books',
        items: (d.items ?? []).map(({ volumeInfo: v = {} }) => item(v.title, v.authors, parseInt(v.publishedDate, 10), v.language ? [v.language] : [], v.industryIdentifiers?.[0]?.identifier)).filter((x) => x.title),
      };
    } catch (second) {
      if (second.kind === 'cancelled') throw second;
      // 任一邊是限流或逾時，比「被擋」更能說明狀況
      const kinds = [first.kind, second.kind];
      throw new SearchError(['ratelimit', 'timeout', 'offline', 'blocked', 'http'].find((k) => kinds.includes(k)));
    }
  }
}
