// The app's offline file. The build fills in the two values below (see offlineFile in vite.config.ts),
// so the list always matches the files that were really built.
const VERSION = '__VERSION__';
const FILES = __FILES__;

const APP_CACHE = `mykitchen-app-${VERSION}`;
const MEDIA_CACHE = 'mykitchen-media'; // Recipe photos and fonts, kept between versions
const MAX_MEDIA = 300;

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(APP_CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== APP_CACHE && name !== MEDIA_CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

// Tapping "Timer done!" brings the app back to the front
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => windows[0] ? windows[0].focus() : self.clients.openWindow('/'))
  );
});

// Pages come from the network, so a new version shows right away. Without a connection, the saved one opens.
const openPage = async (request) => {
  const getSaved = () => caches.match('/', { cacheName: APP_CACHE });
  try {
    const response = await fetch(request);
    const isServerDown = response.status === 429 || response.status >= 500;
    return isServerDown ? await getSaved() || response : response;
  } catch (error) {
    const saved = await getSaved();
    if (saved) return saved;
    throw error;
  }
};

const openFile = async (request) => {
  const saved = await caches.match(request, { cacheName: APP_CACHE, ignoreSearch: true });
  if (!saved) return fetch(request);
  return request.headers.has('range') ? cutRange(saved, request.headers.get('range')) : saved;
};

// Safari plays sound only when it gets just the part it asked for
const cutRange = async (response, range) => {
  const data = await response.arrayBuffer();
  const [, from, to] = /bytes=(\d+)-(\d*)/.exec(range) || [null, '0', ''];
  const start = Number(from);
  const end = to ? Math.min(Number(to), data.byteLength - 1) : data.byteLength - 1;
  return new Response(data.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Type': response.headers.get('Content-Type') || '', 'Content-Range': `bytes ${start}-${end}/${data.byteLength}`, 'Content-Length': String(end - start + 1) }
  });
};

// A photo or a font never changes under the same address, so it's only loaded once
const openMedia = async (request) => {
  const cache = await caches.open(MEDIA_CACHE);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_MEDIA)).map((key) => cache.delete(key)));
  }
  return response;
};

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') e.respondWith(openPage(request));
    else if (url.pathname === '/api/images') e.respondWith(openMedia(request));
    else if (!url.pathname.startsWith('/api/')) e.respondWith(openFile(request));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(openMedia(request));
  }
});
