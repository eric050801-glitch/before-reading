// localStorage 讀寫。無痕模式或沙盒裡可能整個不能用，所以記憶體裡永遠有一份。
import { sanitizeOutline } from './data.js';

const KEY = 'duqian.v1';
export const STATUSES = { want: '想讀', reading: '在讀', done: '讀完' };
const ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/i;

const blank = () => ({ version: 1, lists: {}, progress: {}, notes: {}, custom: {}, owned: {}, audioPos: {}, searchHistory: [], settings: { fontSize: 'normal', theme: 'system', view: 'spine', sort: 'title', favorites: [], audioRate: 1, audioLang: 'zh' } });
const MAX_HISTORY = 20;
export const AUDIO_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
export const AUDIO_LANGS = ['zh', 'en'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const validId = (id) => ID_RE.test(id) && !(id in Object.prototype);

export function cleanCustom(c, id) {
  if (!isObj(c) || !str(c.title).trim()) return null;
  const book = {
    id, title: str(c.title).trim(), author: str(c.author), originalTitle: str(c.originalTitle), language: str(c.language, 40),
    languageCode: str(c.languageCode, 12), category: str(c.category, 40), year: Number.isInteger(c.year) ? c.year : null,
    isbn: str(c.isbn, 20), outline: null,
  };
  if (c.outline) book.outline = sanitizeOutline(c.outline).book;
  return book;
}

// 任何來源（本機或匯入檔）都先過這裡，格式不對的部分直接丟掉
function clean(raw) {
  const s = blank();
  if (!isObj(raw)) return s;
  const each = (obj, fn) => { if (isObj(obj)) for (const [id, v] of Object.entries(obj)) if (validId(id)) fn(id, v); };
  each(raw.lists, (id, v) => {
    if (isObj(v) && Object.hasOwn(STATUSES, v.status)) s.lists[id] = { status: v.status, updatedAt: Number(v.updatedAt) || 0 };
  });
  each(raw.progress, (id, v) => { if (Array.isArray(v)) s.progress[id] = [...new Set(v.filter((n) => Number.isInteger(n) && n >= 0 && n < 500))]; });
  each(raw.notes, (id, v) => { if (str(v, 100000)) s.notes[id] = str(v, 100000); });
  each(raw.custom, (id, v) => { const c = id.startsWith('u-') && cleanCustom(v, id); if (c) s.custom[id] = c; });
  each(raw.owned, (id, v) => {
    if (isObj(v)) s.owned[id] = { place: str(v.place, 80).trim(), copy: str(v.copy, 200).trim(), why: str(v.why, 400).trim(), updatedAt: Number(v.updatedAt) || 0 };
  });
  each(raw.audioPos, (id, v) => {
    if (!isObj(v)) return;
    s.audioPos[id] = {
      sec: Math.max(0, Number(v.sec) || 0),
      section: Math.max(0, Math.floor(Number(v.section) || 0)),
      line: Math.max(0, Math.floor(Number(v.line) || 0)),
      updatedAt: Number(v.updatedAt) || 0,
    };
  });
  if (Array.isArray(raw.searchHistory)) {
    const seen = new Set();
    for (const item of raw.searchHistory) {
      const q = str(item, 100).trim();
      const k = q.toLowerCase();
      if (!q || seen.has(k)) continue;
      seen.add(k);
      s.searchHistory.push(q);
      if (s.searchHistory.length >= MAX_HISTORY) break;
    }
  }
  const t = isObj(raw.settings) ? raw.settings : {};
  const pick = (k, allowed) => { if (allowed.includes(t[k])) s.settings[k] = t[k]; };
  pick('fontSize', ['small', 'normal', 'large']);
  pick('theme', ['system', 'light', 'dark']);
  pick('view', ['spine', 'list']);
  pick('sort', ['title', 'year', 'difficulty']);
  pick('audioRate', AUDIO_RATES);
  pick('audioLang', AUDIO_LANGS);
  if (Array.isArray(t.favorites)) s.settings.favorites = [...new Set(t.favorites.filter((x) => typeof x === 'string' && validId(x)))].slice(0, 50);
  return s;
}

let state = blank();
let persistent = true;

export function load() {
  try {
    const text = globalThis.localStorage.getItem(KEY);
    if (text) {
      try { state = clean(JSON.parse(text)); } catch { state = blank(); }
    } else {
      globalThis.localStorage.setItem(KEY, JSON.stringify(state));
    }
  } catch { persistent = false; }
}

function save() {
  try { globalThis.localStorage.setItem(KEY, JSON.stringify(state)); persistent = true; }
  catch { persistent = false; }
}

export const isPersistent = () => persistent;
export const settings = () => state.settings;
export const setSetting = (k, v) => { state.settings[k] = v; save(); };
export const statusOf = (id) => state.lists[id]?.status ?? null;
export const listIds = (status) => Object.keys(state.lists).filter((id) => state.lists[id].status === status)
  .sort((a, b) => state.lists[b].updatedAt - state.lists[a].updatedAt);

export function setStatus(id, status) {
  if (status) state.lists[id] = { status, updatedAt: Date.now() };
  else delete state.lists[id];
  save();
}

export const readChapters = (id) => state.progress[id] ?? [];
export function setRead(id, index, on) {
  const set = new Set(readChapters(id));
  if (on) set.add(index); else set.delete(index);
  state.progress[id] = [...set];
  save();
}

export const note = (id) => state.notes[id] ?? '';
export function setNote(id, text) {
  if (text) state.notes[id] = text; else delete state.notes[id];
  save();
}

const posKey = (id, lang) => (lang === 'en' ? `${id}--en` : id);
export const audioPos = (id, lang = 'zh') => {
  const k = posKey(id, lang);
  return Object.hasOwn(state.audioPos, k) ? state.audioPos[k] : null;
};
export function setAudioPos(id, pos, lang = 'zh') {
  const k = posKey(id, lang);
  if (!validId(k)) return;
  if (!pos) delete state.audioPos[k];
  else state.audioPos[k] = {
    sec: Math.max(0, Number(pos.sec) || 0),
    section: Math.max(0, Math.floor(Number(pos.section) || 0)),
    line: Math.max(0, Math.floor(Number(pos.line) || 0)),
    updatedAt: Date.now(),
  };
  save();
}

export const searchHistory = () => state.searchHistory;
export function addSearchHistory(query) {
  const q = str(query, 100).trim();
  if (!q) return;
  const k = q.toLowerCase();
  state.searchHistory = [q, ...state.searchHistory.filter((x) => x.toLowerCase() !== k)].slice(0, MAX_HISTORY);
  save();
}
export function removeSearchHistory(query) {
  state.searchHistory = state.searchHistory.filter((x) => x !== query);
  save();
}
export function clearSearchHistory() {
  const before = [...state.searchHistory];
  state.searchHistory = [];
  save();
  return () => { state.searchHistory = before; save(); };
}

// 手邊有的書：放在哪、哪個版本、為什麼留著。只存在這台裝置，公開的書目不含這些
export const ownedIds = () => Object.keys(state.owned);
export const ownedOf = (id) => (Object.hasOwn(state.owned, id) ? state.owned[id] : null);
export function disown(id) {
  const before = state.owned[id];
  delete state.owned[id];
  save();
  return () => { if (before) state.owned[id] = before; save(); };
}

export const customBooks = () => Object.values(state.custom);
export const customBook = (id) => (Object.hasOwn(state.custom, id) ? state.custom[id] : null);
export function addCustom(fields) {
  const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const book = cleanCustom(fields, id);
  if (!book) return null;
  state.custom[id] = book;
  save();
  return book;
}
export function setOutline(id, outline) {
  if (!state.custom[id]) return;
  state.custom[id].outline = outline;
  delete state.progress[id];
  save();
}

// 移除後回傳一個復原函式
export function remove(id, { custom = false } = {}) {
  const before = { lists: state.lists[id], custom: state.custom[id], notes: state.notes[id], progress: state.progress[id] };
  delete state.lists[id];
  if (custom) { delete state.custom[id]; delete state.notes[id]; delete state.progress[id]; }
  save();
  return () => {
    for (const [k, v] of Object.entries(before)) if (v !== undefined) state[k][id] = v;
    save();
  };
}

export const exportText = () => JSON.stringify({ app: 'duqian', ...state }, null, 2);

// 合併匯入：不清掉任何既有資料
export function importText(text) {
  let raw;
  try { raw = JSON.parse(String(text).trim()); } catch { throw new Error('這不是有效的 JSON，請確認有完整複製。'); }
  if (!isObj(raw) || raw.version !== 1 || !['lists', 'progress', 'notes', 'custom', 'owned'].some((k) => isObj(raw[k])))
    throw new Error('這不是讀前匯出的資料（缺少 version 或書單欄位）。');
  const inc = clean(raw);
  for (const [id, v] of Object.entries(inc.custom)) {
    if (!state.custom[id]) state.custom[id] = v;
    else if (!state.custom[id].outline) state.custom[id].outline = v.outline;
  }
  for (const [id, v] of Object.entries(inc.lists)) if (!state.lists[id] || v.updatedAt > state.lists[id].updatedAt) state.lists[id] = v;
  for (const [id, v] of Object.entries(inc.owned)) if (!state.owned[id] || v.updatedAt > state.owned[id].updatedAt) state.owned[id] = v;
  for (const [id, v] of Object.entries(inc.audioPos)) if (!state.audioPos[id] || v.updatedAt > state.audioPos[id].updatedAt) state.audioPos[id] = v;
  if (inc.searchHistory.length) {
    const seen = new Set(state.searchHistory.map((x) => x.toLowerCase()));
    for (const q of inc.searchHistory) {
      const k = q.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        state.searchHistory.push(q);
      }
      if (state.searchHistory.length >= MAX_HISTORY) break;
    }
  }
  for (const [id, v] of Object.entries(inc.progress)) state.progress[id] = [...new Set([...readChapters(id), ...v])];
  for (const [id, v] of Object.entries(inc.notes)) {
    const old = state.notes[id];
    if (!old || v.includes(old)) state.notes[id] = v;
    else if (!old.includes(v)) state.notes[id] = `${old}\n\n${v}`;
  }
  state.settings.favorites = [...new Set([...state.settings.favorites, ...inc.settings.favorites])];
  save();
  return { books: Object.keys(inc.lists).length, notes: Object.keys(inc.notes).length, custom: Object.keys(inc.custom).length, owned: Object.keys(inc.owned).length };
}
