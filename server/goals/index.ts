// Goals: what a project is for, each drawn as a tree of tasks that build on each other (docs/briefs/goals.md).
// A goal is a root node of the plan and its tasks are that node's children, so errands, specs and the ledger work as
// they always did. What was said about it, and any tree still waiting for approval, stands in `.project/goals/`.
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor, Errand, Goal, GoalDetail, GoalGlance, GoalMeaning, GoalStep, GoalTask, MineItem, PlanNode, ProjectDetail, TaskKind } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import type { PlanNodePatch } from '../ladder/files.ts'
import { projectDir } from '../ladder/paths.ts'
import { cleanStepFields, localDay } from '../ladder/steps.ts'
import { nextNodeId } from '../ladder/tree.ts'
import * as ask from './ask.ts'
import { type DraftTask, type GoalFile, asDetail, fileOf, goalIds, readFindings, readGoal, writeFindings, writeGoal } from './file.ts'
import { checkLinks, compare, fromDraft, joinBody, kindOf, laneOf, nextTaskId, settle, splitBody, toDraft, whoOf, without } from './tree.ts'

export interface Goals {
  list(project: string): GoalGlance[]
  /** the same, for a list of projects: never throws */
  glances(project: string): GoalGlance[]
  get(project: string, goal: string): Goal
  name(project: string, words: string, actor?: Actor): Goal
  tell(project: string, goal: string, text: string, actor?: Actor): Goal
  /** root ids that belong to goals whose tree is not in the plan yet */
  reserved(project: string): string[]
  /** whether this node belongs to a goal Miracle looks after itself */
  owns(project: string, node: string): boolean
  mine(project: string, found: MineItem[], today: string): MineItem[]
  /** wait until nothing is being thought about or started (tests) */
  settle(): Promise<void>
}
export interface GoalsOptions { /** how soon after a change the next task is started */ soonMs?: number; /** no regular round (tests) */ quiet?: boolean }

type What = NonNullable<Goal['busy']>['what']
/** Coding tasks of one goal under way at a time. More would mostly wait for each other and clash. */
const AT_ONCE = 2
const LIVE = new Set(['queued', 'working'])
const NO_MODEL = 'No model is answering right now. Start the local model, or choose one under Settings, Models, then try again.'
let stopLast: (() => void) | undefined

export function register(core: Core, opts: GoalsOptions = {}): Goals {
  stopLast?.()
  let stopped = false
  const ladder = () => core.services.ladder
  const oph = () => core.services.ophanim

  function project(id: string): ProjectDetail {
    const p = ladder()?.get?.(id)
    if (!p) throw new ToolError(`Project not found: ${id}`, 404)
    return p
  }
  const mayWrite = (a?: Actor) => {
    if (a?.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
    if (a?.kind === 'external') throw new ToolError('External trust cannot change goals.', 403)
  }
  const ownerOnly = (a?: Actor) => { if (a && a.kind !== 'system' && !isOwner(a)) throw new ToolError('Only the owner may set Miracle to work.', 403) }
  const say = (type: string, p: string, goal: string, summary: string, actor: Actor = SYSTEM, data: Record<string, unknown> = {}) => core.scroll.append({ type: `goal.${type}`, actor, project: p, summary, data: { goal, ...data } })

  function save(p: ProjectDetail, g: GoalFile): void { writeGoal(p.path, g) }
  function load(p: ProjectDetail, id: string): GoalFile {
    const g = readGoal(p.path, id)
    if (g) return g
    const root = p.plan.find((n) => n.id === id && !n.parent)
    if (!root) throw new ToolError('That goal is not in this project any more.', 404)
    return { id, title: root.title, words: root.outcome || root.title, stage: 'resting', createdAt: '', interview: [] }
  }
  const isOld = (p: ProjectDetail, id: string) => !existsSync(fileOf(p.path, id))
  const inPlan = (g: GoalFile) => g.stage === 'going' || g.stage === 'resting' || g.stage === 'done'

  // ── reading ───────────────────────────────────────────────────────────────
  interface View { p: ProjectDetail; kids: Map<string, PlanNode[]>; errands: Map<string, Errand>; removed: Set<string>; today: string }
  function view(p: ProjectDetail): View {
    const kids = new Map<string, PlanNode[]>()
    for (const n of p.plan) if (n.parent) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n])
    const errands = new Map<string, Errand>(), removed = new Set<string>()
    // newest first, so the first one met is the one that counts, also when it was removed
    for (const e of (oph()?.list?.({ project: p.id, removed: 'with' }) ?? []) as (Errand & { removedAt?: string })[]) {
      if (!e.node || errands.has(e.node) || removed.has(e.node)) continue
      if (e.removedAt) removed.add(e.node); else errands.set(e.node, e)
    }
    return { p, kids, errands, removed, today: localDay() }
  }
  const leaves = (v: View, id: string): PlanNode[] => (v.kids.get(id) ?? []).flatMap((n) => (v.kids.has(n.id) ? leaves(v, n.id) : [n]))
  /** A goal's tasks in the plan. An old root with nothing under it is its own one task. */
  function nodesOf(v: View, goal: string): PlanNode[] {
    const own = v.kids.get(goal)
    if (own) return own
    const root = v.p.plan.find((n) => n.id === goal)
    return root && isOld(v.p, goal) ? [root] : []
  }

  function taskOf(v: View, n: PlanNode): GoalTask {
    const nested = v.kids.has(n.id) ? leaves(v, n.id) : undefined
    // an older plan's task is worked on through its own small steps: show the one that is moving
    const at = nested?.find((l) => { const e = v.errands.get(l.id); return l.status !== 'done' && (v.removed.has(l.id) || (e && e.state !== 'done')) }) ?? n
    const e = v.errands.get(at.id)
    const kind: TaskKind = nested && !n.kind ? (nested.some((l) => l.status !== 'done' && l.lane === 'agent') || nested.every((l) => l.lane === 'agent') ? 'code' : 'hands') : kindOf(n)
    const { steps: checks, rest } = splitBody(n.body)
    const t: GoalTask = {
      id: n.id, title: n.title, kind, who: whoOf(kind), state: 'waiting', needs: [...(n.needs ?? (n.after ? [n.after] : []))], feeds: [], why: n.outcome,
      steps: nested ? nested.map((l) => ({ id: l.id, node: l.id, text: l.title, state: l.status === 'done' ? 'done' : l.status === 'working' || LIVE.has(v.errands.get(l.id)?.state ?? '') ? 'doing' : 'todo' })) : checks.map((c, i) => ({ id: String(i), text: c.text, state: c.done ? 'done' : 'todo' })),
    }
    if (n.guess) t.guess = true
    // the errand's own list of commits belongs to the errand
    const words = rest.replace(/^## Commits\n(?:- .*\n?)*/m, '').trim()
    if (words) t.body = words
    if (n.size) t.size = n.size
    if (n.done_when) t.doneWhen = n.done_when
    if (n.question || kind === 'think' || kind === 'look') t.question = n.question ?? n.title
    if (n.options) t.options = n.options
    if (n.answer) t.answer = n.answer
    for (const k of ['due', 'waitingOn', 'checkBack', 'cost', 'spent', 'hours', 'hoursDone', 'proof', 'files', 'doneAt'] as const) if (n[k] !== undefined) (t as any)[k] = n[k]
    if (kind === 'look') { const f = readFindings(v.p.path, n.id); if (f) t.findings = f }
    const change = core.services.gitcare?.changeOf?.(v.p.id, at.id)
    if (change) t.change = change

    if (n.status === 'done') t.state = 'done'
    else if (e && LIVE.has(e.state)) t.state = 'working'
    else if (e?.state === 'review_ready') t.state = 'try'
    else if (e && ['blocked', 'failed', 'stopped'].includes(e.state)) { t.state = 'stuck'; t.trouble = n.trouble || whyStuck(e) }
    else if (at.status === 'blocked') { t.state = 'stuck'; t.trouble = at.trouble || n.trouble || 'Its work stopped before it was finished.' }
    else if (n.status === 'review_ready') t.state = 'try'
    else if (n.status === 'working' && kind === 'look') t.state = 'working'
    else if (v.removed.has(at.id)) { t.state = 'stuck'; t.trouble = 'Its errand was removed, so Miracle will not start it again by itself.' }

    if (e && t.state !== 'ready' && !(n.status === 'done' && e.state !== 'done')) {
      t.errand = {
        id: e.id, state: e.state,
        ...(e.progress?.doing ? { doing: e.progress.doing } : {}), ...(e.progress?.percent !== undefined ? { percent: e.progress.percent } : {}), ...(e.state === 'blocked' && e.progress?.blocked ? { blocked: e.progress.blocked } : {}),
        ...(e.summary && e.state !== 'working' ? { summary: e.summary } : {}), ...(e.seal ? { verdict: e.seal.verdict, filesChanged: e.seal.filesChanged } : {}),
        ...(existsSync(join(core.config.dataDir, 'errands', e.id, 'shot.png')) ? { shot: true } : {}), ...(wasRefitted(e.id) ? { refitted: true } : {}),
      }
      const doubts = (e.seal as any)?.concerns ?? (e.seal as any)?.doubts
      if (Array.isArray(doubts) && doubts.length) t.errand.doubts = doubts.map(String)
    }
    if (kind === 'code' && !nested) t.steps = climb(t.steps, t.state, e)
    if (t.state === 'done') t.steps = t.steps.map((s) => ({ ...s, state: 'done' }))
    return t
  }
  const wasRefitted = (id: string): boolean => { try { return Boolean(core.db.prepare("SELECT 1 FROM errand_steps WHERE errand = ? AND step = 'refit' LIMIT 1").get(id)) } catch { return false } }
  function whyStuck(e: Errand): string {
    const said = (e.state === 'blocked' && e.progress?.blocked) || e.summary || ''
    const first = said.replace(/[#*_`>]/g, '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim()
    return (first.length > 320 ? `${first.slice(0, 317).trimEnd()}…` : first) || (e.state === 'stopped' ? 'It was stopped before it was finished.' : e.state === 'blocked' ? 'It has a question for you.' : 'The work failed, and it did not say why.')
  }
  /** The ladder of a coding task, as far as its worker says it has come. */
  function climb(steps: GoalStep[], state: GoalTask['state'], e?: Errand): GoalStep[] {
    if (!steps.length) return steps
    if (state === 'done' || state === 'try') return steps.map((s) => ({ ...s, state: 'done' }))
    if (state !== 'working' && state !== 'stuck') return steps
    const said = (e?.progress?.done ?? []).map((d) => d.toLowerCase())
    const doing = e?.progress?.doing?.toLowerCase() ?? ''
    const names = (line: string, i: number, text: string) => new RegExp(`^\\W*(step\\s*)?${i + 1}\\b`).test(line) || line.includes(text.toLowerCase().slice(0, 40))
    const done = steps.map((s, i) => said.some((l) => names(l, i, s.text)))
    // a worker that uses its own words still shows how far it is, but never as finished
    if (!done.some(Boolean)) for (let i = 0; i < Math.min(said.length, steps.length - 1); i++) done[i] = true
    let now = steps.findIndex((s, i) => !done[i] && doing && names(doing, i, s.text))
    if (now < 0) now = done.indexOf(false)
    return steps.map((s, i) => ({ ...s, state: done[i] ? 'done' : i === now && state === 'working' ? 'doing' : 'todo' }))
  }

  const busy = new Map<string, { what: What; since: string; turn: number }>()
  let turns = 0
  const key = (p: string, g: string) => `${p}\n${g}`

  function tasksOf(v: View, g: GoalFile): GoalTask[] {
    return settle(inPlan(g) ? nodesOf(v, g.id).map((n) => taskOf(v, n)) : (g.draft ?? []).map(fromDraft), v.today)
  }
  function stageOf(v: View, g: GoalFile, tasks: GoalTask[]): Goal['stage'] {
    return isOld(v.p, g.id) && tasks.length && tasks.every((t) => t.state === 'done') ? 'done' : g.stage
  }
  function glanceOf(v: View, g: GoalFile, tasks: GoalTask[]): GoalGlance {
    const stage = stageOf(v, g, tasks), live = stage === 'going'
    const count = (f: (t: GoalTask) => boolean) => tasks.filter(f).length
    const yours = live ? tasks.filter((t) => t.state === 'ready' && t.who === 'you') : []
    const next = tasks.find((t) => t.state === 'try') ?? yours[0] ?? (live ? tasks.find((t) => t.state === 'working') ?? tasks.find((t) => t.state === 'ready') : undefined)
    const asks = stage === 'asking' && g.ask ? 'question' : stage === 'told' ? 'meaning' : stage === 'drawn' ? 'draft' : g.redraw ? 'redraw' : undefined
    return {
      id: g.id, title: g.title, stage, done: count((t) => t.state === 'done'), total: tasks.length, yours: yours.length, working: count((t) => t.state === 'working'), toTry: count((t) => t.state === 'try'), stuck: count((t) => t.state === 'stuck'),
      ...(asks ? { asks } : {}), ...(next ? { next: { id: next.id, title: next.title, who: next.state === 'try' ? 'you' : next.who } } : {}),
      shape: tasks.map((t) => ({ id: t.id, needs: t.needs, state: t.state, who: t.who })), ...(g.doneAt ? { doneAt: g.doneAt } : {}),
    }
  }
  const allIds = (p: ProjectDetail) => [...new Set([...p.plan.filter((n) => !n.parent).map((n) => n.id), ...goalIds(p.path)])]
  function list(id: string): GoalGlance[] {
    const v = view(project(id))
    const order = { going: 0, asking: 1, told: 1, drawing: 1, drawn: 1, resting: 2, done: 3 } as const
    return allIds(v.p).map((g) => { const f = load(v.p, g); return glanceOf(v, f, tasksOf(v, f)) })
      .sort((a, b) => order[a.stage] - order[b.stage] || a.id.localeCompare(b.id, undefined, { numeric: true }))
  }
  function get(id: string, goal: string): Goal {
    const v = view(project(id))
    const g = load(v.p, goal), old = isOld(v.p, goal), tasks = tasksOf(v, g)
    const { shape: _s, ...glance } = glanceOf(v, g, tasks)
    const b = busy.get(key(id, goal))
    const out: Goal = { ...glance, project: id, words: g.words, tasks, detail: detailOf(g), interview: g.interview.map(({ ask: _a, ...t }) => t) }
    if (old) out.old = true
    if (g.stage === 'asking' && g.ask && !b) { out.ask = g.ask; if (g.left !== undefined) out.left = g.left }
    if (g.meaning) out.meaning = g.meaning
    if (g.redraw && !b) {
      const now = tasks.map((t) => draftOf(v, t))
      const by = new Map(tasks.map((t) => [t.id, t]))
      out.redraw = { because: g.redraw.because, says: g.redraw.says, at: g.redraw.at, ...(g.redraw.detail ? { detail: g.redraw.detail } : {}), tasks: settle(g.redraw.tasks.map((d) => { const was = by.get(d.id); return was && FIXED.has(was.state) ? structuredClone(was) : { ...fromDraft(d), ...(was?.state === 'stuck' ? { state: was.state, trouble: was.trouble } : {}) } }), v.today), ...compare(now, protect(now, g.redraw.tasks, by)) }
    }
    if (b) out.busy = { what: b.what, since: b.since }
    if (g.trouble && !b) out.trouble = g.trouble
    if (g.recut) out.recut = g.recut
    if (g.record) out.record = g.record
    if (g.createdAt) out.createdAt = g.createdAt
    if (g.approvedAt) out.approvedAt = g.approvedAt
    return out
  }
  const detailOf = (g: GoalFile): GoalDetail => g.detail ?? 'even'
  const FIXED = new Set(['done', 'working', 'try'])
  const draftOf = (v: View, t: GoalTask): DraftTask => toDraft(t, v.p.plan.find((n) => n.id === t.id)?.lookIn)
  /** What finished or began since a tree was redrawn stays as it is. */
  function protect(now: DraftTask[], next: DraftTask[], by: Map<string, GoalTask>): DraftTask[] {
    const held = new Map(now.filter((t) => FIXED.has(by.get(t.id)!.state)).map((t) => [t.id, t]))
    const out = next.map((t) => held.get(t.id) ?? t)
    for (const t of held.values()) if (!out.some((o) => o.id === t.id)) out.push(t)
    const have = new Set(out.map((t) => t.id))
    return out.map((t) => ({ ...t, needs: t.needs.filter((n) => have.has(n)) }))
  }

  // ── thinking, out of sight ────────────────────────────────────────────────
  const jobs = new Set<Promise<unknown>>()
  const track = <T>(x: Promise<T>): Promise<T> => { jobs.add(x); void x.catch(() => {}).finally(() => jobs.delete(x)); return x }

  function modelTrouble(): string | undefined {
    const known = core.services.atlas?.modelTrouble
    if (known) return known()
    const s = core.choir?.state?.()
    return !s || s.provider === 'mock' || s.provider === ('none' as any) || !s.reachable ? NO_MODEL : undefined
  }
  function contextOf(p: ProjectDetail, goal: string, by: Actor): string {
    const out: string[] = [`The project: ${p.name}`]
    const add = (head: string, body: string | undefined, max: number) => { const b = (body ?? '').trim(); if (b) out.push(`${head}:\n${b.length > max ? `${b.slice(0, max)}\n(cut short)` : b}`) }
    const safely = <T>(f: () => T): T | undefined => { try { return f() } catch { return undefined } }
    add('Its brief', p.brief, 5000)
    add('What is wanted of it', p.goals.join('\n'), 800)
    if (p.repo) add('Its code, as last mapped', safely(() => core.services.atlas?.briefing?.(p.id, 5000)), 5000)
    add('Its other goals and plan', p.plan.filter((n) => n.id !== goal && (!n.parent || !n.parent.includes('.')) && !n.id.startsWith(`${goal}.`)).slice(0, 60).map((n) => `${n.parent ? '  - ' : '- '}${n.title} (${n.status === 'done' ? 'done' : 'open'})`).join('\n'), 3500)
    add('Decisions already made', p.decisions.slice(-12).map((d) => `- ${d.question}: ${d.answer}`).join('\n'), 2000)
    add('Parts', (p.parts ?? []).slice(0, 50).map((x) => `- ${x.qty} × ${x.name} (${x.status})`).join('\n'), 2000)
    add('Notes', safely(() => (core.services.orison?.list?.({ project: p.id, limit: 12 }, by) ?? []).map((n: any) => `- ${n.title}${n.excerpt || n.preview ? `: ${String(n.excerpt ?? n.preview).replace(/\s+/g, ' ').slice(0, 260)}` : ''}`).join('\n')), 3500)
    add('Files', safely(() => (ladder().files.list(p.id) as any[]).slice(0, 60).map((f) => `- ${f.path ?? f.name}`).join('\n')), 1800)
    add('To-do list', safely(() => (ladder().todos.list(p.id).lists as any[]).flatMap((l) => l.items).filter((i: any) => !i.done).slice(0, 25).map((i: any) => `- ${i.text}`).join('\n')), 1500)
    return out.join('\n\n').slice(0, 22_000)
  }
  const aboutOf = (p: ProjectDetail, g: GoalFile): ask.About => ({ words: g.words, interview: g.interview, meaning: g.meaning, detail: detailOf(g), hasCode: p.repo === true, context: contextOf(p, g.id, g.by ? { kind: 'you', id: g.by, role: 'member' } as Actor : SYSTEM) })

  /** Think about a goal without holding anybody up. A newer turn makes an older one's answer count for nothing. */
  function think(id: string, goal: string, what: What, fn: (still: () => boolean, turn: (w: What) => void) => Promise<void>): void {
    const k = key(id, goal), turn = ++turns
    busy.set(k, { what, since: core.now(), turn })
    const still = () => !stopped && busy.get(k)?.turn === turn
    void track((async () => {
      try { await fn(still, (w) => { if (still()) { busy.set(k, { what: w, since: core.now(), turn }); say('changed', id, goal, 'Thinking about the goal', SYSTEM, { quiet: true }) } }) } catch (err) {
        if (!still()) return
        console.error('[goals]', what, id, goal, err)
        try {
          const p = project(id), g = load(p, goal)
          g.trouble = modelTrouble() ?? `Miracle could not ${{ asking: 'think of the next question', meaning: 'say the goal back', drawing: 'draw the tree', redrawing: 'redraw the tree' }[what]} (${String((err as Error)?.message ?? err).slice(0, 160)}). Trying again often helps.`
          busy.delete(k)
          save(p, g)
          say('trouble', id, goal, `“${g.title}”: ${g.trouble}`)
        } catch { /* the goal was put away meanwhile */ }
      } finally { if (busy.get(k)?.turn === turn) busy.delete(k) }
    })())
  }
  /** Put down what came of it, unless the person moved on. */
  function settleTurn(id: string, goal: string, still: () => boolean, change: (g: GoalFile, p: ProjectDetail) => void): GoalFile | undefined {
    if (!still()) return undefined
    const p = project(id), g = load(p, goal)
    delete g.trouble
    change(g, p)
    busy.delete(key(id, goal))
    save(p, g)
    return g
  }

  function askNext(id: string, goal: string): void {
    think(id, goal, 'asking', async (still, turn) => {
      const p = project(id), g = load(p, goal)
      const none = modelTrouble()
      const r = g.interview.length >= ask.LEVELS[detailOf(g)].questions ? { enough: true as const } : none ? ask.plainQuestion(g.interview) : await ask.nextQuestion(core, id, aboutOf(p, g))
      if (!r.enough) {
        if (settleTurn(id, goal, still, (x) => { x.stage = 'asking'; x.ask = r.ask; x.left = r.left })) say('asked', id, goal, `A question about “${g.title}”: ${r.ask.text}`)
        return
      }
      turn('meaning')
      await tellBack(id, goal, still)
    })
  }
  async function tellBack(id: string, goal: string, still: () => boolean): Promise<void> {
    const p = project(id), g = load(p, goal), a = aboutOf(p, g)
    const r = modelTrouble() ? { title: '', meaning: ask.plainMeaning(a) } : await ask.sayBack(core, id, a)
    const done = settleTurn(id, goal, still, (x) => { x.stage = 'told'; x.meaning = r.meaning; if (r.title) x.title = r.title; delete x.ask; delete x.left })
    if (done) say('told', id, goal, `“${done.title}”: this is how Miracle understood it. Say if it is right.`)
  }
  function draw(id: string, goal: string): void {
    think(id, goal, 'drawing', async (still) => {
      const p = project(id), g = load(p, goal)
      const none = modelTrouble()
      const tasks = none
        ? [{ id: `${goal}.1`, title: 'Decide what comes first', kind: 'think' as const, why: 'You know where to begin.', needs: [], steps: [], question: 'What is the first thing that has to happen?' }]
        : await ask.drawTree(core, id, goal, aboutOf(p, g))
      const done = settleTurn(id, goal, still, (x) => { x.stage = 'drawn'; x.draft = tasks; if (none) x.trouble = 'No model is answering, so Miracle could not draw the tree. Add the tasks yourself, or start a model and have it drawn again.' })
      if (done) say('drawn', id, goal, `The tree for “${done.title}” is drawn: ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}. Nothing starts before you say so.`)
    })
  }

  // ── what the person does ──────────────────────────────────────────────────
  const words = (v: unknown, label: string, max = 4000): string => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new ToolError(`${label} is needed`, 400); return s.slice(0, max) }
  const short = (s: string) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length <= 70 ? one.replace(/\.$/, '') : `${one.slice(0, 67).replace(/\s+\S*$/, '')}…` }
  const at = (g: GoalFile, stages: GoalFile['stage'][], sorry: string) => { if (!stages.includes(g.stage)) throw new ToolError(sorry, 409) }

  function name(id: string, said: string, detail: unknown, actor?: Actor): Goal {
    mayWrite(actor)
    const p = project(id), text = words(said, 'What you want to reach')
    const goal = nextNodeId(p.plan, undefined, goalIds(p.path)).id
    save(p, { id: goal, title: short(text), words: text, stage: 'asking', createdAt: core.now(), ...(actor?.kind === 'you' ? { by: actor.id } : {}), detail: asDetail(detail), interview: [] })
    say('named', id, goal, `New goal: ${short(text)}`, actor)
    askNext(id, goal)
    return get(id, goal)
  }
  function tell(id: string, goal: string, said: string, actor?: Actor): Goal {
    mayWrite(actor)
    const text = words(said, 'What you found or want changed')
    const p = project(id), g = load(p, goal)
    if (g.stage === 'asking' || g.stage === 'told' || g.stage === 'drawing') throw new ToolError('The tree is not drawn yet. Say it in the answers instead.', 409)
    const none = modelTrouble()
    if (none) throw new ToolError(`${none} You can also change the tasks yourself.`, 503)
    delete g.trouble; delete g.redraw; delete g.recut
    g.told = text
    save(p, g)
    say('changed', id, goal, `Told Miracle about “${g.title}”: ${short(text)}`, actor)
    redraw(id, goal, text)
    return get(id, goal)
  }
  /** How far it is broken down. Before there is a tree this only steers what comes; after, the open tasks are cut again. */
  function setDetail(id: string, goal: string, to: unknown, actor?: Actor): Goal {
    mayWrite(actor)
    const detail = asDetail(to), p = project(id), g = load(p, goal)
    if (!detail) throw new ToolError('detail is broad, even or fine', 400)
    if (detail === detailOf(g) && !g.redraw?.detail && !g.recut) return get(id, goal)
    if (g.stage === 'done') throw new ToolError('This goal is reached. There is nothing left to cut.', 409)
    if (['asking', 'told', 'drawing'].includes(g.stage)) {
      g.detail = detail
      if (g.left !== undefined) g.left = Math.max(0, Math.min(g.left, ask.LEVELS[detail].questions - g.interview.length - 1))
      save(p, g)
      say('changed', id, goal, `“${g.title}” will be planned at another level of detail`, actor)
      if (g.stage === 'drawing') draw(id, goal)
      return get(id, goal)
    }
    if (busy.get(key(id, goal))?.what === 'redrawing' && !g.recut) throw new ToolError('Miracle is still working something new into the tree. Change the level of detail when that is done.', 409)
    delete g.trouble; delete g.redraw; delete g.recut
    if (detail === detailOf(g)) { busy.delete(key(id, goal)); save(p, g); say('changed', id, goal, `“${g.title}” keeps its level of detail`, actor); return get(id, goal) }
    const none = modelTrouble()
    if (none) throw new ToolError(`${none} You can also change the tasks yourself.`, 503)
    delete g.told
    g.recut = detail
    save(p, g)
    say('changed', id, goal, `Asked for another level of detail in “${g.title}”`, actor)
    recut(id, goal, g)
    return get(id, goal)
  }
  function recut(id: string, goal: string, g: GoalFile): void {
    const order: GoalDetail[] = ['broad', 'even', 'fine'], more = order.indexOf(g.recut!) > order.indexOf(detailOf(g))
    redraw(id, goal, more ? 'You asked for more detail.' : 'You asked for less detail.', [], g.recut)
  }
  /** Draw the tree again because of `news`. On a draft it is changed at once; on a running tree it waits for a yes. */
  function redraw(id: string, goal: string, news: string, guesses: string[] = [], detail?: GoalDetail): void {
    think(id, goal, 'redrawing', async (still) => {
      const v = view(project(id)), g = load(v.p, goal), tasks = tasksOf(v, g)
      const now = tasks.map((t): ask.NowTask => ({ draft: inPlan(g) ? draftOf(v, t) : g.draft!.find((d) => d.id === t.id)!, state: t.state, learned: learnedFrom(t) }))
      const settleGuesses = () => { for (const t of guesses) try { ladder().updateNode(id, t, { guess: null }, SYSTEM) } catch { /* taken out meanwhile */ } }
      let r: { says: string; tasks: DraftTask[] }
      try { r = await ask.redrawTree(core, id, goal, aboutOf(v.p, detail ? { ...g, detail } : g), now, news, [...v.p.plan.map((n) => n.id)], Boolean(detail)) } catch (err) {
        // a guess that could not be looked at again must not hold the goal up for ever
        if (guesses.length && still()) settleGuesses()
        throw err
      }
      if (!still()) return
      if (!inPlan(g)) {
        const done = settleTurn(id, goal, still, (x) => { x.draft = r.tasks; if (detail) x.detail = detail; delete x.told; delete x.recut })
        if (done) say('drawn', id, goal, `The tree for “${done.title}” was drawn again: ${r.says}`)
        return
      }
      const next = r.tasks.map((t) => (guesses.includes(t.id) ? { ...t, guess: undefined } : t))
      const was = now.map((t) => (guesses.includes(t.draft.id) ? { ...t.draft, guess: undefined } : t.draft))
      const diff = compare(was, next)
      const same = !diff.added.length && !diff.removed.length && !diff.changed.length
      if (same && guesses.length) settleGuesses()
      const done = settleTurn(id, goal, still, (x) => { delete x.told; delete x.recut; if (same) { if (detail) x.detail = detail; else if (!guesses.length) x.trouble = 'Miracle looked at the tree again and found nothing in it to change. Say it another way if something should.' } else x.redraw = { because: news, says: r.says, tasks: next, at: core.now(), ...(detail ? { detail } : {}) } })
      if (done && !same) say('redrawn', id, goal, `“${done.title}” has a changed tree waiting for you: ${r.says}`)
      else if (done) say('changed', id, goal, `“${done.title}” stays as it was`, SYSTEM, { quiet: true })
      soon(id)
    })
  }
  const learnedFrom = (t: GoalTask): string | undefined => (t.state !== 'done' && t.state !== 'try' ? undefined : t.answer ? `Decided: ${t.answer}` : t.findings?.text ?? (t.errand?.summary || t.body) ?? undefined)

  function approve(id: string, goal: string, actor?: Actor): Goal {
    ownerOnly(actor)
    const p = project(id), g = load(p, goal)
    if (g.stage === 'drawn') {
      const draft = g.draft ?? []
      if (!draft.length) throw new ToolError('The tree has no tasks yet. Add one first.', 409)
      checkLinks(draft)
      const root: PlanNode = { id: goal, title: g.title, status: 'todo', lane: draft.some((t) => whoOf(t.kind) === 'miracle') ? 'agent' : 'you', outcome: g.meaning?.done[0] ?? g.words.slice(0, 400), specs: [], body: g.meaning ? `${ask.meant(g.meaning)}\n` : '' }
      ladder().putNodes(id, [root, ...draft.map((t) => nodeOf(goal, t))], actor)
      delete g.draft
    } else at(g, ['resting', 'done', 'going'], 'The tree has to be drawn first.')
    g.stage = 'going'
    g.approvedAt ??= core.now()
    if (!g.createdAt) g.createdAt = core.now()
    delete g.trouble; delete g.doneAt; delete g.record
    save(project(id), g)
    say('approved', id, goal, `Work on “${g.title}” may begin`, actor)
    soon(id)
    return get(id, goal)
  }
  const nodeOf = (goal: string, t: DraftTask): PlanNode => ({
    id: t.id, parent: goal, title: t.title, status: 'todo', lane: laneOf(t.kind), kind: t.kind, outcome: t.why, specs: [], needs: t.needs, body: joinBody(t.steps, t.body ?? ''),
    ...(t.guess ? { guess: true } : {}), ...(t.size ? { size: t.size } : {}), ...(t.doneWhen ? { done_when: t.doneWhen } : {}), ...(t.question ? { question: t.question } : {}), ...(t.options ? { options: t.options } : {}), ...(t.lookIn ? { lookIn: t.lookIn } : {}),
    ...(t.due ? { due: t.due } : {}), ...(t.waitingOn ? { waitingOn: t.waitingOn } : {}), ...(t.checkBack ? { checkBack: t.checkBack } : {}), ...(t.cost !== undefined ? { cost: t.cost } : {}), ...(t.spent !== undefined ? { spent: t.spent } : {}), ...(t.hours !== undefined ? { hours: t.hours } : {}), ...(t.hoursDone !== undefined ? { hoursDone: t.hoursDone } : {}),
  })

  function takeRedraw(id: string, goal: string, accept: boolean, actor?: Actor): Goal {
    mayWrite(actor)
    const v = view(project(id)), g = load(v.p, goal)
    if (!g.redraw) throw new ToolError('There is no changed tree waiting.', 409)
    const tasks = tasksOf(v, g), by = new Map(tasks.map((t) => [t.id, t]))
    if (accept) {
      const now = tasks.map((t) => draftOf(v, t)), next = protect(now, g.redraw.tasks, by)
      checkLinks(next)
      const diff = compare(now, next), old = new Map(now.map((t) => [t.id, t]))
      const taken = new Set(v.p.plan.map((n) => n.id))
      // an id given to a task somebody added meanwhile is not reused
      const moved = new Map<string, string>()
      for (const x of diff.added) if (taken.has(x)) { const y = nextTaskId(goal, [...taken, ...next.map((t) => t.id), ...moved.values()]); moved.set(x, y) }
      const re = (x: string) => moved.get(x) ?? x
      ladder().putNodes(id, next.filter((t) => diff.added.includes(t.id)).map((t) => nodeOf(goal, { ...t, id: re(t.id), needs: t.needs.map(re) })), actor)
      for (const c of diff.changed) { const t = next.find((x) => x.id === c.id)!; ladder().updateNode(id, t.id, patchFrom(v, { ...t, needs: t.needs.map(re) }, old.get(t.id)!), actor) }
      for (const r of diff.removed) putAway(v, goal, r.id, actor)
      if (g.stage === 'done') { g.stage = 'going'; delete g.doneAt; delete g.record }
      if (g.redraw.detail) g.detail = g.redraw.detail
    } else {
      // what the guesses hung on is known by now; without a new tree they are simply tasks
      for (const t of tasks) if (t.guess && t.needs.every((n) => by.get(n)?.state === 'done')) ladder().updateNode(id, t.id, { guess: null }, actor)
    }
    delete g.redraw
    save(v.p, g)
    say(accept ? 'redrawn' : 'changed', id, goal, accept ? `The new tree for “${g.title}” is in use` : `“${g.title}” keeps its tree`, actor)
    soon(id)
    return get(id, goal)
  }
  function patchFrom(v: View, t: DraftTask, was: DraftTask): PlanNodePatch {
    const n = v.p.plan.find((x) => x.id === t.id)!, had = splitBody(n.body)
    const same = JSON.stringify(t.steps) === JSON.stringify(was.steps)
    return {
      title: t.title, outcome: t.why, kind: t.kind, lane: laneOf(t.kind), after: null, needs: t.needs, guess: t.guess ?? null, size: t.size ?? null, done_when: t.doneWhen ?? null, question: t.question ?? null, options: t.options ?? null, look_in: t.lookIn ?? null,
      ...(same || v.kids.has(t.id) ? {} : { body: joinBody(t.steps, had.rest, had.steps) }),
    }
  }

  /** Take a task's file, and any under it, out of the plan and into the history folder. */
  function putAway(v: View, goal: string, task: string, actor?: Actor): void {
    for (const k of v.kids.get(task) ?? []) putAway(v, goal, k.id, actor)
    const base = projectDir(v.p.path), to = join(base, '.history', 'goals', goal)
    mkdirSync(to, { recursive: true })
    try { copyFileSync(join(base, 'plan', `${task}.md`), join(to, `${task}.md`)) } catch { return }
    ladder().deleteNode(v.p.id, task, actor)
  }
  async function stopWork(v: View, ids: string[], actor?: Actor): Promise<void> {
    for (const n of ids) { const e = v.errands.get(n); if (e && !['done', 'stopped', 'failed'].includes(e.state)) await oph().stop(e.id, actor) }
  }
  async function remove(id: string, goal: string, actor?: Actor): Promise<void> {
    mayWrite(actor)
    const v = view(project(id)), g = load(v.p, goal), file = fileOf(v.p.path, goal)
    busy.delete(key(id, goal))
    await stopWork(v, [goal, ...leaves(v, goal).map((n) => n.id), ...nodesOf(v, goal).map((n) => n.id)], actor)
    putAway(v, goal, goal, actor)
    if (existsSync(file)) {
      const to = join(projectDir(v.p.path), '.history', 'goals', goal)
      mkdirSync(to, { recursive: true })
      renameSync(file, join(to, `${goal}.yaml`))
    }
    say('changed', id, goal, `Put the goal “${g.title}” away`, actor, { gone: true })
  }

  // ── tasks ─────────────────────────────────────────────────────────────────
  const KINDS: TaskKind[] = ['code', 'hands', 'think', 'look']
  const FIELD = { due: 'due', waitingOn: 'waitingOn', checkBack: 'checkBack', cost: 'cost', spent: 'spent', hours: 'hours', hoursDone: 'hoursDone' } as const
  /** Read what a person sent about a task. Only what they sent comes back. */
  function clean(b: any): Partial<DraftTask> & { feeds?: string[] } {
    const o: any = {}
    const ids = (v: unknown, k: string) => { if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new ToolError(`${k} must be a list of tasks`, 400); return [...new Set(v as string[])] }
    if (b.title !== undefined) o.title = words(b.title, 'A name for the task', 140).replace(/\s+/g, ' ')
    if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw new ToolError('That is not a kind of task.', 400); o.kind = b.kind }
    if (b.why !== undefined) o.why = String(b.why ?? '').trim().slice(0, 600)
    if (b.needs !== undefined) o.needs = ids(b.needs, 'needs')
    if (b.feeds !== undefined) o.feeds = ids(b.feeds, 'feeds')
    if (b.steps !== undefined) { if (!Array.isArray(b.steps)) throw new ToolError('steps must be a list', 400); o.steps = b.steps.map((s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)).filter(Boolean).slice(0, 60) }
    if (b.guess !== undefined) o.guess = b.guess === true
    if (b.doneWhen !== undefined) o.doneWhen = String(b.doneWhen ?? '').trim().slice(0, 1000)
    if (b.question !== undefined) o.question = String(b.question ?? '').trim().slice(0, 1000)
    if (b.options !== undefined) o.options = (Array.isArray(b.options) ? b.options : []).map((x: any) => ({ label: String(x?.label ?? x ?? '').trim().slice(0, 160), ...(x?.why ? { why: String(x.why).trim().slice(0, 400) } : {}) })).filter((x: any) => x.label).slice(0, 8)
    if (b.body !== undefined) o.body = String(b.body ?? '').slice(0, 20_000)
    const given = Object.fromEntries(Object.keys(FIELD).filter((k) => b[k] !== undefined).map((k) => [k, b[k]]))
    const step = cleanStepFields(given)
    const back: Record<string, keyof typeof FIELD> = { due: 'due', waiting_on: 'waitingOn', check_back: 'checkBack', cost: 'cost', spent: 'spent', hours: 'hours', hours_done: 'hoursDone' }
    for (const [k, v] of Object.entries(step)) if (back[k]) o[back[k]] = v
    return o
  }
  const drafts = (g: GoalFile): DraftTask[] => { at(g, ['drawn', 'going', 'resting', 'done'], 'The tree is not drawn yet.'); return g.draft ?? [] }
  const without0 = (t: DraftTask): DraftTask => JSON.parse(JSON.stringify(t, (_k, v) => (v === null || v === '' || v === false ? undefined : v)))

  function addTask(id: string, goal: string, b: any, actor?: Actor): Goal {
    mayWrite(actor)
    const v = view(project(id)), g = load(v.p, goal), c = clean(b)
    drafts(g)
    if (!c.title) throw new ToolError('A name for the task is needed', 400)
    const kind = c.kind ?? 'hands'
    const now = inPlan(g) ? tasksOf(v, g).map((t) => draftOf(v, t)) : g.draft!
    const t: DraftTask = without0({ ...c, feeds: undefined, id: nextTaskId(goal, [...now.map((x) => x.id), ...v.p.plan.map((n) => n.id), ...(g.redraw?.tasks ?? []).map((x) => x.id)]), title: c.title, kind, why: c.why ?? '', needs: c.needs ?? [], steps: c.steps ?? [], ...((kind === 'think' || kind === 'look') && !c.question ? { question: c.title } : {}), ...(kind === 'look' ? { lookIn: v.p.repo ? 'project' as const : 'world' as const } : {}) } as DraftTask)
    t.why ??= ''
    const feeds = c.feeds ?? []
    for (const f of feeds) if (!now.some((x) => x.id === f)) throw new ToolError(`There is no task ${f} in this goal.`, 400)
    // put between two tasks: the upper one now hangs on the new one, not on what is below it
    const next = [...now.map((x) => (feeds.includes(x.id) ? { ...x, needs: [...x.needs.filter((n) => !t.needs.includes(n)), t.id] } : x)), t]
    checkLinks(next)
    if (inPlan(g)) {
      ladder().putNodes(id, [nodeOf(goal, t)], actor)
      for (const f of feeds) ladder().updateNode(id, f, { after: null, needs: next.find((x) => x.id === f)!.needs }, actor)
      if (g.stage === 'done') { g.stage = 'going'; delete g.doneAt; delete g.record; save(v.p, g) }
    } else { g.draft = next; delete g.trouble; save(v.p, g) }
    say('changed', id, goal, `Added “${t.title}” to “${g.title}”`, actor, { task: t.id })
    soon(id)
    return get(id, goal)
  }

  function patchTask(id: string, goal: string, task: string, b: any, actor?: Actor): Goal {
    mayWrite(actor)
    const v = view(project(id)), g = load(v.p, goal), c = clean(b)
    drafts(g)
    const now = inPlan(g) ? tasksOf(v, g).map((t) => draftOf(v, t)) : g.draft!
    const was = now.find((t) => t.id === task)
    if (!was) throw new ToolError('That task is not in this goal any more.', 404)
    let next = now
    if (c.needs || c.feeds) {
      next = now.map((t) => {
        if (t.id === task) return { ...t, needs: c.needs ?? t.needs }
        if (!c.feeds) return t
        const on = c.feeds.includes(t.id)
        return on === t.needs.includes(task) ? t : { ...t, needs: on ? [...t.needs, task] : t.needs.filter((n) => n !== task) }
      })
      checkLinks(next)
    }
    if (inPlan(g)) {
      const n = v.p.plan.find((x) => x.id === task)!, had = splitBody(n.body)
      const patch: PlanNodePatch = {}
      if (c.title) patch.title = c.title
      if (c.why !== undefined) patch.outcome = c.why
      if (c.kind) { patch.kind = c.kind; patch.lane = laneOf(c.kind); if (c.kind === 'look' && !n.lookIn) patch.look_in = v.p.repo ? 'project' : 'world' }
      if (c.guess !== undefined) patch.guess = c.guess || null
      if (c.doneWhen !== undefined) patch.done_when = c.doneWhen || null
      if (c.question !== undefined) patch.question = c.question || null
      if (c.options) patch.options = c.options
      if (c.steps && v.kids.has(task)) throw new ToolError('The steps of this older task are tasks of their own. Change them one by one.', 409)
      if (c.steps || c.body !== undefined) patch.body = joinBody(c.steps ?? had.steps.map((s) => s.text), c.body ?? had.rest, had.steps)
      for (const k of Object.keys(FIELD) as (keyof typeof FIELD)[]) if (c[k] !== undefined) (patch as any)[{ waitingOn: 'waiting_on', checkBack: 'check_back', hoursDone: 'hours_done' }[k as string] ?? k] = c[k]
      for (const t of next) { const o = now.find((x) => x.id === t.id)!; if (o !== t) { if (t.id === task) { patch.needs = t.needs; patch.after = null } else ladder().updateNode(id, t.id, { after: null, needs: t.needs }, actor) } }
      ladder().updateNode(id, task, patch, actor)
    } else {
      const { feeds: _f, needs: _n, ...rest } = c
      g.draft = next.map((t) => (t.id === task ? { ...without0({ ...t, ...rest }), why: rest.why ?? t.why } : t))
      save(v.p, g)
    }
    say('changed', id, goal, `Changed “${c.title ?? was.title}”`, actor, { task })
    soon(id)
    return get(id, goal)
  }

  function dropTask(id: string, goal: string, task: string, actor?: Actor): Goal {
    mayWrite(actor)
    const v = view(project(id)), g = load(v.p, goal), tasks = tasksOf(v, g), t = tasks.find((x) => x.id === task)
    drafts(g)
    if (!t) throw new ToolError('That task is not in this goal any more.', 404)
    if (t.state === 'done') throw new ToolError('A finished task stays, so the tree keeps telling how you got here.', 409)
    if (t.state === 'working' || t.state === 'try') throw new ToolError(t.state === 'working' ? 'Miracle is working on this one. Stop its work first.' : 'This one is finished and waits for you. Keep it or send it back first.', 409)
    if (inPlan(g)) {
      if (task === goal) throw new ToolError('This is the goal’s only task. Put the whole goal away instead.', 409)
      const next = without(tasks, task)
      for (const x of next) { const o = tasks.find((y) => y.id === x.id)!; if (o.needs.includes(task)) ladder().updateNode(id, x.id, { after: null, needs: x.needs }, actor) }
      putAway(v, goal, task, actor)
    } else { g.draft = without(g.draft!, task); save(v.p, g) }
    say('changed', id, goal, `Took “${t.title}” out of “${g.title}”`, actor, { task })
    soon(id)
    return get(id, goal)
  }

  /** One task of a tree that is in use. */
  function live(id: string, goal: string, task: string): { v: View; g: GoalFile; t: GoalTask; n: PlanNode } {
    const v = view(project(id)), g = load(v.p, goal)
    if (!inPlan(g)) throw new ToolError('Approve the tree first. Nothing in it has begun.', 409)
    const t = tasksOf(v, g).find((x) => x.id === task)
    if (!t) throw new ToolError('That task is not in this goal any more.', 404)
    return { v, g, t, n: v.p.plan.find((x) => x.id === task)! }
  }
  const open = (t: GoalTask, by: string) => { if (t.state === 'waiting' && t.needs.length && !t.waitingOn) throw new ToolError(`This one waits for what is below it. Finish that first${by}.`, 409) }

  function setDone(id: string, goal: string, task: string, done: boolean, note: string, actor?: Actor): Goal {
    mayWrite(actor)
    const { v, g, t, n } = live(id, goal, task)
    if (done && (t.state === 'working' || (t.state === 'try' && t.errand))) throw new ToolError(t.state === 'working' ? 'Miracle is working on this one. Stop its work first if you did it yourself.' : 'Its work is finished and waits for you. Keep it or send it back.', 409)
    if (!done && t.change && !t.change.undone) throw new ToolError('Its work is part of the project now. To take it back out, use Undo in the project’s history.', 409)
    const had = splitBody(n.body)
    if (v.kids.has(task)) for (const l of leaves(v, task)) { if ((l.status === 'done') !== done) ladder().setNodeStatus(id, l.id, done ? 'done' : 'todo', undefined, actor) }
    else ladder().updateNode(id, task, {
      status: done ? 'done' : 'todo', trouble: null, ...(done ? { waiting_on: null, check_back: null, guess: null } : { answer: null }),
      ...(note || (done && had.steps.some((s) => !s.done)) ? { body: joinBody(had.steps.map((s) => s.text), note ? [had.rest, `${localDay()}: ${note}`].filter(Boolean).join('\n\n') : had.rest, done ? had.steps.map((s) => ({ ...s, done: true })) : had.steps) } : {}),
    }, actor)
    if (!done && g.stage === 'done') { g.stage = 'going'; delete g.doneAt; delete g.record; save(v.p, g) }
    say('changed', id, goal, done ? `Done: ${t.title}` : `Opened again: ${t.title}`, actor, { task })
    soon(id)
    return get(id, goal)
  }
  function decide(id: string, goal: string, task: string, answer: string, actor?: Actor): Goal {
    mayWrite(actor)
    const { t } = live(id, goal, task), a = words(answer, 'An answer', 2000)
    open(t, '')
    ladder().updateNode(id, task, { answer: a, status: 'done', guess: null }, actor)
    ladder().appendDecision(id, { question: t.question ?? t.title, answer: a }, actor)
    say('changed', id, goal, `Decided: ${t.title}: ${short(a)}`, actor, { task })
    soon(id)
    return get(id, goal)
  }
  async function agree(id: string, goal: string, task: string, yes: boolean, said: string, actor?: Actor): Promise<Goal> {
    mayWrite(actor)
    const { t } = live(id, goal, task)
    if (t.state !== 'try') throw new ToolError('There is nothing to read here yet.', 409)
    if (t.errand?.state === 'review_ready') {
      if (yes) await oph().approve(t.errand.id, actor); else await oph().reject(t.errand.id, words(said, 'What to look at again', 2000), actor)
    } else ladder().updateNode(id, task, yes ? { status: 'done', done_at: core.now() } : { status: 'todo', question: `${t.question}\n\nLook again: ${words(said, 'What to look at again', 2000)}` }, actor)
    say('changed', id, goal, yes ? `Read what was found: ${t.title}` : `Sent back to look again: ${t.title}`, actor, { task })
    soon(id)
    return get(id, goal)
  }
  async function startNow(id: string, goal: string, task: string, actor?: Actor): Promise<Goal> {
    ownerOnly(actor)
    const { v, t, n } = live(id, goal, task)
    if (t.state === 'working') return get(id, goal)
    if (t.who !== 'miracle') throw new ToolError('This one is yours to do.', 409)
    if (t.state === 'done' || t.state === 'try') throw new ToolError('This one is finished.', 409)
    open(t, '')
    if (n.trouble) ladder().updateNode(id, task, { trouble: null, status: 'todo' }, actor)
    if (t.errand && ['blocked', 'failed', 'stopped'].includes(t.errand.state)) {
      try { await oph().start(t.errand.id, actor) } catch (err: any) { throw new ToolError(String(err?.message ?? err), err?.status ?? 409) }
    } else await begin(v.p.id, goal, task)
    say('changed', id, goal, `Started “${t.title}”`, actor, { task })
    return get(id, goal)
  }

  // ── Miracle's own tasks ───────────────────────────────────────────────────
  function briefOf(v: View, g: GoalFile, t: GoalTask, tasks: GoalTask[]): string {
    const by = new Map(tasks.map((x) => [x.id, x]))
    const known = t.needs.map((n) => by.get(n)!).filter(Boolean).map((x) => { const l = learnedFrom(x); return `- ${x.title}${l ? `: ${l.replace(/\s+/g, ' ').slice(0, 1200)}` : ' (done)'}` })
    const after = t.feeds.map((n) => by.get(n)?.title).filter(Boolean)
    const part = (h: string, b?: string) => (b?.trim() ? `## ${h}\n${b.trim()}` : '')
    if (t.kind === 'look') return [
      `Find something out for the goal “${g.title}”.`, part('The question', t.question ?? t.title), part('Why it is asked', t.why), part('What is known already', known.join('\n')),
      '## What to hand back\nOnly read: change no file in the project. Your last message is the answer, and the owner reads it as it stands. Begin with the answer in one or two sentences, then what it rests on, naming the files you relied on. Say plainly what you could not find out.',
    ].filter(Boolean).join('\n\n')
    return [
      part('The task', `${t.title}\n\n${t.why}`), part('The goal it serves', `${g.title}\n${g.meaning ? ask.meant(g.meaning) : g.words}`),
      part('Steps', t.steps.length ? `${t.steps.map((s, i) => `${i + 1}. ${s.text}`).join('\n')}\n\nTake them in order. When you report progress, list a finished step under \`done\` by its number and its words as written here. You may do a step another way when the code calls for it; say so.` : ''),
      part('Notes', t.body), part('What is already known', known.join('\n')),
      part('Not part of this', after.length ? `These come later as tasks of their own, so leave them: ${after.join('; ')}.` : ''),
      part('Checked by', t.doneWhen), '## When you are done\nThe owner tries the result before it is kept. End by telling them, in plain words, what is different now and how to try it.',
    ].filter(Boolean).join('\n\n')
  }
  const starting = new Set<string>()
  async function begin(id: string, goal: string, task: string): Promise<void> {
    const k = key(id, task)
    if (starting.has(k)) return
    starting.add(k)
    try {
      const v = view(project(id)), g = load(v.p, goal), tasks = tasksOf(v, g), t = tasks.find((x) => x.id === task)
      if (!t || t.state === 'working' || t.state === 'done') return
      const n = v.p.plan.find((x) => x.id === task)!
      if (t.kind === 'look' && !(n.lookIn === 'project' && v.p.repo)) { lookUp(id, goal, t, n.lookIn === 'project'); return }
      // an older plan's task is climbed one small step at a time
      const free = v.kids.has(task) ? leaves(v, task).filter((l) => l.status === 'ready' && !v.errands.has(l.id)) : [n]
      const leaf = free.find((l) => v.removed.has(l.id)) ?? free[0]
      if (!leaf) return
      const own = leaf !== n
      await oph().create({
        project: id, title: leaf.title, node: leaf.id, start: true, ...(leaf.worker ? { worker: leaf.worker } : {}),
        brief: own ? briefOf(v, g, { ...t, title: leaf.title, why: leaf.outcome, body: leaf.body, steps: [], doneWhen: leaf.done_when }, tasks) : briefOf(v, g, t, tasks),
      }, SYSTEM)
    } catch (err: any) {
      const why = `It could not be started: ${String(err?.message ?? err).slice(0, 300)}`
      console.error('[goals] could not start a task', id, task, err)
      try { ladder().updateNode(id, task, { status: 'blocked', trouble: why }, SYSTEM) } catch { /* it is gone */ }
      say('trouble', id, goal, why, SYSTEM, { task })
    } finally { starting.delete(k) }
  }
  const looking = new Set<string>()
  function lookUp(id: string, goal: string, t: GoalTask, here: boolean): void {
    const k = key(id, t.id)
    if (looking.has(k)) return
    looking.add(k)
    ladder().updateNode(id, t.id, { status: 'working' }, SYSTEM)
    void track((async () => {
      try {
        const p = project(id), g = load(p, goal), about = aboutOf(p, g), question = t.question ?? t.title
        let found: { text: string; sources: { title: string; url?: string }[] } | undefined
        if (!here && core.tools.list().some((x: any) => x.name === 'gather.research')) {
          try {
            const r: any = await core.tools.call('gather.research', { question: `${question}\n\n(For this goal: ${g.title}. ${t.why})`.slice(0, 1900) }, { actor: SYSTEM, project: id })
            if (r?.answer?.trim()) found = { text: r.answer.trim(), sources: (r.sources ?? []).map((s: any) => ({ title: s.title || s.url, ...(s.url ? { url: s.url } : {}) })) }
          } catch (err: any) { if (err?.status !== 503) console.error('[goals] research failed', id, t.id, err) }
        }
        if (!found) {
          const none = modelTrouble()
          if (none) throw new ToolError(none, 503)
          const text = await ask.thinkItOver(core, id, question, about)
          found = { text: here ? text : `**Nothing was looked up for this.** The web could not be searched, so it comes from what the model knows. Check what matters.\n\n${text}`, sources: [] }
        }
        if (stopped) return
        writeFindings(p.path, t.id, { ...found, at: core.now() })
        ladder().updateNode(id, t.id, { status: 'review_ready', trouble: null }, SYSTEM)
        say('changed', id, goal, `Found out: ${t.title}`, SYSTEM, { task: t.id })
      } catch (err: any) {
        if (stopped) return
        const why = err instanceof ToolError ? err.message : `Nothing could be found out: ${String(err?.message ?? err).slice(0, 240)}`
        try { ladder().updateNode(id, t.id, { status: 'blocked', trouble: why }, SYSTEM) } catch { return }
        say('trouble', id, goal, `“${t.title}”: ${why}`, SYSTEM, { task: t.id })
      } finally { looking.delete(k); soon(id) }
    })())
  }

  /** Go round a project's goals: start what Miracle can start, look again at guesses, close what is finished. */
  async function round(id: string): Promise<void> {
    if (stopped) return
    const p = project(id)
    if (p.status === 'archived') return
    for (const goal of goalIds(p.path)) {
      const v = view(project(id)), g = load(v.p, goal)
      if (g.stage !== 'going') continue
      const tasks = tasksOf(v, g), by = new Map(tasks.map((t) => [t.id, t]))
      if (tasks.length && tasks.every((t) => t.state === 'done')) { finish(v, g, tasks); continue }
      const thinking = busy.has(key(id, goal))
      const known = tasks.filter((t) => t.guess && t.state === 'guess' && t.needs.every((n) => by.get(n)!.state === 'done'))
      if (known.length && !thinking && !g.redraw) {
        const fresh = known.filter((t) => !g.looked?.includes(t.id))
        if (fresh.length && !modelTrouble()) {
          g.looked = [...(g.looked ?? []), ...fresh.map((t) => t.id)]
          save(v.p, g)
          const from = [...new Set(known.flatMap((t) => t.needs))].map((n) => by.get(n)!)
          redraw(id, goal, `These are finished now:\n${from.map((t) => `- ${t.title}${learnedFrom(t) ? `: ${learnedFrom(t)!.slice(0, 2500)}` : ''}`).join('\n')}\nThe guesses that hung on them can be settled: ${known.map((t) => `“${t.title}”`).join(', ')}.`, known.map((t) => t.id))
        } else for (const t of known) ladder().updateNode(id, t.id, { guess: null }, SYSTEM)
        soon(id)
        continue
      }
      if (thinking && busy.get(key(id, goal))!.what === 'redrawing') continue
      const touched = new Set(g.redraw ? get(id, goal).redraw!.changed.map((c) => c.id).concat(g.redraw ? get(id, goal).redraw!.removed.map((r) => r.id) : []) : [])
      let room = AT_ONCE - tasks.filter((t) => t.kind === 'code' && t.state === 'working').length
      for (const t of tasks) {
        if (t.state !== 'ready' || t.who !== 'miracle' || touched.has(t.id)) continue
        if (t.kind === 'code' && room-- <= 0) continue
        await begin(id, goal, t.id)
      }
      // a lookup that was under way when the hub stopped is begun again
      for (const t of tasks) if (t.kind === 'look' && t.state === 'working' && !t.errand && !looking.has(key(id, t.id))) lookUp(id, goal, t, v.p.plan.find((n) => n.id === t.id)?.lookIn === 'project')
    }
  }
  function finish(v: View, g: GoalFile, tasks: GoalTask[]): void {
    const id = v.p.id, decided = tasks.filter((t) => t.answer)
    const days = g.approvedAt ? Math.max(1, Math.round((Date.now() - Date.parse(g.approvedAt)) / 86_400_000)) : 0
    const facts = [`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} done${days ? ` in ${days} ${days === 1 ? 'day' : 'days'}` : ''}.`, tasks.map((t) => `- ${t.title}`).join('\n'), decided.length ? `**What was decided**\n\n${decided.map((t) => `- ${t.question}: ${t.answer}`).join('\n')}` : ''].filter(Boolean).join('\n\n')
    g.stage = 'done'; g.doneAt = core.now(); g.record = facts
    delete g.trouble; delete g.redraw; delete g.told
    save(v.p, g)
    ladder().appendLedger(id, { node: g.id, text: `Goal reached: ${g.title}` }, SYSTEM)
    say('done', id, g.id, `Goal reached: ${g.title}`)
    if (modelTrouble()) return
    void track((async () => {
      try {
        const learned = tasks.map((t) => `- ${t.title}${learnedFrom(t) ? `: ${learnedFrom(t)!.replace(/\s+/g, ' ').slice(0, 500)}` : ''}`).join('\n')
        const text = await ask.writeRecord(core, id, aboutOf(v.p, g), learned)
        const now = readGoal(v.p.path, g.id)
        if (!text || stopped || now?.stage !== 'done') return
        now.record = text
        save(v.p, now)
        say('changed', id, g.id, `The record of “${g.title}” is written`, SYSTEM, { quiet: true })
      } catch (err) { console.error('[goals] no record written', id, g.id, err) }
    })())
  }

  const due = new Map<string, ReturnType<typeof setTimeout>>()
  const running = new Map<string, Promise<void>>()
  function soon(id: string): void {
    if (stopped || due.has(id)) return
    const t = setTimeout(() => {
      due.delete(id)
      if (running.has(id)) { soon(id); return }
      const r = track(round(id).catch((err) => { if (!stopped) console.error('[goals]', id, err) }))
      running.set(id, r)
      void r.finally(() => running.delete(id))
    }, opts.soonMs ?? 150)
    t.unref()
    due.set(id, t)
  }

  // Work moves on when an errand does, when a change is undone, and when the plan is edited from somewhere else.
  const goalOfNode = (p: ProjectDetail, node: string): string | undefined => { const by = new Map(p.plan.map((n) => [n.id, n])); let n = by.get(node); for (let i = 0; n?.parent && i < 20; i++) n = by.get(n.parent); return n?.id }
  const told = new Map<string, ReturnType<typeof setTimeout>>()
  /** Say that a goal's tasks changed, at most once a second or so. */
  function stirred(id: string, goal: string, task: string): void {
    const k = key(id, goal)
    if (told.has(k)) return
    const t = setTimeout(() => { told.delete(k); if (!stopped) say('changed', id, goal, 'A task moved', SYSTEM, { task, quiet: true }) }, opts.soonMs ?? 900)
    t.unref()
    told.set(k, t)
  }
  const offs = [
    core.scroll.on('errand.*', (e) => {
      if (!stopped && e.project && (e.type === 'errand.removed' || e.type === 'errand.restored')) return soon(e.project)
      if (stopped || !e.project || !e.errand || !/^errand\.(state|progress|created)$/.test(e.type)) return
      const errand = (oph()?.list?.({ project: e.project }) as Errand[] | undefined)?.find((x) => x.id === e.errand)
      if (!errand?.node) return
      const p = project(e.project), n = p.plan.find((x) => x.id === errand.node), goal = n && goalOfNode(p, n.id)
      if (!n || !goal) return
      if (e.type === 'errand.state' && e.data?.to === 'review_ready' && kindOf(n) === 'look' && errand.summary) writeFindings(p.path, n.id, { text: errand.summary, sources: [], at: core.now() })
      stirred(p.id, goal, n.id)
      if (e.type === 'errand.state') soon(p.id)
    }),
    core.scroll.on('history.undone', (e) => {
      const task = e.data?.task as string | undefined
      if (stopped || !e.project || !task) return
      const p = project(e.project), n = p.plan.find((x) => x.id === task)
      if (!n) return
      const out = e.data?.out === true
      // it is not begun again by itself: whoever took it out should say what comes next
      ladder().updateNode(p.id, task, out ? { status: 'blocked', trouble: 'You took this work back out of the project. Start it again, change what it says first, or take it out of the tree.' } : { status: 'done', trouble: null }, e.actor)
      const goal = goalOfNode(p, task)
      if (!goal) return
      const g = readGoal(p.path, goal)
      if (out && g?.stage === 'done') { g.stage = 'going'; delete g.doneAt; delete g.record; save(p, g) }
      stirred(p.id, goal, task)
      soon(p.id)
    }),
    core.scroll.on('plan.node.*', (e) => {
      const node = e.data?.node as string | undefined
      if (stopped || !e.project || !node) return
      let p: ProjectDetail
      try { p = project(e.project) } catch { return }
      const goal = goalOfNode(p, node)
      if (goal) stirred(p.id, goal, node)
      soon(p.id)
    }),
  ]

  // ── the service, the routes, the tools ────────────────────────────────────
  const service: Goals = {
    list, get, name, tell,
    glances(id) { try { return list(id) } catch { return [] } },
    reserved(id) { try { return goalIds(project(id).path) } catch { return [] } },
    owns(id, node) { try { const p = project(id), g = goalOfNode(p, node); return Boolean(g && !isOld(p, g)) } catch { return false } },
    mine(id, found, today) {
      try {
        const v = view(project(id))
        const kept = new Set(goalIds(v.p.path))
        const out = found.filter((m) => { const g = goalOfNode(v.p, m.node.id); return !g || !kept.has(g) })
        for (const goal of kept) {
          const g = load(v.p, goal)
          if (g.stage !== 'going') continue
          for (const t of tasksOf(v, g)) {
            if (t.who !== 'you' || t.state === 'done') continue
            const had = found.find((m) => m.node.id === t.id)
            if (!had && t.state !== 'ready') continue
            const node = v.p.plan.find((n) => n.id === t.id)!
            const why = had?.why ?? (t.due && t.due < today ? 'overdue' : 'next')
            out.push({ project: id, projectName: v.p.name, node, why, goal: { id: goal, title: g.title } })
          }
        }
        return out
      } catch { return found }
    },
    async settle() { for (let i = 0; i < 400 && (jobs.size || due.size || told.size); i++) { await Promise.race([Promise.allSettled([...jobs]), new Promise((r) => setTimeout(r, 25))]); await new Promise((r) => setTimeout(r, 5)) } },
  }
  core.services.goals = service

  const base = '/api/projects/:id/goals', one = `${base}/:goal`, task = `${one}/tasks/:task`
  const body = async (c: any) => { const b = await c.req.json().catch(() => ({})); return b && typeof b === 'object' ? b : {} }
  const q = (c: any) => [c.req.param('id'), c.req.param('goal')] as [string, string]
  const app = core.app
  app.get(base, (c) => c.json(list(c.req.param('id'))))
  app.post(base, async (c) => { const b = await body(c); return c.json(name(c.req.param('id'), b.words, b.detail, c.get('actor')), 201) })
  app.get(one, (c) => c.json(get(...q(c))))
  app.patch(one, async (c) => {
    const [id, goal] = q(c), a = c.get('actor'), title = words((await body(c)).title, 'A name for the goal', 140)
    mayWrite(a)
    const p = project(id), g = load(p, goal)
    if (inPlan(g)) ladder().updateNode(id, goal, { title }, a)
    if (!isOld(p, goal)) { g.title = title; save(p, g) }
    say('changed', id, goal, `Renamed the goal “${title}”`, a)
    return c.json(get(id, goal))
  })
  app.delete(one, async (c) => { await remove(...q(c), c.get('actor')); return c.json({ ok: true }) })
  app.post(`${one}/answer`, async (c) => {
    const [id, goal] = q(c), a = c.get('actor'), b = await body(c)
    mayWrite(a)
    const p = project(id), g = load(p, goal)
    at(g, ['asking'], 'The questions are over.')
    if (!g.ask || g.ask.id !== b.question) throw new ToolError('That question was answered already.', 409)
    const skipped = b.skip === true
    g.interview.push({ question: g.ask.text, answer: skipped ? '' : words(b.answer, 'An answer'), ...(skipped ? { skipped: true } : {}), at: core.now(), ask: g.ask })
    delete g.ask; delete g.trouble
    save(p, g)
    askNext(id, goal)
    return c.json(get(id, goal))
  })
  app.post(`${one}/back`, (c) => {
    const [id, goal] = q(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal)
    at(g, ['asking', 'told', 'drawing', 'drawn'], 'The work has begun. Tell Miracle what changed instead.')
    const last = g.interview.pop()
    if (!last) throw new ToolError('There is no answer to take back.', 409)
    busy.delete(key(id, goal))
    g.stage = 'asking'; g.ask = last.ask ?? { id: `q${g.interview.length + 1}`, text: last.question, options: [] }
    delete g.meaning; delete g.trouble; delete g.draft
    save(p, g)
    say('changed', id, goal, 'Went back a question', c.get('actor'), { quiet: true })
    return c.json(get(id, goal))
  })
  // after trouble: the same thing once more, with every answer kept
  app.post(`${one}/again`, (c) => {
    const [id, goal] = q(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal)
    if (busy.has(key(id, goal)) || !g.trouble) return c.json(get(id, goal))
    if (g.stage === 'asking' && g.ask) throw new ToolError('A question is waiting for you.', 409)
    if (g.stage !== 'asking' && g.stage !== 'drawing' && !g.told && !g.recut) throw new ToolError('There is nothing to try again.', 409)
    delete g.trouble
    save(p, g)
    if (g.stage === 'asking') askNext(id, goal)
    else if (g.stage === 'drawing') draw(id, goal)
    else if (g.recut) recut(id, goal, g)
    else redraw(id, goal, g.told!)
    return c.json(get(id, goal))
  })
  app.post(`${one}/enough`, (c) => {
    const [id, goal] = q(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal)
    at(g, ['asking', 'told'], 'The questions are over.')
    delete g.trouble
    save(p, g)
    think(id, goal, 'meaning', (still) => tellBack(id, goal, still))
    return c.json(get(id, goal))
  })
  app.put(`${one}/meaning`, async (c) => {
    const [id, goal] = q(c), b = await body(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal), some = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim().slice(0, 600)).filter(Boolean).slice(0, 20) : [])
    const m: GoalMeaning = { says: words(b.says, 'The goal in words'), done: some(b.done), limits: some(b.limits), leave: some(b.leave) }
    g.meaning = m
    save(p, g)
    say('changed', id, goal, `Corrected what “${g.title}” means`, c.get('actor'))
    return c.json(get(id, goal))
  })
  app.post(`${one}/draw`, (c) => {
    const [id, goal] = q(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal)
    at(g, ['told', 'drawing', 'drawn'], g.stage === 'asking' ? 'Say the goal back first.' : 'The work has begun. Tell Miracle what changed instead.')
    g.stage = 'drawing'
    delete g.trouble; delete g.draft
    save(p, g)
    draw(id, goal)
    return c.json(get(id, goal))
  })
  app.post(`${one}/approve`, (c) => c.json(approve(...q(c), c.get('actor'))))
  app.post(`${one}/rest`, (c) => {
    const [id, goal] = q(c)
    mayWrite(c.get('actor'))
    const p = project(id), g = load(p, goal)
    at(g, ['going', 'resting'], 'The work has not begun.')
    if (g.stage === 'going') { g.stage = 'resting'; save(p, g); say('changed', id, goal, `“${g.title}” rests: nothing new starts`, c.get('actor')) }
    return c.json(get(id, goal))
  })
  app.post(`${one}/tell`, async (c) => c.json(tell(...q(c), (await body(c)).text, c.get('actor'))))
  app.post(`${one}/detail`, async (c) => c.json(setDetail(...q(c), (await body(c)).detail, c.get('actor'))))
  app.post(`${one}/redraw`, async (c) => c.json(takeRedraw(...q(c), (await body(c)).accept === true, c.get('actor'))))
  app.post(`${one}/tasks`, async (c) => c.json(addTask(...q(c), await body(c), c.get('actor')), 201))
  app.patch(task, async (c) => c.json(patchTask(...q(c), c.req.param('task'), await body(c), c.get('actor'))))
  app.delete(task, (c) => c.json(dropTask(...q(c), c.req.param('task'), c.get('actor'))))
  app.post(`${task}/step`, async (c) => {
    const [id, goal] = q(c), b = await body(c), a = c.get('actor')
    mayWrite(a)
    const { v, t } = live(id, goal, c.req.param('task'))
    const s = t.steps.find((x) => x.id === String(b.step))
    if (!s) throw new ToolError('That step is not there any more.', 404)
    if (s.node) ladder().setNodeStatus(id, s.node, b.done === true ? 'done' : 'todo', undefined, a)
    else ladder().checkNode(v.p.id, t.id, Number(s.id), b.done === true, a)
    return c.json(get(id, goal))
  })
  app.post(`${task}/done`, async (c) => { const b = await body(c); return c.json(setDone(...q(c), c.req.param('task'), b.done !== false, String(b.note ?? '').trim().slice(0, 4000), c.get('actor'))) })
  app.post(`${task}/decide`, async (c) => c.json(decide(...q(c), c.req.param('task'), (await body(c)).answer, c.get('actor'))))
  app.post(`${task}/agree`, async (c) => { const b = await body(c); return c.json(await agree(...q(c), c.req.param('task'), b.agree !== false, b.say, c.get('actor'))) })
  app.post(`${task}/start`, async (c) => c.json(await startNow(...q(c), c.req.param('task'), c.get('actor'))))

  const where = (input: any, ctx: any): string => {
    const id = String(input?.project ?? ctx?.project ?? '')
    if (!id) throw new ToolError('project is required', 400)
    if (ctx?.actor && ladder()?.canAccess && !ladder().canAccess(id, ctx.actor)) throw new ToolError(`Project not found: ${id}`, 404)
    return id
  }
  const P = { project: { type: 'string', description: 'Project id' } }, G = { goal: { type: 'string', description: 'The goal’s id, from goal.list' } }
  core.tools.register({ name: 'goal.list', plugin: 'ladder', description: 'A project\'s goals, each with how far it is, what is waiting for the owner and what comes next.', inputSchema: { type: 'object', properties: P }, handler: (i: any, x: any) => list(where(i, x)).map(({ shape: _s, ...g }) => g) })
  core.tools.register({
    name: 'goal.read', plugin: 'ladder', description: 'One goal in full: what it means, and its tree of tasks with what each needs, its state and its steps.', inputSchema: { type: 'object', required: ['goal'], properties: { ...P, ...G } },
    handler: (i: any, x: any) => { const g = get(where(i, x), String(i.goal)); return { ...g, interview: undefined, tasks: g.tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, who: t.who, state: t.state, needs: t.needs, why: t.why, steps: t.steps.map((s) => `${s.state === 'done' ? '[x]' : '[ ]'} ${s.text}`), question: t.question, answer: t.answer, findings: t.findings?.text.slice(0, 1500), trouble: t.trouble, waitingOn: t.waitingOn, due: t.due, guess: t.guess })) } },
  })
  core.tools.register({ name: 'goal.start', plugin: 'ladder', description: 'Set a new goal for a project, in the owner\'s own words. Miracle then asks them a few questions on the goal\'s page and draws a tree of tasks for them to approve. Use it when they name something large they want to reach; do not break it down yourself.', inputSchema: { type: 'object', required: ['words'], properties: { ...P, words: { type: 'string', description: 'What they want to reach, as they said it' } } }, handler: (i: any, x: any) => { const id = where(i, x), g = name(id, i.words, undefined, x.actor); return { goal: g.id, title: g.title, page: `/labors/${id}/goals/${g.id}` } } })
  core.tools.register({ name: 'goal.tell', plugin: 'ladder', description: 'Pass on something new that changes a goal\'s tree: what the owner found, or what they want different. Miracle redraws the tree and the owner approves the change.', inputSchema: { type: 'object', required: ['goal', 'text'], properties: { ...P, ...G, text: { type: 'string' } } }, handler: (i: any, x: any) => { const g = tell(where(i, x), String(i.goal), i.text, x.actor); return { goal: g.id, busy: g.busy?.what } } })

  /** Pick up what was being thought about when the hub stopped, and go round every goal under way. */
  function wake(): void {
    for (const p of ladder()?.list?.() ?? []) {
      if (p.status === 'missing' || p.status === 'archived') continue
      for (const goal of goalIds(p.path)) {
        const g = readGoal(p.path, goal)
        if (!g || busy.has(key(p.id, goal))) continue
        if (g.trouble) continue
        if (g.stage === 'asking' && !g.ask) askNext(p.id, goal)
        else if (g.stage === 'drawing') draw(p.id, goal)
        else if (g.recut) recut(p.id, goal, g)
        else if (g.told && !g.redraw) redraw(p.id, goal, g.told)
        if (g.stage === 'going') soon(p.id)
      }
    }
  }
  const timers = opts.quiet ? [] : [setTimeout(() => { try { wake() } catch (e) { console.error('[goals]', e) } }, 8000), setInterval(() => { try { for (const p of ladder()?.list?.() ?? []) if (p.trees?.some((t: GoalGlance) => t.stage === 'going')) soon(p.id) } catch (e) { console.error('[goals]', e) } }, 60_000)]
  for (const t of timers) t.unref()
  stopLast = () => { stopped = true; for (const o of offs) o(); for (const t of [...timers, ...due.values(), ...told.values()]) clearTimeout(t as NodeJS.Timeout); due.clear(); told.clear() }
  return service
}
