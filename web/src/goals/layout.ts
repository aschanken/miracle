// Where each task of a goal stands. The goal is at the top; a task stands below everything it opens, so every thread
// runs upward and the last tasks join into the goal. It is a graph, not a strict tree: one task may feed several.
//
// Pure geometry, nothing here touches the page, so it is tested alone (test/goal-layout.test.ts).
//   rows     a task's row is the longest way from it up to the goal; a row that is too wide is folded into several
//   limbs    a thread that passes a row on its way up gets a place in it, and threads to the same task share that
//            place, so they join into one limb the way branches do
//   order    within a row, by where a task's neighbours stand (fewest crossings found in a few sweeps)
//   stable   given the last picture's positions, tasks that were already there keep their order: a new task is
//            slipped in, nothing else trades places

export const GOAL = '\u0000goal'
export interface LNode { id: string; needs: string[] }
export interface LayoutOpts {
  /** a task's box */
  w: number; h: number
  /** space between boxes in a row, and between rows */
  gapX: number; gapY: number
  /** the goal's box */
  goalW: number; goalH: number
  /** the most tasks in one row before it folds */
  wrap: number
  /** room kept in a row for a limb passing through */
  limb?: number
  /** no wider than this, where the rows allow it */
  fit?: number
  /** centre x of each task in the last picture */
  prev?: Record<string, number>
}
export interface Box { x: number; y: number; w: number; h: number }
export interface Placed extends Box { id: string; row: number; col: number }
export type Pt = [number, number]
export interface Link { from: string; to: string; pts: Pt[]; d: string }
export interface Layout { nodes: Placed[]; byId: Record<string, Placed>; goal: Box; links: Link[]; width: number; height: number; rows: number; centres: Record<string, number> }

/** The needs that can be drawn: known tasks only, no task needing itself, and no loop (the edge that closes one is dropped). */
export function soundNeeds(tasks: readonly LNode[]): Map<string, string[]> {
  const ids = new Set(tasks.map((t) => t.id))
  const out = new Map<string, string[]>()
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (out.get(from) ?? []).some((n) => reaches(n, to, seen))
  }
  for (const t of tasks) out.set(t.id, [])
  for (const t of tasks) for (const n of new Set(t.needs)) {
    if (n === t.id || !ids.has(n) || reaches(n, t.id)) continue
    out.get(t.id)!.push(n)
  }
  return out
}

/** Would making `task` need `need` close a loop? */
export function wouldLoop(tasks: readonly LNode[], task: string, need: string): boolean {
  if (task === need) return true
  const needs = soundNeeds(tasks)
  const walk = (id: string, seen = new Set<string>()): boolean => id === task || (!seen.has(id) && (seen.add(id), (needs.get(id) ?? []).some((n) => walk(n, seen))))
  return walk(need)
}

interface Item { key: string; real: boolean; row: number; up: string[]; down: string[]; w: number; x: number }

export function layout(tasks: readonly LNode[], o: LayoutOpts): Layout {
  const limb = o.limb ?? 26
  const needs = soundNeeds(tasks)
  const feeds = new Map<string, string[]>(tasks.map((t) => [t.id, []]))
  for (const t of tasks) for (const n of needs.get(t.id)!) feeds.get(n)!.push(t.id)
  const first = new Map(tasks.map((t, i) => [t.id, i]))

  // rows: a task stands in the first row below everything it opens. A row that would be too wide keeps what fits
  // (tasks with something hanging on them first, so their own needs stay near) and hands the rest to the next row.
  const rank = new Map<string, number>()
  const hint = (id: string) => o.prev?.[id]
  const rowOf = new Map<string, number>()
  const wrap = Math.max(1, o.wrap)
  let row = 0
  while (rowOf.size < tasks.length) {
    row++
    const cand = tasks.filter((t) => !rowOf.has(t.id) && feeds.get(t.id)!.every((f) => (rowOf.get(f) ?? Infinity) < row)).map((t) => t.id)
    if (!cand.length) break
    const take = cand.length > wrap ? Math.ceil(cand.length / Math.ceil(cand.length / wrap)) : cand.length
    const chosen = cand.length > take ? [...cand].sort((a, b) => Number(needs.get(b)!.length > 0) - Number(needs.get(a)!.length > 0) || first.get(a)! - first.get(b)!).slice(0, take) : cand
    const key = (id: string) => { const h = hint(id); if (h !== undefined) return h; const ups = feeds.get(id)!; return ups.length ? ups.reduce((n, f) => n + rank.get(f)!, 0) / ups.length : (first.get(id)! + 0.5) / tasks.length }
    const keys = new Map(chosen.map((id) => [id, key(id)]))
    chosen.sort((a, b) => keys.get(a)! - keys.get(b)! || first.get(a)! - first.get(b)!)
    chosen.forEach((id, i) => { rowOf.set(id, row); rank.set(id, (i + 0.5) / chosen.length) })
  }
  const rows = row

  // items: tasks, and a place in each row a thread passes through (shared by threads to the same task)
  const items = new Map<string, Item>()
  const at: Item[][] = Array.from({ length: rows + 1 }, () => [])
  const put = (key: string, real: boolean, r: number): Item => { let it = items.get(key); if (!it) { it = { key, real, row: r, up: [], down: [], w: real ? o.w : limb, x: 0 }; items.set(key, it); at[r].push(it) } return it }
  const goalItem = put(GOAL, true, 0); goalItem.w = o.goalW
  for (const t of tasks) put(t.id, true, rowOf.get(t.id)!)
  const join = (lo: Item, hi: Item) => { if (!lo.up.includes(hi.key)) { lo.up.push(hi.key); hi.down.push(lo.key) } }
  const chains = new Map<string, string[]>() // edge → the places it passes, bottom to top
  const edges: [string, string][] = []
  for (const t of tasks) { const f = feeds.get(t.id)!; for (const to of f.length ? f : [GOAL]) edges.push([t.id, to]) }
  for (const [from, to] of edges) {
    const r0 = rowOf.get(from)!, r1 = to === GOAL ? 0 : rowOf.get(to)!
    const chain: string[] = []
    let below = items.get(from)!
    for (let r = r0 - 1; r > r1; r--) { const mid = put(`${to}\u0001${r}`, false, r); join(below, mid); chain.push(mid.key); below = mid }
    join(below, items.get(to)!)
    chains.set(from + '\u0002' + to, chain)
  }

  // order within rows
  const pos = new Map<string, number>()
  const index = () => at.forEach((list) => list.forEach((it, i) => pos.set(it.key, i)))
  const mean = (keys: string[]) => keys.reduce((n, k) => n + pos.get(k)!, 0) / keys.length
  if (o.prev) {
    // tasks that were there keep their order; what is new takes the place its neighbours point at
    const key = new Map<string, number>()
    for (const it of items.values()) if (it.real && it.key !== GOAL && hint(it.key) !== undefined) key.set(it.key, hint(it.key)!)
    key.set(GOAL, o.prev[GOAL] ?? 0)
    const fill = (it: Item, by: string[]) => { if (key.has(it.key)) return; const known = by.filter((k) => key.has(k)); if (known.length) key.set(it.key, known.reduce((n, k) => n + key.get(k)!, 0) / known.length) }
    for (let pass = 0; pass < 3; pass++) {
      for (let r = 1; r <= rows; r++) for (const it of at[r]) fill(it, it.up)
      for (let r = rows; r >= 1; r--) for (const it of at[r]) fill(it, it.down)
    }
    for (let r = 1; r <= rows; r++) at[r].sort((a, b) => (key.get(a.key) ?? 0) - (key.get(b.key) ?? 0) || (first.get(a.key) ?? 1e9) - (first.get(b.key) ?? 1e9) || (a.key < b.key ? -1 : 1))
    index()
  } else {
    for (let r = 1; r <= rows; r++) at[r].sort((a, b) => (rank.get(a.key) ?? 0.5) - (rank.get(b.key) ?? 0.5) || (first.get(a.key) ?? 1e9) - (first.get(b.key) ?? 1e9))
    index()
    const crossings = () => {
      let n = 0
      for (let r = 1; r <= rows; r++) {
        const es: [number, number][] = []
        for (const it of at[r]) for (const u of it.up) es.push([pos.get(it.key)!, pos.get(u)!])
        for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) if ((es[i][0] - es[j][0]) * (es[i][1] - es[j][1]) < 0) n++
      }
      return n
    }
    const snapshot = () => at.map((l) => l.slice())
    let best = snapshot(), least = crossings()
    for (let sweep = 0; sweep < 8 && least > 0; sweep++) {
      const down = sweep % 2 === 0
      for (let i = 1; i <= rows; i++) {
        const r = down ? i : rows + 1 - i, list = at[r]
        const k = new Map(list.map((it) => { const by = down ? it.up : it.down; return [it.key, by.length ? mean(by) * (at[down ? r - 1 : Math.min(rows, r + 1)].length > 1 ? 1 : 1) : -1] }))
        // an item with nothing on that side stays where it is
        const scaled = new Map(list.map((it, idx) => { const v = k.get(it.key)!; const span = at[down ? r - 1 : Math.min(rows, r + 1)].length || 1; return [it.key, v < 0 ? (idx + 0.5) / list.length : (v + 0.5) / span] }))
        list.sort((a, b) => scaled.get(a.key)! - scaled.get(b.key)! || pos.get(a.key)! - pos.get(b.key)!)
        list.forEach((it, idx) => pos.set(it.key, idx))
      }
      const c = crossings()
      if (c < least) { least = c; best = snapshot() }
    }
    best.forEach((l, r) => { at[r] = l })
    index()
  }

  // a limb stands in the middle of the tasks that join it, never off to one side of them
  for (let r = 1; r <= rows; r++) for (const lim of at[r].filter((it) => !it.real)) {
    const list = at[r].filter((it) => it !== lim)
    const sibs = list.filter((it) => it.up.length === 1 && it.up[0] === lim.up[0]).map((it) => list.indexOf(it))
    if (!sibs.length) continue
    list.splice(sibs[Math.floor(sibs.length / 2)] + (sibs.length % 2 ? (sibs.length === 1 ? 1 : 0) : 0), 0, lim)
    at[r] = list
  }
  index()

  // across: start packed and centred, then let each row lean toward its neighbours without trading places
  const sep = (a: Item, b: Item) => (a.w + b.w) / 2 + (a.real && b.real ? o.gapX : Math.min(o.gapX, 14))
  for (const list of at) { let x = 0; list.forEach((it, i) => { if (i) x += sep(list[i - 1], it); it.x = x }); const mid = x / 2; for (const it of list) it.x -= mid }
  // each item as near to where it wants to be as its neighbours in the row allow: where wishes cross, the items
  // that collide are moved together to the middle of what they wanted (so a row never spreads wider than it must)
  const settle = (list: Item[], want: number[]) => {
    const off: number[] = [0]
    for (let i = 1; i < list.length; i++) off[i] = off[i - 1] + sep(list[i - 1], list[i])
    const blocks: { sum: number; n: number }[] = []
    list.forEach((_it, i) => {
      blocks.push({ sum: want[i] - off[i], n: 1 })
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) { const b = blocks.pop()!; blocks[blocks.length - 1].sum += b.sum; blocks[blocks.length - 1].n += b.n }
    })
    let i = 0
    for (const b of blocks) for (let k = 0; k < b.n; k++, i++) list[i].x = b.sum / b.n + off[i]
  }
  const xOf = (k: string) => items.get(k)!.x
  for (let pass = 0; pass < 10; pass++) {
    const down = pass % 2 === 1 // the last word goes downward: a row settles under what it opens
    for (let i = 0; i <= rows; i++) {
      const r = down ? i : rows - i, list = at[r]
      if (r === 0) { const kids = goalItem.down; if (kids.length && !down) goalItem.x = kids.reduce((n, k) => n + xOf(k), 0) / kids.length; continue }
      settle(list, list.map((it) => { const by = down ? it.up : it.down; return by.length ? (by.reduce((n, k) => n + xOf(k), 0) / by.length + (down ? 0 : it.x)) / (down ? 1 : 2) : it.x }))
    }
  }
  // a limb runs straight where it can
  for (let r = 1; r <= rows; r++) settle(at[r], at[r].map((it) => (!it.real && it.up.length === 1 ? xOf(it.up[0]) : it.x)))

  // a narrow place (a phone): pull everything toward the middle until it is no wider than asked, rows staying in order
  if (o.fit) {
    let l = Infinity, r = -Infinity
    for (const it of items.values()) { l = Math.min(l, it.x - it.w / 2); r = Math.max(r, it.x + it.w / 2) }
    if (r - l > o.fit && r - l > o.w) {
      const mid = (l + r) / 2, by = Math.max(0, o.fit - o.w) / (r - l - o.w)
      goalItem.x = mid + (goalItem.x - mid) * by
      for (let row = 1; row <= rows; row++) settle(at[row], at[row].map((it) => mid + (it.x - mid) * by))
    }
  }

  let left = Infinity, right = -Infinity
  for (const it of items.values()) { left = Math.min(left, it.x - it.w / 2); right = Math.max(right, it.x + it.w / 2) }
  if (!Number.isFinite(left)) { left = -o.goalW / 2; right = o.goalW / 2 }
  const yOf = (r: number) => (r === 0 ? 0 : o.goalH + o.gapY + (r - 1) * (o.h + o.gapY))
  const round = (n: number) => Math.round(n * 10) / 10
  const goal: Box = { x: round(goalItem.x - o.goalW / 2 - left), y: 0, w: o.goalW, h: o.goalH }
  const nodes: Placed[] = []
  const byId: Record<string, Placed> = {}
  const centres: Record<string, number> = {}
  for (let r = 1; r <= rows; r++) at[r].forEach((it, col) => {
    if (!it.real) return
    const n: Placed = { id: it.key, row: r, col, x: round(it.x - o.w / 2 - left), y: yOf(r), w: o.w, h: o.h }
    nodes.push(n); byId[n.id] = n; centres[n.id] = round(it.x - left)
  })
  nodes.sort((a, b) => first.get(a.id)! - first.get(b.id)!)
  centres[GOAL] = round(goalItem.x - left)

  // threads: they leave a task's top and arrive at a bottom, spread so they do not pile onto one point
  const cx = (k: string) => items.get(k)!.x - left
  const span = (w: number, n: number, i: number) => (n <= 1 ? 0 : (Math.min(w * 0.56, (n - 1) * 22) * (i / (n - 1) - 0.5)))
  const outs = new Map<string, string[]>(), ins = new Map<string, string[]>()
  for (const [from, to] of edges) {
    const chain = chains.get(from + '\u0002' + to)!
    ;(outs.get(from) ?? outs.set(from, []).get(from)!).push(from + '\u0002' + to)
    // threads that arrive by the same limb arrive at the same point
    const via = chain.length ? chain[chain.length - 1] : from
    const list = ins.get(to) ?? ins.set(to, []).get(to)!
    if (!list.includes(via)) list.push(via)
  }
  const firstStop = (e: string) => { const [f, t] = e.split('\u0002'); const c = chains.get(e)!; return cx(c.length ? c[0] : t) - cx(f) }
  for (const list of outs.values()) list.sort((a, b) => firstStop(a) - firstStop(b))
  for (const list of ins.values()) list.sort((a, b) => cx(a) - cx(b))
  const links: Link[] = []
  for (const [from, to] of edges) {
    const e = from + '\u0002' + to, chain = chains.get(e)!
    const a = byId[from], out = outs.get(from)!, via = chain.length ? chain[chain.length - 1] : from, inn = ins.get(to)!
    const tw = to === GOAL ? o.goalW : o.w, tb = to === GOAL ? goal : byId[to]
    const start: Pt = [round(a.x + a.w / 2 + span(a.w, out.length, out.indexOf(e))), a.y]
    const end: Pt = [round(tb.x + tw / 2 + span(tw, inn.length, inn.indexOf(via))), tb.y + tb.h]
    const pts: Pt[] = [start]
    for (const k of chain) { const it = items.get(k)!; const y = yOf(it.row); pts.push([round(it.x - left), y + o.h], [round(it.x - left), y]) }
    pts.push(end)
    let d = `M${pts[0][0]},${pts[0][1]}`
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
      if (x0 === x1) d += `L${x1},${y1}`
      else { const k = (y0 - y1) * 0.5; d += `C${x0},${round(y0 - k)} ${x1},${round(y1 + k)} ${x1},${y1}` }
    }
    links.push({ from, to, pts, d })
  }
  return { nodes, byId, goal, links, width: round(right - left), height: yOf(rows) + (rows ? o.h : o.goalH), rows, centres }
}

/** Everything a task hangs on (below it, however far) and everything it opens (above it, up to the goal). */
export function reach(tasks: readonly LNode[], id: string): { below: Set<string>; above: Set<string> } {
  const needs = soundNeeds(tasks)
  const feeds = new Map<string, string[]>(tasks.map((t) => [t.id, []]))
  for (const t of tasks) for (const n of needs.get(t.id)!) feeds.get(n)!.push(t.id)
  const walk = (from: string, by: Map<string, string[]>) => { const out = new Set<string>(); const go = (k: string) => { for (const n of by.get(k) ?? []) if (!out.has(n)) { out.add(n); go(n) } }; go(from); return out }
  return { below: walk(id, needs), above: walk(id, feeds) }
}
