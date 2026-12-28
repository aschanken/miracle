// A hub without Talent: how it decides, and that a hub with it off has none of it. Also where a hub keeps its data.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-talent-off-'))
process.env.MIRACLE_DATA = dataDir
delete process.env.TALENT_URL

const { makeCore } = await import('../server/core/core.ts')
const { resolveDataDir } = await import('../server/core/config.ts')
const { decideTalent, talentOn } = await import('../server/talent/enabled.ts')

after(() => rmSync(dataDir, { recursive: true, force: true }))

test('the data folder: named, already here, or the person’s own', () => {
  const here = mkdtempSync(join(dataDir, 'cwd-'))
  const at = (env: Record<string, string>, platform: NodeJS.Platform = 'linux') => resolveDataDir(env, here, platform, '/home/u')
  assert.equal(at({ MIRACLE_DATA: '/srv/m' }), resolve('/srv/m'))
  assert.equal(at({}), join('/home/u', '.local', 'share', 'miracle'))
  assert.equal(at({ XDG_DATA_HOME: '/x' }), join('/x', 'miracle'))
  assert.equal(at({ XDG_DATA_HOME: 'relative' }), join('/home/u', '.local', 'share', 'miracle'))
  assert.equal(at({}, 'darwin'), join('/home/u', 'Library', 'Application Support', 'Miracle'))
  assert.equal(at({ APPDATA: '/a' }, 'win32'), join('/a', 'Miracle'))
  assert.equal(at({ MIRACLE_DEV: '1' }), join(here, 'data'))
  mkdirSync(join(here, 'data'))
  assert.equal(at({}), join('/home/u', '.local', 'share', 'miracle'), 'an empty ./data is not a hub')
  writeFileSync(join(here, 'data', 'miracle.db'), '')
  assert.equal(at({}), join(here, 'data'))
})

test('Talent is off unless there is a sign of it, and a find is remembered', async () => {
  const core = makeCore(new Hono())
  assert.equal(talentOn(core), true, 'an undecided hub keeps Talent')
  const silent = (async () => { throw new Error('refused') }) as typeof fetch
  const stranger = (async () => new Response('<html>', { status: 200 })) as typeof fetch
  const talent = (async () => Response.json({ ok: false, error: 'model loading' }, { status: 503 })) as typeof fetch

  assert.equal(await decideTalent(core, { env: {}, fetch: silent }), false)
  assert.equal(await decideTalent(core, { env: {}, fetch: stranger }), false)
  assert.equal(talentOn(core), false)
  assert.equal(await decideTalent(core, { env: { TALENT_URL: 'http://127.0.0.1:1' }, fetch: silent }), true)
  assert.equal(await decideTalent(core, { env: {}, fetch: talent }), true)
  assert.equal(core.scroll.query({ type: 'talent.detected' }).length, 1)
  assert.equal(await decideTalent(core, { env: {}, fetch: silent }), true, 'Talent slower to start than Miracle stays on')

  core.settings.set('talent.enabled', false, { kind: 'you', id: 'ash', role: 'owner' })
  let asked = false
  assert.equal(await decideTalent(core, { env: {}, fetch: (async () => { asked = true; return Response.json({ ok: true }) }) as typeof fetch }), false)
  assert.equal(asked, false)
  core.settings.reset('talent.enabled', { kind: 'you', id: 'ash', role: 'owner' })
})

const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => done(p)) }) })

test('a new hub, started without Talent, has no Talent and waits for its setup code', { timeout: 90_000 }, async () => {
  const data = mkdtempSync(join(dataDir, 'boot-'))
  const port = await freePort(), nobody = await freePort()
  const env: Record<string, string | undefined> = { ...process.env, MIRACLE_DATA: data, MIRACLE_PORT: String(port), MIRACLE_DEV: '0', TALENT_URL: '', SERAPH_URL: `http://127.0.0.1:${nobody}` }
  delete env.NODE_TEST_CONTEXT
  // TALENT_URL empty means unset. Talent may really be running on this computer, so the address it would be
  // looked for at is pointed at nobody before the hub starts.
  const boot = `const { config } = await import('./server/core/config.ts'); config.talentUrl = 'http://127.0.0.1:${nobody}'; await import('./server/index.ts')`
  const hub = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', boot], { cwd: resolve(import.meta.dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  hub.stdout.on('data', (c) => { out += c }); hub.stderr.on('data', (c) => { out += c })
  try {
    for (let i = 0; i < 600 && !out.includes('Miracle is awake'); i++) await new Promise((r) => setTimeout(r, 100))
    assert.match(out, /Miracle is awake/)
    assert.ok(out.includes(`Data folder: ${data}`))
    assert.match(out, /talent \(off\)/)
    const base = `http://127.0.0.1:${port}`
    const post = (path: string, body: unknown, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) })
    const who = { username: 'ash', name: 'Ash', password: 'a long enough secret' }
    assert.equal((await post('/api/auth/setup', who)).status, 403)
    const made = await post('/api/auth/setup', { ...who, code: readFileSync(join(data, 'setup-code'), 'utf8').trim() })
    assert.equal(made.status, 200)
    const cookie = made.headers.get('set-cookie')!.split(';')[0]
    const get = async (path: string) => { const r = await fetch(base + path, { headers: { cookie } }); return { status: r.status, json: (await r.json().catch(() => null)) as any } }
    for (const path of ['/api/talent', '/api/talent/control']) assert.equal((await get(path)).status, 404, path)
    assert.ok(!(await get('/api/workers')).json.some((w: any) => w.id === 'talent'))
    assert.ok(!(await get('/api/plugins')).json.some((p: any) => p.id === 'talent'))
    const tools = (await get('/api/tools')).json.map((t: any) => t.name)
    assert.deepEqual(tools.filter((n: string) => /^(talent|circuit|forum|conductor)\.|^gather\.research$/.test(n)), [])
    const keys = (await get('/api/settings')).json.flatMap((g: any) => g.settings.map((s: any) => s.key))
    assert.ok(keys.includes('talent.enabled'))
    assert.deepEqual(keys.filter((k: string) => /^(talent\.(?!enabled)|gather\.engine|ophanim\.worker\.talent)/.test(k)), [])
    assert.equal((await get('/api/hub/service')).json.companions.talent.off, true)
  } finally {
    hub.kill('SIGKILL')
  }
})
