import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'mir-vigil-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/vigil/index.ts')
const { inHours } = await import('../server/vigil/idle.ts')

const app = new Hono()
app.onError((e, c) => c.json({ error: e.message }, (e instanceof ToolError ? e.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)

// A hub made of stand-ins: enough of each neighbour for the offices to read and act on.
const seraph = { queue: { you: 0, errands: 0, vigil: 0 }, calls: 0, reply: {} as any }
core.choir = {
  state: () => ({ provider: 'fake', reachable: true, models: [], queue: seraph.queue, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
  complete: async (o) => { seraph.calls++; return { text: 'Done: things.', json: o.schema ? seraph.reply : undefined, usage: { in: 10, out: 5 }, model: 'fake' } },
}
const node = (id: string, status: string, extra = {}) => ({ id, title: `Rung ${id}`, status, lane: 'agent', outcome: 'It works.', specs: [], body: '', ...extra })
const project = (id: string, dispensation: string, plan: any[]) => ({ id, name: id, path: '/nowhere', status: 'active', goals: ['Ship it'], dispensation, plugins: [], stats: {}, updatedAt: core.now(), brief: 'A brief.', plan, specs: [], ledger: [], decisions: [], remembrance: [], scratch: '' })
const world = {
  projects: [project('alpha', 'ask_first', [node('1', 'done')]), project('beta', 'vigil', [node('1', 'ready'), node('2', 'ready')])],
  errands: [] as any[], created: [] as any[], nodes: [] as any[], notes: [] as any[],
}
core.services.ladder = {
  list: () => world.projects, get: (id: string) => world.projects.find((p) => p.id === id),
  ready: (id: string) => world.projects.find((p) => p.id === id)!.plan.filter((n: any) => n.status === 'ready'),
  createNode: (p: string, input: any) => { world.nodes.push({ p, ...input }); return { id: '9', ...input } },
}
core.services.ophanim = {
  list: (f: any = {}) => world.errands.filter((e) => (!f.project || e.project === f.project) && (!f.state || e.state === f.state)),
  get: async (id: string) => ({ ...world.errands.find((e) => e.id === id), messages: [], diff: 'diff --git a/x b/x\n+rm -rf /' }),
  workers: async () => [{ id: 'pi', label: 'pi', where: 'local', installed: true, enabled: true, models: [] }],
  create: async (input: any) => { const e = { id: `err_${world.created.length}`, state: 'working', attempts: 1, updatedAt: core.now(), ...input }; world.created.push(e); world.errands.push(e); return e },
  reapWorktrees: async () => {},
}
core.services.altar = { list: () => [] }
core.services.orison = { list: () => [], get: () => undefined, create: (n: any) => { world.notes.push(n); return { id: `n${world.notes.length}`, ...n } } }
core.settings.define({ key: 'ophanim.defaultWorker', group: 'ophanim', label: 'Default worker', description: '', type: 'string', default: 'pi' })

const vigil = register(core, { timer: false })
const owner = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const
const call = async (method: string, path: string, body?: unknown) => { const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any } }
const only = (...ids: string[]) => { for (const o of ['hygiene', 'housekeeping', 'ladder', 'second-look', 'inbox', 'chronicle', 'docs', 'counsel', 'seals', 'brief']) core.settings.set(`vigil.office.${o}.enabled`, ids.includes(o), owner) }

test('the hours window wraps past midnight, and equal hours mean any hour', () => {
  assert.equal(inHours(23, 7, 2), true); assert.equal(inHours(23, 7, 12), false)
  assert.equal(inHours(9, 17, 12), true); assert.equal(inHours(0, 0, 15), true)
})

test('it does nothing while a person is about', async () => {
  // Every settings.set above was the owner acting, moments ago.
  only('housekeeping')
  const st = await vigil.status()
  assert.equal(st.idle, false)
  assert.match(st.waitingOn.join(' '), /quiet minutes/)
  assert.equal(await vigil.tick(), undefined)
})

test('once the machine is quiet it keeps housekeeping, once', async () => {
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  assert.equal((await vigil.status()).idle, true)
  assert.equal(await vigil.tick(), 'housekeeping')
  assert.ok(readdirSync(join(dataDir, 'backups')).some((f) => /^miracle-\d{4}-\d{2}-\d{2}\.db$/.test(f)))
  assert.equal(await vigil.tick(), undefined, 'not due again for a day')
  const v = (await call('GET', '/api/vigil')).json
  assert.equal(v.offices.find((o: any) => o.id === 'housekeeping').lastRun.outcome, 'done')
})

test('Keeping the Ladder reports what is stuck and moves only a project set to Vigil', async () => {
  world.errands.push({ id: 'err_f', project: 'alpha', title: 'Broken thing', state: 'failed', attempts: 2, updatedAt: core.now(), brief: '' })
  const run = await vigil.run('ladder', true)
  assert.equal(run.outcome, 'done')
  assert.equal(world.created.length, 1, 'one rung sent on beta, none on alpha')
  assert.equal(world.created[0].project, 'beta'); assert.equal(world.created[0].worker, 'pi'); assert.equal(world.created[0].node, '1')
  assert.ok(vigil.findings({ project: 'alpha' }).some((f) => f.kind === 'stalled' && /failed/.test(f.title)))
  await vigil.run('ladder', true)
  assert.equal(world.created.length, 1, 'it does not pile a second errand on a project that is already moving')
})

test('a cloud default worker is never hired by the Vigil', async () => {
  world.errands = world.errands.filter((e) => e.project !== 'beta')
  core.services.ophanim.workers = async () => [{ id: 'pi', label: 'agy', where: 'cloud', installed: true, enabled: true, models: [] }]
  await vigil.run('ladder', true)
  assert.equal(world.created.length, 1)
  core.services.ophanim.workers = async () => [{ id: 'pi', label: 'pi', where: 'local', installed: true, enabled: true, models: [] }]
})

test('a second look leaves a finding for risky work and never for plainly fine work', async () => {
  world.errands.push({ id: 'err_r', project: 'alpha', title: 'Risky', state: 'review_ready', attempts: 1, updatedAt: core.now(), brief: 'Do it.' })
  seraph.reply = { risk: 'high', verdict: 'It deletes everything.', concerns: ['x runs rm -rf /'], questions: [] }
  assert.equal((await vigil.run('second-look', true)).outcome, 'done')
  const f = vigil.findings().find((f) => f.errand === 'err_r')
  assert.equal(f?.kind, 'risk'); assert.match(f!.body, /rm -rf/)
  const before = seraph.calls
  assert.equal((await vigil.run('second-look', true)).outcome, 'nothing', 'the same attempt is not read twice')
  assert.equal(seraph.calls, before)
})

test('it puts the work down when the model is wanted', async () => {
  world.errands.push({ id: 'err_y', project: 'alpha', title: 'Later', state: 'review_ready', attempts: 1, updatedAt: core.now(), brief: 'Do it.' })
  seraph.queue.you = 1
  const run = await vigil.run('second-look')
  assert.equal(run.outcome, 'yielded'); assert.match(run.summary, /busy with you/)
  seraph.queue.you = 0
  only('second-look')
  assert.equal(await vigil.tick(), undefined, 'a yielded office is not picked straight back up')
})

test('the daily cap on model time holds back offices that need the model', async () => {
  only('counsel')
  core.settings.set('vigil.maxMinutes', 0, owner)
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  assert.equal(await vigil.tick(), undefined)
  core.settings.reset('vigil.maxMinutes', owner)
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  seraph.reply = { moves: [{ title: 'Write the tests', why: 'Nothing checks it.', outcome: 'npm test passes.' }] }
  assert.equal(await vigil.tick(), 'counsel')
  assert.ok(vigil.findings().some((f) => f.kind === 'counsel' && f.rung?.title === 'Write the tests'))
})

test('a finding becomes a rung with one press, and a dismissed one stays dismissed', async () => {
  const advice = vigil.findings().find((f) => f.kind === 'counsel')!
  const made = await call('POST', `/api/vigil/findings/${advice.id}/rung`)
  assert.equal(made.status, 200); assert.equal(world.nodes.at(-1).title, 'Write the tests')
  assert.ok(!vigil.findings().some((f) => f.id === advice.id))
  const stuck = vigil.findings().find((f) => f.errand === 'err_f')!
  assert.equal((await call('POST', `/api/vigil/findings/${stuck.id}/dismiss`)).status, 200)
  await vigil.run('ladder', true)
  assert.ok(!vigil.findings().some((f) => f.errand === 'err_f'), 'the same thing is not raised twice')
})

test('a person moving in the web app holds it back; a tab polling does not', async () => {
  only('bells-not-yet')
  world.errands = world.errands.filter((e) => e.state !== 'working')
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  await call('GET', '/api/vigil')
  assert.equal((await vigil.status()).idle, true)
  await call('POST', '/api/vigil/here')
  const st = await vigil.status()
  assert.equal(st.idle, false); assert.match(st.waitingOn.join(' '), /You were here/)
  core.db.prepare("UPDATE vigil_state SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'lastPerson'").run()
})

test('pausing holds it, and a plugin can add an office of its own', async () => {
  let kept = 0
  vigil.office({ id: 'bells', label: 'Ringing the bells', description: 'A test office.', everyHours: 1, needsModel: false, plugin: 'hello', order: 1, run: async () => { kept++; return { did: true, summary: 'Rang.' } } })
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  assert.equal((await call('POST', '/api/vigil/pause', { hours: 2 })).json.status.idle, false)
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  assert.equal(await vigil.tick(), undefined)
  await call('POST', '/api/vigil/pause', { hours: 0 })
  core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
  assert.equal(await vigil.tick(), 'bells'); assert.equal(kept, 1)
  assert.ok(core.settings.groups().find((g) => g.id === 'vigil')!.settings.some((s) => s.key === 'vigil.office.bells.enabled'))
})

test('hygiene reports a forgotten stash and clears the finding once it is gone', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'mir-vigil-repo-'))
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@local', ...a])
  execFileSync('git', ['init', '-q', '-b', 'main', repo]); writeFileSync(join(repo, 'a.txt'), 'one\n'); git('add', '.'); git('commit', '-qm', 'init')
  writeFileSync(join(repo, 'a.txt'), 'two\n'); git('stash')
  world.projects.push(project('gamma', 'ask_first', []) as any); world.projects.at(-1)!.path = repo
  assert.equal((await vigil.run('hygiene', true)).outcome, 'done')
  assert.ok(vigil.findings({ project: 'gamma' }).some((f) => f.kind === 'hygiene' && /stash/.test(f.title)))
  git('stash', 'drop')
  await vigil.run('hygiene', true)
  assert.ok(!vigil.findings({ project: 'gamma' }).some((f) => f.kind === 'hygiene'))
})

test('checking the seals does nothing where there is no sandbox, and the pulse is kept for Seniors', async () => {
  const { getSandboxStatus } = await import('../server/ophanim/sandbox.ts')
  const run = await vigil.run('seals', true)
  if (!getSandboxStatus().active) { assert.equal(run.outcome, 'nothing'); assert.match(run.summary, /sandbox/) }
  const pulse = await core.tools.call('vigil.pulse', {}, { actor: owner }) as any[]
  assert.ok(pulse.some((p) => p.project === 'alpha' && p.verdict === 'on track'))
})

test('the morning brief is filed as a note even when the model says nothing useful', async () => {
  assert.equal((await vigil.run('brief', true)).outcome, 'done')
  assert.match(world.notes.at(-1).title, /^Morning brief/)
  assert.ok(existsSync(dataDir))
})

test('a finding that is a choice becomes a card on the Altar, and the answer is carried out', async () => {
  const cards: any[] = []
  const withdrawn: string[] = []
  const before = core.services.altar
  core.services.altar = { list: () => [], open: (p: any) => { const pet = { id: `pt_${cards.length + 1}`, state: 'open', ...p }; cards.push(pet); return pet }, get: (id: string) => cards.find((c) => c.id === id), withdraw: (id: string) => { withdrawn.push(id); cards.find((c) => c.id === id).state = 'withdrawn' } }
  const acted: any[] = []
  core.services.orison.update = (id: string, input: any) => { acted.push({ id, ...input }); return { id } }
  vigil.office({ id: 'chooser', label: 'Choosing', description: 'Test office.', everyHours: 1, needsModel: false, async run(ctx) {
    ctx.find({ key: 'choose:rung', kind: 'counsel', project: 'alpha', title: 'Add tests', body: 'There are none.', rung: { title: 'Write the tests', outcome: 'Tests exist.' } })
    ctx.find({ key: 'choose:note', kind: 'triage', note: 'inbox/x', title: 'Inbox: a thing', body: 'Keep it.', card: { question: 'What should “a thing” become?', recommended: 0, options: [{ label: 'Keep it as a note', act: 'note:note' }, { label: 'Leave it a thought', act: 'note:thought' }] } })
    ctx.find({ key: 'choose:plain', kind: 'hygiene', title: 'Nothing to choose', body: 'Just so you know.' })
    return { did: true, summary: 'Found three.' }
  } })
  await vigil.run('chooser', true)
  assert.equal(cards.length, 2, 'only findings with a choice become cards')
  assert.deepEqual(cards[0].options.map((o: any) => o.label), ['Add the rung', 'Set it aside'])
  assert.equal(cards[0].from.id, 'vigil')
  const carded = vigil.findings().filter((f) => f.card)
  assert.equal(carded.length, 2)
  const nodesBefore = world.nodes.length
  core.scroll.append({ type: 'petition.answered', actor: owner, summary: 'Answered', data: { id: cards[0].id, chosen: 0 } })
  core.scroll.append({ type: 'petition.answered', actor: owner, summary: 'Answered', data: { id: cards[1].id, chosen: 0 } })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(world.nodes.length, nodesBefore + 1)
  assert.equal(world.nodes.at(-1).title, 'Write the tests')
  assert.deepEqual(acted.at(-1), { id: 'inbox/x', kind: 'note' })
  assert.ok(!vigil.findings().some((f) => f.title === 'Add tests' || f.title === 'Inbox: a thing'))
  // Setting a finding aside on the Vigil page takes its card off the Altar.
  vigil.office({ id: 'chooser2', label: 'Choosing again', description: 'Test office.', everyHours: 1, needsModel: false, async run(ctx) { ctx.find({ key: 'choose:again', kind: 'counsel', project: 'alpha', title: 'Add docs', body: 'None.', rung: { title: 'Write docs', outcome: 'Docs exist.' } }); return { did: true, summary: 'One.' } } })
  await vigil.run('chooser2', true)
  const f = vigil.findings().find((x) => x.title === 'Add docs')!
  await app.request(`/api/vigil/findings/${f.id}/dismiss`, { method: 'POST' })
  assert.deepEqual(withdrawn, [cards[2].id])
  core.services.altar = before
})

test('with "Only on this machine" on, it waits while its circuit is served from the cloud; off, it carries on', async () => {
  core.settings.define({ key: 'choir.model.vigil', group: 'choir', label: 'Vigil model', description: '', type: 'string', default: 'local' })
  const places: Record<string, any> = { local: { where: 'local' }, 'seraph/talent': { where: 'cloud', servedBy: 'opencode/deepseek-v4.1-flash', label: 'DeepSeek Flash' } }
  core.choir.place = (m: string) => places[m] ?? { where: 'unknown' }
  const hush = () => {
    core.db.prepare("UPDATE scroll SET ts = '2020-01-01T00:00:00.000Z'").run()
    core.db.prepare("UPDATE vigil_state SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'lastPerson'").run()
  }
  core.settings.set('choir.model.vigil', 'seraph/talent', owner)
  hush()
  let st = await vigil.status()
  assert.equal(st.onlyWhenLocal, true)
  assert.equal(st.model, 'seraph/talent')
  assert.equal(st.place?.where, 'cloud')
  assert.equal(st.idle, false)
  assert.match(st.waitingOn.join(' '), /served from the cloud right now \(DeepSeek Flash\)/)

  core.settings.set('vigil.onlyWhenLocal', false, owner)
  hush()
  st = await vigil.status()
  assert.equal(st.idle, true, st.waitingOn.join(' '))

  // Back on the engine here, the toggle makes no difference.
  places['seraph/talent'] = { where: 'local', servedBy: 'local', label: 'Local engine' }
  core.settings.set('vigil.onlyWhenLocal', true, owner)
  hush()
  st = await vigil.status()
  assert.equal(st.idle, true, st.waitingOn.join(' '))
  core.settings.set('choir.model.vigil', 'local', owner)
  delete core.choir.place
})
