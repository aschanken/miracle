// Hours: the calendar. Miracle's own calendars and entries, watches (shift patterns), and the person's Google and
// subscribed calendars laid over them. Privacy is the point: what is not yours and not shared with you does not
// exist for you (404, never 403), and it never appears in a list, a tool result, a Scroll line you can hear, or a push.
import type { Context } from 'hono'
import type { Actor, HoursCalendar, HoursEntry, HoursEntryInput, HoursGoogleState, HoursView, HoursWatchInput, ScrollEvent } from '../../shared/types.ts'
import { addDays, dayNumber } from '../../shared/hours.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { low, makePeople, type Person, same } from './access.ts'
import { feed } from './feed.ts'
import { google, googleState } from './google.ts'
import type { HoursProvider } from './provider.ts'
import { makeReminders, MIGRATION as REMINDED } from './reminders.ts'
import { HUB_TZ, isDate, rangeOf, sortKey, touches, wallClock } from './repeat.ts'
import { actorOf, makeStore, MIGRATION as STORE, VIA, whenText } from './store.ts'
import { makeWatches, MIGRATION as WATCHES } from './watches.ts'

const READ_ONLY = 'This calendar can only be read here.'

/** `providers` is for tests; the hub uses Google and subscribed links. */
export function register(core: Core, opts: { providers?: HoursProvider[] } = {}) {
  const PROVIDERS = opts.providers ?? [google, feed]
  core.migrate('hours.001', STORE)
  core.migrate('hours.002', WATCHES)
  core.migrate('hours.003', REMINDED)
  const people = makePeople(core)
  const store = makeStore(core, people)
  const watches = makeWatches(core, people, store)
  const reminders = makeReminders(core, store)
  const providerFor = (id: string | undefined) => (id ? PROVIDERS.find((p) => p.owns(id)) : undefined)
  // A provider that fails must never take the page down with it.
  const safely = <T>(fn: () => T, fallback: T): T => { try { return fn() } catch (e) { console.error('[hours] provider failed', (e as Error).message); return fallback } }

  // ── the view ─────────────────────────────────────────────────────────────
  /** Every calendar this person has, from every source, with their own colour and switch laid over. */
  function calendarsOf(me: Person): HoursCalendar[] {
    const prefs = store.prefs(me.username)
    const all = [...store.calendars(me), ...PROVIDERS.flatMap((p) => safely(() => p.calendars(me.username), []))]
    return all.map((c) => { const p = prefs.get(c.id); return { ...c, color: p?.color ?? c.color, visible: p?.visible ?? true } })
  }

  function entriesOf(me: Person, fromDay: string, toDay: string, cals = calendarsOf(me)): HoursEntry[] {
    const range = rangeOf(fromDay, toDay)
    const shown = new Set(cals.filter((c) => c.visible).map((c) => c.id))
    const from = new Date(range.fromMs).toISOString(), to = new Date(range.toMs).toISOString()
    const all = [...store.entries(me, range), ...PROVIDERS.flatMap((p) => safely(() => p.entries(me.username, from, to), []))]
    // Only entries of a calendar this person has and has switched on: a provider cannot leak past this line.
    return all.filter((e) => shown.has(e.calendar) && touches(e.start, e.end, e.allDay, range))
      .sort((a, b) => sortKey(a.start, a.allDay) - sortKey(b.start, b.allDay) || a.title.localeCompare(b.title))
  }

  const lastKick = new Map<string, number>()
  const inflight = new Map<string, Promise<boolean>>()
  function refreshAll(username: string, maxAgeMs?: number): Promise<boolean> {
    const key = low(username)
    const running = inflight.get(key)
    if (running && maxAgeMs !== 0) return running
    const p = Promise.all(PROVIDERS.map((pr) => pr.refresh(username, maxAgeMs).catch(() => false)))
      .then((r) => {
        const changed = r.some(Boolean)
        if (changed) core.scroll.append({ type: 'hours.synced', actor: { kind: 'system', id: 'hours' }, summary: 'Calendars were read again.', data: { audience: [username] } })
        return changed
      })
      .finally(() => { if (inflight.get(key) === p) inflight.delete(key) })
    inflight.set(key, p)
    return p
  }
  /** Start a background read when this person's outside calendars are stale. True when one is under way. */
  function kick(me: Person, cals: HoursCalendar[]): boolean {
    if (!cals.some((c) => c.source !== 'miracle')) return false
    const key = low(me.username)
    if (inflight.has(key)) return true
    if (Date.now() - (lastKick.get(key) ?? 0) < 60_000) return false
    lastKick.set(key, Date.now())
    void refreshAll(me.username)
    return true
  }

  function googleStateOf(c: Context, me: Person): HoursGoogleState {
    try { if (PROVIDERS.includes(google)) return googleState(c, me.username) } catch (e) { console.error('[hours] Google state failed', (e as Error).message) }
    return { configured: false, redirectUri: '', accounts: [] }
  }

  function dayRange(fromQ: unknown, toQ: unknown): [string, string] {
    if (!isDate(fromQ) || !isDate(toQ)) throw new ToolError('Ask for days as from=YYYY-MM-DD&to=YYYY-MM-DD.')
    const n = dayNumber(toQ) - dayNumber(fromQ)
    if (n < 1) throw new ToolError('`to` comes after `from`.')
    if (n > 400) throw new ToolError('Ask for at most 400 days at a time.')
    return [fromQ, toQ]
  }

  // ── entries, from any source ─────────────────────────────────────────────
  const scopeOf = (s: unknown): 'one' | 'all' => {
    if (s === undefined || s === null || s === '' || s === 'one') return 'one'
    if (s === 'all') return 'all'
    throw new ToolError('scope is one or all.')
  }
  const tzOf = (e: HoursEntry) => e.tz ?? HUB_TZ
  const providerLine = (actor: Actor, me: Person, type: string, verb: string, e: { id: string; title: string; start: string; allDay: boolean; tz?: string; calendar: string }) =>
    core.scroll.append({ type, actor, summary: `${me.name} ${verb} ${e.title}${verb === 'removed' ? '' : ' ' + whenText(e.start, e.allDay, e.tz ?? HUB_TZ)}.`, data: { id: e.id, calendar: e.calendar, audience: [me.username] } })

  function findProviderEntry(p: HoursProvider, me: Person, id: string): HoursEntry {
    const occ = /~(\d{4})(\d{2})(\d{2})$/.exec(id)
    const today = wallClock(Date.now(), HUB_TZ).date
    const [from, to] = occ ? [addDays(`${occ[1]}-${occ[2]}-${occ[3]}`, -3), addDays(`${occ[1]}-${occ[2]}-${occ[3]}`, 4)] : [addDays(today, -400), addDays(today, 800)]
    const r = rangeOf(from, to)
    const e = safely(() => p.entries(me.username, new Date(r.fromMs).toISOString(), new Date(r.toMs).toISOString()), []).find((x) => x.id === id)
    if (!e) throw new ToolError('No such entry.', 404)
    return e
  }

  function getEntry(actor: Actor, id: string): HoursEntry {
    const me = people.personOf(actor)
    const p = providerFor(id)
    return p ? findProviderEntry(p, me, id) : store.find(id, me).entry
  }

  async function createEntry(actor: Actor, input: HoursEntryInput): Promise<HoursEntry> {
    const me = people.writer(actor)
    const calendar = input.calendar ? String(input.calendar) : undefined
    const p = providerFor(calendar)
    if (!p) {
      if (calendar?.startsWith(VIA)) throw new ToolError('Choose one of your own calendars for a new entry.')
      return store.create(actor, calendar, input)
    }
    if (!calendarsOf(me).some((c) => c.id === calendar)) throw new ToolError('No such calendar.', 404)
    if (!p.create) throw new ToolError(READ_ONLY)
    const e = await p.create(actorOf(me), calendar!, input)
    providerLine(actor, me, 'hours.entry.created', 'added', e)
    return e
  }

  async function updateEntry(actor: Actor, id: string, patch: HoursEntryInput, scope: 'one' | 'all'): Promise<HoursEntry> {
    const me = people.writer(actor)
    const p = providerFor(id)
    if (!p) return store.update(actor, id, patch, scope)
    findProviderEntry(p, me, id)
    if (!p.update) throw new ToolError(READ_ONLY)
    if (patch.calendar !== undefined && !id.startsWith(String(patch.calendar) + '.')) throw new ToolError('An entry moves only between your Miracle calendars.')
    const e = await p.update(actorOf(me), id, patch, scope)
    providerLine(actor, me, 'hours.entry.updated', 'changed', e)
    return e
  }

  async function removeEntry(actor: Actor, id: string, scope: 'one' | 'all'): Promise<void> {
    const me = people.writer(actor)
    const p = providerFor(id)
    if (!p) return store.remove(actor, id, scope)
    const e = findProviderEntry(p, me, id)
    if (!p.remove) throw new ToolError(READ_ONLY)
    await p.remove(actorOf(me), id, scope)
    providerLine(actor, me, 'hours.entry.removed', 'removed', e)
  }

  // ── agenda: the same view, as lines a person or an agent can read ─────────
  const fmtTime = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: HUB_TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
  const fmtDay = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(date + 'T12:00:00Z'))
  function agendaFor(me: Person, from: string, to: string) {
    const cals = calendarsOf(me)
    const names = new Map(cals.map((c) => [c.id, c.name]))
    const items = entriesOf(me, from, to, cals).map((e) => {
      const day = e.allDay ? e.start : wallClock(Date.parse(e.start), HUB_TZ).date
      const when = e.allDay ? `${fmtDay(day)}, all day` : `${fmtDay(day)} ${fmtTime(e.start)}–${fmtTime(e.end)}`
      return { kind: 'entry' as const, day, id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, calendar: names.get(e.calendar) ?? '', ...(e.location ? { location: e.location } : {}),
        line: `${when}  ${e.title} (${names.get(e.calendar) ?? 'calendar'})${e.location ? ` @ ${e.location}` : ''}` }
    }).filter((x) => x.allDay || (x.day >= from && x.day < to))
    const shifts = watches.shifts(me, from, to).map(({ watch, date }) => ({
      kind: 'shift' as const, day: date, watch: watch.id, name: watch.name, owner: watch.owner, startTime: watch.startTime, hours: watch.hours,
      line: `${fmtDay(date)} ${watch.startTime}  ${watch.mine ? '' : watch.ownerName + ' '}on shift (${watch.name}, ${watch.hours} h)`,
    }))
    const all = [...shifts, ...items].sort((a, b) => a.day.localeCompare(b.day))
    return { from, to, timeZone: HUB_TZ, items: all, text: all.length ? all.map((x) => x.line).join('\n') : 'Nothing in these days.' }
  }
  function agendaRange(input: { from?: unknown; to?: unknown; days?: unknown }): [string, string] {
    const from = input.from === undefined ? wallClock(Date.now(), HUB_TZ).date : input.from
    if (!isDate(from)) throw new ToolError('`from` is YYYY-MM-DD.')
    const days = input.days === undefined ? 7 : Number(input.days)
    const to = input.to === undefined ? (Number.isInteger(days) && days > 0 ? addDays(from, days) : '') : input.to
    return dayRange(from, to)
  }

  // ── routes ───────────────────────────────────────────────────────────────
  const app = core.app
  const body = async (c: Context) => { const b = await c.req.json().catch(() => null); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ToolError('Send a JSON object.'); return b as Record<string, any> }

  // Providers mount their own routes (Google, feeds) first.
  for (const p of PROVIDERS) {
    try { p.register(core) } catch (e) { console.error(`[hours] the ${p.id} provider did not start`, e) }
  }

  app.get('/api/hours', async (c) => {
    const me = people.personOf(c.get('actor'))
    const [from, to] = dayRange(c.req.query('from'), c.req.query('to'))
    if (me.role !== 'viewer' && c.get('actor').kind === 'you') store.ensurePrimary(me)
    const calendars = calendarsOf(me)
    const view: HoursView = {
      from, to, calendars, entries: entriesOf(me, from, to, calendars), watches: watches.list(me),
      google: googleStateOf(c, me), people: people.others(me.username), syncing: kick(me, calendars),
    }
    return c.json(view)
  })
  app.post('/api/hours/sync', async (c) => {
    const me = people.personOf(c.get('actor'))
    return c.json({ changed: await refreshAll(me.username, 0) })
  })

  app.post('/api/hours/entries', async (c) => c.json(await createEntry(c.get('actor'), await body(c)), 201))
  app.get('/api/hours/entries/:id', (c) => c.json(getEntry(c.get('actor'), c.req.param('id'))))
  app.patch('/api/hours/entries/:id', async (c) => c.json(await updateEntry(c.get('actor'), c.req.param('id'), await body(c), scopeOf(c.req.query('scope')))))
  app.delete('/api/hours/entries/:id', async (c) => { await removeEntry(c.get('actor'), c.req.param('id'), scopeOf(c.req.query('scope'))); return c.json({ ok: true }) })

  app.post('/api/hours/calendars', async (c) => c.json(store.createCalendar(c.get('actor'), await body(c)), 201))
  app.patch('/api/hours/calendars/:id', async (c) => {
    const actor = c.get('actor')
    const me = people.writer(actor)
    const id = c.req.param('id')
    const b = await body(c)
    const cal = calendarsOf(me).find((x) => x.id === id)
    if (!cal) throw new ToolError('No such calendar.', 404)
    const ownFields = ['name', 'description', 'shared'].some((k) => b[k] !== undefined)
    if (ownFields && cal.source !== 'miracle') throw new ToolError('This calendar is named and shared where it comes from, not here.')
    if (ownFields && id.startsWith(VIA)) throw new ToolError('These entries were shared with you one by one; only the people who wrote them can change that.', 403)
    if (ownFields) store.updateCalendar(actor, id, b)
    if (b.color !== undefined || b.visible !== undefined) {
      store.setPref(me.username, id, { color: b.color, visible: b.visible })
      if (!ownFields) core.scroll.append({ type: 'hours.calendar.updated', actor, summary: `${me.name} changed how ${cal.name} shows.`, data: { id, audience: [me.username] } })
    }
    return c.json(calendarsOf(me).find((x) => x.id === id))
  })
  app.delete('/api/hours/calendars/:id', (c) => {
    const id = c.req.param('id')
    const p = providerFor(id)
    if (p) throw new ToolError(p.id === 'google' ? 'Disconnect the Google account, or remove the calendar in Google.' : 'Remove a subscribed link with DELETE /api/hours/feeds/:id.')
    if (id.startsWith(VIA)) throw new ToolError('These are entries shared with you one by one; switch them off instead.')
    store.removeCalendar(c.get('actor'), id)
    return c.json({ ok: true })
  })

  app.post('/api/hours/watches', async (c) => c.json(watches.create(c.get('actor'), await body(c) as HoursWatchInput), 201))
  app.patch('/api/hours/watches/:id', async (c) => c.json(watches.update(c.get('actor'), c.req.param('id'), await body(c) as HoursWatchInput)))
  app.delete('/api/hours/watches/:id', (c) => { watches.remove(c.get('actor'), c.req.param('id')); return c.json({ ok: true }) })
  app.put('/api/hours/watches/:id/days/:date', async (c) => c.json(watches.setDay(c.get('actor'), c.req.param('id'), c.req.param('date'), await body(c))))
  app.delete('/api/hours/watches/:id/days/:date', (c) => c.json(watches.setDay(c.get('actor'), c.req.param('id'), c.req.param('date'), null)))

  // ── tools ────────────────────────────────────────────────────────────────
  const entryProps = {
    title: { type: 'string' },
    start: { type: 'string', description: 'ISO time ("2026-12-24T19:00", read in tz when it has no offset) or a date "YYYY-MM-DD" for all day' },
    end: { type: 'string', description: 'Same form as start. A date end is exclusive: a one-day entry on the 24th ends on the 25th' },
    allDay: { type: 'boolean' }, tz: { type: 'string', description: `IANA zone; default ${HUB_TZ}` },
    calendar: { type: 'string', description: 'Calendar id; default the person\'s private calendar' },
    location: { type: 'string' }, notes: { type: 'string' },
    repeat: { type: 'object', properties: { freq: { enum: ['daily', 'weekly', 'monthly', 'yearly'] }, interval: { type: 'integer' }, byDay: { type: 'array', items: { enum: ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] } }, until: { type: 'string' }, count: { type: 'integer' } } },
    remind: { type: 'array', items: { type: 'integer' }, description: 'Minutes before the start to send a push' },
    shared: { type: 'array', items: { type: 'object', properties: { with: { type: 'string' }, can: { enum: ['view', 'edit'] } } } },
  }
  core.tools.register({
    name: 'hours.agenda', plugin: 'hours', palette: { title: 'What is on the calendar', group: 'Hours' },
    description: 'The calendar as the caller sees it (their calendars, what is shared with them, their Google and subscribed calendars, and shift days) for some days. Default: the next 7 days.',
    inputSchema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD, default today' }, to: { type: 'string', description: 'YYYY-MM-DD, exclusive' }, days: { type: 'integer', description: 'instead of to; default 7' } } },
    handler: (input, ctx) => { const [from, to] = agendaRange(input); return agendaFor(people.personOf(ctx.actor), from, to) },
  })
  core.tools.register({
    name: 'hours.add', plugin: 'hours', palette: { title: 'Add to the calendar', group: 'Hours' },
    description: 'Add an entry to the calendar. Private to the person unless shared or put in a shared calendar.',
    inputSchema: { type: 'object', required: ['title', 'start', 'end'], properties: entryProps },
    handler: (input, ctx) => createEntry(ctx.actor, input),
  })
  core.tools.register({
    name: 'hours.update', plugin: 'hours', palette: { title: 'Change a calendar entry', group: 'Hours' },
    description: 'Change an entry. For one occurrence of a repeating entry, scope "one" (default) changes it alone and "all" the series.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, scope: { enum: ['one', 'all'] }, ...entryProps } },
    handler: (input, ctx) => { const { id, scope, ...patch } = input ?? {}; return updateEntry(ctx.actor, String(id ?? ''), patch, scopeOf(scope)) },
  })
  core.tools.register({
    name: 'hours.remove', plugin: 'hours', gated: true, palette: { title: 'Remove a calendar entry', group: 'Hours' },
    description: 'Remove an entry, or one occurrence of a repeating entry (scope "one", default) or the whole series ("all").',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, scope: { enum: ['one', 'all'] } } },
    handler: async (input, ctx) => { await removeEntry(ctx.actor, String(input?.id ?? ''), scopeOf(input?.scope)); return { ok: true } },
  })
  core.tools.register({
    name: 'hours.find', plugin: 'hours', palette: { title: 'Find on the calendar', group: 'Hours' },
    description: 'Find entries the caller can see whose title, place or notes contain some words, from six months back to a year ahead. A repeating entry is listed once, at its next time.',
    inputSchema: { type: 'object', required: ['q'], properties: { q: { type: 'string' } } },
    handler: (input, ctx) => {
      const q = low(input?.q)
      if (!q) throw new ToolError('Say what to look for.')
      const me = people.personOf(ctx.actor)
      const today = wallClock(Date.now(), HUB_TZ).date
      const hits = entriesOf(me, addDays(today, -183), addDays(today, 366)).filter((e) => [e.title, e.location, e.notes].some((t) => low(t).includes(q)))
      const now = Date.now()
      const once = new Map<string, HoursEntry>()
      for (const e of hits) {
        const key = e.series ?? e.id
        const have = once.get(key)
        // In time order: keep the first one still to come, else the latest one past.
        if (!have || Date.parse(have.allDay ? have.end + 'T00:00:00Z' : have.end) < now) once.set(key, e)
      }
      return { entries: [...once.values()].slice(0, 25).map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, calendar: e.calendar, ...(e.location ? { location: e.location } : {}), ...(e.series ? { series: e.series } : {}), when: whenText(e.start, e.allDay, tzOf(e)).slice(3) })) }
    },
  })

  // ── service ──────────────────────────────────────────────────────────────
  function hears(e: ScrollEvent, actor: Actor): boolean {
    const names = Array.isArray(e.data?.audience) ? (e.data!.audience as unknown[]) : []
    let who: string
    try { who = actor.kind === 'you' ? actor.id : people.personOf(actor).username } catch { return false }
    return names.some((n) => same(n, who))
  }
  core.services.hours = {
    hears,
    agenda: (username: string, from: string, to: string) => {
      const u = people.byName(username)
      if (!u) throw new ToolError('No such person.', 404)
      return agendaFor({ username: u.username, name: u.name, role: u.role }, ...dayRange(from, to))
    },
    /** due reminders now; the timer calls this every 30 seconds */
    remind: reminders.check,
  }
  if (process.env.MIRACLE_HOURS_NO_TIMER !== '1') reminders.start()
}
