const CACHE_NAME = 'palau-flow-app-v12';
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
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  // Network-first for live Open-Meteo API calls, cache-first for offline PWA assets
  if (e.request.url.includes('open-meteo.com')) {
    e.respondWith(fetch(e.request));
    return;
  }
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
