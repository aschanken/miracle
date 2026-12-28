// The Hours: the calendar. Google calendars, calendars followed by link, your own private entries and the days
// you work, on one page. This file is the room itself (what is loaded, where the page stands, what is open);
// the views are in ./hours.
import { B } from './hours/B'
import './hours/hours.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type HoursView } from '../api'
import { Sheet } from '../mobile'
import { tick, usePhone } from '../phone'
import { usePath } from '../router'
import { Icon } from '../sigils'
import { attempt, errText, useHub } from '../store'
import { Transmute } from '../gloss'
import { addDays, addMonths, clock, firstDay, lay, monthStart, range, say, today, weekStart } from './hours/dates'
import { Ctx, tzHere, watchNow, type Draft, type HoursCtx, type Mode, type Open, type Rect } from './hours/ctx'
import { EntryCard, EntryForm } from './hours/Editor'
import { Grid } from './hours/Grid'
import { DayList, List, Month, MonthPhone, Year } from './hours/Month'
import { Add, Calendars, CalendarSettings, WatchForm } from './hours/Setup'

const MODES: [Mode, string, string][] = [['day', 'Day', '1'], ['week', 'Week', '2'], ['month', 'Month', '3'], ['year', 'Year', '4'], ['list', 'List', '5']]
const isMode = (s?: string): s is Mode => !!s && MODES.some((m) => m[0] === s)
const KEEP = 'miracle.hours'
const kept = (): { mode?: Mode; side?: boolean } => { try { return JSON.parse(localStorage.getItem(KEEP) ?? '{}') } catch { return {} } }
let last: HoursView | null = null

/** The stretch of days to ask the hub for, wide enough that walking a week or a month does not ask again. */
function span(day: string, mode: Mode): [string, string] {
  if (mode === 'year') return [`${day.slice(0, 4)}-01-01`, `${+day.slice(0, 4) + 1}-01-01`]
  const m = monthStart(day)
  return [addDays(addMonths(m, -1), -7), addDays(addMonths(m, mode === 'list' ? 5 : 2), 7)]
}

export function Hours() {
  const path = usePath()
  const phone = usePhone()
  const first = useMemo(firstDay, [])
  const [mode, setMode] = useState<Mode>(() => (isMode(path[1]) ? path[1] : kept().mode ?? 'month'))
  const [day, setDay] = useState(() => (/^\d{4}-\d\d-\d\d$/.test(path[2] ?? '') ? path[2] : today()))
  const [side, setSide] = useState(() => kept().side ?? true)
  const [view, setView] = useState<HoursView | null>(last)
  const [failed, setFailed] = useState('')
  const [open, setOpenRaw] = useState<Open>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const fresh = useRef(new Set<string>()).current
  const beat = useHub((s) => s.tick.hours ?? 0)
  const [from, to] = span(day, mode)

  // The address follows the page, so a reload or a link comes back to the same day; it is not a step of history.
  useEffect(() => { const p = `/hours/${mode}/${day}`; if (location.pathname !== p) history.replaceState(history.state, '', p + location.hash) }, [mode, day])
  useEffect(() => { localStorage.setItem(KEEP, JSON.stringify({ mode, side })) }, [mode, side])

  const seq = useRef(0)
  const load = useCallback(() => {
    const mine = ++seq.current
    api.hours(from, to).then((v) => { if (mine === seq.current) { last = v; setView(v); setFailed('') } }).catch((e) => { if (mine === seq.current) setFailed(errText(e)) })
  }, [from, to])
  useEffect(load, [load, beat])
  // Coming back from Google's sign-in page.
  useEffect(() => {
    const q = new URLSearchParams(location.search), g = q.get('google')
    if (!g) return
    useHub.getState().toast(g === 'connected' ? 'Google is connected. Your calendars are arriving.' : q.get('why') || 'Google did not connect.', g === 'connected' ? 'seal' : 'error')
    history.replaceState(history.state, '', location.pathname)
    if (g === 'connected') void api.syncHours().then(load).catch(() => {})
  }, [])

  // A reminder's push opens the entry it was about.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('entry')
    if (!id) return
    history.replaceState(history.state, '', location.pathname)
    void api.hoursEntry(id).then((e) => { setDay(lay(e).from); setOpenRaw({ kind: 'entry', id: e.id }) }).catch(() => {})
  }, [])
  const setOpen = useCallback((o: Open) => { setOpenRaw(o); if (!o || o.kind !== 'draft') setDraft(null) }, [])
  const close = useCallback(() => setOpen(null), [setOpen])
  const goto = useCallback((d: string, m?: Mode) => { setDay(d); if (m) setMode(m) }, [])

  const ctx = useMemo<HoursCtx | null>(() => {
    if (!view) return null
    const cals = new Map(view.calendars.map((c) => [c.id, c]))
    const shown = view.entries.filter((e) => cals.get(e.calendar)?.visible !== false)
    const primary = view.calendars.find((c) => c.primary && c.mine) ?? view.calendars.find((c) => c.canEdit)
    return {
      view, laid: shown.map(lay), cal: (id) => cals.get(id), colorOf: (e) => e.color ?? cals.get(e.calendar)?.color ?? '#8a94a6',
      phone, first, day, mode, goto, open, setOpen, draft, setDraft, fresh, reload: load,
      patch: (f) => setView((v) => (v ? f(v) : v)),
      begin: (p, at, full) => {
        if (!primary) { useHub.getState().toast('There is no calendar here you can add to.', 'error'); return }
        const now = new Date(), next = Math.min(23 * 60, (now.getHours() + 1) * 60)
        setDraft({ said: '', title: '', day, endDay: p.day ?? day, startMin: next, endMin: next + 60, allDay: true, calendar: localStorage.getItem(KEEP + '.cal') && cals.get(localStorage.getItem(KEEP + '.cal')!)?.canEdit ? localStorage.getItem(KEEP + '.cal')! : primary.id, repeat: null, remind: -1, location: '', notes: '', shared: [], ...p })
        setOpenRaw({ kind: 'draft', at, full })
      },
      shift: (e, where) => {
        const before = { start: e.start, end: e.end }
        setView((v) => (v ? { ...v, entries: v.entries.map((x) => (x.id === e.id ? { ...x, ...where } : x)) } : v))
        void attempt(() => api.setHoursEntry(e.id, { ...where, allDay: e.allDay, tz: tzHere() })).then((done) => {
          if (done) { const l = lay(done); useHub.getState().toast(`Moved to ${say.dayShort(l.from)}${l.allDay ? '' : ', ' + clock(l.start)}.`, 'info', { label: 'Undo', run: () => void attempt(() => api.setHoursEntry(done.id, { ...before, allDay: e.allDay })).then(load) }) }
          load()
        })
      },
    }
  }, [view, phone, first, day, mode, open, draft, load, goto, setOpen])

  // remember the calendar the last entry went into
  useEffect(() => { if (draft && !draft.id) localStorage.setItem(KEEP + '.cal', draft.calendar) }, [draft?.calendar])

  const step = (by: number) => { tick(); setDay((d) => (mode === 'month' ? monthStart(addMonths(d, by)) === monthStart(today()) ? today() : monthStart(addMonths(d, by)) : mode === 'year' ? addMonths(d, 12 * by) : mode === 'week' ? addDays(d, (phone ? 3 : 7) * by) : mode === 'list' ? addDays(d, 30 * by) : addDays(d, by))) }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || useHub.getState().palette || useHub.getState().compass) return
      if (e.key === 'Escape' && open) return close()
      if (open) return
      const m = MODES.find((x) => x[2] === e.key)
      if (m) setMode(m[0])
      else if (e.key === 't') setDay(today())
      else if (e.key === 'ArrowLeft' || e.key === 'k') step(-1)
      else if (e.key === 'ArrowRight' || e.key === 'j') step(1)
      else if (e.key === 'n') { e.preventDefault(); ctx?.begin({ day, endDay: day }, undefined, false) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  if (!ctx || !view) return <div className="hrs" data-own><div className="hrs-wait">{failed ? <><p>The calendar could not be read: {failed}</p><button onClick={load}>Try again</button></> : <i />}</div></div>

  const week = mode === 'week' ? (phone ? range(day, 3) : range(weekStart(day, first), 7)) : [day]
  const title = mode === 'month' ? say.monthYear(day) : mode === 'day' && phone ? say.dayShort(day) : mode === 'year' ? day.slice(0, 4) : mode === 'list' ? 'Coming up' : mode === 'day' ? say.day(day) : week[0].slice(0, 7) === week[week.length - 1].slice(0, 7) ? say.monthYear(week[0]) : `${say.monthShort(week[0])} – ${say.monthShort(week[week.length - 1])} ${week[week.length - 1].slice(0, 4)}`
  const mine = view.watches.find((w) => w.mine && w.visible)
  const now = mine ? watchNow(mine) : null
  const entry = open?.kind === 'entry' ? view.entries.find((e) => e.id === open.id) : undefined

  return (
    <Ctx.Provider value={ctx}>
      <div className={`hrs mode-${mode} ${phone ? 'is-phone' : ''} ${side && !phone ? 'with-side' : ''}`} data-own>
        <header className="hrs-head">
          {!phone && <button className="ghost icon-btn hrs-fold" onClick={() => setSide(!side)} aria-pressed={side} title={side ? 'Hide the calendars' : 'Show the calendars'} aria-label="Calendars"><Icon name="hours" size={20} className="red" /></button>}
          <h1 key={title}><B className="" onClick={() => setMode(mode === 'month' ? 'year' : 'month')} title={mode === 'month' ? 'See the whole year' : 'See the month'}>{phone ? title : <Transmute text={title} />}</B></h1>
          <div className="hrs-nav">
            <button className="ghost icon-btn" onClick={() => step(-1)} aria-label="Earlier"><Icon name="prev" size={18} /></button>
            <button className={`hrs-today ${day === today() ? 'here' : ''}`} onClick={() => { tick(); setDay(today()) }} title="Back to today (t)">Today</button>
            <button className="ghost icon-btn" onClick={() => step(1)} aria-label="Later"><Icon name="next" size={18} /></button>
          </div>
          {!phone && now && mine && <span className={`hrs-watch ${now.on ? 'on' : ''}`} style={{ '--w': mine.color } as React.CSSProperties} title={mine.name}><i />{now.on ? `On shift until ${clock(now.until!)}${ymdNot(now.until!) ? ' ' + say.wd(dayOfDate(now.until!)) : ''}` : now.next ? `Off · back ${say.until(now.next)}` : 'Off shift'}</span>}
          <span className="spacer" />
          <div className="hrs-modes" role="tablist" aria-label="How much to show">
            {MODES.map(([m, label]) => <B key={m} role="tab" aria-selected={mode === m} className={`${mode === m ? 'on' : ''}`} title={`${label} (${MODES.find((x) => x[0] === m)![2]})`} onClick={() => { tick(); setMode(m) }}>{phone && m === 'week' ? '3 days' : label}</B>)}
          </div>
          {view.syncing && <i className="hrs-sync" title="Reading your calendars again" />}
          {phone ? <button className="ghost icon-btn" onClick={() => setOpen({ kind: 'calendars' })} aria-label="Calendars"><Icon name="filter" size={19} /></button>
            : <button className="primary hrs-new" onClick={(e) => ctx.begin({ day, endDay: day }, rect(e.currentTarget))} title="New entry (n)"><Icon name="plus" size={15} />New</button>}
        </header>
        {phone && now && mine && mode !== 'year' && <p className={`hrs-watch wide ${now.on ? 'on' : ''}`} style={{ '--w': mine.color } as React.CSSProperties}><i />{now.on ? `You’re on ${mine.name} until ${clock(now.until!)}` : now.next ? `Off shift. ${mine.name} is ${say.until(now.next)}.` : 'Off shift'}</p>}
        <div className="hrs-body">
          {side && !phone && <aside className="hrs-side"><Calendars /></aside>}
          <main className="hrs-main">
            {mode === 'month' ? (phone ? <MonthPhone /> : <Month />) : mode === 'year' ? <Year /> : mode === 'list' ? <List /> : <Grid days={week} />}
          </main>
        </div>
        {phone && <button className="hrs-fab" onClick={() => { tick(12); ctx.begin({ day, endDay: day }) }} aria-label="New entry"><Icon name="plus" size={20} />Entry</button>}

        {open?.kind === 'draft' && draft && <Pop at={open.at} onClose={close} tall wide={!!open.full}><EntryForm full={open.full} onClose={close} /></Pop>}
        {open?.kind === 'entry' && entry && <Pop at={open.at} onClose={close}><EntryCard entry={entry} onClose={close} /></Pop>}
        {open?.kind === 'day' && <Pop at={open.at} onClose={close}><div className="hday"><DayList day={open.day} /></div></Pop>}
        {open?.kind === 'calendar' && <Pop at={open.at} onClose={close}><CalendarSettings id={open.id} onClose={close} /></Pop>}
        {open?.kind === 'watch' && <Pop at={open.at} onClose={close} tall wide><WatchForm id={open.id} onClose={close} /></Pop>}
        {open?.kind === 'add' && <Pop at={open.at} onClose={close} tall wide><Add step={open.step} onClose={close} /></Pop>}
        {open?.kind === 'calendars' && <Sheet onClose={close} title="Calendars" tall><Calendars /></Sheet>}
      </div>
    </Ctx.Provider>
  )
}
const rect = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }
const dayOfDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ymdNot = (d: Date) => dayOfDate(d) !== today()

/** Something opened beside the thing that was pressed. On a desk it floats next to it and stays on the screen;
 *  on a phone it rises from the bottom as a sheet. Pressing anywhere else, or Escape, puts it away. */
function Pop({ at, onClose, children, tall, wide }: { at?: Rect; onClose: () => void; children: ReactNode; tall?: boolean; wide?: boolean }) {
  const phone = usePhone()
  const el = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (phone || !el.current) return
    const place = () => {
      const p = el.current!; const w = p.offsetWidth, h = p.offsetHeight, W = innerWidth, H = innerHeight, gap = 10
      if (!at) { setPos({ left: Math.round((W - w) / 2), top: Math.max(16, Math.round((H - h) / 3)) }); return }
      let left = at.x + at.w + gap
      if (left + w > W - 12) left = at.x - w - gap
      if (left < 12) left = Math.min(Math.max(12, at.x), W - w - 12)
      let top = at.y - 12
      if (left < at.x + at.w && left + w > at.x) top = at.y + at.h + gap // it sits over the thing: go under it instead
      setPos({ left: Math.round(left), top: Math.round(Math.max(12, Math.min(top, H - h - 12))) })
    }
    place()
    const ro = new ResizeObserver(place); ro.observe(el.current)
    return () => ro.disconnect()
  }, [phone, at?.x, at?.y, at?.w, at?.h])
  useEffect(() => {
    if (phone) return
    const down = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!t.closest('.hpop, .toasts')) onClose() }
    // After this press has finished, so the press that opened it does not also close it.
    const id = setTimeout(() => window.addEventListener('pointerdown', down, true), 0)
    return () => { clearTimeout(id); window.removeEventListener('pointerdown', down, true) }
  }, [phone, onClose])
  if (phone) return <Sheet onClose={onClose} tall={tall} className="hrs-sheet">{children}</Sheet>
  return createPortal(<div ref={el} className={`hpop ${wide ? 'wide' : ''} ${pos ? 'placed' : ''}`} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }} role="dialog">{children}</div>, document.body)
}
