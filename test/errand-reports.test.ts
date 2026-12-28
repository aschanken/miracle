import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-errand-reports-data-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-errand-reports-repos-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor, requireYou } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { registerHubMcp } = await import('../server/host/mcp.ts')
const { formatWorkplacePreamble } = await import('../server/ophanim/worktree.ts')
const { clearMockRuns, getMockRun, setMockPromptHook } = await import('../server/ophanim/workers/mock.ts')

const OWNER = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

function makeTempGitRepo(name: string): string {
  const dir = join(reposDir, name)
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@local'])
  writeFileSync(join(dir, 'README.md'), '# Errand Reports Test Repo\n', 'utf8')
  execFileSync('git', ['-C', dir, 'add', '.'])
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'])
  return dir
}

function makeApp(coreRef?: { current: ReturnType<typeof makeCore> | null }) {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof SettingError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  app.get('/api/settings', (c) => c.json(coreRef?.current?.settings.groups() ?? []))
  app.patch('/api/settings', requireYou, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    for (const [k, v] of Object.entries(body)) {
      if (v !== null) coreRef?.current?.settings.set(k, v, c.get('actor'))
      else coreRef?.current?.settings.reset(k, c.get('actor'))
    }
    return c.json(coreRef?.current?.settings.groups() ?? [])
  })
  app.post('/api/tools/:name/call', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const out = await coreRef!.current!.tools.call(c.req.param('name'), body.input ?? body, {
      actor: c.get('actor'),
      project: body.project,
      errand: body.errand,
    })
    return c.json({ result: out ?? null })
  })
  return app
}

async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

async function bindPortOnLoopback(port: number): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const addr = srv.address() as AddressInfo
      resolve({
        port: addr.port,
        close: () => new Promise<void>((res) => srv.close(() => res())),
      })
    })
  })
}

after(() => {
  setMockPromptHook(null)
  clearMockRuns()
  delete process.env.OPHANIM_STALL_MS
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
})

describe('Brief s: errand ports, progress, handoff, and Task: trailer readback', () => {
  it('allocates disjoint 10-port blocks, skips bound ports on 127.0.0.1, passes env & preamble, and frees on end', async () => {
    const repo = makeTempGitRepo('ports')
    const coreRef: { current: ReturnType<typeof makeCore> | null } = { current: null }
    const app = makeApp(coreRef)
    const core = makeCore(app)
    coreRef.current = core

    core.services.ladder = {
      get: () => ({ id: 'proj-ports', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)
    clearMockRuns()

    // Verify settings exist with expected defaults.
    const groups: any[] = await (await app.request('/api/settings')).json()
    const oph = groups.find((g) => g.id === 'ophanim')
    const byKey = new Map<string, any>(oph.settings.map((s: any) => [s.key, s]))
    assert.equal(byKey.get('ophanim.portBase').default, 17500)
    assert.equal(byKey.get('ophanim.portSpan').default, 500)

    // Pick a fresh ephemeral-ish base via settings so this test cannot collide with anything on the host.
    const probe = await bindPortOnLoopback(0)
    // Use a dedicated test portBase aligned to 10 in the 28000-38000 band.
    await probe.close()
    const basePort = 29400
    const patchRes = await app.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'ophanim.portBase': basePort, 'ophanim.portSpan': 100 }),
    })
    assert.equal(patchRes.status, 200)

    // Bind the first port of block 0 (`basePort`) on 127.0.0.1 -> block 0 must be skipped!
    const occupied = await bindPortOnLoopback(basePort)
    try {
      const e1 = await core.services.ophanim.create({
        project: 'proj-ports',
        title: 'Server One',
        brief: 'Create `one.txt` for server one.',
        worker: 'mock',
        start: true,
      })
      const e2 = await core.services.ophanim.create({
        project: 'proj-ports',
        title: 'Server Two',
        brief: 'Create `two.txt` for server two.',
        worker: 'mock',
        start: true,
      })

      assert.ok(e1.ports, 'errand 1 should have ports recorded')
      assert.ok(e2.ports, 'errand 2 should have ports recorded')
      // Block 0 (basePort..basePort+9) was bound on 127.0.0.1, so e1 skipped it.
      assert.equal(e1.ports.first, basePort + 10)
      assert.equal(e1.ports.last, basePort + 19)
      // Errand 2 got the next disjoint block of 10 ports.
      assert.equal(e2.ports.first, basePort + 20)
      assert.equal(e2.ports.last, basePort + 29)
      assert.ok(e1.ports.last < e2.ports.first, 'blocks must be strictly disjoint')

      await waitUntil(async () =>
        (await core.services.ophanim.get(e1.id))?.state === 'review_ready' &&
        (await core.services.ophanim.get(e2.id))?.state === 'review_ready',
      )

      // Check env vars PORT, MIRACLE_PORTS and the one-line brief preamble reached both workers.
      const run1 = getMockRun(e1.id)
      const run2 = getMockRun(e2.id)
      assert.ok(run1?.env && run2?.env)
      assert.equal(run1.env.PORT, String(e1.ports.first))
      assert.equal(run1.env.MIRACLE_PORTS, `${e1.ports.first}-${e1.ports.last}`)
      assert.equal(run2.env.PORT, String(e2.ports.first))
      assert.equal(run2.env.MIRACLE_PORTS, `${e2.ports.first}-${e2.ports.last}`)
      assert.match(run1.prompts[0], new RegExp(`PORT=${e1.ports.first}.*MIRACLE_PORTS=${e1.ports.first}-${e1.ports.last}`))
      assert.match(run2.prompts[0], new RegExp(`PORT=${e2.ports.first}.*MIRACLE_PORTS=${e2.ports.first}-${e2.ports.last}`))

      // Free the occupied port and end e1 (approve -> done) and e2 (stop -> stopped).
      await occupied.close()
      await core.services.ophanim.approve(e1.id, OWNER)
      await core.services.ophanim.stop(e2.id, OWNER)

      const d1 = await core.services.ophanim.get(e1.id)
      const d2 = await core.services.ophanim.get(e2.id)
      assert.equal(d1?.ports, undefined, 'approved errand frees its ports')
      assert.equal(d2?.ports, undefined, 'stopped errand frees its ports')

      // Next errand can now reclaim block 0 (basePort..basePort+9).
      const e3 = await core.services.ophanim.create({
        project: 'proj-ports',
        title: 'Server Three',
        brief: 'Create `three.txt`.',
        worker: 'mock',
        start: false,
      })
      assert.deepEqual(e3.ports, { first: basePort, last: basePort + 9 })
      await core.services.ophanim.stop(e3.id, OWNER)

      // Failed errand also frees its port block automatically.
      process.env.MOCK_FAIL = '1'
      try {
        const eFail = await core.services.ophanim.create({
          project: 'proj-ports',
          title: 'Failing server',
          brief: 'Create `fail.txt`.',
          worker: 'mock',
          start: true,
        })
        assert.deepEqual(eFail.ports, { first: basePort, last: basePort + 9 })
        await waitUntil(async () => (await core.services.ophanim.get(eFail.id))?.state === 'failed')
        assert.equal((await core.services.ophanim.get(eFail.id))?.ports, undefined, 'failed errand frees its ports')
      } finally {
        delete process.env.MOCK_FAIL
      }

      // Pool exhaustion returns 503 cleanly when all blocks are in use.
      await app.request('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ 'ophanim.portSpan': 10 }),
      })
      const eOnly = await core.services.ophanim.create({
        project: 'proj-ports',
        title: 'Only slot',
        brief: 'Create `only.txt`.',
        worker: 'mock',
        start: false,
      })
      const fullRes = await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project: 'proj-ports',
          title: 'Overflow slot',
          brief: 'Create `overflow.txt`.',
          worker: 'mock',
        }),
      })
      assert.equal(fullRes.status, 503)
      await core.services.ophanim.stop(eOnly.id, OWNER)
    } finally {
      await occupied.close().catch(() => {})
      core.settings.reset('ophanim.portBase', OWNER)
      core.settings.reset('ophanim.portSpan', OWNER)
      await core.services.ophanim.dispose()
    }
  })

  it('supports errand.progress via Hub MCP with worker token, enforces worker-only rule, and nudges for progress on stall', async () => {
    const repo = makeTempGitRepo('progress')
    const coreRef: { current: ReturnType<typeof makeCore> | null } = { current: null }
    const app = makeApp(coreRef)
    const core = makeCore(app)
    coreRef.current = core

    core.services.ladder = {
      get: () => ({ id: 'proj-prog', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)
    registerHubMcp(core)

    // Boot a real ephemeral loopback HTTP server to exercise the actual Streamable HTTP /mcp endpoint.
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    await new Promise<void>((r) => server.once('listening', () => r()))
    const hubPort = (server.address() as AddressInfo).port
    const mcpUrl = new URL(`http://127.0.0.1:${hubPort}/mcp`)

    async function callMcpProgress(bearer: string | null, args: Record<string, unknown>) {
      const client = new Client({ name: 'errand-progress-test', version: '0.1.0' })
      const transport = new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: bearer ? { headers: { authorization: `Bearer ${bearer}` } } : undefined,
      })
      await client.connect(transport)
      try {
        return await client.callTool({ name: 'errand.progress', arguments: args })
      } finally {
        await client.close()
      }
    }

    // Create a second errand (queued, not running) so we can verify cross-errand rejection too.
    const otherErrand = await core.services.ophanim.create({
      project: 'proj-prog',
      title: 'Other errand',
      brief: 'Create `other.txt`.',
      worker: 'mock',
      start: false,
    })
    const otherWorkerSecret = core.sigil.issue(`worker:${otherErrand.id}`, 'Other Worker')
    const genericAgentSecret = core.sigil.issue('generic-agent', 'Generic Agent')

    let capturedWorkerToken = ''
    let mcpRoundTripResult: any = null
    let nudgePromptSeen = ''
    let resolveNudge!: () => void
    const sawNudge = new Promise<void>((r) => { resolveNudge = r })

    // Long enough that a loaded machine can finish the MCP progress call before a second silent window
    // marks the errand blocked (seen once on hubpc with 120 ms), short enough to keep the test quick.
    process.env.OPHANIM_STALL_MS = '1500'
    setMockPromptHook(async (ctx, text, turn, queue) => {
      if (turn === 1) {
        capturedWorkerToken = ctx.env?.MIRACLE_ERRAND_TOKEN ?? ''
        assert.ok(capturedWorkerToken.startsWith('mir_'), 'worker must receive per-errand Sigil token')
        // Pause without finishing so the stall monitor fires a nudge!
        return 'skip_default' as const
      }
      // Turn 2 is the Scryer's stall nudge! With a 120 ms stall window the
      // Scryer may nudge again before this turn's done event lands: report
      // progress only once and just finish on any later nudge.
      if (nudgePromptSeen) {
        queue.push({ kind: 'done', summary: 'Finished after progress call', tokens: 0 })
        return 'skip_default' as const
      }
      nudgePromptSeen = text
      resolveNudge()

      // Now call errand.progress through the REAL Hub MCP using the errand's token!
      mcpRoundTripResult = await callMcpProgress(capturedWorkerToken, {
        done: ['Read brief', 'Drafted schema'],
        doing: 'Implementing progress reporting',
        next: ['Write tests'],
        percent: 65,
      })

      // Finish normally by running default mock file write.
      writeFileSync(join(ctx.worktree, 'prog.txt'), 'progress verified\n', 'utf8')
      queue.push({ kind: 'text', text: 'Reported progress and finished.' })
      queue.push({ kind: 'done', summary: 'Finished after progress call', tokens: 50 })
      return 'skip_default' as const
    })

    try {
      const errand = await core.services.ophanim.create({
        project: 'proj-prog',
        title: 'Progress errand',
        brief: 'Write `prog.txt` and report progress.',
        worker: 'mock',
        start: true,
      })

      // Wait until the stall nudge fires.
      await sawNudge
      assert.match(nudgePromptSeen, /errand\.progress/i, 'stall nudge must ask worker to call errand.progress')

      // Wait until errand finishes to review_ready.
      await waitUntil(async () => {
        const st = (await core.services.ophanim.get(errand.id))?.state
        assert.notEqual(st, 'blocked', 'errand was marked blocked: the worker stayed silent for a second stall window')
        return st === 'review_ready'
      })

      assert.ok(mcpRoundTripResult && !mcpRoundTripResult.isError, 'worker MCP call must succeed')

      // GET /api/errands/:id carries `progress` with `at` timestamp.
      const detail: any = await (await app.request(`/api/errands/${errand.id}`)).json()
      assert.ok(detail.progress, 'detail must include progress')
      assert.deepEqual(detail.progress.done, ['Read brief', 'Drafted schema'])
      assert.equal(detail.progress.doing, 'Implementing progress reporting')
      assert.deepEqual(detail.progress.next, ['Write tests'])
      assert.equal(detail.progress.percent, 65)
      assert.ok(typeof detail.progress.at === 'string' && !Number.isNaN(Date.parse(detail.progress.at)))

      // Scroll recorded `errand.progress` with summary equal to the `doing` line.
      const scrollEvents = core.scroll.query({ type: 'errand.progress', errand: errand.id })
      assert.equal(scrollEvents.length, 1)
      assert.equal(scrollEvents[0].summary, 'Implementing progress reporting')

      // Worker-only rule checks:
      // 1. Owner (`kind: 'you'`) cannot call errand.progress -> 403.
      const ownerRes = await app.request('/api/tools/errand.progress/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          errand: errand.id,
          input: { done: [], doing: 'Spoofed by owner', next: [] },
        }),
      })
      assert.equal(ownerRes.status, 403)

      // 2. Generic agent token cannot call errand.progress via Hub MCP -> isError.
      const genericCall: any = await callMcpProgress(genericAgentSecret, {
        done: [],
        doing: 'Spoofed by generic agent',
        next: [],
      })
      assert.equal(genericCall.isError, true)
      assert.match(genericCall.content[0].text, /own worker/i)

      // 3. Another errand's worker token cannot report progress for this errand -> 403.
      const crossRes = await app.request('/api/tools/errand.progress/call', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${otherWorkerSecret}`,
        },
        body: JSON.stringify({
          errand: errand.id,
          input: { done: [], doing: 'Cross-errand spoof', next: [] },
        }),
      })
      assert.equal(crossRes.status, 403)

      // 4. Invalid percent (e.g. 150) is refused with 400.
      const badPct = await app.request('/api/tools/errand.progress/call', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${otherWorkerSecret}`,
        },
        body: JSON.stringify({
          input: { done: [], doing: 'Bad percent', next: [], percent: 150 },
        }),
      })
      assert.equal(badPct.status, 400)

      // 5. After errand finishes, its worker token is revoked -> /mcp rejects with 401.
      const afterRevoke = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${capturedWorkerToken}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      assert.equal(afterRevoke.status, 401)

      await core.services.ophanim.stop(otherErrand.id, OWNER)
      await core.services.ophanim.stop(errand.id, OWNER)
    } finally {
      setMockPromptHook(null)
      delete process.env.OPHANIM_STALL_MS
      await core.services.ophanim.dispose()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('writes handoff.md using Seraph schema call on lane errands, and falls back to mechanical handoff when model is unreachable', async () => {
    const repo = makeTempGitRepo('handoff')
    const coreRef: { current: ReturnType<typeof makeCore> | null } = { current: null }
    const app = makeApp(coreRef)
    const core = makeCore(app)
    coreRef.current = core

    const errandDirBase = join(repo, '.project', 'errands')
    core.services.ladder = {
      get: () => ({ id: 'proj-ho', path: repo, dispensation: 'ask_first', remembrance: [] }),
      node: (_p: string, n: string) => n === '2.1' ? { id: '2.1', title: 'Build widget', done_when: 'test -f widget.ts' } : null,
      errandDir: (_p: string, eid: string) => join(errandDirBase, eid),
    }

    const seraphCalls: any[] = []
    let throwOnHandoff = false
    const fakeProvider = {
      name: 'fake-model',
      async complete(opts: any) {
        seraphCalls.push(opts)
        if (opts.label?.startsWith('scryer:handoff:')) {
          if (throwOnHandoff) {
            throw new Error('ECONNREFUSED: llama server unreachable')
          }
          const payload = {
            asks: [
              { ask: 'Add widget.ts module', status: 'done', evidence: 'Commit added widget.ts and check exited 0.' },
              { ask: 'Document edge cases', status: 'partly', evidence: 'Inline comments added; README untouched.' },
            ],
            unaskedChanges: ['Added helper comment header in widget.ts'],
            openQuestions: ['Should widget support async initialization?'],
          }
          return { text: JSON.stringify(payload), json: payload, usage: { in: 120, out: 80 }, model: 'fake-model' }
        }
        return { text: 'Added widget.ts as requested.', usage: { in: 20, out: 10 }, model: 'fake-model' }
      },
    }

    registerSeraph(core, { disablePolling: true, provider: fakeProvider })
    registerAltar(core)
    registerOphanim(core)

    try {
      // 1. With the model reachable:
      const eModel = await core.services.ophanim.create({
        project: 'proj-ho',
        title: 'Widget with model',
        node: '2.1',
        brief: '- Add `widget.ts` module\n- Document edge cases',
        worker: 'mock',
        start: true,
      })

      await waitUntil(async () => (await core.services.ophanim.get(eModel.id))?.state === 'review_ready')

      const handoffCall = seraphCalls.find((c) => c.label === `scryer:handoff:${eModel.id}`)
      assert.ok(handoffCall, 'Seraph must be called for handoff')
      assert.equal(handoffCall.lane, 'errands')
      assert.ok(handoffCall.schema, 'handoff call must request schema output')

      const filePath1 = join(errandDirBase, eModel.id, 'handoff.md')
      assert.ok(existsSync(filePath1), 'handoff.md must be written in errand folder')

      const res1 = await app.request(`/api/errands/${eModel.id}/handoff`)
      assert.equal(res1.status, 200)
      assert.match(res1.headers.get('content-type') ?? '', /text\/markdown/i)
      const md1 = await res1.text()
      assert.equal(md1, readFileSync(filePath1, 'utf8'))
      assert.match(md1, /\[done\].*Add widget\.ts module/)
      assert.match(md1, /\[partly\].*Document edge cases/)
      assert.match(md1, /Added helper comment header in widget\.ts/)
      assert.match(md1, /Should widget support async initialization\?/)

      // 2. With the model unreachable: mechanical fallback built from commits, files, check, and progress.
      throwOnHandoff = true
      setMockPromptHook(async (ctx, _text, _turn, queue) => {
        // Report worker progress before finishing so mechanical handoff includes it.
        core.services.ophanim.reportProgress(
          {
            done: ['Add widget.ts module'],
            doing: 'Wrapping up',
            next: ['Add README examples'],
            blocked: 'Waiting on API naming decision',
            percent: 80,
          },
          { actor: { kind: 'agent', id: `worker:${ctx.errandId}`, name: 'Worker' } },
        )
        writeFileSync(join(ctx.worktree, 'widget.ts'), 'export const widget = 1\n', 'utf8')
        writeFileSync(join(ctx.worktree, 'extra.txt'), 'unasked file\n', 'utf8')
        queue.push({ kind: 'text', text: 'Done.' })
        queue.push({ kind: 'done', summary: 'Wrote widget.ts and extra.txt', tokens: 30 })
        return 'skip_default' as const
      })

      const eMech = await core.services.ophanim.create({
        project: 'proj-ho',
        title: 'Widget mechanical fallback',
        node: '2.1',
        brief: '- Add `widget.ts` module\n- Add README examples',
        worker: 'mock',
        start: true,
      })

      await waitUntil(async () => (await core.services.ophanim.get(eMech.id))?.state === 'review_ready')

      const res2 = await app.request(`/api/errands/${eMech.id}/handoff`)
      assert.equal(res2.status, 200)
      const md2 = await res2.text()
      assert.match(md2, /mechanical/i)
      assert.match(md2, /\*\*\[done\]\*\* Add `widget\.ts` module/)
      assert.match(md2, /\*\*\[not done\]\*\* Add README examples/)
      assert.match(md2, /extra\.txt/, 'unasked changed file listed')
      assert.match(md2, /Waiting on API naming decision/, 'worker blocker appears in open questions')

      // 3. Missing errand / errand without handoff -> 404 JSON error.
      const missingRes = await app.request('/api/errands/err_nonexistent/handoff')
      assert.equal(missingRes.status, 404)
      const queuedErr = await core.services.ophanim.create({
        project: 'proj-ho',
        title: 'Queued only',
        brief: 'Not started yet.',
        worker: 'mock',
        start: false,
      })
      const notReadyRes = await app.request(`/api/errands/${queuedErr.id}/handoff`)
      assert.equal(notReadyRes.status, 404)

      await core.services.ophanim.stop(eModel.id, OWNER)
      await core.services.ophanim.stop(eMech.id, OWNER)
      await core.services.ophanim.stop(queuedErr.id, OWNER)
    } finally {
      setMockPromptHook(null)
      await core.services.ophanim.dispose()
    }
  })

  it('reads Task: trailers from errand branch commits, exposes commits on GET /api/errands/:id, and attaches them to named rungs', async () => {
    const repo = makeTempGitRepo('trailers')
    const coreRef: { current: ReturnType<typeof makeCore> | null } = { current: null }
    const app = makeApp(coreRef)
    const core = makeCore(app)
    coreRef.current = core

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerLadder(core)
    registerOphanim(core)

    // Register a real Ladder project with two rungs (1 and 2).
    const proj = core.services.ladder.register({ path: repo, name: 'Trailers Proj', id: 'proj-trailers' }, OWNER)
    const rung1 = core.services.ladder.createNode(proj.id, { title: 'First rung', outcome: 'First file exists' }, OWNER)
    const rung2 = core.services.ladder.createNode(proj.id, { title: 'Second rung', outcome: 'Second file exists' }, OWNER)

    // Commit .project/ scaffold to main so worktrees start clean.
    execFileSync('git', ['-C', repo, 'add', '.'])
    execFileSync('git', ['-C', repo, 'commit', '-m', 'chore: add project plan'])

    setMockPromptHook(async (ctx, _text, _turn, queue) => {
      // Commit 1 with Task: <rung1.id>
      writeFileSync(join(ctx.worktree, 'a.txt'), 'alpha\n', 'utf8')
      execFileSync('git', ['-C', ctx.worktree, 'add', 'a.txt'])
      execFileSync('git', [
        '-C', ctx.worktree,
        '-c', 'user.name=Miracle worker', '-c', 'user.email=worker@miracle.local',
        'commit', '-m', `feat: add alpha\n\nTask: ${rung1.id}`,
      ])

      // Commit 2 with NO Task: trailer
      writeFileSync(join(ctx.worktree, 'misc.txt'), 'misc\n', 'utf8')
      execFileSync('git', ['-C', ctx.worktree, 'add', 'misc.txt'])
      execFileSync('git', [
        '-C', ctx.worktree,
        '-c', 'user.name=Miracle worker', '-c', 'user.email=worker@miracle.local',
        'commit', '-m', 'chore: add misc note',
      ])

      // Commit 3 with Task: <rung2.id>
      writeFileSync(join(ctx.worktree, 'b.txt'), 'beta\n', 'utf8')
      execFileSync('git', ['-C', ctx.worktree, 'add', 'b.txt'])
      execFileSync('git', [
        '-C', ctx.worktree,
        '-c', 'user.name=Miracle worker', '-c', 'user.email=worker@miracle.local',
        'commit', '-m', `feat: add beta\n\nTask: ${rung2.id}`,
      ])

      // Also leave one uncommitted file so Scryer's commitWorktreeChanges writes a Task: <rung1.id> commit!
      writeFileSync(join(ctx.worktree, 'c.txt'), 'gamma\n', 'utf8')

      queue.push({ kind: 'text', text: 'Created commits with Task trailers.' })
      queue.push({ kind: 'done', summary: 'Committed alpha, misc, beta, gamma', tokens: 60 })
      return 'skip_default' as const
    })

    try {
      const errand = await core.services.ophanim.create({
        project: proj.id,
        title: 'Multi-rung delivery',
        node: rung1.id,
        brief: 'Deliver alpha, beta, and gamma.',
        worker: 'mock',
        start: true,
      })

      await waitUntil(async () => (await core.services.ophanim.get(errand.id))?.state === 'review_ready')

      const detail: any = await (await app.request(`/api/errands/${errand.id}`)).json()
      assert.ok(Array.isArray(detail.commits), 'GET /api/errands/:id must include commits array')
      assert.equal(detail.commits.length, 4)

      assert.equal(detail.commits[0].subject, 'feat: add alpha')
      assert.equal(detail.commits[0].task, rung1.id)
      assert.match(detail.commits[0].sha, /^[0-9a-f]{40}$/)

      assert.equal(detail.commits[1].subject, 'chore: add misc note')
      assert.equal(detail.commits[1].task, undefined)

      assert.equal(detail.commits[2].subject, 'feat: add beta')
      assert.equal(detail.commits[2].task, rung2.id)

      assert.equal(detail.commits[3].subject, 'errand: Multi-rung delivery')
      assert.equal(detail.commits[3].task, rung1.id)

      // Named rungs on Ladder now carry their attached commit lists.
      const projDetail: any = await (await app.request(`/api/projects/${proj.id}`)).json()
      const updatedRung1 = projDetail.plan.find((n: any) => n.id === rung1.id)
      const updatedRung2 = projDetail.plan.find((n: any) => n.id === rung2.id)

      assert.ok(updatedRung1?.body.includes('## Commits'), 'rung 1 must have Commits section')
      assert.ok(updatedRung1.body.includes(detail.commits[0].sha.slice(0, 7)))
      assert.ok(updatedRung1.body.includes('feat: add alpha'))
      assert.ok(updatedRung1.body.includes(detail.commits[3].sha.slice(0, 7)))
      assert.ok(!updatedRung1.body.includes('feat: add beta'), 'rung 1 must not include rung 2 commits')

      assert.ok(updatedRung2?.body.includes('## Commits'), 'rung 2 must have Commits section')
      assert.ok(updatedRung2.body.includes(detail.commits[2].sha.slice(0, 7)))
      assert.ok(updatedRung2.body.includes('feat: add beta'))

      // Approving merges the branch and keeps commits persisted on GET /api/errands/:id.
      const approveRes = await app.request(`/api/errands/${errand.id}/approve`, { method: 'POST' })
      assert.equal(approveRes.status, 200)
      const afterApprove: any = await (await app.request(`/api/errands/${errand.id}`)).json()
      assert.equal(afterApprove.state, 'done')
      assert.equal(afterApprove.commits.length, 4)
    } finally {
      setMockPromptHook(null)
      await core.services.ophanim.dispose()
      core.services.ladder.closeWatchers()
    }
  })

  it('tells the worker where it stands, and merges a branch on which the worker committed the errand records', async () => {
    const repo = makeTempGitRepo('records')
    const app = makeApp({ current: null })
    const core = makeCore(app)
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerLadder(core)
    registerOphanim(core)
    // As in a project whose .project/ was never committed: the hub's own handoff.md lies untracked in the main folder.
    const proj = core.services.ladder.register({ path: repo, name: 'Records', id: 'proj-records' }, OWNER)

    setMockPromptHook(async (ctx, _text, _turn, queue) => {
      const papers = join(ctx.worktree, '.project', 'errands', ctx.errandId)
      mkdirSync(papers, { recursive: true })
      writeFileSync(join(papers, 'handoff.md'), 'the worker wrote this\n', 'utf8')
      writeFileSync(join(ctx.worktree, 'survey.md'), 'survey\n', 'utf8')
      execFileSync('git', ['-C', ctx.worktree, 'add', '-A'])
      execFileSync('git', ['-C', ctx.worktree, '-c', 'user.name=W', '-c', 'user.email=w@local', 'commit', '-m', 'docs: survey'])
      queue.push({ kind: 'done', summary: 'Surveyed', tokens: 10 })
      return 'skip_default' as const
    })
    const run = async () => {
      const e = await core.services.ophanim.create({ project: proj.id, title: 'Survey', brief: 'Survey the project.', worker: 'mock', start: true })
      await waitUntil(async () => (await core.services.ophanim.get(e.id))?.state === 'review_ready')
      return (await core.services.ophanim.get(e.id))!
    }
    try {
      const errand = await run()
      const prompt = getMockRun(errand.id)!.prompts[0]
      assert.ok(prompt.includes(`Where you work: ${errand.worktree} is your own copy`))
      assert.ok(prompt.includes(`main folder is ${repo}.`))
      assert.ok(!errand.diff?.includes('handoff.md'), 'the records are off the branch before it is reviewed')

      const main = join(repo, '.project', 'errands', errand.id, 'handoff.md')
      const hubs = readFileSync(main, 'utf8')
      assert.equal((await core.services.ophanim.approve(errand.id, OWNER)).state, 'done')
      assert.equal(readFileSync(join(repo, 'survey.md'), 'utf8'), 'survey\n')
      assert.equal(readFileSync(main, 'utf8'), hubs, 'the hub’s own handoff stays as it was')

      // A branch sealed before this rule still carries the file; approving it must work too.
      rmSync(join(repo, 'survey.md'))
      execFileSync('git', ['-C', repo, 'commit', '-qam', 'undo'])
      const old = await run()
      const papers = join(old.worktree!, '.project', 'errands', old.id)
      mkdirSync(papers, { recursive: true })
      writeFileSync(join(papers, 'handoff.md'), 'the worker wrote this\n', 'utf8')
      execFileSync('git', ['-C', old.worktree!, 'add', '-A'])
      execFileSync('git', ['-C', old.worktree!, '-c', 'user.name=W', '-c', 'user.email=w@local', 'commit', '-m', 'records'])
      assert.equal((await core.services.ophanim.approve(old.id, OWNER)).state, 'done')
    } finally {
      setMockPromptHook(null)
      await core.services.ophanim.dispose()
      core.services.ladder.closeWatchers()
    }
  })

  it('explains the read-only root only to a worker that is in the sandbox', () => {
    const at = { worktree: '/w/err_1', projectPath: '/home/me/app', isGit: true }
    assert.match(formatWorkplacePreamble({ ...at, sandboxed: true }).join('\n'), /read-only to you, the root folder included.*not a fault/)
    assert.doesNotMatch(formatWorkplacePreamble({ ...at, sandboxed: false }).join('\n'), /sandbox/)
    assert.doesNotMatch(formatWorkplacePreamble({ ...at, isGit: false, sandboxed: true }).join('\n'), /branch/)
  })
})
