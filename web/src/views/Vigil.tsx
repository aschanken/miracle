// The Vigil: what the hub does when nobody is using the machine. One page, read top to bottom:
// is it working (the lamp), what did it leave for you (the findings), and which duties it keeps
// (the offices). The lamp is the whole status: its flame is what the Vigil is doing, its oil is
// what is left of today's model minutes.
import { useCallback, useEffect, useState } from 'react'
import { api, type OfficeInfo, type TalentDoctorFix, type VigilFinding, type VigilRun, type VigilView } from '../api'
import { cast, strike, unravel } from '../aether'
import { Word } from '../gloss'
import { Md } from '../md'
import { linkProps } from '../router'
import { Empty, PageHead } from '../shell'
import { HoldSeal, Icon } from '../sigils'
import { plain } from '../skin'
import { ago, attempt, since, useHub, vigilMood } from '../store'
import { DoctorFixAction, TalentEngineBand, useTalentControl } from './TalentUI'

export const KIND: Record<VigilFinding['kind'], { label: string; icon: string }> = {
  risk: { label: 'Before you approve', icon: 'seal' }, stalled: { label: 'Stuck or waiting', icon: 'errands' }, broken: { label: 'Broke since it was sealed', icon: 'x' },
  counsel: { label: 'Counsel', icon: 'epiphany' }, docs: { label: 'Documents', icon: 'library' }, triage: { label: 'Inbox', icon: 'orison' }, hygiene: { label: 'Repositories', icon: 'ladder' }, note: { label: 'Noted', icon: 'scroll' }, machine: { label: 'The machine', icon: 'vigil' },
}
export const ORDER: VigilFinding['kind'][] = ['machine', 'risk', 'broken', 'stalled', 'counsel', 'docs', 'hygiene', 'triage', 'note']
const every = (h: number) => (h % 24 === 0 ? (h === 24 ? 'daily' : `every ${h / 24} days`) : h === 1 ? 'hourly' : `every ${h} hours`)
const until = (iso?: string) => { if (!iso) return 'as soon as it is quiet'; const m = (Date.parse(iso) - Date.now()) / 60_000; return m <= 0 ? 'as soon as it is quiet' : m < 90 ? `in ${Math.round(m)} min` : m < 36 * 60 ? `in ${Math.round(m / 60)} hours` : `in ${Math.round(m / 1440)} days` }

type Reply = VigilView | { view: VigilView }
const keep = (r: Reply | undefined) => { if (r) useHub.setState({ vigil: 'view' in r ? r.view : r }); return !!r }

/** What can be done with a finding, wherever it is shown. Each returns whether it worked. */
export const findingActs = {
  /** The finding becomes a rung: its thread flies to the Ladder. */
  async rung(f: VigilFinding) {
    cast({ verb: 'send', to: 'rail:labors', sigil: f.rung?.title ?? f.title })
    return keep(await attempt(() => api.vigilRung(f.id), `Added to ${f.project ?? 'the'} Ladder: ${f.rung?.title ?? f.title}`))
  },
  async aside(f: VigilFinding) {
    unravel()
    return keep(await attempt(() => api.vigilDismiss(f.id)))
  },
}

export function Vigil() {
  const v = useHub((s) => s.vigil)
  const [failed, setFailed] = useState(false)
  const me = useHub((s) => s.me)
  const owner = !me?.actor.role || me.actor.role === 'owner'
  const talentOn = useHub((s) => s.talent) !== false
  const { ctrl: talentCtrl, offline: talentOffline, refresh: refreshTalent } = useTalentControl(owner)
  // Anything the Vigil does lands on the Scroll and refreshes the hub's copy; this only keeps the clock honest.
  const load = useCallback(() => api.vigil().then((view) => { useHub.setState({ vigil: view }); setFailed(false) }).catch(() => setFailed(true)), [])
  useEffect(() => { void load(); const t = setInterval(load, 20_000); return () => clearInterval(t) }, [load])
  const act = async (fn: () => Promise<Reply>, ok?: string) => { keep(await attempt(fn, ok)) }

  if (failed && !v) return <div className="page"><PageHead icon="vigil" title="Vigil" term="vigil" /><Empty title="The Vigil is not answering.">This hub may be older than the page. Deploy the latest version and it will appear.</Empty></div>
  if (!v) return null
  const st = v.status
  const mood = vigilMood(v)
  const headline = st.running ? `At work: ${st.running.label}` : !st.enabled ? 'The lamp is out' : st.pausedUntil ? `Resting until ${new Date(st.pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : st.idle ? 'The machine is quiet. Keeping watch.' : 'Waiting for quiet'
  const groups = ORDER.map((k) => [k, v.findings.filter((f) => f.kind === k)] as const).filter(([, list]) => list.length)
  const left = Math.max(0, st.maxMinutes - st.spentMinutes), oil = st.maxMinutes > 0 ? left / st.maxMinutes : 0
  const lit = v.offices.filter((o) => o.enabled).length
  const where = st.place?.where
  const placeWords = where === 'local' ? 'on this machine' : where === 'cloud' ? `in the cloud${st.place?.label ? `: ${st.place.label}` : ''}` : where === 'dark' ? 'nothing can serve it now' : where === 'unknown' ? 'its source will not say where' : ''
  const toggleLocal = async () => {
    const next = !st.onlyWhenLocal
    if (await attempt(() => api.saveSettings({ 'vigil.onlyWhenLocal': next }), next ? 'The Vigil works only while its model runs on this machine.' : 'The Vigil may carry on when its model is served from the cloud.')) void load()
  }
  const allFixes = talentCtrl?.doctorFixes ?? []
  const fixesFor = (f: VigilFinding) => allFixes.filter((fx) =>
    fx.findingId === f.id ||
    f.id === `doctor:${fx.id}` ||
    fx.findingId === `doctor:${f.id}` ||
    (f.office === 'doctor' && fx.title && f.title.toLowerCase().includes(fx.title.toLowerCase())),
  )
  const matchedFixIds = new Set(v.findings.flatMap((f) => fixesFor(f).map((fx) => `${fx.findingId}:${fx.action}`)))
  const standaloneFixes = allFixes.filter((fx) => !matchedFixIds.has(`${fx.findingId}:${fx.action}`))
  const onDoctorFixed = () => { void load(); void refreshTalent() }

  return (
    <div className="page vigil">
      <PageHead icon="vigil" title="Vigil" term="vigil" sub="When you step away and the machine falls quiet, the hub tidies up, checks on your projects and writes things down. It puts the work down the moment you come back." />

      <section className={`plaque vg-now vg-${mood}`} aria-live="polite">
        <Lamp mood={mood} oil={oil} title={`The flame is what the Vigil is doing; the oil is today's model minutes: ${left} of ${st.maxMinutes} left.`} />
        <div className="vg-say">
          <h2>{headline}</h2>
          {!st.enabled && <p>Nothing runs while you are away until you light it.</p>}
          {!st.running && st.enabled && !st.pausedUntil && st.waitingOn.length > 0 && <ul className="vg-why">{st.waitingOn.map((w) => <li key={w}>{w}</li>)}</ul>}
          {st.running && <p>Began {since(st.running.since)}. It stops between steps if you need the machine.</p>}
          <dl className="vg-meas">
            <div><dt>quiet for</dt><dd>{st.quietMinutes > 9999 ? 'a long while' : `${st.quietMinutes} min`}</dd></div>
            {st.model && <div className={`vg-model vg-${where ?? 'local'}`} title="The model the Vigil uses, chosen under Settings, Models, and where it would run right now."><dt>model</dt><dd>{st.model === 'local' ? 'local engine' : st.model}{placeWords && <small> {placeWords}</small>}</dd></div>}
            {st.gpu !== undefined && <div><dt>GPU busy</dt><dd>{Math.round(st.gpu)}%{st.gpuTemp !== undefined && <small> {Math.round(st.gpuTemp)} °C</small>}</dd></div>}
            <div className="vg-oil" title="Offices that use the local model draw on this. When it runs out, they wait for tomorrow.">
              <dt>model minutes left today</dt><dd>{left} <small>of {st.maxMinutes}</small></dd>
              <i aria-hidden><b style={{ transform: `scaleX(${oil.toFixed(3)})` }} /></i>
            </div>
          </dl>
        </div>
        {owner && <div className="vg-acts">
          {st.enabled && (st.pausedUntil
            ? <button className="primary" onClick={() => { cast({ verb: 'summon', to: 'lamp' }); void act(() => api.vigilPause(0), 'The Vigil carries on.') }}>Carry on</button>
            : <button onClick={() => { cast({ verb: 'turn', to: 'lamp' }); void act(() => api.vigilPause(8), 'The Vigil rests for eight hours.') }} title="Nothing starts for eight hours">Rest for 8 hours</button>)}
          {!st.enabled && <button className="primary" onClick={async () => { cast({ verb: 'summon', to: 'lamp' }); if (await attempt(() => api.saveSettings({ 'vigil.enabled': true }), 'The Vigil keeps watch.')) void load() }}>Light the lamp</button>}
          {st.onlyWhenLocal !== undefined && <label className="vg-local" title="On: idle work waits whenever the Vigil's model is not running on this machine. Off: it carries on with whatever model answers, which may cost money.">
            <button role="switch" aria-checked={!!st.onlyWhenLocal} className={`switch ${st.onlyWhenLocal ? 'on' : ''}`} onClick={() => void toggleLocal()}><i /></button>
            <span>Only on this machine</span>
          </label>}
          <a className="chip" {...linkProps('/settings/hub')}>when and how much</a>
        </div>}
      </section>

      {owner && talentOn && <TalentEngineBand ctrl={talentCtrl} offline={talentOffline} onRefresh={refreshTalent} />}

      <h2 className="rule"><span>Left for you{v.findings.length + standaloneFixes.length ? ` · ${v.findings.length + standaloneFixes.length}` : ''}</span></h2>
      {!groups.length && !standaloneFixes.length && <Empty title="Nothing waiting." script="all is in order">When the Vigil notices something that needs a person, it leaves it here as a <Word id="finding">finding</Word>. It never acts on these itself.</Empty>}
      {owner && standaloneFixes.length > 0 && (
        <section className="vg-kind">
          <h3><Icon name="flame" size={15} /> Talent Doctor remedies</h3>
          {standaloneFixes.map((fx) => (
            <article key={`${fx.findingId}:${fx.action}`} className={`plaque vg-finding vk-${fx.severity === 'fault' || fx.severity === 'crit' ? 'risk' : 'machine'}`}>
              <header><h4 data-own>{fx.title}</h4><span className="chip">{fx.severity}</span></header>
              <footer><DoctorFixAction fix={fx} onFixed={onDoctorFixed} /></footer>
            </article>
          ))}
        </section>
      )}
      {groups.map(([kind, list]) => (
        <section key={kind} className="vg-kind">
          <h3><Icon name={KIND[kind].icon} size={15} /> {KIND[kind].label}</h3>
          {list.map((f) => <Finding key={f.id} f={f} fixes={owner ? fixesFor(f) : undefined} onFixed={onDoctorFixed} />)}
        </section>
      ))}

      <h2 className="rule"><span>The offices it keeps · {lit} of {v.offices.length} lit</span></h2>
      <p className="dim set-lede">Each <Word id="office">office</Word> is one duty, and each has a candle: lit when it is kept, burning while it is under way. Snuff any of them, or keep one right now without waiting for the quiet.</p>
      <div className="plaque set-group vg-offices">{v.offices.map((o) => <Office key={o.id} o={o} owner={owner} busy={!!st.running} running={st.running?.office === o.id} act={act} reload={load} />)}</div>

      {v.runs.length > 0 && <>
        <h2 className="rule"><span>What it has done</span></h2>
        <ul className="rows wide vg-runs">{v.runs.slice(0, 14).map((r) => <RunLine key={r.id} r={r} label={v.offices.find((o) => o.id === r.office)?.label ?? r.office} />)}</ul>
      </>}
    </div>
  )
}

/** The hanging lamp. Flame: burning while at work, steady while keeping watch, a pilot while waiting, out when resting or off. */
function Lamp({ mood, oil, title }: { mood: string; oil: number; title: string }) {
  const level = 122 - Math.max(0.04, Math.min(1, oil)) * 36
  // The plain look's lamp: a dial of today's model minutes, with a light in the middle that shows what it is doing.
  if (plain) return (
    <svg className="vg-lamp vg-dial" data-aether="lamp" viewBox="-60 -60 120 120" width="104" height="104" role="img" aria-label={title}>
      <title>{title}</title>
      <circle r="46" className="gauge-track" /><circle r="46" className="gauge-fill" pathLength={100} strokeDasharray={`${(Math.max(0, Math.min(1, oil)) * 100).toFixed(1)} 100`} transform="rotate(-90)" />
      <circle r="13" className={`dial-light dl-${mood}`} />
    </svg>
  )
  return (
    <svg className="vg-lamp" data-aether="lamp" viewBox="0 0 120 150" width="104" height="130" role="img" aria-label={title}>
      <title>{title}</title>
      <defs>
        <radialGradient id="vg-glow"><stop offset="0" stopColor="currentColor" stopOpacity=".5" /><stop offset=".45" stopColor="currentColor" stopOpacity=".12" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        <clipPath id="vg-bowl"><path d="M31,86Q33,121 60,122Q87,121 89,86Z" /></clipPath>
      </defs>
      <path className="lamp-beam" d="M6,5H114" />
      <path className="lamp-line" d="M60,5V13M60,13L28,86M60,13L92,86" />
      <circle className="lamp-glow" cx="60" cy="62" r="52" fill="url(#vg-glow)" />
      <rect className="lamp-oil" x="26" y={level.toFixed(1)} width="68" height="40" clipPath="url(#vg-bowl)" />
      <path className="lamp-bowl" d="M24,86H96M30,86Q32,122 60,123Q88,122 90,86M60,123V144M54,134H66" />
      <g className="lamp-flame">
        <path className="outer" d="M60,40Q74,62 60,80Q46,62 60,40Z" />
        <path className="inner" d="M60,56Q66,68 60,78Q54,68 60,56Z" />
      </g>
      <path className="lamp-smoke" d="M60,78Q54,66 60,56Q66,46 60,34" />
    </svg>
  )
}

export function Finding({ f, fixes, onFixed }: { f: VigilFinding; fixes?: TalentDoctorFix[]; onFixed?: () => void }) {
  const [out, setOut] = useState('')
  const go = async (how: 'rung' | 'aside') => { if (out) return; setOut(how); if (!(await findingActs[how](f))) setOut('') }
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const d = f.draft
  const write = async () => {
    if (out) return
    setOut('rung')
    const r = await attempt(() => api.vigilApplyDraft(f.id), d ? `Written into ${d.path}. History can take it back out.` : undefined)
    if (r) useHub.setState({ vigil: r.view }); else setOut('')
  }
  return (
    <article className={`plaque vg-finding vk-${f.kind} ${out ? 'leaving ' + out : ''}`}>
      <header><h4>{f.title}</h4><time>{ago(f.createdAt)}</time></header>
      <Md src={f.body} />
      {d && (
        <details className="vg-draft">
          <summary>{`A rewrite is drafted for `}<code data-own>{d.path}</code>{d.section ? <span data-own>{` § ${d.section}`}</span> : null}</summary>
          <div className="vg-draft-diff"><pre className="was" aria-label="As it reads now" data-own>{d.oldText}</pre><pre className="now" aria-label="As it would read" data-own>{d.newText}</pre></div>
          {owner && <div className="start"><HoldSeal small danger={false} disabled={!!out} label="Write it into the file" onSeal={() => void write()} /><small>It changes the file and saves it in the project's history, unless you are in the middle of changing it yourself. If the file has moved on since, it is refused.</small></div>}
        </details>
      )}
      <footer>
        {owner && fixes?.map((fx) => (
          <DoctorFixAction key={`${fx.findingId}:${fx.action}`} fix={{ ...fx, findingId: f.id }} onFixed={onFixed} />
        ))}
        {f.rung && f.project && <button className="primary" onClick={() => void go('rung')} title={`Adds “${f.rung.title}” to the plan as a rung waiting to be sent`}>Make it a rung</button>}
        {f.errand && <a className="chip" {...linkProps(`/errands/${f.errand}`)}>open the errand</a>}
        {f.note && <a className="chip" {...linkProps(`/orison/${f.note}`)}>open the note</a>}
        {f.project && !f.errand && <a className="chip" {...linkProps(`/labors/${f.project}`)}>open {f.project}</a>}
        <div className="spacer" />
        <button className="ghost" onClick={() => void go('aside')} title="It will not be raised again">Set aside</button>
      </footer>
    </article>
  )
}

/** A finding as one line, for the Altar: what it is, and the one thing most worth doing with it. */
export function FindingLine({ f }: { f: VigilFinding }) {
  const [out, setOut] = useState('')
  const go = async (how: 'rung' | 'aside') => { if (out) return; setOut(how); if (!(await findingActs[how](f))) setOut('') }
  const to = f.errand ? `/errands/${f.errand}` : f.note ? `/orison/${f.note}` : f.project ? `/labors/${f.project}` : '/vigil'
  return (
    <li className={`vg-line vk-${f.kind} ${out ? 'leaving ' + out : ''}`} data-waits={`finding:${f.id}`}>
      <Icon name={KIND[f.kind].icon} size={16} />
      <a className="vg-line-text" {...linkProps('/vigil')} title="Read it on the Vigil"><em>{KIND[f.kind].label}</em><b>{f.title}</b></a>
      {f.rung && f.project
        ? <button className="chip" onClick={() => void go('rung')} title={`Adds “${f.rung.title}” to the plan as a rung waiting to be sent`}>make it a rung</button>
        : to !== '/vigil' && <a className="chip" {...linkProps(to)}>{f.errand ? 'open the errand' : f.note ? 'open the note' : `open ${f.project}`}</a>}
      <button className="ghost icon-btn" onClick={() => void go('aside')} title="Set aside: it will not be raised again" aria-label={`Set aside: ${f.title}`}><Icon name="x" size={13} /></button>
    </li>
  )
}

function Office({ o, owner, busy, running, act, reload }: { o: OfficeInfo; owner: boolean; busy: boolean; running: boolean; act: (fn: () => Promise<Reply>, ok?: string) => Promise<void>; reload: () => void }) {
  const last = o.lastRun
  return (
    <div className={`set-row vg-office ${o.enabled ? '' : 'off'} ${running ? 'running' : ''}`}>
      {plain ? <i className="vg-dot" aria-hidden /> : <svg className="vg-candle" viewBox="0 0 16 34" width="16" height="34" aria-hidden><path className="wax" d="M4,14H12V32H4Z" /><path className="wick" d="M8,14V10" /><path className="lit" d="M8,2Q11.5,7 8,10.5Q4.5,7 8,2Z" /></svg>}
      <div className="set-text">
        <label htmlFor={`office-${o.id}`}>{o.label}{o.needsModel && <em title="It uses the local model, so it also waits for the GPU to be free and draws on today's model minutes">uses the model</em>}{o.plugin && <em>from {o.plugin}</em>}</label>
        <p>{o.description}</p>
        <small className={last?.outcome === 'failed' ? 'red' : 'dim'}>
          {running ? 'Under way now.' : last ? <>{last.outcome === 'yielded' ? 'Put down' : last.outcome === 'failed' ? 'Failed' : 'Last kept'} {since(last.startedAt)}{last.summary && last.outcome !== 'nothing' ? `: ${last.summary}` : last.outcome === 'nothing' ? ': nothing to do' : ''}</> : 'Not kept yet.'}
          {o.enabled && !running && <> · {every(o.everyHours)}, next {until(o.nextDue)}</>}
        </small>
      </div>
      <div className="set-control vg-office-acts">
        {owner && <button className="ghost" disabled={busy} onClick={(e) => { const row = e.currentTarget.closest('.vg-office'); cast({ verb: 'send', to: 'lamp', sigil: o.label, then: () => strike(row?.querySelector('.vg-candle'), 'ember') }); void act(() => api.vigilKeep(o.id), `${o.label} is under way.`) }} title={busy ? 'It keeps one office at a time' : 'Do this now, without waiting for the quiet'}>Keep it now</button>}
        <button id={`office-${o.id}`} role="switch" aria-checked={o.enabled} disabled={!owner} className={`switch ${o.enabled ? 'on' : ''}`} aria-label={`${o.label} enabled`}
          onClick={async () => { cast({ verb: 'turn' }); if (await attempt(() => api.saveSettings({ [`vigil.office.${o.id}.enabled`]: !o.enabled }))) reload() }}><i /></button>
      </div>
    </div>
  )
}

const RunLine = ({ r, label }: { r: VigilRun; label: string }) => (
  <li className={`row vg-run vr-${r.outcome}`}><div><b data-say>{label}</b><small>{r.summary || r.outcome}</small></div><time title={new Date(r.startedAt).toLocaleString()}>{ago(r.startedAt)}</time></li>
)
