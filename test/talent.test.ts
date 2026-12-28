import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

// A stand-in Talent on a real port: the worker talks to it with the global fetch, as it does to the real one.
const t = { calls: [] as string[], bodies: {} as Record<string, any>, modelUp: true, decideFails: false, findings: [] as any[], round: 0 }
const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = String(req.url)
    const key = `${req.method} ${path}`
    t.calls.push(key)
    const body = raw ? JSON.parse(raw) : undefined
    t.bodies[key] = body
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    const stream = (events: unknown[]) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse(events)) }
    if (req.method !== 'GET' && req.headers['x-talent'] !== '1') return json({ error: 'no header' }, 403)
    if (path === '/api/health') return json(t.modelUp ? { ok: true, model: { id: 'qwen' } } : { ok: false, error: 'fetch failed' })
    if (path === '/api/decide') {
      if (t.decideFails) return json({ error: 'Decisions are off.' }, 502)
      return json({ answers: { kind: { type: 'choice', choice: 'work', probabilities: { work: 0.9, note: 0.1 } }, project: { type: 'choice', choice: 'b', probabilities: { b: 0.8, none: 0.2 } }, q: { type: 'noul', p: 0.7 } } })
    }
    if (path === '/api/systems') return json({ snap: { worst: 'fault', faults: 1, warns: 0, doctor: { findings: t.findings } } })
    if (path === '/api/refinery') return json({ id: 'r1' })
    if (path === '/api/refinery/r1' || path === '/api/decomp/d1' || path.startsWith('/api/conversations/') && req.method === 'PATCH') return json({})
    if (path === '/api/refinery/r1/turn') { t.round++; return stream([{ type: 'partial', reading: 'x' }, { type: 'state', state: {} }, { type: 'done' }]) }
    if (path === '/api/conversations/r1') return json({ id: 'r1', refinery: { product: `Brief, round ${t.round}`, open: t.round > 1 ? [] : ['how it is checked'], ready: t.round > 1, turns: [{ role: 'refinery', text: 'Shaped it.', changes: ['named the outcome'], questions: t.round > 1 ? [] : [{ id: 'q1', text: 'How is it checked?', options: ['Tests', 'By eye'] }] }] } })
    if (path === '/api/decomp/executors') return json({ available: ['local', 'agy'], agents: true })
    if (path === '/api/decomp') return json({ id: 'd1' })
    if (path === '/api/decomp/d1/plan?run=1') return stream([{ type: 'phase', phase: 'planning' }, { type: 'subtask', subtask: { id: 's1', title: 'Write it', status: 'running' } }, { type: 'log', entry: { text: 'Dispatched s1' } }, { type: 'subtask', subtask: { id: 's1', title: 'Write it', status: 'done' } }, { type: 'done' }])
    if (path === '/api/conversations/d1') return json({ id: 'd1', decomp: { phase: 'done', report: 'It is written and checked.', subtasks: [{ id: 's1', title: 'Write it', status: 'done' }], orchestratorTokens: { input: 900, output: 100 } } })
    if (path === '/api/decomp/d1/stop') return json({ ok: true })
    json({ error: 'not found' }, 404)
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as any).port}`

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-talent-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.TALENT_URL = base

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')
const talentMod = await import('../server/talent/index.ts')
const { talentWorker } = await import('../server/ophanim/workers/talent.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
orison.register(core)
core.services.ladder = { list: () => [{ id: 'alpha', name: 'Alpha', status: 'active' }, { id: 'beta', name: 'Beta', status: 'active' }, { id: 'old', name: 'Old', status: 'archived' }], get: () => undefined }
let office: any
core.services.vigil = { office: (def: any) => { office = def } }
const talent = talentMod.register(core)

const post = async (path: string, body?: unknown) => { const r = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }); return { status: r.status, body: await r.json() as any } }
after(() => { server.close(); rmSync(dataDir, { recursive: true, force: true }) })

describe('Talent inside Miracle', () => {
  it('suggests what a note is and which project it is for, from probabilities', async () => {
    const n = (await post('/api/notes', { body: 'Fix the login page so the password field keeps focus' })).body
    const s = (await post('/api/talent/suggest', { note: n.id })).body
    assert.equal(s.kind.kind, 'work')
    assert.deepEqual([s.project.id, s.project.name], ['beta', 'Beta'], 'letter b is the second live project')
    const asked = t.bodies['POST /api/decide']
    assert.equal(asked.provider, 'local')
    assert.ok(asked.state.note.includes('login page'))
    assert.deepEqual(Object.keys(asked.questions.project.options), ['none', 'a', 'b'], 'archived projects are not offered')
    const before = t.calls.length
    await talent.suggest(n.id)
    assert.equal(t.calls.length, before, 'the same version of a note is asked about once')
  })

  it('says why when nobody can answer, and asks again next time', async () => {
    const n = (await post('/api/notes', { body: 'Another note long enough to judge' })).body
    t.decideFails = true
    assert.match((await talent.suggest(n.id)).none ?? '', /Decisions are off/)
    t.decideFails = false
    assert.equal((await talent.suggest(n.id)).kind?.kind, 'work')
    core.settings.set('talent.decide', 'off', { kind: 'you', id: 'u', role: 'owner' } as any)
    const m = (await post('/api/notes', { body: 'A third note long enough to judge' })).body
    assert.match((await talent.suggest(m.id)).none ?? '', /switched off/)
    core.settings.set('talent.decide', 'local', { kind: 'you', id: 'u', role: 'owner' } as any)
  })

  it('sharpens a note into a brief over rounds of questions', async () => {
    const n = (await post('/api/notes', { body: 'make the export faster' })).body
    const first = (await post('/api/talent/sharpen', { note: n.id })).body
    assert.equal(first.session, 'r1')
    assert.equal(first.brief, 'Brief, round 1')
    assert.deepEqual(first.questions, [{ id: 'q1', text: 'How is it checked?', options: ['Tests', 'By eye'] }])
    const put = t.bodies['PUT /api/refinery/r1']
    assert.equal(put.line, 'gas')
    assert.equal(put.crude, 'make the export faster')
    assert.match(put.instructions, /Done when/)
    const second = (await post('/api/talent/sharpen', { note: n.id, session: 'r1', answers: { q1: 'Tests' } })).body
    assert.deepEqual(t.bodies['POST /api/refinery/r1/turn'].answers, { q1: 'Tests' })
    assert.equal(second.ready, true)
    assert.equal(second.questions.length, 0)
    assert.equal(t.calls.filter((c) => c === 'POST /api/refinery').length, 1, 'the second round carries on in the same session')
    assert.equal(((await (await app.request(`/api/notes/${n.id}`)).json()) as any).body, 'make the export faster', 'the note is untouched')
    t.modelUp = false
    const down = await post('/api/talent/sharpen', { note: n.id })
    assert.equal(down.status, 503)
    assert.match(down.body.error, /model is not loaded/)
    t.modelUp = true
  })

  it("carries Talent's doctor findings to the Vigil and clears the ones that healed", async () => {
    assert.equal(office.id, 'doctor')
    core.db.exec("CREATE TABLE IF NOT EXISTS vigil_findings (id TEXT PRIMARY KEY, key TEXT NOT NULL, office TEXT NOT NULL, closed_at TEXT)")
    core.db.prepare("INSERT INTO vigil_findings (id, key, office) VALUES ('f1', 'doctor:gone', 'doctor')").run()
    t.findings = [{ id: 'searxng.down', component: 'searxng', severity: 'fault', title: 'SearXNG is not running', evidence: 'docker inspect searxng → exited', impact: 'Research falls back to DuckDuckGo', fixes: [{ label: 'Start SearXNG' }] }, { id: 'tip', severity: 'info', title: 'A tip' }]
    const found: any[] = []
    const resolved: string[] = []
    const r = await office.run({ find: (f: any) => found.push(f), resolve: (k: string) => resolved.push(k) })
    assert.equal(found.length, 1)
    assert.equal(found[0].key, 'doctor:searxng.down')
    assert.equal(found[0].kind, 'machine')
    assert.match(found[0].body, /DuckDuckGo/)
    assert.match(found[0].body, /Start SearXNG/)
    assert.deepEqual(resolved, ['doctor:gone'])
    assert.equal(r.did, true)
    assert.ok(!t.calls.some((c) => c.startsWith('POST /api/systems')), 'it presses nothing on the Systems page')
    t.findings = []
    t.modelUp = false
    found.length = 0
    await office.run({ find: (f: any) => found.push(f), resolve: () => {} })
    assert.equal(found[0].key, 'doctor:model')
    t.modelUp = true
  })

  it('hires the Talent team as a worker: an owner allows it, Talent plans and runs in the worktree', async () => {
    const det = await talentWorker.detect({ talentUrl: base, bypassCache: true })
    assert.equal(det.installed, true)
    assert.match(det.version ?? '', /local, agy/)
    assert.equal((await talentWorker.detect({ talentUrl: 'http://127.0.0.1:1', bypassCache: true })).installed, false)
    const session = await talentWorker.run({ errandId: 'e1', worktree: dataDir, llamaUrl: '', talentUrl: base, dataDir, tmpDir: dataDir, sandboxMode: 'off' as any, sandboxed: false })
    await session.prompt('Write the thing')
    const events: any[] = []
    for await (const e of session.events) {
      events.push(e)
      if (e.kind === 'permission') { assert.equal(e.requirePetition, true); assert.ok(!t.calls.includes('POST /api/decomp'), 'nothing starts before the answer'); e.respond(true) }
      if (e.kind === 'done' || e.kind === 'error') break
    }
    const done = events.at(-1)
    assert.equal(done.kind, 'done', JSON.stringify(done))
    assert.match(done.summary, /1 of 1 subtasks done/)
    assert.equal(done.tokens, 1000)
    assert.deepEqual(t.bodies['PUT /api/decomp/d1'], { request: 'Write the thing', folder: { kind: 'path', path: dataDir } })
    assert.deepEqual(events.filter((e) => e.kind === 'plan').at(-1).items, [{ text: 'Write it', done: true }])
    await session.cancel()

    const refusedSession = await talentWorker.run({ errandId: 'e2', worktree: dataDir, llamaUrl: '', talentUrl: base, dataDir, tmpDir: dataDir, sandboxMode: 'off' as any, sandboxed: false })
    const before = t.calls.filter((c) => c === 'POST /api/decomp').length
    await refusedSession.prompt('No')
    for await (const e of refusedSession.events) { if (e.kind === 'permission') e.respond(false); if (e.kind === 'error') { assert.match(e.error, /not allowed/); break } }
    assert.equal(t.calls.filter((c) => c === 'POST /api/decomp').length, before)
    await refusedSession.cancel()
  })
})
