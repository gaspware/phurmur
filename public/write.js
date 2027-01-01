// Makes writing easier where JavaScript is on. Everything here also has a button that works without it.

const MAX_SIDE = 2400

/** Makes a large picture smaller, which also turns it the right way up. Animations stay as they are. */
async function shrink(file, side, square = false) {
  if (file.type === 'image/gif' || !self.createImageBitmap) return file
  try {
    const image = await createImageBitmap(file)
    const edge = Math.min(image.width, image.height)
    const [w, h] = square ? [edge, edge] : [image.width, image.height]
    const scale = Math.min(1, side / Math.max(w, h))
    if (scale === 1 && !square && file.size < 1.5e6) return file
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    canvas.getContext('2d').drawImage(image, (image.width - w) / 2, (image.height - h) / 2, w, h, 0, 0, canvas.width, canvas.height)
    // PNG and WebP can be see-through, and JPEG can't.
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.88))
    if (!blob || (!square && blob.size >= file.size)) return file
    return new File([blob], file.name.replace(/\.\w+$/, '') + (blob.type === 'image/jpeg' ? '.jpg' : blob.type === 'image/webp' ? '.webp' : '.png'), { type: blob.type })
  } catch {
    return file
  }
}

for (const form of document.querySelectorAll('form.write')) {
  const body = form.elements.body
  const title = form.elements.title
  const status = form.querySelector('[data-status]')
  const say = (text) => (status.textContent = text)
  let leaving = false
  // Before the first click the cursor is at the top, and an image belongs below the text.
  let placed = false
  body.addEventListener('focus', () => (placed = true))

  // Drafts

  if (form.dataset.draft) {
    let timer
    let request
    const [kind, id] = form.dataset.draft.split('=')
    const text = () => JSON.stringify([title?.value ?? '', body.value])
    let saved = text()
    const save = async () => {
      if (leaving || text() === saved) return
      const now = text()
      request = new AbortController()
      try {
        const res = await fetch('/drafts', {
          method: 'POST', signal: request.signal, body: new URLSearchParams({ [kind]: id, title: title?.value ?? '', body: body.value }),
        })
        if (res.ok) {
          saved = now
          say(form.dataset.saved)
        }
      } catch { /* Offline or leaving. The next change tries again. */ }
    }
    form.addEventListener('input', () => {
      say('')
      clearTimeout(timer)
      timer = setTimeout(save, 2000)
    })
    form.addEventListener('submit', () => {
      // A draft saved after this would come back although the text is published.
      leaving = true
      clearTimeout(timer)
      request?.abort()
    })
    // Back from a page that was left by mistake.
    addEventListener('pageshow', () => (leaving = false))
  }

  // Images

  const insert = (text) => {
    const at = placed ? body.selectionEnd : body.value.length
    const before = body.value.slice(0, at)
    const gap = before && !before.endsWith('\n') ? '\n\n' : ''
    body.setRangeText(`${gap}${text}\n\n`, at, at, 'end')
    body.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const add = async (files) => {
    for (const file of files) {
      say(form.dataset.adding)
      try {
        const data = new FormData()
        data.set('image', await shrink(file, MAX_SIDE))
        const res = await fetch('/uploads', { method: 'POST', body: data })
        const answer = await res.json()
        if (answer.problem) say(answer.problem)
        else {
          insert(answer.markdown)
          say('')
        }
      } catch {
        say(form.dataset.failed)
      }
    }
  }
  if (form.dataset.images) {
    const images = (list) => [...(list ?? [])].filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type))
    const input = form.elements.image
    input.addEventListener('change', async () => {
      await add(images(input.files))
      input.value = ''
    })
    form.querySelector('button[value=image]').hidden = true
    body.addEventListener('paste', (e) => {
      const files = images(e.clipboardData.files)
      // Text copied from a word processor comes with a picture of itself.
      if (!files.length || e.clipboardData.getData('text/plain')) return
      e.preventDefault()
      add(files)
    })
    body.addEventListener('dragover', (e) => e.dataTransfer.types.includes('Files') && e.preventDefault())
    body.addEventListener('drop', (e) => {
      const files = images(e.dataTransfer.files)
      if (!files.length) return
      e.preventDefault()
      add(files)
    })
  }
}

for (const form of document.querySelectorAll('form[data-avatar]')) {
  const input = form.elements.image
  input.addEventListener('change', async () => {
    const [file] = input.files
    if (!file) return
    const small = new DataTransfer()
    small.items.add(await shrink(file, 256, true))
    input.files = small.files
  })
}
