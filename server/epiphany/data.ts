// Living data: named JSON beside a page, outside its versions.
//
// A page used to be a snapshot: to show today's numbers a model had to write the whole page again. A dataset
// separates what the page looks like (versioned, written once) from what it shows (pushed whenever it changes).
// An errand, an automation, a Vigil office or a plugin calls `artifact.data`; every open copy of the page hears
// of it at once through `hub.data.on`. The page only reads its datasets; what it writes itself goes in `store`.
//
// Files are the truth: <artifact folder>/data/<name>.json, one JSON value each.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { streamSSE } from 'hono/streaming'
import type { Actor } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import type { ArtifactMeta, Ep } from './ep.ts'

export const DATA_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/
export const MAX_DATASET_BYTES = 1024 * 1024
export const MAX_DATASETS = 32
export const MAX_KEEP = 10_000
/** A dataset fed every few seconds must not flood the Scroll: one line a minute for each, as notes do when saved.
 *  The last change is never lost: writes inside the minute are told in one line when the minute is up. */
export const DATA_SCROLL_EVERY_MS = 60_000

export interface DatasetInfo {
  name: string
  bytes: number
  /** how many items, when the value is a list */
  rows?: number
  updatedAt: string
}

export interface DataChange extends DatasetInfo {
  value: unknown
  removed?: boolean
}

/** Names of the datasets in an artifact's folder, without reading them. */
export function datasetNames(artifactDir: string): string[] {
  try {
    return readdirSync(join(artifactDir, 'data'))
      .filter((f) => f.endsWith('.json') && DATA_NAME.test(f.slice(0, -5)))
      .map((f) => f.slice(0, -5))
      .sort()
  } catch {
    return []
  }
}

/** Every dataset of an artifact as { name: value }; a file that will not parse is left out. */
export function readDatasets(artifactDir: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const name of datasetNames(artifactDir)) {
    try { out[name] = JSON.parse(readFileSync(join(artifactDir, 'data', `${name}.json`), 'utf8')) } catch { /* skip */ }
  }
  return out
}

export interface DataService {
  list(id: string): DatasetInfo[]
  get(id: string, name: string): unknown
  set(id: string, name: string, value: unknown, actor?: Actor): DatasetInfo
  append(id: string, name: string, rows: unknown, opts?: { keep?: number }, actor?: Actor): DatasetInfo
  merge(id: string, name: string, patch: unknown, actor?: Actor): DatasetInfo
  remove(id: string, name: string, actor?: Actor): void
  /** Hear every change to an artifact's datasets; returns how to stop. */
  on(id: string, fn: (change: DataChange) => void): () => void
  /** Drop the Scroll lines still waiting to be told. */
  dispose(): void
}

export function registerData(ep: Ep, opts: { scrollEveryMs?: number } = {}): DataService {
  const { core } = ep
  const every = opts.scrollEveryMs ?? DATA_SCROLL_EVERY_MS
  const listeners = new Map<string, Set<(c: DataChange) => void>>()
  const lastLogged = new Map<string, number>()
  const owed = new Map<string, ReturnType<typeof setTimeout>>()

  function tell(meta: ArtifactMeta, name: string, out: DatasetInfo, actor: Actor): void {
    lastLogged.set(`${meta.id}\n${name}`, Date.now())
    core.scroll.append({
      type: 'artifact.data.written',
      actor,
      project: ep.project(meta),
      summary: `New data "${name}" for "${meta.title}"${out.rows !== undefined ? ` (${out.rows} ${out.rows === 1 ? 'row' : 'rows'})` : ''}`,
      data: { artifact: meta.id, title: meta.title, name, bytes: out.bytes, ...(out.rows !== undefined ? { rows: out.rows } : {}) },
    })
  }

  const cleanName = (raw: unknown): string => {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (!DATA_NAME.test(name)) throw new ToolError('A dataset name is lower-case letters, digits, "-" and "_", at most 48 (for example "sales" or "open-errands").', 400)
    return name
  }
  const dirOf = (meta: ArtifactMeta) => join(ep.artifactDir(meta), 'data')
  const fileOf = (meta: ArtifactMeta, name: string) => join(dirOf(meta), `${name}.json`)

  function info(meta: ArtifactMeta, name: string, value?: unknown): DatasetInfo {
    const st = statSync(fileOf(meta, name))
    const v = value === undefined ? JSON.parse(readFileSync(fileOf(meta, name), 'utf8')) : value
    return { name, bytes: st.size, ...(Array.isArray(v) ? { rows: v.length } : {}), updatedAt: new Date(st.mtimeMs).toISOString() }
  }

  function read(meta: ArtifactMeta, name: string): { found: boolean; value: unknown } {
    const file = fileOf(meta, name)
    if (!existsSync(file)) return { found: false, value: undefined }
    try { return { found: true, value: JSON.parse(readFileSync(file, 'utf8')) } } catch { throw new ToolError(`The dataset "${name}" on disk is not valid JSON.`, 500) }
  }

  function write(meta: ArtifactMeta, name: string, value: unknown, actor: Actor): DatasetInfo {
    if (value === undefined) throw new ToolError('A dataset needs a value (any JSON).', 400)
    const text = JSON.stringify(value)
    if (text === undefined) throw new ToolError('A dataset needs a value (any JSON).', 400)
    if (Buffer.byteLength(text, 'utf8') > MAX_DATASET_BYTES) throw new ToolError(`The dataset "${name}" would be larger than ${MAX_DATASET_BYTES} bytes (1 MB). Keep fewer rows (\`keep\`) or split it.`, 413)
    const file = fileOf(meta, name)
    if (!existsSync(file) && datasetNames(ep.artifactDir(meta)).length >= MAX_DATASETS) throw new ToolError(`An artifact holds at most ${MAX_DATASETS} datasets.`, 413)
    mkdirSync(dirOf(meta), { recursive: true })
    // Written whole and moved into place, so a page reading at the same moment never sees half a file.
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
    const out = info(meta, name, value)
    for (const fn of listeners.get(meta.id) ?? []) { try { fn({ ...out, value }) } catch { /* a closed stream */ } }
    const key = `${meta.id}\n${name}`
    const wait = (lastLogged.get(key) ?? 0) + every - Date.now()
    if (wait <= 0) {
      clearTimeout(owed.get(key)); owed.delete(key)
      tell(meta, name, out, actor)
    } else if (!owed.has(key)) {
      // Told later, once, as it then stands: the web app and the Scroll must not be left a write behind.
      const timer = setTimeout(() => {
        owed.delete(key)
        try { const m = ep.readMeta(meta.id); if (m && existsSync(fileOf(m, name))) tell(m, name, info(m, name), actor) } catch { /* the artifact or the dataset is gone */ }
      }, wait)
      timer.unref?.()
      owed.set(key, timer)
    }
    return out
  }

  const service: DataService = {
    list(id) {
      const meta = ep.requireMeta(id)
      return datasetNames(ep.artifactDir(meta)).map((n) => info(meta, n))
    },
    get(id, name) {
      const meta = ep.requireMeta(id)
      const got = read(meta, cleanName(name))
      if (!got.found) throw new ToolError(`No dataset "${name}" on "${meta.title}".`, 404)
      return got.value
    },
    set(id, name, value, actor = { kind: 'system', id: 'miracle' }) {
      return write(ep.requireMeta(id), cleanName(name), value, actor)
    },
    append(id, name, rows, opts = {}, actor = { kind: 'system', id: 'miracle' }) {
      const meta = ep.requireMeta(id)
      const n = cleanName(name)
      const cur = read(meta, n)
      if (cur.found && !Array.isArray(cur.value)) throw new ToolError(`The dataset "${n}" is not a list, so nothing can be appended to it. Replace it with \`value\`.`, 409)
      let next = [...((cur.value as unknown[] | undefined) ?? []), ...(Array.isArray(rows) ? rows : [rows])]
      if (opts.keep !== undefined) {
        const keep = Number(opts.keep)
        if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) throw new ToolError(`keep must be a whole number from 1 to ${MAX_KEEP}.`, 400)
        next = next.slice(-keep)
      }
      return write(meta, n, next, actor)
    },
    merge(id, name, patch, actor = { kind: 'system', id: 'miracle' }) {
      const meta = ep.requireMeta(id)
      const n = cleanName(name)
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new ToolError('merge takes an object of { key: value }.', 400)
      const cur = read(meta, n)
      if (cur.found && (!cur.value || typeof cur.value !== 'object' || Array.isArray(cur.value))) throw new ToolError(`The dataset "${n}" is not an object, so nothing can be merged into it. Replace it with \`value\`.`, 409)
      return write(meta, n, { ...((cur.value as Record<string, unknown> | undefined) ?? {}), ...(patch as Record<string, unknown>) }, actor)
    },
    remove(id, name, actor = { kind: 'system', id: 'miracle' }) {
      const meta = ep.requireMeta(id)
      const n = cleanName(name)
      const file = fileOf(meta, n)
      if (!existsSync(file)) throw new ToolError(`No dataset "${n}" on "${meta.title}".`, 404)
      rmSync(file)
      for (const fn of listeners.get(meta.id) ?? []) { try { fn({ name: n, bytes: 0, updatedAt: core.now(), value: null, removed: true }) } catch { /* a closed stream */ } }
      core.scroll.append({
        type: 'artifact.data.removed',
        actor,
        project: ep.project(meta),
        summary: `Removed the data "${n}" from "${meta.title}"`,
        data: { artifact: meta.id, title: meta.title, name: n },
      })
    },
    on(id, fn) {
      const set = listeners.get(id) ?? new Set()
      set.add(fn)
      listeners.set(id, set)
      return () => { set.delete(fn); if (!set.size) listeners.delete(id) }
    },
    dispose() {
      for (const t of owed.values()) clearTimeout(t)
      owed.clear()
    },
  }

  /** One call for a model: replace, append rows, merge keys or remove. */
  function apply(id: string, name: unknown, input: Record<string, unknown>, actor: Actor): DatasetInfo | { ok: true; removed: string } {
    ep.guard(id, actor, 'edit')
    const n = cleanName(name)
    const given = ['value', 'append', 'merge'].filter((k) => input[k] !== undefined)
    if (input.remove === true) {
      if (given.length) throw new ToolError('Give `remove` alone.', 400)
      service.remove(id, n, actor)
      return { ok: true, removed: n }
    }
    if (given.length !== 1) throw new ToolError('Give exactly one of `value` (replace), `append` (add a row or rows to a list) or `merge` (set keys of an object).', 400)
    if (input.value !== undefined) return service.set(id, n, input.value, actor)
    if (input.append !== undefined) return service.append(id, n, input.append, { keep: input.keep as number | undefined }, actor)
    return service.merge(id, n, input.merge, actor)
  }

  // ── For people, agents and other modules (a session or an agent token) ─────
  core.app.get('/api/artifacts/:id/data', (c) => {
    ep.guard(c.req.param('id'), c.get('actor'), 'view')
    return c.json({ datasets: service.list(c.req.param('id')) })
  })
  core.app.get('/api/artifacts/:id/data/:name', (c) => {
    const meta = ep.guard(c.req.param('id'), c.get('actor'), 'view')
    const name = cleanName(c.req.param('name'))
    const got = read(meta, name)
    if (!got.found) throw new ToolError(`No dataset "${name}" on "${meta.title}".`, 404)
    return c.json({ ...info(meta, name, got.value), value: got.value })
  })
  core.app.put('/api/artifacts/:id/data/:name', async (c) => {
    ep.guard(c.req.param('id'), c.get('actor'), 'edit')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const value = body && typeof body === 'object' && !Array.isArray(body) && 'value' in body ? body.value : body
    return c.json(service.set(c.req.param('id'), c.req.param('name'), value, c.get('actor')))
  })
  core.app.post('/api/artifacts/:id/data/:name', async (c) => {
    ep.guard(c.req.param('id'), c.get('actor'), 'edit')
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(apply(c.req.param('id'), c.req.param('name'), body ?? {}, c.get('actor')))
  })
  core.app.delete('/api/artifacts/:id/data/:name', (c) => {
    ep.guard(c.req.param('id'), c.get('actor'), 'edit')
    service.remove(c.req.param('id'), c.req.param('name'), c.get('actor'))
    return c.json({ ok: true })
  })

  // ── For the page itself (its pass; reading only) ───────────────────────────
  const withPass = (c: any) => {
    if (!String(c.req.param('pass') ?? '').startsWith('~')) throw new ToolError('Not found', 404)
    return ep.guard(c.req.param('id'), c.get('actor'), 'view')
  }
  core.app.get('/a/:id/:pass/~data', (c) => {
    const meta = withPass(c)
    return c.json({ datasets: service.list(meta.id) })
  })
  core.app.get('/a/:id/:pass/~data-stream', (c) => {
    const meta = withPass(c)
    const only = c.req.query('name')
    return streamSSE(c, async (stream) => {
      let open = true
      let wake: (() => void) | null = null
      const queue: DataChange[] = []
      const off = service.on(meta.id, (change) => {
        if (only && change.name !== only) return
        queue.push(change)
        wake?.()
      })
      stream.onAbort(() => { open = false; off(); wake?.() })
      // What there is now, then every change as it happens.
      for (const [name, value] of Object.entries(readDatasets(ep.artifactDir(meta)))) {
        if (only && name !== only) continue
        await stream.writeSSE({ event: 'data', data: JSON.stringify({ ...info(meta, name, value), value }) })
      }
      await stream.writeSSE({ event: 'ready', data: '{}' })
      while (open) {
        while (queue.length && open) await stream.writeSSE({ event: 'data', data: JSON.stringify(queue.shift()) })
        if (!open) break
        const pinged = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => { wake = null; done(true) }, 20_000)
          wake = () => { clearTimeout(timer); wake = null; done(false) }
        })
        if (pinged && open) await stream.writeSSE({ event: 'ping', data: '{}' })
      }
    })
  })
  core.app.get('/a/:id/:pass/~data/:name', (c) => {
    const meta = withPass(c)
    const name = cleanName(c.req.param('name'))
    const got = read(meta, name)
    if (!got.found) throw new ToolError(`No dataset "${name}" on "${meta.title}".`, 404)
    return c.json({ ...info(meta, name, got.value), value: got.value })
  })

  core.tools.register({
    name: 'artifact.data',
    description: 'Give an artifact fresh data without writing the page again. A dataset is a named JSON value the page reads (`hub.data.get(name)`, `hub.data.on(name, cb)`) or a composed block shows (`"data": "<name>"`). Give exactly one of: `value` (replace it), `append` (add a row or rows to a list; `keep` trims to the newest N), `merge` (set keys of an object), or `remove: true`. Open copies of the page update at once.',
    plugin: 'epiphany',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id' },
        name: { type: 'string', description: 'Dataset name, for example "sales" or "open-errands"' },
        value: { description: 'Replaces the dataset: any JSON' },
        append: { description: 'A row, or a list of rows, added to the end of a list' },
        keep: { type: 'number', description: 'With append: keep only the newest N rows' },
        merge: { type: 'object', description: 'Keys to set on an object dataset' },
        remove: { type: 'boolean', description: 'Remove the dataset' },
      },
      required: ['id', 'name'],
    },
    handler: (input, ctx) => apply(String(input?.id ?? ''), input?.name, input ?? {}, ctx.actor),
  })

  return service
}
