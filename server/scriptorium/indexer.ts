import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, posix, relative, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { Actor, LibDoc, LibPrefs, LibSystem, LibSystemView, Marginalia, NoteAccess, NoteShare, SearchHit } from '../../shared/types.ts'
import { liftCommands } from './commands.ts'
import { isConfigName, looksLikeText, MAX_SOURCE_BYTES, neverRead, redactForShelf } from './redact.ts'
import { natureOf } from './nature.ts'
import { DANGER_RE, expandHome as expandHomeDir, globMatcher, listManifests, slugId, systemDir, tildify } from './manifest.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { accessOf, atLeast, audienceOf, ownerOf, peopleFrom, sharesOf, voiceUserOf, type People } from '../orison/sharing.ts'
import {
  deriveTitle,
  excerptOf,
  type OutlineItem,
  plainTitle,
  parseAgyTranscript,
  parseFrontmatter,
  parseTranscriptJsonl,
  slugify,
  splitMarkdownSections,
  splitRstSections,
} from './markdown.ts'
import { AGY_DIR_SETTING_KEY, SESSIONS_LEFT_OUT_KEY } from './shelves.ts'
import { discoverTalentSessions } from './talent-sessions.ts'
import { buildStacks, type DocFormat, type LibBook, place, type Placement, type PlaceNames, type Stacks } from './stacks.ts'

type DocSource = LibDoc['source']
const VALID_SOURCES = new Set<DocSource>(['project', 'product', 'component', 'config', 'note', 'transcript', 'file'])
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.trash'])
const TEXT_CONFIG_EXTS = new Set(['.md', '.txt', '.yaml', '.yml', '.json', '.toml', '.conf', '.ini'])
const VENDOR_DOC_EXTS = new Set(['.md', '.markdown', '.rst', '.txt'])
const USER_FILE_EXTS = new Set(['.md', '.markdown', '.rst', '.txt'])
const SYSTEM_DOC_EXTS = new Set(['.md', '.mdx', '.rst', '.txt'])
const AGY_SKIP_FILES = new Set([
  'auth.json',
  'credentials.json',
  'secrets.json',
  'token.json',
  'tokens.json',
  'settings.json',
  'config.json',
  'mcp.json',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
])

export interface ScriptoriumSearchHit extends SearchHit {
  shelf?: string
  version?: string
  source?: string
  /** which heading of the document's outline the passage sits under (-1: before the first heading) */
  heading?: number
  /** where the book stands in the Stacks, in words: "Miracle · Handoffs" */
  where?: string
}

/** When what the indexer derives from a file changes, raise this: every document is read again on the next reindex. */
const INDEX_REV = 9
const ASSET_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml',
}
const ASSET_MAX_BYTES = 8 * 1024 * 1024

export interface IndexerShelfSource {
  shelf: { id: string }
  dir: string
  version?: string
}

export interface LibraryEntry {
  source: DocSource
  scope: string
  path: string
  version?: string
}

interface Candidate {
  id: string
  source: DocSource
  scope: string
  fullPath: string
  displayPath: string
  expectedVersion?: string
  kind: 'markdown' | 'rst' | 'plain' | 'transcript' | 'agy' | 'virtual-transcript'
  /** the folder the document's own links and pictures are read against, and may not leave */
  rootDir?: string
  requireReferenceNote?: boolean
  shelf?: string
  hitSource?: string
  owner?: string
  shared?: NoteShare[]
  virtual?: { title: string; body: string; updatedAt: string }
  /** the system whose reference shelf this stands on */
  system?: string
  /** set for a file read in place; a hub-kept book's keeper is read from its frontmatter */
  keeper?: 'librarian' | 'you' | 'source'
  /** a config file read in place: what looks secret in it is hidden before it is indexed or served */
  redact?: boolean
  /** how many values redaction hid, once read */
  hidden?: number
}

/** What the systems service tells the indexer, once it is up: the shelves' cards, the caller's prefs, books the Librarian found stale. */
export interface SystemsHook {
  views(actor?: Actor): LibSystemView[]
  prefs(actor?: Actor): LibPrefs
  staleDocs(): Set<string>
  reindexed?(): void
}
export type Rooms = 'front' | 'back' | 'all'

export interface LibDocDetail extends LibDoc {
  body: string
  outline: OutlineItem[]
  format: DocFormat
  words: number
  excerpt: string
  /** the document's frontmatter, where it had any: plain values only */
  meta: Record<string, unknown>
  /** why the library takes it for a record or a living document, in a short plain phrase ("it stands in a briefs folder") */
  natureWhy?: string
  vendor?: string
  kind?: string
}
/** What the reader is given beside the text: where the book stands, what it points at, and what points at it. */
export interface LibDocOpen extends LibDocDetail {
  place: Pick<Placement, 'wing' | 'wingTitle' | 'shelf' | 'shelfTitle' | 'label'>
  /** a link or a path written in the text, and the document it leads to */
  links: Record<string, { doc: string; title: string }>
  backlinks: LibDoc[]
  /** where the thing itself lives, when the library only holds its words: an Epiphany page, a plan step, a note */
  home?: { kind: 'artifact' | 'rung' | 'note' | 'spec'; href: string }
  /** pictures beside the document can be asked for at `/api/library/docs/:id/asset?path=` */
  assets: boolean
}

function countWords(body: string): number {
  return body.match(/\S+/g)?.length ?? 0
}

/** Frontmatter as a reader may see it: plain values, short, nothing nested. */
function publicMeta(fm: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const plain = (v: unknown): unknown => {
    if (v instanceof Date) return v.toISOString()
    if (typeof v === 'string') return v.length > 600 ? v.slice(0, 599) + '…' : v
    if (typeof v === 'number' || typeof v === 'boolean') return v
    return undefined
  }
  let n = 0
  for (const [k, v] of Object.entries(fm)) {
    if (k === 'title' || n >= 24) continue
    const one = plain(v)
    if (one !== undefined && one !== '') { out[k] = one; n++; continue }
    if (Array.isArray(v)) {
      const list = v.map(plain).filter((x) => x !== undefined && x !== '').slice(0, 24)
      if (list.length) { out[k] = list; n++ }
    }
  }
  return out
}

/** Every link target and every path written as code in a markdown text, as written. */
function writtenTargets(body: string): string[] {
  const out = new Set<string>()
  let m: RegExpExecArray | null
  const inline = /\]\(\s*<?([^)\s>]+)>?(?:\s+["'(][^)]*)?\)/g
  while ((m = inline.exec(body)) !== null) out.add(m[1])
  const refs = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm
  while ((m = refs.exec(body)) !== null) out.add(m[1])
  const code = /`([\w.@~/-]+\.(?:md|markdown|rst|txt))`/g
  while ((m = code.exec(body)) !== null) out.add(m[1])
  return [...out].slice(0, 400)
}

/** The paths a written target could mean, most likely first: beside the document, then from the top of its collection. */
function candidatePaths(target: string, fromPath: string): string[] {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('//')) return []
  let p = target.split('#')[0].split('?')[0]
  if (!p) return []
  try { p = decodeURIComponent(p) } catch { /* as written */ }
  const tries: string[] = []
  const add = (x: string) => {
    const n = posix.normalize(x).replace(/^\.\//, '')
    if (!n || n === '.' || n.startsWith('..')) return
    for (const v of /\.[a-z0-9]+$/i.test(n) ? [n] : [`${n}.md`, `${n.replace(/\/$/, '')}/README.md`, `${n.replace(/\/$/, '')}/index.md`]) if (!tries.includes(v)) tries.push(v)
  }
  if (p.startsWith('/')) add(p.slice(1))
  else { add(posix.join(posix.dirname(fromPath), p)); add(p) }
  return tries
}

export function makeDocId(source: DocSource, scope: string, keyPath: string): string {
  const hash = createHash('sha256').update(`${source}\0${scope}\0${keyPath}`).digest('hex').slice(0, 8)
  const base = slugify(basename(keyPath, extname(keyPath))).slice(0, 24)
  const sc = slugify(scope).slice(0, 20)
  return `${source}-${sc}-${base}-${hash}`
}

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

function walkFiles(
  dir: string,
  filter: (name: string) => boolean,
  out: string[],
  allowDotDirs: Set<string> = new Set(['.project']),
): void {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue
    if (ent.name.startsWith('.') && !allowDotDirs.has(ent.name)) continue
    const full = join(dir, ent.name)
    if (ent.isDirectory()) {
      walkFiles(full, filter, out, allowDotDirs)
    } else if (ent.isFile() && filter(ent.name)) {
      out.push(full)
    }
  }
}

const FTS_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from',
  'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'that', 'the',
  'their', 'this', 'to', 'us', 'was', 'we', 'what', 'when', 'where', 'which', 'who',
  'why', 'will', 'with', 'you', 'your',
])

export function buildFtsQuery(raw: string, mode: 'and' | 'or' = 'and', prefix = false): string | null {
  const tokens = raw.match(/[\p{L}\p{N}_]+/gu)
  if (!tokens || tokens.length === 0) return null
  const nonStop = tokens.filter((t) => !FTS_STOP_WORDS.has(t.toLowerCase()))
  const chosen = nonStop.length > 0 ? nonStop : tokens
  const unique: string[] = []
  const seen = new Set<string>()
  for (const t of chosen) {
    const low = t.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    unique.push(`"${t.replace(/"/g, '""')}"`)
    if (unique.length >= 24) break
  }
  // While a word is still being typed, it stands for every word that begins with it.
  if (prefix && unique.length && /[\p{L}\p{N}_]$/u.test(raw)) {
    const last = unique[unique.length - 1]
    if (last.length >= 4 && chosen[chosen.length - 1].toLowerCase() === last.slice(1, -1).toLowerCase()) unique[unique.length - 1] = `${last}*`
  }
  return mode === 'or' ? unique.join(' OR ') : unique.join(' ')
}

function parseSharedJson(raw: unknown): NoteShare[] {
  if (!raw || typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw)
    return sharesOf({ shared: parsed })
  } catch {
    return []
  }
}

function rowToBookBase(r: any, at: Placement, access?: NoteAccess, stale?: Set<string>): LibBook {
  return {
    ...rowToDocBase(r, access, stale),
    format: (r.format ?? 'markdown') as DocFormat,
    words: Number(r.words ?? 0),
    sections: Number(r.section_count ?? 0),
    excerpt: r.excerpt ?? '',
    label: at.label,
    ...(r.shelf ? { vendor: String(r.shelf) } : {}),
    ...(r.hit_source ? { kind: String(r.hit_source) } : {}),
  }
}

function rowToDocBase(r: any, access?: NoteAccess, stale?: Set<string>): LibDoc {
  const shared = parseSharedJson(r.shared_json)
  return {
    id: r.id,
    source: r.source as DocSource,
    scope: r.scope,
    ...(r.system ? { system: String(r.system) } : {}),
    ...(r.keeper ? { keeper: r.keeper } : {}),
    // A record stands as written: never stale, by the Librarian's rule or the version rule.
    record: Boolean(r.record),
    path: r.path,
    title: r.title,
    ...(r.version ? { version: r.version } : {}),
    updatedAt: r.updated_at,
    ...(!r.record && (r.stale || stale?.has(r.id)) ? { stale: true } : {}),
    ...(r.owner ? { owner: String(r.owner) } : {}),
    ...(shared.length ? { shared } : {}),
    ...(access ? { access } : {}),
    ...(r.source === 'file' ? { uploaded: true } : {}),
  }
}

export function createIndexer(
  core: Core,
  opts: { getShelves?: () => IndexerShelfSource[]; names?: () => PlaceNames } = {},
) {
  core.migrate(
    'scriptorium.001',
    `CREATE TABLE lib_docs (
       id TEXT PRIMARY KEY,
       source TEXT NOT NULL,
       scope TEXT NOT NULL,
       path TEXT NOT NULL,
       title TEXT NOT NULL,
       version TEXT,
       expected_version TEXT,
       updated_at TEXT NOT NULL,
       stale INTEGER NOT NULL DEFAULT 0,
       mtime_ms REAL NOT NULL,
       size INTEGER NOT NULL,
       body TEXT NOT NULL,
       outline_json TEXT NOT NULL
     );
     CREATE INDEX lib_docs_source ON lib_docs(source);
     CREATE INDEX lib_docs_scope ON lib_docs(scope);

     CREATE TABLE lib_sections (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       doc_id TEXT NOT NULL REFERENCES lib_docs(id) ON DELETE CASCADE,
       ord INTEGER NOT NULL,
       heading_path TEXT NOT NULL,
       level INTEGER NOT NULL,
       text TEXT NOT NULL
     );
     CREATE INDEX lib_sections_doc ON lib_sections(doc_id, ord);

     CREATE VIRTUAL TABLE lib_sections_fts USING fts5(
       doc_id UNINDEXED,
       heading_path,
       text,
       tokenize='unicode61'
     );`,
  )

  core.migrate(
    'scriptorium.002',
    `ALTER TABLE lib_docs ADD COLUMN shelf TEXT;
     ALTER TABLE lib_docs ADD COLUMN hit_source TEXT;
     CREATE INDEX lib_docs_shelf ON lib_docs(shelf);
     CREATE TABLE lib_shelf_state (
       id TEXT PRIMARY KEY,
       commit_sha TEXT,
       fetched_at TEXT,
       fetched_ref TEXT,
       fetched_version TEXT,
       installed_version TEXT,
       last_error TEXT
     );`,
  )

  // What the Stacks and the reader need to know about a document without reading it again, and where a reader left a ribbon.
  core.migrate(
    'scriptorium.003',
    `ALTER TABLE lib_docs ADD COLUMN format TEXT;
     ALTER TABLE lib_docs ADD COLUMN words INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE lib_docs ADD COLUMN section_count INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE lib_docs ADD COLUMN excerpt TEXT;
     ALTER TABLE lib_docs ADD COLUMN meta_json TEXT;
     ALTER TABLE lib_docs ADD COLUMN full_path TEXT;
     ALTER TABLE lib_docs ADD COLUMN root_dir TEXT;
     ALTER TABLE lib_docs ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
     CREATE TABLE lib_ribbons (
       user TEXT NOT NULL,
       doc_id TEXT NOT NULL,
       heading TEXT,
       at TEXT NOT NULL,
       PRIMARY KEY (user, doc_id)
     );`,
  )

  core.migrate(
    'scriptorium.004',
    `ALTER TABLE lib_docs ADD COLUMN owner TEXT;
     ALTER TABLE lib_docs ADD COLUMN shared_json TEXT;
     CREATE TABLE lib_marginalia (
       id TEXT PRIMARY KEY,
       doc_id TEXT NOT NULL,
       author TEXT NOT NULL,
       author_name TEXT NOT NULL,
       heading TEXT,
       quote TEXT,
       body TEXT NOT NULL,
       created_at TEXT NOT NULL
     );
     CREATE INDEX lib_marginalia_doc ON lib_marginalia(doc_id, created_at);`,
  )

  // The reference shelves: which system a document stands on and who keeps it; the commands lifted from its code blocks.
  core.migrate(
    'scriptorium.005',
    `ALTER TABLE lib_docs ADD COLUMN system TEXT;
     ALTER TABLE lib_docs ADD COLUMN keeper TEXT;
     CREATE INDEX lib_docs_system ON lib_docs(system);
     CREATE TABLE lib_commands (
       n INTEGER PRIMARY KEY AUTOINCREMENT,
       id TEXT NOT NULL,
       system TEXT NOT NULL,
       kind TEXT NOT NULL,
       doc_id TEXT,
       ord INTEGER NOT NULL,
       label TEXT NOT NULL,
       run TEXT NOT NULL,
       note TEXT,
       lang TEXT,
       section TEXT,
       danger INTEGER NOT NULL DEFAULT 0
     );
     CREATE INDEX lib_commands_system ON lib_commands(system);
     CREATE INDEX lib_commands_doc ON lib_commands(doc_id);
     CREATE VIRTUAL TABLE lib_commands_fts USING fts5(label, run, section, place, tokenize='unicode61');`,
  )

  // A book's nature (nature.ts): a record stands as written; a living document must keep up with what it describes.
  core.migrate(
    'scriptorium.nature.001',
    `ALTER TABLE lib_docs ADD COLUMN record INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE lib_docs ADD COLUMN nature_why TEXT;`,
  )

  let hook: SystemsHook | undefined
  const staleSet = (): Set<string> | undefined => { try { return hook?.staleDocs() } catch { return undefined } }
  const rowToDoc = (r: any, access?: NoteAccess): LibDoc => rowToDocBase(r, access, staleSet())
  const rowToBook = (r: any, at: Placement, access?: NoteAccess): LibBook => rowToBookBase(r, at, access, staleSet())

  const BOOK_COLS = 'id, source, scope, path, title, version, updated_at, stale, shelf, hit_source, format, words, section_count, excerpt, owner, shared_json, system, keeper, full_path, record'
  const DOC_COLS = 'id, source, scope, path, title, version, updated_at, stale, shelf, hit_source, owner, shared_json, system, keeper, record'
  const getExistingStmt = core.db.prepare(
    'SELECT id, source, scope, path, title, version, expected_version, shelf, hit_source, mtime_ms, size, rev, owner, shared_json, system, keeper, meta_json, record, nature_why FROM lib_docs',
  )
  const upsertDocStmt = core.db.prepare(
    `INSERT OR REPLACE INTO lib_docs
       (id, source, scope, path, title, version, expected_version, updated_at, stale, mtime_ms, size, body, outline_json, shelf, hit_source,
        format, words, section_count, excerpt, meta_json, full_path, root_dir, rev, owner, shared_json, system, keeper, record, nature_why)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const deleteCmdFtsStmt = core.db.prepare('DELETE FROM lib_commands_fts WHERE rowid IN (SELECT n FROM lib_commands WHERE doc_id = ?)')
  const deleteCmdStmt = core.db.prepare('DELETE FROM lib_commands WHERE doc_id = ?')
  const insertCmdStmt = core.db.prepare(
    'INSERT INTO lib_commands (id, system, kind, doc_id, ord, label, run, note, lang, section, danger) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const insertCmdFtsStmt = core.db.prepare('INSERT INTO lib_commands_fts (rowid, label, run, section, place) VALUES (?, ?, ?, ?, ?)')
  const cmdId = (...parts: (string | number)[]) => 'cmd-' + createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 12)
  function putCommand(c: { system: string; kind: 'card' | 'book'; doc?: string; ord: number; label: string; run: string; note?: string; lang?: string; section?: string; danger: boolean; place: string }): void {
    const res = insertCmdStmt.run(cmdId(c.kind, c.system, c.doc ?? '', c.ord, c.run), c.system, c.kind, c.doc ?? null, c.ord, c.label, c.run, c.note ?? null, c.lang ?? null, c.section ?? null, c.danger ? 1 : 0)
    insertCmdFtsStmt.run(Number(res.lastInsertRowid), c.label, c.run, c.section ?? '', c.place)
  }
  function dropDocCommands(docId: string): void { deleteCmdFtsStmt.run(docId); deleteCmdStmt.run(docId) }
  /** Card commands come from the manifests and are written again on every reindex. */
  function rebuildCardCommands(manifests: LibSystem[]): void {
    core.db.prepare("DELETE FROM lib_commands_fts WHERE rowid IN (SELECT n FROM lib_commands WHERE kind = 'card')").run()
    core.db.prepare("DELETE FROM lib_commands WHERE kind = 'card'").run()
    for (const m of manifests) {
      m.commands.forEach((c, i) => putCommand({ system: m.id, kind: 'card', ord: i, label: c.label, run: c.run, note: c.note, danger: c.danger ?? DANGER_RE.test(c.run), place: `${m.id} ${m.title}` }))
    }
  }
  let titlesCache: { at: number; titles: Map<string, string> } | undefined
  function systemTitles(): Map<string, string> {
    if (titlesCache && Date.now() - titlesCache.at < 1500) return titlesCache.titles
    const titles = new Map(listManifests(core.config.dataDir).map((m) => [m.id, m.title]))
    titlesCache = { at: Date.now(), titles }
    return titles
  }
  const deleteSectionsStmt = core.db.prepare('DELETE FROM lib_sections WHERE doc_id = ?')
  const deleteFtsStmt = core.db.prepare('DELETE FROM lib_sections_fts WHERE doc_id = ?')
  const deleteDocStmt = core.db.prepare('DELETE FROM lib_docs WHERE id = ?')
  const insertSectionStmt = core.db.prepare(
    'INSERT INTO lib_sections (doc_id, ord, heading_path, level, text) VALUES (?, ?, ?, ?, ?)',
  )
  const insertFtsStmt = core.db.prepare(
    'INSERT INTO lib_sections_fts (rowid, doc_id, heading_path, text) VALUES (?, ?, ?, ?)',
  )

  function readLibraryYaml(): LibraryEntry[] {
    const file = resolve(core.config.dataDir, 'library.yaml')
    if (!existsSync(file)) return []
    try {
      const parsed = parseYaml(readFileSync(file, 'utf8'))
      const rawList = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).entries)
          ? (parsed as any).entries
          : (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).sources)
            ? (parsed as any).sources
            : []))
      const out: LibraryEntry[] = []
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const p = typeof item.path === 'string' ? item.path.trim() : ''
        if (!p) continue
        const srcRaw = typeof item.source === 'string' ? item.source : 'component'
        const source: DocSource = VALID_SOURCES.has(srcRaw as DocSource) ? (srcRaw as DocSource) : 'component'
        const scope = typeof item.scope === 'string' && item.scope.trim() ? item.scope.trim() : basename(p)
        const version = item.version !== undefined && item.version !== null ? String(item.version) : undefined
        out.push({ source, scope, path: expandHome(p), version })
      }
      return out
    } catch {
      return []
    }
  }

  const userFilesBase = resolve(core.config.dataDir, 'library', 'users')
  const userDirOf = (username: string) => resolve(userFilesBase, username.trim().toLowerCase())
  const sharesFileOf = (userDir: string) => join(userDir, '.shares.json')

  function readUserSharesMap(userDir: string): Record<string, NoteShare[]> {
    const file = sharesFileOf(userDir)
    if (!existsSync(file)) return {}
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out: Record<string, NoteShare[]> = {}
      for (const [k, v] of Object.entries(raw)) {
        const clean = sharesOf({ shared: v })
        if (clean.length) out[k] = clean
      }
      return out
    } catch {
      return {}
    }
  }

  function writeUserSharesMap(userDir: string, map: Record<string, NoteShare[]>): void {
    mkdirSync(userDir, { recursive: true })
    const cleaned: Record<string, NoteShare[]> = {}
    for (const [k, v] of Object.entries(map)) {
      if (v.length) cleaned[k] = v
    }
    if (Object.keys(cleaned).length === 0) {
      try { if (existsSync(sharesFileOf(userDir))) unlinkSync(sharesFileOf(userDir)) } catch { /* ignore */ }
      return
    }
    writeFileSync(sharesFileOf(userDir), JSON.stringify(cleaned, null, 2), 'utf8')
  }

  let peopleCache: { at: number; people: People } | undefined
  function people(): People {
    if (peopleCache && Date.now() - peopleCache.at < 2000) return peopleCache.people
    const p = peopleFrom(core.sigil.users.list(), core.config.dev ? core.config.owner : undefined)
    peopleCache = { at: Date.now(), people: p }
    return p
  }
  core.scroll.on('user.*', () => { peopleCache = undefined })

  function isHubAdminActor(actor: Actor): boolean {
    if (isOwner(actor)) return true
    if (actor.kind === 'system') return true
    if (actor.kind === 'agent' && !voiceUserOf(actor)) return true
    return false
  }

  function docAccess(r: any, actor?: Actor): NoteAccess | undefined {
    const eff = actor ?? SYSTEM
    const source = String(r.source ?? '')
    const scope = String(r.scope ?? '')
    const hitSource = r.hit_source ? String(r.hit_source) : ''

    if (hitSource === 'artifact') {
      const artId = String(r.path ?? '').replace(/^\/epiphany\//, '')
      if (core.services.epiphany?.access) return core.services.epiphany.access(artId, eff)
      if (scope && scope !== 'global') {
        if (isHubAdminActor(eff) || core.services.ladder?.canAccess?.(scope, eff)) {
          return eff.kind === 'you' && eff.role === 'viewer' ? 'view' : isOwner(eff) ? 'owner' : 'edit'
        }
      }
      return accessOf({ owner: r.owner ?? undefined, shared: parseSharedJson(r.shared_json) }, eff, people())
    }

    if (source === 'note' && scope === 'reference') {
      const noteId = String(r.path ?? '').replace(/\.md$/, '')
      if (core.services.orison?.access) return core.services.orison.access(noteId, eff)
      return accessOf({ owner: r.owner ?? undefined, shared: parseSharedJson(r.shared_json) }, eff, people())
    }

    if (source === 'note' && scope === 'remembrance') {
      return accessOf({ owner: r.owner ?? undefined, shared: parseSharedJson(r.shared_json) }, eff, people())
    }

    if (source === 'file') {
      return accessOf({ owner: r.owner ?? undefined, shared: parseSharedJson(r.shared_json) }, eff, people())
    }

    if (source === 'transcript') {
      if (hitSource === 'voice' || scope === 'voice') {
        return accessOf({ owner: r.owner ?? undefined }, eff, people())
      }
      return isHubAdminActor(eff) ? 'view' : undefined
    }

    if (source === 'project') {
      if (isHubAdminActor(eff) || core.services.ladder?.canAccess?.(scope, eff)) {
        return eff.kind === 'you' && eff.role === 'viewer' ? 'view' : isOwner(eff) ? 'owner' : 'edit'
      }
      return undefined
    }

    // Machine config, components, vendor shelves: deep systems infrastructure (owner / hub agents only).
    return isHubAdminActor(eff) ? 'view' : undefined
  }

  const canReadRow = (r: any, actor?: Actor): boolean => Boolean(docAccess(r, actor))

  function docAudience(r: any): string[] {
    const p = people()
    if (r.source === 'project') {
      const out = new Set<string>()
      for (const u of p.byName.values()) if (u.role === 'owner') out.add(u.username)
      const proj = core.services.ladder?.get?.(String(r.scope))
      for (const m of proj?.members ?? []) if (p.exists(m)) out.add(m)
      return [...out]
    }
    return audienceOf({ owner: r.owner ?? undefined, shared: parseSharedJson(r.shared_json) }, p)
  }
  /** Session folders the owner took off the shelves (one name a line, as the folder is named on disk; `agy` for agy's). */
  function sessionsLeftOut(): string[] {
    try {
      return [...new Set(String(core.settings.get<string>(SESSIONS_LEFT_OUT_KEY) ?? '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean))]
    } catch { return [] }
  }

  function discoverCandidates(): Candidate[] {
    const out: Candidate[] = []
    const leftOut = new Set(sessionsLeftOut())

    // (1) Registered projects via Ladder service (lazy lookup, skip if absent).
    let projects: { id: string; path: string; kept?: boolean }[] = []
    try {
      const list = core.services.ladder?.list?.()
      if (Array.isArray(list)) projects = list
    } catch {
      projects = []
    }
    for (const proj of projects) {
      if (!proj?.id || !proj?.path) continue
      // A project the hub keeps has its own files beside .project/: its notes and text files are books too.
      for (const sub of proj.kept ? ['.project', 'docs', 'files'] : ['.project', 'docs']) {
        const root = resolve(proj.path, sub)
        if (!existsSync(root)) continue
        const files: string[] = []
        walkFiles(root, (n) => n.endsWith('.md') || (sub === 'files' && n.endsWith('.txt')), files)
        for (const f of files) {
          const rel = relative(proj.path, f).split(sep).join('/')
          out.push({
            id: makeDocId('project', proj.id, rel),
            source: 'project',
            scope: proj.id,
            fullPath: f,
            displayPath: rel,
            kind: f.endsWith('.txt') ? 'plain' : 'markdown',
            rootDir: proj.path,
          })
        }
      }
    }

    // (2) Notes with category: reference OR kind: note under <data>/notes/**/*.md, plus <data>/remembrance/*.md.
    const notesDir = resolve(core.config.dataDir, 'notes')
    if (existsSync(notesDir)) {
      const files: string[] = []
      walkFiles(notesDir, (n) => n.endsWith('.md'), files)
      for (const f of files) {
        const rel = relative(notesDir, f).split(sep).join('/')
        out.push({
          id: makeDocId('note', 'reference', rel),
          source: 'note',
          scope: 'reference',
          fullPath: f,
          displayPath: rel,
          kind: 'markdown',
          rootDir: notesDir,
          requireReferenceNote: true,
        })
      }
    }
    const remDir = resolve(core.config.dataDir, 'remembrance')
    if (existsSync(remDir)) {
      let entries: any[] = []
      try { entries = readdirSync(remDir, { withFileTypes: true }) } catch { entries = [] }
      for (const ent of entries) {
        if (ent.isFile() && ent.name.endsWith('.md')) {
          out.push({
            id: makeDocId('note', 'remembrance', ent.name),
            source: 'note',
            scope: 'remembrance',
            fullPath: join(remDir, ent.name),
            displayPath: `remembrance/${ent.name}`,
            kind: 'markdown',
            rootDir: remDir,
          })
        } else if (ent.isDirectory() && ent.name === 'users') {
          let userDirs: any[] = []
          try { userDirs = readdirSync(join(remDir, 'users'), { withFileTypes: true }) } catch { userDirs = [] }
          for (const ud of userDirs) {
            if (!ud.isDirectory() || ud.name.startsWith('.')) continue
            const uPath = join(remDir, 'users', ud.name)
            const uFiles: string[] = []
            walkFiles(uPath, (n) => n.endsWith('.md'), uFiles)
            for (const f of uFiles) {
              const rel = relative(uPath, f).split(sep).join('/')
              out.push({
                id: makeDocId('note', 'remembrance', `users/${ud.name}/${rel}`),
                source: 'note',
                scope: 'remembrance',
                fullPath: f,
                displayPath: `remembrance/${rel}`,
                kind: 'markdown',
                rootDir: uPath,
                owner: ud.name,
              })
            }
          }
        } else if (ent.isDirectory() && !ent.name.startsWith('.')) {
          const subPath = join(remDir, ent.name)
          const subFiles: string[] = []
          walkFiles(subPath, (n) => n.endsWith('.md'), subFiles)
          for (const f of subFiles) {
            const rel = relative(remDir, f).split(sep).join('/')
            out.push({
              id: makeDocId('note', 'remembrance', rel),
              source: 'note',
              scope: 'remembrance',
              fullPath: f,
              displayPath: `remembrance/${rel}`,
              kind: 'markdown',
              rootDir: remDir,
            })
          }
        }
      }
    }

    // (2b) Personal & shared user library files under <data>/library/users/<username>/**/*.{md,markdown,rst,txt}.
    if (existsSync(userFilesBase)) {
      let userDirs: any[] = []
      try { userDirs = readdirSync(userFilesBase, { withFileTypes: true }) } catch { userDirs = [] }
      for (const ud of userDirs) {
        if (!ud.isDirectory() || ud.name.startsWith('.')) continue
        const ownerName = ud.name.toLowerCase()
        const uDir = join(userFilesBase, ud.name)
        const sharesMap = readUserSharesMap(uDir)
        const uFiles: string[] = []
        walkFiles(uDir, (n) => USER_FILE_EXTS.has(extname(n).toLowerCase()), uFiles)
        for (const f of uFiles) {
          const rel = relative(uDir, f).split(sep).join('/')
          const ext = extname(f).toLowerCase()
          out.push({
            id: makeDocId('file', ownerName, rel),
            source: 'file',
            scope: ownerName,
            fullPath: f,
            displayPath: rel,
            kind: ext === '.md' || ext === '.markdown' ? 'markdown' : ext === '.rst' ? 'rst' : 'plain',
            rootDir: uDir,
            owner: ownerName,
            shared: sharesMap[rel],
          })
        }
      }
    }

    // (3) Directories/files listed in <data>/library.yaml.
    for (const entry of readLibraryYaml()) {
      const target = resolve(entry.path)
      if (!existsSync(target)) continue
      let st
      try { st = statSync(target) } catch { continue }
      const allowExt = (name: string) => {
        const ext = extname(name).toLowerCase()
        if (entry.source === 'config') return TEXT_CONFIG_EXTS.has(ext)
        return ext === '.md' || ext === '.txt'
      }
      if (st.isFile()) {
        const ext = extname(target).toLowerCase()
        out.push({
          id: makeDocId(entry.source, entry.scope, basename(target)),
          source: entry.source,
          scope: entry.scope,
          fullPath: target,
          displayPath: target,
          expectedVersion: entry.version,
          kind: ext === '.md' ? 'markdown' : 'plain',
          rootDir: dirname(target),
          system: slugId(entry.scope),
          keeper: 'source',
        })
      } else if (st.isDirectory()) {
        const files: string[] = []
        walkFiles(target, allowExt, files)
        for (const f of files) {
          const rel = relative(target, f).split(sep).join('/')
          const ext = extname(f).toLowerCase()
          out.push({
            id: makeDocId(entry.source, entry.scope, rel),
            source: entry.source,
            scope: entry.scope,
            fullPath: f,
            displayPath: rel,
            expectedVersion: entry.version,
            kind: ext === '.md' ? 'markdown' : 'plain',
            rootDir: target,
            system: slugId(entry.scope),
            keeper: 'source',
          })
        }
      }
    }

    // (4) Session transcripts: ~/.claude/projects/**/*.jsonl and ~/.pi/agent/sessions/**/*.jsonl.
    const home = homedir()
    const transcriptRoots = [
      { dir: join(home, '.claude', 'projects'), fallbackScope: 'claude' },
      { dir: join(home, '.pi', 'agent', 'sessions'), fallbackScope: 'pi' },
    ]
    for (const root of transcriptRoots) {
      if (!existsSync(root.dir)) continue
      const files: string[] = []
      walkFiles(root.dir, (n) => n.endsWith('.jsonl'), files)
      for (const f of files) {
        const rel = relative(root.dir, f).split(sep).join('/')
        const firstSeg = rel.includes('/') ? rel.split('/')[0] : root.fallbackScope
        if (leftOut.has(firstSeg)) continue
        out.push({
          id: makeDocId('transcript', firstSeg, `${root.fallbackScope}/${rel}`),
          source: 'transcript',
          scope: firstSeg,
          fullPath: f,
          displayPath: rel,
          kind: 'transcript',
        })
      }
    }

    // (5) agy transcripts: scriptorium.agyDir setting or ~/.config/agy, ~/.agy, ~/.local/share/agy.
    let configuredAgyDir = ''
    try {
      configuredAgyDir = String(core.settings.get<string>(AGY_DIR_SETTING_KEY) ?? '').trim()
    } catch {
      configuredAgyDir = ''
    }
    const agyRoots = configuredAgyDir
      ? [{ dir: resolve(expandHome(configuredAgyDir)), tag: 'agy-custom' }]
      : [
          { dir: join(home, '.config', 'agy'), tag: 'config-agy' },
          { dir: join(home, '.agy'), tag: 'dot-agy' },
          { dir: join(home, '.local', 'share', 'agy'), tag: 'local-agy' },
        ]
    const seenAgyFiles = new Set<string>()
    for (const root of agyRoots) {
      if (!existsSync(root.dir) || leftOut.has('agy')) continue
      const files: string[] = []
      walkFiles(
        root.dir,
        (n) => {
          const low = n.toLowerCase()
          if (AGY_SKIP_FILES.has(low)) return false
          return low.endsWith('.json') || low.endsWith('.jsonl')
        },
        files,
        new Set(['.system_generated']),
      )
      for (const f of files) {
        const resolvedFile = resolve(f)
        if (seenAgyFiles.has(resolvedFile)) continue
        seenAgyFiles.add(resolvedFile)
        const rel = relative(root.dir, f).split(sep).join('/')
        out.push({
          id: makeDocId('transcript', 'agy', `${root.tag}/${rel}`),
          source: 'transcript',
          scope: 'agy',
          fullPath: f,
          displayPath: rel,
          kind: 'agy',
          hitSource: 'agy',
        })
      }
    }

    // (6) Vendor documentation shelves (enabled & present on disk).
    const shelfSources = opts.getShelves?.() ?? []
    for (const item of shelfSources) {
      const files: string[] = []
      walkFiles(item.dir, (n) => VENDOR_DOC_EXTS.has(extname(n).toLowerCase()), files)
      for (const f of files) {
        const rel = relative(item.dir, f).split(sep).join('/')
        const ext = extname(f).toLowerCase()
        out.push({
          id: makeDocId('product', item.shelf.id, `vendor/${item.shelf.id}/${rel}`),
          source: 'product',
          scope: item.shelf.id,
          fullPath: f,
          displayPath: rel,
          expectedVersion: item.version,
          kind: ext === '.md' || ext === '.markdown' ? 'markdown' : (ext === '.rst' ? 'rst' : 'plain'),
          rootDir: item.dir,
          shelf: item.shelf.id,
        })
      }
    }

    // (7) Epiphany artifacts (gathered pages, composed dashboards, reports) when Epiphany is loaded.
    try {
      const arts = core.services.epiphany?.list?.()
      if (Array.isArray(arts)) {
        for (const a of arts) {
          if (!a?.id || a.archivedAt) continue
          const loc = core.services.epiphany?.locate?.(a.id)
          if (!loc?.dir || !loc?.latest) continue
          const htmlPath = join(loc.dir, `v${loc.latest}`, 'index.html')
          if (!existsSync(htmlPath)) continue
          out.push({
            id: makeDocId('product', a.scope || 'global', `artifact/${a.id}`),
            source: 'product',
            scope: a.scope || 'global',
            fullPath: htmlPath,
            displayPath: `/epiphany/${a.id}`,
            kind: 'plain',
            hitSource: 'artifact',
            owner: a.owner,
            shared: a.shared,
          })
        }
      }
    } catch { /* optional */ }

    // (8) Per-user Voice conversations (each user only sees their own Voice transcript).
    try {
      const voiceTranscripts = core.services.voice?.userTranscripts?.()
      if (Array.isArray(voiceTranscripts)) {
        for (const vt of voiceTranscripts) {
          if (!vt?.conv || !vt?.body) continue
          out.push({
            id: makeDocId('transcript', 'voice', vt.conv),
            source: 'transcript',
            scope: 'voice',
            fullPath: `virtual://${vt.conv}`,
            displayPath: `${vt.conv}.md`,
            kind: 'virtual-transcript',
            hitSource: 'voice',
            owner: vt.owner,
            virtual: { title: vt.title, body: vt.body, updatedAt: vt.updatedAt },
          })
        }
      }
    } catch { /* optional */ }

    // (9) Completed Talent sessions (Forum, Conductor, Drafter, Dynamo Field Log) — owner-only sessions wing.
    try {
      const talentDocs = discoverTalentSessions(core)
      for (const td of talentDocs) {
        out.push({
          id: makeDocId('transcript', td.scope, td.idKey),
          source: 'transcript',
          scope: td.scope,
          fullPath: `virtual://talent/${td.idKey}`,
          displayPath: td.displayPath,
          kind: 'virtual-transcript',
          hitSource: 'talent',
          virtual: { title: td.title, body: td.body, updatedAt: td.updatedAt },
        })
      }
    } catch { /* optional */ }

    // (10) The reference shelves: each system's own books, and the files its manifest names, read where they are.
    // A file something else already indexes (a project's doc, a library.yaml entry) is indexed once, and moves to the shelf.
    const byPath = new Map<string, Candidate>()
    for (const c of out) if (!c.virtual) byPath.set(resolve(c.fullPath), c)
    const kindOf = (f: string): Candidate['kind'] => {
      const ext = extname(f).toLowerCase()
      return ext === '.md' || ext === '.mdx' || ext === '.markdown' ? 'markdown' : ext === '.rst' ? 'rst' : 'plain'
    }
    const claimed = new Set<string>()
    for (const m of listManifests(core.config.dataDir)) {
      const dir = systemDir(core.config.dataDir, m.id)
      let names: string[] = []
      try { names = readdirSync(dir) } catch { names = [] }
      for (const n of names.sort()) {
        if (!n.toLowerCase().endsWith('.md') || n.startsWith('.')) continue
        out.push({ id: makeDocId('system', m.id, n), source: 'system', scope: m.id, fullPath: join(dir, n), displayPath: n, kind: 'markdown', rootDir: dir, system: m.id })
      }
      for (const src of m.sources) {
        const target = resolve(expandHomeDir(src.path))
        let st
        try { st = statSync(target) } catch { continue }
        const isConfig = src.as === 'config'
        const allow = (name: string) => (isConfig ? isConfigName(name) : SYSTEM_DOC_EXTS.has(extname(name).toLowerCase()))
        // Never a key, a key list, a credential store or a .env, whatever the manifest names (nor a link to one).
        const forbidden = (f: string) => { if (neverRead(f)) return true; try { return neverRead(realpathSync(f)) } catch { return true } }
        const files: { full: string; root: string; redact: boolean }[] = []
        // A source naming one file is read whatever its ending (text only, under 200 KB); anything not a doc is redacted.
        if (st.isFile()) {
          if (!forbidden(target) && st.size <= MAX_SOURCE_BYTES) files.push({ full: target, root: dirname(target), redact: isConfig || !SYSTEM_DOC_EXTS.has(extname(target).toLowerCase()) })
        } else if (st.isDirectory()) {
          const found: string[] = []
          if (isConfig) {
            // dot-files count in a folder of config (`~/dotfiles/.tmux.conf`); hidden folders are not walked
            const walk = (d: string, depth: number) => {
              if (depth > 6 || found.length >= 400) return
              let ents: import('node:fs').Dirent[] = []
              try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
              for (const e of ents) {
                const f = join(d, e.name)
                if (e.isDirectory()) { if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) walk(f, depth + 1) }
                else if (e.isFile() && allow(e.name)) found.push(f)
              }
            }
            walk(target, 0)
          } else walkFiles(target, allow, found)
          const inc = globMatcher(src.include)
          for (const f of found.sort()) {
            if (inc && !inc(relative(target, f).split(sep).join('/'))) continue
            if (forbidden(f)) continue
            try { if (statSync(f).size > MAX_SOURCE_BYTES) continue } catch { continue }
            files.push({ full: f, root: target, redact: isConfig })
          }
        }
        for (const { full, root, redact } of files) {
          if (claimed.has(full)) continue
          claimed.add(full)
          const prior = byPath.get(full)
          if (prior) { prior.system = m.id; prior.keeper = 'source'; if (redact) { prior.redact = true; prior.rootDir = undefined } continue }
          const cand: Candidate = {
            id: makeDocId('system', m.id, `src:${full}`), source: 'system', scope: m.id, fullPath: full, displayPath: tildify(full),
            // a redacted file keeps no folder to serve pictures from: its folder may be ~/.ssh
            kind: kindOf(full), ...(redact ? { redact: true } : { rootDir: root }), system: m.id, keeper: 'source',
          }
          out.push(cand)
          byPath.set(full, cand)
        }
      }
    }

    return out
  }

  function removeDoc(id: string): void {
    dropDocCommands(id)
    deleteFtsStmt.run(id)
    deleteSectionsStmt.run(id)
    deleteDocStmt.run(id)
  }

  function reindex(): { docs: number } {
    const existingRows = getExistingStmt.all() as any[]
    const existingMap = new Map<string, any>()
    for (const r of existingRows) existingMap.set(r.id, r)

    const candidates = discoverCandidates()
    const seenIds = new Set<string>()
    // A book's nature: the owner's word on its shelf's card, else what the book and its place say (nature.ts).
    const cards = new Map(listManifests(core.config.dataDir).map((m) => [m.id, m]))
    const home = homedir()
    const natureFor = (cand: Candidate, title: string, meta: Record<string, unknown>) => {
      // A file read in place is judged from the folder its source names, that folder's own name included (`briefs/x.md`).
      const base = cand.rootDir && cand.source === 'system' && cand.keeper === 'source' ? dirname(cand.rootDir) : cand.rootDir
      const rel = base && !cand.virtual ? relative(base, cand.fullPath).split(sep).join('/') : ''
      const card = cand.system ? cards.get(cand.system) : undefined
      return natureOf({
        path: rel && !rel.startsWith('..') && !rel.startsWith('/') ? rel : cand.displayPath,
        title, meta, source: cand.source,
        ...(card ? { owner: { records: card.records, living: card.living } } : {}),
        aliases: [cand.displayPath, ...(cand.virtual ? [] : [cand.fullPath])],
      }, home)
    }
    const natureMoved = (cand: Candidate, prev: any): boolean => {
      if (!cand.system) return false
      let meta: Record<string, unknown> = {}
      try { if (prev.meta_json) meta = JSON.parse(prev.meta_json) } catch { meta = {} }
      const n = natureFor(cand, String(prev.title ?? ''), meta)
      return (n.record ? 1 : 0) !== Number(prev.record ?? 0) || n.why !== (prev.nature_why ?? null)
    }

    core.tx(() => {
      for (const cand of candidates) {
        let mtimeMs = 0
        let mtimeIso = ''
        let size = 0
        if (cand.virtual) {
          const parsedMs = Date.parse(cand.virtual.updatedAt)
          mtimeMs = Number.isFinite(parsedMs) ? parsedMs : Date.now()
          mtimeIso = new Date(mtimeMs).toISOString()
          size = Buffer.byteLength(cand.virtual.body, 'utf8')
        } else {
          let st
          try {
            st = statSync(cand.fullPath)
          } catch {
            continue
          }
          if (!st.isFile()) continue
          mtimeMs = st.mtimeMs
          mtimeIso = st.mtime.toISOString()
          size = st.size
        }

        const prev = existingMap.get(cand.id)
        const expectedVer = cand.expectedVersion ?? null
        const candShelf = cand.shelf ?? null
        const candHitSource = cand.hitSource ?? null
        let candOwner = cand.owner ?? null
        let candSharedJson = cand.shared?.length ? JSON.stringify(cand.shared) : null
        const unchanged = prev
          && prev.rev === INDEX_REV
          && prev.mtime_ms === mtimeMs
          && prev.size === size
          && prev.source === cand.source
          && prev.scope === cand.scope
          && (prev.expected_version ?? null) === expectedVer
          && (prev.shelf ?? null) === candShelf
          && (prev.hit_source ?? null) === candHitSource
          && (!cand.owner || (prev.owner ?? null) === candOwner)
          && (cand.source !== 'file' && candHitSource !== 'artifact' || (prev.shared_json ?? null) === candSharedJson)
          && (!candShelf || (prev.version ?? null) === expectedVer)
          && (prev.system ?? null) === (cand.system ?? null)
          && (!cand.keeper || (prev.keeper ?? null) === cand.keeper)
          && !natureMoved(cand, prev)
          && (!cand.redact || /"redacted":/.test(prev.meta_json ?? ''))

        if (unchanged) {
          seenIds.add(cand.id)
          continue
        }

        let title = cand.virtual ? cand.virtual.title : basename(cand.fullPath, extname(cand.fullPath))
        // A settings file on a shelf is known by its whole name (`.tmux.conf`), and by its folder too when the name says nothing (`.ssh/config`).
        if (!cand.virtual && cand.system && cand.kind === 'plain' && extname(cand.fullPath).toLowerCase() !== '.txt') {
          const name = basename(cand.fullPath)
          title = /^(config|settings|init)(\.|$)/i.test(name) ? `${basename(dirname(cand.fullPath))}/${name}` : name
        }
        let body = ''
        let docVersion: string | undefined
        let stale = false
        let meta: Record<string, unknown> = {}
        let format: DocFormat = cand.kind === 'markdown' ? 'markdown' : cand.kind === 'rst' ? 'rst' : cand.kind === 'plain' ? 'text' : 'transcript'
        let preSplit: { outline: OutlineItem[]; sections: { headingPath: string; level: number; text: string }[] } | undefined
        let keeper: string | null = cand.keeper ?? null

        if (cand.kind === 'virtual-transcript' && cand.virtual) {
          title = cand.virtual.title
          body = cand.virtual.body
        } else if (cand.kind === 'transcript') {
          try {
            const parsed = parseTranscriptJsonl(cand.fullPath, title)
            if (!parsed.body) continue
            title = parsed.title
            body = parsed.body
          } catch {
            continue
          }
        } else if (cand.kind === 'agy') {
          try {
            const parsed = parseAgyTranscript(cand.fullPath, title)
            if (!parsed.body) continue
            title = parsed.title
            body = parsed.body
          } catch {
            continue
          }
        } else {
          let raw: string
          try {
            if (cand.redact) {
              // a config file read in place: text only, and nothing secret-looking reaches the index
              const buf = readFileSync(cand.fullPath)
              if (buf.length > MAX_SOURCE_BYTES || !looksLikeText(buf)) continue
              const r = redactForShelf(buf.toString('utf8'))
              raw = r.text
              cand.hidden = r.hidden
            } else raw = readFileSync(cand.fullPath, 'utf8')
          } catch {
            continue
          }
          if (cand.kind === 'markdown') {
            const parsed = parseFrontmatter(raw)
            if (cand.requireReferenceNote) {
              const cat = typeof parsed.frontmatter.category === 'string'
                ? parsed.frontmatter.category.trim().toLowerCase()
                : ''
              const noteKind = typeof parsed.frontmatter.kind === 'string'
                ? parsed.frontmatter.kind.trim().toLowerCase()
                : ''
              if (cat !== 'reference' && noteKind !== 'note') continue
              const fmOwner = ownerOf(parsed.frontmatter)
              const fmShares = sharesOf(parsed.frontmatter)
              candOwner = fmOwner ?? null
              candSharedJson = fmShares.length ? JSON.stringify(fmShares) : null
            } else if (cand.source === 'file' && !candSharedJson) {
              const fmShares = sharesOf(parsed.frontmatter)
              if (fmShares.length) candSharedJson = JSON.stringify(fmShares)
            }
            if (cand.source === 'system' && !cand.keeper) keeper = parsed.frontmatter.keeper === 'librarian' ? 'librarian' : 'you'
            title = deriveTitle(parsed.frontmatter, parsed.body, cand.displayPath)
            title = plainTitle(title) || title
            body = parsed.body
            meta = publicMeta(parsed.frontmatter)
            if (cand.shelf) {
              docVersion = cand.expectedVersion
            } else {
              const fmVersion = parsed.frontmatter.version !== undefined && parsed.frontmatter.version !== null
                ? String(parsed.frontmatter.version).trim()
                : undefined
              if (fmVersion) {
                docVersion = fmVersion
                if (cand.expectedVersion && fmVersion !== cand.expectedVersion) {
                  stale = true
                }
              } else if (cand.expectedVersion) {
                docVersion = cand.expectedVersion
              }
            }
          } else if (cand.kind === 'rst') {
            body = raw
            docVersion = cand.expectedVersion
            const rst = splitRstSections(raw, title)
            title = rst.title
            preSplit = { outline: rst.outline, sections: rst.sections }
          } else {
            if (cand.hitSource === 'artifact') {
              const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(raw)
              if (titleMatch?.[1]?.trim()) title = titleMatch[1].replace(/\s+/g, ' ').trim()
              body = raw
                .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
                .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
                .replace(/<\/(h[1-6]|p|li|tr|div|section|header)>/gi, '\n')
                .replace(/<[^>]+>/g, ' ')
                .replace(/&nbsp;/g, ' ')
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/[ \t]+/g, ' ')
                .replace(/\n{3,}/g, '\n\n')
                .trim()
              if (!body) continue
              format = 'page'
            } else {
              body = raw
              if (extname(cand.fullPath).toLowerCase() !== '.txt') format = 'code'
            }
            docVersion = cand.expectedVersion
          }
        }

        // A page of settings is not prose: one section, no headings found in its comments.
        const { outline, sections } = preSplit ?? (format === 'code'
          ? { outline: [] as OutlineItem[], sections: [{ headingPath: title, level: 0, text: body }] }
          : splitMarkdownSections(body, title))
        if (format === 'transcript') meta = { turns: body.match(/^## Turn \d+ — /gm)?.length ?? 0 }
        if (cand.redact) meta = { ...meta, redacted: cand.hidden ?? 0 }
        const excerpt = typeof meta.outcome === 'string' && meta.outcome.trim() ? String(meta.outcome).trim().slice(0, 220) : excerptOf(body, format)
        const nature = natureFor(cand, title, meta)
        if (nature.record) stale = false

        deleteFtsStmt.run(cand.id)
        deleteSectionsStmt.run(cand.id)
        upsertDocStmt.run(
          cand.id,
          cand.source,
          cand.scope,
          cand.displayPath,
          title,
          docVersion ?? null,
          expectedVer,
          mtimeIso,
          stale ? 1 : 0,
          mtimeMs,
          size,
          body,
          JSON.stringify(outline),
          candShelf,
          candHitSource,
          format,
          countWords(body),
          sections.length,
          excerpt,
          Object.keys(meta).length ? JSON.stringify(meta) : null,
          cand.virtual ? null : cand.fullPath,
          cand.rootDir ?? null,
          INDEX_REV,
          candOwner,
          candSharedJson,
          cand.system ?? null,
          cand.system ? keeper : null,
          nature.record ? 1 : 0,
          nature.why,
        )
        dropDocCommands(cand.id)
        // A record's shell blocks are what was run then, not how to run it now: they are not lifted.
        if (cand.system && !nature.record && (format === 'markdown' || format === 'text')) {
          const place = `${cand.system} ${systemTitles().get(cand.system) ?? ''} ${title}`
          liftCommands(body, title).forEach((c, i) => putCommand({ system: cand.system!, kind: 'book', doc: cand.id, ord: i, label: c.label, run: c.run, lang: c.lang, section: c.section, danger: c.danger, place }))
        }

        for (let i = 0; i < sections.length; i++) {
          const sec = sections[i]
          const res = insertSectionStmt.run(cand.id, i, sec.headingPath, sec.level, sec.text)
          insertFtsStmt.run(Number(res.lastInsertRowid), cand.id, sec.headingPath, sec.text)
        }
        seenIds.add(cand.id)
      }

      for (const oldId of existingMap.keys()) {
        if (!seenIds.has(oldId)) {
          removeDoc(oldId)
        }
      }
      titlesCache = undefined
      rebuildCardCommands(listManifests(core.config.dataDir))
    })
    try { hook?.reindexed?.() } catch { /* the shelves' cards are looked at again when asked */ }

    const row: any = core.db.prepare('SELECT COUNT(*) AS n FROM lib_docs').get()
    return { docs: Number(row?.n ?? 0) }
  }

  function listDocs(opts: { source?: string; scope?: string } = {}, actor?: Actor): LibDoc[] {
    const where: string[] = []
    const args: any[] = []
    if (opts.source) {
      where.push('(source = ? OR hit_source = ?)')
      args.push(opts.source, opts.source)
    }
    if (opts.scope) {
      where.push('(scope = ? OR source = ? OR shelf = ? OR hit_source = ? OR system = ?)')
      args.push(opts.scope, opts.scope, opts.scope, opts.scope, opts.scope)
    }
    const sql = `SELECT ${DOC_COLS}
                 FROM lib_docs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY updated_at DESC, id ASC`
    const out: LibDoc[] = []
    for (const r of core.db.prepare(sql).all(...args) as any[]) {
      const acc = docAccess(r, actor)
      if (!acc) continue
      out.push(rowToDoc(r, actor ? acc : undefined))
    }
    return out
  }

  function getDoc(id: string, actor?: Actor): LibDocDetail | undefined {
    const r: any = core.db.prepare(
      `SELECT ${BOOK_COLS}, body, outline_json, meta_json, nature_why FROM lib_docs WHERE id = ?`,
    ).get(id)
    if (!r) return undefined
    const acc = docAccess(r, actor)
    if (!acc) return undefined
    let outline: OutlineItem[] = []
    try { outline = JSON.parse(r.outline_json) } catch { outline = [] }
    let meta: Record<string, unknown> = {}
    try { if (r.meta_json) meta = JSON.parse(r.meta_json) } catch { meta = {} }
    return {
      ...rowToDoc(r, actor ? acc : undefined), body: r.body, outline,
      format: (r.format ?? 'markdown') as DocFormat, words: Number(r.words ?? 0), excerpt: r.excerpt ?? '', meta,
      ...(r.nature_why ? { natureWhy: String(r.nature_why) } : {}),
      ...(r.shelf ? { vendor: String(r.shelf) } : {}),
      ...(r.hit_source ? { kind: String(r.hit_source) } : {}),
    }
  }

  const names = (actor?: Actor): PlaceNames => {
    const viewer = voiceUserOf(actor) ?? (actor?.kind === 'you' ? actor.id : undefined)
    const system = (id: string) => systemTitles().get(id)
    try { return { system, ...(opts.names?.() ?? {}), ...(viewer ? { viewer } : {}) } } catch { return viewer ? { system, viewer } : { system } }
  }
  const placeRow = (r: any, n: PlaceNames = names()): Placement => place(r, n)

  /** Every book with where it stands, for the Stacks. */
  function stacks(actor?: Actor): Stacks {
    const n = names(actor)
    const rows = core.db.prepare(`SELECT ${BOOK_COLS} FROM lib_docs`).all() as any[]
    const visible: { book: LibBook; at: Placement }[] = []
    for (const r of rows) {
      const acc = docAccess(r, actor)
      if (!acc) continue
      const at = placeRow(r, n)
      visible.push({ book: rowToBook(r, at, actor ? acc : undefined), at })
    }
    const left = !actor || isHubAdminActor(actor) ? sessionsLeftOut() : []
    let systems: LibSystemView[] = []
    let prefs: LibPrefs | undefined
    try { systems = hook?.views(actor) ?? [] } catch { systems = [] }
    try { prefs = hook?.prefs(actor) } catch { prefs = undefined }
    return buildStacks(visible, left, { systems, prefs })
  }

  function book(id: string, actor?: Actor): LibBook | undefined {
    const r: any = core.db.prepare(`SELECT ${BOOK_COLS} FROM lib_docs WHERE id = ?`).get(id)
    if (!r) return undefined
    const acc = docAccess(r, actor)
    if (!acc) return undefined
    return rowToBook(r, placeRow(r, names(actor)), actor ? acc : undefined)
  }

  /** The documents that share a collection with this one, by the path a link would name them with. */
  function siblings(source: string, scope: string, actor?: Actor): Map<string, { id: string; title: string }> {
    const out = new Map<string, { id: string; title: string }>()
    for (const r of core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE source = ? AND scope = ?`).all(source, scope) as any[]) {
      if (!canReadRow(r, actor)) continue
      out.set(String(r.path), { id: r.id, title: r.title })
    }
    return out
  }

  function resolveIn(target: string, fromPath: string, map: Map<string, { id: string; title: string }>): { id: string; title: string } | undefined {
    for (const p of candidatePaths(target, fromPath)) { const hit = map.get(p); if (hit) return hit }
    return undefined
  }

  /** A document as the reader opens it: its text, where it stands, what it links to and what links to it. */
  function open(id: string, actor?: Actor): LibDocOpen | undefined {
    const d = getDoc(id, actor)
    if (!d) return undefined
    const row: any = core.db.prepare('SELECT shelf, hit_source, root_dir, full_path, owner FROM lib_docs WHERE id = ?').get(id)
    const at = placeRow({ ...d, updated_at: d.updatedAt, shelf: row?.shelf, hit_source: row?.hit_source, owner: row?.owner }, names(actor))
    const links: LibDocOpen['links'] = {}
    const backlinks: LibDoc[] = []
    const linked = d.format === 'markdown' || d.format === 'rst' || d.format === 'text'
    if (linked) {
      const map = siblings(d.source, d.scope, actor)
      for (const t of writtenTargets(d.body)) {
        const hit = resolveIn(t, d.path, map)
        if (hit && hit.id !== d.id) links[t] = { doc: hit.id, title: hit.title }
      }
      // What points here: only texts that name this file are read, and each is checked the way a link is followed.
      const name = posix.basename(d.path)
      const rows = core.db.prepare(
        `SELECT ${DOC_COLS}, body FROM lib_docs
         WHERE source = ? AND scope = ? AND id != ? AND instr(body, ?) > 0 ORDER BY updated_at DESC LIMIT 60`,
      ).all(d.source, d.scope, d.id, name) as any[]
      for (const r of rows) {
        const acc = docAccess(r, actor)
        if (!acc) continue
        if (writtenTargets(r.body).some((t) => resolveIn(t, r.path, map)?.id === d.id)) backlinks.push(rowToDoc(r, actor ? acc : undefined))
        if (backlinks.length >= 12) break
      }
    }
    let home: LibDocOpen['home']
    const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/')
    const plan = /^\.project\/plan\/([^/]+)\.md$/.exec(d.path)
    const spec = /^\.project\/specs\/([^/]+)\.md$/.exec(d.path)
    if (d.kind === 'artifact') home = { kind: 'artifact', href: d.path.startsWith('/epiphany/') ? d.path : `/epiphany/${enc(d.path)}` }
    else if (d.source === 'project' && plan) home = { kind: 'rung', href: `/ladder/${encodeURIComponent(d.scope)}?rung=${encodeURIComponent(plan[1])}` }
    else if (d.source === 'project' && spec) home = { kind: 'spec', href: `/ladder/${encodeURIComponent(d.scope)}/specs#${encodeURIComponent(spec[1])}` }
    else if (d.source === 'note' && d.scope === 'reference') home = { kind: 'note', href: `/orison/${enc(d.path.replace(/\.md$/, ''))}` }
    return {
      ...d,
      place: { wing: at.wing, wingTitle: at.wingTitle, shelf: at.shelf, shelfTitle: at.shelfTitle, label: at.label },
      links, backlinks,
      ...(home ? { home } : {}),
      assets: !!(row?.root_dir && row?.full_path),
    }
  }

  /** A picture kept beside a document. It must be a picture, and it may not be outside the folder the document came from. */
  function asset(id: string, rel: string, actor?: Actor): { file: string; type: string } {
    const row: any = core.db.prepare(`SELECT ${DOC_COLS}, full_path, root_dir FROM lib_docs WHERE id = ?`).get(id)
    if (!row || !canReadRow(row, actor)) throw new ToolError(`Document not found: ${id}`, 404)
    if (!row?.full_path || !row?.root_dir) throw new ToolError('This document keeps no pictures.', 404)
    let wanted = String(rel ?? '').split('#')[0].split('?')[0]
    try { wanted = decodeURIComponent(wanted) } catch { /* as written */ }
    if (!wanted || wanted.includes('\0') || /^[a-z][a-z0-9+.-]*:/i.test(wanted)) throw new ToolError('No such picture.', 404)
    const type = ASSET_TYPES[extname(wanted).toLowerCase()]
    if (!type) throw new ToolError('Only pictures are served from beside a document.', 415)
    let root: string, file: string
    try {
      root = realpathSync(row.root_dir)
      file = realpathSync(wanted.startsWith('/') ? resolve(root, '.' + wanted) : resolve(dirname(row.full_path), wanted))
    } catch { throw new ToolError('No such picture.', 404) }
    if (file !== root && !file.startsWith(root + sep)) throw new ToolError('No such picture.', 404)
    const st = statSync(file)
    if (!st.isFile() || st.size > ASSET_MAX_BYTES) throw new ToolError('No such picture.', 404)
    return { file, type }
  }

  /** Which books answer a search at all, and how many passages in each: for lighting them on the shelves. */
  /** `front` leaves out what stands in a wing the caller keeps hidden; `back` gives only that. */
  function roomFilter(rooms: Rooms | undefined, actor: Actor | undefined): ((r: any) => boolean) | undefined {
    if (!rooms || rooms === 'all') return undefined
    let wings: Record<string, string> = {}
    try { wings = hook?.prefs(actor).wings ?? { sessions: 'hidden' } } catch { wings = { sessions: 'hidden' } }
    const hidden = new Set(Object.entries(wings).filter(([, m]) => m === 'hidden').map(([w]) => w))
    const n = names(actor)
    return (r: any) => hidden.has(placeRow(r, n).wing) === (rooms === 'back')
  }

  function match(query: string, scope?: string, actor?: Actor, rooms?: Rooms): { doc: string; hits: number }[] {
    const inRoom = roomFilter(rooms, actor)
    const run = (fts: string) => {
      const where: string[] = ['lib_sections_fts MATCH ?']
      const args: any[] = [fts]
      if (scope) { where.push('(d.source = ? OR d.scope = ? OR d.shelf = ? OR d.hit_source = ? OR d.system = ?)'); args.push(scope, scope, scope, scope, scope) }
      const rows = core.db.prepare(
        `SELECT lib_sections_fts.doc_id AS doc, COUNT(*) AS hits,
                d.source, d.scope, d.path, d.shelf, d.hit_source, d.owner, d.shared_json, d.system, d.keeper, d.title, d.updated_at
         FROM lib_sections_fts
         JOIN lib_docs d ON d.id = lib_sections_fts.doc_id
         WHERE ${where.join(' AND ')} GROUP BY lib_sections_fts.doc_id ORDER BY hits DESC LIMIT 2000`,
      ).all(...args) as any[]
      return rows
        .filter((r) => canReadRow(r, actor) && (!inRoom || inRoom(r)))
        .map((r) => ({ doc: String(r.doc), hits: Number(r.hits) }))
    }
    const and = buildFtsQuery(query ?? '', 'and', true)
    if (!and) return []
    const first = run(and)
    if (first.length || !/\s/.test((query ?? '').trim())) return first
    const or = buildFtsQuery(query ?? '', 'or', true)
    return or && or !== and ? run(or) : first
  }

  /** Sortes: a book opened at random. A passage of prose from something a person wrote, never a session or a page of settings. */
  function sortes(wing?: string, actor?: Actor): { doc: LibBook; section: string; heading: number; text: string } | undefined {
    const rows = core.db.prepare(
      `SELECT s.doc_id, s.ord, s.heading_path, s.text,
              d.source, d.scope, d.path, d.shelf, d.hit_source, d.owner, d.shared_json,
              (SELECT level FROM lib_sections z WHERE z.doc_id = s.doc_id AND z.ord = 0) AS first_level
       FROM lib_sections s JOIN lib_docs d ON d.id = s.doc_id
       WHERE d.source != 'transcript' AND coalesce(d.hit_source, '') != 'artifact' AND coalesce(d.format, 'markdown') IN ('markdown', 'rst', 'text')
         AND length(s.text) BETWEEN 140 AND 2400
       ORDER BY random() LIMIT 120`,
    ).all() as any[]
    const n = names(actor)
    for (const r of rows) {
      if (!canReadRow(r, actor)) continue
      // Prose, not a table, a list of routes or a block of code.
      const paras = String(r.text).split(/\n\s*\n/).map((p) => p.trim())
        .filter((p) => p.length >= 90 && !/^(\||```|~~~|#|<|[-*+]\s|\d+[.)]\s|>|\s{4})/.test(p) && !p.includes('\n|') && (p.match(/[\p{L}\s]/gu)?.length ?? 0) / p.length > 0.78)
      if (!paras.length) continue
      const b = book(r.doc_id, actor)
      if (!b) continue
      if (wing && placeRow({ ...b, updated_at: b.updatedAt, shelf: b.vendor, hit_source: b.kind, owner: b.owner }, n).wing !== wing) continue
      const para = paras[Math.floor(Math.random() * paras.length)].replace(/\s*\n\s*/g, ' ')
      const text = para.length > 520 ? para.slice(0, 520).replace(/[^.!?]*$/, '').trim() || para.slice(0, 518).replace(/\s+\S*$/, '') + '…' : para
      return { doc: b, section: r.heading_path, heading: Number(r.ord) - (Number(r.first_level) === 0 ? 1 : 0), text }
    }
    return undefined
  }

  function ribbons(user: string, actor?: Actor): { doc: LibBook; heading?: string; at: string }[] {
    const rows = core.db.prepare('SELECT doc_id, heading, at FROM lib_ribbons WHERE user = ? ORDER BY at DESC').all(user) as any[]
    const out: { doc: LibBook; heading?: string; at: string }[] = []
    for (const r of rows) { const b = book(r.doc_id, actor); if (b) out.push({ doc: b, ...(r.heading ? { heading: String(r.heading) } : {}), at: r.at }) }
    return out
  }
  function tieRibbon(user: string, id: string, heading?: string, actor?: Actor): { doc: LibBook; heading?: string; at: string; moved: boolean } {
    const b = book(id, actor)
    if (!b) throw new ToolError(`Document not found: ${id}`, 404)
    const had = core.db.prepare('SELECT 1 FROM lib_ribbons WHERE user = ? AND doc_id = ?').get(user, id)
    const at = new Date().toISOString()
    const h = heading && heading.trim() ? heading.trim().slice(0, 300) : null
    core.db.prepare('INSERT OR REPLACE INTO lib_ribbons (user, doc_id, heading, at) VALUES (?, ?, ?, ?)').run(user, id, h, at)
    return { doc: b, ...(h ? { heading: h } : {}), at, moved: !!had }
  }
  function untieRibbon(user: string, id: string, actor?: Actor): { title?: string; removed: boolean } {
    const res = core.db.prepare('DELETE FROM lib_ribbons WHERE user = ? AND doc_id = ?').run(user, id)
    return { title: book(id, actor)?.title, removed: Number(res.changes) > 0 }
  }

  function runFtsQuery(ftsQuery: string, limit: number, scope?: string, doc?: string, actor?: Actor, rooms?: Rooms): ScriptoriumSearchHit[] {
    const inRoom = roomFilter(rooms, actor)
    const where: string[] = ['lib_sections_fts MATCH ?']
    const args: any[] = [ftsQuery]
    if (doc) {
      where.push('d.id = ?')
      args.push(doc)
    }
    if (scope) {
      where.push('(d.source = ? OR d.scope = ? OR d.shelf = ? OR d.hit_source = ? OR d.system = ?)')
      args.push(scope, scope, scope, scope, scope)
    }
    const eff = actor ?? SYSTEM
    const sqlLimit = (inRoom ? 4 : 1) * (isHubAdminActor(eff) ? Math.max(limit * 3, 40) : Math.max(limit * 15, 240))
    args.push(sqlLimit)
    const sql = `SELECT
                   d.id, d.source, d.scope, d.path, d.title, d.version, d.updated_at, d.stale,
                   d.shelf, d.hit_source, d.owner, d.shared_json, d.system, d.keeper, d.record,
                   s.heading_path AS section, s.ord AS ord,
                   (SELECT level FROM lib_sections z WHERE z.doc_id = d.id AND z.ord = 0) AS first_level,
                   snippet(lib_sections_fts, -1, '<mark>', '</mark>', '…', 24) AS snippet,
                   bm25(lib_sections_fts) AS rank
                 FROM lib_sections_fts
                 JOIN lib_sections s ON s.id = lib_sections_fts.rowid
                 JOIN lib_docs d ON d.id = s.doc_id
                 WHERE ${where.join(' AND ')}
                 ORDER BY rank ASC
                 LIMIT ?`
    const rows = core.db.prepare(sql).all(...args) as any[]
    const n = names(actor)
    const out: ScriptoriumSearchHit[] = []
    for (const r of rows) {
      const acc = docAccess(r, actor)
      if (!acc) continue
      if (inRoom && !inRoom(r)) continue
      out.push({
        doc: rowToDoc(r, actor ? acc : undefined),
        section: r.section,
        snippet: r.snippet,
        score: Math.abs(Number(r.rank ?? 0)),
        heading: Number(r.ord) - (Number(r.first_level) === 0 ? 1 : 0),
        where: ((at) => (at.wingTitle === at.shelfTitle ? at.wingTitle : `${at.wingTitle} · ${at.shelfTitle}`))(placeRow(r, n)),
        ...(r.shelf ? { shelf: String(r.shelf) } : {}),
        ...(r.shelf && r.version ? { version: String(r.version) } : {}),
        ...(r.hit_source ? { source: String(r.hit_source) } : {}),
      })
      if (out.length >= limit) break
    }
    return out
  }

  function search(
    query: string,
    opts: { scope?: string; limit?: number; mode?: 'and' | 'or'; /** the last word may still be being typed */ prefix?: boolean; /** only inside this document */ doc?: string; /** front rooms, back rooms, or the whole hall */ rooms?: Rooms } = {},
    actor?: Actor,
  ): ScriptoriumSearchHit[] {
    const requestedMode = opts.mode ?? 'and'
    const ftsQuery = buildFtsQuery(query ?? '', requestedMode, opts.prefix)
    if (!ftsQuery) return []
    const limit = Math.min(Math.max(Number(opts.limit) || 10, 1), 80)
    const primary = runFtsQuery(ftsQuery, limit, opts.scope, opts.doc, actor, opts.rooms)
    if (requestedMode === 'and' && primary.length === 0 && /\s/.test((query ?? '').trim())) {
      const orQuery = buildFtsQuery(query ?? '', 'or', opts.prefix)
      if (orQuery && orQuery !== ftsQuery) {
        return runFtsQuery(orQuery, limit, opts.scope, opts.doc, actor, opts.rooms)
      }
    }
    return primary
  }

  function readSection(docId: string, section?: string, actor?: Actor): { doc: LibDoc; section: string; text: string } {
    const detail = getDoc(docId, actor)
    if (!detail) throw new ToolError(`Document not found: ${docId}`, 404)
    const { body, outline: _o, ...doc } = detail
    if (!section || !section.trim()) {
      return { doc, section: detail.title, text: body.slice(0, 12000) }
    }
    const target = section.trim().toLowerCase()
    const rows = core.db.prepare(
      'SELECT heading_path, text FROM lib_sections WHERE doc_id = ? ORDER BY ord ASC',
    ).all(docId) as any[]
    const exact = rows.find((r) => String(r.heading_path).toLowerCase() === target)
    if (exact) return { doc, section: exact.heading_path, text: exact.text }
    const partial = rows.find((r) => String(r.heading_path).toLowerCase().includes(target))
    if (partial) return { doc, section: partial.heading_path, text: partial.text }
    throw new ToolError(`Section not found in ${docId}: ${section}`, 404)
  }

  function whereis(component: string, actor?: Actor): LibDoc[] {
    const q = (component ?? '').trim()
    if (!q) return []
    const like = `%${q.toLowerCase()}%`
    const directRows = core.db.prepare(
      `SELECT ${DOC_COLS}
       FROM lib_docs
       WHERE lower(scope) LIKE ? OR lower(title) LIKE ? OR lower(path) LIKE ?
       ORDER BY
         CASE WHEN source = 'transcript' THEN 2 WHEN record = 1 THEN 1 ELSE 0 END,
         CASE source WHEN 'component' THEN 0 WHEN 'config' THEN 1 WHEN 'product' THEN 2 WHEN 'project' THEN 3 WHEN 'file' THEN 4 ELSE 5 END,
         updated_at DESC
       LIMIT 60`,
    ).all(like, like, like) as any[]
    const direct: LibDoc[] = []
    for (const r of directRows) {
      const acc = docAccess(r, actor)
      if (!acc) continue
      direct.push(rowToDoc(r, actor ? acc : undefined))
      if (direct.length >= 15) break
    }

    const seen = new Set(direct.map((d) => d.id))
    const hits = search(q, { limit: 10 }, actor)
    for (const h of hits) {
      if (!seen.has(h.doc.id)) {
        seen.add(h.doc.id)
        direct.push(h.doc)
      }
    }
    // Living documents first, then records, then sessions.
    const rank = (d: LibDoc) => (d.source === 'transcript' ? 2 : d.record ? 1 : 0)
    return direct.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i).map(({ d }) => d).slice(0, 15)
  }

  // ── Personal & Shared Library Files ─────────────────────────────────────────
  const MAX_USER_FILE_BYTES = 4 * 1024 * 1024

  function sanitizeUserRelPath(filename: string | undefined, title: string | undefined, folder?: string): string {
    const rawName = (filename ?? '').trim().split(/[\\/]/).pop() ?? ''
    let ext = extname(rawName).toLowerCase()
    if (!ext || !USER_FILE_EXTS.has(ext)) {
      if (ext && !USER_FILE_EXTS.has(ext)) {
        throw new ToolError('Library files may be Markdown (.md), reStructuredText (.rst), or plain text (.txt).', 400)
      }
      ext = '.md'
    }
    const baseStem = slugify(rawName ? basename(rawName, extname(rawName)) : (title || 'document')).slice(0, 48) || 'document'
    const cleanFolder = (folder ?? '').trim().replace(/^\/+|\/+$/g, '')
    if (cleanFolder) {
      const folderSlug = slugify(cleanFolder).slice(0, 32)
      if (folderSlug) return `${folderSlug}/${baseStem}${ext}`
    }
    return `${baseStem}${ext}`
  }

  function validateSharesInput(input: unknown, ownerUsername: string): NoteShare[] {
    if (!Array.isArray(input)) throw new ToolError('people is a list of { with, can }.', 400)
    const p = people()
    const next: NoteShare[] = []
    for (const raw of input) {
      const who = p.byName.get(String((raw as any)?.with ?? '').trim().toLowerCase())
      if (!who) throw new ToolError(`Nobody here is called "${String((raw as any)?.with ?? '').slice(0, 40)}".`, 400)
      if (who.username.toLowerCase() === ownerUsername.toLowerCase()) continue
      if (next.some((s) => s.with === who.username)) continue
      next.push({ with: who.username, can: (raw as any)?.can === 'edit' && who.role !== 'viewer' ? 'edit' : 'view' })
    }
    return next
  }

  function saveUserFile(
    input: { title?: string; filename?: string; folder?: string; content?: string; shared?: unknown },
    actor: Actor,
  ): LibDocOpen {
    const ownerUsername = (voiceUserOf(actor) ?? (actor.kind === 'you' ? actor.id : '')).trim().toLowerCase()
    if (!ownerUsername || (actor.kind === 'you' && actor.role === 'viewer')) {
      throw new ToolError('Only signed-in writers may add files to their library shelf.', 403)
    }
    if (typeof input.content !== 'string' || !input.content.trim()) {
      throw new ToolError('content is required.', 400)
    }
    if (Buffer.byteLength(input.content, 'utf8') > MAX_USER_FILE_BYTES) {
      throw new ToolError('A library text file may be at most 4 MB.', 413)
    }
    const uDir = userDirOf(ownerUsername)
    mkdirSync(uDir, { recursive: true })
    let rel = sanitizeUserRelPath(input.filename, input.title, input.folder)
    let dest = resolve(uDir, rel)
    if (!dest.startsWith(uDir + sep)) throw new ToolError('Invalid file path.', 400)
    // Allocate a unique name if creating a new file without overwriting an existing one.
    if (existsSync(dest)) {
      const ext = extname(rel)
      const prefix = rel.slice(0, -ext.length)
      let n = 2
      while (existsSync(resolve(uDir, `${prefix}-${n}${ext}`))) n++
      rel = `${prefix}-${n}${ext}`
      dest = resolve(uDir, rel)
    }
    mkdirSync(dirname(dest), { recursive: true })
    let textToWrite = input.content
    if ((rel.endsWith('.md') || rel.endsWith('.markdown')) && input.title?.trim() && !/^---\r?\n/.test(textToWrite) && !/^#\s+/m.test(textToWrite)) {
      textToWrite = `# ${input.title.trim()}\n\n${textToWrite}`
    }
    writeFileSync(dest, textToWrite, 'utf8')

    if (input.shared !== undefined) {
      const shares = validateSharesInput(input.shared, ownerUsername)
      const map = readUserSharesMap(uDir)
      if (shares.length) map[rel] = shares
      else delete map[rel]
      writeUserSharesMap(uDir, map)
    }

    reindex()
    const docId = makeDocId('file', ownerUsername, rel)
    const opened = open(docId, actor)
    if (!opened) throw new ToolError('Could not open newly saved library file.', 500)
    return opened
  }

  function updateUserFile(id: string, input: { content?: string }, actor: Actor): LibDocOpen {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS}, full_path, root_dir FROM lib_docs WHERE id = ?`).get(id)
    const acc = r ? docAccess(r, actor) : undefined
    if (!r || !acc) throw new ToolError(`Document not found: ${id}`, 404)
    if (r.source !== 'file' || !r.full_path) throw new ToolError('Only files on a personal shelf can be edited here.', 400)
    if (!atLeast(acc, 'edit')) throw new ToolError('This file was shared with you to read, not to change.', 403)
    if (typeof input.content !== 'string' || !input.content.trim()) throw new ToolError('content is required.', 400)
    if (Buffer.byteLength(input.content, 'utf8') > MAX_USER_FILE_BYTES) throw new ToolError('A library text file may be at most 4 MB.', 413)
    writeFileSync(r.full_path, input.content, 'utf8')
    reindex()
    const opened = open(id, actor)
    if (!opened) throw new ToolError(`Document not found: ${id}`, 404)
    return opened
  }

  function deleteUserFile(id: string, actor: Actor): { id: string; title: string; audience: string[] } {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS}, full_path, root_dir FROM lib_docs WHERE id = ?`).get(id)
    const acc = r ? docAccess(r, actor) : undefined
    if (!r || !acc) throw new ToolError(`Document not found: ${id}`, 404)
    if (r.source !== 'file' || !r.full_path) throw new ToolError('Only files on your personal shelf can be deleted here.', 400)
    if (!atLeast(acc, 'owner')) throw new ToolError('Only the person whose file this is may delete it.', 403)
    const audience = docAudience(r)
    try { if (existsSync(r.full_path)) unlinkSync(r.full_path) } catch { /* gone */ }
    if (r.root_dir) {
      const map = readUserSharesMap(r.root_dir)
      if (map[r.path]) {
        delete map[r.path]
        writeUserSharesMap(r.root_dir, map)
      }
    }
    core.db.prepare('DELETE FROM lib_marginalia WHERE doc_id = ?').run(id)
    core.db.prepare('DELETE FROM lib_ribbons WHERE doc_id = ?').run(id)
    removeDoc(id)
    return { id, title: String(r.title), audience }
  }

  function shareUserFile(id: string, peopleInput: unknown, actor: Actor): { doc: LibDocOpen; added: NoteShare[]; removed: string[]; audience: string[] } {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS}, full_path, root_dir FROM lib_docs WHERE id = ?`).get(id)
    const acc = r ? docAccess(r, actor) : undefined
    if (!r || !acc) throw new ToolError(`Document not found: ${id}`, 404)
    if (r.source !== 'file' || !r.root_dir) throw new ToolError('Share notes in Orison and pages in Epiphany; shelf sharing is for your uploaded files.', 400)
    if (!atLeast(acc, 'owner')) throw new ToolError('Only the person whose file this is may share it.', 403)
    const ownerUsername = String(r.owner ?? actor.id)
    const next = validateSharesInput(peopleInput, ownerUsername)
    const before = parseSharedJson(r.shared_json)
    const beforeMap = new Map(before.map((s) => [s.with.toLowerCase(), s.can]))
    const beforeAud = docAudience(r)

    const map = readUserSharesMap(r.root_dir)
    if (next.length) map[r.path] = next
    else delete map[r.path]
    writeUserSharesMap(r.root_dir, map)
    core.db.prepare('UPDATE lib_docs SET shared_json = ? WHERE id = ?').run(next.length ? JSON.stringify(next) : null, id)

    const updatedRow = core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE id = ?`).get(id)
    const audience = [...new Set([...beforeAud, ...(updatedRow ? docAudience(updatedRow) : [])])]
    const added = next.filter((s) => beforeMap.get(s.with.toLowerCase()) !== s.can)
    const removed = [...beforeMap.keys()].filter((who) => !next.some((s) => s.with.toLowerCase() === who))
    const opened = open(id, actor)!
    return { doc: opened, added, removed, audience }
  }

  function leaveUserFile(id: string, actor: Actor): { title: string; audience: string[] } {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS}, root_dir FROM lib_docs WHERE id = ?`).get(id)
    const acc = r ? docAccess(r, actor) : undefined
    if (!r || !acc) throw new ToolError(`Document not found: ${id}`, 404)
    if (r.source !== 'file' || !r.root_dir) throw new ToolError('Only shared shelf files can be left here.', 400)
    const current = parseSharedJson(r.shared_json)
    const me = actor.id.toLowerCase()
    if (!current.some((s) => s.with.toLowerCase() === me)) {
      throw new ToolError('This file is yours; delete it or stop sharing it instead.', 400)
    }
    const audience = docAudience(r)
    const rest = current.filter((s) => s.with.toLowerCase() !== me)
    const map = readUserSharesMap(r.root_dir)
    if (rest.length) map[r.path] = rest
    else delete map[r.path]
    writeUserSharesMap(r.root_dir, map)
    core.db.prepare('UPDATE lib_docs SET shared_json = ? WHERE id = ?').run(rest.length ? JSON.stringify(rest) : null, id)
    return { title: String(r.title), audience }
  }

  // ── Marginalia (margin notes on any readable book) ──────────────────────────
  function rowToMarginalia(r: any): Marginalia {
    return {
      id: String(r.id),
      docId: String(r.doc_id),
      author: String(r.author),
      authorName: String(r.author_name),
      ...(r.heading ? { heading: String(r.heading) } : {}),
      ...(r.quote ? { quote: String(r.quote) } : {}),
      body: String(r.body),
      createdAt: String(r.created_at),
    }
  }

  function listMarginalia(docId: string, actor: Actor): Marginalia[] {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE id = ?`).get(docId)
    if (!r || !canReadRow(r, actor)) throw new ToolError(`Document not found: ${docId}`, 404)
    const rows = core.db.prepare('SELECT * FROM lib_marginalia WHERE doc_id = ? ORDER BY created_at ASC').all(docId) as any[]
    return rows.map(rowToMarginalia)
  }

  function addMarginalia(
    docId: string,
    input: { heading?: string; quote?: string; body?: string },
    actor: Actor,
  ): { item: Marginalia; docTitle: string; audience: string[] } {
    if (actor.kind !== 'you' || actor.role === 'viewer') {
      throw new ToolError('Only signed-in readers may write marginalia.', 403)
    }
    const r: any = core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE id = ?`).get(docId)
    if (!r || !canReadRow(r, actor)) throw new ToolError(`Document not found: ${docId}`, 404)
    const body = typeof input.body === 'string' ? input.body.trim().slice(0, 2000) : ''
    if (!body) throw new ToolError('Write a margin note first.', 400)
    const heading = typeof input.heading === 'string' && input.heading.trim() ? input.heading.trim().slice(0, 240) : null
    const quote = typeof input.quote === 'string' && input.quote.trim() ? input.quote.trim().slice(0, 500) : null
    const id = core.uid('mrg')
    const createdAt = core.now()
    const authorName = actor.name ?? core.sigil.users.byUsername?.(actor.id)?.name ?? actor.id
    core.db.prepare(
      `INSERT INTO lib_marginalia (id, doc_id, author, author_name, heading, quote, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, docId, actor.id, authorName, heading, quote, body, createdAt)
    return {
      item: rowToMarginalia({ id, doc_id: docId, author: actor.id, author_name: authorName, heading, quote, body, created_at: createdAt }),
      docTitle: String(r.title),
      audience: docAudience(r),
    }
  }

  function removeMarginalia(docId: string, mid: string, actor: Actor): { docTitle: string; audience: string[] } {
    if (actor.kind !== 'you' || actor.role === 'viewer') {
      throw new ToolError('Sign in to remove marginalia.', 403)
    }
    const r: any = core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE id = ?`).get(docId)
    const acc = r ? docAccess(r, actor) : undefined
    if (!r || !acc) throw new ToolError(`Document not found: ${docId}`, 404)
    const m: any = core.db.prepare('SELECT * FROM lib_marginalia WHERE id = ? AND doc_id = ?').get(mid, docId)
    if (!m) throw new ToolError('Margin note not found.', 404)
    if (String(m.author).toLowerCase() !== actor.id.toLowerCase() && acc !== 'owner') {
      throw new ToolError('Only the author or document owner may remove this margin note.', 403)
    }
    core.db.prepare('DELETE FROM lib_marginalia WHERE id = ?').run(mid)
    return { docTitle: String(r.title), audience: docAudience(r) }
  }

  function canRead(docId: string, actor?: Actor): boolean {
    const r: any = core.db.prepare(`SELECT ${DOC_COLS} FROM lib_docs WHERE id = ?`).get(docId)
    return r ? canReadRow(r, actor) : false
  }

  return {
    /** The systems service plugs in here once it is up; until then the Stacks have no cards and default prefs. */
    attachSystems(h: SystemsHook) { hook = h },
    systemTitles,
    reindex,
    listDocs,
    getDoc,
    search,
    readSection,
    whereis,
    stacks,
    book,
    open,
    asset,
    match,
    sortes,
    ribbons,
    tieRibbon,
    untieRibbon,
    canRead,
    saveUserFile,
    updateUserFile,
    deleteUserFile,
    shareUserFile,
    leaveUserFile,
    listMarginalia,
    addMarginalia,
    removeMarginalia,
  }
}

export type ScriptoriumIndexer = ReturnType<typeof createIndexer>
