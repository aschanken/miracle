// Model sources: any OpenAI-compatible server beside (or instead of) Seraph.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-sources-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
delete process.env.SERAPH_PROVIDER
delete process.env.SERAPH_URL
delete process.env.OPENAI_BASE_URL
delete process.env.MIRACLE_MODEL_URL

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph, createChoir, workerModelOpts } = await import('../server/choir/index.ts')
const { saveSource, listStoredSources, deleteSource, guessWhere, splitRef, adoptLegacySeraph, setSourceKey } = await import('../server/choir/sources.ts')
const { startFakeSeraph } = await import('./fake-seraph.ts')

const SYSTEM = { kind: 'system' as const, id: 'test' }

interface FakeOpenAI { url: string; calls: { path: string; headers: IncomingMessage['headers']; body: any }[]; state: { up: boolean; status?: number; models: string[] }; close(): Promise<void> }

/** A plain OpenAI-compatible server: /v1/models and /v1/chat/completions, nothing of Seraph's. */
async function startFakeOpenAI(models = ['qwen3:14b', 'llama3.2:3b']): Promise<FakeOpenAI> {
  const calls: FakeOpenAI['calls'] = []
  const state: FakeOpenAI['state'] = { up: true, models }
  const srv: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]
      const body = raw ? JSON.parse(raw) : null
      calls.push({ path, headers: req.headers, body })
      if (!state.up) { req.socket.destroy(); return }
      const send = (status: number, obj: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)) }
      if (state.status) return send(state.status, { error: { message: 'refused', type: 'invalid_request_error' } })
      if (path === '/v1/models') return send(200, { object: 'list', data: state.models.map((id) => ({ id, object: 'model' })) })
      if (path === '/v1/chat/completions') return send(200, { model: body.model, choices: [{ message: { content: `hello from ${body.model}` } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
      send(404, { error: { message: 'not found' } })
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(srv.address() as any).port}`, calls, state, close: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()) }) }
}

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
  app.use('/api/*', requireActor)
  return app
}

function clearSources(core: any) {
  for (const s of listStoredSources(core)) deleteSource(core, s.id)
  for (const k of ['choir.model.you.small', 'choir.model.you.large', 'choir.model.errands.small', 'choir.model.errands.large', 'choir.fallback.you', 'choir.fallback.errands']) {
    core.db.prepare('DELETE FROM settings WHERE key = ?').run(k)
  }
}

after(() => rmSync(dataDir, { recursive: true, force: true }))

describe('model sources', () => {
  it('splits source:model names and guesses where an address is', () => {
    assert.deepEqual(splitRef('ollama:qwen3:14b', ['seraph', 'ollama']), { source: 'ollama', model: 'qwen3:14b' })
    assert.deepEqual(splitRef('qwen3:14b', ['ollama']), { source: 'ollama', model: 'qwen3:14b' })
    assert.deepEqual(splitRef('deepseek/deepseek-chat', ['seraph', 'ollama']), { source: 'seraph', model: 'deepseek/deepseek-chat' })
    assert.deepEqual(splitRef('local', []), { source: undefined, model: 'local' })
    assert.equal(guessWhere('http://127.0.0.1:11434'), 'local')
    assert.equal(guessWhere('http://192.168.1.20:1234/v1'), 'local')
    assert.equal(guessWhere('https://box.tail1234.ts.net'), 'local')
    assert.equal(guessWhere('http://gpubox:8080'), 'local')
    assert.equal(guessWhere('https://openrouter.ai/api/v1'), 'cloud')
  })

  it('answers through a plain OpenAI-compatible server with no Seraph at all', async () => {
    const fake = await startFakeOpenAI()
    try {
      const core = makeCore(makeApp())
      clearSources(core)
      saveSource(core, { id: 'ollama', kind: 'openai', label: 'Ollama', url: `${fake.url}/v1` })
      const seraph = createChoir(core, { disablePolling: true })
      await seraph.probe()
      const st = seraph.state()
      assert.equal(st.provider, 'ollama')
      assert.equal(st.reachable, true)
      assert.equal(st.sources?.[0].where, 'local')
      assert.ok(st.models.some((m) => m.id === 'qwen3:14b' && m.source === 'ollama'))

      // "local" on a plain server means its first model; no Seraph headers, llama.cpp's switches allowed locally.
      const r = await seraph.complete({ lane: 'you', label: 'quick', messages: [{ role: 'user', content: 'hi' }], think: false })
      assert.equal(r.text, 'hello from qwen3:14b')
      const call = fake.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!
      assert.equal(call.headers['x-seraph-client'], undefined)
      assert.equal(call.body.cache_prompt, true)
      // Local calls cost nothing.
      assert.equal(seraph.state().today.cloudUsd, 0)
      assert.equal(seraph.place('local').where, 'local')
      // Hermes and pi are pointed at the same server.
      core.services.choir = seraph
      assert.equal(workerModelOpts(core).llamaUrl, fake.url)
      assert.equal(workerModelOpts(core).llamaModel, 'qwen3:14b')
      seraph.dispose()
    } finally { await fake.close() }
  })

  it('treats a cloud address as cloud: key sent, no llama.cpp fields, spend counted, refused when a call must stay local', async () => {
    const cloud = await startFakeOpenAI(['vendor/model-a'])
    try {
      const core = makeCore(makeApp())
      clearSources(core)
      const local = await startFakeOpenAI(['small'])
      saveSource(core, { id: 'box', kind: 'openai', label: 'Box', url: local.url })
      saveSource(core, { id: 'router', kind: 'openai', label: 'Router', url: cloud.url, where: 'cloud', model: 'vendor/model-a', prices: { 'vendor/model-a': { input: 2, output: 4 } } })
      setSourceKey(core, { id: 'router', kind: 'openai' }, 'sk-test-123')
      core.settings.set('choir.model.you.large', 'router:vendor/model-a', SYSTEM)
      const seraph = createChoir(core, { disablePolling: true })
      await seraph.probe()
      assert.equal(seraph.place('router:vendor/model-a').where, 'cloud')

      const r = await seraph.complete({ lane: 'you', role: 'large', label: 'heavy', messages: [{ role: 'user', content: 'hi' }], think: false })
      assert.equal(r.text, 'hello from vendor/model-a')
      const call = cloud.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!
      assert.equal(call.headers.authorization, 'Bearer sk-test-123')
      assert.equal(call.body.cache_prompt, undefined)
      assert.equal(call.body.chat_template_kwargs, undefined)
      // 1000 in at $2/M + 500 out at $4/M = $0.004
      assert.equal(seraph.state().today.cloudUsd, 0.004)

      // A call that must stay local goes to the local source instead.
      const r2 = await seraph.complete({ lane: 'you', role: 'large', route: 'local', label: 'private', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r2.text, 'hello from small')
      // The key never shows in the state.
      assert.equal(JSON.stringify(seraph.state()).includes('sk-test-123'), false)
      seraph.dispose()
      await local.close()
    } finally { await cloud.close() }
  })

  it('falls back to another source when the first is down', async () => {
    const a = await startFakeOpenAI(['a-model'])
    const b = await startFakeOpenAI(['b-model'])
    try {
      const core = makeCore(makeApp())
      clearSources(core)
      saveSource(core, { id: 'a', kind: 'openai', label: 'A', url: a.url })
      saveSource(core, { id: 'b', kind: 'openai', label: 'B', url: b.url })
      core.settings.set('choir.fallback.errands', 'b:b-model', SYSTEM)
      const seraph = createChoir(core, { disablePolling: true })
      await seraph.probe()
      a.state.up = false
      const r = await seraph.complete({ lane: 'errands', label: 'job', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r.text, 'hello from b-model')
      seraph.dispose()
    } finally { await a.close(); await b.close() }
  })

  it('says plainly when no source is set up', async () => {
    const core = makeCore(makeApp())
    clearSources(core)
    const seraph = createChoir(core, { disablePolling: true })
    await assert.rejects(seraph.complete({ lane: 'you', label: 'x', messages: [{ role: 'user', content: 'hi' }] }), /No model source is set up yet/)
    const tiles = await seraph.watchtowers()
    assert.equal(tiles[0].id, 'models:none')
    seraph.dispose()
  })

  it('adopts an existing Seraph once, so a hub set up before sources keeps working', async () => {
    const core = makeCore(makeApp())
    clearSources(core)
    core.db.prepare("DELETE FROM _migrations WHERE name = 'models.adopt-seraph'").run()
    core.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('seraph.url', ?, ?)").run(JSON.stringify('http://127.0.0.1:6226'), core.now())
    adoptLegacySeraph(core, 'http://127.0.0.1:6226')
    assert.deepEqual(listStoredSources(core).map((s) => [s.id, s.kind]), [['seraph', 'seraph']])
    // Removing it later is respected: it does not come back.
    deleteSource(core, 'seraph')
    adoptLegacySeraph(core, 'http://127.0.0.1:6226')
    assert.equal(listStoredSources(core).length, 0)
    core.db.prepare("DELETE FROM settings WHERE key = 'seraph.url'").run()
  })

  it('keeps Seraph and a second source side by side; plain names stay Seraph\'s', async () => {
    const fake = await startFakeSeraph()
    const oa = await startFakeOpenAI(['phi4'])
    try {
      const core = makeCore(makeApp())
      clearSources(core)
      saveSource(core, { id: 'seraph', kind: 'seraph', label: 'Seraph', url: fake.url, order: 0 })
      saveSource(core, { id: 'lm', kind: 'openai', label: 'LM Studio', url: oa.url, order: 1 })
      const seraph = createChoir(core, { disablePolling: true })
      await seraph.probe()
      const r1 = await seraph.complete({ lane: 'you', label: 'a', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r1.text, 'ok from local')
      const r2 = await seraph.complete({ lane: 'you', label: 'b', model: 'lm:phi4', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r2.text, 'hello from phi4')
      assert.ok(seraph.state().models.some((m) => m.id === 'lm:phi4'))
      assert.ok(seraph.client, 'the Seraph door is there for the verifier')
      seraph.dispose()
    } finally { await fake.close(); await oa.close() }
  })

  it('lets an owner add, test and remove a source over the API', async () => {
    const fake = await startFakeOpenAI(['m1'])
    try {
      const app = makeApp()
      const core = makeCore(app)
      clearSources(core)
      registerSeraph(core, { disablePolling: true })
      const put = await app.request('/api/choir/sources/home', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Home box', url: fake.url, key: 'sk-home' }) })
      assert.equal(put.status, 200)
      const added = await put.json() as any
      assert.equal(added.source.key, true)
      assert.equal(added.source.reachable, true)
      const test = await (await app.request('/api/choir/sources/home/test', { method: 'POST' })).json() as any
      assert.equal(test.ok, true)
      assert.equal(test.reply, 'hello from m1')
      assert.equal(fake.calls.at(-1)!.headers.authorization, 'Bearer sk-home')
      const bad = await app.request('/api/choir/sources/home', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'ftp://nope' }) })
      assert.equal(bad.status, 400)
      // A choice of the first source's model keeps its meaning when another source is put in front.
      core.settings.set('choir.model.you.large', 'm1', SYSTEM)
      const front = await app.request('/api/choir/sources/other', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Other', url: 'http://127.0.0.1:9', order: -5 }) })
      assert.equal(front.status, 200)
      assert.equal(core.settings.get('choir.model.you.large'), 'home:m1')
      await app.request('/api/choir/sources/other', { method: 'DELETE' })
      assert.equal(core.settings.get('choir.model.you.large'), 'm1')
      const del = await app.request('/api/choir/sources/home', { method: 'DELETE' })
      assert.equal(del.status, 200)
      assert.equal(listStoredSources(core).length, 0)
      ;(core.services.choir as any).dispose()
    } finally { await fake.close() }
  })
})
