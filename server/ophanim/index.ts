// Ophanim: durable errand runner, worker registry, settings, sandbox watchtower, worktree reaper, routes, and tools.
import { SYSTEM } from '../core/scroll.ts'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Actor, Errand, ErrandMessage, ErrandState, Petition, PlanNode, ScrollEvent, WorkerInfo, WorkerKind } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError, type ToolCtx } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'
import { readHandoffMarkdown } from './handoff.ts'
import { workerModelOpts } from '../choir/index.ts'
import { withPortAllocation } from './ports.ts'
import { buildErrandReplay, type BuildReplayOptions, type ErrandReplay } from './replay.ts'
import { getSandboxStatus, sandboxRequiredMessage, sandboxWatchtower } from './sandbox.ts'
import { answerWorkerQuestion, ScryerRun } from './scryer.ts'
import {
  defineOphanimSettings,
  getCloudMax,
  getDefaultWorker,
  getKeepWorktreeDays,
  getMaxMinutes,
  getSandboxMode,
  isWorkerSettingEnabled,
} from './settings.ts'
import {
  createOphanimStore,
  migrateOphanim,
  type ErrandProgress,
  type ErrandRecord,
  type OphanimErrand,
  type OphanimErrandDetail,
} from './store.ts'
import { defineVerifierSettings, type VerifierOptions } from './verifier.ts'
import { createTerminalManager, readErrandOutput, type OutputChunkEvent, type TerminalOptions } from './terminal.ts'
import {
  detectWorker,
  getWorkersInfo,
  includeMockWorker,
  getWorker,
  isCloudWorker,
  hubWorkers,
  clearWorkerDetectCache,
  RESERVED_WORKER_IDS,
} from './workers/index.ts'
import { deleteCustomAgent, listCustomAgents, migrateAgents, parseAgent, saveCustomAgent } from './workers/agents.ts'
import { readRegistry } from './workers/registry.ts'
import { talentOn } from '../talent/enabled.ts'
import { type GitCare, type Kept, fitBrief } from '../gitcare/index.ts'
import { getBranchCommits, getBranchDiff, mergeAndCleanup, removeWorktree } from './worktree.ts'

export interface CreateErrandInput {
  project: string
  title: string
  brief: string
  node?: string
  worker?: WorkerKind
  model?: string
  budget?: { tokens?: number; minutes?: number }
  start?: boolean
}

export interface ProgressInput {
  errand?: string
  done: string[]
  doing: string
  next: string[]
  blocked?: string
  percent?: number
}
export interface OphanimOptions extends TerminalOptions {}

export interface ErrandFilter { project?: string; state?: string; removed?: boolean | 'with' }

export interface OphanimService {
  create(input: CreateErrandInput, actor?: Actor): Promise<OphanimErrand>
  start(id: string, actor?: Actor): Promise<OphanimErrand>
  stop(id: string, actor?: Actor): Promise<OphanimErrand>
  /** Close an errand whose work was combined, or whose branch was removed, outside Miracle. */
  settledElsewhere(id: string, how: 'combined' | 'gone'): Promise<void>
  get(id: string): Promise<OphanimErrandDetail | null>
  /** Removed errands are left out unless asked for: `true` for only those, `'with'` for everything. */
  list(filter?: ErrandFilter): OphanimErrand[]
  remove(ids: string[], actor: Actor): Promise<OphanimErrand[]>
  putBack(ids: string[], actor: Actor): OphanimErrand[]
  replay(id: string, opts?: Omit<BuildReplayOptions, 'resolveProjectPath'>): Promise<ErrandReplay | null>
  message(id: string, text: string, actor?: Actor): Promise<ErrandMessage>
  reportProgress(input: ProgressInput, ctx: ToolCtx): ErrandProgress
  handoff(id: string): Promise<string>
  approve(id: string, actor: Actor): Promise<OphanimErrand>
  reject(id: string, reason: string, actor?: Actor): Promise<OphanimErrand>
  answerQuestion(id: string, question: string): Promise<{ answered: boolean; answer?: string; petitionId?: string }>
  workers(opts?: { bypassCache?: boolean }): Promise<WorkerInfo[]>
  /** The ids of the workers this hub offers, without probing any of them. */
  workerIds(): string[]
  /** Where a worker runs, or undefined for one that is not known. */
  workerWhere(id: string): 'local' | 'cloud' | undefined
  /** The worker an errand gets when nobody names one. */
  defaultWorker(): WorkerKind
  reapWorktrees(): Promise<number>
  readOutput(id: string, from?: number, limit?: number): OutputChunkEvent
  sweepIdleShells(): number
  /** Detach active runs without updating DB state (used by clean shutdown / restart tests). */
  dispose(): Promise<void>
}

let activeDispose: (() => Promise<void>) | null = null
let activeWatchCore: Core | null = null
let sandboxWatchRegistered = false

export interface OphanimOptions {
  verifier?: VerifierOptions
}

export function register(core: Core, opts: OphanimOptions = {}): void {
  if (activeDispose) {
    void activeDispose()
    activeDispose = null
  }

  migrateOphanim(core)
  migrateAgents(core)
  defineOphanimSettings(core)
  defineVerifierSettings(core)
  const store = createOphanimStore(core)
  const terminal = createTerminalManager(core, store, opts)

  const activeLocal = new Map<string, ScryerRun>()
  const activeCloud = new Map<string, ScryerRun>()
  let disposed = false

  // Register the `sandbox` Watchtower once (core.watch is process-wide; read latest core lazily).
  activeWatchCore = core
  if (!sandboxWatchRegistered) {
    sandboxWatchRegistered = true
    core.watch.add(() => [sandboxWatchtower(activeWatchCore ? getSandboxMode(activeWatchCore) : 'auto')])
  }

  function emitState(errand: Errand, from: ErrandState, to: ErrandState, actor?: Actor): void {
    if (to === 'done' || to === 'failed' || to === 'stopped') {
      terminal.closeErrandShell(errand.id, 'errand_ended', actor)
    }
    core.scroll.append({
      type: 'errand.state',
      actor: actor ?? { kind: 'system', id: 'ophanim' },
      project: errand.project,
      errand: errand.id,
      summary: `Errand "${errand.title}" ${from} -> ${to}`,
      data: { from, to },
    })
  }

  async function resolveProjectPath(projectId: string): Promise<string | undefined> {
    try {
      const p = await core.services.ladder?.get?.(projectId)
      if (p?.path) return p.path
    } catch { /* ignore */ }
    if (isAbsolute(projectId) && existsSync(projectId)) return projectId
    return undefined
  }

  /** Validate worker existence, installation, setting, and sandbox requirement before creating any worktree. */
  async function assertWorkerCanStart(workerId: WorkerKind): Promise<void> {
    const visible = hubWorkers(core)
    const def = visible.find((w) => w.id === workerId)
    if (!def) {
      throw new ToolError(`Unknown worker "${workerId}".`, 400)
    }

    const det = await detectWorker(core, workerId, { ...workerModelOpts(core), talentUrl: core.config.talentUrl, talentOn: talentOn(core) })
    if (!det.installed) {
      throw new ToolError(det.note ?? `${workerId} is not installed on this machine.`, 400)
    }

    if (!isWorkerSettingEnabled(core, workerId)) {
      throw new ToolError(`${workerId} is disabled in settings.`, 400)
    }

    const sbMode = getSandboxMode(core)
    const sbStatus = getSandboxStatus(sbMode)
    if (sbMode === 'required' && !sbStatus.available) {
      throw new ToolError(sandboxRequiredMessage(sbStatus), 400)
    }
  }

  function launchRun(errandId: string, initialPrompt?: string): void {
    if (disposed) return
    const rec = store.getRecord(errandId)
    if (!rec) return
    const cloud = isCloudWorker(core, rec.errand.worker)
    const map = cloud ? activeCloud : activeLocal
    if (map.has(errandId)) return

    const run = new ScryerRun(core, store, errandId, {
      onStateChange: (errand, from, to) => emitState(errand, from, to),
      onFinished: (id) => {
        activeLocal.delete(id)
        activeCloud.delete(id)
        if (!disposed) pumpScheduler()
      },
      onReschedule: () => {
        if (!disposed) pumpScheduler()
      },
      onRedirect: (id, words) => {
        if (!disposed) void redirect(id, words).catch((err) => redirectFailed(id, err))
      },
    }, opts.verifier)
    map.set(errandId, run)
    void run.start(initialPrompt)
  }

  function pumpScheduler(): void {
    if (disposed) return
    const cloudMax = getCloudMax(core)
    const queued = store.listRecords({ state: 'queued', wantRun: true, order: 'asc' })
    for (const rec of queued) {
      const cloud = isCloudWorker(core, rec.errand.worker)
      if (cloud) {
        if (activeCloud.size < cloudMax && !activeCloud.has(rec.errand.id)) {
          launchRun(rec.errand.id)
        }
      } else {
        if (activeLocal.size < 1 && !activeLocal.has(rec.errand.id)) {
          launchRun(rec.errand.id)
        }
      }
    }
  }

  async function reapWorktrees(): Promise<number> {
    const days = getKeepWorktreeDays(core)
    if (days <= 0) return 0
    const cutoff = Date.now() - days * 86_400_000
    let reaped = 0

    for (const rec of store.listRecords({ order: 'asc' })) {
      const e = rec.errand
      if (!e.worktree) continue
      if (!e.removedAt && e.state !== 'done' && e.state !== 'failed' && e.state !== 'stopped') continue
      const updatedMs = Math.max(new Date(e.updatedAt).getTime(), e.removedAt ? new Date(e.removedAt).getTime() : 0)
      if (!Number.isFinite(updatedMs) || updatedMs > cutoff) continue

      const projectPath = await resolveProjectPath(e.project)
      if (core.services.gitcare && projectPath) await core.services.gitcare.tidy(e.project, e.worktree, e.removedAt ? undefined : e.branch) // a removed errand can be put back, so its work stays
      if (existsSync(e.worktree)) {
        await removeWorktree(projectPath, e.worktree)
      }
      const errTmp = join(core.config.dataDir, 'tmp', e.id)
      if (existsSync(errTmp)) {
        try { rmSync(errTmp, { recursive: true, force: true }) } catch { /* ignore */ }
      }
      store.updateErrand(e.id, { worktree: null })
      store.addStep(e.id, 'worktree_reaped', { days })
      reaped++
    }
    return reaped
  }

  /** A project the hub keeps for you (no repository was named) has no code to work on unless it was made a git repository. */
  async function assertProjectHasRepository(projectId: string): Promise<void> {
    if (core.services.gitcare) {
      // Every project has a history: one that has none yet gets it now.
      if (core.services.ladder?.get?.(projectId)) await core.services.gitcare.ready(projectId)
      return
    }
    let proj: { kept?: boolean; path?: string } | undefined
    try { proj = core.services.ladder?.get?.(projectId) } catch { return }
    if (proj?.kept && proj.path && !existsSync(join(proj.path, '.git'))) {
      throw new ToolError('This project has no repository, so a coding worker cannot run here. Make its folder a git repository first, or keep the work as your own steps.', 400)
    }
  }

  async function create(input: CreateErrandInput, actor?: Actor): Promise<Errand> {
    if (!input.project || typeof input.project !== 'string') {
      throw new ToolError('project is required', 400)
    }
    await assertProjectHasRepository(input.project)
    if (!input.title || typeof input.title !== 'string') {
      throw new ToolError('title is required', 400)
    }
    if (!input.brief || typeof input.brief !== 'string') {
      throw new ToolError('brief is required', 400)
    }

    const worker: WorkerKind = (input.worker || getDefaultWorker(core)) as WorkerKind
    const visible = hubWorkers(core)
    if (!visible.some((w) => w.id === worker)) {
      throw new ToolError(`Unknown worker "${worker}".`, 400)
    }

    const shouldStart = Boolean(input.start)
    if (shouldStart) {
      await assertWorkerCanStart(worker)
    }

    const id = core.uid('err')
    const budget = input.budget ?? {}

    const rec = await withPortAllocation(core, store.listLivePortRanges(), (ports) =>
      store.insertErrand({
        id,
        project: input.project,
        title: input.title.trim(),
        node: input.node,
        worker,
        model: input.model,
        state: 'queued',
        brief: input.brief,
        budget,
        wantRun: shouldStart,
        ports,
      }),
    )
    store.addStep(id, 'created', { worker, model: input.model, node: input.node, ports: rec.errand.ports })

    // Persist brief.md in errand dir if ladder is present (and in data dir fallback).
    try {
      const dataErrDir = join(core.config.dataDir, 'errands', id)
      mkdirSync(dataErrDir, { recursive: true })
      writeFileSync(join(dataErrDir, 'brief.md'), input.brief, 'utf8')
      if (core.services.ladder?.errandDir) {
        const d = await core.services.ladder.errandDir(input.project, id)
        if (typeof d === 'string' && d) writeFileSync(join(d, 'brief.md'), input.brief, 'utf8')
      }
    } catch { /* ignore */ }

    core.scroll.append({
      type: 'errand.created',
      actor: actor ?? { kind: 'system', id: 'ophanim' },
      project: rec.errand.project,
      errand: id,
      summary: `Errand created: ${rec.errand.title} (${worker})`,
      data: { worker, node: rec.errand.node, title: rec.errand.title, start: shouldStart },
    })

    if (shouldStart) {
      pumpScheduler()
      return store.getRecord(id)!.errand
    }
    return rec.errand
  }

  async function start(id: string, actor?: Actor): Promise<Errand> {
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    assertNotRemoved(rec.errand)
    if (rec.errand.state === 'done') throw new ToolError(`Errand ${id} is already done`, 409)
    if (rec.errand.state === 'working' && (activeLocal.has(id) || activeCloud.has(id))) {
      return rec.errand
    }
    await assertProjectHasRepository(rec.errand.project)
    await assertWorkerCanStart(rec.errand.worker)
    // Starting it again here answers whatever card was asking whether it may go on, budget included.
    if (actor && isOwner(actor)) {
      settleCards(id, actor)
      giveRoom(id)
    }
    const prev = rec.errand.state
    const upd = rec.errand.ports
      ? store.updateErrand(id, { state: 'queued', wantRun: true })
      : await withPortAllocation(core, store.listLivePortRanges(id), (ports) =>
          store.updateErrand(id, { state: 'queued', wantRun: true, ports }),
        )
    if (prev !== 'queued') emitState(upd.errand, prev, 'queued', actor)
    pumpScheduler()
    return store.getRecord(id)!.errand
  }

  /** You decided on the errand itself, so the cards that asked the same thing on the Altar are closed with it. */
  function settleCards(id: string, actor: Actor, all = false): void {
    const altar = core.services.altar
    if (!altar?.list || !altar.withdraw) return
    for (const p of altar.list({ state: 'open' }) as Petition[]) {
      if (p.errand !== id || !(all || /^(scryer|worker):/.test(p.from.id))) continue
      try { altar.withdraw(p.id, actor) } catch { /* not this person's to settle */ }
    }
    store.updateErrand(id, { pendingPetition: null })
  }

  /** An errand that ran out of time or tokens gets as much again as it was given or used, whichever is more; otherwise it would stop on its first step. */
  function giveRoom(id: string): void {
    const { budget, spent } = store.getRecord(id)!.errand
    const minutes = budget.minutes ?? getMaxMinutes(core)
    const next = { ...budget }
    if (minutes && spent.minutes >= minutes) next.minutes = Math.ceil(spent.minutes + Math.max(minutes, spent.minutes))
    if (budget.tokens && spent.tokens >= budget.tokens) next.tokens = spent.tokens + Math.max(budget.tokens, spent.tokens)
    if (next.minutes !== budget.minutes || next.tokens !== budget.tokens) store.updateErrand(id, { budget: next })
  }

  /** Set an errand that is not running going again, in the same folder, on the words you gave it. */
  async function redirect(id: string, words: string, actor?: Actor): Promise<void> {
    const rec = store.getRecord(id)
    if (!rec) return
    assertNotRemoved(rec.errand)
    await assertProjectHasRepository(rec.errand.project)
    await assertWorkerCanStart(rec.errand.worker)
    giveRoom(id)
    const prev = rec.errand.state
    const upd = store.updateErrand(id, {
      state: 'queued',
      wantRun: true,
      attempts: 0,
      pendingPetition: null,
      resumePrompt: [
        `Original brief:\n${rec.errand.brief}`,
        `\nYou stopped partway. Your earlier work is in this folder. The owner now says:\n${words}`,
        '\nWhere that differs from the brief, follow the owner. Carry on from here and finish.',
      ].join('\n'),
    })
    store.addStep(id, 'redirected', { words })
    if (prev !== 'queued') emitState(upd.errand, prev, 'queued', actor)
    pumpScheduler()
  }

  function redirectFailed(id: string, err: any): void {
    store.addMessage(id, 'system', 'status', `It could not carry on: ${err?.message ?? err}`)
  }

  async function stop(id: string, actor?: Actor): Promise<OphanimErrand> {
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    const prev = rec.errand.state
    const run = activeLocal.get(id) ?? activeCloud.get(id)
    if (run) {
      await run.stop()
      activeLocal.delete(id)
      activeCloud.delete(id)
    }
    try { core.sigil.revoke(`worker:${id}`) } catch { /* ignore */ }
    const upd = store.updateErrand(id, { state: 'stopped', wantRun: false })
    terminal.closeErrandShell(id, 'errand_ended', actor)
    if (actor?.kind === 'you') settleCards(id, actor)
    store.addStep(id, 'stopped')
    if (prev !== 'stopped') emitState(upd.errand, prev, 'stopped', actor)
    pumpScheduler()
    return upd.errand
  }

  function assertNotRemoved(e: Errand): void {
    if (e.removedAt) throw new ToolError('This errand was removed. Put it back first.', 409)
  }

  function recordsOf(ids: unknown): ErrandRecord[] {
    if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string')) throw new ToolError('ids must be a list of errands', 400)
    return [...new Set(ids as string[])].map((id) => {
      const rec = store.getRecord(id)
      if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
      return rec
    })
  }

  /** One line for each project, however many errands went at once. */
  function logRemoval(type: 'errand.removed' | 'errand.restored', changed: Errand[], actor: Actor): void {
    for (const project of new Set(changed.map((e) => e.project))) {
      const mine = changed.filter((e) => e.project === project)
      const what = mine.length === 1 ? `the errand "${mine[0].title}"` : `${mine.length} errands`
      core.scroll.append({
        type, actor, project, ...(mine.length === 1 ? { errand: mine[0].id } : {}),
        summary: type === 'errand.removed' ? `Removed ${what}` : `Put back ${what}`,
        data: { ids: mine.map((e) => e.id) },
      })
    }
  }

  /** The rung this errand was sent for, when the plan still has it. */
  function rungOf(e: Errand): PlanNode | undefined {
    if (!e.node) return undefined
    try { return core.services.ladder?.node?.(e.project, e.node) ?? undefined } catch { return undefined }
  }

  /**
   * Take errands off every list. One that is still going is stopped first, its open cards close, and a rung it had
   * not finished is free to be sent again. Its records, branch and cost stay, so `putBack` can undo this.
   */
  async function remove(ids: string[], actor: Actor): Promise<OphanimErrand[]> {
    if (!isOwner(actor)) throw new ToolError('Only an owner may remove an errand.', 403)
    const gone: OphanimErrand[] = []
    for (const { errand } of recordsOf(ids)) {
      if (errand.removedAt) continue
      if (errand.state === 'working' || errand.state === 'queued' || errand.state === 'blocked') await stop(errand.id, actor)
      settleCards(errand.id, actor, true)
      terminal.closeErrandShell(errand.id, 'errand_ended', actor)
      store.setRemoved(errand.id, true)
      store.addStep(errand.id, 'removed')
      const rung = rungOf(errand)
      if (rung && rung.errand === errand.id && ['working', 'blocked', 'review_ready'].includes(rung.status)) {
        try { await core.services.ladder.setNodeStatus(errand.project, rung.id, 'todo', '', actor) } catch (err) { console.error('[ophanim] could not free the rung of a removed errand', errand.id, err) }
      }
      gone.push(store.getRecord(errand.id)!.errand)
    }
    logRemoval('errand.removed', gone, actor)
    return gone
  }

  function putBack(ids: string[], actor: Actor): OphanimErrand[] {
    if (!isOwner(actor)) throw new ToolError('Only an owner may put an errand back.', 403)
    const back: OphanimErrand[] = []
    for (const { errand } of recordsOf(ids)) {
      if (!errand.removedAt) continue
      store.setRemoved(errand.id, false)
      store.addStep(errand.id, 'put_back')
      // Work that waits on your eye claims its rung again, unless the rung has moved on without it.
      const rung = rungOf(errand)
      if (errand.state === 'review_ready' && rung && !rung.errand && (rung.status === 'todo' || rung.status === 'ready')) {
        try { core.services.ladder.setNodeStatus(errand.project, rung.id, 'review_ready', errand.id, actor) } catch (err) { console.error('[ophanim] could not give a rung back to its errand', errand.id, err) }
      }
      back.push(store.getRecord(errand.id)!.errand)
    }
    logRemoval('errand.restored', back, actor)
    return back
  }

  async function get(id: string): Promise<OphanimErrandDetail | null> {
    const rec = store.getRecord(id)
    if (!rec) return null
    const messages = store.listMessages(id)
    const projectPath = await resolveProjectPath(rec.errand.project)
    const diff = await getBranchDiff(projectPath, rec.baseBranch, rec.errand.branch)
    const commits = rec.commits ?? (await getBranchCommits(projectPath, rec.baseBranch, rec.errand.branch))
    return {
      ...rec.errand,
      messages,
      diff,
      commits,
    }
  }

  async function replay(id: string, opts: Omit<BuildReplayOptions, 'resolveProjectPath'> = {}): Promise<ErrandReplay | null> {
    return buildErrandReplay(core, store, id, { ...opts, resolveProjectPath })
  }

  function list(filter: ErrandFilter = {}): OphanimErrand[] {
    const all = store.listRecords({ project: filter.project, state: filter.state, order: 'desc' }).map((r) => r.errand)
    return filter.removed === 'with' ? all : all.filter((e) => Boolean(e.removedAt) === Boolean(filter.removed))
  }

  function normalizeStringList(raw: unknown, field: string): string[] {
    if (!Array.isArray(raw)) throw new ToolError(`${field} must be an array of strings`, 400)
    const out: string[] = []
    for (const item of raw) {
      if (typeof item !== 'string') throw new ToolError(`${field} must contain only strings`, 400)
      const trimmed = item.trim()
      if (trimmed) out.push(trimmed.slice(0, 500))
      if (out.length >= 50) break
    }
    return out
  }

  function reportProgress(input: ProgressInput, ctx: ToolCtx): ErrandProgress {
    const actor = ctx.actor
    if (!actor || actor.kind !== 'agent' || !actor.id.startsWith('worker:')) {
      throw new ToolError('Only an errand’s own worker may call errand.progress.', 403)
    }
    const tokenErrandId = actor.id.slice('worker:'.length).trim()
    if (!tokenErrandId) {
      throw new ToolError('Only an errand’s own worker may call errand.progress.', 403)
    }
    if (typeof input?.errand === 'string' && input.errand.trim() && input.errand.trim() !== tokenErrandId) {
      throw new ToolError('A worker may only report progress for its own errand.', 403)
    }
    if (ctx.errand && ctx.errand !== tokenErrandId) {
      throw new ToolError('A worker may only report progress for its own errand.', 403)
    }

    const rec = store.getRecord(tokenErrandId)
    if (!rec) throw new ToolError(`Errand ${tokenErrandId} not found`, 404)
    if (
      rec.errand.state === 'done' ||
      rec.errand.state === 'failed' ||
      rec.errand.state === 'stopped' ||
      rec.errand.state === 'review_ready'
    ) {
      throw new ToolError(`Errand ${tokenErrandId} is no longer running (state: ${rec.errand.state}).`, 409)
    }

    const done = normalizeStringList(input?.done, 'done')
    if (typeof input?.doing !== 'string' || !input.doing.trim()) {
      throw new ToolError('doing must be a non-empty string', 400)
    }
    const doing = input.doing.trim().slice(0, 500)
    const next = normalizeStringList(input?.next, 'next')

    let blocked: string | undefined
    if (input?.blocked !== undefined && input.blocked !== null) {
      if (typeof input.blocked !== 'string') throw new ToolError('blocked must be a string', 400)
      if (input.blocked.trim()) blocked = input.blocked.trim().slice(0, 500)
    }

    let percent: number | undefined
    if (input?.percent !== undefined && input.percent !== null) {
      if (typeof input.percent !== 'number' || !Number.isFinite(input.percent) || input.percent < 0 || input.percent > 100) {
        throw new ToolError('percent must be a number between 0 and 100', 400)
      }
      percent = Math.round(input.percent)
    }

    const progress: ErrandProgress = {
      done,
      doing,
      next,
      ...(blocked !== undefined ? { blocked } : {}),
      ...(percent !== undefined ? { percent } : {}),
      at: core.now(),
    }

    store.updateErrand(tokenErrandId, { progress })
    store.addStep(tokenErrandId, 'progress', { ...progress })

    const run = activeLocal.get(tokenErrandId) ?? activeCloud.get(tokenErrandId)
    run?.noteProgress()

    core.scroll.append({
      type: 'errand.progress',
      actor,
      project: rec.errand.project,
      errand: tokenErrandId,
      summary: progress.doing,
      data: { ...progress },
    })

    return progress
  }

  async function handoff(id: string): Promise<string> {
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    const md = await readHandoffMarkdown(core, rec.errand.project, id)
    if (md === null) throw new ToolError(`Handoff for errand ${id} not found`, 404)
    return md
  }

  async function message(id: string, text: string, actor?: Actor): Promise<ErrandMessage> {
    if (!text || typeof text !== 'string' || !text.trim()) {
      throw new ToolError('message text is required', 400)
    }
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    assertNotRemoved(rec.errand)

    const run = activeLocal.get(id) ?? activeCloud.get(id)
    // The worker asked something and is waiting: what you write here is the answer, and its card closes with it.
    if (actor?.kind === 'you' && run?.questionCard) {
      try {
        await core.services.altar.dismiss(run.questionCard, text, actor)
        return store.listMessages(id).filter((m) => m.role === 'you').at(-1)!
      } catch { /* not this person's to answer: it goes in as an ordinary message */ }
    }
    const role: ErrandMessage['role'] = actor?.kind === 'you' ? 'you' : actor?.kind === 'agent' ? 'senior' : 'system'
    const msg = store.addMessage(id, role, 'text', text.trim())
    if (run) {
      await run.relayUserMessage(text.trim())
    } else if (rec.errand.state === 'blocked' && actor && isOwner(actor)) {
      // "Blocked until you reply": this is the reply.
      settleCards(id, actor)
      await redirect(id, text.trim(), actor).catch((err) => redirectFailed(id, err))
    }
    return msg
  }

  async function approve(id: string, actor: Actor): Promise<Errand> {
    if (!isOwner(actor)) {
      throw new ToolError('Only an owner may approve an errand.', 403)
    }
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    assertNotRemoved(rec.errand)
    if (rec.errand.state !== 'review_ready') {
      throw new ToolError(`Errand ${id} is in state ${rec.errand.state}, expected review_ready`, 409)
    }

    const projectPath = await resolveProjectPath(rec.errand.project)
    const care = core.services.gitcare as GitCare | undefined
    if (projectPath && rec.errand.branch && care) {
      let kept: Kept
      try {
        kept = await care.keep({ project: rec.errand.project, errand: id, title: rec.errand.title, task: rec.errand.node, branch: rec.errand.branch, worktree: rec.errand.worktree, base: rec.baseBranch, actor })
      } catch (err: any) {
        // It stays ready to keep: nothing was changed, and the reason is said where the button is.
        store.addStep(id, 'keep_failed', { error: String(err?.message ?? err) })
        if (err instanceof ToolError) throw err
        console.error('[ophanim] keeping an errand failed', id, err)
        throw new ToolError(`This could not be added to the project, and nothing was changed. ${String(err?.message ?? '').slice(0, 300)}`, 500)
      }
      if (!kept.ok) return refit(id, kept.clash, actor)
      store.updateErrand(id, { worktree: null })
    } else if (projectPath && rec.errand.branch) {
      const merged = await mergeAndCleanup(projectPath, rec.errand.branch, rec.errand.worktree)
      if (!merged.ok) {
        const reason = merged.conflict
          ? `Merge conflict merging ${rec.errand.branch}: ${merged.error}`
          : `Failed to merge ${rec.errand.branch}: ${merged.error}`
        const blocked = store.updateErrand(id, { state: 'blocked', summary: reason })
        store.addStep(id, 'merge_conflict', { error: merged.error })
        store.addMessage(id, 'system', 'status', reason)
        emitState(blocked.errand, 'review_ready', 'blocked', actor)
        return blocked.errand
      }
    }
    return finish(rec, actor)
  }

  /** Its work is in the project: write that down everywhere it is waited for. */
  async function finish(rec: ErrandRecord, actor: Actor): Promise<Errand> {
    const id = rec.errand.id, from = rec.errand.state
    const seal = rec.errand.seal
      ? { ...rec.errand.seal, approvedBy: actor.id }
      : {
          check: null,
          diffSummary: rec.errand.summary ?? 'Approved',
          filesChanged: 0,
          verdict: 'unverified' as const,
          sealedAt: core.now(),
          approvedBy: actor.id,
        }

    // Update persisted seal.json files with approvedBy.
    const dirs = [join(core.config.dataDir, 'errands', id)]
    if (core.services.ladder?.errandDir) {
      try {
        const d = await core.services.ladder.errandDir(rec.errand.project, id)
        if (typeof d === 'string' && d) dirs.push(d)
      } catch { /* ignore */ }
    }
    for (const dir of dirs) {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'seal.json'), JSON.stringify(seal, null, 2), 'utf8')
      } catch { /* ignore */ }
    }

    settleCards(id, actor, true)
    const doneRec = store.updateErrand(id, { state: 'done', seal, wantRun: false })
    store.addStep(id, 'approved', { approvedBy: actor.id })
    emitState(doneRec.errand, from, 'done', actor)

    if (core.services.ladder?.appendLedger) {
      try {
        const line = rec.errand.node ? `[${rec.errand.node}] ${rec.errand.title}` : rec.errand.title
        await core.services.ladder.appendLedger(rec.errand.project, line)
      } catch (err) {
        console.error('[ophanim] ladder.appendLedger failed', err)
      }
    }
    if (rec.errand.node && core.services.ladder?.setNodeStatus) {
      try {
        await core.services.ladder.setNodeStatus(rec.errand.project, rec.errand.node, 'done', id)
      } catch (err) {
        console.error('[ophanim] ladder.setNodeStatus failed', err)
      }
    }

    return doneRec.errand
  }

  /** Somebody combined or removed its branch outside Miracle, so there is no choice left to put to the owner. */
  async function settledElsewhere(id: string, how: 'combined' | 'gone'): Promise<void> {
    const rec = store.getRecord(id)
    if (!rec || rec.errand.removedAt || !['review_ready', 'blocked'].includes(rec.errand.state)) return
    store.addMessage(id, 'system', 'status', how === 'combined' ? 'This work is already in the project, so there was nothing left to ask you.' : 'The branch with this work was removed outside Miracle, so there is nothing left to look at. Start it again if you still want it done.')
    if (how === 'combined') { await finish(rec, SYSTEM); return }
    settleCards(id, SYSTEM, true)
    await stop(id, SYSTEM)
  }

  /** Kept work met newer work on the same lines. The worker settles it, the checks run again, and it comes back to be looked at. */
  function refit(id: string, files: string[], actor: Actor): Errand {
    const say = 'Newer work changed the same lines, so Miracle is fitting the two together. It will come back for you to look at again.'
    store.addMessage(id, 'system', 'status', say, { files })
    store.addStep(id, 'refit', { files })
    settleCards(id, actor, true)
    const rec = store.getRecord(id)!
    const upd = store.updateErrand(id, {
      state: 'queued',
      wantRun: true,
      attempts: 0,
      resumePrompt: `Original brief:\n${rec.errand.brief}\n\nThat work is finished. ${fitBrief('newer work in the project', files)}`,
    })
    emitState(upd.errand, 'review_ready', 'queued', actor)
    pumpScheduler()
    return store.getRecord(id)!.errand
  }

  async function reject(id: string, reason: string, actor?: Actor): Promise<Errand> {
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      throw new ToolError('rejection reason is required', 400)
    }
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    assertNotRemoved(rec.errand)
    if (rec.errand.state !== 'review_ready') {
      throw new ToolError(`Errand ${id} is in state ${rec.errand.state}, expected review_ready`, 409)
    }

    const cleanReason = reason.trim()
    store.addMessage(id, actor?.kind === 'you' ? 'you' : 'senior', 'text', `Rejected: ${cleanReason}`)
    store.addStep(id, 'rejected', { reason: cleanReason })

    const prompt = [
      `Original brief:\n${rec.errand.brief}`,
      `\nYour previous submission was rejected with the following feedback:\n${cleanReason}`,
      '\nPlease address this feedback in the existing worktree and complete the task.',
    ].join('\n')

    const upd = store.updateErrand(id, {
      state: 'queued',
      wantRun: true,
      attempts: 0,
      resumePrompt: prompt,
    })
    emitState(upd.errand, 'review_ready', 'queued', actor)
    pumpScheduler()
    return store.getRecord(id)!.errand
  }

  async function answerQuestion(id: string, question: string) {
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)
    return answerWorkerQuestion(core, rec.errand, question)
  }

  async function workers(opts?: { bypassCache?: boolean }): Promise<WorkerInfo[]> {
    return getWorkersInfo(core, opts)
  }

  const workerIds = (): string[] => hubWorkers(core).map((w) => w.id)
  const workerWhere = (id: string) => getWorker(core, id)?.where
  const defaultWorker = () => getDefaultWorker(core)

  // Apply relevant setting changes live without requiring a hub restart.
  core.settings.on('ophanim.cloudMax', () => {
    if (!disposed) pumpScheduler()
  })
  core.settings.on('ophanim.keepWorktreeDays', () => {
    if (!disposed) void reapWorktrees()
  })

  // Words typed on a card instead of an answer. A run that is waiting on that very card reads them itself.
  const offDismissed = core.scroll.on('petition.dismissed', (ev: ScrollEvent) => {
    const id = ev.errand
    const words = typeof ev.data?.reply === 'string' ? ev.data.reply : undefined
    if (disposed || !id || !/^(scryer|worker):/.test(String(ev.data?.from ?? ''))) return
    const rec = store.getRecord(id)
    if (!rec) return
    if (words) store.addMessage(id, 'you', 'text', words, { petition: ev.data?.id })
    const run = activeLocal.get(id) ?? activeCloud.get(id)
    if (run) {
      if (words && run.waitingCard !== ev.data?.id) run.sayAtTurnEnd(words)
      return
    }
    if (!words) return
    if (rec.errand.state === 'done') {
      store.addMessage(id, 'system', 'status', 'This work is already finished and merged, so nothing was started again.')
      return
    }
    void redirect(id, words, ev.actor).catch((err) => redirectFailed(id, err))
  })

  const reapTimer = setInterval(() => {
    if (!disposed) void reapWorktrees()
  }, 3_600_000)
  reapTimer.unref()

  async function dispose(): Promise<void> {
    disposed = true
    offDismissed()
    clearInterval(reapTimer)
    await terminal.dispose()
    const runs = [...activeLocal.values(), ...activeCloud.values()]
    activeLocal.clear()
    activeCloud.clear()
    await Promise.all(runs.map((r) => r.detach()))
  }
  activeDispose = dispose

  const service: OphanimService = {
    create,
    start,
    stop,
    settledElsewhere,
    get,
    replay,
    list,
    remove,
    putBack,
    message,
    reportProgress,
    handoff,
    approve,
    reject,
    answerQuestion,
    workers,
    workerIds,
    workerWhere,
    defaultWorker,
    reapWorktrees,
    readOutput: (id, from, limit) => readErrandOutput(core.config.dataDir, id, from, limit),
    sweepIdleShells: () => terminal.sweepIdle(),
    dispose,
  }
  core.services.ophanim = service

  // Ensure ended errands release any stale port blocks on boot.
  store.freeTerminalPorts()

  // Restart recovery on boot: resume any errands left in `working` and pump queued errands.
  const stuckWorking = store.listRecords({ state: 'working', order: 'asc' })
  for (const rec of stuckWorking) {
    const notice = 'Hub restarted while this errand was working; previous worker process is gone. Resuming from brief and existing worktree.'
    store.addMessage(rec.errand.id, 'system', 'status', notice)
    store.addStep(rec.errand.id, 'resumed', { reason: 'boot_recovery' })
    const resumePrompt = `${rec.errand.brief}\n\n[System note: ${notice}]`
    store.updateErrand(rec.errand.id, { state: 'queued', wantRun: true, resumePrompt })
  }
  // Schedule recovery and initial worktree reaping on next tick so sibling modules finish register().
  setTimeout(() => {
    if (!disposed) {
      pumpScheduler()
      void reapWorktrees()
    }
  }, 0).unref()

  function canAccessErrandProject(projectId: string, actor?: Actor): boolean {
    if (!actor || isOwner(actor) || actor.kind === 'system') return true
    if (actor.kind === 'agent' && !voiceUserOf(actor)) return true
    const ladder = core.services.ladder
    if (ladder?.canAccess) return Boolean(ladder.canAccess(projectId, actor))
    return true
  }

  function requireErrandProjectAccess(projectId: string, actor?: Actor): void {
    if (!canAccessErrandProject(projectId, actor)) {
      throw new ToolError('Only an owner or invited project member may access coding errands.', 403)
    }
  }

  function requireErrandAccess(errandId: string, actor?: Actor): void {
    const rec = store.getRecord(errandId)
    if (!rec) return // let downstream handler return 404
    requireErrandProjectAccess(rec.errand.project, actor)
  }

  // Routes
  core.app.get('/api/workers', requireYou, async (c) => {
    return c.json(await workers())
  })

  // Agents an owner added, and the public list they can be picked from.
  const workerEnumNow = () => hubWorkers(core, includeMockWorker(core.config.dev)).map((w) => w.id)
  function agentsChanged(): void {
    clearWorkerDetectCache()
    defineOphanimSettings(core)
    workerEnum.splice(0, workerEnum.length, ...workerEnumNow())
    pumpScheduler()
  }

  core.app.get('/api/workers/agents', requireYou, (c) => c.json(listCustomAgents(core)))

  core.app.put('/api/workers/agents/:id', requireYou, async (c) => {
    const id = c.req.param('id')
    const input = parseAgent(id, await c.req.json().catch(() => null), RESERVED_WORKER_IDS)
    const existed = listCustomAgents(core).some((a) => a.id === id)
    const agent = saveCustomAgent(core, input)
    agentsChanged()
    core.scroll.append({
      type: existed ? 'ophanim.agent.changed' : 'ophanim.agent.added',
      actor: c.get('actor'),
      summary: existed
        ? `The coding agent “${agent.label}” was changed.`
        : `The coding agent “${agent.label}” was added; turn it on in Settings before it can work.`,
      data: { id, command: agent.command, args: agent.args, where: agent.where },
    })
    return c.json(agent)
  })

  core.app.delete('/api/workers/agents/:id', requireYou, (c) => {
    const id = c.req.param('id')
    const agent = listCustomAgents(core).find((a) => a.id === id)
    if (!agent) throw new ToolError(RESERVED_WORKER_IDS.has(id) ? 'Miracle’s own workers cannot be removed. Turn one off in Settings instead.' : 'There is no agent with that id.', RESERVED_WORKER_IDS.has(id) ? 400 : 404)
    deleteCustomAgent(core, id)
    agentsChanged()
    core.scroll.append({ type: 'ophanim.agent.removed', actor: c.get('actor'), summary: `The coding agent “${agent.label}” was removed.`, data: { id } })
    return c.json({ ok: true })
  })

  core.app.get('/api/workers/registry', requireYou, async (c) =>
    c.json(await readRegistry(core, core.settings.get<string>('ophanim.acpRegistryUrl'), RESERVED_WORKER_IDS)))

  core.app.use('/api/errands/:id/*', async (c, next) => {
    requireErrandAccess(c.req.param('id'), c.get('actor'))
    return next()
  })

  core.app.get('/api/errands', (c) => {
    const actor = c.get('actor')
    const project = c.req.query('project') || undefined
    const state = c.req.query('state') || undefined
    const removed = c.req.query('removed') === '1'
    return c.json(list({ project, state, removed }).filter((e) => canAccessErrandProject(e.project, actor)))
  })

  core.app.post('/api/errands', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!body) throw new ToolError('JSON body required', 400)
    if (typeof body.project === 'string' && body.project) {
      requireErrandProjectAccess(body.project, c.get('actor'))
    }
    const err = await create(body, c.get('actor'))
    return c.json(err, 201)
  })

  core.app.get('/api/errands/:id/handoff', async (c) => {
    requireErrandAccess(c.req.param('id'), c.get('actor'))
    const md = await handoff(c.req.param('id'))
    return c.text(md, 200, { 'content-type': 'text/markdown; charset=utf-8' })
  })

  core.app.get('/api/errands/:id', async (c) => {
    requireErrandAccess(c.req.param('id'), c.get('actor'))
    const detail = await get(c.req.param('id'))
    if (!detail) throw new ToolError(`Errand ${c.req.param('id')} not found`, 404)
    return c.json(detail)
  })

  core.app.get('/api/errands/:id/shot', async (c) => {
    if (c.req.header('x-miracle-share') !== undefined) {
      throw new ToolError('Only signed-in users may view errand screenshots.', 403)
    }
    const id = c.req.param('id')
    const rec = store.getRecord(id)
    if (!rec) throw new ToolError(`Errand ${id} not found`, 404)

    const candidates: string[] = [join(core.config.dataDir, 'errands', id, 'shot.png')]
    if (core.services.ladder?.errandDir) {
      try {
        const d = await core.services.ladder.errandDir(rec.errand.project, id)
        if (typeof d === 'string' && d) candidates.push(join(d, 'shot.png'))
      } catch { /* ignore */ }
    }

    const found = candidates.find((p) => existsSync(p) && statSync(p).isFile())
    if (!found) throw new ToolError('Screenshot not found', 404)

    c.header('Content-Type', 'image/png')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'no-store')
    return c.body(readFileSync(found))
  })

  core.app.get('/api/errands/:id/replay', async (c) => {
    const data = await replay(c.req.param('id'))
    if (!data) throw new ToolError(`Errand ${c.req.param('id')} not found`, 404)
    return c.json(data)
  })

  core.app.post('/api/errands/remove', requireYou, async (c) => {
    const body = await c.req.json().catch(() => null)
    return c.json(await remove(body?.ids, c.get('actor')))
  })

  core.app.post('/api/errands/restore', requireYou, async (c) => {
    const body = await c.req.json().catch(() => null)
    return c.json(putBack(body?.ids, c.get('actor')))
  })

  core.app.post('/api/errands/:id/start', async (c) => {
    return c.json(await start(c.req.param('id'), c.get('actor')))
  })

  core.app.post('/api/errands/:id/stop', async (c) => {
    return c.json(await stop(c.req.param('id'), c.get('actor')))
  })

  core.app.post('/api/errands/:id/message', async (c) => {
    const body = await c.req.json().catch(() => null)
    return c.json(await message(c.req.param('id'), body?.text, c.get('actor')))
  })

  core.app.post('/api/errands/:id/approve', requireYou, async (c) => {
    return c.json(await approve(c.req.param('id'), c.get('actor')))
  })

  core.app.post('/api/errands/:id/reject', async (c) => {
    const body = await c.req.json().catch(() => null)
    return c.json(await reject(c.req.param('id'), body?.reason, c.get('actor')))
  })

  terminal.mountRoutes()

  // Tools
  const workerEnum: string[] = hubWorkers(core, includeMockWorker(core.config.dev)).map((w) => w.id)
  core.tools.register({
    name: 'errand.start',
    description: 'Create and start a coding errand in a project worktree.',
    plugin: 'ophanim',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        title: { type: 'string' },
        brief: { type: 'string' },
        node: { type: 'string' },
        worker: { type: 'string', enum: workerEnum },
        model: { type: 'string' },
        budget: {
          type: 'object',
          properties: { tokens: { type: 'number' }, minutes: { type: 'number' } },
        },
      },
      required: ['project', 'title', 'brief'],
    },
    async handler(input, ctx) {
      const proj = input.project ?? ctx.project
      if (proj) requireErrandProjectAccess(proj, ctx.actor)
      return create({
        project: proj,
        title: input.title,
        brief: input.brief,
        node: input.node,
        worker: input.worker,
        model: input.model,
        budget: input.budget,
        start: true,
      }, ctx.actor)
    },
  })

  core.tools.register({
    name: 'errand.message',
    description: 'Send a message to a running errand; the Scryer relays it to the worker.',
    plugin: 'ophanim',
    inputSchema: {
      type: 'object',
      properties: {
        errand: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['errand', 'text'],
    },
    async handler(input, ctx) {
      const targetId = input.errand ?? ctx.errand
      if (targetId) requireErrandAccess(targetId, ctx.actor)
      return message(targetId, input.text, ctx.actor)
    },
  })

  core.tools.register({
    name: 'errand.read',
    description: 'Read full detail, messages, Seal, and git diff of an errand.',
    plugin: 'ophanim',
    inputSchema: {
      type: 'object',
      properties: { errand: { type: 'string' } },
      required: ['errand'],
    },
    async handler(input, ctx) {
      const targetId = input.errand ?? ctx.errand
      if (targetId) requireErrandAccess(targetId, ctx.actor)
      const detail = await get(targetId)
      if (!detail) throw new ToolError('Errand not found', 404)
      return detail
    },
  })

  core.tools.register({
    name: 'errand.list',
    description: 'List errands, optionally filtered by project or state.',
    plugin: 'ophanim',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        state: { type: 'string' },
      },
    },
    handler(input, ctx) {
      return list({ project: input.project ?? ctx.project, state: input.state }).filter((e) => canAccessErrandProject(e.project, ctx.actor))
    },
  })

  core.tools.register({
    name: 'errand.progress',
    description: 'Report structured progress for the caller’s own running errand (callable only by the errand’s worker token).',
    plugin: 'ophanim',
    inputSchema: {
      type: 'object',
      properties: {
        done: { type: 'array', items: { type: 'string' }, description: 'Steps completed so far, each a short plain line the owner can follow' },
        doing: { type: 'string', description: 'What you are working on right now: one plain sentence, what it is for rather than which file' },
        next: { type: 'array', items: { type: 'string' }, description: 'Planned next steps' },
        blocked: { type: 'string', description: 'What is in the way and what would clear it, in plain words' },
        percent: { type: 'number', minimum: 0, maximum: 100, description: 'Optional completion percentage (0-100)' },
      },
      required: ['done', 'doing', 'next'],
    },
    handler(input, ctx) {
      return reportProgress(input, ctx)
    },
  })
}
