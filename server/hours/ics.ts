// A careful iCalendar (RFC 5545) reader with no dependency: parse a file, then expand it over a range.
// Times are resolved with Intl (IANA names, plus the Windows zone names Outlook writes), so a repeating
// 7 PM stays 7 PM across a clock change. Expansion is bounded by the asked range and hard caps.
import { createHash } from 'node:crypto'
import type { HoursRepeat } from '../../shared/types.ts'

// ── zones ───────────────────────────────────────────────────────────────────
const WINDOWS_ZONES: Record<string, string> = {
  'utc': 'UTC', 'greenwich standard time': 'Atlantic/Reykjavik', 'gmt standard time': 'Europe/London',
  'eastern standard time': 'America/New_York', 'us eastern standard time': 'America/Indiana/Indianapolis',
  'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix', 'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage', 'hawaiian standard time': 'Pacific/Honolulu',
  'atlantic standard time': 'America/Halifax', 'newfoundland standard time': 'America/St_Johns',
  'canada central standard time': 'America/Regina', 'central america standard time': 'America/Guatemala',
  'mexico standard time': 'America/Mexico_City', 'sa pacific standard time': 'America/Bogota',
  'sa eastern standard time': 'America/Cayenne', 'e. south america standard time': 'America/Sao_Paulo',
  'argentina standard time': 'America/Buenos_Aires', 'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest', 'central european standard time': 'Europe/Warsaw',
  'romance standard time': 'Europe/Paris', 'e. europe standard time': 'Europe/Chisinau',
  'gtb standard time': 'Europe/Bucharest', 'fle standard time': 'Europe/Kiev', 'russian standard time': 'Europe/Moscow',
  'turkey standard time': 'Europe/Istanbul', 'israel standard time': 'Asia/Jerusalem', 'egypt standard time': 'Africa/Cairo',
  'south africa standard time': 'Africa/Johannesburg', 'e. africa standard time': 'Africa/Nairobi',
  'w. central africa standard time': 'Africa/Lagos', 'arab standard time': 'Asia/Riyadh', 'arabian standard time': 'Asia/Dubai',
  'iran standard time': 'Asia/Tehran', 'india standard time': 'Asia/Kolkata', 'pakistan standard time': 'Asia/Karachi',
  'bangladesh standard time': 'Asia/Dhaka', 'se asia standard time': 'Asia/Bangkok', 'china standard time': 'Asia/Shanghai',
  'singapore standard time': 'Asia/Singapore', 'w. australia standard time': 'Australia/Perth', 'taipei standard time': 'Asia/Taipei',
  'tokyo standard time': 'Asia/Tokyo', 'korea standard time': 'Asia/Seoul', 'aus eastern standard time': 'Australia/Sydney',
  'e. australia standard time': 'Australia/Brisbane', 'cen. australia standard time': 'Australia/Adelaide',
  'aus central standard time': 'Australia/Darwin', 'tasmania standard time': 'Australia/Hobart',
  'new zealand standard time': 'Pacific/Auckland',
}

const fmts = new Map<string, Intl.DateTimeFormat | null>()
function fmtFor(tz: string): Intl.DateTimeFormat | null {
  let f = fmts.get(tz)
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    } catch { f = null }
    fmts.set(tz, f)
  }
  return f
}
export const validZone = (tz: string): boolean => fmtFor(tz) !== null

/** The zone's offset from UTC, in ms, at the instant `t`. */
export function offsetAt(t: number, tz: string): number {
  if (tz === 'UTC') return 0
  const f = fmtFor(tz)
  if (!f) return 0
  const sec = Math.floor(t / 1000) * 1000
  const p: Record<string, number> = {}
  for (const part of f.formatToParts(new Date(sec))) if (part.type !== 'literal') p[part.type] = Number(part.value)
  return Date.UTC(p.year, p.month - 1, p.day, (p.hour ?? 0) % 24, p.minute, p.second) - sec
}

/** Wall-clock time in a zone to an instant. An ambiguous hour takes its first occurrence; a skipped hour moves forward. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  if (tz === 'UTC') return guess
  const before = offsetAt(guess - 86400000, tz)
  const after = offsetAt(guess + 86400000, tz)
  const cands = [...new Set([before, after])].map((off) => guess - off).filter((t) => offsetAt(t, tz) === guess - t).sort((a, b) => a - b)
  return cands.length ? cands[0] : guess - before
}

/** The wall-clock date (day number) an instant falls on in a zone. */
export function localDayNumber(t: number, tz: string): number {
  return Math.floor((t + offsetAt(t, tz)) / 86400000)
}

// ── values ──────────────────────────────────────────────────────────────────
export interface DtVal { date: boolean; y: number; m: number; d: number; h: number; mi: number; s: number; utc: boolean; tzid?: string }
export interface IcsRule {
  freq: string; interval: number; count?: number; until?: DtVal
  byDay: { n: number; d: number }[]; byMonthDay: number[]; byMonth: number[]; bySetPos: number[]; wkst: number
}
export interface IcsAttendee { email: string; name?: string; partstat?: string }
export interface IcsEvent {
  uid: string; summary: string; description?: string; location?: string; url?: string; conference?: string; color?: string
  status?: string; start?: DtVal; end?: DtVal; duration?: ReturnType<typeof parseDuration>
  rrule?: IcsRule; exdates: DtVal[]; rdates: DtVal[]; recurrenceId?: DtVal
  alarms: number[]; attendees: IcsAttendee[]
}
export interface IcsCalendar {
  name?: string; description?: string; color?: string; tz?: string
  events: IcsEvent[]; zones: Map<string, string>; zoneCache: Map<string, string>
}

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DAY = 86400000
export const dayNumber = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / DAY)
export function civil(dn: number): { y: number; m: number; d: number } {
  const dt = new Date(dn * DAY)
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }
}
const weekday = (dn: number) => (((dn + 4) % 7) + 7) % 7
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const pad = (n: number, w = 2) => String(n).padStart(w, '0')
export const dateString = (dn: number) => { const c = civil(dn); return `${pad(c.y, 4)}-${pad(c.m)}-${pad(c.d)}` }
export const keyString = (dn: number) => dateString(dn).replaceAll('-', '')

export function parseDt(value: string, params: Record<string, string>): DtVal | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim())
  if (!m) return undefined
  const y = +m[1], mo = +m[2], d = +m[3]
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return undefined
  const isDate = params.VALUE?.toUpperCase() === 'DATE' || m[4] === undefined
  if (isDate) return { date: true, y, m: mo, d, h: 0, mi: 0, s: 0, utc: false }
  const h = +m[4], mi = +m[5], s = m[6] ? +m[6] : 0
  if (h > 24 || mi > 59 || s > 60) return undefined
  return { date: false, y, m: mo, d, h: h % 24, mi, s: Math.min(s, 59), utc: !!m[7], tzid: m[7] ? undefined : params.TZID }
}

export function parseDuration(v: string): { neg: boolean; days: number; ms: number } | undefined {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v.trim())
  if (!m) return undefined
  const days = (+(m[2] ?? 0)) * 7 + +(m[3] ?? 0)
  const ms = ((+(m[4] ?? 0)) * 3600 + (+(m[5] ?? 0)) * 60 + +(m[6] ?? 0)) * 1000
  return { neg: m[1] === '-', days, ms }
}

export function resolveZone(cal: IcsCalendar, tzid?: string): string {
  const fallback = cal.tz ?? 'UTC'
  if (!tzid) return fallback
  const hit = cal.zoneCache.get(tzid)
  if (hit) return hit
  const parts = tzid.split('/').filter(Boolean)
  const tries = [tzid, parts.slice(-2).join('/'), parts.slice(-1).join('/')]
  let out: string | undefined
  for (const t of tries) if (t && validZone(t) && !/^(est|mst|hst|est5edt|cst6cdt|mst7mdt|pst8pdt)$/i.test(t)) { out = t; break }
  out ??= WINDOWS_ZONES[tzid.trim().toLowerCase()]
  const loc = cal.zones.get(tzid)
  if (!out && loc && validZone(loc)) out = loc
  out ??= fallback
  cal.zoneCache.set(tzid, out)
  return out
}

/** A parsed value as an instant (a date as its UTC midnight, so day arithmetic stays exact). */
export function instantOf(cal: IcsCalendar, v: DtVal, zoneOverride?: string): number {
  if (v.date) return Date.UTC(v.y, v.m - 1, v.d)
  if (v.utc) return Date.UTC(v.y, v.m - 1, v.d, v.h, v.mi, v.s)
  return zonedToUtc(v.y, v.m, v.d, v.h, v.mi, v.s, zoneOverride ?? resolveZone(cal, v.tzid))
}

// ── reading ─────────────────────────────────────────────────────────────────
export function looksLikeIcs(text: string): boolean {
  return /^\s*BEGIN:VCALENDAR\s*$/im.test(text.slice(0, 4096)) && /^\s*BEGIN:VCALENDAR/i.test(text.replace(/^\uFEFF/, '').trimStart())
}

function unfold(text: string): string[] {
  const raw = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  const out: string[] = []
  for (const l of raw) {
    if ((l.startsWith(' ') || l.startsWith('\t')) && out.length) out[out.length - 1] += l.slice(1)
    else out.push(l)
  }
  return out
}
export const unescapeText = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c))

interface Line { name: string; params: Record<string, string>; value: string }
function parseLine(line: string): Line | null {
  let i = 0, q = false
  const segs: string[] = []
  let cur = ''
  for (; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') { q = !q; cur += ch; continue }
    if (!q && ch === ';') { segs.push(cur); cur = ''; continue }
    if (!q && ch === ':') { segs.push(cur); break }
    cur += ch
  }
  if (i >= line.length) return null
  const value = line.slice(i + 1)
  const name = segs[0].trim().toUpperCase()
  if (!name) return null
  const params: Record<string, string> = {}
  for (const p of segs.slice(1)) {
    const eq = p.indexOf('=')
    if (eq < 1) continue
    let v = p.slice(eq + 1)
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1)
    params[p.slice(0, eq).trim().toUpperCase()] = v
  }
  return { name, params, value }
}

export function parseRule(value: string): IcsRule | undefined {
  const r: IcsRule = { freq: '', interval: 1, byDay: [], byMonthDay: [], byMonth: [], bySetPos: [], wkst: 1 }
  for (const part of value.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    const k = part.slice(0, eq).toUpperCase(), v = part.slice(eq + 1)
    const nums = () => v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0)
    if (k === 'FREQ') r.freq = v.toUpperCase()
    else if (k === 'INTERVAL') r.interval = Math.max(1, Math.floor(Number(v)) || 1)
    else if (k === 'COUNT') { const n = Math.floor(Number(v)); if (n > 0) r.count = n }
    else if (k === 'UNTIL') r.until = parseDt(v, {})
    else if (k === 'BYDAY') {
      for (const t of v.split(',')) {
        const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(t.trim())
        if (m) r.byDay.push({ n: m[1] ? Number(m[1]) : 0, d: WD.indexOf(m[2].toUpperCase()) })
      }
    } else if (k === 'BYMONTHDAY') r.byMonthDay = nums().filter((n) => Math.abs(n) <= 31)
    else if (k === 'BYMONTH') r.byMonth = nums().filter((n) => n >= 1 && n <= 12)
    else if (k === 'BYSETPOS') r.bySetPos = nums()
    else if (k === 'WKST') { const i = WD.indexOf(v.toUpperCase()); if (i >= 0) r.wkst = i }
  }
  return ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq) || r.freq ? r : undefined
}

const MAX_EVENTS = 20000
export function parseIcs(text: string): IcsCalendar {
  const cal: IcsCalendar = { events: [], zones: new Map(), zoneCache: new Map() }
  const stack: string[] = []
  let ev: IcsEvent | null = null
  let tzid: string | undefined
  let alarm = false
  for (const raw of unfold(text)) {
    if (!raw.trim()) continue
    const l = parseLine(raw)
    if (!l) continue
    if (l.name === 'BEGIN') {
      const c = l.value.trim().toUpperCase()
      stack.push(c)
      if (c === 'VEVENT' && stack.length <= 3) ev = { uid: '', summary: '', exdates: [], rdates: [], alarms: [], attendees: [] }
      else if (c === 'VALARM') alarm = true
      else if (c === 'VTIMEZONE') tzid = undefined
      continue
    }
    if (l.name === 'END') {
      const c = l.value.trim().toUpperCase()
      if (stack[stack.length - 1] === c) stack.pop()
      if (c === 'VEVENT' && ev) {
        if (cal.events.length < MAX_EVENTS && ev.start) {
          if (!ev.uid) ev.uid = 'anon-' + createHash('sha1').update(`${ev.summary}|${ev.start.y}${ev.start.m}${ev.start.d}${ev.start.h}${ev.start.mi}`).digest('hex').slice(0, 12)
          cal.events.push(ev)
        }
        ev = null
      } else if (c === 'VALARM') alarm = false
      continue
    }
    const top = stack[stack.length - 1]
    if (top === 'VCALENDAR') {
      if (l.name === 'X-WR-CALNAME') cal.name = unescapeText(l.value).trim() || undefined
      else if (l.name === 'X-WR-CALDESC') cal.description = unescapeText(l.value).trim() || undefined
      else if (l.name === 'X-WR-TIMEZONE' && validZone(l.value.trim())) cal.tz = l.value.trim()
      else if ((l.name === 'X-APPLE-CALENDAR-COLOR' || l.name === 'COLOR') && /^#[0-9a-f]{6}/i.test(l.value.trim())) cal.color = l.value.trim().slice(0, 7).toLowerCase()
    } else if (top === 'VTIMEZONE') {
      if (l.name === 'TZID') tzid = l.value.trim()
      else if (l.name === 'X-LIC-LOCATION' && tzid) cal.zones.set(tzid, l.value.trim())
    } else if (ev && top === 'VALARM' && alarm) {
      if (l.name === 'TRIGGER' && l.params.VALUE?.toUpperCase() !== 'DATE-TIME' && l.params.RELATED?.toUpperCase() !== 'END') {
        const d = parseDuration(l.value)
        if (d) { const min = Math.round((d.days * DAY + d.ms) / 60000); ev.alarms.push(d.neg ? min : -min) }
      }
    } else if (ev && top === 'VEVENT') {
      switch (l.name) {
        case 'UID': ev.uid = l.value.trim(); break
        case 'SUMMARY': ev.summary = unescapeText(l.value).trim(); break
        case 'DESCRIPTION': ev.description = unescapeText(l.value).trim() || undefined; break
        case 'LOCATION': ev.location = unescapeText(l.value).trim() || undefined; break
        case 'URL': ev.url = l.value.trim(); break
        case 'STATUS': ev.status = l.value.trim().toUpperCase(); break
        case 'X-GOOGLE-CONFERENCE': ev.conference = l.value.trim(); break
        case 'COLOR': if (/^#[0-9a-f]{6}$/i.test(l.value.trim())) ev.color = l.value.trim().toLowerCase(); break
        case 'DTSTART': ev.start = parseDt(l.value, l.params); break
        case 'DTEND': ev.end = parseDt(l.value, l.params); break
        case 'DURATION': ev.duration = parseDuration(l.value); break
        case 'RRULE': ev.rrule = parseRule(l.value); break
        case 'RECURRENCE-ID': ev.recurrenceId = parseDt(l.value, l.params); break
        case 'EXDATE': case 'RDATE':
          for (const v of l.value.split(',')) {
            const first = v.split('/')[0] // an RDATE period: only its start matters
            const dt = parseDt(first, l.params)
            if (dt) (l.name === 'EXDATE' ? ev.exdates : ev.rdates).push(dt)
          }
          break
        case 'ATTENDEE': {
          const email = l.value.trim().replace(/^mailto:/i, '')
          if (email.includes('@') && ev.attendees.length < 50) ev.attendees.push({ email, name: l.params.CN, partstat: l.params.PARTSTAT?.toUpperCase() })
          break
        }
      }
    }
  }
  return cal
}

// ── expansion ───────────────────────────────────────────────────────────────
export interface IcsOccurrence {
  ev: IcsEvent
  /** the occurrence's original local start date, YYYYMMDD, for a member of a repeating series; '' for a single event */
  key: string
  recurring: boolean
  allDay: boolean
  startMs: number
  endMs: number
  /** ISO instants, or plain dates for an all-day occurrence (exclusive end) */
  start: string
  end: string
  /** the IANA zone the entry was written in, when it names one */
  tz?: string
}

const MAX_PERIODS = 100000
const MAX_PER_EVENT = 3000

function monthDays(y: number, m: number, r: IcsRule, startDay: number, startWd: number): number[] {
  const n = daysIn(y, m)
  const first = dayNumber(y, m, 1)
  let out: number[] | undefined
  if (r.byMonthDay.length) {
    out = r.byMonthDay.map((v) => (v > 0 ? v : n + 1 + v)).filter((v) => v >= 1 && v <= n).map((v) => first + v - 1)
    if (r.byDay.length) out = out.filter((dn) => r.byDay.some((b) => b.d === weekday(dn)))
  } else if (r.byDay.length) {
    const set = new Set<number>()
    for (const b of r.byDay) {
      const all: number[] = []
      for (let dn = first; dn < first + n; dn++) if (weekday(dn) === b.d) all.push(dn)
      if (b.n === 0) all.forEach((x) => set.add(x))
      else { const pick = b.n > 0 ? all[b.n - 1] : all[all.length + b.n]; if (pick !== undefined) set.add(pick) }
    }
    out = [...set]
  } else {
    out = startDay <= n ? [first + startDay - 1] : []
  }
  void startWd
  out.sort((a, b) => a - b)
  if (r.bySetPos.length) {
    const pick = new Set<number>()
    for (const p of r.bySetPos) { const v = p > 0 ? out[p - 1] : out[out.length + p]; if (v !== undefined) pick.add(v) }
    out = [...pick].sort((a, b) => a - b)
  }
  return out
}

/** Local dates (day numbers) a rule yields, ascending, from the start date on. */
function* ruleDays(r: IcsRule, startDn: number): Generator<number> {
  const sc = civil(startDn)
  const swd = weekday(startDn)
  const monthOk = (dn: number) => !r.byMonth.length || r.byMonth.includes(civil(dn).m)
  if (r.freq === 'DAILY') {
    for (let k = 0; k < MAX_PERIODS; k++) {
      const dn = startDn + k * r.interval
      if (!monthOk(dn)) continue
      if (r.byDay.length && !r.byDay.some((b) => b.d === weekday(dn))) continue
      if (r.byMonthDay.length) { const c = civil(dn); const n = daysIn(c.y, c.m); if (!r.byMonthDay.some((v) => (v > 0 ? v : n + 1 + v) === c.d)) continue }
      yield dn
    }
  } else if (r.freq === 'WEEKLY') {
    const base = startDn - ((swd - r.wkst + 7) % 7)
    const offs = (r.byDay.length ? r.byDay.map((b) => b.d) : [swd]).map((d) => (d - r.wkst + 7) % 7).sort((a, b) => a - b)
    for (let k = 0; k < MAX_PERIODS; k++) {
      for (const o of new Set(offs)) {
        const dn = base + k * 7 * r.interval + o
        if (dn >= startDn && monthOk(dn)) yield dn
      }
    }
  } else if (r.freq === 'MONTHLY') {
    for (let k = 0; k < MAX_PERIODS; k++) {
      const idx = sc.y * 12 + (sc.m - 1) + k * r.interval
      const y = Math.floor(idx / 12), m = (idx % 12) + 1
      if (y > 9999) return
      if (r.byMonth.length && !r.byMonth.includes(m)) continue
      for (const dn of monthDays(y, m, r, sc.d, swd)) if (dn >= startDn) yield dn
    }
  } else if (r.freq === 'YEARLY') {
    const months = r.byMonth.length ? [...r.byMonth].sort((a, b) => a - b) : [sc.m]
    for (let k = 0; k < MAX_PERIODS; k++) {
      const y = sc.y + k * r.interval
      if (y > 9999) return
      const year: number[] = []
      for (const m of months) year.push(...monthDays(y, m, { ...r, bySetPos: [] }, sc.d, swd))
      year.sort((a, b) => a - b)
      let list = year
      if (r.bySetPos.length) { const pick = new Set<number>(); for (const p of r.bySetPos) { const v = p > 0 ? year[p - 1] : year[year.length + p]; if (v !== undefined) pick.add(v) } list = [...pick].sort((a, b) => a - b) }
      for (const dn of list) if (dn >= startDn) yield dn
    }
  }
}

export function expandIcs(cal: IcsCalendar, fromMs: number, toMs: number, cap = 5000): IcsOccurrence[] {
  const out: IcsOccurrence[] = []
  const byUid = new Map<string, { masters: IcsEvent[]; overrides: IcsEvent[] }>()
  for (const ev of cal.events) {
    const g = byUid.get(ev.uid) ?? { masters: [], overrides: [] }
    ;(ev.recurrenceId ? g.overrides : g.masters).push(ev)
    byUid.set(ev.uid, g)
  }
  const overlaps = (s: number, e: number) => s < toMs && (e > fromMs || (s === e && s >= fromMs))

  const make = (ev: IcsEvent, startVal: DtVal, key: string, recurring: boolean, fixed?: { dn: number; zone: string }): IcsOccurrence | undefined => {
    const allDay = startVal.date
    const zone = allDay ? '' : startVal.utc ? 'UTC' : resolveZone(cal, startVal.tzid)
    let startMs: number, endMs: number
    if (fixed) {
      // a generated occurrence: same wall-clock time on another date
      startMs = allDay ? fixed.dn * DAY : zonedToUtc(...fields(fixed.dn, startVal), zone)
    } else startMs = instantOf(cal, startVal)
    if (allDay) {
      let days = 1
      if (ev.end) { days = Math.round((instantOf(cal, ev.end) - instantOf(cal, ev.start!)) / DAY) } else if (ev.duration) days = ev.duration.days + Math.ceil(ev.duration.ms / DAY)
      endMs = startMs + Math.max(1, days) * DAY
    } else {
      let dur = 0
      if (ev.end) dur = Math.max(0, instantOf(cal, ev.end) - instantOf(cal, ev.start!))
      else if (ev.duration) dur = Math.max(0, ev.duration.days * DAY + ev.duration.ms)
      endMs = startMs + dur
    }
    if (!overlaps(startMs, endMs)) return undefined
    return {
      ev, key, recurring, allDay, startMs, endMs,
      start: allDay ? dateString(Math.round(startMs / DAY)) : new Date(startMs).toISOString(),
      end: allDay ? dateString(Math.round(endMs / DAY)) : new Date(endMs).toISOString(),
      tz: !allDay && !startVal.utc ? zone : undefined,
    }
  }
  const fields = (dn: number, v: DtVal): [number, number, number, number, number, number] => { const c = civil(dn); return [c.y, c.m, c.d, v.h, v.mi, v.s] }

  for (const [, g] of byUid) {
    const excluded = new Set<number>() // instants (timed) of occurrences removed or replaced
    const excludedDays = new Set<number>() // local days, for date-valued exclusions
    const master = g.masters[0]
    const cancelled = (e: IcsEvent) => e.status === 'CANCELLED'
    if (master?.start) {
      const sv = master.start
      const zone = sv.date ? '' : sv.utc ? 'UTC' : resolveZone(cal, sv.tzid)
      const mark = (v: DtVal) => { if (v.date || sv.date) excludedDays.add(dayNumber(v.y, v.m, v.d)); else excluded.add(instantOf(cal, v)) }
      master.exdates.forEach(mark)
      for (const o of g.overrides) if (o.recurrenceId) mark(o.recurrenceId)
      const startDn = dayNumber(sv.y, sv.m, sv.d)
      const tod = sv.h * 3600 + sv.mi * 60 + sv.s
      void tod
      if (!cancelled(master)) {
        const durDays = sv.date ? 1 : Math.ceil(((master.end ? Math.max(0, instantOf(cal, master.end) - instantOf(cal, sv)) : master.duration ? master.duration.days * DAY + master.duration.ms : 0)) / DAY) + 1
        const allDayDays = sv.date && master.end ? Math.max(1, Math.round((instantOf(cal, master.end) - instantOf(cal, sv)) / DAY)) : sv.date && master.duration ? Math.max(1, master.duration.days) : 1
        const slack = (sv.date ? allDayDays : durDays) + 2
        const fromDn = Math.floor(fromMs / DAY) - slack, toDn = Math.ceil(toMs / DAY) + 2
        const emit = (dn: number, recurring: boolean) => {
          if (excludedDays.has(dn)) return
          if (!sv.date) { if (excluded.size && excluded.has(zonedToUtc(...fields(dn, sv), zone))) return }
          const occ = make(master, sv, recurring ? keyString(dn) : '', recurring, { dn, zone })
          if (occ) out.push(occ)
        }
        if (!master.rrule) {
          emit(startDn, false)
          // a plain event may still carry RDATEs
          for (const rd of master.rdates) emit(dayNumber(rd.y, rd.m, rd.d), true)
        } else {
          const r = master.rrule
          const untilDn = r.until ? dayNumber(r.until.y, r.until.m, r.until.d) : undefined
          const untilMs = r.until && !r.until.date ? instantOf(cal, r.until, 'UTC') : undefined
          let n = 0, emitted = 0, first = true
          const seen = new Set<number>()
          const take = (dn: number): boolean => { // false = stop
            if (r.count !== undefined && n >= r.count) return false
            if (untilDn !== undefined) {
              if (dn > untilDn + 1) return false
              if (dn >= untilDn - 1) {
                if (untilMs !== undefined && !sv.date) { if (zonedToUtc(...fields(dn, sv), zone) > untilMs) return false } else if (dn > untilDn) return false
              }
            }
            n++
            if (dn > toDn) return false
            if (dn >= fromDn && emitted < MAX_PER_EVENT) { emit(dn, true); emitted++ }
            return true
          }
          const supported = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq)
          if (!supported) emit(startDn, false)
          else {
            for (const dn of ruleDays(r, startDn)) {
              if (first) { first = false; if (dn !== startDn) { seen.add(startDn); if (!take(startDn)) break } }
              if (seen.has(dn)) continue
              seen.add(dn)
              if (!take(dn)) break
              if (seen.size > 20000) { seen.clear() }
            }
            if (first) take(startDn) // the rule yielded nothing: DTSTART alone
          }
          for (const rd of master.rdates) emit(dayNumber(rd.y, rd.m, rd.d), true)
        }
      }
    }
    // overrides (and series seen only through their exceptions) stand on their own
    for (const o of g.overrides) {
      if (!o.start || cancelled(o)) continue
      const rid = o.recurrenceId!
      let key = keyString(dayNumber(rid.y, rid.m, rid.d))
      if (master?.start && !master.start.date && !rid.date && rid.utc) {
        const z = master.start.utc ? 'UTC' : resolveZone(cal, master.start.tzid)
        key = keyString(localDayNumber(instantOf(cal, rid), z))
      }
      const occ = make(o, o.start, key, true)
      if (occ) out.push(occ)
    }
    if (out.length > cap) { out.length = cap; break }
  }
  out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  return out
}

/** A simple rule as the page's HoursRepeat; undefined when it cannot be said that way. */
export function repeatOf(r?: IcsRule): HoursRepeat | undefined {
  if (!r) return undefined
  const f = r.freq.toLowerCase()
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(f)) return undefined
  const rep: HoursRepeat = { freq: f as HoursRepeat['freq'] }
  if (r.interval > 1) rep.interval = r.interval
  if (f === 'weekly' && r.byDay.length && r.byDay.every((b) => b.n === 0)) rep.byDay = r.byDay.map((b) => WD[b.d] as 'MO')
  if (r.until) rep.until = `${pad(r.until.y, 4)}-${pad(r.until.m)}-${pad(r.until.d)}`
  if (r.count) rep.count = r.count
  return rep
}
