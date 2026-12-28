// Watches: a rotating shift pattern that marks the days someone works, shared view-only.
// The day arithmetic lives in shared/hours.ts so the hub and the page mark the same days.
import type { Actor, HoursWatch, HoursWatchInput } from '../../shared/types.ts'
import { dayNumber, watchDays } from '../../shared/hours.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { audience, dropped, low, type People, type Person, same } from './access.ts'
import { isDate } from './repeat.ts'
import { pickColor, type Store } from './store.ts'

export const MIGRATION = `
  CREATE TABLE hours_watches (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, color TEXT NOT NULL,
    anchor TEXT NOT NULL, cycle TEXT NOT NULL, start_time TEXT NOT NULL, hours REAL NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX hours_watches_owner ON hours_watches(owner);
  CREATE TABLE hours_watch_shares (
    watch TEXT NOT NULL REFERENCES hours_watches(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (watch, username));
  CREATE INDEX hours_watch_shares_user ON hours_watch_shares(username);
  CREATE TABLE hours_watch_days (
    watch TEXT NOT NULL REFERENCES hours_watches(id) ON DELETE CASCADE,
    date TEXT NOT NULL, kind TEXT NOT NULL, note TEXT, PRIMARY KEY (watch, date));`

interface WatchRow { id: string; owner: string; name: string; color: string; anchor: string; cycle: string; start_time: string; hours: number }

export function makeWatches(core: Core, people: People, store: Store) {
  const db = core.db
  const row = (id: string) => db.prepare('SELECT * FROM hours_watches WHERE id = ?').get(id) as WatchRow | undefined
  const sharedOf = (id: string) => (db.prepare('SELECT username FROM hours_watch_shares WHERE watch = ? ORDER BY username').all(id) as any[]).map((r) => String(r.username))
  const audienceOf = (w: WatchRow) => audience([w.owner], sharedOf(w.id))
  const sees = (w: WatchRow, u: string) => same(w.owner, u) || sharedOf(w.id).some((s) => same(s, u))

  function toWatch(w: WatchRow, viewer: Person, prefs = store.prefs(viewer.username)): HoursWatch {
    const p = prefs.get(w.id)
    const mine = same(w.owner, viewer.username)
    return {
      id: w.id, owner: w.owner, ownerName: people.nameOf(w.owner), name: w.name,
      color: (!mine && p?.color) || w.color, anchor: w.anchor, cycle: JSON.parse(w.cycle), startTime: w.start_time, hours: w.hours,
      days: (db.prepare('SELECT date, kind, note FROM hours_watch_days WHERE watch = ? ORDER BY date').all(w.id) as any[])
        .map((d) => ({ date: d.date, kind: d.kind === 'on' ? 'on' : 'off', ...(d.note ? { note: d.note } : {}) })),
      shared: mine ? sharedOf(w.id) : [],
      visible: p?.visible ?? true, mine,
    }
  }

  function list(viewer: Person): HoursWatch[] {
    const rows = db.prepare(`SELECT w.* FROM hours_watches w WHERE w.owner = :u
      OR EXISTS (SELECT 1 FROM hours_watch_shares s WHERE s.watch = w.id AND s.username = :u) ORDER BY w.created_at`).all({ u: viewer.username }) as unknown as WatchRow[]
    const prefs = store.prefs(viewer.username)
    return rows.map((w) => toWatch(w, viewer, prefs))
  }

  function get(id: string, viewer: Person): WatchRow {
    const w = row(id)
    if (!w || !sees(w, viewer.username)) throw new ToolError('No such watch.', 404)
    return w
  }
  function own(actor: Actor, id: string): { me: Person; w: WatchRow } {
    const me = people.writer(actor)
    const w = get(id, me)
    if (!same(w.owner, me.username)) throw new ToolError('Only the person whose watch this is can change it.', 403)
    return { me, w }
  }

  function clean(input: HoursWatchInput, base?: WatchRow) {
    const name = input.name !== undefined ? String(input.name ?? '').trim().slice(0, 80) : base?.name
    if (!name) throw new ToolError('A watch needs a name, like “B shift”.')
    const anchor = input.anchor !== undefined ? input.anchor : base?.anchor
    if (!isDate(anchor)) throw new ToolError('The anchor is a day worked, YYYY-MM-DD.')
    const cycle = input.cycle !== undefined ? input.cycle : base ? JSON.parse(base.cycle) : undefined
    if (!Array.isArray(cycle) || !cycle.length || cycle.length > 32 || cycle.some((n) => !Number.isInteger(n) || n < 1 || n > 366))
      throw new ToolError('The cycle is runs of days, on then off, like [1, 3] for 24 on and 72 off.')
    const startTime = input.startTime !== undefined ? String(input.startTime) : base?.start_time ?? '07:00'
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) throw new ToolError('The start time is HH:MM.')
    const hours = input.hours !== undefined ? Number(input.hours) : base?.hours ?? 24
    if (!Number.isFinite(hours) || hours <= 0 || hours > 72) throw new ToolError('A working day lasts more than 0 and at most 72 hours.')
    if (input.color != null && !/^#[0-9a-f]{6}$/i.test(String(input.color))) throw new ToolError('A colour is #rrggbb.')
    return { name, anchor, cycle: cycle as number[], startTime, hours }
  }
  const cleanShared = (v: unknown, owner: string) => people.cleanShares(Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? { with: x } : x)) : v, owner).map((s) => s.with)
  function setShared(id: string, names: string[]) {
    db.prepare('DELETE FROM hours_watch_shares WHERE watch = ?').run(id)
    for (const n of names) db.prepare('INSERT INTO hours_watch_shares (watch, username) VALUES (?, ?)').run(id, n)
  }

  function create(actor: Actor, input: HoursWatchInput): HoursWatch {
    const me = people.writer(actor)
    const v = clean(input)
    const shared = cleanShared(input.shared, me.username)
    const id = core.uid('wat'), at = core.now()
    core.tx(() => {
      db.prepare('INSERT INTO hours_watches (id, owner, name, color, anchor, cycle, start_time, hours, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, me.username, v.name, input.color ? String(input.color).toLowerCase() : pickColor(3), v.anchor, JSON.stringify(v.cycle), v.startTime, v.hours, at, at)
      setShared(id, shared)
    })
    if (input.visible === false) store.setPref(me.username, id, { visible: false })
    const w = row(id)!
    core.scroll.append({ type: 'hours.watch.created', actor, summary: `${me.name} set up the watch ${v.name}.`, data: { id, audience: audienceOf(w) } })
    return toWatch(w, me)
  }

  /** `visible` (and, for someone it is shared with, `color`) are the viewer's own; the rest is the owner's. */
  function update(actor: Actor, id: string, input: HoursWatchInput): HoursWatch {
    const me = people.writer(actor)
    const w = get(id, me)
    const mine = same(w.owner, me.username)
    if (input.visible !== undefined || (!mine && input.color !== undefined)) store.setPref(me.username, id, { visible: input.visible, ...(!mine ? { color: input.color } : {}) })
    const ownerFields = (['name', 'anchor', 'cycle', 'startTime', 'hours', 'shared', ...(mine ? ['color'] : [])] as const).filter((k) => (input as any)[k] !== undefined)
    if (ownerFields.length) {
      if (!mine) throw new ToolError('Only the person whose watch this is can change it.', 403)
      const v = clean(input, w)
      const before = audienceOf(w)
      core.tx(() => {
        db.prepare('UPDATE hours_watches SET name = ?, color = ?, anchor = ?, cycle = ?, start_time = ?, hours = ?, updated_at = ? WHERE id = ?')
          .run(v.name, input.color ? String(input.color).toLowerCase() : w.color, v.anchor, JSON.stringify(v.cycle), v.startTime, v.hours, core.now(), id)
        if (input.shared !== undefined) setShared(id, cleanShared(input.shared, w.owner))
      })
      const after = audienceOf(row(id)!)
      core.scroll.append({ type: 'hours.watch.updated', actor, summary: `${me.name} changed the watch ${v.name}.`, data: { id, audience: after } })
      const gone = dropped(before, after)
      if (gone.length) core.scroll.append({ type: 'hours.watch.removed', actor, summary: `${me.name} stopped sharing the watch ${w.name} with you.`, data: { id, audience: gone } })
    } else if (input.visible !== undefined || input.color !== undefined) {
      core.scroll.append({ type: 'hours.watch.updated', actor, summary: `${me.name} changed how the watch ${w.name} shows.`, data: { id, audience: [me.username] } })
    }
    return toWatch(row(id)!, me)
  }

  function remove(actor: Actor, id: string): void {
    const { me, w } = own(actor, id)
    const who = audienceOf(w)
    core.tx(() => { db.prepare('DELETE FROM hours_watches WHERE id = ?').run(id); db.prepare('DELETE FROM hours_prefs WHERE id = ?').run(id) })
    core.scroll.append({ type: 'hours.watch.removed', actor, summary: `${me.name} removed the watch ${w.name}.`, data: { id, audience: who } })
  }

  function setDay(actor: Actor, id: string, date: string, input: { kind?: unknown; note?: unknown } | null): HoursWatch {
    const { me, w } = own(actor, id)
    if (!isDate(date)) throw new ToolError('The day is YYYY-MM-DD.')
    if (input) {
      if (input.kind !== 'on' && input.kind !== 'off') throw new ToolError('A day is on or off.')
      const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 200) : null
      db.prepare('INSERT INTO hours_watch_days (watch, date, kind, note) VALUES (?, ?, ?, ?) ON CONFLICT(watch, date) DO UPDATE SET kind = excluded.kind, note = excluded.note')
        .run(id, date, input.kind, note)
    } else db.prepare('DELETE FROM hours_watch_days WHERE watch = ? AND date = ?').run(id, date)
    db.prepare('UPDATE hours_watches SET updated_at = ? WHERE id = ?').run(core.now(), id)
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(dayNumber(date) * 86_400_000))
    const what = !input ? `put ${day} back to the pattern` : input.kind === 'on' ? `works ${day}` : `is off ${day}`
    core.scroll.append({ type: 'hours.watch.updated', actor, summary: `On ${w.name}, ${me.name} ${what}.`, data: { id, date, audience: audienceOf(w) } })
    return toWatch(row(id)!, me)
  }

  /** Working days of the viewer's visible watches in [from, to). */
  function shifts(viewer: Person, from: string, to: string): { watch: HoursWatch; date: string }[] {
    const out: { watch: HoursWatch; date: string }[] = []
    for (const w of list(viewer)) {
      if (!w.visible) continue
      for (const date of watchDays(w, from, to)) if (date < to) out.push({ watch: w, date })
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || low(a.watch.name).localeCompare(low(b.watch.name)))
  }

  return { list, create, update, remove, setDay, shifts }
}
export type Watches = ReturnType<typeof makeWatches>
