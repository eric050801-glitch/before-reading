// 共用元件。所有外部字串進 HTML 前都要經過 esc。
import { catalog, GROUPS } from './data.js';
import * as store from './store.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
export const httpsUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; } };

export const DIFFICULTY = { 1: '入門', 2: '需要專心', 3: '硬書' };
export const yearText = (b) => b.yearLabel || (b.year == null ? '' : b.year < 0 ? `西元前 ${-b.year} 年` : `${b.year}`);

function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}

// 布面顏色。每本書一個，書脊、書封、書籍頁共用
const CLOTH = ['#2E4A66', '#9C4A38', '#DCD2BC', '#35564A', '#CF9F45', '#8E5A66', '#9DBBAE', '#33393D', '#E0A387', '#4B4770', '#7C97A6', '#7A5B43', '#C3CBC4'];
const DARK_INK = new Set(['#DCD2BC', '#CF9F45', '#9DBBAE', '#E0A387', '#7C97A6', '#C3CBC4']);
const KINDS = ['foil', 'label', 'quarter', 'foil', 'band'];
const FACES = ['serif', 'kai', 'serif', 'sans', 'kai'];

// 照書架順序配色，避開前三本用過的，同一排才不會撞色
let clothes = new Map();
let clothesFor = null;
function clothOf(b) {
  if (clothesFor !== catalog.books) {
    clothes = new Map();
    clothesFor = catalog.books;
    const recent = [];
    for (const x of catalog.books) {
      let i = hash(x.id) % CLOTH.length;
      while (recent.includes(i)) i = (i + 5) % CLOTH.length;
      recent.push(i);
      if (recent.length > 3) recent.shift();
      clothes.set(x.id, CLOTH[i]);
    }
  }
  return clothes.get(b.id) ?? CLOTH[hash(b.id) % CLOTH.length];
}

export const clothStyle = (b) => { const c = clothOf(b); return `--cloth:${c};--foil:${DARK_INK.has(c) ? '#22282A' : '#F6ECD2'}`; };
const bindingOf = (b) => { const h = hash(b.id); return `k-${KINDS[(h >>> 4) % KINDS.length]} f-${FACES[(h >>> 9) % FACES.length]}`; };

const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFF60]/;
const widthOf = (s) => [...s].reduce((n, c) => n + (CJK.test(c) ? 1 : /[A-Z0-9mw]/.test(c) ? 0.68 : /[\s.,'il]/.test(c) ? 0.32 : 0.54), 0);

// 把長書名拆成兩欄：優先在冒號逗號處，其次空格，最後對半
function columns(title) {
  if (widthOf(title) <= 7) return [title];
  const punct = title.split(/\s*[：:，,、—－(（]\s*/).map((s) => s.replace(/[)）]$/, '')).filter(Boolean);
  if (punct.length === 2) return punct;
  if (CJK.test(title) && !/\s/.test(title)) {
    const chars = [...title];
    const half = Math.ceil(chars.length / 2);
    return [chars.slice(0, half).join(''), chars.slice(half).join('')];
  }
  const words = title.split(/\s+/);
  if (words.length < 2) return [title];
  let best = 1;
  const longest = (i) => Math.max(widthOf(words.slice(0, i).join(' ')), widthOf(words.slice(i).join(' ')));
  for (let i = 2; i < words.length; i++) if (longest(i) < longest(best)) best = i;
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

// 只有極長的自訂書名（多半帶很長的副標）才需要縮短，完整書名仍在 aria-label
function shortTitle(title) {
  let t = String(title).trim();
  if (widthOf(t) > 22) t = t.split(/[：:—(（]/)[0].trim() || t;
  if (widthOf(t) > 26) t = `${[...t].slice(0, 24).join('')}…`;
  return t;
}

export function spine(b) {
  const h = hash(b.id);
  const title = shortTitle(b.title);
  const cols = columns(title);
  const len = Math.max(...cols.map(widthOf));
  const height = Math.min(232, Math.max(178 + (h % 6) * 9, Math.ceil(len * 18) + 78));
  const width = Math.min(66, Math.max(cols.length > 1 ? 52 : 40, 40 + Math.round(widthOf(title) * 1.5) + (h >>> 8) % 9));
  const size = Math.max(13, Math.min(cols.length > 1 ? 17 : 20, Math.floor((height - 78) / (len * 1.08)), Math.floor((width - 12) / (cols.length * 1.2))));
  const upright = /^\d{1,4}$/.test(title) ? ' upright' : '';
  const status = store.statusOf(b.id);
  const cls = b.classNo ?? catalog.byId.get(b.id)?.classNo;
  return `<a class="spine ${bindingOf(b)}${status ? ` marked is-${status}` : ''}" href="#book-${esc(b.id)}" style="${clothStyle(b)};width:${width}px;height:${height}px"
    aria-label="${esc(b.title)}，${esc(b.author)}${status ? `，${store.STATUSES[status]}` : ''}" title="${esc(b.title)}">
    <span class="spine-title${upright}" style="font-size:${size}px">${cols.map((c) => `<span>${esc(c)}</span>`).join('')}</span>
    <span class="spine-no" aria-hidden="true">${esc(cls ?? '')}</span></a>`;
}

// 字型載入後實際寬度可能和估算不同，量一次再縮
export function fitSpines(root = document) {
  for (const el of root.querySelectorAll('.spine-title, .cover-title')) {
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (size > 9 && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) el.style.fontSize = `${--size}px`;
  }
}

// 小書封只當色塊認書，書名就在旁邊，不重複塞字
export function cover(b, kind = 'small') {
  // 封面比書脊矮，太長的一欄再拆開，字才不會縮到看不清
  const cols = columns(shortTitle(b.title)).flatMap((c) => (widthOf(c) > 9 ? columns(c) : [c]));
  const title = kind === 'large' ? `<span class="cover-title">${cols.map((c) => `<span>${esc(c)}</span>`).join('')}</span>` : '';
  return `<span class="cover cover-${kind} ${bindingOf(b)}" style="${clothStyle(b)}" aria-hidden="true">${title}</span>`;
}

// 分類選單；同組的收進 optgroup，any 為 true 時多一項「全部小說」
export function categoryOptions(cats, value = '', any = false) {
  const option = (id, name) => `<option value="${esc(id)}"${id === value ? ' selected' : ''}>${esc(name)}</option>`;
  const plain = cats.filter((c) => !c.group).map((c) => option(c.id, c.name)).join('');
  return Object.entries(GROUPS).map(([g, name]) => {
    const items = cats.filter((c) => c.group === g);
    return items.length ? `<optgroup label="${esc(name)}">${any ? option(g, `全部${name}`) : ''}${items.map((c) => option(c.id, c.name)).join('')}</optgroup>` : '';
  }).join('') + plain;
}

export const closeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

export const stamp = () => '<span class="stamp">讀完</span>';

export function bookRow(b, extra = '', foot = '') {
  const meta = [b.author, yearText(b), DIFFICULTY[b.difficulty]].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join('　');
  return `<li class="row"><a href="#book-${esc(b.id)}">${cover(b)}<span class="row-text">
    <span class="row-title serif">${esc(b.title)}</span><span class="meta">${meta}</span>
    ${b.oneLiner ? `<span class="row-line">${esc(b.oneLiner)}</span>` : ''}${foot}</span></a>
    ${!extra && store.statusOf(b.id) === 'done' ? stamp() : ''}${extra}</li>`;
}

let toastTimer;
export function toast(message, undo) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.innerHTML = `<div class="toast"><span>${esc(message)}</span>${undo ? '<button type="button">復原</button>' : ''}</div>`;
  box.querySelector('button')?.addEventListener('click', () => { box.innerHTML = ''; undo(); });
  toastTimer = setTimeout(() => { box.innerHTML = ''; }, undo ? 7000 : 2600);
}

export async function copyText(text, done = '已複製') {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
    return true;
  } catch { /* 沙盒或非安全環境，改用舊方法 */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.className = 'offscreen';
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  if (ok) toast(done);
  return ok;
}

// 連剪貼簿都不能用時，把文字攤出來讓使用者自己選
export async function copyOrShow(text, box, done) {
  if (await copyText(text, done)) { box.innerHTML = ''; return; }
  box.innerHTML = '<p class="note">這裡無法自動複製，請長按下面的文字全選後複製。</p><textarea class="field" rows="8" readonly></textarea>';
  const area = box.querySelector('textarea');
  area.value = text;
  area.select();
}

export function libraryQuery(lib, book) {
  if (lib.query === 'original') return book.originalTitle || book.title;
  if (lib.query === 'title-author') return `${book.title} ${book.author ?? ''}`.trim();
  return book.title;
}

export function libraryButton(lib, q) {
  const url = lib.url ? httpsUrl(lib.url.replaceAll('{q}', encodeURIComponent(q))) : httpsUrl(lib.home);
  if (!url) return '';
  return `<li><a class="lib" href="${esc(url)}" target="_blank" rel="noopener"${lib.url ? '' : ` data-copy="${esc(q)}"`}>
    <span><b>${esc(lib.name)}</b>${lib.note ? `<small>${esc(lib.note)}</small>` : ''}</span>
    <span class="lib-go">${lib.url ? '查詢' : '複製書名並開啟'}</span></a></li>`;
}

export const freeTextButton = (name, url) => {
  const safe = httpsUrl(url);
  return safe ? `<li><a class="lib" href="${esc(safe)}" target="_blank" rel="noopener"><span><b>${esc(name)}</b></span><span class="lib-go">開啟全文</span></a></li>` : '';
};

export const libSection = (title, items) => (items ? `<section><h3>${title}</h3><ul class="libs">${items}</ul></section>` : '');

// 常用的排最前，其次語言和書相符的
export function sortLibraries(libs, languageCode) {
  const fav = store.settings().favorites;
  const code = String(languageCode ?? '').split('-')[0];
  const score = (l) => (fav.includes(l.id) ? 0 : 2) + (code && l.lang?.includes(code) ? 0 : 1);
  return [...libs].sort((a, b) => score(a) - score(b));
}
