/* WHITE PWA shell cache. API requests are never cached; only same-origin app assets. */
const PREFIX = 'white-pwa-'
const CACHE = PREFIX + 'pro-v15-memory-inter'
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-pro-192.png',
  './icons/icon-pro-512.png',
  './icons/apple-touch-icon-pro.png',
  './icons/signature-pro.png',
  './icons/signature-pro-solid.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') {
    return
  }
  const url = new URL(request.url)
  // 同一个域名下可能还部署着 CL WHITE，清理缓存时只删自己前缀的。
  // 只接管同源壳；DeepSeek API 与跨域请求交给网络，避免缓存对话结果。
  if (url.origin !== self.location.origin) {
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy))
          return response
        })
        .catch(() =>
          caches.match('./index.html').then((cached) => cached || caches.match('./'))
        )
    )
    return
  }

  if (
    url.pathname.includes('/static/') ||
    url.pathname.includes('/icons/') ||
    url.pathname.endsWith('.webmanifest')
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone()
              caches.open(CACHE).then((cache) => cache.put(request, copy))
            }
            return response
          })
      )
    )
  }
})
