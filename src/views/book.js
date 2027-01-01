import { catalog, category, loadBook, loadLibraries, loadLists, loadPodcastIndex, loadPodcast, podcastMeta, normalize, parsePasted } from '../data.js';
import * as store from '../store.js';
import * as player from '../player.js';
import { esc, httpsUrl, cover, spine, stamp, toast, copyOrShow, libraryButton, libraryQuery, libSection, freeTextButton, sortLibraries, clothStyle, yearText, DIFFICULTY } from '../ui.js';

const lastTab = new Map();
const openChapters = new Map();
const DISCLAIMER = '大綱由 AI 依公開資料與背景知識撰寫，非原書內容；引用前請查閱原書。';

async function resolve(id) {
  const mine = store.customBook(id);
  if (mine) {
    const o = mine.outline ?? {};
    // 使用者自己填的書名作者優先，大綱只補沒有的欄位
    return { ...o, ...mine, originalTitle: mine.originalTitle || o.originalTitle, custom: true, outline: !!mine.outline };
  }
  if (!catalog.byId.has(id)) return null;
  return { ...catalog.byId.get(id), ...await loadBook(id), outline: true };
}

function prompt(b) {
  const sample = {
    oneLiner: '一句話說出這本書的主張，40 字以內', originalTitle: '原文書名', authorOriginal: '作者原文名', difficulty: 2,
    guide: ['導讀，3–4 段，合計 280–480 字'], philosophy: ['作者的核心信念，2–3 段'],
    keyPoints: [{ title: '12 字內', text: '40–100 字' }], concepts: [{ term: '詞', text: '解釋' }],
    structureNote: '全書結構', chapterUnit: '章', grouped: false, spoiler: false, toc: { status: 'recalled', source: null },
    chapters: [{ no: '第一章', title: '章名', originalTitle: '原文章名', part: '分部名稱（沒有就省略）', outline: '90–180 字', points: ['重點'] }],
    forWhom: '適合誰', howToRead: '建議讀法', critique: '爭議與限制',
  };
  return `請幫我為下面這本書寫大綱。

書名：${b.title}
作者：${b.author || '不詳'}${b.originalTitle ? `\n原文書名：${b.originalTitle}` : ''}${b.year ? `\n出版年：${b.year}` : ''}${b.isbn ? `\nISBN：${b.isbn}` : ''}

規則：
1. 用台灣繁體中文，全部用自己的話寫，不要抄書中句子或出版社文案。
2. 章節請依原書目錄逐章寫；超過 25 章可以合併並把 grouped 設為 true。
3. 不確定的事實就不要寫。如果你不認識這本書，請直接告訴我，不要編造。
4. 只回覆一個 JSON 物件，格式如下（keyPoints 5–8 條、concepts 3–6 條、每章 points 1–3 條、difficulty 為 1 到 3）：

${JSON.stringify(sample, null, 2)}`;
}

// 上榜紀錄由榜單反查；自己加的書沒有榜單用的 id，改比對書名和作者
function records(lists, b) {
  const same = (i) => (i.id ? i.id === b.id : b.custom && normalize(i.title) === normalize(b.title) && normalize(i.author) === normalize(b.author));
  return lists.flatMap((l) => l.items.filter(same).map((i) => {
    const tag = i.year ?? (i.rank ? `第 ${i.rank} 名` : l.year ?? '');
    return `<li><a href="#list-${esc(l.id)}">${esc(l.name)} ${esc(tag)}</a></li>`;
  })).join('');
}

const paras = (a) => (a ?? []).map((p) => `<p>${esc(p)}</p>`).join('');
const block = (title, html) => (html ? `<section><h2>${title}</h2>${html}</section>` : '');

const pasteForm = () => `<form class="paste"><label for="paste">貼上大綱</label>
  <textarea id="paste" class="field" rows="8" placeholder='{ "oneLiner": "…", "guide": […], "keyPoints": […], "chapters": […] }'></textarea>
  <ul class="errors" role="alert"></ul><button class="btn">存入大綱</button></form>`;

function guideTab(b) {
  if (!b.outline) {
    return `<div class="no-outline"><h2>這本書還沒有大綱</h2>
      <p>兩步就能補上：先複製提示詞，貼給任何一個 AI；再把它回覆的 JSON 貼回這裡。</p>
      <button type="button" class="btn" data-act="prompt">複製提示詞</button><div id="prompt-box"></div>${pasteForm()}</div>`;
  }
  const related = (b.related ?? []).map((id) => catalog.byId.get(id)).filter(Boolean);
  return `${b.oneLiner ? `<p class="oneliner">${esc(b.oneLiner)}</p>` : ''}
    ${block('導讀', paras(b.guide))}${block('理念', paras(b.philosophy))}
    ${block('適合誰', b.forWhom && paras([b.forWhom]))}${block('怎麼讀', b.howToRead && paras([b.howToRead]))}
    ${block('爭議與限制', b.critique && paras([b.critique]))}
    ${related.length ? `<section><h2>相關的書</h2><div class="shelf-row related">${related.map(spine).join('')}</div><div class="plank"></div></section>` : ''}
    ${b.custom ? `<details class="repaste"><summary>重新貼上大綱</summary>${pasteForm()}</details>` : ''}`;
}

function chaptersTab(b) {
  const read = store.readChapters(b.id);
  const status = b.toc?.status;
  const httpUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; } };
  const source = status !== 'recalled' && httpUrl(b.toc?.source);
  const link = source ? `（<a href="${esc(source)}" target="_blank" rel="noopener">查看</a>）` : '';
  const against = b.toc?.edition ? `原書${esc(b.toc.edition)}` : '來源';
  const tocLine = (b.custom ? '這份大綱是你貼上的。' : '') + (status === 'verified' ? `目錄已比對${against}${link}`
    : status === 'partial' ? `部分章名已比對${against}，其餘憑背景知識整理${link}`
      : '目錄憑背景知識整理，章名可能與你借到的版本不同');
  const open = openChapters.get(b.id) ?? new Set();
  let part = '';
  const items = b.chapters.map((c, i) => {
    const head = c.part && c.part !== part ? `<h2 class="part">${esc(c.part)}</h2>` : '';
    part = c.part || part;
    return `${head}<details class="chapter${read.includes(i) ? ' read' : ''}" data-i="${i}"${open.has(i) ? ' open' : ''}>
      <summary><span class="ch-head"><small>${esc(c.no)}</small><span class="ch-title serif">${esc(c.title)}</span>
        ${c.originalTitle ? `<span class="ch-orig" lang="${esc(b.languageCode)}">${esc(c.originalTitle)}</span>` : ''}</span><span class="ch-mark" aria-hidden="true"></span></summary>
      <div class="ch-body"><p>${esc(c.outline)}</p>${c.points?.length ? `<ul>${c.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
        <label class="check"><input type="checkbox" data-read="${i}"${read.includes(i) ? ' checked' : ''}> 讀過了</label>
        <div class="ch-nav"><button type="button" class="btn ghost" data-go="${i - 1}"${i ? '' : ' disabled'}>上一章</button>
          <button type="button" class="btn ghost" data-go="${i + 1}"${i < b.chapters.length - 1 ? '' : ' disabled'}>下一章</button></div></div></details>`;
  }).join('');
  return `${b.spoiler ? '<p class="warn">以下會透露情節。</p>' : ''}
    <p class="note">${esc(b.structureNote)}${b.grouped ? '（合併呈現）' : ''}</p><p class="note">${tocLine}</p>
    <div class="progress"><span id="progress-text"></span><progress max="${b.chapters.length}" aria-labelledby="progress-text"></progress></div>
    <div class="ch-all"><button type="button" class="link" data-act="expand">全部展開</button><button type="button" class="link" data-act="collapse">全部收合</button></div>
    ${items}`;
}

function pointsTab(b) {
  return `<section><h2>重點整理</h2><ol class="points">${(b.keyPoints ?? []).map((k) => `<li><h3>${esc(k.title)}</h3><p>${esc(k.text)}</p></li>`).join('')}</ol></section>
    ${b.concepts?.length ? `<section><h2>名詞表</h2><dl>${b.concepts.map((c) => `<dt class="serif">${esc(c.term)}</dt><dd>${esc(c.text)}</dd>`).join('')}</dl></section>` : ''}
    <button type="button" class="btn" data-act="points">複製重點</button><div id="points-box"></div>`;
}

function listenTab(b, state) {
  const { lang, index, scripts, loading, forceMode } = state;
  const langToggle = `<div class="listen-lang" role="group" aria-label="語音語言">
    <button type="button" data-llang="zh" aria-pressed="${lang === 'zh'}">中文</button>
    <button type="button" data-llang="en" aria-pressed="${lang === 'en'}">English</button>
  </div>`;
  if (loading) {
    return `<div class="listen-hero">${langToggle}<p class="note">載入講稿中…</p></div>`;
  }
  const hasEn = !!podcastMeta(index, b.id, 'en');
  if (lang === 'en' && !hasEn) {
    return `<div class="listen-hero">${langToggle}
      <p class="listen-kind">這本書目前還沒有英文版 Podcast</p>
      <p class="note">目前先為重點書製作英文雙人說書。你可以先切回中文收聽大綱語音，或之後用 <code>scripts/expand-book-script.mjs --lang en</code> 批次產生英文講稿。</p>
      <div class="listen-actions"><button type="button" class="btn" data-llang="zh">切換回中文語音</button></div>
    </div>`;
  }
  const script = scripts[lang];
  if (!script) {
    return `<div class="listen-hero">${langToggle}<p class="note">載入講稿中…</p></div>`;
  }
  const hasPreRecorded = !!httpsUrl(script.audio);
  const isNotebookLM = script.provider === 'notebooklm';
  const hasSections = Array.isArray(script.sections) && script.sections.length > 0;
  const ps = player.getState();
  const isThis = ps.active && ps.book?.id === b.id && ps.lang === lang;
  const isPlaying = isThis && ps.playing;
  const dur = player.estimateDurationSec(script);
  const mins = Math.max(1, Math.round(dur / 60));
  const mode = forceMode === 'tts' && hasSections ? 'tts' : hasPreRecorded ? 'audio' : 'tts';
  const kindLabel = script.fallback
    ? '全書大綱語音（瀏覽器朗讀）'
    : isNotebookLM
      ? (lang === 'en' ? 'NotebookLM 雙人對談・English（預錄語音）' : 'NotebookLM 雙人對談（預錄語音）')
      : lang === 'en'
        ? (mode === 'audio' ? '深度雙人說書・English（預錄語音）' : '深度雙人說書・English（瀏覽器朗讀）')
        : (mode === 'audio' ? '深度雙人說書（預錄語音）' : '深度雙人說書（瀏覽器朗讀）');
  const desc = script.fallback
    ? '這本書還沒有專屬雙人講稿，先將現有導讀、章節與重點串成語音。'
    : isNotebookLM
      ? '由 NotebookLM 依本書大綱即興生成雙人對談音檔，支援倍速、拖曳與鎖屏播放。'
      : `由 ${(script.hosts ?? []).map((h) => h.name).join('、')} 對談整理，點段落或台詞就能從該處開始聽。`;
  const hostNames = Object.fromEntries((script.hosts ?? []).map((h) => [h.id, h.name]));
  const rate = store.settings().audioRate ?? 1;
  const activeSec = isThis && !isNotebookLM ? ps.sectionIndex : -1;
  const activeLine = isThis && !isNotebookLM ? ps.lineIndex : -1;
  const savedPos = store.audioPos(b.id, lang);
  const canResume = !isThis && savedPos && savedPos.sec > 5 && savedPos.sec < dur - 5;

  const sectionsHtml = hasSections ? script.sections.map((s, si) => {
    const active = si === activeSec ? ' is-playing' : '';
    const time = !isNotebookLM && s.startSec != null ? `<span>${player.formatTime(s.startSec)}</span>` : '';
    return `<li><button type="button" class="listen-sec${active}" data-lsec="${si}"><span class="listen-sec-title"${lang === 'en' ? ' lang="en"' : ''}>${esc(s.title)}</span>${time}</button></li>`;
  }).join('') : '';

  const transcriptHtml = hasSections ? script.sections.map((s, si) => {
    const sActive = si === activeSec ? ' is-playing' : '';
    const turns = (s.lines ?? []).map((l, li) => {
      const lActive = si === activeSec && li === activeLine ? ' is-playing' : '';
      const speaker = script.format === 'dialogue' ? hostNames[l.speaker] ?? l.speaker : '';
      const cls = [speaker ? `turn speaker-${esc(l.speaker)}` : 'turn', lang === 'en' ? 'lang-en' : '', lActive.trim()].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-lsec="${si}" data-lline="${li}"${lang === 'en' ? ' lang="en"' : ''}>${speaker ? `<b>${esc(speaker)}</b>` : ''}<span>${esc(l.text)}</span></button>`;
    }).join('');
    return `<section class="tx-section${sActive}" data-tx-sec="${si}"><h3${lang === 'en' ? ' lang="en"' : ''}>${esc(s.title)}</h3><div class="tx-turns">${turns}</div></section>`;
  }).join('') : '';

  return `<div class="listen-hero">
    ${langToggle}
    <p class="listen-kind">${esc(kindLabel)}・約 ${mins} 分鐘</p>
    <p class="note">${esc(desc)}</p>
    <div class="listen-actions">
      <button type="button" class="btn" data-act="listen-toggle">${isPlaying ? '暫停播放' : canResume ? `繼續收聽（${player.formatTime(savedPos.sec)}）` : '開始收聽'}</button>
      ${canResume ? '<button type="button" class="btn ghost" data-act="listen-restart">從頭播放</button>' : ''}
      <select class="listen-rate" data-act="listen-rate" aria-label="播放倍速">${store.AUDIO_RATES.map((r) => `<option value="${r}"${r === rate ? ' selected' : ''}>${r}×</option>`).join('')}</select>
    </div>
    ${hasPreRecorded && hasSections ? `<div class="listen-mode"><button type="button" class="link" data-act="listen-mode">${mode === 'audio' ? '改用瀏覽器語音' : '切回預錄語音'}</button></div>` : ''}
  </div>
  ${hasSections ? `<section class="listen-list"><h2>${isNotebookLM ? (lang === 'en' ? 'Reference Outline' : '參考講稿目錄（音檔為即興對談）') : (lang === 'en' ? 'Sections' : '段落目錄')}</h2><ol class="listen-sections">${sectionsHtml}</ol></section>
  <section class="transcript"><h2>${isNotebookLM ? (lang === 'en' ? 'Reference Script' : '參考講稿') : (lang === 'en' ? 'Transcript' : '完整講稿')}</h2>${transcriptHtml}</section>` : ''}`;
}

function borrowTab(b, libs) {
  const hint = b.classNo ? `<p class="call">多半在 <code>${esc(b.classNo)}</code> 類書架，實際索書號以館藏查詢為準。</p>` : '';
  const free = b.publicDomain ? (b.fullText ?? []).map((f) => freeTextButton(f.name, f.url)).join('') : '';
  if (!libs) {
    return `${hint}${libSection('免費全文', free)}<p class="warn">圖書館連結清單暫時載不到，連上網路後重新整理。你可以先複製書名到圖書館網站查。</p>
      <button type="button" class="btn" data-act="title">複製書名</button><div id="title-box"></div>`;
  }
  const sorted = sortLibraries(libs, b.languageCode);
  const fav = store.settings().favorites;
  const buttons = (items) => items.map((l) => libraryButton(l, libraryQuery(l, b))).join('');
  const rest = (group) => buttons(sorted.filter((l) => l.group === group && !fav.includes(l.id)));
  return `${hint}${libSection('常用圖書館', buttons(sorted.filter((l) => fav.includes(l.id) && l.group !== 'fulltext')))}
    ${libSection('免費全文', free)}${b.publicDomain ? libSection('免費全文搜尋', buttons(sorted.filter((l) => l.group === 'fulltext'))) : ''}
    ${libSection('圖書館館藏', rest('library'))}${libSection('電子書與書店', rest('ebook'))}${libSection('全球書目', rest('global'))}
    <p class="note">到「我的書單」的設定可以指定常用圖書館。</p>`;
}

export async function render(el, id, ctx) {
  let b;
  try { b = await resolve(id); } catch {
    if (ctx.stale()) return;
    el.innerHTML = '<div class="wrap empty"><p>這本書的內容載不下來。連上網路後再試一次。</p><p><a class="btn" href="#shelf">回書架</a></p></div>';
    return;
  }
  const libs = await loadLibraries();
  if (ctx.stale()) return;
  if (!b) {
    el.innerHTML = '<div class="wrap empty"><p>找不到這本書，可能已經移除。</p><p><a class="btn" href="#shelf">回書架</a></p></div>';
    return;
  }
  document.title = `${b.title}｜讀前`;

  const tabs = b.outline
    ? [['guide', '導讀'], ['chapters', '章節'], ['points', '重點'], ['borrow', '借閱'], ['listen', '收聽']]
    : [['guide', '大綱'], ['borrow', '借閱']];
  const mineCopy = store.ownedOf(b.id);
  const orig = b.originalTitle && b.originalTitle !== b.title ? b.originalTitle : '';
  const who = [b.author, b.authorOriginal && b.authorOriginal !== b.author ? `（${b.authorOriginal}）` : ''].join('');
  const facts = [yearText(b), b.language && `原文${b.language}`, DIFFICULTY[b.difficulty], b.chapters && (b.grouped ? `大綱 ${b.chapters.length} 段` : `${b.chapters.length} ${b.chapterUnit || '章'}`)].filter(Boolean);

  el.innerHTML = `<article class="book">
    <div class="side"><header class="hero" style="${clothStyle(b)}"><div class="hero-in">
      <button type="button" class="back" data-act="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>返回</button>
      <div class="hero-main">${cover(b, 'large')}<div class="hero-text">
        <p class="hero-cat">${esc(category(b.category).name)}</p><h1>${esc(b.title)}</h1>
        ${orig ? `<p class="orig">${esc(orig)}</p>` : ''}${who ? `<p>${esc(who)}</p>` : ''}
        <p class="facts">${facts.map((f) => `<span>${esc(f)}</span>`).join('')}</p></div></div>
      <div class="stamp-slot">${store.statusOf(b.id) === 'done' ? stamp() : ''}</div></div>
      <div class="plank"></div></header>
    <div class="desk">
      <div class="actions"><div class="states" role="group" aria-label="閱讀狀態">${Object.entries(store.STATUSES).map(([k, v]) => `<button type="button" data-status="${k}" aria-pressed="${store.statusOf(b.id) === k}">${v}</button>`).join('')}</div>
        ${b.outline ? '<button type="button" class="btn ghost listen-btn" data-act="listen">收聽</button>' : ''}
        <button type="button" class="btn borrow" data-act="borrow">去借這本</button></div>
      ${mineCopy ? `<div class="have"><p><b>手邊有這本</b>${mineCopy.place ? `　${esc(mineCopy.place)}` : ''}</p>${mineCopy.why ? `<p class="why">${esc(mineCopy.why)}</p>` : ''}${mineCopy.copy ? `<p>${esc(mineCopy.copy)}</p>` : ''}</div>` : ''}
      <div class="records" hidden><h2>上榜紀錄</h2><ul></ul></div>
    </div></div>
    <div class="content">
      <div class="tabs" role="tablist" aria-label="內容">${tabs.map(([k, v]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" aria-controls="panel-${k}">${v}</button>`).join('')}</div>
      ${tabs.map(([k]) => `<div class="panel" role="tabpanel" id="panel-${k}" aria-labelledby="tab-${k}" tabindex="0" hidden></div>`).join('')}
      <footer class="book-foot"><label for="note">我的筆記</label>
        <textarea id="note" class="field" rows="5" placeholder="為什麼想讀、讀到哪裡、想到什麼"></textarea>
        <p class="note">${store.isPersistent() ? '輸入後自動儲存在這台裝置。' : '這個環境無法儲存，關閉頁面後筆記會消失。'}</p>
        <p class="note disclaimer">${b.custom ? '自己加的書，大綱由你貼上，AI 產生的內容可能有誤；引用前請查閱原書。' : DISCLAIMER}</p></footer>
    </div></article>`;

  const listenState = { lang: store.settings().audioLang ?? 'zh', index: null, indexLoaded: false, scripts: { zh: null, en: null }, loading: false, forceMode: null };
  const currentScript = () => listenState.scripts[listenState.lang];
  const updateListenHighlights = () => {
    const panel = el.querySelector('#panel-listen');
    const script = currentScript();
    if (!panel || panel.hidden || !script) return;
    const ps = player.getState();
    const isThis = ps.active && ps.book?.id === b.id && ps.lang === listenState.lang;
    const playBtn = panel.querySelector('[data-act="listen-toggle"]');
    if (playBtn) {
      const dur = player.estimateDurationSec(script);
      const saved = store.audioPos(b.id, listenState.lang);
      const canResume = !isThis && saved && saved.sec > 5 && saved.sec < dur - 5;
      playBtn.textContent = isThis && ps.playing ? '暫停播放' : canResume ? `繼續收聽（${player.formatTime(saved.sec)}）` : isThis ? '繼續播放' : '開始收聽';
    }
    const rateSel = panel.querySelector('[data-act="listen-rate"]');
    if (rateSel && document.activeElement !== rateSel) rateSel.value = String(store.settings().audioRate ?? 1);
    for (const btn of panel.querySelectorAll('.listen-sec')) {
      btn.classList.toggle('is-playing', isThis && Number(btn.dataset.lsec) === ps.sectionIndex);
    }
    for (const secEl of panel.querySelectorAll('.tx-section')) {
      secEl.classList.toggle('is-playing', isThis && Number(secEl.dataset.txSec) === ps.sectionIndex);
    }
    for (const turn of panel.querySelectorAll('.turn')) {
      turn.classList.toggle('is-playing', isThis && Number(turn.dataset.lsec) === ps.sectionIndex && Number(turn.dataset.lline) === ps.lineIndex);
    }
  };
  const renderListenPanel = () => {
    const panel = el.querySelector('#panel-listen');
    if (panel && !panel.hidden) {
      panel.innerHTML = listenTab(b, listenState);
      updateListenHighlights();
    }
  };
  const ensureListen = async (lang = listenState.lang) => {
    if (!listenState.indexLoaded) {
      listenState.loading = true;
      renderListenPanel();
      listenState.index = await loadPodcastIndex();
      listenState.indexLoaded = true;
      if (ctx.stale()) return;
    }
    if (lang === 'en') {
      if (!podcastMeta(listenState.index, b.id, 'en')) {
        listenState.loading = false;
        renderListenPanel();
        return;
      }
      if (!listenState.scripts.en) {
        listenState.loading = true;
        renderListenPanel();
        const pod = await loadPodcast(b.id, 'en');
        if (ctx.stale()) return;
        if (pod && (httpsUrl(pod.audio) || pod.sections?.length)) listenState.scripts.en = pod;
      }
    } else if (!listenState.scripts.zh) {
      listenState.loading = true;
      renderListenPanel();
      const pod = podcastMeta(listenState.index, b.id, 'zh') ? await loadPodcast(b.id, 'zh') : null;
      if (ctx.stale()) return;
      listenState.scripts.zh = (pod && (httpsUrl(pod.audio) || pod.sections?.length)) ? pod : player.buildFallbackScript(b);
    }
    listenState.loading = false;
    renderListenPanel();
  };
  const content = {
    guide: () => guideTab(b),
    chapters: () => chaptersTab(b),
    points: () => pointsTab(b),
    borrow: () => borrowTab(b, libs),
    listen: () => listenTab(b, listenState),
  };
  const progress = () => {
    const p = el.querySelector('#panel-chapters progress');
    if (!p) return;
    const n = store.readChapters(b.id).filter((i) => i < b.chapters.length).length;
    p.value = n;
    el.querySelector('#progress-text').textContent = `已讀 ${n}／${b.chapters.length}`;
  };
  const show = (key, focus = false) => {
    if (!tabs.some(([k]) => k === key)) key = tabs[0][0];
    lastTab.set(b.id, key);
    for (const t of el.querySelectorAll('[role=tab]')) {
      const on = t.dataset.tab === key;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
      const panel = el.querySelector(`#panel-${t.dataset.tab}`);
      panel.hidden = !on;
      if (on && !panel.innerHTML) { panel.innerHTML = content[key](); if (key === 'chapters') progress(); }
      if (on && key === 'listen') { ensureListen(); updateListenHighlights(); }
    }
    ctx.fit();
  };
  const toContent = () => el.querySelector('.content').scrollIntoView({ block: 'start' });
  show(lastTab.get(b.id) ?? tabs[0][0]);

  // 不等它：榜單載不到或很慢都不影響讀大綱
  loadLists().then((lists) => {
    const html = lists ? records(lists, b) : '';
    if (!html || ctx.stale()) return;
    el.querySelector('.records ul').innerHTML = html;
    el.querySelector('.records').hidden = false;
  });
  // 預先背景載入 Podcast 索引與講稿，點「收聽」時能在同一個手勢內同步 play()（iOS Safari 必要）
  if (b.outline) ensureListen(listenState.lang).catch(() => {});

  // 訂閱播放器狀態，切換書籍時自動退訂
  const unsubPlayer = player.subscribe(updateListenHighlights);
  ctx.signal.addEventListener('abort', unsubPlayer, { once: true });

  const area = el.querySelector('#note');
  area.value = store.note(b.id);
  area.oninput = () => store.setNote(b.id, area.value);

  el.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const { act, status, tab, go } = t.dataset;
    if (tab) {
      // 已經捲過分頁列時，切分頁要回到內容開頭
      const stuck = el.querySelector('.tabs').getBoundingClientRect().top <= parseFloat(getComputedStyle(el.querySelector('.tabs')).top) + 1;
      show(tab);
      if (stuck) toContent();
    }
    if (status) {
      const next = store.statusOf(b.id) === status ? null : status;
      store.setStatus(b.id, next);
      for (const x of el.querySelectorAll('[data-status]')) x.setAttribute('aria-pressed', x.dataset.status === next);
      el.querySelector('.stamp-slot').innerHTML = next === 'done' ? stamp() : '';
      toast(next ? `已標為「${store.STATUSES[next]}」` : '已從書單移除');
    }
    if (act === 'back') ctx.back();
    if (act === 'borrow') { show('borrow'); toContent(); el.querySelector('#tab-borrow').focus({ preventScroll: true }); }
    if (t.dataset.llang) {
      const nextLang = t.dataset.llang === 'en' ? 'en' : 'zh';
      if (nextLang !== listenState.lang) {
        if (player.getState().active && player.getState().book?.id === b.id) player.unlockAudio();
        listenState.lang = nextLang;
        store.setSetting('audioLang', nextLang);
        ensureListen(nextLang).then(() => {
          if (ctx.stale()) return;
          const sc = currentScript();
          const ps = player.getState();
          if (sc && ps.active && ps.book?.id === b.id) {
            player.playBook(b, sc.fallback ? null : sc, { forceMode: listenState.forceMode, lang: nextLang });
          }
        });
      }
      return;
    }
    if (act === 'listen') {
      show('listen');
      toContent();
      el.querySelector('#tab-listen')?.focus({ preventScroll: true });
      const ready = listenState.indexLoaded ? currentScript() : null;
      if (ready) {
        const ps = player.getState();
        if (!(ps.active && ps.book?.id === b.id && ps.lang === listenState.lang && ps.playing)) {
          player.playBook(b, ready.fallback ? null : ready, { forceMode: listenState.forceMode, lang: listenState.lang });
        }
        return;
      }
      player.unlockAudio();
      ensureListen(listenState.lang).then(async () => {
        if (ctx.stale()) return;
        let playLang = listenState.lang;
        if (playLang === 'en' && !listenState.scripts.en) {
          // 尚未製作英文版時，平滑退回中文大綱語音
          playLang = 'zh';
          await ensureListen('zh');
          if (ctx.stale()) return;
          listenState.lang = 'zh';
          renderListenPanel();
        }
        const sc = listenState.scripts[playLang];
        if (!sc) return;
        const ps = player.getState();
        if (!(ps.active && ps.book?.id === b.id && ps.lang === playLang && ps.playing)) {
          player.playBook(b, sc.fallback ? null : sc, { forceMode: listenState.forceMode, lang: playLang });
        }
      });
    }
    if (act === 'listen-toggle') {
      const sc = currentScript();
      if (!sc) return;
      const ps = player.getState();
      if (ps.active && ps.book?.id === b.id && ps.lang === listenState.lang) player.togglePlay();
      else player.playBook(b, sc.fallback ? null : sc, { forceMode: listenState.forceMode, lang: listenState.lang });
    }
    if (act === 'listen-restart') {
      const sc = currentScript();
      if (!sc) return;
      player.playBook(b, sc.fallback ? null : sc, { forceMode: listenState.forceMode, lang: listenState.lang, sec: 0, section: 0, line: 0, resume: false });
    }
    if (act === 'listen-mode') {
      const sc = currentScript();
      if (!sc || !httpsUrl(sc.audio)) return;
      listenState.forceMode = listenState.forceMode === 'tts' ? 'audio' : 'tts';
      renderListenPanel();
      const ps = player.getState();
      if (ps.active && ps.book?.id === b.id && ps.lang === listenState.lang) {
        player.playBook(b, sc, { forceMode: listenState.forceMode, lang: listenState.lang, section: ps.sectionIndex, line: ps.lineIndex, resume: false });
      }
      updateListenHighlights();
    }
    if (t.dataset.lsec !== undefined) {
      const sc = currentScript();
      if (!sc) return;
      const si = Number(t.dataset.lsec);
      const li = t.dataset.lline !== undefined ? Number(t.dataset.lline) : 0;
      const hasPre = !!httpsUrl(sc.audio);
      const targetMode = listenState.forceMode === 'tts' ? 'tts' : hasPre ? 'audio' : 'tts';
      const ps = player.getState();
      if (ps.active && ps.book?.id === b.id && ps.lang === listenState.lang && ps.mode === targetMode) {
        player.jumpToSection(si, li);
      } else {
        player.playBook(b, sc.fallback ? null : sc, { forceMode: listenState.forceMode, lang: listenState.lang, section: si, line: li, resume: false });
      }
    }
    if (act === 'expand' || act === 'collapse') for (const d of el.querySelectorAll('.chapter')) d.open = act === 'expand';
    if (go !== undefined) {
      const target = el.querySelector(`.chapter[data-i="${go}"]`);
      t.closest('details').open = false;
      target.open = true;
      target.querySelector('summary').focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
    if (act === 'prompt') copyOrShow(prompt(b), el.querySelector('#prompt-box'), '提示詞已複製，貼給任何 AI 即可');
    if (act === 'title') copyOrShow(b.title, el.querySelector('#title-box'), '書名已複製');
    if (act === 'points') {
      const text = `《${b.title}》重點整理\n\n${b.keyPoints.map((k, i) => `${i + 1}. ${k.title}：${k.text}`).join('\n')}\n\n${DISCLAIMER}`;
      copyOrShow(text, el.querySelector('#points-box'), '重點已複製');
    }
  };
  el.onchange = (e) => {
    if (e.target.dataset.act === 'listen-rate') {
      player.setRate(Number(e.target.value));
      return;
    }
    const i = e.target.dataset.read;
    if (i === undefined) return;
    store.setRead(b.id, Number(i), e.target.checked);
    e.target.closest('details').classList.toggle('read', e.target.checked);
    progress();
  };
  // toggle 事件不會冒泡，要用 capture
  el.addEventListener('toggle', (e) => {
    const i = e.target.dataset?.i;
    if (i === undefined) return;
    const set = openChapters.get(b.id) ?? new Set();
    if (e.target.open) set.add(Number(i)); else set.delete(Number(i));
    openChapters.set(b.id, set);
  }, { capture: true, signal: ctx.signal });
  el.onkeydown = (e) => {
    if (e.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const keys = tabs.map(([k]) => k);
    const i = keys.indexOf(e.target.dataset.tab);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
    show(keys[next], true);
  };
  el.onsubmit = (e) => {
    e.preventDefault();
    const { errors, book } = parsePasted(e.target.querySelector('textarea').value);
    if (errors.length) {
      e.target.querySelector('.errors').innerHTML = errors.slice(0, 8).map((x) => `<li>${esc(x)}</li>`).join('');
      return;
    }
    store.setOutline(b.id, book);
    openChapters.delete(b.id);
    toast('大綱已存入');
    ctx.rerender();
  };
}
