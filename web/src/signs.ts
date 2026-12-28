// Signs: a spell you cast by tracing it. Hold D and draw one of these figures anywhere on the page, let go,
// and it is done. This file is the grammar and the reader; signing.tsx is the hand, the trail and the page of
// signs shown while you draw. Pure geometry: nothing here touches the page, so it can be tested alone.
//
// The reader is a small template matcher. A stroke is resampled to a fixed number of points, centred, and
// scaled to a unit box (keeping its proportions, so a line stays a line); it is then laid over every sign
// and the mean distance between matching points decides. Direction matters where two signs are one stroke
// drawn opposite ways (up is the Labors, down unrolls the Scroll), and is forgiven everywhere else.

export type Pt = readonly [number, number]
export interface Sign {
  id: string
  /** what it is called in Miracle's own speech, and plainly */
  name: string; plain: string
  /** where it takes you, or what it does */
  to?: string; act?: 'scroll' | 'invoke'
  /** the rail emblem that answers when it is cast */
  rail?: string
  /** the figure, in a unit box with y downward, drawn from its first point */
  pts: Pt[]
  /** a ring: it may be begun anywhere on its round */
  closed?: boolean
  /** drawn the other way it would be a different sign */
  oneWay?: boolean
  /** how to draw it, in a few words */
  how: string
}

const TAU = Math.PI * 2
const curve = (n: number, f: (t: number) => Pt): Pt[] => Array.from({ length: n + 1 }, (_, i) => f(i / n))

export const SIGNS: Sign[] = [
  { id: 'altar', name: 'Altar', plain: 'Home', to: '/altar', rail: 'altar', how: 'a peak: up, then down', pts: [[0, 1], [0.5, 0], [1, 1]] },
  { id: 'voice', name: 'Voice', plain: 'Chat', to: '/voice', rail: 'voice', how: 'a wave', pts: curve(24, (t) => [t, 0.5 - 0.32 * Math.sin(t * TAU)]) },
  { id: 'orison', name: 'Orison', plain: 'Notes', to: '/orison', rail: 'orison', how: 'a ring, like a knot on the rope', closed: true, pts: curve(32, (t) => [0.5 + 0.5 * Math.sin(t * TAU), 0.5 - 0.5 * Math.cos(t * TAU)]) },
  { id: 'ladder', name: 'Labors', plain: 'Projects', to: '/labors', rail: 'labors', how: 'one stroke upward', oneWay: true, pts: [[0.5, 1], [0.5, 0]] },
  { id: 'errands', name: 'Errands', plain: 'Tasks', to: '/errands', rail: 'errands', how: 'a zed: across, back down, across', pts: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  { id: 'library', name: 'Scriptorium', plain: 'Library', to: '/library', rail: 'library', how: 'a vee, like an open book', pts: [[0, 0], [0.5, 1], [1, 0]] },
  { id: 'epiphany', name: 'Epiphany', plain: 'Artifacts', to: '/epiphany', rail: 'epiphany', how: 'a bolt of lightning', pts: [[0.72, 0], [0.18, 0.56], [0.82, 0.44], [0.28, 1]] },
  { id: 'plugins', name: 'Host', plain: 'Plugins', to: '/plugins', rail: 'plugins', how: 'a corner: down, then across', pts: [[0, 0], [0, 1], [1, 1]] },
  { id: 'vigil', name: 'Vigil', plain: 'Background work', to: '/vigil', rail: 'vigil', how: 'a crescent moon', pts: curve(24, (t) => { const a = (-55 - t * 250) * (Math.PI / 180); return [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)] }) },
  { id: 'scroll', name: 'Scroll', plain: 'Activity', act: 'scroll', how: 'one stroke downward, to unroll it', oneWay: true, pts: [[0.5, 0], [0.5, 1]] },
  { id: 'invoke', name: 'Invocation', plain: 'Command bar', act: 'invoke', how: 'one stroke across', pts: [[0, 0.5], [1, 0.5]] },
]

const N = 40
function length(p: readonly Pt[]) { let l = 0; for (let i = 1; i < p.length; i++) l += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return l }
/** How far the hand has travelled. */
export const travelled = length

function resample(p: readonly Pt[], n = N): Pt[] {
  const step = length(p) / (n - 1)
  if (!(step > 0)) return Array.from({ length: n }, () => p[0] ?? ([0, 0] as const))
  const out: Pt[] = [p[0]]
  let acc = 0, prev = p[0]
  for (let i = 1; i < p.length; i++) {
    let cur = p[i], d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
    while (acc + d >= step && out.length < n) {
      const t = (step - acc) / d
      const q: Pt = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]
      out.push(q); prev = q; d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]); acc = 0
    }
    acc += d; prev = cur
  }
  while (out.length < n) out.push(p[p.length - 1])
  return out
}
function normal(p: readonly Pt[]): Pt[] {
  let cx = 0, cy = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const [x, y] of p) { cx += x; cy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  cx /= p.length; cy /= p.length
  const s = Math.max(x1 - x0, y1 - y0) || 1
  return p.map(([x, y]) => [(x - cx) / s, (y - cy) / s] as const)
}
const shape = (p: readonly Pt[]) => normal(resample(p))

// Every way each sign may be drawn: backwards where that is allowed, and from any point of a ring.
let book: { sign: Sign; pts: Pt[] }[] | null = null
function templates() {
  if (book) return book
  book = []
  for (const sign of SIGNS) {
    const ways: Pt[][] = [sign.pts]
    if (sign.closed) { const ring = sign.pts.slice(0, -1); for (let k = 1; k < 8; k++) { const at = Math.round((ring.length * k) / 8); const turned = [...ring.slice(at), ...ring.slice(0, at)]; ways.push([...turned, turned[0]]) } }
    if (!sign.oneWay) for (const w of [...ways]) ways.push([...w].reverse())
    for (const w of ways) book.push({ sign, pts: shape(w) })
  }
  return book
}

const TILTS = [-0.3, -0.15, 0, 0.15, 0.3].map((a) => [Math.cos(a), Math.sin(a)] as const)
function distance(a: readonly Pt[], b: readonly Pt[]) {
  let best = Infinity
  for (const [c, s] of TILTS) {
    let d = 0
    for (let i = 0; i < a.length; i++) { const x = a[i][0] * c - a[i][1] * s, y = a[i][0] * s + a[i][1] * c; d += Math.hypot(x - b[i][0], y - b[i][1]) }
    if (d < best) best = d
  }
  return best / a.length
}

export interface Reading { sign: Sign; /** 0 to 1: how sure */ score: number; /** true when it is sure enough to cast */ sure: boolean }
/** Read a stroke (in any units, y downward). Null when there is not enough of it to read. */
export function read(stroke: readonly Pt[]): Reading | null {
  if (stroke.length < 4 || length(stroke) < 24) return null
  const s = shape(stroke)
  let best: Sign | null = null, d1 = Infinity, d2 = Infinity
  for (const t of templates()) {
    const d = distance(s, t.pts)
    if (d < d1) { if (best && best !== t.sign) d2 = d1; d1 = d; best = t.sign } else if (d < d2 && t.sign !== best) d2 = d
  }
  if (!best) return null
  const score = Math.max(0, Math.min(1, 1 - d1 / 0.3))
  return { sign: best, score, sure: d1 < 0.155 && d2 - d1 > 0.02 }
}
