// Miracle's own calendars and entries: tables, who sees what, and every write with its Scroll line.
import type { Actor, HoursCalendar, HoursEntry, HoursEntryInput, HoursRepeat, HoursShare } from '../../shared/types.ts'
import { addDays } from '../../shared/hours.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { type Access, audience, best, canWrite, dropped, low, type People, type Person, same } from './access.ts'
import { expand, HUB_TZ, isDate, occurrenceOn, parseInstant, type Range, type Series, touches, validZone, wallClock } from './repeat.ts'

export const MIGRATION = `
  CREATE TABLE hours_calendars (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, color TEXT NOT NULL,
    description TEXT, is_primary INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX hours_calendars_owner ON hours_calendars(owner);
  CREATE TABLE hours_calendar_shares (
    calendar TEXT NOT NULL REFERENCES hours_calendars(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE, can TEXT NOT NULL, PRIMARY KEY (calendar, username));
  CREATE INDEX hours_calendar_shares_user ON hours_calendar_shares(username);
  CREATE TABLE hours_entries (
    id TEXT PRIMARY KEY, calendar TEXT NOT NULL REFERENCES hours_calendars(id) ON DELETE CASCADE,
    owner TEXT NOT NULL COLLATE NOCASE, title TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0, tz TEXT, location TEXT, notes TEXT, color TEXT,
    repeat TEXT, remind TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX hours_entries_calendar ON hours_entries(calendar);
  CREATE INDEX hours_entries_when ON hours_entries(start, end);
  CREATE TABLE hours_entry_shares (
    entry TEXT NOT NULL REFERENCES hours_entries(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE, can TEXT NOT NULL, PRIMARY KEY (entry, username));
  CREATE INDEX hours_entry_shares_user ON hours_entry_shares(username);
  -- one occurrence of a repeating entry that was changed (data: the fields that differ) or cancelled
  CREATE TABLE hours_changes (
    series TEXT NOT NULL REFERENCES hours_entries(id) ON DELETE CASCADE, day TEXT NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0, data TEXT, PRIMARY KEY (series, day));
  -- each person's own colour and switch for any calendar or watch id, from any source
  CREATE TABLE hours_prefs (
    username TEXT NOT NULL COLLATE NOCASE, id TEXT NOT NULL, color TEXT, visible INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (username, id));`

const PALETTE = ['#7c6cf2', '#e0795b', '#3fa796', '#d9a441', '#5b8def', '#c45c9a', '#6aa84f', '#8d6e63']
export const pickColor = (n: number) => PALETTE[Math.abs(n) % PALETTE.length]
const COLOR = /^#[0-9a-f]{6}$/i
/** Entries seen only through their own share appear under one calendar per owner of the calendar they live in. */
export const VIA = 'with_'

interface CalRow { id: string; owner: string; name: string; color: string; description: string | null; is_primary: number; created_at: string; updated_at: string }
interface EntryRow {
  id: string; calendar: string; owner: string; title: string; start: string; end: string; all_day: number; tz: string | null
  location: string | null; notes: string | null; color: string | null; repeat: string | null; remind: string | null
  created_at: string; updated_at: string
  cal_owner: string; cal_can: string | null; entry_can: string | null
}
interface Fields {
  title: string; start: string; end: string; allDay: boolean; tz: string
  location: string | null; notes: string | null; color: string | null; repeat: HoursRepeat | null; remind: number[]
}
type Change = Partial<Pick<Fields, 'title' | 'start' | 'end' | 'allDay' | 'location' | 'notes' | 'color' | 'remind'>>

const parse = <T>(s: string | null, fallback: T): T => { try { return s ? JSON.parse(s) : fallback } catch { return fallback } }
const str = (v: unknown, max: number, what: string): string | null => {
  if (v == null) return null
  if (typeof v !== 'string') throw new ToolError(`${what} is text.`)
  const t = v.trim()
  if (t.length > max) throw new ToolError(`${what} is at most ${max} characters.`)
  return t || null
}

/** "on Friday, December 24 at 7 PM", in the entry's own zone. */
export function whenText(start: string, allDay: boolean, tz: string): string {
  if (allDay) {
    return 'on ' + new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(start + 'T12:00:00Z'))
  }
  const d = new Date(start)
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(d)
  const mins = wallClock(d.getTime(), tz).secs % 3600 >= 60
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', ...(mins ? { minute: '2-digit' } : {}), hour12: true }).format(d)
  return `on ${day} at ${time}`
}

/** Validate a repeat rule; null clears it. */
function cleanRepeat(r: unknown): HoursRepeat | null {
  if (r == null) return null
  if (typeof r !== 'object') throw new ToolError('`repeat` is {freq, interval?, byDay?, until?, count?}.')
  const x = r as Record<string, unknown>
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(String(x.freq))) throw new ToolError('A repeat is daily, weekly, monthly or yearly.')
  const out: HoursRepeat = { freq: x.freq as HoursRepeat['freq'] }
  if (x.interval != null) {
    const n = Number(x.interval)
    if (!Number.isInteger(n) || n < 1 || n > 999) throw new ToolError('Repeat every 1 to 999.')
    if (n > 1) out.interval = n
  }
  if (x.byDay != null) {
    const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
    if (!Array.isArray(x.byDay) || x.byDay.some((d) => !days.includes(String(d)))) throw new ToolError('Weekdays are MO, TU, WE, TH, FR, SA, SU.')
    if (out.freq !== 'weekly' && x.byDay.length) throw new ToolError('Weekdays go with a weekly repeat.')
    if (x.byDay.length) out.byDay = days.filter((d) => (x.byDay as string[]).includes(d)) as HoursRepeat['byDay']
  }
  if (x.until != null) { if (!isDate(x.until)) throw new ToolError('`until` is a date, YYYY-MM-DD.'); out.until = x.until }
  if (x.count != null) {
    const n = Number(x.count)
    if (!Number.isInteger(n) || n < 1 || n > 5000) throw new ToolError('A repeat happens 1 to 5000 times.')
    out.count = n
  }
  return out
}

function cleanRemind(v: unknown): number[] {
  if (v == null) return []
  if (!Array.isArray(v)) throw new ToolError('`remind` is a list of minutes before the start.')
  const out = [...new Set(v.map(Number))]
  if (out.some((n) => !Number.isInteger(n) || n < 0 || n > 40_320)) throw new ToolError('A reminder is 0 to 40320 minutes (four weeks) before.')
  if (out.length > 5) throw new ToolError('At most five reminders.')
  return out.sort((a, b) => a - b)
}

/** Apply what was sent to what there is (or to nothing, for a new entry). Every field is checked here. */
function applyInput(base: Fields | null, input: HoursEntryInput): Fields {
  const tz = input.tz != null ? String(input.tz) : base?.tz ?? HUB_TZ
  if (!validZone(tz)) throw new ToolError(`${tz.slice(0, 60)} is not a time zone I know.`)
  const title = input.title !== undefined ? str(input.title, 300, 'A title') : base?.title ?? null
  if (!title) throw new ToolError('An entry needs a title.')
  const sentStart = input.start !== undefined, sentEnd = input.end !== undefined
  if (!base && (!sentStart || !sentEnd)) throw new ToolError('An entry needs a start and an end.')
  const rawStart = sentStart ? String(input.start) : base!.start
  const allDay = input.allDay != null ? !!input.allDay : sentStart ? isDate(rawStart) : base!.allDay
  let start: string, end: string
  if (allDay) {
    const asDay = (s: string, isEnd: boolean) => {
      if (isDate(s)) return s
      const ms = parseInstant(s, tz)
      if (ms == null) throw new ToolError('An all-day entry starts and ends on a date, YYYY-MM-DD.')
      return wallClock(isEnd ? ms - 1 : ms, tz).date
    }
    start = asDay(rawStart, false)
    if (sentEnd) end = asDay(String(input.end), true)
    else if (base?.allDay) end = addDays(start, Math.max(1, dayDiff(base.start, base.end)))
    else end = base ? addDays(asDay(base.end, true), 1) : addDays(start, 1)
    if (sentEnd && !isDate(String(input.end))) end = addDays(end, 1) // an instant end means "through that day"
    if (end <= start) throw new ToolError('The end comes after the start.')
  } else {
    if (isDate(rawStart) || (sentEnd && isDate(String(input.end)))) throw new ToolError('A timed entry needs a start and an end time.')
    const a = parseInstant(rawStart, tz)
    if (a == null) throw new ToolError('The start is not a time I can read (use 2026-12-24T19:00, with or without an offset).')
    let b: number | null
    if (sentEnd) b = parseInstant(String(input.end), tz)
    else if (base && !base.allDay) b = a + (Date.parse(base.end) - Date.parse(base.start))
    else b = a + 3600_000
    if (b == null) throw new ToolError('The end is not a time I can read.')
    if (b < a) throw new ToolError('The end comes after the start.')
    if (b - a > 366 * 86_400_000) throw new ToolError('An entry lasts at most a year.')
    start = new Date(a).toISOString(); end = new Date(b).toISOString()
  }
  const color = input.color !== undefined ? input.color : base?.color ?? null
  if (color != null && !COLOR.test(String(color))) throw new ToolError('A colour is #rrggbb.')
  return {
    title, start, end, allDay, tz,
    location: input.location !== undefined ? str(input.location, 500, 'A place') : base?.location ?? null,
    notes: input.notes !== undefined ? str(input.notes, 20_000, 'Notes') : base?.notes ?? null,
    color: color ? String(color).toLowerCase() : null,
    repeat: input.repeat !== undefined ? cleanRepeat(input.repeat) : base?.repeat ?? null,
    remind: input.remind !== undefined ? cleanRemind(input.remind) : base?.remind ?? [],
  }
}
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000)

export function makeStore(core: Core, people: People) {
  const db = core.db
  const fields = (r: EntryRow): Fields => ({
    title: r.title, start: r.start, end: r.end, allDay: !!r.all_day, tz: r.tz ?? HUB_TZ,
    location: r.location, notes: r.notes, color: r.color, repeat: parse<HoursRepeat | null>(r.repeat, null), remind: parse<number[]>(r.remind, []),
  })
  const sharesOf = (table: 'hours_calendar_shares' | 'hours_entry_shares', id: string): HoursShare[] =>
    (db.prepare(`SELECT username, can FROM ${table} WHERE ${table === 'hours_entry_shares' ? 'entry' : 'calendar'} = ? ORDER BY username`).all(id) as any[])
      .map((s) => ({ with: s.username, can: s.can === 'edit' ? 'edit' : 'view' }))
  function setShares(table: 'hours_calendar_shares' | 'hours_entry_shares', id: string, list: HoursShare[]) {
    const col = table === 'hours_entry_shares' ? 'entry' : 'calendar'
    db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(id)
    const ins = db.prepare(`INSERT INTO ${table} (${col}, username, can) VALUES (?, ?, ?)`)
    for (const s of list) ins.run(id, s.with, s.can)
  }
  const sameShares = (a: HoursShare[], b: HoursShare[]) =>
    a.length === b.length && a.every((s) => b.some((t) => same(s.with, t.with) && s.can === t.can))

  // ── prefs ────────────────────────────────────────────────────────────────
  function prefs(username: string): Map<string, { color?: string; visible: boolean }> {
    return new Map((db.prepare('SELECT id, color, visible FROM hours_prefs WHERE username = ?').all(username) as any[])
      .map((r) => [r.id, { ...(r.color ? { color: r.color } : {}), visible: !!r.visible }]))
  }
  function setPref(username: string, id: string, p: { color?: unknown; visible?: unknown }) {
    if (p.color !== undefined && p.color !== null && !COLOR.test(String(p.color))) throw new ToolError('A colour is #rrggbb.')
    const cur = prefs(username).get(id)
    const color = p.color !== undefined ? (p.color ? String(p.color).toLowerCase() : null) : cur?.color ?? null
    const visible = p.visible !== undefined ? !!p.visible : cur?.visible ?? true
    db.prepare('INSERT INTO hours_prefs (username, id, color, visible) VALUES (?, ?, ?, ?) ON CONFLICT(username, id) DO UPDATE SET color = excluded.color, visible = excluded.visible')
      .run(username, id, color, visible ? 1 : 0)
  }

  // ── calendars ────────────────────────────────────────────────────────────
  const calRow = (id: string) => db.prepare('SELECT * FROM hours_calendars WHERE id = ?').get(id) as CalRow | undefined
  function calAccess(c: CalRow, username: string): Access | undefined {
    if (same(c.owner, username)) return 'owner'
    const s = db.prepare('SELECT can FROM hours_calendar_shares WHERE calendar = ? AND username = ?').get(c.id, username) as any
    return s ? (s.can === 'edit' ? 'edit' : 'view') : undefined
  }
  const calAudience = (c: CalRow) => audience([c.owner], sharesOf('hours_calendar_shares', c.id).map((s) => s.with))

  function toCalendar(c: CalRow, viewer: Person, access: Access): HoursCalendar {
    const mine = access === 'owner'
    return {
      id: c.id, source: 'miracle', name: c.name, color: c.color, visible: true,
      canEdit: canWrite(access) && viewer.role !== 'viewer', mine, owner: c.owner, ownerName: people.nameOf(c.owner),
      ...(mine ? { shared: sharesOf('hours_calendar_shares', c.id) } : {}),
      ...(c.is_primary ? { primary: true } : {}),
      ...(c.description ? { description: c.description } : {}),
    }
  }
  function viaCalendar(calOwner: string): HoursCalendar {
    const u = people.byName(calOwner)
    return {
      id: VIA + calOwner, source: 'miracle', name: `Shared by ${u?.name ?? calOwner}`, color: pickColor(low(calOwner).length),
      visible: true, canEdit: false, mine: false, owner: u?.username ?? calOwner, ownerName: u?.name ?? calOwner,
    }
  }

  /** This person's Miracle calendars: their own, those shared with them, and one per person whose entries they see alone. */
  function calendars(viewer: Person): HoursCalendar[] {
    const u = viewer.username
    const own = db.prepare('SELECT * FROM hours_calendars WHERE owner = ? ORDER BY is_primary DESC, created_at').all(u) as unknown as CalRow[]
    const shared = db.prepare('SELECT c.*, s.can FROM hours_calendars c JOIN hours_calendar_shares s ON s.calendar = c.id WHERE s.username = ? ORDER BY c.created_at').all(u) as any[]
    const via = db.prepare(`SELECT DISTINCT c.owner FROM hours_entries e JOIN hours_calendars c ON c.id = e.calendar
      WHERE c.owner <> :u AND NOT EXISTS (SELECT 1 FROM hours_calendar_shares s WHERE s.calendar = c.id AND s.username = :u)
        AND (e.owner = :u OR EXISTS (SELECT 1 FROM hours_entry_shares x WHERE x.entry = e.id AND x.username = :u))`).all({ u }) as any[]
    return [
      ...own.map((c) => toCalendar(c, viewer, 'owner')),
      ...shared.map((c) => toCalendar(c, viewer, c.can === 'edit' ? 'edit' : 'view')),
      ...via.map((r) => viaCalendar(r.owner)),
    ]
  }

  /** A calendar this person can see, or 404. */
  function calendar(id: string, viewer: Person): { row: CalRow; access: Access } {
    const row = calRow(id)
    const access = row && calAccess(row, viewer.username)
    if (!row || !access) throw new ToolError('No such calendar.', 404)
    return { row, access }
  }

  function ensurePrimary(viewer: Person): CalRow {
    const have = db.prepare('SELECT * FROM hours_calendars WHERE owner = ? AND is_primary = 1').get(viewer.username) as CalRow | undefined
    if (have) return have
    const id = core.uid('cal'), at = core.now()
    db.prepare('INSERT INTO hours_calendars (id, owner, name, color, description, is_primary, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)')
      .run(id, viewer.username, 'Private', PALETTE[0], at, at)
    core.scroll.append({ type: 'hours.calendar.created', actor: actorOf(viewer), summary: `${viewer.name}'s Private calendar was made.`, data: { id, audience: [viewer.username] } })
    return calRow(id)!
  }

  function createCalendar(actor: Actor, input: Record<string, unknown>): HoursCalendar {
    const me = people.writer(actor)
    const name = str(input.name, 120, 'A name')
    if (!name) throw new ToolError('A calendar needs a name.')
    if (input.color != null && !COLOR.test(String(input.color))) throw new ToolError('A colour is #rrggbb.')
    const shared = people.cleanShares(input.shared, me.username)
    const count = (db.prepare('SELECT COUNT(*) n FROM hours_calendars WHERE owner = ?').get(me.username) as any).n
    const id = core.uid('cal'), at = core.now()
    core.tx(() => {
      db.prepare('INSERT INTO hours_calendars (id, owner, name, color, description, is_primary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, me.username, name, input.color ? String(input.color).toLowerCase() : pickColor(count), str(input.description, 2000, 'A description'), count ? 0 : 1, at, at)
      setShares('hours_calendar_shares', id, shared)
    })
    const row = calRow(id)!
    core.scroll.append({ type: 'hours.calendar.created', actor, summary: `${me.name} made the calendar ${name}.`, data: { id, audience: calAudience(row) } })
    return toCalendar(row, me, 'owner')
  }

  /** name, description and shared: the owner's. colour and visible are each viewer's own and handled by the caller. */
  function updateCalendar(actor: Actor, id: string, input: Record<string, unknown>): void {
    const me = people.writer(actor)
    const { row, access } = calendar(id, me)
    const touchesOwn = ['name', 'description', 'shared'].some((k) => input[k] !== undefined)
    if (!touchesOwn) return
    if (access !== 'owner') throw new ToolError('Only the person who made this calendar can rename or share it.', 403)
    const before = calAudience(row)
    const name = input.name !== undefined ? str(input.name, 120, 'A name') : row.name
    if (!name) throw new ToolError('A calendar needs a name.')
    const description = input.description !== undefined ? str(input.description, 2000, 'A description') : row.description
    core.tx(() => {
      db.prepare('UPDATE hours_calendars SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(name, description, core.now(), id)
      if (input.shared !== undefined) setShares('hours_calendar_shares', id, people.cleanShares(input.shared, row.owner))
    })
    const after = calAudience(calRow(id)!)
    core.scroll.append({ type: 'hours.calendar.updated', actor, summary: `${me.name} changed the calendar ${name}.`, data: { id, audience: after } })
    const gone = dropped(before, after)
    if (gone.length) core.scroll.append({ type: 'hours.calendar.removed', actor, summary: `${me.name} stopped sharing the calendar ${row.name} with you.`, data: { id, audience: gone } })
  }

  function removeCalendar(actor: Actor, id: string): void {
    const me = people.writer(actor)
    const { row, access } = calendar(id, me)
    if (access !== 'owner') throw new ToolError('Only the person who made this calendar can remove it.', 403)
    if (row.is_primary) throw new ToolError('Your first calendar is where new entries go, so it stays. Rename it instead.')
    const who = calAudience(row)
    // People who saw an entry of it only through that entry's own share hear of it without the calendar's name.
    const alone = (db.prepare('SELECT DISTINCT x.username u FROM hours_entry_shares x JOIN hours_entries e ON e.id = x.entry WHERE e.calendar = ?').all(id) as any[]).map((r) => r.u)
    const entryOwners = (db.prepare('SELECT DISTINCT owner u FROM hours_entries WHERE calendar = ?').all(id) as any[]).map((r) => r.u)
    core.tx(() => {
      db.prepare('DELETE FROM hours_calendars WHERE id = ?').run(id)
      db.prepare('DELETE FROM hours_prefs WHERE id = ?').run(id)
    })
    core.scroll.append({ type: 'hours.calendar.removed', actor, summary: `${me.name} removed the calendar ${row.name}.`, data: { id, audience: who } })
    const extra = dropped(audience(alone, entryOwners), who)
    if (extra.length) core.scroll.append({ type: 'hours.entry.removed', actor, summary: `${me.name} removed some entries that were shared with you.`, data: { calendar: id, audience: extra } })
  }

  // ── entries ──────────────────────────────────────────────────────────────
  const SEEN = `SELECT e.*, c.owner AS cal_owner,
      (SELECT can FROM hours_calendar_shares s WHERE s.calendar = e.calendar AND s.username = :u) AS cal_can,
      (SELECT can FROM hours_entry_shares x WHERE x.entry = e.id AND x.username = :u) AS entry_can
    FROM hours_entries e JOIN hours_calendars c ON c.id = e.calendar`
  const VISIBLE = '(c.owner = :u OR e.owner = :u OR cal_can IS NOT NULL OR entry_can IS NOT NULL)'
  const entryAccess = (r: EntryRow, u: string): Access | undefined =>
    same(r.owner, u) || same(r.cal_owner, u) ? 'owner' : best(r.cal_can as Access | null, r.entry_can as Access | null)
  const seenRow = (id: string, u: string) => db.prepare(`${SEEN} WHERE e.id = :id AND ${VISIBLE}`).get({ u, id }) as EntryRow | undefined
  /** Everyone who can see an entry: its writer, its calendar's owner and people, and its own people. */
  const entryAudience = (r: { id: string; owner: string; calendar: string }) => {
    const c = calRow(r.calendar)
    return audience([r.owner], c ? calAudience(c) : [], sharesOf('hours_entry_shares', r.id).map((s) => s.with))
  }

  function toEntry(r: EntryRow, viewer: Person, f: Fields = fields(r), occ?: { day: string }): HoursEntry {
    const access = entryAccess(r, viewer.username)!
    const mine = same(r.owner, viewer.username)
    const seesCalendar = same(r.cal_owner, viewer.username) || !!r.cal_can
    return {
      id: occ ? `${r.id}~${occ.day}` : r.id,
      calendar: seesCalendar ? r.calendar : VIA + r.cal_owner,
      source: 'miracle', title: f.title, start: f.start, end: f.end, allDay: f.allDay,
      ...(f.allDay ? {} : { tz: f.tz }),
      ...(f.location ? { location: f.location } : {}),
      ...(f.notes ? { notes: f.notes } : {}),
      ...(f.color ? { color: f.color } : {}),
      ...(f.repeat ? { repeat: f.repeat } : {}),
      ...(occ ? { series: r.id } : {}),
      ...(f.remind.length ? { remind: f.remind } : {}),
      owner: r.owner, ownerName: people.nameOf(r.owner),
      // Who else an entry is shared with is its writer's business alone.
      ...(mine ? { shared: sharesOf('hours_entry_shares', r.id) } : {}),
      mine, canEdit: canWrite(access) && viewer.role !== 'viewer', createdAt: r.created_at, updatedAt: r.updated_at,
    }
  }

  const changesOf = (series: string) => new Map((db.prepare('SELECT day, cancelled, data FROM hours_changes WHERE series = ?').all(series) as any[])
    .map((c) => [String(c.day), { cancelled: !!c.cancelled, data: parse<Change>(c.data, {}) }]))
  const seriesOf = (f: Fields): Series => ({ start: f.start, end: f.end, allDay: f.allDay, tz: f.tz, repeat: f.repeat! })
  const withChange = (f: Fields, start: string, end: string, ch?: { data: Change }): Fields => ({ ...f, start, end, ...(ch?.data ?? {}) })

  /** Every Miracle entry this person can see that touches the range, repeating ones expanded. */
  function entries(viewer: Person, range: Range): HoursEntry[] {
    const lo = addDays(range.fromDay, -2), hi = addDays(range.toDay, 2)
    const rows = db.prepare(`${SEEN} WHERE ${VISIBLE} AND (e.repeat IS NOT NULL OR (e.start < :hi AND e.end >= :lo))`).all({ u: viewer.username, lo, hi }) as unknown as EntryRow[]
    const out: HoursEntry[] = []
    for (const r of rows) {
      const f = fields(r)
      if (!f.repeat) { if (touches(f.start, f.end, f.allDay, range)) out.push(toEntry(r, viewer, f)); continue }
      const changes = changesOf(r.id)
      const seen = new Set<string>()
      for (const o of expand(seriesOf(f), range)) {
        seen.add(o.day)
        const ch = changes.get(o.day)
        if (ch?.cancelled) continue
        const g = withChange(f, o.start, o.end, ch)
        if (touches(g.start, g.end, g.allDay, range)) out.push(toEntry(r, viewer, g, o))
      }
      // An occurrence moved into the range from a day outside it.
      for (const [day, ch] of changes) {
        if (seen.has(day) || ch.cancelled || !ch.data.start) continue
        const g = { ...f, ...ch.data } as Fields
        if (!touches(g.start, g.end, g.allDay, range)) continue
        const o = occurrenceOn(seriesOf(f), day)
        if (o) out.push(toEntry(r, viewer, withChange(f, o.start, o.end, ch), o))
      }
    }
    return out
  }

  /** One entry or occurrence by id, with its row, or 404. */
  function find(id: string, viewer: Person): { row: EntryRow; f: Fields; occ?: { day: string; start: string; end: string }; entry: HoursEntry } {
    const [seriesId, day, extra] = id.split('~')
    const row = extra === undefined ? seenRow(seriesId, viewer.username) : undefined
    if (!row) throw new ToolError('No such entry.', 404)
    const f = fields(row)
    if (day === undefined) return { row, f, entry: toEntry(row, viewer, f) }
    const occ = f.repeat ? occurrenceOn(seriesOf(f), day) : null
    const ch = occ ? changesOf(row.id).get(occ.day) : undefined
    if (!occ || ch?.cancelled) throw new ToolError('No such entry.', 404)
    const g = withChange(f, occ.start, occ.end, ch)
    return { row, f, occ, entry: toEntry(row, viewer, g, occ) }
  }

  const summaryLine = (who: string, verb: string, f: Pick<Fields, 'title' | 'start' | 'allDay' | 'tz'>) => `${who} ${verb} ${f.title} ${whenText(f.start, f.allDay, f.tz)}.`

  function create(actor: Actor, calendarId: string | undefined, input: HoursEntryInput): HoursEntry {
    const me = people.writer(actor)
    const cal = calendarId ? calendar(calendarId, me) : { row: ensurePrimary(me), access: 'owner' as Access }
    if (!canWrite(cal.access)) throw new ToolError('You can see this calendar but not add to it.', 403)
    const f = applyInput(null, input)
    const shared = people.cleanShares(input.shared, me.username)
    const id = core.uid('ent'), at = core.now()
    core.tx(() => {
      db.prepare(`INSERT INTO hours_entries (id, calendar, owner, title, start, end, all_day, tz, location, notes, color, repeat, remind, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, cal.row.id, me.username, f.title, f.start, f.end, f.allDay ? 1 : 0, f.tz, f.location, f.notes, f.color, f.repeat ? JSON.stringify(f.repeat) : null, f.remind.length ? JSON.stringify(f.remind) : null, at, at)
      setShares('hours_entry_shares', id, shared)
    })
    const row = seenRow(id, me.username)!
    core.scroll.append({ type: 'hours.entry.created', actor, summary: summaryLine(me.name, 'added', f), data: { id, calendar: cal.row.id, audience: entryAudience(row) } })
    return toEntry(row, me)
  }

  function update(actor: Actor, id: string, patch: HoursEntryInput, scope: 'one' | 'all'): HoursEntry {
    const me = people.writer(actor)
    const { row, f, occ } = find(id, me)
    if (!canWrite(entryAccess(row, me.username))) throw new ToolError('You can see this entry but not change it.', 403)
    const shares = sharesOf('hours_entry_shares', row.id)
    const newShares = patch.shared !== undefined ? people.cleanShares(patch.shared, row.owner) : shares
    const sharesChange = !sameShares(shares, newShares)
    if (sharesChange && !same(row.owner, me.username)) throw new ToolError('Only the person who wrote this entry can change who it is shared with.', 403)
    const moveTo = patch.calendar !== undefined && patch.calendar !== row.calendar && patch.calendar !== VIA + row.cal_owner ? String(patch.calendar) : undefined
    const repeatChange = patch.repeat !== undefined && JSON.stringify(cleanRepeat(patch.repeat)) !== JSON.stringify(f.repeat)
    if (occ && scope === 'one' && (moveTo || repeatChange)) throw new ToolError('That changes the whole series: send scope=all.')
    let target: CalRow | undefined
    if (moveTo) {
      if (moveTo.startsWith(VIA) || moveTo.startsWith('g.') || moveTo.startsWith('f.')) throw new ToolError('An entry moves only between your Miracle calendars.')
      const t = calendar(moveTo, me)
      if (!canWrite(t.access)) throw new ToolError('You can see that calendar but not add to it.', 403)
      target = t.row
    }
    const before = entryAudience(row)
    const at = core.now()
    let shown: Fields
    core.tx(() => {
      if (occ && scope === 'one') {
        const cur = changesOf(row.id).get(occ.day)
        const base = withChange(f, occ.start, occ.end, cur)
        const g = applyInput({ ...base, repeat: null }, { ...patch, repeat: undefined, calendar: undefined })
        const data: Change = {}
        for (const k of ['title', 'start', 'end', 'allDay', 'location', 'notes', 'color', 'remind'] as const) {
          const was = k === 'start' ? occ.start : k === 'end' ? occ.end : f[k]
          if (JSON.stringify(g[k]) !== JSON.stringify(was)) (data as any)[k] = g[k]
        }
        db.prepare('INSERT INTO hours_changes (series, day, cancelled, data) VALUES (?, ?, 0, ?) ON CONFLICT(series, day) DO UPDATE SET cancelled = 0, data = excluded.data')
          .run(row.id, occ.day, JSON.stringify(data))
        shown = { ...g, repeat: f.repeat }
      } else {
        // From an occurrence, a new start or end moves the whole series by the same amount.
        const p = { ...patch }
        if (occ && (p.start !== undefined || p.end !== undefined)) {
          const shift = (sent: string | undefined, was: string, base: string) => {
            if (sent === undefined) return undefined
            if (f.allDay && isDate(sent)) return addDays(base, dayDiff(was, sent))
            const ms = parseInstant(sent, p.tz ?? f.tz)
            return ms == null || f.allDay ? sent : new Date(Date.parse(base) + ms - Date.parse(was)).toISOString()
          }
          p.start = shift(p.start, occ.start, f.start); p.end = shift(p.end, occ.end, f.end)
        }
        const g = applyInput(f, p)
        db.prepare('UPDATE hours_entries SET calendar = ?, title = ?, start = ?, end = ?, all_day = ?, tz = ?, location = ?, notes = ?, color = ?, repeat = ?, remind = ?, updated_at = ? WHERE id = ?')
          .run(target?.id ?? row.calendar, g.title, g.start, g.end, g.allDay ? 1 : 0, g.tz, g.location, g.notes, g.color, g.repeat ? JSON.stringify(g.repeat) : null, g.remind.length ? JSON.stringify(g.remind) : null, at, row.id)
        // Changed occurrences stay while the series keeps its days; a new rhythm or a new first day starts clean.
        const firstDay = (x: Fields) => (x.allDay ? x.start : wallClock(Date.parse(x.start), x.tz).date)
        if (repeatChange || !g.repeat || firstDay(g) !== firstDay(f) || g.allDay !== f.allDay) db.prepare('DELETE FROM hours_changes WHERE series = ?').run(row.id)
        shown = occ ? withChange(g, ...shiftOcc(occ, f, g)) : g
      }
      if (sharesChange) setShares('hours_entry_shares', row.id, newShares)
      db.prepare('UPDATE hours_entries SET updated_at = ? WHERE id = ?').run(at, row.id)
    })
    const fresh = seenRow(row.id, me.username)!
    const after = entryAudience(fresh)
    core.scroll.append({ type: 'hours.entry.updated', actor, summary: `${me.name} changed ${shown!.title}, now ${whenText(shown!.start, shown!.allDay, shown!.tz)}.`, data: { id: row.id, calendar: fresh.calendar, ...(occ ? { occurrence: id, scope } : {}), audience: after } })
    const gone = dropped(before, after)
    if (gone.length) core.scroll.append({ type: 'hours.entry.removed', actor, summary: `${me.name} stopped sharing ${f.title} with you.`, data: { id: row.id, audience: gone } })
    return occ && scope === 'one' ? find(id, me).entry : occ ? findShifted(fresh, me, occ, f) : toEntry(fresh, me)
  }
  /** Where an occurrence lands after its series moved. */
  function shiftOcc(occ: { start: string; end: string }, f: Fields, g: Fields): [string, string] {
    if (f.allDay || g.allDay) return [g.start, g.end]
    const d = Date.parse(g.start) - Date.parse(f.start)
    return [new Date(Date.parse(occ.start) + d).toISOString(), new Date(Date.parse(occ.start) + d + Date.parse(g.end) - Date.parse(g.start)).toISOString()]
  }
  function findShifted(fresh: EntryRow, me: Person, occ: { day: string }, f: Fields): HoursEntry {
    const g = fields(fresh)
    if (!g.repeat) return toEntry(fresh, me)
    const o = occurrenceOn(seriesOf(g), occ.day)
    return o ? toEntry(fresh, me, withChange(g, o.start, o.end, changesOf(fresh.id).get(o.day)), o) : toEntry(fresh, me)
  }

  function remove(actor: Actor, id: string, scope: 'one' | 'all'): void {
    const me = people.writer(actor)
    const { row, f, occ, entry } = find(id, me)
    if (!canWrite(entryAccess(row, me.username))) throw new ToolError('You can see this entry but not remove it.', 403)
    const who = entryAudience(row)
    if (occ && scope === 'one') {
      db.prepare('INSERT INTO hours_changes (series, day, cancelled, data) VALUES (?, ?, 1, NULL) ON CONFLICT(series, day) DO UPDATE SET cancelled = 1, data = NULL').run(row.id, occ.day)
      db.prepare('UPDATE hours_entries SET updated_at = ? WHERE id = ?').run(core.now(), row.id)
      core.scroll.append({ type: 'hours.entry.removed', actor, summary: `${me.name} called off ${f.title} ${whenText(entry.start, entry.allDay, f.tz)}.`, data: { id: row.id, occurrence: id, scope, audience: who } })
      return
    }
    db.prepare('DELETE FROM hours_entries WHERE id = ?').run(row.id)
    core.scroll.append({ type: 'hours.entry.removed', actor, summary: `${me.name} removed ${f.title}${f.repeat ? ' and every time it repeats' : ''}.`, data: { id: row.id, audience: who } })
  }

  /** For reminders: every entry with a reminder, and who can see it. */
  function remindable(): { row: EntryRow; f: Fields; audience: string[] }[] {
    const rows = db.prepare(`SELECT e.*, c.owner AS cal_owner, NULL AS cal_can, NULL AS entry_can FROM hours_entries e JOIN hours_calendars c ON c.id = e.calendar WHERE e.remind IS NOT NULL`).all() as unknown as EntryRow[]
    return rows.map((r) => ({ row: r, f: fields(r), audience: entryAudience(r) }))
  }
  /** Occurrences of one row in a range, with changes applied and cancelled ones left out. */
  function occurrencesOf(r: EntryRow, f: Fields, range: Range): { id: string; f: Fields }[] {
    if (!f.repeat) return touches(f.start, f.end, f.allDay, range) ? [{ id: r.id, f }] : []
    const changes = changesOf(r.id)
    return expand(seriesOf(f), range).filter((o) => !changes.get(o.day)?.cancelled)
      .map((o) => ({ id: `${r.id}~${o.day}`, f: withChange(f, o.start, o.end, changes.get(o.day)) }))
  }

  return { prefs, setPref, calendars, calendar, ensurePrimary, createCalendar, updateCalendar, removeCalendar, entries, find, create, update, remove, remindable, occurrencesOf }
}
export type Store = ReturnType<typeof makeStore>

export const actorOf = (p: Person): Actor => ({ kind: 'you', id: p.username, name: p.name, role: p.role })
