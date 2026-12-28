import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-replay-cost-test-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-replay-cost-repos-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')

function makeTempGitRepo(name: string): string {
  const dir = join(reposDir, name)
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@local'])
  writeFileSync(join(dir, 'README.md'), '# Replay Cost Repo\n', 'utf8')
  execFileSync('git', ['-C', dir, 'add', '.'])
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'])
  return dir
}

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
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

function toLocalDay(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
})

describe('Errand replay and cost reports', () => {
  it('merges and orders timeline for a real mock errand including post-merge branch commits and Seal check', async () => {
    const repo = makeTempGitRepo('replay-e2e')
    const app = makeApp()
    const core = makeCore(app)

    core.services.ladder = {
      get: (id: string) => (id === 'proj-e2e' ? { id: 'proj-e2e', path: repo, dispensation: 'ask_first', remembrance: [] } : null),
      node: (p: string, n: string) =>
        p === 'proj-e2e' && n === '1.1' ? { id: '1.1', title: 'Write hello', done_when: 'test -f hello.txt' } : null,
      appendLedger: () => {},
      setNodeStatus: () => {},
      errandDir: (_p: string, eid: string) => join(repo, '.project', 'errands', eid),
    }

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    const createRes = await app.request('/api/errands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'proj-e2e',
        title: 'Create hello file',
        brief: 'Please write `hello.txt` with a greeting.',
        node: '1.1',
        worker: 'mock',
        start: true,
      }),
    })
    assert.equal(createRes.status, 201)
    const created: any = await createRes.json()

    await waitUntil(async () => {
      const r: any = await (await app.request(`/api/errands/${created.id}`)).json()
      return r.state === 'review_ready'
    })

    // Approve merges the errand branch (--no-ff) and removes the worktree; replay must still recover commits.
    const approveRes = await app.request(`/api/errands/${created.id}/approve`, { method: 'POST' })
    assert.equal(approveRes.status, 200)

    const replayRes = await app.request(`/api/errands/${created.id}/replay`)
    assert.equal(replayRes.status, 200)
    const replay: any = await replayRes.json()

    assert.equal(replay.errand, created.id)
    assert.equal(replay.project, 'proj-e2e')
    assert.equal(replay.state, 'done')
    assert.ok(Array.isArray(replay.timeline) && replay.timeline.length >= 6)

    // Strictly ordered chronologically.
    for (let i = 1; i < replay.timeline.length; i++) {
      assert.ok(
        Date.parse(replay.timeline[i - 1].at) <= Date.parse(replay.timeline[i].at),
        `timeline out of order at ${i}: ${replay.timeline[i - 1].at} > ${replay.timeline[i].at}`,
      )
    }

    const kinds = new Set(replay.timeline.map((e: any) => e.kind))
    assert.ok(kinds.has('step'), 'expected step entries')
    assert.ok(kinds.has('message'), 'expected message entries')
    assert.ok(kinds.has('commit'), 'expected branch commit entries after --no-ff merge')
    assert.ok(kinds.has('scroll'), 'expected scroll entries')
    assert.ok(kinds.has('check'), 'expected Seal check entry')

    // Redundant errand.message scroll echoes should be deduplicated.
    const dupScrollMsgs = replay.timeline.filter(
      (e: any) => e.kind === 'scroll' && e.detail?.type === 'errand.message',
    )
    assert.equal(dupScrollMsgs.length, 0)

    // Clean fast passing errand should have no `why` failure/stall/petition hints.
    assert.deepEqual(replay.why, [])

    // Unknown errand returns 404.
    const missingRes = await app.request('/api/errands/err_does_not_exist/replay')
    assert.equal(missingRes.status, 404)

    await core.services.ophanim.dispose()
  })

  it('fires all three replay `why` hints (first failing check, stall without commit, petition raised) and merges progress', async () => {
    const repo = makeTempGitRepo('replay-hints')
    const app = makeApp()
    const core = makeCore(app)

    core.services.ladder = {
      get: (id: string) => (id === 'proj-hints' ? { id: 'proj-hints', path: repo, dispensation: 'ask_first', remembrance: [] } : null),
    }

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    // Create a branch with one commit at a known timestamp (T+1m).
    const baseMs = Date.parse('2026-12-16T10:00:00.000Z')
    const isoAt = (min: number) => new Date(baseMs + min * 60_000).toISOString()

    const branch = 'errand/err_hints_1'
    execFileSync('git', ['-C', repo, 'checkout', '-b', branch], { stdio: 'pipe' })
    writeFileSync(join(repo, 'work.txt'), 'first step\n', 'utf8')
    execFileSync('git', ['-C', repo, 'add', 'work.txt'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repo, 'commit', '-m', 'Add work file\n\nTask: 2.1'], {
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: isoAt(1),
        GIT_COMMITTER_DATE: isoAt(1),
      },
    })
    execFileSync('git', ['-C', repo, 'checkout', 'main'], { stdio: 'pipe' })

    // Insert errand with failing Seal directly in DB at controlled timestamps.
    const seal = {
      check: { command: 'npm test', exitCode: 2, output: 'AssertionError: boom' },
      diffSummary: 'Check failed after 2 attempts.',
      filesChanged: 1,
      verdict: 'fail',
      sealedAt: isoAt(9.5),
    }
    core.db.prepare(
      `INSERT INTO errands
         (id, project, title, node, worker, model, state, brief, branch, base_branch, summary, checklist_json, seal_json, budget_json, spent_json, attempts, want_run, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, '{}', ?, 2, 0, ?, ?)`,
    ).run(
      'err_hints_1',
      'proj-hints',
      'Fix auth flow',
      '2.1',
      'mock',
      'mock',
      'failed',
      'Fix auth',
      branch,
      'main',
      seal.diffSummary,
      JSON.stringify(seal),
      JSON.stringify({ tokens: 400, minutes: 9.5 }),
      isoAt(0),
      isoAt(10),
    )

    // Steps:
    // T+0m: worker_started -> commit comes at T+1m (within 5m stall window, so NOT a stall).
    // T+2m: permission -> NO commit after T+2m until T+9.6m failed (7.6m >= 5m stall window -> STALL HINT!).
    // T+8m: check_failed (attempt 1) -> FIRST FAILING CHECK HINT!
    // T+9m: check_failed (attempt 2) -> must NOT trigger a second first_failing_check hint.
    // T+9.6m: failed
    const insStep = core.db.prepare(
      'INSERT INTO errand_steps (errand, ts, step, detail_json) VALUES (?, ?, ?, ?)',
    )
    insStep.run('err_hints_1', isoAt(0), 'created', JSON.stringify({ worker: 'mock', node: '2.1' }))
    insStep.run('err_hints_1', isoAt(0.1), 'worker_started', JSON.stringify({ worker: 'mock', sandboxed: true }))
    insStep.run('err_hints_1', isoAt(2), 'permission', JSON.stringify({ tool: 'bash', decision: 'petition', reason: 'Needs install' }))
    insStep.run('err_hints_1', isoAt(7.5), 'check_run', JSON.stringify({ command: 'npm test' }))
    insStep.run('err_hints_1', isoAt(8), 'check_failed', JSON.stringify({ attempt: 1, exitCode: 1 }))
    insStep.run('err_hints_1', isoAt(9), 'check_failed', JSON.stringify({ attempt: 2, exitCode: 2 }))
    insStep.run('err_hints_1', isoAt(9.6), 'failed', JSON.stringify({ error: 'Check failed twice' }))

    // Message at T+1.5m
    core.db.prepare(
      'INSERT INTO errand_messages (errand, ts, role, kind, text, data_json) VALUES (?, ?, ?, ?, ?, NULL)',
    ).run('err_hints_1', isoAt(1.5), 'worker', 'text', 'Created work.txt and preparing tests.')

    // Scroll lines: progress report at T+3m + petition.opened at T+4m
    const insScroll = core.db.prepare(
      `INSERT INTO scroll (ts, type, actor_kind, actor_id, actor_name, project, errand, summary, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    insScroll.run(
      isoAt(3),
      'errand.progress',
      'agent',
      'worker:err_hints_1',
      'mock',
      'proj-hints',
      'err_hints_1',
      'Wiring auth middleware tests',
      JSON.stringify({ doing: 'Wiring auth middleware tests', done: ['Add work file'], next: ['Run tests'], percent: 50 }),
    )
    insScroll.run(
      isoAt(4),
      'petition.opened',
      'agent',
      'scryer:err_hints_1',
      'Scryer',
      'proj-hints',
      'err_hints_1',
      'Petition opened: Allow npm install?',
      JSON.stringify({ id: 'pet_test_1', undoable: false }),
    )
    insScroll.run(
      isoAt(5),
      'petition.opened',
      'agent',
      'scryer:err_hints_1',
      'Scryer',
      'proj-hints',
      'err_hints_1',
      'Petition opened: Extend budget?',
      JSON.stringify({ id: 'pet_test_2', undoable: false }),
    )

    const res = await app.request('/api/errands/err_hints_1/replay')
    assert.equal(res.status, 200)
    const replay: any = await res.json()

    // All 6 timeline kinds present and strictly ordered.
    const kinds = new Set(replay.timeline.map((e: any) => e.kind))
    for (const k of ['step', 'commit', 'message', 'progress', 'scroll', 'check']) {
      assert.ok(kinds.has(k), `missing kind ${k}`)
    }
    for (let i = 1; i < replay.timeline.length; i++) {
      assert.ok(Date.parse(replay.timeline[i - 1].at) <= Date.parse(replay.timeline[i].at))
    }

    // Commit parsed Task trailer.
    const commitEntry = replay.timeline.find((e: any) => e.kind === 'commit')
    assert.equal(commitEntry.detail.task, '2.1')

    // All 3 hints fired exactly as specified.
    const stallHints = replay.why.filter((w: any) => w.kind === 'stall_without_commit')
    assert.equal(stallHints.length, 1)
    assert.equal(replay.timeline[stallHints[0].index].kind, 'step')
    assert.equal(replay.timeline[stallHints[0].index].detail.step, 'permission')
    assert.equal(replay.timeline[stallHints[0].index].why, 'stall_without_commit')

    const petHints = replay.why.filter((w: any) => w.kind === 'petition_raised')
    assert.equal(petHints.length, 2)
    assert.equal(replay.timeline[petHints[0].index].detail.type, 'petition.opened')
    assert.equal(replay.timeline[petHints[0].index].why, 'petition_raised')
    assert.equal(replay.timeline[petHints[1].index].why, 'petition_raised')

    const failHints = replay.why.filter((w: any) => w.kind === 'first_failing_check')
    assert.equal(failHints.length, 1)
    assert.equal(replay.timeline[failHints[0].index].kind, 'check')
    assert.equal(replay.timeline[failHints[0].index].detail.attempt, 1)
    assert.equal(replay.timeline[failHints[0].index].at, isoAt(8))
    assert.equal(replay.timeline[failHints[0].index].why, 'first_failing_check')

    await core.services.ophanim.dispose()
  })

  it('sums costs by day, worker, errand, and project, and reports pricing: unknown without brief p', async () => {
    const app = makeApp()
    const core = makeCore(app)
    registerSeraph(core, { disablePolling: true })
    registerOphanim(core)

    const nowMs = Date.now()
    const todayIso = new Date(nowMs - 60_000).toISOString()
    const threeDaysAgoIso = new Date(nowMs - 3 * 86_400_000).toISOString()
    const oldIso = new Date(nowMs - 45 * 86_400_000).toISOString()
    const todayKey = toLocalDay(todayIso)
    const threeDaysKey = toLocalDay(threeDaysAgoIso)

    // Seed errands in proj-cost-a and proj-cost-b.
    const insErrand = core.db.prepare(
      `INSERT INTO errands
         (id, project, title, worker, model, state, brief, checklist_json, budget_json, spent_json, attempts, want_run, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'done', 'brief', '[]', ?, ?, 0, 0, ?, ?)`,
    )
    insErrand.run(
      'err_cost_a1',
      'proj-cost-a',
      'Local refactor',
      'pi',
      'qwen-local',
      JSON.stringify({ tokens: 5000, minutes: 30 }),
      JSON.stringify({ tokens: 800, minutes: 2.5 }),
      threeDaysAgoIso,
      threeDaysAgoIso,
    )
    insErrand.run(
      'err_cost_a2',
      'proj-cost-a',
      'Cloud audit',
      'claude',
      'claude-sonnet-4',
      JSON.stringify({ tokens: 20000, minutes: 45 }),
      JSON.stringify({ tokens: 1500, minutes: 4.0 }),
      todayIso,
      todayIso,
    )
    insErrand.run(
      'err_cost_b1',
      'proj-cost-b',
      'Other project task',
      'agy',
      'gemini',
      JSON.stringify({}),
      JSON.stringify({ tokens: 600, minutes: 1.5 }),
      todayIso,
      todayIso,
    )

    // Seed Scroll `seraph.call` lines (all cloudUsd: 0 as current Seraph writes before brief p).
    const insScroll = core.db.prepare(
      `INSERT INTO scroll (ts, type, actor_kind, actor_id, project, errand, summary, data)
       VALUES (?, 'choir.call', 'system', 'miracle', ?, ?, 'call', ?)`,
    )
    // proj-cost-a: 3 days ago, tied to err_cost_a1 (local)
    insScroll.run(
      threeDaysAgoIso,
      'proj-cost-a',
      'err_cost_a1',
      JSON.stringify({ lane: 'errands', model: 'qwen-local', tokensIn: 100, tokensOut: 50, tokens: 150, ms: 30_000, cloudUsd: 0 }),
    )
    // proj-cost-a: today, tied to err_cost_a2 (local scryer summary call)
    insScroll.run(
      todayIso,
      'proj-cost-a',
      'err_cost_a2',
      JSON.stringify({ lane: 'errands', model: 'qwen-local', tokensIn: 200, tokensOut: 100, tokens: 300, ms: 60_000, cloudUsd: 0 }),
    )
    // proj-cost-a: 45 days ago -> must be excluded from ?days=30
    insScroll.run(
      oldIso,
      'proj-cost-a',
      null,
      JSON.stringify({ lane: 'you', model: 'qwen-local', tokensIn: 9999, tokensOut: 9999, tokens: 19998, ms: 120_000, cloudUsd: 0 }),
    )
    // proj-cost-b: today
    insScroll.run(
      todayIso,
      'proj-cost-b',
      'err_cost_b1',
      JSON.stringify({ lane: 'errands', model: 'qwen-local', tokensIn: 40, tokensOut: 20, tokens: 60, ms: 15_000, cloudUsd: 0 }),
    )

    // 1. Project-scoped cost report (brief p is merged, so Seraph's price table makes pricing known)
    const projRes = await app.request('/api/projects/proj-cost-a/costs?days=30')
    assert.equal(projRes.status, 200)
    const projReport: any = await projRes.json()

    assert.equal(projReport.project, 'proj-cost-a')
    assert.equal(projReport.days, 30)
    assert.equal(projReport.pricing, 'known')
    assert.equal(projReport.total.calls, 2)
    assert.equal(projReport.total.tokensIn, 300)
    assert.equal(projReport.total.tokensOut, 150)
    assert.equal(projReport.total.tokens, 300 + 150 + 800 + 1500)
    assert.equal(projReport.total.cloudUsd, 0)
    assert.equal(projReport.total.minutes, 2.5 + 4.0 + 0.5 + 1.0)

    // Local totals include local seraph calls (2 calls, 450 tok) + local pi errand (800 tok), NOT cloud claude errand (1500 tok).
    assert.equal(projReport.local.calls, 2)
    assert.equal(projReport.local.tokens, 450 + 800)

    // By day (2 distinct days sorted ascending).
    assert.equal(projReport.byDay.length, 2)
    assert.equal(projReport.byDay[0].day, threeDaysKey)
    assert.equal(projReport.byDay[0].calls, 1)
    assert.equal(projReport.byDay[0].tokens, 150 + 800)
    assert.equal(projReport.byDay[0].minutes, 3.0)
    assert.equal(projReport.byDay[1].day, todayKey)
    assert.equal(projReport.byDay[1].calls, 1)
    assert.equal(projReport.byDay[1].tokens, 300 + 1500)
    assert.equal(projReport.byDay[1].minutes, 5.0)

    // By worker: claude (1500 tok), pi (800 tok), seraph (450 tok).
    const wMap = new Map<string, any>(projReport.byWorker.map((w: any) => [w.worker, w]))
    assert.equal(wMap.get('claude').where, 'cloud')
    assert.equal(wMap.get('claude').tokens, 1500)
    assert.equal(wMap.get('claude').errands, 1)
    assert.equal(wMap.get('claude').cloudUsd, 0)
    assert.equal(wMap.get('pi').where, 'local')
    assert.equal(wMap.get('pi').tokens, 800)
    assert.equal(wMap.get('seraph').where, 'local')
    assert.equal(wMap.get('seraph').calls, 2)
    assert.equal(wMap.get('seraph').tokens, 450)

    // By errand: combines worker spent + seraph.call for each errand.
    const eMap = new Map<string, any>(projReport.byErrand.map((e: any) => [e.errand, e]))
    assert.equal(eMap.get('err_cost_a2').title, 'Cloud audit')
    assert.equal(eMap.get('err_cost_a2').tokens, 1500 + 300)
    assert.equal(eMap.get('err_cost_a2').minutes, 5.0)
    assert.equal(eMap.get('err_cost_a2').cloudUsd, 0)
    assert.equal(eMap.get('err_cost_a1').title, 'Local refactor')
    assert.equal(eMap.get('err_cost_a1').tokens, 800 + 150)
    assert.equal(eMap.get('err_cost_a1').minutes, 3.0)

    // 2. Cross-project cost report
    const allRes = await app.request('/api/costs?days=30')
    assert.equal(allRes.status, 200)
    const allReport: any = await allRes.json()
    assert.equal(allReport.pricing, 'known')
    assert.equal(allReport.total.cloudUsd, 0)
    assert.ok(Array.isArray(allReport.byProject))
    const pMap = new Map<string, any>(allReport.byProject.map((p: any) => [p.project, p]))
    assert.equal(pMap.get('proj-cost-a').tokens, 2750)
    assert.equal(pMap.get('proj-cost-b').tokens, 660)

    // 3. Invalid `days` query rejected with 400; empty project returns zeroes cleanly.
    assert.equal((await app.request('/api/projects/proj-cost-a/costs?days=0')).status, 400)
    assert.equal((await app.request('/api/costs?days=abc')).status, 400)
    const emptyRes = await app.request('/api/projects/proj-empty/costs?days=7')
    assert.equal(emptyRes.status, 200)
    const emptyBody: any = await emptyRes.json()
    assert.equal(emptyBody.days, 7)
    assert.equal(emptyBody.total.calls, 0)
    assert.equal(emptyBody.total.tokens, 0)
    assert.equal(emptyBody.pricing, 'known')

    // 4. Known pricing when brief p `seraph_spend` table is present (no double counting).
    // brief p (merged) already created `seraph_spend`: write rows in its real shape.
    const cloudCallTs = new Date(nowMs - 10_000).toISOString()
    // A cloud `seraph.call` paired with a matching `seraph_spend` row (should NOT double-count tokens/calls).
    insScroll.run(
      cloudCallTs,
      'proj-cost-a',
      'err_cost_a2',
      JSON.stringify({
        lane: 'errands',
        provider: 'anthropic',
        route: 'cloud',
        model: 'claude-sonnet-4',
        tokensIn: 1000,
        tokensOut: 500,
        tokens: 1500,
        ms: 6_000,
        cloudUsd: 0,
      }),
    )
    const insSpend = core.db.prepare(
      `INSERT INTO seraph_spend (ts, day, lane, label, project, errand, provider, model, tokens_in, tokens_out, cost_usd)
       VALUES (?, ?, 'errands', 'test', ?, ?, ?, ?, ?, ?, ?)`,
    )
    const day = cloudCallTs.slice(0, 10)
    insSpend.run(cloudCallTs, day, 'proj-cost-a', 'err_cost_a2', 'anthropic', 'claude-sonnet-4', 1000, 500, 0.0105)
    // Plus a standalone cloud spend row (e.g. consult) with no Scroll echo.
    insSpend.run(cloudCallTs, day, 'proj-cost-a', null, 'openai', 'gpt-4o', 2000, 1000, 0.025)

    const pricedRes = await app.request('/api/projects/proj-cost-a/costs?days=30')
    assert.equal(pricedRes.status, 200)
    const priced: any = await pricedRes.json()
    assert.equal(priced.pricing, 'known')
    assert.equal(priced.total.cloudUsd, 0.0355)
    // 2 original local calls + 1 matched anthropic call + 1 standalone openai call = 4 calls (NOT 5).
    assert.equal(priced.total.calls, 4)
    assert.equal(priced.local.calls, 2)
    assert.equal(priced.local.tokens, 450 + 800)

    const pricedErr2 = priced.byErrand.find((e: any) => e.errand === 'err_cost_a2')
    assert.equal(pricedErr2.cloudUsd, 0.0105)

    const pricedAnthropic = priced.byWorker.find((w: any) => w.worker === 'anthropic')
    assert.equal(pricedAnthropic.where, 'cloud')
    assert.equal(pricedAnthropic.calls, 1)
    assert.equal(pricedAnthropic.cloudUsd, 0.0105)

    const pricedOpenai = priced.byWorker.find((w: any) => w.worker === 'openai')
    assert.equal(pricedOpenai.where, 'cloud')
    assert.equal(pricedOpenai.calls, 1)
    assert.equal(pricedOpenai.cloudUsd, 0.025)

    await core.services.ophanim.dispose()
  })
})
