// The Atlas: what an existing codebase holds. It finds checkouts on this machine and brings them in as projects, says
// where a repository stands, keeps a map of it that a model draws and a person corrects, finds work already written
// down in it, and runs its checks in the sandbox. It never edits, commits or pushes in a repository: it writes only
// under `.project/`, one line in `.git/info/exclude`, and a clone the owner asked for. See docs/briefs/homebase.md.
import { basename } from 'node:path'
import type { Context } from 'hono'
import type { Actor, CodeFacts, FoundWork, Project, Resource } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { LOOK_IN_SETTING_KEY } from '../scriptorium/keeper.ts'
import { fallbackForLane, modelForLane } from '../choir/routing.ts'
import type { OfficeCtx, OfficeDef } from '../vigil/index.ts'
import { type CloneRunner, createAdopt, letters, setPrivate } from './adopt.ts'
import { inArea } from './areas.ts'
import { type CheckService, createCheck } from './check.ts'
import { findCheckouts } from './checkouts.ts'
import { createFound, type GhRunner } from './found.ts'
import { expand, git, isRepo, real } from './git.ts'
import { loadMap, peekMap } from './mapfile.ts'
import { ATLAS, createReader, type Reader } from './reader.ts'
import { createService, person } from './service.ts'
import { newerThan, readCommits, recentTouches } from './state.ts'
import { registerTools } from './tools.ts'

export interface AtlasOptions { clone?: CloneRunner; gh?: GhRunner; checkCapMs?: number; /** how long a reading waits for a model */ modelWaitMs?: number }
export interface Atlas {
  found_resources(id: string): Promise<(Resource & { from: string })[]>
  found(id: string): Promise<FoundWork[]>
  /** a few lines on where the project stands, for the Senior */
  briefing(id: string, max?: number): string
  hasRepo(id: string): boolean
  facts(id: string): Promise<CodeFacts>
  reader: Reader
  checks: CheckService
  /** why no model could answer now, or undefined when one could */
  modelTrouble(): string | undefined
}

const NO_MODEL = 'No model is answering, so nothing can be read now. Start the local model (or choose one under Settings, Models), then try again.'

export function register(core: Core, opts: AtlasOptions = {}): Atlas {
  core.settings.define({ key: 'atlas.areaChars', group: 'atlas', label: 'How much code the model sees at once', description: 'When Miracle maps a codebase, each part is shown to the model as outlines of its files and as much of the code as fits, up to this many characters. 40,000 is about 13,000 tokens and fits a model with a 32k context. Lower it for a smaller one; a larger one reads more code with more.', type: 'number', default: 40_000, min: 6000, max: 120_000, unit: 'characters' })
  const setting = <T extends string | number | boolean>(key: string, or: T): T => { try { return core.settings.get<T>(key) ?? or } catch { return or } }
  const lookIn = () => [...new Set(String(setting(LOOK_IN_SETTING_KEY, '~/workspace\n~')).split('\n').map((l) => l.trim()).filter(Boolean).map(expand))]

  /** Whether a model could answer a reading now; why not, when it could not. */
  function modelTrouble(): string | undefined {
    const s = core.choir?.state()
    if (!s || s.provider === 'mock' || s.provider === 'none' || !s.reachable) return NO_MODEL
    if (s.localReachable !== false) return undefined
    const place = (id: string) => core.choir.place?.(id)?.where
    const model = modelForLane(core, 'errands', 'large'), other = fallbackForLane(core, 'errands')
    if ([model, other].some((id) => id && id !== 'local' && place(id) !== 'dark')) return undefined
    const why = s.localStatus?.blocked
    if (why === 'loading' || why === 'switching') return 'The model is still loading. Try again in a minute.'
    if (why === 'lent' || why === 'comfy') return 'The model has lent the graphics card to something else. Try again when that is finished.'
    return NO_MODEL
  }
  const canRead = () => modelTrouble() === undefined

  let reader!: Reader
  let checks!: CheckService
  const atlas = createService(core, { reader: () => reader, checks: () => checks, canRead, lookIn })
  reader = createReader(core, {
    async place(project) { const w = atlas.where(project); return { root: w.root, name: w.name, head: await atlas.headOf(w.root) } },
    measured: atlas.measured, readme: atlas.readme, areaChars: () => Math.max(6000, Number(setting('atlas.areaChars', 40_000)) || 40_000),
    async commits(root) { const r = await git(root, ['log', '-z', '-n', '60', '--no-merges', '--format=%H\x1f%s\x1f%an\x1f%ct', 'HEAD', '--']); return r.ok ? readCommits(r.out) : [] },
    others: (project) => {
      const w = atlas.where(project)
      const names = [...(core.services.ladder.list() as Project[]).filter((p) => p.id !== project).flatMap((p) => [p.name, p.id]), ...findCheckouts(lookIn()).filter((d) => d !== w.root).map((d) => basename(d))]
      // Another checkout of this same project goes by nearly the same name.
      const own = [w.name, project, basename(w.root)].map(letters)
      return [...new Set(names)].filter((n) => { const l = letters(n); return l.length > 3 && !own.some((o) => o.includes(l) || l.includes(o)) })
    },
    ready: canRead, ...(opts.modelWaitMs ? { modelWaitMs: opts.modelWaitMs } : {}),
  })
  checks = createCheck(core, opts.checkCapMs ? { capMs: opts.checkCapMs } : {})
  const found = createFound(core, opts.gh)
  const ask = (project: string) => (o: Parameters<Parameters<Reader['start']>[3]>[0]) => core.choir.complete({ ...o, lane: 'errands', label: o.label ?? `atlas:${project}` })
  const adopt = createAdopt(core, {
    measured: atlas.measured, lookIn, ...(opts.clone ? { clone: opts.clone } : {}),
    // Without a model yet, as in the first seconds of the hub, it waits for one.
    read(project, actor) { reader.start(project, {}, actor, ask(project)) },
  })

  // ── bringing code in ──────────────────────────────────────────────────
  const owner = (c: Context): Actor => { const a = c.get('actor') as Actor; if (!isOwner(a)) throw new ToolError('Only an owner may look through the code on this machine.', 403); return a }
  const actorOf = (c: Context) => c.get('actor') as Actor
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const raw = await c.req.text()
    if (!raw.trim()) return {}
    try { const b = JSON.parse(raw); if (b && typeof b === 'object' && !Array.isArray(b)) return b } catch { /* said below */ }
    throw new ToolError('Send a JSON object.', 400)
  }
  const id = (c: Context) => c.req.param('id')!

  core.app.get('/api/atlas/checkouts', async (c) => { owner(c); return c.json(await atlas.checkouts(c.req.query('path'), c.req.query('fresh') === '1')) })
  core.app.post('/api/atlas/adopt', async (c) => { const a = owner(c); const r = await adopt.adopt(await body(c), a); atlas.forget(); return c.json(core.services.ladder.list(a).find((p: Project) => p.id === r.project.id) ?? r.project, r.made ? 201 : 200) })
  core.app.post('/api/atlas/clone', async (c) => { const a = owner(c); return c.json(await adopt.clone(await body(c), a), 202) })
  core.app.get('/api/atlas/jobs/:job', (c) => { owner(c); return c.json(adopt.job(c.req.param('job'))) })
  core.app.get('/api/atlas/glance', async (c) => c.json(await atlas.glance(actorOf(c))))
  core.app.post('/api/projects/:id/code/attach', async (c) => { const a = owner(c); const p = await adopt.attach(id(c), await body(c), a); atlas.forget(); return c.json(p) })
  core.app.put('/api/projects/:id/code/private', async (c) => {
    const a = owner(c)
    const w = atlas.where(id(c), a)
    const on = (await body(c)).on
    if (on === true) await core.services.gitcare?.untrackNotes(w.id, a)
    const out = await setPrivate(w.root, on)
    core.scroll.append({ type: 'code.private', actor: a, project: w.id, summary: out.privateNotes ? `The notes of ${w.name} stay out of git.` : `The notes of ${w.name} may go into git.`, data: { on: out.privateNotes } })
    return c.json(out)
  })

  // ── what it is ────────────────────────────────────────────────────────
  core.app.get('/api/projects/:id/code', async (c) => c.json(await atlas.view(id(c), actorOf(c))))
  core.app.post('/api/projects/:id/code/seen', async (c) => c.json(await atlas.markSeen(id(c), actorOf(c))))
  core.app.get('/api/projects/:id/code/file', async (c) => c.json(await atlas.file(atlas.where(id(c), actorOf(c)).root, c.req.query())))

  // ── the map ───────────────────────────────────────────────────────────
  core.app.patch('/api/projects/:id/code/map', async (c) => c.json(await atlas.edits.summary(id(c), await body(c), actorOf(c))))
  core.app.patch('/api/projects/:id/code/areas/:area', async (c) => c.json(await atlas.edits.area(id(c), c.req.param('area'), await body(c), actorOf(c))))
  core.app.post('/api/projects/:id/code/features', async (c) => c.json(await atlas.edits.addFeature(id(c), await body(c), actorOf(c)), 201))
  core.app.patch('/api/projects/:id/code/features/:feature', async (c) => c.json(await atlas.edits.feature(id(c), c.req.param('feature'), await body(c), actorOf(c))))
  core.app.delete('/api/projects/:id/code/features/:feature', async (c) => c.json(await atlas.edits.dropFeature(id(c), c.req.param('feature'), actorOf(c))))
  core.app.patch('/api/projects/:id/code/plans/:plan', async (c) => c.json(await atlas.edits.plan(id(c), c.req.param('plan'), await body(c), actorOf(c))))
  core.app.post('/api/projects/:id/code/questions/:question', async (c) => c.json(await atlas.edits.question(id(c), c.req.param('question'), await body(c), actorOf(c))))

  // ── the reading ───────────────────────────────────────────────────────
  core.app.get('/api/projects/:id/code/read', (c) => c.json(reader.status(atlas.where(id(c), actorOf(c)).id)))
  core.app.post('/api/projects/:id/code/read', async (c) => {
    const a = actorOf(c)
    person(a)
    const w = atlas.where(id(c), a)
    const b = await body(c)
    if (b.plans !== undefined && typeof b.plans !== 'boolean') throw new ToolError('plans is true or false.', 400)
    const map = loadMap(w.root) // a file that cannot be read stops it here, with the reason
    if (b.areas !== undefined) {
      if (!Array.isArray(b.areas) || !b.areas.every((x) => typeof x === 'string')) throw new ToolError('areas is a list of part ids.', 400)
      const head = await atlas.headOf(w.root)
      atlas.begin(map, await atlas.measured(w.root, head), false)
      const gone = b.areas.find((x) => !map.areas.some((y) => y.id === x))
      if (gone !== undefined) throw new ToolError('There is no such part on the map. Load the page again.', 400)
      if (!b.areas.length && b.plans !== true) throw new ToolError('Say what to read: some areas, or plans.', 400)
    }
    const trouble = modelTrouble()
    if (trouble) throw new ToolError(trouble, 503)
    return c.json(reader.start(w.id, { ...(b.areas ? { areas: b.areas as string[] } : {}), ...(b.plans !== undefined ? { plans: b.plans as boolean } : {}) }, a, ask(w.id)), 202)
  })
  core.app.delete('/api/projects/:id/code/read', (c) => { const a = actorOf(c); person(a); return c.json(reader.stop(atlas.where(id(c), a).id)) })

  // ── the check ─────────────────────────────────────────────────────────
  core.app.post('/api/projects/:id/code/check', async (c) => {
    const a = actorOf(c)
    if (!isOwner(a)) throw new ToolError('Only an owner may run a check on this machine.', 403)
    const w = atlas.where(id(c), a)
    const b = await body(c)
    const head = await atlas.headOf(w.root)
    const m = await atlas.measured(w.root, head)
    return c.json(checks.start(w.id, { root: w.root, name: w.name, head, facts: m.facts }, b.command, a), 202)
  })

  // ── found work ────────────────────────────────────────────────────────
  const writer = (a: Actor) => { if (a.role === 'viewer') throw new ToolError('You may look, not touch.', 403); if (a.kind === 'external') throw new ToolError('External trust cannot write project files.', 403) }
  core.app.get('/api/projects/:id/code/found', async (c) => { const w = atlas.where(id(c), actorOf(c)); return c.json(await found.list(w.id, await atlas.foundInput(w))) })
  core.app.post('/api/projects/:id/code/found/keep', async (c) => { const a = actorOf(c); writer(a); const w = atlas.where(id(c), a); const b = await body(c); return c.json(await found.keep(w.id, await atlas.foundInput(w), b, a)) })
  core.app.post('/api/projects/:id/code/found/dismiss', async (c) => { const a = actorOf(c); writer(a); const w = atlas.where(id(c), a); const b = await body(c); return c.json(await found.dismiss(w.id, await atlas.foundInput(w), b.items, a)) })
  core.app.post('/api/projects/:id/code/found/restore', async (c) => { const a = actorOf(c); writer(a); const w = atlas.where(id(c), a); return c.json(found.restore(w.id, (await body(c)).items, a)) })

  registerTools(core, atlas, found)

  // ── the Vigil's part ──────────────────────────────────────────────────
  core.migrate('atlas.office.001', 'CREATE TABLE atlas_plans_looked (project TEXT PRIMARY KEY, at INTEGER NOT NULL);')
  /** When the office last went through a project's edited plans, so one it had no reason to read is not picked up every night. */
  const plansLooked = {
    get: (project: string): number => (core.db.prepare('SELECT at FROM atlas_plans_looked WHERE project = ?').get(project) as { at: number } | undefined)?.at ?? 0,
    set: (project: string, at: number) => { core.db.prepare('INSERT INTO atlas_plans_looked (project,at) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET at = excluded.at').run(project, at) },
  }
  const office: OfficeDef = {
    id: 'atlas', label: 'Keeping the maps', order: 55, everyHours: 24, needsModel: true, plugin: 'atlas',
    description: 'Reads again the parts of your mapped codebases that changed since they were read, a few at a time, and plans that were edited. It never starts the first reading of a project, never changes a word you wrote, and never touches the code.',
    async run(ctx: OfficeCtx) {
      let areas = 0, plans = 0
      const names: string[] = []
      for (const p of core.services.ladder?.list?.() as Project[] ?? []) {
        if (p.status === 'missing' || p.status === 'archived' || !p.path || !isRepo(p.path)) continue
        await ctx.breathe()
        const w = atlas.where(p.id)
        let map
        try { map = peekMap(w.root) } catch { continue /* the page says what is wrong with it */ }
        if (!map.readAt || reader.busy()) continue
        const head = await atlas.headOf(w.root)
        if (!head) continue
        const stale = await staleParts(w.root, head, map.areas, reader.readHeads(p.id))
        const m = await atlas.measured(w.root, head)
        const known = new Map(map.plans.map((x) => [x.path, x]))
        const looked = Math.max(Date.parse(map.readAt) || 0, plansLooked.get(p.id))
        const changed = m.facts.docs.filter((d) => d.plan && d.at && Date.parse(d.at) > Math.max(looked, Date.parse(known.get(d.path)?.at ?? '') || 0) && known.get(d.path)?.by !== 'you').map((d) => d.path)
        if (!stale.length && !changed.length) continue
        const began = Date.now()
        const done = await reader.finish(p.id, { areas: stale, plans: changed }, ATLAS, (o) => ctx.complete(o))
        if (done.state !== 'done') continue
        plansLooked.set(p.id, began)
        if (done.total) { areas += stale.length; plans += Math.min(12, changed.length); names.push(p.name) }
      }
      const said = [areas && `${areas} ${areas === 1 ? 'part' : 'parts'}`, plans && `${plans} ${plans === 1 ? 'plan' : 'plans'}`].filter(Boolean).join(' and ')
      return names.length ? { did: true, summary: `Read ${said} again in ${names.join(', ')}.` } : { did: false, summary: 'Every map is up to date.' }
    },
  }
  /** The parts with three or more commits since they were last read, or read by an older reader, the busiest first, at most four. */
  async function staleParts(root: string, head: string, areas: { id: string; paths: string[]; readHead?: string; by: string }[], heads: Map<string, string>): Promise<string[]> {
    const touches = await recentTouches(root, head)
    const out: { id: string; n: number }[] = []
    for (const a of areas) {
      const old = heads.get(a.id) ?? a.readHead
      if (old === undefined) continue
      // '' is a part an older reader described: its words are worked out again.
      const newer = old ? await newerThan(root, old, head) : undefined
      const n = newer ? touches.filter((t) => newer.has(t.sha) && t.files.some((f) => inArea(a, f))).length : 99
      if (n >= 3) out.push({ id: a.id, n })
    }
    return out.sort((x, y) => y.n - x.n).slice(0, 4).map((x) => x.id)
  }
  const vigil = core.services.vigil
  if (vigil?.office) vigil.office(office); else (core.services.vigilOffices ??= []).push(office)

  const service: Atlas = {
    found_resources: atlas.foundResources,
    async found(project) { const w = atlas.where(project); return found.list(project, await atlas.foundInput(w)) },
    briefing: atlas.briefing,
    hasRepo(project) { try { return isRepo(real(core.services.ladder.get(project).path)) } catch { return false } },
    async facts(project) { const w = atlas.where(project); return (await atlas.measured(w.root, await atlas.headOf(w.root))).facts },
    reader, checks, modelTrouble,
  }
  core.services.atlas = service
  return service
}
