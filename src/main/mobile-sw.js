// Keeps a copy of the iPhone page: it opens at once and says what is wrong when the Mac does
// not answer, instead of a blank page. Everything else goes straight to the network.
const CACHE = 'slashcode-m1'
const PAGE = '/m'
const WAIT = 3500

self.addEventListener('install', (e) => {
  self.skipWaiting()
  // The visit that installs this worker did not go through it: fetch the copy now.
  e.waitUntil(
    fetch(PAGE, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => res.ok && !res.redirected && (await caches.open(CACHE)).put(PAGE, res))
      .catch(() => {})
  )
})
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
)

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (url.origin !== location.origin || e.request.method !== 'GET') return
  if (e.request.mode !== 'navigate' || (url.pathname !== PAGE && url.pathname !== PAGE + '/')) return
  e.respondWith(open(e))
})

async function open(e) {
  const cache = await caches.open(CACHE)
  const network = fetch(e.request).then(async (res) => {
    if (res.ok && res.type === 'basic' && !res.redirected) await cache.put(PAGE, res.clone())
    // 502 and the like: Tailscale answers but SlashCode does not.
    if (res.status >= 500) throw new Error(String(res.status))
    return res
  })
  e.waitUntil(network.catch(() => {}))
  const late = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), WAIT))
  try {
    return await Promise.race([network, late])
  } catch {
    return (await cache.match(PAGE)) || network
  }
}
