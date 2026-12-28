// Small things the pages of a project's home share: a menu, a question from the map, a command to copy, a look into a file.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type CodeFile, type MapQuestion, type ProjectDetail, type ResourceKind } from '../../api'
import { cast } from '../../aether'
import { Md } from '../../md'
import { setQuery, useQuery } from '../../router'
import { Icon } from '../../sigils'
import { copyText } from '../library/lector'
import type { Code } from './data'

/** What covers the whole window stands outside the page, so the rail and the phone's tab bar lie under it too. */
export const Over = ({ children }: { children: ReactNode }) => createPortal(children, document.body)

/** A small list of things to do with one line. Closes on a press elsewhere, on Escape and after a choice. */
export function Menu({ label, items, children, className = '', side = 'right' }: { label: string; items: ({ label: string; hint?: string; icon?: string; mark?: ReactNode; on?: boolean; run: () => void } | null | false)[]; children?: ReactNode; className?: string; side?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false)
  const el = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!el.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', out)
    el.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
    return () => window.removeEventListener('pointerdown', out)
  }, [open])
  const keys = (e: KeyboardEvent) => {
    if (!open) return
    const all = [...(el.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])], i = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); el.current?.querySelector<HTMLElement>('button')?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus() }
  }
  const shown = items.filter((x): x is Exclude<typeof x, null | false> => !!x)
  return (
    <span className={`hb-menu ${className}`} ref={el} onKeyDown={keys}>
      <button type="button" className={children ? 'hb-menu-btn' : 'ghost icon-btn'} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((o) => !o)}>{children ?? <Icon name="dots" size={16} />}</button>
      {open && (
        <span className={`hb-pop ${side}`} role="menu">
          {shown.map((x) => <button key={x.label} type="button" role={x.on === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={x.on} className={x.on ? 'on' : ''} title={x.hint} onClick={() => { setOpen(false); x.run() }}>{x.mark}{x.icon && <Icon name={x.icon} size={14} />}<span>{x.label}</span>{x.on && <Icon name="check" size={13} />}</button>)}
        </span>
      )}
    </span>
  )
}

/** Words with `code` in them. */
export const Inline = ({ text }: { text: string }) => <>{text.split(/(`[^`\n]+`)/).map((t, i) => (t.length > 2 && t.startsWith('`') && t.endsWith('`') ? <code key={i}>{t.slice(1, -1)}</code> : t))}</>

/** Text a person can press and rewrite. Enter or leaving it keeps it, Escape puts it back. */
export function Rewrite({ value, onSave, can = true, area, className = '', label, empty, children }: { value: string; onSave: (v: string) => void | Promise<unknown>; can?: boolean; area?: boolean; className?: string; label: string; empty?: string; children?: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null)
  const done = useRef(false)
  const save = () => { if (done.current || draft === null) return; done.current = true; const v = draft.trim(); setDraft(null); if (v !== value.trim() && (v || empty !== undefined)) void onSave(v) }
  const begin = () => { if (!can) return; done.current = false; setDraft(value) }
  const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); done.current = true; setDraft(null) } else if (e.key === 'Enter' && (!area || e.ctrlKey || e.metaKey)) { e.preventDefault(); save() } }
  if (draft !== null) return area
    ? <textarea autoFocus className={`hb-rewrite ${className}`} aria-label={label} value={draft} rows={Math.min(14, Math.max(3, Math.ceil(draft.length / 80) + draft.split('\n').length - 1))} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} onBlur={save} />
    : <input autoFocus className={`hb-rewrite ${className}`} aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} onBlur={save} />
  if (!can) return <span className={className} data-own>{children ?? value}</span>
  return <span className={`hb-words ${className} ${value ? '' : 'none'}`} data-own={value ? '' : undefined} role="button" tabIndex={0} title={label} onClick={(e) => { if (!(e.target as HTMLElement).closest('a')) begin() }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); begin() } }}>{value ? children ?? value : empty}</span>
}

// ── something to have at hand ───────────────────────────────────────────────
export const KIND_ICON: Record<ResourceKind, string> = { link: 'link', command: 'terminal', path: 'archive', note: 'textline' }
/** A command, an address, a place on disk or a fact, pressed to copy it; an address opens instead. */
export function Hand({ kind, label, value, note, from, acts }: { kind: ResourceKind; label: string; value: string; note?: string; from?: string; acts?: ReactNode }) {
  const [did, setDid] = useState(false)
  const copy = () => { void copyText(value, kind === 'command' ? 'Command copied.' : 'Copied.'); setDid(true); window.setTimeout(() => setDid(false), 1300) }
  const same = label === value
  const body = <><Icon name={did ? 'check' : KIND_ICON[kind]} size={15} /><span className="hand-t" data-own><b>{label}</b>{!same && (kind === 'command' || kind === 'path') && <code>{value}</code>}{!same && kind === 'note' && <span>{value}</span>}{kind === 'link' && <small>{value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</small>}{note && <small>{note}</small>}</span></>
  return (
    <li className={`hand k-${kind} ${did ? 'did' : ''}`}>
      {kind === 'link' ? <a href={value} target="_blank" rel="noreferrer noopener" className="hand-main">{body}</a>
        : <button type="button" className="hand-main" onClick={copy} title={kind === 'command' ? 'Copy this command' : 'Copy'}>{body}</button>}
      {from && <small className="hand-from">{from}</small>}
      {kind === 'link' && !acts && <button type="button" className="ghost icon-btn" aria-label={`Copy ${label}`} title="Copy the address" onClick={copy}><Icon name={did ? 'check' : 'copy'} size={14} /></button>}
      {acts}
    </li>
  )
}

// ── what only you can say ───────────────────────────────────────────────────
/** One question at a time from the map. The next one takes its place when it is answered. */
export function Questions({ id, code, limit }: { id: string; code: Code; limit?: number }) {
  const open = useMemo(() => (code.view?.map.questions ?? []).filter((q) => !q.answer && !q.skipped), [code.view?.map.questions])
  const [at, setAt] = useState(0)
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  if (!open.length) return null
  const q: MapQuestion = open[Math.min(at, open.length - 1)]
  const answer = async (text: string) => {
    if (!text.trim() || busy) return
    setBusy(true); cast({ verb: 'send', from: '.hb-ask', to: '.gp', silent: true })
    if (await code.change(() => api.answerMap(id, q.id, { answer: text.trim() }))) setWords('')
    setBusy(false)
  }
  const skip = async () => { setBusy(true); await code.change(() => api.answerMap(id, q.id, { skip: true })); setWords(''); setBusy(false) }
  return (
    <section className="hb-ask plaque" aria-label="A question about this project" key={q.id}>
      <header><Icon name="compass" size={16} className="red" /><small>Miracle wants to know{open.length > 1 ? ` · ${limit ? `${open.length} questions` : `${Math.min(at, open.length - 1) + 1} of ${open.length}`}` : ''}</small>{open.length > 1 && <button type="button" className="ghost icon-btn" aria-label="Another question" title="Another question" onClick={() => { setAt((i) => (i + 1) % open.length); setWords('') }}><Icon name="next" size={14} /></button>}</header>
      <h3 data-own>{q.ask}</h3>
      {q.why && <p className="dim" data-own>{q.why}</p>}
      {q.options?.length ? <div className="hb-opts">{q.options.map((o) => <button key={o} type="button" disabled={busy} onClick={() => void answer(o)} data-own>{o}</button>)}</div> : null}
      <form onSubmit={(e) => { e.preventDefault(); void answer(words) }}>
        <textarea rows={q.options?.length ? 1 : 2} value={words} aria-label={q.ask} placeholder={q.options?.length ? 'or in your own words' : 'In your own words'} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void answer(words) } }} />
        <button className="primary" disabled={busy || !words.trim()}>Answer</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => void skip()}>Skip</button>
      </form>
    </section>
  )
}

// ── a look into a file ──────────────────────────────────────────────────────
export const lookAt = (path: string) => setQuery('file', path)
export const FileLink = ({ path, line, children }: { path: string; line?: number; children?: ReactNode }) => <button type="button" className="hb-file" title={`Look at ${path}`} onClick={(e) => { e.stopPropagation(); lookAt(line ? `${path}:${line}` : path) }} data-own>{children ?? path.split('/').pop()}</button>

/** The panel that slides in over any page of the project when the address says ?file=. Reads only; secrets stay hidden. */
export function Peek({ p }: { p: ProjectDetail }) {
  const asked = useQuery('file')
  const m = asked ? /^(.*?)(?::(\d+))?$/.exec(asked) : null
  const path = m?.[1] ?? '', line = m?.[2] ? Number(m[2]) : undefined
  const from = line ? Math.max(1, line - 120) : 1
  const [file, setFile] = useState<CodeFile | null>(null)
  const [error, setError] = useState('')
  const [raw, setRaw] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!path) return
    let live = true
    setFile(null); setError(''); setRaw(false)
    api.codeFile(p.id, path, from === 1 ? undefined : from).then((f) => live && setFile(f)).catch((e) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => { live = false }
  }, [p.id, path, from])
  useEffect(() => { if (file && line) pane.current?.querySelector(`[data-n="${line}"]`)?.scrollIntoView({ block: 'center' }) }, [file, line])
  const close = () => setQuery('file', null, true)
  useEffect(() => {
    if (!path) return
    const h = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('keydown', h, true)
    pane.current?.focus()
    return () => window.removeEventListener('keydown', h, true)
  }, [path])
  if (!path) return null
  const md = /\.(md|mdx|markdown)$/i.test(path)
  const more = async () => { if (!file) return; try { const next = await api.codeFile(p.id, path, file.to + 1); setFile({ ...next, from: file.from, text: `${file.text}\n${next.text}`, hidden: file.hidden + next.hidden }) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } }
  return (
    <Over><div className="hb-peek-veil" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <aside className="hb-peek" role="dialog" aria-label={path} ref={pane} tabIndex={-1}>
        <header>
          <div><b data-own>{path.split('/').pop()}</b><small data-own>{path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : 'top folder'}{file ? ` · ${file.lines.toLocaleString()} lines` : ''}{file?.hidden ? ` · ${file.hidden} hidden, they look like secrets` : ''}</small></div>
          {md && <button type="button" className="chip" onClick={() => setRaw((r) => !r)}>{raw ? 'As a page' : 'As written'}</button>}
          <button type="button" className="ghost icon-btn" aria-label="Copy the path" title="Copy the path" onClick={() => void copyText(path, 'Path copied.')}><Icon name="copy" size={16} /></button>
          <button type="button" className="ghost icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}><Icon name="x" size={16} /></button>
        </header>
        {error ? <p className="pad dim">{error}</p> : !file ? <p className="pad dim">Opening…</p>
          : md && !raw && !line ? <div className="hb-peek-page"><Md src={file.text} /></div>
          : <pre className="hb-lines" data-own>{file.text.split('\n').map((l, i) => <span key={i} data-n={file.from + i} className={file.from + i === line ? 'at' : ''}><i>{file.from + i}</i>{l || ' '}</span>)}</pre>}
        {file?.truncated && file.to < file.lines && <footer><button type="button" className="chip" onClick={() => void more()}>Show the next lines</button><small className="dim">{file.to.toLocaleString()} of {file.lines.toLocaleString()}</small></footer>}
      </aside>
    </div></Over>
  )
}
