// What the pages of a project's home share: the code as it stands, its to-do list and what is kept at hand.
// Each is held once for a project, so moving between its pages shows the last answer at once and refreshes behind it.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type CodeMap, type CodeView, type FeatureState, type FoundWork, type MapFeature, type ProjectDetail, type ResourceView, type TodoView } from '../../api'
import { attempt, useHub } from '../../store'

const kept = new Map<string, unknown>()

/** Load something and keep the last answer for the next page that asks. `tick` and coming back to the window load it again. */
function useKept<T>(key: string, load: () => Promise<T>, tick: number, on = true): [T | undefined, (v: T | ((was: T | undefined) => T | undefined)) => void, () => Promise<void>, string | undefined] {
  const [value, setValue] = useState<T | undefined>(() => kept.get(key) as T | undefined)
  const [error, setError] = useState<string>()
  const alive = useRef(true)
  const turn = useRef(0)
  const again = useCallback(async () => {
    const mine = ++turn.current
    try { const v = await load(); if (mine !== turn.current) return; kept.set(key, v); if (alive.current) { setValue(v); setError(undefined) } } catch (e) { if (alive.current && mine === turn.current) setError(e instanceof Error ? e.message : String(e)) }
  }, [key])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { if (on) void again() }, [again, tick, on])
  useEffect(() => {
    if (!on) return
    const back = () => { if (document.visibilityState === 'visible') void again() }
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back)
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [again, on])
  const put = useCallback((v: T | ((was: T | undefined) => T | undefined)) => {
    turn.current++ // an answer that was already on its way is older than this
    setValue((was) => { const next = typeof v === 'function' ? (v as (w: T | undefined) => T | undefined)(was) : v; if (next !== undefined) kept.set(key, next); return next })
  }, [key])
  return [value, put, again, error]
}

// ── the code ────────────────────────────────────────────────────────────────
export interface Code {
  view?: CodeView
  error?: string
  again: () => Promise<void>
  /** Run a change to the map; the reply is the whole map. */
  change: (fn: () => Promise<CodeMap>, ok?: string) => Promise<boolean>
  put: (v: CodeView | ((was: CodeView | undefined) => CodeView | undefined)) => void
  reading: boolean
}
export const hasCode = (p: ProjectDetail) => p.repo !== false && !(p.kept && !p.repo)

export function useCode(p: { id: string } | null, on: boolean): Code {
  const id = p?.id ?? ''
  const tick = useHub((s) => (s.tick.code ?? 0) + (s.tick.project ?? 0) + (s.tick.errand ?? 0))
  const [view, put, again, error] = useKept<CodeView>(`code:${id}`, () => api.code(id), tick, on && !!id)
  const reading = view?.reading.state === 'reading'
  const checking = view?.check?.state === 'running'
  // A reading says nothing between its parts, so look again while it runs; the map fills in as it goes.
  useEffect(() => {
    if (!reading && !checking) return
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void again() }, 2500)
    return () => window.clearInterval(t)
  }, [reading, checking, again])
  const change = useCallback(async (fn: () => Promise<CodeMap>, ok?: string) => {
    const map = await attempt(fn, ok)
    if (map) put((v) => (v ? { ...v, map } : v))
    return !!map
  }, [put])
  return { view, error, again, change, put, reading }
}

// ── the to-do list ──────────────────────────────────────────────────────────
export interface Todos { view?: TodoView; /** the reply to every write is the whole list */ run: (fn: () => Promise<TodoView>, ok?: string) => Promise<boolean>; put: (f: (v: TodoView) => TodoView) => void; again: () => Promise<void> }
export function useTodos(id: string): Todos {
  const tick = useHub((s) => (s.tick.todo ?? 0) + (s.tick.project ?? 0))
  const [view, put, again] = useKept<TodoView>(`todos:${id}`, () => api.todos(id), tick)
  const run = useCallback(async (fn: () => Promise<TodoView>, ok?: string) => {
    const v = await attempt(fn, ok)
    if (v) put(v); else void again() // the words moved under us: show the list as it is
    return !!v
  }, [put, again])
  return { view, run, put: (f) => put((v) => (v ? f(v) : v)), again }
}

// ── what is kept at hand, and what lies loose in the repository ─────────────
export function useResources(id: string): { view?: ResourceView; again: () => Promise<void> } {
  const tick = useHub((s) => (s.tick.resource ?? 0) + (s.tick.project ?? 0))
  const [view, , again] = useKept<ResourceView>(`resources:${id}`, () => api.resources(id), tick)
  return { view, again }
}
export function useFound(id: string, on: boolean, stamp = ''): { list?: FoundWork[]; again: () => Promise<void> } {
  const tick = useHub((s) => s.tick.code ?? 0)
  const [list, , again] = useKept<FoundWork[]>(`found:${id}`, () => api.found(id), tick, on)
  const was = useRef(stamp)
  useEffect(() => { if (on && was.current !== stamp) { was.current = stamp; void again() } }, [stamp, on, again])
  return { list, again }
}

// ── words for states ────────────────────────────────────────────────────────
/** The six things that can be said of a feature, in the order they are shown. `built` is as far as reading can go. */
export const STATES: { id: FeatureState; label: string; hint: string }[] = [
  { id: 'works', label: 'Works', hint: 'You, or a check that ran, say it works' },
  { id: 'built', label: 'Built', hint: 'The code is there. Nobody has said whether it works' },
  { id: 'partly', label: 'Partly there', hint: 'Some of it is missing' },
  { id: 'broken', label: 'Broken', hint: 'You, or a check that ran, say it does not work' },
  { id: 'planned', label: 'Planned', hint: 'Wanted, not started' },
  { id: 'unsure', label: 'Not sure', hint: 'The code did not tell' },
]
export const stateOf = (s: FeatureState) => STATES.find((x) => x.id === s)!
export const tally = (features: MapFeature[]): Record<FeatureState, number> => {
  const n: Record<FeatureState, number> = { works: 0, built: 0, partly: 0, broken: 0, planned: 0, unsure: 0 }
  for (const f of features) n[f.state]++
  return n
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`
/** A path as people say it: the home folder is ~. */
export const tilde = (p: string) => p.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~')

/** The page a git remote has on the web, for the hosts that have one: git@github.com:a/b.git is github.com/a/b. */
export function webOf(url?: string): string | undefined {
  const m = url && (/^(?:https?|ssh):\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(url) ?? /^[\w.-]+@([\w.-]+):(.+?)(?:\.git)?\/?$/.exec(url))
  return m && /(github|gitlab|bitbucket|codeberg|sr\.ht)/.test(m[1]) ? `https://${m[1]}/${m[2]}` : undefined
}
