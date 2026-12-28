// Host module tests: plugins (bundled/private, stdio/HTTP MCP, panel CSP, watch, crash backoff),
// Hub MCP (POST /mcp with SDK client + OYAU gating), Sigil token routes, and host watchtowers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'

// Set MIRACLE_DATA and MIRACLE_DEV BEFORE importing anything from server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-host-test-'))
const dataDir = join(tmpRoot, 'data')
const pluginsDir = join(tmpRoot, 'plugins')
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { Server: McpServer } = await import('@modelcontextprotocol/sdk/server/index.js')
const { WebStandardStreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')
const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js')

const { makeCore } = await import('../server/core/core.ts')
const { requireActor, sigil: sigilForTest } = await import('../server/core/sigil.ts')
// The identity header signs in only an account that linked that login and chose to trust it.
sigilForTest.users.create({ username: 'ash', name: 'Ash', role: 'owner', password: 'correct horse battery', tailscaleLogin: 'ash@example.ts.net', trustTailnet: true })
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerHost } = await import('../server/host/index.ts')
const { formatUptime, parseNvidiaSmi, parseTailscaleStatus } = await import('../server/host/watchtowers.ts')

const YOU_HEADERS = { 'tailscale-user-login': 'ash@example.ts.net', 'tailscale-user-name': 'Ash' }

function startMockHttpServer(): Promise<{ server: HttpServer; url: string; state: { okWatch: boolean; actions: any[] } }> {
  const state = { okWatch: true, actions: [] as any[] }
  const srv = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/watch-ok') {
      res.writeHead(state.okWatch ? 200 : 503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: state.okWatch }))
      return
    }
    if (url === '/watch-fail') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'boom' }))
      return
    }
    if (url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        server: 'llamacpp',
        model: { id: 'qwen4-test', state: 'loaded' },
        running: [],
        systems: { worst: 'ok', faults: 0, warns: 0 },
      }))
      return
    }
    if (url === '/api/systems') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        snap: {
          llama: {
            phase: 'ready',
            profile: 'test-profile',
            port: 8091,
            pid: 4242,
            profiles: [
              { id: 'test-profile', active: true, ctx: 65536, vision: false },
              { id: 'vision-profile', active: false, ctx: 32768, vision: true },
            ],
          },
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
          res.end(JSON.stringify({ error: 'Send the x-talent: 1 header.' }))
          return
        }
        const action = decodeURIComponent(url.slice('/api/systems/actions/'.length))
        const parsed = JSON.parse(body || '{}')
        state.actions.push({ action, parsed })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, action, params: parsed.params }))
      })
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  return new Promise((resolvePromise) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo
      resolvePromise({ server: srv, url: `http://127.0.0.1:${addr.port}`, state })
    })
  })
}

function startRemoteHttpMcp(): Promise<{ close: () => Promise<void>; url: string }> {
  const remoteApp = new Hono()
  remoteApp.all('/mcp', async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    const srv = new McpServer({ name: 'remote-http', version: '0.1.0' }, { capabilities: { tools: {} } })
    srv.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'ping',
          description: 'Ping remote HTTP MCP plugin',
          inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
        },
      ],
    }))
    srv.setRequestHandler(CallToolRequestSchema, async (req) => ({
      content: [{ type: 'text', text: JSON.stringify({ pong: req.params.arguments?.msg ?? 'ok' }) }],
    }))
    await srv.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await transport.close().catch(() => {})
      await srv.close().catch(() => {})
    }
  })

  return new Promise((resolvePromise) => {
    const srv = serve({ fetch: remoteApp.fetch, hostname: '127.0.0.1', port: 0 }, (info) => {
      resolvePromise({
        url: `http://127.0.0.1:${info.port}/mcp`,
        close: () => new Promise<void>((r) => srv.close(() => r())),
      })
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

describe('Host module', () => {
  let hubUrl = ''
  let closeHub: () => Promise<void>
  let mockHttp: { server: HttpServer; url: string; state: { okWatch: boolean; actions: any[] } }
  let remoteMcp: { close: () => Promise<void>; url: string }
  let core: ReturnType<typeof makeCore>
  const sdkRoot = resolve('node_modules/@modelcontextprotocol/sdk/dist/esm')

  before(async () => {
    mockHttp = await startMockHttpServer()
    remoteMcp = await startRemoteHttpMcp()

    mkdirSync(join(pluginsDir, 'local'), { recursive: true })

    // Copy real bundled plugins/hello into temp pluginsDir (symlink node_modules so ESM resolves SDK)
    cpSync(resolve('plugins/hello'), join(pluginsDir, 'hello'), { recursive: true })
    // Copy real talent example plugin into plugins/local/talent pointing at our mockHttp
    cpSync(resolve('plugins/examples/talent'), join(pluginsDir, 'local/talent'), { recursive: true })
    writeFileSync(
      join(pluginsDir, 'local/talent/plugin.yaml'),
      `id: talent
name: Talent
description: Local inference harness
tier: 2
mcp:
  command: node
  args: [server.mjs]
  env:
    TALENT_URL: ${mockHttp.url}
watch:
  - id: talent-health
    label: Talent
    url: ${mockHttp.url}/watch-ok
    group: plugins
  - id: talent-bad
    label: Broken Check
    url: ${mockHttp.url}/watch-fail
    group: plugins
secrets:
  - TALENT_TOKEN
gated:
  - load_model
  - stop
`,
    )

    // Create a tier-3 private plugin with panel/, Ark secret echo tool, and symlinked node_modules
    const panelDir = join(pluginsDir, 'local/panel-demo')
    mkdirSync(join(panelDir, 'panel'), { recursive: true })
    writeFileSync(join(panelDir, 'panel/index.html'), '<!doctype html><h1>Demo Panel</h1>')
    writeFileSync(
      join(panelDir, 'plugin.yaml'),
      `id: panel-demo
name: Panel Demo
description: Tier 3 plugin with sandboxed panel and Ark secret
tier: 3
panel: /plugins/panel-demo/panel/
rail:
  label: Panel Demo
  glyph: box
secrets:
  - DEMO_SECRET
mcp:
  command: node
  args: [server.mjs]
`,
    )
    writeFileSync(
      join(panelDir, 'server.mjs'),
      `import { Server } from '${sdkRoot}/server/index.js'
import { StdioServerTransport } from '${sdkRoot}/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '${sdkRoot}/types.js'
const s = new Server({ name: 'panel-demo', version: '0.1.0' }, { capabilities: { tools: {} } })
s.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'secret_len', description: 'Check injected secret length', inputSchema: { type: 'object', properties: {} } }],
}))
s.setRequestHandler(CallToolRequestSchema, async () => ({
  content: [{ type: 'text', text: JSON.stringify({ hasSecret: process.env.DEMO_SECRET === 'ark-secret-42' }) }],
}))
await s.connect(new StdioServerTransport())
`,
    )

    // Create a tier-2 Streamable HTTP MCP plugin
    const httpPluginDir = join(pluginsDir, 'http-demo')
    mkdirSync(httpPluginDir, { recursive: true })
    writeFileSync(
      join(httpPluginDir, 'plugin.yaml'),
      `id: http-demo
name: HTTP Demo
description: Streamable HTTP MCP plugin
tier: 2
mcp:
  url: ${remoteMcp.url}
`,
    )

    // Create a crashing stdio plugin (starts disabled, enabled inside crash-backoff test)
    const crashDir = join(pluginsDir, 'crasher')
    mkdirSync(crashDir, { recursive: true })
    writeFileSync(
      join(crashDir, 'plugin.yaml'),
      `id: crasher
name: Crasher
description: Always exits to test restart backoff
tier: 2
enabled: false
mcp:
  command: node
  args: [-e, "console.error('fatal crash'); process.exit(1)"]
`,
    )

    // Create a flaky plugin that fails once, then connects on retry to test plugin.recovered
    const flakyDir = join(pluginsDir, 'flaky')
    mkdirSync(flakyDir, { recursive: true })
    const markerFile = join(flakyDir, 'ran-once')
    writeFileSync(
      join(flakyDir, 'plugin.yaml'),
      `id: flaky
name: Flaky
description: Fails once then recovers
tier: 2
enabled: false
mcp:
  command: node
  args: [server.mjs]
`,
    )
    writeFileSync(
      join(flakyDir, 'server.mjs'),
      `import { existsSync, writeFileSync } from 'node:fs'
import { Server } from '${sdkRoot}/server/index.js'
import { StdioServerTransport } from '${sdkRoot}/server/stdio.js'
import { ListToolsRequestSchema } from '${sdkRoot}/types.js'
if (!existsSync(${JSON.stringify(markerFile)})) {
  writeFileSync(${JSON.stringify(markerFile)}, '1')
  console.error('first boot crash')
  process.exit(1)
}
const s = new Server({ name: 'flaky', version: '0.1.0' }, { capabilities: { tools: {} } })
s.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'ok', description: 'Recovered tool', inputSchema: { type: 'object', properties: {} } }],
}))
await s.connect(new StdioServerTransport())
`,
    )

    // Ensure pluginsDir/node_modules points to repo node_modules so `plugins/hello/server.mjs` resolves `@modelcontextprotocol/sdk`
    execFileSync('ln', ['-s', resolve('node_modules'), join(pluginsDir, 'node_modules')])

    const app = new Hono()
    core = makeCore(app)

    // Store Ark secret before host boots
    core.ark.set('panel-demo', 'DEMO_SECRET', 'ark-secret-42')

    // Register sample tools to verify core/built-in prefix aggregation and OYAU gating
    core.tools.register({
      name: 'orison.create',
      description: 'Create a note (test stub)',
      plugin: 'orison',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      handler: (input) => ({ created: input?.title ?? 'untitled' }),
    })
    core.tools.register({
      name: 'errand.list',
      description: 'List errands (test stub)',
      plugin: 'ophanim',
      inputSchema: { type: 'object', properties: {} },
      handler: () => [],
    })
    core.tools.register({
      name: 'test.dangerous',
      description: 'An undoable gated tool',
      plugin: 'host',
      gated: true,
      inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
      handler: (input) => ({ wiped: input?.target ?? 'nothing' }),
    })

    app.onError((err, c) => {
      const status = err instanceof ToolError ? err.status : 500
      return c.json({ error: err.message }, status as any)
    })
    app.use('/api/*', requireActor)
    app.get('/api/me', (c) => c.json({ actor: c.get('actor'), host: 'test', version: core.config.version, dev: false }))
    app.get('/api/tools', (c) => c.json(core.tools.list()))
    app.post('/api/tools/:name/call', async (c) => {
      const body = await c.req.json().catch(() => ({}))
      const out = await core.tools.call(c.req.param('name'), body.input ?? body, { actor: c.get('actor') })
      return c.json({ result: out ?? null })
    })
    app.get('/api/watchtowers', async (c) => c.json(await core.watch.all()))

    await registerHost(core, { pluginsDir, backoffMs: [40, 80, 120], stableMs: 500 })

    await new Promise<void>((resolvePromise) => {
      const srv = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info) => {
        hubUrl = `http://127.0.0.1:${info.port}`
        closeHub = () => new Promise<void>((r) => srv.close(() => r()))
        resolvePromise()
      })
    })
  })

  after(async () => {
    await core?.services?.host?.close?.()
    await closeHub?.()
    await remoteMcp?.close?.()
    await new Promise<void>((r) => mockHttp?.server?.close(() => r()))
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('lists core parts, built-in modules, bundled plugins, and private plugins with exact PluginInfo shape', async () => {
    const res = await fetch(`${hubUrl}/api/plugins`, { headers: YOU_HEADERS })
    assert.equal(res.status, 200)
    const plugins: any[] = await res.json()

    const byId = new Map(plugins.map((p) => [p.id, p]))
    for (const coreId of ['sigil', 'scroll', 'host', 'ophanim', 'choir', 'ark', 'voice']) {
      assert.equal(byId.get(coreId)?.kind, 'core', `${coreId} should be kind core`)
      assert.equal(byId.get(coreId)?.tier, 3)
      assert.equal(byId.get(coreId)?.enabled, true)
    }
    for (const modId of ['orison', 'ladder', 'scriptorium', 'epiphany']) {
      assert.equal(byId.get(modId)?.kind, 'bundled', `${modId} should be kind bundled`)
      assert.equal(byId.get(modId)?.tier, 3)
      assert.equal(byId.get(modId)?.enabled, true)
    }
    assert.ok(byId.get('orison').tools.includes('orison.create'))
    assert.ok(byId.get('ophanim').tools.includes('errand.list'))

    const hello = byId.get('hello')
    assert.equal(hello.kind, 'bundled')
    assert.equal(hello.tier, 2)
    assert.equal(hello.status, 'ok')
    assert.deepEqual(hello.tools, ['hello.greet'])

    const httpDemo = byId.get('http-demo')
    assert.equal(httpDemo.kind, 'bundled')
    assert.equal(httpDemo.status, 'ok')
    assert.deepEqual(httpDemo.tools, ['http-demo.ping'])

    const talent = byId.get('talent')
    assert.equal(talent.kind, 'private')
    assert.equal(talent.status, 'ok')
    assert.deepEqual(
      talent.tools.sort(),
      ['talent.doctor', 'talent.fit_context', 'talent.load_model', 'talent.models', 'talent.restart', 'talent.status', 'talent.stop'],
    )

    const panelDemo = byId.get('panel-demo')
    assert.equal(panelDemo.kind, 'private')
    assert.equal(panelDemo.tier, 3)
    assert.equal(panelDemo.panel, '/plugins/panel-demo/panel/')
  })

  it('executes stdio MCP plugin tools, HTTP MCP plugin tools, and injects Ark secrets', async () => {
    const r1 = await fetch(`${hubUrl}/api/tools/hello.greet/call`, {
      method: 'POST',
      headers: { ...YOU_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { name: 'Miracle' } }),
    })
    assert.equal(r1.status, 200)
    assert.deepEqual(await r1.json(), { result: { greeting: 'Hello, Miracle!' } })

    const r2 = await fetch(`${hubUrl}/api/tools/http-demo.ping/call`, {
      method: 'POST',
      headers: { ...YOU_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { msg: 'hi' } }),
    })
    assert.equal(r2.status, 200)
    assert.deepEqual(await r2.json(), { result: { pong: 'hi' } })

    const r3 = await fetch(`${hubUrl}/api/tools/panel-demo.secret_len/call`, {
      method: 'POST',
      headers: { ...YOU_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    })
    assert.equal(r3.status, 200)
    assert.deepEqual(await r3.json(), { result: { hasSecret: true } })
  })

  it('serves tier-3 plugin panel statically with tight CSP and blocks traversal', async () => {
    const res = await fetch(`${hubUrl}/plugins/panel-demo/panel/`, { headers: YOU_HEADERS })
    assert.equal(res.status, 200)
    const csp = res.headers.get('content-security-policy') ?? ''
    assert.ok(csp.includes("object-src 'none'"), `unexpected CSP: ${csp}`)
    assert.ok(csp.includes("frame-ancestors 'self'"), `unexpected CSP: ${csp}`)
    assert.ok((await res.text()).includes('Demo Panel'))

    const trav = await fetch(`${hubUrl}/plugins/panel-demo/panel/%2e%2e%2fplugin.yaml`, { headers: YOU_HEADERS })
    assert.equal(trav.status, 403)
  })

  it('disables and re-enables plugins, unregistering tools and appending Scroll events', async () => {
    const dis = await fetch(`${hubUrl}/api/plugins/hello/disable`, { method: 'POST', headers: YOU_HEADERS })
    assert.equal(dis.status, 200)
    const disBody: any = await dis.json()
    assert.equal(disBody.enabled, false)
    assert.equal(disBody.status, 'off')
    assert.deepEqual(disBody.tools, [])
    assert.equal(core.tools.get('hello.greet'), undefined)

    const en = await fetch(`${hubUrl}/api/plugins/hello/enable`, { method: 'POST', headers: YOU_HEADERS })
    assert.equal(en.status, 200)
    const enBody: any = await en.json()
    assert.equal(enBody.enabled, true)
    assert.equal(enBody.status, 'ok')
    assert.deepEqual(enBody.tools, ['hello.greet'])

    const coreDis = await fetch(`${hubUrl}/api/plugins/sigil/disable`, { method: 'POST', headers: YOU_HEADERS })
    assert.equal(coreDis.status, 400)

    const events = core.scroll.query({ type: 'plugin.*', limit: 20 }).map((e) => e.type)
    assert.ok(events.includes('plugin.disabled'))
    assert.ok(events.includes('plugin.enabled'))
  })

  it('restarts crashed stdio servers with backoff and emits plugin.down / plugin.recovered', async () => {
    // Crasher fails repeatedly and lands in status: down + Scroll plugin.down
    await fetch(`${hubUrl}/api/plugins/crasher/enable`, { method: 'POST', headers: YOU_HEADERS })
    await waitFor(async () => {
      const p = (await (await fetch(`${hubUrl}/api/plugins`, { headers: YOU_HEADERS })).json()).find((x: any) => x.id === 'crasher')
      return p?.status === 'down'
    }, 3000)
    const downEvents = core.scroll.query({ type: 'plugin.down', limit: 10 })
    assert.ok(downEvents.some((e) => e.data?.plugin === 'crasher'))

    // Flaky fails once then recovers -> status: ok + Scroll plugin.recovered
    await fetch(`${hubUrl}/api/plugins/flaky/enable`, { method: 'POST', headers: YOU_HEADERS })
    await waitFor(async () => {
      const p = (await (await fetch(`${hubUrl}/api/plugins`, { headers: YOU_HEADERS })).json()).find((x: any) => x.id === 'flaky')
      return p?.status === 'ok' && p.tools.includes('flaky.ok')
    }, 3000)
    const recEvents = core.scroll.query({ type: 'plugin.recovered', limit: 10 })
    assert.ok(recEvents.some((e) => e.data?.plugin === 'flaky'))

    // Cleanly disable both after test
    await fetch(`${hubUrl}/api/plugins/crasher/disable`, { method: 'POST', headers: YOU_HEADERS })
    await fetch(`${hubUrl}/api/plugins/flaky/disable`, { method: 'POST', headers: YOU_HEADERS })
  })

  it('manages Sigil agent tokens (you only) and enforces revocation', async () => {
    // Unauthenticated rejected
    assert.equal((await fetch(`${hubUrl}/api/sigil/tokens`)).status, 401)

    // Issue token as you
    const createRes = await fetch(`${hubUrl}/api/sigil/tokens`, {
      method: 'POST',
      headers: { ...YOU_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'bot-1', name: 'Test Bot' }),
    })
    assert.equal(createRes.status, 200)
    const { secret } = await createRes.json()
    assert.ok(typeof secret === 'string' && secret.startsWith('mir_'))

    // List tokens as you
    const listRes = await fetch(`${hubUrl}/api/sigil/tokens`, { headers: YOU_HEADERS })
    assert.equal(listRes.status, 200)
    const list: any[] = await listRes.json()
    assert.ok(list.some((t) => t.id === 'bot-1' && t.name === 'Test Bot' && !t.revoked && !('secret' in t)))

    // Agent token cannot manage tokens (403)
    const agentHeaders = { authorization: `Bearer ${secret}` }
    assert.equal((await fetch(`${hubUrl}/api/sigil/tokens`, { headers: agentHeaders })).status, 403)
    assert.equal(
      (await fetch(`${hubUrl}/api/sigil/tokens`, {
        method: 'POST',
        headers: { ...agentHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'evil', name: 'Evil' }),
      })).status,
      403,
    )

    // Agent token works on /api/me
    const meRes = await fetch(`${hubUrl}/api/me`, { headers: agentHeaders })
    assert.equal(meRes.status, 200)
    assert.equal((await meRes.json()).actor.kind, 'agent')

    // Revoke token -> 401 afterwards
    const delRes = await fetch(`${hubUrl}/api/sigil/tokens/bot-1`, { method: 'DELETE', headers: YOU_HEADERS })
    assert.equal(delRes.status, 200)
    assert.equal((await fetch(`${hubUrl}/api/me`, { headers: agentHeaders })).status, 401)
  })

  it('serves Hub MCP at POST /mcp with Sigil auth and enforces OYAU gating via SDK client', async () => {
    // Unauthenticated POST /mcp rejected by Sigil
    const unauth = await fetch(`${hubUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    assert.equal(unauth.status, 401)

    // Issue agent token for MCP client
    const { secret } = await (await fetch(`${hubUrl}/api/sigil/tokens`, {
      method: 'POST',
      headers: { ...YOU_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'mcp-agent', name: 'MCP Agent' }),
    })).json()

    // Connect SDK Client as agent
    const agentClient = new Client({ name: 'test-agent-client', version: '0.1.0' })
    const agentTransport = new StreamableHTTPClientTransport(new URL(`${hubUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    })
    await agentClient.connect(agentTransport)
    const listed = await agentClient.listTools()
    const toolNames = listed.tools.map((t) => t.name)
    assert.ok(toolNames.includes('hello.greet'))
    assert.ok(toolNames.includes('talent.status'))
    assert.ok(toolNames.includes('talent.stop'))
    assert.ok(toolNames.includes('test.dangerous'))

    // Agent can call non-gated tool
    const okCall: any = await agentClient.callTool({ name: 'hello.greet', arguments: { name: 'Agent' } })
    assert.ok(!okCall.isError)
    assert.ok(okCall.content[0].text.includes('Hello, Agent!'))

    // Agent can call talent.status & talent.models
    const tStatus: any = await agentClient.callTool({ name: 'talent.status', arguments: {} })
    assert.ok(!tStatus.isError)
    assert.ok(tStatus.content[0].text.includes('qwen4-test'))

    const tModels: any = await agentClient.callTool({ name: 'talent.models', arguments: { query: 'vision' } })
    assert.ok(!tModels.isError)
    assert.ok(tModels.content[0].text.includes('vision-profile'))

    // Agent CANNOT call gated tools (OYAU)
    const blocked1: any = await agentClient.callTool({ name: 'test.dangerous', arguments: { target: 'prod' } })
    assert.equal(blocked1.isError, true)
    assert.ok(blocked1.content[0].text.includes('only an owner may call it'))

    const blocked2: any = await agentClient.callTool({ name: 'talent.stop', arguments: {} })
    assert.equal(blocked2.isError, true)
    assert.ok(blocked2.content[0].text.includes('only an owner may call it'))

    await agentClient.close()

    // Connect SDK Client as `you` -> gated tools succeed, including talent.load_model & talent.stop
    const youClient = new Client({ name: 'test-you-client', version: '0.1.0' })
    const youTransport = new StreamableHTTPClientTransport(new URL(`${hubUrl}/mcp`), {
      requestInit: { headers: YOU_HEADERS },
    })
    await youClient.connect(youTransport)

    const allowed: any = await youClient.callTool({ name: 'test.dangerous', arguments: { target: 'sandbox' } })
    assert.ok(!allowed.isError)
    assert.ok(allowed.content[0].text.includes('sandbox'))

    const loadRes: any = await youClient.callTool({ name: 'talent.load_model', arguments: { profile: 'vision-profile' } })
    assert.ok(!loadRes.isError)
    assert.equal(mockHttp.state.actions.at(-1)?.action, 'llama.useProfile')

    const stopRes: any = await youClient.callTool({ name: 'talent.stop', arguments: {} })
    assert.ok(!stopRes.isError)
    assert.equal(mockHttp.state.actions.at(-1)?.action, 'llama.stop')

    await youClient.close()
  })

  it('reports host Watchtowers and plugin watch Watchtowers, plus nvidia-smi/tailscale parsers', async () => {
    const res = await fetch(`${hubUrl}/api/watchtowers`, { headers: YOU_HEADERS })
    assert.equal(res.status, 200)
    const tiles: any[] = await res.json()

    const byId = new Map(tiles.map((t) => [t.id, t]))
    for (const id of ['host.cpu', 'host.memory', 'host.disk', 'host.tailscale', 'host.uptime']) {
      const tile = byId.get(id)
      assert.ok(tile, `missing host tile ${id}`)
      assert.equal(tile.group, 'host')
      assert.ok(typeof tile.value === 'string' && tile.value.length > 0)
    }

    // Plugin watch entries
    assert.equal(byId.get('talent-health')?.status, 'ok')
    assert.equal(byId.get('talent-health')?.plugin, 'talent')
    assert.equal(byId.get('talent-bad')?.status, 'down')

    // Unit-test NVIDIA CSV parser
    const nvidia = parseNvidiaSmi('NVIDIA GeForce RTX 4090, 41, 18636, 24576, 62\n')
    assert.equal(nvidia.length, 1)
    assert.equal(nvidia[0].id, 'host.gpu')
    assert.equal(nvidia[0].value, '18.2 / 24 GB')
    assert.equal(nvidia[0].status, 'ok')
    assert.ok(nvidia[0].detail?.includes('41%') && nvidia[0].detail?.includes('62°C'))

    // Unit-test Tailscale parser
    const tsOk = parseTailscaleStatus(JSON.stringify({
      BackendState: 'Running',
      Self: { Online: true, DNSName: 'hubpc.example.ts.net.' },
      CurrentTailnet: { Name: 'example.ts.net' },
    }))
    assert.equal(tsOk.status, 'ok')
    assert.equal(tsOk.value, 'online')
    assert.equal(tsOk.detail, 'example.ts.net')

    const tsDown = parseTailscaleStatus(JSON.stringify({ BackendState: 'Stopped', Self: { Online: false } }))
    assert.equal(tsDown.status, 'down')

    assert.equal(formatUptime(90061), '1d 1h')
    assert.equal(formatUptime(3700), '1h 1m')
    assert.equal(formatUptime(125), '2m')
  })
})
