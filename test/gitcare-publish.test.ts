// The git playbook for projects: a private workshop gets the work, a public storefront gets only the releases the
// owner publishes, and errands keep to the rules. "GitHub" is bare repositories on this disk (see gitcare.test.ts).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-publish-'))
const dataDir = join(tmpRoot, 'data')
const hubs = join(tmpRoot, 'github')
const bin = join(tmpRoot, 'bin')
for (const d of [dataDir, hubs, bin]) mkdirSync(d, { recursive: true })
writeFileSync(join(tmpRoot, 'gitconfig'), `[user]\n\tname = Dana\n\temail = dana@example.test\n[init]\n\tdefaultBranch = main\n[url "${hubs}/"]\n\tinsteadOf = https://github.com/dana/\n`)
// A stand-in gitleaks: finds something when a file holds the word LEAKED.
writeFileSync(join(bin, 'gitleaks'), `#!/bin/sh\nreport=""\nwhile [ $# -gt 0 ]; do [ "$1" = "--report-path" ] && report="$2"; shift; done\nif grep -rl LEAKED . >/dev/null 2>&1; then echo '[{"File":"./x","StartLine":1,"RuleID":"generic-api-key"}]' > "$report"; exit 1; fi\necho '[]' > "$report"; exit 0\n`)
chmodSync(join(bin, 'gitleaks'), 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`
process.env.GIT_CONFIG_GLOBAL = join(tmpRoot, 'gitconfig')
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { register: registerGitcare } = await import('../server/gitcare/index.ts')
const { forgetVisibility } = await import('../server/gitcare/publish.ts')

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (dir: string, f: string, s: string) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), s) }

let app: Hono
let core: ReturnType<typeof makeCore>
const visible = new Map<string, string>()
const releases: string[][] = []
const gh = async (args: string[]) => {
  if (args[0] === 'api' && args[1] === 'user') return { ok: true, out: 'dana\n' }
  if (args[0] === 'api' && args[1] === '-X' && args[2] === 'PATCH') {
    const from = args[3].slice('repos/'.length), to = args[5].slice('name='.length)
    renameSync(join(hubs, `${from.split('/')[1]}.git`), join(hubs, `${to}.git`))
    visible.set(`dana/${to}`, visible.get(from)!); visible.delete(from)
    return { ok: true, out: `dana/${to}\n` }
  }
  if (args[0] === 'api' && args[1].startsWith('repos/')) { const v = visible.get(args[1].slice('repos/'.length)); return v ? { ok: true, out: `${v}\n` } : { ok: false, out: '' } }
  if (args[0] === 'repo' && args[1] === 'create') {
    git(hubs, 'init', '-q', '--bare', '-b', 'main', `${args[2].split('/')[1]}.git`)
    visible.set(args[2], args[3] === '--public' ? 'public' : 'private')
    return { ok: true, out: '' }
  }
  if (args[0] === 'release') { releases.push(args); return { ok: true, out: `https://github.com/${args[4]}/releases/tag/${args[2]}\n` } }
  return { ok: false, out: '' }
}
async function api(method: string, path: string, body?: unknown) {
  const res = await app.request(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, json: (() => { try { return JSON.parse(text) } catch { return null } })() as any }
}
async function registerRepo(name: string, files: Record<string, string>) {
  const path = join(tmpRoot, name)
  mkdirSync(path)
  git(path, 'init', '-q')
  for (const [f, s] of Object.entries(files)) put(path, f, s)
  git(path, 'add', '-A'); git(path, 'commit', '-q', '-m', 'First version')
  const r = await api('POST', '/api/projects', { path, id: name })
  assert.ok(r.status < 300, JSON.stringify(r.json))
  await core.services.gitcare.settle()
  return { id: r.json.id as string, path }
}
const commitAll = (path: string, m: string) => { git(path, 'add', '-A'); git(path, 'commit', '-q', '-m', m) }
const filesIn = (bare: string, ref = 'main') => git(bare, 'ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean).sort()
const READY = { LICENSE: 'MIT\n', '.gitattributes': '.gitattributes export-ignore\n.publish-banned export-ignore\n.project/** export-ignore\ndeploy/ export-ignore\n', '.publish-banned': '# mine\nzanzibar-lab\n' }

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

describe('a public repository never gets work straight away', () => {
  it('holds work back from a public origin, then makes a private workshop for it', async () => {
    const { id, path } = await registerRepo('open', { 'a.txt': 'a\n' })
    git(hubs, 'clone', '-q', '--bare', path, 'open.git'); visible.set('dana/open', 'public')
    git(path, 'remote', 'add', 'origin', 'https://github.com/dana/open.git'); git(path, 'fetch', '-q', 'origin'); git(path, 'branch', '-q', '-u', 'origin/main')
    put(path, 'b.txt', 'b\n'); commitAll(path, 'More')
    const sent = (await api('POST', `/api/projects/${id}/github/send`)).json
    assert.equal(sent.state, 'public')
    assert.equal(sent.private, false)
    assert.notEqual(git(join(hubs, 'open.git'), 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))

    const w = await api('POST', `/api/projects/${id}/github/workshop`)
    assert.equal(w.status, 200, JSON.stringify(w.json))
    assert.equal(w.json.repo, 'dana/open-workshop')
    assert.equal(w.json.state, 'sent')
    assert.deepEqual(w.json.storefront, { repo: 'dana/open', url: 'https://github.com/dana/open', made: true })
    assert.equal(git(join(hubs, 'open-workshop.git'), 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))
    assert.equal(git(path, 'config', '--get', 'remote.storefront.url'), 'https://github.com/dana/open.git')
  })
  it('sends straight there only when the owner says so, and can hold back again', async () => {
    const { id, path } = await registerRepo('direct', { 'a.txt': 'a\n' })
    git(hubs, 'clone', '-q', '--bare', path, 'direct.git'); visible.set('dana/direct', 'public')
    git(path, 'remote', 'add', 'origin', 'https://github.com/dana/direct.git'); git(path, 'fetch', '-q', 'origin'); git(path, 'branch', '-q', '-u', 'origin/main')
    put(path, 'b.txt', 'b\n'); commitAll(path, 'More')
    const on = (await api('POST', `/api/projects/${id}/github/direct`, { direct: true })).json
    assert.equal(on.state, 'sent'); assert.equal(on.direct, true)
    assert.equal(git(join(hubs, 'direct.git'), 'rev-parse', 'main'), git(path, 'rev-parse', 'HEAD'))
    put(path, 'c.txt', 'c\n'); commitAll(path, 'Again')
    await api('POST', `/api/projects/${id}/github/direct`, { direct: false })
    assert.equal((await api('POST', `/api/projects/${id}/github/send`)).json.state, 'public')
  })
  it('a project meant for others one day goes to NAME-workshop, private, and waits for its first release', async () => {
    const { id } = await registerRepo('later', { 'a.txt': 'a\n' })
    const r = await api('POST', `/api/projects/${id}/github`, { name: 'later', public: true })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    assert.equal(r.json.repo, 'dana/later-workshop')
    assert.equal(visible.get('dana/later-workshop'), 'private')
    assert.deepEqual(r.json.storefront, { repo: 'dana/later', url: 'https://github.com/dana/later', made: false })
  })
})

describe('publishing a release', () => {
  it('says what is missing, finds private words, and publishes only after the version is typed', async () => {
    const { id, path } = await registerRepo('shop', { 'src/app.ts': 'export {}\n', 'deploy/run.sh': 'echo\n' })
    assert.equal((await api('POST', `/api/projects/${id}/github`, { name: 'shop', public: true })).status, 201)
    let l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.equal(l.version, 'v0.1.0')
    assert.ok(l.missing.some((m: string) => /LICENSE/.test(m)) && l.missing.some((m: string) => /publish-banned/.test(m)), JSON.stringify(l.missing))

    for (const [f, s] of Object.entries(READY)) put(path, f, s)
    put(path, 'src/notes.ts', '// built in the Zanzibar-Lab\n')
    commitAll(path, 'Ready to publish')
    await api('POST', `/api/projects/${id}/history/save`)
    await core.services.gitcare.settle()
    l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.deepEqual(l.missing, [])
    assert.deepEqual(l.hits.map((h: any) => [h.file, h.line]), [['src/notes.ts', 1]])
    assert.equal((await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: l.version })).status, 409)

    rmSync(join(path, 'src/notes.ts')); commitAll(path, 'Leave the lab out')
    l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.deepEqual(l.hits, [])
    assert.equal(l.gitleaks, 'clean')
    assert.deepEqual(l.files, ['LICENSE', 'src/app.ts'])
    assert.ok(l.left.includes('deploy/run.sh') && l.left.includes('.publish-banned'))
    assert.equal((await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: 'v0.1' })).status, 400)
    const done = await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: l.version, notes: 'First' })
    assert.equal(done.status, 201, JSON.stringify(done.json))
    const front = join(hubs, 'shop.git')
    assert.equal(visible.get('dana/shop'), 'public')
    assert.deepEqual(filesIn(front), ['LICENSE', 'src/app.ts'])
    assert.equal(git(front, 'log', '--format=%s', 'main'), 'Release v0.1.0')
    assert.equal(git(join(hubs, 'shop-workshop.git'), 'rev-parse', 'v0.1.0^{commit}'), l.sha)
    assert.deepEqual(releases.at(-1)!.slice(0, 5), ['release', 'create', 'v0.1.0', '--repo', 'dana/shop'])

    // A second release: one more commit, and a file taken out of the workshop leaves the public copy too.
    rmSync(join(path, 'src/app.ts')); put(path, 'src/main.ts', 'export const x = 1\n'); commitAll(path, 'Rename app')
    l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.equal(l.version, 'v0.2.0'); assert.equal(l.lastTag, 'v0.1.0')
    assert.match(l.notes, /Rename app/)
    assert.equal((await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: l.version })).status, 201)
    assert.deepEqual(filesIn(front), ['LICENSE', 'src/main.ts'])
    assert.deepEqual(git(front, 'log', '--format=%s', 'main').split('\n'), ['Release v0.2.0', 'Release v0.1.0'])
  })
  it('stops when gitleaks finds a key, and when main moved since the look', async () => {
    const { id, path } = await registerRepo('leaky', { 'a.ts': 'const k = "LEAKED"\n', ...READY })
    git(hubs, 'init', '-q', '--bare', '-b', 'main', 'leaky-workshop.git'); visible.set('dana/leaky-workshop', 'private')
    git(path, 'remote', 'add', 'origin', 'https://github.com/dana/leaky-workshop.git'); git(path, 'push', '-q', '-u', 'origin', 'HEAD:main'); git(path, 'branch', '-q', '-u', 'origin/main')
    let l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.equal(l.gitleaks, 'found'); assert.equal(l.hits.length, 1)
    put(path, 'a.ts', 'const k = process.env.K\n'); commitAll(path, 'Key from the environment')
    l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.equal(l.gitleaks, 'clean')
    put(path, 'b.ts', 'x\n'); commitAll(path, 'Later')
    const r = await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: l.version })
    assert.equal(r.status, 409); assert.match(r.json.error, /changed since you looked/)
    assert.equal(existsSync(join(hubs, 'leaky.git')), false)
  })
  it('renames a workshop that has the good name, so the public repository can have it', async () => {
    const { id, path } = await registerRepo('named', { 'a.ts': 'x\n', ...READY })
    git(hubs, 'init', '-q', '--bare', '-b', 'main', 'named.git'); visible.set('dana/named', 'private'); forgetVisibility()
    git(path, 'remote', 'add', 'origin', 'https://github.com/dana/named.git'); git(path, 'push', '-q', '-u', 'origin', 'HEAD:main'); git(path, 'branch', '-q', '-u', 'origin/main')
    const l = (await api('POST', `/api/projects/${id}/publish/look`, {})).json
    assert.deepEqual(l.storefront, { repo: 'dana/named', url: 'https://github.com/dana/named', made: false, rename: 'named-workshop' })
    const r = await api('POST', `/api/projects/${id}/publish`, { version: l.version, sha: l.sha, confirm: l.version })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    assert.equal(git(path, 'config', '--get', 'remote.origin.url'), 'https://github.com/dana/named-workshop.git')
    assert.equal(visible.get('dana/named-workshop'), 'private'); assert.equal(visible.get('dana/named'), 'public')
    assert.deepEqual(filesIn(join(hubs, 'named.git')), ['LICENSE', 'a.ts'])
    assert.equal((await api('GET', `/api/projects/${id}/history`)).json.github.storefront.repo, 'dana/named')
  })
})

describe('errands keep to the git rules', () => {
  it('a worker is refused tags, releases and repositories, and asked about git that throws work away', async () => {
    const { evaluatePermission } = await import('../server/ophanim/scryer.ts')
    const ask = (command: string) => evaluatePermission({ kind: 'permission', tool: 'bash', command, description: command, respond() {} } as any, tmpRoot, 'ask_first').action
    const cases: [string, string][] = [
      ['git tag -a v1 -m x', 'refuse'], ['git tag v1', 'refuse'], ['git tag -l', 'allow'], ['git tag', 'allow'],
      ['gh release create v1', 'refuse'], ['gh repo create x --public', 'refuse'], ['gh pr merge 3', 'refuse'], ['gh api -X PATCH repos/a/b -f private=false', 'refuse'], ['gh api repos/a/b', 'allow'],
      ['git clean -fd', 'petition'], ['git restore .', 'petition'], ['git checkout -- a.ts', 'petition'], ['git rebase main', 'petition'], ['git branch -D x', 'petition'], ['git stash drop', 'petition'],
      ['git stash -u', 'allow'], ['git commit -m "fix: x"', 'allow'], ['git checkout -b fix/x', 'allow'], ['git restore --staged a.ts', 'allow'],
    ]
    assert.deepEqual(cases.map(([c]) => [c, ask(c)]), cases)
  })
  it('a worker is told the rules, and that a published project can become public', async () => {
    const { formatWorkplacePreamble } = await import('../server/ophanim/worktree.ts')
    const plain = formatWorkplacePreamble({ worktree: '/w', projectPath: '/p', isGit: true, sandboxed: false }).join('\n')
    assert.match(plain, /Commit after each step that works/)
    assert.match(plain, /Do not merge, push, pull, tag, publish/)
    assert.match(plain, /Never commit passwords/)
    assert.doesNotMatch(plain, /This project is published/)
    assert.match(formatWorkplacePreamble({ worktree: '/w', projectPath: '/p', isGit: true, sandboxed: false, published: true }).join('\n'), /This project is published/)
  })
  it('the review names new lines that hold private words or keys', async () => {
    const { lookAtDiff, bannedWords } = await import('../server/gitcare/private.ts')
    const diff = ['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', '@@ -1,2 +1,4 @@', ' keep', '-gone', '+const host = "Zanzibar-lab.local"', '+const k = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"', ' end'].join('\n')
    const hits = lookAtDiff(diff, bannedWords('# note\nzanzibar-lab\n\n'))
    assert.deepEqual(hits.map((h) => [h.file, h.line]), [['x.ts', 2], ['x.ts', 3]])
    assert.match(hits[1].what, /GitHub token/)
  })
})
