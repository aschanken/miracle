import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-seraph-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph, createChoir } = await import('../server/choir/index.ts')
const { stripThinking } = await import('../server/choir/providers.ts')
const { startFakeSeraph } = await import('./fake-seraph.ts')

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  return app
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Seraph', () => {
  it('enforces strict lane priority you > errands > vigil without preempting active call', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const order: string[] = []
    let releaseFirst!: () => void
    let firstStarted!: () => void
    const firstReady = new Promise<void>((r) => { firstStarted = r })
    const firstGate = new Promise<void>((r) => { releaseFirst = r })

    let callIdx = 0
    const slowProvider = {
      name: 'slow-fake',
      async complete(opts: any) {
        const idx = ++callIdx
        order.push(`start:${opts.label}`)
        if (idx === 1) {
          firstStarted()
          await firstGate
        } else {
          await new Promise((r) => setTimeout(r, 15))
        }
        order.push(`end:${opts.label}`)
        return { text: `ok:${opts.label}`, usage: { in: 10, out: 5 }, model: 'slow-fake' }
      },
    }

    const seraph = createChoir(core, { provider: slowProvider, slots: 1, disablePolling: true })

    // Launch a vigil call first so it occupies the single slot.
    const pVigil1 = seraph.complete({ lane: 'vigil', label: 'vigil-running', messages: [{ role: 'user', content: '1' }] })
    await firstReady

    // While vigil-running is active, queue vigil, errands, you, errands2, you2.
    const pVigil2 = seraph.complete({ lane: 'vigil', label: 'vigil-queued', messages: [{ role: 'user', content: '2' }] })
    const pErr1 = seraph.complete({ lane: 'errands', label: 'errand-1', messages: [{ role: 'user', content: '3' }] })
    const pYou1 = seraph.complete({ lane: 'you', label: 'you-1', messages: [{ role: 'user', content: '4' }] })
    const pErr2 = seraph.complete({ lane: 'errands', label: 'errand-2', messages: [{ role: 'user', content: '5' }] })
    const pYou2 = seraph.complete({ lane: 'you', label: 'you-2', messages: [{ role: 'user', content: '6' }] })

    const st = seraph.state()
    assert.equal(st.current?.label, 'vigil-running')
    assert.deepEqual(st.queue, { you: 2, errands: 2, vigil: 1 })

    releaseFirst()
    await Promise.all([pVigil1, pVigil2, pErr1, pYou1, pErr2, pYou2])

    assert.deepEqual(order, [
      'start:vigil-running', 'end:vigil-running',
      'start:you-1', 'end:you-1',
      'start:you-2', 'end:you-2',
      'start:errand-1', 'end:errand-1',
      'start:errand-2', 'end:errand-2',
      'start:vigil-queued', 'end:vigil-queued',
    ])
    seraph.dispose()
  })

  it('mock provider builds deterministic schema objects, ignores tools, and strips thinking', async () => {
    const app = makeApp()
    const core = makeCore(app)
    registerSeraph(core, { disablePolling: true })

    // Schema completion
    const rSchema = await core.choir.complete({
      lane: 'you',
      label: 'schema-test',
      messages: [{ role: 'user', content: 'Summarize authentication flow' }],
      schema: {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['pass', 'fail'] },
          answerable: { type: 'boolean' },
          answer: { type: 'string' },
          count: { type: 'integer', minimum: 1 },
        },
        required: ['verdict', 'answerable', 'answer', 'count'],
      },
    })
    assert.equal(rSchema.model, 'mock')
    assert.equal(rSchema.json.verdict, 'pass')
    assert.equal(rSchema.json.answerable, true)
    assert.match(rSchema.json.answer, /Summarize authentication flow/)
    assert.equal(rSchema.json.count, 1)

    // Tools passed -> never calls one
    const rTools = await core.choir.complete({
      lane: 'errands',
      label: 'tools-test',
      messages: [{ role: 'user', content: 'Do work' }],
      tools: [{ name: 'errand.list', description: 'List', parameters: { type: 'object', properties: {} } }],
    })
    assert.equal(rTools.toolCalls, undefined)
    assert.ok(rTools.text.length > 10)

    // Thinking stripping helper
    assert.equal(stripThinking('<think>internal\nreasoning</think>\nFinal answer'), 'Final answer')
    assert.equal(stripThinking('Clean answer <think>unclosed'), 'Clean answer')

    // Routes + auth + watchtowers
    const stateRes = await app.request('/api/choir')
    assert.equal(stateRes.status, 200)
    const st: any = await stateRes.json()
    assert.equal(st.provider, 'mock')
    assert.ok(st.today.calls >= 2)
    assert.ok(st.today.tokensIn > 0)

    const youRes = await app.request('/api/choir/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello hub' }] }),
    })
    assert.equal(youRes.status, 200)
    const youBody: any = await youRes.json()
    assert.match(youBody.text, /Hello hub/)

    // Bad input -> 400
    const badRes = await app.request('/api/choir/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(badRes.status, 400)

    // Agent token cannot call /api/choir/complete -> 403
    const token = core.sigil.issue('agent-seraph', 'Agent')
    const agentRes = await app.request('/api/choir/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }] }),
    })
    assert.equal(agentRes.status, 403)

    const tiles = await core.watch.all()
    assert.ok(tiles.some((t) => t.group === 'models' && t.id === 'seraph:provider:mock'))
  })

  it('asks Seraph with the lane model, names itself, keeps the Vigil local, and records cloud spend at roster prices', async () => {
    const fake = await startFakeSeraph({
      roster: [
        { id: 'local', lane: 'local', upstream: '', label: 'Local engine', window: null, enabled: true, ready: true },
        { id: 'deepseek/deepseek-chat', lane: 'deepseek', upstream: 'deepseek-chat', label: 'DeepSeek', window: 64000, enabled: true, ready: true, price: { input: 1, output: 2 } },
      ],
    })
    const prevEnv = process.env.SERAPH_PROVIDER
    delete process.env.SERAPH_PROVIDER
    try {
      const core = makeCore(makeApp())
      const seraph = createChoir(core, { url: fake.url, disablePolling: true })
      await seraph.probe()
      const st = seraph.state()
      assert.equal(st.provider, 'seraph')
      assert.equal(st.reachable, true)
      assert.equal(st.localStatus?.profile, 'test-profile')
      assert.equal(st.seraph?.version, '0.1.0-test')
      assert.ok(st.models.some((m) => m.id === 'deepseek/deepseek-chat' && m.loaded))

      // Default: the local engine, thinking off when asked, schema constrained.
      const r1 = await seraph.complete({ lane: 'you', label: 'quick', messages: [{ role: 'user', content: 'hi' }], think: false, schema: { type: 'object', properties: { a: { type: 'string' } } } })
      assert.equal(r1.model, 'qwen-test')
      const c1 = fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!
      assert.equal(c1.body.model, 'local')
      assert.equal(c1.headers['x-seraph-client'], 'miracle')
      assert.deepEqual(c1.body.chat_template_kwargs, { enable_thinking: false, reasoning_effort: 'off' })
      assert.equal(c1.body.response_format.json_schema.strict, true)

      // A cloud model chosen for heavy errands: spend is recorded from Seraph's price.
      core.settings.set('choir.model.errands.large', 'deepseek/deepseek-chat', { kind: 'you', id: 'ash', role: 'owner' })
      const r2 = await seraph.complete({ lane: 'errands', role: 'large', label: 'heavy', messages: [{ role: 'user', content: 'think hard' }], project: 'p1' })
      assert.equal(r2.model, 'deepseek/deepseek-chat')
      const c2 = fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!
      assert.equal(c2.body.model, 'deepseek/deepseek-chat')
      assert.equal(c2.body.cache_prompt, undefined)
      const spend: any = core.db.prepare("SELECT * FROM seraph_spend WHERE label = 'heavy'").all()
      assert.equal(spend.length, 1)
      assert.equal(spend[0].provider, 'deepseek')
      assert.equal(spend[0].project, 'p1')
      assert.ok(Math.abs(spend[0].cost_usd - (10 * 1 + 5 * 2) / 1e6) < 1e-9)

      // The Vigil never leaves the machine.
      await seraph.complete({ lane: 'vigil', label: 'night', messages: [{ role: 'user', content: 'x' }] })
      const c3 = fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!
      assert.equal(c3.body.model, 'local')
      assert.equal(c3.headers['x-seraph-local-only'], '1')
      await assert.rejects(seraph.complete({ lane: 'vigil', label: 'night', route: 'cloud', messages: [{ role: 'user', content: 'x' }] }), /only on this machine/)

      // Old provider words still work: anthropic + bare model becomes a claude/ id.
      await seraph.complete({ lane: 'you', label: 'legacy', provider: 'deepseek', model: 'deepseek-chat', messages: [{ role: 'user', content: 'x' }] })
      assert.equal(fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!.body.model, 'deepseek/deepseek-chat')
      seraph.dispose()
    } finally {
      if (prevEnv !== undefined) process.env.SERAPH_PROVIDER = prevEnv
      await fake.close()
    }
  })

  it('falls back when Talent holds the engine, explains refusals, and says so when Seraph is down', async () => {
    const fake = await startFakeSeraph({
      roster: [
        { id: 'local', lane: 'local', enabled: true, ready: true },
        { id: 'openrouter/vendor/model', lane: 'openrouter', enabled: true, ready: true },
      ],
    })
    fake.state.chat = (body) => body.model === 'local'
      ? { status: 409, body: { error: { message: 'talent holds the engine', type: 'seraph', code: 'talent_holds' } } }
      : { model: body.model, choices: [{ message: { content: 'cloud answer' } }], usage: { prompt_tokens: 3, completion_tokens: 2, cost: 0.0001 } }
    const prevEnv = process.env.SERAPH_PROVIDER
    delete process.env.SERAPH_PROVIDER
    try {
      const core = makeCore(makeApp())
      const seraph = createChoir(core, { url: fake.url, disablePolling: true })
      await seraph.probe()
      // No fallback set: the person hears why.
      await assert.rejects(seraph.complete({ lane: 'you', label: 'a', messages: [{ role: 'user', content: 'x' }] }), /held by Talent/)
      assert.equal(seraph.state().localStatus?.blocked, 'lent')

      core.settings.set('choir.fallback.you', 'openrouter/vendor/model', { kind: 'you', id: 'ash', role: 'owner' })
      const r = await seraph.complete({ lane: 'you', label: 'b', messages: [{ role: 'user', content: 'x' }] })
      assert.equal(r.text, 'cloud answer')
      const row: any = core.db.prepare("SELECT * FROM seraph_spend WHERE label = 'b'").get()
      assert.equal(row.cost_usd, 0.0001)
      // The Vigil never takes a cloud fallback.
      await assert.rejects(seraph.complete({ lane: 'vigil', label: 'c', messages: [{ role: 'user', content: 'x' }] }), /held by Talent/)

      fake.state.chat = () => ({ status: 404, body: { error: { message: 'no such model', type: 'seraph', code: 'model_not_found' } } })
      await assert.rejects(seraph.complete({ lane: 'you', label: 'd', model: 'deepseek/nope', messages: [{ role: 'user', content: 'x' }] }), /no model "deepseek\/nope"/)

      fake.state.up = false
      await seraph.probe()
      assert.equal(seraph.state().reachable, false)
      await assert.rejects(seraph.complete({ lane: 'you', label: 'e', messages: [{ role: 'user', content: 'x' }] }), /Seraph is not answering/)
      seraph.dispose()
    } finally {
      if (prevEnv !== undefined) process.env.SERAPH_PROVIDER = prevEnv
      await fake.close()
    }
  })

  it('keeps the token write-only, relays model setup to Seraph only with admin, and sends the bearer', async () => {
    const fake = await startFakeSeraph()
    const prevEnv = process.env.SERAPH_PROVIDER
    delete process.env.SERAPH_PROVIDER
    try {
      const app = makeApp()
      const core = makeCore(app)
      registerSeraph(core, { url: fake.url, disablePolling: true })
      const put = await app.request('/api/choir/seraph/token', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'seraph_abc_def' }) })
      assert.equal(put.status, 200)
      const bad = await app.request('/api/choir/seraph/token', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'sk-nope' }) })
      assert.equal(bad.status, 400)
      const st: any = await (await app.request('/api/choir')).json()
      assert.equal(st.seraph.token, true)
      assert.equal(JSON.stringify(st).includes('seraph_abc_def'), false)

      await core.choir.complete({ lane: 'you', label: 'x', messages: [{ role: 'user', content: 'x' }] })
      assert.equal(fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!.headers.authorization, 'Bearer seraph_abc_def')

      const p1: any = await (await app.request('/api/choir/seraph/providers')).json()
      assert.equal(p1.admin, false)
      assert.equal(p1.reason, 'not-admin')
      const k1 = await app.request('/api/choir/seraph/keys/deepseek', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'sk-1' }) })
      assert.equal(k1.status, 403)

      fake.state.admin = true
      const p2: any = await (await app.request('/api/choir/seraph/providers')).json()
      assert.equal(p2.admin, true)
      assert.equal(p2.providers.length, 2)
      const k2 = await app.request('/api/choir/seraph/keys/deepseek', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'sk-1' }) })
      assert.equal(k2.status, 200)
      const m = await app.request('/api/choir/seraph/models/openrouter%2Fvendor%2Fmodel', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, label: 'Vendor', secret: 'dropped' }) })
      assert.equal(m.status, 200)
      const mc = fake.calls.find((c) => c.method === 'PUT' && c.path.startsWith('/api/models/'))!
      assert.equal(decodeURIComponent(mc.path), '/api/models/openrouter/vendor/model')
      assert.equal(mc.headers['x-seraph'], '1')
      assert.deepEqual(mc.body, { label: 'Vendor', enabled: true })
      ;(core.choir as any).dispose()
    } finally {
      if (prevEnv !== undefined) process.env.SERAPH_PROVIDER = prevEnv
      await fake.close()
    }
  })

  it('follows a circuit to the hop that would serve it, and lets the Vigil leave the machine only when told', async () => {
    const hop = (id: string, target: string, lane: string | null, kind = 'source', label = target) => ({ id, target, kind, state: 'ready', label, provider: lane, lane })
    const fake = await startFakeSeraph({
      roster: [{ id: 'local', lane: 'local', enabled: true, ready: true }, { id: 'opencode/deepseek-v4.1-flash', lane: 'opencode', enabled: true, ready: true, price: { input: 1, output: 2 } }],
      routes: [
        { id: 'seraph/talent', alias: 'talent', label: 'Talent', enabled: true, state: 'degraded', activeHop: 'h2', hops: [{ ...hop('h1', 'local', 'local'), state: 'engine' }, hop('h2', 'seraph/deepseek-flash', null, 'circuit', 'DeepSeek Flash')] },
        { id: 'seraph/deepseek-flash', alias: 'deepseek-flash', label: 'DeepSeek Flash', enabled: true, state: 'ready', activeHop: 'd1', hops: [hop('d1', 'opencode/deepseek-v4.1-flash', 'opencode', 'source', 'OpenCode DeepSeek Flash')] },
        { id: 'seraph/miracle', alias: 'miracle', label: 'Miracle', enabled: true, state: 'dark', activeHop: null, hops: [hop('m1', 'local', 'local')] },
      ],
    })
    fake.state.stamp = (body): Record<string, string> => body.model === 'seraph/talent' ? { 'x-seraph-where': 'cloud', 'x-seraph-served-by': 'opencode/deepseek-v4.1-flash', 'x-seraph-route': 'seraph/talent' } : { 'x-seraph-where': 'local', 'x-seraph-served-by': 'local' }
    const prevEnv = process.env.SERAPH_PROVIDER
    delete process.env.SERAPH_PROVIDER
    try {
      const core = makeCore(makeApp())
      core.settings.define({ key: 'vigil.onlyWhenLocal', group: 'vigil', label: 'Only on this machine', description: '', type: 'boolean', default: true })
      const seraph = createChoir(core, { url: fake.url, disablePolling: true })
      await seraph.probe()
      assert.deepEqual(seraph.place('seraph/talent'), { where: 'cloud', servedBy: 'opencode/deepseek-v4.1-flash', label: 'OpenCode DeepSeek Flash' })
      assert.equal(seraph.place('seraph/miracle').where, 'dark')
      assert.equal(seraph.place('local').where, 'local')
      assert.equal(seraph.place('deepseek/deepseek-chat').where, 'cloud')
      assert.equal(seraph.place('seraph/nope').where, 'dark')
      assert.deepEqual(seraph.state().circuits?.map((c) => [c.id, c.where]), [['seraph/talent', 'cloud'], ['seraph/deepseek-flash', 'cloud'], ['seraph/miracle', 'dark']])
      // A circuit chosen for a lane is not flagged as a model Seraph does not list.
      core.settings.set('choir.model.you.small', 'seraph/miracle', { kind: 'you', id: 'ash', role: 'owner' })
      assert.ok(!seraph.state().models.some((m) => m.id === 'seraph/miracle'), 'circuits stay out of the roster list')
      core.settings.set('choir.model.you.small', 'local', { kind: 'you', id: 'ash', role: 'owner' })

      const owner = { kind: 'you', id: 'ash', role: 'owner' } as const
      core.settings.set('choir.model.vigil', 'seraph/talent', owner)
      // On (the default): the call carries the local-only header, so Seraph may not send it to the cloud.
      await seraph.complete({ lane: 'vigil', label: 'night', messages: [{ role: 'user', content: 'x' }] })
      let c = fake.calls.filter((x) => x.path === '/v1/chat/completions').at(-1)!
      assert.equal(c.body.model, 'seraph/talent')
      assert.equal(c.headers['x-seraph-local-only'], '1')

      // Off: no header, and a cloud answer is priced and recorded like any cloud call.
      core.settings.set('vigil.onlyWhenLocal', false, owner)
      await seraph.complete({ lane: 'vigil', label: 'night-cloud', messages: [{ role: 'user', content: 'x' }] })
      c = fake.calls.filter((x) => x.path === '/v1/chat/completions').at(-1)!
      assert.equal(c.headers['x-seraph-local-only'], undefined)
      const spend: any = core.db.prepare("SELECT * FROM seraph_spend WHERE label = 'night-cloud'").get()
      assert.ok(spend, 'cloud spend recorded')
      assert.equal(spend.provider, 'opencode')
      assert.ok(Math.abs(spend.cost_usd - (10 * 1 + 5 * 2) / 1e6) < 1e-9)

      // Without Seraph's board (an older Seraph, or no engine-read scope), a circuit's place is unknown.
      fake.state.routes = undefined
      await seraph.probe()
      assert.equal(seraph.place('seraph/talent').where, 'unknown')
      assert.equal(seraph.state().circuits, undefined)
      seraph.dispose()
    } finally {
      if (prevEnv !== undefined) process.env.SERAPH_PROVIDER = prevEnv
      await fake.close()
    }
  })

  it('carries an old cloud route across as a Seraph model id', () => {
    const core = makeCore(makeApp())
    core.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('choir.route.you.large.provider', JSON.stringify('anthropic'), new Date().toISOString())
    core.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('choir.route.you.large.model', JSON.stringify('claude-sonnet-4-5'), new Date().toISOString())
    const seraph = createChoir(core, { provider: { name: 'x', complete: async () => ({ text: '', usage: { in: 0, out: 0 }, model: 'x' }) }, disablePolling: true })
    assert.equal(core.settings.get('choir.model.you.large'), 'claude/claude-sonnet-4-5')
    assert.equal(core.settings.get('choir.model.you.small'), 'local')
    seraph.dispose()
  })
})
