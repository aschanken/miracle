import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { Actor } from '../shared/types.ts'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-share-ask-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const altar = await import('../server/altar/index.ts')
const epiphany = await import('../server/epiphany/index.ts')

const core = makeCore(new Hono() as any)
let failTunnel = false
altar.register(core)
epiphany.register(core, {
  autoRenderCheck: false,
  tunnel: async (port) => {
    if (failTunnel) throw new Error('no tunnel today')
    return { url: `http://127.0.0.1:${port}`, close: () => {} }
  },
  shareProbe: async () => undefined,
})
core.sigil.users.create({ username: 'ash', name: 'Ash', password: 'a long enough secret', role: 'owner' })
core.sigil.users.create({ username: 'mira', name: 'Mira', password: 'a long enough secret', role: 'member' })

const owner: Actor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' }
const member: Actor = { kind: 'you', id: 'mira', name: 'Mira', role: 'member' }
const hermes: Actor = { kind: 'agent', id: 'hermes', name: 'Hermes' }
const html = (t: string) => `<html><head><title>x</title></head><body><h1>${t}</h1></body></html>`
const share = (input: any, actor: Actor = hermes): Promise<any> => core.tools.call('artifact.share', input, { actor }) as any
const make = async (extra: any = {}): Promise<string> => ((await core.tools.call('artifact.create', { title: 'Trip', html: html('one'), ...extra }, { actor: hermes })) as any).id
const answer = async (id: string, chosen: number) => {
  await core.services.altar.answer(id, chosen, owner)
  await core.services.epiphany.sharesSettled()
}
const link = (id: string) => core.services.epiphany.shares.get(id)

after(() => { core.services.epiphany.shares.dispose(); rmSync(dataDir, { recursive: true, force: true }) })

describe('artifact.share: an agent asks, an owner answers, the hub does it', () => {
  it('opens nothing until an owner says yes, then opens the version they saw', async () => {
    const id = await make()
    const asked = await share({ id, do: 'open', hours: 3, why: 'For [the host](http://bad.example) ![x](http://bad.example/p.png)' })
    assert.equal(asked.state, 'waiting')
    assert.equal(asked.link, null)
    assert.equal(link(id), undefined)
    const card = core.services.altar.get(asked.petition)
    assert.equal(card.undoable, false, 'an owner\'s card, not a member\'s')
    assert.match(card.question, /outside link to "Trip" for 3 hours/)
    assert.ok(!/(^|[^\\])\]\(http/.test(card.context), 'an agent\'s words cannot put a link on the card')
    await assert.rejects(core.services.altar.answer(asked.petition, 0, hermes))
    await assert.rejects(core.services.altar.answer(asked.petition, 0, member))
    assert.equal(link(id), undefined)

    await answer(asked.petition, 0)
    const now = await share({ id })
    assert.equal(now.link.url, link(id)!.url)
    assert.equal(now.link.version, 1)
    assert.equal(now.asks[0].state, 'done')
    const hours = (Date.parse(now.link.expiresAt) - Date.now()) / 3_600_000
    assert.ok(hours > 2.9 && hours < 3.1)

    // A newer version stays inside until it is published, which is asked for too.
    await core.tools.call('artifact.update', { id, html: html('two') }, { actor: hermes })
    assert.equal((await share({ id })).link.stale, true)
    const pub = await share({ id, do: 'publish' })
    await answer(pub.petition, 0)
    assert.equal((await share({ id })).link.version, 2)

    const close = await share({ id, do: 'close' })
    assert.ok(link(id))
    await answer(close.petition, 0)
    assert.equal(link(id), undefined)
  })

  it('refuses when the page changed between the asking and the yes', async () => {
    const id = await make()
    const asked = await share({ id, do: 'open' })
    await core.tools.call('artifact.update', { id, html: html('swapped') }, { actor: hermes })
    await answer(asked.petition, 0)
    assert.equal(link(id), undefined)
    const last = (await share({ id })).asks[0]
    assert.equal(last.state, 'failed')
    assert.match(last.reason, /version 1 was approved, it is now version 2/)
  })

  it('keeps one card for one wish, and replaces it when the wish changes', async () => {
    const id = await make()
    const a = await share({ id, do: 'open', hours: 2 })
    assert.equal((await share({ id, do: 'open', hours: 2 })).petition, a.petition)
    const b = await share({ id, do: 'open', hours: 5 })
    assert.notEqual(b.petition, a.petition)
    assert.equal(core.services.altar.get(a.petition).state, 'withdrawn')
    // Another agent's wish for the same page replaces the first agent's card as well.
    const c = await core.tools.call('artifact.share', { id, do: 'open', hours: 6 }, { actor: { kind: 'agent', id: 'pi', name: 'Pi' } }) as any
    assert.equal(core.services.altar.get(b.petition).state, 'withdrawn')
    await answer(c.petition, 1)
    assert.equal(link(id), undefined)
    assert.deepEqual((await share({ id })).asks.map((x: any) => x.state), ['declined', 'replaced', 'replaced'])
  })

  it('closes the card when the owner opens the link themselves, and keeps the words of one they dismiss', async () => {
    const id = await make()
    const asked = await share({ id, do: 'open' })
    await share({ id, do: 'open', hours: 1 }, owner)
    assert.equal(core.services.altar.get(asked.petition).state, 'withdrawn')
    assert.equal((await share({ id })).asks[0].state, 'done')
    const close = await share({ id, do: 'close' })
    await core.services.altar.dismiss(close.petition, 'Leave it open until Friday.', owner)
    assert.ok(link(id))
    const last = (await share({ id })).asks[0]
    assert.equal(last.state, 'declined')
    assert.equal(last.reason, 'Leave it open until Friday.')
  })

  it('says why when the link could not be opened', async () => {
    const id = await make()
    const asked = await share({ id, do: 'open' })
    failTunnel = true
    await answer(asked.petition, 0)
    failTunnel = false
    const last = (await share({ id })).asks[0]
    assert.equal(last.state, 'failed')
    assert.match(last.reason, /no tunnel today/)
  })

  it('shares inside the hub by asking, and an owner needs no card', async () => {
    const id = await make()
    await assert.rejects(share({ id, do: 'people', people: [{ with: 'nobody' }] }), /Nobody here is called "nobody"/)
    const asked = await share({ id, do: 'people', people: [{ with: 'mira', can: 'view' }] })
    assert.equal(core.services.epiphany.get(id, member), undefined)
    await answer(asked.petition, 0)
    assert.ok(core.services.epiphany.get(id, member))
    await assert.rejects(share({ id }, member), /Only an owner/)

    const mine = await share({ id, do: 'open', hours: 1 }, owner)
    assert.equal(mine.state, 'done')
    assert.ok(mine.link.url)
  })

  it('refuses what makes no sense, in words', async () => {
    const id = await make()
    await assert.rejects(share({ id, do: 'publish' }), /no outside link open/)
    await assert.rejects(share({ id, do: 'open', hours: 900 }), /between 1 and 168/)
    await assert.rejects(share({ id, do: 'explode' }), /do is one of/)
    await core.tools.call('artifact.organize', { id, archived: true }, { actor: hermes })
    await assert.rejects(share({ id, do: 'open' }), /archived/)
  })
})
