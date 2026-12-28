// Scriptorium: the Stacks you walk, the Lectern you come back to, the book you read, and the Lector you ask.
// One room, two states: the hall (/library) and a book open on the desk (/library/<doc id>).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { api, type Rooms, type DocBody, type LectorAnswer, type LibBook, type LibHit, type Marginalia, type NotePerson, type NoteShare, type Ribbon, type Shelf, type Sortes, type StackShelf, type StackWing, type Stacks } from '../api'
import { cast } from '../aether'
import { esc, foldWrappers, highlight, plainSnippet, renderCodex, rstToMarkdown, splitTurns, type CodexHeading, type CodexOpts } from '../codex'
import { Word } from '../gloss'
import { pressCodex } from '../md'
import { go, linkProps, useHash, usePath, useQuery } from '../router'
import { Empty, PageHead } from '../shell'
import { Eye, Icon, toll } from '../sigils'
import { ago, attempt, isHubOwner, since, useHub } from '../store'
import { Related } from './parts'
import { Answer, bookHref, CommandCard, LectorThread, oncePerLine, shelfHref, useTalk, useTurns } from './library/lector'
import { LibrariansDesk, SystemCard, SystemPage } from './library/Reference'
import type { LibCommand, LibPrefs, WingMode } from '../../../shared/types'
import '../library.css'
import '../hearth.css'

// ── small things ────────────────────────────────────────────────────────────
const GLYPH: Record<string, string> = {
  ribbon: 'M7,3H17V21L12,16.5L7,21Z',
  die: 'M5,5H19V19H5ZM9,9h.01M15,15h.01M15,9h.01M9,15h.01M12,12h.01',
  stacks: 'M5,4V20M9,4V20M13,6L17,20M3,20H21',
  rows: 'M4,6H20M4,12H20M4,18H20',
  back: 'M15,5L8,12L15,19',
  fwd: 'M9,5L16,12L9,19',
  link: 'M10,14a4,4 0 0 0 5.7,0l3-3a4,4 0 0 0-5.7-5.7l-1,1M14,10a4,4 0 0 0-5.7,0l-3,3a4,4 0 0 0 5.7,5.7l1-1',
  out: 'M14,4H20V10M20,4L11,13M18,14V20H4V6H10',
  type: 'M3,19L8,6L13,19M5,15H11M15,19L18,11L21,19M16,17H20',
  list: 'M8,6H20M8,12H20M8,18H20M4,6h.01M4,12h.01M4,18h.01',
  dust: 'M4,12a8,8 0 0 1 14-5.3M20,12a8,8 0 0 1-14,5.3M18,3V7H14M6,21V17H10',
  lamp: 'M12,3L18,12H6ZM12,12V20M8,20H16',
  fold: 'M5,9L12,15L19,9',
  door: 'M6,21V4H18V21M3,21H21M14.5,12.5h.01',
}
const Glyph = ({ name, size = 16 }: { name: string; size?: number }) => <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden><path d={GLYPH[name]} /></svg>

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const count = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n))
const minutes = (words: number) => Math.max(1, Math.round(words / 230))
const isFresh = (iso: string) => Date.now() - Date.parse(iso) < 26 * 3600e3
/** Where a passage a search found is, as an address the reader understands. */
const hitHref = (h: LibHit, find: string) => {
  const turn = h.doc.source === 'transcript' ? /^Turn (\d+)/.exec(h.section)?.[1] : undefined
  return bookHref(h.doc.id, turn ? { turn, find } : { h: h.heading !== undefined && h.heading >= 0 ? h.heading : undefined, find })
}
const kept = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d } catch { return d } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* a full or private browser keeps nothing */ } },
}
/** Where you were in each book you opened on this device. */
interface Place { y: number; at: number; title: string; where: string }
const PLACES = 'miracle.lib.places'
const places = () => kept.get<Record<string, Place>>(PLACES, {})
function keepPlace(id: string, p: Place) {
  const all = places()
  all[id] = p
  for (const old of Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(40)) delete all[old]
  kept.set(PLACES, all)
}

// ── what the room remembers while you walk between the hall and a book ──────
interface Asked { q: string; doc?: string; answer: LectorAnswer | null; failed?: boolean }
interface Lib {
  stacks: Stacks | null
  failed: boolean
  ribbons: Ribbon[]
  q: string
  wing: string
  view: 'stacks' | 'catalogue'
  /** show which books answer the search by lighting them where they stand */
  lit: boolean
  asked: Asked | null
  /** which rooms a search walks: the hall, or the back rooms too */
  rooms: Rooms
  wide: Record<string, boolean>
  /** the book last opened: it is marked on its shelf when you come back */
  last: string
  sortes: Sortes | null | undefined
  load: () => Promise<void>
  loadRibbons: () => Promise<void>
  draw: () => Promise<void>
  ask: (q: string, doc?: string) => Promise<LectorAnswer | undefined>
}
const useLib = create<Lib>((set, get) => ({
  stacks: null, failed: false, ribbons: [], q: '', wing: '', view: kept.get<'stacks' | 'catalogue'>('miracle.lib.view', 'stacks'), lit: false, asked: null, rooms: 'front', wide: {}, last: '', sortes: undefined,
  async load() { try { set({ stacks: await api.stacks(), failed: false }) } catch { if (!get().stacks) set({ failed: true }) } },
  async loadRibbons() { try { set({ ribbons: await api.ribbons() }) } catch { /* an agent token has none */ } },
  async draw() { try { set({ sortes: (await api.sortes()) ?? null }) } catch { set({ sortes: null }) } },
  async ask(q, doc) {
    if (!doc) set({ asked: { q, answer: null } })
    const a = await attempt(() => api.ask(q, { doc }))
    if (!doc) set({ asked: a ? { q, answer: a } : { q, answer: null, failed: true } })
    return a
  },
}))
let hallY = 0

// ── the room ────────────────────────────────────────────────────────────────
export function Library() {
  const [, id, sub] = usePath()
  const legacy = useQuery('doc')
  // Links written before books had addresses of their own: /library?doc=<id>
  useEffect(() => { if (legacy && !id) go(bookHref(legacy) + location.hash, true) }, [legacy, id])
  // The shelves follow the hub: a note saved, a project registered, a ledger line, a reindex.
  const tick = useHub((s) => (s.tick.library ?? 0) + (s.tick.note ?? 0) + (s.tick.project ?? 0) + (s.tick.ledger ?? 0) + (s.tick.plan ?? 0) + (s.tick.artifact ?? 0))
  useEffect(() => { const t = setTimeout(() => void useLib.getState().load(), tick ? 1500 : 0); return () => clearTimeout(t) }, [tick])
  useEffect(() => { void useLib.getState().loadRibbons() }, [])
  useEffect(() => { const again = () => void useLib.getState().load(); window.addEventListener('lib:changed', again); return () => window.removeEventListener('lib:changed', again) }, [])
  return <div className="lib">{id === 'system' && sub ? <SystemPage key={sub} id={sub} /> : id ? <Reader key={id} id={id} /> : <Hall />}</div>
}

// ── the hall ────────────────────────────────────────────────────────────────
function Hall() {
  const { stacks, failed, q, wing, view, lit, rooms } = useLib()
  const owner = useHub((s) => isHubOwner(s.me))
  const person = useHub((s) => s.me?.actor.kind === 'you')
  const talking = useTurns('hall').length > 0
  const [hits, setHits] = useState<LibHit[] | null>(null)
  const [glow, setGlow] = useState<Map<string, number> | null>(null)
  const [cmds, setCmds] = useState<LibCommand[]>([])
  const [behind, setBehind] = useState(0)
  const [dusting, setDusting] = useState(false)
  const [addingFile, setAddingFile] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  // Come back to where you stood, and to the book you put back.
  useLayoutEffect(() => {
    const el = pane.current
    if (!el) return
    el.scrollTop = hallY
    const last = useLib.getState().last
    if (last) requestAnimationFrame(() => {
      const spine = el.querySelector<HTMLElement>(`[data-book="${CSS.escape(last)}"]`)
      const r = spine?.getBoundingClientRect(), box = el.getBoundingClientRect()
      if (spine && r && (r.top < box.top + 40 || r.bottom > box.bottom - 20)) spine.scrollIntoView({ block: 'center' })
    })
    document.title = 'Scriptorium · Miracle'
  }, [!!stacks])
  // An address may bring a search or a question with it.
  useEffect(() => {
    const p = new URLSearchParams(location.search)
    const asks = p.get('ask'), finds = p.get('q')
    if (asks) { useLib.setState({ q: asks }); void useTalk.getState().ask('hall', asks) }
    else if (finds) useLib.setState({ q: finds })
    if (asks || finds) history.replaceState(null, '', '/library')
  }, [])
  const prefs = stacks?.prefs?.wings ?? NO_PREFS
  const wings = stacks?.wings ?? []
  const modeOf = (id: string): WingMode => prefs[id] ?? 'open'
  const front = wings.filter((w) => modeOf(w.id) !== 'hidden')
  const back = wings.filter((w) => modeOf(w.id) === 'hidden')
  // Search as you type; a stale reply never overwrites a newer one. The back rooms are walked only when asked.
  useEffect(() => {
    const mine = ++seq.current
    if (!q.trim()) { setHits(null); setGlow(null); setCmds([]); setBehind(0); if (lit || rooms !== 'front') useLib.setState({ lit: false, rooms: 'front' }); return }
    const t = setTimeout(() => {
      api.search(q, undefined, { rooms }).then((h) => mine === seq.current && setHits(h)).catch(() => mine === seq.current && setHits([]))
      api.libCommands(q).then((c) => mine === seq.current && setCmds(oncePerLine(c).slice(0, 12))).catch(() => mine === seq.current && setCmds([]))
      if (rooms === 'front') api.match(q, 'back').then((m) => mine === seq.current && setBehind(m.reduce((n, x) => n + x.hits, 0))).catch(() => mine === seq.current && setBehind(0))
      else setBehind(0)
      if (lit) api.match(q, rooms).then((m) => mine === seq.current && setGlow(new Map(m.map((x) => [x.doc, x.hits])))).catch(() => mine === seq.current && setGlow(new Map()))
    }, 130)
    return () => clearTimeout(t)
  }, [q, lit, rooms])
  const ask = () => { if (!q.trim()) return; requestAnimationFrame(() => cast({ verb: 'send', from: '.lib-search .primary', to: '.lector .eye', sigil: 'ask the lector' })); void useTalk.getState().ask('hall', q.trim()) }
  const dust = async () => {
    setDusting(true)
    const r = await attempt(() => api.reindex())
    await useLib.getState().load()
    setDusting(false)
    if (r) useHub.getState().toast(`The shelves are dusted: ${r.docs} ${r.docs === 1 ? 'document' : 'documents'} stand on them.`)
  }
  const shown = wing === BACK ? back : wing ? wings.filter((w) => w.id === wing) : front
  const searching = !!q.trim()
  const lone = !!wing && wing !== BACK
  const setView = (v: Lib['view']) => { kept.set('miracle.lib.view', v); useLib.setState({ view: v }) }
  const clear = () => { useLib.setState({ q: '' }); useTalk.getState().close('hall') }
  const onKey = (e: React.KeyboardEvent) => {
    // Arrow keys walk the results from the search box and back.
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const all = [...(pane.current?.querySelectorAll<HTMLElement>('.lib-search input, .hit-go') ?? [])]
    const at = all.indexOf(document.activeElement as HTMLElement)
    const next = all[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) { e.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }) }
  }
  const reference = shown.filter((w) => w.kind === 'systems'), rest = shown.filter((w) => w.kind !== 'systems')
  const hallView = (list: StackWing[]) => <StacksView wings={list} brief={!lone} modes={lone ? undefined : prefs} canKeep={person} peek={wing === BACK} />
  return (
    <div className="lib-hall" ref={pane} onScroll={(e) => { hallY = e.currentTarget.scrollTop }} onKeyDown={onKey}>
      <div className="lib-inner">
        <PageHead icon="library" title="Scriptorium" term="library" sub={stacks ? <>{`${count(stacks.docs)} ${stacks.docs === 1 ? 'book' : 'books'}, ${count(stacks.words)} words. Walk the shelves, or ask the `}<Word id="lector" />{'.'}</> : <>Your shelves, notes, and shared books, indexed. The <Word id="lector" /> answers with citations.</>}>
          <div className="lib-tools">
            <button className="chip" onClick={() => setAddingFile(!addingFile)} title="Put a markdown or text file onto your personal shelf">
              <Icon name={addingFile ? 'x' : 'plus'} size={13} /><span>{addingFile ? 'Close' : 'Add file'}</span>
            </button>
            <div className="seg" role="group" aria-label="How the library is laid out">
              <button className={view === 'stacks' ? 'on' : ''} aria-pressed={view === 'stacks'} onClick={() => setView('stacks')} title="Every book a spine on its shelf"><Glyph name="stacks" size={15} /><span>Stacks</span></button>
              <button className={view === 'catalogue' ? 'on' : ''} aria-pressed={view === 'catalogue'} onClick={() => setView('catalogue')} title="Every book a line in a list you can sort"><Glyph name="rows" size={15} /><span>Catalogue</span></button>
            </div>
            <button className="ghost icon-btn" disabled={dusting} onClick={() => void dust()} title="Dust the shelves: read every source again now" aria-label="Dust the shelves"><span className={dusting ? 'spin' : ''}><Glyph name="dust" /></span></button>
          </div>
        </PageHead>
        {addingFile && <AddLibraryFileForm onClose={() => setAddingFile(false)} />}
        <form className="lib-search" onSubmit={(e) => { e.preventDefault(); ask() }}>
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => useLib.setState({ q: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); clear() } }} placeholder="Find a command or a passage (“restart talent”), or ask a question and press Enter" aria-label="Search the library" autoFocus={!hallY} />
          {q && <button type="button" className="ghost icon-btn" onClick={clear} aria-label="Clear the search"><Icon name="x" size={14} /></button>}
          <button className="primary" data-wakes disabled={!q.trim()}>Ask the Lector</button>
        </form>
        <LectorThread talk="hall" />
        {failed && !stacks && <Empty title="The shelves could not be read." acts={<button className="primary" onClick={() => void useLib.getState().load()}>Try again</button>}>The hub did not answer. Nothing is lost; the index is still on disk.</Empty>}
        {stacks && searching && (
          <>
            {cmds.length > 0 && !lit && <section className="found-cmds" aria-label="Commands that answer">
              <h4>Commands<small>press one to copy it</small></h4>
              <div className="cmd-list">{cmds.slice(0, talking ? 2 : 4).map((c) => <CommandCard key={c.id} c={c} showSystem />)}</div>
            </section>}
            <div className="found-bar">
              <div className="seg" role="group" aria-label="How what was found is shown">
                <button className={!lit ? 'on' : ''} aria-pressed={!lit} onClick={() => useLib.setState({ lit: false })}><Glyph name="list" size={14} /><span>Passages</span></button>
                <button className={lit ? 'on' : ''} aria-pressed={lit} onClick={() => useLib.setState({ lit: true })} title="Light the books that answer, where they stand"><Glyph name="lamp" size={14} /><span>On the shelves</span></button>
              </div>
              {lit ? <small>{glow ? `${glow.size} ${glow.size === 1 ? 'book answers' : 'books answer'}. The number on a spine is how many passages.` : 'Looking along the shelves…'}</small> : <small>{hits ? found(hits) : 'Reading…'}</small>}
              {rooms === 'front' && behind > 0 && <button className="chip back-more" onClick={() => useLib.setState({ rooms: 'all' })} title={`The back rooms (${back.map((w) => w.title).join(', ')}) were not searched`}><Glyph name="door" size={13} /><span>{`${behind >= 60 ? '60+' : behind} more in the back rooms`}</span></button>}
              {rooms !== 'front' && <button className="chip lit back-more" onClick={() => useLib.setState({ rooms: 'front' })}><Glyph name="door" size={13} /><span>Back rooms included</span><Icon name="x" size={11} /></button>}
            </div>
            {lit ? <StacksView wings={rooms === 'front' ? front : wings} glow={glow ?? new Map()} find={q.trim()} /> : hits && <Results q={q.trim()} hits={hits} wings={rooms === 'front' ? front : wings} onAsk={ask} />}
          </>
        )}
        {stacks && !searching && (
          <>
            <LibrariansDesk />
            {stacks.docs === 0 && !wings.some((w) => w.kind === 'systems')
              ? <Empty title="Your shelves are empty." script="all your docs" acts={
                  <>
                    <button className="primary" onClick={() => setAddingFile(true)}>Add a file to your shelf</button>
                    {owner && <button onClick={() => go('/labors')}>Register a project</button>}
                  </>
                }>Put markdown or text books onto your personal shelf, share favourites with your partner, or keep reference notes in Orison—everything here is searchable and read by the Lector.</Empty>
              : <>
                <nav className="wings" aria-label="Wings of the library">
                  <button className={`wing-tab ${!wing ? 'on' : ''}`} onClick={() => useLib.setState({ wing: '' })}>The hall<em>{front.reduce((n, w) => n + w.books, 0)}</em></button>
                  {front.map((w) => <button key={w.id} className={`wing-tab ${wing === w.id ? 'on' : ''}`} onClick={() => useLib.setState({ wing: wing === w.id ? '' : w.id })}><span data-own>{w.title}</span><em>{w.books}</em></button>)}
                  {back.length > 0 && <button className={`wing-tab back ${wing === BACK ? 'on' : ''}`} onClick={() => useLib.setState({ wing: wing === BACK ? '' : BACK })} title={`Wings you keep out of the hall and out of search: ${back.map((w) => w.title).join(', ')}`}><Glyph name="door" size={13} /><span>Back rooms</span><em>{back.reduce((n, w) => n + w.books, 0)}</em></button>}
                </nav>
                {wing === BACK && <p className="back-note">These wings are kept out of the hall and out of ordinary search. Nothing here is gone: walk them, or bring one back to the hall.</p>}
                {view === 'catalogue' ? <Catalogue wings={shown.filter((w) => lone || wing === BACK || modeOf(w.id) === 'open')} />
                  : wing ? hallView(shown)
                  : <>{hallView(reference)}<Lectern stacks={stacks} />{hallView(rest)}</>}
              </>}
          </>)}
        {stacks && owner && !searching && !!stacks.leftOut?.length && <p className="left-out"><span>Session folders left off the shelves</span>{stacks.leftOut.map((x) => <button key={x.scope} className="chip" onClick={() => void shelveSessions([x.scope], true, x.title)} title="Put this folder back on the shelves"><span data-own>{x.title}</span><em>put back</em></button>)}</p>}
        {stacks && owner && !searching && <details className="vendor-fold"><summary>Vendor shelves<small>manuals of the tools this machine runs, fetched from their makers</small></summary><VendorShelves reindexed={() => void useLib.getState().load()} /></details>}
      </div>
    </div>
  )
}
const BACK = '~back'
const NO_PREFS: LibPrefs['wings'] = {}
/** Keep a wing open, folded to its name, or in the back rooms. Each person's own. */
async function keepWing(id: string, mode: WingMode, title: string) {
  const now = { ...(useLib.getState().stacks?.prefs?.wings ?? {}), [id]: mode }
  const said = mode === 'hidden' ? `${title} is in the back rooms: out of the hall and out of search until you ask.` : mode === 'folded' ? `${title} is folded.` : `${title} is open in the hall.`
  if (await attempt(() => api.setLibPrefs({ wings: now }), said)) { if (mode !== 'hidden' && useLib.getState().wing === BACK && Object.values(now).filter((m) => m === 'hidden').length === 0) useLib.setState({ wing: '' }); await useLib.getState().load() }
}
const found = (hits: LibHit[]) => {
  const books = new Set(hits.map((h) => h.doc.id)).size
  return hits.length ? `${hits.length}${hits.length >= 60 ? '+' : ''} ${hits.length === 1 ? 'passage' : 'passages'} in ${books} ${books === 1 ? 'book' : 'books'}. ↓ walks them.` : 'No passage holds those words.'
}

// ── the Lectern: what you come back to ──────────────────────────────────────
function Lectern({ stacks }: { stacks: Stacks }) {
  const ribbons = useLib((s) => s.ribbons)
  const sortes = useLib((s) => s.sortes)
  const [turning, setTurning] = useState(false)
  useEffect(() => { if (useLib.getState().sortes === undefined) void useLib.getState().draw() }, [])
  const all = useMemo(() => new Map(stacks.wings.flatMap((w) => w.shelves.flatMap((s) => s.books.map((b) => [b.id, { b, where: w.title === s.title ? w.title : `${w.title} · ${s.title}` }] as const)))), [stacks])
  const open = useMemo(() => Object.entries(places()).filter(([id]) => all.has(id)).sort((a, b) => b[1].at - a[1].at).slice(0, 3), [all])
  const freshInk = useMemo(() => [...all.values()].filter((x) => x.b.source !== 'transcript').sort((a, b) => (a.b.updatedAt < b.b.updatedAt ? 1 : -1)).slice(0, 3), [all])
  const draw = async () => { setTurning(true); await Promise.all([useLib.getState().draw(), new Promise((r) => setTimeout(r, 260))]); setTurning(false) }
  const lot = sortes ? renderCodex(sortes.text).html : ''
  return (
    <section className="lectern" aria-label="The Lectern">
      <article className="lect on-desk">
        <h4>On the lectern</h4>
        {open.length ? <ul>{open.map(([id, p], i) => (
          <li key={id}><a {...linkProps(bookHref(id))} className={i === 0 ? 'first' : ''}>
            <b data-own>{all.get(id)!.b.title}</b>
            <small><span data-own>{all.get(id)!.where}</span>{` · ${p.y >= 0.97 ? 'read to the end' : `${Math.round(p.y * 100)}% read`} · ${since(new Date(p.at).toISOString())}`}</small>
            {i === 0 && <i className="read-bar" style={{ '--f': Math.min(1, p.y) } as React.CSSProperties} />}
          </a></li>))}</ul>
          : <p className="dim">Nothing is open. Pull any book from the shelves below; the library keeps your place in each.</p>}
      </article>
      <article className="lect">
        <h4>Ribbons</h4>
        {ribbons.length ? <ul>{ribbons.slice(0, 3).map((r) => (
          <li key={r.doc.id}><a {...linkProps(bookHref(r.doc.id, { s: r.heading }))}><b data-own>{r.doc.title}</b><small>{r.heading ? <span data-own>{`at ${r.heading}`}</span> : 'the whole book'}{` · tied ${since(r.at)}`}</small></a></li>))}
          {ribbons.length > 3 && <li className="dim more">{`and ${ribbons.length - 3} more, each marked on its spine`}</li>}</ul>
          : <p className="dim">Tie a ribbon in a book you mean to come back to (press <kbd>r</kbd> while reading). It waits here, on every device.</p>}
      </article>
      <article className="lect">
        <h4>Fresh ink</h4>
        {freshInk.length ? <ul>{freshInk.map(({ b, where }) => (
          <li key={b.id}><a {...linkProps(bookHref(b.id))}><b data-own>{b.title}</b><small><span data-own>{where}</span>{` · written ${since(b.updatedAt)}`}</small></a></li>))}</ul>
          : <p className="dim">Nothing has been written lately.</p>}
      </article>
      <article className={`lect sortes ${turning ? 'turning' : ''}`}>
        <h4>Sortes<small>a book opened at random</small></h4>
        {sortes ? <>
          <a className="lot" {...linkProps(bookHref(sortes.doc.id, { h: sortes.heading >= 0 ? sortes.heading : undefined, find: sortes.text.split(/\s+/).slice(0, 6).join(' ') }))} title="Read on from here">
            <div className="md codex" dangerouslySetInnerHTML={{ __html: lot }} />
            <cite><span data-own>{sortes.doc.title}</span>{sortes.section.includes(' > ') && <span data-own>{` § ${sortes.section.split(' > ').pop()}`}</span>}</cite>
          </a>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="ghost draw" onClick={() => void draw()} title="Close it and open another"><Glyph name="die" size={15} />Draw again</button>
            <button className="ghost draw" title="Seal this random passage as a Parcel on the Hearth" onClick={async () => {
              const quote = sortes.text.trim().slice(0, 900).split('\n').map((l) => `> ${l}`).join('\n')
              if (await attempt(() => api.sendHearthParcel({
                title: `A passage from “${sortes.doc.title}”`,
                body: `${quote}\n\n— *${sortes.doc.title}*`,
                kind: 'passage',
                ref: { kind: 'doc', id: sortes.doc.id, title: sortes.doc.title, section: sortes.section },
              }), 'Sealed as a Parcel on the Hearth.')) {
                toll(310); useHub.getState().refresh('hearth')
              }
            }}><Icon name="seal" size={13} />Seal as Parcel</button>
          </div>
        </> : <p className="dim">{sortes === undefined ? 'Opening a book…' : 'When there is prose on the shelves, a passage is opened here at random.'}</p>}
      </article>
    </section>
  )
}

// ── the Stacks ──────────────────────────────────────────────────────────────
interface Slip { b: LibBook; x: number; y: number; below: boolean }
function StacksView({ wings, glow, find, brief, modes, canKeep, peek }: { wings: StackWing[]; glow?: Map<string, number>; find?: string; /** every wing at once: long shelves show their first row */ brief?: boolean; /** how the person keeps each wing: a folded wing is only its name */ modes?: LibPrefs['wings']; canKeep?: boolean; /** these wings are in the back rooms, shown because they were asked for */ peek?: boolean }) {
  const ribbons = useLib((s) => s.ribbons)
  const last = useLib((s) => s.last)
  const tied = useMemo(() => new Set(ribbons.map((r) => r.doc.id)), [ribbons])
  const [slip, setSlip] = useState<Slip | null>(null)
  const hover = useCallback((b: LibBook | null, el?: HTMLElement) => {
    if (!b || !el) { setSlip(null); return }
    const r = el.getBoundingClientRect()
    const below = r.top < 210
    setSlip({ b, x: Math.min(window.innerWidth - 180, Math.max(180, r.left + r.width / 2)), y: below ? r.bottom + 10 : r.top - 10, below })
  }, [])
  // Arrow keys walk along a shelf, and from shelf to shelf.
  const onKey = (e: React.KeyboardEvent) => {
    const at = (e.target as HTMLElement).closest<HTMLElement>('.spine')
    if (!at || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    const row = [...at.parentElement!.querySelectorAll<HTMLElement>('.spine')]
    const i = row.indexOf(at)
    let to: HTMLElement | undefined
    if (e.key === 'ArrowLeft') to = row[i - 1]
    else if (e.key === 'ArrowRight') to = row[i + 1]
    else if (e.key === 'Home') to = row[0]
    else if (e.key === 'End') to = row[row.length - 1]
    else {
      const shelves = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.shelf-row')].filter((s) => s.querySelector('.spine'))
      const next = shelves[shelves.indexOf(at.parentElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]
      const x = at.getBoundingClientRect().left
      to = next ? [...next.querySelectorAll<HTMLElement>('.spine')].reduce<HTMLElement | undefined>((best, s) => (!best || Math.abs(s.getBoundingClientRect().left - x) < Math.abs(best.getBoundingClientRect().left - x) ? s : best), undefined) : undefined
    }
    if (to) { e.preventDefault(); e.stopPropagation(); to.focus(); to.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
  }
  return (
    <div className={`stacks ${glow ? 'lit' : ''}`} onKeyDown={onKey} onMouseLeave={() => setSlip(null)}>
      {wings.map((w) => {
        const shelves = glow ? w.shelves.filter((s) => s.books.some((b) => glow.has(b.id))) : w.shelves
        if (!shelves.length) return null
        const folded = !glow && !peek && modes?.[w.id] === 'folded'
        const keep = canKeep && !glow
        return (
          <section key={w.id} className={`lib-wing k-${w.kind}${folded ? ' folded' : ''}`} aria-label={w.title}>
            <h2 className="rule"><span data-own>{w.title}</span><small>{glow ? `${shelves.reduce((n, s) => n + s.books.filter((b) => glow.has(b.id)).length, 0)} lit` : w.kind === 'systems' ? `${w.shelves.length} ${w.shelves.length === 1 ? 'shelf' : 'shelves'} · ${w.books} ${w.books === 1 ? 'book' : 'books'}` : `${w.books} ${w.books === 1 ? 'book' : 'books'} · ${count(w.words)} words`}</small>
              {keep && <span className="wing-keep">
                {peek ? <button className="ghost" onClick={() => void keepWing(w.id, 'open', w.title)} title="Bring this wing back into the hall and into search">bring back to the hall</button>
                  : <>
                    <button className="ghost" aria-expanded={!folded} onClick={() => void keepWing(w.id, folded ? 'open' : 'folded', w.title)} title={folded ? 'Unfold this wing' : 'Fold this wing down to its name'}><span className={folded ? 'turned' : ''}><Glyph name="fold" size={13} /></span>{folded ? 'unfold' : 'fold'}</button>
                    {w.kind !== 'systems' && <button className="ghost" onClick={() => void keepWing(w.id, 'hidden', w.title)} title="Send this wing to the back rooms: out of the hall and out of ordinary search, one press away"><Glyph name="door" size={13} />back room</button>}
                  </>}
              </span>}
            </h2>
            {folded ? null : <div className="lib-shelves">{shelves.map((s) => <ShelfRow key={s.id} shelf={s} kind={w.kind} glow={glow} find={find} tied={tied} last={last} hover={hover} cap={glow ? 9999 : brief ? (w.kind === 'sessions' ? 30 : 64) : 160} />)}</div>}
          </section>
        )
      })}
      {glow && glow.size === 0 && <Empty title="No book answers.">Try fewer words, or put it as a question for the Lector.</Empty>}
      {slip && (
        <div className={`slip ${slip.below ? 'below' : ''}`} style={{ left: slip.x, top: slip.y }} role="tooltip">
          <b data-own>{slip.b.title}</b>
          {slip.b.excerpt && <p data-own>{slip.b.excerpt}</p>}
          <small><span data-own>{slip.b.path.length > 46 ? '…' + slip.b.path.slice(-44) : slip.b.path}</span></small>
          <small>{`${count(slip.b.words)} words · ${minutes(slip.b.words)} min · written ${since(slip.b.updatedAt)}`}{slip.b.version ? ` · for ${slip.b.version}` : ''}{slip.b.stale ? ' · older than what it describes' : ''}</small>
        </div>
      )}
    </div>
  )
}

/** Take a folder of sessions off the shelves, or put it back. The files are never touched; the library only stops reading them. */
async function shelveSessions(scopes: string[], shelved: boolean, title: string) {
  const now = new Set((useLib.getState().stacks?.leftOut ?? []).map((x) => x.scope))
  for (const s of scopes) { if (shelved) now.delete(s); else now.add(s) }
  const r = await attempt(() => api.saveSettings({ 'scriptorium.sessionsLeftOut': [...now].join('\n') }), shelved ? `${title} is back on the shelves.` : `${title} is off the shelves. Its files are untouched.`)
  if (r) await useLib.getState().load()
}

const ShelfRow = memo(function ShelfRow({ shelf, kind, glow, find, tied, last, hover, cap }: { shelf: StackShelf; kind: StackWing['kind']; glow?: Map<string, number>; find?: string; tied: Set<string>; last: string; hover: (b: LibBook | null, el?: HTMLElement) => void; cap: number }) {
  const wide = useLib((s) => !!s.wide[shelf.id])
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const seed = hash(shelf.id)
  const books = glow ? [...shelf.books].sort((a, b) => (glow.get(b.id) ?? 0) - (glow.get(a.id) ?? 0)).filter((b, i) => glow.has(b.id) || i < 40) : shelf.books
  const shown = wide || books.length <= cap + 3 ? books : books.slice(0, cap)
  const more = books.length - shown.length
  const toggle = () => useLib.setState({ wide: { ...useLib.getState().wide, [shelf.id]: !wide } })
  return (
    <div className={`lib-shelf ${kind === 'systems' ? `ref${books.length > 9 ? ' long' : ''}` : shown.reduce((n, b) => n + Math.min(58, 15 + Math.sqrt(b.words) * 0.62), 0) > 300 || more > 0 ? 'long' : ''}`} data-shelf={shelf.id}>
      {kind === 'systems' ? <SystemCard shelf={shelf} /> : <div className="shelf-plate"><b data-own title={shelf.title}>{shelf.title}</b><small>{`${shelf.books.length} ${shelf.books.length === 1 ? 'book' : 'books'} · ${count(shelf.words)} words`}</small>
        {kind === 'sessions' && owner && !glow && shelf.id !== 'sessions:~scattered' && <button className="ghost leave-out" onClick={() => void shelveSessions([...new Set(shelf.books.map((b) => b.scope))], false, shelf.title)} title="Take this folder of sessions off the shelves. The files stay where they are; search and the Lector stop reading them.">leave out</button>}
      </div>}
      <div className="shelf-row">
        {shown.map((b) => <Spine key={b.id} b={b} seed={seed} kind={kind} hits={glow?.get(b.id)} dim={!!glow && !glow.has(b.id)} find={find} tied={tied.has(b.id)} last={last === b.id} hover={hover} />)}
        {kind === 'systems' && !books.length && <p className="ref-empty">{shelf.system ? <>No books stand here yet. <a {...linkProps(shelfHref(shelf.system.id))}>Open the shelf</a> to write one or point it at a folder.</> : 'No books.'}</p>}
        {more > 0 && <button className="spine-more" onClick={toggle} title={`Show all ${books.length}`}><b>{`+${more}`}</b><small>more</small></button>}
        {wide && books.length > cap + 3 && <button className="spine-more" onClick={toggle}><small>fewer</small></button>}
      </div>
    </div>
  )
})

/** A book's spine: as thick as it is long, in its shelf's binding, with whatever marks it carries. */
const Spine = memo(function Spine({ b, seed, kind, hits, dim, find, tied, last, hover }: { b: LibBook; seed: number; kind: StackWing['kind']; hits?: number; dim: boolean; find?: string; tied: boolean; last: boolean; hover: (b: LibBook | null, el?: HTMLElement) => void }) {
  const h = hash(b.id)
  const quire = kind === 'sessions'
  const w = Math.round(Math.min(58, Math.max(17, 13 + Math.sqrt(Math.max(b.words, 1)) * 0.62)))
  const tall = Math.round((quire ? 94 + (seed % 3) * 6 : 118 + (seed % 5) * 7) + ((h >>> 3) % 5) * 4 + Math.min(18, Math.log2(Math.max(b.words, 32) / 32) * 2.4))
  const tone = (seed + ((h >>> 9) % 7 === 0 ? 3 : 0)) % 6
  const cls = `spine k-${kind} t${tone} b${(h >>> 5) % 4} f-${b.format}${isFresh(b.updatedAt) ? ' fresh' : ''}${b.stale ? ' stale' : ''}${hits ? ' hit' : ''}${dim ? ' dim' : ''}${last ? ' last' : ''}${tied ? ' tied' : ''}${w < 22 ? ' thin' : ''}${b.record && kind === 'systems' ? ' record' : ''}`
  return (
    <a className={cls} style={{ '--w': `${w}px`, '--h': `${tall}px`, '--j': (((h >>> 12) % 9) - 4) / 4 } as React.CSSProperties} data-book={b.id}
      {...linkProps(bookHref(b.id, find ? { find } : {}))} aria-label={`${b.label ? b.label + ', ' : ''}${b.title}. ${b.words} words, written ${since(b.updatedAt)}.${tied ? ' A ribbon is tied in it.' : ''}${hits ? ` ${hits} passages answer.` : ''}`}
      onMouseEnter={(e) => hover(b, e.currentTarget)} onMouseLeave={() => hover(null)} onFocus={(e) => hover(b, e.currentTarget)} onBlur={() => hover(null)}>
      <span className="sp-title" data-own>{b.label && <b>{b.label}</b>}{b.title}</span>
      {tied && <i className="sp-ribbon" aria-hidden />}
      {hits ? <b className="sp-hits" aria-hidden>{hits > 99 ? '99+' : hits}</b> : null}
    </a>
  )
})

// ── the Catalogue: the same books as a list you can sort ───────────────────
type SortKey = 'title' | 'shelf' | 'words' | 'changed'
function Catalogue({ wings }: { wings: StackWing[] }) {
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'changed', dir: -1 })
  const [all, setAll] = useState(false)
  const rows = useMemo(() => {
    const r = wings.flatMap((w) => w.shelves.flatMap((s) => s.books.map((b) => ({ b, shelf: s.title, wing: w.title }))))
    const by: Record<SortKey, (x: typeof r[number]) => string | number> = { title: (x) => x.b.title.toLowerCase(), shelf: (x) => `${x.wing} ${x.shelf}`.toLowerCase(), words: (x) => x.b.words, changed: (x) => x.b.updatedAt }
    return r.sort((a, b) => { const x = by[sort.k](a), y = by[sort.k](b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir })
  }, [wings, sort])
  const shown = all ? rows : rows.slice(0, 150)
  const th = (k: SortKey, label: string, cls = '') => (
    <th className={cls} aria-sort={sort.k === k ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      <button className="ghost" onClick={() => setSort({ k, dir: sort.k === k ? (sort.dir === 1 ? -1 : 1) : k === 'title' || k === 'shelf' ? 1 : -1 })}>{label}{sort.k === k && <i aria-hidden>{sort.dir === 1 ? '↑' : '↓'}</i>}</button>
    </th>
  )
  return (
    <div className="catalogue">
      <table>
        <thead><tr>{th('title', 'Book')}{th('shelf', 'Shelf', 'c-shelf')}{th('words', 'Words', 'num')}{th('changed', 'Written', 'num')}</tr></thead>
        <tbody>{shown.map(({ b, shelf, wing }) => (
          <tr key={b.id} onClick={(e) => { if (!(e.target as HTMLElement).closest('a')) go(bookHref(b.id)) }}>
            <td><a {...linkProps(bookHref(b.id))}><b data-own>{b.label ? `${b.label} · ` : ''}{b.title}</b></a>{b.excerpt && <small data-own>{b.excerpt}</small>}</td>
            <td className="c-shelf"><span data-own>{wing === shelf ? wing : `${wing} · ${shelf}`}</span>{b.stale && <em className="red"> older than what it describes</em>}</td>
            <td className="num">{count(b.words)}</td>
            <td className="num"><time dateTime={b.updatedAt} title={new Date(b.updatedAt).toLocaleString()}>{ago(b.updatedAt)}</time></td>
          </tr>))}</tbody>
      </table>
      {rows.length > shown.length && <button className="ghost show-all" onClick={() => setAll(true)}>{`Show all ${rows.length}`}</button>}
    </div>
  )
}

// ── what a search found ─────────────────────────────────────────────────────
function Results({ q, hits, wings, onAsk }: { q: string; hits: LibHit[]; wings: StackWing[]; onAsk: () => void }) {
  const [where, setWhere] = useState('')
  const wingOf = (h: LibHit) => (h.where ?? h.doc.source).split(' · ')[0]
  const tally = useMemo(() => { const m = new Map<string, number>(); for (const h of hits) m.set(wingOf(h), (m.get(wingOf(h)) ?? 0) + 1); return [...m] }, [hits])
  useEffect(() => { if (where && !tally.some(([w]) => w === where)) setWhere('') }, [tally, where])
  // Books whose own name answers come first: often the name is all you remember.
  const named = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1)
    if (!words.length) return []
    return wings.flatMap((w) => w.shelves.flatMap((s) => s.books)).filter((b) => { const t = `${b.label} ${b.title} ${b.path}`.toLowerCase(); return words.every((x) => t.includes(x)) }).slice(0, 6)
  }, [q, wings])
  const groups = useMemo(() => {
    const m = new Map<string, LibHit[]>()
    for (const h of hits) { if (where && wingOf(h) !== where) continue; const g = m.get(h.doc.id); if (g) g.push(h); else m.set(h.doc.id, [h]) }
    return [...m.values()]
  }, [hits, where])
  return (
    <div className="results">
      {named.length > 0 && <div className="named"><span className="eyebrow">By name</span>{named.map((b) => <a key={b.id} className="chip hit-go" {...linkProps(bookHref(b.id))}><Icon name="library" size={12} /><span data-own>{b.label ? `${b.label} · ` : ''}{b.title}</span></a>)}</div>}
      {tally.length > 1 && <div className="where">{[['', hits.length] as const, ...tally].map(([w, n]) => <button key={w} className={`chip ${where === w ? 'lit' : ''}`} onClick={() => setWhere(w)}><span data-own={w ? true : undefined}>{w || 'Everywhere'}</span><em>{n}</em></button>)}</div>}
      <ol className="lib-hits">
        {groups.map((g) => (
          <li key={g[0].doc.id} className="hit-book">
            <a className="hit-title hit-go" {...linkProps(hitHref(g[0], q))}>
              <b data-own>{g[0].doc.title}</b>
              <small><span data-own>{g[0].where ?? g[0].doc.source}</span>{g[0].shelf && g[0].version ? ` · for ${g[0].version}` : ''}{` · written ${since(g[0].doc.updatedAt)}`}{g[0].doc.stale && <em className="red"> · older than what it describes</em>}</small>
            </a>
            <ul>{g.slice(0, 3).map((h, i) => {
              const tail = h.section.split(' > ').slice(1).join(' › ')
              return <li key={i}><a className="hit-go" {...linkProps(hitHref(h, q))}>{tail && <span className="hit-sec" data-own>{tail}</span>}<span className="hit-snip md" dangerouslySetInnerHTML={{ __html: plainSnippet(h.snippet) }} /></a></li>
            })}{g.length > 3 && <li className="dim more">{`and ${g.length - 3} more ${g.length - 3 === 1 ? 'passage' : 'passages'} in this book`}</li>}</ul>
          </li>
        ))}
      </ol>
      {!groups.length && <Empty title="Nothing found." acts={<button className="primary" data-wakes onClick={onAsk}>Ask the Lector instead</button>}>Try fewer words, or put it as a question.</Empty>}
    </div>
  )
}

// ── a book, open ────────────────────────────────────────────────────────────
interface Page { html: string; headings: CodexHeading[]; turns?: number }
const LANG_OF: Record<string, string> = { yml: 'yaml', yaml: 'yaml', json: 'json', toml: 'toml', ini: 'ini', conf: 'conf' }
const APP_ROOM = /^\/(library|ladder|orison|epiphany|errands|altar|hearth|voice|vigil|settings|lexicon|plugins)(\/|\?|#|$)/

function printPage(doc: DocBody): Page {
  const format = doc.format ?? 'markdown'
  const opts: CodexOpts = {
    link: (href) => {
      if (href.startsWith('#') || /^(https?:|mailto:|tel:)/i.test(href)) return undefined
      const hit = doc.links?.[href]
      if (hit) return { href: bookHref(hit.doc, {}, href.includes('#') ? href.split('#')[1] : ''), cls: 'doclink', title: hit.title }
      if (APP_ROOM.test(href)) return { href, cls: 'applink' }
      return null
    },
    code: (text) => { const hit = doc.links?.[text]; return hit ? { href: bookHref(hit.doc), cls: 'doclink', title: hit.title } : undefined },
    image: (src) => (/^(https?:)?\/\//i.test(src) || /^data:/i.test(src) ? null : doc.assets ? `/api/library/docs/${encodeURIComponent(doc.id)}/asset?path=${encodeURIComponent(src)}` : null),
    dropTitle: true,
  }
  if (format === 'transcript') {
    const turns = splitTurns(doc.body)
    const headings: CodexHeading[] = []
    const html = turns.map((t) => {
      const r = renderCodex(foldWrappers(t.text), { ...opts, dropTitle: false, idPrefix: `t${t.n}-`, loose: true })
      if (t.who === 'user') headings.push({ level: 2, text: firstWords(t.text) || `Turn ${t.n}`, id: `turn-${t.n}`, slug: `turn-${t.n}` })
      return `<section class="turn ${t.who === 'user' ? 'you' : 'they'}" id="turn-${t.n}" data-slug="turn-${t.n}"><header><b class="mark" aria-hidden="true">${t.who === 'user' ? '℣' : '℟'}</b><span>${t.who === 'user' ? 'You' : 'The agent'}</span><a class="turn-n" href="#turn-${t.n}" aria-label="Link to turn ${t.n}">${t.n}</a></header><div class="md codex">${r.html}</div></section>`
    }).join('')
    return { html: html || `<p class="dim">This session kept no words.</p>`, headings, turns: turns.length }
  }
  if (format === 'code') {
    const ext = doc.path.split('.').pop()?.toLowerCase() ?? ''
    return { html: `<figure class="code whole"><figcaption><span>${esc(LANG_OF[ext] ?? ext)}</span><button type="button" class="copy" data-copy aria-label="Copy this file">copy</button></figcaption><pre><code>${highlight(doc.body, LANG_OF[ext] ?? ext)}</code></pre></figure>`, headings: [] }
  }
  if (format === 'page') {
    return { html: doc.body.split(/\n+/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join(''), headings: [] }
  }
  if (format === 'text') return { html: `<div class="plain-text">${esc(doc.body)}</div>`, headings: [] }
  return renderCodex(format === 'rst' ? rstToMarkdown(doc.body) : doc.body, opts)
}

/** What a turn of a session opens with, as a line for the margin: the words, not the wrappers tools put around them. */
function firstWords(text: string): string {
  const said = (t: string) => t.replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .split('\n').map((l) => l.replace(/[`*_#>~]+/g, ' ').replace(/\s+/g, ' ').trim()).filter((l) => /\p{L}{3}/u.test(l))
  // A turn that is nothing but a tool's notice is named by the notice.
  let lines = said(foldWrappers(text).replace(/<details>[\s\S]*?<\/details>/g, ' '))
  if (!lines.length) lines = said(text).filter((l) => !/^[\w-]+$/.test(l))
  const goal = lines.slice(0, 30).find((l) => /^(goal|task|objective)\s*:\s*\S/i.test(l))
  const line = goal ? goal.replace(/^[^:]+:\s*/, '') : lines.find((l) => !/^(the (note|messages?) below (was|were|is|are) (written|picked) by|caveat:)/i.test(l)) ?? lines[0] ?? ''
  return line.length > 72 ? line.slice(0, 70).replace(/\s+\S*$/, '') + '…' : line
}

interface ReaderPrefs { size: number; vellum: boolean }
const READER = 'miracle.lib.reader'
/** The page itself is drawn once and then left alone, so the marks a search leaves in it stay where they are. */
const Leaf = memo(function Leaf({ html, transcript }: { html: string; transcript: boolean }) {
  return <div className={transcript ? 'turns' : 'md codex'} dangerouslySetInnerHTML={{ __html: html }} />
})
const STOP = new Set('a an and are as at be by can do does for from how i in is it me my of on or our that the their this to us was we what when where which who why will with you your'.split(' '))

function Reader({ id }: { id: string }) {
  const owner = useHub((x) => isHubOwner(x.me))
  const [doc, setDoc] = useState<DocBody | null>(null)
  const [gone, setGone] = useState(false)
  const stacks = useLib((s) => s.stacks)
  const ribbon = useLib((s) => s.ribbons.find((r) => r.doc.id === id))
  const [prefs, setPrefs] = useState<ReaderPrefs>(() => kept.get<ReaderPrefs>(READER, { size: 1, vellum: false }))
  const [menu, setMenu] = useState(false)
  const [contents, setContents] = useState(false)
  const [active, setActive] = useState('')
  const [progress, setProgress] = useState(0)
  const [resumed, setResumed] = useState(false)
  const [find, setFind] = useState('')
  const [marks, setMarks] = useState<{ n: number; at: number }>({ n: 0, at: 0 })
  const [editingFile, setEditingFile] = useState<string | null>(null)
  const [people, setPeople] = useState<NotePerson[]>([])
  useEffect(() => { if (doc?.uploaded) api.notePeople().then(setPeople).catch(() => {}) }, [doc?.id, doc?.uploaded])
  const scroller = useRef<HTMLDivElement>(null)
  const article = useRef<HTMLElement>(null)
  const findBox = useRef<HTMLInputElement>(null)
  const landed = useRef('')
  const tick = useHub((s) => s.tick.library ?? 0)
  const qh = useQuery('h'), qs = useQuery('s'), qturn = useQuery('turn'), qfind = useQuery('find'), hashNow = useHash()

  // The page is drawn again only when the text itself changed, so a ribbon tied or a shelf dusted never loses your place.
  useEffect(() => { let live = true; api.doc(id).then((d) => { if (live) { setDoc((was) => (was && was.id === d.id && was.updatedAt === d.updatedAt && was.body === d.body && (was.backlinks?.length ?? 0) === (d.backlinks?.length ?? 0) ? was : d)); setGone(false) } }).catch(() => live && setGone(true)); return () => { live = false } }, [id, tick])
  useEffect(() => { useLib.setState({ last: id }) }, [id])
  useEffect(() => { if (doc) document.title = `${doc.title} · Scriptorium`; return () => { document.title = 'Miracle' } }, [doc?.title])
  const page = useMemo(() => (doc ? printPage(doc) : null), [doc])

  // Where this book stands: its shelf, and the books either side of it.
  const { prev, next } = useMemo(() => {
    for (const w of stacks?.wings ?? []) for (const s of w.shelves) {
      const i = s.books.findIndex((b) => b.id === id)
      if (i >= 0) return { prev: s.books[i - 1], next: s.books[i + 1] }
    }
    return { prev: undefined, next: undefined }
  }, [stacks, id])

  const savePrefs = (p: Partial<ReaderPrefs>) => setPrefs((old) => { const n = { ...old, ...p }; kept.set(READER, n); return n })
  const leave = useCallback(() => go('/library'), [])
  const headingEl = (hid: string) => article.current?.querySelector<HTMLElement>(`#${CSS.escape(hid)}`) ?? null
  const scrollTo = useCallback((el: HTMLElement | null, lit = true) => {
    if (!el || !scroller.current) return
    const top = el.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top + scroller.current.scrollTop - 76
    scroller.current.scrollTo({ top: Math.max(0, top) })
    if (lit) { el.classList.add('cited'); setTimeout(() => el.classList.remove('cited'), 4200) }
  }, [])

  // Find in this book: every place the words stand is marked, and Enter walks them.
  useEffect(() => {
    const root = article.current
    if (!root || !page) return
    for (const m of root.querySelectorAll('mark.found')) { const p = m.parentNode!; p.replaceChild(document.createTextNode(m.textContent ?? ''), m); p.normalize() }
    const want = find.trim()
    if (want.length < 2) { setMarks({ n: 0, at: 0 }); return }
    const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const words = want.split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w.toLowerCase()))
    const tries = [new RegExp(quote(want), 'gi'), ...(words.length > 1 || words[0] !== want ? [new RegExp(`(${words.map(quote).join('|')})`, 'gi')] : [])]
    let made = 0
    for (const re of tries) {
      if (!words.length && re !== tries[0]) break
      const walk = document.createTreeWalker(root.querySelector('.rd-text') ?? root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('.anchor, figcaption, .turn > header') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
      const nodes: Text[] = []
      for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text)
      for (const node of nodes) {
        const text = node.data
        re.lastIndex = 0
        let m: RegExpExecArray | null, last = 0
        const frag = document.createDocumentFragment()
        while ((m = re.exec(text)) !== null && made < 2000) {
          if (!m[0]) { re.lastIndex++; continue }
          frag.append(text.slice(last, m.index))
          const mark = document.createElement('mark'); mark.className = 'found'; mark.textContent = m[0]; frag.append(mark)
          last = m.index + m[0].length; made++
        }
        if (last) { frag.append(text.slice(last)); node.parentNode!.replaceChild(frag, node) }
      }
      if (made) break
    }
    setMarks({ n: made, at: 0 })
  }, [find, page])
  const step = (dir: 1 | -1) => {
    const all = [...(article.current?.querySelectorAll<HTMLElement>('mark.found') ?? [])]
    if (!all.length) return
    const at = (marks.at + dir + all.length) % all.length
    all.forEach((m) => m.classList.remove('cur'))
    all[at].classList.add('cur')
    scrollTo(all[at], false)
    setMarks({ n: all.length, at })
  }

  // Land where the address says: a heading, a passage a search or the Lector found, a turn, or where you left off.
  useLayoutEffect(() => {
    if (!page || !doc) return
    const key = `${id}|${qh}|${qs}|${qturn}|${qfind}|${hashNow}`
    if (landed.current === key) return
    const first = !landed.current.startsWith(`${id}|`)
    landed.current = key
    if (qfind !== null && qfind !== find) setFind(qfind)
    let target: HTMLElement | null = null
    if (hashNow) target = article.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(hashNow)}"]`) ?? headingEl(hashNow)
    if (!target && qturn) target = headingEl(`turn-${qturn}`)
    if (!target && qh) target = headingEl(`h-${qh}`)
    if (!target && qs) {
      const turn = /^Turn (\d+)/.exec(qs.split(' > ')[0])?.[1]
      const want = qs.split(' > ').pop()!.replace(/[`*_]/g, '').trim().toLowerCase()
      target = turn ? headingEl(`turn-${turn}`) : page.headings.map((h) => (h.text.toLowerCase() === want ? headingEl(h.id) : null)).find(Boolean) ?? null
    }
    if (target) { requestAnimationFrame(() => { scrollTo(target); if (qs || qh) cast({ verb: 'seal', to: target, silent: true }) }); return }
    if (!first) return
    const was = places()[id]
    if (was && was.y > 0.04 && was.y < 0.97 && !qfind) {
      requestAnimationFrame(() => { const el = scroller.current; if (el) { el.scrollTop = was.y * (el.scrollHeight - el.clientHeight); setResumed(true); setTimeout(() => setResumed(false), 7000) } })
    } else if (qfind) requestAnimationFrame(() => { const m = article.current?.querySelector<HTMLElement>('mark.found'); if (m) { m.classList.add('cur'); scrollTo(m, false) } })
  }, [page, id, qh, qs, qturn, qfind, hashNow])

  // As you read: how far you are, which heading you are under, and your place kept for next time.
  useEffect(() => {
    const el = scroller.current
    if (!el || !page || !doc) return
    let raf = 0, later = 0, at = -1
    const where = doc.place ? (doc.place.wingTitle === doc.place.shelfTitle ? doc.place.wingTitle : `${doc.place.wingTitle} · ${doc.place.shelfTitle}`) : doc.source
    // Your place is written down a moment after you stop moving, and when the book is put back: never before you have moved.
    const save = () => { clearTimeout(later); later = 0; if (at >= 0) keepPlace(id, { y: at, at: Date.now(), title: doc.title, where }) }
    const read = (moved = false) => {
      raf = 0
      const max = el.scrollHeight - el.clientHeight
      const y = max > 8 ? Math.min(1, el.scrollTop / max) : 1
      setProgress(y)
      const line = el.getBoundingClientRect().top + 110
      let cur = ''
      for (const h of page.headings) { const n = headingEl(h.id); if (n && n.getBoundingClientRect().top <= line) cur = h.id; else if (n) break }
      setActive(cur)
      if (moved) { at = y; clearTimeout(later); later = window.setTimeout(save, 300) }
    }
    const on = () => { if (!raf) raf = requestAnimationFrame(() => read(true)) }
    el.addEventListener('scroll', on, { passive: true })
    const t = setTimeout(read, 60)
    // A book opened and put straight back is still a book you opened: it goes on the lectern at its first page.
    const opened = setTimeout(() => { if (at < 0 && !places()[id]) keepPlace(id, { y: 0, at: Date.now(), title: doc.title, where }) }, 1500)
    return () => { el.removeEventListener('scroll', on); clearTimeout(t); clearTimeout(opened); cancelAnimationFrame(raf); if (later) save() }
  }, [page, id])
  // The contents follow you: the heading you are under is kept in view in the margin.
  useEffect(() => { document.querySelector('.rd-outline .on')?.scrollIntoView({ block: 'nearest' }) }, [active])

  const tie = async () => {
    if (ribbon) { await attempt(() => api.untieRibbon(id)); void useLib.getState().loadRibbons(); return }
    const at = page?.headings.find((h) => h.id === active)?.text
    const r = await attempt(() => api.tieRibbon(id, at))
    if (r) { cast({ verb: 'seal', to: '.rd-ribbon', silent: true }); void useLib.getState().loadRibbons() }
  }
  // Keys: Esc puts the book back, [ and ] take the next one along the shelf, r ties a ribbon, f finds.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.matches?.('input, textarea, select, [contenteditable]')
      if (e.metaKey || e.ctrlKey || e.altKey) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && findBox.current) { e.preventDefault(); findBox.current.focus(); findBox.current.select() } return }
      if (useHub.getState().palette || useHub.getState().compass) return
      if (e.key === 'Escape') { if (menu) setMenu(false); else if (contents) setContents(false); else if (typing) (t as HTMLInputElement).blur(); else leave(); return }
      if (typing) return
      if (e.key === '[' && prev) go(bookHref(prev.id))
      else if (e.key === ']' && next) go(bookHref(next.id))
      else if (e.key === 'r') void tie()
      else if (e.key === 'f') { e.preventDefault(); findBox.current?.focus() }
      else if (e.key === 't') scroller.current?.scrollTo({ top: 0 })
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  // Everything inside the page that can be pressed: links to other books, to headings, footnotes, copy buttons, far pictures.
  const onPage = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    if (pressCodex(e)) return
    const a = t.closest<HTMLAnchorElement>('a[href]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    const href = a.getAttribute('href')!
    if (href.startsWith('#')) {
      e.preventDefault()
      const frag = decodeURIComponent(href.slice(1))
      const el = article.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(frag)}"]`) ?? headingEl(frag)
      if (!el) return
      if (a.classList.contains('anchor') || a.classList.contains('turn-n')) {
        history.replaceState(null, '', `${location.pathname}#${frag}`)
        void navigator.clipboard?.writeText(location.href).then(() => useHub.getState().toast('The address of this passage is copied.'))
      }
      scrollTo(el)
    } else if (href.startsWith('/') && !a.target) { e.preventDefault(); go(href) }
  }
  const onPageKey = (e: React.KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).matches('.far-picture[data-src]')) { e.preventDefault(); (e.target as HTMLElement).click() } }

  if (gone) return <div className="lib-reader"><div className="rd-body"><Empty title="That book is not on the shelves." acts={<button className="primary" onClick={leave}>Back to the Stacks</button>}>It may have been moved, renamed or taken out of the library. Search for it by what it said.</Empty></div></div>
  if (!doc || !page) return <div className="lib-reader"><div className="rd-body"><div className="thinking rd-wait"><Eye busy queue={0} size={34} label="opening" /> opening…</div></div></div>

  const where = doc.place
  const outline = page.headings.length > 44 ? page.headings.filter((h) => h.level <= 2) : page.headings.filter((h) => h.level <= 3)
  const top = Math.min(...outline.map((h) => h.level), 6)
  const meta = Object.entries(doc.meta ?? {}).filter(([k]) => !['id', 'turns', 'keeper'].includes(k))
  const format = doc.format ?? 'markdown'
  return (
    <div className={`lib-reader size-${prefs.size} ${prefs.vellum ? 'vellum' : ''} f-${format}`}>
      <header className="rd-bar">
        <button className="ghost rd-back" onClick={leave} title="Put it back (Esc)"><Glyph name="back" size={15} /><span>Stacks</span></button>
        <nav className="rd-crumbs" aria-label="Where this book stands">
          {where && <><button className="ghost" onClick={() => { useLib.setState({ wing: where.wing, q: '' }); leave() }}><span data-own>{where.wingTitle}</span></button>{where.shelfTitle !== where.wingTitle && <><i>›</i><span data-own>{where.shelfTitle}</span></>}</>}
        </nav>
        <div className="spacer" />
        {resumed && <button className="chip resumed" onClick={() => { scroller.current?.scrollTo({ top: 0 }); setResumed(false) }}>Picked up where you left off<em>from the top</em></button>}
        <form className="rd-find" onSubmit={(e) => { e.preventDefault(); step(1) }} role="search">
          <Icon name="search" size={13} />
          <input ref={findBox} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); step(-1) } }} placeholder="Find in this book" aria-label="Find in this book" />
          {find.trim().length > 1 && <small>{marks.n ? `${marks.at + 1} of ${marks.n}` : 'none'}</small>}
          {find && <button type="button" className="ghost icon-btn" onClick={() => { setFind(''); if (qfind) history.replaceState(null, '', location.pathname + location.hash) }} aria-label="Clear"><Icon name="x" size={12} /></button>}
        </form>
        <button className="ghost icon-btn" disabled={!prev} onClick={() => prev && go(bookHref(prev.id))} title={prev ? `Before it on the shelf: ${prev.title} ( [ )` : 'The first book on its shelf'} aria-label="The book before it on the shelf"><Glyph name="back" /></button>
        <button className="ghost icon-btn" disabled={!next} onClick={() => next && go(bookHref(next.id))} title={next ? `After it on the shelf: ${next.title} ( ] )` : 'The last book on its shelf'} aria-label="The book after it on the shelf"><Glyph name="fwd" /></button>
        <button className={`ghost icon-btn rd-ribbon ${ribbon ? 'tied' : ''}`} onClick={() => void tie()} aria-pressed={!!ribbon} title={ribbon ? 'Take the ribbon out (r)' : 'Tie a ribbon here, to come back to (r)'} aria-label={ribbon ? 'Take the ribbon out' : 'Tie a ribbon here'}><Glyph name="ribbon" /></button>
        <div className="rd-menu">
          <button className="ghost icon-btn" onClick={() => setMenu(!menu)} aria-expanded={menu} title="How the page is set" aria-label="How the page is set"><Glyph name="type" /></button>
          {menu && <div className="rd-pop plaque" onMouseLeave={() => setMenu(false)}>
            <div className="seg" role="group" aria-label="Size of the text">{['Small', 'Book', 'Large'].map((n, i) => <button key={n} className={prefs.size === i ? 'on' : ''} aria-pressed={prefs.size === i} onClick={() => savePrefs({ size: i })}>{n}</button>)}</div>
            <div className="seg" role="group" aria-label="What the page is printed on"><button className={!prefs.vellum ? 'on' : ''} aria-pressed={!prefs.vellum} onClick={() => savePrefs({ vellum: false })}>Night</button><button className={prefs.vellum ? 'on' : ''} aria-pressed={prefs.vellum} onClick={() => savePrefs({ vellum: true })}>Vellum</button></div>
          </div>}
        </div>
        {outline.length > 1 && <button className="ghost icon-btn rd-contents-btn" onClick={() => setContents(!contents)} aria-expanded={contents} aria-label="Contents"><Glyph name="list" /></button>}
        <i className="rd-progress" style={{ '--f': progress } as React.CSSProperties} aria-hidden />
      </header>
      <div className="rd-body" ref={scroller}>
        <article className="rd-page" ref={article} onClick={onPage} onKeyDown={onPageKey}>
          {ribbon && <i className="page-ribbon" aria-hidden />}
          <header className="rd-head">
            <p className="rd-eyebrow">{where ? <><span data-own>{where.shelfTitle}</span>{where.label && <b data-own>{where.label}</b>}</> : doc.source}{doc.version && <em>{`for ${doc.version}`}</em>}</p>
            <h1 data-own>{doc.title}</h1>
            <p className="rd-facts">
              <button className="ghost path" data-own title="Copy this path" onClick={() => void navigator.clipboard?.writeText(doc.path).then(() => useHub.getState().toast('The path is copied.'))}>{doc.path}</button>
              <span>{page.turns ? `${page.turns} turns · ` : ''}{`${count(doc.words ?? 0)} words · ${minutes(doc.words ?? 0)} min`}</span>
              <span>{`written ${since(doc.updatedAt)}`}</span>
              {doc.home && <a className="chip" {...linkProps(doc.home.href)}><Glyph name="out" size={12} />{doc.home.kind === 'artifact' ? 'Open the page itself' : doc.home.kind === 'rung' ? 'Open the rung on the Ladder' : doc.home.kind === 'spec' ? 'Open the spec on the Ladder' : 'Open the note in Orison'}</a>}
              <button className="chip" title="Wrap a selected passage (or this book) in a wax-sealed Parcel on the Hearth" onClick={async () => {
                const sel = window.getSelection()?.toString().trim()
                const passage = sel || doc.excerpt || doc.body.slice(0, 320).trim()
                const quoted = passage ? passage.slice(0, 1200).split('\n').map((l) => `> ${l}`).join('\n') + `\n\n— *${doc.title}*` : `Tucked *${doc.title}* inside for you.`
                if (await attempt(() => api.sendHearthParcel({
                  title: sel ? `A line from “${doc.title}”` : `From the Scriptorium: ${doc.title}`,
                  body: quoted,
                  kind: 'passage',
                  ref: { kind: 'doc', id: doc.id, title: doc.title },
                }), 'Sealed as a Parcel on the Hearth.')) {
                  toll(310); useHub.getState().refresh('hearth')
                }
              }}><Icon name="seal" size={12} /> Seal as Parcel</button>
              {doc.uploaded && doc.access === 'owner' && people.map((p) => {
                const cur = doc.shared?.find((s) => s.with === p.username)
                return (
                  <button key={p.username} className={`chip ${cur ? 'lit' : ''}`} title={cur ? `Shared with ${p.name} (${cur.can}). Press to change or unshare.` : `Share this book with ${p.name}`} onClick={async () => {
                    const others = (doc.shared ?? []).filter((s) => s.with !== p.username)
                    const next: NoteShare[] = !cur ? [...others, { with: p.username, can: 'edit' }] : cur.can === 'edit' ? [...others, { with: p.username, can: 'view' }] : others
                    const updated = await attempt(() => api.shareLibraryDoc(doc.id, next), !cur ? `Shared with ${p.name} (can edit).` : cur.can === 'edit' ? `${p.name} now has read-only access.` : `Unshared from ${p.name}.`)
                    if (updated) { setDoc(updated); void useLib.getState().load() }
                  }}>
                    <Icon name="people" size={12} /> <span data-own>{cur ? `Shared with ${p.name} (${cur.can})` : `Share with ${p.name}`}</span>
                  </button>
                )
              })}
              {doc.uploaded && doc.access && doc.access !== 'owner' && (
                <button className="chip" onClick={async () => {
                  if (await attempt(() => api.leaveLibraryDoc(doc.id), 'Removed from your shared shelf.')) {
                    await useLib.getState().load(); leave()
                  }
                }}>Step out of shared book</button>
              )}
              {doc.uploaded && (doc.access === 'owner' || doc.access === 'edit') && (
                <button className="chip" onClick={() => setEditingFile(editingFile === null ? doc.body : null)}>
                  {editingFile !== null ? 'Close editor' : 'Edit text'}
                </button>
              )}
              {doc.system && doc.keeper && doc.keeper !== 'source' && owner && (
                <button className="chip" onClick={() => setEditingFile(editingFile === null ? doc.body : null)}>
                  {editingFile !== null ? 'Close editor' : 'Edit text'}
                </button>
              )}
              {doc.system && <a className="chip" {...linkProps(shelfHref(doc.system))} title="The shelf this book stands on: its commands, facts and other books"><Icon name="library" size={12} /><span>Its shelf</span></a>}
              {doc.system && <span className="rd-nature">
                <b>{doc.record ? 'A record' : 'Kept current'}</b>{doc.natureWhy ? <span data-own>{`: ${doc.natureWhy}.`}</span> : '.'}{doc.record ? ' It stands as written and is never marked behind.' : ' The Librarian checks it against what it describes.'}
                {owner && <button className="ghost" onClick={async () => { const r = await attempt(() => api.setNature(doc.id, !doc.record), doc.record ? 'From now on this book is kept current.' : 'This book is a record: it stands as written.'); if (r) { setDoc(await api.doc(doc.id)); void useLib.getState().load() } }}>{doc.record ? 'No, keep it current' : 'No, it is a record'}</button>}
              </span>}
              {doc.system && doc.keeper && <span className="rd-keeper">{doc.keeper === 'librarian' ? 'Kept by the Librarian: it rewrites this book on its rounds.' : doc.keeper === 'you' ? 'Yours: the Librarian proposes changes and you accept them.' : 'Read where it lives; the hub never writes this file.'}</span>}
              {doc.uploaded && doc.access === 'owner' && (
                <button className="chip red" onClick={async () => {
                  if (await attempt(() => api.deleteLibraryFile(doc.id), `“${doc.title}” was taken off your shelf.`)) {
                    await useLib.getState().load(); leave()
                  }
                }}>Delete file</button>
              )}
            </p>
            {editingFile !== null && (
              <form className="hearth-compose plaque" style={{ marginTop: 12 }} onSubmit={async (e) => {
                e.preventDefault()
                if (doc.system && !doc.uploaded) {
                  const kept = await attempt(() => api.writeSystemBook(doc.system!, doc.path, { content: editingFile, title: doc.title, keeper: doc.keeper === 'librarian' ? 'librarian' : 'you' }), 'Saved. The old text is kept in the shelf’s history.')
                  if (kept) { setEditingFile(null); setDoc(await api.doc(doc.id)); void useLib.getState().load() }
                  return
                }
                const updated = await attempt(() => api.updateLibraryFile(doc.id, { content: editingFile }), 'Saved to shelf.')
                if (updated) { setDoc(updated); setEditingFile(null); void useLib.getState().load() }
              }}>
                <textarea rows={14} value={editingFile} onChange={(e) => setEditingFile(e.target.value)} style={{ fontFamily: 'var(--mono)', fontSize: '.86rem' }} />
                <div className="hearth-compose-acts">
                  <button className="primary">Save changes</button>
                  <button type="button" className="ghost" onClick={() => setEditingFile(null)}>Cancel</button>
                </div>
              </form>
            )}
            {doc.stale && <p className="rd-stale">This is older than what it describes{doc.version ? `: it was written for ${doc.version}` : ''}. Read it as history.</p>}
            {format === 'page' && <p className="rd-note">These are the words of an Epiphany page, kept here so search and the Lector can find them. The page itself has the layout.</p>}
            {meta.length > 0 && <dl className="colophon">{meta.map(([k, v]) => <div key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd data-own>{Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v)}</dd></div>)}</dl>}
          </header>
          <div className="rd-text"><Leaf html={page.html} transcript={format === 'transcript'} /></div>
          <footer className="rd-end">
            <p className="finis" aria-hidden>✠</p>
            {(prev || next) && <nav className="beside" aria-label="Beside it on the shelf">
              {prev ? <a {...linkProps(bookHref(prev.id))}><small>Before it on the shelf</small><b data-own>{prev.label ? `${prev.label} · ` : ''}{prev.title}</b></a> : <span />}
              {next ? <a className="after" {...linkProps(bookHref(next.id))}><small>After it on the shelf</small><b data-own>{next.label ? `${next.label} · ` : ''}{next.title}</b></a> : <span />}
            </nav>}
            {!!doc.backlinks?.length && <div className="cited-by"><h4>Cited by</h4><ul>{doc.backlinks.map((b) => <li key={b.id}><a {...linkProps(bookHref(b.id))}><Icon name="library" size={13} /><span data-own>{b.title}</span><small data-own>{b.path}</small></a></li>)}</ul></div>}
            <Related kind="doc" id={doc.id} bare />
          </footer>
        </article>
        <aside className={`rd-margin ${contents ? 'open' : ''}`} onClick={(e) => { if ((e.target as HTMLElement).closest('.rd-outline button')) setContents(false) }}>
          {outline.length > 1 && <nav className="rd-outline" aria-label="Contents">
            <h4>{format === 'transcript' ? 'What was asked' : 'Contents'}</h4>
            <ol>{outline.map((h, i) => <li key={h.id} className={`l${Math.min(3, h.level - top)} ${active === h.id ? 'on' : ''}`}><button className="ghost" onClick={() => scrollTo(headingEl(h.id))} title={h.text}>{format === 'transcript' && <em>{i + 1}</em>}<span data-own>{h.text}</span></button></li>)}</ol>
          </nav>}
          <AskHere doc={doc} />
          <MarginaliaPane doc={doc} activeHeading={page.headings.find((h) => h.id === active)?.text} />
        </aside>
      </div>
    </div>
  )
}

/** The Lector, asked about the book that is open. */
function AskHere({ doc }: { doc: DocBody }) {
  const [q, setQ] = useState('')
  const [state, setState] = useState<{ q: string; answer: LectorAnswer | null } | null>(null)
  const ask = async () => {
    const question = q.trim()
    if (!question) return
    setState({ q: question, answer: null })
    const a = await useLib.getState().ask(question, doc.id)
    setState(a ? { q: question, answer: a } : null)
  }
  return (
    <section className="ask-here">
      <h4>Ask the Lector</h4>
      <form onSubmit={(e) => { e.preventDefault(); void ask() }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="A question about this book" aria-label="Ask the Lector about this book" />
        <button className="ghost icon-btn" disabled={!q.trim() || (!!state && !state.answer)} aria-label="Ask"><Icon name="send" size={14} /></button>
      </form>
      {state && <div className="ask-answer" aria-live="polite">{state.answer ? <Answer answer={state.answer} /> : <div className="thinking"><Eye busy queue={0} size={26} label="reading" /> reading…</div>}</div>}
    </section>
  )
}

/** Add a personal markdown/text/rst file straight onto your personal Scriptorium shelf (optionally shared). */
function AddLibraryFileForm({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [folder, setFolder] = useState('')
  const [filename, setFilename] = useState('')
  const [content, setContent] = useState('')
  const [people, setPeople] = useState<NotePerson[]>([])
  const [shareWith, setShareWith] = useState<Record<string, 'view' | 'edit'>>({})
  useEffect(() => { api.notePeople().then(setPeople).catch(() => {}) }, [])

  const onPickFile = async (file?: File | null) => {
    if (!file) return
    const text = await file.text()
    setFilename(file.name)
    if (!title) setTitle(file.name.replace(/\.(md|markdown|txt|rst)$/i, '').replace(/[-_]+/g, ' '))
    setContent(text)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!content.trim()) return
    const shared: NoteShare[] = Object.entries(shareWith).map(([w, can]) => ({ with: w, can }))
    const doc = await attempt(
      () => api.saveLibraryFile({
        title: title.trim() || undefined,
        filename: filename.trim() || undefined,
        folder: folder.trim() || undefined,
        content,
        shared: shared.length ? shared : undefined,
      }),
      'Placed on your shelf.',
    )
    if (doc) {
      await useLib.getState().load()
      onClose()
      go(bookHref(doc.id))
    }
  }

  return (
    <form className="hearth-compose plaque" style={{ marginBottom: 16 }} onSubmit={submit}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <b>Put a file on your personal shelf</b>
        <label className="chip" style={{ cursor: 'pointer', flexDirection: 'row' }}>
          <Icon name="plus" size={12} /> Choose .md / .txt / .rst from disk
          <input type="file" accept=".md,.markdown,.txt,.rst,text/plain,text/markdown" style={{ display: 'none' }} onChange={(e) => void onPickFile(e.target.files?.[0])} />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ flex: 2, minWidth: 200 }}>
          <span>Title</span>
          <input required value={title} placeholder="Grandma’s sourdough notes" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label style={{ flex: 1, minWidth: 150 }}>
          <span>Shelf folder (optional)</span>
          <input value={folder} placeholder="Recipes, Books, Trips…" onChange={(e) => setFolder(e.target.value)} />
        </label>
      </div>
      <label>
        <span>Contents (Markdown or plain text)</span>
        <textarea required rows={8} value={content} placeholder="# Title&#10;&#10;Write or paste here, or pick a file from disk above…" onChange={(e) => setContent(e.target.value)} />
      </label>
      {people.length > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <small className="dim">Share right away:</small>
          {people.map((p) => {
            const cur = shareWith[p.username]
            return (
              <button key={p.username} type="button" className={`chip ${cur ? 'lit' : ''}`} onClick={() => {
                const next = { ...shareWith }
                if (!cur) next[p.username] = 'edit'
                else if (cur === 'edit') next[p.username] = 'view'
                else delete next[p.username]
                setShareWith(next)
              }}>
                <Icon name="people" size={12} /> <span data-own>{cur ? `${p.name} (${cur})` : p.name}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className="hearth-compose-acts">
        <button className="primary" disabled={!content.trim()}>Place on shelf</button>
        <button type="button" className="ghost" onClick={onClose}>Never mind</button>
      </div>
    </form>
  )
}

/** Marginalia: margin notes pencilled into a book. On a shared book, both partners see each other's notes. */
function MarginaliaPane({ doc, activeHeading }: { doc: DocBody; activeHeading?: string }) {
  const tick = useHub((s) => s.tick.library ?? 0)
  const me = useHub((s) => s.me)
  const myUsername = me?.user?.username ?? me?.actor.id ?? ''
  const [list, setList] = useState<Marginalia[]>([])
  const [quote, setQuote] = useState('')
  const [body, setBody] = useState('')
  const [openForm, setOpenForm] = useState(false)

  const load = () => { api.marginalia(doc.id).then(setList).catch(() => setList([])) }
  useEffect(load, [doc.id, tick])

  const grabSelection = () => {
    const sel = window.getSelection()?.toString().trim()
    if (sel) setQuote(sel.slice(0, 360))
    setOpenForm(true)
  }

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!body.trim()) return
    const m = await attempt(
      () => api.addMarginalia(doc.id, { heading: activeHeading, quote: quote.trim() || undefined, body: body.trim() }),
      'Pencilled in the margin.',
    )
    if (m) { setBody(''); setQuote(''); setOpenForm(false); load() }
  }

  return (
    <section className="marginalia-sec" aria-label="Marginalia">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <h4><Word id="marginalia" bare>Marginalia</Word>{list.length ? ` · ${list.length}` : ''}</h4>
        <button type="button" className="chip" onClick={() => (openForm ? setOpenForm(false) : grabSelection())}>
          <Icon name={openForm ? 'x' : 'plus'} size={11} /> {openForm ? 'Close' : 'Pencil a note'}
        </button>
      </div>
      {list.length > 0 && (
        <ul className="marginalia-list">
          {list.map((m) => (
            <li key={m.id} className="marginalia-item">
              <header>
                <span><b data-own>{m.authorName}</b>{m.heading ? <span data-own>{` · § ${m.heading}`}</span> : ''}</span>
                <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                  <time>{ago(m.createdAt)}</time>
                  {(m.author === myUsername || doc.access === 'owner') && (
                    <button type="button" className="ghost icon-btn" aria-label="Erase margin note" onClick={async () => { if (await attempt(() => api.removeMarginalia(doc.id, m.id))) load() }}>
                      <Icon name="x" size={11} />
                    </button>
                  )}
                </span>
              </header>
              {m.quote && <blockquote data-own>“{m.quote}”</blockquote>}
              <div data-own>{m.body}</div>
            </li>
          ))}
        </ul>
      )}
      {openForm && (
        <form className="marginalia-form" onSubmit={add}>
          {quote ? (
            <div style={{ fontSize: '.78rem', color: 'var(--bone-3)', display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <span data-own>“{quote.slice(0, 90)}{quote.length > 90 ? '…' : ''}”</span>
              <button type="button" className="ghost tiny" onClick={() => setQuote('')}>clear quote</button>
            </div>
          ) : (
            <button type="button" className="ghost tiny" style={{ alignSelf: 'flex-start' }} onClick={grabSelection}>
              Quote selected text
            </button>
          )}
          <textarea autoFocus required rows={3} value={body} placeholder="Write a note in the margin…" onChange={(e) => setBody(e.target.value)} />
          <button className="primary tiny" style={{ alignSelf: 'flex-start' }}>Leave in margin</button>
        </form>
      )}
      {!list.length && !openForm && <p className="dim" style={{ fontSize: '.8rem', marginTop: 6 }}>Highlight any line and pencil a thought in the margin.</p>}
    </section>
  )
}

// ── vendor shelves: manuals fetched from their makers (owners) ──────────────
const shelfWhere = (x: Shelf) => (x.source.kind === 'git' ? x.source.url.replace(/^https:\/\//, '').replace(/\.git$/, '') : x.source.dir)
function VendorShelves({ reindexed }: { reindexed: () => void }) {
  const [list, setList] = useState<Shelf[] | null>(null)
  const [busy, setBusy] = useState('')
  const [adding, setAdding] = useState<{ title: string; url: string; paths: string } | null>(null)
  const load = () => api.shelves().then(setList).catch(() => setList(null))
  useEffect(() => { void load() }, [])
  if (!list) return null
  const cfg = (x: Shelf) => ({ id: x.id, title: x.title, source: x.source, version: x.version, versionCommand: x.versionCommand, refTemplate: x.refTemplate, enabled: x.enabled })
  const fetchIt = async (x: Shelf) => {
    setBusy(x.id)
    const r = await attempt(() => api.fetchShelf(x.id))
    setBusy('')
    if (r) { useHub.getState().toast(`${x.title}: ${r.docs} ${r.docs === 1 ? 'document' : 'documents'} on the shelf${r.version ? `, as of ${r.version}` : ''}.`); reindexed() }
    void load()
  }
  const put = async (next: Partial<Shelf>[], said: string) => { const r = await attempt(() => api.saveShelves(next), said); if (r) { setList(r); reindexed() } return !!r }
  const add = async () => {
    if (!adding) return
    const id = adding.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    const paths = adding.paths.split(',').map((x) => x.trim()).filter(Boolean)
    if (await put([...list.map(cfg), { id, title: adding.title.trim(), source: { kind: 'git', url: adding.url.trim(), paths: paths.length ? paths : ['docs'] }, enabled: false }], 'The shelf is added. Fetch it to fill it.')) setAdding(null)
  }
  return (
    <section className="vendor-shelves">
      <p className="dim vendor-say">The documentation of tools this machine runs, copied from their makers so the Lector can cite it. Nothing is fetched until you ask. <button className="chip" onClick={() => setAdding(adding ? null : { title: '', url: '', paths: '' })}><Icon name="plus" size={12} /> a shelf</button></p>
      {adding && (
        <form className="shelf-add plaque" onSubmit={(e) => { e.preventDefault(); void add() }}>
          <label><span>Name</span><input autoFocus required value={adding.title} placeholder="ComfyUI" onChange={(e) => setAdding({ ...adding, title: e.target.value })} /></label>
          <label><span>Git address</span><input required type="url" pattern="https://.*" value={adding.url} placeholder="https://github.com/…/docs.git" onChange={(e) => setAdding({ ...adding, url: e.target.value })} /></label>
          <label><span>Folders</span><input value={adding.paths} placeholder="docs (separate several with commas)" onChange={(e) => setAdding({ ...adding, paths: e.target.value })} /></label>
          <div className="acts"><button className="primary">Add the shelf</button><button type="button" className="ghost" onClick={() => setAdding(null)}>Never mind</button><small className="dim">Only public https addresses. The hub copies the named folders and nothing else.</small></div>
        </form>
      )}
      <ul className="rows shelf-rows">
        {list.map((x) => (
          <li key={x.id} className={`row shelf-line ${x.fetched ? 'full' : ''}`}>
            <div>
              <b data-own>{x.title}</b>
              <small><span data-own>{shelfWhere(x)}</span>{x.fetched ? ` · fetched ${since(x.fetchedAt)}${x.effectiveVersion ?? x.fetchedVersion ? ` · for ${x.effectiveVersion ?? x.fetchedVersion}` : ''}${x.commit ? ` · ${x.commit.slice(0, 7)}` : ''}` : ' · not fetched yet'}</small>
              {x.fetched && x.installedVersion && x.fetchedVersion && x.installedVersion !== x.fetchedVersion && <small className="shelf-drift">{`You now run ${x.installedVersion}. Fetch again to match it.`}</small>}
              {x.lastError && <small className="shelf-error" data-own>{x.lastError}</small>}
            </div>
            <span className="meta">
              <button className={x.fetched ? 'ghost' : ''} disabled={busy === x.id} onClick={() => void fetchIt(x)}>{busy === x.id ? 'Fetching…' : x.fetched ? 'Fetch again' : 'Fetch'}</button>
              <button className="ghost icon-btn" title="Take this shelf down" aria-label={`Take down the ${x.title} shelf`} onClick={() => void put(list.filter((y) => y.id !== x.id).map(cfg), 'The shelf is taken down.')}><Icon name="x" size={13} /></button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
