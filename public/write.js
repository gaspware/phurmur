// Makes writing easier where JavaScript is on. Everything here also has a button that works without it.

const MAX_SIDE = 2400
const texts = JSON.parse(document.getElementById('write-texts')?.textContent ?? '{}')
const t = (text, values = {}) => (texts[text] ?? text).replace(/\{(\w+)\}/g, (all, key) => String(values[key] ?? all))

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

  const room = () => {
    const left = body.maxLength - body.value.length
    say(left < 0 ? t('{n} characters too many', { n: -left }) : left < 1000 ? t('{n} characters left', { n: left }) : '')
  }
  form.addEventListener('input', room)

  // Drafts

  if (form.dataset.draft) {
    let timer
    let request
    const [kind, id] = form.dataset.draft.split('=')
    const text = () => JSON.stringify([title?.value ?? '', form.elements.tags?.value ?? '', body.value])
    let saved = text()
    const save = async () => {
      if (leaving || text() === saved) return
      const now = text()
      request = new AbortController()
      try {
        const res = await fetch('/drafts', {
          method: 'POST', signal: request.signal, body: new URLSearchParams({ [kind]: id, title: title?.value ?? '', tags: form.elements.tags?.value ?? '', body: body.value }),
        })
        if (res.ok) {
          saved = now
          say(t('Draft saved'))
        }
      } catch { /* Offline or leaving. The next change tries again. */ }
    }
    // Saved all the time, so the button for it isn't needed.
    form.querySelector('button[value=draft]').hidden = true
    form.addEventListener('input', () => {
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

  const insert = (text, atEnd = false) => {
    if (form.visual) return form.visual.insert(text, atEnd)
    const at = placed && !atEnd ? body.selectionEnd : body.value.length
    const before = body.value.slice(0, at)
    const gap = before && !before.endsWith('\n') ? '\n\n' : ''
    body.setRangeText(`${gap}${text}\n\n`, at, at, 'end')
    body.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const add = async (files) => {
    for (const file of files) {
      say(t('Adding the file…'))
      try {
        const data = new FormData()
        data.set('file', /^image\//.test(file.type) ? await shrink(file, MAX_SIDE) : file)
        const res = await fetch('/uploads', { method: 'POST', body: data })
        const answer = await res.json()
        if (answer.problem) say(answer.problem)
        else {
          insert(answer.markdown)
          say('')
        }
      } catch {
        say(t('That didn’t work. Try again.'))
      }
    }
  }
  // For the visual editor, in src/editor/editor.ts.
  form.addFiles = add

  // Quoting without leaving the page. Words chosen in the post are quoted alone.
  const quoting = (root) => {
    for (const link of root.querySelectorAll('a[data-quote]')) {
      // A click takes the choice away, so it is remembered from before.
      let chosen = ''
      link.addEventListener('mousedown', () => {
        const words = getSelection()
        const text = link.closest('.post, .designed').querySelector('.body')
        chosen = text.contains(words.anchorNode) && text.contains(words.focusNode) ? words.toString().trim() : ''
      })
      link.addEventListener('click', async (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return
        e.preventDefault()
        try {
          const res = await fetch(`/posts/${link.dataset.quote}/quote`)
          let { markdown } = await res.json()
          if (chosen) markdown = [markdown.split('\n')[0], ...`\n${chosen}`.split('\n').map((x) => `> ${x.replace(/[\\`*_[\]~<&#]/g, '\\$&')}`.trimEnd())].join('\n')
          insert(markdown.trim(), true)
          if (!form.visual) body.focus()
          form.scrollIntoView({ block: 'center' })
        } catch {
          location.href = link.href
        }
      })
    }
  }
  if (form.id === 'reply') {
    quoting(document)
    document.addEventListener('phurmur:added', (e) => quoting(e.target))
  }

  const { images, files } = form.dataset
  for (const name of ['image', 'file']) {
    const input = form.elements[name]
    if (!input) continue
    input.multiple = true
    input.addEventListener('change', async () => {
      await add([...input.files])
      input.value = ''
    })
    form.querySelector(`button[value=${name}]`).hidden = true
    input.closest('.uploads').classList.add('by-script')
  }
  if (images || files) {
    const wanted = (list) => [...(list ?? [])].filter((f) => (/^image\/(png|jpeg|webp|gif)$/.test(f.type) ? images : files))
    body.addEventListener('paste', (e) => {
      const list = wanted(e.clipboardData.files)
      // Text copied from a word processor comes with a picture of itself.
      if (!list.length || e.clipboardData.getData('text/plain')) return
      e.preventDefault()
      add(list)
    })
    body.addEventListener('dragover', (e) => e.dataTransfer.types.includes('Files') && e.preventDefault())
    body.addEventListener('drop', (e) => {
      const list = wanted(e.dataTransfer.files)
      if (!list.length) return
      e.preventDefault()
      add(list)
    })
  }

  // Tags and members that exist, to choose from. The fields themselves work without them.

  for (const box of form.querySelectorAll('[data-choices]')) {
    const field = form.elements[box.dataset.choices]
    const people = box.dataset.choices === 'to'
    const parts = () => field.value.split(',').map((x) => x.trim())
    let timer
    const show = async () => {
      // The one being written is after the last comma.
      const word = parts().at(-1)
      try {
        const res = people && !word ? null : await fetch(`/${people ? 'members' : 'tags'}/suggest?q=${encodeURIComponent(word)}`)
        const names = res?.ok ? (await res.json()).map((x) => x.name ?? x) : []
        if (word !== parts().at(-1)) return
        const had = parts().slice(0, -1).map((x) => x.toLowerCase())
        box.replaceChildren(...names.filter((x) => !had.includes(x.toLowerCase()) && x !== word).map((name) => {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = name
          button.addEventListener('click', () => {
            field.value = `${[...parts().slice(0, -1).filter(Boolean), name].join(', ')}, `
            field.dispatchEvent(new Event('input', { bubbles: true }))
            field.focus()
          })
          return button
        }))
      } catch { /* They can still be written out. */ }
    }
    field.addEventListener('focus', show)
    field.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(show, 150)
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
