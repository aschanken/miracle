import { KeepNote, KeepWork, keptWord } from './KeepWork'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type Errand, type ErrandDetail, type Petition, type Replay, type ReplayWhy } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { Md } from '../md'
import { go, linkProps, usePath } from '../router'
import { Empty, PageHead, State } from '../shell'
import { HoldSeal, Icon, Ophan } from '../sigils'
import { ago, since, attempt, isHubOwner, useHub, worksHere } from '../store'
import { BlockingPetition, Diff, ErrandRows, group, Line, putBackErrands, Related, removeErrands, SealCard } from './parts'

// The terminal emulator is fetched only when a terminal is opened.
const WorkerOutput = lazy(() => import('./Term').then((m) => ({ default: m.WorkerOutput })))
const Shell = lazy(() => import('./Term').then((m) => ({ default: m.Shell })))
type Tab = 'stream' | 'diff' | 'handoff' | 'brief' | 'replay' | 'output' | 'shell'

const NONE: Petition[] = []
const ORDER = ['blocked', 'review_ready', 'working', 'queued', 'failed', 'stopped', 'done']
const CLEARABLE = ['failed', 'stopped', 'done']
const TITLES: Record<string, string> = { blocked: 'Blocked on you', review_ready: 'Ready for your eye', working: 'Working', queued: 'Queued', failed: 'Failed', stopped: 'Stopped', done: 'Done' }

export function Errands() {
  const [, id] = usePath()
  const errands = useHub((s) => s.errands)
  const owner = useHub((s) => isHubOwner(s.me))
  if (id) return <ErrandView key={id} id={id} />
  return (
    <div className="page">
      <PageHead icon="errands" title="Errands" term="errands" sub={<>Each errand has a <Word id="scryer" />: it answers the <Word id="worker">worker</Word>, guards the budget, and runs the check.</>} />
      {!errands.length && <Empty title="No errands yet." script="wheels within wheels" acts={<><button className="primary" onClick={() => go('/labors')}>Open a plan</button><button onClick={() => go('/voice/voice')}>Tell the Voice what you want</button></>}>An errand is one piece of work handed to an agent. Send one from a rung of a plan, or just say what you want.</Empty>}
      {ORDER.map((st) => {
        const list = errands.filter((e) => e.state === st)
        return list.length ? <section key={st}><h2 className="rule"><span>{TITLES[st]}</span>{owner && list.length > 1 && CLEARABLE.includes(st) && <button className="tiny ghost" title="Take all of these off the list. You can put them back." onClick={() => void removeErrands(list)}>{`Remove all ${list.length}`}</button>}</h2><ErrandRows list={st === 'done' ? list.slice(0, 12) : list} /></section> : null
      })}
      {owner && <Removed />}
    </div>
  )
}

/** What was taken off the list, folded at its foot until it is wanted. */
function Removed() {
  const tick = useHub((s) => s.tick.errand ?? 0)
  const projects = useHub((s) => s.projects)
  const [list, setList] = useState<Errand[]>([])
  const load = () => api.errands({ removed: 1 }).then((l) => l.sort((a, b) => (b.removedAt ?? '').localeCompare(a.removedAt ?? '')))
  useEffect(() => { let live = true; load().then((l) => live && setList(l)).catch(() => {}); return () => { live = false } }, [tick])
  if (!list.length) return null
  return (
    <details className="removed-errands">
      <summary>{`Removed (${list.length})`}</summary>
      <ul className="rows wide">
        {list.map((e) => (
          <li key={e.id} className="errand-li"><a className="row trashed" {...linkProps('/errands/' + e.id)}>
            <div><b data-own>{e.title}</b><small>{`${projects.find((p) => p.id === e.project)?.name ?? e.project} · removed ${since(e.removedAt)}`}</small></div>
            <State s={e.state} />
          </a><button className="tiny" onClick={() => void putBackErrands([e.id])}>Put back</button></li>
        ))}
      </ul>
    </details>
  )
}

function ErrandView({ id }: { id: string }) {
  const tick = useHub((s) => s.tick.errand ?? 0)
  const projects = useHub((s) => s.projects)
  const [e, setE] = useState<ErrandDetail | null>(null)
  const [text, setText] = useState('')
  const [tab, setTab] = useState<Tab>('stream')
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const [handoff, setHandoff] = useState<string | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const seen = useRef(false) // a refetch that fails in the background never throws you out of the page
  if (e) seen.current = true
  const petitions = useHub((s) => s.altar?.petitions) ?? NONE
  useEffect(() => { let live = true; api.errand(id).then((d) => live && setE(d)).catch(() => live && !seen.current && go('/errands', true)); return () => { live = false } }, [id, tick])
  useLayoutEffect(() => { if (tab === 'stream') end.current?.scrollIntoView({ block: 'end' }) }, [e?.messages.length, tab])
  // The handoff is written when the work comes up for review; until then there is none to ask for.
  const reviewed = !!e && (e.state === 'review_ready' || e.state === 'done')
  useEffect(() => { if (!reviewed) return; let live = true; api.errandHandoff(id).then((h) => live && setHandoff(h)).catch(() => {}); return () => { live = false } }, [id, reviewed, e?.updatedAt])
  if (!e) return <div className="page" />
  const proj = projects.find((p) => p.id === e.project)
  const blocking = e.removedAt ? NONE : petitions.filter((p) => p.errand === id)
  const act = (a: 'start' | 'stop') => { cast({ verb: a === 'stop' ? 'banish' : 'send', from: a === 'stop' ? '.errand-main' : undefined, to: a === 'start' ? 'rail:errands' : undefined }); return attempt(() => api.errandAct(id, a)) }
  const approve = async () => { const r = await attempt(() => api.errandAct(id, 'approve')); if (r) useHub.getState().toast(keptWord(e?.seal), 'seal') }
  const live = e.state === 'working' || e.state === 'queued'
  const ended = e.state === 'done' || e.state === 'failed' || e.state === 'stopped'
  // With something to read or decide, the side is given as much room as the work itself.
  const toRead = blocking.length > 0 || !!e.seal || e.state === 'blocked'
  const doubt = e.seal?.verifier?.recommended === 'send_back'
  return (
    <div className="page errand">
      <PageHead icon="errands" title={e.title} sub={<><a {...linkProps('/errands')}>Errands</a>{proj && <> · <a data-entity={`project:${proj.id}`} {...linkProps('/labors/' + proj.id)}>{proj.name}</a></>}{e.node && <> · <a data-entity={`rung:${e.project}/${e.node}`} {...linkProps(`/labors/${e.project}?rung=${e.node}`)}>rung <code>{e.node}</code></a></>} · {e.worker}{e.model ? ` (${e.model})` : ''}{e.branch && <> · <code>{e.branch}</code></>}{e.ports && !ended && <> · <span className="ports" title="These ports are this errand's alone while it lives, so what it starts never collides with another errand's">{`ports ${e.ports.first} to ${e.ports.last}`}</span></>}</>}>
        <Ophan state={e.state} cloud={!worksHere(e.worker)} spent={e.budget.tokens ? e.spent.tokens / e.budget.tokens : 0} size={30} />
        <State s={e.state} />
        {live && !e.removedAt ? <button className="ghost" onClick={() => void act('stop')}>Stop</button> : !e.removedAt && (e.state === 'stopped' || e.state === 'failed' || e.state === 'queued' || (e.state === 'blocked' && !blocking.length)) && <button className="ghost" onClick={() => void act('start')}>Start again</button>}
        {owner && !e.removedAt && <button className="ghost" title="Take this errand off the list. You can put it back." onClick={async () => { if (await removeErrands([e])) go('/errands') }}><Icon name="trash" size={14} /> {e.state === 'working' ? 'Stop and remove' : 'Remove'}</button>}
      </PageHead>
      {e.removedAt && <div className="plaque removed-note"><span>{`You removed this errand ${since(e.removedAt)}. Its records are kept.`}</span>{owner && <button className="primary" onClick={() => void putBackErrands([id])}>Put back</button>}</div>}

      <div className={`errand-grid ${toRead ? 'to-read' : ''}`}>
        <section className="errand-main plaque">
          <nav className="tabs inner">
            <a className={tab === 'stream' ? 'on' : ''} onClick={() => setTab('stream')}>Stream</a>
            <a className={tab === 'diff' ? 'on' : ''} onClick={() => setTab('diff')}>Diff{e.seal ? ` · ${e.seal.filesChanged}` : ''}</a>
            {handoff && <a className={tab === 'handoff' ? 'on' : ''} title="What it did against each thing the brief asked, written by the errand for whoever reviews it" onClick={() => setTab('handoff')}>Handoff</a>}
            <a className={tab === 'brief' ? 'on' : ''} onClick={() => setTab('brief')}>Brief</a>
            <a className={tab === 'replay' ? 'on' : ''} title="Everything that happened, in order, with the moments worth a look marked" onClick={() => setTab('replay')}>Replay</a>
            <a className={tab === 'output' ? 'on' : ''} title="What the worker's own process printed" onClick={() => setTab('output')}>Output</a>
            {owner && <a className={tab === 'shell' ? 'on' : ''} title="A shell of your own in the errand's folder" onClick={() => setTab('shell')}>Shell</a>}
          </nav>
          {tab === 'stream' && (
            <>
              <div className="stream">
                {group(e.messages).map((m) => Array.isArray(m)
                  ? <details key={m[0].id} className="line tools"><summary>{m.length} tool calls <time>{ago(m[m.length - 1].ts)}</time></summary>{m.map((x) => <Line key={x.id} m={x} />)}</details>
                  : <Line key={m.id} m={m} />)}
                {!e.messages.length && <p className="dim pad">Nothing said yet.</p>}
                {e.state === 'working' && <div className="line system working"><Icon name="errands" size={14} className="spin" /> working…</div>}
                <div ref={end} />
              </div>
              {!e.removedAt && <form className="composer" onSubmit={async (ev) => { ev.preventDefault(); const t = text.trim(); if (!t) return; setText(''); cast({ verb: 'send', from: '.errand-main .composer .primary', to: [...document.querySelectorAll('.errand-main .stream .line')].at(-1) ?? '.errand-main .stream' }); await attempt(() => api.errandSay(id, t)) }}>
                <textarea rows={1} value={text} placeholder="Speak into this errand. The Scryer relays it to the worker." onChange={(ev) => setText(ev.target.value)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ev.currentTarget.form?.requestSubmit() } }} />
                <button className="primary icon-btn" disabled={!text.trim()} aria-label="Send"><Icon name="send" size={18} /></button>
              </form>}
            </>
          )}
          {tab === 'diff' && <div className="diff-tab"><Commits e={e} /><Diff text={e.diff ?? ''} /></div>}
          {tab === 'handoff' && handoff && <div className="prose pad handoff" data-own><Md src={handoff} /></div>}
          {tab === 'brief' && <div className="prose pad"><Md src={e.brief} /></div>}
          {tab === 'replay' && <ReplayView id={id} at={e.updatedAt} />}
          <Suspense fallback={<p className="dim pad">Opening the terminal…</p>}>
            {tab === 'output' && <WorkerOutput id={id} live={!ended} />}
            {tab === 'shell' && owner && <Shell id={id} ended={ended} />}
          </Suspense>
        </section>

        <aside className="errand-side">
          {/* What it is waiting on is answered here, not hunted for on the Altar. */}
          {blocking.map((p) => <BlockingPetition key={p.id} p={p} to=".errand-main" />)}
          {e.state === 'blocked' && !blocking.length && <div className="plaque stuck-here"><h4>Blocked</h4><p className="dim">Its last words are in the stream. Write there and it carries on from what you say.</p></div>}
          {e.state === 'review_ready' && !e.removedAt && (
            <div className={`verdict plaque ${doubt ? 'doubt' : ''}`}>
              <h3>Your eye, then your seal</h3>
              <Md src={e.seal?.diffSummary ?? e.summary ?? 'The work is finished.'} className="told" />
              {doubt && <p className="verdict-doubt"><Icon name="eye" size={14} /><span>A second reader thinks this is not done yet. Its reasons are on the seal below{handoff ? <>, and the errand's own account is under <button className="link" onClick={() => setTab('handoff')}>Handoff</button></> : ''}.</span></p>}
              {reason === null ? (
                <div className="start">
                  {doubt && <button className="primary" onClick={() => setReason((e.seal?.verifier?.unmet ?? []).map((u) => `Not met: ${u}`).join('\n'))}>Send back</button>}
                  <KeepWork seal={e.seal} onKeep={() => void approve()} />
                  {!doubt && <button className="ghost" onClick={() => setReason('')}>Send back</button>}
                  <KeepNote seal={e.seal} />
                </div>
              ) : (
                <form onSubmit={async (ev) => { ev.preventDefault(); cast({ verb: 'send', to: '.errand-main' }); if (await attempt(() => api.errandReject(id, reason), 'Sent back with your words.')) setReason(null) }}>
                  <textarea autoFocus rows={3} placeholder="What is wrong with it?" value={reason} onChange={(ev) => setReason(ev.target.value)} required />
                  <button className="primary">Send back</button><button type="button" className="ghost" onClick={() => setReason(null)}>Cancel</button>
                </form>
              )}
            </div>
          )}
          {e.progress && <Progress p={e.progress} live={!ended && e.state !== 'review_ready'} />}
          {e.seal && <SealCard seal={e.seal} errand={e.id} said={e.state === 'review_ready'} />}
          {e.checklist.length > 0 && <div className="plaque"><h4>Its plan</h4><ul className="checks">{e.checklist.map((c, i) => <li key={i} className={c.done ? 'done' : ''}><Icon name={c.done ? 'check' : 'plus'} size={12} />{c.text}</li>)}</ul></div>}
          <div className="plaque budget">
            <h4>Spent</h4>
            <Meter label="minutes" v={e.spent.minutes} max={e.budget.minutes} />
            <Meter label="tokens" v={e.spent.tokens} max={e.budget.tokens} />
            <small className="dim">attempt {e.attempts || 1} · begun {since(e.createdAt)}</small>
          </div>
          <Related kind="errand" id={e.id} />
        </aside>
      </div>
    </div>
  )
}

function Meter({ label, v, max }: { label: string; v: number; max?: number }) {
  const f = (n: number) => n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))
  return <div className="meter"><span>{label}</span><b>{f(v)}{max ? ` / ${f(max)}` : ''}</b>{max ? <i style={{ ['--f' as any]: Math.min(1, v / max) }} className={v / max > 0.85 ? 'hot' : ''} /> : null}</div>
}

/** What the worker last said of itself: the thing in hand, how far along, what is behind it and ahead. */
function Progress({ p, live }: { p: NonNullable<Errand['progress']>; live: boolean }) {
  const pct = typeof p.percent === 'number' ? Math.max(0, Math.min(100, Math.round(p.percent))) : null
  return (
    <div className={`plaque progress ${p.blocked ? 'stuck' : ''}`}>
      <h4>{live ? 'Where it is' : 'Where it got to'}<time title={new Date(p.at).toLocaleString()}>{`said ${since(p.at)}`}</time></h4>
      {p.blocked && <p className="progress-blocked" role="status"><Icon name="flame" size={14} /><span><b>Stuck:</b> <span data-own>{p.blocked}</span></span></p>}
      <p className="progress-doing"><i className={live ? 'on' : ''} /><span data-own>{p.doing}</span></p>
      {pct !== null && <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ ['--f' as any]: pct / 100 }} /><b>{pct}%</b></div>}
      {p.next.length > 0 && <ul className="progress-list next">{p.next.map((t, i) => <li key={i} data-own>{t}</li>)}</ul>}
      {p.done.length > 0 && <details><summary>{`${p.done.length} done`}</summary><ul className="progress-list done">{p.done.map((t, i) => <li key={i}><Icon name="check" size={12} /><span data-own>{t}</span></li>)}</ul></details>}
    </div>
  )
}

/** The commits on the errand's branch, each with the rung it says it serves. */
function Commits({ e }: { e: ErrandDetail }) {
  if (!e.commits?.length) return null
  return (
    <details className="commits" open={e.commits.length <= 6}>
      <summary>{`${e.commits.length} ${e.commits.length === 1 ? 'commit' : 'commits'}`}</summary>
      <ul>{e.commits.map((c) => <li key={c.sha}><code>{c.sha.slice(0, 7)}</code><span data-own>{c.subject}</span>{c.task && <a className="chip" {...linkProps(`/labors/${e.project}?rung=${encodeURIComponent(c.task)}`)}>{`rung ${c.task}`}</a>}</li>)}</ul>
    </details>
  )
}

/** A record of any shape as a few plain lines: its fields one to a line, the ones that only repeat the row left out. */
function detailText(d: unknown): string {
  if (d == null) return ''
  if (typeof d !== 'object') return String(d)
  const say = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? (Array.isArray(v) ? v.map(say).join(', ') : Object.entries(v as object).map(([k, x]) => `${k} ${say(x)}`).join(', ')) : String(v))
  return Object.entries(d as Record<string, unknown>).filter(([k, v]) => v != null && v !== '' && !['id', 'ts', 'errand', 'project', 'summary', 'shortSha', 'subject'].includes(k)).map(([k, v]) => `${k}: ${say(v)}`).join('\n')
}
const WHY_WORD: Record<ReplayWhy, string> = { first_failing_check: 'The first check that failed', stall_without_commit: 'Where it stalled', petition_raised: 'It asked you something' }
const ROW_WORD: Record<string, string> = { message: 'said', step: 'step', commit: 'commit', scroll: 'hub', progress: 'progress', check: 'check' }
/** The whole errand in the order it happened, from every record the hub keeps of it. */
function ReplayView({ id, at }: { id: string; at: string }) {
  const [r, setR] = useState<Replay | null>(null)
  const [fail, setFail] = useState('')
  const [lit, setLit] = useState(-1)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => { let live = true; api.errandReplay(id).then((x) => live && setR(x)).catch((x) => live && setFail(x instanceof Error ? x.message : String(x))); return () => { live = false } }, [id, at])
  if (fail) return <p className="dim pad">{fail}</p>
  if (!r) return <p className="dim pad">Putting the errand back in order…</p>
  if (!r.timeline.length) return <p className="dim pad">Nothing has happened in this errand yet.</p>
  const jump = (i: number) => { setLit(i); list.current?.children[i]?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }
  const day = (t: string) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return (
    <div className="replay">
      {r.why.length > 0 && <p className="replay-why"><span>Worth a look</span>{r.why.map((w) => <button key={w.index + w.kind} className={`chip w-${w.kind}`} title={w.summary} onClick={() => jump(w.index)}>{WHY_WORD[w.kind] ?? w.kind}<time>{new Date(w.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time></button>)}</p>}
      <ol ref={list}>
        {r.timeline.map((x, i) => { const more = detailText(x.detail); return (
          <li key={i} className={`k-${x.kind} ${x.why ? 'marked' : ''} ${lit === i ? 'lit' : ''}`}>
            <time title={new Date(x.at).toLocaleString()}>{(i === 0 || day(x.at) !== day(r.timeline[i - 1].at) ? day(x.at) + ' ' : '') + new Date(x.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
            <em>{ROW_WORD[x.kind] ?? x.kind}</em>
            <div><b data-own>{x.actor}</b> <span data-own>{x.summary}</span>{more && more !== x.summary && <details><summary>more</summary><pre data-own>{more}</pre></details>}</div>
          </li>
        ) })}
      </ol>
    </div>
  )
}
