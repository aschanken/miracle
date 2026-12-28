// The reference shelves: systems, their books (kept by the hub, or read in place), commands, briefings, prefs and rooms.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-systems-test-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const talentDir = join(fakeHome, 'talent')
const routerDir = join(rootTmp, 'etc-router')

for (const d of [dataDir, join(talentDir, 'docs'), join(talentDir, '.project'), routerDir, join(fakeHome, '.claude', 'projects', '-home-u-work')]) mkdirSync(d, { recursive: true })
writeFileSync(join(talentDir, 'README.md'), '# Talent\n\nTalent runs the agent sessions on this machine.\n')
writeFileSync(join(talentDir, '.project', 'BRIEF.md'), '# Talent brief\n\nWhy Talent exists.\n')
writeFileSync(join(talentDir, 'docs', 'ops.md'), [
  '# Operations', '', '## Logs', 'Everything Talent says goes to the journal.', 'To follow the log as it is written:', '',
  '```sh', '$ journalctl --user -u talent -f', '```', '',
  '## Cleaning', '', '```bash', 'rm -rf ~/talent/cache', 'echo cleaned', '```', '',
  '```python', 'print("not a command")', '```', '',
].join('\n'))
writeFileSync(join(talentDir, 'docs', 'skip.txt'), 'Left out by include.\n')
writeFileSync(join(talentDir, 'talent.service'), '[Service]\nExecStart=/usr/bin/node talent.js\n')
writeFileSync(join(routerDir, 'router.md'), '# Router notes\n\nPeering with the upstream router uses BGP.\n\nTo reload the router:\n\n```console\n$ routerctl reload\n```\n')
writeFileSync(join(dataDir, 'library.yaml'), `- source: config\n  scope: Edge Router\n  path: ${routerDir}\n`)
writeFileSync(join(fakeHome, '.claude', 'projects', '-home-u-work', 'a.jsonl'), [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'How do we restart talent quickly?' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Restart talent with systemctl.' }] } }),
].join('\n') + '\n')

const origHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.HOME = fakeHome

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/scriptorium/index.ts')
const { liftCommands } = await import('../server/scriptorium/commands.ts')
const { globMatcher } = await import('../server/scriptorium/manifest.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
// A test may speak as someone else; otherwise the dev owner speaks.
app.use('/api/*', async (c, next) => {
  const as = c.req.header('x-test-actor')
  if (as) { c.set('actor', JSON.parse(as)); return next() }
  return requireActor(c, next)
})
const core = makeCore(app)
core.services.ladder = { list: () => [{ id: 'talent-proj', name: 'Talent project', path: talentDir }] }
register(core)

after(() => { process.env.HOME = origHome; rmSync(rootTmp, { recursive: true, force: true }) })

const MEMBER = { kind: 'you', id: 'cait', name: 'Cait', role: 'member' }
const AGENT = { kind: 'agent', id: 'pi' }
const call = async (method: string, path: string, body?: unknown, actor?: unknown) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (actor) headers['x-test-actor'] = JSON.stringify(actor)
  const r = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: r.status, body: json, text, type: r.headers.get('content-type') ?? '' }
}
const stacks = async (actor?: unknown) => (await call('GET', '/api/library/stacks', undefined, actor)).body
const shelf = async (id: string, actor?: unknown) => (await stacks(actor)).wings.flatMap((w: any) => w.shelves).find((s: any) => s.id === id)

describe('Scriptorium: the reference shelves', () => {
  it('puts up a shelf from a manifest and reads it back the same', async () => {
    const res = await call('POST', '/api/library/systems', {
      title: 'Talent', summary: 'Runs agent sessions.', kind: 'service', order: 2, unit: 'talent.service', repo: '~/talent',
      facts: [{ label: 'Port', value: '7440', kind: 'port' }, { label: 'bad' }],
      sources: [{ path: '~/talent/README.md' }, { path: '~/talent/docs', include: ['*.md'] }, { path: '~/talent/talent.service', as: 'config' }],
      commands: [{ label: 'Restart Talent', run: 'systemctl --user restart talent.service' }, { label: 'Status', run: 'systemctl --user status talent.service' }],
    })
    assert.equal(res.status, 201)
    assert.equal(res.body.id, 'talent')
    assert.deepEqual(res.body.facts, [{ label: 'Port', value: '7440', kind: 'port' }], 'a fact with no value is dropped')
    assert.equal(res.body.commands[0].danger, true)
    assert.equal(res.body.commands[1].danger, false)
    assert.equal(res.body.health.state, 'unread')
    const yaml = readFileSync(join(dataDir, 'library', 'systems', 'talent', 'system.yaml'), 'utf8')
    assert.ok(!/^id:/m.test(yaml), 'the id is the folder name, not written in the file')
    const again = await call('GET', '/api/library/systems/talent')
    const { books: _b, words: _w, commandCount: _c, health: _h, updatedAt: _u, ...card } = again.body.system
    const { books: _b2, words: _w2, commandCount: _c2, health: _h2, updatedAt: _u2, ...sent } = res.body
    assert.deepEqual(card, sent)
    assert.equal((await call('POST', '/api/library/systems', { title: 'Talent' })).status, 409)
    const put = await call('PUT', '/api/library/systems/talent', { summary: 'Runs the agent sessions on this machine.' })
    assert.equal(put.body.summary, 'Runs the agent sessions on this machine.')
    assert.equal(put.body.unit, 'talent.service', 'a change keeps what it did not name')
    const empty = await call('POST', '/api/library/systems', { title: 'Dual boot', kind: 'concept', order: 1 })
    assert.equal(empty.status, 201)
  })

  it('stands hub-kept books first and source files after, and an empty shelf still stands', async () => {
    await call('PUT', '/api/library/systems/talent/books/fieldwork', { content: '# Field notes\n\nThings learned.\n' })
    await call('PUT', '/api/library/systems/talent/books/overview.md', { content: '# Talent overview\n\nWhat Talent is.\n' })
    const s = await stacks()
    assert.equal(s.wings[0].id, 'systems')
    assert.equal(s.wings[0].title, 'Reference')
    assert.deepEqual(s.wings[0].shelves.map((x: any) => x.id), ['system:dual-boot', 'system:talent', 'system:edge-router'], 'by order, then title; a shelf only library.yaml names comes last')
    assert.equal(s.wings[0].shelves[0].books.length, 0)
    assert.equal(s.wings[0].shelves[0].system.title, 'Dual boot')
    const t = s.wings[0].shelves[1]
    assert.equal(t.system.id, 'talent')
    assert.deepEqual(t.books.map((b: any) => [b.title, b.keeper]), [
      ['Talent overview', 'you'], ['Field notes', 'you'],
      ['Operations', 'source'], ['Talent', 'source'], ['talent.service', 'source'],
    ], 'sources by where they are on disk: docs/ops.md, README.md, talent.service')
    assert.ok(t.books.every((b: any) => b.system === 'talent'))
    assert.ok(!t.books.some((b: any) => b.path.includes('skip.txt')), 'include leaves out what it does not name')
    assert.equal(t.books[4].format, 'code')
    assert.equal(t.books[3].path, '~/talent/README.md')
    assert.equal(t.books[2].path, 'docs/ops.md', 'a file a project holds keeps the path the project gives it')
  })

  it('indexes a file a project also holds once, on the shelf, not in the project wing', async () => {
    const docs = (await call('GET', '/api/library/docs')).body as any[]
    const ops = docs.filter((d) => d.title === 'Operations')
    assert.equal(ops.length, 1)
    assert.equal(ops[0].source, 'project', 'it keeps its id and who may read it')
    assert.equal(ops[0].system, 'talent')
    const s = await stacks()
    const proj = s.wings.find((w: any) => w.id === 'project:talent-proj')
    assert.ok(proj, 'the project wing still holds its other books')
    assert.ok(!proj.shelves.some((x: any) => x.books.some((b: any) => b.title === 'Operations')))
    assert.ok(proj.shelves.some((x: any) => x.books.some((b: any) => b.title === 'Talent brief')))
  })

  it('stands library.yaml entries on the shelf of their scope, with no card', async () => {
    const er = await shelf('system:edge-router')
    assert.equal(er.title, 'Edge Router')
    assert.equal(er.system, undefined)
    assert.equal(er.books[0].source, 'config')
    assert.ok(!(await stacks()).wings.some((w: any) => w.kind === 'machine'), 'the machine wing is gone')
    const cmds = (await call('GET', '/api/library/commands?system=edge-router')).body
    assert.deepEqual(cmds.map((c: any) => [c.label, c.run, c.systemTitle]), [['To reload the router', 'routerctl reload', 'Edge Router']])
  })

  it('lifts commands from shell blocks, labels them, flags danger, and finds them', async () => {
    const lifted = liftCommands('# T\n\n## Restarting\n\n```sh\n$ a\n$ b\n```\n\nThen run this. Clean it up:\n\n- step\n\n```zsh\nkill 1\n```\n')
    assert.deepEqual(lifted.map((c) => [c.label, c.run, c.danger]), [['Restarting', 'a\nb', false], ['Restarting', 'kill 1', true]])
    assert.equal(liftCommands('Clean it up:\n\n```sh\nrm x\n```\n')[0].label, 'Clean it up')
    const all = (await call('GET', '/api/library/commands?system=talent')).body as any[]
    assert.deepEqual(all.map((c: any) => [c.from, c.label]), [
      ['card', 'Restart Talent'], ['card', 'Status'],
      ['book', 'To follow the log as it is written'], ['book', 'Cleaning'],
    ])
    const clean = all.find((c) => c.label === 'Cleaning')
    assert.equal(clean.run, 'rm -rf ~/talent/cache\necho cleaned', 'a block of several lines stays one command')
    assert.equal(clean.danger, true)
    assert.equal(clean.docTitle, 'Operations')
    assert.equal(clean.section, 'Operations > Cleaning')
    assert.equal(all[2].run, 'journalctl --user -u talent -f')
    assert.equal(all[2].danger, false)
    const found = (await call('GET', '/api/library/commands?q=restart+talent')).body as any[]
    assert.equal(found[0].label, 'Restart Talent')
    assert.equal(found[0].systemTitle, 'Talent')
    const logs = (await call('GET', '/api/library/commands?q=follow+log')).body as any[]
    assert.equal(logs[0].run, 'journalctl --user -u talent -f')
    const tool = await core.tools.call('lector.commands', { query: 'restart' }, { actor: AGENT as any }) as any[]
    assert.ok(tool.some((c) => c.label === 'Restart Talent'))
    assert.deepEqual((await call('GET', '/api/library/commands?q=restart', undefined, MEMBER)).body, [], 'reference reads like configuration')
    assert.ok(globMatcher(['docs/**/*.md'])!('docs/a/b.md') && globMatcher(['docs/**/*.md'])!('docs/b.md') && !globMatcher(['*.md'])!('a.txt'))
  })

  it('keeps the old text of a book before it is overwritten', async () => {
    const first = await call('PUT', '/api/library/systems/talent/books/overview.md', { content: '# Talent overview\n\nWhat Talent is, again.\n', keeper: 'librarian' })
    assert.equal(first.status, 200)
    assert.equal(first.body.created, false)
    const hist = join(dataDir, 'library', 'systems', 'talent', '.history', 'overview')
    const kept = readdirSync(hist)
    assert.equal(kept.length, 1)
    assert.ok(readFileSync(join(hist, kept[0]), 'utf8').includes('What Talent is.'))
    const doc = (await call('GET', `/api/library/docs/${first.body.doc}`)).body
    assert.ok(doc.body.includes('again'))
    assert.equal(doc.keeper, 'librarian')
    const svc = core.services.scriptorium.systems
    assert.equal(svc.readBook('talent', 'overview').keeper, 'librarian')
    // The hub itself writes on behalf of the Librarian and keeps the Librarian's keeper.
    svc.writeBook('talent', 'survey.md', { content: '# Survey\n\nWhat the machine says.\n', generated: 'survey' }, { kind: 'system', id: 'miracle' })
    assert.deepEqual(svc.readBook('talent', 'survey.md'), { title: 'Survey', content: '# Survey\n\nWhat the machine says.\n', keeper: 'librarian', generated: 'survey' })
    const t = await shelf('system:talent')
    assert.deepEqual(t.books.slice(0, 3).map((b: any) => b.title), ['Talent overview', 'Survey', 'Field notes'], 'the overview first, the survey second')
    const del = await call('DELETE', '/api/library/systems/talent/books/fieldwork.md')
    assert.equal(del.status, 200)
    assert.ok(readdirSync(join(dataDir, 'library', 'systems', 'talent', '.trash')).some((n) => n.endsWith('fieldwork.md')))
    assert.ok(!(await shelf('system:talent')).books.some((b: any) => b.title === 'Field notes'))
  })

  it('writes a briefing an agent can work from', async () => {
    const r = await call('GET', '/api/library/systems/talent/briefing')
    assert.equal(r.status, 200)
    assert.ok(r.type.startsWith('text/markdown'))
    const md = r.text
    for (const want of ['# Talent', 'Runs the agent sessions on this machine.', '**Port**: `7440`', 'systemctl --user restart talent.service', 'journalctl --user -u talent -f', '(changes or stops something)', '## Books', 'Talent overview', 'words', '## Open notes', 'lector.read', 'lector.search', 'GET /api/library/docs/']) {
      assert.ok(md.includes(want), `briefing lacks ${want}`)
    }
    const overview = (await shelf('system:talent')).books[0]
    assert.ok(md.includes(overview.id))
    const tool = await core.tools.call('lector.system', { id: 'talent' }, { actor: AGENT as any }) as any
    assert.equal(tool.briefing, md)
    assert.ok(tool.books.length >= 4 && tool.commands.length === 4)
    const list = await core.tools.call('lector.systems', {}, { actor: AGENT as any }) as any[]
    assert.deepEqual(list.map((s) => s.id), ['dual-boot', 'talent'])
    assert.equal(list[1].health, 'unread')
    assert.equal((await call('GET', '/api/library/systems/nope/briefing')).status, 404)
  })

  it('marks a book stale when the Librarian says so', async () => {
    const svc = core.services.scriptorium.systems
    svc.setHealth('talent', { state: 'behind', notes: [{ kind: 'stale', text: 'Fell 12 commits behind.', doc: 'docs/ops.md' }, { kind: 'no-commands', text: 'x' }] })
    const ops = (await shelf('system:talent')).books.find((b: any) => b.title === 'Operations')
    assert.equal(ops.stale, true)
    const listed = (await call('GET', '/api/library/docs')).body.find((d: any) => d.title === 'Operations')
    assert.equal(listed.stale, true)
    const hits = (await call('GET', '/api/library/search?q=journal')).body
    assert.equal(hits.find((h: any) => h.doc.title === 'Operations').doc.stale, true)
    const v = (await call('GET', '/api/library/systems/talent')).body.system
    assert.equal(v.health.state, 'behind')
    assert.equal(v.health.notes.length, 2)
    assert.ok((await call('GET', '/api/library/systems/talent/briefing')).text.includes('[stale] Fell 12 commits behind.'))
    svc.setHealth('talent', { state: 'kept', notes: [] })
    assert.equal((await shelf('system:talent')).books.find((b: any) => b.title === 'Operations').stale, undefined)
  })

  it('keeps each person\'s hall, with the sessions in the back rooms until they say otherwise', async () => {
    const p = (await call('GET', '/api/library/prefs')).body
    assert.deepEqual(p.wings, { systems: 'open', files: 'open', notes: 'open', vendor: 'folded', pages: 'folded', sessions: 'hidden' })
    assert.deepEqual((await stacks()).prefs, p)
    const front = (await call('GET', '/api/library/search?q=restart+talent&rooms=front')).body as any[]
    assert.ok(!front.some((h) => h.doc.source === 'transcript'))
    const back = (await call('GET', '/api/library/search?q=restart+talent&rooms=back')).body as any[]
    assert.ok(back.length > 0 && back.every((h) => h.doc.source === 'transcript'))
    const all = (await call('GET', '/api/library/search?q=talent')).body as any[]
    assert.ok(all.some((h) => h.doc.source === 'transcript') && all.some((h) => h.doc.source !== 'transcript'))
    const mFront = (await call('GET', '/api/library/match?q=restart+talent&rooms=front')).body as any[]
    assert.ok(!mFront.some((m) => all.find((h) => h.doc.id === m.doc)?.doc.source === 'transcript'))
    const set = await call('PUT', '/api/library/prefs', { wings: { sessions: 'open', 'project:talent-proj': 'hidden' } })
    assert.equal(set.body.wings.sessions, 'open')
    assert.equal(set.body.wings['project:talent-proj'], 'hidden')
    const front2 = (await call('GET', '/api/library/search?q=talent+brief&rooms=front')).body as any[]
    assert.ok(!front2.some((h) => h.doc.title === 'Talent brief'))
    assert.equal((await call('PUT', '/api/library/prefs', { wings: { sessions: 'gone' } })).status, 400)
    assert.equal((await call('GET', '/api/library/prefs', undefined, MEMBER)).body.wings.sessions, 'hidden', 'each person their own')
  })

  it('lets only the owner change the shelves', async () => {
    for (const actor of [MEMBER, AGENT]) {
      assert.equal((await call('POST', '/api/library/systems', { title: 'Sneaky' }, actor)).status, 403)
      assert.equal((await call('PUT', '/api/library/systems/talent', { title: 'x' }, actor)).status, 403)
      assert.equal((await call('DELETE', '/api/library/systems/talent', undefined, actor)).status, 403)
      assert.equal((await call('PUT', '/api/library/systems/talent/books/x', { content: 'x' }, actor)).status, 403)
      assert.equal((await call('DELETE', '/api/library/systems/talent/books/overview.md', undefined, actor)).status, 403)
    }
    assert.deepEqual((await call('GET', '/api/library/systems', undefined, MEMBER)).body, [])
    assert.equal((await call('GET', '/api/library/systems/talent', undefined, MEMBER)).status, 404)
    assert.throws(() => core.services.scriptorium.systems.writeBook('talent', 'x.md', { content: 'x' }, AGENT), /owner/)
    assert.equal((await call('PUT', '/api/library/systems/talent/books/.hidden', { content: 'x' })).status, 400)
    assert.equal((await call('PUT', '/api/library/systems/talent/books/system.yaml', { content: 'x' })).status, 400)
    const types = core.scroll.query({ limit: 500 }).map((e: any) => e.type)
    for (const t of ['library.system.created', 'library.system.saved', 'library.book.created', 'library.book.written', 'library.book.removed']) assert.ok(types.includes(t), `no Scroll line ${t}`)
  })

  it('takes a shelf down into the trash and leaves its sources alone', async () => {
    const r = await call('DELETE', '/api/library/systems/talent')
    assert.equal(r.status, 200)
    assert.ok(!existsSync(join(dataDir, 'library', 'systems', 'talent')))
    assert.ok(readdirSync(join(dataDir, 'library', 'systems', '.trash')).some((n) => n.startsWith('talent-')))
    assert.ok(existsSync(join(talentDir, 'docs', 'ops.md')))
    assert.equal(await shelf('system:talent'), undefined)
    const docs = (await call('GET', '/api/library/docs')).body as any[]
    const ops = docs.find((d) => d.title === 'Operations')
    assert.equal(ops.system, undefined, 'the project holds its file again')
    assert.deepEqual((await call('GET', '/api/library/commands?system=talent')).body, [])
  })
})
