// A project's goals: each one a small living tree, and the place to name a new one.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, type Errand, type GoalDetail, type GoalGlance } from '../../api'
import type { WaitingGoal } from '../../goals/logic'
import { tick } from '../../phone'
import { go, linkProps } from '../../router'
import { Icon } from '../../sigils'
import { errText, isHubOwner, since, useHub } from '../../store'
import { Detail, LEVEL } from './Detail'
import { GoalView } from './Goal'
import { Sprig } from './Tree'
import './goals.css'

const NONE: GoalGlance[] = []
/** Glances the hub sent, made safe to draw. */
export const sound = (l: unknown): GoalGlance[] => (Array.isArray(l) ? l.filter((g) => g && typeof g.id === 'string').map((g) => ({ ...g, title: String(g.title ?? g.id), shape: Array.isArray(g.shape) ? g.shape.filter((s: { id?: unknown }) => s && typeof s.id === 'string').map((s: GoalGlance['shape'][number]) => ({ ...s, needs: Array.isArray(s.needs) ? s.needs : [] })) : [], done: g.done ?? 0, total: g.total ?? 0, yours: g.yours ?? 0, working: g.working ?? 0, toTry: g.toTry ?? 0, stuck: g.stuck ?? 0 })) : NONE)
export function useGoals(project: string): { list: GoalGlance[] | null; reload: () => void } {
  const [list, setList] = useState<GoalGlance[] | null>(null)
  const tickN = useHub((s) => (s.tick.goal ?? 0) + (s.tick.errand ?? 0) + (s.tick.plan ?? 0))
  const [bump, setBump] = useState(0)
  useEffect(() => { let live = true; api.goals(project).then((l) => live && setList(sound(l))).catch(() => live && setList((was) => was ?? NONE)); return () => { live = false } }, [project, tickN, bump])
  return { list, reload: useCallback(() => setBump((b) => b + 1), []) }
}

const RANK: Record<string, number> = { redraw: 0, question: 0, meaning: 0, draft: 0 }
const STAGE_RANK: Record<GoalGlance['stage'], number> = { going: 1, asking: 2, told: 2, drawing: 2, drawn: 2, resting: 3, done: 4 }
export const inOrder = (l: GoalGlance[]) => [...l].sort((a, b) => (a.asks ? RANK[a.asks] : STAGE_RANK[a.stage]) - (b.asks ? RANK[b.asks] : STAGE_RANK[b.stage]))
/** Where a goal stands, in one line. */
export function glanceLine(g: GoalGlance): string {
  if (g.asks === 'question') return 'It has a question for you'
  if (g.asks === 'meaning') return 'It said the goal back: read it and correct it'
  if (g.asks === 'draft') return 'A draft tree waits for your approval'
  if (g.asks === 'redraw') return 'The tree changed: look at old and new'
  if (g.stage === 'asking' || g.stage === 'told') return 'Miracle is thinking about it'
  if (g.stage === 'drawing') return 'The tree is being drawn'
  if (g.stage === 'done') return `Finished${g.doneAt ? ' ' + since(g.doneAt) : ''}`
  if (g.stage === 'resting') return g.total ? `Resting, ${g.done} of ${g.total} done` : 'Resting'
  if (g.toTry) return `${g.toTry} finished, for you to try`
  if (g.next) return `${g.next.who === 'you' ? 'Yours next' : 'Miracle next'}: ${g.next.title}`
  return `${g.done} of ${g.total} done`
}

export function GoalCard({ project, g, small }: { project: string; g: GoalGlance; small?: boolean }) {
  const needs = !!g.asks || g.toTry > 0 || g.stuck > 0 || (g.stage === 'going' && g.yours > 0)
  return (
    <a className={`gc plaque s-${g.stage} ${needs ? 'needs' : ''} ${small ? 'small' : ''}`} {...linkProps(`/labors/${project}/goals/${encodeURIComponent(g.id)}`)}>
      <Sprig shape={g.shape} stage={g.stage} width={small ? 76 : 108} height={small ? 50 : 70} />
      <span className="gc-text">
        <b data-own>{g.title}</b>
        <span className="gc-line" data-own>{glanceLine(g)}</span>
        {!small && g.total > 0 && (
          <span className="gc-tally">
            <span>{g.done} of {g.total}</span>
            {g.stage === 'going' && g.yours > 0 && <span className="m-you">{g.yours} yours</span>}
            {g.toTry > 0 && <span className="m-try">{g.toTry} to try</span>}
            {g.working > 0 && <span className="m-working">{g.working} under way</span>}
            {g.stuck > 0 && <span className="m-stuck">{g.stuck} stuck</span>}
          </span>
        )}
      </span>
    </a>
  )
}

export function NewGoal({ project, first }: { project: string; first?: boolean }) {
  const [words, setWords] = useState('')
  const [detail, setDetail] = useState<GoalDetail>('even')
  const [sending, setSending] = useState(false)
  const begin = async (e: React.FormEvent) => {
    e.preventDefault()
    const w = words.trim(); if (!w || sending) return
    setSending(true); tick(14)
    try { const g = await api.nameGoal(project, w, detail); setWords(''); go(`/labors/${project}/goals/${encodeURIComponent(g.id)}`) } catch (err) { useHub.getState().toast(errText(err), 'error') } finally { setSending(false) }
  }
  return (
    <form className={`gn ${first ? 'first' : ''}`} onSubmit={begin}>
      <label htmlFor={`gn-${project}`}>{first ? 'What do you want from this project?' : 'Name another goal'}</label>
      <div className="gn-row"><input id={`gn-${project}`} value={words} autoComplete="off" enterKeyHint="go" placeholder="One sentence: “Get the Mustang running again”" onChange={(e) => setWords(e.target.value)} /><button className="primary" disabled={!words.trim() || sending}>{sending ? 'Beginning…' : 'Begin'}</button></div>
      <Detail value={detail} onChange={setDetail} label="How far to break the goal down" note={(d) => LEVEL[d].asks} />
      <small>Miracle asks a few short questions, says the goal back, then draws it as a tree of tasks. Nothing starts until you approve.</small>
    </form>
  )
}

export function GoalsRoom({ project, name, goal, can, owner }: { project: string; name: string; goal?: string; can: boolean; owner: boolean }) {
  const { list } = useGoals(project)
  if (goal) return <GoalView key={goal} project={project} name={name} goalId={goal} can={can} owner={owner} />
  const all = inOrder(list ?? NONE)
  const open = all.filter((g) => g.stage !== 'done' && g.stage !== 'resting'), rest = all.filter((g) => g.stage === 'resting'), done = all.filter((g) => g.stage === 'done')
  return (
    <div className="gr">
      {can && <NewGoal project={project} first={list !== null && !all.length} />}
      {open.length > 0 && <div className="gr-grid">{open.map((g) => <GoalCard key={g.id} project={project} g={g} />)}</div>}
      {rest.length > 0 && <><h2 className="rule"><span>Resting</span><small>older plans, and goals you paused: nothing in them starts by itself</small></h2><div className="gr-grid">{rest.map((g) => <GoalCard key={g.id} project={project} g={g} />)}</div></>}
      {done.length > 0 && <><h2 className="rule"><span>Finished</span></h2><div className="gr-grid">{done.map((g) => <GoalCard key={g.id} project={project} g={g} />)}</div></>}
      {list !== null && !all.length && !can && <p className="dim">This project has no goals yet.</p>}
    </div>
  )
}

/** A project's goals on its first page: the ones that are alive, small. */
export function HomeGoals({ project, can }: { project: string; can: boolean }) {
  const { list } = useGoals(project)
  if (list === null) return null
  const all = inOrder(list), live = all.filter((g) => g.stage !== 'done' && g.stage !== 'resting'), other = all.length - live.length
  const to = `/labors/${project}/goals`
  return (
    <section className="gh">
      <h2 className="rule"><span>Goals</span>{all.length > 0 && <a className="chip" {...linkProps(to)}>all {all.length}</a>}</h2>
      {live.length > 0 && <div className="gr-grid">{live.slice(0, 4).map((g) => <GoalCard key={g.id} project={project} g={g} />)}</div>}
      {!live.length && all.length > 0 && <div className="gr-grid">{all.slice(0, 2).map((g) => <GoalCard key={g.id} project={project} g={g} />)}</div>}
      {(live.length > 4 || (live.length > 0 && other > 0)) && <a className="hb-more" {...linkProps(to)}>{live.length > 4 ? `${live.length - 4} more under way` : ''}{live.length > 4 && other > 0 ? ', ' : ''}{other > 0 ? `${other} resting or finished` : ''}</a>}
      {can && <NewGoal project={project} first={!all.length} />}
      {!can && !all.length && <p className="dim">No goals yet.</p>}
    </section>
  )
}

// ── on the home page: the goals that wait for you, one line each ─────────────
/** Goals with a question, a draft, a changed tree or finished work to try, most pressing first. */
export function useWaitingGoals(): WaitingGoal<GoalGlance>[] {
  const projects = useHub((s) => s.projects)
  return useMemo(() => {
    const out: WaitingGoal<GoalGlance>[] = []
    for (const p of Array.isArray(projects) ? projects : []) for (const g of sound(p.trees)) if (g.asks || (g.stage === 'going' && (g.toTry > 0 || g.stuck > 0))) out.push({ project: p.id, name: p.name, g })
    return out.sort((a, b) => Number(b.g.toTry > 0) - Number(a.g.toTry > 0)).slice(0, 6)
  }, [projects])
}
/** One quiet line each, and nothing at all when none waits. Finished work to try sits under its goal, with Keep and Send back: the one place it shows on Home. */
export function GoalsAsking({ rows, reviews }: { rows: WaitingGoal<GoalGlance>[]; reviews: Map<string, Errand[]> }) {
  const owner = isHubOwner(useHub((s) => s.me))
  if (!rows.length) return null
  return (
    <section className="ga" aria-label="Goals that wait for you">
      <h3 className="ga-h">Goals that wait for you</h3>
      <ul>
        {rows.map(({ project, name, g }) => {
          const to = `/labors/${project}/goals/${encodeURIComponent(g.id)}`, mine = reviews.get(project + '\u0000' + g.id) ?? []
          return (
            <li key={project + g.id}>
              <a className={`ga-row ${g.asks ? 'asks' : g.stuck ? 'stuck' : 'try'}`} {...linkProps(to)}>
                <Sprig shape={g.shape} stage={g.stage} width={54} height={36} />
                <span><b data-own>{g.title}</b><small>{g.stuck && !g.asks && !g.toTry ? `${g.stuck} stuck` : glanceLine(g)} <i data-own>· {name}</i></small></span>
                <Icon name="next" size={14} />
              </a>
              {mine.length > 0 && <ul className="ga-try">{mine.map((e) => <TryLine key={e.id} e={e} to={`${to}?task=${encodeURIComponent(e.node ?? '')}`} owner={owner} />)}</ul>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
/** A finished task on Home: open it to try it, keep it, or send it back with a reason. */
function TryLine({ e, to, owner }: { e: Errand; to: string; owner: boolean }) {
  const [back, setBack] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useHub.getState().toast
  const keep = async () => { setBusy(true); tick(18); try { await api.errandAct(e.id, 'approve'); toast('Kept. It is in the project’s history, where it can be undone.'); useHub.getState().refresh('altar') } catch (err) { toast(errText(err), 'error') } finally { setBusy(false) } }
  const send = async () => { const why = back?.trim(); if (!why) return; setBusy(true); try { await api.errandReject(e.id, why); toast('Sent back with your reason.'); setBack(null); useHub.getState().refresh('altar') } catch (err) { toast(errText(err), 'error') } finally { setBusy(false) } }
  return (
    <li className="ga-tryline m-try" data-waits={`review:${e.id}`}>
      <span className="gt-seal" aria-hidden><Icon name="eye" size={12} /></span>
      <a className="ga-what" {...linkProps(to)}><b data-own>{e.title}</b><small>Finished. Open it to try it{e.seal ? ` · ${e.seal.filesChanged} ${e.seal.filesChanged === 1 ? 'file' : 'files'} changed` : ''}</small></a>
      {owner && back === null && <span className="ga-acts"><button type="button" className="primary" disabled={busy} onClick={() => void keep()}><Icon name="check" size={13} /> Keep</button><button type="button" disabled={busy} onClick={() => setBack('')}>Send back</button></span>}
      {owner && back !== null && (
        <form className="ga-back" onSubmit={(ev) => { ev.preventDefault(); void send() }}>
          <input autoFocus value={back} placeholder="What is wrong with it?" aria-label="What is wrong with it?" onChange={(ev) => setBack(ev.target.value)} onKeyDown={(ev) => { if (ev.key === 'Escape') setBack(null) }} />
          <button className="primary" disabled={busy || !back.trim()}>Send it back</button><button type="button" className="ghost" onClick={() => setBack(null)}>Not now</button>
        </form>
      )}
    </li>
  )
}
