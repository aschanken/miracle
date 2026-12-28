// Git handled for the person: a history in every project, Keep, Undo, GitHub and tidying up. "GitHub" here is a bare
// repository on this disk that git is told to use in place of github.com, so nothing leaves the machine.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-gitcare-'))
const dataDir = join(tmpRoot, 'data')
const hubs = join(tmpRoot, 'github')
mkdirSync(dataDir, { recursive: true })
mkdirSync(hubs, { recursive: true })
writeFileSync(join(tmpRoot, 'gitconfig'), `[user]\n\tname = Dana\n\temail = dana@example.test\n[init]\n\tdefaultBranch = main\n[url "${hubs}/"]\n\tinsteadOf = https://github.com/dana/\n`)
process.env.GIT_CONFIG_GLOBAL = join(tmpRoot, 'gitconfig')
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { register: registerGitcare } = await import('../server/gitcare/index.ts')

const you = { kind: 'you', id: 'dev', name: 'Dana', role: 'owner' } as any
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (dir: string, f: string, s: string) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), s) }
const read = (dir: string, f: string) => readFileSync(join(dir, f), 'utf8')

let app: Hono
let core: ReturnType<typeof makeCore>
let ghCalls: string[][] = []
let signedIn = true
const gh = async (args: string[]) => {
  ghCalls.push(args)
  if (!signedIn) return { ok: false, out: '', err: 'not logged in' }
  if (args[0] === 'api') return { ok: true, out: 'dana\n', err: '' }
  if (args[0] === 'repo' && args[1] === 'create') { git(hubs, 'init', '-q', '--bare', '-b', 'main', `${args[2].split('/')[1]}.git`); return { ok: true, out: '', err: '' } }
  return { ok: false, out: '', err: 'unexpected' }
}
async function api(method: string, path: string, body?: unknown) {
  const res = await app.request(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, json: (() => { try { return JSON.parse(text) } catch { return null } })() as any }
}
const newProject = async (title: string) => { const r = await api('POST', '/api/projects', { name: title }); assert.ok(r.status < 300, JSON.stringify(r.json)); await core.services.gitcare.settle(); return r.json }
function repoWith(name: string, files: Record<string, string>): string {
  const dir = join(tmpRoot, name)
  mkdirSync(dir)
  git(dir, 'init', '-q')
  for (const [f, s] of Object.entries(files)) put(dir, f, s)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'First version')
  return dir
}
const registerRepo = async (name: string, files: Record<string, string>) => {
  const path = repoWith(name, files)
  const r = await api('POST', '/api/projects', { path, id: name })
  assert.ok(r.status < 300, JSON.stringify(r.json))
  await core.services.gitcare.settle()
  return { id: r.json.id as string, path }
}
/** A finished errand, without a worker: the copy is made and changed by hand. */
async function finished(project: string, path: string, title: string, change: (dir: string) => void) {
  const { prepareWorktree, commitWorktreeChanges } = await import('../server/ophanim/worktree.ts')
  const e = await core.services.ophanim.create({ project, title, brief: title }, you)
  const w = await prepareWorktree(path, dataDir, e.id)
  change(w.worktree)
  await commitWorktreeChanges(w.worktree, title)
  core.db.prepare("UPDATE errands SET state='review_ready', branch=?, worktree=? WHERE id=?").run(w.branch!, w.worktree, e.id)
  return { id: e.id as string, worktree: w.worktree, branch: w.branch! }
}
const keep = async (id: string) => { const r = await api('POST', `/api/errands/${id}/approve`, {}); await core.services.gitcare.settle(); return r }

before(() => {
  app = new Hono()
  core = makeCore(app)
  app.onError((err: any, c) => c.json({ error: err.message }, (err.status ?? 500) as any))
  app.use('/api/*', (c, next) => requireActor(c, next))
  registerLadder(core)
  registerGitcare(core, { gh: gh as any, restMs: 20 })
  registerOphanim(core)
})
after(async () => {
  await core.services.gitcare.settle()
  await core.services.ophanim?.shutdown?.()
  rmSync(tmpRoot, { recursive: true, force: true })
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref()
})

describe('every project has a history', () => {
  it('a project Miracle keeps gets one at once, and it says nothing about code', async () => {
    const p = await newProject('Mustang')
    assert.ok(existsSync(join(p.path, '.git')))
    const h = (await api('GET', `/api/projects/${p.id}/history`)).json
    assert.equal(h.changes.at(-1).title, 'Where it started')
    assert.equal(h.changes.at(-1).canUndo, false)
    assert.equal(h.github.state, 'none')
    assert.equal((await api('GET', `/api/projects/${p.id}`)).json.repo, undefined)
  })
  it('saves the plan after a rest, and leaves out photos, passwords and what was thrown away', async () => {
    const p = await newProject('Shed')
    put(p.path, 'files/roof.jpg', 'pixels')
    put(p.path, 'files/quote.txt', '120 dollars')
    put(p.path, '.env', 'KEY=1')
    const n = await api('POST', `/api/projects/${p.id}/plan`, { title: 'Pour the slab' })
    assert.ok(n.status < 300, JSON.stringify(n.json))
    await new Promise((r) => setTimeout(r, 120))
    await core.services.gitcare.settle()
    const inside = git(p.path, 'ls-files').split('\n')
    assert.ok(inside.includes('files/quote.txt'))
    assert.ok(inside.some((f) => f.startsWith('.project/plan/')))
    assert.ok(!inside.includes('files/roof.jpg') && !inside.includes('.env'))
    assert.ok(existsSync(join(p.path, '.env')))
  })
  it('a worker can start in a project that has no code yet, and its work is the first', async () => {
    const p = await newProject('From scratch')
    const e = await finished(p.id, p.path, 'Make the page', (d) => put(d, 'index.html', '<h1>hi</h1>'))
    assert.equal((await keep(e.id)).json.state, 'done')
    assert.equal(read(p.path, 'index.html'), '<h1>hi</h1>')
    assert.equal((await api('GET', `/api/projects/${p.id}`)).json.repo, true)
  })
})

describe('keeping work', () => {
  it('leaves your unfinished edits alone, adds the work as one entry and cleans up', async () => {
    const { id, path } = await registerRepo('keeper', { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const e = await finished(id, path, 'Say hello', (d) => put(d, 'a.txt', 'hello\n'))
    put(path, 'b.txt', 'mine\n')
    put(path, 'secret.pem', 'KEY')
    assert.equal((await keep(e.id)).json.state, 'done')
    assert.equal(read(path, 'a.txt'), 'hello\n')
    assert.equal(read(path, 'b.txt'), 'mine\n')
    assert.equal(existsSync(e.worktree), false)
    assert.equal(git(path, 'branch', '--list', 'errand/*'), '')
    assert.equal(git(path, 'worktree', 'list').split('\n').length, 1)
    assert.ok(!git(path, 'ls-files').includes('secret.pem'))
    const h = (await api('GET', `/api/projects/${id}/history`)).json
    const work = h.changes.filter((c: any) => c.kind !== 'papers')
    assert.deepEqual(work.map((c: any) => [c.kind, c.title]), [['kept', 'Say hello'], ['other', 'First version']])
    assert.equal(work[0].errand, e.id)
    assert.equal(work[0].files, 1)
    assert.equal(h.unsaved, 1)
    assert.match(git(path, 'status', '--porcelain'), /M b\.txt/)
    const saved = (await api('POST', `/api/projects/${id}/history/save`)).json
    assert.equal(saved.unsaved, 0)
    assert.ok(saved.changes.some((c: any) => c.kind === 'yours' && c.title === 'Your own changes: b.txt'))
  })
  it('saves only the edit that stands where the work goes', async () => {
    const { id, path } = await registerRepo('overlap', { 'a.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n', 'b.txt': 'b\n' })
    const e = await finished(id, path, 'Top', (d) => put(d, 'a.txt', 'ONE\n2\n3\n4\n5\n6\n7\n8\n9\n'))
    put(path, 'a.txt', '1\n2\n3\n4\n5\n6\n7\n8\nMINE\n')
    put(path, 'b.txt', 'staged\n'); git(path, 'add', 'b.txt')
    put(path, 'half.txt', 'half\n')
    assert.equal((await keep(e.id)).json.state, 'done')
    assert.equal(read(path, 'a.txt'), 'ONE\n2\n3\n4\n5\n6\n7\n8\nMINE\n')
    assert.deepEqual(git(path, 'status', '--porcelain').split('\n').map((l) => l.trim()), ['M  b.txt', '?? half.txt'])
    // and so does taking it out again
    const done = (await api('GET', `/api/projects/${id}/history`)).json.changes.find((c: any) => c.title === 'Top')
    assert.equal((await api('POST', `/api/projects/${id}/history/${done.id}/undo`, {})).status, 200)
    assert.equal(read(path, 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\nMINE\n')
    assert.deepEqual(git(path, 'status', '--porcelain').split('\n').map((l) => l.trim()), ['M  b.txt', '?? half.txt'])
  })
  it('fits work to newer work when it can, and sends it back to a worker when it cannot', async () => {
    const { id, path } = await registerRepo('fitter', { 'a.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n' })
    const one = await finished(id, path, 'Top', (d) => put(d, 'a.txt', 'ONE\n2\n3\n4\n5\n6\n7\n8\n9\n'))
    const two = await finished(id, path, 'Bottom', (d) => put(d, 'a.txt', '1\n2\n3\n4\n5\n6\n7\n8\nNINE\n'))
    const three = await finished(id, path, 'Top again', (d) => put(d, 'a.txt', 'UNO\n2\n3\n4\n5\n6\n7\n8\n9\n'))
    assert.equal((await keep(one.id)).json.state, 'done')
    assert.equal((await keep(two.id)).json.state, 'done')
    assert.equal(read(path, 'a.txt'), 'ONE\n2\n3\n4\n5\n6\n7\n8\nNINE\n')
    const before = git(path, 'rev-parse', 'HEAD')
    const r = await keep(three.id)
    assert.ok(r.status === 200 && r.json.state !== 'done', JSON.stringify(r.json))
    assert.equal(git(path, 'rev-parse', 'HEAD'), before)
    assert.equal(git(path, 'status', '--porcelain', '--untracked-files=no'), '')
    await core.services.ophanim.stop(three.id, you).catch(() => {})
    const { fitInto } = await import('../server/gitcare/repo.ts')
    assert.ok(existsSync(three.worktree) && typeof fitInto === 'function')
    assert.deepEqual(await core.services.gitcare.unsettled(three.worktree), ['a.txt'])
    // the worker settles it
    put(three.worktree, 'a.txt', 'UNO, ONE\n2\n3\n4\n5\n6\n7\n8\nNINE\n')
    assert.deepEqual(await core.services.gitcare.unsettled(three.worktree), [])
    const { commitWorktreeChanges } = await import('../server/ophanim/worktree.ts')
    await commitWorktreeChanges(three.worktree, 'Top again')
    core.db.prepare("UPDATE errands SET state='review_ready' WHERE id=?").run(three.id)
    assert.equal((await keep(three.id)).json.state, 'done')
    assert.equal(read(path, 'a.txt'), 'UNO, ONE\n2\n3\n4\n5\n6\n7\n8\nNINE\n')
  })
  it('leaves a half-finished merge of the person’s own alone', async () => {
    const { id, path } = await registerRepo('halfway', { 'a.txt': 'a\n' })
    const e = await finished(id, path, 'Work', (d) => put(d, 'c.txt', 'c\n'))
    git(path, 'checkout', '-q', '-b', 'side'); put(path, 'a.txt', 'side\n'); git(path, 'commit', '-qam', 'side')
    git(path, 'checkout', '-q', 'main'); put(path, 'a.txt', 'main\n'); git(path, 'commit', '-qam', 'main')
    assert.throws(() => git(path, 'merge', 'side'))
    const r = await keep(e.id)
    assert.equal(r.status, 409)
    assert.match(r.json.error, /did not finish/)
    assert.equal(core.db.prepare('SELECT state FROM errands WHERE id=?').get(e.id)!.state, 'review_ready')
  })
})

describe('work that is not code, and work settled elsewhere', () => {
  const stateOf = (id: string) => (core.db.prepare('SELECT state FROM errands WHERE id=?').get(id) as any).state
  it('a published page is not added to the project with the folder it was built in', async () => {
    const { prepareWorktree, commitWorktreeChanges } = await import('../server/ophanim/worktree.ts')
    const path = repoWith('pages', { 'a.txt': 'a\n' })
    const w = await prepareWorktree(path, dataDir, 'err_page')
    put(w.worktree, 'espresso/index.html', '<h1>x</h1>'); put(w.worktree, 'espresso/artifact.json', '{"id":"how-espresso-works"}'); put(w.worktree, 'espresso/data/d.json', '{}')
    put(w.worktree, 'other/artifact.json', '{"id":"never-published"}')
    assert.equal(await commitWorktreeChanges(w.worktree, 'Page', undefined, ['how-espresso-works']), true)
    assert.equal(git(w.worktree, 'diff', '--name-only', 'main', 'HEAD'), 'other/artifact.json')
    rmSync(join(w.worktree, 'other'), { recursive: true }); git(w.worktree, 'reset', '-q', '--hard', 'main')
    assert.equal(await commitWorktreeChanges(w.worktree, 'Page', undefined, ['how-espresso-works']), false)
  })
  it('an errand that changed no files adds nothing, saves nothing and sends nothing', async () => {
    const { id, path } = await registerRepo('looked', { 'a.txt': 'a\n' })
    git(hubs, 'clone', '-q', '--bare', path, 'looked.git'); git(path, 'remote', 'add', 'origin', 'https://github.com/dana/looked.git')
    const e = await finished(id, path, 'Look into it', () => {})
    put(path, 'b.txt', 'mine\n')
    const head = git(path, 'rev-parse', 'HEAD')
    assert.equal((await keep(e.id)).json.state, 'done')
    assert.equal(git(path, 'rev-parse', 'HEAD'), head)
    assert.equal(git(path, 'status', '--porcelain'), '?? b.txt')
    assert.equal(git(path, 'branch', '--list', 'errand/*'), '')
    assert.equal(existsSync(e.worktree), false)
    assert.equal((core.db.prepare('SELECT count(*) n FROM gitcare_send WHERE project=?').get(id) as any).n, 0)
  })
  it('closes what was combined or removed by hand, and leaves the rest waiting', async () => {
    const { id, path } = await registerRepo('byhand', { 'a.txt': 'a\n' })
    const made = async (f: string, n = 1) => { const e = await finished(id, path, f, (d) => { if (n) put(d, f, f) }); core.db.prepare('UPDATE errands SET seal_json=? WHERE id=?').run(JSON.stringify({ check: null, diffSummary: '', filesChanged: n, verdict: 'pass', sealedAt: core.now() }), e.id); return e }
    const merged = await made('m.txt'), squashed = await made('s.txt'), gone = await made('g.txt'), waiting = await made('w.txt'), page = await made('page', 0)
    git(path, 'merge', '-q', '--no-edit', merged.branch)
    git(path, 'merge', '-q', '--squash', squashed.branch); git(path, 'commit', '-qm', 'squashed')
    git(path, 'worktree', 'remove', '--force', gone.worktree); git(path, 'branch', '-D', gone.branch)
    await core.services.gitcare.sweep()
    assert.deepEqual([merged, squashed, gone, waiting, page].map((e) => stateOf(e.id)), ['done', 'done', 'stopped', 'review_ready', 'review_ready'])
    assert.deepEqual(git(path, 'branch', '--list', 'errand/*', '--format=%(refname:short)').split('\n').sort(), [waiting.branch, page.branch].sort())
  })
  it('a worker that tries to merge or push is told it need not, and nobody is asked', async () => {
    const { evaluatePermission } = await import('../server/ophanim/scryer.ts')
    const ask = (command: string) => evaluatePermission({ kind: 'permission', tool: 'bash', command, description: command, respond() {} } as any, tmpRoot, 'ask_first').action
    assert.deepEqual(['git push origin main', 'cd x && git merge main', 'git -C /x pull', 'git merge-base a b', 'git commit -m "x"', 'git reset --hard', 'sudo ls'].map(ask), ['refuse', 'refuse', 'refuse', 'allow', 'allow', 'petition', 'petition'])
  })
})

describe('the papers of a repository of your own', () => {
  const store = (id: string) => join(dataDir, 'papers', `${id}.git`)
  const inStore = (id: string) => git(store(id), 'ls-tree', '-r', '--name-only', 'HEAD').split('\n')
  const rest = async () => { await new Promise((r) => setTimeout(r, 120)); await core.services.gitcare.settle() }

  it('never show in it, and have a history of their own', async () => {
    const { id, path } = await registerRepo('quiet', { 'a.txt': 'a\n' })
    const head = git(path, 'rev-parse', 'HEAD')
    assert.ok((await api('POST', `/api/projects/${id}/plan`, { title: 'Pour the slab' })).status < 300)
    put(path, '.project/files/roof.jpg', 'pixels'); put(path, '.project/files/quote.txt', '120'); put(path, '.project/artifacts/x/index.html', 'x')
    await rest()
    await core.services.gitcare.saveNow()
    assert.equal(git(path, 'status', '--porcelain'), '')
    assert.equal(git(path, 'rev-parse', 'HEAD'), head)
    assert.ok(!existsSync(join(path, '.gitignore')))
    assert.ok(inStore(id).includes('project.yaml') && inStore(id).some((f) => f.startsWith('plan/')))
    assert.ok(!inStore(id).some((f) => /artifacts|roof/.test(f)))
    const h = (await api('GET', `/api/projects/${id}/history`)).json
    assert.ok(h.changes.some((c: any) => c.kind === 'papers'))
    assert.ok(h.changes.every((c: any) => c.kind !== 'papers' || !c.canUndo))
    assert.equal(h.unsaved, 0)
    const first = (await api('GET', `/api/projects/${id}/history?limit=1`)).json
    assert.ok(first.changes.some((c: any) => c.title === 'First version'))
  })
  it('come out of a repository that held them and stay on the disk', async () => {
    const { id, path } = await registerRepo('held', { 'a.txt': 'a\n', '.project/project.yaml': 'id: held\nname: Held\n', '.project/BRIEF.md': 'why\n' })
    git(hubs, 'clone', '-q', '--bare', path, 'held.git'); git(path, 'remote', 'add', 'origin', 'https://github.com/dana/held.git')
    const away = join(tmpRoot, 'held-away'); git(tmpRoot, 'clone', '-q', join(hubs, 'held.git'), away)
    put(path, 'b.txt', 'staged\n'); git(path, 'add', 'b.txt')
    put(path, '.project/BRIEF.md', 'why, newer\n')
    assert.equal(await core.services.gitcare.untrackNotes(id), true)
    await core.services.gitcare.ready(id)
    await core.services.gitcare.settle()
    assert.equal(git(path, 'ls-files', '.project'), '')
    assert.equal(git(path, 'status', '--porcelain'), 'A  b.txt')
    assert.equal(read(path, '.project/BRIEF.md'), 'why, newer\n')
    assert.equal(git(join(hubs, 'held.git'), 'ls-tree', '-r', '--name-only', 'main'), 'a.txt')
    assert.equal(await core.services.gitcare.untrackNotes(id), false)
    // another computer that brings this in keeps its copy too
    const { refresh, githubOf } = await import('../server/gitcare/repo.ts')
    git(away, 'remote', 'set-url', 'origin', 'https://github.com/dana/held.git')
    assert.equal(await refresh(away, (await githubOf(away))!), 1)
    assert.equal(git(away, 'ls-files', '.project'), '')
    assert.equal(read(away, '.project/BRIEF.md'), 'why\n')
  })
  it('come back when something else removed the folder', async () => {
    const { id, path } = await registerRepo('lost', { 'a.txt': 'a\n' })
    await rest()
    const yaml = read(path, '.project/project.yaml')
    rmSync(join(path, '.project'), { recursive: true })
    const { savePapers } = await import('../server/gitcare/notes.ts')
    assert.equal(await savePapers(store(id), path), false)
    assert.equal(read(path, '.project/project.yaml'), yaml)
  })
  it('a file Miracle changes for you is saved, but not one you are in the middle of', async () => {
    const { id, path } = await registerRepo('drafted', { 'README.md': 'old\n', 'b.md': 'b\n' })
    put(path, 'b.md', 'mine\n')
    assert.equal(await core.services.gitcare.change(id, 'README.md', 'Brought README.md up to date', () => put(path, 'README.md', 'new\n')), true)
    assert.equal(await core.services.gitcare.change(id, 'b.md', 'x', () => put(path, 'b.md', 'mine and more\n')), false)
    assert.equal(git(path, 'status', '--porcelain'), 'M b.md')
    assert.equal(git(path, 'log', '-1', '--format=%s'), 'Brought README.md up to date')
  })
})

describe('taking it back', () => {
  it('takes one change out, brings it back, and says what would come out with it', async () => {
    const { id, path } = await registerRepo('undoer', { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    await keep((await finished(id, path, 'First', (d) => put(d, 'a.txt', 'first\n'))).id)
    await keep((await finished(id, path, 'Other', (d) => put(d, 'b.txt', 'other\n'))).id)
    await keep((await finished(id, path, 'Second', (d) => put(d, 'a.txt', 'second\n'))).id)
    const h = (await api('GET', `/api/projects/${id}/history`)).json
    const by = (t: string) => h.changes.find((c: any) => c.title === t).id
    const plain = (await api('GET', `/api/projects/${id}/history/${by('Other')}/undo`)).json
    assert.equal(plain.clean, true)
    assert.deepEqual(plain.affects, [])
    const woven = (await api('GET', `/api/projects/${id}/history/${by('First')}/undo`)).json
    assert.equal(woven.clean, false)
    assert.deepEqual(woven.affects.map((a: any) => [a.title, a.must]), [['Second', true]])
    assert.equal((await api('POST', `/api/projects/${id}/history/${by('First')}/undo`, {})).status, 409)
    assert.equal(read(path, 'a.txt'), 'second\n')

    const out = await api('POST', `/api/projects/${id}/history/${by('First')}/undo`, { with: [by('Second')] })
    assert.equal(out.status, 200, JSON.stringify(out.json))
    assert.equal(read(path, 'a.txt'), 'a\n')
    assert.equal(read(path, 'b.txt'), 'other\n')
    assert.ok(out.json.changes.find((c: any) => c.title === 'First').undoneBy)
    assert.equal(out.json.changes[0].title, 'Taken out: First')
    const back = await api('POST', `/api/projects/${id}/history/${out.json.changes[0].id}/undo`, {})
    assert.equal(back.status, 200, JSON.stringify(back.json))
    assert.equal(read(path, 'a.txt'), 'first\n')
    assert.equal(back.json.changes[0].title, 'Brought back: First')
    assert.equal(back.json.changes.find((c: any) => c.title === 'First').undoneBy, undefined)
    assert.equal(git(path, 'worktree', 'list').split('\n').length, 1)
  })
  it('refuses what is not a change here', async () => {
    const { id } = await registerRepo('stranger', { 'a.txt': 'a\n' })
    assert.equal((await api('GET', `/api/projects/${id}/history/--all/undo`)).status, 404)
    assert.equal((await api('GET', `/api/projects/${id}/history/${'a'.repeat(40)}/undo`)).status, 404)
    assert.equal((await api('GET', `/api/projects/${id}/history?before=--all`)).status, 404)
  })
})

describe('GitHub', () => {
  it('never makes a repository by itself; makes a private one when asked, and then stays current', async () => {
    const { id, path } = await registerRepo('sharer', { 'a.txt': 'a\n' })
    ghCalls = []
    await keep((await finished(id, path, 'Work', (d) => put(d, 'b.txt', 'b\n'))).id)
    assert.ok(!ghCalls.some((a) => a[0] === 'repo'))
    assert.deepEqual((await api('GET', `/api/projects/${id}/github`)).json, { state: 'none', behind: 0, canMake: true })
    const made = await api('POST', `/api/projects/${id}/github`, { name: 'sharer' })
    assert.equal(made.status, 201, JSON.stringify(made.json))
    assert.deepEqual([made.json.repo, made.json.state, made.json.behind], ['dana/sharer', 'sent', 0])
    assert.ok(ghCalls.some((a) => a.join(' ') === 'repo create dana/sharer --private'))
    const bare = join(hubs, 'sharer.git')
    assert.equal(git(bare, 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))
    await keep((await finished(id, path, 'More', (d) => put(d, 'c.txt', 'c\n'))).id)
    assert.equal(git(bare, 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))
    assert.ok((await api('GET', `/api/projects/${id}/history`)).json.changes.every((c: any) => c.sent || c.kind === 'papers'))
    assert.equal((await api('POST', `/api/projects/${id}/github`, { name: 'again' })).status, 409)

    // work done elsewhere comes in with the next thing kept
    const away = join(tmpRoot, 'away')
    git(tmpRoot, 'clone', '-q', bare, away)
    put(away, 'd.txt', 'd\n'); git(away, 'add', '-A'); git(away, 'commit', '-qm', 'From the laptop'); git(away, 'push', '-q')
    await keep((await finished(id, path, 'Third', (d) => put(d, 'e.txt', 'e\n'))).id)
    assert.equal(read(path, 'd.txt'), 'd\n')
    assert.equal(git(bare, 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))

    // GitHub out of reach: the work is kept here and waits
    rmSync(bare, { recursive: true })
    const e = await finished(id, path, 'Fourth', (d) => put(d, 'f.txt', 'f\n'))
    assert.equal((await keep(e.id)).json.state, 'done')
    const s = (await api('GET', `/api/projects/${id}/github`)).json
    assert.ok(['waiting', 'stuck'].includes(s.state) && s.behind === 1 && s.why, JSON.stringify(s))
  })
  it('brings in newer work by itself, but only when nothing here is unsaved', async () => {
    const { id, path } = await registerRepo('reader', { 'a.txt': 'a\n' })
    git(hubs, 'clone', '-q', '--bare', path, 'reader.git'); git(path, 'remote', 'add', 'origin', 'https://github.com/dana/reader.git')
    const away = join(tmpRoot, 'reader-away'); git(tmpRoot, 'clone', '-q', join(hubs, 'reader.git'), away)
    const elsewhere = (f: string) => { put(away, f, f); git(away, 'add', '-A'); git(away, 'commit', '-qm', f); git(away, 'push', '-q') }
    elsewhere('one.txt')
    put(path, 'a.txt', 'half done\n')
    assert.equal(await core.services.gitcare.refresh(id), 0)
    assert.equal(existsSync(join(path, 'one.txt')), false)
    git(path, 'checkout', '-q', 'a.txt')
    assert.equal(await core.services.gitcare.refresh(id), 1)
    assert.equal(read(path, 'one.txt'), 'one.txt')
    assert.equal(await core.services.gitcare.refresh(id), 0)
    // work here that GitHub lacks: nothing is combined behind your back
    put(path, 'mine.txt', 'mine'); git(path, 'add', '-A'); git(path, 'commit', '-qm', 'mine')
    elsewhere('two.txt')
    const head = git(path, 'rev-parse', 'HEAD')
    assert.equal(await core.services.gitcare.refresh(id), 0)
    assert.equal(git(path, 'rev-parse', 'HEAD'), head)
    // a newer version of a file you are changing, met while keeping: yours is saved first and both stay
    put(path, 'half.txt', 'half')
    assert.equal((await keep((await finished(id, path, 'Work', (d) => put(d, 'w.txt', 'w'))).id)).json.state, 'done')
    assert.equal(read(path, 'two.txt'), 'two.txt')
    assert.equal(git(path, 'status', '--porcelain'), '?? half.txt')
    assert.equal(git(join(hubs, 'reader.git'), 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))
  })
  it('sends nothing to a repository that holds something else', async () => {
    const { id, path } = await registerRepo('other', { 'a.txt': 'a\n' })
    git(hubs, 'clone', '-q', '--bare', repoWith('stranger-work', { 'z.txt': 'z\n' }), 'other.git')
    git(path, 'remote', 'add', 'origin', 'https://github.com/dana/other.git')
    const r = await api('POST', `/api/projects/${id}/github/send`)
    assert.equal(r.status, 200)
    assert.equal(r.json.state, 'stuck')
    assert.match(r.json.why, /different project/)
    assert.equal(git(join(hubs, 'other.git'), 'log', '--format=%s', 'main'), 'First version')
  })
  it('takes an errand up again from the work that was set aside', async () => {
    const { prepareWorktree } = await import('../server/ophanim/worktree.ts')
    const { tidy } = await import('../server/gitcare/repo.ts')
    const path = repoWith('aside', { 'a.txt': 'one\n' })
    const first = await prepareWorktree(path, dataDir, 'err_aside')
    put(first.worktree, 'b.txt', 'half done\n')
    git(first.worktree, 'add', '-A'); git(first.worktree, 'commit', '-q', '-m', 'half')
    await tidy(path, first.worktree, first.branch)
    assert.equal(existsSync(first.worktree), false)
    assert.equal(git(path, 'branch', '--list', 'errand/*'), '')
    const again = await prepareWorktree(path, dataDir, 'err_aside')
    assert.equal(read(again.worktree, 'b.txt'), 'half done\n')
    assert.equal(git(path, 'for-each-ref', 'refs/miracle/aside'), '')
  })

  it('says so when this computer is not signed in', async () => {
    const { id } = await registerRepo('unsigned', { 'a.txt': 'a\n' })
    signedIn = false
    const r = await api('POST', `/api/projects/${id}/github`, {})
    signedIn = true
    assert.equal(r.status, 409)
    assert.match(r.json.error, /not signed in/)
  })
})
