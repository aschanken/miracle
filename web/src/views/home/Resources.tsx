// What the project keeps at hand: addresses, commands, places on disk and facts. What the repository itself offers is
// listed beside it and joins only when it is kept.
import { useMemo, useState } from 'react'
import { api, type ProjectDetail, type Resource, type ResourceKind } from '../../api'
import { Empty } from '../../shell'
import { Icon } from '../../sigils'
import { attempt } from '../../store'
import { Hand, KIND_ICON, Menu } from './bits'
import { useResources } from './data'

const KINDS: [ResourceKind, string, string][] = [['command', 'Commands', 'press one to copy it'], ['link', 'Links', ''], ['path', 'Places', 'on the hub’s machine'], ['note', 'Good to know', '']]
/** What a value looks like, said back while it is typed so nobody has to choose from a list. */
export function guessKind(v: string): ResourceKind {
  const t = v.trim()
  if (/^https?:\/\/\S+$/i.test(t) || /^(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t) && /\.(com|net|org|io|dev|app|sh|ai|co|us|me|gov|edu)(\/|$|:)/i.test(t)) return 'link'
  if (/^(~|\/)[^\s]*$/.test(t)) return 'path'
  if (/^(\$\s+|sudo |npm |npx |pnpm |yarn |bun |node |git |gh |docker |systemctl |journalctl |ssh |scp |rsync |curl |make\b|just\b|cargo |go |python3? |pip |uv |poetry |pytest\b|tsx |deno |kubectl |psql |sqlite3 |tmux |cd |\.\/|bash |sh )/.test(t)) return 'command'
  return 'note'
}
const KIND_WORD: Record<ResourceKind, string> = { link: 'a link', command: 'a command', path: 'a place', note: 'a fact' }

export function AddResource({ id, again, group }: { id: string; again: () => Promise<void>; group?: string }) {
  const [value, setValue] = useState(''), [label, setLabel] = useState(''), [kind, setKind] = useState<ResourceKind | null>(null)
  const [busy, setBusy] = useState(false)
  const k = kind ?? guessKind(value)
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!value.trim() || busy) return
    setBusy(true)
    const v = k === 'link' && !/^https?:\/\//i.test(value.trim()) ? `https://${value.trim()}` : k === 'command' ? value.trim().replace(/^\$\s+/, '') : value.trim()
    if (await attempt(() => api.addResource(id, { value: v, kind: k, ...(label.trim() ? { label: label.trim() } : {}), ...(group ? { group } : {}) }))) { setValue(''); setLabel(''); setKind(null); await again() }
    setBusy(false)
  }
  return (
    <form className="hand-add plaque" onSubmit={add}>
      <Icon name={value.trim() ? KIND_ICON[k] : 'plus'} size={16} />
      <input value={value} aria-label="A link, a command, a folder or a fact" placeholder="Paste a link, a command, a folder, or write down a fact" onChange={(e) => setValue(e.target.value)} />
      {value.trim() && <>
        <input className="hand-label" value={label} aria-label="What to call it" placeholder="what to call it" onChange={(e) => setLabel(e.target.value)} />
        <Menu label={`Kept as ${KIND_WORD[k]}`} items={KINDS.map(([id2]) => ({ label: `Keep it as ${KIND_WORD[id2]}`, icon: KIND_ICON[id2], on: id2 === k, run: () => setKind(id2) }))}><span className="chip">{KIND_WORD[k]}</span></Menu>
        <button className="primary" disabled={busy}>Keep</button>
      </>}
    </form>
  )
}

export function ProjectResources({ p, can }: { p: ProjectDetail; can: boolean }) {
  const { view, again } = useResources(p.id)
  const [edit, setEdit] = useState<string | null>(null)
  const groups = useMemo(() => {
    const own = new Map<string, Resource[]>(), loose = new Map<ResourceKind, Resource[]>()
    for (const r of view?.kept ?? []) { if (r.group) own.set(r.group, [...(own.get(r.group) ?? []), r]); else loose.set(r.kind, [...(loose.get(r.kind) ?? []), r]) }
    return { own: [...own], loose }
  }, [view])
  if (!view) return <p className="dim pad">Opening…</p>
  const names = groups.own.map(([g]) => g)
  const line = (r: Resource) => edit === r.id ? <EditResource key={r.id} id={p.id} r={r} groups={names} done={() => { setEdit(null); void again() }} /> : (
    <Hand key={r.id} kind={r.kind} label={r.label} value={r.value} note={r.note} acts={can ? <Menu label={`What to do with ${r.label}`} items={[
      { label: 'Change it', icon: 'edit', run: () => setEdit(r.id) },
      ...names.filter((g) => g !== r.group).slice(0, 5).map((g) => ({ label: `Move to ${g}`, icon: 'next', run: () => void attempt(() => api.patchResource(p.id, r.id, { group: g })).then(() => again()) })),
      { label: 'Remove it', icon: 'x', run: () => void attempt(() => api.removeResource(p.id, r.id), 'Removed.').then(() => again()) },
    ]} /> : undefined} />
  )
  return (
    <section className="hands-page">
      <div className="hb-lede"><p>Everything you reach for when you work on <span data-own>{p.name}</span>. It is kept in <code>.project/resources.yaml</code>. Passwords and keys belong in the Ark.</p></div>
      {can && <AddResource id={p.id} again={again} />}
      <div className="hands-cols">
        {KINDS.map(([k, title, hint]) => groups.loose.get(k)?.length ? <section key={k}><h2 className="rule"><span>{title}</span>{hint && <small>{hint}</small>}</h2><ul className="hands plaque">{groups.loose.get(k)!.map(line)}</ul></section> : null)}
        {groups.own.map(([g, list]) => <section key={g}><h2 className="rule"><span data-own>{g}</span></h2><ul className="hands plaque">{list.map(line)}</ul></section>)}
      </div>
      {!view.kept.length && !view.found.length && <Empty title="Nothing is kept here yet." script="at hand">The production address, the command that starts it, the folder with the designs, the name of the server: put them here once and stop looking for them.</Empty>}
      {view.found.length > 0 && <section className="hands-found"><h2 className="rule"><span>In the repository</span><small>read out of it each time; keep the ones you use</small></h2>
        <ul className="hands plaque">{view.found.map((r) => <Hand key={r.id} kind={r.kind} label={r.label} value={r.value} note={r.note} from={r.from} acts={can ? <button type="button" className="ghost small" onClick={() => void attempt(() => api.addResource(p.id, { value: r.value, label: r.label, kind: r.kind, ...(r.note ? { note: r.note } : {}) })).then(() => again())}>Keep</button> : undefined} />)}</ul></section>}
    </section>
  )
}

function EditResource({ id, r, groups, done }: { id: string; r: Resource; groups: string[]; done: () => void }) {
  const [b, setB] = useState({ label: r.label, value: r.value, note: r.note ?? '', group: r.group ?? '' })
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await attempt(() => api.patchResource(id, r.id, { label: b.label.trim(), value: b.value.trim(), note: b.note.trim() || null, group: b.group.trim() || null }))) done() }
  return (
    <li className="hand-edit"><form onSubmit={save} onKeyDown={(e) => { if (e.key === 'Escape') done() }}>
      <label><span>Called</span><input autoFocus value={b.label} onChange={(e) => setB({ ...b, label: e.target.value })} /></label>
      <label><span>{r.kind === 'link' ? 'Address' : r.kind === 'command' ? 'Command' : r.kind === 'path' ? 'Folder or file' : 'The fact'}</span><input value={b.value} onChange={(e) => setB({ ...b, value: e.target.value })} required /></label>
      <label><span>Note</span><input value={b.note} onChange={(e) => setB({ ...b, note: e.target.value })} /></label>
      <label><span>Group</span><input list={`g-${r.id}`} value={b.group} placeholder="Production, Design…" onChange={(e) => setB({ ...b, group: e.target.value })} /><datalist id={`g-${r.id}`}>{groups.map((g) => <option key={g} value={g} />)}</datalist></label>
      <div><button className="primary small">Save</button><button type="button" className="ghost small" onClick={done}>Cancel</button></div>
    </form></li>
  )
}
