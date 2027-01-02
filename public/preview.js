// The frame with unsaved changes, used by the look and layout editors.

export const data = JSON.parse(document.getElementById('data').textContent)
export const t = (text, values = {}) => (data.texts[text] ?? text).replace(/\{(\w+)\}/g, (all, key) => String(values[key] ?? all))

/** Makes an element. Functions become listeners, and other values attributes. */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(key, value)
    else if (['value', 'checked', 'disabled', 'draggable', 'selected'].includes(key)) node[key] = value
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false))
  return node
}

export async function send(url, fields) {
  const res = await fetch(url, { method: 'POST', body: fields instanceof FormData ? fields : new URLSearchParams(fields), headers: { accept: 'application/json' } })
  const isJson = res.headers.get('content-type')?.includes('json')
  if (!isJson) throw new Error(t('That didn’t work. Reload the page and try again.'))
  const answer = await res.json()
  if (answer.problem) throw new Error(answer.problem)
  return answer
}

const frame = document.getElementById('preview')
const tools = document.getElementById('preview-tools')
let guest = false
let narrow = false
let count = 0
let onClick = () => {}
let onLoad = () => {}
export const previewEvents = (click, load) => ([onClick, onLoad] = [click, load])
export const previewDocument = () => frame.contentDocument

/** Shows the page as wide as on a computer, scaled down to the room there is. */
function fit() {
  const { clientWidth: width, clientHeight: height } = frame.parentElement
  const wide = narrow ? 390 : Math.max(1280, width)
  const scale = Math.min(1, width / wide)
  Object.assign(frame.style, { width: `${wide}px`, height: `${height / scale}px`, transform: `scale(${scale})` })
}

let onPage = ''
const address = () => {
  const page = onPage || data.url
  return `${page}${page.includes('?') ? '&' : '?'}preview=${guest ? 'guest' : 'me'}`
}

/** Shows the page again. Replaces the contents instead of reloading, so it doesn't flicker or jump. */
export async function refresh() {
  if (!data.url) return
  const mine = ++count
  const res = await fetch(address())
  const text = await res.text()
  const old = frame.contentDocument
  if (mine !== count || !old?.querySelector('link[data-theme]')) return
  const next = new DOMParser().parseFromString(text, 'text/html')
  const link = next.querySelector('link[data-theme]')
  const current = old.querySelector('link[data-theme]')
  const fresh = old.createElement('link')
  fresh.rel = 'stylesheet'
  fresh.dataset.theme = ''
  fresh.href = `${link.getAttribute('href')}?n=${mine}`
  // The old one goes when the new one is there, so the page is never without colours.
  fresh.addEventListener('load', () => current.remove())
  current.after(fresh)
  old.querySelector('meta[name=color-scheme]').content = next.querySelector('meta[name=color-scheme]').content
  old.body.className = next.body.className
  old.body.replaceChildren(...next.body.childNodes)
  onLoad()
}

export function startPreview() {
  if (!data.url) {
    frame.parentElement.replaceWith(h('p', {}, t('There is nothing to show yet. Write a first topic to see this page here.')))
    return
  }
  const size = (label, phone) => h('button', {
    type: 'button', class: 'button quiet', 'aria-pressed': String(!phone),
    click: (e) => {
      narrow = phone
      fit()
      for (const b of tools.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed', String(b === e.currentTarget))
    },
  }, label)
  tools.append(size(t('Computer'), false), size(t('Phone'), true), h('label', { class: 'check' },
    h('input', { type: 'checkbox', change: (e) => { guest = e.target.checked; refresh() } }), ` ${t('As a visitor')}`))
  if (data.pages?.length > 1) {
    tools.append(h('select', { 'aria-label': t('Page'), change: (e) => { onPage = e.target.value; refresh() } },
      data.pages.map(({ label, url }) => h('option', { value: url }, label))))
  }
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument
    // Clicks choose a block instead of leaving the page.
    doc.addEventListener('click', (e) => {
      e.preventDefault()
      const block = e.target.closest?.('[data-block]')
      if (block) onClick(block.dataset.block)
    }, true)
    doc.addEventListener('submit', (e) => e.preventDefault(), true)
    onLoad()
  })
  new ResizeObserver(fit).observe(frame.parentElement)
  frame.src = address()
}

export function debounce(run, ms) {
  let timer
  return () => {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
  }
}
