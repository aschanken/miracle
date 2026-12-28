// The week and the day: hours down the side, one column per day. Drag on an empty stretch to write an entry,
// drag an entry to move it, pull its foot to make it longer.
import { B } from './B'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HoursWatch } from '../../api'
import { watchDay } from '../../../../shared/hours'
import { addDays, at, bars, clock, clockOf, columns, lay, say, span, today, when, type Laid } from './dates'
import { dayAt, drag, ghostOf, rectOf, startMinOf, useHours, watchesOn } from './ctx'
import { WatchMarks, watchSay } from './Month'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
const snap = (m: number, to = 15) => Math.round(m / to) * to
/** The stretches of a day that a watch covers: its own shift, and the tail of one that began the day before. */
function watchSpans(watches: HoursWatch[], day: string): { w: HoursWatch; from: number; to: number; starts: boolean; ends: boolean }[] {
  const out: { w: HoursWatch; from: number; to: number; starts: boolean; ends: boolean }[] = []
  for (const w of watches) {
    if (!w.visible) continue
    const start = startMinOf(w), len = w.hours * 60
    for (let k = 0; k <= Math.ceil(len / 1440); k++) {
      if (!watchDay(w, addDays(day, -k)).on) continue
      const from = start - k * 1440, to = from + len
      if (to <= 0 || from >= 1440) continue
      out.push({ w, from: Math.max(0, from), to: Math.min(1440, to), starts: from >= 0, ends: to <= 1440 })
    }
  }
  return out
}

export function Grid({ days }: { days: string[] }) {
  const { view, laid, colorOf, begin, setOpen, shift, draft, cal, goto, phone, fresh, mode } = useHours()
  const hh = phone ? 54 : 46
  const t = today()
  const scroller = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const i = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(i) }, [])
  // open on the part of the day that matters: a little before now, or before breakfast
  useLayoutEffect(() => { const el = scroller.current; if (el) el.scrollTop = Math.max(0, (days.includes(t) && now.getHours() >= 7 ? Math.min(now.getHours() - 1.5, 15) : 6.25) * hh) }, [mode, hh])

  const all = useMemo(() => draft ? [...laid.filter((l) => l.e.id !== draft.id), lay(ghostOf(draft, cal(draft.calendar)?.color ?? '#888'))] : laid, [laid, draft])
  const bs = useMemo(() => bars(all, days), [all, days.join()])
  const lanes = bs.reduce((n, b) => Math.max(n, b.lane + 1), 0)
  const [making, setMaking] = useState<{ day: string; a: number; b: number } | null>(null)
  const [adj, setAdj] = useState<{ id: string; day: string; a: number; b: number } | null>(null)
  const suppress = useRef(false)

  const minAt = (col: Element, y: number) => Math.max(0, Math.min(1440, ((y - col.getBoundingClientRect().top) / hh) * 60))
  const pressCol = (e: React.PointerEvent, d: string) => {
    if (e.pointerType !== 'mouse' || (e.target as HTMLElement).closest('.hg-ent')) return
    const col = e.currentTarget, a0 = snap(minAt(col, e.clientY) - 7)
    drag(e, {
      move: (ev) => { const m = snap(minAt(col, ev.clientY)); setMaking({ day: d, a: Math.min(a0, m), b: Math.max(a0 + 15, m) }) },
      end: (ev, moved) => {
        const m = snap(minAt(col, ev.clientY))
        const a = moved ? Math.min(a0, m) : snap(a0, 30), b = moved ? Math.max(a0 + 15, m) : Math.min(1440, snap(a0, 30) + 60)
        setMaking(null)
        const r = rectOf(col)
        begin({ day: d, endDay: d, startMin: a, endMin: b, allDay: false, touched: true }, { x: r.x, y: r.y + (a / 60) * hh, w: r.w, h: ((b - a) / 60) * hh })
      },
    })
  }
  const pressEntry = (e: React.PointerEvent, l: Laid, resize: boolean) => {
    if (e.pointerType !== 'mouse' || !l.e.canEdit || l.e.id === '~draft') return
    e.stopPropagation()
    const col = (e.currentTarget as HTMLElement).closest('.hg-col')!
    const grab = minAt(col, e.clientY) - l.startMin, dur = l.endMin - l.startMin
    let last = { day: l.from, a: l.startMin, b: l.endMin }
    drag(e, {
      move: (ev) => {
        const over = dayAt(ev.clientX, ev.clientY) ?? last.day
        const here = document.querySelector(`.hg-col[data-day="${over}"]`) ?? col
        if (resize) last = { day: l.from, a: l.startMin, b: Math.max(l.startMin + 15, snap(minAt(col, ev.clientY))) }
        else { const a = Math.max(0, Math.min(1440 - 15, snap(minAt(here, ev.clientY) - grab))); last = { day: over, a, b: a + dur } }
        setAdj({ id: l.e.id, ...last })
      },
      end: (_ev, moved) => {
        setAdj(null)
        if (!moved) return
        suppress.current = true; setTimeout(() => { suppress.current = false }, 0)
        if (last.day === l.from && last.a === l.startMin && last.b === l.endMin) return
        const a = at(last.day, last.a)
        shift(l.e, { start: a.toISOString(), end: new Date(a.getTime() + (last.b - last.a) * 60000).toISOString() })
      },
    })
  }

  return (
    <div className={`hg n${days.length}`} style={css({ '--n': days.length, '--hh': `${hh}px` })} data-own>
      <div className="hg-head">
        <div className="hg-gut" />
        {days.map((d) => (
          <div key={d} className={`hg-name ${d === t ? 'today' : ''}`}>
            <B className="" onClick={() => goto(d, 'day')} title={say.full(d)}><span>{say.wd(d)}</span><b>{+d.slice(8)}</b></B>
            <span className="hm-marks"><WatchMarks on={watchesOn(view.watches, d)} /></span>
          </div>
        ))}
      </div>
      <div className="hg-all" style={css({ '--lanes': Math.max(1, lanes) })}>
        <div className="hg-gut"><span>all day</span></div>
        {days.map((d, i) => <div key={d} data-day={d} className={`hg-allcell ${d === t ? 'today' : ''}`} style={css({ gridColumn: i + 2 })} onClick={(e) => begin({ day: d, endDay: d, allDay: true, touched: true }, rectOf(e.currentTarget))} />)}
        {bs.map((b) => (
          <B key={b.l.e.id} className={`he he-bar ${b.before ? 'cut-l' : ''} ${b.after ? 'cut-r' : ''} ${b.l.e.id === '~draft' || b.l.e.id === draft?.id ? 'ghost' : ''} ${fresh.has(b.l.e.id) ? 'fresh' : ''}`} style={css({ gridColumn: `${b.from + 2} / ${b.to + 3}`, gridRow: b.lane + 1, '--c': colorOf(b.l.e) })}
            title={`${b.l.e.title} · ${when(b.l, true)}`} onClick={(e) => { e.stopPropagation(); if (b.l.e.id !== '~draft') setOpen({ kind: 'entry', id: b.l.e.id, at: rectOf(e.currentTarget) }) }}>
            {!b.l.allDay && !b.before && <time>{clock(b.l.start)}</time>}<span>{b.l.e.title}</span>
          </B>
        ))}
      </div>
      <div className="hg-scroll" ref={scroller}>
        <div className="hg-body">
          <div className="hg-hours">{Array.from({ length: 23 }, (_, i) => <span key={i} style={{ top: (i + 1) * hh }}>{clockOf((i + 1) * 60)}</span>)}</div>
          {days.map((d) => {
            const items = all.filter((l) => !l.allDay && l.days === 1 && l.from === d && l.e.id !== adj?.id).map((l) => ({ l, top: l.startMin, bottom: Math.max(l.endMin, l.startMin + 24) }))
            const cols = columns(items)
            const moving = adj && adj.day === d ? all.find((l) => l.e.id === adj.id) : undefined
            return (
              <div key={d} data-day={d} className={`hg-col ${d === t ? 'today' : ''} ${d < t ? 'past' : ''}`} onPointerDown={(e) => pressCol(e, d)}
                onClick={(e) => { if ((e.nativeEvent as PointerEvent).pointerType === 'mouse' || (e.target as HTMLElement).closest('.hg-ent')) return; const a = snap(minAt(e.currentTarget, e.clientY) - 15, 30); const r = rectOf(e.currentTarget); begin({ day: d, endDay: d, startMin: a, endMin: Math.min(1440, a + 60), allDay: false, touched: true }, { x: r.x, y: r.y + (a / 60) * hh, w: r.w, h: hh }) }}>
                {watchSpans(view.watches, d).map((s) => (
                  <i key={s.w.id + s.from} className={`hg-watch ${s.starts ? 'starts' : ''} ${s.ends ? 'ends' : ''}`} style={css({ top: (s.from / 60) * hh, height: ((s.to - s.from) / 60) * hh, '--w': s.w.color })} title={watchSay(s.w, s.starts ? d : addDays(d, -1))}>
                    {s.starts && <em>{s.w.name} · on at {clockOf(s.from)}</em>}{s.ends && !s.starts && <em className="foot">off at {clockOf(s.to)}</em>}
                  </i>
                ))}
                {cols.map(({ l, col, cols: n }) => {
                  const h = Math.max(20, ((l.endMin - l.startMin) / 60) * hh - 2)
                  return (
                    <B key={l.e.id} data-entry={l.e.id} className={`hg-ent ${l.end.getTime() < now.getTime() ? 'past' : ''} ${l.e.id === '~draft' || l.e.id === draft?.id ? 'ghost' : ''} ${h < 34 ? 'short' : ''} ${fresh.has(l.e.id) ? 'fresh' : ''}`}
                      style={css({ top: (l.startMin / 60) * hh, height: h, left: `calc(${(col / n) * 100}% + 1px)`, width: `calc(${100 / n}% - 4px)`, '--c': colorOf(l.e) })} title={`${l.e.title} · ${when(l, true)}`}
                      onPointerDown={(e) => pressEntry(e, l, false)} onClick={(e) => { e.stopPropagation(); if (!suppress.current && l.e.id !== '~draft') setOpen({ kind: 'entry', id: l.e.id, at: rectOf(e.currentTarget) }) }}>
                      <b>{l.e.title}</b><time>{when(l)}</time>{l.e.location && h > 54 && <small>{l.e.location}</small>}
                      {l.e.canEdit && l.e.id !== '~draft' && <i className="hg-pull" onPointerDown={(e) => pressEntry(e, l, true)} />}
                    </B>
                  )
                })}
                {moving && adj && <div className="hg-ent lifted" style={css({ top: (adj.a / 60) * hh, height: Math.max(20, ((adj.b - adj.a) / 60) * hh - 2), left: 1, width: 'calc(100% - 4px)', '--c': colorOf(moving.e) })}><b>{moving.e.title}</b><time>{clockOf(adj.a)} – {clockOf(adj.b % 1440)}</time></div>}
                {making?.day === d && <div className="hg-ent making" style={css({ top: (making.a / 60) * hh, height: ((making.b - making.a) / 60) * hh - 2, left: 1, width: 'calc(100% - 4px)' })}><b>{clockOf(making.a)} – {clockOf(making.b % 1440)}</b><time>{span(making.b - making.a)}</time></div>}
                {d === t && <i className="hg-now" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * hh }} />}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
