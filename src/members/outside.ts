import * as oidc from 'openid-client'
import type { Forum } from '../core/forum.ts'

/** What an outside account service said about someone. */
export type Identity = { issuer: string; subject: string; email: string; emailVerified: boolean; name: string }
/** Kept in a cookie while the person is away signing in. */
export type Attempt = { state: string; nonce: string; verifier: string; next: string; link: boolean }

export const outsideReady = (forum: Forum) => !!(forum.settings.all.oidcIssuer && forum.settings.all.oidcClientId)
/** Whether people can sign in here with a password or a passkey. Always in safe mode, so an admin isn't locked out. */
export const passwordsOn = (forum: Forum) => !(forum.settings.all.oidcOnly && outsideReady(forum)) || forum.config.safeMode
export const callbackUrl = (forum: Forum) => `${forum.config.origin}/auth/callback`

/**
 * The service's own spelling of its address, which sign-in compares letter by letter. People paste it
 * with or without the last slash, or only the domain. Null when no service answers there.
 */
export async function findIssuer(address: string): Promise<string | null> {
  const plain = address.replace(/\/+$/, '')
  try {
    const res = await fetch(`${plain}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } })
    const { issuer } = (await res.json()) as { issuer?: unknown }
    // Another address than the one typed in must be the admin's choice.
    return res.ok && typeof issuer === 'string' && URL.canParse(issuer) && new URL(issuer).origin === new URL(plain).origin ? issuer : null
  } catch {
    return null
  }
}

const known = new WeakMap<object, Promise<oidc.Configuration>>()

function configuration(forum: Forum): Promise<oidc.Configuration> {
  // The settings object is replaced on every save, so this follows changes.
  const s = forum.settings.all
  let found = known.get(s)
  if (!found) {
    const issuer = new URL(s.oidcIssuer)
    const local = issuer.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname)
    found = oidc.discovery(issuer, s.oidcClientId, s.oidcClientSecret || undefined,
      s.oidcClientSecret ? undefined : oidc.None(), { execute: local ? [oidc.allowInsecureRequests] : [], timeout: 15 })
    known.set(s, found)
    // Try again next time if the service was down.
    found.catch(() => known.delete(s))
  }
  return found
}

export async function begin(forum: Forum, next: string, link: boolean): Promise<{ url: string; attempt: Attempt }> {
  const config = await configuration(forum)
  const attempt = {
    state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier(), next, link,
  }
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: callbackUrl(forum),
    scope: 'openid email profile',
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
    code_challenge_method: 'S256',
  })
  return { url: url.href, attempt }
}

export async function finish(forum: Forum, query: string, attempt: Attempt): Promise<Identity> {
  const config = await configuration(forum)
  const tokens = await oidc.authorizationCodeGrant(config, new URL(callbackUrl(forum) + query), {
    expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier, idTokenExpected: true,
  })
  const claims = tokens.claims()!
  // Some services keep the email out of the token and only give it when asked.
  const info = claims.email ? claims : { ...claims, ...(await oidc.fetchUserInfo(config, tokens.access_token, claims.sub)) }
  return {
    issuer: claims.iss,
    subject: claims.sub,
    email: typeof info.email === 'string' ? info.email : '',
    emailVerified: info.email_verified === true,
    name: String(info.preferred_username ?? info.name ?? ''),
  }
}
