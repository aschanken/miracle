// Making the first owner of a new hub takes the one-time code only its own computer can read.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-setup-'))
process.env.MIRACLE_DATA = dataDir
delete process.env.MIRACLE_DEV

const { AuthError, sigil } = await import('../server/core/sigil.ts')
const { armSetupCode, mountAuth } = await import('../server/core/auth.ts')
const { config } = await import('../server/core/config.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof AuthError ? err.status : 500) as any))
mountAuth(app)
after(() => rmSync(dataDir, { recursive: true, force: true }))

const state = async () => (await app.request('/api/auth/state')).json() as Promise<any>
const setup = async (body: Record<string, unknown>) => {
  const r = await app.request('/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as any }
}
const who = { username: 'ash', name: 'Ash', password: 'a long enough secret' }
const file = join(dataDir, 'setup-code')

test('a new hub makes a code, keeps it private and asks for it', async () => {
  assert.equal(sigil.primaryOwner(), config.owner)
  const lines: string[] = []
  armSetupCode('http://127.0.0.1:7440', (l) => lines.push(l))
  const code = readFileSync(file, 'utf8').trim()
  assert.match(code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(`Open http://127.0.0.1:7440 and enter the setup code ${code}`))
  assert.deepEqual(await state(), { setup: true, setupCode: true, look: 'plain', me: null })

  for (const bad of [undefined, '', 'AAAA-AAAA-AAAA', code.slice(0, -1)]) {
    const r = await setup({ ...who, code: bad })
    assert.equal(r.status, 403)
    assert.match(r.json.error, /setup-code/)
  }
  assert.equal(sigil.users.count(), 0)

  // Typed by hand: case and dashes do not matter.
  const made = await setup({ ...who, code: code.toLowerCase().replaceAll('-', ' ') })
  assert.equal(made.status, 200)
  assert.equal(existsSync(file), false)
  assert.equal(sigil.primaryOwner(), 'ash')
  assert.equal((await state()).setupCode, undefined)
  assert.equal((await setup({ ...who, username: 'eve', code })).status, 409)
})

test('a hub with an owner makes no code', () => {
  const lines: string[] = []
  armSetupCode('http://127.0.0.1:7440', (l) => lines.push(l))
  assert.equal(existsSync(file), false)
  assert.equal(lines.length, 0)
})
