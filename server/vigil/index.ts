// The Vigil: a keeper for the hours when nobody is using the machine. It watches for quiet (no person, a free
// GPU, an empty queue), then keeps its offices one at a time: small bounded duties that tidy, check, write up and
// advise. An office never does what cannot be undone and never spends cloud quota; what it finds, it leaves as a
// finding for a person, and it puts the work down the moment someone needs the machine.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Actor, OfficeInfo, VigilFinding, VigilRun, VigilStatus, VigilView } from '../../shared/types.ts'
import type { CompleteOpts, CompleteResult, Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { markOwnCall, quiet } from './idle.ts'
import { builtinOffices } from './offices.ts'

export const VIGIL: Actor = { kind: 'system', id: 'vigil', name: 'The Vigil' }

/** Thrown inside an office when the machine is wanted again; the run is recorded as yielded and retried later. */
export class Yield extends Error { constructor(public why: string) { super(why) } }

export interface FindingDraft {
  path: string
  oldText: string
  newText: string
  section?: string
}
export type VigilFindingWithDraft = VigilFinding & { draft?: FindingDraft }

export function resolveProjectDraftPath(projectRoot: string, draftPath: string): string {
  if (typeof draftPath !== 'string' || !draftPath.trim() || draftPath.includes('\0')) {
    throw new ToolError('Draft path is invalid.', 400)
  }
  if (isAbsolute(draftPath)) {
    throw new ToolError('Draft path must be relative to the project root.', 400)
  }
  const normalizedSegs = draftPath.replace(/\\/g, '/').split('/')
  if (normalizedSegs.some((seg) => seg === '.git' || seg === '..')) {
    throw new ToolError('Draft path escapes the project root or targets .git.', 400)
  }
  let rootReal: string
  try {
    rootReal = realpathSync(resolve(projectRoot))
  } catch {
    throw new ToolError('Project root does not exist.', 404)
  }
  const candidate = resolve(rootReal, draftPath)
  const rel = relative(rootReal, candidate)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ToolError('Draft path escapes the project root.', 400)
  }
  if (!existsSync(candidate)) {
    throw new ToolError(`Draft target file does not exist: ${draftPath}`, 404)
  }
  let realTarget: string
  try {
    realTarget = realpathSync(candidate)
  } catch {
    throw new ToolError(`Draft target file could not be resolved: ${draftPath}`, 400)
  }
  const realRel = relative(rootReal, realTarget)
  if (!realRel || realRel.startsWith('..') || isAbsolute(realRel) || realRel.split(sep).includes('.git')) {
    throw new ToolError('Draft path escapes the project root.', 400)
  }
  if (!statSync(realTarget).isFile()) {
    throw new ToolError(`Draft target is not a file: ${draftPath}`, 400)
  }
  return realTarget
}

export interface OfficeCtx {
  core: Core
  /** the start of the stretch this run should look at: the last finished run, or a day ago */
  since: string
  /** a person asked for this run, so it does not wait for quiet */
  forced: boolean
  /** the local model on the lowest lane; throws Yield when the machine stops being quiet */
  complete(opts: Omit<CompleteOpts, 'lane' | 'label'> & { label?: string }): Promise<CompleteResult>
  /** throws Yield when the machine is wanted; call between steps of a long office */
  breathe(): Promise<void>
  /** leave something for a person. `key` makes it idempotent: the same key replaces the open finding. */
  find(f: Omit<VigilFinding, 'id' | 'office' | 'createdAt' | 'card'> & { key: string; card?: FindingCard; draft?: FindingDraft }): void
  /** the thing a finding described is no longer true: close it quietly. It may be raised again later. */
  resolve(key: string): void
}
/** A finding that is really a choice is put to the person as a Petition: options, one recommended, each with what it does. */
export interface FindingCard { question: string; recommended: number; options: { label: string; consequence?: string; /** 'rung' | 'dismiss' | 'note:thought' | 'note:note' | 'note:gather' | 'note:rung' | 'note:errand' */ act: string }[] }
export interface OfficeDef {
  id: string
  label: string
  /** one or two plain sentences: what it does and what it never does */
  description: string
  everyHours: number
  needsModel: boolean
  defaultEnabled?: boolean
  /** lower runs first when several are due */
  order?: number
  plugin?: string
  run(ctx: OfficeCtx): Promise<{ summary: string; did: boolean }>
}

export interface VigilService {
  office(def: OfficeDef): void
  status(): Promise<VigilStatus>
  view(): Promise<VigilView>
  /** one pass of the scheduler; returns the office it ran, if any */
  tick(): Promise<string | undefined>
  run(id: string, forced?: boolean): Promise<VigilRun>
  findings(filter?: { project?: string }): VigilFindingWithDraft[]
}

export function register(core: Core, opts: { timer?: boolean } = {}): VigilService {
  core.migrate('vigil.001', `
    CREATE TABLE vigil_runs (id TEXT PRIMARY KEY, office TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, outcome TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', tokens INTEGER NOT NULL DEFAULT 0, forced INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX vigil_runs_office ON vigil_runs (office, started_at);
    CREATE TABLE vigil_findings (id TEXT PRIMARY KEY, key TEXT NOT NULL, office TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, project TEXT, errand TEXT, note TEXT, rung TEXT, created_at TEXT NOT NULL, closed_at TEXT, closed_how TEXT);
    CREATE INDEX vigil_findings_open ON vigil_findings (closed_at, created_at);
    CREATE TABLE vigil_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  core.migrate('vigil.002', `ALTER TABLE vigil_findings ADD COLUMN draft TEXT;`)

  const s = core.settings
  s.define({ key: 'vigil.enabled', group: 'vigil', label: 'Keep the Vigil', description: 'When the machine has been quiet for a while, the hub does housekeeping, watches your projects and writes things up. Off means nothing runs unless you press it.', type: 'boolean', default: true })
  s.define({ key: 'vigil.quietMinutes', group: 'vigil', label: 'Quiet before it starts', description: 'How long nobody must have touched the hub before the Vigil begins. Shorter gets more done; longer keeps it further from your working hours.', type: 'number', default: 15, min: 1, max: 600, unit: 'minutes' })
  s.define({ key: 'vigil.fromHour', group: 'vigil', label: 'Works from', description: 'The hour it may start, on a 24 hour clock. Set both hours the same to let it work at any hour the machine is quiet.', type: 'number', default: 0, min: 0, max: 23, unit: "o'clock" })
  s.define({ key: 'vigil.toHour', group: 'vigil', label: 'Works until', description: 'The hour it stops starting new work. An office already under way finishes its current step.', type: 'number', default: 0, min: 0, max: 23, unit: "o'clock" })
  s.define({ key: 'vigil.onlyWhenLocal', group: 'vigil', label: 'Only on this machine', description: 'On: the Vigil works only while its model is served on this machine or network. If its model is on a cloud source, or a Seraph circuit that has fallen to the cloud, it waits. Off: it carries on with a cloud model too, which may cost money and counts against the daily cloud limit. The model is chosen under Settings, Models.', type: 'boolean', default: true })
  s.define({ key: 'vigil.gpuBusyPercent', group: 'vigil', label: 'GPU counts as free below', description: 'If something else (Talent, ComfyUI, a game) is using the GPU more than this, offices that need the model wait.', type: 'number', default: 25, min: 1, max: 100, unit: '%' })
  s.define({ key: 'vigil.gpuMaxTemp', group: 'vigil', label: 'GPU too hot above', description: 'Offices that use the model stop while the GPU is at or above this temperature, and pick up again once it has cooled.', type: 'number', default: 85, min: 50, max: 110, unit: '°C' })
  s.define({ key: 'vigil.maxMinutes', group: 'vigil', label: 'Model time per day', description: 'The most minutes of local model time the Vigil may use in any 24 hours. It costs electricity and heat, never money.', type: 'number', default: 120, min: 0, max: 1440, unit: 'minutes' })
  s.define({ key: 'vigil.maxTokens', group: 'vigil', label: 'Model tokens per day', description: 'A second cap beside the minutes: the most tokens the Vigil may put through the local model in any 24 hours. 0 means no cap.', type: 'number', default: 600000, min: 0, max: 50000000, unit: 'tokens' })
  s.define({ key: 'vigil.cards', group: 'vigil', label: 'Ask with cards', description: 'When something the Vigil noticed is really a choice, it is put on the Altar as a card with options and a recommendation, instead of waiting on the Vigil page.', type: 'boolean', default: true })
  s.define({ key: 'vigil.maxCards', group: 'vigil', label: 'Cards at once', description: 'The most cards from the Vigil that may wait on the Altar together. Past that, what it notices waits on the Vigil page.', type: 'number', default: 6, min: 0, max: 30 })
  s.define({ key: 'vigil.startsPerNight', group: 'vigil', label: 'Errands it may start per day', description: 'On projects whose Dispensation is set to Vigil, how many ready rungs it may send to the local worker in 24 hours. 0 means it only watches and advises.', type: 'number', default: 2, min: 0, max: 20, unit: 'errands' })
  s.define({ key: 'vigil.keepBackups', group: 'vigil', label: 'Database backups kept', description: 'Housekeeping writes one snapshot of the database per day into the data folder and keeps this many.', type: 'number', default: 7, min: 1, max: 90, unit: 'days' })

  const offices = new Map<string, OfficeDef>()
  let running: { office: OfficeDef; since: string } | undefined

  const state = {
    get: (k: string): string | undefined => (core.db.prepare('SELECT value FROM vigil_state WHERE key = ?').get(k) as any)?.value,
    set: (k: string, v: string) => { core.db.prepare('INSERT INTO vigil_state (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v) },
    del: (k: string) => { core.db.prepare('DELETE FROM vigil_state WHERE key = ?').run(k) },
  }
  const enabledKey = (id: string) => `vigil.office.${id}.enabled`
  const runRow = (r: any): VigilRun => ({ id: r.id, office: r.office, startedAt: r.started_at, endedAt: r.ended_at ?? undefined, outcome: r.outcome, summary: r.summary, tokens: r.tokens })
  const findingRow = (r: any): VigilFindingWithDraft => ({
    id: r.id,
    office: r.office,
    kind: r.kind,
    title: r.title,
    body: r.body,
    project: r.project ?? undefined,
    errand: r.errand ?? undefined,
    note: r.note ?? undefined,
    rung: r.rung ? JSON.parse(r.rung) : undefined,
    ...(r.draft ? { draft: JSON.parse(r.draft) } : {}),
    card: state.get(`cardof:${r.id}`),
    createdAt: r.created_at,
  })
  const lastRun = (office: string, finishedOnly = false): VigilRun | undefined => {
    const r = core.db.prepare(`SELECT * FROM vigil_runs WHERE office = ? ${finishedOnly ? "AND outcome IN ('done','nothing')" : ''} ORDER BY started_at DESC LIMIT 1`).get(office)
    return r ? runRow(r) : undefined
  }
  /** Minutes of model time the Vigil used on its own in the last 24 hours. Runs a person pressed do not count. */
  const spentMinutes = (): number => {
    const day = new Date(Date.now() - 864e5).toISOString()
    const ids = [...offices.values()].filter((o) => o.needsModel).map((o) => o.id)
    if (!ids.length) return 0
    const rows = core.db.prepare(`SELECT started_at, ended_at FROM vigil_runs WHERE forced = 0 AND started_at > ? AND office IN (${ids.map(() => '?').join(',')})`).all(day, ...ids) as any[]
    return Math.round(rows.reduce((n, r) => n + (Date.parse(r.ended_at ?? core.now()) - Date.parse(r.started_at)) / 60_000, 0))
  }
  const spentTokens = (): number => Number((core.db.prepare('SELECT COALESCE(SUM(tokens), 0) AS n FROM vigil_runs WHERE forced = 0 AND started_at > ?').get(new Date(Date.now() - 864e5).toISOString()) as any).n)
  const overBudget = (): boolean => { const cap = s.get<number>('vigil.maxTokens'); return spentMinutes() >= s.get<number>('vigil.maxMinutes') || (cap > 0 && spentTokens() >= cap) }
  const pausedUntil = (): string | undefined => { const p = state.get('pausedUntil'); return p && Date.parse(p) > Date.now() ? p : undefined }
  const nextDue = (o: OfficeDef): number => { const l = lastRun(o.id, true); return l ? Date.parse(l.startedAt) + o.everyHours * 3600_000 : 0 }

  function office(def: OfficeDef): void {
    offices.set(def.id, def)
    s.define({ key: enabledKey(def.id), group: 'vigil', label: `Office: ${def.label}`, description: def.description, type: 'boolean', default: def.defaultEnabled !== false })
  }

  // ── findings that are choices become cards on the Altar ─────────────────────
  function reapStaleCards(): void {
    const rows = core.db.prepare("SELECT key, value FROM vigil_state WHERE key LIKE 'card:%'").all() as { key: string; value: string }[]
    for (const r of rows) {
      const pid = r.key.slice('card:'.length)
      let findingId = ''
      try { findingId = String(JSON.parse(r.value)?.finding ?? '') } catch { findingId = '' }
      const openFinding = findingId
        ? core.db.prepare('SELECT 1 FROM vigil_findings WHERE id = ? AND closed_at IS NULL').get(findingId)
        : null
      const petState = core.services.altar?.get?.(pid)?.state
      if (!openFinding || (petState && petState !== 'open')) {
        state.del(r.key)
        if (findingId) state.del(`cardof:${findingId}`)
        if (!openFinding && petState === 'open') {
          try { core.services.altar?.withdraw(pid, VIGIL) } catch { /* ignore */ }
        }
      }
    }
  }

  function openCard(id: string, f: Omit<VigilFinding, 'id' | 'office' | 'createdAt' | 'card'> & { card?: FindingCard }): void {
    const altar = core.services.altar
    if (!altar || !s.get<boolean>('vigil.cards')) return
    const card: FindingCard | undefined = f.card ?? (f.rung && f.project ? {
      question: `Add a rung to ${f.project}: “${f.rung.title}”?`, recommended: 0,
      options: [{ label: 'Add the rung', consequence: 'It joins the plan, ready to be sent. Nothing starts by itself.', act: 'rung' }, { label: 'Set it aside', consequence: 'The Vigil will not raise this again.', act: 'dismiss' }],
    } : undefined)
    if (!card || card.options.length < 2) return
    reapStaleCards()
    // A handful at a time: past that, findings wait on the Vigil page instead of crowding the Altar.
    if (Number((core.db.prepare("SELECT COUNT(*) AS n FROM vigil_state WHERE key LIKE 'card:%'").get() as any).n) >= s.get<number>('vigil.maxCards')) return
    try {
      const pet = altar.open({ from: VIGIL, project: f.project, errand: f.errand, question: card.question.slice(0, 220), context: f.body, options: card.options.slice(0, 4).map(({ label, consequence }) => ({ label, consequence })), recommended: Math.min(card.recommended, card.options.length - 1), undoable: true })
      state.set(`card:${pet.id}`, JSON.stringify({ finding: id, acts: card.options.map((o) => o.act) }))
      state.set(`cardof:${id}`, pet.id)
    } catch (err) { console.error('[vigil] could not open a card', err) }
  }
  function dropCard(findingId: string, actor: Actor): void {
    const pid = state.get(`cardof:${findingId}`)
    if (!pid) return
    state.del(`cardof:${findingId}`); state.del(`card:${pid}`)
    try { if (core.services.altar?.get(pid)?.state === 'open') core.services.altar.withdraw(pid, actor) } catch { /* already answered */ }
  }
  async function applyCard(findingId: string, act: string, actor: Actor): Promise<void> {
    const r: any = core.db.prepare('SELECT * FROM vigil_findings WHERE id = ? AND closed_at IS NULL').get(findingId)
    if (!r) return
    const f = findingRow(r)
    const orison = core.services.orison
    if (act === 'rung' && f.rung && f.project) core.services.ladder?.createNode(f.project, { title: f.rung.title, outcome: f.rung.outcome, done_when: f.rung.done_when, lane: 'agent', body: `Proposed by the Vigil.\n\n${f.body}` }, actor)
    else if (act.startsWith('shelf:fetch:') && isOwner(actor)) {
      const shelfId = act.slice('shelf:fetch:'.length)
      if (shelfId) await core.services.scriptorium?.shelves?.fetch?.(shelfId, actor)
    }
    else if (act.startsWith('note:') && f.note && orison) {
      const what = act.slice(5)
      if (what === 'thought' || what === 'note') orison.update(f.note, { kind: what }, actor)
      else if (what === 'gather') core.services.gather?.ask({ note: f.note, when: 'quiet' }, actor)
      else if ((what === 'rung' || what === 'errand') && f.project) await orison.act(f.note, { action: what, project: f.project }, actor)
    }
    close(findingId, act === 'dismiss' ? 'dismissed' : 'accepted', actor)
  }
  core.scroll.on('petition.answered', (ev) => {
    const pid = String(ev.data?.id ?? '')
    const raw = pid && state.get(`card:${pid}`)
    if (!raw) return
    const { finding, acts } = JSON.parse(raw) as { finding: string; acts: string[] }
    state.del(`card:${pid}`); state.del(`cardof:${finding}`)
    void applyCard(finding, acts[Number(ev.data?.chosen)] ?? 'dismiss', ev.actor).catch((err) => console.error('[vigil] a card could not be carried out', err))
  })
  // You decided on the note itself: what the Vigil wanted to ask about it is settled.
  core.scroll.on('note.acted', (ev) => {
    if (ev.actor.kind !== 'you' || typeof ev.data?.note !== 'string' || ev.data.action === 'card') return
    for (const r of core.db.prepare('SELECT id FROM vigil_findings WHERE note = ? AND closed_at IS NULL').all(ev.data.note) as { id: string }[]) {
      if (state.get(`cardof:${r.id}`)) close(r.id, 'accepted', ev.actor)
    }
  })
  // Put down without choosing: the finding is set aside too, or the next round would raise the same card again.
  core.scroll.on('petition.dismissed', (ev) => {
    const pid = String(ev.data?.id ?? '')
    const raw = pid && state.get(`card:${pid}`)
    if (!raw) return
    const { finding } = JSON.parse(raw) as { finding: string }
    state.del(`card:${pid}`); state.del(`cardof:${finding}`)
    close(finding, 'dismissed', ev.actor)
  })
  core.scroll.on('petition.withdrawn', (ev) => {
    const pid = String(ev.data?.id ?? '')
    const raw = pid && state.get(`card:${pid}`)
    if (!raw) return
    try {
      const { finding } = JSON.parse(raw) as { finding?: string }
      if (finding) state.del(`cardof:${finding}`)
    } catch { /* ignore */ }
    state.del(`card:${pid}`)
  })

  function find(officeId: string, f: Omit<VigilFinding, 'id' | 'office' | 'createdAt' | 'card'> & { key: string; card?: FindingCard; draft?: FindingDraft }): void {
    const open: any = core.db.prepare('SELECT id FROM vigil_findings WHERE key = ? AND closed_at IS NULL').get(f.key)
    // A finding someone dismissed stays dismissed: the same thing is not raised twice.
    if (!open && core.db.prepare("SELECT 1 FROM vigil_findings WHERE key = ? AND closed_how = 'dismissed'").get(f.key)) return
    const draftJson = f.draft ? JSON.stringify(f.draft) : null
    if (open) { core.db.prepare('UPDATE vigil_findings SET title = ?, body = ?, rung = ?, draft = ? WHERE id = ?').run(f.title, f.body, f.rung ? JSON.stringify(f.rung) : null, draftJson, open.id); return }
    const id = core.uid('fnd')
    core.db.prepare('INSERT INTO vigil_findings (id,key,office,kind,title,body,project,errand,note,rung,draft,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, f.key, officeId, f.kind, f.title, f.body, f.project ?? null, f.errand ?? null, f.note ?? null, f.rung ? JSON.stringify(f.rung) : null, draftJson, core.now())
    core.scroll.append({ type: 'vigil.found', actor: VIGIL, project: f.project, errand: f.errand, summary: `The Vigil noticed: ${f.title}`, data: { finding: id, office: officeId, kind: f.kind } })
    openCard(id, f)
  }
  const findings = (filter: { project?: string } = {}): VigilFindingWithDraft[] =>
    (core.db.prepare('SELECT * FROM vigil_findings WHERE closed_at IS NULL ORDER BY created_at DESC LIMIT 200').all() as any[]).map(findingRow).filter((f) => !filter.project || f.project === filter.project)

  async function run(id: string, forced = false): Promise<VigilRun> {
    const def = offices.get(id)
    if (!def) throw new ToolError(`The Vigil keeps no office called ${id}.`, 404)
    if (running) throw new ToolError(`The Vigil is in the middle of ${running.office.label}. Try again when it is done.`, 409)
    const runId = core.uid('vig')
    const startedAt = core.now()
    running = { office: def, since: startedAt }
    core.db.prepare('INSERT INTO vigil_runs (id,office,started_at,outcome,forced) VALUES (?,?,?,?,?)').run(runId, id, startedAt, 'running', forced ? 1 : 0)
    core.scroll.append({ type: 'vigil.office.began', actor: VIGIL, summary: `The Vigil began ${def.label}.`, data: { office: id, run: runId } })
    let tokens = 0
    const breathe = async () => { if (forced) return; const q = await quiet(core, def.needsModel); if (!q.ok) throw new Yield(q.waitingOn[0]) }
    const ctx: OfficeCtx = {
      core, forced, breathe,
      since: lastRun(id, true)?.startedAt ?? new Date(Date.now() - 864e5).toISOString(),
      async complete(o) {
        await breathe()
        const r = await core.choir.complete({ maxTokens: 900, temperature: 0.2, think: false, ...o, lane: 'vigil', label: o.label ?? `vigil:${id}` })
        tokens += r.usage.in + r.usage.out
        markOwnCall()
        return r
      },
      find: (f) => find(id, f),
      resolve: (key) => {
        for (const row of core.db.prepare('SELECT id FROM vigil_findings WHERE key = ? AND closed_at IS NULL').all(key) as { id: string }[]) dropCard(row.id, VIGIL)
        core.db.prepare("UPDATE vigil_findings SET closed_at = ?, closed_how = 'resolved' WHERE key = ? AND closed_at IS NULL").run(core.now(), key)
      },
    }
    let outcome: VigilRun['outcome'] = 'done', summary = ''
    try {
      const r = await def.run(ctx)
      summary = r.summary; outcome = r.did ? 'done' : 'nothing'
    } catch (e) {
      if (e instanceof Yield) { outcome = 'yielded'; summary = `Put down: ${e.why}` } else { outcome = 'failed'; summary = e instanceof Error ? e.message : String(e); console.error(`[vigil] ${id} failed`, e) }
    } finally { running = undefined }
    core.db.prepare('UPDATE vigil_runs SET ended_at = ?, outcome = ?, summary = ?, tokens = ? WHERE id = ?').run(core.now(), outcome, summary.slice(0, 2000), tokens, runId)
    // A run that found nothing to do stays off the feed: the Scroll is for things a person would want to read.
    if (outcome !== 'nothing') core.scroll.append({ type: `vigil.office.${outcome}`, actor: VIGIL, summary: `${def.label}: ${summary.split('\n')[0].slice(0, 240)}`, data: { office: id, run: runId, tokens } })
    return runRow(core.db.prepare('SELECT * FROM vigil_runs WHERE id = ?').get(runId))
  }

  async function status(): Promise<VigilStatus> {
    const q = await quiet(core, true)
    const enabled = s.get<boolean>('vigil.enabled')
    const paused = pausedUntil()
    const waitingOn = [...(enabled ? [] : ['The Vigil is turned off in Settings.']), ...(paused ? [`Paused until ${new Date(paused).toLocaleString()}.`] : []), ...q.waitingOn]
    return { enabled, idle: enabled && !paused && q.ok, waitingOn, running: running ? { office: running.office.id, label: running.office.label, since: running.since } : undefined, pausedUntil: paused, gpu: q.gpu, gpuTemp: q.tempC, quietMinutes: q.quietMinutes, spentMinutes: spentMinutes(), maxMinutes: s.get<number>('vigil.maxMinutes'), model: q.model, place: q.place, onlyWhenLocal: s.get<boolean>('vigil.onlyWhenLocal') }
  }

  async function tick(): Promise<string | undefined> {
    if (running || !s.get<boolean>('vigil.enabled') || pausedUntil()) return
    const due = [...offices.values()].filter((o) => s.get<boolean>(enabledKey(o.id)) && nextDue(o) <= Date.now()).sort((a, b) => (a.order ?? 50) - (b.order ?? 50))
    if (!due.length) return
    const light = await quiet(core, false)
    if (!light.ok) return
    const spent = overBudget()
    let heavy: boolean | undefined
    for (const o of due) {
      if (o.needsModel) {
        if (spent) continue
        heavy ??= (await quiet(core, true)).ok
        if (!heavy) continue
        // After yielding, wait a little before picking the same office up again, so it does not flap.
        const l = lastRun(o.id)
        if (l?.outcome === 'yielded' && Date.now() - Date.parse(l.startedAt) < 10 * 60_000) continue
      }
      await run(o.id)
      return o.id
    }
  }

  const info = (o: OfficeDef): OfficeInfo => {
    const due = nextDue(o)
    return { id: o.id, label: o.label, description: o.description, everyHours: o.everyHours, needsModel: o.needsModel, enabled: s.get<boolean>(enabledKey(o.id)), plugin: o.plugin, lastRun: lastRun(o.id), nextDue: due ? new Date(due).toISOString() : undefined }
  }
  const view = async (): Promise<VigilView> => ({
    status: await status(),
    offices: [...offices.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50)).map(info),
    runs: (core.db.prepare("SELECT * FROM vigil_runs WHERE outcome != 'nothing' ORDER BY started_at DESC LIMIT 40").all() as any[]).map(runRow),
    findings: findings(),
  })

  for (const o of builtinOffices(core, { state })) office(o)
  // Modules that registered before the Vigil leave their offices here (the library's keeper does).
  for (const o of (core.services.vigilOffices ?? []) as OfficeDef[]) office(o)

  core.app.get('/api/vigil', requireYou, async (c) => c.json(await view()))
  // The web app calls this when someone moves or types, at most once a minute. It is how the Vigil knows a
  // person is here; requests a forgotten tab makes on its own do not reach it.
  core.app.post('/api/vigil/here', (c) => { if (c.get('actor')?.kind === 'you') state.set('lastPerson', core.now()); return c.json({ ok: true }) })
  core.app.post('/api/vigil/offices/:id/run', requireYou, async (c) => {
    const id = c.req.param('id')
    if (!offices.has(id)) throw new ToolError(`The Vigil keeps no office called ${id}.`, 404)
    if (running) throw new ToolError(`The Vigil is in the middle of ${running.office.label}.`, 409)
    // Answer at once; the page follows the run on the Scroll.
    void run(id, true).catch((e) => console.error('[vigil] forced run failed', e))
    return c.json(await view())
  })
  core.app.post('/api/vigil/pause', requireYou, async (c) => {
    const { hours } = await c.req.json().catch(() => ({})) as { hours?: number }
    const h = Math.max(0, Math.min(168, Number(hours) || 0))
    state.set('pausedUntil', h ? new Date(Date.now() + h * 3600_000).toISOString() : '')
    core.scroll.append({ type: 'vigil.paused', actor: c.get('actor'), summary: h ? `The Vigil was told to rest for ${h} hours.` : 'The Vigil was told to carry on.' })
    return c.json(await view())
  })
  const close = (id: string, how: string, actor: Actor): VigilFinding => {
    const r: any = core.db.prepare('SELECT * FROM vigil_findings WHERE id = ? AND closed_at IS NULL').get(id)
    if (!r) throw new ToolError('That finding is already closed.', 404)
    core.db.prepare('UPDATE vigil_findings SET closed_at = ?, closed_how = ? WHERE id = ?').run(core.now(), how, id)
    dropCard(id, actor)
    core.scroll.append({ type: `vigil.finding.${how}`, actor, project: r.project ?? undefined, summary: how === 'dismissed' ? `Set aside: ${r.title}` : `Acted on: ${r.title}`, data: { finding: id } })
    return findingRow(r)
  }
  core.app.post('/api/vigil/findings/:id/dismiss', requireYou, async (c) => { close(c.req.param('id'), 'dismissed', c.get('actor')); return c.json(await view()) })
  core.app.post('/api/vigil/findings/:id/rung', requireYou, async (c) => {
    const r: any = core.db.prepare('SELECT * FROM vigil_findings WHERE id = ? AND closed_at IS NULL').get(c.req.param('id'))
    if (!r) throw new ToolError('That finding is already closed.', 404)
    const f = findingRow(r)
    if (!f.rung || !f.project) throw new ToolError('This finding does not propose a rung.', 400)
    if (!core.services.ladder?.createNode) throw new ToolError('The Ladder is not available.', 503)
    const node = core.services.ladder.createNode(f.project, { title: f.rung.title, outcome: f.rung.outcome, done_when: f.rung.done_when, lane: 'agent', body: `Proposed by the Vigil.\n\n${f.body}` }, c.get('actor'))
    close(f.id, 'accepted', c.get('actor'))
    return c.json({ node, view: await view() })
  })
  core.app.post('/api/vigil/findings/:id/apply-draft', requireYou, async (c) => {
    const r: any = core.db.prepare('SELECT * FROM vigil_findings WHERE id = ? AND closed_at IS NULL').get(c.req.param('id'))
    if (!r) throw new ToolError('That finding is already closed.', 404)
    const f = findingRow(r)
    if (!f.draft || !f.project) throw new ToolError('This finding has no draft to apply.', 400)
    const proj = core.services.ladder?.get?.(f.project)
    if (!proj?.path) throw new ToolError(`Project not found: ${f.project}`, 404)
    if (typeof f.draft.oldText !== 'string' || !f.draft.oldText.length || typeof f.draft.newText !== 'string') {
      throw new ToolError('Draft is missing replacement text.', 400)
    }
    const targetFile = resolveProjectDraftPath(proj.path, f.draft.path)
    const current = readFileSync(targetFile, 'utf8')
    const idx = current.indexOf(f.draft.oldText)
    if (idx === -1) {
      throw new ToolError('The document has changed and no longer contains the text this draft replaces.', 409)
    }
    const updated = current.slice(0, idx) + f.draft.newText + current.slice(idx + f.draft.oldText.length)
    const write = () => writeFileSync(targetFile, updated, 'utf8')
    const saved = core.services.gitcare ? await core.services.gitcare.change(f.project, f.draft.path, `Brought ${f.draft.path} up to date`, write, c.get('actor')) : (write(), false)
    core.db.prepare("UPDATE vigil_findings SET closed_at = ?, closed_how = 'applied' WHERE id = ?").run(core.now(), f.id)
    dropCard(f.id, c.get('actor'))
    core.scroll.append({
      type: 'vigil.draft.applied',
      actor: c.get('actor'),
      project: f.project,
      summary: `Applied doc draft to ${f.draft.path} in ${f.project}${saved ? '' : ' (not in its history yet)'}.`,
      data: { finding: f.id, path: f.draft.path },
    })
    return c.json({ ok: true, path: f.draft.path, project: f.project, view: await view() })
  })

  core.tools.register({
    name: 'vigil.findings', plugin: 'vigil', description: 'What the Vigil noticed while the machine was quiet and left for a person: risks in work awaiting review, stalled rungs, advice, documentation that has fallen behind.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
    handler: (input, ctx) => {
      if (ctx.actor.kind === 'you' && !isOwner(ctx.actor)) throw new ToolError('Only an owner may read Vigil findings.', 403)
      return findings({ project: input?.project })
    },
  })
  core.tools.register({
    name: 'vigil.pulse', plugin: 'vigil', description: 'How each project is doing as the Vigil last saw it: on track, drifting or stalled, with the facts behind the word. A Senior should read this before advising.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
    handler: (input, ctx) => {
      if (ctx.actor.kind === 'you' && !isOwner(ctx.actor)) throw new ToolError('Only an owner may read Vigil diagnostics.', 403)
      return (core.db.prepare("SELECT key, value FROM vigil_state WHERE key LIKE 'pulse:%'").all() as { key: string; value: string }[])
        .map((r) => ({ project: r.key.slice(6), verdict: r.value.split('|')[0], facts: r.value.split('|')[1] ?? '' })).filter((r) => !input?.project || r.project === input.project)
    },
  })
  core.tools.register({
    name: 'vigil.keep', plugin: 'vigil', description: 'Keep one office of the Vigil now, without waiting for the machine to be quiet.', gated: false,
    inputSchema: { type: 'object', properties: { office: { type: 'string' } }, required: ['office'] },
    handler: async (input, ctx) => { if (!isOwner(ctx.actor)) throw new ToolError('Only an owner may wake the Vigil.', 403); return run(String(input.office), true) },
  })

  core.watch.add(async () => {
    const st = await status()
    return [{ id: 'vigil', label: 'Vigil', group: 'host', status: st.enabled ? 'ok' : 'unknown', value: st.running ? 'at work' : !st.enabled ? 'off' : st.idle ? 'ready' : 'waiting', detail: st.running ? st.running.label : st.waitingOn[0] ?? 'The machine is quiet.' }]
  })

  // A run left "running" by a restart never finished: say so, so it is due again.
  core.db.prepare("UPDATE vigil_runs SET outcome = 'yielded', ended_at = ?, summary = 'Put down: the hub restarted.' WHERE outcome = 'running'").run(core.now())

  // node:test sets NODE_TEST_CONTEXT in test processes; there the tests call tick() themselves.
  if (opts.timer ?? !process.env.NODE_TEST_CONTEXT) setInterval(() => { void tick().catch((e) => console.error('[vigil] tick failed', e)) }, 30_000).unref()

  const service: VigilService = { office, status, view, tick, run, findings }
  core.services.vigil = service
  return service
}
