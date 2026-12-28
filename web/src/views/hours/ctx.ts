// What every part of the calendar page shares: the loaded view, what is open, and the handful of things a part
// can ask for (open something, write an entry, move the page to another day).
import { createContext, useContext } from 'react'
import type { HoursCalendar, HoursEntry, HoursEntryInput, HoursRepeat, HoursShare, HoursView, HoursWatch } from '../../api'
import { addDays, at, dayNumber, lay, minutesOf, today, ymd, type Laid } from './dates'
import { watchDay } from '../../../../shared/hours'

export type Mode = 'day' | 'week' | 'month' | 'year' | 'list'
export interface Rect { x: number; y: number; w: number; h: number }
export const rectOf = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }

/** An entry being written or changed, in the shape the form edits. */
export interface Draft {
  /** set when changing an entry that exists */
  id?: string
  series?: string
  /** what was typed into the title box, before the day and time are read out of it */
  said: string
  title: string
  day: string
  /** last day, inclusive */
  endDay: string
  startMin: number
  endMin: number
  allDay: boolean
  calendar: string
  repeat: HoursRepeat | null
  /** minutes before; -1 is none */
  remind: number
  location: string
  notes: string
  shared: HoursShare[]
  color?: string
  /** the day or time was set by hand, so the title is no longer read for them */
  touched?: boolean
}

export type Open =
  | { kind: 'draft'; at?: Rect; full?: boolean }
  | { kind: 'entry'; id: string; at?: Rect }
  | { kind: 'day'; day: string; at?: Rect }
  | { kind: 'calendar'; id: string; at?: Rect }
  | { kind: 'watch'; id?: string; at?: Rect }
  | { kind: 'add'; at?: Rect; step?: 'miracle' | 'google' | 'feed' }
  | { kind: 'calendars' }
  | null

export interface HoursCtx {
  view: HoursView
  laid: Laid[]
  cal: (id: string) => HoursCalendar | undefined
  colorOf: (e: HoursEntry) => string
  phone: boolean
  /** 0 Sunday, 1 Monday */
  first: number
  day: string
  mode: Mode
  goto: (day: string, mode?: Mode) => void
  open: Open
  setOpen: (o: Open) => void
  draft: Draft | null
  setDraft: (d: Draft | null) => void
  /** begin a new entry on a day (and time), and open the form by `at` */
  begin: (p: Partial<Draft>, at?: Rect, full?: boolean) => void
  /** move or stretch an entry that exists; asks nothing, and offers to undo */
  shift: (e: HoursEntry, to: { start: string; end: string }) => void
  /** entries just written, so they can arrive with a flourish */
  fresh: Set<string>
  reload: () => void
  /** put a changed view in place right away, ahead of the hub's answer */
  patch: (f: (v: HoursView) => HoursView) => void
}
export const Ctx = createContext<HoursCtx>(null as unknown as HoursCtx)
export const useHours = () => useContext(Ctx)

export const tzHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone
export function draftOf(e: HoursEntry): Draft {
  const l = lay(e)
  return {
    id: e.id, series: e.series, said: e.title, title: e.title, day: l.from, endDay: l.allDay ? l.to : ymd(l.end), startMin: l.startMin, endMin: l.allDay ? 1440 : minutesOf(l.end), allDay: l.allDay,
    calendar: e.calendar, repeat: e.repeat ?? null, remind: e.remind?.length ? e.remind[0] : -1, location: e.location ?? '', notes: e.notes ?? '', shared: e.shared ?? [], color: e.color, touched: true,
  }
}
export function inputOf(d: Draft): HoursEntryInput {
  const allDay = d.allDay
  const endDay = d.endDay < d.day ? d.day : d.endDay
  let start: string, end: string
  if (allDay) { start = d.day; end = addDays(endDay, 1) }
  else {
    const a = at(d.day, d.startMin)
    let b = at(endDay, d.endMin)
    if (b.getTime() <= a.getTime()) b = endDay === d.day && d.endMin < d.startMin ? at(addDays(d.day, 1), d.endMin) : new Date(a.getTime() + 30 * 60000)
    start = a.toISOString(); end = b.toISOString()
  }
  return { calendar: d.calendar, title: d.title.trim() || 'Untitled', start, end, allDay, tz: tzHere(), location: d.location.trim() || null, notes: d.notes.trim() || null, color: d.color ?? null, repeat: d.repeat, remind: d.remind >= 0 ? [d.remind] : [], shared: d.shared }
}
/** The draft as an entry, so the views can draw it while it is being written. */
export function ghostOf(d: Draft, color: string): HoursEntry {
  const i = inputOf(d)
  return { id: d.id ?? '~draft', calendar: d.calendar, source: 'miracle', title: d.title || 'New entry', start: i.start!, end: i.end!, allDay: d.allDay, color, mine: true, canEdit: true }
}

export const REPEATS: { key: string; label: string; make: (day: string) => HoursRepeat | null }[] = [
  { key: 'none', label: 'Does not repeat', make: () => null },
  { key: 'daily', label: 'Every day', make: () => ({ freq: 'daily' }) },
  { key: 'weekly', label: 'Every week', make: () => ({ freq: 'weekly' }) },
  { key: 'weekly2', label: 'Every two weeks', make: () => ({ freq: 'weekly', interval: 2 }) },
  { key: 'weekdays', label: 'Every weekday', make: () => ({ freq: 'weekly', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }) },
  { key: 'monthly', label: 'Every month', make: () => ({ freq: 'monthly' }) },
  { key: 'yearly', label: 'Every year', make: () => ({ freq: 'yearly' }) },
]
export const repeatKey = (r: HoursRepeat | null | undefined): string => !r ? 'none' : r.freq === 'weekly' ? (r.byDay?.length === 5 ? 'weekdays' : (r.interval ?? 1) === 2 ? 'weekly2' : 'weekly') : r.freq
export const repeatSay = (r: HoursRepeat | null | undefined): string => {
  if (!r) return ''
  const n = r.interval ?? 1
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq]
  const days = r.byDay?.length === 5 && !r.byDay.includes('SA') && !r.byDay.includes('SU') ? ' on weekdays' : r.byDay?.length ? ' on ' + r.byDay.map((d) => ({ MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' }[d])).join(', ') : ''
  return `Repeats every ${n > 1 ? n + ' ' + unit + 's' : unit}${days}${r.until ? ` until ${r.until}` : ''}`
}
export const REMINDS: [number, string][] = [[-1, 'No reminder'], [0, 'At the start'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [1440, '1 day before']]

// ── watches (shift patterns) ────────────────────────────────────────────────
export interface OnWatch { w: HoursWatch; changed: boolean; note?: string }
/** The shifts that start on this day, among the watches the person has switched on. */
export const watchesOn = (watches: HoursWatch[], day: string): OnWatch[] =>
  watches.filter((w) => w.visible).map((w) => ({ w, ...watchDay(w, day) })).filter((x) => x.on)
export const startMinOf = (w: HoursWatch) => { const [h, m] = w.startTime.split(':').map(Number); return (h || 0) * 60 + (m || 0) }
/** The letter or word that stands for a watch in a small square: "B shift" → "B". */
export const watchMark = (w: HoursWatch) => (w.name.match(/\b([A-Z0-9])\b/)?.[1] ?? w.name.trim()[0] ?? '•').toUpperCase()
/** Where someone stands with their shift right now: at work until when, or off until which day. */
export function watchNow(w: HoursWatch, now = new Date()): { on: boolean; until?: Date; next?: string } {
  const t = today(), start = startMinOf(w)
  for (const d of [addDays(t, -Math.ceil(w.hours / 24)), addDays(t, -1), t]) {
    if (!watchDay(w, d).on) continue
    const a = at(d, start), b = new Date(a.getTime() + w.hours * 3600000)
    if (now >= a && now < b) return { on: true, until: b }
  }
  for (let n = dayNumber(t), end = n + 60; n <= end; n++) {
    const d = addDays(t, n - dayNumber(t))
    if (watchDay(w, d).on && at(d, start) > now) return { on: false, next: d }
  }
  return { on: false }
}

// ── dragging with a mouse ───────────────────────────────────────────────────
/** Follow the pointer from a press: nothing happens until it has moved a little, so a click stays a click. */
export function drag(e: React.PointerEvent, h: { start?: () => void; move: (ev: PointerEvent) => void; end: (ev: PointerEvent, moved: boolean) => void }) {
  if (e.button !== 0) return
  const x0 = e.clientX, y0 = e.clientY
  let moved = false
  const mv = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
    if (!moved) { moved = true; h.start?.(); document.body.classList.add('hrs-dragging') }
    h.move(ev)
  }
  const up = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
    document.body.classList.remove('hrs-dragging')
    h.end(ev, moved)
  }
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
}
/** The calendar day under a point of the screen, if there is one. */
export const dayAt = (x: number, y: number): string | undefined => (document.elementFromPoint(x, y)?.closest('[data-day]') as HTMLElement | null)?.dataset.day
/** Entries grouped by each day they touch. */
export function byDay(laid: Laid[]): Map<string, Laid[]> {
  const m = new Map<string, Laid[]>()
  for (const l of laid) for (let n = dayNumber(l.from), end = Math.min(dayNumber(l.to), n + 400); n <= end; n++) { const d = addDays(l.from, n - dayNumber(l.from)); const a = m.get(d); if (a) a.push(l); else m.set(d, [l]) }
  return m
}
