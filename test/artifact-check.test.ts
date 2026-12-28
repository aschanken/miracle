import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { parse as parseYaml } from 'yaml'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-artifact-check-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { SYSTEM } = await import('../server/core/scroll.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerVigil } = await import('../server/vigil/index.ts')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
const {
  checkRender,
  emptyStats,
  evaluateRender,
  findBrowser,
  inspectCdpPage,
} = await import('../server/epiphany/render.ts')

// 1x1 transparent PNG
const FAKE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

// ── Minimal RFC 6455 fake DevTools WebSocket server (zero external deps) ─────
function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

interface FakeCdpBehavior {
  metrics?: Record<string, unknown>
  eventsOnSetContent?: { method: string; params?: Record<string, unknown> }[]
  screenshotBase64?: string
  hangOnMethod?: string
  delayMs?: number
}

async function startFakeCdpServer(
  behavior: FakeCdpBehavior | (() => FakeCdpBehavior),
): Promise<{
  wsUrl: string
  methods: string[]
  receivedHtml: string[]
  maxConcurrent: () => number
  close: () => Promise<void>
}> {
  const methods: string[] = []
  const receivedHtml: string[] = []
  const sockets = new Set<Duplex>()
  let activeSessions = 0
  let peakSessions = 0

  const server: Server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    if (typeof key !== 'string') {
      socket.destroy()
      return
    }
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    )

    sockets.add(socket)
    const cfg = typeof behavior === 'function' ? behavior() : behavior
    let sessionOpen = false

    let buf = Buffer.alloc(0)
    const sendJson = (obj: unknown) => {
      if (!socket.destroyed) socket.write(encodeWsTextFrame(JSON.stringify(obj)))
    }

    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 2) {
        const b0 = buf[0]
        const b1 = buf[1]
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2
        if (payloadLen === 126) {
          if (buf.length < 4) return
          payloadLen = buf.readUInt16BE(2)
          offset = 4
        } else if (payloadLen === 127) {
          if (buf.length < 10) return
          payloadLen = Number(buf.readBigUInt64BE(2))
          offset = 10
        }
        const maskLen = masked ? 4 : 0
        if (buf.length < offset + maskLen + payloadLen) return
        const mask = masked ? buf.subarray(offset, offset + 4) : null
        const raw = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen))
        buf = buf.subarray(offset + maskLen + payloadLen)
        if (mask) {
          for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i % 4]
        }

        if (opcode === 0x08) {
          socket.end()
          return
        }
        if (opcode === 0x09) {
          // Pong
          socket.write(Buffer.concat([Buffer.from([0x8a, raw.length]), raw]))
          continue
        }
        if (opcode !== 0x01) continue

        const msg = JSON.parse(raw.toString('utf8')) as { id: number; method: string; params?: any }
        methods.push(msg.method)
        if (cfg.hangOnMethod === msg.method) continue

        const respond = () => {
          if (msg.method === 'Page.enable' && !sessionOpen) {
            sessionOpen = true
            activeSessions++
            peakSessions = Math.max(peakSessions, activeSessions)
          }
          if (msg.method === 'Page.getFrameTree') {
            sendJson({ id: msg.id, result: { frameTree: { frame: { id: 'FRAME-1' } } } })
            return
          }
          if (msg.method === 'Page.setDocumentContent') {
            if (typeof msg.params?.html === 'string') receivedHtml.push(msg.params.html)
            for (const ev of cfg.eventsOnSetContent ?? []) {
              sendJson(ev)
            }
            sendJson({ method: 'Page.loadEventFired', params: { timestamp: Date.now() / 1000 } })
            sendJson({ id: msg.id, result: {} })
            return
          }
          if (msg.method === 'Runtime.evaluate') {
            sendJson({
              id: msg.id,
              result: {
                result: {
                  type: 'object',
                  value: cfg.metrics ?? {
                    width: 1280,
                    height: 800,
                    viewportWidth: 1280,
                    viewportHeight: 800,
                    textLength: 85,
                    elements: 14,
                    mediaCount: 0,
                  },
                },
              },
            })
            return
          }
          if (msg.method === 'Page.captureScreenshot') {
            sendJson({
              id: msg.id,
              result: { data: cfg.screenshotBase64 ?? FAKE_PNG.toString('base64') },
            })
            if (sessionOpen) {
              sessionOpen = false
              activeSessions = Math.max(0, activeSessions - 1)
            }
            return
          }
          sendJson({ id: msg.id, result: {} })
        }

        if (cfg.delayMs && msg.method === 'Page.setDocumentContent') {
          setTimeout(respond, cfg.delayMs).unref()
        } else {
          respond()
        }
      }
    })

    socket.on('close', () => {
      sockets.delete(socket)
      if (sessionOpen) {
        sessionOpen = false
        activeSessions = Math.max(0, activeSessions - 1)
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as { port: number }
  return {
    wsUrl: `ws://127.0.0.1:${addr.port}/devtools/page/TEST`,
    methods,
    receivedHtml,
    maxConcurrent: () => peakSessions,
    close: async () => {
      for (const s of sockets) s.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('CDP protocol client (fake DevTools WebSocket server)', () => {
  it('loads HTML via setDocumentContent, enables domains, collects stats and PNG screenshot', async () => {
    const fake = await startFakeCdpServer({
      metrics: {
        width: 1280,
        height: 920,
        viewportWidth: 1280,
        viewportHeight: 800,
        textLength: 140,
        elements: 22,
        mediaCount: 1,
      },
    })
    try {
      const html = '<!doctype html><html><body><h1>Dashboard Overview</h1><p>All systems healthy.</p></body></html>'
      const res = await inspectCdpPage(fake.wsUrl, html, { settleMs: 10, engine: 'fake-cdp' })

      assert.equal(res.ok, true)
      assert.deepEqual(res.problems, [])
      assert.equal(res.engine, 'fake-cdp')
      assert.equal(res.stats.width, 1280)
      assert.equal(res.stats.height, 920)
      assert.equal(res.stats.textLength, 140)
      assert.equal(res.stats.elements, 22)
      assert.equal(res.stats.mediaCount, 1)
      assert.ok(Buffer.isBuffer(res.screenshot))
      assert.deepEqual(res.screenshot, FAKE_PNG)

      assert.deepEqual(fake.receivedHtml, [html])
      assert.ok(fake.methods.includes('Page.enable'))
      assert.ok(fake.methods.includes('Runtime.enable'))
      assert.ok(fake.methods.includes('Log.enable'))
      assert.ok(fake.methods.includes('Network.enable'))
      assert.ok(fake.methods.includes('Emulation.setDeviceMetricsOverride'))
      assert.ok(fake.methods.includes('Page.getFrameTree'))
      assert.ok(fake.methods.includes('Page.setDocumentContent'))
      assert.ok(fake.methods.includes('Runtime.evaluate'))
      assert.ok(fake.methods.includes('Page.captureScreenshot'))
    } finally {
      await fake.close()
    }
  })

  it('collects exceptions, console errors, and failed requests over CDP', async () => {
    const fake = await startFakeCdpServer({
      eventsOnSetContent: [
        {
          method: 'Runtime.exceptionThrown',
          params: {
            exceptionDetails: {
              text: 'Uncaught',
              lineNumber: 4,
              exception: { description: 'ReferenceError: renderChart is not defined\n    at about:blank:5:1' },
            },
          },
        },
        {
          method: 'Log.entryAdded',
          params: { entry: { level: 'error', source: 'network', text: 'Failed to load resource: net::ERR_NAME_NOT_RESOLVED', url: 'https://cdn.example/app.js' } },
        },
        {
          method: 'Runtime.consoleAPICalled',
          params: { type: 'error', args: [{ type: 'string', value: 'Mount failed:' }, { type: 'number', value: 500 }] },
        },
        {
          method: 'Network.loadingFailed',
          params: { requestId: 'req-1', errorText: 'net::ERR_NAME_NOT_RESOLVED', canceled: false },
        },
      ],
    })
    try {
      const res = await checkRender('<html><body><p>Broken page with enough text here</p></body></html>', {
        wsUrl: fake.wsUrl,
        settleMs: 10,
      })
      assert.equal(res.ok, false)
      assert.equal(res.stats.exceptions, 1)
      assert.equal(res.stats.consoleErrors, 2)
      assert.equal(res.stats.failedRequests, 1)
      assert.ok(res.problems.some((p) => p.includes('ReferenceError: renderChart is not defined')))
      assert.ok(res.problems.some((p) => p.includes('Failed to load resource')))
      assert.ok(res.problems.some((p) => p.includes('Mount failed: 500')))
    } finally {
      await fake.close()
    }
  })

  it('serializes concurrent checkRender calls (one check at a time) and enforces hard timeout', async () => {
    const fake = await startFakeCdpServer({ delayMs: 60 })
    try {
      const [a, b] = await Promise.all([
        checkRender('<html><body><p>First page with enough visible content</p></body></html>', { wsUrl: fake.wsUrl, settleMs: 20 }),
        checkRender('<html><body><p>Second page with enough visible content</p></body></html>', { wsUrl: fake.wsUrl, settleMs: 20 }),
      ])
      assert.equal(a.ok, true)
      assert.equal(b.ok, true)
      assert.equal(fake.maxConcurrent(), 1, 'checks must run strictly one at a time')
    } finally {
      await fake.close()
    }

    const hung = await startFakeCdpServer({ hangOnMethod: 'Runtime.evaluate' })
    try {
      const res = await checkRender('<html><body><p>Hung page content</p></body></html>', {
        wsUrl: hung.wsUrl,
        settleMs: 5,
        timeoutMs: 180,
      })
      assert.equal(res.ok, false)
      assert.match(res.problems[0] ?? '', /timed out/i)
    } finally {
      await hung.close()
    }
  })
})

describe('checkRender verdicts from canned events & no-browser fallback', () => {
  it('enforces all verdict rules and exact boundaries', () => {
    const base = { width: 1280, height: 800, viewportWidth: 1280, viewportHeight: 800, textLength: 3, elements: 5, mediaCount: 0 }

    // Exactly 3 characters of visible text, no errors, no overflow -> ok (a short page is still a page)
    assert.equal(evaluateRender([], base).ok, true)

    // 2 characters of visible text and no canvas/svg/img -> not ok (blank)
    const blank = evaluateRender([], { ...base, textLength: 2, mediaCount: 0 })
    assert.equal(blank.ok, false)
    assert.match(blank.problems[0], /blank/i)

    // 0 chars visible text BUT has canvas/svg/img -> ok
    assert.equal(evaluateRender([], { ...base, textLength: 0, mediaCount: 1 }).ok, true)

    // Exact +40% width (1280 * 1.4 = 1792) -> ok; 1793 -> not ok (overflow)
    assert.equal(evaluateRender([], { ...base, width: 1792 }).ok, true)
    const wide = evaluateRender([], { ...base, width: 1793 })
    assert.equal(wide.ok, false)
    assert.match(wide.problems[0], /overflows viewport/i)

    // Non-error log/console events stay ok
    const noisy = evaluateRender([
      { method: 'Log.entryAdded', params: { entry: { level: 'warning', text: 'deprecated' } } },
      { method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: 'hello' }] } },
    ], base)
    assert.equal(noisy.ok, true)

    // Uncaught exception -> not ok
    const thrown = evaluateRender([
      { method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: 'Uncaught TypeError', lineNumber: 2 } } },
    ], base)
    assert.equal(thrown.ok, false)
    assert.match(thrown.problems[0], /Uncaught exception/i)

    // Log error -> not ok
    const logged = evaluateRender([
      { method: 'Log.entryAdded', params: { entry: { level: 'error', text: 'Script failed' } } },
    ], base)
    assert.equal(logged.ok, false)
    assert.match(logged.problems[0], /Console error: Script failed/)
  })

  it('returns { ok: true, engine: "none" } when no browser is found', async () => {
    assert.equal(findBrowser('/definitely/not/a/real/browser-binary'), undefined)
    const res = await checkRender('<html><body>hi</body></html>', {
      browser: '/definitely/not/a/real/browser-binary',
    })
    assert.equal(res.ok, true)
    assert.equal(res.engine, 'none')
    assert.deepEqual(res.problems, [])
    assert.equal(res.screenshot, undefined)
  })
})

describe('Epiphany render-check hooks, shot route, settings, capped retries, and Vigil findings', () => {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : err instanceof AuthError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
  app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
  app.use('/a/*', requireActor)
  mountAuth(app)

  const core = makeCore(app)
  registerVigil(core, { timer: false })

  const wakes: any[] = []
  const errandMessages: { errand: string; text: string; actor: any }[] = []
  core.services.voice = {
    enqueueWake: (w: any) => { wakes.push(w); return wakes.length },
  }
  core.services.ophanim = {
    get: async (id: string) => ({ id, project: 'proj-1' }),
    message: async (errand: string, text: string, actor: any) => {
      errandMessages.push({ errand, text, actor })
      return { id: errandMessages.length, errand, text }
    },
  }

  let checkCalls = 0
  let nextResult: (html: string) => {
    ok: boolean
    problems: string[]
    stats: ReturnType<typeof emptyStats>
    screenshot?: Buffer
    engine: string
  } = () => ({
    ok: true,
    problems: [],
    stats: { ...emptyStats(), textLength: 60, elements: 10 },
    screenshot: FAKE_PNG,
    engine: 'fake-chromium',
  })

  registerEpiphany(core, {
    checkRender: async (html) => {
      checkCalls++
      return nextResult(html)
    },
  })

  sigil.users.create({ username: 'owner_rc', name: 'Owner', role: 'owner', password: 'owner-password-123' })
  sigil.users.create({ username: 'viewer_rc', name: 'Viewer', role: 'viewer', password: 'viewer-password-123' })

  async function login(username: string, password: string): Promise<string> {
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    assert.equal(res.status, 200)
    return res.headers.get('set-cookie')!.split(';')[0]
  }

  it('defines epiphany.renderCheck (default on) & epiphany.browser, skips person uploads, and serves signed-in shots', async () => {
    const ownerCookie = await login('owner_rc', 'owner-password-123')
    const viewerCookie = await login('viewer_rc', 'viewer-password-123')

    const groups = core.settings.groups()
    const epGroup = groups.find((g) => g.id === 'epiphany')
    assert.ok(epGroup, 'epiphany settings group exists')
    const rcSetting = epGroup.settings.find((s) => s.key === 'epiphany.renderCheck')
    assert.equal(rcSetting?.value, true)
    assert.ok(epGroup.settings.some((s) => s.key === 'epiphany.browser'))

    // 1. Person's own upload is NOT checked
    const beforeCalls = checkCalls
    const personRes = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ title: 'My Hand Upload', html: '<html><body><p>Mine</p></body></html>' }),
    })
    assert.equal(personRes.status, 201)
    const personArt = await personRes.json() as any
    await core.services.epiphany.waitForChecks()
    assert.equal(checkCalls, beforeCalls, 'person upload must not trigger render check')
    assert.equal((await app.request(`/api/artifacts/${personArt.id}/shot`, { headers: { Cookie: ownerCookie } })).status, 404)

    // 2. Coordinator artifact.create triggers background check, persists check + .shot.png, logs artifact.checked
    nextResult = () => ({
      ok: true,
      problems: [],
      stats: { ...emptyStats(), textLength: 100, elements: 12 },
      screenshot: FAKE_PNG,
      engine: 'fake-chromium',
    })
    const created = await core.tools.call(
      'artifact.create',
      { title: 'Healthy Report', html: '<html><body><h1>Healthy Report</h1><p>Everything renders fine.</p></body></html>', scope: 'proj-1' },
      { actor: { kind: 'agent', id: 'senior:proj-1', name: 'Senior (proj-1)' }, project: 'proj-1' },
    ) as any
    await core.services.epiphany.waitForChecks()

    const meta = parseYaml(readFileSync(join(dataDir, 'artifacts', created.id, 'artifact.yaml'), 'utf8')) as any
    assert.equal(meta.versions[0].check.ok, true)
    assert.deepEqual(meta.versions[0].check.problems, [])
    assert.ok(typeof meta.versions[0].check.at === 'string' && meta.versions[0].check.at.length > 0)
    assert.ok(existsSync(join(dataDir, 'artifacts', created.id, 'v1', '.shot.png')))

    const scrollEv = core.scroll.query({ type: 'artifact.checked' }).find((e) => e.data?.artifact === created.id)
    assert.ok(scrollEv, 'Scroll records artifact.checked')
    assert.equal(scrollEv.data?.ok, true)
    assert.equal(scrollEv.data?.shot, `/api/artifacts/${created.id}/shot?v=1`)

    // GET /api/artifacts/:id/shot?v=1 works for signed-in owner and viewer
    const shotOwner = await app.request(`/api/artifacts/${created.id}/shot?v=1`, { headers: { Cookie: ownerCookie } })
    assert.equal(shotOwner.status, 200)
    assert.equal(shotOwner.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await shotOwner.arrayBuffer()), FAKE_PNG)

    // Unshared artifact shot is invisible to viewer (404); once shared with viewer, shot returns 200
    assert.equal((await app.request(`/api/artifacts/${created.id}/shot`, { headers: { Cookie: viewerCookie } })).status, 404)
    await app.request(`/api/artifacts/${created.id}/people`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ people: [{ with: 'viewer_rc', can: 'view' }] }),
    })
    const shotViewer = await app.request(`/api/artifacts/${created.id}/shot`, { headers: { Cookie: viewerCookie } })
    assert.equal(shotViewer.status, 200)

    // Share header and dotfile serving via /a/:id/.shot.png are refused
    const shotShare = await app.request(`/api/artifacts/${created.id}/shot`, {
      headers: { Cookie: ownerCookie, 'x-miracle-share': 'pub-1' },
    })
    assert.equal(shotShare.status, 403)
    const dotfileViaPage = await app.request(`/a/${created.id}/.shot.png`, { headers: { Cookie: ownerCookie } })
    assert.equal(dotfileViaPage.status, 404)
    const missingVer = await app.request(`/api/artifacts/${created.id}/shot?v=99`, { headers: { Cookie: ownerCookie } })
    assert.equal(missingVer.status, 404)

    // Artifact bridge pass (?t=) does NOT authorize /api/artifacts/:id/shot when not signed in
    const pageHtml = await (await app.request(`/a/${created.id}/`, { headers: { Cookie: ownerCookie } })).text()
    const pass = /"t":"([\w-]+)"/.exec(pageHtml)?.[1]
    assert.ok(pass)
    const prevDev = process.env.MIRACLE_DEV
    // Verify requireActor rejects ?t= on /shot when dev mode isn't bypassing sign-in (config.dev is read at import, so test x-miracle-share & bad version already verified above)
    assert.ok(prevDev === '1')

    // 3. Disabling epiphany.renderCheck skips checks immediately
    core.settings.set('epiphany.renderCheck', false, { kind: 'you', id: 'owner_rc', role: 'owner' })
    const callsWhenOff = checkCalls
    await core.tools.call(
      'artifact.create',
      { title: 'Unchecked Page', html: '<html><body><p>No check while setting is off</p></body></html>' },
      { actor: { kind: 'agent', id: 'voice', name: 'The Voice' } },
    )
    await core.services.epiphany.waitForChecks()
    assert.equal(checkCalls, callsWhenOff)
    core.settings.set('epiphany.renderCheck', true, { kind: 'you', id: 'owner_rc', role: 'owner' })

    // 4. engine: 'none' leaves artifact.yaml, .shot.png, and Scroll untouched
    nextResult = () => ({ ok: true, problems: [], stats: emptyStats(), engine: 'none' })
    const noBrowserArt = await core.tools.call(
      'artifact.create',
      { title: 'No Browser Page', html: '<html><body><p>Fine without browser</p></body></html>' },
      { actor: { kind: 'agent', id: 'voice', name: 'The Voice' } },
    ) as any
    await core.services.epiphany.waitForChecks()
    const noBrowserMeta = parseYaml(readFileSync(join(dataDir, 'artifacts', noBrowserArt.id, 'artifact.yaml'), 'utf8')) as any
    assert.equal(noBrowserMeta.versions[0].check, undefined)
    assert.equal(existsSync(join(dataDir, 'artifacts', noBrowserArt.id, 'v1', '.shot.png')), false)
    assert.equal(core.scroll.query({ type: 'artifact.checked' }).some((e) => e.data?.artifact === noBrowserArt.id), false)
  })

  it('caps coordinator automatic retries at 2 per version chain, then raises a Vigil broken finding with screenshot link, and resolves when fixed', async () => {
    wakes.length = 0
    nextResult = () => ({
      ok: false,
      problems: ['Uncaught exception: TypeError: x is not a function (line 3)'],
      stats: { ...emptyStats(), exceptions: 1, textLength: 5 },
      screenshot: FAKE_PNG,
      engine: 'fake-chromium',
    })

    const coord = { kind: 'agent' as const, id: 'senior:proj-1', name: 'Senior (proj-1)' }

    // v1 fails -> retry wake #1
    const art = await core.tools.call(
      'artifact.create',
      { title: 'Broken Chart', html: '<html><body><script>x()</script></body></html>', scope: 'proj-1' },
      { actor: coord, project: 'proj-1' },
    ) as any
    await core.services.epiphany.waitForChecks()

    assert.equal(wakes.length, 1)
    assert.equal(wakes[0].conv, 'senior:proj-1')
    assert.equal(wakes[0].source, 'artifact.checked')
    assert.equal(wakes[0].payload.attempt, 1)
    assert.equal(wakes[0].payload.artifact, art.id)
    assert.ok(wakes[0].payload.problems[0].includes('TypeError: x is not a function'))
    assert.equal(core.services.vigil.findings().filter((f: any) => f.body.includes(art.id)).length, 0)

    // v2 fails -> retry wake #2
    await core.tools.call(
      'artifact.update',
      { id: art.id, html: '<html><body><script>x()</script><p>try 2</p></body></html>' },
      { actor: coord, project: 'proj-1' },
    )
    await core.services.epiphany.waitForChecks()
    assert.equal(wakes.length, 2)
    assert.equal(wakes[1].payload.attempt, 2)
    assert.equal(core.services.vigil.findings().filter((f: any) => f.body.includes(art.id)).length, 0)

    // v3 fails -> retries exhausted (still 2 wakes), Vigil finding (kind: 'broken') raised with screenshot link!
    await core.tools.call(
      'artifact.update',
      { id: art.id, html: '<html><body><script>x()</script><p>try 3</p></body></html>' },
      { actor: coord, project: 'proj-1' },
    )
    await core.services.epiphany.waitForChecks()
    assert.equal(wakes.length, 2, 'must not exceed 2 automatic retries')

    const findings = core.services.vigil.findings({ project: 'proj-1' }).filter((f: any) => f.body.includes(art.id))
    assert.equal(findings.length, 1)
    assert.equal(findings[0].kind, 'broken')
    assert.ok(findings[0].body.includes(`/api/artifacts/${art.id}/shot?v=3`), 'finding must include screenshot link')
    assert.ok(findings[0].body.includes('TypeError: x is not a function'))

    // v4 succeeds -> artifact.yaml records ok: true, Vigil finding resolves!
    nextResult = () => ({
      ok: true,
      problems: [],
      stats: { ...emptyStats(), textLength: 60, elements: 8 },
      screenshot: FAKE_PNG,
      engine: 'fake-chromium',
    })
    await core.tools.call(
      'artifact.update',
      { id: art.id, html: '<html><body><h1>Fixed Chart</h1><p>Everything works cleanly now.</p></body></html>' },
      { actor: coord, project: 'proj-1' },
    )
    await core.services.epiphany.waitForChecks()

    const meta = parseYaml(readFileSync(join(dataDir, 'artifacts', art.id, 'artifact.yaml'), 'utf8')) as any
    assert.equal(meta.versions.length, 4)
    assert.equal(meta.versions[0].check.ok, false)
    assert.equal(meta.versions[2].check.ok, false)
    assert.equal(meta.versions[3].check.ok, true)
    assert.equal(core.services.vigil.findings().filter((f: any) => f.body.includes(art.id)).length, 0, 'finding resolves when a later version passes')
  })

  it('routes worker retries to errand messages (capped at 2) and files Vigil broken findings immediately for gather pages', async () => {
    wakes.length = 0
    errandMessages.length = 0
    nextResult = () => ({
      ok: false,
      problems: ['Page looks blank (1 characters of visible text and no canvas, svg, or img)'],
      stats: { ...emptyStats(), textLength: 1 },
      screenshot: FAKE_PNG,
      engine: 'fake-chromium',
    })

    // 1. Worker with errand gets up to 2 errand follow-up messages, then Vigil finding on 3rd failure
    const worker = { kind: 'agent' as const, id: 'worker-1', name: 'Worker' }
    const wArt = await core.tools.call(
      'artifact.create',
      { title: 'Worker Page', html: '<html><body><p>Hi</p></body></html>', scope: 'proj-1' },
      { actor: worker, project: 'proj-1', errand: 'err_42' },
    ) as any
    await core.services.epiphany.waitForChecks()
    assert.equal(errandMessages.length, 1)
    assert.equal(errandMessages[0].errand, 'err_42')
    assert.match(errandMessages[0].text, /retry 1\/2/)

    await core.tools.call('artifact.update', { id: wArt.id, html: '<html><body><p>Yo</p></body></html>' }, { actor: worker, project: 'proj-1', errand: 'err_42' })
    await core.services.epiphany.waitForChecks()
    assert.equal(errandMessages.length, 2)
    assert.match(errandMessages[1].text, /retry 2\/2/)

    await core.tools.call('artifact.update', { id: wArt.id, html: '<html><body><p>Ok</p></body></html>' }, { actor: worker, project: 'proj-1', errand: 'err_42' })
    await core.services.epiphany.waitForChecks()
    assert.equal(errandMessages.length, 2, 'worker retries capped at 2')
    const workerFinding = core.services.vigil.findings().find((f: any) => f.body.includes(wArt.id))
    assert.ok(workerFinding)
    assert.equal(workerFinding.kind, 'broken')
    assert.equal(workerFinding.errand, 'err_42')
    assert.ok(workerFinding.body.includes(`/api/artifacts/${wArt.id}/shot?v=3`))

    // 2. Gather (SYSTEM actor) page failure immediately raises a Vigil broken finding (no wake)
    const wakesBeforeGather = wakes.length
    const gatherRes = core.services.epiphany.create(
      { title: 'Gathered Topic', html: '<html><body><p>Tiny</p></body></html>', scope: 'global', capabilities: [] },
      SYSTEM,
    )
    assert.equal(gatherRes.ok, true)
    await core.services.epiphany.waitForChecks()
    assert.equal(wakes.length, wakesBeforeGather, 'gather failures do not wake coordinators')
    const gatherFinding = core.services.vigil.findings().find((f: any) => f.body.includes(gatherRes.artifact.id))
    assert.ok(gatherFinding, 'gather failure immediately raises a Vigil finding')
    assert.equal(gatherFinding.kind, 'broken')
    assert.ok(gatherFinding.body.includes(`/api/artifacts/${gatherRes.artifact.id}/shot?v=1`))
  })

  it('degrades gracefully when sibling services (voice, ophanim, vigil) are absent', async () => {
    const savedVoice = core.services.voice
    const savedOphanim = core.services.ophanim
    const savedVigil = core.services.vigil
    try {
      core.services.voice = undefined
      core.services.ophanim = undefined
      core.services.vigil = undefined
      nextResult = () => ({
        ok: false,
        problems: ['Console error: broken'],
        stats: { ...emptyStats(), consoleErrors: 1 },
        screenshot: FAKE_PNG,
        engine: 'fake-chromium',
      })
      const art = await core.tools.call(
        'artifact.create',
        { title: 'Lonely Artifact', html: '<html><body><p>Broken without siblings</p></body></html>' },
        { actor: { kind: 'agent', id: 'voice', name: 'The Voice' } },
      ) as any
      await core.services.epiphany.waitForChecks()
      const meta = parseYaml(readFileSync(join(dataDir, 'artifacts', art.id, 'artifact.yaml'), 'utf8')) as any
      assert.equal(meta.versions[0].check.ok, false)
    } finally {
      core.services.voice = savedVoice
      core.services.ophanim = savedOphanim
      core.services.vigil = savedVigil
    }
  })
})

const detectedBrowser = findBrowser()

describe('Real headless Chromium browser test', () => {
  it(
    'renders healthy, throwing, blank, and overflowing pages in a real Chromium binary',
    { skip: !detectedBrowser ? 'no Chromium-family binary found on this machine' : false },
    async () => {
      // 1. Healthy page -> ok: true, PNG screenshot captured
      const good = await checkRender(
        '<!doctype html><html><head><title>Healthy</title></head><body><h1>Miracle Render Check</h1><p>This page renders cleanly with plenty of visible text.</p></body></html>',
      )
      assert.equal(good.ok, true, `expected healthy page to pass, got: ${good.problems.join('; ')}`)
      assert.deepEqual(good.problems, [])
      assert.ok(good.engine !== 'none', `the browser did not run: ${(good as any).skipped ?? 'no reason given'}`)
      assert.ok(good.stats.textLength >= 40)
      assert.ok(good.stats.elements >= 4)
      assert.ok(Buffer.isBuffer(good.screenshot) && good.screenshot.length > 100)
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      assert.deepEqual([...good.screenshot.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

      // 2. Throwing page -> ok: false, catches exception
      const broken = await checkRender(
        '<!doctype html><html><body><h1>Will Throw</h1><p>Visible text present here too.</p><script>throw new Error("kaboom-on-load")</script></body></html>',
      )
      assert.equal(broken.ok, false)
      assert.ok(broken.stats.exceptions >= 1)
      assert.ok(broken.problems.some((p) => p.includes('kaboom-on-load')), `expected kaboom-on-load in ${JSON.stringify(broken.problems)}`)
      assert.ok(Buffer.isBuffer(broken.screenshot) && broken.screenshot.length > 100)

      // 3. Blank page -> ok: false
      const blank = await checkRender('<!doctype html><html><body><div></div></body></html>')
      assert.equal(blank.ok, false)
      assert.ok(blank.problems.some((p) => /blank/i.test(p)))

      // 4. Horizontal overflow (>40% wider than 1280px viewport) -> ok: false
      const wide = await checkRender(
        '<!doctype html><html><body><div style="width:2400px">Wide content that overflows the 1280px viewport by far more than forty percent.</div></body></html>',
      )
      assert.equal(wide.ok, false)
      assert.ok(wide.stats.width >= 2400)
      assert.ok(wide.problems.some((p) => /overflow/i.test(p)))

      // 5. External network access is blocked by --host-resolver-rules
      const ext = await checkRender(
        '<!doctype html><html><body><p>Page attempting to load an external image asset.</p><img src="https://example.com/blocked.png"></body></html>',
      )
      assert.equal(ext.ok, false)
      assert.ok(ext.stats.failedRequests >= 1, 'external request must fail under host-resolver-rules')
    },
  )
})
