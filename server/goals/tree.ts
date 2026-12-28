// The shape of a goal: what hangs on what, what can be done now, and what a changed tree changes. Pure, so it is tested alone.
import type { GoalRedraw, GoalStep, GoalTask, PlanNode, TaskKind, TaskState } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import type { DraftTask } from './file.ts'

export const whoOf = (k: TaskKind): GoalTask['who'] => (k === 'hands' || k === 'think' ? 'you' : 'miracle')
export const laneOf = (k: TaskKind): PlanNode['lane'] => (k === 'code' ? 'agent' : k === 'look' ? 'research' : 'you')
export const kindOf = (n: Pick<PlanNode, 'kind' | 'lane'>): TaskKind => n.kind ?? (n.lane === 'you' ? 'hands' : n.lane === 'research' ? 'look' : 'code')

type Linked = { id: string; needs: string[] }
/** The tasks of a loop, or undefined when every task can be reached. */
export function loopIn(tasks: Linked[]): string[] | undefined {
  const by = new Map(tasks.map((t) => [t.id, t]))
  const mark = new Map<string, 1 | 2>()
  const path: string[] = []
  const walk = (id: string): string[] | undefined => {
    if (mark.get(id) === 2) return undefined
    if (mark.get(id) === 1) return path.slice(path.indexOf(id))
    mark.set(id, 1); path.push(id)
    for (const n of by.get(id)?.needs ?? []) if (by.has(n)) { const l = walk(n); if (l) return l }
    path.pop(); mark.set(id, 2)
    return undefined
  }
  for (const t of tasks) { const l = walk(t.id); if (l) return l }
  return undefined
}
/** Every needed task exists, none needs itself, and nothing goes round in a circle. */
export function checkLinks(tasks: (Linked & { title: string })[]): void {
  const by = new Map(tasks.map((t) => [t.id, t]))
  for (const t of tasks) for (const n of t.needs) if (!by.has(n)) throw new ToolError(`There is no task ${n} in this goal.`, 400)
  const loop = loopIn(tasks)
  if (loop) throw new ToolError(`That would go round in a circle: ${loop.map((id) => `“${by.get(id)!.title}”`).join(' needs ')} needs “${by.get(loop[0])!.title}”.`, 409)
}
/** Drop a link that another path already says: if C needs B and B needs A, C need not name A. */
export function thin<T extends Linked>(tasks: T[]): T[] {
  const by = new Map(tasks.map((t) => [t.id, t]))
  const below = new Map<string, Set<string>>()
  const all = (id: string): Set<string> => {
    const had = below.get(id)
    if (had) return had
    const s = new Set<string>()
    below.set(id, s)
    for (const n of by.get(id)?.needs ?? []) { s.add(n); for (const m of all(n)) s.add(m) }
    return s
  }
  return tasks.map((t) => ({ ...t, needs: t.needs.filter((n) => !t.needs.some((o) => o !== n && all(o).has(n))) }))
}
/** Take a task out: what it needed now feeds what it fed. */
export const without = <T extends Linked>(tasks: T[], id: string): T[] => {
  const gone = tasks.find((t) => t.id === id)
  return tasks.filter((t) => t.id !== id).map((t) => (t.needs.includes(id) ? { ...t, needs: [...new Set([...t.needs.filter((n) => n !== id), ...(gone?.needs ?? [])])] } : t))
}

const CHECK = /^\s*[-*]\s+\[([ xX])\]\s+(.*?)\s*$/
/** A task's body: its steps, and whatever else is written under them. */
export function splitBody(body: string): { steps: { text: string; done: boolean }[]; rest: string } {
  const steps: { text: string; done: boolean }[] = [], rest: string[] = []
  let fence = false
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = fence ? null : CHECK.exec(line)
    if (m) steps.push({ text: m[2], done: m[1] !== ' ' })
    else rest.push(line)
  }
  return { steps, rest: rest.join('\n').trim() }
}
/** Write a body from steps; a step whose words did not change keeps its tick. */
export function joinBody(steps: string[], rest: string, was: { text: string; done: boolean }[] = []): string {
  const left = [...was]
  const lines = steps.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((text) => {
    const i = left.findIndex((w) => w.text === text)
    const done = i >= 0 && left.splice(i, 1)[0].done
    return `- [${done ? 'x' : ' '}] ${text}`
  })
  return [lines.join('\n'), rest.trim()].filter(Boolean).join('\n\n') + (lines.length || rest.trim() ? '\n' : '')
}

/** Work out feeds, and whether each task can be done now, waits, or is still a guess. States set by work under way are kept. */
export function settle(tasks: GoalTask[], today = ''): GoalTask[] {
  const by = new Map(tasks.map((t) => [t.id, t]))
  for (const t of tasks) { t.needs = t.needs.filter((n) => by.has(n) && n !== t.id); t.feeds = [] }
  for (const t of tasks) for (const n of t.needs) by.get(n)!.feeds.push(t.id)
  for (const t of tasks) {
    if (t.state === 'done' || t.state === 'working' || t.state === 'try' || t.state === 'stuck') continue
    const open = t.needs.every((n) => by.get(n)!.state === 'done')
    const held = Boolean(t.waitingOn) && !(t.checkBack && today && t.checkBack <= today)
    t.state = t.guess ? 'guess' : open && !held ? 'ready' : 'waiting'
  }
  return tasks
}

export const fromDraft = (d: DraftTask): GoalTask => ({
  id: d.id, title: d.title, kind: d.kind, who: whoOf(d.kind), state: 'waiting', needs: [...d.needs], feeds: [], why: d.why,
  steps: d.steps.map((text, i): GoalStep => ({ id: String(i), text, state: 'todo' })),
  ...pick(d, ['guess', 'size', 'doneWhen', 'question', 'options', 'body', 'due', 'waitingOn', 'checkBack', 'cost', 'spent', 'hours', 'hoursDone']),
})
function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {}
  for (const k of keys) if (o[k] !== undefined && o[k] !== '' && o[k] !== false) out[k] = o[k]
  return out
}
export const toDraft = (t: GoalTask, lookIn?: DraftTask['lookIn']): DraftTask => ({
  id: t.id, title: t.title, kind: t.kind, why: t.why, needs: [...t.needs], steps: t.steps.map((s) => s.text),
  ...pick(t, ['guess', 'size', 'doneWhen', 'question', 'options', 'body', 'due', 'waitingOn', 'checkBack', 'cost', 'spent', 'hours', 'hoursDone']), ...(lookIn ? { lookIn } : {}),
})

const SAY: [keyof DraftTask, string][] = [['title', 'its name'], ['kind', 'what kind of task it is'], ['why', 'what is true when it is done'], ['steps', 'its steps'], ['needs', 'what it hangs on'], ['guess', 'it is no longer a guess'], ['question', 'the question'], ['options', 'the choices'], ['doneWhen', 'how it is checked']]
/** What a new tree changes, in words. */
export function compare(old: DraftTask[], next: DraftTask[]): Pick<GoalRedraw, 'added' | 'removed' | 'changed'> {
  const was = new Map(old.map((t) => [t.id, t])), now = new Set(next.map((t) => t.id))
  const flat = (v: unknown) => JSON.stringify(Array.isArray(v) ? (v.every((x) => typeof x === 'string') ? v : v) : v || '')
  const changed: GoalRedraw['changed'] = []
  for (const t of next) {
    const o = was.get(t.id)
    if (!o) continue
    const what = SAY.filter(([k]) => (k === 'needs' ? flat([...o.needs].sort()) !== flat([...t.needs].sort()) : flat(o[k]) !== flat(t[k]))).map(([k, s]) => (k === 'guess' && t.guess ? 'it is a guess now' : s))
    if (what.length) changed.push({ id: t.id, what })
  }
  return { added: next.filter((t) => !was.has(t.id)).map((t) => t.id), removed: old.filter((t) => !now.has(t.id)).map((t) => ({ id: t.id, title: t.title })), changed }
}
export const nextTaskId = (goal: string, taken: Iterable<string>): string => {
  let max = 0
  for (const id of taken) { const m = id.startsWith(`${goal}.`) && /^(\d+)/.exec(id.slice(goal.length + 1)); if (m) max = Math.max(max, Number(m[1])) }
  return `${goal}.${max + 1}`
}

export const DONEISH: TaskState[] = ['done', 'working', 'try']
