// Day arithmetic for the Hours (the calendar), shared by the hub and the page so both mark the same days.
// Every date here is a plain 'YYYY-MM-DD' with no time zone: a calendar square, not an instant.
import type { HoursWatch } from './types.ts'

const DAY = 86_400_000
/** Days since 1970-01-01 for a plain date. */
export const dayNumber = (date: string): number => Math.round(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY)
/** The plain date for a day number. */
export const dayOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10)
export const addDays = (date: string, by: number): string => dayOf(dayNumber(date) + by)

/** Does the pattern alone (no single-day changes) put a working day on this date? */
export function watchPattern(w: Pick<HoursWatch, 'anchor' | 'cycle'>, date: string): boolean {
  const runs = w.cycle.filter((n) => Number.isFinite(n) && n > 0).map(Math.floor)
  const length = runs.reduce((a, b) => a + b, 0)
  if (!length || !runs.length) return false
  let at = (((dayNumber(date) - dayNumber(w.anchor)) % length) + length) % length
  for (let i = 0; i < runs.length; i++) { if (at < runs[i]) return i % 2 === 0; at -= runs[i] }
  return false
}

export interface WatchDay { on: boolean; /** the day differs from the pattern */ changed: boolean; note?: string }
/** Is this a working day, counting single-day changes (a trade, overtime, leave)? */
export function watchDay(w: Pick<HoursWatch, 'anchor' | 'cycle' | 'days'>, date: string): WatchDay {
  const pattern = watchPattern(w, date)
  const d = w.days?.find((x) => x.date === date)
  if (!d) return { on: pattern, changed: false }
  return { on: d.kind === 'on', changed: (d.kind === 'on') !== pattern, note: d.note }
}

/** The working days in [from, to] inclusive. */
export function watchDays(w: Pick<HoursWatch, 'anchor' | 'cycle' | 'days'>, from: string, to: string): string[] {
  const out: string[] = []
  for (let n = dayNumber(from), end = dayNumber(to); n <= end; n++) { const d = dayOf(n); if (watchDay(w, d).on) out.push(d) }
  return out
}

/** The next working day on or after `from`, looking at most a year ahead. */
export function nextWatch(w: Pick<HoursWatch, 'anchor' | 'cycle' | 'days'>, from: string): string | null {
  for (let n = dayNumber(from), end = n + 366; n <= end; n++) { const d = dayOf(n); if (watchDay(w, d).on) return d }
  return null
}
