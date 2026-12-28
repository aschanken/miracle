// The month, the year and the list: the calendar seen by days rather than by hours.
import { B } from './B'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../sigils'
import { tick } from '../../phone'
import type { HoursWatch } from '../../api'
import { addDays, addMonths, bars, clock, clockShort, dayNumber, lay, monthGrid, monthStart, range, say, today, when, type Laid } from './dates'
import { byDay, dayAt, drag, ghostOf, rectOf, startMinOf, useHours, watchMark, watchesOn, type OnWatch } from './ctx'
import { at as atDay } from './dates'
import { WatchDayActs } from './Setup'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
export const WatchMarks = ({ on, small }: { on: OnWatch[]; small?: boolean }) => <>{on.map(({ w, changed, note }) => (
  <i key={w.id} className={`hw-mark ${small ? 'small' : ''} ${changed ? 'changed' : ''}`} style={css({ '--w': w.color })} title={watchSay(w) + (note ? ` (${note})` : changed ? ' (changed for this day)' : '')} data-own>{watchMark(w)}</i>
))}</>
/** "B shift, 7 AM to 7 AM the next day" */
export const watchSay = (w: HoursWatch, day?: string) => {
  const a = atDay(day ?? today(), startMinOf(w)), b = new Date(a.getTime() + w.hours * 3600000)
  return `${w.mine ? '' : (w.ownerName ?? w.owner) + ': '}${w.name}, ${clock(a)} to ${clock(b)}${w.hours >= 24 ? ' the next day' : ''}`
}

// ── month ───────────────────────────────────────────────────────────────────
export function Month() {
  const { view, laid, day, first, goto, colorOf, begin, setOpen, shift, draft, cal, fresh } = useHours()
  const days = useMemo(() => monthGrid(day, first), [day.slice(0, 7), first])
  const weeks = days.length / 7
  const month = day.slice(0, 7), t = today()
  const grid = useRef<HTMLDivElement>(null)
  const [rows, setRows] = useState(4)
  useLayoutEffect(() => {
    const el = grid.current; if (!el) return
    const measure = () => setRows(Math.max(1, Math.floor((el.clientHeight / weeks - 30) / 22)))
    measure()
    const ro = new ResizeObserver(measure); ro.observe(el)
    return () => ro.disconnect()
  }, [weeks])
  // which way the page turned, so the new month slides in from that side
  const was = useRef(month)
  const dir = month > was.current ? 'next' : month < was.current ? 'prev' : ''
  useEffect(() => { was.current = month }, [month])

  const all = useMemo(() => draft ? [...laid.filter((l) => l.e.id !== draft.id), lay(ghostOf(draft, cal(draft.calendar)?.color ?? '#888'))] : laid, [laid, draft])
  const [sel, setSel] = useState<{ a: string; b: string } | null>(null)
  const [moving, setMoving] = useState<{ id: string; by: number; x: number; y: number; title: string } | null>(null)

  const pressDay = (e: React.PointerEvent, d: string) => {
    if (e.pointerType !== 'mouse' || (e.target as HTMLElement).closest('button, a')) return
    let last = d
    drag(e, {
      move: (ev) => { const over = dayAt(ev.clientX, ev.clientY); if (over) { last = over; setSel({ a: d < over ? d : over, b: d < over ? over : d }) } },
      end: (ev, moved) => {
        setSel(null)
        const a = d < last ? d : last, b = d < last ? last : d
        const cell = document.querySelector(`.hm-day[data-day="${moved ? last : d}"]`)
        if ((ev.target as HTMLElement).closest?.('.hm')) begin({ day: a, endDay: b, allDay: true }, cell ? rectOf(cell) : undefined)
      },
    })
  }
  const pressEntry = (e: React.PointerEvent, l: Laid) => {
    const el = e.currentTarget
    if (e.pointerType !== 'mouse' || !l.e.canEdit || l.e.id === '~draft') return
    e.stopPropagation()
    const from = dayAt(e.clientX, e.clientY) ?? l.from
    drag(e, {
      move: (ev) => { const over = dayAt(ev.clientX, ev.clientY); setMoving({ id: l.e.id, by: over ? dayNumber(over) - dayNumber(from) : 0, x: ev.clientX, y: ev.clientY, title: l.e.title }) },
      end: (ev, moved) => {
        setMoving(null)
        if (!moved) return
        suppress.current = true; setTimeout(() => { suppress.current = false }, 0)
        const over = dayAt(ev.clientX, ev.clientY); const by = over ? dayNumber(over) - dayNumber(from) : 0
        if (!by) return
        if (l.allDay) shift(l.e, { start: addDays(l.e.start, by), end: addDays(l.e.end, by) })
        else { const a = new Date(l.start), b = new Date(l.end); a.setDate(a.getDate() + by); b.setDate(b.getDate() + by); shift(l.e, { start: a.toISOString(), end: b.toISOString() }) }
      },
    })
    void el
  }
  const suppress = useRef(false)

  return (
    <div className="hm" data-own>
      <div className="hm-names">{days.slice(0, 7).map((d) => <span key={d}>{say.wd(d)}</span>)}</div>
      <div ref={grid} key={month} className={`hm-grid turn-${dir}`} style={css({ '--weeks': weeks, '--rows': rows })}>
        {range(days[0], weeks).map((_, wi) => {
          const wk = days.slice(wi * 7, wi * 7 + 7)
          const bs = bars(all, wk)
          const used: number[][] = wk.map(() => [])
          for (const b of bs) for (let i = b.from; i <= b.to; i++) used[i].push(b.lane)
          const timed = wk.map((d, i) => all.filter((l) => !l.allDay && l.days === 1 && l.from === d).sort((a, b) => a.startMin - b.startMin).map((l) => { let lane = 0; while (used[i].includes(lane)) lane++; used[i].push(lane); return { l, lane } }))
          const over = used.map((u) => u.length > 0 && Math.max(...u) > rows - 1)
          for (let pass = 0; pass < 2; pass++) for (const b of bs) if (b.lane === rows - 1) { let any = false; for (let i = b.from; i <= b.to; i++) any ||= over[i]; if (any) for (let i = b.from; i <= b.to; i++) over[i] = true }
          const shown = (lane: number, from: number, to: number) => { for (let i = from; i <= to; i++) if (over[i] ? lane >= rows - 1 : lane > rows - 1) return false; return true }
          const hidden = wk.map((_d, i) => over[i] ? used[i].filter((lane) => lane >= rows - 1).length : 0)
          return (
            <div className="hm-week" key={wk[0]}>
              {wk.map((d, i) => {
                const on = watchesOn(view.watches, d)
                const inSel = sel && d >= sel.a && d <= sel.b
                return (
                  <div key={d} data-day={d} className={`hm-day ${d.slice(0, 7) !== month ? 'out' : ''} ${d === t ? 'today' : ''} ${d < t ? 'past' : ''} ${on.length ? 'watch' : ''} ${inSel ? 'sel' : ''}`}
                    style={css({ gridColumn: i + 1, ...(on.length ? { '--w': on[0].w.color } : {}) })} onPointerDown={(e) => pressDay(e, d)}
                    onClick={(e) => { if ((e.nativeEvent as PointerEvent).pointerType === 'mouse' || (e.target as HTMLElement).closest('button')) return; begin({ day: d, endDay: d, allDay: true }, rectOf(e.currentTarget)) }}>
                    <div className="hm-date">
                      <B className="hm-num" onClick={() => goto(d, 'day')} title={say.full(d)} aria-label={say.full(d)}>{d.endsWith('-01') ? <em>{say.monthShort(d)} </em> : null}{+d.slice(8)}</B>
                      <span className="hm-marks"><WatchMarks on={on} /></span>
                    </div>
                    {hidden[i] > 0 && <B className="hm-more" style={css({ top: `calc(30px + ${(rows - 1) * 22}px)` })} onClick={(e) => setOpen({ kind: 'day', day: d, at: rectOf(e.currentTarget.closest('.hm-day')!) })}>{hidden[i]} more</B>}
                  </div>
                )
              })}
              {bs.filter((b) => shown(b.lane, b.from, b.to)).map((b) => (
                <B key={b.l.e.id + wk[0]} data-entry={b.l.e.id} className={`he he-bar ${b.before ? 'cut-l' : ''} ${b.after ? 'cut-r' : ''} ${b.l.to < t ? 'past' : ''} ${b.l.e.id === '~draft' || b.l.e.id === draft?.id ? 'ghost' : ''} ${moving?.id === b.l.e.id ? 'lifted' : ''} ${fresh.has(b.l.e.id) ? 'fresh' : ''}`}
                  style={css({ gridColumn: `${b.from + 1} / ${b.to + 2}`, gridRow: b.lane + 2, '--c': colorOf(b.l.e) })} title={`${b.l.e.title} · ${when(b.l, true)}`}
                  onPointerDown={(e) => pressEntry(e, b.l)} onClick={(e) => { e.stopPropagation(); if (!suppress.current && b.l.e.id !== '~draft') setOpen({ kind: 'entry', id: b.l.e.id, at: rectOf(e.currentTarget) }) }}>
                  {!b.l.allDay && !b.before && <time>{clockShort(b.l.start)}</time>}<span>{b.l.e.title}</span>
                </B>
              ))}
              {timed.flatMap((list, i) => list.filter(({ lane }) => shown(lane, i, i)).map(({ l, lane }) => (
                <B key={l.e.id} data-entry={l.e.id} className={`he he-dot ${l.end.getTime() < Date.now() ? 'past' : ''} ${l.e.id === '~draft' || l.e.id === draft?.id ? 'ghost' : ''} ${moving?.id === l.e.id ? 'lifted' : ''} ${fresh.has(l.e.id) ? 'fresh' : ''}`}
                  style={css({ gridColumn: i + 1, gridRow: lane + 2, '--c': colorOf(l.e) })} title={`${l.e.title} · ${when(l, true)}`}
                  onPointerDown={(e) => pressEntry(e, l)} onClick={(e) => { e.stopPropagation(); if (!suppress.current && l.e.id !== '~draft') setOpen({ kind: 'entry', id: l.e.id, at: rectOf(e.currentTarget) }) }}>
                  <i /><time>{clockShort(l.start)}</time><span>{l.e.title}</span>
                </B>
              )))}
            </div>
          )
        })}
      </div>
      {moving && <div className="he-carry" style={{ left: moving.x + 12, top: moving.y + 10 }}>{moving.title}{moving.by ? <em>{moving.by > 0 ? '+' : ''}{moving.by} {Math.abs(moving.by) === 1 ? 'day' : 'days'}</em> : null}</div>}
    </div>
  )
}

// ── the phone's month: dots above, the chosen day below ─────────────────────
export function MonthPhone() {
  const { view, laid, day, first, goto, colorOf } = useHours()
  const days = useMemo(() => monthGrid(day, first), [day.slice(0, 7), first])
  const index = useMemo(() => byDay(laid), [laid])
  const month = day.slice(0, 7), t = today()
  const was = useRef(month)
  const dir = month > was.current ? 'next' : month < was.current ? 'prev' : ''
  useEffect(() => { was.current = month }, [month])
  const touch = useRef<{ x: number; y: number } | null>(null)
  return (
    <div className="hp" data-own>
      <div className="hp-top"
        onTouchStart={(e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY } }}
        onTouchEnd={(e) => { const s = touch.current; touch.current = null; if (!s) return; const dx = e.changedTouches[0].clientX - s.x, dy = e.changedTouches[0].clientY - s.y; if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.6) { tick(); goto(monthStart(addMonths(day, dx < 0 ? 1 : -1))) } }}>
        <div className="hm-names">{days.slice(0, 7).map((d) => <span key={d}>{say.wdNarrow(d)}</span>)}</div>
        <div key={month} className={`hp-grid turn-${dir}`}>
          {days.map((d) => {
            const on = watchesOn(view.watches, d)
            const list = index.get(d) ?? []
            const colors = [...new Set(list.map((l) => colorOf(l.e)))].slice(0, 4)
            return (
              <B key={d} className={`hp-day ${d.slice(0, 7) !== month ? 'out' : ''} ${d === t ? 'today' : ''} ${d === day ? 'on' : ''} ${on.length ? 'watch' : ''}`} style={css(on.length ? { '--w': on[0].w.color } : {})}
                aria-label={`${say.full(d)}${on.length ? ', ' + on.map((o) => o.w.name).join(', ') : ''}${list.length ? `, ${list.length} ${list.length === 1 ? 'entry' : 'entries'}` : ''}`} aria-pressed={d === day}
                onClick={() => { tick(); goto(d) }}>
                <b>{+d.slice(8)}</b>
                <span className="hp-dots">{colors.map((c) => <i key={c} style={{ background: c }} />)}</span>
              </B>
            )
          })}
        </div>
      </div>
      <DayList day={day} />
    </div>
  )
}

/** One day said in full: who is at work, what is on, and a way to add to it. */
export function DayList({ day, bare }: { day: string; bare?: boolean }) {
  const { view, laid, colorOf, setOpen, begin, cal } = useHours()
  const on = watchesOn(view.watches, day)
  const list = useMemo(() => laid.filter((l) => l.from <= day && l.to >= day).sort((a, b) => (a.allDay === b.allDay ? a.start.getTime() - b.start.getTime() : a.allDay ? -1 : 1)), [laid, day])
  return (
    <div className={`hd ${bare ? 'bare' : ''}`} data-own>
      {!bare && <h3><span>{say.near(day)}</span>{say.near(day) !== say.day(day) && <small>{say.day(day)}</small>}</h3>}
      {on.map(({ w, changed, note }) => (
        <B key={w.id} className="hd-row hd-watch" style={css({ '--w': w.color })} onClick={(e) => setOpen({ kind: 'watch', id: w.id, at: rectOf(e.currentTarget) })}>
          <i className="hw-mark" style={css({ '--w': w.color })}>{watchMark(w)}</i>
          <span><b>{w.mine ? `You’re on ${w.name}` : `${w.ownerName ?? w.owner} is on ${w.name}`}</b><small>{clock(atDay(day, startMinOf(w)))} to {clock(new Date(atDay(day, startMinOf(w)).getTime() + w.hours * 3600000))}{w.hours >= 24 ? ' ' + say.wd(addDays(day, 1)) : ''}{note ? ` · ${note}` : changed ? ' · changed for this day' : ''}</small></span>
        </B>
      ))}
      {list.map((l) => (
        <B key={l.e.id} className={`hd-row ${!l.allDay && l.end.getTime() < Date.now() ? 'past' : ''}`} style={css({ '--c': colorOf(l.e) })} onClick={(e) => setOpen({ kind: 'entry', id: l.e.id, at: rectOf(e.currentTarget) })}>
          <i className="hd-bar" />
          <span><b>{l.e.title}</b><small>{l.allDay ? (l.days > 1 ? when(l) : 'All day') : l.days > 1 ? when(l) : when(l)}{l.e.location ? ` · ${l.e.location}` : ''}</small></span>
          <em>{cal(l.e.calendar)?.name}</em>
        </B>
      ))}
      {!list.length && !on.length && <p className="hd-none">Nothing planned.</p>}
      <B className="hd-add" onClick={(e) => begin({ day, endDay: day, allDay: true }, rectOf(e.currentTarget))}><Icon name="plus" size={16} />Add to {say.near(day) === say.day(day) ? say.md(day) : say.near(day).toLowerCase()}</B>
      <WatchDayActs day={day} />
    </div>
  )
}

// ── year: every day at once, the working days filled in ─────────────────────
export function Year() {
  const { view, laid, day, first, goto, colorOf } = useHours()
  const year = day.slice(0, 4), t = today()
  const index = useMemo(() => byDay(laid), [laid])
  const months = range(`${year}-01-01`, 12).map((_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`)
  const mine = view.watches.filter((w) => w.visible)
  return (
    <div className="hy" data-own>
      {months.map((m) => {
        const days = monthGrid(m, first)
        const worked = mine.length ? days.filter((d) => d.slice(0, 7) === m.slice(0, 7) && watchesOn([mine[0]], d).length).length : 0
        return (
          <section key={m} className={m.slice(0, 7) === t.slice(0, 7) ? 'now' : ''}>
            <B className="hy-name" onClick={() => goto(m.slice(0, 7) === t.slice(0, 7) ? t : m, 'month')}>{say.month(m)}{worked ? <small>{worked} {worked === 1 ? 'shift' : 'shifts'}</small> : null}</B>
            <div className="hy-grid">
              {days.slice(0, 7).map((d) => <span key={d}>{say.wdNarrow(d)}</span>)}
              {days.map((d) => {
                if (d.slice(0, 7) !== m.slice(0, 7)) return <i key={d} />
                const on = watchesOn(view.watches, d), list = index.get(d) ?? []
                return (
                  <B key={d} className={`hy-day ${on.length ? 'watch' : ''} ${on.some((o) => o.changed) ? 'changed' : ''} ${d === t ? 'today' : ''} ${list.length ? 'has' : ''}`} style={css({ ...(on.length ? { '--w': on[0].w.color } : {}), ...(list.length ? { '--c': colorOf(list[0].e) } : {}) })}
                    title={[say.full(d), ...on.map((o) => o.w.name), ...list.slice(0, 6).map((l) => `${l.allDay ? '' : clock(l.start) + ' '}${l.e.title}`)].join('\n')} onClick={() => goto(d, 'day')}>{+d.slice(8)}</B>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}

// ── list: what is coming, in order ──────────────────────────────────────────
export function List() {
  const { view, laid, day, colorOf, setOpen, cal, begin } = useHours()
  const [q, setQ] = useState('')
  const index = useMemo(() => {
    const words = q.trim().toLowerCase()
    return byDay(words ? laid.filter((l) => `${l.e.title} ${l.e.location ?? ''} ${l.e.notes ?? ''} ${cal(l.e.calendar)?.name ?? ''}`.toLowerCase().includes(words)) : laid)
  }, [laid, q])
  const days = range(day, Math.max(1, Math.min(120, dayNumber(view.to) - dayNumber(day)))).filter((d) => index.has(d))
  const t = today()
  return (
    <div className="hl" data-own>
      <label className="hl-find"><Icon name="search" size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an entry" aria-label="Find an entry" /></label>
      {days.map((d) => {
        const on = watchesOn(view.watches, d)
        return (
          <section key={d} className={d === t ? 'today' : ''}>
            <header><b>{+d.slice(8)}</b><span>{say.wd(d)}<small>{d === t ? 'Today' : say.monthShort(d)}</small></span><span className="hm-marks"><WatchMarks on={on} /></span></header>
            <div>
              {index.get(d)!.sort((a, b) => (a.allDay === b.allDay ? a.start.getTime() - b.start.getTime() : a.allDay ? -1 : 1)).map((l) => (
                <B key={l.e.id} className="hd-row" style={css({ '--c': colorOf(l.e) })} onClick={(e) => setOpen({ kind: 'entry', id: l.e.id, at: rectOf(e.currentTarget) })}>
                  <i className="hd-bar" /><span><b>{l.e.title}</b><small>{l.allDay ? (l.days > 1 ? when(l) : 'All day') : when(l)}{l.e.location ? ` · ${l.e.location}` : ''}</small></span><em>{cal(l.e.calendar)?.name}</em>
                </B>
              ))}
            </div>
          </section>
        )
      })}
      {!days.length && <div className="hl-none"><p>{q ? 'Nothing matches.' : 'Nothing is planned from here on.'}</p>{!q && <button className="primary" onClick={(e) => begin({ day, endDay: day, allDay: true }, rectOf(e.currentTarget), true)}><Icon name="plus" size={15} />New entry</button>}</div>}
    </div>
  )
}
