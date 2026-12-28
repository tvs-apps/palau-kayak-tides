const CACHE_NAME = 'palau-flow-app-v23';
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './gpx-kml.js',
  './route-engine.js',
  './weather-engine.js',
  './pois.json', './palau_dem.bin.gz', './palau_wind_atlas.bin.gz',
  './opfs-worker.js',
  './manifest.json',
  './icon.svg',
  './icon-180.png'
];

self.addEventListener('install', (e) => {
  // 'reload' skips the browser's own cache, so an update never saves stale files
  e.waitUntil(caches.open(CACHE_NAME)
    .then((c) => c.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('palau-flow-app-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  // Forecasts and searches go straight to the network; app files come from the phone first
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE_NAME).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(e.request);
    } catch (err) {
      const page = e.request.mode === 'navigate' && await c.match('./index.html');
      if (page) return page;
      throw err;
    }
  }));
});
