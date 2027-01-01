// 離線快取。改版時把 VERSION 加一，舊快取會清掉。
const VERSION = 'v19';
// GitHub Pages 同一網域下可能有別的 App，只能清自己前綴的快取
const PREFIX = 'duqian-';
const SHELL = `${PREFIX}shell-${VERSION}`;
const DATA = `${PREFIX}data-${VERSION}`;
const FONTS = `${PREFIX}fonts`;
const SHELL_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'src/styles.css', 'src/app.js', 'src/data.js', 'src/store.js', 'src/online.js', 'src/player.js',
  'src/ui.js', 'src/views/home.js', 'src/views/book.js', 'src/views/search.js', 'src/views/mine.js', 'src/views/add.js', 'src/views/lists.js', 'src/views/journals.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
];
const DATA_FILES = ['data/index.json', 'data/categories.json', 'data/libraries.json', 'data/lists.json', 'data/journals.json', 'data/digests.json', 'data/podcasts/index.json'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // 繞過瀏覽器的 HTTP 快取，新版快取裡才不會混到舊檔
    const fresh = (f) => new Request(f, { cache: 'reload' });
    await (await caches.open(SHELL)).addAll(SHELL_FILES.map(fresh));
    const data = await caches.open(DATA);
    await Promise.allSettled(DATA_FILES.map((f) => data.add(fresh(f))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = [SHELL, DATA, FONTS];
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(PREFIX) && !keep.includes(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function staleWhileRevalidate(event, cacheName, request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const fresh = fetch(request).then(async (res) => {
    if (res.ok || res.type === 'opaque') await cache.put(request, res.clone());
    return res;
  });
  if (!cached) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return cached;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(staleWhileRevalidate(event, FONTS, request));
    return;
  }
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  if (path.startsWith('audio/')) return;
  if (request.mode === 'navigate' && (path === '' || path === 'index.html')) {
    event.respondWith(staleWhileRevalidate(event, SHELL, new Request('index.html')));
    return;
  }
  event.respondWith(staleWhileRevalidate(event, path.startsWith('data/') ? DATA : SHELL, request));
});

// 首次載入後在背景存所有書，離線也能讀
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'cache-books' || !Array.isArray(event.data.ids)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(DATA);
    for (const id of event.data.ids) {
      if (!/^[a-z0-9-]+$/.test(id)) continue;
      const file = `data/books/${id}.json`;
      if (!(await cache.match(file))) await cache.add(new Request(file, { cache: 'reload' })).catch(() => {});
    }
  })());
});
