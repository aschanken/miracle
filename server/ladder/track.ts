// What keeps a project on track, worked out from its steps and parts. Pure: the store hands in what it has cached.
import type { LedgerLine, MineItem, Part, PlanNode, ProjectTrack } from '../../shared/types.ts'
import { addDays } from './steps.ts'
import { needsOf } from './tree.ts'

const SPENT_PART = new Set(['ordered', 'arrived', 'used'])

function isOpen(n: PlanNode): boolean {
  return n.status !== 'done'
}

/** Whether every `after` on the step and its parents is done. */
function afterClear(node: PlanNode, byId: Map<string, PlanNode>): boolean {
  const seen = new Set<string>()
  let cur: PlanNode | undefined = node
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    if (cur.guess || needsOf(cur).some((n) => byId.get(n)?.status !== 'done')) return false
    cur = cur.parent ? byId.get(cur.parent) : undefined
  }
  return true
}

/** The next step that is yours and can be done now: in plan order, or the earliest due when any has a due day. */
export function nextStep(plan: PlanNode[], leafIds: Set<string>): PlanNode | undefined {
  const byId = new Map(plan.map((n) => [n.id, n]))
  const candidates = plan.filter((n) =>
    leafIds.has(n.id) &&
    n.lane === 'you' &&
    (n.status === 'todo' || n.status === 'ready') &&
    !n.waitingOn &&
    afterClear(n, byId))
  const withDue = candidates.filter((n) => n.due)
  if (withDue.length > 0) {
    return withDue.reduce((best, n) => (n.due! < best.due! ? n : best), withDue[0])
  }
  return candidates[0]
}

export interface TrackInput {
  plan: PlanNode[]
  leafIds: Set<string>
  ledger: LedgerLine[]
  parts: Part[]
  /** newest plan file change, ms */
  planMtimeMs: number
  /** files root change, ms (0 when none) */
  filesMtimeMs: number
  fileCount: number
  /** the to-do list, when there is one */
  todo?: ProjectTrack['todo'] | null
  /** when TODO.md last changed, ms */
  todoMtimeMs?: number
  today: string
  now: number
}

export function computeTrack(input: TrackInput): ProjectTrack {
  const { plan, leafIds, today } = input
  let mine = 0
  let overdue = 0
  let waiting = 0
  let nextDue: string | undefined
  let spent = 0
  let toSpend = 0
  for (const n of plan) {
    if (typeof n.spent === 'number') spent += n.spent
    if (!isOpen(n)) continue
    if (typeof n.cost === 'number' && typeof n.spent !== 'number') toSpend += n.cost
    if (n.waitingOn) waiting++
    if (n.due && (!nextDue || n.due < nextDue)) nextDue = n.due
    if (!leafIds.has(n.id)) continue
    if (n.lane === 'you') mine++
    if (n.due && n.due < today) overdue++
  }
  for (const p of input.parts) {
    const cost = (p.price ?? 0) * p.qty
    if (SPENT_PART.has(p.status)) spent += cost
    else toSpend += cost
  }

  let lastMs = Math.max(input.planMtimeMs, input.filesMtimeMs, input.todoMtimeMs ?? 0)
  const lastLine = input.ledger[input.ledger.length - 1]
  const ledgerMs = lastLine ? Date.parse(lastLine.ts) : NaN
  if (Number.isFinite(ledgerMs) && ledgerMs > lastMs) lastMs = ledgerMs

  const next = nextStep(plan, leafIds)
  const track: ProjectTrack = {
    mine,
    overdue,
    waiting,
    spent: round2(spent),
    toSpend: round2(toSpend),
    files: input.fileCount,
    parts: input.parts.length,
  }
  if (input.todo) track.todo = input.todo
  if (next) track.next = { id: next.id, title: next.title, ...(next.due ? { due: next.due } : {}) }
  if (nextDue) track.nextDue = nextDue
  if (lastMs > 0) {
    track.lastMoved = new Date(lastMs).toISOString()
    track.quietDays = Math.max(0, Math.floor((input.now - lastMs) / 86_400_000))
  }
  return track
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

const WHY_RANK: Record<MineItem['why'], number> = { overdue: 0, due: 1, waiting: 2, next: 3 }

/** Steps in your own lane that want you now, from one project. */
export function mineFor(
  project: { id: string; name: string; plan: PlanNode[]; leafIds: Set<string>; nextId?: string },
  today: string,
): MineItem[] {
  const soon = addDays(today, 7)
  const out: MineItem[] = []
  for (const n of project.plan) {
    if (!project.leafIds.has(n.id) || n.lane !== 'you' || n.status === 'done') continue
    let why: MineItem['why'] | undefined
    if (n.due && n.due < today) why = 'overdue'
    else if (n.due && n.due <= soon) why = 'due'
    else if (n.waitingOn && n.checkBack && n.checkBack <= today) why = 'waiting'
    else if (project.nextId === n.id) why = 'next'
    if (why) out.push({ project: project.id, projectName: project.name, node: n, why })
  }
  return out
}

export function sortMine(items: MineItem[]): MineItem[] {
  const key = (m: MineItem) => (m.why === 'waiting' ? m.node.checkBack : m.node.due) ?? '9999-99-99'
  return items.sort((a, b) =>
    WHY_RANK[a.why] - WHY_RANK[b.why] ||
    key(a).localeCompare(key(b)) ||
    a.projectName.localeCompare(b.projectName) ||
    a.node.id.localeCompare(b.node.id, undefined, { numeric: true }))
}
