// What a goal's tasks say about themselves, and what a change to the tree does before the hub has answered.
// No page here: the tree, the open task, the home page and the phone all read from this, and it is tested alone.
import type { Change as HistoryChange, Goal, GoalRedraw, GoalTask, TaskKind, TaskState } from '../../../shared/types'

export const KIND: Record<TaskKind, { label: string; what: string; icon: string }> = {
  code: { label: 'Build', what: 'Miracle builds it, step by step, and you try the result', icon: 'code' },
  hands: { label: 'By hand', what: 'Something you do yourself, with a checklist', icon: 'hand' },
  think: { label: 'Decide', what: 'A question for you to settle', icon: 'think' },
  look: { label: 'Find out', what: 'Miracle finds something out and you read it', icon: 'look' },
}
export const KINDS = Object.keys(KIND) as TaskKind[]

/** How a task is drawn: its state, and for a ready one whose move it is. */
export type Mark = 'done' | 'working' | 'try' | 'you' | 'mir' | 'wait' | 'guess' | 'stuck'
export const markOf = (t: Pick<GoalTask, 'state' | 'who'>): Mark => (t.state === 'ready' ? (t.who === 'you' ? 'you' : 'mir') : t.state === 'waiting' ? 'wait' : t.state)
export const MARK_ICON: Record<Mark, string> = { done: 'check', working: 'errands', try: 'eye', you: 'hand', mir: 'play', wait: 'hour', guess: 'think', stuck: 'x' }
/** The key under the tree: every mark, in the order a person cares about. */
export const KEY: [Mark, string, string][] = [
  ['you', 'Yours now', 'You can do this now'],
  ['try', 'To try', 'Finished: it waits for you to try or read it'],
  ['working', 'Miracle is on it', 'Being worked on this moment'],
  ['mir', 'Miracle’s, ready', 'Miracle can start this'],
  ['wait', 'Waiting', 'Something below it has to be done first, or it waits on someone'],
  ['guess', 'A guess', 'May change once what it hangs on is known'],
  ['stuck', 'Stuck', 'Its work failed or is blocked'],
  ['done', 'Done', 'Finished'],
]

/** "today", "tomorrow", "Friday", "3 Jan": a day said the short way. */
export function dayWord(iso: string, nowMs = Date.now()): string {
  const d = new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? iso + 'T12:00:00' : iso), t = new Date(nowMs)
  if (Number.isNaN(d.getTime())) return iso
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()) / 86400000)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  if (days > 1 && days < 7) return d.toLocaleDateString('en', { weekday: 'long' })
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' })
}
const count = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
/** The line under a task's name. */
export function stateLine(t: GoalTask, by?: Map<string, GoalTask>): string {
  const n = t.steps.length, d = t.steps.filter((s) => s.state === 'done').length
  switch (markOf(t)) {
    case 'done': return t.kind === 'think' && t.answer ? `Decided: ${t.answer}` : 'Done'
    case 'working': return t.kind === 'look' ? 'Miracle is finding out' : n ? `Miracle is on step ${Math.min(n, d + 1)} of ${n}` : 'Miracle is on it'
    case 'try': return t.kind === 'look' ? 'Found out: read it' : 'Finished: try it'
    case 'you': return t.kind === 'think' ? 'Yours to decide' : t.waitingOn ? `Waiting on ${t.waitingOn}${t.checkBack ? ` · check ${dayWord(t.checkBack)}` : ''}` : n ? `Yours: ${d} of ${n} done` : 'Yours to do now'
    case 'mir': return 'Miracle can start'
    case 'stuck': return 'Stuck'
    case 'guess': return 'A guess for now'
    default: {
      if (t.waitingOn) return `Waiting on ${t.waitingOn}${t.checkBack ? ` · check ${dayWord(t.checkBack)}` : ''}`
      const open = t.needs.filter((id) => by?.get(id)?.state !== 'done')
      return open.length === 1 && by?.get(open[0]) ? `After “${by.get(open[0])!.title}”` : `Waits for ${count(open.length || t.needs.length, 'task')}`
    }
  }
}
/** What a screen reader hears for one task. */
export function spoken(t: GoalTask, by: Map<string, GoalTask>): string {
  const names = (ids: string[]) => ids.map((id) => by.get(id)?.title).filter(Boolean).join('; ')
  return `${t.title}. ${KIND[t.kind].label}. ${stateLine(t, by)}.${t.needs.length ? ` Hangs on: ${names(t.needs)}.` : ''} ${t.feeds.length ? `Opens: ${names(t.feeds)}.` : 'Opens the goal itself.'}`
}

/** What can be acted on now, most pressing first. */
export function now(g: Pick<Goal, 'tasks' | 'stage'>): { yours: GoalTask[]; toTry: GoalTask[]; working: GoalTask[]; stuck: GoalTask[]; next: GoalTask[] } {
  const live = g.stage === 'going'
  const t = g.tasks
  return {
    yours: live ? t.filter((x) => x.state === 'ready' && x.who === 'you') : [], toTry: t.filter((x) => x.state === 'try'), working: t.filter((x) => x.state === 'working'), stuck: t.filter((x) => x.state === 'stuck'),
    next: live ? t.filter((x) => x.state === 'ready' && x.who === 'miracle') : [],
  }
}

// ── the picture answers before the hub does ──────────────────────────────────
/** Who each task opens, and which can be done now, worked out again after a change. */
export function settle(tasks: GoalTask[], stage: Goal['stage']): GoalTask[] {
  const by = new Map(tasks.map((t) => [t.id, t]))
  const out = tasks.map((t) => ({ ...t, needs: t.needs.filter((n) => by.has(n) && n !== t.id), feeds: [] as string[] }))
  const now = new Map(out.map((t) => [t.id, t]))
  for (const t of out) for (const n of t.needs) now.get(n)!.feeds.push(t.id)
  const live = stage === 'going' || stage === 'resting' || stage === 'done'
  for (const t of out) {
    if (t.state === 'done' || t.state === 'working' || t.state === 'try' || t.state === 'stuck') continue
    const open = t.needs.every((n) => now.get(n)!.state === 'done')
    t.state = t.guess && !(open && live) ? 'guess' : open && !t.waitingOn ? 'ready' : 'waiting'
  }
  return out
}
const whoOf = (k: TaskKind): GoalTask['who'] => (k === 'hands' || k === 'think' ? 'you' : 'miracle')
export const TEMP = 'new:'
export const local = {
  add(g: Goal, b: { title: string; kind?: TaskKind; needs?: string[]; feeds?: string[] }): Goal {
    const kind = b.kind ?? 'code', id = TEMP + Date.now().toString(36)
    let tasks: GoalTask[] = [...g.tasks, { id, title: b.title, kind, who: whoOf(kind), state: 'waiting', needs: b.needs ?? [], feeds: [], why: '', steps: [] }]
    if (b.feeds?.length) tasks = tasks.map((t) => (b.feeds!.includes(t.id) ? { ...t, needs: [...t.needs.filter((n) => !(b.needs ?? []).includes(n)), id] } : t))
    return { ...g, tasks: settle(tasks, g.stage) }
  },
  patch(g: Goal, id: string, b: Partial<GoalTask>): Goal {
    return { ...g, tasks: settle(g.tasks.map((t) => (t.id === id ? { ...t, ...b, who: b.kind ? whoOf(b.kind) : t.who, state: (t.state === 'ready' || t.state === 'waiting' || t.state === 'guess') ? 'waiting' : t.state, guess: b.guess === false ? undefined : b.guess ?? t.guess } : t)), g.stage) }
  },
  remove(g: Goal, id: string): Goal {
    const gone = g.tasks.find((t) => t.id === id)
    if (!gone) return g
    return { ...g, tasks: settle(g.tasks.filter((t) => t.id !== id).map((t) => (t.needs.includes(id) ? { ...t, needs: [...new Set([...t.needs.filter((n) => n !== id), ...gone.needs])] } : t)), g.stage) }
  },
  done(g: Goal, id: string, done: boolean): Goal {
    return { ...g, tasks: settle(g.tasks.map((t) => (t.id === id ? { ...t, state: (done ? 'done' : 'waiting') as TaskState, doneAt: done ? new Date().toISOString() : undefined, steps: done ? t.steps.map((s) => ({ ...s, state: 'done' as const })) : t.steps } : t)), g.stage) }
  },
  step(g: Goal, id: string, step: string, done: boolean): Goal {
    return { ...g, tasks: g.tasks.map((t) => (t.id === id ? { ...t, steps: t.steps.map((s) => (s.id === step ? { ...s, state: done ? 'done' as const : 'todo' as const } : s)) } : t)) }
  },
}

// ── a changed tree, seen with the old one ────────────────────────────────────
export type Change = 'added' | 'removed' | 'changed'
/** Old and new in one picture: every task of the new tree, and those taken out, still standing where they stood. */
export function together(old: GoalTask[], r: GoalRedraw, show: 'before' | 'both' | 'after'): { tasks: GoalTask[]; marks: Record<string, Change>; gone: Set<string> } {
  const marks: Record<string, Change> = {}
  for (const id of r.added) marks[id] = 'added'
  for (const c of r.changed) marks[c.id] = 'changed'
  for (const x of r.removed) marks[x.id] = 'removed'
  const gone = new Set(r.removed.map((x) => x.id))
  if (show === 'after') return { tasks: r.tasks, marks, gone }
  if (show === 'before') return { tasks: old, marks, gone }
  const was = new Map(old.map((t) => [t.id, t]))
  const kept = r.tasks.map((t) => { const o = was.get(t.id); const lost = o ? o.needs.filter((n) => gone.has(n)) : []; return lost.length ? { ...t, needs: [...t.needs, ...lost] } : t })
  const out = [...kept, ...old.filter((t) => gone.has(t.id)).map((t) => ({ ...t, needs: t.needs.filter((n) => kept.some((k) => k.id === n) || gone.has(n)) }))]
  return { tasks: settle(out, 'drawn').map((t) => ({ ...t, state: (was.get(t.id) ?? r.tasks.find((x) => x.id === t.id))?.state ?? t.state })), marks, gone }
}

/** "1 min 20 s": how long something has been going. */
export function elapsed(since: string, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round((nowMs - Date.parse(since)) / 1000))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
}

// ── the history, with the paperwork folded ───────────────────────────────────
export type HistoryRow = { one: HistoryChange } | { papers: HistoryChange[] }
/** Neighbouring changes to the plan and notes become one row, so finished work stands out. A change taken back out, or an undo, is never folded. */
export function foldPapers(changes: readonly HistoryChange[]): HistoryRow[] {
  const out: HistoryRow[] = []
  for (const c of changes) {
    const quiet = c.kind === 'papers' && !c.undoneBy && !c.canUndo
    const last = out[out.length - 1]
    if (quiet && last && 'papers' in last) last.papers.push(c)
    else out.push(quiet ? { papers: [c] } : { one: c })
  }
  return out
}

// ── finished work on the home page: once, under its goal ─────────────────────
export interface WaitingGoal<G> { project: string; name: string; g: G }
/** Which finished errands belong to a goal that is shown, by goal row; the rest belong to no goal and stay where they were. */
export function claim<G extends { id: string; shape: { id: string; state: TaskState }[] }, E extends { id: string; project?: string; node?: string }>(rows: readonly WaitingGoal<G>[], reviews: readonly E[]): { under: Map<string, E[]>; loose: E[] } {
  const under = new Map<string, E[]>(), loose: E[] = []
  for (const e of reviews) {
    const row = e.node ? rows.find((r) => r.project === e.project && r.g.shape.some((s) => s.id === e.node)) : undefined
    if (!row) { loose.push(e); continue }
    const k = row.project + '\u0000' + row.g.id
    under.set(k, [...(under.get(k) ?? []), e])
  }
  return { under, loose }
}
