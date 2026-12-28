import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-capture-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register, todayStamp } = await import('../server/orison/index.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
register(core)
const secret = core.sigil.issue('iphone', 'iPhone')
const auth = { Authorization: `Bearer ${secret}` }

after(() => rmSync(dataDir, { recursive: true, force: true }))

describe('capture: the door an iOS Shortcut posts to', () => {
  it('needs the token', async () => {
    const res = await app.request('/api/capture', { method: 'POST', body: 'hello' })
    assert.equal(res.status, 401)
  })

  it('takes plain text, JSON and a form, and marks shared things as outside text', async () => {
    const plain = await (await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain' }, body: 'Buy the brass hinges' })).json() as any
    assert.equal(plain.ok, true)
    assert.match(plain.say, /^Saved: /)
    const n1 = core.services.orison.get(plain.id)
    assert.equal(n1.body, 'Buy the brass hinges')
    assert.equal(n1.frontmatter.source, 'shortcut')

    const shared = await (await app.request('/api/capture', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'An article', text: 'Worth reading', url: 'https://example.org/a', tags: '#read, later', kind: 'topic' }),
    })).json() as any
    const n2 = core.services.orison.get(shared.id)
    assert.equal(n2.frontmatter.source, 'share')
    assert.equal(n2.frontmatter.url, 'https://example.org/a')
    assert.equal(n2.body, 'Worth reading\n\nhttps://example.org/a')
    assert.equal(n2.kind, 'topic')
    assert.deepEqual([...n2.tags].sort(), ['later', 'read'])

    const form = await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'text=From+a+form&from=share' })
    assert.equal(form.status, 201)
    assert.equal(core.services.orison.get((await form.json() as any).id).frontmatter.source, 'share')

    assert.equal((await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' })).status, 400)
    assert.equal((await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'javascript:alert(1)' }) })).status, 400)
  })

  it('adds a line to today when asked, and today can always be opened', async () => {
    const a = await (await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Called the plumber', to: 'daily' }) })).json() as any
    assert.equal(a.appended, true)
    assert.match(a.id, /^daily\/\d{4}-\d{2}-\d{2}$/)
    await app.request('/api/capture', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Second thing', to: 'daily' }) })
    const today = await (await app.request('/api/notes/today', { headers: auth })).json() as any
    assert.equal(today.id, a.id)
    assert.match(today.body, /^- \d{2}:\d{2} Called the plumber\n- \d{2}:\d{2} Second thing$/)
  })

  it('counts today by the hub\'s local date, not UTC', () => {
    const before = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      // 8:30 PM Eastern on 16 December is already 17 December in UTC.
      assert.equal(todayStamp(new Date('2026-12-17T01:30:00Z')), '2026-12-16')
      assert.equal(todayStamp(new Date('2026-12-17T05:30:00Z')), '2026-12-17')
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
})
