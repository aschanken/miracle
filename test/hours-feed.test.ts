import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

const tmp = mkdtempSync(join(tmpdir(), 'miracle-hours-feed-'))
process.env.MIRACLE_DATA = tmp

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { feed, setFeedGetter, isPrivateAddress, checkFeedUrl, withRedirects } = await import('../server/hours/feed.ts')
type FeedResponse = import('../server/hours/feed.ts').FeedResponse
const { parseIcs, expandIcs } = await import('../server/hours/ics.ts')

const ics = (...lines: string[]) => lines.join('\r\n') + '\r\n'
const GOOGLE = ics(
  'BEGIN:VCALENDAR', 'PRODID:-//Google Inc//Google Calendar 70.9054//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN',
  'X-WR-CALNAME:Wren Work', 'X-WR-TIMEZONE:America/New_York',
  // all-day, three days (exclusive end)
  'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270108', 'UID:conf1@google.com', 'SUMMARY:Conference', 'STATUS:CONFIRMED', 'END:VEVENT',
  // weekly series, Tuesdays 14:00 UTC, one exdate, one moved, one cancelled
  'BEGIN:VEVENT', 'DTSTART:20270105T140000Z', 'DTEND:20270105T150000Z', 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6', 'EXDATE:20270112T140000Z',
  'UID:standup@google.com', 'SUMMARY:Standup', 'DESCRIPTION:Daily\\, but weekly\\nBring notes', 'LOCATION:Room 4\\; 2nd floor', 'END:VEVENT',
  'BEGIN:VEVENT', 'RECURRENCE-ID:20270119T140000Z', 'DTSTART:20270119T160000Z', 'DTEND:20270119T170000Z', 'UID:standup@google.com', 'SUMMARY:Standup (moved)', 'END:VEVENT',
  'BEGIN:VEVENT', 'RECURRENCE-ID:20270126T140000Z', 'DTSTART:20270126T140000Z', 'DTEND:20270126T150000Z', 'UID:standup@google.com', 'SUMMARY:Standup', 'STATUS:CANCELLED', 'END:VEVENT',
  // a folded long line
  'BEGIN:VEVENT', 'DTSTART:20270110T120000Z', 'DTEND:20270110T130000Z', 'UID:fold@google.com', 'SUMMARY:A very long title that was fol', ' ded by the exporter', 'END:VEVENT',
  'END:VCALENDAR',
)
const OUTLOOK = ics(
  'BEGIN:VCALENDAR', 'PRODID:-//Microsoft Corporation//Outlook 16.0 MIMEDIR//EN', 'VERSION:2.0', 'METHOD:PUBLISH', 'X-WR-CALNAME:Calendar',
  'BEGIN:VTIMEZONE', 'TZID:Eastern Standard Time', 'BEGIN:STANDARD', 'DTSTART:16011104T020000', 'RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD', 'END:VTIMEZONE',
  'BEGIN:VEVENT', 'UID:040000008200E00074C5B7101A82E008', 'DTSTART;TZID=Eastern Standard Time:20270304T190000', 'DTEND;TZID=Eastern Standard Time:20270304T203000',
  'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TH', 'SUMMARY:Choir', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:monthly1', 'DTSTART;TZID=Pacific Standard Time:20270129T090000', 'DURATION:PT1H', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR', 'SUMMARY:Last Friday', 'END:VEVENT',
  'END:VCALENDAR',
)
const iso = (s: string) => Date.parse(s)

describe('ics reader', () => {
  it('reads a Google export: names, escapes, folding, all-day exclusive end', () => {
    const cal = parseIcs(GOOGLE)
    assert.equal(cal.name, 'Wren Work')
    const occ = expandIcs(cal, iso('2027-01-01T00:00:00Z'), iso('2027-02-01T00:00:00Z'))
    const conf = occ.find((o) => o.ev.summary === 'Conference')!
    assert.equal(conf.allDay, true)
    assert.equal(conf.start, '2027-01-05')
    assert.equal(conf.end, '2027-01-08')
    assert.ok(occ.some((o) => o.ev.summary === 'A very long title that was folded by the exporter'))
    const s = occ.find((o) => o.ev.summary === 'Standup')!
    assert.equal(s.ev.description, 'Daily, but weekly\nBring notes')
    assert.equal(s.ev.location, 'Room 4; 2nd floor')
  })

  it('weekly series: exdate dropped, override moved, cancelled override dropped', () => {
    const occ = expandIcs(parseIcs(GOOGLE), iso('2027-01-01T00:00:00Z'), iso('2027-03-01T00:00:00Z')).filter((o) => /Standup/.test(o.ev.summary))
    assert.deepEqual(occ.map((o) => o.start), [
      '2027-01-05T14:00:00.000Z', // Jan 12 excluded
      '2027-01-19T16:00:00.000Z', // moved
      '2027-02-02T14:00:00.000Z', // Jan 26 cancelled
      '2027-02-09T14:00:00.000Z', // COUNT=6 counts the excluded and cancelled ones
    ])
    assert.equal(occ[1].key, '20270119')
  })

  it('DST: 19:00 New York is 00:00Z before the change and 23:00Z after', () => {
    const occ = expandIcs(parseIcs(OUTLOOK), iso('2027-03-01T00:00:00Z'), iso('2027-04-01T00:00:00Z')).filter((o) => o.ev.summary === 'Choir')
    const starts = occ.map((o) => o.start)
    assert.deepEqual(starts, ['2027-03-05T00:00:00.000Z', '2027-03-12T00:00:00.000Z', '2027-03-18T23:00:00.000Z', '2027-03-25T23:00:00.000Z'])
    assert.equal(occ[0].tz, 'America/New_York')
    assert.equal(occ[0].end, '2027-03-05T01:30:00.000Z')
  })

  it('monthly last Friday with DURATION in a Windows zone', () => {
    const occ = expandIcs(parseIcs(OUTLOOK), iso('2027-01-01T00:00:00Z'), iso('2027-04-15T00:00:00Z')).filter((o) => o.ev.summary === 'Last Friday')
    assert.deepEqual(occ.map((o) => o.key), ['20270129', '20270226', '20270326', '20270430'].slice(0, occ.length))
    assert.equal(occ[0].start, '2027-01-29T17:00:00.000Z')
    assert.equal(occ[0].end, '2027-01-29T18:00:00.000Z')
    assert.equal(occ[2].start, '2027-03-26T16:00:00.000Z') // PDT
  })

  it('UNTIL, INTERVAL, multi-day all-day series, nth weekday', () => {
    const cal = parseIcs(ics('BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VEVENT', 'UID:a', 'DTSTART;VALUE=DATE:20270101', 'DTEND;VALUE=DATE:20270103', 'RRULE:FREQ=DAILY;INTERVAL=10;UNTIL=20270125', 'SUMMARY:A', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:b', 'DTSTART:20270112T180000Z', 'DTEND:20270112T190000Z', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'SUMMARY:B', 'END:VEVENT',
      'END:VCALENDAR'))
    const occ = expandIcs(cal, iso('2027-01-01T00:00:00Z'), iso('2027-04-01T00:00:00Z'))
    assert.deepEqual(occ.filter((o) => o.ev.uid === 'a').map((o) => [o.start, o.end]), [['2027-01-01', '2027-01-03'], ['2027-01-11', '2027-01-13'], ['2027-01-21', '2027-01-23']])
    assert.deepEqual(occ.filter((o) => o.ev.uid === 'b').map((o) => o.key), ['20270112', '20270209', '20270309'])
  })

  it('an all-day event on the range boundary: exclusive end means the next day is untouched', () => {
    const occ = expandIcs(parseIcs(GOOGLE), iso('2027-01-08T00:00:00Z'), iso('2027-01-09T00:00:00Z'))
    assert.ok(!occ.some((o) => o.ev.summary === 'Conference'))
  })
})

describe('address guard', () => {
  it('refuses private, loopback, link-local and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.16.5.5', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', 'garbage']) assert.equal(isPrivateAddress(ip), true, ip)
    for (const ip of ['8.8.8.8', '142.250.80.46', '2607:f8b0:4004:c07::71']) assert.equal(isPrivateAddress(ip), false, ip)
  })
  it('accepts https and webcal only, and rejects literals and odd forms', () => {
    assert.equal(checkFeedUrl('webcal://calendar.google.com/a.ics').protocol, 'https:')
    for (const u of ['http://example.com/a.ics', 'ftp://x.com/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://2130706433/a', 'https://0x7f.1/a', 'https://user:pw@example.com/a', 'https://example.com:8443/a', 'nonsense', '']) {
      assert.throws(() => checkFeedUrl(u), ToolError, u)
    }
  })
  it('checks every redirect hop, including a hop to a private address', async () => {
    const seen: string[] = []
    const get = withRedirects(async (u): Promise<FeedResponse> => {
      seen.push(u.hostname)
      if (u.hostname === 'a.example.com') return { status: 302, headers: { location: 'https://169.254.169.254/latest' }, body: '' }
      return { status: 200, headers: {}, body: 'x' }
    })
    await assert.rejects(get('https://a.example.com/x', {}), /public https/)
    assert.deepEqual(seen, ['a.example.com'])
    const get2 = withRedirects(async (u): Promise<FeedResponse> => (u.protocol === 'https:' && u.hostname === 'a.example.com' ? { status: 301, headers: { location: 'http://b.example.com/' }, body: '' } : { status: 200, headers: {}, body: '' }))
    await assert.rejects(get2('https://a.example.com/', {}), /https/)
    const loop = withRedirects(async (): Promise<FeedResponse> => ({ status: 302, headers: { location: 'https://a.example.com/' }, body: '' }))
    await assert.rejects(loop('https://a.example.com/', {}), /circles/)
  })
})

describe('feed routes and provider', () => {
  const app = new Hono()
  const core = makeCore(app)
  const SECRET = 'https://calendar.google.com/calendar/ical/secretXYZ123/private-abc/basic.ics'
  let hits = 0
  let body = GOOGLE
  let mode: 'ok' | 'fail' | '304' = 'ok'
  let lastHeaders: Record<string, string> = {}

  app.onError((err, c) => c.json({ error: err.message }, ((err as any).status ?? 500) as any))
  app.use('/api/*', async (c, next) => {
    const u = c.req.header('x-user')
    if (u) c.set('actor', u === 'agent' ? { kind: 'agent', id: 'a1' } : { kind: 'you', id: u, name: u, role: 'member' })
    await next()
  })
  const call = async (user: string, method: string, path: string, json?: unknown) => {
    const r = await app.request(path, { method, headers: { 'x-user': user, ...(json ? { 'content-type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined })
    const text = await r.text()
    return { status: r.status, text, json: text ? JSON.parse(text) : null }
  }

  before(() => {
    feed.register(core)
    setFeedGetter(async (url, headers): Promise<FeedResponse> => {
      hits++
      lastHeaders = headers
      assert.equal(url, SECRET)
      if (mode === 'fail') return { status: 500, headers: {}, body: '' }
      if (mode === '304') return { status: 304, headers: {}, body: '' }
      return { status: 200, headers: { etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2027 00:00:00 GMT' }, body }
    })
  })
  after(() => { setFeedGetter(null); rmSync(tmp, { recursive: true, force: true }) })

  let calId = ''
  it('subscribes, names it from X-WR-CALNAME, never returns or logs the address', async () => {
    const r = await call('ash', 'POST', '/api/hours/feeds', { url: SECRET.replace('https://', 'webcal://') })
    assert.equal(r.status, 201)
    assert.equal(r.json.name, 'Wren Work')
    assert.equal(r.json.source, 'feed')
    assert.equal(r.json.canEdit, false)
    assert.match(r.json.id, /^f\.[0-9a-f]+$/)
    assert.ok(!r.text.includes('secretXYZ123'))
    calId = r.json.id
    const dump = JSON.stringify(core.db.prepare('SELECT * FROM hours_feeds').all()) + JSON.stringify(core.scroll.query({ limit: 50 }))
    assert.ok(!dump.includes('secretXYZ123'), 'address not in the database or the Scroll')
    assert.deepEqual(core.ark.names('hours').filter((n) => n.startsWith('FEED_')).length, 1)
    assert.equal(core.ark.get('hours', 'FEED_' + calId.slice(2)), SECRET)
    const ev = core.scroll.query({ limit: 10 }).find((e) => e.type === 'hours.feed.added')!
    assert.deepEqual((ev.data as any).audience, ['ash'])
  })

  it('duplicates, bad input and non-calendars are 400 with a sentence', async () => {
    assert.equal((await call('ash', 'POST', '/api/hours/feeds', { url: SECRET })).status, 400)
    assert.equal((await call('ash', 'POST', '/api/hours/feeds', { url: 'http://x.com/a.ics' })).status, 400)
    assert.equal((await call('ash', 'POST', '/api/hours/feeds', {})).status, 400)
    assert.equal((await call('agent', 'POST', '/api/hours/feeds', { url: SECRET })).status, 403)
    body = '<html>not a calendar</html>'
    const r = await call('wren', 'POST', '/api/hours/feeds', { url: SECRET })
    assert.equal(r.status, 400)
    assert.match(r.json.error, /iCalendar/)
    assert.ok(!r.text.includes('secretXYZ123'))
    body = GOOGLE
    assert.equal(core.db.prepare('SELECT count(*) n FROM hours_feeds').get()!.n, 1)
  })

  it('lists entries mapped to HoursEntry, only for the owner', () => {
    const list = feed.entries('ash', '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z')
    const conf = list.find((e) => e.title === 'Conference')!
    assert.equal(conf.allDay, true); assert.equal(conf.end, '2027-01-08'); assert.equal(conf.calendar, calId)
    assert.match(conf.id, /^f\.[0-9a-f]+\.[0-9a-f]{16}$/)
    const s = list.filter((e) => e.title.startsWith('Standup'))
    assert.ok(s.every((e) => e.id.includes('~') && e.series && e.repeat?.freq === 'weekly'))
    assert.equal(new Set(list.map((e) => e.id)).size, list.length)
    assert.deepEqual(feed.entries('wren', '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z'), [])
    assert.deepEqual(feed.calendars('wren'), [])
    assert.equal(feed.calendars('ASH').length, 1)
    assert.ok(feed.owns(calId) && feed.owns(conf.id) && !feed.owns('g.1'))
  })

  it('refresh: respects the 15 minute window, forces on 0, conditional headers, 304', async () => {
    hits = 0
    assert.equal(await feed.refresh('ash', 60000), false)
    assert.equal(hits, 0)
    mode = '304'
    assert.equal(await feed.refresh('ash', 0), false)
    assert.equal(hits, 1)
    assert.equal(lastHeaders['if-none-match'], '"v1"')
    assert.ok(lastHeaders['if-modified-since'])
    mode = 'ok'
    body = GOOGLE.replace('SUMMARY:Conference', 'SUMMARY:Conference 2')
    assert.equal(await feed.refresh('ash', 0), true)
    assert.ok(feed.entries('ash', '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z').some((e) => e.title === 'Conference 2'))
  })

  it('a failed read keeps the last good copy and sets error', async () => {
    mode = 'fail'
    assert.equal(await feed.refresh('ash', 0), true)
    const c = feed.calendars('ash')[0]
    assert.match(c.error!, /error/)
    assert.ok(!JSON.stringify(c).includes('secretXYZ123'))
    assert.ok(feed.entries('ash', '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z').length > 0)
    mode = 'ok'
    body = '<html>oops</html>'
    await feed.refresh('ash', 0)
    assert.match(feed.calendars('ash')[0].error!, /did not return a calendar/)
    body = GOOGLE
    await feed.refresh('ash', 0)
    assert.equal(feed.calendars('ash')[0].error, undefined)
  })

  it('a person only removes their own feed: 404 otherwise', async () => {
    assert.equal((await call('wren', 'DELETE', `/api/hours/feeds/${calId}`)).status, 404)
    assert.equal((await call('ash', 'DELETE', '/api/hours/feeds/f.nope')).status, 404)
    assert.equal(feed.calendars('ash').length, 1)
    const r = await call('ash', 'DELETE', `/api/hours/feeds/${calId}`)
    assert.deepEqual(r.json, { ok: true })
    assert.equal(feed.calendars('ash').length, 0)
    assert.equal(core.ark.get('hours', 'FEED_' + calId.slice(2)), undefined)
    assert.ok(core.scroll.query({ limit: 20 }).some((e) => e.type === 'hours.feed.removed'))
  })
})
