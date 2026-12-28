import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  watch,
  type FSWatcher,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type {
  Actor,
  Decision,
  Dispensation,
  LedgerLine,
  MineItem,
  NodeStatus,
  Part,
  PlanNode,
  Project,
  ProjectDetail,
  ProjectTrack,
  Resource,
  Spec,
  TodoView,
} from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import {
  createDeltaManager,
  type AppliedDeltaResult,
  type ProposeDeltaInput,
  type SpecDelta,
  type SpecDeltaState,
  type SpecHistoryEntry,
} from './deltas.ts'
import {
  appendDecisionFile,
  appendLedgerFile,
  assertSpecSlug,
  isMergedNode,
  markPlanNodeMergedFile,
  parseDecisions,
  parseLedger,
  parsePlanNode,
  parseProjectYaml,
  parseSpecFile,
  readSealPassed,
  scaffoldProjectDir,
  splitFrontmatter,
  updatePlanNodeFile,
  updateProjectYamlFile,
  validateDispensation,
  validateLane,
  validateSize,
  validateStatus,
  writeBriefFile,
  writeNewPlanNodeFile,
  writeSpecFile,
  type LadderPlanNode,
  type AnyPlanNode,
  type MergedPlanNode,
  type PlanNodePatch,
  type ProjectConfig,
  type WriteSpecInput,
} from './files.ts'
import { isOwner } from '../core/sigil.ts'
import { holdsWork } from '../gitcare/repo.ts'
import {
  afterReaches,
  appendMergedFromBody,
  assertCanMerge,
  findMergedAncestor,
  findRunningErrands,
  moveNoteMentions,
  parseMergeNodeRef,
  rebindMergedErrands,
  type MergeNodesInput,
  type MergeNodesResult,
} from './merge.ts'
import { assertSafeId, projectDir, safeJoin, slugify, writeFileAtomic } from './paths.ts'
import { addPart, parsePartsYaml, partStatusSummary, removePart, updatePart, type PartInput } from './parts.ts'
import { createProjectFiles, type ProjectFilesService } from './projfiles.ts'
import {
  addResource,
  parseResourcesYaml,
  removeResource,
  updateResource,
  type ResourceInput,
} from './resources.ts'
import { cleanStepFields, localDay, toggleCheckInRaw } from './steps.ts'
import {
  addTodos,
  clearTodos,
  readTodoFile,
  removeTodo,
  setTodoErrand,
  summarizeTodos,
  tickErrand,
  updateTodo,
  type TodoInput,
  type TodoPatch,
} from './todo.ts'
import { computeTrack, mineFor, nextStep, sortMine } from './track.ts'
import {
  compareNodeIds,
  computePlanGaps,
  computeSpecCoverage,
  getAncestors,
  needsOf,
  nextNodeId,
  resolvePlan,
  type PlanGaps,
  type RawSpec,
} from './tree.ts'

export type { AnyPlanNode, MergedPlanNode, MergeNodesInput, MergeNodesResult }

interface ProjectRow {
  id: string
  name: string
  path: string
}

interface CachedFile<T> {
  mtimeMs: number
  size: number
  value: T
}

interface ProjectCache {
  dirMtimes: Record<string, number>
  dirEntries: Record<string, string[]>
  files: Map<string, CachedFile<unknown>>
  seals: Map<string, CachedFile<boolean>>
  detail: ProjectDetail | null
  rawPlan: PlanNode[]
  merged: MergedPlanNode[]
  allNodes: AnyPlanNode[]
  ready: PlanNode[]
  leafIds: Set<string>
  /** newest plan file mtime, ms */
  planMtimeMs: number
  /** what TODO.md holds, for the track; null when there is no list */
  todo: ReturnType<typeof summarizeTodos> | null
  todoMtimeMs: number
}

export interface CreateNodeInput {
  parent?: string
  after?: string
  title: string
  outcome?: string
  done_when?: string
  lane?: PlanNode['lane']
  size?: 's' | 'm' | 'l'
  worker?: string
  specs?: string[]
  status?: NodeStatus
  body?: string
  /** step fields (`due`, `waiting_on`/`waitingOn`, `cost`, `proof`, …): see steps.ts */
  [field: string]: unknown
}

export interface CreateProjectInput {
  name: string
  id?: string
  goals?: string[]
  area?: string
  budget?: number
  members?: string[]
  intent?: string
}

export interface RegisterProjectInput {
  path: string
  name?: string
  id?: string
  members?: string[]
  goals?: string[]
  area?: string
  budget?: number
  /** the Intent of BRIEF.md, when this registration is what creates it */
  intent?: string
}

export type CreatedPlanNode = PlanNode & { warning?: string }

export interface RemovedMust {
  id: string
  text: string
  ref: string
  citedBy: string[]
}

export type WrittenSpec = Spec & {
  file: string
  removed: RemovedMust[]
  delta?: string
  orphanedNodes?: string[]
}

export interface WrittenBrief {
  brief: string
  file: string
  history?: string
}

export interface LadderService {
  list(actor?: Actor): Project[]
  get(id: string, opts?: { includeMerged?: boolean }): ProjectDetail | undefined
  canAccess(id: string, actor?: Actor | null): boolean
  register(opts: RegisterProjectInput, actor?: Actor): Project
  /** Make a project the hub keeps itself, in `<data>/projects/<id>/`, with no repository. */
  create(opts: CreateProjectInput, actor?: Actor): Project
  updateProject(
    id: string,
    patch: {
      dispensation?: Dispensation
      status?: string
      goals?: string[]
      name?: string
      plugins?: string[]
      members?: string[]
      area?: string | null
      budget?: number | string | null
    },
    actor?: Actor,
  ): Project
  /** Whether the hub keeps this project's folder (it is under `<data>/projects/`). */
  isKept(path: string): boolean
  track(project: string): ProjectTrack
  /** Steps in your own lane that want you now, across the projects you can open. */
  mine(actor?: Actor): MineItem[]
  checkNode(project: string, nodeId: string, index: number, done: boolean, actor?: Actor): PlanNode
  files: ProjectFilesService
  parts: {
    list(project: string): Part[]
    add(project: string, input: PartInput, actor?: Actor): Part
    update(project: string, part: string, input: PartInput, actor?: Actor): Part
    remove(project: string, part: string, actor?: Actor): { ok: true }
  }
  writeBrief(project: string, body: string, actor?: Actor): WrittenBrief
  writeSpec(project: string, input: WriteSpecInput, actor?: Actor): WrittenSpec
  readSpec(project: string): Spec[]
  readSpec(project: string, id: string): Spec
  readSpec(project: string, id?: string): Spec | Spec[]
  proposeSpecDelta(project: string, input: ProposeDeltaInput, actor: Actor, ctx?: { errand?: string }): SpecDelta
  applySpecDelta(deltaId: string, actor: Actor, opts?: { project?: string; petition?: string }): AppliedDeltaResult
  rejectSpecDelta(deltaId: string, actor: Actor, opts?: { project?: string; reason?: string }): SpecDelta
  listSpecDeltas(project: string, specId?: string, state?: SpecDeltaState): SpecDelta[]
  getSpecDelta(project: string, deltaId: string): SpecDelta | null
  specHistory(project: string, specId: string): SpecHistoryEntry[]
  rescanSpecDeltas(project?: string): SpecDelta[]
  gaps(project: string): PlanGaps
  node(project: string, id: string, opts?: { includeMerged?: boolean }): AnyPlanNode | undefined
  ready(project: string): PlanNode[]
  readPlan(project: string, opts?: { includeMerged?: boolean }): AnyPlanNode[]
  readNodeWithAncestors(
    project: string,
    nodeId: string,
    opts?: { includeMerged?: boolean },
  ): { node: AnyPlanNode; ancestors: { id: string; title: string; outcome: string }[]; merged?: MergedPlanNode[] }
  createNode(project: string, input: CreateNodeInput, actor?: Actor): CreatedPlanNode
  /** Write several nodes whose ids are already settled: a goal's tree, when it is approved. */
  putNodes(project: string, nodes: PlanNode[], actor?: Actor): void
  updateNode(project: string, nodeId: string, patch: PlanNodePatch, actor?: Actor): PlanNode
  deleteNode(project: string, nodeId: string, actor?: Actor): { ok: true }
  mergeNodes(project: string, input: MergeNodesInput, actor?: Actor): MergeNodesResult
  claimNode(project: string, nodeId: string, opts?: { worker?: string; errand?: string }, actor?: Actor): PlanNode
  setNodeStatus(project: string, node: string, status: NodeStatus, errand?: string, actor?: Actor): PlanNode
  appendLedger(
    project: string,
    line: string | { ts?: string; node?: string; text: string },
    actor?: Actor,
  ): LedgerLine
  ledger(project: string, limit?: number): LedgerLine[]
  appendDecision(
    project: string,
    d: { ts?: string; question: string; answer: string; petition?: string },
    actor?: Actor,
  ): Decision
  remembrance: {
    scopeFor(actor?: Actor | null): string
    read(project: string, subject?: undefined, actor?: Actor): { subject: string; body: string }[]
    read(project: string, subject: string, actor?: Actor): string | undefined
    read(project: string, subject?: string, actor?: Actor): string | undefined | { subject: string; body: string }[]
    write(project: string, subject: string, body: string, actor?: Actor): { subject: string; body: string }
    list(project: string, actor?: Actor): { subject: string; body: string }[]
  }
  errandDir(project: string, errandId: string): string
  /** `.project/TODO.md`. Every write returns the whole list again, since ids follow the words. */
  todos: {
    list(project: string): TodoView
    add(project: string, input: TodoInput, actor?: Actor): TodoView
    update(project: string, todoId: string, patch: TodoPatch, actor?: Actor): TodoView
    remove(project: string, todoId: string, actor?: Actor): TodoView
    /** take the ticked lines off and write them in the chronicle as one line */
    clear(project: string, actor?: Actor): TodoView
    /** name the errand sent for a line */
    sent(project: string, todoId: string, errandId: string, actor?: Actor): TodoView
    /** take a line off because it became a plan step */
    promoted(project: string, todoId: string, nodeId: string, actor?: Actor): TodoView
  }
  /** `.project/resources.yaml`: only what was written down (`kept`). */
  resources: {
    list(project: string): Resource[]
    add(project: string, input: ResourceInput, actor?: Actor): Resource
    update(project: string, resourceId: string, input: ResourceInput, actor?: Actor): Resource
    remove(project: string, resourceId: string, actor?: Actor): { ok: true }
  }
  /** Move a project the hub keeps into an existing repository. Owner only; the old folder is renamed, not deleted. */
  attachRepo(project: string, path: string, actor: Actor): Project
  closeWatchers(): void
}

function lstatSafe(p: string) {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

function realPath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/** Every file, folder and link under `dir`, not following links. */
function countEntries(dir: string): number {
  if (!lstatSafe(dir)?.isDirectory()) return 0
  let n = 0
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    n += 1 + (ent.isDirectory() ? countEntries(join(dir, ent.name)) : 0)
  }
  return n
}

/** Copy a kept project's `.project/` to `dest`, and its `files/` to `dest/files/`, then count both sides. */
function copyVerified(keptPath: string, dest: string): void {
  const source = projectDir(keptPath)
  const files = join(keptPath, 'files')
  const opts = { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true } as const
  cpSync(source, dest, opts)
  const already = countEntries(join(dest, 'files'))
  mkdirSync(join(dest, 'files'), { recursive: true })
  if (existsSync(files)) {
    for (const name of readdirSync(files)) cpSync(join(files, name), join(dest, 'files', name), opts)
  }
  const made = existsSync(join(source, 'files')) ? 0 : 1
  const wanted = countEntries(source) + made + countEntries(files)
  const got = countEntries(dest)
  if (got !== wanted || countEntries(join(dest, 'files')) !== already + countEntries(files)) {
    throw new Error(`copied ${got} of ${wanted} entries`)
  }
}

function statSafe(p: string) {
  try {
    return statSync(p)
  } catch {
    return null
  }
}

function assertCanWrite(actor?: Actor): void {
  if (actor?.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
  if (actor?.kind === 'external') throw new ToolError('External trust cannot write project files.', 403)
}

/** Check the area, budget and goals a project is made or changed with. null or '' clears area and budget. */
function cleanProjectFields(input: {
  area?: unknown
  budget?: unknown
  goals?: unknown
}): { area?: string | null; budget?: number | null; goals?: string[]; members?: string[] } {
  const out: { area?: string | null; budget?: number | null; goals?: string[]; members?: string[] } = {}
  if (input.area !== undefined) {
    if (input.area === null || input.area === '') out.area = null
    else if (typeof input.area !== 'string') throw new ToolError('area must be a word or two', 400)
    else out.area = input.area.replace(/\s+/g, ' ').trim().slice(0, 60) || null
  }
  if (input.budget !== undefined) {
    if (input.budget === null || input.budget === '') out.budget = null
    else {
      const n = typeof input.budget === 'string' ? Number(input.budget) : input.budget
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new ToolError('budget must be a number, 0 or more', 400)
      out.budget = n
    }
  }
  if (input.goals !== undefined) {
    if (!Array.isArray(input.goals) || !input.goals.every((g) => typeof g === 'string')) {
      throw new ToolError('goals must be an array of strings', 400)
    }
    out.goals = (input.goals as string[]).map((g) => g.trim()).filter(Boolean)
  }
  return out
}

function toProject(detail: ProjectDetail, track?: ProjectTrack): Project {
  return {
    id: detail.id,
    name: detail.name,
    path: detail.path,
    ...(detail.repo ? { repo: true } : {}),
    ...(detail.kept ? { kept: true } : {}),
    ...(detail.area ? { area: detail.area } : {}),
    ...(detail.budget !== undefined ? { budget: detail.budget } : {}),
    ...(track ? { track } : (detail.track ? { track: detail.track } : {})),
    status: detail.status,
    goals: detail.goals,
    dispensation: detail.dispensation,
    plugins: detail.plugins,
    ...(detail.members && detail.members.length > 0 ? { members: detail.members } : {}),
    stats: detail.stats,
    updatedAt: detail.updatedAt,
  }
}

function emptyProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    status: 'missing',
    goals: [],
    dispensation: 'ask_first',
    plugins: [],
    stats: { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 },
    updatedAt: new Date(0).toISOString(),
  }
}

export function createLadderStore(core: Core): LadderService {
  const caches = new Map<string, ProjectCache>()
  const watchers = new Map<string, FSWatcher>()
  const recentSelfWrites = new Map<string, number>()
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const qAll = core.db.prepare('SELECT id, name, path FROM ladder_projects ORDER BY name, id')
  const qById = core.db.prepare('SELECT id, name, path FROM ladder_projects WHERE id = ?')
  const qByPath = core.db.prepare('SELECT id, name, path FROM ladder_projects WHERE path = ?')
  const qUpsert = core.db.prepare(
    'INSERT INTO ladder_projects (id, name, path) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path',
  )
  const qUpdateName = core.db.prepare('UPDATE ladder_projects SET name = ? WHERE id = ?')

  function markSelfWrite(absPath: string) {
    recentSelfWrites.set(resolve(absPath), Date.now())
  }

  function isRecentSelfWrite(absPath: string): boolean {
    const ts = recentSelfWrites.get(resolve(absPath))
    if (ts == null) return false
    if (Date.now() - ts < 500) return true
    recentSelfWrites.delete(resolve(absPath))
    return false
  }

  function invalidate(projectId: string) {
    const c = caches.get(projectId)
    if (c) {
      c.detail = null
      c.dirMtimes = {}
    }
  }

  function ensureWatcher(row: ProjectRow) {
    if (watchers.has(row.id)) return
    const pDir = projectDir(row.path)
    if (!existsSync(pDir)) return
    try {
      const w = watch(pDir, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const rel = String(filename).replace(/\\/g, '/')
        if (rel.includes('.tmp.')) return
        const abs = resolve(pDir, rel)
        if (isRecentSelfWrite(abs)) return

        const key = `${row.id}:${rel}`
        const prev = debounceTimers.get(key)
        if (prev) clearTimeout(prev)
        const timer = setTimeout(() => {
          debounceTimers.delete(key)
          invalidate(row.id)
          if (rel.startsWith('specs/deltas/')) {
            deltas.invalidateSignature(row.id)
          }
          // a hand edit of the list or the resources shows without a reload
          if (rel === 'TODO.md') {
            core.scroll.append({
              type: 'todo.updated',
              project: row.id,
              summary: 'The to-do list changed on disk',
              data: { source: 'watch' },
            })
          }
          if (rel === 'resources.yaml') {
            core.scroll.append({
              type: 'resource.updated',
              project: row.id,
              summary: 'The resources changed on disk',
              data: { source: 'watch' },
            })
          }
          const planMatch = rel.match(/^plan\/([^/]+)\.md$/)
          if (planMatch) {
            const nodeId = planMatch[1]
            core.scroll.append({
              type: 'plan.node.updated',
              project: row.id,
              summary: `Plan node ${nodeId} changed on disk`,
              data: { node: nodeId, source: 'watch' },
            })
          }
        }, 60)
        timer.unref()
        debounceTimers.set(key, timer)
      })
      w.on('error', () => {
        watchers.delete(row.id)
      })
      w.unref()
      watchers.set(row.id, w)
    } catch {
      // Watcher unavailable (e.g. inotify limit); mtime checks still guarantee fresh reads.
    }
  }

  function getRowOrThrow(projectId: string): ProjectRow {
    assertSafeId(projectId, 'project id')
    const row = qById.get(projectId) as ProjectRow | undefined
    if (!row) throw new ToolError(`Project not found: ${projectId}`, 404)
    return row
  }

  function getCache(projectId: string): ProjectCache {
    let c = caches.get(projectId)
    if (!c) {
      c = {
        dirMtimes: {},
        dirEntries: {},
        files: new Map(),
        seals: new Map(),
        detail: null,
        rawPlan: [],
        merged: [],
        allNodes: [],
        ready: [],
        leafIds: new Set(),
        planMtimeMs: 0,
        todo: null,
        todoMtimeMs: 0,
      }
      caches.set(projectId, c)
    }
    return c
  }

  function loadProject(row: ProjectRow): ProjectCache {
    const pDir = projectDir(row.path)
    const cache = getCache(row.id)
    let dirty = cache.detail === null
    let maxMtime = 0

    const trackMtime = (ms: number) => {
      if (ms > maxMtime) maxMtime = ms
    }

    const readCachedFile = <T>(absPath: string, parse: (raw: string) => T, fallback: T): T => {
      const st = statSafe(absPath)
      if (!st || !st.isFile()) {
        if (cache.files.delete(absPath)) dirty = true
        return fallback
      }
      trackMtime(st.mtimeMs)
      const prev = cache.files.get(absPath)
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
        return prev.value as T
      }
      const value = parse(readFileSync(absPath, 'utf8'))
      cache.files.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, value })
      dirty = true
      return value
    }

    const listMdDir = (sub: string): string[] => {
      const dirPath = join(pDir, sub)
      const st = statSafe(dirPath)
      if (!st || !st.isDirectory()) {
        if (cache.dirEntries[sub]?.length) dirty = true
        cache.dirMtimes[sub] = -1
        cache.dirEntries[sub] = []
        return []
      }
      trackMtime(st.mtimeMs)
      if (cache.dirMtimes[sub] === st.mtimeMs && cache.dirEntries[sub]) {
        return cache.dirEntries[sub]
      }
      const entries = readdirSync(dirPath)
        .filter((f) => f.endsWith('.md') && !f.includes('.tmp.'))
        .sort()
      const prevSet = new Set(cache.dirEntries[sub] ?? [])
      const nextSet = new Set(entries)
      for (const old of prevSet) {
        if (!nextSet.has(old)) {
          cache.files.delete(join(dirPath, old))
          dirty = true
        }
      }
      if (entries.length !== prevSet.size || entries.some((e) => !prevSet.has(e))) {
        dirty = true
      }
      cache.dirMtimes[sub] = st.mtimeMs
      cache.dirEntries[sub] = entries
      return entries
    }

    const cfg: ProjectConfig = readCachedFile(
      join(pDir, 'project.yaml'),
      (raw) => parseProjectYaml(raw, row.id, row.name),
      { id: row.id, name: row.name, status: 'active', goals: [], dispensation: 'ask_first', plugins: [], members: [] },
    )
    const brief = readCachedFile(join(pDir, 'BRIEF.md'), (raw) => raw, '')
    const ledger = readCachedFile(join(pDir, 'LEDGER.md'), parseLedger, [])
    const decisions = readCachedFile(join(pDir, 'decisions.md'), parseDecisions, [])
    const scratch = readCachedFile(join(pDir, 'SCRATCH.md'), (raw) => raw, '')

    const parts = readCachedFile(join(pDir, 'parts.yaml'), parsePartsYaml, [] as Part[])

    const todoPath = join(pDir, 'TODO.md')
    cache.todo = readCachedFile(todoPath, summarizeTodos, null)
    cache.todoMtimeMs = cache.files.get(todoPath)?.mtimeMs ?? 0

    const planFiles = listMdDir('plan')
    const parsedNodes: AnyPlanNode[] = []
    let planMtimeMs = cache.dirMtimes.plan > 0 ? cache.dirMtimes.plan : 0
    for (const file of planFiles) {
      const fileId = file.slice(0, -3)
      const abs = join(pDir, 'plan', file)
      const node = readCachedFile(abs, (raw) => parsePlanNode(raw, fileId), null)
      if (node) parsedNodes.push(node)
      const m = cache.files.get(abs)?.mtimeMs ?? 0
      if (m > planMtimeMs) planMtimeMs = m
    }
    if (planMtimeMs !== cache.planMtimeMs) {
      cache.planMtimeMs = planMtimeMs
      dirty = true
    }
    const rawNodes: PlanNode[] = parsedNodes.filter((n): n is PlanNode => !isMergedNode(n))

    const specFiles = listMdDir('specs')
    const rawSpecs: RawSpec[] = []
    for (const file of specFiles) {
      const specId = file.slice(0, -3)
      const abs = join(pDir, 'specs', file)
      const spec = readCachedFile(abs, (raw) => parseSpecFile(raw, specId), null)
      if (spec) rawSpecs.push(spec)
    }

    const remFiles = listMdDir('remembrance')
    const remembrance: { subject: string; body: string }[] = []
    for (const file of remFiles) {
      const subject = file.slice(0, -3)
      const abs = join(pDir, 'remembrance', file)
      const body = readCachedFile(abs, (raw) => raw, '')
      remembrance.push({ subject, body })
    }

    // Check seal.json mtimes for any errand referenced by plan nodes.
    const referencedErrands = new Set<string>()
    for (const n of rawNodes) {
      if (n.errand) referencedErrands.add(n.errand)
    }
    const sealResults = new Map<string, boolean>()
    for (const errandId of referencedErrands) {
      let sealPath: string
      try {
        assertSafeId(errandId, 'errand id')
        sealPath = safeJoin(pDir, 'errands', errandId, 'seal.json')
      } catch {
        sealResults.set(errandId, false)
        continue
      }
      const st = statSafe(sealPath)
      if (!st || !st.isFile()) {
        if (cache.seals.delete(sealPath)) dirty = true
        sealResults.set(errandId, false)
        continue
      }
      trackMtime(st.mtimeMs)
      const prev = cache.seals.get(sealPath)
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
        sealResults.set(errandId, prev.value)
      } else {
        const passed = readSealPassed(pDir, errandId)
        cache.seals.set(sealPath, { mtimeMs: st.mtimeMs, size: st.size, value: passed })
        sealResults.set(errandId, passed)
        dirty = true
      }
    }

    if (!dirty && cache.detail) return cache

    const resolved = resolvePlan(parsedNodes)
    const specs = computeSpecCoverage(rawSpecs, resolved.plan, (errandId) => sealResults.get(errandId) === true)

    cache.rawPlan = rawNodes
    cache.merged = resolved.merged
    cache.allNodes = [...resolved.plan, ...resolved.merged].sort((a, b) => compareNodeIds(a.id, b.id))
    cache.ready = resolved.ready
    cache.leafIds = resolved.leafIds
    const kept = isKeptPath(row.path)
    cache.detail = {
      id: row.id,
      name: cfg.name,
      path: row.path,
      ...((kept ? holdsWork(row.path) : existsSync(join(row.path, '.git'))) ? { repo: true } : {}),
      ...(kept ? { kept: true } : {}),
      ...(cfg.area ? { area: cfg.area } : {}),
      ...(cfg.budget !== undefined ? { budget: cfg.budget } : {}),
      status: cfg.status,
      goals: cfg.goals,
      dispensation: cfg.dispensation,
      plugins: cfg.plugins,
      ...(cfg.members.length > 0 ? { members: cfg.members } : {}),
      stats: resolved.stats,
      updatedAt: new Date(maxMtime || Date.now()).toISOString(),
      brief,
      plan: resolved.plan,
      specs,
      ledger,
      decisions,
      remembrance,
      scratch,
      parts,
    }
    return cache
  }

  function isKeptPath(path: string): boolean {
    const keptRoot = resolve(core.config.dataDir, 'projects')
    return resolve(path).startsWith(keptRoot + sep)
  }

  function filesRootOf(row: ProjectRow): string {
    return isKeptPath(row.path) ? join(row.path, 'files') : join(projectDir(row.path), 'files')
  }

  // File counts are walked once and kept until the files root changes or the hub writes there.
  const fileCounts = new Map<string, { gen: number; mtimeMs: number; files: number }>()
  const fileGens = new Map<string, number>()

  function fileCount(row: ProjectRow): { files: number; mtimeMs: number } {
    const st = statSafe(filesRootOf(row))
    const mtimeMs = st?.mtimeMs ?? 0
    const gen = fileGens.get(row.id) ?? 0
    const prev = fileCounts.get(row.id)
    if (prev && prev.gen === gen && prev.mtimeMs === mtimeMs) return prev
    const counted = st ? projectFiles.count(row.id) : { files: 0, mtimeMs: 0 }
    const next = { gen, mtimeMs, files: counted.files }
    fileCounts.set(row.id, next)
    return next
  }

  function trackOf(row: ProjectRow, cache: ProjectCache): ProjectTrack {
    const detail = cache.detail!
    const fc = fileCount(row)
    return computeTrack({
      plan: detail.plan,
      leafIds: cache.leafIds,
      ledger: detail.ledger,
      parts: detail.parts ?? [],
      planMtimeMs: cache.planMtimeMs,
      filesMtimeMs: fc.mtimeMs,
      fileCount: fc.files,
      todo: cache.todo,
      todoMtimeMs: cache.todoMtimeMs,
      today: localDay(),
      now: Date.now(),
    })
  }

  function flagOrphanedRungs(projectId: string, specId: string, removedMustIds: string[]): string[] {
    if (removedMustIds.length === 0) return []
    const row = getRowOrThrow(projectId)
    const removedRefs = removedMustIds.map((m) => `${specId}#${m}`)
    const detail = loadProject(row).detail!
    const orphanedNodes: string[] = []
    for (const node of detail.plan) {
      const hitRefs = removedRefs.filter((ref) => node.specs.includes(ref))
      if (hitRefs.length === 0) continue
      const nodePath = safeJoin(projectDir(row.path), 'plan', `${node.id}.md`)
      if (!existsSync(nodePath)) continue
      const ext = node as LadderPlanNode
      const merged = Array.from(new Set([...(ext.orphanedSpecs ?? []), ...hitRefs]))
      markSelfWrite(nodePath)
      updatePlanNodeFile(nodePath, node.id, { orphan: true, orphaned_specs: merged })
      orphanedNodes.push(node.id)
    }
    if (orphanedNodes.length > 0) invalidate(row.id)
    return orphanedNodes
  }

  const deltas = createDeltaManager(core, {
    getProjectRow: getRowOrThrow,
    listProjectRows: () => qAll.all() as unknown as ProjectRow[],
    markSelfWrite,
    invalidateProject: invalidate,
    loadProjectDetail: (projectId) => loadProject(getRowOrThrow(projectId)).detail!,
    flagOrphanedRungs,
  })

  // Start watchers for all already-registered projects on boot.
  for (const row of qAll.all() as unknown as ProjectRow[]) {
    ensureWatcher(row)
  }

  function canAccessProject(id: string, actor?: Actor | null): boolean {
    if (!actor || actor.kind === 'system' || isOwner(actor)) return true
    if (actor.kind === 'external') return false
    let username: string | undefined
    if (actor.kind === 'you') {
      username = actor.id.toLowerCase()
    } else if (actor.kind === 'agent') {
      if (actor.id.startsWith('voice:')) {
        username = actor.id.slice('voice:'.length).toLowerCase()
        const u = core.sigil.users.byUsername?.(username)
        if (u?.role === 'owner' && !u.disabled) return true
      } else {
        return true
      }
    }
    if (!username) return false
    const row = qById.get(id) as ProjectRow | undefined
    if (!row || !existsSync(projectDir(row.path))) return false
    const detail = loadProject(row).detail
    return Boolean(detail?.members?.some((m) => m.toLowerCase() === username))
  }

  function isPrimaryOwnerUsername(username: string): boolean {
    const low = username.toLowerCase()
    if (core.config.dev && low === core.config.owner.toLowerCase()) return true
    const firstOwner = core.sigil.users.list().find((u) => u.role === 'owner' && !u.disabled)
    return !firstOwner || firstOwner.username.toLowerCase() === low
  }

  function remembranceScopeFor(actor?: Actor | null): string {
    if (!actor || actor.kind === 'system') return 'global'
    if (actor.kind === 'you') {
      return isPrimaryOwnerUsername(actor.id) && isOwner(actor) ? 'global' : `user:${actor.id.toLowerCase()}`
    }
    if (actor.kind === 'agent' && actor.id.startsWith('voice:')) {
      const uname = actor.id.slice('voice:'.length).toLowerCase()
      return `user:${uname}`
    }
    return 'global'
  }

  function resolveRemembranceDir(project: string, actor?: Actor): { isPersonal: boolean; scope: string; dir?: string; ownerUser?: string } {
    const eff = (!project || project === 'global' || project === 'hub') ? remembranceScopeFor(actor) : project
    if (eff === 'global') {
      return { isPersonal: true, scope: 'global', dir: join(core.config.dataDir, 'remembrance') }
    }
    if (eff.startsWith('user:')) {
      const uname = eff.slice('user:'.length).trim().toLowerCase()
      assertSafeId(uname, 'username')
      return { isPersonal: true, scope: `user:${uname}`, dir: join(core.config.dataDir, 'remembrance', 'users', uname), ownerUser: uname }
    }
    return { isPersonal: false, scope: eff }
  }

  const projectFiles = createProjectFiles({
    core,
    rootOf(projectId) {
      const row = getRowOrThrow(projectId)
      const name = existsSync(projectDir(row.path)) ? loadProject(row).detail!.name : row.name
      return { root: resolve(filesRootOf(row)), name }
    },
    plan(projectId) {
      return loadProject(getRowOrThrow(projectId)).detail!.plan
    },
    patchStep(projectId, nodeId, patch) {
      const row = getRowOrThrow(projectId)
      assertSafeId(nodeId, 'node id')
      const fp = safeJoin(projectDir(row.path), 'plan', `${nodeId}.md`)
      if (!existsSync(fp)) throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      markSelfWrite(fp)
      updatePlanNodeFile(fp, nodeId, patch)
      invalidate(row.id)
    },
    touched(projectId) {
      fileGens.set(projectId, (fileGens.get(projectId) ?? 0) + 1)
    },
    maxFileBytes() {
      let mb = 50
      try {
        const v = Number(core.settings.get<number>('ladder.maxFileMb'))
        if (Number.isFinite(v) && v > 0) mb = v
      } catch { /* default */ }
      return Math.round(mb * 1024 * 1024)
    },
  })

  function homeFile(project: string, name: 'TODO.md' | 'resources.yaml'): { row: ProjectRow; file: string } {
    const row = getRowOrThrow(project)
    if (!existsSync(projectDir(row.path))) throw new ToolError(`Project directory missing on disk: ${row.path}`, 404)
    return { row, file: safeJoin(projectDir(row.path), name) }
  }

  function writeHome<T>(project: string, name: 'TODO.md' | 'resources.yaml', actor: Actor | undefined, write: (file: string) => T): T {
    assertCanWrite(actor)
    const { row, file } = homeFile(project, name)
    markSelfWrite(file)
    const out = write(file)
    invalidate(row.id)
    return out
  }

  const short = (text: string) => (text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text)

  function logTodo(type: string, project: string, actor: Actor | undefined, summary: string, data: Record<string, unknown> = {}) {
    core.scroll.append({ type, actor, project, summary, data })
  }

  function logResource(type: string, project: string, actor: Actor | undefined, summary: string, resource: string) {
    core.scroll.append({ type, actor, project, summary, data: { resource } })
  }

  // An approved errand ticks the line that sent it.
  const offErrandDone = core.scroll.on('errand.state', (e) => {
    if (e.data?.to !== 'done' || !e.project || !e.errand) return
    const row = qById.get(e.project) as ProjectRow | undefined
    if (!row) return
    const file = join(projectDir(row.path), 'TODO.md')
    if (!existsSync(file)) return
    markSelfWrite(file)
    const ticked = tickErrand(file, e.errand)
    if (!ticked.length) return
    invalidate(row.id)
    logTodo('todo.done', row.id, e.actor, `Ticked off “${short(ticked[0])}”: its errand is done`, { errand: e.errand })
  })

  function stopWatching(projectId: string): void {
    watchers.get(projectId)?.close()
    watchers.delete(projectId)
    for (const [key, timer] of debounceTimers) {
      if (!key.startsWith(`${projectId}:`)) continue
      clearTimeout(timer)
      debounceTimers.delete(key)
    }
  }

  const service: LadderService = {
    canAccess(id: string, actor?: Actor | null): boolean {
      try {
        assertSafeId(id, 'project id')
      } catch {
        return false
      }
      return canAccessProject(id, actor)
    },

    list(actor?: Actor): Project[] {
      const rows = qAll.all() as unknown as ProjectRow[]
      return rows
        .filter((row) => !actor || canAccessProject(row.id, actor))
        .map((row) => {
          if (!existsSync(projectDir(row.path))) return emptyProject(row)
          const cache = loadProject(row)
          const trees = core.services.goals?.glances?.(row.id)
          return { ...toProject(cache.detail!, trackOf(row, cache)), ...(trees?.length ? { trees } : {}) }
        })
    },

    isKept: isKeptPath,

    track(project: string): ProjectTrack {
      const row = getRowOrThrow(project)
      return trackOf(row, loadProject(row))
    },

    get(id: string, opts?: { includeMerged?: boolean }): ProjectDetail | undefined {
      assertSafeId(id, 'project id')
      const row = qById.get(id) as ProjectRow | undefined
      if (!row) return undefined
      if (!existsSync(projectDir(row.path))) {
        throw new ToolError(`Project directory missing on disk: ${row.path}`, 404)
      }
      const cache = loadProject(row)
      const track = trackOf(row, cache)
      if (opts?.includeMerged) {
        return { ...cache.detail!, track, plan: cache.allNodes as unknown as PlanNode[] }
      }
      return { ...cache.detail!, track }
    },

    register(opts: RegisterProjectInput, actor?: Actor): Project {
      if (typeof opts.path !== 'string' || !opts.path.trim()) {
        throw new ToolError('Project path is required', 400)
      }
      const absPath = resolve(opts.path)
      const st = statSafe(absPath)
      if (!st || !st.isDirectory()) {
        throw new ToolError(`Path does not exist or is not a directory: ${absPath}`, 400)
      }

      const briefPath = join(projectDir(absPath), 'BRIEF.md')
      const newBrief = !existsSync(briefPath)
      const cfg = scaffoldProjectDir(absPath, { name: opts.name, id: opts.id })
      assertSafeId(cfg.id, 'project id')
      const intent = typeof opts.intent === 'string' ? opts.intent.trim() : ''
      if (newBrief && intent) {
        const brief = readFileSync(briefPath, 'utf8')
        writeFileAtomic(briefPath, brief.replace(/^Describe what .* is and why it exists\.$/m, () => intent))
      }

      const existingById = qById.get(cfg.id) as ProjectRow | undefined
      if (existingById && resolve(existingById.path) !== absPath) {
        throw new ToolError(`Project id '${cfg.id}' is already registered at ${existingById.path}`, 409)
      }
      const existingByPath = qByPath.get(absPath) as ProjectRow | undefined
      if (existingByPath && existingByPath.id !== cfg.id) {
        throw new ToolError(`Path ${absPath} is already registered as '${existingByPath.id}'`, 409)
      }

      const extra = cleanProjectFields(opts)
      qUpsert.run(cfg.id, cfg.name, absPath)
      if (Array.isArray(opts.members) && opts.members.length > 0) {
        extra.members = [...new Set(opts.members.map((m) => String(m).trim().toLowerCase()).filter(Boolean))]
      }
      if (Object.keys(extra).length > 0) {
        const yamlPath = safeJoin(projectDir(absPath), 'project.yaml')
        markSelfWrite(yamlPath)
        updateProjectYamlFile(yamlPath, extra)
      }
      const row: ProjectRow = { id: cfg.id, name: cfg.name, path: absPath }
      invalidate(row.id)
      ensureWatcher(row)

      const detail = loadProject(row).detail!
      core.scroll.append({
        type: 'project.registered',
        actor,
        project: row.id,
        summary: `Registered project ${detail.name}`,
        data: { path: absPath },
      })
      return toProject(detail, trackOf(row, loadProject(row)))
    },

    create(opts: CreateProjectInput, actor?: Actor): Project {
      assertCanWrite(actor)
      const name = typeof opts?.name === 'string' ? opts.name.replace(/\s+/g, ' ').trim() : ''
      if (!name) throw new ToolError('name is required', 400)
      const fields = cleanProjectFields(opts)
      const keptRoot = resolve(core.config.dataDir, 'projects')
      mkdirSync(keptRoot, { recursive: true })
      const base = opts.id !== undefined && opts.id !== null && String(opts.id).trim()
        ? assertSafeId(String(opts.id).trim(), 'project id')
        : slugify(name).slice(0, 48).replace(/[-_.]+$/g, '') || 'project'
      let id = base
      for (let n = 2; qById.get(id) || existsSync(join(keptRoot, id)); n++) id = `${base}-${n}`
      assertSafeId(id, 'project id')
      const absPath = safeJoin(keptRoot, id)
      mkdirSync(join(absPath, 'files'), { recursive: true })
      const pDir = projectDir(absPath)
      const intent = typeof opts.intent === 'string' && opts.intent.trim()
        ? opts.intent.trim()
        : `Describe what ${name} is and why it exists.`
      const goals = fields.goals ?? []
      writeFileAtomic(
        join(pDir, 'BRIEF.md'),
        `# ${name}\n\n## Intent\n\n${intent}\n\n## Goals\n\n${goals.length ? goals.map((g) => `- ${g}`).join('\n') : '- '}\n\n## Constraints\n\n- \n\n## Non-goals\n\n- \n`,
      )
      const cfg = scaffoldProjectDir(absPath, { name, id })
      if (Array.isArray(opts.members) && opts.members.length > 0) {
        fields.members = [...new Set(opts.members.map((m) => String(m).trim().toLowerCase()).filter(Boolean))]
      }
      updateProjectYamlFile(join(pDir, 'project.yaml'), fields)
      qUpsert.run(cfg.id, cfg.name, absPath)
      const row: ProjectRow = { id: cfg.id, name: cfg.name, path: absPath }
      invalidate(row.id)
      ensureWatcher(row)
      const cache = loadProject(row)
      const detail = cache.detail!
      core.scroll.append({
        type: 'project.created',
        actor,
        project: row.id,
        summary: `Started project ${detail.name}`,
        data: { kept: true, ...(detail.area ? { area: detail.area } : {}) },
      })
      return toProject(detail, trackOf(row, cache))
    },

    updateProject(id, patch, actor) {
      assertCanWrite(actor)
      const row = getRowOrThrow(id)
      const update: Partial<{
        name: string
        status: string
        goals: string[]
        dispensation: Dispensation
        plugins: string[]
        members: string[]
        area: string | null
        budget: number | null
      }> = { ...cleanProjectFields({ area: patch.area, budget: patch.budget }) }

      if (patch.dispensation !== undefined) update.dispensation = validateDispensation(patch.dispensation)
      if (patch.status !== undefined) {
        if (typeof patch.status !== 'string' || !patch.status.trim()) {
          throw new ToolError('status must be a non-empty string', 400)
        }
        update.status = patch.status.trim()
      }
      if (patch.goals !== undefined) {
        if (!Array.isArray(patch.goals) || !patch.goals.every((g) => typeof g === 'string')) {
          throw new ToolError('goals must be an array of strings', 400)
        }
        update.goals = patch.goals
      }
      if (patch.name !== undefined) {
        if (typeof patch.name !== 'string' || !patch.name.trim()) {
          throw new ToolError('name must be a non-empty string', 400)
        }
        update.name = patch.name.trim()
      }
      if (patch.plugins !== undefined) {
        if (!Array.isArray(patch.plugins) || !patch.plugins.every((p) => typeof p === 'string')) {
          throw new ToolError('plugins must be an array of strings', 400)
        }
        update.plugins = patch.plugins
      }
      if (patch.members !== undefined) {
        if (!Array.isArray(patch.members) || !patch.members.every((m) => typeof m === 'string')) {
          throw new ToolError('members must be an array of usernames', 400)
        }
        update.members = [...new Set(patch.members.map((m) => m.trim().toLowerCase()).filter(Boolean))]
      }

      const yamlPath = safeJoin(projectDir(row.path), 'project.yaml')
      markSelfWrite(yamlPath)
      updateProjectYamlFile(yamlPath, update)
      if (update.name) qUpdateName.run(update.name, row.id)

      invalidate(row.id)
      const freshRow = qById.get(row.id) as unknown as ProjectRow
      const freshCache = loadProject(freshRow)
      const detail = freshCache.detail!
      core.scroll.append({
        type: 'project.updated',
        actor,
        project: row.id,
        summary: `Updated project ${detail.name}`,
        data: { fields: Object.keys(update) },
      })
      return toProject(detail, trackOf(freshRow, freshCache))
    },

    writeBrief(project: string, body: string, actor?: Actor): WrittenBrief {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      const pDir = projectDir(row.path)
      const { history } = writeBriefFile(pDir, body, markSelfWrite)
      invalidate(row.id)
      const detail = loadProject(row).detail!
      core.scroll.append({
        type: 'brief.written',
        actor,
        project: row.id,
        summary: `Updated brief for ${detail.name}`,
        data: {
          file: '.project/BRIEF.md',
          bytes: Buffer.byteLength(body, 'utf8'),
          ...(history ? { history } : {}),
        },
      })
      return {
        brief: detail.brief,
        file: '.project/BRIEF.md',
        ...(history ? { history } : {}),
      }
    },

    writeSpec(project: string, input: WriteSpecInput, actor?: Actor): WrittenSpec {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      const specId = assertSpecSlug(input.id)
      const filePath = safeJoin(projectDir(row.path), 'specs', `${specId}.md`)
      markSelfWrite(filePath)
      const written = writeSpecFile(filePath, { ...input, id: specId })
      const orphanedNodes = flagOrphanedRungs(
        row.id,
        specId,
        written.removed.map((m) => m.id),
      )
      invalidate(row.id)

      const detail = loadProject(row).detail!
      const spec = detail.specs.find((s) => s.id === specId)
      if (!spec) throw new ToolError(`Failed to load written spec: ${specId}`, 500)

      const recordedDelta = deltas.recordDirectEdit(
        row.id,
        specId,
        written,
        {
          title: spec.title,
          intro: typeof input.body === 'string' ? input.body.trim() : '',
          reason: input.reason,
        },
        actor,
      )

      const removedWithCiters: RemovedMust[] = written.removed.map((m) => {
        const ref = `${specId}#${m.id}`
        const citedBy = detail.plan.filter((n) => n.specs.includes(ref)).map((n) => n.id)
        return { id: m.id, text: m.text, ref, citedBy }
      })

      const relFile = `.project/specs/${specId}.md`
      core.scroll.append({
        type: 'spec.written',
        actor,
        project: row.id,
        summary: `Wrote spec ${specId}: ${spec.title} (${spec.musts.length} musts)`,
        data: {
          spec: specId,
          file: relFile,
          title: spec.title,
          musts: spec.musts.length,
          changed: written.changed.map((c) => c.id),
          removed: removedWithCiters.map((r) => r.id),
          ...(recordedDelta ? { delta: recordedDelta.id } : {}),
          ...(orphanedNodes.length > 0 ? { orphanedNodes } : {}),
        },
      })

      return {
        ...spec,
        file: relFile,
        removed: removedWithCiters,
        ...(recordedDelta ? { delta: recordedDelta.id } : {}),
        ...(orphanedNodes.length > 0 ? { orphanedNodes } : {}),
      }
    },

    readSpec(project: string, id?: string): any {
      const row = getRowOrThrow(project)
      const specs = loadProject(row).detail!.specs
      if (id === undefined) return specs
      assertSafeId(id, 'spec id')
      const spec = specs.find((s) => s.id === id)
      if (!spec) throw new ToolError(`Spec not found: ${id}`, 404)
      return spec
    },

    proposeSpecDelta(project: string, input: ProposeDeltaInput, actor: Actor, ctx?: { errand?: string }): SpecDelta {
      return deltas.propose(project, input, actor, ctx)
    },

    applySpecDelta(deltaId: string, actor: Actor, opts?: { project?: string; petition?: string }): AppliedDeltaResult {
      return deltas.apply(deltaId, actor, opts)
    },

    rejectSpecDelta(deltaId: string, actor: Actor, opts?: { project?: string; reason?: string }): SpecDelta {
      return deltas.reject(deltaId, actor, opts)
    },

    listSpecDeltas(project: string, specId?: string, state?: SpecDeltaState): SpecDelta[] {
      return deltas.list(project, specId, state)
    },

    getSpecDelta(project: string, deltaId: string): SpecDelta | null {
      return deltas.get(project, deltaId)
    },

    specHistory(project: string, specId: string): SpecHistoryEntry[] {
      return deltas.history(project, specId)
    },

    rescanSpecDeltas(project?: string): SpecDelta[] {
      return deltas.rescan(project)
    },

    gaps(project: string): PlanGaps {
      const row = getRowOrThrow(project)
      const cache = loadProject(row)
      return computePlanGaps(cache.rawPlan, cache.detail!.plan, cache.leafIds, cache.detail!.specs)
    },

    node(project: string, id: string, opts?: { includeMerged?: boolean }): AnyPlanNode | undefined {
      assertSafeId(project, 'project id')
      assertSafeId(id, 'node id')
      const row = qById.get(project) as ProjectRow | undefined
      if (!row) return undefined
      if (!existsSync(projectDir(row.path))) {
        throw new ToolError(`Project directory missing on disk: ${row.path}`, 404)
      }
      const cache = loadProject(row)
      const active = cache.detail!.plan.find((n) => n.id === id)
      if (active) return active
      if (opts?.includeMerged) return cache.merged.find((m) => m.id === id)
      return undefined
    },

    ready(project: string): PlanNode[] {
      const row = getRowOrThrow(project)
      return loadProject(row).ready
    },

    readPlan(project: string, opts?: { includeMerged?: boolean }): AnyPlanNode[] {
      const row = getRowOrThrow(project)
      const cache = loadProject(row)
      return opts?.includeMerged ? cache.allNodes : cache.detail!.plan
    },

    readNodeWithAncestors(project: string, nodeId: string, opts?: { includeMerged?: boolean }) {
      assertSafeId(nodeId, 'node id')
      const row = getRowOrThrow(project)
      const cache = loadProject(row)
      const active = cache.detail!.plan.find((n) => n.id === nodeId)
      if (active) {
        const ancestors = getAncestors(cache.detail!.plan, nodeId)
        if (opts?.includeMerged) {
          const merged = cache.merged.filter((m) => m.mergedInto === nodeId)
          return { node: active, ancestors, merged }
        }
        return { node: active, ancestors }
      }
      const mergedNode = cache.merged.find((m) => m.id === nodeId)
      if (mergedNode) {
        if (!opts?.includeMerged) {
          throw new ToolError(
            `Plan node ${nodeId} was merged into ${mergedNode.mergedInto || 'another step'} (pass includeMerged: true to read it)`,
            404,
          )
        }
        return { node: mergedNode, ancestors: getAncestors(cache.allNodes, nodeId) }
      }
      throw new ToolError(`Plan node not found: ${nodeId}`, 404)
    },

    createNode(project: string, input: CreateNodeInput, actor?: Actor): CreatedPlanNode {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      if (typeof input.title !== 'string' || !input.title.trim()) {
        throw new ToolError('title is required', 400)
      }
      const parent = input.parent ? assertSafeId(input.parent, 'parent node id') : undefined
      const after = input.after ? assertSafeId(input.after, 'after node id') : undefined
      const lane = input.lane !== undefined ? validateLane(input.lane) : 'agent'
      const size = input.size !== undefined ? validateSize(input.size) : undefined
      const status = input.status !== undefined ? validateStatus(input.status) : 'todo'
      const outcome = typeof input.outcome === 'string' ? input.outcome : ''
      const specs = Array.isArray(input.specs) ? input.specs.map(String) : []
      const body = typeof input.body === 'string' ? input.body : ''
      const step = cleanStepFields(input)
      if (status === 'done' && !step.done_at) step.done_at = core.now()

      const cache = loadProject(row)
      const { id, warning } = nextNodeId(cache.allNodes, parent, parent ? [] : core.services.goals?.reserved?.(row.id))
      assertSafeId(id, 'node id')

      const newNode: PlanNode = {
        id,
        title: input.title.trim(),
        status,
        lane,
        outcome,
        specs,
        body,
        ...(parent ? { parent } : {}),
        ...(after ? { after } : {}),
        ...(size ? { size } : {}),
        ...(input.worker ? { worker: String(input.worker) } : {}),
        ...(input.done_when ? { done_when: String(input.done_when) } : {}),
        ...(step.due ? { due: step.due } : {}),
        ...(step.waiting_on ? { waitingOn: step.waiting_on } : {}),
        ...(step.check_back ? { checkBack: step.check_back } : {}),
        ...(step.cost != null ? { cost: step.cost } : {}),
        ...(step.spent != null ? { spent: step.spent } : {}),
        ...(step.hours != null ? { hours: step.hours } : {}),
        ...(step.hours_done != null ? { hoursDone: step.hours_done } : {}),
        ...(step.proof?.length ? { proof: step.proof } : {}),
        ...(step.files?.length ? { files: step.files } : {}),
        ...(step.done_at ? { doneAt: step.done_at } : {}),
      }

      const filePath = safeJoin(projectDir(row.path), 'plan', `${id}.md`)
      markSelfWrite(filePath)
      writeNewPlanNodeFile(filePath, newNode)
      invalidate(row.id)

      const updated = loadProject(row).detail!.plan.find((n) => n.id === id) ?? newNode
      core.scroll.append({
        type: 'plan.node.created',
        actor,
        project: row.id,
        summary: `Created plan node ${id}: ${updated.title}`,
        data: { node: id, parent, title: updated.title },
      })
      return warning ? { ...updated, warning } : updated
    },

    putNodes(project: string, nodes: PlanNode[], actor?: Actor): void {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      const files = nodes.map((n) => ({ n, file: safeJoin(projectDir(row.path), 'plan', `${assertSafeId(n.id, 'node id')}.md`) }))
      const taken = files.find((f) => existsSync(f.file))
      if (taken) throw new ToolError(`Plan node ${taken.n.id} already exists`, 409)
      for (const { n, file } of files) { markSelfWrite(file); writeNewPlanNodeFile(file, n) }
      invalidate(row.id)
      for (const n of nodes) core.scroll.append({ type: 'plan.node.created', actor, project: row.id, summary: `Created plan node ${n.id}: ${n.title}`, data: { node: n.id, parent: n.parent, title: n.title } })
    },

    updateNode(project: string, nodeId: string, patch: PlanNodePatch, actor?: Actor): PlanNode {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      assertSafeId(nodeId, 'node id')
      const filePath = safeJoin(projectDir(row.path), 'plan', `${nodeId}.md`)
      if (!existsSync(filePath)) {
        throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      }
      const currentNode = parsePlanNode(readFileSync(filePath, 'utf8'), nodeId)
      if (isMergedNode(currentNode)) {
        throw new ToolError(
          `Plan node ${nodeId} was merged into ${currentNode.mergedInto || 'another step'} and is kept read-only for history.`,
          409,
        )
      }

      const clean: PlanNodePatch = {}
      if (patch.parent !== undefined) {
        clean.parent = patch.parent ? assertSafeId(patch.parent, 'parent node id') : null
      }
      if (patch.after !== undefined) {
        clean.after = patch.after ? assertSafeId(patch.after, 'after node id') : null
      }
      if (patch.title !== undefined) {
        if (typeof patch.title !== 'string' || !patch.title.trim()) {
          throw new ToolError('title must be a non-empty string', 400)
        }
        clean.title = patch.title.trim()
      }
      if (patch.status !== undefined) clean.status = validateStatus(patch.status)
      if (patch.size !== undefined) clean.size = patch.size ? validateSize(patch.size) : null
      if (patch.lane !== undefined) clean.lane = validateLane(patch.lane)
      if (patch.worker !== undefined) clean.worker = patch.worker ?? null
      if (patch.outcome !== undefined) clean.outcome = String(patch.outcome)
      if (patch.done_when !== undefined) clean.done_when = patch.done_when ?? null
      if (patch.specs !== undefined) {
        if (!Array.isArray(patch.specs)) throw new ToolError('specs must be an array', 400)
        clean.specs = patch.specs.map(String)
        const prevNode = parsePlanNode(readFileSync(filePath, 'utf8'), nodeId)
        if (prevNode.orphan || (prevNode.orphanedSpecs && prevNode.orphanedSpecs.length > 0)) {
          const remaining = (prevNode.orphanedSpecs ?? []).filter((ref) => clean.specs!.includes(ref))
          if (remaining.length === 0) {
            clean.orphan = null
            clean.orphaned_specs = null
          } else {
            clean.orphaned_specs = remaining
          }
        }
      }
      if (patch.orphan !== undefined) {
        clean.orphan = patch.orphan ? true : null
        if (!patch.orphan) clean.orphaned_specs = null
      }
      if (patch.errand !== undefined) {
        clean.errand = patch.errand ? assertSafeId(patch.errand, 'errand id') : null
      }
      if (patch.body !== undefined) clean.body = String(patch.body)
      Object.assign(clean, cleanStepFields(patch as Record<string, unknown>))
      for (const k of ['needs', 'kind', 'guess', 'question', 'options', 'answer', 'look_in', 'trouble'] as const) if (patch[k] !== undefined) (clean as any)[k] = patch[k]
      const wasDone = currentNode.status === 'done'
      if (clean.status !== undefined && clean.done_at === undefined) {
        if (clean.status === 'done' && !wasDone) clean.done_at = core.now()
        else if (clean.status !== 'done' && currentNode.doneAt) clean.done_at = null
      }

      markSelfWrite(filePath)
      updatePlanNodeFile(filePath, nodeId, clean)
      invalidate(row.id)

      const updated = loadProject(row).detail!.plan.find((n) => n.id === nodeId)!
      // A step you did yourself goes into the chronicle in your words; an errand's Seal writes its own line.
      if (actor?.kind === 'you' && clean.status === 'done' && !wasDone && updated.lane === 'you') {
        service.appendLedger(row.id, { node: nodeId, text: `Done: ${updated.title}` }, actor)
      }
      core.scroll.append({
        type: 'plan.node.updated',
        actor,
        project: row.id,
        errand: updated.errand,
        summary: `Updated plan node ${nodeId} (${updated.status})`,
        data: { node: nodeId, fields: Object.keys(clean), status: updated.status },
      })
      return updated
    },

    deleteNode(project: string, nodeId: string, actor?: Actor): { ok: true } {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      assertSafeId(nodeId, 'node id')
      const filePath = safeJoin(projectDir(row.path), 'plan', `${nodeId}.md`)
      if (!existsSync(filePath)) {
        throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      }
      markSelfWrite(filePath)
      unlinkSync(filePath)
      invalidate(row.id)

      core.scroll.append({
        type: 'plan.node.removed',
        actor,
        project: row.id,
        summary: `Removed plan node ${nodeId}`,
        data: { node: nodeId },
      })
      return { ok: true }
    },

    mergeNodes(project: string, input: MergeNodesInput, actor?: Actor): MergeNodesResult {
      assertCanMerge(actor, project)
      const row = getRowOrThrow(project)

      const keepId = parseMergeNodeRef(input.keep, row.id, 'keep')
      if (!Array.isArray(input.merge) || input.merge.length === 0) {
        throw new ToolError('merge must be a non-empty array of plan node ids', 400)
      }
      const mergedIds: string[] = []
      const seenMerge = new Set<string>()
      for (const rawId of input.merge) {
        const id = parseMergeNodeRef(rawId, row.id, 'merge node')
        if (id === keepId) {
          throw new ToolError(`Cannot merge a step into itself: ${keepId}`, 400)
        }
        if (!seenMerge.has(id)) {
          seenMerge.add(id)
          mergedIds.push(id)
        }
      }

      const cache = loadProject(row)
      const rawActiveById = new Map(cache.rawPlan.map((n) => [n.id, n]))
      const mergedById = new Map(cache.merged.map((m) => [m.id, m]))

      const findNodeInOtherProject = (nodeId: string): string | undefined => {
        const allRows = qAll.all() as unknown as ProjectRow[]
        for (const other of allRows) {
          if (other.id === row.id) continue
          const otherPlanFile = safeJoin(projectDir(other.path), 'plan', `${nodeId}.md`)
          if (existsSync(otherPlanFile)) return other.id
        }
        return undefined
      }

      if (mergedById.has(keepId)) {
        throw new ToolError(
          `Cannot merge into step '${keepId}' because it is already merged into '${mergedById.get(keepId)!.mergedInto}'.`,
          409,
        )
      }
      const keepRaw = rawActiveById.get(keepId)
      if (!keepRaw) {
        const other = findNodeInOtherProject(keepId)
        if (other) {
          throw new ToolError(
            `Cannot merge plan step '${keepId}' across projects (belongs to project '${other}').`,
            400,
          )
        }
        throw new ToolError(`Plan node not found: ${keepId}`, 404)
      }

      const mergedNodes: PlanNode[] = []
      for (const mId of mergedIds) {
        if (mergedById.has(mId)) {
          throw new ToolError(
            `Plan step '${mId}' is already merged into '${mergedById.get(mId)!.mergedInto}'.`,
            409,
          )
        }
        const mNode = rawActiveById.get(mId)
        if (!mNode) {
          const other = findNodeInOtherProject(mId)
          if (other) {
            throw new ToolError(
              `Cannot merge plan step '${mId}' across projects (belongs to project '${other}').`,
              400,
            )
          }
          throw new ToolError(`Plan node not found: ${mId}`, 404)
        }
        mergedNodes.push(mNode)
      }

      const mergeSet = new Set(mergedIds)
      const ancestor = findMergedAncestor(keepId, mergeSet, rawActiveById)
      if (ancestor) {
        throw new ToolError(`Cannot merge step '${ancestor}' into its own descendant '${keepId}'.`, 400)
      }

      const force = Boolean(input.force)
      const running = findRunningErrands(core, row.id, mergedNodes)
      if (running.length > 0) {
        if (!force) {
          throw new ToolError(
            `Cannot merge step '${running[0].node}' while errand '${running[0].errand}' is running (pass force: true as an owner to override).`,
            409,
          )
        }
        if (!isOwner(actor)) {
          throw new ToolError('Only an owner may force-merge a step with a running errand.', 403)
        }
      }

      const pDir = projectDir(row.path)
      const mergedAt = core.now()
      const movedChildren: string[] = []
      const movedLinks: string[] = []

      // 1. Reparent children and rewrite incoming `after` links on remaining active nodes.
      const sortedActive = [...cache.rawPlan].sort((a, b) => compareNodeIds(a.id, b.id))
      for (const n of sortedActive) {
        if (n.id === keepId || mergeSet.has(n.id)) continue
        const patch: PlanNodePatch = {}
        if (n.parent && mergeSet.has(n.parent)) {
          patch.parent = keepId
          movedChildren.push(n.id)
        }
        if (n.after && mergeSet.has(n.after)) {
          patch.after = keepId
          movedLinks.push(n.id)
        }
        if (patch.parent !== undefined || patch.after !== undefined) {
          const fp = safeJoin(pDir, 'plan', `${n.id}.md`)
          markSelfWrite(fp)
          updatePlanNodeFile(fp, n.id, patch)
        }
      }

      // 2. Rebind claimed errands onto keep.
      const { movedErrands, primaryErrand, primaryWorker, hasRunning } = rebindMergedErrands(
        core,
        row.id,
        keepId,
        mergedNodes,
        mergedAt,
      )

      // 3. Merge specs, upstream `after`, errand, and "Merged from" description onto keep.
      const specSet = new Set(keepRaw.specs)
      const movedSpecs: string[] = []
      const seenMovedSpec = new Set<string>()
      for (const m of mergedNodes) {
        for (const ref of m.specs) {
          if (!seenMovedSpec.has(ref)) {
            seenMovedSpec.add(ref)
            movedSpecs.push(ref)
          }
          specSet.add(ref)
        }
      }

      const keepPatch: PlanNodePatch = {
        specs: [...specSet],
        body: appendMergedFromBody(keepRaw.body, mergedNodes),
      }

      if (!keepRaw.outcome.trim()) {
        const firstOutcome = mergedNodes.find((m) => m.outcome.trim())?.outcome.trim()
        if (firstOutcome) keepPatch.outcome = firstOutcome
      }

      const keepAfterWasMerged = Boolean(keepRaw.after && mergeSet.has(keepRaw.after))
      if (keepAfterWasMerged || !keepRaw.after) {
        const inheritedAfter = mergedNodes.find(
          (m) =>
            m.after &&
            m.after !== keepId &&
            !mergeSet.has(m.after) &&
            !afterReaches(m.after, keepId, rawActiveById, mergeSet),
        )?.after
        if (inheritedAfter) {
          keepPatch.after = inheritedAfter
          if (!movedLinks.includes(keepId)) movedLinks.push(keepId)
        } else if (keepAfterWasMerged) {
          keepPatch.after = null
        }
      }

      if (!keepRaw.errand && primaryErrand) {
        keepPatch.errand = primaryErrand
      }
      if (!keepRaw.worker && primaryWorker) {
        keepPatch.worker = primaryWorker
      }
      if (hasRunning && (keepRaw.status === 'todo' || keepRaw.status === 'ready')) {
        keepPatch.status = 'working'
      }

      const keepPath = safeJoin(pDir, 'plan', `${keepId}.md`)
      markSelfWrite(keepPath)
      updatePlanNodeFile(keepPath, keepId, keepPatch)

      // 4. Mark merged nodes as `merged` into keep (kept on disk for history).
      for (const mId of mergedIds) {
        const fp = safeJoin(pDir, 'plan', `${mId}.md`)
        markSelfWrite(fp)
        markPlanNodeMergedFile(fp, keepId, mergedAt)
      }

      // 5. Rewrite Orison note mentions (outcomes, frontmatter, explicit body refs).
      const movedNotes = moveNoteMentions(core, row.id, keepId, mergedIds, actor)

      // 6. Reload cache and append one `plan.node.merged` Scroll line.
      invalidate(row.id)
      const updatedCache = loadProject(row)
      const updatedKeep = updatedCache.detail!.plan.find((n) => n.id === keepId)!
      const mergedResult = mergedIds
        .map((id) => updatedCache.merged.find((m) => m.id === id))
        .filter((m): m is MergedPlanNode => Boolean(m))

      core.scroll.append({
        type: 'plan.node.merged',
        actor,
        project: row.id,
        errand: updatedKeep.errand,
        summary: `Merged plan ${mergedIds.length === 1 ? 'step' : 'steps'} ${mergedIds.join(', ')} into ${keepId} (${updatedKeep.title})`,
        data: {
          keep: keepId,
          merged: mergedIds,
          movedChildren,
          movedLinks,
          movedErrands,
          movedSpecs,
          movedNotes,
          ...(force ? { force: true } : {}),
        },
      })

      return {
        keep: updatedKeep,
        merged: mergedResult,
        moved: {
          children: movedChildren,
          links: movedLinks,
          errands: movedErrands,
          specs: movedSpecs,
          notes: movedNotes,
        },
      }
    },

    claimNode(project: string, nodeId: string, opts = {}, actor?: Actor): PlanNode {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      assertSafeId(nodeId, 'node id')
      const filePath = safeJoin(projectDir(row.path), 'plan', `${nodeId}.md`)
      if (!existsSync(filePath)) {
        throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      }

      // Synchronous read -> check -> atomic write ensures no race between concurrent callers.
      const rawNode = parsePlanNode(readFileSync(filePath, 'utf8'), nodeId)
      if (isMergedNode(rawNode)) {
        throw new ToolError(`Cannot claim merged plan node: ${nodeId}`, 409)
      }

      const loaded = loadProject(row)
      if (!loaded.leafIds.has(nodeId)) {
        throw new ToolError(`Cannot claim non-leaf node: ${nodeId}`, 409)
      }
      if (rawNode.status !== 'todo' && rawNode.status !== 'ready') {
        throw new ToolError(`Node ${nodeId} is already ${rawNode.status}`, 409)
      }
      const planById = new Map((loaded.detail?.plan ?? []).map((n) => [n.id, n]))
      const seenAnc = new Set<string>()
      let anc: PlanNode | undefined = planById.get(nodeId) ?? rawNode
      while (anc && !seenAnc.has(anc.id)) {
        seenAnc.add(anc.id)
        for (const need of needsOf(anc)) {
          const dep = planById.get(need)
          if (!dep || dep.status !== 'done') {
            throw new ToolError(
              `Cannot claim node ${nodeId}: dependency ${need}${anc.id !== nodeId ? ` (via parent ${anc.id})` : ''} is ${dep ? dep.status : 'missing'}`,
              409,
            )
          }
        }
        anc = anc.parent ? planById.get(anc.parent) : undefined
      }

      const patch: PlanNodePatch = { status: 'working' }
      if (opts.worker !== undefined) patch.worker = opts.worker
      if (opts.errand !== undefined) patch.errand = assertSafeId(opts.errand, 'errand id')

      markSelfWrite(filePath)
      updatePlanNodeFile(filePath, nodeId, patch)
      invalidate(row.id)

      const updated = loadProject(row).detail!.plan.find((n) => n.id === nodeId)!
      core.scroll.append({
        type: 'plan.node.updated',
        actor,
        project: row.id,
        errand: updated.errand,
        summary: `Claimed plan node ${nodeId}`,
        data: { node: nodeId, status: 'working', claimed: true },
      })
      return updated
    },

    setNodeStatus(project: string, node: string, status: NodeStatus, errand?: string, actor?: Actor): PlanNode {
      const patch: PlanNodePatch = { status: validateStatus(status) }
      if (errand !== undefined) patch.errand = errand
      return service.updateNode(project, node, patch, actor)
    },

    appendLedger(project, line, actor) {
      const row = getRowOrThrow(project)
      const filePath = safeJoin(projectDir(row.path), 'LEDGER.md')
      markSelfWrite(filePath)
      const entry = appendLedgerFile(filePath, line, core.now())
      invalidate(row.id)
      core.scroll.append({
        type: 'ledger.appended',
        actor,
        project: row.id,
        summary: entry.node ? `Ledger [${entry.node}]: ${entry.text}` : `Ledger: ${entry.text}`,
        data: { node: entry.node, text: entry.text, ts: entry.ts },
      })
      return entry
    },

    ledger(project: string, limit?: number): LedgerLine[] {
      const row = getRowOrThrow(project)
      const lines = loadProject(row).detail!.ledger
      if (limit != null && limit > 0) return lines.slice(-limit)
      return lines
    },

    appendDecision(project, d, actor) {
      const row = getRowOrThrow(project)
      if (typeof d.question !== 'string' || !d.question.trim()) {
        throw new ToolError('Decision question is required', 400)
      }
      if (typeof d.answer !== 'string' || !d.answer.trim()) {
        throw new ToolError('Decision answer is required', 400)
      }
      const filePath = safeJoin(projectDir(row.path), 'decisions.md')
      markSelfWrite(filePath)
      const entry = appendDecisionFile(filePath, d, core.now())
      invalidate(row.id)
      core.scroll.append({
        type: 'decision.recorded',
        actor,
        project: row.id,
        summary: `Decision: ${entry.question}`,
        data: { petition: entry.petition, ts: entry.ts },
      })
      return entry
    },

    remembrance: {
      scopeFor: remembranceScopeFor,

      read(project: string, subject?: string, actor?: Actor): any {
        const target = resolveRemembranceDir(project, actor)
        if (target.isPersonal && target.dir) {
          if (subject === undefined) {
            if (!existsSync(target.dir)) return []
            return readdirSync(target.dir)
              .filter((f) => f.endsWith('.md') && !f.includes('.tmp.'))
              .sort()
              .map((f) => ({
                subject: f.slice(0, -3),
                body: readFileSync(join(target.dir!, f), 'utf8'),
              }))
          }
          assertSafeId(subject, 'remembrance subject')
          const filePath = safeJoin(target.dir, `${subject}.md`)
          if (!existsSync(filePath)) return undefined
          return readFileSync(filePath, 'utf8')
        }
        const row = getRowOrThrow(target.scope)
        if (subject === undefined) {
          return loadProject(row).detail!.remembrance
        }
        assertSafeId(subject, 'remembrance subject')
        const filePath = safeJoin(projectDir(row.path), 'remembrance', `${subject}.md`)
        if (!existsSync(filePath)) return undefined
        return readFileSync(filePath, 'utf8')
      },

      write(project: string, subject: string, body: string, actor?: Actor) {
        assertCanWrite(actor)
        assertSafeId(subject, 'remembrance subject')
        if (typeof body !== 'string') throw new ToolError('body must be a string', 400)
        const target = resolveRemembranceDir(project, actor)
        if (target.isPersonal && target.dir) {
          mkdirSync(target.dir, { recursive: true })
          const filePath = safeJoin(target.dir, `${subject}.md`)
          writeFileAtomic(filePath, body)
          const audience = target.ownerUser ? [target.ownerUser] : ['*owner']
          core.scroll.append({
            type: 'remembrance.updated',
            actor,
            summary: `Updated personal remembrance '${subject}'`,
            data: { subject, scope: target.scope, audience },
          })
          return { subject, body, scope: target.scope }
        }
        const row = getRowOrThrow(target.scope)
        const filePath = safeJoin(projectDir(row.path), 'remembrance', `${subject}.md`)
        markSelfWrite(filePath)
        writeFileAtomic(filePath, body)
        invalidate(row.id)
        core.scroll.append({
          type: 'remembrance.updated',
          actor,
          project: row.id,
          summary: `Updated remembrance '${subject}'`,
          data: { subject },
        })
        return { subject, body }
      },

      list(project: string, actor?: Actor) {
        const target = resolveRemembranceDir(project, actor)
        if (target.isPersonal) {
          return service.remembrance.read(target.scope, undefined, actor)
        }
        const row = getRowOrThrow(target.scope)
        return loadProject(row).detail!.remembrance
      },
    },

    checkNode(project: string, nodeId: string, index: number, done: boolean, actor?: Actor): PlanNode {
      assertCanWrite(actor)
      const row = getRowOrThrow(project)
      assertSafeId(nodeId, 'node id')
      if (typeof done !== 'boolean') throw new ToolError('done must be true or false', 400)
      const filePath = safeJoin(projectDir(row.path), 'plan', `${nodeId}.md`)
      if (!existsSync(filePath)) throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      const raw = readFileSync(filePath, 'utf8')
      const { content } = splitFrontmatter(raw)
      const next = toggleCheckInRaw(raw, raw.length - content.length, Number(index), done)
      if (next !== raw) {
        markSelfWrite(filePath)
        writeFileAtomic(filePath, next)
        invalidate(row.id)
      }
      const updated = loadProject(row).detail!.plan.find((n) => n.id === nodeId)
      if (!updated) throw new ToolError(`Plan node not found: ${nodeId}`, 404)
      if (next !== raw) {
        core.scroll.append({
          type: 'plan.node.updated',
          actor,
          project: row.id,
          summary: `${done ? 'Ticked' : 'Unticked'} a check on step ${nodeId} (${updated.checks?.done ?? 0} of ${updated.checks?.total ?? 0})`,
          data: { node: nodeId, fields: ['body'], status: updated.status, check: index, done },
        })
      }
      return updated
    },

    mine(actor?: Actor): MineItem[] {
      const today = localDay()
      const items: MineItem[] = []
      for (const row of qAll.all() as unknown as ProjectRow[]) {
        if (actor && !canAccessProject(row.id, actor)) continue
        if (!existsSync(projectDir(row.path))) continue
        const cache = loadProject(row)
        const d = cache.detail!
        if (d.status === 'archived' || d.status === 'done') continue
        const next = nextStep(d.plan, cache.leafIds)
        const found = mineFor({ id: d.id, name: d.name, plan: d.plan, leafIds: cache.leafIds, nextId: next?.id }, today)
        items.push(...(core.services.goals?.mine?.(row.id, found, today) ?? found))
      }
      return sortMine(items)
    },

    files: projectFiles,

    parts: {
      list(project: string): Part[] {
        const row = getRowOrThrow(project)
        return loadProject(row).detail!.parts ?? []
      },
      add(project: string, input: PartInput, actor?: Actor): Part {
        assertCanWrite(actor)
        const row = getRowOrThrow(project)
        const file = safeJoin(projectDir(row.path), 'parts.yaml')
        markSelfWrite(file)
        const part = addPart(file, input ?? {})
        invalidate(row.id)
        core.scroll.append({
          type: 'part.added',
          actor,
          project: row.id,
          summary: `Added ${part.qty === 1 ? '' : `${part.qty} × `}${part.name} to the parts list`,
          data: { part: part.id, status: part.status },
        })
        return part
      },
      update(project: string, partId: string, input: PartInput, actor?: Actor): Part {
        assertCanWrite(actor)
        const row = getRowOrThrow(project)
        const file = safeJoin(projectDir(row.path), 'parts.yaml')
        markSelfWrite(file)
        const { before, after } = updatePart(file, String(partId), input ?? {})
        invalidate(row.id)
        if (before && before.status !== after.status) {
          core.scroll.append({
            type: 'part.updated',
            actor,
            project: row.id,
            summary: partStatusSummary(after),
            data: { part: after.id, from: before.status, status: after.status },
          })
        }
        return after
      },
      remove(project: string, partId: string, actor?: Actor): { ok: true } {
        assertCanWrite(actor)
        const row = getRowOrThrow(project)
        const file = safeJoin(projectDir(row.path), 'parts.yaml')
        markSelfWrite(file)
        const gone = removePart(file, String(partId))
        invalidate(row.id)
        core.scroll.append({
          type: 'part.removed',
          actor,
          project: row.id,
          summary: `Took ${gone?.name ?? partId} off the parts list`,
          data: { part: partId },
        })
        return { ok: true }
      },
    },

    todos: {
      list(project: string): TodoView {
        return readTodoFile(homeFile(project, 'TODO.md').file)
      },
      add(project, input, actor) {
        const { view, texts, list } = writeHome(project, 'TODO.md', actor, (file) => addTodos(file, input ?? {}))
        logTodo('todo.added', project, actor, texts.length === 1
          ? `Added “${short(texts[0])}” to the to-do list under ${list}`
          : `Added ${texts.length} things to the to-do list under ${list}`, { list, count: texts.length })
        return view
      },
      update(project, todoId, patch, actor) {
        const out = writeHome(project, 'TODO.md', actor, (file) => updateTodo(file, String(todoId), patch ?? {}))
        if (out.kind) {
          const what = short(out.text)
          const summary = out.kind === 'done' ? `Ticked off “${what}”`
            : out.kind === 'undone' ? `Put “${what}” back on the to-do list`
            : out.kind === 'moved' ? `Moved “${what}” on the to-do list (${out.list})`
            : `Reworded a to-do: “${what}”`
          logTodo(out.kind === 'done' ? 'todo.done' : 'todo.updated', project, actor, summary, { list: out.list })
        }
        return out.view
      },
      remove(project, todoId, actor) {
        const { view, text } = writeHome(project, 'TODO.md', actor, (file) => removeTodo(file, String(todoId)))
        logTodo('todo.removed', project, actor, `Took “${short(text)}” off the to-do list`)
        return view
      },
      clear(project, actor) {
        const { view, texts } = writeHome(project, 'TODO.md', actor, clearTodos)
        if (texts.length) {
          service.appendLedger(project, { text: `Done: ${texts.join('; ')}` }, actor)
          logTodo('todo.cleared', project, actor, `Cleared ${texts.length} finished ${texts.length === 1 ? 'thing' : 'things'} from the to-do list`, { count: texts.length })
        }
        return view
      },
      sent(project, todoId, errandId, actor) {
        assertSafeId(errandId, 'errand id')
        const { view, text } = writeHome(project, 'TODO.md', actor, (file) => setTodoErrand(file, String(todoId), errandId))
        logTodo('todo.updated', project, actor, `Sent a worker to do “${short(text)}”`, { errand: errandId })
        return view
      },
      promoted(project, todoId, nodeId, actor) {
        const { view, text } = writeHome(project, 'TODO.md', actor, (file) => removeTodo(file, String(todoId)))
        logTodo('todo.removed', project, actor, `Moved “${short(text)}” from the to-do list to the plan as step ${nodeId}`, { node: nodeId })
        return view
      },
    },

    resources: {
      list(project: string): Resource[] {
        const { file } = homeFile(project, 'resources.yaml')
        return existsSync(file) ? parseResourcesYaml(readFileSync(file, 'utf8')) : []
      },
      add(project, input, actor) {
        const res = writeHome(project, 'resources.yaml', actor, (file) => addResource(file, input ?? {}))
        logResource('resource.added', project, actor, `Kept “${short(res.label)}” with the project`, res.id)
        return res
      },
      update(project, resourceId, input, actor) {
        const res = writeHome(project, 'resources.yaml', actor, (file) => updateResource(file, String(resourceId), input ?? {}))
        logResource('resource.updated', project, actor, `Changed the resource “${short(res.label)}”`, res.id)
        return res
      },
      remove(project, resourceId, actor) {
        const gone = writeHome(project, 'resources.yaml', actor, (file) => removeResource(file, String(resourceId)))
        logResource('resource.removed', project, actor, `Removed the resource “${short(gone?.label ?? String(resourceId))}”`, String(resourceId))
        return { ok: true }
      },
    },

    attachRepo(project: string, path: string, actor: Actor): Project {
      if (!isOwner(actor)) throw new ToolError('Only an owner may attach a repository.', 403)
      const row = getRowOrThrow(project)
      if (!isKeptPath(row.path) || holdsWork(row.path)) {
        throw new ToolError('This project already has a repository.', 409)
      }
      if (typeof path !== 'string' || !path.trim()) throw new ToolError('Say which folder the repository is in.', 400)
      const target = resolve(path.trim().replace(/^~(?=\/|$)/, homedir()))
      if (!statSafe(target)?.isDirectory() || !existsSync(join(target, '.git'))) {
        throw new ToolError('That folder is not a git repository. Point at the top folder of one.', 409)
      }
      const real = realPath(target)
      if (real.startsWith(realPath(core.config.dataDir) + sep)) {
        throw new ToolError('That folder is inside the hub\'s own data. Point at a repository of yours.', 409)
      }
      const taken = (qAll.all() as unknown as ProjectRow[]).find((r) => realPath(r.path) === real)
      if (taken) throw new ToolError(`That repository is already the project ${taken.name}.`, 409)
      const dest = projectDir(target)
      if (lstatSafe(dest)) {
        throw new ToolError('That repository already has a .project folder. Add it as its own project instead.', 409)
      }

      try {
        copyVerified(row.path, dest)
      } catch (err) {
        rmSync(dest, { recursive: true, force: true })
        console.error('[ladder] could not copy a project into its repository', err)
        throw new ToolError('The project could not be copied into the repository, so nothing was changed. Check the disk and try again.', 500)
      }

      stopWatching(row.id)
      qUpsert.run(row.id, row.name, target)
      caches.delete(row.id)
      fileCounts.delete(row.id)
      deltas.invalidateSignature(row.id)
      const moved: ProjectRow = { id: row.id, name: row.name, path: target }
      ensureWatcher(moved)
      const old = `${row.path}.attached-${new Date().toISOString().replace(/[:.]/g, '-')}`
      try {
        renameSync(row.path, old)
      } catch (err) {
        console.error('[ladder] attached, but the old folder could not be renamed', err)
      }
      const cache = loadProject(moved)
      const detail = cache.detail!
      core.scroll.append({
        type: 'project.attached',
        actor,
        project: row.id,
        summary: `Attached ${detail.name} to the repository at ${target}`,
        data: { path: target, from: row.path },
      })
      return toProject(detail, trackOf(moved, cache))
    },

    errandDir(project: string, errandId: string): string {
      const row = getRowOrThrow(project)
      assertSafeId(errandId, 'errand id')
      const dir = safeJoin(projectDir(row.path), 'errands', errandId)
      mkdirSync(dir, { recursive: true })
      return dir
    },

    closeWatchers() {
      offErrandDone()
      deltas.dispose()
      for (const w of watchers.values()) {
        try { w.close() } catch { /* ignore */ }
      }
      watchers.clear()
      for (const t of debounceTimers.values()) clearTimeout(t)
      debounceTimers.clear()
    },
  }

  return service
}
