import type { Actor, Errand, Note, PlanNode } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import type { MergedPlanNode } from './files.ts'
import { assertSafeId } from './paths.ts'

export interface MergeNodesInput {
  keep: string
  merge: string[]
  force?: boolean
}

export interface MergeNodesResult {
  keep: PlanNode
  merged: MergedPlanNode[]
  moved: {
    children: string[]
    links: string[]
    errands: string[]
    specs: string[]
    notes: string[]
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Only an owner or the project's own Senior may merge plan steps. */
export function assertCanMerge(actor: Actor | undefined, projectId: string): void {
  if (isOwner(actor)) return
  if (actor?.kind === 'agent' && actor.id === `senior:${projectId}`) return
  throw new ToolError("Only an owner or this project's Senior may merge plan steps.", 403)
}

/**
 * Parse a node reference for merge. Rejects references explicitly qualified with
 * another project (`other:node` or `other/node`) as a cross-project merge.
 */
export function parseMergeNodeRef(raw: unknown, projectId: string, label: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ToolError(`${label} is required`, 400)
  }
  const trimmed = raw.trim()
  const colon = trimmed.indexOf(':')
  if (colon > 0) {
    const refProject = trimmed.slice(0, colon)
    const refNode = trimmed.slice(colon + 1)
    if (refProject !== projectId) {
      throw new ToolError(`Cannot merge plan steps across projects (${trimmed} is not in ${projectId}).`, 400)
    }
    return assertSafeId(refNode, label)
  }
  const slash = trimmed.indexOf('/')
  if (slash > 0 && !trimmed.startsWith('/') && !trimmed.includes('..')) {
    const refProject = trimmed.slice(0, slash)
    if (refProject !== projectId && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(refProject)) {
      throw new ToolError(`Cannot merge plan steps across projects (${trimmed} is not in ${projectId}).`, 400)
    }
  }
  return assertSafeId(trimmed, label)
}

/** Walk `keepId`'s parent chain; returns the first ancestor present in `mergeSet`, if any. */
export function findMergedAncestor(
  keepId: string,
  mergeSet: Set<string>,
  byId: Map<string, PlanNode>,
): string | undefined {
  const seen = new Set<string>([keepId])
  let cur = byId.get(keepId)
  while (cur?.parent && !seen.has(cur.parent)) {
    if (mergeSet.has(cur.parent)) return cur.parent
    seen.add(cur.parent)
    cur = byId.get(cur.parent)
  }
  return undefined
}

/** Check whether following `after` links from `startId` reaches `targetId` or any node in `mergeSet`. */
export function afterReaches(
  startId: string,
  targetId: string,
  byId: Map<string, PlanNode>,
  mergeSet: Set<string>,
): boolean {
  const seen = new Set<string>()
  let curId: string | undefined = startId
  while (curId && !seen.has(curId)) {
    if (curId === targetId || mergeSet.has(curId)) return true
    seen.add(curId)
    curId = byId.get(curId)?.after
  }
  return false
}

/** Append merged step titles and details to `keep`'s markdown description under `## Merged from`. */
export function appendMergedFromBody(keepBody: string, mergedNodes: PlanNode[]): string {
  const blocks = mergedNodes.map((m) => {
    const lines: string[] = [`### ${m.id}: ${m.title}`]
    if (m.outcome.trim()) lines.push(`Outcome: ${m.outcome.trim()}`)
    if (m.done_when?.trim()) lines.push(`Done when: ${m.done_when.trim()}`)
    if (m.body.trim()) {
      lines.push('')
      lines.push(m.body.trim())
    }
    return lines.join('\n')
  })
  const sectionText = blocks.join('\n\n')
  const trimmed = keepBody.trimEnd()
  if (!trimmed) return `## Merged from\n\n${sectionText}\n`
  if (/(?:^|\n)## Merged from\s*(?:\n|$)/.test(trimmed)) {
    return `${trimmed}\n\n${sectionText}\n`
  }
  return `${trimmed}\n\n## Merged from\n\n${sectionText}\n`
}

function hasErrandsTable(core: Core): boolean {
  try {
    return Boolean(
      core.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'errands'").get(),
    )
  } catch {
    return false
  }
}

interface ErrandRef {
  id: string
  node?: string
  state: string
}

function listProjectErrands(core: Core, projectId: string): ErrandRef[] {
  if (core.services.ophanim?.list) {
    try {
      const list = core.services.ophanim.list({ project: projectId }) as Errand[]
      if (Array.isArray(list)) {
        return list.map((e) => ({ id: e.id, node: e.node, state: e.state }))
      }
    } catch {
      // Fall through to SQLite check.
    }
  }
  if (!hasErrandsTable(core)) return []
  try {
    const rows = core.db
      .prepare('SELECT id, node, state FROM errands WHERE project = ?')
      .all(projectId) as { id: string; node: string | null; state: string }[]
    return rows.map((r) => ({ id: r.id, node: r.node ?? undefined, state: r.state }))
  } catch {
    return []
  }
}

/** Find any running (`working`) errand attached to one of the nodes being merged. */
export function findRunningErrands(
  core: Core,
  projectId: string,
  mergedNodes: PlanNode[],
): { node: string; errand: string }[] {
  const projectErrands = listProjectErrands(core, projectId)
  const errandById = new Map(projectErrands.map((e) => [e.id, e]))
  const running: { node: string; errand: string }[] = []
  const seen = new Set<string>()

  for (const m of mergedNodes) {
    for (const e of projectErrands) {
      if (e.node === m.id && e.state === 'working' && !seen.has(e.id)) {
        seen.add(e.id)
        running.push({ node: m.id, errand: e.id })
      }
    }
    if (m.errand && !seen.has(m.errand)) {
      const tracked = errandById.get(m.errand)
      if (tracked) {
        if (tracked.state === 'working') {
          seen.add(m.errand)
          running.push({ node: m.id, errand: m.errand })
        }
      } else if (m.status === 'working') {
        // Standalone ladder (no ophanim row): node itself is marked working with a claimed errand.
        seen.add(m.errand)
        running.push({ node: m.id, errand: m.errand })
      }
    }
  }

  return running
}

/**
 * Rebind all errands linked to merged nodes onto `keepId` in SQLite (when Ophanim's
 * `errands` table exists) and return every moved errand id in deterministic order.
 */
export function rebindMergedErrands(
  core: Core,
  projectId: string,
  keepId: string,
  mergedNodes: PlanNode[],
  updatedAt: string,
): { movedErrands: string[]; primaryErrand?: string; primaryWorker?: string; hasRunning: boolean } {
  const projectErrands = listProjectErrands(core, projectId)
  const mergeSet = new Set(mergedNodes.map((m) => m.id))
  const movedSet = new Set<string>()
  let runningErrandId: string | undefined
  let primaryWorker: string | undefined

  for (const m of mergedNodes) {
    if (m.errand) {
      movedSet.add(m.errand)
      if (!primaryWorker && m.worker) primaryWorker = m.worker
    }
  }
  for (const e of projectErrands) {
    if (e.node && mergeSet.has(e.node)) {
      movedSet.add(e.id)
      if (!runningErrandId && e.state === 'working') runningErrandId = e.id
    } else if (e.id && movedSet.has(e.id) && e.state === 'working' && !runningErrandId) {
      runningErrandId = e.id
    }
  }
  if (!runningErrandId) {
    const workingNode = mergedNodes.find((m) => m.status === 'working' && m.errand)
    if (workingNode?.errand) runningErrandId = workingNode.errand
  }

  if (hasErrandsTable(core)) {
    const stmtByNode = core.db.prepare(
      'UPDATE errands SET node = ?, updated_at = ? WHERE project = ? AND node = ?',
    )
    const stmtById = core.db.prepare(
      'UPDATE errands SET node = ?, updated_at = ? WHERE project = ? AND id = ? AND (node IS NULL OR node = ?)',
    )
    for (const m of mergedNodes) {
      stmtByNode.run(keepId, updatedAt, projectId, m.id)
      if (m.errand) {
        stmtById.run(keepId, updatedAt, projectId, m.errand, m.id)
      }
    }
  }

  if (typeof core.services.ophanim?.rebindNode === 'function') {
    for (const m of mergedNodes) {
      try {
        core.services.ophanim.rebindNode(projectId, m.id, keepId)
      } catch {
        // Ignore optional service hook failures.
      }
    }
  }

  const movedErrands = [...movedSet]
  const primaryErrand = runningErrandId ?? movedErrands[0]
  return {
    movedErrands,
    primaryErrand,
    primaryWorker,
    hasRunning: Boolean(runningErrandId),
  }
}

const SCALAR_NODE_KEYS = ['node', 'rung', 'step', 'plan_node'] as const
const ARRAY_NODE_KEYS = ['nodes', 'rungs', 'steps', 'plan_nodes'] as const

/**
 * Rewrite Orison note outcomes, frontmatter node references, and explicit body mentions
 * of merged plan steps to point to `keepId`. Degrades gracefully if Orison is absent.
 */
export function moveNoteMentions(
  core: Core,
  projectId: string,
  keepId: string,
  mergedIds: string[],
  actor?: Actor,
): string[] {
  const orison = core.services.orison
  if (!orison?.all || !orison?.update || mergedIds.length === 0) return []

  let notes: Note[]
  try {
    notes = orison.all() as Note[]
  } catch {
    return []
  }
  if (!Array.isArray(notes) || notes.length === 0) return []

  const mergeSet = new Set(mergedIds)
  // Longest first so '1.10' matches before '1.1'.
  const idsPattern = [...mergedIds].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  const projEsc = escapeRegExp(projectId)

  const endBoundary = '(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])'
  const ctxStepRe = new RegExp(`(\\b(?:plan\\s+node|rung|step|node)\\s+#?)(${idsPattern})${endBoundary}`, 'gi')
  const prefixedRe = new RegExp(`(\\b(?:plan|rung|step):)(${idsPattern})${endBoundary}`, 'gi')
  const wikiPlanRe = new RegExp(`(\\[\\[(?:plan|rung|step)[:/])(${idsPattern})(\\]\\])`, 'gi')
  const qualWikiRe = new RegExp(`(\\[\\[(?:plan:)?${projEsc}#)(${idsPattern})(\\]\\])`, 'g')
  const qualColonRe = new RegExp(`(\\b${projEsc}:)(${idsPattern})${endBoundary}`, 'g')
  const qualUrlRe = new RegExp(`(\\/(?:api\\/)?projects\\/${projEsc}\\/plan\\/)(${idsPattern})${endBoundary}`, 'g')

  const movedNotes: string[] = []

  for (const note of notes) {
    const fm = (note.frontmatter ?? {}) as Record<string, unknown>
    const belongsToProject =
      note.project === projectId ||
      fm.project === projectId ||
      (note.outcome?.kind === 'plan' && note.outcome.id === projectId)

    let fmChanged = false
    const fmPatch: Record<string, unknown> = {}

    if (note.outcome?.kind === 'plan') {
      let nextId = note.outcome.id
      let nextLabel = note.outcome.label
      if (belongsToProject && nextId && mergeSet.has(nextId)) {
        nextId = keepId
      }
      if (belongsToProject && typeof nextLabel === 'string') {
        nextLabel = nextLabel.replace(ctxStepRe, `$1${keepId}`)
      }
      if (nextId !== note.outcome.id || nextLabel !== note.outcome.label) {
        fmPatch.outcome = { ...note.outcome, id: nextId, label: nextLabel }
        fmChanged = true
      }
    }

    if (belongsToProject) {
      for (const key of SCALAR_NODE_KEYS) {
        const val = fm[key]
        if (typeof val === 'string' && mergeSet.has(val)) {
          fmPatch[key] = keepId
          fmChanged = true
        }
      }
      for (const key of ARRAY_NODE_KEYS) {
        const val = fm[key]
        if (Array.isArray(val) && val.some((x) => typeof x === 'string' && mergeSet.has(x))) {
          const rewritten = [...new Set(val.map((x) => (typeof x === 'string' && mergeSet.has(x) ? keepId : x)))]
          fmPatch[key] = rewritten
          fmChanged = true
        }
      }
    }

    let nextBody = note.body ?? ''
    nextBody = nextBody
      .replace(qualWikiRe, `$1${keepId}$3`)
      .replace(qualColonRe, `$1${keepId}`)
      .replace(qualUrlRe, `$1${keepId}`)
    if (belongsToProject) {
      nextBody = nextBody
        .replace(ctxStepRe, `$1${keepId}`)
        .replace(prefixedRe, `$1${keepId}`)
        .replace(wikiPlanRe, `$1${keepId}$3`)
    }
    const bodyChanged = nextBody !== (note.body ?? '')

    if (fmChanged || bodyChanged) {
      try {
        orison.update(
          note.id,
          {
            ...(fmChanged ? { frontmatter: fmPatch } : {}),
            ...(bodyChanged ? { body: nextBody } : {}),
          },
          actor,
        )
        movedNotes.push(note.id)
      } catch {
        // Do not fail the plan merge if a single note cannot be updated.
      }
    }
  }

  return movedNotes
}
