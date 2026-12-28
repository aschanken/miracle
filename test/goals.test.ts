// Goals as trees: the interview, the drawing, the work and the changes to it. The model is a script and workers never
// run here: an errand is moved along by hand, which is all the goal sees of one.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { Hono } from 'hono'
import type { Goal, GoalTask } from '../shared/types.ts'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-goals-'))
const dataDir = join(tmpRoot, 'data')
mkdirSync(dataDir, { recursive: true })
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerGitcare } = await import('../server/gitcare/index.ts')
const { register: registerGoals } = await import('../server/goals/index.ts')
const { compare, loopIn, thin } = await import('../server/goals/tree.ts')
const { readTree, untangle } = await import('../server/goals/ask.ts')

let app: Hono
let core: ReturnType<typeof makeCore>
/** what the model says next, by the start of the call's label */
let script: Record<string, any> = {}
let asked: { label: string; user: string; system: string }[] = []
let up = true
const errands: any[] = []

async function api(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/projects${path ? `/${path}` : ""}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, json: (() => { try { return JSON.parse(text) } catch { return null } })() as any }
}
const ok = async (method: string, path: string, body?: unknown): Promise<any> => { const r = await api(method, path, body); assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.json)}`); return r.json }
const rest = () => core.services.goals.settle()
const by = (g: Goal, title: string): GoalTask => { const t = g.tasks.find((x) => x.title === title); assert.ok(t, `no task ${title} in ${g.tasks.map((x) => x.title)}`); return t }
const states = (g: Goal) => Object.fromEntries(g.tasks.map((t) => [t.title, t.state]))

const MUSTANG = [
  { key: 'spark', title: 'Check for spark', kind: 'hands', why: 'You know whether the ignition works.', needs: [], steps: ['Pull a plug', 'Crank and look for a blue spark'], guess: false, size: 's', done_when: '', question: '', options: [], look_in: '' },
  { key: 'pump', title: 'Find the fuel pump part', kind: 'look', why: 'You know what to buy.', needs: [], steps: [], guess: false, size: 's', done_when: '', question: 'Which fuel pump fits a 1968 Mustang 289?', options: [], look_in: 'world' },
  { key: 'who', title: 'Choose who does the brakes', kind: 'think', why: 'The brakes have an owner.', needs: [], steps: [], guess: false, size: 's', done_when: '', question: 'Do the brakes yourself?', options: [{ label: 'Myself', why: 'cheap' }, { label: 'A shop', why: 'quick' }], look_in: '' },
  { key: 'fix', title: 'Fix what the checks show', kind: 'hands', why: 'The engine runs.', needs: ['spark', 'pump'], steps: [], guess: true, size: 'l', done_when: '', question: '', options: [], look_in: '' },
  { key: 'drive', title: 'Drive it round the block', kind: 'hands', why: 'It drives.', needs: ['fix', 'who', 'spark'], steps: ['Bring a fire extinguisher'], guess: false, size: 's', done_when: '', question: '', options: [], look_in: '' },
]
async function drawn(project: string, words = 'Help me get my Mustang running again', tasks: any[] = MUSTANG): Promise<Goal> {
  script = {
    Asking: [{ enough: false, question: 'When did it last run?', why: 'It tells how long the fuel sat.', options: [{ label: 'This year', hint: '' }, { label: 'Years ago', hint: 'The fuel is bad' }, { label: 'Other', hint: '' }], many: false, left: 1 }],
    Saying: { title: 'Mustang running again', says: 'You want to drive your Mustang.', done: ['It drives round the block'], limits: [], leave: [] },
    'Drawing the tree': { tasks },
  }
  const g = await ok('POST', `${project}/goals`, { words })
  await rest()
  await ok('POST', `${project}/goals/${g.id}/enough`)
  await rest()
  await ok('POST', `${project}/goals/${g.id}/draw`)
  await rest()
  return ok('GET', `${project}/goals/${g.id}`)
}
const newProject = async (name: string) => (await ok('POST', '', { name })).id as string

before(() => {
  app = new Hono()
  core = makeCore(app)
  app.onError((err: any, c) => c.json({ error: err.message }, (err.status ?? 500) as any))
  app.use('/api/*', (c, next) => requireActor(c, next))
  registerLadder(core)
  registerGitcare(core, { gh: (async () => ({ ok: false, out: '', err: '' })) as any, restMs: 60_000 })
  registerGoals(core, { soonMs: 5, quiet: true })
  core.choir = {
    state: () => ({ provider: 'seraph', reachable: up, localReachable: up }) as any,
    complete: async (o: any) => {
      asked.push({ label: o.label, system: o.messages[0].content, user: o.messages.at(-1).content })
      const k = Object.keys(script).sort((a, b) => b.length - a.length).find((x) => o.label.startsWith(x))
      let v = k ? script[k] : undefined
      if (Array.isArray(v)) v = v.length > 1 ? v.shift() : v[0]
      if (typeof v === 'function') v = await v(o)
      if (v instanceof Error) throw v
      if (v === undefined) throw new Error(`nothing scripted for ${o.label}`)
      return { text: typeof v === 'string' ? v : JSON.stringify(v), ...(typeof v === 'string' ? {} : { json: v }), usage: { in: 1, out: 1 }, model: 'test' }
    },
  } as any
  const move = (e: any, to: string, more: any = {}) => { const from = e.state; Object.assign(e, more, { state: to }); core.scroll.append({ type: 'errand.state', project: e.project, errand: e.id, summary: `${from} -> ${to}`, data: { from, to } }); return e }
  core.services.ophanim = {
    list: ({ project, removed }: any = {}) => errands.filter((e) => (!project || e.project === project) && (removed === 'with' || !e.removedAt)).slice().reverse(),
    create: async (i: any) => { const e = { id: `err_${errands.length + 1}`, state: 'queued', attempts: 0, ...i }; errands.push(e); core.scroll.append({ type: 'errand.created', project: i.project, errand: e.id, summary: 'created' }); return e },
    start: async (id: string) => move(errands.find((e) => e.id === id), 'queued'),
    stop: async (id: string) => move(errands.find((e) => e.id === id), 'stopped'),
    approve: async (id: string, actor: any) => { const e = errands.find((x) => x.id === id); core.services.ladder.setNodeStatus(e.project, e.node, 'done', id, actor); return move(e, 'done') },
    reject: async (id: string) => move(errands.find((e) => e.id === id), 'queued'),
    move,
  }
})
beforeEach(() => { up = true; asked = [] })
after(async () => { await rest(); await core.services.gitcare.settle(); rmSync(tmpRoot, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref() })

describe('the shape of a tree', () => {
  it('finds circles, thins links and says what changed', () => {
    const t = (id: string, ...needs: string[]) => ({ id, needs })
    assert.equal(loopIn([t('a'), t('b', 'a'), t('c', 'a', 'b')]), undefined)
    assert.deepEqual(loopIn([t('a', 'c'), t('b', 'a'), t('c', 'b')])?.sort(), ['a', 'b', 'c'])
    assert.deepEqual(thin([t('a'), t('b', 'a'), t('c', 'a', 'b')])[2].needs, ['b'])
    const d = (id: string, title: string, needs: string[] = []) => ({ id, title, kind: 'hands' as const, why: '', needs, steps: [] })
    assert.deepEqual(compare([d('1', 'A'), d('2', 'B')], [d('1', 'A2'), d('3', 'C', ['1'])]), { added: ['3'], removed: [{ id: '2', title: 'B' }], changed: [{ id: '1', what: ['its name'] }] })
  })
  it('reads a model’s tree warily', () => {
    const r = readTree([{ key: 'a', title: 'A', kind: 'hands', needs: ['b', 'ghost'] }, { key: 'b', title: 'B', kind: 'wat', needs: ['a'] }, { title: '' }], '4')
    assert.deepEqual(r.tasks.map((t) => t.id), ['4.1', '4.2'])
    assert.equal(r.wrong.length, 2)
    assert.equal(loopIn(untangle(r.tasks)), undefined)
  })
})

describe('from an idea to a tree', () => {
  it('asks, lets an answer be taken back, says the goal back and draws it; the plan stays empty until it is approved', async () => {
    const p = await newProject('Mustang')
    script = { Asking: [
      { enough: false, question: 'When did it last run?', why: 'x', options: [{ label: 'This year', hint: '' }, { label: 'Years ago', hint: 'Old fuel' }, { label: 'Other', hint: '' }], many: false, left: 2 },
      { enough: false, question: 'What do you want to spend?', why: 'x', options: [], many: false, left: 0 },
      { enough: true, question: '', why: '', options: [], many: false, left: 0 },
    ], Saying: { title: 'Mustang running again', says: 'You want to drive it.', done: ['It drives'], limits: ['Under $500'], leave: [] }, 'Drawing the tree': { tasks: MUSTANG } }
    let g: Goal = await ok('POST', `${p}/goals`, { words: 'Help me get my Mustang running again' })
    assert.equal(g.stage, 'asking')
    assert.equal(g.busy?.what, 'asking')
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(g.ask?.text, 'When did it last run?')
    assert.deepEqual(g.ask?.options, [{ label: 'This year' }, { label: 'Years ago', hint: 'Old fuel' }])
    await ok('POST', `${p}/goals/${g.id}/answer`, { question: g.ask!.id, answer: 'Years ago' })
    assert.equal((await api('POST', `${p}/goals/${g.id}/answer`, { question: 'q1', answer: 'again' })).status, 409)
    await rest()
    g = await ok('POST', `${p}/goals/${g.id}/back`)
    assert.equal(g.ask?.text, 'When did it last run?')
    assert.equal(g.interview.length, 0)
    script.Asking = script.Asking.length > 1 ? script.Asking : [{ enough: false, question: 'What do you want to spend?', why: 'x', options: [], many: false, left: 0 }, { enough: true, question: '', why: '', options: [], many: false, left: 0 }]
    await ok('POST', `${p}/goals/${g.id}/answer`, { question: g.ask!.id, answer: '2019' })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    if (g.stage === 'asking') { await ok('POST', `${p}/goals/${g.id}/enough`); await rest(); g = await ok('GET', `${p}/goals/${g.id}`) }
    assert.equal(g.stage, 'told')
    assert.equal(g.title, 'Mustang running again')
    assert.ok(asked.at(-1)!.user.includes('Answered: 2019'))
    await ok('POST', `${p}/goals/${g.id}/draw`)
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(g.stage, 'drawn')
    assert.deepEqual(states(g), { 'Check for spark': 'ready', 'Find the fuel pump part': 'ready', 'Choose who does the brakes': 'ready', 'Fix what the checks show': 'guess', 'Drive it round the block': 'waiting' })
    assert.equal(by(g, 'Drive it round the block').needs.length, 2, 'the link that another path already says is dropped')
    assert.equal((await ok('GET', p)).plan.length, 0)
    // a new plan step made elsewhere does not take the goal's place
    const n = await ok('POST', `${p}/plan`, { title: 'Something else' })
    assert.notEqual(n.id, g.id)
  })
  it('says what went wrong and can go on', async () => {
    const p = await newProject('Trouble')
    script = { Asking: new Error('the engine fell over') }
    const g = await ok('POST', `${p}/goals`, { words: 'Build a shed' })
    await rest()
    const now: Goal = await ok('GET', `${p}/goals/${g.id}`)
    assert.match(now.trouble!, /could not think of the next question/)
    assert.equal(now.busy, undefined)
    script = { Asking: { enough: false, question: 'How big?', why: '', options: [], many: false, left: 1 } }
    assert.equal((await ok('POST', `${p}/goals/${g.id}/again`)).busy.what, 'asking')
    await rest()
    assert.equal((await ok('GET', `${p}/goals/${g.id}`)).ask.text, 'How big?')
    assert.equal((await api('POST', `${p}/goals/${g.id}/again`)).status, 200)
  })
  it('works without a model: plain questions, and a tree to build by hand', async () => {
    const p = await newProject('By hand')
    up = false
    let g: Goal = await ok('POST', `${p}/goals`, { words: 'Build a shed' })
    for (let i = 0; i < 3; i++) { await rest(); g = await ok('GET', `${p}/goals/${g.id}`); await ok('POST', `${p}/goals/${g.id}/answer`, { question: g.ask!.id, answer: `answer ${i}` }) }
    await rest()
    g = await ok('POST', `${p}/goals/${g.id}/draw`)
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(g.stage, 'drawn')
    assert.match(g.trouble!, /No model/)
    assert.equal(asked.length, 0)
    g = await ok('POST', `${p}/goals/${g.id}/tasks`, { title: 'Pour the slab', kind: 'hands', needs: [g.tasks[0].id], steps: ['Dig', 'Pour'] })
    assert.deepEqual(by(g, 'Pour the slab').steps.map((s) => s.text), ['Dig', 'Pour'])
    assert.equal((await api('PATCH', `${p}/goals/${g.id}/tasks/${g.tasks[0].id}`, { needs: [by(g, 'Pour the slab').id] })).status, 409)
    g = await ok('POST', `${p}/goals/${g.id}/approve`)
    assert.equal(g.stage, 'going')
  })
})

describe('working through a tree', () => {
  it('goes from approval to the record, with a redraw when the guess is known', async () => {
    const p = await newProject('Car')
    let g = await drawn(p)
    script['Finding something out'] = 'Any pump for a small-block Ford fits.'
    g = await ok('POST', `${p}/goals/${g.id}/approve`)
    assert.equal(g.stage, 'going')
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    const pump = by(g, 'Find the fuel pump part')
    assert.equal(pump.state, 'try')
    assert.match(pump.findings!.text, /Nothing was looked up/)
    const mine = (await (await app.request('/api/mine')).json()) as any[]
    assert.deepEqual(mine.filter((m) => m.project === p).map((m) => [m.node.title, m.goal?.id]).sort(), [['Check for spark', g.id], ['Choose who does the brakes', g.id]])
    assert.equal((await api('POST', `${p}/goals/${g.id}/tasks/${by(g, 'Drive it round the block').id}/decide`, { answer: 'x' })).status, 409)

    await ok('POST', `${p}/goals/${g.id}/tasks/${pump.id}/agree`, { agree: true })
    g = await ok('POST', `${p}/goals/${g.id}/tasks/${by(g, 'Choose who does the brakes').id}/decide`, { answer: 'A shop' })
    assert.equal(by(g, 'Choose who does the brakes').answer, 'A shop')
    assert.match(readFileSync(join((await ok('GET', p)).path, '.project/decisions.md'), 'utf8'), /A shop/)
    const spark = by(g, 'Check for spark'), fix = by(g, 'Fix what the checks show'), drive = by(g, 'Drive it round the block')
    g = await ok('POST', `${p}/goals/${g.id}/tasks/${spark.id}/step`, { step: '0', done: true })
    assert.equal(by(g, 'Check for spark').steps[0].state, 'done')
    script.Redrawing = (o: any) => {
      assert.match(o.messages[1].content, /No spark at all/)
      const row = (t: GoalTask, more: any = {}) => ({ key: t.id, title: t.title, kind: t.kind, why: t.why, needs: t.needs, steps: t.steps.map((s) => s.text), guess: false, size: t.size ?? 's', done_when: '', question: t.question ?? '', options: t.options ?? [], look_in: '', ...more })
      return { says: 'The coil is dead, so there is one more thing to buy.', tasks: [
        row(spark, { title: 'I renamed a finished task' }), row(fix, { title: 'Fit the new coil', steps: ['Unplug the battery', 'Swap the coil'], needs: ['coil'] }), row(drive),
        { key: 'coil', title: 'Buy a coil', kind: 'hands', why: 'You have it.', needs: [spark.id], steps: [], guess: false, size: 's', done_when: '', question: '', options: [], look_in: '' },
      ] }
    }
    await ok('POST', `${p}/goals/${g.id}/tasks/${spark.id}/done`, { done: true, note: 'No spark at all' })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.ok(g.redraw, JSON.stringify(g.trouble))
    assert.equal(g.asks, 'redraw')
    assert.equal(g.redraw.added.length, 1)
    assert.deepEqual(g.redraw.removed, [])
    assert.deepEqual(g.redraw.changed.map((c) => c.id), [fix.id])
    assert.equal(g.redraw.tasks.find((t) => t.id === spark.id)!.title, 'Check for spark')
    assert.equal(by(g, 'Fix what the checks show').state, 'guess')
    g = await ok('POST', `${p}/goals/${g.id}/redraw`, { accept: true })
    assert.equal(by(g, 'Buy a coil').state, 'ready')
    assert.equal(by(g, 'Fit the new coil').state, 'waiting')
    assert.equal(by(g, 'Find the fuel pump part').state, 'done', 'a finished task the model forgot stays')

    script.Writing = 'You bought a coil and it runs.'
    for (const t of ['Buy a coil', 'Fit the new coil', 'Drive it round the block']) g = await ok('POST', `${p}/goals/${g.id}/tasks/${by(g, t).id}/done`, { done: true })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(g.stage, 'done')
    assert.equal(g.record, 'You bought a coil and it runs.')
    assert.equal((await ok('GET', '')).find((x: any) => x.id === p).trees[0].stage, 'done')
  })

  it('runs its own coding tasks in turn, shows their steps, and copes with failure and undo', async () => {
    const p = await newProject('App')
    const row = (key: string, title: string, needs: string[], steps: string[]) => ({ key, title, kind: 'code', why: `${title}.`, needs, steps, guess: false, size: 'm', done_when: 'npm test', question: '', options: [], look_in: '' })
    let g = await drawn(p, 'Make an app', [row('a', 'Lay the ground', [], ['Make the folder', 'Write the page', 'Test it']), row('b', 'Add the button', ['a'], ['Draw it'])])
    const [a, b] = g.tasks
    await ok('POST', `${p}/goals/${g.id}/approve`)
    await rest()
    const mine = () => errands.filter((e) => e.project === p)
    assert.equal(mine().length, 1)
    assert.equal(mine()[0].node, a.id)
    assert.match(mine()[0].brief, /1\. Make the folder\n2\. Write the page/)
    assert.match(mine()[0].brief, /leave them: Add the button/)
    core.services.ophanim.move(mine()[0], 'working', { progress: { done: ['1. Make the folder'], doing: 'Step 2: writing', next: [], percent: 40, at: '' } })
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.deepEqual(by(g, a.title).steps.map((s) => s.state), ['done', 'doing', 'todo'])
    assert.equal((await api('DELETE', `${p}/goals/${g.id}/tasks/${a.id}`)).status, 409)
    core.services.ophanim.move(mine()[0], 'failed', { summary: 'The tests never passed.\n\nMore.' })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(by(g, a.title).state, 'stuck')
    assert.equal(by(g, a.title).trouble, 'The tests never passed.')
    assert.equal(mine().length, 1, 'a failed task is not begun again by itself')
    await ok('POST', `${p}/goals/${g.id}/tasks/${a.id}/start`)
    core.services.ophanim.move(mine()[0], 'review_ready', { summary: 'Done.' })
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(by(g, a.title).state, 'try')
    assert.deepEqual(by(g, a.title).steps.map((s) => s.state), ['done', 'done', 'done'])
    await core.services.ophanim.approve(mine()[0].id, { kind: 'you', id: 'dev', role: 'owner' })
    await rest()
    assert.equal(mine().length, 2)
    assert.equal(mine()[1].node, b.id)

    core.scroll.append({ type: 'history.undone', actor: { kind: 'you', id: 'dev', role: 'owner' } as any, project: p, summary: 'x', data: { task: a.id, out: true } })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(by(g, a.title).state, 'stuck')
    assert.match(by(g, a.title).trouble!, /took this work back out/)
    core.scroll.append({ type: 'history.undone', project: p, summary: 'x', data: { task: a.id, out: false } })
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(by(g, a.title).state, 'done')
    g = await ok('POST', `${p}/goals/${g.id}/rest`)
    assert.equal(g.stage, 'resting')
    assert.equal((await api('DELETE', `${p}/goals/${g.id}`)).status, 200)
    assert.equal(mine()[1].state, 'stopped')
    assert.deepEqual(await ok('GET', `${p}/goals`), [])
    assert.ok(existsSync(join((await ok('GET', p)).path, '.project/.history/goals', g.id, `${a.id}.md`)))
  })

  it('leaves a task alone when its errand was removed, until it is started again or the errand is put back', async () => {
    const p = await newProject('Removed')
    const row = (key: string, title: string) => ({ key, title, kind: 'code', why: `${title}.`, needs: [], steps: ['Do it'], guess: false, size: 's', done_when: '', question: '', options: [], look_in: '' })
    let g = await drawn(p, 'Make a page', [row('a', 'Write the page')])
    const [a] = g.tasks
    await ok('POST', `${p}/goals/${g.id}/approve`)
    await rest()
    const mine = () => errands.filter((e) => e.project === p)
    const put = (e: any, removedAt?: string) => { e.removedAt = removedAt; core.scroll.append({ type: removedAt ? 'errand.removed' : 'errand.restored', project: p, summary: 'x', data: { ids: [e.id] } }) }
    core.services.ophanim.move(mine()[0], 'review_ready', { summary: 'Done.' })
    put(mine()[0], core.now())
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.equal(by(g, a.title).state, 'stuck')
    assert.match(by(g, a.title).trouble!, /was removed/)
    assert.equal(mine().length, 1, 'it is not sent again by itself')

    put(mine()[0])
    await rest()
    assert.equal(by(await ok('GET', `${p}/goals/${g.id}`), a.title).state, 'try')

    put(mine()[0], core.now())
    await ok('POST', `${p}/goals/${g.id}/tasks/${a.id}/start`)
    assert.equal(mine().length, 2)
    assert.equal(by(await ok('GET', `${p}/goals/${g.id}`), a.title).state, 'working')
  })

  it('is broken down as far as the person asks, before and after there is a tree', async () => {
    const p = await newProject('Detail')
    const row = (key: string, title: string, needs: string[] = []) => ({ ...MUSTANG[0], key, title, kind: 'hands', needs, steps: ['Do it'], guess: false })
    script.Asking = { enough: false, question: 'What does it look like when it is done?', why: '', options: [], many: false, left: 5 }
    let g: Goal = await ok('POST', `${p}/goals`, { words: 'Sort out the shed', detail: 'fine' })
    await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.deepEqual([g.detail, g.left], ['fine', 5])
    assert.match(asked.at(-1)!.system, /never more than 9/)
    g = await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'broad' })
    assert.deepEqual([g.detail, g.left, g.stage], ['broad', 2, 'asking'])
    assert.equal((await api('POST', `${p}/goals/${g.id}/detail`, { detail: 'huge' })).status, 400)

    script['Saying a goal back'] = { title: 'Sort out the shed', says: 'You want it sorted.', done: ['It is tidy'], limits: [], leave: [] }
    script['Drawing the tree'] = { tasks: [row('a', 'Clear it'), row('b', 'Fill it', ['a'])] }
    await ok('POST', `${p}/goals/${g.id}/enough`); await rest()
    await ok('POST', `${p}/goals/${g.id}/draw`); await rest()
    assert.match(asked.at(-1)!.system, /usually 2 to 5 tasks/)
    g = await ok('POST', `${p}/goals/${g.id}/approve`)
    const [a, b] = g.tasks
    await ok('POST', `${p}/goals/${g.id}/tasks/${a.id}/done`, { done: true })

    script['Redrawing the tree'] = new Error('the engine fell over')
    await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'fine' }); await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.ok(g.trouble)
    assert.deepEqual([g.detail, g.recut], ['broad', 'fine'], 'nothing changed, so the level did not')
    script['Redrawing the tree'] = { says: 'Split in two.', tasks: [row(a.id, 'Clear it'), row('shelves', 'Put up shelves', [a.id]), row('boxes', 'Label the boxes', ['shelves'])] }
    await ok('POST', `${p}/goals/${g.id}/again`); await rest()
    assert.match(asked.at(-1)!.system, /Only the level of detail changes/)
    assert.match(asked.at(-1)!.system, /usually 9 to 18 tasks/)
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.deepEqual([g.detail, g.redraw!.detail, g.redraw!.because, g.redraw!.removed.map((r) => r.id)], ['broad', 'fine', 'You asked for more detail.', [b.id]])
    g = await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'broad' })
    assert.equal(g.redraw, undefined, 'choosing the old level again takes the offer back')
    g = await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'fine' })
    assert.equal(g.busy?.what, 'redrawing')
    await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'broad' }); await rest()
    g = await ok('GET', `${p}/goals/${g.id}`)
    assert.deepEqual([g.detail, g.recut, g.redraw, g.busy], ['broad', undefined, undefined, undefined], 'and stops one under way')
    await ok('POST', `${p}/goals/${g.id}/detail`, { detail: 'fine' }); await rest()
    g = await ok('POST', `${p}/goals/${g.id}/redraw`, { accept: true })
    assert.equal(g.detail, 'fine')
    assert.deepEqual(g.tasks.map((t) => [t.title, t.state]), [['Clear it', 'done'], ['Put up shelves', 'ready'], ['Label the boxes', 'waiting']])
  })

  it('changes a tree by hand while it is in use', async () => {
    const p = await newProject('Hands')
    let g = await drawn(p, 'Tidy up', [MUSTANG[0], { ...MUSTANG[4], needs: ['spark'] }])
    g = await ok('POST', `${p}/goals/${g.id}/approve`)
    const [low, high] = g.tasks
    g = await ok('POST', `${p}/goals/${g.id}/tasks`, { title: 'In between', kind: 'hands', needs: [low.id], feeds: [high.id] })
    const mid = by(g, 'In between')
    assert.deepEqual(by(g, high.title).needs, [mid.id])
    g = await ok('PATCH', `${p}/goals/${g.id}/tasks/${low.id}`, { waitingOn: 'Dale’s gauge', steps: ['Crank and look for a blue spark', 'New one'], due: '2027-01-02' })
    assert.equal(by(g, low.title).state, 'waiting')
    assert.equal(by(g, low.title).due, '2027-01-02')
    assert.equal((await api('PATCH', `${p}/goals/${g.id}/tasks/${low.id}`, { needs: [high.id] })).status, 409)
    g = await ok('DELETE', `${p}/goals/${g.id}/tasks/${mid.id}`)
    assert.deepEqual(by(g, high.title).needs, [low.id])
    g = await ok('PATCH', `${p}/goals/${g.id}/tasks/${low.id}`, { feeds: [] })
    assert.deepEqual(by(g, high.title).needs, [])
    g = await ok('POST', `${p}/goals/${g.id}/tasks/${low.id}/done`, { done: true })
    assert.equal(by(g, low.title).waitingOn, undefined)
    assert.equal((await api('DELETE', `${p}/goals/${g.id}/tasks/${low.id}`)).status, 409)
  })
})

describe('plans from before', () => {
  it('shows an older plan as resting goals, starts nothing, and works through it when told to', async () => {
    const p = await newProject('Old')
    const root = await ok('POST', `${p}/plan`, { title: 'The hub', outcome: 'It runs' })
    const part = await ok('POST', `${p}/plan`, { title: 'Sign in', parent: root.id })
    const s1 = await ok('POST', `${p}/plan`, { title: 'The form', parent: part.id })
    const s2 = await ok('POST', `${p}/plan`, { title: 'The session', parent: part.id, after: s1.id })
    await rest()
    const [glance] = await ok('GET', `${p}/goals`)
    assert.deepEqual([glance.id, glance.stage, glance.total], [root.id, 'resting', 1])
    let g: Goal = await ok('GET', `${p}/goals/${root.id}`)
    assert.equal(g.old, true)
    assert.deepEqual(g.tasks[0].steps.map((s) => [s.node, s.state]), [[s1.id, 'todo'], [s2.id, 'todo']])
    assert.equal(errands.filter((e) => e.project === p).length, 0)
    g = await ok('POST', `${p}/goals/${root.id}/approve`)
    assert.equal(g.old, undefined)
    await rest()
    assert.deepEqual(errands.filter((e) => e.project === p).map((e) => e.node), [s1.id])
    await core.services.ophanim.approve(errands.at(-1).id, { kind: 'you', id: 'dev', role: 'owner' })
    await rest()
    assert.deepEqual(errands.filter((e) => e.project === p).map((e) => e.node), [s1.id, s2.id])
  })
})
