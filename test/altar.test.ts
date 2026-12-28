import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-altar-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  return app
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Altar', () => {
  it('validates petition options, enforces you-only & no double-answer, calls ladder.appendDecision, and filters digest', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const decisions: any[] = []
    core.services.ladder = {
      appendDecision(project: string, d: any) { decisions.push({ project, d }) },
    }
    registerAltar(core)

    // Validation: <2 or >4 options, invalid recommended
    assert.throws(() => core.services.altar.open({
      from: { kind: 'agent', id: 'a1' },
      question: 'Too few?',
      options: [{ label: 'Only one' }],
      recommended: 0,
      undoable: false,
    }), /between 2 and 4/)

    assert.throws(() => core.services.altar.open({
      from: { kind: 'agent', id: 'a1' },
      question: 'Too many?',
      options: [{ label: '1' }, { label: '2' }, { label: '3' }, { label: '4' }, { label: '5' }],
      recommended: 0,
      undoable: false,
    }), /between 2 and 4/)

    assert.throws(() => core.services.altar.open({
      from: { kind: 'agent', id: 'a1' },
      question: 'Bad rec?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 2,
      undoable: false,
    }), /recommended/)

    // Open via tool
    const agentToken = core.sigil.issue('tok-altar', 'Test Agent')
    const p1: any = await core.tools.call('petition.open', {
      project: 'demo',
      question: 'Deploy release?',
      context: 'All tests pass.',
      options: [{ label: 'Deploy', consequence: 'Ships to prod' }, { label: 'Hold' }],
      recommended: 0,
      undoable: false,
    }, { actor: { kind: 'agent', id: 'tok-altar' } })

    assert.equal(p1.state, 'open')
    assert.equal(p1.options.length, 2)

    // waitFor resolves on answer
    const waitPromise = core.services.altar.waitFor(p1.id)

    // Agent token CANNOT answer -> 403
    const agentAns = await app.request(`/api/petitions/${p1.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ chosen: 0 }),
    })
    assert.equal(agentAns.status, 403)

    // Owner answers -> 200
    const youAns = await app.request(`/api/petitions/${p1.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chosen: 0 }),
    })
    assert.equal(youAns.status, 200)
    const answered: any = await youAns.json()
    assert.equal(answered.state, 'answered')
    assert.equal(answered.chosen, 0)
    assert.ok(answered.answeredAt)

    const waited = await waitPromise
    assert.equal(waited.state, 'answered')
    assert.equal(waited.chosen, 0)

    // Ladder appendDecision called
    assert.equal(decisions.length, 1)
    assert.equal(decisions[0].project, 'demo')
    assert.equal(decisions[0].d.question, 'Deploy release?')
    assert.equal(decisions[0].d.answer, 'Deploy')
    assert.equal(decisions[0].d.petition, p1.id)

    // Double answer -> 409
    const dupAns = await app.request(`/api/petitions/${p1.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chosen: 1 }),
    })
    assert.equal(dupAns.status, 409)

    // Withdraw flow + waitFor
    const p2 = core.services.altar.open({
      project: 'demo',
      from: { kind: 'agent', id: 'scryer' },
      question: 'Withdraw me?',
      options: [{ label: 'A' }, { label: 'B' }],
      recommended: 0,
      undoable: true,
    })
    const wait2 = core.services.altar.waitFor(p2.id)
    const wdRes = await app.request(`/api/petitions/${p2.id}/withdraw`, { method: 'POST' })
    assert.equal(wdRes.status, 200)
    const withdrawn = await wait2
    assert.equal(withdrawn.state, 'withdrawn')

    // List petitions filter
    const listRes = await app.request('/api/petitions?project=demo&state=answered')
    assert.equal(listRes.status, 200)
    const listBody: any = await listRes.json()
    assert.equal(listBody.length, 1)
    assert.equal(listBody[0].id, p1.id)

    // Digest filtering & /api/altar/seen marker
    const seenRes = await app.request('/api/altar/seen', { method: 'POST' })
    assert.equal(seenRes.status, 200)

    core.scroll.append({ type: 'choir.call', summary: 'noisy call' })
    core.scroll.append({ type: 'tool.called', summary: 'noisy tool' })
    core.scroll.append({ type: 'conv.message', actor: { kind: 'you', id: 'ash' }, summary: 'user chat', data: { role: 'you' } })
    core.scroll.append({ type: 'conv.message', actor: { kind: 'agent', id: 'voice' }, summary: 'voice reply', data: { role: 'coordinator' } })
    core.scroll.append({ type: 'errand.sealed', summary: 'errand ready' })
    core.scroll.append({ type: 'note.sent', summary: 'note sent' })

    const altarRes = await app.request('/api/altar')
    assert.equal(altarRes.status, 200)
    const view: any = await altarRes.json()
    assert.deepEqual(view.petitions, [])
    assert.deepEqual(view.reviews, [])
    assert.equal(view.digest.lines.length, 3)
    const types = view.digest.lines.map((l: any) => l.type).sort()
    assert.deepEqual(types, ['conv.message', 'errand.sealed', 'note.sent'])

    // Moving seen clears digest
    await app.request('/api/altar/seen', { method: 'POST' })
    const altarAfter: any = await (await app.request('/api/altar')).json()
    assert.equal(altarAfter.digest.lines.length, 0)
  })
})
