// How far a goal is broken down: one thread with three knots, and a small tree beside it that splits into finer
// branches as the thumb moves. Drag it, tap a knot, or use the arrow keys. Nothing is sent while it moves: the choice
// goes out when the finger lifts (or a moment after the last key), and the thumb is already where it will be.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { GoalDetail } from '../../api'
import { tick } from '../../phone'
import './detail.css'

export const STOPS: GoalDetail[] = ['broad', 'even', 'fine']
export const LEVEL: Record<GoalDetail, { name: string; line: string; asks: string }> = {
  broad: { name: 'Big pieces', line: 'A few large tasks, only the main moves.', asks: 'Up to 3 questions.' },
  even: { name: 'In between', line: 'Tasks you can finish and check one at a time.', asks: 'Up to 6 questions.' },
  fine: { name: 'Every step', line: 'Many small tasks, down to single actions.', asks: 'Up to 9 questions.' },
}
/** Is `to` a finer cut than `from`? */
export const finer = (from: GoalDetail, to: GoalDetail) => STOPS.indexOf(to) > STOPS.indexOf(from)

/** The level a tree is being cut to, kept while this tab lives: the hub says that it is redrawing, not where to. */
const aims = new Map<string, GoalDetail>()
export function useAim(key: string): [GoalDetail | undefined, (d: GoalDetail | undefined) => void] {
  const [aim, set] = useState<GoalDetail | undefined>(() => aims.get(key))
  return [aim, (d) => { if (d) aims.set(key, d); else aims.delete(key); set(d) }]
}

// ── the small tree ───────────────────────────────────────────────────────────
// The goal on top and three big pieces under it are always there. Five knots grow out of those on the way to
// "in between", and eight more out of those on the way to "every step". p is the knot each one grows from.
const GOAL = { x: 36, y: 5 }
const KNOTS: { x: number; y: number; p: number; row: number; i: number; of: number }[] = [
  { x: 14, y: 17, p: -1 }, { x: 36, y: 17, p: -1 }, { x: 58, y: 17, p: -1 },
  { x: 7, y: 29, p: 0 }, { x: 21, y: 29, p: 0 }, { x: 36, y: 29, p: 1 }, { x: 51, y: 29, p: 2 }, { x: 65, y: 29, p: 2 },
  { x: 3, y: 41, p: 3 }, { x: 11, y: 41, p: 3 }, { x: 21, y: 41, p: 4 }, { x: 31, y: 41, p: 5 }, { x: 41, y: 41, p: 5 }, { x: 51, y: 41, p: 6 }, { x: 61, y: 41, p: 7 }, { x: 69, y: 41, p: 7 },
].map((k, n) => { const row = n < 3 ? 0 : n < 8 ? 1 : 2, first = [0, 3, 8][row], of = [3, 5, 8][row]; return { ...k, row, i: n - first, of } })
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
const ease = (v: number) => 1 - (1 - v) ** 3

/** The tree at `t`: 0 is big pieces, 1 in between, 2 every step, and anything between is the tree on its way. */
export function Twig({ t, width = 72, height = 46 }: { t: number; width?: number; height?: number }) {
  const at = clamp(t, 0, 2)
  const seen: { x: number; y: number; r: number; e: number }[] = []
  for (const k of KNOTS) {
    // the knots of a row do not all come out at once: they run along it, left to right
    const e = k.row === 0 ? 1 : ease(clamp((at - (k.row - 1) - (k.i / (k.of - 1)) * 0.3) / 0.7))
    const from = k.p < 0 ? GOAL : seen[k.p]
    const r = (k.row === 0 ? 3.3 - 0.35 * at : k.row === 1 ? 2.7 - 0.2 * clamp(at - 1) : 2.2) * (k.row === 0 ? 1 : e)
    seen.push({ x: k.row === 0 ? k.x : from.x + (k.x - from.x) * e, y: k.row === 0 ? k.y : from.y + (k.y - from.y) * e, r, e })
  }
  const f = (n: number) => n.toFixed(2)
  return (
    <svg className="gt-sprig gv-twig" width={width} height={height} viewBox="0 0 72 46" aria-hidden>
      {/* a small tree stands in the middle of its box, and sinks into place as it grows */}
      <g transform={`translate(0 ${f((2 - at) * 6)})`}>
      {KNOTS.map((k, n) => {
        const a = seen[n], b = k.p < 0 ? GOAL : seen[k.p]
        if (a.e < 0.02) return null
        const my = (a.y + b.y) / 2
        return <path key={n} className="sl" style={{ opacity: a.e }} d={`M${f(a.x)},${f(a.y)}C${f(a.x)},${f(my)} ${f(b.x)},${f(my)} ${f(b.x)},${f(b.y)}`} />
      })}
      <path className="sg" d={`M${GOAL.x},${GOAL.y - 4}l4,4l-4,4l-4,-4Z`} />
      {KNOTS.map((k, n) => seen[n].e >= 0.02 && <circle key={n} className={`sd r${k.row}`} cx={f(seen[n].x)} cy={f(seen[n].y)} r={f(seen[n].r)} style={{ opacity: Math.min(1, seen[n].e * 1.6) }} />)}
      </g>
    </svg>
  )
}

// ── the slider ───────────────────────────────────────────────────────────────
interface Props {
  /** the level the goal has now */
  value: GoalDetail
  /** the level it is on its way to: being cut to, or cut and waiting for a yes */
  toward?: GoalDetail
  /** it is being cut this moment */
  busy?: boolean
  onChange: (d: GoalDetail) => void
  /** said under the words for the stop: what choosing it does here */
  note?: (d: GoalDetail) => ReactNode
  /** beside: the words stand next to the thread. bubble: they show under it while it is held, pointed at or has the keys */
  words?: 'beside' | 'bubble'
  disabled?: boolean
  label?: string
}
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

export function Detail({ value, toward, busy, onChange, note, words = 'beside', disabled, label = 'Level of detail' }: Props) {
  const shown = toward ?? value
  const [at, setAt] = useState(() => STOPS.indexOf(shown))
  const [pos, setPos] = useState(at)
  const [held, setHeld] = useState(false)
  const [near, setNear] = useState(at)
  const rail = useRef<HTMLSpanElement>(null)
  const s = useRef({ pos: at, v: 0, to: at, raf: 0, last: 0, held: false, at, near: at, timer: 0, shown, onChange }).current
  s.shown = shown; s.onChange = onChange; s.at = at
  const id = useId()

  // the thumb is on a spring: loose when it settles on a knot, tight while it follows a finger
  const kick = () => {
    if (s.raf) return
    if (still()) { s.pos = s.to; s.v = 0; setPos(s.pos); return }
    s.last = performance.now()
    const step = (now: number) => {
      const dt = Math.min(0.032, (now - s.last) / 1000); s.last = now
      const k = s.held ? 1100 : 260, c = s.held ? 66 : 21
      s.v = (s.v + (s.to - s.pos) * k * dt) * Math.exp(-c * dt)
      s.pos += s.v * dt
      if (Math.abs(s.to - s.pos) < 0.003 && Math.abs(s.v) < 0.03) { s.pos = s.to; s.v = 0; s.raf = 0; setPos(s.pos); return }
      setPos(s.pos); s.raf = requestAnimationFrame(step)
    }
    s.raf = requestAnimationFrame(step)
  }
  useEffect(() => { if (!s.held) { s.to = at; kick() } }, [at]) // eslint-disable-line react-hooks/exhaustive-deps
  // what the hub says wins, unless a finger is on it or a key press has not gone out yet
  useEffect(() => { if (!s.held && !s.timer) { const n = STOPS.indexOf(shown); setAt(n); setNear(n) } }, [shown]) // eslint-disable-line react-hooks/exhaustive-deps
  const send = (n: number) => { const d = STOPS[n]; if (d && d !== s.shown) { tick(14); s.onChange(d) } }
  useEffect(() => () => { cancelAnimationFrame(s.raf); s.raf = 0; if (s.timer) { clearTimeout(s.timer); s.timer = 0; send(s.at) } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const where = (x: number) => { const r = rail.current!.getBoundingClientRect(); return clamp(((x - r.left) / Math.max(1, r.width)) * 2, 0, 2) }
  const follow = (x: number) => { s.to = where(x); const n = Math.round(s.to); if (n !== s.near) { s.near = n; setNear(n); tick(5) } kick() }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button > 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    if (s.timer) { clearTimeout(s.timer); s.timer = 0 }
    s.held = true; setHeld(true); follow(e.clientX)
  }
  const move = (e: PointerEvent<HTMLDivElement>) => { if (s.held) follow(e.clientX) }
  const let_go = (keep: boolean) => {
    if (!s.held) return
    const n = keep ? Math.round(s.to) : STOPS.indexOf(s.shown)
    s.held = false; setHeld(false); s.near = n; setNear(n); s.to = n; setAt(n); kick()
    if (keep) send(n)
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const n = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? at + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? at - 1 : e.key === 'Home' || e.key === 'PageDown' ? 0 : e.key === 'End' || e.key === 'PageUp' ? 2 : null
    if (n === null) return
    e.preventDefault()
    const to = clamp(n, 0, 2); if (to === at) return
    tick(5); setAt(to); s.near = to; setNear(to)
    // going from one end to the other passes the middle: only where it comes to rest is sent
    clearTimeout(s.timer); s.timer = window.setTimeout(() => { s.timer = 0; send(to) }, 450)
  }
  const blur = () => { if (s.timer) { clearTimeout(s.timer); s.timer = 0; send(s.at) } }

  const cur = STOPS[held ? near : at], w = LEVEL[cur]
  const pct = `${clamp(pos / 2, -0.03, 1.03) * 100}%`
  const was = toward && toward !== value ? STOPS.indexOf(value) : -1
  return (
    <div className={`gv w-${words} ${held ? 'held' : ''} ${busy ? 'busy' : ''} ${disabled ? 'off' : ''}`}>
      <Twig t={pos} />
      <div className="gv-track" role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={2} aria-valuenow={at} aria-valuetext={`${w.name}. ${w.line}`} aria-describedby={`${id}w`} aria-disabled={disabled || undefined}
        onPointerDown={down} onPointerMove={move} onPointerUp={() => let_go(true)} onPointerCancel={() => let_go(false)} onLostPointerCapture={() => let_go(false)} onKeyDown={key} onBlur={blur}>
        <span className="gv-rail" ref={rail}>
          <i className="gv-run" style={{ width: pct }} />
          {STOPS.map((d, i) => <i key={d} className={`gv-stop ${pos >= i - 0.02 ? 'in' : ''} ${i === was ? 'was' : ''}`} style={{ left: `${i * 50}%` }} />)}
          <i className="gv-thumb" style={{ left: pct }} />
        </span>
      </div>
      <b className="gv-name" aria-hidden>{w.name}</b>
      <div className="gv-words" id={`${id}w`}>
        <p><b key={cur}>{w.name}</b> <span>{w.line}</span></p>
        {note && <small>{note(cur)}</small>}
      </div>
    </div>
  )
}
