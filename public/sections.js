// Ordering the sections by dragging. The buttons work without this.
import { dragging } from './drag.js'

const root = document.getElementById('sections')
const status = document.getElementById('sections-status')
const say = (text, values = {}) => text.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all)
root.classList.add('can-drag')
document.getElementById('sections-help').hidden = false

const rows = () => [...root.querySelectorAll('li:not(.ghost)')]
const kids = (id) => rows().filter((r) => r.dataset.parent === id)
const row = (id) => rows().find((r) => r.dataset.id === id)
/** The section a row comes before, among those in the same place. */
const beforeOf = (r) => {
  const beside = kids(r.dataset.parent)
  return beside[beside.indexOf(r) + 1]?.dataset.id ?? ''
}

function over(item, x, y) {
  const { id } = item.dataset
  const all = rows()
  const box = (r) => r.getBoundingClientRect()
  const last = all.at(-1)
  if (y < box(all[0]).top - 60 || y > box(last).bottom + 60) return null

  const place = (parent, before) => {
    if (before === id) before = beforeOf(item)
    const end = parent ? kids(parent).at(-1) ?? row(parent) : last
    const list = box(item.parentElement)
    const indent = parent ? 48 : 0
    return { to: { parent, before }, line: { x: list.left + indent, width: list.width - indent, y: before ? box(row(before)).top : box(end).bottom } }
  }
  if (y > box(last).bottom) return place('', '')
  const at = all.find((r) => y <= box(r).bottom)
  const main = at.dataset.parent ? row(at.dataset.parent) : at
  const inside = kids(main.dataset.id)
  const { top, height } = box(at)
  const upper = y < top + height / 2

  // One that holds others can't go inside one, so it goes before or after the whole family.
  if (kids(id).length) {
    if (main === item) return null
    return y < (box(main).top + box(inside.at(-1) ?? main).bottom) / 2 ? place('', main.dataset.id) : place('', beforeOf(main))
  }
  if (at === item) return null
  if (at !== main) return place(main.dataset.id, upper ? at.dataset.id : beforeOf(at))
  if (Math.abs(y - top - height / 2) < height * 0.22) return { to: { parent: main.dataset.id, before: '' }, into: main }
  if (upper) return place('', main.dataset.id)
  return inside.some((r) => r !== item) ? place(main.dataset.id, inside[0].dataset.id) : place('', beforeOf(main))
}

/** Sends a change and shows the list as it is then. */
async function send(id, fields) {
  try {
    const res = await fetch(`/admin/sections/${id}/order`, { method: 'POST', body: new URLSearchParams(fields) })
    const page = new DOMParser().parseFromString(await res.text(), 'text/html')
    const list = page.querySelector('#sections ul')
    if (!list) throw new Error()
    root.replaceChildren(document.adoptNode(list))
    const problem = page.querySelector('.problem')
    status.className = problem ? 'problem' : 'notice'
    status.textContent = problem?.textContent ?? ''
    return !problem
  } catch {
    status.className = 'problem'
    status.textContent = status.dataset.failed
    return false
  }
}

async function drop(item, to) {
  const { id, name, parent } = item.dataset
  const was = { parent, before: beforeOf(item) }
  if (to.parent === was.parent && to.before === was.before) return
  if (!(await send(id, to))) return
  const text = to.parent === parent ? status.dataset.moved : to.parent ? status.dataset.inside : status.dataset.main
  const undo = document.createElement('button')
  undo.type = 'button'
  undo.className = 'link'
  undo.textContent = status.dataset.undo
  undo.addEventListener('click', () => send(id, was))
  status.replaceChildren(say(text, { name, parent: row(to.parent)?.dataset.name }), ' ', undo)
}
dragging(root, { over, drop })

// The buttons, without loading the page again, so the place on it and the focus stay.
root.addEventListener('submit', async (e) => {
  e.preventDefault()
  const { id } = e.target.closest('li').dataset
  const { value } = e.submitter
  await send(id, { way: value })
  const buttons = [...(row(id)?.querySelectorAll('button') ?? [])]
  ;(buttons.find((b) => b.value === value && !b.disabled) ?? buttons.find((b) => !b.disabled))?.focus()
})
