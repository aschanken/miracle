// Keeping artifacts in order: what a page is for, pinned and archived, found by its words, removed to a
// trash it can come back from, and an old version brought forward again.
//
// Before this an artifact could be made and never tidied: no delete, no archive, no search. Every test page
// and every form for a finished errand stayed in the list for good.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Actor, ScrollEvent } from '../../shared/types.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import type { ArtifactMeta, ArtifactOut, Ep } from './ep.ts'
import { collectDirFiles } from './storage.ts'
import { snippetOf, visibleText } from './text.ts'

const TAG = /^[a-z0-9][a-z0-9-]{0,31}$/
export const MAX_TAGS = 12
export const MAX_SUMMARY = 300

/** Tags as people write them ("Q3 Report", "#finance") become plain lower-case words; anything else is said back. */
export function cleanTags(raw: unknown): { ok: true; tags: string[] } | { ok: false; reasons: string[] } {
  if (raw === undefined || raw === null) return { ok: true, tags: [] }
  if (!Array.isArray(raw)) return { ok: false, reasons: ['tags must be a list of words'] }
  const tags: string[] = []
  const reasons: string[] = []
  for (const item of raw) {
    const t = typeof item === 'string' ? item.trim().toLowerCase().replace(/^#/, '').replace(/[\s_]+/g, '-') : ''
    if (!TAG.test(t)) reasons.push(`Not a tag: ${String(item)} (letters, digits and hyphens, at most 32)`)
    else if (!tags.includes(t)) tags.push(t)
  }
  if (tags.length > MAX_TAGS) reasons.push(`at most ${MAX_TAGS} tags`)
  return reasons.length ? { ok: false, reasons } : { ok: true, tags }
}

export function cleanSummary(raw: unknown): { ok: true; summary: string } | { ok: false; reasons: string[] } {
  if (raw === undefined || raw === null) return { ok: true, summary: '' }
  if (typeof raw !== 'string') return { ok: false, reasons: ['summary must be one sentence of text'] }
  const summary = raw.replace(/\s+/g, ' ').trim()
  return summary.length > MAX_SUMMARY ? { ok: false, reasons: [`summary is longer than ${MAX_SUMMARY} characters`] } : { ok: true, summary }
}

export interface TrashedArtifact {
  id: string
  title: string
  scope: string
  versions: number
  bytes: number
  trashedAt: string
  trashedBy: string
}

export interface KeepingOpts {
  /** every folder that holds artifacts: the hub's own and one per project */
  roots(): string[]
  readMetaAt(dir: string, id: string): ArtifactMeta | undefined
  closeShare(id: string): void
}

export function registerKeeping(ep: Ep, opts: KeepingOpts): () => void {
  const { core } = ep

  // ── Finding ────────────────────────────────────────────────────────────────
  function find(q: { scope?: string; q?: string; tag?: string; archived?: boolean; pinned?: boolean; shared?: boolean } = {}, actor?: Actor): ArtifactOut[] {
    const words = (q.q ?? '').trim()
    const tag = q.tag?.trim().toLowerCase().replace(/^#/, '')
    const out: ArtifactOut[] = []
    for (const a of ep.list(q.scope || undefined, { actor })) {
      // Archived pages are out of the way unless asked for, or searched for by their words.
      if (a.archivedAt && !q.archived && !words) continue
      if (q.pinned && !a.pinned) continue
      if (q.shared && !a.shared?.length) continue
      if (tag && !a.tags?.includes(tag)) continue
      if (!words) { out.push(a); continue }
      const head = [a.title, a.summary, a.theme, a.id, ...(a.tags ?? [])].filter(Boolean).join(' · ')
      if (words.toLowerCase().split(/\s+/).every((w) => head.toLowerCase().includes(w))) { out.push({ ...a, snippet: a.summary ?? a.title }); continue }
      const html = core.services.epiphany?.readHtml?.(a.id)
      const snippet = typeof html === 'string' ? snippetOf(`${head}\n${visibleText(html)}`, words) : undefined
      if (snippet) out.push({ ...a, snippet })
    }
    // Pinned first, then newest, as notes are.
    return out.sort((x, y) => Number(Boolean(y.pinned)) - Number(Boolean(x.pinned)) || y.updatedAt.localeCompare(x.updatedAt) || x.id.localeCompare(y.id))
  }

  // ── Describing, pinning, archiving ─────────────────────────────────────────
  function organize(id: string, input: Record<string, unknown>, actor: Actor): ArtifactOut {
    const meta = ep.guard(id, actor, 'edit')
    const said: string[] = []
    let type = 'artifact.described'
    if (input.summary !== undefined) {
      const s = cleanSummary(input.summary)
      if (!s.ok) throw new ToolError(s.reasons.join('; '), 400)
      if (s.summary !== (meta.summary ?? '')) {
        if (s.summary) meta.summary = s.summary
        else delete meta.summary
        said.push(s.summary ? 'described' : 'description cleared')
      }
    }
    if (input.tags !== undefined) {
      const t = cleanTags(input.tags)
      if (!t.ok) throw new ToolError(t.reasons.join('; '), 400)
      if (t.tags.join(' ') !== (meta.tags ?? []).join(' ')) {
        if (t.tags.length) meta.tags = t.tags
        else delete meta.tags
        said.push(t.tags.length ? `tagged ${t.tags.join(', ')}` : 'tags cleared')
      }
    }
    if (typeof input.pinned === 'boolean' && input.pinned !== Boolean(meta.pinned)) {
      if (input.pinned) meta.pinned = true
      else delete meta.pinned
      type = input.pinned ? 'artifact.pinned' : 'artifact.unpinned'
      said.push(input.pinned ? 'pinned' : 'unpinned')
    }
    if (typeof input.archived === 'boolean' && input.archived !== Boolean(meta.archivedAt)) {
      if (input.archived) meta.archivedAt = core.now()
      else delete meta.archivedAt
      type = input.archived ? 'artifact.archived' : 'artifact.unarchived'
      said.push(input.archived ? 'archived' : 'brought back from the archive')
    }
    if (!said.length) return ep.toArtifact(meta, actor)
    ep.writeMeta(meta, actor)
    core.scroll.append({
      type,
      actor,
      project: ep.project(meta),
      summary: `"${meta.title}" was ${said.join(', ')}`,
      data: { artifact: meta.id, title: meta.title, ...(meta.pinned ? { pinned: true } : {}), ...(meta.archivedAt ? { archived: true } : {}), ...(meta.tags ? { tags: meta.tags } : {}) },
    })
    return ep.toArtifact(meta, actor)
  }

  // A form made so an errand could ask a person something is dead once the errand ends: it leaves the list.
  const off = core.scroll.on('errand.state', (ev: ScrollEvent) => {
    const to = String(ev.data?.to ?? '')
    if (!ev.errand || !['done', 'failed', 'stopped'].includes(to)) return
    try {
      for (const a of ep.list()) {
        if (a.archivedAt || a.onSubmit?.do !== 'resume' || a.onSubmit.errand !== ev.errand) continue
        const meta = ep.readMeta(a.id)
        if (!meta) continue
        meta.archivedAt = core.now()
        ep.writeMeta(meta, SYSTEM)
        core.scroll.append({
          type: 'artifact.archived',
          actor: SYSTEM,
          project: ep.project(meta),
          errand: ev.errand,
          summary: `"${meta.title}" was archived: the errand it asked for has ended`,
          data: { artifact: meta.id, title: meta.title, archived: true, reason: 'errand-ended' },
        })
      }
    } catch (err) {
      console.error('[epiphany] could not archive an ended errand\'s forms', err)
    }
  })

  // ── Trash ──────────────────────────────────────────────────────────────────
  const trashDirOf = (root: string) => join(root, '.trash')

  function trashed(actor?: Actor): (TrashedArtifact & { dir: string; root: string; meta: ArtifactMeta })[] {
    const out: (TrashedArtifact & { dir: string; root: string; meta: ArtifactMeta })[] = []
    for (const root of opts.roots()) {
      let names: string[]
      try { names = readdirSync(trashDirOf(root)) } catch { continue }
      for (const name of names) {
        const dir = join(trashDirOf(root), name)
        try {
          const meta = opts.readMetaAt(dir, name)
          if (!meta) continue
          let mark: any = {}
          try { mark = JSON.parse(readFileSync(join(dir, '.trashed.json'), 'utf8')) } catch { /* an older or hand-moved folder */ }
          const trashedBy = String(mark.by ?? '')
          if (actor) {
            const acc = ep.access(meta, actor)
            const maySee = isOwner(actor)
              || acc === 'owner'
              || (meta.scope !== 'global' && acc === 'edit')
              || (actor.kind === 'you' && trashedBy.toLowerCase() === actor.id.toLowerCase())
            if (!maySee) continue
          }
          out.push({
            id: meta.id,
            title: meta.title,
            scope: meta.scope,
            versions: meta.versions.length,
            bytes: [...collectDirFiles(dir).values()].reduce((a, b) => a + b, 0),
            trashedAt: String(mark.at ?? ''),
            trashedBy,
            dir,
            root,
            meta,
          })
        } catch { /* a malformed folder is not listed */ }
      }
    }
    return out.sort((a, b) => b.trashedAt.localeCompare(a.trashedAt) || a.id.localeCompare(b.id))
  }
  const publicTrashed = ({ dir: _d, root: _r, meta: _m, ...t }: TrashedArtifact & { dir: string; root: string; meta: ArtifactMeta }): TrashedArtifact => t

  function remove(id: string, actor: Actor): TrashedArtifact {
    const peek = ep.requireMeta(id)
    const meta = ep.guard(id, actor, peek.scope !== 'global' ? 'edit' : 'owner')
    const dir = ep.artifactDir(meta)
    const root = dirname(dir)
    const dest = join(trashDirOf(root), meta.id)
    // An outside link must not go on answering for a page that is in the trash.
    opts.closeShare(meta.id)
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    mkdirSync(trashDirOf(root), { recursive: true })
    const at = core.now()
    writeFileSync(join(dir, '.trashed.json'), JSON.stringify({ at, by: actor.id }), 'utf8')
    renameSync(dir, dest)
    core.scroll.append({
      type: 'artifact.trashed',
      actor,
      project: ep.project(meta),
      summary: `Moved "${meta.title}" to the trash`,
      data: { artifact: meta.id, title: meta.title, versions: meta.versions.length },
    })
    return { id: meta.id, title: meta.title, scope: meta.scope, versions: meta.versions.length, bytes: [...collectDirFiles(dest).values()].reduce((a, b) => a + b, 0), trashedAt: at, trashedBy: actor.id }
  }

  function restore(id: string, actor: Actor): ArtifactOut {
    const t = trashed(actor).find((x) => x.id === id)
    if (!t) throw new ToolError(`Not in the trash: ${id}`, 404)
    const dest = join(t.root, t.id)
    if (existsSync(dest) || ep.readMeta(t.id)) throw new ToolError(`An artifact with the id "${t.id}" exists again; it cannot be put back over it.`, 409)
    try { rmSync(join(t.dir, '.trashed.json'), { force: true }) } catch { /* nothing to remove */ }
    renameSync(t.dir, dest)
    const meta = ep.requireMeta(t.id)
    core.scroll.append({
      type: 'artifact.restored',
      actor,
      project: ep.project(meta),
      summary: `Put "${meta.title}" back from the trash`,
      data: { artifact: meta.id, title: meta.title },
    })
    return ep.toArtifact(meta, actor)
  }

  /** Gone for good, with what it stored and what was sent to it. Only an owner: this cannot be undone. */
  function purge(t: TrashedArtifact & { dir: string }, actor: Actor): void {
    rmSync(t.dir, { recursive: true, force: true })
    for (const table of ['epiphany_store', 'epiphany_inbox', 'epiphany_pending_errands', 'epiphany_render_retries', 'epiphany_shares']) {
      try { core.db.prepare(`DELETE FROM ${table} WHERE artifact_id = ?`).run(t.id) } catch { /* a table from a later part may not exist yet */ }
    }
    core.scroll.append({
      type: 'artifact.purged',
      actor,
      project: t.scope !== 'global' ? t.scope : undefined,
      summary: `Deleted "${t.title}" for good`,
      data: { artifact: t.id, title: t.title, versions: t.versions, bytes: t.bytes },
    })
  }

  // ── An old version, brought forward ────────────────────────────────────────
  function revert(id: string, version: number, actor: Actor, errand?: string): ArtifactOut {
    const meta = ep.guard(id, actor, 'edit')
    if (!Number.isInteger(version) || !meta.versions.some((v) => v.n === version)) throw new ToolError(`Version not found: ${version}`, 404)
    if (version === ep.latest(meta)) return { ...ep.toArtifact(meta, actor), unchanged: true }
    const vDir = join(ep.artifactDir(meta), `v${version}`)
    const htmlFile = join(vDir, 'index.html')
    if (!existsSync(htmlFile)) throw new ToolError(`The page for ${meta.id} v${version} is missing on disk`, 404)
    const assets: Record<string, string> = {}
    for (const rel of collectDirFiles(vDir, true).keys()) {
      if (rel === 'index.html' || rel === 'spec.json') continue
      assets[rel] = readFileSync(join(vDir, rel), 'utf8')
    }
    const specFile = join(vDir, 'spec.json')
    const spec = existsSync(specFile) ? JSON.parse(readFileSync(specFile, 'utf8')) : undefined
    const res = ep.update(meta.id, { html: readFileSync(htmlFile, 'utf8'), assets, note: `Brought back v${version}` }, actor, { errand, ...(spec ? { spec } : {}) })
    if (!res.ok) throw new ToolError(res.reasons.join('; '), 400)
    return res.artifact
  }

  // ── Routes (the fixed path /trash before /:id) ─────────────────────────────
  core.app.get('/api/artifacts', (c) => c.json(find({
    scope: c.req.query('scope') || undefined,
    q: c.req.query('q') || undefined,
    tag: c.req.query('tag') || undefined,
    archived: c.req.query('archived') === '1',
    pinned: c.req.query('pinned') === '1',
    shared: c.req.query('shared') === '1',
  }, c.get('actor'))))

  core.app.get('/api/artifacts/trash', (c) => c.json(trashed(c.get('actor')).map(publicTrashed)))

  core.app.post('/api/artifacts/trash/:id/restore', (c) => c.json(restore(c.req.param('id'), c.get('actor'))))

  core.app.delete('/api/artifacts/trash/:id', (c) => {
    const actor = c.get('actor')
    if (!isOwner(actor)) throw new ToolError('Only an owner may delete an artifact for good.', 403)
    const t = trashed().find((x) => x.id === c.req.param('id'))
    if (!t) throw new ToolError(`Not in the trash: ${c.req.param('id')}`, 404)
    purge(t, actor)
    return c.json({ ok: true, removed: 1 })
  })

  core.app.delete('/api/artifacts/trash', (c) => {
    const actor = c.get('actor')
    if (!isOwner(actor)) throw new ToolError('Only an owner may empty the trash.', 403)
    const all = trashed()
    for (const t of all) purge(t, actor)
    return c.json({ ok: true, removed: all.length })
  })

  core.app.patch('/api/artifacts/:id', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(organize(c.req.param('id'), body ?? {}, c.get('actor')))
  })

  core.app.delete('/api/artifacts/:id', (c) => c.json({ ok: true, trashed: remove(c.req.param('id'), c.get('actor')) }))

  core.app.post('/api/artifacts/:id/versions/:n/restore', (c) => c.json(revert(c.req.param('id'), Number(c.req.param('n')), c.get('actor'))))

  // ── Tools ──────────────────────────────────────────────────────────────────
  core.tools.register({
    name: 'artifact.list',
    description: 'List Epiphany artifacts: by scope, by tag, or by words found in the title, description or the page itself (`q`). Archived pages are left out unless `archived` is true or you search.',
    plugin: 'epiphany',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'Optional scope filter ("global" or a project id)' },
        q: { type: 'string', description: 'Words to find; each hit carries the matching passage as `snippet`' },
        tag: { type: 'string', description: 'Only pages with this tag' },
        archived: { type: 'boolean', description: 'Include archived pages' },
      },
    },
    handler: (input, ctx) => find({ scope: input?.scope || undefined, q: input?.q || undefined, tag: input?.tag || undefined, archived: input?.archived === true }, ctx.actor),
  })

  core.tools.register({
    name: 'artifact.organize',
    description: 'Describe an artifact in one sentence (`summary`), tag it, pin it to the top, or archive it (out of the list, still openable). Changes nothing about the page itself.',
    plugin: 'epiphany',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id' },
        summary: { type: 'string', description: 'One plain sentence saying what the page is for; empty clears it' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replaces the tags; an empty list clears them' },
        pinned: { type: 'boolean' },
        archived: { type: 'boolean' },
      },
      required: ['id'],
    },
    handler: (input, ctx) => organize(String(input?.id ?? ''), input ?? {}, ctx.actor),
  })

  core.tools.register({
    name: 'artifact.remove',
    description: 'Move an artifact to the trash. It can be put back from there; only an owner can delete it for good.',
    plugin: 'epiphany',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Artifact id' } }, required: ['id'] },
    handler: (input, ctx) => remove(String(input?.id ?? ''), ctx.actor),
  })

  core.tools.register({
    name: 'artifact.revert',
    description: 'Bring an older version of an artifact forward as the newest one. Nothing is lost: the versions in between stay.',
    plugin: 'epiphany',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Artifact id' }, version: { type: 'number', description: 'The version to bring back' } },
      required: ['id', 'version'],
    },
    handler: (input, ctx) => revert(String(input?.id ?? ''), Number(input?.version), ctx.actor, ctx.errand),
  })

  return off
}
