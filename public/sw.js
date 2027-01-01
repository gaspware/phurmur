// Shows notifications while the forum isn't open. It keeps no pages, so the forum is never out of date.
addEventListener('install', () => skipWaiting())
addEventListener('activate', (e) => e.waitUntil(clients.claim()))
addEventListener('push', (e) => {
  const { title, body, path, tag } = e.data.json()
  e.waitUntil(registration.showNotification(title, { body, tag, renotify: !!tag, icon: '/icon', data: { path } }))
})
addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data.path, location.origin)
  if (url.origin !== location.origin) return
  e.waitUntil((async () => {
    const open = await clients.matchAll({ type: 'window' })
    // The page they are on may hold something they are writing.
    const same = open.find((x) => x.url.split('#')[0] === url.href.split('#')[0])
    return same ? same.focus() : clients.openWindow(url.href)
  })())
})
