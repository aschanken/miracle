import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-notes-app-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')
const epiphany = await import('../server/epiphany/index.ts')
const gatherMod = await import('../server/gather/index.ts')
const { renderPage, prose } = await import('../server/gather/page.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
orison.register(core)
epiphany.register(core)

// A model that answers the way the real one is asked to, and a web that is three fixed pages.
const asked: string[] = []
core.choir = {
  state: () => ({ provider: 'fake', reachable: true, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
  complete: async (o: any) => {
    const user = o.messages.at(-1).content as string
    asked.push(user)
    if (o.schema?.properties?.questions) return { text: '', json: { title: 'Prayer ropes', questions: ['Where do prayer ropes come from?', 'How is one tied?'], queries: ['prayer rope'] }, usage: { in: 1, out: 1 }, model: 'fake' }
    if (o.schema?.properties?.lede) return { text: '', json: { lede: 'A prayer rope is counted, not read [1].', surprises: ['Each knot holds seven crosses [1].'], threads: ['Who ties them today?'] }, usage: { in: 1, out: 1 }, model: 'fake' }
    // The first try at each section comes back empty, as a reasoning model does when its budget runs out.
    if (!o.schema && o.maxTokens < 3000) return { text: '', usage: { in: 1, out: 1 }, model: 'fake' }
    assert.equal(o.think, false)
    return { text: 'They began with **Pachomius** [1].\n\n- wool\n- <script>alert(1)</script> [9]', usage: { in: 1, out: 1 }, model: 'fake' }
  },
} as any
const fetched: string[] = []
const talent = { up: false, calls: [] as string[], asked: '' }
const fakeFetch = (async (input: any, init?: any) => {
  const url = String(input)
  fetched.push(url)
  // A stand-in Talent, up only while a test says so.
  if (url.includes(':7420/')) {
    if (!talent.up) return new Response('no', { status: 404 })
    talent.calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.endsWith('/api/health')) return Response.json({ ok: true })
    if (url.endsWith('/run')) { talent.asked = JSON.parse(String(init?.body)).text; return new Response(['{"type":"tool_start","name":"web_research"}', '{"type":"sources","sources":[{},{}]}', '{"type":"done","stopReason":"stop"}'].map((d) => `data: ${d}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }) }
    if (init?.method === 'POST' && url.endsWith('/api/conversations')) return Response.json({ id: 'c1' })
    if (init?.method === 'PATCH') return Response.json({})
    return Response.json({ id: 'c1', sources: [{ id: 'S1', url: 'https://unused.example/', title: 'Never cited' }, { id: 'S2', url: 'https://www.oca.org/ropes', title: 'On the prayer rope' }, { id: 'S3', url: 'https://example.org/knots', title: 'Knots' }],
      messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret thoughts' }, { type: 'text', text: 'The rope is counted, not read [S2].\n\n## Where does it come from?\nFrom Pachomius [S2][S3].\n\n## How is it tied?\nSeven crossings [S3, S9].\n\n## What you might not expect\n- It is wool [S2].\n\n## Threads worth pulling next\n- Who ties them now?' }] }] })
  }
 return new Response(JSON.stringify({ query: { pages: { 1: { index: 1, title: 'Prayer rope', fullurl: 'https://en.wikipedia.org/wiki/Prayer_rope', extract: 'A prayer rope is a loop made up of complex woven knots, usually of wool, used by Eastern Orthodox monks to count prayers.' }, 2: { index: 2, title: 'Bondage (BDSM)', fullurl: 'https://en.wikipedia.org/wiki/Bondage_(BDSM)', extract: 'Rope is tied in knots. '.repeat(10) } } } }), { headers: { 'content-type': 'application/json' } })
  if (url.includes('wikipedia.org')) return new Response(JSON.stringify({ query: { pages: { 1: { extract: 'A prayer rope is a loop made up of complex woven knots. '.repeat(8) + 'Its invention is attributed to Pachomius the Great.' } } } }), { headers: { 'content-type': 'application/json' } })
  if (url.startsWith('https://example.org/')) return new Response(`<html><head><title>On knots</title></head><body><nav>menu</nav><article><p>${'The knot is tied with seven crossings of the cord. '.repeat(6)}</p><script>steal()</script></article></body></html>`, { headers: { 'content-type': 'text/html' } })
  if (url.startsWith('https://redirect.example.org/')) return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:7440/api/ark' } })
  return new Response('no', { status: 404 })
}) as typeof fetch
core.services.scriptorium = { search: () => [{ doc: { id: 'tx:1', title: 'secret transcript about prayer rope', source: 'transcript' }, section: 'User', snippet: 'prayer rope secret transcript' }, { doc: { id: 'p:1', title: 'Notes on the prayer rope', source: 'project' }, section: 'Habit', snippet: 'The prayer rope is black wool.' }] }
const gather = gatherMod.register(core, { fetch: fakeFetch, lookup: async (h) => (h === 'rebind.example.org' ? ['10.0.0.5'] : ['93.184.216.34']) })

const J = (method: string, body?: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const post = async (path: string, body?: unknown) => (await app.request(path, J('POST', body))).json() as Promise<any>
const put = async (path: string, body?: unknown) => (await app.request(path, J('PUT', body))).json() as Promise<any>
const get = async (path: string) => (await app.request(path)).json() as Promise<any>

after(() => rmSync(dataDir, { recursive: true, force: true }))

describe('Orison as a note app', () => {
  it('a new note is a thought; the kind is one field and old notes get one from their category', async () => {
    const a = await post('/api/notes', { body: 'Barlowe towers grow like bone' })
    assert.equal(a.kind, 'thought')
    const b = await post('/api/notes', { body: 'llama flags', category: 'reference' })
    assert.equal(b.kind, 'note')
    const c = await put(`/api/notes/${a.id}`, { kind: 'topic' })
    assert.equal(c.kind, 'topic')
    assert.equal(c.category, 'research')
    assert.equal((await app.request(`/api/notes/${a.id}`, J('PUT', { kind: 'spell' }))).status, 400)
  })

  it('tags come from the field and from #words in the body, not from code', async () => {
    const n = await post('/api/notes', { body: 'Buy wool #Errands and `#notatag`\n\n```\n#include <x>\n```', tags: ['Home'] })
    assert.deepEqual([...n.tags].sort(), ['errands', 'home'])
    const list = await get('/api/notes?tag=errands')
    assert.deepEqual(list.map((x: any) => x.id), [n.id])
  })

  it('pins sort first, archive hides from the list but not from search, notebooks filter', async () => {
    const p = await post('/api/notes', { body: 'Pinned thing zebra', pinned: true, notebook: 'House' })
    const z = await post('/api/notes', { body: 'Old zebra receipt' })
    await put(`/api/notes/${z.id}`, { archived: true })
    const list = await get('/api/notes')
    assert.equal(list[0].id, p.id)
    assert.ok(!list.some((x: any) => x.id === z.id))
    assert.deepEqual((await get('/api/notes?archived=1')).map((x: any) => x.id), [z.id])
    const found = await get('/api/notes?q=zebra')
    assert.deepEqual(found.map((x: any) => x.id).sort(), [p.id, z.id].sort())
    assert.match(found[0].snippet, /<mark>zebra<\/mark>/i)
    assert.deepEqual((await get('/api/notes?notebook=House')).map((x: any) => x.id), [p.id])
    const meta = await get('/api/notes/meta')
    assert.equal(meta.archived, 1)
    assert.ok(meta.pinned >= 1)
    assert.ok(meta.notebooks.some((x: any) => x.name === 'House'))
    assert.ok(meta.tags.some((x: any) => x.tag === 'errands'))
  })

  it('search snippets escape what a note says', async () => {
    await post('/api/notes', { body: 'quokka <img src=x onerror=alert(1)>' })
    const [hit] = await get('/api/notes?q=quokka')
    assert.ok(!hit.snippet.includes('<img'))
  })

  it('keeps what a note said before it changed, and gives it back', async () => {
    const n = await post('/api/notes', { body: 'first words' })
    await put(`/api/notes/${n.id}`, { body: 'second words entirely' })
    const versions = await get(`/api/notes/history?id=${encodeURIComponent(n.id)}`)
    assert.equal(versions.length, 1)
    assert.equal(versions[0].words, 2)
    const v = await get(`/api/notes/history?id=${encodeURIComponent(n.id)}&ts=${encodeURIComponent(versions[0].ts)}`)
    assert.equal(v.body, 'first words')
    assert.equal((await app.request(`/api/notes/history?id=${encodeURIComponent(n.id)}&ts=../../x`)).status, 404)
  })

  it('a deleted note waits in the trash and can be taken back; only an owner empties it', async () => {
    const n = await post('/api/notes', { body: 'do not lose me' })
    await app.request(`/api/notes/${n.id}`, { method: 'DELETE' })
    const trash = await get('/api/notes/trash')
    assert.equal(trash.length, 1)
    const back = await post('/api/notes/trash/restore', { id: trash[0].id })
    assert.equal(back.body, 'do not lose me')
    assert.equal((await get('/api/notes/trash')).length, 0)
    assert.equal((await app.request('/api/notes/trash/restore', J('POST', { id: '../../etc/passwd' }))).status >= 400, true)
  })

  it('[[links]] resolve by title and show up as backlinks on the other side', async () => {
    const a = await post('/api/notes', { body: '# Schema monks\nGreat schema.' })
    const b = await post('/api/notes', { body: 'See [[schema monks]] and [[nothing here]].' })
    const db_ = await get(`/api/notes/${b.id}`)
    assert.deepEqual(db_.links, [{ text: 'schema monks', id: a.id }])
    const da = await get(`/api/notes/${a.id}`)
    assert.deepEqual(da.backlinks.map((x: any) => x.id), [b.id])
  })

  it('takes an image, serves it as an image and nothing else; refuses a page', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const res = await app.request('/api/notes/files', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png })
    assert.equal(res.status, 201)
    const { url } = await res.json() as any
    const got = await app.request(url)
    assert.equal(got.headers.get('content-type'), 'image/png')
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff')
    assert.equal((await app.request('/api/notes/files', { method: 'POST', headers: { 'content-type': 'text/html' }, body: '<script>1</script>' })).status, 415)
    assert.equal((await app.request('/api/notes/files/..%2F..%2Fmiracle.db')).status, 404)
  })

  it('a reminder is a time on the note; clearing it removes it', async () => {
    const n = await post('/api/notes', { body: 'call the HVAC people', remindAt: '2030-01-01T09:00:00Z' })
    assert.equal(n.remindAt, '2030-01-01T09:00:00.000Z')
    assert.deepEqual((await get('/api/notes?reminders=1')).map((x: any) => x.id), [n.id])
    const cleared = await put(`/api/notes/${n.id}`, { remindAt: null })
    assert.equal(cleared.remindAt, undefined)
    assert.equal((await app.request(`/api/notes/${n.id}`, J('PUT', { remindAt: 'soonish' }))).status, 400)
  })
})

describe('Gathering a topic into a page', () => {
  it('refuses private, tailnet and single-label hosts, and addresses that resolve inward', () => {
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.1', '100.101.102.103', '169.254.169.254', 'hubpc', 'miracle.example-tailnet.ts.net', '[::1]', 'fd7a:115c:a1e0::1', '::ffff:10.0.0.1']) assert.equal(gatherMod.hostLooksPublic(h), false, h)
    for (const h of ['en.wikipedia.org', '93.184.216.34']) assert.equal(gatherMod.hostLooksPublic(h), true, h)
  })

  it('gathers a topic note into an artifact with numbered sources, and records it on the note', async () => {
    const n = await post('/api/notes', { body: 'Prayer ropes\n\nhttps://example.org/knots and https://redirect.example.org/x and http://rebind.example.org/y and http://127.0.0.1:7440/api/ark', kind: 'topic' })
    const done = await gather.run(n.id)
    assert.equal(done.gather?.state, 'done')
    assert.equal(done.outcome?.kind, 'artifact')
    assert.ok(done.body.startsWith('Prayer ropes'), 'the note itself is untouched')
    // Only the public page and Wikipedia were fetched: no loopback, no redirect into the hub, no inward DNS.
    assert.ok(fetched.some((u) => u.startsWith('https://example.org/knots')))
    assert.ok(!fetched.some((u) => (u.includes('127.0.0.1') && !u.endsWith(':7420/api/health')) || u.includes('rebind')))
    // Sources reached the model fenced, with the page's script gone.
    const writing = asked.find((a) => a.includes('Where do prayer ropes come from?') && a.includes('<source n="1"'))!
    assert.ok(writing)
    assert.ok(!writing.includes('steal()'))
    const art = core.services.epiphany.get(done.gather!.artifact!)
    assert.equal(art.title, 'Prayer ropes')
    const html = readFileSync(join(dataDir, 'artifacts', art.id, 'v1', 'index.html'), 'utf8')
    assert.ok(html.includes('<b>Pachomius</b>'))
    assert.ok(html.includes('href="#s1"'))
    assert.ok(!html.includes('<script>alert(1)</script>'), 'model text is escaped')
    assert.ok(html.includes('[9]'), 'a citation to a source that does not exist is left as text')
    assert.ok(html.includes('https://en.wikipedia.org/wiki/Prayer_rope'))
    assert.ok(!html.includes('Bondage'), 'a search hit about something else is dropped')
    assert.ok(!html.includes('secret transcript'), 'agent transcripts are never a source')
    // Gathering again rewrites the same page rather than making a second.
    const again = await gather.run(n.id)
    assert.equal(again.gather?.artifact, done.gather?.artifact)
    assert.equal(core.services.epiphany.list().length, 1)
  })

  it('POST /api/gather with a bare topic makes a topic note; "quiet" waits for the Vigil and can be called off', async () => {
    const res = await app.request('/api/gather', J('POST', { topic: 'Sigillum Dei', when: 'quiet' }))
    assert.equal(res.status, 202)
    const n = await res.json() as any
    assert.equal(n.kind, 'topic')
    assert.deepEqual([n.gather.state, n.gather.when], ['waiting', 'quiet'])
    assert.deepEqual(gather.waiting().map((x) => x.id), [n.id])
    const off = await post('/api/gather/cancel', { note: n.id })
    assert.equal(off.gather, undefined)
    assert.equal(gather.waiting().length, 0)
    assert.equal((await app.request('/api/gather', J('POST', {}))).status, 400)
  })

  it('when Talent is running its research mode does the gathering, and its checked citations become the page\'s sources', async () => {
    const n = await post('/api/notes', { body: 'Prayer ropes again', kind: 'topic' })
    talent.up = true
    const done = await gather.run(n.id).finally(() => { talent.up = false })
    assert.deepEqual(talent.calls.filter((c) => c.startsWith('POST')), ['POST /api/conversations', 'POST /api/conversations/c1/run'])
    assert.ok(talent.asked.includes('Prayer ropes again') && talent.asked.includes('## '))
    const art = core.services.epiphany.get(done.gather!.artifact!)
    const html = readFileSync(join(dataDir, 'artifacts', art.id, 'v1', 'index.html'), 'utf8')
    assert.ok(html.includes('On the prayer rope') && html.includes('oca.org'))
    assert.ok(!html.includes('Never cited') && !html.includes('secret thoughts') && !html.includes('S9'))
    assert.ok(html.includes('Where does it come from?') && html.includes('Who ties them now?') && html.includes('Talent Research'))
    assert.match(html, /Pachomius <sup><a href="#s1">1<\/a> <a href="#s2">2<\/a><\/sup>/)
  })

  it('a failure is written on the note in plain words', async () => {
    const n = await post('/api/notes', { body: 'Doomed topic', kind: 'topic' })
    await assert.rejects(gather.run(n.id, async () => { throw new Error('The model is not answering.') }))
    const after_ = await get(`/api/notes/${n.id}`)
    assert.equal(after_.gather.state, 'failed')
    assert.equal(after_.gather.step, 'The model is not answering.')
  })

  it('the page is laid out by code: prose becomes paragraphs and lists, and nothing a source says can become markup', () => {
    assert.equal(prose('One.\n\n1. a\n2. b', 3), '<p>One.</p>\n<ol><li>a</li><li>b</li></ol>')
    const html = renderPage({ title: '<Topic>', lede: 'x', sections: [{ question: 'Q?', body: 'B [1]' }], surprises: [], threads: [], at: '2026-12-16T00:00:00Z', model: 'm', sources: [{ n: 1, kind: 'link', title: '"><script>x</script>', url: 'javascript:alert(1)', text: '' }] })
    assert.ok(!html.includes('<script>x'))
    assert.ok(!html.includes('javascript:'))
    assert.ok(html.includes('&lt;Topic&gt;'))
    assert.ok(existsSync(dataDir))
  })
})

describe('Straight from a note into action', () => {
  const made: any = { nodes: [], errands: [], wakes: [] }
  core.services.ladder = { get: (id: string) => (id === 'miracle' ? { id: 'miracle', name: 'Miracle' } : undefined), createNode: (p: string, input: any) => { made.nodes.push({ p, ...input }); return { id: '7.2', ...input } } }
  core.services.ophanim = { create: async (input: any) => { made.errands.push(input); return { id: 'er_1', title: input.title } } }
  core.services.voice = { enqueueWake: (w: any) => { made.wakes.push(w); return 1 } }

  it('one press makes a rung, an errand, or a word to a Senior, and the note records what it became', async () => {
    const n = await post('/api/notes', { body: 'Picker forgets the model\n\nRemember the last model per mode.' })
    const rung = await post(`/api/notes/${n.id}/act`, { action: 'rung', project: 'miracle' })
    assert.equal(rung.kind, 'work')
    assert.deepEqual(rung.outcome, { kind: 'plan', id: 'miracle', label: "Rung 7.2 on Miracle's Ladder" })
    assert.equal(made.nodes[0].title, 'Picker forgets the model')
    const er = await post(`/api/notes/${n.id}/act`, { action: 'errand', project: 'miracle' })
    assert.equal(er.outcome.kind, 'errand')
    assert.equal(made.errands[0].start, true)
    assert.ok(made.errands[0].brief.includes('Remember the last model'))
    await post(`/api/notes/${n.id}/act`, { action: 'senior', project: 'miracle' })
    assert.equal(made.wakes[0].conv, 'senior:miracle')
    assert.equal(made.wakes[0].source, 'note.direct')
  })

  it('needs a project that exists, and gathers or goes to the Voice without one', async () => {
    const n = await post('/api/notes', { body: 'Sigils of the watchtowers' })
    assert.equal((await app.request(`/api/notes/${n.id}/act`, J('POST', { action: 'rung', project: 'nope' }))).status, 400)
    const g = await post(`/api/notes/${n.id}/act`, { action: 'gather', when: 'quiet' })
    assert.equal(g.kind, 'topic')
    assert.equal(g.gather.state, 'waiting')
    const v = await post(`/api/notes/${n.id}/act`, { action: 'voice' })
    assert.ok(v.sentAt)
    assert.equal(v.kind, 'work')
  })
})
