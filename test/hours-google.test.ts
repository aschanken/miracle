import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

const tmp = mkdtempSync(join(tmpdir(), 'miracle-hours-google-'))
process.env.MIRACLE_DATA = tmp
delete process.env.MIRACLE_DEV

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { google, setGoogleFetch, tuning, googleState } = await import('../server/hours/google.ts')
const map = await import('../server/hours/google-map.ts')
const { db } = await import('../server/core/db.ts')

tuning.retryMs = 0

// ── a fake Google ───────────────────────────────────────────────────────────
interface FEvent { ev: any; seq: number }
class FakeGoogle {
  clientId = 'cid-123.apps.googleusercontent.com'
  clientSecret = 'GOCSPX-supersecret'
  seq = 1
  codes = new Map<string, { email: string; name: string; scope: string; refresh: boolean }>()
  access = new Map<string, string>() // access token -> email
  refresh = new Map<string, string>() // refresh token -> email
  revoked: string[] = []
  badRefresh = new Set<string>() // emails whose refresh grant is dead
  calendars = new Map<string, any[]>() // email -> calendarList entries
  events = new Map<string, Map<string, FEvent>>() // `${email}|${calId}` -> id -> event
  acl = new Map<string, any[]>()
  gone410 = new Set<string>()
  log: { method: string; path: string; query: Record<string, string>; body?: any; auth?: string }[] = []
  n = 0
  expiresIn = 3600
  pageSize = 2
  ttl401 = 0
  key(email: string, cal: string) { return `${email}|${cal}` }
  addCal(email: string, c: any) { const l = this.calendars.get(email) ?? []; l.push({ selected: true, accessRole: 'owner', timeZone: 'America/Los_Angeles', defaultReminders: [{ method: 'popup', minutes: 30 }], ...c }); this.calendars.set(email, l) }
  put(email: string, cal: string, ev: any) {
    const k = this.key(email, cal); const m = this.events.get(k) ?? new Map(); this.events.set(k, m)
    this.seq++
    m.set(ev.id, { ev: { status: 'confirmed', updated: '2026-12-01T00:00:00Z', ...ev, etag: `"e${this.seq}"` }, seq: this.seq })
    return m.get(ev.id)!.ev
  }
  cancel(email: string, cal: string, id: string) { const m = this.events.get(this.key(email, cal))!; this.seq++; m.set(id, { ev: { id, status: 'cancelled' }, seq: this.seq }) }
  code(email: string, o: Partial<{ scope: string; refresh: boolean; name: string }> = {}) {
    const c = `code${++this.n}`
    this.codes.set(c, { email, name: o.name ?? 'Test Person', scope: o.scope ?? 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar', refresh: o.refresh ?? true })
    return c
  }
  json(status: number, body: unknown) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url)
    const method = init.method ?? 'GET'
    const query = Object.fromEntries(u.searchParams)
    let body: any = init.body
    const headers = (init.headers ?? {}) as Record<string, string>
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = Object.fromEntries(new URLSearchParams(body)) } }
    const auth = headers.authorization?.replace('Bearer ', '')
    if (u.host === 'oauth2.googleapis.com') {
      if (u.pathname === '/revoke') { this.revoked.push(body.token); return this.json(200, {}) }
      if (body.client_id !== this.clientId || body.client_secret !== this.clientSecret) return this.json(401, { error: 'invalid_client' })
      if (body.grant_type === 'authorization_code') {
        const c = this.codes.get(body.code)
        if (!c || !body.code_verifier || !body.redirect_uri) return this.json(400, { error: 'invalid_grant' })
        this.codes.delete(body.code)
        const access = `at${++this.n}`; this.access.set(access, c.email)
        const out: any = { access_token: access, expires_in: this.expiresIn, scope: c.scope, token_type: 'Bearer' }
        if (c.refresh) { const r = `rt${++this.n}`; this.refresh.set(r, c.email); out.refresh_token = r }
        return this.json(200, out)
      }
      if (body.grant_type === 'refresh_token') {
        const email = this.refresh.get(body.refresh_token)
        if (!email || this.badRefresh.has(email)) return this.json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
        const access = `at${++this.n}`; this.access.set(access, email)
        this.log.push({ method: 'REFRESH', path: '/token', query: {} })
        return this.json(200, { access_token: access, expires_in: this.expiresIn })
      }
      return this.json(400, { error: 'unsupported_grant_type' })
    }
    const email = auth ? this.access.get(auth) : undefined
    if (u.host === 'openidconnect.googleapis.com') return email ? this.json(200, { sub: `sub-${email}`, email, name: 'Test Person', email_verified: true }) : this.json(401, {})
    this.log.push({ method, path: u.pathname.replace('/calendar/v3', ''), query, body, auth })
    if (!email) return this.json(401, { error: { code: 401, message: 'Invalid Credentials' } })
    if (this.ttl401 > 0) { this.ttl401--; this.access.delete(auth!); return this.json(401, { error: { code: 401 } }) }
    const path = u.pathname.replace('/calendar/v3', '')
    let m: RegExpExecArray | null
    if (path === '/colors') return this.json(200, { event: { '1': { background: '#a4bdfc' }, '5': { background: '#fbd75b' } } })
    if (path === '/users/me/calendarList' && method === 'GET') return this.json(200, { items: this.calendars.get(email) ?? [] })
    if (path === '/users/me/calendarList' && method === 'POST') {
      const l = this.calendars.get(email) ?? []
      if (l.some((c) => c.id === body.id)) return this.json(409, { error: { code: 409 } })
      l.push({ ...body, summary: body.id, accessRole: 'owner' }); this.calendars.set(email, l); return this.json(200, body)
    }
    if ((m = /^\/users\/me\/calendarList\/(.+)$/.exec(path)) && method === 'PATCH') {
      const c = (this.calendars.get(email) ?? []).find((x) => x.id === decodeURIComponent(m![1])); Object.assign(c, body); return this.json(200, c)
    }
    if (path === '/calendars' && method === 'POST') {
      const id = `new${++this.n}@group.calendar.google.com`
      this.addCal(email, { id, summary: body.summary, timeZone: body.timeZone ?? 'UTC', backgroundColor: '#9fe1e7' })
      return this.json(200, { id, summary: body.summary })
    }
    if ((m = /^\/calendars\/([^/]+)\/acl$/.exec(path))) {
      const id = decodeURIComponent(m[1])
      const l = this.acl.get(this.key(email, id)) ?? [{ scope: { type: 'user', value: email }, role: 'owner' }]
      if (method === 'GET') return this.json(200, { items: l })
      if (String(body.scope.value).startsWith('bad')) return this.json(400, { error: { code: 400 } })
      l.push({ scope: body.scope, role: body.role }); this.acl.set(this.key(email, id), l)
      return this.json(200, l.at(-1))
    }
    if ((m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path))) {
      const cal = decodeURIComponent(m[1]), eid = m[2] && decodeURIComponent(m[2])
      const cl = (this.calendars.get(email) ?? []).find((c) => c.id === cal)
      if (!cl) return this.json(404, { error: { code: 404, errors: [{ reason: 'notFound' }] } })
      const store = this.events.get(this.key(email, cal)) ?? new Map<string, FEvent>(); this.events.set(this.key(email, cal), store)
      if (!eid && method === 'GET') {
        if (cl.accessRole === 'freeBusyReader') return this.json(403, { error: { code: 403, errors: [{ reason: 'forbidden' }] } })
        let after = 0
        if (query.syncToken) { if (this.gone410.has(this.key(email, cal))) { this.gone410.delete(this.key(email, cal)); return this.json(410, { error: { code: 410 } }) } after = Number(query.syncToken.replace('st', '')) }
        let items = [...store.values()].filter((x) => x.seq > after).map((x) => x.ev).filter((ev) => !ev.recurrence) // singleEvents: no masters
        if (!query.syncToken) {
          if (!query.timeMin || !query.timeMax || query.singleEvents !== 'true') return this.json(400, { error: { code: 400 } })
          items = items.filter((ev) => ev.status !== 'cancelled')
        } else if (query.timeMin || query.timeMax) return this.json(400, { error: { code: 400, message: 'timeMin with syncToken' } })
        const start = Number(query.pageToken ?? 0)
        const page = items.slice(start, start + this.pageSize)
        const out: any = { items: page }
        if (start + this.pageSize < items.length) out.nextPageToken = String(start + this.pageSize)
        else out.nextSyncToken = `st${this.seq}`
        return this.json(200, out)
      }
      if (!eid && method === 'POST') {
        if (cl.accessRole === 'reader') return this.json(403, { error: { code: 403, errors: [{ reason: 'forbidden' }] } })
        const id = `ev${++this.n}x`
        const ev = this.put(email, cal, { id, htmlLink: `https://www.google.com/calendar/event?eid=${id}`, ...body })
        if (ev.recurrence) this.put(email, cal, { id: `${id}_${ev.start.dateTime.replace(/[-:]|\.\d+/g, '')}`, recurringEventId: id, summary: ev.summary, start: ev.start, end: ev.end })
        return this.json(200, ev)
      }
      const cur = eid ? store.get(eid) : undefined
      if (eid && method === 'GET') return cur && cur.ev.status !== 'cancelled' ? this.json(200, cur.ev) : this.json(404, { error: { code: 404 } })
      if (eid && method === 'PATCH') {
        if (!cur) return this.json(404, { error: { code: 404 } })
        const next = { ...cur.ev }
        for (const [k, v] of Object.entries(body)) { if (v === null) delete next[k]; else if (v && typeof v === 'object' && !Array.isArray(v) && next[k]) { next[k] = { ...next[k], ...(v as object) }; for (const [kk, vv] of Object.entries(v as object)) if (vv === null) delete next[k][kk] } else next[k] = v }
        return this.json(200, this.put(email, cal, next))
      }
      if (eid && method === 'DELETE') {
        if (!cur || cur.ev.status === 'cancelled') return this.json(410, { error: { code: 410 } })
        this.cancel(email, cal, eid)
        for (const x of store.values()) if (x.ev.recurringEventId === eid) this.cancel(email, cal, x.ev.id)
        return new Response(null, { status: 204 })
      }
    }
    return this.json(404, { error: { code: 404, message: `fake has no ${method} ${path}` } })
  }
}

const G = new FakeGoogle()
const CAL = 'ash@example.com'
const FAM = 'family123@group.calendar.google.com'

// ── the app ─────────────────────────────────────────────────────────────────
const app = new Hono()
const core = makeCore(app)
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
const ACTORS: Record<string, any> = {
  ash: { kind: 'you', role: 'owner', id: 'ash', name: 'Ash' },
  wren: { kind: 'you', role: 'member', id: 'Wren', name: 'Wren' },
  view: { kind: 'you', role: 'viewer', id: 'view', name: 'Viewer' },
}
app.use('/api/*', async (c, next) => { const a = ACTORS[c.req.header('x-user') ?? '']; if (!a) return c.json({ error: 'no' }, 401); c.set('actor', a); await next() })

async function call(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await app.request(path, { method, headers: { 'x-user': user, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let json: any = null; try { json = text ? JSON.parse(text) : null } catch { /* not json */ }
  return { status: r.status, json, text, location: r.headers.get('location') ?? '' }
}
/** run the whole sign-in: connect, then the callback with a code for `email` */
async function signIn(user: string, email: string, opts: Parameters<FakeGoogle['code']>[1] = {}) {
  const c = await call(user, 'GET', '/api/hours/google/connect')
  assert.equal(c.status, 302, c.text)
  const state = new URL(c.location).searchParams.get('state')!
  const cb = await call(user, 'GET', `/api/hours/google/callback?code=${G.code(email, opts)}&state=${state}`)
  return { connect: c, cb, state }
}
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const FROM = '2026-01-01T00:00:00Z', TO = '2028-12-31T00:00:00Z'
const list = (user: string, from = FROM, to = TO) => google.entries(ACTORS[user].id, from, to)
const scrollLines = (type: string) => core.scroll.query({ limit: 500 }).filter((e: any) => e.type === type)

before(() => {
  setGoogleFetch(G.fetch)
  google.register(core)
  const now = Date.now()
  const iso = (d: number, h = 0) => new Date(now + d * 86400000 + h * 3600000).toISOString()
  G.addCal(CAL, { id: CAL, summary: CAL, primary: true, backgroundColor: '#4285F4' })
  G.addCal(CAL, { id: FAM, summary: 'Family', summaryOverride: 'The Family', backgroundColor: '#16a765', accessRole: 'writer' })
  G.addCal(CAL, { id: 'ro@group.calendar.google.com', summary: 'Wren work', accessRole: 'reader', backgroundColor: '#f83a22' })
  G.addCal(CAL, { id: 'hidden@group.calendar.google.com', summary: 'Not shown', selected: false })
  G.put(CAL, CAL, { id: 'shift1', summary: 'B shift', start: { date: new Date(now + 2 * 86400000).toISOString().slice(0, 10) }, end: { date: new Date(now + 3 * 86400000).toISOString().slice(0, 10) }, colorId: '5' })
  G.put(CAL, CAL, { id: 'dinner', summary: "Dinner at Rosa's", start: { dateTime: iso(3), timeZone: 'America/Los_Angeles' }, end: { dateTime: iso(3, 2) }, location: 'Rosa\'s', description: 'Table for <b>two</b><br>bring wine &amp; cheese', hangoutLink: 'https://meet.google.com/abc-defg-hij', htmlLink: 'https://www.google.com/calendar/event?eid=dinner', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }, { method: 'email', minutes: 10 }] }, attendees: [{ email: 'wren@example.com', displayName: 'Wren', responseStatus: 'accepted' }, { email: CAL, self: true, responseStatus: 'needsAction' }], organizer: { self: true, email: CAL } })
  G.put(CAL, CAL, { id: 'weekly_20270105T180000Z', recurringEventId: 'weekly', summary: 'Trash night', start: { dateTime: iso(5), timeZone: 'America/Los_Angeles' }, end: { dateTime: iso(5, 1) }, reminders: { useDefault: true } })
  G.put(CAL, CAL, { id: 'weekly_20270112T180000Z', recurringEventId: 'weekly', summary: 'Trash night', start: { dateTime: iso(12), timeZone: 'America/Los_Angeles' }, end: { dateTime: iso(12, 1) } })
  G.put(CAL, FAM, { id: 'soccer', summary: 'Soccer', start: { dateTime: iso(4) }, end: { dateTime: iso(4, 1) } })
  G.put(CAL, 'ro@group.calendar.google.com', { id: 'wrenshift', summary: 'Wren: clinic', start: { dateTime: iso(6) }, end: { dateTime: iso(6, 8) } })
})

describe('ids and mapping', () => {
  it('round-trips ids and keeps them URL-safe', () => {
    const cid = map.calendarIdOf('a1', 'fam@group.calendar.google.com')
    assert.match(cid, /^g\.a1\.[A-Za-z0-9_-]+$/)
    assert.deepEqual(map.parseCalendarId(cid), { account: 'a1', cal: 'fam@group.calendar.google.com' })
    const eid = map.entryIdOf('a1', 'x#y@holiday.calendar.google.com', 'abc_20270105T180000Z')
    assert.deepEqual(map.parseEntryId(eid), { account: 'a1', cal: 'x#y@holiday.calendar.google.com', event: 'abc_20270105T180000Z' })
    assert.equal(map.parseEntryId('g.a1.!!.x'), undefined)
    assert.equal(map.parseCalendarId('f.1'), undefined)
  })
  it('maps repeats both ways, with UNTIL in UTC for timed entries', () => {
    const r = map.repeatToRRule({ freq: 'weekly', interval: 2, byDay: ['MO', 'WE'], until: '2027-03-01' }, false, 'America/Los_Angeles')
    assert.equal(r, 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270302T075959Z')
    assert.equal(map.repeatToRRule({ freq: 'monthly', count: 6 }, true, 'UTC'), 'RRULE:FREQ=MONTHLY;COUNT=6')
    assert.equal(map.repeatToRRule({ freq: 'daily', until: '2027-03-01' }, true, 'UTC'), 'RRULE:FREQ=DAILY;UNTIL=20270301')
    assert.deepEqual(map.rruleToRepeat([r], 'America/Los_Angeles'), { freq: 'weekly', interval: 2, byDay: ['MO', 'WE'], until: '2027-03-01' })
  })
  it('turns descriptions into text and picks the nearest colour id', () => {
    assert.equal(map.cleanNotes('Table for <b>two</b><br>wine &amp; cheese'), 'Table for two\nwine & cheese')
    assert.equal(map.nearestColorId('#fbd75b'), '5')
    assert.equal(map.nearestColorId('#51b749'), '10')
  })
})

describe('client and sign-in', () => {
  it('only an owner sets the client; secrets stay in the Ark', async () => {
    assert.equal((await call('ash', 'GET', '/api/hours/google')).json.configured, false)
    assert.equal((await call('wren', 'PUT', '/api/hours/google/client', { clientId: G.clientId, clientSecret: G.clientSecret })).status, 403)
    assert.equal((await call('ash', 'PUT', '/api/hours/google/client', { clientId: 'x' })).status, 400)
    const ok = await call('ash', 'PUT', '/api/hours/google/client', { clientId: G.clientId, clientSecret: G.clientSecret })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.configured, true)
    assert.ok(!ok.text.includes(G.clientSecret) && !ok.text.includes(G.clientId))
    assert.equal(core.ark.get('hours', 'GOOGLE_CLIENT_SECRET'), G.clientSecret)
    assert.ok(core.ark.names('hours').includes('GOOGLE_CLIENT_ID'))
  })
  it('works out the redirect uri from forwarded headers, or from the setting', async () => {
    const a = await call('ash', 'GET', '/api/hours/google', undefined, { host: '127.0.0.1:8787', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hubpc.tail1234.ts.net' })
    assert.equal(a.json.redirectUri, 'https://hubpc.tail1234.ts.net/api/hours/google/callback')
    core.settings.set('hours.publicUrl', 'https://miracle.example.com/', ACTORS.ash)
    assert.equal((await call('ash', 'GET', '/api/hours/google', undefined, { 'x-forwarded-host': 'evil.example' })).json.redirectUri, 'https://miracle.example.com/api/hours/google/callback')
    core.settings.reset('hours.publicUrl', ACTORS.ash)
  })
  it('connect sends people to Google with offline access, consent and a state', async () => {
    const c = await call('ash', 'GET', '/api/hours/google/connect', undefined, { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hub.example.net' })
    assert.equal(c.status, 302)
    const u = new URL(c.location)
    assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
    const q = u.searchParams
    assert.equal(q.get('client_id'), G.clientId)
    assert.equal(q.get('redirect_uri'), 'https://hub.example.net/api/hours/google/callback')
    assert.equal(q.get('response_type'), 'code')
    assert.equal(q.get('scope'), 'openid email https://www.googleapis.com/auth/calendar')
    assert.equal(q.get('access_type'), 'offline')
    assert.equal(q.get('prompt'), 'consent')
    assert.equal(q.get('include_granted_scopes'), 'true')
    assert.equal(q.get('code_challenge_method'), 'S256')
    assert.ok((q.get('state') ?? '').length >= 32)
    assert.ok(!c.location.includes(G.clientSecret))
  })
  it('refuses to start before the hub has a client, and for viewers', async () => {
    assert.match((await call('view', 'GET', '/api/hours/google/connect')).location, /google=failed&why=/)
  })
  it('state is single use, expires, and belongs to one person', async () => {
    // someone else completing it
    const c = await call('ash', 'GET', '/api/hours/google/connect')
    const state = new URL(c.location).searchParams.get('state')!
    const other = await call('wren', 'GET', `/api/hours/google/callback?code=${G.code('x@example.com')}&state=${state}`)
    assert.match(other.location, /^\/hours\?google=failed&why=/)
    assert.match(decodeURIComponent(other.location), /started by someone else/)
    // and it is burned for the rightful owner too
    const again = await call('ash', 'GET', `/api/hours/google/callback?code=${G.code(CAL)}&state=${state}`)
    assert.match(again.location, /google=failed/)
    assert.equal((await call('ash', 'GET', '/api/hours/google')).json.accounts.length, 0)
    // unknown state, no state
    assert.match((await call('ash', 'GET', `/api/hours/google/callback?code=${G.code(CAL)}&state=nope`)).location, /google=failed/)
    assert.match((await call('ash', 'GET', `/api/hours/google/callback?code=zzz`)).location, /google=failed/)
    // expiry
    const c2 = await call('ash', 'GET', '/api/hours/google/connect')
    const s2 = new URL(c2.location).searchParams.get('state')!
    db.prepare('UPDATE hours_g_state SET expires = ?').run(Date.now() - 1)
    assert.match(decodeURIComponent((await call('ash', 'GET', `/api/hours/google/callback?code=${G.code(CAL)}&state=${s2}`)).location), /took too long/)
    assert.equal((db.prepare('SELECT COUNT(*) n FROM hours_g_state WHERE hash = ?').get(createHash('sha256').update(s2).digest('hex')) as any).n, 0)
  })
  it('a cancelled or calendar-less consent fails with a sentence, not a body', async () => {
    const c = await call('ash', 'GET', '/api/hours/google/connect')
    const s = new URL(c.location).searchParams.get('state')!
    assert.match(decodeURIComponent((await call('ash', 'GET', `/api/hours/google/callback?error=access_denied&state=${s}`)).location), /cancelled/)
    const r = await signIn('ash', CAL, { scope: 'openid email' })
    assert.match(decodeURIComponent(r.cb.location), /permission to use your calendars/)
    assert.equal((await call('ash', 'GET', '/api/hours/google')).json.accounts.length, 0)
    const r2 = await signIn('ash', CAL, { refresh: false })
    assert.match(decodeURIComponent(r2.cb.location), /stay signed in/)
  })
  it('connects an account, keeps tokens only in the Ark, and says so in the Scroll for that person', async () => {
    const r = await signIn('ash', CAL)
    assert.equal(r.cb.location, '/hours?google=connected')
    await wait()
    const st = (await call('ash', 'GET', '/api/hours/google')).json
    assert.equal(st.accounts.length, 1)
    assert.equal(st.accounts[0].email, CAL)
    assert.equal(st.accounts[0].state, 'ok')
    const id = st.accounts[0].id
    assert.match(id, /^[a-z0-9]+$/)
    const tok = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${id}`)!)
    assert.match(tok.refresh, /^rt/)
    // the database never sees a token
    const dump = JSON.stringify([db.prepare('SELECT * FROM hours_g_accounts').all(), db.prepare('SELECT * FROM hours_g_calendars').all(), db.prepare('SELECT * FROM hours_g_state').all(), db.prepare('SELECT * FROM scroll').all()])
    for (const secret of [tok.refresh, tok.access, G.clientSecret]) assert.ok(!dump.includes(secret))
    const line = scrollLines('hours.google.connected').at(-1)!
    assert.deepEqual(line.data?.audience, ['ash'])
    assert.match(line.summary, /connected ash@example.com/)
  })
})

describe('sync and reading', () => {
  it('lists selected calendars with roles, colours and Google sharing', async () => {
    assert.equal(await google.refresh('ash', 0), false) // the sign-in already read everything
    const cals = google.calendars('ash')
    assert.deepEqual(cals.map((c) => c.name), [CAL, 'Wren work', 'The Family'].sort((a, b) => a.localeCompare(b)).sort((a, b) => (a === CAL ? -1 : b === CAL ? 1 : 0)))
    const fam = cals.find((c) => c.name === 'The Family')!
    assert.equal(fam.source, 'google'); assert.equal(fam.canEdit, true); assert.equal(fam.color, '#16a765'); assert.equal(fam.googleRole, 'writer'); assert.equal(fam.account, CAL); assert.equal(fam.visible, true)
    const ro = cals.find((c) => c.name === 'Wren work')!
    assert.equal(ro.canEdit, false)
    assert.equal(cals.find((c) => c.googleRole === 'owner')!.color, '#4285f4')
    assert.ok(!cals.some((c) => c.name === 'Not shown'))
    assert.match(fam.id, /^g\.[a-z0-9]+\.[A-Za-z0-9_-]+$/)
  })
  it('maps events exactly', () => {
    const es = list('ash')
    const shift = es.find((e) => e.title === 'B shift')!
    assert.equal(shift.allDay, true); assert.match(shift.start, /^\d{4}-\d\d-\d\d$/); assert.equal(map.addDays(shift.start, 1), shift.end); assert.equal(shift.color, '#fbd75b')
    const dinner = es.find((e) => e.title === "Dinner at Rosa's")!
    assert.equal(dinner.allDay, false); assert.equal(dinner.tz, 'America/Los_Angeles'); assert.equal(dinner.location, "Rosa's")
    assert.equal(dinner.notes, 'Table for two\nbring wine & cheese')
    assert.equal(dinner.meet, 'https://meet.google.com/abc-defg-hij'); assert.equal(dinner.link, 'https://www.google.com/calendar/event?eid=dinner')
    assert.deepEqual(dinner.remind, [10, 60])
    assert.deepEqual(dinner.attendees, [{ email: 'wren@example.com', name: 'Wren', response: 'accepted' }, { email: CAL, response: 'needsAction', self: true }])
    assert.equal(dinner.mine, true); assert.equal(dinner.canEdit, true); assert.equal(dinner.source, 'google')
    assert.match(dinner.id, /^g\.[a-z0-9]+\.[A-Za-z0-9_-]+\.dinner$/)
    const trash = es.filter((e) => e.title === 'Trash night')
    assert.equal(trash.length, 2)
    assert.equal(trash[0].series, dinner.id.replace(/\.dinner$/, '.weekly'))
    assert.deepEqual(trash[0].remind, [30]) // the calendar's own default
    const wrenEv = es.find((e) => e.title === 'Wren: clinic')!
    assert.equal(wrenEv.canEdit, false)
    assert.deepEqual(es.map((e) => e.start), [...es.map((e) => e.start)].sort())
  })
  it('windows entries to the asked range', () => {
    const d = list('ash').find((e) => e.title === "Dinner at Rosa's")!
    assert.equal(google.entries('ash', new Date(Date.parse(d.end) + 1000).toISOString(), TO).some((e) => e.id === d.id), false)
    assert.equal(google.entries('ash', FROM, d.start).some((e) => e.id === d.id), false)
    assert.equal(google.entries('ash', d.start, d.end).some((e) => e.id === d.id), true)
    const shift = list('ash').find((e) => e.title === 'B shift')!
    assert.equal(google.entries('ash', `${shift.start}T00:00:00Z`, `${shift.end}T00:00:00Z`).some((e) => e.id === shift.id), true)
    assert.equal(google.entries('ash', `${shift.end}T00:00:00Z`, `${map.addDays(shift.end, 3)}T00:00:00Z`).some((e) => e.id === shift.id), false)
  })
  it('followed pages (page size 2) and asked for a window with singleEvents', () => {
    const first = G.log.find((l) => l.path.endsWith('/events') && l.method === 'GET' && !l.query.syncToken)!
    assert.equal(first.query.singleEvents, 'true')
    const span = Date.parse(first.query.timeMax) - Date.parse(first.query.timeMin)
    assert.ok(span > 23 * 30 * 86400000 && span < 25 * 31 * 86400000, 'about 24 months')
    assert.ok(G.log.some((l) => l.query.pageToken))
    assert.ok(G.log.every((l) => !l.auth || l.auth.startsWith('at')))
  })
  it('syncs incrementally: changes in, cancelled out, `changed` reported; 410 starts over', async () => {
    G.log.length = 0
    assert.equal(await google.refresh('ash', 0), false)
    assert.ok(G.log.some((l) => l.query.syncToken), 'used a sync token')
    assert.ok(G.log.filter((l) => l.path.endsWith('/events')).every((l) => l.query.syncToken && !l.query.timeMin))
    G.put(CAL, FAM, { id: 'soccer', summary: 'Soccer (moved)', start: { dateTime: new Date(Date.now() + 4 * 86400000).toISOString() }, end: { dateTime: new Date(Date.now() + 4 * 86400000 + 3600000).toISOString() } })
    G.cancel(CAL, CAL, 'weekly_20270112T180000Z')
    assert.equal(await google.refresh('ash', 0), true)
    const es = list('ash')
    assert.ok(es.some((e) => e.title === 'Soccer (moved)'))
    assert.equal(es.filter((e) => e.title === 'Trash night').length, 1)
    // a 410 clears that calendar and starts over, others untouched
    G.put(CAL, FAM, { id: 'late', summary: 'Added while token died', start: { dateTime: new Date(Date.now() + 9 * 86400000).toISOString() }, end: { dateTime: new Date(Date.now() + 9 * 86400000 + 3600000).toISOString() } })
    G.gone410.add(`${CAL}|${FAM}`)
    G.log.length = 0
    assert.equal(await google.refresh('ash', 0), true)
    assert.ok(list('ash').some((e) => e.title === 'Added while token died'))
    assert.ok(G.log.some((l) => decodeURIComponent(l.path).includes(FAM) && l.query.timeMin), 'full read again')
  })
  it('does not re-read inside maxAge', async () => {
    G.log.length = 0
    await google.refresh('ash', 0)
    const n = G.log.length
    await google.refresh('ash', 60_000)
    assert.equal(G.log.length, n)
  })
  it('records a calendar it cannot read as an error, and carries on', async () => {
    G.addCal(CAL, { id: 'busy@group.calendar.google.com', summary: 'Busy only', accessRole: 'freeBusyReader' })
    assert.equal(await google.refresh('ash', 0), true)
    const c = google.calendars('ash').find((x) => x.name === 'Busy only')!
    assert.match(c.error!, /cannot read/)
    assert.ok(list('ash').length > 3)
  })
  it('keeps the people a calendar is shared with, for calendars the account owns', async () => {
    G.acl.set(`${CAL}|${CAL}`, [{ scope: { type: 'user', value: CAL }, role: 'owner' }, { scope: { type: 'user', value: 'wren@example.com' }, role: 'writer' }, { scope: { type: 'default' }, role: 'freeBusyReader' }])
    tuning.aclMaxAgeMs = 0
    await google.refresh('ash', 0)
    tuning.aclMaxAgeMs = 15 * 60_000
    const mine = google.calendars('ash').find((c) => c.googleRole === 'owner' && c.name === CAL)!
    assert.deepEqual(mine.googleShared, [{ email: 'wren@example.com', role: 'writer' }])
    assert.equal(google.calendars('ash').find((c) => c.name === 'The Family')!.googleShared, undefined)
  })
})

describe('tokens', () => {
  it('refreshes the access token only when under a minute is left', async () => {
    const id = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    G.log.length = 0
    const refreshes = () => G.log.filter((l) => l.method === 'REFRESH').length
    await google.refresh('ash', 0)
    assert.equal(refreshes(), 0)
    const t = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${id}`)!)
    core.ark.set('hours', `GOOGLE_TOKEN_${id}`, JSON.stringify({ ...t, exp: Date.now() + 30_000 }))
    await google.refresh('ash', 0)
    assert.equal(refreshes(), 1)
    const t2 = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${id}`)!)
    assert.notEqual(t2.access, t.access); assert.equal(t2.refresh, t.refresh)
  })
  it('a 401 on a call refreshes once and goes on', async () => {
    G.ttl401 = 1
    G.put(CAL, CAL, { id: 'x401', summary: 'After a 401', start: { dateTime: new Date(Date.now() + 8 * 86400000).toISOString() }, end: { dateTime: new Date(Date.now() + 8 * 86400000 + 3600000).toISOString() } })
    assert.equal(await google.refresh('ash', 0), true)
    assert.ok(list('ash').some((e) => e.title === 'After a 401'))
  })
  it('invalid_grant marks the account expired with a readable sentence, and the cache stays', async () => {
    const r = await signIn('wren', 'wren@example.com'); assert.equal(r.cb.location, '/hours?google=connected'); await wait()
    const rid = (await call('wren', 'GET', '/api/hours/google')).json.accounts[0].id
    const t = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${rid}`)!)
    core.ark.set('hours', `GOOGLE_TOKEN_${rid}`, JSON.stringify({ ...t, exp: 0 }))
    G.badRefresh.add('wren@example.com')
    G.addCal('wren@example.com', { id: 'wren@example.com', summary: 'Wren', primary: true })
    G.put('wren@example.com', 'wren@example.com', { id: 'rv', summary: 'Wren private', start: { dateTime: new Date(Date.now() + 86400000).toISOString() }, end: { dateTime: new Date(Date.now() + 2 * 86400000).toISOString() } })
    await google.refresh('wren', 0)
    const st = (await call('wren', 'GET', '/api/hours/google')).json.accounts[0]
    assert.equal(st.state, 'expired')
    assert.equal(st.error, 'Google refused the sign-in for wren@example.com. Connect it again.')
    assert.ok(!JSON.stringify(st).includes('invalid_grant'))
    G.log.length = 0
    await google.refresh('wren', 0)
    assert.equal(G.log.length, 0, 'no network for an expired account')
    assert.equal(google.calendars('wren').every((c) => c.error === st.error && !c.canEdit), true)
    // reconnecting the same address revives the same account
    G.badRefresh.clear()
    const again = await signIn('wren', 'wren@example.com'); assert.equal(again.cb.location, '/hours?google=connected'); await wait()
    const st2 = (await call('wren', 'GET', '/api/hours/google')).json.accounts
    assert.equal(st2.length, 1); assert.equal(st2[0].id, rid); assert.equal(st2[0].state, 'ok')
  })
})

describe('privacy', () => {
  it('a person sees only their own Google accounts, calendars and entries', async () => {
    const mine = await call('wren', 'GET', '/api/hours/google')
    assert.deepEqual(mine.json.accounts.map((a: any) => a.email), ['wren@example.com'])
    assert.ok(!mine.text.includes(CAL))
    assert.ok(google.calendars('wren').every((c) => c.account === 'wren@example.com'))
    assert.ok(!list('wren').some((e) => e.title === 'B shift'))
    assert.ok(list('wren').some((e) => e.title === 'Wren private'))
    assert.equal(google.calendars('nobody').length, 0)
    assert.equal(google.calendars('ASH').length > 0, true, 'usernames compare case-insensitively')
    assert.equal(list('wren').length > 0, true)
  })
  it('another person\'s account, calendar and entry are 404, never 403', async () => {
    const aid = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    assert.equal((await call('wren', 'DELETE', `/api/hours/google/accounts/${aid}`)).status, 404)
    assert.equal((await call('wren', 'POST', '/api/hours/google/calendars', { account: aid, name: 'Sneaky' })).status, 404)
    const calId = google.calendars('ash')[0].id
    const entry = list('ash')[0]
    const R = ACTORS.wren
    await assert.rejects(google.create!(R, calId, { title: 'x', start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' }), (e: any) => e.status === 404)
    await assert.rejects(google.update!(R, entry.id, { title: 'x' }, 'one'), (e: any) => e.status === 404)
    await assert.rejects(google.remove!(R, entry.id, 'one'), (e: any) => e.status === 404)
    assert.equal(list('ash').some((e) => e.id === entry.id), true)
    // nothing about Ash's account reached the Scroll lines Wren can hear
    const heard = core.scroll.query({ limit: 500 }).filter((e: any) => (e.data?.audience as string[] | undefined)?.some((a) => a.toLowerCase() === 'wren'))
    assert.ok(heard.every((e: any) => !JSON.stringify(e).includes(CAL)))
  })
  it('viewers and non-people cannot write or connect', async () => {
    assert.equal((await call('view', 'POST', '/api/hours/google/calendars', { account: 'x', name: 'y' })).status, 403)
    await assert.rejects(google.create!({ kind: 'agent', id: 'tok' } as any, 'g.a.b', { title: 'x' }), (e: any) => e.status === 403)
  })
})

describe('writes', () => {
  const cal = () => google.calendars('ash').find((c) => c.name === 'The Family')!
  const A = ACTORS.ash
  it('creates an entry at Google first, then the cache', async () => {
    G.log.length = 0
    const e = await google.create!(A, cal().id, { title: 'Pool party', start: '2027-06-05T17:00:00Z', end: '2027-06-05T19:00:00Z', tz: 'America/Los_Angeles', location: 'Pool', notes: 'Bring towels', color: '#51b749', remind: [15] })
    const post = G.log.find((l) => l.method === 'POST' && l.path.endsWith('/events'))!
    assert.equal(decodeURIComponent(post.path), `/calendars/${FAM}/events`)
    assert.deepEqual(post.body, { summary: 'Pool party', location: 'Pool', description: 'Bring towels', colorId: '10', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }, start: { dateTime: '2027-06-05T17:00:00Z', timeZone: 'America/Los_Angeles' }, end: { dateTime: '2027-06-05T19:00:00Z', timeZone: 'America/Los_Angeles' } })
    assert.equal(e.title, 'Pool party'); assert.equal(e.calendar, cal().id); assert.equal(e.canEdit, true); assert.equal(e.color, '#51b749'); assert.deepEqual(e.remind, [15])
    assert.ok(list('ash').some((x) => x.id === e.id))
  })
  it('creates all-day entries with an exclusive end', async () => {
    const e = await google.create!(A, cal().id, { title: 'Camping', start: '2027-07-01', end: '2027-07-04', allDay: true })
    assert.equal(e.allDay, true); assert.equal(e.start, '2027-07-01'); assert.equal(e.end, '2027-07-04')
    const one = await google.create!(A, cal().id, { title: 'Birthday', start: '2027-08-01', allDay: true } as any)
    assert.equal(one.end, '2027-08-02')
  })
  it('maps HoursRepeat to an RRULE and returns the first occurrence', async () => {
    G.log.length = 0
    const e = await google.create!(A, cal().id, { title: 'Swim', start: '2027-02-01T02:00:00Z', end: '2027-02-01T03:00:00Z', tz: 'America/Los_Angeles', repeat: { freq: 'weekly', byDay: ['MO'], count: 4 } })
    const post = G.log.find((l) => l.method === 'POST' && l.path.endsWith('/events'))!
    assert.deepEqual(post.body.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4'])
    assert.equal(e.title, 'Swim')
  })
  it('validates input with sentences', async () => {
    await assert.rejects(google.create!(A, cal().id, { title: '', start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' }), /needs a title/)
    await assert.rejects(google.create!(A, cal().id, { title: 'x', start: 'tomorrow', end: 'later' }), (e: any) => e.status === 400)
    const ro = google.calendars('ash').find((c) => c.name === 'Wren work')!
    await assert.rejects(google.create!(A, ro.id, { title: 'x', start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' }), (e: any) => e.status === 403 && /only be read/.test(e.message))
  })
  it('patches one entry, sending only what changed, and clears with null', async () => {
    const e = list('ash').find((x) => x.title === 'Pool party')!
    G.log.length = 0
    const u = await google.update!(A, e.id, { title: 'Pool party!', location: null, color: null }, 'one')
    const patch = G.log.find((l) => l.method === 'PATCH')!
    assert.deepEqual(patch.body, { summary: 'Pool party!', location: null, colorId: null })
    assert.equal(u.title, 'Pool party!'); assert.equal(u.location, undefined); assert.equal(u.color, undefined)
    assert.equal(list('ash').find((x) => x.id === e.id)!.title, 'Pool party!')
    const moved = await google.update!(A, e.id, { start: '2027-06-06T17:00:00Z', end: '2027-06-06T18:00:00Z' }, 'one')
    assert.equal(moved.start, '2027-06-06T17:00:00.000Z')
    const allDay = await google.update!(A, e.id, { allDay: true, start: '2027-06-06', end: '2027-06-07' }, 'one')
    assert.equal(allDay.allDay, true)
    assert.deepEqual(G.log.filter((l) => l.method === 'PATCH').at(-1)!.body.start, { date: '2027-06-06', dateTime: null, timeZone: null })
  })
  it('refuses to move between calendars, and entries it may not change', async () => {
    const e = list('ash').find((x) => x.title === 'Pool party!')!
    await assert.rejects(google.update!(A, e.id, { calendar: google.calendars('ash')[0].id }, 'one'), (x: any) => x.status === 400 && /moved between calendars/.test(x.message))
    const ro = list('ash').find((x) => x.title === 'Wren: clinic')!
    await assert.rejects(google.update!(A, ro.id, { title: 'x' }, 'one'), (x: any) => x.status === 403)
    await assert.rejects(google.remove!(A, ro.id, 'one'), (x: any) => x.status === 403)
  })
  it('scope: one changes an occurrence, all changes the series', async () => {
    const ev = (id: string, h: number) => ({ id, recurringEventId: 'swimmaster', summary: 'Practice', start: { dateTime: `2027-03-0${h}T18:00:00Z`, timeZone: 'America/Los_Angeles' }, end: { dateTime: `2027-03-0${h}T19:00:00Z`, timeZone: 'America/Los_Angeles' } })
    G.put(CAL, FAM, { id: 'swimmaster', summary: 'Practice', recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'], start: { dateTime: '2027-03-01T18:00:00Z', timeZone: 'America/Los_Angeles' }, end: { dateTime: '2027-03-01T19:00:00Z', timeZone: 'America/Los_Angeles' } })
    G.put(CAL, FAM, ev('swimmaster_20270301T180000Z', 1))
    G.put(CAL, FAM, { ...ev('swimmaster_20270308T180000Z', 8), start: { dateTime: '2027-03-08T18:00:00Z', timeZone: 'America/Los_Angeles' }, end: { dateTime: '2027-03-08T19:00:00Z', timeZone: 'America/Los_Angeles' } })
    await google.refresh('ash', 0)
    const occ = list('ash').filter((x) => x.title === 'Practice')
    assert.equal(occ.length, 2)
    G.log.length = 0
    await google.update!(A, occ[1].id, { title: 'Practice (pool closed)' }, 'one')
    assert.ok(G.log.some((l) => l.method === 'PATCH' && l.path.endsWith('/swimmaster_20270308T180000Z')))
    assert.equal(list('ash').filter((x) => x.title === 'Practice').length, 1)
    G.log.length = 0
    await google.update!(A, occ[0].id, { title: 'Swim practice', start: '2027-03-01T19:00:00Z', end: '2027-03-01T20:00:00Z' }, 'all')
    const p = G.log.find((l) => l.method === 'PATCH')!
    assert.ok(p.path.endsWith('/swimmaster'), 'the series master is patched')
    assert.equal(p.body.start.dateTime, '2027-03-01T19:00:00.000Z', 'shifted by the same amount as the occurrence')
    assert.equal(p.body.end.dateTime, '2027-03-01T20:00:00.000Z')
  })
  it('removes one occurrence or a whole series, and a missing one is fine', async () => {
    const pool = list('ash').find((x) => x.title === 'Pool party!')!
    await google.remove!(A, pool.id, 'one')
    assert.ok(!list('ash').some((x) => x.id === pool.id))
    await assert.rejects(google.remove!(A, pool.id, 'one'), (e: any) => e.status === 404)
    const swim = list('ash').find((x) => x.title === 'Swim')!
    G.log.length = 0
    await google.remove!(A, swim.id, 'all')
    const del = G.log.find((l) => l.method === 'DELETE')!
    assert.ok(!del.path.includes('_'), 'deleted the master, not the instance')
    assert.ok(!list('ash').some((x) => x.title === 'Swim'))
    // Google already forgot it: still ok
    const camp = list('ash').find((x) => x.title === 'Camping')!
    G.cancel(CAL, FAM, camp.id.split('.')[3])
    await google.remove!(A, camp.id, 'one')
    assert.ok(!list('ash').some((x) => x.title === 'Camping'))
  })
  it('an expired account cannot write, and the error is a sentence', async () => {
    const R = ACTORS.wren
    db.prepare("UPDATE hours_g_accounts SET state = 'expired', error = ? WHERE email = 'wren@example.com'").run('Google refused the sign-in for wren@example.com. Connect it again.')
    const c = google.calendars('wren')[0]
    await assert.rejects(google.create!(R, c.id, { title: 'x', start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' }), (e: any) => e.status === 409 && /Connect it again/.test(e.message))
    db.prepare("UPDATE hours_g_accounts SET state = 'ok', error = NULL WHERE email = 'wren@example.com'").run()
  })
})

describe('new Google calendars', () => {
  it('makes a calendar, shares it, and returns it', async () => {
    const aid = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    G.log.length = 0
    const r = await call('ash', 'POST', '/api/hours/google/calendars', { account: aid, name: 'Home & Family', color: '#8e24aa', shareWith: [{ email: 'wren@example.com', role: 'writer' }, { email: 'kid@example.com', role: 'reader' }] })
    assert.equal(r.status, 201, r.text)
    assert.equal(r.json.name, 'Home & Family')
    assert.equal(r.json.source, 'google'); assert.equal(r.json.canEdit, true); assert.equal(r.json.googleRole, 'owner')
    assert.equal(r.json.color, '#8e24aa'); assert.equal(r.json.account, CAL)
    assert.deepEqual(r.json.googleShared, [{ email: 'wren@example.com', role: 'writer' }, { email: 'kid@example.com', role: 'reader' }])
    assert.equal(r.json.error, undefined)
    const calIns = G.log.find((l) => l.method === 'POST' && l.path === '/calendars')!
    assert.equal(calIns.body.summary, 'Home & Family'); assert.equal(calIns.body.timeZone, 'America/Los_Angeles')
    const acls = G.log.filter((l) => l.method === 'POST' && l.path.endsWith('/acl'))
    assert.deepEqual(acls.map((a) => a.body), [{ role: 'writer', scope: { type: 'user', value: 'wren@example.com' } }, { role: 'reader', scope: { type: 'user', value: 'kid@example.com' } }])
    assert.ok(google.calendars('ash').some((c) => c.id === r.json.id))
    assert.deepEqual(scrollLines('hours.calendar.created').at(-1)!.data?.audience, ['ash'])
  })
  it('validates, and reports a share Google refused without losing the calendar', async () => {
    const aid = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    assert.equal((await call('ash', 'POST', '/api/hours/google/calendars', { account: aid, name: '' })).status, 400)
    assert.equal((await call('ash', 'POST', '/api/hours/google/calendars', { account: aid, name: 'X', shareWith: [{ email: 'not an email', role: 'reader' }] })).status, 400)
    assert.equal((await call('ash', 'POST', '/api/hours/google/calendars', { account: aid, name: 'X', shareWith: [{ email: 'a@b.co', role: 'owner' }] })).status, 400)
    const r = await call('ash', 'POST', '/api/hours/google/calendars', { account: aid, name: 'Partial', shareWith: [{ email: 'bad@example.com', role: 'reader' }] })
    assert.equal(r.status, 201)
    assert.match(r.json.error, /would not share it with bad@example.com/)
  })
})

describe('disconnect and secrets', () => {
  it('nothing secret appears in any response, Scroll line or error', async () => {
    const secrets = [G.clientSecret, ...[...G.refresh.keys()], ...[...G.access.keys()]]
    const texts = [(await call('ash', 'GET', '/api/hours/google')).text, (await call('wren', 'GET', '/api/hours/google')).text, JSON.stringify(core.scroll.query({ limit: 1000 })), JSON.stringify(google.calendars('ash')), JSON.stringify(list('ash'))]
    const refused = await call('ash', 'PUT', '/api/hours/google/client', { clientId: 'a b', clientSecret: 'c' })
    texts.push(refused.text)
    for (const t of texts) for (const sec of secrets) assert.ok(!t.includes(sec))
    const aid = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    const errs: string[] = []
    G.badRefresh.add(CAL)
    const t = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${aid}`)!)
    core.ark.set('hours', `GOOGLE_TOKEN_${aid}`, JSON.stringify({ ...t, exp: 0 }))
    await google.refresh('ash', 0)
    errs.push(JSON.stringify(google.calendars('ash')), (await call('ash', 'GET', '/api/hours/google')).text)
    for (const e of errs) { assert.ok(!e.includes('invalid_grant')); assert.ok(!e.includes(G.clientSecret)) }
    G.badRefresh.clear()
  })
  it('disconnect forgets tokens, calendars and entries of that account only', async () => {
    const aid = (await call('ash', 'GET', '/api/hours/google')).json.accounts[0].id
    const before = JSON.parse(core.ark.get('hours', `GOOGLE_TOKEN_${aid}`)!)
    const r = await call('ash', 'DELETE', `/api/hours/google/accounts/${aid}`)
    assert.deepEqual(r.json, { ok: true })
    assert.equal(core.ark.get('hours', `GOOGLE_TOKEN_${aid}`), undefined)
    assert.ok(G.revoked.includes(before.refresh))
    assert.equal(google.calendars('ash').length, 0)
    assert.equal(list('ash').length, 0)
    assert.equal((db.prepare('SELECT COUNT(*) n FROM hours_g_events WHERE account = ?').get(aid) as any).n, 0)
    assert.equal((await call('ash', 'GET', '/api/hours/google')).json.accounts.length, 0)
    assert.ok(list('wren').length > 0, "Wren's cache is untouched")
    assert.deepEqual(scrollLines('hours.google.disconnected').at(-1)!.data?.audience, ['ash'])
    assert.equal((await call('ash', 'DELETE', `/api/hours/google/accounts/${aid}`)).status, 404)
  })
  it('googleState helper agrees with the route', async () => {
    let seen: any
    const probe = new Hono(); probe.get('/x', (c) => { seen = googleState(c, 'wren'); return c.text('') })
    await probe.request('/x', { headers: { host: 'h.test' } })
    assert.equal(seen.accounts.length, 1); assert.equal(seen.configured, true); assert.equal(seen.redirectUri, 'http://h.test/api/hours/google/callback')
  })
})
