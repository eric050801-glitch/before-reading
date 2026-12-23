import { catalog } from '../data.js';
import * as store from '../store.js';
import { esc } from '../ui.js';

const LANGS = [['中文', 'zh'], ['英文', 'en'], ['日文', 'ja'], ['法文', 'fr'], ['德文', 'de'], ['西班牙文', 'es'], ['韓文', 'ko'], ['其他', '']];

export function render(el, _id, ctx) {
  el.innerHTML = `<div class="wrap narrow"><h1 class="page">手動新增一本書</h1>
    <p class="note">新增後會放進「想讀」，之後可以在書籍頁補上大綱。</p>
    <form class="add" novalidate>
      <label for="a-title">書名</label><input id="a-title" class="field" name="title" maxlength="300" required>
      <label for="a-author">作者</label><input id="a-author" class="field" name="author" maxlength="300">
      <label for="a-lang">語言</label><select id="a-lang" class="field" name="language">${LANGS.map(([n]) => `<option>${n}</option>`).join('')}</select>
      <label for="a-cat">分類</label><select id="a-cat" class="field" name="category">${catalog.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>
      <ul class="errors" role="alert"></ul>
      <div class="toolbar"><button class="btn">新增</button><a class="btn ghost" href="#mine">取消</a></div></form></div>`;
  el.onsubmit = (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    data.languageCode = LANGS.find(([n]) => n === data.language)?.[1] ?? '';
    const book = store.addCustom(data);
    if (!book) { e.target.querySelector('.errors').innerHTML = '<li>請填書名</li>'; el.querySelector('#a-title').focus(); return; }
    store.setStatus(book.id, 'want');
    // 返回鍵不該回到已送出的表單
    ctx.go(`book-${book.id}`, { replace: true });
  };
}
