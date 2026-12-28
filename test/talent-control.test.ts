import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'
import type { Actor, Errand } from '../shared/types.ts'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-talent-ctrl-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-talent-repos-'))
const binDir = mkdtempSync(join(tmpdir(), 'miracle-talent-bin-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
delete process.env.SERAPH_PROVIDER

const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { createChoir } = await import('../server/choir/index.ts')
const { startFakeSeraph } = await import('./fake-seraph.ts')
const { register: registerVigil } = await import('../server/vigil/index.ts')
const { quiet } = await import('../server/vigil/idle.ts')
const { registerTalentControl } = await import('../server/talent/control.ts')
const { emptyStats } = await import('../server/epiphany/render.ts')
const { defineVerifierSettings, verifyBeforeSeal } = await import('../server/ophanim/verifier.ts')
const { createAcpWorker } = await import('../server/ophanim/workers/acp.ts')
const { agySpec, claudeSpec } = await import('../server/ophanim/workers/agents.ts')
const { clearDetectCache } = await import('../server/ophanim/workers/detect.ts')

const FAKE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const OWNER: Actor = { kind: 'you', role: 'owner', id: 'ash', name: 'Ash' }
const MEMBER: Actor = { kind: 'you', role: 'member', id: 'guest', name: 'Guest' }

function makeApp(getActor: () => Actor = () => OWNER) {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', async (c, next) => {
    c.set('actor', getActor())
    await next()
  })
  return app
}

function makeTempRepo(name: string): string {
  const dir = join(reposDir, name)
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@local'])
  writeFileSync(join(dir, 'index.html'), '<h1>Hello</h1>\n', 'utf8')
  execFileSync('git', ['-C', dir, 'add', '.'])
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'])
  return dir
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
  rmSync(binDir, { recursive: true, force: true })
})

describe('Workstream 2A: Talent Control Plane, Seraph/Vigil Fixes, Pathway Oracle & Visual Seal Assay', () => {
  it('no longer routes inference through Talent: Seraph calls only Seraph, never Talent or llama.cpp', async () => {
    let talentHits = 0
    const talentSrv: Server = createServer((req, res) => {
      talentHits++
      res.statusCode = 503
      res.end('{}')
    })
    await new Promise<void>((r) => talentSrv.listen(0, '127.0.0.1', r))
    const talentUrl = `http://127.0.0.1:${(talentSrv.address() as any).port}`
    const fake = await startFakeSeraph()

    const app = makeApp()
    const core = makeCore(app)
    core.config.talentUrl = talentUrl
    const seraph = createChoir(core, { url: fake.url, disablePolling: true })
    core.choir = seraph

    try {
      await seraph.probe()
      const st = seraph.state()
      assert.equal(st.provider, 'seraph')
      assert.equal(st.reachable, true)
      const r = await seraph.complete({ lane: 'you', label: 'via-seraph', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r.text, 'ok from local')
      assert.ok(fake.calls.some((c) => c.path === '/v1/chat/completions'))
      assert.equal(fake.calls.find((c) => c.path === '/v1/chat/completions')?.headers['x-seraph-client'], 'miracle')
      assert.equal(talentHits, 0, 'Talent is never asked for inference')
    } finally {
      seraph.dispose()
      await fake.close()
      talentSrv.close()
    }
  })

  it('mounts Talent Control Plane routes with owner gate, standby+Vigil coordination, pathways, leases, and doctor fixes', async () => {
    let actor: Actor = OWNER
    let standbyActive = false
    let leaseBusy = false
    const actionCalls: { action: string; headers: any; body: any }[] = []
    const leaseCalls: { method: string; url: string; body: any }[] = []

    const talentSrv: Server = createServer(async (req, res) => {
      const url = req.url ?? '/'
      if (url === '/api/health') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          ok: !standbyActive,
          local: {
            engine: 'llama.cpp',
            profile: 'deep-iq4',
            vision: true,
            parallel: 2,
            ctxSize: 32768,
            ...(standbyActive ? { blocked: 'standby' } : {}),
          },
        }))
        return
      }

      if (url === '/api/systems') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          snap: {
            standby: standbyActive ? { since: Date.now(), by: 'miracle' } : null,
            claude: {
              preferred: 'subscription',
              live: 'subscription',
              fellBack: false,
              stalled: false,
              api: { id: 'api', ready: true, status: 'Ready' },
              subscription: { id: 'subscription', ready: true, status: 'Ready' },
            },
            deepseekRoute: {
              order: ['deepseek', 'opencode', 'openrouter'],
              live: 'deepseek',
              fellBack: false,
              stalled: false,
              model: 'deepseek-v4',
              sides: [{ id: 'deepseek', label: 'DeepSeek', rank: 1, ready: true, status: 'Ready' }],
            },
            accounts: [
              {
                id: 'claude',
                status: 'Near limit',
                note: '5 h 94%',
                plan: 'max',
                windows: [{ id: 'five_hour', label: '5h', pct: 94, resetsAt: Date.now() + 22 * 60_000, spanMs: 18000000, applies: true }],
              },
              {
                id: 'openrouter',
                status: 'Ready',
                note: '$12.40 left',
                money: { currency: 'USD', left: 12.4, spentDay: 0.15 },
              },
            ],
            grok: { installed: true, signedIn: false, keyed: false, enabled: true, level: 'warn', status: 'Signed out', note: 'Sign in required' },
            antigravity: { installed: true, signedIn: false, enabled: true, level: 'warn', status: 'Signed out', note: 'agy models: Please sign in', model: 'gemini-4-neon-high' },
            doctor: {
              findings: [
                {
                  id: 'f_llama_down',
                  severity: 'fault',
                  title: 'llama.cpp stopped',
                  fixes: [{ action: 'llama.start', label: 'Start llama.cpp', params: { profile: 'deep-iq4' } }],
                },
              ],
            },
          },
        }))
        return
      }

      if (url.startsWith('/api/systems/actions/') && req.method === 'POST') {
        const action = decodeURIComponent(url.slice('/api/systems/actions/'.length))
        const chunks: Buffer[] = []
        for await (const ch of req) chunks.push(ch as Buffer)
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        actionCalls.push({ action, headers: req.headers, body })
        if (action === 'standby.enter') standbyActive = true
        if (action === 'standby.leave') standbyActive = false
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: true, action }))
        return
      }

      if (url.startsWith('/api/lease')) {
        const chunks: Buffer[] = []
        for await (const ch of req) chunks.push(ch as Buffer)
        const raw = Buffer.concat(chunks).toString()
        const body = raw ? JSON.parse(raw) : {}
        leaseCalls.push({ method: req.method ?? 'GET', url, body })
        if (req.method === 'POST') {
          if (leaseBusy) {
            res.statusCode = 409
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify({ ok: false, error: 'GPU busy with another holder', code: 'conflict' }))
            return
          }
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ ok: true, profile: 'qwen4-vision', vision: true }))
          return
        }
        if (req.method === 'DELETE') {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ ok: true }))
          return
        }
      }

      res.statusCode = 404
      res.end()
    })

    await new Promise<void>((r) => talentSrv.listen(0, '127.0.0.1', r))
    const talentUrl = `http://127.0.0.1:${(talentSrv.address() as any).port}`

    const app = makeApp(() => actor)
    const core = makeCore(app)
    core.config.talentUrl = talentUrl
    registerAltar(core)
    const vigil = registerVigil(core, { timer: false })
    const tc = registerTalentControl(core, { disableGlance: true })

    try {
      // Non-owner blocked with 403 on all control plane routes
      actor = MEMBER
      for (const [method, path, body] of [
        ['GET', '/api/talent/control'],
        ['GET', '/api/talent/pathways'],
        ['POST', '/api/talent/standby', { enabled: true }],
        ['POST', '/api/talent/lease', { holder: 'member-try' }],
        ['DELETE', '/api/talent/lease?holder=member-try'],
        ['POST', '/api/talent/doctor/fix', { action: 'llama.start' }],
      ] as const) {
        const res = await app.request(path, {
          method,
          ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
        })
        assert.equal(res.status, 403, `${method} ${path} should forbid non-owner`)
      }

      // Owner reads full control plane + pathways
      actor = OWNER
      const ctrlRes = await app.request('/api/talent/control')
      assert.equal(ctrlRes.status, 200)
      const ctrlJson: any = await ctrlRes.json()
      assert.equal(ctrlJson.up, true)
      assert.equal(ctrlJson.ok, true)
      assert.equal(ctrlJson.local.profile, 'deep-iq4')
      assert.equal(ctrlJson.pathways.claude.windows[0].pct, 94)
      assert.equal(ctrlJson.pathways.openrouter.money.left, 12.4)
      assert.equal(ctrlJson.pathways.agy.signedIn, false)
      assert.equal(ctrlJson.doctorFixes.length, 1)
      assert.equal(ctrlJson.doctorFixes[0].action, 'llama.start')

      // Standby enter pauses Vigil and logs Scroll event
      const standbyOnRes = await app.request('/api/talent/standby', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, pauseHours: 12 }),
      })
      assert.equal(standbyOnRes.status, 200)
      const standbyOn: any = await standbyOnRes.json()
      assert.equal(standbyOn.standby, true)
      assert.equal(standbyOn.vigilPaused, true)
      assert.equal(actionCalls.at(-1)?.action, 'standby.enter')
      assert.equal(actionCalls.at(-1)?.headers['x-talent'], '1')
      const vigilPausedStatus = await vigil.status()
      assert.ok(vigilPausedStatus.pausedUntil)
      assert.equal(vigilPausedStatus.idle, false)
      assert.ok(core.scroll.query({ type: 'talent.standby', limit: 5 }).length >= 1)

      // Standby leave resumes Vigil
      const standbyOffRes = await app.request('/api/talent/standby', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      })
      assert.equal(standbyOffRes.status, 200)
      assert.equal(actionCalls.at(-1)?.action, 'standby.leave')
      assert.equal((await vigil.status()).pausedUntil, undefined)

      // Doctor fix rejects unlisted action
      const badFixRes = await app.request('/api/talent/doctor/fix', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'rm.everything' }),
      })
      assert.equal(badFixRes.status, 400)

      // Doctor fix executes allowlisted action directly for owner with x-talent & confirm:true
      const okFixRes = await app.request('/api/talent/doctor/fix', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'llama.start', findingId: 'f_llama_down' }),
      })
      assert.equal(okFixRes.status, 200)
      const fixCall = actionCalls.find((c) => c.action === 'llama.start')!
      assert.equal(fixCall.headers['x-talent'], '1')
      assert.equal(fixCall.body.confirm, true)
      assert.deepEqual(fixCall.body.params, { profile: 'deep-iq4' })
      assert.ok(core.scroll.query({ type: 'talent.doctor.fixed', limit: 5 }).length >= 1)

      // Doctor fix with openPetition: true opens an owner-only undoable:false Petition whose approval runs the fix
      const beforeFixes = actionCalls.filter((c) => c.action === 'llama.start').length
      const petRes = await app.request('/api/talent/doctor/fix', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'llama.start', openPetition: true }),
      })
      assert.equal(petRes.status, 200)
      const petJson: any = await petRes.json()
      assert.equal(petJson.petition.undoable, false)
      await core.services.altar.answer(petJson.petition.id, 0, OWNER)
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(actionCalls.filter((c) => c.action === 'llama.start').length, beforeFixes + 1)

      // Lease acquire + conflict + release
      const leaseOk = await app.request('/api/talent/lease', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ holder: 'test-holder', vision: true, ttlSec: 60 }),
      })
      assert.equal(leaseOk.status, 200)
      assert.equal((await leaseOk.json() as any).profile, 'qwen4-vision')

      leaseBusy = true
      const leaseConflict = await app.request('/api/talent/lease', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ holder: 'test-holder-2', vision: true }),
      })
      assert.equal(leaseConflict.status, 409)
      leaseBusy = false

      const delLease = await app.request('/api/talent/lease?holder=test-holder', { method: 'DELETE' })
      assert.equal(delLease.status, 200)
      assert.ok(leaseCalls.some((c) => c.method === 'DELETE' && c.url.includes('test-holder')))
    } finally {
      tc.dispose()
      talentSrv.close()
    }
  })

  it('runs Visual Seal Assay with claim -> multimodal image_url -> release in finally, escalates pass+visual-fail to doubt, and skips cleanly on 409 or Seraph down', async () => {
    let visualVerdict: { verdict: 'pass' | 'doubt' | 'fail'; issues: string[] } = {
      verdict: 'fail',
      issues: ['Blank white viewport below header', 'Error banner overlaps Save button'],
    }
    let claimResponse: { status: number; body: any } | null = null
    let capturedImageUrl = ''
    let capturedHeaders: any = null
    let capturedModel = ''

    const fake = await startFakeSeraph({
      claim: (body) => claimResponse ?? { status: 200, body: { ok: true, claim: { kind: body.kind, holder: body.holder, profile: 'qwen4-vl' }, moved: true, message: 'loaded' } },
      chat: (body, headers) => {
        capturedHeaders = headers
        capturedModel = body.model
        const userParts = body.messages[1].content
        capturedImageUrl = userParts.find((p: any) => p.type === 'image_url')?.image_url?.url ?? ''
        return { model: 'qwen4-vl', choices: [{ message: { role: 'assistant', content: JSON.stringify(visualVerdict) } }] }
      },
    })
    const events = (): string[] => fake.calls
      .filter((c) => c.path === '/api/engine/claim' || c.path === '/v1/chat/completions')
      .map((c) => (c.path === '/v1/chat/completions' ? 'vision.complete' : c.method === 'DELETE' ? 'claim.release' : 'claim.acquire'))

    const repo = makeTempRepo('visual-seal')
    const app = makeApp()
    const core = makeCore(app)
    defineVerifierSettings(core)
    assert.equal(core.settings.get('verifier.vision'), true)

    core.choir = {
      state: () => ({ provider: 'mock-text', reachable: true, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
      complete: async () => ({
        text: '{"verdict":"pass","reasons":["Diff matches brief"],"unmet":[]}',
        json: { verdict: 'pass', reasons: ['Diff matches brief'], unmet: [] },
        usage: { in: 10, out: 5 },
        model: 'mock-text',
      }),
    }

    const realSeraph = createChoir(core, { url: fake.url, disablePolling: true })
    core.services.choir = realSeraph

    const makeUiErrand = (id: string): Errand => ({
      id,
      project: 'demo',
      title: 'Render dashboard UI',
      worker: 'mock',
      state: 'working',
      brief: 'Update index.html\n\npreview: { command: "node -e \\"require(\'http\').createServer((_,r)=>r.end(\'ok\')).listen(process.env.PORT)\\"", url: "http://127.0.0.1:$PORT/" }',
      checklist: [],
      budget: {},
      spent: { tokens: 0, minutes: 0 },
      attempts: 1,
      createdAt: core.now(),
      updatedAt: core.now(),
    })

    try {
      // 1. Visual fail escalates text-pass to doubt and releases lease in finally
      const resFail = await verifyBeforeSeal(core, {
        errand: makeUiErrand('err_vis_1'),
        projectPath: repo,
        worktree: repo,
        diff: 'diff --git a/index.html b/index.html\n+<div>ok</div>',
        check: null,
        sandboxCtx: { sandboxMode: 'off', tmpDir: dataDir, hiddenDirs: [] },
        opts: {
          captureUrl: async () => ({
            ok: true,
            engine: 'cdp',
            problems: [],
            stats: { ...emptyStats(), textLength: 10, elements: 1, width: 100, height: 100, viewportWidth: 100, viewportHeight: 100 },
            screenshot: FAKE_PNG,
          }),
        },
      })

      assert.equal(resFail.ran, true)
      assert.ok(resFail.shotPng)
      assert.deepEqual(events(), ['claim.acquire', 'vision.complete', 'claim.release'])
      assert.equal(capturedModel, 'local')
      assert.equal(capturedHeaders['x-seraph-local-only'], '1')
      assert.equal(fake.calls.find((c) => c.method === 'POST' && c.path === '/api/engine/claim')?.body.holder, 'miracle:verifier:err_vis_1')
      assert.equal(capturedImageUrl, `data:image/png;base64,${FAKE_PNG.toString('base64')}`)
      assert.equal(resFail.verifier?.verdict, 'doubt')
      assert.equal(resFail.verifier?.visual?.verdict, 'fail')
      assert.equal(resFail.verifier?.visual?.model, 'qwen4-vl')
      assert.equal(resFail.verifier?.reasons[0], 'Blank white viewport below header')
      assert.equal(resFail.verifier?.reasons[1], 'Error banner overlaps Save button')
      assert.equal(resFail.verifier?.reasons[2], 'Diff matches brief')

      // 2. Claim 409 skips visual assay cleanly without failing the Seal
      fake.calls.length = 0
      claimResponse = { status: 409, body: { error: { message: 'GPU busy', type: 'seraph', code: 'conflict' } } }
      const resSkipped = await verifyBeforeSeal(core, {
        errand: makeUiErrand('err_vis_2'),
        projectPath: repo,
        worktree: repo,
        diff: 'diff --git a/index.html b/index.html\n+<div>ok</div>',
        check: null,
        sandboxCtx: { sandboxMode: 'off', tmpDir: dataDir, hiddenDirs: [] },
        opts: {
          captureUrl: async () => ({
            ok: true,
            engine: 'cdp',
            problems: [],
            stats: { ...emptyStats(), textLength: 10, elements: 1, width: 100, height: 100, viewportWidth: 100, viewportHeight: 100 },
            screenshot: FAKE_PNG,
          }),
        },
      })

      assert.equal(resSkipped.ran, true)
      assert.equal(resSkipped.verifier?.verdict, 'pass')
      assert.equal(resSkipped.verifier?.visual, undefined)
      assert.deepEqual(events(), ['claim.acquire'])

      // 3. Seraph down skips cleanly too
      claimResponse = null
      fake.state.up = false
      const resDown = await verifyBeforeSeal(core, {
        errand: makeUiErrand('err_vis_3'),
        projectPath: repo,
        worktree: repo,
        diff: 'diff --git a/index.html b/index.html\n+<div>ok</div>',
        check: null,
        sandboxCtx: { sandboxMode: 'off', tmpDir: dataDir, hiddenDirs: [] },
        opts: {
          captureUrl: async () => ({
            ok: true,
            engine: 'cdp',
            problems: [],
            stats: { ...emptyStats(), textLength: 10, elements: 1, width: 100, height: 100, viewportWidth: 100, viewportHeight: 100 },
            screenshot: FAKE_PNG,
          }),
        },
      })
      assert.equal(resDown.verifier?.verdict, 'pass')
      assert.equal(resDown.verifier?.visual, undefined)
    } finally {
      realSeraph.dispose()
      await fake.close()
    }
  })

  it('annotates ACP worker detection with Pathway Oracle quota/sign-in warnings without breaking absent Talent', async () => {
    const fakeBin = join(binDir, 'fake-acp')
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(join(fakeBin, 'claude'), '#!/bin/sh\necho "claude 1.2.3"\n', 'utf8')
    writeFileSync(join(fakeBin, 'claude-agent-acp'), '#!/bin/sh\nexit 0\n', 'utf8')
    writeFileSync(join(fakeBin, 'agy'), '#!/bin/sh\nif [ "$1" = "models" ]; then echo "gemini-4-neon-high\tGemini 4"; else echo "agy 0.9.0"; fi\n', 'utf8')
    chmodSync(join(fakeBin, 'claude'), 0o755)
    chmodSync(join(fakeBin, 'claude-agent-acp'), 0o755)
    chmodSync(join(fakeBin, 'agy'), 0o755)

    const prevPath = process.env.PATH
    process.env.PATH = `${fakeBin}:${prevPath}`
    clearDetectCache()

    try {
      const claudeWorker = createAcpWorker(claudeSpec)
      const agyWorker = createAcpWorker(agySpec)

      // Without talentControl in test env -> still works cleanly with no note
      const baseClaude = await claudeWorker.detect({ bypassCache: true })
      assert.equal(baseClaude.installed, true)
      assert.equal(baseClaude.note, undefined)

      // With talentControl stub -> annotates Claude 5h window and Agy signed-out status
      const mockTc: any = {
        async pathways() {
          return {
            available: true,
            claude: {
              fellBack: false,
              stalled: false,
              windows: [{ id: 'five_hour', label: '5h', pct: 94, resetsAt: Date.now() + 22 * 60_000 }],
            },
            agy: { signedIn: false, level: 'warn', status: 'Signed out' },
          }
        },
      }

      const claudeWarn = await (claudeWorker.detect as any)({ bypassCache: true, talentControl: mockTc })
      assert.equal(claudeWarn.installed, true)
      assert.match(claudeWarn.note ?? '', /Claude 5h window at 94%/)
      assert.match(claudeWarn.note ?? '', /resets in \d+m/)

      const agyWarn = await (agyWorker.detect as any)({ bypassCache: true, talentControl: mockTc })
      assert.equal(agyWarn.installed, true)
      assert.match(agyWarn.note ?? '', /Agy signed out in Talent/)
    } finally {
      process.env.PATH = prevPath
      clearDetectCache()
    }
  })
})
