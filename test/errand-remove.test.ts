import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-remove-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')

const you = { kind: 'you', id: 'ash' } as const
const guest = { kind: 'you', id: 'cait', role: 'member' } as any
const app = new Hono()
let actor: any = you
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', async (c, next) => { (c as any).set('actor', actor); await next() })
const core = makeCore(app)
const rung: any = { id: '1.1', status: 'todo' }
core.services.ladder = {
  get: (id: string) => ({ id, path: dataDir }),
  node: (_p: string, n: string) => (n === rung.id ? rung : undefined),
  setNodeStatus: (_p: string, _n: string, status: string, errand?: string) => { rung.status = status; if (errand !== undefined) rung.errand = errand || undefined },
}
registerAltar(core)
registerOphanim(core)
const oph = core.services.ophanim
after(async () => { await oph.dispose(); rmSync(dataDir, { recursive: true, force: true }) })

const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })
  return { status: r.status, body: await r.json() as any }
}
const make = (title: string, node?: string) => oph.create({ project: 'p', title, brief: 'do it', worker: 'mock', node }, you)
const setState = (id: string, state: string) => core.db.prepare('UPDATE errands SET state = ? WHERE id = ?').run(state, id)
const ids = (r: any) => r.body.map((e: any) => e.id)

it('takes errands off every list, keeps their records, and puts them back', async () => {
  const a = await make('One'), b = await make('Two'), c = await make('Three')
  setState(a.id, 'done'); setState(b.id, 'failed')
  const gone = await call('POST', '/api/errands/remove', { ids: [a.id, b.id] })
  assert.deepEqual(ids(gone), [a.id, b.id])
  assert.deepEqual(ids(await call('GET', '/api/errands')), [c.id])
  assert.deepEqual(oph.list({ project: 'p' }).map((e: any) => e.id), [c.id])
  assert.equal(oph.list({ removed: 'with' }).length, 3)
  assert.deepEqual(ids(await call('GET', '/api/errands?removed=1')).sort(), [a.id, b.id].sort())
  const kept = await call('GET', `/api/errands/${a.id}`)
  assert.equal(kept.body.brief, 'do it')
  assert.ok(kept.body.removedAt)
  assert.equal(core.scroll.query({ type: 'errand.removed' }).length, 1, 'one line, however many went')

  await call('POST', '/api/errands/restore', { ids: [a.id, b.id] })
  const back = oph.list({}).find((e: any) => e.id === b.id)
  assert.equal(back.state, 'failed')
  assert.equal(back.removedAt, undefined)
})

it('refuses work on a removed errand until it is put back', async () => {
  const e = await make('Quiet')
  await oph.remove([e.id], you)
  for (const [act, body] of [['start', {}], ['message', { text: 'hello' }], ['approve', {}], ['reject', { reason: 'no' }]] as const) {
    assert.equal((await call('POST', `/api/errands/${e.id}/${act}`, body)).status, 409, act)
  }
})

it('closes the cards of a blocked errand and frees its rung', async () => {
  const e = await make('Blocked', '1.1')
  setState(e.id, 'blocked')
  Object.assign(rung, { status: 'blocked', errand: e.id })
  core.services.altar.open({ project: 'p', errand: e.id, from: { kind: 'agent', id: `worker:${e.id}` }, question: 'May I?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, undoable: false })
  assert.equal(core.services.altar.list({ state: 'open' }).length, 1)
  await oph.remove([e.id], you)
  assert.equal(core.services.altar.list({ state: 'open' }).length, 0)
  assert.equal(rung.status, 'todo')
  assert.equal(rung.errand, undefined)
  assert.equal((await oph.get(e.id)).state, 'stopped')
})

it('gives a finished rung nothing to redo, and one under review its errand back', async () => {
  const e = await make('Review', '1.1')
  setState(e.id, 'review_ready')
  Object.assign(rung, { status: 'review_ready', errand: e.id })
  await oph.remove([e.id], you)
  assert.equal(rung.status, 'todo')
  assert.equal(oph.list({ state: 'review_ready' }).length, 0)
  oph.putBack([e.id], you)
  assert.deepEqual([rung.status, rung.errand, (await oph.get(e.id)).state], ['review_ready', e.id, 'review_ready'])

  setState(e.id, 'done')
  rung.status = 'done'
  await oph.remove([e.id], you)
  assert.deepEqual([rung.status, rung.errand], ['done', e.id])
})

it('stops a running errand first', async () => {
  const e = await oph.create({ project: 'p', title: 'Running', brief: 'do it', worker: 'mock', start: true }, you)
  await oph.remove([e.id], you)
  await new Promise((r) => setTimeout(r, 300))
  const after = await oph.get(e.id)
  assert.equal(after.state, 'stopped')
  assert.ok(after.removedAt)
})

it('is for owners, and names what it cannot find', async () => {
  const e = await make('Mine')
  actor = guest
  assert.equal((await call('POST', '/api/errands/remove', { ids: [e.id] })).status, 403)
  actor = you
  assert.equal((await call('POST', '/api/errands/remove', { ids: ['nope'] })).status, 404)
  assert.equal((await call('POST', '/api/errands/remove', {})).status, 400)
})
