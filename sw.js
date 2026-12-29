// Scope the static cache to this project. Authenticated REST responses never pass through this cache.
const scope = self.registration.scope
const prefix = 'memo-shell|' + scope + '|'
const version = prefix + 'bedeb928ec5d280f'
const shell = ['./', './style.css', './launch.js', './app.mjs', './client.mjs', './lib/study-core.mjs',
  './lib/sync-merge.mjs', './lib/github-store.mjs', './icon-192.png', './icon-512.png', './manifest.json']
const paths = new Map(shell.map(file => [new URL(file, scope).pathname, file]))
paths.set(new URL('./index.html', scope).pathname, './')
self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(version)).addAll(shell)
  await self.skipWaiting()
})()))
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== version) await caches.delete(key)
  }
  await self.clients.claim()
})()))
self.addEventListener('fetch', e => {
  const req = e.request
  const url = new URL(req.url)
  const key = paths.get(url.pathname)
  if (!key || req.method !== 'GET' || url.origin !== location.origin || req.headers.has('Authorization')) return
  e.respondWith((async () => {
    const cache = await caches.open(version)
    const hit = await cache.match(key)
    if (hit) return hit
    return fetch(req)
  })())
})
