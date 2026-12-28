// A project's first page: where it is, where it is going, and what you keep reaching for. Every project has the same
// one. When its folder is a repository, the page also shows the code: the ground plan, what is unfinished in git, and
// what happened since you last looked.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, type Errand, type NoteSummary, type ProjectDetail } from '../../api'
import { cast } from '../../aether'
import type { Model } from '../../ladder'
import { usePhone } from '../../phone'
import { go, linkProps } from '../../router'
import { Icon, Ophan } from '../../sigils'
import { ago, attempt, isHubOwner, since, useHub } from '../../store'
import { copyText } from '../library/lector'
import { BringCode } from './BringCode'
import { FileLink, Hand, Inline, Menu, Questions, Rewrite } from './bits'
import { hasCode, plural, useFound, useResources, type Code, type Todos } from './data'
import { ReadingStrip, unproven } from './CodeMap'
import { GroundPlan, REST, Tally } from './GroundPlan'
import { AddTodo, LISTS, TodoLine } from './Todo'
import { HomeGoals } from '../goals/GoalsRoom'
import './home.css'

/** The brief's opening words, without its headings: what a project with no map says of itself. */
export function opening(brief: string): string {
  const para = brief.replace(/<!--[\s\S]*?-->/g, '').split(/\n\s*\n/).map((x) => x.replace(/^#{1,6}\s.*$/gm, '').trim()).find((x) => x && !/^[-*|>`]/.test(x) && !/^Describe what /i.test(x))
  return para ? para.replace(/\s+/g, ' ').replace(/\*\*|__/g, '') : ''
}

const Head = ({ title, children }: { title: string; children?: ReactNode }) => <h2 className="rule"><span>{title}</span>{children}</h2>

export function ProjectHome({ p, model, code, todos, notes, errands, can, reload }: { p: ProjectDetail; model: Model; code: Code; todos: Todos; notes: NoteSummary[]; errands: Errand[]; can: boolean; reload: () => void }) {
  const phone = usePhone()
  const coded = hasCode(p)
  const v = coded ? code.view : undefined
  const map = v?.map
  const to = `/labors/${p.id}`
  // The first look is the mark later looks are measured from.
  useEffect(() => { if (v && !v.since && v.state.head) void api.codeSeen(p.id).catch(() => {}) }, [v?.state.head, !!v?.since])
  const doubt = map ? map.features.filter(unproven).length : 0
  const standing = map?.questions.find((q) => q.id === 'standing')
  const words = map?.summary ?? opening(p.brief)
  return (
    <div className="hb">
      <div className="hb-main">
        <HomeGoals project={p.id} can={can} />
        <section className="hb-where">
          <Head title="Where it is">
            {standing?.answer && can ? <Menu side="right" label="Where it stands" items={(standing.options ?? []).map((o) => ({ label: o, on: o === standing.answer, run: () => void code.change(() => api.answerMap(p.id, 'standing', { answer: o })) }))}><span className="chip" data-own>{standing.answer}</span></Menu> : standing?.answer ? <span className="chip" data-own>{standing.answer}</span> : null}
          </Head>
          {words ? <p className="hb-lead">{map ? <Rewrite area can={can} label="Rewrite where it stands" value={words} onSave={(s) => code.change(() => api.mapSummary(p.id, s))}><Inline text={words} /></Rewrite> : <span data-own><Inline text={words} /></span>}</p>
            : !coded || (v && !code.reading && !v.canRead) ? <p className="hb-lead none">{coded ? <Rewrite area can={can} label="Say where it stands" value="" empty="Say what this is and where it stands, in a few sentences." onSave={(s) => code.change(() => api.mapSummary(p.id, s))} /> : <a {...linkProps(`${to}/brief`)}>Say what this is for, in its brief.</a>}</p> : null}
          {v && map ? <>
            <ReadingStrip id={p.id} code={code} can={can} quiet />
            <GroundPlan areas={map.areas} features={map.features} height={phone ? 330 : map.areas.length > 10 ? 268 : 210} most={phone ? 8 : 13} step={code.reading ? v.reading.step : undefined} onPick={(a) => go(a === REST ? `${to}/code` : `${to}/code?part=${encodeURIComponent(a)}`)} />
            {map.features.length > 0 && <div className="cm-bar"><Tally features={map.features} to={(s) => linkProps(`${to}/code?state=${s}`)} /><span className="spacer" />{can && doubt > 0 && <a className="chip" {...linkProps(`${to}/code?walk=1`)}>Go through the {doubt} nobody confirmed</a>}</div>}
          </> : coded ? <div className="gp waiting" aria-hidden>{code.error ? <p className="dim">{code.error}</p> : null}</div> : null}
        </section>

        {v ? <div className="hb-pair"><LeftOff p={p} code={code} errands={errands} /><Lately p={p} code={code} /></div>
          : !coded ? <Standing p={p} model={model} /> : null}

        <Going p={p} model={model} code={code} can={can} reload={reload} />
      </div>

      <aside className="hb-side">
        {can && v && <Questions id={p.id} code={code} limit={1} />}
        <Now p={p} todos={todos} can={can} />
        <AtHand p={p} can={can} />
        <Jot p={p} notes={notes} can={can} />
        {!coded && can && <Attach p={p} reload={reload} />}
      </aside>
    </div>
  )
}

// ── what is unfinished in git ───────────────────────────────────────────────
function LeftOff({ p, code, errands }: { p: ProjectDetail; code: Code; errands: Errand[] }) {
  const v = code.view!, s = v.state
  const [open, setOpen] = useState(false)
  const { list } = useFound(p.id, true, v.map.readAt)
  const live = errands.filter((e) => ['queued', 'working', 'blocked', 'review_ready'].includes(e.state))
  const others = s.branches.filter((b) => !b.current)
  const loose = (list ?? []).filter((g) => g.kind !== 'branches' && g.kind !== 'stashes').reduce((n, g) => n + g.items.length + (g.more ?? 0), 0)
  const to = `/labors/${p.id}`
  const STATE = { new: 'new', changed: 'changed', deleted: 'deleted', renamed: 'renamed' }
  return (
    <section className="hb-card plaque">
      <h3>Pick up where you left off</h3>
      <ul className="lf">
        <li>
          <Icon name="merge" size={15} />
          <div>{s.detached ? <b>Not on a branch</b> : <b>On <span data-own>{s.branch ?? 'no branch yet'}</span></b>}{' '}
            {s.dirtyCount ? <button type="button" className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{plural(s.dirtyCount, 'file')} not committed</button> : <span className="dim">everything is committed</span>}
            {open && <ul className="lf-files">{s.dirty.slice(0, 14).map((d) => <li key={d.path}><small>{STATE[d.state]}</small>{d.state === 'changed' ? <FileLink path={d.path}>{d.path}</FileLink> : <span data-own>{d.path}</span>}</li>)}{s.dirtyCount > 14 && <li className="dim">and {s.dirtyCount - 14} more</li>}</ul>}
          </div>
        </li>
        {(!!s.ahead || !!s.behind) && <li><Icon name="out" size={15} /><div>{!!s.ahead && <><b>{plural(s.ahead, 'commit')}</b> not pushed</>}{!!s.ahead && !!s.behind && ', '}{!!s.behind && <><b>{plural(s.behind, 'commit')}</b> on {s.upstream ? <span data-own>{s.upstream}</span> : 'the remote'} not here yet</>}</div></li>}
        {!s.remote && s.commitCount > 0 && <li><Icon name="out" size={15} /><div><b>Only on this machine</b> <span className="dim">it has no remote to be pushed to</span></div></li>}
        {live.map((e) => <li key={e.id}><Ophan state={e.state} size={16} /><div><a {...linkProps('/errands/' + e.id)} data-own>{e.title}</a> <span className="dim">{e.state === 'review_ready' ? 'ready for your eye' : e.state.replace('_', ' ')}</span></div></li>)}
        {others.slice(0, 3).map((b) => <li key={b.name}><i className="lf-b" aria-hidden /><div><button type="button" className="link" title="Copy the command that switches to it" onClick={() => void copyText(`git switch ${/^[\w./-]+$/.test(b.name) ? b.name : `'${b.name}'`}`, 'The command is copied.')} data-own>{b.name}</button> <span className="dim">{plural(b.ahead, 'commit')} not in <span data-own>{s.main ?? 'main'}</span>, {since(b.at)}</span><small data-own>{b.subject}</small></div></li>)}
        {others.length > 3 && <li><i className="lf-b" aria-hidden /><div><a {...linkProps(`${to}/repository`)}>{others.length - 3} more branches</a></div></li>}
        {s.stashes.slice(0, 2).map((x) => <li key={x.ref}><Icon name="archive" size={15} /><div><b>Put aside</b> <span data-own>{x.subject.replace(/^(WIP )?[Oo]n [^:]+:\s*/, '')}</span> <span className="dim">{since(x.at)}</span></div></li>)}
        {loose > 0 && <li><Icon name="tasks" size={15} /><div><a {...linkProps(`${to}/loose`)}>{plural(loose, 'loose end')}</a> <span className="dim">written down in the repository</span></div></li>}
        {v.check?.state === 'failed' && <li className="bad"><Icon name="x" size={15} /><div><a {...linkProps(`${to}/repository`)}>The last check failed</a> <span className="dim">{since(v.check.at)}, <code>{v.check.command}</code></span></div></li>}
      </ul>
    </section>
  )
}

function Lately({ p, code }: { p: ProjectDetail; code: Code }) {
  const v = code.view!, fresh = v.since?.count ? v.since : undefined
  const list = (fresh?.commits ?? v.state.commits).slice(0, 5)
  const caught = async () => { if (await attempt(() => api.codeSeen(p.id))) void code.again() }
  return (
    <section className={`hb-card plaque ${fresh ? 'fresh' : ''}`}>
      <header><h3>{fresh ? 'Since you were here' : 'Lately'}</h3>{fresh ? <button type="button" className="ghost small" title="Start counting from now" onClick={() => void caught()}>Caught up</button> : null}</header>
      {fresh && <p className="dim">{plural(fresh.count, 'commit')} since {new Date(fresh.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}.</p>}
      {list.length ? <ol className="hb-commits">{list.map((c) => <li key={c.sha}><span data-own>{c.subject}</span><time>{ago(c.at)}</time></li>)}</ol> : <p className="dim">Nothing is committed yet.</p>}
      <a className="hb-more" {...linkProps(`/labors/${p.id}/repository`)}>{fresh && fresh.count > list.length ? `and ${fresh.count - list.length} more, ` : ''}{plural(v.state.commitCount, 'commit')} in all</a>
    </section>
  )
}

/** Where a project with no code stands: its plan, and what its ledger last said. */
function Standing({ p, model }: { p: ProjectDetail; model: Model }) {
  if (!p.plan.length && !p.ledger.length) return null
  const last = p.ledger.slice(-4).reverse()
  return (
    <section className="hb-card plaque">
      <h3>Lately</h3>
      {last.length ? <ol className="hb-commits">{last.map((l, i) => <li key={i}><span data-own>{l.text}</span><time>{ago(l.ts)}</time></li>)}</ol> : <p className="dim">{model.leaves.length ? 'No rung is finished yet.' : 'Nothing has happened yet.'}</p>}
      <a className="hb-more" {...linkProps(`/labors/${p.id}/chronicle`)}>The whole Chronicle</a>
    </section>
  )
}

// ── where it is going ───────────────────────────────────────────────────────
function Going({ p, model, code, can, reload }: { p: ProjectDetail; model: Model; code: Code; can: boolean; reload: () => void }) {
  const [text, setText] = useState('')
  const to = `/labors/${p.id}`
  const save = async (goals: string[]) => { if (await attempt(() => api.setProject(p.id, { goals }))) { reload(); useHub.getState().refresh('projects') } }
  const add = async (e: React.FormEvent) => { e.preventDefault(); const t = text.trim(); if (!t) return; setText(''); await save([...p.goals, t]) }
  const plans = (code.view?.map.plans ?? []).filter((x) => x.state === 'current')
  const left = model.leaves.length - model.done
  const soon = model.leaves.filter((r) => r.mark !== 'done').slice(0, 3)
  return (
    <section className="hb-going">
      <Head title="What it is for" />
      <div className="hb-pair">
        <div className="hb-card plaque">
          <h3>What you want from it</h3>
          <ul className="goals">
            {p.goals.map((g, i) => <li key={g + i}><Rewrite value={g} can={can} label="Reword this goal" onSave={(t) => save(p.goals.map((x, j) => (j === i ? t : x)))}><Inline text={g} /></Rewrite>{can && <button type="button" className="ghost icon-btn" aria-label={`Drop the goal: ${g}`} title="Drop this goal" onClick={() => void save(p.goals.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>}</li>)}
          </ul>
          {!p.goals.length && !can && <p className="dim">No goals are written down.</p>}
          {can && <form className="td-add" onSubmit={add}><Icon name="plus" size={14} /><input value={text} placeholder={p.goals.length ? 'Another goal' : 'What should be true when this is where you want it?'} aria-label="Add a goal" onChange={(e) => setText(e.target.value)} />{text.trim() && <button className="ghost small">Add</button>}</form>}
        </div>
      </div>
    </section>
  )
}

// ── beside it ───────────────────────────────────────────────────────────────
function Now({ p, todos, can }: { p: ProjectDetail; todos: Todos; can: boolean }) {
  const v = todos.view, to = `/labors/${p.id}/todo`
  const now = (v?.lists.find((l) => l.name === 'Now')?.items ?? []), next = (v?.lists.find((l) => l.name === 'Next')?.items ?? []).filter((t) => !t.done)
  const names = v?.lists.map((l) => l.name) ?? LISTS
  const open = now.filter((t) => !t.done)
  const rest = (v?.open ?? 0) - open.length
  const show = open.length ? open : []
  return (
    <section className="hb-box plaque">
      <header><h3><a {...linkProps(to)}>Now</a></h3>{open.length > 0 && <small>{open.length}</small>}</header>
      {v && <ul className="hb-now">{show.slice(0, 7).map((t) => <TodoLine key={t.id} p={p} t={t} todos={todos} lists={names} can={can} />)}</ul>}
      {can && <AddTodo id={p.id} todos={todos} list="Now" placeholder={open.length ? 'Add to it' : 'What are you on?'} />}
      {v && !open.length && next.length > 0 && can && <p className="hb-up"><small>Next up</small><button type="button" className="link" title="Move it to Now" onClick={() => void todos.run(() => api.patchTodo(p.id, next[0].id, { list: 'Now', before: null }))} data-own>{next[0].text}</button></p>}
      {rest > 0 && <a className="hb-more" {...linkProps(to)}>{rest} more on the list</a>}
    </section>
  )
}

const CMD_ORDER = /^(dev|start|run|serve|up)\b/i
function AtHand({ p, can }: { p: ProjectDetail; can: boolean }) {
  const { view } = useResources(p.id)
  const to = `/labors/${p.id}/resources`
  const list = useMemo(() => {
    if (!view) return []
    const found = [...view.found].sort((a, b) => Number(CMD_ORDER.test(b.label)) - Number(CMD_ORDER.test(a.label)))
    return [...view.kept.map((r) => ({ ...r })), ...found].slice(0, view.kept.length > 6 ? 8 : 6)
  }, [view])
  const more = view ? view.kept.length + view.found.length - list.length : 0
  return (
    <section className="hb-box plaque">
      <header><h3><a {...linkProps(to)}>At hand</a></h3></header>
      {list.length > 0 && <ul className="hands tight">{list.map((r) => <Hand key={r.id} kind={r.kind} label={r.label} value={r.value} />)}</ul>}
      {view && !list.length && <p className="dim">Links, commands and folders you reach for. {can && <a {...linkProps(to)}>Keep the first one</a>}</p>}
      {list.length > 0 && <a className="hb-more" {...linkProps(to)}>{more > 0 ? `${more} more, and add your own` : 'Add your own'}</a>}
    </section>
  )
}

function Jot({ p, notes, can }: { p: ProjectDetail; notes: NoteSummary[]; can: boolean }) {
  const [text, setText] = useState('')
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); const body = text.trim(); if (!body) return
    setText(''); cast({ verb: 'send', to: 'rail:orison', silent: true })
    const n = await attempt(() => api.createNote({ body, kind: 'note', project: p.id }))
    if (n) { useHub.getState().refresh('notes'); useHub.getState().toast('Kept with the project.', 'info', { label: 'Open it', run: () => go('/orison/' + n.id) }) } else setText(body)
  }
  return (
    <section className="hb-box plaque">
      <header><h3><a {...linkProps(`/labors/${p.id}/notes`)}>Notes</a></h3>{notes.length > 0 && <small>{notes.length}</small>}</header>
      {notes.length > 0 && <ul className="jots">{notes.slice(0, 4).map((n) => <li key={n.id}><a {...linkProps('/orison/' + n.id)}><span data-own>{n.title || n.excerpt || 'Untitled'}</span><time>{ago(n.updatedAt)}</time></a></li>)}</ul>}
      {can && <form className="td-add" onSubmit={add}><Icon name="plus" size={14} /><input value={text} placeholder="Write something down about it" aria-label="A new note for this project" onChange={(e) => setText(e.target.value)} />{text.trim() && <button className="ghost small">Keep</button>}</form>}
      {notes.length > 4 && <a className="hb-more" {...linkProps(`/labors/${p.id}/notes`)}>{notes.length - 4} more</a>}
    </section>
  )
}

function Attach({ p, reload }: { p: ProjectDetail; reload: () => void }) {
  const [open, setOpen] = useState(false)
  const owner = isHubOwner(useHub((s) => s.me))
  if (!owner) return null
  return <><p className="dim hb-attach">Is there code for this somewhere? <button type="button" className="link" onClick={() => setOpen(true)}>Attach its repository</button></p>{open && <BringCode attach={p} onClose={(done) => { setOpen(false); if (done) reload() }} />}</>
}
