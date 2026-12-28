// Orison: the note app. A note says what it is for with one tap (thought, note, topic, work), and only the last
// of those ever becomes work. Everything else here is what a note app owes its owner: find it, file it, pin it,
// link it, get it back.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type Lookup, type Note, type NoteAction, type NoteMerge, type NoteOutput, type Refined, type NoteDetail, type NoteKind, type NoteSummary, type NotesMeta, type NotePerson, type NoteShare, type NoteVersion, type TrashedNote, type Whisper } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { Md, toggleTask } from '../md'
import { back, go, linkProps, usePath } from '../router'
import { Sheet, SheetRow } from '../mobile'
import { stash, stashed, tick as buzz, useKeyboard, usePhone } from '../phone'
import { Blocks, type BlocksHandle } from './orison/Blocks'
import { countTasks, dropDone, uncheckAll, type Block, type BlockKind } from './orison/blockDoc'
import { NoteList, tidy, type RowDeed } from './orison/List'
import { NEW_LIST } from './orison/Home'
import { Desk } from './orison/Desk'
import { Empty, PageHead } from '../shell'
import { HoldSeal, Icon } from '../sigils'
import { plain } from '../skin'
import { ago, since, attempt, useHub } from '../store'
import { Related } from './parts'
import { DrafterModal, ForumModal } from './TalentUI'

export const KINDS: { id: NoteKind; label: string; many: string; hint: string }[] = [
  { id: 'thought', label: 'Thought', many: 'Thoughts', hint: 'Kept, and nothing more. Nothing is done with it and nothing nags you about it.' },
  { id: 'note', label: 'Note', many: 'Notes', hint: 'Something to keep. It joins the library, so search and the Lector can find and quote it.' },
  { id: 'topic', label: 'Topic', many: 'Topics', hint: 'Something to look into. Gathering assembles a page about it from your library, Wikipedia and any links you paste here.' },
  { id: 'work', label: 'Work', many: 'Work', hint: 'Something to be done. Sending it hands it to the Voice, which routes it to the right project.' },
]
type Lens = 'all' | `kind:${NoteKind}` | 'shared' | 'pinned' | 'reminders' | 'archive' | 'trash' | `tag:${string}` | `book:${string}`
const lensQuery = (l: Lens): Parameters<typeof api.notes>[0] =>
  l.startsWith('kind:') ? { kind: l.slice(5) } : l === 'shared' ? { shared: 1 } : l === 'pinned' ? { pinned: 1 } : l === 'reminders' ? { reminders: 1 } : l === 'archive' ? { archived: 1 } : l.startsWith('tag:') ? { tag: l.slice(4) } : l.startsWith('book:') ? { notebook: l.slice(5) } : {}
const lensName = (l: Lens) => l === 'all' ? 'All' : l.startsWith('kind:') ? KINDS.find((k) => k.id === l.slice(5))!.many : l === 'shared' ? 'Shared' : l === 'pinned' ? 'Pinned' : l === 'reminders' ? 'Reminders' : l === 'archive' ? 'Archive' : l === 'trash' ? 'Trash' : l.startsWith('tag:') ? '#' + l.slice(4) : l.slice(5)
const NONE: NoteSummary[] = []
const NOBODY: NotePerson[] = []
/** How a person is called here: by their name, or by their username when the list does not know them. */
const called = (people: NotePerson[], username?: string) => people.find((p) => p.username.toLowerCase() === username?.toLowerCase())?.name ?? username ?? 'someone'
const listed = (names: string[]) => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
/** Whose note it is, when that is worth saying: "from Ash" on one shared with you, "with Wren" on one you share. */
export const sharedWith = (n: Pick<NoteSummary, 'owner' | 'shared' | 'access'>, people: NotePerson[]) =>
  n.access && n.access !== 'owner' ? `from ${called(people, n.owner)}` : n.shared?.length ? `with ${listed(n.shared.map((s) => called(people, s.with)))}` : ''
export const due = (n: { remindAt?: string }) => !!n.remindAt && Date.parse(n.remindAt) <= Date.now()
export const whenText = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** A note that is being written but has not been kept yet. Nothing is made on the hub until there are words. */
export const NEW = '~new'
let draftKey = 1
/** A note that began as a draft keeps the page it was begun on, so the cursor and the keyboard never blink. */
const begunAs = new Map<string, string>()

/** The knot on the rope says what kind of note hangs there. */
export const Knot = ({ n }: { n: Pick<NoteSummary, 'kind' | 'sentAt' | 'gather'> }) => <i className={`knot k-${n.kind} ${n.sentAt ? 'is-sent' : ''} ${n.gather ? 'g-' + n.gather.state : ''}`} />

/** A phone has its own list and its own way round it; a desk has the navigator (orison/Desk.tsx). */
export function Orison() {
  return usePhone() ? <OrisonPhone /> : <OrisonDesk />
}

function OrisonDesk() {
  const id = usePath().slice(1).join('/')
  return <Desk id={id} editor={(d) => <Editor key={id === NEW ? `~${draftKey}` : begunAs.get(id) ?? id} id={id} meta={d.meta} people={d.people} changed={d.changed} setLens={d.setLens} seed={d.seed} />} />
}

function OrisonPhone() {
  const path = usePath()
  const id = path.slice(1).join('/')
  const tick = useHub((s) => (s.tick.note ?? 0) + (s.tick.gather ?? 0))
  const [lens, setLensRaw] = useState<Lens>(() => (sessionStorage.getItem('miracle.orison.lens') as Lens) || 'all')
  const setLens = (l: Lens) => { sessionStorage.setItem('miracle.orison.lens', l); setLensRaw(l) }
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const who = useHub((s) => s.me?.actor.id)
  const [list, setList] = useState<NoteSummary[] | null>(() => (lens === 'all' ? stashed<NoteSummary[]>(who, 'notes') : null))
  const [trash, setTrash] = useState<TrashedNote[]>([])
  const [meta, setMeta] = useState<NotesMeta | null>(null)
  const [people, setPeople] = useState<NotePerson[]>(NOBODY)
  useEffect(() => { api.notePeople().then(setPeople).catch(() => {}) }, [])
  const [mine, setMine] = useState(0) // bumped after something done on this page, so the list follows at once
  const bump = useCallback(() => setMine((n) => n + 1), [])

  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 180); return () => clearTimeout(t) }, [q])
  useEffect(() => {
    let live = true
    api.notesMeta().then((m) => live && setMeta(m)).catch(() => {})
    if (lens === 'trash' && !dq) api.noteTrash().then((t) => live && setTrash(t)).catch(() => live && setTrash([]))
    else api.notes(dq ? { q: dq } : lensQuery(lens)).then((l) => { if (!live) return; setList(l); if (!dq && lens === 'all') stash(who, 'notes', l.slice(0, 60)) }).catch(() => live && setList((was) => was ?? NONE))
    return () => { live = false }
  }, [lens, dq, tick, mine])

  const create = async (body = '', kind?: NoteKind) => {
    cast({ verb: 'summon' })
    const k = kind ?? (lens.startsWith('kind:') ? (lens.slice(5) as NoteKind) : undefined)
    const n = await attempt(() => api.createNote({ body, ...(k && k !== 'thought' ? { kind: k } : {}), ...(lens.startsWith('book:') ? { notebook: lens.slice(5) } : {}), ...(lens.startsWith('tag:') ? { tags: [lens.slice(4)] } : {}) }))
    bump()
    return n
  }
  const today = async () => { const n = await attempt(() => api.today()); if (n) { bump(); go('/orison/' + n.id) } }
  const shown = lens === 'trash' && !dq ? [] : list ?? NONE
  const toast = useHub((s) => s.toast)
  const [filter, setFilter] = useState(false)
  const [held, setHeld] = useState<NoteSummary | null>(null)
  // What a swipe or a long press on a card does. The list moves at once; the hub is told behind it.
  const deed = async (n: NoteSummary, what: 'pin' | 'archive' | 'trash') => {
    if (what === 'pin') { setList((l) => l && l.map((x) => (x.id === n.id ? { ...x, pinned: !n.pinned } : x))); await attempt(() => api.saveNote(n.id, { pinned: !n.pinned })) }
    if (what === 'archive') {
      setList((l) => l && (lens === 'archive' || !n.archived ? l.filter((x) => x.id !== n.id) : l))
      if (await attempt(() => api.saveNote(n.id, { archived: !n.archived }))) toast(n.archived ? 'Back among your notes.' : 'Archived. Search still finds it.', 'info', { label: 'Undo', run: () => void api.saveNote(n.id, { archived: n.archived }).then(bump) })
    }
    if (what === 'trash') {
      setList((l) => l && l.filter((x) => x.id !== n.id))
      if (await attempt(() => api.deleteNote(n.id))) toast('Moved to the trash.', 'info', { label: 'Undo', run: () => void api.restoreNote(n.id).then(bump) })
    }
    bump()
  }
  const rowAct = useRef((n: NoteSummary, what: RowDeed) => {})
  rowAct.current = (n, what) => { if (what === 'menu') setHeld(n); else void deed(n, what) }
  const onRow = useRef((n: NoteSummary, what: RowDeed) => rowAct.current(n, what)).current
  const withWhom = (n: NoteSummary) => sharedWith(n, people)
  {
    const side = /^(kind:|archive|trash|tag:)/.test(lens)
    const pick = (l: Lens) => { setQ(''); setLens(l); setFilter(false); buzz(4) }
    const pill = (l: Lens, label = lensName(l), n?: number, icon?: string) => <button key={l} className={`pill ${lens === l && !dq ? 'on' : ''}`} aria-pressed={lens === l && !dq} onClick={() => pick(l)}>{icon && <Icon name={icon} size={14} />}<span data-own={l.startsWith('book:') || l.startsWith('tag:') ? true : undefined}>{label}</span>{n ? <em>{n}</em> : null}</button>
    return (
      <div className={`split orison ph ${id ? 'has-detail' : ''}`}>
        <aside className="list-pane ph-list phone-scroll">
          <header className="ph-head">
            <h1>Orison</h1>
            <button className="ghost ph-today" onClick={() => void today()} title="Opens today’s daily note. It is made if it is not there yet."><Icon name="hour" size={16} /> Today</button>
          </header>
          <div className="ph-search">
            <Icon name="search" size={18} />
            <input type="search" enterKeyHint="search" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search notes" />
            {q && <button className="ghost icon-btn" aria-label="Clear the search" onClick={() => setQ('')}><Icon name="x" size={16} /></button>}
          </div>
          <div className="ph-lenses" role="group" aria-label="Which notes to show">
            {pill('all')}
            {(!!meta?.shared || lens === 'shared') && pill('shared', 'Shared', meta?.shared, 'people')}
            {(!!meta?.pinned || lens === 'pinned') && pill('pinned', 'Pinned', undefined, 'pin')}
            {(!!meta?.reminders || lens === 'reminders') && pill('reminders', 'Reminders', meta?.due || undefined, 'bell')}
            {meta?.notebooks.map((b) => pill(`book:${b.name}`, b.name, undefined, 'book'))}
            {side && pill(lens)}
            <button className={`pill more ${filter ? 'on' : ''}`} aria-expanded={filter} onClick={() => setFilter(true)}><Icon name="filter" size={14} /><span>More</span></button>
          </div>
          {lens === 'trash' && !dq ? (
            <ul className="cards trash-cards">
              {trash.map((t) => (
                <li key={t.id} className="card-wrap"><div className="card trashed"><b className="card-title" data-own>{t.title || 'Untitled'}</b><p className="card-text" data-own>{tidy(t.excerpt, t.title).text || 'Empty'}</p>
                  <span className="card-foot"><time>deleted {ago(t.deletedAt)}</time><button className="small" onClick={async () => { const n = await attempt(() => api.restoreNote(t.id), 'Taken back out of the trash.'); bump(); if (n) { setLens('all'); go('/orison/' + n.id) } }}>Take back</button></span></div></li>
              ))}
              {!trash.length && <Empty title="The trash is empty." script="nothing lost">A deleted note waits here until you empty the trash.</Empty>}
              {trash.length > 0 && <li className="trash-foot"><small>Emptying cannot be undone.</small><HoldSeal small label={`Empty the trash (${trash.length})`} onSeal={async () => { await attempt(() => api.emptyTrash(), 'The trash is empty.'); bump() }} /></li>}
            </ul>
          ) : !list ? (
            <ul className="cards ghost-cards" aria-hidden>{[0, 1, 2, 3].map((k) => <li key={k} className="card-wrap"><div className="card"><b /><p /><p /></div></li>)}</ul>
          ) : shown.length ? (
            <NoteList notes={shown} people={people} query={dq} grouped={lens === 'all' || lens.startsWith('book:') || lens === 'shared'} shared={withWhom} act={onRow} />
          ) : dq ? (
            <Empty title="No note says that." script="not found" acts={<button className="primary" onClick={() => void create(dq).then((n) => n && go('/orison/' + n.id))}>Start a note with “{dq.slice(0, 30)}”</button>}>Search looks through every note, the archive included.</Empty>
          ) : (
            <div className="ph-first">
              <svg viewBox="0 0 120 96" width="132" height="106" aria-hidden><rect x="22" y="10" width="76" height="76" rx="12" /><path d="M36,32H50M36,48H84M36,62H70" /><path className="tick" d="M60,28L66,34L78,22" /></svg>
              <h3>{lens === 'all' ? 'Nothing written yet.' : `Nothing under ${lensName(lens)}.`}</h3>
              <p>{lens === 'all' ? 'Tap the plus below and start typing. A shopping list, a thought, anything. It is kept as you write.' : 'Notes you put here will show up in this list.'}</p>
              <button className="primary" onClick={() => go('/orison/' + NEW)}><Icon name="plus" size={16} /> New note</button>
            </div>
          )}
        </aside>
        {id ? <Editor key={id === NEW ? `~${draftKey}` : begunAs.get(id) ?? id} id={id} meta={meta} people={people} changed={bump} setLens={setLens}
          seed={{ ...(lens.startsWith('kind:') && lens !== 'kind:thought' ? { kind: lens.slice(5) as NoteKind } : {}), ...(lens.startsWith('book:') ? { notebook: lens.slice(5) } : {}), ...(lens.startsWith('tag:') ? { tags: [lens.slice(4)] } : {}) }} /> : <section className="detail-pane" />}
        {filter && meta && (
          <Sheet onClose={() => setFilter(false)} title="Show" className="filter-sheet" tall>
            <small className="sheet-label">By kind</small>
            <div className="pill-wrap">{KINDS.map((k) => pill(`kind:${k.id}`, k.many, meta.kinds[k.id]))}</div>
            {meta.notebooks.length > 0 && <><small className="sheet-label">Notebooks</small><div className="pill-wrap">{meta.notebooks.map((b) => pill(`book:${b.name}`, b.name, b.count, 'book'))}</div></>}
            {meta.tags.length > 0 && <><small className="sheet-label">Tags</small><div className="pill-wrap">{meta.tags.slice(0, 40).map((t) => pill(`tag:${t.tag}`, '#' + t.tag, t.count))}</div></>}
            <small className="sheet-label">Put away</small>
            <div className="pill-wrap">{pill('archive', 'Archive', meta.archived, 'archive')}{pill('trash', 'Trash', meta.trash, 'trash')}</div>
          </Sheet>
        )}
        {held && (() => {
          const n = held, mine = !n.access || n.access === 'owner', shut = () => setHeld(null)
          return (
            <Sheet onClose={shut} title={<span data-own>{n.title || 'Untitled'}</span>}>
              <SheetRow icon="orison" onClick={() => { shut(); setTimeout(() => go('/orison/' + n.id), 60) }}>Open</SheetRow>
              {mine && <SheetRow icon="pin" on={n.pinned} onClick={() => { shut(); void deed(n, 'pin') }}>{n.pinned ? 'Unpin' : 'Pin to the top'}</SheetRow>}
              {mine && <SheetRow icon="archive" on={n.archived} onClick={() => { shut(); void deed(n, 'archive') }}>{n.archived ? 'Take out of the archive' : 'Archive'}</SheetRow>}
              {mine ? <SheetRow icon="trash" danger onClick={() => { shut(); void deed(n, 'trash') }}>Move to the trash</SheetRow>
                : <SheetRow icon="out" danger onClick={() => { shut(); void attempt(() => api.leaveNote(n.id), 'You left the note. It is still theirs.').then(bump) }}>Leave this note</SheetRow>}
            </Sheet>
          )
        })()}
      </div>
    )
  }
  return null
}

// ── writing helpers: act on the textarea the way a keyboard would, so undo still works ─────────────────────────
function put(area: HTMLTextAreaElement, start: number, end: number, text: string, selFrom = start + text.length, selTo = selFrom) {
  area.focus()
  area.setSelectionRange(start, end)
  if (!document.execCommand('insertText', false, text)) { area.setRangeText(text, start, end, 'end'); area.dispatchEvent(new Event('input', { bubbles: true })) }
  area.setSelectionRange(selFrom, selTo)
}
function wrap(area: HTMLTextAreaElement, before: string, after = before, placeholder = '') {
  const { selectionStart: s, selectionEnd: e, value } = area
  const inner = value.slice(s, e) || placeholder
  // Pressing it again takes the marks back off.
  if (value.slice(s - before.length, s) === before && value.slice(e, e + after.length) === after) { put(area, s - before.length, e + after.length, inner, s - before.length, s - before.length + inner.length); return }
  put(area, s, e, before + inner + after, s + before.length, s + before.length + inner.length)
}
function lines(area: HTMLTextAreaElement, change: (line: string, i: number) => string) {
  const { selectionStart: s, selectionEnd: e, value } = area
  const from = value.lastIndexOf('\n', s - 1) + 1
  const to = value.indexOf('\n', e) < 0 ? value.length : value.indexOf('\n', e)
  const next = value.slice(from, to).split('\n').map(change).join('\n')
  put(area, from, to, next, from, from + next.length)
  if (s === e) area.setSelectionRange(from + next.length, from + next.length)
}
const LIST = /^(\s*)([-*]|\d+\.)\s+(\[[ xX]\]\s+)?/
const prefix = (area: HTMLTextAreaElement, mark: string) => lines(area, (l, i) => {
  const bare = l.replace(/^(\s*)(?:#{1,4}\s+|>\s?|(?:[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?)/, '$1')
  const had = l !== bare && l.trimStart().startsWith(mark === '1. ' ? `${i + 1}. ` : mark)
  return had ? bare : bare.replace(/^(\s*)/, `$1${mark === '1. ' ? `${i + 1}. ` : mark}`)
})

const TOOLS: { id: string; label: string; title: string; run: (a: HTMLTextAreaElement) => void }[] = [
  { id: 'h', label: 'H', title: 'Heading', run: (a) => prefix(a, '## ') },
  { id: 'b', label: 'B', title: 'Bold (Ctrl+B)', run: (a) => wrap(a, '**', '**', 'bold') },
  { id: 'i', label: 'I', title: 'Italic (Ctrl+I)', run: (a) => wrap(a, '*', '*', 'italic') },
  { id: 's', label: 'S', title: 'Strike through', run: (a) => wrap(a, '~~', '~~', 'struck') },
  { id: 'ul', label: '•', title: 'List', run: (a) => prefix(a, '- ') },
  { id: 'ol', label: '1.', title: 'Numbered list', run: (a) => prefix(a, '1. ') },
  { id: 'todo', label: '☐', title: 'Checklist (Ctrl+Shift+C)', run: (a) => prefix(a, '- [ ] ') },
  { id: 'quote', label: '❝', title: 'Quote', run: (a) => prefix(a, '> ') },
  { id: 'code', label: '</>', title: 'Code', run: (a) => (a.value.slice(a.selectionStart, a.selectionEnd).includes('\n') ? wrap(a, '```\n', '\n```') : wrap(a, '`', '`', 'code')) },
  { id: 'link', label: '🔗', title: 'Link to a web page', run: (a) => { const sel = a.value.slice(a.selectionStart, a.selectionEnd); if (/^https?:\/\//.test(sel)) wrap(a, '[text](', ')'); else { const s = a.selectionStart; put(a, s, a.selectionEnd, `[${sel || 'text'}](https://)`, s + (sel || 'text').length + 3, s + (sel || 'text').length + 11) } } },
  { id: 'wl', label: '[[ ]]', title: 'Link to another note by its title', run: (a) => wrap(a, '[[', ']]', 'note title') },
  { id: 'tag', label: '#', title: 'Tag', run: (a) => put(a, a.selectionStart, a.selectionEnd, '#') },
  { id: 'date', label: '◷', title: 'Today’s date and time', run: (a) => put(a, a.selectionStart, a.selectionEnd, new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) },
]

function Editor({ id: given, meta, people, changed, setLens, seed }: { id: string; meta: NotesMeta | null; people: NotePerson[]; changed: () => void; setLens: (l: any) => void; /** what a new note begun here starts with */ seed?: { kind?: NoteKind; notebook?: string; tags?: string[] } }) {
  // A draft has no id until its first words are kept; from then on it is that note, on the same page.
  const [made, setMade] = useState<string | null>(null)
  const id = given === NEW ? made ?? NEW : given
  const idRef = useRef(id); if (id !== NEW) idRef.current = id
  const making = useRef<Promise<void> | null>(null)
  const adopted = useRef('')
  const phone = usePhone()
  const kb = useKeyboard()
  const page = useRef<BlocksHandle>(null)
  const [asText, setAsText] = useState(() => localStorage.getItem('miracle.orison.astext') === '1')
  const [line, setLine] = useState<BlockKind | 'title' | null>(null)
  const [rawEdit, setRawEdit] = useState<{ b: Block; save: (t: string | null) => void } | null>(null)
  // "New list" from Home: the page opens with a checklist item under the cursor.
  const [asList] = useState(() => { const v = given === NEW && sessionStorage.getItem(NEW_LIST) === '1'; sessionStorage.removeItem(NEW_LIST); return v })
  const [note, setNote] = useState<NoteDetail | null>(null)
  const [body, setBody] = useState('')
  const [status, setStatus] = useState<'saved' | 'dirty' | 'saving' | 'error' | 'clash'>('saved')
  const [readingPref, setReading] = useState(() => sessionStorage.getItem('miracle.orison.read') === '1')
  const [panel, setPanel] = useState<'none' | 'history' | 'remind' | 'sharpen' | 'drafter' | 'forum' | 'merge' | 'lookup' | 'share' | 'menu' | 'details' | 'act'>('none')
  // Talent's quick guess at what this note is and where it belongs. It only ever offers; a press decides.
  const [hunch, setHunch] = useState<Awaited<ReturnType<typeof api.suggestNote>> | null>(null)
  useEffect(() => {
    setHunch(null)
    if (id === NEW || sessionStorage.getItem(`miracle.hunch.no.${id}`)) return
    let live = true
    if (useHub.getState().talent === false) return
    const t = window.setTimeout(() => { api.suggestNote(id).then((h) => live && setHunch(h)).catch(() => {}) }, 700)
    return () => { live = false; clearTimeout(t) }
  }, [id])
  const [busy, setBusy] = useState('')
  const timer = useRef(0)
  const latest = useRef({ body: '', saved: '' })
  // The version of the note these words were written on top of. The hub refuses a save made on an older one, so two
  // devices (or you and the hub) writing at once never silently overwrite each other.
  const ver = useRef<string | undefined>(undefined)
  const [clash, setClash] = useState<Clash | null>(null)
  const clashing = useRef<Clash | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const tick = useHub((s) => (s.tick.gather ?? 0) + (s.tick.note ?? 0))
  const toast = useHub((s) => s.toast)
  const projects = useHub((s) => s.projects)

  useEffect(() => {
    let live = true
    if (id === NEW) { const now = new Date().toISOString(); setNote({ id: NEW, title: '', kind: seed?.kind ?? 'thought', tags: seed?.tags ?? [], pinned: false, archived: false, category: 'inbox', frontmatter: {}, body: '', createdAt: now, updatedAt: now, backlinks: [], links: [], ...(seed?.notebook ? { notebook: seed.notebook } : {}) } as unknown as NoteDetail); setReading(false); return }
    if (adopted.current === id) return // begun on this page a moment ago: what is here is the note
    api.note(id).then((n) => { if (!live) return; setNote(n); setBody(n.body); latest.current = { body: n.body, saved: n.body }; ver.current = n.version; if (!n.body) { setReading(false); setTimeout(() => area.current?.focus(), 30) } })
      .catch(() => live && go('/orison', true))
    return () => { live = false }
  }, [id])
  // What others do to this note (a gathering, the Voice's answer) arrives without disturbing what is being typed.
  const gathering = note?.gather?.state === 'gathering'
  useEffect(() => {
    if (!note || id === NEW) return
    let live = true
    const look = () => api.note(id).then((n) => {
      if (!live) return
      setNote((old) => old && { ...n, body: old.body })
      if (n.body === latest.current.saved) ver.current = n.version // only its pin, tags or the like changed
      else if (latest.current.body === latest.current.saved) { setBody(n.body); latest.current = { body: n.body, saved: n.body }; ver.current = n.version }
      // Otherwise both sides have new words: the next save is refused, and the two are fitted together then.
    }).catch((e) => {
      // It is no longer yours to see: its owner stopped sharing it, or deleted it.
      if (live && e instanceof ApiError && e.status === 404) { toast('That note is no longer shared with you.', 'info'); changed(); go('/orison', true) }
    })
    void look()
    const poll = gathering ? window.setInterval(look, 2000) : 0
    return () => { live = false; clearInterval(poll) }
  }, [tick, gathering, id, !note])

  /** Start again from the note as the hub has it, with `text` as what is written here, then keep it. */
  const rebase = (text: string, current: Note) => {
    const a = area.current, at = a ? a.selectionStart : 0
    setBody(text); latest.current = { body: text, saved: current.body }; ver.current = current.version
    if (a) requestAnimationFrame(() => a.setSelectionRange(Math.min(at, text.length), Math.min(at, text.length)))
    setStatus('dirty')
    return flush()
  }
  const flush = async (): Promise<void> => {
    clearTimeout(timer.current)
    if (clashing.current) return
    if (making.current) await making.current
    const b = latest.current.body
    if (b === latest.current.saved) { setStatus((st) => (st === 'dirty' ? 'saved' : st)); return }
    if (idRef.current === NEW) {
      if (!b.trim()) return // nothing worth keeping yet
      setStatus('saving')
      making.current = (async () => {
        try {
          const n = await api.createNote({ body: b, ...seed })
          idRef.current = n.id; adopted.current = n.id; latest.current.saved = b; ver.current = n.version
          begunAs.set(n.id, `~${draftKey}`); draftKey++
          if (location.pathname === '/orison/' + NEW) history.replaceState(history.state, '', '/orison/' + n.id.split('/').map(encodeURIComponent).join('/'))
          setNote({ ...n, backlinks: [], links: [] }); setMade(n.id)
          setStatus(latest.current.body === b ? 'saved' : 'dirty'); changed()
        } catch { setStatus('error') } finally { making.current = null }
      })()
      await making.current
      if (idRef.current !== NEW && latest.current.body !== latest.current.saved) timer.current = window.setTimeout(flush, 300)
      return
    }
    const id = idRef.current
    setStatus('saving')
    try {
      const n = await api.saveNote(id, { body: b, ...(ver.current ? { baseVersion: ver.current } : {}) })
      latest.current.saved = b
      ver.current = n.version
      setNote((old) => old && { ...old, title: n.title, updatedAt: n.updatedAt, tags: n.tags, frontmatter: n.frontmatter })
      setStatus(latest.current.body === b ? 'saved' : 'dirty')
      changed()
    } catch (e) {
      const current = e instanceof ApiError && e.status === 409 ? (e.body?.current as Note | undefined) : undefined
      if (!current) { setStatus('error'); return }
      // It changed somewhere else while this was being written. Fit the two together; ask only where they collide.
      try {
        const m = await api.mergeNote(id, ver.current, b)
        if (latest.current.body !== b) { setStatus('dirty'); timer.current = window.setTimeout(flush, 600); return } // more was typed meanwhile: try again with all of it
        if (!m.conflicts.length) { await rebase(m.merged, current); toast('This note was also changed somewhere else. Both sets of changes are kept.'); return }
        const c: Clash = { current, mine: b, merge: m }
        clashing.current = c; setClash(c); setStatus('clash'); setPanel('merge')
      } catch { setStatus('error') }
    }
  }
  const settle = (text: string) => { const c = clashing.current; if (!c) return; clashing.current = null; setClash(null); setPanel('none'); void rebase(text, c.current) }
  // Save 600 ms after the last keystroke, and always before leaving.
  const edit = (b: string) => { setBody(b); latest.current.body = b; setStatus('dirty'); clearTimeout(timer.current); timer.current = window.setTimeout(flush, 600) }
  useEffect(() => {
    // Leaving with a collision unsettled keeps both wordings, one after the other, so nothing typed is lost.
    const leave = () => { const c = clashing.current; if (c) { clashing.current = null; void api.saveNote(idRef.current, { body: settled(c, 'both'), baseVersion: c.current.version }).catch(() => {}) } else void flush() }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [given])

  const set = async (fields: Parameters<typeof api.saveNote>[1], said?: string) => {
    const n = await attempt(() => api.saveNote(id, fields), said)
    if (n?.body === latest.current.saved) ver.current = n.version
    if (n) { setNote((old) => old && { ...old, ...n, body: old.body, links: old.links, backlinks: old.backlinks }); changed() }
    return n
  }
  const attach = async (files: Iterable<File>) => {
    const a = area.current
    for (const f of files) {
      setBusy(`Keeping ${f.name || 'the picture'}…`)
      const r = await attempt(() => api.uploadNoteFile(f))
      setBusy('')
      if (!r) continue
      const name = (f.name || 'picture').replace(/[\[\]()]/g, '')
      const text = `${f.type.startsWith('image/') ? '!' : ''}[${name}](${r.url})\n`
      if (page.current) page.current.insert(text.trimEnd()); else if (a && !readingPref) put(a, a.selectionStart, a.selectionEnd, text); else edit(latest.current.body + (latest.current.body.endsWith('\n') || !latest.current.body ? '' : '\n') + text)
    }
  }
  const rec = useRef<MediaRecorder | null>(null)
  const [recording, setRecording] = useState(false)
  const [hearing, setHearing] = useState('')
  const [found, setFound] = useState<{ about: string; summary?: string; links?: Lookup['links'] } | null>(null)
  const ear = useWhisper()
  const record = async () => {
    if (rec.current) { rec.current.stop(); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const chunks: Blob[] = []
      const r = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm') ? { mimeType: 'audio/webm' } : undefined)
      r.ondataavailable = (e) => chunks.push(e.data)
      r.onstop = () => { stream.getTracks().forEach((t) => t.stop()); rec.current = null; setRecording(false); const type = (r.mimeType || 'audio/webm').split(';')[0]; void attach([new File(chunks, `Recording ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, { type: type === 'audio/mp4' ? 'audio/mp4' : 'audio/webm' })]) }
      r.start(); rec.current = r; setRecording(true)
    } catch { toast('The microphone is not available here.', 'error') }
  }
  useEffect(() => () => rec.current?.stop(), [])

  if (!note) return <section className="detail-pane" />
  // A note shared with you is still its owner's: you read it, or change what it says, and nothing else.
  const own = !note.access || note.access === 'owner'
  const canWrite = note.access !== 'view'
  const reading = readingPref || !canWrite
  const share = async (next: NoteShare[], said: string) => {
    const n = await attempt(() => api.shareNote(id, next), said)
    if (n) { setNote((old) => old && { ...old, owner: n.owner, shared: n.shared, access: n.access }); changed() }
  }
  const leave = async () => {
    await flush()
    if (await attempt(() => api.leaveNote(id), 'You left the note. It is still theirs.')) { changed(); go('/orison') }
  }
  const kind = KINDS.find((k) => k.id === note.kind)!
  const g = note.gather
  // One press takes the note where it should go: no kind to set first, no Voice in between unless you ask for it.
  // Voice memos: each recording linked in the note can be turned into words under its link.
  const recordings = [...body.matchAll(/\[([^\]]*)\]\(\/api\/notes\/files\/([^)\s]+\.(?:webm|mp3|m4a|wav|ogg))\)/gi)].map((m) => ({ label: m[1] || m[2], file: decodeURIComponent(m[2]) })).filter((r, i, all) => all.findIndex((x) => x.file === r.file) === i)
  const transcribed = Array.isArray(note.frontmatter?.transcribed) ? (note.frontmatter.transcribed as unknown[]).map(String) : NO_MENTIONS
  const transcribe = async (file: string) => {
    setHearing(file)
    await flush()
    const r = await attempt(() => api.transcribe(id, file))
    setHearing('')
    if (!r) return
    if (r.skipped) { toast('It was already written out.'); return }
    // Adopt the hub's copy when nothing was typed meanwhile; otherwise the next save fits the two together.
    if (latest.current.body === latest.current.saved) { setBody(r.note.body); latest.current = { body: r.note.body, saved: r.note.body }; ver.current = r.note.version }
    setNote((old) => old && { ...old, frontmatter: r.note.frontmatter, updatedAt: r.note.updatedAt })
    toast(r.transcript ? 'Written out under the recording.' : 'Nothing could be heard in it.')
    changed()
  }
  const lookUp = async () => {
    const a = area.current, picked = a && !reading ? a.value.slice(a.selectionStart, a.selectionEnd).trim() : (window.getSelection()?.toString().trim() ?? '')
    setPanel('lookup'); setFound(picked ? { about: picked } : { about: note.title || 'this note' })
    const r = await attempt(() => api.lookup(id, picked || undefined))
    setFound((f) => f && (r ? { ...f, ...r } : { ...f, summary: '', links: [] }))
  }
  const keepFound = () => {
    if (!found?.links) return
    const text = `\n> Looked up: ${found.summary || found.about}\n${found.links.map((l) => `> - [${l.title}](${l.url})`).join('\n')}\n`
    edit(latest.current.body + (latest.current.body.endsWith('\n') || !latest.current.body ? '' : '\n') + text)
    setPanel('none'); toast('Added at the end of the note.')
  }
  const mentions = Array.isArray(note.frontmatter?.mentions) ? (note.frontmatter.mentions as unknown[]).map(String) : NO_MENTIONS
  const act = async (a: Deed) => {
    await flush()
    if (clashing.current) { setPanel('merge'); return }
    if (a.action) localStorage.setItem('miracle.orison.deed', JSON.stringify(a))
    const to = a.action === 'voice' || a.action === 'senior' || a.action === '' ? 'rail:voice' : a.action === 'errand' ? 'rail:errands' : a.action === 'rung' ? 'rail:labors' : a.action === 'card' ? 'rail:altar' : a.action.startsWith('plugin:') ? 'rail:plugins' : a.when === 'quiet' ? 'rail:vigil' : undefined
    cast({ verb: a.action === 'gather' && a.when !== 'quiet' ? 'summon' : 'send', from: '.purpose .primary, .purpose .act-open', to, sigil: deedLabel(a, projects) })
    const n = await attempt(() => api.actNote(id, { ...(a.action ? { action: a.action } : {}), project: a.project, when: a.when, output: a.output }), a.action === 'gather' && a.when === 'quiet' ? 'The Vigil will gather it when the machine is quiet.' : undefined)
    if (n && a.action !== 'gather') toast(a.action === 'voice' ? 'Sent to the Voice.' : a.action === 'card' ? 'A card on the Altar asks what this should become.' : n.outcome?.label ?? 'Done.')
    if (n?.body === latest.current.saved) ver.current = n.version
    if (n) { setNote((old) => old && { ...old, ...n, gather: n.gather, body: old.body, links: old.links, backlinks: old.backlinks }); changed() }
  }
  const primary = () => { if (g?.state !== 'gathering' && body.trim()) void act(mentions.length && note.kind !== 'topic' ? { action: '' } : defaultDeed(note.kind)) }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const a = e.currentTarget
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === 'Enter') { e.preventDefault(); primary(); return }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap(a, '**', '**', 'bold'); return }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap(a, '*', '*', 'italic'); return }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); prefix(a, '- [ ] '); return }
    const { selectionStart: s, selectionEnd: end, value } = a
    const from = value.lastIndexOf('\n', s - 1) + 1
    const line = value.slice(from, s)
    const m = LIST.exec(line)
    if (e.key === 'Enter' && !e.shiftKey && !mod && s === end && m) {
      e.preventDefault()
      // Enter on an empty item ends the list; otherwise the list goes on, numbered lists counting up.
      if (line.length === m[0].length) { put(a, from, s, ''); return }
      const mark = /\d/.test(m[2]) ? `${parseInt(m[2], 10) + 1}.` : m[2]
      put(a, s, s, `\n${m[1]}${mark} ${m[3] ? '[ ] ' : ''}`)
      return
    }
    if (e.key === 'Tab' && !mod && (m || LIST.test(value.slice(from)))) { e.preventDefault(); lines(a, (l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : '  ' + l)); return }
    if (s !== end && ['*', '_', '`'].includes(e.key) && !mod) { e.preventDefault(); wrap(a, e.key) }
  }
  const onRead = (e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement
    const li = canWrite ? t.closest<HTMLElement>('li.task') : null
    const link = t.closest<HTMLAnchorElement>('a')
    if (link?.classList.contains('wl')) {
      e.preventDefault()
      const name = link.dataset.wl ?? ''
      const hit = note.links.find((l) => l.text.toLowerCase() === name.toLowerCase())
      if (hit) go('/orison/' + hit.id)
      else void flush().then(() => attempt(() => api.createNote({ body: `# ${name}\n\n` }))).then((n) => { if (n) { changed(); go('/orison/' + n.id) } })
    } else if (t.closest('.tag')) { setLens(`tag:${(t.closest<HTMLElement>('.tag')!.dataset.tag ?? '').toLowerCase()}`) }
    else if (li && !link && !window.getSelection()?.toString()) edit(toggleTask(latest.current.body, Number(li.dataset.task)))
  }

  const words = body.trim() ? body.trim().split(/\s+/).length : 0
  const tasks = [...body.matchAll(/^\s*(?:[-*]|\d+\.)\s+\[( |x)\]/gim)]
  const ownTags = Array.isArray(note.frontmatter?.tags) ? (note.frontmatter.tags as unknown[]).map(String) : []
  const remove = async () => {
    await flush()
    cast({ verb: 'banish', from: '.detail-pane.editor textarea.page, .detail-pane.editor .md.page' })
    if (await attempt(() => api.deleteNote(id))) {
      changed(); go('/orison')
      toast('Note untied. It waits in the trash.', 'info', { label: 'Tie it again', run: () => void api.restoreNote(id).then((n) => { changed(); go('/orison/' + n.id) }).catch(() => toast('It is in the trash, under Shelves.', 'error')) })
    }
  }
  const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([latest.current.body], { type: 'text/markdown' })); a.download = `${(note.title || 'note').replace(/[^\w -]+/g, '').trim() || 'note'}.md`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000) }

  // The pieces of the note page. A desk lays them out in one column; a phone puts some of them in sheets.
  const kindsEl = <div className="kinds" role="radiogroup" aria-label="What this note is for">
          {KINDS.map((k) => (
            <button key={k.id} role="radio" aria-checked={note.kind === k.id} className={note.kind === k.id ? 'on' : ''} title={k.hint}
              onClick={(e) => { if (note.kind === k.id) return; cast({ verb: 'turn', from: e.currentTarget }); void set({ kind: k.id }) }}><i className={`knot k-${k.id}`} />{k.label}</button>
          ))}
        </div>
  const talentOn = useHub((s) => s.talent) !== false
  const openSharpen = () => { void flush(); setPanel('sharpen') }
  const openDrafter = () => { void flush(); setPanel('drafter') }
  const openForum = () => { void flush(); setPanel('forum') }
  const insertMinutes = (md: string) => {
    const cur = latest.current.body
    const sep = !cur.trim() ? '' : cur.endsWith('\n') ? '\n---\n\n' : '\n\n---\n\n'
    edit(`${cur}${sep}${md}\n`)
    void flush()
    toast('Clerk minutes added to the note.')
  }
  const purposeEl = own && <div className={`purpose p-${note.kind} ${g ? 'g-' + g.state : ''}`}>
        {g?.state === 'gathering' ? <><i className="knot k-topic g-gathering" /><p><b>Gathering.</b> {g.step ?? 'Beginning'}…</p></>
          : g?.state === 'waiting' ? <><i className="knot k-topic g-waiting" /><p><b>Waiting for a quiet hour.</b> <Word id="vigil">The Vigil</Word> will gather this when nobody is using the machine.</p><button className="ghost" onClick={async () => { const n = await attempt(() => api.cancelGather(id)); if (n) { setNote((old) => old && { ...old, ...n, gather: n.gather, body: old.body, links: old.links, backlinks: old.backlinks }); changed() } }}>Call it off</button></>
          : note.kind === 'topic' && g?.state === 'done' && g.artifact ? <p className="gilt-line"><Icon name="check" size={14} /> Gathered {since(g.at)}. <a href={`/a/${g.artifact}/`} target="_blank" rel="noreferrer"><b>Open the page</b></a> <span className="dim">or find it in <a {...linkProps('/epiphany/' + g.artifact)}>Epiphany</a>.</span></p>
          : note.kind === 'topic' && g?.state === 'failed' ? <p><b className="red">It could not be gathered.</b> {g.step}</p>
          : note.kind === 'work' && note.outcome ? <p className="gilt-line"><Icon name="check" size={14} /> {note.sentAt ? `Sent ${since(note.sentAt)}. ` : ''}{note.outcome.kind === 'errand' && note.outcome.id ? <a {...linkProps('/errands/' + note.outcome.id)}>{note.outcome.label}</a> : note.outcome.kind === 'plan' && note.outcome.id ? <a {...linkProps('/labors/' + note.outcome.id)}>{note.outcome.label}</a> : note.outcome.label}</p>
          : note.kind === 'work' && note.sentAt ? <p><Icon name="send" size={14} /> Sent {since(note.sentAt)}. The Voice has it.</p>
          : <p>{kind.hint}</p>}
        {g?.state !== 'gathering' && !!body.trim() && !phone && talentOn && (
          <span style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="chip" onClick={openSharpen} title="Sharpen into an executable brief with Talent Refinery">Sharpen</button>
            <button type="button" className="chip" onClick={openDrafter} title="Charter a project from this note through Talent’s 4-axis Drafter"><Icon name="ladder" size={12} /> Draft into project</button>
            <button type="button" className="chip" onClick={openForum} title="Convene a Privy Council bench on this note’s topic"><Icon name="bench" size={12} /> Convene bench</button>
          </span>
        )}
        {g?.state !== 'gathering' && <Act kind={note.kind} empty={!body.trim()} again={!!(note.sentAt || g?.artifact)} run={act} mentions={mentions} likely={hunch?.project?.id} sharpen={talentOn ? openSharpen : undefined} draftProject={talentOn ? openDrafter : undefined} conveneBench={talentOn ? openForum : undefined} />}
      </div>
  const hunchEl = own && (() => {
        // Shown only while it would change something: a different kind, or a project for work not yet sent.
        if (!hunch || g?.state === 'gathering' || g?.state === 'waiting' || note.sentAt || !body.trim()) return null
        const k = hunch.kind && hunch.kind.kind !== note.kind ? KINDS.find((x) => x.id === hunch.kind!.kind) : undefined
        const p = hunch.project && (k?.id === 'work' || (!k && note.kind === 'work')) ? hunch.project : undefined
        if (!k && !p) return null
        const pct = Math.round((p ?? hunch.kind!).p * 100)
        return (
          <div className="hunch" role="note">
            <Icon name="flame" size={14} />
            <p>{k ? <>This reads like <b>{k.id === 'work' ? 'work to do' : k.id === 'topic' ? 'a topic to gather' : k.id === 'note' ? 'a note to keep' : 'a passing thought'}</b></> : <>This reads like work</>}{p && <> for <b>{p.name}</b></>}. <small title="How sure the model was. A guess, not a rule.">{pct}%</small></p>
            {p ? <><button className="chip" onClick={() => void act({ action: 'rung', project: p.id })}>Add a rung</button><button className="chip" onClick={() => void act({ action: 'errand', project: p.id })}>Start it now</button></>
              : k!.id === 'topic' ? <button className="chip" onClick={() => void act({ action: 'gather', when: 'now' })}>Gather it</button>
              : <button className="chip" onClick={() => { setHunch(null); void set({ kind: k!.id }) }}>Make it {k!.id === 'work' ? 'work' : k!.id === 'note' ? 'a note' : 'a thought'}</button>}
            <button className="ghost icon-btn" aria-label="Not that" title="Not that" onClick={() => { sessionStorage.setItem(`miracle.hunch.no.${id}`, '1'); setHunch(null) }}><Icon name="x" size={12} /></button>
          </div>
        )
      })()
  const metaEl = (
      <div className="note-meta">
        {own && <label className="book" title="A notebook is just a name. A note is in one, or none."><span>Notebook</span>
          <input list="orison-books" defaultValue={note.notebook ?? ''} key={note.notebook ?? ''} placeholder="none" onBlur={(e) => { if ((e.target.value.trim() || undefined) !== note.notebook) void set({ notebook: e.target.value.trim() }) }} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <datalist id="orison-books">{meta?.notebooks.map((b) => <option key={b.name} value={b.name} />)}</datalist>
        </label>}
        <span className="tags">
          {note.tags.map((t) => ownTags.includes(t)
            ? <span key={t} className="chip">#{t}{canWrite && <button aria-label={`Remove tag ${t}`} onClick={() => void set({ tags: ownTags.filter((x) => x !== t) })}>×</button>}</span>
            : <span key={t} className="chip written" title="Written in the note itself">#{t}</span>)}
          {canWrite && <input className="tag-in" list="orison-tags" placeholder="+ tag" aria-label="Add a tag" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); const v = e.currentTarget.value.replace(/^#/, '').trim().toLowerCase(); e.currentTarget.value = ''; if (v && !note.tags.includes(v)) void set({ tags: [...ownTags, v] }) } }} />}
          <datalist id="orison-tags">{meta?.tags.map((t) => <option key={t.tag} value={t.tag} />)}</datalist>
        </span>
        {own && note.remindAt && <button className={`chip remind ${due(note) ? 'due' : ''}`} onClick={() => setPanel('remind')}><Icon name="bell" size={12} /> {due(note) ? 'Due: ' : ''}{whenText(note.remindAt)}</button>}
        {mentions.map((m) => <span key={m} className="chip written calls" title="Written in the note itself. Sending the note as written takes it there.">@{m}</span>)}
        {note.archived && <span className="chip">archived</span>}
      </div>
  )
  const recordingsEl = recordings.length > 0 && (
        <ul className="recordings">
          {recordings.map((r) => {
            const done = transcribed.includes(r.file)
            return (
              <li key={r.file}>
                <Icon name="voice" size={14} /><span data-own>{r.label}</span>
                {done ? <small className="gilt-line"><Icon name="check" size={12} /> written out below it</small>
                  : hearing === r.file ? <small className="dim">Listening to it…</small>
                  : <button className="chip" disabled={!!hearing || !ear?.available} title={ear && !ear.available ? ear.summary : 'Writes what is said under the recording'} onClick={() => void transcribe(r.file)}>Transcribe</button>}
              </li>
            )
          })}
          {ear && !ear.available && recordings.some((r) => !transcribed.includes(r.file)) && <li className="dim"><small>No transcription engine was found on the hub. <a {...linkProps('/settings/notes')}>See what it looked for.</a></small></li>}
        </ul>
      )
  const lookupEl = found && (
        <div className="remind-panel lookup">
          <b>Looked up</b><span className="dim" data-own>{found.about}</span>
          <button className="ghost icon-btn" onClick={() => setPanel('none')} aria-label="Close"><Icon name="x" size={14} /></button>
          {!found.links ? <small>Looking…</small> : !found.summary && !found.links.length ? <small>Nothing was found for that. Select a few words in the note and try again.</small> : <>
            {found.summary && <p data-own>{found.summary}</p>}
            <span className="lookup-links">{found.links.map((l) => <a key={l.url} className="chip" href={l.url} target="_blank" rel="noopener noreferrer" data-own>{l.title}<em>{l.source}</em></a>)}</span>
            <button className="primary small" onClick={keepFound}>Add to the note</button>
          </>}
        </div>
  )
  const footEl = (
      <footer className="note-foot">
        {note.backlinks.length > 0 && <span className="backlinks"><small>Named in</small>{note.backlinks.map((b) => <a key={b.id} className="chip" {...linkProps('/orison/' + b.id)}>{b.title || 'Untitled'}</a>)}</span>}
        <details className="foot-related"><summary className="chip" title="What this note led to, what names it, and what resembles it">Related</summary><div className="foot-pop plaque"><Related kind="note" id={note.id} bare none="Nothing else is tied to this note yet." /></div></details>
        <div className="spacer" />
        {tasks.length > 0 && <small className="dim">{tasks.filter((t) => t[1] !== ' ').length} of {tasks.length} done</small>}
        <small className="dim">{words} {words === 1 ? 'word' : 'words'}</small>
        <small className="dim">changed {ago(note.updatedAt)}</small>
      </footer>
  )
  const draft = id === NEW
  if (phone) {
    const t = countTasks(body)
    const shut = () => setPanel('none')
    const hasMeta = !!(note.notebook || note.tags.length || note.remindAt || note.archived || mentions.length)
    const saidStatus = status === 'saving' ? 'Saving…' : status === 'error' ? 'Not saved yet. It will try again.' : status === 'saved' && !draft ? 'Saved' : ''
    const tool = (icon: string, label: string, run: () => void, on = false) => <button key={label} className={on ? 'on' : ''} aria-label={label} aria-pressed={on} onClick={() => { buzz(4); run() }}><Icon name={icon} size={21} /></button>
    return (
      <section className={`detail-pane editor ph-note ${kb ? 'kb' : ''} k-${note.kind}`}>
        <header className="ph-bar">
          <button className="ghost icon-btn" onClick={() => { page.current?.blur(); back('/orison') }} aria-label="Back to notes"><Icon name="back" size={23} /></button>
          {status === 'clash'
            ? <button className="save-state clash" aria-live="polite" onClick={() => setPanel('merge')}>Changed elsewhere: choose</button>
            : <span className={`ph-saved ${status}`} aria-live="polite" key={status}>{saidStatus}</span>}
          <div className="spacer" />
          {kb || line
            ? <button className="ph-done" onMouseDown={(e) => e.preventDefault()} onClick={() => (document.activeElement as HTMLElement | null)?.blur()}>Done</button>
            : !draft && <>
              {own && note.pinned && <button className="ghost icon-btn on" aria-label="Pinned. Tap to unpin" onClick={() => void set({ pinned: false })}><Icon name="pin" size={19} /></button>}
              {own && <button className={`ghost icon-btn ph-share ${note.shared?.length ? 'on' : ''}`} aria-label={note.shared?.length ? `Shared ${sharedWith(note, people)}` : 'Share this note'} onClick={() => setPanel('share')}><Icon name="people" size={21} />{note.shared?.length ? <b className="count">{note.shared.length}</b> : null}</button>}
              <button className="ghost icon-btn" aria-label="More" onClick={() => { (document.activeElement as HTMLElement | null)?.blur(); setPanel('menu') }}><Icon name="dots" size={23} /></button>
            </>}
        </header>
        <div className="ph-scroll phone-scroll" onClick={(e) => { if (e.target === e.currentTarget && canWrite && !asText) page.current?.focusEnd() }}>
          {!own && (
            <div className="ph-theirs" role="note"><Icon name="people" size={16} /><p><b data-own>{called(people, note.owner)}</b> shared this with you. {canWrite ? 'What you write is kept for both of you.' : 'You can read it, not change it.'}</p></div>
          )}
          {own && !!note.shared?.length && (
            <button className="ph-with" onClick={() => setPanel('share')}><Icon name="people" size={14} /><span>Shared {sharedWith(note, people)}</span></button>
          )}
          {purposeEl && !draft && (note.kind === 'topic' || note.kind === 'work' || !!g) && purposeEl}
          {!draft && hunchEl}
          {busy && <div className="busy-line">{busy}</div>}
          {asText && canWrite
            ? <textarea ref={area} className="page ph-text" value={body} placeholder="Write. It is kept as you type." spellCheck readOnly={!!clash} onChange={(e) => edit(e.target.value)} onKeyDown={onKey} />
            : <Blocks ref={page} body={body} canWrite={canWrite && !clash} onChange={edit} onPress={onRead} onFocus={setLine} autoFocus={draft} startAs={asList ? 'task' : undefined} onRaw={(b, save) => setRawEdit({ b, save })} />}
          {recordingsEl}
          {hasMeta && !draft && (
            <button className="ph-meta" onClick={() => own && setPanel(note.remindAt && !note.notebook && !note.tags.length ? 'remind' : 'details')} aria-label="Notebook, tags and reminder">
              {note.remindAt && <span className={`chip remind ${due(note) ? 'due' : ''}`}><Icon name="bell" size={12} /> {due(note) ? 'Due: ' : ''}{whenText(note.remindAt)}</span>}
              {note.notebook && <span className="chip" data-own><Icon name="book" size={12} /> {note.notebook}</span>}
              {note.tags.map((x) => <span key={x} className="chip" data-own>#{x}</span>)}
              {mentions.map((m) => <span key={m} className="chip" data-own>@{m}</span>)}
              {note.archived && <span className="chip">archived</span>}
            </button>
          )}
          {!draft && <footer className="ph-foot">
            {note.backlinks.length > 0 && <span className="backlinks"><small>Named in</small>{note.backlinks.map((b) => <a key={b.id} className="chip" {...linkProps('/orison/' + b.id)}>{b.title || 'Untitled'}</a>)}</span>}
            <small>{t.all > 0 && <>{t.done} of {t.all} done · </>}Edited {ago(note.updatedAt)}</small>
          </footer>}
        </div>
        {canWrite && !asText && line && (
          <div className="ph-tools" role="toolbar" aria-label="What this line is" onMouseDown={(e) => e.preventDefault()}>
            {line !== 'title' && tool('tasks', 'Checklist', () => page.current?.turn('task'), line === 'task')}
            {line !== 'title' && tool('bullets', 'Bulleted list', () => page.current?.turn('li'), line === 'li')}
            {line !== 'title' && tool('heading', 'Heading', () => page.current?.turn('h'), line === 'h')}
            {(line === 'task' || line === 'li' || line === 'ol') && tool('outdent', 'Move out', () => page.current?.shift(-1))}
            {(line === 'task' || line === 'li' || line === 'ol') && tool('indent', 'Move in', () => page.current?.shift(1))}
            <i className="spacer" />
            {tool('camera', 'Add a picture or a file', () => picker.current?.click())}
            {tool(recording ? 'stop' : 'mic', recording ? 'Stop recording' : 'Record a voice note', () => void record(), recording)}
          </div>
        )}
        {recording && !kb && <button className="ph-rec" onClick={() => void record()}><i /> Recording. Tap to stop</button>}
        <input ref={picker} type="file" hidden multiple accept="image/*,application/pdf,audio/*,text/plain" onChange={(e) => { if (e.target.files) void attach([...e.target.files]); e.target.value = '' }} />

        {panel === 'menu' && (
          <Sheet onClose={shut} className="note-menu">
            {own && <SheetRow icon="pin" on={note.pinned} onClick={() => { shut(); void set({ pinned: !note.pinned }, note.pinned ? 'Unpinned.' : 'Pinned to the top.') }}>{note.pinned ? 'Unpin' : 'Pin to the top'}</SheetRow>}
            {own && <SheetRow icon="bell" on={!!note.remindAt} hint={note.remindAt ? whenText(note.remindAt) : undefined} onClick={() => setPanel('remind')}>Remind me</SheetRow>}
            {own && <SheetRow icon="people" on={!!note.shared?.length} hint={note.shared?.length ? sharedWith(note, people) : undefined} onClick={() => setPanel('share')}>Share</SheetRow>}
            {canWrite && <SheetRow icon="camera" onClick={() => { shut(); picker.current?.click() }}>Add a picture or a file</SheetRow>}
            {canWrite && <SheetRow icon="mic" on={recording} onClick={() => { shut(); void record() }}>{recording ? 'Stop recording' : 'Record a voice note'}</SheetRow>}
            {t.all > 0 && canWrite && <SheetRow icon="undo" disabled={!t.done} onClick={() => { edit(uncheckAll(latest.current.body)); shut(); toast('Every box is unticked.') }}>Untick everything</SheetRow>}
            {t.done > 0 && canWrite && <SheetRow icon="check" onClick={() => { const was = latest.current.body; edit(dropDone(was)); shut(); toast(`${t.done} ticked ${t.done === 1 ? 'item' : 'items'} removed.`, 'info', { label: 'Undo', run: () => edit(was) }) }}>Remove ticked items</SheetRow>}
            {own && <SheetRow icon="tag" hint={<span>{kind.label}</span>} onClick={() => setPanel('details')}>Notebook, tags and kind</SheetRow>}
            {own && <SheetRow icon="send" onClick={() => setPanel('act')}>Put it to work</SheetRow>}
            <SheetRow icon="search" onClick={() => void lookUp()}>Look it up</SheetRow>
            {canWrite && <SheetRow icon="hour" onClick={() => setPanel('history')}>History</SheetRow>}
            {canWrite && <SheetRow icon="textline" on={asText} onClick={() => { localStorage.setItem('miracle.orison.astext', asText ? '0' : '1'); setAsText(!asText); shut() }}>{asText ? 'Write on the page' : 'Edit as plain text'}</SheetRow>}
            <SheetRow icon="copy" onClick={() => { shut(); void navigator.clipboard?.writeText(latest.current.body).then(() => toast('Copied.')) }}>Copy the text</SheetRow>
            <SheetRow icon="download" onClick={() => { shut(); download() }}>Download</SheetRow>
            {own && <SheetRow icon="archive" on={note.archived} onClick={() => { shut(); void set({ archived: !note.archived }, note.archived ? 'Back among your notes.' : 'Archived. Search still finds it.') }}>{note.archived ? 'Take out of the archive' : 'Archive'}</SheetRow>}
            {own ? <SheetRow icon="trash" danger onClick={() => { shut(); void remove() }}>Move to the trash</SheetRow> : <SheetRow icon="out" danger onClick={() => { shut(); void leave() }}>Leave this note</SheetRow>}
          </Sheet>
        )}
        {panel === 'share' && own && <Sheet onClose={shut}><Share note={note} people={people} set={share} close={shut} /></Sheet>}
        {panel === 'remind' && <Sheet onClose={shut}><Remind at={note.remindAt} close={shut} set={(remindAt) => { shut(); void set({ remindAt }, remindAt ? `You will be reminded ${whenText(remindAt)}.` : 'Reminder cleared.') }} /></Sheet>}
        {panel === 'lookup' && <Sheet onClose={shut}>{lookupEl}</Sheet>}
        {panel === 'details' && own && (
          <Sheet onClose={shut} title="About this note" className="note-details">
            <small className="sheet-label">What it is for</small>
            {kindsEl}
            <p className="kind-hint">{kind.hint}</p>
            {metaEl}
          </Sheet>
        )}
        {panel === 'act' && own && <Sheet onClose={shut} title="Put it to work" tall><Act laid kind={note.kind} empty={!body.trim()} again={!!(note.sentAt || g?.artifact)} run={(d) => { shut(); void act(d) }} mentions={mentions} likely={hunch?.project?.id} sharpen={talentOn ? openSharpen : undefined} draftProject={talentOn ? openDrafter : undefined} conveneBench={talentOn ? openForum : undefined} /></Sheet>}
        {rawEdit && (
          <Sheet onClose={() => setRawEdit(null)} title="This part of the note" className="raw-sheet">
            <textarea defaultValue={rawEdit.b.text} rows={Math.min(10, rawEdit.b.text.split('\n').length + 1)} spellCheck={false} aria-label="As it is written" />
            <div className="acts">
              <button className="primary" onClick={(e) => { rawEdit.save((e.currentTarget.closest('.sheet')!.querySelector('textarea') as HTMLTextAreaElement).value); setRawEdit(null) }}>Keep</button>
              <button className="ghost danger" onClick={() => { rawEdit.save(null); setRawEdit(null); toast('Removed from the note.') }}><Icon name="trash" size={16} /> Remove it</button>
            </div>
          </Sheet>
        )}
        {panel === 'sharpen' && <Sharpen id={id} close={shut} use={(b) => { edit(b); void flush(); shut(); toast('The brief is the note now. What you first wrote is in History.') }} />}
        {panel === 'drafter' && <DrafterModal noteId={draft ? undefined : id} seedGoal={body} seedName={note.title} onClose={shut} />}
        {panel === 'forum' && <ForumModal note={draft ? undefined : id} project={note.project} seedTopic={note.title || body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80)} seedContext={body} onClose={shut} onInsertNote={insertMinutes} />}
        {panel === 'merge' && clash && <Merge clash={clash} close={shut} settle={settle} />}
        {panel === 'history' && <History id={id} current={body} close={shut} restore={(b) => { edit(b); void flush(); shut(); toast('The older words are back. The ones they replaced are in History.') }} />}
      </section>
    )
  }

  return (
    <section className="detail-pane editor"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDrop={(e) => { if (e.dataTransfer.files.length && canWrite) { e.preventDefault(); void attach(e.dataTransfer.files) } }}>
      <header className="editor-bar">
        <a className="ghost icon-btn back" {...linkProps('/orison')} aria-label="Back to notes">←</a>
        {!own ? <span className="theirs"><Icon name="people" size={15} /><span><span data-own>{called(people, note.owner)}</span>’s note</span></span> : kindsEl}
        {status === 'clash'
          ? <button className="save-state clash" aria-live="polite" onClick={() => setPanel('merge')} title="It was changed somewhere else while you wrote. Nothing is kept until you choose."><i className="knot" />changed elsewhere: choose</button>
          : <span className={`save-state ${status}`} aria-live="polite"><i className="knot" />{status === 'saved' ? 'kept' : status === 'saving' ? 'keeping…' : status === 'error' ? 'not kept, will retry on next keystroke' : 'writing'}</span>}
        <div className="spacer" />
        {own && <button className={`ghost icon-btn share-btn ${note.shared?.length ? 'on' : ''}`} aria-pressed={panel === 'share'} title={note.shared?.length ? `Shared ${sharedWith(note, people)}` : 'Share this note with someone'} onClick={() => setPanel(panel === 'share' ? 'none' : 'share')}><Icon name="people" size={16} /></button>}
        {own && <button className={`ghost icon-btn pin-btn ${note.pinned ? 'on' : ''}`} aria-pressed={note.pinned} title={note.pinned ? 'Unpin' : 'Pin to the top of the rope'} onClick={() => void set({ pinned: !note.pinned })}>✠</button>}
        {own && <button className={`ghost icon-btn ${note.remindAt ? 'on' : ''}`} aria-pressed={panel === 'remind'} title={note.remindAt ? `Reminder: ${whenText(note.remindAt)}` : 'Remind me'} onClick={() => setPanel(panel === 'remind' ? 'none' : 'remind')}><Icon name="bell" size={16} /></button>}
        {canWrite && <button className="ghost" onClick={() => { sessionStorage.setItem('miracle.orison.read', reading ? '0' : '1'); setReading(!reading) }} aria-pressed={reading} title="Switch between writing and reading">{reading ? 'Write' : 'Read'}</button>}
        <details className="menu">
          <summary className="ghost icon-btn" aria-label="More" title="More">⋯</summary>
          <div onClick={(e) => (e.currentTarget.parentElement as HTMLDetailsElement).removeAttribute('open')}>
            <button onClick={() => void lookUp()} title="Finds what the note, or the words you have selected, are about: an encyclopedia summary and links. No model is used.">Look it up</button>
            {canWrite && <button onClick={() => setPanel('history')}>History</button>}
            {own && <button onClick={() => void set({ archived: !note.archived }, note.archived ? 'Back on the rope.' : 'Archived. Search still finds it.')}>{note.archived ? 'Take out of the archive' : 'Archive'}</button>}
            <button onClick={download}>Download as Markdown</button>
            <button onClick={() => void navigator.clipboard?.writeText(latest.current.body).then(() => toast('Copied.'))}>Copy the text</button>
            <button onClick={() => window.print()}>Print</button>
            {own ? <button className="red" onClick={() => void remove()}>Move to the trash</button> : <button className="red" onClick={() => void leave()}>Leave this note</button>}
          </div>
        </details>
      </header>

      {!own && (
        <div className="shared-line theirs-line" role="note">
          <Icon name="people" size={15} />
          <p><b data-own>{called(people, note.owner)}</b> shared this note with you. {canWrite ? 'You can change what it says; what you write is kept for both of you.' : 'You can read it, not change it.'}</p>
          <button className="ghost small" onClick={() => void leave()} title="It leaves your notes. It stays theirs, and they can share it with you again.">Leave</button>
        </div>
      )}
      {own && !!note.shared?.length && panel !== 'share' && (
        <button className="shared-line" onClick={() => setPanel('share')} title="Change who this note is shared with">
          <Icon name="people" size={15} />
          <span>Shared {note.shared.map((s, i) => <span key={s.with}>{i > 0 && (i === note.shared!.length - 1 ? ' and ' : ', ')}with <b data-own>{called(people, s.with)}</b>{s.can === 'view' && <em> to read</em>}</span>)}</span>
        </button>
      )}
      {panel === 'share' && own && <Share note={note} people={people} set={share} close={() => setPanel('none')} />}

      {purposeEl}
      {hunchEl}

      {metaEl}

      {recordingsEl}

      {panel === 'lookup' && lookupEl}

      {panel === 'remind' && <Remind at={note.remindAt} close={() => setPanel('none')} set={(remindAt) => { setPanel('none'); void set({ remindAt }, remindAt ? `You will be reminded ${whenText(remindAt)}.` : 'Reminder cleared.') }} />}

      {!reading && (
        <div className="toolbar" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
          {TOOLS.map((t) => <button key={t.id} className={`ghost t-${t.id}`} title={t.title} aria-label={t.title} onClick={() => area.current && t.run(area.current)}>{t.label}</button>)}
          <button className="ghost" title="Add a picture or a file (or paste one, or drop it on the page)" aria-label="Add a picture or file" onClick={() => picker.current?.click()}>▣</button>
          <button className={`ghost ${recording ? 'rec' : ''}`} title={recording ? 'Stop recording' : 'Record a voice note'} aria-label={recording ? 'Stop recording' : 'Record a voice note'} aria-pressed={recording} onClick={() => void record()}>{recording ? '■' : '●'}</button>
          <input ref={picker} type="file" hidden multiple accept="image/*,application/pdf,audio/*,text/plain" onChange={(e) => { if (e.target.files) void attach([...e.target.files]); e.target.value = '' }} />
        </div>
      )}
      {busy && <div className="busy-line">{busy}</div>}

      {reading
        ? <Md src={body ? (/^\s*(#|[-*>]|\d+\.|```)/.test(body) ? body : body.replace(/^\s*([^\n]+)/, '# $1')) : '*Nothing written yet.*'} className="page tappable" onClick={onRead} />
        : <textarea ref={area} className="page" value={body} placeholder={'Write. It is kept as you type.\n\nThe first line becomes the title. Paste a picture, type #tag, or [[another note]].'} spellCheck readOnly={!!clash} onChange={(e) => edit(e.target.value)} onKeyDown={onKey}
            onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); void attach(files) } }} />}

      {footEl}

      {panel === 'sharpen' && <Sharpen id={id} close={() => setPanel('none')} use={(b) => { edit(b); void flush(); setReading(true); setPanel('none'); toast('The brief is the note now. What you first wrote is in History.') }} />}
      {panel === 'drafter' && <DrafterModal noteId={draft ? undefined : id} seedGoal={body} seedName={note.title} onClose={() => setPanel('none')} />}
      {panel === 'forum' && <ForumModal note={draft ? undefined : id} project={note.project} seedTopic={note.title || body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80)} seedContext={body} onClose={() => setPanel('none')} onInsertNote={insertMinutes} />}
      {panel === 'merge' && clash && <Merge clash={clash} close={() => setPanel('none')} settle={settle} />}
      {panel === 'history' && <History id={id} current={body} close={() => setPanel('none')} restore={(b) => { edit(b); void flush(); setPanel('none'); toast('The older words are back. The ones they replaced are in History.') }} />}
    </section>
  )
}

/** Who else has this note. Each person is not shared with, reads it, or reads and changes it; a press says which. */
function Share({ note, people, set, close }: { note: NoteDetail; people: NotePerson[]; set: (next: NoteShare[], said: string) => Promise<void>; close: () => void }) {
  const owner = useHub((s) => (s.me?.actor.role ?? 'owner') === 'owner')
  const now = (p: NotePerson) => note.shared?.find((s) => s.with.toLowerCase() === p.username.toLowerCase())?.can ?? 'none'
  const choose = (p: NotePerson, c: 'none' | 'view' | 'edit') => {
    if (now(p) === c) return
    const rest = (note.shared ?? []).filter((s) => s.with.toLowerCase() !== p.username.toLowerCase())
    void set(c === 'none' ? rest : [...rest, { with: p.username, can: c }],
      c === 'none' ? `${p.name} no longer has this note.` : c === 'edit' ? `${p.name} can now read and change this note.` : `${p.name} can now read this note.`)
  }
  const CHOICES = [['none', 'Not shared'], ['view', 'Can read'], ['edit', 'Can change']] as const
  return (
    <div className="share-panel" role="group" aria-label="Who this note is shared with">
      <div className="share-head"><Icon name="people" size={15} /><b>Share this note</b><button className="ghost icon-btn" onClick={close} aria-label="Close"><Icon name="x" size={14} /></button></div>
      {people.length === 0
        ? <p className="dim">Nobody else has an account on this Miracle yet. {owner ? <a href="/settings/people" onClick={(e) => { e.preventDefault(); close(); setTimeout(() => go('/settings/people'), 60) }}>Add someone under People</a> : 'An owner adds people in Settings'}, then come back here.</p>
        : <ul>{people.map((p) => (
            <li key={p.username}>
              <span className="who"><b data-own>{p.name}</b>{p.name.toLowerCase() !== p.username.toLowerCase() && <small data-own>{p.username}</small>}</span>
              <span className="seg" role="radiogroup" aria-label={`What ${p.name} may do with this note`}>
                {CHOICES.map(([c, label]) => <button key={c} role="radio" aria-checked={now(p) === c} className={now(p) === c ? 'on' : ''} onClick={() => choose(p, c)}>{label}</button>)}
              </span>
            </li>
          ))}</ul>}
      <small>They get this note and nothing else of yours. It stays yours: only you can delete it, file it, or put it to work.</small>
    </div>
  )
}

/** One thing a note can be turned into. `action` is the hub's id for it; empty means "as the note's own @mentions say". */
type Deed = { action: string; project?: string; when?: 'now' | 'quiet'; output?: NoteOutput; /** how to say it, for a plugin's action */ label?: string }
const NO_MENTIONS: string[] = []
const deedLabel = (d: Deed, projects: { id: string; name: string }[]) => {
  const p = projects.find((x) => x.id === d.project)?.name ?? d.project ?? ''
  return d.action === 'errand' ? `Start it on ${p}` : d.action === 'rung' ? `Add a rung on ${p}` : d.action === 'senior' ? `Ask ${p}’s Senior` : d.action === 'voice' ? 'Send to the Voice' : d.action === 'card' ? 'Ask on the Altar' : d.action === 'gather' ? (d.when === 'quiet' ? 'Gather tonight' : 'Gather now') : d.label ? (p ? `${d.label} on ${p}` : d.label) : 'Send'
}
/** What the big button does before you have ever chosen: a topic is gathered, anything else repeats your last choice. */
function defaultDeed(kind: NoteKind): Deed {
  if (kind === 'topic') return { action: 'gather', when: 'now' }
  try { const last = JSON.parse(localStorage.getItem('miracle.orison.deed') ?? 'null') as Deed | null; if (last?.action && last.action !== 'gather') return last } catch { /* nothing remembered */ }
  return { action: 'voice' }
}

// What the hub says a note can become, plugin offers included. Until it answers (or on an older hub) the built-in five.
const BUILT_IN: NoteAction[] = [
  { id: 'voice', label: 'Send to the Voice', description: '', builtin: true, supportsOutput: true }, { id: 'gather', label: 'Gather into a page', description: '', builtin: true, supportsOutput: true },
  { id: 'rung', label: 'Add a rung', description: '', builtin: true, needsProject: true }, { id: 'errand', label: 'Start an errand', description: '', builtin: true, needsProject: true }, { id: 'senior', label: 'Ask a Senior', description: '', builtin: true, needsProject: true, supportsOutput: true },
]
let actionsSeen: NoteAction[] = BUILT_IN
let whisperSeen: Whisper | null = null
/** Whether the hub can turn speech into words, asked once. */
export function useWhisper(): Whisper | null {
  const [w, setW] = useState(whisperSeen)
  useEffect(() => { if (!whisperSeen) api.whisper().then((x) => { whisperSeen = x; setW(x) }).catch(() => {}) }, [])
  return w
}

export function useNoteActions() {
  const tick = useHub((s) => s.tick.plugin ?? 0)
  const [list, setList] = useState(actionsSeen)
  useEffect(() => { let live = true; api.noteActions().then((l) => { if (l.length) actionsSeen = l; if (live) setList(actionsSeen) }).catch(() => {}); return () => { live = false } }, [tick])
  return list
}
/** How each built-in thing is said on a project's row and what it means; anything else speaks for itself. */
const ON_PROJECT: Record<string, [string, string]> = { errand: ['Start now', 'A worker starts on it now, with this note as its brief'], rung: ['Add a rung', 'It joins the plan as a rung, to be sent when you choose'], senior: ['Ask its Senior', "The project's coordinator reads it and decides what it needs"] }
const OUTPUTS: [NoteOutput | '', string, string][] = [['', 'where it usually goes', 'The Voice answers in its conversation; a gathering becomes a page'], ['append', 'under this note', 'The answer is written at the foot of this note'], ['linked', 'a new note, linked', 'The answer becomes its own note, and each links to the other'], ['artifact', 'a page', 'The answer becomes a page in Epiphany']]

/** The one control that turns a note into something: a button for the likely thing, and every other thing one more tap away. */
function Act({ kind, empty, again, run, likely: guess, sharpen, draftProject, conveneBench, mentions, laid }: { kind: NoteKind; empty: boolean; again: boolean; run: (d: Deed) => void; likely?: string; sharpen?: () => void; draftProject?: () => void; conveneBench?: () => void; mentions: string[]; /** laid open inside a sheet, not behind a button */ laid?: boolean }) {
  const all = useHub((s) => s.projects)
  const plugins = useHub((s) => s.plugins)
  const actions = useNoteActions()
  // The project Talent guessed goes first, marked, so the likely press is the nearest one.
  const projects = useMemo(() => (guess ? [...all].sort((a, b) => Number(b.id === guess) - Number(a.id === guess)) : all), [all, guess])
  const box = useRef<HTMLDetailsElement>(null)
  const [output, setOut] = useState<NoteOutput | ''>(() => (localStorage.getItem('miracle.orison.output') as NoteOutput | null) ?? '')
  const has = (id: string) => actions.some((a) => a.id === id)
  const onProject = [...actions.filter((a) => a.needsProject)].sort((a, b) => ['errand', 'rung', 'senior'].indexOf(a.id) - ['errand', 'rung', 'senior'].indexOf(b.id) || 0)
  const offered = actions.filter((a) => !a.builtin && !a.needsProject)
  const deed = (a: NoteAction, more: Partial<Deed> = {}): Deed => ({ action: a.id, ...(a.builtin ? {} : { label: a.label }), ...(a.supportsOutput && output ? { output } : {}), ...more })
  const written: Deed | null = mentions.length && kind !== 'topic' ? { action: '', label: `Send to ${mentions.map((m) => '@' + m).join(', ')}`, ...(output ? { output } : {}) } : null
  const last = defaultDeed(kind)
  const known = has(last.action) && (!last.project || projects.some((p) => p.id === last.project))
  const likely: Deed = written ?? (known ? { ...last, output: actions.find((a) => a.id === last.action)?.supportsOutput && output ? output : undefined } : deed(BUILT_IN[0]))
  const go_ = (d: Deed) => { if (!laid) box.current?.removeAttribute('open'); run(d) }
  const showPrimary = !laid && (kind === 'topic' || kind === 'work')
  const anyOutput = actions.some((a) => a.supportsOutput)
  return (
    <span className={laid ? 'act laid' : 'act'}>
      {showPrimary && <button className="primary" data-wakes disabled={empty} onClick={() => run(likely)} title="Ctrl+Enter does this too"><Icon name={likely.action === 'gather' ? 'epiphany' : 'send'} size={15} /> {again && likely.action === 'gather' ? 'Gather again' : deedLabel(likely, projects)}</button>}
      <details className="menu act-menu" ref={box} open={laid || undefined}>
        <summary className={showPrimary ? 'act-open more' : 'act-open'} aria-label="Send this note into action" title="Everything this note can become">{showPrimary ? '▾' : <><Icon name="send" size={14} /> Put it to work</>}</summary>
        <div>
          {written && <><small>As the note says</small><button disabled={empty} onClick={() => go_(written)}>{written.label} <em>the names written in it decide</em></button></>}
          {projects.length > 0 && onProject.length > 0 && <small>On a project</small>}
          {onProject.length > 0 && projects.map((p) => (
            <div className="act-row" key={p.id}>
              <b>{p.name}{p.id === guess && <em className="likely" title="Talent's guess from what the note says"> likely</em>}</b>
              {onProject.map((a) => <button key={a.id} disabled={empty} onClick={() => go_(deed(a, { project: p.id }))} title={ON_PROJECT[a.id]?.[1] ?? a.description}>{ON_PROJECT[a.id]?.[0] ?? a.label}</button>)}
            </div>
          ))}
          <small>Or</small>
          {has('voice') && <button disabled={empty} onClick={() => go_(deed(actions.find((a) => a.id === 'voice')!))}>Send to the Voice <em>it works out where this belongs</em></button>}
          {has('gather') && <button disabled={empty} onClick={() => go_(deed(actions.find((a) => a.id === 'gather')!, { when: 'now' }))}>Gather into a page now <em>sources and all</em></button>}
          {has('gather') && <button disabled={empty} onClick={() => go_(deed(actions.find((a) => a.id === 'gather')!, { when: 'quiet' }))}>Gather tonight <em>while the machine is quiet</em></button>}
          {has('card') && <button disabled={empty} onClick={() => go_({ action: 'card' })}>Ask on the Altar <em>a card asks you what this should become</em></button>}
          {actions.filter((a) => a.builtin && !a.needsProject && !['voice', 'gather', 'card'].includes(a.id)).map((a) => <button key={a.id} disabled={empty} onClick={() => go_(deed(a))}>{a.label} <em>{a.description}</em></button>)}
          {offered.length > 0 && <small>From your plugins</small>}
          {offered.map((a) => <button key={a.id} disabled={empty} onClick={() => go_(deed(a))} title={a.description}>{a.label} <em>{plugins.find((p) => p.id === a.plugin)?.name ?? a.plugin}{a.description ? `: ${a.description}` : ''}</em></button>)}
          {(sharpen || draftProject || conveneBench) && <small>With Talent</small>}
          {sharpen && <button disabled={empty} onClick={() => { box.current?.removeAttribute('open'); sharpen() }}>Sharpen it into a brief <em>Talent asks what is missing</em></button>}
          {draftProject && <button disabled={empty} onClick={() => { box.current?.removeAttribute('open'); draftProject() }}>Draft into project <em>4-axis interview into specs and rungs</em></button>}
          {conveneBench && <button disabled={empty} onClick={() => { box.current?.removeAttribute('open'); conveneBench() }}>Convene bench <em>Privy Council debates and leaves Clerk minutes</em></button>}
          {anyOutput && <div className="act-out" role="radiogroup" aria-label="Where the answer goes"><small>The answer goes</small>{OUTPUTS.map(([v, label, hint]) => <button key={v} role="radio" aria-checked={output === v} className={output === v ? 'on' : ''} title={hint} onClick={() => { localStorage.setItem('miracle.orison.output', v); setOut(v) }}>{label}</button>)}</div>}
        </div>
      </details>
    </span>
  )
}

// ── When a note changed in two places at once ───────────────────────────────
interface Clash { current: Note; mine: string; merge: NoteMerge }
type Side = 'mine' | 'theirs' | 'both'
type Piece = { text: string } | { mine: string; theirs: string }
/** The fitted-together note as plain stretches and the places where both sides wrote. If the hub's markers cannot be
 *  read back to the collisions it counted, the whole note is treated as one collision: your wording or the other. */
function pieces(c: Clash): Piece[] {
  const out: Piece[] = []
  let plain: string[] = [], mine: string[] | null = null, theirs: string[] | null = null
  for (const line of c.merge.merged.split('\n')) {
    if (!mine && line === '<<<<<<< mine') { if (plain.length) out.push({ text: plain.join('\n') }); plain = []; mine = [] }
    else if (mine && !theirs && line === '=======') theirs = []
    else if (mine && theirs && line === '>>>>>>> current') { out.push({ mine: mine.join('\n'), theirs: theirs.join('\n') }); mine = theirs = null }
    else (theirs ?? mine ?? plain).push(line)
  }
  if (plain.length) out.push({ text: plain.join('\n') })
  const found = out.filter((x) => 'mine' in x).length
  return mine || found !== c.merge.conflicts.length || !found ? [{ mine: c.mine, theirs: c.current.body }] : out
}
const settled = (c: Clash, pick: Side | Side[]) => {
  let i = 0
  return pieces(c).map((x) => { if ('text' in x) return x.text; const s = Array.isArray(pick) ? pick[i++] ?? 'both' : pick; return s === 'mine' ? x.mine : s === 'theirs' ? x.theirs : [x.mine, x.theirs].filter(Boolean).join('\n') }).join('\n')
}

function Merge({ clash, settle, close }: { clash: Clash; settle: (body: string) => void; close: () => void }) {
  const parts = useMemo(() => pieces(clash), [clash])
  const places = parts.filter((x): x is { mine: string; theirs: string } => 'mine' in x)
  const whole = parts.length === 1
  const [picks, setPicks] = useState<Side[]>(() => places.map(() => (whole ? 'mine' : 'both')))
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && close(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [])
  const set = (i: number, s: Side) => setPicks((p) => p.map((x, j) => (j === i ? s : x)))
  return (
    <aside className="history merge" aria-label="This note changed in two places">
      <header><h3>This note changed in two places</h3><small>While you were writing here it was also changed somewhere else: another device, or the hub adding to it. {whole ? 'The two could not be fitted together line by line, so choose which wording to keep.' : `Everything else fitted together by itself. ${places.length === 1 ? 'One place' : `${places.length} places`} did not: choose what to keep there.`}</small><button className="ghost icon-btn" onClick={close} aria-label="Close"><Icon name="x" size={16} /></button></header>
      <div className="history-body">
        <div className="history-view">
          {places.map((x, i) => (
            <fieldset key={i} className="place">
              {!whole && <legend>Place {i + 1} of {places.length}</legend>}
              <div className="sides">
                <button className={picks[i] !== 'theirs' ? 'on' : ''} onClick={() => set(i, 'mine')} aria-pressed={picks[i] === 'mine'}><small>What you wrote here</small><pre>{x.mine || '(nothing: you took this out)'}</pre></button>
                <button className={picks[i] !== 'mine' ? 'on' : ''} onClick={() => set(i, 'theirs')} aria-pressed={picks[i] === 'theirs'}><small>What it says now</small><pre>{x.theirs || '(nothing: it was taken out)'}</pre></button>
              </div>
              <div className="pick" role="radiogroup" aria-label="What to keep here">
                {([['mine', 'Keep mine'], ['theirs', 'Keep theirs'], ['both', 'Keep both, mine first']] as [Side, string][]).map(([v, label]) => <button key={v} role="radio" aria-checked={picks[i] === v} className={`chip ${picks[i] === v ? 'on' : ''}`} onClick={() => set(i, v)}>{label}</button>)}
              </div>
            </fieldset>
          ))}
          <div className="acts"><button className="primary" onClick={() => settle(settled(clash, picks))}>Keep it this way</button><small>What the note says now goes into History first, so it can be brought back. Close this and leave, and both wordings are kept.</small></div>
        </div>
      </div>
    </aside>
  )
}

function Remind({ at, set, close }: { at?: string; set: (iso: string | null) => void; close: () => void }) {
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  const [val, setVal] = useState(at ? local(new Date(at)) : '')
  const quick = useMemo(() => {
    const now = new Date()
    const day = (add: number, h: number) => { const d = new Date(now); d.setDate(d.getDate() + add); d.setHours(h, 0, 0, 0); return d }
    return [
      ['In an hour', new Date(now.getTime() + 3600_000)],
      now.getHours() < 17 ? ['This evening', day(0, 18)] : ['Tonight', new Date(now.getTime() + 2 * 3600_000)],
      ['Tomorrow morning', day(1, 9)],
      ['Next week', day(7, 9)],
    ] as [string, Date][]
  }, [])
  return (
    <div className="remind-panel">
      <b>Remind me</b>
      {quick.map(([label, d]) => <button key={label} className="chip" onClick={() => set(d.toISOString())}>{label}</button>)}
      <input type="datetime-local" value={val} onChange={(e) => setVal(e.target.value)} aria-label="Remind me at" />
      <button className="primary small" disabled={!val} onClick={() => set(new Date(val).toISOString())}>Set</button>
      {at && <button className="ghost small" onClick={() => set(null)}>Clear</button>}
      <button className="ghost icon-btn" onClick={close} aria-label="Close"><Icon name="x" size={14} /></button>
      <small>It appears on the Scroll and under Shelves, Reminders, with the note marked due.</small>
    </div>
  )
}

/** Talent's Refinery, a stage at a time: the brief as it stands, and its questions as things to tap. */
function Sharpen({ id, use, close }: { id: string; use: (brief: string) => void; close: () => void }) {
  const [r, setR] = useState<Refined | null>(null)
  const [busy, setBusy] = useState(true)
  const [err, setErr] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [remark, setRemark] = useState('')
  const stage = async (first = false) => {
    setBusy(true); setErr('')
    try {
      const next = await api.sharpenNote(first ? { note: id } : { note: id, session: r?.session, answers, remark })
      setR(next); setAnswers({}); setRemark('')
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) }
    setBusy(false)
  }
  useEffect(() => { void stage(true) }, [id])
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && close(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [])
  const answered = Object.values(answers).some((a) => a.trim()) || !!remark.trim()
  return (
    <aside className="history sharpen" aria-label="Sharpen this note into a brief">
      <header><h3>Sharpen into a brief</h3><small>Talent’s Refinery rewrites the note as a brief a worker can act on, and asks only what would change the work. Your note is untouched until you say so.</small><button className="ghost icon-btn" onClick={close} aria-label="Close"><Icon name="x" size={16} /></button></header>
      <div className="history-body">
        {busy && <p className="pad sharpen-wait"><i className="knot k-topic g-gathering" /> {r ? 'Working your answers in…' : 'Reading the note…'} <small>Up to a minute on the local model.</small></p>}
        {err && <div className="pad"><p><b className="red">It could not be sharpened.</b> {err}</p><button className="ghost" onClick={() => void stage(!r)}>Try again</button></div>}
        {r && <div className="history-view" aria-busy={busy}>
          <p className={r.ready ? 'gilt-line' : 'dim'}>{r.ready ? <><Icon name="check" size={14} /> The Refinery calls this ready.</> : r.open.length ? <>Still unsettled: {r.open.join('; ')}.</> : 'A first pass.'}</p>
          <Md src={r.brief} />
          {r.questions.length > 0 && <div className="asks">
            {r.questions.map((q) => (
              <fieldset key={q.id} disabled={busy}>
                <legend>{q.text}</legend>
                <div>{q.options.map((o) => <button key={o} className={`chip ${answers[q.id] === o ? 'on' : ''}`} aria-pressed={answers[q.id] === o} onClick={() => setAnswers((a) => ({ ...a, [q.id]: a[q.id] === o ? '' : o }))}>{o}</button>)}</div>
                <input placeholder="or say it your way" value={q.options.includes(answers[q.id] ?? '') ? '' : answers[q.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} aria-label={`Your own answer: ${q.text}`} />
              </fieldset>
            ))}
          </div>}
          <input className="remark" placeholder="Anything else it should know or change" value={remark} disabled={busy} onChange={(e) => setRemark(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && answered && !busy && void stage()} aria-label="A remark for the Refinery" />
          <div className="acts">
            <button className="primary" disabled={busy} onClick={() => use(r.brief)}>Use this brief</button>
            <button className="ghost" disabled={busy || !answered} onClick={() => void stage()}>Refine with my answers</button>
            <small>Using it replaces the note’s words; the old ones stay in History. Then put it to work as usual.</small>
          </div>
        </div>}
      </div>
    </aside>
  )
}

function History({ id, current, restore, close }: { id: string; current: string; restore: (body: string) => void; close: () => void }) {
  const [list, setList] = useState<NoteVersion[] | null>(null)
  const [seen, setSeen] = useState<{ ts: string; body: string } | null>(null)
  useEffect(() => { api.noteHistory(id).then(setList).catch(() => setList([])) }, [id])
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && close(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [])
  return (
    <aside className="history" aria-label="History of this note">
      <header><h3>History</h3><small>What this note said before it changed. One copy every few minutes of writing, the last fifty kept.</small><button className="ghost icon-btn" onClick={close} aria-label="Close history"><Icon name="x" size={16} /></button></header>
      <div className="history-body">
        <ul className="rows">
          {list?.map((v) => <li key={v.ts}><button className={`row ${seen?.ts === v.ts ? 'on' : ''}`} onClick={() => void api.noteVersion(id, v.ts).then(setSeen).catch(() => {})}><div><b>{whenText(v.ts)}</b><small>{v.words} words · {since(v.ts)}</small></div></button></li>)}
          {list && !list.length && <li className="pad dim"><i>Nothing older yet. Earlier wording is kept from the first change onward.</i></li>}
        </ul>
        {seen && <div className="history-view"><Md src={seen.body} /><div className="acts"><button className="primary" disabled={seen.body === current} onClick={() => restore(seen.body)}>Bring these words back</button><small>Today’s wording is kept in History first.</small></div></div>}
      </div>
    </aside>
  )
}
