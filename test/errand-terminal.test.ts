import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-terminal-test-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-terminal-repos-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const {
  MAX_OUTPUT_BYTES,
  appendErrandOutput,
  attachWorkerOutput,
  extractErrandPortsEnv,
  outputLogPath,
  readErrandOutput,
} = await import('../server/ophanim/terminal.ts')
const { findOnPathSync } = await import('../server/ophanim/workers/detect.ts')

const HAS_BASH = process.platform !== 'win32' && findOnPathSync('bash') !== null

function makeTempGitRepo(name: string): string {
  const dir = join(reposDir, name)
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@local'])
  writeFileSync(join(dir, 'README.md'), '# Terminal Test Repo\n', 'utf8')
  execFileSync('git', ['-C', dir, 'add', '.'])
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'])
  return dir
}

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof AuthError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
  app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
  mountAuth(app)
  return app
}

async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

interface ParsedSseEvent {
  event: string
  id?: string
  data: string
}

/** Read SSE events from a Hono fetch Response until `stopWhen` returns true or timeout elapses. */
async function collectSse(
  res: Response,
  stopWhen: (events: ParsedSseEvent[]) => boolean,
  timeoutMs = 5000,
): Promise<ParsedSseEvent[]> {
  assert.ok(res.body, 'SSE response must have a readable body')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events: ParsedSseEvent[] = []
  let buf = ''

  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(10, deadline - Date.now())
      let timer: NodeJS.Timeout | null = null
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => {
          timer = setTimeout(() => resolve({ done: true, value: undefined }), remaining)
        }),
      ])
      if (timer) clearTimeout(timer)
      if (chunk.value) {
        buf += decoder.decode(chunk.value, { stream: true })
        let sep = buf.indexOf('\n\n')
        while (sep >= 0) {
          const frame = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          let event = 'message'
          let id: string | undefined
          const dataLines: string[] = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('id:')) id = line.slice(3).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (dataLines.length > 0) {
            events.push({ event, id, data: dataLines.join('\n') })
            if (stopWhen(events)) return events
          }
          sep = buf.indexOf('\n\n')
        }
      }
      if (chunk.done) break
    }
  } finally {
    try { await reader.cancel() } catch { /* ignore */ }
  }
  return events
}

let ownerCookie = ''
let memberCookie = ''
let viewerCookie = ''
let agentHeader = ''

before(async () => {
  const authApp = makeApp()
  const setupRes = await authApp.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'ash', name: 'Ash', password: 'owner-password-123' }),
  })
  assert.equal(setupRes.status, 200)
  ownerCookie = setupRes.headers.get('set-cookie')!.split(';')[0]

  for (const [u, role] of [['mem', 'member'], ['vee', 'viewer']] as const) {
    const r = await authApp.request('/api/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ username: u, name: u, role, password: 'member-password-123' }),
    })
    assert.equal(r.status, 200)
  }
  memberCookie = (await authApp.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'mem', password: 'member-password-123' }),
  })).headers.get('set-cookie')!.split(';')[0]

  viewerCookie = (await authApp.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'vee', password: 'member-password-123' }),
  })).headers.get('set-cookie')!.split(';')[0]

  const tok = sigil.issue('term-agent', 'Terminal Test Agent')
  agentHeader = `Bearer ${tok}`
})

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
})

describe('Errand terminal: raw output and shell', () => {
  it('captures mock worker output on disk, pages via ?from, and enforces the 2 MB ring buffer cap', async () => {
    const repo = makeTempGitRepo('output-paging')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-out', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    try {
      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          project: 'proj-out',
          title: 'Capture output',
          brief: 'Write `out.txt` for output test.',
          worker: 'mock',
          start: true,
        }),
      })).json()

      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')

      const logFile = outputLogPath(dataDir, created.id)
      assert.ok(existsSync(logFile), 'output.log should exist in the errand folder')

      // Full read from 0
      const fullRes = await app.request(`/api/errands/${created.id}/output?from=0`, {
        headers: { cookie: ownerCookie },
      })
      assert.equal(fullRes.status, 200)
      const full: any = await fullRes.json()
      assert.ok(full.text.includes('[mock] turn 1: start out.txt'))
      assert.ok(full.text.includes('[mock] turn 1: done'))
      assert.equal(full.next, Buffer.byteLength(full.text, 'utf8'))

      // Paged reads with small limit reconstruct the exact output
      let cursor = 0
      let reassembled = ''
      let pages = 0
      while (true) {
        const pRes = await app.request(`/api/errands/${created.id}/output?from=${cursor}&limit=24`, {
          headers: { cookie: viewerCookie },
        })
        assert.equal(pRes.status, 200)
        const page: any = await pRes.json()
        if (!page.text) {
          assert.equal(page.next, full.next)
          break
        }
        reassembled += page.text
        cursor = page.next
        pages++
        assert.ok(pages < 50)
      }
      assert.equal(reassembled, full.text)
      assert.ok(pages >= 3)

      // Reading from `next` returns empty text
      const tailRes: any = await (await app.request(`/api/errands/${created.id}/output?from=${full.next}`, {
        headers: { cookie: ownerCookie },
      })).json()
      assert.deepEqual(tailRes, { text: '', next: full.next })

      // Unknown errand returns 404
      const missingRes = await app.request('/api/errands/err_missing/output?from=0', {
        headers: { cookie: ownerCookie },
      })
      assert.equal(missingRes.status, 404)

      // Ring buffer cap: exceed 2 MB and verify file stays <= 2 MB and retains the tail
      const chunk64k = Buffer.alloc(64 * 1024, 'A')
      for (let i = 0; i < 36; i++) {
        appendErrandOutput(dataDir, created.id, chunk64k)
      }
      const marker = 'TAIL_MARKER_AFTER_2MB\n'
      const lastEv = appendErrandOutput(dataDir, created.id, marker)
      assert.ok(statSync(logFile).size <= MAX_OUTPUT_BYTES, 'output.log must never exceed 2 MB')
      assert.equal(statSync(logFile).size, MAX_OUTPUT_BYTES)

      const tailOnly = readErrandOutput(dataDir, created.id, lastEv.next - Buffer.byteLength(marker))
      assert.equal(tailOnly.text, marker)
      assert.equal(tailOnly.next, lastEv.next)

      // Spawn-point helper captures both stdout and stderr from a real child process
      const procErrandId = 'err_proc_capture'
      const child = spawn(process.execPath, ['-e', 'process.stdout.write("OUT_ONE\\n"); process.stderr.write("ERR_TWO\\n");'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      attachWorkerOutput({ dataDir, errandId: procErrandId }, child)
      await new Promise<void>((resolveExit) => child.on('close', () => resolveExit()))
      const captured = readErrandOutput(dataDir, procErrandId, 0)
      assert.ok(captured.text.includes('OUT_ONE\n'))
      assert.ok(captured.text.includes('ERR_TWO\n'))
    } finally {
      await core.services.ophanim.dispose()
    }
  })

  it('delivers live worker output chunks over SSE (/api/errands/:id/output/stream)', async () => {
    const repo = makeTempGitRepo('output-sse')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-sse', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    process.env.MOCK_DELAY_MS = '350'
    try {
      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          project: 'proj-sse',
          title: 'Stream output',
          brief: 'Write `stream.txt` slowly.',
          worker: 'mock',
          start: true,
        }),
      })).json()

      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'working')

      const streamRes = await app.request(`/api/errands/${created.id}/output/stream`, {
        headers: { cookie: ownerCookie },
      })
      assert.equal(streamRes.status, 200)
      assert.match(streamRes.headers.get('content-type') ?? '', /text\/event-stream/)

      const events = await collectSse(
        streamRes,
        (evs) => evs.some((e) => e.event === 'chunk' && e.data.includes('done')),
        6000,
      )
      assert.ok(events.some((e) => e.event === 'hello'), 'SSE should send hello event')
      const chunks = events.filter((e) => e.event === 'chunk').map((e) => JSON.parse(e.data))
      assert.ok(chunks.length >= 1, 'SSE should deliver at least one live chunk')
      const combined = chunks.map((c: any) => c.text).join('')
      assert.ok(combined.includes('wrote') || combined.includes('done'), `Unexpected SSE chunks: ${combined}`)
      assert.ok(chunks.every((c: any) => typeof c.next === 'number' && c.next > 0))
      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')
    } finally {
      delete process.env.MOCK_DELAY_MS
      await core.services.ophanim.dispose()
    }
  })

  it('refuses non-owners (member, viewer, agent) on all shell routes', async () => {
    const repo = makeTempGitRepo('shell-auth')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-auth', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    try {
      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          project: 'proj-auth',
          title: 'Auth test',
          brief: 'Write `auth.txt`.',
          worker: 'mock',
          start: true,
        }),
      })).json()

      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')

      const nonOwners: { label: string; headers: Record<string, string> }[] = [
        { label: 'member', headers: { cookie: memberCookie } },
        { label: 'viewer', headers: { cookie: viewerCookie } },
        { label: 'agent', headers: { authorization: agentHeader } },
      ]

      for (const actor of nonOwners) {
        const openRes = await app.request(`/api/errands/${created.id}/shell`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...actor.headers },
          body: '{}',
        })
        assert.equal(openRes.status, 403, `${actor.label} must be refused POST /shell`)

        const inputRes = await app.request(`/api/errands/${created.id}/shell/sh_fake/input`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...actor.headers },
          body: JSON.stringify({ data: 'ls\n' }),
        })
        assert.equal(inputRes.status, 403, `${actor.label} must be refused POST /input`)

        const streamRes = await app.request(`/api/errands/${created.id}/shell/sh_fake/stream`, {
          headers: actor.headers,
        })
        assert.equal(streamRes.status, 403, `${actor.label} must be refused GET /stream`)

        const resizeRes = await app.request(`/api/errands/${created.id}/shell/sh_fake/resize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...actor.headers },
          body: JSON.stringify({ cols: 80, rows: 24 }),
        })
        assert.equal(resizeRes.status, 403, `${actor.label} must be refused POST /resize`)

        const delRes = await app.request(`/api/errands/${created.id}/shell/sh_fake`, {
          method: 'DELETE',
          headers: actor.headers,
        })
        assert.equal(delRes.status, 403, `${actor.label} must be refused DELETE /shell/:session`)
      }
    } finally {
      await core.services.ophanim.dispose()
    }
  })

  it('runs shell echo round trip, resize, single-session guard, Scroll privacy, and independent worker execution', async (t) => {
    if (!HAS_BASH) {
      t.skip('bash is not available on this platform')
      return
    }

    const repo = makeTempGitRepo('shell-echo')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-sh', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    process.env.MOCK_DELAY_MS = '1200'
    try {
      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          project: 'proj-sh',
          title: 'Shell round trip',
          brief: 'Write `work.txt` while shell runs.',
          worker: 'mock',
          start: true,
        }),
      })).json()

      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'working')

      // Open shell while worker is still live
      const openRes = await app.request(`/api/errands/${created.id}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cols: 100, rows: 30 }),
      })
      assert.equal(openRes.status, 201)
      const { session } = (await openRes.json()) as { session: string }
      assert.ok(session && session.startsWith('sh_'))

      // Second concurrent shell on same errand must be refused (409)
      const dupRes = await app.request(`/api/errands/${created.id}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: '{}',
      })
      assert.equal(dupRes.status, 409)
      assert.equal(((await dupRes.json()) as { session?: string }).session, session, '409 hands the open session back so another tab can rejoin')

      // Open shell SSE stream
      const streamRes = await app.request(`/api/errands/${created.id}/shell/${session}/stream`, {
        headers: { cookie: ownerCookie },
      })
      assert.equal(streamRes.status, 200)

      const secretPhrase = 'SECRET_KEYSTROKE_ECHO_42'
      const collectPromise = collectSse(
        streamRes,
        (evs) => {
          const decoded = evs
            .filter((e) => e.event === 'chunk')
            .map((e) => Buffer.from(JSON.parse(e.data).data, 'base64').toString('utf8'))
            .join('')
          return decoded.includes('ECHO_OUT_42') && decoded.includes(created.id)
        },
        6000,
      )

      // Send resize + echo command referencing errand env
      const resizeRes = await app.request(`/api/errands/${created.id}/shell/${session}/resize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      })
      assert.equal(resizeRes.status, 200)

      const inputRes = await app.request(`/api/errands/${created.id}/shell/${session}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ data: `echo ECHO_OUT_42 "$MIRACLE_ERRAND" # ${secretPhrase}\n` }),
      })
      assert.equal(inputRes.status, 200)

      const sseEvents = await collectPromise
      const decodedOutput = sseEvents
        .filter((e) => e.event === 'chunk')
        .map((e) => Buffer.from(JSON.parse(e.data).data, 'base64').toString('utf8'))
        .join('')
      assert.ok(decodedOutput.includes('ECHO_OUT_42'), `Expected echoed marker in shell output, got: ${decodedOutput}`)
      assert.ok(decodedOutput.includes(created.id), `Expected MIRACLE_ERRAND in shell output, got: ${decodedOutput}`)

      // Close shell via DELETE
      const delRes = await app.request(`/api/errands/${created.id}/shell/${session}`, {
        method: 'DELETE',
        headers: { cookie: ownerCookie },
      })
      assert.equal(delRes.status, 200)

      // Scroll must record opened and closed, and NEVER the keystrokes
      const scrollEvents = core.scroll.query({ errand: created.id, limit: 100 })
      const openedEv = scrollEvents.find((e) => e.type === 'errand.shell.opened')
      const closedEv = scrollEvents.find((e) => e.type === 'errand.shell.closed')
      assert.ok(openedEv, 'Scroll must record errand.shell.opened')
      assert.ok(closedEv, 'Scroll must record errand.shell.closed')
      assert.equal(closedEv.data?.reason, 'closed')
      for (const ev of scrollEvents) {
        assert.ok(!JSON.stringify(ev).includes(secretPhrase), 'Keystrokes must never appear in the Scroll')
      }

      // Live worker kept running and still finishes to review_ready!
      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready', 8000)
      const finished = await core.services.ophanim.get(created.id)
      assert.equal(finished?.state, 'review_ready')
      assert.ok(finished?.diff?.includes('work.txt'))
    } finally {
      delete process.env.MOCK_DELAY_MS
      await core.services.ophanim.dispose()
    }
  })

  it('closes an idle shell after 30 minutes using an injected clock and closes shells when an errand ends', async (t) => {
    if (!HAS_BASH) {
      t.skip('bash is not available on this platform')
      return
    }

    const repo = makeTempGitRepo('shell-idle')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-idle', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    let fakeNow = Date.UTC(2026, 11, 16, 12, 0, 0)
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core, { nowMs: () => fakeNow, shellIdleCheckMs: 25 })

    try {
      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          project: 'proj-idle',
          title: 'Idle shell close',
          brief: 'Write `idle.txt`.',
          worker: 'mock',
          start: true,
        }),
      })).json()

      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')

      const openRes = await app.request(`/api/errands/${created.id}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: '{}',
      })
      assert.equal(openRes.status, 201)
      const { session } = (await openRes.json()) as { session: string }

      // Wait briefly for initial shell prompt output at fakeNow, then advance 29 minutes -> still alive
      await new Promise((r) => setTimeout(r, 150))
      fakeNow += 29 * 60_000
      await new Promise((r) => setTimeout(r, 80))
      const badResize = await app.request(`/api/errands/${created.id}/shell/${session}/resize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cols: 0, rows: 25 }),
      })
      assert.equal(badResize.status, 400)
      const stillAlive = await app.request(`/api/errands/${created.id}/shell/${session}/resize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cols: 90, rows: 25 }),
      })
      assert.equal(stillAlive.status, 200, 'Shell must still be open before 30 idle minutes')

      const idleStream = await app.request(`/api/errands/${created.id}/shell/${session}/stream`, {
        headers: { cookie: ownerCookie },
      })
      assert.equal(idleStream.status, 200)
      const exitPromise = collectSse(idleStream, (evs) => evs.some((e) => e.event === 'exit'), 4000)

      // Advance 30+ minutes past last activity -> idle sweep closes the shell and notifies SSE
      fakeNow += 30 * 60_000 + 1000
      const idleEvents = await exitPromise
      const exitEv = idleEvents.find((e) => e.event === 'exit')
      assert.ok(exitEv, 'Shell SSE stream must emit exit event on idle close')
      assert.equal(JSON.parse(exitEv.data).reason, 'idle')

      await waitUntil(() => {
        const evs = core.scroll.query({ errand: created.id, type: 'errand.shell.closed' })
        return evs.some((e) => e.data?.session === session && e.data?.reason === 'idle')
      }, 4000)

      // Session is now gone (404 on input)
      const afterIdle = await app.request(`/api/errands/${created.id}/shell/${session}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ data: 'echo hi\n' }),
      })
      assert.equal(afterIdle.status, 404)

      // Open a second shell, then end the errand via /stop -> shell closes automatically
      const open2: any = await (await app.request(`/api/errands/${created.id}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: '{}',
      })).json()
      assert.ok(open2.session)

      const stopRes = await app.request(`/api/errands/${created.id}/stop`, {
        method: 'POST',
        headers: { cookie: ownerCookie },
      })
      assert.equal(stopRes.status, 200)

      const closedOnEnd = core.scroll.query({ errand: created.id, type: 'errand.shell.closed' })
      assert.ok(
        closedOnEnd.some((e) => e.data?.session === open2.session && e.data?.reason === 'errand_ended'),
        'Ending the errand must close its open shell and record reason=errand_ended',
      )

      // Opening a shell on an ended errand is refused (409)
      const reopenEnded = await app.request(`/api/errands/${created.id}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: '{}',
      })
      assert.equal(reopenEnded.status, 409)
    } finally {
      await core.services.ophanim.dispose()
    }
  })

  it('extracts errand ports env cleanly when brief s port metadata is present', () => {
    const baseRec: any = {
      errand: {
        id: 'err_ports',
        project: 'p',
        title: 't',
        worker: 'mock',
        state: 'working',
        brief: 'b',
        checklist: [],
        budget: {},
        spent: { tokens: 0, minutes: 0 },
        attempts: 0,
        createdAt: '',
        updatedAt: '',
      },
      wantRun: false,
    }
    assert.deepEqual(extractErrandPortsEnv(baseRec), {})
    assert.deepEqual(
      extractErrandPortsEnv({ ...baseRec, errand: { ...baseRec.errand, ports: { first: 17500, last: 17509 } } }),
      { PORT: '17500', MIRACLE_PORTS: '17500-17509' },
    )
    assert.deepEqual(
      extractErrandPortsEnv({ ...baseRec, errand: { ...baseRec.errand, ports: '17510-17519' } }),
      { PORT: '17510', MIRACLE_PORTS: '17510-17519' },
    )
  })
})
