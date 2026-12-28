// Settings: every control the hub has, in one place. The hub sections are drawn from GET /api/settings,
// so a module or plugin that defines a setting gets its control here without touching this file.
import { useEffect, useMemo, useState } from 'react'
import { api, type ArkName, type Backup, type Category, type NoteAction, type NoteKind, type NoteOutput, type NoteRule, type NoteRuleAct, type NoteRules, type SettingsGroup, type SettingValue, type TokenRow, type ShareTunnel, type Trumpet, type VersionInfo, type Watchtower } from '../api'
import { Md } from '../md'
import { go, linkProps, usePath } from '../router'
import { Empty, PageHead } from '../shell'
import { Icon } from '../sigils'
import { attempt, isHubOwner, since, useHub } from '../store'
import { ProfileSection, Users } from './Gate'
import { Look } from './Look'
import { plain } from '../skin'
import { Automations } from './Automations'
import { Costs, Spend } from './Costs'
import { useNoteActions, useWhisper } from './Orison'
import { ServiceControl } from './ServiceControl'
import { Sources } from './Sources'
import { modelPicks, type Pick } from './picks'
import { Workers } from './Agents'
import { useFirstRun } from '../firstrun'

type Row = SettingsGroup['settings'][number]
const SECTIONS: { id: string; label: string; hint: string; owner?: boolean }[] = [
  { id: 'profile', label: 'Your profile', hint: 'Your name, colour, capture keys and devices' },
  { id: 'look', label: 'Look', hint: 'Miracle’s own face, or a plain one' },
  { id: 'notify', label: 'Notifications', hint: 'When this browser is called' },
  { id: 'hub', label: 'Controls', hint: 'How each part of the hub behaves', owner: true },
  { id: 'workers', label: 'Agents', hint: 'Who may be hired for an errand', owner: true },
  { id: 'models', label: 'Models and cost', hint: 'Where models come from, which does what, what was spent', owner: true },
  { id: 'automations', label: 'Automations', hint: 'When this happens, do that', owner: true },
  { id: 'notes', label: 'Note rules', hint: 'Where a note goes when sent or left alone', owner: true },
  { id: 'people', label: 'People', hint: 'Who may enter, and as what', owner: true },
  { id: 'tokens', label: 'Agent tokens', hint: 'Keys for agents that call the Hub MCP', owner: true },
  { id: 'secrets', label: 'Secrets', hint: 'What the Ark keeps for plugins', owner: true },
  { id: 'sharing', label: 'Sharing', hint: 'Where shared pages get their address', owner: true },
  { id: 'backups', label: 'Backups', hint: 'Copies of everything the hub keeps', owner: true },
  { id: 'service', label: 'Service & updates', hint: 'Start, stop, reset and update the hub', owner: true },
  { id: 'about', label: 'About', hint: 'Version and what changed' },
]

export function Settings() {
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const [, section = owner ? 'hub' : 'profile'] = usePath()
  const sections = SECTIONS.filter((s) => owner || !s.owner)
  if (!sections.some((s) => s.id === section)) { queueMicrotask(() => go(owner ? '/settings/hub' : '/settings/profile', true)); return null }
  return (
    <div className="page settings">
      <PageHead icon="key" title="Settings" sub={owner ? 'Every control the hub has. A change takes effect as soon as you make it, and each one is written on the Scroll.' : 'Your own profile, look, phone capture keys and browser notifications.'} />
      <div className="set-wrap">
        <nav className="set-nav" aria-label="Settings sections">
          {sections.map((s) => <a key={s.id} {...linkProps(`/settings/${s.id}`)} className={s.id === section ? 'on' : ''} aria-current={s.id === section ? 'page' : undefined}><b>{s.label}</b><small>{s.hint}</small></a>)}
          {owner && <a {...linkProps('/vigil')}><b>Vigil</b><small>What the hub does while you are away</small></a>}
          {owner && <a href="/settings" role="button" onClick={(e) => { e.preventDefault(); useFirstRun.getState().begin() }}><b>{plain ? 'Getting started' : 'Making ready'}</b><small>Models, agents, other devices and the look, step by step</small></a>}
        </nav>
        <div className="set-body">
          {section === 'profile' && <ProfileSection />}
          {section === 'hub' && <Controls owner={owner} />}
          {section === 'look' && <Look />}
          {section === 'workers' && <Workers owner={owner} />}
          {section === 'models' && <Models owner={owner} />}
          {section === 'notify' && <Notifications owner={owner} />}
          {section === 'automations' && <Automations owner={owner} />}
          {section === 'notes' && <NoteRulesPanel owner={owner} />}
          {section === 'people' && <Users />}
          {section === 'tokens' && <Tokens />}
          {section === 'secrets' && <Secrets />}
          {section === 'sharing' && <Sharing owner={owner} />}
          {section === 'backups' && <Backups />}
          {section === 'service' && <ServiceControl />}
          {section === 'about' && <About owner={owner} />}
        </div>
      </div>
    </div>
  )
}

function useSettings(enabled = true) {
  const [groups, setGroups] = useState<SettingsGroup[] | null>(null)
  useEffect(() => { if (!enabled) { setGroups([]); return } api.settings().then(setGroups).catch(() => setGroups([])) }, [enabled])
  const save = async (key: string, value: SettingValue | null, label: string) => {
    const next = await attempt(() => api.saveSettings({ [key]: value }), value === null ? `${label} is back to its default.` : `${label} saved.`)
    if (next) setGroups(next)
    return !!next
  }
  return { groups, save }
}

/** Settings that only make sense beside their own explanation, so the list of every control leaves them out (they are under Sharing). */
const ELSEWHERE = new Set(['share.host', 'share.port', 'share.cloudflared'])
function Controls({ owner }: { owner: boolean }) {
  const { groups, save } = useSettings()
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (groups ?? []).map((g) => ({ ...g, settings: g.settings.filter((s) => !s.key.includes('.worker.') && !s.key.startsWith('vigil.office.') && !s.key.startsWith('choir.') && !ELSEWHERE.has(s.key) && (!needle || `${s.label} ${s.description} ${g.label}`.toLowerCase().includes(needle))) })).filter((g) => g.settings.length)
  }, [groups, q])
  if (!groups) return null
  return (
    <>
      <div className="lib-search set-find"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a setting" aria-label="Find a setting" /></div>
      {shown.map((g) => (
        <section key={g.id} id={`set-${g.id}`}>
          <h2 className="rule"><span>{g.label}</span></h2>
          <div className="plaque set-group">{g.settings.map((s) => <Control key={s.key} s={s} owner={owner} save={save} />)}</div>
        </section>
      ))}
      {!shown.length && <Empty title={q ? 'No setting matches that.' : 'Nothing to set yet.'} />}
    </>
  )
}

function Control({ s, owner, save }: { s: Row; owner: boolean; save: (key: string, v: SettingValue | null, label: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(String(s.value))
  useEffect(() => setDraft(String(s.value)), [s.value])
  const dirty = draft !== String(s.value)
  const commit = () => { if (dirty) void save(s.key, s.type === 'number' ? Number(draft) : draft, s.label).then((ok) => { if (!ok) setDraft(String(s.value)) }) }
  const id = `set-${s.key}`
  return (
    <div className={`set-row ${s.changed ? 'changed' : ''}`}>
      <div className="set-text">
        <label htmlFor={id}>{s.label}{s.restart && <em title="Takes effect the next time the hub starts">after a restart</em>}</label>
        <p>{s.description}</p>
        {s.changed && owner && <button className="chip" onClick={() => void save(s.key, null, s.label)} title={`The default is ${fmt(s.default, s)}`}>back to the default: {fmt(s.default, s)}</button>}
      </div>
      <div className="set-control">
        {s.type === 'boolean' ? (
          <button id={id} role="switch" aria-checked={!!s.value} disabled={!owner} className={`switch ${s.value ? 'on' : ''}`} onClick={() => void save(s.key, !s.value, s.label)}><i /></button>
        ) : s.type === 'select' ? (
          <select id={id} value={String(s.value)} disabled={!owner} onChange={(e) => void save(s.key, e.target.value, s.label)}>{s.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        ) : s.type === 'text' ? (
          <textarea id={id} rows={4} value={draft} readOnly={!owner} onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
        ) : (
          <span className="set-field">
            <input id={id} type={s.type === 'number' ? 'number' : 'text'} inputMode={s.type === 'number' ? 'decimal' : undefined} min={s.min} max={s.max} value={draft} readOnly={!owner} spellCheck={false}
              onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(String(s.value)) }} />
            {s.unit && <small>{s.unit}</small>}
          </span>
        )}
      </div>
    </div>
  )
}
const fmt = (v: SettingValue, s: Row) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : s.type === 'select' ? s.options?.find((o) => o.value === v)?.label ?? String(v) : v === '' ? 'empty' : `${v}${s.unit ? ` ${s.unit}` : ''}`)

const PROVIDERS: Record<string, [string, string]> = { anthropic: ['Anthropic', 'Claude models, as claude/…'], deepseek: ['DeepSeek', 'DeepSeek models, as deepseek/…'], opencode: ['OpenCode', 'a second road to DeepSeek models'], openrouter: ['OpenRouter', 'many makers through one key, as openrouter/…'] }
const LANE_NAMES: Record<string, string> = { local: 'this machine', anthropic: 'Anthropic', deepseek: 'DeepSeek', openrouter: 'OpenRouter', 'claude-sub': 'Claude subscription' }
/** Which model does what: the kinds of work a person would recognise, each pointed at one model of one source. */
const WORK: [string, string, string][] = [
  ['choir.model.you.small', 'Talking with you', 'the Voice, quick replies, sorting a note'],
  ['choir.model.you.large', 'Thinking with you', 'longer answers you wait for'],
  ['choir.model.errands.small', 'Errands, small steps', 'the Scryer checking work, titles, summaries'],
  ['choir.model.errands.large', 'Errands, heavy steps', 'Seniors planning, reviews, gathering pages'],
  ['choir.model.vigil', 'The Vigil, while you are away', 'housekeeping and watching projects when the machine is quiet; whether it may leave this machine is on the Vigil page'],
  ['choir.fallback.you', 'If that model is busy or down, for you', 'asked only while the chosen model is held, loading or not answering'],
  ['choir.fallback.errands', 'If that model is busy or down, for errands', 'the same, for background work'],
  ['choir.consult.model', 'Second opinion', 'what an agent asks when it wants another view'],
]

/** Models and cost: where models come from, which one does what, and what they cost. */
function Models({ owner }: { owner: boolean }) {
  const { groups, save } = useSettings()
  const seraph = useHub((s) => s.choir)
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [prov, setProv] = useState<Awaited<ReturnType<typeof api.seraphProviders>> | null>(null)
  const [keyEdit, setKeyEdit] = useState<{ id: string; key: string } | null>(null)
  const [adding, setAdding] = useState<{ id: string; label: string; input: string; output: string } | null>(null)
  const sources = seraph?.sources ?? []
  // Seraph's own panels (its token, its models, its cloud keys) only mean something when one of the sources is a Seraph.
  const seraphSource = sources.find((x) => x.kind === 'seraph')
  const hasSeraph = Boolean(seraphSource)
  const loadProv = () => { if (owner && hasSeraph) api.seraphProviders().then(setProv).catch(() => setProv(null)); else setProv(null) }
  const refresh = async () => { try { const st = await api.probeChoir(); useHub.setState({ choir: st }) } catch { await useHub.getState().refresh('choir') } loadProv() }
  useEffect(() => { loadProv() }, [owner, hasSeraph])
  const all = groups?.flatMap((g) => g.settings).filter((x) => x.key.startsWith('choir.')) ?? []
  const byKey = new Map(all.map((x) => [x.key, x]))
  const rare = all.filter((x) => x.key === 'choir.prices')
  const limits = all.filter((x) => x.key === 'choir.cloudDailyUsd')
  const door = seraph?.seraph
  const circuits = seraph?.circuits ?? []
  const sourceOf = (id: string | undefined) => sources.find((x) => x.id === id)
  const models = seraph?.models ?? []
  const seraphModels = models.filter((m) => m.source ? sourceOf(m.source)?.kind === 'seraph' : hasSeraph)
  // What can be chosen, source by source (see picks.ts).
  const { picks, choosable, first } = modelPicks(seraph)
  const keepToken = async () => {
    if (!token?.trim()) return
    setBusy(true)
    const ok = await attempt(() => api.setSeraphToken(token.trim()), 'The token is sealed in the Ark. It is never shown again.')
    setBusy(false)
    if (ok !== undefined) { setToken(null); void refresh() }
  }
  const keepKey = async () => {
    if (!keyEdit?.key.trim()) return
    setBusy(true)
    const ok = await attempt(() => api.setCloudKey(keyEdit.id, keyEdit.key.trim()), 'Seraph keeps the key now. It is never shown again.')
    setBusy(false)
    if (ok !== undefined) { setKeyEdit(null); void refresh() }
  }
  const addModel = async () => {
    if (!adding?.id.trim()) return
    const input = Number(adding.input), output = Number(adding.output)
    const price = adding.input.trim() && adding.output.trim() && Number.isFinite(input) && Number.isFinite(output) ? { input, output } : undefined
    setBusy(true)
    const ok = await attempt(() => api.putSeraphModel(adding.id.trim(), { enabled: true, ...(adding.label.trim() ? { label: adding.label.trim() } : {}), ...(price ? { price } : {}) }), `Seraph now serves ${adding.id.trim()}.`)
    setBusy(false)
    if (ok !== undefined) { setAdding(null); void refresh() }
  }
  const engine = seraph?.localStatus
  const seraphUp = seraphSource?.reachable ?? false
  const status = !seraph ? '' : !seraphUp
    ? `Not answering at ${door?.url ?? seraphSource?.url ?? 'its address'}. On the hub's computer: systemctl --user restart seraph.service`
    : [`Answering at ${door?.url ?? ''}`, door?.version ? `v${door.version}` : '', engine?.blocked ? `engine ${engine.blocked === 'lent' ? 'held elsewhere' : engine.blocked}` : door?.phase ? `engine ${door.phase}` : '', engine?.profile ?? '', typeof door?.tokPerSec === 'number' && door.tokPerSec > 0 ? `${door.tokPerSec.toFixed(0)} tok/s` : ''].filter(Boolean).join(' · ')
  const noSource = owner && seraph !== null && seraph.sources !== undefined && sources.length === 0
  return (
    <>
      {owner && <>
        <h2 className="rule"><span>Model sources</span></h2>
        <p className="dim set-lede">Where the models come from: a program on this machine such as Ollama or LM Studio, or a cloud service. Miracle asks them; it runs no model itself.</p>
        <Sources choir={seraph} refresh={refresh} />
      </>}

      <h2 className="rule"><span>Which model for what</span></h2>
      {noSource ? <p className="dim set-lede">These choices appear once there is a source to choose from.</p> : <div className="plaque set-group model-work">
        {WORK.map(([key, label, what]) => {
          const row = byKey.get(key)
          if (!row) return null
          const value = String(row.value ?? '')
          const known = !value || choosable.some((m) => m.id === value)
          const fallback = key.startsWith('choir.fallback.')
          const blankSays = fallback ? 'Wait for it' : 'The first ready cloud model'
          const opt = (m: Pick) => <option key={m.id} value={m.id} title={m.id}>{`${m.label}${m.loaded ? '' : ' (not ready)'}`}</option>
          return (
            <div key={key} className={`set-row ${row.changed ? 'changed' : ''}`}>
              <div className="set-text"><label htmlFor={`work-${key}`}>{label}</label><small>{what}</small></div>
              <div className="set-input">
                <select id={`work-${key}`} disabled={!owner} value={known ? value : '__other'} onChange={(e) => {
                  const v = e.target.value
                  if (v === '__other') { const typed = window.prompt('A model name. One from another source is written source:model, such as openrouter:deepseek/deepseek-chat', value); if (typed !== null) void save(key, typed.trim(), label) }
                  else void save(key, v, label)
                }}>
                  {(fallback || key === 'choir.consult.model') && <option value="">{blankSays}</option>}
                  {picks.map((p) => {
                    // A fallback is for when the first source's own model is away, so that model is not offered as its own stand-in.
                    const items = p.items.filter((m) => !(fallback && m.lane === 'local' && p.source === first?.id))
                    return !items.length ? null : picks.length > 1 ? <optgroup key={p.source} label={p.label}>{items.map(opt)}</optgroup> : items.map(opt)
                  })}
                  {!known && <option value="__other">{value} (no source lists it)</option>}
                  {known && <option value="__other">Another name…</option>}
                </select>
              </div>
            </div>
          )
        })}
      </div>}

      {hasSeraph && <>
      <h2 className="rule"><span>Seraph</span></h2>
      <div className="plaque cloud-keys seraph-door">
        <p className="dim">Seraph is the engine service one of your sources is. It runs the model on this machine, holds its own cloud keys and keeps its own spending limits; Miracle shows it a token and asks.</p>
        <ul>
          <li className={seraphUp ? 'set' : ''}>
            <i aria-hidden />
            <div><b>Connection</b><small>{status || 'Asking…'}</small></div>
            {owner && <span className="key-acts"><button className="ghost" onClick={() => void refresh()}>Check again</button></span>}
          </li>
          <li className={door?.token ? 'set' : ''}>
            <i aria-hidden />
            <div><b>Miracle's token</b><small>{door?.token ? 'a token is kept; Seraph decides what it may reach' : 'none yet: from this machine the local engine still works, but no cloud model and no borrowing the engine'}</small></div>
            {owner && (token !== null ? (
              <form onSubmit={(e) => { e.preventDefault(); void keepToken() }}>
                <input autoFocus type="password" autoComplete="off" value={token} placeholder="seraph_…" aria-label="Seraph token" onChange={(e) => setToken(e.target.value)} />
                <button className="primary" disabled={busy || !token.trim()}>Keep it</button><button type="button" className="ghost" onClick={() => setToken(null)}>Cancel</button>
              </form>
            ) : <span className="key-acts"><button className={door?.token ? 'ghost' : ''} onClick={() => setToken('')}>{door?.token ? 'Replace' : 'Set a token'}</button>{door?.token && <button className="ghost" onClick={async () => { if (await attempt(() => api.dropSeraphToken(), 'The token is forgotten.') !== undefined) void refresh() }}>Forget</button>}</span>)}
          </li>
        </ul>
        {owner && !door?.token && <p className="dim small-print">Mint one on the hub's computer: <code>cd ~/seraph &amp;&amp; npm run token -- mint --name miracle --scope local --scope engine-read --scope claims</code>, adding <code>--scope cloud:deepseek</code> and the like for each cloud lane, and <code>--scope admin</code> to manage Seraph's models from here.</p>}
      </div>

      <h2 className="rule"><span>Models in Seraph</span></h2>
      <div className="plaque cloud-keys seraph-models">
        <ul>
          {seraphModels.map((m) => (
            <li key={m.id} className={m.loaded ? 'set' : ''}>
              <i aria-hidden />
              <div>
                <b>{m.label && m.label !== m.id ? m.label : m.id}</b>
                <small>
                  {[m.label && m.label !== m.id ? m.id : '', LANE_NAMES[m.lane ?? 'local'] ?? m.lane, m.loaded ? 'ready' : (m.why ?? 'not ready'), m.price ? `$${m.price.input} in / $${m.price.output} out per 1M` : '', m.enabled === false ? 'turned off' : ''].filter(Boolean).join(' · ')}
                </small>
              </div>
              {owner && prov?.admin && m.id !== 'local' && m.lane !== 'local' && m.lane && (
                <span className="key-acts">
                  <button className="ghost" onClick={async () => { if (await attempt(() => api.putSeraphModel(m.id, { enabled: m.enabled === false }), m.enabled === false ? `${m.id} is on.` : `${m.id} is off.`) !== undefined) void refresh() }}>{m.enabled === false ? 'Turn on' : 'Turn off'}</button>
                  <button className="ghost" onClick={async () => { if (await attempt(() => api.dropSeraphModel(m.id), `${m.id} was removed from Seraph.`) !== undefined) void refresh() }}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {!seraphModels.length && <li><i aria-hidden /><div><b>None listed</b><small>Seraph has not answered yet.</small></div></li>}
        </ul>
        {owner && prov?.admin && (adding ? (
          <form className="row-form add-model" onSubmit={(e) => { e.preventDefault(); void addModel() }}>
            <input autoFocus placeholder="deepseek/deepseek-chat" aria-label="Model id" autoCapitalize="none" spellCheck={false} value={adding.id} onChange={(e) => setAdding({ ...adding, id: e.target.value })} required />
            <input placeholder="Name (optional)" aria-label="Name" value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} />
            <input placeholder="$ in / 1M" aria-label="Price in, dollars per million tokens" inputMode="decimal" value={adding.input} onChange={(e) => setAdding({ ...adding, input: e.target.value })} />
            <input placeholder="$ out / 1M" aria-label="Price out, dollars per million tokens" inputMode="decimal" value={adding.output} onChange={(e) => setAdding({ ...adding, output: e.target.value })} />
            <button className="primary" disabled={busy || !adding.id.trim()}>Add it</button><button type="button" className="ghost" onClick={() => setAdding(null)}>Cancel</button>
          </form>
        ) : <p><button onClick={() => setAdding({ id: '', label: '', input: '', output: '' })}>Add a cloud model</button> <small className="dim">An id names its road: claude/…, deepseek/…, openrouter/maker/model.</small></p>)}
        {owner && prov && !prov.admin && <p className="dim small-print">{prov.reason === 'not-admin' ? 'Adding models and keys is done on Seraph\'s own page, or here once Miracle\'s token holds the admin scope.' : prov.reason === 'unreachable' ? 'Seraph is not answering, so its models cannot be changed now.' : prov.message}</p>}
      </div>

      {owner && prov?.admin && <>
        <h2 className="rule"><span>Cloud keys in Seraph</span></h2>
        <div className="plaque cloud-keys">
          <p className="dim">Seraph holds these, not Miracle. A key can be set or replaced, never read back.</p>
          <ul>
            {Object.entries(PROVIDERS).map(([id, [name, what]]) => {
              const row = prov.providers.find((p) => p.id === id)
              const has = Boolean(row && (row.set || row.key))
              return (
                <li key={id} className={has ? 'set' : ''}>
                  <i aria-hidden />
                  <div><b>{name}</b><small>{has ? `a key is kept${typeof row?.key === 'string' ? ` (${row.key})` : ''}` : what}</small></div>
                  {keyEdit?.id === id ? (
                    <form onSubmit={(e) => { e.preventDefault(); void keepKey() }}>
                      <input autoFocus type="password" autoComplete="off" value={keyEdit.key} placeholder={has ? 'the new key' : 'paste the key'} aria-label={`Key for ${name}`} onChange={(e) => setKeyEdit({ id, key: e.target.value })} />
                      <button className="primary" disabled={busy || !keyEdit.key.trim()}>Keep it</button><button type="button" className="ghost" onClick={() => setKeyEdit(null)}>Cancel</button>
                    </form>
                  ) : <span className="key-acts"><button className={has ? 'ghost' : ''} onClick={() => setKeyEdit({ id, key: '' })}>{has ? 'Replace' : 'Set a key'}</button>{has && <button className="ghost" onClick={async () => { if (await attempt(() => api.dropCloudKey(id), `Seraph forgot the ${name} key.`) !== undefined) void refresh() }}>Forget</button>}</span>}
                </li>
              )
            })}
          </ul>
        </div>
      </>}

      </>}

      <h2 className="rule"><span>Cloud spend</span></h2>
      <Spend />
      {limits.length > 0 && <div className="plaque set-group">{limits.map((x) => <Control key={x.key} s={x} owner={owner} save={save} />)}</div>}
      {rare.length > 0 && (
        <div className="plaque models-more">
          <details className="share-adv"><summary>Advanced<small>the price list for cloud models that give no price of their own</small></summary><div className="set-group">{rare.map((x) => <Control key={x.key} s={x} owner={owner} save={save} />)}</div></details>
        </div>
      )}
      <h2 className="rule"><span>What the work cost</span></h2>
      <Costs />
    </>
  )
}

function Tokens() {
  const [tokens, setTokens] = useState<TokenRow[]>([])
  const [secret, setSecret] = useState<string | null>(null)
  const [name, setName] = useState('')
  const load = () => api.tokens().then(setTokens).catch(() => {})
  useEffect(() => { void load() }, [])
  return (
    <>
      <h2 className="rule"><span>Sigil: agent tokens</span></h2>
      <div className="plaque tokens">
        <p className="dim">One token per agent. Each feeds the audit trail under its own name, and none can do what only an owner may do. An agent uses its token as a Bearer header on <code>/mcp</code>.</p>
        <ul className="rows">{tokens.map((t) => (
          <li key={t.id} className={`row ${t.revoked ? 'revoked' : ''}`}><Icon name="key" size={16} /><div><b>{t.name}</b><small>{t.id} · {t.lastUsed ? `last used ${since(t.lastUsed)}` : 'never used'}{t.revoked ? ' · revoked' : ''}</small></div>
            {!t.revoked && <button className="ghost" onClick={async () => { await attempt(() => api.revokeToken(t.id), 'Revoked.'); void load() }}>Revoke</button>}</li>
        ))}</ul>
        <form onSubmit={async (e) => { e.preventDefault(); const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-'); const r = await attempt(() => api.issueToken(id, name)); if (r) { setSecret(r.secret); setName(''); void load() } }}>
          <input placeholder="Agent name, e.g. pi on my desktop" value={name} onChange={(e) => setName(e.target.value)} required /><button className="primary">Issue a token</button>
        </form>
        {secret && <div className="secret"><code>{secret}</code><button className="ghost" onClick={() => { void navigator.clipboard.writeText(secret); useHub.getState().toast('Copied.') }}>Copy</button><small>Shown once. Only its hash is kept.</small></div>}
      </div>
    </>
  )
}

function Secrets() {
  const plugins = useHub((s) => s.plugins)
  const [names, setNames] = useState<ArkName[]>([])
  const [form, setForm] = useState({ scope: '', name: '', value: '' })
  const load = () => api.ark().then(setNames).catch(() => {})
  useEffect(() => { void load() }, [])
  // What plugins ask for and do not have yet comes first: that is what someone opens this page to fix.
  const wanted = plugins.flatMap((p) => (p.secrets ?? []).filter((s) => !s.set && !names.some((n) => n.scope === p.id && n.name === s.name)).map((s) => ({ scope: p.id, name: s.name, plugin: p.name })))
  const put = async (e: React.FormEvent) => {
    e.preventDefault()
    if (await attempt(() => api.setSecret(form.scope, form.name, form.value), `${form.name} is sealed in the Ark.`)) { setForm({ scope: '', name: '', value: '' }); void load(); useHub.getState().refresh('plugins') }
  }
  return (
    <>
      <h2 className="rule"><span>Ark: secrets</span></h2>
      <div className="plaque tokens">
        <p className="dim">Keys and passwords a plugin needs, encrypted on this machine. A secret can be set or replaced here but never read back: no page and no agent can ask the Ark for a value.</p>
        {wanted.length > 0 && <ul className="rows">{wanted.map((w) => (
          <li key={`${w.scope}/${w.name}`} className="row"><Icon name="key" size={16} className="red" /><div><b>{w.name}</b><small>{w.plugin} asks for this and it is not set</small></div>
            <button className="ghost" onClick={() => { setForm({ scope: w.scope, name: w.name, value: '' }); document.getElementById('ark-value')?.focus() }}>Set it</button></li>
        ))}</ul>}
        <ul className="rows">{names.map((n) => (
          <li key={`${n.scope}/${n.name}`} className="row"><Icon name="key" size={16} className="gilt" /><div><b>{n.name}</b><small>for {plugins.find((p) => p.id === n.scope)?.name ?? n.scope}{n.updatedAt ? ` · set ${since(n.updatedAt)}` : ''}</small></div>
            <button className="ghost" onClick={() => { setForm({ scope: n.scope, name: n.name, value: '' }); document.getElementById('ark-value')?.focus() }}>Replace</button>
            <button className="ghost red" onClick={async () => { if (await attempt(() => api.deleteSecret(n.scope, n.name), `${n.name} was removed.`)) { void load(); useHub.getState().refresh('plugins') } }}>Remove</button></li>
        ))}</ul>
        {!names.length && !wanted.length && <p className="dim">The Ark is empty. Nothing has asked for a secret yet.</p>}
        <form className="row-form" onSubmit={put}>
          <input list="ark-scopes" placeholder="Plugin" aria-label="Plugin" autoCapitalize="none" spellCheck={false} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} pattern="[A-Za-z0-9_-]+" required />
          <datalist id="ark-scopes">{plugins.filter((p) => p.kind !== 'core').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</datalist>
          <input placeholder="Name, e.g. API_KEY" aria-label="Secret name" autoCapitalize="none" spellCheck={false} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} pattern="[A-Za-z0-9_-]+" required />
          <input id="ark-value" type="password" placeholder="Value" aria-label="Secret value" autoComplete="off" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required />
          <button className="primary">Seal it</button>
        </form>
      </div>
    </>
  )
}

// ── Note rules: a press saved. Where a note goes when it is sent without choosing, or written and then left alone. ──
const KIND_ROWS: [NoteKind, string, string][] = [['thought', 'Thought', 'a passing thought'], ['note', 'Note', 'a note to keep'], ['topic', 'Topic', 'something to look into'], ['work', 'Work', 'something to be done']]
const RULE_SAYS: Record<string, string> = { voice: 'send it to the Voice', gather: 'gather it into a page', rung: 'add it as a rung', errand: 'start an errand with it', senior: 'ask a Senior', card: 'ask me on the Altar' }
const OUT_SAYS: [NoteOutput | '', string][] = [['', 'answer where it usually goes'], ['append', 'answer under the note'], ['linked', 'answer as a linked note'], ['artifact', 'answer as a page']]

function NoteRulesPanel({ owner }: { owner: boolean }) {
  const actions = useNoteActions()
  const [rules, setRules] = useState<NoteRules | null>(null)
  const [cats, setCats] = useState<Category[]>([])
  const [fail, setFail] = useState('')
  useEffect(() => { api.noteRules().then(setRules).catch((e) => setFail(e instanceof Error ? e.message : String(e))); api.categories().then(setCats).catch(() => {}) }, [])
  if (fail) return <Empty title="This hub has no note rules to set." script="not yet">{fail}</Empty>
  if (!rules) return null
  const put = async (group: 'kinds' | 'categories', id: string, rule: NoteRule) => {
    const of = { ...(rules[group] as Record<string, NoteRule>) }
    if (rule.onSend || rule.onIdle) of[id] = rule; else delete of[id]
    const was = rules, next = { ...rules, [group]: of } as NoteRules
    setRules(next)
    const saved = await attempt(() => api.saveNoteRules(next), 'Note rules saved.')
    setRules(saved ?? was)
  }
  const row = (group: 'kinds' | 'categories', id: string, label: string, what: string, idle = 60) => {
    const r: NoteRule = (rules[group] as Record<string, NoteRule>)[id] ?? {}
    return (
      <div className="rule-row" key={group + id}>
        <div className="rule-what">{group === 'kinds' && <i className={`knot k-${id}`} />}<b>{label}</b><small>{what}</small></div>
        <div className="rule-lines">
          <RuleLine lead="When sent, without choosing where" none="the Voice decides" v={r.onSend} actions={actions.filter((a) => a.id !== 'card')} owner={owner} set={(v) => void put(group, id, { ...r, onSend: v })} />
          <RuleLine lead="When written and then left alone" none={id === 'work' || id === 'task' ? 'the usual: in time, a card asks' : 'nothing happens'} v={r.onIdle} minutes={r.onIdle?.minutes ?? idle} actions={actions} owner={owner} set={(v, minutes) => void put(group, id, { ...r, onIdle: v ? { ...v, minutes: minutes ?? idle } : undefined })} />
        </div>
      </div>
    )
  }
  const hasCatRule = Object.keys(rules.categories).length > 0
  return (
    <>
      <h2 className="rule"><span>Orison: note rules</span></h2>
      <p className="dim set-lede">A rule saves you a press. The first line decides where a note goes when you send it without choosing a place. The second acts on a note you wrote and never sent. A note that came from outside the hub (a web capture, a share, a webhook) only ever gets a card on the Altar asking you, whatever its rule says.{!owner && ' Only an owner may change these.'}</p>
      <div className="plaque set-group rules">{KIND_ROWS.map(([k, label, what]) => row('kinds', k, label, what))}</div>
      {cats.length > 0 && <details className="rules-more" open={hasCatRule}>
        <summary>By category instead <small>for notes filed the older way; a category's rule wins over the kind's</small></summary>
        <div className="plaque set-group rules">{cats.map((c) => row('categories', c.id, c.label, c.idleMinutes ? `left alone means ${c.idleMinutes} minutes` : '', c.idleMinutes ?? 60))}</div>
      </details>}
      <VoiceMemos owner={owner} />
    </>
  )
}

function RuleLine({ lead, none, v, minutes, actions, owner, set }: { lead: string; none: string; v?: NoteRuleAct; minutes?: number; actions: NoteAction[]; owner: boolean; set: (v: NoteRuleAct | undefined, minutes?: number) => void }) {
  const projects = useHub((s) => s.projects)
  const a = actions.find((x) => x.id === v?.do)
  const [mins, setMins] = useState(String(minutes ?? ''))
  useEffect(() => setMins(String(minutes ?? '')), [minutes])
  const change = (patch: Partial<NoteRuleAct>) => { const next = { ...v!, ...patch }; for (const k of Object.keys(next) as (keyof NoteRuleAct)[]) if (next[k] === '' || next[k] === undefined) delete next[k]; set(next, Number(mins) > 0 ? Number(mins) : minutes) }
  return (
    <div className={`rule-line ${v ? 'set' : ''}`}>
      <span>{lead}{minutes !== undefined && v && <> for <input type="number" min={1} inputMode="numeric" value={mins} disabled={!owner} aria-label="Minutes left alone" onChange={(e) => setMins(e.target.value)} onBlur={() => { if (Number(mins) > 0 && Number(mins) !== minutes) set(v, Number(mins)); else setMins(String(minutes)) }} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /> minutes</>}</span>
      <select value={v?.do ?? ''} disabled={!owner} aria-label={lead} onChange={(e) => set(e.target.value ? { do: e.target.value } : undefined, minutes)}>
        <option value="">{none}</option>
        {actions.map((x) => <option key={x.id} value={x.id}>{RULE_SAYS[x.id] ?? x.label.toLowerCase()}</option>)}
        {v && !a && <option value={v.do}>{v.do}</option>}
      </select>
      {v && a?.needsProject && <select value={v.project ?? ''} disabled={!owner} aria-label="On which project" onChange={(e) => change({ project: e.target.value })}><option value="">ask me which project</option>{projects.map((p) => <option key={p.id} value={p.id}>on {p.name}</option>)}</select>}
      {v?.do === 'gather' && <select value={v.when ?? 'now'} disabled={!owner} aria-label="When to gather" onChange={(e) => change({ when: e.target.value as 'now' | 'quiet' })}><option value="now">at once</option><option value="quiet">when the machine is quiet</option></select>}
      {v && a?.supportsOutput && <select value={v.output ?? ''} disabled={!owner} aria-label="Where the answer goes" onChange={(e) => change({ output: e.target.value as NoteOutput })}>{OUT_SAYS.map(([o, label]) => <option key={o} value={o}>{label}</option>)}</select>}
    </div>
  )
}

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`)
/** Whole-hub snapshots: when the last one was written, where copies are, a way to make one now and to take one home. */
/** Whether the hub found something that can turn a recording into words, and what it looked for. */
function VoiceMemos({ owner }: { owner: boolean }) {
  const w = useWhisper()
  const { groups, save } = useSettings()
  if (!w) return null
  const rows = (groups ?? []).flatMap((g) => g.settings).filter((s) => s.key.startsWith('whisper.'))
  return (
    <>
      <h2 className="rule"><span>Voice memos</span><small>turning a recording into words</small></h2>
      <div className="plaque backups">
        <div className="backup-now"><div>
          <b className={w.available ? 'gilt' : ''}>{w.available ? 'Recordings are written out' : 'No transcription engine was found'}</b>
          <p className="dim">{w.summary}{w.available ? ' A new recording in a note is written out under its link, and the Transcribe button does it at once.' : ' Until one is set, recordings stay as sound.'}</p>
        </div></div>
        <ul className="backup-where">{w.checks.map((c) => <li key={c.source} className={c.ok ? 'ok' : ''}><Icon name={c.ok ? 'check' : 'x'} size={14} /><span><b>{c.source}</b> {c.detail}</span></li>)}</ul>
        {rows.length > 0 && <div className="set-group backup-set">{rows.map((s) => <Control key={s.key} s={{ ...s, label: unprefixed(s.label) }} owner={owner} save={save} />)}</div>}
      </div>
    </>
  )
}

/** Where a push can and cannot reach, said so the person knows what to do about it. */
function pushBlock(): string {
  if (!window.isSecureContext) return 'This address is not secure, and browsers only allow notifications on a secure one. Open the hub at its https address and come back here.'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'This browser cannot receive notifications from a web page. On an iPhone or iPad, add Miracle to the Home Screen first and open it from there.'
  if (Notification.permission === 'denied') return 'This browser has blocked notifications from this hub. Allow them in the browser’s settings for this site, then come back.'
  return ''
}
const b64 = (s: string) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

function Notifications({ owner }: { owner: boolean }) {
  const { groups, save } = useSettings(owner)
  const [t, setT] = useState<Trumpet | null>(null)
  const [here, setHere] = useState<PushSubscription | null>(null)
  const [busy, setBusy] = useState(false)
  const [fail, setFail] = useState('')
  const block = pushBlock()
  const load = async () => {
    api.trumpet().then(setT).catch((e) => setFail(e instanceof Error ? e.message : String(e)))
    if (block) return
    try { const reg = await navigator.serviceWorker.getRegistration('/sw.js'); setHere((await reg?.pushManager.getSubscription()) ?? null) } catch { setHere(null) }
  }
  useEffect(() => { void load() }, [])
  if (!t && !fail) return null
  const rows = (groups ?? []).flatMap((g) => g.settings).filter((s) => s.key.startsWith('trumpet.'))
  const on = async () => {
    if (!t) return
    setBusy(true)
    try {
      const reg = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(t.publicKey) }))
      const r = await attempt(() => api.trumpetSubscribe(sub.toJSON()), 'This browser will be called when a decision waits on you.')
      if (r) { setHere(sub); setT({ ...t, subscribed: r.subscribed }) } else await sub.unsubscribe().catch(() => {})
    } catch (e) { useHub.getState().toast(Notification.permission === 'denied' ? 'The browser refused: notifications are blocked for this site.' : `The browser would not subscribe: ${e instanceof Error ? e.message : String(e)}`, 'error') }
    setBusy(false)
  }
  const off = async () => {
    if (!here || !t) return
    setBusy(true)
    const endpoint = here.endpoint
    await here.unsubscribe().catch(() => {})
    const r = await attempt(() => api.trumpetUnsubscribe(endpoint), 'This browser will not be called.')
    setHere(null); if (r) setT({ ...t, subscribed: r.subscribed })
    setBusy(false)
  }
  const test = async () => { setBusy(true); const r = await attempt(() => api.trumpetTest()); if (r) useHub.getState().toast(r.sent ? `Sent to ${r.sent} ${r.sent === 1 ? 'browser' : 'browsers'}. It should appear in a moment.` : 'Nothing was sent: none of your browsers is subscribed.', r.sent ? undefined : 'error'); setBusy(false) }
  const others = t ? t.subscribed - (here ? 1 : 0) : 0
  return (
    <>
      <h2 className="rule"><span>{plain ? 'Notifications' : 'The Trumpet'}</span><small>{plain ? 'decisions and reminders' : 'notifications'}</small></h2>
      <p className="dim set-lede">The hub can call a browser when a decision is waiting on you and, if you leave it on, when a note’s reminder comes due. Nothing else ever sends one. Each browser is asked separately, so turn it on from every device you want called.</p>
      <div className="plaque backups">
        <div className="backup-now">
          <div>
            <b className={here ? 'gilt' : ''}>{fail ? 'This hub did not say whether it can notify' : here ? 'This browser is called' : 'This browser is not called'}</b>
            <p className="dim">{fail || block || (t && !t.enabled ? 'Notifications are switched off for the whole hub. Turn them on below and they resume.' : here ? 'A notification opens the hub on the decision that is waiting.' : 'Your browser will ask once whether Miracle may show notifications.')}{others > 0 ? ` ${others} other ${others === 1 ? 'browser of yours is' : 'browsers of yours are'} also called.` : ''}</p>
          </div>
          {t && !block && (here
            ? <div className="auto-acts"><button disabled={busy} onClick={() => void test()}>Send a test</button><button className="ghost" disabled={busy} onClick={() => void off()}>Stop calling this browser</button></div>
            : <button className="primary" disabled={busy} onClick={() => void on()}>{busy ? 'Asking…' : 'Call this browser'}</button>)}
        </div>
        {rows.length > 0 && <div className="set-group backup-set">{rows.map((s) => <Control key={s.key} s={{ ...s, label: unprefixed(s.label) }} owner={owner} save={save} />)}</div>}
      </div>
    </>
  )
}
/** A setting shown under its own heading does not need the heading said again in its label. */
const unprefixed = (label: string) => label.replace(/^[A-Z][\w ]*: (\w)/, (_m, c: string) => c.toUpperCase())

/** Where shared pages get their outside address: Cloudflare's free random ones, or a hostname on the owner's own domain. */
function Sharing({ owner }: { owner: boolean }) {
  const { groups, save } = useSettings()
  const tick = useHub((s) => s.tick.share ?? 0)
  const [t, setT] = useState<ShareTunnel | null>(null)
  const [fail, setFail] = useState('')
  const [host, setHost] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState('')
  const load = (adopt = false) => api.shareTunnel().then((x) => { setT(x); setFail(''); if (adopt) setHost(x.host) }).catch((e) => setFail(e instanceof Error ? e.message : String(e)))
  useEffect(() => { void load(true) }, [])
  useEffect(() => { if (tick) void load() }, [tick])
  if (!t && !fail) return null
  const rows = (groups ?? []).flatMap((g) => g.settings).filter((s) => s.key.startsWith('share.') && s.key !== 'share.host')
  const rare = rows.filter((s) => s.key === 'share.port' || s.key === 'share.cloudflared')
  const usual = rows.filter((s) => !rare.includes(s))
  const put = async (b: { host?: string; token?: string }, said: string) => {
    setBusy(true); setWrong('')
    try { await api.setShareTunnel(b); if (b.token !== undefined) setToken(''); await load(true); useHub.getState().toast(said) } catch (e) { setWrong(e instanceof Error ? e.message : String(e)); void load() /* a good hostname is kept even when the token beside it is refused */ }
    setBusy(false)
  }
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (!t) return; const b: { host?: string; token?: string } = {}; if (host.trim() !== t.host) b.host = host.trim(); if (token.trim()) b.token = token.trim(); if (b.host === undefined && b.token === undefined) return; void put(b, 'Saved. New links use it from now on.') }
  const target = t ? `http://127.0.0.1:${t.port}` : ''
  const named = t?.mode === 'named'
  return (
    <>
      <h2 className="rule"><span>Sharing</span><small>pages opened to the outside</small></h2>
      <p className="dim set-lede">A shared page gets an address outside your tailnet through a Cloudflare tunnel, for as long as you leave it open. Only that page is served there, never the hub. Pages that are open now are listed on the Altar.</p>
      <div className="plaque backups sharing">
        {fail || !t ? <div className="backup-now"><div><b>This hub did not say how it shares</b><p className="dim">{fail}</p></div></div> : (
          <>
            <div className="backup-now"><div>
              <b className={named ? 'gilt' : ''}>{named ? <>Links use your address <span data-own>{t.host}</span></> : 'Links use Cloudflare’s free random addresses'}</b>
              <p className="dim">{named ? <>A new link works at once and looks like <span data-own>https://{t.host}/</span>a-random-code/.</>
                : t.host && !t.hasToken ? 'The hostname is set, but the tunnel’s token is not, so links still use the free addresses. They can take minutes to appear.'
                : !t.host && t.hasToken ? 'A token is saved, but no hostname is set, so links still use the free addresses. They can take minutes to appear.'
                : 'They can take minutes to appear, and need no Cloudflare account. With a hostname on your own Cloudflare domain and its tunnel’s token, a link works at once.'}</p>
            </div></div>
            <ul className="backup-where">
              <li className={t.host ? 'ok' : ''}><Icon name={t.host ? 'check' : 'x'} size={14} /><span><b>Hostname</b> {t.host ? <span data-own>{t.host}</span> : 'not set'}</span></li>
              <li className={t.hasToken ? 'ok' : ''}><Icon name={t.hasToken ? 'check' : 'x'} size={14} /><span><b>Tunnel token</b> {t.hasToken ? 'saved in the Ark; it is never shown again' : 'not saved'}</span></li>
              <li className="share-target"><Icon name="key" size={14} /><span><b>On Cloudflare’s side</b> The tunnel’s hostname must point at <code data-own>{target}</code></span><button type="button" className="chip" onClick={() => void navigator.clipboard?.writeText(target).then(() => useHub.getState().toast('Copied.'), () => {})}>copy</button></li>
            </ul>
            {owner && (
              <form className="share-own" onSubmit={submit}>
                <label><span>Your hostname</span><input value={host} onChange={(e) => setHost(e.target.value)} placeholder="share.example.net" autoComplete="off" spellCheck={false} /></label>
                <label><span>Tunnel token</span><input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={t.hasToken ? 'saved' : 'the token, or Cloudflare’s whole install command'} autoComplete="off" /></label>
                <div className="share-own-acts">
                  <button className="primary" disabled={busy || (host.trim() === t.host && !token.trim())}>{busy ? 'Saving…' : 'Save'}</button>
                  {t.hasToken && <button type="button" className="ghost" disabled={busy} onClick={() => void put({ token: '' }, 'The token is forgotten. Links use the free addresses again.')}>Forget the token</button>}
                  {t.host && <button type="button" className="ghost" disabled={busy} onClick={() => void put({ host: '' }, 'The hostname is cleared. Links use the free addresses again.')}>Clear the hostname</button>}
                </div>
                {wrong && <p className="share-wrong" role="alert">{wrong}</p>}
                <small className="dim">The token is on the tunnel’s page in Cloudflare Zero Trust, under Networks, Tunnels. A link that is already open keeps the address it has.</small>
              </form>
            )}
          </>
        )}
        {usual.length > 0 && <div className="set-group backup-set">{usual.map((s) => <Control key={s.key} s={s} owner={owner} save={save} />)}</div>}
        {rare.length > 0 && (
          <details className="share-adv">
            <summary>Advanced<small>the port and where the cloudflared program is; neither is where the token goes</small></summary>
            <div className="set-group">{rare.map((s) => <Control key={s.key} s={s} owner={owner} save={save} />)}</div>
          </details>
        )}
      </div>
    </>
  )
}

function Backups() {
  const { groups, save } = useSettings()
  const tick = useHub((s) => s.tick.backup ?? 0)
  const [list, setList] = useState<Backup[] | null>(null)
  const [fail, setFail] = useState('')
  const [names, setNames] = useState<ArkName[]>([])
  const [busy, setBusy] = useState(false)
  const [pass, setPass] = useState<string | null>(null)
  const load = () => { api.backups().then((l) => { setList(l); setFail('') }).catch((e) => { setList([]); setFail(e instanceof Error ? e.message : String(e)) }); api.ark().then(setNames).catch(() => {}) }
  useEffect(load, [tick])
  if (!list || !groups) return null
  const rows = groups.flatMap((g) => g.settings).filter((s) => s.key.startsWith('backup.'))
  const mirror = String(rows.find((s) => s.key === 'backup.mirrorDir')?.value ?? '').trim()
  const sealed = names.some((n) => n.scope === 'backup' && n.name === 'passphrase')
  const last = list[0]
  const stale = last ? Date.now() - Date.parse(last.when) > 36 * 3600_000 : true
  const now = async () => { setBusy(true); const r = await attempt(() => api.backupNow(), 'A backup was written.'); setBusy(false); if (r) load() }
  const seal = async (e: React.FormEvent) => { e.preventDefault(); if (pass && await attempt(() => api.setSecret('backup', 'passphrase', pass), 'The passphrase is sealed in the Ark. Copies made from now on are encrypted with it.')) { setPass(null); load() } }
  return (
    <>
      <h2 className="rule"><span>Backups</span></h2>
      <div className="plaque backups">
        <div className="backup-now">
          <div>
            <b className={stale ? 'red' : 'gilt'}>{last ? `Last backup ${since(last.when)}` : fail ? 'This hub did not say what it has backed up' : 'No backup has been written yet'}</b>
            <p className="dim">{fail || 'A backup is one file holding the database, every note with its history, every artifact, uploads and plugin data. The Vigil writes one each night; you can write one now.'}</p>
          </div>
          <button className="primary" disabled={busy} onClick={() => void now()}>{busy ? 'Writing…' : 'Back up now'}</button>
        </div>
        <ul className="backup-where">
          <li className={mirror ? 'ok' : 'warn'}><Icon name={mirror ? 'check' : 'x'} size={14} />{mirror ? <span>A copy of each backup also goes to <code>{mirror}</code>.</span> : <span><b>Backups live only on this machine's disk.</b> Set a second folder, on another disk if you can, and each backup is copied there and checked.</span>}</li>
          <li className={sealed ? 'ok' : mirror ? 'warn' : ''}><Icon name={sealed ? 'check' : 'key'} size={14} />{sealed ? <span>Copies are encrypted with a passphrase the Ark keeps. Without it they cannot be opened, so keep it somewhere outside this machine too.</span> : <span>{mirror ? 'Copies in the second folder are not encrypted. Seal a passphrase and they will be.' : 'With a passphrase sealed, the copies in a second folder are encrypted.'}</span>}
            {pass === null ? <button className="chip" onClick={() => setPass('')}>{sealed ? 'replace the passphrase' : 'seal a passphrase'}</button> : (
              <form className="row-form" onSubmit={seal}><input type="password" autoFocus autoComplete="new-password" placeholder="A long passphrase you will not lose" aria-label="Backup passphrase" value={pass} onChange={(e) => setPass(e.target.value)} minLength={8} required /><button className="primary">Seal it</button><button type="button" className="ghost" onClick={() => setPass(null)}>Never mind</button><small className="dim">It can be replaced here but never read back. Older copies stay under the passphrase they were made with.</small></form>
            )}</li>
        </ul>
        {rows.length > 0 && <div className="set-group backup-set">{rows.map((s) => <Control key={s.key} s={s} owner save={save} />)}</div>}
      </div>
      <h2 className="rule"><span>What is kept</span><small>{list.length ? `${list.length} on this machine, newest first` : ''}</small></h2>
      <div className="plaque tokens">
        <ul className="rows">{list.map((b) => (
          <li key={b.name} className="row"><Icon name="seal" size={16} className={b.mirrored ? 'gilt' : ''} /><div><b>{new Date(b.when).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b><small>{bytes(b.size)} · {b.mirrored ? (b.encrypted ? 'copied to the second folder, encrypted' : 'copied to the second folder') : 'on this machine only'} · {b.name}</small></div>
            <a className="ghost" href={`/api/backups/${encodeURIComponent(b.name)}`} download={b.name}>Download</a></li>
        ))}</ul>
        {!list.length && !fail && <p className="dim">Nothing yet. Press Back up now, or wait for tonight.</p>}
        <p className="dim backup-restore">To bring a hub back from one of these, run <code>node scripts/restore.mjs</code> from Miracle's folder against the file. It checks the copy, opens it with the passphrase if it has one, and unpacks into an empty folder.</p>
      </div>
    </>
  )
}

function About({ owner }: { owner: boolean }) {
  const [v, setV] = useState<VersionInfo | null>(null)
  const [towers, setTowers] = useState<Watchtower[]>([])
  useEffect(() => { api.version().then(setV).catch(() => {}); api.watchtowers().then(setTowers).catch(() => {}) }, [])
  if (!v) return null
  const facts: [string, string][] = [['Version', v.version], ['Commit', v.commit ? `${v.commit}${v.committedAt ? `, ${since(v.committedAt)}` : ''}` : 'not a git checkout'], ['Awake since', new Date(v.startedAt).toLocaleString()], ['Runs on', `${v.platform}, Node ${v.node.replace(/^v/, '')}`]]
  if (v.dataDir) facts.push(['Keeps its data in', v.dataDir])
  return (
    <>
      <h2 className="rule"><span>This hub</span></h2>
      <dl className="plaque set-facts">{facts.map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val}</dd></div>)}</dl>
      {owner && (
        <div className="set-about-shortcut">
          <a className="svc-shortcut-link" {...linkProps('/settings/service')}>Manage service &amp; updates →</a>
        </div>
      )}
      {towers.length > 0 && <>
        <h2 className="rule"><span>Watchtowers</span></h2>
        <div className="plaque set-group">{towers.map((t) => <div key={t.id} className="set-row"><div className="set-text"><label>{t.label}</label>{t.detail && <p>{t.detail}</p>}</div><div className="set-control"><span className={`state st-${t.status === 'ok' ? 'done' : t.status === 'down' ? 'failed' : 'blocked'}`}>{t.value ?? t.status}</span></div></div>)}</div>
      </>}
      <h2 className="rule"><span>What changed</span></h2>
      <div className="plaque set-changelog">{v.changelog ? <Md src={v.changelog.replace(/^# .*\n+(?:(?!## ).*\n)*/, '')} /> : <p className="dim">No changelog came with this build.</p>}</div>
    </>
  )
}
