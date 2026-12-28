// The reference shelves: one shelf for each "thing" the library keeps reference for.
// Files are the truth (`<data>/library/systems/<id>/system.yaml` and its `*.md` books); the database only indexes them.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify as toYaml } from 'yaml'
import type { Actor, LibCommand, LibHealth, LibHealthNote, LibPrefs, LibSystem, LibSystemView, WingMode } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'
import { buildFtsQuery, makeDocId, type ScriptoriumIndexer } from './indexer.ts'
import { bySystemOrder, expandHome, listManifests, normalizeSystem, readManifest, slugId, SYSTEM_ID_RE, systemDir, systemsRoot, tildify } from './manifest.ts'
import { deriveTitle, parseFrontmatter, plainTitle } from './markdown.ts'
import { DEFAULT_WING_MODES, type LibBook } from './stacks.ts'

export interface BookWrite { title?: string; content: string; keeper?: 'librarian' | 'you'; generated?: string }
export interface SystemsService {
  list(actor?: Actor): LibSystemView[]
  get(id: string, actor?: Actor): LibSystemView | undefined
  /** Create or replace a manifest. Owner or the system actor only. */
  save(input: Partial<LibSystem> & { title: string }, actor: Actor): LibSystemView
  remove(id: string, actor: Actor): void
  /** Folder of a system's own books and `system.yaml`. */
  dir(id: string): string
  readBook(system: string, book: string): { title: string; content: string; keeper: 'librarian' | 'you'; generated?: string } | undefined
  /** Write a hub-kept book, keeping the old text in `.history/`. Returns the document id it is indexed under. */
  writeBook(system: string, book: string, input: BookWrite, actor: Actor): { doc: string; created: boolean }
  removeBook(system: string, book: string, actor: Actor): void
  commands(query?: string, system?: string, actor?: Actor): LibCommand[]
  /** Everything an agent should read before touching a system, as one markdown page. */
  briefing(id: string, actor?: Actor): string
  /** The Librarian's verdict on a shelf, kept until the next round. */
  setHealth(id: string, health: LibHealth): void
  prefs(actor: Actor): LibPrefs
  setPrefs(actor: Actor, prefs: LibPrefs): LibPrefs
}

const HEALTH_STATES = new Set<LibHealth['state']>(['kept', 'behind', 'thin', 'unread'])
const NOTE_KINDS = new Set<LibHealthNote['kind']>(['stale', 'missing-source', 'no-overview', 'no-commands', 'changed', 'dead-command', 'reported'])
const WING_MODES = new Set<WingMode>(['open', 'folded', 'hidden'])
const BOOK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/
const MAX_BOOK_BYTES = 2 * 1024 * 1024
const COMMANDS_CAP = 300
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
const who = (a: Actor) => a.name ?? a.id

/** Reference reads like configuration: the owner, the hub itself, and the hub's own agents (not a person's Voice). */
export const mayReadSystems = (actor?: Actor) =>
  !actor || isOwner(actor) || actor.kind === 'system' || (actor.kind === 'agent' && !voiceUserOf(actor))
const mayWrite = (actor: Actor) => isOwner(actor) || actor?.kind === 'system'

export function registerSystems(core: Core, indexer: ScriptoriumIndexer): SystemsService {
  core.migrate(
    'scriptorium.systems.001',
    `CREATE TABLE lib_health (
       system TEXT PRIMARY KEY,
       state TEXT NOT NULL,
       notes_json TEXT NOT NULL,
       checked_at TEXT
     );
     CREATE TABLE lib_prefs (
       user TEXT PRIMARY KEY,
       wings_json TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );`,
  )
  const data = core.config.dataDir

  const checkId = (id: string) => {
    if (typeof id !== 'string' || !SYSTEM_ID_RE.test(id)) throw new ToolError(`Not a system id: ${id}`, 400)
    return id
  }
  const manifestOf = (id: string) => (SYSTEM_ID_RE.test(id) ? readManifest(data, id) : undefined)
  const mustExist = (id: string) => {
    const m = manifestOf(checkId(id))
    if (!m) throw new ToolError(`No such system: ${id}`, 404)
    return m
  }
  const deny = (actor: Actor, what: string) => { if (!mayWrite(actor)) throw new ToolError(`Only the owner may ${what}.`, 403) }

  function health(id: string): LibHealth {
    const r: any = core.db.prepare('SELECT state, notes_json, checked_at FROM lib_health WHERE system = ?').get(id)
    if (!r) return { state: 'unread', notes: [] }
    let notes: LibHealthNote[] = []
    try { notes = JSON.parse(r.notes_json) } catch { notes = [] }
    return { state: r.state, notes, ...(r.checked_at ? { checkedAt: r.checked_at } : {}) }
  }

  function views(): LibSystemView[] {
    const counts = new Map<string, { books: number; words: number; at?: string }>()
    for (const r of core.db.prepare('SELECT system, COUNT(*) AS n, SUM(words) AS w, MAX(updated_at) AS at FROM lib_docs WHERE system IS NOT NULL GROUP BY system').all() as any[]) {
      counts.set(String(r.system), { books: Number(r.n), words: Number(r.w ?? 0), at: r.at ?? undefined })
    }
    const cmds = new Map<string, number>()
    for (const r of core.db.prepare('SELECT system, COUNT(*) AS n FROM lib_commands GROUP BY system').all() as any[]) cmds.set(String(r.system), Number(r.n))
    return listManifests(data).map((m) => {
      const c = counts.get(m.id)
      return { ...m, books: c?.books ?? 0, words: c?.words ?? 0, commandCount: cmds.get(m.id) ?? 0, health: health(m.id), ...(c?.at ? { updatedAt: c.at } : {}) }
    })
  }
  const list = (actor?: Actor) => (mayReadSystems(actor) ? views() : [])
  const get = (id: string, actor?: Actor) => (mayReadSystems(actor) && SYSTEM_ID_RE.test(id) ? views().find((v) => v.id === id) : undefined)

  /** A shelf's title, for a shelf only `library.yaml` names too. */
  function titleOf(id: string): string {
    const t = indexer.systemTitles().get(id)
    if (t) return t
    const r: any = core.db.prepare("SELECT scope FROM lib_docs WHERE system = ? AND source != 'system' LIMIT 1").get(id)
    return r?.scope ? String(r.scope) : id
  }

  // Books the Librarian found behind. A note names a book by its document id, its file name, or the end of its path.
  let staleCache: Set<string> | undefined
  function staleDocs(): Set<string> {
    if (staleCache) return staleCache
    const out = new Set<string>()
    for (const r of core.db.prepare('SELECT system, notes_json FROM lib_health').all() as any[]) {
      let notes: LibHealthNote[] = []
      try { notes = JSON.parse(r.notes_json) } catch { continue }
      for (const n of notes) {
        if (n?.kind !== 'stale' || !n.doc) continue
        const direct: any = core.db.prepare('SELECT id FROM lib_docs WHERE id = ?').get(n.doc)
        if (direct) { out.add(String(direct.id)); continue }
        const want = String(n.doc).replace(/^\.?\//, '')
        for (const d of core.db.prepare('SELECT id, path FROM lib_docs WHERE system = ?').all(r.system) as any[]) {
          const p = String(d.path)
          if (p === want || p.endsWith('/' + want)) out.add(String(d.id))
        }
      }
    }
    staleCache = out
    return out
  }

  function writeManifest(m: LibSystem): void {
    const dir = systemDir(data, m.id)
    mkdirSync(dir, { recursive: true })
    const { id: _id, ...rest } = m
    writeFileSync(join(dir, 'system.yaml'), toYaml(rest, { lineWidth: 0 }), 'utf8')
  }

  function save(input: Partial<LibSystem> & { title: string }, actor: Actor): LibSystemView {
    deny(actor, 'put up or change a shelf')
    if (!input || typeof input.title !== 'string' || !input.title.trim()) throw new ToolError('A system needs a title.', 400)
    const id = checkId(input.id ? String(input.id) : slugId(input.title))
    const created = !manifestOf(id)
    const m = normalizeSystem(id, input)
    writeManifest(m)
    core.scroll.append({
      type: created ? 'library.system.created' : 'library.system.saved',
      actor,
      summary: created ? `${who(actor)} put up a reference shelf for ${m.title}.` : `${who(actor)} changed the card of the ${m.title} shelf.`,
      data: { system: id, title: m.title },
    })
    indexer.reindex()
    return views().find((v) => v.id === id)!
  }

  function remove(id: string, actor: Actor): void {
    deny(actor, 'take a shelf down')
    const m = mustExist(id)
    const trash = join(systemsRoot(data), '.trash')
    mkdirSync(trash, { recursive: true })
    renameSync(systemDir(data, id), join(trash, `${id}-${stamp()}`))
    core.db.prepare('DELETE FROM lib_health WHERE system = ?').run(id)
    staleCache = undefined
    core.scroll.append({ type: 'library.system.removed', actor, summary: `${who(actor)} took down the ${m.title} shelf; its books are in the trash and its sources are untouched.`, data: { system: id, title: m.title } })
    indexer.reindex()
  }

  function bookName(book: string): string {
    const name = String(book ?? '').trim().split(/[\\/]/).pop() ?? ''
    if (!BOOK_RE.test(name) || name === 'system.yaml') throw new ToolError(`Not a book name: ${book}`, 400)
    return /\.md$/i.test(name) ? name : `${name}.md`
  }

  function readBook(system: string, book: string) {
    if (!manifestOf(system)) return undefined
    let name: string
    try { name = bookName(book) } catch { return undefined }
    const file = join(systemDir(data, system), name)
    if (!existsSync(file)) return undefined
    const { frontmatter: fm, body } = parseFrontmatter(readFileSync(file, 'utf8'))
    const title = plainTitle(deriveTitle(fm, body, name)) || name
    return {
      title,
      content: body.replace(/^\n+/, ''),
      keeper: fm.keeper === 'librarian' ? 'librarian' as const : 'you' as const,
      ...(typeof fm.generated === 'string' && fm.generated ? { generated: fm.generated } : {}),
    }
  }

  function writeBook(system: string, book: string, input: BookWrite, actor: Actor): { doc: string; created: boolean } {
    deny(actor, 'write a book on a reference shelf')
    const m = mustExist(system)
    const name = bookName(book)
    if (!input || typeof input.content !== 'string') throw new ToolError('A book needs its content.', 400)
    if (Buffer.byteLength(input.content, 'utf8') > MAX_BOOK_BYTES) throw new ToolError('That book is too long to keep here.', 413)
    const dir = systemDir(data, system)
    const file = join(dir, name)
    const before = readBook(system, name)
    // Text that brings its own frontmatter: its words are the book; what it says about itself fills what the caller left out.
    const given = parseFrontmatter(input.content)
    const keeper = input.keeper === 'librarian' || input.keeper === 'you' ? input.keeper
      : given.frontmatter.keeper === 'librarian' || given.frontmatter.keeper === 'you' ? given.frontmatter.keeper as 'librarian' | 'you'
      : actor.kind === 'system' ? (before?.keeper ?? 'librarian') : 'you'
    const fmTitle = typeof given.frontmatter.title === 'string' ? given.frontmatter.title : undefined
    const title = (input.title?.trim() || fmTitle || '').slice(0, 300)
    const generated = input.generated ?? (typeof given.frontmatter.generated === 'string' ? given.frontmatter.generated : undefined) ?? (keeper === 'librarian' ? before?.generated : undefined)
    const fm: Record<string, string> = { ...(title ? { title } : {}), keeper, ...(generated ? { generated } : {}) }
    const text = `---\n${toYaml(fm, { lineWidth: 0 })}---\n\n${given.body.replace(/^\s+/, '')}`
    mkdirSync(dir, { recursive: true })
    const created = !existsSync(file)
    if (!created) {
      const hist = join(dir, '.history', name.replace(/\.md$/i, ''))
      mkdirSync(hist, { recursive: true })
      copyFileSync(file, join(hist, `${stamp()}.md`))
    }
    writeFileSync(file, text, 'utf8')
    const doc = makeDocId('system', system, name)
    indexer.reindex()
    const shown = indexer.book(doc)?.title ?? (title || name)
    core.scroll.append({
      type: created ? 'library.book.created' : 'library.book.written',
      actor,
      summary: created ? `${who(actor)} put “${shown}” on the ${m.title} shelf.` : `${who(actor)} rewrote “${shown}” on the ${m.title} shelf.`,
      data: { system, book: name, doc, keeper, ...(generated ? { generated } : {}) },
    })
    return { doc, created }
  }

  function removeBook(system: string, book: string, actor: Actor): void {
    deny(actor, 'take a book off a reference shelf')
    const m = mustExist(system)
    const name = bookName(book)
    const dir = systemDir(data, system)
    const file = join(dir, name)
    if (!existsSync(file)) throw new ToolError(`No book ${name} on the ${m.title} shelf.`, 404)
    const title = readBook(system, name)?.title ?? name
    mkdirSync(join(dir, '.trash'), { recursive: true })
    renameSync(file, join(dir, '.trash', `${stamp()}-${name}`))
    core.scroll.append({ type: 'library.book.removed', actor, summary: `${who(actor)} took “${title}” off the ${m.title} shelf.`, data: { system, book: name, doc: makeDocId('system', system, name) } })
    indexer.reindex()
  }

  function toCommand(r: any): LibCommand {
    return {
      id: String(r.id),
      system: String(r.system),
      systemTitle: titleOf(String(r.system)),
      label: String(r.label),
      run: String(r.run),
      ...(r.note ? { note: String(r.note) } : {}),
      danger: Boolean(r.danger),
      ...(r.lang ? { lang: String(r.lang) } : {}),
      from: r.kind === 'card' ? 'card' : 'book',
      ...(r.doc_id ? { doc: String(r.doc_id) } : {}),
      ...(r.doc_title ? { docTitle: String(r.doc_title) } : {}),
      ...(r.section ? { section: String(r.section) } : {}),
    }
  }

  function commands(query?: string, system?: string, actor?: Actor): LibCommand[] {
    const readable = (r: any) => (r.kind === 'card' ? mayReadSystems(actor) : indexer.canRead(String(r.doc_id), actor))
    const sys = system ? String(system) : ''
    const q = (query ?? '').trim()
    if (!q) {
      const rows = core.db.prepare(
        `SELECT c.*, d.title AS doc_title FROM lib_commands c LEFT JOIN lib_docs d ON d.id = c.doc_id
         ${sys ? 'WHERE c.system = ?' : ''} ORDER BY c.system, CASE c.kind WHEN 'card' THEN 0 ELSE 1 END, d.path, c.ord`,
      ).all(...(sys ? [sys] : [])) as any[]
      const order = new Map(listManifests(data).map((m, i) => [m.id, i]))
      const out = rows.filter(readable).map(toCommand)
      out.sort((a, b) => (order.get(a.system) ?? 1e6) - (order.get(b.system) ?? 1e6) || (a.system < b.system ? -1 : a.system > b.system ? 1 : 0))
      return out.slice(0, COMMANDS_CAP)
    }
    const run = (fts: string) => {
      const rows = core.db.prepare(
        `SELECT c.*, d.title AS doc_title, bm25(lib_commands_fts, 4.0, 2.0, 1.0, 1.5) AS rank
         FROM lib_commands_fts JOIN lib_commands c ON c.n = lib_commands_fts.rowid LEFT JOIN lib_docs d ON d.id = c.doc_id
         WHERE lib_commands_fts MATCH ? ${sys ? 'AND c.system = ?' : ''}
         ORDER BY round(rank, 4) ASC, CASE c.kind WHEN 'card' THEN 0 ELSE 1 END, c.ord LIMIT ?`,
      ).all(...[fts, ...(sys ? [sys] : []), COMMANDS_CAP * 2]) as any[]
      return rows.filter(readable).map(toCommand).slice(0, COMMANDS_CAP)
    }
    const and = buildFtsQuery(q, 'and', true)
    if (!and) return []
    const first = run(and)
    if (first.length || !/\s/.test(q)) return first
    const or = buildFtsQuery(q, 'or', true)
    return or && or !== and ? run(or) : first
  }

  function booksOf(id: string, actor?: Actor): LibBook[] {
    for (const w of indexer.stacks(actor).wings) {
      const s = w.shelves.find((x) => x.id === `system:${id}`)
      if (s) return s.books
    }
    return []
  }

  function briefing(id: string, actor?: Actor): string {
    const v = get(id, actor)
    if (!v) throw new ToolError(`No such system: ${id}`, 404)
    const books = booksOf(id, actor)
    const cmds = commands(undefined, id, actor)
    const L: string[] = [`# ${v.title}`, '']
    if (v.summary) L.push(v.summary, '')
    const line = [`Kind: ${v.kind}`, v.unit ? `unit \`${v.unit}\`` : '', v.repo ? `repo \`${v.repo}\`` : ''].filter(Boolean).join(' · ')
    L.push(line, `Shelf health: ${v.health.state}${v.health.checkedAt ? ` (checked ${v.health.checkedAt})` : ' (no round has read it yet)'}`, '')
    if (v.facts.length) {
      L.push('## Facts', '')
      for (const f of v.facts) L.push(`- **${f.label}**: ${f.kind === 'path' || f.kind === 'unit' || f.kind === 'port' ? `\`${f.value}\`` : f.value}`)
      L.push('')
    }
    L.push('## Commands', '')
    if (!cmds.length) L.push('No commands are kept for this system yet.', '')
    for (const c of cmds) {
      const from = c.from === 'card' ? 'from the shelf card' : `from “${c.docTitle ?? c.doc}”${c.section ? ` › ${c.section}` : ''}`
      L.push(`- **${c.label}**${c.danger ? ' (changes or stops something)' : ''}, ${from}${c.note ? `. ${c.note}` : ''}`)
      L.push('', '  ```' + (c.lang && c.lang !== 'console' ? c.lang : 'sh'), ...c.run.split('\n').map((x) => '  ' + x), '  ```', '')
    }
    L.push('## Books', '')
    if (!books.length) L.push('This shelf holds no books yet.', '')
    const living = books.filter((b) => !b.record), records = books.filter((b) => b.record)
    if (books.length && !living.length) L.push('Every book here is a record; none says how things stand now.')
    for (const b of living) {
      const keeper = b.keeper === 'source' ? `read in place from \`${b.path}\`` : b.keeper === 'librarian' ? 'kept by the Librarian' : 'kept by you'
      L.push(`- **${b.title}**: doc \`${b.id}\`, ${b.words} words, ${keeper}${b.stale ? ', **stale**' : ''}`)
      if (b.excerpt) L.push(`  ${b.excerpt.replace(/\s+/g, ' ').slice(0, 200)}`)
    }
    // Records stand as written: listed, not summarised, so they do not pass for how things are now.
    if (records.length) L.push('', `Records, as written: ${records.map((b) => `${b.title} (\`${b.id}\`)`).join('; ')}.`)
    L.push('')
    const open = v.health.notes
    L.push('## Open notes', '')
    if (!open.length) L.push(v.health.state === 'unread' ? 'The Librarian has not checked this shelf yet.' : 'None.')
    for (const n of open) L.push(`- [${n.kind}] ${n.text}${n.doc ? ` (${n.doc})` : ''}`)
    L.push('', '## Reading more', '',
      '- `lector.read {doc, section?}` reads a whole book, or one section of it by its heading.',
      `- \`lector.search {query, scope: "${id}"}\` searches only this shelf; leave out \`scope\` to search the whole library.`,
      '- `GET /api/library/docs/<doc>` returns one book with its text and outline as JSON.', '')
    return L.join('\n')
  }

  function setHealth(id: string, h: LibHealth): void {
    checkId(id)
    const state = HEALTH_STATES.has(h?.state) ? h.state : 'unread'
    const notes: LibHealthNote[] = (Array.isArray(h?.notes) ? h.notes : [])
      .filter((n) => n && NOTE_KINDS.has(n.kind) && typeof n.text === 'string')
      .map((n) => ({ kind: n.kind, text: n.text.slice(0, 1000), ...(n.doc ? { doc: String(n.doc) } : {}) }))
    const before = health(id)
    const at = h?.checkedAt ?? new Date().toISOString()
    core.db.prepare('INSERT OR REPLACE INTO lib_health (system, state, notes_json, checked_at) VALUES (?, ?, ?, ?)').run(id, state, JSON.stringify(notes), at)
    staleCache = undefined
    if (before.state !== state) {
      const title = titleOf(id)
      const said: Record<string, string> = { kept: 'well kept', behind: 'behind', thin: 'thin', unread: 'unread' }
      core.scroll.append({ type: 'library.system.checked', actor: { kind: 'system', id: 'librarian', name: 'The Librarian' }, summary: `The Librarian found the ${title} shelf ${said[state]}.`, data: { system: id, state, notes: notes.length } })
    }
  }

  const prefKey = (actor: Actor) => (actor?.kind === 'you' ? actor.id.toLowerCase() : undefined)
  function prefs(actor: Actor): LibPrefs {
    const key = prefKey(actor)
    const wings: Record<string, WingMode> = { ...DEFAULT_WING_MODES }
    if (key) {
      const r: any = core.db.prepare('SELECT wings_json FROM lib_prefs WHERE user = ?').get(key)
      try { if (r) Object.assign(wings, JSON.parse(r.wings_json)) } catch { /* defaults */ }
    }
    return { wings }
  }
  function setPrefs(actor: Actor, input: LibPrefs): LibPrefs {
    const key = prefKey(actor)
    if (!key) throw new ToolError('Only a person keeps a hall.', 403)
    const raw = input && typeof input === 'object' && input.wings && typeof input.wings === 'object' ? input.wings : undefined
    if (!raw || Array.isArray(raw)) throw new ToolError('Prefs need { wings: { <wing id>: open | folded | hidden } }.', 400)
    const wings: Record<string, WingMode> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (typeof k !== 'string' || !k || k.length > 200) continue
      if (!WING_MODES.has(v as WingMode)) throw new ToolError(`A wing is open, folded or hidden, not ${String(v)}.`, 400)
      wings[k] = v as WingMode
      if (Object.keys(wings).length >= 500) break
    }
    core.db.prepare('INSERT OR REPLACE INTO lib_prefs (user, wings_json, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(wings), new Date().toISOString())
    const hidden = Object.entries(wings).filter(([, m]) => m === 'hidden').length
    core.scroll.append({ type: 'library.prefs.saved', actor, summary: `${who(actor)} rearranged the library hall${hidden ? `; ${hidden} wing${hidden === 1 ? ' is' : 's are'} in the back rooms` : ''}.`, data: { audience: [actor.id] } })
    return prefs(actor)
  }

  /** The owner's word on a book's nature, kept in its shelf's `records` / `living` lists. `null` takes the word back. */
  function setNature(docId: string, record: boolean | null, actor: Actor): { doc: LibBook; record: boolean; why: string } {
    if (!isOwner(actor)) throw new ToolError('Only the owner says which books are records.', 403)
    if (record !== true && record !== false && record !== null) throw new ToolError('Send { record: true | false | null }.', 400)
    const b = indexer.book(docId, actor)
    if (!b) throw new ToolError(`Document not found: ${docId}`, 404)
    if (!b.system) throw new ToolError('Only a book on a reference shelf has a nature to set.', 400)
    const m = manifestOf(b.system)
    if (!m) throw new ToolError(`The ${b.system} shelf has no card to keep this on; put one up first.`, 400)
    const shown = expandHome(b.path)
    const keep = (list?: string[]) => (list ?? []).filter((x) => x !== b.path && expandHome(x) !== shown && tildify(expandHome(x)) !== b.path)
    const records = keep(m.records), living = keep(m.living)
    if (record === true) records.push(b.path)
    if (record === false) living.push(b.path)
    const { records: _r, living: _l, ...rest } = m
    writeManifest({ ...rest, ...(records.length ? { records } : {}), ...(living.length ? { living } : {}) })
    indexer.reindex()
    const after = indexer.book(docId, actor) ?? b
    const why = indexer.getDoc(docId, actor)?.natureWhy ?? ''
    core.scroll.append({
      type: 'library.book.nature',
      actor,
      summary: record === null
        ? `${who(actor)} left it to the Librarian whether “${after.title}” on the ${m.title} shelf is a record; it reads as ${after.record ? 'a record' : 'kept current'}.`
        : `${who(actor)} marked “${after.title}” on the ${m.title} shelf as ${record ? 'a record that stands as written' : 'a book kept current'}.`,
      data: { system: m.id, doc: docId, record: Boolean(after.record), said: record },
    })
    return { doc: after, record: Boolean(after.record), why }
  }

  const service: SystemsService = {
    list, get, save, remove,
    dir: (id: string) => systemDir(data, checkId(id)),
    readBook, writeBook, removeBook, commands, briefing, setHealth, prefs, setPrefs,
  }
  indexer.attachSystems({ views: list, prefs: (a?: Actor) => (a ? prefs(a) : { wings: { ...DEFAULT_WING_MODES } }), staleDocs, reindexed: () => { staleCache = undefined } })

  mountRoutes(core, service, booksOf, setNature)
  registerTools(core, service, booksOf)
  return service
}

function mountRoutes(
  core: Core, systems: SystemsService, booksOf: (id: string, actor?: Actor) => LibBook[],
  setNature: (doc: string, record: boolean | null, actor: Actor) => { doc: LibBook; record: boolean; why: string },
): void {
  const owner = (actor: Actor) => { if (!isOwner(actor)) throw new ToolError('Only the owner changes the reference shelves.', 403) }
  const body = async (c: any) => {
    const b = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ToolError('Expected a JSON object.', 400)
    return b
  }

  core.app.get('/api/library/systems', (c) => c.json(systems.list(c.get('actor'))))
  core.app.post('/api/library/systems', async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const b = await body(c)
    const id = typeof b.id === 'string' && b.id ? b.id : typeof b.title === 'string' ? slugId(b.title) : ''
    if (id && SYSTEM_ID_RE.test(id) && readManifest(core.config.dataDir, id)) throw new ToolError(`A shelf called ${id} is already up.`, 409)
    return c.json(systems.save({ ...b, id }, actor), 201)
  })
  core.app.get('/api/library/systems/:id', (c) => {
    const actor = c.get('actor')
    const id = c.req.param('id')
    const system = systems.get(id, actor)
    if (!system) throw new ToolError(`No such system: ${id}`, 404)
    return c.json({ system, books: booksOf(id, actor), commands: systems.commands(undefined, id, actor) })
  })
  core.app.put('/api/library/systems/:id', async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const before = readManifest(core.config.dataDir, SYSTEM_ID_RE.test(id) ? id : '-')
    if (!before) throw new ToolError(`No such system: ${id}`, 404)
    const b = await body(c)
    return c.json(systems.save({ ...before, ...b, id }, actor))
  })
  core.app.delete('/api/library/systems/:id', (c) => {
    const actor = c.get('actor')
    owner(actor)
    systems.remove(c.req.param('id'), actor)
    return c.json({ ok: true })
  })
  core.app.get('/api/library/systems/:id/briefing', (c) => {
    const text = systems.briefing(c.req.param('id'), c.get('actor'))
    return c.body(text, 200, { 'content-type': 'text/markdown; charset=utf-8' })
  })
  core.app.put('/api/library/systems/:id/books/:name', async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const b = await body(c)
    const res = systems.writeBook(c.req.param('id'), c.req.param('name'), {
      content: b.content,
      ...(typeof b.title === 'string' ? { title: b.title } : {}),
      ...(b.keeper === 'librarian' || b.keeper === 'you' ? { keeper: b.keeper } : {}),
    }, actor)
    return c.json(res, res.created ? 201 : 200)
  })
  core.app.delete('/api/library/systems/:id/books/:name', (c) => {
    const actor = c.get('actor')
    owner(actor)
    systems.removeBook(c.req.param('id'), c.req.param('name'), actor)
    return c.json({ ok: true })
  })
  core.app.put('/api/library/docs/:id/nature', async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const b = await body(c)
    if (!('record' in b)) throw new ToolError('Send { record: true | false | null }.', 400)
    return c.json(setNature(c.req.param('id'), b.record, actor))
  })
  core.app.get('/api/library/commands', (c) => {
    const q = c.req.query()
    return c.json(systems.commands(q.q || undefined, q.system || undefined, c.get('actor')))
  })
  core.app.get('/api/library/prefs', (c) => c.json(systems.prefs(c.get('actor'))))
  core.app.put('/api/library/prefs', async (c) => {
    const b = await body(c)
    return c.json(systems.setPrefs(c.get('actor'), b as LibPrefs))
  })
}

function registerTools(core: Core, systems: SystemsService, booksOf: (id: string, actor?: Actor) => LibBook[]): void {
  core.tools.register({
    name: 'lector.systems',
    description: 'List the reference shelves: each system this machine keeps documentation for (a service, the machine itself, a tool), with its summary, how well its shelf is kept, and how many books and commands it holds. Read one with lector.system before working on it.',
    plugin: 'scriptorium',
    inputSchema: { type: 'object', properties: {} },
    handler: (_input, ctx) => systems.list(ctx.actor).map((v) => ({
      id: v.id, title: v.title, kind: v.kind, summary: v.summary, health: v.health.state, notes: v.health.notes.length,
      books: v.books, words: v.words, commands: v.commandCount, ...(v.unit ? { unit: v.unit } : {}),
    })),
  })
  core.tools.register({
    name: 'lector.system',
    description: 'The briefing for one system: its summary, facts, every command it keeps, each book with its id, and the Librarian\'s open notes. Read this before you work on the system.',
    plugin: 'scriptorium',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'A system id from lector.systems' } }, required: ['id'] },
    handler: (input, ctx) => {
      const id = String(input?.id ?? '')
      const briefing = systems.briefing(id, ctx.actor)
      return {
        briefing,
        books: booksOf(id, ctx.actor).map((b) => ({ doc: b.id, title: b.title, path: b.path, words: b.words, keeper: b.keeper, ...(b.stale ? { stale: true } : {}), ...(b.excerpt ? { excerpt: b.excerpt } : {}) })),
        commands: systems.commands(undefined, id, ctx.actor),
      }
    },
  })
  core.tools.register({
    name: 'lector.commands',
    description: 'Find a command the library keeps, by what it does ("restart talent", "tail the seraph log"), across every shelf or within one system. Commands marked danger change or stop something.',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the command should do' },
        system: { type: 'string', description: 'Optional system id to look in' },
      },
      required: ['query'],
    },
    handler: (input, ctx) => systems.commands(String(input?.query ?? ''), input?.system ? String(input.system) : undefined, ctx.actor).slice(0, 20),
  })
}

