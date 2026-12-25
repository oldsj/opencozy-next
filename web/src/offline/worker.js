// The service worker of the wall and a child's page (app-files.ts). vite.config.ts writes it to
// /sw.js with the list of the build's files, so a new build is a new worker with files of its own.
const files = __FILES__;
const cacheName = 'app-__VERSION__';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await cache.addAll(files.map((file) => (file.startsWith('/assets/') ? file : new Request(file, { cache: 'reload' }))));
      // The page must be of this build: during a deploy it can be another's, whose files aren't here.
      const page = await (await cache.match('/')).text();
      if (!files.some((file) => file.endsWith('.js') && page.includes(file))) throw new Error('The page is of another build');
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== cacheName).map((name) => caches.delete(name)))));
});

// The page: the network's, so a new version shows at once; the kept one when there is no answer in
// time, or only an error page.
async function page(request) {
  const kept = await caches.match('/');
  const fresh = fetch(request).then((answer) => (answer.ok || answer.type === 'opaqueredirect' ? answer : (kept ?? answer)));
  if (!kept) return fresh;
  return Promise.race([fresh.catch(() => kept), new Promise((done) => setTimeout(done, 5000, kept))]);
}

self.addEventListener('fetch', (event) => {
  const { method, mode, url } = event.request;
  const { origin, pathname } = new URL(url);
  if (method !== 'GET' || origin !== self.location.origin) return;
  if (mode === 'navigate') {
    if (pathname === '/display' || pathname === '/kid') event.respondWith(page(event.request));
  } else if (pathname !== '/' && files.includes(pathname)) {
    event.respondWith(caches.match(pathname).then((kept) => kept ?? fetch(event.request)));
  }
});
