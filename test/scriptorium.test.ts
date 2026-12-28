import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-scriptorium-test-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const projectDir = join(rootTmp, 'proj-alpha')
const componentDir = join(rootTmp, 'comp-router')

mkdirSync(join(dataDir, 'notes', 'ref'), { recursive: true })
mkdirSync(join(dataDir, 'notes', 'inbox'), { recursive: true })
mkdirSync(join(projectDir, '.project'), { recursive: true })
mkdirSync(join(projectDir, 'docs'), { recursive: true })
mkdirSync(componentDir, { recursive: true })
mkdirSync(join(fakeHome, '.claude', 'projects', 'demo-proj'), { recursive: true })
mkdirSync(join(fakeHome, '.pi', 'agent', 'sessions'), { recursive: true })

// Seed source (1): project docs
writeFileSync(join(projectDir, '.project', 'brief.md'), `# Alpha Brief\n\n## Goals\nBuild a fast telemetry pipeline.\n`)
writeFileSync(join(projectDir, 'docs', 'auth.md'), `# Authentication\n\n\`\`\`bash\n# Not a heading inside code fence\necho hi\n\`\`\`\n\n## Token Rotation\nTokens rotate every 30 days using Sigil hashes.\n`)

// Seed source (2): reference note + non-reference inbox note
writeFileSync(
  join(dataDir, 'notes', 'ref', 'postgres-tuning.md'),
  `---\ntitle: Postgres Tuning\ncategory: reference\n---\n## Shared Buffers\nSet shared_buffers to 25 percent of RAM.\n`,
)
writeFileSync(
  join(dataDir, 'notes', 'inbox', 'private-todo.md'),
  `---\ntitle: Private Todo\ncategory: inbox\n---\nSecret grocery list xylophone.\n`,
)

// Seed source (3): library.yaml with stale and fresh versioned docs
writeFileSync(
  join(componentDir, 'old-guide.md'),
  `---\ntitle: Router Guide\nversion: "1.0"\n---\n## Routing\nLegacy routing table for edge router.\n`,
)
writeFileSync(
  join(componentDir, 'current-guide.md'),
  `---\ntitle: Router Reference\nversion: "2.0"\n---\n## BGP\nModern BGP peering configuration.\n`,
)
writeFileSync(
  join(dataDir, 'library.yaml'),
  `- source: component\n  scope: edge-router\n  path: ${componentDir}\n  version: "2.0"\n`,
)

// Seed source (4): Claude + Pi transcripts (with non-text noise + >200KB test)
const claudeLines = [
  JSON.stringify({ type: 'session-owner', accountUuid: 'u1' }),
  JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'text', text: 'BLOBNOISE_SHOULD_NOT_INDEX' }] } }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'How do we configure Caddy reverse proxy?' } }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'THINKING_SHOULD_NOT_INDEX' },
        { type: 'tool_use', name: 'bash', input: { cmd: 'TOOL_SHOULD_NOT_INDEX' } },
        { type: 'text', text: 'Use reverse_proxy 127.0.0.1:7440 in Caddyfile.' },
      ],
    },
  }),
]
writeFileSync(join(fakeHome, '.claude', 'projects', 'demo-proj', 'session-1.jsonl'), claudeLines.join('\n') + '\n')

// Large Pi transcript > 220 KB to verify 200 KB cap
const piLines = [
  JSON.stringify({ type: 'session', id: 's1' }),
  JSON.stringify({ type: 'message', message: { role: 'system', content: 'SYSTEM_PROMPT_EXCLUDED' } }),
  JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Pi session start marker alpha_pi_token' }] } }),
]
for (let i = 0; i < 60; i++) {
  piLines.push(JSON.stringify({
    type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text: `Chunk ${i}: ` + 'x'.repeat(4096) }] },
  }))
}
piLines.push(JSON.stringify({
  type: 'message',
  message: { role: 'user', content: [{ type: 'text', text: 'TAIL_BEYOND_200KB_CAP_MARKER' }] },
}))
writeFileSync(join(fakeHome, '.pi', 'agent', 'sessions', 'pi-big.jsonl'), piLines.join('\n') + '\n')

const origHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.HOME = fakeHome

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/scriptorium/index.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)

const core = makeCore(app)
core.services.ladder = {
  list: () => [{ id: 'alpha', name: 'Alpha', path: projectDir }],
}
register(core)

after(() => {
  process.env.HOME = origHome
  rmSync(rootTmp, { recursive: true, force: true })
})

describe('Scriptorium + Lector', () => {
  it('indexes all 4 sources on boot, skips non-reference notes, flags stale docs, and caps transcripts at 200 KB', async () => {
    const res = await app.request('/api/library/docs')
    assert.equal(res.status, 200)
    const docs = await res.json() as any[]

    // 2 project + 1 reference note + 2 component + 2 transcripts = 7 docs
    assert.equal(docs.length, 7)

    const sources = new Set(docs.map((d) => d.source))
    assert.deepEqual(sources, new Set(['project', 'note', 'component', 'transcript']))

    // Inbox note must NOT be indexed
    const inboxHits = await (await app.request('/api/library/search?q=xylophone')).json() as any[]
    assert.equal(inboxHits.length, 0)

    // Stale check: old-guide (1.0 vs 2.0) is stale; current-guide (2.0 vs 2.0) is not
    const oldGuide = docs.find((d) => d.title === 'Router Guide')
    const curGuide = docs.find((d) => d.title === 'Router Reference')
    assert.equal(oldGuide?.stale, true)
    assert.equal(curGuide?.stale, undefined)

    // Transcript filtering: user/assistant text indexed, api-request-blob/thinking/tool/system excluded
    const caddyHits = await (await app.request('/api/library/search?q=Caddyfile')).json() as any[]
    assert.equal(caddyHits.length, 1)
    assert.equal(caddyHits[0].doc.source, 'transcript')

    for (const noise of ['BLOBNOISE_SHOULD_NOT_INDEX', 'THINKING_SHOULD_NOT_INDEX', 'TOOL_SHOULD_NOT_INDEX', 'SYSTEM_PROMPT_EXCLUDED']) {
      const h = await (await app.request(`/api/library/search?q=${noise}`)).json() as any[]
      assert.equal(h.length, 0, `noise should not be indexed: ${noise}`)
    }

    // 200 KB cap on Pi transcript
    const piDoc = docs.find((d) => d.source === 'transcript' && d.path.includes('pi-big.jsonl'))
    assert.ok(piDoc)
    const piDetail = await (await app.request(`/api/library/docs/${piDoc.id}`)).json() as any
    assert.ok(Buffer.byteLength(piDetail.body, 'utf8') <= 200 * 1024)
    const tailHits = await (await app.request('/api/library/search?q=TAIL_BEYOND_200KB_CAP_MARKER')).json() as any[]
    assert.equal(tailHits.length, 0)
  })

  it('serves GET /api/library/docs/:id with heading outline ignoring fenced code blocks', async () => {
    const docs = await (await app.request('/api/library/docs?source=project')).json() as any[]
    const authDoc = docs.find((d) => d.title === 'Authentication')
    assert.ok(authDoc)

    const res = await app.request(`/api/library/docs/${authDoc.id}`)
    assert.equal(res.status, 200)
    const detail = await res.json() as any
    assert.equal(detail.id, authDoc.id)
    assert.ok(detail.body.includes('Tokens rotate every 30 days'))
    assert.deepEqual(detail.outline, [
      { level: 1, text: 'Authentication' },
      { level: 2, text: 'Token Rotation' },
    ])

    const missing = await app.request('/api/library/docs/does-not-exist')
    assert.equal(missing.status, 404)
  })

  it('supports BM25 FTS5 search with <mark> snippets, scope filter, and safe punctuation escaping', async () => {
    const res = await app.request('/api/library/search?q=Sigil+hashes&scope=alpha')
    assert.equal(res.status, 200)
    const hits = await res.json() as any[]
    assert.equal(hits.length, 1)
    assert.equal(hits[0].doc.scope, 'alpha')
    assert.equal(hits[0].section, 'Authentication > Token Rotation')
    assert.ok(hits[0].snippet.includes('<mark>'))
    assert.equal(typeof hits[0].score, 'number')

    // Scope filter also accepts source name
    const noteHits = await (await app.request('/api/library/search?q=shared_buffers&scope=note')).json() as any[]
    assert.equal(noteHits.length, 1)
    assert.equal(noteHits[0].doc.source, 'note')

    // Punctuation & FTS operator characters must never break query syntax
    for (const nasty of ['foo:bar (baz) "unclosed?', 'NOT OR AND NEAR *', '??? --- !!!', 'C++ 100% [test]']) {
      const r = await app.request(`/api/library/search?q=${encodeURIComponent(nasty)}`)
      assert.equal(r.status, 200, `failed on query: ${nasty}`)
      assert.ok(Array.isArray(await r.json()))
    }
  })

  it('reindexes incrementally on POST /api/library/reindex and on Scroll events', async () => {
    const newRef = join(dataDir, 'notes', 'ref', 'redis-guide.md')
    writeFileSync(newRef, `---\ntitle: Redis Guide\ncategory: reference\n---\n## Persistence\nEnable appendonly yes.\n`)

    // Trigger via Scroll event note.saved
    core.scroll.append({ type: 'note.saved', summary: 'Saved redis guide' })
    const hits1 = await (await app.request('/api/library/search?q=appendonly')).json() as any[]
    assert.equal(hits1.length, 1)
    assert.equal(hits1[0].doc.title, 'Redis Guide')

    // Remove file and trigger POST /api/library/reindex
    unlinkSync(newRef)
    const reindexRes = await app.request('/api/library/reindex', { method: 'POST' })
    assert.equal(reindexRes.status, 200)
    const body = await reindexRes.json() as any
    assert.equal(body.docs, 7)
    const hits2 = await (await app.request('/api/library/search?q=appendonly')).json() as any[]
    assert.equal(hits2.length, 0)
  })

  it('Lector ask falls back to extractive answer when Seraph is unavailable/mock, and runs tool loop when reachable', async () => {
    // 1. Default unregistered/mock seraph -> extractive fallback
    const fbRes = await app.request('/api/library/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How often do tokens rotate with Sigil?' }),
    })
    assert.equal(fbRes.status, 200)
    const fb = await fbRes.json() as any
    assert.ok(fb.answer.includes('Authentication'))
    assert.ok(fb.citations.length >= 1)
    assert.equal(fb.citations[0].section, 'Authentication > Token Rotation')

    // 2. Stub reachable Seraph that runs a 2-round tool loop (search -> read -> cited answer)
    const docs = await (await app.request('/api/library/docs?source=project')).json() as any[]
    const authId = docs.find((d) => d.title === 'Authentication').id
    let calls = 0
    core.choir = {
      state: () => ({
        provider: 'llama.cpp',
        reachable: true,
        models: [{ id: 'qwen-small', role: 'small', loaded: true }],
        queue: { you: 0, errands: 0, vigil: 0 },
        today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 },
      }),
      complete: async (opts) => {
        calls++
        if (calls === 1) {
          assert.equal(opts.lane, 'you')
          assert.equal(opts.role, 'small')
          return {
            text: '',
            toolCalls: [{ id: 'tc1', name: 'search', arguments: { query: 'Token Rotation' } }],
            usage: { in: 10, out: 10 },
            model: 'qwen-small',
          }
        }
        if (calls === 2) {
          return {
            text: '',
            toolCalls: [{ id: 'tc2', name: 'read', arguments: { doc: authId, section: 'Token Rotation' } }],
            usage: { in: 20, out: 10 },
            model: 'qwen-small',
          }
        }
        return {
          text: `Tokens rotate every 30 days using Sigil hashes [${authId} § Authentication > Token Rotation].`,
          usage: { in: 30, out: 20 },
          model: 'qwen-small',
        }
      },
    }

    const askRes = await app.request('/api/library/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How often do tokens rotate?' }),
    })
    assert.equal(askRes.status, 200)
    const ans = await askRes.json() as any
    assert.equal(calls, 3)
    assert.ok(ans.answer.includes('30 days'))
    assert.deepEqual(ans.citations, [{
      doc: authId,
      title: 'Authentication',
      section: 'Authentication > Token Rotation',
    }])

    // 3. When Seraph throws an error, fall back gracefully to extractive answer
    core.choir = {
      ...core.choir,
      complete: async () => { throw new Error('llama.cpp crashed') },
    }
    const errRes = await app.request('/api/library/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How often do tokens rotate with Sigil?' }),
    })
    assert.equal(errRes.status, 200)
    const errAns = await errRes.json() as any
    assert.ok(errAns.citations.length >= 1)

    // 4. Round cap: even if Seraph keeps returning toolCalls, stop at 4 rounds
    let runawayCalls = 0
    core.choir = {
      ...core.choir,
      complete: async (opts) => {
        runawayCalls++
        if (opts.tools) {
          return {
            text: '',
            toolCalls: [{ id: `tc_${runawayCalls}`, name: 'whereis', arguments: { component: 'edge-router' } }],
            usage: { in: 1, out: 1 },
            model: 'qwen-small',
          }
        }
        return { text: 'Final bounded answer.', usage: { in: 1, out: 1 }, model: 'qwen-small' }
      },
    }
    const capRes = await app.request('/api/library/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Where is edge-router?' }),
    })
    assert.equal(capRes.status, 200)
    assert.equal(runawayCalls, 4)
  })

  it('registers lector.search, lector.outline, lector.read, lector.whereis tools', async () => {
    const actor = { kind: 'agent' as const, id: 'worker-1' }
    const where = await core.tools.call('lector.whereis', { component: 'edge-router' }, { actor }) as any[]
    assert.ok(where.length >= 1)
    assert.equal(where[0].scope, 'edge-router')

    const outline = await core.tools.call('lector.outline', { doc: where[0].id }, { actor }) as any
    assert.ok(Array.isArray(outline.outline))

    const section = await core.tools.call('lector.read', { doc: where[0].id }, { actor }) as any
    assert.ok(typeof section.text === 'string' && section.text.length > 0)

    const hits = await core.tools.call('lector.search', { query: 'BGP' }, { actor }) as any[]
    assert.equal(hits.length, 1)
  })
})
