// Lets Run open offline. Account data and product lookups are never cached here.
const CACHE = 'run-v2';
const SHELL = ['./', 'index.html', 'styles.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
const CDN = ['https://cdn.jsdelivr.net', 'https://unpkg.com'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(async c => {
  await c.addAll(SHELL);
  await c.add('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2').catch(() => {});
}).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('run-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  const own = url.origin === location.origin, cdn = CDN.includes(url.origin);
  if (!own && !cdn) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: own });
    const fresh = fetch(req, own ? { cache: 'no-cache' } : undefined).then(res => { if (res.ok || res.type === 'opaque') cache.put(req, res.clone()); return res; });
    if (cdn && cached) { e.waitUntil(fresh.catch(() => {})); return cached; }
    try { return await fresh; } catch (err) { if (cached) return cached; if (req.mode === 'navigate') return cache.match('index.html'); throw err; }
  })());
});
