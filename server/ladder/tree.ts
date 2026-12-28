import type { NodeStatus, PlanNode, Project, Spec, SpecMust } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { isMergedNode, type AnyPlanNode, type MergedPlanNode } from './files.ts'

export interface RawSpec {
  id: string
  title: string
  musts: { id: string; text: string }[]
  body: string
}

export interface ResolvedPlan {
  plan: PlanNode[]
  ready: PlanNode[]
  merged: MergedPlanNode[]
  stats: Project['stats']
  leafIds: Set<string>
}

const DIGITS_RE = /^\d+$/

/** Natural dot-separated ordering: 1, 1.1, 1.2, 1.10, 2, auth. */
export function compareNodeIds(a: string, b: string): number {
  const pa = a.split('.')
  const pb = b.split('.')
  const len = Math.min(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const sa = pa[i]
    const sb = pb[i]
    if (sa === sb) continue
    if (DIGITS_RE.test(sa) && DIGITS_RE.test(sb)) {
      const diff = Number(sa) - Number(sb)
      if (diff !== 0) return diff
    }
    return sa.localeCompare(sb)
  }
  return pa.length - pb.length
}

/** Everything that must be done before this node: its `needs`, `after` included. */
export const needsOf = (n: Pick<PlanNode, 'after' | 'needs'>): string[] => n.needs ?? (n.after ? [n.after] : [])

/**
 * Derive parent statuses recursively from children, compute leaf `ready` status,
 * and aggregate leaf-only stats. Merged nodes are excluded from the active plan,
 * ready list, parent roll-up, and leaf counts, and returned separately in `merged`.
 */
export function resolvePlan(allNodes: AnyPlanNode[]): ResolvedPlan {
  const rawNodes: PlanNode[] = []
  const merged: MergedPlanNode[] = []
  for (const node of allNodes) {
    if (isMergedNode(node)) merged.push(node)
    else rawNodes.push(node)
  }
  merged.sort((a, b) => compareNodeIds(a.id, b.id))

  const byId = new Map<string, PlanNode>()
  const childrenOf = new Map<string, PlanNode[]>()

  for (const node of rawNodes) {
    byId.set(node.id, node)
    if (node.parent) {
      let list = childrenOf.get(node.parent)
      if (!list) {
        list = []
        childrenOf.set(node.parent, list)
      }
      list.push(node)
    }
  }

  const leafIds = new Set<string>()
  for (const node of rawNodes) {
    if (!childrenOf.has(node.id)) leafIds.add(node.id)
  }

  // Pass 1: compute statuses ignoring `ready` (parent roll-up depends only on done/blocked/working/review_ready).
  const rolled = new Map<string, NodeStatus>()
  const visiting = new Set<string>()

  function computeBaseStatus(id: string): NodeStatus {
    const cached = rolled.get(id)
    if (cached) return cached
    const node = byId.get(id)
    if (!node) return 'todo'
    const kids = childrenOf.get(id)
    if (!kids || kids.length === 0) {
      const s: NodeStatus = node.status === 'ready' ? 'todo' : node.status
      rolled.set(id, s)
      return s
    }
    if (visiting.has(id)) return node.status
    visiting.add(id)
    const kidStatuses = kids.map((k) => computeBaseStatus(k.id))
    visiting.delete(id)

    let derived: NodeStatus
    if (kidStatuses.every((s) => s === 'done')) {
      derived = 'done'
    } else if (kidStatuses.some((s) => s === 'blocked')) {
      derived = 'blocked'
    } else if (kidStatuses.some((s) => s === 'working' || s === 'review_ready')) {
      derived = 'working'
    } else {
      derived = 'todo'
    }
    rolled.set(id, derived)
    return derived
  }

  for (const node of rawNodes) computeBaseStatus(node.id)

  // Pass 2: derive leaf `ready` status and collect stats.
  const stats: Project['stats'] = { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 }
  const plan: PlanNode[] = []
  const ready: PlanNode[] = []

  const sortedRaw = [...rawNodes].sort((a, b) => compareNodeIds(a.id, b.id))

  for (const node of sortedRaw) {
    const isLeaf = leafIds.has(node.id)
    let status = rolled.get(node.id) ?? node.status

    if (isLeaf) {
      if (node.status === 'todo' || node.status === 'ready') {
        const afterClear = !node.guess && needsOf(node).every((n) => rolled.get(n) === 'done')
        // A step waiting on someone else is not ready, whoever's lane it is in.
        status = node.lane === 'agent' && afterClear && !node.waitingOn ? 'ready' : 'todo'
      }
      stats.leaves++
      if (status === 'done') stats.done++
      else if (status === 'working') stats.working++
      else if (status === 'blocked') stats.blocked++
      else if (status === 'review_ready') stats.review++
    }

    const resolvedNode: PlanNode = status === node.status ? node : { ...node, status }
    plan.push(resolvedNode)
    if (isLeaf && status === 'ready') ready.push(resolvedNode)
  }

  return { plan, ready, merged, stats, leafIds }
}

/** Allocate the next free child id (`<parent>.<n>`) or root integer id (`<n>`). */
export function nextNodeId(existingNodes: AnyPlanNode[], parent?: string, taken: string[] = []): { id: string; warning?: string } {
  const existingIds = new Set([...existingNodes.map((n) => n.id), ...taken])
  const activeIds = new Set(existingNodes.filter((n) => !isMergedNode(n)).map((n) => n.id))

  if (parent) {
    if (!activeIds.has(parent)) {
      throw new ToolError(`Parent node ${parent} not found`, 404)
    }
    const prefix = `${parent}.`
    let max = 0
    let directChildren = 0
    for (const node of existingNodes) {
      if (!isMergedNode(node) && node.parent === parent) directChildren++
      if (node.id.startsWith(prefix)) {
        const rest = node.id.slice(prefix.length)
        if (DIGITS_RE.test(rest)) {
          const num = Number(rest)
          if (num > max) max = num
        }
      }
    }
    let n = max + 1
    while (existingIds.has(`${prefix}${n}`)) n++
    const countAfter = directChildren + 1
    const warning =
      countAfter > 7
        ? `Node ${parent} now has ${countAfter} children (recommended 4 to 7)`
        : undefined
    return { id: `${prefix}${n}`, warning }
  }

  let max = Math.max(0, ...taken.filter((t) => DIGITS_RE.test(t)).map(Number))
  let rootCount = 0
  for (const node of existingNodes) {
    if (!isMergedNode(node) && !node.parent) rootCount++
    if (DIGITS_RE.test(node.id)) {
      const num = Number(node.id)
      if (num > max) max = num
    }
  }
  let n = max + 1
  while (existingIds.has(String(n))) n++
  const countAfter = rootCount + 1
  const warning =
    countAfter > 7
      ? `Root plan now has ${countAfter} children (recommended 4 to 7)`
      : undefined
  return { id: String(n), warning }
}

/** Compute spec coverage against the resolved plan and errand seals. */
export function computeSpecCoverage(
  rawSpecs: RawSpec[],
  resolvedPlan: PlanNode[],
  isSealPassed: (errandId: string) => boolean,
): Spec[] {
  const citersByRef = new Map<string, PlanNode[]>()
  for (const node of resolvedPlan) {
    for (const ref of node.specs) {
      let list = citersByRef.get(ref)
      if (!list) {
        list = []
        citersByRef.set(ref, list)
      }
      list.push(node)
    }
  }

  return rawSpecs
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((spec) => {
      const musts: SpecMust[] = spec.musts.map((m) => {
        const ref = `${spec.id}#${m.id}`
        const citers = citersByRef.get(ref) ?? []
        const doneCiters = citers.filter((n) => n.status === 'done')
        return {
          id: m.id,
          text: m.text,
          claimedBy: citers.map((n) => n.id),
          delivered: doneCiters.length > 0,
          // A coding step is verified by its errand's passing Seal; a step you did yourself by the proof you kept.
          verified: doneCiters.some((n) =>
            (!!n.errand && isSealPassed(n.errand)) || (n.lane === 'you' && Array.isArray(n.proof) && n.proof.length > 0)),
        }
      })
      return { id: spec.id, title: spec.title, musts, body: spec.body }
    })
}

/** Return ancestor chain from root down to immediate parent for briefing. */
export function getAncestors(
  plan: AnyPlanNode[],
  nodeId: string,
): { id: string; title: string; outcome: string }[] {
  const byId = new Map(plan.map((n) => [n.id, n]))
  const out: { id: string; title: string; outcome: string }[] = []
  const seen = new Set<string>([nodeId])
  let cur = byId.get(nodeId)
  while (cur?.parent && !seen.has(cur.parent)) {
    seen.add(cur.parent)
    const p = byId.get(cur.parent)
    if (!p) break
    out.push({ id: p.id, title: p.title, outcome: p.outcome })
    cur = p
  }
  return out.reverse()
}

export interface OrphanedRung {
  node: string
  title: string
  refs: string[]
  orphan: true
}

export interface PlanGaps {
  ok: boolean
  uncitedMusts: { spec: string; must: string; ref: string; text: string }[]
  missingDoneWhen: { id: string; title: string }[]
  brokenCitations: { node: string; title: string; ref: string; reason: 'missing_spec' | 'missing_must' | 'invalid_ref' }[]
  unmetDependencies: { node: string; title: string; after: string; afterStatus: string; viaParent?: string }[]
  orphanedRungs: OrphanedRung[]
}

/**
 * Audit a project's plan against its specs and dependencies:
 * - spec must lines no plan node cites
 * - leaf plan nodes missing `done_when`
 * - plan nodes citing a missing spec or missing must
 * - ready nodes whose own or ancestor `after` dependency is missing or not `done`
 * - rungs flagged as orphaned after a cited spec must was removed
 */
export function computePlanGaps(
  rawNodes: PlanNode[],
  resolvedPlan: PlanNode[],
  leafIds: Set<string>,
  specs: Spec[],
): PlanGaps {
  const uncitedMusts: PlanGaps['uncitedMusts'] = []
  const mustIdsBySpec = new Map<string, Set<string>>()
  for (const spec of specs) {
    const ids = new Set<string>()
    for (const m of spec.musts) {
      ids.add(m.id)
      if (m.claimedBy.length === 0) {
        uncitedMusts.push({ spec: spec.id, must: m.id, ref: `${spec.id}#${m.id}`, text: m.text })
      }
    }
    mustIdsBySpec.set(spec.id, ids)
  }

  const missingDoneWhen: PlanGaps['missingDoneWhen'] = []
  for (const node of resolvedPlan) {
    if (leafIds.has(node.id) && (!node.done_when || !node.done_when.trim())) {
      missingDoneWhen.push({ id: node.id, title: node.title })
    }
  }

  const brokenCitations: PlanGaps['brokenCitations'] = []
  for (const node of resolvedPlan) {
    for (const ref of node.specs) {
      const hash = ref.indexOf('#')
      if (hash <= 0 || hash === ref.length - 1 || ref.indexOf('#', hash + 1) !== -1) {
        brokenCitations.push({ node: node.id, title: node.title, ref, reason: 'invalid_ref' })
        continue
      }
      const specId = ref.slice(0, hash)
      const mustId = ref.slice(hash + 1)
      const specMusts = mustIdsBySpec.get(specId)
      if (!specMusts) {
        brokenCitations.push({ node: node.id, title: node.title, ref, reason: 'missing_spec' })
      } else if (!specMusts.has(mustId)) {
        brokenCitations.push({ node: node.id, title: node.title, ref, reason: 'missing_must' })
      }
    }
  }

  const orphanedRungs: PlanGaps['orphanedRungs'] = []
  for (const node of resolvedPlan) {
    const ext = node as PlanNode & { orphan?: boolean; orphanedSpecs?: string[] }
    if (ext.orphan || (ext.orphanedSpecs && ext.orphanedSpecs.length > 0)) {
      const refs =
        ext.orphanedSpecs && ext.orphanedSpecs.length > 0
          ? [...ext.orphanedSpecs]
          : brokenCitations.filter((b) => b.node === node.id).map((b) => b.ref)
      orphanedRungs.push({
        node: node.id,
        title: node.title,
        refs,
        orphan: true,
      })
    }
  }

  const rawById = new Map(rawNodes.map((n) => [n.id, n]))
  const resolvedById = new Map(resolvedPlan.map((n) => [n.id, n]))
  const unmetDependencies: PlanGaps['unmetDependencies'] = []

  for (const node of resolvedPlan) {
    const raw = rawById.get(node.id)
    const isReady = node.status === 'ready' || raw?.status === 'ready'
    if (!isReady) continue

    const seenAfter = new Set<string>()
    if (node.after) {
      const dep = resolvedById.get(node.after)
      if (!dep || dep.status !== 'done') {
        seenAfter.add(node.after)
        unmetDependencies.push({
          node: node.id,
          title: node.title,
          after: node.after,
          afterStatus: dep ? dep.status : 'missing',
        })
      }
    }

    const visited = new Set<string>([node.id])
    let cur: PlanNode | undefined = node
    while (cur?.parent && !visited.has(cur.parent)) {
      visited.add(cur.parent)
      const parent = resolvedById.get(cur.parent)
      if (!parent) break
      if (parent.after && !seenAfter.has(parent.after)) {
        const dep = resolvedById.get(parent.after)
        if (!dep || dep.status !== 'done') {
          seenAfter.add(parent.after)
          unmetDependencies.push({
            node: node.id,
            title: node.title,
            after: parent.after,
            afterStatus: dep ? dep.status : 'missing',
            viaParent: parent.id,
          })
        }
      }
      cur = parent
    }
  }

  const ok =
    uncitedMusts.length === 0 &&
    missingDoneWhen.length === 0 &&
    brokenCitations.length === 0 &&
    unmetDependencies.length === 0 &&
    orphanedRungs.length === 0

  return { ok, uncitedMusts, missingDoneWhen, brokenCitations, unmetDependencies, orphanedRungs }
}
