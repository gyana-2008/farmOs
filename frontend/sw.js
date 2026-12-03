const CACHE_NAME = 'farmvoice-field-v23-mobilenetv2-v11-assistant50';
const SHELL = [
  './', './index.html', './styles.css', './premium.css', './reference-dashboard.css', './records.css', './app.js', './config.js',
  './manifest.webmanifest', './weather.css', './weather.js', './auth.css', './auth.js', './crop-doctor.css', './crop-doctor.js', './farm-assistant.js', './assets/icon.svg', './assets/field-hero.webp', './assets/tomato-leaf.webp', './assets/weather-day.webp',
  './assets/crop-references/manifest.json', './assets/crop-references/disease-guide.json',
  './assets/crop-references/bacterial_spot-01.webp', './assets/crop-references/bacterial_spot-02.webp',
  './assets/crop-references/early_blight-01.webp', './assets/crop-references/early_blight-02.webp',
  './assets/crop-references/late_blight-01.webp', './assets/crop-references/late_blight-02.webp',
  './assets/crop-references/leaf_mold-01.webp', './assets/crop-references/leaf_mold-02.webp',
  './assets/crop-references/septoria_leaf_spot-01.webp', './assets/crop-references/septoria_leaf_spot-02.webp',
  './assets/crop-references/spider_mites-01.webp', './assets/crop-references/spider_mites-02.webp',
  './assets/crop-references/target_spot-01.webp', './assets/crop-references/target_spot-02.webp',
  './assets/crop-references/yellow_leaf_curl_virus-01.webp', './assets/crop-references/yellow_leaf_curl_virus-02.webp',
  './assets/crop-references/mosaic_virus-01.webp', './assets/crop-references/mosaic_virus-02.webp',
  './assets/crop-references/healthy-01.webp', './assets/crop-references/healthy-02.webp'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
  )));
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/') || url.pathname.startsWith('/local-api/')) return;
  event.respondWith(
    fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }).catch(async () => {
      const cached = await caches.match(request);
      return cached || caches.match('./index.html');
    })
  );
});
