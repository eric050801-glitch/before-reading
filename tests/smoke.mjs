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

// 掛在子路徑上，確認沒有絕對路徑
const server = await serve(0, '/before-reading/');
const url = `http://127.0.0.1:${server.address().port}/before-reading/`;
const browser = await chromium.launch();
const results = [];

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
      for (const [hash, sel] of [['#shelf', '.spine'], ['#find', '#q'], ['#mine', '.group'], ['#add', 'form.add'], ['#book-on-liberty', '[role=tab]']]) {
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
  assert.equal(await page.locator('#panel-borrow a[href*="www.library.taichung.gov.tw"]').getAttribute('data-copy'), '論自由');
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

await test('Service worker：首次載入後可離線閱讀', { sw: 'allow', allow: [/fonts/, /ERR_FAILED|ERR_INTERNET_DISCONNECTED/] }, async (page, t) => {
  await go(page, '', '.spine');
  const cached = () => page.evaluate(async () => (await (await caches.open('duqian-data-v1')).keys()).filter((r) => r.url.includes('/data/books/')).length);
  for (let i = 0; i < 100 && await cached() < books.length; i++) await page.waitForTimeout(200);
  assert.equal(await cached(), books.length, '所有書籍應已快取');
  await t.context.setOffline(true);
  await page.reload();
  await page.waitForSelector('.spine');
  await page.click(`.spine[href="#book-${books.at(-1).id}"]`);
  await page.waitForSelector('.oneliner');
});

await browser.close();
server.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} 通過`);
process.exit(failed ? 1 : 0);
