// Orison at a desk: the navigator. Two columns beside the page. The shelves say where you are looking (a place,
// a notebook, the kinds and tags that narrow it); the list shows what is there, in the order you choose. Both fold
// away into a prayer rope down the edge of the window, one knot a note, so the page gets the room and the notes
// stay one press away. A phone never comes here: it has its own list (List.tsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type NoteKind, type NotePerson, type NoteSummary, type NotesMeta, type TrashedNote } from '../../api'
import { cast } from '../../aether'
import { go } from '../../router'
import { stash, stashed } from '../../phone'
import { tidy } from './List'
import { Empty, PageHead } from '../../shell'
import { HoldSeal, Icon } from '../../sigils'
import { plain } from '../../skin'
import { ago, attempt, useHub } from '../../store'
import { KINDS, Knot, due, sharedWith, whenText } from '../Orison'
import './desk.css'

type Place = 'all' | 'unfiled' | 'pinned' | 'reminders' | 'shared' | 'archive' | 'trash' | `book:${string}`
type Sort = 'changed' | 'created' | 'title'
type Fold = 'open' | 'list' | 'rope'
interface View { fold: Fold; /** what the rope opens back into */ back: 'open' | 'list'; where: Place; kinds: NoteKind[]; tags: string[]; sort: Sort; dense: boolean; /** sections and branches folded shut */ shut: string[]; /** width of the list column */ w: number }
const VIEW = 'miracle.orison.desk'
const FIRST: View = { fold: 'open', back: 'open', where: 'all', kinds: [], tags: [], sort: 'changed', dense: false, shut: [], w: 320 }
const loadView = (): View => { try { return { ...FIRST, ...(JSON.parse(localStorage.getItem(VIEW) ?? '{}') as Partial<View>) } } catch { return FIRST } }

export interface DeskEditor { meta: NotesMeta | null; people: NotePerson[]; changed: () => void; setLens: (l: string) => void; seed: { kind?: NoteKind; notebook?: string; tags?: string[] } }

const NOTES = 'application/x-miracle-notes', BOOK = 'application/x-miracle-book'
const NONE: NoteSummary[] = []
const within = (have: string | undefined, path: string) => !!have && (have === path || have.startsWith(path + '/'))
const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const own = (n: Pick<NoteSummary, 'access'>) => !n.access || n.access === 'owner'
const some = (n: number, one = 'note') => (n === 1 ? `One ${one}` : `${n} ${one}s`)
const cleanBook = (v: string) => v.split('/').map((p) => p.trim()).filter(Boolean).join('/').slice(0, 60)
const cleanTag = (v: string) => v.replace(/^#/, '').trim().toLowerCase().replace(/\s+/g, '-')

/** The line under a title: what the note goes on to say, or how far its checklist has got. */
const glimpse = (n: NoteSummary) => { const t = tidy(n.excerpt, n.title); return t.text || (t.tasks.length ? `${t.tasks.filter((x) => x.done).length} of ${t.tasks.length} done: ${t.tasks.map((x) => x.text).join(', ')}` : n.title ? '' : 'empty') }

interface Twig { path: string; label: string; count: number; kids: Twig[] }
/** How many notes sit at or under each path, a note counted once however many of its names fall there. */
function tally(lists: string[][]): Map<string, number> {
  const m = new Map<string, number>()
  for (const l of lists) {
    const pre = new Set<string>()
    for (const t of l) { const parts = t.split('/'); for (let i = 1; i <= parts.length; i++) pre.add(parts.slice(0, i).join('/')) }
    for (const p of pre) m.set(p, (m.get(p) ?? 0) + 1)
  }
  return m
}
function grow(paths: Iterable<string>, counts: Map<string, number>): Twig[] {
  const root: Twig = { path: '', label: '', count: 0, kids: [] }
  const seen = new Map<string, Twig>([['', root]])
  for (const full of [...new Set(paths)].sort((a, b) => a.localeCompare(b))) {
    let at = ''
    for (const part of full.split('/')) {
      const p = at ? `${at}/${part}` : part
      if (!seen.has(p)) { const t: Twig = { path: p, label: part, count: counts.get(p) ?? 0, kids: [] }; seen.get(at)!.kids.push(t); seen.set(p, t) }
      at = p
    }
  }
  return root.kids
}

const PLACES: { id: Place; label: string; icon: string; hint: string }[] = [
  { id: 'all', label: 'All notes', icon: 'orison', hint: 'Every note that is not put away' },
  { id: 'pinned', label: 'Pinned', icon: 'pin', hint: 'Notes you pinned. Drop a note here to pin it' },
  { id: 'reminders', label: 'Reminders', icon: 'bell', hint: 'Notes with a reminder set' },
  { id: 'shared', label: 'Shared', icon: 'people', hint: 'Notes you share with someone, or someone shares with you' },
  { id: 'unfiled', label: 'Unfiled', icon: 'textline', hint: 'Notes in no notebook. Drop a note here to take it out of its notebook' },
]
const placeName = (p: Place) => (p.startsWith('book:') ? leaf(p.slice(5)) : p === 'archive' ? 'Archive' : p === 'trash' ? 'Trash' : PLACES.find((x) => x.id === p)?.label ?? 'All notes')
const SORTS: [Sort, string, string][] = [['changed', 'Last changed', 'changed'], ['created', 'First written', 'written'], ['title', 'Title', 'title']]

/** The list cut into stretches a person would name: pinned first, then by day, week and month. */
function stretches(list: NoteSummary[], sort: Sort, pinFirst: boolean): { label: string; notes: NoteSummary[] }[] {
  const when = (n: NoteSummary) => Date.parse((sort === 'created' ? n.createdAt : undefined) ?? n.updatedAt)
  const sorted = [...list].sort((a, b) => (sort === 'title' ? (a.title || 'Untitled').localeCompare(b.title || 'Untitled') : when(b) - when(a)) || a.id.localeCompare(b.id))
  const out: { label: string; notes: NoteSummary[] }[] = []
  const pinned = pinFirst ? sorted.filter((n) => n.pinned) : []
  if (pinned.length) out.push({ label: 'Pinned', notes: pinned })
  const rest = pinFirst ? sorted.filter((n) => !n.pinned) : sorted
  if (sort === 'title') { if (rest.length) out.push({ label: pinned.length ? 'Everything else' : '', notes: rest }); return out }
  const now = new Date(), day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const name = (t: number) => {
    if (t >= day0) return 'Today'
    if (t >= day0 - 86400_000) return 'Yesterday'
    if (t >= day0 - 6 * 86400_000) return 'This week'
    const d = new Date(t)
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'This month'
    return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' })
  }
  for (const n of rest) { const label = name(when(n)); const last = out[out.length - 1]; if (last && last.label === label) last.notes.push(n); else out.push({ label, notes: [n] }) }
  return out
}

/** A small menu where the pointer is. It closes on a press anywhere else, or Escape. */
function Pop({ at, close, children, label }: { at: { x: number; y: number }; close: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(at)
  useLayoutEffect(() => { const r = ref.current!.getBoundingClientRect(); setPos({ x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) }) }, [at.x, at.y])
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('pointerdown', down, true); window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true) }
  }, [])
  return createPortal(<div ref={ref} className="nav-pop" role="menu" aria-label={label} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>{children}</div>, document.body)
}

/** Choose one of a list of names, or type a new one. Used to file notes in a notebook and to tag them. */
function Chooser({ names, mark, placeholder, none, make, pick }: { names: string[]; mark: string; placeholder: string; none?: string; make: (typed: string) => string; pick: (name: string) => void }) {
  const [typed, setTyped] = useState('')
  const want = make(typed)
  const shown = names.filter((n) => n.toLowerCase().includes(typed.trim().toLowerCase()))
  const fresh = want && !names.some((n) => n.toLowerCase() === want.toLowerCase())
  return (
    <div className="nav-choose">
      <input autoFocus value={typed} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (fresh) pick(want); else if (shown.length) pick(shown.find((n) => n.toLowerCase() === want.toLowerCase()) ?? shown[0]) } }} />
      <div className="nav-choose-list">
        {none && !typed && <button role="menuitem" onClick={() => pick('')}><i>{none}</i></button>}
        {shown.map((n) => <button key={n} role="menuitem" onClick={() => pick(n)} style={{ paddingLeft: `${0.8 + (mark ? 0 : n.split('/').length - 1) * 0.9}em` }}><span data-own>{mark}{mark ? n : leaf(n)}</span>{!mark && n.includes('/') && <em data-own>{parentOf(n)}</em>}</button>)}
        {fresh && <button role="menuitem" className="fresh" onClick={() => pick(want)}><Icon name="plus" size={12} /> <span>New: <b data-own>{mark}{want}</b></span></button>}
        {!shown.length && !fresh && <small>Type a name.</small>}
      </div>
    </div>
  )
}

/** A name being typed in place: Enter or leaving keeps it, Escape lets it go. */
function Naming({ was = '', placeholder, done }: { was?: string; placeholder: string; done: (v: string | null) => void }) {
  const over = useRef(false)
  const end = (v: string | null) => { if (over.current) return; over.current = true; done(v) }
  return <input className="nav-naming" autoFocus defaultValue={was} placeholder={placeholder} aria-label={placeholder} onFocus={(e) => e.currentTarget.select()}
    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); end(e.currentTarget.value) } else if (e.key === 'Escape') { e.stopPropagation(); end(null) } }}
    onBlur={(e) => end(e.currentTarget.value.trim() && e.currentTarget.value.trim() !== was ? e.currentTarget.value : null)} />
}

type PopWhat = { what: 'note' | 'move' | 'tag'; ids: string[] } | { what: 'book'; name: string } | { what: 'tagrow'; tag: string } | { what: 'view' }
type PopState = { at: { x: number; y: number } } & PopWhat
type Editing = { what: 'newbook'; parent: string } | { what: 'book'; name: string } | { what: 'tag'; tag: string }

export function Desk({ id, editor }: { id: string; editor: (d: DeskEditor) => ReactNode }) {
  const who = useHub((s) => s.me?.actor.id)
  const tick = useHub((s) => (s.tick.note ?? 0) + (s.tick.gather ?? 0))
  const toast = useHub((s) => s.toast)
  const [view, setView] = useState(loadView)
  const set = useCallback((patch: Partial<View>) => setView((old) => { const next = { ...old, ...patch }; localStorage.setItem(VIEW, JSON.stringify(next)); return next }), [])
  const { fold, where, kinds, tags, sort, dense, shut } = view
  const [all, setAll] = useState<NoteSummary[] | null>(() => stashed<NoteSummary[]>(who, 'notes'))
  const [away, setAway] = useState<NoteSummary[] | null>(null)
  const [trash, setTrash] = useState<TrashedNote[]>([])
  const [hits, setHits] = useState<NoteSummary[] | null>(null)
  const [meta, setMeta] = useState<NotesMeta | null>(null)
  const [people, setPeople] = useState<NotePerson[]>([])
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [mine, setMine] = useState(0)
  const bump = useCallback(() => setMine((n) => n + 1), [])
  const [sel, setSel] = useState<Set<string>>(() => new Set())
  const anchor = useRef('')
  const [pop, setPop] = useState<PopState | null>(null)
  const [armed, setArmed] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [tip, setTip] = useState<{ x: number; y: number; text: string; sub: string } | null>(null)
  const [wide, setWide] = useState<number | null>(null)
  const capture = useRef<HTMLInputElement>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => { api.notePeople().then(setPeople).catch(() => {}) }, [])
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 180); return () => clearTimeout(t) }, [q])
  useEffect(() => {
    let live = true
    api.notesMeta().then((m) => live && setMeta(m)).catch(() => {})
    api.notes({}).then((l) => { if (!live) return; setAll(l); stash(who, 'notes', l.slice(0, 60)) }).catch(() => live && setAll((was) => was ?? NONE))
    if (where === 'archive') api.notes({ archived: 1 }).then((l) => live && setAway(l)).catch(() => live && setAway(NONE))
    if (where === 'trash') api.noteTrash().then((t) => live && setTrash(t)).catch(() => live && setTrash([]))
    return () => { live = false }
  }, [tick, mine, where])
  useEffect(() => {
    if (!dq) { setHits(null); return }
    let live = true
    api.notes({ q: dq }).then((l) => live && setHits(l)).catch(() => live && setHits(NONE))
    return () => { live = false }
  }, [dq, tick, mine])
  useEffect(() => { setArmed(false) }, [pop])

  const notes = all ?? NONE
  const byId = useMemo(() => new Map([...(hits ?? NONE), ...(away ?? NONE), ...notes].map((n) => [n.id, n])), [notes, away, hits])
  const book = where.startsWith('book:') ? where.slice(5) : ''
  const inPlace = useCallback((n: NoteSummary) => (book ? within(n.notebook, book) : where === 'unfiled' ? !n.notebook && own(n) : where === 'pinned' ? n.pinned : where === 'reminders' ? !!n.remindAt : where === 'shared' ? !!n.shared?.length : true), [where, book])
  const hasTags = (n: NoteSummary, want: string[]) => want.every((t) => n.tags.some((x) => within(x, t)))
  const placed = useMemo(() => (where === 'archive' ? away ?? NONE : where === 'trash' ? NONE : notes.filter(inPlace)), [notes, away, where, inPlace])
  const kinded = useMemo(() => (kinds.length ? placed.filter((n) => kinds.includes(n.kind)) : placed), [placed, kinds])
  const shown = useMemo(() => (dq ? hits ?? NONE : kinded.filter((n) => hasTags(n, tags))), [dq, hits, kinded, tags])
  const groups = useMemo(() => (dq ? [{ label: '', notes: shown }] : stretches(shown, sort, where !== 'pinned')), [shown, sort, where, dq])
  const flat = useMemo(() => groups.flatMap((g) => g.notes), [groups])
  const loading = dq ? !hits : where === 'archive' ? !away : !all

  const bookCounts = useMemo(() => tally(notes.filter((n) => n.notebook && own(n)).map((n) => [n.notebook!])), [notes])
  const bookPaths = useMemo(() => [...new Set([...(meta?.notebooks.map((b) => b.name) ?? []), ...notes.filter((n) => n.notebook && own(n)).map((n) => n.notebook!)])].sort((a, b) => a.localeCompare(b)), [meta, notes])
  const bookTree = useMemo(() => grow(bookPaths, bookCounts), [bookPaths, bookCounts])
  const tagCounts = useMemo(() => tally(kinded.map((n) => n.tags)), [kinded])
  const tagPaths = useMemo(() => [...new Set([...tagCounts.keys()].filter((t) => !t.includes('/') || tagCounts.has(t)).concat(tags))], [tagCounts, tags])
  const tagTree = useMemo(() => grow(tagPaths, tagCounts).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)), [tagPaths, tagCounts])
  const allTags = useMemo(() => [...new Set(notes.flatMap((n) => n.tags))].sort(), [notes])
  const kindCounts = useMemo(() => { const c: Record<string, number> = {}; for (const n of placed) c[n.kind] = (c[n.kind] ?? 0) + 1; return c }, [placed])
  const counts: Record<string, number | undefined> = { all: notes.length, pinned: notes.filter((n) => n.pinned).length, reminders: notes.filter((n) => n.remindAt).length, shared: notes.filter((n) => n.shared?.length).length, unfiled: notes.filter((n) => !n.notebook && own(n)).length, archive: meta?.archived, trash: meta?.trash }
  const dueNow = notes.filter(due).length

  const seed = useMemo(() => ({ ...(kinds.length === 1 && kinds[0] !== 'thought' ? { kind: kinds[0] } : {}), ...(book ? { notebook: book } : {}), ...(tags.length ? { tags } : {}) }), [kinds, book, tags])
  // All notes means all of them: it lets go of the kinds and tags too. Any other place keeps what narrows it.
  const goTo = (p: Place) => { setQ(''); setSel(new Set()); set({ where: p, ...(p === 'all' || p === 'archive' || p === 'trash' ? { kinds: [], tags: [] } : {}) }) }
  const flip = (key: string) => set({ shut: shut.includes(key) ? shut.filter((k) => k !== key) : [...shut, key] })
  const toggleKind = (k: NoteKind) => set({ kinds: kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k] })
  const toggleTag = (t: string) => { setQ(''); set({ tags: tags.includes(t) ? tags.filter((x) => x !== t) : [...tags.filter((x) => !within(t, x) && !within(x, t)), t] }) }
  const foldTo = (f: Fold) => { setTip(null); set(f === 'rope' ? { fold: f, back: fold === 'rope' ? view.back : fold } : { fold: f }) }
  const unfold = (focus?: boolean) => { foldTo(view.back); if (focus) setTimeout(() => search.current?.focus(), 60) }
  /** What the note page asks for when a #tag written in a note is pressed. */
  const setLens = (l: string) => { setQ(''); if (l.startsWith('tag:')) set({ where: 'all', kinds: [], tags: [l.slice(4)], ...(fold === 'rope' ? { fold: view.back } : {}) }); else set({ where: 'all', kinds: [], tags: [] }) }

  // ── what can be done to notes, one or many at once. The list moves first; the hub is told behind it. ──
  const patch = (ids: Iterable<string>, change: (n: NoteSummary) => NoteSummary) => { const s = new Set(ids); setAll((l) => l && l.map((n) => (s.has(n.id) ? change(n) : n))) }
  const picked = (ids: string[]) => ids.map((i) => byId.get(i)).filter((n): n is NoteSummary => !!n)
  const each = async (ns: NoteSummary[], run: (n: NoteSummary) => Promise<unknown>) => { const done = await Promise.all(ns.map((n) => attempt(() => run(n)))); bump(); return done.filter((d) => d !== undefined).length }
  const notYours = (ids: string[], ns: NoteSummary[]) => { if (ids.length && !ns.length) toast('Only the person whose note it is can file it.', 'info') }
  const file = async (ids: string[], to: string) => {
    const mineOf = picked(ids).filter(own); notYours(ids, mineOf)
    const ns = mineOf.filter((n) => (n.notebook ?? '') !== to)
    if (!ns.length) return
    const was = ns.map((n) => [n.id, n.notebook ?? ''] as const)
    patch(ns.map((n) => n.id), (n) => ({ ...n, notebook: to || undefined }))
    setSel(new Set())
    if (await each(ns, (n) => api.saveNote(n.id, { notebook: to }))) toast(to ? `${some(ns.length)} moved to ${leaf(to)}.` : `${some(ns.length)} taken out of ${ns.length === 1 ? 'its notebook' : 'their notebooks'}.`, 'info', { label: 'Undo', run: () => void Promise.all(was.map(([i, b]) => api.saveNote(i, { notebook: b }))).then(bump) })
  }
  const tagThem = async (ids: string[], tag: string) => {
    const ns = picked(ids).filter((n) => n.access !== 'view' && !n.tags.includes(tag))
    if (!tag || !ns.length) return
    patch(ns.map((n) => n.id), (n) => ({ ...n, tags: [...n.tags, tag].sort() }))
    setSel(new Set())
    if (await each(ns, (n) => api.saveNote(n.id, { addTags: [tag] }))) toast(`${some(ns.length)} tagged #${tag}.`)
  }
  const pinThem = async (ids: string[], on: boolean) => { const ns = picked(ids).filter((n) => own(n) && n.pinned !== on); notYours(ids, picked(ids).filter(own)); patch(ns.map((n) => n.id), (n) => ({ ...n, pinned: on })); setSel(new Set()); await each(ns, (n) => api.saveNote(n.id, { pinned: on })) }
  const archiveThem = async (ids: string[], on: boolean) => {
    const ns = picked(ids).filter((n) => own(n) && n.archived !== on); notYours(ids, picked(ids).filter(own))
    if (!ns.length) return
    const gone = new Set(ns.map((n) => n.id))
    setAll((l) => l && l.filter((n) => !gone.has(n.id))); setAway((l) => l && l.filter((n) => !gone.has(n.id))); setSel(new Set())
    if (await each(ns, (n) => api.saveNote(n.id, { archived: on }))) toast(on ? `${some(ns.length)} archived. Search still finds ${ns.length === 1 ? 'it' : 'them'}.` : `${some(ns.length)} back among your notes.`, 'info', { label: 'Undo', run: () => void Promise.all(ns.map((n) => api.saveNote(n.id, { archived: !on }))).then(bump) })
  }
  const trashThem = async (ids: string[]) => {
    const ns = picked(ids).filter(own); notYours(ids, ns)
    if (!ns.length) return
    const gone = new Set(ns.map((n) => n.id))
    cast({ verb: 'banish' })
    setAll((l) => l && l.filter((n) => !gone.has(n.id))); setAway((l) => l && l.filter((n) => !gone.has(n.id))); setSel(new Set())
    if (gone.has(id)) go('/orison')
    if (await each(ns, (n) => api.deleteNote(n.id))) toast(`${some(ns.length)} moved to the trash.`, 'info', { label: 'Undo', run: () => void Promise.all(ns.map((n) => api.restoreNote(n.id))).then(bump) })
  }
  const create = async (body = '') => { cast({ verb: 'summon' }); const n = await attempt(() => api.createNote({ body, ...seed })); bump(); return n }
  const open = async () => { const n = await create(); if (n) go('/orison/' + n.id) }
  const today = async () => { const n = await attempt(() => api.today()); if (n) { bump(); go('/orison/' + n.id) } }
  const keep = async (e: React.FormEvent) => {
    e.preventDefault()
    const text = capture.current?.value.trim()
    if (!text) return
    capture.current!.value = ''
    cast({ verb: 'summon', from: capture.current, to: '.nav-list .rope' })
    await create(text)
  }

  // ── notebooks and tags themselves ──
  const makeBook = async (parent: string, typed: string | null) => {
    setEditing(null)
    const name = cleanBook(typed ?? ''); if (!name) return
    const r = await attempt(() => api.createNotebook(parent ? `${parent}/${name}` : name))
    if (r) { bump(); set({ where: `book:${r.name}`, shut: shut.filter((k) => k !== 'sec:books' && k !== `book:${parent}`) }) }
  }
  const moveBook = async (from: string, to: string) => {
    if (!to || to === from) return
    const r = await attempt(() => api.renameNotebook(from, to))
    if (!r) return
    patch(notes.filter((n) => within(n.notebook, from)).map((n) => n.id), (n) => ({ ...n, notebook: to + n.notebook!.slice(from.length) }))
    if (within(book, from)) set({ where: `book:${to + book.slice(from.length)}` })
    bump()
  }
  const renameBook = (from: string, typed: string | null) => { setEditing(null); const name = cleanBook(typed ?? ''); if (name) void moveBook(from, parentOf(from) ? `${parentOf(from)}/${name}` : name) }
  const removeBook = async (name: string) => {
    const r = await attempt(() => api.removeNotebook(name))
    if (!r) return
    if (within(book, name)) set({ where: parentOf(name) ? `book:${parentOf(name)}` : 'all' })
    toast(r.moved ? `Notebook removed. ${some(r.moved)} kept${parentOf(name) ? ` in ${leaf(parentOf(name))}` : ', now unfiled'}.` : 'Notebook removed.')
    bump()
  }
  const renameTag = async (from: string, typed: string | null) => {
    setEditing(null)
    const to = cleanTag(typed ?? ''); if (!to || to === from) return
    const r = await attempt(() => api.renameTag(from, to))
    if (r) { toast(`#${from} is now #${to} on ${some(r.changed).toLowerCase()}.`); if (tags.includes(from)) set({ tags: tags.map((t) => (t === from ? to : t)) }); bump() }
  }
  const removeTag = async (tag: string) => {
    const r = await attempt(() => api.removeTag(tag))
    if (r) { toast(`#${tag} taken off ${some(r.changed).toLowerCase()}. The notes are untouched otherwise.`); if (tags.includes(tag)) set({ tags: tags.filter((t) => t !== tag) }); bump() }
  }

  // ── dragging: notes onto a notebook, a tag, Pinned, the archive or the trash; a notebook into a notebook ──
  const has = (e: React.DragEvent, type: string) => [...e.dataTransfer.types].includes(type)
  const dropOn = (key: string, takesBook: boolean, land: (ids: string[], bookFrom?: string) => void) => ({
    onDragOver: (e: React.DragEvent) => { if (has(e, NOTES) || (takesBook && has(e, BOOK))) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key) } },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); setOver(null); setDragging(false)
      const from = e.dataTransfer.getData(BOOK)
      if (from) { if (takesBook) land([], from); return }
      try { land(JSON.parse(e.dataTransfer.getData(NOTES)) as string[]) } catch { /* not ours */ }
    },
  })
  const dragNote = (e: React.DragEvent, n: NoteSummary) => {
    const ids = sel.has(n.id) ? [...sel] : [n.id]
    e.dataTransfer.setData(NOTES, JSON.stringify(ids)); e.dataTransfer.setData('text/plain', n.title || 'Untitled'); e.dataTransfer.effectAllowed = 'move'
    setDragging(true)
  }

  // ── choosing rows ──
  const toggle = (nid: string) => { anchor.current = nid; setSel((s) => { const n = new Set(s); if (n.has(nid)) n.delete(nid); else n.add(nid); return n }) }
  const rowClick = (e: React.MouseEvent, n: NoteSummary) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (e.shiftKey && anchor.current) {
      const a = flat.findIndex((x) => x.id === anchor.current), b = flat.findIndex((x) => x.id === n.id)
      if (a >= 0 && b >= 0) { setSel((s) => new Set([...s, ...flat.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id)])); return }
    }
    if (e.metaKey || e.ctrlKey) { toggle(n.id); return }
    anchor.current = n.id
    if (sel.size) setSel(new Set())
    go('/orison/' + n.id)
  }
  const listKey = (e: React.KeyboardEvent) => {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('a.row')], at = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus() }
    else if (e.key === 'x' && at >= 0 && flat[at]) { e.preventDefault(); toggle(flat[at].id) }
    else if (e.key === 'Escape' && sel.size) setSel(new Set())
  }
  // Ctrl+\ folds the navigator away and brings it back; Alt+Up and Alt+Down walk the list from anywhere, the page included.
  const keys = useRef((_e: KeyboardEvent) => {})
  keys.current = (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '\\' || e.code === 'Backslash')) { e.preventDefault(); if (fold === 'rope') unfold(); else foldTo('rope') }
    else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && flat.length) {
      e.preventDefault()
      const at = flat.findIndex((n) => n.id === id), next = flat[at < 0 ? 0 : Math.max(0, Math.min(flat.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next && next.id !== id) go('/orison/' + next.id)
    }
  }
  useEffect(() => { const h = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [])
  useEffect(() => { if (fold !== 'rope') document.querySelector('.nav-list a.row.on')?.scrollIntoView({ block: 'nearest' }) }, [id, fold])

  // ── dragging the edge to make the list wider or narrower ──
  const grip = (e: React.PointerEvent) => {
    e.preventDefault()
    const from = e.clientX, was = view.w
    let now = was
    const move = (ev: PointerEvent) => { now = Math.max(250, Math.min(560, was + ev.clientX - from)); setWide(now) }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setWide(null); set({ w: now }) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const menuAt = (e: React.MouseEvent, p: PopWhat) => { e.preventDefault(); e.stopPropagation(); const r = e.type === 'contextmenu' ? null : (e.currentTarget as HTMLElement).getBoundingClientRect(); setPop({ ...p, at: r ? { x: r.left, y: r.bottom + 4 } : { x: e.clientX, y: e.clientY } } as PopState) }
  const shut_ = () => setPop(null)

  // ── the shelves ──
  const twig = (t: Twig, depth: number, kind: 'book' | 'tag') => {
    const key = `${kind}:${t.path}`, open = !shut.includes(key)
    const on = kind === 'book' ? book === t.path : tags.includes(t.path)
    const renaming = editing && ((kind === 'book' && editing.what === 'book' && editing.name === t.path) || (kind === 'tag' && editing.what === 'tag' && editing.tag === t.path))
    const drop = kind === 'book'
      ? dropOn(key, true, (ids, from) => { if (from) { if (!within(t.path, from)) void moveBook(from, `${t.path}/${leaf(from)}`) } else void file(ids, t.path) })
      : dropOn(key, false, (ids) => void tagThem(ids, t.path))
    return (
      <li key={t.path} role="treeitem" aria-expanded={t.kids.length ? open : undefined} aria-selected={on}>
        <div className={`spot ${on ? 'on' : ''} ${over === key ? 'over' : ''} ${kind}`} style={{ paddingLeft: 8 + depth * 14 }} {...drop}
          draggable={kind === 'book' && !renaming} onDragStart={kind === 'book' ? (e) => { e.dataTransfer.setData(BOOK, t.path); e.dataTransfer.setData('text/plain', t.path); e.dataTransfer.effectAllowed = 'move'; setDragging(true) } : undefined} onDragEnd={() => { setDragging(false); setOver(null) }}
          onContextMenu={(e) => menuAt(e, kind === 'book' ? { what: 'book', name: t.path } : { what: 'tagrow', tag: t.path })}>
          {t.kids.length ? <button className={`bare tw ${open ? 'open' : ''}`} aria-label={open ? 'Fold' : 'Unfold'} onClick={() => flip(key)}><Icon name="down" size={11} /></button> : <i className="tw" />}
          {renaming
            ? <Naming was={kind === 'book' ? t.label : t.path} placeholder={kind === 'book' ? 'Notebook name' : 'Tag'} done={(v) => (kind === 'book' ? renameBook(t.path, v) : void renameTag(t.path, v))} />
            : <button className="bare pl-main" onClick={() => (kind === 'book' ? goTo(on ? 'all' : `book:${t.path}`) : toggleTag(t.path))} onDoubleClick={() => kind === 'book' && setEditing({ what: 'book', name: t.path })} title={kind === 'book' ? 'Show this notebook. Drop notes on it to file them here' : 'Narrow to notes with this tag. Press another to narrow further'}>
                {kind === 'book' ? <Icon name="book" size={14} /> : <span className="hash">#</span>}<span className="pl-name" data-own>{t.label}</span>
              </button>}
          {!renaming && <em>{t.count || ''}</em>}
          {!renaming && <button className="bare pl-more" aria-label={`More for ${t.label}`} onClick={(e) => menuAt(e, kind === 'book' ? { what: 'book', name: t.path } : { what: 'tagrow', tag: t.path })}><Icon name="dots" size={14} /></button>}
        </div>
        {(open || (editing?.what === 'newbook' && editing.parent === t.path)) && (t.kids.length > 0 || (kind === 'book' && editing?.what === 'newbook' && editing.parent === t.path)) && (
          <ul role="group">
            {t.kids.map((k) => twig(k, depth + 1, kind))}
            {kind === 'book' && editing?.what === 'newbook' && editing.parent === t.path && <li><div className="spot" style={{ paddingLeft: 8 + (depth + 1) * 14 }}><i className="tw" /><Icon name="book" size={14} /><Naming placeholder="Notebook name" done={(v) => void makeBook(t.path, v)} /></div></li>}
          </ul>
        )}
      </li>
    )
  }
  const section = (key: string, title: string, more?: ReactNode) => (
    <div className="shelf-head">
      <button className={`bare tw ${shut.includes(key) ? '' : 'open'}`} aria-label={shut.includes(key) ? `Show ${title}` : `Hide ${title}`} aria-expanded={!shut.includes(key)} onClick={() => flip(key)}><Icon name="down" size={11} /></button>
      <small onClick={() => flip(key)}>{title}</small>{more}
    </div>
  )
  const quick = (p: { id: Place; label: string; icon: string; hint: string }) => {
    const drop = p.id === 'pinned' ? dropOn(p.id, false, (ids) => void pinThem(ids, true)) : p.id === 'unfiled' ? dropOn(p.id, false, (ids) => void file(ids, '')) : p.id === 'archive' ? dropOn(p.id, false, (ids) => void archiveThem(ids, true)) : p.id === 'trash' ? dropOn(p.id, false, (ids) => void trashThem(ids)) : {}
    return (
      <li key={p.id}>
        <div className={`spot ${where === p.id && !dq ? 'on' : ''} ${over === p.id ? 'over' : ''}`} {...drop}>
          <button className="bare pl-main" onClick={() => goTo(p.id)} title={p.hint} aria-pressed={where === p.id && !dq}><Icon name={p.icon} size={14} /><span className="pl-name">{p.label}</span></button>
          {p.id === 'reminders' && dueNow > 0 ? <em className="due" title="Reminders that have come due">{dueNow} due</em> : <em>{counts[p.id] || ''}</em>}
        </div>
      </li>
    )
  }
  const shelf = (
    <div className={`nav-shelf ${dragging ? 'dragging' : ''}`} role="tree" aria-label="Where to look">
      <ul className="spots">{PLACES.filter((p) => p.id === 'all' || p.id === 'unfiled' || counts[p.id] || where === p.id).map(quick)}</ul>

      {section('sec:kinds', 'Kinds', kinds.length > 0 && <button className="bare shelf-clear" onClick={() => set({ kinds: [] })}>all</button>)}
      {!shut.includes('sec:kinds') && (
        <ul className="spots">
          {KINDS.map((k) => (
            <li key={k.id}><div className={`spot kind ${kinds.includes(k.id) ? 'on' : ''}`}>
              <button className="bare pl-main" role="checkbox" aria-checked={kinds.includes(k.id)} title={k.hint} onClick={() => toggleKind(k.id)}><i className={`knot k-${k.id}`} /><span className="pl-name">{k.many}</span></button>
              <em>{kindCounts[k.id] || ''}</em>
            </div></li>
          ))}
        </ul>
      )}

      <div {...dropOn('sec:books', true, (_ids, from) => { if (from && parentOf(from)) void moveBook(from, leaf(from)) })} className={over === 'sec:books' ? 'over-head' : ''}>
        {section('sec:books', 'Notebooks', <button className="bare shelf-add" aria-label="New notebook" title="New notebook" onClick={() => { set({ shut: shut.filter((k) => k !== 'sec:books') }); setEditing({ what: 'newbook', parent: '' }) }}><Icon name="plus" size={13} /></button>)}
      </div>
      {!shut.includes('sec:books') && (
        <ul className="spots">
          {bookTree.map((t) => twig(t, 0, 'book'))}
          {editing?.what === 'newbook' && !editing.parent && <li><div className="spot"><i className="tw" /><Icon name="book" size={14} /><Naming placeholder="Notebook name" done={(v) => void makeBook('', v)} /></div></li>}
          {!bookTree.length && !editing && <li className="shelf-none">A notebook holds notes that belong together. <button className="bare linkish" onClick={() => setEditing({ what: 'newbook', parent: '' })}>Make one</button>, then drag notes onto it.</li>}
        </ul>
      )}

      {section('sec:tags', 'Tags', tags.length > 0 && <button className="bare shelf-clear" onClick={() => set({ tags: [] })}>clear</button>)}
      {!shut.includes('sec:tags') && (
        <ul className="spots">
          {tagTree.map((t) => twig(t, 0, 'tag'))}
          {!tagTree.length && <li className="shelf-none">{where === 'all' && !kinds.length ? <>Type <b>#word</b> in a note and it shows up here.</> : 'No tags on these notes.'}</li>}
        </ul>
      )}

      <ul className="spots put-away">{[{ id: 'archive' as Place, label: 'Archive', icon: 'archive', hint: 'Notes put away. Search still finds them. Drop a note here to archive it' }, { id: 'trash' as Place, label: 'Trash', icon: 'trash', hint: 'Deleted notes wait here. Drop a note here to delete it' }].map(quick)}</ul>
    </div>
  )

  // ── the list ──
  const crumbs = book ? book.split('/').map((part, i, parts) => ({ label: part, to: `book:${parts.slice(0, i + 1).join('/')}` as Place })) : [{ label: placeName(where), to: where }]
  const row = (n: NoteSummary) => {
    const chosen = sel.has(n.id), withWhom = sharedWith(n, people)
    const showBook = n.notebook && n.notebook !== book
    return (
      <li key={n.id} className={`nrow ${chosen ? 'sel' : ''}`}>
        <button className="bare bead" aria-label={chosen ? 'Leave this note out' : 'Choose this note'} aria-pressed={chosen} title="Choose it, to move, tag or put away several at once (Ctrl+click, Shift+click)" onClick={() => toggle(n.id)}><Icon name="check" size={11} /></button>
        <a className={`row ${n.id === id ? 'on' : ''} ${n.archived ? 'archived' : ''}`} data-entity={`note:${n.id}`} href={'/orison/' + n.id} draggable
          onClick={(e) => rowClick(e, n)} onContextMenu={(e) => menuAt(e, { what: 'note', ids: sel.has(n.id) ? [...sel] : [n.id] })} onDragStart={(e) => dragNote(e, n)} onDragEnd={() => { setDragging(false); setOver(null) }}>
          <Knot n={n} />
          <div>
            <b data-own>{n.pinned && <span className="pin" title="Pinned">{plain ? '★ ' : '✠ '}</span>}{n.title || 'Untitled'}</b>
            {dq && n.snippet ? <small dangerouslySetInnerHTML={{ __html: n.snippet }} /> : !dense && glimpse(n) && <small data-own>{glimpse(n)}</small>}
            {!dense && (showBook || n.tags.length > 0 || n.remindAt || withWhom) && <span className="row-tags">{withWhom && <em className="with" data-own>{withWhom}</em>}{n.remindAt && <em className={due(n) ? 'due' : ''}>{due(n) ? 'due ' : ''}{whenText(n.remindAt)}</em>}{showBook && <em className="book" data-own>{book && within(n.notebook, book) ? n.notebook!.slice(book.length + 1) : n.notebook}</em>}{n.tags.slice(0, 3).map((t) => <em key={t} data-own>#{t}</em>)}</span>}
          </div>
          <span className="meta"><time>{ago(sort === 'created' ? n.createdAt ?? n.updatedAt : n.updatedAt)}</time>{n.archived && <em>archived</em>}</span>
        </a>
      </li>
    )
  }
  const narrowed = kinds.length > 0 || tags.length > 0
  const list = (
    <div className="nav-list">
      <div className="note-search">
        <Icon name="search" size={15} />
        <input ref={search} type="search" placeholder="Search every note, archive too" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search notes" />
      </div>
      <form className="capture" onSubmit={(e) => void keep(e)}>
        <i className="knot k-thought" />
        <input ref={capture} placeholder={book ? `Catch a thought in ${leaf(book)}` : 'Catch a thought. Enter keeps it.'} aria-label="Catch a thought" enterKeyHint="done" autoComplete="off" />
        <button type="button" className="chip today" onClick={() => void today()} title="Opens today’s daily note. It is made if it is not there yet.">Today</button>
      </form>
      <div className="trail">
        {fold === 'list' && <button className="ghost icon-btn trail-shelves" title="Show the shelves: notebooks, tags, kinds" aria-label="Show the shelves" onClick={() => foldTo('open')}><Icon name="book" size={15} /></button>}
        <span className="crumbs">
          {dq ? <b>Search</b> : crumbs.map((c, i) => <span key={c.to}>{i > 0 && <i>›</i>}<button className={i === crumbs.length - 1 ? 'bare here' : 'bare'} onClick={() => (fold === 'list' && i === crumbs.length - 1 ? foldTo('open') : goTo(c.to))} data-own={book ? true : undefined}>{c.label}</button></span>)}
          {!dq && kinds.map((k) => <button key={k} className="bare facet" onClick={() => toggleKind(k)} title="Stop narrowing by this kind"><i className={`knot k-${k}`} />{KINDS.find((x) => x.id === k)!.many}<Icon name="x" size={10} /></button>)}
          {!dq && tags.map((t) => <button key={t} className="bare facet" onClick={() => toggleTag(t)} title="Stop narrowing by this tag"><span data-own>#{t}</span><Icon name="x" size={10} /></button>)}
        </span>
        <em className="trail-count">{where === 'trash' && !dq ? trash.length : shown.length}</em>
        <button className="ghost trail-view" aria-haspopup="menu" title="How the list is ordered and laid out" onClick={(e) => menuAt(e, { what: 'view' })}>{SORTS.find((s) => s[0] === sort)![2]}<Icon name="down" size={10} /></button>
      </div>
      {where === 'trash' && !dq ? (
        <ul className="rows rope">
          {trash.map((t) => (
            <li key={t.id}><div className="row trashed"><i className="knot k-gone" /><div><b data-own>{t.title || 'Untitled'}</b><small data-own>{t.excerpt || 'empty'}</small></div>
              <span className="meta"><time>{ago(t.deletedAt)}</time><button className="tiny" onClick={async () => { const n = await attempt(() => api.restoreNote(t.id), 'Taken back out of the trash.'); bump(); if (n) { goTo('all'); go('/orison/' + n.id) } }}>Take back</button></span></div></li>
          ))}
          {!trash.length && <Empty title="The trash is empty." script="nothing lost">A deleted note waits here until you empty the trash.</Empty>}
          {trash.length > 0 && <li className="trash-foot"><small>Emptying cannot be undone.</small><HoldSeal small label={`Empty the trash (${trash.length})`} onSeal={async () => { await attempt(() => api.emptyTrash(), 'The trash is empty.'); bump() }} /></li>}
        </ul>
      ) : (
        <ul className={`rows rope ${dq ? 'hits' : ''} ${dense ? 'dense' : ''}`} onKeyDown={listKey}>
          {groups.map((g) => [g.label && <li key={'g:' + g.label} className="stretch"><small>{g.label}</small></li>, ...g.notes.map(row)])}
          {!loading && !shown.length && (dq
            ? <Empty title="No note says that." script="not found" acts={<button onClick={() => void create(dq).then((n) => n && go('/orison/' + n.id))}>Begin a note with “{dq.slice(0, 30)}”</button>}>Search looks through every note, the archive included.</Empty>
            : narrowed && placed.length
              ? <Empty title="Nothing fits all of that." acts={<button onClick={() => set({ kinds: [], tags: [] })}>Show everything in {placeName(where)}</button>}>{some(placed.length)} here, none of them {kinds.length ? 'of that kind' : ''}{kinds.length && tags.length ? ' and ' : ''}{tags.length ? `tagged ${tags.map((t) => '#' + t).join(' and ')}` : ''}.</Empty>
              : <Empty title={where === 'all' ? 'No notes yet.' : `Nothing in ${placeName(where)} yet.`} acts={where !== 'archive' ? <button className="primary" onClick={() => void open()}>Begin a note{book ? ' here' : ''}</button> : undefined}>{book ? 'Drag notes onto the notebook, or begin one here and it is filed for you.' : where === 'archive' ? 'Archive a note to put it out of the way. Search still finds it.' : <>Press <kbd>c</kbd> anywhere to begin one, or catch a thought in the line above.</>}</Empty>)}
        </ul>
      )}
      {sel.size > 0 && (
        <div className="bulk" role="toolbar" aria-label="What to do with the chosen notes">
          <b>{sel.size} chosen</b>
          <button className="ghost" onClick={(e) => menuAt(e, { what: 'move', ids: [...sel] })}><Icon name="book" size={14} /> Move</button>
          <button className="ghost" onClick={(e) => menuAt(e, { what: 'tag', ids: [...sel] })}><Icon name="tag" size={14} /> Tag</button>
          <button className="ghost icon-btn" title="Pin" aria-label="Pin" onClick={() => void pinThem([...sel], !picked([...sel]).every((n) => n.pinned))}><Icon name="pin" size={15} /></button>
          <button className="ghost icon-btn" title={where === 'archive' ? 'Take out of the archive' : 'Archive'} aria-label="Archive" onClick={() => void archiveThem([...sel], where !== 'archive')}><Icon name="archive" size={15} /></button>
          <button className="ghost icon-btn" title="Move to the trash" aria-label="Move to the trash" onClick={() => void trashThem([...sel])}><Icon name="trash" size={15} /></button>
          <button className="ghost icon-btn" title="Choose none (Esc)" aria-label="Choose none" onClick={() => setSel(new Set())}><Icon name="x" size={14} /></button>
        </div>
      )}
    </div>
  )

  // ── the menus ──
  const item = (label: ReactNode, run: () => void, o: { icon?: string; danger?: boolean; keep?: boolean; hint?: string } = {}) => <button role="menuitem" className={o.danger ? 'danger' : ''} title={o.hint} onClick={() => { if (!o.keep) shut_(); run() }}>{o.icon ? <Icon name={o.icon} size={14} /> : <i className="no-icon" />}<span>{label}</span></button>
  const popBody = () => {
    if (!pop) return null
    if (pop.what === 'note') {
      const ns = picked(pop.ids), one = ns.length === 1 ? ns[0] : null, yours = ns.filter(own)
      return <>
        {ns.length > 1 && <small className="pop-title">{ns.length} notes</small>}
        {one && item('Open', () => go('/orison/' + one.id), { icon: 'orison' })}
        {yours.length > 0 && item(yours.every((n) => n.pinned) ? 'Unpin' : 'Pin to the top', () => void pinThem(pop.ids, !yours.every((n) => n.pinned)), { icon: 'pin' })}
        {yours.length > 0 && item('Move to a notebook…', () => setPop({ ...pop, what: 'move' }), { icon: 'book', keep: true })}
        {item('Add a tag…', () => setPop({ ...pop, what: 'tag' }), { icon: 'tag', keep: true })}
        {one && !sel.has(one.id) && item('Choose it', () => toggle(one.id), { icon: 'check', hint: 'Then choose more, and move or tag them together' })}
        {yours.length > 0 && <hr />}
        {yours.length > 0 && item(yours.every((n) => n.archived) ? 'Take out of the archive' : 'Archive', () => void archiveThem(pop.ids, !yours.every((n) => n.archived)), { icon: 'archive' })}
        {yours.length > 0 && item('Move to the trash', () => void trashThem(pop.ids), { icon: 'trash', danger: true })}
        {one && !own(one) && item('Leave this note', () => void attempt(() => api.leaveNote(one.id), 'You left the note. It is still theirs.').then(bump), { icon: 'out', danger: true })}
      </>
    }
    if (pop.what === 'move') return <><small className="pop-title">Move {some(pop.ids.length).toLowerCase()} to</small><Chooser names={bookPaths} mark="" placeholder="Notebook" none="No notebook" make={cleanBook} pick={(b) => { shut_(); void file(pop.ids, b) }} /></>
    if (pop.what === 'tag') return <><small className="pop-title">Tag {some(pop.ids.length).toLowerCase()}</small><Chooser names={allTags} mark="#" placeholder="Tag" make={cleanTag} pick={(t) => { shut_(); void tagThem(pop.ids, t) }} /></>
    if (pop.what === 'book') {
      const n = bookCounts.get(pop.name) ?? 0, up = parentOf(pop.name)
      return <>
        <small className="pop-title" data-own>{pop.name}</small>
        {item('New note here', () => { set({ where: `book:${pop.name}` }); void (async () => { const made = await attempt(() => api.createNote({ body: '', notebook: pop.name })); bump(); if (made) go('/orison/' + made.id) })() }, { icon: 'plus' })}
        {item('New notebook inside', () => { set({ shut: shut.filter((k) => k !== `book:${pop.name}`) }); setEditing({ what: 'newbook', parent: pop.name }) }, { icon: 'book' })}
        {item('Rename', () => setEditing({ what: 'book', name: pop.name }), { icon: 'textline' })}
        {up && item('Move out to the top', () => void moveBook(pop.name, leaf(pop.name)), { icon: 'outdent' })}
        <hr />
        {armed ? item(<>Yes, remove it. {n ? `${some(n)} kept${up ? ` in ${leaf(up)}` : ', unfiled'}.` : ''}</>, () => void removeBook(pop.name), { icon: 'trash', danger: true })
          : item('Remove the notebook', () => setArmed(true), { icon: 'trash', danger: true, keep: true, hint: 'Its notes are kept' })}
      </>
    }
    if (pop.what === 'tagrow') {
      return <>
        <small className="pop-title" data-own>#{pop.tag}</small>
        {item('Show only this tag', () => set({ where: 'all', kinds: [], tags: [pop.tag] }), { icon: 'filter' })}
        {item('Rename everywhere', () => setEditing({ what: 'tag', tag: pop.tag }), { icon: 'textline', hint: 'On every note that has it, and where it is written in them' })}
        <hr />
        {armed ? item('Yes, take it off every note', () => void removeTag(pop.tag), { icon: 'trash', danger: true })
          : item('Remove the tag', () => setArmed(true), { icon: 'trash', danger: true, keep: true, hint: 'The notes are kept; only the tag goes' })}
      </>
    }
    return <>
      <small className="pop-title">Order by</small>
      {SORTS.map(([s, label]) => <button key={s} role="menuitemradio" aria-checked={sort === s} onClick={() => { set({ sort: s }); shut_() }}>{sort === s ? <Icon name="check" size={14} /> : <i className="no-icon" />}<span>{label}</span></button>)}
      <hr />
      <button role="menuitemcheckbox" aria-checked={dense} onClick={() => { set({ dense: !dense }); shut_() }}>{dense ? <Icon name="check" size={14} /> : <i className="no-icon" />}<span>Titles only</span></button>
    </>
  }

  const d: DeskEditor = { meta, people, changed: bump, setLens, seed }
  const width = fold === 'rope' ? 46 : (wide ?? view.w) + (fold === 'open' ? 196 : 0)
  return (
    <div className={`split orison desk fold-${fold} ${id ? 'has-detail' : ''} ${wide != null ? 'resizing' : ''}`}>
      <nav className="navigator" style={{ width }} aria-label="Your notes">
        {fold === 'rope' ? (
          <div className="rope-spine">
            <button className="ghost icon-btn spine-open" onClick={() => unfold()} title="Open the navigator (Ctrl+\)" aria-label="Open the navigator"><Icon name="orison" size={22} className="red" /></button>
            <button className="ghost icon-btn" onClick={() => void open()} title="New note (c)" aria-label="New note"><Icon name="plus" size={17} /></button>
            <button className="ghost icon-btn" onClick={() => unfold(true)} title="Search notes" aria-label="Search notes"><Icon name="search" size={16} /></button>
            <ol className="beads" aria-label={`Notes in ${placeName(where)}`} onMouseLeave={() => setTip(null)}>
              {flat.slice(0, 300).map((n, i) => (
                <li key={n.id} className={i > 0 && !n.pinned && flat[i - 1].pinned ? 'gap' : ''}>
                  <a className={n.id === id ? 'on' : ''} href={'/orison/' + n.id} aria-label={n.title || 'Untitled'} onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go('/orison/' + n.id) } }}
                    onMouseEnter={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTip({ x: r.right + 6, y: r.top + r.height / 2, text: n.title || 'Untitled', sub: [n.notebook && leaf(n.notebook), ago(n.updatedAt)].filter(Boolean).join(' · ') }) }}
                    onFocus={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTip({ x: r.right + 6, y: r.top + r.height / 2, text: n.title || 'Untitled', sub: '' }) }} onBlur={() => setTip(null)}><Knot n={n} /></a>
                </li>
              ))}
            </ol>
            <small className="spine-count" title={`${some(flat.length)} in ${placeName(where)}`}>{flat.length}</small>
          </div>
        ) : (
          <>
            <PageHead icon="orison" title="Orison" term="orison">
              <button className="primary icon-btn" onClick={() => void open()} title="New note (c)" aria-label="New note"><Icon name="plus" size={18} /></button>
              {fold === 'open' && <button className="ghost icon-btn" onClick={() => foldTo('list')} title="Hide the shelves, keep the list" aria-label="Hide the shelves"><Icon name="outdent" size={16} /></button>}
              <button className="ghost icon-btn nav-fold" onClick={() => foldTo('rope')} title="Fold the navigator away (Ctrl+\)" aria-label="Fold the navigator away"><Icon name="back" size={17} /></button>
            </PageHead>
            <div className="nav-cols">
              {fold === 'open' && shelf}
              {list}
            </div>
            <div className="nav-grip" onPointerDown={grip} onDoubleClick={() => foldTo('rope')} title="Drag to resize. Double-click to fold away" role="separator" aria-orientation="vertical" />
          </>
        )}
      </nav>
      {id ? editor(d) : (
        <section className="detail-pane"><Empty title="Choose a knot, or tie a new one." script="thought to page" acts={<button onClick={() => void open()}><Icon name="plus" size={14} /> New note</button>}>
          Each knot on the rope is a note. A ring is a thought, a bone knot is a note to keep, a diamond is a topic to gather into a page, and a red knot is work for the Voice.
        </Empty></section>
      )}
      {pop && <Pop at={pop.at} close={shut_} label="Menu" key={pop.what}>{popBody()}</Pop>}
      {tip && fold === 'rope' && createPortal(<div className="rope-tip" style={{ left: tip.x, top: tip.y }}><b data-own>{tip.text}</b>{tip.sub && <small data-own>{tip.sub}</small>}</div>, document.body)}
    </div>
  )
}
