// Moving things by dragging, with a mouse, a finger or a pen. The browser's own drag and drop
// doesn't work with fingers. Whatever is dragged must also have buttons that do the same.

const EDGE = 60

const scroller = (node) => {
  for (let x = node; x && x !== document.body; x = x.parentElement) {
    if (x.scrollHeight > x.clientHeight && /auto|scroll/.test(getComputedStyle(x).overflowY)) return x
  }
  return document.scrollingElement
}

/**
 * Lets what has data-drag inside root be dragged: anywhere with a mouse, and by its .grip with a finger,
 * so that the page can still be scrolled.
 *
 * over(row, x, y) says where the row would land: { to, line: { x, y, width } } or { to, into: element }, or null for nowhere.
 * drop(row, to) moves it there.
 */
export function dragging(root, { over, drop }) {
  const line = document.createElement('div')
  line.className = 'drop-line'

  root.addEventListener('dragstart', (e) => e.target.closest?.('[data-drag]') && e.preventDefault())
  root.addEventListener('pointerdown', (down) => {
    const row = down.target.closest('[data-drag]')
    if (!row || down.button !== 0 || !down.isPrimary || down.target.closest('input, select, textarea')) return
    if (down.pointerType !== 'mouse' && !down.target.closest('.grip')) return
    const box = row.getBoundingClientRect()
    let { clientX: x, clientY: y } = down
    let ghost = null
    let place = null
    let into = null
    let frame = 0

    const begin = () => {
      ghost = row.cloneNode(true)
      ghost.classList.add('ghost')
      ghost.inert = true
      for (const n of [ghost, ...ghost.querySelectorAll('[id]')]) n.removeAttribute('id')
      ghost.style.width = `${box.width}px`
      row.after(ghost)
      row.classList.add('lifted')
      document.documentElement.classList.add('dragging')
      // Keeps the pointer when it passes over a frame, such as the preview.
      row.setPointerCapture(down.pointerId)
      const area = scroller(root)
      const tick = () => {
        const { top, bottom } = area === document.scrollingElement ? { top: 0, bottom: innerHeight } : area.getBoundingClientRect()
        const by = y < top + EDGE ? y - top - EDGE : y > bottom - EDGE ? y - bottom + EDGE : 0
        if (by) {
          const was = area.scrollTop
          area.scrollTop += Math.max(-15, Math.min(15, by / 4))
          if (area.scrollTop !== was) look()
        }
        frame = requestAnimationFrame(tick)
      }
      tick()
    }
    const look = () => {
      ghost.style.transform = `translate(${box.left + x - down.clientX}px, ${box.top + y - down.clientY}px)`
      place = over(row, x, y)
      into?.classList.remove('drop-into')
      into = place?.into ?? null
      into?.classList.add('drop-into')
      if (place?.line) {
        line.style.width = `${place.line.width}px`
        line.style.transform = `translate(${place.line.x}px, ${place.line.y}px)`
        root.append(line)
      } else line.remove()
    }
    const move = (e) => {
      if (e.pointerId !== down.pointerId) return
      ;({ clientX: x, clientY: y } = e)
      if (!ghost) {
        if (Math.hypot(x - down.clientX, y - down.clientY) < 5) return
        begin()
      }
      look()
    }
    const end = (e) => {
      if (e.type === 'keydown' ? e.key !== 'Escape' : e.pointerId !== down.pointerId) return
      stop.abort()
      if (!ghost) return
      cancelAnimationFrame(frame)
      ghost.remove()
      line.remove()
      into?.classList.remove('drop-into')
      row.classList.remove('lifted')
      document.documentElement.classList.remove('dragging')
      // Letting go is not a click on what is under the pointer.
      const noClick = (click) => { click.preventDefault(); click.stopPropagation() }
      addEventListener('click', noClick, { capture: true, once: true })
      // After Escape the button is still held, so the click comes later.
      const allow = () => setTimeout(() => removeEventListener('click', noClick, true))
      if (e.type === 'keydown') addEventListener('pointerup', allow, { once: true })
      else allow()
      if (e.type === 'pointerup' && place) drop(row, place.to)
    }
    const stop = new AbortController()
    const { signal } = stop
    addEventListener('pointermove', move, { signal })
    for (const type of ['pointerup', 'pointercancel', 'keydown']) addEventListener(type, end, { signal })
  })
}

/** Where y is in a plain list: the number of rows before it, and the line to draw there. */
export function between(list, rows, y) {
  const boxes = rows.map((r) => r.getBoundingClientRect())
  const found = boxes.findIndex((b) => y < b.top + b.height / 2)
  const index = found < 0 ? boxes.length : found
  const { left, width, top } = list.getBoundingClientRect()
  return { index, line: { x: left, width, y: boxes[index]?.top ?? boxes.at(-1)?.bottom ?? top } }
}
