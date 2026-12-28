// The map of the code: its parts, what each one gives you and how far along it is. The model reads and says what is
// there; only you, or a check that ran, say what works. `Walk` goes through the ones nobody has confirmed, one at a time.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type FeatureState, type MapArea, type MapFeature, type ProjectDetail } from '../../api'
import { cast } from '../../aether'
import { go, setQuery, useQuery } from '../../router'
import { usePhone } from '../../phone'
import { Empty } from '../../shell'
import { Icon } from '../../sigils'
import { attempt, since, useHub } from '../../store'
import { FileLink, Inline, Menu, Over, Questions, Rewrite } from './bits'
import { STATES, plural, stateOf, type Code } from './data'
import { GroundPlan, Pip, REST, Tally } from './GroundPlan'

// ── the reading ─────────────────────────────────────────────────────────────
/** What the reading is doing, or what it would do. `quiet` leaves out what the page around it already says. */
export function ReadingStrip({ id, code, can, quiet }: { id: string; code: Code; can: boolean; quiet?: boolean }) {
  const v = code.view!
  const r = v.reading, map = v.map
  const [busy, setBusy] = useState(false)
  const stale = map.areas.filter((a) => a.changed), unread = map.areas.filter((a) => !a.what)
  const read = async (areas?: string[]) => {
    setBusy(true); cast({ verb: 'summon', from: '.reading', to: '.gp' })
    const s = await attempt(() => api.readCode(id, areas ? { areas } : {}))
    if (s) code.put((x) => (x ? { ...x, reading: s } : x))
    setBusy(false)
  }
  const stop = async () => { const s = await attempt(() => api.stopReading(id), 'It stops after the part it is on.'); if (s) code.put((x) => (x ? { ...x, reading: s } : x)) }
  if (r.state === 'reading') return (
    <div className="reading plaque on" role="status">
      <Icon name="eye" size={18} className="red" />
      <div><b data-own>{r.step ?? 'Reading'}</b><small>{r.total ? `${r.done} of ${r.total}` : 'getting ready'}</small></div>
      <span className="reading-bar" aria-hidden><i style={{ width: `${r.total ? Math.max(3, (r.done / r.total) * 100) : 3}%` }} /></span>
      {can && <button type="button" className="ghost small" onClick={() => void stop()}>Stop</button>}
    </div>
  )
  const trouble = (r.state === 'failed' || r.state === 'stopped') && r.error
  const words = trouble ? <>{r.error}</>
    : !map.areas.length ? <>There is no source code here to read yet.</>
    : !map.readAt ? <>Nobody has read this code yet. A reading goes through its {plural(map.areas.length, 'part')}, says what each one does and how far along it is, and opens the plans it finds.</>
    : <>Read {since(map.readAt)}{map.model ? <> by <span data-own>{map.model}</span></> : ''}. {stale.length ? `${plural(stale.length, 'part has', 'parts have')} changed since.` : unread.length ? `${plural(unread.length, 'part is', 'parts are')} still unread.` : 'Nothing has changed since.'}</>
  if (quiet && map.readAt && !stale.length && !trouble) return null
  const some = stale.length ? stale : unread
  return (
    <div className={`reading ${trouble || !map.readAt ? 'plaque' : ''}`}>
      <Icon name="eye" size={18} />
      <p>{words}{!v.canRead && map.areas.length > 0 && ' No model can be asked just now; everything else on this page works without one.'}</p>
      {can && v.canRead && map.areas.length > 0 && (
        !map.readAt || trouble ? <button type="button" className="primary" data-wakes disabled={busy} onClick={() => void read()}>{trouble ? (r.state === 'stopped' ? 'Go on reading' : 'Try again') : 'Read the code'}</button>
        : some.length ? <><button type="button" className="chip" disabled={busy} onClick={() => void read(some.map((a) => a.id))}>Read {stale.length ? 'what changed' : 'the rest'}</button><button type="button" className="ghost small" disabled={busy} onClick={() => void read()}>All of it again</button></>
        : <button type="button" className="ghost small" disabled={busy} onClick={() => void read()}>Read it again</button>
      )}
    </div>
  )
}

// ── one feature ─────────────────────────────────────────────────────────────
const NEEDS: FeatureState[] = ['built', 'unsure', 'partly']
/** Nobody has said it works, or the code moved since somebody did. */
export const unproven = (f: MapFeature) => (NEEDS.includes(f.state) && f.by !== 'you') || (!!f.changed && f.by === 'you' && f.state === 'works') || f.state === 'built'

function FeatureRow({ p, f, area, code, can }: { p: ProjectDetail; f: MapFeature; area?: MapArea; code: Code; can: boolean }) {
  const [editing, setEditing] = useState(false)
  const set = (state: FeatureState) => { if (state === 'works') cast({ verb: 'seal', from: `[data-feature="${CSS.escape(f.id)}"] .pip`, silent: true }); void code.change(() => api.patchFeature(p.id, f.id, { state })) }
  const list = async () => { if (await attempt(() => api.addTodo(p.id, { text: f.state === 'broken' ? `Fix: ${f.name}${f.note ? `. ${f.note}` : ''}` : f.state === 'planned' ? `Build: ${f.name}` : `Finish: ${f.name}${f.note ? `. ${f.note}` : ''}`, list: 'Next' }), 'On the list, under Next.')) useHub.setState((s) => ({ tick: { ...s.tick, todo: (s.tick.todo ?? 0) + 1 } })) }
  if (editing) return <li className="ft editing"><FeatureForm p={p} code={code} f={f} done={() => setEditing(false)} /></li>
  const s = stateOf(f.state)
  return (
    <li className={`ft s-${f.state}`} data-feature={f.id}>
      {can ? <Menu className="ft-state" side="left" label={`${f.name}: ${s.label}. Change it`} items={STATES.map((x) => ({ label: x.label, hint: x.hint, mark: <Pip state={x.id} />, on: x.id === f.state, run: () => set(x.id) }))}><Pip state={f.state} size={17} /></Menu> : <span className="ft-state"><Pip state={f.state} size={17} title={s.label} /></span>}
      <div className="ft-body">
        <p className="ft-name"><b data-own>{f.name}</b><small className="ft-word">{s.label}{f.by === 'you' ? ', you said' : ''}</small>{!!f.changed && <small className="ft-moved">{plural(f.changed, 'commit')} since</small>}</p>
        {f.what && <p className="ft-what" data-own>{f.what}</p>}
        {f.note && <p className="ft-note" data-own>{f.note}</p>}
        <p className="ft-why">{f.why && <span data-own><Inline text={f.why} /></span>}{f.files.slice(0, 4).map((x) => <FileLink key={x} path={x} />)}</p>
      </div>
      {can && <div className="ft-acts">
        {f.state !== 'works' && <button type="button" className="ghost small" title="I have seen it work" onClick={() => set('works')}>Works</button>}
        {f.state !== 'broken' && <button type="button" className="ghost small" title="I have seen it fail" onClick={() => set('broken')}>Broken</button>}
        <Menu label={`More for ${f.name}`} items={[
          f.state !== 'works' && { label: 'Put it on the to-do list', icon: 'tasks', run: () => void list() },
          { label: 'Ask the Senior about it', icon: 'voice', run: () => go(`/labors/${p.id}/senior?say=${encodeURIComponent(`About “${f.name}” (${f.files.join(', ') || area?.name || 'this project'}): `)}`) },
          { label: 'Change the words', icon: 'edit', run: () => setEditing(true) },
          { label: 'Take it off the map', icon: 'x', hint: 'A new reading will not bring it back', run: () => void code.change(() => api.removeFeature(p.id, f.id), 'Off the map. A new reading will not bring it back.') },
        ]} />
      </div>}
    </li>
  )
}

function FeatureForm({ p, code, f, area, done }: { p: ProjectDetail; code: Code; f?: MapFeature; area?: string; done: () => void }) {
  const [b, setB] = useState({ name: f?.name ?? '', what: f?.what ?? '', note: f?.note ?? '', state: f?.state ?? ('works' as FeatureState), area: f?.area ?? area ?? '' })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = { name: b.name.trim(), what: b.what.trim(), note: b.note.trim() || (f ? null : undefined), state: b.state, ...(b.area ? { area: b.area } : {}) }
    if (await code.change(() => (f ? api.patchFeature(p.id, f.id, body) : api.addFeature(p.id, body)))) done()
  }
  return (
    <form className="ft-form" onSubmit={save} onKeyDown={(e) => { if (e.key === 'Escape') done() }}>
      <input autoFocus required value={b.name} placeholder="What it lets you do" aria-label="Name" onChange={(e) => setB({ ...b, name: e.target.value })} />
      <textarea rows={2} value={b.what} placeholder="In a sentence" aria-label="What it is" onChange={(e) => setB({ ...b, what: e.target.value })} />
      <input value={b.note} placeholder="Your own note (optional)" aria-label="Your own note" onChange={(e) => setB({ ...b, note: e.target.value })} />
      <div className="ft-pick" role="radiogroup" aria-label="How far along it is">{STATES.map((s) => <button key={s.id} type="button" role="radio" aria-checked={b.state === s.id} title={s.hint} className={`tl ${b.state === s.id ? 'on' : ''}`} onClick={() => setB({ ...b, state: s.id })}><Pip state={s.id} />{s.label}</button>)}</div>
      <div className="w-acts"><select value={b.area} aria-label="Part of the code" onChange={(e) => setB({ ...b, area: e.target.value })}><option value="">no part in particular</option>{code.view!.map.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select><button className="primary">Save</button><button type="button" className="ghost" onClick={done}>Cancel</button></div>
    </form>
  )
}

// ── the walk ────────────────────────────────────────────────────────────────
/** One feature at a time: does it work? Partly and broken ask what is wrong, and can go straight onto the list. */
export function Walk({ p, code, list, onClose }: { p: ProjectDetail; code: Code; list: MapFeature[]; onClose: () => void }) {
  const [queue] = useState(() => [...list].sort((a, b) => Number(!!b.changed) - Number(!!a.changed) || Number(b.state === 'partly') - Number(a.state === 'partly')))
  const [i, setI] = useState(0)
  const [ask, setAsk] = useState<'partly' | 'broken' | null>(null)
  const [note, setNote] = useState('')
  const [put, setPut] = useState(true)
  const [said, setSaid] = useState<Record<string, FeatureState>>({})
  const [listed, setListed] = useState(0)
  const card = useRef<HTMLDivElement>(null)
  const f = queue[i]
  const area = f?.area ? code.view?.map.areas.find((a) => a.id === f.area) : undefined
  const next = () => { setAsk(null); setNote(''); setI((n) => n + 1) }
  const say = (state: FeatureState, words?: string) => {
    if (!f) return
    setSaid((s) => ({ ...s, [f.id]: state }))
    void code.change(() => api.patchFeature(p.id, f.id, { state, ...(words ? { note: words } : {}) }))
    if (put && (state === 'partly' || state === 'broken')) { setListed((n) => n + 1); void attempt(() => api.addTodo(p.id, { text: `${state === 'broken' ? 'Fix' : 'Finish'}: ${f.name}${words ? `. ${words}` : ''}`, list: 'Next' })) }
    if (state === 'works') cast({ verb: 'seal', from: '.walk .pip', silent: true })
    next()
  }
  const back = () => { setAsk(null); setNote(''); setI((n) => Math.max(0, n - 1)) }
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); if (ask) setAsk(null); else onClose(); return }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (!f) return
      if (k === '1' || k === 'w') { e.preventDefault(); say('works') } else if (k === '2' || k === 'p') { e.preventDefault(); setAsk('partly') } else if (k === '3' || k === 'b') { e.preventDefault(); setAsk('broken') } else if (k === 'arrowright' || k === 's') { e.preventDefault(); next() } else if (k === 'arrowleft') { e.preventDefault(); back() } else return
      e.stopPropagation()
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  })
  useEffect(() => { if (!ask) card.current?.focus() }, [i, ask])
  const n = Object.values(said).reduce<Partial<Record<FeatureState, number>>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {})
  return (
    <Over><div className="veil walk-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="walk plaque" role="dialog" aria-label="Go through what nobody has confirmed" ref={card} tabIndex={-1}>
        <header><small>{f ? `${i + 1} of ${queue.length}` : 'That was all of them'}</small><span className="walk-bar" aria-hidden><i style={{ width: `${(Math.min(i, queue.length) / Math.max(1, queue.length)) * 100}%` }} /></span><button type="button" className="ghost icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}><Icon name="x" size={16} /></button></header>
        {f ? <div className="walk-body" key={f.id}>
          <small className="walk-where">{area && <span data-own>{area.name}</span>}<span className="walk-now"><Pip state={f.state} /> {stateOf(f.state).label.toLowerCase()}{f.changed ? `, ${plural(f.changed, 'commit')} since` : ''}</span></small>
          <h2 data-own>{f.name}</h2>
          <p data-own>{f.what}</p>
          {f.why && <p className="dim walk-why" data-own><Inline text={f.why} /></p>}
          {f.files.length > 0 && <p className="walk-files">{f.files.slice(0, 4).map((x) => <FileLink key={x} path={x} />)}</p>}
          {ask ? (
            <form onSubmit={(e) => { e.preventDefault(); say(ask, note.trim() || undefined) }}>
              <textarea autoFocus rows={2} value={note} aria-label={ask === 'broken' ? 'What goes wrong?' : 'What is missing?'} placeholder={ask === 'broken' ? 'What goes wrong? (optional)' : 'What is missing? (optional)'} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); say(ask, note.trim() || undefined) } }} />
              <label className="w-tick"><input type="checkbox" checked={put} onChange={(e) => setPut(e.target.checked)} /> <span>Put it on the to-do list</span></label>
              <div className="walk-acts"><button className="primary">{ask === 'broken' ? 'It is broken' : 'Partly there'}</button><button type="button" className="ghost" onClick={() => setAsk(null)}>Back</button></div>
            </form>
          ) : (
            <div className="walk-acts three">
              <button type="button" className="v-works" onClick={() => say('works')}><Pip state="works" size={18} /> Works <kbd>1</kbd></button>
              <button type="button" className="v-partly" onClick={() => setAsk('partly')}><Pip state="partly" size={18} /> Partly <kbd>2</kbd></button>
              <button type="button" className="v-broken" onClick={() => setAsk('broken')}><Pip state="broken" size={18} /> Broken <kbd>3</kbd></button>
            </div>
          )}
          {!ask && <footer><button type="button" className="ghost small" disabled={!i} onClick={back}>Back one</button><button type="button" className="ghost small" onClick={() => void code.change(() => api.removeFeature(p.id, f.id)).then(next)}>Take it off the map</button><span className="spacer" /><button type="button" className="ghost small" onClick={next}>Skip <kbd>→</kbd></button></footer>}
        </div> : <div className="walk-body walk-end">
          <h2>{Object.keys(said).length ? 'The map knows more now.' : 'Nothing was changed.'}</h2>
          {Object.keys(said).length > 0 && <p>{[n.works && `${n.works} confirmed`, n.partly && `${n.partly} partly there`, n.broken && `${n.broken} broken`].filter(Boolean).join(', ')}.{listed > 0 && ` ${plural(listed, 'line is', 'lines are')} on the to-do list, under Next.`}</p>}
          <div className="walk-acts">{listed > 0 && <button type="button" className="primary" onClick={() => { onClose(); go(`/labors/${p.id}/todo`) }}>Open the list</button>}<button type="button" onClick={onClose}>Back to the map</button></div>
        </div>}
      </div>
    </div></Over>
  )
}

// ── the page ────────────────────────────────────────────────────────────────
export function ProjectCodeMap({ p, code, can }: { p: ProjectDetail; code: Code; can: boolean }) {
  const phone = usePhone()
  const picked = useQuery('part'), only = useQuery('state') as FeatureState | null
  const [walking, setWalking] = useState(() => new URLSearchParams(location.search).has('walk'))
  const [adding, setAdding] = useState(false)
  const [find, setFind] = useState('')
  const [all, setAll] = useState(false)
  useEffect(() => { if (new URLSearchParams(location.search).has('walk')) setQuery('walk', null, true) }, [])
  const v = code.view
  const map = v?.map
  const area = map?.areas.find((a) => a.id === picked)
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase()
    return (map?.features ?? []).filter((f) => (!area || f.area === area.id) && (!only || f.state === only) && (!q || `${f.name} ${f.what} ${f.note ?? ''} ${f.files.join(' ')}`.toLowerCase().includes(q)))
  }, [map, area, only, find])
  if (!v || !map) return <p className="dim pad">{code.error ?? 'Looking at the code…'}</p>
  const doubt = map.features.filter(unproven)
  const inView = area ? doubt.filter((f) => f.area === area.id) : doubt
  const groups = area ? [{ a: area as MapArea | undefined, list: shown }] : [...map.areas.map((a) => ({ a: a as MapArea | undefined, list: shown.filter((f) => f.area === a.id) })), { a: undefined, list: shown.filter((f) => !map.areas.some((a) => a.id === f.area)) }].filter((g) => g.list.length)
  const rank = (f: MapFeature) => ['broken', 'partly', 'planned', 'unsure', 'built', 'works'].indexOf(f.state)
  const pick = (a: string) => setQuery('part', picked === a ? null : a, true)
  return (
    <section className="cm">
      <ReadingStrip id={p.id} code={code} can={can} />
      <GroundPlan areas={map.areas} features={map.features} height={phone ? (all ? 640 : area ? 260 : 380) : area ? 230 : Math.min(420, Math.max(280, 200 + map.areas.length * 7))} most={phone && !all ? 11 : undefined} step={code.reading ? v.reading.step : undefined} on={picked} onPick={(a) => (a === REST ? setAll(true) : pick(a))} hold={only} />
      <div className="cm-bar">
        {map.features.length > 0 && <Tally features={area ? map.features.filter((f) => f.area === area.id) : map.features} on={only} onPick={(s) => setQuery('state', s, true)} />}
        <span className="spacer" />
        {can && inView.length > 0 && <button type="button" className="primary" onClick={() => setWalking(true)}>Go through {inView.length === 1 ? 'the one' : `the ${inView.length}`} nobody confirmed</button>}
      </div>
      <div className="cm-cols">
        <div className="cm-main">
          {area && <AreaCard p={p} a={area} code={code} can={can} onClose={() => setQuery('part', null, true)} />}
          <div className="cm-find">
            {map.features.length > 8 && <label className="cm-search"><Icon name="search" size={14} /><input value={find} placeholder={area ? `Find in ${area.name}` : 'Find a feature or a file'} aria-label="Find a feature or a file" data-own={area ? '' : undefined} onChange={(e) => setFind(e.target.value)} />{find && <button type="button" className="ghost icon-btn" aria-label="Clear" onClick={() => setFind('')}><Icon name="x" size={12} /></button>}</label>}
            {can && !adding && <button type="button" className="ghost" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> Something it does</button>}
          </div>
          {adding && <div className="plaque pad"><FeatureForm p={p} code={code} area={area?.id} done={() => setAdding(false)} /></div>}
          {groups.map((g) => (
            <section key={g.a?.id ?? 'loose'} className="ft-group">
              {!area && <h2 className="rule"><span>{g.a ? <button type="button" className="link" onClick={() => pick(g.a!.id)} data-own>{g.a.name}</button> : 'No part in particular'}</span></h2>}
              <ul className="fts plaque">{[...g.list].sort((a, b) => rank(a) - rank(b)).map((f) => <FeatureRow key={f.id} p={p} f={f} area={g.a} code={code} can={can} />)}</ul>
            </section>
          ))}
          {!map.features.length && <Empty title={code.reading ? 'The first parts are being read.' : 'No features are on the map yet.'} script="what is here">{code.reading ? 'They appear here as each part is read. You can answer the questions meanwhile.' : v.canRead ? 'Have it read, or write down what you know it does. What you write is never changed by a reading.' : 'Write down what you know it does. What you write is never changed by a reading.'}</Empty>}
          {map.features.length > 0 && !shown.length && <p className="dim pad">Nothing matches. <button type="button" className="link" onClick={() => { setFind(''); setQuery('state', null, true); setQuery('part', null, true) }}>Show everything</button></p>}
        </div>
        <aside className="cm-side">
          {can && <Questions id={p.id} code={code} />}
          <section className="cm-sum plaque"><h4>What it is</h4><Rewrite area can={can} label="Rewrite what this project is" value={map.summary ?? ''} empty="Say what this is and where it stands, in a few sentences." onSave={(s) => code.change(() => api.mapSummary(p.id, s))} />{map.summaryBy === 'you' && <small className="dim">Your words. A reading leaves them alone.</small>}</section>
          <p className="dim cm-legend">Reading the code can only show that something is <b>built</b>. It <b>works</b> when you say so, or when a check has run. A room of the plan lights up as you confirm what is in it.</p>
        </aside>
      </div>
      {walking && doubt.length > 0 && <Walk p={p} code={code} list={inView.length ? inView : doubt} onClose={() => setWalking(false)} />}
    </section>
  )
}

function AreaCard({ p, a, code, can, onClose }: { p: ProjectDetail; a: MapArea; code: Code; can: boolean; onClose: () => void }) {
  const hot = code.view!.facts.hot.filter((h) => a.paths.some((x) => (x.endsWith('/*') ? h.path.startsWith(x.slice(0, -1)) && !h.path.slice(x.length - 1).includes('/') : h.path === x || h.path.startsWith(`${x}/`))))
  const save = (b: { name?: string; what?: string; how?: string }) => code.change(() => api.mapArea(p.id, a.id, b))
  const read = async () => { const s = await attempt(() => api.readCode(p.id, { areas: [a.id], plans: false })); if (s) code.put((x) => (x ? { ...x, reading: s } : x)) }
  return (
    <section className="cm-area plaque">
      <header><h3><Rewrite value={a.name} can={can} label="Rename this part" onSave={(name) => save({ name })} /></h3><small>{plural(a.files, 'file')}, {plural(a.lines, 'line')}</small><span className="spacer" />
        {can && code.view!.canRead && !code.reading && <button type="button" className="ghost small" onClick={() => void read()}>{a.what ? 'Read this part again' : 'Read this part'}</button>}
        <button type="button" className="ghost icon-btn" aria-label="Show every part" title="Show every part" onClick={onClose}><Icon name="x" size={15} /></button></header>
      {(a.what || can) && <p className="cm-what"><Rewrite area can={can} label="Rewrite what this part is" value={a.what ?? ''} empty="Say what this part is for." onSave={(what) => save({ what })} /></p>}
      {(a.how || (can && a.what)) && <div className="cm-how"><h4>How it is made</h4><Rewrite area can={can} label="Rewrite how it is made" value={a.how ?? ''} empty="Say how it is made." onSave={(how) => save({ how })}><Inline text={a.how ?? ''} /></Rewrite></div>}
      <p className="cm-paths">{a.paths.map((x) => <code key={x} data-own>{x}</code>)}</p>
      {hot.length > 0 && <p className="cm-hot"><small>Changes most:</small>{hot.slice(0, 4).map((h) => <FileLink key={h.path} path={h.path} />)}</p>}
      {!!a.changed && <small className="ft-moved">{plural(a.changed, 'commit')} touched it since it was read.</small>}
    </section>
  )
}
