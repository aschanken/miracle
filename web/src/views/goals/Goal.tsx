// One goal, from its first sentence to its record. The page follows the goal's stage:
//   asking, told     the interview: one question at a time, then the goal said back for you to correct
//   drawing          the tree is being drawn; you can leave
//   drawn            a draft: change anything, then approve and begin
//   going, resting   the tree at work, what is ready now beside it, a task opened in the same place
//   done             the tree whole, and the short record
// A changed tree (you told Miracle what you found) is shown with the old one until you take it or leave it.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type Goal, type GoalDetail, type GoalMeaning, type GoalQuestion, type GoalTask } from '../../api'
import { GOAL, layout } from '../../goals/layout'
import { local, settle, MARK_ICON, markOf, now, stateLine, together, type Change } from '../../goals/logic'
import { Md } from '../../md'
import { Sheet } from '../../mobile'
import { tick, usePhone } from '../../phone'
import { back, go, linkProps, setQuery, useQuery } from '../../router'
import { Icon } from '../../sigils'
import { errText, since, useHub } from '../../store'
import { Menu, Rewrite } from '../home/bits'
import { Detail, finer, LEVEL, Twig, STOPS, useAim } from './Detail'
import { TaskPanel, Weave, type Run } from './TaskPanel'
import { Sprig, Tree, type TreeEdit } from './Tree'
import './goals.css'

const STAGE: Record<Goal['stage'], string> = { asking: 'Being asked about', told: 'Said back to you', drawing: 'Being drawn', drawn: 'A draft', going: 'Going', resting: 'Resting', done: 'Finished' }
/** What the hub sent, made safe to draw: a goal from an older or a half-written file still has every list. */
function whole(g: Goal): Goal {
  const list = <X,>(v: X[] | undefined): X[] => (Array.isArray(v) ? v : [])
  const tasks = list(g.tasks).filter((t) => t && typeof t.id === 'string').map((t) => ({ ...t, title: String(t.title ?? t.id), kind: t.kind ?? 'code', who: t.who ?? 'miracle', state: t.state ?? 'waiting', why: t.why ?? '', needs: list(t.needs), feeds: list(t.feeds), steps: list(t.steps) }))
  const m = g.meaning && typeof g.meaning === 'object' ? { says: String(g.meaning.says ?? ''), done: list(g.meaning.done), limits: list(g.meaning.limits), leave: list(g.meaning.leave) } : undefined
  const r = g.redraw && Array.isArray(g.redraw.tasks) ? { ...g.redraw, tasks: whole({ ...g, redraw: undefined, tasks: g.redraw.tasks }).tasks, added: list(g.redraw.added), removed: list(g.redraw.removed), changed: list(g.redraw.changed) } : undefined
  return { ...g, detail: STOPS.includes(g.detail) ? g.detail : 'even', title: String(g.title ?? g.words ?? 'A goal'), words: String(g.words ?? g.title ?? ''), interview: list(g.interview), tasks, meaning: m, redraw: r, ask: g.ask && typeof g.ask.text === 'string' ? { ...g.ask, options: list(g.ask.options) } : undefined }
}

export function GoalView({ project, name, goalId, can, owner }: { project: string; name: string; goalId: string; can: boolean; owner: boolean }) {
  const [goal, setGoal] = useState<Goal | null>(null)
  const [gone, setGone] = useState<string | null>(null)
  const tickN = useHub((s) => (s.tick.goal ?? 0) + (s.tick.errand ?? 0) + (s.tick.plan ?? 0) + (s.tick.history ?? 0))
  const stamp = useRef(0)
  const load = useCallback(async () => {
    const mine = ++stamp.current
    try { const g = await api.goal(project, goalId); if (stamp.current === mine) { setGoal(whole(g)); setGone(null) } } catch (e) { if (stamp.current === mine && !goalRef.current) setGone(errText(e)) }
  }, [project, goalId])
  const goalRef = useRef<Goal | null>(null); goalRef.current = goal
  useEffect(() => { void load() }, [load, tickN])
  // a step on a local model can take minutes and the page may have missed the word that it ended
  const busy = goal?.busy?.what
  useEffect(() => { if (!busy) return; const t = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 4000); return () => clearInterval(t) }, [busy, load])
  /** The request leaves first and the picture answers at once; the hub's reply then corrects it. */
  const run: Run = useCallback(async (call, guess, ok) => {
    const mine = ++stamp.current
    if (guess && goalRef.current) setGoal(guess(goalRef.current))
    try {
      const r = await call() as Goal | undefined
      if (stamp.current === mine) { if (r && Array.isArray((r as Goal).tasks) && (r as Goal).stage) setGoal(whole(r as Goal)); else void load() }
      if (ok) useHub.getState().toast(ok)
      return true
    } catch (e) { useHub.getState().toast(errText(e), 'error'); void load(); return false }
  }, [load])

  // the level a tree is being cut to. It is forgotten once the cut is there, and kept while trouble stands so it can be tried again
  const [aimed, setAim] = useAim(`${project}/${goalId}`)
  const aim = aimed ?? goal?.recut
  const settled = !!goal && !goal.busy && !goal.trouble
  useEffect(() => { if (settled && aimed) setAim(undefined) }, [settled, aimed]) // eslint-disable-line react-hooks/exhaustive-deps
  const setDetail = (d: GoalDetail) => {
    const g = goalRef.current; if (!g) return
    const since = new Date().toISOString()
    if (g.stage === 'asking' || g.stage === 'told') return void run(() => api.goalDo(project, goalId, 'detail', { detail: d }), (x) => ({ ...x, detail: d }))
    if (g.stage === 'drawing') return void run(() => api.goalDo(project, goalId, 'detail', { detail: d }), (x) => ({ ...x, detail: d, trouble: undefined, busy: { what: 'drawing', since } }))
    // on a tree: the same level again takes back a cut that is waiting or under way
    const same = d === g.detail
    setAim(same ? undefined : d)
    void run(() => api.goalDo(project, goalId, 'detail', { detail: d }), (x) => (same ? { ...x, redraw: undefined, trouble: undefined, busy: undefined } : { ...x, redraw: undefined, trouble: undefined, busy: { what: 'redrawing', since } }), same ? 'The tree stays as it is.' : undefined).then((ok) => { if (!ok) setAim(undefined) })
  }
  const again = () => void run(() => api.goalDo(project, goalId, 'again'), (x) => ({ ...x, trouble: undefined, busy: { what: 'redrawing', since: new Date().toISOString() } })).then((ok) => { if (!ok) setAim(undefined) })

  const picked = useQuery('task')
  const pick = useCallback((id: string | null) => { if (id === (new URLSearchParams(location.search).get('task'))) return; setQuery('task', id, !!id && !!new URLSearchParams(location.search).get('task')) }, [])
  // Escape closes the open task, unless something is being typed or a sheet or dialog has the keys
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key !== 'Escape' || e.defaultPrevented || !new URLSearchParams(location.search).get('task')) return; const el = e.target as HTMLElement | null; if (el?.closest('input, textarea, select, [role="dialog"], [role="menu"], .sheet')) return; pick(null) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [pick])
  const phone = usePhone()
  const [wave, setWave] = useState(0)
  // the tree grows when a draft arrives, and when a draft is first opened
  const [grow, setGrow] = useState(0)
  const stageWas = useRef<string | null>(null)
  const stageNow = goal?.stage ?? null
  useEffect(() => { const was = stageWas.current; stageWas.current = stageNow; if (stageNow === 'drawn' && was !== 'drawn' && goalRef.current?.tasks.length) setGrow((n) => n + 1) }, [stageNow])
  const [putting, setPutting] = useState(false)
  const [show, setShow] = useState<'before' | 'both' | 'after'>('both')
  const [telling, setTelling] = useState(false)
  const [treeOpen, setTreeOpen] = useState(false)
  // on a phone, in the whole tree: the first touch picks a task (its knot and + appear), the second opens it
  const [touched, setTouched] = useState<string | null>(null)

  const edit: TreeEdit | null = useMemo(() => {
    if (!goal || !can || goal.redraw || !['drawn', 'going', 'resting'].includes(goal.stage)) return null
    const p = project, g = goalId
    return {
      add: (b) => void run(() => api.addTask(p, g, b), (x) => local.add(x, b)),
      rename: (id, title) => void run(() => api.patchTask(p, g, id, { title }), (x) => local.patch(x, id, { title })),
      link: (lower, upper, on) => {
        const cur = goalRef.current!
        if (upper === GOAL) { void run(() => api.patchTask(p, g, lower, { feeds: [] }), (x) => ({ ...x, tasks: settle(x.tasks.map((t) => (t.needs.includes(lower) ? { ...t, needs: t.needs.filter((n) => n !== lower) } : t)), x.stage) })); return }
        const u = cur.tasks.find((t) => t.id === upper); if (!u) return
        const needs = on ? [...new Set([...u.needs, lower])] : u.needs.filter((n) => n !== lower)
        void run(() => api.patchTask(p, g, upper, { needs }), (x) => local.patch(x, upper, { needs }))
      },
      remove: (id) => {
        const cur = goalRef.current!, t = cur.tasks.find((x) => x.id === id); if (!t) return
        if (new URLSearchParams(location.search).get('task') === id) setQuery('task', null, true)
        void run(() => api.removeTask(p, g, id), (x) => local.remove(x, id)).then((ok) => {
          if (ok) useHub.getState().toast(`Taken out: ${t.title}`, 'info', { label: 'Undo', run: () => { const b = { title: t.title, kind: t.kind, why: t.why, needs: t.needs, feeds: t.feeds, steps: t.steps.filter((s) => !s.node).map((s) => s.text), guess: t.guess }; void run(() => api.addTask(p, g, b), (x) => local.add(x, b)) } })
        })
      },
    }
  }, [goal?.stage, !!goal?.redraw, can, project, goalId, run]) // eslint-disable-line react-hooks/exhaustive-deps

  if (gone) return <div className="gl"><div className="empty"><h3>That goal is not here.</h3><p data-own>{gone}</p><div className="acts"><button className="primary" onClick={() => go(`/labors/${project}/goals`, true)}>All goals of {name}</button></div></div></div>
  if (!goal) return <div className="gl gl-loading" aria-busy="true" />
  const stage = goal.stage
  const task = picked ? goal.tasks.find((t) => t.id === picked) ?? goal.redraw?.tasks.find((t) => t.id === picked) : undefined
  const act = (what: 'approve' | 'rest' | 'draw' | 'enough' | 'back', guess?: (g: Goal) => Goal, ok?: string) => run(() => api.goalDo(project, goalId, what), guess, ok)
  const approve = () => { tick(20); setWave((n) => n + 1); void act('approve', (g) => ({ ...g, stage: 'going', old: undefined, tasks: g.tasks })) }
  const remove = () => { setPutting(false); void api.removeGoal(project, goalId).then(() => { useHub.getState().toast('Put away.'); go(`/labors/${project}/goals`, true) }).catch((e) => useHub.getState().toast(errText(e), 'error')) }
  const treeStage = stage === 'drawn' || stage === 'going' || stage === 'resting' || stage === 'done'
  const n = now(goal)
  const redraw = goal.redraw && !goal.busy ? goal.redraw : undefined
  const diff = redraw ? together(goal.tasks, redraw, show) : null

  const top = (
    <header className="gl-top">
      <a className="gl-back" {...linkProps(`/labors/${project}/goals`)} onClick={(e) => { e.preventDefault(); back(`/labors/${project}/goals`) }}><Icon name="back" size={15} /> <span>Goals of <span data-own>{name}</span></span></a>
      <span className={`gl-stage s-${stage}`}>{goal.old && stage === 'resting' ? 'An older plan' : STAGE[stage]}</span>
      <span className="spacer" />
      {can && treeStage && <Menu label="More to do with this goal" items={[
        stage === 'going' && { label: 'Rest it: nothing new starts', icon: 'moon', run: () => void act('rest', (g) => ({ ...g, stage: 'resting' })) },
        stage === 'drawn' && { label: 'Draw it again from scratch', icon: 'undo', run: () => void act('draw', (g) => ({ ...g, stage: 'drawing', tasks: [], busy: { what: 'drawing', since: new Date().toISOString() } })) },
        { label: 'The project’s history', icon: 'undo', run: () => go(`/labors/${project}/history`) },
        { label: 'Put this goal away', icon: 'archive', run: () => setPutting(true) },
      ]} />}
    </header>
  )
  if (!treeStage) return (
    <div className="gl">
      {top}
      {stage === 'drawing'
        ? <Drawing goal={goal} can={can} onDetail={setDetail} onAgain={() => void act('draw')} onBack={() => void act('back')} />
        : <Interview goal={goal} can={can} run={run} project={project} onDetail={setDetail} />}
    </div>
  )

  const twoTaps = phone && !!edit && !diff
  const tree = (fill?: boolean) => (
    <Tree title={goal.title} stage={stage} tasks={diff ? diff.tasks : goal.tasks} picked={twoTaps ? touched : picked} onPick={twoTaps ? (id) => { if (id && id === touched) pick(id); else setTouched(id) } : pick} edit={diff ? null : edit} marks={diff?.marks} wave={wave} grow={diff ? 0 : grow} fill={fill}
      onTitle={can && !diff ? (title) => void run(() => api.renameGoal(project, goalId, title), (g) => ({ ...g, title })) : undefined} />
  )
  const panel = task && <TaskPanel key={task.id} goal={goal} task={task} can={can && !redraw} owner={owner} run={run} edit={edit} onPick={pick} onClose={phone ? undefined : () => pick(null)} />
  const cutting = goal.busy?.what === 'redrawing'
  // where the thumb stands when that is not where the goal is: being cut to, or cut and waiting
  const toward = aim && aim !== goal.detail && (cutting || goal.trouble) ? aim : redraw?.detail && redraw.detail !== goal.detail ? redraw.detail : undefined
  const inUse = stage === 'going' || stage === 'resting'
  const level = can && stage !== 'done' && (!goal.redraw || goal.redraw.detail) && (
    <Detail words="bubble" value={goal.detail} toward={toward} busy={cutting && !!toward} disabled={cutting && !toward} onChange={setDetail}
      note={(d) => (d === goal.detail ? (toward ? (cutting ? 'Let go here to stop and keep the tree as it is.' : 'Let go here to keep the tree as it is.') : 'The tree is cut like this now.') : !inUse ? 'The draft is drawn again like this.' : redraw?.detail === d ? 'This cut is waiting for your word.' : 'You see old and new together before anything changes. Finished tasks stay.')} />
  )
  const recut = cutting && (
    <div className="gl-bar-text"><Weave since={goal.busy!.since}><b>{toward ? (finer(goal.detail, toward) ? 'Cutting it into smaller steps' : 'Joining it into bigger pieces') : 'Redrawing the tree'}</b> <span className="dim">{toward ? `On its way to “${LEVEL[toward].name}”. ` : ''}{inUse ? 'You can go on working. Old and new will be shown together, and finished tasks stay.' : 'The draft changes in place.'}</span></Weave></div>
  )
  const bar = (
    <div className={`gl-bar s-${stage} ${redraw ? 'has-redraw' : ''}`}>
      {redraw ? (
        <>
          <div className="gl-bar-text"><b>{redraw.detail ? (finer(goal.detail, redraw.detail) ? 'Here it is in smaller steps.' : 'Here it is in bigger pieces.') : 'The tree changed.'}</b> <span>Old and new are drawn together: what is new, what was taken out, what changed. Finished tasks stay.</span></div>
          <div className="gl-seg" role="radiogroup" aria-label="Which tree to show">{(['before', 'both', 'after'] as const).map((s) => <button key={s} type="button" role="radio" aria-checked={show === s} className={show === s ? 'on' : ''} onClick={() => setShow(s)}>{s === 'before' ? 'Before' : s === 'both' ? 'Both' : 'After'}</button>)}</div>
          {level}
        </>
      ) : stage === 'drawn' ? (
        <>
          {recut || <div className="gl-bar-text"><b>This is a draft.</b> <span>Add, remove, reword or join tasks right on the tree. Nothing starts until you approve.</span></div>}
          {level}
          {can && <button type="button" className="primary gl-approve" disabled={!goal.tasks.length || cutting} onClick={approve}><Icon name="check" size={16} /> Approve and begin</button>}
        </>
      ) : stage === 'resting' ? (
        <>
          {recut || <div className="gl-bar-text"><b>{goal.old ? 'This is an older plan.' : 'Resting.'}</b> <span>{goal.old ? 'It was written before goals were trees, so it is drawn as one. Nothing in it starts by itself. Say the word and Miracle does its own tasks one after another, and yours show on Home. You can rest it again at any time.' : 'Nothing new starts by itself. What is under way finishes.'}</span></div>}
          {level}
          {can && <button type="button" className="primary gl-approve" onClick={approve}><Icon name="play" size={15} /> {goal.old ? 'Let Miracle work through it' : 'Carry on'}</button>}
        </>
      ) : stage === 'done' ? (
        <div className="gl-bar-text"><b>Finished{goal.doneAt ? ` ${since(goal.doneAt)}` : ''}.</b> <span>Every task is done. The record is beside the tree.</span></div>
      ) : (
        <>
          <div className="gl-counts">
            {cutting ? recut : <>
              <Count n={n.yours.length} mark="you" word={n.yours.length === 1 ? 'is yours now' : 'are yours now'} onClick={() => pick(n.yours[0].id)} />
              <Count n={n.toTry.length} mark="try" word="to try" onClick={() => pick(n.toTry[0].id)} />
              <Count n={n.working.length} mark="working" word="Miracle is on" onClick={() => pick(n.working[0].id)} />
              <Count n={n.stuck.length} mark="stuck" word="stuck" onClick={() => pick(n.stuck[0].id)} />
              {!n.yours.length && !n.toTry.length && !n.working.length && !n.stuck.length && <span className="dim">{n.next.length ? 'Miracle takes the next task shortly.' : 'Everything left is waiting or a guess. Tell Miracle what you found, or change the tree.'}</span>}
            </>}
          </div>
          {level}
          {can && !goal.busy && <button type="button" className={telling ? 'on' : ''} aria-expanded={telling} onClick={() => setTelling((o) => !o)}><Icon name="voice" size={15} /> Tell Miracle what you found</button>}
        </>
      )}
    </div>
  )
  const side = redraw ? <RedrawSide goal={goal} can={can} run={run} onPick={pick} /> : panel ?? (
    <div className="gl-aside">
      {stage === 'done' && goal.record && <section className="gl-record"><h3><Icon name="seal" size={16} /> The record</h3><div data-own><Md src={goal.record} /></div></section>}
      {stage === 'going' && <NowList goal={goal} onPick={pick} />}
      {goal.meaning && <MeaningCard m={goal.meaning} open={stage === 'drawn' || (stage === 'done' && !goal.record)} />}
      {stage !== 'going' && stage !== 'done' && !goal.meaning && <p className="dim gl-tip">Pick a task to open it.</p>}
    </div>
  )
  return (
    <div className={`gl gl-tree s-${stage}`}>
      {top}
      {putting && (
        <div className="gl-put" role="alertdialog" aria-labelledby="gl-put-h">
          <div><b id="gl-put-h">Put “<span data-own>{goal.title}</span>” away?</b><p>Its tasks leave the project. Finished work stays in the history.</p></div>
          <div className="tp-acts"><button type="button" className="danger" autoFocus onClick={remove} onKeyDown={(e) => { if (e.key === 'Escape') setPutting(false) }}><Icon name="archive" size={14} /> Put it away</button><button type="button" className="ghost" onClick={() => setPutting(false)}>Leave it here</button></div>
        </div>
      )}
      {goal.trouble && !goal.busy && (aim && stage !== 'done'
        ? <Trouble text={goal.trouble} title={`The tree could not be cut to “${LEVEL[aim].name}”`}>{can && <><button type="button" className="primary" onClick={again}><Icon name="undo" size={14} /> Try again</button>{stage === 'going' && <button type="button" onClick={() => setTelling(true)}>Say it another way</button>}<small>The tree is as it was.</small></>}</Trouble>
        : stage === 'drawn'
        ? <Trouble text={goal.trouble} title="The tree could not be drawn">{can && <><button type="button" className="primary" onClick={() => void act('draw', (g) => ({ ...g, stage: 'drawing', trouble: undefined, tasks: [], busy: { what: 'drawing', since: new Date().toISOString() } }))}><Icon name="undo" size={14} /> Draw it again</button><small>Or build it by hand: reword the task below, and add more with the + on it.</small></>}</Trouble>
        : <Trouble text={goal.trouble}>{can && stage === 'going' && <button type="button" onClick={() => setTelling(true)}>Say it another way</button>}</Trouble>)}
      {bar}
      {telling && stage === 'going' && !goal.busy && <Tell onClose={() => setTelling(false)} onSend={(text) => { setTelling(false); void run(() => api.goalDo(project, goalId, 'tell', { text }), (g) => ({ ...g, trouble: undefined, busy: { what: 'redrawing', since: new Date().toISOString() } })) }} />}
      {phone ? (
        <div className="gl-phone">
          {redraw ? <>{side}<div className="gl-phone-tree">{tree(true)}</div></> : <>
            {stage === 'going' ? <NowList goal={goal} onPick={pick} /> : stage === 'done' && goal.record ? <section className="gl-record"><h3><Icon name="seal" size={16} /> The record</h3><div data-own><Md src={goal.record} /></div></section> : null}
            <button type="button" className="gl-open-tree" onClick={() => setTreeOpen(true)}>
              <Sprig shape={goal.tasks} stage={stage} width={92} height={60} /><span><b>The whole tree</b><small>{goal.done} of {goal.total} done{edit ? '. Change it here too.' : ''}</small></span><Icon name="next" size={18} />
            </button>
            {(stage === 'drawn' || stage === 'resting') && <ol className="gl-flat">{goal.tasks.map((t) => <li key={t.id}><TaskRow t={t} goal={goal} onPick={pick} /></li>)}</ol>}
            {goal.meaning && <MeaningCard m={goal.meaning} open={false} />}
          </>}
          {treeOpen && <Sheet tall className="gl-tree-sheet" title={<span data-own>{goal.title}</span>} onClose={() => { setTreeOpen(false); setTouched(null) }}>{tree(true)}{twoTaps && <p className="gl-touch-how">{touched ? 'Touch it again to open it. Drag the knot on top of it onto another task to join them.' : 'Touch a task to pick it.'}</p>}</Sheet>}
          {task && !redraw && <Sheet tall className="gl-task-sheet" onClose={() => pick(null)}>{panel}</Sheet>}
        </div>
      ) : (
        <div className="gl-cols">
          <div className="gl-main">{tree()}</div>
          <aside className="gl-side" aria-label={task ? 'The open task' : 'Beside the tree'}>{side}</aside>
        </div>
      )}
    </div>
  )
}

const Count = ({ n, mark, word, onClick }: { n: number; mark: string; word: string; onClick: () => void }) => (n ? <button type="button" className={`gl-count m-${mark}`} onClick={onClick}><span className="gt-seal" aria-hidden><Icon name={MARK_ICON[mark as keyof typeof MARK_ICON]} size={11} className={mark === 'working' ? 'spin' : ''} /></span><b>{n}</b> <span data-own>{word}</span></button> : null)

function Trouble({ text, title, children }: { text: string; title?: string; children?: ReactNode }) {
  return <div className="gl-trouble" role="alert"><Icon name="x" size={16} /><div><b>{title ?? 'Something went wrong'}</b><p data-own>{text}</p>{children && <div className="tp-acts">{children}</div>}</div></div>
}

function TaskRow({ t, goal, onPick }: { t: GoalTask; goal: Goal; onPick: (id: string) => void }) {
  const by = useMemo(() => new Map(goal.tasks.map((x) => [x.id, x])), [goal.tasks])
  const m = markOf(t)
  return (
    <button type="button" className={`gl-row m-${m} ${t.guess ? 'guess' : ''}`} onClick={() => onPick(t.id)}>
      <span className="gt-seal" aria-hidden><Icon name={MARK_ICON[m]} size={14} className={m === 'working' ? 'spin' : ''} /></span>
      <span className="gl-row-text"><b data-own>{t.title}</b><small data-own>{stateLine(t, by)}</small></span>
      <Icon name="next" size={14} />
    </button>
  )
}

/** What can be acted on now. On a phone this is the goal's front page. */
function NowList({ goal, onPick }: { goal: Goal; onPick: (id: string) => void }) {
  const n = now(goal)
  const groups: [string, GoalTask[]][] = [['Yours now', n.yours], ['Finished, for you to try', n.toTry], ['Stuck', n.stuck], ['Miracle is on', n.working], ['Next for Miracle', n.next.slice(0, 2)]]
  const any = groups.some(([, l]) => l.length)
  return (
    <section className="gl-now" aria-label="What is ready now">
      {groups.map(([title, list]) => list.length > 0 && <div key={title}><h3>{title}</h3><ul>{list.map((t) => <li key={t.id}><TaskRow t={t} goal={goal} onPick={onPick} /></li>)}</ul></div>)}
      {!any && <p className="dim gl-tip">Nothing can be done right now: what is left waits on something, or is still a guess.</p>}
    </section>
  )
}

function MeaningCard({ m, open }: { m: GoalMeaning; open: boolean }) {
  return (
    <details className="gl-means" open={open}>
      <summary>What this goal means</summary>
      <p data-own>{m.says}</p>
      {m.done.length > 0 && <><h4>Done when</h4><ul>{m.done.map((x, i) => <li key={i} data-own>{x}</li>)}</ul></>}
      {m.limits.length > 0 && <><h4>Within these limits</h4><ul>{m.limits.map((x, i) => <li key={i} data-own>{x}</li>)}</ul></>}
      {m.leave.length > 0 && <><h4>Left alone</h4><ul>{m.leave.map((x, i) => <li key={i} data-own>{x}</li>)}</ul></>}
    </details>
  )
}

function Tell({ onSend, onClose }: { onSend: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState('')
  return (
    <form className="gl-tell" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSend(text.trim()) }}>
      <label htmlFor="gl-tell">What did you find, or what has changed?</label>
      <textarea id="gl-tell" autoFocus rows={3} value={text} placeholder="The fuel that came out was brown. · I would rather not install that. · The test showed two cylinders are low." onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) onSend(text.trim()); if (e.key === 'Escape') onClose() }} />
      <div className="tp-acts"><button className="primary" disabled={!text.trim()}>Redraw the tree</button><button type="button" className="ghost" onClick={onClose}>Not now</button><small>Miracle redraws the tree and shows you old and new together before anything changes.</small></div>
    </form>
  )
}

// ── a changed tree waiting for your word ─────────────────────────────────────
function RedrawSide({ goal, can, run, onPick }: { goal: Goal; can: boolean; run: Run; onPick: (id: string) => void }) {
  const r = goal.redraw!
  const title = (id: string) => r.tasks.find((t) => t.id === id)?.title ?? goal.tasks.find((t) => t.id === id)?.title ?? id
  const answer = (accept: boolean) => { tick(accept ? 18 : 8); void run(() => api.goalDo(goal.project, goal.id, 'redraw', { accept }), (g) => ({ ...g, redraw: undefined, tasks: accept ? r.tasks : g.tasks, detail: accept && r.detail ? r.detail : g.detail }), accept ? 'The new tree is in use.' : 'The tree stays as it was.') }
  const line = (id: string, kind: Change, extra?: string) => <li key={kind + id} className={`x-${kind}`}><button type="button" onClick={() => onPick(id)}><i aria-hidden>{kind === 'added' ? '+' : kind === 'removed' ? '−' : '~'}</i><span><b data-own>{title(id)}</b>{extra && <small>{extra}</small>}</span></button></li>
  return (
    <section className="gl-redraw" aria-label="What changed in the tree">
      {r.detail
        ? <div className="gv-moved"><small>{finer(goal.detail, r.detail) ? 'You asked for more detail' : 'You asked for less detail'}</small><div><span><Twig t={STOPS.indexOf(goal.detail)} width={50} height={32} /> {LEVEL[goal.detail].name}</span><Icon name="next" size={15} /><span className="to"><Twig t={STOPS.indexOf(r.detail)} width={50} height={32} /> {LEVEL[r.detail].name}</span></div></div>
        : <blockquote><small>You said</small><p data-own>{r.because}</p></blockquote>}
      <div className="gl-says"><small>Miracle</small><p data-own>{r.says}</p></div>
      <ul className="gl-changes">
        {r.added.map((id) => line(id, 'added', 'new'))}
        {r.removed.map((x) => line(x.id, 'removed', 'taken out'))}
        {r.changed.map((c) => line(c.id, 'changed', c.what.join(', ')))}
      </ul>
      {!r.added.length && !r.removed.length && !r.changed.length && <p className="dim">Nothing in the tree is different.</p>}
      {can && <div className="tp-acts gl-redraw-acts"><button type="button" className="primary gl-keep" onClick={() => answer(true)}><Icon name="check" size={15} /> Use the new tree</button><button type="button" onClick={() => answer(false)}>Keep the old one</button></div>}
    </section>
  )
}

// ── the interview ────────────────────────────────────────────────────────────
function Interview({ goal, can, run, project, onDetail }: { goal: Goal; can: boolean; run: Run; project: string; onDetail: (d: GoalDetail) => void }) {
  const g = goal.id
  const q = goal.ask
  const busy = goal.busy
  const sinceNow = () => ({ what: 'asking' as const, since: new Date().toISOString() })
  const answer = (text: string) => { const a = text.trim(); if (!a || !q) return; tick(12); void run(() => api.goalDo(project, g, 'answer', { question: q.id, answer: a }), (x) => ({ ...x, ask: undefined, busy: sinceNow(), interview: [...x.interview, { question: q.text, answer: a, at: new Date().toISOString() }], left: x.left ? x.left - 1 : x.left })) }
  const skip = () => { if (!q) return; void run(() => api.goalDo(project, g, 'answer', { question: q.id, skip: true }), (x) => ({ ...x, ask: undefined, busy: sinceNow(), interview: [...x.interview, { question: q.text, answer: '', skipped: true, at: new Date().toISOString() }] })) }
  const goBack = () => void run(() => api.goalDo(project, g, 'back'), (x) => ({ ...x, stage: 'asking', meaning: undefined, busy: undefined, ask: undefined, interview: x.interview.slice(0, -1) }))
  const again = () => void run(() => api.goalDo(project, g, 'again'), (x) => ({ ...x, trouble: undefined, busy: sinceNow() }))
  const enough = () => { tick(16); void run(() => api.goalDo(project, g, 'enough'), (x) => ({ ...x, ask: undefined, busy: { what: 'meaning', since: new Date().toISOString() } })) }
  const draw = () => { tick(20); void run(() => api.goalDo(project, g, 'draw'), (x) => ({ ...x, stage: 'drawing', busy: { what: 'drawing', since: new Date().toISOString() } })) }
  const told = goal.stage === 'told' && goal.meaning && !busy
  const answered = goal.interview.length
  return (
    <div className={`gi ${told ? 'told' : ''}`}>
      <div className="gi-main">
        <p className="gi-goal"><small>The goal</small><span data-own>{goal.words || goal.title}</span></p>
        {goal.trouble && !busy && <Trouble text={goal.trouble}>{can && <><button type="button" className="primary" onClick={again}>Try again</button>{answered > 0 && <button type="button" onClick={goBack}>Back to the last question</button>}<button type="button" onClick={enough}>Go on with what you have</button></>}</Trouble>}
        {told ? <Meaning goal={goal} can={can} run={run} project={project} onDraw={draw} onBack={goBack} />
          : busy ? (
            <div className="gi-card gi-busy" role="status" aria-live="polite">
              <Weave since={busy.since}><b>{busy.what === 'meaning' ? 'Putting the goal into its own words' : answered ? 'Thinking about your answer' : 'Reading what the project already has'}</b></Weave>
              <p>{busy.what === 'meaning' ? 'It writes the goal back in a few plain sentences for you to correct.' : 'It only asks what it cannot find out by itself.'} On your own model this can take from a few seconds to a couple of minutes.</p>
              <p className="gi-leave"><Icon name="out" size={14} /> You can leave. It carries on, and Home shows it the moment it needs you.</p>
            </div>
          ) : q ? <Question key={q.id + answered} q={q} n={answered + 1} left={goal.left} can={can} onAnswer={answer} />
          : !goal.trouble && <div className="gi-card gi-busy"><p>No question is waiting.</p></div>}
        {!told && can && (
          <div className="gi-foot">
            <button type="button" className="ghost" disabled={!answered || !!busy} onClick={goBack}><Icon name="back" size={14} /> Back</button>
            <button type="button" className="ghost" disabled={!q || !!busy} onClick={skip}>Skip this one</button>
            <span className="spacer" />
            <button type="button" className="gi-enough" disabled={busy?.what === 'meaning'} onClick={enough} title="Stop asking and go on with what you have said so far">That’s enough, draw it</button>
          </div>
        )}
        {can && (
          <div className="gi-detail">
            <small>How far to break it down</small>
            <Detail value={goal.detail} onChange={onDetail} label="How far to break the goal down" note={(d) => (told ? 'The tree is drawn like this.' : `${LEVEL[d].asks} The tree is drawn like this.`)} />
          </div>
        )}
      </div>
      <Shape goal={goal} />
    </div>
  )
}

function Question({ q, n, left, can, onAnswer }: { q: GoalQuestion; n: number; left?: number; can: boolean; onAnswer: (a: string) => void }) {
  const [own, setOwn] = useState('')
  const [many, setMany] = useState<string[]>([])
  const send = () => { const parts = [...many, own.trim()].filter(Boolean); if (parts.length) onAnswer(parts.join(', ')) }
  return (
    <form className="gi-card gi-q" onSubmit={(e) => { e.preventDefault(); send() }}>
      <small className="gi-n">Question {n}{typeof left === 'number' && left > 0 ? `, about ${left} more` : typeof left === 'number' ? ', probably the last' : ''}</small>
      <h2 data-own tabIndex={-1} ref={(el) => { if (el && !matchMedia('(max-width: 860px)').matches && document.activeElement === document.body) el.focus() }}>{q.text}</h2>
      {q.why && <p className="gi-why" data-own>{q.why}</p>}
      {q.options.length > 0 && (
        <ul className={`gl-opts ${q.many ? 'many' : ''}`} role={q.many ? 'group' : undefined} aria-label={q.many ? 'Pick any that fit' : undefined}>
          {q.options.map((o, i) => {
            const on = many.includes(o.label)
            return (
              <li key={o.label} style={{ ['--i' as string]: i }}>
                {q.many
                  ? <button type="button" role="checkbox" aria-checked={on} className={on ? 'on' : ''} disabled={!can} onClick={() => { tick(6); setMany((l) => (on ? l.filter((x) => x !== o.label) : [...l, o.label])) }}><i className="gl-box" aria-hidden>{on && <Icon name="check" size={12} />}</i><span><b data-own>{o.label}</b>{o.hint && <small data-own>{o.hint}</small>}</span></button>
                  : <button type="button" disabled={!can} onClick={() => onAnswer(o.label)}><span><b data-own>{o.label}</b>{o.hint && <small data-own>{o.hint}</small>}</span><Icon name="next" size={15} /></button>}
              </li>
            )
          })}
        </ul>
      )}
      {q.many && <p className="gi-many">Pick any that fit, then press Answer.</p>}
      {can && <div className="gl-own"><input value={own} placeholder={q.options.length ? (q.many ? 'Add something of your own' : 'Or say it in your own words') : 'Your answer'} aria-label="Your own answer" enterKeyHint="send" onChange={(e) => setOwn(e.target.value)} /><button className="primary" disabled={!own.trim() && !many.length}>Answer</button></div>}
    </form>
  )
}

/** The goal said back, to correct: every line can be reworded, dropped or added to. */
function Meaning({ goal, can, run, project, onDraw, onBack }: { goal: Goal; can: boolean; run: Run; project: string; onDraw: () => void; onBack: () => void }) {
  const m = goal.meaning!
  const save = (next: GoalMeaning) => void run(() => api.goalMeaning(project, goal.id, next), (x) => ({ ...x, meaning: next }))
  const list = (key: 'done' | 'limits' | 'leave', title: string, hint: string, add: string) => (
    <section className="gm-list">
      <h3>{title}<small>{hint}</small></h3>
      <ul>
        {m[key].map((x, i) => <li key={x + i}><Rewrite value={x} can={can} label={`Reword: ${x}`} onSave={(v) => save({ ...m, [key]: v ? m[key].map((y, j) => (j === i ? v : y)) : m[key].filter((_, j) => j !== i) })} />{can && <button type="button" className="ghost icon-btn" aria-label={`Drop: ${x}`} title="Drop this line" onClick={() => save({ ...m, [key]: m[key].filter((_, j) => j !== i) })}><Icon name="x" size={11} /></button>}</li>)}
      </ul>
      {can && <AddLine placeholder={add} onAdd={(v) => save({ ...m, [key]: [...m[key], v] })} />}
    </section>
  )
  return (
    <div className="gi-card gm">
      <small className="gi-n">This is what I understood. Correct anything that is off.</small>
      <p className="gm-says"><Rewrite area value={m.says} can={can} label="Reword what the goal means" onSave={(v) => { if (v) save({ ...m, says: v }) }} /></p>
      <div className="gm-lists">
        {list('done', 'Done when', 'how you will know', 'Another sign that it is done')}
        {list('limits', 'Within these limits', 'what it must respect', 'Another limit')}
        {list('leave', 'Leave alone', 'what not to touch', 'Something else to leave alone')}
      </div>
      {can && <div className="gi-foot"><button type="button" className="ghost" onClick={onBack}><Icon name="back" size={14} /> Ask me more</button><span className="spacer" /><button type="button" className="primary gl-approve" onClick={onDraw}>Yes, draw the tree</button></div>}
    </div>
  )
}
function AddLine({ placeholder, onAdd }: { placeholder: string; onAdd: (v: string) => void }) {
  const [v, setV] = useState('')
  return <form className="tp-addstep" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV('') } }}><Icon name="plus" size={13} /><input value={v} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setV(e.target.value)} /></form>
}

/** The goal taking shape: a thread hung from the goal, with a knot for each answer and faint ones for what is still to ask. */
function Shape({ goal }: { goal: Goal }) {
  const left = goal.stage === 'told' ? 0 : Math.min(6, goal.left ?? 0)
  const turns = goal.interview
  const [open, setOpen] = useState(false)
  return (
    <aside className={`gi-shape ${open ? 'open' : ''}`} aria-label="What you have said so far">
      <button type="button" className="gi-shape-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b>Taking shape</b>
        <span className="gi-dots" aria-hidden>{turns.map((t, i) => <i key={i} className={t.skipped ? 'skip' : 'on'} />)}{goal.stage !== 'told' && <i className="cur" />}{Array.from({ length: Math.max(0, left - 1) }, (_, i) => <i key={'l' + i} />)}</span>
        <small>{turns.length} answered{left > 0 ? `, about ${left} to go` : ''}</small>
      </button>
      <ol className="gi-rope">
        <li className="top"><i aria-hidden /><div><small>You want</small><p data-own>{goal.words || goal.title}</p></div></li>
        {turns.map((t, i) => <li key={i} className={t.skipped ? 'skip' : 'on'}><i aria-hidden /><div><small data-own>{t.question}</small><p data-own>{t.skipped ? 'skipped' : t.answer}</p></div></li>)}
        {goal.stage !== 'told' && <li className="cur"><i aria-hidden /><div><small data-own>{goal.ask?.text ?? (goal.busy ? 'thinking…' : '')}</small></div></li>}
        {Array.from({ length: Math.max(0, left - 1) }, (_, i) => <li key={'l' + i} className="later"><i aria-hidden /></li>)}
        {goal.stage === 'told' && <li className="end"><i aria-hidden /><div><small>Next</small><p>the tree</p></div></li>}
      </ol>
    </aside>
  )
}

// ── the tree being drawn ─────────────────────────────────────────────────────
const GHOST = [{ id: 'a', needs: [] }, { id: 'b', needs: [] }, { id: 'c', needs: ['a', 'b'] }, { id: 'd', needs: ['b'] }, { id: 'e', needs: ['c'] }, { id: 'f', needs: ['c', 'd'] }, { id: 'g', needs: ['e', 'f'] }]
function Drawing({ goal, can, onDetail, onAgain, onBack }: { goal: Goal; can: boolean; onDetail: (d: GoalDetail) => void; onAgain: () => void; onBack: () => void }) {
  const lay = useMemo(() => layout(GHOST, { w: 132, h: 36, gapX: 22, gapY: 30, goalW: 210, goalH: 44, wrap: 5 }), [])
  const order = useMemo(() => [...lay.nodes].sort((a, b) => b.y - a.y || a.x - b.x), [lay])
  return (
    <div className="gd">
      <svg className={`gd-ghost ${goal.busy ? 'live' : ''}`} viewBox={`-6 -6 ${lay.width + 12} ${lay.height + 12}`} role="img" aria-label="A tree being drawn">
        {lay.links.map((l) => <path key={l.from + l.to} d={l.d} pathLength={1} style={{ animationDelay: `${(order.findIndex((n) => n.id === l.from) * 0.55 + 0.3).toFixed(2)}s` }} />)}
        {order.map((n, i) => <rect key={n.id} x={n.x} y={n.y} width={n.w} height={n.h} rx="5" style={{ animationDelay: `${(i * 0.55).toFixed(2)}s` }} />)}
        <rect className="g" x={lay.goal.x} y={lay.goal.y} width={lay.goal.w} height={lay.goal.h} rx="7" />
        <text x={lay.goal.x + lay.goal.w / 2} y={lay.goal.y + lay.goal.h / 2 + 4} textAnchor="middle" data-own>{goal.title.length > 30 ? goal.title.slice(0, 28) + '…' : goal.title}</text>
      </svg>
      {goal.trouble && !goal.busy ? <Trouble text={goal.trouble}>{can && <><button type="button" className="primary" onClick={onAgain}>Draw it again</button><button type="button" onClick={onBack}>Back to the questions</button></>}</Trouble> : (
        <div className="gd-words" role="status" aria-live="polite">
          <Weave since={goal.busy?.since}><b>Drawing the tree</b></Weave>
          <p>It breaks the goal into tasks, works out which hang on which, and marks what is still a guess. On your own model this can take a couple of minutes.</p>
          <p className="gi-leave"><Icon name="out" size={14} /> You can leave. The draft will be here and on Home when it is ready, and nothing starts before you approve it.</p>
          {can && <div className="gi-detail"><small>How far to break it down</small><Detail value={goal.detail} onChange={onDetail} label="How far to break the goal down" note={() => 'Moving this starts the drawing again.'} /></div>}
        </div>
      )}
    </div>
  )
}
