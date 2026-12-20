const prefix = 'tvfreak:' + self.registration.scope + ':'
const cacheName = prefix + 'v6'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const {request} = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope) ||
      url.pathname.includes('/api/') || url.pathname.endsWith('/movie-import.json')) return
  const hashed = /\/assets\/[^/]+-[\w-]{8,}\.(js|css)$/.test(url.pathname)
  const navigation = request.mode === 'navigate'
  event.respondWith((async () => {
    const cache = await caches.open(cacheName).catch(() => null)
    if (hashed) {
      const hit = await cache?.match(request)
      if (hit) return hit
    }
    try {
      const response = await fetch(request, navigation ? {cache:'no-store'} : {})
      if (response.ok && cache) await cache.put(request,response.clone()).catch(() => {})
      return response
    } catch {
      return (await cache?.match(request,{ignoreSearch:navigation})) || Response.error()
    }
  })())
})
