// The calendar's part of the picture shown when no hub is behind the page: a household's month, invented, and kept
// in this tab. It answers the same routes the hub does, so the page cannot tell the difference.
import type * as T from '../../shared/types'
import { addDays, dayNumber } from '../../shared/hours'

type H = (m: RegExpMatchArray, body: any, url: URL) => unknown
const p2 = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
const dateOf = (day: string) => new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10))
const t0 = ymd(new Date())
const at = (day: string, h: number, m = 0) => { const d = dateOf(day); d.setHours(h, m); return d.toISOString() }
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })

const cals: T.HoursCalendar[] = [
  { id: 'cal_mine', source: 'miracle', name: 'Private', color: '#5b6ee8', visible: true, canEdit: true, mine: true, owner: 'ash', ownerName: 'Ash', primary: true, shared: [] },
  { id: 'cal_us', source: 'miracle', name: 'The two of us', color: '#d85fa8', visible: true, canEdit: true, mine: true, owner: 'ash', ownerName: 'Ash', shared: [{ with: 'wren', can: 'edit' }] },
  { id: 'g.a1.ZmFtaWx5', source: 'google', name: 'Family', color: '#3fb27f', visible: true, canEdit: true, mine: true, owner: 'ash', account: 'ash@example.com', googleRole: 'owner', googleShared: [{ email: 'wren@example.com', role: 'writer' }] },
  { id: 'g.a1.d29yaw', source: 'google', name: 'Wren · work', color: '#f08c3a', visible: true, canEdit: false, mine: true, owner: 'ash', account: 'ash@example.com', googleRole: 'reader' },
  { id: 'f.h1', source: 'feed', name: 'Holidays', color: '#8a94a6', visible: true, canEdit: false, mine: true, owner: 'ash', syncedAt: new Date().toISOString() },
]
const watches: T.HoursWatch[] = [
  { id: 'w_b', owner: 'ash', ownerName: 'Ash', name: 'B shift', color: '#e5484d', anchor: '2026-12-18', cycle: [1, 3], startTime: '07:00', hours: 24, days: [], shared: ['wren'], visible: true, mine: true },
]
const people = [{ username: 'wren', name: 'Wren', color: 'ember' }]
let n = 1
const entries: T.HoursEntry[] = []
function add(calendar: string, title: string, day: number, more: Partial<T.HoursEntry> & { h?: number; m?: number; len?: number; days?: number } = {}): T.HoursEntry {
  const cal = cals.find((c) => c.id === calendar)!
  const { h, m = 0, len = 60, days, ...rest } = more
  const d = addDays(t0, day)
  const allDay = h === undefined
  const e: T.HoursEntry = {
    id: (cal.source === 'miracle' ? 'ent_' : cal.id + '.') + n++, calendar, source: cal.source, title, allDay,
    start: allDay ? d : at(d, h!, m), end: allDay ? addDays(d, days ?? 1) : new Date(new Date(at(d, h!, m)).getTime() + len * 60000).toISOString(),
    mine: cal.source !== 'miracle' || true, canEdit: cal.canEdit, owner: cal.source === 'miracle' ? 'ash' : undefined, ownerName: cal.source === 'miracle' ? 'Ash' : undefined, shared: cal.source === 'miracle' ? [] : undefined,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ...rest,
  }
  entries.push(e)
  return e
}
const wd = new Date().getDay()
add('g.a1.ZmFtaWx5', 'Dinner at Rosa’s', 0, { h: 19, len: 90, location: 'Rosa’s Trattoria, 14 Elm St', notes: 'Table for four under Wren.' })
add('g.a1.ZmFtaWx5', 'Farmers market', (6 - wd + 7) % 7, { h: 9, len: 90, repeat: { freq: 'weekly' } })
add('g.a1.ZmFtaWx5', 'Vet: Biscuit’s shots', 2, { h: 15, m: 30, len: 45, location: 'Maple Animal Clinic' })
add('g.a1.ZmFtaWx5', 'Mom & Dad visiting', 5, { days: 3 })
add('g.a1.ZmFtaWx5', 'Movie night', 8, { h: 20, len: 150 })
add('g.a1.ZmFtaWx5', 'Furnace service', -3, { h: 10, len: 60 })
add('g.a1.d29yaw', 'Staff meeting', 1, { h: 9, len: 60 })
add('g.a1.d29yaw', 'Clinic', 1, { h: 13, len: 240 })
add('g.a1.d29yaw', 'Clinic', 2, { h: 8, len: 480 })
add('g.a1.d29yaw', 'Clinic', 3, { h: 8, len: 480 })
add('g.a1.d29yaw', 'On call', 6, { days: 2 })
add('g.a1.d29yaw', 'Conference', 12, { days: 3, location: 'Portland' })
add('g.a1.d29yaw', 'Clinic', -1, { h: 8, len: 480 })
add('cal_mine', 'Gym', 0, { h: 6, m: 30, len: 60, repeat: { freq: 'weekly', interval: 1 } })
add('cal_mine', 'Order anniversary gift', 3, { h: 12, len: 30, notes: 'The ceramic studio on 3rd closes at 5.', remind: [60] })
add('cal_mine', 'Paramedic recert: skills day', 10, { h: 8, len: 480, location: 'Training centre, bay 2', remind: [1440] })
add('cal_mine', 'Truck check', 4, { h: 7, m: 30, len: 30 })
add('cal_us', 'Anniversary', 9, { shared: [], color: '#d85fa8' })
add('cal_us', 'Date night', 1, { h: 19, m: 30, len: 120, location: 'Somewhere new' })
add('cal_us', 'Cabin weekend', 15, { days: 3 })
add('f.h1', 'Christmas Day', dayNumber(`${new Date().getFullYear()}-12-25`) - dayNumber(t0), {})
add('f.h1', 'New Year’s Day', dayNumber(`${new Date().getFullYear() + 1}-01-01`) - dayNumber(t0), {})

/** A weekly/daily/monthly/yearly entry laid out across the asked days. Enough for the picture; the hub does it properly. */
function expand(e: T.HoursEntry, from: string, to: string): T.HoursEntry[] {
  if (!e.repeat) return [e]
  const out: T.HoursEntry[] = []
  const first = e.allDay ? e.start : ymd(new Date(e.start))
  const len = e.allDay ? dayNumber(e.end) - dayNumber(e.start) : new Date(e.end).getTime() - new Date(e.start).getTime()
  const step = e.repeat.interval ?? 1
  for (let d = first < from ? from : first; d < to; d = addDays(d, 1)) {
    const gap = dayNumber(d) - dayNumber(first)
    const a = dateOf(first), b = dateOf(d)
    const hit = e.repeat.freq === 'daily' ? gap % step === 0
      : e.repeat.freq === 'weekly' ? (e.repeat.byDay ? e.repeat.byDay.includes((['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const)[b.getDay()]) : gap % 7 === 0) && Math.floor(gap / 7) % step === 0
      : e.repeat.freq === 'monthly' ? a.getDate() === b.getDate() && ((b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth()) % step === 0
      : a.getDate() === b.getDate() && a.getMonth() === b.getMonth()
    if (!hit || (e.repeat.until && d > e.repeat.until) || gone.has(`${e.id}~${d}`)) continue
    const s = new Date(e.start)
    const start = e.allDay ? d : at(d, s.getHours(), s.getMinutes())
    out.push({ ...e, id: `${e.id}~${d.replace(/-/g, '')}`, series: e.id, start, end: e.allDay ? addDays(d, len) : new Date(new Date(start).getTime() + len).toISOString() })
  }
  return out
}
const gone = new Set<string>()
const seriesOf = (id: string) => id.split('~')[0]
const view = (from: string, to: string): T.HoursView => {
  const shown = new Set(cals.filter((c) => c.visible).map((c) => c.id))
  const list = entries.filter((e) => shown.has(e.calendar)).flatMap((e) => expand(e, addDays(from, -1), addDays(to, 1)))
    .filter((e) => (e.allDay ? e.start < to && e.end > from : ymd(new Date(e.end)) >= from && ymd(new Date(e.start)) < to))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
  return { from, to, calendars: cals, entries: list, watches, google: { configured: true, redirectUri: `${location.origin}/api/hours/google/callback`, accounts: [{ id: 'a1', email: 'ash@example.com', name: 'Ash', state: 'ok', syncedAt: new Date().toISOString() }] }, people, syncing: false }
}

export function installHours(on: (method: string, pattern: string, h: H) => void, log: (type: string, summary: string) => void) {
  const entry = (id: string) => { const e = entries.find((x) => x.id === seriesOf(decodeURIComponent(id))); if (!e) throw fail('Not found', 404); return e }
  const cal = (id: string) => { const c = cals.find((x) => x.id === decodeURIComponent(id)); if (!c) throw fail('Not found', 404); return c }
  const watch = (id: string) => { const w = watches.find((x) => x.id === decodeURIComponent(id)); if (!w) throw fail('Not found', 404); return w }
  const clean = (b: T.HoursEntryInput) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v === null ? undefined : v]))
  on('GET', '/api/hours', (_m, _b, u) => view(u.searchParams.get('from') ?? t0, u.searchParams.get('to') ?? addDays(t0, 31)))
  on('POST', '/api/hours/entries', (_m, b: T.HoursEntryInput) => {
    const c = cal(b.calendar ?? 'cal_mine')
    if (!c.canEdit) throw fail('This calendar can only be read here.')
    const e: T.HoursEntry = { id: (c.source === 'miracle' ? 'ent_' : c.id + '.') + n++, calendar: c.id, source: c.source, title: b.title ?? 'Untitled', start: b.start!, end: b.end!, allDay: !!b.allDay, mine: true, canEdit: true, owner: 'ash', ownerName: 'Ash', ...clean({ ...b, calendar: c.id }) } as T.HoursEntry
    entries.push(e); log('hours.entry.created', `Ash added ${e.title}.`)
    return e
  })
  on('PATCH', '/api/hours/entries/:id', (m, b: T.HoursEntryInput, u) => {
    const e = entry(m.groups!.id), id = decodeURIComponent(m.groups!.id)
    if (!e.canEdit) throw fail('This calendar can only be read here.')
    if (id.includes('~') && u.searchParams.get('scope') !== 'all') {
      // one occurrence changed: it leaves the series and stands alone
      const day = id.split('~')[1].replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3')
      const one = expand(e, addDays(day, -1), addDays(day, 2)).find((x) => x.id === id) ?? e
      gone.add(`${e.id}~${day}`)
      const solo: T.HoursEntry = { ...one, ...clean(b), id: 'ent_' + n++, repeat: undefined, series: undefined } as T.HoursEntry
      entries.push(solo); log('hours.entry.updated', `Ash changed ${solo.title}.`)
      return solo
    }
    Object.assign(e, clean(b)); if (b.repeat === null) delete e.repeat
    log('hours.entry.updated', `Ash changed ${e.title}.`)
    return e
  })
  on('DELETE', '/api/hours/entries/:id', (m, _b, u) => {
    const e = entry(m.groups!.id), id = decodeURIComponent(m.groups!.id)
    if (id.includes('~') && u.searchParams.get('scope') !== 'all') gone.add(`${e.id}~${id.split('~')[1].replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3')}`)
    else entries.splice(entries.indexOf(e), 1)
    log('hours.entry.removed', `Ash removed ${e.title}.`)
    return { ok: true }
  })
  on('POST', '/api/hours/calendars', (_m, b) => { const c: T.HoursCalendar = { id: 'cal_' + n++, source: 'miracle', name: b.name, color: b.color ?? '#3b9be8', visible: true, canEdit: true, mine: true, owner: 'ash', ownerName: 'Ash', shared: b.shared ?? [], description: b.description }; cals.push(c); log('hours.calendar.created', `Ash made the calendar ${c.name}.`); return c })
  on('PATCH', '/api/hours/calendars/:id', (m, b) => { const c = cal(m.groups!.id); Object.assign(c, b); log('hours.calendar.updated', `Ash changed ${c.name}.`); return c })
  on('DELETE', '/api/hours/calendars/:id', (m) => { const c = cal(m.groups!.id); if (c.primary) throw fail('Your own calendar stays.'); cals.splice(cals.indexOf(c), 1); for (let i = entries.length - 1; i >= 0; i--) if (entries[i].calendar === c.id) entries.splice(i, 1); log('hours.calendar.removed', `Ash removed ${c.name}.`); return { ok: true } })
  on('POST', '/api/hours/watches', (_m, b: T.HoursWatchInput) => { const w: T.HoursWatch = { id: 'w_' + n++, owner: 'ash', ownerName: 'Ash', name: b.name!, color: b.color ?? '#e5484d', anchor: b.anchor!, cycle: b.cycle!, startTime: b.startTime ?? '07:00', hours: b.hours ?? 24, days: [], shared: b.shared ?? [], visible: true, mine: true }; watches.push(w); log('hours.watch.created', `Ash added ${w.name}.`); return w })
  on('PATCH', '/api/hours/watches/:id', (m, b) => { const w = watch(m.groups!.id); Object.assign(w, b); log('hours.watch.updated', `Ash changed ${w.name}.`); return w })
  on('DELETE', '/api/hours/watches/:id', (m) => { const w = watch(m.groups!.id); watches.splice(watches.indexOf(w), 1); log('hours.watch.removed', `Ash removed ${w.name}.`); return { ok: true } })
  on('PUT', '/api/hours/watches/:id/days/:date', (m, b) => { const w = watch(m.groups!.id); w.days = [...w.days.filter((d) => d.date !== m.groups!.date), { date: m.groups!.date, kind: b.kind, note: b.note }]; log('hours.watch.updated', `Ash changed a day of ${w.name}.`); return w })
  on('DELETE', '/api/hours/watches/:id/days/:date', (m) => { const w = watch(m.groups!.id); w.days = w.days.filter((d) => d.date !== m.groups!.date); log('hours.watch.updated', `Ash changed a day of ${w.name}.`); return w })
  on('POST', '/api/hours/feeds', (_m, b) => { const c: T.HoursCalendar = { id: 'f.' + n++, source: 'feed', name: b.name || 'Subscribed calendar', color: b.color ?? '#2aa7a1', visible: true, canEdit: false, mine: true, owner: 'ash', syncedAt: new Date().toISOString() }; cals.push(c); log('hours.feed.added', `Ash subscribed to ${c.name}.`); return c })
  on('DELETE', '/api/hours/feeds/:id', (m) => { const c = cal(m.groups!.id); cals.splice(cals.indexOf(c), 1); log('hours.feed.removed', `Ash stopped following ${c.name}.`); return { ok: true } })
  on('POST', '/api/hours/google/calendars', (_m, b) => { const c: T.HoursCalendar = { id: 'g.a1.' + n++, source: 'google', name: b.name, color: b.color ?? '#3b9be8', visible: true, canEdit: true, mine: true, owner: 'ash', account: 'ash@example.com', googleRole: 'owner', googleShared: b.shareWith ?? [] }; cals.push(c); log('hours.calendar.created', `Ash made the Google calendar ${c.name}.`); return c })
  on('DELETE', '/api/hours/google/accounts/:id', () => { for (let i = cals.length - 1; i >= 0; i--) if (cals[i].source === 'google') cals.splice(i, 1); log('hours.google.disconnected', 'Ash disconnected a Google account.'); return { ok: true } })
  on('POST', '/api/hours/sync', () => ({ changed: false }))
}
