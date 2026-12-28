import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-ophanim-test-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-ophanim-repos-'))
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
  writeFileSync(join(dir, 'README.md'), '# Demo Repo\n', 'utf8')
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

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
})

describe('Ophanim + Scryer', () => {
  it('runs full end-to-end errand lifecycle: create -> working -> permission -> check -> review_ready -> approve merges & calls ladder', async () => {
    const repo = makeTempGitRepo('e2e')
    const app = makeApp()
    const core = makeCore(app)
    const ledgerCalls: any[] = []
    const statusCalls: any[] = []
    const errandDirBase = join(repo, '.project', 'errands')

    core.services.ladder = {
      get: (id: string) => id === 'proj1' ? { id: 'proj1', path: repo, dispensation: 'ask_first', remembrance: [] } : null,
      node: (p: string, n: string) => p === 'proj1' && n === '1.1'
        ? { id: '1.1', title: 'Add greeting', done_when: 'test -f hello.txt' }
        : null,
      appendLedger: (p: string, line: string) => { ledgerCalls.push({ p, line }) },
      setNodeStatus: (p: string, n: string, status: string, errand?: string) => { statusCalls.push({ p, n, status, errand }) },
      errandDir: (_p: string, eid: string) => join(errandDirBase, eid),
    }

    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    // 1. Create errand without auto-start
    const createRes = await app.request('/api/errands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'proj1',
        title: 'Create hello file',
        brief: 'Please write `hello.txt` with a greeting.',
        node: '1.1',
        worker: 'mock',
      }),
    })
    assert.equal(createRes.status, 201)
    const created: any = await createRes.json()
    assert.equal(created.state, 'queued')

    // 2. Start errand -> runs mock worker -> permission -> done_when check -> review_ready with Seal
    const startRes = await app.request(`/api/errands/${created.id}/start`, { method: 'POST' })
    assert.equal(startRes.status, 200)

    await waitUntil(async () => {
      const r: any = await (await app.request(`/api/errands/${created.id}`)).json()
      return r.state === 'review_ready'
    })

    const detail: any = await (await app.request(`/api/errands/${created.id}`)).json()
    assert.equal(detail.state, 'review_ready')
    assert.equal(detail.seal.verdict, 'pass')
    assert.equal(detail.seal.check.command, 'test -f hello.txt')
    assert.equal(detail.seal.check.exitCode, 0)
    assert.equal(detail.seal.filesChanged, 1)
    assert.ok(detail.diff && detail.diff.includes('hello.txt'))
    assert.ok(detail.messages.some((m: any) => m.kind === 'permission'))
    assert.ok(detail.messages.some((m: any) => m.kind === 'tool'))
    assert.ok(detail.messages.some((m: any) => m.kind === 'plan'))
    assert.ok(existsSync(join(errandDirBase, created.id, 'seal.json')))
    assert.ok(existsSync(join(errandDirBase, created.id, 'summary.md')))

    // Agent token cannot approve -> 403
    const agentTok = core.sigil.issue('oph-agent', 'Agent')
    const badApprove = await app.request(`/api/errands/${created.id}/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${agentTok}` },
    })
    assert.equal(badApprove.status, 403)

    // 3. Approve -> merges errand branch into main, removes worktree, sets approvedBy, calls ladder
    const approveRes = await app.request(`/api/errands/${created.id}/approve`, { method: 'POST' })
    assert.equal(approveRes.status, 200)
    const done: any = await approveRes.json()
    assert.equal(done.state, 'done')
    assert.equal(done.seal.approvedBy, core.config.owner)

    // File is now merged into main repo!
    assert.ok(existsSync(join(repo, 'hello.txt')))
    // Worktree removed
    assert.ok(!existsSync(detail.worktree))
    // Ladder ledger & node status called
    assert.equal(ledgerCalls.length, 1)
    assert.match(ledgerCalls[0].line, /1\.1/)
    assert.ok(statusCalls.some((s) => s.n === '1.1' && s.status === 'done'))

    await core.services.ophanim.dispose()
  })

  it('supports reject path: sends reason back to worker and produces a revised seal', async () => {
    const repo = makeTempGitRepo('reject')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-rej', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    const created: any = await (await app.request('/api/errands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'proj-rej',
        title: 'Write notes',
        brief: 'Create `notes.txt` with initial draft.',
        worker: 'mock',
        start: true,
      }),
    })).json()

    await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')

    // Reject with reason
    const rejRes = await app.request(`/api/errands/${created.id}/reject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Please mention the acceptance criteria.' }),
    })
    assert.equal(rejRes.status, 200)

    await waitUntil(async () => {
      const d = await core.services.ophanim.get(created.id)
      return d?.state === 'review_ready' && Boolean(d.diff?.includes('acceptance criteria'))
    })

    const detail = await core.services.ophanim.get(created.id)
    assert.equal(detail!.state, 'review_ready')
    assert.ok(detail!.diff?.includes('acceptance criteria'))
    assert.ok(detail!.messages.some((m: any) => m.text.includes('Rejected: Please mention the acceptance criteria.')))

    await core.services.ophanim.dispose()
  })

  it('resumes a working errand across module restart on the same data dir', async () => {
    const repo = makeTempGitRepo('resume')
    const app1 = makeApp()
    const core1 = makeCore(app1)
    core1.services.ladder = {
      get: () => ({ id: 'proj-res', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core1, { disablePolling: true })
    registerAltar(core1)
    registerOphanim(core1)

    // Slow down mock worker so errand is in `working` when we simulate crash/restart.
    process.env.MOCK_DELAY_MS = '5000'
    let createdId = ''
    try {
      const created: any = await (await app1.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project: 'proj-res',
          title: 'Survive restart',
          brief: 'Create `recovered.txt` after restart.',
          worker: 'mock',
          start: true,
        }),
      })).json()
      createdId = created.id

      await waitUntil(async () => (await core1.services.ophanim.get(createdId))?.state === 'working')
      // Simulate process crash: detach in-memory worker without changing SQLite state.
      await core1.services.ophanim.dispose()
    } finally {
      delete process.env.MOCK_DELAY_MS
    }

    // Boot a brand-new module instance against the same MIRACLE_DATA directory.
    const app2 = makeApp()
    const core2 = makeCore(app2)
    core2.services.ladder = {
      get: () => ({ id: 'proj-res', path: repo, dispensation: 'ask_first', remembrance: [] }),
    }
    registerSeraph(core2, { disablePolling: true })
    registerAltar(core2)
    registerOphanim(core2)

    await waitUntil(async () => (await core2.services.ophanim.get(createdId))?.state === 'review_ready')

    const resumed = await core2.services.ophanim.get(createdId)
    assert.equal(resumed!.state, 'review_ready')
    assert.ok(resumed!.messages.some((m: any) => m.role === 'system' && /restarted/i.test(m.text)))
    assert.ok(resumed!.diff?.includes('recovered.txt'))

    await core2.services.ophanim.dispose()
  })

  it('holds dangerous permissions on a Petition, handles merge conflicts safely, and retries failed checks twice', async () => {
    const repo = makeTempGitRepo('safety')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-safe', path: repo, dispensation: 'ask_first', remembrance: [] }),
      node: (_p: string, n: string) => n === 'fail-node' ? { id: 'fail-node', title: 'Failing check', done_when: 'exit 1' } : null,
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    // 1. Dangerous permission opens Petition (undoable: false) and waits for answer
    const permErrand = await core.services.ophanim.create({
      project: 'proj-safe',
      title: 'Push test',
      brief: 'Write `pushed.txt` [PERMISSION: git reset --hard origin/main]',
      worker: 'mock',
      start: true,
    })

    await waitUntil(() => core.services.altar.list({ state: 'open' }).some((p: any) => p.errand === permErrand.id))
    const openPet = core.services.altar.list({ state: 'open' }).find((p: any) => p.errand === permErrand.id)
    assert.equal(openPet.undoable, false)

    // Approve the petition -> worker proceeds to review_ready
    await core.services.altar.answer(openPet.id, 0, { kind: 'you', id: core.config.owner })
    await waitUntil(async () => (await core.services.ophanim.get(permErrand.id))?.state === 'review_ready')

    // 2. Create a conflicting commit on main for pushed.txt -> approve must NOT force, must set blocked!
    writeFileSync(join(repo, 'pushed.txt'), 'conflicting main content\n', 'utf8')
    execFileSync('git', ['-C', repo, 'add', 'pushed.txt'])
    execFileSync('git', ['-C', repo, 'commit', '-m', 'conflict on main'])

    const conflictRes = await app.request(`/api/errands/${permErrand.id}/approve`, { method: 'POST' })
    assert.equal(conflictRes.status, 200)
    const blocked: any = await conflictRes.json()
    assert.equal(blocked.state, 'blocked')
    assert.match(blocked.summary, /conflict/i)
    assert.equal(readFileSync(join(repo, 'pushed.txt'), 'utf8'), 'conflicting main content\n')

    // 3. Failing done_when check retries once then marks failed and proposes cloud worker Petition
    const failErrand = await core.services.ophanim.create({
      project: 'proj-safe',
      title: 'Always fails check',
      brief: 'Write `bad.txt`',
      node: 'fail-node',
      worker: 'mock',
      start: true,
    })

    await waitUntil(async () => (await core.services.ophanim.get(failErrand.id))?.state === 'failed')
    const failedDetail = await core.services.ophanim.get(failErrand.id)
    assert.equal(failedDetail!.attempts, 2)
    assert.equal(failedDetail!.seal?.verdict, 'fail')
    assert.ok(core.services.altar.list({ state: 'open' }).some((p: any) => p.errand === failErrand.id && /cloud worker/i.test(p.question)))

    await core.services.ophanim.dispose()
  })

  it('honors MOCK_FAIL=1, serializes local errands, and answers worker questions via Seraph or Petition', async () => {
    const repo = makeTempGitRepo('serial')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-ser', path: repo, dispensation: 'ask_first', remembrance: [{ subject: 'db', body: 'Use node:sqlite' }] }),
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    // 1. MOCK_FAIL=1 fails errand
    process.env.MOCK_FAIL = '1'
    try {
      const f = await core.services.ophanim.create({
        project: 'proj-ser',
        title: 'Fail worker',
        brief: 'Write `fail.txt`',
        worker: 'mock',
        start: true,
      })
      await waitUntil(async () => (await core.services.ophanim.get(f.id))?.state === 'failed')
    } finally {
      delete process.env.MOCK_FAIL
    }

    // 2. Local errands run serially: start 2 mock errands with small delay
    process.env.MOCK_DELAY_MS = '120'
    let e1: any, e2: any
    try {
      e1 = await core.services.ophanim.create({ project: 'proj-ser', title: 'Serial 1', brief: 'Write `s1.txt`', worker: 'mock', start: true })
      e2 = await core.services.ophanim.create({ project: 'proj-ser', title: 'Serial 2', brief: 'Write `s2.txt`', worker: 'mock', start: true })
      await waitUntil(async () => (await core.services.ophanim.get(e1.id))?.state === 'working')
      // While e1 is working, e2 must remain queued
      const d2Mid = await core.services.ophanim.get(e2.id)
      assert.equal(d2Mid!.state, 'queued')
    } finally {
      delete process.env.MOCK_DELAY_MS
    }

    await waitUntil(async () =>
      (await core.services.ophanim.get(e1.id))?.state === 'review_ready' &&
      (await core.services.ophanim.get(e2.id))?.state === 'review_ready'
    )

    // 3. Worker Q&A: answerable via Seraph mock schema
    const qa1 = await core.services.ophanim.answerQuestion(e1.id, 'Which SQLite library should we use?')
    assert.equal(qa1.answered, true)
    assert.ok(qa1.answer)

    // Unanswerable -> opens Petition
    const origComplete = core.choir.complete
    core.choir.complete = async () => ({ text: '{"answerable":false,"answer":""}', json: { answerable: false, answer: '' }, usage: { in: 5, out: 5 }, model: 'mock' })
    const qaPromise = core.services.ophanim.answerQuestion(e1.id, 'Should we delete production data?')
    await waitUntil(() => core.services.altar.list({ state: 'open' }).some((p: any) => p.errand === e1.id))
    const qPet = core.services.altar.list({ state: 'open' }).find((p: any) => p.errand === e1.id)
    assert.equal(qPet.undoable, false)
    await core.services.altar.answer(qPet.id, 0, { kind: 'you', id: core.config.owner })
    const qa2 = await qaPromise
    assert.equal(qa2.answered, true)
    assert.equal(qa2.petitionId, qPet.id)
    core.choir.complete = origComplete

    await core.services.ophanim.dispose()
  })
})
