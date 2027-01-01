// 冒煙測試：node tests/smoke.mjs（用環境裡已裝好的 playwright）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

execFileSync(process.execPath, [path.join(root, 'scripts/build-index.mjs')]);
const first = fs.readFileSync(path.join(root, 'data/index.json'), 'utf8');
execFileSync(process.execPath, [path.join(root, 'scripts/build-index.mjs')]);
assert.equal(fs.readFileSync(path.join(root, 'data/index.json'), 'utf8'), first, 'index.json 應可重現');
const books = json('data/index.json').books;
const realLists = json('data/lists.json');
const stocked = json('data/categories.json').filter((c) => books.some((b) => b.category === c.id));

// 掛在子路徑上，確認沒有絕對路徑
const server = await serve(0, '/before-reading/');
const url = `http://127.0.0.1:${server.address().port}/before-reading/`;
const browser = await chromium.launch();
const version = fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/VERSION = '(v\d+)'/)[1];
const results = [];
// SHARD=2/3 只跑第二份，方便同時開三個程序；各項測試彼此獨立
const [shard, shards] = (process.env.SHARD ?? '1/1').split('/').map(Number);
let turn = 0;

async function open({ viewport = { width: 390, height: 844 }, init, routes, sw = 'block', allow = [] } = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: sw, permissions: ['clipboard-read', 'clipboard-write'] });
  // 字型一律擋掉：同時驗證載不到時畫面正常
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  if (routes) await routes(context);
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    const where = `${m.text()} ${m.location().url}`;
    if (m.type() === 'error' && ![/fonts\.(googleapis|gstatic)/, ...allow].some((re) => re.test(where))) errors.push(where);
  });
  return { context, page, errors };
}

async function test(name, options, fn) {
  if (turn++ % shards !== shard - 1) return;
  const t = await open(options);
  try {
    await fn(t.page, t);
    assert.deepEqual(t.errors, [], 'console 不應有錯誤');
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${e.message.split('\n').slice(0, 6).join('\n     ')}`);
  } finally {
    await t.context.close();
  }
}

const go = async (page, hash, selector) => { await page.goto(url + hash); await page.waitForSelector(selector); };
const layout = (page) => page.evaluate(() => ({
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  clipped: [...document.querySelectorAll('.spine-title, .cover-title')]
    .filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1 || parseFloat(e.style.fontSize || '99') < 12)
    .map((e) => e.textContent),
}));
const clean = { overflow: 0, clipped: [] };

for (const [width, height] of [[390, 844], [360, 740], [820, 1180], [1280, 800]]) {
  await test(`版面 ${width}x${height}：無水平捲動、書脊書名完整`, { viewport: { width, height } }, async (page) => {
    await go(page, '', '.spine');
    assert.equal(await page.locator('.spine').count(), books.length);
    assert.deepEqual(await layout(page), clean);
    for (const size of ['small', 'large']) {
      await go(page, '#mine', `input[value=${size}]`);
      await page.check(`input[value=${size}]`);
      for (const [hash, sel] of [['#shelf', '.spine'], ['#find', '#q'], ['#mine', '.group'], ['#add', 'form.add'], ['#lists', '.list-link'],
        [`#list-${realLists[0].id}`, '.entry'], ['#book-bible', '[role=tab]'], ['#book-on-liberty', '[role=tab]']]) {
        await go(page, hash, sel);
        assert.deepEqual(await layout(page), clean, `${size} ${hash}`);
      }
      for (const tab of ['chapters', 'points', 'borrow']) {
        await page.click(`#tab-${tab}`);
        assert.deepEqual(await layout(page), clean, tab);
      }
    }
  });
}

await test('書架：分類、清單、排序、返回鍵回到原捲動位置', {}, async (page) => {
  await go(page, '', '.spine');
  await page.evaluate(() => window.scrollTo(0, 600));
  const row = page.locator('[data-scroll=growth]');
  await row.evaluate((e) => { e.scrollLeft = 120; });
  await row.locator('.spine').nth(4).click();
  await page.waitForSelector('[role=tab]');
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.goBack();
  await page.waitForSelector('.spine');
  await page.waitForFunction(() => scrollY > 500);
  assert.ok(await row.evaluate((e) => e.scrollLeft) > 80);
  await page.click('[data-all=psychology]');
  assert.equal(await page.locator('.row').count(), books.filter((b) => b.category === 'psychology').length);
  await page.selectOption('#sort', 'year');
  await page.reload();
  await page.waitForSelector('.row');
});

await test('書籍頁：分頁鍵盤切換、章節進度、狀態、筆記、借閱連結', {}, async (page) => {
  await go(page, '#book-on-liberty', '[role=tab]');
  await page.focus('#tab-guide');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getAttribute('#tab-chapters', 'aria-selected'), 'true');
  assert.match(await page.textContent('#panel-chapters'), /目錄已比對來源/);
  await page.click('[data-act=expand]');
  assert.equal(await page.locator('.chapter[open]').count(), 5);
  await page.check('[data-read="0"]');
  assert.match(await page.textContent('#progress-text'), /1／5/);
  await page.click('[data-act=collapse]');
  await page.click('.chapter >> nth=0 >> summary');
  await page.click('.chapter >> nth=0 >> [data-go="1"]');
  assert.equal(await page.getAttribute('.chapter >> nth=1', 'open'), '');
  await page.click('#tab-points');
  await page.click('[data-act=points]');
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /傷害原則/);
  await page.click('[data-status=done]');
  assert.equal(await page.locator('.stamp-slot .stamp').count(), 1);
  await page.fill('#note', '第二章再讀一次');
  await page.click('[data-act=borrow]');
  const borrow = await page.textContent('#panel-borrow');
  for (const t of ['570', '免費全文搜尋', '圖書館館藏', '電子書與書店', '全球書目']) assert.ok(borrow.includes(t), t);
  assert.ok(borrow.indexOf('Project Gutenberg（英文）') < borrow.indexOf('免費全文搜尋'));
  const tpml = await page.getAttribute('#panel-borrow a[href*="book.tpml"]', 'href');
  assert.ok(tpml.includes(encodeURIComponent('論自由')));
  const ntpc = page.locator('#panel-borrow a[href*="ntpclib"]');
  assert.ok((await ntpc.getAttribute('href')).includes(encodeURIComponent('論自由')));
  assert.equal(await ntpc.getAttribute('data-copy'), null);
  // 沒有查詢網址的圖書館：複製書名並開首頁
  assert.equal(await page.locator('#panel-borrow a[href^="https://www.ebookservice.tw"]').getAttribute('data-copy'), '論自由');
  await page.reload();
  await page.waitForSelector('[role=tab]');
  assert.equal(await page.inputValue('#note'), '第二章再讀一次');
  assert.equal(await page.getAttribute('[data-status=done]', 'aria-pressed'), 'true');
  await go(page, '#shelf', '.spine');
  assert.equal(await page.locator('.spine[href="#book-on-liberty"].is-done').count(), 1);
});

await test('常用圖書館排最前；非公版書沒有免費全文', {}, async (page) => {
  await go(page, '#mine', '[data-fav=ksml]');
  await page.check('[data-fav=ksml]');
  const modern = books.find((b) => !b.publicDomain);
  await go(page, `#book-${modern.id}`, '[role=tab]');
  await page.click('#tab-borrow');
  assert.equal(await page.textContent('#panel-borrow h3 >> nth=0'), '常用圖書館');
  assert.match(await page.textContent('#panel-borrow .lib >> nth=0'), /高雄/);
  assert.doesNotMatch(await page.textContent('#panel-borrow'), /免費全文/);
});

await test('站內搜尋與篩選', {}, async (page) => {
  await go(page, '#find', '#q');
  await page.fill('#q', ' Ｏｎ　liberty ');
  assert.equal(await page.locator('#results .row').count(), 1);
  await page.fill('#q', '群己權界');
  assert.match(await page.textContent('#results'), /論自由/);
  await page.fill('#q', '');
  await page.selectOption('#f-cat', 'politics');
  assert.equal(await page.locator('#results .row').count(), books.filter((b) => b.category === 'politics').length);
});

const evil = '<script>window.__xss=1</script> "引號" \'單引號\' <img src=x onerror=window.__xss=1>';
const outline = {
  oneLiner: evil, guide: [evil], keyPoints: [{ title: evil, text: evil }],
  chapters: [{ no: '第一章', title: evil, outline: evil, points: [evil] }],
};

await test('自訂書：escape、提示詞、貼上大綱、復原、匯出匯入', {}, async (page) => {
  await go(page, '#add', 'form.add');
  await page.click('form.add button');
  assert.match(await page.textContent('.errors'), /書名/);
  await page.fill('#a-title', evil);
  await page.fill('#a-author', '"><b>作者</b>');
  await page.click('form.add button');
  await page.waitForSelector('#paste');
  assert.equal(await page.textContent('.hero h1'), evil);
  await page.click('[data-act=prompt]');
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /"chapters"/);
  await page.fill('#paste', JSON.stringify({ ...outline, chapters: [{ title: '甲' }] }));
  await page.click('.paste button');
  assert.match(await page.textContent('.paste .errors'), /chapters\[0\]\.outline/);
  await page.fill('#paste', `好的，以下是大綱：\n\`\`\`json\n${JSON.stringify(outline)}\n\`\`\``);
  await page.click('.paste button');
  await page.waitForSelector('#tab-chapters');
  await page.click('#tab-chapters');
  assert.match(await page.textContent('#panel-chapters'), /目錄憑背景知識整理/);
  await page.click('.chapter summary');
  assert.equal(await page.textContent('.ch-body p'), evil);
  for (const hash of ['#shelf', '#find', '#mine']) {
    await go(page, hash, '.wrap, .spine');
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.deepEqual(await layout(page), clean, hash);
  }
  assert.equal(await page.locator('#view script, #view img, #view b:text-is("作者")').count(), 0);

  await page.click('[data-panel=library]');
  assert.ok((await page.textContent('#library pre')).includes(evil));
  await page.click('[data-panel=export]');
  await page.click('[data-act=copy-export]');
  const exported = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(JSON.parse(exported).version, 1);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-act=download]')]);
  assert.match(download.suggestedFilename(), /^duqian-.*\.json$/);

  await page.click('[data-remove]');
  assert.equal(await page.locator('[data-delete]').count(), 1);
  await page.click('#toast button');
  await page.waitForSelector('[data-remove]');
  await page.click('[data-remove]');
  await page.click('[data-delete]');
  assert.equal(await page.locator('.row').count(), 0);

  await page.click('[data-panel=import]');
  await page.fill('#import-text', '{"nope":1}');
  await page.click('form.box button');
  assert.match(await page.textContent('form.box .errors'), /不是讀前/);
  await page.fill('#import-text', exported);
  await page.click('form.box button');
  await page.waitForSelector('[data-remove]');
});

await test('手邊有的書：匯入、分組說明、書籍頁顯示、移除與復原', {}, async (page) => {
  const owned = {
    'on-liberty': { place: `書房 ${evil}`, copy: evil, why: evil, updatedAt: 2 },
    'the-prince': { place: '客廳', copy: '紙本，1998', why: '先讀這本', updatedAt: 2 },
    'no-such-book': { place: '客廳', copy: '', why: '', updatedAt: 2 },
    'bad id!': { place: '客廳' },
  };
  await go(page, '#mine', '[data-panel=import]');
  await page.click('[data-panel=import]');
  await page.fill('#import-text', JSON.stringify({ version: 1, owned }));
  await page.click('form.box button');
  await page.waitForSelector('#owned');
  assert.match(await page.textContent('#toast'), /手邊有的書 3 本/);
  assert.match(await page.textContent('#owned h2'), /2 本/);
  assert.equal(await page.locator('.place').count(), 2);
  await page.click('.place >> nth=1 >> summary');
  assert.match(await page.textContent('.place >> nth=1'), /君王論.*先讀這本.*紙本，1998/s);
  await page.click('.place >> nth=0 >> summary');
  assert.ok((await page.textContent('.place >> nth=0')).includes(evil));
  assert.deepEqual(await layout(page), clean);
  // 不算進想讀，也不會出現在圖書館清單
  await page.click('[data-panel=library]');
  assert.match(await page.textContent('#library'), /想讀清單是空的/);
  await page.click('[data-panel=export]');
  await page.click('[data-act=copy-export]');
  assert.equal(JSON.parse(await page.evaluate(() => navigator.clipboard.readText())).owned['the-prince'].why, '先讀這本');
  await page.click('[data-disown="the-prince"]');
  assert.equal(await page.locator('.place').count(), 1);
  await page.click('#toast button');
  await page.waitForSelector('[data-disown="the-prince"]');
  assert.equal(await page.locator('.place[open]').count(), 2, '重畫後維持展開');
  await go(page, '#book-on-liberty', '.have');
  assert.ok((await page.textContent('.have')).includes(evil));
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('#view script, #view img').count(), 0);
  assert.deepEqual(await layout(page), clean);
});

await test('貼上大綱接受 partial 目錄', {}, async (page) => {
  await go(page, '#add', 'form.add');
  await page.fill('#a-title', '1984');
  await page.click('form.add button');
  await page.fill('#paste', JSON.stringify({ ...outline, toc: { status: 'partial', source: 'https://example.com/toc' } }));
  await page.click('.paste button');
  await page.click('#tab-chapters');
  assert.match(await page.textContent('#panel-chapters'), /部分章名已比對來源/);
  assert.equal(await page.locator('#panel-chapters a[href="https://example.com/toc"]').count(), 1);
});

const cors = { 'access-control-allow-origin': '*' };
const OL = /openlibrary\.org\/search\.json/;
const GB = /googleapis\.com\/books/;
const search = async (page) => { await go(page, '#find', '#q'); await page.fill('#q', 'walden'); await page.click('#go'); };

await test('線上查書成功、加入書單', {
  routes: (c) => c.route(OL, (r) => r.fulfill({ headers: cors, json: { docs: [{ title: 'Walden <b>', author_name: ['H. D. Thoreau'], first_publish_year: 1854, language: ['eng'] }] } })),
}, async (page) => {
  await search(page);
  await page.click('[data-add="0"]');
  assert.match(await page.textContent('#online'), /Walden <b>/);
  await page.click('#online a[href^="#book-u-"]');
  await page.waitForSelector('#paste');
  assert.match(await page.textContent('.hero'), /原文英文/);
});

const asked = [];
await test('線上查書：兩個字的書名改查書名欄位', {
  routes: (c) => c.route(OL, (r) => {
    const q = new URL(r.request().url()).searchParams.get('q');
    asked.push(q);
    // 和真的 Open Library 一樣，太短的一般查詢會回 422
    if (!q.startsWith('title:') && [...q].length < 3) return r.fulfill({ status: 422, headers: cors, json: { detail: [] } });
    return r.fulfill({ headers: cors, json: { docs: [{ title: '三体', author_name: ['刘慈欣'], first_publish_year: 2008, language: ['chi'] }] } });
  }),
}, async (page) => {
  await go(page, '#find', '#q');
  await page.fill('#q', '三體');
  await page.click('#go');
  await page.waitForSelector('[data-add="0"]');
  assert.deepEqual(asked, ['title:"三體"']);
  assert.ok(await page.locator('#online .elsewhere .lib').count() > 3);
});

await test('線上查書 429', {
  allow: [/openlibrary|googleapis/],
  routes: async (c) => { for (const re of [OL, GB]) await c.route(re, (r) => r.fulfill({ status: 429, headers: cors, body: '' })); },
}, async (page) => {
  await search(page);
  await page.waitForSelector('#online .warn');
  assert.match(await page.textContent('#online'), /429/);
  assert.ok(await page.locator('#online .lib').count() > 3);
});

await test('線上查書逾時', {
  allow: [/openlibrary|googleapis/],
  routes: async (c) => { for (const re of [OL, GB]) await c.route(re, () => {}); },
}, async (page) => {
  await search(page);
  await page.waitForSelector('#online .warn', { timeout: 30000 });
  assert.match(await page.textContent('#online'), /10 秒/);
});

await test('沙盒情境：localStorage、剪貼簿、history、service worker 都不能用，缺 libraries.json', {
  allow: [/libraries\.json/, /openlibrary|googleapis/],
  init: () => {
    const fail = () => { throw new DOMException('denied', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { get: fail });
    Object.defineProperty(navigator, 'clipboard', { get: () => undefined });
    Object.defineProperty(navigator, 'serviceWorker', { get: fail });
    history.replaceState = fail;
    document.execCommand = () => false;
  },
  routes: async (c) => {
    await c.route('**/libraries.json', (r) => r.fulfill({ status: 404, body: '' }));
    for (const re of [OL, GB]) await c.route(re, (r) => r.abort());
  },
}, async (page) => {
  await go(page, '', '.spine');
  await page.click('.spine[href="#book-on-liberty"]');
  await page.waitForSelector('[role=tab]');
  await page.click('[data-status=want]');
  await page.click('#tab-borrow');
  assert.match(await page.textContent('#panel-borrow'), /暫時載不到/);
  await page.click('#tab-points');
  await page.click('[data-act=points]');
  assert.match(await page.inputValue('#points-box textarea'), /傷害原則/);
  await page.click('[data-act=back]');
  await page.waitForSelector('.spine');
  await page.click('.tabbar a[href="#mine"]');
  assert.match(await page.textContent('#view'), /無法儲存/);
  assert.match(await page.textContent('#view'), /論自由/);
  await page.click('.tabbar a[href="#find"]');
  await page.fill('#q', 'x');
  await page.click('#go');
  await page.waitForSelector('#online .warn');
  assert.match(await page.textContent('#online'), /擋下/);
});

await test('分類列：分組、類型、窄螢幕捲得到最後一組', { viewport: { width: 360, height: 740 } }, async (page) => {
  await go(page, '', '.spine');
  const groups = [...new Set(stocked.map((c) => c.group))];
  assert.ok(stocked.every((c) => c.group), '每一類都要有 group');
  assert.equal(await page.locator('.chips:not(.sub) [data-cat]').count(), groups.length + 1);
  assert.equal(await page.locator('.chips.sub:visible').count(), 0);
  assert.equal(await page.locator('.shelf').count(), stocked.length);
  // 每一組：上排點下去才出現那一組的類型
  for (const g of groups) {
    const members = stocked.filter((c) => c.group === g);
    await page.click(`.chips:not(.sub) [data-cat="${g}"]`);
    assert.equal(await page.locator('.shelf').count(), members.length);
    assert.equal(await page.locator('.chips.sub:visible [data-cat]').count(), members.length + 1);
  }
  const last = stocked.at(-1);
  await page.click(`.chips.sub [data-cat="${last.id}"]`);
  assert.equal(await page.locator('.shelf').count(), 1);
  assert.equal(await page.getAttribute(`.chips:not(.sub) [data-cat="${last.group}"]`, 'aria-pressed'), 'true');
  await page.click('[data-view=list]');
  assert.equal(await page.locator('.row').count(), books.filter((b) => b.category === last.id).length);
  assert.deepEqual(await layout(page), clean);
  await page.click('.chips:not(.sub) [data-cat=""]');
  assert.equal(await page.locator('.chips.sub:visible').count(), 0);
  await go(page, '#find', '#q');
  assert.equal(await page.locator('#f-cat option').count(), stocked.length + groups.length + 1);
  await page.selectOption('#f-cat', 'fiction');
  const novels = books.filter((b) => stocked.some((c) => c.group === 'fiction' && c.id === b.category));
  assert.equal(await page.locator('#results .row').count(), novels.length);
});

const crossref = (status, items = []) => async (context) => {
  await context.route(/api\.crossref\.org/, (r) => r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ message: { items } }) }));
};
const article = (title, day) => ({ title: [title], DOI: '10.1000/x<y>', published: { 'date-parts': [[2026, 12, day]] }, volume: '660', issue: '8146' });

await test('期刊：總覽、領域篩選、最新文章、導讀', { viewport: { width: 360, height: 740 }, routes: crossref(200, [article('A <i>new</i> <script>window.__xss=1</script> result', 3), article('Author Correction: something', 2)]) }, async (page) => {
  const journals = json('data/journals.json');
  const digests = json('data/digests.json');
  await go(page, '', '.spine');
  await page.click('a[href="#journals"]');
  await page.waitForSelector('#journals .list-link');
  assert.equal(await page.locator('#journals .list-link').count(), journals.length);
  await page.click('[data-field=tw]');
  assert.equal(await page.locator('#journals .list-link').count(), journals.filter((j) => j.place === 'tw').length);
  assert.deepEqual(await layout(page), clean);
  await go(page, '#journal-nature', '#latest .row');
  assert.equal(await page.locator('#latest .row').count(), 1);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.match(await page.getAttribute('#latest a', 'href'), /^https:\/\/doi\.org\//);
  assert.deepEqual(await layout(page), clean);
  for (const d of digests) {
    await go(page, `#digest-${d.id}`, '.papers li');
    assert.equal(await page.locator('.papers li').count(), d.items.length);
    assert.deepEqual(await layout(page), clean, d.id);
  }
  await page.click('[data-act=back]');
  await go(page, '#journal-not-here', '.view-journal .btn');
});

await test('期刊：查不到最新文章時說明原因', { routes: crossref(429), allow: [/crossref/] }, async (page) => {
  await go(page, '#journal-nature', '#latest .warn');
  assert.match(await page.textContent('#latest'), /太頻繁/);
});

const fixture = [
  { id: 'test-rank', name: `測試評選榜 ${evil}`, publisher: evil, year: 2011, kind: 'ranking', ranked: true, complete: false, about: evil,
    asOf: '2026-01-02', source: 'https://example.com/list', sourceName: evil,
    items: [
      { rank: 1, title: '論自由', author: '彌爾', id: 'on-liberty' },
      { rank: 2, title: evil, original: evil, author: '"><b>作者</b>' },
      { rank: 3, title: '還沒寫好的書', author: '某人', id: 'not-written-yet' },
    ] },
  { id: 'test-award', name: '測試獎', publisher: '某單位', year: null, kind: 'award', ranked: false, complete: true, about: '說明',
    source: 'javascript:window.__xss=1', sourceName: '來源', items: [{ year: 2019, title: '論自由', author: '彌爾', id: 'on-liberty' }] },
];
const withLists = { routes: (c) => c.route('**/data/lists.json', (r) => r.fulfill({ json: fixture })) };

await test('榜單：首頁入口、列表、單一榜單、逸出特殊字元', withLists, async (page) => {
  await go(page, '', '.to-lists');
  await page.click('a[href="#lists"]');
  await page.waitForSelector('.list-link');
  assert.equal(await page.locator('.list-link').count(), 2);
  assert.match(await page.textContent('.list-link >> nth=0'), /2011.*1本在書架上/s);
  await page.click('a[href="#list-test-rank"]');
  await page.waitForSelector('.entry');
  const text = await page.textContent('#view');
  for (const t of ['節錄，完整榜單請看原站', '資料查閱日期 2026-01-02', evil]) assert.ok(text.includes(t), t);
  assert.equal(await page.getAttribute('#view a[target=_blank]', 'href'), 'https://example.com/list');
  assert.deepEqual(await page.locator('.entry-no').allTextContents(), ['1', '2', '3']);
  assert.equal(await page.locator('[data-add]').count(), 2);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('#view script, #view img, #view b:text-is("作者")').count(), 0);
  assert.deepEqual(await layout(page), clean);
  await page.click('[data-act=back]');
  await page.waitForSelector('.list-link');
  await page.click('a[href="#list-test-award"]');
  await page.waitForSelector('.entry');
  // 非 https 的來源不做成連結
  assert.equal(await page.locator('#view a[target=_blank]').count(), 0);
  assert.doesNotMatch(await page.textContent('#view'), /節錄/);
  await page.click('.entry a[href="#book-on-liberty"]');
  await page.waitForSelector('[role=tab]');
});

await test('榜單：加入書單、查看、查館藏', withLists, async (page, t) => {
  const online = [];
  page.on('request', (r) => { if (/openlibrary|googleapis\.com\/books/.test(r.url())) online.push(r.url()); });
  await go(page, '#list-test-rank', '.entry');
  await page.click('[data-add="1"]');
  await page.waitForSelector('#view a[href^="#book-u-"]');
  assert.equal(await page.locator('[data-add]').count(), 1);
  await page.click('#view a[href^="#book-u-"]');
  await page.waitForSelector('#paste');
  assert.equal(await page.textContent('.hero h1'), evil);
  await page.waitForSelector('.records:not([hidden])');
  await go(page, '#mine', '[data-remove]');
  assert.equal(await page.locator('[data-remove]').count(), 1);

  await go(page, '#list-test-rank', '.entry');
  await page.click('[data-find="2"]');
  await page.waitForSelector('#online .elsewhere[open] .lib');
  assert.equal(await page.inputValue('#q'), '還沒寫好的書');
  assert.ok((await page.getAttribute('#online a[href*="book.tpml"]', 'href')).includes(encodeURIComponent('還沒寫好的書')));
  await page.waitForFunction(() => { const r = document.querySelector('#online').getBoundingClientRect(); return r.top < innerHeight / 2 && scrollY > 0; });
  assert.deepEqual(online, [], '查館藏不應自動上網查');
  await page.goBack();
  await page.waitForSelector('.entry');
});

await test('書籍頁上榜紀錄', withLists, async (page) => {
  await go(page, '#book-on-liberty', '.records:not([hidden])');
  const rows = await page.locator('.records a').allTextContents();
  assert.equal(rows.length, 2);
  assert.match(rows[0], /第 1 名/);
  assert.equal(rows[1], '測試獎 2019');
  await page.click('.records a[href="#list-test-award"]');
  await page.waitForSelector('.entry');
  const listed = new Set(fixture.flatMap((l) => l.items.map((i) => i.id)));
  const other = books.find((b) => !listed.has(b.id));
  await go(page, `#book-${other.id}`, '[role=tab]');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.records').isVisible(), false);
});

await test('榜單載入失敗：其他功能照常', { allow: [/lists\.json/], routes: (c) => c.route('**/data/lists.json', (r) => r.fulfill({ status: 500, body: '' })) }, async (page) => {
  await go(page, '', '.spine');
  await page.click('.spine[href="#book-on-liberty"]');
  await page.waitForSelector('[role=tab]');
  assert.equal(await page.locator('.records').isVisible(), false);
  await go(page, '#lists', '.warn');
  assert.match(await page.textContent('#view'), /榜單資料暫時載不到/);
  await go(page, '#list-nobel-economics', '.warn');
  await go(page, '#shelf', '.spine');
});

await test('首頁首次繪製不等榜單', { routes: (c) => c.route('**/data/lists.json', () => {}) }, async (page) => {
  await go(page, '', '.spine');
  await go(page, '#book-on-liberty', '.panel:not([hidden]) .oneliner');
});

await test('Service worker 升級：舊版快取清掉，書單和筆記還在', { sw: 'allow', allow: [/fonts/] }, async (page) => {
  // 先停在不會註冊 service worker 的頁面，假裝裝過舊版
  await page.goto(`${url}data/categories.json`);
  await page.evaluate(async () => {
    for (const name of ['duqian-shell-v1', 'duqian-data-v1', 'other-app']) await (await caches.open(name)).put('x', new Response('old'));
    localStorage.setItem('duqian.v1', JSON.stringify({ version: 1, lists: { 'on-liberty': { status: 'want', updatedAt: 1 } }, notes: { 'on-liberty': '舊筆記' } }));
  });
  await go(page, '', '.spine');
  const names = () => page.evaluate(() => caches.keys());
  for (let i = 0; i < 100 && (await names()).some((n) => n.endsWith('-v1')); i++) await page.waitForTimeout(200);
  const after = await names();
  assert.ok(!after.some((n) => n.endsWith('-v1')), after.join());
  assert.ok(after.includes('other-app') && after.includes(`duqian-shell-${version}`));
  assert.ok(await page.evaluate(async () => !!(await caches.match('data/lists.json'))));
  await go(page, '#book-on-liberty', '#note');
  assert.equal(await page.inputValue('#note'), '舊筆記');
  assert.equal(await page.getAttribute('[data-status=want]', 'aria-pressed'), 'true');
});

await test('Service worker：首次載入後可離線閱讀', { sw: 'allow', allow: [/fonts/, /ERR_FAILED|ERR_INTERNET_DISCONNECTED/] }, async (page, t) => {
  await go(page, '', '.spine');
  const cached = () => page.evaluate(async (v) => (await (await caches.open(`duqian-data-${v}`)).keys()).filter((r) => r.url.includes('/data/books/')).length, version);
  for (let i = 0; i < 100 && await cached() < books.length; i++) await page.waitForTimeout(200);
  assert.equal(await cached(), books.length, '所有書籍應已快取');
  await t.context.setOffline(true);
  await page.reload();
  await page.waitForSelector('.spine');
  await page.click(`.spine[href="#book-${books.at(-1).id}"]`);
  await page.waitForSelector('.oneliner');
});

await test('搜尋紀錄：點擊下拉、即時篩選、點擊結果、重整保留、刪除、清除與復原、XSS 與窄螢幕', { viewport: { width: 360, height: 740 } }, async (page) => {
  await go(page, '#find', '#q');
  assert.equal(await page.locator('#history').isVisible(), false);

  await page.fill('#q', '多巴胺過度');
  await page.press('#q', 'Enter');
  assert.equal(await page.locator('#history').isVisible(), false, '送出後下拉應收合');
  assert.match(await page.textContent('#results'), /多巴胺國度/);

  // 重複查詢應去重並移到最前面
  await page.fill('#q', '論自由');
  await page.click('#results a[href="#book-on-liberty"]');
  await page.waitForSelector('[role=tab]');
  await go(page, '#find', '#q');
  await page.reload();
  await page.waitForSelector('#q');
  assert.equal(await page.locator('#history').isVisible(), false, '重整後未點擊搜尋框前應維持收合');

  // 清空後點擊搜尋框應自動下拉顯示時鐘圖示與所有紀錄
  await page.fill('#q', '');
  await page.click('#q');
  await page.waitForSelector('#history:not([hidden])');
  assert.deepEqual(await page.locator('#history .history-q').allTextContents(), ['論自由', '多巴胺過度']);
  assert.equal(await page.locator('#history .history-q svg').count(), 2);

  // 輸入文字應即時篩選下拉紀錄
  await page.fill('#q', '多巴');
  assert.deepEqual(await page.locator('#history .history-q').allTextContents(), ['多巴胺過度']);
  await page.fill('#q', '');
  assert.equal(await page.locator('#history .history-q').count(), 2);

  // 按 Escape 收合
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#history').isVisible(), false);

  // 點紀錄列應回填、篩選結果並收合
  await page.click('#q');
  await page.waitForSelector('#history:not([hidden])');
  await page.click('#history .history-q >> nth=1');
  assert.equal(await page.inputValue('#q'), '多巴胺過度');
  assert.equal(await page.locator('#history').isVisible(), false);
  assert.match(await page.textContent('#results'), /多巴胺國度/);

  // 點外部應收合
  await page.click('#q');
  await page.waitForSelector('#history:not([hidden])');
  await page.click('h1.page');
  assert.equal(await page.locator('#history').isVisible(), false);

  // XSS 與超長字串應安全跳脫且無水平捲動
  const longBad = `<script>window.__xss=1</script>超長查詢測試字串${'書'.repeat(40)}`;
  await page.fill('#q', longBad);
  await page.press('#q', 'Enter');
  await page.fill('#q', '');
  await page.click('#q');
  await page.waitForSelector('#history:not([hidden])');
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('#history script').count(), 0);
  assert.deepEqual(await layout(page), clean);

  // 單筆刪除並維持下拉開啟
  await page.click('#history .history-del >> nth=0');
  assert.equal(await page.locator('#history').isVisible(), true);
  assert.equal(await page.locator('#history .history-q').count(), 2);

  // 全部清除與復原
  await page.click('[data-act="clear-history"]');
  assert.equal(await page.locator('#history').isVisible(), false);
  await page.click('#toast button');
  await page.waitForSelector('#history:not([hidden])');
  assert.equal(await page.locator('#history .history-q').count(), 2);
});

await test('Podcast 播放器：同源 audio/mpeg、Range 206、timeupdate 不重建 DOM、SW 不快取 audio/', { sw: 'allow', allow: [/fonts/] }, async (page) => {
  await go(page, '#book-why-we-sleep', '[data-act="listen"]');
  const audioResponses = [];
  page.on('response', (res) => {
    if (res.url().includes('/before-reading/audio/why-we-sleep.mp3')) {
      audioResponses.push({ status: res.status(), type: res.headers()['content-type'] ?? '', acceptRanges: res.headers()['accept-ranges'] ?? '' });
    }
  });
  // 等背景預載完成，讓點擊「收聽」走同步 play()
  await page.waitForTimeout(300);
  await page.click('[data-act="listen"]');
  await page.waitForSelector('#player:not([hidden]) .player-range');

  const audioInfo = await page.evaluate(() => {
    const a = document.querySelector('audio');
    return a ? { src: a.src, playsInline: a.playsInline, hasAttr: a.hasAttribute('playsinline'), preload: a.preload } : null;
  });
  assert.ok(audioInfo, '頁面應掛載持久 <audio> 元素');
  assert.match(audioInfo.src, /\/before-reading\/audio\/why-we-sleep\.mp3$/, '應優先使用同源 MP3 網址');
  assert.equal(audioInfo.playsInline, true, '應設定 playsInline');
  assert.equal(audioInfo.hasAttr, true, '應設定 playsinline 屬性');

  await page.waitForFunction(() => {
    const a = document.querySelector('audio');
    return a && a.readyState >= 1 && isFinite(a.duration) && a.duration > 300;
  }, { timeout: 10000 });
  assert.ok(audioResponses.some((r) => (r.status === 200 || r.status === 206) && r.type.startsWith('audio/mpeg')), `預期收到 audio/mpeg 200/206，實得：${JSON.stringify(audioResponses)}`);

  // 模擬 timeupdate，確認不會置換 .player-range DOM 節點（避免 iOS 拖曳中斷）
  const rangeCheck = await page.evaluate(() => {
    const before = document.querySelector('#player .player-range');
    const a = document.querySelector('audio');
    a.currentTime = 42;
    a.dispatchEvent(new Event('timeupdate'));
    const after = document.querySelector('#player .player-range');
    return {
      sameNode: before === after,
      value: Number(after?.value),
      timeText: document.querySelector('#player .player-time')?.textContent,
    };
  });
  assert.equal(rangeCheck.sameNode, true, 'timeupdate 時不可重建 .player-range 節點');
  assert.equal(rangeCheck.value, 42);
  assert.equal(rangeCheck.timeText, '0:42');

  // 確認 SW 沒有把音檔塞進快取
  const cachedAudio = await page.evaluate(async () => {
    const names = await caches.keys();
    for (const n of names) {
      const c = await caches.open(n);
      const keys = await c.keys();
      if (keys.some((r) => r.url.includes('/audio/'))) return true;
    }
    return false;
  });
  assert.equal(cachedAudio, false, 'Service Worker 不應快取 audio/ 檔案');
});

await browser.close();
server.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} 通過`);
process.exit(failed ? 1 : 0);
