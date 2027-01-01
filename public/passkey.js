// Passkeys. The forms stay hidden without this or where the browser can't do it. The server part is src/members/security.tsx.
const encode = (data) => btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const decode = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (x) => x.charCodeAt(0))
const keys = (ids) => ids.map((id) => ({ type: 'public-key', id: decode(id) }))
const post = async (path, fields) => (await fetch(path, { method: 'POST', body: new URLSearchParams(fields) })).json()

async function ask(fields) {
  const question = await post('/passkeys/ask', fields)
  if (question.create) {
    const { challenge, rp, user, algorithms, exclude } = question.create
    const { response } = await navigator.credentials.create({ publicKey: {
      challenge: decode(challenge), rp, user: { ...user, id: decode(user.id) }, pubKeyCredParams: algorithms.map((alg) => ({ type: 'public-key', alg })),
      excludeCredentials: keys(exclude), authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' }, attestation: 'none',
    } })
    return post('/passkeys/answer', {
      name: fields.name, client: encode(response.clientDataJSON), authenticator: encode(response.getAuthenticatorData()), publicKey: encode(response.getPublicKey()),
    })
  }
  if (!question.get) return question
  const { challenge, rpId, allow, userVerification } = question.get
  const { rawId, response } = await navigator.credentials.get({ publicKey: { challenge: decode(challenge), rpId, allowCredentials: keys(allow), userVerification } })
  return post('/passkeys/answer', {
    id: encode(rawId), client: encode(response.clientDataJSON), authenticator: encode(response.authenticatorData), signature: encode(response.signature),
  })
}

if (window.PublicKeyCredential) {
  for (const note of document.querySelectorAll('[data-no-passkeys]')) note.hidden = true
  for (const form of document.querySelectorAll('form[data-passkey]')) {
    form.hidden = false
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const problem = form.querySelector('.problem')
      const button = form.querySelector('button')
      problem.hidden = true
      button.disabled = true
      let answer
      try {
        answer = await ask({ what: form.dataset.passkey, ...Object.fromEntries(new FormData(form)) })
      } catch {
        answer = { problem: form.dataset.failed }
      }
      if (answer.next) return location.assign(answer.next)
      problem.textContent = answer.problem ?? form.dataset.failed
      problem.hidden = false
      button.disabled = false
    })
  }
}
