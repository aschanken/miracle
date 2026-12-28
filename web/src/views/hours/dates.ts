// Days and times for the calendar page. A "day" here is a plain 'YYYY-MM-DD' in the browser's own time zone;
// an entry's instants are turned into those days and into minutes past midnight, so every view lays out the same way.
import type { HoursEntry } from '../../api'
import { addDays, dayNumber } from '../../../../shared/hours'

export { addDays, dayNumber }
const p2 = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
export const today = () => ymd(new Date())
/** Local midnight of a day. */
export const dateOf = (day: string) => new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10))
export const at = (day: string, minutes: number) => { const d = dateOf(day); d.setMinutes(minutes); return d }
export const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes()
export const weekday = (day: string) => dateOf(day).getDay()
export const monthStart = (day: string) => day.slice(0, 8) + '01'
export const addMonths = (day: string, by: number) => { const d = dateOf(day); const want = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + by); d.setDate(Math.min(want, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return ymd(d) }
/** The first day of the week a day falls in. `first` is 0 for Sunday, 1 for Monday. */
export const weekStart = (day: string, first: number) => addDays(day, -((weekday(day) - first + 7) % 7))
export const range = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i))
/** The squares of a month page: whole weeks, from the week holding the 1st to the week holding the last day. */
export function monthGrid(day: string, first: number): string[] {
  const start = weekStart(monthStart(day), first)
  const last = addDays(addMonths(monthStart(day), 1), -1)
  const weeks = Math.ceil((dayNumber(last) - dayNumber(start) + 1) / 7)
  return range(start, weeks * 7)
}
/** Which day a week starts on where this browser lives. */
export const firstDay = (): number => {
  try { const w = (new Intl.Locale(navigator.language) as Intl.Locale & { weekInfo?: { firstDay: number }; getWeekInfo?: () => { firstDay: number } }); const f = (w.getWeekInfo?.() ?? w.weekInfo)?.firstDay; if (f) return f % 7 } catch { /* older browser */ }
  return /-(US|CA|MX|JP|IL|BR|AU|PH|ZA|IN)\b/.test(navigator.language) || navigator.language === 'en' ? 0 : 1
}

const lang = undefined
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang, o)
const F = {
  time: f({ hour: 'numeric', minute: '2-digit' }), hour: f({ hour: 'numeric' }),
  wd: f({ weekday: 'short' }), wdLong: f({ weekday: 'long' }), wdNarrow: f({ weekday: 'narrow' }),
  month: f({ month: 'long' }), monthShort: f({ month: 'short' }), monthYear: f({ month: 'long', year: 'numeric' }),
  day: f({ weekday: 'long', month: 'long', day: 'numeric' }), dayShort: f({ weekday: 'short', month: 'short', day: 'numeric' }), md: f({ month: 'short', day: 'numeric' }),
  full: f({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
}
/** "7 PM", "7:30 PM": the minutes are left off on the hour. */
export const clock = (d: Date) => (d.getMinutes() ? F.time.format(d) : F.hour.format(d)).replace(/\s/g, ' ')
/** The same, as short as it can be said in a small square: "7p", "6:30a". */
export const clockShort = (d: Date) => clock(d).replace(/\s?AM$/i, 'a').replace(/\s?PM$/i, 'p')
export const clockOf = (minutes: number) => clock(at('2001-01-01', minutes))
export const say = {
  wd: (day: string) => F.wd.format(dateOf(day)), wdLong: (day: string) => F.wdLong.format(dateOf(day)), wdNarrow: (day: string) => F.wdNarrow.format(dateOf(day)),
  month: (day: string) => F.month.format(dateOf(day)), monthShort: (day: string) => F.monthShort.format(dateOf(day)), monthYear: (day: string) => F.monthYear.format(dateOf(day)),
  day: (day: string) => F.day.format(dateOf(day)), dayShort: (day: string) => F.dayShort.format(dateOf(day)), md: (day: string) => F.md.format(dateOf(day)), full: (day: string) => F.full.format(dateOf(day)),
  /** "Today", "Tomorrow", "Yesterday", or the day said in full. */
  near: (day: string) => { const n = dayNumber(day) - dayNumber(today()); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : F.day.format(dateOf(day)) },
  /** "today", "tomorrow", "in 3 days", "on Tuesday" */
  until: (day: string) => { const n = dayNumber(day) - dayNumber(today()); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n < 7 ? `on ${F.wdLong.format(dateOf(day))}` : `in ${n} days` },
}

/** An entry as the page lays it out: its first and last day, and for a timed one its minutes on each. */
export interface Laid { e: HoursEntry; from: string; /** inclusive */ to: string; allDay: boolean; start: Date; end: Date; startMin: number; endMin: number; days: number }
export function lay(e: HoursEntry): Laid {
  if (e.allDay) {
    const to = addDays(e.end, -1) < e.start ? e.start : addDays(e.end, -1)
    return { e, from: e.start, to, allDay: true, start: dateOf(e.start), end: dateOf(e.end), startMin: 0, endMin: 1440, days: dayNumber(to) - dayNumber(e.start) + 1 }
  }
  const start = new Date(e.start), end = new Date(e.end)
  const from = ymd(start)
  // An entry that ends exactly at midnight belongs to the day before.
  const lastMoment = end.getTime() > start.getTime() ? new Date(end.getTime() - 1) : end
  const to = ymd(lastMoment)
  return { e, from, to, allDay: false, start, end, startMin: minutesOf(start), endMin: from === ymd(end) ? minutesOf(end) : to === from ? 1440 : minutesOf(end) || 1440, days: dayNumber(to) - dayNumber(from) + 1 }
}
export const touches = (l: Laid, day: string) => l.from <= day && day <= l.to
/** "7 – 8:30 PM", "All day", "Dec 24, 7 PM – Dec 26, 9 AM" */
export function when(l: Laid, long = false): string {
  if (l.allDay) return l.days > 1 ? `${say.md(l.from)} – ${say.md(l.to)}` : long ? say.day(l.from) : 'All day'
  if (l.from !== ymd(l.end) && l.days > 1) return `${say.md(l.from)}, ${clock(l.start)} – ${say.md(ymd(l.end))}, ${clock(l.end)}`
  const a = clock(l.start), b = clock(l.end)
  const same = a.slice(-2) === b.slice(-2) && /[AP]M$/i.test(a)
  const span = l.end.getTime() === l.start.getTime() ? a : `${same ? a.replace(/\s?[AP]M$/i, '') : a} – ${b}`
  return long ? `${say.day(l.from)} · ${span}` : span
}
/** How long, said shortly: "45 min", "1 hr", "2.5 hr" */
export const span = (minutes: number) => minutes < 60 ? `${minutes} min` : `${+(minutes / 60).toFixed(2)} hr`

/** Timed entries of one day set side by side where they overlap: each gets a column and the number of columns in its cluster. */
export function columns<X extends { top: number; bottom: number }>(items: X[]): (X & { col: number; cols: number })[] {
  const sorted = [...items].sort((a, b) => a.top - b.top || b.bottom - a.bottom)
  const out: (X & { col: number; cols: number })[] = []
  let cluster: (X & { col: number; cols: number })[] = [], ends: number[] = [], reach = -1
  const close = () => { for (const c of cluster) c.cols = ends.length; cluster = []; ends = [] }
  for (const it of sorted) {
    if (it.top >= reach) close()
    let col = ends.findIndex((e) => e <= it.top)
    if (col < 0) { col = ends.length; ends.push(it.bottom) } else ends[col] = it.bottom
    const placed = { ...it, col, cols: 1 }
    cluster.push(placed); out.push(placed); reach = Math.max(reach, it.bottom)
  }
  close()
  return out
}

/** Bars that run across a row of days (all-day and many-day entries), each given a lane so none overlap. */
export interface Bar { l: Laid; from: number; to: number; lane: number; /** it began before this row, or runs on after it */ before: boolean; after: boolean }
export function bars(list: Laid[], days: string[]): Bar[] {
  const first = days[0], last = days[days.length - 1]
  const mine = list.filter((l) => (l.allDay || l.days > 1) && l.from <= last && l.to >= first)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : b.days - a.days || a.e.title.localeCompare(b.e.title)))
  const lanes: number[] = []
  return mine.map((l) => {
    const from = Math.max(0, dayNumber(l.from) - dayNumber(first)), to = Math.min(days.length - 1, dayNumber(l.to) - dayNumber(first))
    let lane = lanes.findIndex((end) => end < from)
    if (lane < 0) { lane = lanes.length; lanes.push(to) } else lanes[lane] = to
    return { l, from, to, lane, before: l.from < first, after: l.to > last }
  })
}

/** A colour that reads on both a dark and a light page is kept as it is; the page tints it itself. */
export const PALETTE = ['#e5484d', '#f08c3a', '#e2b93b', '#3fb27f', '#2aa7a1', '#3b9be8', '#5b6ee8', '#9b6ae6', '#d85fa8', '#8a94a6']
