// The button under Account that turns notifications on for this browser.
const box = document.querySelector('[data-push]')
const [on, off] = ['on', 'off'].map((x) => box.querySelector(`[data-do=${x}]`))
const problem = box.querySelector('[role=alert]')
const say = (name) => {
  problem.textContent = name ? box.dataset[name] : ''
  problem.hidden = !name
}
const show = (active) => {
  on.hidden = active
  off.hidden = !active
}
const send = (path, fields) => fetch(path, { method: 'POST', body: new URLSearchParams(fields) })
const text = (data) => btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

async function start() {
  // On an iPhone this is missing until the forum is on the home screen.
  if (!('serviceWorker' in navigator) || !('PushManager' in self)) return say(/iPhone|iPad/.test(navigator.userAgent) ? 'homeScreen' : 'unsupported')
  const worker = await navigator.serviceWorker.register('/sw.js')
  const current = await worker.pushManager.getSubscription()
  // Signing out forgets the browser, also when it still thinks that it is on.
  const known = current && (await (await send('/account/push/known', { endpoint: current.endpoint })).json()).known
  show(!!known)

  on.addEventListener('click', async () => {
    say()
    on.disabled = true
    try {
      if ((await Notification.requestPermission()) !== 'granted') return say('denied')
      await navigator.serviceWorker.ready
      let device = await worker.pushManager.getSubscription()
      // One made for other keys, such as before the forum was restored, gets nothing.
      if (device && text(device.options.applicationServerKey) !== box.dataset.key) {
        await device.unsubscribe()
        device = null
      }
      device ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: box.dataset.key })
      const res = await send('/account/push', { endpoint: device.endpoint, publicKey: text(device.getKey('p256dh')), secret: text(device.getKey('auth')) })
      if (!res.ok) throw new Error()
      show(true)
    } catch {
      say('failed')
    } finally {
      on.disabled = false
    }
  })
  off.addEventListener('click', async () => {
    say()
    const device = await worker.pushManager.getSubscription()
    if (device) {
      await send('/account/push/off', { endpoint: device.endpoint })
      await device.unsubscribe()
    }
    show(false)
  })
}
start().catch(() => say('failed'))
