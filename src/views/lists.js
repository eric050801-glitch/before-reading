// 榜單：#lists 列出全部，#list-<id> 看單一榜單。
import { catalog, loadLists, normalize } from '../data.js';
import * as store from '../store.js';
import { esc, httpsUrl, cover, stamp } from '../ui.js';
import { askLibrary } from './search.js';

const KINDS = { ranking: '評選榜', award: '獎項', recommendation: '推薦書單', bestseller: '銷售榜' };

const onShelf = (item) => (item.id ? catalog.byId.get(item.id) : null);
const shelfCount = (list) => new Set(list.items.filter(onShelf).map((i) => i.id)).size;
const when = (list) => list.year ?? (list.kind === 'award' ? '逐年頒發' : '持續更新');
const added = (item) => store.customBooks().find((c) => normalize(c.title) === normalize(item.title) && normalize(c.author) === normalize(item.author));

function index(lists) {
  return `<h1 class="page">榜單</h1>
    <p class="note">各大書單與獎項。點進去看怎麼選出來的，以及哪些書在書架上可以直接讀大綱。</p>
    ${Object.entries(KINDS).map(([kind, label]) => {
    const group = lists.filter((l) => l.kind === kind);
    return group.length ? `<section class="group"><h2>${label}</h2><div class="card">${group.map((l) => `<a class="list-link" href="#list-${esc(l.id)}">
      <span class="row-text"><span class="row-title serif">${esc(l.name)}</span><span class="meta">${esc(l.publisher)}　${esc(when(l))}</span></span>
      <span class="meta count"><b>${shelfCount(l)}</b>本在書架上</span></a>`).join('')}</div></section>` : '';
  }).join('')}`;
}

function entry(item, i, ranked) {
  const book = onShelf(item);
  const rank = ranked && Number.isInteger(item.rank);
  const no = `<span class="entry-no${rank ? ' rank' : ''}">${esc(rank ? item.rank : item.year ?? '')}</span>`;
  const text = `<span class="row-title serif">${esc(item.title)}</span>
    ${item.original && item.original !== item.title ? `<span class="meta">${esc(item.original)}</span>` : ''}<span class="meta">${esc(item.author)}</span>`;
  if (book) {
    return `<li class="entry">${no}<a class="entry-main" href="#book-${esc(book.id)}">${cover(book)}<span class="row-text">${text}</span>
      ${store.statusOf(book.id) === 'done' ? stamp() : ''}</a></li>`;
  }
  const mine = added(item);
  return `<li class="entry">${no}<div class="entry-main"><span class="cover-gap" aria-hidden="true"></span><div class="row-text">${text}
    <div class="entry-actions">${mine ? `<a class="btn ghost" href="#book-${esc(mine.id)}">查看</a>` : `<button type="button" class="btn ghost" data-add="${i}">加入書單</button>`}
      <button type="button" class="btn ghost" data-find="${i}">查館藏</button></div></div></div></li>`;
}

function single(list) {
  const url = httpsUrl(list.source);
  const source = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(list.sourceName || '原始來源')}</a>` : esc(list.sourceName);
  return `<h1 class="page">${esc(list.name)}</h1>
    <p class="meta">${[list.publisher, when(list), KINDS[list.kind]].filter(Boolean).map(esc).join('　')}</p>
    <p>${esc(list.about)}</p>
    <p class="note">${list.asOf ? `資料查閱日期 ${esc(list.asOf)}<br>` : ''}來源：${source}</p>
    ${list.complete === false ? '<p class="warn">節錄，完整榜單請看原站。</p>' : ''}
    <p class="note">共 ${list.items.length} 條，${shelfCount(list)} 本在書架上。</p>
    <ul class="rows">${list.items.map((item, i) => entry(item, i, list.ranked)).join('')}</ul>`;
}

export async function render(el, id, ctx) {
  const lists = await loadLists();
  if (ctx.stale()) return;
  const list = id ? lists?.find((l) => l.id === id) : null;
  const back = `<button type="button" class="page-back" data-act="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>返回</button>`;

  let body;
  if (!lists) {
    body = `<h1 class="page">榜單</h1><p class="warn">榜單資料暫時載不到，可能是沒有網路。書架、找書和你的書單不受影響。</p>
      <button type="button" class="btn" data-act="retry">再試一次</button>`;
  } else if (id && !list) {
    body = '<h1 class="page">榜單</h1><p>找不到這份榜單。</p><a class="btn" href="#lists">看全部榜單</a>';
  } else {
    body = list ? single(list) : index(lists);
  }
  if (list) document.title = `${list.name}｜讀前`;
  else if (id) document.title = '榜單｜讀前';
  el.innerHTML = `<div class="wrap narrow">${back}${body}</div>`;

  el.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const { act, add, find } = t.dataset;
    if (act === 'back') ctx.back(id ? 'lists' : 'shelf');
    if (act === 'retry') ctx.rerender();
    if (find !== undefined) { askLibrary(list.items[Number(find)]); ctx.go('find'); }
    if (add !== undefined) {
      const item = list.items[Number(add)];
      // 榜單的年份是得獎年，不能當出版年帶進去
      const book = store.addCustom({ title: item.title, author: item.author, originalTitle: item.original });
      if (!book) return;
      store.setStatus(book.id, 'want');
      ctx.rerender();
      ctx.toast(`已把《${book.title}》加入想讀`, () => { store.remove(book.id, { custom: true }); ctx.rerender(); });
    }
  };
}
