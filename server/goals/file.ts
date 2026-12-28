// `.project/goals/<goal>.yaml`: what was said about a goal, where it stands, and any tree that waits for approval.
// The approved tree itself is the plan (`.project/plan/<goal>.md` and its children), so nothing is written twice.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'
import type { GoalDetail, GoalMeaning, GoalQuestion, GoalStage, GoalTurn, TaskKind } from '../../shared/types.ts'
import { assertSafeId, projectDir, safeJoin, writeFileAtomic } from '../ladder/paths.ts'

export interface DraftTask {
  id: string
  title: string
  kind: TaskKind
  why: string
  needs: string[]
  steps: string[]
  guess?: boolean
  size?: 's' | 'm' | 'l'
  doneWhen?: string
  question?: string
  options?: { label: string; why?: string }[]
  lookIn?: 'project' | 'world'
  body?: string
  due?: string
  waitingOn?: string
  checkBack?: string
  cost?: number
  spent?: number
  hours?: number
  hoursDone?: number
}
export interface GoalFile {
  id: string
  title: string
  words: string
  stage: GoalStage
  createdAt: string
  /** whose goal it is: their notes are read for it, and nobody else's */
  by?: string
  approvedAt?: string
  doneAt?: string
  interview: (GoalTurn & { ask?: GoalQuestion })[]
  ask?: GoalQuestion
  left?: number
  detail?: GoalDetail
  meaning?: GoalMeaning
  draft?: DraftTask[]
  redraw?: { because: string; says: string; tasks: DraftTask[]; at: string; detail?: GoalDetail }
  /** the guesses already looked at again, so a refused redraw is not offered twice */
  looked?: string[]
  /** what the person told it last, kept until a redraw comes of it */
  told?: string
  /** the level of detail the tree is being cut to, kept until that is done */
  recut?: GoalDetail
  trouble?: string
  record?: string
}

const STAGES = new Set<GoalStage>(['asking', 'told', 'drawing', 'drawn', 'going', 'resting', 'done'])
const DETAILS = new Set<GoalDetail>(['broad', 'even', 'fine'])
export const asDetail = (v: unknown): GoalDetail | undefined => (DETAILS.has(v as GoalDetail) ? v as GoalDetail : undefined)
const seen = new Map<string, { at: number; size: number; goal: GoalFile }>()
const dirOf = (path: string) => join(projectDir(path), 'goals')
export const fileOf = (path: string, goal: string) => safeJoin(dirOf(path), `${assertSafeId(goal, 'goal id')}.yaml`)

export function readGoal(path: string, id: string): GoalFile | undefined {
  const file = fileOf(path, id)
  let st
  try { st = statSync(file) } catch { return undefined }
  const had = seen.get(file)
  if (had && had.at === st.mtimeMs && had.size === st.size) return structuredClone(had.goal)
  let o: any
  // ids like 7.10 are quoted when written; a hand-edited file may hold them bare, so numbers are read as text
  try { o = YAML.parse(readFileSync(file, 'utf8'), { schema: 'failsafe' }) } catch { return undefined }
  if (!o || typeof o !== 'object') return undefined
  const goal = tidy(o, id)
  seen.set(file, { at: st.mtimeMs, size: st.size, goal })
  return structuredClone(goal)
}
const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const num = (v: unknown) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : undefined }
const yes = (v: unknown) => v === true || v === 'true'
function tidy(o: any, id: string): GoalFile {
  const task = (t: any): DraftTask => ({
    ...t, id: String(t?.id ?? ''), title: String(t?.title ?? ''), kind: t?.kind ?? 'hands', why: String(t?.why ?? ''), needs: list(t?.needs).map(String), steps: list(t?.steps).map(String),
    guess: yes(t?.guess) || undefined, cost: num(t?.cost), spent: num(t?.spent), hours: num(t?.hours), hoursDone: num(t?.hoursDone),
  })
  const ask = (a: any): GoalQuestion | undefined => (a?.text ? { id: String(a.id), text: String(a.text), ...(a.why ? { why: String(a.why) } : {}), options: list(a.options), ...(yes(a.many) ? { many: true } : {}) } : undefined)
  const { draft, redraw, meaning, looked, left, ...rest } = o
  return {
    ...rest, id, title: String(o.title ?? id), words: String(o.words ?? o.title ?? ''), createdAt: String(o.createdAt ?? ''), stage: STAGES.has(o.stage) ? o.stage : 'resting',
    interview: list(o.interview).map((t) => ({ ...t, question: String(t.question ?? ''), answer: String(t.answer ?? ''), skipped: yes(t.skipped) || undefined, ask: ask(t.ask) })),
    ask: ask(o.ask), left: num(left), detail: asDetail(o.detail), recut: asDetail(o.recut), looked: list(looked).map(String),
    ...(meaning ? { meaning: { says: String(meaning.says ?? ''), done: list(meaning.done).map(String), limits: list(meaning.limits).map(String), leave: list(meaning.leave).map(String) } } : {}),
    ...(draft ? { draft: list(draft).map(task) } : {}),
    ...(redraw ? { redraw: { because: String(redraw.because ?? ''), says: String(redraw.says ?? ''), at: String(redraw.at ?? ''), tasks: list(redraw.tasks).map(task), detail: asDetail(redraw.detail) } } : {}),
  }
}
export function writeGoal(path: string, g: GoalFile): void {
  mkdirSync(dirOf(path), { recursive: true })
  const file = fileOf(path, g.id)
  // through JSON, so what is not set is left out
  writeFileAtomic(file, YAML.stringify(JSON.parse(JSON.stringify(g)), { lineWidth: 0 }))
  seen.delete(file)
}
export function goalIds(path: string): string[] {
  if (!existsSync(dirOf(path))) return []
  return readdirSync(dirOf(path)).filter((f) => /^[\w.-]+\.yaml$/.test(f)).map((f) => f.slice(0, -'.yaml'.length))
}

export function readFindings(path: string, task: string): { text: string; sources: { title: string; url?: string }[]; at: string } | undefined {
  try {
    const raw = readFileSync(safeJoin(projectDir(path), 'findings', `${assertSafeId(task, 'task id')}.md`), 'utf8')
    const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw)
    const fm = m ? YAML.parse(m[1]) ?? {} : {}
    return { text: (m ? raw.slice(m[0].length) : raw).trim(), at: String(fm.at ?? ''), sources: list(fm.sources).map((s) => ({ title: String(s?.title ?? s), ...(s?.url ? { url: String(s.url) } : {}) })) }
  } catch { return undefined }
}
export function writeFindings(path: string, task: string, f: { text: string; sources: { title: string; url?: string }[]; at: string }): void {
  const file = safeJoin(projectDir(path), 'findings', `${assertSafeId(task, 'task id')}.md`)
  mkdirSync(join(projectDir(path), 'findings'), { recursive: true })
  writeFileAtomic(file, `---\n${YAML.stringify({ at: f.at, sources: f.sources }).trimEnd()}\n---\n${f.text.trim()}\n`)
}
