import assert from 'node:assert/strict'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.MIRACLE_DATA = mkdtempSync(join(tmpdir(), 'mir-access-'))
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { Hono } = await import('hono')
const { accessGate, setKeyFetcher, teamDomain } = await import('../server/core/access.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { settings } = await import('../server/core/settings.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')

const TEAM = 'myteam.cloudflareaccess.com'
const AUD = 'abc123def456'
const you = { kind: 'you' as const, id: 'test', name: 'test', role: 'owner' as const }
settings.define({ key: 'sigil.accessTeam', group: 'sigil', label: 'team', description: '', type: 'string', default: '' })
settings.define({ key: 'sigil.accessAud', group: 'sigil', label: 'aud', description: '', type: 'string', default: '' })
settings.define({ key: 'sigil.accessNewMembers', group: 'sigil', label: 'new', description: '', type: 'boolean', default: false })

const good = generateKeyPairSync('rsa', { modulusLength: 2048 })
const evil = generateKeyPairSync('rsa', { modulusLength: 2048 })
let fetches = 0
setKeyFetcher(async (url) => {
  fetches++
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`)
  return { keys: [{ ...good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }
})

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
function jwt(claims: Record<string, unknown>, key = good.privateKey, kid = 'k1') {
  const now = Math.floor(Date.now() / 1000)
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' })
  const body = b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'ash@example.com', iat: now, nbf: now, exp: now + 3600, ...claims })
  return `${head}.${body}.${createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url')}`
}

const app = new Hono()
app.onError((e, c) => c.json({ error: e.message }, (e instanceof AuthError ? e.status : 500) as any))
app.use('*', accessGate)
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
mountAuth(app)
app.get('/api/thing', (c) => c.json(c.get('actor')))

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) as any, cookie: r.headers.get('set-cookie')?.split(';')[0] }
}
const cf = (token: string) => ({ 'cf-access-jwt-assertion': token })

test('team names are read loosely', () => {
  assert.equal(teamDomain('myteam'), TEAM)
  assert.equal(teamDomain('https://myteam.cloudflareaccess.com/'), TEAM)
  assert.equal(teamDomain(''), '')
})

test('with Access off, a token means nothing', async () => {
  await call('POST', '/api/auth/setup', { username: 'ash', name: 'Ash', password: 'a long enough secret' })
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({})))).status, 401)
  assert.equal(fetches, 0)
})

test('an unlinked Google email is vouched for but is nobody until it is tied', async () => {
  settings.set('sigil.accessTeam', 'myteam', you)
  settings.set('sigil.accessAud', AUD, you)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({})))).status, 401)
  const state = await call('GET', '/api/auth/state', undefined, cf(jwt({})))
  assert.deepEqual(state.json.access, { email: 'ash@example.com', linked: false })
  assert.equal(state.json.me, null)
})

test('signing in once with a password ties the Google email; then Google alone is enough', async () => {
  const r = await call('POST', '/api/auth/login', { username: 'ash', password: 'a long enough secret' }, cf(jwt({})))
  assert.equal(r.status, 200)
  assert.equal(r.json.user.accessEmail, 'ash@example.com')
  const who = await call('GET', '/api/thing', undefined, cf(jwt({ email: 'Ash@Example.com' })))
  assert.deepEqual(who.json, { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' })
  assert.equal((await call('GET', '/api/thing', undefined, { cookie: `CF_Authorization=${jwt({})}` })).status, 200)
  const out = await call('POST', '/api/auth/logout', {}, cf(jwt({})))
  assert.equal(out.json.next, '/cdn-cgi/access/logout')
})

test('forged, foreign, expired and unknown-key tokens are refused', async () => {
  const before = fetches
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({}, evil.privateKey)))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ aud: ['someone-else'] })))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ iss: 'https://evil.cloudflareaccess.com' })))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ exp: Math.floor(Date.now() / 1000) - 120 })))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ email: undefined })))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({}, evil.privateKey, 'k9')))).status, 401)
  assert.equal((await call('GET', '/api/thing', undefined, cf('not.a.token'))).status, 401)
  // Unknown keys trigger at most one refresh a minute.
  assert.ok(fetches - before <= 1)
})

test('one email per account; an owner can tie or untie it; a disabled account is not let in', async () => {
  const owner = (await call('POST', '/api/auth/login', { username: 'ash', password: 'a long enough secret' })).cookie!
  const made = await call('POST', '/api/users', { username: 'wren', name: 'Wren', role: 'member', password: 'a long enough secret', accessEmail: 'ash@example.com' }, { cookie: owner })
  assert.equal(made.status, 409)
  const wren = await call('POST', '/api/users', { username: 'wren', name: 'Wren', role: 'member', password: 'a long enough secret', accessEmail: 'Her@Example.com' }, { cookie: owner })
  assert.equal(wren.json.accessEmail, 'her@example.com')
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ email: 'her@example.com' })))).json.id, 'wren')
  await call('PATCH', `/api/users/${wren.json.id}`, { disabled: true }, { cookie: owner })
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ email: 'her@example.com' })))).status, 401)
  await call('PATCH', `/api/users/${wren.json.id}`, { disabled: false, accessEmail: null }, { cookie: owner })
  assert.equal(sigil.users.get(wren.json.id)!.accessEmail, undefined)
})

test('with the setting on, a new Google email Cloudflare let through becomes a member', async () => {
  assert.equal((await call('GET', '/api/auth/state', undefined, cf(jwt({ email: 'friend@example.com' })))).json.me, null)
  settings.set('sigil.accessNewMembers', true, you)
  const s = await call('GET', '/api/auth/state', undefined, cf(jwt({ email: 'friend@example.com' })))
  assert.equal(s.json.me.user.role, 'member')
  assert.equal(s.json.me.user.username, 'friend')
  assert.equal((await call('GET', '/api/thing', undefined, cf(jwt({ email: 'friend@example.com' })))).json.role, 'member')
})
