// The votive rack: one candle for each thing that waits on you. How long it has waited is how far it has
// burned down; what it is is the colour of its flame (red for what cannot be undone, ember for a petition,
// gilt for work ready to seal, bone for what the Vigil left). Rest on a candle and its card answers; press it
// and you are taken there. Answer the card and the candle goes out.
//
// The flames are one small canvas. They lean from the wind of your hand as it passes. In quiet rites, with
// reduced motion, or in the plain look there is no canvas: the same list stands as still flames or as chips.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cast, rite, strike } from '../../aether'
import { Icon } from '../../sigils'
import { plain } from '../../skin'
import { ago } from '../../store'

export interface Votive { id: string; kind: 'grave' | 'petition' | 'review' | 'finding'; title: string; at: string; /** what kind of thing it is, in a word */ word: string }
type Shown = Votive & { out?: boolean }
const RGB: Record<Votive['kind'], [number, number, number]> = { grave: [205, 40, 30], petition: [232, 84, 48], review: [214, 172, 84], finding: [222, 212, 190] }
const ICON: Record<Votive['kind'], string> = { grave: 'flame', petition: 'altar', review: 'seal', finding: 'vigil' }
/** How much wax is left: a fresh candle stands tall, one two days old is a stub. */
export const wax = (iso: string) => { const age = Date.now() - Date.parse(iso); return Number.isFinite(age) ? 1 - Math.sqrt(Math.max(0, Math.min(1, age / (48 * 3_600_000)))) : 0.6 }
export const waits = (id: string) => document.querySelector<HTMLElement>(`[data-waits="${id.replace(/["\\]/g, '')}"]`)

/** The list, with whatever just left it kept a moment longer so it can be seen to go out. */
function useLingering(items: Votive[], ms: number): Shown[] {
  const [shown, setShown] = useState<Shown[]>(items)
  const timers = useRef(new Map<string, number>())
  useEffect(() => {
    setShown((prev) => {
      const ids = new Set(items.map((i) => i.id))
      const out: Shown[] = prev.filter((p) => !ids.has(p.id)).map((p) => ({ ...p, out: true }))
      for (const g of out) if (!timers.current.has(g.id)) timers.current.set(g.id, window.setTimeout(() => { timers.current.delete(g.id); setShown((s) => s.filter((x) => x.id !== g.id || !x.out)) }, ms))
      // Each stays in the place it had; new ones join at the end of their kind.
      const merged: Shown[] = [...items]
      for (const g of out) { const i = prev.findIndex((p) => p.id === g.id); merged.splice(Math.min(i, merged.length), 0, g) }
      return merged
    })
  }, [items, ms])
  useEffect(() => () => { for (const t of timers.current.values()) clearTimeout(t) }, [])
  return shown
}

export function Votives({ items }: { items: Votive[] }) {
  const shown = useLingering(items, 1500)
  const rack = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [hot, setHot] = useState<string | null>(null)
  const live = !plain && rite.level === 'full' && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const key = shown.map((v) => v.id + (v.out ? '!' : '')).join(' ')

  // Rest on a candle and the card it stands for answers.
  useEffect(() => {
    const el = hot ? waits(hot) : null
    el?.classList.add('kin')
    return () => el?.classList.remove('kin')
  }, [hot])

  // ── the fire ──
  const flames = useRef<{ id: string; x: number; y: number; rgb: [number, number, number]; size: number; out: boolean; phase: number; wind: number; born: number; died: number }[]>([])
  useLayoutEffect(() => {
    const el = rack.current
    if (!el || !live) return
    const measure = () => {
      const b = el.getBoundingClientRect(), old = new Map(flames.current.map((f) => [f.id, f]))
      flames.current = [...el.querySelectorAll<HTMLElement>('.votive')].map((c) => {
        const w = c.querySelector('.wick')!.getBoundingClientRect(), id = c.dataset.votive!, v = shown.find((s) => s.id === id)!, was = old.get(id)
        return { id, x: w.left + w.width / 2 - b.left, y: w.top - b.top + 1, rgb: RGB[v.kind], size: v.kind === 'grave' ? 1.18 : v.kind === 'finding' ? 0.8 : 1, out: !!v.out, phase: was?.phase ?? Math.random() * 40, wind: was?.wind ?? 0, born: was?.born ?? performance.now() + Math.random() * 420, died: v.out ? was?.died || performance.now() : 0 }
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [key, live])

  useEffect(() => {
    const cv = canvas.current, el = rack.current
    if (!cv || !el || !live) return
    const g = cv.getContext('2d')!
    let raf = 0, seen = true, last = performance.now(), W = 0, H = 0
    const fit = () => { const d = Math.min(devicePixelRatio || 1, 2); W = el.clientWidth; H = el.clientHeight; cv.width = Math.round(W * d); cv.height = Math.round(H * d); g.setTransform(d, 0, 0, d, 0, 0) }
    fit()
    const ro = new ResizeObserver(fit); ro.observe(el)
    // The wind of the hand: moving past a flame pushes it over; it rights itself.
    let px = -1e4, pt = 0
    const move = (e: PointerEvent) => {
      const b = el.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, t = performance.now()
      if (y > -60 && y < H + 40 && t - pt < 80) { const v = (x - px) / Math.max(8, t - pt); for (const f of flames.current) { const d = Math.abs(f.x - x); if (d < 70) f.wind += v * (1 - d / 70) * 5 } }
      px = x; pt = t
    }
    window.addEventListener('pointermove', move, { passive: true })
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen && !raf) { last = performance.now(); raf = requestAnimationFrame(frame) } })
    io.observe(el)
    const tear = (x: number, y: number, h: number, w: number, lean: number) => {
      g.beginPath(); g.moveTo(x - w * 0.5, y)
      g.bezierCurveTo(x - w * 1.25, y - h * 0.28, x - w * 0.35 + lean * 0.45, y - h * 0.72, x + lean, y - h)
      g.bezierCurveTo(x + w * 0.35 + lean * 0.45, y - h * 0.72, x + w * 1.25, y - h * 0.28, x + w * 0.5, y)
      g.closePath(); g.fill()
    }
    function frame(now: number) {
      raf = 0
      const dt = Math.min(now - last, 50); last = now
      g.clearRect(0, 0, W, H)
      g.globalCompositeOperation = 'lighter'
      const t = now / 1000
      for (const f of flames.current) {
        f.wind *= Math.pow(0.9, dt / 16)
        f.wind = Math.max(-9, Math.min(9, f.wind))
        const [r, gr, b] = f.rgb
        if (f.out) {
          // gone out: a thread of smoke climbs from the wick and thins
          const k = Math.min(1, (now - f.died) / 1400)
          g.strokeStyle = `rgba(200,192,176,${(0.5 * (1 - k)).toFixed(3)})`; g.lineWidth = 1.2; g.lineCap = 'round'
          g.beginPath(); g.moveTo(f.x, f.y)
          const top = 44 * k + 8
          for (let s = 4; s <= top; s += 4) g.lineTo(f.x + Math.sin(s * 0.16 + t * 3 + f.phase) * (s * 0.13) + f.wind * s * 0.05, f.y - s)
          g.stroke()
          if (k < 0.25) { g.fillStyle = `rgba(${r},${gr},${b},${(0.8 * (1 - k * 4)).toFixed(3)})`; g.beginPath(); g.arc(f.x, f.y, 1.8, 0, 7); g.fill() }
          continue
        }
        const grow = Math.max(0, Math.min(1, (now - f.born) / 420))
        if (!grow) continue
        const p = t * 1.0 + f.phase
        const flick = 1 + 0.07 * Math.sin(p * 9.1) + 0.05 * Math.sin(p * 14.7 + 1.1) + 0.04 * Math.sin(p * 23.3)
        const h = 17 * f.size * flick * (0.4 + 0.6 * grow), w = 4.6 * f.size
        const lean = (Math.sin(p * 2.3) * 0.9 + Math.sin(p * 5.9 + 2) * 0.5) * f.size + f.wind
        const glow = g.createRadialGradient(f.x, f.y - h * 0.5, 0, f.x, f.y - h * 0.5, 30 * f.size)
        glow.addColorStop(0, `rgba(${r},${gr},${b},${(0.2 * grow * flick).toFixed(3)})`); glow.addColorStop(1, `rgba(${r},${gr},${b},0)`)
        g.fillStyle = glow; g.fillRect(f.x - 32, f.y - h - 26, 64, h + 52)
        g.fillStyle = `rgba(${r},${gr},${b},.5)`; tear(f.x, f.y, h, w, lean)
        g.fillStyle = `rgba(${Math.min(255, r + 30)},${Math.min(255, gr + 70)},${Math.min(255, b + 40)},.55)`; tear(f.x, f.y, h * 0.72, w * 0.72, lean * 0.6)
        g.fillStyle = 'rgba(255,246,228,.85)'; tear(f.x, f.y, h * 0.42, w * 0.46, lean * 0.3)
      }
      if (seen && document.visibilityState === 'visible') raf = requestAnimationFrame(frame)
    }
    const wake = () => { if (!raf && seen && document.visibilityState === 'visible') { last = performance.now(); raf = requestAnimationFrame(frame) } }
    document.addEventListener('visibilitychange', wake)
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', wake) }
  }, [live, shown.length > 0])

  if (!shown.length) return null
  const say = shown.find((v) => v.id === hot)
  const go = (v: Shown) => {
    const el = waits(v.id)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    cast({ verb: 'reveal', to: el, silent: false })
    window.setTimeout(() => strike(el, v.kind === 'review' ? 'gilt' : v.kind === 'finding' ? 'bone' : 'ember'), 260)
    el.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true })
  }
  return (
    <div className={`votives ${live ? 'live' : ''}`}>
      <div ref={rack} className="votive-rack" role="list" aria-label="What waits on you, oldest burned lowest">
        {live && <canvas ref={canvas} aria-hidden />}
        {shown.map((v, i) => (
          <button key={v.id} type="button" role="listitem" className={`votive v-${v.kind} ${v.out ? 'out' : ''} ${hot === v.id ? 'hot' : ''} ${i > 0 && shown[i - 1].kind !== v.kind && !(shown[i - 1].kind === 'grave' && v.kind === 'petition') ? 'gap' : ''}`} data-votive={v.id} data-own
            style={{ ['--wax' as any]: wax(v.at).toFixed(3), ['--i' as any]: i }} disabled={v.out}
            aria-label={`${v.word}, waiting ${ago(v.at) === 'now' ? 'since just now' : ago(v.at)}: ${v.title}`}
            onPointerEnter={() => setHot(v.id)} onPointerLeave={() => setHot((h) => (h === v.id ? null : h))} onFocus={() => setHot(v.id)} onBlur={() => setHot((h) => (h === v.id ? null : h))}
            onClick={() => go(v)}>
            <i className="flame" aria-hidden /><i className="wick" aria-hidden /><i className="wax" aria-hidden />
            <span className="v-chip"><Icon name={ICON[v.kind]} size={13} /><span>{v.title}</span><time>{ago(v.at)}</time></span>
          </button>
        ))}
      </div>
      <p className={`votive-say ${say ? 'on' : ''}`} aria-hidden>
        {say ? <><b className={`v-${say.kind}`}>{say.word}</b><span data-own>{say.title}</span><time>{ago(say.at) === 'now' ? 'just now' : `waiting ${ago(say.at)}`}</time></> : <span className="hint">One candle for each thing that waits. The longer it has waited, the lower it has burned.</span>}
      </p>
    </div>
  )
}
