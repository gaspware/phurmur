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
