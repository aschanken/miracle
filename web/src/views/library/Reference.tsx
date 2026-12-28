// The reference shelves: one shelf for each thing you keep documentation for, with a card that says what it is,
// where it lives and how to run it; the Librarian's desk (what it found, what it proposes); and a shelf opened whole.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LibCommand, LibFact, LibHealth, LibProposal, LibRound, LibSuggestion, LibSystem, LibSystemView } from '../../../../shared/types'
import { api, type LibBook, type StackShelf, type SystemDetail } from '../../api'
import { renderCodex } from '../../codex'
import { go, linkProps } from '../../router'
import { Empty } from '../../shell'
import { Icon } from '../../sigils'
import { attempt, isHubOwner, since, useHub } from '../../store'
import { bookHref, CommandCard, copyText, LectorThread, oncePerLine, shelfHref } from './lector'
import '../../reference.css'

const count = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n))
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const KIND: Record<LibSystem['kind'], string> = { service: 'a service', machine: 'the machine', tool: 'a tool', concept: 'an idea' }
const HEALTH: Record<LibHealth['state'], { word: string; says: string }> = {
  kept: { word: 'kept', says: 'The Librarian checked this shelf and found nothing behind.' },
  behind: { word: 'behind', says: 'Something on this shelf no longer matches what it describes.' },
  thin: { word: 'thin', says: 'This shelf is missing something a reader would look for.' },
  unread: { word: 'not checked', says: 'The Librarian has not made its rounds here yet.' },
}
/** Tell every part of the room that the shelves changed. */
const changed = () => window.dispatchEvent(new Event('lib:changed'))

function Seal({ health, words }: { health: LibHealth; words?: boolean }) {
  const h = HEALTH[health.state]
  const title = [h.says, ...health.notes.map((n) => `· ${n.text}`), health.checkedAt ? `Checked ${since(health.checkedAt)}.` : ''].filter(Boolean).join('\n')
  return <span className={`ref-seal s-${health.state}`} title={title}><i aria-hidden />{words !== false && <span data-own>{h.word}</span>}{health.notes.length > 0 && health.state !== 'kept' && <em>{health.notes.length}</em>}</span>
}

function Fact({ f }: { f: LibFact }) {
  if (f.kind === 'url') return <a className="ref-fact" href={f.value} target="_blank" rel="noreferrer" title={`${f.label}: open in a new tab`}><small data-own>{f.label}</small><span data-own>{f.value.replace(/^https?:\/\//, '')}</span></a>
  return <button type="button" className="ref-fact" onClick={() => void copyText(f.value, `${f.label} is copied.`)} title={`${f.label}: press to copy`}><small data-own>{f.label}</small><span data-own>{f.value}</span></button>
}

// ── a shelf's card, standing where the plate would ──────────────────────────
/** What stands at the head of a reference shelf in the hall. */
export function SystemCard({ shelf }: { shelf: StackShelf }) {
  const s = shelf.system
  if (!s) return <div className="ref-card bare"><h3 data-own>{shelf.title}</h3><p className="dim">Named in library.yaml. Give it a card to keep facts and commands with it.</p></div>
  const top = s.commands.slice(0, 2)
  return (
    <div className={`ref-card h-${s.health.state}`}>
      <a className="ref-open" {...linkProps(shelfHref(s.id))} title="Open the whole shelf: every command, fact and book">
        <h3 data-own>{s.title}</h3>
        <Seal health={s.health} />
      </a>
      {s.summary && <p className="ref-sum" data-own>{s.summary}</p>}
      {s.facts.length > 0 && <div className="ref-facts">{s.facts.slice(0, 3).map((f, i) => <Fact key={i} f={f} />)}</div>}
      {top.map((c, i) => <CommandCard key={i} compact c={{ ...c, id: `${s.id}-${i}`, system: s.id, systemTitle: s.title, from: 'card' } as LibCommand} />)}
      <a className="ref-more" {...linkProps(shelfHref(s.id))}>{s.commandCount > top.length ? `${plural(s.commandCount, 'command')} · open the shelf` : 'Open the shelf'}<Icon name="next" size={11} /></a>
    </div>
  )
}

// ── the Librarian's desk ────────────────────────────────────────────────────
/** What the Librarian found and what it asks of you: shelves it offers, changes it proposes, when it last made its rounds. */
export function LibrariansDesk() {
  const owner = useHub((s) => isHubOwner(s.me))
  const tick = useHub((s) => s.tick.library ?? 0)
  const [round, setRound] = useState<LibRound | null>(null)
  const [offers, setOffers] = useState<LibSuggestion[]>([])
  const [props, setProps] = useState<LibProposal[]>([])
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState('')
  const [making, setMaking] = useState(false)
  const load = useCallback(() => {
    api.libRound().then(setRound).catch(() => {})
    if (!owner) return
    api.libSuggestions().then(setOffers).catch(() => setOffers([]))
    api.libProposals().then(setProps).catch(() => setProps([]))
  }, [owner])
  useEffect(() => { const t = setTimeout(load, tick ? 1200 : 0); return () => clearTimeout(t) }, [load, tick])
  useEffect(() => { window.addEventListener('lib:desk', load); return () => window.removeEventListener('lib:desk', load) }, [load])
  const rounds = async (write: boolean) => {
    setBusy(write ? 'write' : 'check')
    const r = await attempt(() => api.makeRound(write))
    setBusy('')
    if (r) { setRound(r); useHub.getState().toast(r.did[0] ?? 'The rounds are made.'); load(); changed() }
  }
  const putUp = async (list: LibSuggestion[]) => {
    setBusy('offers')
    let n = 0
    for (const o of list) if (await attempt(() => api.acceptSuggestion(o.id))) n++
    setBusy('')
    if (n) useHub.getState().toast(n === 1 ? `${list[0].system.title} has a shelf.` : `${n} shelves are up.`)
    load(); changed()
  }
  const tally = round ? (['kept', 'thin', 'behind'] as const).map((k) => [k, round.systems.filter((s) => s.health.state === k).length] as const).filter(([, n]) => n) : []
  if (!owner && !round) return null
  return (
    <section className="desk" id="librarians-desk" aria-label="The Librarian's desk">
      <div className="desk-line">
        <span className="eyebrow">The Librarian</span>
        <p>{round
          ? <>{`Made its rounds ${since(round.at)}: `}{tally.length ? tally.map(([k, n], i) => <span key={k}>{i > 0 && ', '}<b className={`s-${k}`} data-own>{`${n} ${HEALTH[k].word}`}</b></span>) : 'no shelves yet'}{'.'}{round.did.length > 1 && <span className="dim" data-own>{` ${round.did.slice(1, 3).join(' ')}`}</span>}</>
          : 'Has not made its rounds yet. It checks every shelf against what it describes, and surveys this machine.'}</p>
        {owner && <div className="desk-acts">
          <button className="chip" disabled={!!busy} onClick={() => void rounds(false)} title="Check every shelf now: dead paths, dead commands, books that fell behind their code. Writes nothing."><span className={busy === 'check' ? 'spin' : ''}><Icon name="eye" size={13} /></span><span>Check the shelves</span></button>
          <button className="chip" disabled={!!busy} onClick={() => void rounds(true)} title="Check, then let the local model write the overviews that are missing and propose rewrites of books that fell behind. Your own books change only when you accept."><span className={busy === 'write' ? 'spin' : ''}><Icon name="book" size={13} /></span><span>Check and write</span></button>
          <button className="chip" onClick={() => setMaking(!making)} title="Put up a shelf for something the Librarian did not find"><Icon name={making ? 'x' : 'plus'} size={13} /><span>{making ? 'Close' : 'New shelf'}</span></button>
        </div>}
      </div>
      {making && <SystemForm onDone={(s) => { setMaking(false); if (s) { changed(); go(shelfHref(s.id)) } }} />}
      {owner && offers.length > 0 && (
        <div className="offers">
          <h4>Found on this machine<small>{`${plural(offers.length, 'shelf', 'shelves')} the Librarian can put up. Nothing is copied: the files are read where they are.`}</small>
            {offers.length > 1 && <button className="chip lit" disabled={!!busy} onClick={() => void putUp(offers)}>{`Put up all ${offers.length}`}</button>}</h4>
          <div className="offer-row">{offers.map((o) => (
            <article className="offer" key={o.id}>
              <h3 data-own>{o.system.title}</h3>
              <p className="ref-sum" data-own>{o.system.summary || o.why}</p>
              <small>{[plural(o.docs, 'document'), o.system.unit, o.system.repo].filter(Boolean).join(' · ')}</small>
              <small className="dim" data-own>{o.why}</small>
              <div className="offer-acts">
                <button className="primary" disabled={!!busy} onClick={() => void putUp([o])}>Put it up</button>
                <button className="ghost" disabled={!!busy} onClick={async () => { if (await attempt(() => api.dismissSuggestion(o.id))) load() }}>Not this</button>
              </div>
            </article>))}</div>
        </div>
      )}
      {owner && props.length > 0 && (
        <div className="proposals">
          <h4>Waiting for your word<small>{`${plural(props.length, 'proposal')}. Nothing changes until you accept.`}</small></h4>
          {props.map((p) => (
            <article className={`proposal${open === p.id ? ' open' : ''}`} key={p.id}>
              <button type="button" className="proposal-head" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? '' : p.id)}>
                <Icon name={p.kind === 'report' ? 'eye' : 'quill'} size={14} />
                <span><b data-own>{p.by === 'librarian' ? 'The Librarian' : p.by}</b>{p.kind === 'report' ? ' reports a problem on ' : p.current !== undefined ? ' proposes a rewrite of ' : ' proposes a new book, '}{p.kind !== 'report' && <b data-own>{p.title || p.book}</b>}{p.kind !== 'report' && (p.current !== undefined ? ' on ' : ', for ')}<b data-own>{p.systemTitle}</b></span>
                <small>{since(p.at)}</small>
              </button>
              <p className="proposal-why" data-own>{p.why}</p>
              {open === p.id && p.kind !== 'report' && <div className="proposal-text md codex" data-own dangerouslySetInnerHTML={{ __html: renderCodex(p.content, { idPrefix: `prop-${p.id}-` }).html }} />}
              <div className="offer-acts">
                {p.kind !== 'report' && <button className="ghost" onClick={() => setOpen(open === p.id ? '' : p.id)}>{open === p.id ? 'Fold it' : 'Read it'}</button>}
                <button className="primary" onClick={async () => { const r = await attempt(() => api.acceptProposal(p.id), p.kind === 'report' ? 'Noted and cleared.' : `“${p.title || p.book}” is on the shelf.`); if (r) { load(); changed(); if (r.doc) go(bookHref(r.doc)) } }}>{p.kind === 'report' ? 'Noted' : 'Accept'}</button>
                <button className="ghost" onClick={async () => { if (await attempt(() => api.declineProposal(p.id))) load() }}>Decline</button>
              </div>
            </article>))}
        </div>
      )}
    </section>
  )
}

// ── a card's form: plain lines, one thing a line ────────────────────────────
const factLines = (f: LibFact[]) => f.map((x) => `${x.label}: ${x.value}`).join('\n')
const cmdLines = (c: LibSystem['commands']) => c.map((x) => `${x.label}: ${x.run.replace(/\n/g, ' && ')}${x.note ? `  # ${x.note}` : ''}`).join('\n')
const srcLines = (s: LibSystem['sources']) => s.map((x) => `${x.as === 'config' ? 'config ' : ''}${x.path}${x.include?.length ? ` (${x.include.join(', ')})` : ''}`).join('\n')
const factKind = (v: string): LibFact['kind'] => (/^https?:\/\//.test(v) ? 'url' : /^[~/]/.test(v) ? 'path' : /\.(service|timer|socket)$/.test(v) ? 'unit' : /^(\d{1,3}(\.\d{1,3}){3})?:?\d{2,5}$/.test(v) ? 'port' : 'text')
const pair = (line: string): [string, string] | undefined => { const i = line.indexOf(':'); return i > 0 && line.slice(i + 1).trim() ? [line.slice(0, i).trim(), line.slice(i + 1).trim()] : undefined }
function parseCard(f: { facts: string; commands: string; sources: string }) {
  const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)
  return {
    facts: lines(f.facts).map(pair).filter((p): p is [string, string] => !!p).map(([label, value]) => ({ label, value, kind: factKind(value) })),
    commands: lines(f.commands).map(pair).filter((p): p is [string, string] => !!p).map(([label, rest]) => { const [run, note] = rest.split(/\s+#\s+/); return { label, run: run.trim(), ...(note ? { note: note.trim() } : {}) } }),
    sources: lines(f.sources).map((l) => {
      const config = /^config\s+/i.test(l)
      const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(l.replace(/^config\s+/i, ''))
      const path = (m ? m[1] : l.replace(/^config\s+/i, '')).trim()
      return { path, ...(config ? { as: 'config' as const } : {}), ...(m ? { include: m[2].split(',').map((x) => x.trim()).filter(Boolean) } : {}) }
    }),
  }
}

/** Make a shelf, or change one's card. */
export function SystemForm({ system, onDone }: { system?: LibSystemView; onDone: (saved?: LibSystemView) => void }) {
  const [f, setF] = useState(() => ({
    title: system?.title ?? '', summary: system?.summary ?? '', kind: system?.kind ?? 'service' as LibSystem['kind'], repo: system?.repo ?? '', unit: system?.unit ?? '',
    facts: factLines(system?.facts ?? []), commands: cmdLines(system?.commands ?? []), sources: srcLines(system?.sources ?? []),
  }))
  const [folder, setFolder] = useState('')
  const [looking, setLooking] = useState(false)
  /** Let the Librarian read a folder and fill the card in from what it finds there. */
  const look = async () => {
    if (!folder.trim()) return
    setLooking(true)
    const o = await attempt(() => api.probeFolder(folder.trim()))
    setLooking(false)
    if (!o) return
    const m = o.system
    setF({ title: m.title, summary: m.summary, kind: m.kind, repo: m.repo ?? '', unit: m.unit ?? '', facts: factLines(m.facts), commands: cmdLines(m.commands), sources: srcLines(m.sources) })
    useHub.getState().toast(`${o.why} Look the card over, then put it up.`)
  }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = { order: system?.order, records: system?.records, living: system?.living, title: f.title.trim(), summary: f.summary.trim(), kind: f.kind, repo: f.repo.trim() || undefined, unit: f.unit.trim() || undefined, ...parseCard(f) }
    const saved = await attempt(() => (system ? api.saveSystem(system.id, body) : api.createSystem(body)), system ? 'The card is rewritten.' : `${body.title} has a shelf.`)
    if (saved) onDone(saved)
  }
  return (
    <form className="ref-form plaque" onSubmit={save}>
      {!system && <div className="ref-from">
        <label>Start from a folder<small>the Librarian reads its README and docs and fills in the card below</small>
          <span><input value={folder} onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void look() } }} placeholder="~/workspace/bicameral" autoFocus /><button type="button" className="chip" disabled={!folder.trim() || looking} onClick={() => void look()}>{looking ? 'Reading…' : 'Read it'}</button></span>
        </label>
      </div>}
      <div className="ref-form-row">
        <label>Name<input value={f.title} onChange={set('title')} placeholder="Talent" required /></label>
        <label>It is<select value={f.kind} onChange={set('kind')}>{(Object.keys(KIND) as LibSystem['kind'][]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select></label>
      </div>
      <label>In one line<input value={f.summary} onChange={set('summary')} placeholder="What it is and what it is for" /></label>
      <div className="ref-form-row">
        <label>Its checkout<small>the Librarian reads its history to see when books fall behind</small><input value={f.repo} onChange={set('repo')} placeholder="~/workspace/talent" /></label>
        <label>Its systemd unit<small>when it runs as one</small><input value={f.unit} onChange={set('unit')} placeholder="talent.service" /></label>
      </div>
      <label>Files to read where they are<small>one a line: a file or a folder. Start a line with “config” for settings files.</small><textarea rows={3} value={f.sources} onChange={set('sources')} placeholder={'~/workspace/talent/README.md\n~/workspace/talent/docs\nconfig ~/.config/systemd/user/talent.service'} /></label>
      <div className="ref-form-row">
        <label>Facts<small>Label: value</small><textarea rows={4} value={f.facts} onChange={set('facts')} placeholder={'Port: 7420\nAddress: https://talent.example.ts.net'} /></label>
        <label>Commands<small>Label: the command  # an optional note</small><textarea rows={4} value={f.commands} onChange={set('commands')} placeholder={'Restart: systemctl --user restart talent\nLogs: journalctl --user -u talent -n 100 --no-pager'} /></label>
      </div>
      <div className="offer-acts"><button className="primary">{system ? 'Save the card' : 'Put up the shelf'}</button><button type="button" className="ghost" onClick={() => onDone()}>Cancel</button></div>
    </form>
  )
}

/** Write a book the hub keeps on a shelf. */
export function BookForm({ system, onDone }: { system: LibSystemView; onDone: (doc?: string) => void }) {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = `${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'book'}.md`
    const r = await attempt(() => api.writeSystemBook(system.id, name, { title: title.trim(), content, keeper: 'you' }), `“${title.trim()}” is on the shelf.`)
    if (r) onDone(r.doc)
  }
  return (
    <form className="ref-form plaque" onSubmit={save}>
      <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="How the dual boot is set up" required autoFocus /></label>
      <label>The text<small>markdown. Shell blocks (```sh) become commands on this shelf.</small><textarea rows={12} className="mono" value={content} onChange={(e) => setContent(e.target.value)} required /></label>
      <div className="offer-acts"><button className="primary">Put it on the shelf</button><button type="button" className="ghost" onClick={() => onDone()}>Cancel</button></div>
    </form>
  )
}

function BookList({ books, record }: { books: LibBook[]; record?: boolean }) {
  return (
    <ul className={`ref-books${record ? ' records' : ''}`}>{books.map((b) => (
      <li key={b.id} className={b.stale ? 'stale' : ''}><a {...linkProps(bookHref(b.id))}>
        <b data-own>{b.title}</b>
        {!record && b.excerpt && <span data-own>{b.excerpt}</span>}
        <small>{(record ? [`${count(b.words)} words`, `written ${since(b.updatedAt)}`] : [KEEPER[b.keeper ?? 'source'], `${count(b.words)} words`, `written ${since(b.updatedAt)}`]).join(' · ')}{b.stale && <em> · older than what it describes</em>}</small>
      </a></li>))}</ul>
  )
}

// ── a shelf, opened whole ───────────────────────────────────────────────────
const KEEPER: Record<string, string> = { librarian: 'kept by the Librarian', you: 'yours', source: 'read where it lives' }
/** What to hand an agent so it reads the shelf before it works. */
const agentBrief = (s: LibSystemView) => `Before you work on ${s.title}, read its shelf in the Miracle library.\n\nWith the Miracle hub's MCP tools: call lector.system with {"id": "${s.id}"}, then lector.read or lector.search for what you need, and lector.commands for how to run things.\nWithout them: curl -H "Authorization: Bearer $MIRACLE_TOKEN" ${location.origin}/api/library/systems/${s.id}/briefing\n\nWhen you are done, if anything you read was wrong or missing, say so with library.report, or send a corrected book with library.propose.`

export function SystemPage({ id }: { id: string }) {
  const owner = useHub((s) => isHubOwner(s.me))
  const tick = useHub((s) => s.tick.library ?? 0)
  const [d, setD] = useState<SystemDetail | null>(null)
  const [gone, setGone] = useState(false)
  const [mode, setMode] = useState<'' | 'edit' | 'book'>('')
  const [find, setFind] = useState('')
  const [moreRecords, setMoreRecords] = useState(false)
  const load = useCallback(() => api.system(id).then((x) => { setD(x); setGone(false) }).catch(() => setGone(true)), [id])
  useEffect(() => { const t = setTimeout(() => void load(), tick ? 1200 : 0); return () => clearTimeout(t) }, [load, tick])
  useEffect(() => { if (d) document.title = `${d.system.title} · Scriptorium · Miracle` }, [d?.system.title])
  const cmds = useMemo(() => {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean)
    return oncePerLine(d?.commands ?? []).filter((c) => words.every((w) => `${c.label} ${c.run} ${c.note ?? ''} ${c.section ?? ''}`.toLowerCase().includes(w)))
  }, [d, find])
  if (gone) return <div className="lib-hall"><div className="lib-inner"><Empty title="There is no such shelf." acts={<button className="primary" onClick={() => go('/library')}>Back to the hall</button>}>It may have been taken down, or it is named only in library.yaml and has no card yet.</Empty></div></div>
  if (!d) return <div className="lib-hall"><div className="lib-inner"><p className="dim">Opening the shelf…</p></div></div>
  const s = d.system
  const card = cmds.filter((c) => c.from === 'card'), lifted = cmds.filter((c) => c.from === 'book')
  const living = d.books.filter((b) => !b.record), records = d.books.filter((b) => b.record)
  return (
    <div className="lib-hall">
      <div className="lib-inner ref-page">
        <a className="ref-back" {...linkProps('/library')}><Icon name="back" size={12} />The hall</a>
        <header className="ref-head">
          <div>
            <p className="eyebrow">{`Reference · ${KIND[s.kind]}`}</p>
            <h1 data-own>{s.title}</h1>
            {s.summary && <p className="ref-lede" data-own>{s.summary}</p>}
          </div>
          <div className="ref-head-acts">
            <button className="chip" onClick={() => void copyText(agentBrief(s), 'The briefing for an agent is copied. Paste it at the top of its task.')} title="Copy a short note that tells an agent how to read this shelf before it works"><Icon name="copy" size={13} /><span>Brief an agent</span></button>
            {owner && <button className="chip" onClick={() => setMode(mode === 'book' ? '' : 'book')}><Icon name="book" size={13} /><span>Write a book</span></button>}
            {owner && <button className="chip" onClick={() => setMode(mode === 'edit' ? '' : 'edit')}><Icon name="edit" size={13} /><span>Edit the card</span></button>}
          </div>
        </header>
        <div className={`ref-health s-${s.health.state}`}>
          <Seal health={s.health} />
          <span>{HEALTH[s.health.state].says}{s.health.checkedAt ? ` Checked ${since(s.health.checkedAt)}.` : ''}</span>
          {s.health.notes.length > 0 && <ul>{s.health.notes.map((n, i) => <li key={i} data-own>{n.text}</li>)}</ul>}
        </div>
        {mode === 'edit' && <>
          <SystemForm system={s} onDone={(saved) => { setMode(''); if (saved) { void load(); changed() } }} />
          <p className="ref-takedown"><button className="ghost" onClick={async () => { if (!window.confirm(`Take down the ${s.title} shelf? Its own books go to the library's trash folder; files read in place are not touched.`)) return; if (await attempt(() => api.removeSystem(s.id), `The ${s.title} shelf is down.`)) { changed(); go('/library') } }}>Take this shelf down</button></p>
        </>}
        {mode === 'book' && <BookForm system={s} onDone={(doc) => { setMode(''); if (doc) { void load(); changed(); go(bookHref(doc)) } }} />}
        <LectorThread talk={`system:${s.id}`} about={s.title} placeholder={`How do I restart ${s.title}? Where does it keep its settings?`} />
        <div className="ref-cols">
          <section className="ref-cmds" aria-label="Commands">
            <h2 className="rule"><span>Commands</span><small>{plural(oncePerLine(d.commands).length, 'command')}</small></h2>
            {d.commands.length > 6 && <input className="ref-find" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Narrow the commands: restart, logs, token…" aria-label="Narrow the commands" />}
            {card.length > 0 && <div className="cmd-list">{card.map((c) => <CommandCard key={c.id} c={c} />)}</div>}
            {lifted.length > 0 && <><h4>Lifted from the books<small>every shell block in a book on this shelf</small></h4><div className="cmd-list">{lifted.map((c) => <CommandCard key={c.id} c={c} />)}</div></>}
            {!d.commands.length && <p className="dim">No commands yet. Put the ones you reach for on the card, or write them in a book inside a shell block and they appear here by themselves.</p>}
            {d.commands.length > 0 && !cmds.length && <p className="dim">No command holds those words.</p>}
          </section>
          <aside>
            {s.facts.length > 0 && <section aria-label="Facts"><h2 className="rule"><span>Facts</span></h2><div className="ref-facts tall">{s.facts.map((f, i) => <Fact key={i} f={f} />)}</div></section>}
            <section aria-label="Books">
              <h2 className="rule"><span>Books</span><small>{`${plural(living.length, 'book')} kept current`}</small></h2>
              {living.length ? <BookList books={living} />
                : <p className="dim">{records.length ? 'Nothing here is kept current yet: only records. Write a book, or let the Librarian write an overview on its next rounds.' : 'No books yet. Point the card at a README or a docs folder, write one, or let the Librarian write an overview on its next rounds.'}</p>}
            </section>
            {records.length > 0 && <section aria-label="Records">
              <h2 className="rule"><span>Records</span><small>{`${plural(records.length, 'record')} · as written, not kept up`}</small></h2>
              <p className="ref-records-note">Briefs, reports, plans and dated write-ups. They stand as they were written: the Librarian never marks them behind or rewrites them, and their shell blocks are not commands.</p>
              <BookList books={moreRecords ? records : records.slice(0, 6)} record />
              {records.length > 6 && <button className="ghost ref-all" onClick={() => setMoreRecords(!moreRecords)}>{moreRecords ? 'Show fewer' : `Show all ${records.length}`}</button>}
            </section>}
            {s.sources.length > 0 && <section aria-label="Read in place"><h4>Read where they are</h4><ul className="ref-sources">{s.sources.map((x, i) => <li key={i} data-own>{x.path}{x.as === 'config' && <em> · settings</em>}</li>)}</ul></section>}
          </aside>
        </div>
      </div>
    </div>
  )
}
