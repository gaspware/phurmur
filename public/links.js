// Shows a box with one link per line as rows that can be dragged. The box itself works without this.
import { between, dragging } from './drag.js'

for (const box of document.querySelectorAll('[data-links]')) {
  const texts = JSON.parse(box.dataset.links)
  const area = box.querySelector('textarea')
  const label = box.querySelector('label')
  const list = document.createElement('ul')
  list.className = 'items links'
  list.setAttribute('aria-label', texts.name)

  const save = () => {
    area.value = [...list.children].map((r) => [...r.querySelectorAll('input')].map((i) => i.value.trim()))
      .filter((v) => v.some(Boolean)).map(([name, url]) => `${name} | ${url}`).join('\n')
  }
  const button = (text, name, click) => {
    const b = document.createElement('button')
    Object.assign(b, { type: 'button', className: 'icon', textContent: text })
    b.setAttribute('aria-label', name)
    b.addEventListener('click', () => { click(b); save() })
    return b
  }
  const input = (name, value, placeholder) => {
    const i = document.createElement('input')
    Object.assign(i, { type: 'text', value, placeholder })
    i.setAttribute('aria-label', name)
    i.addEventListener('input', save)
    return i
  }
  const add = (name, url) => {
    const row = document.createElement('li')
    row.className = 'item item-row'
    row.dataset.drag = ''
    const grip = document.createElement('span')
    grip.className = 'grip'
    grip.setAttribute('aria-hidden', 'true')
    const fields = document.createElement('div')
    fields.className = 'link-fields'
    fields.append(input(texts.label, name, texts.label), input(texts.url, url, 'https://'))
    row.append(grip, fields,
      button('↑', texts.up, (b) => { row.previousElementSibling?.before(row); b.focus() }),
      button('↓', texts.down, (b) => { row.nextElementSibling?.after(row); b.focus() }),
      button('✕', texts.remove, () => { (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('input').focus(); row.remove() }))
    list.append(row)
    return row
  }
  for (const line of area.value.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.lastIndexOf('|')
    add(line.slice(0, Math.max(at, 0)).trim(), line.slice(at + 1).trim())
  }
  const more = document.createElement('button')
  Object.assign(more, { type: 'button', className: 'link', textContent: texts.add })
  more.addEventListener('click', () => add('', '').querySelector('input').focus())

  const heading = document.createElement('p')
  heading.className = 'label'
  heading.textContent = texts.name
  label.hidden = area.hidden = true
  box.append(heading, list, more)

  dragging(list, {
    over(row, x, y) {
      const { top, bottom } = list.getBoundingClientRect()
      if (y < top - 60 || y > bottom + 60) return null
      const rows = [...list.querySelectorAll('li:not(.ghost)')]
      const { index, line } = between(list, rows, y)
      return { to: rows[index] ?? null, line }
    },
    drop(row, before) {
      if (before !== row) list.insertBefore(row, before)
      save()
    },
  })
}
