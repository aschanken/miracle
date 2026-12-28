import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.MIRACLE_DATA = mkdtempSync(join(tmpdir(), 'mir-sigil-'))
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { Hono } = await import('hono')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor, requireYou, sigil } = await import('../server/core/sigil.ts')

const app = new Hono()
app.onError((e, c) => c.json({ error: e.message }, (e instanceof AuthError ? e.status : 500) as any))
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
mountAuth(app)
app.get('/api/thing', (c) => c.json(c.get('actor')))
app.post('/api/thing', (c) => c.json({ ok: true }))
app.post('/api/grave', requireYou, (c) => c.json({ ok: true }))

const call = async (method: string, path: string, body?: unknown, cookie?: string, headers: Record<string, string> = {}) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) as any, cookie: r.headers.get('set-cookie')?.split(';')[0] }
}

let owner = ''
test('a fresh hub asks for its first owner, once', async () => {
  assert.deepEqual((await call('GET', '/api/auth/state')).json, { setup: true, look: 'plain', me: null })
  assert.equal((await call('GET', '/api/thing')).status, 401)
  assert.equal((await call('POST', '/api/auth/setup', { username: 'ash', name: 'Ash', password: 'short' })).status, 400)
  const made = await call('POST', '/api/auth/setup', { username: 'ash', name: 'Ash', password: 'a long enough secret' })
  assert.equal(made.status, 200); assert.ok(made.cookie)
  owner = made.cookie!
  assert.equal((await call('POST', '/api/auth/setup', { username: 'eve', name: 'Eve', password: 'another long secret' })).status, 409)
  const who = await call('GET', '/api/thing', undefined, owner)
  assert.deepEqual(who.json, { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' })
})

test('the identity header alone is nobody, until an account links and trusts it', async () => {
  const h = { 'tailscale-user-login': 'ash@example.ts.net' }
  assert.equal((await call('GET', '/api/thing', undefined, undefined, h)).status, 401)
  const id = sigil.users.list()[0].id
  await call('PATCH', `/api/users/${id}`, { tailscaleLogin: 'ash@example.ts.net', trustTailnet: true }, owner)
  assert.equal((await call('GET', '/api/thing', undefined, undefined, h)).json.id, 'ash')
  assert.equal((await call('GET', '/api/thing', undefined, undefined, { 'tailscale-user-login': 'eve@example.ts.net' })).status, 401)
})

test('roles: a member cannot do the undoable or manage users; a viewer only reads', async () => {
  for (const [u, role] of [['mem', 'member'], ['vee', 'viewer']]) assert.equal((await call('POST', '/api/users', { username: u, name: u, role, password: 'a long enough secret' }, owner)).status, 200)
  const mem = (await call('POST', '/api/auth/login', { username: 'mem', password: 'a long enough secret' })).cookie!
  const vee = (await call('POST', '/api/auth/login', { username: 'VEE', password: 'a long enough secret' })).cookie!
  assert.equal((await call('POST', '/api/thing', {}, mem)).status, 200)
  assert.equal((await call('POST', '/api/grave', {}, mem)).status, 403)
  assert.equal((await call('GET', '/api/users', undefined, mem)).status, 403)
  assert.equal((await call('GET', '/api/thing', undefined, vee)).status, 200)
  assert.equal((await call('POST', '/api/thing', {}, vee)).status, 403)
  assert.equal((await call('POST', '/api/grave', {}, owner)).status, 200)
})

test('sessions end on sign-out, on disable and on a new password; another site cannot spend one', async () => {
  const s = (await call('POST', '/api/auth/login', { username: 'mem', password: 'a long enough secret' })).cookie!
  assert.equal((await call('POST', '/api/thing', {}, s, { origin: 'https://evil.example', host: 'miracle.ts.net' })).status, 403)
  assert.equal((await call('POST', '/api/thing', {}, s, { origin: 'https://miracle.ts.net', host: 'miracle.ts.net' })).status, 200)
  await call('POST', '/api/auth/logout', {}, s)
  assert.equal((await call('GET', '/api/thing', undefined, s)).status, 401)
  const s2 = (await call('POST', '/api/auth/login', { username: 'mem', password: 'a long enough secret' })).cookie!
  const mem = sigil.users.list().find((u) => u.username === 'mem')!
  await call('PATCH', `/api/users/${mem.id}`, { disabled: true }, owner)
  assert.equal((await call('GET', '/api/thing', undefined, s2)).status, 401)
  assert.equal((await call('POST', '/api/auth/login', { username: 'mem', password: 'a long enough secret' })).status, 401)
})

test('using Miracle keeps a session going; one left alone ends; a sign-out is never undone by the renewal', async () => {
  const { db } = await import('../server/core/db.ts')
  const day = 864e5
  const ask = (path: string, cookie: string, method = 'GET') => app.request(path, { method, headers: { cookie } })
  const s = (await call('POST', '/api/auth/login', { username: 'ash', password: 'a long enough secret' })).cookie!
  const id = (await call('GET', '/api/auth/sessions', undefined, s)).json.find((x: any) => x.current).id
  const ends = () => new Date((db.prepare('SELECT expires_at FROM sessions WHERE id = ?').get(id) as any).expires_at).getTime()
  const endIn = (days: number) => db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(new Date(Date.now() + days * day).toISOString(), id)

  assert.equal((await ask('/api/thing', s)).headers.get('set-cookie'), null, 'a fresh session is not written again on every request')
  for (const path of ['/api/thing', '/api/auth/state']) {
    endIn(2)
    const again = (await ask(path, s)).headers.get('set-cookie')!
    assert.ok(again.startsWith(s) && /HttpOnly/.test(again))
    assert.ok(new Date(/Expires=([^;]+)/.exec(again)![1]).getTime() > Date.now() + 89 * day)
    assert.ok(ends() > Date.now() + 89 * day)
  }
  endIn(-1)
  const late = await ask('/api/thing', s)
  assert.equal(late.status, 401); assert.equal(late.headers.get('set-cookie'), null)

  endIn(2)
  const mine = await ask(`/api/auth/sessions/${id}`, s, 'DELETE')
  assert.equal(mine.headers.get('set-cookie'), null)
  assert.equal((await ask('/api/thing', s)).status, 401)
})

test('the last owner cannot be removed, demoted or disabled', async () => {
  const id = sigil.users.list().find((u) => u.username === 'ash')!.id
  assert.equal((await call('DELETE', `/api/users/${id}`, undefined, owner)).status, 409)
  assert.equal((await call('PATCH', `/api/users/${id}`, { role: 'member' }, owner)).status, 409)
  assert.equal((await call('PATCH', `/api/users/${id}`, { disabled: true }, owner)).status, 409)
})

test('wrong passwords are slowed down', async () => {
  let last = 0
  for (let i = 0; i < 6; i++) last = (await call('POST', '/api/auth/login', { username: 'ash', password: 'nope nope nope' }, undefined, { 'x-forwarded-for': '100.64.0.9' })).status
  assert.equal(last, 429)
})

test('an agent token is an agent, never an owner', async () => {
  const secret = sigil.issue('pi', 'pi')
  const h = { authorization: `Bearer ${secret}` }
  assert.equal((await call('GET', '/api/thing', undefined, undefined, h)).json.kind, 'agent')
  assert.equal((await call('POST', '/api/grave', {}, undefined, h)).status, 403)
  assert.equal((await call('GET', '/api/users', undefined, undefined, h)).status, 403)
})

test('agent-login keeps one lasting key in a private file, and makes another only when that one is gone', async () => {
  const { execFileSync } = await import('node:child_process')
  const { readFileSync, statSync } = await import('node:fs')
  const home = mkdtempSync(join(tmpdir(), 'mir-home-'))
  const login = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', 'scripts/agent-login.ts', ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' })
  const file = join(home, '.config', 'miracle', 'token')
  const said = login()
  const key = readFileSync(file, 'utf8').trim()
  assert.ok(!said.includes(key))
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const as = (k: string) => call('GET', '/api/thing', undefined, undefined, { authorization: `Bearer ${k}` })
  assert.deepEqual((await as(key)).json, { kind: 'agent', id: 'claude', name: 'Claude and Hermes on this machine' })
  assert.match(login(), /Already signed in/)
  assert.equal(readFileSync(file, 'utf8').trim(), key)
  sigil.revoke('claude')
  login()
  assert.equal((await as(key)).status, 401)
  assert.equal((await as(readFileSync(file, 'utf8').trim())).status, 200)
})
