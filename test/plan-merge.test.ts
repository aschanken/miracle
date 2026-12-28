import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

// Set temp MIRACLE_DATA and real auth (MIRACLE_DEV=0) before importing server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-plan-merge-'))
const dataDir = join(tmpRoot, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOrison } = await import('../server/orison/index.ts')
const { migrateOphanim, createOphanimStore } = await import('../server/ophanim/store.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
let ophanimStore: ReturnType<typeof createOphanimStore>
let ownerCookie: string
let memberCookie: string
let viewerCookie: string
let voiceBearer: string
let randomAgentBearer: string

async function api(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string } = {},
) {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const json = await res.json().catch(() => null)
  const cookie = res.headers.get('set-cookie')?.split(';')[0]
  return { status: res.status, ok: res.ok, json: json as any, cookie }
}

function makeTempRepo(name: string): string {
  const dir = join(tmpRoot, 'repos', name)
  mkdirSync(dir, { recursive: true })
  return dir
}

before(async () => {
  app = new Hono()
  core = makeCore(app)

  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof AuthError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })

  const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
  app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
  mountAuth(app)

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

  registerLadder(core)
  registerOrison(core)
  migrateOphanim(core)
  ophanimStore = createOphanimStore(core)
  core.services.ophanim = {
    list: (filter?: { project?: string; state?: string }) =>
      ophanimStore.listRecords(filter ?? {}).map((r) => r.errand),
    get: (id: string) => ophanimStore.getRecord(id)?.errand ?? null,
  }

  const setup = await api('POST', '/api/auth/setup', {
    body: { username: 'owner1', name: 'Owner', password: 'owner-password-123' },
  })
  assert.equal(setup.status, 200)
  ownerCookie = setup.cookie!

  for (const [username, role] of [
    ['member1', 'member'],
    ['viewer1', 'viewer'],
  ] as const) {
    const created = await api('POST', '/api/users', {
      cookie: ownerCookie,
      body: { username, name: username, role, password: 'user-password-123' },
    })
    assert.equal(created.status, 200)
  }

  memberCookie = (
    await api('POST', '/api/auth/login', {
      body: { username: 'member1', password: 'user-password-123' },
    })
  ).cookie!
  viewerCookie = (
    await api('POST', '/api/auth/login', {
      body: { username: 'viewer1', password: 'user-password-123' },
    })
  ).cookie!
  voiceBearer = core.sigil.issue('voice', 'The Voice')
  randomAgentBearer = core.sigil.issue('worker-9', 'Random Worker')
})

after(() => {
  core.services.ladder?.closeWatchers?.()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('plan.merge: children, links, errands, specs, notes, history, and ready list', () => {
  it('moves children, after links, errands, spec coverage, and note mentions onto keep while preserving history', async () => {
    const repo = makeTempRepo('merge-full')
    const reg = await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Merge Full', id: 'merge-full' },
    })
    assert.equal(reg.status, 201)
    const pid = reg.json.id as string

    // Write a spec with 3 musts.
    const specRes = await api('PUT', `/api/projects/${pid}/specs/auth`, {
      cookie: ownerCookie,
      body: {
        title: 'Auth Spec',
        musts: ['Issue session tokens', 'Rotate refresh tokens', 'Revoke sessions'],
      },
    })
    assert.equal(specRes.status, 200)

    // Create plan steps:
    // 1 (keep), 2 (merged), 2.1 (child of 2), 3 (after: 2), 4 (merged sibling with upstream after: 5), 5 (prereq)
    const n1 = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Build token service',
        outcome: 'Tokens issued cleanly',
        done_when: 'npm test',
        specs: ['auth#S-1'],
        body: 'Original description for step 1.',
      },
    })
    assert.equal(n1.status, 201)
    assert.equal(n1.json.id, '1')

    const n2 = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Implement token rotation',
        outcome: 'Refresh tokens rotate on use',
        done_when: 'npm test -- rotation',
        specs: ['auth#S-1', 'auth#S-2'],
        body: 'Store hashes in SQLite and invalidate old tokens.',
      },
    })
    assert.equal(n2.status, 201)
    assert.equal(n2.json.id, '2')

    const n21 = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: {
        parent: '2',
        title: 'Add rotation unit tests',
        outcome: 'Rotation tested',
        done_when: 'npm test -- rotation',
      },
    })
    assert.equal(n21.status, 201)
    assert.equal(n21.json.id, '2.1')

    const n3 = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: {
        after: '2',
        title: 'Wire rotation into login route',
        outcome: 'Login rotates tokens',
        done_when: 'npm test -- login',
      },
    })
    assert.equal(n3.status, 201)
    assert.equal(n3.json.id, '3')

    const n4 = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Session revocation helper',
        outcome: 'Old sessions cleared',
        specs: ['auth#S-3'],
        body: 'Clear session rows on logout.',
      },
    })
    assert.equal(n4.status, 201)
    assert.equal(n4.json.id, '4')

    // Attach a finished (non-running) errand to step 4 (in DB and on node).
    const doneErrand = ophanimStore.insertErrand({
      id: 'err_done_4',
      project: pid,
      title: 'Draft revocation helper',
      node: '4',
      worker: 'mock',
      state: 'done',
      brief: 'Draft revocation',
      budget: {},
      wantRun: false,
    })
    await api('PATCH', `/api/projects/${pid}/plan/4`, {
      cookie: ownerCookie,
      body: { errand: doneErrand.errand.id, worker: 'mock', status: 'review_ready' },
    })

    // Create Orison notes mentioning step 2 and step 4 (outcome, frontmatter, body) + an unrelated note.
    const noteMatching = core.services.orison.create({
      title: 'Token notes',
      body: 'Follow up on Rung 2 and [[plan:4]] plus /projects/merge-full/plan/2. Keep Rung 2.1 and v2.0 untouched.',
      frontmatter: {
        project: pid,
        node: '2',
        rungs: ['2', '4'],
        outcome: { kind: 'plan', id: pid, label: "Rung 2 on Merge Full's Ladder" },
      },
    })
    const noteOtherProject = core.services.orison.create({
      title: 'Other project note',
      body: 'Check Rung 2 on the other project.',
      frontmatter: {
        project: 'some-other-project',
        node: '2',
      },
    })

    const beforeScroll = core.scroll.query({ project: pid, limit: 100 })
    const beforeMaxId = beforeScroll[0]?.id ?? 0

    // Merge 2 and 4 into 1 via HTTP route.
    const mergeRes = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1', merge: ['2', '4'] },
    })
    assert.equal(mergeRes.status, 200, JSON.stringify(mergeRes.json))
    const result = mergeRes.json

    assert.equal(result.keep.id, '1')
    assert.deepEqual(
      result.merged.map((m: any) => ({ id: m.id, status: m.status, mergedInto: m.mergedInto })),
      [
        { id: '2', status: 'merged', mergedInto: '1' },
        { id: '4', status: 'merged', mergedInto: '1' },
      ],
    )
    assert.deepEqual(result.moved.children, ['2.1'])
    assert.deepEqual(result.moved.links, ['3'])
    assert.deepEqual(result.moved.errands, ['err_done_4'])
    assert.deepEqual(result.moved.specs, ['auth#S-1', 'auth#S-2', 'auth#S-3'])
    assert.ok(result.moved.notes.includes(noteMatching.id))
    assert.ok(!result.moved.notes.includes(noteOtherProject.id))

    // Verify keep's description appended both merged steps under "Merged from".
    assert.match(result.keep.body, /Original description for step 1\./)
    assert.match(result.keep.body, /## Merged from/)
    assert.match(result.keep.body, /### 2: Implement token rotation/)
    assert.match(result.keep.body, /Store hashes in SQLite and invalidate old tokens\./)
    assert.match(result.keep.body, /### 4: Session revocation helper/)
    assert.match(result.keep.body, /Clear session rows on logout\./)
    assert.deepEqual(result.keep.specs, ['auth#S-1', 'auth#S-2', 'auth#S-3'])
    assert.equal(result.keep.errand, 'err_done_4')

    // Verify errand was rebound in Ophanim SQLite table.
    const reboundErrand = ophanimStore.getRecord('err_done_4')
    assert.equal(reboundErrand?.errand.node, '1')

    // Verify child 2.1 now has parent 1, and link 3 now has after 1.
    const detail = await api('GET', `/api/projects/${pid}`, { cookie: ownerCookie })
    assert.equal(detail.status, 200)
    const activeIds = detail.json.plan.map((n: any) => n.id)
    assert.deepEqual(activeIds, ['1', '2.1', '3'])
    assert.equal(detail.json.plan.find((n: any) => n.id === '2.1').parent, '1')
    assert.equal(detail.json.plan.find((n: any) => n.id === '3').after, '1')

    // Verify spec coverage now points exclusively to keep ('1').
    const authSpec = detail.json.specs.find((s: any) => s.id === 'auth')
    assert.deepEqual(authSpec.musts.find((m: any) => m.id === 'S-1').claimedBy, ['1'])
    assert.deepEqual(authSpec.musts.find((m: any) => m.id === 'S-2').claimedBy, ['1'])
    assert.deepEqual(authSpec.musts.find((m: any) => m.id === 'S-3').claimedBy, ['1'])

    // Verify Orison note mentions moved to 1, while other project note and "v2.0" stayed untouched.
    const updatedNote = core.services.orison.get(noteMatching.id)
    assert.equal(updatedNote.frontmatter.node, '1')
    assert.deepEqual(updatedNote.frontmatter.rungs, ['1'])
    assert.equal(updatedNote.outcome.label, "Rung 1 on Merge Full's Ladder")
    assert.match(updatedNote.body, /Follow up on Rung 1 and \[\[plan:1\]\] plus \/projects\/merge-full\/plan\/1\./)
    assert.match(updatedNote.body, /Keep Rung 2\.1 and v2\.0 untouched\./)

    const untouchedNote = core.services.orison.get(noteOtherProject.id)
    assert.equal(untouchedNote.frontmatter.node, '2')
    assert.equal(untouchedNote.body, 'Check Rung 2 on the other project.')

    // Verify ready list skips merged steps (only leaf 2.1 is ready; 1 has child 2.1, 3 waits after 1).
    const readyRes = await api('GET', `/api/projects/${pid}/ready`, { cookie: ownerCookie })
    assert.equal(readyRes.status, 200)
    assert.deepEqual(readyRes.json.map((n: any) => n.id), ['2.1'])

    const readyTool = await api('POST', '/api/tools/plan.ready/call', {
      cookie: ownerCookie,
      body: { project: pid, input: {} },
    })
    assert.equal(readyTool.status, 200)
    assert.deepEqual(readyTool.json.result.map((n: any) => n.id), ['2.1'])

    // Verify merged files are kept on disk with history preserved.
    const m2File = join(repo, '.project', 'plan', '2.md')
    assert.ok(existsSync(m2File))
    const m2Raw = readFileSync(m2File, 'utf8')
    assert.match(m2Raw, /status: merged/)
    assert.match(m2Raw, /merged_into: ["']?1["']?/)
    assert.match(m2Raw, /# Implement token rotation/)

    // Verify exactly ONE plan.node.merged Scroll line (and no spurious plan.node.updated lines).
    const newScroll = core.scroll.query({ project: pid, after: beforeMaxId, limit: 100 })
    const mergedEvents = newScroll.filter((e) => e.type === 'plan.node.merged')
    const updatedEvents = newScroll.filter((e) => e.type === 'plan.node.updated')
    assert.equal(mergedEvents.length, 1)
    assert.equal(updatedEvents.length, 0)
    assert.equal(mergedEvents[0].data?.keep, '1')
    assert.deepEqual(mergedEvents[0].data?.merged, ['2', '4'])

    // Verify creating a new root node does NOT collide with merged ids '2' or '4'.
    const createdAfter = await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Fresh root step', outcome: 'No id collision' },
    })
    assert.equal(createdAfter.status, 201)
    assert.equal(createdAfter.json.id, '5')
  })

  it('hides merged steps in plan.read by default and shows them when includeMerged is true', async () => {
    const repo = makeTempRepo('merge-read')
    const reg = await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Merge Read', id: 'merge-read' },
    })
    const pid = reg.json.id as string

    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Step A', outcome: 'A done', body: 'Body A.' },
    })
    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Step B', outcome: 'B done', body: 'Body B.' },
    })

    // Merge via tool as owner.
    const mergeTool = await api('POST', '/api/tools/plan.merge/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { keep: '1', merge: ['2'] } },
    })
    assert.equal(mergeTool.status, 200)

    // plan.read (full plan) hides merged steps unless includeMerged: true.
    const listDefault = await api('POST', '/api/tools/plan.read/call', {
      cookie: ownerCookie,
      body: { project: pid, input: {} },
    })
    assert.equal(listDefault.status, 200)
    assert.deepEqual(listDefault.json.result.map((n: any) => n.id), ['1'])

    const listIncluded = await api('POST', '/api/tools/plan.read/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { includeMerged: true } },
    })
    assert.equal(listIncluded.status, 200)
    assert.deepEqual(listIncluded.json.result.map((n: any) => n.id), ['1', '2'])
    assert.equal(listIncluded.json.result[1].status, 'merged')
    assert.equal(listIncluded.json.result[1].mergedInto, '1')

    // plan.read (single merged node) returns 404 by default, succeeds with includeMerged: true.
    const singleDefault = await api('POST', '/api/tools/plan.read/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { node: '2' } },
    })
    assert.equal(singleDefault.status, 404)
    assert.match(singleDefault.json.error, /merged into 1/i)

    const singleIncluded = await api('POST', '/api/tools/plan.read/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { node: '2', includeMerged: true } },
    })
    assert.equal(singleIncluded.status, 200)
    assert.equal(singleIncluded.json.result.node.id, '2')
    assert.equal(singleIncluded.json.result.node.status, 'merged')
    assert.equal(singleIncluded.json.result.node.mergedInto, '1')
    assert.equal(singleIncluded.json.result.node.title, 'Step B')
    assert.match(singleIncluded.json.result.node.body, /Body B\./)

    // plan.read on kept node with includeMerged: true also lists merged children history.
    const keepIncluded = await api('POST', '/api/tools/plan.read/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { node: '1', includeMerged: true } },
    })
    assert.equal(keepIncluded.status, 200)
    assert.deepEqual(keepIncluded.json.result.merged.map((m: any) => m.id), ['2'])

    // GET /api/projects/:id?includeMerged=1 includes merged nodes too.
    const detailWithMerged = await api('GET', `/api/projects/${pid}?includeMerged=1`, { cookie: ownerCookie })
    assert.equal(detailWithMerged.status, 200)
    assert.deepEqual(detailWithMerged.json.plan.map((n: any) => n.id), ['1', '2'])

    // Claiming or patching a merged step is refused (409).
    const claimMerged = await api('POST', '/api/tools/plan.claim/call', {
      cookie: ownerCookie,
      body: { project: pid, input: { node: '2' } },
    })
    assert.equal(claimMerged.status, 409)

    const patchMerged = await api('PATCH', `/api/projects/${pid}/plan/2`, {
      cookie: ownerCookie,
      body: { status: 'todo' },
    })
    assert.equal(patchMerged.status, 409)

    // Ready list skips merged step 2 (only 1 is ready).
    const ready = await api('GET', `/api/projects/${pid}/ready`, { cookie: ownerCookie })
    assert.deepEqual(ready.json.map((n: any) => n.id), ['1'])
  })
})

describe('plan.merge: the three refusals and role/Senior authorization', () => {
  it('refuses merging a step into its own descendant (direct child and grandchild)', async () => {
    const repo = makeTempRepo('merge-desc')
    const reg = await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Merge Desc', id: 'merge-desc' },
    })
    const pid = reg.json.id as string

    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Root 1', outcome: 'Root' },
    })
    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { parent: '1', title: 'Child 1.1', outcome: 'Child' },
    })
    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { parent: '1.1', title: 'Grandchild 1.1.1', outcome: 'Grandchild' },
    })

    const directChild = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1.1', merge: ['1'] },
    })
    assert.equal(directChild.status, 400)
    assert.match(directChild.json.error, /descendant/i)

    const grandChild = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1.1.1', merge: ['1'] },
    })
    assert.equal(grandChild.status, 400)
    assert.match(grandChild.json.error, /descendant/i)

    // Merging a child UP into its parent is valid (not a descendant cycle).
    const mergeUp = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1', merge: ['1.1'] },
    })
    assert.equal(mergeUp.status, 200)
    assert.deepEqual(mergeUp.json.moved.children, ['1.1.1'])
  })

  it('refuses merging steps across projects', async () => {
    const repoA = makeTempRepo('merge-cross-a')
    const repoB = makeTempRepo('merge-cross-b')
    await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repoA, name: 'Cross A', id: 'cross-a' },
    })
    await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repoB, name: 'Cross B', id: 'cross-b' },
    })

    await api('POST', '/api/projects/cross-a/plan', {
      cookie: ownerCookie,
      body: { title: 'A step 1', outcome: 'A1' },
    })
    await api('POST', '/api/projects/cross-b/plan', {
      cookie: ownerCookie,
      body: { title: 'B step 1', outcome: 'B1' },
    })
    await api('POST', '/api/projects/cross-b/plan', {
      cookie: ownerCookie,
      body: { title: 'B step 2', outcome: 'B2' },
    })

    // 1. Route body project differs from :id.
    const bodyMismatch = await api('POST', '/api/projects/cross-a/plan/merge', {
      cookie: ownerCookie,
      body: { project: 'cross-b', keep: '1', merge: ['2'] },
    })
    assert.equal(bodyMismatch.status, 400)
    assert.match(bodyMismatch.json.error, /across projects/i)

    // 2. Qualified project:node ref from another project.
    const qualifiedRef = await api('POST', '/api/projects/cross-a/plan/merge', {
      cookie: ownerCookie,
      body: { keep: '1', merge: ['cross-b:2'] },
    })
    assert.equal(qualifiedRef.status, 400)
    assert.match(qualifiedRef.json.error, /across projects/i)

    // 3. Unqualified node id that exists only in another registered project ('2' is in cross-b, not cross-a).
    const otherProjNode = await api('POST', '/api/tools/plan.merge/call', {
      cookie: ownerCookie,
      body: { project: 'cross-a', input: { keep: '1', merge: ['2'] } },
    })
    assert.equal(otherProjNode.status, 400)
    assert.match(otherProjNode.json.error, /across projects/i)
  })

  it('refuses merging a step with a running errand unless force is true and actor is owner', async () => {
    const repo = makeTempRepo('merge-running')
    await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Merge Running', id: 'merge-running' },
    })
    const pid = 'merge-running'
    const seniorBearer = core.sigil.issue(`senior:${pid}`, `Senior (${pid})`)
    const otherSeniorBearer = core.sigil.issue('senior:other-proj', 'Senior (other-proj)')

    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Keep step', outcome: 'Keep' },
    })
    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Idle duplicate', outcome: 'Idle' },
    })
    await api('POST', `/api/projects/${pid}/plan`, {
      cookie: ownerCookie,
      body: { title: 'Running duplicate', outcome: 'Working' },
    })

    // Authorization checks: member, viewer, Voice, random agent, and other-project Senior are refused (403).
    for (const [label, opts] of [
      ['member', { cookie: memberCookie }],
      ['viewer', { cookie: viewerCookie }],
      ['voice', { bearer: voiceBearer }],
      ['random agent', { bearer: randomAgentBearer }],
      ['other senior', { bearer: otherSeniorBearer }],
    ] as const) {
      const denied = await api('POST', `/api/projects/${pid}/plan/merge`, {
        ...opts,
        body: { keep: '1', merge: ['2'] },
      })
      assert.equal(denied.status, 403, `${label} should get 403`)
    }

    // This project's Senior CAN merge an idle step.
    const seniorOk = await api('POST', '/api/tools/plan.merge/call', {
      bearer: seniorBearer,
      body: { project: pid, input: { keep: '1', merge: ['2'] } },
    })
    assert.equal(seniorOk.status, 200)
    assert.equal(seniorOk.json.result.keep.id, '1')

    // Start a running ('working') errand on step 3.
    const runningErrand = ophanimStore.insertErrand({
      id: 'err_live_3',
      project: pid,
      title: 'Live run on step 3',
      node: '3',
      worker: 'mock',
      state: 'working',
      brief: 'Working right now',
      budget: {},
      wantRun: true,
    })
    await api('PATCH', `/api/projects/${pid}/plan/3`, {
      cookie: ownerCookie,
      body: { status: 'working', errand: runningErrand.errand.id },
    })

    // Without force: refused (409) even for owner.
    const noForce = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1', merge: ['3'] },
    })
    assert.equal(noForce.status, 409)
    assert.match(noForce.json.error, /running/i)

    // With force as project Senior: refused (403) — only owner may force.
    const seniorForce = await api('POST', '/api/tools/plan.merge/call', {
      bearer: seniorBearer,
      body: { project: pid, input: { keep: '1', merge: ['3'], force: true } },
    })
    assert.equal(seniorForce.status, 403)
    assert.match(seniorForce.json.error, /owner/i)

    // With force as owner: succeeds (200), moves running errand onto keep, marks keep working.
    const ownerForce = await api('POST', `/api/projects/${pid}/plan/merge`, {
      cookie: ownerCookie,
      body: { keep: '1', merge: ['3'], force: true },
    })
    assert.equal(ownerForce.status, 200, JSON.stringify(ownerForce.json))
    assert.equal(ownerForce.json.keep.errand, 'err_live_3')
    assert.equal(ownerForce.json.keep.status, 'working')
    assert.deepEqual(ownerForce.json.moved.errands, ['err_live_3'])
    assert.equal(ophanimStore.getRecord('err_live_3')?.errand.node, '1')
    // Second merge appended cleanly under the existing "## Merged from" section (only one heading).
    assert.equal((ownerForce.json.keep.body.match(/## Merged from/g) ?? []).length, 1)
    assert.match(ownerForce.json.keep.body, /### 2: Idle duplicate/)
    assert.match(ownerForce.json.keep.body, /### 3: Running duplicate/)
  })

  it('degrades gracefully when sibling services (orison, ophanim) are absent and clears self-after links', async () => {
    const savedOrison = core.services.orison
    const savedOphanim = core.services.ophanim
    delete core.services.orison
    delete core.services.ophanim

    try {
      const repo = makeTempRepo('merge-standalone')
      await api('POST', '/api/projects', {
        cookie: ownerCookie,
        body: { path: repo, name: 'Standalone', id: 'merge-standalone' },
      })
      const pid = 'merge-standalone'

      await api('POST', `/api/projects/${pid}/plan`, {
        cookie: ownerCookie,
        body: { title: 'Prereq', outcome: 'Done first' },
      })
      await api('POST', `/api/projects/${pid}/plan`, {
        cookie: ownerCookie,
        body: { after: '1', title: 'Step Two', outcome: 'Depends on 1' },
      })
      await api('POST', `/api/projects/${pid}/plan`, {
        cookie: ownerCookie,
        body: { after: '2', title: 'Step Three', outcome: 'Depends on 2' },
      })

      // Merge 2 into 3 (keep 3 depended on 2, which depended on 1 -> keep 3 inherits after: 1, no self-loop).
      const res = await api('POST', `/api/projects/${pid}/plan/merge`, {
        cookie: ownerCookie,
        body: { keep: '3', merge: ['2'] },
      })
      assert.equal(res.status, 200)
      assert.equal(res.json.keep.after, '1')
      assert.deepEqual(res.json.moved.notes, [])

      // Standalone running errand detection via claimed node (working + errand) without ophanim service.
      await api('POST', `/api/projects/${pid}/plan`, {
        cookie: ownerCookie,
        body: { title: 'Claimed step', outcome: 'Active without ophanim' },
      })
      await api('POST', '/api/tools/plan.claim/call', {
        cookie: ownerCookie,
        body: { project: pid, input: { node: '4', errand: 'err_standalone_4' } },
      })
      const blocked = await api('POST', `/api/projects/${pid}/plan/merge`, {
        cookie: ownerCookie,
        body: { keep: '3', merge: ['4'] },
      })
      assert.equal(blocked.status, 409)
    } finally {
      core.services.orison = savedOrison
      core.services.ophanim = savedOphanim
    }
  })
})
