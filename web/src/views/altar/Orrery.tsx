// The Orrery: the whole hub as one instrument. From the centre outward: the Voice; your plugins on the
// pentagram; the seven core parts on the heptagram (together, the Seal of Miracle); the errands in flight,
// each a wheel on a slow orbit; and the Hours, a prayer rope of the last day with a knot wherever something
// happened. The four Watchtowers stand in the corners, the way the four living creatures stand around a
// mandorla. Everything can be asked what it is: rest on it and the Altar answers below.
//
// Both looks draw this same figure. The plain look takes the ornament off and keeps the geometry.
// Built to be cheap: whatever turns is its own layer, moved by the compositor, never repainted.
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Errand, ScrollEvent, Watchtower } from '../../api'
import { Ophan, RingScript, poly, pt, type SealNode } from '../../sigils'
import { plain } from '../../skin'
import { worksHere } from '../../store'
import { Firmament } from './Firmament'

export type Quarter = Watchtower['group']
export type Focus =
  | { kind: 'node'; node: SealNode }
  | { kind: 'errand'; errand: Errand }
  | { kind: 'hour'; at: number; events: ScrollEvent[] }
  | { kind: 'quarter'; group: Quarter; towers: Watchtower[] }

const R = { hours: 566, orbit: 514, outer: 480, script: 468, script2: 404, core: 385, coreLabel: 330, inner: 214, plug: 200, plugLabel: 250 }
const VB = 600
const rad = (deg: number) => (deg * Math.PI) / 180
/** A point on a circle, by clock angle: 0° is the top, turning clockwise. */
const at = (r: number, deg: number) => [r * Math.sin(rad(deg)), -r * Math.cos(rad(deg))] as const
const arc = (r: number, a0: number, a1: number) => {
  const [x0, y0] = at(r, a0), [x1, y1] = at(r, a1)
  return `M${x0.toFixed(1)},${y0.toFixed(1)}A${r},${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)},${y1.toFixed(1)}`
}
/** Noon stands at the top of the dial and midnight at the foot: day above, night below. */
const hourAngle = (ms: number) => { const d = new Date(ms); return ((d.getHours() + d.getMinutes() / 60 + 12) % 24) * 15 }

/** How full a watchtower's reading is, when it says: "14%", "21 / 64 GB", "88% full". */
export function fraction(v?: string): number | null {
  if (!v) return null
  let m = v.match(/(\d+(?:\.\d+)?)\s*%/)
  if (m) return Math.max(0, Math.min(1, Number(m[1]) / 100))
  m = v.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/)
  if (m && Number(m[2]) > 0) return Math.max(0, Math.min(1, Number(m[1]) / Number(m[2])))
  return null
}
export const worst = (ws: { status: string }[]): SealNode['status'] => ws.some((w) => w.status === 'down') ? 'down' : ws.some((w) => w.status === 'warn') ? 'warn' : ws.length ? 'ok' : 'unknown'

const BUCKET = 20 * 60_000, DAY = 24 * 3_600_000
const tone = (list: ScrollEvent[]) => list.some((e) => e.type.startsWith('petition.')) ? 'ember' : list.some((e) => /seal|approved|merged|done/.test(e.type) || e.type.startsWith('ledger.')) ? 'gilt' : list.every((e) => e.actor.kind === 'external') ? 'faint' : 'bone'

// Each quarter's emblem, on the 24-unit grid: a tower, a flame, a gate, the plugin heptagon.
const QUARTERS: { group: Quarter; x: number; y: number; glyph: string }[] = [
  { group: 'host', x: -1, y: -1, glyph: 'M8,21V9L12,4L16,9V21M8,13H16M11,21V17H13V21M5,21H19' },
  { group: 'models', x: 1, y: -1, glyph: 'M12,2.5Q17.5,9 16.8,14a4.8,4.8 0 0 1 -9.6,0Q7,11 9.5,8.5Q10,11.5 12,11.5Q13,7 12,2.5' },
  { group: 'tunnels', x: -1, y: 1, glyph: 'M4.5,21V11a7.5,7.5 0 0 1 15,0V21M9,21V12a3,3 0 0 1 6,0V21M2.5,21H21.5' },
  { group: 'plugins', x: 1, y: 1, glyph: 'M12,2.5L19.4,6.1L21.3,14.1L16.1,20.6H7.9L2.7,14.1L4.6,6.1ZM12,8V16M8.5,11H15.5' },
]
const LIVE: Errand['state'][] = ['blocked', 'review_ready', 'working', 'queued']
export const errandProgress = (e: Errand) => e.progress?.percent != null ? e.progress.percent / 100 : e.budget?.tokens ? e.spent.tokens / e.budget.tokens : 0

function useMinute() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t) }, [])
  return now
}

const VIEW = `${-VB} ${-VB} ${VB * 2} ${VB * 2}`
/** The two rings of script that turn about the Seal, each its own layer so turning them costs nothing. Also stands behind the door. */
export function SealRings({ turns = 0 }: { turns?: number }) {
  return (
    <>
      <div className="or-plane p-far"><div className="or-notch" style={{ transform: `rotate(${((turns * 360) / 7).toFixed(2)}deg)` }}><svg className="or-layer seal" viewBox={VIEW} aria-hidden>
        <circle r={R.outer} /><circle r="430" />
        <RingScript
          text="thin core everything a plugin  local first cloud hired  only you approve the undoable  "
          r={467.6}
          size={4.2}
          segments={{ count: 7, offset: 0.5, padDeg: 7.5 }}
        />
        {Array.from({ length: 7 }, (_, i) => {
          const deg = ((i + 0.5) * 360) / 7
          return (
            <path
              key={i}
              className="red"
              transform={`rotate(${deg.toFixed(2)}) translate(0,-455)`}
              d="M0,-12.5V12.5M-8.5,-3.2H8.5"
            />
          )
        })}
      </svg></div></div>
      <div className="or-plane p-mid"><svg className="or-layer seal" viewBox={VIEW} aria-hidden>
        <circle r="412" className="faint" />
        <RingScript text="reachable only over your tailnet  miracle builds miracle  a senior has no hands  " r={R.script2} size={3.2} />
      </svg></div>
    </>
  )
}
/** The Seal's bones alone: the heptagram and the pentagram within it, etched. Decoration, for places that are not the Altar. */
export function SealBones() {
  return (
    <svg className="or-layer seal" viewBox={VIEW} aria-hidden>
      <defs><filter id="etch-door" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".018" numOctaves="2" seed="7" /><feDisplacementMap in="SourceGraphic" scale="9" /></filter></defs>
      <g filter="url(#etch-door)" className="or-etch">
        <path d={poly(R.core, 7)} pathLength={1} /><path d={poly(R.core, 7, 3)} className="thin" pathLength={1} /><path d={poly(R.core, 7, 2)} className="faint" pathLength={1} />
        <circle r={R.inner} /><circle r={R.plug} className="faint" /><path d={poly(R.plug, 5, 2)} className="red thin star" pathLength={1} />
      </g>
    </svg>
  )
}

export interface OrreryProps {
  core: SealNode[]; plugins: SealNode[]; voice: SealNode
  errands: Errand[]; feed: ScrollEvent[]; towers: Watchtower[]
  /** the moment you were last here: the stretch of the rope since then is lit */
  since?: string
  /** a model is thinking right now, and on whose behalf */
  thinking?: 'you' | 'errands' | 'vigil'
  /** how many things wait on you: the fire behind the Seal burns with it */
  heat: number
  picked?: Focus | null
  onFocus: (f: Focus | null) => void
  onPick: (f: Focus) => void
}

export const Orrery = memo(function Orrery({ core, plugins, voice, errands, feed, towers, since, thinking, heat, picked, onFocus, onPick }: OrreryProps) {
  const now = useMinute()
  const box = useRef<HTMLDivElement>(null)
  const [turns, setTurns] = useState(0)
  useEffect(() => { const h = () => setTurns((n) => n + 1); window.addEventListener('miracle:sealed', h); return () => window.removeEventListener('miracle:sealed', h) }, [])

  // Depth: the rings lean a little away from the hand. Two custom properties, read only by transforms.
  useEffect(() => {
    const el = box.current
    if (!el || plain || !matchMedia('(hover: hover) and (pointer: fine)').matches) return
    let raf = 0
    const move = (e: PointerEvent) => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const b = el.getBoundingClientRect()
        const x = Math.max(-1, Math.min(1, (e.clientX - (b.left + b.width / 2)) / (innerWidth / 2))), y = Math.max(-1, Math.min(1, (e.clientY - (b.top + b.height / 2)) / (innerHeight / 2)))
        el.style.setProperty('--px', x.toFixed(3)); el.style.setProperty('--py', y.toFixed(3))
      })
    }
    window.addEventListener('pointermove', move, { passive: true })
    return () => { window.removeEventListener('pointermove', move); cancelAnimationFrame(raf) }
  }, [])

  const seven = core.slice(0, 7), five = plugins.slice(0, 5)
  const live = useMemo(() => errands.filter((e) => LIVE.includes(e.state)).sort((a, b) => LIVE.indexOf(a.state) - LIVE.indexOf(b.state)).slice(0, 9), [errands])

  // The Hours: the last day in knots of twenty minutes.
  const beads = useMemo(() => {
    const by = new Map<number, ScrollEvent[]>()
    for (const e of feed) {
      const age = now - Date.parse(e.ts)
      if (!(age >= 0) || age > DAY - BUCKET * 2) continue
      const k = Math.floor(Date.parse(e.ts) / BUCKET)
      const l = by.get(k); if (l) l.push(e); else by.set(k, [e])
    }
    return [...by.entries()].map(([k, events]) => ({ k, at: (k + 0.5) * BUCKET, events, age: (now - (k + 0.5) * BUCKET) / DAY, tone: tone(events) }))
  }, [feed, now])
  const nowA = hourAngle(now)
  const sinceMs = since ? Date.parse(since) : NaN
  const away = sinceMs && now - sinceMs > 4 * 60_000 ? Math.min(345, ((now - sinceMs) / DAY) * 360) : 0

  const is = (f: Focus) => !!picked && picked.kind === f.kind && (
    (f.kind === 'node' && picked.kind === 'node' && picked.node.id === f.node.id) || (f.kind === 'errand' && picked.kind === 'errand' && picked.errand.id === f.errand.id) ||
    (f.kind === 'hour' && picked.kind === 'hour' && picked.at === f.at) || (f.kind === 'quarter' && picked.kind === 'quarter' && picked.group === f.group))
  /** Everything on the instrument answers the same way to the hand, to the keyboard and to a press. */
  const ask = (f: Focus, label: string) => ({
    role: 'button', tabIndex: 0, 'aria-label': label, 'aria-pressed': is(f),
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') onFocus(f) }, onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') onFocus(null) },
    onFocus: () => onFocus(f), onBlur: () => onFocus(null),
    onClick: () => onPick(f), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(f) } },
  })

  const node = (n: SealNode, x: number, y: number, r: number, i: number) => {
    const f: Focus = { kind: 'node', node: n }
    return (
      <g key={n.id} data-aether={`node:${n.id}`} className={`seal-node s-${n.status} ${is(f) ? 'picked' : ''}`} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`} style={{ ['--i' as any]: i }} {...ask(f, `${n.label}: ${n.status}${n.hint ? ', ' + n.hint : ''}`)}>
        <circle r={r + 16} className="or-hit" />
        <circle r={r + 9} className="halo" />
        <circle r={r + 4} className="answer" />
        <circle r={r} className="dot" />
        {!plain && <path d={`M0,${-r * 0.55}V${r * 0.55}M${-r * 0.4},${-r * 0.12}H${r * 0.4}`} className="cross" />}
      </g>
    )
  }
  // The thread a thought travels: from whoever asked, to the Choir.
  const choirAt = seven.findIndex((n) => n.id === 'choir'), askerAt = seven.findIndex((n) => n.id === 'ophanim')
  const thread = thinking && choirAt >= 0 ? (() => {
    const [bx, by] = pt(R.core, choirAt, 7)
    const [ax, ay] = thinking === 'errands' && askerAt >= 0 ? pt(R.core, askerAt, 7) : [0, 0]
    return `M${ax.toFixed(1)},${ay.toFixed(1)}Q${((ax + bx) / 2 * 0.55).toFixed(1)},${((ay + by) / 2 * 0.55).toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}`
  })() : null

  const vb = `${-VB} ${-VB} ${VB * 2} ${VB * 2}`
  return (
    <div ref={box} data-aether="seal" className={`orrery ${thinking ? 'thinking' : ''} ${heat ? 'asked' : 'still'}`} style={{ ['--heat' as any]: Math.min(1, heat / 5).toFixed(2) }} role="group" aria-label="The Orrery: every part of the hub, its work in flight, and the last day">
      {!plain && <Firmament heat={Math.min(1, heat / 5)} busy={!!thinking} />}
      {!plain && <SealRings turns={turns} />}

      <svg className="or-layer or-main seal" viewBox={vb}>
        {!plain && <defs><filter id="etch" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".018" numOctaves="2" seed="7" /><feDisplacementMap in="SourceGraphic" scale="9" /></filter></defs>}

        {/* ── the Hours ── */}
        <g className="or-hours">
          <path className="or-night" d={arc(R.hours, 90, 270)} />
          <circle className="or-rope" r={R.hours} />
          {Array.from({ length: 24 }, (_, h) => { if (h % 12 === 0) return null; const a = h * 15, long = h % 6 === 0; const [x0, y0] = at(R.hours - (long ? 13 : 6), a), [x1, y1] = at(R.hours + (long ? 13 : 6), a); return <path key={h} className={long ? 'or-tick long' : 'or-tick'} d={`M${x0.toFixed(1)},${y0.toFixed(1)}L${x1.toFixed(1)},${y1.toFixed(1)}`} /> })}
          {/* the sun at the head of the dial, the moon at its foot */}
          <g className="or-sun" transform={`translate(0,${-R.hours})`}><circle r="8" />{[0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const [x0, y0] = at(12, a), [x1, y1] = at(17, a); return <path key={a} d={`M${x0.toFixed(1)},${y0.toFixed(1)}L${x1.toFixed(1)},${y1.toFixed(1)}`} /> })}</g>
          <path className="or-moon" transform={`translate(0,${R.hours})`} d="M4,-11a11,11 0 1 0 0,22a8.5,8.5 0 1 1 0,-22Z" />
          {away > 0 && <path className="or-away" d={arc(R.hours + 17, nowA - away, nowA)} pathLength={1} />}
          {beads.map((b) => {
            const f: Focus = { kind: 'hour', at: b.at, events: b.events }
            const [x, y] = at(R.hours, hourAngle(b.at)), r = 7.5 + Math.min(4, b.events.length - 1) * 2
            return (
              <g key={b.k} className={`or-bead b-${b.tone} ${is(f) ? 'picked' : ''}`} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`} style={{ ['--age' as any]: b.age.toFixed(2) }}
                {...ask(f, `${new Date(b.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}: ${b.events.length === 1 ? b.events[0].summary : `${b.events.length} things happened`}`)}>
                <circle r="20" className="or-hit" /><circle r={r} className="or-knot" />
              </g>
            )
          })}
          <g className="or-now" transform={`rotate(${nowA.toFixed(2)})`}><path d={`M0,${-R.hours - 20}V${-R.hours + 20}`} /><path className="or-gem" d={`M0,${-R.hours - 9}l7,9l-7,9l-7,-9Z`} /></g>
        </g>

        {/* ── the Seal of Miracle ── */}
        {plain ? (
          <g className="or-map">
            <circle r={R.core} /><circle r={R.plug} />
            {seven.map((n, i) => { const [x, y] = pt(R.core, i, 7); return <path key={n.id} d={`M0,0L${x.toFixed(1)},${y.toFixed(1)}`} /> })}
          </g>
        ) : (
          <g filter="url(#etch)" className="or-etch">
            <path d={poly(R.core, 7)} pathLength={1} />
            <path d={poly(R.core, 7, 3)} className="thin" pathLength={1} />
            <path d={poly(R.core, 7, 2)} className="faint" pathLength={1} />
            <circle r={R.inner} /><circle r={R.plug} className="faint" />
            <path d={poly(R.plug, 5, 2)} className="red thin star" pathLength={1} />
            {[-52, -90, -128, 52, 90, 128].map((a, i) => <path key={i} className="faint wingbone" transform={`rotate(${a + 90})`} d="M0,-34 Q26,-70 6,-128 Q-4,-96 -14,-72 Q-6,-52 0,-34Z M2,-52 Q10,-84 4,-112" />)}
          </g>
        )}
        {thread && <path className="or-thread" d={thread} />}
        {seven.map((n, i) => { const [x, y] = pt(R.core, i, 7); return node(n, x, y, 17, i) })}
        {five.map((n, i) => { const [x, y] = pt(R.plug, i, 5); return node(n, x, y, 12, i + 7) })}
        {node(voice, 0, 0, 26, 12)}
        {seven.map((n, i) => { const [x, y] = pt(R.coreLabel, i, 7); return <text key={n.id} x={x.toFixed(1)} y={(y + 8).toFixed(1)} className="seal-label" textAnchor={x < -120 ? 'start' : x > 120 ? 'end' : 'middle'} dx={x < -120 ? -34 : x > 120 ? 34 : 0}>{n.label}</text> })}
        {five.map((n, i) => { const [x, y] = pt(R.plugLabel, i, 5); return <text key={n.id} x={x.toFixed(1)} y={(y + 6).toFixed(1)} className="seal-label small" textAnchor="middle">{n.label}</text> })}

        {/* ── the four Watchtowers ── */}
        {QUARTERS.map((q) => {
          const ws = towers.filter((w) => w.group === q.group)
          const f: Focus = { kind: 'quarter', group: q.group, towers: ws }
          const rings = ws.map((w) => ({ w, f: fraction(w.value) })).filter((x): x is { w: Watchtower; f: number } => x.f !== null).slice(0, 4)
          const pips = ws.filter((w) => fraction(w.value) === null).slice(0, 6)
          const state = worst(ws)
          return (
            <g key={q.group} className={`or-quarter q-${state} ${is(f) ? 'picked' : ''}`} transform={`translate(${q.x * 512},${q.y * 512})`} {...ask(f, `${q.group}: ${ws.length ? ws.map((w) => `${w.label} ${w.value ?? w.status}`).join(', ') : 'no watch kept'}`)}>
              <circle r="88" className="or-hit" /><circle r="80" className="or-frame" />
              {rings.map(({ w, f: v }, i) => {
                const r = 68 - i * 10.5, c = 2 * Math.PI * r
                return <g key={w.id} className={`or-gauge w-${w.status}`}><circle r={r} className="g-track" /><circle r={r} className="g-fill" transform="rotate(-90)" strokeDasharray={`${(c * v).toFixed(1)} ${c.toFixed(1)}`} style={{ ['--c' as any]: c.toFixed(1) }} /></g>
              })}
              {pips.map((w, i) => { const [x, y] = at(rings.length ? 68 - rings.length * 10.5 - 4 : 54, (360 / Math.max(pips.length, 1)) * i + (pips.length % 2 ? 0 : 180 / pips.length)); return <path key={w.id} className={`or-pip w-${w.status}`} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`} d={plain ? 'M-6,0a6,6 0 1 0 12,0a6,6 0 1 0 -12,0' : 'M0,-8L8,0L0,8L-8,0Z'} /> })}
              {!ws.length && <circle r="54" className="g-track" />}
              <path className="or-glyph" transform={rings.length > 2 ? 'translate(-10.8,-10.8) scale(.9)' : 'translate(-19.2,-19.2) scale(1.6)'} d={q.glyph} />
            </g>
          )
        })}
      </svg>

      {/* ── errands in flight: the ophanim on their orbit ── */}
      <div className="or-plane p-near"><svg className={`or-layer or-orbit n-${live.length}`} viewBox={vb}>
        <circle r={R.orbit} className="or-track" />
        {live.map((e, i) => {
          const f: Focus = { kind: 'errand', errand: e }
          const [x, y] = at(R.orbit, (360 / live.length) * i + 26)
          return (
            <g key={e.id} className={`or-wheel ow-${e.state} ${is(f) ? 'picked' : ''}`} data-entity={`errand:${e.id}`} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`} {...ask(f, `Errand ${e.state.replace('_', ' ')}: ${e.title}`)}>
              <circle r="38" className="or-hit" />
              <g transform="translate(-30,-30)"><Ophan state={e.state} cloud={!worksHere(e.worker)} spent={errandProgress(e)} size={60} /></g>
            </g>
          )
        })}
      </svg></div>
    </div>
  )
})
