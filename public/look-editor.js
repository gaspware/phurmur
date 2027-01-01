import { debounce, refresh, send, startPreview } from './preview.js'

const form = document.getElementById('look')
const contrast = document.getElementById('contrast')
const draft = async () => {
  const { warnings } = await send('/admin/look/draft', new URLSearchParams(new FormData(form)))
  contrast.hidden = !warnings.length
  contrast.textContent = warnings.join(' ')
}
form.addEventListener('input', debounce(async () => {
  await draft()
  await refresh()
}, 250))
// The browser may have kept unsaved values from before a reload.
draft().then(startPreview)
