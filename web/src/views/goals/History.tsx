// A project's history, for someone who does not want to think about version control: what happened, in order, and
// Undo. Before anything is undone it says what would come out with it. Whether the project is on GitHub, and putting
// it there, sit beside the list.
import { useCallback, useEffect, useState } from 'react'
import { api, type Change, type GithubState, type ProjectHistory, type PublishLook, type UndoLook } from '../../api'
import { tick } from '../../phone'
import { setQuery, useQuery } from '../../router'
import { Icon } from '../../sigils'
import { attempt, errText, isHubOwner, since, useHub } from '../../store'
import { Over } from '../home/bits'
import { foldPapers } from '../../goals/logic'
import { Weave } from './TaskPanel'
import './goals.css'

const KIND: Record<Change['kind'], { icon: string; word: string }> = {
  kept: { icon: 'check', word: 'Finished work you kept' }, yours: { icon: 'hand', word: 'Files you changed yourself' }, papers: { icon: 'textline', word: 'The plan and notes: kept by themselves, not undone here' }, undo: { icon: 'undo', word: 'A change taken back out' }, other: { icon: 'dots', word: 'Something else' },
}
const dayOf = (iso: string) => { const d = new Date(iso), t = new Date(); const days = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000); return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' }) }
const whole = (h: ProjectHistory): ProjectHistory => ({ ...h, changes: Array.isArray(h?.changes) ? h.changes.filter((c) => c && typeof c.id === 'string') : [], unsaved: h?.unsaved ?? 0, more: !!h?.more, github: h?.github && typeof h.github === 'object' ? h.github : { state: 'none', behind: 0 } })

export function ProjectHistoryRoom({ project, name }: { project: string; name: string }) {
  const owner = isHubOwner(useHub((s) => s.me))
  const tickN = useHub((s) => (s.tick.history ?? 0) + (s.tick.goal ?? 0) + (s.tick.errand ?? 0))
  const [h, setH] = useState<ProjectHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [older, setOlder] = useState<Change[]>([])
  const [saving, setSaving] = useState(false)
  const load = useCallback(() => api.history(project, { limit: 40 }).then((x) => { setH(whole(x)); setError(null) }).catch((e) => setError(errText(e))), [project])
  useEffect(() => { void load() }, [load, tickN])
  const waiting = h?.github.state === 'waiting'
  useEffect(() => { if (!waiting) return; const t = setInterval(() => void load(), 5000); return () => clearInterval(t) }, [waiting, load])
  const undo = useQuery('undo')
  if (error && !h) return <div className="empty"><h3>The history could not be read.</h3><p data-own>{error}</p><div className="acts"><button className="primary" onClick={() => void load()}>Try again</button></div></div>
  if (!h) return <div className="gy" aria-busy="true" />
  const all = [...h.changes, ...older.filter((c) => !h.changes.some((x) => x.id === c.id))]
  const days: [string, Change[]][] = []
  for (const c of all) { const d = dayOf(c.at); if (days.at(-1)?.[0] === d) days.at(-1)![1].push(c); else days.push([d, [c]]) }
  const save = async () => { setSaving(true); const x = await attempt(() => api.saveHistory(project), 'Your changes are in the history.'); setSaving(false); if (x) { setH(whole(x)); setOlder([]) } }
  const more = async () => { const last = all.at(-1); if (!last) return; const x = await attempt(() => api.history(project, { before: last.id, limit: 40 })); if (x) { const w = whole(x); setOlder((o) => [...o, ...w.changes]); setH((cur) => (cur ? { ...cur, more: w.more } : cur)) } }
  const onGithub = h.github.state !== 'none'
  return (
    <div className="gy">
      <div className="gy-main">
        <p className="gy-lead">Everything that changed in <span data-own>{name}</span>, newest first. Finished work and your own changes can be taken back out, and brought back again.</p>
        {h.unsaved > 0 && <p className="gy-unsaved"><Icon name="hand" size={15} /> <span><b>{h.unsaved} {h.unsaved === 1 ? 'file' : 'files'} you changed by hand</b> {h.unsaved === 1 ? 'is' : 'are'} not in the history yet. Keeping finished work leaves {h.unsaved === 1 ? 'it as it is, unless the work changes the same file' : 'them as they are, unless the work changes the same files'}.{owner && <> <button type="button" className="ghost" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : `Save ${h.unsaved === 1 ? 'it' : 'them'} now`}</button></>}</span></p>}
        {!all.length && <div className="empty"><h3>Nothing has happened yet.</h3><p>Finished work you keep, files you change and the plan itself will each leave a line here.</p></div>}
        {days.map(([day, list]) => (
          <section key={day} className="gy-day">
            <h3>{day}</h3>
            <ol>
              {foldPapers(list).map((r) => ('papers' in r ? <Papers key={r.papers[0].id} list={r.papers} onGithub={onGithub} /> : <Row key={r.one.id} c={r.one} onGithub={onGithub} owner={owner} />))}
            </ol>
          </section>
        ))}
        {h.more && <p><button type="button" className="ghost" onClick={() => void more()}>Show earlier changes</button></p>}
      </div>
      <aside className="gy-side">
        <Github project={project} name={name} g={h.github} owner={owner} onChange={(g) => setH((cur) => (cur ? { ...cur, github: g } : cur))} />
        <section className="gy-key">
          <h4>What the marks mean</h4>
          <ul>{(Object.keys(KIND) as Change['kind'][]).map((k) => <li key={k} className={`k-${k}`}><span className="gy-mark"><Icon name={KIND[k].icon} size={12} /></span>{KIND[k].word}</li>)}</ul>
        </section>
      </aside>
      {undo && <UndoDialog project={project} change={undo} title={all.find((c) => c.id === undo)?.title} back={all.find((c) => c.id === undo)?.kind === 'undo'} onClose={() => setQuery('undo', null, true)} onDone={(x) => { setH(whole(x)); setOlder([]) }} />}
    </div>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
function Row({ c, onGithub, owner }: { c: Change; onGithub: boolean; owner: boolean }) {
  const k = KIND[c.kind] ?? KIND.other
  return (
    <li className={`gy-row k-${c.kind} ${c.undoneBy ? 'undone' : ''}`}>
      <span className="gy-mark" title={k.word} aria-label={k.word}><Icon name={k.icon} size={14} /></span>
      <div className="gy-what">
        <b data-own>{c.title}</b>
        <small>
          <time>{clock(c.at)}</time>
          <span>{c.files} {c.files === 1 ? 'file' : 'files'}</span>
          {(c.added > 0 || c.removed > 0) && <span className="gy-lines" title={`${c.added} lines added, ${c.removed} removed`}><i className="add">+{c.added}</i> <i className="rem">−{c.removed}</i></span>}
          {c.undoneBy && <span className="gy-out">taken back out</span>}
          {onGithub && (c.sent ? <span className="gy-sent" title="It is on GitHub"><Icon name="cloud" size={12} /> on GitHub</span> : <span className="gy-notsent" title="It is only on this machine so far">not on GitHub yet</span>)}
        </small>
      </div>
      {owner && c.canUndo && <button type="button" className="gy-undo" onClick={() => setQuery('undo', c.id)}><Icon name="undo" size={13} /> {c.kind === 'undo' ? 'Bring it back' : 'Undo'}</button>}
    </li>
  )
}
/** The plan, notes and lists, written down as the work went: one quiet line, opened to see each. */
function Papers({ list, onGithub }: { list: Change[]; onGithub: boolean }) {
  const files = list.reduce((n, c) => n + c.files, 0), unsent = onGithub && list.some((c) => c.sent === false)
  return (
    <li className="gy-papers">
      <details>
        <summary><span className="gy-dot" aria-hidden /><span>{list.length === 1 ? 'The plan and notes were updated' : `The plan and notes were updated ${list.length} times`}</span><small>{clock(list[list.length - 1].at)}{list.length > 1 ? ` to ${clock(list[0].at)}` : ''} · {files} {files === 1 ? 'file' : 'files'}{unsent ? ' · not all on GitHub yet' : ''}</small></summary>
        <ul>{list.map((c) => <li key={c.id}><time>{clock(c.at)}</time><span data-own>{c.title}</span><small>{c.files} {c.files === 1 ? 'file' : 'files'}</small></li>)}</ul>
      </details>
    </li>
  )
}

function Github({ project, name, g, owner, onChange }: { project: string; name: string; g: GithubState; owner: boolean; onChange: (g: GithubState) => void }) {
  const [making, setMaking] = useState(false)
  const [repo, setRepo] = useState(project)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const make = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); tick(14); const r = await attempt(() => api.makeGithub(project, { name: repo.trim() || undefined, public: open })); setBusy(false); if (r) { onChange(r); setMaking(false) } }
  const [publishing, setPublishing] = useState(false)
  const workshop = async () => { setBusy(true); tick(14); const r = await attempt(() => api.makeWorkshop(project)); setBusy(false); if (r) onChange(r) }
  const direct = async (on: boolean) => { setBusy(true); const r = await attempt(() => api.sendDirect(project, on)); setBusy(false); if (r) onChange(r) }
  const send = async () => { setBusy(true); onChange({ ...g, state: 'waiting', why: undefined }); const r = await attempt(() => api.sendGithub(project)); setBusy(false); if (r) onChange(r) }
  return (
    <section className={`gy-hub plaque s-${g.state}`}>
      <h3><Icon name="cloud" size={17} /> GitHub</h3>
      {g.state === 'none' ? (
        <>
          <p>This project is kept on this computer only. It has its full history here, and that is enough to undo anything.</p>
          {owner && g.canMake !== false && !making && <button type="button" onClick={() => setMaking(true)}>Put it on GitHub too</button>}
          {owner && g.canMake === false && <p className="dim">This computer is not signed in to GitHub, so a place for it cannot be made from here.</p>}
          {making && (
            <form className="gy-make" onSubmit={make}>
              <label>Its name there<input value={repo} autoFocus onChange={(e) => setRepo(e.target.value)} aria-describedby="gy-make-note" /></label>
              <label className="gy-check"><input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} /> <span>I’ll publish it for others one day</span></label>
              <small id="gy-make-note">{open ? `The work goes to a private workshop, ${(repo.trim() || project).replace(/-workshop$/i, '')}-workshop. A public ${(repo.trim() || project).replace(/-workshop$/i, '')} is made only when you publish a release, and gets nothing else.` : 'It will be private: only you can see it.'} Photos, videos and very large files stay on this computer.</small>
              <div className="tp-acts"><button className="primary" disabled={busy}>{busy ? 'Making it…' : `Put ${name} on GitHub`}</button><button type="button" className="ghost" onClick={() => setMaking(false)}>Not now</button></div>
            </form>
          )}
        </>
      ) : (
        <>
          {g.repo && <p className="gy-repo">{g.url ? <a href={g.url} target="_blank" rel="noreferrer noopener" data-own>{g.repo}</a> : <span data-own>{g.repo}</span>} <span className="chip">{g.private === false ? 'anyone may see it' : 'private'}</span></p>}
          {g.state === 'public' && (
            <div className="gy-public">
              <p data-own>{g.why ?? `${g.repo} is public, so kept work is held back.`}</p>
              <p className="dim">A private workshop gets every change, as now. {g.repo} then gets one clean copy for each release you publish, and nothing in between.</p>
              {owner && <div className="tp-acts"><button type="button" className="primary" disabled={busy} onClick={() => void workshop()}>{busy ? 'Making it…' : 'Make a private workshop'}</button><button type="button" className="ghost" disabled={busy} onClick={() => void direct(true)}>Send everything there anyway</button></div>}
            </div>
          )}
          {g.state === 'sent' && <p className="gy-ok"><Icon name="check" size={14} /> Everything is there.{g.lastSentAt && <small> Last sent {since(g.lastSentAt)}.</small>}</p>}
          {g.state === 'waiting' && <div className="gy-wait"><Weave><b>{g.behind > 0 ? `${g.behind} ${g.behind === 1 ? 'change is' : 'changes are'} not there yet` : 'Sending'}</b></Weave><p data-own>{g.why ?? 'It is being sent, and is tried again by itself if that fails.'}</p></div>}
          {g.state === 'stuck' && <div className="gl-trouble"><Icon name="x" size={15} /><div><b>{g.behind > 0 ? `${g.behind} ${g.behind === 1 ? 'change' : 'changes'} could not be sent` : 'It could not be sent'}</b><p data-own>{g.why ?? 'GitHub refused it.'}</p></div></div>}
          {owner && g.state !== 'sent' && g.state !== 'public' && <button type="button" disabled={busy} onClick={() => void send()}>Try now</button>}
          {g.direct && <p className="dim">Every kept change goes straight to this public repository.{owner && <> <button type="button" className="gy-link" disabled={busy} onClick={() => void direct(false)}>Hold it back again</button></>}</p>}
          {g.state !== 'public' && <small className="dim">Kept work is sent there by itself. Nothing on this computer depends on it.</small>}
          {owner && g.private !== false && g.state !== 'public' && (
            <div className="gy-releases">
              <h4><Icon name="cloud" size={14} /> Releases</h4>
              <p>{g.storefront ? <>{g.storefront.made ? 'Published at' : 'Will be published at'} <a href={g.storefront.url} target="_blank" rel="noreferrer noopener" data-own>{g.storefront.repo}</a>{g.storefront.made ? '' : ', made with the first release'}.</> : 'Not published. A release copies the project, minus what you keep private, to a public repository.'}</p>
              <button type="button" onClick={() => setPublishing(true)}>Publish a release…</button>
            </div>
          )}
        </>
      )}
      {publishing && <PublishDialog project={project} name={name} onClose={() => setPublishing(false)} onDone={() => void attempt(() => api.history(project, { limit: 1 })).then((x) => x && onChange(x.github))} />}
    </section>
  )
}

/** The playbook's release: look at exactly what would become public, then type the version to send it. */
function PublishDialog({ project, name, onClose, onDone }: { project: string; name: string; onClose: () => void; onDone: () => void }) {
  const [look, setLook] = useState<PublishLook | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState('')
  const [notes, setNotes] = useState('')
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState(false)
  const see = useCallback(async (v?: string) => {
    setBusy(true); setError(null)
    try { const l = await api.publishLook(project, v); setLook(l); setVersion(l.version); setNotes((n) => n || l.notes) } catch (e) { setError(errText(e)) }
    setBusy(false)
  }, [project])
  useEffect(() => { void see() }, [see])
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }; window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc) }, [onClose, busy])
  const ready = !!look && !look.missing.length && !look.hits.length && look.version === version
  const go = async () => {
    if (!look) return
    setBusy(true); tick(18)
    try { const r = await api.publish(project, { version, sha: look.sha, confirm: typed.trim(), notes }); useHub.getState().toast(`Published ${r.version} to ${r.storefront}.`); onDone(); onClose() } catch (e) { setError(errText(e)); setBusy(false) }
  }
  const getReady = async () => { setBusy(true); const r = await attempt(() => api.publishReady(project)); setBusy(false); if (r) { setAsked(true); useHub.getState().toast('An errand is getting it ready. Look again once you have kept its work.') } }
  return (
    <Over>
      <div className="gl-veil" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
        <div className="gy-undo-box gy-publish plaque" role="dialog" aria-modal="true" aria-labelledby="gy-pub-h">
          <h2 id="gy-pub-h">Publish <span data-own>{name}</span></h2>
          {error && <div className="gl-trouble" role="alert"><Icon name="x" size={15} /><div><b>That did not work</b><p data-own>{error}</p></div></div>}
          {!look && !error && <Weave><b>Making the copy and looking through it</b></Weave>}
          {look && (
            <>
              <p className="gy-undo-title">To <a href={look.storefront.url} target="_blank" rel="noreferrer noopener" data-own>{look.storefront.repo}</a>{look.storefront.made ? '' : ', a new public repository'}</p>
              {look.storefront.rename && <p className="gy-clean"><Icon name="eye" size={14} /> <span>First the private workshop is renamed <b data-own>{look.storefront.rename}</b>, so the public one can have this name. Links to the old name keep working.</span></p>}
              <form className="gy-make" onSubmit={(e) => { e.preventDefault(); void see(version.trim()) }}>
                <label>Version{look.lastTag ? ` (last was ${look.lastTag})` : ''}<input value={version} onChange={(e) => setVersion(e.target.value)} /></label>
                {version !== look.version && <button type="submit" disabled={busy}>Look again with {version}</button>}
              </form>
              {look.missing.length > 0 && (
                <div className="gy-missing"><h4>Needed first</h4><ul>{look.missing.map((m) => <li key={m} data-own>{m}</li>)}</ul>
                  {!asked && <button type="button" disabled={busy} onClick={() => void getReady()}>Send an errand to get it ready</button>}</div>
              )}
              {look.hits.length > 0 && (
                <div className="gl-trouble"><Icon name="x" size={15} /><div><b>{look.hits.length === 1 ? 'One thing' : `${look.hits.length} things`} must not be public</b>
                  <ul className="gy-affects">{look.hits.slice(0, 30).map((h, i) => <li key={i}><code data-own>{h.file}{h.line ? `:${h.line}` : ''}</code> <span data-own>{h.what}</span></li>)}</ul></div></div>
              )}
              {!look.missing.length && !look.hits.length && <p className="gy-clean ok"><Icon name="check" size={14} /> Nothing private found{look.gitleaks === 'clean' ? ', and gitleaks found no keys' : ''}.</p>}
              <details className="gy-files"><summary>{look.files.length} {look.files.length === 1 ? 'file' : 'files'} would be public</summary><ul>{look.files.map((f) => <li key={f} data-own>{f}</li>)}</ul></details>
              {look.left.length > 0 && <details className="gy-files"><summary>{look.left.length} {look.left.length === 1 ? 'file stays' : 'files stay'} private</summary><ul>{look.left.map((f) => <li key={f} data-own>{f}</li>)}</ul></details>}
              {look.unsaved > 0 && <p className="dim">{look.unsaved} {look.unsaved === 1 ? 'file you changed is' : 'files you changed are'} not saved, so not in this release.</p>}
              {ready && (
                <>
                  <label className="gy-notes">What changed<textarea rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
                  <label className="gy-notes">Type <b data-own>{look.version}</b> to publish it<input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} /></label>
                </>
              )}
            </>
          )}
          <div className="tp-acts">
            {ready && <button type="button" className="primary" disabled={busy || typed.trim() !== look!.version} onClick={() => void go()}>{busy ? 'Publishing…' : `Publish ${look!.version}`}</button>}
            <button type="button" disabled={busy} onClick={onClose}>{ready ? 'Not now' : 'Close'}</button>
          </div>
          <small className="dim">Only this copy becomes public, as one change. Your history, notes and the files you keep private stay in the workshop. The version is also saved there, as a point to come back to.</small>
        </div>
      </div>
    </Over>
  )
}

/** Look before you leap: what undoing would take out, before it is done. */
function UndoDialog({ project, change, title, back, onClose, onDone }: { project: string; change: string; title?: string; back?: boolean; onClose: () => void; onDone: (h: ProjectHistory) => void }) {
  const [look, setLook] = useState<UndoLook | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [also, setAlso] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { let live = true; api.undoLook(project, change).then((l) => live && setLook({ ...l, files: Array.isArray(l.files) ? l.files : [], affects: Array.isArray(l.affects) ? l.affects : [] })).catch((e) => live && setError(errText(e))); return () => { live = false } }, [project, change])
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }; window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc) }, [onClose])
  const must = look?.affects.filter((a) => a.must) ?? [], may = look?.affects.filter((a) => !a.must) ?? []
  const go = async () => {
    if (!look) return
    setBusy(true); tick(18)
    try { const h = await api.undo(project, change, [...must.map((a) => a.id), ...also]); onDone(h); useHub.getState().toast(back ? 'Put back.' : 'Taken back out. You can undo that too.'); onClose() } catch (e) { setError(errText(e)); setBusy(false) }
  }
  return (
    <Over>
      <div className="gl-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div className="gy-undo-box plaque" role="dialog" aria-modal="true" aria-labelledby="gy-undo-h">
          <h2 id="gy-undo-h">{back ? 'Bring this back?' : 'Undo this?'}</h2>
          <p className="gy-undo-title" data-own>{look?.title ?? title ?? ''}</p>
          {error && <div className="gl-trouble" role="alert"><Icon name="x" size={15} /><div><b>That did not work</b><p data-own>{error}</p></div></div>}
          {!look && !error && <Weave><b>Looking at what would come out</b></Weave>}
          {look && (look.why ? <div className="gl-trouble"><Icon name="x" size={15} /><div><b>It cannot be taken out here</b><p data-own>{look.why}</p></div></div> : (
            <>
              <p className={`gy-clean ${look.clean && !must.length ? 'ok' : ''}`}>{look.clean && !must.length ? <><Icon name="check" size={14} /> It comes out cleanly by itself. Nothing else is touched.</> : must.length ? <><Icon name="eye" size={14} /> Later work was built on it, so that has to come out with it.</> : <><Icon name="eye" size={14} /> Later work touches the same places. Miracle fits them together and shows you the result.</>}</p>
              {must.length > 0 && <><h4>Comes out with it</h4><ul className="gy-affects">{must.map((a) => <li key={a.id}><Icon name="undo" size={13} /> <span data-own>{a.title}</span></li>)}</ul></>}
              {may.length > 0 && <><h4>Came later and may depend on it</h4><ul className="gy-affects">{may.map((a) => <li key={a.id}><label><input type="checkbox" checked={also.includes(a.id)} onChange={(e) => setAlso((l) => (e.target.checked ? [...l, a.id] : l.filter((x) => x !== a.id)))} /> <span>Take out too: <span data-own>{a.title}</span></span></label></li>)}</ul></>}
              {look.files.length > 0 && <details className="gy-files"><summary>{look.files.length} {look.files.length === 1 ? 'file goes' : 'files go'} back to how {look.files.length === 1 ? 'it was' : 'they were'}</summary><ul>{look.files.map((f) => <li key={f} data-own>{f}</li>)}</ul></details>}
            </>
          ))}
          <div className="tp-acts">
            {look && !look.why && <button type="button" className="primary" disabled={busy} onClick={() => void go()}><Icon name="undo" size={14} /> {busy ? 'Working…' : back ? 'Bring it back' : must.length + also.length ? `Undo all ${1 + must.length + also.length}` : 'Undo it'}</button>}
            <button type="button" onClick={onClose}>Leave it</button>
          </div>
          {look && !look.why && <small className="dim">Nothing is lost: this adds a change that reverses it, and that change can be undone the same way.</small>}
        </div>
      </div>
    </Over>
  )
}
