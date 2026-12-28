// A task, opened. One panel with four insides, and nobody has to pick which:
//   build     the ladder of steps Miracle climbs, live; then the moment you try it: what changed, what was checked,
//             the picture if one was taken, Keep or send it back with a reason
//   by hand   a checklist you tick, with a due day, what you wait on, cost and hours only where they help
//   decide    a question, the ways to settle it, your answer
//   find out  what Miracle found, where from, and whether that answers it
import { useEffect, useState, type ReactNode } from 'react'
import { api, transport, type Goal, type GoalTask, type TaskFields, type TaskKind } from '../../api'
import { wouldLoop } from '../../goals/layout'
import { elapsed, KIND, KINDS, local, MARK_ICON, markOf, stateLine } from '../../goals/logic'
import { Md } from '../../md'
import { tick } from '../../phone'
import { linkProps } from '../../router'
import { Icon } from '../../sigils'
import { ago, since } from '../../store'
import { Menu, Rewrite } from '../home/bits'
import { dayWord, money } from '../World'
import type { TreeEdit } from './Tree'

export type Run = (call: () => Promise<Goal | unknown>, guess?: (g: Goal) => Goal, ok?: string) => Promise<boolean>
interface Props { goal: Goal; task: GoalTask; can: boolean; owner: boolean; run: Run; edit: TreeEdit | null; onPick: (id: string | null) => void; onClose?: () => void }

/** Something is being worked on this moment: a thread that keeps stitching, and how long it has been. */
export function Weave({ since: from, children }: { since?: string; children?: ReactNode }) {
  const [, beat] = useState(0)
  useEffect(() => { if (!from) return; const t = setInterval(() => beat((n) => n + 1), 1000); return () => clearInterval(t) }, [from])
  return (
    <span className="gl-weave">
      <svg viewBox="0 0 60 16" width="60" height="16" aria-hidden><path className="w-warp" d="M2,8H58" /><path className="w-weft" d="M2,8Q7,0 12,8T22,8T32,8T42,8T52,8L58,8" pathLength={1} /></svg>
      {children}{from && <time>{elapsed(from)}</time>}
    </span>
  )
}

export function TaskPanel({ goal, task: t, can, owner, run, edit, onPick, onClose }: Props) {
  const p = goal.project, g = goal.id
  const by = new Map(goal.tasks.map((x) => [x.id, x]))
  const m = markOf(t)
  const live = goal.stage === 'going'
  const draft = goal.stage === 'drawn'
  const open = t.state !== 'done' && t.state !== 'working' && t.state !== 'try'
  const patch = (b: TaskFields, guess?: Partial<GoalTask>) => run(() => api.patchTask(p, g, t.id, b), (x) => local.patch(x, t.id, guess ?? (b as Partial<GoalTask>)))
  const shape = goal.tasks.map((x) => ({ id: x.id, needs: x.needs }))
  const canNeed = goal.tasks.filter((x) => x.id !== t.id && !t.needs.includes(x.id) && !wouldLoop(shape, t.id, x.id))
  return (
    <article className={`tp m-${m} k-${t.kind}`} aria-label={`Task: ${t.title}`}>
      <header className="tp-head">
        <span className="gt-seal" aria-hidden><Icon name={MARK_ICON[m]} size={16} className={m === 'working' ? 'spin' : ''} /></span>
        <div className="tp-kind">
          {can && open ? (
            <Menu side="left" label="What kind of task this is" items={KINDS.map((k) => ({ label: KIND[k].label, hint: KIND[k].what, icon: KIND[k].icon, on: k === t.kind, run: () => void patch({ kind: k as TaskKind }) }))}>
              <span className="chip" data-own><Icon name={KIND[t.kind].icon} size={12} /> {KIND[t.kind].label} <Icon name="down" size={10} /></span>
            </Menu>
          ) : <span className="chip" data-own title={KIND[t.kind].what}><Icon name={KIND[t.kind].icon} size={12} /> {KIND[t.kind].label}</span>}
          <span className="tp-state" data-own>{stateLine(t, by)}</span>
        </div>
        {onClose && <button type="button" className="ghost icon-btn" aria-label="Close this task" title="Close (Esc)" onClick={onClose}><Icon name="x" size={15} /></button>}
      </header>
      <h2 className="tp-title"><Rewrite value={t.title} can={can && !!edit} label="Reword this task" onSave={(v) => { if (v) edit?.rename(t.id, v) }} /></h2>
      <p className="tp-why"><Rewrite value={t.why} can={can} area label="What is true when this is done" empty="Say what is true when this is done." onSave={(v) => patch({ why: v })} /></p>

      <dl className="tp-rel">
        <dt>Hangs on</dt>
        <dd>
          {t.needs.map((id) => by.get(id) && <span key={id} className={`tp-chip m-${markOf(by.get(id)!)}`}><button type="button" onClick={() => onPick(id)} data-own>{by.get(id)!.title}</button>{can && edit && open && <button type="button" className="x" aria-label={`Stop waiting for “${by.get(id)!.title}”`} title="Cut: no longer wait for this" onClick={() => edit.link(id, t.id, false)}><Icon name="x" size={10} /></button>}</span>)}
          {!t.needs.length && <span className="dim">nothing: it can begin any time</span>}
          {can && edit && open && canNeed.length > 0 && <Menu side="left" label="Make it wait for another task" items={canNeed.map((x) => ({ label: x.title, run: () => edit.link(x.id, t.id, true) }))}><span className="tp-add"><Icon name="plus" size={11} /></span></Menu>}
        </dd>
        <dt>Opens</dt>
        <dd>
          {t.feeds.map((id) => by.get(id) && <span key={id} className={`tp-chip m-${markOf(by.get(id)!)}`}><button type="button" onClick={() => onPick(id)} data-own>{by.get(id)!.title}</button></span>)}
          {!t.feeds.length && <span className="tp-chip goal"><Icon name="labors" size={11} /> <span data-own>the goal itself</span></span>}
        </dd>
      </dl>

      {t.trouble && <div className="gl-trouble" role="alert"><Icon name="x" size={15} /><div><b>It is stuck</b><p data-own>{t.trouble}</p>{can && <button type="button" onClick={() => void run(() => api.taskDo(p, g, t.id, 'start'), (x) => ({ ...x, tasks: x.tasks.map((y) => (y.id === t.id ? { ...y, state: 'working' as const, trouble: undefined } : y)) }))}>Try it again</button>}</div></div>}

      {t.kind === 'code' && <Build t={t} goal={goal} can={can} owner={owner} run={run} patch={patch} />}
      {t.kind === 'hands' && <ByHand t={t} goal={goal} can={can} run={run} patch={patch} />}
      {t.kind === 'think' && <Decide t={t} goal={goal} can={can} run={run} patch={patch} />}
      {t.kind === 'look' && <FindOut t={t} goal={goal} can={can} run={run} />}

      {t.body && t.kind !== 'hands' && <div className="tp-body"><Md src={t.body} /></div>}
      {!live && !draft && t.state !== 'done' && goal.stage === 'resting' && <p className="tp-note">This goal is resting, so nothing here starts by itself.</p>}
      {draft && <p className="tp-note">A draft: nothing starts until you approve the tree.</p>}

      {t.state === 'done' && (
        <p className="tp-done"><Icon name="check" size={14} /> Done {since(t.doneAt)}.{t.change && (t.change.undone ? <> It was later taken back out. <a {...linkProps(`/labors/${p}/history`)}>See the history</a></> : <> It is in the project’s history. <a {...linkProps(`/labors/${p}/history?undo=${encodeURIComponent(t.change.id)}`)}>Undo it</a></>)}</p>
      )}
      {can && edit && (
        <footer className="tp-foot">
          {open && <label className="tp-guess" title="Drawn faint: what it is depends on something not known yet"><input type="checkbox" checked={!!t.guess} onChange={(e) => void patch({ guess: e.target.checked })} /> <span>Only a guess for now</span></label>}
          <span className="spacer" />
          {t.state !== 'done' && <button type="button" className="ghost tp-remove" onClick={() => edit.remove(t.id)}><Icon name="trash" size={13} /> Take it out</button>}
        </footer>
      )}
    </article>
  )
}

// the picture taken when the work was finished. It is fetched like everything else, so it is shown wherever the hub is reached from
function Shot({ errand }: { errand: string }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let url: string | undefined, gone = false
    transport.fetch(`/api/errands/${encodeURIComponent(errand)}/shot`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : Promise.reject(new Error('none')))).then((b) => { if (gone) return; url = URL.createObjectURL(b); setSrc(url) }).catch(() => {})
    return () => { gone = true; if (url) URL.revokeObjectURL(url) }
  }, [errand])
  return src ? <a className="seal-shot tp-shot" href={src} target="_blank" rel="noreferrer" title="Open the picture"><img src={src} alt="What it looked like when Miracle finished" /></a> : null
}

// ── steps: a ladder for building, a checklist for doing ──────────────────────
function Steps({ t, goal, can, run, patch, tickable }: { t: GoalTask; goal: Goal; can: boolean; run: Run; patch: (b: TaskFields, guess?: Partial<GoalTask>) => Promise<boolean>; tickable?: boolean }) {
  const [text, setText] = useState('')
  const fixed = t.state === 'done' || t.state === 'try' || (t.state === 'working' && !tickable)
  const texts = t.steps.map((s) => s.text)
  const write = (list: string[]) => patch({ steps: list }, { steps: list.map((x, i) => ({ id: String(i), text: x, state: t.steps.find((s) => s.text === x)?.state ?? 'todo' })) })
  const toggle = (id: string, done: boolean) => { tick(done ? 12 : 6); void run(() => api.taskDo(goal.project, goal.id, t.id, 'step', { step: id, done }), (x) => local.step(x, t.id, id, done)) }
  return (
    <>
      <ol className={`tp-steps ${tickable ? 'ticks' : 'ladder'}`}>
        {t.steps.map((s, i) => (
          <li key={s.id + s.text} className={`s-${s.state}`}>
            {tickable
              ? <button type="button" role="checkbox" aria-checked={s.state === 'done'} className="tp-tick" disabled={!can || t.state === 'done'} aria-label={s.text} onClick={() => toggle(s.id, s.state !== 'done')}><Icon name="check" size={13} /></button>
              : <span className="tp-rung" aria-hidden>{s.state === 'done' ? <Icon name="check" size={11} /> : s.state === 'doing' ? <Icon name="errands" size={12} className="spin" /> : <b>{i + 1}</b>}</span>}
            <span className="tp-step-text"><Rewrite value={s.text} can={can && !fixed && !s.node} label="Reword this step" onSave={(v) => write(v ? texts.map((x, j) => (j === i ? v : x)) : texts.filter((_, j) => j !== i))} /></span>
            {s.state === 'doing' && !tickable && <small className="tp-now">now</small>}
            {can && !fixed && !s.node && <button type="button" className="ghost icon-btn tp-x" aria-label={`Remove the step: ${s.text}`} title="Remove this step" onClick={() => void write(texts.filter((_, j) => j !== i))}><Icon name="x" size={11} /></button>}
          </li>
        ))}
      </ol>
      {can && !fixed && !t.steps.some((s) => s.node) && (
        <form className="tp-addstep" onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(''); void write([...texts, v]) }}>
          <Icon name="plus" size={13} /><input value={text} placeholder={t.steps.length ? 'Another step' : tickable ? 'Add a step to tick off' : 'Add a step for Miracle to climb'} aria-label="Add a step" onChange={(e) => setText(e.target.value)} />
        </form>
      )}
    </>
  )
}

function Build({ t, goal, can, owner, run, patch }: { t: GoalTask; goal: Goal; can: boolean; owner: boolean; run: Run; patch: (b: TaskFields, guess?: Partial<GoalTask>) => Promise<boolean> }) {
  const e = t.errand
  const [back, setBack] = useState<string | null>(null)
  const keep = () => { if (!e) return; tick(18); void run(() => api.errandAct(e.id, 'approve'), (x) => local.done(x, t.id, true), 'Kept. It is in the project’s history, where it can be undone.') }
  const send = () => { if (!e || !back?.trim()) return; const reason = back.trim(); setBack(null); void run(() => api.errandReject(e.id, reason), (x) => ({ ...x, tasks: x.tasks.map((y) => (y.id === t.id ? { ...y, state: 'working' as const, errand: { ...y.errand!, state: 'working' as const, doing: 'Going back over it', percent: 60 } } : y)) }), 'Sent back with your reason.') }
  return (
    <section className="tp-in">
      {t.state === 'try' && e && (
        <div className="tp-try">
          <h3>Try it, then keep it or send it back</h3>
          {e.refitted && <p className="tp-refit"><Icon name="merge" size={14} /> Newer work arrived while this was being built, and it was fitted to it. Look again even if you saw it before.</p>}
          {e.summary && <div className="tp-changed" data-own><Md src={e.summary} /></div>}
          {e.shot && <Shot errand={e.id} />}
          <ul className="tp-checked">
            <li className={`v-${e.verdict ?? 'unverified'}`}><Icon name={e.verdict === 'pass' ? 'check' : e.verdict === 'fail' ? 'x' : 'hour'} size={14} /><span>{e.verdict === 'pass' ? 'Its own check passed' : e.verdict === 'fail' ? 'Its own check failed' : 'Nothing checked it automatically'}{t.doneWhen && <> <code>{t.doneWhen}</code></>}</span></li>
            {!!e.filesChanged && <li><Icon name="textline" size={14} /><span>{e.filesChanged} {e.filesChanged === 1 ? 'file' : 'files'} changed. <a {...linkProps(`/errands/${e.id}`)}>See every line</a></span></li>}
            {e.doubts?.map((d, i) => <li key={i} className="v-doubt"><Icon name="eye" size={14} /><span><b>A second reader is not sure:</b> <span data-own>{d}</span></span></li>)}
          </ul>
          {owner ? (back === null ? (
            <div className="tp-acts"><button type="button" className="primary gl-keep" onClick={keep}><Icon name="check" size={15} /> Keep it</button><button type="button" onClick={() => setBack('')}>Send it back</button></div>
          ) : (
            <form className="tp-back" onSubmit={(ev) => { ev.preventDefault(); send() }}>
              <label htmlFor="tp-back">What is wrong with it?</label>
              <textarea id="tp-back" autoFocus rows={3} value={back} placeholder="Say what you saw. Miracle goes back over it with this." onChange={(ev) => setBack(ev.target.value)} onKeyDown={(ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) send(); if (ev.key === 'Escape') { ev.stopPropagation(); setBack(null) } }} />
              <div className="tp-acts"><button className="primary" disabled={!back.trim()}>Send it back</button><button type="button" className="ghost" onClick={() => setBack(null)}>Not now</button></div>
            </form>
          )) : <p className="tp-note">Only the owner of this hub can keep work.</p>}
          <p className="tp-small">Keeping saves it into the project. You can undo it later from the history.</p>
        </div>
      )}
      {t.state === 'working' && e && (
        <div className="tp-working" role="status">
          <Weave><b>Miracle is building this</b></Weave>
          {e.doing && <p data-own>{e.doing}</p>}
          {typeof e.percent === 'number' && <span className="tp-bar" aria-label={`${e.percent} percent`}><i style={{ width: `${e.percent}%` }} /></span>}
          {e.blocked && <p className="tp-blocked" data-own>{e.blocked}</p>}
          <a {...linkProps(`/errands/${e.id}`)}>Watch the work</a>
        </div>
      )}
      <h3 className="tp-h">{t.steps.length ? 'The ladder' : 'No steps yet'}<small>{t.steps.length ? 'the steps Miracle climbs, top to bottom' : 'Miracle works them out when it starts, or add your own'}</small></h3>
      <Steps t={t} goal={goal} can={can} run={run} patch={patch} />
      {(t.doneWhen || (can && t.state !== 'done')) && <p className="tp-donewhen"><span>Proved by</span> <Rewrite value={t.doneWhen ?? ''} can={can && t.state !== 'done' && t.state !== 'try'} label="The check that proves it" empty="a check Miracle chooses" onSave={(v) => patch({ doneWhen: v })} className="mono" /></p>}
      {can && goal.stage === 'going' && (t.state === 'ready' || t.state === 'stuck') && !t.trouble && <div className="tp-acts"><button type="button" className="primary" onClick={() => void run(() => api.taskDo(goal.project, goal.id, t.id, 'start'), (x) => ({ ...x, tasks: x.tasks.map((y) => (y.id === t.id ? { ...y, state: 'working' as const } : y)) }))}><Icon name="play" size={14} /> Start it now</button><small>Miracle would get to it by itself; this puts it first.</small></div>}
    </section>
  )
}

function ByHand({ t, goal, can, run, patch }: { t: GoalTask; goal: Goal; can: boolean; run: Run; patch: (b: TaskFields, guess?: Partial<GoalTask>) => Promise<boolean> }) {
  const [note, setNote] = useState('')
  const [more, setMore] = useState(false)
  const all = t.steps.length > 0 && t.steps.every((s) => s.state === 'done')
  const ready = t.state === 'ready' && goal.stage === 'going'
  const done = (on: boolean) => { tick(on ? 18 : 6); void run(() => api.taskDo(goal.project, goal.id, t.id, 'done', { done: on, note: note.trim() || undefined }), (x) => local.done(x, t.id, on)) }
  const has = t.due || t.waitingOn || t.cost != null || t.spent != null || t.hours != null
  return (
    <section className="tp-in">
      {has && (
        <ul className="tp-facts">
          {t.due && <li><Icon name="hours" size={13} /> due <b>{dayWord(t.due)}</b></li>}
          {t.waitingOn && <li><Icon name="hour" size={13} /> waiting on <b data-own>{t.waitingOn}</b>{t.checkBack && <>, look again {dayWord(t.checkBack)}</>}</li>}
          {t.cost != null && <li><Icon name="tag" size={13} /> about <b>{money(t.cost)}</b>{t.spent != null && <>, {money(t.spent)} spent</>}</li>}
          {t.hours != null && <li><Icon name="hour" size={13} /> about <b>{t.hours} h</b>{t.hoursDone != null && <>, {t.hoursDone} h in</>}</li>}
        </ul>
      )}
      {(t.steps.length > 0 || (can && t.state !== 'done')) && <h3 className="tp-h">Checklist{t.steps.length > 0 && <small>{t.steps.filter((s) => s.state === 'done').length} of {t.steps.length}</small>}</h3>}
      <Steps t={t} goal={goal} can={can} run={run} patch={patch} tickable />
      {t.body && <div className="tp-body" data-own><Md src={t.body} /></div>}
      {!!t.proof?.length && <ul className="tp-proof">{t.proof.map((f) => <li key={f}><a href={api.fileUrl(goal.project, f)} target="_blank" rel="noreferrer">{/\.(png|jpe?g|webp|gif|heic)$/i.test(f) ? <img src={api.fileUrl(goal.project, f)} alt={f} loading="lazy" /> : <span data-own>{f.split('/').pop()}</span>}</a></li>)}</ul>}
      {can && t.state !== 'done' && (
        <div className="tp-doit">
          {(ready || all) && <input className="tp-noteline" value={note} placeholder="Anything worth noting? What you saw, what it cost" aria-label="A note to keep with it" onChange={(e) => setNote(e.target.value)} />}
          <div className="tp-acts">
            <button type="button" className={`primary gl-keep ${all ? 'urge' : ''}`} disabled={!ready && !all && goal.stage !== 'going'} onClick={() => done(true)}><Icon name="check" size={15} /> I did this</button>
            <button type="button" className="ghost" aria-expanded={more} onClick={() => setMore((o) => !o)}>{more ? 'Fewer details' : 'Due day, cost, waiting on…'}</button>
          </div>
          {t.state === 'waiting' && <small className="dim">It waits for something below it, but if you have done it anyway, say so.</small>}
        </div>
      )}
      {can && t.state === 'done' && <div className="tp-acts"><button type="button" className="ghost" onClick={() => done(false)}><Icon name="undo" size={13} /> Not done after all</button></div>}
      {more && can && (
        <div className="tp-more">
          <label>Due<input type="date" value={t.due ?? ''} onChange={(e) => void patch({ due: e.target.value || null }, { due: e.target.value || undefined })} /></label>
          <label>Waiting on<input defaultValue={t.waitingOn ?? ''} placeholder="a delivery, a person" onBlur={(e) => { if (e.target.value !== (t.waitingOn ?? '')) void patch({ waitingOn: e.target.value || null }, { waitingOn: e.target.value || undefined }) }} /></label>
          <label>Look again on<input type="date" value={t.checkBack ?? ''} onChange={(e) => void patch({ checkBack: e.target.value || null }, { checkBack: e.target.value || undefined })} /></label>
          <label>Should cost<input type="number" min="0" step="any" defaultValue={t.cost ?? ''} onBlur={(e) => { const n = e.target.value === '' ? null : Number(e.target.value); if (n !== (t.cost ?? null)) void patch({ cost: n }, { cost: n ?? undefined }) }} /></label>
          <label>Did cost<input type="number" min="0" step="any" defaultValue={t.spent ?? ''} onBlur={(e) => { const n = e.target.value === '' ? null : Number(e.target.value); if (n !== (t.spent ?? null)) void patch({ spent: n }, { spent: n ?? undefined }) }} /></label>
          <label>Hours<input type="number" min="0" step="any" defaultValue={t.hours ?? ''} onBlur={(e) => { const n = e.target.value === '' ? null : Number(e.target.value); if (n !== (t.hours ?? null)) void patch({ hours: n }, { hours: n ?? undefined }) }} /></label>
        </div>
      )}
    </section>
  )
}

function Decide({ t, goal, can, run, patch }: { t: GoalTask; goal: Goal; can: boolean; run: Run; patch: (b: TaskFields, guess?: Partial<GoalTask>) => Promise<boolean> }) {
  const [own, setOwn] = useState('')
  const [again, setAgain] = useState(false)
  const decided = !!t.answer && !again
  const decide = (answer: string) => { if (!answer.trim()) return; tick(16); setAgain(false); setOwn(''); void run(() => api.taskDo(goal.project, goal.id, t.id, 'decide', { answer: answer.trim() }), (x) => ({ ...local.done(x, t.id, true), tasks: local.done(x, t.id, true).tasks.map((y) => (y.id === t.id ? { ...y, answer: answer.trim() } : y)) })) }
  return (
    <section className="tp-in">
      <h3 className="tp-q"><Rewrite value={t.question ?? ''} can={can && !decided} label="Reword the question" empty="What has to be decided?" onSave={(v) => patch({ question: v })} /></h3>
      {decided ? (
        <div className="tp-answer"><small>You decided</small><p data-own>{t.answer}</p>{can && <button type="button" className="ghost" onClick={() => setAgain(true)}>Change my mind</button>}</div>
      ) : (
        <>
          <ul className="gl-opts">
            {(t.options ?? []).map((o) => <li key={o.label}><button type="button" className={t.answer === o.label ? 'on' : ''} disabled={!can} onClick={() => decide(o.label)}><b data-own>{o.label}</b>{o.why && <small data-own>{o.why}</small>}</button></li>)}
          </ul>
          {can && <form className="gl-own" onSubmit={(e) => { e.preventDefault(); decide(own) }}><input value={own} placeholder={t.options?.length ? 'Or decide something else' : 'Write what you decide'} aria-label="Your own answer" onChange={(e) => setOwn(e.target.value)} /><button className="primary" disabled={!own.trim()}>Decide</button></form>}
          {t.state === 'waiting' && <p className="tp-note">It is easier to decide once what it hangs on is done, but you can decide now.</p>}
        </>
      )}
    </section>
  )
}

function FindOut({ t, goal, can, run }: { t: GoalTask; goal: Goal; can: boolean; run: Run }) {
  const [say, setSay] = useState<string | null>(null)
  const f = t.findings
  const agree = (yes: boolean) => { const words = say?.trim(); setSay(null); tick(yes ? 16 : 8); void run(() => api.taskDo(goal.project, goal.id, t.id, 'agree', yes ? { agree: true } : { agree: false, say: words }), (x) => (yes ? local.done(x, t.id, true) : { ...x, tasks: x.tasks.map((y) => (y.id === t.id ? { ...y, state: 'working' as const } : y)) })) }
  return (
    <section className="tp-in">
      {t.state === 'working' && <div className="tp-working" role="status"><Weave><b>Miracle is finding this out</b></Weave><p>It reads what the project has and looks things up. What it finds lands here, with where it came from.</p></div>}
      {f && (
        <div className="tp-found">
          <h3 className="tp-h">What was found<small>{ago(f.at)}</small></h3>
          <div data-own><Md src={f.text} /></div>
          {f.sources.length > 0 && <><h4>Where from</h4><ul className="tp-sources">{f.sources.map((s, i) => <li key={i}>{s.url ? <a href={s.url} target="_blank" rel="noreferrer noopener" data-own>{s.title}</a> : <span data-own>{s.title}</span>}</li>)}</ul></>}
        </div>
      )}
      {t.state === 'try' && can && (say === null ? (
        <div className="tp-acts"><button type="button" className="primary gl-keep" onClick={() => agree(true)}><Icon name="check" size={15} /> That answers it</button><button type="button" onClick={() => setSay('')}>Look again</button></div>
      ) : (
        <form className="tp-back" onSubmit={(e) => { e.preventDefault(); agree(false) }}>
          <label htmlFor="tp-say">What is missing or wrong?</label>
          <textarea id="tp-say" autoFocus rows={3} value={say} placeholder="Say what you still need to know." onChange={(e) => setSay(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setSay(null) } }} />
          <div className="tp-acts"><button className="primary" disabled={!say.trim()}>Look again</button><button type="button" className="ghost" onClick={() => setSay(null)}>Not now</button></div>
        </form>
      ))}
      {!f && t.state !== 'working' && <p className="tp-note">{goal.stage === 'going' ? (t.state === 'ready' ? 'Miracle will look into this next.' : 'Miracle looks into this once what it hangs on is done.') : 'Miracle looks into this once the tree is approved.'}</p>}
      {can && goal.stage === 'going' && t.state === 'ready' && <div className="tp-acts"><button type="button" onClick={() => void run(() => api.taskDo(goal.project, goal.id, t.id, 'start'), (x) => ({ ...x, tasks: x.tasks.map((y) => (y.id === t.id ? { ...y, state: 'working' as const } : y)) }))}><Icon name="play" size={14} /> Find out now</button></div>}
    </section>
  )
}
