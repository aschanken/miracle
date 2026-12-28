import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

// Set temp MIRACLE_DATA and real auth (MIRACLE_DEV=0) before importing server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-spec-deltas-'))
const dataDir = join(tmpRoot, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
let ownerCookie: string
let memberCookie: string
let viewerCookie: string
let agentSecret: string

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

/** Create a real temporary git repo with an initial commit. */
function makeTempGitRepo(name: string): string {
  const dir = join(tmpRoot, 'repos', name)
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@miracle.local'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Miracle Test'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`, 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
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

  registerAltar(core)
  // Register twice on the same core to verify idempotent listener cleanup.
  registerLadder(core)
  registerLadder(core)

  const setup = await api('POST', '/api/auth/setup', {
    body: { username: 'ash', name: 'Ash', password: 'owner-password-123' },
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

  memberCookie = (await api('POST', '/api/auth/login', {
    body: { username: 'member1', password: 'user-password-123' },
  })).cookie!
  viewerCookie = (await api('POST', '/api/auth/login', {
    body: { username: 'viewer1', password: 'user-password-123' },
  })).cookie!
  agentSecret = core.sigil.issue('senior-worker', 'Senior Worker')
})

after(() => {
  core.services.ladder?.closeWatchers?.()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('Spec deltas: all operations, claims kept on CHANGE, orphan flag on REMOVE', () => {
  it('applies ADD, CHANGE, REMOVE, RETITLE, and WHY ops, preserves S-n and rung claims on CHANGE, and flags orphans on REMOVE', async () => {
    const repo = makeTempGitRepo('ops-proj')
    const reg = await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Ops Project' },
    })
    assert.equal(reg.status, 201)
    const projectId = reg.json.id as string

    // Seed initial spec via PUT
    const seed = await api('PUT', `/api/projects/${projectId}/specs/auth`, {
      cookie: ownerCookie,
      body: {
        title: 'Authentication',
        body: 'Initial authentication rationale.',
        musts: [
          'Users sign in with username and password.',
          'Passwords are hashed with scrypt.',
          'Sessions expire after 30 days.',
        ],
      },
    })
    assert.equal(seed.status, 200)
    assert.deepEqual(
      seed.json.musts.map((m: any) => [m.id, m.text]),
      [
        ['S-1', 'Users sign in with username and password.'],
        ['S-2', 'Passwords are hashed with scrypt.'],
        ['S-3', 'Sessions expire after 30 days.'],
      ],
    )

    // Create two rungs: rung 1 claims S-1 and S-2; rung 2 claims S-3.
    const r1 = (await api('POST', `/api/projects/${projectId}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Build login and hashing',
        outcome: 'Login works',
        done_when: 'npm test',
        specs: ['auth#S-1', 'auth#S-2'],
      },
    })).json
    const r2 = (await api('POST', `/api/projects/${projectId}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Build session expiry',
        outcome: 'Sessions expire',
        done_when: 'npm test',
        specs: ['auth#S-3'],
      },
    })).json

    // Gaps should start clean
    const initialGaps = (await api('GET', `/api/projects/${projectId}/gaps`, { cookie: ownerCookie })).json
    assert.equal(initialGaps.ok, true)
    assert.deepEqual(initialGaps.orphanedRungs, [])

    // 1) Owner proposes a delta exercising RETITLE, WHY, CHANGE S-1, and ADD must (as text block)
    const prop1 = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: {
          spec: 'auth',
          reason: 'Clarify login wording and add rate limiting',
          ops: [
            'RETITLE: Authentication & Sessions',
            'WHY: Protect every Miracle account over the tailnet.',
            'CHANGE S-1: Users sign in with username, password, or trusted tailnet login.',
            'ADD must: Failed logins are rate-limited.',
          ].join('\n'),
        },
      },
    })
    assert.equal(prop1.status, 200)
    const d1 = prop1.json.result
    assert.equal(d1.state, 'proposed')
    assert.equal(d1.spec, 'auth')
    assert.equal(d1.by, 'ash')
    assert.equal(d1.petition, undefined, 'owner proposals do not open a Petition')
    assert.ok(d1.file.startsWith('.project/specs/deltas/'))
    const d1ActivePath = join(repo, d1.file)
    assert.ok(existsSync(d1ActivePath), 'proposed delta file must exist in .project/specs/deltas/')

    // Apply without passing project (resolved by delta id alone!)
    const apply1 = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: d1.id } },
    })
    assert.equal(apply1.status, 200)
    const res1 = apply1.json.result
    assert.equal(res1.delta.state, 'applied')
    assert.ok(res1.delta.appliedAt)
    assert.equal(res1.delta.file, `.project/specs/deltas/archive/${d1.id}.md`)
    assert.equal(existsSync(d1ActivePath), false, 'applied delta must move out of deltas/')
    assert.ok(existsSync(join(repo, res1.delta.file)), 'applied delta must exist in deltas/archive/')

    // Verify spec title, intro (WHY), kept S-1 number + rung claim, and new S-4
    assert.equal(res1.spec.title, 'Authentication & Sessions')
    assert.match(res1.spec.body, /Protect every Miracle account over the tailnet\./)
    assert.deepEqual(
      res1.spec.musts.map((m: any) => [m.id, m.text, m.claimedBy]),
      [
        ['S-1', 'Users sign in with username, password, or trusted tailnet login.', [r1.id]],
        ['S-2', 'Passwords are hashed with scrypt.', [r1.id]],
        ['S-3', 'Sessions expire after 30 days.', [r2.id]],
        ['S-4', 'Failed logins are rate-limited.', []],
      ],
    )

    // Scroll contains spec.changed with one-sentence summary
    const changedEvents = core.scroll.query({ project: projectId, type: 'spec.changed' })
    assert.equal(changedEvents.length, 1)
    assert.match(changedEvents[0].summary, /Changed spec auth/)
    assert.equal(changedEvents[0].data?.delta, d1.id)

    // Re-applying an already-applied delta returns 409
    const doubleApply = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: d1.id } },
    })
    assert.equal(doubleApply.status, 409)

    // 2) Validation: REMOVE without reason must fail with 400
    const badRemove = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: { spec: 'auth', ops: 'REMOVE S-3' },
      },
    })
    assert.equal(badRemove.status, 400)

    // 3) REMOVE S-3 (trailing cited must) -> leaves r2 with visible orphan flag reported by plan.gaps
    const prop2 = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: {
          spec: 'auth',
          reason: 'Move session lifetime to settings',
          ops: 'REMOVE S-3\nreason: Session lifetime is now configurable in settings.',
        },
      },
    })
    assert.equal(prop2.status, 200)
    const d2 = prop2.json.result

    const apply2 = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: d2.id } },
    })
    assert.equal(apply2.status, 200)
    assert.deepEqual(apply2.json.result.orphanedNodes, [r2.id])
    assert.deepEqual(apply2.json.result.removed, [
      {
        id: 'S-3',
        text: 'Sessions expire after 30 days.',
        ref: 'auth#S-3',
        citedBy: [r2.id],
      },
    ])

    // Check rung 2 on disk AND via GET /api/projects/:id has visible orphan flag
    const r2File = readFileSync(join(repo, '.project', 'plan', `${r2.id}.md`), 'utf8')
    assert.match(r2File, /orphan:\s*true/)
    assert.match(r2File, /auth#S-3/)

    const projDetail = (await api('GET', `/api/projects/${projectId}`, { cookie: ownerCookie })).json
    const r2Loaded = projDetail.plan.find((n: any) => n.id === r2.id)
    assert.equal(r2Loaded.orphan, true)
    assert.deepEqual(r2Loaded.orphanedSpecs, ['auth#S-3'])

    // plan.gaps reports the orphaned rung
    const gapsAfterRemove = (await api('POST', '/api/tools/plan.gaps/call', {
      bearer: agentSecret,
      body: { project: projectId, input: {} },
    })).json.result
    assert.equal(gapsAfterRemove.ok, false)
    assert.deepEqual(gapsAfterRemove.orphanedRungs, [
      { node: r2.id, title: r2.title, refs: ['auth#S-3'], orphan: true },
    ])
    assert.ok(gapsAfterRemove.brokenCitations.some((b: any) => b.node === r2.id && b.ref === 'auth#S-3'))

    // Adding a new must after S-3 was removed (and S-4 exists) allocates S-5, never reusing S-3;
    // test trailing removal too: remove S-4, then ADD -> must get S-5!
    const propTrailing = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: {
          spec: 'auth',
          ops: [{ op: 'REMOVE', id: 'S-4', reason: 'Superseded by global middleware' }],
          reason: 'Remove S-4 before adding replacement',
        },
      },
    })
    assert.equal(propTrailing.status, 200)
    await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: propTrailing.json.result.id } },
    })

    const propAddAfter = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: {
          spec: 'auth',
          ops: [{ op: 'ADD', text: 'Login attempts are throttled per IP.' }],
          reason: 'Replace removed rate-limit requirement',
        },
      },
    })
    assert.equal(propAddAfter.status, 200)
    const appliedAdd = (await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: propAddAfter.json.result.id } },
    })).json.result
    assert.ok(
      appliedAdd.spec.musts.some((m: any) => m.id === 'S-5' && m.text === 'Login attempts are throttled per IP.'),
      'new must after trailing removal must get S-5 and never reuse S-4',
    )

    // Updating r2 to claim auth#S-5 clears its orphan flag and closes plan.gaps
    const fixedR2 = await api('PATCH', `/api/projects/${projectId}/plan/${r2.id}`, {
      cookie: ownerCookie,
      body: { specs: ['auth#S-5'] },
    })
    assert.equal(fixedR2.status, 200)
    assert.equal(fixedR2.json.orphan, undefined)
    const gapsFixed = (await api('GET', `/api/projects/${projectId}/gaps`, { cookie: ownerCookie })).json
    assert.equal(gapsFixed.ok, true)
    assert.deepEqual(gapsFixed.orphanedRungs, [])
  })
})

describe('Spec deltas: Petition path for non-owner proposals and authorization guards', () => {
  it('opens an owner-only Petition for an agent proposal, blocks premature apply, and applies/rejects on owner answer', async () => {
    const repo = makeTempGitRepo('petition-proj')
    const projectId = (await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Petition Project' },
    })).json.id as string

    await api('PUT', `/api/projects/${projectId}/specs/api`, {
      cookie: ownerCookie,
      body: {
        title: 'HTTP API',
        musts: ['Every route returns JSON.', 'Errors return { error }.'],
      },
    })

    // Agent proposes a delta -> opens an undoable: false Petition on the Altar
    const prop = await api('POST', '/api/tools/spec.propose/call', {
      bearer: agentSecret,
      body: {
        project: projectId,
        input: {
          spec: 'api',
          reason: 'Document pagination contract',
          ops: ['ADD must: List routes accept limit and cursor.'],
        },
      },
    })
    assert.equal(prop.status, 200)
    const delta = prop.json.result
    assert.equal(delta.state, 'proposed')
    assert.equal(delta.by, 'senior-worker')
    assert.ok(delta.petition, 'non-owner proposal must open a Petition')

    const pet = core.services.altar.get(delta.petition)
    assert.ok(pet)
    assert.equal(pet.state, 'open')
    assert.equal(pet.undoable, false, 'spec delta Petition must require an owner')

    // Agent cannot apply before approval -> 403
    const agentApplyEarly = await api('POST', '/api/tools/spec.apply/call', {
      bearer: agentSecret,
      body: { input: { delta: delta.id } },
    })
    assert.equal(agentApplyEarly.status, 403)

    // Member cannot apply -> 403, and cannot answer the undoable: false Petition -> 403
    const memberApply = await api('POST', '/api/tools/spec.apply/call', {
      cookie: memberCookie,
      body: { input: { delta: delta.id } },
    })
    assert.equal(memberApply.status, 403)

    const memberAnswer = await api('POST', `/api/petitions/${delta.petition}/answer`, {
      cookie: memberCookie,
      body: { chosen: 0 },
    })
    assert.equal(memberAnswer.status, 403)

    // Viewer cannot propose, apply, or reject
    const viewerPropose = await api('POST', `/api/projects/${projectId}/specs/api/deltas`, {
      cookie: viewerCookie,
      body: { ops: ['ADD must: No.'], reason: 'nope' },
    })
    assert.equal(viewerPropose.status, 403)

    // External trust cannot propose
    await assert.rejects(
      () =>
        core.tools.call(
          'spec.propose',
          { project: projectId, spec: 'api', ops: ['ADD must: Hacked'], reason: 'evil' },
          { actor: { kind: 'external', id: 'webhook:x' } },
        ),
      (e: any) => e instanceof ToolError && e.status === 403,
    )

    // Owner answers Petition with chosen: 0 ("Apply delta") -> delta applies & archives automatically
    const ownerApprove = await api('POST', `/api/petitions/${delta.petition}/answer`, {
      cookie: ownerCookie,
      body: { chosen: 0 },
    })
    assert.equal(ownerApprove.status, 200)

    const deltasAfter = (await api('GET', `/api/projects/${projectId}/specs/api/deltas`, {
      cookie: ownerCookie,
    })).json
    // Unshared viewer is blocked (403); once shared, viewer may read
    assert.equal((await api('GET', `/api/projects/${projectId}/specs/api/deltas`, { cookie: viewerCookie })).status, 403)
    await api('PUT', `/api/projects/${projectId}`, { cookie: ownerCookie, body: { members: ['viewer1'] } })
    assert.equal((await api('GET', `/api/projects/${projectId}/specs/api/deltas`, { cookie: viewerCookie })).status, 200)
    const applied = deltasAfter.find((d: any) => d.id === delta.id)
    assert.equal(applied.state, 'applied')
    assert.equal(applied.archived, true)
    assert.ok(existsSync(join(repo, '.project', 'specs', 'deltas', 'archive', `${delta.id}.md`)))

    const specNow = (await api('POST', '/api/tools/spec.read/call', {
      bearer: agentSecret,
      body: { project: projectId, input: { id: 'api' } },
    })).json.result
    assert.equal(specNow.musts.length, 3)
    assert.equal(specNow.musts[2].id, 'S-3')
    assert.equal(specNow.musts[2].text, 'List routes accept limit and cursor.')

    // Second agent proposal: owner answers chosen: 1 ("Reject delta") -> stays rejected, spec unchanged
    const propRejectPet = await api('POST', '/api/tools/spec.propose/call', {
      bearer: agentSecret,
      body: {
        project: projectId,
        input: {
          spec: 'api',
          reason: 'Remove JSON requirement',
          ops: 'REMOVE S-1\nreason: Switch to XML.',
        },
      },
    })
    const rejDelta = propRejectPet.json.result
    assert.ok(rejDelta.petition)

    const ownerDecline = await api('POST', `/api/petitions/${rejDelta.petition}/answer`, {
      cookie: ownerCookie,
      body: { chosen: 1 },
    })
    assert.equal(ownerDecline.status, 200)

    const rejectedList = (await api('GET', `/api/projects/${projectId}/specs/api/deltas?state=rejected`, {
      cookie: ownerCookie,
    })).json
    assert.equal(rejectedList.length, 1)
    assert.equal(rejectedList[0].id, rejDelta.id)
    assert.equal(rejectedList[0].state, 'rejected')
    assert.equal(rejectedList[0].archived, false)

    // Third agent proposal: owner rejects directly via spec.reject -> withdraws open Petition
    const propDirectRej = await api('POST', '/api/tools/spec.propose/call', {
      bearer: agentSecret,
      body: {
        project: projectId,
        input: {
          spec: 'api',
          reason: 'Experimental change',
          ops: ['ADD must: Support GraphQL.'],
        },
      },
    })
    const d3 = propDirectRej.json.result
    assert.ok(d3.petition)

    // Non-owner cannot call spec.reject
    const agentReject = await api('POST', '/api/tools/spec.reject/call', {
      bearer: agentSecret,
      body: { input: { delta: d3.id, reason: 'try' } },
    })
    assert.equal(agentReject.status, 403)

    const ownerReject = await api('POST', '/api/tools/spec.reject/call', {
      cookie: ownerCookie,
      body: { input: { delta: d3.id, reason: 'Out of scope' } },
    })
    assert.equal(ownerReject.status, 200)
    assert.equal(ownerReject.json.result.state, 'rejected')
    assert.equal(ownerReject.json.result.rejectReason, 'Out of scope')
    assert.equal(core.services.altar.get(d3.petition)?.state, 'withdrawn')

    // Fourth case: non-owner calling spec.apply WITH an already-approved Petition succeeds
    // (simulates detached/post-restart approval where the Petition was answered before apply ran)
    const manualPet = core.services.altar.open({
      project: projectId,
      from: { kind: 'agent', id: 'senior-worker', name: 'Senior Worker' },
      question: 'Apply detached spec delta to api?',
      options: [{ label: 'Apply delta' }, { label: 'Reject delta' }],
      recommended: 0,
      undoable: false,
    })
    await api('POST', `/api/petitions/${manualPet.id}/answer`, {
      cookie: ownerCookie,
      body: { chosen: 0 },
    })
    const detachedId = '2026-12-16-api-detached-approved'
    const detachedPath = join(repo, '.project', 'specs', 'deltas', `${detachedId}.md`)
    writeFileSync(
      detachedPath,
      `---\nspec: api\nstate: proposed\nby: senior-worker\nat: '2026-12-16T20:10:00.000Z'\npetition: ${manualPet.id}\nreason: Detached approval test\n---\n\nADD must: Health endpoint returns 200.\n`,
      'utf8',
    )
    const agentApplyApproved = await api('POST', '/api/tools/spec.apply/call', {
      bearer: agentSecret,
      body: { input: { delta: detachedId } },
    })
    assert.equal(agentApplyApproved.status, 200)
    assert.equal(agentApplyApproved.json.result.delta.state, 'applied')
    assert.ok(
      agentApplyApproved.json.result.spec.musts.some((m: any) => m.text === 'Health endpoint returns 200.'),
    )
  })
})

describe('Spec deltas: PUT renames, direct-edit history, and disk-truth rescan', () => {
  it('keeps S-n numbers on PUT with renames, records every direct edit in history newest first, and matches disk after rescan', async () => {
    const repo = makeTempGitRepo('direct-rescan-proj')
    const projectId = (await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Direct & Rescan Project' },
    })).json.id as string

    // 1) Initial PUT creates spec + records initial applied delta
    const p1 = await api('PUT', `/api/projects/${projectId}/specs/storage`, {
      cookie: ownerCookie,
      body: {
        title: 'Storage',
        body: 'Durable local SQLite storage.',
        reason: 'Establish storage baseline',
        musts: [
          'Database uses WAL mode.',
          'Migrations are idempotent.',
          'Writes are atomic on disk.',
        ],
      },
    })
    assert.equal(p1.status, 200)
    assert.ok(p1.json.delta, 'initial PUT should record an applied delta')

    // Rung claims S-3
    const rung = (await api('POST', `/api/projects/${projectId}/plan`, {
      cookie: ownerCookie,
      body: {
        title: 'Atomic file writer',
        outcome: 'Writes never tear',
        done_when: 'npm test',
        specs: ['storage#S-3'],
      },
    })).json

    // Small tick so timestamps are strictly ordered
    await new Promise((r) => setTimeout(r, 15))

    // 2) Direct PUT with `renames: { "S-3": "new text" }` preserves S-3 & its rung claim
    await api('PUT', `/api/projects/${projectId}`, { cookie: ownerCookie, body: { members: ['member1', 'viewer1'] } })
    const p2 = await api('PUT', `/api/projects/${projectId}/specs/storage`, {
      cookie: memberCookie,
      body: {
        title: 'Storage',
        body: 'Durable local SQLite storage.',
        reason: 'Tighten wording on atomic writes',
        musts: [
          'Database uses WAL mode.',
          'Migrations are idempotent.',
          'Writes use temp file plus atomic rename.',
        ],
        renames: {
          'S-3': 'Writes use temp file plus atomic rename.',
        },
      },
    })
    assert.equal(p2.status, 200)
    assert.deepEqual(p2.json.removed, [])
    const s3 = p2.json.musts.find((m: any) => m.id === 'S-3')
    assert.ok(s3, 'S-3 must keep its number when renamed via PUT renames')
    assert.equal(s3.text, 'Writes use temp file plus atomic rename.')
    assert.deepEqual(s3.claimedBy, [rung.id], 'rung claim on S-3 must remain intact')
    assert.ok(p2.json.delta, 'direct edit with rename must record an applied delta')

    // Invalid rename target returns 400
    const badRename = await api('PUT', `/api/projects/${projectId}/specs/storage`, {
      cookie: ownerCookie,
      body: {
        title: 'Storage',
        musts: ['Database uses WAL mode.'],
        renames: { 'S-99': 'Does not exist' },
      },
    })
    assert.equal(badRename.status, 400)

    await new Promise((r) => setTimeout(r, 15))

    // 3) Apply a proposed delta on top so history mixes direct edits + delta applies
    const p3Prop = await api('POST', `/api/projects/${projectId}/specs/storage/deltas`, {
      cookie: ownerCookie,
      body: {
        ops: ['ADD must: Backups verify SHA-256 checksums.'],
        reason: 'Add integrity check requirement',
      },
    })
    assert.equal(p3Prop.status, 201)
    const p3Apply = await api(
      'POST',
      `/api/projects/${projectId}/specs/storage/deltas/${p3Prop.json.id}/apply`,
      { cookie: ownerCookie },
    )
    assert.equal(p3Apply.status, 200)

    // 4) GET /history returns applied deltas newest first with who, when, and why
    const histRes = await api('GET', `/api/projects/${projectId}/specs/storage/history`, {
      cookie: viewerCookie,
    })
    assert.equal(histRes.status, 200)
    const history = histRes.json as any[]
    assert.equal(history.length, 3)
    assert.equal(history[0].id, p3Prop.json.id)
    assert.equal(history[0].who, 'ash')
    assert.equal(history[0].why, 'Add integrity check requirement')
    assert.ok(history[0].when)

    assert.equal(history[1].id, p2.json.delta)
    assert.equal(history[1].who, 'member1')
    assert.equal(history[1].why, 'Tighten wording on atomic writes')
    assert.equal(history[1].direct, true)
    assert.deepEqual(history[1].ops, [
      { op: 'CHANGE', id: 'S-3', text: 'Writes use temp file plus atomic rename.' },
    ])

    assert.equal(history[2].id, p1.json.delta)
    assert.equal(history[2].who, 'ash')
    assert.equal(history[2].why, 'Establish storage baseline')
    assert.ok(history[0].when >= history[1].when && history[1].when >= history[2].when)

    // 5) Disk-truth rescan test:
    //    - tamper with SQLite index (delete all rows + insert a phantom row)
    //    - write a brand new proposed delta file directly on disk
    //    - write a brand new archived applied delta file directly on disk
    //    - delete one old archived delta file from disk
    const deltasRoot = join(repo, '.project', 'specs', 'deltas')
    const archiveRoot = join(deltasRoot, 'archive')

    // Delete oldest direct edit file from disk
    unlinkSync(join(archiveRoot, `${p1.json.delta}.md`))

    // Add a manual proposed delta on disk
    const manualPropId = '2026-12-16-storage-manual-prop'
    writeFileSync(
      join(deltasRoot, `${manualPropId}.md`),
      `---\nspec: storage\nstate: proposed\nby: hand-edit\nat: '2026-12-16T21:00:00.000Z'\nreason: Hand-written proposal\n---\n\nADD must: Compact database weekly.\n`,
      'utf8',
    )

    // Add a manual archived applied delta on disk
    const manualArchId = '2026-12-16-storage-manual-arch'
    writeFileSync(
      join(archiveRoot, `${manualArchId}.md`),
      `---\nspec: storage\nstate: applied\nby: hand-edit\nat: '2099-01-01T00:05:00.000Z'\nappliedAt: '2099-01-01T00:06:00.000Z'\nreason: Hand-archived history\n---\n\nWHY: Protocol-first storage spec.\n`,
      'utf8',
    )

    // Corrupt SQLite index directly: wipe and insert phantom row
    core.db.prepare('DELETE FROM ladder_spec_deltas WHERE project = ?').run(projectId)
    core.db
      .prepare(
        `INSERT INTO ladder_spec_deltas
           (project, id, spec, state, by, at, summary, ops_json, file, archived, mtime_ms)
         VALUES (?, '2026-01-01-phantom', 'storage', 'proposed', 'ghost', '2026-01-01T00:00:00.000Z', 'Ghost', '[]', '.project/specs/deltas/2026-01-01-phantom.md', 0, 0)`,
      )
      .run(projectId)

    // Run rescan and verify DB index matches exact files on disk
    const rescanned = core.services.ladder.rescanSpecDeltas(projectId)
    const diskActiveIds = readdirSync(deltasRoot)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3))
    const diskArchiveIds = readdirSync(archiveRoot)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3))
    const expectedIds = [...diskActiveIds, ...diskArchiveIds].sort()

    const dbRows = core.db
      .prepare('SELECT id, state, archived, file FROM ladder_spec_deltas WHERE project = ? ORDER BY id')
      .all(projectId) as any[]

    assert.deepEqual(
      dbRows.map((r) => r.id),
      expectedIds,
      'SQLite index ids must exactly match delta files on disk after rescan',
    )
    assert.equal(rescanned.length, expectedIds.length)
    assert.ok(!dbRows.some((r) => r.id === '2026-01-01-phantom'), 'phantom DB row must be removed')
    assert.ok(!dbRows.some((r) => r.id === p1.json.delta), 'deleted disk file must be removed from DB')
    assert.ok(dbRows.some((r) => r.id === manualPropId && r.state === 'proposed' && r.archived === 0))
    assert.ok(dbRows.some((r) => r.id === manualArchId && r.state === 'applied' && r.archived === 1))

    // API routes reflect the rescanned truth
    const afterDeltas = (await api('GET', `/api/projects/${projectId}/specs/storage/deltas`, {
      cookie: ownerCookie,
    })).json
    assert.deepEqual(
      afterDeltas.map((d: any) => d.id).sort(),
      expectedIds,
    )

    const afterHistory = (await api('GET', `/api/projects/${projectId}/specs/storage/history`, {
      cookie: ownerCookie,
    })).json
    assert.equal(afterHistory[0].id, manualArchId)
    assert.equal(afterHistory[0].who, 'hand-edit')
    assert.equal(afterHistory[0].why, 'Hand-archived history')
  })
})

describe('Spec deltas: boundary, stale conflict, and safety probes', () => {
  it('supports creating a new spec via delta, blocks stale conflicts, mismatched spec routes, and path traversal', async () => {
    const repo = makeTempGitRepo('edge-proj')
    const projectId = (await api('POST', '/api/projects', {
      cookie: ownerCookie,
      body: { path: repo, name: 'Edge Project' },
    })).json.id as string

    // Create brand-new spec purely via delta (RETITLE + WHY + ADD)
    const createProp = await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: {
          spec: 'logging',
          reason: 'Introduce logging spec',
          ops: [
            { op: 'RETITLE', title: 'Logging' },
            { op: 'WHY', text: 'Every change is observable.' },
            { op: 'ADD', text: 'Every state change appends a Scroll line.' },
            { op: 'ADD', text: 'Logs never include secrets.' },
          ],
        },
      },
    })
    assert.equal(createProp.status, 200)
    const appliedNew = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: createProp.json.result.id } },
    })
    assert.equal(appliedNew.status, 200)
    assert.equal(appliedNew.json.result.spec.id, 'logging')
    assert.equal(appliedNew.json.result.spec.musts.length, 2)

    // Propose two deltas targeting S-2; apply REMOVE first -> second CHANGE S-2 fails cleanly with 400
    const dRemove = (await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: { spec: 'logging', ops: 'REMOVE S-2\nreason: Covered by Ark spec.' },
      },
    })).json.result
    const dStaleChange = (await api('POST', '/api/tools/spec.propose/call', {
      cookie: ownerCookie,
      body: {
        project: projectId,
        input: { spec: 'logging', ops: 'CHANGE S-2: Logs redact bearer tokens.' },
      },
    })).json.result

    assert.equal(
      (await api('POST', '/api/tools/spec.apply/call', {
        cookie: ownerCookie,
        body: { input: { delta: dRemove.id } },
      })).status,
      200,
    )

    const staleRes = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { delta: dStaleChange.id } },
    })
    assert.equal(staleRes.status, 400)
    assert.match(staleRes.json.error, /S-2/)

    // Route :spec mismatch returns 404
    const mismatch = await api(
      'POST',
      `/api/projects/${projectId}/specs/other/deltas/${dStaleChange.id}/reject`,
      { cookie: ownerCookie, body: { reason: 'wrong spec' } },
    )
    assert.equal(mismatch.status, 404)

    // Path traversal rejected on spec and delta ids
    for (const bad of ['../escape', 'a/b', 'Bad_Slug']) {
      const badSpec = await api('POST', '/api/tools/spec.propose/call', {
        cookie: ownerCookie,
        body: { project: projectId, input: { spec: bad, ops: ['ADD must: No.'] } },
      })
      assert.equal(badSpec.status, 400)
    }
    const badDelta = await api('POST', '/api/tools/spec.apply/call', {
      cookie: ownerCookie,
      body: { input: { project: projectId, delta: '../outside' } },
    })
    assert.equal(badDelta.status, 400)

    // Member proposal (on a shared project) opens an owner-only Petition too
    await api('PUT', `/api/projects/${projectId}`, { cookie: ownerCookie, body: { members: ['member1'] } })
    const memberProp = await api('POST', `/api/projects/${projectId}/specs/logging/deltas`, {
      cookie: memberCookie,
      body: {
        ops: ['ADD must: Timestamps use ISO 8601 UTC.'],
        reason: 'Standardize log timestamps',
      },
    })
    assert.equal(memberProp.status, 201)
    assert.ok(memberProp.json.petition, 'member proposal must open a Petition for an owner')
    assert.equal(core.services.altar.get(memberProp.json.petition)?.undoable, false)
  })
})
