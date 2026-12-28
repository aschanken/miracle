// Subscribed calendars: a secret iCalendar address a person pastes in. Read-only.
// The address lives in the Ark and never leaves it: not in a response, a Scroll line, an error or a log.
// The fetch is a server reading a URL a person typed, so it is guarded (see `guardedGet`).
import { createHash, randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { Actor, HoursCalendar, HoursEntry } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { expandIcs, looksLikeIcs, parseIcs, repeatOf, type IcsCalendar } from './ics.ts'
import type { HoursProvider } from './provider.ts'

const ARK = 'hours'
const MAX_BYTES = 5 * 1024 * 1024
const TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 4
const MAX_FEEDS = 20
const STALE_MS = 15 * 60_000
const COLORS = ['#4f8cff', '#e0702c', '#2fa37a', '#a45bd6', '#d6477a', '#c9a227', '#3aa6c7']

// ── guarded fetch ───────────────────────────────────────────────────────────
export interface FeedResponse { status: number; headers: Record<string, string>; body: string }
/** One GET of one https URL: no redirects followed. The default is `guardedOnce`; tests swap `setFeedGetter`. */
export type FeedHop = (url: URL, headers: Record<string, string>) => Promise<FeedResponse>
/** A full GET with redirects: what the module calls. */
export type FeedGetter = (url: string, headers: Record<string, string>) => Promise<FeedResponse>

function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (tail) {
    const p = tail[1].split('.').map(Number)
    if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return null
    s = s.slice(0, -tail[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16)
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null
  const groups = [...head, ...Array(fill).fill('0'), ...rest]
  if (groups.length !== 8) return null
  const out: number[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const n = parseInt(g, 16)
    out.push(n >> 8, n & 255)
  }
  return out
}

/** True for any address a feed must never be read from: private, loopback, link-local, shared (CGNAT/tailnet), multicast, reserved, unparsable. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip)
  if (kind === 4) {
    const [a, b, c] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2) ||
      (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
  }
  if (kind === 6) {
    const x = v6Bytes(ip)
    if (!x) return true
    const embedded = (o: number) => isPrivateAddress(`${x[o]}.${x[o + 1]}.${x[o + 2]}.${x[o + 3]}`)
    if (x.slice(0, 15).every((n) => n === 0)) return true // :: and ::1
    if (x.slice(0, 10).every((n) => n === 0) && x[10] === 255 && x[11] === 255) return embedded(12) // ::ffff:a.b.c.d
    if (x.slice(0, 12).every((n) => n === 0)) return true // deprecated ::a.b.c.d
    if (x[0] === 0 && x[1] === 0x64 && x[2] === 0xff && x[3] === 0x9b && x.slice(4, 12).every((n) => n === 0)) return embedded(12) // NAT64
    if (x[0] === 0x20 && x[1] === 0x02) return embedded(2) // 6to4
    if (x[0] === 0x20 && x[1] === 0x01 && x[2] === 0 && x[3] === 0) return true // Teredo
    return (x[0] & 0xfe) === 0xfc || (x[0] === 0xfe && (x[1] & 0xc0) === 0x80) || x[0] === 0xff || (x[0] === 0x20 && x[1] === 0x01 && x[2] === 0x0d && x[3] === 0xb8)
  }
  return true
}

const refuse = () => new ToolError('That address is not one Miracle may read: it must be a public https:// link.', 400)

/** The address as a URL Miracle may fetch, or a ToolError with a sentence. */
export function checkFeedUrl(raw: string): URL {
  let s = String(raw ?? '').trim()
  if (/^webcal:\/\//i.test(s)) s = 'https://' + s.slice(9)
  let u: URL
  try { u = new URL(s) } catch { throw new ToolError('That does not look like a web address. Paste the iCalendar link, starting with https:// or webcal://.', 400) }
  if (u.protocol !== 'https:') throw new ToolError('Only https:// and webcal:// calendar links can be subscribed to.', 400)
  if (u.username || u.password) throw refuse()
  if (u.port && u.port !== '443') throw refuse()
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw refuse()
  if (isIP(host) && isPrivateAddress(host)) throw refuse()
  return u
}

/** One https GET. The host is resolved here and every address is checked, and the connection is made to the address that was checked. */
export const guardedOnce: FeedHop = (url, headers) => new Promise<FeedResponse>((resolve, reject) => {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const lookup = (name: string, _opts: unknown, cb: (...a: any[]) => void) => {
    dnsLookup(name, { all: true }, (err, addrs) => {
      if (err) return cb(err)
      if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return cb(new Error('private'))
      cb(null, addrs[0].address, addrs[0].family)
    })
  }
  let done = false
  const fail = (e: Error) => { if (!done) { done = true; req.destroy(); reject(e) } }
  const req = httpsRequest({ protocol: 'https:', host, port: 443, path: url.pathname + url.search, method: 'GET', headers: { 'user-agent': 'Miracle/1 (calendar subscription)', accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: lookup as any, servername: isIP(host) ? undefined : host, timeout: TIMEOUT_MS }, (res) => {
    const enc = String(res.headers['content-encoding'] ?? '').toLowerCase()
    const stream: NodeJS.ReadableStream = enc === 'gzip' ? res.pipe(createGunzip()) : enc === 'deflate' ? res.pipe(createInflate()) : enc === 'br' ? res.pipe(createBrotliDecompress()) : res
    const hdrs: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') hdrs[k.toLowerCase()] = v
    const status = res.statusCode ?? 0
    if (status >= 300 && status < 400) { res.resume(); done = true; return resolve({ status, headers: hdrs, body: '' }) }
    const chunks: Buffer[] = []
    let size = 0
    stream.on('data', (b: Buffer) => { size += b.length; if (size > MAX_BYTES) return fail(new Error('toolarge')); chunks.push(b) })
    stream.on('end', () => { if (!done) { done = true; resolve({ status, headers: hdrs, body: Buffer.concat(chunks).toString('utf8') }) } })
    stream.on('error', fail)
    res.on('error', fail)
  })
  req.on('timeout', () => fail(new Error('timeout')))
  req.on('error', fail)
  setTimeout(() => fail(new Error('timeout')), TIMEOUT_MS * 2).unref()
  req.end()
})

/** Follow redirects by hand, checking every hop's address before it is read. */
export function withRedirects(hop: FeedHop): FeedGetter {
  return async (raw, headers) => {
    let u = checkFeedUrl(raw)
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const r = await hop(u, headers)
      if (r.status < 300 || r.status >= 400 || r.status === 304) return r
      const loc = r.headers.location
      if (!loc) return r
      try { u = checkFeedUrl(new URL(loc, u).toString()) } catch (e) {
        throw e instanceof ToolError ? e : refuse()
      }
    }
    throw new ToolError('That link sent Miracle around in circles.', 400)
  }
}

let getter: FeedGetter = withRedirects(guardedOnce)
/** Tests swap the network out here; pass null to restore the guarded fetch. */
export const setFeedGetter = (g: FeedGetter | null) => { getter = g ?? withRedirects(guardedOnce) }

/** A failed read as a sentence that never contains the address. */
function sentence(e: unknown): string {
  if (e instanceof ToolError) return e.message
  const m = e instanceof Error ? e.message : ''
  if (m === 'private') return 'That address points somewhere Miracle may not read.'
  if (m === 'toolarge') return 'That calendar file is larger than 5 MB.'
  if (m === 'timeout') return 'The calendar link took too long to answer.'
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return 'Miracle could not find that address.'
  return 'Miracle could not reach that calendar link.'
}

// ── storage ─────────────────────────────────────────────────────────────────
interface Row {
  id: string; username: string; name: string; color: string; etag: string | null; modified: string | null
  body: string; hash: string; synced_at: string | null; checked_at: string | null; error: string | null
}
let core: Core
const arkName = (id: string) => `FEED_${id}`
const calId = (id: string) => `f.${id}`
const parsed = new Map<string, { hash: string; cal: IcsCalendar }>()
const inflight = new Map<string, Promise<boolean>>()

const rowsOf = (username: string): Row[] =>
  core.db.prepare('SELECT * FROM hours_feeds WHERE lower(username) = lower(?) ORDER BY created_at, id').all(username) as unknown as Row[]
function calOf(r: Row): IcsCalendar {
  const hit = parsed.get(r.id)
  if (hit && hit.hash === r.hash) return hit.cal
  const cal = parseIcs(r.body)
  parsed.set(r.id, { hash: r.hash, cal })
  return cal
}
const personOf = (a: Actor): string => {
  if (a.kind !== 'you') throw new ToolError('Only a signed-in person can subscribe to a calendar link.', 403)
  return a.id
}
const feedIdOf = (param: string): string => (param.startsWith('f.') ? param.slice(2) : param)

/** Read the address now. `force` ignores the freshness window. Resolves true when the file or its error changed. */
async function readFeed(r: Row, force: boolean): Promise<boolean> {
  if (!force && r.checked_at && Date.now() - Date.parse(r.checked_at) < STALE_MS) return false
  const pending = inflight.get(r.id)
  if (pending) return pending
  const job = (async () => {
    const url = core.ark.get(ARK, arkName(r.id))
    const stamp = new Date().toISOString()
    const fail = (msg: string) => {
      core.db.prepare('UPDATE hours_feeds SET checked_at = ?, error = ? WHERE id = ?').run(stamp, msg, r.id)
      return r.error !== msg
    }
    if (!url) return fail('The saved link is missing. Remove this calendar and subscribe again.')
    const headers: Record<string, string> = {}
    if (r.etag) headers['if-none-match'] = r.etag
    if (r.modified) headers['if-modified-since'] = r.modified
    try {
      const res = await getter(url, headers)
      if (res.status === 304) {
        core.db.prepare('UPDATE hours_feeds SET checked_at = ?, synced_at = ?, error = NULL WHERE id = ?').run(stamp, stamp, r.id)
        return r.error !== null
      }
      if (res.status < 200 || res.status >= 300) return fail(res.status === 404 || res.status === 410 ? 'The calendar link no longer exists.' : res.status === 401 || res.status === 403 ? 'The calendar link refused Miracle. It may have been reset.' : 'The calendar link answered with an error.')
      if (!looksLikeIcs(res.body)) return fail('That link did not return a calendar this time.')
      const hash = createHash('sha256').update(res.body).digest('hex')
      core.db.prepare('UPDATE hours_feeds SET body = ?, hash = ?, etag = ?, modified = ?, checked_at = ?, synced_at = ?, error = NULL WHERE id = ?')
        .run(res.body, hash, res.headers.etag ?? null, res.headers['last-modified'] ?? null, stamp, stamp, r.id)
      return hash !== r.hash || r.error !== null
    } catch (e) { return fail(sentence(e)) }
  })().finally(() => inflight.delete(r.id))
  inflight.set(r.id, job)
  return job
}

// ── mapping ─────────────────────────────────────────────────────────────────
const short = (uid: string) => createHash('sha1').update(uid).digest('hex').slice(0, 16)
const RESPONSE: Record<string, 'accepted' | 'declined' | 'tentative' | 'needsAction'> = { ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative', 'NEEDS-ACTION': 'needsAction' }

function entriesOf(r: Row, from: string, to: string): HoursEntry[] {
  const f = Date.parse(from), t = Date.parse(to)
  if (!Number.isFinite(f) || !Number.isFinite(t) || t <= f || !r.body) return []
  const cal = calOf(r)
  const out: HoursEntry[] = []
  for (const o of expandIcs(cal, f, t)) {
    const series = `f.${r.id}.${short(o.ev.uid)}`
    const e: HoursEntry = {
      id: o.recurring ? `${series}~${o.key}` : series, calendar: calId(r.id), source: 'feed',
      title: o.ev.summary || '(No title)', start: o.start, end: o.end, allDay: o.allDay, mine: false, canEdit: false,
    }
    if (o.tz) e.tz = o.tz
    if (o.ev.location) e.location = o.ev.location
    if (o.ev.description) e.notes = o.ev.description
    if (o.ev.color) e.color = o.ev.color
    if (o.ev.url && /^https?:\/\//i.test(o.ev.url)) e.link = o.ev.url
    if (o.ev.conference && /^https?:\/\//i.test(o.ev.conference)) e.meet = o.ev.conference
    if (o.recurring) {
      e.series = series
      const rep = repeatOf(o.ev.rrule ?? cal.events.find((m) => m.uid === o.ev.uid && m.rrule)?.rrule)
      if (rep) e.repeat = rep
    }
    if (o.ev.attendees.length) e.attendees = o.ev.attendees.map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}), ...(a.partstat && RESPONSE[a.partstat] ? { response: RESPONSE[a.partstat] } : {}) }))
    out.push(e)
  }
  return out
}

function calendarOf(r: Row): HoursCalendar {
  const cal = r.body ? calOf(r) : undefined
  const c: HoursCalendar = { id: calId(r.id), source: 'feed', name: r.name, color: r.color, visible: true, canEdit: false, mine: true, owner: r.username }
  if (cal?.description) c.description = cal.description
  if (r.synced_at) c.syncedAt = r.synced_at
  if (r.error) c.error = r.error
  return c
}

// ── the provider ────────────────────────────────────────────────────────────
export const feed: HoursProvider = {
  id: 'feed',

  register(c: Core) {
    core = c
    c.migrate('hours_f.001', `CREATE TABLE hours_feeds (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL,
      etag TEXT, modified TEXT, body TEXT NOT NULL DEFAULT '', hash TEXT NOT NULL DEFAULT '',
      synced_at TEXT, checked_at TEXT, error TEXT, created_at TEXT NOT NULL);
      CREATE INDEX hours_feeds_user ON hours_feeds(username)`)

    c.app.post('/api/hours/feeds', async (ctx) => {
      const actor = ctx.get('actor')
      const username = personOf(actor)
      const body = await ctx.req.json().catch(() => ({})) as { url?: unknown; name?: unknown; color?: unknown }
      if (typeof body.url !== 'string' || !body.url.trim()) throw new ToolError('Paste the calendar link to subscribe to.', 400)
      const url = checkFeedUrl(body.url).toString()
      const mine = rowsOf(username)
      if (mine.length >= MAX_FEEDS) throw new ToolError(`You can subscribe to at most ${MAX_FEEDS} calendar links.`, 400)
      if (mine.some((r) => c.ark.get(ARK, arkName(r.id)) === url)) throw new ToolError('You already subscribe to that link.', 400)
      let res: FeedResponse
      try { res = await getter(url, {}) } catch (e) { throw new ToolError(sentence(e), 400) }
      if (res.status < 200 || res.status >= 300) throw new ToolError(res.status === 404 || res.status === 410 ? 'That link does not lead to a calendar.' : res.status === 401 || res.status === 403 ? 'That link refused Miracle. Check that it is the secret iCal address.' : 'That link answered with an error.', 400)
      if (!looksLikeIcs(res.body)) throw new ToolError('That link did not return an iCalendar file.', 400)
      const ics = parseIcs(res.body)
      let color = typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color.trim()) ? body.color.trim().toLowerCase() : ''
      color ||= ics.color ?? COLORS[mine.length % COLORS.length]
      const name = (typeof body.name === 'string' ? body.name.trim() : '') || ics.name || 'Subscribed calendar'
      const id = randomBytes(6).toString('hex')
      const stamp = c.now()
      c.ark.set(ARK, arkName(id), url)
      c.db.prepare('INSERT INTO hours_feeds (id, username, name, color, etag, modified, body, hash, synced_at, checked_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, username, name.slice(0, 120), color, res.headers.etag ?? null, res.headers['last-modified'] ?? null, res.body, createHash('sha256').update(res.body).digest('hex'), stamp, stamp, stamp)
      c.scroll.append({ type: 'hours.feed.added', actor, summary: `${actor.name ?? actor.id} subscribed to the calendar link ${name.slice(0, 120)}`, data: { audience: [username], calendar: calId(id) } })
      const row = c.db.prepare('SELECT * FROM hours_feeds WHERE id = ?').get(id) as unknown as Row
      return ctx.json(calendarOf(row), 201)
    })

    c.app.delete('/api/hours/feeds/:id', (ctx) => {
      const actor = ctx.get('actor')
      const username = personOf(actor)
      const id = feedIdOf(ctx.req.param('id'))
      const row = c.db.prepare('SELECT * FROM hours_feeds WHERE id = ? AND lower(username) = lower(?)').get(id, username) as unknown as Row | undefined
      if (!row) throw new ToolError('No such calendar link.', 404)
      c.db.prepare('DELETE FROM hours_feeds WHERE id = ?').run(id)
      c.ark.delete(ARK, arkName(id))
      parsed.delete(id)
      c.scroll.append({ type: 'hours.feed.removed', actor, summary: `${actor.name ?? actor.id} removed the calendar link ${row.name}`, data: { audience: [username], calendar: calId(id) } })
      return ctx.json({ ok: true })
    })
  },

  owns: (id) => id.startsWith('f.'),
  calendars: (username) => rowsOf(username).map(calendarOf),
  entries(username, from, to) {
    return rowsOf(username).flatMap((r) => entriesOf(r, from, to)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id))
  },

  async refresh(username, maxAgeMs) {
    const force = maxAgeMs === 0
    let changed = false
    const results = await Promise.all(rowsOf(username).map((r) => readFeed(r, force).catch(() => false)))
    for (const x of results) changed ||= x
    return changed
  },
}
