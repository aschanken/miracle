// The reading: the local model looks at one part of the codebase at a time and says what it is, what it does and how
// far along each thing is. It is shown outlines and the most telling code, never the whole; what it says is kept to
// four states, because reading code can only show that a thing is there, and what the repository itself says is
// missing (evidence.ts) overrules it. Everything is saved after every call, so the page fills in while it reads, and a
// reading that was stopped or failed goes on from where it was. One reading at a time on the hub.
import type { Actor, CodeCommit, CodeDoc, CodeFacts, MapArea, MapFeature, MapQuestion, PlanState, ReadingStatus } from '../../shared/types.ts'
import type { CompleteOpts, CompleteResult, Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { areaFiles, inArea, REST_ID, slugOf, uncovered } from './areas.ts'
import { refuse, sentence } from './clean.ts'
import { type Evidence, NOTHING } from './evidence.ts'
import type { Measured } from './facts.ts'
import { listTree, readBlob, readBlobs } from './git.ts'
import { belongsElsewhere, calledByFolder, covered, hasWitness, isHelper, joinPair, overrule, pairs, partName, plainly, type There, together, withoutTried, worthAsking } from './judge.ts'
import { alike, changeMap, hash8, loadMap, MapError, PLAN_STATES, readState, recut, sameFeature, type StoredMap, wordsOf } from './mapfile.ts'
import { areaMaterial, claimsFor, readTests } from './material.ts'
import { type Matter, openMatters } from './matters.ts'
import { condense, finished, namesInCode, reportsFor } from './plans.ts'
import { AREA_SCHEMA, areaPrompt, LIMIT, NAMES_SCHEMA, namesPrompt, PLAN_SCHEMA, plainReadme, planPrompt, SYSTEM, wholePrompt, wholeSchema } from './prompts.ts'
import { contrary, lessOf } from './words.ts'

export const ATLAS: Actor = { kind: 'system', id: 'atlas', name: 'Miracle' }
export type Ask = (o: Omit<CompleteOpts, 'lane' | 'label'> & { label?: string }) => Promise<CompleteResult>
export interface ReadWhat {
  /** area ids; absent means every one */
  areas?: string[]
  /** true for the newest plans, or the paths of the ones to read */
  plans?: boolean | string[]
}
export interface Place { root: string; name: string; head: string }
/** Raised when what a reading makes of the code changes: parts an older one described are read again by and by, and a reading that stopped is not gone on with. */
export const READING_VERSION = 3

// ── the questions asked with or without a model ──────────────────────────
export const MAX_OPEN = 6
export const FIRST_QUESTIONS: MapQuestion[] = [
  { id: 'next', ask: 'What do you want from this next?', why: 'Your answer becomes one of the project’s goals.' },
  { id: 'standing', ask: 'How would you put where it stands?', options: ['In daily use', 'Works, rough edges', 'Half built', 'Resting'] },
  { id: 'must-not-break', ask: 'What must not break?', why: 'Everyone who works on this project is told.' },
]
const FIRST = new Set(FIRST_QUESTIONS.map((q) => q.id))
export const openQuestions = (m: { questions: MapQuestion[] }) => m.questions.filter((q) => !q.answer && !q.skipped)
export function askFirst(map: StoredMap): void { for (const q of FIRST_QUESTIONS) if (!map.questions.some((x) => x.id === q.id)) map.questions.push({ ...q }) }
/** Put a question on the map when it is worth a person's time (`worthAsking`) and was not asked before. */
function addQuestion(map: StoredMap, raw: unknown, matters: Matter[]): void {
  if (openQuestions(map).length >= MAX_OPEN) return
  const q = worthAsking(raw, matters)
  if (!q) return
  const w = wordsOf(q.ask)
  if (map.questions.some((x) => x.ask === q.ask || alike(wordsOf(x.ask), w) >= 0.75)) return
  const about = map.areas.find((a) => inArea(a, q.file) || a.paths.includes(q.file))?.id
  map.questions.push({ id: `q-${hash8(q.ask)}`, ask: q.ask, why: q.why, options: q.options, ...(about ? { about } : {}) })
}

// ── one reading ──────────────────────────────────────────────────────────
interface Job { project: string; what: ReadWhat; actor: Actor; ask: Ask; status: ReadingStatus; stop: boolean; /** when the reading this one goes on from began */ resume?: string; /** when it was asked for */ asked: number; /** it waits for a model rather than fail without one */ patient: boolean; settled: Promise<void>; settle: () => void; error?: unknown; /** it had something to read and said so */ began?: boolean }
export interface ReaderDeps {
  place(project: string): Promise<Place>
  measured(root: string, head: string): Promise<Measured>
  readme(root: string, head: string): Promise<string>
  commits(root: string): Promise<CodeCommit[]>
  areaChars(): number
  /** the names of other projects and checkouts on this hub, whose work is not this one's */
  others?(project: string): string[]
  /** whether a model could answer now; absent, it always could */
  ready?(): boolean
  /** how long a reading waits for one */
  modelWaitMs?: number
}
export interface Reader {
  status(project: string): ReadingStatus
  busy(): string | undefined
  start(project: string, what: ReadWhat, actor: Actor, ask: Ask): ReadingStatus
  /** Resolves when it ended; an office's wish to put the work down (Yield) is thrown again. */
  finish(project: string, what: ReadWhat, actor: Actor, ask: Ask): Promise<ReadingStatus>
  stop(project: string): ReadingStatus
  /** the head each part was last read at, whoever wrote its words; '' when an older reader described it */
  readHeads(project: string): Map<string, string>
}
class GaveUp extends Error {}
const isYield = (e: unknown) => (e as any)?.constructor?.name === 'Yield'
const LOOKING = 'Looking at the files', NO_MODEL_YET = 'Waiting for a model to answer'
const reason = (e: unknown) => sentence(e instanceof Error ? e.message : String(e), 240) || 'The model gave no answer.'

export function createReader(core: Core, deps: ReaderDeps): Reader {
  core.migrate('atlas.reader.001', `
    CREATE TABLE atlas_readings (project TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE atlas_area_reads (project TEXT NOT NULL, area TEXT NOT NULL, head TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (project, area));`)
  core.migrate('atlas.reader.002', 'ALTER TABLE atlas_area_reads ADD COLUMN version INTEGER NOT NULL DEFAULT 1;')
  // A reading the last run of the hub did not finish.
  for (const r of core.db.prepare('SELECT project, status FROM atlas_readings').all() as { project: string; status: string }[]) {
    try { const s = JSON.parse(r.status) as Kept; if (s.state === 'reading') save(r.project, { ...s, v: s.v ?? 1, state: 'stopped', step: undefined, endedAt: core.now(), error: 'The hub restarted while it was reading. Read again to go on from here.' }) } catch { /* unreadable: overwritten by the next one */ }
  }
  const jobs = new Map<string, Job>()
  const queue: Job[] = []
  let current: Job | undefined
  /** Since when no model has answered, as far as a waiting reading saw. */
  let without: number | undefined
  let again: NodeJS.Timeout | undefined

  /** `from`: when the first of the readings this one goes on from began; `v`: which reader it was. */
  type Kept = ReadingStatus & { from?: string; v?: number }
  function save(project: string, s: Kept): void { core.db.prepare('INSERT INTO atlas_readings (project,status) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET status = excluded.status').run(project, JSON.stringify({ v: READING_VERSION, ...s })) }
  const last = (project: string): Kept => { const r = core.db.prepare('SELECT status FROM atlas_readings WHERE project = ?').get(project) as { status: string } | undefined; try { return r ? JSON.parse(r.status) : { state: 'idle', done: 0, total: 0 } } catch { return { state: 'idle', done: 0, total: 0 } } }
  const status = (project: string): ReadingStatus => { const j = jobs.get(project); const { from: _from, v: _v, ...s }: Kept = j ? j.status : last(project); for (const k of Object.keys(s) as (keyof ReadingStatus)[]) if (s[k] === undefined) delete s[k]; return s }
  const nameOf = (project: string): string => { try { return core.services.ladder?.get?.(project)?.name ?? project } catch { return project } }
  const readHeads = (project: string) => new Map((core.db.prepare('SELECT area, head, version FROM atlas_area_reads WHERE project = ?').all(project) as { area: string; head: string; version: number }[]).map((r) => [r.area, r.version === READING_VERSION ? r.head : '']))

  function add(project: string, what: ReadWhat, actor: Actor, ask: Ask, patient: boolean): Job {
    const running = jobs.get(project)
    if (running) return running
    const before = last(project)
    let settle = () => {}
    const settled = new Promise<void>((r) => { settle = r })
    const job: Job = { project, what, actor, ask, asked: Date.now(), patient, stop: false, ...(before.v === READING_VERSION && (before.state === 'stopped' || before.state === 'failed') && (before.from ?? before.startedAt) ? { resume: before.from ?? before.startedAt } : {}), settled, settle, status: { state: 'reading', step: current ? `Waiting for ${nameOf(current.project)}’s reading to finish` : LOOKING, done: 0, total: Math.max(1, what.areas?.length ?? 1) } }
    jobs.set(project, job)
    save(project, { ...job.status, ...(job.resume ? { from: job.resume } : {}) })
    queue.push(job)
    void pump()
    return job
  }
  /** Right after the hub started, or while a model loads, a reading that was asked for waits instead of being forgotten. */
  function holdOn(since: number): void {
    const long = deps.modelWaitMs ?? 10 * 60_000
    for (const q of queue.filter((x) => x.patient)) {
      if (Date.now() - Math.max(since, q.asked) < long) { q.status.step = NO_MODEL_YET; continue }
      queue.splice(queue.indexOf(q), 1)
      close(q, { state: 'failed', error: `No model answered within ${long < 60_000 ? 'a while' : `${Math.round(long / 60_000)} minutes`}, so nothing was read. Start the local model, or choose another under Settings, Models, then read again.` })
    }
    if (queue.some((q) => q.patient)) { again ??= setTimeout(() => { again = undefined; void pump() }, Math.min(2000, long / 4)); again.unref() }
  }
  async function pump(): Promise<void> {
    if (current) return
    const ready = !queue.some((q) => q.patient) || (deps.ready?.() ?? true)
    without = ready ? undefined : without ?? Date.now()
    if (without !== undefined) holdOn(without)
    const job = ready ? queue.shift() : queue.find((q) => !q.patient)
    if (!job) return
    if (!ready) queue.splice(queue.indexOf(job), 1)
    current = job
    // Its time runs from here: what it waited for others is not reading.
    job.status.startedAt = core.now()
    if (job.status.step?.startsWith('Waiting')) job.status.step = LOOKING
    save(job.project, { ...job.status, ...(job.resume ? { from: job.resume } : {}) })
    for (const q of queue) q.status.step = `Waiting for ${nameOf(job.project)}’s reading to finish`
    let end: Pick<ReadingStatus, 'state' | 'error'>
    try { end = job.stop ? { state: 'stopped' } : await run(job) } catch (e) {
      if (isYield(e)) { job.error = e; end = { state: 'stopped', error: 'Put down because the machine was wanted. It goes on another night.' } } else {
        if (!(e instanceof GaveUp) && !(e instanceof ToolError)) console.error('[atlas] a reading failed', e)
        end = { state: 'failed', error: reason(e) }
      }
    }
    close(job, end)
    current = undefined
    void pump()
  }
  function close(job: Job, end: Pick<ReadingStatus, 'state' | 'error'>): void {
    job.status = { ...job.status, ...end, step: undefined, endedAt: core.now() }
    jobs.delete(job.project)
    try {
      save(job.project, { ...job.status, ...(job.resume ? { from: job.resume } : {}) })
      const name = nameOf(job.project)
      const data = { done: job.status.done, total: job.status.total }
      if (end.state === 'failed') core.scroll.append({ type: 'code.reading.failed', actor: ATLAS, project: job.project, summary: `Miracle could not finish reading ${name}: ${end.error}`, data })
      else if (end.state === 'stopped') core.scroll.append({ type: 'code.reading.stopped', actor: isYield(job.error) ? ATLAS : job.actor, project: job.project, summary: `The reading of ${name} was stopped after ${job.status.done} of ${job.status.total}. What was read is kept.`, data })
      else if (job.began) core.scroll.append({ type: 'code.reading.done', actor: ATLAS, project: job.project, summary: `Miracle finished mapping ${name}.`, data: { ...data, name } })
    } catch (e) { console.error('[atlas] could not write down how a reading ended', e) } finally { job.settle() }
  }

  async function run(job: Job): Promise<Pick<ReadingStatus, 'state' | 'error'>> {
    const { root, name, head } = await deps.place(job.project)
    if (!head) throw new ToolError('Nothing is committed in this repository yet, so there is nothing to read.', 409)
    const m = await deps.measured(root, head)
    const evidence = m.evidence ?? NOTHING
    const all = job.what.areas === undefined
    // A few parts read again leave the others as they were described; only a reading of the whole may cut them anew.
    const { ids, moved } = changeMap(root, name, (map) => { const went = recut(map, m, !all); askFirst(map); return { ids: map.areas.map((a) => a.id), moved: went } })
    if (!ids.length) throw new ToolError('There is no source code here to read. Notes, plans and to-dos still have their place on this page.', 409)
    // Going on from a reading that stopped: the parts it already read at this very commit are not read again.
    const already = new Set(job.resume ? (core.db.prepare('SELECT area FROM atlas_area_reads WHERE project = ? AND head = ? AND at >= ?').all(job.project, head, job.resume) as { area: string }[]).map((r) => r.area) : [])
    const wantAreas = all ? ids.filter((id) => !already.has(id)) : [...new Set(job.what.areas!.map((id) => moved.get(id) ?? id))].filter((id) => ids.includes(id))
    const docs = await pickPlans(root, name, head, m.facts, job.what.plans ?? all, all ? job.resume : undefined)
    const budget = deps.areaChars()
    const readme = await deps.readme(root, head)
    const plain = plainReadme(readme)
    const about = plain.length > 700 ? `${plain.slice(0, 700).replace(/\s+\S*$/, '')} …` : plain
    const tests = wantAreas.length ? await readTests(root, m.sources) : []
    const tracked = new Set((await listTree(root, head)).map((f) => f.path))
    const size = new Map(m.sources.map((x) => [x.path, x.lines])), lines = (path: string) => size.get(path) ?? 0
    const others = deps.others?.(job.project) ?? []
    const wantWhole = all || wantAreas.length >= 3 || !loadMap(root).summary
    const less = lessOf(name)
    job.status.total = wantAreas.length + docs.length + (wantWhole ? 1 : 0)
    if (!job.status.total) return { state: 'done' }
    job.began = true
    core.scroll.append({ type: 'code.reading.began', actor: job.actor, project: job.project, summary: `Miracle began reading ${name}: ${[wantAreas.length && `${wantAreas.length} ${wantAreas.length === 1 ? 'part' : 'parts'}`, docs.length && `${docs.length} ${docs.length === 1 ? 'plan' : 'plans'}`].filter(Boolean).join(' and ') || 'the whole again'}.`, data: { areas: wantAreas.length, plans: docs.length } })

    const missed: string[] = []
    let inRow = 0, good = 0
    /** One call: asked, checked, saved. A failure is noted and passed over; three in a row end the reading. */
    const step = async (label: string, what: string, make: () => Promise<{ prompt: string; schema: Record<string, unknown>; maxTokens: number }>, keep: (json: any, model: string) => void): Promise<boolean> => {
      if (job.stop) return false
      job.status.step = label
      try {
        // Between saving one answer and asking for the next, the hub gets its turn.
        await new Promise<void>((r) => { setImmediate(r) })
        const p = await make()
        const r = await job.ask({ role: 'large', project: job.project, label: `atlas:${job.project}`, schema: p.schema, maxTokens: p.maxTokens, temperature: 0.2, think: false, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: p.prompt }] })
        if (!r.json || typeof r.json !== 'object') throw new Error('The model’s answer could not be read.')
        keep(r.json, r.model)
        inRow = 0; good++
      } catch (e) {
        if (isYield(e) || e instanceof MapError) throw e
        missed.push(what)
        if (++inRow >= 3) throw new GaveUp(`Three answers in a row failed. ${reason(e)}`)
        if (job.status.total === missed.length) throw new GaveUp(reason(e))
      }
      job.status.done++
      return true
    }

    /** One look over all the names: the same thing told in two parts becomes one, a part called by its folder gets a name. */
    const lastPass = async (withModel: boolean): Promise<void> => {
      changeMap(root, name, (map) => { for (const p of pairs(map.features, less).filter((x) => x.sure)) join(map, p.a.id, p.b.id) })
      if (!withModel) return
      const map = loadMap(root)
      const parts = map.areas.filter((a) => a.by === 'reader' && a.id !== REST_ID && a.what && calledByFolder(a)).slice(0, 30)
      const couples = pairs(map.features, less).slice(0, 24)
      if (!parts.length && !couples.length) return
      job.status.total++
      await step('Going over the names', 'the names', async () => ({
        schema: NAMES_SCHEMA, maxTokens: 900,
        prompt: namesPrompt(name, parts, map.areas.filter((a) => !parts.includes(a)).map((a) => a.name), couples, (id) => map.areas.find((a) => a.id === id)?.name ?? 'no part'),
      }), (json) => {
        changeMap(root, name, (now) => {
          for (const x of Array.isArray(json.parts) ? json.parts : []) {
            const area = now.areas.find((a) => a.id === parts[Number(x?.part) - 1]?.id)
            if (area?.by === 'reader') callPart(now, area, x.name, name)
          }
          for (const n of new Set(Array.isArray(json.same) ? json.same : [])) { const p = couples[Number(n) - 1]; if (p) join(now, p.a.id, p.b.id) }
        })
      })
    }

    for (const id of wantAreas) {
      const area = loadMap(root).areas.find((a) => a.id === id)
      if (!area || job.stop) continue
      const files = areaFiles(m.sources, evidence.aside).filter((f) => inArea(area, f.path)).map((f) => f.path)
      let shown: string[] = []
      await step(`Reading ${area.name}`, area.name, async () => {
        const map = loadMap(root)
        const mat = await areaMaterial(root, area, m.sources, m.facts.hot, tests, evidence, budget)
        shown = mat.shown
        const here = wordsOf([area.name, ...area.paths, ...files].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').slice(0, 6000))
        const held = map.features.filter((f) => f.area && f.area !== id && f.at >= (job.resume ?? job.status.startedAt ?? ''))
        const told = held.map((f) => ({ f, near: alike(wordsOf(f.name), here) })).filter((x) => x.near > 0).sort((a, b) => b.near - a.near).slice(0, 24).map((x) => x.f.name)
        const around = {
          yours: map.features.filter((f) => f.by === 'you' && (!f.area || f.area === id)).map((f) => f.name).slice(0, 20),
          removed: map.removed.filter((r) => !r.area || r.area === id).map((r) => r.name).slice(0, 20),
          names: map.areas.filter((a) => a.id !== id && a.what).map((a) => a.name), told, stack: m.facts.stack,
        }
        return { schema: AREA_SCHEMA, maxTokens: 2200, prompt: areaPrompt(name, about, area, mat, around) }
      }, (json, model) => {
        const at = core.now()
        changeMap(root, name, (map) => { applyArea(map, id, json, { tracked, files, head, at, evidence, project: name, shown, lines }); map.model = sentence(model, 80); map.readAt = at; map.readHead = head })
        core.db.prepare('INSERT INTO atlas_area_reads (project,area,head,at,version) VALUES (?,?,?,?,?) ON CONFLICT(project,area) DO UPDATE SET head = excluded.head, at = excluded.at, version = excluded.version').run(job.project, id, head, at, READING_VERSION)
      })
    }
    for (const d of docs) {
      await step(`Reading the plan ${sentence(d.doc.title, 60)}`, d.doc.title, async () => {
        const said = reportsFor(d.doc.path, m.facts.docs).filter((x) => !refuse(x.path))
        const tree = await listTree(root, head)
        const files = tree.filter((f) => said.some((x) => x.path === f.path))
        const bodies: string[] = []
        await readBlobs(root, files.map((f) => f.sha), (_i, b) => { bodies.push(condense(b.toString('utf8'), Math.floor((budget * 0.18) / files.length))) })
        const named = await namesInCode(root, head, d.body, tree)
        return { schema: PLAN_SCHEMA, maxTokens: 1400, prompt: planPrompt(name, d.doc, d.body, loadMap(root).features, named, budget, bodies.length ? { path: files.map((f) => f.path).join(', '), body: bodies.join('\n\n') } : undefined) }
      }, (json) => { changeMap(root, name, (map) => applyPlan(map, d.doc, json, core.now(), less, { parts: map.areas.filter((a) => a.id !== REST_ID).map((a) => a.name), files: m.sources, evidence, others })) })
    }
    if (wantAreas.length) await lastPass(all && !job.stop)
    let matters: Matter[] = []
    if (wantWhole) await step('Putting it together', 'the whole', async () => {
      const map = loadMap(root)
      // What a document lists as missing is shown here only when no part was shown it.
      const placed = new Set(map.areas.flatMap((a) => claimsFor(evidence.claims, a, areaFiles(m.sources, evidence.aside).filter((f) => inArea(a, f.path)).map((f) => f.path))))
      const claims = [...evidence.claims.filter((c) => !placed.has(c)), ...placed]
      matters = openMatters(map, evidence, m.sources, less)
      return { schema: wholeSchema(matters.length), maxTokens: 1400, prompt: wholePrompt(name, { readme, map, commits: await deps.commits(root), matters, claims, aside: evidence.aside, stack: m.facts.stack }, budget) }
    }, (json, model) => {
      changeMap(root, name, (map) => {
        const s = withoutTried(plainly(json.summary, LIMIT.summary, LIMIT.summary))
        if (s && map.summaryBy !== 'you') { map.summary = s; map.summaryBy = 'reader' }
        // What the last reading asked and nobody answered gives way to what this one asks.
        map.questions = map.questions.filter((q) => q.answer || q.skipped || FIRST.has(q.id))
        for (const q of Array.isArray(json.questions) ? json.questions.slice(0, 2) : []) addQuestion(map, q, matters)
        map.model = sentence(model, 80); map.readAt = core.now(); map.readHead = head
      })
    })
    if (job.stop && job.status.done < job.status.total) return { state: 'stopped' }
    if (!good) throw new GaveUp('The model gave no answer that could be read.')
    // A folder that appeared since the cut stands in no part yet; the next cut takes it in.
    if (uncovered(loadMap(root).areas, m.sources, evidence.aside).length > 0) changeMap(root, name, (map) => { recut(map, m, true) })
    return { state: 'done', ...(missed.length ? { error: `${missed.length} of ${job.status.total} could not be read and were passed over: ${missed.slice(0, 4).join(', ')}${missed.length > 4 ? ' and more' : ''}.` } : {}) }
  }

  /** The plan documents to read: the newest 12 that are not finished, or the ones named. */
  async function pickPlans(root: string, name: string, head: string, facts: CodeFacts, which: boolean | string[], after?: string): Promise<{ doc: CodeDoc; body: string }[]> {
    if (which === false) return []
    const map = loadMap(root)
    // A plan whose document is gone, or was never one (a persona, a prompt), leaves the map; a person's stays.
    const paths = new Set(facts.docs.filter((d) => d.plan).map((d) => d.path))
    if (map.plans.some((p) => p.by === 'reader' && !paths.has(p.path))) changeMap(root, name, (mm) => { mm.plans = mm.plans.filter((p) => p.by === 'you' || paths.has(p.path)) })
    const list = facts.docs.filter((d) => d.plan && (which === true || which.includes(d.path)) && !refuse(d.path) && !map.plans.some((p) => p.path === d.path && (p.by === 'you' || (after !== undefined && p.at > after)))).sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
    const tree = new Map((await listTree(root, head)).map((f) => [f.path, f]))
    const out: { doc: CodeDoc; body: string }[] = []
    for (const doc of list.slice(0, 60)) {
      if (out.length >= 12) break
      const f = tree.get(doc.path)
      const b = f && doc.words >= 20 ? await readBlob(root, f.sha) : undefined
      const body = b?.toString('utf8') ?? ''
      if (body && !finished(doc.path, body)) out.push({ doc, body })
    }
    return out
  }

  function stop(project: string): ReadingStatus {
    const job = jobs.get(project)
    if (!job) return status(project)
    job.stop = true
    const i = queue.indexOf(job)
    if (i >= 0) { queue.splice(i, 1); close(job, { state: 'stopped' }); return status(project) }
    job.status.step = `${job.status.step ?? 'Reading'}, then stopping`
    return status(project)
  }

  return {
    status, stop, readHeads, busy: () => current?.project,
    start: (project, what, actor, ask) => { add(project, what, actor, ask, true); return status(project) },
    async finish(project, what, actor, ask) { const job = add(project, what, actor, ask, false); await job.settled; if (isYield(job.error)) throw job.error; return { ...job.status } },
  }
}

// ── what a reply may change ──────────────────────────────────────────────
/** Give a part the name a model found for it, unless it is a path, taken, or no better than its folder. */
function callPart(map: StoredMap, area: MapArea, raw: unknown, project: string): void {
  const name = partName(raw, project)
  if (name && !map.areas.some((a) => a.id !== area.id && a.name.toLowerCase() === name.toLowerCase())) area.name = name
}
/** Make two of the reader's features one. A person's are never joined to anything. */
function join(map: StoredMap, a: string, b: string): void {
  const [x, y] = [a, b].map((id) => map.features.find((f) => f.id === id && f.by === 'reader'))
  if (!x || !y || x === y) return
  const { keep, drop } = joinPair({ a: x, b: y, sure: true }, map.areas)
  map.features = map.features.filter((f) => f.id !== drop.id).map((f) => (f.id === keep.id ? keep : f))
}
export interface Told { tracked: Set<string>; files: string[]; head: string; at: string; evidence?: Evidence; project?: string; /** the files the model saw something of; absent, all */ shown?: string[]; lines?: (path: string) => number }
/** Put one part's reply on the map. A person's words are never touched, and what a person removed does not come back. */
export function applyArea(map: StoredMap, id: string, json: any, ctx: Told): void {
  const area = map.areas.find((a) => a.id === id)
  if (!area) return
  if (area.by !== 'you') {
    if (id !== REST_ID) callPart(map, area, json.name, ctx.project ?? '')
    const what = plainly(json.what, 400, LIMIT.what), how = plainly(json.how, 800, LIMIT.how)
    if (what) area.what = what
    if (how) area.how = how
    area.readAt = ctx.at; area.readHead = ctx.head
  }
  // The part's own name and the project's stand in half its features: they do not tell one from another.
  const less = lessOf(ctx.project ?? '', ...(id === REST_ID ? [] : [area.name, area.paths[0]?.split('/').pop() ?? '']))
  const old = map.features.filter((f) => f.area === id && f.by === 'reader')
  const others = map.features.filter((f) => !(f.area === id && f.by === 'reader'))
  const fresh: MapFeature[] = []
  for (const f of (Array.isArray(json.features) ? json.features : []).slice(0, 6)) {
    if (!f || typeof f !== 'object') continue
    const name = plainly(f.name, 60, LIMIT.name)
    if (name.length < 3) continue
    const files = pickFiles(f.files, ctx)
    const base = slugOf(name) || `f-${hash8(name)}`
    const one = { id: base, name, files }
    if (isHelper(one, ctx.lines ?? (() => Infinity), less) || map.removed.some((r) => sameFeature(r, one)) || others.some((o) => o.by === 'you' && sameFeature(o, one))) continue
    const what = plainly(f.what, 260, LIMIT.feature), why = plainly(f.why, 240, LIMIT.why)
    const borne = overrule({ name, what, state: readState(f.state), files, ...(why ? { why } : {}) }, ctx.evidence ?? NOTHING, less, ctx.shown)
    const now: MapFeature = { ...one, what, state: borne.state, area: id, ...(borne.why ? { why: borne.why } : {}), by: 'reader', at: ctx.at }
    // Told already, here or by another part: it stays one feature, and what the code says of either is kept.
    const twin = others.find((o) => o.by === 'reader' && o.name.toLowerCase() === name.toLowerCase()) ?? fresh.find((o) => sameFeature(o, one) && !contrary(o, now))
    if (twin) {
      if (!hasWitness(now) || together(twin, now) !== now) continue
      if (twin.name.toLowerCase() === name.toLowerCase() || pairs([twin, now], less).some((p) => p.sure)) { twin.state = now.state; twin.why = now.why; continue }
    }
    const was = old.find((o) => sameFeature(o, one) && !fresh.some((x) => x.id === o.id))
    let fid = was?.id ?? base
    for (let n = 2; others.some((o) => o.id === fid) || fresh.some((o) => o.id === fid) || map.removed.some((r) => r.id === fid); n++) fid = `${base}-${n}`
    fresh.push({ ...now, id: fid })
  }
  map.features = [...others, ...fresh]
}
/** Only files that exist, however the model wrote them: the full path, or the end of exactly one. */
function pickFiles(raw: unknown, ctx: { tracked: Set<string>; files: string[] }): string[] {
  const out: string[] = []
  for (const x of Array.isArray(raw) ? raw.slice(0, 8) : []) {
    const raw = String(x).trim().replace(/^[`'"./]+|[`'"]+$/g, '')
    // `app/(tabs)/index.tsx` is a path; `index.tsx (the page)` is one with a remark.
    const p = ctx.tracked.has(raw) ? raw : raw.replace(/\s*\([^/]*$/, '').replace(/[`'"]+$/, '').replace(/:\d+(-\d+)?$/, '')
    if (!p) continue
    const ends = ctx.files.filter((f) => f === p || f.endsWith(`/${p}`))
    const hit = ctx.tracked.has(p) && !refuse(p) ? p : ends.length === 1 ? ends[0] : undefined
    if (hit && !out.includes(hit)) out.push(hit)
  }
  return out.slice(0, 4)
}
/** Put one plan's reply on the map. Open is only what it calls missing, names nothing for, and nothing on the map or among the files plainly covers. */
export function applyPlan(map: StoredMap, doc: CodeDoc, json: any, at: string, less: Set<string> = new Set(), there: There = {}): void {
  const i = map.plans.findIndex((p) => p.path === doc.path)
  if (i >= 0 && map.plans[i].by === 'you') return
  const items = (Array.isArray(json.items) ? json.items : []).filter((x: unknown) => x && typeof x === 'object').map((x: any) => ({ text: plainly(String(x.item ?? '').replace(/^[-*•\s]+(\[ \]\s*)?/, ''), 180, LIMIT.item).replace(/\.$/, ''), where: String(x.where ?? '').trim(), now: String(x.now ?? '') })).filter((x: { text: string }) => x.text.length >= 4)
  const missing = items.filter((x: { text: string; where: string; now: string }) => x.now === 'missing' && !/[/.]\w|\bbuilt\b/.test(x.where) && !covered(x.text, map.features, less, there) && !belongsElsewhere(x.text, there.others ?? [], less, there))
  const said: PlanState = PLAN_STATES.includes(json.state) ? json.state : 'unsure'
  // The items decide, not the word: something missing makes it current, everything there makes it done. Ten is all a
  // reply may hold, so ten that are built may have others behind them.
  const sure = items.length > 0 && items.length < 10 && items.every((x: { now: string }) => x.now !== 'unsure')
  const state: PlanState = said === 'dropped' ? 'dropped' : missing.length ? 'current' : sure || said === 'done' ? 'done' : 'unsure'
  const open = state === 'current' ? [...new Set(missing.map((x: { text: string }) => x.text))].slice(0, 6) as string[] : []
  const says = plainly(json.says, 400, LIMIT.what)
  let id = i >= 0 ? map.plans[i].id : slugOf(doc.path.replace(/\.[^.]+$/, '')) || 'plan'
  for (let n = 2; map.plans.some((p, k) => k !== i && p.id === id); n++) id = `${slugOf(doc.path)}-${n}`
  const plan = { ...(i >= 0 ? map.plans[i] : {}), id, path: doc.path, title: plainly(json.title, 100, LIMIT.title) || doc.title, ...(says ? { says } : {}), state, open, by: 'reader' as const, at, ...(doc.at ? { written: doc.at } : {}) }
  if (i >= 0) map.plans[i] = plan; else map.plans.push(plan)
}
