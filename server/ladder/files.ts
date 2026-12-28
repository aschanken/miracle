import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import YAML from 'yaml'
import type { Decision, Dispensation, LedgerLine, NodeStatus, PlanNode } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { assertSafeId, projectDir, safeJoin, slugify, writeFileAtomic } from './paths.ts'
import type { RawSpec } from './tree.ts'
import { applyStepFields, readStepFields, type StepFieldPatch } from './steps.ts'

export const VALID_DISPENSATIONS = new Set<Dispensation>(['ask_first', 'act_then_tell', 'vigil'])
export const VALID_STATUSES = new Set<NodeStatus>(['todo', 'ready', 'working', 'blocked', 'review_ready', 'done'])
export const VALID_LANES = new Set<PlanNode['lane']>(['agent', 'research', 'you'])
export const VALID_SIZES = new Set<'s' | 'm' | 'l'>(['s', 'm', 'l'])

export interface ProjectConfig {
  id: string
  name: string
  status: string
  goals: string[]
  dispensation: Dispensation
  plugins: string[]
  members: string[]
  area?: string
  budget?: number
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const EMPTY_FM_RE = /^---\r?\n---(?:\r?\n|$)/
const HEADING_RE = /^(#\s+)(.+?)\s*$/m
const MUST_LINE_RE = /^\s*-\s+\*\*([A-Za-z0-9_-]+)\*\*\s+(.+?)\s*$/
const SPEC_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const S_NUM_RE = /^S-(\d+)$/
const LEDGER_LINE_RE = /^\s*-\s+(\S+)\s+(?:\[([^\]]+)\]\s+)?(.+?)\s*$/

/** Split YAML frontmatter from the remaining markdown content verbatim. */
export function splitFrontmatter(raw: string): { hasFm: boolean; yamlText: string; content: string } {
  const m = raw.match(FM_RE)
  if (m) return { hasFm: true, yamlText: m[1], content: raw.slice(m[0].length) }
  const em = raw.match(EMPTY_FM_RE)
  if (em) return { hasFm: true, yamlText: '', content: raw.slice(em[0].length) }
  return { hasFm: false, yamlText: '', content: raw }
}

/** Read a scalar field from a YAML Document preserving raw string form (e.g. `1.10`). */
function readDocString(doc: YAML.Document.Parsed, key: string): string | undefined {
  const node = doc.get(key, true)
  if (node == null) return undefined
  if (YAML.isScalar(node)) {
    if (node.value == null) return undefined
    if (typeof node.value === 'string') return node.value
    if (typeof node.source === 'string' && node.source.length > 0) return node.source
    return String(node.value)
  }
  return String(node)
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((x) => x != null && String(x).trim() !== '').map((x) => String(x))
}

function splitTitleAndBody(content: string, fallbackTitle: string): { title: string; body: string } {
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() === '') continue
    const m = line.match(/^#\s+(.+?)\s*$/)
    if (m) {
      let restLines = lines.slice(i + 1)
      if (restLines.length > 0 && restLines[0] === '') restLines = restLines.slice(1)
      return { title: m[1].trim(), body: restLines.join('\n') }
    }
    break
  }
  return { title: fallbackTitle, body: content.replace(/^\r?\n/, '') }
}

/** Parse a `project.yaml` file. */
export function parseProjectYaml(raw: string, fallbackId: string, fallbackName: string): ProjectConfig {
  const doc = YAML.parseDocument(raw)
  const obj = (doc.toJSON() ?? {}) as Record<string, unknown>
  const id = readDocString(doc, 'id') || fallbackId
  const name = (typeof obj.name === 'string' && obj.name.trim()) ? obj.name.trim() : fallbackName
  const status = (typeof obj.status === 'string' && obj.status.trim()) ? obj.status.trim() : 'active'
  const goals = readStringArray(obj.goals)
  const plugins = readStringArray(obj.plugins)
  const members = readStringArray(obj.members).map((m) => m.trim().toLowerCase()).filter(Boolean)
  const rawDisp = typeof obj.dispensation === 'string' ? obj.dispensation : 'ask_first'
  const dispensation: Dispensation = VALID_DISPENSATIONS.has(rawDisp as Dispensation)
    ? (rawDisp as Dispensation)
    : 'ask_first'
  const area = typeof obj.area === 'string' && obj.area.trim() ? obj.area.trim() : undefined
  const budget = typeof obj.budget === 'number' && Number.isFinite(obj.budget) && obj.budget >= 0 ? obj.budget : undefined
  return {
    id, name, status, goals, dispensation, plugins, members,
    ...(area ? { area } : {}),
    ...(budget !== undefined ? { budget } : {}),
  }
}

/** Update fields in `project.yaml` while preserving unknown keys and comments. */
export function updateProjectYamlFile(
  filePath: string,
  patch: Partial<{
    name: string
    status: string
    goals: string[]
    dispensation: Dispensation
    plugins: string[]
    members: string[]
    area: string | null
    budget: number | null
  }>,
): void {
  const raw = existsSync(filePath) ? readFileSync(filePath, 'utf8') : ''
  const doc = YAML.parseDocument(raw || '{}\n')
  if (patch.name !== undefined) doc.set('name', patch.name)
  if (patch.status !== undefined) doc.set('status', patch.status)
  if (patch.goals !== undefined) doc.set('goals', patch.goals)
  if (patch.dispensation !== undefined) doc.set('dispensation', patch.dispensation)
  if (patch.plugins !== undefined) doc.set('plugins', patch.plugins)
  if (patch.members !== undefined) {
    if (patch.members.length > 0) doc.set('members', patch.members)
    else doc.delete('members')
  }
  if (patch.area !== undefined) {
    if (patch.area === null || patch.area === '') doc.delete('area')
    else doc.set('area', patch.area)
  }
  if (patch.budget !== undefined) {
    if (patch.budget === null) doc.delete('budget')
    else doc.set('budget', patch.budget)
  }
  writeFileAtomic(filePath, doc.toString())
}

export type LadderPlanNode = PlanNode & {
  orphan?: boolean
  orphanedSpecs?: string[]
}

export type StoredNodeStatus = NodeStatus | 'merged'

export interface MergedPlanNode extends Omit<PlanNode, 'status'> {
  status: 'merged'
  mergedInto: string
  mergedAt?: string
  orphan?: boolean
  orphanedSpecs?: string[]
}

export type AnyPlanNode = LadderPlanNode | MergedPlanNode

export function isMergedNode(node: AnyPlanNode): node is MergedPlanNode {
  return node.status === 'merged' || 'mergedInto' in node
}

/** Parse a single `plan/<id>.md` file into a `PlanNode` or `MergedPlanNode`. */
export function parsePlanNode(raw: string, fileId: string): AnyPlanNode {
  const { yamlText, content } = splitFrontmatter(raw)
  const doc = YAML.parseDocument(yamlText || '{}')
  const obj = (doc.toJSON() ?? {}) as Record<string, unknown>

  const id = readDocString(doc, 'id') || fileId
  const parent = readDocString(doc, 'parent') || undefined
  const after = readDocString(doc, 'after') || undefined
  const rawStatus = readDocString(doc, 'status') ?? 'todo'
  const mergedInto = readDocString(doc, 'merged_into') || undefined
  const mergedAt = readDocString(doc, 'merged_at') || undefined
  const isMerged = rawStatus === 'merged' || Boolean(mergedInto)
  const status: NodeStatus = VALID_STATUSES.has(rawStatus as NodeStatus) ? (rawStatus as NodeStatus) : 'todo'
  const rawSize = readDocString(doc, 'size')
  const size = rawSize && VALID_SIZES.has(rawSize as 's' | 'm' | 'l') ? (rawSize as 's' | 'm' | 'l') : undefined
  const rawLane = readDocString(doc, 'lane') ?? 'agent'
  const lane: PlanNode['lane'] = VALID_LANES.has(rawLane as PlanNode['lane'])
    ? (rawLane as PlanNode['lane'])
    : 'agent'
  const worker = readDocString(doc, 'worker') || undefined
  const outcome = typeof obj.outcome === 'string' ? obj.outcome : (readDocString(doc, 'outcome') ?? '')
  const done_when = readDocString(doc, 'done_when') || undefined
  const specs = readStringArray(obj.specs)
  const errand = readDocString(doc, 'errand') || undefined
  const orphanedSpecs = readStringArray(obj.orphaned_specs)
  const orphan = obj.orphan === true || orphanedSpecs.length > 0

  const { title, body } = splitTitleAndBody(content, id)

  if (isMerged) {
    const merged: MergedPlanNode = {
      id,
      title,
      status: 'merged',
      mergedInto: mergedInto ?? '',
      lane,
      outcome,
      specs,
      body,
    }
    if (mergedAt) merged.mergedAt = mergedAt
    if (parent) merged.parent = parent
    if (after) merged.after = after
    if (size) merged.size = size
    if (worker) merged.worker = worker
    if (done_when) merged.done_when = done_when
    if (errand) merged.errand = errand
    readStepFields(obj, merged as unknown as PlanNode)
    return merged
  }

  const node: LadderPlanNode = {
    id,
    title,
    status,
    lane,
    outcome,
    specs,
    body,
  }
  if (parent) node.parent = parent
  if (after) node.after = after
  if (size) node.size = size
  if (worker) node.worker = worker
  if (done_when) node.done_when = done_when
  if (errand) node.errand = errand
  if (orphan) node.orphan = true
  if (orphanedSpecs.length > 0) node.orphanedSpecs = orphanedSpecs
  readGoalFields(obj, node)
  readStepFields(obj, node)
  return node
}

const KINDS = new Set(['code', 'hands', 'think', 'look'])
/** What a task in a goal's tree adds to a plan node (docs/briefs/goals.md). */
function readGoalFields(obj: Record<string, unknown>, node: PlanNode): void {
  const text = (v: unknown) => (v == null || typeof v === 'object' ? '' : String(v).trim())
  const needs = [...new Set([...(node.after ? [node.after] : []), ...readStringArray(obj.needs).map((n) => n.trim())])].filter((n) => n !== node.id)
  if (needs.length) node.needs = needs
  if (KINDS.has(text(obj.kind))) node.kind = text(obj.kind) as PlanNode['kind']
  if (obj.guess === true) node.guess = true
  if (text(obj.question)) node.question = text(obj.question)
  if (Array.isArray(obj.options)) {
    const options = obj.options.map((o: any) => (o && typeof o === 'object' ? { label: text(o.label), ...(text(o.why) ? { why: text(o.why) } : {}) } : { label: text(o) })).filter((o) => o.label)
    if (options.length) node.options = options
  }
  if (text(obj.answer)) node.answer = text(obj.answer)
  if (obj.look_in === 'project' || obj.look_in === 'world') node.lookIn = obj.look_in
  if (text(obj.trouble)) node.trouble = text(obj.trouble)
}

export interface GoalFieldPatch {
  /** ids are quoted, since YAML would read 7.10 as a number */
  needs?: string[] | null
  kind?: PlanNode['kind'] | null
  guess?: boolean | null
  question?: string | null
  options?: { label: string; why?: string }[] | null
  answer?: string | null
  look_in?: PlanNode['lookIn'] | null
  trouble?: string | null
}
function applyGoalFields(doc: YAML.Document, patch: GoalFieldPatch): void {
  for (const key of ['needs', 'kind', 'guess', 'question', 'options', 'answer', 'look_in', 'trouble'] as const) {
    const v = patch[key]
    if (v === undefined) continue
    if (v === null || v === false || v === '' || (Array.isArray(v) && !v.length)) doc.delete(key)
    else doc.set(key, doc.createNode(v))
  }
}

/** Write a newly created plan node file atomically. */
export function writeNewPlanNodeFile(filePath: string, node: PlanNode): void {
  const fm: Record<string, unknown> = { id: String(node.id) }
  if (node.parent) fm.parent = String(node.parent)
  if (node.after) fm.after = String(node.after)
  fm.status = node.status
  if (node.size) fm.size = node.size
  fm.lane = node.lane
  if (node.worker) fm.worker = node.worker
  fm.outcome = node.outcome
  if (node.done_when) fm.done_when = node.done_when
  fm.specs = node.specs
  if (node.errand) fm.errand = node.errand
  if (node.due) fm.due = node.due
  if (node.waitingOn) fm.waiting_on = node.waitingOn
  if (node.checkBack) fm.check_back = node.checkBack
  if (node.cost !== undefined) fm.cost = node.cost
  if (node.spent !== undefined) fm.spent = node.spent
  if (node.hours !== undefined) fm.hours = node.hours
  if (node.hoursDone !== undefined) fm.hours_done = node.hoursDone
  if (node.proof?.length) fm.proof = node.proof
  if (node.files?.length) fm.files = node.files
  if (node.doneAt) fm.done_at = node.doneAt
  const needs = (node.needs ?? []).filter((n) => n !== node.after)
  if (needs.length) fm.needs = needs.map(String)
  if (node.kind) fm.kind = node.kind
  if (node.guess) fm.guess = true
  if (node.question) fm.question = node.question
  if (node.options?.length) fm.options = node.options
  if (node.answer) fm.answer = node.answer
  if (node.lookIn) fm.look_in = node.lookIn

  const yamlStr = YAML.stringify(fm).trimEnd()
  const bodyPart = node.body.length > 0 ? `\n${node.body}` : ''
  const out = `---\n${yamlStr}\n---\n\n# ${node.title}\n${bodyPart}`
  writeFileAtomic(filePath, out)
}

export interface PlanNodePatch extends StepFieldPatch, GoalFieldPatch {
  parent?: string | null
  after?: string | null
  title?: string
  status?: NodeStatus
  size?: 's' | 'm' | 'l' | null
  lane?: PlanNode['lane']
  worker?: string | null
  outcome?: string
  done_when?: string | null
  specs?: string[]
  errand?: string | null
  orphan?: boolean | null
  orphaned_specs?: string[] | null
  body?: string
}

/**
 * Patch an existing `plan/<id>.md` file atomically while preserving unknown
 * frontmatter keys, comments, and untouched body/title text byte-for-byte.
 */
export function updatePlanNodeFile(filePath: string, fileId: string, patch: PlanNodePatch): void {
  const raw = readFileSync(filePath, 'utf8')
  const { yamlText, content } = splitFrontmatter(raw)
  const doc = YAML.parseDocument(yamlText || '{}')

  const setOpt = (key: string, val: string | null | undefined) => {
    if (val === undefined) return
    if (val === null || val === '') doc.delete(key)
    else doc.set(key, String(val))
  }

  setOpt('parent', patch.parent)
  setOpt('after', patch.after)
  if (patch.status !== undefined) doc.set('status', patch.status)
  setOpt('size', patch.size)
  if (patch.lane !== undefined) doc.set('lane', patch.lane)
  setOpt('worker', patch.worker)
  if (patch.outcome !== undefined) doc.set('outcome', patch.outcome)
  setOpt('done_when', patch.done_when)
  if (patch.specs !== undefined) doc.set('specs', patch.specs)
  setOpt('errand', patch.errand)
  if (patch.orphan !== undefined) {
    if (patch.orphan === true) doc.set('orphan', true)
    else doc.delete('orphan')
  }
  if (patch.orphaned_specs !== undefined) {
    if (patch.orphaned_specs === null || patch.orphaned_specs.length === 0) doc.delete('orphaned_specs')
    else doc.set('orphaned_specs', patch.orphaned_specs)
  }
  applyStepFields(doc, {
    due: patch.due,
    check_back: patch.check_back,
    waiting_on: patch.waiting_on,
    done_at: patch.done_at,
    cost: patch.cost,
    spent: patch.spent,
    hours: patch.hours,
    hours_done: patch.hours_done,
    proof: patch.proof,
    files: patch.files,
  })
  applyGoalFields(doc, patch)

  let nextContent = content
  if (patch.body !== undefined) {
    const existing = splitTitleAndBody(content, fileId)
    const title = patch.title ?? existing.title
    const bodyPart = patch.body.length > 0 ? `\n${patch.body}` : ''
    nextContent = `\n# ${title}\n${bodyPart}`
  } else if (patch.title !== undefined) {
    if (HEADING_RE.test(content)) {
      nextContent = content.replace(HEADING_RE, (_m, prefix: string) => `${prefix}${patch.title}`)
    } else {
      nextContent = `\n# ${patch.title}\n\n${content}`
    }
  }

  const yamlOut = doc.toString().trimEnd()
  const out = `---\n${yamlOut}\n---\n${nextContent}`
  writeFileAtomic(filePath, out)
}

/**
 * Mark an existing `plan/<id>.md` file as merged into `mergedInto` while preserving
 * its original title, body, comments, and frontmatter for history.
 */
export function markPlanNodeMergedFile(filePath: string, mergedInto: string, mergedAt: string): void {
  const raw = readFileSync(filePath, 'utf8')
  const { yamlText, content } = splitFrontmatter(raw)
  const doc = YAML.parseDocument(yamlText || '{}')
  doc.set('status', 'merged')
  doc.set('merged_into', String(mergedInto))
  doc.set('merged_at', mergedAt)
  const yamlOut = doc.toString().trimEnd()
  const out = `---\n${yamlOut}\n---\n${content}`
  writeFileAtomic(filePath, out)
}

/** Parse a `specs/<id>.md` file into title, must lines, and body. */
export function parseSpecFile(raw: string, specId: string): RawSpec {
  const { yamlText, content } = splitFrontmatter(raw)
  const doc = YAML.parseDocument(yamlText || '{}')
  const headingMatch = content.match(HEADING_RE)
  const title = readDocString(doc, 'title') || headingMatch?.[2]?.trim() || specId

  const musts: { id: string; text: string }[] = []
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(MUST_LINE_RE)
    if (m) musts.push({ id: m[1], text: m[2].trim() })
  }
  return { id: specId, title, musts, body: content.replace(/^\r?\n/, '') }
}

/** Extract the introductory "why" prose from a parsed spec markdown body. */
export function extractSpecIntro(content: string): string {
  const lines = content.split(/\r?\n/)
  let sawHeading = false
  const kept: string[] = []
  for (const line of lines) {
    if (!sawHeading && line.trim() !== '') {
      sawHeading = true
      if (/^#\s+/.test(line)) continue
    }
    if (/^##\s+Requirements\s*$/i.test(line)) continue
    if (MUST_LINE_RE.test(line)) continue
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Validate that a spec id is a lowercase hyphen-separated slug. */
export function assertSpecSlug(value: unknown): string {
  const id = assertSafeId(value, 'spec id')
  if (!SPEC_SLUG_RE.test(id)) {
    throw new ToolError(`Spec id must be a lowercase slug (e.g. auth, user-flow): ${id}`, 400)
  }
  return id
}

export interface WriteSpecInput {
  id: string
  title: string
  musts: string[]
  body?: string
  renames?: Record<string, string>
  removedIds?: string[]
  reason?: string
}

export interface WrittenSpecFile {
  musts: { id: string; text: string }[]
  removed: { id: string; text: string }[]
  added: { id: string; text: string }[]
  changed: { id: string; from: string; text: string }[]
  retitled: { from: string; to: string } | null
  whyChanged: { from: string; to: string } | null
  previous: {
    existed: boolean
    title: string
    intro: string
    musts: { id: string; text: string }[]
  }
}

/**
 * Create or replace `specs/<id>.md` in the exact format `parseSpecFile` reads.
 * Unchanged must text keeps its existing `S-n` number; explicit `renames`
 * preserve the renamed must's `S-n` number; new musts get the next unused
 * number (never reusing a removed trailing number); removed musts are returned
 * so citing plan nodes can be flagged or fixed.
 */
export function writeSpecFile(filePath: string, input: WriteSpecInput): WrittenSpecFile {
  if (typeof input.title !== 'string' || !input.title.trim()) {
    throw new ToolError('title is required', 400)
  }
  if (!Array.isArray(input.musts)) {
    throw new ToolError('musts must be an array of strings', 400)
  }
  if (input.body !== undefined && typeof input.body !== 'string') {
    throw new ToolError('body must be a string', 400)
  }
  if (
    input.renames !== undefined &&
    (typeof input.renames !== 'object' || input.renames === null || Array.isArray(input.renames))
  ) {
    throw new ToolError('renames must be an object mapping S-n ids to new text', 400)
  }

  const title = input.title.trim()
  const cleanedMusts = input.musts.map((m, idx) => {
    if (typeof m !== 'string') throw new ToolError(`musts[${idx}] must be a string`, 400)
    const text = m.replace(/\r?\n/g, ' ').trim()
    if (!text) throw new ToolError(`musts[${idx}] must be a non-empty string`, 400)
    return text
  })

  let doc = YAML.parseDocument('{}\n')
  const existingMusts: { id: string; text: string }[] = []
  let existed = false
  let prevTitle = ''
  let prevIntro = ''

  if (existsSync(filePath)) {
    existed = true
    const existingRaw = readFileSync(filePath, 'utf8')
    const { yamlText } = splitFrontmatter(existingRaw)
    if (yamlText.trim()) doc = YAML.parseDocument(yamlText)
    const parsed = parseSpecFile(existingRaw, input.id)
    prevTitle = parsed.title
    prevIntro = extractSpecIntro(parsed.body)
    existingMusts.push(...parsed.musts)
  }

  const existingById = new Map<string, string>(existingMusts.map((m) => [m.id, m.text]))
  const renameById = new Map<string, string>()
  const renamedTargets = new Map<string, string[]>()

  if (input.renames) {
    for (const [rawId, rawText] of Object.entries(input.renames)) {
      const id = rawId.trim()
      if (!existingById.has(id)) {
        throw new ToolError(`Cannot rename unknown must: ${id}`, 400)
      }
      if (typeof rawText !== 'string') {
        throw new ToolError(`renames["${id}"] must be a string`, 400)
      }
      const text = rawText.replace(/\r?\n/g, ' ').trim()
      if (!text) {
        throw new ToolError(`renames["${id}"] must be a non-empty string`, 400)
      }
      renameById.set(id, text)
      let queue = renamedTargets.get(text)
      if (!queue) {
        queue = []
        renamedTargets.set(text, queue)
      }
      queue.push(id)
    }
  }

  const availableByText = new Map<string, string[]>()
  const explicitlyRemoved = new Set(input.removedIds ?? [])
  const prevLastS = Number(doc.get('last_s') ?? 0)
  let maxNum = Number.isInteger(prevLastS) && prevLastS > 0 ? prevLastS : 0
  for (const m of existingMusts) {
    const match = m.id.match(S_NUM_RE)
    if (match) {
      const n = Number(match[1])
      if (n > maxNum) maxNum = n
    }
    if (renameById.has(m.id) || explicitlyRemoved.has(m.id)) continue
    let queue = availableByText.get(m.text)
    if (!queue) {
      queue = []
      availableByText.set(m.text, queue)
    }
    queue.push(m.id)
  }

  const keptIds = new Set<string>()
  const assigned: { id: string; text: string }[] = []
  const added: { id: string; text: string }[] = []
  const changed: { id: string; from: string; text: string }[] = []

  for (const text of cleanedMusts) {
    const renamedQueue = renamedTargets.get(text)
    if (renamedQueue && renamedQueue.length > 0) {
      const id = renamedQueue.shift()!
      keptIds.add(id)
      assigned.push({ id, text })
      const prevText = existingById.get(id)!
      if (prevText !== text) {
        changed.push({ id, from: prevText, text })
      }
      continue
    }
    const queue = availableByText.get(text)
    if (queue && queue.length > 0) {
      const id = queue.shift()!
      keptIds.add(id)
      assigned.push({ id, text })
    } else {
      maxNum++
      const id = `S-${maxNum}`
      assigned.push({ id, text })
      added.push({ id, text })
    }
  }

  const removed = existingMusts.filter((m) => !keptIds.has(m.id))

  let maxAssignedNum = 0
  for (const m of assigned) {
    const match = m.id.match(S_NUM_RE)
    if (match) {
      const n = Number(match[1])
      if (n > maxAssignedNum) maxAssignedNum = n
    }
  }
  if (maxNum > maxAssignedNum) {
    doc.set('last_s', maxNum)
  } else if (doc.has('last_s')) {
    doc.delete('last_s')
  }

  doc.set('title', title)
  const yamlOut = doc.toString().trimEnd()
  const bodyText = typeof input.body === 'string' ? input.body.trim() : ''

  const sections: string[] = [`# ${title}`]
  if (bodyText) sections.push(bodyText)
  if (assigned.length > 0) {
    sections.push(`## Requirements\n\n${assigned.map((m) => `- **${m.id}** ${m.text}`).join('\n')}`)
  } else {
    sections.push('## Requirements')
  }

  const out = `---\n${yamlOut}\n---\n\n${sections.join('\n\n')}\n`
  writeFileAtomic(filePath, out)
  return {
    musts: assigned,
    removed,
    added,
    changed,
    retitled: existed && prevTitle !== title ? { from: prevTitle, to: title } : null,
    whyChanged: existed && prevIntro !== bodyText ? { from: prevIntro, to: bodyText } : null,
    previous: {
      existed,
      title: prevTitle,
      intro: prevIntro,
      musts: existingMusts,
    },
  }
}

const BRIEF_HISTORY_LIMIT = 20

/**
 * Replace `.project/BRIEF.md` atomically, archiving any previous text under
 * `.project/.history/BRIEF-<ts>.md` and retaining the last 20 snapshots.
 */
export function writeBriefFile(
  pDir: string,
  body: string,
  onBeforeWrite?: (absPath: string) => void,
): { history?: string } {
  if (typeof body !== 'string') throw new ToolError('body must be a string', 400)
  const briefPath = safeJoin(pDir, 'BRIEF.md')
  let history: string | undefined

  if (existsSync(briefPath)) {
    const prev = readFileSync(briefPath, 'utf8')
    if (prev !== body) {
      const histDir = safeJoin(pDir, '.history')
      mkdirSync(histDir, { recursive: true })
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      let histName = `BRIEF-${ts}.md`
      let histPath = safeJoin(histDir, histName)
      let seq = 0
      while (existsSync(histPath)) {
        seq++
        histName = `BRIEF-${ts}-${String(seq).padStart(3, '0')}.md`
        histPath = safeJoin(histDir, histName)
      }
      onBeforeWrite?.(histPath)
      writeFileAtomic(histPath, prev)
      history = `.project/.history/${histName}`

      const snapshots = readdirSync(histDir)
        .filter((f) => /^BRIEF-.*\.md$/.test(f) && !f.includes('.tmp.'))
        .sort((a, b) => {
          const sa = a.slice(0, -3)
          const sb = b.slice(0, -3)
          return sa < sb ? -1 : sa > sb ? 1 : 0
        })
      if (snapshots.length > BRIEF_HISTORY_LIMIT) {
        for (const old of snapshots.slice(0, snapshots.length - BRIEF_HISTORY_LIMIT)) {
          const oldPath = safeJoin(histDir, old)
          onBeforeWrite?.(oldPath)
          try { unlinkSync(oldPath) } catch { /* ignore */ }
        }
      }
    }
  }

  onBeforeWrite?.(briefPath)
  writeFileAtomic(briefPath, body)
  return { history }
}

/** Parse `LEDGER.md` into `LedgerLine[]`. */
export function parseLedger(raw: string): LedgerLine[] {
  const out: LedgerLine[] = []
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(LEDGER_LINE_RE)
    if (!m) continue
    const entry: LedgerLine = { ts: m[1], text: m[3].trim() }
    if (m[2]) entry.node = m[2].trim()
    out.push(entry)
  }
  return out
}

/** Append one entry to `LEDGER.md` atomically and return the parsed `LedgerLine`. */
export function appendLedgerFile(
  filePath: string,
  line: string | { ts?: string; node?: string; text: string },
  defaultTs: string,
): LedgerLine {
  let formatted: string
  let entry: LedgerLine

  if (typeof line === 'string') {
    const trimmed = line.trim()
    const parsed = trimmed.match(LEDGER_LINE_RE)
    if (parsed) {
      formatted = trimmed
      entry = { ts: parsed[1], text: parsed[3].trim(), ...(parsed[2] ? { node: parsed[2].trim() } : {}) }
    } else {
      const text = trimmed.replace(/^-\s+/, '')
      formatted = `- ${defaultTs} ${text}`
      entry = { ts: defaultTs, text }
    }
  } else {
    const ts = line.ts ?? defaultTs
    const text = line.text.trim()
    formatted = line.node ? `- ${ts} [${line.node}] ${text}` : `- ${ts} ${text}`
    entry = { ts, text, ...(line.node ? { node: line.node } : {}) }
  }

  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '# Ledger\n\n'
  const sep = prev.length === 0 || prev.endsWith('\n') ? '' : '\n'
  writeFileAtomic(filePath, `${prev}${sep}${formatted}\n`)
  return entry
}

/** Parse `decisions.md` into `Decision[]`. */
export function parseDecisions(raw: string): Decision[] {
  const sections = raw.split(/^##\s+/m).slice(1)
  const out: Decision[] = []

  for (const sec of sections) {
    const lines = sec.split(/\r?\n/)
    const ts = lines[0]?.trim()
    if (!ts) continue

    let question = ''
    let answer = ''
    let petition: string | undefined
    let mode: 'q' | 'a' | null = null

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      const qm = line.match(/^\*\*Q:\*\*\s*(.*)$/)
      if (qm) {
        question = qm[1].trim()
        mode = 'q'
        continue
      }
      const am = line.match(/^\*\*A:\*\*\s*(.*)$/)
      if (am) {
        answer = am[1].trim()
        mode = 'a'
        continue
      }
      const pm = line.match(/^(?:\*\*Petition:\*\*|petition:)\s*(.+)$/i)
      if (pm) {
        petition = pm[1].trim()
        mode = null
        continue
      }
      if (line.trim() === '') {
        mode = null
        continue
      }
      if (mode === 'q') question = question ? `${question}\n${line}` : line
      else if (mode === 'a') answer = answer ? `${answer}\n${line}` : line
    }

    if (question || answer) {
      const d: Decision = { ts, question, answer }
      if (petition) d.petition = petition
      out.push(d)
    }
  }
  return out
}

/** Append one answered Petition to `decisions.md` atomically. */
export function appendDecisionFile(
  filePath: string,
  d: { ts?: string; question: string; answer: string; petition?: string },
  defaultTs: string,
): Decision {
  const ts = d.ts ?? defaultTs
  const entry: Decision = {
    ts,
    question: d.question.trim(),
    answer: d.answer.trim(),
    ...(d.petition ? { petition: d.petition.trim() } : {}),
  }

  const lines = [`## ${entry.ts}`, `**Q:** ${entry.question}`, `**A:** ${entry.answer}`]
  if (entry.petition) lines.push(`petition: ${entry.petition}`)
  const block = `${lines.join('\n')}\n`

  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '# Decisions\n'
  const sep = prev.length === 0 ? '' : prev.endsWith('\n\n') ? '' : prev.endsWith('\n') ? '\n' : '\n\n'
  writeFileAtomic(filePath, `${prev}${sep}${block}`)
  return entry
}

/** Read `.project/errands/<errandId>/seal.json` and check whether `verdict === 'pass'`. */
export function readSealPassed(projDir: string, errandId: string): boolean {
  try {
    assertSafeId(errandId, 'errand id')
    const sealPath = safeJoin(projDir, 'errands', errandId, 'seal.json')
    if (!existsSync(sealPath)) return false
    const data = JSON.parse(readFileSync(sealPath, 'utf8'))
    return data?.verdict === 'pass'
  } catch {
    return false
  }
}

/** Create any missing `.project/` directories and starter files on register. */
export function scaffoldProjectDir(
  repoPath: string,
  opts: { name?: string; id?: string } = {},
): ProjectConfig {
  const pDir = projectDir(repoPath)
  for (const sub of ['', 'specs', 'plan', 'errands', 'remembrance']) {
    mkdirSync(sub ? join(pDir, sub) : pDir, { recursive: true })
  }

  const folderName = basename(repoPath)
  const fallbackName = opts.name?.trim() || folderName
  const fallbackId = opts.id?.trim() || slugify(fallbackName)

  const yamlPath = join(pDir, 'project.yaml')
  let cfg: ProjectConfig

  if (existsSync(yamlPath)) {
    cfg = parseProjectYaml(readFileSync(yamlPath, 'utf8'), fallbackId, fallbackName)
    assertSafeId(cfg.id, 'project id')
  } else {
    const id = assertSafeId(fallbackId, 'project id')
    cfg = {
      id,
      name: fallbackName,
      status: 'active',
      goals: [],
      dispensation: 'ask_first',
      plugins: [],
      members: [],
    }
    const content = YAML.stringify({
      id: cfg.id,
      name: cfg.name,
      status: cfg.status,
      goals: cfg.goals,
      links: {},
      plugins: cfg.plugins,
      dispensation: cfg.dispensation,
    })
    writeFileAtomic(yamlPath, content)
  }

  const ensureFile = (rel: string, initial: string) => {
    const target = join(pDir, rel)
    if (!existsSync(target)) writeFileAtomic(target, initial)
  }

  ensureFile(
    'BRIEF.md',
    `# ${cfg.name}\n\n## Intent\n\nDescribe what ${cfg.name} is and why it exists.\n\n## Goals\n\n- \n\n## Constraints\n\n- \n\n## Non-goals\n\n- \n`,
  )
  ensureFile('LEDGER.md', '# Ledger\n')
  ensureFile('decisions.md', '# Decisions\n')
  ensureFile('SCRATCH.md', '# Scratch\n')

  return cfg
}

export function validateDispensation(v: unknown): Dispensation {
  if (typeof v !== 'string' || !VALID_DISPENSATIONS.has(v as Dispensation)) {
    throw new ToolError(`Invalid dispensation: ${String(v)}`, 400)
  }
  return v as Dispensation
}

export function validateStatus(v: unknown): NodeStatus {
  if (typeof v !== 'string' || !VALID_STATUSES.has(v as NodeStatus)) {
    throw new ToolError(`Invalid status: ${String(v)}`, 400)
  }
  return v as NodeStatus
}

export function validateLane(v: unknown): PlanNode['lane'] {
  if (typeof v !== 'string' || !VALID_LANES.has(v as PlanNode['lane'])) {
    throw new ToolError(`Invalid lane: ${String(v)}`, 400)
  }
  return v as PlanNode['lane']
}

export function validateSize(v: unknown): 's' | 'm' | 'l' {
  if (typeof v !== 'string' || !VALID_SIZES.has(v as 's' | 'm' | 'l')) {
    throw new ToolError(`Invalid size: ${String(v)}`, 400)
  }
  return v as 's' | 'm' | 'l'
}
