// Pure helpers for the Google provider: ids, colours, time zones, recurrence, and the two-way mapping between
// a Google Calendar event and an HoursEntry. No I/O here, so it is cheap to test and nothing secret passes through.
import type { HoursCalendar, HoursEntry, HoursEntryInput, HoursRepeat } from '../../shared/types.ts'

// ── ids ─────────────────────────────────────────────────────────────────────
export const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url')
export const unb64u = (s: string) => Buffer.from(s, 'base64url').toString('utf8')

export const calendarIdOf = (account: string, cal: string) => `g.${account}.${b64u(cal)}`
export const entryIdOf = (account: string, cal: string, eventId: string) => `${calendarIdOf(account, cal)}.${eventId}`

/** 'g.<account>.<b64 calendar>' → parts, or undefined when it is not one */
export function parseCalendarId(id: string): { account: string; cal: string } | undefined {
  const p = id.split('.')
  if (p.length !== 3 || p[0] !== 'g' || !p[1] || !p[2] || !/^[A-Za-z0-9_-]+$/.test(p[2])) return undefined
  const cal = unb64u(p[2])
  return cal && b64u(cal) === p[2] ? { account: p[1], cal } : undefined
}
export function parseEntryId(id: string): { account: string; cal: string; event: string } | undefined {
  const p = id.split('.')
  if (p.length !== 4 || !p[3]) return undefined
  const c = parseCalendarId(p.slice(0, 3).join('.'))
  return c ? { ...c, event: p[3] } : undefined
}

// ── colours ─────────────────────────────────────────────────────────────────
/** Google's classic event colours (what the colors endpoint returns for `event`); used when the endpoint has not been read. */
export const EVENT_PALETTE: Record<string, string> = {
  '1': '#a4bdfc', '2': '#7ae7bf', '3': '#dbadff', '4': '#ff887c', '5': '#fbd75b', '6': '#ffb878',
  '7': '#46d6db', '8': '#e1e1e1', '9': '#5484ed', '10': '#51b749', '11': '#dc2127',
}
export function normColor(c: unknown, fallback = '#4285f4'): string {
  if (typeof c !== 'string') return fallback
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim())
  if (m) return `#${m[1].toLowerCase()}`
  const s = /^#?([0-9a-f]{3})$/i.exec(c.trim())
  return s ? `#${[...s[1].toLowerCase()].map((x) => x + x).join('')}` : fallback
}
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
export function nearestColorId(hex: string, palette: Record<string, string> = EVENT_PALETTE): string {
  const t = rgb(normColor(hex))
  let best = '1', bd = Infinity
  for (const [id, h] of Object.entries(palette)) {
    const c = rgb(normColor(h))
    const d = (c[0] - t[0]) ** 2 + (c[1] - t[1]) ** 2 + (c[2] - t[2]) ** 2
    if (d < bd) { bd = d; best = id }
  }
  return best
}
export const readableOn = (hex: string) => { const [r, g, b] = rgb(normColor(hex)); return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#000000' : '#ffffff' }

// ── text ────────────────────────────────────────────────────────────────────
/** Google descriptions may hold a little HTML; the page shows plain text. */
export function cleanNotes(s: unknown): string | undefined {
  if (typeof s !== 'string' || !s.trim()) return undefined
  if (!/<[a-z!/][^>]*>/i.test(s)) return s
  const text = s
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gis, (_m, href, label) => (label.replace(/<[^>]+>/g, '').trim() === href ? href : `${label.replace(/<[^>]+>/g, '')} (${href})`))
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  return text.replace(/\n{3,}/g, '\n\n').trim() || undefined
}

// ── time zones (Intl only) ──────────────────────────────────────────────────
const dtfCache = new Map<string, Intl.DateTimeFormat>()
function dtf(tz: string) {
  let f = dtfCache.get(tz)
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); dtfCache.set(tz, f) }
  return f
}
export const validTz = (tz: unknown): tz is string => { if (typeof tz !== 'string' || !tz) return false; try { dtf(tz); return true } catch { return false } }
function tzOffsetMs(ms: number, tz: string): number {
  const p: Record<string, number> = {}
  for (const x of dtf(tz).formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}
/** the instant at which the wall clock in `tz` reads this date and time */
export function localToUtcMs(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  if (!validTz(tz)) return guess
  const first = guess - tzOffsetMs(guess, tz)
  return guess - tzOffsetMs(first, tz)
}
/** 'YYYY-MM-DD' of an instant on the wall clock of `tz` */
export function localDate(ms: number, tz: string): string {
  if (!validTz(tz)) return new Date(ms).toISOString().slice(0, 10)
  const p: Record<string, string> = {}
  for (const x of dtf(tz).formatToParts(new Date(ms))) p[x.type] = x.value
  return `${p.year}-${p.month}-${p.day}`
}
const ymd = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] as const : undefined }
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
export const isDateOnly = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

// ── recurrence ──────────────────────────────────────────────────────────────
const DAYS = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])
export function repeatToRRule(r: HoursRepeat, allDay: boolean, tz: string): string {
  const freq = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[r.freq]
  if (!freq) throw new Error('bad freq')
  const parts = [`FREQ=${freq}`]
  const n = Math.floor(Number(r.interval ?? 1))
  if (n > 1) parts.push(`INTERVAL=${Math.min(n, 999)}`)
  if (r.freq === 'weekly' && r.byDay?.length) parts.push(`BYDAY=${[...new Set(r.byDay.filter((d) => DAYS.has(d)))].join(',')}`)
  if (r.until) {
    const t = ymd(r.until)
    if (!t) throw new Error('bad until')
    parts.push(allDay ? `UNTIL=${r.until.replaceAll('-', '')}` : `UNTIL=${new Date(localToUtcMs(t[0], t[1], t[2], 23, 59, 59, tz)).toISOString().replace(/[-:]|\.\d{3}/g, '')}`)
  } else if (r.count) parts.push(`COUNT=${Math.max(1, Math.min(Math.floor(r.count), 999))}`)
  return `RRULE:${parts.join(';')}`
}
export function rruleToRepeat(recurrence: string[] | undefined, tz: string): HoursRepeat | undefined {
  const line = recurrence?.find((l) => /^RRULE:/i.test(l))
  if (!line) return undefined
  const kv: Record<string, string> = {}
  for (const p of line.slice(6).split(';')) { const i = p.indexOf('='); if (i > 0) kv[p.slice(0, i).toUpperCase()] = p.slice(i + 1) }
  const freq = ({ DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' } as Record<string, HoursRepeat['freq']>)[kv.FREQ]
  if (!freq) return undefined
  const out: HoursRepeat = { freq }
  if (Number(kv.INTERVAL) > 1) out.interval = Number(kv.INTERVAL)
  if (freq === 'weekly' && kv.BYDAY && kv.BYDAY.split(',').every((d) => DAYS.has(d))) out.byDay = kv.BYDAY.split(',') as HoursRepeat['byDay']
  if (kv.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?/.exec(kv.UNTIL)
    if (m) out.until = m[4] && kv.UNTIL.endsWith('Z') ? localDate(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), tz) : `${m[1]}-${m[2]}-${m[3]}`
  } else if (Number(kv.COUNT) > 0) out.count = Number(kv.COUNT)
  return out
}

// ── events ──────────────────────────────────────────────────────────────────
/** the parts of a Google event the cache keeps (and nothing else: no tokens, no conference secrets) */
export function slimEvent(ev: any): any {
  const keep: any = {}
  for (const k of ['id', 'etag', 'status', 'summary', 'description', 'location', 'start', 'end', 'recurringEventId', 'recurrence', 'htmlLink', 'hangoutLink', 'colorId', 'eventType', 'locked', 'created', 'updated', 'transparency', 'visibility']) if (ev?.[k] != null) keep[k] = ev[k]
  if (ev?.organizer) keep.organizer = { self: ev.organizer.self, email: ev.organizer.email }
  if (ev?.creator) keep.creator = { self: ev.creator.self, email: ev.creator.email }
  if (ev?.reminders) keep.reminders = ev.reminders
  if (Array.isArray(ev?.attendees)) keep.attendees = ev.attendees.slice(0, 50).map((a: any) => ({ displayName: a.displayName, email: a.email, responseStatus: a.responseStatus, self: a.self }))
  const video = ev?.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === 'video' && typeof e.uri === 'string')
  if (video) keep.meetUri = video.uri
  return keep
}

/** [startMs, endMs) of a Google event (all-day dates read as UTC midnights; the page widens its window to cover that) */
export function eventSpan(ev: any, calTz: string): { start: string; end: string; allDay: boolean; startMs: number; endMs: number; tz?: string } | undefined {
  const s = ev?.start, e = ev?.end
  if (isDateOnly(s?.date)) {
    const end = isDateOnly(e?.date) && e.date > s.date ? e.date : addDays(s.date, 1)
    return { start: s.date, end, allDay: true, startMs: Date.parse(`${s.date}T00:00:00Z`), endMs: Date.parse(`${end}T00:00:00Z`), tz: s.timeZone ?? calTz }
  }
  const a = Date.parse(s?.dateTime)
  if (!Number.isFinite(a)) return undefined
  let b = Date.parse(e?.dateTime)
  if (!Number.isFinite(b) || b < a) b = a
  return { start: new Date(a).toISOString(), end: new Date(b).toISOString(), allDay: false, startMs: a, endMs: Math.max(b, a + 1), tz: s.timeZone ?? calTz }
}

export interface MapCtx { account: string; email: string; cal: string; role: string; tz: string; defaults: number[]; palette?: Record<string, string>; username?: string }
export function mapEvent(ev: any, x: MapCtx): HoursEntry | undefined {
  const span = eventSpan(ev, x.tz)
  if (!span) return undefined
  const canEdit = (x.role === 'owner' || x.role === 'writer') && !ev.locked && ev.eventType !== 'birthday' && ev.eventType !== 'fromGmail'
  const e: HoursEntry = {
    id: entryIdOf(x.account, x.cal, ev.id),
    calendar: calendarIdOf(x.account, x.cal),
    source: 'google',
    title: typeof ev.summary === 'string' && ev.summary.trim() ? ev.summary : x.role === 'freeBusyReader' ? 'Busy' : '(No title)',
    start: span.start, end: span.end, allDay: span.allDay,
    mine: Boolean(ev.organizer?.self ?? ev.creator?.self),
    canEdit,
  }
  if (span.tz) e.tz = span.tz
  if (ev.location) e.location = ev.location
  const notes = cleanNotes(ev.description)
  if (notes) e.notes = notes
  if (ev.colorId) { const c = (x.palette ?? EVENT_PALETTE)[ev.colorId] ?? EVENT_PALETTE[ev.colorId]; if (c) e.color = normColor(c) }
  if (ev.recurringEventId) e.series = entryIdOf(x.account, x.cal, ev.recurringEventId)
  const rep = rruleToRepeat(ev.recurrence, span.tz ?? 'UTC')
  if (rep) e.repeat = rep
  const rem = ev.reminders?.useDefault ? x.defaults : Array.isArray(ev.reminders?.overrides) ? ev.reminders.overrides.map((o: any) => Number(o.minutes)) : []
  const remind = [...new Set(rem.filter((n: number) => Number.isFinite(n) && n >= 0))].sort((a, b) => (a as number) - (b as number)) as number[]
  if (remind.length) e.remind = remind
  if (typeof ev.htmlLink === 'string' && /^https:\/\//.test(ev.htmlLink)) e.link = ev.htmlLink
  const meet = ev.hangoutLink ?? ev.meetUri
  if (typeof meet === 'string' && /^https:\/\//.test(meet)) e.meet = meet
  if (Array.isArray(ev.attendees) && ev.attendees.length) {
    e.attendees = ev.attendees.filter((a: any) => a.email).map((a: any) => {
      const o: NonNullable<HoursEntry['attendees']>[number] = { email: a.email }
      if (a.displayName) o.name = a.displayName
      if (['accepted', 'declined', 'tentative', 'needsAction'].includes(a.responseStatus)) o.response = a.responseStatus
      if (a.self) o.self = true
      return o
    })
  }
  if (ev.created) e.createdAt = ev.created
  if (ev.updated) e.updatedAt = ev.updated
  return e
}

export class InputError extends Error {}

/** The JSON body for events.insert (`patch` false) or events.patch (`patch` true: only what was sent; nulls clear). */
export function buildEventBody(input: HoursEntryInput, o: { patch: boolean; calTz: string; palette?: Record<string, string>; allowRepeat: boolean }): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const clear = o.patch ? null : undefined
  const set = (k: string, v: unknown) => { if (v !== undefined) body[k] = v }
  if (input.title !== undefined) set('summary', String(input.title).slice(0, 1024))
  if (input.location !== undefined) set('location', input.location === null ? clear : String(input.location))
  if (input.notes !== undefined) set('description', input.notes === null ? clear : String(input.notes))
  if (input.color !== undefined) set('colorId', input.color === null ? clear : nearestColorId(input.color, o.palette))
  if (input.remind !== undefined) {
    const mins = [...new Set((input.remind ?? []).map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n <= 40320))].slice(0, 5)
    body.reminders = { useDefault: false, overrides: mins.map((minutes) => ({ method: 'popup', minutes })) }
  }
  const tz = validTz(input.tz) ? input.tz : o.calTz
  if (input.start !== undefined || input.end !== undefined || input.allDay !== undefined) {
    const allDay = input.allDay ?? isDateOnly(input.start ?? input.end)
    if (allDay) {
      const s = input.start?.slice(0, 10)
      if (s !== undefined) { if (!isDateOnly(s)) throw new InputError('The start of an all-day entry is a date.') ; body.start = { date: s, ...(o.patch ? { dateTime: null, timeZone: null } : {}) } }
      let e = input.end?.slice(0, 10)
      if (e !== undefined && !isDateOnly(e)) throw new InputError('The end of an all-day entry is a date.')
      if (e === undefined && s !== undefined && !o.patch) e = addDays(s, 1)
      if (s !== undefined && e !== undefined && e <= s) e = addDays(s, 1)
      if (e !== undefined) body.end = { date: e, ...(o.patch ? { dateTime: null, timeZone: null } : {}) }
    } else {
      for (const k of ['start', 'end'] as const) {
        const v = input[k]
        if (v === undefined) continue
        if (!Number.isFinite(Date.parse(v)) || isDateOnly(v)) throw new InputError(`The ${k} of a timed entry is a date and time.`)
        body[k] = { dateTime: v, timeZone: tz, ...(o.patch ? { date: null } : {}) }
      }
    }
  } else if (input.tz !== undefined && o.patch) { /* a bare zone change needs times to mean anything */ }
  if (input.repeat !== undefined && o.allowRepeat) {
    if (input.repeat === null) body.recurrence = o.patch ? null : undefined
    else {
      const allDay = isDateOnly((body.start as any)?.date) || (input.allDay ?? isDateOnly(input.start))
      try { body.recurrence = [repeatToRRule(input.repeat, Boolean(allDay), tz)] } catch { throw new InputError('That repeat is not one Google Calendar understands.') }
      for (const k of ['start', 'end'] as const) { const b = body[k] as any; if (b?.dateTime && !b.timeZone) b.timeZone = tz }
    }
  }
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k]
  return body
}

export const calendarShape = (c: { account: string; cal: string }) => calendarIdOf(c.account, c.cal)
export type { HoursCalendar }
