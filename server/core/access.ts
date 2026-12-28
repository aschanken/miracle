// Cloudflare Access: when Miracle is reached through a Cloudflare Tunnel behind an Access application, Cloudflare signs
// in the person (Google, for the owner's hub) and sends a signed token with every request. Here that token is checked
// against the team's public keys and the application's audience tag; the email inside it is what ties the Google
// sign-in to a Miracle account (users.access_email). A token that does not check out is ignored, never trusted.
import { createPublicKey, createVerify, type KeyObject } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { settings } from './settings.ts'

declare module 'hono' {
  interface ContextVariableMap { accessEmail?: string }
}

const read = (key: string, fallback = '') => { try { return String(settings.get(key) ?? '').trim() } catch { return fallback } }

/** "myteam", "myteam.cloudflareaccess.com" or "https://myteam.cloudflareaccess.com" all mean the same team. */
export function teamDomain(raw = read('sigil.accessTeam')): string {
  const t = raw.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase()
  if (!t) return ''
  return t.includes('.') ? t : `${t}.cloudflareaccess.com`
}
export const accessOn = () => !!teamDomain() && !!read('sigil.accessAud')

// The team's signing keys, fetched once and again when a token names a key we have not seen (Cloudflare rotates them).
type Keys = { team: string; at: number; keys: Map<string, KeyObject> }
let cache: Keys | null = null
let inflight: Promise<Keys | null> | null = null
let fetcher: (url: string) => Promise<{ keys?: any[] }> = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!r.ok) throw new Error(`${url} answered ${r.status}`)
  return (await r.json()) as { keys?: any[] }
}
/** Tests swap the network for a stub. */
export function setKeyFetcher(fn: typeof fetcher): void { fetcher = fn; cache = null; inflight = null }

async function loadKeys(team: string, force = false): Promise<Keys | null> {
  // A forced refresh at most once a minute, so a stream of bad tokens cannot make us hammer Cloudflare.
  if (cache && cache.team === team && (!force || Date.now() - cache.at < 60_000) && Date.now() - cache.at < 6 * 3600_000) return cache
  inflight ??= (async () => {
    try {
      const body = await fetcher(`https://${team}/cdn-cgi/access/certs`)
      const keys = new Map<string, KeyObject>()
      for (const k of body.keys ?? []) { try { if (k.kid) keys.set(k.kid, createPublicKey({ key: k, format: 'jwk' })) } catch { /* a key we cannot read */ } }
      cache = { team, at: Date.now(), keys }
      return cache
    } catch (e) {
      console.error('[access] could not fetch Cloudflare Access keys:', (e as Error).message)
      return cache && cache.team === team ? cache : null
    } finally { inflight = null }
  })()
  return inflight
}

const b64 = (s: string) => Buffer.from(s, 'base64url')

/** The verified email in a Cloudflare Access token, or null. Checks signature (RS256), issuer, audience and time. */
export async function verifyAccessToken(token: string, team = teamDomain(), aud = read('sigil.accessAud')): Promise<string | null> {
  if (!team || !aud || !token) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  let header: any, payload: any
  try { header = JSON.parse(b64(parts[0]).toString()); payload = JSON.parse(b64(parts[1]).toString()) } catch { return null }
  if (header.alg !== 'RS256' || !header.kid) return null
  let keys = await loadKeys(team)
  if (keys && !keys.keys.has(header.kid)) keys = await loadKeys(team, true)
  const key = keys?.keys.get(header.kid)
  if (!key) return null
  const ok = createVerify('RSA-SHA256').update(`${parts[0]}.${parts[1]}`).verify(key, b64(parts[2]))
  if (!ok) return null
  const nowS = Date.now() / 1000
  if (payload.iss !== `https://${team}`) return null
  const auds: string[] = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!auds.includes(aud)) return null
  if (typeof payload.exp !== 'number' || payload.exp < nowS - 30) return null
  if (typeof payload.nbf === 'number' && payload.nbf > nowS + 30) return null
  // A service token has no email: it is a machine, and machines use Miracle's own agent tokens.
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  return email && email.includes('@') ? email : null
}

/** Runs on every request: if Cloudflare vouched for someone, note their email for the Sigil. */
export const accessGate: MiddlewareHandler = async (c, next) => {
  if (accessOn()) {
    const token = c.req.header('cf-access-jwt-assertion') ?? getCookie(c, 'CF_Authorization')
    if (token) {
      const email = await verifyAccessToken(token)
      if (email) c.set('accessEmail', email)
    }
  }
  await next()
}
