// A sigil for every spell. The name of an action is reduced to its bones (no repeats, few vowels)
// and its letters are walked around a three-ringed wheel, the way a chaos magician traces a word
// across a rose. Same name, same sigil, always: recurring spells become recognisable by shape.
// Pure geometry, no React: the Aether draws these on canvas, sigils.tsx draws them as SVG.

export type Pt = readonly [number, number]
const TAU = Math.PI * 2
const RINGS = [1, 0.5, 0.78]

const cache = new Map<string, Pt[]>()
/** Points of the sigil's thread, in a unit circle (x right, y down). */
export function spellPoints(name: string): Pt[] {
  const key = name.toLowerCase().replace(/[^a-z]/g, '')
  let pts = cache.get(key)
  if (pts) return pts
  // Every letter once, in order. Short names borrow from "miracle" so no sigil is a bare stroke.
  const letters = [...new Set(key + (new Set(key).size < 5 ? 'miracle' : ''))].slice(0, 9)
  let raw = letters.map((ch) => {
    const i = ch.charCodeAt(0) - 97
    const r = RINGS[(i * 5) % 3]
    const a = -Math.PI / 2 + (TAU * ((i * 7) % 26)) / 26 // ×7 scatters neighbours across the wheel
    return [r * Math.cos(a), r * Math.sin(a)] as const
  })
  // Two letters landing close together would make a dead stroke: drop the later one.
  raw = raw.filter(([x, y], i) => i === 0 || raw.slice(0, i).every(([px, py]) => Math.hypot(x - px, y - py) > 0.3))
  // Centre the figure and let it fill the wheel.
  const cx = raw.reduce((n, p) => n + p[0], 0) / raw.length, cy = raw.reduce((n, p) => n + p[1], 0) / raw.length
  const reach = Math.max(...raw.map(([x, y]) => Math.hypot(x - cx, y - cy))) || 1
  pts = raw.map(([x, y]) => [((x - cx) / reach) * 0.94, ((y - cy) / reach) * 0.94] as const)
  cache.set(key, pts)
  return pts
}

/** The thread as SVG path data: straight strokes and bowed ones alternate, so it reads as drawn by hand. */
export function spellPath(name: string, scale = 1): string {
  const p = spellPoints(name).map(([x, y]) => [x * scale, y * scale] as const)
  let d = `M${p[0][0].toFixed(2)},${p[0][1].toFixed(2)}`
  for (let i = 1; i < p.length; i++) {
    const [x, y] = p[i], [px, py] = p[i - 1]
    if (i % 2) d += `L${x.toFixed(2)},${y.toFixed(2)}`
    else {
      const mx = (x + px) / 2, my = (y + py) / 2
      d += `Q${(mx - (y - py) * 0.28).toFixed(2)},${(my + (x - px) * 0.28).toFixed(2)} ${x.toFixed(2)},${y.toFixed(2)}`
    }
  }
  return d
}

/** Where the thread begins (a ring) and ends (a bar across the last stroke). */
export function spellEnds(name: string, scale = 1) {
  const p = spellPoints(name)
  const [ax, ay] = p[0], [bx, by] = p[p.length - 1], [cx, cy] = p[p.length - 2]
  const len = Math.hypot(bx - cx, by - cy) || 1
  const nx = (-(by - cy) / len) * 0.14, ny = ((bx - cx) / len) * 0.14
  return {
    start: [ax * scale, ay * scale] as const,
    bar: [[(bx + nx) * scale, (by + ny) * scale], [(bx - nx) * scale, (by - ny) * scale]] as const,
  }
}

/** The same thread as a dense polyline, for drawing a part of it on canvas. */
export function spellPolyline(name: string, steps = 10): Pt[] {
  const p = spellPoints(name)
  const out: Pt[] = [p[0]]
  for (let i = 1; i < p.length; i++) {
    const [x, y] = p[i], [px, py] = p[i - 1]
    const bow = i % 2 ? 0 : 0.28
    const qx = (x + px) / 2 - (y - py) * bow, qy = (y + py) / 2 + (x - px) * bow
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t
      out.push([u * u * px + 2 * u * t * qx + t * t * x, u * u * py + 2 * u * t * qy + t * t * y])
    }
  }
  return out
}
