const CACHE_NAME = 'app-v45';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=45',
  './app.js?v=45',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' }))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;

  if (event.request.method !== 'GET') return;

  // Los archivos con ?v= nunca cambian: salen de la copia guardada
  if (url.searchParams.has('v')) {
    event.respondWith(caches.match(event.request).then((hit) => hit || fetchAndSave(event.request)));
    return;
  }

  // El resto intenta la red; si tarda más de 1,5 s, abre con la copia guardada
  event.respondWith((async () => {
    const network = fetchAndSave(event.request);
    network.catch(() => {});
    const hit = await caches.match(event.request);
    if (!hit) return network;
    const slow = new Promise((resolve) => setTimeout(() => resolve(hit), 1500));
    return Promise.race([network.catch(() => hit), slow]);
  })());
});

async function fetchAndSave(request) {
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, res.clone());
  }
  return res;
}
