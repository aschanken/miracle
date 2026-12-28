// The Stacks: how the library is laid out for a person walking through it.
// The index is flat (one row a document); this file decides which wing a document belongs to,
// which shelf it stands on, what is written on its spine, and in what order the shelf reads.
// It is pure: rows in, wings out. No database, no files.
import { posix } from 'node:path'
import type { LibDoc, LibPrefs, LibSystemView, WingMode } from '../../shared/types.ts'
import { bySystemOrder, slugId } from './manifest.ts'

export type WingKind = 'systems' | 'project' | 'files' | 'notes' | 'vendor' | 'pages' | 'sessions'
export type DocFormat = 'markdown' | 'rst' | 'text' | 'code' | 'transcript' | 'page'

/** A document as the Stacks show it: what `LibDoc` says, and what a spine needs. */
export interface LibBook extends LibDoc {
  format: DocFormat
  words: number
  sections: number
  /** the first sentence or two, plain text */
  excerpt: string
  /** a few characters for a narrow spine: a plan step's number, a file's name */
  label: string
  /** vendor documentation shelf id, when the book came from one */
  vendor?: string
  /** 'artifact' for an Epiphany page, 'agy' for an agy session */
  kind?: string
}
export interface Placement {
  wing: string
  wingTitle: string
  wingKind: WingKind
  shelf: string
  shelfTitle: string
  label: string
  /** books on a shelf read in this order */
  sort: string
}
export interface StackShelf {
  id: string; title: string; books: LibBook[]; words: number
  /** on the Reference wing: the shelf's card (absent for a shelf only `library.yaml` names) */
  system?: LibSystemView
}
export interface StackWing { id: string; title: string; kind: WingKind; shelves: StackShelf[]; books: number; words: number }
export interface Stacks {
  wings: StackWing[]
  docs: number
  words: number
  /** session folders the owner has taken off the shelves: still on disk, not indexed */
  leftOut: { scope: string; title: string }[]
  /** how the caller keeps the hall: each wing open, folded or hidden */
  prefs: LibPrefs
}

/** When a person has set nothing: the sessions are a back room, vendor shelves and pages are folded. */
export const DEFAULT_WING_MODES: Record<string, WingMode> = { systems: 'open', files: 'open', notes: 'open', vendor: 'folded', pages: 'folded', sessions: 'hidden' }
export const defaultPrefs = (): LibPrefs => ({ wings: { ...DEFAULT_WING_MODES } })

export interface PlaceRow {
  source: LibDoc['source']
  scope: string
  path: string
  title: string
  shelf?: string | null
  hit_source?: string | null
  updated_at?: string
  owner?: string | null
  /** the system whose shelf the document stands on */
  system?: string | null
  keeper?: string | null
  /** where the file is on disk: a reference shelf reads its sources in this order */
  full_path?: string | null
  /** a record stands after the living books on a reference shelf, newest first */
  record?: number | boolean | null
}
export interface PlaceNames {
  project?: (id: string) => string | undefined
  vendor?: (id: string) => string | undefined
  system?: (id: string) => string | undefined
  viewer?: string
}

// "1" before "1.1" before "1.10": numbers by their size, and a file's ending is not part of its place.
const natural = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/\d+/g, (n) => n.padStart(8, '0'))
const titled = (s: string) => {
  const t = s.replace(/[-_]+/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : s
}
const stem = (p: string) => posix.basename(p).replace(/\.[a-z0-9]+$/i, '')
/** Newest first, as a string that sorts ascending. */
const newest = (iso?: string) => {
  const t = iso ? Date.parse(iso) : NaN
  return String(9e15 - (Number.isFinite(t) ? t : 0)).padStart(16, '0')
}

/** `-home-ais-ai-agent-bootstrap` is how Claude Code names the folder a session ran in. Say it as a path again. */
export function sessionPlace(scope: string): string {
  if (!scope.startsWith('-')) return scope
  const s = scope.replace(/^-+/, '-')
  const hidden = (rest: string) => rest.replace(/--/g, '/.').replace(/^-/, '/').replace(/[/.-]+$/, '')
  const home = /^-home-[^-]+/.exec(s)
  if (home) return '~' + hidden(s.slice(home[0].length))
  if (/^-tmp(-|$)/.test(s)) return '/tmp' + hidden(s.slice(4))
  return hidden(s) || scope
}

const PROJECT_SHELVES: [RegExp, string, string][] = [
  [/^\.project\/plan\//, 'plan', 'The plan'],
  [/^\.project\/specs\/deltas\//, 'deltas', 'Spec deltas'],
  [/^\.project\/specs\//, 'specs', 'Specs'],
  [/^\.project\/errands\//, 'errands', 'Errand reports'],
  [/^\.project\/remembrance\//, 'remembrance', 'Remembrance'],
  [/^\.project\/[^/]+$/, 'charter', 'Charter'],
  [/^docs\/[^/]+$/, 'guides', 'Guides'],
]

/** When a record was written: the date its name starts with, else when the file last changed. */
const writtenAt = (path: string, updatedAt?: string) => {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/.exec(stem(path))
  return m ? `${m[1]}-${m[2]}-${m[3]}T23:59:59.999Z` : updatedAt
}

/** A book on a reference shelf: the living books first (the overview first of all, the survey second, the rest of the
 *  hub-kept books, then what is read in place), then the records, newest first. */
function onSystemShelf(system: string, row: PlaceRow, path: string, names: PlaceNames): Placement {
  const hubKept = row.source === 'system' && row.keeper !== 'source'
  const s = stem(path).toLowerCase()
  return {
    wing: 'systems', wingTitle: 'Reference', wingKind: 'systems',
    shelf: `system:${system}`, shelfTitle: names.system?.(system) ?? (row.source === 'system' ? titled(system) : row.scope),
    label: row.source === 'config' || /\.(service|timer|sh|ya?ml|json|toml|conf|ini|example)$/i.test(path) ? posix.basename(path) : '',
    sort: row.record ? `c${newest(writtenAt(path, row.updated_at))}${natural(path)}`
      : hubKept ? `a${s === 'overview' ? '0' : s === 'survey' ? '1' : '2'}${natural(path)}` : `b${natural(row.full_path ?? path)}`,
  }
}

export function place(row: PlaceRow, names: PlaceNames = {}): Placement {
  const path = row.path.split('\\').join('/')
  if (row.system) return onSystemShelf(row.system, row, path, names)
  if (row.source === 'transcript') {
    if (row.hit_source === 'voice' || row.scope === 'voice') {
      return {
        wing: 'sessions', wingTitle: 'Sessions', wingKind: 'sessions',
        shelf: 'sessions:voice', shelfTitle: 'Voice',
        label: '', sort: newest(row.updated_at),
      }
    }
    const agy = row.hit_source === 'agy' || row.scope === 'agy'
    return {
      wing: 'sessions', wingTitle: 'Sessions', wingKind: 'sessions',
      // Two folder names that say the same place share a shelf.
      shelf: `sessions:${agy ? 'agy' : sessionPlace(row.scope)}`, shelfTitle: agy ? 'agy' : sessionPlace(row.scope),
      label: '', sort: newest(row.updated_at),
    }
  }
  if (row.source === 'file') {
    const fromPartner = Boolean(row.owner && names.viewer && row.owner.toLowerCase() !== names.viewer.toLowerCase())
    const folder = !fromPartner && path.includes('/') ? path.split('/')[0] : ''
    return {
      wing: 'files', wingTitle: 'Files', wingKind: 'files',
      shelf: fromPartner ? 'files:shared' : folder ? `files:${folder}` : 'files:yours',
      shelfTitle: fromPartner ? 'Shared with you' : folder ? titled(folder) : 'Your shelf',
      label: '', sort: newest(row.updated_at),
    }
  }
  if (row.hit_source === 'artifact') {
    const global = !row.scope || row.scope === 'global'
    return {
      wing: 'pages', wingTitle: 'Pages', wingKind: 'pages',
      shelf: `pages:${row.scope || 'global'}`, shelfTitle: global ? 'Made for you' : `Made for ${names.project?.(row.scope) ?? row.scope}`,
      label: '', sort: newest(row.updated_at),
    }
  }
  if (row.shelf) {
    const dir = posix.dirname(path)
    return {
      wing: 'vendor', wingTitle: 'Vendor shelves', wingKind: 'vendor',
      shelf: `vendor:${row.shelf}`, shelfTitle: names.vendor?.(row.shelf) ?? titled(row.shelf),
      label: stem(path), sort: natural(dir === '.' ? `!${path}` : path),
    }
  }
  if (row.source === 'note') {
    const remembrance = row.scope === 'remembrance'
    const book = remembrance ? 'remembrance' : (path.includes('/') ? path.split('/')[0] : 'loose')
    return {
      wing: 'notes', wingTitle: 'Notes', wingKind: 'notes',
      shelf: `notes:${book}`, shelfTitle: remembrance ? 'Remembrance' : book === 'loose' ? 'Loose leaves' : titled(book),
      label: '', sort: newest(row.updated_at),
    }
  }
  if (row.source === 'project') {
    const wing = { wing: `project:${row.scope}`, wingTitle: names.project?.(row.scope) ?? titled(row.scope), wingKind: 'project' as const }
    for (const [re, id, title] of PROJECT_SHELVES) {
      if (!re.test(path)) continue
      const errand = id === 'errands' ? /^\.project\/errands\/([^/]+)\//.exec(path)?.[1] : undefined
      return { ...wing, shelf: `${wing.wing}/${id}`, shelfTitle: title, label: id === 'plan' ? stem(path) : errand ? stem(path) : '', sort: natural(path) }
    }
    // docs/briefs/x.md stands on "Briefs"; anything else stands on a shelf named for its first folder.
    const parts = path.split('/')
    const dir = parts[0] === 'docs' && parts.length > 2 ? parts[1] : parts.length > 1 ? parts[0] : ''
    return { ...wing, shelf: `${wing.wing}/${dir || 'loose'}`, shelfTitle: dir ? titled(dir.replace(/^\./, '')) : 'Loose leaves', label: '', sort: natural(path) }
  }
  // What library.yaml names stands on the reference shelf of the system its scope names.
  return onSystemShelf(row.source === 'system' ? row.scope : slugId(row.scope), row, path, names)
}

const WING_ORDER: WingKind[] = ['systems', 'project', 'files', 'notes', 'vendor', 'pages', 'sessions']
/** Shelves a project wing shows first, in this order; the rest follow by name. */
const SHELF_ORDER = ['charter', 'plan', 'specs', 'deltas', 'guides', 'briefs', 'handoffs', 'errands', 'remembrance']

/** Lay every book out. Sessions that ran somewhere only once or twice share one shelf, so the wing is not all labels. */
export function buildStacks(
  books: { book: LibBook; at: Placement }[],
  leftOut: string[] = [],
  extra: { systems?: LibSystemView[]; prefs?: LibPrefs } = {},
): Stacks {
  const wings = new Map<string, StackWing & { byShelf: Map<string, StackShelf & { sort: Map<string, string> }> }>()
  // Every system has its shelf on the Reference wing, books or none.
  const views = new Map((extra.systems ?? []).map((v) => [`system:${v.id}`, v]))
  if (views.size) {
    const wing = { id: 'systems', title: 'Reference', kind: 'systems' as const, shelves: [], books: 0, words: 0, byShelf: new Map() }
    for (const [id, v] of views) wing.byShelf.set(id, { id, title: v.title, books: [], words: 0, sort: new Map() })
    wings.set('systems', wing)
  }
  for (const { book, at } of books) {
    let wing = wings.get(at.wing)
    if (!wing) { wing = { id: at.wing, title: at.wingTitle, kind: at.wingKind, shelves: [], books: 0, words: 0, byShelf: new Map() }; wings.set(at.wing, wing) }
    let shelf = wing.byShelf.get(at.shelf)
    if (!shelf) { shelf = { id: at.shelf, title: at.shelfTitle, books: [], words: 0, sort: new Map() }; wing.byShelf.set(at.shelf, shelf) }
    shelf.books.push(book); shelf.sort.set(book.id, at.sort); shelf.words += book.words
    wing.books++; wing.words += book.words
  }
  const out: StackWing[] = []
  for (const wing of wings.values()) {
    let shelves = [...wing.byShelf.values()]
    if (wing.kind === 'sessions') {
      const small = shelves.filter((s) => s.books.length < 3 && s.id !== 'sessions:voice')
      if (small.length > 1) {
        const scattered = { id: 'sessions:~scattered', title: 'Scattered sessions', books: [] as LibBook[], words: 0, sort: new Map<string, string>() }
        for (const s of small) { scattered.books.push(...s.books); scattered.words += s.words; for (const [k, v] of s.sort) scattered.sort.set(k, v) }
        shelves = [...shelves.filter((s) => s.books.length >= 3 || s.id === 'sessions:voice'), scattered]
      }
    }
    for (const s of shelves) s.books.sort((a, b) => (s.sort.get(a.id)! < s.sort.get(b.id)! ? -1 : s.sort.get(a.id)! > s.sort.get(b.id)! ? 1 : a.title.localeCompare(b.title)))
    const rank = (s: StackShelf) => {
      if (s.id === 'sessions:~scattered') return 'z'
      const i = SHELF_ORDER.indexOf(s.id.split('/').pop()!.toLowerCase())
      return wing.kind === 'project' ? (i >= 0 ? `a${String(i).padStart(2, '0')}` : `b${s.title.toLowerCase()}`) : wing.kind === 'sessions' ? `a${String(1e6 - s.books.length).padStart(7, '0')}` : `a${s.title.toLowerCase()}`
    }
    if (wing.kind === 'systems') {
      const key = (s: StackShelf) => { const v = views.get(s.id); return { order: v?.order, title: v?.title ?? s.title } }
      shelves.sort((a, b) => bySystemOrder(key(a), key(b)))
    } else shelves.sort((a, b) => rank(a).localeCompare(rank(b)))
    out.push({
      id: wing.id, title: wing.title, kind: wing.kind, books: wing.books, words: wing.words,
      shelves: shelves.map(({ id, title, books: b, words }) => {
        const v = views.get(id)
        return v ? { id, title: v.title, books: b, words, system: v } : { id, title, books: b, words }
      }),
    })
  }
  out.sort((a, b) => WING_ORDER.indexOf(a.kind) - WING_ORDER.indexOf(b.kind) || b.books - a.books || a.title.localeCompare(b.title))
  return {
    wings: out, docs: out.reduce((n, w) => n + w.books, 0), words: out.reduce((n, w) => n + w.words, 0),
    leftOut: leftOut.map((scope) => ({ scope, title: sessionPlace(scope) })),
    prefs: extra.prefs ?? defaultPrefs(),
  }
}
