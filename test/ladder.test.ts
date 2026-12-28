import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'
import type { Decision, LedgerLine, PlanNode, Project, ProjectDetail } from '../shared/types.ts'

// Set temp MIRACLE_DATA before importing anything from server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-ladder-test-'))
const dataDir = join(tmpRoot, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
let agentSecret: string

async function api(path: string, init: RequestInit = {}) {
  const res = await app.request(path, init)
  const json = await res.json().catch(() => null)
  return { status: res.status, ok: res.ok, json }
}

function makeTempRepo(name: string): string {
  const dir = join(tmpRoot, 'repos', name)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** A repository with papers of every kind: 2 parts, 6 leaves, 2 of them done. */
function firstRepo(): string {
  const dir = makeTempRepo('first')
  const put = (f: string, text: string) => { mkdirSync(join(dir, '.project', f, '..'), { recursive: true }); writeFileSync(join(dir, '.project', f), text) }
  const node = (id: string, status: string, title: string, o: { lane?: string; after?: string; specs?: string[] } = {}) => put(`plan/${id}.md`, [
    '---', `id: "${id}"`, ...(id.includes('.') ? [`parent: "${id.split('.')[0]}"`] : []), `status: ${status}`, `lane: ${o.lane ?? 'agent'}`,
    ...(o.after ? [`after: "${o.after}"`] : []), `outcome: ${title} works.`, `specs: ${JSON.stringify(o.specs ?? [])}`, '---', '', `# ${title}`, '',
  ].join('\n'))
  put('project.yaml', 'id: miracle\nname: Miracle\nstatus: active\ndispensation: ask_first\ngoals:\n  - Run a hub of my own.\n')
  put('BRIEF.md', '# Miracle\n\nTCEP: the core stays thin.\n')
  node('1', 'done', 'Core', { specs: ['scroll#S-1', 'scroll#S-2'] })
  node('1.1', 'done', 'Database')
  node('1.2', 'done', 'Scroll', { specs: ['scroll#S-1', 'scroll#S-2'] })
  node('2', 'todo', 'Ladder')
  node('2.1', 'todo', 'Files')
  node('2.2', 'todo', 'Roll-up', { after: '2.1', specs: ['ladder#S-1'] })
  node('2.3', 'todo', 'Routes')
  node('2.4', 'todo', 'Try it out', { lane: 'you' })
  put('specs/scroll.md', '---\ntitle: Scroll\n---\n\n# Scroll\n\nOne stream of events.\n\n## Requirements\n\n- **S-1** Every event must be kept.\n- **S-2** Events must be read newest first.\n')
  put('specs/ladder.md', '---\ntitle: Ladder\n---\n\n# Ladder\n\n## Requirements\n\n- **S-1** A parent must follow its children.\n')
  put('LEDGER.md', '# Ledger\n\n- 2026-12-15T20:00Z [1.1] Built the database\n- 2026-12-15T21:00Z [1.2] Built the Scroll\n')
  put('decisions.md', '# Decisions\n\n## 2026-12-15T19:00:00Z\n**Q:** An ORM?\n**A:** No, plain SQL.\n')
  put('remembrance/conventions.md', '# Conventions\n\n- Relative imports carry their extension.\n')
  return dir
}

before(() => {
  app = new Hono()
  core = makeCore(app)

  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  app.get('/api/tools', (c) => c.json(core.tools.list()))
  app.post('/api/tools/:name/call', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const out = await core.tools.call(c.req.param('name'), body.input ?? body, {
      actor: c.get('actor'),
      project: body.project,
      errand: body.errand,
    })
    return c.json({ result: out ?? null })
  })

  // A fresh hub started in a repository that already has papers takes it as its first project.
  const cwd = process.cwd()
  process.chdir(firstRepo())
  try { registerLadder(core) } finally { process.chdir(cwd) }
  agentSecret = core.sigil.issue('agent-test', 'Test Agent')
})

after(() => {
  core.services.ladder?.closeWatchers?.()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('Ladder: Project One (the repository the hub starts in)', () => {
  it('auto-registers it on first boot and parses .project/ accurately', async () => {
    const listRes = await api('/api/projects')
    assert.equal(listRes.status, 200)
    const projects = listRes.json as Project[]
    const miracle = projects.find((p) => p.id === 'miracle')
    assert.ok(miracle, 'Miracle should be auto-registered')
    assert.equal(miracle.name, 'Miracle')
    assert.equal(miracle.dispensation, 'ask_first')
    assert.equal(miracle.stats.leaves, 6)
    assert.equal(miracle.stats.done, 2)
    assert.equal(miracle.stats.working, 0)
    assert.equal(miracle.stats.blocked, 0)
    assert.equal(miracle.stats.review, 0)

    const detailRes = await api('/api/projects/miracle')
    assert.equal(detailRes.status, 200)
    const detail = detailRes.json as ProjectDetail
    assert.ok(detail.brief.includes('TCEP'))
    assert.equal(detail.plan.length, 8)
    assert.equal(detail.plan.find((n) => n.id === '1')?.status, 'done')
    assert.equal(detail.plan.find((n) => n.id === '2')?.status, 'todo')
    assert.equal(detail.specs.length, 2)
    const scrollSpec = detail.specs.find((s) => s.id === 'scroll')
    assert.ok(scrollSpec)
    assert.ok(scrollSpec.musts.length === 2)
    assert.ok(scrollSpec.musts.every((m) => m.delivered === true))
    assert.equal(detail.ledger.length, 2)
    assert.ok(detail.decisions.length === 1)
    assert.ok(detail.remembrance.some((r) => r.subject === 'conventions'))

    const readyRes = await api('/api/projects/miracle/ready')
    assert.equal(readyRes.status, 200)
    const ready = readyRes.json as PlanNode[]
    const readyIds = ready.map((n) => n.id)
    assert.ok(readyIds.includes('2.1'))
    assert.ok(readyIds.includes('2.3'))
    assert.ok(!readyIds.includes('2.2'), '2.2 depends on 2.1 which is not done')
    assert.ok(!readyIds.includes('2.4'), '2.4 is lane you')
  })
})

describe('Ladder: registration, scaffolding, and project updates', () => {
  it('registers a repo, creates missing .project/ pieces, logs to Scroll, and preserves unknown YAML keys on PUT', async () => {
    const repo = makeTempRepo('alpha')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, name: 'Alpha Hub' }),
    })
    assert.equal(reg.status, 201)
    const proj = reg.json as Project
    assert.equal(proj.id, 'alpha-hub')
    assert.equal(proj.name, 'Alpha Hub')
    assert.equal(proj.dispensation, 'ask_first')
    assert.deepEqual(proj.stats, { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 })

    // Verify all scaffolded files/dirs exist.
    for (const rel of ['project.yaml', 'BRIEF.md', 'LEDGER.md', 'decisions.md', 'SCRATCH.md', 'specs', 'plan', 'errands', 'remembrance']) {
      assert.ok(existsSync(join(repo, '.project', rel)), `missing ${rel}`)
    }

    // Add unknown custom key to project.yaml and verify PUT preserves it.
    const yamlPath = join(repo, '.project', 'project.yaml')
    writeFileSync(yamlPath, readFileSync(yamlPath, 'utf8') + 'custom_owner: team-zero\n', 'utf8')

    const upd = await api(`/api/projects/${proj.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dispensation: 'act_then_tell', status: 'paused', goals: ['Ship v1'] }),
    })
    assert.equal(upd.status, 200)
    assert.equal(upd.json.dispensation, 'act_then_tell')
    assert.equal(upd.json.status, 'paused')
    assert.deepEqual(upd.json.goals, ['Ship v1'])
    assert.ok(readFileSync(yamlPath, 'utf8').includes('custom_owner: team-zero'))

    // Bad dispensation -> 400.
    const bad = await api(`/api/projects/${proj.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dispensation: 'yolo' }),
    })
    assert.equal(bad.status, 400)

    // Scroll contains project.registered.
    const events = core.scroll.query({ project: proj.id, type: 'project.registered' })
    assert.equal(events.length, 1)
  })

  it('rejects missing directory and conflicting duplicate id', async () => {
    const missing = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(tmpRoot, 'does-not-exist') }),
    })
    assert.equal(missing.status, 400)

    const repo2 = makeTempRepo('alpha-dup')
    const dup = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo2, id: 'alpha-hub' }),
    })
    assert.equal(dup.status, 409)
  })
})

describe('Ladder: plan CRUD, roll-up, ready, stats, >7 warning, and round-trip fidelity', () => {
  let pid: string
  let repo: string

  before(async () => {
    repo = makeTempRepo('planner')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, id: 'planner', name: 'Planner' }),
    })
    assert.equal(reg.status, 201)
    pid = reg.json.id
  })

  it('allocates sequential root/child ids and warns once children exceed 7', async () => {
    const r1 = await api(`/api/projects/${pid}/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Root One', outcome: 'First pillar' }),
    })
    assert.equal(r1.status, 201)
    assert.equal(r1.json.id, '1')
    assert.equal(r1.json.warning, undefined)

    for (let i = 1; i <= 7; i++) {
      const c = await api(`/api/projects/${pid}/plan`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ parent: '1', title: `Child ${i}`, outcome: `Outcome ${i}` }),
      })
      assert.equal(c.status, 201)
      assert.equal(c.json.id, `1.${i}`)
      assert.equal(c.json.warning, undefined)
    }

    const c8 = await api(`/api/projects/${pid}/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parent: '1', title: 'Child 8', outcome: 'Eighth child' }),
    })
    assert.equal(c8.status, 201)
    assert.equal(c8.json.id, '1.8')
    assert.match(String(c8.json.warning), /8 children/)

    // Delete 1.8 and verify Scroll event.
    const del = await api(`/api/projects/${pid}/plan/1.8`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.deepEqual(del.json, { ok: true })
    assert.ok(core.scroll.query({ project: pid, type: 'plan.node.removed' }).length >= 1)
  })

  it('preserves unknown frontmatter keys, YAML comments, and exact body bytes on PATCH', async () => {
    const nodePath = join(repo, '.project', 'plan', '1.1.md')
    const exactBody = '\n# Custom Title\n\nParagraph 1 with `inline code`.\n\n```ts\nconst x = 1   \n```\n\n- bullet A\n- bullet B\n'
    const original = `---\nid: "1.1"\nparent: "1"\n# Keep this comment\nstatus: todo\nlane: agent\noutcome: Original outcome\nspecs: []\nx_custom_meta:\n  owner: ash\n  priority: 99\n---${exactBody}`
    writeFileSync(nodePath, original, 'utf8')

    // Patch status only -> body, comments, and unknown keys must survive verbatim.
    const p1 = await api(`/api/projects/${pid}/plan/1.1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'working' }),
    })
    assert.equal(p1.status, 200)
    assert.equal(p1.json.status, 'working')

    const afterRaw = readFileSync(nodePath, 'utf8')
    assert.ok(afterRaw.includes('# Keep this comment'))
    assert.ok(afterRaw.includes('x_custom_meta:'))
    assert.ok(afterRaw.includes('owner: ash'))
    assert.ok(afterRaw.includes('priority: 99'))
    assert.ok(afterRaw.endsWith(exactBody), 'untouched body must be preserved byte-for-byte')

    // Patch title only -> body below heading must still survive verbatim.
    const p2 = await api(`/api/projects/${pid}/plan/1.1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Renamed Title' }),
    })
    assert.equal(p2.status, 200)
    assert.equal(p2.json.title, 'Renamed Title')
    const afterTitleRaw = readFileSync(nodePath, 'utf8')
    assert.ok(afterTitleRaw.includes('# Renamed Title'))
    assert.ok(afterTitleRaw.includes('const x = 1   \n```'))
    assert.ok(afterTitleRaw.includes('x_custom_meta:'))
  })

  it('rolls up parent statuses recursively, derives leaf ready status, and counts leaves only in stats', async () => {
    const repo2 = makeTempRepo('rollup')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo2, id: 'rollup', name: 'Rollup' }),
    })
    assert.equal(reg.status, 201)

    // Tree: 1 -> 1.1 (agent), 1.2 (agent, after 1.1), 1.3 (parent) -> 1.3.1 (you), 1.3.2 (agent)
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'P1', outcome: 'Top' }) })
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: '1', title: 'L1', outcome: 'First' }) })
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: '1', after: '1.1', title: 'L2', outcome: 'Second' }) })
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: '1', title: 'P1.3', outcome: 'Sub' }) })
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: '1.3', lane: 'you', title: 'Human task', outcome: 'Approve' }) })
    await api('/api/projects/rollup/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: '1.3', title: 'Agent sub', outcome: 'Sub work' }) })

    // Initial ready: 1.1 and 1.3.2 (not 1.2 blocked by after 1.1; not 1.3.1 lane you; not parents 1, 1.3)
    let ready = (await api('/api/projects/rollup/ready')).json as PlanNode[]
    assert.deepEqual(ready.map((n) => n.id), ['1.1', '1.3.2'])

    let detail = (await api('/api/projects/rollup')).json as ProjectDetail
    assert.deepEqual(detail.stats, { leaves: 4, done: 0, working: 0, blocked: 0, review: 0 })
    assert.equal(detail.plan.find((n) => n.id === '1')?.status, 'todo')
    assert.equal(detail.plan.find((n) => n.id === '1.3')?.status, 'todo')

    // Set 1.3.2 to review_ready -> 1.3 becomes working, 1 becomes working, stats.review = 1.
    await api('/api/projects/rollup/plan/1.3.2', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'review_ready' }) })
    detail = (await api('/api/projects/rollup')).json as ProjectDetail
    assert.equal(detail.plan.find((n) => n.id === '1.3')?.status, 'working')
    assert.equal(detail.plan.find((n) => n.id === '1')?.status, 'working')
    assert.equal(detail.stats.review, 1)

    // Set 1.1 to blocked -> blocked overrides working on 1.
    await api('/api/projects/rollup/plan/1.1', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'blocked' }) })
    detail = (await api('/api/projects/rollup')).json as ProjectDetail
    assert.equal(detail.plan.find((n) => n.id === '1')?.status, 'blocked')
    assert.equal(detail.stats.blocked, 1)

    // Complete 1.1 -> unlocks 1.2 as ready!
    await api('/api/projects/rollup/plan/1.1', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'done' }) })
    ready = (await api('/api/projects/rollup/ready')).json as PlanNode[]
    assert.deepEqual(ready.map((n) => n.id), ['1.2'])

    // Complete all leaves -> 1.3 and 1 roll up to done.
    for (const id of ['1.2', '1.3.1', '1.3.2']) {
      await api(`/api/projects/rollup/plan/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'done' }) })
    }
    detail = (await api('/api/projects/rollup')).json as ProjectDetail
    assert.equal(detail.plan.find((n) => n.id === '1.3')?.status, 'done')
    assert.equal(detail.plan.find((n) => n.id === '1')?.status, 'done')
    assert.deepEqual(detail.stats, { leaves: 4, done: 4, working: 0, blocked: 0, review: 0 })
  })
})

describe('Ladder: spec coverage, service surface, tools, and path safety', () => {
  let repo: string
  const pid = 'specproj'

  before(async () => {
    repo = makeTempRepo('specproj')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, id: pid, name: 'Spec Project' }),
    })
    assert.equal(reg.status, 201)

    writeFileSync(
      join(repo, '.project', 'specs', 'auth.md'),
      `---\ntitle: Auth\n---\n\n# Auth\n\n- **S-1** Tokens must be hashed with SHA-256.\n- **S-2** Revoked tokens must be rejected.\n`,
      'utf8',
    )
  })

  it('computes spec coverage claimedBy, delivered, and seal-verified accurately', async () => {
    const n1 = await api(`/api/projects/${pid}/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Hash tokens', outcome: 'SHA-256 hashing', specs: ['auth#S-1'] }),
    })
    assert.equal(n1.status, 201)

    let detail = (await api(`/api/projects/${pid}`)).json as ProjectDetail
    let auth = detail.specs.find((s) => s.id === 'auth')!
    assert.deepEqual(auth.musts[0], {
      id: 'S-1',
      text: 'Tokens must be hashed with SHA-256.',
      claimedBy: ['1'],
      delivered: false,
      verified: false,
    })
    assert.equal(auth.musts[1].claimedBy.length, 0)

    // Mark node done with errand -> delivered true, verified false until seal verdict=pass.
    core.services.ladder.setNodeStatus(pid, '1', 'done', 'err_auth1')
    const eDir = core.services.ladder.errandDir(pid, 'err_auth1')
    assert.equal(eDir, resolve(repo, '.project', 'errands', 'err_auth1'))
    assert.ok(existsSync(eDir))

    writeFileSync(join(eDir, 'seal.json'), JSON.stringify({ verdict: 'fail' }), 'utf8')
    detail = (await api(`/api/projects/${pid}`)).json as ProjectDetail
    auth = detail.specs.find((s) => s.id === 'auth')!
    assert.equal(auth.musts[0].delivered, true)
    assert.equal(auth.musts[0].verified, false)

    writeFileSync(join(eDir, 'seal.json'), JSON.stringify({ verdict: 'pass' }), 'utf8')
    detail = (await api(`/api/projects/${pid}`)).json as ProjectDetail
    auth = detail.specs.find((s) => s.id === 'auth')!
    assert.equal(auth.musts[0].delivered, true)
    assert.equal(auth.musts[0].verified, true)
  })

  it('exercises core.services.ladder and all 8 ungated tools as an agent token', async () => {
    const agentHeaders = { 'content-type': 'application/json', authorization: `Bearer ${agentSecret}` }

    // Create parent + child via plan.create tool.
    const pRes = await api('/api/tools/plan.create/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { title: 'Epic', outcome: 'Epic outcome' } }),
    })
    assert.equal(pRes.status, 200)
    const parentId = pRes.json.result.id

    const cRes = await api('/api/tools/plan.create/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { parent: parentId, title: 'Leaf', outcome: 'Leaf outcome' } }),
    })
    assert.equal(cRes.status, 200)
    const leafId = cRes.json.result.id

    // plan.ready
    const readyRes = await api('/api/tools/plan.ready/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: {} }),
    })
    assert.equal(readyRes.status, 200)
    assert.ok((readyRes.json.result as PlanNode[]).some((n) => n.id === leafId))

    // plan.read returns node + ancestors' outcomes.
    const readRes = await api('/api/tools/plan.read/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { node: leafId } }),
    })
    assert.equal(readRes.status, 200)
    assert.equal(readRes.json.result.node.id, leafId)
    assert.deepEqual(readRes.json.result.ancestors, [{ id: parentId, title: 'Epic', outcome: 'Epic outcome' }])

    // plan.claim is atomic: succeeds once, fails 409 on second claim.
    const claim1 = await api('/api/tools/plan.claim/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { node: leafId, worker: 'pi' } }),
    })
    assert.equal(claim1.status, 200)
    assert.equal(claim1.json.result.status, 'working')
    assert.equal(claim1.json.result.worker, 'pi')

    const claim2 = await api('/api/tools/plan.claim/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { node: leafId, worker: 'claude' } }),
    })
    assert.equal(claim2.status, 409)

    // plan.update
    const updRes = await api('/api/tools/plan.update/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { node: leafId, status: 'review_ready' } }),
    })
    assert.equal(updRes.status, 200)
    assert.equal(updRes.json.result.status, 'review_ready')

    // remembrance.write & remembrance.read
    const rw = await api('/api/tools/remembrance.write/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { subject: 'build', body: 'Use Node 22+' } }),
    })
    assert.equal(rw.status, 200)

    const rr = await api('/api/tools/remembrance.read/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: { subject: 'build' } }),
    })
    assert.equal(rr.status, 200)
    assert.deepEqual(rr.json.result, { subject: 'build', body: 'Use Node 22+' })

    assert.equal(core.services.ladder.remembrance.read(pid, 'build'), 'Use Node 22+')
    assert.equal(core.services.ladder.node(pid, leafId)?.status, 'review_ready')

    // appendLedger, appendDecision, and ledger.read tool
    const led: LedgerLine = core.services.ladder.appendLedger(pid, { node: leafId, text: 'Completed leaf' })
    assert.equal(led.node, leafId)
    const lr = await api('/api/tools/ledger.read/call', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ project: pid, input: {} }),
    })
    assert.equal(lr.status, 200)
    assert.equal((lr.json.result as LedgerLine[]).length, 1)

    const dec: Decision = core.services.ladder.appendDecision(pid, {
      question: 'Use SQLite?',
      answer: 'Yes',
      petition: 'pet_1',
    })
    assert.equal(dec.petition, 'pet_1')
    const detail = core.services.ladder.get(pid) as ProjectDetail
    assert.equal(detail.decisions.length, 1)
    assert.equal(detail.decisions[0].question, 'Use SQLite?')
    assert.equal(detail.decisions[0].petition, 'pet_1')

    assert.ok(core.scroll.query({ project: pid, type: 'ledger.appended' }).length >= 1)
    assert.ok(core.scroll.query({ project: pid, type: 'decision.recorded' }).length >= 1)
  })

  it('blocks path traversal, slashes, and absolute paths on routes, services, and tools', async () => {
    const badIds = ['..', '../etc', 'a/b', 'a\\b', '/etc/passwd', '.hidden', 'foo..bar']
    const encodePathSeg = (s: string) => encodeURIComponent(s).replace(/\./g, '%2e')

    for (const bad of badIds) {
      const enc = encodePathSeg(bad)
      const expectedRouteStatus = bad === '..' ? [400, 404] : [400]
      const r1 = await api(`/api/projects/${enc}`)
      assert.ok(expectedRouteStatus.includes(r1.status), `GET project '${bad}' returned ${r1.status}`)

      const r2 = await api(`/api/projects/${pid}/plan/${enc}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'done' }),
      })
      assert.ok(expectedRouteStatus.includes(r2.status), `PATCH node '${bad}' returned ${r2.status}`)

      const r3 = await api(`/api/projects/${pid}/plan/${enc}`, { method: 'DELETE' })
      assert.ok(expectedRouteStatus.includes(r3.status), `DELETE node '${bad}' returned ${r3.status}`)

      const r4 = await api(`/api/projects/${pid}/plan`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ parent: bad, title: 'Bad parent', outcome: 'Nope' }),
      })
      assert.equal(r4.status, 400, `POST plan with parent '${bad}' should return 400`)

      const r5 = await api('/api/tools/plan.read/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: pid, input: { node: bad } }),
      })
      assert.equal(r5.status, 400, `tool plan.read with node '${bad}' should return 400`)

      assert.throws(() => core.services.ladder.get(bad), /Unsafe|Invalid/)
      assert.throws(() => core.services.ladder.node(pid, bad), /Unsafe|Invalid/)
      assert.throws(() => core.services.ladder.errandDir(pid, bad), /Unsafe|Invalid/)
      assert.throws(() => core.services.ladder.remembrance.write(pid, bad, 'x'), /Unsafe|Invalid/)
      assert.throws(() => core.services.ladder.remembrance.read(pid, bad), /Unsafe|Invalid/)
    }
  })
})

describe('Ladder: external edits, fs.watch, and 300-node cache performance', () => {
  it('invalidates cache and appends plan.node.updated when a file is edited outside the hub', async () => {
    const repo = makeTempRepo('watched')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, id: 'watched', name: 'Watched' }),
    })
    assert.equal(reg.status, 201)

    await api('/api/projects/watched/plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Before', outcome: 'Initial' }),
    })

    // Wait past the hub's self-write suppression window so the next write is clearly external.
    await new Promise((r) => setTimeout(r, 550))

    let watchedEvent = false
    const off = core.scroll.on('plan.node.updated', (ev) => {
      if (ev.project === 'watched' && ev.data?.source === 'watch') watchedEvent = true
    })

    const filePath = join(repo, '.project', 'plan', '1.md')
    const updatedRaw = readFileSync(filePath, 'utf8').replace('# Before', '# Edited Externally')
    writeFileSync(filePath, updatedRaw, 'utf8')

    // Immediate read sees the update via mtime check without waiting for watcher.
    const detail = (await api('/api/projects/watched')).json as ProjectDetail
    assert.equal(detail.plan.find((n) => n.id === '1')?.title, 'Edited Externally')

    // Wait up to 600ms for recursive fs.watch + debounce to emit Scroll event.
    const deadline = Date.now() + 600
    while (!watchedEvent && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25))
    }
    off()
    assert.equal(watchedEvent, true, 'fs.watch should emit plan.node.updated for external edits')
  })

  it('serves GET /api/projects/:id for a 300-node plan in under 30 ms using mtime cache', async () => {
    const repo = makeTempRepo('bench300')
    const reg = await api('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, id: 'bench300', name: 'Bench 300' }),
    })
    assert.equal(reg.status, 201)

    const planDir = join(repo, '.project', 'plan')
    // 10 parents x 29 children = 300 nodes total.
    for (let p = 1; p <= 10; p++) {
      writeFileSync(
        join(planDir, `${p}.md`),
        `---\nid: "${p}"\nstatus: todo\nlane: agent\noutcome: Pillar ${p}\nspecs: []\n---\n\n# Pillar ${p}\n\nDetails.\n`,
        'utf8',
      )
      for (let c = 1; c <= 29; c++) {
        const id = `${p}.${c}`
        writeFileSync(
          join(planDir, `${id}.md`),
          `---\nid: "${id}"\nparent: "${p}"\nstatus: ${c <= 5 ? 'done' : 'todo'}\nlane: agent\noutcome: Task ${id}\nspecs: []\n---\n\n# Task ${id}\n\nWork for ${id}.\n`,
          'utf8',
        )
      }
    }

    // Prime the mtime cache once.
    const warm = await api('/api/projects/bench300')
    assert.equal(warm.status, 200)
    assert.equal((warm.json as ProjectDetail).plan.length, 300)
    assert.equal((warm.json as ProjectDetail).stats.leaves, 290)
    assert.equal((warm.json as ProjectDetail).stats.done, 50)

    // Measure 10 cached GET /api/projects/:id calls and assert median & max < 30 ms.
    const samples: number[] = []
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now()
      const res = await api('/api/projects/bench300')
      const dt = performance.now() - t0
      assert.equal(res.status, 200)
      assert.equal((res.json as ProjectDetail).plan.length, 300)
      samples.push(dt)
    }
    const maxMs = Math.max(...samples)
    const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length
    assert.ok(avgMs < 30, `300-node GET avg ${avgMs.toFixed(2)} ms exceeded 30 ms`)
    assert.ok(maxMs < 30, `300-node GET max ${maxMs.toFixed(2)} ms exceeded 30 ms (samples: ${samples.map((s) => s.toFixed(2)).join(', ')})`)
  })
})
