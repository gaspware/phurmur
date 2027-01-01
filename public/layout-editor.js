import { between, dragging } from './drag.js'
import { data, debounce, h, previewDocument, previewEvents, refresh, send, startPreview, t } from './preview.js'

const root = document.getElementById('layout')
const { types, areas } = data
let layout = data.layout
/** The chosen block, as the list it is in and its place there. */
let chosen = null
let adding = null
let undo = []
let dirty = false
let problem = ''

const optionValue = (o) => (typeof o === 'string' ? o : o.value)
const optionLabel = (o) => (typeof o === 'string' ? o : o.label)
const slotName = (name) => t(name[0].toUpperCase() + name.slice(1))
const nameOf = (block) => types[block.type]?.name ?? block.type
/** A few words from the block, to tell two of the same type apart. */
const hint = (block) => {
  const words = String(['title', 'text', 'label', 'alt'].map((k) => block.data[k]).find(Boolean) ?? '').slice(0, 40)
  return words === nameOf(block) ? '' : words
}

function newBlock(type) {
  const { fields, slots, variants } = types[type]
  return {
    type, show: 'all',
    data: Object.fromEntries(fields.map((f) => [f.name, f.default ?? (f.type === 'checkbox' ? false : f.type === 'number' ? 0 : f.type === 'select' ? optionValue(f.options[0]) : '')])),
    variants: Object.fromEntries(variants.map((v) => [v.name, optionValue(v.options[0])])),
    slots: Object.fromEntries(slots.map((s) => [s, []])),
  }
}

// Changing

const showDraft = debounce(async () => {
  try {
    await send(`${data.save}/draft`, { layout: JSON.stringify(layout) })
    problem = ''
    await refresh()
  } catch (err) {
    problem = err.message
  }
  drawStatus()
}, 200)

/** Remembers how it was, makes the change and shows it. Typing in one field counts as one change. */
let lastField = null
function change(run, field = null) {
  if (!field || field !== lastField) undo.push(JSON.stringify(layout))
  if (undo.length > 100) undo.shift()
  lastField = field
  run()
  dirty = true
  if (field) drawStatus()
  else draw()
  showDraft()
}

const holds = (block, list) => Object.values(block.slots).some((s) => s === list || s.some((b) => holds(b, list)))

function move(from, to) {
  const block = from.list[from.index]
  if (holds(block, to.list)) return
  change(() => {
    from.list.splice(from.index, 1)
    const index = from.list === to.list && from.index < to.index ? to.index - 1 : to.index
    to.list.splice(index, 0, block)
    chosen = { list: to.list, index }
  })
}

/** Finds the block behind an address such as main/0/cards/1. */
function find(path) {
  const [area, ...rest] = path.split('/')
  let list = layout[area]
  for (;;) {
    const index = Number(rest.shift())
    if (!rest.length) return list?.[index] ? { list, index } : null
    list = list[index].slots[rest.shift()]
  }
}
function pathOf(list, index) {
  const search = (l, path) => {
    if (l === list) return `${path}/${index}`
    for (const [i, b] of l.entries()) for (const [name, inner] of Object.entries(b.slots)) {
      const found = search(inner, `${path}/${i}/${name}`)
      if (found) return found
    }
    return null
  }
  for (const a of areas) {
    const found = search(layout[a.id], a.id)
    if (found) return found
  }
  return null
}

// Drawing

/** What the rows and lists on the page stand for: a block's place, the type of a new block, or a list. */
let behind = new WeakMap()
const stands = (node, for_) => (behind.set(node, for_), node)

function drawList(list, label) {
  const items = list.map((block, index) => {
    const here = { list, index }
    const isChosen = chosen?.list === list && chosen.index === index
    const slots = Object.entries(block.slots)
    return h('li', { class: isChosen ? 'item chosen' : 'item' },
      stands(h('div', { class: 'item-row', 'data-drag': '' },
      h('span', { class: 'grip', 'aria-hidden': 'true' }),
      h('button', { type: 'button', class: 'item-name', 'aria-expanded': String(isChosen), click: () => { chosen = isChosen ? null : here; adding = null; lastField = null; draw() } },
        nameOf(block), hint(block) && h('span', { class: 'meta' }, ` ${hint(block)}`), block.show !== 'all' && [' ', h('span', { class: 'tag' }, block.show === 'guests' ? t('Visitors') : t('Members'))]),
      h('button', { type: 'button', class: 'icon', 'aria-label': t('Move {block} up', { block: nameOf(block) }), disabled: index === 0, click: () => move(here, { list, index: index - 1 }) }, '↑'),
      h('button', { type: 'button', class: 'icon', 'aria-label': t('Move {block} down', { block: nameOf(block) }), disabled: index === list.length - 1, click: () => move(here, { list, index: index + 2 }) }, '↓')), here),
      isChosen && drawSettings(block, here),
      slots.map(([name, inner]) => h('div', { class: 'slot' }, drawList(inner, slotName(name)))))
  })
  const open = adding === list
  return h('div', { class: 'area-list' },
    h('div', { class: 'area-head' }, h('strong', {}, label),
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(open), 'aria-label': t('Add a block to {area}', { area: label }), click: () => { adding = open ? null : list; draw() } }, open ? t('Cancel') : t('Add block'))),
    open && drawPalette(list),
    stands(h('ul', { class: 'items' }, items, !items.length && h('li', { class: 'meta empty' }, t('Empty'))), list))
}

function drawPalette(list) {
  const groups = Map.groupBy(Object.entries(types), ([, b]) => b.category)
  return h('div', { class: 'palette' }, [...groups].map(([category, blocks]) => h('fieldset', {}, h('legend', {}, t(category)),
    blocks.map(([type, b]) => stands(h('button', {
      type: 'button', title: b.description, 'data-drag': '',
      click: () => change(() => { list.push(newBlock(type)); chosen = { list, index: list.length - 1 }; adding = null }),
    }, b.name), { type })))))
}

let nextId = 0
function drawSettings(block, here) {
  const def = types[block.type]
  const labelled = (label, input, help) => {
    const id = `f${nextId++}`
    input.id = id
    return [h('label', { for: id }, label), input, help && h('p', { class: 'meta' }, help)]
  }
  const select = (options, value, set) => h('select', { change: (e) => change(() => set(e.target.value)) },
    options.map((o) => h('option', { value: optionValue(o), selected: optionValue(o) === value }, optionLabel(o))))
  const field = (f) => {
    const value = block.data[f.name]
    const type = (read) => (e) => change(() => { block.data[f.name] = read(e.target) }, `${pathOf(here.list, here.index)} ${f.name}`)
    if (f.type === 'checkbox') {
      return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value === true, change: type((x) => x.checked) }), ` ${f.label}`)
    }
    if (f.type === 'select') return labelled(f.label, select(f.options, value, (v) => (block.data[f.name] = v)), f.help)
    if (f.type === 'section') {
      return labelled(f.label, select([{ value: '', label: t('All sections') }, ...data.sections.map((s) => ({ value: s.id, label: s.name }))], value, (v) => (block.data[f.name] = v)), f.help)
    }
    if (f.type === 'image') return drawImage(f, value, (v) => change(() => { block.data[f.name] = v }))
    if (f.type === 'textarea' || f.type === 'html') return labelled(f.label, h('textarea', { rows: 5, value, input: type((x) => x.value) }), f.help)
    if (f.type === 'number') return labelled(f.label, h('input', { type: 'number', min: f.min, max: f.max, value, input: type((x) => Number(x.value)) }), f.help)
    return labelled(f.label, h('input', { type: 'text', value, placeholder: f.type === 'url' ? 'https://' : undefined, input: type((x) => x.value) }), f.help)
  }
  const places = areas.filter((a) => layout[a.id] !== here.list)
  return h('div', { class: 'settings stack' },
    !def && h('p', {}, t('This block needs an extension that isn’t on. It keeps its settings.')),
    (def?.fields ?? []).map(field),
    (def?.variants ?? []).map((v) => labelled(v.label, select(v.options, block.variants[v.name], (x) => (block.variants[v.name] = x)))),
    labelled(t('Who sees it'), select([{ value: 'all', label: t('Everyone') }, { value: 'guests', label: t('Visitors') }, { value: 'members', label: t('Members') }], block.show, (v) => (block.show = v))),
    places.length > 0 && labelled(t('Move to'), h('select', { change: (e) => e.target.value && move(here, { list: layout[e.target.value], index: layout[e.target.value].length }) },
      h('option', { value: '' }, t('Stay here')), places.map((a) => h('option', { value: a.id }, a.name)))),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'link', click: () => change(() => { here.list.splice(here.index + 1, 0, structuredClone(block)); chosen = { list: here.list, index: here.index + 1 } }) }, t('Make a copy')),
      h('button', { type: 'button', class: 'link', click: () => change(() => { here.list.splice(here.index, 1); chosen = null }) }, t('Remove block'))))
}

function drawImage(f, value, set) {
  const upload = async (e) => {
    const [file] = e.target.files
    if (!file) return
    const body = new FormData()
    body.set('file', file)
    try {
      const before = new Set(data.images.map((i) => i.file))
      data.images = (await send('/admin/images', body)).images
      const added = data.images.find((i) => !before.has(i.file))
      problem = ''
      if (added) set(added.file)
      else draw()
    } catch (err) {
      problem = err.message
      drawStatus()
    }
  }
  const choice = (file, name, inside) => h('button', { type: 'button', 'aria-label': name, title: name, 'aria-pressed': String(value === file), click: () => set(file) }, inside)
  return h('fieldset', { class: 'images' }, h('legend', {}, f.label),
    choice('', t('No image'), '✕'), data.images.map((i) => choice(i.file, i.name, h('img', { src: `/images/${i.file}`, alt: '', loading: 'lazy' }))),
    h('label', { class: 'meta' }, t('Upload another'), ' ', h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', change: upload })))
}

const status = h('p', { role: 'status' })
const saveButton = h('button', { type: 'button', class: 'button', click: save }, t('Save'))
const undoButton = h('button', { type: 'button', class: 'button quiet', click: () => { layout = JSON.parse(undo.pop()); chosen = adding = lastField = null; dirty = true; draw(); showDraft() } }, t('Undo'))
function drawStatus(text = '') {
  status.className = problem ? 'problem' : 'meta'
  status.textContent = problem || text || (dirty ? t('Not saved yet.') : '')
  undoButton.disabled = !undo.length
  saveButton.disabled = !dirty
}
async function save() {
  try {
    await send(data.save, { layout: JSON.stringify(layout) })
    dirty = false
    problem = ''
    document.getElementById('reset')?.removeAttribute('hidden')
    drawStatus(t('Saved.'))
  } catch (err) {
    problem = err.message
    drawStatus()
  }
}

const lists = h('div')
dragging(lists, {
  over(row, x, y) {
    const ul = document.elementFromPoint(x, y)?.closest('.items')
    const list = ul && behind.get(ul)
    const from = behind.get(row)
    if (!list || (from.list && holds(from.list[from.index], list))) return null
    const { index, line } = between(ul, [...ul.children].filter((r) => r.matches('.item')), y)
    return { to: { list, index }, line }
  },
  drop(row, to) {
    const from = behind.get(row)
    if (from.list) {
      if (from.list !== to.list || (to.index !== from.index && to.index !== from.index + 1)) move(from, to)
    } else change(() => { to.list.splice(to.index, 0, newBlock(from.type)); chosen = to; adding = null })
  },
})
/** Draws everything again. Focus stays on the same control, so the keyboard keeps working. */
function draw() {
  const active = document.activeElement
  const label = lists.contains(active) && (active.getAttribute('aria-label') ?? active.id)
  nextId = 0
  behind = new WeakMap()
  lists.replaceChildren(...areas.map((a) => drawList(layout[a.id], a.name)))
  if (label) [...lists.querySelectorAll('button, input, select, textarea')].find((x) => (x.getAttribute('aria-label') ?? x.id) === label)?.focus()
  drawStatus()
  mark()
}
/** Outlines the chosen block in the preview. */
function mark() {
  const doc = previewDocument()
  for (const x of doc?.querySelectorAll('.chosen-block') ?? []) x.classList.remove('chosen-block')
  const path = chosen && pathOf(chosen.list, chosen.index)
  if (path) doc?.querySelector(`[data-block="${path}"]`)?.classList.add('chosen-block')
}

previewEvents((path) => {
  const found = find(path)
  if (!found) return
  chosen = found
  adding = lastField = null
  draw()
  lists.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
}, mark)
addEventListener('beforeunload', (e) => dirty && e.preventDefault())
document.getElementById('reset')?.addEventListener('submit', () => (dirty = false))

root.replaceChildren(h('div', { class: 'row save' }, saveButton, undoButton, status), lists)
draw()
// Starts from what is saved, not from a draft left by an earlier visit.
send(`${data.save}/draft`, { layout: JSON.stringify(layout) }).then(startPreview, (err) => { problem = err.message; drawStatus() })
