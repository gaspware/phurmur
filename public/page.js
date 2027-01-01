// Menus close when you press Escape or click somewhere else. Without this, the button that opened them closes them.
const close = (except) => {
  for (const menu of document.querySelectorAll('details.menu[open]')) if (menu !== except) menu.open = false
}
document.addEventListener('click', (e) => close(e.target.closest?.('details.menu')))
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  const open = document.activeElement?.closest('details.menu[open]')
  close()
  open?.querySelector('summary').focus()
})

// Videos play where their card is. Nothing comes from the other site until someone presses Play.
function players(root) {
  for (const card of root.querySelectorAll('.link-card[data-player]')) {
    const button = card.querySelector('.play')
    for (const x of card.querySelectorAll('[hidden]')) x.hidden = false
    button.addEventListener('click', () => {
      const frame = document.createElement('iframe')
      Object.assign(frame, { src: card.dataset.player, title: card.querySelector('a').textContent, allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' })
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
      card.querySelector('img')?.remove()
      button.replaceWith(frame)
      frame.focus()
    })
  }
}
players(document)
// Posts that came while the page was open
document.addEventListener('phurmur:added', (e) => players(e.target))

// Hidden text in a line shows after a click, or while it has the focus when there is no script.
document.documentElement.classList.add('scripted')
const show = (x) => x.classList.add('open')
document.addEventListener('click', (e) => {
  const hidden = e.target.closest?.('.body .spoiler:not(details, .open)')
  if (!hidden || hidden.closest('.ProseMirror')) return
  e.preventDefault()
  show(hidden)
})
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.body .spoiler:not(details, .open)')) {
    e.preventDefault()
    show(e.target)
  }
})

// Picking several topics or posts
const pickForm = document.querySelector('#picked')
if (pickForm) {
  const boxes = [...document.querySelectorAll('input.pick')]
  const words = pickForm.querySelector('[data-picked]')
  const all = pickForm.querySelector('[data-pick-all]')
  const before = words.textContent
  const count = () => {
    const n = boxes.filter((x) => x.checked).length
    words.textContent = n ? words.dataset.picked.replace('{n}', n) : before
  }
  all.hidden = false
  all.addEventListener('click', () => {
    const on = boxes.some((x) => !x.checked)
    for (const x of boxes) x.checked = on
    count()
  })
  document.addEventListener('change', (e) => e.target.matches('input.pick') && count())
  count()
}
