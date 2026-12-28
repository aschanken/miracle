// The ground plan: a codebase drawn as rooms, each as large as its share of the code, with one mark for every feature
// that lives in it. A room nobody has read yet is hatched; while a model reads, the rooms fill in one by one. A lamp
// burns in each room, as bright as the share of its features somebody has seen work.
import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { FeatureState, MapArea, MapFeature } from '../../api'
import { STATES, plural, stateOf, tally } from './data'

/** One feature's state as a mark. The shape says it as well as the colour does. */
export const Pip = memo(function Pip({ state, size = 13, title }: { state: FeatureState; size?: number; title?: string }) {
  return (
    <svg className={`pip p-${state}`} viewBox="-8 -8 16 16" width={size} height={size} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      {title && <title>{title}</title>}
      {state === 'works' && <><circle r="7" className="f" /><path d="M-3.2,.2L-1,2.6L3.4,-2.4" className="k" /></>}
      {state === 'built' && <><circle r="6.2" /><circle r="2.9" className="f" /></>}
      {state === 'partly' && <><circle r="6.2" /><path d="M0,-6.2A6.2,6.2 0 0 0 0,6.2Z" className="f" /></>}
      {state === 'broken' && <><circle r="7" className="f" /><path d="M-2.6,-2.6L2.6,2.6M2.6,-2.6L-2.6,2.6" className="k" /></>}
      {state === 'planned' && <circle r="6.2" strokeDasharray="2.6 2.27" />}
      {state === 'unsure' && <><circle r="6.2" /><path d="M-2,-1.6a2.1,2.1 0 1 1 2.9,1.9Q0,.8 0,1.7M0,3.6V3.7" /></>}
    </svg>
  )
})

/** How many of each, and what the marks mean. With `onPick`, each one is a filter. */
export function Tally({ features, on, onPick, to }: { features: MapFeature[]; on?: FeatureState | null; onPick?: (s: FeatureState | null) => void; to?: (s: FeatureState) => { href: string; onClick: (e: React.MouseEvent) => void } }) {
  const n = tally(features)
  return (
    <div className="tally-row" role={onPick ? 'group' : undefined} aria-label="How far along the features are">
      {STATES.filter((s) => n[s.id] > 0).map((s) => {
        const body = <><Pip state={s.id} /><b>{n[s.id]}</b> {s.label.toLowerCase()}</>
        return onPick ? <button key={s.id} type="button" title={s.hint} aria-pressed={on === s.id} className={`tl ${on === s.id ? 'on' : ''}`} onClick={() => onPick(on === s.id ? null : s.id)}>{body}</button>
          : to ? <a key={s.id} className="tl" title={s.hint} {...to(s.id)}>{body}</a>
          : <span key={s.id} className="tl" title={s.hint}>{body}</span>
      })}
    </div>
  )
}

interface Box { x: number; y: number; w: number; h: number }
/** Squarified: rooms as near to square as the plan allows, largest first. */
export function layOut(weights: number[], W: number, H: number): Box[] {
  const total = weights.reduce((a, b) => a + b, 0) || 1
  const areas = weights.map((w) => (w / total) * W * H)
  const out: Box[] = []
  let x = 0, y = 0, w = W, h = H, i = 0
  const worst = (row: number[], side: number) => { const s = row.reduce((a, b) => a + b, 0); return Math.max((side * side * Math.max(...row)) / (s * s), (s * s) / (side * side * Math.min(...row))) }
  while (i < areas.length) {
    const side = Math.max(1, Math.min(w, h))
    let row = [areas[i]]
    while (i + row.length < areas.length && worst([...row, areas[i + row.length]], side) <= worst(row, side)) row = [...row, areas[i + row.length]]
    const s = row.reduce((a, b) => a + b, 0)
    if (w >= h) { const cw = s / h; let cy = y; for (const a of row) { out.push({ x, y: cy, w: cw, h: a / cw }); cy += a / cw } x += cw; w -= cw } else { const ch = s / w; let cx = x; for (const a of row) { out.push({ x: cx, y, w: a / ch, h: ch }); cx += a / ch } y += ch; h -= ch }
    i += row.length
  }
  return out
}

const kilo = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** The room that stands for the smallest parts when there are more than can be read at this size. */
export const REST = '+'
export function GroundPlan({ areas, features, height, step, on, onPick, hold, most = 99 }: {
  areas: MapArea[]; features: MapFeature[]; height: number
  /** what a reading is on just now, in the hub's words */
  step?: string
  on?: string | null; onPick: (area: string) => void
  /** only this state keeps its marks lit */
  hold?: FeatureState | null
  /** at most this many rooms; the smallest share one, picked as `REST` */
  most?: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const o = new ResizeObserver(() => setW(el.clientWidth))
    o.observe(el); setW(el.clientWidth)
    return () => o.disconnect()
  }, [])
  // Sizes are drawn on a gentler scale than lines, so a small part can still be read and pressed.
  const sorted = useMemo(() => [...areas].sort((a, b) => Number(/^everything-else$/.test(a.id)) - Number(/^everything-else$/.test(b.id)) || b.lines - a.lines), [areas])
  const [rooms, by] = useMemo(() => {
    const folded = sorted.length > most + 1 ? new Set(sorted.slice(most).map((a) => a.id)) : undefined
    const m = new Map<string, MapFeature[]>()
    for (const f of features) if (f.area) { const id = folded?.has(f.area) ? REST : f.area; m.set(id, [...(m.get(id) ?? []), f]) }
    if (!folded) return [sorted, m] as const
    const rest = sorted.slice(most), sum = (k: 'lines' | 'files') => rest.reduce((n, a) => n + a[k], 0)
    const one: MapArea = { ...rest[0], id: REST, name: `${rest.length} smaller parts`, paths: rest.map((a) => a.name), lines: sum('lines'), files: sum('files'), what: rest.some((a) => a.what) ? ' ' : undefined, changed: undefined }
    return [[...sorted.slice(0, most), one], m] as const
  }, [sorted, features, most])
  const boxes = useMemo(() => (w ? layOut(rooms.map((a) => Math.pow(Math.max(40, a.lines), 0.62)), w, height) : []), [rooms, w, height])
  if (!areas.length) return null
  return (
    <div ref={box} className="gp" style={{ height }} role="group" aria-label="The parts of the code, each as large as its share of it">
      {boxes.map((b, i) => {
        const a = rooms[i], mine = by.get(a.id) ?? [], n = tally(mine)
        const now = !!step && step.includes(a.name)
        const small = b.w < 104 || b.h < 58
        const fit = Math.max(3, Math.floor((b.w - 22) / 17) * Math.max(1, Math.floor((b.h - 48) / 17)))
        const order = STATES.flatMap((s) => mine.filter((f) => f.state === s.id))
        const marks = order.length > 0 && b.h >= (small ? 38 : 52)
        const lines = Math.max(1, Math.min(3, Math.floor((b.h - (small ? 12 : 34) - (marks ? (small ? 12 : 17) : 0)) / (small ? 13.5 : 18))))
        // A word wider than its room is set smaller; one still too wide is written up the wall.
        const word = small ? Math.max(...a.name.split(/[\s/-]+/).map((x) => x.length)) : 0
        const tight = word * 6.6 > b.w - 10
        const up = word * 5.6 > b.w - 9 && a.name.length * 5.7 < b.h - (marks ? 24 : 10)
        return (
          <button key={a.id} type="button" className={`gp-room ${a.what || mine.length ? '' : 'unread'} ${now ? 'now' : ''} ${on === a.id ? 'on' : ''} ${small ? 'small' : ''} ${on && on !== a.id ? 'off' : ''}`}
            style={{ left: b.x, top: b.y, width: b.w - 3, height: b.h - 3, '--lit': mine.length ? (n.works ?? 0) / mine.length : 0 } as CSSProperties} aria-pressed={on === undefined ? undefined : on === a.id} onClick={() => onPick(a.id)}
            title={`${a.name}\n${a.paths.slice(0, 4).join(', ')}${a.paths.length > 4 ? '…' : ''}\n${plural(a.files, 'file')}, ${plural(a.lines, 'line')}${mine.length ? `\n${STATES.filter((s) => n[s.id]).map((s) => `${n[s.id]} ${s.label.toLowerCase()}`).join(', ')}` : a.what ? '' : '\nNot read yet'}${a.changed ? `\n${plural(a.changed, 'commit')} since it was read` : ''}`}>
            {b.w > 26 && <span className={`gp-name ${tight ? 'tight' : ''} ${up ? 'up' : ''}`} style={{ WebkitLineClamp: lines }} data-own={a.id === REST ? undefined : ''}>{a.name.split('/').map((x, k) => <Fragment key={k}>{k > 0 && <>/<wbr /></>}{x}</Fragment>)}</span>}
            {!small && <span className="gp-size">{kilo(a.lines)} lines{a.changed ? <em> · {a.changed} newer</em> : ''}</span>}
            {marks && <span className="gp-pips">{order.slice(0, order.length > fit ? fit - 1 : fit).map((f) => <span key={f.id} className={hold && hold !== f.state ? 'dimmed' : ''}><Pip state={f.state} size={small ? 9 : 12} /></span>)}{order.length > fit && <small>+{order.length - fit + 1}</small>}</span>}
            {small && !!a.changed && <i className="gp-new" />}
          </button>
        )
      })}
    </div>
  )
}

/** Commits a week for half a year, oldest first. One tone; the count is said on hover and in the line beside it. */
export function Weeks({ weeks, height = 40 }: { weeks: number[]; height?: number }) {
  const max = Math.max(1, ...weeks)
  const start = (i: number) => new Date(Date.now() - (weeks.length - 1 - i) * 7 * 864e5).toLocaleDateString([], { day: 'numeric', month: 'short' })
  const active = weeks.filter(Boolean).length
  return (
    <figure className="weeks" aria-label={`Commits a week over the last ${weeks.length} weeks: active in ${active} of them, at most ${max} in one week`}>
      <div style={{ height }}>{weeks.map((n, i) => <span key={i} title={`Week of ${start(i)}: ${plural(n, 'commit')}`}><i style={{ height: n ? `${Math.max(8, (n / max) * 100)}%` : 0 }} /></span>)}</div>
      <figcaption><span>{start(0)}</span><span>now</span></figcaption>
    </figure>
  )
}
export { stateOf }
