import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'
import type { Actor, ProjectDetail, ScrollEvent, Spec } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import {
  assertSpecSlug,
  extractSpecIntro,
  parseSpecFile,
  splitFrontmatter,
  writeSpecFile,
  type WrittenSpecFile,
} from './files.ts'
import { assertSafeId, projectDir, safeJoin, slugify, writeFileAtomic } from './paths.ts'

export type SpecDeltaState = 'proposed' | 'applied' | 'rejected'

export type SpecDeltaOp =
  | { op: 'ADD'; text: string }
  | { op: 'CHANGE'; id: string; text: string }
  | { op: 'REMOVE'; id: string; reason: string }
  | { op: 'RETITLE'; title: string }
  | { op: 'WHY'; text: string }

export interface SpecDelta {
  id: string
  project: string
  spec: string
  state: SpecDeltaState
  by: string
  at: string
  appliedAt?: string
  rejectedAt?: string
  rejectReason?: string
  petition?: string
  reason?: string
  why: string
  direct?: boolean
  ops: SpecDeltaOp[]
  summary: string
  file: string
  archived: boolean
}

export interface SpecHistoryEntry {
  id: string
  project: string
  spec: string
  state: 'applied'
  who: string
  by: string
  when: string
  at: string
  appliedAt: string
  why: string
  reason?: string
  ops: SpecDeltaOp[]
  summary: string
  file: string
  petition?: string
  direct?: boolean
}

export interface ProposeDeltaInput {
  spec: string
  ops: string | (string | Record<string, unknown>)[]
  reason?: string
  slug?: string
}

export interface RemovedMustInfo {
  id: string
  text: string
  ref: string
  citedBy: string[]
}

export interface AppliedDeltaResult {
  delta: SpecDelta
  spec: Spec
  removed: RemovedMustInfo[]
  orphanedNodes: string[]
}

export interface DeltaProjectRow {
  id: string
  name: string
  path: string
}

export interface DeltaHooks {
  getProjectRow(projectId: string): DeltaProjectRow
  listProjectRows(): DeltaProjectRow[]
  markSelfWrite(absPath: string): void
  invalidateProject(projectId: string): void
  loadProjectDetail(projectId: string): ProjectDetail
  flagOrphanedRungs(projectId: string, specId: string, removedMustIds: string[]): string[]
}

export const DELTAS_MIGRATION_SQL = `
CREATE TABLE ladder_spec_deltas (
  project TEXT NOT NULL,
  id TEXT NOT NULL,
  spec TEXT NOT NULL,
  state TEXT NOT NULL,
  by TEXT NOT NULL,
  at TEXT NOT NULL,
  applied_at TEXT,
  rejected_at TEXT,
  reject_reason TEXT,
  petition_id TEXT,
  reason TEXT,
  why TEXT NOT NULL DEFAULT '',
  direct INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL,
  ops_json TEXT NOT NULL,
  file TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  mtime_ms REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (project, id)
);
CREATE INDEX ladder_spec_deltas_spec ON ladder_spec_deltas(project, spec, state, at DESC);
CREATE INDEX ladder_spec_deltas_petition ON ladder_spec_deltas(petition_id);
`

const VALID_STATES = new Set<SpecDeltaState>(['proposed', 'applied', 'rejected'])
const ADD_RE = /^ADD\s+must\s*:\s*(.+)$/i
const CHANGE_RE = /^CHANGE\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/i
const REMOVE_RE = /^REMOVE\s+([A-Za-z0-9_-]+)(?:\s*:\s*(.+)|\s+(?:—|--)\s*(.+))?$/i
const RETITLE_RE = /^RETITLE(?:\s*:\s*|\s+)(.+)$/i
const WHY_RE = /^WHY(?:\s*:\s*(.*)|\s+(.+))?$/i
const REASON_LINE_RE = /^\s*reason\s*:\s*(.+)$/i
const S_NUM_CI_RE = /^s-(\d+)$/i
const MUST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

function normalizeMustId(raw: string): string {
  const trimmed = raw.trim()
  if (!MUST_ID_RE.test(trimmed)) {
    throw new ToolError(`Invalid must id: ${raw}`, 400)
  }
  const m = trimmed.match(S_NUM_CI_RE)
  return m ? `S-${m[1]}` : trimmed
}

function cleanSingleLine(raw: string, label: string): string {
  const text = raw.replace(/\r?\n/g, ' ').trim()
  if (!text) throw new ToolError(`${label} must be a non-empty string`, 400)
  return text
}

/** Parse a markdown delta body into validated `SpecDeltaOp[]`. */
export function parseDeltaOps(body: string): SpecDeltaOp[] {
  const lines = body.split(/\r?\n/)
  const ops: SpecDeltaOp[] = []
  let pendingRemove: { id: string; reasonLines: string[] } | null = null
  let pendingWhy: string[] | null = null

  const flushPending = () => {
    if (pendingRemove) {
      const reason = pendingRemove.reasonLines.join(' ').trim()
      if (!reason) {
        throw new ToolError(`REMOVE ${pendingRemove.id} requires a reason line`, 400)
      }
      ops.push({ op: 'REMOVE', id: pendingRemove.id, reason })
      pendingRemove = null
    }
    if (pendingWhy) {
      const text = pendingWhy.join('\n').trim()
      if (!text) {
        throw new ToolError('WHY operation requires non-empty text', 400)
      }
      ops.push({ op: 'WHY', text })
      pendingWhy = null
    }
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const isIndented = rawLine.length > 0 && /^\s/.test(rawLine)

    if (!trimmed) {
      if (pendingWhy && pendingWhy.length > 0) {
        pendingWhy.push('')
      }
      continue
    }

    if (!isIndented) {
      const addM = trimmed.match(ADD_RE)
      if (addM) {
        flushPending()
        ops.push({ op: 'ADD', text: cleanSingleLine(addM[1], 'ADD must text') })
        continue
      }

      const changeM = trimmed.match(CHANGE_RE)
      if (changeM) {
        flushPending()
        ops.push({
          op: 'CHANGE',
          id: normalizeMustId(changeM[1]),
          text: cleanSingleLine(changeM[2], 'CHANGE text'),
        })
        continue
      }

      const removeM = trimmed.match(REMOVE_RE)
      if (removeM) {
        flushPending()
        const id = normalizeMustId(removeM[1])
        const inlineReason = (removeM[2] ?? removeM[3] ?? '').trim()
        pendingRemove = { id, reasonLines: inlineReason ? [inlineReason] : [] }
        continue
      }

      const retitleM = trimmed.match(RETITLE_RE)
      if (retitleM) {
        flushPending()
        ops.push({ op: 'RETITLE', title: cleanSingleLine(retitleM[1], 'RETITLE title') })
        continue
      }

      const whyM = trimmed.match(WHY_RE)
      if (whyM) {
        flushPending()
        const inline = (whyM[1] ?? whyM[2] ?? '').trim()
        pendingWhy = inline ? [inline] : []
        continue
      }
    }

    if (pendingRemove) {
      const rm = rawLine.match(REASON_LINE_RE)
      pendingRemove.reasonLines.push((rm ? rm[1] : trimmed).trim())
      continue
    }

    if (pendingWhy) {
      pendingWhy.push(rawLine.trimEnd())
      continue
    }

    throw new ToolError(`Invalid delta operation line: ${trimmed}`, 400)
  }

  flushPending()
  if (ops.length === 0) {
    throw new ToolError('At least one delta operation is required', 400)
  }
  return ops
}

/** Normalize string, string[], or structured object[] ops input into `SpecDeltaOp[]`. */
export function normalizeOpsInput(input: unknown): SpecDeltaOp[] {
  if (typeof input === 'string') {
    return parseDeltaOps(input)
  }
  if (!Array.isArray(input) || input.length === 0) {
    throw new ToolError('ops must be a non-empty array or delta operation block string', 400)
  }

  const out: SpecDeltaOp[] = []
  for (let i = 0; i < input.length; i++) {
    const item = input[i]
    if (typeof item === 'string') {
      out.push(...parseDeltaOps(item))
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ToolError(`ops[${i}] must be a string or operation object`, 400)
    }
    const obj = item as Record<string, unknown>
    const rawOp = typeof obj.op === 'string' ? obj.op.trim().toUpperCase() : ''
    switch (rawOp) {
      case 'ADD': {
        const rawText = obj.text ?? obj.must
        if (typeof rawText !== 'string') throw new ToolError(`ops[${i}] ADD requires text`, 400)
        out.push({ op: 'ADD', text: cleanSingleLine(rawText, `ops[${i}].text`) })
        break
      }
      case 'CHANGE': {
        const rawId = obj.id ?? obj.must
        const rawText = obj.text
        if (typeof rawId !== 'string' || !rawId.trim()) {
          throw new ToolError(`ops[${i}] CHANGE requires id (e.g. S-1)`, 400)
        }
        if (typeof rawText !== 'string') throw new ToolError(`ops[${i}] CHANGE requires text`, 400)
        out.push({
          op: 'CHANGE',
          id: normalizeMustId(rawId),
          text: cleanSingleLine(rawText, `ops[${i}].text`),
        })
        break
      }
      case 'REMOVE': {
        const rawId = obj.id ?? obj.must
        const rawReason = obj.reason
        if (typeof rawId !== 'string' || !rawId.trim()) {
          throw new ToolError(`ops[${i}] REMOVE requires id (e.g. S-1)`, 400)
        }
        if (typeof rawReason !== 'string' || !rawReason.trim()) {
          throw new ToolError(`ops[${i}] REMOVE requires a non-empty reason`, 400)
        }
        out.push({
          op: 'REMOVE',
          id: normalizeMustId(rawId),
          reason: cleanSingleLine(rawReason, `ops[${i}].reason`),
        })
        break
      }
      case 'RETITLE': {
        const rawTitle = obj.title ?? obj.text
        if (typeof rawTitle !== 'string') throw new ToolError(`ops[${i}] RETITLE requires title`, 400)
        out.push({ op: 'RETITLE', title: cleanSingleLine(rawTitle, `ops[${i}].title`) })
        break
      }
      case 'WHY': {
        const rawText = obj.text
        if (typeof rawText !== 'string' || !rawText.trim()) {
          throw new ToolError(`ops[${i}] WHY requires non-empty text`, 400)
        }
        out.push({ op: 'WHY', text: rawText.trim() })
        break
      }
      default:
        throw new ToolError(
          `ops[${i}] has unknown op "${String(obj.op ?? '')}"; expected ADD, CHANGE, REMOVE, RETITLE, or WHY`,
          400,
        )
    }
  }
  if (out.length === 0) {
    throw new ToolError('At least one delta operation is required', 400)
  }
  return out
}

/** Format `SpecDeltaOp[]` in canonical human-readable markdown delta syntax. */
export function formatDeltaOps(ops: SpecDeltaOp[]): string {
  return ops
    .map((o) => {
      switch (o.op) {
        case 'ADD':
          return `ADD must: ${o.text}`
        case 'CHANGE':
          return `CHANGE ${o.id}: ${o.text}`
        case 'REMOVE':
          return `REMOVE ${o.id}\nreason: ${o.reason}`
        case 'RETITLE':
          return `RETITLE: ${o.title}`
        case 'WHY':
          return o.text.includes('\n') ? `WHY:\n${o.text}` : `WHY: ${o.text}`
      }
    })
    .join('\n\n')
}

export function deriveDeltaWhy(reason: string | undefined, ops: SpecDeltaOp[]): string {
  if (reason && reason.trim()) return reason.trim()
  const whyOp = ops.find((o): o is Extract<SpecDeltaOp, { op: 'WHY' }> => o.op === 'WHY')
  if (whyOp) return whyOp.text
  const removeOp = ops.find((o): o is Extract<SpecDeltaOp, { op: 'REMOVE' }> => o.op === 'REMOVE')
  if (removeOp) return removeOp.reason
  return ''
}

export function summarizeDelta(specId: string, ops: SpecDeltaOp[], reason?: string): string {
  const counts = { add: 0, change: 0, remove: 0, retitle: 0, why: 0 }
  for (const o of ops) {
    if (o.op === 'ADD') counts.add++
    else if (o.op === 'CHANGE') counts.change++
    else if (o.op === 'REMOVE') counts.remove++
    else if (o.op === 'RETITLE') counts.retitle++
    else if (o.op === 'WHY') counts.why++
  }
  const parts: string[] = []
  if (counts.add) parts.push(`added ${counts.add}`)
  if (counts.change) parts.push(`changed ${counts.change}`)
  if (counts.remove) parts.push(`removed ${counts.remove}`)
  if (counts.retitle) parts.push('retitled')
  if (counts.why) parts.push('updated why')
  const opsText = parts.length > 0 ? parts.join(', ') : `${ops.length} change(s)`
  const cleanReason = reason?.replace(/\s+/g, ' ').trim()
  if (cleanReason) {
    const shortReason = cleanReason.length > 100 ? `${cleanReason.slice(0, 97)}...` : cleanReason
    return `Changed spec ${specId} (${opsText}): ${shortReason}`
  }
  return `Changed spec ${specId} (${opsText}).`
}

/** Serialize a `SpecDelta` to its YAML-frontmatter markdown representation. */
export function serializeDeltaFile(delta: {
  spec: string
  state: SpecDeltaState
  by: string
  at: string
  appliedAt?: string
  rejectedAt?: string
  rejectReason?: string
  petition?: string
  reason?: string
  direct?: boolean
  ops: SpecDeltaOp[]
}): string {
  const fm: Record<string, unknown> = {
    spec: delta.spec,
    state: delta.state,
    by: delta.by,
    at: delta.at,
  }
  if (delta.appliedAt) fm.appliedAt = delta.appliedAt
  if (delta.rejectedAt) fm.rejectedAt = delta.rejectedAt
  if (delta.rejectReason) fm.rejectReason = delta.rejectReason
  if (delta.petition) fm.petition = delta.petition
  if (delta.reason) fm.reason = delta.reason
  if (delta.direct) fm.direct = true
  const yamlStr = YAML.stringify(fm).trimEnd()
  const body = formatDeltaOps(delta.ops)
  return `---\n${yamlStr}\n---\n\n${body}\n`
}

/** Parse a delta markdown file from disk into a `SpecDelta`. */
export function parseDeltaFile(
  raw: string,
  project: string,
  id: string,
  relFile: string,
  archived: boolean,
): SpecDelta {
  const { hasFm, yamlText, content } = splitFrontmatter(raw)
  if (!hasFm) {
    throw new ToolError(`Delta file ${relFile} is missing YAML frontmatter`, 400)
  }
  const obj = (YAML.parse(yamlText || '{}') ?? {}) as Record<string, unknown>
  const spec = assertSpecSlug(obj.spec)
  const rawState = typeof obj.state === 'string' ? obj.state.trim() : ''
  if (!VALID_STATES.has(rawState as SpecDeltaState)) {
    throw new ToolError(`Delta file ${relFile} has invalid state: ${rawState}`, 400)
  }
  const state = rawState as SpecDeltaState
  const by = typeof obj.by === 'string' && obj.by.trim() ? obj.by.trim() : 'unknown'
  const at = typeof obj.at === 'string' && obj.at.trim() ? obj.at.trim() : new Date(0).toISOString()
  const appliedAt = typeof obj.appliedAt === 'string' && obj.appliedAt.trim() ? obj.appliedAt.trim() : undefined
  const rejectedAt = typeof obj.rejectedAt === 'string' && obj.rejectedAt.trim() ? obj.rejectedAt.trim() : undefined
  const rejectReason =
    typeof obj.rejectReason === 'string' && obj.rejectReason.trim() ? obj.rejectReason.trim() : undefined
  const petition = typeof obj.petition === 'string' && obj.petition.trim() ? obj.petition.trim() : undefined
  const reason = typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : undefined
  const direct = obj.direct === true

  const ops = parseDeltaOps(content)
  const why = deriveDeltaWhy(reason, ops)
  const summary = summarizeDelta(spec, ops, why || undefined)

  return {
    id,
    project,
    spec,
    state,
    by,
    at,
    ...(appliedAt ? { appliedAt } : {}),
    ...(rejectedAt ? { rejectedAt } : {}),
    ...(rejectReason ? { rejectReason } : {}),
    ...(petition ? { petition } : {}),
    ...(reason ? { reason } : {}),
    why,
    ...(direct ? { direct: true } : {}),
    ops,
    summary,
    file: relFile,
    archived,
  }
}

function splitNumericSuffix(id: string): { base: string; num: number } {
  const m = id.match(/^(.*)-(\d+)$/)
  if (!m) return { base: id, num: 1 }
  return { base: m[1], num: Number(m[2]) }
}

function compareIdsDesc(a: string, b: string): number {
  const pa = splitNumericSuffix(a)
  const pb = splitNumericSuffix(b)
  if (pa.base === pb.base) return pb.num - pa.num
  return b.localeCompare(a)
}

function compareDeltasNewestFirst(a: SpecDelta, b: SpecDelta): number {
  const aw = a.appliedAt ?? a.at
  const bw = b.appliedAt ?? b.at
  if (aw !== bw) return aw < bw ? 1 : -1
  if (a.at !== b.at) return a.at < b.at ? 1 : -1
  return compareIdsDesc(a.id, b.id)
}

function rowToDelta(r: any): SpecDelta {
  const ops = JSON.parse(r.ops_json) as SpecDeltaOp[]
  const delta: SpecDelta = {
    id: r.id,
    project: r.project,
    spec: r.spec,
    state: r.state as SpecDeltaState,
    by: r.by,
    at: r.at,
    why: r.why ?? '',
    ops,
    summary: r.summary,
    file: r.file,
    archived: Boolean(r.archived),
  }
  if (r.applied_at) delta.appliedAt = r.applied_at
  if (r.rejected_at) delta.rejectedAt = r.rejected_at
  if (r.reject_reason) delta.rejectReason = r.reject_reason
  if (r.petition_id) delta.petition = r.petition_id
  if (r.reason) delta.reason = r.reason
  if (r.direct) delta.direct = true
  return delta
}

function toHistoryEntry(d: SpecDelta): SpecHistoryEntry {
  const when = d.appliedAt ?? d.at
  return {
    id: d.id,
    project: d.project,
    spec: d.spec,
    state: 'applied',
    who: d.by,
    by: d.by,
    when,
    at: d.at,
    appliedAt: when,
    why: d.why,
    ...(d.reason ? { reason: d.reason } : {}),
    ops: d.ops,
    summary: d.summary,
    file: d.file,
    ...(d.petition ? { petition: d.petition } : {}),
    ...(d.direct ? { direct: true } : {}),
  }
}

function statSafe(p: string) {
  try {
    return statSync(p)
  } catch {
    return null
  }
}

function buildDeltaSlug(specId: string, ops: SpecDeltaOp[], reason?: string, customSlug?: string): string {
  if (customSlug && customSlug.trim()) {
    const cleaned = slugify(customSlug).replace(/[._]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
    if (cleaned) return cleaned.slice(0, 64)
  }
  const hint =
    reason?.trim() ||
    (() => {
      const first = ops[0]
      if (!first) return 'change'
      switch (first.op) {
        case 'ADD':
          return `add-${first.text}`
        case 'CHANGE':
          return `change-${first.id}`
        case 'REMOVE':
          return `remove-${first.id}`
        case 'RETITLE':
          return `retitle-${first.title}`
        case 'WHY':
          return 'why'
      }
    })()
  const raw = slugify(`${specId}-${hint}`)
    .replace(/[._]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return (raw || specId).slice(0, 56).replace(/-+$/, '') || specId
}

function fenceText(label: string, text: string): string {
  const fence = text.includes('```') ? '~~~~' : '```'
  return `${fence}${label}\n${text}\n${fence}`
}

/** Validate operations against a spec's current contents (existing or new). */
function computeNextSpecFromOps(
  specId: string,
  specFilePath: string,
  ops: SpecDeltaOp[],
): {
  title: string
  intro: string
  musts: string[]
  renames: Record<string, string>
  removedIds: string[]
} {
  const existed = existsSync(specFilePath)
  let title = specId
  let intro = ''
  const workingMusts: { id: string | null; text: string }[] = []

  if (existed) {
    const parsed = parseSpecFile(readFileSync(specFilePath, 'utf8'), specId)
    title = parsed.title
    intro = extractSpecIntro(parsed.body)
    for (const m of parsed.musts) {
      workingMusts.push({ id: m.id, text: m.text })
    }
  }

  const renames: Record<string, string> = {}
  const removedIds: string[] = []

  for (const op of ops) {
    switch (op.op) {
      case 'RETITLE':
        title = op.title
        break
      case 'WHY':
        intro = op.text
        break
      case 'ADD':
        workingMusts.push({ id: null, text: op.text })
        break
      case 'CHANGE': {
        if (!existed) {
          throw new ToolError(`Spec not found: ${specId}`, 404)
        }
        const idx = workingMusts.findIndex((m) => m.id === op.id)
        if (idx === -1) {
          throw new ToolError(`Must ${op.id} not found in spec ${specId}`, 400)
        }
        workingMusts[idx].text = op.text
        renames[op.id] = op.text
        break
      }
      case 'REMOVE': {
        if (!existed) {
          throw new ToolError(`Spec not found: ${specId}`, 404)
        }
        const idx = workingMusts.findIndex((m) => m.id === op.id)
        if (idx === -1) {
          throw new ToolError(`Must ${op.id} not found in spec ${specId}`, 400)
        }
        workingMusts.splice(idx, 1)
        delete renames[op.id]
        removedIds.push(op.id)
        break
      }
    }
  }

  return {
    title,
    intro,
    musts: workingMusts.map((m) => m.text),
    renames,
    removedIds,
  }
}

export interface DeltaManager {
  propose(project: string, input: ProposeDeltaInput, actor: Actor, ctx?: { errand?: string }): SpecDelta
  apply(
    deltaId: string,
    actor: Actor,
    opts?: { project?: string; petition?: string },
  ): AppliedDeltaResult
  reject(
    deltaId: string,
    actor: Actor,
    opts?: { project?: string; reason?: string },
  ): SpecDelta
  recordDirectEdit(
    project: string,
    specId: string,
    written: WrittenSpecFile,
    opts: { title: string; intro: string; reason?: string },
    actor?: Actor,
  ): SpecDelta | null
  list(project: string, specId?: string, state?: SpecDeltaState): SpecDelta[]
  history(project: string, specId: string): SpecHistoryEntry[]
  get(project: string, deltaId: string): SpecDelta | null
  rescan(project?: string): SpecDelta[]
  invalidateSignature(project: string): void
  dispose(): void
}

export function createDeltaManager(core: Core, hooks: DeltaHooks): DeltaManager {
  const lastSignatures = new Map<string, { sig: string; count: number }>()

  const qUpsert = core.db.prepare(
    `INSERT INTO ladder_spec_deltas
       (project, id, spec, state, by, at, applied_at, rejected_at, reject_reason,
        petition_id, reason, why, direct, summary, ops_json, file, archived, mtime_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project, id) DO UPDATE SET
       spec = excluded.spec,
       state = excluded.state,
       by = excluded.by,
       at = excluded.at,
       applied_at = excluded.applied_at,
       rejected_at = excluded.rejected_at,
       reject_reason = excluded.reject_reason,
       petition_id = excluded.petition_id,
       reason = excluded.reason,
       why = excluded.why,
       direct = excluded.direct,
       summary = excluded.summary,
       ops_json = excluded.ops_json,
       file = excluded.file,
       archived = excluded.archived,
       mtime_ms = excluded.mtime_ms`,
  )
  const qByProject = core.db.prepare('SELECT * FROM ladder_spec_deltas WHERE project = ?')
  const qByProjectCount = core.db.prepare('SELECT COUNT(*) AS n FROM ladder_spec_deltas WHERE project = ?')
  const qByProjectAndId = core.db.prepare('SELECT * FROM ladder_spec_deltas WHERE project = ? AND id = ?')
  const qByIdAcrossProjects = core.db.prepare('SELECT * FROM ladder_spec_deltas WHERE id = ?')
  const qByPetition = core.db.prepare('SELECT * FROM ladder_spec_deltas WHERE petition_id = ?')
  const qDeleteMissing = core.db.prepare('DELETE FROM ladder_spec_deltas WHERE project = ? AND id = ?')

  function deltasDir(repoPath: string): string {
    return safeJoin(projectDir(repoPath), 'specs', 'deltas')
  }

  function archiveDir(repoPath: string): string {
    return safeJoin(projectDir(repoPath), 'specs', 'deltas', 'archive')
  }

  function computeDiskSignature(repoPath: string): string {
    const parts: string[] = []
    for (const [label, dir] of [
      ['active', deltasDir(repoPath)],
      ['archive', archiveDir(repoPath)],
    ] as const) {
      const st = statSafe(dir)
      if (!st || !st.isDirectory()) {
        parts.push(`${label}:none`)
        continue
      }
      const files = readdirSync(dir)
        .filter((f) => f.endsWith('.md') && !f.includes('.tmp.'))
        .sort()
      const entries = files.map((f) => {
        const fst = statSafe(join(dir, f))
        return fst ? `${f}@${fst.mtimeMs}:${fst.size}` : f
      })
      parts.push(`${label}:${st.mtimeMs}:${entries.join(',')}`)
    }
    return parts.join('|')
  }

  function upsertRow(delta: SpecDelta, mtimeMs: number): void {
    qUpsert.run(
      delta.project,
      delta.id,
      delta.spec,
      delta.state,
      delta.by,
      delta.at,
      delta.appliedAt ?? null,
      delta.rejectedAt ?? null,
      delta.rejectReason ?? null,
      delta.petition ?? null,
      delta.reason ?? null,
      delta.why,
      delta.direct ? 1 : 0,
      delta.summary,
      JSON.stringify(delta.ops),
      delta.file,
      delta.archived ? 1 : 0,
      mtimeMs,
    )
  }

  function rescanProjectRow(row: DeltaProjectRow): SpecDelta[] {
    const found = new Map<string, { delta: SpecDelta; mtimeMs: number }>()

    const scanDir = (dir: string, relPrefix: string, archived: boolean) => {
      const st = statSafe(dir)
      if (!st || !st.isDirectory()) return
      const entries = readdirSync(dir)
        .filter((f) => f.endsWith('.md') && !f.includes('.tmp.'))
        .sort()
      for (const file of entries) {
        const id = file.slice(0, -3)
        try {
          assertSafeId(id, 'delta id')
        } catch {
          continue
        }
        const abs = join(dir, file)
        const fst = statSafe(abs)
        if (!fst || !fst.isFile()) continue
        const relFile = `${relPrefix}/${file}`
        try {
          const delta = parseDeltaFile(readFileSync(abs, 'utf8'), row.id, id, relFile, archived)
          // Archive wins if duplicate id somehow exists in both active and archive.
          if (archived || !found.has(id)) {
            found.set(id, { delta, mtimeMs: fst.mtimeMs })
          }
        } catch {
          // Skip malformed delta files rather than failing the whole project.
        }
      }
    }

    scanDir(deltasDir(row.path), '.project/specs/deltas', false)
    scanDir(archiveDir(row.path), '.project/specs/deltas/archive', true)

    core.tx(() => {
      const existingRows = qByProject.all(row.id) as any[]
      for (const existing of existingRows) {
        if (!found.has(existing.id)) {
          qDeleteMissing.run(row.id, existing.id)
        }
      }
      for (const { delta, mtimeMs } of found.values()) {
        upsertRow(delta, mtimeMs)
      }
    })

    const sig = computeDiskSignature(row.path)
    lastSignatures.set(row.id, { sig, count: found.size })

    return [...found.values()].map((x) => x.delta).sort(compareDeltasNewestFirst)
  }

  function ensureFresh(row: DeltaProjectRow): void {
    const sig = computeDiskSignature(row.path)
    const cached = lastSignatures.get(row.id)
    const dbCount = (qByProjectCount.get(row.id) as { n: number } | undefined)?.n ?? 0
    if (cached && cached.sig === sig && cached.count === dbCount) return
    rescanProjectRow(row)
  }

  function allocateDeltaId(row: DeltaProjectRow, datePrefix: string, slug: string): string {
    const base = `${datePrefix}-${slug}`
    const activeD = deltasDir(row.path)
    const archD = archiveDir(row.path)
    let candidate = base
    let seq = 1
    while (
      existsSync(join(activeD, `${candidate}.md`)) ||
      existsSync(join(archD, `${candidate}.md`))
    ) {
      seq++
      candidate = `${base}-${seq}`
    }
    return assertSafeId(candidate, 'delta id')
  }

  function resolveDeltaLocation(
    deltaId: string,
    projectId?: string,
  ): { row: DeltaProjectRow; delta: SpecDelta } {
    assertSafeId(deltaId, 'delta id')
    if (projectId) {
      const row = hooks.getProjectRow(projectId)
      ensureFresh(row)
      const r = qByProjectAndId.get(row.id, deltaId)
      if (!r) throw new ToolError(`Spec delta not found: ${deltaId}`, 404)
      return { row, delta: rowToDelta(r) }
    }

    const allRows = hooks.listProjectRows()
    for (const r of allRows) ensureFresh(r)
    const matches = qByIdAcrossProjects.all(deltaId) as any[]
    if (matches.length === 0) throw new ToolError(`Spec delta not found: ${deltaId}`, 404)
    if (matches.length > 1) {
      throw new ToolError(
        `Spec delta '${deltaId}' exists in multiple projects (${matches.map((m) => m.project).join(', ')}); pass project.`,
        409,
      )
    }
    const delta = rowToDelta(matches[0])
    const row = hooks.getProjectRow(delta.project)
    return { row, delta }
  }

  function hasApprovedPetition(delta: SpecDelta, explicitPetitionId?: string): boolean {
    const petId = delta.petition
    if (!petId) return false
    if (explicitPetitionId && explicitPetitionId !== petId) return false
    const pet = core.services.altar?.get?.(petId)
    if (!pet) return false
    if (pet.state !== 'answered' || pet.chosen !== 0 || pet.undoable) return false
    // Verify via Scroll that an owner actually answered this petition when logged.
    const events = core.scroll.query({ type: 'petition.answered', limit: 200 })
    const match = events.find((e) => e.data?.id === petId)
    if (match) {
      const recordedRole = typeof match.data?.actorRole === 'string' ? match.data.actorRole : undefined
      if (recordedRole ? recordedRole !== 'owner' : !isOwner(match.actor)) return false
    }
    return true
  }

  function applyDelta(
    deltaId: string,
    actor: Actor,
    opts: { project?: string; petition?: string } = {},
  ): AppliedDeltaResult {
    if (actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
    if (actor.kind === 'external') throw new ToolError('External trust cannot apply spec deltas.', 403)

    const { row, delta } = resolveDeltaLocation(deltaId, opts.project)

    // Re-read authoritative delta file from disk before applying.
    const activePath = safeJoin(deltasDir(row.path), `${delta.id}.md`)
    const archPath = safeJoin(archiveDir(row.path), `${delta.id}.md`)
    const diskDelta = existsSync(activePath)
      ? parseDeltaFile(readFileSync(activePath, 'utf8'), row.id, delta.id, `.project/specs/deltas/${delta.id}.md`, false)
      : existsSync(archPath)
        ? parseDeltaFile(
            readFileSync(archPath, 'utf8'),
            row.id,
            delta.id,
            `.project/specs/deltas/archive/${delta.id}.md`,
            true,
          )
        : null

    if (!diskDelta) {
      throw new ToolError(`Spec delta file missing on disk: ${delta.id}`, 404)
    }
    if (diskDelta.state !== 'proposed') {
      throw new ToolError(`Spec delta ${diskDelta.id} is already ${diskDelta.state}`, 409)
    }

    if (!isOwner(actor) && !hasApprovedPetition(diskDelta, opts.petition)) {
      throw new ToolError('Only an owner or an approved Petition may apply a spec delta.', 403)
    }

    const specId = assertSpecSlug(diskDelta.spec)
    const specFilePath = safeJoin(projectDir(row.path), 'specs', `${specId}.md`)
    const next = computeNextSpecFromOps(specId, specFilePath, diskDelta.ops)

    hooks.markSelfWrite(specFilePath)
    const written = writeSpecFile(specFilePath, {
      id: specId,
      title: next.title,
      musts: next.musts,
      body: next.intro,
      renames: next.renames,
      removedIds: next.removedIds,
    })

    const removedIds = written.removed.map((m) => m.id)
    const orphanedNodes = hooks.flagOrphanedRungs(row.id, specId, removedIds)

    const appliedAt = core.now()
    const appliedRel = `.project/specs/deltas/archive/${diskDelta.id}.md`
    const updatedDelta: SpecDelta = {
      ...diskDelta,
      state: 'applied',
      appliedAt,
      file: appliedRel,
      archived: true,
    }

    mkdirSync(archiveDir(row.path), { recursive: true })
    hooks.markSelfWrite(archPath)
    writeFileAtomic(archPath, serializeDeltaFile(updatedDelta))
    if (existsSync(activePath)) {
      hooks.markSelfWrite(activePath)
      try { unlinkSync(activePath) } catch { /* ignore */ }
    }

    const archStat = statSafe(archPath)
    upsertRow(updatedDelta, archStat?.mtimeMs ?? Date.now())
    lastSignatures.delete(row.id)

    // Close open petition if owner applied directly without answering the card.
    if (updatedDelta.petition && core.services.altar?.get && core.services.altar?.withdraw) {
      const pet = core.services.altar.get(updatedDelta.petition)
      if (pet && pet.state === 'open') {
        try {
          core.services.altar.withdraw(updatedDelta.petition, actor)
        } catch {
          // Ignore if already closed.
        }
      }
    }

    hooks.invalidateProject(row.id)
    const detail = hooks.loadProjectDetail(row.id)
    const spec = detail.specs.find((s) => s.id === specId)
    if (!spec) throw new ToolError(`Failed to load updated spec: ${specId}`, 500)

    const removedWithCiters: RemovedMustInfo[] = written.removed.map((m) => {
      const ref = `${specId}#${m.id}`
      const citedBy = detail.plan.filter((n) => n.specs.includes(ref)).map((n) => n.id)
      return { id: m.id, text: m.text, ref, citedBy }
    })

    core.scroll.append({
      type: 'spec.changed',
      actor,
      project: row.id,
      summary: updatedDelta.summary,
      data: {
        spec: specId,
        delta: updatedDelta.id,
        file: `.project/specs/${specId}.md`,
        deltaFile: appliedRel,
        ops: updatedDelta.ops.map((o) => o.op),
        added: written.added.map((m) => m.id),
        changed: written.changed.map((m) => m.id),
        removed: removedWithCiters.map((r) => r.id),
        orphanedNodes,
        ...(updatedDelta.petition ? { petition: updatedDelta.petition } : {}),
      },
    })

    return {
      delta: updatedDelta,
      spec,
      removed: removedWithCiters,
      orphanedNodes,
    }
  }

  function rejectDelta(
    deltaId: string,
    actor: Actor,
    opts: { project?: string; reason?: string } = {},
  ): SpecDelta {
    if (actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
    if (actor.kind === 'external') throw new ToolError('External trust cannot reject spec deltas.', 403)
    if (!isOwner(actor)) {
      throw new ToolError('Only an owner may reject a spec delta.', 403)
    }

    const { row, delta } = resolveDeltaLocation(deltaId, opts.project)
    const activePath = safeJoin(deltasDir(row.path), `${delta.id}.md`)
    if (!existsSync(activePath)) {
      throw new ToolError(`Spec delta ${delta.id} is already ${delta.state}`, 409)
    }
    const diskDelta = parseDeltaFile(
      readFileSync(activePath, 'utf8'),
      row.id,
      delta.id,
      `.project/specs/deltas/${delta.id}.md`,
      false,
    )
    if (diskDelta.state !== 'proposed') {
      throw new ToolError(`Spec delta ${diskDelta.id} is already ${diskDelta.state}`, 409)
    }

    const rejectedAt = core.now()
    const rejectReason = opts.reason?.trim() || undefined
    const updatedDelta: SpecDelta = {
      ...diskDelta,
      state: 'rejected',
      rejectedAt,
      ...(rejectReason ? { rejectReason } : {}),
    }

    hooks.markSelfWrite(activePath)
    writeFileAtomic(activePath, serializeDeltaFile(updatedDelta))
    const st = statSafe(activePath)
    upsertRow(updatedDelta, st?.mtimeMs ?? Date.now())
    lastSignatures.delete(row.id)

    if (updatedDelta.petition && core.services.altar?.get && core.services.altar?.withdraw) {
      const pet = core.services.altar.get(updatedDelta.petition)
      if (pet && pet.state === 'open') {
        try {
          core.services.altar.withdraw(updatedDelta.petition, actor)
        } catch {
          // Ignore if already closed.
        }
      }
    }

    core.scroll.append({
      type: 'spec.delta.rejected',
      actor,
      project: row.id,
      summary: rejectReason
        ? `Rejected spec delta ${updatedDelta.id} for ${updatedDelta.spec}: ${rejectReason}`
        : `Rejected spec delta ${updatedDelta.id} for ${updatedDelta.spec}.`,
      data: {
        spec: updatedDelta.spec,
        delta: updatedDelta.id,
        file: updatedDelta.file,
        ...(rejectReason ? { reason: rejectReason } : {}),
        ...(updatedDelta.petition ? { petition: updatedDelta.petition } : {}),
      },
    })

    return updatedDelta
  }

  // Listen for owner answers to spec-delta Petitions on the Altar.
  const offPetition = core.scroll.on('petition.answered', (ev: ScrollEvent) => {
    const petId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
    if (!petId) return
    if (!isOwner(ev.actor)) return
    const row = qByPetition.get(petId) as any
    if (!row) return
    const delta = rowToDelta(row)
    if (delta.state !== 'proposed') return
    const chosen = Number(ev.data?.chosen)
    if (chosen === 0) {
      try {
        applyDelta(delta.id, ev.actor, { project: delta.project, petition: petId })
      } catch (err) {
        console.error('[ladder] failed to apply petition-approved spec delta', delta.id, err)
      }
    } else if (chosen === 1) {
      try {
        rejectDelta(delta.id, ev.actor, { project: delta.project, reason: 'Rejected via Petition' })
      } catch (err) {
        console.error('[ladder] failed to reject petition-declined spec delta', delta.id, err)
      }
    }
  })

  const offDismissed = core.scroll.on('petition.dismissed', (ev: ScrollEvent) => {
    const row = typeof ev.data?.id === 'string' ? qByPetition.get(ev.data.id) as any : undefined
    if (!row || !isOwner(ev.actor)) return
    const delta = rowToDelta(row)
    if (delta.state !== 'proposed') return
    try {
      rejectDelta(delta.id, ev.actor, { project: delta.project, reason: typeof ev.data?.reply === 'string' ? ev.data.reply : 'Dismissed' })
    } catch (err) {
      console.error('[ladder] failed to reject a dismissed spec delta', delta.id, err)
    }
  })

  const manager: DeltaManager = {
    propose(project: string, input: ProposeDeltaInput, actor: Actor, ctx?: { errand?: string }): SpecDelta {
      if (actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
      if (actor.kind === 'external') throw new ToolError('External trust cannot propose spec deltas.', 403)

      const row = hooks.getProjectRow(project)
      const specId = assertSpecSlug(input.spec)
      const ops = normalizeOpsInput(input.ops)
      const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : undefined

      // Validate that ops can apply against the current spec right now (fail fast).
      const specFilePath = safeJoin(projectDir(row.path), 'specs', `${specId}.md`)
      computeNextSpecFromOps(specId, specFilePath, ops)

      const at = core.now()
      const datePrefix = at.slice(0, 10)
      const slug = buildDeltaSlug(specId, ops, reason, input.slug)
      const id = allocateDeltaId(row, datePrefix, slug)
      const relFile = `.project/specs/deltas/${id}.md`
      const why = deriveDeltaWhy(reason, ops)
      const summary = summarizeDelta(specId, ops, why || undefined)

      let petitionId: string | undefined
      if (!isOwner(actor) && core.services.altar?.open) {
        const question = `Apply spec delta to ${specId}?`
        const contextLines = [
          `Delta \`${id}\` for spec \`${specId}\` proposed by \`${actor.id}\`.`,
          ...(why ? [`**Why:** ${why}`] : []),
          fenceText('text', formatDeltaOps(ops)),
        ]
        const pet = core.services.altar.open({
          project: row.id,
          errand: ctx?.errand,
          from: actor,
          question,
          context: contextLines.join('\n\n'),
          options: [
            {
              label: 'Apply delta',
              consequence: `Rewrite .project/specs/${specId}.md and archive ${id}`,
            },
            {
              label: 'Reject delta',
              consequence: `Mark ${id} rejected and leave ${specId} unchanged`,
            },
          ],
          recommended: 0,
          undoable: false,
        })
        petitionId = pet.id
      }

      const delta: SpecDelta = {
        id,
        project: row.id,
        spec: specId,
        state: 'proposed',
        by: actor.id,
        at,
        ...(petitionId ? { petition: petitionId } : {}),
        ...(reason ? { reason } : {}),
        why,
        ops,
        summary,
        file: relFile,
        archived: false,
      }

      const filePath = safeJoin(deltasDir(row.path), `${id}.md`)
      mkdirSync(deltasDir(row.path), { recursive: true })
      hooks.markSelfWrite(filePath)
      writeFileAtomic(filePath, serializeDeltaFile(delta))

      const st = statSafe(filePath)
      upsertRow(delta, st?.mtimeMs ?? Date.now())
      lastSignatures.delete(row.id)

      core.scroll.append({
        type: 'spec.delta.proposed',
        actor,
        project: row.id,
        errand: ctx?.errand,
        summary: `Proposed delta ${id} for spec ${specId} (${ops.length} op${ops.length === 1 ? '' : 's'}).`,
        data: {
          spec: specId,
          delta: id,
          file: relFile,
          ops: ops.map((o) => o.op),
          ...(petitionId ? { petition: petitionId } : {}),
        },
      })

      return delta
    },

    apply: applyDelta,
    reject: rejectDelta,

    recordDirectEdit(
      project: string,
      specId: string,
      written: WrittenSpecFile,
      opts: { title: string; intro: string; reason?: string },
      actor?: Actor,
    ): SpecDelta | null {
      const row = hooks.getProjectRow(project)
      const ops: SpecDeltaOp[] = []

      if (!written.previous.existed) {
        ops.push({ op: 'RETITLE', title: opts.title })
        if (opts.intro.trim()) ops.push({ op: 'WHY', text: opts.intro.trim() })
      } else {
        if (written.retitled) ops.push({ op: 'RETITLE', title: written.retitled.to })
        if (written.whyChanged && written.whyChanged.to.trim()) {
          ops.push({ op: 'WHY', text: written.whyChanged.to.trim() })
        }
      }

      for (const c of written.changed) {
        ops.push({ op: 'CHANGE', id: c.id, text: c.text })
      }
      for (const a of written.added) {
        ops.push({ op: 'ADD', text: a.text })
      }
      for (const r of written.removed) {
        ops.push({
          op: 'REMOVE',
          id: r.id,
          reason: opts.reason?.trim() || 'Removed in direct edit',
        })
      }

      if (ops.length === 0) return null

      const ts = core.now()
      const datePrefix = ts.slice(0, 10)
      const reason =
        opts.reason?.trim() || (written.previous.existed ? 'Direct edit' : 'Initial spec')
      const slug = buildDeltaSlug(specId, ops, written.previous.existed ? 'direct-edit' : 'initial')
      const id = allocateDeltaId(row, datePrefix, slug)
      const relFile = `.project/specs/deltas/archive/${id}.md`
      const why = deriveDeltaWhy(reason, ops)
      const summary = summarizeDelta(specId, ops, why || undefined)

      const delta: SpecDelta = {
        id,
        project: row.id,
        spec: specId,
        state: 'applied',
        by: actor?.id ?? 'system',
        at: ts,
        appliedAt: ts,
        reason,
        why,
        direct: true,
        ops,
        summary,
        file: relFile,
        archived: true,
      }

      const archPath = safeJoin(archiveDir(row.path), `${id}.md`)
      mkdirSync(archiveDir(row.path), { recursive: true })
      hooks.markSelfWrite(archPath)
      writeFileAtomic(archPath, serializeDeltaFile(delta))

      const st = statSafe(archPath)
      upsertRow(delta, st?.mtimeMs ?? Date.now())
      lastSignatures.delete(row.id)
      return delta
    },

    list(project: string, specId?: string, state?: SpecDeltaState): SpecDelta[] {
      const row = hooks.getProjectRow(project)
      if (specId !== undefined) assertSpecSlug(specId)
      if (state !== undefined && !VALID_STATES.has(state)) {
        throw new ToolError(`Invalid delta state: ${state}`, 400)
      }
      ensureFresh(row)
      const where = ['project = ?']
      const args: string[] = [row.id]
      if (specId !== undefined) {
        where.push('spec = ?')
        args.push(specId)
      }
      if (state !== undefined) {
        where.push('state = ?')
        args.push(state)
      }
      const rows = core.db
        .prepare(`SELECT * FROM ladder_spec_deltas WHERE ${where.join(' AND ')}`)
        .all(...args) as any[]
      return rows.map(rowToDelta).sort(compareDeltasNewestFirst)
    },

    history(project: string, specId: string): SpecHistoryEntry[] {
      const applied = manager.list(project, assertSpecSlug(specId), 'applied')
      return applied.map(toHistoryEntry)
    },

    get(project: string, deltaId: string): SpecDelta | null {
      const row = hooks.getProjectRow(project)
      assertSafeId(deltaId, 'delta id')
      ensureFresh(row)
      const r = qByProjectAndId.get(row.id, deltaId)
      return r ? rowToDelta(r) : null
    },

    rescan(project?: string): SpecDelta[] {
      if (project !== undefined) {
        const row = hooks.getProjectRow(project)
        return rescanProjectRow(row)
      }
      const all: SpecDelta[] = []
      for (const row of hooks.listProjectRows()) {
        all.push(...rescanProjectRow(row))
      }
      return all.sort(compareDeltasNewestFirst)
    },

    invalidateSignature(project: string): void {
      lastSignatures.delete(project)
    },

    dispose(): void {
      offPetition()
      offDismissed()
      lastSignatures.clear()
    },
  }

  return manager
}
