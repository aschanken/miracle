// Plugin lifecycle tests: manifest settings & substitution, live restart on setting change,
// required Ark secrets & ark.* Scroll subscription, live reload (add/remove/restart/keep),
// Zod validation for bad manifests, Lantern empty-url behavior, and Talent tier-3 plugin.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'

// Set MIRACLE_DATA and MIRACLE_DEV before importing anything from server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-plugins-test-'))
const dataDir = join(tmpRoot, 'data')
const pluginsDir = join(tmpRoot, 'plugins')
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { requireActor, requireYou, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerHost } = await import('../server/host/index.ts')

sigil.users.create({
  username: 'owner',
  name: 'Owner',
  role: 'owner',
  password: 'correct horse battery',
  tailscaleLogin: 'owner@example.ts.net',
  trustTailnet: true,
})
sigil.users.create({
  username: 'member',
  name: 'Member',
  role: 'member',
  password: 'correct horse battery',
  tailscaleLogin: 'member@example.ts.net',
  trustTailnet: true,
})

const OWNER_HEADERS = { 'tailscale-user-login': 'owner@example.ts.net', 'content-type': 'application/json' }
const MEMBER_HEADERS = { 'tailscale-user-login': 'member@example.ts.net', 'content-type': 'application/json' }
const sdkRoot = resolve('node_modules/@modelcontextprotocol/sdk/dist/esm').replace(/\\/g, '/')

function startMockEndpoints(): Promise<{ server: HttpServer; url: string; hits: string[]; actions: any[] }> {
  const hits: string[] = []
  const actions: any[] = []
  const srv = createServer((req, res) => {
    const url = req.url ?? '/'
    hits.push(url)
    if (url === '/ok-a' || url === '/ok-b' || url === '/lantern-health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, path: url }))
      return
    }
    if (url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        server: 'llamacpp',
        model: { id: 'qwen4-35b-a3b', state: 'loaded', loadedContext: 131072, maxContext: 262144 },
        running: [],
        systems: { worst: 'ok', faults: 0, warns: 0 },
      }))
      return
    }
    if (url === '/api/systems') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        snap: {
          worst: 'ok',
          faults: 0,
          warns: 0,
          route: { active: 'llamacpp', primary: 'llamacpp', fallback: 'lmstudio', auto: false },
          llama: {
            phase: 'ready',
            profile: 'pick-qwen4',
            alias: 'qwen4-35b-a3b',
            port: 8091,
            pid: 9999,
            nCtx: 131072,
            perSlotCtx: 131072,
            totalSlots: 1,
            talentCtx: { window: 131072, matches: true },
            metrics: { ppTps: 320.5, tgTps: 84.2, processing: 0, deferred: 0 },
            slots: [{ id: 0, nCtx: 131072, busy: false, phase: 'idle', ctxUsed: 0 }],
            profiles: [
              { id: 'pick-qwen4', active: true, ctx: 131072, vision: false, spec: 'draft-mtp', note: 'Primary profile' },
              { id: 'gemma-vision', active: false, ctx: 65536, vision: true, spec: null, note: 'Vision profile' },
            ],
          },
          host: {
            gpu: {
              name: 'RX 7900 XT',
              utilPct: 40,
              vramUsedMiB: 16384,
              vramTotalMiB: 20464,
              tempC: 61,
              powerW: 190,
              spill: { level: 'off', mib: null, lineMiB: 19000 },
              parts: [{ who: 'llama', label: 'llama.cpp', mib: 15800 }],
            },
          },
          doctor: {
            lastSweepAt: 1700000000000,
            findings: [{ id: 'info.ok', component: 'talent', severity: 'info', title: 'All good', evidence: 'ok' }],
          },
          components: [
            { id: 'llama', label: 'llama.cpp', level: 'ok', status: 'Ready', vital: '84.2 tok/s' },
            { id: 'gpu', label: 'RX 7900 XT', level: 'ok', status: '40%', vital: '16.0/20 GB' },
            { id: 'lip', label: 'Private', level: 'ok', status: 'hidden' },
          ],
        },
      }))
      return
    }
    if (url.startsWith('/api/systems/actions/') && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        if (req.headers['x-talent'] !== '1') {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing x-talent header' }))
          return
        }
        const action = decodeURIComponent(url.slice('/api/systems/actions/'.length))
        const parsed = JSON.parse(body || '{}')
        actions.push({ action, parsed })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, action }))
      })
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  return new Promise((r) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo
      r({ server: srv, url: `http://127.0.0.1:${addr.port}`, hits, actions })
    })
  })
}

async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 4000, stepMs = 40): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

function writeEchoPlugin(dir: string, manifestYaml: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), manifestYaml)
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { Server } from '${sdkRoot}/server/index.js'
import { StdioServerTransport } from '${sdkRoot}/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '${sdkRoot}/types.js'
const s = new Server({ name: 'echo', version: '0.1.0' }, { capabilities: { tools: {} } })
s.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'env', description: 'Return process env snapshot and pid', inputSchema: { type: 'object', properties: {} } }],
}))
s.setRequestHandler(CallToolRequestSchema, async () => ({
  content: [{
    type: 'text',
    text: JSON.stringify({
      pid: process.pid,
      settingUrl: process.env.MIRACLE_SETTING_URL ?? null,
      settingAdminUrl: process.env.MIRACLE_SETTING_ADMIN_URL ?? null,
      subEnv: process.env.SUB_URL ?? null,
      secret: process.env.API_KEY ?? null,
      version: process.env.PLUGIN_REV ?? null,
    }),
  }],
}))
await s.connect(new StdioServerTransport())
`,
  )
}

describe('Plugins settings, secrets, validation, reload, Lantern & Talent tier 3', () => {
  let hubUrl = ''
  let closeHub: () => Promise<void>
  let mockSrv: { server: HttpServer; url: string; hits: string[]; actions: any[] }
  let core: ReturnType<typeof makeCore>

  before(async () => {
    mockSrv = await startMockEndpoints()
    mkdirSync(join(pluginsDir, 'local'), { recursive: true })
    symlinkSync(resolve('node_modules'), join(pluginsDir, 'node_modules'), 'junction')

    // 1. Plugin with settings + substitution in env, watch, and panel
    const setDir = join(pluginsDir, 'setter')
    mkdirSync(join(setDir, 'panel'), { recursive: true })
    writeFileSync(join(setDir, 'panel/index.html'), '<!doctype html><title>Setter</title>')
    writeEchoPlugin(
      setDir,
      `id: setter
name: Setter
description: Tests settings definition, substitution, and live restart
tier: 3
panel: "/plugins/setter/panel/?path=\${settings.watchPath}"
settings:
  - key: url
    label: Service URL
    description: Base URL of the mock service.
    type: string
    default: "${mockSrv.url}"
  - key: adminUrl
    label: Admin URL
    description: CamelCase key becomes MIRACLE_SETTING_ADMIN_URL.
    type: string
    default: "https://admin.example.test"
  - key: watchPath
    label: Watch path
    description: Health endpoint path to probe.
    type: string
    default: "/ok-a"
mcp:
  command: node
  args: [server.mjs]
  env:
    SUB_URL: "\${settings.url}\${settings.watchPath}"
watch:
  - id: setter-watch
    label: Setter
    url: "\${settings.url}\${settings.watchPath}"
    group: plugins
`,
    )

    // 2. Plugin with a required secret (starts off until ark.set)
    writeEchoPlugin(
      join(pluginsDir, 'local/vaulted'),
      `id: vaulted
name: Vaulted
description: Needs API_KEY in Ark to start
tier: 2
secrets:
  - name: API_KEY
    required: true
    description: Required bearer key
  - OPTIONAL_HINT
mcp:
  command: node
  args: [server.mjs]
`,
    )

    // 3. Steady plugin to prove reload leaves unchanged plugins running (same PID)
    writeEchoPlugin(
      join(pluginsDir, 'steady'),
      `id: steady
name: Steady
description: Must stay running across unrelated reloads
tier: 2
mcp:
  command: node
  args: [server.mjs]
  env:
    PLUGIN_REV: "v1"
`,
    )

    // 4. Bad manifest (invalid tier & missing mcp command/url) -> must NOT crash boot
    const badDir = join(pluginsDir, 'broken')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(
      join(badDir, 'plugin.yaml'),
      `id: broken
name: Broken
tier: 99
mcp: {}
`,
    )

    // 5. Lantern example (tier 1, empty url by default)
    cpSync(resolve('plugins/examples/lantern'), join(pluginsDir, 'local/lantern'), { recursive: true })

    // 6. Talent tier-3 example pointed at mockSrv
    cpSync(resolve('plugins/examples/talent'), join(pluginsDir, 'local/talent'), { recursive: true })
    writeFileSync(
      join(pluginsDir, 'local/talent/plugin.yaml'),
      `id: talent
name: Talent
description: Local inference harness
tier: 3
panel: /plugins/talent/panel/
rail:
  label: Talent
  glyph: flame
settings:
  - key: url
    label: Talent address
    description: Where Talent answers on this machine.
    type: string
    default: "${mockSrv.url}"
mcp:
  command: node
  args: [server.mjs]
  env:
    TALENT_URL: "\${settings.url}"
watch:
  - id: talent
    label: Talent
    url: "\${settings.url}/api/health"
    group: plugins
secrets:
  - name: TALENT_TOKEN
    required: false
gated:
  - load_model
  - stop
  - restart
  - fit_context
`,
    )

    const app = new Hono()
    core = makeCore(app)
    app.onError((err, c) => {
      const status = err instanceof ToolError || err instanceof SettingError ? err.status : 500
      return c.json({ error: err.message }, status as any)
    })
    app.use('/api/*', requireActor)
    app.get('/api/settings', (c) => c.json(core.settings.groups()))
    app.patch('/api/settings', requireYou, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      for (const [k, v] of Object.entries(body)) {
        if (v !== null) core.settings.set(k, v, c.get('actor'))
        else core.settings.reset(k, c.get('actor'))
      }
      return c.json(core.settings.groups())
    })
    app.put('/api/ark/:scope/:name', requireYou, async (c) => {
      const { scope, name } = c.req.param()
      const { value } = await c.req.json()
      core.ark.set(scope, name, value)
      core.scroll.append({ type: 'ark.set', actor: c.get('actor'), summary: `Set ${name} for ${scope}`, data: { scope, name } })
      return c.json({ ok: true })
    })
    app.delete('/api/ark/:scope/:name', requireYou, (c) => {
      const { scope, name } = c.req.param()
      core.ark.delete(scope, name)
      core.scroll.append({ type: 'ark.deleted', actor: c.get('actor'), summary: `Deleted ${name} for ${scope}`, data: { scope, name } })
      return c.json({ ok: true })
    })
    app.get('/api/tools', (c) => c.json(core.tools.list()))
    app.post('/api/tools/:name/call', async (c) => {
      const body = await c.req.json().catch(() => ({}))
      const out = await core.tools.call(c.req.param('name'), body.input ?? body, { actor: c.get('actor') })
      return c.json({ result: out ?? null })
    })
    app.get('/api/watchtowers', async (c) => c.json(await core.watch.all()))

    await registerHost(core, { pluginsDir, backoffMs: [40, 80], stableMs: 500 })

    await new Promise<void>((r) => {
      const srv = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info) => {
        hubUrl = `http://127.0.0.1:${info.port}`
        closeHub = () => new Promise<void>((done) => srv.close(() => done()))
        r()
      })
    })
  })

  after(async () => {
    await core?.services?.host?.close?.()
    await closeHub?.()
    await new Promise<void>((r) => mockSrv?.server?.close(() => r()))
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('defines plugin settings, substitutes ${settings.key}, injects MIRACLE_SETTING_<KEY>, and restarts on change', async () => {
    const groups: any[] = await (await fetch(`${hubUrl}/api/settings`, { headers: OWNER_HEADERS })).json()
    const setterGroup = groups.find((g) => g.id === 'setter')
    assert.ok(setterGroup, 'setter settings group should exist')
    assert.deepEqual(
      setterGroup.settings.map((s: any) => s.key),
      ['setter.url', 'setter.adminUrl', 'setter.watchPath'],
    )

    // Initial substituted panel URL & env
    const plugins: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const setterInfo = plugins.find((p) => p.id === 'setter')
    assert.equal(setterInfo.panel, '/plugins/setter/panel/?path=/ok-a')
    assert.equal(setterInfo.path, 'plugins/setter/plugin.yaml')

    const r1: any = await (await fetch(`${hubUrl}/api/tools/setter.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(r1.result.settingUrl, mockSrv.url)
    assert.equal(r1.result.settingAdminUrl, 'https://admin.example.test')
    assert.equal(r1.result.subEnv, `${mockSrv.url}/ok-a`)
    const initialPid = r1.result.pid

    // Verify initial watch hits /ok-a
    mockSrv.hits.length = 0
    const w1: any[] = await (await fetch(`${hubUrl}/api/watchtowers`, { headers: OWNER_HEADERS })).json()
    assert.equal(w1.find((t) => t.id === 'setter-watch')?.status, 'ok')
    assert.ok(mockSrv.hits.includes('/ok-a'))

    // Change setting via PATCH /api/settings -> plugin restarts with new env & new watch URL
    const patchRes = await fetch(`${hubUrl}/api/settings`, {
      method: 'PATCH',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ 'setter.watchPath': '/ok-b', 'setter.adminUrl': 'https://next.example.test' }),
    })
    assert.equal(patchRes.status, 200)

    await waitFor(async () => {
      const res = await fetch(`${hubUrl}/api/tools/setter.env/call`, {
        method: 'POST',
        headers: OWNER_HEADERS,
        body: JSON.stringify({ input: {} }),
      })
      if (res.status !== 200) return false
      const body: any = await res.json()
      return body.result?.subEnv === `${mockSrv.url}/ok-b` && body.result?.pid !== initialPid
    })

    const r2: any = await (await fetch(`${hubUrl}/api/tools/setter.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(r2.result.settingAdminUrl, 'https://next.example.test')
    assert.equal(r2.result.subEnv, `${mockSrv.url}/ok-b`)

    // Panel URL and watchtower both reflect /ok-b
    const plugins2: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    assert.equal(plugins2.find((p) => p.id === 'setter')?.panel, '/plugins/setter/panel/?path=/ok-b')

    mockSrv.hits.length = 0
    const w2: any[] = await (await fetch(`${hubUrl}/api/watchtowers`, { headers: OWNER_HEADERS })).json()
    assert.equal(w2.find((t) => t.id === 'setter-watch')?.status, 'ok')
    assert.ok(mockSrv.hits.includes('/ok-b'))
    assert.ok(!mockSrv.hits.includes('/ok-a'))

    // Scroll recorded the restart
    const restartEvents = core.scroll.query({ type: 'plugin.restarted', limit: 10 })
    assert.ok(restartEvents.some((e) => e.data?.plugin === 'setter'))
  })

  it('holds a plugin off when a required secret is missing, unlocks on ark.set, and reports secrets without values', async () => {
    const plugins: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const vaulted = plugins.find((p) => p.id === 'vaulted')
    assert.equal(vaulted.status, 'off')
    assert.equal(vaulted.error, 'Needs the secret API_KEY. Set it in Settings.')
    assert.equal(vaulted.path, 'plugins/local/vaulted/plugin.yaml')
    assert.deepEqual(vaulted.secrets, [
      { name: 'API_KEY', set: false },
      { name: 'OPTIONAL_HINT', set: false },
    ])
    assert.deepEqual(vaulted.tools, [])

    // Set required secret via Ark route -> emits ark.set -> vaulted restarts and becomes ok
    const putRes = await fetch(`${hubUrl}/api/ark/vaulted/API_KEY`, {
      method: 'PUT',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ value: 'super-secret-xyz' }),
    })
    assert.equal(putRes.status, 200)

    await waitFor(async () => {
      const list: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
      const p = list.find((x) => x.id === 'vaulted')
      return p?.status === 'ok' && p.tools.includes('vaulted.env')
    })

    const afterSet: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const vOn = afterSet.find((p) => p.id === 'vaulted')
    assert.deepEqual(vOn.secrets, [
      { name: 'API_KEY', set: true },
      { name: 'OPTIONAL_HINT', set: false },
    ])
    // Ensure secret value never appears in PluginInfo JSON
    assert.ok(!JSON.stringify(vOn).includes('super-secret-xyz'))

    const callRes: any = await (await fetch(`${hubUrl}/api/tools/vaulted.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(callRes.result.secret, 'super-secret-xyz')

    // Deleting the required secret returns vaulted to off with the missing-secret error
    const delRes = await fetch(`${hubUrl}/api/ark/vaulted/API_KEY`, { method: 'DELETE', headers: OWNER_HEADERS })
    assert.equal(delRes.status, 200)
    await waitFor(async () => {
      const list: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
      const p = list.find((x) => x.id === 'vaulted')
      return p?.status === 'off' && p?.error === 'Needs the secret API_KEY. Set it in Settings.'
    })
  })

  it('reports bad manifests as status down with plain-English error and recovers them on reload', async () => {
    const list: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const broken = list.find((p) => p.id === 'broken')
    assert.ok(broken, 'broken manifest should be reported in /api/plugins')
    assert.equal(broken.status, 'down')
    assert.ok(typeof broken.error === 'string' && broken.error.includes('Bad plugin.yaml'))
    assert.equal(broken.path, 'plugins/broken/plugin.yaml')

    // Fix the manifest on disk and reload -> broken recovers to status ok
    writeFileSync(
      join(pluginsDir, 'broken/plugin.yaml'),
      `id: broken
name: Broken Fixed
description: Now valid
tier: 1
`,
    )
    const relRes = await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: OWNER_HEADERS })
    assert.equal(relRes.status, 200)
    const afterFix: any[] = await relRes.json()
    const fixed = afterFix.find((p) => p.id === 'broken')
    assert.equal(fixed.status, 'ok')
    assert.equal(fixed.name, 'Broken Fixed')
    assert.equal(fixed.error, undefined)
  })

  it('reloads without restart: owner-only, adds new, restarts changed, removes gone, keeps unchanged running', async () => {
    // Member cannot reload via route or gated host.reload tool
    assert.equal((await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: MEMBER_HEADERS })).status, 403)
    const memberTool = await fetch(`${hubUrl}/api/tools/host.reload/call`, {
      method: 'POST',
      headers: MEMBER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })
    assert.equal(memberTool.status, 403)

    // Record steady's PID before reload
    const beforeSteady: any = await (await fetch(`${hubUrl}/api/tools/steady.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    const steadyPid = beforeSteady.result.pid

    // Add a new plugin with a setting
    writeEchoPlugin(
      join(pluginsDir, 'local/newbie'),
      `id: newbie
name: Newbie
description: Added live
tier: 2
settings:
  - key: url
    label: Newbie URL
    description: Endpoint
    type: string
    default: "http://127.0.0.1:9999"
mcp:
  command: node
  args: [server.mjs]
  env:
    PLUGIN_REV: "r1"
`,
    )

    // Remove the previously fixed 'broken' plugin
    rmSync(join(pluginsDir, 'broken'), { recursive: true, force: true })

    // Reload via gated palette tool host.reload as owner
    const toolRes = await fetch(`${hubUrl}/api/tools/host.reload/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })
    assert.equal(toolRes.status, 200)
    const { result: list } = await toolRes.json()
    assert.ok(list.some((p: any) => p.id === 'newbie' && p.status === 'ok'))
    assert.ok(!list.some((p: any) => p.id === 'broken'))

    // Steady kept the EXACT same process PID (never restarted)
    const afterSteady: any = await (await fetch(`${hubUrl}/api/tools/steady.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(afterSteady.result.pid, steadyPid)

    // Now edit newbie's manifest -> reload restarts ONLY newbie
    const beforeNewbie: any = await (await fetch(`${hubUrl}/api/tools/newbie.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    writeFileSync(
      join(pluginsDir, 'local/newbie/plugin.yaml'),
      `id: newbie
name: Newbie
description: Updated live
tier: 2
settings:
  - key: url
    label: Newbie URL
    description: Endpoint
    type: string
    default: "http://127.0.0.1:9999"
mcp:
  command: node
  args: [server.mjs]
  env:
    PLUGIN_REV: "r2"
`,
    )
    const rel2 = await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: OWNER_HEADERS })
    assert.equal(rel2.status, 200)

    const afterNewbie: any = await (await fetch(`${hubUrl}/api/tools/newbie.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(afterNewbie.result.version, 'r2')
    assert.notEqual(afterNewbie.result.pid, beforeNewbie.result.pid)

    // Steady STILL has the original PID
    const stillSteady: any = await (await fetch(`${hubUrl}/api/tools/steady.env/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(stillSteady.result.pid, steadyPid)

    // Remove newbie -> reload stops it and undefines its settings
    rmSync(join(pluginsDir, 'local/newbie'), { recursive: true, force: true })
    await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: OWNER_HEADERS })
    const groupsAfter: any[] = await (await fetch(`${hubUrl}/api/settings`, { headers: OWNER_HEADERS })).json()
    assert.ok(!groupsAfter.some((g) => g.id === 'newbie'), 'removed plugin settings should be undefined')

    // Scroll recorded reload summaries
    const reloadEvents = core.scroll.query({ type: 'plugin.reloaded', limit: 10 })
    assert.ok(reloadEvents.some((e) => e.summary.includes('added newbie')))
    assert.ok(reloadEvents.some((e) => e.summary.includes('restarted newbie')))
    assert.ok(reloadEvents.some((e) => e.summary.includes('removed newbie')))
  })

  it('keeps Lantern tier-1 honest: off with empty url, active watch once url is set in Settings', async () => {
    const plugins: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const lantern = plugins.find((p) => p.id === 'lantern')
    assert.equal(lantern.tier, 1)
    assert.equal(lantern.status, 'off')
    assert.equal(lantern.error, 'Set its address in Settings.')

    // Watchtower skipped while url is empty
    const w1: any[] = await (await fetch(`${hubUrl}/api/watchtowers`, { headers: OWNER_HEADERS })).json()
    assert.ok(!w1.some((t) => t.id === 'lantern'))

    // Set lantern.url in Settings -> restarts and activates watch
    await fetch(`${hubUrl}/api/settings`, {
      method: 'PATCH',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ 'lantern.url': `${mockSrv.url}/lantern-health` }),
    })
    await waitFor(async () => {
      const list: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
      return list.find((p) => p.id === 'lantern')?.status === 'ok'
    })
    const w2: any[] = await (await fetch(`${hubUrl}/api/watchtowers`, { headers: OWNER_HEADERS })).json()
    assert.equal(w2.find((t) => t.id === 'lantern')?.status, 'ok')
  })

  it('runs Talent as a tier-3 plugin with panel, Systems telemetry, doctor, and gated engine controls', async () => {
    const plugins: any[] = await (await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })).json()
    const talent = plugins.find((p) => p.id === 'talent')
    assert.equal(talent.tier, 3)
    assert.equal(talent.status, 'ok')
    assert.equal(talent.panel, '/plugins/talent/panel/')
    assert.deepEqual(talent.secrets, [{ name: 'TALENT_TOKEN', set: false }])

    // Panel HTML served with tight CSP and black/bone/red theme + postMessage bridge
    const panelRes = await fetch(`${hubUrl}/plugins/talent/panel/`, { headers: OWNER_HEADERS })
    assert.equal(panelRes.status, 200)
    const html = await panelRes.text()
    assert.ok(html.includes('#0a0908') && html.includes('#efe6d2') && html.includes('#b3261e'))
    assert.ok(html.includes("type: 'tool'"))

    // talent.status includes context, speed, VRAM, and doctor verdict
    const st: any = await (await fetch(`${hubUrl}/api/tools/talent.status/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(st.result.model.id, 'qwen4-35b-a3b')
    assert.equal(st.result.llama.ctx.nCtx, 131072)
    assert.equal(st.result.llama.speed.tgTps, 84.2)
    assert.equal(st.result.gpu.vramUsedMiB, 16384)
    assert.equal(st.result.doctor.worst, 'ok')

    // talent.doctor excludes non-infrastructure components (like lip)
    const doc: any = await (await fetch(`${hubUrl}/api/tools/talent.doctor/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })).json()
    assert.equal(doc.result.worst, 'ok')
    assert.ok(doc.result.components.some((c: any) => c.id === 'llama'))
    assert.ok(!doc.result.components.some((c: any) => c.id === 'lip'))

    // Gated controls blocked for member, allowed for owner
    for (const tool of ['talent.load_model', 'talent.stop', 'talent.restart', 'talent.fit_context']) {
      const denied = await fetch(`${hubUrl}/api/tools/${tool}/call`, {
        method: 'POST',
        headers: MEMBER_HEADERS,
        body: JSON.stringify({ input: {} }),
      })
      assert.equal(denied.status, 403, `${tool} should be owner-only`)
    }

    const rRestart = await fetch(`${hubUrl}/api/tools/talent.restart/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })
    assert.equal(rRestart.status, 200)
    assert.equal(mockSrv.actions.at(-1)?.action, 'llama.restart')

    const rFit = await fetch(`${hubUrl}/api/tools/talent.fit_context/call`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ input: {} }),
    })
    assert.equal(rFit.status, 200)
    assert.equal(mockSrv.actions.at(-1)?.action, 'llama.fitContext')

    // Watchtower uses ${settings.url}/api/health
    const tiles: any[] = await (await fetch(`${hubUrl}/api/watchtowers`, { headers: OWNER_HEADERS })).json()
    assert.equal(tiles.find((t) => t.id === 'talent')?.status, 'ok')
  })

  it('substitutes ${settings.key} in mcp.url and holds an HTTP MCP plugin off when its url setting is blank', async () => {
    const httpDir = join(pluginsDir, 'local/http-sub')
    mkdirSync(httpDir, { recursive: true })
    writeFileSync(
      join(httpDir, 'plugin.yaml'),
      `id: http-sub
name: HTTP Sub
description: HTTP MCP plugin whose URL comes from Settings
tier: 2
settings:
  - key: url
    label: Endpoint URL
    description: Leave blank to keep off.
    type: string
    default: ""
mcp:
  url: "\${settings.url}/mcp"
`,
    )
    const relRes = await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: OWNER_HEADERS })
    assert.equal(relRes.status, 200)
    const list: any[] = await relRes.json()
    const p = list.find((x) => x.id === 'http-sub')
    assert.equal(p.status, 'off')
    assert.equal(p.error, 'Set its address in Settings.')

    rmSync(httpDir, { recursive: true, force: true })
    await fetch(`${hubUrl}/api/plugins/reload`, { method: 'POST', headers: OWNER_HEADERS })
  })
})
