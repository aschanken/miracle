// The signs traced with the hand must be told apart reliably: each one drawn imperfectly, at any size,
// a little tilted, a little squashed and with a shaking hand, is still read as itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { SIGNS, read, type Pt } from '../web/src/signs.ts'

// A small seeded generator, so a failure can be repeated.
let seed = 20261216
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
const between = (a: number, b: number) => a + (b - a) * rnd()

function hand(pts: readonly Pt[], o: { closed?: boolean; oneWay?: boolean }): Pt[] {
  let p = pts.map(([x, y]) => [x, y] as [number, number])
  if (o.closed) { const ring = p.slice(0, -1), at = Math.floor(rnd() * ring.length); p = [...ring.slice(at), ...ring.slice(0, at)]; p.push([...p[0]] as [number, number]) }
  if (!o.oneWay && rnd() < 0.5) p.reverse()
  // drawn as many small movements
  const dense: [number, number][] = []
  for (let i = 1; i < p.length; i++) { const steps = 4 + Math.floor(rnd() * 5); for (let s = i === 1 ? 0 : 1; s <= steps; s++) dense.push([p[i - 1][0] + (p[i][0] - p[i - 1][0]) * (s / steps), p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (s / steps)]) }
  const size = between(70, 420), squashX = between(0.8, 1.2), squashY = between(0.8, 1.2), tilt = between(-0.2, 0.2), shake = size * 0.022
  const c = Math.cos(tilt), s = Math.sin(tilt), ox = between(0, 900), oy = between(0, 600)
  // corners drawn by hand are rounded a little: smooth before shaking
  const smooth = dense.map((q, i) => { const a = dense[Math.max(0, i - 1)], b = dense[Math.min(dense.length - 1, i + 1)]; return [(a[0] + q[0] * 2 + b[0]) / 4, (a[1] + q[1] * 2 + b[1]) / 4] as [number, number] })
  return smooth.map(([x, y]) => { const X = (x - 0.5) * size * squashX, Y = (y - 0.5) * size * squashY; return [ox + X * c - Y * s + between(-shake, shake), oy + X * s + Y * c + between(-shake, shake)] as const })
}

test('every sign drawn by an unsteady hand is read as itself', () => {
  const rounds = 250
  for (const sign of SIGNS) {
    let right = 0, wrongSure = 0
    const taken = new Map<string, number>()
    for (let i = 0; i < rounds; i++) {
      const r = read(hand(sign.pts, sign))
      if (r?.sign.id === sign.id && r.sure) right++
      else if (r?.sure) { wrongSure++; taken.set(r.sign.id, (taken.get(r.sign.id) ?? 0) + 1) }
    }
    assert.ok(right / rounds >= 0.9, `${sign.id} was read ${right} times of ${rounds}; mistaken for ${JSON.stringify([...taken])}`)
    assert.ok(wrongSure / rounds <= 0.02, `${sign.id} was confidently misread ${wrongSure} times: ${JSON.stringify([...taken])}`)
  }
})

test('a scribble, a dot and a short twitch cast nothing', () => {
  assert.equal(read([[10, 10], [11, 10], [12, 11], [11, 11]]), null)
  let sure = 0
  for (let i = 0; i < 200; i++) {
    const scribble: Pt[] = Array.from({ length: 30 }, () => [between(0, 300), between(0, 300)] as const)
    if (read(scribble)?.sure) sure++
  }
  assert.ok(sure <= 6, `${sure} of 200 scribbles were read as signs`)
})

test('up is the Ladder and down unrolls the Scroll', () => {
  assert.equal(read([[100, 300], [101, 220], [99, 140], [100, 60]])?.sign.id, 'ladder')
  assert.equal(read([[100, 60], [101, 140], [99, 220], [100, 300]])?.sign.id, 'scroll')
  assert.equal(read([[60, 100], [140, 101], [220, 99], [300, 100]])?.sign.id, 'invoke')
})
