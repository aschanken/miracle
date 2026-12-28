import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import type { Actor, Note, NoteAccess, NoteDetail, NotePerson, NoteShare, NoteSummary, NotesMeta, NoteVersion, Petition, TrashedNote } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { deriveTitle, makeExcerpt, parseFrontmatter, serializeFrontmatter, slugify } from './frontmatter.ts'
import { conflictWhole, mergeThreeWay } from './merge.ts'
import { accessOf, atLeast, audienceOf, ownerOf, peopleFrom, sharesOf, voiceUserOf, type People } from './sharing.ts'
import {
  applyRulesToConfig,
  BUILTIN_ACTIONS,
  buildCardForNote,
  extractRules,
  htmlToReadableMarkdown,
  isExternalNote,
  mentionToAct,
  normalizeStoredMentions,
  parseCategoriesConfig,
  parseMentions,
  renderOutputHtml,
  resolveIdleRule,
  resolveSendRule,
  serializeCategoriesConfig,
  VALID_OUTPUTS,
  validateRulesInput,
  type CardActSpec,
  type CategoriesConfig,
  type NoteActInput,
  type NoteActionInfo,
  type NoteCategory,
  type NoteRules,
  type OutputMode,
  type PluginNoteAction,
  type RoutedNote,
  type RuleActionDo,
} from './routing.ts'
import { talentOn } from '../talent/enabled.ts'

export type { NoteCategory, NoteRules, NoteActionInfo, PluginNoteAction, RoutedNote, OutputMode }

const ROUTER_ACTOR: Actor = { kind: 'system', id: 'orison:routing', name: 'Note routing' }
const DEFAULT_WORKER_IDS = ['hermes', 'pi', 'claude', 'agy', 'grok', 'talent', 'mock']

let activeCleanup: (() => void) | null = null

const DEFAULT_CATEGORIES: NoteCategory[] = [
  { id: 'inbox', label: 'Inbox', idleMinutes: 60, actions: ['send', 'archive'] },
  { id: 'daily', label: 'Daily', actions: ['send'] },
  { id: 'task', label: 'Task', idleMinutes: 120, actions: ['send', 'done'] },
  { id: 'reference', label: 'Reference', actions: ['reindex'] },
  { id: 'idea', label: 'Idea', actions: ['send', 'plan'] },
  { id: 'research', label: 'Research', actions: ['send'] },
]

const VALID_OUTCOME_KINDS = new Set(['errand', 'reply', 'plan', 'artifact'])
const SAVED_DEBOUNCE_MS = 60_000
const VERSION_HASH_RE = /^[a-f0-9]{8,64}$/i
const MAX_VERSION_FILES = 50

export class NoteConflictError extends ToolError {
  constructor(public readonly current: Note) {
    super('This note changed since you opened it.', 409)
  }
}

function computeVersion(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12)
}

function parseIfMatch(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '*') return undefined
  const clean = trimmed.replace(/^W\//i, '').replace(/^"|"$/g, '').trim()
  return clean || undefined
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function parseOutcome(v: unknown): Note['outcome'] {
  if (!isPlainObject(v)) return undefined
  if (typeof v.kind !== 'string' || !VALID_OUTCOME_KINDS.has(v.kind)) return undefined
  if (typeof v.label !== 'string') return undefined
  return {
    kind: v.kind as NonNullable<Note['outcome']>['kind'],
    id: typeof v.id === 'string' ? v.id : undefined,
    label: v.label,
  }
}

function normalizeId(raw: string): string {
  let id = raw.trim().replace(/^\/+|\/+$/g, '')
  if (id.endsWith('.md')) id = id.slice(0, -3)
  if (!id || id.includes('\0') || id.includes('\\')) {
    throw new ToolError('Invalid note id', 400)
  }
  const parts = id.split('/')
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.startsWith('.')) {
      throw new ToolError('Invalid note id', 400)
    }
  }
  return parts.join('/')
}

function atomicWrite(filePath: string, content: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.tmp-${basename(filePath)}-${process.pid}-${randomBytes(4).toString('hex')}`)
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, filePath)
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw err
  }
}

/** The hub's local calendar date (YYYY-MM-DD). Not UTC: an evening in the
 *  Americas must still be today's note, not tomorrow's. */
export function todayStamp(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function register(core: Core): void {
  activeCleanup?.()
  activeCleanup = null
  const cleanups: (() => void)[] = []

  core.migrate(
    'orison.001',
    `CREATE TABLE orison_cards (
       petition_id TEXT PRIMARY KEY,
       note_id TEXT NOT NULL,
       acts_json TEXT NOT NULL,
       created_at TEXT NOT NULL
     );
     CREATE TABLE orison_pending_outputs (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       kind TEXT NOT NULL,
       target TEXT NOT NULL,
       note_id TEXT NOT NULL,
       output TEXT NOT NULL,
       actor_json TEXT NOT NULL,
       created_at TEXT NOT NULL
     );
     CREATE INDEX orison_pending_outputs_lookup ON orison_pending_outputs (kind, target, id);`,
  )
  core.migrate(
    'orison.002',
    `CREATE TABLE orison_files (
       name TEXT PRIMARY KEY,
       owner TEXT NOT NULL,
       created_at TEXT NOT NULL
     );`,
  )

  const notesDir = resolve(core.config.dataDir, 'notes')
  mkdirSync(notesDir, { recursive: true })

  const categoriesFile = join(notesDir, '.categories.yaml')
  const cache = new Map<string, { mtimeMs: number; size: number; ino: number; note: Note }>()
  const lastSavedLog = new Map<string, number>()
  const saveListeners = new Set<(note: Note, actor: Actor) => void>()
  function emitSaved(note: Note, actor: Actor): void {
    for (const fn of saveListeners) {
      try { fn(note, actor) } catch (err) { console.error('[orison] save listener failed', note.id, err) }
    }
  }
  // ── Whose note it is ───────────────────────────────────────────────────────
  let peopleCache: { at: number; people: People } | undefined
  function people(): People {
    if (peopleCache && Date.now() - peopleCache.at < 2000) return peopleCache.people
    const p = peopleFrom(core.sigil.users.list(), core.config.dev ? core.config.owner : undefined)
    peopleCache = { at: Date.now(), people: p }
    return p
  }
  // Who has an account decides who sees what, so a change to the accounts is felt at once.
  cleanups.push(core.scroll.on('user.*', () => { peopleCache = undefined }))
  const access = (note: Note, actor: Actor | undefined): NoteAccess | undefined => accessOf(note, actor, people())
  /** What goes back to whoever asked: the note, and what they may do with it. */
  const seen = <T extends { owner?: string; shared?: NoteShare[] }>(note: T, actor: Actor): T & { access?: NoteAccess } => {
    const a = accessOf(note, actor, people())
    return a ? { ...note, access: a } : note
  }
  /** The note, if this actor may do that much with it. Someone else's private note does not exist as far as you can tell. */
  function need(rawId: string, actor: Actor, level: NoteAccess): Note {
    const id = normalizeId(rawId)
    const note = getNote(id)
    const a = note ? access(note, actor) : undefined
    if (!note || !a) throw new ToolError(`Note not found: ${rawId}`, 404)
    if (!atLeast(a, level)) {
      throw new ToolError(level === 'owner' ? 'Only the person whose note this is may do that.' : 'This note was shared with you to read, not to change.', 403)
    }
    return note
  }
  /** Each person has a daily note of their own; the hub's owners keep the one there always was. */
  function dailyId(actor: Actor | undefined): string {
    const vUser = voiceUserOf(actor)
    if (vUser) return `daily/${vUser.toLowerCase()}/${todayStamp()}`
    const personal = actor?.kind === 'you' && (actor.role ?? 'owner') !== 'owner'
    return personal ? `daily/${actor!.id.toLowerCase()}/${todayStamp()}` : `daily/${todayStamp()}`
  }
  const stampOwner = (fm: Record<string, unknown>, actor: Actor | undefined) => {
    const vUser = voiceUserOf(actor)
    if (vUser) fm.owner = vUser
    else if (actor?.kind === 'you') fm.owner = actor.id
  }
  /** Ownership and sharing are never set by what a client or an agent puts in frontmatter. */
  const withoutOwnership = (fm: Record<string, unknown>) => { const { owner: _o, shared: _s, ...rest } = fm; return rest }

  const pluginActions = new Map<string, PluginNoteAction>()
  let cachedWorkerIds = new Set<string>(DEFAULT_WORKER_IDS.filter((id) => id !== 'talent' || talentOn(core)))

  async function refreshWorkerIds(): Promise<Set<string>> {
    const oph = core.services.ophanim
    if (oph?.workers) {
      try {
        const list = await Promise.resolve(oph.workers())
        if (Array.isArray(list)) {
          cachedWorkerIds = new Set(list.map((w: any) => String(w?.id ?? '').trim().toLowerCase()).filter(Boolean))
          return cachedWorkerIds
        }
      } catch { /* fall back to cached list */ }
    }
    return cachedWorkerIds
  }

  function currentWorkerIdsSync(): Set<string> {
    const oph = core.services.ophanim
    // Known at once, so a note can name an agent the moment it is added.
    if (oph?.workerIds) return (cachedWorkerIds = new Set<string>(oph.workerIds()))
    if (oph?.workers) {
      try {
        const res = oph.workers()
        if (Array.isArray(res)) {
          cachedWorkerIds = new Set(res.map((w: any) => String(w?.id ?? '').trim().toLowerCase()).filter(Boolean))
        } else if (res && typeof res.then === 'function') {
          void res.then((list: any) => {
            if (Array.isArray(list)) {
              cachedWorkerIds = new Set(list.map((w: any) => String(w?.id ?? '').trim().toLowerCase()).filter(Boolean))
            }
          }).catch(() => { /* ignore */ })
        }
      } catch { /* ignore */ }
    }
    return cachedWorkerIds
  }

  function ensureCategoriesFile(): void {
    if (!existsSync(categoriesFile)) {
      atomicWrite(categoriesFile, serializeCategoriesConfig({ categories: DEFAULT_CATEGORIES, kinds: {} }))
    }
  }
  ensureCategoriesFile()

  function readCategoriesConfig(): CategoriesConfig {
    ensureCategoriesFile()
    try {
      const raw = readFileSync(categoriesFile, 'utf8')
      return parseCategoriesConfig(raw, DEFAULT_CATEGORIES)
    } catch {
      return { categories: DEFAULT_CATEGORIES.map((c) => ({ ...c, actions: [...c.actions] })), kinds: {} }
    }
  }

  function readCategories(): NoteCategory[] {
    return readCategoriesConfig().categories
  }

  function getRules(): NoteRules {
    return extractRules(readCategoriesConfig())
  }

  function setRules(input: unknown, actor: Actor = SYSTEM): NoteRules {
    const validated = validateRulesInput(input)
    const nextCfg = applyRulesToConfig(readCategoriesConfig(), validated)
    atomicWrite(categoriesFile, serializeCategoriesConfig(nextCfg))
    const saved = extractRules(nextCfg)
    core.scroll.append({
      type: 'note.rules.updated',
      actor,
      summary: 'Updated note routing rules.',
      data: { categories: Object.keys(saved.categories), kinds: Object.keys(saved.kinds) },
    })
    return saved
  }

  function notePathFor(id: string): string {
    const clean = normalizeId(id)
    const full = resolve(notesDir, `${clean}.md`)
    if (!full.startsWith(notesDir + sep)) {
      throw new ToolError('Invalid note id', 400)
    }
    return full
  }

  function readNoteFile(id: string, fullPath: string): Note | undefined {
    let st
    try {
      st = statSync(fullPath)
    } catch {
      cache.delete(id)
      return undefined
    }
    if (!st.isFile()) return undefined
    const cached = cache.get(id)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.ino === st.ino) {
      return cached.note
    }
    const raw = readFileSync(fullPath, 'utf8')
    const version = computeVersion(raw)
    const { frontmatter, body } = parseFrontmatter(raw)
    const title = deriveTitle(frontmatter, body, id)
    const category = typeof frontmatter.category === 'string' && frontmatter.category.trim()
      ? frontmatter.category.trim()
      : undefined
    const sentAt = typeof frontmatter.sent_at === 'string' && frontmatter.sent_at.trim()
      ? frontmatter.sent_at.trim()
      : undefined
    const outcome = parseOutcome(frontmatter.outcome)

    // An explicit kind wins; older notes are read by their category. Anything unsorted is a thought.
    const KINDS = ['thought', 'note', 'topic', 'work']
    const kind = (KINDS.includes(String(frontmatter.kind)) ? frontmatter.kind
      : category === 'reference' || category === 'daily' ? 'note' : category === 'research' ? 'topic' : category === 'task' || sentAt ? 'work' : 'thought') as Note['kind']
    const g = isPlainObject(frontmatter.gather) ? frontmatter.gather : undefined
    const gather = g && typeof g.state === 'string' && typeof g.at === 'string'
      ? { state: g.state, when: g.when === 'quiet' ? 'quiet' : 'now', at: g.at, ...(typeof g.step === 'string' ? { step: g.step } : {}), ...(typeof g.artifact === 'string' ? { artifact: g.artifact } : {}) } as Note['gather']
      : undefined

    const fmTags = Array.isArray(frontmatter.tags) ? frontmatter.tags.map(String) : typeof frontmatter.tags === 'string' ? frontmatter.tags.split(/[,\s]+/) : []
    // #tags in the body count too, but not inside code, and not "#" headings or "#123" numbers.
    const inline = [...body.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').matchAll(/(?:^|[\s(])#([\p{L}][\p{L}\p{N}_/-]{1,40})/gu)].map((m) => m[1])
    const tags = [...new Set([...fmTags, ...inline].map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].sort()
    const str = (k: string) => (typeof frontmatter[k] === 'string' && (frontmatter[k] as string).trim() ? (frontmatter[k] as string).trim() : undefined)

    const owner = ownerOf(frontmatter)
    const shared = sharesOf(frontmatter)
    const note: Note = {
      ...(owner ? { owner } : {}),
      ...(shared.length ? { shared } : {}),
      id,
      title,
      kind,
      ...(gather ? { gather } : {}),
      tags,
      pinned: frontmatter.pinned === true,
      archived: frontmatter.archived === true,
      ...(str('notebook') ? { notebook: str('notebook') } : {}),
      ...(str('project') ? { project: str('project') } : {}),
      ...(str('remind_at') ? { remindAt: str('remind_at'), reminded: frontmatter.reminded === true } : {}),
      ...(category !== undefined ? { category } : {}),
      frontmatter,
      body,
      version,
      createdAt: typeof frontmatter.created === 'string' && Number.isFinite(Date.parse(frontmatter.created)) ? new Date(Date.parse(frontmatter.created)).toISOString() : (st.birthtimeMs > 0 ? st.birthtime : st.mtime).toISOString(),
      updatedAt: st.mtime.toISOString(),
      ...(sentAt !== undefined ? { sentAt } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
    }
    cache.set(id, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, note })
    return note
  }

  function getNote(rawId: string): Note | undefined {
    const id = normalizeId(rawId)
    return readNoteFile(id, notePathFor(id))
  }

  function walkNotes(dir: string, out: Note[]): void {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        walkNotes(full, out)
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const rel = relative(notesDir, full).split(sep).join('/')
        const id = rel.slice(0, -3)
        const note = readNoteFile(id, full)
        if (note) out.push(note)
      }
    }
  }

  /** Every note this actor may see. Without an actor: the hub's own view, which is what its agents work on. */
  function notesFor(actor: Actor = SYSTEM): Note[] {
    const every: Note[] = []
    walkNotes(notesDir, every)
    const p = people()
    return every.filter((n) => accessOf(n, actor, p))
  }

  /** A notebook's name may be a path ("House/Garden"): a note in the inner one is also in the outer one. */
  const inBook = (have: string | undefined, book: string) => !!have && (have === book || have.startsWith(book + '/'))
  const bookName = (v: unknown) => String(v ?? '').split('/').map((p) => p.trim()).filter(Boolean).join('/').slice(0, 60)

  function listNotes(opts: { category?: string; q?: string; limit?: number; kind?: string; tag?: string; notebook?: string; project?: string; archived?: boolean; pinned?: boolean; reminders?: boolean; shared?: boolean } = {}, actor: Actor = SYSTEM): NoteSummary[] {
    const all = notesFor(actor)
    const q = opts.q?.trim().toLowerCase()
    let filtered = all.filter((n) => n.archived === !!opts.archived)
    if (opts.category) filtered = filtered.filter((n) => n.category === opts.category)
    if (opts.kind) filtered = filtered.filter((n) => n.kind === opts.kind)
    if (opts.tag) filtered = filtered.filter((n) => n.tags.includes(opts.tag!.toLowerCase()))
    if (opts.notebook) filtered = filtered.filter((n) => inBook(n.notebook, opts.notebook!))
    if (opts.project) filtered = filtered.filter((n) => n.project === opts.project)
    if (opts.pinned) filtered = filtered.filter((n) => n.pinned)
    if (opts.reminders) filtered = filtered.filter((n) => n.remindAt)
    if (opts.shared) filtered = filtered.filter((n) => n.shared?.length)
    // Every word must appear somewhere in the note; the archive is searched too when you are searching.
    const words = q ? q.split(/\s+/).filter(Boolean) : []
    if (words.length) {
      filtered = (opts.archived === undefined ? all : filtered).filter((n) => {
        const hay = `${n.title}\n${n.body}\n${n.tags.join(' ')}\n${n.notebook ?? ''}\n${n.category ?? ''}`.toLowerCase()
        return words.every((w) => hay.includes(w))
      })
    }
    filtered.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    if (opts.limit && opts.limit > 0) filtered = filtered.slice(0, opts.limit)
    return filtered.map(({ body, frontmatter: _fm, ...rest }) => ({
      ...seen(rest, actor),
      excerpt: makeExcerpt(body, rest.title),
      ...(words.length ? { snippet: snippetFor(body, words) } : {}),
    }))
  }

  function writeNote(id: string, frontmatter: Record<string, unknown>, body: string): Note {
    const clean = normalizeId(id)
    const fullPath = notePathFor(clean)
    const before = readNoteFile(clean, fullPath)
    if (before) recordVersion(clean, before)
    const text = serializeFrontmatter(frontmatter, body)
    atomicWrite(fullPath, text)
    cache.delete(clean)
    const note = readNoteFile(clean, fullPath)
    if (!note) throw new ToolError('Failed to read written note', 500)
    recordVersion(clean, note)
    return note
  }

  function allocateId(category: string, titleHint: string): string {
    const date = todayStamp()
    return freeId(category === 'daily' ? `daily/${date}` : `inbox/${date}-${slugify(titleHint)}`)
  }
  function freeId(base: string): string {
    let candidate = base
    let n = 2
    while (existsSync(notePathFor(candidate))) {
      candidate = `${base}-${n++}`
    }
    return candidate
  }

  // A note two people have open should follow the other's typing, so a shared note says it was saved every few
  // seconds, and always once more after the last change. A note of one's own says so at most once a minute.
  const SHARED_DEBOUNCE_MS = 3000
  const trailingSaved = new Map<string, ReturnType<typeof setTimeout>>()
  function logSavedDebounced(note: Note, actor: Actor): void {
    const nowMs = Date.now()
    const prev = lastSavedLog.get(note.id)
    const shared = !!note.shared?.length
    const wait = shared ? SHARED_DEBOUNCE_MS : SAVED_DEBOUNCE_MS
    if (prev !== undefined && nowMs - prev < wait) {
      if (shared && !trailingSaved.has(note.id) && !process.env.NODE_TEST_CONTEXT) {
        const t = setTimeout(() => {
          trailingSaved.delete(note.id)
          const latest = getNote(note.id)
          if (latest) { lastSavedLog.delete(note.id); logSavedDebounced(latest, actor) }
        }, wait - (nowMs - prev) + 50)
        t.unref()
        trailingSaved.set(note.id, t)
      }
      return
    }
    lastSavedLog.set(note.id, nowMs)
    core.scroll.append({
      type: 'note.saved',
      actor,
      summary: `Saved note "${note.title}"`,
      data: { note: note.id, title: note.title, category: note.category },
    })
  }

  function createNote(
    input: { title?: string; body?: string; category?: string; frontmatter?: Record<string, unknown> },
    actor: Actor = SYSTEM,
  ): Note {
    if (input.body !== undefined && typeof input.body !== 'string') {
      throw new ToolError('body must be a string', 400)
    }
    const body = input.body ?? ''
    const category = typeof input.category === 'string' && input.category.trim()
      ? input.category.trim()
      : 'inbox'
    const fm: Record<string, unknown> = isPlainObject(input.frontmatter) ? withoutOwnership(input.frontmatter) : {}
    stampOwner(fm, actor)
    if (typeof input.title === 'string' && input.title.trim()) {
      fm.title = input.title.trim()
    }
    fm.category = category
    const parsedMentions = parseMentions(body, currentWorkerIdsSync())
    if (parsedMentions.length) fm.mentions = parsedMentions
    else if (!isPlainObject(input.frontmatter) || input.frontmatter.mentions === undefined) delete fm.mentions
    const titleHint = deriveTitle(fm, body, 'note')
    const id = category === 'daily' ? freeId(dailyId(actor)) : allocateId(category, titleHint)
    if (id === `daily/${todayStamp()}`) delete fm.owner // the hub's daily note is every owner's
    const note = writeNote(id, fm, body)
    core.scroll.append({
      type: 'note.created',
      actor,
      summary: `Created note "${note.title}"`,
      data: { note: note.id, title: note.title, category: note.category },
    })
    emitSaved(note, actor)
    return note
  }

  function updateNote(
    rawId: string,
    input: { body?: string; title?: string; category?: string; frontmatter?: Record<string, unknown>; kind?: string; tags?: string[]; addTags?: string[]; pinned?: boolean; archived?: boolean; notebook?: string; project?: string; remindAt?: string | null; baseVersion?: string },
    actor: Actor = SYSTEM,
  ): Note {
    const id = normalizeId(rawId)
    const existing = getNote(id)
    if (input.body !== undefined && typeof input.body !== 'string') {
      throw new ToolError('body must be a string', 400)
    }
    const baseVersion = typeof input.baseVersion === 'string' && input.baseVersion.trim()
      ? input.baseVersion.trim()
      : undefined
    // Optimistic lock: only refuse when baseVersion differs from stored AND the request changes body.
    // Frontmatter-only edits (pin, tags, kind, reminder, ...) never conflict and apply on the current body.
    if (
      existing &&
      baseVersion !== undefined &&
      existing.version !== baseVersion &&
      input.body !== undefined &&
      input.body !== existing.body
    ) {
      throw new NoteConflictError(existing)
    }
    const fm: Record<string, unknown> = existing ? { ...existing.frontmatter } : {}
    if (!existing) { stampOwner(fm, actor); fm.created = core.now() }
    if (isPlainObject(input.frontmatter)) {
      for (const [k, v] of Object.entries(withoutOwnership(input.frontmatter))) {
        if (v === undefined) continue
        if (v === null) delete fm[k]
        else fm[k] = v
      }
    }
    if (input.title !== undefined) {
      if (typeof input.title !== 'string') throw new ToolError('title must be a string', 400)
      if (input.title.trim()) fm.title = input.title.trim()
      else delete fm.title
    }
    if (input.category !== undefined) {
      if (typeof input.category !== 'string') throw new ToolError('category must be a string', 400)
      if (input.category.trim()) fm.category = input.category.trim()
      else delete fm.category
    }
    // What a note app sets with one tap. Each is plain frontmatter, so the file stays readable anywhere.
    const x = input as Record<string, unknown>
    if (x.kind !== undefined) {
      if (!['thought', 'note', 'topic', 'work'].includes(String(x.kind))) throw new ToolError('A note is a thought, a note, a topic or work.', 400)
      fm.kind = x.kind
      // The library indexes reference notes, so a Note is one; the other kinds stay out of it.
      fm.category = x.kind === 'note' ? 'reference' : x.kind === 'topic' ? 'research' : x.kind === 'work' ? 'task' : 'thought'
    }
    if (x.tags !== undefined) {
      if (!Array.isArray(x.tags)) throw new ToolError('tags is a list of words.', 400)
      const tags = [...new Set(x.tags.map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))]
      if (tags.length) fm.tags = tags; else delete fm.tags
    }
    if (x.addTags !== undefined) {
      if (!Array.isArray(x.addTags)) throw new ToolError('addTags is a list of words.', 400)
      const have = Array.isArray(fm.tags) ? fm.tags.map(String) : typeof fm.tags === 'string' ? fm.tags.split(/[,\s]+/) : []
      const tags = [...new Set([...have, ...x.addTags].map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))]
      if (tags.length) fm.tags = tags
    }
    for (const k of ['pinned', 'archived'] as const) if (x[k] !== undefined) { if (x[k] === true) fm[k] = true; else delete fm[k] }
    if (x.project !== undefined) { const pr = String(x.project ?? '').trim().slice(0, 80); if (pr) fm.project = pr; else delete fm.project }
    if (x.notebook !== undefined) { const nb = bookName(x.notebook); if (nb) fm.notebook = nb; else delete fm.notebook }
    if (x.remindAt !== undefined) {
      if (x.remindAt === null || x.remindAt === '') { delete fm.remind_at; delete fm.reminded }
      else { const t = Date.parse(String(x.remindAt)); if (!Number.isFinite(t)) throw new ToolError('That is not a time.', 400); fm.remind_at = new Date(t).toISOString(); delete fm.reminded }
    }
    const body = input.body !== undefined ? input.body : (existing?.body ?? '')
    const bodyChanged = existing !== undefined && input.body !== undefined && input.body !== existing.body
    const titleChanged = existing !== undefined && input.title !== undefined && input.title.trim() !== existing.title
    if (bodyChanged) snapshot(id, existing)
    // Editing the note resets its idle routing window so a new version may route once idle again.
    const explicitRoutedAt = isPlainObject(input.frontmatter) && input.frontmatter.routed_at !== undefined
    if ((bodyChanged || titleChanged) && !explicitRoutedAt) delete fm.routed_at
    if (input.body !== undefined || !existing) {
      const parsedMentions = parseMentions(body, currentWorkerIdsSync())
      if (parsedMentions.length) fm.mentions = parsedMentions
      else if (!isPlainObject(input.frontmatter) || input.frontmatter.mentions === undefined) delete fm.mentions
    }
    const note = writeNote(id, fm, body)
    logSavedDebounced(note, actor)
    emitSaved(note, actor)
    return note
  }

  function deleteNote(rawId: string, actor: Actor = SYSTEM): void {
    const id = normalizeId(rawId)
    const full = notePathFor(id)
    const existing = readNoteFile(id, full)
    if (!existing) throw new ToolError(`Note not found: ${id}`, 404)
    const trashBase = resolve(notesDir, '.trash', `${id}.md`)
    mkdirSync(dirname(trashBase), { recursive: true })
    const dest = existsSync(trashBase)
      ? join(dirname(trashBase), `${basename(trashBase, '.md')}.${Date.now()}.md`)
      : trashBase
    renameSync(full, dest)
    cache.delete(id)
    core.scroll.append({
      type: 'note.deleted',
      actor,
      summary: `Moved note "${existing.title}" to trash`,
      data: { note: id, title: existing.title },
    })
  }

  function sendNote(rawId: string, actor: Actor = SYSTEM): Note {
    const id = normalizeId(rawId)
    const existing = getNote(id)
    if (!existing) throw new ToolError(`Note not found: ${id}`, 404)
    const fm: Record<string, unknown> = { ...existing.frontmatter, sent_at: core.now() }
    const note = writeNote(id, fm, existing.body)
    const trust = isExternalNote(existing) ? 'external' : actor.kind
    core.scroll.append({
      type: 'note.sent',
      actor,
      summary: `Sent note "${note.title}"`,
      data: { note: note.id, title: note.title, category: note.category, trust },
    })
    return note
  }

  function setOutcome(rawId: string, outcome: Note['outcome'], actor: Actor = SYSTEM): Note {
    const id = normalizeId(rawId)
    const existing = getNote(id)
    if (!existing) throw new ToolError(`Note not found: ${id}`, 404)
    const fm: Record<string, unknown> = { ...existing.frontmatter }
    if (outcome) fm.outcome = outcome
    else delete fm.outcome
    const note = writeNote(id, fm, existing.body)
    core.scroll.append({
      type: 'note.outcome',
      actor,
      summary: outcome ? `Recorded outcome for "${note.title}": ${outcome.label}` : `Cleared outcome for "${note.title}"`,
      data: { note: note.id, outcome },
    })
    return note
  }

  function appendNote(rawId: string | undefined, text: string, actor: Actor = SYSTEM): Note {
    if (typeof text !== 'string' || !text.length) {
      throw new ToolError('text is required', 400)
    }
    const id = !rawId || rawId === 'daily' ? dailyId(actor) : normalizeId(rawId)
    const existing = getNote(id)
    const fm: Record<string, unknown> = existing
      ? { ...existing.frontmatter }
      : { category: id.startsWith('daily/') ? 'daily' : 'inbox' }
    if (!existing && id !== `daily/${todayStamp()}`) stampOwner(fm, actor)
    const prev = existing?.body ?? ''
    const nextBody = prev
      ? (prev.endsWith('\n') ? `${prev}${text}` : `${prev}\n${text}`)
      : text
    if (existing && nextBody !== existing.body) snapshot(id, existing)
    delete fm.routed_at
    const parsedMentions = parseMentions(nextBody, currentWorkerIdsSync())
    if (parsedMentions.length) fm.mentions = parsedMentions
    const note = writeNote(id, fm, nextBody)
    logSavedDebounced(note, actor)
    emitSaved(note, actor)
    return note
  }

  // Expose service for Voice, Scriptorium, and other modules.
  core.services.orison = {
    get: (id: string) => getNote(id),
    setOutcome: (id: string, outcome: Note['outcome']) => setOutcome(id, outcome),
    create: (input: { title?: string; body?: string; category?: string; frontmatter?: Record<string, unknown> }, actor?: Actor) =>
      createNote(input, actor),
    update: (id: string, input: { body?: string; title?: string; category?: string; frontmatter?: Record<string, unknown>; baseVersion?: string }, actor?: Actor) => updateNote(id, input, actor),
    // What other modules read is the hub's view: a member's own notes are not the Voice's, the Vigil's or the library's.
    all: (actor?: Actor) => notesFor(actor),
    /** Unfiltered notes on disk for internal indexing (Scriptorium, Gather queue), which enforce actor access per item. */
    every: () => { const every: Note[] = []; walkNotes(notesDir, every); return every },
    list: (opts?: { category?: string; q?: string; limit?: number; project?: string }, actor?: Actor) => listNotes(opts, actor),
    access: (id: string, actor?: Actor) => { const n = getNote(id); return n ? access(n, actor ?? SYSTEM) : undefined },
    audience: (id: string) => { const n = getNote(id); return n ? audienceOf(n, people()) : [] },
    visibleTo,
    /** Whether a line of the Scroll is this actor's to hear: a line about a note is for the people who can see that note. */
    hears: (e: { type: string; data?: Record<string, unknown> }, actor: Actor): boolean => {
      const note = e.data?.note
      if (typeof note !== 'string') return true
      const audience = e.data?.audience
      if (Array.isArray(audience) && actor.kind === 'you') return audience.some((a) => String(a).toLowerCase() === actor.id.toLowerCase())
      return visibleTo(note, actor, e.type.startsWith('note.'))
    },
    /** Throws unless this actor may do that much with the note. For routes in other modules that take a note id. */
    guard: (id: string, actor: Actor, level: NoteAccess = 'view') => need(id, actor, level),
    share: setShares,
    onSave: (fn: (note: Note, actor: Actor) => void) => { saveListeners.add(fn); return () => saveListeners.delete(fn) },
  }

  // ── What makes it a note app: search passages, history, trash, files, links, reminders ──────────────
  const esc = (t: string) => t.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!)
  function snippetFor(body: string, words: string[]): string {
    const low = body.toLowerCase()
    const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0), Number.POSITIVE_INFINITY)
    if (!Number.isFinite(at)) return ''
    const from = Math.max(0, at - 50)
    let out = esc(body.slice(from, at + 130).replace(/\s+/g, ' '))
    for (const w of words) out = out.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`)
    return (from > 0 ? '…' : '') + out + (at + 130 < body.length ? '…' : '')
  }

  const historyDir = (id: string) => resolve(notesDir, '.history', id)
  const lastSnapshot = new Map<string, number>()
  /** Keep the body for each stored version hash under .history/<id>/ so three-way merge can find the common base. */
  function recordVersion(id: string, note: Note): void {
    if (!note.version || !VERSION_HASH_RE.test(note.version)) return
    try {
      const dir = historyDir(id)
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `${note.version}.v`)
      if (existsSync(file)) return
      atomicWrite(file, note.body)
      const all = readdirSync(dir)
        .filter((f) => f.endsWith('.v'))
        .map((f) => ({ f, mtimeMs: statSync(join(dir, f)).mtimeMs }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const old of all.slice(MAX_VERSION_FILES)) {
        try { unlinkSync(join(dir, old.f)) } catch { /* ignore */ }
      }
    } catch (err) { console.error('[orison] could not record note version', id, err) }
  }
  function findVersionBody(id: string, version: string, current: Note): string | undefined {
    const v = version.trim().toLowerCase()
    if (!v) return undefined
    if (current.version && v === current.version.toLowerCase()) return current.body
    if (!VERSION_HASH_RE.test(v)) return undefined
    const dir = historyDir(id)
    const byVer = join(dir, `${v}.v`)
    if (existsSync(byVer)) return readFileSync(byVer, 'utf8')
    try {
      for (const f of readdirSync(dir).filter((name) => name.endsWith('.md'))) {
        const body = readFileSync(join(dir, f), 'utf8')
        if (computeVersion(body) === v || computeVersion(serializeFrontmatter(current.frontmatter, body)) === v) {
          return body
        }
      }
    } catch { /* ignore */ }
    return undefined
  }
  /** Keep what a note said before it changed: at most one copy every five minutes, the newest fifty. */
  function snapshot(id: string, before: Note): void {
    if (!before.body.trim() || Date.now() - (lastSnapshot.get(id) ?? 0) < 5 * 60_000) return
    lastSnapshot.set(id, Date.now())
    try {
      const dir = historyDir(id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`), before.body, 'utf8')
      const old = readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse().slice(50)
      for (const f of old) unlinkSync(join(dir, f))
    } catch (err) { console.error('[orison] could not keep a version', id, err) }
  }
  const versionTs = (file: string) => file.slice(0, -3).replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z')
  function versions(id: string): NoteVersion[] {
    try {
      return readdirSync(historyDir(id)).filter((f) => f.endsWith('.md')).sort().reverse()
        .map((f) => ({ ts: versionTs(f), words: readFileSync(join(historyDir(id), f), 'utf8').trim().split(/\s+/).filter(Boolean).length }))
    } catch { return [] }
  }

  const trashDir = resolve(notesDir, '.trash')
  /** A note in the trash is its owner's alone to see, bring back or destroy. */
  function trashed(actor?: Actor): (TrashedNote & { file: string })[] {
    const out: (TrashedNote & { file: string })[] = []
    const p = people()
    const walk = (dir: string) => {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const full = join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (e.name.endsWith('.md')) {
          const { frontmatter, body } = parseFrontmatter(readFileSync(full, 'utf8'))
          const id = relative(trashDir, full).split(sep).join('/').slice(0, -3)
          const title = deriveTitle(frontmatter, body, id)
          if (actor && accessOf({ owner: ownerOf(frontmatter) }, actor, p) !== 'owner') continue
          out.push({ id, title, deletedAt: statSync(full).mtime.toISOString(), excerpt: makeExcerpt(body, title), file: full })
        }
      }
    }
    walk(trashDir)
    return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  }
  function restore(rawId: string, actor: Actor): Note {
    const id = normalizeId(rawId)
    const from = resolve(trashDir, `${id}.md`)
    if (!from.startsWith(trashDir + sep) || !existsSync(from) || !trashed(actor).some((t) => t.id === id)) throw new ToolError('That note is not in the trash.', 404)
    // The original name without the timestamp a second deletion adds; a fresh name if something now lives there.
    let to = id.replace(/\.\d{13}$/, '')
    if (existsSync(notePathFor(to))) to = `${to}-restored-${Date.now().toString(36)}`
    mkdirSync(dirname(notePathFor(to)), { recursive: true })
    renameSync(from, notePathFor(to))
    const note = getNote(to)!
    core.scroll.append({ type: 'note.restored', actor, summary: `Took "${note.title}" back out of the trash`, data: { note: note.id } })
    return note
  }

  /** Whether an event about this note is this actor's to hear of. A note that is gone is judged by its copy in the trash. */
  function visibleTo(rawId: string, actor: Actor | undefined, aboutNotes = true): boolean {
    let id: string
    try { id = normalizeId(rawId) } catch { return !aboutNotes }
    const note = getNote(id)
    if (note) return !!access(note, actor)
    const file = resolve(trashDir, `${id}.md`)
    let owner: string | undefined
    if (file.startsWith(trashDir + sep) && existsSync(file)) {
      try { owner = ownerOf(parseFrontmatter(readFileSync(file, 'utf8')).frontmatter) } catch { /* unreadable: the hub's */ }
    } else if (!aboutNotes) return true
    return !!accessOf({ owner }, actor, people())
  }

  /** Who a person may share a note with: everyone else who has an account here. */
  function shareable(actor: Actor): NotePerson[] {
    return [...people().byName.values()].filter((u) => u.username.toLowerCase() !== actor.id.toLowerCase())
      .map((u) => ({ username: u.username, name: u.name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Set the whole list of people a note is shared with. Only its owner may. */
  function setShares(rawId: string, input: unknown, actor: Actor): Note {
    const note = need(rawId, actor, 'owner')
    if (!Array.isArray(input)) throw new ToolError('people is a list of { with, can }.', 400)
    const p = people()
    const next: NoteShare[] = []
    for (const raw of input) {
      const who = p.byName.get(String((raw as any)?.with ?? '').trim().toLowerCase())
      if (!who) throw new ToolError(`Nobody here is called "${String((raw as any)?.with ?? '').slice(0, 40)}".`, 400)
      if (note.owner && who.username.toLowerCase() === note.owner.toLowerCase()) continue
      if (next.some((s) => s.with === who.username)) continue
      // Someone who may only look at Miracle may only look at a note.
      next.push({ with: who.username, can: (raw as any)?.can === 'edit' && who.role !== 'viewer' ? 'edit' : 'view' })
    }
    const fm: Record<string, unknown> = { ...note.frontmatter }
    // A hub note that gets shared is from then on the note of the owner who shared it, so "leave" and "stop sharing" have someone to answer to.
    if (!note.owner && actor.kind === 'you') fm.owner = actor.id
    if (next.length) fm.shared = next; else delete fm.shared
    const before = new Map((note.shared ?? []).map((s) => [s.with.toLowerCase(), s.can]))
    const saved = writeNote(note.id, fm, note.body)
    const nameOf = (u: string) => p.byName.get(u.toLowerCase())?.name ?? u
    const audience = [...new Set([...audienceOf(note, p), ...audienceOf(saved, p)])]
    for (const s of next) {
      if (before.get(s.with.toLowerCase()) === s.can) continue
      core.scroll.append({ type: 'note.shared', actor, summary: `${actor.name ?? actor.id} shared "${saved.title}" with ${nameOf(s.with)}${s.can === 'edit' ? '' : ' to read'}.`, data: { note: saved.id, title: saved.title, with: s.with, can: s.can, audience } })
    }
    for (const [who] of before) {
      if (next.some((s) => s.with.toLowerCase() === who)) continue
      core.scroll.append({ type: 'note.unshared', actor, summary: `${actor.name ?? actor.id} stopped sharing "${saved.title}" with ${nameOf(who)}.`, data: { note: saved.id, title: saved.title, with: who, audience } })
    }
    emitSaved(saved, actor)
    return saved
  }

  /** Step out of a note someone shared with you. */
  function leaveShare(rawId: string, actor: Actor): void {
    const note = need(rawId, actor, 'view')
    const me = actor.id.toLowerCase()
    if (!note.shared?.some((s) => s.with.toLowerCase() === me)) throw new ToolError('This note is yours; delete it or stop sharing it instead.', 400)
    const rest = note.shared.filter((s) => s.with.toLowerCase() !== me)
    const fm: Record<string, unknown> = { ...note.frontmatter }
    if (rest.length) fm.shared = rest; else delete fm.shared
    const audience = audienceOf(note, people())
    const saved = writeNote(note.id, fm, note.body)
    core.scroll.append({ type: 'note.unshared', actor, summary: `${actor.name ?? actor.id} left "${saved.title}".`, data: { note: saved.id, title: saved.title, with: actor.id, left: true, audience } })
  }

  const filesDir = resolve(notesDir, '.files')
  const FILE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf', 'audio/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'text/plain': 'txt' }

  /** [[Title]] or [[note id]] names another note. Titles match without regard to case. */
  const WIKILINK = /\[\[([^\]\n|]{1,120})(?:\|[^\]\n]*)?\]\]/g
  function linkIndex(actor: Actor): { byTitle: Map<string, string>; all: Note[] } {
    const all = notesFor(actor)
    const byTitle = new Map<string, string>()
    for (const n of all) { byTitle.set(n.id.toLowerCase(), n.id); if (!byTitle.has(n.title.toLowerCase())) byTitle.set(n.title.toLowerCase(), n.id) }
    return { byTitle, all }
  }
  function detail(note: Note, actor: Actor): NoteDetail {
    const { byTitle, all } = linkIndex(actor)
    const links = [...note.body.matchAll(WIKILINK)].map((m) => ({ text: m[1].trim(), id: byTitle.get(m[1].trim().toLowerCase()) })).filter((l): l is { text: string; id: string } => !!l.id)
    const names = new Set([note.id.toLowerCase(), note.title.toLowerCase()])
    const backlinks = all.filter((n) => n.id !== note.id && [...n.body.matchAll(WIKILINK)].some((m) => names.has(m[1].trim().toLowerCase()))).map((n) => ({ id: n.id, title: n.title }))
    return { ...seen(note, actor), links, backlinks }
  }

  // ── Notebooks and tags as things of their own ──────────────────────────────
  // A notebook is still only a name on its notes. One with nothing in it yet is remembered here, per person, so it
  // can be made first and filled after.
  const booksFile = resolve(notesDir, '.notebooks.json')
  const bookKey = (actor: Actor) => (voiceUserOf(actor) ?? (actor.kind === 'you' ? actor.id : 'hub')).toLowerCase()
  function readBooks(): Record<string, string[]> {
    try { const v = JSON.parse(readFileSync(booksFile, 'utf8')); return isPlainObject(v) ? Object.fromEntries(Object.entries(v).map(([k, l]) => [k, Array.isArray(l) ? l.map(String) : []])) : {} } catch { return {} }
  }
  const keptBooks = (actor: Actor) => readBooks()[bookKey(actor)] ?? []
  function keepBooks(actor: Actor, change: (list: string[]) => string[]): void {
    const all = readBooks()
    const next = [...new Set(change(all[bookKey(actor)] ?? []).map(bookName).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    if (next.length) all[bookKey(actor)] = next; else delete all[bookKey(actor)]
    mkdirSync(notesDir, { recursive: true })
    writeFileSync(booksFile, JSON.stringify(all, null, 2))
  }
  /** The notes this person may file: their own, the archive included. What was shared with them stays as its owner filed it. */
  const filable = (actor: Actor) => notesFor(actor).filter((n) => access(n, actor) === 'owner')

  function createBook(raw: unknown, actor: Actor): { name: string } {
    const name = bookName(raw)
    if (!name) throw new ToolError('A notebook needs a name.', 400)
    keepBooks(actor, (l) => [...l, name])
    core.scroll.append({ type: 'note.notebook.created', actor, summary: `Made the notebook "${name}".`, data: { notebook: name, audience: [actor.id] } })
    return { name }
  }
  /** Rename a notebook, or move it inside another by giving it a path. Notebooks nested in it come along. */
  function renameBook(rawFrom: unknown, rawTo: unknown, actor: Actor): { name: string; moved: number } {
    const from = bookName(rawFrom), to = bookName(rawTo)
    if (!from || !to) throw new ToolError('Say which notebook, and its new name.', 400)
    if (to === from) return { name: to, moved: 0 }
    if (to.startsWith(from + '/')) throw new ToolError('A notebook cannot go inside itself.', 400)
    const swap = (n: string) => to + n.slice(from.length)
    let moved = 0
    for (const n of filable(actor)) if (inBook(n.notebook, from)) { writeNote(n.id, { ...n.frontmatter, notebook: swap(n.notebook!) }, n.body); moved++ }
    keepBooks(actor, (l) => [...l.map((b) => (inBook(b, from) ? swap(b) : b)), to])
    core.scroll.append({ type: 'note.notebook.renamed', actor, summary: `Renamed the notebook "${from}" to "${to}".`, data: { from, to, moved, audience: [actor.id] } })
    return { name: to, moved }
  }
  /** Take a notebook away. Its notes are kept: they go to the notebook it was inside, or to none. */
  function removeBook(raw: unknown, actor: Actor): { moved: number } {
    const name = bookName(raw)
    if (!name) throw new ToolError('Say which notebook.', 400)
    const parent = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : ''
    let moved = 0
    for (const n of filable(actor)) if (inBook(n.notebook, name)) {
      const fm: Record<string, unknown> = { ...n.frontmatter }
      if (parent) fm.notebook = parent; else delete fm.notebook
      writeNote(n.id, fm, n.body); moved++
    }
    keepBooks(actor, (l) => [...l.filter((b) => !inBook(b, name)), ...(parent ? [parent] : [])])
    core.scroll.append({ type: 'note.notebook.removed', actor, summary: `Removed the notebook "${name}". Its ${moved === 1 ? 'note is' : `${moved} notes are`} kept.`, data: { notebook: name, moved, audience: [actor.id] } })
    return { moved }
  }

  const tagName = (v: unknown) => String(v ?? '').replace(/^#/, '').trim().toLowerCase()
  /** Rewrite #tag where it is written in the words of a note, leaving code alone. `to` empty takes the '#' off. */
  function retagBody(body: string, from: string, to: string): string {
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(^|[\\s(])#${esc}(?=${to ? '/[\\p{L}\\p{N}]|' : ''}(?![\\p{L}\\p{N}_/-]))`, 'giu')
    return body.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(re, (_m, lead: string) => (to ? `${lead}#${to}` : `${lead}${from}`)))).join('')
  }
  /** Rename a tag everywhere it is used, or with `to` empty take it off every note. A tag's sub-tags (tag/…) follow a rename. */
  function retag(rawFrom: unknown, rawTo: unknown, actor: Actor): { tag: string; changed: number } {
    const from = tagName(rawFrom), to = tagName(rawTo)
    if (!from) throw new ToolError('Say which tag.', 400)
    if (to && !/^[\p{L}][\p{L}\p{N}_/-]{1,40}$/u.test(to)) throw new ToolError('A tag is one word: letters, numbers, - _ and / for a tag inside a tag.', 400)
    if (to === from) return { tag: to, changed: 0 }
    const hit = (t: string) => t === from || (!!to && t.startsWith(from + '/'))
    let changed = 0
    for (const n of notesFor(actor)) {
      if (!n.tags.some(hit) || !atLeast(access(n, actor), 'edit')) continue
      const fm: Record<string, unknown> = { ...n.frontmatter }
      const own = (Array.isArray(fm.tags) ? fm.tags.map(String) : typeof fm.tags === 'string' ? fm.tags.split(/[,\s]+/) : []).map(tagName).filter(Boolean)
      const next = [...new Set(own.flatMap((t) => (hit(t) ? (to ? [to + t.slice(from.length)] : []) : [t])))]
      if (next.length) fm.tags = next; else delete fm.tags
      const body = retagBody(n.body, from, to)
      if (body !== n.body) snapshot(n.id, n)
      writeNote(n.id, fm, body); changed++
    }
    core.scroll.append({ type: to ? 'note.tag.renamed' : 'note.tag.removed', actor, summary: to ? `Renamed the tag #${from} to #${to} on ${changed === 1 ? 'one note' : `${changed} notes`}.` : `Took the tag #${from} off ${changed === 1 ? 'one note' : `${changed} notes`}.`, data: { from, ...(to ? { to } : {}), changed, audience: [actor.id] } })
    return { tag: to, changed }
  }

  function meta(actor: Actor): NotesMeta {
    const all = notesFor(actor)
    const live = all.filter((n) => !n.archived)
    const count = <K extends string>(keys: K[]) => { const m = new Map<K, number>(); for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1); return m }
    const kinds = { thought: 0, note: 0, topic: 0, work: 0 }
    for (const n of live) kinds[n.kind]++
    return {
      kinds,
      tags: [...count(live.flatMap((n) => n.tags))].map(([tag, c]) => ({ tag, count: c })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
      notebooks: (() => { const m = count(live.flatMap((n) => (n.notebook ? [n.notebook] : []))); for (const k of keptBooks(actor)) if (!m.has(k)) m.set(k, 0); return [...m].map(([name, c]) => ({ name, count: c })).sort((a, b) => a.name.localeCompare(b.name)) })(),
      unfiled: live.filter((n) => !n.notebook).length,
      pinned: live.filter((n) => n.pinned).length, archived: all.length - live.length, trash: trashed(actor).length, shared: live.filter((n) => n.shared?.length).length,
      reminders: live.filter((n) => n.remindAt).length, due: live.filter((n) => n.remindAt && Date.parse(n.remindAt) <= Date.now()).length,
    }
  }

  // A reminder that has come due says so once, on the Scroll, where the Altar and the page pick it up.
  function ringReminders(): void {
    const all: Note[] = []
    walkNotes(notesDir, all)
    for (const n of all) {
      if (!n.remindAt || n.reminded || Date.parse(n.remindAt) > Date.now()) continue
      writeNote(n.id, { ...n.frontmatter, reminded: true }, n.body)
      core.scroll.append({ type: 'note.reminder', actor: SYSTEM, summary: `Reminder: ${n.title}`, data: { note: n.id, title: n.title, audience: audienceOf(n, people()) } })
    }
  }
  if (!process.env.NODE_TEST_CONTEXT) {
    const reminderTimer = setInterval(() => { try { ringReminders() } catch (err) { console.error('[orison] reminders failed', err) } }, 30_000)
    reminderTimer.unref()
    cleanups.push(() => clearInterval(reminderTimer))
  }

  // One gate in front of every route about a single note, whichever module mounts it: a note that is not yours to
  // see is not there, and a note shared with you to read takes no writes. Routes below still ask for more where
  // more is needed (only its owner deletes, shares or puts a note to work).
  core.app.use('/api/notes/*', async (c, next) => {
    const actor = c.get('actor')
    let rest: string[]
    try { rest = decodeURIComponent(c.req.path.slice('/api/notes/'.length)).split('/').filter(Boolean) } catch { return next() }
    for (let cut = 0; cut <= 2 && rest.length - cut >= 1; cut++) {
      let note: Note | undefined
      try { note = getNote(rest.slice(0, rest.length - cut).join('/')) } catch { note = undefined }
      if (!note) continue
      const a = access(note, actor)
      if (!a) return c.json({ error: `Note not found: ${note.id}` }, 404)
      if (a === 'view' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !(c.req.method === 'DELETE' && cut === 1 && rest[rest.length - 1] === 'share') && !(cut === 1 && rest[rest.length - 1] === 'merge')) {
        return c.json({ error: 'This note was shared with you to read, not to change.' }, 403)
      }
      break
    }
    return next()
  })

  core.app.get('/api/notes/people', (c) => c.json(shareable(c.get('actor'))))
  core.app.get('/api/notes/meta', (c) => c.json(meta(c.get('actor'))))
  const jsonBody = async (c: { req: { json(): Promise<unknown> } }) => { const b = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) }); return (isPlainObject(b) ? b : {}) as Record<string, unknown> }
  core.app.post('/api/notes/notebooks', async (c) => c.json(createBook((await jsonBody(c)).name, c.get('actor'))))
  core.app.put('/api/notes/notebooks', async (c) => { const b = await jsonBody(c); return c.json(renameBook(b.from, b.to, c.get('actor'))) })
  core.app.delete('/api/notes/notebooks', (c) => c.json(removeBook(c.req.query('name'), c.get('actor'))))
  core.app.put('/api/notes/tags', async (c) => { const b = await jsonBody(c); if (!tagName(b.to)) throw new ToolError('Say what to call it.', 400); return c.json(retag(b.from, b.to, c.get('actor'))) })
  core.app.delete('/api/notes/tags', (c) => c.json(retag(c.req.query('tag'), '', c.get('actor'))))
  core.app.get('/api/notes/trash', (c) => c.json(trashed(c.get('actor')).map(({ file: _f, ...t }) => t)))
  core.app.post('/api/notes/trash/restore', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { id?: string }
    return c.json(restore(String(b.id ?? ''), c.get('actor')))
  })
  core.app.delete('/api/notes/trash', (c) => {
    // Emptying the trash cannot be undone, so it is an owner's to do.
    if (!isOwner(c.get('actor'))) throw new ToolError('Only an owner may empty the trash.', 403)
    // Only what is yours goes: another person's deleted notes are theirs to bring back.
    const mine = trashed(c.get('actor'))
    const n = mine.length
    for (const t of mine) rmSync(t.file, { force: true })
    core.scroll.append({ type: 'note.trash.emptied', actor: c.get('actor'), summary: `Emptied the trash: ${n} ${n === 1 ? 'note' : 'notes'} gone for good.` })
    return c.json({ ok: true, removed: n })
  })
  core.app.get('/api/notes/history', (c) => {
    const id = need(c.req.query('id') ?? '', c.get('actor'), 'view').id
    const ts = c.req.query('ts')
    if (!ts) return c.json(versions(id))
    const file = join(historyDir(id), `${ts.replace(/[:.]/g, '-')}.md`)
    if (!/^[\dTZ:.-]+$/.test(ts) || !existsSync(file)) throw new ToolError('No such version.', 404)
    return c.json({ ts, body: readFileSync(file, 'utf8') })
  })
  core.app.post('/api/notes/files', async (c) => {
    const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const ext = FILE_TYPES[type]
    if (!ext) throw new ToolError('Notes take images, PDFs, audio and plain text.', 415)
    const buf = Buffer.from(await c.req.arrayBuffer())
    if (!buf.length) throw new ToolError('The file is empty.', 400)
    if (buf.length > 20 * 1024 * 1024) throw new ToolError('A file in a note may be at most 20 MB.', 413)
    mkdirSync(filesDir, { recursive: true })
    const name = `${todayStamp()}-${randomBytes(6).toString('hex')}.${ext}`
    writeFileSync(join(filesDir, name), buf)
    const actor = c.get('actor')
    const fileOwner = actor.kind === 'you'
      ? actor.id
      : (core.sigil.tokenOwner?.(actor.id) ?? '')
    core.db.prepare('INSERT OR REPLACE INTO orison_files (name, owner, created_at) VALUES (?, ?, ?)').run(name, fileOwner, core.now())
    return c.json({ url: `/api/notes/files/${name}`, name, bytes: buf.length, type }, 201)
  })
  core.app.get('/api/notes/files/:name', (c) => {
    const name = c.req.param('name')
    const ext = name.split('.').pop() ?? ''
    const type = Object.entries(FILE_TYPES).find(([, e]) => e === ext)?.[0]
    const file = join(filesDir, name)
    if (!/^[\w.-]+$/.test(name) || !type || !existsSync(file)) throw new ToolError('No such file.', 404)
    const actor = c.get('actor')
    if (actor.kind === 'you') {
      const rec = core.db.prepare('SELECT owner FROM orison_files WHERE name = ?').get(name) as { owner?: string } | undefined
      const ownerName = rec?.owner?.trim()
      const isMine = ownerName
        ? ownerName.toLowerCase() === actor.id.toLowerCase()
        : isOwner(actor)
      if (!isMine) {
        const needle = `/api/notes/files/${name}`
        const linkedInVisibleNote = notesFor(actor).some((n) => n.body.includes(needle) || n.body.includes(encodeURIComponent(name)))
        if (!linkedInVisibleNote) throw new ToolError('No such file.', 404)
      }
    }
    // Served as what it was stored as and nothing else, so a file can never run as a page.
    return new Response(readFileSync(file), { headers: { 'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=31536000, immutable' } })
  })

  // Routes (static routes MUST come before :id{.+})
  core.app.get('/api/notes/categories', (c) => c.json(readCategories()))
  core.app.get('/api/notes/actions', (c) => c.json(listActions()))
  core.app.get('/api/notes/rules', (c) => c.json(getRules()))
  core.app.put('/api/notes/rules', async (c) => {
    if (!isOwner(c.get('actor'))) throw new ToolError('Only an owner may change note routing rules.', 403)
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(setRules(body, c.get('actor')))
  })

  core.app.get('/api/notes', (c) => {
    const q = c.req.query()
    return c.json(listNotes({ category: q.category || undefined, q: q.q || undefined, kind: q.kind || undefined, tag: q.tag || undefined, notebook: q.notebook || undefined, project: q.project || undefined,
      archived: q.archived === '1' ? true : q.q ? undefined : false, pinned: q.pinned === '1' || undefined, reminders: q.reminders === '1' || undefined, shared: q.shared === '1' || undefined }, c.get('actor')))
  })

  core.app.post('/api/notes', async (c) => {
    await refreshWorkerIds()
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    let note = createNote(body ?? {}, c.get('actor'))
    const { kind, tags, notebook, project, pinned, remindAt } = (body ?? {}) as Record<string, any>
    if ([kind, tags, notebook, project, pinned, remindAt].some((v) => v !== undefined)) {
      note = updateNote(note.id, { kind, tags, notebook, project, pinned, remindAt }, c.get('actor'))
    }
    return c.json(seen(note, c.get('actor')), 201)
  })

  // Today's daily note, made if it does not exist yet, so the Notes page can always open it.
  core.app.get('/api/notes/today', (c) => {
    const actor = c.get('actor')
    const id = dailyId(actor)
    const existing = getNote(id)
    if (existing && access(existing, actor)) return c.json(seen(existing, actor))
    const fm: Record<string, unknown> = { category: 'daily' }
    if (id !== `daily/${todayStamp()}`) stampOwner(fm, actor)
    const note = writeNote(existing ? freeId(id) : id, fm, '')
    core.scroll.append({ type: 'note.created', actor, summary: `Opened today's daily note`, data: { note: note.id, title: note.title, category: 'daily' } })
    return c.json(seen(note, actor), 201)
  })

  // Capture: one small door for a phone. An iOS Shortcut (Share Sheet, Action Button, dictation) posts here
  // with an agent token. JSON, a form or plain text all work, because Shortcuts makes each of them easy.
  // What comes from the Share Sheet or carries a link is someone else's words: it is marked `source: share`,
  // so sending it on treats it as outside text. Dictated or typed text is the person's own.
  core.app.post('/api/capture', async (c) => {
    let actor = c.get('actor')
    if (actor.kind === 'agent') {
      const tokOwner = core.sigil.tokenOwner?.(actor.id)
      const ownerUser = tokOwner ? core.sigil.users.byUsername?.(tokOwner) : undefined
      if (ownerUser && !ownerUser.disabled) {
        actor = { kind: 'you', id: ownerUser.username, name: ownerUser.name, role: ownerUser.role }
      }
    }
    const type = (c.req.header('content-type') ?? '').toLowerCase()
    let input: Record<string, unknown> = {}
    if (type.includes('application/json')) {
      input = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) }) ?? {}
    } else if (type.includes('form')) {
      const form = await c.req.parseBody()
      for (const [k, v] of Object.entries(form)) if (typeof v === 'string') input[k] = v
    } else {
      input = { text: await c.req.text() }
    }
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
    const text = str(input.text ?? input.body, 200_000)
    const url = str(input.url, 2000)
    const title = str(input.title, 200)
    if (!text && !url) throw new ToolError('Send some text or a link.', 400)
    if (url && !/^https?:\/\//i.test(url)) throw new ToolError('url must start with http:// or https://', 400)
    const to = str(input.to, 20).toLowerCase()
    const tags = (Array.isArray(input.tags) ? input.tags : str(input.tags, 400).split(',')).map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean).slice(0, 12)
    const shared = Boolean(url) || str(input.from, 20).toLowerCase() === 'share'

    if (to === 'daily' && !shared) {
      const stamp = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      const note = appendNote('daily', `- ${stamp} ${text}`, actor)
      return c.json({ ok: true, id: note.id, title: note.title, appended: true, say: 'Added to today.' }, 201)
    }
    const kind = ['thought', 'note', 'topic', 'work'].includes(str(input.kind, 20)) ? str(input.kind, 20) : undefined
    const body = [text || undefined, text && url ? '' : undefined, url || undefined].filter((x) => x !== undefined).join('\n')
    let note = createNote({
      ...(title ? { title } : {}),
      body,
      frontmatter: { source: shared ? 'share' : 'shortcut', ...(url ? { url } : {}) },
    }, actor)
    if (kind || tags.length) note = updateNote(note.id, { ...(kind ? { kind } : {}), ...(tags.length ? { tags } : {}) }, actor)
    return c.json({ ok: true, id: note.id, title: note.title, appended: false, say: `Saved: ${note.title}` }, 201)
  })

  // ── Plugin actions ────────────────────────────────────────────────────────
  function registerAction(def: PluginNoteAction): () => void {
    if (!def || typeof def.id !== 'string' || !def.id.trim()) {
      throw new ToolError('Action id is required.', 400)
    }
    const cleanId = def.id.trim().replace(/^plugin:/, '')
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(cleanId)) {
      throw new ToolError(`Invalid note action id "${def.id}".`, 400)
    }
    if (typeof def.label !== 'string' || !def.label.trim()) {
      throw new ToolError('Action label is required.', 400)
    }
    if (typeof def.run !== 'function') {
      throw new ToolError('Action run handler is required.', 400)
    }
    const stored: PluginNoteAction = {
      id: cleanId,
      label: def.label.trim(),
      description: typeof def.description === 'string' ? def.description.trim() : '',
      plugin: typeof def.plugin === 'string' && def.plugin.trim() ? def.plugin.trim() : 'plugin',
      run: def.run,
    }
    pluginActions.set(cleanId, stored)
    return () => {
      if (pluginActions.get(cleanId) === stored) pluginActions.delete(cleanId)
    }
  }

  function listActions(): NoteActionInfo[] {
    const plugins: NoteActionInfo[] = [...pluginActions.values()].map((a) => ({
      id: `plugin:${a.id}`,
      label: a.label,
      description: a.description,
      builtin: false,
      plugin: a.plugin,
      supportsOutput: true,
    }))
    return [...BUILTIN_ACTIONS, ...plugins]
  }

  // ── Output delivery (append / linked / artifact) ─────────────────────────
  function enqueuePendingOutput(kind: 'conv' | 'gather', target: string, noteId: string, output: OutputMode, actor: Actor): number {
    const res = core.db.prepare(
      'INSERT INTO orison_pending_outputs (kind, target, note_id, output, actor_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(kind, target, noteId, output, JSON.stringify(actor), core.now())
    return Number(res.lastInsertRowid)
  }

  function removePendingOutput(id: number): void {
    core.db.prepare('DELETE FROM orison_pending_outputs WHERE id = ?').run(id)
  }

  function popPendingOutput(kind: 'conv' | 'gather', target: string): { noteId: string; output: OutputMode; actor: Actor } | undefined {
    const row = core.db.prepare(
      'SELECT id, note_id, output, actor_json FROM orison_pending_outputs WHERE kind = ? AND target = ? ORDER BY id ASC LIMIT 1',
    ).get(kind, target) as { id: number; note_id: string; output: OutputMode; actor_json: string } | undefined
    if (!row) return undefined
    core.db.prepare('DELETE FROM orison_pending_outputs WHERE id = ?').run(row.id)
    let actor: Actor = SYSTEM
    try { actor = JSON.parse(row.actor_json) as Actor } catch { /* default SYSTEM */ }
    return { noteId: row.note_id, output: row.output, actor }
  }

  function deliverOutput(
    noteId: string,
    payload: { title: string; text: string; sourceLabel: string; artifactId?: string },
    output: OutputMode,
    actor: Actor,
  ): Note {
    const note = getNote(noteId)
    if (!note) throw new ToolError(`Note not found: ${noteId}`, 404)
    const content = payload.text.trim()

    if (output === 'append') {
      const base = note.body.replace(/\s+$/, '')
      const nextBody = base ? `${base}\n\n---\n\n${content}\n` : `${content}\n`
      const outcome: NonNullable<Note['outcome']> = {
        kind: 'reply',
        id: note.id,
        label: `${payload.sourceLabel} appended to note`,
      }
      const updated = writeNote(note.id, { ...note.frontmatter, outcome }, nextBody)
      core.scroll.append({
        type: 'note.output',
        actor,
        project: updated.project,
        summary: `${payload.sourceLabel} appended to "${updated.title}".`,
        data: { note: updated.id, output: 'append', outcome },
      })
      return updated
    }

    if (output === 'linked') {
      const replyTitle = payload.title.trim() || `Reply: ${note.title}`
      const linkedBody = `${content}\n\n---\n\nFrom [[${note.title}]]\n`
      const linked = createNote({
        title: replyTitle,
        body: linkedBody,
        category: 'reference',
        frontmatter: {
          kind: 'note',
          ...(note.project ? { project: note.project } : {}),
          reply_to: note.id,
        },
      }, actor)
      const latestOrig = getNote(note.id) ?? note
      const base = latestOrig.body.replace(/\s+$/, '')
      const nextBody = base ? `${base}\n\n---\n\nSee [[${linked.title}]]\n` : `See [[${linked.title}]]\n`
      const outcome: NonNullable<Note['outcome']> = {
        kind: 'reply',
        id: linked.id,
        label: `${payload.sourceLabel} in "${linked.title}"`,
      }
      const updated = writeNote(latestOrig.id, { ...latestOrig.frontmatter, outcome }, nextBody)
      core.scroll.append({
        type: 'note.output',
        actor,
        project: updated.project,
        summary: `${payload.sourceLabel} saved to linked note "${linked.title}".`,
        data: { note: updated.id, linkedNote: linked.id, output: 'linked', outcome },
      })
      return updated
    }

    // output === 'artifact'
    let artId = payload.artifactId
    let artTitle = payload.title.trim() || note.title
    if (!artId) {
      const epiphany = core.services.epiphany
      if (!epiphany?.create) throw new ToolError('Artifacts are not available.', 503)
      const html = renderOutputHtml(artTitle, content)
      const res = epiphany.create({
        title: artTitle,
        html,
        scope: note.project ?? 'global',
        capabilities: [],
      }, actor)
      if (!res?.ok || !res.artifact?.id) {
        throw new ToolError(`Could not create output artifact: ${(res?.reasons ?? ['unknown error']).join('; ')}`, 500)
      }
      artId = res.artifact.id
      artTitle = res.artifact.title ?? artTitle
    }
    const latestOrig = getNote(note.id) ?? note
    const outcome: NonNullable<Note['outcome']> = {
      kind: 'artifact',
      id: artId,
      label: `${payload.sourceLabel} as "${artTitle}"`,
    }
    const updated = writeNote(latestOrig.id, { ...latestOrig.frontmatter, outcome }, latestOrig.body)
    core.scroll.append({
      type: 'note.output',
      actor,
      project: updated.project,
      summary: `${payload.sourceLabel} saved as artifact "${artTitle}".`,
      data: { note: updated.id, artifact: artId, output: 'artifact', outcome },
    })
    return updated
  }

  // Listen for coordinator replies and gathered pages to fulfill pending output modes.
  cleanups.push(core.scroll.on('conv.message', (ev) => {
    if (ev.data?.role !== 'coordinator') return
    const conv = typeof ev.data?.conv === 'string' ? ev.data.conv : undefined
    if (!conv) return
    const pending = popPendingOutput('conv', conv)
    if (!pending) return
    const note = getNote(pending.noteId)
    if (!note) return
    let text = typeof ev.data?.text === 'string' ? ev.data.text : ''
    if (!text && core.services.voice?.messages) {
      try {
        const msgs = core.services.voice.messages(conv) as { id: number; text: string }[]
        const found = msgs.find((m) => m.id === ev.data?.id) ?? msgs[msgs.length - 1]
        if (found?.text) text = found.text
      } catch { /* fallback below */ }
    }
    if (!text) text = ev.summary
    const sourceLabel = conv === 'voice' || conv.startsWith('voice:') ? 'Voice reply' : `Senior (${conv.slice('senior:'.length)}) reply`
    try {
      deliverOutput(pending.noteId, { title: `Reply: ${note.title}`, text, sourceLabel }, pending.output, pending.actor)
    } catch (err) {
      console.error('[orison] failed to deliver coordinator reply output', pending.noteId, err)
    }
  }))

  cleanups.push(core.scroll.on('gather.done', (ev) => {
    const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
    if (!noteId) return
    const pending = popPendingOutput('gather', noteId)
    if (!pending || pending.output === 'artifact') return
    const note = getNote(noteId)
    if (!note) return
    const artId = typeof ev.data?.artifact === 'string' ? ev.data.artifact : note.gather?.artifact
    let title = `Gathered: ${note.title}`
    let text = ev.summary
    if (artId) {
      try {
        const art = core.services.epiphany?.get?.(artId)
        if (art?.title) title = `Gathered: ${art.title}`
        // Epiphany knows where the page is: a project's artifacts are in the project, not the data folder.
        const html = core.services.epiphany?.readHtml?.(artId)
        if (typeof html === 'string') {
          const md = htmlToReadableMarkdown(html)
          if (md) text = md
        }
      } catch { /* fall back to summary */ }
    }
    try {
      deliverOutput(noteId, { title, text, sourceLabel: 'Gathered', artifactId: artId }, pending.output, pending.actor)
    } catch (err) {
      console.error('[orison] failed to deliver gather output', noteId, err)
    }
  }))

  cleanups.push(core.scroll.on('gather.failed', (ev) => {
    const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
    if (noteId) core.db.prepare("DELETE FROM orison_pending_outputs WHERE kind = 'gather' AND target = ?").run(noteId)
  }))

  // ── Altar cards (Petition integration) ───────────────────────────────────
  function listActiveProjects(): { id: string; name: string }[] {
    try {
      const list = core.services.ladder?.list?.()
      if (!Array.isArray(list)) return []
      return list
        .filter((p: any) => p?.id && !/^(done|archived)$/.test(String(p.status ?? '')))
        .map((p: any) => ({ id: String(p.id), name: String(p.name || p.id) }))
    } catch {
      return []
    }
  }

  function openCardForNote(
    note: Note,
    opts: { preferredProject?: string; worker?: string; external?: boolean; from?: Actor } = {},
  ): Petition | undefined {
    const altar = core.services.altar
    if (!altar?.open) return undefined
    const external = opts.external ?? isExternalNote(note)
    const built = buildCardForNote(note, {
      projects: listActiveProjects(),
      preferredProject: opts.preferredProject,
      worker: opts.worker,
      external,
    })
    const pet = altar.open({
      from: opts.from ?? ROUTER_ACTOR,
      project: built.project,
      question: built.question,
      context: built.context,
      options: built.options.map(({ label, consequence }) => (consequence ? { label, consequence } : { label })),
      recommended: built.recommended,
      undoable: built.undoable,
    }) as Petition
    core.db.prepare(
      'INSERT OR REPLACE INTO orison_cards (petition_id, note_id, acts_json, created_at) VALUES (?, ?, ?, ?)',
    ).run(pet.id, note.id, JSON.stringify(built.options.map((o) => o.act)), core.now())
    return pet
  }

  async function applyCardAct(noteId: string, spec: CardActSpec, actor: Actor): Promise<void> {
    if (spec.action === 'dismiss') return
    if (spec.action === 'kind:note' || spec.action === 'kind:thought') {
      updateNote(noteId, { kind: spec.action.slice('kind:'.length) }, actor)
      return
    }
    await actOnNote(noteId, {
      action: spec.action,
      project: spec.project,
      when: spec.when,
      worker: spec.worker,
      output: spec.output,
    }, actor)
  }

  cleanups.push(core.scroll.on('petition.answered', (ev) => {
    const pid = String(ev.data?.id ?? '')
    if (!pid) return
    const row = core.db.prepare('SELECT note_id, acts_json FROM orison_cards WHERE petition_id = ?').get(pid) as
      | { note_id: string; acts_json: string }
      | undefined
    if (!row) return
    core.db.prepare('DELETE FROM orison_cards WHERE petition_id = ?').run(pid)
    let acts: CardActSpec[] = []
    try { acts = JSON.parse(row.acts_json) as CardActSpec[] } catch { return }
    const chosen = acts[Number(ev.data?.chosen)]
    if (!chosen) return
    void applyCardAct(row.note_id, chosen, ev.actor).catch((err) => {
      console.error('[orison] card action failed', row.note_id, err)
    })
  }))

  for (const type of ['petition.withdrawn', 'petition.dismissed']) {
    cleanups.push(core.scroll.on(type, (ev) => {
      const pid = String(ev.data?.id ?? '')
      if (pid) core.db.prepare('DELETE FROM orison_cards WHERE petition_id = ?').run(pid)
    }))
  }

  /** You decided on the note itself, so a card still asking what to do with it has its answer. */
  function dropCardsForNote(noteId: string, actor: Actor): void {
    const rows = core.db.prepare('SELECT petition_id FROM orison_cards WHERE note_id = ?').all(noteId) as { petition_id: string }[]
    for (const r of rows) {
      try { core.services.altar?.withdraw?.(r.petition_id, actor) } catch { /* answered already, or not this person's to settle */ }
    }
  }

  // ── Straight from a note into action ─────────────────────────────────────
  // One press, no detour: the person names what the note should become and it becomes that. Nothing here is decided
  // by a model; asking the Voice to decide is one of the choices, not a step on the way to the others.
  async function actOnNote(rawId: string, input: NoteActInput, actor: Actor): Promise<Note> {
    const done = await carryOutNoteAct(rawId, input, actor)
    if (actor.kind === 'you' && input.action !== 'card') dropCardsForNote(normalizeId(rawId), actor)
    return done
  }

  async function carryOutNoteAct(rawId: string, input: NoteActInput, actor: Actor): Promise<Note> {
    const id = normalizeId(rawId)
    const note = getNote(id)
    if (!note) throw new ToolError(`Note not found: ${id}`, 404)
    if (!note.body.trim()) throw new ToolError('Write something first.', 400)
    if (input.output !== undefined && !VALID_OUTPUTS.has(input.output)) {
      throw new ToolError('output must be "append", "linked", or "artifact".', 400)
    }

    // If no explicit action was given, honour the note's mention first, then any onSend rule.
    let effectiveInput = input
    if (!effectiveInput.action) {
      const workerIds = await refreshWorkerIds()
      const mentions = parseMentions(note.body, workerIds)
      const fallbackMentions = mentions.length ? mentions : normalizeStoredMentions(note.frontmatter.mentions)
      if (fallbackMentions.length) {
        const fromMention = mentionToAct(fallbackMentions[0], note, workerIds, input.output)
        if (fromMention) effectiveInput = { ...fromMention, ...(input.project ? { project: input.project } : {}), ...(input.when ? { when: input.when } : {}) }
      }
      if (!effectiveInput.action) {
        const rule = resolveSendRule(note, readCategoriesConfig())
        if (rule) {
          effectiveInput = {
            action: rule.do,
            project: input.project ?? rule.project ?? note.project,
            when: input.when ?? rule.when,
            worker: input.worker ?? rule.worker,
            output: input.output ?? rule.output,
          }
        }
      }
      if (!effectiveInput.action) {
        throw new ToolError('Choose an action for this note.', 400)
      }
    }

    const action = effectiveInput.action
    const external = isExternalNote(note)
    const title = note.title || 'Untitled'

    if (action === 'card') {
      const pet = openCardForNote(note, {
        preferredProject: effectiveInput.project ?? note.project,
        worker: effectiveInput.worker,
        external,
        from: actor.kind === 'system' ? actor : ROUTER_ACTOR,
      })
      if (!pet) throw new ToolError('The Altar is not available.', 503)
      const fm: Record<string, unknown> = { ...getNote(id)!.frontmatter, routed_at: core.now(), card: pet.id }
      const done = writeNote(id, fm, note.body)
      core.scroll.append({
        type: 'note.acted',
        actor,
        project: pet.project,
        summary: `Opened a card on the Altar for "${title}".`,
        data: { note: id, action: 'card', petition: pet.id },
      })
      return done
    }

    if (action.startsWith('plugin:')) {
      const pluginActionId = action.slice('plugin:'.length)
      const def = pluginActions.get(pluginActionId)
      if (!def) throw new ToolError(`Unknown note action: ${action}`, 404)
      if (external && !isOwner(actor)) {
        throw new ToolError('Only an owner may run a plugin action on a note that came from outside.', 403)
      }
      const hadOutcomeJson = JSON.stringify(note.outcome ?? null)
      const result = await def.run(note, actor)
      let latest = getNote(id) ?? note
      const resultText = typeof result === 'string'
        ? result
        : isPlainObject(result) && typeof result.text === 'string'
          ? result.text
          : undefined
      const resultTitle = isPlainObject(result) && typeof result.title === 'string' && result.title.trim()
        ? result.title.trim()
        : `${def.label}: ${latest.title}`
      const explicitOutcome = isPlainObject(result) ? parseOutcome(result.outcome) : undefined

      let delivered = false
      if (resultText && resultText.trim() && effectiveInput.output) {
        latest = deliverOutput(id, { title: resultTitle, text: resultText, sourceLabel: def.label }, effectiveInput.output, actor)
        delivered = true
      }

      const runChangedOutcome = JSON.stringify(latest.outcome ?? null) !== hadOutcomeJson
      const finalOutcome: NonNullable<Note['outcome']> =
        explicitOutcome ??
        ((delivered || runChangedOutcome) && latest.outcome ? latest.outcome : undefined) ??
        { kind: 'reply', id: def.id, label: def.label }
      const fm: Record<string, unknown> = {
        ...latest.frontmatter,
        sent_at: latest.sentAt ?? core.now(),
        outcome: finalOutcome,
      }
      const done = writeNote(id, fm, latest.body)
      core.scroll.append({
        type: 'note.acted',
        actor,
        project: done.project,
        summary: `"${title}" ran ${def.label}.`,
        data: { note: id, action, plugin: def.plugin, outcome: finalOutcome },
      })
      return done
    }

    if (action === 'voice') {
      if (note.kind !== 'work') updateNote(id, { kind: 'work' }, actor)
      const targetVoiceConv = core.services.voice?.convFor?.(actor) ?? (actor.kind === 'you' && !isOwner(actor) ? `voice:${actor.id.toLowerCase()}` : 'voice')
      const pendingId = effectiveInput.output ? enqueuePendingOutput('conv', targetVoiceConv, id, effectiveInput.output, actor) : undefined
      try {
        return sendNote(id, actor)
      } catch (err) {
        if (pendingId !== undefined) removePendingOutput(pendingId)
        throw err
      }
    }

    if (action === 'gather') {
      if (!core.services.gather) throw new ToolError('Gathering is not available.', 503)
      const pendingId = effectiveInput.output && effectiveInput.output !== 'artifact'
        ? enqueuePendingOutput('gather', id, id, effectiveInput.output, actor)
        : undefined
      try {
        return core.services.gather.ask({ note: id, when: effectiveInput.when }, actor)
      } catch (err) {
        if (pendingId !== undefined) removePendingOutput(pendingId)
        throw err
      }
    }

    const ladder = core.services.ladder
    const projectId = effectiveInput.project ?? note.project
    const project = projectId && ladder?.get?.(projectId)
    if (!project) throw new ToolError('Choose a project for this.', 400)
    const lines = note.body.split('\n').map((l) => l.trim()).filter(Boolean)
    const rest = lines.slice(1).join(' ').replace(/[#*`>\[\]]/g, '').slice(0, 280)
    let outcome: NonNullable<Note['outcome']>
    let seniorPendingId: number | undefined
    if (action === 'rung') {
      const node = ladder.createNode(project.id, { title: title.slice(0, 120), outcome: rest || title, lane: 'agent', body: `From the note "${title}".\n\n${note.body}` }, actor)
      outcome = { kind: 'plan', id: project.id, label: `Rung ${node.id} on ${project.name}'s Ladder` }
    } else if (action === 'errand') {
      // Text that came from outside the hub becomes a worker's brief only on an owner's own press.
      const allowedActor = actor.kind === 'you' || (!external && actor.id === ROUTER_ACTOR.id)
      if (!allowedActor || (external && !isOwner(actor))) {
        throw new ToolError('Only an owner may start work from a note that came from outside.', 403)
      }
      if (!core.services.ophanim?.create) throw new ToolError('Errands are not available.', 503)
      const errand = await core.services.ophanim.create({ project: project.id, title: title.slice(0, 120), brief: note.body, worker: effectiveInput.worker || undefined, start: true }, actor)
      outcome = { kind: 'errand', id: errand.id, label: `Errand on ${project.name}: ${errand.title}` }
    } else if (action === 'senior') {
      if (!core.services.voice?.enqueueWake) throw new ToolError('The Seniors are not available.', 503)
      const conv = `senior:${project.id}`
      seniorPendingId = effectiveInput.output ? enqueuePendingOutput('conv', conv, id, effectiveInput.output, actor) : undefined
      try {
        core.services.voice.enqueueWake({ conv, source: 'note.direct', trust: external ? 'external' : actor.kind, lane: 'errands', payload: { note: id, title, text: note.body, byOwner: isOwner(actor) } })
      } catch (err) {
        if (seniorPendingId !== undefined) removePendingOutput(seniorPendingId)
        throw err
      }
      outcome = { kind: 'reply', id: conv, label: `Handed to ${project.name}'s Senior` }
    } else {
      throw new ToolError('A note can become an errand, a rung, a word to a Senior, a note for the Voice, a gathered page, a card, or a plugin action.', 400)
    }
    const latestAfter = getNote(id) ?? note
    const seniorDeliveredSync = seniorPendingId !== undefined &&
      !core.db.prepare('SELECT 1 FROM orison_pending_outputs WHERE id = ?').get(seniorPendingId)
    const finalOutcome = seniorDeliveredSync && latestAfter.outcome ? latestAfter.outcome : outcome
    const fm: Record<string, unknown> = { ...latestAfter.frontmatter, kind: 'work', category: 'task', project: project.id, sent_at: core.now(), outcome: finalOutcome }
    const done = writeNote(id, fm, latestAfter.body)
    core.scroll.append({ type: 'note.acted', actor, project: project.id, errand: finalOutcome.kind === 'errand' ? finalOutcome.id : undefined, summary: `"${title}" became: ${finalOutcome.label}.`, data: { note: id, action, outcome: finalOutcome } })
    return done
  }

  async function sendWithRouting(rawId: string, actor: Actor, opts: { output?: OutputMode } = {}): Promise<Note> {
    const id = normalizeId(rawId)
    const note = getNote(id)
    if (!note) throw new ToolError(`Note not found: ${id}`, 404)
    if (opts.output !== undefined && !VALID_OUTPUTS.has(opts.output)) {
      throw new ToolError('output must be "append", "linked", or "artifact".', 400)
    }
    const workerIds = await refreshWorkerIds()
    const bodyMentions = parseMentions(note.body, workerIds)
    const mentions = bodyMentions.length ? bodyMentions : normalizeStoredMentions(note.frontmatter.mentions)

    if (mentions.length > 0) {
      const act = mentionToAct(mentions[0], note, workerIds, opts.output)
      if (act) return actOnNote(id, act, actor)
    }

    const sendRule = resolveSendRule(note, readCategoriesConfig())
    if (sendRule) {
      const external = isExternalNote(note)
      const effectiveDo: RuleActionDo = external && sendRule.do !== 'voice' && sendRule.do !== 'card' ? 'card' : sendRule.do
      return actOnNote(id, {
        action: effectiveDo,
        project: sendRule.project ?? note.project,
        when: sendRule.when,
        worker: sendRule.worker,
        output: opts.output ?? sendRule.output,
      }, actor)
    }

    if (opts.output) {
      const targetVoiceConv = core.services.voice?.convFor?.(actor) ?? (actor.kind === 'you' && !isOwner(actor) ? `voice:${actor.id.toLowerCase()}` : 'voice')
      const pendingId = enqueuePendingOutput('conv', targetVoiceConv, id, opts.output, actor)
      try {
        return sendNote(id, actor)
      } catch (err) {
        removePendingOutput(pendingId)
        throw err
      }
    }
    return sendNote(id, actor)
  }

  // ── Idle routing timer & Vigil office ─────────────────────────────────────
  async function tickRouting(nowInput?: number | Date | string): Promise<RoutedNote[]> {
    const nowMs = nowInput instanceof Date
      ? nowInput.getTime()
      : typeof nowInput === 'string'
        ? Date.parse(nowInput)
        : typeof nowInput === 'number'
          ? nowInput
          : Date.now()
    if (!Number.isFinite(nowMs)) throw new ToolError('Invalid timestamp for tickRouting.', 400)
    const nowIso = new Date(nowMs).toISOString()

    const cfg = readCategoriesConfig()
    const all: Note[] = []
    walkNotes(notesDir, all)
    const routed: RoutedNote[] = []

    for (const note of all) {
      if (note.archived) continue
      if (!note.body.trim()) continue
      // The hub's rules run on the hub's notes; a member's own note waits for its owner.
      if (!access(note, ROUTER_ACTOR)) continue
      // Skip notes that have already been sent, acted on, or queued for gathering.
      if (note.sentAt || note.outcome || note.gather) continue

      const updatedAtMs = Date.parse(note.updatedAt)
      if (!Number.isFinite(updatedAtMs)) continue

      // Fire at most once per note version: routed_at covers this version unless edited afterwards.
      const routedAtRaw = typeof note.frontmatter.routed_at === 'string' ? note.frontmatter.routed_at : undefined
      const routedAtMs = routedAtRaw ? Date.parse(routedAtRaw) : NaN
      if (Number.isFinite(routedAtMs) && updatedAtMs <= routedAtMs + 2000) continue

      const rule = resolveIdleRule(note, cfg)
      if (!rule) continue
      if (nowMs - updatedAtMs < rule.minutes * 60_000) continue

      const external = isExternalNote(note)
      // External notes never trigger autonomous actions; they only ever get a card on the Altar.
      const effectiveDo: RuleActionDo = external ? 'card' : rule.do

      if (effectiveDo === 'card') {
        const pet = openCardForNote(note, {
          preferredProject: rule.project ?? note.project,
          worker: rule.worker,
          external,
          from: ROUTER_ACTOR,
        })
        if (!pet) continue
        const latest = getNote(note.id) ?? note
        writeNote(note.id, { ...latest.frontmatter, routed_at: nowIso, card: pet.id }, latest.body)
        core.scroll.append({
          type: 'note.routed',
          actor: ROUTER_ACTOR,
          project: pet.project,
          summary: `Routed idle note "${note.title}" to a card on the Altar.`,
          data: { note: note.id, action: 'card', petition: pet.id },
        })
        routed.push({ note: note.id, action: 'card', petition: pet.id })
        continue
      }

      try {
        const updated = await actOnNote(note.id, {
          action: effectiveDo,
          project: rule.project ?? note.project,
          when: rule.when,
          worker: rule.worker,
          output: rule.output,
        }, ROUTER_ACTOR)
        const latest = getNote(note.id) ?? updated
        writeNote(note.id, { ...latest.frontmatter, routed_at: nowIso }, latest.body)
        core.scroll.append({
          type: 'note.routed',
          actor: ROUTER_ACTOR,
          project: latest.project,
          summary: `Routed idle note "${note.title}" via ${effectiveDo}.`,
          data: { note: note.id, action: effectiveDo, outcome: latest.outcome },
        })
        routed.push({ note: note.id, action: effectiveDo, outcome: latest.outcome })
      } catch (err) {
        console.error('[orison] idle routing failed for note', note.id, effectiveDo, err)
      }
    }

    return routed
  }

  if (!process.env.NODE_TEST_CONTEXT) {
    const routingTimer = setInterval(() => {
      void tickRouting().catch((err) => console.error('[orison] routing tick failed', err))
    }, 60_000)
    routingTimer.unref()
    cleanups.push(() => clearInterval(routingTimer))
  }

  // Register a Vigil office if Vigil is already registered or once it finishes registering.
  let vigilOfficeRegistered = false
  function tryRegisterVigilOffice(): void {
    if (vigilOfficeRegistered || !core.services.vigil?.office) return
    vigilOfficeRegistered = true
    core.services.vigil.office({
      id: 'note-routing',
      label: 'Routing idle notes',
      description: 'Checks notes whose idle routing rule is due and runs each rule once per note version, opening an Altar card for anything external or awaiting a choice.',
      everyHours: 1,
      needsModel: false,
      order: 35,
      async run(ctx: any) {
        await ctx.breathe()
        const fired = await tickRouting(Date.now())
        return {
          did: fired.length > 0,
          summary: fired.length
            ? `Routed ${fired.length} idle ${fired.length === 1 ? 'note' : 'notes'}.`
            : 'No idle note is due for routing.',
        }
      },
    })
  }
  tryRegisterVigilOffice()
  if (!vigilOfficeRegistered) {
    cleanups.push(core.scroll.on('hub.started', () => tryRegisterVigilOffice()))
  }

  core.services.orison.act = actOnNote
  core.services.orison.tickRouting = tickRouting
  core.services.orison.registerAction = registerAction
  core.services.orison.actions = listActions
  core.services.orison.rules = getRules
  core.services.orison.setRules = setRules

  activeCleanup = () => {
    for (const off of cleanups) off()
    cleanups.length = 0
  }

  core.app.post('/api/notes/:id{.+}/act', async (c) => {
    await refreshWorkerIds()
    const body = await c.req.json().catch(() => ({})) as NoteActInput
    need(c.req.param('id'), c.get('actor'), 'owner')
    return c.json(seen(await actOnNote(c.req.param('id'), body, c.get('actor')), c.get('actor')))
  })

  // Who a note is shared with. PUT sets the whole list (its owner only); DELETE is the other person stepping out.
  core.app.put('/api/notes/:id{.+}/share', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(seen(setShares(c.req.param('id'), isPlainObject(body) ? body.people : undefined, c.get('actor')), c.get('actor')))
  })
  core.app.delete('/api/notes/:id{.+}/share', (c) => {
    leaveShare(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.post('/api/notes/:id{.+}/merge', async (c) => {
    const note = need(c.req.param('id'), c.get('actor'), 'view')
    const id = note.id
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    if (!isPlainObject(body) || typeof body.mine !== 'string') {
      throw new ToolError('mine must be a string', 400)
    }
    const baseRef = typeof body.base === 'string' && body.base.trim()
      ? body.base.trim()
      : typeof body.baseVersion === 'string' && body.baseVersion.trim()
        ? body.baseVersion.trim()
        : undefined
    const baseBody = baseRef ? findVersionBody(id, baseRef, note) : undefined
    const result = baseBody !== undefined
      ? mergeThreeWay(baseBody, body.mine, note.body)
      : conflictWhole(body.mine, note.body)
    return c.json(result)
  })

  core.app.post('/api/notes/:id{.+}/send', async (c) => {
    const body = await c.req.json().catch(() => ({})) as { output?: OutputMode }
    need(c.req.param('id'), c.get('actor'), 'owner')
    const note = await sendWithRouting(c.req.param('id'), c.get('actor'), { output: body?.output })
    return c.json(seen(note, c.get('actor')))
  })

  core.app.get('/api/notes/:id{.+}', (c) => {
    const note = need(c.req.param('id'), c.get('actor'), 'view')
    return c.json(detail(note, c.get('actor')))
  })

  core.app.put('/api/notes/:id{.+}', async (c) => {
    await refreshWorkerIds()
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const payload = isPlainObject(body) ? { ...body } : {}
    if (typeof payload.baseVersion !== 'string' || !payload.baseVersion.trim()) {
      const ifMatch = parseIfMatch(c.req.header('if-match'))
      if (ifMatch) payload.baseVersion = ifMatch
    }
    const actor = c.get('actor')
    let exists = false
    try { exists = !!getNote(c.req.param('id')) } catch { /* updateNote says what is wrong with the id */ }
    if (exists) {
      // Someone a note was shared with may change what it says. Where it is filed, and whether it is kept, stays its owner's.
      const a = access(need(c.req.param('id'), actor, 'edit'), actor)
      const OWNERS = ['kind', 'category', 'pinned', 'archived', 'notebook', 'project', 'remindAt', 'frontmatter']
      if (a !== 'owner' && OWNERS.some((k) => payload[k] !== undefined)) throw new ToolError('Only the person whose note this is may do that.', 403)
    }
    try {
      const note = updateNote(c.req.param('id'), payload, actor)
      return c.json(seen(note, actor))
    } catch (err) {
      if (err instanceof NoteConflictError) {
        return c.json({ error: err.message, current: err.current }, 409)
      }
      throw err
    }
  })

  core.app.delete('/api/notes/:id{.+}', (c) => {
    need(c.req.param('id'), c.get('actor'), 'owner')
    deleteNote(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  // Tools
  core.tools.register({
    name: 'orison.create',
    description: 'Create a new markdown note in Orison.',
    plugin: 'orison',
    palette: { title: 'New note', group: 'Notes' },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional note title' },
        body: { type: 'string', description: 'Markdown body of the note' },
        category: { type: 'string', description: 'Category (default: inbox)' },
        kind: { type: 'string', enum: ['thought', 'note', 'topic', 'work'], description: 'thought (default), note (kept and indexed), topic, work' },
        project: { type: 'string', description: 'Project id this note belongs to, if any' },
      },
      required: ['body'],
    },
    handler: (input, ctx) => {
      const note = createNote(input ?? {}, ctx.actor)
      const extra = { ...(input?.kind ? { kind: String(input.kind) } : {}), ...(input?.project ? { project: String(input.project) } : {}) }
      return Object.keys(extra).length ? updateNote(note.id, extra, ctx.actor) : note
    },
  })

  core.tools.register({
    name: 'orison.read',
    description: 'Read one note in full by its id (as returned by orison.search).',
    plugin: 'orison',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    handler: (input, ctx) => need(String(input?.id ?? ''), ctx.actor, 'view'),
  })

  core.tools.register({
    name: 'orison.append',
    description: 'Append text to an existing note (or today\'s daily note if id is omitted or "daily").',
    plugin: 'orison',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Note id without .md, or "daily" for today\'s daily note' },
        text: { type: 'string', description: 'Text to append' },
      },
      required: ['text'],
    },
    handler: (input, ctx) => {
      if (input?.id && input.id !== 'daily' && getNote(normalizeId(String(input.id)))) need(String(input.id), ctx.actor, 'edit')
      return appendNote(input?.id, input?.text, ctx.actor)
    },
  })

  core.tools.register({
    name: 'orison.search',
    description: 'Search notes by keyword and/or category.',
    plugin: 'orison',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Search query' },
        category: { type: 'string', description: 'Filter by category' },
        limit: { type: 'number', description: 'Maximum results to return' },
      },
    },
    handler: (input, ctx) => listNotes({ q: input?.q, category: input?.category, project: input?.project, limit: input?.limit }, ctx.actor),
  })
}
