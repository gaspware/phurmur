// New replies, messages and notifications appear without loading the page again. While a tab is hidden it isn't
// connected, because browsers allow only a few connections to one site.
const list = document.querySelector('.posts[data-live]')
const counters = document.querySelectorAll('[data-count]')
const numberOf = (post) => Number(post.id.split('-')[1])
const posts = () => [...list.querySelectorAll(':scope > article[id]')]

let source
let busy = false
let wanted = 0

function count(link, n) {
  const name = link.dataset.label
  link.querySelector('.unseen').textContent = n ? `${name} (${n})` : name
  let badge = link.querySelector('.badge')
  if (!n) return badge?.remove()
  if (!badge) {
    badge = document.createElement('span')
    badge.className = 'badge'
    badge.ariaHidden = 'true'
    link.append(badge)
  }
  badge.textContent = n > 99 ? '99+' : n
}

const pill = document.createElement('button')
pill.type = 'button'
pill.className = 'button arrived-pill'
pill.hidden = true
/** Says that something came when it is out of view. */
function tell(first) {
  const { top, bottom } = first.getBoundingClientRect()
  if (top < innerHeight - 60 && bottom > 0) return
  pill.textContent = list.dataset.new
  pill.hidden = false
  pill.onclick = () => {
    first.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    pill.hidden = true
  }
  const seen = new IntersectionObserver((found) => {
    if (!found.some((x) => x.isIntersecting)) return
    pill.hidden = true
    seen.disconnect()
  })
  seen.observe(first)
}

/** Takes what is new from a fresh copy of this page, so it looks and works like the rest and nothing is shown that may not be seen. */
async function fetchNew() {
  if (busy) return
  busy = true
  try {
    while (wanted > Math.max(Number(list.dataset.first ?? 0), ...posts().map(numberOf))) {
      const asked = wanted
      const page = new URLSearchParams(location.search).get('page')
      const res = await fetch(location.pathname + (page ? `?page=${page}` : ''))
      if (!res.ok) return
      const fresh = new DOMParser().parseFromString(await res.text(), 'text/html')
      const had = new Set(posts().map((x) => x.id))
      const added = [...fresh.querySelectorAll('.posts > article[id]')].filter((x) => !had.has(x.id)).map((x) => document.importNode(x, true))
      // Someone who is writing below must not have the text jump away.
      const writing = document.activeElement?.closest('form.write')
      const before = writing?.getBoundingClientRect().top
      document.documentElement.style.overflowAnchor = writing ? 'none' : ''
      for (const post of added) {
        post.classList.add('arrived')
        list.append(post)
        post.dispatchEvent(new CustomEvent('phurmur:added', { bubbles: true }))
      }
      const counted = document.querySelector('[data-replies]')
      if (counted) counted.textContent = fresh.querySelector('[data-replies]')?.textContent ?? counted.textContent
      const pages = fresh.querySelector('.posts ~ .pager')
      if (pages) {
        document.querySelector('.posts ~ .pager')?.remove()
        list.after(document.importNode(pages, true))
      }
      if (writing) scrollBy({ top: writing.getBoundingClientRect().top - before, behavior: 'instant' })
      if (added.length) tell(added[0])
      // The rest is on the next page, which the links below now show.
      if (!fresh.querySelector('.posts[data-live]')) {
        list.removeAttribute('data-live')
        connect()
        return
      }
      if (wanted === asked) return
    }
  } catch { /* Offline. The next change tries again. */ } finally {
    busy = false
  }
}

function connect() {
  source?.close()
  source = undefined
  if (document.hidden) return
  const about = list?.dataset.live
  if (!about && !counters.length) return
  source = new EventSource(`/live${about ? `?${about}` : ''}`)
  source.addEventListener('message', (e) => {
    const now = JSON.parse(e.data)
    for (const link of counters) if (link.dataset.count in now) count(link, now[link.dataset.count])
    if (list && now.last) {
      wanted = now.last
      void fetchNew()
    }
  })
}
if (list) document.body.append(pill)
document.addEventListener('visibilitychange', connect)
// A page that is being left, or kept for the Back button, must not hold on to its connection.
addEventListener('pagehide', () => source?.close())
addEventListener('pageshow', (e) => e.persisted && connect())
connect()
