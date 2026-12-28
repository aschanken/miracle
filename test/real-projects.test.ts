import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'

// Temp MIRACLE_DATA and real auth before importing server/core.
const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-real-projects-'))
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
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { addDays, localDay } = await import('../server/ladder/steps.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
let ownerCookie: string
let viewerCookie: string
let agentSecret: string
const today = localDay()

async function api(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string; form?: FormData; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`
  const res = await app.request(path, {
    method,
    headers,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] }
}

function filesForm(files: { name: string; body: string }[], extra: Record<string, string> = {}): FormData {
  const form = new FormData()
  for (const f of files) form.append('file', new File([f.body], f.name))
  for (const [k, v] of Object.entries(extra)) form.append(k, v)
  return form
}

async function tool(name: string, input: Record<string, unknown>) {
  return api('POST', `/api/tools/${name}/call`, { bearer: agentSecret, body: { input } })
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
    const out = await core.tools.call(c.req.param('name'), body.input ?? body, {
      actor: c.get('actor'),
      project: body.project,
      errand: body.errand,
    })
    return c.json({ result: out ?? null })
  })
  registerLadder(core)
  registerOphanim(core)

  const setup = await api('POST', '/api/auth/setup', {
    body: { username: 'ash', name: 'Ash', password: 'owner-password-123' },
  })
  assert.equal(setup.status, 200)
  ownerCookie = setup.cookie!
  const created = await api('POST', '/api/users', {
    cookie: ownerCookie,
    body: { username: 'viewer1', name: 'viewer1', role: 'viewer', password: 'user-password-123' },
  })
  assert.equal(created.status, 200)
  viewerCookie = (await api('POST', '/api/auth/login', {
    body: { username: 'viewer1', password: 'user-password-123' },
  })).cookie!
  agentSecret = core.sigil.issue('senior-test', 'Senior Test')
})

after(() => {
  core.services.ophanim?.dispose?.()
  core.services.ladder?.closeWatchers?.()
  rmSync(tmpRoot, { recursive: true, force: true })
})

async function newProject(name: string, extra: Record<string, unknown> = {}) {
  const res = await api('POST', '/api/projects', { cookie: ownerCookie, body: { name, ...extra } })
  assert.equal(res.status, 201, JSON.stringify(res.json))
  return res.json
}

async function step(project: string, body: Record<string, unknown>) {
  const res = await api('POST', `/api/projects/${project}/plan`, { cookie: ownerCookie, body })
  assert.equal(res.status, 201, JSON.stringify(res.json))
  return res.json
}

describe('Real-world projects', () => {
  it('creates a kept project without a path: folder, kept, unique id, brief intent and goals', async () => {
    const p = await newProject('Guard Licence', {
      intent: 'Get my California armed guard licence.',
      goals: ['Pass the BSIS exam'],
      area: 'Career',
      budget: 600,
    })
    assert.equal(p.id, 'guard-licence')
    assert.equal(p.repo, undefined)
    assert.equal(p.kept, true)
    assert.equal(p.area, 'Career')
    assert.equal(p.budget, 600)
    assert.equal(p.path, join(dataDir, 'projects', 'guard-licence'))
    assert.ok(existsSync(join(p.path, 'files')))
    assert.ok(existsSync(join(p.path, '.project', 'plan')))
    const brief = readFileSync(join(p.path, '.project', 'BRIEF.md'), 'utf8')
    assert.match(brief, /## Intent\n\nGet my California armed guard licence\./)
    assert.match(brief, /- Pass the BSIS exam/)
    const yaml = readFileSync(join(p.path, '.project', 'project.yaml'), 'utf8')
    assert.doesNotMatch(yaml, /kind:/)
    assert.ok(p.track)
    assert.equal(p.track.mine, 0)

    const again = await newProject('Guard Licence')
    assert.equal(again.id, 'guard-licence-2')
    assert.equal(core.scroll.query({ type: 'project.created' }).length, 2)

    // Owner only; name required.
    assert.equal((await api('POST', '/api/projects', { cookie: viewerCookie, body: { name: 'X' } })).status, 403)
    assert.equal((await api('POST', '/api/projects', { cookie: ownerCookie, body: {} })).status, 400)

    // A project registered with a path stays code and is not kept.
    const repo = join(tmpRoot, 'repos', 'code-one')
    mkdirSync(repo, { recursive: true })
    const reg = await api('POST', '/api/projects', { cookie: ownerCookie, body: { path: repo, name: 'Code One' } })
    assert.equal(reg.status, 201)
    assert.equal(reg.json.kept, undefined)
    assert.equal(reg.json.kept, undefined)

    // area, budget change through PUT; '' and null clear.
    const put = await api('PUT', `/api/projects/${again.id}`, { cookie: ownerCookie, body: { area: 'Hobby', budget: '120' } })
    assert.equal(put.status, 200)
    assert.equal(put.json.area, 'Hobby')
    assert.equal(put.json.budget, 120)
    const cleared = await api('PUT', `/api/projects/${again.id}`, { cookie: ownerCookie, body: { area: '', budget: null } })
    assert.equal(cleared.json.area, undefined)
    assert.equal(cleared.json.budget, undefined)
  })

  it('round-trips step fields, clears them with null, and sets done_at on done', async () => {
    const p = await newProject('LED Kit')
    const s = await step(p.id, {
      title: 'Order LEDs',
      outcome: 'LEDs on the bench',
      lane: 'you',
      due: '2027-01-05',
      waiting_on: 'AliExpress delivery',
      checkBack: '2027-01-02',
      cost: 12.5,
      hours: 1,
      hours_done: 0.5,
      files: ['bom.csv'],
      body: 'Notes\n\n- [ ] pick a strip\n- [x] measure frame\n',
    })
    assert.equal(s.due, '2027-01-05')
    assert.equal(s.waitingOn, 'AliExpress delivery')
    assert.equal(s.checkBack, '2027-01-02')
    assert.equal(s.cost, 12.5)
    assert.equal(s.hours, 1)
    assert.equal(s.hoursDone, 0.5)
    assert.deepEqual(s.files, ['bom.csv'])
    assert.deepEqual(s.checks, { total: 2, done: 1 })
    const raw = readFileSync(join(p.path, '.project', 'plan', `${s.id}.md`), 'utf8')
    assert.match(raw, /waiting_on: AliExpress delivery/)
    assert.match(raw, /check_back: 2027-01-02/)

    // Bad values refused.
    for (const bad of [{ due: '2027-13-01' }, { cost: -1 }, { spent: 'lots' }, { files: ['../x'] }]) {
      const r = await api('PATCH', `/api/projects/${p.id}/plan/${s.id}`, { cookie: ownerCookie, body: bad })
      assert.equal(r.status, 400, JSON.stringify(bad))
    }

    const cleared = await api('PATCH', `/api/projects/${p.id}/plan/${s.id}`, {
      cookie: ownerCookie,
      body: { waitingOn: null, check_back: null, cost: null, files: null, spent: 11 },
    })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.json.waitingOn, undefined)
    assert.equal(cleared.json.checkBack, undefined)
    assert.equal(cleared.json.cost, undefined)
    assert.equal(cleared.json.files, undefined)
    assert.equal(cleared.json.spent, 11)
    assert.equal(cleared.json.due, '2027-01-05')

    // Done sets done_at and writes one chronicle line when a person marks their own step done.
    const before = core.services.ladder.ledger(p.id).length
    const done = await api('PATCH', `/api/projects/${p.id}/plan/${s.id}`, { cookie: ownerCookie, body: { status: 'done' } })
    assert.equal(done.json.status, 'done')
    assert.ok(done.json.doneAt && !Number.isNaN(Date.parse(done.json.doneAt)))
    const ledger = core.services.ladder.ledger(p.id)
    assert.equal(ledger.length, before + 1)
    assert.equal(ledger[ledger.length - 1].text, 'Done: Order LEDs')
    assert.equal(ledger[ledger.length - 1].node, s.id)

    const reopened = await api('PATCH', `/api/projects/${p.id}/plan/${s.id}`, { cookie: ownerCookie, body: { status: 'todo' } })
    assert.equal(reopened.json.doneAt, undefined)
    assert.doesNotMatch(readFileSync(join(p.path, '.project', 'plan', `${s.id}.md`), 'utf8'), /done_at/)

    // An agent marking a step done writes no chronicle line of its own.
    const agentDone = await tool('plan.update', { project: p.id, node: s.id, status: 'done', due: null })
    assert.equal(agentDone.status, 200)
    assert.equal(agentDone.json.result.due, undefined)
    assert.equal(core.services.ladder.ledger(p.id).length, before + 1)

    // plan.create tool takes the same fields.
    const viaTool = await tool('plan.create', { project: p.id, title: 'Solder', outcome: 'Soldered', lane: 'you', due: '2027-02-01', cost: 3 })
    assert.equal(viaTool.status, 200)
    assert.equal(viaTool.json.result.due, '2027-02-01')
    assert.equal(viaTool.json.result.cost, 3)
  })

  it('ticks and unticks a checkbox, keeping the rest of the file byte for byte', async () => {
    const p = await newProject('Checks')
    const s = await step(p.id, { title: 'Pack', outcome: 'Packed', lane: 'you', body: 'Bring:\r\n- [ ] gloves\r\n* [ ] tape\r\n```\n- [ ] not a check\n```\n- [X] map' })
    const file = join(p.path, '.project', 'plan', `${s.id}.md`)
    const before = readFileSync(file, 'utf8')
    assert.deepEqual(s.checks, { total: 3, done: 1 })
    const r = await api('POST', `/api/projects/${p.id}/plan/${s.id}/check`, { cookie: ownerCookie, body: { index: 1, done: true } })
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.checks, { total: 3, done: 2 })
    const after = readFileSync(file, 'utf8')
    assert.equal(after, before.replace('* [ ] tape', '* [x] tape'))
    const back = await api('POST', `/api/projects/${p.id}/plan/${s.id}/check`, { cookie: ownerCookie, body: { index: 1, done: false } })
    assert.deepEqual(back.json.checks, { total: 3, done: 1 })
    assert.equal(readFileSync(file, 'utf8'), before.replace('* [ ] tape', '* [ ] tape'))
    assert.equal((await api('POST', `/api/projects/${p.id}/plan/${s.id}/check`, { cookie: ownerCookie, body: { index: 7, done: true } })).status, 404)
    assert.equal((await api('POST', `/api/projects/${p.id}/plan/${s.id}/check`, { cookie: viewerCookie, body: { index: 0, done: true } })).status, 403)
  })

  it('counts a must verified when a done step of your own keeps proof', async () => {
    const p = await newProject('Licence')
    await api('PUT', `/api/projects/${p.id}/specs/bsis`, { cookie: ownerCookie, body: { title: 'BSIS', musts: ['Complete 40 hours of training', 'Pass a background check'] } })
    const a = await step(p.id, { title: 'Training', outcome: 'Done', lane: 'you', specs: ['bsis#S-1'] })
    const b = await step(p.id, { title: 'Live Scan', outcome: 'Done', lane: 'you', specs: ['bsis#S-2'] })
    await api('PATCH', `/api/projects/${p.id}/plan/${a.id}`, { cookie: ownerCookie, body: { status: 'done', proof: ['certificate.pdf'] } })
    await api('PATCH', `/api/projects/${p.id}/plan/${b.id}`, { cookie: ownerCookie, body: { status: 'done' } })
    const detail = await api('GET', `/api/projects/${p.id}`, { cookie: ownerCookie })
    const musts = detail.json.specs[0].musts
    assert.equal(musts[0].verified, true)
    assert.equal(musts[1].delivered, true)
    assert.equal(musts[1].verified, false)
  })

  it('uploads, lists, serves, moves and bins files, with step references following', async () => {
    const p = await newProject('Files')
    const s = await step(p.id, { title: 'Wire', outcome: 'Wired', lane: 'you' })
    const up = await api('POST', `/api/projects/${p.id}/files`, {
      cookie: ownerCookie,
      form: filesForm(
        [{ name: 'wiring.md', body: '# Wiring\n' }, { name: '../evil.svg', body: '<svg onload="alert(1)"/>' }, { name: 'wiring.md', body: 'again' }],
        { dir: 'docs/v1', step: s.id, as: 'files' },
      ),
    })
    assert.equal(up.status, 201, JSON.stringify(up.json))
    assert.deepEqual(up.json.map((f: any) => f.path), ['docs/v1/wiring.md', 'docs/v1/evil.svg', 'docs/v1/wiring (2).md'])
    assert.deepEqual(up.json[0].steps, [s.id])
    assert.ok(existsSync(join(p.path, 'files', 'docs', 'v1', 'wiring (2).md')))
    assert.equal(core.scroll.query({ project: p.id, type: 'file.added' })[0].summary, 'Added 3 files to Files')

    // A viewer who is not a member cannot see the project at all.
    assert.equal((await api('GET', `/api/projects/${p.id}/files`, { cookie: viewerCookie })).status, 403)

    const own = await api('GET', `/api/projects/${p.id}/files`, { cookie: ownerCookie })
    assert.deepEqual(own.json.map((f: any) => f.path), ['docs', 'docs/v1', 'docs/v1/evil.svg', 'docs/v1/wiring (2).md', 'docs/v1/wiring.md'])
    assert.equal(own.json[0].dir, true)
    assert.equal(own.json[2].mime, 'image/svg+xml')

    // Raw: inline for text and images, always nosniff and a sandbox CSP; ?download=1 and unknown types attach.
    const raw = await api('GET', `/api/projects/${p.id}/files/raw/docs/v1/wiring.md`, { cookie: ownerCookie })
    assert.equal(raw.status, 200)
    assert.equal(raw.text, '# Wiring\n')
    assert.equal(raw.headers.get('x-content-type-options'), 'nosniff')
    assert.match(raw.headers.get('content-security-policy') ?? '', /^sandbox; default-src 'none'/)
    assert.match(raw.headers.get('content-disposition') ?? '', /^inline/)
    const svg = await api('GET', `/api/projects/${p.id}/files/raw/docs/v1/evil.svg?download=1`, { cookie: ownerCookie })
    assert.match(svg.headers.get('content-disposition') ?? '', /^attachment/)
    const spaced = await api('GET', `/api/projects/${p.id}/files/raw/docs/v1/wiring%20(2).md`, { cookie: ownerCookie })
    assert.equal(spaced.text, 'again')
    const ranged = await api('GET', `/api/projects/${p.id}/files/raw/docs/v1/wiring.md`, { cookie: ownerCookie, headers: { range: 'bytes=2-5' } })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.text, 'Wiri')
    writeFileSync(join(p.path, 'files', 'page.html'), '<script>1</script>')
    const html = await api('GET', `/api/projects/${p.id}/files/raw/page.html`, { cookie: ownerCookie })
    assert.equal(html.headers.get('content-type'), 'application/octet-stream')
    assert.match(html.headers.get('content-disposition') ?? '', /^attachment/)

    // Move a folder: the step's reference follows.
    const mv = await api('POST', `/api/projects/${p.id}/files/move`, { cookie: ownerCookie, body: { from: 'docs/v1', to: 'wiring' } })
    assert.equal(mv.status, 200, JSON.stringify(mv.json))
    assert.equal(mv.json.dir, true)
    const node = core.services.ladder.node(p.id, s.id)
    assert.deepEqual(node.files, ['wiring/wiring.md', 'wiring/evil.svg', 'wiring/wiring (2).md'])
    assert.equal((await api('POST', `/api/projects/${p.id}/files/move`, { cookie: ownerCookie, body: { from: 'wiring/evil.svg', to: 'wiring/wiring.md' } })).status, 409)

    // Folder.
    const folder = await api('POST', `/api/projects/${p.id}/files/folder`, { cookie: ownerCookie, body: { path: 'photos/build' } })
    assert.equal(folder.status, 201)
    assert.equal(folder.json.path, 'photos/build')

    // Delete goes to the bin and leaves the step.
    const del = await api('DELETE', `/api/projects/${p.id}/files/wiring/evil.svg`, { cookie: ownerCookie })
    assert.equal(del.status, 200)
    assert.deepEqual(del.json, { ok: true })
    assert.ok(!existsSync(join(p.path, 'files', 'wiring', 'evil.svg')))
    assert.ok(readdirSync(join(p.path, 'files', '.trash')).some((n) => n.endsWith('-evil.svg')))
    assert.deepEqual(core.services.ladder.node(p.id, s.id).files, ['wiring/wiring.md', 'wiring/wiring (2).md'])
    const after = await api('GET', `/api/projects/${p.id}/files`, { cookie: ownerCookie })
    assert.ok(!after.json.some((f: any) => f.path.startsWith('.trash')))

    // Tools: files.list and files.read (fenced as data).
    const tl = await tool('files.list', { project: p.id })
    assert.ok(tl.json.result.some((f: any) => f.path === 'wiring/wiring.md'))
    const tr = await tool('files.read', { project: p.id, path: 'wiring/wiring.md' })
    assert.equal(tr.json.result.truncated, false)
    assert.equal(tr.json.result.trust, 'external')
    assert.match(tr.json.result.text, /untrusted-external-data\n# Wiring\n/)
    writeFileSync(join(p.path, 'files', 'big.txt'), 'a'.repeat(70 * 1024))
    const big = await tool('files.read', { project: p.id, path: 'big.txt' })
    assert.equal(big.json.result.truncated, true)
    assert.equal((await tool('files.read', { project: p.id, path: 'photos' })).status, 400)

    // A non-kept project keeps its files under .project/files/.
    const repo = join(tmpRoot, 'repos', 'with-files')
    mkdirSync(repo, { recursive: true })
    const reg = await api('POST', '/api/projects', { cookie: ownerCookie, body: { path: repo, name: 'With Files' } })
    const up2 = await api('POST', `/api/projects/${reg.json.id}/files`, { cookie: ownerCookie, form: filesForm([{ name: 'a.txt', body: 'x' }]) })
    assert.equal(up2.status, 201)
    assert.ok(existsSync(join(repo, '.project', 'files', 'a.txt')))
  })

  it('refuses traversal, symlinks out, and viewers', async () => {
    const p = await newProject('Safe')
    await api('POST', `/api/projects/${p.id}/files`, { cookie: ownerCookie, form: filesForm([{ name: 'ok.txt', body: 'ok' }]) })
    writeFileSync(join(tmpRoot, 'secret.txt'), 'secret')
    symlinkSync(tmpRoot, join(p.path, 'files', 'out'))

    for (const bad of ['../.project/project.yaml', '..%2F.project%2Fproject.yaml', 'out/secret.txt', '.trash/x', '%2Fetc%2Fpasswd']) {
      const r = await api('GET', `/api/projects/${p.id}/files/raw/${bad}`, { cookie: ownerCookie })
      assert.ok(r.status === 400 || r.status === 404, `${bad} gave ${r.status}`)
      assert.ok(!r.text.includes('secret') && !r.text.includes('dispensation'), bad)
    }
    assert.equal((await api('POST', `/api/projects/${p.id}/files/move`, { cookie: ownerCookie, body: { from: 'ok.txt', to: '../ok.txt' } })).status, 400)
    assert.equal((await api('POST', `/api/projects/${p.id}/files/move`, { cookie: ownerCookie, body: { from: 'ok.txt', to: 'out/ok.txt' } })).status, 400)
    assert.equal((await api('POST', `/api/projects/${p.id}/files/folder`, { cookie: ownerCookie, body: { path: '/tmp/x' } })).status, 400)
    assert.equal((await api('POST', `/api/projects/${p.id}/files`, { cookie: ownerCookie, form: filesForm([{ name: 'x.txt', body: 'x' }], { dir: '../../' }) })).status, 400)
    assert.equal((await api('POST', `/api/projects/${p.id}/files`, { cookie: ownerCookie, form: filesForm([{ name: 'x.txt', body: 'x' }], { dir: 'out' }) })).status, 400)
    assert.equal((await tool('files.read', { project: p.id, path: 'out/secret.txt' })).status, 400)
    assert.equal((await api('DELETE', `/api/projects/${p.id}/files/..%2F..%2Fsecret.txt`, { cookie: ownerCookie })).status, 400)
    assert.ok(existsSync(join(tmpRoot, 'secret.txt')))
    // The symlink is not listed.
    const list = await api('GET', `/api/projects/${p.id}/files`, { cookie: ownerCookie })
    assert.deepEqual(list.json.map((f: any) => f.path), ['ok.txt'])

    // A viewer who can see the project may read, never write.
    await api('PUT', `/api/projects/${p.id}`, { cookie: ownerCookie, body: { members: ['viewer1'] } })
    assert.equal((await api('GET', `/api/projects/${p.id}/files`, { cookie: viewerCookie })).status, 200)
    assert.equal((await api('GET', `/api/projects/${p.id}/files/raw/ok.txt`, { cookie: viewerCookie })).status, 200)
    assert.equal((await api('POST', `/api/projects/${p.id}/files`, { cookie: viewerCookie, form: filesForm([{ name: 'v.txt', body: 'v' }]) })).status, 403)
    assert.equal((await api('POST', `/api/projects/${p.id}/files/folder`, { cookie: viewerCookie, body: { path: 'v' } })).status, 403)
    assert.equal((await api('POST', `/api/projects/${p.id}/files/move`, { cookie: viewerCookie, body: { from: 'ok.txt', to: 'v.txt' } })).status, 403)
    assert.equal((await api('DELETE', `/api/projects/${p.id}/files/ok.txt`, { cookie: viewerCookie })).status, 403)
    assert.equal((await api('POST', `/api/projects/${p.id}/parts`, { cookie: viewerCookie, body: { name: 'x' } })).status, 403)
    assert.equal((await api('POST', `/api/projects/${p.id}/log`, { cookie: viewerCookie, body: { text: 'x' } })).status, 403)
  })

  it('keeps a parts list with totals in the track', async () => {
    const p = await newProject('Drone LEDs')
    const strip = await api('POST', `/api/projects/${p.id}/parts`, { cookie: ownerCookie, body: { name: 'WS2812B strip', qty: 2, price: 9.5, link: 'https://example.com/strip' } })
    assert.equal(strip.status, 201)
    assert.equal(strip.json.id, 'ws2812b-strip')
    assert.equal(strip.json.status, 'wanted')
    const strip2 = await api('POST', `/api/projects/${p.id}/parts`, { cookie: ownerCookie, body: { name: 'WS2812B strip' } })
    assert.equal(strip2.json.id, 'ws2812b-strip-2')
    assert.equal(strip2.json.qty, 1)
    assert.equal((await api('POST', `/api/projects/${p.id}/parts`, { cookie: ownerCookie, body: { name: 'x', link: 'javascript:alert(1)' } })).status, 400)
    assert.equal((await api('POST', `/api/projects/${p.id}/parts`, { cookie: ownerCookie, body: { name: 'x', status: 'lost' } })).status, 400)

    // Unknown keys in parts.yaml survive edits.
    const file = join(p.path, '.project', 'parts.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('  name: WS2812B strip\n', '  name: WS2812B strip\n  vendor_sku: ABC-1\n'))
    const upd = await api('PATCH', `/api/projects/${p.id}/parts/ws2812b-strip`, { cookie: ownerCookie, body: { status: 'arrived', link: null } })
    assert.equal(upd.status, 200)
    assert.equal(upd.json.status, 'arrived')
    assert.equal(upd.json.link, undefined)
    assert.match(readFileSync(file, 'utf8'), /vendor_sku: ABC-1/)
    assert.equal(core.scroll.query({ project: p.id, type: 'part.updated' })[0].summary, 'WS2812B strip arrived')
    await api('PATCH', `/api/projects/${p.id}/parts/ws2812b-strip`, { cookie: ownerCookie, body: { note: 'blue reel' } })
    assert.equal(core.scroll.query({ project: p.id, type: 'part.updated' }).length, 1)

    const viaTool = await tool('parts.add', { project: p.id, name: 'Solder', price: 4 })
    assert.equal(viaTool.json.result.id, 'solder')
    const updTool = await tool('parts.update', { project: p.id, part: 'solder', status: 'ordered' })
    assert.equal(updTool.json.result.status, 'ordered')

    await step(p.id, { title: 'Frame', outcome: 'Frame', lane: 'you', cost: 30 })
    const paid = await step(p.id, { title: 'Battery', outcome: 'Battery', lane: 'you', cost: 20, spent: 22 })
    assert.ok(paid)

    const list = await api('GET', `/api/projects/${p.id}/parts`, { cookie: ownerCookie })
    assert.equal(list.json.length, 3)
    const detail = await api('GET', `/api/projects/${p.id}`, { cookie: ownerCookie })
    assert.equal(detail.json.parts.length, 3)
    // spent: 2 × 9.5 arrived + 4 ordered + 22 step = 45; toSpend: 30 open cost + 1 strip with no price.
    assert.equal(detail.json.track.spent, 45)
    assert.equal(detail.json.track.toSpend, 30)
    assert.equal(detail.json.track.parts, 3)

    const del = await api('DELETE', `/api/projects/${p.id}/parts/ws2812b-strip-2`, { cookie: ownerCookie })
    assert.deepEqual(del.json, { ok: true })
    assert.equal((await api('DELETE', `/api/projects/${p.id}/parts/nope`, { cookie: ownerCookie })).status, 404)
    assert.equal(core.scroll.query({ project: p.id, type: 'part.removed' }).length, 1)
  })

  it('works out the track, /api/mine in order, and lines written in the chronicle', async () => {
    const p = await newProject('Track Me')
    const yesterday = addDays(today, -1)
    const lastWeek = addDays(today, -7)
    const s1 = await step(p.id, { title: 'Overdue old', outcome: 'x', lane: 'you', due: lastWeek })
    const s2 = await step(p.id, { title: 'Overdue new', outcome: 'x', lane: 'you', due: yesterday })
    const s3 = await step(p.id, { title: 'Due soon', outcome: 'x', lane: 'you', due: addDays(today, 3) })
    const s4 = await step(p.id, { title: 'Waiting', outcome: 'x', lane: 'you', waiting_on: 'DOJ', check_back: today })
    const s5 = await step(p.id, { title: 'Far off', outcome: 'x', lane: 'you', due: addDays(today, 30) })
    const s6 = await step(p.id, { title: 'Agent overdue', outcome: 'x', lane: 'agent', due: yesterday, waiting_on: 'x' })
    await step(p.id, { title: 'Not yet', outcome: 'x', lane: 'you', after: s5.id })
    const r = await api('GET', `/api/projects/${p.id}`, { cookie: ownerCookie })
    const t = r.json.track
    assert.equal(t.mine, 6)
    assert.equal(t.overdue, 3)
    assert.equal(t.waiting, 2)
    assert.equal(t.nextDue, lastWeek)
    assert.deepEqual(t.next, { id: s1.id, title: 'Overdue old', due: lastWeek })
    assert.equal(t.quietDays, 0)
    assert.ok(t.lastMoved)
    // A step waiting on someone is never ready, even in the agent's lane.
    assert.ok(!core.services.ladder.ready(p.id).some((n: any) => n.id === s6.id))

    const listed = (await api('GET', '/api/projects', { cookie: ownerCookie })).json.find((x: any) => x.id === p.id)
    assert.equal(listed.track.overdue, 3)

    const mine = (await api('GET', '/api/mine', { cookie: ownerCookie })).json.filter((m: any) => m.project === p.id)
    assert.deepEqual(mine.map((m: any) => [m.node.id, m.why]), [
      [s1.id, 'overdue'],
      [s2.id, 'overdue'],
      [s3.id, 'due'],
      [s4.id, 'waiting'],
    ])
    assert.equal(mine[0].projectName, 'Track Me')

    // Next shows up on its own when nothing stronger names it.
    const q = await newProject('Quiet One')
    const n1 = await step(q.id, { title: 'First thing', outcome: 'x', lane: 'you' })
    await step(q.id, { title: 'Second thing', outcome: 'x', lane: 'you' })
    const mine2 = (await api('GET', '/api/mine', { cookie: ownerCookie })).json.filter((m: any) => m.project === q.id)
    assert.deepEqual(mine2.map((m: any) => [m.node.id, m.why]), [[n1.id, 'next']])
    const viaTool = await tool('mine.list', {})
    assert.ok(viaTool.json.result.some((m: any) => m.project === q.id && m.why === 'next'))
    // Archived projects drop out.
    await api('PUT', `/api/projects/${q.id}`, { cookie: ownerCookie, body: { status: 'archived' } })
    assert.ok(!(await api('GET', '/api/mine', { cookie: ownerCookie })).json.some((m: any) => m.project === q.id))
    // A viewer sees only projects shared with them.
    assert.ok(!(await api('GET', '/api/mine', { cookie: viewerCookie })).json.some((m: any) => m.project === p.id))

    const log = await api('POST', `/api/projects/${p.id}/log`, { cookie: ownerCookie, body: { text: 'Called the\nlicensing office', node: s4.id } })
    assert.equal(log.status, 201)
    assert.equal(log.json.text, 'Called the licensing office')
    assert.equal(log.json.node, s4.id)
    assert.equal((await api('POST', `/api/projects/${p.id}/log`, { cookie: ownerCookie, body: { text: ' ' } })).status, 400)
    const ledger = core.services.ladder.ledger(p.id)
    assert.equal(ledger[ledger.length - 1].text, 'Called the licensing office')
  })

  it('wakes the Senior to break a project down when voice is present, and creates it cleanly when not', async () => {
    const wakes: any[] = []
    core.services.voice = { enqueueWake: (w: any) => { wakes.push(w); return 1 } }
    const p = await newProject('Kit', { breakdown: true, intent: 'An LED kit for racing drones' })
    assert.equal(wakes.length, 1)
    assert.equal(wakes[0].conv, `senior:${p.id}`)
    assert.equal(wakes[0].source, 'project.breakdown')
    assert.equal(wakes[0].payload.text, 'An LED kit for racing drones')
    delete core.services.voice
    const q = await newProject('Kit Two', { breakdown: true })
    assert.equal(q.id, 'kit-two')
    assert.equal(wakes.length, 1)
  })

  it('refuses a coding errand on a kept project with no repository', async () => {
    const p = await newProject('No Repo')
    await assert.rejects(
      core.services.ophanim.create({ project: p.id, title: 'Write code', brief: 'Write code' }),
      (err: any) => err.status === 400 && /no repository/.test(err.message),
    )
    mkdirSync(join(p.path, '.git'))
    await assert.doesNotReject(core.services.ophanim.create({ project: p.id, title: 'Write code', brief: 'Write code' }))
  })
})
