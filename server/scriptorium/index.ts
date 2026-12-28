import { readFileSync } from 'node:fs'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { createIndexer, type Rooms } from './indexer.ts'
import { registerKeeper } from './keeper.ts'
import { createLector } from './lector.ts'
import { registerSystems } from './systems.ts'
import {
  AGY_DIR_SETTING_KEY,
  createShelfManager,
  DEFAULT_SHELVES,
  type ScriptoriumOpts,
  SHELVES_SETTING_KEY,
  type ShelfManager,
  SESSIONS_LEFT_OUT_KEY,
} from './shelves.ts'

export type { ScriptoriumOpts, ShelfConfig, ShelfSource, ShelfVersionCheck, ShelfView } from './shelves.ts'
export type { LibBook, Stacks, StackShelf, StackWing } from './stacks.ts'

export function register(core: Core, opts: ScriptoriumOpts = {}): void {
  core.settings.define({
    key: SHELVES_SETTING_KEY,
    group: 'scriptorium',
    label: 'Vendor documentation shelves',
    description: 'JSON list of vendor documentation shelves (https git repositories or local directories) indexed for Lector.',
    type: 'text',
    default: JSON.stringify(DEFAULT_SHELVES, null, 2),
  })
  core.settings.define({
    key: AGY_DIR_SETTING_KEY,
    group: 'scriptorium',
    label: 'agy transcripts directory',
    description: 'Optional folder scanned for agy session transcripts (JSON or JSONL). Leave empty to check ~/.config/agy, ~/.agy, and ~/.local/share/agy.',
    type: 'string',
    default: '',
  })

  core.settings.define({
    key: SESSIONS_LEFT_OUT_KEY,
    group: 'scriptorium',
    label: 'Session folders left off the shelves',
    description: 'Folders of agent sessions the library does not read, one a line, named as they are on disk under ~/.claude/projects or ~/.pi/agent/sessions (for example -tmp-hypercube-agents), or agy for agy sessions. Their files are not touched. The Stacks can add and remove folders here for you.',
    type: 'text',
    default: '',
  })

  let shelves: ShelfManager | undefined
  const indexer = createIndexer(core, {
    getShelves: () => shelves?.listIndexable() ?? [],
    // The Stacks call a project and a vendor shelf by the names their owners gave them. Looked up when asked, never at import.
    names: () => {
      const projects = new Map<string, string>()
      try { for (const p of core.services.ladder?.list?.() ?? []) if (p?.id) projects.set(String(p.id), String(p.name ?? p.id)) } catch { /* no Ladder */ }
      const vendors = new Map<string, string>()
      try { for (const v of shelves?.list() ?? []) vendors.set(v.id, v.title) } catch { /* no shelves */ }
      return { project: (id) => projects.get(id), vendor: (id) => vendors.get(id) }
    },
  })
  shelves = createShelfManager(core, opts, () => indexer.reindex())
  const lector = createLector(core, indexer)
  // The reference shelves and the Librarian's upkeep mount their own routes and tools.
  const systems = registerSystems(core, indexer)
  let keeper: ReturnType<typeof registerKeeper> | undefined
  try { keeper = registerKeeper(core, { systems }) } catch (err) { console.error('[scriptorium] the Librarian\'s upkeep did not start', err) }

  // Initial incremental index on boot.
  indexer.reindex()

  // Reindex on Scroll changes and setting changes that affect indexed sources.
  const triggerReindex = () => {
    try { indexer.reindex() } catch (err) { console.error('[scriptorium] reindex failed', err) }
  }
  core.scroll.on('note.saved', triggerReindex)
  core.scroll.on('note.created', triggerReindex)
  core.scroll.on('note.deleted', triggerReindex)
  core.scroll.on('note.shared', triggerReindex)
  core.scroll.on('note.unshared', triggerReindex)
  core.scroll.on('remembrance.*', triggerReindex)
  core.scroll.on('conv.message', triggerReindex)
  core.scroll.on('project.registered', triggerReindex)
  core.scroll.on('project.created', triggerReindex)
  core.scroll.on('file.*', triggerReindex)
  core.scroll.on('project.updated', triggerReindex)
  core.scroll.on('ledger.appended', triggerReindex)
  // Epiphany's pages are on the shelves too, and Epiphany registers after this module: the first look, at boot,
  // cannot see them. Look again when the whole hub is awake, and whenever a page is made, changed or put away.
  for (const type of ['hub.started', 'artifact.created', 'artifact.updated', 'artifact.archived', 'artifact.unarchived', 'artifact.trashed', 'artifact.restored', 'artifact.purged', 'artifact.moved', 'artifact.person.shared', 'artifact.person.unshared']) {
    core.scroll.on(type, triggerReindex)
  }
  core.settings.on(SHELVES_SETTING_KEY, triggerReindex)
  core.settings.on(AGY_DIR_SETTING_KEY, triggerReindex)
  core.settings.on(SESSIONS_LEFT_OUT_KEY, triggerReindex)

  core.services.scriptorium = {
    reindex: () => indexer.reindex(),
    search: (query: string, sOpts?: { scope?: string; limit?: number; mode?: 'and' | 'or'; prefix?: boolean; doc?: string; rooms?: Rooms }, actor?: Actor) => indexer.search(query, sOpts, actor),
    readSection: (doc: string, section?: string, actor?: Actor) => indexer.readSection(doc, section, actor),
    listDocs: (lOpts?: { source?: string; scope?: string }, actor?: Actor) => indexer.listDocs(lOpts, actor),
    getDoc: (id: string, actor?: Actor) => indexer.getDoc(id, actor),
    ask: (question: string, scope?: string, doc?: string, actor?: Actor) => lector.ask(question, scope, doc, actor),
    stacks: (actor?: Actor) => indexer.stacks(actor),
    open: (id: string, actor?: Actor) => indexer.open(id, actor),
    sortes: (wing?: string, actor?: Actor) => indexer.sortes(wing, actor),
    canRead: (id: string, actor?: Actor) => indexer.canRead(id, actor),
    hears: (e: { type: string; actor?: Actor; data?: Record<string, unknown> }, actor: Actor): boolean => {
      const audience = e.data?.audience
      if (Array.isArray(audience) && actor.kind === 'you') {
        return audience.some((a) => String(a).toLowerCase() === actor.id.toLowerCase())
      }
      if (e.type.startsWith('library.ribbon.')) {
        return actor.kind === 'you' && e.actor?.id?.toLowerCase() === actor.id.toLowerCase()
      }
      if (e.type.startsWith('library.shelf.') || e.type === 'library.reindexed') {
        return isOwner(actor)
      }
      const docId = typeof e.data?.doc === 'string' ? e.data.doc : undefined
      if (docId) return indexer.canRead(docId, actor)
      return isOwner(actor)
    },
    systems,
    keeper,
    shelves: {
      list: () => shelves!.list(),
      set: (raw: unknown, actor: Actor) => shelves!.set(raw, actor),
      fetch: (id: string, actor: Actor) => shelves!.fetch(id, actor),
      checkVersions: () => shelves!.checkVersions(),
    },
  }

  // Routes
  core.app.get('/api/library/docs', (c) => {
    const q = c.req.query()
    return c.json(indexer.listDocs({ source: q.source || undefined, scope: q.scope || undefined }, c.get('actor')))
  })

  core.app.get('/api/library/docs/:id', (c) => {
    const doc = indexer.open(c.req.param('id'), c.get('actor'))
    if (!doc) throw new ToolError(`Document not found: ${c.req.param('id')}`, 404)
    return c.json(doc)
  })

  // A picture kept beside a document. Served as a picture and nothing else: no script in it can run.
  core.app.get('/api/library/docs/:id/asset', (c) => {
    const { file, type } = indexer.asset(c.req.param('id'), c.req.query('path') ?? '', c.get('actor'))
    return c.body(readFileSync(file), 200, {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'cache-control': 'private, max-age=300',
    })
  })

  // Personal & shared user library files
  core.app.post('/api/library/files', async (c) => {
    const actor = c.get('actor')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const doc = indexer.saveUserFile(body ?? {}, actor)
    core.scroll.append({
      type: 'library.file.saved',
      actor,
      summary: `${actor.name ?? actor.id} added “${doc.title}” to the library.`,
      data: { doc: doc.id, title: doc.title, audience: [actor.id, ...(doc.shared?.map((s) => s.with) ?? [])] },
    })
    return c.json(doc, 201)
  })

  core.app.put('/api/library/files/:id', async (c) => {
    const actor = c.get('actor')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const doc = indexer.updateUserFile(c.req.param('id'), body ?? {}, actor)
    core.scroll.append({
      type: 'library.file.saved',
      actor,
      summary: `${actor.name ?? actor.id} updated “${doc.title}” in the library.`,
      data: { doc: doc.id, title: doc.title, audience: [doc.owner ?? actor.id, ...(doc.shared?.map((s) => s.with) ?? [])] },
    })
    return c.json(doc)
  })

  core.app.delete('/api/library/files/:id', (c) => {
    const actor = c.get('actor')
    const removed = indexer.deleteUserFile(c.req.param('id'), actor)
    core.scroll.append({
      type: 'library.file.deleted',
      actor,
      summary: `${actor.name ?? actor.id} removed “${removed.title}” from their library shelf.`,
      data: { doc: removed.id, title: removed.title, audience: removed.audience },
    })
    return c.json({ ok: true })
  })

  core.app.put('/api/library/docs/:id/share', async (c) => {
    const actor = c.get('actor')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const peopleInput = Array.isArray(body) ? body : body?.people
    const res = indexer.shareUserFile(c.req.param('id'), peopleInput, actor)
    const nameOf = (u: string) => core.sigil.users.byUsername?.(u)?.name ?? u
    for (const s of res.added) {
      core.scroll.append({
        type: 'library.doc.shared',
        actor,
        summary: `${actor.name ?? actor.id} shared “${res.doc.title}” with ${nameOf(s.with)}${s.can === 'edit' ? ' to edit' : ' to read'}.`,
        data: { doc: res.doc.id, title: res.doc.title, with: s.with, can: s.can, audience: res.audience },
      })
    }
    for (const who of res.removed) {
      core.scroll.append({
        type: 'library.doc.unshared',
        actor,
        summary: `${actor.name ?? actor.id} stopped sharing “${res.doc.title}” with ${nameOf(who)}.`,
        data: { doc: res.doc.id, title: res.doc.title, with: who, audience: res.audience },
      })
    }
    return c.json(res.doc)
  })

  core.app.delete('/api/library/docs/:id/share', (c) => {
    const actor = c.get('actor')
    const res = indexer.leaveUserFile(c.req.param('id'), actor)
    core.scroll.append({
      type: 'library.doc.unshared',
      actor,
      summary: `${actor.name ?? actor.id} left “${res.title}”.`,
      data: { doc: c.req.param('id'), title: res.title, with: actor.id, left: true, audience: res.audience },
    })
    return c.json({ ok: true })
  })

  // Marginalia: shared margin notes on any readable book
  core.app.get('/api/library/docs/:id/marginalia', (c) => {
    return c.json(indexer.listMarginalia(c.req.param('id'), c.get('actor')))
  })

  core.app.post('/api/library/docs/:id/marginalia', async (c) => {
    const actor = c.get('actor')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const res = indexer.addMarginalia(c.req.param('id'), body ?? {}, actor)
    core.scroll.append({
      type: 'library.marginalia.added',
      actor,
      summary: `${actor.name ?? actor.id} penciled a margin note in “${res.docTitle}”.`,
      data: { doc: c.req.param('id'), title: res.docTitle, marginalia: res.item.id, heading: res.item.heading, audience: res.audience },
    })
    return c.json(res.item, 201)
  })

  core.app.delete('/api/library/docs/:id/marginalia/:mid', (c) => {
    const actor = c.get('actor')
    const res = indexer.removeMarginalia(c.req.param('id'), c.req.param('mid'), actor)
    core.scroll.append({
      type: 'library.marginalia.removed',
      actor,
      summary: `${actor.name ?? actor.id} erased a margin note in “${res.docTitle}”.`,
      data: { doc: c.req.param('id'), title: res.docTitle, marginalia: c.req.param('mid'), audience: res.audience },
    })
    return c.json({ ok: true })
  })

  // Which rooms a search walks through: `front` leaves out the wings the caller keeps hidden, `back` is only those.
  const rooms = (v?: string): Rooms => (v === 'front' || v === 'back' ? v : 'all')

  // The whole library as wings and shelves, each book with what its spine needs.
  core.app.get('/api/library/stacks', (c) => c.json(indexer.stacks(c.get('actor'))))

  // Which books answer a search, and how many passages in each.
  core.app.get('/api/library/match', (c) => {
    const q = c.req.query()
    if (!(q.q ?? '').trim()) return c.json([])
    return c.json(indexer.match(q.q, q.scope || undefined, c.get('actor'), rooms(q.rooms)))
  })

  // Sortes: a book opened at random. 204 when the library has no prose to open.
  core.app.get('/api/library/sortes', (c) => {
    const lot = indexer.sortes(c.req.query('wing') || undefined, c.get('actor'))
    return lot ? c.json(lot) : c.body(null, 204)
  })

  // Ribbons: the places a person has marked. Each person's own; an agent has none.
  const reader = (actor: Actor): string => {
    if (actor?.kind !== 'you') throw new ToolError('Ribbons belong to people.', 403)
    return actor.id
  }
  core.app.get('/api/library/ribbons', (c) => {
    const actor = c.get('actor')
    return c.json(indexer.ribbons(reader(actor), actor))
  })
  core.app.put('/api/library/ribbons/:id', async (c) => {
    const actor = c.get('actor')
    const body = await c.req.json().catch(() => ({}))
    const tied = indexer.tieRibbon(reader(actor), c.req.param('id'), typeof body?.heading === 'string' ? body.heading : undefined, actor)
    const { moved, ...ribbon } = tied
    core.scroll.append({
      type: moved ? 'library.ribbon.moved' : 'library.ribbon.tied',
      actor,
      ...(ribbon.doc.source === 'project' ? { project: ribbon.doc.scope } : {}),
      summary: `${actor.name ?? actor.id} ${moved ? 'moved the ribbon in' : 'tied a ribbon in'} “${ribbon.doc.title}”${ribbon.heading ? `, at ${ribbon.heading}` : ''}.`,
      data: { doc: ribbon.doc.id, heading: ribbon.heading, audience: [actor.id] },
    })
    return c.json(ribbon)
  })
  core.app.delete('/api/library/ribbons/:id', (c) => {
    const actor = c.get('actor')
    const res = indexer.untieRibbon(reader(actor), c.req.param('id'), actor)
    if (res.removed) {
      core.scroll.append({
        type: 'library.ribbon.untied',
        actor,
        summary: `${actor.name ?? actor.id} took the ribbon out of “${res.title ?? c.req.param('id')}”.`,
        data: { doc: c.req.param('id'), audience: [actor.id] },
      })
    }
    return c.json({ ok: true })
  })

  core.app.get('/api/library/search', (c) => {
    const q = c.req.query()
    const query = q.q ?? ''
    if (!query.trim()) return c.json([])
    const limit = q.limit ? Number(q.limit) : undefined
    return c.json(indexer.search(query, { scope: q.scope || undefined, limit, prefix: q.prefix === '1', doc: q.doc || undefined, rooms: rooms(q.rooms) }, c.get('actor')))
  })

  core.app.post('/api/library/ask', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const ans = await lector.ask(body?.question, body?.scope || undefined, typeof body?.doc === 'string' && body.doc ? body.doc : undefined, c.get('actor'), { system: typeof body?.system === 'string' && body.system ? body.system : undefined, history: Array.isArray(body?.history) ? body.history : undefined })
    return c.json(ans)
  })

  core.app.post('/api/library/reindex', (c) => {
    const actor = c.get('actor')
    const res = indexer.reindex()
    const visibleDocs = isOwner(actor) ? res.docs : indexer.listDocs({}, actor).length
    if (isOwner(actor)) {
      core.scroll.append({
        type: 'library.reindexed',
        actor,
        summary: `Reindexed Scriptorium library (${res.docs} docs)`,
        data: { docs: res.docs },
      })
    }
    return c.json({ docs: visibleDocs })
  })

  core.app.get('/api/library/shelves', requireYou, (c) => {
    return c.json(shelves!.list())
  })

  core.app.put('/api/library/shelves', requireYou, async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const updated = shelves!.set(body, c.get('actor'))
    return c.json(updated)
  })

  core.app.post('/api/library/shelves/:id/fetch', requireYou, async (c) => {
    const res = await shelves!.fetch(c.req.param('id'), c.get('actor'))
    return c.json(res)
  })

  // Lector read-only tools for agents.
  core.tools.register({
    name: 'lector.search',
    description: 'Search indexed docs in Scriptorium by keyword and optional scope.',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        scope: { type: 'string', description: 'Optional source or scope filter' },
        limit: { type: 'number', description: 'Max hits (default 10)' },
      },
      required: ['query'],
    },
    handler: (input, ctx) => indexer.search(String(input?.query ?? ''), {
      scope: input?.scope || undefined,
      limit: input?.limit ? Number(input.limit) : undefined,
    }, ctx.actor),
  })

  core.tools.register({
    name: 'lector.outline',
    description: 'Return the heading outline for a document in Scriptorium.',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string', description: 'Document id' },
      },
      required: ['doc'],
    },
    handler: (input, ctx) => {
      const d = indexer.getDoc(String(input?.doc ?? ''), ctx.actor)
      if (!d) throw new ToolError(`Document not found: ${input?.doc}`, 404)
      const { body: _b, ...rest } = d
      return rest
    },
  })

  core.tools.register({
    name: 'lector.read',
    description: 'Read a section (or full text) of a document in Scriptorium.',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string', description: 'Document id' },
        section: { type: 'string', description: 'Optional section heading path' },
      },
      required: ['doc'],
    },
    handler: (input, ctx) => indexer.readSection(String(input?.doc ?? ''), input?.section || undefined, ctx.actor),
  })

  core.tools.register({
    name: 'lector.browse',
    description: 'Walk the Scriptorium as it is shelved. Without arguments: every wing and shelf with how many documents stand on it. With a shelf id: the documents on that shelf (id, title, path, words, excerpt).',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        shelf: { type: 'string', description: 'A shelf id from a call without arguments' },
      },
    },
    handler: (input, ctx) => {
      const all = indexer.stacks(ctx.actor)
      const want = input?.shelf ? String(input.shelf) : ''
      if (!want) {
        return {
          docs: all.docs,
          wings: all.wings.map((w) => ({ id: w.id, title: w.title, docs: w.books, shelves: w.shelves.map((s) => ({ id: s.id, title: s.title, docs: s.books.length })) })),
        }
      }
      for (const w of all.wings) {
        const shelf = w.shelves.find((s) => s.id === want)
        if (shelf) {
          return {
            wing: w.title, shelf: shelf.title,
            docs: shelf.books.slice(0, 200).map((b) => ({ doc: b.id, title: b.title, path: b.path, words: b.words, updatedAt: b.updatedAt, ...(b.excerpt ? { excerpt: b.excerpt } : {}) })),
          }
        }
      }
      throw new ToolError(`No such shelf: ${want}`, 404)
    },
  })

  core.tools.register({
    name: 'lector.whereis',
    description: 'Find docs describing a component, config, product, or project.',
    plugin: 'scriptorium',
    inputSchema: {
      type: 'object',
      properties: {
        component: { type: 'string', description: 'Component or topic name' },
      },
      required: ['component'],
    },
    handler: (input, ctx) => indexer.whereis(String(input?.component ?? ''), ctx.actor),
  })
}
