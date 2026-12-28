// The Aether: one canvas above the whole app, and the small grammar of things that happen on it.
// An action in Miracle has three beats: its sigil is traced where you pressed, an ember carries it
// to wherever the result now lives, and that place answers. Nothing here ever delays the real
// action: the request has already left before the first frame is drawn. Built for Firefox first:
// no canvas shadows, only additive sprites.
import { spellPolyline, type Pt } from './spell'
import { voice } from './sound'
import { plain } from './skin'
import { dispatch, hop } from './dispatch'

export type Target = Element | string | { x: number; y: number } | null | undefined
export type Verb = 'send' | 'seal' | 'summon' | 'banish' | 'reveal' | 'refuse' | 'turn'
export type Tone = 'ember' | 'gilt' | 'bone' | 'blood'
type RGB = readonly [number, number, number]
const RGBS: Record<Tone, RGB> = { ember: [228, 72, 47], gilt: [214, 176, 88], bone: [239, 230, 210], blood: [179, 38, 30] }

/** How much theatre: 'full' draws everything, 'quiet' keeps only the answering flare and the sound. */
export const rite = { level: (localStorage.getItem('miracle.rite') === 'quiet' ? 'quiet' : 'full') as 'full' | 'quiet' }
export function setRite(level: 'full' | 'quiet') { rite.level = level; localStorage.setItem('miracle.rite', level) }
const still = matchMedia('(prefers-reduced-motion: reduce)')
const calm = () => rite.level === 'quiet' || still.matches

// ── where things are ────────────────────────────────────────────────────────
// Anything that can be flown to carries data-aether="rail:voice", "seal", "node:choir", "scroll"…
export function find(t: Target): Element | null {
  if (!t || typeof t !== 'string') return t instanceof Element ? t : null
  return document.querySelector(/^[.#[]/.test(t) ? t : `[data-aether="${t}"]`)
}
export function at(t: Target): { x: number; y: number } | null {
  if (!t) return null
  if (typeof t === 'object' && !(t instanceof Element)) return t
  const el = find(t)
  if (!el) return null
  const b = el.getBoundingClientRect()
  if (!b.width && !b.height) return null
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
}

// The control you last pressed is where a spell starts, unless the caller says otherwise.
let lastPress: Element | null = null
const remember = (e: Event) => {
  const el = (e.target as Element | null)?.closest?.('button, a, [role="button"], [role="radio"], [role="switch"], input, textarea, select, li')
  if (el) lastPress = el
}
document.addEventListener('pointerdown', remember, true)
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') remember(e) }, true)
export const pressed = () => (lastPress?.isConnected ? lastPress : null)

/** Make a place answer: restarts a short CSS flare on it. Cheap, and all that 'quiet' ever shows. */
export function strike(t: Target, tone: Tone = 'ember') {
  const el = find(t) as HTMLElement | SVGElement | null
  if (!el) return
  el.classList.remove('struck', 'struck-ember', 'struck-gilt', 'struck-bone', 'struck-blood')
  void el.getBoundingClientRect() // let the removal land, so the animation starts over
  el.classList.add('struck', 'struck-' + tone)
  window.setTimeout(() => el.classList.remove('struck', 'struck-' + tone), 900)
}

// ── the canvas ──────────────────────────────────────────────────────────────
let cv: HTMLCanvasElement | null = null
let g: CanvasRenderingContext2D | null = null
let dpr = 1, raf = 0, last = 0
function stage() {
  if (cv) return
  cv = document.createElement('canvas')
  cv.className = 'aether'
  cv.setAttribute('aria-hidden', 'true')
  document.body.appendChild(cv)
  g = cv.getContext('2d')
  const fit = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    cv!.width = Math.round(innerWidth * dpr); cv!.height = Math.round(innerHeight * dpr)
  }
  fit()
  window.addEventListener('resize', fit)
}

// One soft point of light for the needle's eye; everything else on the Aether is a ruled line.
const sprites = new Map<Tone, HTMLCanvasElement>()
function sprite(tone: Tone) {
  let s = sprites.get(tone)
  if (s) return s
  s = document.createElement('canvas'); s.width = s.height = 48
  const c = s.getContext('2d')!, [r, gr, b] = RGBS[tone]
  const grad = c.createRadialGradient(24, 24, 0, 24, 24, 24)
  grad.addColorStop(0, `rgba(255,250,240,1)`); grad.addColorStop(0.2, `rgba(${r},${gr},${b},.85)`)
  grad.addColorStop(0.55, `rgba(${r},${gr},${b},.16)`); grad.addColorStop(1, `rgba(${r},${gr},${b},0)`)
  c.fillStyle = grad; c.fillRect(0, 0, 48, 48)
  sprites.set(tone, s)
  return s
}
const rgba = (tone: Tone, a: number) => { const [r, gr, b] = RGBS[tone]; return `rgba(${r},${gr},${b},${Math.max(0, a).toFixed(3)})` }

// Thread ends: short cut lengths of thread that fall or lift away. Never glitter.
interface Lint { x: number; y: number; vx: number; vy: number; ax: number; ay: number; len: number; life: number; max: number; tone: Tone; lift: number; drag: number; spin: number }
interface Fx { t: number; ms: number; delay: number; draw: (c: CanvasRenderingContext2D, k: number, dt: number) => void; done?: () => void }
const lints: Lint[] = []
const fxs: Fx[] = []

function lint(x: number, y: number, tone: Tone, o: Partial<Lint> = {}) {
  if (lints.length > 160) return
  const a = Math.random() * Math.PI * 2
  lints.push({ x, y, vx: 0, vy: 0, ax: Math.cos(a), ay: Math.sin(a), len: 5 + Math.random() * 6, life: 0, max: 360 + Math.random() * 300, tone, lift: 0, drag: 0.002, spin: (Math.random() - 0.5) * 0.004, ...o })
}
function add(ms: number, draw: Fx['draw'], done?: () => void, delay = 0) {
  stage()
  fxs.push({ t: 0, ms, delay, draw, done })
  wake()
}
function wake() { stage(); if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame) } }

// Kinship arcs (see kin below) live as long as the pointer rests on something.
let kinArcs: { a: { x: number; y: number }; b: { x: number; y: number } }[] = []
let kinAge = 0

function frame(now: number) {
  const c = g!, dt = Math.min(now - last, 40)
  last = now
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  c.clearRect(0, 0, innerWidth, innerHeight)
  c.globalCompositeOperation = 'lighter'
  c.lineCap = 'round'; c.lineJoin = 'round'
  for (let i = fxs.length - 1; i >= 0; i--) {
    const f = fxs[i]
    if (f.delay > 0) { f.delay -= dt; continue }
    f.t += dt
    const k = Math.min(1, f.t / f.ms)
    f.draw(c, k, dt)
    if (k >= 1) { fxs.splice(i, 1); f.done?.() }
  }
  for (let i = lints.length - 1; i >= 0; i--) {
    const m = lints[i]
    m.life += dt
    if (m.life >= m.max) { lints.splice(i, 1); continue }
    const slow = Math.max(0, 1 - m.drag * dt)
    m.vx *= slow; m.vy = m.vy * slow - m.lift * dt
    m.x += m.vx * dt; m.y += m.vy * dt
    const cs = Math.cos(m.spin * dt), sn = Math.sin(m.spin * dt), ax = m.ax * cs - m.ay * sn
    m.ay = m.ax * sn + m.ay * cs; m.ax = ax
    const k = 1 - m.life / m.max
    c.strokeStyle = rgba(m.tone, 0.85 * k); c.lineWidth = 1.1
    c.beginPath(); c.moveTo(m.x - m.ax * m.len / 2, m.y - m.ay * m.len / 2); c.lineTo(m.x + m.ax * m.len / 2, m.y + m.ay * m.len / 2); c.stroke()
  }
  if (kinArcs.length) {
    kinAge = Math.min(1, kinAge + dt / 160)
    c.setLineDash([3, 5]); c.lineDashOffset = -now / 60
    c.strokeStyle = rgba('bone', 0.5 * kinAge); c.lineWidth = 1
    for (const { a, b } of kinArcs) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, bow = Math.min(90, d * 0.18)
      c.beginPath(); c.moveTo(a.x, a.y); c.quadraticCurveTo((a.x + b.x) / 2 - (dy / d) * bow, (a.y + b.y) / 2 + (dx / d) * bow, b.x, b.y); c.stroke()
    }
    c.setLineDash([])
  }
  if (fxs.length || lints.length || kinArcs.length) raf = requestAnimationFrame(frame)
  else { raf = 0; c.clearRect(0, 0, innerWidth, innerHeight) }
}

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2)
const out = (k: number) => 1 - Math.pow(1 - k, 3)

// ── the strokes of the grammar ──────────────────────────────────────────────
/** A needle draws a thread from a to b in a bowed line; on landing the thread pulls taut and is gone. */
function flight(a: { x: number; y: number }, b: { x: number; y: number }, tone: Tone, ms: number, done?: () => void, delay = 0) {
  const dx = b.x - a.x, dy = b.y - a.y, dist = Math.hypot(dx, dy) || 1
  const bow = Math.min(150, dist * 0.26) * (dx * dy > 0 ? -1 : 1)
  const qx = (a.x + b.x) / 2 + (-dy / dist) * bow, qy = (a.y + b.y) / 2 + (dx / dist) * bow - Math.min(50, dist * 0.07)
  const img = sprite(tone)
  const line = (c: CanvasRenderingContext2D, cx: number, cy: number, ex: number, ey: number, w: number, alpha: number) => {
    c.strokeStyle = rgba(tone, alpha); c.lineWidth = w
    c.beginPath(); c.moveTo(a.x, a.y); c.quadraticCurveTo(cx, cy, ex, ey); c.stroke()
  }
  add(ms, (c, k) => {
    const t = ease(k), u = 1 - t
    const x = u * u * a.x + 2 * u * t * qx + t * t * b.x, y = u * u * a.y + 2 * u * t * qy + t * t * b.y
    // the part of the curve already sewn: its control point is the lerp of a and q
    const cx = a.x + (qx - a.x) * t, cy = a.y + (qy - a.y) * t
    line(c, cx, cy, x, y, 4, 0.1); line(c, cx, cy, x, y, 1.2, 0.9)
    c.globalAlpha = 1; c.drawImage(img, x - 9, y - 9, 18, 18)
  }, () => {
    // taut: the bow straightens as the stitch lands, then the thread lets go
    add(200, (c, k) => {
      const e = out(k), cx = qx + ((a.x + b.x) / 2 - qx) * e, cy = qy + ((a.y + b.y) / 2 - qy) * e
      line(c, cx, cy, b.x, b.y, 1.2 + 1.2 * (1 - k), 0.9 * (1 - k))
    })
    done?.()
  }, delay)
}

/** The stitch where a thread lands: a small cross sewn in, and one ring. */
function burst(p: { x: number; y: number }, tone: Tone, _n = 0, power = 1) {
  const r = 7 * power
  add(460, (c, k) => {
    const drawn = out(Math.min(1, k / 0.3)), fade = k < 0.4 ? 1 : 1 - (k - 0.4) / 0.6
    c.strokeStyle = rgba(tone, 0.95 * fade); c.lineWidth = 1.5
    c.beginPath()
    c.moveTo(p.x, p.y - r * 1.3 * drawn); c.lineTo(p.x, p.y + r * 1.3 * drawn)
    c.moveTo(p.x - r * 0.8 * drawn, p.y - r * 0.35); c.lineTo(p.x + r * 0.8 * drawn, p.y - r * 0.35)
    c.stroke()
  })
  ring(p, tone, 8 * power, 26 * power, 380)
}
function ring(p: { x: number; y: number }, tone: Tone, r0: number, r1: number, ms: number, delay = 0) {
  add(ms, (c, k) => {
    c.strokeStyle = rgba(tone, 0.7 * (1 - k)); c.lineWidth = 1.5 * (1 - k) + 0.4
    c.beginPath(); c.arc(p.x, p.y, r0 + (r1 - r0) * out(k), 0, Math.PI * 2); c.stroke()
  }, undefined, delay)
}

/** A spell's sigil, drawn as if by a quick hand, held for a breath, then let go. */
function trace(p: { x: number; y: number }, name: string, tone: Tone, size = 24, ms = 560) {
  const pts = spellPolyline(name, 8).map(([x, y]) => [p.x + x * size, p.y + y * size] as const)
  const stroke = (c: CanvasRenderingContext2D, upto: number, w: number, a: number) => {
    c.strokeStyle = rgba(tone, a); c.lineWidth = w
    c.beginPath(); c.moveTo(pts[0][0], pts[0][1])
    for (let i = 1; i <= upto; i++) c.lineTo(pts[i][0], pts[i][1])
    c.stroke()
  }
  add(ms, (c, k) => {
    const drawn = Math.min(1, k / 0.42), fade = k < 0.66 ? 1 : 1 - (k - 0.66) / 0.34
    const upto = Math.max(1, Math.round(out(drawn) * (pts.length - 1)))
    stroke(c, upto, 5, 0.14 * fade); stroke(c, upto, 1.4, 0.95 * fade)
    c.strokeStyle = rgba(tone, 0.45 * fade); c.lineWidth = 1
    c.beginPath(); c.arc(pts[0][0], pts[0][1], size * 0.1, 0, Math.PI * 2); c.stroke()
    c.beginPath(); c.arc(p.x, p.y, size * 1.2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * out(drawn)); c.stroke()
  })
}

/** The seal struck: the seven-pointed star draws in one breath, with a ray thrown from each point. */
function stamp(p: { x: number; y: number }, tone: Tone, size = 38) {
  const ang = (i: number) => -Math.PI / 2 + (Math.PI * 2 * i) / 7
  const star: Pt[] = Array.from({ length: 8 }, (_, i) => [p.x + size * Math.cos(ang((i * 3) % 7)), p.y + size * Math.sin(ang((i * 3) % 7))] as const)
  add(760, (c, k) => {
    const drawn = out(Math.min(1, k / 0.38)), fade = k < 0.55 ? 1 : 1 - (k - 0.55) / 0.45
    const total = star.length - 1, upto = drawn * total
    for (const [w, a] of [[6, 0.13], [1.6, 0.95]] as const) {
      c.strokeStyle = rgba(tone, a * fade); c.lineWidth = w
      c.beginPath(); c.moveTo(star[0][0], star[0][1])
      for (let i = 1; i <= total; i++) {
        if (i <= upto) c.lineTo(star[i][0], star[i][1])
        else { const f = upto - (i - 1); if (f > 0) c.lineTo(star[i - 1][0] + (star[i][0] - star[i - 1][0]) * f, star[i - 1][1] + (star[i][1] - star[i - 1][1]) * f); break }
      }
      c.stroke()
    }
    c.strokeStyle = rgba(tone, 0.8 * fade); c.lineWidth = 1.2
    c.beginPath(); c.arc(p.x, p.y, size * 1.12, 0, Math.PI * 2); c.stroke()
    // seven rays, thrown once the star has closed
    const ray = Math.max(0, (k - 0.3) / 0.7)
    if (ray > 0) {
      c.strokeStyle = rgba(tone, 0.8 * (1 - ray)); c.lineWidth = 1.2
      c.beginPath()
      for (let i = 0; i < 7; i++) { const a = ang(i), r0 = size * (1.25 + 0.9 * out(ray)), r1 = r0 + size * 0.45 * (1 - ray); c.moveTo(p.x + r0 * Math.cos(a), p.y + r0 * Math.sin(a)); c.lineTo(p.x + r1 * Math.cos(a), p.y + r1 * Math.sin(a)) }
      c.stroke()
    }
    const s = size * (1 + 1.6 * k)
    c.globalAlpha = 0.35 * (1 - k); c.drawImage(sprite(tone), p.x - s, p.y - s, s * 2, s * 2); c.globalAlpha = 1
  })
}

/** A thing's stitches are unpicked: cut threads lift off its hem. Used when something leaves. */
function dissolve(el: Element, tone: Tone) {
  const b = el.getBoundingClientRect()
  const n = Math.min(46, Math.round((b.width + b.height) / 22))
  for (let i = 0; i < n; i++) {
    const side = Math.random() * (b.width + b.height) * 2
    const horiz = side < b.width * 2
    const x = horiz ? b.left + (side % b.width) : (side - b.width * 2 < b.height ? b.left : b.right)
    const y = horiz ? (side < b.width ? b.top : b.bottom) : b.top + ((side - b.width * 2) % b.height)
    lint(x, y, tone, { ax: horiz ? 1 : 0, ay: horiz ? 0 : 1, vx: (Math.random() - 0.5) * 0.03, vy: -0.01 - Math.random() * 0.04, lift: 0.00008, len: 6 + Math.random() * 5, max: 420 + Math.random() * 480, drag: 0.001 })
  }
  wake()
}

/** Light gathers inward to a point: something has come into being there. */
function gather(p: { x: number; y: number }, tone: Tone) {
  add(380, (c, k) => {
    const e = out(k)
    c.strokeStyle = rgba(tone, 0.8 * (1 - k * 0.6)); c.lineWidth = 1.1
    c.beginPath()
    for (let i = 0; i < 7; i++) { const a = -Math.PI / 2 + (Math.PI * 2 * i) / 7, r0 = 44 - 34 * e, r1 = r0 + 12 * (1 - e) + 2; c.moveTo(p.x + r0 * Math.cos(a), p.y + r0 * Math.sin(a)); c.lineTo(p.x + r1 * Math.cos(a), p.y + r1 * Math.sin(a)) }
    c.stroke()
  })
  ring(p, tone, 46, 9, 360)
  ring(p, tone, 6, 24, 360, 300)
}

// ── casting ─────────────────────────────────────────────────────────────────
export interface Spell {
  /** Where it starts. Defaults to the control you last pressed. */
  from?: Target
  /** Where the result now lives. It flares when the ember lands. */
  to?: Target
  verb?: Verb
  /** A name to draw the sigil from, usually the action's own label. */
  sigil?: string
  /** Say nothing (the caller makes its own sound). */
  silent?: boolean
  then?: () => void
}

const VERB_TONE: Record<Verb, Tone> = { send: 'ember', seal: 'gilt', summon: 'bone', banish: 'ember', reveal: 'bone', refuse: 'blood', turn: 'bone' }

export function cast(s: Spell = {}) {
  const verb = s.verb ?? 'send', tone = VERB_TONE[verb]
  const fromEl = s.from === undefined ? pressed() : find(s.from)
  const a = at(s.from === undefined ? fromEl : s.from), b = at(s.to)
  const say = (v: Parameters<typeof voice>[0]) => { if (!s.silent) voice(v) }

  if (verb === 'refuse') {
    say('refuse')
    if (fromEl) { fromEl.classList.remove('refused'); void fromEl.getBoundingClientRect(); fromEl.classList.add('refused'); window.setTimeout(() => fromEl.classList.remove('refused'), 500) }
    if (a && !calm()) { for (let i = 0; i < 6; i++) lint(a.x + (Math.random() - 0.5) * 36, a.y + 6, 'blood', { vy: 0.03 + Math.random() * 0.04, lift: -0.0002 }); wake() }
    return
  }
  if (plain && !calm()) {
    // The plain look has its own way of saying it: a ticket handed over, not a sigil cast.
    dispatch(s, verb, fromEl, a, b, (t) => { if (s.to) strike(s.to, t); else if (fromEl && verb === 'turn') strike(fromEl, t) }, say)
    return
  }
  if (calm()) {
    // No theatre: the destination still answers, and the sound still tells you it happened.
    say(verb === 'seal' ? 'seal' : verb === 'send' ? 'arrive' : verb)
    if (s.to) strike(s.to, tone); else if (fromEl && verb !== 'banish') strike(fromEl, tone)
    s.then?.()
    return
  }
  const land = () => { if (b) burst(b, tone, 12); if (s.to) strike(s.to, tone); s.then?.() }

  if (verb === 'send') {
    say('cast')
    if (a && s.sigil) trace(a, s.sigil, tone)
    if (a && b) flight(a, b, tone, Math.min(620, 320 + Math.hypot(b.x - a.x, b.y - a.y) * 0.28), () => { say('arrive'); land() }, s.sigil ? 140 : 0)
    else { if (a) burst(a, tone, 10); land() }
  } else if (verb === 'seal') {
    say('seal')
    if (a) stamp(a, 'gilt')
    if (a && b) flight(a, b, 'gilt', 640, land, 260)
    else land()
  } else if (verb === 'summon') {
    say('summon')
    const p = b ?? a
    if (p) gather(p, tone)
    if (s.to) window.setTimeout(() => strike(s.to, tone), 280)
    s.then?.()
  } else if (verb === 'banish') {
    say('banish')
    if (fromEl) dissolve(fromEl, tone)
    if (a && b) flight(a, b, tone, 520, land, 80)
    else s.then?.()
  } else if (verb === 'reveal') {
    say('reveal')
    const p = a ?? b
    if (p) { ring(p, tone, 4, 30, 460); ring(p, tone, 4, 52, 620, 90) }
    s.then?.()
  } else if (verb === 'turn') {
    say('turn')
    if (a) ring(a, tone, 14, 26, 300)
    if (fromEl) strike(fromEl, tone)
    s.then?.()
  }
}

/** An ember handed from place to place, each answering in turn. Used to show how work moves. */
export function relay(stops: Target[], tone: Tone = 'ember', i = 0) {
  if (i >= stops.length - 1) return
  const a = at(stops[i]), b = at(stops[i + 1])
  if (i === 0) strike(stops[0], tone)
  const next = () => { strike(stops[i + 1], tone); voice('arrive'); relay(stops, tone, i + 1) }
  if (!a || !b || calm()) { window.setTimeout(next, 420); return }
  if (plain) { hop(a, b, next); return }
  flight(a, b, tone, 560, () => { burst(b, tone, 8, 0.7); next() }, i ? 120 : 0)
}

/** The thread goes slack: a held seal was let go too soon. */
export function unravel(from?: Target) {
  voice('unravel')
  const a = at(from ?? pressed())
  if (!a || calm()) return
  for (let i = 0; i < 7; i++) lint(a.x + (Math.random() - 0.5) * 30, a.y + (Math.random() - 0.5) * 10, 'ember', { vx: (Math.random() - 0.5) * 0.04, vy: 0.01, lift: -0.0004, max: 520, len: 7 + Math.random() * 6 })
  wake()
}

// ── kinship: what shares one thing lights together ──────────────────────────
// Anything drawn for an entity carries data-entity="errand:er_x". Rest the pointer on one and a
// dashed thread runs to every other showing of it on screen, and to the room it lives in.
const KIND_ROOM: Record<string, string> = { errand: 'errands', project: 'labors', rung: 'labors', spec: 'labors', note: 'orison', petition: 'altar', conv: 'voice', artifact: 'epiphany', plugin: 'plugins' }
export function kin(el: Element | null) {
  document.querySelectorAll('.kin').forEach((e) => e.classList.remove('kin'))
  kinArcs = []; kinAge = 0
  const id = el?.getAttribute('data-entity')
  const a = at(el)
  if (!el || !id || !a) return
  const others = [...document.querySelectorAll(`[data-entity="${id.replace(/["\\]/g, '')}"]`)].filter((o) => o !== el && !o.contains(el) && !el.contains(o)).slice(0, 6)
  const room = find('rail:' + KIND_ROOM[id.split(':')[0]])
  for (const o of room ? [...others, room] : others) {
    const b = at(o)
    if (!b || b.y < -20 || b.y > innerHeight + 20) continue
    o.classList.add('kin')
    if (!calm()) kinArcs.push({ a, b })
  }
  if (kinArcs.length) wake()
}

/** The Seal of Miracle turns one notch: something was sealed. */
export const notch = () => window.dispatchEvent(new Event('miracle:sealed'))

// ── the hub speaks: Scroll events make the room answer ──────────────────────
const ROOM: Record<string, string> = { petition: 'altar', errand: 'errands', conv: 'voice', note: 'orison', plan: 'labors', project: 'labors', ledger: 'labors', decision: 'labors', artifact: 'epiphany', plugin: 'plugins', choir: 'plugins', vigil: 'vigil' }
const NODE: Record<string, string> = { petition: 'voice', errand: 'ophanim', conv: 'voice', choir: 'choir', plugin: 'host', note: 'orison', plan: 'labors', project: 'labors', ledger: 'labors', artifact: 'epiphany' }
const heard = new Map<string, number>()
/** Called for every live Scroll event. Things other than you did make their room's emblem flare. */
export function herald(e: { type: string; actor: { kind: string }; errand?: string }) {
  const family = e.type.split('.')[0]
  const now = performance.now()
  if (now - (heard.get(family) ?? -1e9) < 1400) return
  heard.set(family, now)
  if (e.actor.kind !== 'you' && ROOM[family]) strike('rail:' + ROOM[family], 'bone')
  // On the Altar the Seal of Miracle shows who is speaking to whom.
  const node = find('node:' + NODE[family])
  if (!node) return
  if (family === 'choir' && e.errand && !calm()) {
    const a = at('node:ophanim'), b = at(node)
    if (a && b) { flight(a, b, 'ember', 520, () => strike(node, 'ember')); return }
  }
  strike(node, family === 'petition' ? 'ember' : 'bone')
}
