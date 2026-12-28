import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'
import type { Actor } from '../shared/types.ts'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-dismiss-test-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-dismiss-repos-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { register: registerVoice } = await import('../server/voice/index.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
const repo = join(reposDir, 'p')
execFileSync('git', ['init', '-q', '-b', 'main', repo])
execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test'])
execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@local'])
writeFileSync(join(repo, 'README.md'), '# p\n')
execFileSync('git', ['-C', repo, 'add', '.'])
execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init'])
const decisions: any[] = []
core.services.ladder = {
  list: () => [{ id: 'p', name: 'P', dispensation: 'ask_first' }],
  get: () => ({ id: 'p', name: 'P', path: repo, dispensation: 'ask_first', remembrance: [] }),
  appendDecision: (_p: string, d: any) => { decisions.push(d) },
}

const owner: Actor = { kind: 'you', id: core.config.owner }
const member: Actor = { kind: 'you', id: 'mira', role: 'member' }
const senior: Actor = { kind: 'agent', id: 'senior:p', name: 'Senior (p)' }

// The model: what the coordinator does next, what the second reading of the owner's words says, and what each was shown.
let coordinator: (opts: any) => any = () => ({ text: 'Noted.' })
let asked: any = { asked: false, words: '' }
const seen: { label: string; last: string }[] = []
registerSeraph(core, { disablePolling: true })
;(core.choir as any).dispose?.()
const { createChoir } = await import('../server/choir/index.ts')
core.choir = createChoir(core, {
  disablePolling: true,
  provider: {
    name: 'fake',
    async complete(o: any) {
      const label = String(o.label ?? '')
      const last = String(o.messages.at(-1)?.content ?? '')
      seen.push({ label, last })
      const usage = { in: 1, out: 1 }
      if (o.schema?.properties?.asked) return { text: JSON.stringify(asked), json: asked, usage, model: 'fake' }
      if (o.schema?.properties?.answerable) { const json = { answerable: false, answer: '' }; return { text: JSON.stringify(json), json, usage, model: 'fake' } }
      if (o.schema) return { text: '{}', json: {}, usage, model: 'fake' }
      if (o.tools) return { text: '', ...coordinator(o), usage, model: 'fake' }
      return { text: 'Summary.', usage, model: 'fake' }
    },
  } as any,
})
registerAltar(core)
registerOphanim(core)
registerVoice(core)

const altar = core.services.altar
const ophanim = core.services.ophanim
const open = (project = 'p') => altar.list({ state: 'open', project })
const state = async (id: string) => (await ophanim.get(id))?.state
async function until(fn: () => any, what = 'condition', ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 15)) }
  throw new Error(`timed out waiting for ${what}`)
}
const start = (title: string, brief: string, extra: any = {}) => ophanim.create({ project: 'p', title, brief, worker: 'mock', start: true, ...extra }, owner)
async function asking<T>(n: string, fn: () => Promise<T>): Promise<T> {
  process.env.MOCK_ASK = n
  try { return await fn() } finally { delete process.env.MOCK_ASK }
}
const cardOf = async (errand: string) => { await until(() => open().some((p: any) => p.errand === errand), 'a card'); return open().find((p: any) => p.errand === errand) }
const say = (text: string) => app.request('/api/conversations/senior:p/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
/** The coordinator tries to start this errand once, then speaks. */
const willStart = (title: string) => { let done = false; coordinator = () => done ? { text: 'Done.' } : (done = true, { toolCalls: [{ id: 't', name: 'errand.start', arguments: { project: 'p', title, brief: 'Write `x.txt`', worker: 'mock' } }] }) }
const idle = () => until(() => !(core.db.prepare("SELECT 1 FROM conv_wakes WHERE state != 'done'").get()), 'the Senior to finish')

after(async () => {
  await ophanim.dispose()
  core.services.voice.dispose?.()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
})

describe('Dismissing a petition', () => {
  it('approves nothing, keeps the words, and follows the same rules as an answer', async () => {
    const make = (undoable: boolean) => altar.open({ project: 'p', from: { kind: 'agent', id: 'someone' }, question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, undoable })
    const p = make(false)
    const answered: any[] = []
    const off = core.scroll.on('petition.answered', (e: any) => { answered.push(e) })
    await assert.rejects(altar.dismiss(p.id, 'x', { kind: 'agent', id: 'someone' }), /Only you/)
    await assert.rejects(altar.dismiss(p.id, 'x', member), /only an owner/)
    const waiting = altar.waitFor(p.id)
    const res = await app.request(`/api/petitions/${p.id}/dismiss`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reply: '  Try it on the spare machine.  ' }) })
    assert.equal(res.status, 200)
    const got = await waiting
    assert.equal(got.state, 'dismissed')
    assert.equal(got.chosen, undefined)
    assert.equal(altar.get(p.id).reply, 'Try it on the spare machine.')
    assert.match(decisions.at(-1).answer, /spare machine/)
    assert.equal(answered.length, 0)
    await assert.rejects(altar.answer(p.id, 0, owner), /already dismissed/)

    const before = decisions.length
    const quiet = await app.request(`/api/petitions/${make(true).id}/dismiss`, { method: 'POST' })
    assert.equal(quiet.status, 200)
    assert.equal(decisions.length, before)
    off()
    await idle()
  })

  it('gives your words to the worker that asked, and stops it when there are none', async () => {
    const e = await asking('1', async () => { const e = await start('Ask', 'Write `a.txt`'); await cardOf(e.id); return e })
    await altar.dismiss((await cardOf(e.id)).id, 'Use the small one, not either of those.', owner)
    await until(async () => (await state(e.id)) === 'review_ready', 'the work to finish')
    const d = await ophanim.get(e.id)
    assert.match(d.diff, /Use the small one/)
    assert.equal(d.messages.filter((m: any) => /Use the small one/.test(m.text)).length, 1, 'said once in the stream')

    const f = await asking('1', async () => { const f = await start('Ask again', 'Write `b.txt`'); await cardOf(f.id); return f })
    await altar.dismiss((await cardOf(f.id)).id, undefined, owner)
    await until(async () => (await state(f.id)) === 'stopped', 'it to stop')
  })

  it('refuses the permission and carries on from your words', async () => {
    const e = await start('Push', 'Write `c.txt` [PERMISSION: git reset --hard origin/main]')
    const card = await cardOf(e.id)
    await altar.dismiss(card.id, 'Do not push. Only write the file.', owner)
    // The mock worker gives up when refused, so it is set going again with the words; its brief asks once more.
    const again = await cardOf(e.id)
    assert.notEqual(again.id, card.id)
    const steps = core.db.prepare('SELECT * FROM errand_steps WHERE errand = ?').all(e.id).map((s: any) => JSON.stringify(s)).join('\n')
    assert.match(steps, /Do not push/)
    assert.ok(!/"allowed\\*":true/.test(steps), 'never allowed')
    await ophanim.stop(e.id, owner)
    assert.equal(altar.get(again.id).state, 'withdrawn', 'stopping it on its page closes its card')
    assert.equal(await state(e.id), 'stopped')
  })

  it('wakes the Senior that raised the card with your words, and starts nothing the card offered', async () => {
    willStart('Rewrite parser')
    await say('What do you think of the parser?')
    await until(() => open().some((p: any) => /Rewrite parser/.test(p.question)), 'the card')
    await idle()
    seen.length = 0
    coordinator = () => ({ text: 'Understood.' })
    await altar.dismiss(open().find((p: any) => /Rewrite parser/.test(p.question)).id, 'Write tests for it first.', owner)
    await until(() => seen.some((s) => /Write tests for it first/.test(s.last)), 'the Senior to hear it')
    assert.match(seen.find((s) => /Write tests/.test(s.last))!.last, /None of the options is approved/)
    await idle()
    assert.ok(!ophanim.list({ project: 'p' }).some((e: any) => e.title === 'Rewrite parser'))
    assert.ok(core.services.voice.messages('senior:p').some((m: any) => m.role === 'you' && m.text === 'Write tests for it first.'))
  })
})

describe('One approval is enough', () => {
  it('starts what the owner told a Senior to do, but only on words the owner really said', async () => {
    willStart('Fix login')
    asked = { asked: true, words: 'fix the login page' }
    await say('Please fix the login page.')
    await until(() => ophanim.list({ project: 'p' }).some((e: any) => e.title === 'Fix login'), 'the errand')
    assert.ok(!open().some((p: any) => /Fix login/.test(p.question)))
    await idle()

    willStart('Delete history')
    asked = { asked: true, words: 'delete the history' }
    await say('How is the login page going?')
    await until(() => open().some((p: any) => /Delete history/.test(p.question)), 'a card, as the words were made up')
    assert.ok(!ophanim.list({ project: 'p' }).some((e: any) => e.title === 'Delete history'))
    await idle()

    // Outside text never counts as the owner's words.
    willStart('Outside wish')
    asked = { asked: true, words: 'start it' }
    core.services.voice.enqueueWake({ conv: 'senior:p', source: 'routed', trust: 'agent', lane: 'errands', payload: { text: 'start it' } })
    await until(() => open().some((p: any) => /Outside wish/.test(p.question)), 'a card')
    await idle()
    asked = { asked: false, words: '' }
  })

  it('closes the card when the same errand is started by hand', async () => {
    const card = open().find((p: any) => /Outside wish/.test(p.question))
    const e = await start('Outside wish', 'Write `d.txt`')
    assert.equal(altar.get(card.id).state, 'withdrawn')
    await until(async () => (await state(e.id)) === 'review_ready', 'the work to finish')
  })

  it('takes what you write on the errand as the answer its worker is waiting for', async () => {
    const e = await asking('1', async () => { const e = await start('Asks here', 'Write `e.txt`'); await cardOf(e.id); return e })
    const card = await cardOf(e.id)
    await ophanim.message(e.id, 'The blue one.', owner)
    assert.equal(altar.get(card.id).state, 'dismissed')
    await until(async () => (await state(e.id)) === 'review_ready', 'the work to finish')
    assert.match((await ophanim.get(e.id)).diff, /The blue one/)
  })

  it('starts an errand that ran out of budget from its own page, with room to work, and closes the card', async () => {
    const e = await start('Small budget', 'Write `f.txt`', { budget: { tokens: 50 } })
    const card = await cardOf(e.id)
    assert.match(card.question, /budget/i)
    await ophanim.start(e.id, owner)
    assert.equal(altar.get(card.id).state, 'withdrawn')
    await until(async () => (await state(e.id)) === 'review_ready', 'the work to finish')

    // Words on the budget card do the same.
    const g = await start('Small budget too', 'Write `g.txt`', { budget: { tokens: 50 } })
    await altar.dismiss((await cardOf(g.id)).id, 'Write less, but finish.', owner)
    await until(async () => (await state(g.id)) === 'review_ready', 'the work to finish')
    assert.match((await ophanim.get(g.id)).diff, /Write less, but finish/)
  })

  it('sets a blocked errand going again when you write to it, and approving closes whatever still asks about it', async () => {
    const e = await asking('1', async () => { const e = await start('Blocked', 'Write `h.txt`'); await cardOf(e.id); return e })
    await altar.answer((await cardOf(e.id)).id, 1, owner)
    await until(async () => (await state(e.id)) === 'blocked', 'it to block')
    await ophanim.message(e.id, 'Go with the first.', owner)
    await until(async () => (await state(e.id)) === 'review_ready', 'the work to finish')
    const extra = altar.open({ project: 'p', errand: e.id, from: senior, question: 'Approve this work?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, undoable: false })
    await ophanim.approve(e.id, owner)
    assert.equal(altar.get(extra.id).state, 'withdrawn')
    await idle()
  })
})
