// The shape of a plan, worked out once: flights (the top-level parts), the rungs in each,
// and what every rung is waiting for. The Ladder room draws from this and nothing else.
import type { PlanNode, Spec } from './api'

/** What a rung shows at its joint. `chained` is a rung that waits behind another. */
export type Mark = 'done' | 'review' | 'blocked' | 'working' | 'ready' | 'chained' | 'todo'
export interface Row {
  n: PlanNode; depth: number; leaf: boolean; mark: Mark; flight: string
  /** the unfinished rung this one waits behind */
  chain?: string
  /** how far up the whole ladder, 0 at the foot and 1 at the summit */
  at: number
}
export interface Flight { n: PlanNode; rows: Row[]; leaves: Row[]; done: number; mark: Mark }
export interface Model {
  flights: Flight[]; rows: Map<string, Row>; leaves: Row[]; done: number
  /** the first rung an agent could start right now */
  next?: Row
  /** rungs that are waiting on you: blocked, ready for your seal, or yours to do */
  yours: Row[]
  musts: { total: number; verified: number }
}

const byId = (a: PlanNode, b: PlanNode) => a.id.localeCompare(b.id, undefined, { numeric: true })
const RANK: Mark[] = ['blocked', 'review', 'working', 'ready', 'chained', 'todo', 'done']

export function build(plan: PlanNode[], specs: Spec[]): Model {
  const kids = new Map<string, PlanNode[]>()
  const known = new Set(plan.map((n) => n.id))
  for (const n of plan) { const k = n.parent && known.has(n.parent) ? n.parent : ''; if (!kids.has(k)) kids.set(k, []); kids.get(k)!.push(n) }
  for (const v of kids.values()) v.sort(byId)
  const status = new Map(plan.map((n) => [n.id, n.status]))
  const rows = new Map<string, Row>()
  const leaves: Row[] = []
  const flights: Flight[] = []
  for (const top of kids.get('') ?? []) {
    const f: Flight = { n: top, rows: [], leaves: [], done: 0, mark: 'todo' }
    const add = (n: PlanNode, depth: number) => {
      const leaf = !kids.has(n.id)
      const chain = n.after && status.has(n.after) && status.get(n.after) !== 'done' ? n.after : undefined
      const mark: Mark = n.status === 'review_ready' ? 'review' : n.status === 'done' || n.status === 'blocked' || n.status === 'working' ? n.status : chain ? 'chained' : n.status === 'ready' ? 'ready' : 'todo'
      const row: Row = { n, depth, leaf, mark, flight: top.id, chain, at: 0 }
      rows.set(n.id, row); f.rows.push(row)
      if (leaf) { f.leaves.push(row); leaves.push(row) } else for (const c of kids.get(n.id)!) add(c, depth + 1)
    }
    // A part with nothing under it is its own single rung.
    if (kids.has(top.id)) for (const c of kids.get(top.id)!) add(c, 1); else add(top, 0)
    f.done = f.leaves.filter((r) => r.mark === 'done').length
    f.mark = f.done === f.leaves.length ? 'done' : RANK.find((m) => f.leaves.some((r) => r.mark === m)) ?? 'todo'
    flights.push(f)
  }
  leaves.forEach((r, i) => { r.at = leaves.length > 1 ? i / (leaves.length - 1) : 1 })
  for (const f of flights) for (const r of f.rows) if (!r.leaf) r.at = f.leaves[0]?.at ?? 0
  const all = specs.flatMap((s) => s.musts)
  return {
    flights, rows, leaves, done: leaves.filter((r) => r.mark === 'done').length,
    next: leaves.find((r) => r.mark === 'ready' && r.n.lane !== 'you' && !r.n.errand),
    yours: leaves.filter((r) => r.mark === 'blocked' || r.mark === 'review' || (r.n.lane === 'you' && r.mark !== 'done')),
    musts: { total: all.length, verified: all.filter((m) => m.verified).length },
  }
}

/** Plain words for a mark, for labels and tooltips. */
export const MARK: Record<Mark, string> = { done: 'sealed', review: 'awaits your seal', blocked: 'blocked on you', working: 'an agent is on it', ready: 'ready to send', chained: 'waits behind another', todo: 'not ready yet' }

/** A stand-in ladder for a project whose plan has not been read yet: only the counts are known. */
export function sketch(stats: { leaves: number; done: number; working: number; blocked: number; review: number }): Mark[] {
  const rest = Math.max(0, stats.leaves - stats.done - stats.working - stats.blocked - stats.review)
  return [...Array(stats.done).fill('done'), ...Array(stats.review).fill('review'), ...Array(stats.working).fill('working'), ...Array(stats.blocked).fill('blocked'), ...Array(rest).fill('todo')]
}

/** The brief an errand is sent with, written from the rung's own contract. */
export function briefFor(n: PlanNode): string {
  return `# ${n.title}\n\n**Outcome:** ${n.outcome}\n\n${n.done_when ? `**Done when:** \`${n.done_when}\`\n\n` : ''}${n.specs.length ? `**Delivers:** ${n.specs.join(', ')}\n\n` : ''}${n.lane === 'research' ? 'This is research: report what you found and recommend; change no code.\n\n' : ''}Context: \`.project/plan/${n.id}.md\`, \`.project/BRIEF.md\`.\n\n${n.body}`.trim()
}

/** D Dorian, five notes and the octave: the bell rises as you climb. */
const SCALE = [146.8, 174.6, 196, 220, 261.6, 293.7]
export const pitch = (at: number) => SCALE[Math.max(0, Math.min(5, Math.floor(at * 6)))]
