// The first-run walk. Four short steps for a new owner: give Miracle a model, see which agents are on this
// computer, learn how to reach it from other devices, and pick a look. Every step can be passed over, the walk
// can be put away and opened again from Settings, and when it ends the introduction (initiation.tsx) begins.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type SettingsGroup } from '../api'
import { FIRST_STEPS, useFirstRun } from '../firstrun'
import { usePrefs } from '../prefs'
import { go } from '../router'
import { Icon } from '../sigils'
import { plain, setSkin, skin, type Skin } from '../skin'
import { attempt, useHub } from '../store'
import { AgentSwitches } from './Agents'
import { Faces } from './Look'
import { modelPicks, type Pick } from './picks'
import { Sources } from './Sources'
import '../setup.css'

const REPO = 'https://github.com/aschanken/miracle/blob/main/docs'
const STEPS: { name: string; hint: string; title: string; lede: string }[] = [
  { name: 'Models', hint: 'What does the thinking', title: 'Give Miracle a model', lede: 'Miracle runs no model itself. It asks a model source: a program on this computer such as Ollama or LM Studio, or a cloud service you have a key for.' },
  { name: 'Agents', hint: 'What does the coding', title: 'Agents on this computer', lede: 'An agent is a program that writes code for an errand. Miracle looked for the ones it knows. Switch off any you would rather it did not use.' },
  { name: 'Other devices', hint: 'Your phone, your laptop', title: 'Reaching Miracle from other devices', lede: 'This step only explains. Nothing is changed here.' },
  { name: 'Look', hint: 'Plain, or Miracle’s own', title: 'Choose a look', lede: 'Two faces for the same hub. Both draw the same screens and do the same work.' },
]
const WORK = ['choir.model.you.small', 'choir.model.you.large', 'choir.model.errands.small', 'choir.model.errands.large'] as const
const WORK_SAYS: Record<(typeof WORK)[number], [string, string]> = {
  'choir.model.you.small': ['Talking with you', 'quick replies, sorting a note'],
  'choir.model.you.large': ['Thinking with you', 'longer answers you wait for'],
  'choir.model.errands.small': ['Errands, small steps', 'checking work, titles, summaries'],
  'choir.model.errands.large': ['Errands, heavy steps', 'planning, reviews, gathering pages'],
}

/** Which model does the work: one choice for everything, or the four kinds of work set apart. */
function WhichModel() {
  const choir = useHub((s) => s.choir)
  const [values, setValues] = useState<Record<string, string> | null>(null)
  const [apart, setApart] = useState(false)
  const read = (groups: SettingsGroup[]) => {
    const all = groups.flatMap((g) => g.settings)
    const next = Object.fromEntries(WORK.map((k) => [k, String(all.find((s) => s.key === k)?.value ?? '')]))
    setValues(next)
    return next
  }
  useEffect(() => { api.settings().then((g) => { const v = read(g); if (new Set(Object.values(v)).size > 1) setApart(true) }).catch(() => setValues({})) }, [])
  const { picks, choosable } = modelPicks(choir)
  if (!values || !choosable.length) return null
  const save = async (patch: Record<string, string>, said: string) => { const next = await attempt(() => api.saveSettings(patch), said); if (next) read(next) }
  const nameOf = (id: string) => choosable.find((m) => m.id === id)?.label ?? id
  const opt = (m: Pick) => <option key={m.id} value={m.id}>{`${m.label}${m.loaded ? '' : ' (not ready)'}`}</option>
  const options = (value: string) => <>
    {picks.map((p) => !p.items.length ? null : picks.length > 1 ? <optgroup key={p.source} label={p.label}>{p.items.map(opt)}</optgroup> : p.items.map(opt))}
    {value && !choosable.some((m) => m.id === value) && <option value={value}>{value} (no source lists it)</option>}
  </>
  const same = new Set(WORK.map((k) => values[k])).size === 1
  const one = same ? values[WORK[0]] ?? '' : ''
  return (
    <div className="plaque fr-which">
      <h4>Which model does the work</h4>
      {!apart ? (
        <label className="fr-one"><span>For everything</span>
          <select value={one} onChange={(e) => void save(Object.fromEntries(WORK.map((k) => [k, e.target.value])), `Everything now uses ${nameOf(e.target.value)}.`)}>
            {!same && <option value="">Different models are set</option>}
            {options(one)}
          </select>
        </label>
      ) : (
        <div className="fr-four">
          {WORK.map((k) => (
            <label key={k}><span>{WORK_SAYS[k][0]}</span>
              <select value={values[k] ?? ''} onChange={(e) => void save({ [k]: e.target.value }, `${WORK_SAYS[k][0]} now uses ${nameOf(e.target.value)}.`)}>{options(values[k] ?? '')}</select>
              <small>{WORK_SAYS[k][1]}</small>
            </label>
          ))}
        </div>
      )}
      <p className="fr-say">
        {apart ? 'A small, fast model suits the quick work; a larger one suits the heavy work. ' : 'One model can do all of it. With two, a small fast one can take the quick work and a larger one the heavy work. '}
        <button className="link" onClick={() => setApart(!apart)}>{apart ? 'Use one model for everything' : 'Set quick and heavy work apart'}</button>
      </p>
    </div>
  )
}

function Models() {
  const choir = useHub((s) => s.choir)
  const refresh = async () => { try { const st = await api.probeChoir(); useHub.setState({ choir: st }) } catch { await useHub.getState().refresh('choir') } }
  return (
    <>
      <Sources choir={choir} refresh={refresh} />
      {(choir?.sources?.length ?? 0) > 0 && <WhichModel />}
    </>
  )
}

function Reach() {
  const local = /^(127\.|localhost$|\[?::1\]?$)/.test(location.hostname)
  const port = local && location.port ? location.port : '7440'
  return (
    <>
      <p className="fr-lead">{local
        ? <>Right now Miracle answers only on this computer, at <code data-own>{location.host}</code>. No other device can open it, and that is a safe way to leave it.</>
        : <>You are reaching Miracle at <code data-own>{location.host}</code>, so a way in from other devices is already set up. Out of the box it answers only on the computer it runs on.</>}</p>
      <div className="fr-ways">
        <section className="plaque">
          <h4>Tailscale <span className="src-tag first">recommended</span></h4>
          <p>A private network of your own devices. Only they can reach Miracle, over HTTPS, from anywhere.</p>
          <ol>
            <li>Install Tailscale on this computer and on your phone or laptop.</li>
            <li>In a terminal on this computer, run <code data-own>tailscale serve --bg {port}</code></li>
          </ol>
          <a href={`${REPO}/INSTALL.md#reaching-it-from-other-devices`} target="_blank" rel="noopener noreferrer">The steps, in the install guide</a>
        </section>
        <section className="plaque">
          <h4>An HTTPS reverse proxy</h4>
          <p>For a name you own that points at this computer, with a proxy such as Caddy in front of Miracle. More to set up, and more to keep safe.</p>
          <a href={`${REPO}/INSTALL.md#reaching-it-from-other-devices`} target="_blank" rel="noopener noreferrer">The proxy settings, in the install guide</a>
          <a href={`${REPO}/DEPLOY.md`} target="_blank" rel="noopener noreferrer">Running it as a service, in the deploy guide</a>
        </section>
      </div>
      <p className="fr-say">Do not put Miracle on the open internet as it is. Either way above keeps a sign-in and HTTPS in front of it.</p>
    </>
  )
}

function LookStep() {
  const [busy, setBusy] = useState(false)
  const choose = async (id: Skin) => {
    setBusy(true)
    // The owner's choice is also what a browser gets on this hub until its person picks one.
    await attempt(() => api.saveSettings({ 'hub.look': id }), id === skin ? `${id === 'plain' ? 'Plain' : 'Miracle’s own look'} is the look for this hub.` : undefined)
    setBusy(false)
    setSkin(id) // a different look reloads the page; the walk opens again on this step
  }
  return (
    <>
      <Faces onChoose={(id) => void choose(id)} disabled={busy} />
      <p className="fr-say">Your choice is for this browser, and it is also what other browsers get on this hub until their person picks one. Changing it reloads the page and brings you back here. It can be changed at any time under Settings, Look.</p>
    </>
  )
}

export default function FirstRun() {
  const { step, to, close, finish } = useFirstRun()
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const noSource = useHub((s) => s.choir?.sources !== undefined && s.choir.sources.length === 0)
  const last = step === FIRST_STEPS - 1
  const st = STEPS[step]
  const title = plain ? 'Getting started' : 'Making ready'
  const end = () => {
    finish()
    if (!usePrefs.getState().initiated) { go('/altar'); window.setTimeout(() => usePrefs.getState().tour(true), 250) }
    else useHub.getState().toast(plain ? 'Getting started is done. It can be opened again from Settings.' : 'All is made ready. The walk can be opened again from Settings.')
  }
  const toAgents = () => { close(); go('/settings/workers') }
  // Keys typed here are for the walk: the rooms' shortcuts underneath stay quiet. Escape puts it away.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const h = (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, select, textarea')) close() }
    el.addEventListener('keydown', h)
    el.focus()
    return () => el.removeEventListener('keydown', h)
  }, [])
  useEffect(() => { body.current?.scrollTo(0, 0) }, [step])
  // Drawn on the page itself, not inside the shell, so it always covers the whole window.
  return createPortal(
    <div className="firstrun" role="dialog" aria-modal aria-label={title} ref={box} tabIndex={-1}>
      <div className="fr-panel plaque">
        <aside className="fr-side">
          <div className="fr-brand">
            <h2>{title}</h2>
            <p>Four short steps. Any of them can wait.</p>
          </div>
          <ol className="fr-steps">
            {STEPS.map((s, n) => (
              <li key={s.name} className={n === step ? 'on' : n < step ? 'done' : ''}>
                <button onClick={() => to(n)} aria-current={n === step ? 'step' : undefined}>
                  <i aria-hidden>{n < step ? <Icon name="check" size={13} /> : n + 1}</i>
                  <span><b>{s.name}</b><small>{s.hint}</small></span>
                </button>
              </li>
            ))}
          </ol>
          <button className="ghost fr-close" onClick={close} title="It can be opened again from Settings">Close for now</button>
        </aside>
        <section className="fr-main">
          <header className="fr-head">
            <span className="fr-count">{title}, step {step + 1} of {FIRST_STEPS}</span>
            <h3>{st.title}</h3>
            <p>{st.lede}</p>
            <button className="ghost icon-btn fr-x" onClick={close} aria-label="Close for now" title="Close for now. It can be opened again from Settings."><Icon name="x" size={16} /></button>
          </header>
          <div className="fr-body" ref={body} key={step}>
            {step === 0 && <Models />}
            {step === 1 && <AgentSwitches onMore={toAgents} />}
            {step === 2 && <Reach />}
            {step === 3 && <LookStep />}
          </div>
          <footer className="fr-foot">
            {step > 0 && <button className="ghost" onClick={() => to(step - 1)}>Back</button>}
            <div className="spacer" />
            {!last && <button className="ghost" onClick={end}>Skip the rest</button>}
            {last
              ? <button className="primary" onClick={end}>Finish</button>
              : <button className={step === 0 && noSource ? '' : 'primary'} onClick={() => to(step + 1)}>{step === 0 && noSource ? 'Skip for now' : 'Next'}</button>}
          </footer>
        </section>
      </div>
    </div>,
    document.body,
  )
}
