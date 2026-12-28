import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-homebase-'))
const dataDir = join(tmpRoot, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
let owner: string
let viewer: string
let member: string
let stranger: string
let agentSecret: string
const sent: any[] = []
const errands = new Map<string, string>()

async function api(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string; form?: FormData } = {}) {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`
  const res = await app.request(path, { method, headers, body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, json, text, cookie: res.headers.get('set-cookie')?.split(';')[0] }
}

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
function makeRepo(name: string): string {
  const dir = join(tmpRoot, name)
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q')
  return dir
}

async function newProject(name: string, extra: Record<string, unknown> = {}) {
  const res = await api('POST', '/api/projects', { cookie: owner, body: { name, ...extra } })
  assert.equal(res.status, 201, res.text)
  return res.json
}

const todoFile = (p: { path: string }) => join(p.path, '.project', 'TODO.md')
const items = (view: any) => view.lists.flatMap((l: any) => l.items)
const byText = (view: any, text: string) => items(view).find((i: any) => i.text === text)
const names = (view: any) => view.lists.map((l: any) => l.name)

async function todos(method: string, project: string, rest = '', body?: unknown, cookie = owner) {
  const res = await api(method, `/api/projects/${project}/todos${rest}`, { cookie, body })
  assert.equal(res.status, 200, res.text)
  return res.json
}

before(async () => {
  app = new Hono()
  core = makeCore(app)
  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof AuthError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
  app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
  mountAuth(app)
  app.post('/api/tools/:name/call', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    return c.json({ result: await core.tools.call(c.req.param('name'), body.input ?? body, { actor: c.get('actor') }) ?? null })
  })
  registerLadder(core)
  core.services.ophanim = {
    async create(input: any) {
      const id = core.uid('err')
      sent.push({ ...input, id })
      errands.set(id, 'queued')
      return { id, project: input.project, title: input.title, state: 'queued' }
    },
    async get(id: string) {
      return errands.has(id) ? { id, state: errands.get(id) } : null
    },
  }

  const setup = await api('POST', '/api/auth/setup', { body: { username: 'ash', name: 'Ash', password: 'owner-password-123' } })
  owner = setup.cookie!
  for (const [username, role] of [['viewer1', 'viewer'], ['member1', 'member'], ['member2', 'member']]) {
    const made = await api('POST', '/api/users', { cookie: owner, body: { username, name: username, role, password: 'user-password-123' } })
    assert.equal(made.status, 200, made.text)
  }
  const login = async (username: string) => (await api('POST', '/api/auth/login', { body: { username, password: 'user-password-123' } })).cookie!
  viewer = await login('viewer1')
  member = await login('member1')
  stranger = await login('member2')
  agentSecret = core.sigil.issue('senior-test', 'Senior Test')
})

after(() => {
  core.services.ladder?.closeWatchers?.()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('to-do list', () => {
  it('lists Now, Next and Someday for a project with no file, and adds lines', async () => {
    const p = await newProject('Empty List')
    const empty = await todos('GET', p.id)
    assert.deepEqual(names(empty), ['Now', 'Next', 'Someday'])
    assert.equal(empty.open, 0)
    let view = await todos('POST', p.id, '', { text: 'first' })
    view = await todos('POST', p.id, '', { text: '- [ ] second\n* third\n\n- fourth' })
    view = await todos('POST', p.id, '', { text: 'urgent', list: 'now' })
    view = await todos('POST', p.id, '', { text: 'zeroth', top: true })
    view = await todos('POST', p.id, '', { text: 'maybe', list: 'Ideas' })
    assert.deepEqual(names(view), ['Now', 'Next', 'Someday', 'Ideas'])
    assert.deepEqual(view.lists[1].items.map((i: any) => i.text), ['zeroth', 'first', 'second', 'third', 'fourth'])
    assert.equal(readFileSync(todoFile(p), 'utf8'),
      '# To do\n\n## Now\n\n- [ ] urgent\n\n## Next\n\n- [ ] zeroth\n- [ ] first\n- [ ] second\n- [ ] third\n- [ ] fourth\n\n## Someday\n\n## Ideas\n\n- [ ] maybe\n')
    const got = (await api('GET', `/api/projects/${p.id}`, { cookie: owner })).json
    assert.deepEqual(got.track.todo, { open: 7, now: 1, next: 'urgent' })
    assert.ok(got.track.lastMoved)
  })

  it('keeps a hand-edited file through every operation, and tells repeats apart', async () => {
    const p = await newProject('Hand Edited')
    const hand = [
      '# To do', '', 'A note to myself.', '', '## Later on', '', '* [X] already ^err_abc123', '  more about it', '',
      '```', '- [ ] not an item', '```', '', '## Now', '', '- [ ] same', '- [ ] same', '   - [ ] nested', '',
    ].join('\r\n')
    writeFileSync(todoFile(p), hand)
    let view = await todos('GET', p.id)
    assert.deepEqual(names(view), ['Now', 'Next', 'Someday', 'Later on'])
    assert.deepEqual(view.lists[0].items.map((i: any) => i.text), ['same', 'same', 'nested'])
    const [a, b] = view.lists[0].items
    assert.match(a.id, /^[0-9a-f]{8}$/)
    assert.equal(b.id, `${a.id}-2`)
    assert.equal(byText(view, 'already').errand, 'err_abc123')
    assert.equal(byText(view, 'already').done, true)
    assert.equal(view.done, 1)

    view = await todos('PATCH', p.id, `/${b.id}`, { done: true })
    assert.deepEqual(view.lists[0].items.map((i: any) => i.done), [false, true, false])
    view = await todos('PATCH', p.id, `/${view.lists[0].items[2].id}`, { text: 'nested, reworded' })
    view = await todos('PATCH', p.id, `/${byText(view, 'already').id}`, { done: false })
    assert.equal(readFileSync(todoFile(p), 'utf8'),
      hand.replace('* [X] already', '* [ ] already').replace('- [ ] same\r\n   -', '- [x] same\r\n   -').replace('nested', 'nested, reworded'))

    view = await todos('PATCH', p.id, `/${byText(view, 'nested, reworded').id}`, { before: a.id })
    assert.equal(view.lists[0].items[0].text, 'nested, reworded')
    view = await todos('PATCH', p.id, `/${a.id}`, { list: 'Someday' })
    assert.equal(view.lists[2].items[0].text, 'same')
    view = await todos('PATCH', p.id, `/${byText(view, 'nested, reworded').id}`, { before: null })
    view = await todos('POST', p.id, '', { text: 'added' })
    view = await todos('DELETE', p.id, `/${byText(view, 'added').id}`)
    view = await todos('POST', p.id, '/clear', {})
    assert.equal(view.done, 0)
    const after = readFileSync(todoFile(p), 'utf8')
    for (const kept of ['A note to myself.', '  more about it', '- [ ] not an item', '* [ ] already ^err_abc123', '## Later on']) {
      assert.ok(after.includes(kept), `lost ${kept}`)
    }
    assert.ok(!/(?<!\r)\n/.test(after), 'line endings kept')
    assert.match(readFileSync(join(p.path, '.project', 'LEDGER.md'), 'utf8'), /Done: same/)
    const missing = await api('PATCH', `/api/projects/${p.id}/todos/ffffffff`, { cookie: owner, body: { done: true } })
    assert.equal(missing.status, 404)
  })

  it('adds headings that were hidden in their standing order', async () => {
    const p = await newProject('Hidden Headings')
    writeFileSync(todoFile(p), '## Mine\n- [ ] a\n## Someday\n- [ ] c\n')
    const view = await todos('POST', p.id, '', { text: 'b' })
    assert.deepEqual(names(view), ['Now', 'Next', 'Someday', 'Mine'])
    assert.equal(readFileSync(todoFile(p), 'utf8'), '## Mine\n- [ ] a\n\n## Next\n\n- [ ] b\n\n## Someday\n- [ ] c\n')
  })

  it('promotes a line to a step, and to an errand which ticks it when done', async () => {
    const kept = await newProject('No Repo')
    let view = await todos('POST', kept.id, '', { text: `${'long words '.repeat(12)}end` })
    const step = await todos('POST', kept.id, `/${items(view)[0].id}/promote`, { to: 'step' })
    assert.ok(step.node.title.length <= 88)
    assert.match(step.node.outcome, /end$/)
    assert.equal(step.node.lane, 'you')
    assert.equal(items(step.todos).length, 0)
    view = await todos('POST', kept.id, '', { text: 'build it' })
    const refused = await api('POST', `/api/projects/${kept.id}/todos/${items(view)[0].id}/promote`, { cookie: owner, body: { to: 'errand' } })
    assert.equal(refused.status, 409)
    assert.match(refused.json.error, /no repository/)

    const repo = makeRepo('promote-repo')
    const p = await newProject('Has Repo', { path: repo })
    view = await todos('POST', p.id, '', { text: 'fix the thing' })
    const id = items(view)[0].id
    const out = await todos('POST', p.id, `/${id}/promote`, { to: 'errand', worker: 'local' })
    assert.equal(sent.at(-1).brief, 'fix the thing')
    assert.equal(sent.at(-1).start, true)
    assert.equal(items(out.todos)[0].errand, out.errand.id)
    assert.match(readFileSync(todoFile(p), 'utf8'), new RegExp(`- \\[ \\] fix the thing \\^${out.errand.id}\\n`))
    const again = await api('POST', `/api/projects/${p.id}/todos/${id}/promote`, { cookie: owner, body: { to: 'errand' } })
    assert.equal(again.status, 409)

    core.scroll.append({ type: 'errand.state', project: p.id, errand: out.errand.id, summary: 'x', data: { from: 'working', to: 'review_ready' } })
    assert.equal(items(await todos('GET', p.id))[0].done, false)
    core.scroll.append({ type: 'errand.state', project: p.id, errand: out.errand.id, summary: 'x', data: { from: 'review_ready', to: 'done' } })
    assert.equal(items(await todos('GET', p.id))[0].done, true)
    assert.ok(core.scroll.query({ project: p.id, type: 'todo.done' }).length > 0)
  })
})

describe('resources', () => {
  it('keeps links, commands, paths and notes, and refuses secrets', async () => {
    const p = await newProject('Resources')
    const url = `/api/projects/${p.id}/resources`
    const add = (body: unknown) => api('POST', url, { cookie: owner, body })
    const link = await add({ value: 'https://example.com/docs' })
    assert.equal(link.status, 201, link.text)
    assert.equal(link.json.kind, 'link')
    assert.equal(link.json.label, 'example.com')
    assert.equal((await add({ value: '~/code/thing' })).json.kind, 'path')
    assert.equal((await add({ value: 'npm run dev', kind: 'command', group: 'Dev' })).json.kind, 'command')
    assert.equal((await add({ value: 'ask Sam for the key' })).json.kind, 'note')
    assert.equal((await add({ value: 'javascript:alert(1)', kind: 'link' })).status, 400)
    for (const value of ['OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuv', 'https://me:hunter2pass@example.com']) {
      const res = await add({ value })
      assert.equal(res.status, 400, value)
      assert.match(res.json.error, /looks like a secret/)
    }
    assert.equal((await add({ value: 'fine', note: 'password: hunter2horse' })).status, 400)

    const patched = await api('PATCH', `${url}/${link.json.id}`, { cookie: owner, body: { note: 'main docs', group: 'Docs' } })
    assert.equal(patched.json.note, 'main docs')
    const cleared = await api('PATCH', `${url}/${link.json.id}`, { cookie: owner, body: { note: null, group: null } })
    assert.equal(cleared.json.note, undefined)
    assert.equal(cleared.json.group, undefined)

    const file = join(p.path, '.project', 'resources.yaml')
    writeFileSync(file, `${readFileSync(file, 'utf8')}- value: /srv/app\n  owner: me\n`)
    core.services.atlas = {
      found_resources: async () => [
        { id: 'f1', kind: 'path', label: 'folder', value: '/srv/app', from: 'the folder' },
        { id: 'f2', kind: 'command', label: 'test', value: 'npm test', from: 'package.json' },
      ],
    }
    const view = (await api('GET', url, { cookie: owner })).json
    assert.deepEqual(view.found.map((r: any) => r.value), ['npm test'])
    assert.equal(view.kept.length, 5)
    core.services.atlas = { found_resources: async () => { throw new Error('boom') } }
    assert.deepEqual((await api('GET', url, { cookie: owner })).json.found, [])
    delete core.services.atlas

    const gone = await api('DELETE', `${url}/${link.json.id}`, { cookie: owner })
    assert.equal(gone.status, 200)
    assert.match(readFileSync(file, 'utf8'), /owner: me/)
  })
})

describe('who may', () => {
  it('lets members write and refuses viewers and non-members', async () => {
    const p = await newProject('Shared', { members: ['member1', 'viewer1'] })
    const base = `/api/projects/${p.id}`
    assert.equal((await api('POST', `${base}/todos`, { cookie: member, body: { text: 'mine' } })).status, 200)
    assert.equal((await api('GET', `${base}/todos`, { cookie: viewer })).status, 200)
    for (const cookie of [viewer, stranger]) {
      assert.equal((await api('POST', `${base}/todos`, { cookie, body: { text: 'no' } })).status, 403)
      assert.equal((await api('POST', `${base}/resources`, { cookie, body: { value: 'no' } })).status, 403)
    }
    assert.equal((await api('GET', `${base}/todos`, { cookie: stranger })).status, 403)
    assert.equal((await api('GET', `${base}/resources`, { cookie: stranger })).status, 403)
    const viaTool = await api('POST', '/api/tools/todo.add/call', { bearer: agentSecret, body: { input: { project: p.id, text: 'from the senior' } } })
    assert.equal(viaTool.status, 200, viaTool.text)
    const listed = await api('POST', '/api/tools/todo.list/call', { bearer: agentSecret, body: { input: { project: p.id } } })
    assert.ok(byText(listed.json.result, 'from the senior'))
    const kept = await api('POST', '/api/tools/resources.add/call', { bearer: agentSecret, body: { input: { project: p.id, value: 'https://x.test' } } })
    assert.equal(kept.json.result.kind, 'link')
  })
})

describe('registering and attaching a repository', () => {
  it('writes the intent into a new brief only', async () => {
    const repo = makeRepo('intent-repo')
    core.services.ladder.register({ path: repo, name: 'Intent', intent: 'It costs $1 to read this.' })
    assert.match(readFileSync(join(repo, '.project', 'BRIEF.md'), 'utf8'), /## Intent\n\nIt costs \$1 to read this\.\n/)
    core.services.ladder.register({ path: repo, intent: 'Other words.' })
    assert.doesNotMatch(readFileSync(join(repo, '.project', 'BRIEF.md'), 'utf8'), /Other words/)
  })

  it('moves a kept project into a repository, once, with its files', async () => {
    const p = await newProject('Mover')
    const form = new FormData()
    form.append('file', new File(['kept words'], 'a.txt'))
    form.append('dir', 'papers')
    assert.equal((await api('POST', `/api/projects/${p.id}/files`, { cookie: owner, form })).status, 201)
    await todos('POST', p.id, '', { text: 'survives' })
    const step = await api('POST', `/api/projects/${p.id}/plan`, { cookie: owner, body: { title: 'S', outcome: 'o', files: ['papers/a.txt'] } })
    assert.equal(step.status, 201, step.text)
    const actor = { kind: 'you' as const, id: 'ash', role: 'owner' as const }
    const ladder = core.services.ladder
    const code = (fn: () => unknown, status: number) => assert.throws(fn, (e: any) => e.status === status)

    const plain = join(tmpRoot, 'not-a-repo')
    mkdirSync(plain)
    code(() => ladder.attachRepo(p.id, plain, actor), 409)
    const taken = makeRepo('taken-repo')
    ladder.register({ path: taken, name: 'Taken' })
    code(() => ladder.attachRepo(p.id, taken, actor), 409)
    const has = makeRepo('has-project')
    mkdirSync(join(has, '.project'))
    code(() => ladder.attachRepo(p.id, has, actor), 409)
    const repo = makeRepo('target-repo')
    code(() => ladder.attachRepo(p.id, repo, { kind: 'you', id: 'member1', role: 'member' }), 403)

    const out = ladder.attachRepo(p.id, repo, actor)
    assert.equal(out.path, repo)
    assert.equal(out.repo, true)
    assert.equal(out.kept, undefined)
    assert.equal(readFileSync(join(repo, '.project', 'files', 'papers', 'a.txt'), 'utf8'), 'kept words')
    assert.equal((await api('GET', `/api/projects/${p.id}/files/raw/papers/a.txt`, { cookie: owner })).text, 'kept words')
    assert.equal(byText(await todos('GET', p.id), 'survives').done, false)
    const detail = (await api('GET', `/api/projects/${p.id}`, { cookie: owner })).json
    assert.deepEqual(detail.plan[0].files, ['papers/a.txt'])
    assert.equal(detail.track.files, 1)
    const folders = readdirSync(join(dataDir, 'projects')).filter((n) => n.startsWith(p.id))
    assert.equal(folders.length, 1)
    assert.match(folders[0], /^mover\.attached-/)
    assert.ok(existsSync(join(dataDir, 'projects', folders[0], 'files', 'papers', 'a.txt')))
    assert.equal(core.scroll.query({ project: p.id, type: 'project.attached' }).length, 1)
    code(() => ladder.attachRepo(p.id, makeRepo('second-target'), actor), 409)
  })
})
