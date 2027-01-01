import { catalog, searchBooks, loadLibraries, normalize } from '../data.js';
import * as store from '../store.js';
import { searchOnline } from '../online.js';
import { esc, bookRow, categoryOptions, libraryButton, libraryQuery, sortLibraries, closeIcon, DIFFICULTY } from '../ui.js';

// 返回時保留上次的查詢
const state = { q: '', lang: '', difficulty: '', cat: '', online: null };
let controller = null;

const MESSAGES = {
  offline: '目前沒有網路，無法上網查書。站內的書仍然可以搜尋。',
  timeout: '等了 10 秒沒有回應。網路可能太慢，或書目網站正忙，稍後再試。',
  ratelimit: '書目網站回覆查詢太頻繁（429）。過一兩分鐘再試。',
  blocked: '連線被這個瀏覽環境或網路擋下了，無法直接查詢。',
  http: '書目網站暫時出錯，稍後再試。',
};

// 榜單上的「查館藏」：帶著書名過來，只展開圖書館連結，不自動上網查
export function askLibrary({ title, author, original }) {
  controller?.abort();
  controller = null;
  Object.assign(state, { q: title, lang: '', difficulty: '', cat: '', online: { q: title, book: { title, author, originalTitle: original }, libraryOnly: true, scroll: true } });
}

const options = (entries, value, all) => [['', all], ...entries].map(([v, t]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(t)}</option>`).join('');
const sameBook = (a, b) => normalize(a.title) === normalize(b.title) && normalize(a.author) === normalize(b.author);
const CLOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

export function render(el, _id, ctx) {
  const pool = () => [...catalog.books, ...store.customBooks().map((c) => ({ ...c.outline, ...c }))];
  const books = pool();
  const langs = [...new Set(books.map((b) => b.language).filter(Boolean))];
  const cats = catalog.categories.filter((c) => books.some((b) => b.category === c.id));
  if (state.lang && !langs.includes(state.lang)) state.lang = '';
  if (state.cat && !cats.some((c) => c.id === state.cat || c.group === state.cat)) state.cat = '';
  el.innerHTML = `<div class="wrap narrow">
    <h1 class="page">找書</h1>
    <div class="search-box">
      <form role="search" id="search-form"><label class="sr" for="q">搜尋書名、作者或主題</label>
        <input id="q" class="field" type="search" placeholder="書名、作者或主題" autocomplete="off" enterkeyhint="search" aria-autocomplete="list" aria-controls="history" aria-expanded="false"></form>
      <section class="search-history" id="history" aria-label="搜尋紀錄" hidden></section>
    </div>
    <div class="filters">
      <label class="sr" for="f-lang">語言</label><select id="f-lang" data-f="lang">${options(langs.map((l) => [l, l]), state.lang, '語言')}</select>
      <label class="sr" for="f-diff">難度</label><select id="f-diff" data-f="difficulty">${options(Object.entries(DIFFICULTY), state.difficulty, '難度')}</select>
      <label class="sr" for="f-cat">分類</label><select id="f-cat" data-f="cat"><option value="">分類</option>${categoryOptions(cats, state.cat, true)}</select>
    </div>
    <p class="note" id="count" aria-live="polite"></p><ul class="rows" id="results"></ul>
    <section class="online"><h2>上網找更多書</h2><p class="note">查 Open Library 和 Google Books 的書目，找到後可以加進書單。</p>
      <button type="button" class="btn" id="go">上網找更多書</button><div id="online" aria-live="polite"></div></section></div>`;

  const box = el.querySelector('.search-box');
  const input = el.querySelector('#q');
  const historyEl = el.querySelector('#history');
  const out = el.querySelector('#online');
  input.value = state.q;
  let historyOpen = false;

  const drawHistory = () => {
    const all = store.searchHistory();
    const needle = normalize(input.value);
    const items = needle ? all.filter((q) => normalize(q).includes(needle)) : all;
    const show = historyOpen && items.length > 0;
    historyEl.hidden = !show;
    input.setAttribute('aria-expanded', String(show));
    if (!show) { historyEl.innerHTML = ''; return; }
    historyEl.innerHTML = `<div class="history-head">
      <span class="note">最近搜尋</span>
      <button type="button" class="link" data-act="clear-history">清除紀錄</button>
    </div>
    <ul class="history-list" role="listbox">${items.map((q) => `<li class="history-item">
      <button type="button" class="history-q" role="option" data-hq="${esc(q)}">${CLOCK_ICON}<span>${esc(q)}</span></button>
      <button type="button" class="history-del" data-hdel="${esc(q)}" aria-label="移除搜尋紀錄「${esc(q)}」" title="移除">${closeIcon}</button>
    </li>`).join('')}</ul>`;
  };

  const openHistory = () => { historyOpen = true; drawHistory(); };
  const closeHistory = () => { historyOpen = false; drawHistory(); };
  const remember = (q) => {
    store.addSearchHistory(q);
    if (historyOpen) drawHistory();
  };

  const local = () => {
    const found = searchBooks(pool(), state.q, state);
    el.querySelector('#count').textContent = found.length ? `站內 ${found.length} 本` : '站內沒有符合的書。換個關鍵字，或用下面的按鈕上網找。';
    el.querySelector('#results').innerHTML = found.map((b) => bookRow(b)).join('');
  };

  const drawOnline = async () => {
    const o = state.online;
    if (!o) { out.innerHTML = ''; return; }
    if (o.loading) { out.innerHTML = '<p class="note">查詢中…</p>'; return; }
    const libs = await loadLibraries();
    if (state.online !== o || ctx.stale()) return;
    const links = sortLibraries(libs ?? [], '').filter((l) => l.group !== 'fulltext').map((l) => libraryButton(l, libraryQuery(l, o.book ?? { title: o.q }))).join('');
    const elsewhere = (open) => (links ? `<details class="elsewhere"${open ? ' open' : ''}><summary>到圖書館或書店查「${esc(o.q)}」</summary><ul class="libs">${links}</ul></details>`
      : '<p class="note">圖書館連結清單暫時載不到，請直接到圖書館網站查詢。</p>');
    if (o.libraryOnly) {
      out.innerHTML = elsewhere(true);
      // 等路由捲回頂端之後再捲到連結
      if (o.scroll) setTimeout(() => out.scrollIntoView({ block: 'start' }));
      o.scroll = false;
      return;
    }
    if (o.error) { out.innerHTML = `<p class="warn">${MESSAGES[o.error] ?? MESSAGES.http}</p>${elsewhere(true)}`; return; }
    out.innerHTML = o.items.length
      ? `<p class="note">${esc(o.source)} 找到 ${o.items.length} 筆「${esc(o.q)}」</p><ul class="rows">${o.items.map((it, i) => {
        const have = store.customBooks().find((c) => sameBook(c, it));
        return `<li class="row plain"><span class="row-text"><span class="row-title serif">${esc(it.title)}</span>
          <span class="meta">${[it.author, it.year, it.language].filter(Boolean).map(esc).join('　')}</span></span>
          ${have ? `<a class="btn ghost" href="#book-${esc(have.id)}">查看</a>` : `<button type="button" class="btn ghost" data-add="${i}">加入書單</button>`}</li>`;
      }).join('')}</ul>${elsewhere(false)}`
      : `<p>線上書目沒有找到「${esc(o.q)}」。試試原文書名，或到「我的書單」手動新增。</p>${elsewhere(true)}`;
  };

  const run = async () => {
    const q = input.value.trim();
    if (!q) { input.focus(); out.innerHTML = '<p class="warn">先在上面的搜尋框輸入書名或作者。</p>'; return; }
    remember(q);
    closeHistory();
    controller?.abort();
    controller = new AbortController();
    const mine = controller;
    state.online = { q, loading: true };
    drawOnline();
    let next;
    try { next = { q, ...await searchOnline(q, mine.signal) }; } catch (e) { next = { q, error: e.kind ?? 'http' }; }
    if (mine !== controller) return;
    state.online = next;
    // 查詢途中離開頁面就只保留結果，回來再畫
    if (out.isConnected) drawOnline(); else if (location.hash === '#find') ctx.rerender();
  };

  drawHistory();
  local();
  drawOnline();
  input.onfocus = openHistory;
  input.onclick = openHistory;
  input.oninput = () => { state.q = input.value; local(); if (historyOpen) drawHistory(); };
  input.onkeydown = (e) => { if (e.key === 'Escape' && historyOpen) { e.preventDefault(); closeHistory(); } };
  historyEl.onmousedown = (e) => { if (e.target.closest('button')) e.preventDefault(); };
  document.addEventListener('pointerdown', (e) => { if (historyOpen && !box.contains(e.target)) closeHistory(); }, { signal: ctx.signal });
  document.addEventListener('focusin', (e) => { if (historyOpen && !box.contains(e.target)) closeHistory(); }, { signal: ctx.signal });
  el.querySelector('#search-form').onsubmit = (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (q) remember(q);
    closeHistory();
    input.blur();
  };
  el.onchange = (e) => { const f = e.target.dataset.f; if (f) { state[f] = e.target.value; local(); } };
  el.onclick = (e) => {
    if (e.target.closest('#results a') && state.q.trim()) remember(state.q);
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.hq !== undefined) {
      const q = t.dataset.hq;
      state.q = q;
      input.value = q;
      remember(q);
      closeHistory();
      input.blur();
      local();
      return;
    }
    if (t.dataset.hdel !== undefined) {
      store.removeSearchHistory(t.dataset.hdel);
      drawHistory();
      return;
    }
    if (t.dataset.act === 'clear-history') {
      const undo = store.clearSearchHistory();
      closeHistory();
      ctx.toast('已清除搜尋紀錄', () => { undo(); openHistory(); });
      return;
    }
    if (t.id === 'go') run();
    if (t.dataset.add !== undefined) {
      const book = store.addCustom(state.online.items[Number(t.dataset.add)]);
      if (!book) return;
      store.setStatus(book.id, 'want');
      drawOnline();
      local();
      ctx.toast(`已把《${book.title}》加入想讀`, () => { store.remove(book.id, { custom: true }); ctx.rerender(); });
    }
  };
}
