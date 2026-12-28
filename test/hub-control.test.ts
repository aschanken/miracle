import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'
import type { Actor } from '../shared/types.ts'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-hub-control-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { makeCore } = await import('../server/core/core.ts')
const { requireYou } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/hub-control/index.ts')

const OWNER: Actor = { kind: 'you', role: 'owner', id: 'ash', name: 'Ash' }
const MEMBER: Actor = { kind: 'you', role: 'member', id: 'guest', name: 'Guest' }
const VIEWER: Actor = { kind: 'you', role: 'viewer', id: 'viewer', name: 'Viewer' }
const AGENT: Actor = { kind: 'agent', id: 'agent-1', name: 'Agent' }

function makeApp(getActor: () => Actor) {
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

async function reqJson(app: Hono, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => null)
  return { status: res.status, json }
}

function waitMs(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Hub Service Lifecycle & Remote Git Update (server/hub-control)', () => {
  it('enforces owner-only 403 on every route & tool, and 400 when confirm is missing', async () => {
    let actor: Actor = OWNER
    const app = makeApp(() => actor)
    const core = makeCore(app)
    register(core, {
      exec: async () => ({ ok: true, stdout: '', stderr: '' }),
      spawnDetached: () => {},
      exit: () => {},
      restartDelayMs: 10,
      invocationId: '',
    })

    const routes: [string, string, unknown?][] = [
      ['GET', '/api/hub/service'],
      ['POST', '/api/hub/service/check'],
      ['POST', '/api/hub/service/update', { confirm: true }],
      ['POST', '/api/hub/service/restart', { confirm: true }],
      ['POST', '/api/hub/service/stop', { confirm: true }],
      ['POST', '/api/hub/service/start'],
      ['POST', '/api/hub/services/talent/start'],
      ['POST', '/api/hub/services/talent/stop', { confirm: true }],
      ['POST', '/api/hub/services/llama/restart', { confirm: true }],
    ]

    for (const nonOwner of [MEMBER, VIEWER, AGENT]) {
      actor = nonOwner
      for (const [method, path, body] of routes) {
        const res = await reqJson(app, method, path, body)
        assert.equal(res.status, 403, `Expected 403 for ${nonOwner.kind}/${nonOwner.role} on ${method} ${path}`)
      }
      await assert.rejects(
        () => core.tools.call('hub.service.update', {}, { actor: nonOwner }),
        (err: any) => err instanceof ToolError && err.status === 403,
      )
    }

    actor = OWNER
    const confirmRoutes: [string, string][] = [
      ['POST', '/api/hub/service/update'],
      ['POST', '/api/hub/service/restart'],
      ['POST', '/api/hub/service/stop'],
      ['POST', '/api/hub/services/talent/stop'],
      ['POST', '/api/hub/services/talent/restart'],
      ['POST', '/api/hub/services/talent/update'],
      ['POST', '/api/hub/services/llama/stop'],
      ['POST', '/api/hub/services/llama/restart'],
    ]
    for (const [method, path] of confirmRoutes) {
      const noBody = await reqJson(app, method, path)
      assert.equal(noBody.status, 400, `Expected 400 without body for ${method} ${path}`)
      const falseConfirm = await reqJson(app, method, path, { confirm: false })
      assert.equal(falseConfirm.status, 400, `Expected 400 with confirm:false for ${method} ${path}`)
    }

    // Sanity check requireYou middleware is mounted
    assert.equal(typeof requireYou, 'function')
  })

  it('GET /api/hub/service & POST /api/hub/service/check return status, companions, and gracefully handle unavailable systemctl', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    let fetched = false
    let systemctlDown = false

    core.services.talent = {
      health: async () => ({ up: true, ok: true, model: 'qwen4-27b-iq4' }),
    }
    // The engine's state now comes from Seraph.
    core.choir = {
      complete: async () => { throw new Error('unused') },
      state: () => ({ provider: 'seraph', reachable: true, localReachable: true, localStatus: { engine: 'qwen', profile: 'deep-iq4' }, seraph: { url: 'http://127.0.0.1:6226', token: true, phase: 'ready' }, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
    } as any

    const calls: string[] = []
    register(core, {
      repoDir: '/mock/miracle',
      invocationId: '',
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(' ')}`)
        if (cmd === 'systemctl') {
          if (systemctlDown) return { ok: false, stdout: '', stderr: 'System has not been booted with systemd' }
          if (args.includes('miracle.service')) {
            return { ok: true, stdout: 'MainPID=4321\nActiveState=active\nSubState=running\n', stderr: '' }
          }
          if (args.includes('talent.service')) {
            return { ok: true, stdout: 'MainPID=9876\nActiveState=active\nSubState=running\n', stderr: '' }
          }
        }
        if (cmd === 'git') {
          if (args.includes('--is-inside-work-tree')) return { ok: true, stdout: 'true\n', stderr: '' }
          if (args.includes('--abbrev-ref') && args.includes('HEAD')) return { ok: true, stdout: 'main\n', stderr: '' }
          if (args.includes('rev-parse') && args.includes('HEAD') && !args.includes('--short')) {
            return { ok: true, stdout: '1111111111111111111111111111111111111111\n', stderr: '' }
          }
          if (args.includes('--short') && args.includes('HEAD')) return { ok: true, stdout: '1111111\n', stderr: '' }
          if (args.includes('--format=%cI')) return { ok: true, stdout: '2026-12-19T05:00:00Z\n', stderr: '' }
          if (args.includes('status') && args.includes('--porcelain')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('@{u}')) return { ok: true, stdout: 'origin/main\n', stderr: '' }
          if (args.includes('fetch')) {
            fetched = true
            return { ok: true, stdout: '', stderr: '' }
          }
          if (args.includes('rev-list')) {
            return { ok: true, stdout: fetched ? '0\t2\n' : '0\t0\n', stderr: '' }
          }
          if (args.includes('log') && args.includes('--oneline')) {
            return {
              ok: true,
              stdout: fetched ? '2222222 Add feature\n3333333 Fix bug\n' : '',
              stderr: '',
            }
          }
        }
        return { ok: true, stdout: '', stderr: '' }
      },
    })

    const initial = await reqJson(app, 'GET', '/api/hub/service')
    assert.equal(initial.status, 200)
    assert.equal(fetched, false, 'plain GET must not run git fetch')
    assert.equal(initial.json.unit, 'miracle.service')
    assert.equal(initial.json.active, true)
    assert.equal(initial.json.subState, 'running')
    assert.equal(initial.json.pid, 4321)
    assert.equal(initial.json.supervised, true)
    assert.equal(initial.json.git.isRepo, true)
    assert.equal(initial.json.git.branch, 'main')
    assert.equal(initial.json.git.shortCommit, '1111111')
    assert.equal(initial.json.git.dirty, false)
    assert.equal(initial.json.git.behind, 0)
    assert.equal(initial.json.companions.talent.unit, 'talent.service')
    assert.equal(initial.json.companions.talent.active, true)
    assert.equal(initial.json.companions.talent.up, true)
    assert.equal(initial.json.companions.talent.ok, true)
    assert.equal(initial.json.companions.talent.canControl, true)
    assert.equal(initial.json.companions.llama.up, true)
    assert.equal(initial.json.companions.llama.phase, 'ready')
    assert.equal(initial.json.companions.llama.profile, 'deep-iq4')
    assert.equal(initial.json.companions.llama.canControl, true)

    const checked = await reqJson(app, 'POST', '/api/hub/service/check')
    assert.equal(checked.status, 200)
    assert.equal(fetched, true)
    assert.ok(checked.json.git.checkedAt)
    assert.equal(checked.json.git.behind, 2)
    assert.deepEqual(checked.json.git.incoming, [
      { sha: '2222222', subject: 'Add feature' },
      { sha: '3333333', subject: 'Fix bug' },
    ])

    const scrollEvents = core.scroll.query({ type: 'hub.update.checked', limit: 5 })
    assert.ok(scrollEvents.length >= 1)
    assert.equal(scrollEvents[0].data?.behind, 2)

    // Degrades gracefully when systemctl is unavailable
    systemctlDown = true
    const degraded = await reqJson(app, 'GET', '/api/hub/service')
    assert.equal(degraded.status, 200)
    assert.equal(degraded.json.active, false)
    assert.equal(degraded.json.subState, 'unknown')
    assert.equal(degraded.json.supervised, false)
    assert.equal(degraded.json.companions.talent.canControl, false)

    // hub.service.status tool works
    const toolOut: any = await core.tools.call('hub.service.status', {}, { actor: OWNER })
    assert.equal(toolOut.unit, 'miracle.service')
    assert.equal(toolOut.git.behind, 2)
  })

  it('POST /api/hub/service/update refuses dirty tree (409), wrong branch (409), and handles already up-to-date', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    let porcelain = ' M server/index.ts\n?? untracked.txt\n'
    let branch = 'main'
    const detachedSpawns: string[] = []

    register(core, {
      repoDir: '/mock/miracle',
      invocationId: 'inv-1',
      spawnDetached: (cmd, args) => detachedSpawns.push(`${cmd} ${args.join(' ')}`),
      exec: async (cmd, args) => {
        if (cmd === 'systemctl') {
          return { ok: true, stdout: 'MainPID=100\nActiveState=active\nSubState=running\n', stderr: '' }
        }
        if (cmd === 'git') {
          if (args.includes('--is-inside-work-tree')) return { ok: true, stdout: 'true\n', stderr: '' }
          if (args.includes('--abbrev-ref') && args.includes('HEAD')) return { ok: true, stdout: `${branch}\n`, stderr: '' }
          if (args.includes('rev-parse') && args.includes('HEAD') && !args.includes('--short')) {
            return { ok: true, stdout: 'aaaaaaa0000000\n', stderr: '' }
          }
          if (args.includes('--short') && args.includes('HEAD')) return { ok: true, stdout: 'aaaaaaa\n', stderr: '' }
          if (args.includes('status') && args.includes('--porcelain')) return { ok: true, stdout: porcelain, stderr: '' }
          if (args.includes('@{u}')) return { ok: true, stdout: `origin/${branch}\n`, stderr: '' }
          if (args.includes('fetch')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('rev-list')) return { ok: true, stdout: '0\t0\n', stderr: '' }
        }
        return { ok: true, stdout: '', stderr: '' }
      },
    })

    // Dirty tree -> 409 listing files
    const dirtyRes = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(dirtyRes.status, 409)
    assert.match(dirtyRes.json.error, /server\/index\.ts/)
    assert.match(dirtyRes.json.error, /untracked\.txt/)

    // Non-main branch -> 409
    porcelain = ''
    branch = 'feat/other'
    const branchRes = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(branchRes.status, 409)
    assert.match(branchRes.json.error, /feat\/other/)

    // Clean main, behind === 0 -> 200 already up to date, no restart
    branch = 'main'
    const upToDate = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(upToDate.status, 200)
    assert.equal(upToDate.json.ok, true)
    assert.equal(upToDate.json.updated, false)
    assert.equal(upToDate.json.restarted, false)
    assert.equal(upToDate.json.summary, 'Miracle is already up to date.')
    assert.equal(upToDate.json.status.lastUpdate.updated, false)
    assert.equal(detachedSpawns.length, 0)

    // Detached HEAD -> 409
    branch = 'HEAD'
    const detachedRes = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(detachedRes.status, 409)
    assert.match(detachedRes.json.error, /detached HEAD/i)

    // allowBranch: true permits non-main branch
    branch = 'feat/other'
    const allowBranchRes = await reqJson(app, 'POST', '/api/hub/service/update', {
      confirm: true,
      allowBranch: true,
    })
    assert.equal(allowBranchRes.status, 200)
    assert.equal(allowBranchRes.json.updated, false)
  })

  it('POST /api/hub/service/update rejects concurrent update (409) and skips npm install when package files unchanged', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    let pulled = false
    let releaseFetch!: () => void
    const fetchGate = new Promise<void>((r) => {
      releaseFetch = r
    })
    let fetchStarted!: () => void
    const fetchStartedPromise = new Promise<void>((r) => {
      fetchStarted = r
    })
    const npmCalls: string[][] = []

    register(core, {
      repoDir: '/mock/miracle',
      invocationId: '',
      exec: async (cmd, args) => {
        if (cmd === 'systemctl') return { ok: false, stdout: '', stderr: 'no systemd' }
        if (cmd === 'git') {
          if (args.includes('--is-inside-work-tree')) return { ok: true, stdout: 'true\n', stderr: '' }
          if (args.includes('--abbrev-ref') && args.includes('HEAD')) return { ok: true, stdout: 'main\n', stderr: '' }
          if (args.includes('rev-parse') && args.includes('HEAD') && !args.includes('--short')) {
            return { ok: true, stdout: pulled ? '22222222\n' : '11111111\n', stderr: '' }
          }
          if (args.includes('--short') && args.includes('HEAD')) {
            return { ok: true, stdout: pulled ? '2222222\n' : '1111111\n', stderr: '' }
          }
          if (args.includes('status') && args.includes('--porcelain')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('@{u}')) return { ok: true, stdout: 'origin/main\n', stderr: '' }
          if (args.includes('fetch')) {
            fetchStarted()
            await fetchGate
            return { ok: true, stdout: '', stderr: '' }
          }
          if (args.includes('rev-list')) return { ok: true, stdout: pulled ? '0\t0\n' : '0\t1\n', stderr: '' }
          if (args.includes('diff') && args.includes('--name-only')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('pull')) {
            pulled = true
            return { ok: true, stdout: 'Fast-forward\n', stderr: '' }
          }
        }
        if (cmd === 'npm') {
          npmCalls.push(args)
          return { ok: true, stdout: 'ok\n', stderr: '' }
        }
        return { ok: true, stdout: '', stderr: '' }
      },
    })

    const firstReq = reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    await fetchStartedPromise

    const secondReq = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(secondReq.status, 409)
    assert.match(secondReq.json.error, /already running/i)

    releaseFetch()
    const firstRes = await firstReq
    assert.equal(firstRes.status, 200)
    assert.equal(firstRes.json.updated, true)
    assert.equal(firstRes.json.restarted, false)
    assert.deepEqual(npmCalls, [['run', 'build']])
  })

  it('POST /api/hub/service/update runs fetch -> ff-only pull -> npm install -> build -> scheduled restart + Scroll', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    let pulled = false
    const execLog: { cmd: string; args: string[]; env?: Record<string, string | undefined>; cwd?: string }[] = []
    const detachedSpawns: { cmd: string; args: string[] }[] = []

    register(core, {
      repoDir: '/mock/miracle',
      invocationId: 'inv-2',
      restartDelayMs: 25,
      spawnDetached: (cmd, args) => detachedSpawns.push({ cmd, args }),
      exec: async (cmd, args, runOpts) => {
        execLog.push({ cmd, args, env: runOpts?.env, cwd: runOpts?.cwd })
        if (cmd === 'systemctl') {
          return { ok: true, stdout: 'MainPID=555\nActiveState=active\nSubState=running\n', stderr: '' }
        }
        if (cmd === 'git') {
          if (args.includes('--is-inside-work-tree')) return { ok: true, stdout: 'true\n', stderr: '' }
          if (args.includes('--abbrev-ref') && args.includes('HEAD')) return { ok: true, stdout: 'main\n', stderr: '' }
          if (args.includes('rev-parse') && args.includes('HEAD') && !args.includes('--short')) {
            return { ok: true, stdout: pulled ? 'bbbbbbb9999\n' : 'aaaaaaa0000\n', stderr: '' }
          }
          if (args.includes('--short') && args.includes('HEAD')) {
            return { ok: true, stdout: pulled ? 'bbbbbbb\n' : 'aaaaaaa\n', stderr: '' }
          }
          if (args.includes('status') && args.includes('--porcelain')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('@{u}')) return { ok: true, stdout: 'origin/main\n', stderr: '' }
          if (args.includes('fetch')) return { ok: true, stdout: '', stderr: '' }
          if (args.includes('rev-list')) return { ok: true, stdout: pulled ? '0\t0\n' : '0\t3\n', stderr: '' }
          if (args.includes('diff') && args.includes('--name-only')) return { ok: true, stdout: 'package.json\n', stderr: '' }
          if (args.includes('pull')) {
            pulled = true
            return { ok: true, stdout: 'Fast-forward\n', stderr: '' }
          }
          if (args.includes('log') && args.includes('--oneline')) return { ok: true, stdout: '', stderr: '' }
        }
        if (cmd === 'npm') return { ok: true, stdout: 'ok\n', stderr: '' }
        return { ok: true, stdout: '', stderr: '' }
      },
    })

    const res = await reqJson(app, 'POST', '/api/hub/service/update', { confirm: true })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.updated, true)
    assert.equal(res.json.restarted, true)
    assert.equal(res.json.from, 'aaaaaaa')
    assert.equal(res.json.to, 'bbbbbbb')
    assert.equal(res.json.summary, 'Miracle updated from aaaaaaa to bbbbbbb.')
    assert.equal(res.json.status.git.shortCommit, 'bbbbbbb')
    assert.equal(res.json.status.lastUpdate.ok, true)
    assert.equal(res.json.status.updating, false)

    // Verify fetch, ff-only pull, npm install, npm run build ran in order
    const fetchCall = execLog.find((c) => c.cmd === 'git' && c.args.includes('fetch'))
    assert.ok(fetchCall)
    assert.equal(fetchCall.env?.GIT_TERMINAL_PROMPT, '0')

    const pullCall = execLog.find((c) => c.cmd === 'git' && c.args.includes('pull'))
    assert.ok(pullCall)
    assert.ok(pullCall.args.includes('--ff-only'))
    assert.equal(pullCall.env?.GIT_TERMINAL_PROMPT, '0')

    const installCall = execLog.find((c) => c.cmd === 'npm' && c.args[0] === 'install')
    assert.ok(installCall)
    assert.deepEqual(installCall.args, ['install', '--no-audit', '--no-fund'])

    const buildCall = execLog.find((c) => c.cmd === 'npm' && c.args[0] === 'run')
    assert.ok(buildCall)
    assert.deepEqual(buildCall.args, ['run', 'build'])

    // Scroll events emitted
    const startedEv = core.scroll.query({ type: 'hub.update.started', limit: 5 })
    const updatedEv = core.scroll.query({ type: 'hub.updated', limit: 5 })
    assert.ok(startedEv.length >= 1)
    assert.ok(updatedEv.length >= 1)
    assert.equal(updatedEv[0].summary, 'Miracle updated from aaaaaaa to bbbbbbb.')

    // Restart scheduled after delay
    assert.equal(detachedSpawns.length, 0)
    await waitMs(50)
    assert.equal(detachedSpawns.length, 1)
    assert.equal(detachedSpawns[0].cmd, 'systemctl')
    assert.deepEqual(detachedSpawns[0].args, ['--user', 'restart', 'miracle.service'])
  })

  it('POST /api/hub/service/restart, /stop, /start work for supervised and unsupervised modes', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    let supervised = true
    const spawns: { cmd: string; args: string[] }[] = []
    const exits: number[] = []

    register(core, {
      restartDelayMs: 15,
      invocationId: '',
      spawnDetached: (cmd, args) => spawns.push({ cmd, args }),
      exit: (code = 0) => exits.push(code),
      exec: async (cmd) => {
        if (cmd === 'systemctl') {
          return supervised
            ? { ok: true, stdout: 'MainPID=888\nActiveState=active\nSubState=running\n', stderr: '' }
            : { ok: false, stdout: '', stderr: 'no systemd' }
        }
        return { ok: true, stdout: '', stderr: '' }
      },
    })

    const startRes = await reqJson(app, 'POST', '/api/hub/service/start')
    assert.equal(startRes.status, 200)
    assert.equal(startRes.json.alreadyRunning, true)
    assert.equal(startRes.json.action, 'start')

    const restartSup = await reqJson(app, 'POST', '/api/hub/service/restart', { confirm: true })
    assert.equal(restartSup.status, 200)
    assert.equal(restartSup.json.supervised, true)

    const stopSup = await reqJson(app, 'POST', '/api/hub/service/stop', { confirm: true })
    assert.equal(stopSup.status, 200)
    assert.equal(stopSup.json.supervised, true)

    await waitMs(40)
    assert.deepEqual(spawns, [
      { cmd: 'systemctl', args: ['--user', 'restart', 'miracle.service'] },
      { cmd: 'systemctl', args: ['--user', 'stop', 'miracle.service'] },
    ])
    assert.equal(exits.length, 0)

    // Unsupervised fallback invokes exit(0)
    supervised = false
    const stopUnsup = await reqJson(app, 'POST', '/api/hub/service/stop', { confirm: true })
    assert.equal(stopUnsup.status, 200)
    assert.equal(stopUnsup.json.supervised, false)
    await waitMs(40)
    assert.deepEqual(exits, [0])

    assert.ok(core.scroll.query({ type: 'hub.restarting', limit: 5 }).length >= 1)
    assert.ok(core.scroll.query({ type: 'hub.stopping', limit: 5 }).length >= 2)
  })

  it('POST /api/hub/services/:target/:action enforces allowlists and controls talent & llama cleanly', async () => {
    const app = makeApp(() => OWNER)
    const core = makeCore(app)
    core.config.talentUrl = 'http://127.0.0.1:7420'

    let talentUp = true
    let talentHasUpdateAction = true
    let talentRepoDirty = false
    const fetchCalls: { url: string; headers: any; body: any }[] = []
    const execCalls: { cmd: string; args: string[]; cwd?: string }[] = []

    core.services.talent = {
      health: async () => ({ up: talentUp, ok: talentUp }),
    }

    register(core, {
      talentDir: '/mock/talent',
      exec: async (cmd, args, runOpts) => {
        execCalls.push({ cmd, args, cwd: runOpts?.cwd })
        if (cmd === 'git' && args.includes('--porcelain')) {
          return { ok: true, stdout: talentRepoDirty ? ' M server.ts\n' : '', stderr: '' }
        }
        return { ok: true, stdout: '', stderr: '' }
      },
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url)
        fetchCalls.push({
          url: u,
          headers: init?.headers,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        if (!talentUp) {
          throw new Error('ECONNREFUSED')
        }
        if (u.endsWith('/api/systems/actions/talent.update') && !talentHasUpdateAction) {
          return new Response(JSON.stringify({ error: 'unknown action' }), { status: 404 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }) as typeof fetch,
    })

    // Invalid targets/actions -> 400
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/unknown/start')).status, 400)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/talent/nuke', { confirm: true })).status, 400)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/llama/update', { confirm: true })).status, 400)

    // talent start/stop/restart
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/talent/start')).status, 200)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/talent/stop', { confirm: true })).status, 200)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/talent/restart', { confirm: true })).status, 200)
    assert.deepEqual(execCalls.slice(0, 3), [
      { cmd: 'systemctl', args: ['--user', 'start', 'talent.service'], cwd: undefined },
      { cmd: 'systemctl', args: ['--user', 'stop', 'talent.service'], cwd: undefined },
      { cmd: 'systemctl', args: ['--user', 'restart', 'talent.service'], cwd: undefined },
    ])

    // talent update via Talent HTTP action
    const tUpdate1 = await reqJson(app, 'POST', '/api/hub/services/talent/update', { confirm: true })
    assert.equal(tUpdate1.status, 200)
    assert.equal(fetchCalls[0].url, 'http://127.0.0.1:7420/api/systems/actions/talent.update')
    assert.equal(fetchCalls[0].headers['x-talent'], '1')
    assert.equal(fetchCalls[0].body.confirm, true)

    // talent update fallback when Talent has no update action (or is down): refuses dirty tree (409)
    talentHasUpdateAction = false
    talentRepoDirty = true
    const tUpdateDirty = await reqJson(app, 'POST', '/api/hub/services/talent/update', { confirm: true })
    assert.equal(tUpdateDirty.status, 409)
    assert.match(tUpdateDirty.json.error, /server\.ts/)

    // talent update fallback when clean
    talentRepoDirty = false
    execCalls.length = 0
    const tUpdateFallback = await reqJson(app, 'POST', '/api/hub/services/talent/update', { confirm: true })
    assert.equal(tUpdateFallback.status, 200)
    assert.deepEqual(
      execCalls.map((c) => [c.cmd, ...c.args]),
      [
        ['git', '-C', '/mock/talent', 'status', '--porcelain'],
        ['git', '-C', '/mock/talent', 'pull', '--ff-only'],
        ['npm', 'run', 'build'],
        ['systemctl', '--user', 'restart', 'talent.service'],
      ],
    )

    // llama start/stop/restart go to Seraph's engine actions; anything but start carries Seraph's confirmation header
    const engineCalls: [string, boolean][] = []
    let seraphUp = true
    core.services.choir = {
      client: {
        action: async (id: string, confirm: boolean) => {
          if (!seraphUp) throw Object.assign(new Error('Seraph is not answering'), { unreachable: true, status: 503 })
          engineCalls.push([id, confirm])
          return { message: 'done' }
        },
      },
    }
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/llama/start')).status, 200)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/llama/stop', { confirm: true })).status, 200)
    assert.equal((await reqJson(app, 'POST', '/api/hub/services/llama/restart', { confirm: true })).status, 200)
    assert.deepEqual(engineCalls, [['start', false], ['stop', true], ['restart', true]])

    // llama returns 503 when Seraph is offline
    seraphUp = false
    const llamaOffline = await reqJson(app, 'POST', '/api/hub/services/llama/restart', { confirm: true })
    assert.equal(llamaOffline.status, 503)

    // Scroll logs hub.service.action
    const actionEvents = core.scroll.query({ type: 'hub.service.action', limit: 20 })
    assert.ok(actionEvents.length >= 7)
  })
})
