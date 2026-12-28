// The Ladder: a project's plan as something you climb.
//   Frieze   the whole ascent at a glance, foot to summit; the eye at the top fills as musts are verified
//   Camp     what is waiting on you, the next rung an agent could take, and three lenses
//   Stave    the rungs between two rails, in flights; a rung opens where it hangs, with its contract and its life
//   Loom     the specs beside it: hover a rung and its threads run to the musts it delivers
//   Senior   docked underneath, so asking never costs you your place
// A project opens on its Home (home/Home.tsx): where it is, where it is going, and what is at hand. The plan is one tab
// away, and a project with a repository has its code there too.
import { KeepNote, KeepWork, keptWord } from './KeepWork'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { api, type Artifact, type CircuitInfo, type CircuitRun, type CodeGlance, type Dispensation, type Errand, type ErrandDetail, type FeatureState, type NoteSummary, type Petition, type PlanGaps, type PlanNode, type Project, type ProjectDetail, type Spec, type SpecDelta, type SpecOp, type WorkerInfo, type WrittenSpec } from '../api'
import { cast, strike, unravel } from '../aether'
import { Word } from '../gloss'
import { briefFor, build, MARK, pitch, sketch, type Mark, type Model, type Row } from '../ladder'
import { Md } from '../md'
import { usePrefs } from '../prefs'
import { go, linkProps, usePath, useQuery } from '../router'
import { Empty, PageHead, State } from '../shell'
import { HoldSeal, Icon, Ophan, Rubric } from '../sigils'
import { plain } from '../skin'
import { toll } from '../sound'
import { ago, attempt, isHubOwner, since, useHub } from '../store'
import { ArtifactCards, ArtifactViewer, BlockingPetition, Diff, ErrandRows, group, Line, noteIsOf, Related, SealCard } from './parts'
import { Conversation } from './Voice'
import { Costs } from './Costs'
import { NewProject, ProjectFiles, ProjectParts, StepFacts, StepWorld, TrackBar } from './World'
import { ConductorModal, ForumModal } from './TalentUI'
import { Peek } from './home/bits'
import { BringCode } from './home/BringCode'
import { ProjectCodeMap } from './home/CodeMap'
import { CodePlans, LooseEnds, Repository } from './home/CodeRooms'
import { hasCode, STATES, stateOf, tilde, useCode, useTodos, webOf } from './home/data'
import { Pip } from './home/GroundPlan'
import { ProjectHome } from './home/Home'
import { ProjectResources } from './home/Resources'
import { ProjectTodo } from './home/Todo'
import { glanceLine, GoalsRoom, inOrder, sound } from './goals/GoalsRoom'
import { ProjectHistoryRoom } from './goals/History'
import { Sprig } from './goals/Tree'

// A project's page holds everything that is the project's. Rooms that belong together share one tab, and the second row
// names them: [tab, label, what it is in plain words].
type Room = [string, string, string]
const ROOMS: { id: string; label: string; code?: boolean; rooms: Room[] }[] = [
  { id: 'home', label: 'Home', rooms: [['home', 'Home', 'Where it is, where it is going, and what is at hand']] },
  { id: 'goals', label: 'Goals', rooms: [['goals', 'Goals', 'What this project is for: each goal a tree of tasks'], ['ladder', 'All steps', 'Every step of the plan as one long list, with the specs beside it'], ['specs', 'Specs', 'What must be true, line by line'], ['brief', 'Brief', 'What this project is for, in its own words']] },
  { id: 'todo', label: 'To-do', rooms: [['todo', 'To-do', 'Now, next and someday']] },
  { id: 'code', label: 'Code', code: true, rooms: [['code', 'Map', 'What the code is made of, and how far each piece is'], ['loose', 'Loose ends', 'Work already written down in the repository'], ['plans', 'Plans', 'Plans kept in the repository, and what each still leaves open'], ['repository', 'Repository', 'Its branches, commits, docs, stack and check']] },
  { id: 'work', label: 'Work', rooms: [['errands', 'Errands', 'Agent tasks this project has sent'], ['circuits', 'Circuits', 'Versioned Dynamo circuits in .project/circuits/'], ['costs', 'Costs', 'What its work has cost in tokens, time and cloud dollars']] },
  { id: 'notes', label: 'Notes', rooms: [['notes', 'Notes', 'Your notes that belong to this project']] },
  { id: 'resources', label: 'Resources', rooms: [['resources', 'At hand', 'Links, commands, folders and documents you keep reaching for'], ['files', 'Files', 'Everything kept with this project that is not a note: drawings, forms, photos, certificates'], ['artifacts', 'Artifacts', 'Pages its agents made: reports, forms, dashboards'], ['parts', 'Parts', 'What it needs to buy, and where the money stands']] },
  { id: 'history', label: 'History', rooms: [['history', 'History', 'Every change to this project, and Undo']] },
  { id: 'chronicle', label: 'Chronicle', rooms: [['chronicle', 'Chronicle', 'What was done, decided and remembered']] },
]
/** Where a tab lives. The plan keeps an address of its own; the bare address is the project's Home. */
const roomPath = (id: string, tab: string) => `/labors/${id}${tab === 'home' ? '' : '/' + (tab === 'ladder' ? 'plan' : tab)}`
const TAB_ALIAS: Record<string, string> = { plan: 'ladder', senior: 'ladder', goal: 'goals', trees: 'goals', undo: 'history', ledger: 'chronicle', epiphany: 'artifacts', orison: 'notes', money: 'parts', budget: 'parts', dynamo: 'circuits', todos: 'todo', map: 'code', links: 'resources' }
const NO_ARTIFACTS: Artifact[] = []
const DIAL: [Dispensation, string, string, string][] = [
  ['ask_first', 'Ask first', 'Approving a goal’s tree is your go-ahead: Miracle then works through its own tasks. Anything else asks first.', 'M12,3a9,9 0 1 0 0.01,0M12,9.6a2.4,2.4 0 1 0 0.01,0'],
  ['act_then_tell', 'Act, then tell', 'Miracle also starts other ready work itself and tells you after. What cannot be undone still asks.', 'M12,3a9,9 0 1 0 0.01,0M12,7.5a4.5,4.5 0 1 0 0.01,0M12,3V7.5M12,16.5V21M3,12H7.5M16.5,12H21'],
  ['vigil', 'Through the Vigil', 'The same, and it keeps working through the night while the machine is idle.', 'M12,3a9,9 0 1 0 0.01,0M15.6,7.6a5.4,5.4 0 1 0 0,8.8a4.2,4.2 0 0 1 0,-8.8'],
]

export function Ladder() {
  const [, id, tab, sub] = usePath()
  // A link to a rung is a link to the plan, also when it was written before the project had a Home.
  const rung = useQuery('rung')
  const onPlan = !!id && !tab && !!rung
  useEffect(() => { if (onPlan) go(`${roomPath(id, 'ladder')}?rung=${encodeURIComponent(rung!)}`, true) }, [onPlan, id, rung])
  if (id) return <ProjectView key={id} id={id} tab={onPlan ? 'ladder' : TAB_ALIAS[tab ?? ''] ?? tab ?? 'home'} senior={tab === 'senior'} goal={tab === 'goals' || tab === 'goal' ? sub : undefined} />
  return <Wall />
}

// ── The wall: every project is a ladder leaning there ───────────────────────
function Wall() {
  const all = useHub((s) => s.projects)
  const [showArchived, setShowArchived] = useState(false)
  const archived = all.filter((p) => p.status === 'archived').length
  const projects = showArchived ? all : all.filter((p) => p.status !== 'archived')
  const ids = projects.map((p) => p.id).join(',')
  // A project with a repository also says where its code is. Looked at again when it changes, and when you come back.
  const me = useHub((s) => s.me)
  const codeTick = useHub((s) => (s.tick.code ?? 0) + (s.tick.project ?? 0))
  const [code, setCode] = useState<Record<string, CodeGlance>>({})
  const reading = Object.values(code).some((g) => g.reading)
  const [bring, setBring] = useState(false)
  useEffect(() => {
    let live = true
    const look = () => { if (document.visibilityState === 'visible') api.glance().then((g) => live && setCode(g)).catch(() => {}) }
    look()
    const t = window.setInterval(look, reading ? 4000 : 60000)
    return () => { live = false; window.clearInterval(t) }
  }, [ids, codeTick, reading])
  // How many pages each project's agents have made, so the wall says what stands behind each ladder.
  const artTick = useHub((s) => s.tick.artifact ?? 0)
  const [arts, setArts] = useState<Record<string, number>>({})
  useEffect(() => { let live = true; api.artifacts().then((l) => { if (!live) return; const m: Record<string, number> = {}; for (const a of l) m[a.scope] = (m[a.scope] ?? 0) + 1; setArts(m) }).catch(() => {}); return () => { live = false } }, [artTick])
  return (
    <div className="page">
      <PageHead icon="labors" title="Labors" term="labors" sub={<>Everything you are working toward. Each project holds its goals, and each goal is a tree of tasks.</>}>
        {isHubOwner(me) && <button type="button" className="hb-bring" onClick={() => setBring(true)}><Icon name="download" size={15} /> Bring in code</button>}
      </PageHead>
      <div className="wall lb-wall">
        {projects.map((p) => <LaborCard key={p.id} p={p} artifacts={arts[p.id] ?? 0} code={code[p.id]} />)}
        <NewProject ladder={null} onBring={isHubOwner(me) ? () => setBring(true) : undefined} />
      </div>
      {archived > 0 && <p className="dim"><button className="ghost" onClick={() => setShowArchived((v) => !v)}>{`${showArchived ? 'Hide' : 'Show'} ${archived} archived ${archived === 1 ? 'project' : 'projects'}`}</button></p>}
      {bring && <BringCode onClose={() => setBring(false)} />}
    </div>
  )
}

/** One project on the list: its name, and its goals as small trees. An older hub sends no goals; then its steps are counted. */
function LaborCard({ p, artifacts, code: g }: { p: Project; artifacts: number; code?: CodeGlance }) {
  const s = p.stats
  const trees = inOrder(sound(p.trees))
  const alive = trees.filter((t) => t.stage !== 'done'), shown = (alive.length ? alive : trees).slice(0, 3)
  const needs = trees.some((t) => t.asks || t.toTry > 0 || t.stuck > 0 || (t.stage === 'going' && t.yours > 0)) || s.blocked > 0 || s.review > 0
  const to = '/labors/' + p.id
  return (
    <article className={`lb-card plaque ${needs ? 'needs' : ''}`}>
      <a className="lb-head" {...linkProps(to)}>
        <h3 data-own>{p.name}</h3>
        {p.status === 'archived' ? <span className="chip">Archived</span> : p.area ? <span className="chip" data-own>{p.area}</span> : null}
      </a>
      {p.goals[0] && <p className="lb-lead" data-own>{p.goals[0]}</p>}
      {shown.length > 0 ? (
        <ul className="lb-goals">
          {shown.map((t) => (
            <li key={t.id}>
              <a className={`lb-goal s-${t.stage} ${t.asks || t.toTry || t.stuck || (t.stage === 'going' && t.yours) ? 'needs' : ''}`} {...linkProps(`${to}/goals/${encodeURIComponent(t.id)}`)}>
                <Sprig shape={t.shape} stage={t.stage} width={84} height={56} />
                <span><b data-own>{t.title}</b><small data-own>{glanceLine(t)}</small></span>
              </a>
            </li>
          ))}
        </ul>
      ) : <p className="lb-none"><a {...linkProps(`${to}/goals`)}>{p.trees ? 'No goals yet. Name the first one.' : `${s.done} of ${s.leaves} steps done`}</a></p>}
      <div className="tally lb-tally">
        {trees.length > shown.length && <a {...linkProps(`${to}/goals`)}>{trees.length - shown.length} more {trees.length - shown.length === 1 ? 'goal' : 'goals'}</a>}
        {g?.reading && <span className="m-working"><Ophan state="working" size={14} /> being read</span>}
        {!!p.track?.todo?.open && <span title={p.track.todo.next}>{p.track.todo.open} to do</span>}
        {s.blocked > 0 && <span className="m-blocked">{s.blocked} blocked on you</span>}
        {artifacts > 0 && <span><Icon name="epiphany" size={13} /> {artifacts} {artifacts === 1 ? 'artifact' : 'artifacts'}</span>}
        {!!p.track?.overdue && <span className="w-late">{p.track.overdue} overdue</span>}
      </div>
    </article>
  )
}

// ── One project ─────────────────────────────────────────────────────────────
function ProjectView({ id, tab, senior, goal }: { id: string; tab: string; senior: boolean; goal?: string }) {
  const tick = useHub((s) => (s.tick.plan ?? 0) + (s.tick.errand ?? 0) + (s.tick.ledger ?? 0) + (s.tick.decision ?? 0) + (s.tick.petition ?? 0) + (s.tick.project ?? 0) + (s.tick.brief ?? 0) + (s.tick.spec ?? 0) + (s.tick.file ?? 0) + (s.tick.part ?? 0) + (s.tick.todo ?? 0))
  const allErrands = useHub((s) => s.errands)
  const [p, setP] = useState<ProjectDetail | null>(null)
  const [bump, setBump] = useState(0)
  const reload = useCallback(() => setBump((b) => b + 1), [])
  const seen = useRef(false) // only a first load that fails sends you back to the wall
  useEffect(() => { let live = true; api.project(id).then((d) => { if (live) { seen.current = true; setP(d) } }).catch(() => live && !seen.current && go('/labors', true)); return () => { live = false } }, [id, tick, bump])
  const model = useMemo(() => (p ? build(p.plan, p.specs) : null), [p?.plan, p?.specs])
  // What the project holds besides its plan: the pages its agents made, and the notes that belong to it.
  const artTick = useHub((s) => s.tick.artifact ?? 0)
  const [artifacts, setArtifacts] = useState<Artifact[]>(NO_ARTIFACTS)
  useEffect(() => { let live = true; api.artifacts(id).then((l) => live && setArtifacts(l.filter((a) => a.scope === id))).catch(() => {}); return () => { live = false } }, [id, artTick])
  // What the plan is still missing, worked out by the hub. An older hub does not say, and then nothing is shown.
  const [gaps, setGaps] = useState<PlanGaps | null>(null)
  useEffect(() => { let live = true; api.gaps(id).then((g) => live && setGaps(g)).catch(() => live && setGaps(null)); return () => { live = false } }, [id, tick, bump])
  const circuitTick = useHub((s) => (s.tick.circuit ?? 0) + (s.tick.talent ?? 0))
  const [circuitCounts, setCircuitCounts] = useState<{ total: number; live: number }>({ total: 0, live: 0 })
  useEffect(() => {
    let live = true
    api.projectCircuits(id).then((r) => {
      if (!live) return
      const active = (r.runs ?? []).filter((x) => ['running', 'queued', 'paused', 'waiting'].includes(x.state)).length
      setCircuitCounts({ total: r.circuits?.length ?? 0, live: active })
    }).catch(() => {})
    return () => { live = false }
  }, [id, circuitTick, bump])
  const talentOn = useHub((s) => s.talent) !== false
  const [forumOpen, setForumOpen] = useState<{ topic: string; context?: string; spec?: string } | null>(null)
  const [auditOpen, setAuditOpen] = useState(false)
  const canWrite = useHub((s) => s.me?.actor.role !== 'viewer')
  const me = useHub((s) => s.me)
  // On a narrow screen the tabs run off the side: bring the one you are on into sight.
  const bar = useRef<HTMLElement>(null)
  useEffect(() => { for (const nav of [bar.current, bar.current?.nextElementSibling?.querySelector('nav')]) { const on = nav?.querySelector<HTMLElement>('a.on'); if (nav && on && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' }) } }, [tab, !!p, !!model])
  const allNotes = useHub((s) => s.notes)
  const errands = useMemo(() => allErrands.filter((e) => e.project === id), [allErrands, id])
  const notes = useMemo(() => { if (!p) return []; const es = new Set(errands.map((e) => e.id)), as = new Set(artifacts.map((a) => a.id)); return allNotes.filter((n) => noteIsOf(n, p, es, as)) }, [allNotes, p?.id, p?.name, errands, artifacts])
  const coded = !!p && hasCode(p)
  const code = useCode(p, coded)
  const todos = useTodos(id)
  if (!p || !model) return <div className="page" />
  const counts: Record<string, number> = {
    ...(circuitCounts.total || circuitCounts.live ? { circuits: circuitCounts.live || circuitCounts.total } : {}),
    errands: errands.length, artifacts: artifacts.length, notes: notes.length,
    ...(todos.view?.open ? { todo: todos.view.open } : {}),
    ...(p.track?.files ? { files: p.track.files } : {}), ...(p.track?.parts ? { parts: p.track.parts } : {}),
  }
  const live = errands.filter((e) => e.state === 'working' || e.state === 'queued').length
  const setDial = async (v: Dispensation) => { const was = p.dispensation; if (v === was) return; cast({ verb: 'turn' }); setP({ ...p, dispensation: v }); if (!(await attempt(() => api.setProject(id, { dispensation: v })))) setP((x) => (x ? { ...x, dispensation: was } : x)) }
  const level = DIAL.findIndex((d) => d[0] === p.dispensation)
  const groups = ROOMS.filter((g) => !g.code || coded)
  const here = groups.find((g) => g.rooms.some((x) => x[0] === tab))
  const git = code.view?.state, web = webOf(git?.remote?.url)
  const archived = p.status === 'archived'
  const setArchived = async (on: boolean) => { const was = p.status; cast({ verb: 'turn' }); setP({ ...p, status: on ? 'archived' : 'active' }); if (await attempt(() => api.setProject(id, { status: on ? 'archived' : 'active' }), on ? 'Archived. It is off the wall.' : 'Back on the wall.')) useHub.getState().refresh('projects', 'convs'); else setP((x) => (x ? { ...x, status: was } : x)) }
  const inGoal = tab === 'goals' && !!goal
  return (
    <div className={`page project ${inGoal ? 'in-goal' : ''} ${tab === 'goals' ? 'on-goals' : ''}`}>
      {!inGoal && <PageHead icon="labors" title={p.name} sub={<><a {...linkProps('/labors')}>Labors</a> · {p.kept ? (p.repo ? 'kept by Miracle, with a repository' : 'kept by Miracle') : <span data-own title={p.path}>{tilde(p.path)}</span>}{git?.branch && <> · <span data-own>{git.branch}</span></>}{web && <> · <a href={web} target="_blank" rel="noreferrer noopener" data-own>{web.replace(/^https:\/\//, '')}</a></>}</>}>
        <div className="disp">
          <div className="disp-seals" role="radiogroup" aria-label="Dispensation: how much this project may do without asking you">
            {DIAL.map(([v, label, hint, d], i) => (
              <button key={v} role="radio" aria-checked={p.dispensation === v} className={`${i <= level ? 'lit' : ''} ${p.dispensation === v ? 'on' : ''}`} title={hint} onClick={() => void setDial(v)}>
                <svg viewBox="0 0 24 24" width="22" height="22" className="icon" aria-hidden><path d={d} /></svg><span>{label}</span>
              </button>
            ))}
          </div>
          <small><Word id="dispensation" bare />: {DIAL[Math.max(0, level)][2]}</small>
          <button className="ghost" title={archived ? 'Put this ladder back on the wall' : 'Take this ladder off the wall, the Altar and the Vigil. Its files stay.'} onClick={() => void setArchived(!archived)}>{archived ? 'Unarchive' : 'Archive'}</button>
        </div>
      </PageHead>}
      {!inGoal && <nav className="tabs" ref={bar} aria-label={`${p.name}: what this project holds`}>
        {groups.map((g) => {
          const n = g.rooms.length === 1 ? counts[g.id] : g.id === 'work' ? live + circuitCounts.live : 0
          return (
            <a key={g.id} className={g === here ? 'on' : ''} aria-current={g === here ? (g.rooms.length === 1 ? 'page' : 'true') : undefined} title={g.rooms.length > 1 ? g.rooms.map((x) => x[1]).join(', ') : g.rooms[0][2]} {...linkProps(roomPath(id, g.rooms[0][0]))}>
              {g.label}{!!n && <b className={`tab-n ${g.id === 'work' ? 'live' : ''}`}>{n}</b>}
            </a>
          )
        })}
      </nav>}
      {!inGoal && here && here.rooms.length > 1 && (
        <div className="subtabs">
          <nav aria-label={here.label}>
            {here.rooms.map(([t, label, what]) => (
              <a key={t} className={tab === t ? 'on' : ''} aria-current={tab === t ? 'page' : undefined} title={what} {...linkProps(roomPath(id, t))}>
                {label}{!!counts[t] && <b className={`tab-n ${(t === 'errands' && live) || (t === 'circuits' && circuitCounts.live > 0) ? 'live' : ''}`}>{counts[t]}</b>}
              </a>
            ))}
          </nav>
          {talentOn && ((here.id === 'goals' && tab !== 'goals') || here.id === 'work') && (
            <div className="tl-proj-rites" role="toolbar" aria-label="Talent project instruments">
              <button type="button" className="chip" onClick={() => setForumOpen({ topic: p.goals[0] ? `${p.name}: ${p.goals[0]}` : `Architecture & next decisions for ${p.name}`, context: p.brief.slice(0, 1200) })}>
                <Icon name="bench" size={13} /> Convene Forum
              </button>
              {p.repo !== false && (
                <button type="button" className="chip" onClick={() => setAuditOpen(true)}>
                  <Icon name="seal" size={13} /> Unison Audit
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {tab === 'home' && <ProjectHome p={p} model={model} code={code} todos={todos} notes={notes} errands={errands} can={canWrite} reload={reload} />}
      {tab === 'home' && canWrite && <HomeSenior p={p} coded={coded} />}
      {tab === 'todo' && <ProjectTodo p={p} todos={todos} can={canWrite} />}
      {tab === 'code' && <ProjectCodeMap p={p} code={code} can={canWrite} />}
      {tab === 'loose' && <LooseEnds p={p} code={code} can={canWrite} />}
      {tab === 'plans' && <CodePlans p={p} code={code} can={canWrite} />}
      {tab === 'repository' && <Repository p={p} code={code} can={canWrite} />}
      {tab === 'resources' && <ProjectResources p={p} can={canWrite} />}
      {tab === 'goals' && <GoalsRoom project={p.id} name={p.name} goal={goal} can={canWrite} owner={isHubOwner(me)} />}
      {tab === 'history' && <ProjectHistoryRoom project={p.id} name={p.name} />}
      {tab === 'ladder' && <Climb p={p} model={model} reload={reload} senior={senior} gaps={gaps} />}
      {tab === 'circuits' && <ProjectCircuits p={p} artifacts={artifacts} canWrite={canWrite} onChanged={reload} />}
      {tab === 'errands' && <ProjectErrands p={p} errands={errands} next={model.next?.n} />}
      {tab === 'artifacts' && <ProjectArtifacts p={p} artifacts={artifacts} />}
      {tab === 'notes' && <ProjectNotes p={p} notes={notes} />}
      {tab === 'files' && <ProjectFiles p={p} canWrite={canWrite} reload={reload} />}
      {tab === 'parts' && <ProjectParts p={p} canWrite={canWrite} reload={reload} />}
      {tab === 'specs' && <Specs p={p} gaps={gaps} canWrite={canWrite} reload={reload} onNode={(n) => go(`/labors/${id}/plan?rung=${encodeURIComponent(n)}`)} onConveneSpec={!talentOn ? undefined : (s) => setForumOpen({ topic: `Spec “${s.title}”: review requirements & boundaries`, context: s.musts.map((m) => `${m.id}: ${m.text}`).join('\n'), spec: s.id })} />}
      {tab === 'chronicle' && (
        <>
          <div className="cols">
            <section><h2 className="rule"><span>Ledger</span><small>what each finished rung left behind</small></h2><ol className="feed plaque">{p.ledger.slice().reverse().map((l, i) => <li key={i} className="feed-line"><div><Rubric /><span className="feed-text">{l.node && <a {...linkProps(`/labors/${id}/plan?rung=${encodeURIComponent(l.node)}`)}><code>{l.node}</code></a>} {l.text}</span><time>{ago(l.ts)}</time></div></li>)}{!p.ledger.length && <li className="dim pad">No rung is finished yet.</li>}</ol></section>
            <section><h2 className="rule"><span>Decisions</span></h2>{p.decisions.slice().reverse().map((d, i) => <div key={i} className="decision plaque"><b>{d.question}</b><p>{d.answer}</p><time>{ago(d.ts)}</time></div>)}{!p.decisions.length && <p className="dim">Every answered petition is kept here, so the brief never drifts from what you decided.</p>}
              <h2 className="rule"><span>Remembrance</span></h2>{p.remembrance.map((r) => <details key={r.subject} className="plaque"><summary>{r.subject}</summary><Md src={r.body} /></details>)}{!p.remembrance.length && <p className="dim">Nothing remembered yet.</p>}</section>
          </div>
          <Folded id={id} tick={p.plan.length} />
        </>
      )}
      {tab === 'costs' && <Costs project={id} />}
      {tab === 'brief' && <Brief p={p} canWrite={canWrite} reload={reload} onConvene={!talentOn ? undefined : () => setForumOpen({ topic: `Charter & brief review for ${p.name}`, context: p.brief })} />}
      {coded && <Peek p={p} />}
      {forumOpen && (
        <ForumModal
          project={p.id}
          spec={forumOpen.spec}
          seedTopic={forumOpen.topic}
          seedContext={forumOpen.context}
          onClose={() => setForumOpen(null)}
          onMakeRung={canWrite ? async (step) => {
            if (await attempt(() => api.addNode(p.id, { title: step.slice(0, 88), outcome: step }), 'Added to the Ladder as a rung.')) reload()
          } : undefined}
        />
      )}
      {auditOpen && (
        <ConductorModal
          project={p.id}
          projectName={p.name}
          errands={errands.map((e) => ({ id: e.id, title: e.title }))}
          onClose={() => setAuditOpen(false)}
        />
      )}
    </div>
  )
}

/** Two rungs that turned out to be one piece of work: this one is folded into another, which takes its children, its
 *  claims, its errands and the notes that name it. The folded rung is kept, out of the plan, for the record. */
function FoldInto({ p, n, others, reload, onClose }: { p: ProjectDetail; n: PlanNode; others: Row[]; reload: () => void; onClose: () => void }) {
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const [keep, setKeep] = useState('')
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState('')
  if (!owner) return null
  const fold = async (force: boolean) => {
    if (!keep || busy) return
    setBusy(true)
    try {
      const r = await api.mergeNodes(p.id, { keep, merge: [n.id], ...(force ? { force: true } : {}) })
      const moved = ([[r.moved.children, 'rung under it', 'rungs under it'], [r.moved.specs, 'claim', 'claims'], [r.moved.errands, 'errand', 'errands'], [r.moved.notes, 'note', 'notes']] as [number, string, string][]).filter(([c]) => c).map(([c, one, many]) => `${c} ${c === 1 ? one : many}`)
      useHub.getState().toast(`Folded into rung ${keep}${moved.length ? `, with its ${moved.join(', ')}` : ''}.`)
      onClose(); reload(); go(`/labors/${p.id}/plan?rung=${encodeURIComponent(keep)}`)
    } catch (e) {
      const x = e as { status?: number; message?: string }
      if (x.status === 409 && !force) setRunning(x.message ?? 'An errand is running on one of them.')
      else { cast({ verb: 'refuse' }); useHub.getState().toast(x.message ?? String(e), 'error') }
    }
    setBusy(false)
  }
  return (
    <details className="fold-into" onToggle={(e) => { if (!(e.target as HTMLDetailsElement).open) { setKeep(''); setRunning('') } }}>
      <summary>Fold this into another rung</summary>
      <p className="dim">For two rungs that turned out to be the same work. The other rung takes this one's words, the rungs under it, the musts it claims, its errands and the notes that name it. This rung leaves the plan and is kept in the Chronicle.</p>
      <label><span>Fold into</span><select value={keep} onChange={(e) => { setKeep(e.target.value); setRunning('') }}><option value="">choose a rung…</option>{others.map((x) => <option key={x.n.id} value={x.n.id}>{x.n.id} {x.n.title}</option>)}</select></label>
      {running && <p className="fold-warn" role="alert">{running} Folding anyway moves the errand to the other rung while it runs.</p>}
      {keep && <div className="start"><HoldSeal small disabled={busy} label={running ? 'Fold it anyway' : `Fold into ${keep}`} onSeal={() => void fold(!!running)} /><small>It cannot be unfolded, so it takes a held press.</small></div>}
    </details>
  )
}

/** Rungs that were folded into others, kept for the record. */
function Folded({ id, tick }: { id: string; tick: number }) {
  const [list, setList] = useState<PlanNode[]>([])
  useEffect(() => { let live = true; api.project(id, true).then((d) => live && setList(d.plan.filter((n) => n.status === 'merged' || n.mergedInto))).catch(() => {}); return () => { live = false } }, [id, tick])
  if (!list.length) return null
  return (
    <section className="folded"><h2 className="rule"><span>Folded rungs</span><small>rungs that became part of another</small></h2>
      <ul className="plaque">{list.map((n) => <li key={n.id}><code>{n.id}</code><span data-own>{n.title}</span><small>{`folded into `}<a {...linkProps(`/labors/${id}/plan?rung=${encodeURIComponent(n.mergedInto ?? '')}`)}><code>{n.mergedInto}</code></a>{n.mergedAt ? ` ${since(n.mergedAt)}` : ''}</small></li>)}</ul>
    </section>
  )
}

// ── What a project holds besides its plan ──────────────────────────────────
/** Opens the Senior, docked under the plan, with these words already written. */
const askSenior = (id: string, text: string) => go(`/labors/${id}/senior?say=${encodeURIComponent(text)}`)

function starterCircuitYaml(name = 'Implement & Verify Loop', description = 'Local Qwen 4 implementer paired with verifier and human approval checkpoint.'): string {
  return `name: ${name}
description: ${description}

blocks:
  - id: implement
    kind: agent
    role: implementer
    prompt: |
      Carry out the current lap objective cleanly and run tests.
  - id: verify
    kind: verify
    prompt: |
      Verify the diff against specs and done_when checks.
  - id: checkpoint
    kind: HUMAN
    question: Approve this circuit lap or request another pass?

edges:
  - from: implement
    to: verify
  - from: verify
    to: checkpoint
    when: doubt
  - from: checkpoint
    to: implement
    when: revise
`
}

function yamlScalar(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  const s = String(v ?? '')
  if (!s || /[:#{}\[\],&*?|<>=!%@`'"]|^\s|\s$/.test(s)) return JSON.stringify(s)
  return s
}

function circuitToEditableYaml(c: CircuitInfo): string {
  if (!Array.isArray(c.blocks) || !Array.isArray(c.edges)) {
    return starterCircuitYaml(c.name || c.slug, c.description || 'Versioned Dynamo circuit')
  }
  const lines: string[] = [`name: ${yamlScalar(c.name || c.slug)}`]
  if (c.description) lines.push(`description: ${yamlScalar(c.description)}`)
  if (c.vars && Object.keys(c.vars).length > 0) {
    lines.push('', 'vars:')
    for (const [k, v] of Object.entries(c.vars)) lines.push(`  ${k}: ${yamlScalar(v)}`)
  }
  lines.push('', 'blocks:')
  for (const b of c.blocks) {
    const entries = Object.entries(b)
    entries.forEach(([k, v], idx) => {
      const prefix = idx === 0 ? '  - ' : '    '
      if (typeof v === 'string' && v.includes('\n')) {
        lines.push(`${prefix}${k}: |`)
        for (const ln of v.replace(/\n$/, '').split('\n')) lines.push(`      ${ln}`)
      } else if (v !== undefined && typeof v === 'object') {
        lines.push(`${prefix}${k}: ${JSON.stringify(v)}`)
      } else if (v !== undefined) {
        lines.push(`${prefix}${k}: ${yamlScalar(v)}`)
      }
    })
  }
  lines.push('', 'edges:')
  if (c.edges.length === 0) {
    lines.push('  []')
  } else {
    for (const e of c.edges) {
      const entries = Object.entries(e)
      entries.forEach(([k, v], idx) => {
        const prefix = idx === 0 ? '  - ' : '    '
        if (v !== undefined && typeof v === 'object') lines.push(`${prefix}${k}: ${JSON.stringify(v)}`)
        else if (v !== undefined) lines.push(`${prefix}${k}: ${yamlScalar(v)}`)
      })
    }
  }
  return lines.join('\n') + '\n'
}

const yamlDraftCache = new Map<string, string>()

function ProjectCircuits({ p, artifacts, canWrite, onChanged }: { p: ProjectDetail; artifacts: Artifact[]; canWrite: boolean; onChanged: () => void }) {
  const tick = useHub((s) => (s.tick.circuit ?? 0) + (s.tick.talent ?? 0) + (s.tick.artifact ?? 0))
  const [data, setData] = useState<{ circuits: CircuitInfo[]; runs: CircuitRun[] } | null>(null)
  const [editing, setEditing] = useState<{ slug: string; isNew: boolean; yaml: string } | null>(null)
  const [launching, setLaunching] = useState<{ slug: string; maxRounds: string; capUsd: string; timeLimitMin: string; varsText: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [obsArt, setObsArt] = useState<Artifact | null>(null)

  const load = useCallback(() => {
    api.projectCircuits(p.id).then(setData).catch(() => setData({ circuits: [], runs: [] }))
  }, [p.id])

  useEffect(() => { void load() }, [load, tick])

  const hasActiveRun = Boolean(data?.runs.some((r) => !['done', 'completed', 'stopped', 'failed', 'error', 'cancelled'].includes(r.state)))
  useEffect(() => {
    if (!hasActiveRun) return
    const t = window.setInterval(load, 5000)
    return () => window.clearInterval(t)
  }, [hasActiveRun, load])

  const saveYaml = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing || busy) return
    const cleanSlug = editing.slug.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
    if (!cleanSlug) return
    setBusy(true)
    const res = await attempt(() => api.saveProjectCircuit(p.id, cleanSlug, editing.yaml), `Saved .project/circuits/${cleanSlug}.yaml`)
    setBusy(false)
    if (res) {
      yamlDraftCache.set(`${p.id}:${cleanSlug}`, editing.yaml)
      setEditing(null)
      load()
      onChanged()
    }
  }

  const startRun = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!launching || busy) return
    let vars: Record<string, unknown> | undefined
    if (launching.varsText.trim()) {
      const raw = launching.varsText.trim()
      if (raw.startsWith('{')) {
        try { vars = JSON.parse(raw) } catch { useHub.getState().toast('Variables JSON is not valid.', 'error'); return }
      } else {
        vars = {}
        for (const pair of raw.split(/[\n,]+/)) {
          const idx = pair.indexOf('=')
          if (idx > 0) vars[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim()
        }
      }
    }
    setBusy(true)
    cast({ verb: 'send', to: 'rail:epiphany' })
    const maxRounds = Number(launching.maxRounds) > 0 ? Number(launching.maxRounds) : undefined
    const capUsd = Number.isFinite(Number(launching.capUsd)) && Number(launching.capUsd) >= 0 ? Number(launching.capUsd) : undefined
    const timeLimitMin = Number(launching.timeLimitMin) > 0 ? Number(launching.timeLimitMin) : undefined
    const run = await attempt(() => api.runProjectCircuit(p.id, launching.slug, {
      ...(vars && Object.keys(vars).length ? { vars } : {}),
      ...(maxRounds !== undefined ? { maxRounds } : {}),
      ...(capUsd !== undefined ? { capUsd } : {}),
      ...(timeLimitMin !== undefined ? { timeLimitMin } : {}),
    }), `Circuit ${launching.slug} launched.`)
    setBusy(false)
    if (run) {
      setLaunching(null)
      load()
      onChanged()
      useHub.getState().refresh('altar')
    }
  }

  const stopRun = async (runId: string) => {
    if (await attempt(() => api.stopCircuitRun(runId), 'Circuit run stopped.')) {
      load()
      onChanged()
    }
  }

  const openObservatory = async (artifactId: string) => {
    const known = artifacts.find((a) => a.id === artifactId)
    if (known) { setObsArt(known); return }
    const fetched = await attempt(() => api.artifact(artifactId))
    if (fetched) setObsArt(fetched)
    else go('/epiphany/' + artifactId)
  }

  const circuits = data?.circuits ?? []
  const runs = data?.runs ?? []

  return (
    <section className="tl-circuits">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <p className="holds-lede" style={{ margin: 0 }}>
          Versioned <Word id="circuit">Dynamo circuits</Word> stored in <code>.project/circuits/*.yaml</code> — launched with lap and spend rails, and watched live through Epiphany Observatory pages.
        </p>
        {canWrite && !editing && (
          <button type="button" className="primary" onClick={() => setEditing({ slug: 'verify-loop', isNew: true, yaml: starterCircuitYaml() })}>
            <Icon name="plus" size={14} /> New circuit
          </button>
        )}
      </div>

      {editing && (
        <form className="plaque tl-circuit-card" onSubmit={saveYaml}>
          <div className="tl-circuit-head">
            <h3>{editing.isNew ? 'Create Dynamo Circuit' : `Edit .project/circuits/${editing.slug}.yaml`}</h3>
            <small className="dim">Protocol-first YAML stored directly in the repository</small>
          </div>
          {editing.isNew && (
            <label style={{ display: 'grid', gap: 4, maxWidth: 320 }}>
              <span className="eyebrow">Circuit slug</span>
              <input
                required
                value={editing.slug}
                placeholder="verify-loop"
                onChange={(e) => setEditing({ ...editing, slug: e.target.value })}
              />
            </label>
          )}
          <textarea
            className="tl-yaml-edit"
            spellCheck={false}
            value={editing.yaml}
            onChange={(e) => setEditing({ ...editing, yaml: e.target.value })}
            aria-label="Circuit YAML"
          />
          <div className="acts">
            <button className="primary" disabled={busy || !editing.slug.trim() || !editing.yaml.trim()}>
              {busy ? 'Saving…' : `Save ${editing.slug.trim() || 'circuit'}.yaml`}
            </button>
            <button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {data && !circuits.length && !editing && (
        <Empty
          title="No circuits in .project/circuits/ yet."
          script="loops with rails"
          acts={canWrite ? <button className="primary" onClick={() => setEditing({ slug: 'verify-loop', isNew: true, yaml: starterCircuitYaml() })}>Write a starter circuit</button> : undefined}
        >
          A circuit pairs agent, verifier, and human checkpoint blocks with lap and spend limits so multi-round loops stay bounded.
        </Empty>
      )}

      {circuits.map((c) => {
        const isLaunching = launching?.slug === c.slug
        const blockCount = Array.isArray(c.blocks) ? c.blocks.length : c.blocks
        const edgeCount = Array.isArray(c.edges) ? c.edges.length : c.edges
        return (
          <article key={c.slug} className="plaque tl-circuit-card">
            <div className="tl-circuit-head">
              <div>
                <h3 data-own>{c.name || c.slug}</h3>
                <small className="dim">
                  <code data-own>{c.file}</code> · {blockCount} {blockCount === 1 ? 'block' : 'blocks'} · {edgeCount} {edgeCount === 1 ? 'edge' : 'edges'}
                  {c.updatedAt ? ` · updated ${ago(c.updatedAt)}` : ''}
                </small>
              </div>
              <div className="acts" style={{ margin: 0 }}>
                {canWrite && (
                  <>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => setEditing({
                        slug: c.slug,
                        isNew: false,
                        yaml: yamlDraftCache.get(`${p.id}:${c.slug}`) ?? circuitToEditableYaml(c),
                      })}
                    >
                      Edit YAML
                    </button>
                    <button
                      type="button"
                      className={isLaunching ? 'chip on' : 'primary'}
                      onClick={() => setLaunching(isLaunching ? null : { slug: c.slug, maxRounds: '4', capUsd: '1.50', timeLimitMin: '30', varsText: '' })}
                    >
                      <Icon name="circuit" size={14} /> {isLaunching ? 'Close rails' : 'Run circuit'}
                    </button>
                  </>
                )}
              </div>
            </div>
            {c.description && <p style={{ margin: 0, color: 'var(--bone-2)', fontSize: '.93rem' }} data-own>{c.description}</p>}

            {isLaunching && launching && (
              <form className="tl-rails-form" onSubmit={startRun}>
                <label>
                  <span>Max laps</span>
                  <input type="number" min={1} max={50} value={launching.maxRounds} onChange={(e) => setLaunching({ ...launching, maxRounds: e.target.value })} />
                </label>
                <label>
                  <span>Spend cap ($)</span>
                  <input inputMode="decimal" value={launching.capUsd} onChange={(e) => setLaunching({ ...launching, capUsd: e.target.value })} />
                </label>
                <label>
                  <span>Time limit (min)</span>
                  <input type="number" min={1} max={480} value={launching.timeLimitMin} onChange={(e) => setLaunching({ ...launching, timeLimitMin: e.target.value })} />
                </label>
                <label className="grow">
                  <span>Vars (key=val or JSON, optional)</span>
                  <input value={launching.varsText} placeholder="target=auth, strict=true" onChange={(e) => setLaunching({ ...launching, varsText: e.target.value })} />
                </label>
                <button className="primary" data-wakes disabled={busy}>
                  {busy ? 'Starting…' : 'Launch with rails'}
                </button>
              </form>
            )}
          </article>
        )
      })}

      {runs.length > 0 && (
        <section>
          <h2 className="rule"><span>Circuit runs · {runs.length}</span></h2>
          <ul className="rows wide plaque">
            {runs.map((r) => {
              const isLive = !['done', 'completed', 'stopped', 'failed', 'error', 'cancelled'].includes(r.state)
              return (
                <li key={r.id}>
                  <div className="row" style={{ cursor: 'default', flexWrap: 'wrap' }}>
                    <Icon name="circuit" size={20} className={isLive ? 'red' : 'gilt'} />
                    <div>
                      <b data-own>{r.slug}</b>
                      <small>
                        lap {r.round} of {r.maxRounds} · ${r.spendUsd.toFixed(2)} spent · session <code data-own>{r.talentSession}</code>
                        {r.error ? <span className="red" data-own> · {r.error}</span> : ''}
                      </small>
                    </div>
                    <span className="acts" style={{ margin: 0 }}>
                      {r.artifactId && (
                        <button type="button" className="chip lit" onClick={() => void openObservatory(r.artifactId!)}>
                          <Icon name="epiphany" size={12} /> Observatory
                        </button>
                      )}
                      {isLive && canWrite && (
                        <button type="button" className="chip" onClick={() => void stopRun(r.id)}>
                          <Icon name="stop" size={11} /> Stop
                        </button>
                      )}
                    </span>
                    <State s={r.state === 'running' ? 'working' : r.state} />
                    <time>{ago(r.updatedAt)}</time>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {obsArt && <ArtifactViewer key={obsArt.id} a={obsArt} onClose={() => setObsArt(null)} home={[`${p.name} Circuits`, `/labors/${p.id}/circuits`]} />}
    </section>
  )
}

function ProjectErrands({ p, errands, next }: { p: ProjectDetail; errands: Errand[]; next?: PlanNode }) {
  const n = (s: string[]) => errands.filter((e) => s.includes(e.state)).length
  const turning = n(['working', 'queued']), review = n(['review_ready']), blocked = n(['blocked'])
  return (
    <section className="holds">
      <p className="holds-lede">
        Every <Word id="errand">errand</Word> this project has sent, newest first.
        {errands.length > 0 && <> {turning ? <b>{turning} turning</b> : 'None turning'}{review ? <>, <b className="gilt">{review} waiting for your seal</b></> : ''}{blocked ? <>, <b className="red">{blocked} blocked on you</b></> : ''}.</>}
      </p>
      {errands.length ? <ErrandRows list={errands} /> : (
        <Empty title="No errands yet." script="one rung one errand" acts={next ? <a className="chip" {...linkProps(`/labors/${p.id}/plan?rung=${encodeURIComponent(next.id)}`)}>open the next ready rung: {next.title}</a> : <a className="chip" {...linkProps(`/labors/${p.id}/plan`)}>go to the plan</a>}>
          An errand starts when a rung of the plan is sent to a worker. Open a ready rung and send it, or ask the Senior.
        </Empty>
      )}
    </section>
  )
}

function ProjectArtifacts({ p, artifacts }: { p: ProjectDetail; artifacts: Artifact[] }) {
  const [open, setOpen] = useState<Artifact | null>(null)
  const ask = <button className="primary" onClick={() => askSenior(p.id, 'Make an artifact for this project: ')}>Ask the Senior for one</button>
  return (
    <section className="holds">
      <p className="holds-lede">Pages this project's agents made for you: reports, forms, dashboards. Every version is kept. Artifacts that belong to no project live in <a {...linkProps('/epiphany')}>Epiphany</a>, with these.</p>
      {artifacts.length ? <><ArtifactCards list={artifacts} onOpen={setOpen} /><div className="holds-foot">{ask}</div></> : (
        <Empty title="No artifacts for this project yet." script="made manifest" acts={ask}>Ask the Senior for a report, a form or a dashboard and it appears here. The Senior makes it for this project, so it will not be lost among the hub's own.</Empty>
      )}
      {open && <ArtifactViewer key={open.id} a={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

function ProjectNotes({ p, notes }: { p: ProjectDetail; notes: NoteSummary[] }) {
  const begin = async () => { cast({ verb: 'summon', to: 'rail:orison' }); const n = await attempt(() => api.createNote({ body: '', kind: 'note', project: p.id })); if (n) go('/orison/' + n.id) }
  const add = <button className="primary" onClick={() => void begin()}>New note for {p.name}</button>
  return (
    <section className="holds">
      <p className="holds-lede">Your notes that belong to {p.name}: the ones begun here or put to work on this project, and any you tag <code>#{p.id}</code>.</p>
      {notes.length ? (
        <>
          <ul className="rows wide">
            {notes.map((n) => (
              <li key={n.id}><a className="row" data-entity={`note:${n.id}`} {...linkProps('/orison/' + n.id)}>
                <Icon name="orison" size={18} />
                <div><b>{n.title || 'Untitled'}</b><small>{n.excerpt}</small></div>
                <span className="meta"><em>{n.kind}</em>{n.outcome && <small>{n.outcome.label}</small>}</span>
                <time>{ago(n.updatedAt)}</time>
              </a></li>
            ))}
          </ul>
          <div className="holds-foot">{add}</div>
        </>
      ) : (
        <Empty title="No notes for this project yet." script="think here first" acts={add}>Start one here and it belongs to {p.name} from the first word. A note in <a {...linkProps('/orison')}>Orison</a> joins when you put it to work on this project or tag it <code>#{p.id}</code>.</Empty>
      )}
    </section>
  )
}

const NO_PETITIONS: Petition[] = []
type Lens = 'all' | 'live' | 'yours'
const LIVE: Mark[] = ['blocked', 'review', 'working', 'ready']
type Lay = { from: string; x: number; y: number; over: string | null }
let laid = false
type Ask = { id: string; what: 'edit' | 'cleave'; n: number } | null
const rungEl = (id: string, part = '') => document.querySelector(`[data-rung="${CSS.escape(id)}"] ${part}`)

function Climb({ p, model, reload, senior, gaps }: { p: ProjectDetail; model: Model; reload: () => void; senior: boolean; gaps: PlanGaps | null }) {
  const petitions = useHub((s) => s.altar?.petitions) ?? NO_PETITIONS
  const errands = useHub((s) => s.errands)
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get('rung'))
  const [cur, setCur] = useState<string | null>(open)
  const [hover, setHover] = useState<string | null>(null)
  const [lens, setLens] = useState<Lens>('all')
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [runs, setRuns] = useState<Set<string>>(new Set())
  const [adding, setAdding] = useState<string | undefined>(undefined) // '' is a new flight
  const [dock, setDock] = useState(senior)
  // ?say=… arrives from another tab of the project: the Senior opens with those words already written.
  const [draft, setDraft] = useState<{ text: string; n: number } | undefined>(() => { const say = new URLSearchParams(location.search).get('say'); return say ? { text: say, n: 1 } : undefined })
  const [ask, setAsk] = useState<Ask>(null)
  useEffect(() => { if (new URLSearchParams(location.search).has('say')) history.replaceState(null, '', location.pathname) }, [])
  const [lay, setLay] = useState<Lay | null>(null)

  const openFlight = open ? (model.rows.get(open)?.flight ?? open) : null
  const shown = (r: Row) => lens === 'all' || r.n.id === open || (r.leaf && (lens === 'live' ? LIVE.includes(r.mark) : model.yours.includes(r)))
  // What is on screen, in order: rungs, and runs of sealed rungs folded to one line.
  const flights = useMemo(() => model.flights.map((f) => {
    const lone = f.rows.length === 1 && f.rows[0].n === f.n
    const isFolded = !lone && (folded[f.n.id] ?? (lens === 'all' && f.mark === 'done' && openFlight !== f.n.id))
    const items: (Row | Row[])[] = []
    let run: Row[] = []
    const flush = () => { if (run.length >= 2 && !runs.has(run[0].n.id)) items.push(run); else items.push(...run); run = [] }
    for (const r of f.rows) {
      if (!shown(r)) continue
      if (lens === 'all' && f.mark !== 'done' && r.leaf && r.mark === 'done' && r.n.id !== open && r.n.id !== cur) run.push(r); else { flush(); items.push(r) }
    }
    flush()
    return { f, lone, isFolded, items }
  }).filter((x) => lens === 'all' || x.items.length), [model, folded, runs, lens, open, cur, openFlight])
  const order = useMemo(() => flights.flatMap((x) => (x.isFolded ? [] : x.items.filter((i): i is Row => !Array.isArray(i)).map((r) => r.n.id))), [flights])

  const pick = useCallback((id: string | null, toggle = true) => {
    if (laid) return
    setOpen((was) => {
      const next = toggle && was === id ? null : id
      history.replaceState(null, '', location.pathname + (next ? `?rung=${encodeURIComponent(next)}` : ''))
      return next
    })
    if (id) { setCur(id); const fl = model.rows.get(id)?.flight; if (fl) setFolded((f) => (f[fl] ? { ...f, [fl]: false } : f)) }
  }, [model])
  const hoverRung = useCallback((id: string | null) => setHover(id), [])
  // A link to another rung of this project (a related item, a gap, a fold) lands here without a remount.
  const asked = useQuery('rung')
  useEffect(() => {
    if (!asked || asked === open || !model.rows.has(asked)) return
    setOpen(asked); setCur(asked)
    const fl = model.rows.get(asked)?.flight; if (fl) setFolded((f) => (f[fl] ? { ...f, [fl]: false } : f))
  }, [asked, model])
  // Bring an opened rung into view once it has unfolded.
  useEffect(() => { if (open) window.setTimeout(() => rungEl(open)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 40) }, [open])

  const send = useCallback(async (r: Row, worker?: string) => {
    cast({ verb: 'send', to: rungEl(r.n.id, '.joint'), sigil: r.n.title, silent: true }); toll(pitch(r.at))
    const e = await attempt(() => api.createErrand({ project: p.id, title: r.n.title, brief: briefFor(r.n), node: r.n.id, worker, start: true }), 'Errand sent. It reports back on this rung.')
    if (e) { useHub.getState().refresh('errands', 'projects'); reload() }
  }, [p.id, reload])
  const waits = (r?: Row) => !!r && r.leaf && (r.mark === 'todo' || r.mark === 'ready' || r.mark === 'chained')
  const claim = useCallback(async (r: Row, key: string, only?: 'add') => {
    const has = r.n.specs.includes(key)
    if (has && only) return
    cast({ verb: has ? 'banish' : 'send', from: rungEl(r.n.id, '.joint-r'), to: `[data-row="${key}"]` })
    if (await attempt(() => api.patchNode(p.id, r.n.id, { specs: has ? r.n.specs.filter((x) => x !== key) : [...r.n.specs, key] }), has ? `Rung ${r.n.id} lets go of ${key}.` : `Rung ${r.n.id} now delivers ${key}.`)) reload()
  }, [p.id, reload])
  // A square on the loom: with a waiting rung open it claims or lets go; otherwise it walks the rungs that carry it.
  const onMust = useCallback((key: string, by: string[]) => {
    const r = open ? model.rows.get(open) : undefined
    if (waits(r)) void claim(r!, key)
    else if (by.length) pick(by[(by.indexOf(open ?? '') + 1) % by.length], false)
  }, [open, model, claim, pick])
  const peek = useCallback((id: string) => { setCur(id); const fl = model.rows.get(id)?.flight; if (fl) setFolded((f) => (f[fl] ? { ...f, [fl]: false } : f)); window.setTimeout(() => rungEl(id)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 40) }, [model])

  // Laying thread: pull the diamond at a rung's right end onto a square to claim it, or onto another rung to wait behind it.
  const startLay = useCallback((id: string, ev: React.PointerEvent) => {
    const r = model.rows.get(id)
    if (!waits(r) || ev.button !== 0) return
    ev.preventDefault(); ev.stopPropagation()
    const x0 = ev.clientX, y0 = ev.clientY
    let raf = 0, moved = false
    const under = (e: PointerEvent) => { const t = document.elementFromPoint(e.clientX, e.clientY); const must = t?.closest('[data-must]')?.getAttribute('data-must'); const rung = t?.closest('[data-rung]')?.getAttribute('data-rung'); return must ? 'must:' + must : rung && rung !== id ? rung : null }
    const move = (e: PointerEvent) => { moved ||= Math.hypot(e.clientX - x0, e.clientY - y0) > 6; cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setLay({ from: id, x: e.clientX, y: e.clientY, over: under(e) })) }
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      cancelAnimationFrame(raf); setLay(null)
      if (!moved) return
      laid = true; window.setTimeout(() => { laid = false }, 60) // the click that follows a drag opens nothing
      const over = e.type === 'pointerup' ? under(e) : null
      if (over?.startsWith('must:')) void claim(r!, over.slice(5), 'add')
      else if (over && model.rows.get(over)) { cast({ verb: 'send', from: rungEl(id, '.joint'), to: rungEl(over, '.joint') }); void attempt(() => api.patchNode(p.id, id, { after: over }), `Rung ${id} now waits behind ${over}.`).then((ok) => ok && reload()) }
      else unravel({ x: e.clientX, y: e.clientY })
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  }, [model, claim, p.id, reload])

  const speak = useCallback((text: string) => { setDock(true); setDraft((d) => ({ text, n: (d?.n ?? 0) + 1 })) }, [])

  // A flight that finishes while you watch rings out: foot, fifth, octave.
  const was = useRef<Record<string, Mark>>({})
  useEffect(() => {
    for (const f of model.flights) {
      if (was.current[f.n.id] && was.current[f.n.id] !== 'done' && f.mark === 'done') {
        ;[146.8, 220, 293.7].forEach((hz, i) => window.setTimeout(() => toll(hz), i * 190))
        strike(document.querySelector(`[data-flight="${CSS.escape(f.n.id)}"]`), 'gilt')
      }
      was.current[f.n.id] = f.mark
    }
  }, [model])

  // Keys: j k to climb, Enter to open, n for the next ready rung. The g chord is settled in the shell before these run.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || e.metaKey || e.ctrlKey || e.altKey || useHub.getState().palette || useHub.getState().compass || usePrefs.getState().touring) return
      const i = cur ? order.indexOf(cur) : -1
      const move = (d: number) => { const id = order[Math.max(0, Math.min(order.length - 1, i < 0 ? (d > 0 ? 0 : order.length - 1) : i + d))]; if (id) { e.preventDefault(); setCur(id); const bar = rungEl(id, '.rung-bar') as HTMLElement | null; bar?.focus({ preventScroll: true }); bar?.scrollIntoView({ block: 'nearest' }) } }
      if (e.key === 'j' || e.key === 'ArrowDown') move(1)
      else if (e.key === 'k' || e.key === 'ArrowUp') move(-1)
      else if (e.key === 'o' && cur) pick(cur)
      else if (e.key === 'Enter' && cur && !/^(BUTTON|A|SUMMARY)$/.test(el.tagName)) { e.preventDefault(); pick(cur) }
      else if (e.key === 'Escape' && open) pick(null)
      else if (e.key === 'e' && cur) { pick(cur, false); setAsk((a) => ({ id: cur, what: 'edit', n: (a?.n ?? 0) + 1 })) }
      else if (e.key === 'x' && cur && model.rows.get(cur)?.leaf) { pick(cur, false); setAsk((a) => ({ id: cur, what: 'cleave', n: (a?.n ?? 0) + 1 })) }
      else if (e.key === 'n' && model.next) pick(model.next.n.id, false)
      else if (e.key === 'a') { e.preventDefault(); setAdding(cur ? (model.rows.get(cur)?.flight ?? '') : '') }
      else if (e.key === 'y') setLens((l) => (l === 'yours' ? 'all' : 'yours'))
      else if (e.key === 'm') { e.preventDefault(); setDock((d) => !d) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [cur, open, order, model, pick])

  const hot = lay?.over ?? hover ?? cur ?? open
  const litMusts = useMemo(() => new Set(hot && !hot.startsWith('must:') ? model.rows.get(hot)?.n.specs ?? [] : []), [hot, model])
  const litKey = hot?.startsWith('must:') ? hot.slice(5) : null
  // Petitions that belong to this project but to no rung on the ladder are answered at camp.
  const asks = petitions.filter((q) => q.project === p.id && !(q.errand && model.rows.has(errands.find((e) => e.id === q.errand)?.node ?? '')))
  const chamber = (r: Row) => <Chamber key={r.n.id} p={p} r={r} model={model} ask={ask?.id === r.n.id ? ask : null} onSend={send} onSpeak={speak} onPeek={peek} onAdd={setAdding} reload={reload} onClose={() => pick(null)} />
  const count = (m: Mark) => model.leaves.filter((r) => r.mark === m).length
  const first = (m: Mark) => model.leaves.find((r) => r.mark === m)
  const mine = model.leaves.filter((r) => r.n.lane === 'you' && r.mark !== 'done')
  const bare = !!p.kept && !p.repo // no repository: no coding worker can run here

  if (!p.plan.length) return (
    <>
      <Empty title="No rungs yet." script="the first step is the brief" acts={<><button className="primary" onClick={() => speak('Interview me and draft a plan for this project.')}>Have the Senior interview you</button><button onClick={() => setAdding('')}>Add the first part by hand</button></>}>
        A plan is a ladder of small steps. The Senior can draft one from a short interview, or you can lay the first part yourself.
      </Empty>
      {adding !== undefined && <div className="stave"><AddNode project={p.id} parent={null} mine={bare} onDone={() => { setAdding(undefined); reload() }} /></div>}
      <SeniorDock id={p.id} name={p.name} open={dock} setOpen={setDock} draft={draft} speak={speak} />
    </>
  )

  return (
    <>
      <TrackBar p={p} onPick={(id) => pick(id, false)} onSpeak={speak} />
      <Frieze p={p} model={model} hot={hot} onPick={pick} onHover={hoverRung} />
      <div className="camp plaque">
        <div className="camp-needs">
          {count('blocked') > 0 && <button className="need m-blocked" onClick={() => pick(first('blocked')!.n.id, false)}><Joint mark="blocked" size={16} /> {count('blocked')} blocked on you</button>}
          {count('review') > 0 && <button className="need m-review" onClick={() => pick(first('review')!.n.id, false)}><Joint mark="review" size={16} /> {count('review')} to seal</button>}
          {mine.length > 0 && <button className="need" onClick={() => pick(mine[0].n.id, false)}><Joint mark="ready" lane="you" size={16} /> {mine.length} yours to do</button>}
          {count('working') > 0 && <button className="need m-working" onClick={() => pick(first('working')!.n.id, false)}><Ophan state="working" size={16} /> {count('working')} turning</button>}
          {!model.yours.length && !count('working') && <span className="dim">Nothing is waiting on you.</span>}
        </div>
        <div className="camp-next">
          {bare
            ? <><span className="dim">No repository is attached, so steps here are yours or the Senior's.</span><button className="chip" onClick={() => speak('What should happen next on this project, and is there anything you can look into for me?')}>Ask the Senior what is next</button></>
            : model.next
            ? <><span className="dim">Next ready</span><button className="link" onClick={() => pick(model.next!.n.id, false)}><code>{model.next.n.id}</code> {model.next.n.title}</button><button className="primary small" data-wakes onClick={() => void send(model.next!)}>Send</button></>
            : <><span className="dim">No rung is ready to send.</span><button className="chip" onClick={() => speak('Which rung should be made ready next, and what is it missing?')}>Ask the Senior what is next</button></>}
        </div>
        <div className="lens" role="radiogroup" aria-label="Which rungs to show">
          {([['all', 'All', 'Every rung'], ['live', 'Live', 'Only what is moving or ready to send'], ['yours', 'Yours', 'Only what is waiting on you (y)']] as [Lens, string, string][]).map(([v, label, hint]) => <button key={v} role="radio" aria-checked={lens === v} className={lens === v ? 'on' : ''} title={hint} onClick={() => setLens(v)}>{label}</button>)}
        </div>
      </div>
      {gaps && !gaps.ok && <Gaps id={p.id} g={gaps} />}
      {asks.map((q) => <details key={q.id} className={`ask plaque ${q.undoable ? '' : 'grave'}`}><summary><Icon name="altar" size={16} className="red" /><span className="who">{q.from.name} asks</span><b>{q.question}</b><em>answer here</em></summary><BlockingPetition p={q} /></details>)}

      <div className={`ladder-grid ${p.specs.length ? '' : 'no-loom'}`}>
        <div className="stave" role="tree" aria-label={`The plan of ${p.name}`}>
          {flights.map(({ f, lone, isFolded, items }) => (
            <section key={f.n.id} className={`flight m-${f.mark} ${isFolded ? 'folded' : ''} ${lone ? 'lone' : ''}`}>
              {!lone && (
                <header className="flight-head" data-flight={f.n.id}>
                  <button className="flight-bar" aria-expanded={!isFolded} onClick={() => setFolded((s) => ({ ...s, [f.n.id]: !isFolded }))} title={isFolded ? 'Unfold this flight' : 'Fold this flight'}>
                    <span className="num">{f.mark === 'done' ? '✠' : f.n.id}</span>
                    <span className="t">{f.n.title}</span>
                    <span className="ticks" aria-hidden>{f.leaves.map((r) => <i key={r.n.id} className={`m-${r.mark}`} />)}</span>
                    <span className="count">{f.mark === 'done' ? `${f.leaves.length} rungs sealed` : `${f.done} of ${f.leaves.length}`}</span>
                  </button>
                  <span className="flight-more">
                    <button className="ghost icon-btn" aria-label={`Add a rung to flight ${f.n.id}`} title="Add a rung to this flight (a)" onClick={() => { setFolded((x) => ({ ...x, [f.n.id]: false })); setAdding(f.n.id) }}><Icon name="plus" size={14} /></button>
                    <button className="ghost icon-btn" aria-label={`Open the contract of flight ${f.n.id}`} title="This flight's own contract" onClick={() => pick(f.n.id)}><Icon name="settings" size={14} /></button>
                  </span>
                </header>
              )}
              {!lone && open === f.n.id && chamber({ n: f.n, depth: 0, leaf: false, mark: f.mark, flight: f.n.id, at: f.leaves[0]?.at ?? 0 })}
              {!isFolded && (
                <div className="flight-body">
                  {items.map((it) => Array.isArray(it)
                    ? <button key={'run:' + it[0].n.id} className="run" onClick={() => setRuns((s) => new Set(s).add(it[0].n.id))} title="Unfold these"><span className="joint"><Joint mark="done" /></span>{it.length} sealed rungs<span className="dim">{it[0].n.id} to {it[it.length - 1].n.id}</span></button>
                    : <RungRow key={it.n.id} r={it} open={open === it.n.id} cur={cur === it.n.id} lit={hover === it.n.id || lay?.over === it.n.id || (!!litKey && it.n.specs.includes(litKey))} onPick={pick} onHover={hoverRung} onCur={setCur} onLay={startLay}>{open === it.n.id ? chamber(it) : null}</RungRow>)}
                  {adding === f.n.id && <AddNode project={p.id} parent={f.n.id} mine={bare} onDone={() => { setAdding(undefined); reload() }} />}
                </div>
              )}
            </section>
          ))}
          {!flights.length && <p className="dim pad">Nothing matches this lens. <button className="link" onClick={() => setLens('all')}>Show every rung</button></p>}
          {adding === ''
            ? <AddNode project={p.id} parent={null} mine={bare} onDone={() => { setAdding(undefined); reload() }} />
            : lens === 'all' && <button className="ghost add-rung add-flight" onClick={() => setAdding('')}><Icon name="plus" size={13} /> add a flight</button>}
          <p className="keys-hint"><kbd>j</kbd> <kbd>k</kbd> climb · <kbd>Enter</kbd> open · <kbd>n</kbd> next ready · <kbd>e</kbd> rewrite · <kbd>x</kbd> cleave · <kbd>a</kbd> add · <kbd>y</kbd> yours · <kbd>m</kbd> Senior · drag a waiting rung's right diamond onto a spec square to claim it, or onto another rung to wait behind it</p>
        </div>
        {p.specs.length > 0 && <Loom id={p.id} specs={p.specs} lit={litMusts} hot={litKey} claimFor={open && waits(model.rows.get(open)) ? open : null} onHover={hoverRung} onMust={onMust} />}
        <Threads hot={hot} model={model} lay={lay} />
      </div>
      <SeniorDock id={p.id} name={p.name} open={dock} setOpen={setDock} draft={draft} speak={speak} />
    </>
  )
}

// ── The frieze: the whole climb in one look ─────────────────────────────────
function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el); setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

const star = (r: number, r2: number, n: number) => 'M' + Array.from({ length: n * 2 }, (_, i) => { const a = (Math.PI * i) / n - Math.PI / 2, q = i % 2 ? r2 : r; return `${(Math.cos(a) * q).toFixed(2)},${(Math.sin(a) * q).toFixed(2)}` }).join('L') + 'Z'

const Frieze = memo(function Frieze({ p, model, hot, onPick, onHover }: { p: ProjectDetail; model: Model; hot: string | null; onPick: (id: string, toggle?: boolean) => void; onHover: (id: string | null) => void }) {
  const [ref, W] = useWidth<HTMLDivElement>()
  const small = W < 620
  const H = small ? 116 : 156
  const geo = useMemo(() => {
    if (!W) return null
    const A = { x: 34, y: H - 40 }, B = { x: W - (small ? 92 : 156), y: 40 }
    const gap = 0.9, units = Math.max(1, model.leaves.length + gap * Math.max(0, model.flights.length - 1))
    const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy)
    const px = -dy / len, py = dx / len // across the rails, pointing down and to the right
    const at = (u: number) => ({ x: A.x + (dx * u) / units, y: A.y + (dy * u) / units })
    let u = 0
    const flights = model.flights.map((f) => { const a = at(u); const ticks = f.leaves.map((r) => { const c = at(u + 0.5); u += 1; return { r, ...c } }); const b = at(u); u += gap; return { f, a, b, ticks } })
    // The mountain under the ladder: a ridge that follows the climb, then falls away past the summit.
    const ridge = Array.from({ length: 12 }, (_, i) => { const c = at((units * i) / 11), k = 15 + 9 * (((i * 37) % 5) / 4); return `${(c.x + px * k).toFixed(1)},${(c.y + py * k).toFixed(1)}` })
    const hill = `M0,${H}L0,${A.y + 12}L${ridge.join('L')}L${B.x + 54},${B.y + 30}L${W},${Math.round(H * 0.62)}L${W},${H}Z`
    return { A, B, px, py, flights, hill, slot: len / units }
  }, [W, H, small, model])
  const cov = model.musts.total ? model.musts.verified / model.musts.total : 0
  const hotRow = hot && !hot.startsWith('must:') ? model.rows.get(hot) : undefined
  const tally = `${model.done} of ${model.leaves.length} rungs sealed`
  return (
    <div className="frieze" ref={ref} style={{ minHeight: H }}>
      <p className="frieze-cap">
        {hotRow ? <><code>{hotRow.n.id}</code> <b>{hotRow.n.title}</b><em>{MARK[hotRow.mark]}</em></> : <><i>{p.goals[0] ?? 'The summit is whatever the brief says it is.'}</i><em>{tally}</em></>}
      </p>
      {geo && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`The climb: ${tally}`}>
          <defs><linearGradient id="hill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#241d1f" stopOpacity=".8" /><stop offset="1" stopColor="#0d0b0c" stopOpacity="0" /></linearGradient></defs>
          <path d={geo.hill} className="hill" />
          <a className="foot" {...linkProps(`/labors/${p.id}/brief`)}><path d={`M${geo.A.x - 20},${geo.A.y + 13}H${geo.A.x + 16}M${geo.A.x - 14},${geo.A.y + 18}H${geo.A.x + 10}`} /><text x={geo.A.x - 20} y={geo.A.y + 30}>the brief</text><title>The foot of the ladder is the brief: what this project is for</title></a>
          {[-1, 1].map((s) => <path key={s} className="f-through" d={`M${(geo.A.x + geo.px * 6.5 * s).toFixed(1)},${(geo.A.y + geo.py * 6.5 * s).toFixed(1)}L${(geo.B.x + geo.px * 6.5 * s).toFixed(1)},${(geo.B.y + geo.py * 6.5 * s).toFixed(1)}`} />)}
          {geo.flights.map(({ f, a, b, ticks }) => (
            <g key={f.n.id} className={`f-flight m-${f.mark}`}>
              {[-1, 1].map((s) => <path key={s} className="f-rail" d={`M${(a.x + geo.px * 6.5 * s).toFixed(1)},${(a.y + geo.py * 6.5 * s).toFixed(1)}L${(b.x + geo.px * 6.5 * s).toFixed(1)},${(b.y + geo.py * 6.5 * s).toFixed(1)}`} />)}
              {!small && <text className="f-num" x={(a.x + b.x) / 2 + geo.px * 22} y={(a.y + b.y) / 2 + geo.py * 22 + 4} textAnchor="middle">{f.n.id}<title>{f.n.title}</title></text>}
              {ticks.map(({ r, x, y }) => (
                <g key={r.n.id} className={`tick m-${r.mark} ${hot === r.n.id ? 'hot' : ''}`} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`} onClick={() => onPick(r.n.id, false)} onPointerEnter={() => onHover(r.n.id)} onPointerLeave={() => onHover(null)}>
                  <title>{`${r.n.id} ${r.n.title}: ${MARK[r.mark]}`}</title>
                  <rect x={-Math.max(5, geo.slot / 2)} y={-22} width={Math.max(10, geo.slot)} height={44} className="hit" />
                  <path className="bar" d={`M${(-geo.px * 6.5).toFixed(1)},${(-geo.py * 6.5).toFixed(1)}L${(geo.px * 6.5).toFixed(1)},${(geo.py * 6.5).toFixed(1)}`} />
                  <g transform={`translate(${(-geo.px * 15).toFixed(1)},${(-geo.py * 15).toFixed(1)})`}>
                    {r.mark === 'working' && <g className="wheel"><circle r="4.2" /><path d="M0,-4.2V4.2M-4.2,0H4.2" /></g>}
                    {r.mark === 'review' && <path className="starlet" d={star(5.4, 2, 4)} />}
                    {r.mark === 'blocked' && <path className="hook" d="M-2.6,-5V1.4a2.6,2.6 0 0 0 5.2,0V-.6" />}
                  </g>
                  <circle r="9" className="halo" />
                </g>
              ))}
            </g>
          ))}
          <g className="summit" data-aether="summit" transform={`translate(${geo.B.x + (small ? 46 : 70)},${geo.B.y - 2})`}>
            {!plain && Array.from({ length: 7 }, (_, i) => { const a = Math.PI * (1.12 + (0.76 * i) / 6); return <path key={i} className={i < Math.round(cov * 7) ? 'ray lit' : 'ray'} d={`M${(Math.cos(a) * 25).toFixed(1)},${(Math.sin(a) * 25).toFixed(1)}L${(Math.cos(a) * 33).toFixed(1)},${(Math.sin(a) * 33).toFixed(1)}`} /> })}
            {plain
              // the plain look's summit: a ring that closes as requirements are verified
              ? <><circle r="15" className="gauge-track" /><circle r="15" className="gauge-fill" pathLength={100} strokeDasharray={`${(cov * 100).toFixed(1)} 100`} transform="rotate(-90)" /><text y="4" textAnchor="middle" className="gauge-n">{Math.round(cov * 100)}%</text></>
              : <><path className="lid" d="M-30,0Q0,-20 30,0Q0,20 -30,0Z" />
                <circle r="11" className="iris" />
                <circle r="11" className="verified" style={{ transform: `scale(${Math.sqrt(cov).toFixed(3)})` }} />
                <circle r="2.6" className="pupil" /></>}
            <text y="34" textAnchor="middle">{model.musts.total ? `${model.musts.verified} of ${model.musts.total} musts` : 'no specs yet'}</text>
            {model.musts.total > 0 && <text y="46" textAnchor="middle" className="sub">verified</text>}
            <title>The summit: the eye fills as each must line of the specs is verified by a passing seal</title>
          </g>
        </svg>
      )}
    </div>
  )
})

// ── A rung ──────────────────────────────────────────────────────────────────
/** What hangs on the left rail: the rung's state, or whose it is while it waits. */
function Joint({ mark, lane = 'agent', size = 20 }: { mark: Mark; lane?: PlanNode['lane']; size?: number }) {
  if (mark === 'working') return <Ophan state="working" size={size} />
  const waiting = mark === 'todo' || mark === 'ready' || mark === 'chained'
  return (
    <svg className={`joint-glyph m-${mark}`} viewBox="-10 -10 20 20" width={size} height={size} aria-hidden>
      {mark === 'done' && <path d={plain ? 'M-5,0.5L-1.5,4L5.5,-4' : 'M0,-6.5V6.5M-4.4,-2H4.4M-1.6,-6.5H1.6M-1.6,6.5H1.6M-4.4,-3.4V-.6M4.4,-3.4V-.6'} />}
      {mark === 'review' && <path d={plain ? 'M-4.5,7V-6.5H5.5L3,-3L5.5,0.5H-4.5' : star(7.4, 3.2, 8)} />}
      {mark === 'blocked' && (plain ? <path d="M0,-6.5L7,5.5H-7ZM0,-2V1.6M0,3.7V3.8" /> : <><path d="M-3,-7V2.2a3.4,3.4 0 0 0 6.8,0V-1" /><circle cx="3.8" cy="-4.6" r="1.3" className="dot" /></>)}
      {waiting && lane === 'you' && <><circle cy="-3.4" r="2.6" /><path d="M-5.4,6.4a5.4,5.4 0 0 1 10.8,0" /></>}
      {waiting && lane === 'research' && <><circle cx="-1.2" cy="-1.2" r="4.4" /><path d="M2,2L6.4,6.4" /></>}
      {waiting && lane === 'agent' && (plain ? <circle r="6" /> : <path d="M0,-6.5L6.5,0L0,6.5L-6.5,0Z" />)}
      {mark === 'ready' && lane === 'agent' && <circle r="1.7" className="dot" />}
      {mark === 'chained' && lane === 'agent' && <path d="M-2.6,0H2.6" />}
    </svg>
  )
}

const RungRow = memo(function RungRow({ r, open, cur, lit, onPick, onHover, onCur, onLay, children }: { r: Row; open: boolean; cur: boolean; lit: boolean; onPick: (id: string) => void; onHover: (id: string | null) => void; onCur: (id: string) => void; onLay: (id: string, e: React.PointerEvent) => void; children?: ReactNode }) {
  const n = r.n
  const pullable = r.leaf && (r.mark === 'todo' || r.mark === 'ready' || r.mark === 'chained')
  const loud = r.mark === 'working' || r.mark === 'review' || r.mark === 'blocked' || r.mark === 'ready'
  return (
    <div className={`rung m-${r.mark} ${r.leaf ? 'leaf' : 'branch'} ${open ? 'open' : ''} ${cur ? 'cur' : ''} ${lit ? 'lit' : ''}`} data-rung={n.id} style={{ ['--d' as any]: Math.max(0, r.depth - 1) }} role="treeitem" aria-expanded={open}>
      <button className="rung-bar" onClick={() => onPick(n.id)} onFocus={() => onCur(n.id)} onPointerEnter={() => onHover(n.id)} onPointerLeave={() => onHover(null)}>
        <span className="joint"><Joint mark={r.mark} lane={n.lane} /></span>
        <code>{n.id}</code>
        <span className="t">{n.title}</span>
        <StepFacts n={n} />
        {r.chain && <em className="tag" title={`Waits until rung ${r.chain} is sealed`}>after {r.chain}</em>}
        {n.lane !== 'agent' && <em className="tag lane" title={n.lane === 'you' ? 'This one is yours to do, not an agent\'s' : 'Research first: an agent reports and recommends, and changes no code'}>{n.lane === 'you' ? 'yours' : 'research'}</em>}
        {n.size === 'l' && <em className="tag big" title="Large. Consider cleaving it in two (x)">L</em>}
        {n.specs.length > 0 && <span className="pips" title={`Delivers ${n.specs.join(', ')}`}>{n.specs.map((s) => <i key={s} />)}</span>}
        {loud && <span className="word">{MARK[r.mark]}</span>}
        <i className={`joint-r ${pullable ? 'pull' : ''}`} onPointerDown={pullable ? (e) => onLay(n.id, e) : undefined} title={pullable ? 'Pull a thread from here onto a spec square to claim it, or onto another rung to wait behind it' : undefined} />
      </button>
      {children}
    </div>
  )
})

// ── The chamber: a rung opened where it hangs ───────────────────────────────
type Buf = { title: string; outcome: string; done_when: string; lane: PlanNode['lane']; size: string; after: string; specs: string[] }
const snap = (n: PlanNode): Buf => ({ title: n.title, outcome: n.outcome, done_when: n.done_when ?? '', lane: n.lane, size: n.size ?? '', after: n.after ?? '', specs: n.specs })

/** The cloud workers this hub can really hire: installed and switched on. Asked once, then remembered for the page. */
let hireList: Promise<WorkerInfo[]> | null = null
function useHires(): WorkerInfo[] {
  const [list, setList] = useState<WorkerInfo[]>([])
  useEffect(() => {
    let live = true
    hireList ??= api.workers().then((ws) => ws.filter((w) => w.where === 'cloud' && w.installed && w.enabled)).catch(() => { hireList = null; return [] })
    void hireList.then((ws) => live && setList(ws))
    return () => { live = false }
  }, [])
  return list
}

function Chamber({ p, r, model, ask, onSend, onSpeak, onPeek, onAdd, reload, onClose }: { p: ProjectDetail; r: Row; model: Model; ask: Ask; onSend: (r: Row, worker?: string) => Promise<void>; onSpeak: (text: string) => void; onPeek: (id: string) => void; onAdd: (flight: string) => void; reload: () => void; onClose: () => void }) {
  const n = r.n
  const tick = useHub((s) => s.tick.errand ?? 0)
  const petitions = useHub((s) => s.altar?.petitions) ?? NO_PETITIONS
  const [e, setE] = useState<ErrandDetail | null>(null)
  const [buf, setBuf] = useState<Buf>(() => snap(n))
  const base = useRef(JSON.stringify(snap(n)))
  const [cleave, setCleave] = useState<[string, string] | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const [say, setSay] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const hires = useHires()
  const canWrite = useHub((s) => s.me?.actor.role !== 'viewer')
  const now = JSON.stringify(snap(n))
  const waiting = r.mark === 'todo' || r.mark === 'ready' || r.mark === 'chained'
  // Once a rung is under way its contract is read, not rewritten, unless you ask.
  const [rewriting, setRewriting] = useState(waiting || !r.leaf)
  const [busy, setBusy] = useState(false)
  // `base` is the hub's copy the buffer was made from. While you are writing it stays put, so the hub
  // changing underneath neither throws away your words nor gets overwritten by fields you did not touch.
  useEffect(() => { if (JSON.stringify(buf) === base.current) { setBuf(snap(n)); base.current = now } }, [now])
  useEffect(() => { if (!n.errand) { setE(null); return } let live = true; api.errand(n.errand).then((d) => live && setE(d)).catch(() => {}); return () => { live = false } }, [n.errand, tick])
  useEffect(() => { if (!ask) return; if (ask.what === 'edit') { setRewriting(true); window.setTimeout(() => { title.current?.focus(); title.current?.select() }, 0) } else setCleave([`${n.title}: first half`, `${n.title}: second half`]) }, [ask?.n])
  const dirty = JSON.stringify(buf) !== base.current
  const set = <K extends keyof Buf>(k: K, v: Buf[K]) => setBuf((b) => ({ ...b, [k]: v }))
  const save = async () => {
    const was = JSON.parse(base.current) as Buf, patch: Record<string, unknown> = {}
    for (const k of Object.keys(buf) as (keyof Buf)[]) if (JSON.stringify(buf[k]) !== JSON.stringify(was[k])) patch[k] = buf[k] === '' && k !== 'title' && k !== 'outcome' ? null : buf[k]
    cast({ verb: 'send', to: rungEl(n.id, '.joint') })
    if (await attempt(() => api.patchNode(p.id, n.id, patch), 'The rung is rewritten.')) { base.current = JSON.stringify(buf); reload() }
  }
  const blocking = petitions.filter((q) => q.errand && q.errand === n.errand)
  const stale = e && (e.state === 'queued' || e.state === 'stopped' || e.state === 'failed')
  const musts = p.specs.flatMap((s) => s.musts.map((m) => ({ key: `${s.id}#${m.id}`, text: m.text })))
  const others = [...model.rows.values()].filter((x) => x.n.id !== n.id && !x.n.id.startsWith(n.id + '.'))
  const markDone = async () => { cast({ verb: 'send', to: rungEl(n.id, '.joint'), silent: true }); toll(pitch(r.at)); if (await attempt(() => api.patchNode(p.id, n.id, { status: 'done' }), 'Marked done.')) reload() }
  const approve = async () => { const ok = await attempt(() => api.errandAct(n.errand!, 'approve')); if (ok) { useHub.getState().toast(keptWord(e?.seal), 'seal'); useHub.getState().refresh('errands', 'altar', 'projects'); reload() } }

  return (
    <div className={`chamber ${rewriting ? '' : 'reading'}`} onKeyDown={(ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && dirty) { ev.preventDefault(); void save() }
      // Esc steps back once: out of a cleave, out of a field you have written in, and otherwise closes the rung.
      else if (ev.key === 'Escape') { ev.stopPropagation(); if (cleave) setCleave(null); else if (reason !== null) setReason(null); else if (dirty) (ev.target as HTMLElement).blur(); else onClose() }
    }}>
      {!rewriting ? (
        <div className="contract read">
          <h4>The contract <span className="spacer" /><button className="chip" onClick={() => { setRewriting(true); window.setTimeout(() => title.current?.focus(), 0) }} title="Change what this rung promises (e)">Rewrite <kbd>e</kbd></button></h4>
          <p className="outcome">{n.outcome || <span className="dim">Nobody wrote what is true when this is done.</span>}</p>
          {n.done_when && <p className="fact"><span>Proved by</span><code>{n.done_when}</code></p>}
          {n.specs.length > 0 && <p className="fact"><span>Delivers</span>{n.specs.map((k) => n.orphanedSpecs?.includes(k) ? <span key={k} className="chip dead" title="This must was removed from its spec">{k}</span> : <span key={k} className="chip lit" title={musts.find((m) => m.key === k)?.text}>{k}</span>)}</p>}
          {(n.orphan || !!n.orphanedSpecs?.length) && <p className="fact orphan"><span>Left behind</span><span>{n.orphanedSpecs?.length ? `${n.orphanedSpecs.join(', ')} ${n.orphanedSpecs.length === 1 ? 'was' : 'were'} removed from the spec, so this rung delivers something nobody asks for any more.` : 'A must it delivered was removed from the spec.'} <button className="link" onClick={() => void attempt(() => api.patchNode(p.id, n.id, { specs: n.specs.filter((k) => !n.orphanedSpecs?.includes(k)) }), 'It no longer cites what was removed.').then((r) => r && reload())}>Let go of {n.orphanedSpecs?.length === 1 ? 'it' : 'them'}</button></span></p>}
          {n.after && <p className="fact"><span>Waited behind</span><button className="link" onClick={() => onPeek(n.after!)}><code>{n.after}</code> {model.rows.get(n.after)?.n.title}</button></p>}
          {n.body && <details className="body"><summary>Notes on this rung</summary><Md src={n.body} /></details>}
        </div>
      ) : (
      <form className="contract" onSubmit={(ev) => { ev.preventDefault(); if (dirty) void save() }}>
        <h4>The contract <small>write on it and it changes</small></h4>
        <label className="field wide"><span>Title</span><input ref={title} value={buf.title} onChange={(ev) => set('title', ev.target.value)} required /></label>
        <label className="field wide"><span>True when done</span><textarea rows={2} value={buf.outcome} placeholder="One sentence that is plainly true or false" onChange={(ev) => set('outcome', ev.target.value)} /></label>
        {r.leaf && <>
          <label className="field wide"><span>Proved by</span><input className={buf.lane === 'you' ? '' : 'mono'} value={buf.done_when} placeholder={buf.lane === 'you' ? 'what shows it: a certificate, a photo, a reading on the meter' : 'a command that exits 0, like: npm test -- seal'} onChange={(ev) => set('done_when', ev.target.value)} /></label>
          <div className="field wide"><span>Who climbs it</span><div className="seg">{([['agent', 'an agent'], ['research', 'research first'], ['you', 'you']] as const).map(([v, l]) => <button type="button" key={v} className={buf.lane === v ? 'on' : ''} onClick={() => set('lane', v)}>{l}</button>)}</div></div>
          <div className="field wide"><span>Size</span><div className="seg">{([['', 'unsized'], ['s', 'small'], ['m', 'medium'], ['l', 'large']] as const).map(([v, l]) => <button type="button" key={v} className={buf.size === v ? 'on' : ''} onClick={() => set('size', v)}>{l}</button>)}</div></div>
          <label className="field wide"><span>Waits behind</span><select value={buf.after} onChange={(ev) => set('after', ev.target.value)}><option value="">nothing</option>{others.map((x) => <option key={x.n.id} value={x.n.id}>{x.n.id} {x.n.title}</option>)}</select></label>
          <div className="field wide"><span>Delivers</span>
            <div className="delivers">
              {buf.specs.map((s) => <button type="button" key={s} className="chip lit" title={`${musts.find((m) => m.key === s)?.text ?? ''} (click to let go of it)`} onClick={() => set('specs', buf.specs.filter((x) => x !== s))}>{s} <em>×</em></button>)}
              {musts.length > 0
                ? <select value="" aria-label="Claim a must line" onChange={(ev) => ev.target.value && set('specs', [...buf.specs, ev.target.value])}><option value="">claim a must…</option>{musts.filter((m) => !buf.specs.includes(m.key)).map((m) => <option key={m.key} value={m.key}>{m.key}: {m.text.slice(0, 70)}</option>)}</select>
                : <small className="dim">This project has no specs to deliver yet.</small>}
            </div>
          </div>
        </>}
        {dirty && <div className="save-bar"><button className="primary">Rewrite the {r.leaf ? 'rung' : 'flight'}</button><button type="button" className="ghost" onClick={() => setBuf(snap(n))}>Discard</button><small className="dim">Ctrl Enter</small></div>}
        {n.body && <details className="body"><summary>Notes on this rung</summary><Md src={n.body} /></details>}
      </form>
      )}

      <div className="chamber-live">
        <h4><span className="joint"><Joint mark={r.mark} lane={n.lane} /></span>{r.leaf ? MARK[r.mark] : `${model.flights.find((f) => f.n.id === n.id)?.done ?? 0} rungs sealed in this flight`}<span className="spacer" /><button className="ghost icon-btn" onClick={onClose} aria-label="Close this rung (Esc)" title="Close (Esc)"><Icon name="x" size={14} /></button></h4>

        {cleave ? (
          <form className="cleave" onSubmit={async (ev) => { ev.preventDefault(); if (busy) return; setBusy(true); cast({ verb: 'summon', to: rungEl(n.id, '.joint') }); let made = 0; for (const t of cleave) { if (await attempt(() => api.addNode(p.id, { parent: n.id, title: t, outcome: n.outcome, lane: n.lane }))) made++; else break } setBusy(false); if (made) { setCleave(null); useHub.getState().toast(made === 2 ? `Rung ${n.id} is now two.` : `Only the first half was made. Add the second under ${n.id} by hand.`, made === 2 ? 'info' : 'error'); reload() } }}>
            <p>Cleaving makes this rung a small flight of two. Each half gets its own errand, and this one is done when both are.</p>
            <input autoFocus value={cleave[0]} onChange={(ev) => setCleave([ev.target.value, cleave[1]])} required />
            <input value={cleave[1]} onChange={(ev) => setCleave([cleave[0], ev.target.value])} required />
            <div className="start"><button className="primary" disabled={busy}>Cleave it</button><button type="button" className="ghost" onClick={() => setCleave(null)}>Cancel</button></div>
          </form>
        ) : !r.leaf ? (
          <p className="dim">A flight is a part of the plan. It is finished when every rung under it is sealed; it gets no errand of its own.</p>
        ) : waiting && n.lane === 'you' ? (
          <>
            <p>This one is yours. No agent will take it. When it is true, say so and the ladder moves on.</p>
            <div className="start"><button className="primary" onClick={() => void markDone()}><Icon name="check" size={15} /> I did this</button></div>
          </>
        ) : waiting && !!p.kept && !p.repo ? (
          <>
            <p>{n.lane === 'research' ? 'This one is finding something out. The Senior can look into it and write back what it found.' : 'No repository is attached to this project, so no coding worker can take this. Make it yours, or have the Senior look into it.'}</p>
            <div className="start">
              <button className="primary" data-wakes onClick={() => onSpeak(`Look into step ${n.id} (${n.title}) for me: ${n.outcome || 'find out what it takes'}. Gather sources, tell me what you found and what you are unsure of, and update the step.`)}>Have the Senior look into it</button>
              <button className="ghost" onClick={() => void attempt(() => api.patchNode(p.id, n.id, { lane: 'you' }), 'It is yours now.').then((x) => x && reload())}>Make it mine</button>
            </div>
          </>
        ) : waiting ? (
          <>
            {r.mark === 'chained' && <p className="note">It waits behind <button className="link" onClick={() => onPeek(r.chain!)}><code>{r.chain}</code> {model.rows.get(r.chain!)?.n.title}</button>. You can still send it early.</p>}
            {r.mark === 'todo' && <p className="note">Nobody has marked it ready, so its contract may be thin. Read the left side before you send it.</p>}
            {stale && <p className="note">Its last errand {e!.state === 'queued' ? 'is queued' : e!.state}. <a {...linkProps('/errands/' + e!.id)}>Read what happened</a>.</p>}
            <div className="start">
              <button className="primary" data-wakes onClick={() => void onSend(r)}><Icon name="errands" size={15} /> {n.lane === 'research' ? 'Send for research' : stale ? 'Send a fresh errand' : 'Send an errand'}</button>
              {hires.map((w) => <button key={w.id} className="ghost" onClick={() => void onSend(r, w.id)} title={`Hire ${w.label} from the cloud for this rung only${w.note ? `. ${w.note}` : ''}`}>hire {w.label}</button>)}
              <small className="dim">The default <Word id="worker">worker</Word> is local and costs nothing{hires.length ? '; a cloud one is hired for this rung only' : ''}. You stay here; it reports back on this rung.</small>
            </div>
          </>
        ) : r.mark === 'working' ? (
          <>
            {e && <p className="spent"><em>{e.worker}{e.model ? ` · ${e.model}` : ''}</em> {Math.round(e.spent.minutes)} min · {Math.round(e.spent.tokens / 1000)}k tokens{e.checklist.length > 0 && <> · step {e.checklist.filter((c) => c.done).length} of {e.checklist.length}</>}</p>}
            <div className="mini-stream">{e ? group(e.messages).slice(-4).map((m) => Array.isArray(m) ? <div key={m[0].id} className="line tool"><code>{m.length} tool calls</code></div> : <Line key={m.id} m={m} />) : <p className="dim">Listening…</p>}</div>
            <form className="speak" onSubmit={async (ev) => { ev.preventDefault(); const t = say.trim(); if (!t || !n.errand) return; setSay(''); cast({ verb: 'send', to: rungEl(n.id, '.mini-stream') }); await attempt(() => api.errandSay(n.errand!, t)) }}>
              <input value={say} placeholder="Speak into it. The Scryer relays your words." onChange={(ev) => setSay(ev.target.value)} />
              <button className="primary icon-btn" disabled={!say.trim()} aria-label="Send"><Icon name="send" size={16} /></button>
            </form>
            <div className="start"><a className="chip" {...linkProps('/errands/' + n.errand)}><Icon name="errands" size={13} /> the whole errand</a><button className="ghost" onClick={() => { cast({ verb: 'banish', from: rungEl(n.id, '.joint') }); void attempt(() => api.errandAct(n.errand!, 'stop'), 'Stopped.').then(reload) }}>Stop it</button></div>
          </>
        ) : r.mark === 'blocked' ? (
          <>
            {blocking.map((q) => <BlockingPetition key={q.id} p={q} to={`[data-rung="${n.id}"] .joint`} />)}
            {!blocking.length && <><div className="mini-stream">{e?.messages.slice(-2).map((m) => <Line key={m.id} m={m} />)}</div><p className="dim">It is waiting on something. {n.errand && <a {...linkProps('/errands/' + n.errand)}>Read its errand</a>}</p></>}
          </>
        ) : r.mark === 'review' ? (
          <>
            {!e?.seal && <Md src={e?.summary ?? 'The work is finished and waits for your eye.'} className="told" />}
            {e?.seal && <SealCard seal={e.seal} bare errand={n.errand} />}
            {e?.diff && <details className="changes"><summary>What changed</summary><Diff text={e.diff} /></details>}
            {reason === null ? (
              <div className="start">
                <KeepWork seal={e?.seal} to="summit" onKeep={() => void approve()} />
                <button className="ghost" onClick={() => setReason('')}>Send back</button>
                <KeepNote seal={e?.seal} />
              </div>
            ) : (
              <form className="cleave" onSubmit={async (ev) => { ev.preventDefault(); cast({ verb: 'send', to: rungEl(n.id, '.joint') }); if (await attempt(() => api.errandReject(n.errand!, reason), 'Sent back with your words.')) { setReason(null); reload() } }}>
                <textarea autoFocus rows={3} placeholder="What is wrong with it?" value={reason} onChange={(ev) => setReason(ev.target.value)} required />
                <div className="start"><button className="primary">Send back</button><button type="button" className="ghost" onClick={() => setReason(null)}>Cancel</button></div>
              </form>
            )}
          </>
        ) : (
          <>
            {p.ledger.filter((l) => l.node === n.id).map((l, i) => <p key={i} className="receipt"><Rubric /> {l.text} <time>{ago(l.ts)}</time></p>)}
            {e?.seal && <SealCard seal={e.seal} bare errand={n.errand} />}
            {!e?.seal && !p.ledger.some((l) => l.node === n.id) && <p className="dim">Sealed. It left no receipt behind.</p>}
            {n.errand && <div className="start"><a className="chip" {...linkProps('/errands/' + n.errand)}><Icon name="errands" size={13} /> its errand</a></div>}
          </>
        )}

        {!cleave && r.leaf && <StepWorld p={p} n={n} reload={reload} canWrite={canWrite} />}
        {!cleave && (
          <div className="rites-row">
            {r.leaf && waiting && <button className="chip" onClick={() => setCleave([`${n.title}: first half`, `${n.title}: second half`])} title="Split this rung into two smaller ones (x)">Cleave in two</button>}
            {r.leaf && r.depth === 0 && waiting && <button className="chip" onClick={() => onAdd(n.id)} title="Make this a flight by putting a first rung under it (a)">Add a rung under it</button>}
            <button className="chip" onClick={() => onSpeak(`About ${r.leaf ? 'rung' : 'flight'} ${n.id} (${n.title}): `)} title="Ask this project's Senior about it (m)">Ask the Senior</button>
            {waiting && !n.errand && r.leaf && <HoldSeal small label="Strike it from the plan" onSeal={() => { cast({ verb: 'banish', from: rungEl(n.id) }); void attempt(() => api.deleteNode(p.id, n.id), 'Struck from the plan.').then(() => { onClose(); reload() }) }} />}
          </div>
        )}
        {!cleave && <FoldInto p={p} n={n} others={others} reload={reload} onClose={onClose} />}
        <Related kind="rung" id={`${p.id}:${n.id}`} bare />
      </div>
    </div>
  )
}

function AddNode({ project, parent, onDone, mine = false }: { project: string; parent: string | null; onDone: () => void; /** steps here are yours unless you say otherwise */ mine?: boolean }) {
  const [title, setTitle] = useState(''); const [outcome, setOutcome] = useState(''); const [check, setCheck] = useState(''); const [lane, setLane] = useState<PlanNode['lane']>(mine ? 'you' : 'agent'); const [due, setDue] = useState('')
  return (
    <form className="add-form" onKeyDown={(e) => { if (e.key === 'Escape') onDone() }} onSubmit={async (e) => { e.preventDefault(); cast({ verb: 'summon' }); if (await attempt(() => api.addNode(project, { parent: parent ?? undefined, title, outcome, done_when: check || undefined, ...(parent ? { lane, ...(due ? { due } : {}) } : mine ? { lane: 'you' as const } : {}) }), parent ? 'A rung is added.' : 'A flight is added.')) onDone() }}>
      <input autoFocus placeholder={parent ? 'What is this rung called?' : 'What is this part of the plan called?'} value={title} onChange={(e) => setTitle(e.target.value)} required />
      <input placeholder="True when done: one sentence that is plainly true or false" value={outcome} onChange={(e) => setOutcome(e.target.value)} required />
      {parent && <div className="add-who"><div className="seg" role="radiogroup" aria-label="Who does it">{([['agent', 'an agent'], ['research', 'research first'], ['you', 'you']] as const).map(([v, l]) => <button type="button" key={v} role="radio" aria-checked={lane === v} className={lane === v ? 'on' : ''} onClick={() => setLane(v)}>{l}</button>)}</div>{lane === 'you' && <label>due <input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>}</div>}
      {parent && lane !== 'you' && <input className="mono" placeholder="Proved by: a command that exits 0 (optional)" value={check} onChange={(e) => setCheck(e.target.value)} />}
      <button className="primary">Add {parent ? `to flight ${parent}` : 'a flight'}</button><button type="button" className="ghost" onClick={onDone}>Cancel</button>
    </form>
  )
}

// ── The loom: the specs beside the stave ────────────────────────────────────
const mustClass = (m: { verified: boolean; delivered: boolean; claimedBy: string[] }) => (m.verified ? 'verified' : m.delivered ? 'delivered' : m.claimedBy.length ? 'claimed' : '')

const Loom = memo(function Loom({ id, specs, lit, hot, claimFor, onHover, onMust }: { id: string; specs: Spec[]; lit: Set<string>; hot: string | null; /** the open rung that a click would claim for, if it can still be rewritten */ claimFor: string | null; onHover: (id: string | null) => void; onMust: (key: string, by: string[]) => void }) {
  const cap = hot ? specs.flatMap((s) => s.musts.map((m) => ({ key: `${s.id}#${m.id}`, m }))).find((x) => x.key === hot) : undefined
  return (
    <aside className={`loom plaque ${claimFor ? 'claiming' : ''}`}>
      <h4><Word id="spec">Specs</Word> <a className="dim" {...linkProps(`/labors/${id}/specs`)}>read them</a></h4>
      {specs.map((s) => (
        <div key={s.id} className="loom-spec">
          <span>{s.title}</span>
          <div className="cover">{s.musts.map((m) => { const key = `${s.id}#${m.id}`; return <button key={m.id} className={`cell ${mustClass(m)} ${lit.has(key) || hot === key ? 'lit' : ''}`} data-must={key} aria-label={`${key}: ${m.text}`} onPointerEnter={() => onHover('must:' + key)} onPointerLeave={() => onHover(null)} onFocus={() => onHover('must:' + key)} onBlur={() => onHover(null)} onClick={() => onMust(key, m.claimedBy)} /> })}</div>
        </div>
      ))}
      <p className="loom-cap">
        {cap
          ? <><code>{cap.key}</code> {cap.m.text} <em>{cap.m.verified ? 'Verified by a passing seal.' : cap.m.delivered ? 'Delivered, not yet verified.' : cap.m.claimedBy.length ? `Claimed by rung ${cap.m.claimedBy.join(', ')}.` : 'Nobody\'s yet. Open a waiting rung and click this square to claim it.'}</em></>
          : claimFor ? <>Click a square to claim it for rung <code>{claimFor}</code>, or to let go of one it holds. You can also pull a thread to it from the rung's right end.</>
          : <>Each square is one <i>must</i> line. Point at one to see which rungs carry it, or at a rung to see what it delivers.</>}
      </p>
      <p className="legend">{[['verified', 'verified'], ['delivered', 'delivered'], ['claimed', 'claimed'], ['', 'open']].map(([c, l]) => <span key={l}><i className={`cell ${c}`} /> {l}</span>)}</p>
    </aside>
  )
})

/** Threads from the rung under your hand to the musts it delivers, and a tendon to the rung it waits behind. Measured only while something is pointed at. */
function Threads({ hot, model, lay }: { hot: string | null; model: Model; lay: Lay | null }) {
  const [paths, setPaths] = useState<{ d: string; cls: string }[]>([])
  const svg = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const el = svg.current?.parentElement
    if (!el || !hot) { setPaths((p) => (p.length ? [] : p)); return }
    const measure = () => {
      const o = el.getBoundingClientRect()
      const mid = (q: Element | null) => { if (!q) return null; const b = q.getBoundingClientRect(); return b.width || b.height ? { x: b.left + b.width / 2 - o.left, y: b.top + b.height / 2 - o.top } : null }
      const cell = (key: string) => el.querySelector(`[data-must="${CSS.escape(key)}"]`)
      const edge = (el.querySelector('.loom')?.getBoundingClientRect().left ?? 0) - o.left
      const port = (c: Element | null) => { const m = mid(c); return m ? { x: edge, y: m.y } : null }
      const out: { d: string; cls: string }[] = []
      const link = (a: { x: number; y: number } | null, b: { x: number; y: number } | null, cls: string) => { if (a && b) { const mx = (a.x + b.x) / 2; out.push({ d: `M${a.x.toFixed(1)},${a.y.toFixed(1)}C${mx.toFixed(1)},${a.y.toFixed(1)} ${mx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`, cls }) } }
      if (hot.startsWith('must:')) {
        const key = hot.slice(5), c = cell(key)
        for (const r of model.rows.values()) if (r.n.specs.includes(key)) link(mid(rungEl(r.n.id, '.joint-r')), port(c), c?.classList.contains('verified') ? 'gilt' : 'bone')
      } else {
        const r = model.rows.get(hot)
        for (const key of r?.n.specs ?? []) { const c = cell(key); link(mid(rungEl(hot, '.joint-r')), port(c), c?.classList.contains('verified') ? 'gilt' : 'bone') }
        const a = r?.n.after ? mid(rungEl(hot, '.joint')) : null, b = r?.n.after ? mid(rungEl(r.n.after, '.joint')) : null
        if (a && b) out.push({ d: `M${a.x.toFixed(1)},${a.y.toFixed(1)}C${(a.x - 44).toFixed(1)},${a.y.toFixed(1)} ${(b.x - 44).toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`, cls: 'tendon' })
      }
      setPaths(out)
    }
    measure()
    let raf = 0
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure) }
    const sc = el.closest('.view')
    // The stave changes height when a rung, a flight or a run unfolds: measure again when it does.
    const ro = new ResizeObserver(again)
    ro.observe(el)
    sc?.addEventListener('scroll', again, { passive: true })
    return () => { cancelAnimationFrame(raf); ro.disconnect(); sc?.removeEventListener('scroll', again) }
  }, [hot, model])
  // The thread in your hand: from the rung's right end to the pointer, sagging a little until it finds something.
  let live: string | null = null
  if (lay && svg.current?.parentElement) {
    const o = svg.current.parentElement.getBoundingClientRect(), j = rungEl(lay.from, '.joint-r')?.getBoundingClientRect()
    if (j) { const ax = j.left + j.width / 2 - o.left, ay = j.top + j.height / 2 - o.top, bx = lay.x - o.left, by = lay.y - o.top, sag = lay.over ? 0 : Math.min(40, Math.hypot(bx - ax, by - ay) / 6); live = `M${ax.toFixed(1)},${ay.toFixed(1)}Q${((ax + bx) / 2).toFixed(1)},${((ay + by) / 2 + sag).toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}` }
  }
  return <svg ref={svg} className={`threads ${lay ? 'laying' : ''}`} aria-hidden>{paths.map((p, i) => <path key={i + p.d} d={p.d} className={p.cls} pathLength={100} />)}{live && <path d={live} className={`live ${lay?.over ? 'caught' : ''}`} />}</svg>
}

// ── The Senior, docked under the ladder ─────────────────────────────────────
/** The Senior on the project's Home, with the questions someone coming back would ask. m opens it, as on the plan. */
function HomeSenior({ p, coded }: { p: ProjectDetail; coded: boolean }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<{ text: string; n: number }>()
  const speak = useCallback((text: string) => { setOpen(true); setDraft((d) => ({ text, n: (d?.n ?? 0) + 1 })) }, [])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.key !== 'm' || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || e.metaKey || e.ctrlKey || e.altKey || useHub.getState().palette || useHub.getState().compass || document.querySelector('.veil, .hb-peek')) return
      e.preventDefault(); setOpen((o) => !o)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])
  const asks = coded ? ['Where did I leave off?', 'What is worth doing next, and why?', 'What here is only half built?'] : ['Where did I leave off?', 'What is worth doing next, and why?', 'Turn my to-do list into rungs']
  return <SeniorDock id={p.id} name={p.name} open={open} setOpen={setOpen} draft={draft} speak={speak} asks={asks} />
}

const PLAN_ASKS = ['What should I look at first?', 'Draft the next three rungs', 'Why is anything blocked?']
function SeniorDock({ id, name, open, setOpen, draft, speak, asks = PLAN_ASKS }: { id: string; name: string; open: boolean; setOpen: (o: boolean) => void; draft?: { text: string; n: number }; speak: (text: string) => void; asks?: string[] }) {
  const conv = useHub((s) => s.convs.find((c) => c.id === `senior:${id}`))
  return (
    <section className={`senior-dock plaque ${open ? 'open' : ''}`}>
      <header>
        <button className="dock-bar" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? 'Fold the Senior away (m)' : 'Speak with this project\'s Senior (m)'}>
          <Icon name="voice" size={18} className="red" />
          <b>Senior of <span data-own>{name}</span></b>
          {!open && <span className="last">{conv?.last ? conv.last.text.replace(/[#*`]/g, '').slice(0, 140) : 'It plans, writes briefs and sends errands. It never edits code itself.'}</span>}
          {!!conv?.unread && !open && <i className="unread" aria-label={`${conv.unread} unread`} />}
          <span className="spacer" />
          <kbd>m</kbd>
        </button>
        {!open && <div className="dock-rites">{asks.map((t) => <button key={t} className="chip" onClick={() => speak(t)}>{t}</button>)}</div>}
      </header>
      {open && <Conversation conv={`senior:${id}`} title={`${name}'s Senior`} project={id} compact draft={draft} />}
    </section>
  )
}

// ── Gaps: what the plan is still missing, each one a step from its fix ──────
const gapCount = (g: PlanGaps) => g.uncitedMusts.length + g.missingDoneWhen.length + g.brokenCitations.length + g.unmetDependencies.length + (g.orphanedRungs?.length ?? 0)
const WHY: Record<string, string> = { invalid_ref: 'that is not the name of a must', missing_spec: 'there is no such spec', missing_must: 'that must was reworded or removed' }
function Gaps({ id, g, open }: { id: string; g: PlanGaps; open?: boolean }) {
  const n = gapCount(g)
  if (!n) return open ? <p className="gilt-line gaps-ok"><Icon name="check" size={14} /> Nothing is missing: every must is claimed by a rung, every rung says when it is done, and nothing waits on work that is not coming.</p> : null
  const rung = (node: string, title: string) => <a className="gap-rung" {...linkProps(`/labors/${id}/plan?rung=${encodeURIComponent(node)}`)}><code>{node}</code> {title}</a>
  const said = [[g.uncitedMusts.length, 'no rung delivers', 'must', 'musts'], [g.missingDoneWhen.length, 'with no done-when', 'rung', 'rungs'], [g.brokenCitations.length, 'no longer there', 'citation of a must', 'citations of musts'], [g.unmetDependencies.length, 'waiting on unfinished work', 'ready rung', 'ready rungs'], [g.orphanedRungs?.length ?? 0, 'left behind by a removed must', 'rung', 'rungs']] as [number, string, string, string][]
  return (
    <details className="gaps plaque" open={open}>
      <summary><Icon name="compass" size={16} className="red" /><b>{n} {n === 1 ? 'gap' : 'gaps'} in the plan</b><span className="dim">{said.filter(([c]) => c).map(([c, what, one, many]) => `${c} ${c === 1 ? one : many} ${what}`).join(' · ')}</span><em>look</em></summary>
      <div className="gaps-body">
        {g.uncitedMusts.length > 0 && <section><h4>Musts no rung delivers</h4><p className="dim">The spec says these must be true, and nothing in the plan would make them so.</p>
          <ul>{g.uncitedMusts.map((m) => <li key={m.ref}><code>{m.ref}</code><span>{m.text}</span><button className="chip" onClick={() => askSenior(id, `Add a rung to the plan that delivers ${m.ref}: ${m.text}`)}>have the Senior plan it</button></li>)}</ul></section>}
        {g.missingDoneWhen.length > 0 && <section><h4>Rungs that do not say when they are done</h4><p className="dim">Without a done-when a worker cannot tell it has finished, and its seal has nothing to check.</p>
          <ul>{g.missingDoneWhen.map((r) => <li key={r.id}>{rung(r.id, r.title)}</li>)}</ul></section>}
        {g.brokenCitations.length > 0 && <section><h4>Rungs citing a must that is not there</h4>
          <ul>{g.brokenCitations.map((c) => <li key={c.node + c.ref}>{rung(c.node, c.title)}<span className="dim">cites <code>{c.ref}</code>, and {WHY[c.reason] ?? c.reason}</span></li>)}</ul></section>}
        {g.unmetDependencies.length > 0 && <section><h4>Ready rungs waiting on unfinished work</h4>
          <ul>{g.unmetDependencies.map((d) => <li key={d.node + d.after}>{rung(d.node, d.title)}<span className="dim">{d.viaParent ? <>its flight <code>{d.viaParent}</code> comes after </> : 'comes after '}<a {...linkProps(`/labors/${id}/plan?rung=${encodeURIComponent(d.after)}`)}><code>{d.after}</code></a>, which {d.afterStatus === 'missing' ? 'is not in the plan' : `is ${d.afterStatus.replace(/_/g, ' ')}`}</span></li>)}</ul></section>}
        {!!g.orphanedRungs?.length && <section><h4>Rungs left behind by a removed must</h4><p className="dim">Each of these delivers something the spec no longer asks for. Open the rung to let go of it, give it another must, or remove the rung.</p>
          <ul>{g.orphanedRungs.map((r) => <li key={r.node}>{rung(r.node, r.title)}<span className="dim">still cites {r.refs.map((x, i) => <span key={x}>{i ? ', ' : ''}<code>{x}</code></span>)}</span></li>)}</ul></section>}
        <footer><button className="chip" onClick={() => askSenior(id, 'Look at the gaps in this plan and propose how to close each one.')}>Ask the Senior to close these</button></footer>
      </div>
    </details>
  )
}

// ── The brief: what the project is for, rewritten in place ──────────────────
function Brief({ p, canWrite, reload, onConvene }: { p: ProjectDetail; canWrite: boolean; reload: () => void; onConvene?: () => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const interview = () => askSenior(p.id, p.brief.trim() ? 'Interview me about what has changed, then rewrite the brief.' : 'Interview me about this project, then write its brief.')
  const save = async () => {
    if (draft === null || busy) return
    setBusy(true)
    cast({ verb: 'seal', from: '.brief-edit .primary' })
    const r = await attempt(() => api.saveBrief(p.id, draft), 'The brief is rewritten. The wording it replaced is kept beside it.')
    setBusy(false)
    if (r) { setDraft(null); reload() }
  }
  if (draft !== null) return (
    <section className="brief-edit plaque">
      <header><h3>{p.brief.trim() ? 'Rewriting the brief' : 'Writing the brief'}</h3><small>What {p.name} is for, who it serves and what done looks like. Its Senior and every worker read this first.</small></header>
      <textarea autoFocus spellCheck value={draft} placeholder={'# What this is for\n\nWho it serves, what it must do, and what it must never do.'} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void save() } else if (e.key === 'Escape' && draft === p.brief) setDraft(null) }} />
      <div className="acts"><button className="primary" disabled={busy || draft === p.brief || !draft.trim()} onClick={() => void save()}>Keep this brief</button><button className="ghost" onClick={() => setDraft(null)}>Leave it as it was</button><small className="dim">Markdown. Ctrl+Enter keeps it. The last twenty wordings stay in the project's folder.</small></div>
    </section>
  )
  if (!p.brief.trim()) return (
    <Empty title="No brief yet." script="what is this for" acts={canWrite ? <><button className="primary" onClick={interview}>Have the Senior interview you</button><button onClick={() => setDraft('')}>Write it yourself</button></> : undefined}>
      The brief says what {p.name} is for. The Senior can ask you a few questions and write it, or you can write it here.
    </Empty>
  )
  return (
    <div className="plaque prose brief">
      {canWrite && <div className="brief-acts">{onConvene && <button className="ghost" onClick={onConvene}>Convene Forum</button>}<button className="ghost" onClick={() => setDraft(p.brief)}>Rewrite</button><button className="ghost" onClick={interview}>Have the Senior interview you</button></div>}
      <Md src={p.brief} />
    </div>
  )
}

// ── Specs: the same squares, with their words, and a way to rewrite them ────
/** What a spec says before its list of musts, which is the only prose the hub keeps when a spec is rewritten. */
const specIntro = (s: Spec) => s.body.split('\n').filter((l, i) => !(i === 0 && /^#\s/.test(l)) && !/^##\s+Requirements\s*$/i.test(l) && !/^\s*[-*]\s+\*\*S-\d+\*\*/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
const slugOf = (title: string) => title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function Specs({ p, gaps, canWrite, reload, onNode, onConveneSpec }: { p: ProjectDetail; gaps: PlanGaps | null; canWrite: boolean; reload: () => void; onNode: (id: string) => void; onConveneSpec?: (s: Spec) => void }) {
  const specs = p.specs
  const [editing, setEditing] = useState<string | null>(null) // a spec's id, or '' for a new one
  const [gone, setGone] = useState<WrittenSpec['removed']>([])
  const done = (w?: WrittenSpec) => { setEditing(null); if (w) { setGone(w.removed.filter((r) => r.citedBy.length)); reload() } }
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  // A link from elsewhere may name one spec: /labors/<project>/specs#<spec>
  useEffect(() => { const h = decodeURIComponent(location.hash.slice(1)); if (h) document.getElementById('spec-' + h)?.scrollIntoView({ block: 'start' }) }, [specs.length])
  const acts = canWrite ? <><button className="primary" onClick={() => setEditing('')}>Write a spec</button><button onClick={() => askSenior(p.id, 'Write a spec for this project: ')}>Ask the Senior to write one</button></> : undefined
  if (!specs.length && editing === null) return <Empty title="No specs yet." script="what must be true" acts={acts}>One small spec per feature, each a list of numbered must lines. Rungs of the plan claim the musts they deliver, and a passing seal verifies them.</Empty>
  return (
    <div className="specs">
      {gaps && <Gaps id={p.id} g={gaps} open={gapCount(gaps) <= 4} />}
      {gone.length > 0 && <div className="plaque spec-gone" role="status"><b>Rungs still cite what was just removed.</b>{gone.map((r) => <p key={r.id}><code>{r.ref}</code> {r.text} {r.citedBy.map((n) => <button key={n} className="chip" onClick={() => onNode(n)}>rung {n}</button>)}</p>)}<button className="ghost icon-btn" aria-label="Dismiss" onClick={() => setGone([])}><Icon name="x" size={14} /></button></div>}
      <p className="legend"><i className="cell verified" /> verified by a passing seal <i className="cell delivered" /> delivered <i className="cell claimed" /> claimed by a rung <i className="cell" /> nobody's yet{canWrite && editing === null && <button className="chip legend-add" onClick={() => setEditing('')}><Icon name="plus" size={12} /> a new spec</button>}</p>
      {editing === '' && <SpecEditor project={p.id} taken={specs.map((s) => s.id)} done={done} />}
      {specs.map((s) => {
        if (editing === s.id) return <SpecEditor key={s.id} project={p.id} spec={s} taken={[]} done={done} owner={owner} />
        const v = s.musts.filter((m) => m.verified).length
        return (
          <section key={s.id} id={'spec-' + s.id} className="spec plaque">
            <header><h3>{s.title}</h3><small>{v} of {s.musts.length} verified{onConveneSpec && <button className="ghost" onClick={() => onConveneSpec(s)}>Convene Forum</button>}{canWrite && <button className="ghost" onClick={() => setEditing(s.id)}>Rewrite</button>}</small></header>
            <div className="cover">{s.musts.map((m) => <i key={m.id} className={`cell ${mustClass(m)}`} title={`${m.id}: ${m.text}`} />)}</div>
            <ul className="musts">{s.musts.map((m) => (
              <li key={m.id} className={mustClass(m)}>
                <code>{m.id}</code><Md src={m.text} />
                {m.claimedBy.map((n) => <button key={n} className="chip" onClick={() => onNode(n)}>rung {n}</button>)}
              </li>
            ))}</ul>
            <SpecChanges project={p.id} spec={s} owner={owner} reload={reload} onGone={(r) => setGone(r.filter((x) => x.citedBy.length))} />
            <Related kind="spec" id={`${p.id}:${s.id}`} bare />
          </section>
        )
      })}
    </div>
  )
}

const OP_WORD: Record<SpecOp['op'], string> = { ADD: 'add', CHANGE: 'reword', REMOVE: 'remove', RETITLE: 'retitle', WHY: 'why' }
const opText = (o: SpecOp) => (o.op === 'ADD' ? o.text : o.op === 'CHANGE' ? o.text : o.op === 'REMOVE' ? o.reason : o.op === 'RETITLE' ? o.title : o.text)
function DeltaOps({ ops, spec }: { ops: SpecOp[]; spec?: Spec }) {
  return (
    <ul className="delta-ops">
      {ops.filter((o) => o.op !== 'WHY').map((o, i) => {
        const was = spec && (o.op === 'CHANGE' || o.op === 'REMOVE') ? spec.musts.find((m) => m.id === o.id) : undefined
        return (
          <li key={i} className={`op-${o.op.toLowerCase()}`}>
            <em>{OP_WORD[o.op]}</em>{'id' in o && <code>{o.id}</code>}
            <span>{o.op === 'REMOVE' ? <>{was && <s data-own>{was.text}</s>}{o.reason && <span className="dim" data-own>{` because ${o.reason}`}</span>}</> : o.op === 'CHANGE' && was && was.text !== o.text ? <><s data-own>{was.text}</s> <span data-own>{o.text}</span></> : <span data-own>{opText(o)}</span>}</span>
            {was && was.claimedBy.length > 0 && <small>{o.op === 'REMOVE' ? `leaves rung ${was.claimedBy.join(', ')} behind` : `rung ${was.claimedBy.join(', ')} keeps its claim`}</small>}
          </li>
        )
      })}
    </ul>
  )
}

/** What has been asked of a spec and not yet decided, and everything that was ever changed in it and why. */
function SpecChanges({ project, spec, owner, reload, onGone }: { project: string; spec: Spec; owner: boolean; reload: () => void; onGone: (r: WrittenSpec['removed']) => void }) {
  const tick = useHub((s) => s.tick.spec ?? 0)
  const [all, setAll] = useState<SpecDelta[] | null>(null)
  const [busy, setBusy] = useState('')
  const [no, setNo] = useState<{ id: string; reason: string } | null>(null)
  const [mine, setMine] = useState(0)
  useEffect(() => { let live = true; api.specDeltas(project, spec.id).then((l) => live && setAll(l)).catch(() => live && setAll(null)); return () => { live = false } }, [project, spec.id, tick, mine, spec.musts.length])
  if (!all?.length) return null
  const open = all.filter((d) => d.state === 'proposed')
  const past = all.filter((d) => d.state !== 'proposed')
  const apply = async (d: SpecDelta) => {
    setBusy(d.id)
    cast({ verb: 'seal', from: `#delta-${CSS.escape(d.id)} .hold` })
    const r = await attempt(() => api.applyDelta(project, spec.id, d.id), 'The spec is changed. The change and its reason are kept in its history.')
    setBusy('')
    if (r) { onGone(r.removed ?? []); setMine((n) => n + 1); reload(); useHub.getState().refresh('altar') }
  }
  const reject = async () => {
    if (!no) return
    setBusy(no.id)
    const r = await attempt(() => api.rejectDelta(project, spec.id, no.id, no.reason.trim() || undefined), 'Refused. The spec stays as it was.')
    setBusy('')
    if (r) { setNo(null); setMine((n) => n + 1); useHub.getState().refresh('altar') }
  }
  return (
    <div className="spec-changes">
      {open.map((d) => (
        <article key={d.id} id={'delta-' + d.id} className="delta proposed">
          <header><b>A change is proposed</b><small>{`by ${d.by}, ${since(d.at)}`}</small></header>
          {(d.why || d.reason) && <p className="delta-why" data-own>{d.why || d.reason}</p>}
          <DeltaOps ops={d.ops} spec={spec} />
          {owner ? no?.id === d.id ? (
            <form className="delta-no" onSubmit={(e) => { e.preventDefault(); void reject() }}>
              <input autoFocus value={no.reason} placeholder="Why not, if you want to say (optional)" aria-label="Why not" onChange={(e) => setNo({ id: d.id, reason: e.target.value })} />
              <button className="primary" disabled={busy === d.id}>Refuse it</button><button type="button" className="ghost" onClick={() => setNo(null)}>Cancel</button>
            </form>
          ) : (
            <div className="delta-acts"><HoldSeal small danger={false} disabled={busy === d.id} label="Make this change" onSeal={() => void apply(d)} /><button className="ghost" disabled={busy === d.id} onClick={() => setNo({ id: d.id, reason: '' })}>Refuse</button><small className="dim">Hold to change the spec. It is recorded in the history below.</small></div>
          ) : <small className="dim">Waiting for an owner to decide.</small>}
        </article>
      ))}
      {past.length > 0 && (
        <details className="spec-history">
          <summary>{`History · ${past.length} ${past.length === 1 ? 'change' : 'changes'}`}</summary>
          <ol>{past.map((d) => (
            <li key={d.id} className={`delta ${d.state}`}>
              <header><b>{d.state === 'rejected' ? 'Refused' : d.direct ? 'Edited' : 'Changed'}</b><small>{`${d.state === 'rejected' ? `asked by ${d.by}` : `by ${d.by}`}, ${since(d.appliedAt ?? d.rejectedAt ?? d.at)}`}</small></header>
              {(d.why || d.reason) && <p className="delta-why" data-own>{d.why || d.reason}</p>}
              <DeltaOps ops={d.ops} />
              {d.state === 'rejected' && d.rejectReason && <p className="dim" data-own>{`Refused because ${d.rejectReason}`}</p>}
            </li>
          ))}</ol>
        </details>
      )}
    </div>
  )
}

/** A spec as a title, a few words of what it is about, and its musts one to a line. A must that is reworded keeps its
 *  number and the rungs that claim it; one that is taken out leaves those rungs behind. */
function SpecEditor({ project, spec, taken, done, owner = true }: { project: string; spec?: Spec; taken: string[]; done: (w?: WrittenSpec) => void; owner?: boolean }) {
  const [title, setTitle] = useState(spec?.title ?? '')
  const [intro, setIntro] = useState(() => (spec ? specIntro(spec) : ''))
  const [rows, setRows] = useState<{ key: number; id?: string; was?: string; text: string; cited: number }[]>(() => spec?.musts.length ? spec.musts.map((m, i) => ({ key: i, id: m.id, was: m.text, text: m.text, cited: m.claimedBy.length })) : [{ key: 0, text: '', cited: 0 }])
  const [busy, setBusy] = useState(false)
  const next = useRef(rows.length)
  const focusRow = useRef(-1) // the row just added takes the caret as soon as it exists
  const base = slugOf(title)
  const slug = spec?.id ?? (taken.includes(base) ? `${base}-${taken.filter((t) => t === base || t.startsWith(base + '-')).length + 1}` : base)
  const musts = rows.map((r) => r.text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const add = (after?: number) => { const key = next.current++; setRows((rs) => { const i = after == null ? rs.length : rs.findIndex((r) => r.key === after) + 1; return [...rs.slice(0, i), { key, text: '', cited: 0 }, ...rs.slice(i)] }); focusRow.current = key }
  const [why, setWhy] = useState('')
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
  // A numbered must whose row still has words was only reworded: it keeps its number. One whose row is empty or gone is removed.
  const kept = rows.filter((r) => r.id && norm(r.text))
  const renames = Object.fromEntries(kept.filter((r) => norm(r.text) !== r.was).map((r) => [r.id!, norm(r.text)]))
  const removed = spec?.musts.filter((m) => !kept.some((r) => r.id === m.id)) ?? []
  const lost = removed.filter((m) => m.claimedBy.length).length
  const changed = !!spec && (Object.keys(renames).length > 0 || removed.length > 0 || rows.some((r) => !r.id && norm(r.text)) || title.trim() !== spec.title)
  const save = async () => {
    if (busy || !title.trim() || !slug) return
    setBusy(true)
    cast({ verb: 'seal', from: '.spec-edit .primary' })
    const w = await attempt(() => api.saveSpec(project, slug, { title: title.trim(), musts, body: intro, ...(Object.keys(renames).length ? { renames } : {}), ...(why.trim() ? { reason: why.trim() } : {}) }), spec ? 'The spec is rewritten.' : 'The spec is written.')
    setBusy(false)
    if (w) done(w)
  }
  /** The same edit, written down as a proposal for an owner to make or refuse. */
  const propose = async () => {
    if (busy || !spec || !changed) return
    const ops: SpecOp[] = [
      ...(title.trim() !== spec.title ? [{ op: 'RETITLE' as const, title: title.trim() }] : []),
      ...Object.entries(renames).map(([id, text]) => ({ op: 'CHANGE' as const, id, text })),
      ...rows.filter((r) => !r.id && norm(r.text)).map((r) => ({ op: 'ADD' as const, text: norm(r.text) })),
      ...removed.map((m) => ({ op: 'REMOVE' as const, id: m.id, reason: why.trim() })),
    ]
    setBusy(true)
    const d = await attempt(() => api.proposeDelta(project, spec.id, { ops, reason: why.trim() || undefined }), 'Proposed. An owner will be asked on the Altar.')
    setBusy(false)
    if (d) { useHub.getState().refresh('altar'); done() }
  }
  return (
    <section className="spec plaque spec-edit" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void save() } }}>
      <header><input className="spec-title" autoFocus={!spec} value={title} placeholder="What this spec is about, in a few words" aria-label="Title of the spec" onChange={(e) => setTitle(e.target.value)} />{!spec && slug && <small>kept as specs/{slug}.md</small>}</header>
      <textarea className="spec-intro" rows={2} value={intro} placeholder="A line or two of why, if it helps (optional)" aria-label="What the spec is about" onChange={(e) => setIntro(e.target.value)} />
      <ol className="must-rows">
        {rows.map((r) => {
          const reworded = !!r.id && r.text.replace(/\s+/g, ' ').trim() !== r.was
          return (
            <li key={r.key} className={reworded ? 'reworded' : ''}>
              <code title={reworded ? `Reworded. It keeps its number${r.cited ? `, and the ${r.cited === 1 ? 'rung' : `${r.cited} rungs`} claiming ${r.id} still ${r.cited === 1 ? 'claims' : 'claim'} it` : ''}` : r.id ? 'Its number stays with it, reworded or not' : 'Numbered when kept'}>{r.id ?? 'new'}</code>
              <input ref={(el) => { if (el && focusRow.current === r.key) { focusRow.current = -1; el.focus() } }} value={r.text} placeholder="One thing that must be true, that a test or a look could check" aria-label={r.id ? `Must ${r.id}` : 'A new must'} onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, text: e.target.value } : x)))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); add(r.key) } else if (e.key === 'Backspace' && !r.text && rows.length > 1) { e.preventDefault(); setRows((rs) => rs.filter((x) => x.key !== r.key)) } }} />
              {reworded && <button className="ghost icon-btn" title={`Put back the words of ${r.id}`} aria-label={`Put back the words of ${r.id}`} onClick={() => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, text: r.was! } : x)))}>↺</button>}
              <button className="ghost icon-btn" title="Remove this must" aria-label={`Remove ${r.id ?? 'this must'}`} onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [{ ...r, id: undefined, was: undefined, text: '', cited: 0 }]))}><Icon name="x" size={12} /></button>
            </li>
          )
        })}
      </ol>
      <button className="ghost add-rung" onClick={() => add()}><Icon name="plus" size={13} /> add a must</button>
      {lost > 0 && <p className="spec-warn">{lost === 1 ? 'One must that a rung has claimed' : `${lost} musts that rungs have claimed`} will be gone. Those rungs will show under the gaps as left behind until they let go of it.</p>}
      {spec && changed && <input className="spec-why" value={why} placeholder={removed.length ? 'Why the change, and why the removal (kept in the history)' : 'Why the change (optional, kept in the history)'} aria-label="Why the change" onChange={(e) => setWhy(e.target.value)} />}
      <div className="acts"><button className="primary" disabled={busy || !title.trim() || !slug} onClick={() => void save()}>{spec ? 'Keep this spec' : 'Keep the new spec'}</button>{spec && !owner && <button disabled={busy || !changed || (removed.length > 0 && !why.trim())} title={removed.length > 0 && !why.trim() ? 'Say why the must should be removed first' : 'Leave the spec as it is and ask an owner to decide'} onClick={() => void propose()}>Propose it instead</button>}<button className="ghost" onClick={() => done()}>{spec ? 'Leave it as it was' : 'Never mind'}</button><small className="dim">Enter adds the next must. Ctrl+Enter keeps the spec. A reworded must keeps its number.</small></div>
    </section>
  )
}
