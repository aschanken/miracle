// Automations: inbound webhooks, project file watches, schedules, and Scroll-triggered rules.
import type { Actor, ScrollEvent, Trust } from '../../shared/types.ts'
import { sameErrand } from '../altar/same.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import {
  createHookManager,
  recordAutomationEvent,
  type HookManagerOpts,
} from './hooks.ts'
import {
  fenceBlock,
  renderTemplate,
  ruleMatchesEvent,
  validateMaxPerHour,
  validateThen,
  validateWhen,
  type AutomationEvent,
  type AutomationHook,
  type AutomationRule,
  type RuleThen,
  type RuleWhen,
  type TriggerEvent,
} from './rules.ts'
import { isScheduleDue } from './schedule.ts'
import {
  createFileWatchManager,
  isForbiddenWatchRelPath,
  validateWatchPath,
} from './watches.ts'

export type { AutomationEvent, AutomationHook, AutomationRule, RuleThen, RuleWhen, TriggerEvent }

const SCHEDULE_INTERVAL_MS = 60_000
const HOUR_MS = 3_600_000
const VIGIL_ACTOR: Actor = { kind: 'system', id: 'vigil', name: 'The Vigil' }

let activeCleanup: (() => void) | null = null

export interface AutomationsOpts extends HookManagerOpts {
  /** Override whether the 60s schedule loop starts (defaults to off under NODE_TEST_CONTEXT). */
  timer?: boolean
  /** Override file-watch debounce window in ms (defaults to 2000). */
  watchDebounceMs?: number
}

export interface FireOutcome {
  rule: string
  status: 'executed' | 'petition_opened' | 'tripped' | 'skipped'
  action: RuleThen['do']
  detail: string
  petition?: string
  id?: string
}

export interface DryRunResult {
  dryRun: true
  rule: string
  name: string
  enabled: boolean
  matched: boolean
  trust: Trust
  wouldDo: string
  description: string
  preview: Record<string, unknown>
  warnings: string[]
}

export interface AutomationsService {
  list(filter?: { project?: string; enabled?: boolean }): AutomationRule[]
  get(id: string): AutomationRule | null
  create(input: Record<string, unknown>, actor: Actor, opts?: { forceDisabled?: boolean }): AutomationRule
  update(id: string, input: Record<string, unknown>, actor: Actor): AutomationRule
  remove(id: string, actor: Actor): void
  dryRun(id: string, sampleEvent?: Partial<TriggerEvent>): Promise<DryRunResult>
  tick(now?: Date | string | number): Promise<FireOutcome[]>
  listEvents(filter?: { limit?: number; source?: string; kind?: string }): AutomationEvent[]
  listHooks(): AutomationHook[]
  createHook(input: { id?: string; name?: string; project?: string }, actor: Actor): AutomationHook & { secret: string }
  deleteHook(id: string, actor: Actor): void
  flush(): Promise<void>
  dispose(): void
}

function rowToRule(r: any): AutomationRule {
  return {
    id: r.id,
    name: r.name,
    enabled: Boolean(r.enabled),
    when: JSON.parse(r.when_json) as RuleWhen,
    then: JSON.parse(r.then_json) as RuleThen,
    project: r.project ?? undefined,
    maxPerHour: Number(r.max_per_hour ?? 6),
    lastFired: r.last_fired ?? undefined,
    fires: Number(r.fires ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function automationActor(rule: AutomationRule): Actor {
  return { kind: 'system', id: `automation:${rule.id}`, name: `Automation: ${rule.name}` }
}

function isExternalEvent(rule: AutomationRule, ev: TriggerEvent): boolean {
  return rule.when.type === 'hook' || ev.kind === 'hook' || ev.trust === 'external' || ev.type === 'hook.received'
}

function formatEventBlock(ev: TriggerEvent, external: boolean): string {
  const lines = [
    `Event: ${ev.type}`,
    ...(ev.hook ? [`Hook: ${ev.hook}`] : []),
    ...(ev.hookEvent ? [`Hook Event: ${ev.hookEvent}`] : []),
    ...(ev.project ? [`Project: ${ev.project}`] : []),
    ...(ev.path ? [`Path: ${ev.path}`] : []),
    `Summary: ${ev.summary}`,
  ]
  if (ev.payload !== undefined && ev.payload !== null) {
    let serialized = ''
    try {
      serialized = typeof ev.payload === 'string' ? ev.payload : JSON.stringify(ev.payload, null, 2)
    } catch {
      serialized = String(ev.payload)
    }
    if (serialized.length > 4000) serialized = serialized.slice(0, 4000) + '\n...(truncated)'
    lines.push('', serialized)
  }
  return fenceBlock(external ? 'untrusted-external-data' : 'automation-event', lines.join('\n'))
}

function normalizeNow(input?: Date | string | number): Date {
  if (input === undefined) return new Date()
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) throw new ToolError('Invalid timestamp.', 400)
  return d
}

export function register(core: Core, opts: AutomationsOpts = {}): AutomationsService {
  activeCleanup?.()
  activeCleanup = null

  core.migrate(
    'automations.001',
    `CREATE TABLE automation_rules (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       enabled INTEGER NOT NULL DEFAULT 1,
       when_json TEXT NOT NULL,
       then_json TEXT NOT NULL,
       project TEXT,
       max_per_hour INTEGER NOT NULL DEFAULT 6,
       last_fired TEXT,
       fires INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );
     CREATE TABLE automation_hooks (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       project TEXT,
       created_at TEXT NOT NULL,
       last_received TEXT,
       received_count INTEGER NOT NULL DEFAULT 0
     );
     CREATE TABLE automation_events (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       ts TEXT NOT NULL,
       kind TEXT NOT NULL,
       source TEXT NOT NULL,
       project TEXT,
       trust TEXT NOT NULL,
       summary TEXT NOT NULL,
       payload_json TEXT NOT NULL,
       scroll_id INTEGER
     );
     CREATE INDEX automation_events_ts ON automation_events(id DESC);
     CREATE TABLE automation_fires (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
       fired_at TEXT NOT NULL
     );
     CREATE INDEX automation_fires_rule ON automation_fires(rule_id, fired_at);
     CREATE TABLE automation_pending (
       petition_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       rule_id TEXT,
       payload_json TEXT NOT NULL,
       created_at TEXT NOT NULL
     );`,
  )

  const hooks = createHookManager(core, opts)
  const watches = createFileWatchManager(core, { watchDebounceMs: opts.watchDebounceMs })
  const inflight = new Set<Promise<void>>()
  const unsubs: (() => void)[] = []
  let disposed = false

  function track(p: Promise<void>): void {
    inflight.add(p)
    void p.finally(() => inflight.delete(p))
  }

  async function flush(): Promise<void> {
    while (inflight.size > 0) {
      await Promise.allSettled([...inflight])
    }
  }

  function list(filter: { project?: string; enabled?: boolean } = {}): AutomationRule[] {
    const where: string[] = []
    const args: any[] = []
    if (filter.project) { where.push('project = ?'); args.push(filter.project) }
    if (filter.enabled !== undefined) { where.push('enabled = ?'); args.push(filter.enabled ? 1 : 0) }
    const sql = `SELECT * FROM automation_rules ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id ASC`
    return (core.db.prepare(sql).all(...args) as any[]).map(rowToRule)
  }

  function get(id: string): AutomationRule | null {
    const r = core.db.prepare('SELECT * FROM automation_rules WHERE id = ?').get(id)
    return r ? rowToRule(r) : null
  }

  function assertFileWatchSafe(when: RuleWhen): void {
    if (when.type !== 'file') return
    if (when.path.includes('\0') || when.path.startsWith('/') || /^[A-Za-z]:/.test(when.path)) {
      throw new ToolError('Watch path must be relative to the project root.', 400)
    }
    const segs = when.path.replace(/\\/g, '/').split('/')
    if (segs.includes('..')) {
      throw new ToolError('Watch path must stay inside the registered project root.', 400)
    }
    if (isForbiddenWatchRelPath(when.path)) {
      throw new ToolError('Cannot watch .git, node_modules, or .project/errands.', 400)
    }
    if (core.services.ladder?.get) {
      const proj = core.services.ladder.get(when.project)
      if (!proj?.path) {
        throw new ToolError(`Project "${when.project}" is not registered.`, 400)
      }
      validateWatchPath(proj.path, when.path)
    }
  }

  function create(
    input: Record<string, unknown>,
    actor: Actor,
    createOpts: { forceDisabled?: boolean } = {},
  ): AutomationRule {
    if (!input || typeof input !== 'object') throw new ToolError('Rule body must be an object.', 400)
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : ''
    if (!name) throw new ToolError('Rule name is required.', 400)
    const project = typeof input.project === 'string' && input.project.trim() ? input.project.trim() : undefined
    const when = validateWhen(input.when, project)
    assertFileWatchSafe(when)
    const then = validateThen(input.then, core.tools)
    const maxPerHour = validateMaxPerHour(input.maxPerHour)
    const resolvedProject = project ?? (when.type === 'file' ? when.project : when.type === 'scroll' ? when.project : undefined)
    const enabled = createOpts.forceDisabled ? false : input.enabled === undefined ? true : Boolean(input.enabled)

    const id = core.uid('aut')
    const ts = core.now()
    core.db.prepare(
      `INSERT INTO automation_rules
         (id, name, enabled, when_json, then_json, project, max_per_hour, fires, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(id, name, enabled ? 1 : 0, JSON.stringify(when), JSON.stringify(then), resolvedProject ?? null, maxPerHour, ts, ts)

    const rule = get(id)!
    watches.sync(list())

    core.scroll.append({
      type: createOpts.forceDisabled ? 'automation.proposed' : 'automation.created',
      actor,
      project: rule.project,
      summary: createOpts.forceDisabled
        ? `Proposed automation "${rule.name}" (disabled pending owner approval).`
        : `Created automation "${rule.name}" (${when.type} -> ${then.do}).`,
      data: { rule: rule.id, when: when.type, action: then.do, enabled: rule.enabled },
    })

    return rule
  }

  function update(id: string, input: Record<string, unknown>, actor: Actor): AutomationRule {
    const existing = get(id)
    if (!existing) throw new ToolError(`Automation "${id}" not found.`, 404)
    if (!input || typeof input !== 'object') throw new ToolError('Update body must be an object.', 400)

    const name = input.name !== undefined
      ? (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : (() => { throw new ToolError('Rule name cannot be empty.', 400) })())
      : existing.name
    const project = input.project === null
      ? undefined
      : input.project !== undefined
        ? (typeof input.project === 'string' && input.project.trim() ? input.project.trim() : undefined)
        : existing.project
    const when = input.when !== undefined ? validateWhen(input.when, project) : existing.when
    assertFileWatchSafe(when)
    const then = input.then !== undefined ? validateThen(input.then, core.tools) : existing.then
    const maxPerHour = input.maxPerHour !== undefined ? validateMaxPerHour(input.maxPerHour) : existing.maxPerHour
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled
    const resolvedProject = project ?? (when.type === 'file' ? when.project : undefined)

    const ts = core.now()
    core.db.prepare(
      `UPDATE automation_rules
       SET name = ?, enabled = ?, when_json = ?, then_json = ?, project = ?, max_per_hour = ?, updated_at = ?
       WHERE id = ?`,
    ).run(name, enabled ? 1 : 0, JSON.stringify(when), JSON.stringify(then), resolvedProject ?? null, maxPerHour, ts, id)

    const updated = get(id)!
    watches.sync(list())
    // Turning a proposed rule on here is the approval its card was asking for.
    if (updated.enabled && isOwner(actor)) dropPending((kind, _payload, ruleId) => kind === 'enable_rule' && ruleId === id, actor)

    core.scroll.append({
      type: 'automation.updated',
      actor,
      project: updated.project,
      summary: `Updated automation "${updated.name}" (${updated.enabled ? 'enabled' : 'disabled'}).`,
      data: { rule: updated.id, enabled: updated.enabled, when: updated.when.type, action: updated.then.do },
    })

    return updated
  }

  /** Close the cards whose question was settled somewhere other than the Altar. */
  function dropPending(match: (kind: string, payload: any, ruleId: string | null) => boolean, actor: Actor): void {
    for (const r of core.db.prepare('SELECT * FROM automation_pending').all() as any[]) {
      if (!match(r.kind, JSON.parse(r.payload_json), r.rule_id)) continue
      try {
        core.services.altar?.withdraw?.(r.petition_id, actor)
      } catch { continue /* not this person's to settle: the card and what it would do both stay */ }
      core.db.prepare('DELETE FROM automation_pending WHERE petition_id = ?').run(r.petition_id)
    }
  }

  function remove(id: string, actor: Actor): void {
    const existing = get(id)
    if (!existing) throw new ToolError(`Automation "${id}" not found.`, 404)
    dropPending((_kind, _payload, ruleId) => ruleId === id, actor)
    core.db.prepare('DELETE FROM automation_rules WHERE id = ?').run(id)
    watches.sync(list())

    core.scroll.append({
      type: 'automation.deleted',
      actor,
      project: existing.project,
      summary: `Deleted automation "${existing.name}".`,
      data: { rule: id, name: existing.name },
    })
  }

  function firesInLastHour(ruleId: string, nowMs: number): number {
    const cutoff = new Date(nowMs - HOUR_MS).toISOString()
    const row: any = core.db.prepare(
      'SELECT COUNT(*) AS n FROM automation_fires WHERE rule_id = ? AND fired_at > ?',
    ).get(ruleId, cutoff)
    return Number(row?.n ?? 0)
  }

  function leaveVigilStalledFinding(rule: AutomationRule, firesInHour: number): void {
    const key = `automation:tripped:${rule.id}`
    const title = `Automation "${rule.name}" tripped its hourly limit`
    const body = `Rule \`${rule.id}\` ("${rule.name}") tried to fire more than ${rule.maxPerHour} times in an hour (${firesInHour} already fired) and was disabled automatically. Review its trigger before turning it back on.`
    const hasVigilTable = core.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'vigil_findings'",
    ).get()
    if (!hasVigilTable) return

    const open: any = core.db.prepare(
      'SELECT id FROM vigil_findings WHERE key = ? AND closed_at IS NULL',
    ).get(key)
    let findingId: string
    if (open) {
      findingId = open.id
      core.db.prepare('UPDATE vigil_findings SET title = ?, body = ? WHERE id = ?').run(title, body, findingId)
    } else {
      findingId = core.uid('fnd')
      core.db.prepare(
        `INSERT INTO vigil_findings (id, key, office, kind, title, body, project, created_at)
         VALUES (?, ?, 'automations', 'stalled', ?, ?, ?, ?)`,
      ).run(findingId, key, title, body, rule.project ?? null, core.now())
    }
    core.scroll.append({
      type: 'vigil.found',
      actor: VIGIL_ACTOR,
      project: rule.project,
      summary: `The Vigil noticed: ${title}`,
      data: { finding: findingId, office: 'automations', kind: 'stalled', rule: rule.id },
    })
  }

  async function mayAutoStartProject(project?: string): Promise<boolean> {
    if (!project) return false
    if (core.services.voice?.mayAutoStart) {
      try {
        return Boolean(await core.services.voice.mayAutoStart(project))
      } catch {
        return false
      }
    }
    try {
      const p = await core.services.ladder?.get?.(project)
      return p?.dispensation === 'act_then_tell'
    } catch {
      return false
    }
  }

  async function executeRule(rule: AutomationRule, ev: TriggerEvent, nowDate: Date = new Date()): Promise<FireOutcome> {
    const nowMs = nowDate.getTime()
    const nowIso = nowDate.toISOString()

    // Rate limit enforcement (default 6/hour). On trip: disable rule + leave Vigil finding (kind: stalled).
    const recent = firesInLastHour(rule.id, nowMs)
    if (recent >= rule.maxPerHour) {
      core.db.prepare('UPDATE automation_rules SET enabled = 0, updated_at = ? WHERE id = ?').run(nowIso, rule.id)
      watches.sync(list())
      core.scroll.append({
        type: 'automation.tripped',
        actor: automationActor(rule),
        project: rule.project,
        summary: `Automation "${rule.name}" tripped its hourly limit (${rule.maxPerHour}/h) and was disabled.`,
        data: { rule: rule.id, maxPerHour: rule.maxPerHour, firesInHour: recent },
      })
      leaveVigilStalledFinding(rule, recent)
      return {
        rule: rule.id,
        status: 'tripped',
        action: rule.then.do,
        detail: `Tripped hourly rate limit (${rule.maxPerHour}/h); rule disabled.`,
      }
    }

    // Record fire before action execution.
    core.db.prepare('INSERT INTO automation_fires (rule_id, fired_at) VALUES (?, ?)').run(rule.id, nowIso)
    core.db.prepare('DELETE FROM automation_fires WHERE fired_at < ?').run(new Date(nowMs - 24 * HOUR_MS).toISOString())
    core.db.prepare('UPDATE automation_rules SET last_fired = ?, fires = fires + 1, updated_at = ? WHERE id = ?')
      .run(nowIso, nowIso, rule.id)

    const external = isExternalEvent(rule, ev)
    const actor: Actor = external
      ? { kind: 'external', id: ev.hook ? `hook:${ev.hook}` : `automation:${rule.id}`, name: rule.name }
      : automationActor(rule)
    const fenced = formatEventBlock(ev, external)
    const then = rule.then
    const targetProject = ('project' in then ? then.project : undefined) ?? rule.project ?? ev.project

    let outcome: FireOutcome

    switch (then.do) {
      case 'petition': {
        if (!core.services.altar?.open) {
          outcome = { rule: rule.id, status: 'skipped', action: 'petition', detail: 'Altar is not available.' }
          break
        }
        const question = renderTemplate(then.question, ev, rule.name)
        const baseContext = then.context ? renderTemplate(then.context, ev, rule.name) : ''
        const context = baseContext ? `${baseContext}\n\n${fenced}` : fenced
        const pet = core.services.altar.open({
          project: targetProject,
          errand: ev.errand,
          from: actor,
          question,
          context,
          options: then.options,
          recommended: then.recommended,
          undoable: external ? false : then.undoable,
        })
        outcome = { rule: rule.id, status: 'petition_opened', action: 'petition', detail: `Opened petition ${pet.id}`, petition: pet.id, id: pet.id }
        break
      }

      case 'senior': {
        if (!targetProject) {
          outcome = { rule: rule.id, status: 'skipped', action: 'senior', detail: 'No target project for Senior wake.' }
          break
        }
        if (!core.services.voice?.enqueueWake) {
          outcome = { rule: rule.id, status: 'skipped', action: 'senior', detail: 'Voice/Senior service is not available.' }
          break
        }
        const prefix = then.message ? `${renderTemplate(then.message, ev, rule.name)}\n\n` : ''
        const wakeId = core.services.voice.enqueueWake({
          conv: `senior:${targetProject}`,
          source: 'automation.triggered',
          trust: external ? 'external' : 'system',
          lane: 'errands',
          payload: {
            rule: rule.id,
            ruleName: rule.name,
            eventType: ev.type,
            summary: ev.summary,
            text: `${prefix}${fenced}`,
          },
        })
        outcome = { rule: rule.id, status: 'executed', action: 'senior', detail: `Woke senior:${targetProject} (wake #${wakeId})`, id: String(wakeId) }
        break
      }

      case 'note': {
        if (!core.services.orison?.create) {
          outcome = { rule: rule.id, status: 'skipped', action: 'note', detail: 'Orison notes service is not available.' }
          break
        }
        const title = then.title ? renderTemplate(then.title, ev, rule.name) : `Automation: ${rule.name}`
        const bodyPrefix = then.body ? `${renderTemplate(then.body, ev, rule.name)}\n\n` : ''
        const note = core.services.orison.create({
          title,
          body: `${bodyPrefix}${fenced}`,
          category: then.category ?? 'inbox',
          kind: then.kind ?? 'note',
          notebook: then.notebook,
          tags: then.tags,
          frontmatter: {
            source: external ? 'hook' : 'automation',
            trust: external ? 'external' : 'system',
            automation: rule.id,
            ...(targetProject ? { project: targetProject } : {}),
          },
        }, actor)
        outcome = { rule: rule.id, status: 'executed', action: 'note', detail: `Created note ${note.id}`, id: note.id }
        break
      }

      case 'errand': {
        if (!targetProject) {
          outcome = { rule: rule.id, status: 'skipped', action: 'errand', detail: 'No target project for errand.' }
          break
        }
        const title = renderTemplate(then.title, ev, rule.name)
        const renderedBrief = renderTemplate(then.brief, ev, rule.name)
        const safeBrief = external ? `${renderedBrief}\n\n${fenced}` : renderedBrief
        const errandInput = {
          project: targetProject,
          title,
          brief: safeBrief,
          ...(then.worker ? { worker: then.worker } : {}),
          ...(then.model ? { model: then.model } : {}),
          ...(then.node ? { node: then.node } : {}),
        }

        // LAW: Hook/external events NEVER start an errand directly; always open a Petition with "Do nothing" recommended.
        if (external) {
          if (!core.services.altar?.open) {
            outcome = { rule: rule.id, status: 'skipped', action: 'errand', detail: 'External hook requires Altar petition; Altar is unavailable.' }
            break
          }
          const pet = core.services.altar.open({
            project: targetProject,
            from: actor,
            question: `Automation "${rule.name}" (from hook) wants to start errand: ${title}?`,
            context: safeBrief,
            options: [
              { label: 'Start errand', consequence: `Create and start errand "${title}" on ${targetProject}` },
              { label: 'Do nothing', consequence: 'Ignore this external hook event' },
            ],
            recommended: 1,
            undoable: false,
          })
          core.db.prepare(
            `INSERT OR REPLACE INTO automation_pending (petition_id, kind, rule_id, payload_json, created_at)
             VALUES (?, 'action', ?, ?, ?)`,
          ).run(pet.id, rule.id, JSON.stringify({ action: 'errand', external: true, errand: errandInput }), core.now())
          outcome = { rule: rule.id, status: 'petition_opened', action: 'errand', detail: `External hook opened petition ${pet.id}`, petition: pet.id, id: pet.id }
          break
        }

        // LAW: Internal events (schedule, file, internal Scroll) check project Dispensation via voice.mayAutoStart.
        const allowed = await mayAutoStartProject(targetProject)
        if (allowed) {
          if (!core.services.ophanim?.create) {
            outcome = { rule: rule.id, status: 'skipped', action: 'errand', detail: 'Ophanim service is not available.' }
            break
          }
          const err = await core.services.ophanim.create({ ...errandInput, start: true }, actor)
          outcome = { rule: rule.id, status: 'executed', action: 'errand', detail: `Started errand ${err.id}`, id: err.id }
        } else {
          if (!core.services.altar?.open) {
            outcome = { rule: rule.id, status: 'skipped', action: 'errand', detail: 'Project Dispensation requires a Petition; Altar is unavailable.' }
            break
          }
          const pet = core.services.altar.open({
            project: targetProject,
            from: actor,
            question: `Automation "${rule.name}" wants to start errand: ${title}?`,
            context: `${renderedBrief}\n\n${fenced}`,
            options: [
              { label: 'Start errand', consequence: `Create and start errand "${title}" on ${targetProject}` },
              { label: 'Do nothing', consequence: 'Skip starting this errand' },
            ],
            recommended: 0,
            undoable: true,
          })
          core.db.prepare(
            `INSERT OR REPLACE INTO automation_pending (petition_id, kind, rule_id, payload_json, created_at)
             VALUES (?, 'action', ?, ?, ?)`,
          ).run(pet.id, rule.id, JSON.stringify({ action: 'errand', external: false, errand: errandInput }), core.now())
          outcome = { rule: rule.id, status: 'petition_opened', action: 'errand', detail: `Dispensation required petition ${pet.id}`, petition: pet.id, id: pet.id }
        }
        break
      }

      case 'gather': {
        if (!core.services.gather?.ask) {
          outcome = { rule: rule.id, status: 'skipped', action: 'gather', detail: 'Gather service is not available.' }
          break
        }
        const topic = renderTemplate(then.topic, ev, rule.name)
        if (external && core.services.orison?.create) {
          const note = core.services.orison.create({
            title: topic.slice(0, 80) || rule.name,
            body: `${topic}\n\n${fenced}`,
            category: 'research',
            kind: 'topic',
            frontmatter: { source: 'web', trust: 'external', automation: rule.id },
          }, actor)
          const queued = core.services.gather.ask({ note: note.id, when: then.when }, actor)
          outcome = { rule: rule.id, status: 'executed', action: 'gather', detail: `Queued external gather on note ${queued.id}`, id: queued.id }
        } else {
          const queued = core.services.gather.ask({ topic, when: then.when }, actor)
          outcome = { rule: rule.id, status: 'executed', action: 'gather', detail: `Queued gather on note ${queued.id}`, id: queued.id }
        }
        break
      }

      case 'tool': {
        const def = core.tools.get(then.tool)
        if (!def) {
          outcome = { rule: rule.id, status: 'skipped', action: 'tool', detail: `Tool "${then.tool}" is not registered.` }
          break
        }
        if (def.gated) {
          outcome = { rule: rule.id, status: 'skipped', action: 'tool', detail: `Tool "${then.tool}" is gated and cannot run automatically.` }
          break
        }

        // LAW: Hook/external events NEVER call a tool directly; always open a Petition with "Do nothing" recommended.
        if (external) {
          if (!core.services.altar?.open) {
            outcome = { rule: rule.id, status: 'skipped', action: 'tool', detail: 'External hook tool call requires Altar petition; Altar is unavailable.' }
            break
          }
          const pet = core.services.altar.open({
            project: targetProject,
            from: actor,
            question: `Automation "${rule.name}" (from hook) wants to run tool "${then.tool}"?`,
            context: `Arguments:\n${fenceBlock('json', JSON.stringify(then.args, null, 2))}\n\nTrigger:\n${fenced}`,
            options: [
              { label: 'Run tool', consequence: `Call ${then.tool} with configured fixed arguments` },
              { label: 'Do nothing', consequence: 'Ignore this external hook event' },
            ],
            recommended: 1,
            undoable: false,
          })
          core.db.prepare(
            `INSERT OR REPLACE INTO automation_pending (petition_id, kind, rule_id, payload_json, created_at)
             VALUES (?, 'action', ?, ?, ?)`,
          ).run(pet.id, rule.id, JSON.stringify({ action: 'tool', external: true, tool: then.tool, args: then.args, project: targetProject }), core.now())
          outcome = { rule: rule.id, status: 'petition_opened', action: 'tool', detail: `External hook opened petition ${pet.id}`, petition: pet.id, id: pet.id }
          break
        }

        // Prevent bypassing Dispensation via tool: errand.start.
        if (then.tool === 'errand.start') {
          const errProject = (typeof then.args.project === 'string' ? then.args.project : undefined) ?? targetProject
          const allowed = await mayAutoStartProject(errProject)
          if (!allowed) {
            if (!core.services.altar?.open) {
              outcome = { rule: rule.id, status: 'skipped', action: 'tool', detail: 'Dispensation requires Petition for errand.start.' }
              break
            }
            const pet = core.services.altar.open({
              project: errProject,
              from: actor,
              question: `Automation "${rule.name}" wants to call errand.start?`,
              context: `Arguments:\n${fenceBlock('json', JSON.stringify(then.args, null, 2))}`,
              options: [
                { label: 'Run tool', consequence: `Call errand.start on ${errProject ?? 'project'}` },
                { label: 'Do nothing', consequence: 'Skip starting this errand' },
              ],
              recommended: 0,
              undoable: true,
            })
            core.db.prepare(
              `INSERT OR REPLACE INTO automation_pending (petition_id, kind, rule_id, payload_json, created_at)
               VALUES (?, 'action', ?, ?, ?)`,
            ).run(pet.id, rule.id, JSON.stringify({ action: 'tool', external: false, tool: then.tool, args: then.args, project: errProject }), core.now())
            outcome = { rule: rule.id, status: 'petition_opened', action: 'tool', detail: `Dispensation required petition ${pet.id}`, petition: pet.id, id: pet.id }
            break
          }
        }

        await core.tools.call(then.tool, then.args, { actor, project: targetProject })
        outcome = { rule: rule.id, status: 'executed', action: 'tool', detail: `Called tool ${then.tool}` }
        break
      }
    }

    core.scroll.append({
      type: 'automation.fired',
      actor: automationActor(rule),
      project: targetProject,
      summary: `Automation "${rule.name}" fired: ${outcome.detail}`,
      data: {
        rule: rule.id,
        action: then.do,
        trigger: ev.type,
        status: outcome.status,
        ...(outcome.petition ? { petition: outcome.petition } : {}),
        ...(outcome.id ? { id: outcome.id } : {}),
      },
    })

    return outcome
  }

  async function dryRun(id: string, sample?: Partial<TriggerEvent>): Promise<DryRunResult> {
    const rule = get(id)
    if (!rule) throw new ToolError(`Automation "${id}" not found.`, 404)

    const defaultEvent: TriggerEvent = (() => {
      switch (rule.when.type) {
        case 'hook':
          return {
            kind: 'hook',
            type: 'hook.received',
            summary: 'Sample webhook event',
            trust: 'external',
            ts: core.now(),
            project: rule.when.project ?? rule.project,
            hook: rule.when.hook && !/[*?]/.test(rule.when.hook) ? rule.when.hook : 'sample-hook',
            hookEvent: rule.when.event && !/[*?]/.test(rule.when.event) ? rule.when.event : 'generic',
            payload: { sample: true },
          }
        case 'file':
          return {
            kind: 'file',
            type: 'file.changed',
            summary: `File changed in ${rule.when.project}: ${rule.when.path === '.' ? 'README.md' : rule.when.path}`,
            trust: 'system',
            ts: core.now(),
            project: rule.when.project,
            path: rule.when.path === '.' ? 'README.md' : rule.when.path,
          }
        case 'schedule':
          return {
            kind: 'schedule',
            type: 'schedule.tick',
            summary: `Scheduled tick for ${rule.name}`,
            trust: 'system',
            ts: core.now(),
            project: rule.project,
          }
        case 'scroll':
          return {
            kind: 'scroll',
            type: rule.when.pattern.replace(/\*/g, 'sample').replace(/\?/g, 'x'),
            summary: `Sample Scroll event (${rule.when.pattern})`,
            trust: 'system',
            ts: core.now(),
            project: rule.when.project ?? rule.project,
          }
      }
    })()

    const ev: TriggerEvent = { ...defaultEvent, ...sample }
    const matched = rule.when.type === 'schedule' ? true : ruleMatchesEvent(rule, ev)
    const external = isExternalEvent(rule, ev)
    const warnings: string[] = []
    if (!rule.enabled) warnings.push('Rule is currently disabled.')
    const recent = firesInLastHour(rule.id, Date.now())
    if (recent >= rule.maxPerHour) {
      warnings.push(`Rule has already fired ${recent}/${rule.maxPerHour} times in the last hour and would trip and disable itself.`)
    }

    const then = rule.then
    const targetProject = ('project' in then ? then.project : undefined) ?? rule.project ?? ev.project
    let wouldDo: string = then.do
    let description = ''
    let preview: Record<string, unknown> = {}

    switch (then.do) {
      case 'petition': {
        const question = renderTemplate(then.question, ev, rule.name)
        wouldDo = 'open_petition'
        description = `Would open a Petition on the Altar: "${question}" (${then.options.length} options).`
        preview = { project: targetProject, question, options: then.options, recommended: then.recommended, undoable: external ? false : then.undoable }
        if (!core.services.altar) warnings.push('Altar service is not available.')
        break
      }
      case 'senior': {
        wouldDo = 'wake_senior'
        description = targetProject
          ? `Would wake senior:${targetProject} with fenced ${external ? 'external' : 'system'} event data.`
          : 'Would skip: no target project configured.'
        preview = { conv: targetProject ? `senior:${targetProject}` : null, trust: external ? 'external' : 'system' }
        if (!targetProject) warnings.push('No target project set.')
        if (!core.services.voice) warnings.push('Voice/Senior service is not available.')
        break
      }
      case 'note': {
        const title = then.title ? renderTemplate(then.title, ev, rule.name) : `Automation: ${rule.name}`
        wouldDo = 'create_note'
        description = `Would create a ${then.kind && then.kind !== 'note' ? `${then.kind} note` : 'note'} "${title}"${targetProject ? ` for project ${targetProject}` : ''}.`
        preview = { title, category: then.category ?? 'inbox', kind: then.kind ?? 'note', project: targetProject, trust: external ? 'external' : 'system' }
        if (!core.services.orison) warnings.push('Orison notes service is not available.')
        break
      }
      case 'errand': {
        const title = renderTemplate(then.title, ev, rule.name)
        const brief = renderTemplate(then.brief, ev, rule.name)
        if (!targetProject) {
          wouldDo = 'skip'
          description = 'Would skip: no target project configured for errand.'
          warnings.push('No target project set.')
        } else if (external) {
          wouldDo = 'open_petition'
          description = `Hook events are external: would open an owner-only Petition (recommended: "Do nothing") to start errand "${title}" on ${targetProject}.`
          preview = { project: targetProject, title, brief, recommended: 1, recommendedLabel: 'Do nothing', undoable: false }
        } else {
          const allowed = await mayAutoStartProject(targetProject)
          if (allowed) {
            wouldDo = 'start_errand'
            description = `Project Dispensation allows auto-start: would start errand "${title}" on ${targetProject}.`
            preview = { project: targetProject, title, brief, worker: then.worker }
          } else {
            wouldDo = 'open_petition'
            description = `Project Dispensation requires confirmation: would open a Petition to start errand "${title}" on ${targetProject}.`
            preview = { project: targetProject, title, brief, recommended: 0, undoable: true }
          }
        }
        break
      }
      case 'gather': {
        const topic = renderTemplate(then.topic, ev, rule.name)
        wouldDo = 'gather_topic'
        description = `Would queue gathering for topic "${topic}" (${then.when}).`
        preview = { topic, when: then.when, external }
        if (!core.services.gather) warnings.push('Gather service is not available.')
        break
      }
      case 'tool': {
        const def = core.tools.get(then.tool)
        if (!def) {
          wouldDo = 'skip'
          description = `Would skip: tool "${then.tool}" is not registered.`
          warnings.push(`Tool "${then.tool}" is not registered.`)
        } else if (def.gated) {
          wouldDo = 'refuse'
          description = `Would refuse: tool "${then.tool}" is gated.`
          warnings.push(`Tool "${then.tool}" is gated and forbidden for automations.`)
        } else if (external) {
          wouldDo = 'open_petition'
          description = `Hook events are external: would open an owner-only Petition (recommended: "Do nothing") before calling tool "${then.tool}".`
          preview = { tool: then.tool, args: then.args, recommended: 1, recommendedLabel: 'Do nothing', undoable: false }
        } else {
          wouldDo = 'call_tool'
          description = `Would call registered tool "${then.tool}" with fixed args.`
          preview = { tool: then.tool, args: then.args, project: targetProject }
        }
        break
      }
    }

    return {
      dryRun: true,
      rule: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      matched,
      trust: external ? 'external' : 'system',
      wouldDo,
      description,
      preview,
      warnings,
    }
  }

  async function tick(nowInput?: Date | string | number): Promise<FireOutcome[]> {
    if (disposed) return []
    const nowDate = normalizeNow(nowInput)
    const rules = list({ enabled: true }).filter((r) => r.when.type === 'schedule')
    const outcomes: FireOutcome[] = []
    for (const rule of rules) {
      if (!isScheduleDue(rule, nowDate)) continue
      const summary = `Scheduled run of "${rule.name}" (${rule.when.type === 'schedule' ? rule.when.every ?? rule.when.at : ''})`
      recordAutomationEvent(core, {
        kind: 'schedule',
        source: rule.id,
        project: rule.project,
        trust: 'system',
        summary,
        payload: { rule: rule.id, schedule: rule.when, at: nowDate.toISOString() },
      })
      const ev: TriggerEvent = {
        kind: 'schedule',
        type: 'schedule.tick',
        summary,
        trust: 'system',
        ts: nowDate.toISOString(),
        project: rule.project,
        payload: { rule: rule.id, schedule: rule.when },
      }
      try {
        outcomes.push(await executeRule(rule, ev, nowDate))
      } catch (err) {
        console.error('[automations] schedule rule failed', rule.id, err)
      }
    }
    return outcomes
  }

  function scrollEventToTrigger(ev: ScrollEvent): TriggerEvent {
    const data = ev.data ?? {}
    const eventTrust: Trust = (data.trust === 'external' || ev.actor.kind === 'external' || ev.type === 'hook.received')
      ? 'external'
      : ev.actor.kind
    if (ev.type === 'hook.received') {
      const eventId = typeof data.eventId === 'number' ? data.eventId : undefined
      let payload: unknown = data
      if (eventId != null) {
        const row: any = core.db.prepare('SELECT payload_json FROM automation_events WHERE id = ?').get(eventId)
        if (row?.payload_json) {
          try { payload = JSON.parse(row.payload_json) } catch { payload = row.payload_json }
        }
      }
      return {
        kind: 'hook',
        type: ev.type,
        summary: typeof data.summary === 'string' ? data.summary : ev.summary,
        trust: 'external',
        ts: ev.ts,
        project: ev.project,
        errand: ev.errand,
        hook: typeof data.hook === 'string' ? data.hook : undefined,
        hookEvent: typeof data.event === 'string' ? data.event : undefined,
        payload,
        scrollId: ev.id,
      }
    }
    if (ev.type === 'file.changed') {
      return {
        kind: 'file',
        type: ev.type,
        summary: ev.summary,
        trust: 'system',
        ts: ev.ts,
        project: ev.project ?? (typeof data.project === 'string' ? data.project : undefined),
        path: typeof data.path === 'string' ? data.path : undefined,
        payload: data,
        scrollId: ev.id,
      }
    }
    return {
      kind: 'scroll',
      type: ev.type,
      summary: ev.summary,
      trust: eventTrust,
      ts: ev.ts,
      project: ev.project,
      errand: ev.errand,
      payload: data,
      scrollId: ev.id,
    }
  }

  // Handle Petition approvals for hook-gated actions, dispensation-gated errands, and proposed rules.
  unsubs.push(
    core.scroll.on('petition.answered', (ev: ScrollEvent) => {
      if (disposed) return
      const petId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
      if (!petId) return
      const pending: any = core.db.prepare('SELECT * FROM automation_pending WHERE petition_id = ?').get(petId)
      if (!pending) return
      core.db.prepare('DELETE FROM automation_pending WHERE petition_id = ?').run(petId)
      if (Number(ev.data?.chosen) !== 0) return

      const payload = JSON.parse(pending.payload_json)
      if (pending.kind === 'enable_rule') {
        if (!isOwner(ev.actor)) return
        const rule = pending.rule_id ? get(pending.rule_id) : null
        if (!rule) return
        core.db.prepare('UPDATE automation_rules SET enabled = 1, updated_at = ? WHERE id = ?').run(core.now(), rule.id)
        watches.sync(list())
        core.scroll.append({
          type: 'automation.enabled',
          actor: ev.actor,
          project: rule.project,
          summary: `Enabled proposed automation "${rule.name}".`,
          data: { rule: rule.id, petition: petId },
        })
        return
      }

      if (pending.kind === 'action') {
        if (payload.external && !isOwner(ev.actor)) return
        if (payload.action === 'errand' && core.services.ophanim?.create) {
          track(
            core.services.ophanim.create({ ...payload.errand, start: true }, ev.actor)
              .then(() => undefined)
              .catch((err: any) => console.error('[automations] approved errand failed', err)),
          )
        } else if (payload.action === 'tool') {
          const def = core.tools.get(payload.tool)
          if (!def || def.gated) return
          track(
            core.tools.call(payload.tool, payload.args ?? {}, { actor: ev.actor, project: payload.project })
              .then(() => undefined)
              .catch((err: any) => console.error('[automations] approved tool call failed', err)),
          )
        }
      }
    }),
  )

  unsubs.push(
    core.scroll.on('petition.dismissed', (ev: ScrollEvent) => {
      if (typeof ev.data?.id === 'string') core.db.prepare('DELETE FROM automation_pending WHERE petition_id = ?').run(ev.data.id)
    }),
  )

  // Started by hand elsewhere: the card that asks to start the same errand has its answer.
  unsubs.push(
    core.scroll.on('errand.created', (ev: ScrollEvent) => {
      if (disposed || ev.actor.kind !== 'you' || !ev.data?.start) return
      dropPending((kind, payload) => kind === 'action' && payload.action === 'errand' && sameErrand(payload.errand, ev), ev.actor)
    }),
  )

  // Re-sync file watchers if a new project is registered after startup.
  unsubs.push(
    core.scroll.on('project.registered', () => {
      if (!disposed) watches.sync(list())
    }),
  )

  // Main Scroll event dispatcher for hook, file, and scroll rules.
  unsubs.push(
    core.scroll.on('*', (ev: ScrollEvent) => {
      if (disposed) return
      // Never trigger on automation meta-events or actions emitted by an automation rule itself.
      if (ev.type.startsWith('automation.')) return
      if (ev.actor.id.startsWith('automation:')) return

      const trigger = scrollEventToTrigger(ev)
      const rules = list({ enabled: true })
      const matching = rules.filter((r) => ruleMatchesEvent(r, trigger))
      if (matching.length === 0) return

      for (const rule of matching) {
        track(
          executeRule(rule, trigger)
            .then(() => undefined)
            .catch((err) => console.error('[automations] rule failed', rule.id, err)),
        )
      }
    }),
  )

  // ── Routes ─────────────────────────────────────────────────────────────────

  // Inbound hooks: outside /api, no sign-in, HMAC-SHA256 verified against Ark secret.
  core.app.post('/hooks/:id', async (c) => {
    const res = await hooks.receiveHook(c, flush)
    return c.json({ ok: true, ...res }, 202)
  })

  // Static subpaths MUST come before /api/automations/:id.
  core.app.get('/api/automations/events', requireYou, (c) => {
    const q = c.req.query()
    return c.json(hooks.listEvents({
      limit: q.limit ? Number(q.limit) : undefined,
      source: q.hook || q.source || undefined,
      kind: q.kind || undefined,
    }))
  })

  core.app.get('/api/automations/hooks', requireYou, (c) => c.json(hooks.listHooks()))

  core.app.post('/api/automations/hooks', requireYou, async (c) => {
    const body = await c.req.json().catch(() => ({})) as { id?: string; name?: string; project?: string }
    const created = hooks.createHook(body, c.get('actor'))
    return c.json(created, 201)
  })

  core.app.delete('/api/automations/hooks/:id', requireYou, (c) => {
    hooks.deleteHook(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.get('/api/automations', requireYou, (c) => {
    const q = c.req.query()
    const enabled = q.enabled === '1' || q.enabled === 'true'
      ? true
      : q.enabled === '0' || q.enabled === 'false'
        ? false
        : undefined
    return c.json(list({ project: q.project || undefined, enabled }))
  })

  core.app.post('/api/automations', requireYou, async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== 'object') throw new ToolError('Invalid JSON body.', 400)
    const rule = create(body as Record<string, unknown>, c.get('actor'))
    return c.json(rule, 201)
  })

  core.app.get('/api/automations/:id', requireYou, (c) => {
    const rule = get(c.req.param('id'))
    if (!rule) throw new ToolError(`Automation "${c.req.param('id')}" not found.`, 404)
    return c.json(rule)
  })

  core.app.put('/api/automations/:id', requireYou, async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== 'object') throw new ToolError('Invalid JSON body.', 400)
    const updated = update(c.req.param('id'), body as Record<string, unknown>, c.get('actor'))
    return c.json(updated)
  })

  core.app.delete('/api/automations/:id', requireYou, (c) => {
    remove(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.post('/api/automations/:id/test', requireYou, async (c) => {
    const body = await c.req.json().catch(() => ({})) as { event?: Partial<TriggerEvent> }
    const result = await dryRun(c.req.param('id'), body?.event)
    return c.json(result)
  })

  // ── Tools ──────────────────────────────────────────────────────────────────

  core.tools.register({
    name: 'automation.list',
    plugin: 'automations',
    description: 'List configured automation rules, optionally filtered by project or enabled state.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Optional project id filter' },
        enabled: { type: 'boolean', description: 'Optional enabled state filter' },
      },
    },
    handler(input, ctx) {
      if (ctx.actor.kind === 'you' && !isOwner(ctx.actor)) {
        throw new ToolError('Only an owner may inspect automation rules.', 403)
      }
      return list({
        project: typeof input?.project === 'string' && input.project.trim() ? input.project.trim() : undefined,
        enabled: typeof input?.enabled === 'boolean' ? input.enabled : undefined,
      })
    },
  })

  core.tools.register({
    name: 'automation.propose',
    plugin: 'automations',
    description: 'Propose a new automation rule. It is always created disabled, and a Petition asks an owner to turn it on.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short human name for the rule' },
        when: { type: 'object', description: 'Trigger matcher: hook, file, schedule, or scroll' },
        then: { type: 'object', description: 'Action: petition, senior, note, errand, gather, or tool (non-gated only)' },
        project: { type: 'string', description: 'Optional target project id' },
        maxPerHour: { type: 'integer', minimum: 1, description: 'Maximum fires per hour (default 6)' },
        reason: { type: 'string', description: 'Why this automation is useful' },
      },
      required: ['name', 'when', 'then'],
    },
    handler(input, ctx) {
      if (ctx.actor.kind === 'external') {
        throw new ToolError('External sources cannot propose automation rules.', 403)
      }
      if (ctx.actor.kind === 'you' && !isOwner(ctx.actor)) {
        throw new ToolError('Only an owner or hub agent may propose automation rules.', 403)
      }
      const rule = create(
        {
          ...input,
          project: input?.project ?? ctx.project,
        },
        ctx.actor,
        { forceDisabled: true },
      )
      const reason = typeof input?.reason === 'string' && input.reason.trim() ? `\n\nReason: ${input.reason.trim()}` : ''
      const context = [
        `Proposed rule \`${rule.id}\` (**${rule.name}**) was created **disabled**.`,
        `Trigger (\`when\`):\n${fenceBlock('json', JSON.stringify(rule.when, null, 2))}`,
        `Action (\`then\`):\n${fenceBlock('json', JSON.stringify(rule.then, null, 2))}`,
        `Rate limit: ${rule.maxPerHour}/hour.${reason}`,
      ].join('\n\n')

      let petitionId: string | undefined
      if (core.services.altar?.open) {
        const pet = core.services.altar.open({
          project: rule.project,
          from: ctx.actor,
          question: `Enable proposed automation "${rule.name}"?`,
          context,
          options: [
            { label: 'Enable rule', consequence: `Turn on "${rule.name}" so it fires on matching events` },
            { label: 'Keep disabled', consequence: 'Leave the rule off (you can edit or delete it later)' },
          ],
          recommended: 1,
          undoable: false,
        })
        petitionId = pet.id
        core.db.prepare(
          `INSERT OR REPLACE INTO automation_pending (petition_id, kind, rule_id, payload_json, created_at)
           VALUES (?, 'enable_rule', ?, ?, ?)`,
        ).run(pet.id, rule.id, JSON.stringify({ ruleId: rule.id }), core.now())
      }
      return { rule, petition: petitionId }
    },
  })

  // Start file watches for any already-enabled file rules.
  watches.sync(list())

  // 60s schedule loop (unref, off under NODE_TEST_CONTEXT unless explicitly enabled).
  let timer: ReturnType<typeof setInterval> | null = null
  if (opts.timer ?? !process.env.NODE_TEST_CONTEXT) {
    timer = setInterval(() => {
      void tick().catch((err) => console.error('[automations] tick failed', err))
    }, SCHEDULE_INTERVAL_MS)
    timer.unref()
  }

  const dispose = () => {
    disposed = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    watches.dispose()
    for (const off of unsubs) off()
    unsubs.length = 0
  }
  activeCleanup = dispose

  const service: AutomationsService = {
    list,
    get,
    create,
    update,
    remove,
    dryRun,
    tick,
    listEvents: hooks.listEvents,
    listHooks: hooks.listHooks,
    createHook: hooks.createHook,
    deleteHook: hooks.deleteHook,
    flush,
    dispose,
  }
  core.services.automations = service
  return service
}
