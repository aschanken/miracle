// PFMB Versioned Dynamo Circuits:
// Declarative Talent Loop graphs live in <projectRoot>/.project/circuits/<slug>.yaml (or .yml/.json).
// Starting a run creates a Talent Loop session, opens/updates a Living Data Epiphany Observatory artifact,
// bridges HUMAN bricks through Altar Petitions (OYAU), offers owner-only Petitions for MUTATE evolutions,
// and harvests worked/dead-end/champion Field Log entries back into .project/remembrance/circuits.md and LEDGER.md.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import {
  talentLoopCreate,
  talentLoopGet,
  talentLoopHuman,
  talentLoopPlay,
  talentLoopPutGraph,
  talentLoopStop,
  talentLoopStream,
} from './client.ts'

export const CIRCUIT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/
const CIRCUIT_EXTS = new Set(['.yaml', '.yml', '.json'])

export interface CircuitDefinition {
  slug: string
  name: string
  description?: string
  file: string
  blocks: Record<string, unknown>[]
  edges: Record<string, unknown>[]
  vars?: Record<string, string>
  config?: Record<string, unknown>
}

export interface CircuitRun {
  id: string
  project: string
  slug: string
  talentSession: string
  artifactId?: string
  state: string
  round: number
  maxRounds: number
  spendUsd: number
  startedAt: string
  updatedAt: string
}

export interface TalentCircuitsService {
  list(project: string, actor?: Actor): { circuits: CircuitDefinition[]; runs: CircuitRun[] }
  save(project: string, slug: string, raw: unknown, actor: Actor): CircuitDefinition
  run(
    project: string,
    slug: string,
    input: { vars?: Record<string, string>; maxRounds?: number; capUsd?: number; timeLimitMin?: number },
    actor: Actor,
  ): Promise<CircuitRun>
  stop(runId: string, actor: Actor): Promise<CircuitRun>
  waitForRun(runId: string): Promise<void>
}

function assertValidSlug(slug: string): string {
  const s = slug.trim()
  if (!CIRCUIT_SLUG_RE.test(s)) {
    throw new ToolError('Circuit slug must match /^[a-z0-9][a-z0-9_-]{0,48}$/.', 400)
  }
  return s
}

function circuitsDirOf(projectPath: string): string {
  return resolve(projectPath, '.project', 'circuits')
}

function validateCircuitPayload(slug: string, raw: unknown): Omit<CircuitDefinition, 'file'> {
  let obj: any = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) throw new ToolError('Circuit definition is empty.', 400)
    try {
      obj = trimmed.startsWith('{') ? JSON.parse(trimmed) : parseYaml(trimmed)
    } catch (err) {
      throw new ToolError(`Invalid circuit YAML/JSON: ${err instanceof Error ? err.message : String(err)}`, 400)
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new ToolError('Circuit must be an object with blocks and edges.', 400)
  }
  if (!Array.isArray(obj.blocks) || obj.blocks.length === 0) {
    throw new ToolError('Circuit must include a non-empty blocks array.', 400)
  }
  if (!Array.isArray(obj.edges)) {
    throw new ToolError('Circuit must include an edges array.', 400)
  }

  const seenIds = new Set<string>()
  const blocks: Record<string, unknown>[] = []
  for (const b of obj.blocks) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      throw new ToolError('Each block must be an object.', 400)
    }
    const id = typeof b.id === 'string' ? b.id.trim() : ''
    const kind = typeof b.kind === 'string' ? b.kind.trim() : ''
    if (!id || !kind) throw new ToolError('Each block needs a non-empty string id and kind.', 400)
    if (seenIds.has(id)) throw new ToolError(`Duplicate block id "${id}".`, 400)
    seenIds.add(id)
    blocks.push({ ...b, id, kind })
  }

  const edges: Record<string, unknown>[] = []
  for (const e of obj.edges) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      throw new ToolError('Each edge must be an object.', 400)
    }
    const from = typeof e.from === 'string' ? e.from.trim() : ''
    const to = typeof e.to === 'string' ? e.to.trim() : ''
    if (!from || !to) throw new ToolError('Each edge needs non-empty from and to block ids.', 400)
    if (!seenIds.has(from)) throw new ToolError(`Edge references unknown source block "${from}".`, 400)
    if (!seenIds.has(to)) throw new ToolError(`Edge references unknown target block "${to}".`, 400)
    edges.push({ ...e, from, to })
  }

  const vars: Record<string, string> = {}
  if (obj.vars !== undefined) {
    if (!obj.vars || typeof obj.vars !== 'object' || Array.isArray(obj.vars)) {
      throw new ToolError('Circuit vars must be an object.', 400)
    }
    for (const [k, v] of Object.entries(obj.vars)) {
      if (v === undefined || v === null) continue
      vars[String(k)] = String(v)
    }
  }

  const config = obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)
    ? { ...(obj.config as Record<string, unknown>) }
    : undefined

  return {
    slug,
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 120) : slug,
    ...(typeof obj.description === 'string' && obj.description.trim() ? { description: obj.description.trim().slice(0, 600) } : {}),
    blocks,
    edges,
    ...(Object.keys(vars).length ? { vars } : {}),
    ...(config ? { config } : {}),
  }
}

function readCircuitFile(filePath: string, slug: string): CircuitDefinition {
  const raw = readFileSync(filePath, 'utf8')
  const parsed = extname(filePath).toLowerCase() === '.json' ? JSON.parse(raw) : parseYaml(raw)
  const valid = validateCircuitPayload(slug, parsed)
  return { ...valid, file: filePath }
}

function findCircuitFile(projectPath: string, slug: string): string | undefined {
  const dir = circuitsDirOf(projectPath)
  for (const ext of ['.yaml', '.yml', '.json']) {
    const candidate = join(dir, `${slug}${ext}`)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function rowToRun(r: any): CircuitRun {
  return {
    id: String(r.id),
    project: String(r.project),
    slug: String(r.slug),
    talentSession: String(r.talent_session),
    ...(r.artifact_id ? { artifactId: String(r.artifact_id) } : {}),
    state: String(r.state),
    round: Number(r.round ?? 0),
    maxRounds: Number(r.max_rounds ?? 0),
    spendUsd: Number(r.spend_usd ?? 0),
    startedAt: String(r.started_at),
    updatedAt: String(r.updated_at),
  }
}

function normalizeVars(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().slice(0, 120)
    if (!key || v === undefined || v === null) continue
    out[key] = String(v)
  }
  return out
}

export function registerTalentCircuits(core: Core, opts: { fetch?: typeof fetch } = {}): TalentCircuitsService {
  const doFetch = opts.fetch ?? fetch
  const base = () => String(core.config.talentUrl ?? '').replace(/\/+$/, '')

  core.migrate(
    'talent.circuits.001',
    `CREATE TABLE IF NOT EXISTS talent_circuit_runs (
       id TEXT PRIMARY KEY,
       project TEXT NOT NULL,
       slug TEXT NOT NULL,
       talent_session TEXT NOT NULL,
       artifact_id TEXT,
       state TEXT NOT NULL,
       round INTEGER NOT NULL DEFAULT 0,
       max_rounds INTEGER NOT NULL DEFAULT 0,
       spend_usd REAL NOT NULL DEFAULT 0,
       started_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );
     CREATE INDEX IF NOT EXISTS talent_circuit_runs_project ON talent_circuit_runs(project, started_at DESC);`,
  )

  const activeWatchers = new Map<string, { ctrl: AbortController; done: Promise<void> }>()

  const ladder = () => {
    const l = core.services.ladder
    if (!l) throw new ToolError('Projects (Ladder) service is not available.', 503)
    return l
  }

  function requireProject(projectId: string, actor?: Actor) {
    const l = ladder()
    const proj = l.get?.(projectId)
    if (!proj) throw new ToolError(`Project not found: ${projectId}`, 404)
    if (actor && l.canAccess && !l.canAccess(projectId, actor)) {
      throw new ToolError('You do not have access to this project.', 403)
    }
    return proj
  }

  function requireOwnerOnly(actor: Actor | undefined, action: string): void {
    if (!isOwner(actor)) {
      throw new ToolError(`Only the owner may ${action} (OYAU).`, 403)
    }
  }

  function updateRun(run: CircuitRun): void {
    run.updatedAt = core.now()
    core.db.prepare(
      `UPDATE talent_circuit_runs
       SET artifact_id = ?, state = ?, round = ?, max_rounds = ?, spend_usd = ?, updated_at = ?
       WHERE id = ?`,
    ).run(run.artifactId ?? null, run.state, run.round, run.maxRounds, run.spendUsd, run.updatedAt, run.id)
  }

  function summaryStats(run: CircuitRun, extra: Record<string, unknown> = {}) {
    return [
      { label: 'State', value: run.state },
      { label: 'Round', value: run.maxRounds ? `${run.round} / ${run.maxRounds}` : String(run.round) },
      { label: 'Spend', value: `$${run.spendUsd.toFixed(4)}` },
      ...(extra.phase ? [{ label: 'Phase', value: String(extra.phase) }] : []),
    ]
  }

  function varsFacts(vars: Record<string, string>) {
    const entries = Object.entries(vars)
    if (!entries.length) return [{ label: '(none)', value: 'No vars yet' }]
    return entries.slice(0, 24).map(([label, value]) => ({ label, value: String(value).slice(0, 300) }))
  }

  function ensureObservatoryArtifact(projectId: string, def: CircuitDefinition, run: CircuitRun, vars: Record<string, string>, actor: Actor): string | undefined {
    const epiphany = core.services.epiphany
    if (!epiphany?.compose) return undefined
    const circuitTag = `circuit-${def.slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 24)}`
    const existing = (epiphany.list?.(projectId, actor) ?? []).find(
      (a: any) => !a.archivedAt && (a.title === `Circuit Observatory: ${def.name}` || (Array.isArray(a.tags) && a.tags.includes(circuitTag))),
    )
    const composed = epiphany.compose(
      {
        ...(existing?.id ? { id: existing.id } : {}),
        scope: projectId,
        title: `Circuit Observatory: ${def.name}`,
        intro: def.description ?? `Live telemetry for Dynamo circuit \`${def.slug}\` on project \`${projectId}\`.`,
        tags: ['circuit', circuitTag, 'observatory'],
        blocks: [
          { type: 'stats', data: 'summary' },
          { type: 'heading', text: 'Field Log', level: 2 },
          { type: 'table', data: 'ledger', columns: ['round', 'kind', 'outcome', 'title', 'body'], title: 'Recent entries' },
          { type: 'heading', text: 'Vars', level: 2 },
          { type: 'facts', data: 'vars' },
        ],
        data: {
          summary: summaryStats(run),
          ledger: [],
          vars: varsFacts(vars),
        },
      },
      actor,
    )
    return composed?.id
  }

  function pushSummary(artId: string | undefined, run: CircuitRun, actor: Actor): void {
    if (!artId) return
    try {
      core.services.epiphany?.data?.set?.(artId, 'summary', summaryStats(run), actor)
    } catch { /* non-fatal */ }
  }

  function pushVars(artId: string | undefined, vars: Record<string, string>, actor: Actor): void {
    if (!artId) return
    try {
      core.services.epiphany?.data?.set?.(artId, 'vars', varsFacts(vars), actor)
    } catch { /* non-fatal */ }
  }

  function pushLedger(artId: string | undefined, entry: any, actor: Actor): void {
    if (!artId || !entry || typeof entry !== 'object') return
    try {
      core.services.epiphany?.data?.append?.(
        artId,
        'ledger',
        {
          round: Number(entry.round ?? 0),
          kind: String(entry.kind ?? 'note'),
          outcome: String(entry.outcome ?? 'info'),
          title: String(entry.title ?? ''),
          body: String(entry.body ?? '').slice(0, 600),
        },
        { keep: 200 },
        actor,
      )
    } catch { /* non-fatal */ }
  }

  function saveCircuitToDisk(projectId: string, slug: string, raw: unknown, actor: Actor): CircuitDefinition {
    requireOwnerOnly(actor, 'save a circuit')
    const validSlug = assertValidSlug(slug)
    const proj = requireProject(projectId, actor)
    const valid = validateCircuitPayload(validSlug, raw)
    const dir = circuitsDirOf(proj.path)
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${validSlug}.yaml`)
    const doc = {
      name: valid.name,
      ...(valid.description ? { description: valid.description } : {}),
      blocks: valid.blocks,
      edges: valid.edges,
      ...(valid.vars ? { vars: valid.vars } : {}),
      ...(valid.config ? { config: valid.config } : {}),
    }
    writeFileSync(filePath, stringifyYaml(doc), 'utf8')
    core.scroll.append({
      type: 'circuit.saved',
      actor,
      project: projectId,
      summary: `Saved Dynamo circuit "${valid.name}" (${validSlug}) to .project/circuits/${validSlug}.yaml.`,
      data: { project: projectId, slug: validSlug, blocks: valid.blocks.length, edges: valid.edges.length },
    })
    return { ...valid, file: filePath }
  }

  function list(projectId: string, actor?: Actor): { circuits: CircuitDefinition[]; runs: CircuitRun[] } {
    const proj = requireProject(projectId, actor)
    const dir = circuitsDirOf(proj.path)
    const circuits: CircuitDefinition[] = []
    if (existsSync(dir)) {
      const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const ent of entries) {
        if (!ent.isFile()) continue
        const ext = extname(ent.name).toLowerCase()
        if (!CIRCUIT_EXTS.has(ext)) continue
        const slug = basename(ent.name, ext)
        if (!CIRCUIT_SLUG_RE.test(slug)) continue
        try {
          circuits.push(readCircuitFile(join(dir, ent.name), slug))
        } catch {
          // Skip unparseable circuit files in listing.
        }
      }
    }
    const rows = core.db.prepare(
      'SELECT * FROM talent_circuit_runs WHERE project = ? ORDER BY started_at DESC LIMIT 50',
    ).all(projectId) as any[]
    return { circuits, runs: rows.map(rowToRun) }
  }

  async function harvestResults(run: CircuitRun, loopState: any, actor: Actor): Promise<void> {
    const l = core.services.ladder
    if (!l) return
    const entries: any[] = Array.isArray(loopState?.ledger) ? loopState.ledger : []
    const notable = entries.filter((e) => e && (e.outcome === 'worked' || e.outcome === 'dead-end' || e.kind === 'champion'))
    if (notable.length > 0 && l.remembrance?.write) {
      let existing = ''
      try { existing = String(l.remembrance.read(run.project, 'circuits', actor) ?? '') } catch { existing = '' }
      const header = `## Run ${run.id} — ${run.slug} (${core.now()})`
      const lines = notable.map((e) => {
        const tag = e.kind === 'champion' ? 'champion' : String(e.outcome ?? 'info')
        const title = String(e.title ?? '').trim()
        const body = String(e.body ?? '').trim().replace(/\s+/g, ' ').slice(0, 400)
        return `- [${tag}] (round ${Number(e.round ?? 0)}) **${title}**${body ? `: ${body}` : ''}`
      })
      const next = [existing.trim(), [header, ...lines].join('\n')].filter(Boolean).join('\n\n')
      try {
        l.remembrance.write(run.project, 'circuits', next, actor)
      } catch { /* non-fatal */ }
    }
    if (l.appendLedger) {
      try {
        l.appendLedger(
          run.project,
          `Circuit ${run.slug} (${run.id}) finished: state=${run.state}, rounds=${run.round}, spend=$${run.spendUsd.toFixed(4)}, lessons=${notable.length}.`,
          actor,
        )
      } catch { /* non-fatal */ }
    }
  }

  /** The card a paused run is waiting on, by run. */
  const waitingCards = new Map<string, string>()

  async function handleHumanPause(
    run: CircuitRun,
    pending: any,
    b: string,
    actor: Actor,
    handledHuman: Set<string>,
  ): Promise<'approve' | 'reject' | 'stop' | 'skip' | 'dismissed'> {
    const key = `${Number(pending?.round ?? run.round)}:${String(pending?.blockId ?? 'human')}`
    if (handledHuman.has(key)) return 'skip'
    handledHuman.add(key)

    const altar = core.services.altar
    if (!altar?.open || !altar?.waitFor) {
      return 'skip'
    }

    const label = String(pending?.label ?? 'Human review')
    const prompt = String(pending?.prompt ?? 'Review the circuit output before it continues.')
    const pet = altar.open({
      project: run.project,
      from: { kind: 'agent', id: `circuit:${run.slug}`, name: `Circuit (${run.slug})` },
      question: `Circuit "${run.slug}" — ${label}`,
      context: prompt,
      options: [
        { label: 'Approve (pass)', consequence: 'Resume the circuit along the pass branch.' },
        { label: 'Revise (fail)', consequence: 'Resume the circuit along the fail/revise branch.' },
        { label: 'Target Hit (stop)', consequence: 'Stop the circuit and mark target hit.' },
      ],
      recommended: 0,
      undoable: false,
    })

    run.state = 'awaiting_human'
    updateRun(run)
    pushSummary(run.artifactId, run, actor)

    waitingCards.set(run.id, pet.id)
    const answered = await altar.waitFor(pet.id)
    waitingCards.delete(run.id)
    if (answered.state !== 'answered') {
      // Put down, not judged: the circuit ends here. Talent is told, or its session would wait for good.
      if (answered.state === 'dismissed') await talentLoopHuman(b, run.talentSession, { decision: 'stop', ...(answered.reply ? { note: answered.reply } : {}) }, { fetch: doFetch })
      return 'dismissed'
    }
    const decision: 'approve' | 'reject' | 'stop' =
      answered.chosen === 0 ? 'approve' : answered.chosen === 1 ? 'reject' : 'stop'
    await talentLoopHuman(b, run.talentSession, { decision }, { fetch: doFetch })
    return decision
  }

  function handleGraphPatched(run: CircuitRun, event: any, actor: Actor): void {
    const altar = core.services.altar
    if (!altar?.open || !altar?.waitFor) return
    const mutated = {
      name: run.slug,
      blocks: Array.isArray(event.blocks) ? event.blocks : [],
      edges: Array.isArray(event.edges) ? event.edges : [],
      ...(event.vars && typeof event.vars === 'object' ? { vars: event.vars } : {}),
      ...(event.config && typeof event.config === 'object' ? { config: event.config } : {}),
    }
    const pet = altar.open({
      project: run.project,
      from: { kind: 'agent', id: `circuit:${run.slug}`, name: `Circuit (${run.slug})` },
      question: `Save evolved circuit "${run.slug}" to .project/circuits/${run.slug}.yaml?`,
      context: typeof event.summary === 'string' && event.summary.trim()
        ? event.summary.trim()
        : `A MUTATE block patched "${run.slug}" (${mutated.blocks.length} blocks, ${mutated.edges.length} edges). Approve to write the evolved graph back to the project.`,
      options: [
        { label: 'Save evolved circuit', consequence: `Overwrite .project/circuits/${run.slug}.yaml` },
        { label: 'Discard mutation', consequence: 'Keep the previous circuit file on disk.' },
      ],
      recommended: 1,
      undoable: false,
    })
    void altar.waitFor(pet.id).then((ans: any) => {
      if (ans.state === 'answered' && ans.chosen === 0) {
        try {
          saveCircuitToDisk(run.project, run.slug, mutated, actor)
        } catch { /* non-fatal */ }
      }
    }).catch(() => {})
  }

  function startStreamWatcher(run: CircuitRun, b: string, actor: Actor): Promise<void> {
    const ctrl = new AbortController()
    const handledHuman = new Set<string>()

    const done = (async () => {
      let lastState: any = null
      let pendingHumanToHandle: any = null
      try {
        // Loop so that resuming after a HUMAN brick reconnects to the resumed SSE stream.
        for (let hop = 0; hop < 32 && !ctrl.signal.aborted; hop++) {
          pendingHumanToHandle = null
          await talentLoopStream(
            b,
            run.talentSession,
            async (e) => {
              if (!e || typeof e !== 'object') return
              if (e.type === 'round_end') {
                run.round = Number(e.round ?? e.record?.round ?? run.round)
                if (typeof e.record?.status === 'string') run.state = e.record.status
                updateRun(run)
                pushSummary(run.artifactId, run, actor)
                if (e.record?.varsSnapshot && typeof e.record.varsSnapshot === 'object') {
                  pushVars(run.artifactId, e.record.varsSnapshot, actor)
                }
              } else if (e.type === 'ledger_add' && e.entry) {
                pushLedger(run.artifactId, e.entry, actor)
              } else if (e.type === 'vars' && e.vars && typeof e.vars === 'object') {
                pushVars(run.artifactId, e.vars, actor)
              } else if (e.type === 'spend') {
                if (typeof e.spendUsd === 'number' && Number.isFinite(e.spendUsd)) {
                  run.spendUsd = e.spendUsd
                }
                updateRun(run)
                pushSummary(run.artifactId, run, actor)
              } else if (e.type === 'graph_patched') {
                handleGraphPatched(run, e, actor)
              } else if (e.type === 'state' && e.state && typeof e.state === 'object') {
                lastState = e.state
                if (typeof e.state.phase === 'string') run.state = e.state.phase
                if (typeof e.state.currentRound === 'number') run.round = e.state.currentRound
                if (typeof e.state.spendUsd === 'number') run.spendUsd = e.state.spendUsd
                if (e.state.vars && typeof e.state.vars === 'object') {
                  pushVars(run.artifactId, e.state.vars, actor)
                }
                updateRun(run)
                pushSummary(run.artifactId, run, actor)
                if (e.state.phase === 'awaiting_human' && e.state.pendingHuman) {
                  pendingHumanToHandle = e.state.pendingHuman
                }
              }
            },
            { fetch: doFetch, signal: ctrl.signal },
          )

          if (pendingHumanToHandle && !ctrl.signal.aborted) {
            const decision = await handleHumanPause(run, pendingHumanToHandle, b, actor, handledHuman)
            if (decision === 'approve' || decision === 'reject') {
              run.state = 'running'
              updateRun(run)
              pushSummary(run.artifactId, run, actor)
              continue
            }
            if (decision === 'dismissed') {
              run.state = 'stopped'
              break
            }
            if (decision === 'stop') {
              run.state = 'target_hit'
              break
            }
          }
          break
        }
      } catch (err) {
        if (ctrl.signal.aborted) {
          run.state = 'stopped'
        } else {
          run.state = 'error'
          core.scroll.append({
            type: 'circuit.error',
            actor,
            project: run.project,
            summary: `Circuit "${run.slug}" stream failed: ${err instanceof Error ? err.message : String(err)}`,
            data: { run: run.id, slug: run.slug },
          })
        }
      } finally {
        try {
          const got = await talentLoopGet(b, run.talentSession, { fetch: doFetch })
          if (got?.loop) lastState = got.loop
        } catch { /* use last streamed state */ }

        if (lastState) {
          if (typeof lastState.currentRound === 'number' && lastState.currentRound > run.round) {
            run.round = lastState.currentRound
          }
          if (typeof lastState.spendUsd === 'number' && Number.isFinite(lastState.spendUsd)) {
            run.spendUsd = lastState.spendUsd
          }
          if (run.state === 'running' && typeof lastState.phase === 'string') {
            run.state = lastState.phase
          }
        }
        if (run.state === 'running') run.state = ctrl.signal.aborted ? 'stopped' : 'done'
        updateRun(run)
        pushSummary(run.artifactId, run, actor)
        if (lastState?.vars && typeof lastState.vars === 'object') {
          pushVars(run.artifactId, lastState.vars, actor)
        }
        await harvestResults(run, lastState, actor)
        core.scroll.append({
          type: 'circuit.finished',
          actor,
          project: run.project,
          summary: `Dynamo circuit "${run.slug}" finished (${run.state}, ${run.round} ${run.round === 1 ? 'round' : 'rounds'}, $${run.spendUsd.toFixed(4)}).`,
          data: {
            run: run.id,
            slug: run.slug,
            talentSession: run.talentSession,
            artifactId: run.artifactId,
            state: run.state,
            round: run.round,
            spendUsd: run.spendUsd,
          },
        })
        activeWatchers.delete(run.id)
      }
    })()

    activeWatchers.set(run.id, { ctrl, done })
    return done
  }

  async function runCircuit(
    projectId: string,
    slug: string,
    input: { vars?: Record<string, string>; maxRounds?: number; capUsd?: number; timeLimitMin?: number },
    actor: Actor,
  ): Promise<CircuitRun> {
    if (actor.kind === 'external') {
      throw new ToolError('Circuits cannot be launched from external trust (OYAU).', 403)
    }
    requireOwnerOnly(actor, 'run a Dynamo circuit')
    const validSlug = assertValidSlug(slug)
    const proj = requireProject(projectId, actor)
    const filePath = findCircuitFile(proj.path, validSlug)
    if (!filePath) throw new ToolError(`Circuit not found: ${validSlug}`, 404)
    const def = readCircuitFile(filePath, validSlug)

    const b = base()
    if (!b) throw new ToolError('No Talent address is set.', 503)

    const mergedVars = { ...(def.vars ?? {}), ...normalizeVars(input.vars) }
    const maxRounds = typeof input.maxRounds === 'number' && Number.isFinite(input.maxRounds)
      ? Math.max(1, Math.round(input.maxRounds))
      : typeof def.config?.maxRounds === 'number' && Number.isFinite(Number(def.config.maxRounds))
        ? Math.max(0, Math.round(Number(def.config.maxRounds)))
        : 0
    const mergedConfig = {
      ...(def.config ?? {}),
      workdir: proj.path,
      ...(typeof input.maxRounds === 'number' && Number.isFinite(input.maxRounds) ? { maxRounds } : {}),
      ...(typeof input.capUsd === 'number' && Number.isFinite(input.capUsd) ? { capUsd: Math.max(0, input.capUsd) } : {}),
      ...(typeof input.timeLimitMin === 'number' && Number.isFinite(input.timeLimitMin) ? { timeLimitMin: Math.max(0, input.timeLimitMin) } : {}),
    }

    const created = await talentLoopCreate(b, { title: `Miracle: ${proj.name} / ${def.name}` }, { fetch: doFetch })
    const talentSession = String(created?.id ?? '')
    if (!talentSession) throw new ToolError('Talent opened no Loop session.', 502)

    await talentLoopPutGraph(
      b,
      talentSession,
      {
        title: `Miracle: ${proj.name} / ${def.name}`,
        blocks: def.blocks,
        edges: def.edges,
        vars: mergedVars,
        config: mergedConfig,
      },
      { fetch: doFetch },
    )

    const now = core.now()
    const run: CircuitRun = {
      id: core.uid('cir'),
      project: projectId,
      slug: validSlug,
      talentSession,
      state: 'running',
      round: 0,
      maxRounds,
      spendUsd: 0,
      startedAt: now,
      updatedAt: now,
    }

    run.artifactId = ensureObservatoryArtifact(projectId, def, run, mergedVars, actor)
    core.db.prepare(
      `INSERT INTO talent_circuit_runs
         (id, project, slug, talent_session, artifact_id, state, round, max_rounds, spend_usd, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(run.id, run.project, run.slug, run.talentSession, run.artifactId ?? null, run.state, run.round, run.maxRounds, run.spendUsd, run.startedAt, run.updatedAt)

    await talentLoopPlay(b, talentSession, {}, { fetch: doFetch })

    core.scroll.append({
      type: 'circuit.started',
      actor,
      project: projectId,
      summary: `Started Dynamo circuit "${def.name}" (${validSlug}) on project "${proj.name}".`,
      data: { run: run.id, slug: validSlug, talentSession, artifactId: run.artifactId },
    })

    void startStreamWatcher(run, b, actor)
    return run
  }

  async function stopRun(runId: string, actor: Actor): Promise<CircuitRun> {
    requireOwnerOnly(actor, 'stop a Dynamo circuit')
    const row: any = core.db.prepare('SELECT * FROM talent_circuit_runs WHERE id = ?').get(runId)
    if (!row) throw new ToolError(`Circuit run not found: ${runId}`, 404)
    const run = rowToRun(row)
    const b = base()
    if (b) {
      await talentLoopStop(b, run.talentSession, { fetch: doFetch }).catch(() => {})
    }
    const watcher = activeWatchers.get(run.id)
    if (watcher) watcher.ctrl.abort()
    const card = waitingCards.get(run.id)
    if (card) try { core.services.altar?.withdraw?.(card, actor) } catch { /* answered in the meantime */ }
    run.state = 'stopped'
    updateRun(run)
    pushSummary(run.artifactId, run, actor)
    core.scroll.append({
      type: 'circuit.stopped',
      actor,
      project: run.project,
      summary: `Stopped Dynamo circuit run "${run.slug}" (${run.id}).`,
      data: { run: run.id, slug: run.slug, talentSession: run.talentSession },
    })
    return run
  }

  async function waitForRun(runId: string): Promise<void> {
    const w = activeWatchers.get(runId)
    if (w) await w.done
  }

  // ── HTTP Routes ─────────────────────────────────────────────────────────────
  core.app.get('/api/projects/:id/circuits', (c) => {
    return c.json(list(c.req.param('id'), c.get('actor')))
  })

  core.app.put('/api/projects/:id/circuits/:slug', async (c) => {
    const rawBody = await c.req.text()
    const ct = c.req.header('content-type') ?? ''
    let payload: unknown = rawBody
    if (ct.includes('application/json') && rawBody.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(rawBody)
        payload = typeof parsed?.yaml === 'string' ? parsed.yaml : parsed
      } catch {
        throw new ToolError('Invalid JSON body.', 400)
      }
    }
    return c.json(saveCircuitToDisk(c.req.param('id'), c.req.param('slug'), payload, c.get('actor')))
  })

  core.app.post('/api/projects/:id/circuits/:slug/run', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const run = await runCircuit(c.req.param('id'), c.req.param('slug'), body ?? {}, c.get('actor'))
    return c.json(run, 202)
  })

  core.app.post('/api/talent/circuits/runs/:runId/stop', async (c) => {
    return c.json(await stopRun(c.req.param('runId'), c.get('actor')))
  })

  // ── Tools ───────────────────────────────────────────────────────────────────
  core.tools.register({
    name: 'circuit.list',
    plugin: 'talent',
    description: 'List versioned Dynamo circuits (.project/circuits/*.yaml) and recent runs for a project.',
    inputSchema: {
      type: 'object',
      required: ['project'],
      properties: { project: { type: 'string' } },
    },
    handler: (input, ctx) => list(String(input?.project ?? ctx.project ?? ''), ctx.actor),
  })

  core.tools.register({
    name: 'circuit.run',
    plugin: 'talent',
    gated: true,
    description: 'Run a project\'s versioned Dynamo circuit on Talent (owner-only, unsandboxed execution).',
    inputSchema: {
      type: 'object',
      required: ['project', 'slug'],
      properties: {
        project: { type: 'string' },
        slug: { type: 'string' },
        vars: { type: 'object', additionalProperties: { type: 'string' } },
        maxRounds: { type: 'number' },
        capUsd: { type: 'number' },
        timeLimitMin: { type: 'number' },
      },
    },
    handler: (input, ctx) =>
      runCircuit(
        String(input?.project ?? ctx.project ?? ''),
        String(input?.slug ?? ''),
        {
          vars: input?.vars as Record<string, string> | undefined,
          maxRounds: typeof input?.maxRounds === 'number' ? input.maxRounds : undefined,
          capUsd: typeof input?.capUsd === 'number' ? input.capUsd : undefined,
          timeLimitMin: typeof input?.timeLimitMin === 'number' ? input.timeLimitMin : undefined,
        },
        ctx.actor,
      ),
  })

  const service: TalentCircuitsService = { list, save: saveCircuitToDisk, run: runCircuit, stop: stopRun, waitForRun }
  return service
}
