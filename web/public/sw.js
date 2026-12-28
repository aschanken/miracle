// Miracle's service worker. Two jobs:
// 1. Web Push notifications (the Trumpet).
// 2. Keeping the app's own files on the device, so the Home Screen app paints before the network answers
//    and still opens when the hub cannot be reached. It never keeps anything from /api: notes stay on the hub.

const SHELL = 'miracle-shell-v1'
const FILES = 'miracle-files-v1'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== SHELL && name !== FILES) await caches.delete(name)
      await self.clients.claim()
    })(),
  )
})

// Built files carry a hash in their name, so a kept copy is never out of date.
const KEPT = /^\/(assets|icons|fonts)\/|^\/(seal\.svg|manifest\.webmanifest)$/
// Paths the hub answers itself: never the app's page.
const HUB = /^\/(api|a|s|plugins|cdn-cgi|sw\.js)(\/|$)/

async function trim(cache, most) {
  const keys = await cache.keys()
  for (const key of keys.slice(0, Math.max(0, keys.length - most))) await cache.delete(key)
}

async function file(request) {
  const cache = await caches.open(FILES)
  const hit = await cache.match(request)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok && res.type === 'basic') {
    await cache.put(request, res.clone())
    trim(cache, 120)
  }
  return res
}

// The page itself always comes from the hub when the hub answers, so a new build and a sign-in redirect
// are never hidden by an old copy. The kept copy is only for when there is no answer at all.
async function page(request) {
  try {
    const res = await fetch(request)
    const type = res.headers.get('content-type') || ''
    if (res.ok && res.type === 'basic' && !res.redirected && type.includes('text/html')) {
      const cache = await caches.open(SHELL)
      await cache.put('/', res.clone())
    }
    return res
  } catch (err) {
    const kept = await (await caches.open(SHELL)).match('/')
    if (kept) return kept
    throw err
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    if (!HUB.test(url.pathname)) event.respondWith(page(request))
    return
  }
  if (KEPT.test(url.pathname)) event.respondWith(file(request))
})

function safePath(raw) {
  return typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/altar'
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {}
      try {
        data = event.data ? event.data.json() : {}
      } catch {
        const text = event.data ? event.data.text() : ''
        if (text) data = { body: text }
      }

      const tag = typeof data.tag === 'string' && data.tag ? data.tag : undefined

      if (data.close) {
        if (tag) {
          const existing = await self.registration.getNotifications({ tag })
          for (const notification of existing) notification.close()
        }
        return
      }

      const title = typeof data.title === 'string' && data.title ? data.title : 'Miracle needs you'
      const body = typeof data.body === 'string' ? data.body : ''
      const url = safePath(data.url)

      await self.registration.showNotification(title, {
        body,
        tag,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        renotify: Boolean(tag),
        silent: Boolean(data.silent),
        data: { url },
      })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const rawUrl = event.notification.data && event.notification.data.url
  const targetUrl = new URL(safePath(rawUrl), self.location.origin).href

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of clients) {
        if (!client.url.startsWith(self.location.origin)) continue
        if ('focus' in client) await client.focus()
        if ('navigate' in client && client.url !== targetUrl) {
          try {
            const navigated = await client.navigate(targetUrl)
            if (navigated && 'focus' in navigated) await navigated.focus()
          } catch {
            // Focus succeeded; ignore navigation refusal if the client cannot navigate.
          }
        }
        return
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl)
      }
    })(),
  )
})
