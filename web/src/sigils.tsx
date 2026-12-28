// Miracle's own marks. The seal is built from Miracle's own parts and copies no sacred inscription.
// Two scripts are written here: thin Enochian (enochian.ts) where there is room to read a letter,
// and Miracle's generated script where the line is small and dense.
import { plain } from './skin'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { cast, find, notch, unravel, type Target } from './aether'
export type { Target }
import { enochianPath } from './enochian'
import { hum } from './sound'
import { spellEnds, spellPath } from './spell'
export { sound, toll } from './sound'

const TAU = Math.PI * 2
export const pt = (r: number, i: number, n: number, off = -Math.PI / 2) => [r * Math.cos(off + (TAU * i) / n), r * Math.sin(off + (TAU * i) / n)] as const
export const poly = (r: number, n: number, step = 1) =>
  Array.from({ length: n }, (_, i) => pt(r, (i * step) % n, n)).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('') + 'Z'

// ── The scripts ─────────────────────────────────────────────────────────────
// The generated script: each letter is a stem plus two or three strokes chosen by its code point,
// on a 4×6 grid. It stays crisp at 9 to 12 px, so small lines keep it.
const STROKES = [
  'M0,0H4', 'M0,6H4', 'M0,3H3', 'M4,0V3', 'M4,3V6', 'M0,0Q4,0 4,3', 'M0,6Q4,6 4,3', 'M0,3Q2,1 4,3',
  'M1,0L4,3', 'M4,3L1,6', 'M0,3L4,0', 'M2,2.2V3.8M1.2,3H2.8', 'M4,0Q2,3 4,6', 'M0,1.5H2', 'M0,4.5H2.5',
]
const glyphCache = new Map<string, string>()
export function generatedPath(ch: string): string {
  let g = glyphCache.get(ch)
  if (g) return g
  let s = (ch.toLowerCase().charCodeAt(0) * 2654435761) >>> 0
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  const picks = new Set<number>()
  const n = 2 + Math.floor(next() * 2)
  while (picks.size < n) picks.add(Math.floor(next() * STROKES.length))
  g = (next() > 0.25 ? 'M0,0V6' : 'M0,0V4.2M0,5.4V6') + [...picks].map((i) => STROKES[i]).join('')
  glyphCache.set(ch, g)
  return g
}

/** Enochian needs about this many pixels of height before its busier letters hold together. */
const ENOCHIAN_FROM = 13
export { enochianPath }

/** A line of script, as decoration: Enochian when it is tall enough to read, the generated script below that.
 *  `text` is read by nobody; it is aria-hidden. */
export const Script = memo(function Script({ text, size = 10, className = '', face }: { text: string; size?: number; className?: string; face?: 'enochian' | 'generated' }) {
  const chars = [...text.replace(/[^a-z ]/gi, '')]
  const w = chars.length * 6.5
  const enochian = (face ?? (size >= ENOCHIAN_FROM ? 'enochian' : 'generated')) === 'enochian'
  const glyphPath = enochian ? enochianPath : generatedPath
  return (
    <svg className={`script ${enochian ? 'enochian' : ''} ${className}`} aria-hidden viewBox={`-1 -1 ${w + 1} 8`} height={size} width={(w / 8) * size * 1.02}>
      {chars.map((c, i) => c === ' ' ? null : <path key={i} d={glyphPath(c)} transform={`translate(${i * 6.5},0)`} />)}
    </svg>
  )
})

/** Partition words into `n` balanced contiguous segments so ring inscriptions sit cleanly between divider marks. */
function partitionWords(text: string, n: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (n <= 1 || words.length <= n) {
    return Array.from({ length: n }, (_, i) => words[i] ?? '')
  }
  const target = text.trim().replace(/\s+/g, ' ').length / n
  const memo = new Map<string, { cost: number; segs: string[] }>()
  const solve = (idx: number, rem: number): { cost: number; segs: string[] } => {
    if (rem === 1) {
      const s = words.slice(idx).join(' ')
      return { cost: (s.length - target) ** 2, segs: [s] }
    }
    const key = `${idx}:${rem}`
    const hit = memo.get(key)
    if (hit) return hit
    let best: { cost: number; segs: string[] } = { cost: Infinity, segs: [] }
    for (let end = idx + 1; end <= words.length - (rem - 1); end++) {
      const s = words.slice(idx, end).join(' ')
      const tail = solve(end, rem - 1)
      const cost = (s.length - target) ** 2 + tail.cost
      if (cost < best.cost) best = { cost, segs: [s, ...tail.segs] }
    }
    memo.set(key, best)
    return best
  }
  return solve(0, n).segs
}

export function RingScript({
  text,
  r,
  size = 1,
  segments,
}: {
  text: string
  r: number
  size?: number
  /** When set, balances words into `count` arcs centered between radial dividers at `(k + offset) / count`. */
  segments?: { count: number; offset?: number; padDeg?: number }
}) {
  if (segments && segments.count > 0) {
    const { count, offset = 0.5, padDeg = 7 } = segments
    const arcStep = 360 / count
    const maxSpan = Math.max(4, arcStep - padDeg * 2)
    // Comfortable glyph pitch along radius `r`, clamped so every segment clears its flanking dividers.
    const naturalPitchDeg = ((6.1 * size) / Math.max(1, r - 3 * size)) * (180 / Math.PI)
    const parts = partitionWords(text, count)
    const nodes: { key: string; c: string; a: number }[] = []
    parts.forEach((seg, k) => {
      if (!seg) return
      const chars = [...seg]
      const midDeg = ((k + offset + 0.5) * 360) / count
      const pitch = chars.length > 1 ? Math.min(naturalPitchDeg, maxSpan / (chars.length - 1)) : 0
      const startDeg = midDeg - ((chars.length - 1) * pitch) / 2
      chars.forEach((c, j) => {
        if (c !== ' ') nodes.push({ key: `${k}:${j}`, c, a: startDeg + j * pitch })
      })
    })
    return (
      <g className="ring-script">
        {nodes.map(({ key, c, a }) => (
          <path key={key} d={enochianPath(c)} transform={`rotate(${a.toFixed(2)}) translate(${(-2.8 * size).toFixed(2)},${-r}) scale(${size})`} />
        ))}
      </g>
    )
  }

  const chars = [...text]
  return (
    <g className="ring-script">
      {chars.map((c, i) => {
        if (c === ' ') return null
        const a = (360 * i) / chars.length
        return <path key={i} d={enochianPath(c)} transform={`rotate(${a}) translate(${-2.8 * size},${-r}) scale(${size})`} />
      })}
    </g>
  )
}

// ── The Seal of Miracle: its points. The figure itself is drawn by the Orrery (views/altar/Orrery.tsx). ──
export interface SealNode { id: string; label: string; status: 'ok' | 'warn' | 'down' | 'unknown' | 'busy'; hint?: string }

// ── The Choir's eye: it watches the pointer, and widens while a model is thinking ──
/** The plain look's model indicator: a dial that spins while a model is working, with the queue beside it. */
function Meter({ busy, queue, size = 56, label }: { busy: boolean; queue: number; size?: number; label: string }) {
  const s = Math.max(20, Math.round(size * 0.5))
  return (
    <span data-aether="choir" className={`gauge ${busy ? 'busy' : ''}`} role="img" aria-label={label}>
      <svg viewBox="0 0 24 24" width={s} height={s}><circle cx="12" cy="12" r="9" className="track" /><path d="M12 3a9 9 0 0 1 9 9" className="arc" /><circle cx="12" cy="12" r="3.2" className="core" /></svg>
      {queue > 0 && <b className="count">{queue}</b>}
    </span>
  )
}
export const Eye = plain ? Meter : RiteEye
function RiteEye({ busy, queue, size = 56, label }: { busy: boolean; queue: number; size?: number; label: string }) {
  const ref = useRef<SVGSVGElement>(null)
  const pupil = useRef<SVGGElement>(null)
  useEffect(() => {
    let raf = 0
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const b = ref.current?.getBoundingClientRect()
        if (!b || !pupil.current) return
        // The Choir attends: over anything that will wake a model, the eye leaves your hand and looks at it.
        const wakes = (e.target as Element | null)?.closest?.('[data-wakes]')?.getBoundingClientRect()
        ref.current!.classList.toggle('intent', !!wakes)
        const lx = wakes ? wakes.left + wakes.width / 2 : e.clientX, ly = wakes ? wakes.top + wakes.height / 2 : e.clientY
        const dx = lx - (b.left + b.width / 2), dy = ly - (b.top + b.height / 2)
        const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260)
        pupil.current.style.transform = `translate(${((dx / d) * 9 * k).toFixed(2)}px,${((dy / d) * 5 * k).toFixed(2)}px)`
      })
    }
    window.addEventListener('pointermove', move, { passive: true })
    return () => { window.removeEventListener('pointermove', move); cancelAnimationFrame(raf) }
  }, [])
  const wings = useMemo(() => [-1, 1].flatMap((side) => [-1, 0, 1].map((k) =>
    `M${side * 25},${k * 3} Q${side * 36},${k * 15 - 3} ${side * (47 - Math.abs(k) * 3)},${k * 13 - (k === 0 ? 0 : 2)}`)), [])
  return (
    <svg ref={ref} data-aether="choir" className={`eye ${busy ? 'busy' : ''}`} viewBox="-50 -34 100 68" width={size} height={size * 0.68} role="img" aria-label={label}>
      {wings.map((d, i) => <path key={i} d={d} className="wing" />)}
      <path className="lid" d="M-24,0Q0,-19 24,0Q0,19 -24,0Z" />
      <g ref={pupil} className="pupil">
        <circle r="8.5" className="iris" />
        <circle r="3.4" className="core" />
      </g>
      {Array.from({ length: Math.min(queue, 7) }, (_, i) => <circle key={i} className="waiting" cx={-18 + i * 6} cy={27} r="1.7" />)}
    </svg>
  )
}

// ── Hold to seal: the one gesture for what cannot be undone ─────────────────
// While you hold, the star draws, a hum climbs and the room darkens toward your hand.
// Let go early and the thread falls slack: nothing has happened.
export function HoldSeal({ label, onSeal, ms = 900, disabled, danger = true, small, to }: {
  label: string; onSeal: () => void; ms?: number; disabled?: boolean; danger?: boolean; small?: boolean
  /** Where the sealed thing goes once it is struck (it flies there). */
  to?: Target
}) {
  const [state, setState] = useState<'idle' | 'holding' | 'sealed'>('idle')
  const timer = useRef<number>(0)
  const btn = useRef<HTMLButtonElement>(null)
  const dim = (on: boolean) => {
    const root = document.documentElement
    if (on && btn.current) {
      const b = btn.current.getBoundingClientRect()
      root.style.setProperty('--seal-x', `${b.left + b.width / 2}px`); root.style.setProperty('--seal-y', `${b.top + b.height / 2}px`)
      root.style.setProperty('--hold-ms', `${ms}ms`)
    }
    root.classList.toggle('sealing', on)
  }
  const start = () => {
    if (disabled || state !== 'idle') return
    setState('holding'); hum.start(ms); dim(true)
    timer.current = window.setTimeout(() => {
      setState('sealed'); hum.stop(); dim(false); navigator.vibrate?.([12, 40, 24])
      cast({ verb: 'seal', from: btn.current, to: to ?? (find('seal') ? 'seal' : 'mark'), then: notch })
      onSeal()
      window.setTimeout(() => setState('idle'), 1400)
    }, ms)
  }
  const stop = () => { if (state === 'holding') { clearTimeout(timer.current); hum.stop(); dim(false); unravel(btn.current); setState('idle') } }
  useEffect(() => () => { clearTimeout(timer.current); hum.stop(); document.documentElement.classList.remove('sealing') }, [])
  return (
    <button ref={btn} type="button" className={`hold ${state} ${danger ? 'danger' : ''} ${small ? 'small' : ''}`} disabled={disabled}
      style={{ ['--hold-ms' as any]: `${ms}ms` }}
      onPointerDown={start} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onBlur={stop}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); start() } }}
      onKeyUp={(e) => { if (e.key === 'Enter' || e.key === ' ') stop() }}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`${label}. Press and hold to confirm; this cannot be undone.`}>
      <svg viewBox="-20 -20 40 40" aria-hidden>
        <circle r="17" className="track" />
        <path d={poly(17, 7, 3)} className="star" pathLength={100} />
        <path d="M0,-6V6M-4,-2H4" className="mark" />
      </svg>
      <span>{state === 'sealed' ? 'Sealed' : state === 'holding' ? 'Keep holding…' : label}</span>
      {state === 'idle' && <em className="hold-hint">hold</em>}
    </button>
  )
}

// ── The ophan: a wheel within a wheel, one per errand ───────────────────────
// The inner wheel is the worker (solid for a local one, dashed for one hired from the cloud).
// The outer ring is its Scryer: the arc is how much of the budget is spent, and it bars the
// wheel in red when the errand is blocked on you.
export function Ophan({ state, cloud, spent = 0, size = 24, title }: { state: string; cloud?: boolean; spent?: number; size?: number; title?: string }) {
  const c = 2 * Math.PI * 10.5, f = Math.max(0, Math.min(1, spent))
  return (
    <svg className={`ophan o-${state} ${cloud ? 'cloud' : ''}`} viewBox="-13 -13 26 26" width={size} height={size} role="img" aria-label={title ?? `errand ${state.replace('_', ' ')}`}>
      <circle r="10.5" className="o-track" />
      {f > 0 && <circle r="10.5" className={`o-spent ${f > 0.85 ? 'hot' : ''}`} strokeDasharray={`${c * f} ${c}`} transform="rotate(-90)" />}
      <g className="o-wheel">
        <circle r="6.2" className="o-rim" />
        <path d="M0,-6.2V6.2M-6.2,0H6.2M-4.4,-4.4L4.4,4.4M4.4,-4.4L-4.4,4.4" className="o-spokes" />
        <circle r="1.7" className="o-eye" />
      </g>
      {state === 'blocked' && <path d="M-11,0H11" className="o-bar" />}
      {(state === 'done' || state === 'review_ready') && <path d="M0,-3.4V3.4M-2.4,-1H2.4" className="o-cross" />}
    </svg>
  )
}

// ── A sigil for every spell: the action's own name, traced on the wheel ─────
export const Sigil = memo(function Sigil({ name, size = 28, draw = false, ring = true, className = '' }: { name: string; size?: number; draw?: boolean; ring?: boolean; className?: string }) {
  const ends = spellEnds(name, 38)
  return (
    <svg className={`sigil ${draw ? 'draw' : ''} ${className}`} viewBox="-50 -50 100 100" width={size} height={size} aria-hidden>
      {ring && <circle r="47" className="sigil-ring" />}
      <path d={spellPath(name, 38)} pathLength={100} className="sigil-thread" />
      <circle cx={ends.start[0]} cy={ends.start[1]} r="4" className="sigil-end" />
      <path d={`M${ends.bar[0][0].toFixed(1)},${ends.bar[0][1].toFixed(1)}L${ends.bar[1][0].toFixed(1)},${ends.bar[1][1].toFixed(1)}`} className="sigil-end" />
    </svg>
  )
})

// ── Emblems for the rail and headings: 24-unit line sigils ──────────────────
const ICONS: Record<string, string> = {
  edit: 'M4,20L4.8,16.2L16.5,4.5a2,2 0 0 1 2.9,2.9L7.8,19.2ZM14.5,6.5L17.5,9.5',
  next: 'M9,5L16,12L9,19',
  prev: 'M15,5L8,12L15,19',
  hours: 'M12,3.2a8.8,8.8 0 1 0 0.01,0M12,6.4V12L15.8,14.2M12,1V3.2M12,20.8V23M1,12H3.2M20.8,12H23',
  altar: 'M3,21H21M5,21V17H19V21M7,17V13H17V17M12,13V3M8.5,6.5H15.5M10,10H14',
  hearth: 'M4,20H20M6,20V14a6,6 0 0 1 12,0V20M12,9.5Q14.6,12.5 14.2,15.3a2.2,2.2 0 0 1 -4.4,0Q9.4,12.5 12,9.5M8.5,5.5a2,2 0 1 0 0.01,0M15.5,5.5a2,2 0 1 0 0.01,0',
  voice: 'M4,9V15L9,15L15,20V4L9,9ZM18,8.5Q20.5,12 18,15.5M20.5,6Q24,12 20.5,18',
  orison: 'M12,3a5.5,5.5 0 1 0 0.01,0M12,14V21M9.5,17.5H14.5M12,3V5M6.5,8.5H8.5M15.5,8.5H17.5',
  ladder: 'M8,2V22M16,2V22M8,6H16M8,10.5H16M8,15H16M8,19.5H16',
  // a goal and the tasks that join into it
  labors: 'M12,2.8a2.4,2.4 0 1 0 0.01,0M5,16.4a2.4,2.4 0 1 0 0.01,0M19,16.4a2.4,2.4 0 1 0 0.01,0M12,16.4a2.4,2.4 0 1 0 0.01,0M12,7.6V16.4M5,16.4V14.5Q5,12 12,12Q19,12 19,14.5V16.4',
  hand: 'M8,12V5.5a1.5,1.5 0 0 1 3,0V11M11,10V4.5a1.5,1.5 0 0 1 3,0V11M14,11V6a1.5,1.5 0 0 1 3,0V14Q17,21 11.5,21Q8,21 6.5,17.5L4.5,13a1.4,1.4 0 0 1 2.5,-1.2L8,13.5',
  think: 'M12,3a6,6 0 0 1 3.5,10.9V16.5H8.5V13.9A6,6 0 0 1 12,3M9.5,19.5H14.5M10.5,22H13.5',
  look: 'M10.5,4a6.5,6.5 0 1 0 0.01,0M15.2,15.2L20.5,20.5M8,10.5a2.5,2.5 0 0 1 2.5,-2.5',
  code: 'M8.5,7L3.5,12L8.5,17M15.5,7L20.5,12L15.5,17M13.5,5L10.5,19',
  play: 'M8,5.5V18.5L18.5,12Z',
  cloud: 'M7,18.5a4,4 0 0 1 -.6,-7.96A5.5,5.5 0 0 1 17,9.2a4.7,4.7 0 0 1 .5,9.3Z',
  fit: 'M4,9V4H9M15,4H20V9M20,15V20H15M9,20H4V15',
  minus: 'M5,12H19',
  errands: 'M12,3a9,9 0 1 0 0.01,0M12,7.5a4.5,4.5 0 1 0 0.01,0M12,3V7.5M12,16.5V21M3,12H7.5M16.5,12H21M12,11a1,1 0 1 0 0.01,0',
  library: 'M4,4.5Q8,3 12,5Q16,3 20,4.5V19.5Q16,18 12,20Q8,18 4,19.5ZM12,5V20M14.5,9H17.5',
  epiphany: 'M12,2L13.8,10.2L22,12L13.8,13.8L12,22L10.2,13.8L2,12L10.2,10.2ZM5.5,5.5L8.6,8.6M18.5,5.5L15.4,8.6M5.5,18.5L8.6,15.4M18.5,18.5L15.4,15.4',
  plugins: 'M12,2.5L19.4,6.1L21.3,14.1L16.1,20.6H7.9L2.7,14.1L4.6,6.1ZM12,8V16M8.5,11H15.5',
  scroll: 'M6,4H19V17a3,3 0 0 1 -3,3H6a2.5,2.5 0 0 1 0,-5H16M6,4a2.5,2.5 0 0 0 0,5M9.5,8H15.5M9.5,11.5H15.5',
  seal: 'M12,2.5L14.6,9.6L21.5,7.6L17.6,13.6L21.5,19H14.6L12,21.5L9.4,19H2.5L6.4,13.6L2.5,7.6L9.4,9.6Z',
  search: 'M10.5,3.5a7,7 0 1 0 0.01,0M15.6,15.6L21,21',
  send: 'M3,12L21,3.5L16,21L11.5,13.5ZM11.5,13.5L21,3.5',
  plus: 'M12,4V20M4,12H20',
  check: 'M4,12.5L9.5,18L20,6.5',
  x: 'M5,5L19,19M19,5L5,19',
  bell: 'M12,3a6,6 0 0 1 6,6V14L20,17H4L6,14V9a6,6 0 0 1 6,-6M10,20.5H14',
  mute: 'M12,3a6,6 0 0 1 6,6V14L20,17H9M6,14V9a6,6 0 0 1 1.2,-3.6M3,3L21,21',
  key: 'M8,10a4,4 0 1 0 0.01,0M12,14H21V17.5M17,14V16.5',
  lexicon: 'M5,3.5H17a2,2 0 0 1 2,2V20.5H7a2,2 0 0 1 0,-4H19M5,3.5V18.5M12,6.5L13.2,9.3L16,10.5L13.2,11.7L12,14.5L10.8,11.7L8,10.5L10.8,9.3Z',
  compass: 'M12,2.5a9.5,9.5 0 1 0 0.01,0M12,5.5L14,12L12,18.5L10,12ZM5.5,12H8M16,12H18.5',
  settings: 'M12,8.5a3.5,3.5 0 1 0 0.01,0M12,2.5V5.5M12,18.5V21.5M2.5,12H5.5M18.5,12H21.5M5.3,5.3L7.4,7.4M16.6,16.6L18.7,18.7M18.7,5.3L16.6,7.4M7.4,16.6L5.3,18.7',
  eye: 'M2,12Q12,3.5 22,12Q12,20.5 2,12ZM12,9a3,3 0 1 0 0.01,0',
  mic: 'M12,3a3,3 0 0 1 3,3V11a3,3 0 0 1 -6,0V6a3,3 0 0 1 3,-3M6,11a6,6 0 0 0 12,0M12,17V21M9,21H15',
  sound: 'M4,9V15H8L13,19V5L8,9ZM16.5,9Q18.5,12 16.5,15',
  terminal: 'M3,5H21V19H3ZM7,10L10,12.5L7,15M12.5,15H16.5',
  hour: 'M12,3a9,9 0 1 0 0.01,0M12,7V12L15.5,14',
  merge: 'M6,3V8Q6,13 12,13Q18,13 18,8V3M12,13V21',
  // A hanging lamp: three chains, a bowl of oil, a small flame.
  vigil: 'M12,2L6.5,12.5M12,2L17.5,12.5M5,12.5H19M6.2,12.5Q7,19 12,19Q17,19 17.8,12.5M12,19V21.5M12,5.8Q14.3,8.6 12,10.4Q9.7,8.6 12,5.8',
  flame: 'M12,2.5Q17.5,9 16.8,14a4.8,4.8 0 0 1 -9.6,0Q7,11 9.5,8.5Q10,11.5 12,11.5Q13,7 12,2.5',
  // a sign being traced: where the stroke begins, and the stroke
  // two people: the one whose note it is, and the one it is shared with
  // what a phone's bars and sheets are drawn with
  more: 'M5,6.5H9V10.5H5ZM15,6.5H19V10.5H15ZM5,14.5H9V18.5H5ZM15,14.5H19V18.5H15Z',
  dots: 'M5,12V12.01M12,12V12.01M19,12V12.01',
  back: 'M14.5,5L7.5,12L14.5,19',
  down: 'M5,9L12,16L19,9',
  pin: 'M9,3.5H15L14,9.5L17.5,13.5H6.5L10,9.5ZM12,13.5V21',
  trash: 'M4.5,6.5H19.5M9.5,6.5V4H14.5V6.5M6.5,6.5L7.5,20H16.5L17.5,6.5M10,10.5V16M14,10.5V16',
  archive: 'M3.5,5H20.5V9H3.5ZM5,9V19.5H19V9M9.5,13H14.5',
  camera: 'M3.5,7.5H7.5L9,5H15L16.5,7.5H20.5V19H3.5ZM12,10a3.4,3.4 0 1 0 0.01,0',
  tasks: 'M4,5H8V9H4ZM4,15H8V19H4ZM11.5,7H20M11.5,17H20M4.8,16.8L5.8,17.8L7.4,15.9',
  bullets: 'M5,6.5V6.51M5,12V12.01M5,17.5V17.51M9.5,6.5H20M9.5,12H20M9.5,17.5H20',
  heading: 'M5,5V19M15,5V19M5,12H15M19.5,13V19',
  textline: 'M5,6H19M12,6V19M9,19H15',
  indent: 'M4,6H20M11,12H20M4,18H20M4,10L7,12L4,14',
  outdent: 'M4,6H20M11,12H20M4,18H20M7,10L4,12L7,14',
  copy: 'M8.5,8.5H19.5V20.5H8.5ZM5,15.5H4.5V3.5H15.5V5',
  filter: 'M4,6H20M7,12H17M10,18H14',
  sun: 'M12,8a4,4 0 1 0 0.01,0M12,2.5V4.5M12,19.5V21.5M2.5,12H4.5M19.5,12H21.5M5.3,5.3L6.7,6.7M17.3,17.3L18.7,18.7M18.7,5.3L17.3,6.7M6.7,17.3L5.3,18.7',
  moon: 'M20,14.5A8.5,8.5 0 1 1 9.5,4A7,7 0 0 0 20,14.5Z',
  tag: 'M3.5,12.5V4.5H11.5L20.5,13.5L13.5,20.5ZM8,8.5V8.51',
  book: 'M5,3.5H18.5V20.5H5ZM8.5,3.5V20.5M11.5,8H15.5',
  bold: 'M7,4.5H13a3.6,3.6 0 0 1 0,7.2H7ZM7,11.7H14a3.9,3.9 0 0 1 0,7.8H7Z',
  link: 'M10,14a4,4 0 0 0 5.6,0L19,10.6a4,4 0 0 0 -5.6,-5.6L12,6.4M14,10a4,4 0 0 0 -5.6,0L5,13.4a4,4 0 0 0 5.6,5.6L12,17.6',
  record: 'M12,5a7,7 0 1 0 0.01,0M12,9.5a2.5,2.5 0 1 0 0.01,0',
  stop: 'M7,7H17V17H7Z',
  undo: 'M8,5L4,9L8,13M4,9H14a5,5 0 0 1 0,10H10',
  download: 'M12,4V15M7,10.5L12,15.5L17,10.5M5,19.5H19',
  out: 'M14,4H19.5V20H14M4,12H14.5M10.5,8L14.5,12L10.5,16',
  people: 'M9,4a3.5,3.5 0 1 0 0.01,0M2.5,20Q2.5,14 9,14Q15.5,14 15.5,20M16,4.3a3.3,3.3 0 0 1 0,6.4M18,14.3Q21.5,15.3 21.5,20',
  sign: 'M4.5,18.5a1.6,1.6 0 1 0 0.01,0M6,17L11,5L14.5,15L20,7',
  circuit: 'M5,7a2,2 0 1 0 0.01,0M19,7a2,2 0 1 0 0.01,0M12,18a2,2 0 1 0 0.01,0M7,7H17M6.2,8.7L10.8,16.3M17.8,8.7L13.2,16.3',
  bench: 'M4,19H20M6,19V15H18V19M8,15V9M12,15V7M16,15V9M5,7L12,3.5L19,7',
  standby: 'M12,3V11M7.2,5.6a7.5,7.5 0 1 0 9.6,0',
}
// The plain look's icons: the same places, drawn as the ordinary things they are.
const PLAIN_ICONS: Record<string, string> = {
  hours: 'M4.5,6.5h15a1.5,1.5 0 0 1 1.5,1.5v10.5a1.5,1.5 0 0 1 -1.5,1.5h-15a1.5,1.5 0 0 1 -1.5,-1.5v-10.5a1.5,1.5 0 0 1 1.5,-1.5M3,10.5H21M8,4V8M16,4V8M8,14.2h.01M12,14.2h.01M16,14.2h.01M8,17.2h.01M12,17.2h.01',
  altar: 'M3,11L12,3L21,11M5.5,9.5V20H10V14H14V20H18.5V9.5',
  hearth: 'M12,20.5L4.8,13.4a4.6,4.6 0 0 1 6.5,-6.5L12,7.6L12.7,6.9a4.6,4.6 0 0 1 6.5,6.5Z',
  voice: 'M4,5H20V16H10.5L6,20V16H4Z',
  orison: 'M6,3H15L19,7V21H6ZM15,3V7H19M9,12H16M9,16H14',
  labors: 'M3,4H8V15H3ZM9.5,4H14.5V20H9.5ZM16,4H21V11H16Z',
  ladder: 'M4,6H5M9,6H20M4,12H5M9,12H20M4,18H5M9,18H20',
  errands: 'M12,3a9,9 0 1 0 0.01,0M10,8.5V15.5L16,12Z',
  epiphany: 'M5,3H19V21H5ZM8.5,17V13M12,17V9M15.5,17V11',
  plugins: 'M4,4H10V10H4ZM14,4H20V10H14ZM4,14H10V20H4ZM17,13.5V20.5M13.5,17H20.5',
  vigil: 'M20,14.5A8.5,8.5 0 1 1 9.5,4A7,7 0 0 0 20,14.5Z',
  lexicon: 'M12,3a9,9 0 1 0 0.01,0M9.5,9.5a2.5,2.5 0 1 1 3.6,2.2Q12,12.4 12,14M12,17.2V17.3',
  seal: 'M12,3a9,9 0 1 0 0.01,0M8,12.3L11,15.2L16.2,9.3',
  scroll: 'M4,6H20M4,12H20M4,18H14',
  flame: 'M7,7H17V17H7ZM10,10H14V14H10ZM9,3V7M15,3V7M9,17V21M15,17V21M3,9H7M3,15H7M17,9H21M17,15H21',
  settings: 'M4,7H10M14,7H20M12,5V9M4,17H8M12,17H20M10,15V19',
}
export const Icon = memo(function Icon({ name, size = 20, className = '' }: { name: string; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className}`} viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path d={(plain && PLAIN_ICONS[name]) || ICONS[name] || ICONS.plugins} />
    </svg>
  )
})

/** The little cross that rubricates a line. */
export const Rubric = () => <span className="rubric" aria-hidden>✠</span>
