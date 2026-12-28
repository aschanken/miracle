// Related: what belongs with what — hard links (1.0..0.6) and soft links (<0.5) across
// notes, plan rungs, specs, library docs, artifacts, and errands.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { Actor, Artifact, Errand, LibDoc, Note, PlanNode, ProjectDetail, ScrollEvent, Seal, Spec } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'
import {
  escapeLike,
  extractPathsFromText,
  extractRungFromLabel,
  extractTaskTrailers,
  extractTellingWords,
  extractWikilinks,
  normalizePath,
  pathsMatch,
  stripHtml,
  textMentionsPath,
} from './text.ts'

export type RelatedKind = 'note' | 'rung' | 'spec' | 'doc' | 'artifact' | 'errand'

export interface RelatedItem {
  kind: RelatedKind
  id: string
  title: string
  project?: string
  why: string
  weight: number
  href: string
}

export interface RelatedResult {
  items: RelatedItem[]
}

export interface RelatedOpts {
  /** Override clock (ms) for deterministic cache expiry tests. */
  now?: () => number
  /** Cache TTL in milliseconds (default 60_000). */
  ttlMs?: number
}

const VALID_KINDS = new Set<RelatedKind>(['note', 'rung', 'spec', 'doc', 'artifact', 'errand'])
const DEFAULT_TTL_MS = 60_000
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const CLOSE_TIME_HOURS = 168 // 7 days
const SOFT_WEIGHT_CAP = 0.48
const IGNORED_SCROLL_TYPES = new Set(['tool.called', 'tool.failed', 'hub.started', 'auth.login', 'auth.failed'])

let activeCleanup: (() => void) | null = null

interface EntityRef {
  kind: RelatedKind
  id: string
  project?: string
}

interface RungEntry {
  id: string // `${project}:${node.id}`
  project: string
  node: PlanNode
  updatedAt: string
}

interface SpecEntry {
  id: string // `${project}:${spec.id}`
  project: string
  spec: Spec
  updatedAt: string
}

interface ArtifactEntry {
  artifact: Artifact
  maker?: { errand?: string; conv?: string }
  inboxOutcomes: { kind: string; id?: string; label?: string }[]
}

interface ErrandEntry {
  errand: Errand
  baseBranch?: string
}

interface Snapshot {
  notes: Note[]
  notesById: Map<string, Note>
  notesByTitle: Map<string, string>
  projects: Map<string, ProjectDetail>
  rungs: Map<string, RungEntry>
  specs: Map<string, SpecEntry>
  docs: LibDoc[]
  docsById: Map<string, LibDoc>
  artifacts: ArtifactEntry[]
  artifactsById: Map<string, ArtifactEntry>
  errands: ErrandEntry[]
  errandsById: Map<string, ErrandEntry>
  sealFilesCache: Map<string, string[]>
  errandTaskTrailersCache: Map<string, string[]>
}

interface ResolvedTarget {
  kind: RelatedKind
  id: string
  title: string
  project?: string
  updatedAt?: string
  text: string
  note?: Note
  rung?: RungEntry
  spec?: SpecEntry
  doc?: LibDoc
  artifact?: ArtifactEntry
  errand?: ErrandEntry
}

interface CacheEntry {
  expiresAt: number
  items: RelatedItem[]
}

function roundWeight(w: number): number {
  return Math.round(w * 1000) / 1000
}

function parseKind(raw: unknown): RelatedKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!VALID_KINDS.has(s as RelatedKind)) {
    throw new ToolError('kind must be one of note, rung, spec, doc, artifact, errand.', 400)
  }
  return s as RelatedKind
}

function parseId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) throw new ToolError('id is required.', 400)
  return s
}

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT
  return Math.min(Math.floor(n), MAX_LIMIT)
}

function splitComposite(id: string, fallbackProject?: string): { project?: string; localId: string } {
  const colon = id.indexOf(':')
  if (colon > 0) {
    return { project: id.slice(0, colon), localId: id.slice(colon + 1) }
  }
  return { project: fallbackProject, localId: id }
}

function hrefFor(kind: RelatedKind, id: string, project?: string): string {
  switch (kind) {
    case 'note':
      return `/orison/${id.split('/').map(encodeURIComponent).join('/')}`
    case 'rung': {
      const { project: p, localId } = splitComposite(id, project)
      return p ? `/ladder/${encodeURIComponent(p)}?rung=${encodeURIComponent(localId)}` : '/ladder'
    }
    case 'spec': {
      const { project: p, localId } = splitComposite(id, project)
      return p ? `/ladder/${encodeURIComponent(p)}/specs#${encodeURIComponent(localId)}` : '/ladder'
    }
    case 'doc':
      return `/library?doc=${encodeURIComponent(id)}`
    case 'artifact':
      return `/epiphany/${encodeURIComponent(id)}`
    case 'errand':
      return `/errands/${encodeURIComponent(id)}`
  }
}

function parseSpecRef(ref: string): { specId: string; mustId?: string } | null {
  const clean = ref.trim()
  if (!clean) return null
  const hash = clean.indexOf('#')
  if (hash > 0) {
    return { specId: clean.slice(0, hash).trim(), mustId: clean.slice(hash + 1).trim() || undefined }
  }
  return { specId: clean }
}

function fileMtimeIso(filePath: string, fallback: string): string {
  try {
    const st = statSync(filePath)
    if (st.isFile()) return st.mtime.toISOString()
  } catch { /* fallback */ }
  return fallback
}

function safeTableExists(core: Core, table: string): boolean {
  try {
    return Boolean(
      core.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
    )
  } catch {
    return false
  }
}

function readArtifactYamlMeta(core: Core, id: string): { maker?: { errand?: string; conv?: string }; versions: number } {
  // A project's artifacts live in the project, not in the hub's data folder: Epiphany knows where.
  try {
    const at = core.services.epiphany?.locate?.(id)
    if (at) return { ...(at.maker && (at.maker.errand || at.maker.conv) ? { maker: at.maker } : {}), versions: at.versions.length }
  } catch { /* fall back to the data folder */ }
  const dataDir = core.config.dataDir
  try {
    const file = join(resolve(dataDir, 'artifacts'), id, 'artifact.yaml')
    if (!existsSync(file)) return { versions: 0 }
    const parsed = parseYaml(readFileSync(file, 'utf8')) as any
    if (!parsed || typeof parsed !== 'object') return { versions: 0 }
    const maker = parsed.maker && typeof parsed.maker === 'object'
      ? {
          ...(typeof parsed.maker.errand === 'string' && parsed.maker.errand ? { errand: parsed.maker.errand } : {}),
          ...(typeof parsed.maker.conv === 'string' && parsed.maker.conv ? { conv: parsed.maker.conv } : {}),
        }
      : undefined
    const versions = Array.isArray(parsed.versions) ? parsed.versions.length : 0
    return {
      ...(maker && (maker.errand || maker.conv) ? { maker } : {}),
      versions,
    }
  } catch {
    return { versions: 0 }
  }
}

function readArtifactText(core: Core, artifact: Artifact): string {
  if (!artifact.versions) return ''
  try {
    const html = core.services.epiphany?.readHtml?.(artifact.id)
    if (typeof html === 'string') return stripHtml(html).slice(0, 6000)
  } catch { /* fall back to the data folder */ }
  const dataDir = core.config.dataDir
  try {
    const file = join(resolve(dataDir, 'artifacts'), artifact.id, `v${artifact.versions}`, 'index.html')
    if (!existsSync(file)) return ''
    return stripHtml(readFileSync(file, 'utf8')).slice(0, 6000)
  } catch {
    return ''
  }
}

/** Extract all entity references carried by a single Scroll event. */
function extractEventEntities(ev: ScrollEvent): EntityRef[] {
  const out: EntityRef[] = []
  const seen = new Set<string>()
  const add = (kind: RelatedKind, id: string, project?: string) => {
    const clean = id.trim()
    if (!clean) return
    const key = `${kind}:${clean}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ kind, id: clean, ...(project ? { project } : {}) })
  }

  const data = (ev.data && typeof ev.data === 'object' ? ev.data : {}) as Record<string, unknown>
  const project = ev.project || (typeof data.project === 'string' && data.project.trim() ? data.project.trim() : undefined)

  // Errand refs
  if (typeof ev.errand === 'string' && ev.errand.trim()) add('errand', ev.errand, project)
  if (typeof data.errand === 'string' && data.errand.trim()) add('errand', data.errand, project)

  // Note refs
  if (typeof data.note === 'string' && data.note.trim()) add('note', data.note, project)
  if (typeof data.linkedNote === 'string' && data.linkedNote.trim()) add('note', data.linkedNote, project)

  // Artifact refs
  if (typeof data.artifact === 'string' && data.artifact.trim()) add('artifact', data.artifact, project)

  // Doc refs
  if (typeof data.doc === 'string' && data.doc.trim()) add('doc', data.doc, project)

  // Rung refs
  const rawNode = typeof data.node === 'string' && data.node.trim()
    ? data.node.trim()
    : typeof data.rung === 'string' && data.rung.trim()
      ? data.rung.trim()
      : undefined
  if (rawNode) {
    const composite = rawNode.includes(':') ? rawNode : project ? `${project}:${rawNode}` : rawNode
    add('rung', composite, project)
  }

  // Spec refs
  if (typeof data.spec === 'string' && data.spec.trim()) {
    const rawSpec = data.spec.trim().replace(/#S-\d+$/i, '')
    const composite = rawSpec.includes(':') ? rawSpec : project ? `${project}:${rawSpec}` : rawSpec
    add('spec', composite, project)
  }

  // Outcome refs (note.acted, note.routed, note.output, artifact.submitted)
  const outcome = data.outcome && typeof data.outcome === 'object' ? (data.outcome as Record<string, unknown>) : undefined
  if (outcome && typeof outcome.kind === 'string') {
    const oid = typeof outcome.id === 'string' ? outcome.id.trim() : ''
    const olabel = typeof outcome.label === 'string' ? outcome.label : ''
    if (outcome.kind === 'errand' && oid) {
      add('errand', oid, project)
    } else if (outcome.kind === 'artifact' && oid) {
      add('artifact', oid, project)
    } else if (outcome.kind === 'note' && oid) {
      add('note', oid, project)
    } else if (outcome.kind === 'reply' && oid && oid !== 'voice' && !oid.startsWith('senior:')) {
      add('note', oid, project)
    } else if (outcome.kind === 'plan') {
      const rungId = (typeof outcome.node === 'string' && outcome.node.trim()) || extractRungFromLabel(olabel)
      const proj = oid || project
      if (rungId) {
        add('rung', proj ? `${proj}:${rungId}` : rungId, proj)
      }
    }
  }

  return out
}

function scrollLinkReason(
  evType: string,
  fromKind: RelatedKind,
  toKind: RelatedKind,
): { weight: number; why: string } {
  if (evType === 'note.sent' || evType === 'note.acted' || evType === 'note.routed' || evType === 'routed') {
    if (fromKind === 'note' && toKind === 'errand') return { weight: 0.92, why: 'sent to this errand' }
    if (fromKind === 'errand' && toKind === 'note') return { weight: 0.92, why: 'sent from this note' }
    if (fromKind === 'note' && toKind === 'rung') return { weight: 0.92, why: 'sent to this step' }
    if (fromKind === 'rung' && toKind === 'note') return { weight: 0.92, why: 'sent from this note' }
    if (fromKind === 'note' && toKind === 'artifact') return { weight: 0.92, why: 'made from this note' }
    if (fromKind === 'artifact' && toKind === 'note') return { weight: 0.92, why: 'made from this note' }
    return { weight: 0.9, why: 'routed together' }
  }
  if (evType === 'artifact.created') {
    if ((fromKind === 'artifact' && toKind === 'errand') || (fromKind === 'errand' && toKind === 'artifact')) {
      return { weight: 0.95, why: 'made by this errand' }
    }
  }
  if (evType === 'artifact.submitted') {
    if (fromKind === 'artifact' && toKind === 'errand') return { weight: 0.92, why: 'submitted into this errand' }
    if (fromKind === 'errand' && toKind === 'artifact') return { weight: 0.92, why: 'submitted into this errand' }
    if (fromKind === 'artifact' && toKind === 'note') return { weight: 0.92, why: 'created from this page' }
    if (fromKind === 'note' && toKind === 'artifact') return { weight: 0.92, why: 'submitted from this page' }
  }
  if (evType === 'gather.done') {
    if (fromKind === 'note' && toKind === 'artifact') return { weight: 0.94, why: 'gathered into this page' }
    if (fromKind === 'artifact' && toKind === 'note') return { weight: 0.94, why: 'gathered from this note' }
  }
  if (evType === 'note.output') {
    if (fromKind === 'note' && toKind === 'artifact') return { weight: 0.92, why: 'made from this note' }
    if (fromKind === 'artifact' && toKind === 'note') return { weight: 0.92, why: 'made from this note' }
    if (fromKind === 'note' && toKind === 'note') return { weight: 0.92, why: 'reply to this note' }
  }
  return { weight: 0.72, why: 'named together in Scroll' }
}

function rowToScrollEvent(r: any): ScrollEvent {
  let data: Record<string, unknown> | undefined
  if (r.data) {
    try { data = JSON.parse(r.data) } catch { data = undefined }
  }
  return {
    id: Number(r.id),
    ts: String(r.ts),
    type: String(r.type),
    actor: { kind: r.actor_kind, id: r.actor_id, ...(r.actor_name ? { name: r.actor_name } : {}) },
    project: r.project ?? undefined,
    errand: r.errand ?? undefined,
    summary: String(r.summary ?? ''),
    data,
  }
}

export function register(core: Core, opts: RelatedOpts = {}): void {
  activeCleanup?.()
  activeCleanup = null

  const clock = opts.now ?? Date.now
  const ttlMs = typeof opts.ttlMs === 'number' && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_TTL_MS

  const cache = new Map<string, CacheEntry>()
  let cacheHits = 0
  let cacheMisses = 0

  function actorCachePrefix(actor?: Actor): string {
    if (!actor || actor.kind === 'system') return 'sys'
    const vUser = voiceUserOf(actor)
    if (vUser) return `you:${vUser.toLowerCase()}`
    if (actor.kind === 'you') return `you:${actor.id.toLowerCase()}:${actor.role ?? 'owner'}`
    return 'hub'
  }

  function isHubAdmin(actor?: Actor): boolean {
    if (!actor || actor.kind === 'system') return true
    if (isOwner(actor)) return true
    if (actor.kind === 'agent' && !voiceUserOf(actor)) return true
    return false
  }
  function invalidateKeys(refs: EntityRef[], ev?: ScrollEvent): void {
    if (cache.size === 0) return

    const matchesKey = (kind: RelatedKind, id: string): boolean => {
      for (const ref of refs) {
        if (ref.kind !== kind) continue
        if (ref.id === id) return true
        if (kind === 'rung' || kind === 'spec') {
          const a = splitComposite(ref.id, ref.project)
          const b = splitComposite(id)
          if (a.localId === b.localId && (!a.project || !b.project || a.project === b.project)) {
            return true
          }
        }
      }
      return false
    }

    for (const [key, entry] of cache) {
      const bareKey = key.includes('::') ? key.slice(key.indexOf('::') + 2) : key
      const sep = bareKey.indexOf(':')
      const kKind = bareKey.slice(0, sep) as RelatedKind
      const kId = bareKey.slice(sep + 1)

      if (matchesKey(kKind, kId)) {
        cache.delete(key)
        continue
      }
      // Also drop cached entries whose current related items reference the changed entity.
      if (entry.items.some((item) => matchesKey(item.kind, item.id))) {
        cache.delete(key)
      }
    }

    // If a note was saved/created with [[wikilinks]], drop cached entries for notes it links to.
    if (ev && (ev.type === 'note.created' || ev.type === 'note.saved' || ev.type === 'note.shared' || ev.type === 'note.unshared')) {
      const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
      if (noteId && core.services.orison?.get) {
        try {
          const note = core.services.orison.get(noteId) as Note | undefined
          if (note) {
            const linkedNames = new Set(extractWikilinks(note.body).map((s) => s.toLowerCase()))
            if (linkedNames.size > 0) {
              const allNotes: Note[] = core.services.orison?.every?.() ?? core.services.orison?.all?.() ?? []
              for (const other of allNotes) {
                if (linkedNames.has(other.id.toLowerCase()) || linkedNames.has(other.title.toLowerCase())) {
                  for (const k of cache.keys()) {
                    if (k.endsWith(`::note:${other.id}`) || k === `note:${other.id}`) cache.delete(k)
                  }
                }
              }
            }
          }
        } catch { /* ignore */ }
      }
    }

    // Reindexing the library or sharing artifacts/docs refreshes cached graph entries.
    if (ev?.type === 'library.reindexed' || ev?.type?.startsWith('library.doc.') || ev?.type?.startsWith('artifact.person.')) {
      cache.clear()
    }
  }

  const offScroll = core.scroll.on('*', (ev: ScrollEvent) => {
    if (IGNORED_SCROLL_TYPES.has(ev.type)) return
    const refs = extractEventEntities(ev)
    if (refs.length > 0 || ev.type === 'library.reindexed') {
      invalidateKeys(refs, ev)
    }
  })

  function dispose(): void {
    offScroll()
    cache.clear()
  }
  activeCleanup = dispose

  // ── Snapshot assembly (lazy service lookups) ───────────────────────────────
  function buildSnapshot(actor?: Actor): Snapshot {
    const notes: Note[] = []
    const notesById = new Map<string, Note>()
    const notesByTitle = new Map<string, string>()
    try {
      const allNotes = core.services.orison?.all?.(actor)
      if (Array.isArray(allNotes)) {
        for (const n of allNotes as Note[]) {
          notes.push(n)
          notesById.set(n.id, n)
          notesByTitle.set(n.id.toLowerCase(), n.id)
          if (!notesByTitle.has(n.title.toLowerCase())) {
            notesByTitle.set(n.title.toLowerCase(), n.id)
          }
        }
      }
    } catch { /* orison unavailable */ }

    const projects = new Map<string, ProjectDetail>()
    const rungs = new Map<string, RungEntry>()
    const specs = new Map<string, SpecEntry>()
    try {
      const list = core.services.ladder?.list?.(actor)
      if (Array.isArray(list)) {
        for (const p of list) {
          if (!p?.id) continue
          let detail: ProjectDetail | undefined
          try {
            detail = core.services.ladder?.get?.(p.id)
          } catch {
            detail = undefined
          }
          if (!detail) continue
          projects.set(detail.id, detail)
          for (const node of detail.plan ?? []) {
            const cid = `${detail.id}:${node.id}`
            const updatedAt = fileMtimeIso(join(detail.path, '.project', 'plan', `${node.id}.md`), detail.updatedAt)
            rungs.set(cid, { id: cid, project: detail.id, node, updatedAt })
          }
          for (const spec of detail.specs ?? []) {
            const cid = `${detail.id}:${spec.id}`
            const updatedAt = fileMtimeIso(join(detail.path, '.project', 'specs', `${spec.id}.md`), detail.updatedAt)
            specs.set(cid, { id: cid, project: detail.id, spec, updatedAt })
          }
        }
      }
    } catch { /* ladder unavailable */ }

    const docs: LibDoc[] = []
    const docsById = new Map<string, LibDoc>()
    try {
      const lib = core.services.scriptorium ?? core.services.lector
      const listed = lib?.listDocs?.({}, actor)
      if (Array.isArray(listed)) {
        for (const d of listed as LibDoc[]) {
          docs.push(d)
          docsById.set(d.id, d)
        }
      }
    } catch { /* scriptorium unavailable */ }

    const inboxByArtifact = new Map<string, { kind: string; id?: string; label?: string }[]>()
    if (safeTableExists(core, 'epiphany_inbox')) {
      try {
        const rows = core.db.prepare(
          'SELECT artifact_id, outcome_json FROM epiphany_inbox WHERE outcome_json IS NOT NULL',
        ).all() as any[]
        for (const r of rows) {
          try {
            const parsed = JSON.parse(r.outcome_json)
            if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') {
              const list = inboxByArtifact.get(r.artifact_id) ?? []
              list.push(parsed)
              inboxByArtifact.set(r.artifact_id, list)
            }
          } catch { /* ignore malformed outcome */ }
        }
      } catch { /* ignore */ }
    }

    const artifacts: ArtifactEntry[] = []
    const artifactsById = new Map<string, ArtifactEntry>()
    try {
      const listed = core.services.epiphany?.list?.(undefined, actor)
      if (Array.isArray(listed)) {
        for (const art of listed as Artifact[]) {
          const meta = readArtifactYamlMeta(core, art.id)
          const entry: ArtifactEntry = {
            artifact: art,
            maker: meta.maker,
            inboxOutcomes: inboxByArtifact.get(art.id) ?? [],
          }
          artifacts.push(entry)
          artifactsById.set(art.id, entry)
        }
      }
    } catch { /* epiphany unavailable */ }

    const baseBranches = new Map<string, string>()
    if (safeTableExists(core, 'errands')) {
      try {
        const rows = core.db.prepare('SELECT id, base_branch FROM errands WHERE base_branch IS NOT NULL').all() as any[]
        for (const r of rows) {
          if (typeof r.base_branch === 'string' && r.base_branch) {
            baseBranches.set(r.id, r.base_branch)
          }
        }
      } catch { /* ignore */ }
    }

    const errands: ErrandEntry[] = []
    const errandsById = new Map<string, ErrandEntry>()
    const admin = isHubAdmin(actor)
    try {
      const listed = core.services.ophanim?.list?.()
      if (Array.isArray(listed)) {
        for (const e of listed as Errand[]) {
          if (!admin && !projects.has(e.project)) continue
          const entry: ErrandEntry = { errand: e, baseBranch: baseBranches.get(e.id) }
          errands.push(entry)
          errandsById.set(e.id, entry)
        }
      }
    } catch { /* ophanim unavailable */ }

    return {
      notes,
      notesById,
      notesByTitle,
      projects,
      rungs,
      specs,
      docs,
      docsById,
      artifacts,
      artifactsById,
      errands,
      errandsById,
      sealFilesCache: new Map(),
      errandTaskTrailersCache: new Map(),
    }
  }

  function resolveNoteId(snap: Snapshot, rawId: string): Note | undefined {
    const clean = rawId.trim().replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')
    return snap.notesById.get(clean)
  }

  function resolveRung(snap: Snapshot, rawId: string, hintProject?: string): RungEntry | undefined {
    const trimmed = rawId.trim()
    if (!trimmed) return undefined
    const direct = snap.rungs.get(trimmed)
    if (direct) return direct

    const slash = trimmed.indexOf('/')
    if (slash > 0) {
      const bySlash = snap.rungs.get(`${trimmed.slice(0, slash)}:${trimmed.slice(slash + 1)}`)
      if (bySlash) return bySlash
    }
    if (hintProject) {
      const byHint = snap.rungs.get(`${hintProject}:${trimmed}`)
      if (byHint) return byHint
    }
    for (const r of snap.rungs.values()) {
      if (r.node.id === trimmed) return r
    }
    return undefined
  }

  function resolveSpec(snap: Snapshot, rawId: string, hintProject?: string): SpecEntry | undefined {
    const trimmed = rawId.trim().replace(/#S-\d+$/i, '')
    if (!trimmed) return undefined
    const direct = snap.specs.get(trimmed)
    if (direct) return direct

    const slash = trimmed.indexOf('/')
    if (slash > 0) {
      const bySlash = snap.specs.get(`${trimmed.slice(0, slash)}:${trimmed.slice(slash + 1)}`)
      if (bySlash) return bySlash
    }
    if (hintProject) {
      const byHint = snap.specs.get(`${hintProject}:${trimmed}`)
      if (byHint) return byHint
    }
    for (const s of snap.specs.values()) {
      if (s.spec.id === trimmed) return s
    }
    return undefined
  }

  function resolveTarget(snap: Snapshot, kind: RelatedKind, rawId: string, hintProject?: string, actor?: Actor): ResolvedTarget | null {
    switch (kind) {
      case 'note': {
        const note = resolveNoteId(snap, rawId)
        if (!note) return null
        return {
          kind: 'note',
          id: note.id,
          title: note.title,
          project: note.project,
          updatedAt: note.updatedAt,
          text: `${note.body}\n${note.tags.join(' ')}`,
          note,
        }
      }
      case 'rung': {
        const rung = resolveRung(snap, rawId, hintProject)
        if (!rung) return null
        return {
          kind: 'rung',
          id: rung.id,
          title: rung.node.title,
          project: rung.project,
          updatedAt: rung.updatedAt,
          text: `${rung.node.outcome}\n${rung.node.body}`,
          rung,
        }
      }
      case 'spec': {
        const spec = resolveSpec(snap, rawId, hintProject)
        if (!spec) return null
        return {
          kind: 'spec',
          id: spec.id,
          title: spec.spec.title,
          project: spec.project,
          updatedAt: spec.updatedAt,
          text: `${spec.spec.body}\n${spec.spec.musts.map((m) => m.text).join('\n')}`,
          spec,
        }
      }
      case 'doc': {
        const doc = snap.docsById.get(rawId)
        if (!doc) return null
        let body = ''
        try {
          const lib = core.services.scriptorium ?? core.services.lector
          const detail = lib?.getDoc?.(doc.id, actor)
          if (typeof detail?.body === 'string') body = detail.body
        } catch { /* ignore */ }
        return {
          kind: 'doc',
          id: doc.id,
          title: doc.title,
          project: doc.source === 'project' ? doc.scope : undefined,
          updatedAt: doc.updatedAt,
          text: body,
          doc,
        }
      }
      case 'artifact': {
        const art = snap.artifactsById.get(rawId)
        if (!art) return null
        return {
          kind: 'artifact',
          id: art.artifact.id,
          title: art.artifact.title,
          project: art.artifact.scope !== 'global' ? art.artifact.scope : undefined,
          updatedAt: art.artifact.updatedAt,
          text: readArtifactText(core, art.artifact),
          artifact: art,
        }
      }
      case 'errand': {
        const err = snap.errandsById.get(rawId)
        if (!err) return null
        return {
          kind: 'errand',
          id: err.errand.id,
          title: err.errand.title,
          project: err.errand.project,
          updatedAt: err.errand.updatedAt,
          text: `${err.errand.brief}\n${err.errand.summary ?? ''}\n${err.errand.seal?.diffSummary ?? ''}`,
          errand: err,
        }
      }
    }
  }

  /** Extract file paths touched by an errand's Seal (seal.files, seal.diffSummary, seal.json, git diff). */
  function getSealFiles(snap: Snapshot, entry: ErrandEntry): string[] {
    const cached = snap.sealFilesCache.get(entry.errand.id)
    if (cached) return cached

    const files = new Set<string>()
    const addFromSeal = (seal: (Seal & { files?: unknown }) | undefined) => {
      if (!seal) return
      if (Array.isArray(seal.files)) {
        for (const f of seal.files) {
          if (typeof f === 'string' && f.trim()) files.add(normalizePath(f))
        }
      }
      if (typeof seal.diffSummary === 'string' && seal.diffSummary) {
        for (const p of extractPathsFromText(seal.diffSummary)) files.add(p)
      }
    }

    addFromSeal(entry.errand.seal as (Seal & { files?: unknown }) | undefined)

    // Also inspect persisted seal.json if present (may include extra file metadata).
    const proj = snap.projects.get(entry.errand.project)
    const sealPaths = [
      join(core.config.dataDir, 'errands', entry.errand.id, 'seal.json'),
      ...(proj ? [join(proj.path, '.project', 'errands', entry.errand.id, 'seal.json')] : []),
    ]
    for (const sp of sealPaths) {
      if (!existsSync(sp)) continue
      try {
        const parsed = JSON.parse(readFileSync(sp, 'utf8'))
        addFromSeal(parsed)
      } catch { /* ignore */ }
    }

    // If the errand has a git branch in a registered git repo, read changed file names directly.
    if (entry.errand.branch && proj?.path && existsSync(join(proj.path, '.git'))) {
      const base = entry.baseBranch || 'main'
      let gitOut = ''
      try {
        gitOut = execFileSync('git', ['-C', proj.path, 'diff', '--name-only', `${base}...${entry.errand.branch}`], {
          timeout: 2000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
      } catch { /* ignore */ }
      if (!gitOut) {
        // After a merge, base...branch can be empty; inspect the branch tip commit instead.
        try {
          gitOut = execFileSync('git', ['-C', proj.path, 'diff-tree', '--no-commit-id', '--name-only', '-r', entry.errand.branch], {
            timeout: 2000,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim()
        } catch { /* ignore */ }
      }
      if (gitOut) {
        for (const line of gitOut.split('\n')) {
          const norm = normalizePath(line)
          if (norm) files.add(norm)
        }
      }
    }

    const result = [...files]
    snap.sealFilesCache.set(entry.errand.id, result)
    return result
  }

  /** Extract `Task: <nodeId>` trailers associated with an errand (brief, summary, seal, git branch commits). */
  function getErrandTaskTrailers(snap: Snapshot, entry: ErrandEntry): string[] {
    const cached = snap.errandTaskTrailersCache.get(entry.errand.id)
    if (cached) return cached

    const found = new Set<string>()
    for (const src of [entry.errand.brief, entry.errand.summary ?? '', entry.errand.seal?.diffSummary ?? '']) {
      for (const t of extractTaskTrailers(src)) found.add(t)
    }

    const proj = snap.projects.get(entry.errand.project)
    if (entry.errand.branch && proj?.path && existsSync(join(proj.path, '.git'))) {
      try {
        const log = execFileSync('git', ['-C', proj.path, 'log', '-n', '5', '--format=%B', entry.errand.branch], {
          timeout: 2000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        for (const t of extractTaskTrailers(log)) found.add(t)
      } catch { /* ignore */ }
    }

    const result = [...found]
    snap.errandTaskTrailersCache.set(entry.errand.id, result)
    return result
  }

  function sealTouchesDoc(snap: Snapshot, err: ErrandEntry, doc: LibDoc): boolean {
    if (doc.source === 'project' && doc.scope !== err.errand.project) return false
    const sealFiles = getSealFiles(snap, err)
    for (const sf of sealFiles) {
      if (pathsMatch(sf, doc.path)) return true
    }
    // Also match root-level doc paths (like `README.md`) mentioned directly in Seal diffSummary.
    const summary = err.errand.seal?.diffSummary
    if (summary && textMentionsPath(summary, doc.path)) return true
    return false
  }

  /** Query Scroll rows that may mention the target entity. */
  function queryScrollForTarget(target: ResolvedTarget): ScrollEvent[] {
    const { localId } = splitComposite(target.id, target.project)
    const pattern = `%${escapeLike(localId)}%`
    try {
      const rows = target.kind === 'errand'
        ? core.db.prepare(
            "SELECT * FROM scroll WHERE errand = ? OR data LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 300",
          ).all(target.id, pattern)
        : core.db.prepare(
            "SELECT * FROM scroll WHERE data LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 300",
          ).all(pattern)
      return (rows as any[]).map(rowToScrollEvent)
    } catch {
      return []
    }
  }

  function entityMatchesTarget(ref: EntityRef, target: ResolvedTarget): boolean {
    if (ref.kind !== target.kind) return false
    if (ref.id === target.id) return true
    if (ref.kind === 'rung' || ref.kind === 'spec') {
      const a = splitComposite(ref.id, ref.project)
      const b = splitComposite(target.id, target.project)
      if (a.localId !== b.localId) return false
      return !a.project || !b.project || a.project === b.project
    }
    return false
  }

  function docProjectFor(snap: Snapshot, doc: LibDoc): string | undefined {
    if (doc.source === 'project') return doc.scope
    if (doc.source === 'note') {
      const noteId = doc.path.replace(/\.md$/i, '')
      return snap.notesById.get(noteId)?.project
    }
    return undefined
  }

  // ── Core computation ───────────────────────────────────────────────────────
  function computeRelated(kind: RelatedKind, rawId: string, hintProject?: string, actor?: Actor): { canonicalKey: string; items: RelatedItem[] } | null {
    const snap = buildSnapshot(actor)
    const target = resolveTarget(snap, kind, rawId, hintProject, actor)
    if (!target) return null

    const best = new Map<string, RelatedItem>()

    const addItem = (
      itemKind: RelatedKind,
      itemId: string,
      title: string,
      project: string | undefined,
      why: string,
      weight: number,
    ) => {
      if (itemKind === target.kind && itemId === target.id) return
      // Avoid linking a note to its own Scriptorium reference-note mirror.
      if (target.kind === 'note' && itemKind === 'doc') {
        const d = snap.docsById.get(itemId)
        if (d?.source === 'note' && normalizePath(d.path) === normalizePath(`${target.id}.md`)) return
      }
      if (target.kind === 'doc' && itemKind === 'note' && target.doc?.source === 'note') {
        if (normalizePath(target.doc.path) === normalizePath(`${itemId}.md`)) return
      }

      const key = `${itemKind}:${itemId}`
      const cleanWeight = roundWeight(weight)
      const prev = best.get(key)
      if (!prev || cleanWeight > prev.weight) {
        best.set(key, {
          kind: itemKind,
          id: itemId,
          title,
          ...(project ? { project } : {}),
          why,
          weight: cleanWeight,
          href: hrefFor(itemKind, itemId, project),
        })
      }
    }

    const addResolved = (ref: EntityRef, why: string, weight: number) => {
      const resolved = resolveTarget(snap, ref.kind, ref.id, ref.project ?? target.project)
      if (!resolved) return
      addItem(resolved.kind, resolved.id, resolved.title, resolved.project, why, weight)
    }

    // ── 1. HARD LINKS (weight 0.60 .. 1.00) ──────────────────────────────────

    // 1a. Note [[wikilinks]], backlinks, reply_to, outcome, gather, Task: trailers
    if (target.kind === 'note' && target.note) {
      const note = target.note
      for (const linkText of extractWikilinks(note.body)) {
        const destId = snap.notesByTitle.get(linkText.toLowerCase())
        if (destId && destId !== note.id) {
          const dest = snap.notesById.get(destId)
          if (dest) addItem('note', dest.id, dest.title, dest.project, 'linked from this note', 0.95)
        }
      }

      const myNames = new Set([note.id.toLowerCase(), note.title.toLowerCase()])
      for (const other of snap.notes) {
        if (other.id === note.id) continue
        if (extractWikilinks(other.body).some((l) => myNames.has(l.toLowerCase()))) {
          addItem('note', other.id, other.title, other.project, 'links to this note', 0.95)
        }
        if (typeof other.frontmatter.reply_to === 'string' && other.frontmatter.reply_to === note.id) {
          addItem('note', other.id, other.title, other.project, 'reply to this note', 0.92)
        }
      }

      if (typeof note.frontmatter.reply_to === 'string') {
        const orig = snap.notesById.get(note.frontmatter.reply_to)
        if (orig) addItem('note', orig.id, orig.title, orig.project, 'replied from this note', 0.92)
      }

      if (note.gather?.artifact) {
        const art = snap.artifactsById.get(note.gather.artifact)
        if (art) {
          addItem('artifact', art.artifact.id, art.artifact.title, art.artifact.scope !== 'global' ? art.artifact.scope : undefined, 'gathered into this page', 0.95)
        }
      }

      if (typeof note.frontmatter.artifact === 'string') {
        const art = snap.artifactsById.get(note.frontmatter.artifact)
        if (art) {
          addItem('artifact', art.artifact.id, art.artifact.title, art.artifact.scope !== 'global' ? art.artifact.scope : undefined, 'submitted from this page', 0.94)
        }
      }

      if (note.outcome) {
        if (note.outcome.kind === 'errand' && note.outcome.id) {
          const err = snap.errandsById.get(note.outcome.id)
          if (err) addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'sent to this errand', 0.95)
        } else if (note.outcome.kind === 'artifact' && note.outcome.id) {
          const art = snap.artifactsById.get(note.outcome.id)
          if (art) addItem('artifact', art.artifact.id, art.artifact.title, art.artifact.scope !== 'global' ? art.artifact.scope : undefined, 'made from this note', 0.94)
        } else if (note.outcome.kind === 'plan') {
          const rungLocal = extractRungFromLabel(note.outcome.label)
          const proj = note.outcome.id || note.project
          if (rungLocal) {
            const rung = resolveRung(snap, rungLocal, proj)
            if (rung) addItem('rung', rung.id, rung.node.title, rung.project, 'sent to this step', 0.94)
          }
        } else if (note.outcome.kind === 'reply' && note.outcome.id) {
          const linked = snap.notesById.get(note.outcome.id)
          if (linked) addItem('note', linked.id, linked.title, linked.project, 'reply to this note', 0.92)
        }
      }

      for (const taskId of extractTaskTrailers(note.body)) {
        const rung = resolveRung(snap, taskId, note.project)
        if (rung) addItem('rung', rung.id, rung.node.title, rung.project, 'mentions this step', 0.88)
      }

      // Artifacts whose inbox outcome created this note
      for (const art of snap.artifacts) {
        if (art.inboxOutcomes.some((o) => o.kind === 'note' && o.id === note.id)) {
          addItem('artifact', art.artifact.id, art.artifact.title, art.artifact.scope !== 'global' ? art.artifact.scope : undefined, 'submitted from this page', 0.94)
        }
      }
    }

    // 1b. Rung hard links: errands (direct + Task: trailers), specs & musts, notes sent/acted to rung, parent/child/after
    if (target.kind === 'rung' && target.rung) {
      const rung = target.rung
      const proj = snap.projects.get(rung.project)

      // Errands linked directly or via Task: trailer
      for (const err of snap.errands) {
        if (err.errand.project !== rung.project) continue
        if (err.errand.node === rung.node.id || rung.node.errand === err.errand.id) {
          addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'errand for this step', 1.0)
        } else if (getErrandTaskTrailers(snap, err).includes(rung.node.id)) {
          addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'references this step', 0.88)
        }
      }
      if (rung.node.errand) {
        const err = snap.errandsById.get(rung.node.errand)
        if (err) addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'errand for this step', 1.0)
      }

      // Specs cited by this rung (and its musts)
      const mustsBySpec = new Map<string, string[]>()
      for (const ref of rung.node.specs ?? []) {
        const parsed = parseSpecRef(ref)
        if (!parsed) continue
        const list = mustsBySpec.get(parsed.specId) ?? []
        if (parsed.mustId && !list.includes(parsed.mustId)) list.push(parsed.mustId)
        mustsBySpec.set(parsed.specId, list)
      }
      for (const [specId, musts] of mustsBySpec) {
        const spec = snap.specs.get(`${rung.project}:${specId}`)
        if (spec) {
          const why = musts.length ? `delivers ${musts.join(', ')} of this spec` : 'cites this spec'
          addItem('spec', spec.id, spec.spec.title, spec.project, why, 0.95)
        }
      }

      // Notes sent/acted to this rung or referencing via Task: trailer
      for (const note of snap.notes) {
        if (note.outcome?.kind === 'plan') {
          const labelRung = extractRungFromLabel(note.outcome.label)
          const outcomeProj = note.outcome.id || note.project
          if (labelRung === rung.node.id && (!outcomeProj || outcomeProj === rung.project)) {
            addItem('note', note.id, note.title, note.project, 'sent from this note', 0.94)
          }
        }
        if (extractTaskTrailers(note.body).includes(rung.node.id) && (!note.project || note.project === rung.project)) {
          addItem('note', note.id, note.title, note.project, 'mentions this step', 0.88)
        }
      }

      // Parent / child / after dependency rungs and sibling rungs sharing a spec
      if (proj) {
        for (const other of proj.plan ?? []) {
          if (other.id === rung.node.id) continue
          const oid = `${proj.id}:${other.id}`
          if (rung.node.parent === other.id) {
            addItem('rung', oid, other.title, proj.id, 'parent step', 0.75)
          } else if (other.parent === rung.node.id) {
            addItem('rung', oid, other.title, proj.id, 'child step', 0.75)
          } else if (rung.node.after === other.id) {
            addItem('rung', oid, other.title, proj.id, 'depends on this step', 0.75)
          } else if (other.after === rung.node.id) {
            addItem('rung', oid, other.title, proj.id, 'blocks this step', 0.75)
          } else if (mustsBySpec.size > 0) {
            const sharedSpec = (other.specs ?? []).map(parseSpecRef).find((p) => p && mustsBySpec.has(p.specId))
            if (sharedSpec) {
              addItem('rung', oid, other.title, proj.id, `shares spec ${sharedSpec.specId}`, 0.65)
            }
          }
        }
      }
    }

    // 1c. Spec hard links: rungs citing this spec/musts, errands working those rungs
    if (target.kind === 'spec' && target.spec) {
      const spec = target.spec
      const proj = snap.projects.get(spec.project)
      const citingNodes = new Map<string, string[]>()

      for (const must of spec.spec.musts ?? []) {
        for (const nodeId of must.claimedBy ?? []) {
          const list = citingNodes.get(nodeId) ?? []
          if (!list.includes(must.id)) list.push(must.id)
          citingNodes.set(nodeId, list)
        }
      }
      if (proj) {
        for (const node of proj.plan ?? []) {
          for (const ref of node.specs ?? []) {
            const parsed = parseSpecRef(ref)
            if (!parsed || parsed.specId !== spec.spec.id) continue
            const list = citingNodes.get(node.id) ?? []
            if (parsed.mustId && !list.includes(parsed.mustId)) list.push(parsed.mustId)
            citingNodes.set(node.id, list)
          }
        }
      }

      for (const [nodeId, musts] of citingNodes) {
        const rung = snap.rungs.get(`${spec.project}:${nodeId}`)
        if (!rung) continue
        const why = musts.length ? `delivers ${musts.join(', ')}` : 'cites this spec'
        addItem('rung', rung.id, rung.node.title, rung.project, why, 0.95)

        // Errands implementing this rung
        for (const err of snap.errands) {
          if (err.errand.project !== spec.project) continue
          if (err.errand.node === nodeId || rung.node.errand === err.errand.id || getErrandTaskTrailers(snap, err).includes(nodeId)) {
            const eWhy = musts.length ? `implements ${musts.join(', ')} (step ${nodeId})` : `implements step ${nodeId}`
            addItem('errand', err.errand.id, err.errand.title, err.errand.project, eWhy, 0.85)
          }
        }
      }
    }

    // 1d. Errand hard links: rung (+ musts & spec), sibling errands on same step, artifacts (maker & submitted),
    //     notes sent to this errand, docs matching Seal files, sibling errands touching same Seal files
    if (target.kind === 'errand' && target.errand) {
      const err = target.errand
      const linkedRungs = new Map<string, { rung: RungEntry; viaTrailer: boolean }>()

      if (err.errand.node) {
        const rung = snap.rungs.get(`${err.errand.project}:${err.errand.node}`)
        if (rung) linkedRungs.set(rung.id, { rung, viaTrailer: false })
      }
      for (const rung of snap.rungs.values()) {
        if (rung.node.errand === err.errand.id && !linkedRungs.has(rung.id)) {
          linkedRungs.set(rung.id, { rung, viaTrailer: false })
        }
      }
      for (const taskId of getErrandTaskTrailers(snap, err)) {
        const rung = resolveRung(snap, taskId, err.errand.project)
        if (rung && !linkedRungs.has(rung.id)) {
          linkedRungs.set(rung.id, { rung, viaTrailer: true })
        }
      }

      for (const { rung, viaTrailer } of linkedRungs.values()) {
        addItem('rung', rung.id, rung.node.title, rung.project, viaTrailer ? 'referenced in Task trailer' : 'implements this step', viaTrailer ? 0.88 : 1.0)

        // Rung's specs & musts
        const mustsBySpec = new Map<string, string[]>()
        for (const ref of rung.node.specs ?? []) {
          const parsed = parseSpecRef(ref)
          if (!parsed) continue
          const list = mustsBySpec.get(parsed.specId) ?? []
          if (parsed.mustId && !list.includes(parsed.mustId)) list.push(parsed.mustId)
          mustsBySpec.set(parsed.specId, list)
        }
        for (const [specId, musts] of mustsBySpec) {
          const spec = snap.specs.get(`${rung.project}:${specId}`)
          if (spec) {
            const why = musts.length ? `delivers ${musts.join(', ')} via step ${rung.node.id}` : `serves spec via step ${rung.node.id}`
            addItem('spec', spec.id, spec.spec.title, spec.project, why, 0.85)
          }
        }

        // Other errands working the same rung
        for (const other of snap.errands) {
          if (other.errand.id === err.errand.id) continue
          if (other.errand.project === rung.project && (other.errand.node === rung.node.id || getErrandTaskTrailers(snap, other).includes(rung.node.id))) {
            addItem('errand', other.errand.id, other.errand.title, other.errand.project, 'same step', 0.85)
          }
        }
      }

      // Artifacts made by or submitted into this errand
      for (const art of snap.artifacts) {
        const artProj = art.artifact.scope !== 'global' ? art.artifact.scope : undefined
        if (art.maker?.errand === err.errand.id) {
          addItem('artifact', art.artifact.id, art.artifact.title, artProj, 'made by this errand', 0.98)
        }
        if (art.artifact.onSubmit?.do === 'resume' && art.artifact.onSubmit.errand === err.errand.id) {
          addItem('artifact', art.artifact.id, art.artifact.title, artProj, 'submitted into this errand', 0.94)
        }
        if (art.inboxOutcomes.some((o) => o.kind === 'errand' && o.id === err.errand.id)) {
          addItem('artifact', art.artifact.id, art.artifact.title, artProj, 'submitted into this errand', 0.92)
        }
      }

      // Notes whose outcome points to this errand
      for (const note of snap.notes) {
        if (note.outcome?.kind === 'errand' && note.outcome.id === err.errand.id) {
          addItem('note', note.id, note.title, note.project, 'sent from this note', 0.95)
        }
      }

      // Docs matching Seal's files
      for (const doc of snap.docs) {
        if (sealTouchesDoc(snap, err, doc)) {
          addItem('doc', doc.id, doc.title, docProjectFor(snap, doc), 'mentions the same file', 0.88)
        }
      }

      // Other errands in same project whose Seals touch the same file
      const mySealFiles = getSealFiles(snap, err)
      if (mySealFiles.length > 0) {
        for (const other of snap.errands) {
          if (other.errand.id === err.errand.id || other.errand.project !== err.errand.project) continue
          const otherFiles = getSealFiles(snap, other)
          if (otherFiles.some((of) => mySealFiles.some((mf) => pathsMatch(mf, of)))) {
            addItem('errand', other.errand.id, other.errand.title, other.errand.project, 'mentions the same file', 0.8)
          }
        }
      }
    }

    // 1e. Artifact hard links: maker errand, onSubmit errand, inbox outcomes, gathered/outcome notes
    if (target.kind === 'artifact' && target.artifact) {
      const art = target.artifact
      if (art.maker?.errand) {
        const err = snap.errandsById.get(art.maker.errand)
        if (err) addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'made by this errand', 0.98)
      }
      if (art.artifact.onSubmit?.do === 'resume' && art.artifact.onSubmit.errand) {
        const err = snap.errandsById.get(art.artifact.onSubmit.errand)
        if (err) addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'submits to this errand', 0.94)
      }
      for (const outcome of art.inboxOutcomes) {
        if (outcome.kind === 'errand' && outcome.id) {
          const err = snap.errandsById.get(outcome.id)
          if (err) addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'submitted into this errand', 0.92)
        } else if (outcome.kind === 'note' && outcome.id) {
          const note = snap.notesById.get(outcome.id)
          if (note) addItem('note', note.id, note.title, note.project, 'created from this page', 0.94)
        }
      }
      for (const note of snap.notes) {
        if (note.gather?.artifact === art.artifact.id) {
          addItem('note', note.id, note.title, note.project, 'gathered from this note', 0.95)
        } else if (note.outcome?.kind === 'artifact' && note.outcome.id === art.artifact.id) {
          addItem('note', note.id, note.title, note.project, 'made from this note', 0.94)
        } else if (note.frontmatter.artifact === art.artifact.id) {
          addItem('note', note.id, note.title, note.project, 'created from this page', 0.94)
        }
      }
    }

    // 1f. Doc hard links: errands whose Seal files match this doc's path
    if (target.kind === 'doc' && target.doc) {
      const doc = target.doc
      for (const err of snap.errands) {
        if (sealTouchesDoc(snap, err, doc)) {
          addItem('errand', err.errand.id, err.errand.title, err.errand.project, 'mentions the same file', 0.88)
        }
      }
    }

    // 1g. Scroll events carrying two (or more) IDs
    const scrollEvents = queryScrollForTarget(target)
    for (const ev of scrollEvents) {
      if (IGNORED_SCROLL_TYPES.has(ev.type)) continue
      const refs = extractEventEntities(ev)
      if (refs.length < 2) continue
      if (!refs.some((r) => entityMatchesTarget(r, target))) continue
      for (const ref of refs) {
        if (entityMatchesTarget(ref, target)) continue
        const { weight, why } = scrollLinkReason(ev.type, target.kind, ref.kind)
        addResolved(ref, why, weight)
      }
    }

    // ── 2. SOFT LINKS (weight strictly < 0.50) ───────────────────────────────
    const softScores = new Map<string, { item: Omit<RelatedItem, 'why' | 'weight'>; weight: number; why: string }>()

    const recordSoft = (
      itemKind: RelatedKind,
      itemId: string,
      title: string,
      project: string | undefined,
      why: string,
      weight: number,
    ) => {
      if (itemKind === target.kind && itemId === target.id) return
      if (target.kind === 'note' && itemKind === 'doc') {
        const d = snap.docsById.get(itemId)
        if (d?.source === 'note' && normalizePath(d.path) === normalizePath(`${target.id}.md`)) return
      }
      if (target.kind === 'doc' && itemKind === 'note' && target.doc?.source === 'note') {
        if (normalizePath(target.doc.path) === normalizePath(`${itemId}.md`)) return
      }

      const key = `${itemKind}:${itemId}`
      // Never downgrade an already-found hard link.
      if (best.has(key)) return

      const capped = Math.min(SOFT_WEIGHT_CAP, Math.max(0.05, weight))
      const prev = softScores.get(key)
      if (!prev) {
        softScores.set(key, {
          item: {
            kind: itemKind,
            id: itemId,
            title,
            ...(project ? { project } : {}),
            href: hrefFor(itemKind, itemId, project),
          },
          weight: capped,
          why,
        })
      } else {
        // Combine independent soft signals (e.g., similar words + same project close in time), still strictly < 0.5.
        const combined = Math.min(SOFT_WEIGHT_CAP, Math.max(prev.weight, capped) + 0.05)
        const bestWhy = prev.why === 'similar words' || why !== 'similar words' ? prev.why : why
        softScores.set(key, { item: prev.item, weight: combined, why: bestWhy })
      }
    }

    // 2a. Scriptorium / Lector FTS similarity on title + most telling words (no model call)
    const { titleTerms, terms, allTerms } = extractTellingWords(target.title, target.text, 10)
    if (terms.length > 0) {
      const lib = core.services.scriptorium ?? core.services.lector
      if (lib?.search) {
        try {
          const hits = lib.search(terms.join(' '), { mode: 'or', limit: 20 }, actor) as { doc: LibDoc; section: string; snippet: string; score: number }[]
          const seenDocs = new Set<string>()
          let rankIdx = 0
          for (const hit of hits) {
            const d = hit?.doc
            if (!d?.id || seenDocs.has(d.id) || !snap.docsById.has(d.id)) continue
            if (target.kind === 'doc' && d.id === target.id) continue
            seenDocs.add(d.id)
            const hay = `${d.title} ${hit.section ?? ''} ${(hit.snippet ?? '').replace(/<\/?mark>/g, '')}`.toLowerCase()
            let matched = 0
            for (const t of terms) {
              if (hay.includes(t)) matched++
            }
            if (matched === 0) continue
            const ratio = matched / Math.max(1, Math.min(terms.length, 5))
            const w = Math.min(0.46, 0.25 + 0.17 * ratio + 0.04 / (1 + rankIdx))
            recordSoft('doc', d.id, d.title, docProjectFor(snap, d), 'similar words', w)
            rankIdx++
          }
        } catch { /* FTS unavailable */ }
      }

      // 2b. Lexical similarity across non-indexed entities (notes, rungs, specs, artifacts, errands)
      const scoreLexical = (
        itemKind: RelatedKind,
        itemId: string,
        title: string,
        body: string,
        project?: string,
      ) => {
        if (itemKind === target.kind && itemId === target.id) return
        if (best.has(`${itemKind}:${itemId}`)) return
        const other = extractTellingWords(title, body, 12)
        if (other.allTerms.size === 0) return

        let shared = 0
        let sharedTitle = 0
        let hasDistinctiveTitleWord = false
        for (const t of terms) {
          if (other.allTerms.has(t)) {
            shared++
            if (titleTerms.has(t) && other.titleTerms.has(t)) {
              sharedTitle++
              if (t.length >= 5) hasDistinctiveTitleWord = true
            }
          }
        }
        // Require either >=2 shared telling words, or a distinctive (>=5 char) word shared in both titles.
        if (shared < 2 && !hasDistinctiveTitleWord) return

        const unionSize = Math.max(1, Math.min(allTerms.size, 12) + Math.min(other.allTerms.size, 12) - shared)
        const jaccard = shared / unionSize
        const w = Math.min(0.45, 0.25 + 0.16 * jaccard + Math.min(sharedTitle, 3) * 0.03)
        recordSoft(itemKind, itemId, title, project, 'similar words', w)
      }

      for (const n of snap.notes) {
        scoreLexical('note', n.id, n.title, `${n.body}\n${n.tags.join(' ')}`, n.project)
      }
      for (const r of snap.rungs.values()) {
        scoreLexical('rung', r.id, r.node.title, `${r.node.outcome}\n${r.node.body}`, r.project)
      }
      for (const s of snap.specs.values()) {
        scoreLexical('spec', s.id, s.spec.title, `${s.spec.body}\n${s.spec.musts.map((m) => m.text).join('\n')}`, s.project)
      }
      for (const a of snap.artifacts) {
        const artProj = a.artifact.scope !== 'global' ? a.artifact.scope : undefined
        scoreLexical('artifact', a.artifact.id, a.artifact.title, readArtifactText(core, a.artifact), artProj)
      }
      for (const e of snap.errands) {
        scoreLexical('errand', e.errand.id, e.errand.title, `${e.errand.brief}\n${e.errand.summary ?? ''}`, e.errand.project)
      }
    }

    // 2c. Same project and close in time
    const targetMs = target.updatedAt ? Date.parse(target.updatedAt) : NaN
    if (target.project && Number.isFinite(targetMs)) {
      const checkProximity = (
        itemKind: RelatedKind,
        itemId: string,
        title: string,
        project: string | undefined,
        ts: string | undefined,
      ) => {
        if (!project || project !== target.project) return
        if (!ts) return
        const ms = Date.parse(ts)
        if (!Number.isFinite(ms)) return
        const deltaHours = Math.abs(targetMs - ms) / 3_600_000
        if (deltaHours > CLOSE_TIME_HOURS) return
        const w = 0.1 + 0.14 * Math.exp(-deltaHours / 24)
        recordSoft(itemKind, itemId, title, project, 'same project, close in time', w)
      }

      for (const n of snap.notes) checkProximity('note', n.id, n.title, n.project, n.updatedAt)
      for (const r of snap.rungs.values()) checkProximity('rung', r.id, r.node.title, r.project, r.updatedAt)
      for (const s of snap.specs.values()) checkProximity('spec', s.id, s.spec.title, s.project, s.updatedAt)
      for (const d of snap.docs) checkProximity('doc', d.id, d.title, docProjectFor(snap, d), d.updatedAt)
      for (const a of snap.artifacts) {
        checkProximity('artifact', a.artifact.id, a.artifact.title, a.artifact.scope !== 'global' ? a.artifact.scope : undefined, a.artifact.updatedAt)
      }
      for (const e of snap.errands) checkProximity('errand', e.errand.id, e.errand.title, e.errand.project, e.errand.updatedAt)
    }

    for (const [key, soft] of softScores) {
      if (best.has(key)) continue
      best.set(key, {
        ...soft.item,
        why: soft.why,
        weight: roundWeight(Math.min(SOFT_WEIGHT_CAP, soft.weight)),
      })
    }

    const items = [...best.values()].sort(
      (a, b) => b.weight - a.weight || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
    )

    return { canonicalKey: `${target.kind}:${target.id}`, items }
  }

  function findRelated(
    kind: RelatedKind,
    id: string,
    findOpts: { limit?: number; project?: string; actor?: Actor } = {},
  ): RelatedResult {
    const limit = parseLimit(findOpts.limit)
    const nowMs = clock()

    const actorPrefix = actorCachePrefix(findOpts.actor)
    // Try direct cache lookup before building a snapshot.
    const lookupKeys = [
      `${actorPrefix}::${kind}:${id}`,
      ...(findOpts.project && (kind === 'rung' || kind === 'spec') && !id.includes(':')
        ? [`${actorPrefix}::${kind}:${findOpts.project}:${id}`]
        : []),
    ]
    for (const k of lookupKeys) {
      const entry = cache.get(k)
      if (entry) {
        if (entry.expiresAt > nowMs) {
          cacheHits++
          return { items: entry.items.slice(0, limit) }
        }
        cache.delete(k)
      }
    }

    cacheMisses++
    const computed = computeRelated(kind, id, findOpts.project, findOpts.actor)
    if (!computed) {
      return { items: [] }
    }

    const fullCanonicalKey = `${actorPrefix}::${computed.canonicalKey}`
    const entry: CacheEntry = { expiresAt: nowMs + ttlMs, items: computed.items }
    cache.set(fullCanonicalKey, entry)
    // Also alias non-canonical lookup key (e.g., bare rung id) to the same entry if distinct.
    if (lookupKeys[0] !== fullCanonicalKey && (kind === 'rung' || kind === 'spec')) {
      cache.set(lookupKeys[0], entry)
    }

    return { items: computed.items.slice(0, limit) }
  }

  // Expose service for cross-module inspection and tests.
  core.services.related = {
    find: findRelated,
    invalidate: (kind?: RelatedKind, id?: string) => {
      if (!kind) {
        cache.clear()
        return
      }
      if (!id) {
        for (const k of cache.keys()) {
          const bare = k.includes('::') ? k.slice(k.indexOf('::') + 2) : k
          if (bare.startsWith(`${kind}:`)) cache.delete(k)
        }
        return
      }
      invalidateKeys([{ kind, id }])
    },
    stats: () => ({ hits: cacheHits, misses: cacheMisses, size: cache.size }),
    dispose,
  }

  // ── Route ──────────────────────────────────────────────────────────────────
  core.app.get('/api/related', (c) => {
    const actor = c.get('actor')
    if (!actor) throw new ToolError('The Sigil does not know you.', 401)
    if (c.req.header('x-miracle-share') !== undefined) {
      throw new ToolError('Only signed-in users may view related items.', 403)
    }
    const kind = parseKind(c.req.query('kind'))
    const id = parseId(c.req.query('id'))
    const limit = parseLimit(c.req.query('limit'))
    const project = c.req.query('project')?.trim() || undefined
    // Notes belong to people: what is related to someone else's note, and someone else's notes among what is
    // related, are not this person's to see.
    const access = core.services.orison?.access as ((id: string, actor: Actor) => unknown) | undefined
    if (kind === 'note' && access && core.services.orison.get(id) && !access(id, actor)) throw new ToolError(`Note not found: ${id}`, 404)
    const found = findRelated(kind, id, { limit, project, actor })
    return c.json(access ? { ...found, items: found.items.filter((x) => x.kind !== 'note' || access(x.id, actor)) } : found)
  })

  // ── Tool (read-only, allowed for coordinators including external trust) ────
  core.tools.register({
    name: 'related.find',
    description: 'Find related notes, plan rungs, specs, library docs, artifacts, and errands for a given item.',
    plugin: 'related',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['note', 'rung', 'spec', 'doc', 'artifact', 'errand'],
          description: 'Entity kind',
        },
        id: {
          type: 'string',
          description: 'Entity id (for rung or spec, "project:id" or bare id with optional project)',
        },
        project: {
          type: 'string',
          description: 'Optional project id when passing a bare rung or spec id',
        },
        limit: {
          type: 'number',
          description: 'Maximum related items to return (default 20, max 100)',
        },
      },
      required: ['kind', 'id'],
    },
    handler(input, ctx) {
      const kind = parseKind(input?.kind)
      const id = parseId(input?.id)
      const limit = parseLimit(input?.limit)
      const project = typeof input?.project === 'string' && input.project.trim()
        ? input.project.trim()
        : ctx.project
      return findRelated(kind, id, { limit, project, actor: ctx.actor })
    },
  })
}
