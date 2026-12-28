// Agents: the programs that do an errand's work. Miracle ships with some, knows how to start others when they are
// installed (presets), and an owner can add any program that speaks ACP, by hand or from the public ACP registry.
// Settings › Workers draws the whole of it; the first-run walk draws only the switches. Owners only.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type CustomAgent, type RegistryEntry, type RegistryList, type SettingValue, type SettingsGroup, type WorkerInfo } from '../api'
import { linkProps } from '../router'
import { Icon } from '../sigils'
import { attempt, errText } from '../store'
import '../setup.css'

type Row = SettingsGroup['settings'][number]
const DEFAULT_KEY = 'ophanim.defaultWorker'
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28)
/** Arguments as a person types them: split on spaces, with quotes keeping a phrase together. */
export const splitArgs = (s: string) => (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => /^(["']).*\1$/.test(a) ? a.slice(1, -1) : a)
const joinArgs = (a: string[]) => a.map((x) => /\s/.test(x) ? `"${x}"` : x).join(' ')
/** A link from outside text is shown only when it is plainly an https address. */
const httpsLink = (u: string | undefined) => { try { const x = new URL(u ?? ''); return x.protocol === 'https:' ? x.toString() : null } catch { return null } }
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u } }

/** Workers, their settings and the agents an owner added, read together and read again after any change. */
function useAgents() {
  const [workers, setWorkers] = useState<WorkerInfo[] | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [custom, setCustom] = useState<CustomAgent[]>([])
  const [err, setErr] = useState('')
  const load = async () => {
    try {
      const [w, g] = await Promise.all([api.workers(), api.settings()])
      setWorkers(w); setRows(g.flatMap((x) => x.settings)); setErr('')
    } catch (e) { setWorkers((w) => w ?? []); setErr(errText(e)) }
    api.agents().then(setCustom).catch(() => {})
  }
  useEffect(() => { void load() }, [])
  const save = async (key: string, value: SettingValue | null, said: string) => {
    const next = await attempt(() => api.saveSettings({ [key]: value }), said)
    if (next) { setRows(next.flatMap((x) => x.settings)); try { setWorkers(await api.workers()) } catch { /* the list as it was */ } }
    return !!next
  }
  return { workers, rows, custom, err, load, save }
}

const whereTag = (w: Pick<WorkerInfo, 'where'>) => w.where === 'local' ? 'this computer' : 'cloud'

/** One agent: what it is, whether it is here, and its switch. */
function AgentRow({ w, rows, save, owner, auto, compact, children, acts }: { w: WorkerInfo; rows: Row[]; save: (key: string, v: SettingValue | null, said: string) => Promise<boolean>; owner: boolean; auto: boolean; compact?: boolean; children?: React.ReactNode; acts?: React.ReactNode }) {
  const model = rows.find((s) => s.key === `ophanim.worker.${w.id}.model`)
  const [draft, setDraft] = useState(String(model?.value ?? ''))
  useEffect(() => setDraft(String(model?.value ?? '')), [model?.value])
  const on = w.enabled && w.installed
  const commit = () => { if (model && draft !== String(model.value)) void save(model.key, draft.trim(), `${w.label} will use ${draft.trim() || 'its own choice of model'}.`).then((ok) => { if (!ok) setDraft(String(model.value)) }) }
  const program = w.command?.split(/\s+/)[0]
  return (
    <li className={`agent ${on ? 'on' : ''} ${w.installed ? '' : 'absent'}`}>
      <div className="agent-what">
        <div className="agent-name">
          <b data-own={w.custom ? true : undefined}>{w.label}</b>
          <span className="src-tag">{whereTag(w)}</span>
          {w.custom && <span className="src-tag">added by you</span>}
          {w.isDefault && <span className="src-tag first" title={auto ? 'An errand that names no agent goes to this one. Automatic chose it: the first agent that is switched on and installed, one on this computer before a cloud one.' : 'An errand that names no agent goes to this one.'}>{auto ? 'Automatic’s pick' : 'the default'}</span>}
        </div>
        {w.installed
          ? <small>{w.note ?? (w.where === 'local' ? 'Runs on this computer’s models.' : 'Signs in with your own account.')}{w.version && <span data-own> {w.version}</span>}</small>
          : <small>{program ? <>Not installed. Miracle looks for <code data-own>{program}</code> on this computer.</> : w.note ?? 'Not installed on this computer.'}</small>}
        {!compact && w.command && w.installed && <code className="agent-cmd" data-own>{w.command}</code>}
        {!compact && model && w.installed && (
          <label className="agent-model"><span>Model</span>
            <input value={draft} readOnly={!owner} spellCheck={false} autoCapitalize="none" placeholder="its own choice" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(String(model.value)) }} />
          </label>
        )}
      </div>
      <div className="agent-acts">
        {acts}
        <button role="switch" aria-checked={on} disabled={!owner || !w.installed} className={`switch ${on ? 'on' : ''}`} aria-label={`${w.label} switched on`} title={w.installed ? undefined : 'It cannot be switched on until it is installed on this computer'}
          onClick={() => void save(`ophanim.worker.${w.id}.enabled`, !w.enabled, w.enabled ? `${w.label} is switched off.` : `${w.label} is switched on.`)}><i /></button>
      </div>
      {children}
    </li>
  )
}

const CLOUD_SAYS = 'A cloud agent signs in with your own account at the company that makes it. What it uses is spent from that account, not from Miracle, and Miracle’s daily limit does not cover it.'

/** The first-run walk's view: which agents are on this computer, their switches, and which one Automatic picks. */
export function AgentSwitches({ onMore }: { onMore: () => void }) {
  const { workers, rows, err, save } = useAgents()
  if (!workers) return <p className="dim">Looking for agents on this computer…</p>
  const shown = workers.filter((w) => w.id !== 'mock')
  const here = shown.filter((w) => w.installed), away = shown.filter((w) => !w.installed)
  const auto = !rows.find((r) => r.key === DEFAULT_KEY)?.value
  const pick = shown.find((w) => w.isDefault)
  return (
    <>
      {err && <p className="src-reply bad" role="alert"><b>Could not ask the hub.</b> <span data-own>{err}</span></p>}
      {here.length > 0
        ? <ul className="agent-list plaque">{here.map((w) => <AgentRow key={w.id} w={w} rows={rows} save={save} owner auto={auto} compact />)}</ul>
        : !err && <div className="plaque fr-none"><b>No coding agent was found on this computer.</b><p>Miracle still keeps your notes, projects and chat. To have it write code, install an agent and it will appear here, or add one in Settings.</p></div>}
      {pick && here.some((w) => w.id === pick.id) && <p className="fr-say">An errand that names no agent goes to <b>{pick.label}</b>{auto ? ': the first one that is switched on, with those on this computer before cloud ones.' : '.'}</p>}
      {here.some((w) => w.where === 'cloud') && <p className="fr-say">{CLOUD_SAYS}</p>}
      {away.length > 0 && <p className="fr-say dim">Not found on this computer: <span data-own>{away.map((w) => w.label).join(', ')}</span>.</p>}
      <p className="fr-say"><button className="link" onClick={onMore}>Add another agent in Settings</button></p>
    </>
  )
}

interface Draft { id: string; label: string; command: string; args: string; where: 'local' | 'cloud'; dirs: string; env: Record<string, string>; from?: string }
const BLANK: Draft = { id: '', label: '', command: '', args: '', where: 'cloud', dirs: '', env: {} }

/** Settings › Workers. */
export function Workers({ owner }: { owner: boolean }) {
  const { workers, rows, custom, err, load, save } = useAgents()
  const [tab, setTab] = useState<'registry' | 'command' | null>(null)
  const [draft, setDraft] = useState<Draft>(BLANK)
  const [editing, setEditing] = useState<string | null>(null)
  const [armed, setArmed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reg, setReg] = useState<RegistryList | 'asking' | null>(null)
  const [regErr, setRegErr] = useState('')
  const [q, setQ] = useState('')
  const disarm = useRef(0)
  useEffect(() => () => window.clearTimeout(disarm.current), [])
  const askRegistry = async () => { setReg('asking'); setRegErr(''); try { setReg(await api.agentRegistry()) } catch (e) { setReg(null); setRegErr(errText(e)) } }
  useEffect(() => { if (tab === 'registry' && reg === null && !regErr) void askRegistry() }, [tab])
  const entries = useMemo(() => {
    const list = reg && reg !== 'asking' ? reg.entries : []
    const needle = q.trim().toLowerCase()
    return needle ? list.filter((e) => `${e.name} ${e.description} ${e.id}`.toLowerCase().includes(needle)) : list
  }, [reg, q])
  if (!workers) return null

  const fallback = rows.find((s) => s.key === DEFAULT_KEY)
  const auto = !fallback?.value
  const shown = workers.filter((w) => w.id !== 'mock' || w.enabled)
  const here = shown.filter((w) => w.installed), away = shown.filter((w) => !w.installed)
  const pick = workers.find((w) => w.isDefault)
  const choosable = here.filter((w) => w.enabled)
  const taken = workers.map((w) => w.id)
  const freshId = (want: string) => { const base = slug(want) || 'agent'; let id = base; for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`.slice(0, 32); return id }

  const keep = async (d: Draft, said: string) => {
    const id = d.id || freshId(d.label || d.command.split('/').pop() || 'agent')
    setBusy(true)
    const made = await attempt(() => api.putAgent(id, { command: d.command.trim(), args: splitArgs(d.args), label: d.label.trim() || id, where: d.where, stateDirs: d.dirs.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean), env: d.env, ...(d.from ? { from_registry: d.from } : {}) }), said)
    setBusy(false)
    if (!made) return false
    await load()
    return true
  }
  const addEntry = async (e: RegistryEntry) => {
    if (!e.launch) return
    setBusy(true)
    const made = await attempt(() => api.putAgent(e.agentId, { command: e.launch!.cmd, args: e.launch!.args, ...(e.launch!.env ? { env: e.launch!.env } : {}), label: e.name, from_registry: e.id }), `${e.name} was added. It stays switched off until you switch it on.`)
    setBusy(false)
    if (!made) return
    setReg((r) => r && r !== 'asking' ? { ...r, entries: r.entries.map((x) => x.id === e.id ? { ...x, added: true } : x) } : r)
    await load()
  }
  const startChange = (w: WorkerInfo) => {
    const a = custom.find((x) => x.id === w.id)
    if (!a) return
    if (editing === w.id) { setEditing(null); return }
    setDraft({ id: a.id, label: a.label, command: a.command, args: joinArgs(a.args), where: a.where, dirs: a.stateDirs.join(', '), env: a.env, from: a.from_registry })
    setEditing(w.id)
  }
  const remove = async (w: WorkerInfo) => {
    if (armed !== w.id) {
      setArmed(w.id)
      window.clearTimeout(disarm.current)
      disarm.current = window.setTimeout(() => setArmed(null), 5000)
      return
    }
    setArmed(null)
    if (await attempt(() => api.dropAgent(w.id), `${w.label} was removed. Errands it already did are kept.`) !== undefined) {
      setReg((r) => r && r !== 'asking' ? { ...r, entries: r.entries.map((x) => x.agentId === w.id ? { ...x, added: false } : x) } : r)
      await load()
    }
  }
  const form = (d: Draft, set: (d: Draft) => void, submit: () => void, cancel: () => void, isNew: boolean) => (
    <form className="src-form agent-form" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <label><span>Name</span><input autoFocus={isNew} value={d.label} maxLength={60} placeholder="what you call it" onChange={(e) => set({ ...d, label: e.target.value })} required /></label>
      <label><span>Command</span><input className="mono" value={d.command} autoCapitalize="none" spellCheck={false} placeholder="a program’s name, or its full path" onChange={(e) => set({ ...d, command: e.target.value })} required /></label>
      <label className="wide"><span>Arguments, if it needs any</span><input className="mono" value={d.args} autoCapitalize="none" spellCheck={false} placeholder="acp --cwd {worktree}" onChange={(e) => set({ ...d, args: e.target.value })} /><small><code data-own>{'{worktree}'}</code> becomes the folder of the errand it is working on.</small></label>
      <label><span>Where it thinks</span>
        <select value={d.where} onChange={(e) => set({ ...d, where: e.target.value as 'local' | 'cloud' })}>
          <option value="cloud">The cloud, on your account</option>
          <option value="local">This computer’s models</option>
        </select>
      </label>
      <label><span>Folders it may write to</span><input className="mono" value={d.dirs} autoCapitalize="none" spellCheck={false} placeholder=".config/my-agent, .cache/my-agent" onChange={(e) => set({ ...d, dirs: e.target.value })} /><small>Inside your home folder, separated by commas. It can always write in the errand’s own folder.</small></label>
      <div className="src-form-acts">
        <button className="primary" disabled={busy || !d.command.trim() || !d.label.trim()}>{isNew ? 'Add this agent' : 'Save changes'}</button>
        <button type="button" className="ghost" onClick={cancel}>Cancel</button>
        <small>{d.where === 'cloud' ? CLOUD_SAYS : 'It must speak the Agent Client Protocol (ACP) when started with this command.'}</small>
      </div>
    </form>
  )

  return (
    <>
      <h2 className="rule"><span>Ophanim: agents</span></h2>
      <p className="dim set-lede">An agent is the program that does an errand’s work, in its own copy of the project. One that runs on this computer’s models costs nothing. {CLOUD_SAYS}</p>
      {err && <p className="src-reply bad" role="alert"><b>Could not ask the hub.</b> <span data-own>{err}</span></p>}
      {!workers.length && !err && <p className="dim set-lede">The hub did not say which agents it has.</p>}

      {workers.length > 0 && (
        <div className="plaque agents">
          {fallback && (
            <div className="set-row agent-default">
              <div className="set-text"><label htmlFor="agent-default">When an errand names no agent</label><p>{auto ? <>Automatic takes the first agent that is switched on and installed, one on this computer before a cloud one.{pick ? <> Right now that is <b>{pick.label}</b>.</> : null}</> : 'Every such errand goes to the agent chosen here.'}</p></div>
              <div className="set-control">
                <select id="agent-default" value={String(fallback.value ?? '')} disabled={!owner} onChange={(e) => void save(DEFAULT_KEY, e.target.value, e.target.value ? `Errands that name no agent go to ${workers.find((w) => w.id === e.target.value)?.label ?? e.target.value}.` : 'Miracle picks the agent for errands that name none.')}>
                  <option value="">Automatic</option>
                  {choosable.map((w) => <option key={w.id} value={w.id}>{w.label} ({whereTag(w)})</option>)}
                  {!!fallback.value && !choosable.some((w) => w.id === fallback.value) && <option value={String(fallback.value)}>{workers.find((w) => w.id === fallback.value)?.label ?? String(fallback.value)} (not available)</option>}
                </select>
              </div>
            </div>
          )}
          {here.length > 0 && <h3 className="agent-h">Installed</h3>}
          <ul className="agent-list">
            {here.map((w) => (
              <AgentRow key={w.id} w={w} rows={rows} save={save} owner={owner} auto={auto}
                acts={w.custom && owner ? <><button className="ghost" aria-expanded={editing === w.id} onClick={() => startChange(w)}>Change</button><button className={`ghost ${armed === w.id ? 'red' : ''}`} onClick={() => void remove(w)}>{armed === w.id ? 'Yes, remove it' : 'Remove'}</button></> : undefined}>
                {editing === w.id && form(draft, setDraft, () => void keep(draft, `${draft.label.trim() || w.label} was changed.`).then((ok) => { if (ok) setEditing(null) }), () => setEditing(null), false)}
              </AgentRow>
            ))}
          </ul>
          {away.length > 0 && (
            <details className="agent-away" open={here.length === 0 || away.some((w) => w.custom)}>
              <summary>Not installed on this computer <span>{away.length}</span></summary>
              <ul className="agent-list">
                {away.map((w) => (
                  <AgentRow key={w.id} w={w} rows={rows} save={save} owner={owner} auto={auto}
                    acts={w.custom && owner ? <><button className="ghost" aria-expanded={editing === w.id} onClick={() => startChange(w)}>Change</button><button className={`ghost ${armed === w.id ? 'red' : ''}`} onClick={() => void remove(w)}>{armed === w.id ? 'Yes, remove it' : 'Remove'}</button></> : undefined}>
                    {editing === w.id && form(draft, setDraft, () => void keep(draft, `${draft.label.trim() || w.label} was changed.`).then((ok) => { if (ok) setEditing(null) }), () => setEditing(null), false)}
                  </AgentRow>
                ))}
              </ul>
              <p className="agent-say">Install one of these the way its maker describes, and it shows as installed here the next time this page is opened.</p>
            </details>
          )}
        </div>
      )}

      {owner && <>
        <h2 className="rule"><span>Add an agent</span></h2>
        <div className="plaque agent-add">
          <p className="agent-say">Any program that speaks the Agent Client Protocol (ACP) can do errands. A new agent starts switched off.</p>
          <div className="lens agent-tabs" role="tablist" aria-label="How to add an agent">
            <button role="tab" aria-selected={tab === 'registry'} className={tab === 'registry' ? 'on' : ''} onClick={() => setTab(tab === 'registry' ? null : 'registry')}>From the ACP registry</button>
            <button role="tab" aria-selected={tab === 'command'} className={tab === 'command' ? 'on' : ''} onClick={() => { setDraft(BLANK); setTab(tab === 'command' ? null : 'command') }}>By command</button>
          </div>

          {tab === 'registry' && (
            <div className="reg" role="tabpanel">
              <p className="agent-say">The registry is a public list of agents that speak ACP. They are made by other people, and most are cloud agents. Adding one downloads nothing; the first errand it does fetches it.</p>
              {reg === 'asking' && <p className="dim">Asking the registry…</p>}
              {regErr && <p className="src-reply bad" role="alert"><b>The registry could not be read.</b> <span data-own>{regErr}</span><button className="ghost" onClick={() => void askRegistry()}>Try again</button></p>}
              {reg && reg !== 'asking' && <>
                {reg.error && <p className="src-reply bad" role="alert"><b>The registry did not answer.</b> <span data-own>{reg.error}</span><button className="ghost" onClick={() => void askRegistry()}>Try again</button></p>}
                {reg.entries.length > 0 && <div className="lib-search reg-find"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an agent" aria-label="Find an agent in the registry" /><small>{entries.length} of {reg.entries.length}</small></div>}
                <ul className="reg-list">
                  {entries.map((e) => {
                    const site = httpsLink(e.website)
                    return (
                      <li key={e.id}>
                        <div className="reg-what">
                          <div className="agent-name"><b data-own>{e.name}</b>{e.version && <span className="reg-ver" data-own>{e.version}</span>}{e.added && <span className="src-tag first">added</span>}{!e.added && e.installed && <span className="src-tag">ready on this computer</span>}</div>
                          <p data-own>{e.description}</p>
                          <small>
                            {site && <a href={site} target="_blank" rel="noopener noreferrer nofollow" data-own>{hostOf(site)}</a>}
                            {e.launch ? <span>starts with <code data-own>{e.launch.cmd}</code>{!e.installed && <>, which is not on this computer yet</>}</span> : <span>Miracle cannot start it on this computer</span>}
                          </small>
                        </div>
                        {e.added ? <span className="reg-done"><Icon name="check" size={14} /> In your list</span> : <button disabled={busy || !e.launch} title={e.launch ? undefined : 'It has no way to be started on this kind of computer'} onClick={() => void addEntry(e)}>Add</button>}
                      </li>
                    )
                  })}
                </ul>
                {reg.entries.length > 0 && entries.length === 0 && <p className="src-nothing">No agent in the registry matches that.</p>}
                {reg.entries.length === 0 && !reg.error && <p className="src-nothing">The registry lists no agents right now.</p>}
              </>}
            </div>
          )}
          {tab === 'command' && <div role="tabpanel">{form(draft, setDraft, () => void keep(draft, `${draft.label.trim()} was added. It stays switched off until you switch it on.`).then((ok) => { if (ok) { setTab(null); setDraft(BLANK) } }), () => setTab(null), true)}</div>}
        </div>
      </>}
      <p className="dim set-lede agent-foot">Budgets and the sandbox are under <a {...linkProps('/settings/hub')}>Controls</a>.</p>
    </>
  )
}
