// Accounts over HTTP: first-run setup, sign-in, your own sessions, and user management for owners.
import type { Hono } from 'hono'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import type { AuthState, Me, UserInfo } from '../../shared/types.ts'
import { accessOn } from './access.ts'
import { config, dataPath, ensureDir } from './config.ts'
import { settings } from './settings.ts'
import { scroll } from './scroll.ts'
import { AuthError, requireActor, requireYou, sigil } from './sigil.ts'

// Five wrong passwords for a name or from an address, then a wait that doubles each time.
const strikes = new Map<string, { n: number; until: number }>()
function throttled(key: string): number {
  const s = strikes.get(key)
  return s && s.until > Date.now() ? Math.ceil((s.until - Date.now()) / 1000) : 0
}
function strike(key: string) {
  const s = strikes.get(key) ?? { n: 0, until: 0 }
  s.n++
  if (s.n >= 5) s.until = Date.now() + Math.min(15 * 60, 15 * 2 ** (s.n - 5)) * 1000
  strikes.set(key, s)
}

// Making the first owner takes a code that only someone at this computer can read, so that whoever happens to
// reach a new hub first cannot claim it. Made at start, gone once used.
const SETUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
let setupCode: string | null = null
const codeHash = (s: string) => createHash('sha256').update(s.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest()

/** Call once at start. A hub with no accounts (outside dev mode) gets a new code, which is written to
 *  <data>/setup-code and printed; any other hub has no code and no file. */
export function armSetupCode(url: string, log: (line: string) => void = console.log): void {
  const file = dataPath('setup-code')
  rmSync(file, { force: true })
  setupCode = null
  if (config.dev || sigil.users.count() > 0) return
  const group = () => Array.from({ length: 4 }, () => SETUP_ALPHABET[randomInt(SETUP_ALPHABET.length)]).join('')
  setupCode = `${group()}-${group()}-${group()}`
  ensureDir()
  writeFileSync(file, `${setupCode}\n`, { mode: 0o600, flag: 'wx' })
  log(`  Open ${url} and enter the setup code ${setupCode} to create the owner account`)
  scroll.append({ type: 'auth.setup.ready', summary: 'Miracle is waiting for its first owner and made a one-time setup code.' })
}

export function me(user: UserInfo): Me {
  return { user, actor: { kind: 'you', id: user.username, name: user.name, role: user.role }, host: process.env.HOSTNAME ?? hostname(), version: config.version, dev: config.dev }
}

// Someone Cloudflare let through (the owner adds each email to the Access policy) whose email no account has yet.
// With the setting on they become a member; otherwise they sign in once with a password and the email is tied then.
function admitByAccess(c: any): UserInfo | null {
  const email: string | undefined = c.get('accessEmail')
  if (!email || sigil.users.count() === 0) return null
  let on = false
  try { on = settings.get<boolean>('sigil.accessNewMembers') } catch { /* not defined in a bare test hub */ }
  if (!on || sigil.users.byAccessEmail(email)) return null
  const base = email.split('@')[0].replace(/[^a-z0-9._-]/gi, '').slice(0, 24).padEnd(2, '0')
  let username = base, n = 1
  while (sigil.users.list().some((u) => u.username.toLowerCase() === username.toLowerCase())) username = `${base}${++n}`
  const user = sigil.users.create({ username, name: email.split('@')[0], role: 'member', password: randomBytes(24).toString('base64url'), accessEmail: email })
  scroll.append({ type: 'user.created', actor: { kind: 'external', id: email }, summary: `${email} came through Cloudflare Access and was made a member.` })
  return user
}

/** Tie the Access email to this account at sign-in, if it is free and the account has none. */
function linkAccess(c: any, user: UserInfo): UserInfo {
  const email: string | undefined = c.get('accessEmail')
  if (!email || user.accessEmail || sigil.users.byAccessEmail(email)) return user
  try {
    const linked = sigil.users.update(user.id, { accessEmail: email })
    scroll.append({ type: 'user.updated', actor: { kind: 'you', id: user.username, name: user.name, role: user.role }, summary: `${user.name} tied the Google sign-in ${email} to their account.` })
    return linked
  } catch { return user }
}

export function mountAuth(app: Hono): void {
  const body = async (c: any) => (await c.req.json().catch(() => ({}))) as Record<string, any>

  // Open to anyone who can reach the hub: it only says whether to show setup, sign-in or the app.
  app.get('/api/auth/state', (c) => {
    const user = sigil.user(c) ?? admitByAccess(c)
    const email = c.get('accessEmail')
    if (user) sigil.sessions.renew(c)
    const setup = !config.dev && sigil.users.count() === 0
    let look: 'rite' | 'plain' = 'plain'
    try { look = settings.get<string>('hub.look') === 'rite' ? 'rite' : 'plain' } catch { /* not defined in a bare test app */ }
    return c.json<AuthState>({ setup, ...(setup && setupCode ? { setupCode: true } : {}), look, me: user ? me(user) : null, ...(email ? { access: { email, linked: !!sigil.users.byAccessEmail(email) } } : {}) })
  })

  app.post('/api/auth/setup', async (c) => {
    if (sigil.users.count() > 0) throw new AuthError('Miracle already has an owner.', 409)
    const b = await body(c)
    // Looked at again after the body arrived: two requests must not both become the first owner.
    if (sigil.users.count() > 0) throw new AuthError('Miracle already has an owner.', 409)
    if (setupCode && !timingSafeEqual(codeHash(String(b.code ?? '')), codeHash(setupCode))) {
      throw new AuthError('That needs the setup code. Find it in Miracle’s log, or in the file “setup-code” in its data folder.', 403)
    }
    const user = sigil.users.create({ username: String(b.username ?? ''), name: String(b.name ?? b.username ?? ''), role: 'owner', password: String(b.password ?? ''), accessEmail: c.get('accessEmail') })
    if (setupCode) { setupCode = null; rmSync(dataPath('setup-code'), { force: true }) }
    sigil.sessions.open(c, user)
    scroll.append({ type: 'user.created', actor: { kind: 'you', id: user.username, name: user.name, role: 'owner' }, summary: `${user.name} became Miracle's first owner.` })
    return c.json(me(user))
  })

  app.post('/api/auth/login', async (c) => {
    const b = await body(c)
    const username = String(b.username ?? '').trim()
    const ip = c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? 'local'
    const wait = Math.max(throttled('u:' + username.toLowerCase()), throttled('ip:' + ip))
    if (wait) throw new AuthError(`Too many wrong tries. Wait ${wait} seconds.`, 429)
    const user = sigil.users.verify(username, String(b.password ?? ''))
    if (!user) {
      strike('u:' + username.toLowerCase()); strike('ip:' + ip)
      scroll.append({ type: 'auth.failed', actor: { kind: 'external', id: ip }, summary: `A sign-in as “${username.slice(0, 32)}” failed.` })
      throw new AuthError('That name and password do not match.', 401)
    }
    strikes.delete('u:' + username.toLowerCase()); strikes.delete('ip:' + ip)
    sigil.sessions.open(c, user)
    scroll.append({ type: 'auth.login', actor: { kind: 'you', id: user.username, name: user.name, role: user.role }, summary: `${user.name} signed in.` })
    return c.json(me(linkAccess(c, user)))
  })

  // Through Cloudflare the browser is still vouched for after Miracle's own session ends, so the page must also
  // end the Access session, or the next load signs the same person straight back in.
  app.post('/api/auth/logout', (c) => { sigil.sessions.close(c); return c.json({ ok: true, ...(c.get('accessEmail') && accessOn() ? { next: '/cdn-cgi/access/logout' } : {}) }) })

  app.use('/api/auth/password', requireActor)
  app.use('/api/auth/profile', requireActor)
  app.use('/api/auth/tokens', requireActor)
  app.use('/api/auth/tokens/*', requireActor)
  app.use('/api/auth/sessions', requireActor)
  app.use('/api/auth/sessions/*', requireActor)
  app.patch('/api/auth/profile', async (c) => {
    const actor = c.get('actor')
    if (actor.role === 'viewer') throw new AuthError('You may look, not touch.', 403)
    const user = sigil.user(c)
    if (!user || user.id === 'dev') throw new AuthError('Sign in first.', 401)
    const b = await body(c)
    const updated = sigil.users.update(user.id, {
      ...(b.name !== undefined ? { name: String(b.name) } : {}),
      ...(b.about !== undefined ? { about: b.about === null ? null : String(b.about) } : {}),
      ...(b.color !== undefined ? { color: b.color === null ? null : String(b.color) } : {}),
      ...(b.statusText !== undefined ? { statusText: b.statusText === null ? null : String(b.statusText) } : {}),
    })
    if (b.statusText !== undefined) {
      scroll.append({
        type: 'hearth.status',
        actor: { kind: 'you', id: updated.username, name: updated.name, role: updated.role },
        summary: updated.statusText ? `${updated.name}: “${updated.statusText}”` : `${updated.name} cleared their status.`,
        data: { username: updated.username, statusText: updated.statusText ?? null },
      })
    } else {
      scroll.append({
        type: 'user.updated',
        actor: { kind: 'you', id: updated.username, name: updated.name, role: updated.role },
        summary: `${updated.name} updated their profile.`,
        data: { audience: [updated.username, '*owner'] },
      })
    }
    return c.json(updated)
  })
  app.get('/api/auth/tokens', (c) => {
    const user = sigil.user(c)
    if (!user || user.id === 'dev') return c.json([])
    return c.json(sigil.listFor(user.username))
  })
  app.post('/api/auth/tokens', async (c) => {
    const actor = c.get('actor')
    if (actor.role === 'viewer') throw new AuthError('You may look, not touch.', 403)
    const user = sigil.user(c)
    if (!user || user.id === 'dev') throw new AuthError('Sign in first.', 401)
    const b = await body(c)
    const name = String(b.name ?? '').trim().slice(0, 64)
    if (!name) throw new AuthError('Give the device or shortcut a name.', 400)
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'capture'
    const id = `${user.username.toLowerCase()}-${slug}-${randomBytes(3).toString('hex')}`
    const secret = sigil.issue(id, name, user.username)
    scroll.append({
      type: 'sigil.token.issued',
      actor: { kind: 'you', id: user.username, name: user.name, role: user.role },
      summary: `${user.name} issued a capture key for ${name}.`,
      data: { id, name, owner: user.username, audience: [user.username, '*owner'] },
    })
    return c.json({ id, name, secret }, 201)
  })
  app.delete('/api/auth/tokens/:id', (c) => {
    const actor = c.get('actor')
    if (actor.role === 'viewer') throw new AuthError('You may look, not touch.', 403)
    const user = sigil.user(c)
    if (!user || user.id === 'dev') throw new AuthError('Sign in first.', 401)
    const removed = sigil.revokeFor(user.username, c.req.param('id'))
    if (!removed) throw new AuthError('No such capture key.', 404)
    return c.json({ ok: true })
  })
  app.post('/api/auth/password', async (c) => {
    const user = sigil.user(c)
    if (!user || user.id === 'dev') throw new AuthError('Sign in first.', 401)
    const b = await body(c)
    if (!sigil.users.checkPassword(user.id, String(b.current ?? ''))) throw new AuthError('Your current password is not that.', 403)
    const updated = sigil.users.update(user.id, { password: String(b.next ?? '') })
    sigil.sessions.open(c, updated) // every other session ended with the old password
    return c.json({ ok: true })
  })
  app.get('/api/auth/sessions', (c) => { const u = sigil.user(c); return c.json(u ? sigil.sessions.list(u.id, c) : []) })
  app.delete('/api/auth/sessions/:id', (c) => { const u = sigil.user(c); if (u) sigil.sessions.revoke(u.id, c.req.param('id')); return c.json({ ok: true }) })

  app.use('/api/users', requireActor, requireYou)
  app.use('/api/users/*', requireActor, requireYou)
  app.get('/api/users', (c) => c.json(sigil.users.list()))
  app.post('/api/users', async (c) => {
    const b = await body(c)
    const user = sigil.users.create({ username: String(b.username ?? ''), name: String(b.name ?? b.username ?? ''), role: b.role ?? 'member', password: String(b.password ?? ''), tailscaleLogin: b.tailscaleLogin, trustTailnet: !!b.trustTailnet, accessEmail: b.accessEmail, about: b.about, color: b.color })
    scroll.append({ type: 'user.created', actor: c.get('actor'), summary: `${user.name} was added as ${user.role === 'owner' ? 'an owner' : 'a ' + user.role}.` })
    return c.json(user)
  })
  app.patch('/api/users/:id', async (c) => {
    const b = await body(c)
    const user = sigil.users.update(c.req.param('id'), { name: b.name, role: b.role, disabled: b.disabled, password: b.password, tailscaleLogin: b.tailscaleLogin, trustTailnet: b.trustTailnet, accessEmail: b.accessEmail, about: b.about, color: b.color, statusText: b.statusText })
    const what = b.password !== undefined ? 'was given a new password' : b.disabled === true ? 'was disabled' : b.disabled === false ? 'was enabled' : b.role ? `is now ${b.role === 'owner' ? 'an owner' : 'a ' + b.role}` : 'was updated'
    scroll.append({ type: 'user.updated', actor: c.get('actor'), summary: `${user.name} ${what}.` })
    return c.json(user)
  })
  app.delete('/api/users/:id', (c) => {
    const user = sigil.users.get(c.req.param('id'))
    sigil.users.remove(c.req.param('id'))
    if (user) scroll.append({ type: 'user.removed', actor: c.get('actor'), summary: `${user.name} was removed.` })
    return c.json({ ok: true })
  })
}
