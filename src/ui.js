// 共用元件。所有外部字串進 HTML 前都要經過 esc。
import { category, catalog } from './data.js';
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

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (hex, target, t) => toHex(rgb(hex).map((v, i) => v + (rgb(target)[i] - v) * t));
const lum = (hex) => rgb(hex).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

// 大面積色塊上有小字，加深到白字對比足夠為止
export function bandColor(catId) {
  let c = category(catId).color;
  while (contrast(c, '#FFFFFF') < 5.6) c = mix(c, '#000000', 0.06);
  return c;
}

export function bookColors(b) {
  const base = category(b.category).color;
  const [target, t] = [['#000000', 0.26], ['#000000', 0.12], ['#000000', 0], ['#FFFFFF', 0.11]][hash(b.id) % 4];
  const bg = mix(base, target, t);
  return { bg, ink: contrast(bg, '#FFFFFF') >= 3.4 ? '#FFFFFF' : '#15191C' };
}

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
  const { bg, ink } = bookColors(b);
  const title = shortTitle(b.title);
  const cols = columns(title);
  const len = Math.max(...cols.map(widthOf));
  const height = Math.min(230, Math.max(190 + (h % 5) * 10, Math.ceil(len * 19) + 72));
  const width = Math.min(68, Math.max(cols.length > 1 ? 52 : 46, 46 + Math.round(widthOf(title) * 1.4) + (h >>> 8) % 9));
  const size = Math.max(13, Math.min(cols.length > 1 ? 18 : 21, Math.floor((height - 72) / (len * 1.04)), Math.floor((width - 8) / (cols.length * 1.18))));
  const upright = /^\d{1,4}$/.test(title) ? ' upright' : '';
  const status = store.statusOf(b.id);
  const cls = b.classNo ?? catalog.byId.get(b.id)?.classNo;
  return `<a class="spine rule-${(h >>> 4) % 3}${status ? ` marked is-${status}` : ''}" href="#book-${esc(b.id)}" style="--bg:${bg};--ink:${ink};width:${width}px;height:${height}px"
    aria-label="${esc(b.title)}，${esc(b.author)}${status ? `，${store.STATUSES[status]}` : ''}" title="${esc(b.title)}">
    <span class="spine-title${upright}" style="font-size:${size}px">${cols.map((c) => `<span>${esc(c)}</span>`).join('')}</span>
    <span class="label" aria-hidden="true">${cls ? `<b>${esc(cls)}</b>` : ''}<i>${esc(category(b.category).mark ?? category(b.category).name[0])}</i></span></a>`;
}

// 字型載入後實際寬度可能和估算不同，量一次再縮
export function fitSpines(root = document) {
  for (const el of root.querySelectorAll('.spine-title, .cover-title')) {
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (size > 9 && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) el.style.fontSize = `${--size}px`;
  }
}

export function cover(b, kind = 'small') {
  const { bg, ink } = bookColors(b);
  const vars = `style="--bg:${bg};--ink:${ink}" aria-hidden="true"`;
  if (kind === 'small') {
    const head = String(b.title).split(/[\s：:，,、(（]/)[0];
    const mini = [...head].length <= 4 ? head : [...head].slice(0, 2).join('');
    return `<span class="cover cover-small" ${vars}><span>${esc(mini)}</span></span>`;
  }
  return `<span class="cover cover-large" ${vars}><span class="cover-label"><span class="cover-title">${columns(shortTitle(b.title)).map((c) => `<span>${esc(c)}</span>`).join('')}</span></span></span>`;
}

export const stamp = () => '<span class="stamp">讀完</span>';

export function bookRow(b, extra = '') {
  const meta = [b.author, yearText(b), DIFFICULTY[b.difficulty]].filter(Boolean).map(esc).join('　');
  return `<li class="row"><a href="#book-${esc(b.id)}">${cover(b)}<span class="row-text">
    <span class="row-title serif">${esc(b.title)}</span><span class="meta">${meta}</span>
    ${b.oneLiner ? `<span class="row-line">${esc(b.oneLiner)}</span>` : ''}</span></a>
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
