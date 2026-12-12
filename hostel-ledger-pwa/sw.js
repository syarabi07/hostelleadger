/* Hostel Ledger service worker.
   Bump VERSION whenever you change any file so installed copies update. */
const VERSION = 'v81';
const CACHE = 'hostel-ledger-' + VERSION;
const SHELL = ['./', 'index.html', 'styles.css', 'theme.js', 'cloud.js', 'push.js', 'app.js', 'xlsx-io.js', 'pdf-export.js', 'pwa.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];
const NAV_TIMEOUT = 3500; /* on a slow or flaky connection, open the saved copy instead of waiting */

const isHtmlResponse = (res) => (res.headers.get('content-type') || '').toLowerCase().includes('text/html');
const expectsHtml = (urlPath) => urlPath === '/' || urlPath.endsWith('/') || urlPath.endsWith('.html');
const isValidAssetResponse = (urlPath, res) => res.ok && (expectsHtml(urlPath) || !isHtmlResponse(res));

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (u) => {
      const req = new Request(u, { cache: 'reload' });
      const res = await fetch(req);
      const urlPath = new URL(req.url).pathname;
      if (!isValidAssetResponse(urlPath, res)) {
        throw new Error('Unexpected response type for ' + u);
      }
      await cache.put(req, res);
    }));
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('hostel-ledger-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/_aistudio') || url.pathname.startsWith('/__aistudio')) return;

  /* Page loads: network first so updates show up; saved copy if offline or slow. */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const netReq = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' });
        const res = await Promise.race([
          fetch(netReq),
          new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), NAV_TIMEOUT))
        ]);
        if (res.ok && isHtmlResponse(res)) {
          const copy = res.clone();
          cache.put('index.html', copy);
        }
        return res;
      } catch (err) {
        return (await cache.match('index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  /* Everything else: serve from active version cache if valid, refresh from network bypassing HTTP cache. */
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req);
    const validCached = cached && isValidAssetResponse(url.pathname, cached) ? cached : null;
    if (cached && !validCached) {
      cache.delete(req);
    }
    const fresh = fetch(new Request(req, { cache: 'no-cache' })).then((res) => {
      if (isValidAssetResponse(url.pathname, res)) {
        const copy = res.clone();
        cache.put(req, copy);
      }
      return res;
    }).catch(() => validCached);
    return validCached || fresh;
  })());
});

self.addEventListener('push', (e) => {
  let payload = {
    title: 'Hostel Ledger',
    body: 'You have a new hostel ledger notification.',
    tag: 'hl-general',
    url: './'
  };
  if (e.data) {
    try {
      const parsed = e.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = Object.assign(payload, parsed);
      }
    } catch (err) {
      const txt = e.data.text();
      if (txt) payload.body = txt;
    }
  }
  e.waitUntil(
    self.registration.showNotification(String(payload.title || 'Hostel Ledger'), {
      body: String(payload.body || ''),
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      tag: String(payload.tag || 'hl-general'),
      renotify: true,
      data: { url: String(payload.url || './') }
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const rel = (e.notification.data && e.notification.data.url) || './';
  const targetUrl = new URL(rel, self.registration.scope).href;

  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
        await client.focus();
        client.postMessage({ type: 'HL_NOTIFICATION_CLICK', url: targetUrl });
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});
