import { catalog, loadLibraries } from '../data.js';
import * as store from '../store.js';
import { esc, bookRow, copyOrShow, toast, stamp, closeIcon } from '../ui.js';

let panel = '';
// 展開過哪些位置；重畫後維持原樣
const openPlaces = new Set();

const lookup = (id) => {
  const c = store.customBook(id);
  return c ? { ...c.outline, ...c } : catalog.byId.get(id);
};

function row(b) {
  const total = b.chapters?.length ?? b.chapterCount ?? 0;
  const n = store.readChapters(b.id).filter((i) => i < total).length;
  const foot = `<span class="row-foot">${total ? `<progress max="${total}" value="${n}" aria-label="章節進度"></progress><span class="meta">已讀 ${n}／${total}</span>` : '<span class="meta">尚無大綱</span>'}</span>`;
  const side = `<span class="row-side">${store.statusOf(b.id) === 'done' ? stamp() : ''}
    <button type="button" class="icon-btn" data-remove="${esc(b.id)}" aria-label="移除《${esc(b.title)}》" title="移除">${closeIcon}</button></span>`;
  return bookRow({ ...b, oneLiner: '' }, side, foot);
}

function ownedRow(b) {
  const o = store.ownedOf(b.id);
  const extra = `<div class="owned">${o.why ? `<p>${esc(o.why)}</p>` : ''}<p class="meta"><span>${esc([store.STATUSES[store.statusOf(b.id)], o.copy].filter(Boolean).join('　'))}</span>
    <button type="button" class="icon-btn" data-disown="${esc(b.id)}" aria-label="從手邊有的書移除《${esc(b.title)}》" title="移除">${closeIcon}</button></p></div>`;
  return bookRow(b, extra);
}

// 「物理書籍／電磁學」：最後一層放大，上層縮小跟在後面
function placeName(p) {
  const i = p.lastIndexOf('／');
  return i < 1 ? `<span class="serif">${esc(p)}</span>` : `<span class="serif">${esc(p.slice(i + 1))}</span><small>${esc(p.slice(0, i))}</small>`;
}

// 依位置分組，順序照匯入時的順序
function ownedSection() {
  const books = store.ownedIds().map(lookup).filter(Boolean);
  if (!books.length) return '';
  const places = new Map();
  for (const b of books) {
    const p = store.ownedOf(b.id).place || '其他';
    places.set(p, [...(places.get(p) ?? []), b]);
  }
  return `<section class="group" id="owned"><h2>手邊有的書<small>${books.length} 本</small></h2>
    <p class="note">已經在你電腦或書櫃裡，不用去借。每本附上先讀後讀的說明。</p>
    <div class="card">${[...places].map(([p, list]) => `<details class="place" data-place="${esc(p)}"${openPlaces.has(p) ? ' open' : ''}><summary>${placeName(p)}<small>${list.length} 本</small></summary>
      <ul class="rows noted">${list.map(ownedRow).join('')}</ul></details>`).join('')}</div></section>`;
}

const libraryText = (books) => books.map((b, i) => `${i + 1}. ${b.title}／${b.author || '作者不詳'}${b.classNo ? `／分類號 ${b.classNo}` : ''}`).join('\n');
const radio = (name, value, label, current) => `<label class="opt"><input type="radio" name="${name}" value="${value}"${current === value ? ' checked' : ''}><span>${label}</span></label>`;
const HINTS = { want: '看到有興趣的書，按「想讀」就會放在這裡。', reading: '借到書之後，把它標成「在讀」。', done: '讀完的書會蓋上朱印。' };

export function render(el, _id, ctx) {
  const groups = Object.entries(store.STATUSES).map(([k, label]) => [k, label, store.listIds(k).map(lookup).filter(Boolean)]);
  const loose = store.customBooks().filter((c) => !store.statusOf(c.id));
  const want = groups[0][2];
  const total = groups.reduce((n, g) => n + g[2].length, 0);
  const owned = ownedSection();
  const s = store.settings();

  el.innerHTML = `<div class="wrap narrow">
    <h1 class="page">我的書單</h1>
    ${store.isPersistent() ? '' : '<p class="warn">這個環境無法儲存資料，關閉頁面後書單會消失。離開前請先匯出。</p>'}
    ${total || owned ? '' : '<div class="empty"><p>書單還是空的。到書架挑一本，在書籍頁按「想讀」。</p><p><a class="btn" href="#shelf">去書架挑書</a></p></div>'}
    <div class="toolbar"><button type="button" class="btn" data-panel="library">要去圖書館</button><a class="btn ghost" href="#add">手動新增一本書</a></div>
    <div id="library"></div>
    ${total ? groups.map(([k, label, books]) => `<section class="group"><h2>${label}<small>${books.length} 本</small></h2>
      ${books.length ? `<ul class="rows">${books.map(row).join('')}</ul>` : `<p class="note">${HINTS[k]}</p>`}</section>`).join('') : ''}
    ${owned}
    ${loose.length ? `<section class="group"><h2>自己加的書（未排入書單）<small>${loose.length} 本</small></h2><ul class="rows">${loose.map((c) => bookRow({ ...c.outline, ...c, oneLiner: '' }, `<button type="button" class="link" data-delete="${esc(c.id)}" aria-label="刪除《${esc(c.title)}》">刪除</button>`)).join('')}</ul></section>` : ''}

    <section class="group"><h2>備份</h2><p class="note">匯出包含書單、章節進度、筆記、手邊有的書和自己加的書。匯入是合併，不會清掉現有資料。</p>
      <div class="toolbar"><button type="button" class="btn ghost" data-panel="export">匯出</button><button type="button" class="btn ghost" data-panel="import">匯入</button></div>
      <div id="backup"></div></section>

    <section class="group"><h2>設定</h2>
      <fieldset><legend>文字大小</legend>${radio('fontSize', 'small', '小', s.fontSize)}${radio('fontSize', 'normal', '標準', s.fontSize)}${radio('fontSize', 'large', '大', s.fontSize)}</fieldset>
      <fieldset><legend>外觀</legend>${radio('theme', 'system', '跟隨系統', s.theme)}${radio('theme', 'light', '淺色', s.theme)}${radio('theme', 'dark', '深色', s.theme)}</fieldset>
      <fieldset id="favorites" hidden></fieldset></section></div>`;

  const libBox = el.querySelector('#library');
  const backup = el.querySelector('#backup');

  loadLibraries().then((libs) => {
    const box = el.querySelector('#favorites');
    const items = (libs ?? []).filter((l) => l.group === 'library' || l.group === 'ebook');
    if (!items.length) return;
    box.hidden = false;
    box.innerHTML = `<legend>常用圖書館（借閱分頁排最前面）</legend>${items.map((l) => `<label class="opt"><input type="checkbox" data-fav="${esc(l.id)}"${s.favorites.includes(l.id) ? ' checked' : ''}><span>${esc(l.name)}</span></label>`).join('')}`;
  });

  const drawPanel = () => {
    libBox.innerHTML = '';
    backup.innerHTML = '';
    if (panel === 'library') {
      libBox.innerHTML = want.length
        ? `<div class="box"><p>想讀的 ${want.length} 本，帶著這份清單去圖書館：</p><pre></pre><button type="button" class="btn" data-act="copy-list">複製清單</button><div class="fallback"></div></div>`
        : '<div class="box"><p>想讀清單是空的。先在書籍頁按「想讀」，這裡就會整理出書名、作者和分類號。</p></div>';
      const pre = libBox.querySelector('pre');
      if (pre) pre.textContent = libraryText(want);
    }
    if (panel === 'export') {
      backup.innerHTML = `<div class="box"><button type="button" class="btn" data-act="copy-export">複製到剪貼簿</button>
        <button type="button" class="btn ghost" data-act="download">下載 JSON 檔</button><div class="fallback"></div></div>`;
    }
    if (panel === 'import') {
      backup.innerHTML = `<form class="box"><label for="import-text">貼上匯出的內容</label><textarea id="import-text" class="field" rows="6"></textarea>
        <label for="import-file">或選擇檔案</label><input id="import-file" type="file" accept=".json,application/json">
        <ul class="errors" role="alert"></ul><button class="btn">合併匯入</button></form>`;
    }
  };
  drawPanel();
  for (const d of el.querySelectorAll('.place')) d.ontoggle = () => { if (d.open) openPlaces.add(d.dataset.place); else openPlaces.delete(d.dataset.place); };

  el.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const { act, remove, delete: del, disown } = t.dataset;
    if (t.dataset.panel) { panel = panel === t.dataset.panel ? '' : t.dataset.panel; drawPanel(); }
    if (remove || del) {
      const title = lookup(remove || del)?.title ?? '';
      const undo = store.remove(remove || del, { custom: !!del });
      ctx.rerender();
      toast(`已${del ? '刪除' : '移除'}《${title}》`, () => { undo(); ctx.rerender(); });
    }
    if (disown) {
      const undo = store.disown(disown);
      ctx.rerender();
      toast(`《${lookup(disown)?.title ?? ''}》已從手邊有的書移除`, () => { undo(); ctx.rerender(); });
    }
    if (act === 'copy-list') copyOrShow(libraryText(want), libBox.querySelector('.fallback'), '清單已複製');
    if (act === 'copy-export') copyOrShow(store.exportText(), backup.querySelector('.fallback'), '已複製匯出內容');
    if (act === 'download') {
      const url = URL.createObjectURL(new Blob([store.exportText()], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `duqian-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('若沒有出現下載，請改用「複製到剪貼簿」');
    }
  };
  el.onchange = async (e) => {
    const { name, value, id, checked, dataset, files } = e.target;
    if (name === 'fontSize' || name === 'theme') { store.setSetting(name, value); ctx.applySettings(); }
    if (dataset.fav) {
      const fav = store.settings().favorites.filter((x) => x !== dataset.fav);
      store.setSetting('favorites', checked ? [...fav, dataset.fav] : fav);
    }
    if (id === 'import-file' && files[0]) {
      try { backup.querySelector('textarea').value = await files[0].text(); }
      catch { toast('讀不到這個檔案'); }
    }
  };
  el.onsubmit = (e) => {
    e.preventDefault();
    try {
      const r = store.importText(backup.querySelector('textarea').value);
      panel = '';
      ctx.applySettings();
      ctx.rerender();
      toast(`匯入完成：書單 ${r.books} 本、手邊有的書 ${r.owned} 本、筆記 ${r.notes} 則、自訂書 ${r.custom} 本`);
    } catch (err) {
      backup.querySelector('.errors').innerHTML = `<li>${esc(err.message)}</li>`;
    }
  };
}
