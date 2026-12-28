import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-note-nav-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
orison.register(core)
after(() => rmSync(dataDir, { recursive: true, force: true }))

const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as any }
}
const make = async (body: string, more: Record<string, unknown> = {}) => (await call('POST', '/api/notes', { body, ...more })).json
const books = async () => (await call('GET', '/api/notes/meta')).json.notebooks as { name: string; count: number }[]

describe('the note navigator: notebooks and tags as things of their own', () => {
  it('keeps a notebook that has no notes yet, and counts the unfiled', async () => {
    await make('Loose thought')
    assert.equal((await call('POST', '/api/notes/notebooks', { name: ' House / Garden ' })).json.name, 'House/Garden')
    const meta = (await call('GET', '/api/notes/meta')).json
    assert.deepEqual(meta.notebooks, [{ name: 'House/Garden', count: 0 }])
    assert.equal(meta.unfiled, 1)
    assert.equal((await call('POST', '/api/notes/notebooks', { name: ' / ' })).status, 400)
  })

  it('lists a nested notebook under the one it is inside', async () => {
    const a = await make('Beds for spring', { notebook: 'House/Garden' })
    await make('Boiler service', { notebook: 'House' })
    assert.ok(a.createdAt, 'a note says when it was made')
    assert.equal((await call('GET', '/api/notes?notebook=House')).json.length, 2)
    assert.equal((await call('GET', '/api/notes?notebook=House%2FGarden')).json.length, 1)
    assert.equal((await call('GET', '/api/notes?notebook=Hous')).json.length, 0)
  })

  it('renames a notebook with what is nested in it, and refuses to put it inside itself', async () => {
    assert.equal((await call('PUT', '/api/notes/notebooks', { from: 'House', to: 'House/Inner' })).status, 400)
    const r = await call('PUT', '/api/notes/notebooks', { from: 'House', to: 'Home' })
    assert.equal(r.json.moved, 2)
    assert.deepEqual((await books()).map((b) => b.name), ['Home', 'Home/Garden'])
  })

  it('removes a notebook and keeps its notes in the one above', async () => {
    assert.equal((await call('DELETE', '/api/notes/notebooks?name=Home%2FGarden')).json.moved, 1)
    assert.deepEqual(await books(), [{ name: 'Home', count: 2 }])
    assert.equal((await call('DELETE', '/api/notes/notebooks?name=Home')).json.moved, 2)
    assert.deepEqual(await books(), [])
    assert.equal((await call('GET', '/api/notes/meta')).json.unfiled, 3)
  })

  it('renames a tag where it is set and where it is written, but not in code', async () => {
    const n = await make('Seeds\n\nOrder #garden things, see #garden/beds and #gardening.\n\n`#garden` stays.', { tags: ['garden', 'spring'] })
    const r = await call('PUT', '/api/notes/tags', { from: 'garden', to: 'yard' })
    assert.equal(r.json.changed, 1)
    const now = (await call('GET', `/api/notes/${n.id}`)).json
    assert.equal(now.body, 'Seeds\n\nOrder #yard things, see #yard/beds and #gardening.\n\n`#garden` stays.')
    assert.deepEqual(now.tags, ['gardening', 'spring', 'yard', 'yard/beds'])
    assert.equal((await call('PUT', '/api/notes/tags', { from: 'yard', to: 'two words' })).status, 400)
  })

  it('takes a tag off every note and leaves its sub-tags alone', async () => {
    const id = (await call('GET', '/api/notes?tag=yard')).json[0].id
    assert.equal((await call('DELETE', '/api/notes/tags?tag=yard')).json.changed, 1)
    const now = (await call('GET', `/api/notes/${id}`)).json
    assert.equal(now.body, 'Seeds\n\nOrder yard things, see #yard/beds and #gardening.\n\n`#garden` stays.')
    assert.deepEqual(now.tags, ['gardening', 'spring', 'yard/beds'])
  })
})
