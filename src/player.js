// 混合式 Podcast 語音播放器：有預錄音檔就走 <audio>，沒有或離線就退回瀏覽器語音。
import * as store from './store.js';
import { esc, httpsUrl, toast } from './ui.js';

const CHARS_PER_SEC = 4.2; // 台灣中文口語約 250 字/分
const WORDS_PER_SEC = 2.6; // 英文 Podcast 約 155 words/min
const MAX_TTS_CHUNK_ZH = 120;
const MAX_TTS_CHUNK_EN = 220;

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z" fill="currentColor" stroke="none"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/></svg>';
const ICON_BACK15 = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6L5 12l6 6M19 6l-6 6 6 6"/></svg>';
const ICON_FWD15 = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6l6 6-6 6M13 6l6 6-6 6"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

const listeners = new Set();
const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
let audioEl = null;
let audioUnlocked = false;
let playSeq = 0;
let audioUrls = [];
let audioUrlIdx = 0;
let activeBlobUrl = '';
let loadedTrackKey = '';
let pendingSeekSec = null;
let isScrubbing = false;
let lastShellKey = '';
let activeUtterance = null;
let playerEl = null;
let playToken = 0;
let lastSaveAt = 0;
let initialized = false;
let zhVoices = [];
let enVoices = [];

const state = {
  active: false,
  playing: false,
  mode: 'tts', // 'audio' | 'tts'
  lang: 'zh', // 'zh' | 'en'
  book: null,
  bookData: null,
  script: null,
  hasAudio: false,
  sectionIndex: 0,
  lineIndex: 0,
  currentSec: 0,
  durationSec: 0,
  rate: 1,
  error: '',
};

const emit = () => {
  renderPlayer();
  for (const fn of listeners) {
    try { fn(getState()); } catch { /* 單一訂閱者失敗不影響播放器 */ }
  }
};

export function getState() {
  return { ...state };
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function textDurationSec(text, lang) {
  const s = String(text ?? '').trim();
  if (!s) return 0;
  if (lang === 'en') return s.split(/\s+/).length / WORDS_PER_SEC + 0.3;
  return [...s].length / CHARS_PER_SEC + 0.35;
}

export function estimateDurationSec(script) {
  if (!script?.sections?.length) return 0;
  if (Number.isInteger(script.durationSec) && script.durationSec > 0) return script.durationSec;
  const lang = script.lang === 'en' ? 'en' : 'zh';
  let elapsed = 0;
  for (const s of script.sections) {
    for (const l of s.lines ?? []) elapsed += textDurationSec(l.text, lang);
    elapsed += 0.8;
  }
  return Math.max(10, Math.round(elapsed));
}

// 把既有書籍大綱串接成自然口語轉場的講稿，全站 626 本立刻能聽
export function buildFallbackScript(book) {
  const sections = [];
  const push = (title, texts) => {
    const lines = texts.map((t) => String(t ?? '').trim()).filter(Boolean).map((text) => ({ speaker: 'N', text }));
    if (lines.length) sections.push({ title, startSec: 0, lines });
  };

  const intro = [];
  if (book.title) intro.push(`今天來聽《${book.title}》${book.author ? `，作者是${book.author}` : ''}${book.year ? `，初版於${book.year < 0 ? `西元前${-book.year}` : book.year}年` : ''}。`);
  if (book.oneLiner) intro.push(`用一句話說出這本書的核心主張：${book.oneLiner}`);
  if (book.guide?.length) intro.push(...book.guide);
  push('開場與導讀', intro);

  if (book.philosophy?.length) {
    push('作者的核心理念', ['理解一本書，除了結論，也值得先看作者背後的出發點。', ...book.philosophy]);
  }

  if (book.chapters?.length) {
    const lines = [];
    if (book.structureNote) lines.push(book.structureNote);
    for (const c of book.chapters) {
      const head = [c.no, c.title].filter(Boolean).join('，');
      lines.push(`${head}。${c.outline ?? ''}`);
      if (c.points?.length) lines.push(`這一段的重點是：${c.points.join('；')}。`);
    }
    push('章節大綱導覽', lines);
  }

  if (book.keyPoints?.length || book.concepts?.length) {
    const lines = [];
    if (book.keyPoints?.length) {
      lines.push('接下來整理全書的幾個關鍵重點。');
      book.keyPoints.forEach((k, i) => lines.push(`第${i + 1}點，${k.title}。${k.text}`));
    }
    if (book.concepts?.length) {
      lines.push('書裡有幾個常出現的名詞，順便釐清一下。');
      for (const c of book.concepts) lines.push(`${c.term}：${c.text}`);
    }
    push('重點與名詞整理', lines);
  }

  const tail = [];
  if (book.forWhom) tail.push(`這本書適合誰讀？${book.forWhom}`);
  if (book.howToRead) tail.push(`如果想借回來讀，建議的讀法是：${book.howToRead}`);
  if (book.critique) tail.push(`最後也提醒一下這本書的爭議與限制。${book.critique}`);
  tail.push(`以上就是《${book.title}》的讀前大綱語音。提醒你，這段內容是由 AI 依公開資料與背景知識整理，寫報告或引用前請查閱原書。`);
  push('適合誰、怎麼讀與爭議', tail);

  let elapsed = 0;
  for (const s of sections) {
    s.startSec = Math.round(elapsed);
    for (const l of s.lines) elapsed += [...l.text].length / CHARS_PER_SEC + 0.35;
    elapsed += 0.8;
  }

  return {
    id: book.id,
    title: book.title,
    format: 'monologue',
    hosts: [{ id: 'N', name: '導讀' }],
    audio: null,
    durationSec: Math.round(elapsed),
    sections,
    fallback: true,
  };
}

function getSpeech() {
  try { return globalThis.speechSynthesis ?? null; } catch { return null; }
}

function refreshVoices() {
  const synth = getSpeech();
  if (!synth) return;
  try {
    const all = synth.getVoices() ?? [];
    zhVoices = all.filter((v) => /zh[-_](TW|Hant)/i.test(v.lang))
      .concat(all.filter((v) => /^zh/i.test(v.lang) && !/zh[-_](TW|Hant)/i.test(v.lang)));
    enVoices = all.filter((v) => /en[-_]US/i.test(v.lang))
      .concat(all.filter((v) => /^en/i.test(v.lang) && !/en[-_]US/i.test(v.lang)));
  } catch { zhVoices = []; enVoices = []; }
}

function splitChunks(text, lang = 'zh') {
  const s = String(text ?? '').trim();
  const maxLen = lang === 'en' ? MAX_TTS_CHUNK_EN : MAX_TTS_CHUNK_ZH;
  if ([...s].length <= maxLen) return s ? [s] : [];
  const parts = lang === 'en'
    ? (s.match(/[^.!?;]+[.!?;]?\s*/g) ?? [s])
    : (s.match(/[^。！？；\n]+[。！？；\n]?/g) ?? [s]);
  const out = [];
  let buf = '';
  for (const part of parts) {
    if ([...buf].length + [...part].length > maxLen && buf) {
      out.push(buf.trim());
      buf = part;
    } else {
      buf += part;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  // 萬一有超長無標點句子，硬切
  return out.flatMap((c) => {
    const arr = [...c];
    if (arr.length <= maxLen) return [c];
    const sliced = [];
    for (let i = 0; i < arr.length; i += maxLen) sliced.push(arr.slice(i, i + maxLen).join(''));
    return sliced;
  });
}

function sectionAtSec(script, sec) {
  const list = script?.sections ?? [];
  if (!list.length) return 0;
  let idx = 0;
  for (let i = 0; i < list.length; i++) {
    if ((list[i].startSec ?? 0) <= sec + 0.5) idx = i;
    else break;
  }
  return idx;
}

function estimateSecAt(script, sIdx, lIdx) {
  const sections = script?.sections ?? [];
  const lang = script?.lang === 'en' ? 'en' : 'zh';
  let sec = 0;
  for (let i = 0; i < sIdx && i < sections.length; i++) {
    for (const l of sections[i].lines ?? []) sec += textDurationSec(l.text, lang);
    sec += 0.8;
  }
  const cur = sections[sIdx]?.lines ?? [];
  for (let j = 0; j < lIdx && j < cur.length; j++) sec += textDurationSec(cur[j].text, lang);
  return Math.round(sec);
}

function saveProgress(force = false) {
  if (!state.book?.id) return;
  const now = Date.now();
  if (!force && now - lastSaveAt < 3000) return;
  lastSaveAt = now;
  store.setAudioPos(state.book.id, {
    sec: Math.floor(state.currentSec),
    section: state.sectionIndex,
    line: state.lineIndex,
  }, state.lang);
}

function revokeBlobUrl() {
  if (activeBlobUrl) {
    try { URL.revokeObjectURL(activeBlobUrl); } catch { /* 忽略 */ }
    activeBlobUrl = '';
  }
}

function trackKey() {
  return `${state.book?.id ?? ''}|${state.lang}|${state.script?.audio ?? ''}`;
}

function audioCandidates(rawUrl) {
  const valid = httpsUrl(rawUrl);
  if (!valid) return [];
  const m = valid.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/([^/?#]+\.mp3)$/i);
  if (m) {
    try {
      const localUrl = new URL(`audio/${encodeURIComponent(decodeURIComponent(m[1]))}`, document.baseURI).href;
      return [
        { kind: 'url', url: localUrl },
        { kind: 'blob', url: localUrl },
        { kind: 'url', url: valid },
      ];
    } catch { /* fallback to original URL */ }
  }
  return [{ kind: 'url', url: valid }];
}

export function unlockAudio() {
  if (!audioEl || audioUnlocked || state.playing) return;
  try {
    if (!audioEl.src) {
      audioEl.src = SILENT_WAV;
      const p = audioEl.play();
      if (p?.then) {
        p.then(() => {
          audioUnlocked = true;
          if (audioEl.src === SILENT_WAV) {
            try { audioEl.pause(); } catch { /* 忽略 */ }
            audioEl.removeAttribute('src');
            audioEl.load();
          }
        }).catch(() => {});
      }
    }
  } catch { /* 忽略 */ }
}

function updateMediaSession() {
  try {
    const ms = globalThis.navigator?.mediaSession;
    if (!ms || !state.active || !state.book) return;
    if (typeof globalThis.MediaMetadata === 'function') {
      const sec = state.script?.sections?.[state.sectionIndex];
      const isEn = state.lang === 'en';
      const artwork = [];
      try {
        artwork.push(
          { src: new URL('icons/icon-192.png', document.baseURI).href, sizes: '192x192', type: 'image/png' },
          { src: new URL('icons/icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' },
        );
      } catch { /* 忽略 */ }
      ms.metadata = new MediaMetadata({
        title: sec?.title ? `${isEn ? state.script.title : state.book.title}｜${sec.title}` : (isEn ? state.script.title : state.book.title),
        artist: state.book.author || (isEn ? 'Before Reading' : '讀前說書'),
        album: isEn ? 'Before Reading Podcast' : (state.script?.format === 'dialogue' ? '讀前說書（雙人 Podcast）' : '讀前說書'),
        artwork,
      });
    }
    ms.playbackState = state.playing ? 'playing' : 'paused';
    if (state.mode === 'audio' && state.durationSec > 0 && typeof ms.setPositionState === 'function') {
      try {
        ms.setPositionState({
          duration: state.durationSec,
          playbackRate: state.rate,
          position: Math.max(0, Math.min(state.currentSec, state.durationSec)),
        });
      } catch { /* 忽略不合法數值或舊瀏覽器 */ }
    }
  } catch { /* 沙盒或舊瀏覽器忽略 */ }
}

function cancelTTS() {
  playToken++;
  activeUtterance = null;
  const synth = getSpeech();
  if (!synth) return;
  try {
    if (synth.speaking || synth.pending) synth.cancel();
  } catch { /* 忽略 */ }
}

function pauseAudio() {
  if (!audioEl) return;
  try { audioEl.pause(); } catch { /* 忽略 */ }
}

function speakFrom(sIdx, lIdx) {
  const synth = getSpeech();
  if (!synth || typeof globalThis.SpeechSynthesisUtterance !== 'function') {
    state.playing = false;
    state.error = '這個瀏覽器不支援語音朗讀，你可以直接閱讀下方講稿。';
    toast(state.error);
    emit();
    return;
  }
  const sections = state.script?.sections ?? [];
  if (!sections.length) return;
  cancelTTS();
  const myToken = playToken;
  state.error = '';
  state.playing = true;
  state.sectionIndex = Math.max(0, Math.min(sIdx, sections.length - 1));
  state.lineIndex = Math.max(0, lIdx);
  state.currentSec = estimateSecAt(state.script, state.sectionIndex, state.lineIndex);
  emit();
  updateMediaSession();

  refreshVoices();
  try { if (synth.paused) synth.resume(); } catch { /* 忽略 */ }

  const playNext = (si, li, chunkIdx) => {
    if (myToken !== playToken || !state.playing) return;
    if (si >= sections.length) {
      activeUtterance = null;
      state.playing = false;
      state.currentSec = state.durationSec;
      saveProgress(true);
      updateMediaSession();
      emit();
      return;
    }
    const lines = sections[si].lines ?? [];
    if (li >= lines.length) {
      playNext(si + 1, 0, 0);
      return;
    }
    if (state.sectionIndex !== si || state.lineIndex !== li) {
      state.sectionIndex = si;
      state.lineIndex = li;
      state.currentSec = estimateSecAt(state.script, si, li);
      saveProgress();
      updateMediaSession();
      emit();
    }
    const line = lines[li];
    const chunks = splitChunks(line.text, state.lang);
    if (chunkIdx >= chunks.length) {
      playNext(si, li + 1, 0);
      return;
    }
    const utter = new SpeechSynthesisUtterance(chunks[chunkIdx]);
    activeUtterance = utter;
    const voices = state.lang === 'en' ? enVoices : zhVoices;
    utter.lang = state.lang === 'en' ? 'en-US' : 'zh-TW';
    utter.rate = state.rate;
    if (line.speaker === 'B') {
      if (voices.length >= 2) utter.voice = voices[1];
      else if (voices[0]) utter.voice = voices[0];
      utter.pitch = voices.length >= 2 ? 1.0 : 0.94;
    } else {
      if (voices[0]) utter.voice = voices[0];
      utter.pitch = line.speaker === 'A' ? 1.04 : 1.0;
    }
    utter.onend = () => {
      if (myToken !== playToken) return;
      if (activeUtterance === utter) activeUtterance = null;
      playNext(si, li, chunkIdx + 1);
    };
    utter.onerror = (ev) => {
      if (myToken !== playToken) return;
      if (activeUtterance === utter) activeUtterance = null;
      if (ev?.error === 'canceled' || ev?.error === 'interrupted') return;
      state.playing = false;
      state.error = '語音朗讀暫時無法播放，請再試一次或改讀下方文字稿。';
      emit();
    };
    try { synth.speak(utter); } catch {
      activeUtterance = null;
      state.playing = false;
      state.error = '瀏覽器擋下了自動語音播放，請再按一次播放鍵。';
      emit();
    }
  };

  playNext(state.sectionIndex, state.lineIndex, 0);
}

function fallbackAudioToTTS() {
  state.playing = false;
  if (!state.script?.sections?.length) {
    if (state.lang === 'zh' && state.bookData) {
      toast('預錄音檔目前播不了，改用瀏覽器語音朗讀大綱');
      state.script = buildFallbackScript(state.bookData);
      state.mode = 'tts';
      speakFrom(0, 0);
    } else {
      toast('預錄音檔暫時無法載入，請確認網路連線後再試');
      emit();
    }
    return;
  }
  toast('預錄音檔目前播不了，改用瀏覽器語音朗讀');
  state.mode = 'tts';
  speakFrom(state.sectionIndex, state.lineIndex);
}

function tryNextCandidate(idx, seq) {
  if (seq !== playSeq || idx !== audioUrlIdx || state.mode !== 'audio' || !state.playing) return;
  if (audioUrlIdx + 1 < audioUrls.length) {
    startAudioCandidate(audioUrlIdx + 1, seq);
    return;
  }
  fallbackAudioToTTS();
}

function playElementForCandidate(idx, seq, srcUrl, { isSameLoaded = false } = {}) {
  const needsSrc = audioEl.src !== srcUrl;
  if (needsSrc) audioEl.src = srcUrl;
  audioEl.playbackRate = state.rate;
  if (pendingSeekSec !== null && pendingSeekSec > 0 && audioEl.readyState >= 1) {
    const target = isFinite(audioEl.duration)
      ? Math.min(pendingSeekSec, Math.max(0, audioEl.duration - 0.5))
      : pendingSeekSec;
    if (!isSameLoaded || Math.abs((audioEl.currentTime || 0) - target) >= 1.0) {
      try { audioEl.currentTime = target; } catch { /* 忽略 */ }
    }
    pendingSeekSec = null;
  } else if (pendingSeekSec === 0 && isSameLoaded && audioEl.readyState >= 1) {
    if ((audioEl.currentTime || 0) >= 1.0) {
      try { audioEl.currentTime = 0; } catch { /* 忽略 */ }
    }
    pendingSeekSec = null;
  }
  const p = audioEl.play();
  state.playing = true;
  emit();
  updateMediaSession();
  p?.then?.(() => { audioUnlocked = true; }).catch((err) => {
    if (seq !== playSeq || idx !== audioUrlIdx || state.mode !== 'audio' || !state.playing) return;
    if (err?.name === 'AbortError') return;
    if (err?.name === 'NotAllowedError') {
      state.playing = false;
      toast('請再點一次播放鍵開始收聽');
      updateMediaSession();
      emit();
      return;
    }
    tryNextCandidate(idx, seq);
  });
}

function startAudioCandidate(idx, seq) {
  audioUrlIdx = idx;
  const cand = audioUrls[idx];
  if (!cand) {
    fallbackAudioToTTS();
    return;
  }
  if (cand.kind === 'blob') {
    state.playing = true;
    emit();
    updateMediaSession();
    fetch(cand.url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        if (seq !== playSeq || idx !== audioUrlIdx || state.mode !== 'audio' || !state.playing) return;
        revokeBlobUrl();
        activeBlobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
        loadedTrackKey = trackKey();
        playElementForCandidate(idx, seq, activeBlobUrl, { isSameLoaded: false });
      })
      .catch(() => {
        tryNextCandidate(idx, seq);
      });
    return;
  }
  const isSameLoaded = audioEl.src === cand.url;
  loadedTrackKey = trackKey();
  playElementForCandidate(idx, seq, cand.url, { isSameLoaded });
}

function playAudioFrom(sec) {
  const key = trackKey();
  const sameBlob = !!activeBlobUrl && loadedTrackKey === key && audioEl.src === activeBlobUrl;
  const nextUrls = audioCandidates(state.script?.audio);
  if (!nextUrls.length) {
    state.mode = 'tts';
    speakFrom(state.sectionIndex, state.lineIndex);
    return;
  }
  cancelTTS();
  state.mode = 'audio';
  state.error = '';
  const seq = ++playSeq;
  pendingSeekSec = Math.max(0, Number(sec) || 0);
  if (sameBlob) {
    audioUrls = [{ kind: 'url', url: activeBlobUrl }];
    audioUrlIdx = 0;
    playElementForCandidate(0, seq, activeBlobUrl, { isSameLoaded: true });
    return;
  }
  if (loadedTrackKey !== key) {
    revokeBlobUrl();
    loadedTrackKey = key;
  }
  audioUrls = nextUrls;
  startAudioCandidate(0, seq);
}

export function playBook(book, podcast = null, { forceMode = null, section = null, line = null, sec = null, resume = true, lang = null } = {}) {
  if (!book) return;
  const hasPodcast = !!(podcast && (httpsUrl(podcast.audio) || podcast.sections?.length));
  const script = hasPodcast ? podcast : buildFallbackScript(book);
  const scriptLang = lang === 'en' || script.lang === 'en' ? 'en' : 'zh';
  const audioUrl = httpsUrl(script.audio);
  const hasAudio = !!audioUrl;
  const desiredMode = forceMode === 'tts' && script.sections?.length ? 'tts' : forceMode === 'audio' && hasAudio ? 'audio' : hasAudio ? 'audio' : 'tts';

  const sameBook = state.active && state.book?.id === book.id && state.lang === scriptLang && state.script?.fallback === script.fallback;
  state.active = true;
  state.lang = scriptLang;
  state.book = { id: book.id, title: book.title, author: book.author ?? '' };
  state.bookData = book;
  state.script = script;
  state.hasAudio = hasAudio;
  state.mode = desiredMode;
  state.rate = store.settings().audioRate ?? 1;
  state.durationSec = estimateDurationSec(script);

  const saved = resume && !sameBook && section === null && sec === null ? store.audioPos(book.id, scriptLang) : null;
  const startSec = sec ?? saved?.sec ?? (section !== null ? script.sections?.[section]?.startSec ?? 0 : 0);
  const maxSecIdx = Math.max(0, (script.sections?.length ?? 0) - 1);
  const startSection = section ?? saved?.section ?? sectionAtSec(script, startSec);
  const startLine = line ?? (section !== null ? 0 : saved?.line ?? 0);

  state.sectionIndex = Math.max(0, Math.min(startSection, maxSecIdx));
  state.lineIndex = Math.max(0, startLine);
  state.currentSec = startSec;

  if (desiredMode === 'audio') playAudioFrom(startSec);
  else {
    pauseAudio();
    speakFrom(state.sectionIndex, state.lineIndex);
  }
}

export function togglePlay() {
  if (!state.active || !state.book) return;
  if (state.playing) pause();
  else if (state.mode === 'audio') playAudioFrom(state.currentSec >= state.durationSec - 1 ? 0 : state.currentSec);
  else speakFrom(state.sectionIndex, state.lineIndex);
}

export function pause() {
  if (!state.active) return;
  state.playing = false;
  if (state.mode === 'audio') pauseAudio();
  else cancelTTS();
  saveProgress(true);
  updateMediaSession();
  emit();
}

export function stop() {
  saveProgress(true);
  state.active = false;
  state.playing = false;
  state.error = '';
  playSeq++;
  pendingSeekSec = null;
  cancelTTS();
  pauseAudio();
  revokeBlobUrl();
  loadedTrackKey = '';
  updateMediaSession();
  emit();
}

export function seekToSec(sec) {
  if (!state.active || !state.script) return;
  const target = Math.max(0, Math.min(Number(sec) || 0, state.durationSec || 0));
  state.currentSec = target;
  state.sectionIndex = sectionAtSec(state.script, target);
  if (state.mode === 'audio' && audioEl) {
    try { audioEl.currentTime = target; } catch { /* 忽略 */ }
    saveProgress(true);
    updateMediaSession();
    emit();
  } else {
    state.lineIndex = 0;
    if (state.playing) speakFrom(state.sectionIndex, 0);
    else { saveProgress(true); updateMediaSession(); emit(); }
  }
}

export function jumpToSection(sectionIdx, lineIdx = 0) {
  if (!state.active || !state.script) return;
  const max = state.script.sections.length - 1;
  const si = Math.max(0, Math.min(sectionIdx, max));
  const li = Math.max(0, lineIdx);
  state.sectionIndex = si;
  state.lineIndex = li;
  if (state.mode === 'audio') {
    const sec = state.script.sections[si]?.startSec ?? 0;
    state.currentSec = sec;
    playAudioFrom(sec);
  } else {
    speakFrom(si, li);
  }
}

export function setRate(rate) {
  const num = Number(rate);
  if (!store.AUDIO_RATES.includes(num)) return;
  state.rate = num;
  store.setSetting('audioRate', num);
  if (state.mode === 'audio' && audioEl) audioEl.playbackRate = num;
  else if (state.active && state.playing) speakFrom(state.sectionIndex, state.lineIndex);
  updateMediaSession();
  emit();
}

function cycleRate() {
  const i = store.AUDIO_RATES.indexOf(state.rate);
  setRate(store.AUDIO_RATES[(i + 1) % store.AUDIO_RATES.length]);
}

function bindMediaSession() {
  try {
    const ms = globalThis.navigator?.mediaSession;
    if (!ms?.setActionHandler) return;
    ms.setActionHandler('play', () => { if (state.active && !state.playing) togglePlay(); });
    ms.setActionHandler('pause', () => { if (state.active && state.playing) pause(); });
    ms.setActionHandler('seekbackward', () => {
      if (state.mode === 'audio') seekToSec(state.currentSec - 15);
      else jumpToSection(state.sectionIndex - 1);
    });
    ms.setActionHandler('seekforward', () => {
      if (state.mode === 'audio') seekToSec(state.currentSec + 15);
      else jumpToSection(state.sectionIndex + 1);
    });
    ms.setActionHandler('previoustrack', () => jumpToSection(state.sectionIndex - 1));
    ms.setActionHandler('nexttrack', () => jumpToSection(state.sectionIndex + 1));
    ms.setActionHandler('seekto', (d) => { if (typeof d?.seekTime === 'number') seekToSec(d.seekTime); });
  } catch { /* 忽略 */ }
}

function renderPlayer() {
  if (!playerEl) return;
  document.body.classList.toggle('has-player', state.active);
  playerEl.hidden = !state.active;
  if (!state.active || !state.book) {
    lastShellKey = '';
    isScrubbing = false;
    playerEl.innerHTML = '';
    return;
  }
  const secTitle = state.script?.sections?.[state.sectionIndex]?.title
    || (state.script?.provider === 'notebooklm' ? 'NotebookLM' : state.book.author || '');
  const maxSec = Math.max(1, Math.floor(state.durationSec));
  const curSec = Math.max(0, Math.min(Math.floor(state.currentSec), maxSec));
  const modeLabel = state.mode === 'audio' ? '預錄' : '朗讀';
  const langLabel = state.lang === 'en' ? 'EN' : '中文';
  const shellKey = `${state.book.id}|${state.lang}|${state.mode}|${state.playing}|${state.rate}|${secTitle}`;

  // 播放中只就地更新時間與進度條，避免 iOS 觸控拖曳或點擊被 innerHTML 重繪打斷
  if (playerEl.firstElementChild && shellKey === lastShellKey) {
    const range = playerEl.querySelector('.player-range');
    const times = playerEl.querySelectorAll('.player-time');
    if (range) {
      range.max = String(maxSec);
      if (!isScrubbing) range.value = String(curSec);
    }
    if (times[0] && !isScrubbing) times[0].textContent = formatTime(curSec);
    if (times[1]) times[1].textContent = formatTime(maxSec);
    return;
  }

  lastShellKey = shellKey;
  playerEl.innerHTML = `<div class="player-in">
    <div class="player-progress">
      <span class="player-time">${formatTime(curSec)}</span>
      <input type="range" class="player-range" min="0" max="${maxSec}" value="${curSec}" aria-label="播放進度">
      <span class="player-time">${formatTime(maxSec)}</span>
    </div>
    <div class="player-row">
      <a class="player-meta" href="#book-${esc(state.book.id)}">
        <b class="serif">${esc(state.book.title)}</b>
        <span>${esc(langLabel)}・${esc(modeLabel)}${secTitle ? `・${esc(secTitle)}` : ''}</span>
      </a>
      <div class="player-controls">
        <button type="button" class="icon-btn" data-p="back" aria-label="${state.mode === 'audio' ? '倒退 15 秒' : '上一段'}">${ICON_BACK15}</button>
        <button type="button" class="icon-btn player-play" data-p="toggle" aria-label="${state.playing ? '暫停' : '播放'}">${state.playing ? ICON_PAUSE : ICON_PLAY}</button>
        <button type="button" class="icon-btn" data-p="fwd" aria-label="${state.mode === 'audio' ? '快轉 15 秒' : '下一段'}">${ICON_FWD15}</button>
        <button type="button" class="player-rate" data-p="rate" aria-label="切換倍速">${state.rate}×</button>
        <button type="button" class="icon-btn" data-p="close" aria-label="關閉播放器">${ICON_CLOSE}</button>
      </div>
    </div>
  </div>`;
}

export function initPlayer() {
  if (initialized) return;
  initialized = true;
  playerEl = document.getElementById('player');
  state.rate = store.settings().audioRate ?? 1;

  audioEl = document.createElement('audio');
  audioEl.preload = 'metadata';
  audioEl.playsInline = true;
  audioEl.setAttribute('playsinline', '');
  audioEl.setAttribute('webkit-playsinline', '');
  audioEl.hidden = true;
  document.body.append(audioEl);

  const applyPendingSeek = () => {
    if (audioEl.src === SILENT_WAV || !state.active || state.mode !== 'audio') return;
    if (isFinite(audioEl.duration) && audioEl.duration > 0) {
      state.durationSec = Math.round(audioEl.duration);
    }
    if (pendingSeekSec !== null && pendingSeekSec > 0 && audioEl.readyState >= 1) {
      const target = isFinite(audioEl.duration)
        ? Math.min(pendingSeekSec, Math.max(0, audioEl.duration - 0.5))
        : pendingSeekSec;
      try { audioEl.currentTime = target; } catch { /* 忽略 */ }
      pendingSeekSec = null;
    }
    updateMediaSession();
    emit();
  };
  audioEl.addEventListener('loadedmetadata', applyPendingSeek);
  audioEl.addEventListener('canplay', applyPendingSeek);
  audioEl.addEventListener('timeupdate', () => {
    if (audioEl.src === SILENT_WAV || state.mode !== 'audio' || !state.active) return;
    state.currentSec = audioEl.currentTime || 0;
    const nextSecIdx = sectionAtSec(state.script, state.currentSec);
    if (nextSecIdx !== state.sectionIndex) {
      state.sectionIndex = nextSecIdx;
      updateMediaSession();
    }
    saveProgress();
    emit();
  });
  audioEl.addEventListener('ended', () => {
    if (audioEl.src === SILENT_WAV || state.mode !== 'audio' || !state.active) return;
    state.playing = false;
    state.currentSec = state.durationSec;
    saveProgress(true);
    updateMediaSession();
    emit();
  });
  audioEl.addEventListener('error', () => {
    if (!audioEl.src || audioEl.src === SILENT_WAV || state.mode !== 'audio' || !state.active || !state.playing) return;
    tryNextCandidate(audioUrlIdx, playSeq);
  });

  refreshVoices();
  try { getSpeech()?.addEventListener?.('voiceschanged', refreshVoices); } catch { /* 忽略 */ }
  bindMediaSession();

  if (playerEl) {
    const startScrub = (e) => {
      if (e.target.classList?.contains('player-range')) isScrubbing = true;
    };
    const endScrub = () => { isScrubbing = false; };
    playerEl.addEventListener('pointerdown', startScrub);
    playerEl.addEventListener('touchstart', startScrub, { passive: true });
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('touchend', endScrub, { passive: true });
    window.addEventListener('pointercancel', endScrub);
    window.addEventListener('touchcancel', endScrub);
    playerEl.addEventListener('input', (e) => {
      if (!e.target.classList?.contains('player-range')) return;
      isScrubbing = true;
      const t = playerEl.querySelector('.player-time');
      if (t) t.textContent = formatTime(Number(e.target.value));
    });
    playerEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-p]');
      if (!btn) return;
      const act = btn.dataset.p;
      if (act === 'toggle') togglePlay();
      if (act === 'back') {
        if (state.mode === 'audio') seekToSec(state.currentSec - 15);
        else jumpToSection(state.sectionIndex - 1);
      }
      if (act === 'fwd') {
        if (state.mode === 'audio') seekToSec(state.currentSec + 15);
        else jumpToSection(state.sectionIndex + 1);
      }
      if (act === 'rate') cycleRate();
      if (act === 'close') stop();
    });
    playerEl.addEventListener('change', (e) => {
      if (e.target.classList?.contains('player-range')) {
        isScrubbing = false;
        seekToSec(Number(e.target.value));
      }
    });
  }
}
