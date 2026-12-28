// Bringing in code that already exists: pick from what is on the hub's machine, paste a path, or paste a git address.
// The same panel attaches a repository to a project that began without one.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type CodeCheckout, type Project } from '../../api'
import { cast } from '../../aether'
import { go, linkProps } from '../../router'
import { Icon } from '../../sigils'
import { ago, attempt, errText, useHub } from '../../store'
import { Over } from './bits'
import { plural, tilde } from './data'

const isUrl = (s: string) => /^(https?:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)/i.test(s.trim())
const isPath = (s: string) => /^(~|\/)/.test(s.trim())

export function BringCode({ attach, onClose }: { attach?: Project; onClose: (done?: boolean) => void }) {
  const [list, setList] = useState<CodeCheckout[] | null>(null)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [read, setRead] = useState(true), [apart, setApart] = useState(true), [others, setOthers] = useState(false)
  const [busy, setBusy] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const load = useCallback((fresh = false) => { setError(''); api.checkouts({ fresh }).then((l) => alive.current && setList(l)).catch((e) => { if (alive.current) { setList([]); setError(errText(e)) } }) }, [])
  useEffect(() => { load(); field.current?.focus() }, [load])
  const typed = text.trim(), url = isUrl(typed), path = !url && isPath(typed)
  const shown = useMemo(() => {
    const q = url || path ? '' : typed.toLowerCase()
    return (list ?? []).filter((c) => (!path || tilde(c.path).startsWith(tilde(typed)) || c.path.startsWith(typed)) && (!q || `${c.name} ${c.path} ${c.about ?? ''} ${c.remote ?? ''} ${c.languages.join(' ')}`.toLowerCase().includes(q)))
  }, [list, typed, url, path])
  const mine = shown.filter((c) => c.mine), foreign = shown.filter((c) => !c.mine)
  const flip = (c: CodeCheckout) => setPicked((s) => { if (attach) return new Set(s.has(c.path) ? [] : [c.path]); const n = new Set(s); if (n.has(c.path)) n.delete(c.path); else n.add(c.path); return n })
  const arrive = (made: Project[]) => {
    useHub.getState().refresh('projects', 'convs')
    if (!made.length) return
    onClose(true)
    if (made.length === 1) go(`/labors/${made[0].id}`)
    else { useHub.getState().toast(`${made.length} projects stand on the wall.${read ? ' They are read one after another.' : ''}`); go('/labors') }
  }
  const bring = async (paths: string[]) => {
    if (!paths.length || busy) return
    cast({ verb: 'summon' })
    if (attach) {
      setBusy('Attaching')
      const r = await attempt(() => api.attachCode(attach.id, { path: paths[0], inGit: !apart, read }), 'The repository is attached.')
      if (alive.current) setBusy('')
      if (r) { useHub.getState().refresh('projects'); onClose(true) }
      return
    }
    const made: Project[] = []
    for (const [i, x] of paths.entries()) {
      setBusy(paths.length > 1 ? `Bringing in ${i + 1} of ${paths.length}` : 'Bringing it in')
      const r = await attempt(() => api.adopt({ path: x, inGit: !apart, read }))
      if (r) { made.push(r); setPicked((s) => { const n = new Set(s); n.delete(x); return n }) }
    }
    if (alive.current) setBusy('')
    arrive(made)
  }
  const clone = async () => {
    if (busy) return
    setBusy('Cloning it')
    const j = await attempt(() => api.clone({ url: typed, inGit: !apart, read }))
    if (!j) { setBusy(''); return }
    const look = async (): Promise<void> => {
      if (!alive.current) return // it goes on in the hub; the wall shows it when it is there
      try {
        const s = await api.cloneJob(j.job)
        if (s.state === 'cloning') { window.setTimeout(() => void look(), 900); return }
        setBusy('')
        if (s.state === 'done' && s.project) arrive([s.project]); else setError(s.error ?? 'It could not be cloned.')
      } catch (e) { setBusy(''); setError(errText(e)) }
    }
    void look()
  }
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (url) { if (!attach) void clone() } else if (path && !picked.size) void bring([typed]); else if (picked.size) void bring([...picked]); else if (shown.length === 1 && !shown[0].project) void bring([shown[0].path]) }
  const n = picked.size
  const row = (c: CodeCheckout) => (
    <li key={c.path} className={`bc ${picked.has(c.path) ? 'on' : ''} ${c.project ? 'here' : ''}`}>
      <label>
        {c.project ? <Icon name="check" size={15} /> : <input type={attach ? 'radio' : 'checkbox'} name="bc" checked={picked.has(c.path)} onChange={() => flip(c)} />}
        <span className="bc-t"><b data-own>{c.name}</b><small className="bc-path" data-own>{tilde(c.path)}</small>{c.about && <span className="bc-about" data-own>{c.about}</span>}
          <span className="bc-facts">{c.branch && <span data-own>{c.branch}</span>}{c.lastCommit && <span title={c.lastCommit.subject}>{ago(c.lastCommit.at)}</span>}<span>{plural(c.files, 'file')}</span>{c.languages.length > 0 && <span data-own>{c.languages.slice(0, 3).join(', ')}</span>}{c.dirty > 0 && <span className="hot">{c.dirty} not committed</span>}{!c.remote && <span>no remote</span>}{c.clones.length > 0 && <span title={c.clones.map((x) => x.path).join('\n')}>{plural(c.clones.length, 'other copy', 'other copies')}</span>}{c.worktrees > 0 && <span>{plural(c.worktrees, 'worktree')}</span>}{!c.commits && <span>nothing committed</span>}</span></span>
      </label>
      {c.project && <a className="chip" {...linkProps('/labors/' + c.project)}>open it</a>}
    </li>
  )
  return (
    <Over><div className="veil bring-veil" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <form className="bring plaque" role="dialog" aria-label={attach ? `Attach a repository to ${attach.name}` : 'Bring in code you already have'} onSubmit={submit}>
        <header><div><h2>{attach ? <>Attach a repository to <span data-own>{attach.name}</span></> : 'Bring in code you already have'}</h2><p className="dim">{attach ? 'Its plan, notes and files move in beside the code.' : 'It stays where it is, and nothing in it is changed. The project becomes the place where you keep track of it.'}</p></div><button type="button" className="ghost icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => onClose()}><Icon name="x" size={16} /></button></header>
        <label className="bring-find"><Icon name={url ? 'download' : 'search'} size={16} /><input ref={field} value={text} placeholder={attach ? 'Find it, or paste its path' : 'Find it, paste its path, or paste a git address to clone'} aria-label="Find a repository, or paste a path or a git address" onChange={(e) => { setText(e.target.value); setError('') }} /></label>
        {error && <p className="bring-err" role="alert">{error}</p>}
        <div className="bring-list">
          {url ? <p className="dim pad">{attach ? 'Clone it first, then pick its folder here.' : <>Miracle clones it into the first folder it looks in, with this machine’s own sign-in, and then adds it.</>}</p>
            : list === null ? <p className="dim pad">Looking through this machine…</p>
            : <>
              {mine.length > 0 && <ul>{mine.map(row)}</ul>}
              {foreign.length > 0 && (typed && !path || others || !mine.length ? <><h4>Not your own work</h4><ul>{foreign.map(row)}</ul></> : <button type="button" className="ghost small" onClick={() => setOthers(true)}>and {plural(foreign.length, 'repository', 'repositories')} of other people</button>)}
              {!shown.length && <p className="dim pad">{path ? 'Press the button to add this folder.' : list.length ? 'None of the repositories here match.' : 'No repositories were found in the folders Miracle looks in. Paste the path of one, or choose the folders in Settings, under Scriptorium.'}</p>}
            </>}
        </div>
        <footer>
          <label className="w-tick" title="The model set for this hub reads it part by part and draws the map. You can also start it later."><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /> <span>Have it read and mapped now</span></label>
          <label className="w-tick" title="The map, the plan and the notes go into .project/ in the repository. This keeps that folder out of your commits."><input type="checkbox" checked={apart} onChange={(e) => setApart(e.target.checked)} /> <span>Keep Miracle’s papers out of its git history</span></label>
          <span className="spacer" />
          {!url && <button type="button" className="ghost icon-btn" aria-label="Look again" title="Look again" onClick={() => { setList(null); load(true) }}><Icon name="undo" size={15} /></button>}
          <button className="primary" disabled={!!busy || (url ? !!attach : !(n || path))}>{busy ? `${busy}…` : attach ? 'Attach it' : url ? 'Clone and bring in' : n > 1 ? `Bring in ${n}` : 'Bring it in'}</button>
        </footer>
      </form>
    </div></Over>
  )
}
