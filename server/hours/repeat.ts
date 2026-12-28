// Time zones and repeating entries for the Hours. No dependency: Intl does the zone arithmetic.
// A repeating timed entry keeps its wall-clock time in its own zone, so 7 PM stays 7 PM across a clock change.
import type { HoursRepeat } from '../../shared/types.ts'
import { addDays, dayNumber, dayOf } from '../../shared/hours.ts'

const DAY = 86_400_000
export const HUB_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const

const formats = new Map<string, Intl.DateTimeFormat>()
function formatIn(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    formats.set(tz, f)
  }
  return f
}

export function validZone(tz: string): boolean {
  try { formatIn(tz); return true } catch { return false }
}

/** The wall clock in `tz` at an instant: plain date and seconds since local midnight. */
export function wallClock(ms: number, tz: string): { date: string; secs: number } {
  const p: Record<string, number> = {}
  for (const part of formatIn(tz).formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return { date: `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`, secs: (p.hour % 24) * 3600 + p.minute * 60 + p.second }
}

const offsetAt = (ms: number, tz: string) => {
  const w = wallClock(ms, tz)
  return dayNumber(w.date) * DAY + w.secs * 1000 - Math.floor(ms / 1000) * 1000
}

/** The instant a wall-clock time in `tz` names. A time skipped by a clock change lands just after it. */
export function wallToInstant(date: string, secs: number, tz: string): number {
  const guess = dayNumber(date) * DAY + secs * 1000
  const o1 = offsetAt(guess, tz)
  const o2 = offsetAt(guess - o1, tz)
  if (o1 === o2) return guess - o1
  if (offsetAt(guess - o2, tz) === o2) return guess - o2
  return guess - Math.min(o1, o2)
}

/** Midnight at the start of a plain date in `tz`. */
export const dayStart = (date: string, tz: string) => wallToInstant(date, 0, tz)

/** An instant from what a person or an agent wrote: with Z or an offset as is, without one in `tz`. */
export function parseInstant(s: string, tz: string): number | null {
  const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s)
  if (local) return wallToInstant(local[1], +local[2] * 3600 + +local[3] * 60 + +(local[4] ?? 0), tz)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return null
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? ms : null
}

export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(dayNumber(s)) === s

/** The days asked for, and the instants that surely cover them in any zone on Earth. */
export interface Range { fromDay: string; toDay: string; fromMs: number; toMs: number }
export const rangeOf = (fromDay: string, toDay: string): Range =>
  ({ fromDay, toDay, fromMs: dayNumber(fromDay) * DAY - 14 * 3600_000, toMs: dayNumber(toDay) * DAY + 14 * 3600_000 })

/** What expansion needs of an entry. Timed: ISO instants. All-day: plain dates, `end` exclusive. */
export interface Series { start: string; end: string; allDay: boolean; tz: string; repeat: HoursRepeat }
export interface Occurrence { /** the original local start date, YYYYMMDD */ day: string; start: string; end: string }

const MAX_STEPS = 60_000
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m is 1-based

/** The local start dates of a series, in order, from its first date. Stops at `until`, `count`, or `lastDay`. */
function* startDays(first: string, r: HoursRepeat, lastDay: string): Generator<string> {
  const every = Math.max(1, Math.floor(r.interval ?? 1))
  const stop = r.until && r.until < lastDay ? r.until : lastDay
  let emitted = 0
  const emit = (d: string) => d >= first && d <= stop && (!r.count || emitted < r.count)
  const y0 = +first.slice(0, 4), m0 = +first.slice(5, 7), d0 = +first.slice(8, 10)
  for (let k = 0; k < MAX_STEPS; k++) {
    let batch: string[] = []
    if (r.freq === 'daily') batch = [addDays(first, k * every)]
    else if (r.freq === 'weekly') {
      const monday = dayNumber(first) - ((new Date(dayNumber(first) * DAY).getUTCDay() + 6) % 7)
      const own = WEEKDAYS[(new Date(dayNumber(first) * DAY).getUTCDay() + 6) % 7]
      const days = r.byDay?.length ? r.byDay : [own]
      batch = WEEKDAYS.map((w, i) => (days.includes(w) ? dayOf(monday + k * every * 7 + i) : '')).filter(Boolean)
    } else {
      const months = r.freq === 'monthly' ? m0 - 1 + k * every : m0 - 1 + k * every * 12
      const y = y0 + Math.floor(months / 12), m = (months % 12) + 1
      // The 31st skips months without one; 29 February skips years without one.
      if (d0 <= daysIn(y, m)) batch = [`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d0).padStart(2, '0')}`]
    }
    for (const d of batch) {
      if (d > stop || (r.count && emitted >= r.count)) return
      if (emit(d)) { emitted++; yield d }
    }
  }
}

function shape(s: Series) {
  if (s.allDay) return { first: s.start, secs: 0, length: dayNumber(s.end) - dayNumber(s.start) }
  const start = Date.parse(s.start)
  const w = wallClock(start, s.tz)
  return { first: w.date, secs: w.secs, length: Date.parse(s.end) - start }
}

function at(s: Series, day: string, secs: number, length: number): Occurrence {
  const key = day.replaceAll('-', '')
  if (s.allDay) return { day: key, start: day, end: addDays(day, length) }
  const start = wallToInstant(day, secs, s.tz)
  return { day: key, start: new Date(start).toISOString(), end: new Date(start + length).toISOString() }
}

/** Every occurrence that touches the range, in order. */
export function expand(s: Series, range: Range): Occurrence[] {
  const { first, secs, length } = shape(s)
  const spanDays = s.allDay ? length : Math.ceil(length / DAY) + 1
  const lo = dayNumber(range.fromDay) - spanDays - 2
  const out: Occurrence[] = []
  for (const day of startDays(first, s.repeat, addDays(range.toDay, 1))) {
    if (dayNumber(day) < lo) continue
    const o = at(s, day, secs, length)
    if (touches(o.start, o.end, s.allDay, range)) out.push(o)
  }
  return out
}

/** The occurrence that starts on this original local date (YYYYMMDD), or null when the series has none there. */
export function occurrenceOn(s: Series, key: string): Occurrence | null {
  if (!/^\d{8}$/.test(key)) return null
  const day = `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`
  if (!isDate(day)) return null
  const { first, secs, length } = shape(s)
  for (const d of startDays(first, s.repeat, day)) if (d === day) return at(s, day, secs, length)
  return null
}

/** Does [start, end) touch the range? Plain dates are compared as dates, instants as instants. */
export function touches(start: string, end: string, allDay: boolean, range: Range): boolean {
  if (allDay) return start < range.toDay && end > range.fromDay
  const a = Date.parse(start), b = Date.parse(end)
  return a < range.toMs && (b > range.fromMs || (a === b && a >= range.fromMs))
}

/** A sort key: an all-day entry comes before the timed ones of its day. */
export const sortKey = (start: string, allDay: boolean) => (allDay ? dayNumber(start) * DAY - 14 * 3600_000 - 1 : Date.parse(start))
