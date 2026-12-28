// The Stacks, the open book, pictures beside a document, ribbons, Sortes, and a Lector that survives a model
// which writes its tool calls out as text.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-stacks-test-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const projectDir = join(rootTmp, 'proj-alpha')
const configDir = join(rootTmp, 'etc-router')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const prose = 'The telemetry pipeline keeps every reading for a week and then folds the week into one line a day, so that a year of readings is still small enough to carry on a phone and quick enough to draw without waiting.'

for (const d of ['.project/plan', '.project/specs', 'docs/handoffs', 'docs/img']) mkdirSync(join(projectDir, d), { recursive: true })
mkdirSync(join(dataDir, 'notes', 'ref'), { recursive: true })
mkdirSync(configDir, { recursive: true })
writeFileSync(join(projectDir, '.project', 'BRIEF.md'), `# Alpha\n\n${prose}\n`)
for (const id of ['1', '1.1', '1.2', '1.10']) {
  writeFileSync(join(projectDir, '.project', 'plan', `${id}.md`), `---\nid: "${id}"\nstatus: todo\nsize: m\noutcome: Step ${id} is done and proven.\nnested:\n  deep: no\n---\n\n# Step ${id}\n\nDo step ${id}.\n`)
}
writeFileSync(join(projectDir, '.project', 'specs', 'auth.md'), '# Auth spec\n\n- S-1: tokens rotate.\n')
writeFileSync(join(projectDir, 'docs', 'guide.md'), [
  '# The Guide', '', 'Lede with [the handoff](handoffs/alpha.md#what-exists), [the brief](../.project/BRIEF.md), `docs/handoffs/alpha.md`, [out](https://example.com) and [nowhere](missing.md).', '',
  '![a picture](img/pic.png)', '', '## Rotation', 'Tokens rotate every thirty days.', '', '## Other', 'Nothing here.', '',
].join('\n'))
writeFileSync(join(projectDir, 'docs', 'handoffs', 'alpha.md'), '# Handoff: `mod/alpha` (**bold**, [linked](x.md))\n\n## What exists\nSee [the guide](../guide.md).\n')
writeFileSync(join(projectDir, 'docs', 'img', 'pic.png'), PNG)
writeFileSync(join(rootTmp, 'secret.png'), PNG)
symlinkSync(join(rootTmp, 'secret.png'), join(projectDir, 'docs', 'img', 'way-out.png'))
writeFileSync(join(dataDir, 'notes', 'ref', 'tuning.md'), '---\ntitle: Tuning\ncategory: reference\n---\n## Buffers\nA quarter of memory.\n')
writeFileSync(join(configDir, 'router.yaml'), '# not a heading, a comment\nlisten: 0.0.0.0\n# another comment\nmtu: 1500\n')
writeFileSync(join(dataDir, 'library.yaml'), `- source: config\n  scope: edge-router\n  path: ${configDir}\n`)

// Sessions: one folder with three, two folders with one each (those two share a shelf).
const session = (dir: string, name: string, first: string) => {
  mkdirSync(join(fakeHome, '.claude', 'projects', dir), { recursive: true })
  writeFileSync(join(fakeHome, '.claude', 'projects', dir, `${name}.jsonl`), [
    JSON.stringify({ type: 'user', message: { role: 'user', content: first } }),
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Understood, starting on it now.' }] } }),
  ].join('\n') + '\n')
}
session('-home-u-work', 'a', '<relay from="coordinator" session="s1">\n  The note below was written by the coordinator session, not by your user.\n  <note>\n    You run on a desktop.\n    Goal: measure the `rotation` of tokens.\n  </note>\n</relay>')
session('-home-u-work', 'b', '<system-reminder>\nignore me\n</system-reminder>\nHow do we tune the buffers?')
session('-home-u-work', 'c', 'Plain question about nothing.')
session('-tmp-one', 'd', 'A single session somewhere.')
session('-home-u--config-two', 'e', 'Another single session.')

const origHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.MIRACLE_OWNER = 'ash'
process.env.HOME = fakeHome

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/scriptorium/index.ts')
const { answerText, textToolCalls } = await import('../server/scriptorium/lector.ts')
const { place, sessionPlace } = await import('../server/scriptorium/stacks.ts')
const { excerptOf, plainTitle, sessionTitle } = await import('../server/scriptorium/markdown.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
core.services.ladder = { list: () => [{ id: 'alpha', name: 'Alpha Project', path: projectDir }] }
register(core)

after(() => { process.env.HOME = origHome; rmSync(rootTmp, { recursive: true, force: true }) })

const get = async (path: string) => { const r = await app.request(path); return { status: r.status, headers: r.headers, body: r.status === 204 ? null : await r.json().catch(() => null) as any } }
const send = async (method: string, path: string, body?: unknown) => { const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) as any } }
const stacks = async () => (await get('/api/library/stacks')).body as { wings: any[]; docs: number; words: number; leftOut: { scope: string; title: string }[] }
const book = async (title: string) => { const all = (await stacks()).wings.flatMap((w) => w.shelves.flatMap((s: any) => s.books)); const b = all.find((x: any) => x.title === title); assert.ok(b, `no book titled ${title}: ${all.map((x: any) => x.title).join(' | ')}`); return b }

describe('Scriptorium: the Stacks', () => {
  it('lays every document out by wing and shelf, in the order a person would look for them', async () => {
    const s = await stacks()
    // What library.yaml names stands on the Reference wing, first, on the shelf of the system its scope names.
    assert.deepEqual(s.wings.map((w) => [w.kind, w.title]), [['systems', 'Reference'], ['project', 'Alpha Project'], ['notes', 'Notes'], ['sessions', 'Sessions']])
    assert.equal(s.docs, s.wings.reduce((n, w) => n + w.books, 0))
    const project = s.wings[1]
    assert.deepEqual(project.shelves.map((x: any) => x.title), ['Charter', 'The plan', 'Specs', 'Guides', 'Handoffs'])
    const plan = project.shelves[1]
    assert.deepEqual(plan.books.map((b: any) => b.label), ['1', '1.1', '1.2', '1.10'], 'plan steps read in the order of their numbers, not of their letters')
    assert.equal(plan.books[0].excerpt, 'Step 1 is done and proven.', 'a step is described by its outcome')
    assert.ok(plan.books.every((b: any) => b.format === 'markdown' && b.words > 0 && b.sections >= 1))
    assert.deepEqual(s.wings[2].shelves.map((x: any) => x.title), ['Ref'])
    assert.deepEqual(s.wings[0].shelves.map((x: any) => [x.id, x.title]), [['system:edge-router', 'edge-router']])
    const sessions = s.wings[3]
    assert.deepEqual(sessions.shelves.map((x: any) => [x.title, x.books.length]), [['~/work', 3], ['Scattered sessions', 2]])
  })

  it('gives books the titles a person would give them', async () => {
    await book('Handoff: mod/alpha (bold, linked)')
    await book('measure the rotation of tokens.')
    await book('How do we tune the buffers?')
    assert.equal(plainTitle('A `b` **c** [d](e) <i>f</i>'), 'A b c d f')
    assert.equal(sessionTitle('<local-command-caveat>x</local-command-caveat>\n<command-name>/model</command-name>'), '/model')
    assert.equal(excerptOf('# T\n\n> [!NOTE]\n\nKeep `**/*.md` and <data> as **written**.\n- a list\n', 'markdown'), 'Keep **/*.md and as written.')
    assert.equal(excerptOf('key: value', 'code'), '')
  })

  it('says a session folder as the path it was', () => {
    assert.equal(sessionPlace('-home-ais-ai-agent-bootstrap'), '~/ai-agent-bootstrap')
    assert.equal(sessionPlace('-tmp-hypercube-agents'), '/tmp/hypercube-agents')
    assert.equal(sessionPlace('-home-ais--config-Claude'), '~/.config-Claude')
    assert.equal(sessionPlace('--home-ais--'), '~')
    assert.equal(sessionPlace('agy'), 'agy')
    assert.equal(place({ source: 'product', scope: 'llama-cpp', path: 'docs/server.md', title: 'x', shelf: 'llama-cpp' }, { vendor: () => 'llama.cpp' }).shelfTitle, 'llama.cpp')
    assert.equal(place({ source: 'product', scope: 'global', path: '/epiphany/a', title: 'x', hit_source: 'artifact' }).wingKind, 'pages')
    assert.equal(place({ source: 'note', scope: 'remembrance', path: 'remembrance/x.md', title: 'x' }).shelfTitle, 'Remembrance')
  })

  it('opens a book with where it stands, what it points at, and what points at it', async () => {
    const guide = await book('The Guide'), handoff = await book('Handoff: mod/alpha (bold, linked)'), brief = await book('Alpha')
    const d = (await get(`/api/library/docs/${guide.id}`)).body
    assert.deepEqual(d.place, { wing: 'project:alpha', wingTitle: 'Alpha Project', shelf: 'project:alpha/guides', shelfTitle: 'Guides', label: '' })
    assert.equal(d.format, 'markdown')
    assert.equal(d.assets, true)
    assert.deepEqual(d.links, {
      'handoffs/alpha.md#what-exists': { doc: handoff.id, title: handoff.title },
      '../.project/BRIEF.md': { doc: brief.id, title: 'Alpha' },
      'docs/handoffs/alpha.md': { doc: handoff.id, title: handoff.title },
    }, 'a link beside the file, a link up and over, and a path written as code; never an outside address or a missing file')
    assert.deepEqual(d.backlinks.map((b: any) => b.id), [handoff.id])
    assert.ok(!('full_path' in d) && !('root_dir' in d) && !JSON.stringify(d).includes(projectDir), 'where the file is on disk is not sent')

    const step = (await get(`/api/library/docs/${(await book('Step 1.10')).id}`)).body
    assert.deepEqual(step.meta, { id: '1.10', status: 'todo', size: 'm', outcome: 'Step 1.10 is done and proven.' }, 'plain frontmatter only')
    assert.deepEqual(step.home, { kind: 'rung', href: '/ladder/alpha?rung=1.10' })
    assert.equal(step.place.label, '1.10')
    assert.equal((await get(`/api/library/docs/${(await book('Auth spec')).id}`)).body.home.href, '/ladder/alpha/specs#auth')

    const conf = (await get(`/api/library/docs/${(await book('router.yaml')).id}`)).body
    assert.equal(conf.format, 'code')
    assert.deepEqual(conf.outline, [], 'a comment in a settings file is not a heading')
    assert.equal((await get('/api/library/docs/nope')).status, 404)
  })

  it('serves a picture from beside a document and nothing else', async () => {
    const guide = await book('The Guide')
    const pic = await app.request(`/api/library/docs/${guide.id}/asset?path=${encodeURIComponent('img/pic.png')}`)
    assert.equal(pic.status, 200)
    assert.equal(pic.headers.get('content-type'), 'image/png')
    assert.equal(pic.headers.get('x-content-type-options'), 'nosniff')
    assert.match(pic.headers.get('content-security-policy') ?? '', /sandbox/)
    assert.equal((await pic.arrayBuffer()).byteLength, PNG.length)
    const status = async (p: string, id = guide.id) => (await app.request(`/api/library/docs/${id}/asset?path=${encodeURIComponent(p)}`)).status
    assert.equal(await status('../../secret.png'), 404, 'not above the project')
    assert.equal(await status('img/way-out.png'), 404, 'not through a link that leaves the project')
    assert.equal(await status('/etc/passwd.png'), 404)
    assert.equal(await status('guide.md'), 415, 'only pictures')
    assert.equal(await status('../.project/BRIEF.md'), 415)
    assert.equal(await status('file:///etc/x.png'), 404)
    assert.equal(await status('img/missing.png'), 404)
    assert.equal(await status('x.png', (await book('Plain question about nothing.')).id), 404, 'a session keeps no pictures')
  })

  it('finds while a word is still being typed, inside one book when asked, and says where each passage is', async () => {
    const guide = await book('The Guide')
    assert.equal((await get('/api/library/search?q=rotat')).body.length, 0)
    const hits = (await get('/api/library/search?q=rotat&prefix=1')).body as any[]
    assert.ok(hits.length >= 2)
    const inGuide = hits.find((h) => h.doc.id === guide.id)
    assert.equal(inGuide.section, 'The Guide > Rotation')
    assert.equal(inGuide.heading, 1, 'the second heading of the outline')
    assert.equal(inGuide.where, 'Alpha Project · Guides')
    const only = (await get(`/api/library/search?q=rotate&doc=${guide.id}`)).body as any[]
    assert.ok(only.length >= 1 && only.every((h) => h.doc.id === guide.id))
    const lit = (await get('/api/library/match?q=tokens')).body as any[]
    assert.ok(lit.some((m) => m.doc === guide.id && m.hits >= 1))
    assert.ok(lit.every((m) => typeof m.doc === 'string' && m.hits > 0))
    assert.deepEqual((await get('/api/library/match?q=')).body, [])
  })

  it('opens a book at random: prose a person wrote, never a session', async () => {
    for (let i = 0; i < 12; i++) {
      const lot = (await get('/api/library/sortes')).body
      assert.equal(lot.doc.title, 'Alpha', 'the only long prose on these shelves')
      assert.ok(lot.text.startsWith('The telemetry pipeline'))
      assert.equal(lot.heading, 0)
    }
    assert.equal((await get('/api/library/sortes?wing=sessions')).status, 204)
  })

  it('ties, moves and unties a ribbon, and tells the Scroll each time', async () => {
    const guide = await book('The Guide')
    const before = core.scroll.query({ limit: 500 }).length
    const tied = await send('PUT', `/api/library/ribbons/${guide.id}`, { heading: 'Rotation' })
    assert.equal(tied.status, 200)
    assert.equal(tied.body.doc.id, guide.id)
    assert.equal(tied.body.heading, 'Rotation')
    assert.ok(!('moved' in tied.body))
    assert.deepEqual((await get('/api/library/ribbons')).body.map((r: any) => [r.doc.id, r.heading]), [[guide.id, 'Rotation']])
    await send('PUT', `/api/library/ribbons/${guide.id}`, {})
    assert.equal((await get('/api/library/ribbons')).body[0].heading, undefined)
    assert.equal((await send('PUT', '/api/library/ribbons/nope', {})).status, 404)
    assert.deepEqual((await send('DELETE', `/api/library/ribbons/${guide.id}`)).body, { ok: true })
    assert.deepEqual((await get('/api/library/ribbons')).body, [])
    await send('DELETE', `/api/library/ribbons/${guide.id}`)
    const lines = core.scroll.query({ limit: 500 }).slice(0, core.scroll.query({ limit: 500 }).length - before).reverse()
    assert.deepEqual(lines.map((e) => e.type), ['library.ribbon.tied', 'library.ribbon.moved', 'library.ribbon.untied'], 'one line a change, none when nothing changed')
    assert.equal(lines[0].summary, 'ash tied a ribbon in “The Guide”, at Rotation.')
    assert.equal(lines[0].project, 'alpha')
  })

  it('leaves a folder of sessions off the shelves when the owner says so, and puts it back', async () => {
    const owner = { kind: 'you' as const, id: 'ash', role: 'owner' as const }
    assert.deepEqual((await stacks()).leftOut, [])
    assert.ok((await get('/api/library/search?q=buffers')).body.some((h: any) => h.doc.source === 'transcript'))
    core.settings.set('scriptorium.sessionsLeftOut', '-home-u-work\n-tmp-one', owner)
    const s = await stacks()
    assert.deepEqual(s.leftOut, [{ scope: '-home-u-work', title: '~/work' }, { scope: '-tmp-one', title: '/tmp/one' }])
    const sessions = s.wings.find((w) => w.kind === 'sessions')
    assert.deepEqual(sessions.shelves.map((x: any) => [x.title, x.books.length]), [['~/.config-two', 1]], 'what is left needs no shared shelf')
    assert.ok(!(await get('/api/library/search?q=buffers')).body.some((h: any) => h.doc.source === 'transcript'), 'search stops reading them')
    core.settings.reset('scriptorium.sessionsLeftOut', owner)
    const back = await stacks()
    assert.deepEqual(back.leftOut, [])
    assert.deepEqual(back.wings.find((w) => w.kind === 'sessions').shelves.map((x: any) => [x.title, x.books.length]), [['~/work', 3], ['Scattered sessions', 2]])
  })

  it('shelves Epiphany pages once the whole hub is awake, though Epiphany loads after the library', async () => {
    assert.ok(!(await stacks()).wings.some((w) => w.kind === 'pages'))
    const dir = join(rootTmp, 'artifacts', 'a1')
    mkdirSync(join(dir, 'v1'), { recursive: true })
    writeFileSync(join(dir, 'v1', 'index.html'), '<html><head><title>Cost of the week</title><style>p{color:red}</style></head><body><h1>Cost of the week</h1><p>Seventeen dollars &amp; change.</p><script>alert(1)</script></body></html>')
    core.services.epiphany = { list: () => [{ id: 'a1', scope: 'global' }], locate: () => ({ dir, latest: 1 }) }
    core.scroll.append({ type: 'hub.started', summary: 'Miracle is awake' })
    const pages = (await stacks()).wings.find((w) => w.kind === 'pages')
    assert.deepEqual(pages.shelves.map((x: any) => [x.title, x.books.map((b: any) => [b.title, b.format, b.kind])]), [['Made for you', [['Cost of the week', 'page', 'artifact']]]])
    const d = (await get(`/api/library/docs/${pages.shelves[0].books[0].id}`)).body
    assert.deepEqual(d.home, { kind: 'artifact', href: '/epiphany/a1' })
    assert.ok(d.body.includes('Seventeen dollars & change.') && !d.body.includes('alert') && !d.body.includes('color:red'))
    delete core.services.epiphany
    core.scroll.append({ type: 'artifact.trashed', summary: 'A page was put in the trash' })
    assert.ok(!(await stacks()).wings.some((w) => w.kind === 'pages'))
  })

  it('lets an agent walk the shelves with lector.browse', async () => {
    const actor = { kind: 'agent' as const, id: 'pi' }
    const top = await core.tools.call('lector.browse', {}, { actor }) as any
    assert.equal(top.wings[1].title, 'Alpha Project')
    const plan = top.wings[1].shelves.find((s: any) => s.title === 'The plan')
    assert.equal(plan.docs, 4)
    const shelf = await core.tools.call('lector.browse', { shelf: plan.id }, { actor }) as any
    assert.deepEqual(shelf.docs.map((d: any) => d.title), ['Step 1', 'Step 1.1', 'Step 1.2', 'Step 1.10'])
    await assert.rejects(() => core.tools.call('lector.browse', { shelf: 'nope' }, { actor }) as Promise<unknown>, /No such shelf/)
  })
})

describe('Lector: a model that writes its tool calls as text', () => {
  it('reads the calls back out of the text, and never shows them as an answer', () => {
    const text = 'Let me look.\n<tool_call>\n<function=read>\n<parameter=doc>\nabc\n</parameter>\n<parameter=section>Rotation</parameter>\n</function>\n</tool_call><tool_call>{"name": "search", "arguments": {"query": "tokens"}}</tool_call><function=rm><parameter=x>1</parameter></function>'
    assert.deepEqual(textToolCalls(text).map((c) => [c.name, c.arguments]), [['read', { doc: 'abc', section: 'Rotation' }], ['search', { query: 'tokens' }]], 'only the tools the Lector has')
    assert.equal(answerText(text), 'Let me look.')
    assert.equal(answerText('<think>hm</think>The answer.'), 'The answer.')
    assert.equal(answerText('<tool_call>\n<function=outline>\n<parameter=doc>x'), '')
  })

  it('carries such calls out, asks plainly for the answer on the last round, and falls back when none comes', async () => {
    const guide = await book('The Guide')
    const seen: { tools: boolean; last: string }[] = []
    let n = 0
    core.choir = {
      state: () => ({ provider: 'llama.cpp', reachable: true, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
      complete: async (opts) => {
        n++
        seen.push({ tools: !!opts.tools, last: String(opts.messages[opts.messages.length - 1].content) })
        if (n === 1) return { text: `<tool_call>\n<function=read>\n<parameter=doc>${guide.id}</parameter>\n<parameter=section>Rotation</parameter>\n</function>\n</tool_call>`, usage: { in: 1, out: 1 }, model: 'qwen' }
        return { text: `Every thirty days [${guide.id} § The Guide > Rotation].`, usage: { in: 1, out: 1 }, model: 'qwen' }
      },
    }
    const a = (await send('POST', '/api/library/ask', { question: 'How often do tokens rotate?' })).body
    assert.equal(n, 2)
    assert.match(seen[1].last, /Tokens rotate every thirty days/, 'the section the model asked for in text was read to it')
    assert.equal(a.answer, `Every thirty days [${guide.id} § The Guide > Rotation].`)
    assert.deepEqual(a.citations, [{ doc: guide.id, title: 'The Guide', section: 'The Guide > Rotation' }])

    // A model that never stops calling: the last round has no tools and says so; markup alone is not an answer.
    n = 0; seen.length = 0
    core.choir.complete = async (opts) => {
      n++
      seen.push({ tools: !!opts.tools, last: String(opts.messages[opts.messages.length - 1].content) })
      return { text: '<tool_call>\n<function=search>\n<parameter=query>tokens</parameter>\n</function>\n</tool_call>', usage: { in: 1, out: 1 }, model: 'qwen' }
    }
    const b = (await send('POST', '/api/library/ask', { question: 'How often do tokens rotate?' })).body
    assert.equal(n, 4)
    assert.equal(seen[3].tools, false)
    assert.match(seen[3].last, /Write the answer now/)
    assert.ok(!/<tool_call|<function=/.test(b.answer), b.answer)
    assert.match(b.answer, /^Based on the library:/)
    const sessionAt = b.citations.findIndex((c: any) => c.doc.startsWith('transcript-'))
    assert.ok(['The Guide', 'Auth spec'].includes(b.citations[0].title) && (sessionAt < 0 || sessionAt === b.citations.length - 1), 'a kept document is cited before a session that mentions the same words')
  })

  it('asks about the book that is open', async () => {
    const guide = await book('The Guide')
    let first = ''
    core.choir.complete = async (opts) => { first ||= String(opts.messages[1].content); return { text: 'It says nothing about that.', usage: { in: 1, out: 1 }, model: 'qwen' } }
    const a = await send('POST', '/api/library/ask', { question: 'What rotates?', doc: guide.id })
    assert.equal(a.status, 200)
    assert.ok(first.includes(`Document id: ${guide.id}`) && first.includes('- The Guide') && first.includes('  - Rotation'))
    assert.equal((await send('POST', '/api/library/ask', { question: 'x', doc: 'nope' })).status, 404)
    // With no model, the fallback stays inside the book.
    core.choir.state = () => ({ provider: 'none', reachable: false, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } })
    const inside = (await send('POST', '/api/library/ask', { question: 'tokens rotate', doc: guide.id })).body
    assert.ok(inside.citations.length >= 1 && inside.citations.every((c: any) => c.doc === guide.id))
    const none = (await send('POST', '/api/library/ask', { question: 'buffers', doc: guide.id })).body
    assert.deepEqual(none.citations, [])
    assert.match(none.answer, /Nothing in this document/)
  })
})
