// Model sources: the servers Miracle asks for every model. Any OpenAI-compatible server (Ollama, LM Studio,
// llama.cpp, vLLM, OpenRouter, OpenAI…) or a Seraph. Listed, tested, keyed, changed and removed here; a new one is
// found on this machine by its usual port, or added by its address. Owners only.
import { useEffect, useRef, useState } from 'react'
import { api, type FoundSource, type SourceTest } from '../api'
import type { ChoirState, ModelSourceState } from '../../../shared/types'
import { attempt, errText, useHub } from '../store'

type Where = 'auto' | 'local' | 'cloud'
type Kind = 'openai' | 'seraph'
interface Draft { label: string; url: string; key: string; where: Where; kind: Kind; model: string }
const BLANK: Draft = { label: '', url: '', key: '', where: 'auto', kind: 'openai', model: '' }
/** Common places a person may want, so the address need not be remembered. */
const KNOWN: [string, string][] = [['OpenRouter', 'https://openrouter.ai/api/v1'], ['OpenAI', 'https://api.openai.com/v1'], ['Ollama', 'http://127.0.0.1:11434'], ['LM Studio', 'http://127.0.0.1:1234']]

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28)
/** A new source's short name: from what it is called, and never one that is already taken. */
function freshId(want: string, taken: string[]): string {
  const base = slug(want) || 'source'
  let id = base
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
  return id
}
const nameFromUrl = (url: string) => { try { return new URL(url).hostname.replace(/^(api|www)\./, '').split('.')[0] } catch { return '' } }
const onThisMachine = (url: string) => /^https?:\/\/(127\.|localhost\b|\[::1\])/i.test(url)
const whereWords = (s: Pick<ModelSourceState, 'where' | 'url'>) => s.where === 'cloud' ? 'cloud' : onThisMachine(s.url) ? 'this machine' : 'your network'
const count = (n: number) => `${n} ${n === 1 ? 'model' : 'models'}`

export function Sources({ choir, refresh }: { choir: ChoirState | null; refresh: () => Promise<void> }) {
  const sources = choir?.sources ?? []
  const [open, setOpen] = useState<{ id: string; what: 'key' | 'change' } | null>(null)
  const [key, setKey] = useState('')
  const [edit, setEdit] = useState<Draft>(BLANK)
  const [tests, setTests] = useState<Record<string, SourceTest | 'asking'>>({})
  const [armed, setArmed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<FoundSource[] | 'looking' | null>(null)
  const [lookErr, setLookErr] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const disarm = useRef(0)
  useEffect(() => () => window.clearTimeout(disarm.current), [])

  const test = async (id: string) => {
    setTests((t) => ({ ...t, [id]: 'asking' }))
    let r: SourceTest
    try { r = await api.testSource(id) } catch (e) { r = { ok: false, message: errText(e) } }
    setTests((t) => ({ ...t, [id]: r }))
    void refresh()
  }
  const look = async () => {
    setFound('looking'); setLookErr('')
    try { setFound((await api.detectSources()).found) } catch (e) { setFound(null); setLookErr(errText(e)) }
  }
  const add = async (d: Draft, said: string) => {
    const label = d.label.trim() || nameFromUrl(d.url) || 'Source'
    const id = freshId(label, sources.map((s) => s.id))
    setBusy(true)
    const r = await attempt(() => api.putSource(id, { kind: d.kind, label, url: d.url.trim(), where: d.where, ...(d.key.trim() ? { key: d.key.trim() } : {}) }), said)
    setBusy(false)
    if (r === undefined) return false
    await refresh()
    void test(id)
    return true
  }
  const addFound = async (f: FoundSource) => {
    if (await add({ ...BLANK, label: f.label, url: f.url, kind: f.kind }, `${f.label} is a model source now.`)) setFound((list) => Array.isArray(list) ? list.map((x) => x.url === f.url ? { ...x, added: true } : x) : list)
  }
  const keepKey = async (s: ModelSourceState) => {
    if (!key.trim()) return
    setBusy(true)
    const ok = await attempt(() => api.setSourceKey(s.id, key.trim()), 'The key is sealed in the Ark. It is never shown again.')
    setBusy(false)
    if (ok !== undefined) { setOpen(null); setKey(''); await refresh() }
  }
  const forgetKey = async (s: ModelSourceState) => {
    if (await attempt(() => api.setSourceKey(s.id, ''), `The key for ${s.label} is forgotten.`) !== undefined) { setOpen(null); await refresh() }
  }
  const change = async (s: ModelSourceState) => {
    setBusy(true)
    const ok = await attempt(() => api.putSource(s.id, { label: edit.label.trim() || s.label, url: edit.url.trim(), where: edit.where, ...(s.kind === 'openai' ? { model: edit.model.trim() } : {}) }), `${edit.label.trim() || s.label} was changed.`)
    setBusy(false)
    if (ok !== undefined) { setOpen(null); await refresh() }
  }
  const remove = async (s: ModelSourceState) => {
    if (armed !== s.id) {
      setArmed(s.id)
      window.clearTimeout(disarm.current)
      disarm.current = window.setTimeout(() => setArmed(null), 5000)
      return
    }
    setArmed(null)
    if (await attempt(() => api.dropSource(s.id), `${s.label} is no longer a model source.`) !== undefined) await refresh()
  }
  const startChange = (s: ModelSourceState) => {
    setEdit({ ...BLANK, label: s.label, url: s.url, where: s.whereSet ? s.where : 'auto', model: s.model ?? '' })
    setOpen(open?.id === s.id && open.what === 'change' ? null : { id: s.id, what: 'change' })
  }
  const startKey = (s: ModelSourceState) => { setKey(''); setOpen(open?.id === s.id && open.what === 'key' ? null : { id: s.id, what: 'key' }) }

  const none = choir !== null && sources.length === 0
  const whereField = (v: Where, set: (w: Where) => void, id: string) => (
    <label><span>Where it runs</span>
      <select id={id} value={v} onChange={(e) => set(e.target.value as Where)}>
        <option value="auto">Tell from the address</option>
        <option value="local">On this machine or network</option>
        <option value="cloud">In the cloud</option>
      </select>
    </label>
  )

  return (
    <div className={`plaque sources ${none ? 'none' : ''}`}>
      {none && (
        <div className="src-none">
          <h3>Miracle needs a model source</h3>
          <p>Nothing here can think until it has one. A model source is a program that runs models on this machine, such as Ollama or LM Studio, or a cloud service you have a key for. Start by looking on this machine.</p>
        </div>
      )}
      {sources.length > 0 && (
        <ul className="src-list">
          {sources.map((s, i) => {
            const t = tests[s.id]
            const models = (choir?.models ?? []).filter((m) => m.source === s.id)
            const strip = (id: string) => i === 0 ? id : id.slice(s.id.length + 1)
            return (
              <li key={s.id} className={`src ${s.reachable ? 'up' : 'down'}`}>
                <i aria-hidden />
                <div className="src-what">
                  <div className="src-name"><b data-own>{s.label}</b><span className="src-tag">{whereWords(s)}</span>{s.kind === 'seraph' && <span className="src-tag">Seraph</span>}{i === 0 && sources.length > 1 && <span className="src-tag first" title="A model chosen below with no source in its name belongs to this one.">asked first</span>}</div>
                  <code data-own>{s.url}</code>
                  <small>
                    <span className={s.reachable ? 'ok' : 'bad'}>{s.reachable ? `Answering, ${count(s.models)}` : s.error || 'Not answering'}</span>
                    <span>{s.key ? (s.kind === 'seraph' ? 'a token is kept' : 'a key is kept') : s.kind === 'seraph' ? 'no token' : 'no key'}</span>
                    {s.model && <span>uses <span data-own>{s.model}</span> unless told otherwise</span>}
                    {s.fromEnv && <span>set where the hub starts, not here</span>}
                  </small>
                </div>
                <span className="key-acts">
                  <button className="ghost" disabled={t === 'asking'} onClick={() => void test(s.id)}>{t === 'asking' ? 'Asking…' : 'Test'}</button>
                  {!s.fromEnv && <button className="ghost" aria-expanded={open?.id === s.id && open.what === 'key'} onClick={() => startKey(s)}>{s.key ? 'Replace key' : 'Set a key'}</button>}
                  {!s.fromEnv && <button className="ghost" aria-expanded={open?.id === s.id && open.what === 'change'} onClick={() => startChange(s)}>Change</button>}
                  {!s.fromEnv && <button className={`ghost ${armed === s.id ? 'red' : ''}`} onClick={() => void remove(s)}>{armed === s.id ? 'Yes, remove it' : 'Remove'}</button>}
                </span>
                {t && t !== 'asking' && (
                  <p className={`src-reply ${t.ok ? '' : 'bad'}`} role="status">
                    {t.ok
                      ? <><q data-own>{(t.reply ?? '').trim() || 'It answered with nothing.'}</q><span>{t.model ? <><span data-own>{t.model}</span> answered</> : 'It answered'}</span></>
                      : <><b>It did not answer.</b> <span data-own>{t.message ?? 'No reason was given.'}</span></>}
                    <button className="ghost" aria-label="Put the test result away" onClick={() => setTests(({ [s.id]: _gone, ...rest }) => rest)}>×</button>
                  </p>
                )}
                {open?.id === s.id && open.what === 'key' && (
                  <form className="src-form" onSubmit={(e) => { e.preventDefault(); void keepKey(s) }}>
                    <label className="wide"><span>{s.key ? 'The new key' : 'Key'}</span><input autoFocus type="password" autoComplete="off" value={key} placeholder="paste it here" onChange={(e) => setKey(e.target.value)} /></label>
                    <div className="src-form-acts">
                      <button className="primary" disabled={busy || !key.trim()}>Keep it</button>
                      {s.key && <button type="button" onClick={() => void forgetKey(s)}>Forget the key</button>}
                      <button type="button" className="ghost" onClick={() => setOpen(null)}>Cancel</button>
                      <small>A key can be set or replaced, never read back.</small>
                    </div>
                  </form>
                )}
                {open?.id === s.id && open.what === 'change' && (
                  <form className="src-form" onSubmit={(e) => { e.preventDefault(); void change(s) }}>
                    <label><span>Name</span><input value={edit.label} maxLength={60} onChange={(e) => setEdit({ ...edit, label: e.target.value })} required /></label>
                    <label><span>Address</span><input className="mono" value={edit.url} autoCapitalize="none" spellCheck={false} onChange={(e) => setEdit({ ...edit, url: e.target.value })} required /></label>
                    {whereField(edit.where, (where) => setEdit({ ...edit, where }), `where-${s.id}`)}
                    {s.kind === 'openai' && (
                      <label><span>Model it uses unless told otherwise</span>
                        {models.length > 0
                          ? <select className="mono" value={edit.model} onChange={(e) => setEdit({ ...edit, model: e.target.value })}>
                              <option value="">The first it lists</option>
                              {models.map((m) => <option key={m.id} value={strip(m.id)}>{strip(m.id)}</option>)}
                              {edit.model && !models.some((m) => strip(m.id) === edit.model) && <option value={edit.model}>{edit.model}</option>}
                            </select>
                          : <input className="mono" value={edit.model} autoCapitalize="none" spellCheck={false} placeholder="the model's name" onChange={(e) => setEdit({ ...edit, model: e.target.value })} />}
                      </label>
                    )}
                    <div className="src-form-acts">
                      <button className="primary" disabled={busy || !edit.url.trim()}>Save changes</button>
                      <button type="button" className="ghost" onClick={() => setOpen(null)}>Cancel</button>
                    </div>
                  </form>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <div className="src-add">
        {sources.length > 0 && <h3>Add a source</h3>}
        <div className="src-add-acts">
          <button className={none ? 'primary' : ''} disabled={found === 'looking'} onClick={() => void look()}>{found === 'looking' ? 'Looking…' : 'Look on this machine'}</button>
          <button aria-expanded={!!draft} onClick={() => setDraft(draft ? null : BLANK)}>Add by address</button>
          <small>Looking tries the usual ports of Ollama, LM Studio, llama.cpp, vLLM and Seraph on the hub's own computer.</small>
        </div>
        {lookErr && <p className="src-reply bad" role="alert"><b>Could not look.</b> <span data-own>{lookErr}</span></p>}
        {Array.isArray(found) && (found.length === 0
          ? <p className="src-nothing">Nothing answered on the usual ports. If a model server is running on another port, or on another computer, add it by its address.</p>
          : <ul className="src-found">{found.map((f) => (
              <li key={f.url}>
                <div><b data-own>{f.label}</b><code data-own>{f.url}</code><small>{f.kind === 'seraph' ? 'a Seraph' : f.models.length ? <>{count(f.models.length)}: <span data-own>{f.models.slice(0, 3).join(', ')}{f.models.length > 3 ? '…' : ''}</span></> : 'it lists no models yet'}</small></div>
                {f.added ? <span className="src-tag">already here</span> : <button className="primary" disabled={busy} onClick={() => void addFound(f)}>Add {f.label}</button>}
              </li>
            ))}</ul>)}
        {draft && (
          <form className="src-form" onSubmit={async (e) => { e.preventDefault(); if (await add(draft, `${draft.label.trim() || nameFromUrl(draft.url) || 'The source'} is a model source now.`)) setDraft(null) }}>
            <div className="src-known wide"><small>Fill in for</small>{KNOWN.map(([label, url]) => <button key={label} type="button" className={`chip ${draft.url === url ? 'lit' : ''}`} onClick={() => setDraft({ ...draft, label, url })}>{label}</button>)}</div>
            <label><span>Name</span><input value={draft.label} maxLength={60} placeholder="what you call it" onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></label>
            <label><span>Address</span><input autoFocus className="mono" value={draft.url} autoCapitalize="none" spellCheck={false} placeholder="http://127.0.0.1:11434" onChange={(e) => setDraft({ ...draft, url: e.target.value })} required pattern="https?://.+" title="An address that starts with http:// or https://" /></label>
            <label><span>Key, if it wants one</span><input type="password" autoComplete="off" value={draft.key} placeholder="leave empty for a local server" onChange={(e) => setDraft({ ...draft, key: e.target.value })} /></label>
            {whereField(draft.where, (where) => setDraft({ ...draft, where }), 'where-new')}
            <label><span>What it speaks</span>
              <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })}>
                <option value="openai">OpenAI-style (most servers)</option>
                <option value="seraph">Seraph</option>
              </select>
            </label>
            <div className="src-form-acts">
              <button className="primary" disabled={busy || !draft.url.trim()}>Add this source</button>
              <button type="button" className="ghost" onClick={() => setDraft(null)}>Cancel</button>
              <small>Calls to a cloud source cost money and count toward the daily limit below. A local one is free.</small>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
