// The rest of what a codebase shows of itself: work already written down in it (Loose ends), the plans it holds,
// and the repository as it stands (branches, commits, what it is made of, the checks that can be run).
import { useMemo, useState } from 'react'
import { api, type CodeDoc, type FoundWork, type MapPlan, type PlanState, type ProjectDetail } from '../../api'
import { cast } from '../../aether'
import { Empty } from '../../shell'
import { Icon, Ophan } from '../../sigils'
import { ago, attempt, isHubOwner, since, useHub } from '../../store'
import { copyText } from '../library/lector'
import { FileLink, lookAt } from './bits'
import { plural, tilde, useFound, type Code } from './data'
import { Weeks } from './GroundPlan'

const KIND: Record<FoundWork['kind'], [string, string]> = {
  plan: ['textline', 'left open by a plan'], list: ['tasks', 'not ticked in a document'], issues: ['link', 'open on GitHub'],
  branches: ['merge', 'not merged'], stashes: ['archive', 'put aside in git'], comments: ['edit', 'marked in the code'],
}
const listTick = () => useHub.setState((s) => ({ tick: { ...s.tick, todo: (s.tick.todo ?? 0) + 1 } }))

// ── loose ends ──────────────────────────────────────────────────────────────
export function LooseEnds({ p, code, can }: { p: ProjectDetail; code: Code; can: boolean }) {
  const { list: found, again } = useFound(p.id, true, code.view?.map.readAt)
  // What was just dealt with leaves the page at once; the hub is asked again behind it.
  const [gone, setGone] = useState<Set<string>>(new Set())
  const list = useMemo(() => found?.filter((g) => !gone.has(g.id)).map((g) => ({ ...g, items: g.items.filter((x) => !gone.has(x.id)) })).filter((g) => g.items.length || g.more), [found, gone])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  if (!list) return <p className="dim pad">Looking through the repository…</p>
  const total = list.reduce((n, g) => n + g.items.length + (g.more ?? 0), 0)
  const flip = (ids: string[], on: boolean) => setPicked((s) => { const n = new Set(s); for (const id of ids) if (on) n.add(id); else n.delete(id); return n })
  const act = async (ids: string[], fn: () => Promise<unknown>, ok: string) => { setBusy(true); setGone(new Set(ids)); setPicked(new Set()); if (await attempt(fn, ok)) { listTick(); await again() } else setPicked(new Set(ids)); setGone(new Set()); setBusy(false) }
  const keep = (to: 'todo' | 'step', where?: string) => { cast({ verb: 'send', to: 'rail:labors', silent: true }); void act([...picked], () => api.keepFound(p.id, [...picked].map((id) => ({ id })), to, where), to === 'step' ? `${plural(picked.size, 'step')} added to the plan.` : `${plural(picked.size, 'line')} added under ${where}.`) }
  return (
    <section className="loose">
      <div className="hb-lede"><p>Work that was already written down somewhere in <span data-own>{p.name}</span>: plans, notes, branches, comments. Nothing joins your list until you pick it. What you set aside does not come back.</p></div>
      {!list.length && <Empty title="No loose ends." script="nothing left lying" acts={can ? <button type="button" onClick={() => void attempt(() => api.restoreFound(p.id)).then((r) => { if (r) { useHub.getState().toast(r.restored ? `${plural(r.restored, 'thing')} brought back.` : 'Nothing was set aside.'); void again() } })}>Bring back what was set aside</button> : undefined}>No open boxes, unmerged branches, stashes or TODO comments were found{code.view?.map.readAt ? '.' : '. A reading also opens the plans and lists what they leave open.'}</Empty>}
      {list.map((g) => {
        const ids = g.items.map((x) => x.id), all = ids.length > 0 && ids.every((x) => picked.has(x)), some = ids.some((x) => picked.has(x))
        const long = g.items.length > 8 && !open[g.id]
        return (
          <section key={g.id} className="lo-group plaque">
            <header>
              {can && <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = some && !all }} aria-label={`Pick everything in ${g.title}`} onChange={(e) => flip(ids, e.target.checked)} />}
              <Icon name={KIND[g.kind][0]} size={16} />
              <div><h3 data-own={g.path ? '' : undefined}>{g.title}</h3><small>{plural(g.items.length + (g.more ?? 0), 'thing')} {KIND[g.kind][1]}{g.path && <> · <FileLink path={g.path}>{g.path}</FileLink></>}{g.at && ` · ${ago(g.at)}`}</small></div>
              {can && <button type="button" className="ghost small" disabled={busy} title="Leave all of this off the list. It can be brought back." onClick={() => void act([g.id], () => api.dismissFound(p.id, [g.id]), `${g.title}: set aside.`)}>Set aside</button>}
            </header>
            <ul>{(long ? g.items.slice(0, 6) : g.items).map((x) => (
              <li key={x.id} className={picked.has(x.id) ? 'on' : ''}>
                <label>{can && <input type="checkbox" checked={picked.has(x.id)} onChange={(e) => flip([x.id], e.target.checked)} />}<span data-own>{x.text}</span></label>
                {x.url ? <a className="hb-file" href={x.url} target="_blank" rel="noreferrer noopener">open</a> : (x.path ?? (x.line ? g.path : undefined)) ? <FileLink path={(x.path ?? g.path)!} line={x.line}>{x.path && x.path !== g.path ? x.path.split('/').pop() : ''}{x.line ? `:${x.line}` : ''}</FileLink> : null}
              </li>
            ))}</ul>
            {long && <button type="button" className="ghost small" onClick={() => setOpen((o) => ({ ...o, [g.id]: true }))}>and {g.items.length - 6} more</button>}
            {!!g.more && !long && <small className="dim pad">{g.more} more are not listed.</small>}
          </section>
        )
      })}
      {total > 0 && can && <p className="dim lo-back"><button type="button" className="link" onClick={() => void attempt(() => api.restoreFound(p.id)).then((r) => { if (r) { useHub.getState().toast(r.restored ? `${plural(r.restored, 'thing')} brought back.` : 'Nothing was set aside.'); void again() } })}>Bring back what was set aside</button></p>}
      {picked.size > 0 && (
        <div className="lo-bar plaque" role="toolbar" aria-label="What to do with the ones you picked">
          <b>{picked.size} picked</b>
          <button type="button" className="primary" disabled={busy} onClick={() => keep('todo', 'Now')}>To Now</button>
          <button type="button" disabled={busy} onClick={() => keep('todo', 'Next')}>To Next</button>
          <button type="button" disabled={busy} onClick={() => keep('todo', 'Someday')}>To Someday</button>
          <button type="button" disabled={busy} title="Each becomes a rung of the plan" onClick={() => keep('step')}>Make them steps</button>
          <span className="spacer" />
          <button type="button" className="ghost" disabled={busy} onClick={() => void act([...picked], () => api.dismissFound(p.id, [...picked]), 'Set aside.')}>Set aside</button>
          <button type="button" className="ghost icon-btn" aria-label="Pick none" title="Pick none" onClick={() => setPicked(new Set())}><Icon name="x" size={14} /></button>
        </div>
      )}
    </section>
  )
}

// ── the plans it holds ──────────────────────────────────────────────────────
const PLAN_WORD: [PlanState, string][] = [['current', 'Still wanted'], ['done', 'Done'], ['dropped', 'Dropped'], ['unsure', 'Not sure']]
export function CodePlans({ p, code, can }: { p: ProjectDetail; code: Code; can: boolean }) {
  const { list, again } = useFound(p.id, true, code.view?.map.readAt)
  const [all, setAll] = useState(false)
  const v = code.view
  const docs = v?.facts.docs ?? []
  if (!v) return <p className="dim pad">Looking at the code…</p>
  const plans = [...v.map.plans].sort((a, b) => ['current', 'unsure', 'done', 'dropped'].indexOf(a.state) - ['current', 'unsure', 'done', 'dropped'].indexOf(b.state))
  const known = new Set(plans.map((x) => x.path))
  const unread = docs.filter((d) => d.plan && !known.has(d.path)).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
  const rest = docs.filter((d) => !d.plan && !known.has(d.path)).sort((a, b) => Number(a.record) - Number(b.record) || a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
  const left = (m: MapPlan) => { const g = list?.find((x) => x.kind === 'plan' && x.path === m.path); return new Map((g?.items ?? []).map((x) => [x.text, x.id])) }
  const add = async (m: MapPlan, text: string) => {
    const id = left(m).get(text)
    if (await attempt<unknown>(() => (id ? api.keepFound(p.id, [{ id }], 'todo', 'Next') : api.addTodo(p.id, { text, list: 'Next' })), 'On the list, under Next.')) { listTick(); await again() }
  }
  return (
    <section className="plans">
      <div className="hb-lede"><p>The plans <span data-own>{p.name}</span> already holds, and what each one still leaves open. Say which are still wanted; the rest stop asking for your attention.</p>
        {can && v.canRead && !code.reading && <button type="button" className="chip" onClick={() => void attempt(() => api.readCode(p.id, { areas: [], plans: true }), 'Reading the plans.').then((s) => s && code.put((x) => (x ? { ...x, reading: s } : x)))}><Icon name="eye" size={13} /> {plans.length ? 'Read the plans again' : 'Read the plans'}</button>}
        {code.reading && <span className="chip lit" data-own>{v.reading.step ?? 'Reading'}</span>}</div>
      {plans.map((m) => {
        const waiting = left(m)
        return (
          <article key={m.id} className={`pl plaque s-${m.state}`}>
            <header><div><h3 data-own>{m.title}</h3><small><FileLink path={m.path}>{m.path}</FileLink>{m.written && ` · written ${since(m.written)}`}</small></div><span className="spacer" />
              <div className="pl-state" role="radiogroup" aria-label={`Where the plan “${m.title}” stands`}>{PLAN_WORD.map(([s, l]) => <button key={s} type="button" role="radio" aria-checked={m.state === s} disabled={!can} className={m.state === s ? 'on' : ''} onClick={() => void code.change(() => api.mapPlan(p.id, m.id, s))}>{l}</button>)}</div></header>
            {m.says && <p data-own>{m.says}</p>}
            {m.open.length > 0 && m.state !== 'done' && m.state !== 'dropped' && <ul className="pl-open">{m.open.map((t) => { const gone = !!list && !waiting.has(t); return <li key={t} className={gone ? 'gone' : ''}><span data-own>{t}</span>{can && (gone ? <small className="dim">dealt with</small> : <button type="button" className="ghost small" onClick={() => void add(m, t)}>To the list</button>)}</li> })}</ul>}
          </article>
        )
      })}
      {!plans.length && !unread.length && <Empty title="No plans were found in it." script="where to next">A plan is a document in a folder like <code>plans</code> or <code>docs/briefs</code>, or one called plan, roadmap, brief or design.</Empty>}
      {unread.length > 0 && <><h2 className="rule"><span>{plans.length ? 'More plans, not read' : 'Plans, not read yet'}</span></h2><Docs list={unread} /></>}
      {rest.length > 0 && <><h2 className="rule"><span>Other documents · {rest.length}</span></h2><Docs list={all ? rest : rest.slice(0, 12)} />{rest.length > 12 && <p className="dim"><button type="button" className="link" onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${rest.length}`}</button></p>}</>}
    </section>
  )
}
const Docs = ({ list }: { list: CodeDoc[] }) => (
  <ul className="docs plaque">{list.map((d) => <li key={d.path}><button type="button" onClick={() => lookAt(d.path)}><b data-own>{d.title}</b><small data-own>{d.path}</small></button><small className="dim">{d.words.toLocaleString()} words</small>{d.at && <time>{ago(d.at)}</time>}</li>)}</ul>
)

// ── the repository ──────────────────────────────────────────────────────────
export function Repository({ p, code, can }: { p: ProjectDetail; code: Code; can: boolean }) {
  const [every, setEvery] = useState(false)
  const v = code.view
  const max = useMemo(() => Math.max(1, ...(v?.facts.languages ?? []).map((l) => l.lines)), [v])
  if (!v) return <p className="dim pad">{code.error ?? 'Looking at the repository…'}</p>
  const s = v.state, f = v.facts
  const branches = s.branches.filter((b) => !b.current)
  const switchTo = (name: string) => void copyText(`git switch ${/^[\w./-]+$/.test(name) ? name : `'${name}'`}`, 'The command is copied.')
  return (
    <section className="rp">
      <div className="rp-cols">
        <div>
          <section className="plaque rp-box">
            <header><h3>Lately</h3><small>{plural(s.commitCount, 'commit')}{s.tag ? <> · {s.tag.since ? `${s.tag.since} since ` : 'at '}<span data-own>{s.tag.name}</span></> : ''}</small></header>
            <Weeks weeks={s.weeks} />
            <ol className="rp-commits">{s.commits.map((c) => <li key={c.sha}><span data-own>{c.subject}</span><small data-own>{c.author}</small><button type="button" className="hb-file" title="Copy the commit" onClick={() => void copyText(c.sha, 'Commit copied.')}>{c.sha.slice(0, 7)}</button><time>{ago(c.at)}</time></li>)}</ol>
          </section>
          {branches.length > 0 && <section className="plaque rp-box">
            <header><h3>Branches with work {s.main ? <span data-own>{s.main}</span> : 'the main one'} does not have</h3><small>{s.mergedBranches ? `${s.mergedBranches} more are merged` : ''}</small></header>
            <ul className="rp-branches">{(every ? branches : branches.slice(0, 10)).map((b) => <li key={b.name}><button type="button" className="link" title="Copy the command that switches to it" onClick={() => switchTo(b.name)} data-own>{b.name}</button><span data-own>{b.subject}</span><small title={`${plural(b.ahead, 'commit')} of its own${b.behind ? `, ${b.behind} behind` : ''}`}>+{b.ahead}{b.behind ? ` −${b.behind}` : ''}</small>{b.worktree && <small className="chip" title={b.worktree} data-own>in {tilde(b.worktree)}</small>}<time>{ago(b.at)}</time></li>)}</ul>
            {branches.length > 10 && <button type="button" className="ghost small" onClick={() => setEvery((x) => !x)}>{every ? 'Show fewer' : `Show all ${branches.length}`}</button>}
          </section>}
        </div>
        <div>
          <Check p={p} code={code} />
          <section className="plaque rp-box">
            <header><h3>What it is made of</h3><small>{plural(f.files, 'file')}, {plural(f.lines, 'line')}</small></header>
            {f.stack.length > 0 && <p className="rp-stack">{f.stack.map((x) => <span key={x} className="chip" data-own>{x}</span>)}</p>}
            <ul className="rp-langs">{f.languages.slice(0, 7).map((l) => <li key={l.name} title={`${plural(l.files, 'file')}, ${plural(l.lines, 'line')}`}><span data-own>{l.name}</span><i aria-hidden><b style={{ width: `${Math.max(1.5, (l.lines / max) * 100)}%` }} /></i><small>{l.lines.toLocaleString()}</small></li>)}</ul>
            <dl className="rp-facts">
              <dt>Tests</dt><dd>{f.tests.files ? plural(f.tests.files, 'file') : 'none found'}</dd>
              {f.services.length > 0 && <><dt>Services</dt><dd>{f.services.map((x) => <FileLink key={x.name + x.from} path={x.from}>{x.name}</FileLink>)}</dd></>}
              {f.env.length > 0 && <><dt>Settings it reads</dt><dd>{f.env.slice(0, 24).map((x) => <code key={x} data-own>{x}</code>)}{f.env.length > 24 && ` and ${f.env.length - 24} more`}</dd></>}
              {f.hot.length > 0 && <><dt>Changes most</dt><dd>{f.hot.slice(0, 6).map((h) => <FileLink key={h.path} path={h.path}>{h.path.split('/').pop()} <small>{h.changes}</small></FileLink>)}</dd></>}
            </dl>
          </section>
          {isHubOwner(useHub.getState().me) && can && <Privacy p={p} code={code} />}
        </div>
      </div>
    </section>
  )
}

function Check({ p, code }: { p: ProjectDetail; code: Code }) {
  const v = code.view!
  const own = v.facts.commands.filter((c) => ['test', 'check', 'build'].includes(c.kind))
  const [run, setRun] = useState(v.check?.command ?? own.find((c) => c.kind === 'test')?.run ?? own[0]?.run ?? '')
  const [open, setOpen] = useState(false)
  const owner = isHubOwner(useHub((s) => s.me))
  const c = v.check, live = c?.state === 'running'
  if (!own.length && !c) return null
  const go = async () => { cast({ verb: 'send', from: '.rp-check', silent: true }); const r = await attempt(() => api.checkCode(p.id, run)); if (r) code.put((x) => (x ? { ...x, check: r } : x)) }
  return (
    <section className={`plaque rp-box rp-check ${c ? `c-${c.state}` : ''}`}>
      <header><h3>Does it pass?</h3><small>runs on a copy of what is committed, sealed off, without the network</small></header>
      {owner && <div className="rp-run"><select value={run} aria-label="Which check to run" onChange={(e) => setRun(e.target.value)}>{own.map((x) => <option key={x.run} value={x.run}>{x.run}</option>)}{c && !own.some((x) => x.run === c.command) && <option value={c.command}>{c.command}</option>}</select><button type="button" className="primary" disabled={live || !run} onClick={() => void go()}>{live ? 'Running' : 'Run it'}</button></div>}
      {c && <div className="rp-said" role="status">
        {live ? <><Ophan state="working" size={16} /> <span>Running <code>{c.command}</code>, begun {since(c.at)}</span></>
          : <><Icon name={c.state === 'passed' ? 'check' : 'x'} size={16} /> <span><b>{c.state === 'passed' ? 'It passed' : 'It failed'}</b> {since(c.at)}{c.seconds !== undefined && `, in ${c.seconds < 90 ? `${c.seconds} s` : `${Math.round(c.seconds / 60)} min`}`}{c.head !== v.state.head && ', at an older commit'}</span>{c.output && <button type="button" className="ghost small" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'What it said'}</button>}</>}
      </div>}
      {c && !live && (open || c.state === 'failed') && c.output && <pre className="rp-out" data-own>{c.output}</pre>}
    </section>
  )
}

function Privacy({ p, code }: { p: ProjectDetail; code: Code }) {
  const on = code.view!.privateNotes
  const set = async () => { const r = await attempt(() => api.codePrivate(p.id, !on), on ? 'Miracle’s papers can be committed now.' : 'Miracle’s papers stay on this machine.'); if (r) code.put((x) => (x ? { ...x, privateNotes: r.privateNotes } : x)) }
  return (
    <section className="plaque rp-box rp-private">
      <button type="button" role="switch" aria-checked={on} className={`switch ${on ? 'on' : ''}`} onClick={() => void set()} aria-label="Keep Miracle’s papers out of git"><i /></button>
      <div><b>Keep Miracle’s papers out of git</b><small>{on ? 'The map, the plan, the list and the notes in .project/ stay on this machine and are never part of a commit.' : 'The .project/ folder can be committed, so the map, the plan and the list travel with the code.'}</small></div>
    </section>
  )
}
