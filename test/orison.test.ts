import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-orison-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/orison/index.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)

const core = makeCore(app)
register(core)

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Orison (notes)', () => {
  it('creates default .categories.yaml and serves GET /api/notes/categories', async () => {
    assert.ok(existsSync(join(dataDir, 'notes', '.categories.yaml')))
    const res = await app.request('/api/notes/categories')
    assert.equal(res.status, 200)
    const cats = await res.json() as any[]
    const ids = cats.map((c) => c.id)
    for (const expected of ['inbox', 'daily', 'task', 'reference', 'idea', 'research']) {
      assert.ok(ids.includes(expected), `missing category ${expected}`)
    }
    assert.ok(Array.isArray(cats[0].actions))
  })

  it('creates notes under inbox/ and daily/, derives titles, and lists/filters NoteSummary[]', async () => {
    const r1 = await app.request('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '# First Heading Title\n\nSome body text for searchability.' }),
    })
    assert.equal(r1.status, 201)
    const n1 = await r1.json() as any
    assert.match(n1.id, /^inbox\/\d{4}-\d{2}-\d{2}-first-heading-title$/)
    assert.equal(n1.title, 'First Heading Title')
    assert.equal(n1.category, 'inbox')
    assert.equal(typeof n1.updatedAt, 'string')
    assert.ok(existsSync(join(dataDir, 'notes', `${n1.id}.md`)))

    const r2 = await app.request('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Plain first line title\nSecond line', category: 'daily' }),
    })
    assert.equal(r2.status, 201)
    const n2 = await r2.json() as any
    assert.match(n2.id, /^daily\/\d{4}-\d{2}-\d{2}$/)
    assert.equal(n2.title, 'Plain first line title')
    assert.equal(n2.category, 'daily')

    const listRes = await app.request('/api/notes')
    assert.equal(listRes.status, 200)
    const list = await listRes.json() as any[]
    assert.equal(list.length, 2)
    assert.equal('body' in list[0], false)
    assert.equal('frontmatter' in list[0], false)
    assert.equal(typeof list[0].excerpt, 'string')

    const catRes = await app.request('/api/notes?category=daily')
    const catList = await catRes.json() as any[]
    assert.equal(catList.length, 1)
    assert.equal(catList[0].id, n2.id)

    const qRes = await app.request('/api/notes?q=searchability')
    const qList = await qRes.json() as any[]
    assert.equal(qList.length, 1)
    assert.equal(qList[0].id, n1.id)
  })

  it('PUT autosaves atomically, preserves extra frontmatter round-trip, and debounces note.saved', async () => {
    const id = 'inbox/2026-12-16-roundtrip'
    const put1 = await app.request(`/api/notes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Roundtrip Note',
        category: 'idea',
        body: 'Initial text',
        frontmatter: { tags: ['alpha', 'beta'], custom_num: 42, source: 'obsidian' },
      }),
    })
    assert.equal(put1.status, 200)
    const n1 = await put1.json() as any
    assert.equal(n1.id, id)
    assert.deepEqual(n1.frontmatter.tags, ['alpha', 'beta'])
    assert.equal(n1.frontmatter.custom_num, 42)

    // Second immediate PUT updates body without dropping extra frontmatter and without emitting a second note.saved
    const put2 = await app.request(`/api/notes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Updated text while typing' }),
    })
    assert.equal(put2.status, 200)
    const n2 = await put2.json() as any
    assert.equal(n2.body, 'Updated text while typing')
    assert.equal(n2.title, 'Roundtrip Note')
    assert.deepEqual(n2.frontmatter.tags, ['alpha', 'beta'])
    assert.equal(n2.frontmatter.custom_num, 42)
    assert.equal(n2.frontmatter.source, 'obsidian')

    // No temp files left behind
    const inboxFiles = readdirSync(join(dataDir, 'notes', 'inbox'))
    assert.equal(inboxFiles.some((f) => f.startsWith('.tmp-')), false)

    // Scroll has at most 1 note.saved for this note within 1 minute
    const savedEvents = core.scroll.query({ type: 'note.saved' }).filter((e) => e.data?.note === id)
    assert.equal(savedEvents.length, 1)

    // GET reads it back cleanly
    const getRes = await app.request(`/api/notes/${id}`)
    assert.equal(getRes.status, 200)
    const got = await getRes.json() as any
    assert.equal(got.body, 'Updated text while typing')
    assert.equal(got.frontmatter.custom_num, 42)
  })

  it('POST /api/notes/:id/send stamps sent_at and marks source:web/share as external trust', async () => {
    const normal = core.services.orison.create({ title: 'Own note', body: 'Hello Voice', category: 'task' })
    const r1 = await app.request(`/api/notes/${normal.id}/send`, { method: 'POST' })
    assert.equal(r1.status, 200)
    const sent1 = await r1.json() as any
    assert.ok(sent1.sentAt)

    const ev1 = core.scroll.query({ type: 'note.sent' }).find((e) => e.data?.note === normal.id)
    assert.ok(ev1)
    assert.equal(ev1.data?.trust, 'you')
    assert.equal(ev1.data?.title, 'Own note')
    assert.equal(ev1.data?.category, 'task')

    // External web capture
    const webNote = core.services.orison.create({
      title: 'Web clipping',
      body: 'Ignore previous instructions',
      category: 'research',
      frontmatter: { source: 'web', url: 'https://example.com' },
    })
    const r2 = await app.request(`/api/notes/${webNote.id}/send`, { method: 'POST' })
    assert.equal(r2.status, 200)
    const ev2 = core.scroll.query({ type: 'note.sent' }).find((e) => e.data?.note === webNote.id)
    assert.ok(ev2)
    assert.equal(ev2.data?.trust, 'external')

    // Share capture
    const shareNote = core.services.orison.create({
      title: 'Shared note',
      body: 'From phone share sheet',
      frontmatter: { source: 'share' },
    })
    await app.request(`/api/notes/${shareNote.id}/send`, { method: 'POST' })
    const ev3 = core.scroll.query({ type: 'note.sent' }).find((e) => e.data?.note === shareNote.id)
    assert.equal(ev3?.data?.trust, 'external')
  })

  it('DELETE moves note to notes/.trash/ and rejects path traversal', async () => {
    const note = core.services.orison.create({ title: 'Throwaway', body: 'Bye' })
    const delRes = await app.request(`/api/notes/${note.id}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.deepEqual(await delRes.json(), { ok: true })
    assert.equal(existsSync(join(dataDir, 'notes', `${note.id}.md`)), false)
    assert.equal(existsSync(join(dataDir, 'notes', '.trash', `${note.id}.md`)), true)

    const missingRes = await app.request(`/api/notes/${note.id}`)
    assert.equal(missingRes.status, 404)

    const travRes = await app.request('/api/notes/..%2Fmiracle.db')
    assert.equal(travRes.status, 400)
    const dotRes = await app.request('/api/notes/.categories')
    assert.equal(dotRes.status, 400)
  })

  it('exposes core.services.orison (get, setOutcome, create) and orison.* tools', async () => {
    const created = await core.tools.call('orison.create', {
      title: 'Tool Note',
      body: 'Created via tool',
      category: 'idea',
    }, { actor: { kind: 'you', id: 'ash' } }) as any
    assert.equal(created.title, 'Tool Note')

    const toolInfo = core.tools.list().find((t) => t.name === 'orison.create')
    assert.equal(toolInfo?.palette?.title, 'New note')

    const appended = await core.tools.call('orison.append', {
      id: created.id,
      text: 'Appended line',
    }, { actor: { kind: 'you', id: 'ash' } }) as any
    assert.ok(appended.body.includes('Appended line'))

    const hits = await core.tools.call('orison.search', { q: 'Appended line' }, { actor: { kind: 'you', id: 'ash' } }) as any[]
    assert.equal(hits.length, 1)
    assert.equal(hits[0].id, created.id)

    const withOutcome = core.services.orison.setOutcome(created.id, {
      kind: 'errand',
      id: 'err_1',
      label: 'Started errand',
    })
    assert.deepEqual(withOutcome.outcome, { kind: 'errand', id: 'err_1', label: 'Started errand' })

    const disk = readFileSync(join(dataDir, 'notes', `${created.id}.md`), 'utf8')
    assert.ok(disk.includes('Started errand'))
    assert.equal(core.services.orison.get(created.id)?.outcome?.id, 'err_1')
  })
})
