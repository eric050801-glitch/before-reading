// 啟動、hash 路由、捲動位置還原、分頁列。
import { catalog, loadCatalog } from './data.js';
import * as store from './store.js';
import { fitSpines, toast, copyText } from './ui.js';
import { initPlayer } from './player.js';
import * as home from './views/home.js';
import * as book from './views/book.js';
import * as search from './views/search.js';
import * as mine from './views/mine.js';
import * as add from './views/add.js';
import * as lists from './views/lists.js';
import * as journals from './views/journals.js';

const views = { shelf: home, find: search, mine, add, lists, journals };
const DETAILS = { book, list: lists, journal: journals, digest: journals };
const main = document.getElementById('view');
const positions = new Map();
let current = { route: '', key: '' };
// history 不能用時的後備路由
let fallbackRoute = '';
let serial = 0;
let controller = null;
let depth = 0;
let themeSet = false;

const parse = () => {
  const name = fallbackRoute || location.hash.slice(1);
  return /^(book|list|journal|digest)-[a-zA-Z0-9-]+$/.test(name) || Object.hasOwn(views, name) ? name : 'shelf';
};
// 沙盒裡 history 可能不能用，全部包起來
const entry = () => { try { return history.state?.key ? history.state : null; } catch { return null; } };
const setEntry = (s) => { try { history.replaceState(s, ''); return true; } catch { return false; } };

function applySettings() {
  const { fontSize, theme } = store.settings();
  const root = document.documentElement;
  root.dataset.size = fontSize;
  // 「跟隨系統」時不動外層環境自己設的 data-theme
  if (theme !== 'system') { root.dataset.theme = theme; themeSet = true; }
  else if (themeSet) { delete root.dataset.theme; themeSet = false; }
}

function snapshot() {
  if (!current.key) return;
  const x = {};
  for (const el of main.querySelectorAll('[data-scroll]')) x[el.dataset.scroll] = el.scrollLeft;
  positions.set(current.key, { y: window.scrollY, x });
}

async function render({ restore = null } = {}) {
  const route = parse();
  const mineId = ++serial;
  controller?.abort();
  controller = new AbortController();
  const [, kind = '', id = ''] = route.match(/^(book|list|journal|digest)-(.+)$/) ?? [];
  const view = DETAILS[kind] ?? views[route];
  const box = document.createElement('div');
  box.className = `view view-${kind || route}`;
  const ctx = {
    signal: controller.signal,
    stale: () => mineId !== serial,
    fit: () => fitSpines(box),
    go,
    back: (to = 'shelf') => { if (depth > 0 && !fallbackRoute) history.back(); else go(to); },
    rerender: () => { snapshot(); render({ restore: positions.get(current.key) }); },
    toast,
    applySettings,
  };
  main.replaceChildren(box);
  if (!kind) document.title = { shelf: '讀前', find: '找書｜讀前', mine: '我的書單｜讀前', add: '新增書籍｜讀前', lists: '榜單｜讀前', journals: '期刊與雜誌｜讀前' }[route];
  // 榜單和期刊是從書架進去的
  const tab = kind === 'book' ? '' : kind || ['lists', 'journals'].includes(route) ? 'shelf' : route === 'add' ? 'mine' : route;
  for (const a of document.querySelectorAll('.tabbar a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  await view.render(box, id, ctx, kind);
  if (mineId !== serial) return;
  fitSpines(box);
  window.scrollTo(0, restore?.y ?? 0);
  for (const el of box.querySelectorAll('[data-scroll]')) el.scrollLeft = restore?.x?.[el.dataset.scroll] ?? 0;
}

function arrive() {
  const route = parse();
  let state = entry();
  if (route === current.route && state?.key === current.key) return;
  snapshot();
  let restore = null;
  if (state) {
    restore = positions.get(state.key) ?? null;
    depth = state.depth ?? 0;
  } else {
    depth = current.route ? depth + 1 : 0;
    state = { key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, depth };
    if (!setEntry(state)) { state.key = route; restore = /^(book|list|journal|digest)-/.test(route) ? null : positions.get(route) ?? null; }
  }
  current = { route, key: state.key };
  render({ restore });
}

function go(route, { replace = false } = {}) {
  if (replace) {
    try {
      history.replaceState(entry(), '', `#${route}`);
      fallbackRoute = '';
      current = { ...current, route };
      render();
      return;
    } catch { /* 改走一般導覽 */ }
  }
  if (parse() === route) { window.scrollTo(0, 0); return; }
  snapshot();
  fallbackRoute = '';
  try { location.hash = route; } catch { /* 下面會處理 */ }
  if (location.hash !== `#${route}`) { fallbackRoute = route; arrive(); }
}

// 站內連結自己處理：srcdoc iframe 裡直接點 #錨點 會跳去外層網址
document.addEventListener('click', (e) => {
  const copy = e.target.closest('a[data-copy]');
  if (copy) copyText(copy.dataset.copy, '書名已複製，到網站上貼上查詢');
  const a = e.target.closest('a[href^="#"]');
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  go(a.getAttribute('href').slice(1));
});
window.addEventListener('hashchange', arrive);
window.addEventListener('popstate', () => { fallbackRoute = ''; arrive(); });

function loadFonts() {
  // 由 JS 插入才不會擋住首次繪製；載不到就用系統明體
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=Iansui&family=Noto+Serif+TC:wght@700&display=swap';
  document.head.append(link);
  try { document.fonts.addEventListener('loadingdone', () => fitSpines()); } catch { /* 舊瀏覽器 */ }
}

function registerWorker() {
  try {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: 'cache-books', ids: catalog.books.map((b) => b.id) })).catch(() => {});
  } catch { /* 沙盒裡存取就會丟例外 */ }
}

async function start() {
  try { history.scrollRestoration = 'manual'; } catch { /* 不支援就算了 */ }
  store.load();
  applySettings();
  initPlayer();
  loadFonts();
  try { await loadCatalog(); } catch {
    main.innerHTML = '<div class="wrap empty"><p>書目載不下來。請確認網路後重新整理。</p><p><button type="button" class="btn" id="retry">再試一次</button></p></div>';
    main.querySelector('#retry').onclick = start;
    return;
  }
  arrive();
  registerWorker();
}

start();
