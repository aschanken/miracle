import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-related-test-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const alphaDir = join(rootTmp, 'proj-alpha')
const betaDir = join(rootTmp, 'proj-beta')

mkdirSync(dataDir, { recursive: true })
mkdirSync(fakeHome, { recursive: true })
mkdirSync(join(alphaDir, 'docs'), { recursive: true })
mkdirSync(join(betaDir, 'docs'), { recursive: true })

// Initialize a real git repo for project alpha so git-backed Seals and Task: trailers can be tested.
function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}
git(alphaDir, ['init', '-b', 'main'])
writeFileSync(
  join(alphaDir, 'docs', 'architecture.md'),
  '# Architecture Overview\n\nService boundaries, message buses, and storage layout.\n',
)
writeFileSync(
  join(alphaDir, 'docs', 'telemetry.md'),
  '# Telemetry Pipeline\n\nMetrics ingestion, ring buffers, and trace sampling.\n',
)
writeFileSync(
  join(alphaDir, 'docs', 'quantum-lattice.md'),
  '# Quantum Lattice Cryptography\n\nPost-quantum lattice key exchange and kyber encapsulation notes.\n',
)
git(alphaDir, ['add', '.'])
git(alphaDir, ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'init alpha'])

writeFileSync(join(betaDir, 'docs', 'architecture.md'), '# Beta Architecture\n\nUnrelated beta architecture.\n')

const origHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.HOME = fakeHome

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, COOKIE, requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOrison } = await import('../server/orison/index.ts')
const { register: registerScriptorium } = await import('../server/scriptorium/index.ts')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { register: registerVoice } = await import('../server/voice/index.ts')
const { register: registerRelated } = await import('../server/related/index.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError || err instanceof AuthError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
mountAuth(app)

const core = makeCore(app)

// Capture tools offered to coordinators during wakes (for external trust check).
let lastCoordTools: string[] = []
core.choir = {
  async complete(opts) {
    if (opts.label.startsWith('coord:')) {
      lastCoordTools = (opts.tools ?? []).map((t) => t.name)
    }
    return { text: 'Noted.', usage: { in: 10, out: 5 }, model: 'mock' }
  },
  state: () => ({
    provider: 'mock',
    reachable: true,
    models: [{ id: 'mock', role: 'small', loaded: true }],
    queue: { you: 0, errands: 0, vigil: 0 },
    today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 },
  }),
}

let fakeNowMs = Date.now()
registerLadder(core)
registerOrison(core)
registerScriptorium(core)
registerEpiphany(core, { autoRenderCheck: false })
registerRelated(core, { now: () => fakeNowMs, ttlMs: 60_000 })
registerOphanim(core)
registerVoice(core)

after(async () => {
  core.services.related?.dispose?.()
  core.services.voice?.dispose?.()
  await core.services.ophanim?.dispose?.()
  core.services.ladder?.closeWatchers?.()
  process.env.HOME = origHome
  rmSync(rootTmp, { recursive: true, force: true })
})

// Auth setup: owner + viewer sessions + agent token
const setupRes = await app.request('/api/auth/setup', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'ash', name: 'Ash', password: 'owner-password-123' }),
})
assert.equal(setupRes.status, 200)
const ownerCookie = (setupRes.headers.get('set-cookie') ?? '').split(';')[0]
assert.ok(ownerCookie.startsWith(`${COOKIE}=`))
const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' }

const viewerCreate = await app.request('/api/users', {
  method: 'POST',
  headers: ownerHeaders,
  body: JSON.stringify({ username: 'guest', name: 'Guest Viewer', role: 'viewer', password: 'viewer-password-123' }),
})
assert.equal(viewerCreate.status, 200)
const viewerLogin = await app.request('/api/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'guest', password: 'viewer-password-123' }),
})
assert.equal(viewerLogin.status, 200)
const viewerCookie = (viewerLogin.headers.get('set-cookie') ?? '').split(';')[0]
const viewerHeaders = { Cookie: viewerCookie }

const ownerActor = { kind: 'you' as const, id: 'ash', name: 'Ash', role: 'owner' as const }

// Register projects alpha and beta
const alpha = core.services.ladder.register({ path: alphaDir, name: 'Alpha', id: 'alpha' }, ownerActor)
const beta = core.services.ladder.register({ path: betaDir, name: 'Beta', id: 'beta' }, ownerActor)
assert.equal(alpha.id, 'alpha')
assert.equal(beta.id, 'beta')

// Write spec `auth` with musts S-1, S-2 in alpha
core.services.ladder.writeSpec(
  'alpha',
  {
    id: 'auth',
    title: 'Authentication Spec',
    body: 'Session cookies and Sigil guards.',
    musts: ['Verify session cookies on every route', 'Reject viewers on write operations'],
  },
  ownerActor,
)

// Create plan rungs in alpha
const rung1 = core.services.ladder.createNode(
  'alpha',
  {
    title: 'Implement Sigil guard',
    outcome: 'Every API route checks actor identity',
    done_when: 'npm test',
    specs: ['auth#S-1', 'auth#S-2'],
  },
  ownerActor,
)
const rung2 = core.services.ladder.createNode(
  'alpha',
  {
    title: 'Wire telemetry exporter',
    outcome: 'Export metrics cleanly',
    done_when: 'npm test',
  },
  ownerActor,
)

// Reindex Scriptorium so docs/architecture.md, docs/telemetry.md, docs/quantum-lattice.md exist
core.services.scriptorium.reindex()
const allDocs = core.services.scriptorium.listDocs() as any[]
const archDoc = allDocs.find((d) => d.source === 'project' && d.scope === 'alpha' && d.path === 'docs/architecture.md')
const telDoc = allDocs.find((d) => d.source === 'project' && d.scope === 'alpha' && d.path === 'docs/telemetry.md')
const quantDoc = allDocs.find((d) => d.source === 'project' && d.scope === 'alpha' && d.path === 'docs/quantum-lattice.md')
const betaArchDoc = allDocs.find((d) => d.source === 'project' && d.scope === 'beta' && d.path === 'docs/architecture.md')
assert.ok(archDoc && telDoc && quantDoc && betaArchDoc, 'expected project docs to be indexed')

// Create errands in alpha
const errandMain = await core.services.ophanim.create(
  {
    project: 'alpha',
    title: 'Build Sigil middleware',
    brief: 'Implement Sigil guard checks.',
    node: rung1.id,
    worker: 'mock',
    start: false,
  },
  ownerActor,
)
const errandSibling = await core.services.ophanim.create(
  {
    project: 'alpha',
    title: 'Follow-up Sigil hardening',
    brief: 'Second pass on the same step.',
    node: rung1.id,
    worker: 'mock',
    start: false,
  },
  ownerActor,
)
const errandTrailer = await core.services.ophanim.create(
  {
    project: 'alpha',
    title: 'Telemetry branch commit',
    brief: `Fix metrics flushing.\n\nTask: ${rung2.id}`,
    worker: 'mock',
    start: false,
  },
  ownerActor,
)

// Attach a Seal mentioning docs/architecture.md to errandMain
const sealArch = {
  check: { command: 'npm test', exitCode: 0, output: 'ok' },
  diffSummary: ' docs/architecture.md | 12 ++++++++++++\n 1 file changed, 12 insertions(+)',
  filesChanged: 1,
  verdict: 'pass',
  sealedAt: new Date(fakeNowMs).toISOString(),
}
core.db.prepare('UPDATE errands SET seal_json = ?, state = ? WHERE id = ?').run(JSON.stringify(sealArch), 'review_ready', errandMain.id)

// Attach a real git branch with a commit touching docs/telemetry.md + Task trailer to errandTrailer
git(alphaDir, ['checkout', '-b', `errand/${errandTrailer.id}`])
writeFileSync(
  join(alphaDir, 'docs', 'telemetry.md'),
  '# Telemetry Pipeline\n\nMetrics ingestion, ring buffers, trace sampling, and batch flush.\n',
)
git(alphaDir, ['add', 'docs/telemetry.md'])
git(alphaDir, ['-c', 'user.name=Miracle', '-c', 'user.email=miracle@local', 'commit', '-m', `errand: Telemetry\n\nTask: ${rung2.id}`])
git(alphaDir, ['checkout', 'main'])
core.db.prepare('UPDATE errands SET branch = ?, base_branch = ? WHERE id = ?').run(`errand/${errandTrailer.id}`, 'main', errandTrailer.id)

// Artifacts: one made by errandMain (`maker`), one submitted into errandMain (`onSubmit: resume`)
const artMadeRes = core.services.epiphany.create(
  {
    title: 'Sigil Audit Report',
    html: '<html><body><h1>Sigil Audit</h1><p>All routes verified.</p></body></html>',
    scope: 'alpha',
    capabilities: [],
  },
  { kind: 'agent', id: `worker:${errandMain.id}` },
  { errand: errandMain.id },
)
assert.equal(artMadeRes.ok, true)
const artMade = artMadeRes.artifact

const artFormRes = core.services.epiphany.create(
  {
    title: 'Deployment Confirmation Form',
    html: '<html><body><h1>Confirm</h1><p>Submit deployment parameters.</p></body></html>',
    scope: 'alpha',
    capabilities: ['submit'],
    onSubmit: { do: 'resume', errand: errandMain.id },
  },
  ownerActor,
)
assert.equal(artFormRes.ok, true)
const artForm = artFormRes.artifact

// Notes: wikilinks, note sent to errand, note routed to rung, soft-similarity note, same-project close-in-time note
const noteB = core.services.orison.create(
  { title: 'Cookie Rotation Plan', body: 'Details about rotating session tokens safely.', category: 'inbox' },
  ownerActor,
)
const noteA = core.services.orison.create(
  { title: 'Auth Design Sketch', body: `See [[Cookie Rotation Plan]] for token lifetimes.`, category: 'inbox' },
  ownerActor,
)
const noteSentErrand = core.services.orison.create(
  { title: 'Investigate middleware order', body: 'Make sure auth runs before every API handler.', category: 'task', frontmatter: { project: 'alpha' } },
  ownerActor,
)
core.scroll.append({
  type: 'note.sent',
  actor: ownerActor,
  project: 'alpha',
  errand: errandMain.id,
  summary: 'Sent note to errand',
  data: { note: noteSentErrand.id },
})

const noteRoutedRung = core.services.orison.create(
  { title: 'Add exporter tests', body: 'Need unit tests for the telemetry exporter step.', category: 'task', frontmatter: { project: 'alpha' } },
  ownerActor,
)
core.scroll.append({
  type: 'routed',
  actor: ownerActor,
  project: 'alpha',
  summary: 'Routed note to rung',
  data: { note: noteRoutedRung.id, node: rung2.id },
})

// Custom Scroll event carrying two IDs (a note and a doc)
const noteScrollLink = core.services.orison.create(
  { title: 'Release Checklist', body: 'Verify every checklist item before shipping.', category: 'inbox' },
  ownerActor,
)
core.scroll.append({
  type: 'review.noted',
  actor: ownerActor,
  project: 'alpha',
  summary: 'Linked release checklist to architecture doc',
  data: { note: noteScrollLink.id, doc: archDoc.id },
})

// Soft-link note: shares distinctive words with docs/quantum-lattice.md (NO hard link, NO project)
const noteQuantum = core.services.orison.create(
  {
    title: 'Post-Quantum Lattice Key Exchange',
    body: 'Exploring kyber encapsulation and quantum lattice cryptography primitives.',
    category: 'inbox',
  },
  ownerActor,
)
// Also give noteQuantum one hard wikilink so we can test hard links ranking strictly above soft links!
const noteHardTarget = core.services.orison.create(
  { title: 'Bananas and Mangoes', body: 'Completely unrelated fruit inventory list.', category: 'inbox' },
  ownerActor,
)
core.services.orison.update(
  noteQuantum.id,
  { body: `Exploring kyber encapsulation and quantum lattice cryptography primitives.\n\nSee [[Bananas and Mangoes]].` },
  ownerActor,
)

// Same-project close-in-time note (no shared words with artMade, no hard link)
const noteSameProj = core.services.orison.create(
  {
    title: 'Zebra Flamingo',
    body: 'Quiet ornithology observation.',
    category: 'inbox',
    frontmatter: { project: 'alpha' },
  },
  ownerActor,
)

async function getRelated(params: string, headers: Record<string, string> = ownerHeaders) {
  const res = await app.request(`/api/related?${params}`, { headers })
  const body = await res.json() as any
  return { status: res.status, body }
}

describe('related: hard links in both directions', () => {
  it('links notes via [[wikilinks]] and backlinks in both directions', async () => {
    const fwd = await getRelated(`kind=note&id=${encodeURIComponent(noteA.id)}`)
    assert.equal(fwd.status, 200)
    const toB = fwd.body.items.find((x: any) => x.kind === 'note' && x.id === noteB.id)
    assert.ok(toB, 'noteA should link to noteB')
    assert.ok(toB.weight >= 0.6 && toB.weight <= 1.0)
    assert.equal(toB.href, `/orison/${noteB.id}`)

    const back = await getRelated(`kind=note&id=${encodeURIComponent(noteB.id)}`)
    assert.equal(back.status, 200)
    const toA = back.body.items.find((x: any) => x.kind === 'note' && x.id === noteA.id)
    assert.ok(toA, 'noteB should backlink to noteA')
    assert.ok(toA.weight >= 0.6 && toA.weight <= 1.0)
    assert.match(toA.why, /links to this note/i)
  })

  it('links notes sent to an errand (Scroll note.sent) in both directions', async () => {
    const fromNote = await getRelated(`kind=note&id=${encodeURIComponent(noteSentErrand.id)}`)
    const toErr = fromNote.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    assert.ok(toErr, 'note should link to errand it was sent to')
    assert.ok(toErr.weight >= 0.6)
    assert.equal(toErr.href, `/errands/${errandMain.id}`)

    const fromErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandMain.id)}`)
    const toNote = fromErr.body.items.find((x: any) => x.kind === 'note' && x.id === noteSentErrand.id)
    assert.ok(toNote, 'errand should link back to note sent to it')
    assert.ok(toNote.weight >= 0.6)
  })

  it('links notes routed to a rung (Scroll routed) in both directions', async () => {
    const rungComposite = `alpha:${rung2.id}`
    const fromNote = await getRelated(`kind=note&id=${encodeURIComponent(noteRoutedRung.id)}`)
    const toRung = fromNote.body.items.find((x: any) => x.kind === 'rung' && x.id === rungComposite)
    assert.ok(toRung, 'note should link to routed rung')
    assert.ok(toRung.weight >= 0.6)
    assert.equal(toRung.href, `/ladder/alpha?rung=${encodeURIComponent(rung2.id)}`)

    const fromRung = await getRelated(`kind=rung&id=${encodeURIComponent(rungComposite)}`)
    const toNote = fromRung.body.items.find((x: any) => x.kind === 'note' && x.id === noteRoutedRung.id)
    assert.ok(toNote, 'rung should link back to routed note')
    assert.ok(toNote.weight >= 0.6)

    // Also verify live Orison POST /api/notes/:id/act { action: 'rung' } links note <-> created rung both ways
    const noteToAct = core.services.orison.create(
      { title: 'Add health check endpoint', body: 'Expose /healthz for tailnet probes.', category: 'task', frontmatter: { project: 'alpha' } },
      ownerActor,
    )
    const actRes = await app.request(`/api/notes/${noteToAct.id}/act`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ action: 'rung', project: 'alpha' }),
    })
    assert.equal(actRes.status, 200)
    const actedNote = (await actRes.json()) as any
    const m = /Rung\s+([^\s]+)/.exec(actedNote.outcome?.label ?? '')
    assert.ok(m, 'expected rung id in acted note outcome')
    const actedRungComposite = `alpha:${m[1]}`

    const fromActed = await getRelated(`kind=note&id=${encodeURIComponent(noteToAct.id)}`)
    assert.ok(fromActed.body.items.some((x: any) => x.kind === 'rung' && x.id === actedRungComposite && x.weight >= 0.6))
    const fromCreatedRung = await getRelated(`kind=rung&id=${encodeURIComponent(actedRungComposite)}`)
    assert.ok(fromCreatedRung.body.items.some((x: any) => x.kind === 'note' && x.id === noteToAct.id && x.weight >= 0.6))
  })

  it('links errand <-> rung <-> spec (with musts), sibling errands, and Task: trailers in both directions', async () => {
    const rung1Id = `alpha:${rung1.id}`
    const rung2Id = `alpha:${rung2.id}`
    const specAuthId = 'alpha:auth'

    // Errand -> Rung, Spec, and sibling errand on same step
    const fromErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandMain.id)}`)
    const hitRung = fromErr.body.items.find((x: any) => x.kind === 'rung' && x.id === rung1Id)
    const hitSpec = fromErr.body.items.find((x: any) => x.kind === 'spec' && x.id === specAuthId)
    const hitSibling = fromErr.body.items.find((x: any) => x.kind === 'errand' && x.id === errandSibling.id)
    assert.ok(hitRung && hitRung.weight >= 0.6, 'errand should link to its rung')
    assert.ok(hitSpec && hitSpec.weight >= 0.6 && hitSpec.why.includes('S-1'), 'errand should link to rung spec with musts')
    assert.ok(hitSibling && hitSibling.weight >= 0.6 && hitSibling.why === 'same step', 'errand should link to sibling errand on same step')

    // Rung -> Errand and Spec (also test bare rung id with ?project=alpha)
    const fromRung = await getRelated(`kind=rung&id=${encodeURIComponent(rung1.id)}&project=alpha`)
    const backErr = fromRung.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    const toSpec = fromRung.body.items.find((x: any) => x.kind === 'spec' && x.id === specAuthId)
    assert.ok(backErr && backErr.weight >= 0.6, 'rung should link back to errand')
    assert.ok(toSpec && toSpec.weight >= 0.6 && toSpec.why.includes('S-1'), 'rung should link to spec')

    // Spec -> Rung and Errand
    const fromSpec = await getRelated(`kind=spec&id=${encodeURIComponent(specAuthId)}`)
    const specToRung = fromSpec.body.items.find((x: any) => x.kind === 'rung' && x.id === rung1Id)
    const specToErr = fromSpec.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    assert.ok(specToRung && specToRung.weight >= 0.6, 'spec should link back to rung')
    assert.ok(specToErr && specToErr.weight >= 0.6, 'spec should link back to errand')
    assert.equal(hitSpec.href, '/ladder/alpha/specs#auth')

    // Task: trailer links errandTrailer <-> rung2 in both directions
    const fromTrailerErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandTrailer.id)}`)
    const trailerToRung = fromTrailerErr.body.items.find((x: any) => x.kind === 'rung' && x.id === rung2Id)
    assert.ok(trailerToRung && trailerToRung.weight >= 0.6, 'Task: trailer errand should link to rung2')

    const fromRung2 = await getRelated(`kind=rung&id=${encodeURIComponent(rung2Id)}`)
    const rung2ToTrailer = fromRung2.body.items.find((x: any) => x.kind === 'errand' && x.id === errandTrailer.id)
    assert.ok(rung2ToTrailer && rung2ToTrailer.weight >= 0.6, 'rung2 should link back to Task: trailer errand')
  })

  it('links artifacts made by an errand (maker) and submitted into an errand in both directions', async () => {
    // Maker
    const fromMade = await getRelated(`kind=artifact&id=${encodeURIComponent(artMade.id)}`)
    const madeToErr = fromMade.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    assert.ok(madeToErr && madeToErr.weight >= 0.6, 'artifact should link to maker errand')
    assert.equal(madeToErr.why, 'made by this errand')

    const fromErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandMain.id)}`)
    const errToMade = fromErr.body.items.find((x: any) => x.kind === 'artifact' && x.id === artMade.id)
    assert.ok(errToMade && errToMade.weight >= 0.6, 'errand should link to artifact it made')
    assert.equal(errToMade.why, 'made by this errand')
    assert.equal(errToMade.href, `/epiphany/${artMade.id}`)

    // Submitted into errand (onSubmit: resume)
    const fromForm = await getRelated(`kind=artifact&id=${encodeURIComponent(artForm.id)}`)
    const formToErr = fromForm.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    assert.ok(formToErr && formToErr.weight >= 0.6, 'form artifact should link to target errand')

    const errToForm = fromErr.body.items.find((x: any) => x.kind === 'artifact' && x.id === artForm.id)
    assert.ok(errToForm && errToForm.weight >= 0.6, 'errand should link to artifact submitted into it')
  })

  it('links Seal files (diffSummary and git branch diff) to matching project docs in both directions without cross-project leaks', async () => {
    // Seal diffSummary -> docs/architecture.md
    const fromErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandMain.id)}`)
    const toArch = fromErr.body.items.find((x: any) => x.kind === 'doc' && x.id === archDoc.id)
    const toBetaArch = fromErr.body.items.find((x: any) => x.kind === 'doc' && x.id === betaArchDoc.id)
    assert.ok(toArch && toArch.weight >= 0.6, 'errand Seal should link to alpha docs/architecture.md')
    // The library is searched hub-wide, so shared words may still suggest it, but never as something the errand touched.
    assert.ok(!toBetaArch || (toBetaArch.why === 'similar words' && toBetaArch.weight < 0.5), 'must not match same relative path in a different project')

    const fromArch = await getRelated(`kind=doc&id=${encodeURIComponent(archDoc.id)}`)
    const backErr = fromArch.body.items.find((x: any) => x.kind === 'errand' && x.id === errandMain.id)
    assert.ok(backErr && backErr.weight >= 0.6, 'doc should link back to errand whose Seal touched it')

    // Git branch diff -> docs/telemetry.md
    const fromTelErr = await getRelated(`kind=errand&id=${encodeURIComponent(errandTrailer.id)}`)
    const toTel = fromTelErr.body.items.find((x: any) => x.kind === 'doc' && x.id === telDoc.id)
    assert.ok(toTel && toTel.weight >= 0.6, 'errand git branch diff should link to docs/telemetry.md')

    const fromTelDoc = await getRelated(`kind=doc&id=${encodeURIComponent(telDoc.id)}`)
    const backTelErr = fromTelDoc.body.items.find((x: any) => x.kind === 'errand' && x.id === errandTrailer.id)
    assert.ok(backTelErr && backTelErr.weight >= 0.6, 'docs/telemetry.md should link back to errandTrailer')
  })

  it('links two entities carried by the same Scroll event in both directions', async () => {
    const fromNote = await getRelated(`kind=note&id=${encodeURIComponent(noteScrollLink.id)}`)
    const toDoc = fromNote.body.items.find((x: any) => x.kind === 'doc' && x.id === archDoc.id)
    assert.ok(toDoc && toDoc.weight >= 0.6, 'note should link to doc named in same Scroll event')

    const fromDoc = await getRelated(`kind=doc&id=${encodeURIComponent(archDoc.id)}`)
    const toNote = fromDoc.body.items.find((x: any) => x.kind === 'note' && x.id === noteScrollLink.id)
    assert.ok(toNote && toNote.weight >= 0.6, 'doc should link back to note named in same Scroll event')
  })
})

describe('related: soft links and ranking', () => {
  it('ranks Lector/FTS similar-words and same-project close-in-time soft links strictly below hard links', async () => {
    const res = await getRelated(`kind=note&id=${encodeURIComponent(noteQuantum.id)}`)
    assert.equal(res.status, 200)
    const items = res.body.items as any[]
    assert.ok(items.length >= 2)

    // Sorted descending by weight
    for (let i = 1; i < items.length; i++) {
      assert.ok(items[i - 1].weight >= items[i].weight, 'items must be sorted descending by weight')
    }

    const hard = items.find((x) => x.kind === 'note' && x.id === noteHardTarget.id)
    const softDoc = items.find((x) => x.kind === 'doc' && x.id === quantDoc.id)
    assert.ok(hard, 'expected hard wikilink target')
    assert.ok(softDoc, 'expected Lector FTS soft link to quantum-lattice doc')
    assert.ok(hard.weight >= 0.6 && hard.weight <= 1.0, `hard weight out of range: ${hard.weight}`)
    assert.ok(softDoc.weight > 0 && softDoc.weight < 0.5, `soft weight must be < 0.5, got ${softDoc.weight}`)
    assert.equal(softDoc.why, 'similar words')
    assert.ok(items.indexOf(hard) < items.indexOf(softDoc), 'hard link must rank before soft link')

    // Same-project close-in-time soft link
    const projRes = await getRelated(`kind=note&id=${encodeURIComponent(noteSameProj.id)}`)
    const proxItem = projRes.body.items.find((x: any) => x.kind === 'artifact' && x.id === artMade.id)
    assert.ok(proxItem, 'expected same-project close-in-time soft link')
    assert.ok(proxItem.weight > 0 && proxItem.weight < 0.5, `soft proximity weight must be < 0.5, got ${proxItem.weight}`)
    assert.match(proxItem.why, /same project/i)

    // limit parameter trims results without corrupting the cached full list
    const limited = await getRelated(`kind=note&id=${encodeURIComponent(noteQuantum.id)}&limit=1`)
    assert.equal(limited.body.items.length, 1)
    assert.equal(limited.body.items[0].id, hard.id)
    const fullAgain = await getRelated(`kind=note&id=${encodeURIComponent(noteQuantum.id)}&limit=20`)
    assert.ok(fullAgain.body.items.length >= 2, 'subsequent larger limit must still see full cached items')

    // Reverse direction: doc -> note via similar words
    const fromQuantDoc = await getRelated(`kind=doc&id=${encodeURIComponent(quantDoc.id)}`)
    const backQuantumNote = fromQuantDoc.body.items.find((x: any) => x.kind === 'note' && x.id === noteQuantum.id)
    assert.ok(backQuantumNote && backQuantumNote.weight > 0 && backQuantumNote.weight < 0.5 && backQuantumNote.why === 'similar words')
  })
})

describe('related: caching and Scroll invalidation', () => {
  it('caches per (kind, id) for 60 seconds, ignores unrelated Scroll events, and invalidates on naming Scroll event or TTL', async () => {
    const cacheTarget = core.services.orison.create(
      { title: 'Cache Subject', body: 'Initial body with no links.', category: 'inbox' },
      ownerActor,
    )
    const cacheLinkDest = core.services.orison.create(
      { title: 'Fresh Destination', body: 'Destination note.', category: 'inbox' },
      ownerActor,
    )
    const unrelatedNote = core.services.orison.create(
      { title: 'Volcano Giraffe', body: 'Tectonic savanna geology with zero overlap.', category: 'inbox' },
      ownerActor,
    )

    const s0 = core.services.related.stats()
    const first = await getRelated(`kind=note&id=${encodeURIComponent(cacheTarget.id)}`)
    assert.equal(first.status, 200)
    assert.equal(first.body.items.some((x: any) => x.id === cacheLinkDest.id), false)
    const s1 = core.services.related.stats()
    assert.equal(s1.misses, s0.misses + 1)

    // Edit note file directly on disk (no Scroll event): cache must serve stale result within 60s
    const noteFile = join(dataDir, 'notes', `${cacheTarget.id}.md`)
    const raw = readFileSync(noteFile, 'utf8')
    writeFileSync(noteFile, `${raw}\n\nNow linking [[Fresh Destination]].\n`, 'utf8')

    // Unrelated Scroll event must NOT evict cacheTarget
    core.scroll.append({
      type: 'note.saved',
      actor: ownerActor,
      summary: 'Saved unrelated bystander',
      data: { note: unrelatedNote.id },
    })

    fakeNowMs += 30_000 // 30s < 60s TTL
    const stillCached = await getRelated(`kind=note&id=${encodeURIComponent(cacheTarget.id)}`)
    assert.equal(stillCached.body.items.some((x: any) => x.id === cacheLinkDest.id), false, 'cache should still hit after unrelated Scroll event')
    const s2 = core.services.related.stats()
    assert.equal(s2.hits, s1.hits + 1)

    // Scroll event naming cacheTarget drops its cache entry immediately
    core.scroll.append({
      type: 'note.saved',
      actor: ownerActor,
      summary: 'Saved cache subject',
      data: { note: cacheTarget.id },
    })

    const refreshed = await getRelated(`kind=note&id=${encodeURIComponent(cacheTarget.id)}`)
    assert.equal(refreshed.body.items.some((x: any) => x.id === cacheLinkDest.id), true, 'Scroll event naming note must invalidate cache')
    const s3 = core.services.related.stats()
    assert.equal(s3.misses, s2.misses + 1)

    // Advance past 60s TTL: entry expires naturally
    fakeNowMs += 61_000
    await getRelated(`kind=note&id=${encodeURIComponent(cacheTarget.id)}`)
    const s4 = core.services.related.stats()
    assert.equal(s4.misses, s3.misses + 1, 'entry must expire after 60s TTL')
  })
})

describe('related: unknown IDs, validation, Sigil, and coordinator tool', () => {
  it('returns an empty list (200) for any unknown id across all kinds, and 400 for invalid kind/missing id', async () => {
    for (const kind of ['note', 'rung', 'spec', 'doc', 'artifact', 'errand']) {
      const r = await getRelated(`kind=${kind}&id=${encodeURIComponent('nonexistent/does-not-exist-xyz')}`)
      assert.equal(r.status, 200, `unknown ${kind} id must return 200`)
      assert.deepEqual(r.body, { items: [] })
    }

    const badKind = await getRelated('kind=widget&id=abc')
    assert.equal(badKind.status, 400)

    const missingId = await getRelated('kind=note')
    assert.equal(missingId.status, 400)
  })

  it('enforces Sigil auth, allows viewer reads, rejects share header, and never returns trashed notes', async () => {
    // Unauthenticated -> 401
    const unauth = await app.request(`/api/related?kind=note&id=${encodeURIComponent(noteA.id)}`)
    assert.equal(unauth.status, 401)

    // Public share header -> 403
    const shared = await app.request(`/api/related?kind=note&id=${encodeURIComponent(noteA.id)}`, {
      headers: { ...viewerHeaders, 'x-miracle-share': 'public' },
    })
    assert.equal(shared.status, 403)

    // A viewer reads what is related to a note once the note is shared with them, and sees only shared notes there.
    assert.equal((await getRelated(`kind=note&id=${encodeURIComponent(noteA.id)}`, viewerHeaders)).status, 404)
    for (const n of [noteA, noteB]) {
      const sh = await app.request(`/api/notes/${n.id}/share`, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ people: [{ with: 'guest', can: 'view' }] }) })
      assert.equal(sh.status, 200)
    }
    const viewerRes = await getRelated(`kind=note&id=${encodeURIComponent(noteA.id)}`, viewerHeaders)
    assert.equal(viewerRes.status, 200)
    assert.ok(viewerRes.body.items.some((x: any) => x.kind === 'note' && x.id === noteB.id))

    // Trashed notes are never returned even if referenced by a Scroll event
    const doomed = core.services.orison.create({ title: 'Doomed Secret Note', body: 'Temporary text.', category: 'inbox' }, ownerActor)
    core.scroll.append({
      type: 'review.noted',
      actor: ownerActor,
      summary: 'Linked doomed note to noteA',
      data: { note: doomed.id, linkedNote: noteA.id },
    })
    const delRes = await app.request(`/api/notes/${doomed.id}`, { method: 'DELETE', headers: ownerHeaders })
    assert.equal(delRes.status, 200)

    const afterTrash = await getRelated(`kind=note&id=${encodeURIComponent(noteA.id)}`, viewerHeaders)
    assert.equal(afterTrash.body.items.some((x: any) => x.id === doomed.id), false, 'trashed note must not appear')
  })

  it('exposes read-only tool related.find for coordinators including external trust', async () => {
    const def = core.tools.get('related.find')
    assert.ok(def, 'related.find tool must be registered')
    assert.ok(!def.gated, 'related.find must be read-only (not gated)')

    const out = (await core.tools.call(
      'related.find',
      { kind: 'rung', id: rung1.id },
      { actor: { kind: 'agent', id: 'senior:alpha', name: 'Senior (alpha)' }, project: 'alpha' },
    )) as any
    assert.ok(Array.isArray(out.items))
    assert.ok(out.items.some((x: any) => x.kind === 'errand' && x.id === errandMain.id))
    assert.ok(out.items.some((x: any) => x.kind === 'spec' && x.id === 'alpha:auth'))

    // Verify Voice coordinator exposes related.find even on an external-trust wake!
    lastCoordTools = []
    core.services.voice.enqueueWake({
      conv: 'voice',
      source: 'note.sent',
      trust: 'external',
      lane: 'you',
      payload: { note: noteA.id, text: 'External note text' },
    })
    // Wait briefly for the async wake drain to invoke seraph.complete
    for (let i = 0; i < 40 && lastCoordTools.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.ok(lastCoordTools.includes('related.find'), `related.find must be allowed under external trust (got: ${lastCoordTools.join(', ')})`)
  })
})
