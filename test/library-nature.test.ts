// A book's nature: living (kept current) or record (stands as written). The rules, their order, the owner's word through
// the route, and what a record changes: never stale, never lifted into commands, never proposed, last on its shelf.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { natureOf } from '../server/scriptorium/nature.ts'

describe('natureOf: the rules, first that speaks wins', () => {
  const n = (path: string, more: Partial<Parameters<typeof natureOf>[0]> = {}) => natureOf({ path, ...more }, '/home/me')
  it('1. the owner’s word, by file name, shown path or glob, beats everything', () => {
    assert.deepEqual(n('docs/briefs/x.md', { owner: { living: ['x.md'] } }), { record: false, why: 'you said so', by: 'owner' })
    assert.equal(n('README.md', { owner: { records: ['README.md'] } }).record, true)
    assert.equal(n('docs/guide.md', { owner: { records: ['docs/*.md'] } }).record, true)
    assert.equal(n('guide.md', { owner: { records: ['~/talent/docs/guide.md'] }, aliases: ['/home/me/talent/docs/guide.md'] }).record, true)
    assert.equal(n('docs/a.md', { owner: { records: ['docs/*.md'], living: ['a.md'] } }).record, false, 'an exact name beats a glob')
    assert.equal(n('docs/a.md', { meta: { nature: 'living' }, owner: { records: ['a.md'] } }).record, true, 'the owner beats the book')
  })
  it('2. the book’s own word', () => {
    assert.equal(n('docs/briefs/x.md', { meta: { nature: 'living' } }).record, false)
    assert.equal(n('guide.md', { meta: { record: true } }).record, true)
    assert.equal(n('guide.md', { meta: { record: 'no' } }).record, false)
    assert.equal(n('guide.md', { meta: { living: false } }).record, true)
    assert.equal(n('README.md', { meta: { status: 'superseded' } }).record, true, 'a README that says it is superseded')
    for (const s of ['archived', 'historical', 'done', 'final']) assert.equal(n('guide.md', { meta: { status: s } }).record, true, s)
    assert.equal(n('guide.md', { meta: { status: 'draft' } }).record, false)
  })
  it('3. where it stands', () => {
    for (const d of ['briefs', 'prompts', 'handoffs', 'reports', 'reviews', 'audits', 'plans', 'plan', 'errands', 'deltas', 'proposals', 'rfcs', 'rfc', 'adr', 'adrs', 'decisions', 'postmortems', 'retros', 'meetings', 'minutes', 'archive', 'archived', 'history', 'changelogs', 'logs', 'journal', 'sessions', 'transcripts']) {
      assert.equal(n(`docs/${d}/thing.md`).record, true, d)
    }
    assert.equal(n('docs/briefs/x.md').why, 'it stands in a briefs folder')
    assert.equal(n('.project/BRIEF.md').record, true)
    assert.equal(n('.project/specs/api.md').record, false, 'a spec is living')
    assert.equal(n('.project/specs/deltas/d1.md').record, true, 'a spec delta is a record')
    assert.equal(n('.project/remembrance/x.md').record, false)
    assert.equal(n('a.jsonl', { source: 'transcript' }).record, true)
    assert.equal(n('docs/guide.md').record, false)
    assert.equal(n('docs/briefs/README.md').record, false, 'a README is living wherever it stands')
    assert.equal(n('docs/briefs/settings.yaml').record, false, 'a config file is living')
    assert.equal(n('.tmux.conf').record, false)
    assert.equal(n('logs/x.conf', { config: true }).record, false)
  })
  it('4. its name', () => {
    for (const f of ['CHANGELOG.md', 'history.txt', 'Status.md', 'TODO', 'roadmap.md', 'NOTES.md', 'plan.md']) assert.equal(n(f).record, true, f)
    for (const f of ['launch-brief.md', 'x-prompt.md', 'a-handoff.md', 'q3-report.md', 'code-review.md', 'sec-audit.md', 'move-plan.md', 'api-proposal.md', 'outage-postmortem.md', 'team-retro.md', 'call-notes.md', 'deploy-log.md', 'gpu-switchover.md', 'db-migration.md']) {
      assert.equal(n(`docs/${f}`).record, true, f)
    }
    assert.equal(n('2026-12-20-upgrade.md').record, true)
    assert.equal(n('20261220-upgrade.md').record, true)
    assert.equal(n('docs/briefing-guide.md').record, false)
    assert.equal(n('docs/planning.md').record, false)
  })
  it('5. its title', () => {
    assert.equal(n('x.md', { title: 'Brief: the library' }).record, true)
    assert.equal(n('x.md', { title: 'Handoff, part A' }).record, true)
    assert.equal(n('x.md', { title: 'The library, reviewed (2026-12-17)' }).record, true)
    assert.equal(n('x.md', { title: 'Planning a deploy' }).record, false)
    assert.equal(n('x.md', { title: 'How to restart Talent' }).record, false)
  })
  it('6. its front matter', () => {
    assert.equal(n('x.md', { meta: { date: '2026-01-02' } }).record, true)
    assert.equal(n('x.md', { meta: { date: '2026-01-02', updated: '2026-12-01' } }).record, false)
    assert.equal(n('x.md', { meta: { type: 'Report' } }).record, true)
    assert.equal(n('x.md', { meta: { kind: 'adr' } }).record, true)
    assert.equal(n('x.md', { meta: { kind: 'note' } }).record, false)
  })
  it('7. otherwise living, and the order holds', () => {
    assert.deepEqual(n('docs/guide.md'), { record: false, why: 'it describes how things are now', by: 'default' })
    assert.equal(n('docs/briefs/x.md', { title: 'How it works' }).by, 'place', 'place before title')
    assert.equal(n('docs/x-brief.md', { meta: { date: '2026-01-01' } }).by, 'name', 'name before front matter')
  })
})

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-nature-test-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const repo = join(fakeHome, 'talent')
const loose = join(rootTmp, 'loose')
const other = join(rootTmp, 'other')
for (const d of [dataDir, join(repo, 'docs', 'briefs'), join(repo, 'docs', 'handoffs'), loose, join(other, 'docs')]) mkdirSync(d, { recursive: true })

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString()
const commitAt = (file: string, text: string, when: string) => {
  writeFileSync(join(repo, file), text)
  execFileSync('git', ['-C', repo, 'add', '.'], { env })
  execFileSync('git', ['-C', repo, 'commit', '-qm', `touch ${file}`], { env: { ...env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } })
}
execFileSync('git', ['init', '-q', repo], { env })
commitAt('README.md', '# Talent\n\nTalent runs the agent sessions.\n', day(60))
commitAt('docs/guide.md', '# Guide\n\nTo restart Talent:\n\n```sh\nsystemctl --user restart talent\n```\n', day(60))
commitAt('docs/briefs/2026-11-01-sessions.md', '# Brief: sessions\n\nWhy we built it. To wipe the old cache back then:\n\n```sh\nrm -rf ~/talent/old-cache\n```\n', day(60))
commitAt('docs/briefs/2026-12-01-queue.md', '# Brief: the queue\n\nA later brief.\n', day(59))
commitAt('docs/handoffs/overview.md', '---\nstatus: superseded\n---\n# Overview of the old design\n\nHow it once was.\n', day(58))
for (let i = 0; i < 11; i++) commitAt(`src${i}.ts`, `x${i}\n`, day(40 - i))
writeFileSync(join(loose, 'launch-plan.md'), '---\nversion: 1\n---\n# Launch\n\nThe plan.\n')
writeFileSync(join(loose, 'ops.md'), '---\nversion: 1\n---\n# Ops\n\nHow it runs.\n')
writeFileSync(join(other, 'docs', 'guide.md'), '# Other guide\n\nNot on any shelf.\n')
writeFileSync(join(dataDir, 'library.yaml'), [
  `- source: config\n  scope: Loose\n  path: ${join(loose, 'launch-plan.md')}\n  version: '2'`,
  `- source: config\n  scope: Loose\n  path: ${join(loose, 'ops.md')}\n  version: '2'`,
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

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', async (c, next) => {
  const as = c.req.header('x-test-actor')
  if (as) { c.set('actor', JSON.parse(as)); return next() }
  return requireActor(c, next)
})
const core = makeCore(app)
core.services.ladder = { list: () => [{ id: 'other', name: 'Other', path: other }] }
register(core)
after(() => { process.env.HOME = origHome; rmSync(rootTmp, { recursive: true, force: true }) })

const MEMBER = { kind: 'you', id: 'cait', name: 'Cait', role: 'member' }
const call = async (method: string, path: string, body?: unknown, actor?: unknown) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (actor) headers['x-test-actor'] = JSON.stringify(actor)
  const r = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: r.status, body: json, text }
}
const shelfBooks = async (id: string) => (await call('GET', `/api/library/systems/${id}`)).body.books as any[]
const byTitle = async (id: string, title: string) => (await shelfBooks(id)).find((b) => b.title === title)

describe('Scriptorium: records and living books on a shelf', () => {
  it('marks each book, stands living books first and records after, newest first', async () => {
    assert.equal((await call('POST', '/api/library/systems', {
      title: 'Talent', kind: 'service', repo: '~/talent', sources: [{ path: '~/talent/README.md' }, { path: '~/talent/docs' }],
    })).status, 201)
    await call('PUT', '/api/library/systems/talent/books/overview', { content: '# Talent overview\n\nWhat it is.\n' })
    const books = await shelfBooks('talent')
    assert.deepEqual(books.map((b) => [b.title, b.record]), [
      ['Talent overview', false], ['Guide', false], ['Talent', false],
      // records, newest first: a dated name gives its date, otherwise the file's own time (here: just checked out)
      ['Overview of the old design', true], ['Brief: the queue', true], ['Brief: sessions', true],
    ])
    const stacks = (await call('GET', '/api/library/stacks')).body
    const onShelf = stacks.wings.find((w: any) => w.id === 'systems').shelves.find((s: any) => s.id === 'system:talent').books
    assert.equal(onShelf.find((b: any) => b.title === 'Brief: sessions').record, true, 'record rides on stacks books too')
    const brief = onShelf.find((b: any) => b.title === 'Brief: sessions')
    const doc = (await call('GET', `/api/library/docs/${encodeURIComponent(brief.id)}`)).body
    assert.equal(doc.record, true)
    assert.equal(doc.natureWhy, 'it stands in a briefs folder')
    const guide = (await call('GET', `/api/library/docs/${encodeURIComponent(onShelf.find((b: any) => b.title === 'Guide').id)}`)).body
    assert.equal(guide.record, false)
    assert.equal(guide.natureWhy, 'it describes how things are now')
  })

  it('never lifts a record’s shell blocks into commands', async () => {
    const cmds = (await call('GET', '/api/library/commands?system=talent')).body as any[]
    assert.ok(cmds.some((c) => c.run === 'systemctl --user restart talent'), 'the guide’s command is kept')
    assert.ok(!cmds.some((c) => /old-cache/.test(c.run)), 'the brief’s command is not')
  })

  it('a record is never stale, by the Librarian’s note or the version rule', async () => {
    const svc = core.services.scriptorium.systems
    const brief = await byTitle('talent', 'Brief: sessions')
    const guide = await byTitle('talent', 'Guide')
    svc.setHealth('talent', { state: 'behind', notes: [{ kind: 'stale', text: 'x', doc: brief.id }, { kind: 'stale', text: 'y', doc: guide.id }] })
    assert.equal((await byTitle('talent', 'Brief: sessions')).stale, undefined)
    assert.equal((await byTitle('talent', 'Guide')).stale, true)
    svc.setHealth('talent', { state: 'kept', notes: [] })
    const loose = (await call('GET', '/api/library/stacks')).body.wings.find((w: any) => w.id === 'systems').shelves.find((s: any) => s.id === 'system:loose').books
    assert.equal(loose.find((b: any) => b.title === 'Ops').stale, true, 'a living book with the wrong version is stale')
    const plan = loose.find((b: any) => b.title === 'Launch')
    assert.equal(plan.record, true)
    assert.equal(plan.stale, undefined, 'a record with the wrong version is not')
  })

  it('the Librarian’s round: records are never behind, never proposed, and an overview that is a record does not count', async () => {
    const keeper = core.services.scriptorium.keeper
    const r = await keeper.round()
    const notes = r.systems.find((s: any) => s.id === 'talent').health.notes
    const stale = notes.filter((n: any) => n.kind === 'stale')
    assert.ok(stale.some((n: any) => /^Guide fell behind|^guide\.md fell behind/.test(n.text)), JSON.stringify(notes))
    assert.ok(stale.some((n: any) => /README/.test(n.text)), JSON.stringify(notes))
    assert.ok(!stale.some((n: any) => /brief|sessions|queue|old design|overview\.md/i.test(n.text)), JSON.stringify(stale))
    // Take the hub-kept overview away: the superseded "overview" under handoffs is a record and does not count.
    await call('DELETE', '/api/library/systems/talent/books/overview.md')
    await call('PUT', '/api/library/systems/talent', { sources: [{ path: '~/talent/docs/handoffs' }] })
    const r2 = await keeper.round()
    assert.ok(r2.systems.find((s: any) => s.id === 'talent').health.notes.some((n: any) => n.kind === 'no-overview'))
    await call('PUT', '/api/library/systems/talent', { sources: [{ path: '~/talent/README.md' }, { path: '~/talent/docs' }] })
    // A record the owner keeps on the hub, behind its code, is not proposed for a rewrite even with a model answering.
    await call('PUT', '/api/library/systems/talent/books/2026-01-01-rollout', { content: '# Rollout\n\nWhat we did.\n' })
    execFileSync('touch', ['-d', '2020-01-01', join(dataDir, 'library', 'systems', 'talent', '2026-01-01-rollout.md')])
    const before = core.choir
    core.choir = { ...core.choir, complete: async () => ({ text: '# Rewritten\n\nby the model.', usage: { in: 1, out: 1 }, model: 'local-test' }) }
    try { await keeper.round({ write: true }) } finally { core.choir = before }
    assert.ok(!keeper.proposals().some((p: any) => p.book === '2026-01-01-rollout.md'), 'no proposal for a record')
    assert.match(readFileSync(join(dataDir, 'library', 'systems', 'talent', '2026-01-01-rollout.md'), 'utf8'), /What we did/)
  })

  it('the briefing lists records in one closing line, without excerpts', async () => {
    const text = (await call('GET', '/api/library/systems/talent/briefing')).text
    const line = text.split('\n').find((l) => l.startsWith('Records, as written:'))!
    assert.ok(line, text)
    assert.match(line, /Brief: sessions \(`[^`]+`\)/)
    assert.match(line, /Brief: the queue/)
    assert.ok(!/Why we built it/.test(text), 'no excerpt of a record')
    assert.ok(/\*\*Guide\*\*/.test(text), 'living books keep their entries')
    assert.ok(text.indexOf('**Guide**') < text.indexOf('Records, as written:'))
  })

  it('the owner’s word through the route: record, living, and taken back', async () => {
    const guide = await byTitle('talent', 'Guide')
    const brief = await byTitle('talent', 'Brief: sessions')
    const id = (b: any) => encodeURIComponent(b.id)
    assert.equal((await call('PUT', `/api/library/docs/${id(guide)}/nature`, { record: true }, MEMBER)).status, 403)
    assert.equal((await call('PUT', `/api/library/docs/${id(guide)}/nature`, { record: 'yes' })).status, 400)
    assert.equal((await call('PUT', `/api/library/docs/${id(guide)}/nature`, {})).status, 400)
    const res = await call('PUT', `/api/library/docs/${id(guide)}/nature`, { record: true })
    assert.equal(res.status, 200)
    assert.deepEqual([res.body.record, res.body.why, res.body.doc.record], [true, 'you said so', true])
    const yaml = readFileSync(join(dataDir, 'library', 'systems', 'talent', 'system.yaml'), 'utf8')
    assert.match(yaml, /records:\n\s*- ~\/talent\/docs\/guide\.md/)
    assert.ok(!(await call('GET', '/api/library/commands?system=talent')).body.some((c: any) => c.run === 'systemctl --user restart talent'), 'its commands leave with it')
    const res2 = await call('PUT', `/api/library/docs/${id(brief)}/nature`, { record: false })
    assert.equal(res2.body.record, false)
    assert.ok((await call('GET', '/api/library/commands?system=talent')).body.some((c: any) => /old-cache/.test(c.run)), 'a brief made living gives its commands')
    const card = (await call('GET', '/api/library/systems/talent')).body.system
    assert.deepEqual([card.records, card.living], [['~/talent/docs/guide.md'], ['~/talent/docs/briefs/2026-11-01-sessions.md']])
    const back = await call('PUT', `/api/library/docs/${id(guide)}/nature`, { record: null })
    assert.deepEqual([back.body.record, back.body.why], [false, 'it describes how things are now'])
    assert.equal((await call('GET', '/api/library/systems/talent')).body.system.records, undefined)
    const types = core.scroll.query({ limit: 500 }).map((e: any) => e.type)
    assert.ok(types.includes('library.book.nature'))
    // A document on no system shelf has no nature to set.
    const project = (await call('GET', '/api/library/stacks')).body.wings.flatMap((w: any) => w.shelves).flatMap((s: any) => s.books).find((b: any) => b.title === 'Other guide')
    assert.ok(project, 'the project doc is indexed')
    assert.equal((await call('PUT', `/api/library/docs/${encodeURIComponent(project.id)}/nature`, { record: true })).status, 400)
    assert.equal((await call('PUT', '/api/library/docs/nope/nature', { record: true })).status, 404)
  })

  it('whereis puts living documents before records', async () => {
    const tool = core.tools.get('lector.whereis')!
    const docs = await tool.handler({ component: 'talent' }, { actor: { kind: 'you', id: 'dev', role: 'owner' } } as any) as any[]
    const ranks = docs.map((d: any) => (d.source === 'transcript' ? 2 : d.record ? 1 : 0))
    assert.deepEqual(ranks, [...ranks].sort((a: number, b: number) => a - b), JSON.stringify(docs.map((d: any) => [d.title, d.record])))
    assert.ok(ranks.includes(1) && ranks.includes(0))
  })
})
