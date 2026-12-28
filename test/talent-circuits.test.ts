import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')

const fake = {
  calls: [] as string[],
  bodies: {} as Record<string, any>,
  streamHop: 0,
  humanBody: undefined as any,
}

const evolvedGraph = {
  blocks: [
    { id: 'start', kind: 'prompt', label: 'Draft v2' },
    { id: 'review', kind: 'human', label: 'Human Review v2' },
  ],
  edges: [{ from: 'start', fromPort: 'out', to: 'review' }],
  vars: { goal: 'ship v2' },
  summary: 'MUTATE improved Draft prompt.',
}

const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = String(req.url)
    const key = `${req.method} ${path}`
    fake.calls.push(key)
    const body = raw ? JSON.parse(raw) : undefined
    fake.bodies[key] = body
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    const stream = (events: unknown[]) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse(events)) }
    if (req.method !== 'GET' && req.headers['x-talent'] !== '1') return json({ error: 'missing x-talent header' }, 403)
    if (path === '/api/health') return json({ ok: true, model: { id: 'qwen' } })
    if (path === '/api/loop' && req.method === 'POST') return json({ id: 'loop-1' })
    if (path === '/api/loop/loop-1/graph' && req.method === 'PUT') return json({ id: 'loop-1', loop: body })
    if (path === '/api/loop/loop-1/play' && req.method === 'POST') return json({ started: true })
    if (path === '/api/loop/loop-1/stop' && req.method === 'POST') return json({ ok: true })
    if (path === '/api/loop/loop-1/human' && req.method === 'POST') {
      fake.humanBody = body
      return json({ ok: true, resumed: true })
    }
    if (path === '/api/loop/loop-1/stream' && req.method === 'GET') {
      fake.streamHop++
      if (fake.streamHop === 1) {
        return stream([
          { type: 'round_end', round: 1, record: { round: 1, status: 'running', varsSnapshot: { goal: 'ship' } } },
          { type: 'ledger_add', entry: { id: 'l1', round: 1, kind: 'lesson', outcome: 'worked', title: 'Cache hit', body: 'Reusing AST cut latency 60%.' } },
          { type: 'spend', spendUsd: 0.042, tokens: { input: 100, output: 50 } },
          {
            type: 'state',
            state: {
              phase: 'awaiting_human',
              currentRound: 1,
              spendUsd: 0.042,
              vars: { goal: 'ship' },
              pendingHuman: { round: 1, blockId: 'review', label: 'Approve Draft', prompt: 'Looks good to continue?' },
            },
          },
          { type: 'done' },
        ])
      }
      return stream([
        { type: 'graph_patched', ...evolvedGraph },
        { type: 'ledger_add', entry: { id: 'l2', round: 2, kind: 'champion', outcome: 'worked', title: 'Best prompt', body: 'v2 passed checks.' } },
        { type: 'round_end', round: 2, record: { round: 2, status: 'done', varsSnapshot: { goal: 'ship v2' } } },
        { type: 'done' },
      ])
    }
    if (path === '/api/conversations/loop-1' && req.method === 'GET') {
      return json({
        id: 'loop-1',
        loop: {
          phase: 'done',
          currentRound: 2,
          spendUsd: 0.084,
          vars: { goal: 'ship v2' },
          ledger: [
            { id: 'l1', round: 1, kind: 'lesson', outcome: 'worked', title: 'Cache hit', body: 'Reusing AST cut latency 60%.' },
            { id: 'l2', round: 2, kind: 'champion', outcome: 'worked', title: 'Best prompt', body: 'v2 passed checks.' },
            { id: 'l3', round: 2, kind: 'note', outcome: 'info', title: 'Routine note', body: 'Ignored by harvester.' },
          ],
        },
      })
    }
    json({ error: 'not found' }, 404)
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as any).port}`

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-circuits-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.TALENT_URL = base

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const ladderMod = await import('../server/ladder/index.ts')
const epiphanyMod = await import('../server/epiphany/index.ts')
const altarMod = await import('../server/altar/index.ts')
const { registerTalentCircuits } = await import('../server/talent/circuits.ts')

const owner = { kind: 'you' as const, id: 'ash', name: 'Ash', role: 'owner' as const }
const member = { kind: 'you' as const, id: 'guest', name: 'Guest', role: 'member' as const }
const ext = { kind: 'external' as const, id: 'webhook' }
let currentActor: any = owner

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', async (c, next) => { c.set('actor' as any, currentActor); await next() })
const core = makeCore(app)
ladderMod.register(core)
epiphanyMod.register(core, { autoRenderCheck: false })
altarMod.register(core)
const circuits = registerTalentCircuits(core)

const proj = core.services.ladder.create({ name: 'Circuit Lab', goals: ['Test circuits'] }, owner)
const req = async (method: string, path: string, body?: unknown, actor: any = owner) => {
  currentActor = actor
  const r = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, body: await r.json() as any }
}

after(() => { server.close(); rmSync(dataDir, { recursive: true, force: true }) })

describe('PFMB Versioned Dynamo Circuits', () => {
  it('saves, validates, and enforces OYAU owner-only gates on circuits', async () => {
    const sample = {
      name: 'Research Loop',
      description: 'Two-step research + human review circuit.',
      blocks: [
        { id: 'start', kind: 'prompt', label: 'Draft' },
        { id: 'review', kind: 'human', label: 'Approve Draft' },
      ],
      edges: [{ from: 'start', fromPort: 'out', to: 'review' }],
      vars: { goal: 'ship' },
      config: { maxRounds: 3 },
    }

    // Non-owner cannot save
    const deniedSave = await req('PUT', `/api/projects/${proj.id}/circuits/research`, sample, member)
    assert.equal(deniedSave.status, 403)

    // Invalid slug rejected
    const badSlug = await req('PUT', `/api/projects/${proj.id}/circuits/Bad_Slug!`, sample, owner)
    assert.equal(badSlug.status, 400)

    // Owner saves circuit YAML to .project/circuits/research.yaml
    const saved = await req('PUT', `/api/projects/${proj.id}/circuits/research`, sample, owner)
    assert.equal(saved.status, 200)
    assert.equal(saved.body.slug, 'research')
    const diskPath = join(proj.path, '.project', 'circuits', 'research.yaml')
    assert.ok(existsSync(diskPath), 'circuit YAML should live in .project/circuits/')
    assert.match(readFileSync(diskPath, 'utf8'), /Research Loop/)

    // Non-owner & external trust cannot run
    const deniedRun = await req('POST', `/api/projects/${proj.id}/circuits/research/run`, {}, member)
    assert.equal(deniedRun.status, 403)
    const extRun = await req('POST', `/api/projects/${proj.id}/circuits/research/run`, {}, ext)
    assert.equal(extRun.status, 403)

    // List returns saved circuit
    const listed = await req('GET', `/api/projects/${proj.id}/circuits`, undefined, owner)
    assert.equal(listed.status, 200)
    assert.equal(listed.body.circuits.length, 1)
    assert.equal(listed.body.circuits[0].slug, 'research')
  })

  it('runs a circuit, updates Epiphany Living Data, bridges HUMAN & MUTATE Petitions, and harvests Remembrance/LEDGER', async () => {
    const started = await req('POST', `/api/projects/${proj.id}/circuits/research/run`, { maxRounds: 2, capUsd: 0.5 }, owner)
    assert.equal(started.status, 202, JSON.stringify(started.body))
    assert.equal(started.body.talentSession, 'loop-1')
    assert.ok(started.body.artifactId, 'should create Epiphany Observatory artifact')

    // Graph sent to Talent includes workdir: proj.path
    assert.equal(fake.bodies['PUT /api/loop/loop-1/graph'].config.workdir, proj.path)
    assert.equal(fake.bodies['PUT /api/loop/loop-1/graph'].config.maxRounds, 2)

    // Wait briefly for the HUMAN brick Petition to open
    let humanPet: any
    for (let i = 0; i < 40; i++) {
      humanPet = core.services.altar.list({ state: 'open', project: proj.id }).find((p: any) => p.question.includes('Approve Draft'))
      if (humanPet) break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.ok(humanPet, 'HUMAN brick should open an Altar Petition')
    assert.equal(humanPet.undoable, false)

    // Approve the HUMAN Petition -> posts straight to /api/loop/loop-1/human
    await core.services.altar.answer(humanPet.id, 0, owner)
    await circuits.waitForRun(started.body.id)
    assert.equal(fake.humanBody?.decision, 'approve')

    // MUTATE Petition should be open -> approve to write evolved graph back to disk
    let mutatePet: any
    for (let i = 0; i < 40; i++) {
      mutatePet = core.services.altar.list({ state: 'open', project: proj.id }).find((p: any) => p.question.includes('evolved circuit'))
      if (mutatePet) break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.ok(mutatePet, 'graph_patched should open an owner-only Altar Petition')
    assert.equal(mutatePet.undoable, false)
    await core.services.altar.answer(mutatePet.id, 0, owner)
    await new Promise((r) => setTimeout(r, 40))

    const updatedYaml = readFileSync(join(proj.path, '.project', 'circuits', 'research.yaml'), 'utf8')
    assert.match(updatedYaml, /Draft v2/)

    // Epiphany Living Data updated
    const summary = core.services.epiphany.data.get(started.body.artifactId, 'summary') as any[]
    const ledger = core.services.epiphany.data.get(started.body.artifactId, 'ledger') as any[]
    assert.ok(summary.some((s) => s.label === 'Round' && String(s.value).includes('2')))
    assert.equal(ledger.length, 2)

    // Remembrance and LEDGER harvested
    const rem = core.services.ladder.remembrance.read(proj.id, 'circuits', owner) as string
    assert.match(rem, /Cache hit/)
    assert.match(rem, /Best prompt/)
    assert.doesNotMatch(rem, /Routine note/)
    const ledgerText = readFileSync(join(proj.path, '.project', 'LEDGER.md'), 'utf8')
    assert.match(ledgerText, /Circuit research/)

    // Non-owner cannot stop
    const deniedStop = await req('POST', `/api/talent/circuits/runs/${started.body.id}/stop`, {}, member)
    assert.equal(deniedStop.status, 403)
  })
})
