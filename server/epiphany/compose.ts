// Composed pages: an artifact whose page the hub lays out from blocks (see kit.ts).
//
// The blocks are kept beside the page as v<n>/spec.json; v<n>/index.html is the page as it was laid out when
// published, so everything that reads a plain file (search, Related, an outside link, a copy of the folder)
// still has one. When the page is opened in the hub it is laid out again from the blocks and the datasets as
// they are now, and swaps its body in whenever a dataset changes.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { type DataService, DATA_NAME, datasetNames, readDatasets } from './data.ts'
import type { ArtifactMeta, ArtifactOut, Ep } from './ep.ts'
import { BLOCK_TYPES, FIELD_TYPES, KIT_LOOK_NAMES, lookNamed, pickLook, renderBody, renderSpec, type Spec, specData, specHasForm, validateSpec } from './kit.ts'

export interface Composer {
  /** Make a composed page, or publish a new version of one when `input.id` is given. */
  compose(input: Record<string, any>, actor: Actor, opts?: { errand?: string }): ArtifactOut & { url: string }
  specOf(meta: ArtifactMeta, version?: number): Spec | undefined
  /** The page laid out now, from this version's blocks and today's data. Undefined when the version is not composed. */
  renderLive(meta: ArtifactMeta, version: number, opts?: { shared?: boolean }): string | undefined
}

export const COMPOSE_HELP = [
  'Make a page by naming what it shows; the hub lays it out (legible, responsive, in a look of its own), so you write no HTML. Use this for reports, dashboards, checklists, timelines and forms. Use artifact.create only when a page needs a design or behaviour of its own.',
  'Each block is { "type": ..., ... }:',
  '- heading { text, level?: 2|3 } · text { text } (markdown: paragraphs, lists, **bold**, `code`, [links](https://…)) · callout { text, title?, tone?: info|good|warn|bad } · code { text } · divider',
  '- stats { items: [{ label, value, unit?, delta?, note? }] } (a positive delta shows as up, a negative as down)',
  '- table { rows: [{…}], columns?: [key | { key, label }], title?, limit? }',
  '- chart { kind?: bar|line|area, rows: [{…}], x: key, y: key | [keys], title?, unit? }',
  '- list { items: [text | { text, done?, note? }], ordered? } · timeline { items: [{ at?, title, text? }] } · progress { items: [{ label, value, max? }] } · facts { items: [{ label, value }] | {…} } · links { items: [{ label, href, note? }] }',
  '- columns { columns: [[blocks], [blocks]] } (2 or 3 side by side)',
  `- form { fields: [{ name, label?, type?: ${FIELD_TYPES.join('|')}, options?, required?, help?, placeholder? }], submit?, done? }; say where answers go with \`onSubmit\``,
  'Living data: any block that takes rows or items may take "data": "<dataset name>" instead (a path such as "report.rows" reaches inside). It then shows that dataset and updates on every open copy when artifact.data changes it. `data: { name: value }` on this call sets datasets at the same time.',
  `look is optional (${KIT_LOOK_NAMES.join(', ')}); left out, one is chosen that the last pages did not wear.`,
  'To change a composed page, call again with its `id` and the whole list of blocks.',
].join('\n')

export function registerCompose(ep: Ep, data: DataService): Composer {
  const { core } = ep

  function specOf(meta: ArtifactMeta, version = ep.latest(meta)): Spec | undefined {
    const file = join(ep.artifactDir(meta), `v${version}`, 'spec.json')
    if (!existsSync(file)) return undefined
    try {
      const check = validateSpec(JSON.parse(readFileSync(file, 'utf8')))
      return check.ok ? check.spec : undefined
    } catch {
      return undefined
    }
  }

  /** "Data as of …": the newest of the datasets the page reads, so the line is true and does not change by itself. */
  function asOf(meta: ArtifactMeta, spec: Spec): string {
    let newest = 0
    for (const name of specData(spec)) {
      try { newest = Math.max(newest, statSync(join(ep.artifactDir(meta), 'data', `${name}.json`)).mtimeMs) } catch { /* not pushed yet */ }
    }
    return newest ? `Data as of ${new Date(newest).toISOString().replace('T', ' ').slice(0, 16)} UTC` : ''
  }

  function renderLive(meta: ArtifactMeta, version: number, opts: { shared?: boolean } = {}): string | undefined {
    const spec = specOf(meta, version)
    if (!spec) return undefined
    return renderSpec(spec, { datasets: readDatasets(ep.artifactDir(meta)), asOf: asOf(meta, spec), at: core.now(), shared: opts.shared })
  }

  function compose(input: Record<string, any>, actor: Actor, opts: { errand?: string } = {}): ArtifactOut & { url: string } {
    const existing = typeof input.id === 'string' && input.id.trim() ? ep.guard(input.id.trim(), actor, 'edit') : undefined
    const was = existing ? specOf(existing) : undefined
    const check = validateSpec({ title: input.title ?? existing?.title, intro: input.intro ?? was?.intro, look: input.look, blocks: input.blocks })
    if (!check.ok) throw new ToolError(check.reasons.join('; '), 400)

    // Datasets given with the page are checked before anything is written, and laid out with it.
    const given: [string, unknown][] = []
    if (input.data !== undefined && input.data !== null) {
      if (typeof input.data !== 'object' || Array.isArray(input.data)) throw new ToolError('data is { "<dataset name>": value, … }', 400)
      for (const [name, value] of Object.entries(input.data)) {
        if (!DATA_NAME.test(name)) throw new ToolError(`data: "${name}" is not a dataset name (lower-case letters, digits, "-" and "_")`, 400)
        given.push([name, value])
      }
    }

    // A page keeps the look it has; a new one takes a look the last few pages did not wear.
    const recent = ep.list(undefined, { actor }).slice(0, 6).map((a) => a.theme)
    const look = (lookNamed(check.spec.look) ?? lookNamed(was?.look) ?? pickLook(check.spec.title, recent)).name
    const spec: Spec = { title: check.spec.title, ...(check.spec.intro ? { intro: check.spec.intro } : {}), look, blocks: check.spec.blocks }
    const url = (id: string) => `/a/${id}/`

    // The same blocks are the same page, whatever the data is today: no version, only what else was asked.
    if (existing && was && JSON.stringify(was) === JSON.stringify(spec)) {
      const patch = {
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.onSubmit !== undefined ? { onSubmit: input.onSubmit } : {}),
      }
      if (Object.keys(patch).length) {
        const patched = ep.update(existing.id, patch, actor, { errand: opts.errand })
        if (!patched.ok) throw new ToolError(patched.reasons.join('; '), 400)
      }
      for (const [name, value] of given) data.set(existing.id, name, value, actor)
      return { ...ep.toArtifact(ep.requireMeta(existing.id), actor), unchanged: true, url: url(existing.id) }
    }

    const datasets = { ...(existing ? readDatasets(ep.artifactDir(existing)) : {}), ...Object.fromEntries(given) }
    const html = renderSpec(spec, { datasets, asOf: existing ? asOf(existing, spec) : '' })
    const form = specHasForm(spec)
    const base = {
      ...(!existing || existing.title !== spec.title ? { title: spec.title } : {}),
      html,
      ...(!existing || existing.theme !== look ? { theme: look } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.onSubmit !== undefined ? { onSubmit: input.onSubmit } : {}),
      ...(input.trust === 'external' ? { trust: 'external' } : {}),
    }
    const res = existing
      ? ep.update(existing.id, { ...base, ...(form && !existing.capabilities.includes('submit') ? { capabilities: [...existing.capabilities, 'submit'] } : {}) }, actor, { errand: opts.errand, spec })
      : ep.create({ ...base, scope: input.scope, capabilities: form ? ['submit'] : [] }, actor, { errand: opts.errand, spec })
    if (!res.ok) throw new ToolError(res.reasons.join('; '), 400)
    for (const [name, value] of given) data.set(res.artifact.id, name, value, actor)
    const meta = ep.requireMeta(res.artifact.id)
    return { ...ep.toArtifact(meta, actor), url: url(meta.id) }
  }

  // The body alone, for the live page to swap in when its data changes.
  core.app.get('/a/:id/:pass/~render', (c) => {
    if (!String(c.req.param('pass') ?? '').startsWith('~')) throw new ToolError('Not found', 404)
    const meta = ep.guard(c.req.param('id'), c.get('actor'), 'view')
    const v = c.req.query('v')
    const version = v ? Number(v) : ep.latest(meta)
    const spec = meta.versions.some((x) => x.n === version) ? specOf(meta, version) : undefined
    if (!spec) throw new ToolError('This page is not composed from blocks.', 404)
    return c.json({ html: renderBody(spec, { datasets: readDatasets(ep.artifactDir(meta)) }), asOf: asOf(meta, spec), at: core.now() })
  })

  core.app.post('/api/artifacts/compose', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    const made = compose(body ?? {}, c.get('actor'))
    return c.json(made, body?.id ? 200 : 201)
  })

  core.app.get('/api/artifacts/:id/spec', (c) => {
    const meta = ep.guard(c.req.param('id'), c.get('actor'), 'view')
    const v = c.req.query('v')
    const version = v ? Number(v) : ep.latest(meta)
    const spec = meta.versions.some((x) => x.n === version) ? specOf(meta, version) : undefined
    if (!spec) throw new ToolError('This page is not composed from blocks.', 404)
    return c.json({ id: meta.id, version, spec, data: datasetNames(ep.artifactDir(meta)) })
  })

  core.app.get('/api/artifacts/kit', (c) => c.json({ blocks: BLOCK_TYPES, fields: FIELD_TYPES, looks: KIT_LOOK_NAMES, help: COMPOSE_HELP }))

  core.tools.register({
    name: 'artifact.compose',
    description: COMPOSE_HELP,
    plugin: 'epiphany',
    palette: { title: 'New composed page', group: 'Artifacts' },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'An existing composed artifact to publish a new version of; leave out to make a new one' },
        title: { type: 'string', description: 'The page title' },
        intro: { type: 'string', description: 'A sentence or two under the title' },
        blocks: { type: 'array', items: { type: 'object' }, description: 'What the page shows, top to bottom' },
        data: { type: 'object', description: 'Datasets to set with the page: { "<name>": value }' },
        look: { type: 'string', enum: [...KIT_LOOK_NAMES] },
        scope: { type: 'string', description: '"global" or a project id' },
        summary: { type: 'string', description: 'One plain sentence saying what the page is for' },
        tags: { type: 'array', items: { type: 'string' } },
        note: { type: 'string', description: 'One line saying what changed in this version' },
        onSubmit: { type: 'object', description: 'For a page with a form: { do: "note" | "resume" | "errand" | "senior", … } as in artifact.create' },
      },
      required: ['blocks'],
    },
    handler: (input, ctx) => compose({ ...(input ?? {}), ...(input?.scope ? {} : { scope: ctx.project || 'global' }) }, ctx.actor, { errand: ctx.errand }),
  })

  return { compose, specOf, renderLive }
}
