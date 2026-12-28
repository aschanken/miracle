// The hand that traces signs. Hold D and move the pointer (no button needed) and a thread follows it; the
// page of signs rises along the foot of the window and the one you are drawing lights as it is recognised.
// Let go and it is cast: the thread pulls into the true figure, and an ember carries it to where it goes.
// A stroke that is no sign falls slack and nothing happens. The small hand in the lintel does the same for
// a mouse or a finger alone: press it, then draw with the button or the finger held down.
// Reading the stroke is signs.ts; this file is everything you see.
import { useEffect, useRef, useState } from 'react'
import { cast, rite, unravel } from './aether'
import { usePrefs } from './prefs'
import { go } from './router'
import { read, SIGNS, travelled, type Pt, type Reading, type Sign } from './signs'
import { plain } from './skin'
import { hum, voice } from './sound'
import { useHub } from './store'

const still = matchMedia('(prefers-reduced-motion: reduce)')
const path = (pts: readonly Pt[], s: number) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * s).toFixed(1)},${(y * s).toFixed(1)}`).join('')

/** A sign, drawn small: its figure, and a point where the stroke begins. */
export function SignGlyph({ sign, size = 34, className = '' }: { sign: Sign; size?: number; className?: string }) {
  return (
    <svg className={`sign-glyph ${className}`} viewBox="-5 -5 34 34" width={size} height={size} aria-hidden>
      <path d={path(sign.pts, 24)} pathLength={1} />
      {!sign.closed && <circle cx={sign.pts[0][0] * 24} cy={sign.pts[0][1] * 24} r="2.2" />}
    </svg>
  )
}

function perform(sign: Sign, from: { x: number; y: number }) {
  if (sign.act === 'invoke') { cast({ verb: 'summon', from, to: 'invoke' }); useHub.setState({ palette: true }); return }
  if (sign.act === 'scroll') { cast({ verb: 'send', from, to: 'scroll', sigil: 'The Scroll' }); document.querySelector<HTMLElement>('[data-aether="scroll"]')?.click(); return }
  cast({ verb: 'send', from, to: 'rail:' + sign.rail, sigil: sign.name })
  if (sign.to) go(sign.to)
}

// ── the thread: one canvas, made when first needed ──────────────────────────
interface Trail { pts: [number, number][]; born: number; state: 'drawing' | 'cast' | 'slack'; at: number; figure?: { pts: Pt[]; x: number; y: number; s: number } }
let cv: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null, raf = 0
const trails: Trail[] = []
function stage() {
  if (cv) return
  cv = document.createElement('canvas'); cv.className = 'sign-trail'; cv.setAttribute('aria-hidden', 'true')
  document.body.appendChild(cv); g = cv.getContext('2d')
  const fit = () => { const d = Math.min(devicePixelRatio || 1, 2); cv!.width = Math.round(innerWidth * d); cv!.height = Math.round(innerHeight * d); g!.setTransform(d, 0, 0, d, 0, 0) }
  fit(); window.addEventListener('resize', fit)
}
const INK = plain ? { glow: '74,108,247', core: '160,180,255', sure: '53,180,127' } : { glow: '228,72,47', core: '255,236,214', sure: '214,176,88' }
function frame(now: number) {
  raf = 0
  const c = g!
  c.clearRect(0, 0, innerWidth, innerHeight)
  c.globalCompositeOperation = plain ? 'source-over' : 'lighter'; c.lineCap = 'round'; c.lineJoin = 'round'
  for (let i = trails.length - 1; i >= 0; i--) {
    const t = trails[i], age = now - t.at
    const fade = t.state === 'drawing' ? 1 : Math.max(0, 1 - age / (t.state === 'cast' ? 520 : 620))
    if (fade <= 0) { trails.splice(i, 1); continue }
    const ink = t.state === 'cast' ? INK.sure : INK.glow
    const line = (w: number, a: number, col = ink) => {
      c.strokeStyle = `rgba(${col},${(a * fade).toFixed(3)})`; c.lineWidth = w
      c.beginPath()
      t.pts.forEach(([x, y], k) => {
        // a slack thread sags and falls
        const sag = t.state === 'slack' ? Math.sin((k / Math.max(1, t.pts.length - 1)) * Math.PI) * age * 0.09 + age * age * 0.00016 : 0
        k ? c.lineTo(x, y + sag) : c.moveTo(x, y + sag)
      })
      c.stroke()
    }
    if (t.pts.length > 1) { line(12, 0.1); line(4.5, 0.32); line(1.7, 0.95, t.state === 'slack' ? INK.glow : INK.core) }
    if (t.figure && t.state === 'cast') {
      // the true figure, drawn in one breath over what the hand made
      const f = t.figure, k = Math.min(1, age / 200), n = Math.max(2, Math.round(k * f.pts.length))
      for (const [w, a] of [[9, 0.14], [2.2, 1]] as const) {
        c.strokeStyle = `rgba(${INK.sure},${(a * fade).toFixed(3)})`; c.lineWidth = w
        c.beginPath(); for (let p = 0; p < n; p++) { const X = f.x + f.pts[p][0] * f.s, Y = f.y + f.pts[p][1] * f.s; p ? c.lineTo(X, Y) : c.moveTo(X, Y) } c.stroke()
      }
    }
  }
  if (trails.length) raf = requestAnimationFrame(frame)
}
const wake = () => { stage(); if (!raf) raf = requestAnimationFrame(frame) }
const dense = (pts: readonly Pt[]) => { const out: Pt[] = []; for (let i = 1; i < pts.length; i++) for (let s = i === 1 ? 0 : 1; s <= 6; s++) out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * (s / 6), pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * (s / 6)]); return out }

/** Mount once. Listens for the held key, draws the thread, shows the page of signs. */
export function Signs() {
  const [open, setOpen] = useState<false | 'key' | 'hand'>(false)
  const [reading, setReading] = useState<Reading | null>(null)
  const [hint, setHint] = useState(false)
  const s = useRef({ mode: false as false | 'key' | 'hand', trail: null as Trail | null, down: false, lastRead: 0, hintT: 0 })

  useEffect(() => {
    const st = s.current
    const begin = (mode: 'key' | 'hand') => { st.mode = mode; st.trail = null; st.down = false; setReading(null); setHint(false); clearTimeout(st.hintT); setOpen(mode); document.documentElement.dataset.signing = mode; if (mode === 'key') hum.start(2600) }
    const end = () => { st.mode = false; st.trail = null; st.down = false; hum.stop(); setOpen(false); setReading(null); delete document.documentElement.dataset.signing }
    const add = (x: number, y: number) => {
      if (!st.trail) { st.trail = { pts: [], born: performance.now(), state: 'drawing', at: performance.now() }; trails.push(st.trail) }
      const p = st.trail.pts, last = p[p.length - 1]
      if (last && Math.hypot(x - last[0], y - last[1]) < 3) return
      p.push([x, y]); wake()
      const now = performance.now()
      if (now - st.lastRead > 70) { st.lastRead = now; setReading(read(p)) }
    }
    const finish = () => {
      const t = st.trail, mode = st.mode
      end()
      if (!t || travelled(t.pts) < 36) {
        if (t) { t.state = 'slack'; t.at = performance.now(); wake() }
        // A tap with no stroke: show the page of signs for a moment, so the gesture can be learned.
        if (mode === 'key') { setHint(true); clearTimeout(st.hintT); st.hintT = window.setTimeout(() => setHint(false), 4200) }
        return
      }
      const r = read(t.pts)
      t.at = performance.now()
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (const [x, y] of t.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
      const mid = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }
      if (r?.sure) {
        t.state = 'cast'
        // lay the true figure over the stroke, in the stroke's own size and place
        let fx0 = Infinity, fx1 = -Infinity, fy0 = Infinity, fy1 = -Infinity
        for (const [x, y] of r.sign.pts) { fx0 = Math.min(fx0, x); fx1 = Math.max(fx1, x); fy0 = Math.min(fy0, y); fy1 = Math.max(fy1, y) }
        const size = Math.max(x1 - x0, y1 - y0) / Math.max(fx1 - fx0, fy1 - fy0, 0.001)
        if (!still.matches && rite.level === 'full') t.figure = { pts: dense(r.sign.pts), s: size, x: mid.x - ((fx0 + fx1) / 2) * size, y: mid.y - ((fy0 + fy1) / 2) * size }
        wake()
        perform(r.sign, mid)
      } else { t.state = 'slack'; wake(); unravel(mid) }
    }

    const typing = (el: EventTarget | null) => { const e = el as HTMLElement | null; return !!e && (e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)) }
    const keydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && st.mode) { e.stopPropagation(); const t = st.trail; end(); if (t) { t.state = 'slack'; t.at = performance.now(); wake() } return }
      if (e.key.toLowerCase() !== 'd' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || useHub.getState().palette || usePrefs.getState().touring) return
      e.preventDefault()
      if (e.repeat || st.mode) return
      begin('key')
    }
    const keyup = (e: KeyboardEvent) => { if (e.key.toLowerCase() === 'd' && st.mode === 'key') finish() }
    const move = (e: PointerEvent) => { if (st.mode === 'key' || (st.mode === 'hand' && st.down)) add(e.clientX, e.clientY) }
    const down = (e: PointerEvent) => { if (st.mode !== 'hand') return; if ((e.target as Element | null)?.closest?.('.signbook, [data-sign-hand]')) return; e.preventDefault(); st.down = true; hum.start(2600); add(e.clientX, e.clientY) }
    const up = () => { if (st.mode === 'hand' && st.down) finish() }
    const blur = () => { if (st.mode) { const t = st.trail; end(); if (t) { t.state = 'slack'; t.at = performance.now(); wake() } } }
    const arm = () => { if (st.mode) blur(); else { voice('reveal'); begin('hand') } }
    window.addEventListener('keydown', keydown, true); window.addEventListener('keyup', keyup, true)
    window.addEventListener('pointermove', move, { passive: true }); window.addEventListener('pointerdown', down, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true)
    window.addEventListener('blur', blur); window.addEventListener('miracle:sign', arm)
    return () => {
      window.removeEventListener('keydown', keydown, true); window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', down, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true)
      window.removeEventListener('blur', blur); window.removeEventListener('miracle:sign', arm); clearTimeout(st.hintT)
    }
  }, [])

  if (!open && !hint) return null
  return (
    <>
      {open === 'hand' && <div className="sign-veil" aria-hidden />}
      <div className={`signbook ${open ? 'open' : 'hinting'}`} role="status" aria-label="Signs you can trace">
        <p>{open === 'hand' ? <><b>Draw a sign</b> with the button held, then let go. <kbd>esc</kbd> puts the hand down.</> : open ? <><b>Trace a sign</b> and let go of <kbd>D</kbd> to cast it.</> : <><b>Hold <kbd>D</kbd> and move the pointer</b> to trace one of these. Let go to cast it.</>}</p>
        <ul>
          {SIGNS.map((sign) => {
            const on = reading?.sign.id === sign.id
            return <li key={sign.id} className={on ? (reading!.sure ? 'on' : 'near') : ''} title={sign.how}><SignGlyph sign={sign} size={30} /><b>{sign.name}</b></li>
          })}
        </ul>
      </div>
    </>
  )
}

/** Lets a mouse or a finger alone trace a sign: the lintel's small hand. */
export const armSigns = () => window.dispatchEvent(new Event('miracle:sign'))
