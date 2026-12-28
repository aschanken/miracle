// Sigil: who is asking. People have accounts and sessions; agents carry one token each.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Actor, Role, SessionInfo, UserInfo } from '../../shared/types.ts'
import { config } from './config.ts'
import { db, migrate, now, uid } from './db.ts'
import { settings } from './settings.ts'

migrate(
  'sigil.001',
  `CREATE TABLE agent_tokens (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL, last_used TEXT, revoked INTEGER NOT NULL DEFAULT 0);`,
)
migrate(
  'sigil.002',
  `CREATE TABLE users (
     id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
     role TEXT NOT NULL, pass TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
     tailscale_login TEXT COLLATE NOCASE, trust_tailnet INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL, last_seen TEXT);
   CREATE TABLE sessions (
     hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL, last_seen TEXT NOT NULL, expires_at TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '');
   CREATE INDEX sessions_user ON sessions(user);
   ALTER TABLE agent_tokens ADD COLUMN owner TEXT;`,
)

// A Google account (or any Cloudflare Access login) tied to a Miracle account, matched by the email Access vouches for.
migrate('sigil.003', `ALTER TABLE users ADD COLUMN access_email TEXT COLLATE NOCASE; CREATE UNIQUE INDEX users_access_email ON users(access_email);`)
migrate('sigil.004', `
  ALTER TABLE users ADD COLUMN about TEXT;
  ALTER TABLE users ADD COLUMN color TEXT;
  ALTER TABLE users ADD COLUMN status_text TEXT;
  ALTER TABLE users ADD COLUMN status_at TEXT;
`)

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const COOKIE = 'miracle_session'
// Read lazily: the definitions are registered after this file loads.
const sessionDays = () => { try { return settings.get<number>('sigil.sessionDays') } catch { return 90 } }
const minPassword = () => { try { return settings.get<number>('sigil.minPassword') } catch { return 10 } }
const ROLES: Role[] = ['owner', 'member', 'viewer']

// scrypt with a per-password salt; the parameters travel with the hash so they can be raised later.
function hashPassword(pw: string): string {
  const salt = randomBytes(16)
  return `scrypt$16384$8$1$${salt.toString('base64')}$${scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64')}`
}
function checkPassword(pw: string, stored: string): boolean {
  const [alg, N, r, p, salt, hash] = stored.split('$')
  if (alg !== 'scrypt') return false
  const want = Buffer.from(hash, 'base64')
  const got = scryptSync(pw, Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p })
  return timingSafeEqual(want, got)
}

export class AuthError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

const USER_COLORS = new Set(['gilt', 'ember', 'rose', 'sage', 'sky', 'plum', 'crimson', 'cobalt', 'amber'])
const toUser = (r: any): UserInfo => ({
  id: r.id, username: r.username, name: r.name, role: r.role, disabled: !!r.disabled,
  ...(r.about ? { about: String(r.about) } : {}),
  ...(r.color ? { color: String(r.color) } : {}),
  ...(r.status_text ? { statusText: String(r.status_text) } : {}),
  ...(r.status_at ? { statusAt: String(r.status_at) } : {}),
  tailscaleLogin: r.tailscale_login ?? undefined, accessEmail: r.access_email ?? undefined, trustTailnet: !!r.trust_tailnet, createdAt: r.created_at, lastSeen: r.last_seen ?? undefined,
})
const actorOf = (u: UserInfo): Actor => ({ kind: 'you', id: u.username, name: u.name, role: u.role })
const DEV_USER: UserInfo = { id: 'dev', username: config.owner, name: config.owner, role: 'owner', disabled: false, trustTailnet: false, createdAt: now() }

const cleanEmail = (e?: string | null) => e?.trim().toLowerCase() || null
function claimEmail(email: string | null, id?: string) {
  if (!email) return
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError('That does not look like an email address.')
  const other: any = db.prepare('SELECT id FROM users WHERE access_email = ?').get(email)
  if (other && other.id !== id) throw new AuthError('Another account already signs in with that email.', 409)
}

function validate(input: { username?: string; name?: string; role?: string; password?: string }) {
  if (input.username !== undefined && !/^[a-z0-9][a-z0-9._-]{1,31}$/i.test(input.username)) throw new AuthError('A username is 2 to 32 letters, digits, dots, dashes or underscores.')
  if (input.name !== undefined && !input.name.trim()) throw new AuthError('A name is required.')
  if (input.role !== undefined && !ROLES.includes(input.role as Role)) throw new AuthError('A role is owner, member or viewer.')
  const min = minPassword()
  if (input.password !== undefined && input.password.length < min) throw new AuthError(`A password needs at least ${min} characters.`)
}
const owners = () => (db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND disabled = 0").get() as any).n as number

const users = {
  count: () => (db.prepare('SELECT COUNT(*) n FROM users').get() as any).n as number,
  list: (): UserInfo[] => db.prepare('SELECT * FROM users ORDER BY created_at').all().map(toUser),
  get(id: string): UserInfo | undefined { const r = db.prepare('SELECT * FROM users WHERE id = ?').get(id); return r ? toUser(r) : undefined },
  byUsername(username: string): UserInfo | undefined {
    const r = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
    return r ? toUser(r) : undefined
  },
  create(input: { username: string; name: string; role: Role; password: string; tailscaleLogin?: string; trustTailnet?: boolean; accessEmail?: string | null; about?: string | null; color?: string | null }): UserInfo {
    validate(input)
    const email = cleanEmail(input.accessEmail)
    claimEmail(email)
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(input.username)) throw new AuthError('That username is taken.', 409)
    const id = uid('usr')
    const color = input.color && USER_COLORS.has(input.color) ? input.color : null
    const about = input.about ? input.about.trim().slice(0, 200) : null
    db.prepare('INSERT INTO users (id,username,name,role,pass,tailscale_login,trust_tailnet,created_at,about,color) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.username, input.name.trim(), input.role, hashPassword(input.password), input.tailscaleLogin?.trim() || null, input.trustTailnet ? 1 : 0, now(), about, color)
    if (email) db.prepare('UPDATE users SET access_email = ? WHERE id = ?').run(email, id)
    return users.get(id)!
  },
  update(id: string, patch: { name?: string; role?: Role; disabled?: boolean; password?: string; tailscaleLogin?: string | null; trustTailnet?: boolean; accessEmail?: string | null; about?: string | null; color?: string | null; statusText?: string | null }): UserInfo {
    const u = users.get(id)
    if (!u) throw new AuthError('No such user.', 404)
    validate(patch)
    // The hub must never be left with nobody who can manage it.
    const losesOwner = u.role === 'owner' && !u.disabled && ((patch.role && patch.role !== 'owner') || patch.disabled === true)
    if (losesOwner && owners() <= 1) throw new AuthError('This is the last owner. Make someone else an owner first.', 409)
    if (patch.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(patch.name.trim(), id)
    if (patch.about !== undefined) db.prepare('UPDATE users SET about = ? WHERE id = ?').run(patch.about?.trim().slice(0, 200) || null, id)
    if (patch.color !== undefined) {
      const c = patch.color?.trim().toLowerCase() || null
      if (c && !USER_COLORS.has(c)) throw new AuthError('Choose one of the six accent colours.')
      db.prepare('UPDATE users SET color = ? WHERE id = ?').run(c, id)
    }
    if (patch.statusText !== undefined) {
      const st = patch.statusText?.trim().slice(0, 140) || null
      db.prepare('UPDATE users SET status_text = ?, status_at = ? WHERE id = ?').run(st, st ? now() : null, id)
    }
    if (patch.role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(patch.role, id)
    if (patch.tailscaleLogin !== undefined) db.prepare('UPDATE users SET tailscale_login = ? WHERE id = ?').run(patch.tailscaleLogin?.trim() || null, id)
    if (patch.accessEmail !== undefined) { const e = cleanEmail(patch.accessEmail); claimEmail(e, id); db.prepare('UPDATE users SET access_email = ? WHERE id = ?').run(e, id) }
    if (patch.trustTailnet !== undefined) db.prepare('UPDATE users SET trust_tailnet = ? WHERE id = ?').run(patch.trustTailnet ? 1 : 0, id)
    if (patch.disabled !== undefined) db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(patch.disabled ? 1 : 0, id)
    if (patch.password !== undefined) db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(patch.password), id)
    // A changed password, a disabled account or a changed role ends every session that user has.
    if (patch.password !== undefined || patch.disabled === true || patch.role !== undefined) db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
    return users.get(id)!
  },
  remove(id: string): void {
    const u = users.get(id)
    if (!u) throw new AuthError('No such user.', 404)
    if (u.role === 'owner' && !u.disabled && owners() <= 1) throw new AuthError('This is the last owner. Make someone else an owner first.', 409)
    db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
    db.prepare('DELETE FROM users WHERE id = ?').run(id)
  },
  verify(username: string, password: string): UserInfo | null {
    const r: any = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
    // Hash even when the user is unknown, so a miss takes as long as a wrong password.
    const ok = checkPassword(password, r?.pass ?? 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
    return r && ok && !r.disabled ? toUser(r) : null
  },
  byAccessEmail(email: string): UserInfo | undefined {
    const r = db.prepare('SELECT * FROM users WHERE access_email = ? AND disabled = 0').get(email)
    return r ? toUser(r) : undefined
  },
  checkPassword(id: string, password: string): boolean {
    const r: any = db.prepare('SELECT pass FROM users WHERE id = ?').get(id)
    return !!r && checkPassword(password, r.pass)
  },
}

function giveCookie(c: Context, secret: string, expires: Date): void {
  const https = c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:'
  setCookie(c, COOKIE, secret, { httpOnly: true, sameSite: 'Lax', secure: https, path: '/', expires })
}

const sessions = {
  open(c: Context, user: UserInfo): void {
    const secret = randomBytes(32).toString('base64url')
    const expires = new Date(Date.now() + sessionDays() * 864e5)
    db.prepare('INSERT INTO sessions (hash,id,user,created_at,last_seen,expires_at,agent) VALUES (?,?,?,?,?,?,?)')
      .run(sha(secret), uid('ses'), user.id, now(), now(), expires.toISOString(), (c.req.header('user-agent') ?? '').slice(0, 200))
    giveCookie(c, secret, expires)
  },
  /** Using Miracle keeps you signed in: push the end of this session out again, about once a day.
   *  Call it after the request is answered, so a session that request ended stays ended. */
  renew(c: Context): void {
    const secret = getCookie(c, COOKIE)
    if (!secret) return
    const length = sessionDays() * 864e5
    const step = Math.min(864e5, length / 4)
    const expires = new Date(Date.now() + length)
    const r = db.prepare('UPDATE sessions SET expires_at = ? WHERE hash = ? AND expires_at > ? AND expires_at < ?')
      .run(expires.toISOString(), sha(secret), now(), new Date(expires.getTime() - step).toISOString())
    if (Number(r.changes) > 0) giveCookie(c, secret, expires)
  },
  close(c: Context): void {
    const secret = getCookie(c, COOKIE)
    if (secret) db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha(secret))
    deleteCookie(c, COOKIE, { path: '/' })
  },
  list(userId: string, c?: Context): SessionInfo[] {
    const mine = c && getCookie(c, COOKIE) ? sha(getCookie(c, COOKIE)!) : ''
    return db.prepare('SELECT * FROM sessions WHERE user = ? AND expires_at > ? ORDER BY last_seen DESC').all(userId, now())
      .map((r: any) => ({ id: r.id, createdAt: r.created_at, lastSeen: r.last_seen, agent: r.agent, current: r.hash === mine }))
  },
  revoke(userId: string, id: string): void { db.prepare('DELETE FROM sessions WHERE user = ? AND id = ?').run(userId, id) },
  user(c: Context): UserInfo | null {
    const secret = getCookie(c, COOKIE)
    if (!secret) return null
    const r: any = db.prepare('SELECT s.hash, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user WHERE s.hash = ? AND s.expires_at > ?').get(sha(secret), now())
    if (!r || r.disabled) return null
    // Touch at most once a minute: this runs on every request.
    if (Date.now() - new Date(r.last_seen).getTime() > 60000) {
      db.prepare('UPDATE sessions SET last_seen = ? WHERE hash = ?').run(now(), r.hash)
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), r.id)
    }
    return toUser(r)
  },
}

export const sigil = {
  users,
  sessions,
  /** The username of the first owner account; before there is one, MIRACLE_OWNER. */
  primaryOwner: (): string => users.list().find((u) => u.role === 'owner' && !u.disabled)?.username ?? config.owner,
  /** Returns the secret once. Only its hash is kept. */
  issue(id: string, name: string, owner?: string): string {
    const secret = `mir_${randomBytes(24).toString('base64url')}`
    db.prepare('INSERT OR REPLACE INTO agent_tokens (id,name,hash,created_at,revoked,owner) VALUES (?,?,?,?,0,?)').run(id, name, sha(secret), now(), owner ?? null)
    return secret
  },
  /** Is this secret a token that still works? */
  knows: (secret: string) => !!db.prepare('SELECT 1 FROM agent_tokens WHERE hash = ? AND revoked = 0').get(sha(secret)),
  revoke(id: string) { db.prepare('UPDATE agent_tokens SET revoked = 1 WHERE id = ?').run(id) },
  tokenOwner(id: string): string | undefined {
    const r: any = db.prepare('SELECT owner FROM agent_tokens WHERE id = ? AND revoked = 0').get(id)
    return typeof r?.owner === 'string' && r.owner.trim() ? r.owner.trim() : undefined
  },
  listFor(ownerUsername: string): { id: string; name: string; createdAt: string; lastUsed?: string; revoked: boolean }[] {
    return db.prepare('SELECT * FROM agent_tokens WHERE lower(owner) = lower(?) AND revoked = 0 ORDER BY created_at DESC').all(ownerUsername).map((r: any) => ({
      id: r.id, name: r.name, createdAt: r.created_at, lastUsed: r.last_used ?? undefined, revoked: !!r.revoked,
    }))
  },
  revokeFor(ownerUsername: string, id: string): boolean {
    const res = db.prepare('UPDATE agent_tokens SET revoked = 1 WHERE id = ? AND lower(owner) = lower(?)').run(id, ownerUsername)
    return Number(res.changes) > 0
  },
  list(): { id: string; name: string; createdAt: string; lastUsed?: string; revoked: boolean; owner?: string }[] {
    return db.prepare('SELECT * FROM agent_tokens ORDER BY created_at').all().map((r: any) => ({
      id: r.id, name: r.name, createdAt: r.created_at, lastUsed: r.last_used ?? undefined, revoked: !!r.revoked, owner: r.owner ?? undefined,
    }))
  },
  /** The person behind this request, if any. */
  user(c: Context): UserInfo | null {
    const bySession = sessions.user(c)
    if (bySession) return bySession
    // Serve adds this header and strips a client's copy, but a program on this machine could send its own.
    // So it signs in only a user who has linked that login and chosen to trust it.
    const login = c.req.header('tailscale-user-login')
    if (login) {
      const r = db.prepare('SELECT * FROM users WHERE tailscale_login = ? AND trust_tailnet = 1 AND disabled = 0').get(login)
      if (r) return toUser(r)
    }
    // Cloudflare Access signed this request (verified in access.ts); its email names the account.
    const email = c.get('accessEmail')
    if (email) {
      const u = users.byAccessEmail(email)
      if (u) return u
    }
    return config.dev ? DEV_USER : null
  },
  identify(c: Context): Actor | null {
    const auth = c.req.header('authorization')
    if (auth?.startsWith('Bearer ')) {
      const r: any = db.prepare('SELECT id,name FROM agent_tokens WHERE hash = ? AND revoked = 0').get(sha(auth.slice(7)))
      if (!r) return null
      db.prepare('UPDATE agent_tokens SET last_used = ? WHERE id = ?').run(now(), r.id)
      return { kind: 'agent', id: r.id, name: r.name }
    }
    const u = sigil.user(c)
    return u ? actorOf(u) : null
  },
}

/** Only an owner may approve what cannot be undone, or manage the hub. */
export const isOwner = (a?: Actor | null) => a?.kind === 'you' && (a.role ?? 'owner') === 'owner'

declare module 'hono' {
  interface ContextVariableMap { actor: Actor }
}

// ── Artifact passes ────────────────────────────────────────────────────────
// An artifact is a page an agent wrote, sometimes from text found on the web. It is served sandboxed, so the
// browser gives it an origin of its own and never sends it your sign-in. What it may still do is carried by a pass:
// a random token minted when the page is served to a signed-in person, good only for that one artifact's bridge
// routes (store, submit, ask, live) and its own files, where the granted capabilities are checked as before.
const passes = new Map<string, { artifact: string; actor: Actor; exp: number }>()
const PASS_HOURS = 12
export const artifactPass = {
  mint(artifact: string, actor: Actor): string {
    const nowMs = Date.now()
    for (const [t, p] of passes) {
      if (p.exp < nowMs) passes.delete(t)
      else if (p.artifact === artifact && p.actor.id === actor.id && p.actor.kind === actor.kind && p.exp - nowMs > 3600_000) return t
    }
    if (passes.size > 5000) passes.clear()
    const t = randomBytes(24).toString('base64url')
    passes.set(t, { artifact, actor, exp: nowMs + PASS_HOURS * 3600_000 })
    return t
  },
  check(token: string | undefined, artifact: string): Actor | undefined {
    const p = token ? passes.get(token) : undefined
    return p && p.artifact === artifact && p.exp > Date.now() ? p.actor : undefined
  },
}
const BRIDGE_PATH = /^\/api\/artifacts\/([^/]+)\/(store|submit|ask|live)(\/|$)/
const PASS_FILE = /^\/a\/([^/]+)\/~([^/]+)\//

export const requireActor: MiddlewareHandler = async (c, next) => {
  // The bridge script is the same for everyone and says nothing; a sandboxed page cannot send a cookie to fetch it.
  if (c.req.path === '/a/_bridge.js') return next()
  const bridge = BRIDGE_PATH.exec(c.req.path)
  const file = bridge ? null : PASS_FILE.exec(c.req.path)
  const token = bridge ? c.req.query('t') : file?.[2]
  if (token && (bridge || file)) {
    let id = ''
    try { id = decodeURIComponent((bridge ?? file)![1]) } catch { /* not an id */ }
    const holder = artifactPass.check(token, id)
    if (!holder) return c.json({ error: 'This page\'s pass has run out. Open the artifact again.' }, 401)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && holder.role === 'viewer') return c.json({ error: 'You may look, not touch.' }, 403)
    // The page has no origin of its own to name, and the pass, not a cookie, is what lets it in.
    c.header('Access-Control-Allow-Origin', '*')
    if (c.req.method === 'OPTIONS') { c.header('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE'); c.header('Access-Control-Allow-Headers', 'content-type'); c.header('Access-Control-Max-Age', '600'); return c.body(null, 204) }
    c.set('actor', holder)
    return next()
  }
  const actor = sigil.identify(c)
  if (!actor) return c.json({ error: 'The Sigil does not know you.' }, 401)
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
  // A viewer reads. Signing out and changing their own password are the only things they may write.
  if (write && actor.role === 'viewer' && !c.req.path.startsWith('/api/auth/')) return c.json({ error: 'You may look, not touch.' }, 403)
  // A browser on another site must not be able to spend your session.
  const origin = c.req.header('origin')
  if (write && actor.kind === 'you' && origin) {
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host')
    try { if (new URL(origin).host !== host) return c.json({ error: 'That request came from another site.' }, 403) } catch { return c.json({ error: 'That request came from another site.' }, 403) }
  }
  c.set('actor', actor)
  await next()
  if (actor.kind === 'you') sigil.sessions.renew(c)
}
/** Owner only. Named for the law: only you approve the undoable. */
export const requireYou: MiddlewareHandler = async (c, next) => {
  if (!isOwner(c.get('actor'))) return c.json({ error: 'Only an owner may do this.' }, 403)
  await next()
}
