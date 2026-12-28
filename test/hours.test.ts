import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

process.env.MIRACLE_DATA = mkdtempSync(join(tmpdir(), 'miracle-hours-'))
process.env.MIRACLE_HOURS_NO_TIMER = '1'
delete process.env.MIRACLE_DEV

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const hours = await import('../server/hours/index.ts')
const { expand, rangeOf } = await import('../server/hours/repeat.ts')
import type { Actor, HoursCalendar, HoursEntry, HoursEntryInput, HoursView } from '../shared/types.ts'
import type { HoursProvider } from '../server/hours/provider.ts'

const app = new Hono()
const core = makeCore(app)
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError || err instanceof AuthError ? err.status : 500) as any))
app.use('/api/*', (c, next) => (['/api/auth/login', '/api/auth/setup', '/api/auth/state'].includes(c.req.path) ? next() : requireActor(c, next)))
mountAuth(app)

// A Google-like provider that writes, and a feed-like one that only reads.
const writes: string[] = []
const gCal = (owner: string): HoursCalendar => ({ id: 'g.a1.Y2Fs', source: 'google', name: 'Work (Google)', color: '#0b8043', visible: true, canEdit: true, mine: true, owner, account: 'a@example.com' })
const gEntry: HoursEntry = { id: 'g.a1.Y2Fs.ev1', calendar: 'g.a1.Y2Fs', source: 'google', title: 'Standup', start: '2026-12-21T15:00:00.000Z', end: '2026-12-21T15:15:00.000Z', allDay: false, mine: true, canEdit: true }
const fakeGoogle: HoursProvider = {
  id: 'google', register() {}, owns: (id) => id.startsWith('g.'),
  calendars: (u) => (u.toLowerCase() === 'ada' ? [gCal(u)] : []),
  // Also hands back an entry of a calendar the person does not have: the module must drop it.
  entries: (u) => (u.toLowerCase() === 'ada' ? [gEntry, { ...gEntry, id: 'g.zz.x.ev9', calendar: 'g.zz.x', title: 'Leaked' }] : []),
  refresh: async () => false,
  async create(actor, calendar, input) { writes.push(`create ${actor.id} ${calendar}`); return { ...gEntry, id: 'g.a1.Y2Fs.new', title: String(input.title) } },
  async update(actor, id, patch, scope) { writes.push(`update ${actor.id} ${id} ${scope}`); return { ...gEntry, title: String(patch.title ?? gEntry.title) } },
  async remove(actor, id, scope) { writes.push(`remove ${actor.id} ${id} ${scope}`) },
}
const fCal: HoursCalendar = { id: 'f.feed1', source: 'feed', name: 'School', color: '#888888', visible: true, canEdit: false, mine: true, owner: 'ada' }
const fakeFeed: HoursProvider = {
  id: 'feed', register() {}, owns: (id) => id.startsWith('f.'),
  calendars: (u) => (u.toLowerCase() === 'ada' ? [fCal] : []),
  entries: (u) => (u.toLowerCase() === 'ada' ? [{ id: 'f.feed1.abc', calendar: 'f.feed1', source: 'feed', title: 'Half day', start: '2026-12-22', end: '2026-12-23', allDay: true, mine: true, canEdit: false }] : []),
  refresh: async () => false,
}

const PASS = 'a-very-good-household-secret'
const cookies: Record<string, string> = {}
async function call(who: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...(who ? { cookie: cookies[who] } : {}), ...headers }
  if (body !== undefined) h['content-type'] = 'application/json'
  const r = await app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { /* not json */ }
  return { status: r.status, json, cookie: r.headers.get('set-cookie')?.split(';')[0] }
}
const view = async (who: string, from = '2026-12-01', to = '2027-01-01') => {
  const r = await call(who, 'GET', `/api/hours?from=${from}&to=${to}`)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  return r.json as HoursView
}
const add = async (who: string, input: HoursEntryInput) => {
  const r = await call(who, 'POST', '/api/hours/entries', input)
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json as HoursEntry
}
const lines = (type = 'hours.') => core.scroll.query({ limit: 1000 }).filter((e) => e.type.startsWith(type))
const you = (id: string, role: 'owner' | 'member' | 'viewer' = 'member'): Actor => ({ kind: 'you', id, role })
const hears = (e: any, who: string) => core.services.hours.hears(e, you(who))

before(async () => {
  hours.register(core, { providers: [fakeGoogle, fakeFeed] })
  const setup = await call(undefined, 'POST', '/api/auth/setup', { username: 'ada', name: 'Ada', password: PASS })
  assert.equal(setup.status, 200)
  cookies.ada = setup.cookie!
  sigil.users.create({ username: 'bea', name: 'Bea', role: 'member', password: PASS })
  sigil.users.create({ username: 'sam', name: 'Sam', role: 'member', password: PASS })
  sigil.users.create({ username: 'vic', name: 'Vic', role: 'viewer', password: PASS })
  const gone = sigil.users.create({ username: 'gone', name: 'Gone', role: 'member', password: PASS })
  sigil.users.update(gone.id, { disabled: true })
  for (const u of ['bea', 'sam', 'vic']) {
    const r = await call(undefined, 'POST', '/api/auth/login', { username: u, password: PASS })
    assert.equal(r.status, 200)
    cookies[u] = r.cookie!
  }
})

describe('privacy', () => {
  it('a private entry does not exist for anyone else', async () => {
    const e = await add('ada', { title: 'Surprise party planning', start: '2026-12-10T18:00:00Z', end: '2026-12-10T19:00:00Z' })
    assert.equal(e.source, 'miracle')
    assert.ok(e.mine && e.canEdit)
    const mine = await view('ada')
    const primary = mine.calendars.find((c) => c.primary)!
    assert.equal(primary.name, 'Private')
    assert.equal(e.calendar, primary.id)
    assert.ok(mine.entries.some((x) => x.id === e.id))

    for (const who of ['bea', 'sam', 'vic']) {
      const v = await view(who)
      assert.ok(!v.entries.some((x) => x.id === e.id), who)
      assert.ok(!v.calendars.some((c) => c.id === primary.id), who)
      assert.equal((await call(who, 'GET', `/api/hours/entries/${e.id}`)).status, 404)
    }
    assert.equal((await call('bea', 'PATCH', `/api/hours/entries/${e.id}`, { title: 'x' })).status, 404)
    assert.equal((await call('bea', 'DELETE', `/api/hours/entries/${e.id}`)).status, 404)
    assert.equal((await call('bea', 'PATCH', `/api/hours/calendars/${primary.id}`, { visible: false })).status, 404)
    assert.equal((await call('bea', 'POST', '/api/hours/entries', { calendar: primary.id, title: 'x', start: '2026-12-10', end: '2026-12-11' })).status, 404)

    const titled = lines().filter((l) => l.summary.includes('Surprise party'))
    assert.ok(titled.length)
    for (const l of titled) { assert.ok(hears(l, 'ada')); assert.ok(!hears(l, 'bea')); assert.ok(!hears(l, 'sam')) }
    // Tools see what the caller sees.
    const found: any = await core.tools.call('hours.find', { q: 'surprise' }, { actor: you('bea') })
    assert.equal(found.entries.length, 0)
    const foundA: any = await core.tools.call('hours.find', { q: 'surprise' }, { actor: you('ada', 'owner') })
    assert.equal(foundA.entries.length, 1)
  })

  it('people lists everyone else who is not disabled', async () => {
    const v = await view('bea')
    assert.deepEqual(v.people.map((p) => p.username).sort(), ['ada', 'sam', 'vic'])
  })
})

describe('sharing', () => {
  let family: HoursCalendar
  it('a shared calendar: edit, view, and its list seen by its owner alone', async () => {
    const r = await call('ada', 'POST', '/api/hours/calendars', { name: 'Family', shared: [{ with: 'BEA', can: 'edit' }, { with: 'sam', can: 'view' }] })
    assert.equal(r.status, 201)
    family = r.json
    assert.deepEqual(family.shared, [{ with: 'bea', can: 'edit' }, { with: 'sam', can: 'view' }])

    const e = await add('bea', { calendar: family.id, title: 'Dinner at Rosa\'s', start: '2026-12-18T19:00', end: '2026-12-18T21:00', tz: 'America/New_York' })
    assert.equal(e.start, '2026-12-19T00:00:00.000Z')
    const created = lines('hours.entry.created').find((l) => l.data?.id === e.id)!
    assert.equal(created.summary, 'Bea added Dinner at Rosa\'s on Friday, December 18 at 7 PM.')
    for (const who of ['ada', 'bea', 'sam']) assert.ok(hears(created, who), who)
    assert.ok(!hears(created, 'vic'))

    const a = (await view('ada')).entries.find((x) => x.id === e.id)!
    assert.ok(a.canEdit && !a.mine)
    const s = await view('sam')
    const sCal = s.calendars.find((c) => c.id === family.id)!
    assert.equal(sCal.canEdit, false)
    assert.equal(sCal.shared, undefined)
    assert.equal(s.entries.find((x) => x.id === e.id)!.canEdit, false)
    assert.equal((await call('sam', 'PATCH', `/api/hours/entries/${e.id}`, { title: 'Mine now' })).status, 403)
    assert.equal((await call('sam', 'POST', '/api/hours/entries', { calendar: family.id, title: 'x', start: '2026-12-10', end: '2026-12-11' })).status, 403)
    assert.equal((await call('bea', 'PATCH', `/api/hours/calendars/${family.id}`, { name: 'Ours' })).status, 403)
    assert.equal((await call('bea', 'DELETE', `/api/hours/calendars/${family.id}`)).status, 403)
    // The calendar's owner may change an entry someone else wrote in it.
    assert.equal((await call('ada', 'PATCH', `/api/hours/entries/${e.id}`, { location: 'Rosa\'s' })).status, 200)
  })

  it('an entry shared on its own, seen under a calendar that does not give the private one away', async () => {
    const e = await add('ada', { title: 'Dentist', start: '2026-12-15T14:00:00Z', end: '2026-12-15T15:00:00Z', shared: [{ with: 'sam', can: 'view' }] })
    assert.deepEqual(e.shared, [{ with: 'sam', can: 'view' }])
    const s = await view('sam')
    const seen = s.entries.find((x) => x.id === e.id)!
    assert.equal(seen.calendar, 'with_ada')
    assert.equal(seen.shared, undefined)
    const via = s.calendars.find((c) => c.id === 'with_ada')!
    assert.equal(via.name, 'Shared by Ada')
    assert.ok(!s.calendars.some((c) => c.owner === 'ada' && c.primary)) // Ada's Private stays unseen
    assert.ok(!(await view('bea')).entries.some((x) => x.id === e.id))

    assert.equal((await call('sam', 'PATCH', `/api/hours/entries/${e.id}`, { title: 'x' })).status, 403)
    // edit through the entry's own list; still only its writer changes who has it
    await call('ada', 'PATCH', `/api/hours/entries/${e.id}`, { shared: [{ with: 'sam', can: 'edit' }] })
    assert.equal((await call('sam', 'PATCH', `/api/hours/entries/${e.id}`, { notes: 'bring card' })).status, 200)
    assert.equal((await call('sam', 'PATCH', `/api/hours/entries/${e.id}`, { shared: [{ with: 'bea', can: 'view' }] })).status, 403)

    // An entry's share adds to its calendar's: view through Family, edit through the entry.
    const f = await add('ada', { calendar: family.id, title: 'Tree up', start: '2026-12-12', end: '2026-12-13', shared: [{ with: 'sam', can: 'edit' }] })
    const sf = (await view('sam')).entries.find((x) => x.id === f.id)!
    assert.equal(sf.calendar, family.id)
    assert.equal(sf.canEdit, true)

    // Unsharing: the person dropped hears only that it stopped, and then it is gone.
    await call('ada', 'PATCH', `/api/hours/entries/${e.id}`, { shared: [], title: 'Dentist (root canal)' })
    const updated = lines('hours.entry.updated').find((l) => l.data?.id === e.id && l.summary.includes('root canal'))!
    assert.ok(!hears(updated, 'sam'))
    const stopped = lines('hours.entry.removed').find((l) => l.data?.id === e.id)!
    assert.ok(hears(stopped, 'sam'))
    assert.ok(!stopped.summary.includes('root canal'))
    assert.equal((await call('sam', 'GET', `/api/hours/entries/${e.id}`)).status, 404)
  })

  it('shares name real accounts that are not disabled', async () => {
    for (const who of ['nobody', 'gone']) {
      const r = await call('ada', 'POST', '/api/hours/entries', { title: 'x', start: '2026-12-10', end: '2026-12-11', shared: [{ with: who, can: 'view' }] })
      assert.equal(r.status, 400, who)
    }
    assert.equal((await call('ada', 'POST', '/api/hours/calendars', { name: 'x', shared: [{ with: 'nobody' }] })).status, 400)
  })

  it('unsharing a calendar takes it away and tells only those it was taken from', async () => {
    const r = await call('ada', 'PATCH', `/api/hours/calendars/${family.id}`, { shared: [{ with: 'bea', can: 'edit' }] })
    assert.equal(r.status, 200)
    assert.ok(!(await view('sam')).calendars.some((c) => c.id === family.id))
    const removed = lines('hours.calendar.removed').find((l) => l.data?.id === family.id)!
    assert.ok(hears(removed, 'sam') && !hears(removed, 'bea'))
  })

  it('colour and visibility are each person\'s own', async () => {
    assert.equal((await call('bea', 'PATCH', `/api/hours/calendars/${family.id}`, { visible: false, color: '#112233' })).status, 200)
    const r = await view('bea')
    const cal = r.calendars.find((c) => c.id === family.id)!
    assert.equal(cal.visible, false)
    assert.equal(cal.color, '#112233')
    assert.ok(!r.entries.some((e) => e.calendar === family.id))
    const a = await view('ada')
    const aCal = a.calendars.find((c) => c.id === family.id)!
    assert.equal(aCal.visible, true)
    assert.notEqual(aCal.color, '#112233')
    assert.ok(a.entries.some((e) => e.calendar === family.id))
    await call('bea', 'PATCH', `/api/hours/calendars/${family.id}`, { visible: true })
  })
})

describe('repeating entries', () => {
  it('keeps 7 PM at 7 PM across a clock change', async () => {
    const e = await add('ada', { title: 'Choir', start: '2026-10-22T19:00', end: '2026-10-22T20:30', tz: 'America/New_York', repeat: { freq: 'weekly' } })
    const v = await view('ada', '2026-10-20', '2026-11-20')
    const occ = v.entries.filter((x) => x.series === e.id)
    assert.deepEqual(occ.map((x) => x.id.split('~')[1]), ['20261022', '20261029', '20261105', '20261112', '20261119'])
    assert.equal(occ[1].start, '2026-10-29T23:00:00.000Z') // EDT
    assert.equal(occ[2].start, '2026-11-06T00:00:00.000Z') // EST: still 7 PM local
    assert.equal(occ[2].end, '2026-11-06T01:30:00.000Z')
    assert.deepEqual(occ[2].repeat, { freq: 'weekly' })
  })

  it('expands weekly by weekday, counts, until, and skips months without a 31st', () => {
    const r = rangeOf('2027-01-01', '2027-08-01')
    const m = expand({ start: '2027-01-31', end: '2027-02-01', allDay: true, tz: 'UTC', repeat: { freq: 'monthly' } }, r)
    assert.deepEqual(m.map((o) => o.start), ['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31'])
    const w = expand({ start: '2027-01-04T09:00:00.000Z', end: '2027-01-04T10:00:00.000Z', allDay: false, tz: 'UTC', repeat: { freq: 'weekly', byDay: ['MO', 'WE'], count: 3 } }, r)
    assert.deepEqual(w.map((o) => o.day), ['20270104', '20270106', '20270111'])
    const d = expand({ start: '2027-01-01', end: '2027-01-02', allDay: true, tz: 'UTC', repeat: { freq: 'daily', interval: 2, until: '2027-01-07' } }, r)
    assert.deepEqual(d.map((o) => o.start), ['2027-01-01', '2027-01-03', '2027-01-05', '2027-01-07'])
    const y = expand({ start: '2024-02-29', end: '2024-03-01', allDay: true, tz: 'UTC', repeat: { freq: 'yearly' } }, rangeOf('2025-01-01', '2029-01-01'))
    assert.deepEqual(y.map((o) => o.start), ['2028-02-29'])
  })

  it('changes and cancels one occurrence, or the whole series', async () => {
    const e = await add('ada', { title: 'Gym', start: '2026-12-07T12:00:00Z', end: '2026-12-07T13:00:00Z', tz: 'UTC', repeat: { freq: 'daily', count: 5 } })
    const one = await call('ada', 'PATCH', `/api/hours/entries/${e.id}~20261208?scope=one`, { title: 'Gym (legs)', start: '2026-12-08T15:00:00Z', end: '2026-12-08T16:00:00Z' })
    assert.equal(one.status, 200, JSON.stringify(one.json))
    assert.equal(one.json.title, 'Gym (legs)')
    assert.equal(one.json.series, e.id)
    let occ = (await view('ada')).entries.filter((x) => x.series === e.id)
    assert.equal(occ.length, 5)
    assert.deepEqual(occ.map((x) => x.title), ['Gym', 'Gym (legs)', 'Gym', 'Gym', 'Gym'])
    assert.equal(occ[1].start, '2026-12-08T15:00:00.000Z')

    assert.equal((await call('ada', 'DELETE', `/api/hours/entries/${e.id}~20261209`)).status, 200)
    assert.equal((await call('ada', 'GET', `/api/hours/entries/${e.id}~20261209`)).status, 404)
    assert.equal((await call('ada', 'GET', `/api/hours/entries/${e.id}~20261230`)).status, 404) // not a day it falls on
    assert.equal((await call('ada', 'PATCH', `/api/hours/entries/${e.id}~20261210`, { repeat: { freq: 'weekly' } })).status, 400)

    const all = await call('ada', 'PATCH', `/api/hours/entries/${e.id}~20261210?scope=all`, { title: 'Workout', start: '2026-12-10T13:00:00Z' })
    assert.equal(all.status, 200, JSON.stringify(all.json))
    occ = (await view('ada')).entries.filter((x) => x.series === e.id)
    assert.deepEqual(occ.map((x) => x.title), ['Workout', 'Gym (legs)', 'Workout', 'Workout'])
    assert.equal(occ[0].start, '2026-12-07T13:00:00.000Z')
    assert.equal(occ[0].end, '2026-12-07T14:00:00.000Z')

    assert.equal((await call('ada', 'DELETE', `/api/hours/entries/${e.id}~20261210?scope=all`)).status, 200)
    assert.equal((await view('ada')).entries.filter((x) => x.series === e.id).length, 0)
  })
})

describe('watches', () => {
  it('marks working days, takes single-day changes, and is shared view only', async () => {
    const r = await call('ada', 'POST', '/api/hours/watches', { name: 'B shift', anchor: '2026-12-19', cycle: [1, 3], startTime: '07:00', hours: 24, shared: ['bea'] })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    const id = r.json.id
    const day = await call('ada', 'PUT', `/api/hours/watches/${id}/days/2026-12-24`, { kind: 'on', note: 'Trade with Smith' })
    assert.deepEqual(day.json.days, [{ date: '2026-12-24', kind: 'on', note: 'Trade with Smith' }])
    await call('ada', 'PUT', `/api/hours/watches/${id}/days/2026-12-23`, { kind: 'off' })

    const agenda: any = await core.tools.call('hours.agenda', { from: '2026-12-19', days: 10 }, { actor: you('ada', 'owner') })
    const shifts = agenda.items.filter((x: any) => x.kind === 'shift').map((x: any) => x.day)
    assert.deepEqual(shifts, ['2026-12-19', '2026-12-24', '2026-12-27'])
    assert.match(agenda.text, /on shift \(B shift, 24 h\)/)

    const rv = await view('bea')
    const w = rv.watches.find((x) => x.id === id)!
    assert.ok(w && !w.mine)
    assert.deepEqual(w.shared, [])
    assert.ok(!(await view('sam')).watches.some((x) => x.id === id))
    assert.equal((await call('sam', 'PATCH', `/api/hours/watches/${id}`, { visible: false })).status, 404)
    assert.equal((await call('bea', 'PATCH', `/api/hours/watches/${id}`, { name: 'Mine' })).status, 403)
    assert.equal((await call('bea', 'PUT', `/api/hours/watches/${id}/days/2026-12-25`, { kind: 'off' })).status, 403)
    // Bea's switch is hers alone.
    assert.equal((await call('bea', 'PATCH', `/api/hours/watches/${id}`, { visible: false })).json.visible, false)
    assert.equal((await view('ada')).watches.find((x) => x.id === id)!.visible, true)

    assert.equal((await call('ada', 'DELETE', `/api/hours/watches/${id}/days/2026-12-23`)).json.days.length, 1)
    assert.equal((await call('ada', 'POST', '/api/hours/watches', { name: 'x', anchor: '2026-12-19', cycle: [0] })).status, 400)
  })
})

describe('roles and agents', () => {
  it('a viewer never writes, over HTTP or through a tool', async () => {
    assert.equal((await call('vic', 'POST', '/api/hours/entries', { title: 'x', start: '2026-12-10', end: '2026-12-11' })).status, 403)
    await assert.rejects(core.tools.call('hours.add', { title: 'x', start: '2026-12-10', end: '2026-12-11' }, { actor: you('vic', 'viewer') }), /look, not touch/)
    assert.equal((await view('vic')).calendars.filter((c) => c.source === 'miracle').length, 0) // no Private made for a viewer
  })

  it('an agent token acts for its holder; removal is gated', async () => {
    sigil.issue('bea-phone', 'Bea phone', 'bea')
    const agent: Actor = { kind: 'agent', id: 'bea-phone', name: 'Bea phone' }
    const added: any = await core.tools.call('hours.add', { title: 'Pick up cake', start: '2026-12-11', end: '2026-12-12' }, { actor: agent })
    assert.equal(added.owner, 'bea')
    const agenda: any = await core.tools.call('hours.agenda', { from: '2026-12-01', to: '2027-01-01' }, { actor: agent })
    assert.ok(agenda.text.includes('Pick up cake'))
    assert.ok(!agenda.text.includes('Surprise party'))
    await assert.rejects(core.tools.call('hours.remove', { id: added.id }, { actor: agent }), /only an owner/)
    assert.equal(core.services.hours.agenda('bea', '2026-12-01', '2027-01-01').items.some((x: any) => x.title === 'Pick up cake'), true)
  })
})

describe('providers', () => {
  it('lays Google and feed calendars over, and drops anything of a calendar the person does not have', async () => {
    const v = await view('ada')
    assert.ok(v.calendars.some((c) => c.id === 'g.a1.Y2Fs'))
    assert.ok(v.entries.some((e) => e.id === gEntry.id))
    assert.ok(v.entries.some((e) => e.id === 'f.feed1.abc'))
    assert.ok(!v.entries.some((e) => e.title === 'Leaked'))
    assert.ok(!(await view('bea')).entries.some((e) => e.source !== 'miracle'))
    await call('ada', 'PATCH', '/api/hours/calendars/f.feed1', { visible: false })
    assert.ok(!(await view('ada')).entries.some((e) => e.id === 'f.feed1.abc'))
    assert.equal((await call('ada', 'PATCH', '/api/hours/calendars/f.feed1', { name: 'x' })).status, 400)
    assert.equal((await call('ada', 'DELETE', '/api/hours/calendars/g.a1.Y2Fs')).status, 400)
  })

  it('passes writes to the provider that owns them, and refuses writes to a read-only one', async () => {
    const c = await call('ada', 'POST', '/api/hours/entries', { calendar: 'g.a1.Y2Fs', title: 'Review', start: '2026-12-21T16:00:00Z', end: '2026-12-21T17:00:00Z' })
    assert.equal(c.status, 201)
    assert.equal(c.json.id, 'g.a1.Y2Fs.new')
    assert.equal((await call('ada', 'PATCH', `/api/hours/entries/${gEntry.id}?scope=all`, { title: 'Daily standup' })).json.title, 'Daily standup')
    assert.equal((await call('ada', 'PATCH', `/api/hours/entries/${gEntry.id}`, { calendar: 'cal_x' })).status, 400)
    assert.equal((await call('ada', 'DELETE', `/api/hours/entries/${gEntry.id}`)).status, 200)
    assert.deepEqual(writes, ['create ada g.a1.Y2Fs', `update ada ${gEntry.id} all`, `remove ada ${gEntry.id} one`])
    const ro = await call('ada', 'POST', '/api/hours/entries', { calendar: 'f.feed1', title: 'x', start: '2026-12-10', end: '2026-12-11' })
    assert.equal(ro.status, 400)
    assert.equal(ro.json.error, 'This calendar can only be read here.')
    // Someone without the calendar cannot write to it either.
    assert.equal((await call('bea', 'POST', '/api/hours/entries', { calendar: 'g.a1.Y2Fs', title: 'x', start: '2026-12-10', end: '2026-12-11' })).status, 404)
    assert.equal((await call('bea', 'DELETE', `/api/hours/entries/${gEntry.id}`)).status, 404)
    const line = lines('hours.entry.created').find((l) => l.data?.id === 'g.a1.Y2Fs.new')!
    assert.ok(hears(line, 'ada') && !hears(line, 'bea'))
  })
})

describe('reminders', () => {
  it('rings each person who can see it, once, even after a restart', async () => {
    const pushes: { who: string; tag: string; body: string }[] = []
    core.services.trumpet = { notify: (who: string, p: any) => { pushes.push({ who, tag: p.tag, body: p.body }) } }
    const start = Date.now() + 30 * 60_000
    const cal = await call('ada', 'POST', '/api/hours/calendars', { name: 'Us', shared: [{ with: 'bea', can: 'view' }] })
    const e = await add('ada', { calendar: cal.json.id, title: 'Date night', start: new Date(start).toISOString(), end: new Date(start + 3600_000).toISOString(), remind: [10, 60], tz: 'UTC' })
    const priv = await add('ada', { title: 'Secret gift pickup', start: new Date(start).toISOString(), end: new Date(start + 3600_000).toISOString(), remind: [10] })

    assert.equal(await core.services.hours.remind(start - 25 * 60_000), 0) // nothing due yet (the 60 was more than 15 minutes late)
    await core.services.hours.remind(start - 9 * 60_000)
    const dateNight = pushes.filter((p) => p.tag.includes(e.id))
    assert.deepEqual(dateNight.map((p) => p.who).sort(), ['ada', 'bea'])
    assert.ok(dateNight.every((p) => p.body.startsWith('Date night')))
    assert.deepEqual(pushes.filter((p) => p.tag.includes(priv.id)).map((p) => p.who), ['ada'])
    assert.ok(!pushes.some((p) => p.who === 'bea' && p.body.includes('Secret')))

    // A second hub process over the same database: nothing is sent twice.
    const before = pushes.length
    const { makeReminders } = await import('../server/hours/reminders.ts')
    const { makeStore } = await import('../server/hours/store.ts')
    const { makePeople } = await import('../server/hours/access.ts')
    const again = makeReminders(core, makeStore(core, makePeople(core)))
    assert.equal(await again.check(start - 8 * 60_000), 0)
    assert.equal(pushes.length, before)
  })
})

describe('the view', () => {
  it('checks the range and sorts all-day before timed', async () => {
    assert.equal((await call('ada', 'GET', '/api/hours?from=2026-12-01&to=2028-12-01')).status, 400)
    assert.equal((await call('ada', 'GET', '/api/hours?from=2026-12-05&to=2026-12-01')).status, 400)
    const v = await view('ada', '2026-12-12', '2026-12-13')
    assert.equal(v.entries[0].title, 'Tree up')
    assert.equal(v.syncing, false)
    assert.deepEqual(v.google, { configured: false, redirectUri: '', accounts: [] })
    const sync = await call('ada', 'POST', '/api/hours/sync')
    assert.deepEqual(sync.json, { changed: false })
  })
})
