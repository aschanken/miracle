// The Librarian's upkeep (part B of docs/briefs/library-reference.md), against a small in-memory stand-in for the
// systems service and a fake command runner, so nothing depends on this machine having systemd, lsblk or tailscale.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import type { Actor, LibCommand, LibHealth, LibSystem, LibSystemView } from '../shared/types.ts'

const root = mkdtempSync(join(tmpdir(), 'mir-keeper-'))
const dataDir = join(root, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.MIRACLE_OWNER = 'ash'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { registerKeeper } = await import('../server/scriptorium/keeper.ts')
const { execRunner } = await import('../server/scriptorium/survey.ts')
const { register: registerVigil } = await import('../server/vigil/index.ts')
type SystemsService = import('../server/scriptorium/systems.ts').SystemsService
type RunResult = import('../server/scriptorium/survey.ts').RunResult

const app = new Hono()
app.onError((e, c) => c.json({ error: e.message }, (e instanceof ToolError ? e.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)

// ── a stand-in for part A's systems service ─────────────────────────────────
const shelvesDir = join(dataDir, 'library', 'systems')
const manifests = new Map<string, LibSystem>()
const meta = new Map<string, { title: string; keeper: 'librarian' | 'you'; generated?: string }>()
const healths = new Map<string, LibHealth>()
const writes: { system: string; book: string; keeper?: string; by: string }[] = []
const view = (s: LibSystem): LibSystemView => ({ ...s, books: 0, words: 0, commandCount: s.commands.length, health: healths.get(s.id) ?? { state: 'unread', notes: [] } })
const systems: SystemsService = {
  list: () => [...manifests.values()].map(view),
  get: (id) => (manifests.has(id) ? view(manifests.get(id)!) : undefined),
  save: (input) => {
    const id = input.id ?? input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const s: LibSystem = { id, title: input.title, summary: input.summary ?? '', kind: input.kind ?? 'concept', facts: input.facts ?? [], sources: input.sources ?? [], commands: input.commands ?? [], ...(input.unit ? { unit: input.unit } : {}), ...(input.repo ? { repo: input.repo } : {}), ...(input.order !== undefined ? { order: input.order } : {}) }
    manifests.set(id, s)
    mkdirSync(join(shelvesDir, id), { recursive: true })
    writeFileSync(join(shelvesDir, id, 'system.yaml'), JSON.stringify(s))
    return view(s)
  },
  remove: (id) => { manifests.delete(id) },
  dir: (id) => join(shelvesDir, id),
  readBook: (system, book) => {
    const f = join(shelvesDir, system, book)
    if (!existsSync(f)) return undefined
    const m = meta.get(`${system}/${book}`) ?? { title: book, keeper: 'you' as const }
    return { ...m, content: readFileSync(f, 'utf8') }
  },
  writeBook: (system, book, input, actor) => {
    mkdirSync(join(shelvesDir, system), { recursive: true })
    const f = join(shelvesDir, system, book)
    const created = !existsSync(f)
    writeFileSync(f, input.content)
    meta.set(`${system}/${book}`, { title: input.title ?? book, keeper: input.keeper ?? 'you', generated: input.generated })
    writes.push({ system, book, keeper: input.keeper, by: actor.id })
    return { doc: `system-${system}-${book}`, created }
  },
  removeBook: () => {},
  commands: (_q, system) => [...manifests.values()].filter((s) => !system || s.id === system).flatMap((s) => s.commands.map((c, i): LibCommand => ({ ...c, id: `${s.id}:${i}`, system: s.id, systemTitle: s.title, from: 'card' }))),
  briefing: () => '',
  setHealth: (id, h) => { healths.set(id, h) },
  prefs: () => ({ wings: {} }),
  setPrefs: (_a, p) => p,
}

// ── a fake machine ──────────────────────────────────────────────────────────
type Handler = (cmd: string, args: string[]) => RunResult | undefined
const machine: { handler: Handler } = { handler: () => undefined }
const runner = async (cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }): Promise<RunResult> => {
  if (cmd === 'git') return execRunner(cmd, args, opts)
  return machine.handler(cmd, args) ?? { ok: false, out: '', missing: true }
}
const unitDir = join(homedir(), '.config', 'systemd', 'user')
const svcDir = join(root, 'seraph')
mkdirSync(join(svcDir, 'docs'), { recursive: true })
writeFileSync(join(svcDir, 'README.md'), '# Seraph\n\n![badge](x.svg)\n\nSeraph serves the local model engine and the cloud lanes to every program on this machine.\n\nMore.\n')
writeFileSync(join(svcDir, 'docs', 'lanes.md'), '# Lanes\n')
const services: Record<string, { workdir: string; active: string; pid: number }> = {}
const ports: string[] = []
machine.handler = (cmd, args) => {
  const a = args.join(' ')
  if (cmd === 'systemctl' && a.startsWith('--user list-units')) return { ok: true, out: Object.entries(services).map(([n, s]) => `${n} loaded ${s.active} running ${n} daemon`).join('\n') }
  if (cmd === 'systemctl' && a.includes('show') && a.includes('LoadState')) { const u = args[args.length - 1]; return { ok: true, out: services[u] || services[`${u}.service`] ? 'loaded\n' : 'not-found\n' } }
  if (cmd === 'systemctl' && a.startsWith('--user show')) return { ok: true, out: Object.entries(services).map(([n, s]) => `Id=${n}\nWorkingDirectory=${s.workdir}\nExecStart={ path=/usr/bin/node ; argv[]=/usr/bin/node server.js --token=abcdefsecret ; ignore_errors=no ; start_time=[n/a] }\nFragmentPath=${join(unitDir, n)}\nMainPID=${s.pid}`).join('\n\n') }
  if (cmd === 'ss') return { ok: true, out: ports.join('\n') }
  return undefined
}

// The person's own files, as the survey and the machine shelf see them (D3): empty until a test puts something there.
const fakeHome = join(root, 'fake-home')
const fakeFiles = new Map<string, string>()
const fakeDirs = new Map<string, string[]>()
const keeper = registerKeeper(core, { systems, run: runner, read: (p) => fakeFiles.get(p), list: (d) => fakeDirs.get(d), home: fakeHome, user: 'ash', platform: 'linux', boot: false })
// Discovery would otherwise look in this machine's real ~/workspace and ~ (D2); the lookIn test sets its own.
core.settings.set('scriptorium.lookIn', '', { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' })
// The Vigil registers after the library, as it does at boot: it picks up the office the keeper left for it.
const vigil = registerVigil(core, { timer: false })
const owner: Actor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' }
const member: Actor = { kind: 'you', id: 'bea', name: 'Bea', role: 'member' }
const agent: Actor = { kind: 'agent', id: 'tok_1', name: 'pi' }
const call = async (method: string, path: string, body?: unknown) => { const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any } }

test('a survey with every command absent still writes a page, and makes the machine shelf', async () => {
  const r = await keeper.survey()
  assert.deepEqual(r.changed, [])
  const book = systems.readBook('machine', 'survey.md')!
  assert.ok(book, 'survey.md written')
  assert.equal(book.keeper, 'librarian')
  assert.match(book.content, /## Not seen/)
  assert.match(book.content, /`lsblk` is not installed/)
  assert.match(book.content, /`tailscale` is not installed/)
  const m = systems.get('machine')!
  assert.equal(m.kind, 'machine'); assert.equal(m.title, 'This machine'); assert.equal(m.order, 0)
  const n = writes.length
  await keeper.survey()
  assert.equal(writes.length, n, 'an unchanged machine does not rewrite the page')
})

test('the survey says in sentences what changed, and keeps secrets out', async () => {
  services['seraph.service'] = { workdir: svcDir, active: 'active', pid: 4242 }
  ports.push('LISTEN 0 511 127.0.0.1:6226 0.0.0.0:* users:(("node",pid=4242,fd=20))')
  const r = await keeper.survey()
  assert.ok(r.changed.includes('A new service appeared: seraph.service.'), r.changed.join(' | '))
  assert.ok(r.changed.some((c) => /^Port 6226 is now listening \(seraph\.service\)\.$/.test(c)), r.changed.join(' | '))
  const page = systems.readBook('machine', 'survey.md')!.content
  assert.match(page, /`seraph.service`/)
  assert.doesNotMatch(page, /abcdefsecret/)
  services['seraph.service'].active = 'failed'
  const again = await keeper.survey()
  assert.ok(again.changed.includes('seraph.service is no longer running (it is failed).'), again.changed.join(' | '))
})

test('discovery offers a documented service, a project and a library.yaml scope; skips dismissed and shelved', async () => {
  const projDir = join(root, 'talent'); mkdirSync(projDir, { recursive: true })
  writeFileSync(join(projDir, 'README.md'), '# Talent\n\nTalent decides where a note belongs.\n')
  const oldDir = join(root, 'archived'); mkdirSync(oldDir, { recursive: true }); writeFileSync(join(oldDir, 'README.md'), '# Old\n\nAn old thing nobody runs.\n')
  core.services.ladder = { list: () => [{ id: 'talent', name: 'Talent', path: projDir, status: 'active' }, { id: 'old', name: 'Old', path: oldDir, status: 'archived' }] }
  const routerDir = join(root, 'router'); mkdirSync(routerDir, { recursive: true }); writeFileSync(join(routerDir, 'guide.md'), '# Guide\n')
  writeFileSync(join(dataDir, 'library.yaml'), `- source: component\n  scope: Edge Router\n  path: ${routerDir}\n`)
  const list = (await call('GET', '/api/library/suggestions')).json
  const ids = list.map((s: any) => s.id).sort()
  assert.deepEqual(ids, ['edge-router', 'seraph', 'talent'])
  const s = list.find((x: any) => x.id === 'seraph')
  assert.equal(s.system.unit, 'seraph.service')
  assert.equal(s.system.kind, 'service')
  assert.equal(s.system.summary, 'Seraph serves the local model engine and the cloud lanes to every program on this machine.')
  assert.ok(s.system.sources.some((x: any) => x.path.endsWith('README.md')))
  assert.ok(s.system.sources.some((x: any) => x.path.endsWith('docs')))
  assert.ok(s.system.facts.some((f: any) => f.kind === 'port' && f.value === '127.0.0.1:6226'))
  assert.deepEqual(s.system.commands.map((c: any) => c.run), ['systemctl --user status seraph.service', 'systemctl --user restart seraph.service', 'journalctl --user -u seraph.service -n 100 --no-pager'])
  assert.equal(s.docs, 2)

  assert.equal((await call('POST', '/api/library/suggestions/edge-router/dismiss')).status, 200)
  const acc = await call('POST', '/api/library/suggestions/talent/accept', { system: { title: 'Talent, the sorter' } })
  assert.equal(acc.status, 201)
  assert.equal(acc.json.system.title, 'Talent, the sorter')
  assert.ok(healths.get('talent'), 'checked as soon as it is shelved')
  const after = (await call('GET', '/api/library/suggestions')).json.map((x: any) => x.id)
  assert.deepEqual(after, ['seraph'])
  core.services.ladder = undefined
})

test('a round leaves each kind of note, and says behind, thin or kept', async () => {
  await keeper.round() // tells what the earlier surveys saw changing
  manifests.clear(); healths.clear()
  systems.save({ id: 'gone', title: 'Gone', kind: 'tool', sources: [{ path: join(root, 'nowhere.md') }], facts: [], commands: [], summary: '' }, owner)
  systems.save({ id: 'quiet', title: 'Quiet', kind: 'service', unit: 'quiet.service', sources: [], facts: [], commands: [], summary: '' }, owner)
  systems.save({ id: 'ghost', title: 'Ghost', kind: 'service', unit: 'ghost.service', sources: [{ path: join(svcDir, 'README.md') }], facts: [], commands: [{ label: 'Restart', run: 'systemctl --user restart ghost.service' }], summary: '' }, owner)
  systems.save({ id: 'seraph', title: 'Seraph', kind: 'service', unit: 'seraph.service', sources: [{ path: join(svcDir, 'README.md') }], facts: [], commands: [{ label: 'Status', run: 'systemctl --user status seraph.service' }], summary: '' }, owner)
  services['seraph.service'].active = 'active'
  await keeper.survey() // "seraph.service is running again." waits for this round
  const r = await keeper.round()
  const by = Object.fromEntries(r.systems.map((s) => [s.id, s.health]))
  const kinds = (id: string) => by[id].notes.map((n) => n.kind).sort()
  assert.deepEqual(kinds('gone'), ['missing-source', 'no-overview'])
  assert.equal(by.gone.state, 'behind')
  assert.deepEqual(kinds('quiet'), ['no-commands', 'no-overview'])
  assert.equal(by.quiet.state, 'thin')
  assert.deepEqual(kinds('ghost'), ['dead-command'])
  assert.equal(by.ghost.state, 'behind')
  assert.deepEqual(kinds('seraph'), ['changed'])
  assert.equal(by.seraph.notes[0].text, 'seraph.service is running again.')
  assert.equal(r.model, false)
  assert.match(r.did[0], /^Checked 5 shelves: 2 kept, 1 thin, 2 behind\.$/)
  assert.deepEqual(keeper.lastRound(), r)
  assert.deepEqual((await call('GET', '/api/library/rounds')).json, r)
  const again = await keeper.round()
  assert.equal(again.systems.find((s) => s.id === 'seraph')!.health.state, 'kept', 'a change is told once')
})

test('a book falls behind its repository by the stale rule', async () => {
  const repo = join(root, 'repo'); mkdirSync(repo)
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  const commitAt = (file: string, when: string) => { writeFileSync(join(repo, file), `${file} ${Math.random()}\n`); git('add', '.'); execFileSync('git', ['-C', repo, 'commit', '-qm', `touch ${file}`], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } }) }
  git('init', '-q')
  const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString()
  commitAt('README.md', day(60))
  commitAt('GUIDE.md', day(5))
  for (let i = 0; i < 4; i++) commitAt(`code${i}.ts`, day(40 - i))  // older than 30 days, 4 code commits since: stale
  for (let i = 0; i < 2; i++) commitAt(`docs-only-${i}.md`, day(3))  // documents do not count
  manifests.clear(); healths.clear()
  systems.save({ id: 'repo', title: 'Repo', kind: 'tool', repo, sources: [{ path: join(repo, 'README.md') }, { path: join(repo, 'GUIDE.md') }], facts: [], commands: [], summary: '' }, owner)
  const r = await keeper.round()
  const notes = r.systems[0].health.notes
  const stale = notes.filter((n) => n.kind === 'stale')
  assert.equal(stale.length, 1, JSON.stringify(notes))
  assert.match(stale[0].text, /^README\.md fell behind: 4 commits to the code since it last changed 60 days ago/)
  assert.equal(r.systems[0].health.state, 'behind')
  // Ten code commits behind is stale however young the book is.
  for (let i = 0; i < 10; i++) commitAt(`more${i}.ts`, day(1))
  const r2 = await keeper.round()
  assert.equal(r2.systems[0].health.notes.filter((n) => n.kind === 'stale').length, 2)
})

test('with a model it writes the overview it keeps, and proposes changes to the books you keep', async () => {
  manifests.clear(); healths.clear()
  const repo = join(root, 'repo')
  systems.save({ id: 'repo', title: 'Repo', kind: 'tool', repo, sources: [], facts: [], commands: [], summary: '' }, owner)
  systems.writeBook('repo', 'runbook.md', { title: 'Notes', content: '# Notes\nold', keeper: 'you' }, owner)
  execFileSync('touch', ['-d', '2020-01-01', join(shelvesDir, 'repo', 'runbook.md')])
  const prompts: string[] = []
  core.choir = { ...core.choir, complete: async (o) => { prompts.push(o.messages.map((m) => m.content).join('\n')); assert.equal(o.lane, 'vigil'); return { text: '# Repo\n\nWritten by the model.', usage: { in: 1, out: 1 }, model: 'local-test' } } }
  const r = await keeper.round({ write: true })
  assert.equal(r.model, true)
  assert.equal(systems.readBook('repo', 'overview.md')!.keeper, 'librarian')
  assert.ok(r.did.some((d) => /Wrote an overview for Repo/.test(d)))
  assert.match(prompts[0], /<readme>|<card>/)
  const p = keeper.proposals()
  assert.equal(p.length, 1)
  assert.equal(p[0].by, 'librarian'); assert.equal(p[0].book, 'runbook.md'); assert.equal(p[0].current, '# Notes\nold')
  assert.equal(systems.readBook('repo', 'runbook.md')!.content, '# Notes\nold', 'your book is not touched')
  await keeper.round({ write: true })
  assert.equal(keeper.proposals().length, 1, 'not proposed twice')
  keeper.decline(p[0].id, owner)
  core.choir = { ...core.choir, complete: async () => { throw new Error('Seraph is not registered') } }
})

test('proposals: an agent proposes, a member cannot accept, an owner accepts and the book is written', async () => {
  const p = await core.tools.call('library.propose', { system: 'repo', book: 'install', content: '# Install\nnpm i', why: 'Nothing said how to install it.' }, { actor: agent }) as any
  assert.equal(p.by, 'tok_1'); assert.equal(p.book, 'install.md'); assert.equal(p.kind, 'write')
  assert.throws(() => keeper.accept(p.id, member), /Only an owner/)
  const res = (await call('POST', `/api/library/proposals/${p.id}/accept`)).json
  assert.equal(res.doc, 'system-repo-install.md')
  assert.equal(systems.readBook('repo', 'install.md')!.content, '# Install\nnpm i')
  assert.equal(systems.readBook('repo', 'install.md')!.keeper, 'you')
  assert.equal(writes.at(-1)!.by, 'ash')
  const rep = await core.tools.call('library.report', { system: 'repo', why: 'The port in the README is wrong.' }, { actor: agent }) as any
  assert.equal(rep.kind, 'report')
  assert.ok(healths.get('repo')!.notes.some((n) => n.kind === 'reported' && n.text === 'The port in the README is wrong.'))
  assert.equal((await call('GET', '/api/library/proposals')).json.length, 1)
  assert.throws(() => keeper.propose({ system: 'nope', why: 'x', kind: 'report' }, agent), /no shelf/)
  assert.throws(() => keeper.propose({ system: 'repo', book: 'x.md', why: 'x' }, agent), /needs a book and its content/)
})

test('the Vigil office raises one finding a shelf while it is behind and closes it once kept', async () => {
  manifests.clear(); healths.clear()
  const missing = join(root, 'later.md')
  systems.save({ id: 'later', title: 'Later', kind: 'tool', sources: [{ path: missing }], facts: [], commands: [], summary: '' }, owner)
  writeFileSync(join(shelvesDir, 'later', 'overview.md'), '# Later\n')
  assert.ok((await vigil.view()).offices.some((o) => o.id === 'library'), 'the office registered from outside the Vigil')
  const open = () => vigil.findings().filter((f) => f.office === 'library')
  await vigil.run('library', true)
  await vigil.run('library', true)
  assert.equal(open().length, 1)
  assert.equal(open()[0].kind, 'docs')
  assert.match(open()[0].body, /later\.md is named as a source but is not there/)
  writeFileSync(missing, '# Later\n')
  const viaRoute = (await call('POST', '/api/library/rounds', {})).json
  assert.equal(viaRoute.systems[0].health.state, 'kept')
  assert.equal(open().length, 0)
})

// ── D2 · shelves from folders ───────────────────────────────────────────────
test('lookIn: documented checkouts are offered as tools; worktrees, hidden and bare folders are not; a service folder stays the service', async () => {
  manifests.clear(); healths.clear()
  const work = join(root, 'work')
  const mk = (name: string, opts: { readme?: boolean; git?: 'dir' | string; docs?: boolean }) => {
    const d = join(work, name); mkdirSync(d, { recursive: true })
    if (opts.readme !== false) writeFileSync(join(d, 'README.md'), `# ${name}\n\n${name} is a thing that does its work quietly.\n`)
    if (opts.git === 'dir') mkdirSync(join(d, '.git'), { recursive: true })
    else if (opts.git) writeFileSync(join(d, '.git'), opts.git)
    if (opts.docs) { mkdirSync(join(d, 'docs', 'briefs'), { recursive: true }); writeFileSync(join(d, 'docs', 'guide.md'), '# Guide\n'); writeFileSync(join(d, 'docs', 'briefs', 'b.md'), '# Brief\n') }
    return d
  }
  mk('bicameral', { git: 'dir', docs: true })
  mk('lilbuddy', { git: 'dir' })
  mk('bicameral-wt', { git: `gitdir: ${join(work, 'bicameral')}/.git/worktrees/bicameral-wt\n` })
  mk('notes-only', {})
  mk('docs-folder', { docs: true })
  mk('no-readme', { readme: false, git: 'dir' })
  mk('.hidden', { git: 'dir' })
  mk('node_modules', { git: 'dir' })
  const svc = mk('daemon', { git: 'dir' })
  services['daemon.service'] = { workdir: svc, active: 'active', pid: 5151 }
  await keeper.survey() // fresh facts carry the new service
  core.settings.set('scriptorium.lookIn', `${work}\n${join(root, 'nowhere')}`, owner)
  const list = (await call('GET', '/api/library/suggestions')).json as any[]
  const byId = Object.fromEntries(list.map((s) => [s.id, s]))
  for (const id of ['bicameral', 'lilbuddy', 'docs-folder']) assert.ok(byId[id], `${id} offered: ${list.map((s) => s.id).join(', ')}`)
  for (const id of ['bicameral-wt', 'notes-only', 'no-readme', 'hidden', 'node-modules']) assert.ok(!byId[id], `${id} not offered`)
  assert.equal(byId.bicameral.system.kind, 'tool')
  assert.equal(byId.bicameral.system.unit, undefined)
  assert.deepEqual(byId.bicameral.system.sources.map((s: any) => s.path), [join(work, 'bicameral', 'README.md'), join(work, 'bicameral', 'docs')])
  assert.equal(byId.bicameral.system.repo, join(work, 'bicameral'))
  assert.equal(byId.bicameral.system.summary, 'bicameral is a thing that does its work quietly.')
  assert.equal(byId.daemon.system.kind, 'service', 'the folder a service runs from is offered once, as the service')
  assert.equal(byId.daemon.system.unit, 'daemon.service')
  assert.equal(list.filter((s) => s.system.facts.some((f: any) => f.value.endsWith('/daemon'))).length, 1)
  delete services['daemon.service']
  core.settings.set('scriptorium.lookIn', '', owner)
})

test('probe: a suggestion for any documented folder, unsaved; 400 for nothing to read', async () => {
  const work = join(root, 'work')
  const r = await call('POST', '/api/library/suggestions/probe', { path: join(work, 'notes-only') })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.id, 'notes-only')
  assert.equal(r.json.system.kind, 'tool')
  assert.deepEqual(r.json.system.sources, [{ path: join(work, 'notes-only', 'README.md'), as: 'docs' }])
  assert.ok(!manifests.has('notes-only'), 'nothing is saved')
  assert.equal((await call('POST', '/api/library/suggestions/probe', { path: join(work, 'no-readme') })).status, 400)
  assert.equal((await call('POST', '/api/library/suggestions/probe', { path: join(root, 'not-there') })).status, 400)
  assert.equal((await call('POST', '/api/library/suggestions/probe', {})).status, 400)
})

// ── D3 · the machine's setup ───────────────────────────────────────────────
test('sshd: the first value read wins, a drop-in included first beats the main file, a Match block is not global', async () => {
  const { sshdSettings } = await import('../server/scriptorium/survey.ts')
  const files: Record<string, string> = {
    '/etc/ssh/sshd_config': 'Include /etc/ssh/sshd_config.d/*.conf\nPort 2222\nPasswordAuthentication yes\nPermitRootLogin no\n#PubkeyAuthentication no\nMatch User guest\n  PasswordAuthentication yes\n  AllowUsers guest\n',
    '/etc/ssh/sshd_config.d/50-cloud-init.conf': 'PasswordAuthentication no\n',
    '/etc/ssh/sshd_config.d/60-mine.conf': 'PasswordAuthentication yes\nAllowUsers ash\n',
  }
  const r = sshdSettings((p) => files[p], (d) => (d === '/etc/ssh/sshd_config.d' ? ['60-mine.conf', '50-cloud-init.conf', 'README'] : undefined))
  const get = (n: string) => r.settings.filter((s) => s.name === n)
  assert.deepEqual(get('PasswordAuthentication'), [{ name: 'PasswordAuthentication', value: 'no', file: '/etc/ssh/sshd_config.d/50-cloud-init.conf' }])
  assert.deepEqual(get('AllowUsers').map((s) => s.value), ['ash'], 'nothing from inside the Match block')
  assert.equal(get('PermitRootLogin')[0].file, '/etc/ssh/sshd_config')
  assert.equal(get('Port')[0].value, '2222')
  assert.equal(get('PubkeyAuthentication').length, 0, 'a commented line is not a setting')
  assert.deepEqual(r.files, ['/etc/ssh/sshd_config', '/etc/ssh/sshd_config.d/50-cloud-init.conf', '/etc/ssh/sshd_config.d/60-mine.conf'])
})

test('the survey tells remote access and the shell without a key; the machine shelf gains config sources once', async () => {
  manifests.clear(); healths.clear()
  const h = fakeHome
  fakeFiles.set('/etc/ssh/sshd_config', 'Include /etc/ssh/sshd_config.d/*.conf\nPasswordAuthentication no\n')
  fakeDirs.set('/etc/ssh/sshd_config.d', [])
  fakeFiles.set(`${h}/.ssh/authorized_keys`, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl ash@laptop\nno-pty ssh-rsa AAAAB3NzaC1yc2E phone\n')
  fakeFiles.set(`${h}/.ssh/config`, 'Host hubpc desk\n  HostName 100.64.0.1\n  User ash\n  IdentityFile ~/.ssh/id_ed25519\nHost *\n  ServerAliveInterval 30\n')
  fakeFiles.set('/etc/passwd', 'root:x:0:0::/root:/bin/bash\nash:x:1000:1000::/home/ash:/usr/bin/zsh\n')
  fakeFiles.set(`${h}/.zshrc`, 'export ZSH="$HOME/.oh-my-zsh"\neval "$(starship init zsh)"\nexport EDITOR=nvim\nexport OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx\n')
  fakeFiles.set(`${h}/.tmux.conf`, "set -g prefix C-b\nset -g prefix C-a\nset -g @plugin 'tmux-plugins/tpm'\n")
  fakeFiles.set(`${h}/.config/wezterm/wezterm.lua`, "config.font = wezterm.font('JetBrains Mono')\nconfig.color_scheme = 'Tokyo Night'\n")
  fakeFiles.set(`${h}/.ssh/id_ed25519`, 'PRIVATE')
  fakeFiles.set('/etc/fstab', 'UUID=abc /mnt/windows ntfs3 defaults 0 0\n')
  fakeDirs.set('/mnt/windows/Users', ['Ash', 'Public', 'Default'])
  fakeFiles.set('/mnt/windows/Users/Ash/.wslconfig', '[wsl2]\nmemory=8GB\n')
  machine.handler = ((prev) => (cmd: string, args: string[]) => {
    if (cmd === 'systemctl' && args[0] === 'show' && args.includes('ssh.service')) return { ok: true, out: 'Id=ssh.service\nActiveState=active\nLoadState=loaded\n\nId=sshd.service\nActiveState=inactive\nLoadState=not-found\n' }
    if (cmd === 'tmux') return { ok: true, out: 'tmux 3.4\n' }
    return prev(cmd, args)
  })(machine.handler)
  await keeper.survey()
  const page = systems.readBook('machine', 'survey.md')!.content
  assert.match(page, /## Remote access/)
  assert.match(page, /The SSH server \(`ssh.service`\) runs, on port 22/)
  assert.match(page, /\| PasswordAuthentication \| no \| `\/etc\/ssh\/sshd_config` \|/)
  assert.match(page, /lets 2 keys log in: “ash@laptop”, “phone”/)
  assert.match(page, /`hubpc` → 100\.64\.0\.1 as ash/)
  assert.doesNotMatch(page, /AAAAC3Nza|AAAAB3Nza|IdentityFile|id_ed25519|sk-proj|Host \*/)
  assert.match(page, /\*\*Login shell:\*\* `\/usr\/bin\/zsh`/)
  assert.match(page, /oh-my-zsh, starship|starship, oh-my-zsh/)
  assert.match(page, /\*\*Editor:\*\* `nvim`/)
  assert.match(page, /version 3\.4, config `~\/\.tmux\.conf`, prefix `C-a`, plugins through tpm/)
  assert.match(page, /font JetBrains Mono, colours Tokyo Night/)

  const paths = () => systems.get('machine')!.sources.map((s) => s.path)
  assert.deepEqual(paths().sort(), [`${h}/.config/wezterm/wezterm.lua`, `${h}/.ssh/config`, `${h}/.tmux.conf`, `${h}/.zshrc`, '/etc/ssh/sshd_config', '/mnt/windows/Users/Ash/.wslconfig'].sort())
  assert.ok(systems.get('machine')!.sources.every((s) => s.as === 'config'))
  // the owner takes one off the card: it stays off; a file that appears later is added once
  const m = systems.get('machine')!
  systems.save({ ...m, sources: m.sources.filter((s) => !s.path.endsWith('.zshrc')) }, owner)
  fakeFiles.set(`${h}/.bashrc`, 'alias ll="ls -la"\n')
  await keeper.survey()
  assert.ok(!paths().some((p) => p.endsWith('.zshrc')), 'removed from the card stays removed')
  assert.ok(paths().includes(`${h}/.bashrc`), 'a new file is added')
  await keeper.survey()
  assert.equal(paths().filter((p) => p.endsWith('.bashrc')).length, 1)
})

test('with a model the Librarian writes its two machine books from redacted files, and again only when they change', async () => {
  const prompts: string[] = []
  core.choir = { ...core.choir, complete: async (o) => { const p = o.messages.map((m) => m.content).join('\n'); prompts.push(p); return { text: /How SSH is set up/.test(p.slice(-900)) ? '# How SSH is set up\n\nKeys only.\n\n```sh\nsudo sshd -t\n```' : '# Shell, terminal and tmux\n\nzsh.', usage: { in: 1, out: 1 }, model: 'local-test' } } }
  writeFileSync(join(shelvesDir, 'machine', 'overview.md'), '# This machine\n')
  await keeper.round({ write: true })
  const ssh = systems.readBook('machine', 'remote-access.md')!, sh = systems.readBook('machine', 'shell-and-terminal.md')!
  assert.equal(ssh.keeper, 'librarian'); assert.equal(ssh.title, 'How SSH is set up')
  assert.equal(sh.keeper, 'librarian'); assert.equal(sh.title, 'Shell, terminal and tmux')
  const shellPrompt = prompts.find((p) => /Shell, terminal and tmux/.test(p))!
  assert.match(shellPrompt, /set -g prefix C-a/)
  assert.doesNotMatch(prompts.join('\n'), /sk-proj-abcdefghijklmnopqrstuvwx|AAAAC3Nza|PRIVATE/)
  const n = prompts.length
  await keeper.round({ write: true })
  assert.equal(prompts.filter((p) => /How SSH is set up|Shell, terminal and tmux/.test(p.slice(-900))).length, n, 'nothing under them changed: not rewritten')
  fakeFiles.set(`${fakeHome}/.tmux.conf`, 'set -g prefix C-s\n')
  await keeper.survey()
  await keeper.round({ write: true })
  assert.ok(prompts.slice(n).some((p) => /prefix C-s/.test(p)), 'the tmux change brings the shell book back')
  core.choir = { ...core.choir, complete: async () => { throw new Error('Seraph is not registered') } }
})
