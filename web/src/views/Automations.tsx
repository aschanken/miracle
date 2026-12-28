// Settings › Automations. A rule is one sentence: when this happens, do that. Things that can set a rule off are a
// call from outside (a hook), a file changing in a project, the clock, or a line on the Scroll. What a rule may do
// is bounded by the hub: anything that came from outside asks you first, however the rule is written.
import { useEffect, useState } from 'react'
import { api, type AutomationEvent, type AutomationHook, type AutomationRule, type DryRun, type RuleThen, type RuleWhen, type Weekday } from '../api'
import { Icon } from '../sigils'
import { attempt, since, useHub } from '../store'

const DAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const WHEN: [RuleWhen['type'], string][] = [['schedule', 'at a set time'], ['hook', 'a call comes in from outside'], ['file', 'a file changes'], ['scroll', 'something happens in the hub']]
const THEN: [RuleThen['do'], string][] = [['petition', 'ask me'], ['senior', 'tell the project’s Senior'], ['note', 'write a note'], ['errand', 'start an errand'], ['gather', 'gather a topic into a page'], ['tool', 'run a tool']]

/** A rule's trigger, said as the first half of a sentence. */
const DAY: Record<string, string> = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' }
function days(d?: string[]): string {
  if (!d?.length || d.length === 7) return 'every day'
  const has = (...k: string[]) => k.length === d.length && k.every((x) => d.includes(x))
  if (has('mon', 'tue', 'wed', 'thu', 'fri')) return 'on weekdays'
  if (has('sat', 'sun')) return 'at weekends'
  const names = Object.keys(DAY).filter((k) => d.includes(k)).map((k) => DAY[k])
  return 'on ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0])
}
export function whenText(w: RuleWhen, hooks: AutomationHook[], name: (id?: string) => string): string {
  if (w.type === 'hook') return `When ${w.hook ? `“${hooks.find((h) => h.id === w.hook)?.name ?? w.hook}”` : 'any hook'} is called${w.event ? ` with ${w.event}` : ''}`
  if (w.type === 'file') return `When ${w.path || 'a file'}${w.glob ? ` (${w.glob})` : ''} changes in ${name(w.project)}`
  if (w.type === 'schedule') return w.every ? `Every ${w.every.replace(/^(\d+)m$/, '$1 minutes').replace(/^(\d+)h$/, '$1 hours').replace(/^(\d+)d$/, '$1 days').replace(/^1 (\w+)s$/, '$1')}` : `At ${w.at} ${days(w.weekdays)}`
  return `When “${w.pattern}” is written on the Scroll${w.project ? ` for ${name(w.project)}` : ''}`
}
/** What a rule does, said as the second half. */
export function thenText(t: RuleThen, name: (id?: string) => string): string {
  if (t.do === 'petition') return `ask me: “${t.question}”`
  if (t.do === 'senior') return `tell ${name(t.project)}’s Senior${t.message ? `: “${t.message}”` : ''}`
  if (t.do === 'note') return `write a note${t.title ? ` called “${t.title}”` : ''}`
  if (t.do === 'errand') return `start an errand on ${name(t.project)}: “${t.title}”`
  if (t.do === 'gather') return `gather “${t.topic}” into a page ${t.when === 'quiet' ? 'when the machine is quiet' : 'at once'}`
  return `run the tool ${t.tool}`
}

export function Automations({ owner }: { owner: boolean }) {
  const projects = useHub((s) => s.projects)
  const tick = useHub((s) => (s.tick.automation ?? 0) + (s.tick.hook ?? 0))
  const [rules, setRules] = useState<AutomationRule[] | null>(null)
  const [hooks, setHooks] = useState<AutomationHook[]>([])
  const [events, setEvents] = useState<AutomationEvent[]>([])
  const [adding, setAdding] = useState(false)
  const [tried, setTried] = useState<Record<string, DryRun>>({})
  const [secret, setSecret] = useState<{ hook: AutomationHook; secret: string } | null>(null)
  const [hookName, setHookName] = useState('')
  const load = () => {
    api.automations().then(setRules).catch(() => setRules([]))
    api.hooks().then(setHooks).catch(() => {})
    api.automationEvents(12).then(setEvents).catch(() => {})
  }
  useEffect(load, [tick])
  if (!rules) return null
  const name = (id?: string) => projects.find((p) => p.id === id)?.name ?? id ?? 'the hub'
  const toggle = async (r: AutomationRule) => { if (await attempt(() => api.saveAutomation(r.id, { enabled: !r.enabled }), r.enabled ? 'The rule is off.' : 'The rule is on.')) load() }
  const remove = async (r: AutomationRule) => { if (await attempt(() => api.deleteAutomation(r.id), 'The rule is gone.')) load() }
  const dry = async (r: AutomationRule) => { const d = await attempt(() => api.testAutomation(r.id)); if (d) setTried({ ...tried, [r.id]: d }) }
  const addHook = async (e: React.FormEvent) => { e.preventDefault(); const h = await attempt(() => api.createHook({ name: hookName.trim() || undefined })); if (h) { const { secret: s, ...hook } = h; setSecret({ hook, secret: s }); setHookName(''); load() } }
  const copy = (text: string) => { void navigator.clipboard?.writeText(text); useHub.getState().toast('Copied.') }
  return (
    <>
      <h2 className="rule"><span>Automations</span><small>{rules.length ? `${rules.filter((r) => r.enabled).length} of ${rules.length} on` : ''}</small></h2>
      <p className="dim set-lede">A rule is one sentence: when this happens, do that. Whatever sets a rule off from outside the hub can only ever ask you; it never starts work or runs a tool on its own. A rule that fires more often than its hourly limit switches itself off and tells you.</p>
      <div className="plaque set-group autos">
        {rules.length === 0 && !adding && <p className="dim autos-none">No rules yet.{owner ? ' Write the first one below, or ask a Senior to propose one: it arrives switched off, with a card asking you to turn it on.' : ''}</p>}
        {rules.map((r) => (
          <div key={r.id} className={`set-row auto ${r.enabled ? '' : 'off'}`}>
            <div className="set-text">
              <label>{r.name}</label>
              <p>{whenText(r.when, hooks, name)}, {thenText(r.then, name)}.</p>
              <small className="dim">{r.lastFired ? `Last fired ${since(r.lastFired)}, ${r.fires} ${r.fires === 1 ? 'time' : 'times'} in all` : 'Has not fired yet'} · at most {r.maxPerHour} an hour</small>
              {tried[r.id] && <p className={`auto-dry ${tried[r.id].warnings.length ? 'warn' : ''}`}><Icon name="check" size={13} /> A trial, nothing was done: {tried[r.id].description || tried[r.id].wouldDo}{tried[r.id].warnings.map((w) => <em key={w}> {w}</em>)}</p>}
            </div>
            <div className="set-control auto-acts">
              {owner && <button className="ghost" onClick={() => void dry(r)} title="Shows what the rule would do, without doing it">Try it</button>}
              {owner && <button className="ghost" onClick={() => void remove(r)} title="Remove this rule">Remove</button>}
              <button role="switch" aria-checked={r.enabled} aria-label={`${r.name} enabled`} disabled={!owner} className={`switch ${r.enabled ? 'on' : ''}`} onClick={() => void toggle(r)}><i /></button>
            </div>
          </div>
        ))}
        {owner && (adding ? <RuleForm hooks={hooks} done={(made) => { setAdding(false); if (made) load() }} /> : <button className="chip autos-add" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> a new rule</button>)}
      </div>

      <h2 className="rule"><span>Hooks</span><small>addresses that something outside can call</small></h2>
      <div className="plaque tokens">
        <p className="dim">A hook is an address plus a secret. A caller signs what it sends with the secret, and the hub refuses anything unsigned. The hub is reachable only on your tailnet, so the caller must be on it too.</p>
        <ul className="rows">{hooks.map((h) => (
          <li key={h.id} className="row"><div><b data-own>{h.name || h.id}</b><small><code>{location.origin + h.path}</code> · {h.lastReceived ? `last called ${since(h.lastReceived)}, ${h.receivedCount} in all` : 'never called'}</small></div>
            <button className="ghost" onClick={() => copy(location.origin + h.path)}>Copy address</button>
            {owner && <button className="ghost" onClick={async () => { if (await attempt(() => api.deleteHook(h.id), 'The hook is gone; its address no longer answers.')) load() }}>Remove</button>}</li>
        ))}</ul>
        {secret && <div className="secret"><code>{secret.secret}</code><button className="ghost" onClick={() => copy(secret.secret)}>Copy</button><small>The secret for “{secret.hook.name || secret.hook.id}”, shown once. Give it to the caller: it signs each call with HMAC-SHA256 in the header <code>X-Miracle-Signature</code>.</small></div>}
        {owner && <form onSubmit={addHook}><input value={hookName} onChange={(e) => setHookName(e.target.value)} placeholder="What will call it, such as “the build server”" aria-label="Name of the new hook" /><button>Make a hook</button></form>}
      </div>

      {events.length > 0 && <>
        <h2 className="rule"><span>What set them off</span><small>newest first</small></h2>
        <ol className="feed plaque">{events.map((e) => <li key={e.id} className="feed-line auto-event"><div><span className="state">{KIND[e.kind]}</span><span className="feed-text">{e.summary}</span><time title={new Date(e.ts).toLocaleString()}>{since(e.ts)}</time></div></li>)}</ol>
      </>}
    </>
  )
}
const KIND: Record<AutomationEvent['kind'], string> = { hook: 'hook', file: 'file', schedule: 'clock', scroll: 'hub' }

function RuleForm({ hooks, done }: { hooks: AutomationHook[]; done: (made: boolean) => void }) {
  const projects = useHub((s) => s.projects)
  const [name, setName] = useState('')
  const [wt, setWt] = useState<RuleWhen['type']>('schedule')
  const [td, setTd] = useState<RuleThen['do']>('petition')
  const [f, setF] = useState<Record<string, string>>({ mode: 'at', at: '08:00', every: '1h', gwhen: 'quiet', project: projects[0]?.id ?? '' })
  const [days, setDays] = useState<Weekday[]>([])
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const v = (k: string) => (f[k] ?? '').trim()
  const project = <label className="field"><span>Project</span><select value={f.project ?? ''} onChange={set('project')}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
  const text = (k: string, label: string, ph: string, required = true, wide = false) => <label className={`field grow ${wide ? 'wide' : ''}`}><span>{label}</span><input value={f[k] ?? ''} onChange={set(k)} placeholder={ph} required={required} /></label>
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const when: RuleWhen = wt === 'schedule' ? (f.mode === 'every' ? { type: 'schedule', every: v('every') } : { type: 'schedule', at: v('at'), ...(days.length ? { weekdays: days } : {}) })
      : wt === 'hook' ? { type: 'hook', ...(v('hook') ? { hook: v('hook') } : {}), ...(v('event') ? { event: v('event') } : {}) }
      : wt === 'file' ? { type: 'file', project: v('project'), path: v('path'), ...(v('glob') ? { glob: v('glob') } : {}) }
      : { type: 'scroll', pattern: v('pattern') }
    let args: Record<string, unknown> = {}
    if (td === 'tool' && v('args')) { try { args = JSON.parse(v('args')) } catch { useHub.getState().toast('The tool’s arguments are not valid JSON.', 'error'); return } }
    const then: RuleThen = td === 'petition' ? { do: 'petition', question: v('question'), ...(v('context') ? { context: v('context') } : {}), options: [{ label: v('yes') || 'Yes' }, { label: v('no') || 'Not now' }], recommended: 0, undoable: true }
      : td === 'senior' ? { do: 'senior', project: v('project'), ...(v('message') ? { message: v('message') } : {}) }
      : td === 'note' ? { do: 'note', title: v('title'), ...(v('body') ? { body: v('body') } : {}) }
      : td === 'errand' ? { do: 'errand', project: v('project'), title: v('title'), brief: v('brief') }
      : td === 'gather' ? { do: 'gather', topic: v('topic'), when: f.gwhen === 'now' ? 'now' : 'quiet' }
      : { do: 'tool', tool: v('tool'), args }
    if (await attempt(() => api.createAutomation({ name: name.trim(), when, then, enabled: true }), 'The rule is written and on.')) done(true)
  }
  return (
    <form className="auto-form" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') done(false) }}>
      <label className="field"><span>Name</span><input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning check on the build" required /></label>
      <fieldset><legend>When</legend>
        <div className="auto-line">
          <select value={wt} onChange={(e) => setWt(e.target.value as RuleWhen['type'])} aria-label="What sets the rule off">{WHEN.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {wt === 'schedule' && <>
            <select value={f.mode} onChange={set('mode')} aria-label="How often"><option value="at">at a time of day</option><option value="every">every so often</option></select>
            {f.mode === 'every' ? <label className="field"><span>Every</span><input value={f.every ?? ''} onChange={set('every')} placeholder="30m, 2h, 1d" pattern="\d+[mhd]" required /></label>
              : <><label className="field"><span>At</span><input type="time" value={f.at ?? ''} onChange={set('at')} required /></label>
                <div className="lens days" role="group" aria-label="On which days; none chosen means every day">{DAYS.map((d) => <button type="button" key={d} aria-pressed={days.includes(d)} className={days.includes(d) ? 'on' : ''} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}>{d}</button>)}</div></>}
          </>}
          {wt === 'hook' && <><label className="field"><span>Hook</span><select value={f.hook ?? ''} onChange={set('hook')}><option value="">any hook</option>{hooks.map((h) => <option key={h.id} value={h.id}>{h.name || h.id}</option>)}</select></label>{text('event', 'Only for', 'push, issues, workflow_run (empty: anything)', false)}</>}
          {wt === 'file' && <>{project}{text('path', 'Folder or file', 'docs')}{text('glob', 'Matching', '*.md (empty: anything)', false)}</>}
          {wt === 'scroll' && text('pattern', 'Event', 'errand.failed, seal.*')}
        </div>
      </fieldset>
      <fieldset><legend>Then</legend>
        <div className="auto-line">
          <select value={td} onChange={(e) => setTd(e.target.value as RuleThen['do'])} aria-label="What the rule does">{THEN.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {td === 'petition' && <>{text('question', 'Question', 'The build failed. Have the Senior look?', true, true)}{text('yes', 'First choice', 'Yes', false)}{text('no', 'Second choice', 'Not now', false)}</>}
          {td === 'senior' && <>{project}{text('message', 'Saying', 'Look at what changed and tell me if it matters', false, true)}</>}
          {td === 'note' && <>{text('title', 'Title', 'Build report')}{text('body', 'Body', '{{summary}}', false, true)}</>}
          {td === 'errand' && <>{project}{text('title', 'Title', 'Fix the failing build')}{text('brief', 'Brief', 'What happened: {{summary}}. Make the tests pass.', true, true)}</>}
          {td === 'gather' && <>{text('topic', 'Topic', 'What changed in llama.cpp this week', true, true)}<select value={f.gwhen} onChange={set('gwhen')} aria-label="When to gather"><option value="quiet">when the machine is quiet</option><option value="now">at once</option></select></>}
          {td === 'tool' && <>{text('tool', 'Tool', 'talent.status')}{text('args', 'Arguments', '{"model":"small"}', false)}</>}
        </div>
        {(td === 'errand' || td === 'tool') && <small className="dim">{wt === 'hook' ? 'Because a hook comes from outside, this will ask you each time instead of acting.' : td === 'errand' ? 'It starts by itself only where the project’s Dispensation allows; otherwise it asks you.' : 'Only tools that can be undone may be run by a rule.'}</small>}
        {(td === 'note' || td === 'errand') && <small className="dim">Write <code>{'{{summary}}'}</code> where the one-line account of what happened should go.</small>}
      </fieldset>
      <footer><button className="primary">Write the rule</button><button type="button" className="ghost" onClick={() => done(false)}>Never mind</button></footer>
    </form>
  )
}
