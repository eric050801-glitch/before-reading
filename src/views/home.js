import { catalog, category, GROUPS, inCategory } from '../data.js';
import * as store from '../store.js';
import { esc, spine, cover, bookRow } from '../ui.js';

const VIEW_ICONS = {
  spine: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4v16H5zM10.5 7h4v13h-4zM16 5h3.5v15H16z"/></svg>',
  lists: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/></svg>',
  journals: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11v16H5zM16 8h3v10a2 2 0 0 1-2 2H7M8 8h5M8 11.5h5M8 15h3"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/></svg>',
};

const DOORS = [['journals', '期刊與雜誌', '每月導讀與最新論文'], ['lists', '榜單', '從各大書單與獎項挑書']];

let selected = '';

// 用本地日期決定，同一天固定
function todays(books) {
  const d = new Date();
  const day = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  return books[(Math.imul(day, 2654435761) >>> 0) % books.length];
}

const SORTS = {
  title: (a, b) => a.title.localeCompare(b.title, 'zh-Hant-TW'),
  year: (a, b) => a.year - b.year,
  difficulty: (a, b) => a.difficulty - b.difficulty || a.year - b.year,
};

function shelves() {
  return catalog.categories.filter((c) => !selected || c.id === selected || c.group === selected).map((c) => {
    const books = catalog.books.filter((b) => b.category === c.id);
    if (!books.length) return '';
    return `<section class="shelf" aria-label="${esc(c.name)}">
      <div class="shelf-head"><h2>${esc(c.name)}</h2><button type="button" class="link" data-all="${esc(c.id)}">全部 ${books.length} 本</button></div>
      <div class="shelf-row" data-scroll="${esc(c.id)}">${books.map(spine).join('')}</div><div class="plank"></div></section>`;
  }).join('') || '<p class="empty">這一類還沒有書。到「找書」上網查，再加進你的書單。</p>';
}

function list() {
  const sort = store.settings().sort;
  const books = catalog.books.filter((b) => inCategory(b, selected)).sort(SORTS[sort]);
  return `<div class="wrap"><div class="list-head"><h2>${selected ? esc(GROUPS[selected] ?? category(selected).name) : '全部'}<small>${books.length} 本</small></h2>
    <label>排序 <select id="sort">${[['title', '書名'], ['year', '年代'], ['difficulty', '難度']]
    .map(([v, t]) => `<option value="${v}"${v === sort ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <ul class="rows">${books.map((b) => bookRow(b)).join('')}</ul></div>`;
}

export function render(el, _id, ctx) {
  const view = store.settings().view;
  const pick = catalog.books.length ? todays(catalog.books) : null;
  // 書還沒寫到的分類先不列出
  const stocked = catalog.categories.filter((c) => catalog.books.some((b) => b.category === c.id));
  const groups = Object.entries(GROUPS).filter(([g]) => stocked.some((c) => c.group === g)).map(([id, name]) => ({ id, name }));
  if (![...groups, ...stocked].some((c) => c.id === selected)) selected = '';
  const chip = (c) => `<button type="button" data-cat="${esc(c.id)}">${esc(c.name)}</button>`;
  el.innerHTML = `
    <header class="masthead wrap"><div><h1>讀前</h1><p>先讀大綱，再決定要不要借</p></div>
      <div class="segment" role="group" aria-label="顯示方式">${[['spine', '書脊'], ['list', '清單']]
    .map(([v, t]) => `<button type="button" data-view="${v}" aria-pressed="${v === view}" aria-label="${t}" title="${t}">${VIEW_ICONS[v]}</button>`).join('')}</div></header>
    ${pick ? `<a class="today" href="#book-${esc(pick.id)}"><span class="wrap today-in">
      ${cover(pick, 'large')}<span class="today-text"><span class="today-kicker">今日一本</span><span class="today-title serif">${esc(pick.title)}</span>
      <span class="today-author">${esc(pick.author)}</span><span class="today-line">${esc(pick.oneLiner)}</span></span></span><span class="plank"></span></a>` : ''}
    <div class="wrap doors">${DOORS.map(([to, name, text]) => `<a class="to-lists" href="#${to}">${VIEW_ICONS[to]}
      <span><b class="serif">${name}</b><small>${text}</small></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></a>`).join('')}</div>
    <div class="chips wrap" data-scroll="chips" role="group" aria-label="分類">${[{ id: '', name: '全部' }, ...groups, ...stocked.filter((c) => !c.group)].map(chip).join('')}</div>
    ${groups.map((g) => `<div class="chips sub wrap" data-group="${esc(g.id)}" data-scroll="chips-${esc(g.id)}" role="group" aria-label="${esc(g.name)}類型">${[{ id: g.id, name: `全部${g.name}` }, ...stocked.filter((c) => c.group === g.id)].map(chip).join('')}</div>`).join('')}
    <div id="books"></div>`;

  const box = el.querySelector('#books');
  const draw = () => {
    const group = selected in GROUPS ? selected : category(selected).group;
    for (const row of el.querySelectorAll('.chips.sub')) row.hidden = row.dataset.group !== group;
    // 上排的「小說」在選了任何一種小說時都算選中
    for (const b of el.querySelectorAll('[data-cat]')) b.setAttribute('aria-pressed', b.dataset.cat === selected || (!b.closest('.sub') && !!group && b.dataset.cat === group));
    box.innerHTML = store.settings().view === 'list' ? list() : shelves();
  };
  draw();

  el.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.view) store.setSetting('view', t.dataset.view);
    else if (t.dataset.all !== undefined) { selected = t.dataset.all; store.setSetting('view', 'list'); }
    else if (t.dataset.cat !== undefined) selected = t.dataset.cat;
    else return;
    for (const b of el.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === store.settings().view);
    draw();
    ctx.fit();
    if (t.dataset.all !== undefined) {
      el.querySelector('.chips').scrollIntoView({ block: 'start' });
      for (const b of el.querySelectorAll('[data-cat][aria-pressed="true"]')) b.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  };
  el.onchange = (e) => {
    if (e.target.id !== 'sort') return;
    store.setSetting('sort', e.target.value);
    draw();
  };
}
