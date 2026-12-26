// 期刊與雜誌：#journals 總覽，#journal-<id> 看一種刊物，#digest-<id> 看一份導讀。
import { loadJournals, loadDigests } from '../data.js';
import { latestArticles } from '../online.js';
import { esc, httpsUrl } from '../ui.js';

export const FIELDS = { general: '綜合科學', physics: '物理與光學', mind: '腦與心理', compute: '電腦與 AI', life: '醫學與生命科學', math: '數學與統計', chem: '化學與工程', money: '經濟與商業', society: '人文與社會' };
const KINDS = { journal: '期刊', magazine: '雜誌', web: '網站', preprint: '預印本', conference: '研討會' };
const LEVELS = { 1: '一般人可讀', 2: '需要一點基礎', 3: '研究論文' };
const PROBLEMS = {
  offline: '目前沒有網路，連上後再試。', timeout: '書目資料庫太久沒有回應，稍後再試。', ratelimit: '查詢太頻繁，過一兩分鐘再試。',
  blocked: '連線被這個瀏覽環境或網路擋下了。', http: '書目資料庫暫時出錯，稍後再試。',
};

// 返回總覽時保留篩選
let filter = '';

const join = (parts) => parts.filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join(' ');
const link = (url, text, cls = 'btn ghost') => { const u = httpsUrl(url); return u ? `<a class="${cls}" href="${esc(u)}" target="_blank" rel="noopener">${esc(text)}</a>` : ''; };
const block = (title, text) => (text ? `<section><h2>${title}</h2><p>${esc(text)}</p></section>` : '');
const digestLink = (d) => `<a class="list-link" href="#digest-${esc(d.id)}"><span class="row-text"><span class="row-title serif">${esc(d.title)}</span>
  <span class="meta">${join([d.month ? '每月導讀' : '經典論文', `${d.items.length} 篇`])}</span></span></a>`;
const newestFirst = (a, b) => String(b.month ?? '').localeCompare(String(a.month ?? ''));

const MATCH = (j) => !filter || (filter === 'tw' ? j.place === 'tw' : j.field === filter);

function shelves(journals) {
  return Object.entries(FIELDS).map(([field, name]) => {
    const group = journals.filter((j) => j.field === field && MATCH(j));
    return group.length ? `<section class="group"><h2>${name}</h2><div class="card">${group.map((j) => `<a class="list-link" href="#journal-${esc(j.id)}">
      <span class="row-text"><span class="row-title serif">${esc(j.name)}</span><span class="meta">${join([j.place === 'tw' ? '台灣' : '', KINDS[j.kind], j.frequency, LEVELS[j.level]])}</span></span></a>`).join('')}</div></section>` : '';
  }).join('');
}

function index(journals, digests) {
  const chips = [['', '全部'], ['tw', '台灣'], ...Object.entries(FIELDS)];
  return `<h1 class="page">期刊與雜誌</h1>
    <p class="note">導讀用中文寫重點，每篇都連到原文。刊物頁會即時列出最新文章的標題。</p>
    ${digests.length ? `<section class="group"><h2>導讀</h2><div class="card">${[...digests].sort(newestFirst).map(digestLink).join('')}</div></section>` : ''}
    <div class="chips" data-scroll="fields" role="group" aria-label="領域">${chips.map(([id, name]) => `<button type="button" data-field="${id}" aria-pressed="${id === filter}">${name}</button>`).join('')}</div>
    <div id="journals">${shelves(journals)}</div>`;
}

function single(j, digests) {
  const mine = digests.filter((d) => d.journals?.includes(j.id));
  return `<h1 class="page">${esc(j.name)}</h1>
    <p class="meta">${join([j.original && !j.name.includes(j.original) ? j.original : '', j.publisher, KINDS[j.kind], j.frequency, j.since ? `${j.since} 年創刊` : '', j.language, LEVELS[j.level]])}</p>
    <p>${esc(j.about)}</p>
    <div class="toolbar">${link(j.latest, '最新一期', 'btn')}${link(j.home, '官網')}</div>
    ${mine.length ? `<section class="group"><h2>導讀</h2><div class="card">${[...mine].sort(newestFirst).map(digestLink).join('')}</div></section>` : ''}
    ${block('怎麼讀', j.read)}${block('怎麼拿到', j.access)}${block('留意', j.caution)}
    ${j.issn ? '<section><h2>最新文章</h2><div id="latest" aria-live="polite"><p class="note">查詢中，忙的時候要十幾秒…</p></div></section>' : ''}`;
}

function digest(d) {
  return `<h1 class="page">${esc(d.title)}</h1><p>${esc(d.about)}</p>
    <p class="note">共 ${d.items.length} 篇。資料查閱日期 ${esc(d.asOf)}。導讀由 AI 依摘要與公開資料撰寫，引用前請查閱原文。</p>
    <ol class="papers">${d.items.map((p) => `<li><h2 class="serif">${esc(p.title)}</h2>
      <p class="meta"${/[\u4e00-\u9fff]/.test(p.original) ? '' : ' lang="en"'}>${esc(p.original)}</p><p class="meta">${join([p.where, p.date, p.field])}</p>
      <p>${esc(p.summary)}</p>${p.why ? `<p class="why">${esc(p.why)}</p>` : ''}${link(p.url, '看原文')}</li>`).join('')}</ol>`;
}

async function drawLatest(box, j, signal) {
  try {
    const items = await latestArticles(j.issn, signal);
    if (!box.isConnected) return;
    box.innerHTML = items.length ? `<ul class="rows">${items.map((a) => `<li class="row"><a href="${esc(a.url)}" target="_blank" rel="noopener"><span class="row-text">
      <span class="row-line" lang="en">${esc(a.title)}</span><span class="meta">${join([a.date, a.volume && `${a.volume} 卷${a.issue ? ` ${a.issue} 期` : ''}`])}</span></span></a></li>`).join('')}</ul>
      <p class="note">標題由 Crossref 書目資料庫即時提供。</p>` : '<p class="note">書目資料庫近期沒有這份刊物的新文章，請到官網看。</p>';
  } catch (e) {
    if (e.kind === 'cancelled' || !box.isConnected) return;
    box.innerHTML = `<p class="warn">${PROBLEMS[e.kind] ?? PROBLEMS.http}</p><button type="button" class="btn ghost" data-act="latest">再試一次</button>`;
  }
}

export async function render(el, id, ctx, kind) {
  const [journals, digests] = await Promise.all([loadJournals(), loadDigests()]);
  if (ctx.stale()) return;
  const item = kind === 'digest' ? digests?.find((d) => d.id === id) : id ? journals?.find((j) => j.id === id) : null;
  const back = '<button type="button" class="page-back" data-act="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>返回</button>';
  let body;
  if (kind === 'digest' ? !digests : !journals) body = '<h1 class="page">期刊與雜誌</h1><p class="warn">期刊資料暫時載不到，可能是沒有網路。</p><button type="button" class="btn" data-act="retry">再試一次</button>';
  else if (id && !item) body = '<h1 class="page">期刊與雜誌</h1><p>找不到這個項目。</p><a class="btn" href="#journals">看全部刊物</a>';
  else body = !id ? index(journals, digests ?? []) : kind === 'digest' ? digest(item) : single(item, digests ?? []);
  document.title = `${item?.title ?? item?.name ?? '期刊與雜誌'}｜讀前`;
  el.innerHTML = `<div class="wrap narrow">${back}${body}</div>`;

  const latest = el.querySelector('#latest');
  if (latest) drawLatest(latest, item, ctx.signal);
  el.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.act === 'back') ctx.back(id ? 'journals' : 'shelf');
    if (t.dataset.act === 'retry') ctx.rerender();
    if (t.dataset.act === 'latest') { latest.innerHTML = '<p class="note">查詢中，忙的時候要十幾秒…</p>'; drawLatest(latest, item, ctx.signal); }
    if (t.dataset.field !== undefined) {
      filter = t.dataset.field;
      for (const b of el.querySelectorAll('[data-field]')) b.setAttribute('aria-pressed', b === t);
      el.querySelector('#journals').innerHTML = shelves(journals);
    }
  };
}
