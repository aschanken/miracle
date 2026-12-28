// MCP Apps (SEP-1865) tests:
// - Plugin ui:// resource discovery (`PluginInfo.apps`), serving with tight CSP + `sandbox allow-scripts`
// - Parent-page bridge (`/plugins/_apphost.js`) + `POST /api/plugins/:id/apps/rpc` allowlist, foreign refusal, OYAU gating
// - Backward compatibility for legacy tier-3 `panel/` folders
// - Miracle Hub MCP (`POST /mcp`): `artifact.show` `_meta.ui.resourceUri`, `ui://miracle/artifact` resource, read-only pass
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import vm from 'node:vm'

// Set MIRACLE_DATA and MIRACLE_DEV BEFORE importing anything from server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-mcp-apps-test-'))
const dataDir = join(tmpRoot, 'data')
const pluginsDir = join(tmpRoot, 'plugins')
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')

const { makeCore } = await import('../server/core/core.ts')
const { requireActor, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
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

const OWNER_HEADERS = { 'tailscale-user-login': 'owner@example.ts.net' }
const MEMBER_HEADERS = { 'tailscale-user-login': 'member@example.ts.net' }
const sdkRoot = resolve('node_modules/@modelcontextprotocol/sdk/dist/esm').replace(/\\/g, '/')

describe('MCP Apps (plugin panels & Hub MCP artifact viewer)', () => {
  let hubUrl = ''
  let closeHub: () => Promise<void>
  let core: ReturnType<typeof makeCore>

  before(async () => {
    mkdirSync(join(pluginsDir, 'local'), { recursive: true })
    symlinkSync(resolve('node_modules'), join(pluginsDir, 'node_modules'), 'junction')

    // 1. Copy the real bundled plugins/hello (worked MCP App example: ui://hello/panel)
    cpSync(resolve('plugins/hello'), join(pluginsDir, 'hello'), { recursive: true })

    // 2. Second plugin ("other") with its own ui:// app, a non-ui:// secret resource, a regular tool, and a gated tool
    const otherDir = join(pluginsDir, 'local/other')
    mkdirSync(otherDir, { recursive: true })
    writeFileSync(
      join(otherDir, 'plugin.yaml'),
      `id: other
name: Other
description: Second plugin to test isolation and OYAU gating
tier: 3
gated:
  - wipe
mcp:
  command: node
  args: [server.mjs]
`,
    )
    writeFileSync(
      join(otherDir, 'server.mjs'),
      `import { Server } from '${sdkRoot}/server/index.js'
import { StdioServerTransport } from '${sdkRoot}/server/stdio.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '${sdkRoot}/types.js'

const s = new Server({ name: 'other', version: '0.1.0' }, { capabilities: { tools: {}, resources: {} } })

s.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'secret',
      description: 'Return other plugin secret value',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { resourceUri: 'ui://other/panel' } },
    },
    {
      name: 'wipe',
      description: 'Undoable gated tool on other plugin',
      inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
      annotations: { destructiveHint: true },
    },
  ],
}))

s.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === 'secret') {
    return { content: [{ type: 'text', text: JSON.stringify({ secret: 'other-only' }) }] }
  }
  if (req.params.name === 'wipe') {
    return { content: [{ type: 'text', text: JSON.stringify({ wiped: req.params.arguments?.target ?? 'all' }) }] }
  }
  return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] }
})

s.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: 'ui://other/panel',
      name: 'panel',
      mimeType: 'text/html;profile=mcp-app',
    },
    {
      uri: 'secret://other/token',
      name: 'token',
      mimeType: 'text/plain',
    },
  ],
}))

s.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri === 'ui://other/panel') {
    return { contents: [{ uri: 'ui://other/panel', mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><h1>Other App</h1>' }] }
  }
  if (req.params.uri === 'secret://other/token') {
    return { contents: [{ uri: 'secret://other/token', mimeType: 'text/plain', text: 'TOP-SECRET' }] }
  }
  throw new Error('not found')
})

await s.connect(new StdioServerTransport())
`,
    )

    // 3. Legacy tier-3 plugin with static panel/ folder and NO MCP Apps
    const legacyDir = join(pluginsDir, 'local/legacy-panel')
    mkdirSync(join(legacyDir, 'panel'), { recursive: true })
    writeFileSync(join(legacyDir, 'panel/index.html'), '<!doctype html><h1>Legacy Static Panel</h1>')
    writeFileSync(
      join(legacyDir, 'plugin.yaml'),
      `id: legacy-panel
name: Legacy Panel
description: Traditional tier-3 static panel without MCP Apps
tier: 3
panel: /plugins/legacy-panel/panel/
`,
    )

    const app = new Hono()
    core = makeCore(app)
    app.onError((err, c) => {
      const status = err instanceof ToolError ? err.status : 500
      return c.json({ error: err.message }, status as any)
    })
    app.use('/api/*', requireActor)
    app.use('/a/*', requireActor)
    app.use('/plugins/*', requireActor)

    registerEpiphany(core, { autoRenderCheck: false })
    await registerHost(core, { pluginsDir, backoffMs: [40, 80], stableMs: 500 })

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
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('discovers hello ui://hello/panel app and serves it with tight CSP + sandbox allow-scripts (never allow-same-origin)', async () => {
    const listRes = await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })
    assert.equal(listRes.status, 200)
    const plugins: any[] = await listRes.json()

    const hello = plugins.find((p) => p.id === 'hello')
    assert.ok(hello, 'hello plugin should be listed')
    assert.deepEqual(hello.apps, [
      { uri: 'ui://hello/panel', name: 'panel', tool: 'hello.greet' },
    ])

    // Non-ui:// resources (secret://other/token) must NOT appear in apps
    const other = plugins.find((p) => p.id === 'other')
    assert.deepEqual(other.apps, [
      { uri: 'ui://other/panel', name: 'panel', tool: 'other.secret' },
    ])

    // Serve hello's MCP App HTML
    const appRes = await fetch(`${hubUrl}/api/plugins/hello/apps/panel`, { headers: OWNER_HEADERS })
    assert.equal(appRes.status, 200)
    assert.ok((appRes.headers.get('content-type') ?? '').startsWith('text/html'))

    const csp = appRes.headers.get('content-security-policy') ?? ''
    assert.ok(csp.includes("default-src 'self'"), `missing default-src in CSP: ${csp}`)
    assert.ok(csp.includes("object-src 'none'"), `missing object-src in CSP: ${csp}`)
    assert.ok(csp.includes("base-uri 'none'"), `missing base-uri in CSP: ${csp}`)
    assert.ok(csp.includes("frame-ancestors 'self'"), `missing frame-ancestors in CSP: ${csp}`)
    assert.ok(csp.includes('sandbox allow-scripts'), `missing sandbox allow-scripts in CSP: ${csp}`)
    assert.ok(!csp.includes('allow-same-origin'), `CSP must never include allow-same-origin: ${csp}`)

    const html = await appRes.text()
    assert.ok(html.includes('ui/initialize'))
    assert.ok(html.includes('ui/notifications/initialized'))
    assert.ok(html.includes('tools/call'))

    // Unknown app name returns 404
    const missingRes = await fetch(`${hubUrl}/api/plugins/hello/apps/nope`, { headers: OWNER_HEADERS })
    assert.equal(missingRes.status, 404)
  })

  it('relays own tools/call and own ui:// resources/read via /api/plugins/:id/apps/rpc and refuses foreign tools, foreign resources, non-ui resources, unknown methods, and non-owner gated calls', async () => {
    const rpc = async (pluginId: string, body: unknown, headers: Record<string, string> = OWNER_HEADERS) => {
      const res = await fetch(`${hubUrl}/api/plugins/${pluginId}/apps/rpc`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: res.status, json: await res.json() as any }
    }

    // 1. Forward own tool by remote MCP name ('greet')
    const ownRemote = await rpc('hello', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'greet', arguments: { name: 'Ash' } },
    })
    assert.equal(ownRemote.status, 200)
    assert.equal(ownRemote.json.id, 1)
    assert.equal(ownRemote.json.error, undefined)
    assert.ok(ownRemote.json.result.content[0].text.includes('Hello, Ash!'))

    // 2. Forward own tool by full registered name ('hello.greet')
    const ownFull = await rpc('hello', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'hello.greet', arguments: { name: 'Miracle' } },
    })
    assert.equal(ownFull.status, 200)
    assert.equal(ownFull.json.error, undefined)
    assert.ok(ownFull.json.result.content[0].text.includes('Hello, Miracle!'))

    // Scroll logged the tool call
    const scrollEvents = core.scroll.query({ type: 'tool.called', limit: 10 })
    assert.ok(scrollEvents.some((e) => e.summary === 'hello.greet' && e.data?.via === 'mcp-app'))

    // 3. Forward own ui:// resource
    const ownRes = await rpc('hello', {
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'ui://hello/panel' },
    })
    assert.equal(ownRes.status, 200)
    assert.equal(ownRes.json.error, undefined)
    assert.equal(ownRes.json.result.contents[0].mimeType, 'text/html;profile=mcp-app')
    assert.ok(ownRes.json.result.contents[0].text.includes('<title>Hello</title>'))

    // 4. Refuse another plugin's tool (both full name and remote name, plus core/host tools)
    for (const foreignTool of ['other.secret', 'secret', 'host.reload', 'artifact.show']) {
      const denied = await rpc('hello', {
        jsonrpc: '2.0',
        id: `deny-${foreignTool}`,
        method: 'tools/call',
        params: { name: foreignTool, arguments: {} },
      })
      assert.equal(denied.status, 200)
      assert.equal(denied.json.result, undefined, `${foreignTool} must be refused`)
      assert.ok(denied.json.error && denied.json.error.code < 0, `${foreignTool} must return JSON-RPC error`)
    }

    // 5. Refuse foreign ui:// resource and non-ui:// resources (even on the plugin that owns it)
    const foreignUi = await rpc('hello', {
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: 'ui://other/panel' },
    })
    assert.equal(foreignUi.json.result, undefined)
    assert.ok(foreignUi.json.error && foreignUi.json.error.code < 0)

    const hubUi = await rpc('hello', {
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/read',
      params: { uri: 'ui://miracle/artifact' },
    })
    assert.equal(hubUi.json.result, undefined)
    assert.ok(hubUi.json.error && hubUi.json.error.code < 0)

    const nonUiOwn = await rpc('other', {
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/read',
      params: { uri: 'secret://other/token' },
    })
    assert.equal(nonUiOwn.json.result, undefined)
    assert.ok(nonUiOwn.json.error && nonUiOwn.json.error.code < 0)

    // 6. Refuse any method other than tools/call and resources/read
    for (const method of ['tools/list', 'resources/list', 'sampling/createMessage', 'prompts/get']) {
      const badMethod = await rpc('hello', { jsonrpc: '2.0', id: method, method, params: {} })
      assert.equal(badMethod.json.result, undefined)
      assert.equal(badMethod.json.error.code, -32601)
    }

    // 7. OYAU gating: member refused on gated tool, owner allowed
    const memberGated = await rpc(
      'other',
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'wipe', arguments: { target: 'cache' } } },
      MEMBER_HEADERS,
    )
    assert.equal(memberGated.json.result, undefined)
    assert.equal(memberGated.json.error.code, -32003)

    const ownerGated = await rpc(
      'other',
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'wipe', arguments: { target: 'cache' } } },
      OWNER_HEADERS,
    )
    assert.equal(ownerGated.json.error, undefined)
    assert.ok(ownerGated.json.result.content[0].text.includes('cache'))
  })

  it('serves /plugins/_apphost.js and runs the SEP-1865 handshake + RPC relay end-to-end', async () => {
    // Unauthenticated rejected
    assert.equal((await fetch(`${hubUrl}/plugins/_apphost.js`)).status, 401)

    const res = await fetch(`${hubUrl}/plugins/_apphost.js`, { headers: OWNER_HEADERS })
    assert.equal(res.status, 200)
    assert.ok((res.headers.get('content-type') ?? '').includes('javascript'))
    const script = await res.text()
    assert.ok(script.includes('ui/initialize'))
    assert.ok(script.includes('ui/notifications/initialized'))
    assert.ok(script.includes('ui/notifications/tool-result'))
    assert.ok(script.includes('/apps/rpc'))

    // Execute _apphost.js in a sandboxed VM context wired to the real hub
    const listeners: ((ev: any) => void)[] = []
    const postedToIframe: any[] = []
    const fakeIframeWindow = {
      postMessage(data: any, targetOrigin: string) {
        assert.equal(targetOrigin, '*')
        postedToIframe.push(data)
      },
    }
    const sandbox: any = {
      window: {
        addEventListener(type: string, fn: (ev: any) => void) {
          if (type === 'message') listeners.push(fn)
        },
        removeEventListener(type: string, fn: (ev: any) => void) {
          const i = listeners.indexOf(fn)
          if (i >= 0) listeners.splice(i, 1)
        },
      },
      navigator: { language: 'en-US' },
      fetch: (path: string, init: any) =>
        fetch(`${hubUrl}${path}`, {
          ...init,
          headers: { ...(init?.headers ?? {}), ...OWNER_HEADERS },
        }),
    }
    vm.runInNewContext(script, sandbox)
    assert.equal(typeof sandbox.window.MiracleAppHost?.mount, 'function')

    let readyFired = false
    const ctrl = sandbox.window.MiracleAppHost.mount(
      { contentWindow: fakeIframeWindow },
      {
        pluginId: 'hello',
        theme: 'dark',
        toolInput: { name: 'World' },
        toolResult: { content: [{ type: 'text', text: '{"greeting":"Hello, World!"}' }] },
        onReady: () => { readyFired = true },
      },
    )

    // 1. Guest sends ui/initialize -> host responds with protocolVersion + hostCapabilities + hostContext
    listeners[0]({
      source: fakeIframeWindow,
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'ui/initialize',
        params: { protocolVersion: '2026-01-26', appInfo: { name: 'hello-panel', version: '0.1.0' }, appCapabilities: {} },
      },
    })
    assert.equal(postedToIframe.length, 1)
    assert.equal(postedToIframe[0].id, 1)
    assert.equal(postedToIframe[0].result.protocolVersion, '2026-01-26')
    assert.equal(postedToIframe[0].result.hostInfo.name, 'Miracle')
    assert.equal(postedToIframe[0].result.hostContext.theme, 'dark')

    // 2. Guest sends ui/notifications/initialized -> host flushes tool-input and tool-result
    listeners[0]({
      source: fakeIframeWindow,
      data: { jsonrpc: '2.0', method: 'ui/notifications/initialized' },
    })
    assert.equal(readyFired, true)
    assert.equal(postedToIframe[1].method, 'ui/notifications/tool-input')
    assert.deepEqual(postedToIframe[1].params.arguments, { name: 'World' })
    assert.equal(postedToIframe[2].method, 'ui/notifications/tool-result')

    // 3. Guest sends tools/call -> relayed to live POST /api/plugins/hello/apps/rpc
    listeners[0]({
      source: fakeIframeWindow,
      data: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'greet', arguments: { name: 'Bridge' } } },
    })
    const deadline = Date.now() + 2000
    while (postedToIframe.length < 4 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.equal(postedToIframe[3].id, 2)
    assert.ok(postedToIframe[3].result.content[0].text.includes('Hello, Bridge!'))

    // 4. Guest sends unsupported method -> refused locally with -32601
    listeners[0]({
      source: fakeIframeWindow,
      data: { jsonrpc: '2.0', id: 3, method: 'sampling/createMessage', params: {} },
    })
    assert.equal(postedToIframe[4].id, 3)
    assert.equal(postedToIframe[4].error.code, -32601)

    ctrl.dispose()
    assert.equal(listeners.length, 0)
  })

  it('keeps legacy tier-3 panel/ plugins working unchanged', async () => {
    const listRes = await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })
    const plugins: any[] = await listRes.json()
    const legacy = plugins.find((p) => p.id === 'legacy-panel')
    assert.ok(legacy)
    assert.equal(legacy.tier, 3)
    assert.equal(legacy.panel, '/plugins/legacy-panel/panel/')
    assert.equal(legacy.apps, undefined)

    const panelRes = await fetch(`${hubUrl}/plugins/legacy-panel/panel/`, { headers: OWNER_HEADERS })
    assert.equal(panelRes.status, 200)
    const csp = panelRes.headers.get('content-security-policy') ?? ''
    assert.ok(csp.includes("object-src 'none'"))
    assert.ok(csp.includes("frame-ancestors 'self'"))
    assert.ok((await panelRes.text()).includes('Legacy Static Panel'))
  })

  it('exposes artifact.show with _meta.ui.resourceUri and ui://miracle/artifact on Hub MCP, using a read-only artifact pass', async () => {
    // Create an Epiphany artifact with write capabilities so we can prove the pass is strictly read-only
    const createRes = await fetch(`${hubUrl}/api/artifacts`, {
      method: 'POST',
      headers: { ...OWNER_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Status Board',
        scope: 'global',
        capabilities: ['store', 'submit'],
        html: '<!doctype html><html><body><h1>Live Status Board</h1></body></html>',
      }),
    })
    assert.equal(createRes.status, 201)
    const artifact: any = await createRes.json()

    // Even if the owner first opens the artifact (minting an owner pass), artifact.show must still mint a read-only pass
    const ownerOpen = await fetch(`${hubUrl}/a/${artifact.id}/`, { headers: OWNER_HEADERS })
    assert.equal(ownerOpen.status, 200)

    // Issue an agent token (like Claude Desktop connecting to Miracle's Hub MCP)
    const tokenRes = await fetch(`${hubUrl}/api/sigil/tokens`, {
      method: 'POST',
      headers: { ...OWNER_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'claude-desktop', name: 'Claude Desktop' }),
    })
    assert.equal(tokenRes.status, 200)
    const { secret } = await tokenRes.json() as any

    const mcpClient = new Client({ name: 'claude-desktop-test', version: '0.1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`${hubUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    })
    await mcpClient.connect(transport)

    try {
      // 1. artifact.show is listed with _meta.ui.resourceUri === 'ui://miracle/artifact'
      const listedTools = await mcpClient.listTools()
      const showTool: any = listedTools.tools.find((t) => t.name === 'artifact.show')
      assert.ok(showTool, 'artifact.show should be listed on Hub MCP')
      assert.equal(showTool._meta?.ui?.resourceUri, 'ui://miracle/artifact')
      assert.equal(showTool.annotations?.readOnlyHint, true)

      // 2. ui://miracle/artifact is listed and readable with mimeType text/html;profile=mcp-app
      const listedResources = await mcpClient.listResources()
      const viewerRes = listedResources.resources.find((r) => r.uri === 'ui://miracle/artifact')
      assert.ok(viewerRes, 'ui://miracle/artifact resource should be listed')
      assert.equal(viewerRes.mimeType, 'text/html;profile=mcp-app')

      const readViewer: any = await mcpClient.readResource({ uri: 'ui://miracle/artifact' })
      assert.equal(readViewer.contents[0].mimeType, 'text/html;profile=mcp-app')
      const viewerHtml: string = readViewer.contents[0].text
      assert.ok(viewerHtml.includes('ui/initialize'))
      assert.ok(viewerHtml.includes('ui/notifications/tool-result'))
      assert.ok(viewerHtml.includes('sandbox="allow-scripts"'))
      assert.ok(!viewerHtml.includes('allow-same-origin'))

      // Unknown resource rejected
      await assert.rejects(() => mcpClient.readResource({ uri: 'ui://miracle/nonexistent' }))

      // 3. Call artifact.show -> returns read-only artifact pass URL
      const callRes: any = await mcpClient.callTool({ name: 'artifact.show', arguments: { id: artifact.id } })
      assert.ok(!callRes.isError)
      const shown = callRes.structuredContent ?? JSON.parse(callRes.content[0].text)
      assert.equal(shown.id, artifact.id)
      assert.equal(shown.title, 'Status Board')
      assert.equal(shown.version, 1)
      assert.equal(shown.readOnly, true)
      assert.ok(typeof shown.pass === 'string' && shown.pass.length >= 20)
      assert.ok(shown.url.startsWith(`${hubUrl}/a/${artifact.id}/~${shown.pass}/index.html`))

      // 4. Artifact pass fetches the artifact HTML with NO owner cookie and NO auth header
      const pageRes = await fetch(shown.url)
      assert.equal(pageRes.status, 200)
      const pageHtml = await pageRes.text()
      assert.ok(pageHtml.includes('Live Status Board'))

      // 5. Read-only enforcement: writes using that pass are refused (403), and other hub routes reject it (401)
      const storeWrite = await fetch(`${hubUrl}/api/artifacts/${artifact.id}/store/foo?t=${encodeURIComponent(shown.pass)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: 'nope' }),
      })
      assert.equal(storeWrite.status, 403)

      const submitWrite = await fetch(`${hubUrl}/api/artifacts/${artifact.id}/submit?t=${encodeURIComponent(shown.pass)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: { answer: 'nope' } }),
      })
      assert.equal(submitWrite.status, 403)

      const storeRead = await fetch(`${hubUrl}/api/artifacts/${artifact.id}/store?t=${encodeURIComponent(shown.pass)}`)
      assert.equal(storeRead.status, 200)

      const otherRoute = await fetch(`${hubUrl}/api/plugins?t=${encodeURIComponent(shown.pass)}`)
      assert.equal(otherRoute.status, 401)
    } finally {
      await mcpClient.close()
    }
  })
})
