// Notes belong to someone. Two people on one hub: each sees their own, and what the other chose to share.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-note-sharing-'))
process.env.MIRACLE_DATA = dataDir
delete process.env.MIRACLE_DEV

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { requireActor, AuthError } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError || err instanceof AuthError ? (err as any).status : 500) as any))
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
mountAuth(app)
const core = makeCore(app)
orison.register(core)
after(() => rmSync(dataDir, { recursive: true, force: true }))

const call = async (cookie: string | undefined, method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) as any, cookie: r.headers.get('set-cookie')?.split(';')[0] }
}
const PASS = 'a long enough secret'
const SYSTEM = { kind: 'system', id: 'miracle' } as const
const ASH = { kind: 'you', id: 'ash', role: 'owner' } as const
const WREN = { kind: 'you', id: 'wren', role: 'member' } as const
// The Scroll's routes live in server/index.ts; they keep the lines this says an actor may hear.
const lines = (actor: any) => (core.scroll.query({ limit: 1000 }) as any[]).filter((e) => core.services.orison.hears(e, actor))

// A note from before any of this: no owner in its frontmatter.
mkdirSync(join(dataDir, 'notes', 'inbox'), { recursive: true })
writeFileSync(join(dataDir, 'notes', 'inbox', 'old.md'), '---\ncategory: inbox\n---\nAn old note about the boiler.\n')

let ash = '', wife = '', guest = ''
describe('note sharing', () => {
  it('sets up an owner, a member and a viewer', async () => {
    ash = (await call(undefined, 'POST', '/api/auth/setup', { username: 'ash', name: 'Ash', password: PASS })).cookie!
    for (const [username, name, role] of [['wren', 'Wren', 'member'], ['gus', 'Gus', 'viewer']]) {
      assert.equal((await call(ash, 'POST', '/api/users', { username, name, role, password: PASS })).status, 200)
    }
    wife = (await call(undefined, 'POST', '/api/auth/login', { username: 'wren', password: PASS })).cookie!
    guest = (await call(undefined, 'POST', '/api/auth/login', { username: 'gus', password: PASS })).cookie!
    assert.ok(ash && wife && guest)
  })

  let list = '', secret = '', hers = ''
  it('keeps each person\'s notes to themselves', async () => {
    list = (await call(ash, 'POST', '/api/notes', { title: 'Shopping list', body: '- [ ] milk' })).json.id
    secret = (await call(ash, 'POST', '/api/notes', { title: 'Anniversary surprise', body: 'Book the cabin.' })).json.id
    const made = await call(wife, 'POST', '/api/notes', { title: 'Gift for Ash', body: 'A new chisel set.' })
    hers = made.json.id
    assert.equal(made.json.owner, 'wren'); assert.equal(made.json.access, 'owner')

    const his = (await call(ash, 'GET', '/api/notes')).json.map((n: any) => n.id)
    assert.ok(his.includes(list) && his.includes(secret) && his.includes('inbox/old'), 'the owner keeps his notes and the old ones')
    assert.ok(!his.includes(hers), 'and does not see hers')
    const hersList = (await call(wife, 'GET', '/api/notes')).json.map((n: any) => n.id)
    assert.deepEqual(hersList, [hers])
    for (const id of [list, secret, 'inbox/old']) {
      assert.equal((await call(wife, 'GET', `/api/notes/${id}`)).status, 404)
      assert.equal((await call(wife, 'PUT', `/api/notes/${id}`, { body: 'mine now' })).status, 404)
      assert.equal((await call(wife, 'DELETE', `/api/notes/${id}`)).status, 404)
      assert.equal((await call(wife, 'GET', `/api/notes/history?id=${id}`)).status, 404)
      assert.equal((await call(wife, 'POST', `/api/notes/${id}/send`)).status, 404)
    }
    assert.equal((await call(ash, 'GET', `/api/notes/${hers}`)).status, 404)
    assert.equal((await call(wife, 'GET', '/api/notes?q=cabin')).json.length, 0, 'search does not reach across')
    assert.equal((await call(ash, 'GET', '/api/notes?q=chisel')).json.length, 0)
    assert.equal((await call(wife, 'GET', '/api/notes/meta')).json.kinds.thought, 1)
  })

  it('does not let a client claim or give away a note through frontmatter', async () => {
    const r = await call(wife, 'POST', '/api/notes', { body: 'x', frontmatter: { owner: 'ash', shared: [{ with: 'gus', can: 'edit' }] } })
    assert.equal(r.json.owner, 'wren'); assert.equal(r.json.shared, undefined)
    const u = await call(wife, 'PUT', `/api/notes/${r.json.id}`, { frontmatter: { owner: 'gus', shared: [{ with: 'ash', can: 'edit' }] } })
    assert.equal(u.json.owner, 'wren'); assert.equal(u.json.shared, undefined)
    await call(wife, 'DELETE', `/api/notes/${r.json.id}`)
  })

  it('shares one note, to edit, and only that one', async () => {
    assert.deepEqual((await call(ash, 'GET', '/api/notes/people')).json, [{ username: 'gus', name: 'Gus' }, { username: 'wren', name: 'Wren' }])
    assert.equal((await call(wife, 'PUT', `/api/notes/${list}/share`, { people: [{ with: 'wren', can: 'edit' }] })).status, 404, 'you cannot share yourself in')
    assert.equal((await call(ash, 'PUT', `/api/notes/${list}/share`, { people: [{ with: 'nobody', can: 'edit' }] })).status, 400)
    const shared = await call(ash, 'PUT', `/api/notes/${list}/share`, { people: [{ with: 'Wren', can: 'edit' }, { with: 'gus', can: 'edit' }] })
    assert.deepEqual(shared.json.shared, [{ with: 'wren', can: 'edit' }, { with: 'gus', can: 'view' }], 'a viewer account can only ever read')

    const got = await call(wife, 'GET', `/api/notes/${list}`)
    assert.equal(got.status, 200); assert.equal(got.json.access, 'edit'); assert.equal(got.json.owner, 'ash')
    assert.deepEqual((await call(wife, 'GET', '/api/notes?shared=1')).json.map((n: any) => n.id), [list])
    assert.equal((await call(wife, 'GET', `/api/notes/${secret}`)).status, 404)

    const edit = await call(wife, 'PUT', `/api/notes/${list}`, { body: '- [ ] milk\n- [ ] eggs', baseVersion: got.json.version })
    assert.equal(edit.status, 200)
    assert.match((await call(ash, 'GET', `/api/notes/${list}`)).json.body, /eggs/)
    // Two people changing it at once is the conflict the notes already know how to settle.
    const stale = await call(ash, 'PUT', `/api/notes/${list}`, { body: '- [ ] milk\n- [ ] bread', baseVersion: got.json.version })
    assert.equal(stale.status, 409)
    const merged = await call(ash, 'POST', `/api/notes/${list}/merge`, { base: got.json.version, mine: '- [ ] milk\n- [ ] bread' })
    assert.equal(merged.status, 200)
  })

  it('leaves filing, deleting, sharing and sending to the owner', async () => {
    assert.equal((await call(wife, 'PUT', `/api/notes/${list}`, { archived: true })).status, 403)
    assert.equal((await call(wife, 'DELETE', `/api/notes/${list}`)).status, 403)
    assert.equal((await call(wife, 'PUT', `/api/notes/${list}/share`, { people: [] })).status, 403)
    assert.equal((await call(wife, 'POST', `/api/notes/${list}/act`, { action: 'voice' })).status, 403)
    assert.equal((await call(wife, 'PUT', `/api/notes/${list}`, { tags: ['groceries'] })).status, 200)
  })

  it('lets a read-only share be read and nothing else', async () => {
    await call(ash, 'PUT', `/api/notes/${list}/share`, { people: [{ with: 'wren', can: 'view' }] })
    assert.equal((await call(wife, 'GET', `/api/notes/${list}`)).json.access, 'view')
    assert.equal((await call(wife, 'PUT', `/api/notes/${list}`, { body: 'no' })).status, 403)
    assert.equal((await call(guest, 'GET', `/api/notes/${list}`)).status, 404, 'and dropping someone from the list takes it away')
    await call(ash, 'PUT', `/api/notes/${list}/share`, { people: [{ with: 'wren', can: 'edit' }] })
  })

  it('tells only the people who can see a note about it', async () => {
    const forWife = lines(WREN), forAsh = lines(ASH)
    assert.ok(!forWife.some((e) => /Anniversary|boiler/.test(e.summary) || e.data?.note === secret))
    assert.ok(!forAsh.some((e) => /Gift for Ash/.test(e.summary) || e.data?.note === hers))
    assert.ok(forWife.some((e) => e.type === 'note.shared' && e.data.note === list))
    assert.ok(forAsh.some((e) => e.type === 'note.created' && e.data.note === secret))
  })

  it('keeps a member\'s notes out of the hub\'s own reach, and shared ones in it', async () => {
    const hub = core.services.orison.all().map((n: any) => n.id)
    assert.ok(hub.includes(list) && hub.includes(secret) && hub.includes('inbox/old') && !hub.includes(hers))
    assert.equal(core.services.orison.access(hers, SYSTEM), undefined)
    await assert.rejects(async () => core.tools.call('orison.read', { id: hers }, { actor: { kind: 'agent', id: 't1' } }), /not found/i)
    await call(wife, 'PUT', `/api/notes/${hers}/share`, { people: [{ with: 'ash', can: 'view' }] })
    assert.equal(core.services.orison.access(hers, SYSTEM), 'view')
    assert.equal((await call(ash, 'GET', `/api/notes/${hers}`)).json.access, 'view')
    await call(wife, 'PUT', `/api/notes/${hers}/share`, { people: [] })
    assert.equal((await call(ash, 'GET', `/api/notes/${hers}`)).status, 404)
  })

  it('gives each person a daily note and a trash of their own', async () => {
    const mine = (await call(ash, 'GET', '/api/notes/today')).json
    const theirs = (await call(wife, 'GET', '/api/notes/today')).json
    assert.notEqual(mine.id, theirs.id); assert.equal(theirs.owner, 'wren'); assert.match(theirs.id, /^daily\/wren\//)
    assert.equal((await call(wife, 'GET', '/api/notes/today')).json.id, theirs.id)

    await call(ash, 'DELETE', `/api/notes/${secret}`)
    assert.ok(!(await call(wife, 'GET', '/api/notes/trash')).json.some((t: any) => t.id === secret))
    assert.equal((await call(wife, 'POST', '/api/notes/trash/restore', { id: secret })).status, 404)
    assert.equal((await call(ash, 'GET', '/api/notes/trash')).json.length, 1)
    assert.ok(!lines(WREN).some((e) => /Anniversary/.test(e.summary)), 'a deleted note stays private in the feed')
    assert.ok(lines(ASH).some((e) => e.type === 'note.deleted' && e.data.note === secret))
    assert.equal((await call(ash, 'POST', '/api/notes/trash/restore', { id: secret })).status, 200)
  })

  it('lets the other person leave, and the owner stop sharing', async () => {
    assert.equal((await call(ash, 'DELETE', `/api/notes/${list}/share`)).status, 400)
    assert.equal((await call(wife, 'DELETE', `/api/notes/${list}/share`)).status, 200)
    assert.equal((await call(wife, 'GET', `/api/notes/${list}`)).status, 404)
    assert.equal((await call(ash, 'GET', `/api/notes/${list}`)).json.shared, undefined)
  })

  it('makes an old hub note the sharer\'s when an owner shares it', async () => {
    const r = await call(ash, 'PUT', '/api/notes/inbox/old/share', { people: [{ with: 'wren', can: 'edit' }] })
    assert.equal(r.json.owner, 'ash')
    assert.equal((await call(wife, 'GET', '/api/notes/inbox/old')).json.access, 'edit')
  })
})
