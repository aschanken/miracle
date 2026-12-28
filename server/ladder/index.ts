import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError, type ToolCtx } from '../core/tools.ts'
import { DELTAS_MIGRATION_SQL, type SpecDeltaState } from './deltas.ts'
import { registerHomebase } from './homebase.ts'
import { createLadderStore, type LadderService } from './store.ts'
import { registerWorld } from './world.ts'

export type { LadderService }

const activeRegistrations = new WeakMap<Core, () => void>()

/** Step fields for steps done in the world (null clears on update). */
const STEP_FIELD_SCHEMA = {
  due: { type: ['string', 'null'], description: 'Day it should be done by, YYYY-MM-DD' },
  waiting_on: { type: ['string', 'null'], description: 'Who or what this waits on (a delivery, a background check)' },
  check_back: { type: ['string', 'null'], description: 'Day to look again at what it waits on, YYYY-MM-DD' },
  cost: { type: ['number', 'null'], minimum: 0, description: 'What it should cost' },
  spent: { type: ['number', 'null'], minimum: 0, description: 'What it did cost' },
  hours: { type: ['number', 'null'], minimum: 0, description: 'Hours it asks' },
  hours_done: { type: ['number', 'null'], minimum: 0, description: 'Hours put in so far' },
  proof: { type: ['array', 'null'], items: { type: 'string' }, description: 'Project file paths kept as proof it was done' },
  files: { type: ['array', 'null'], items: { type: 'string' }, description: 'Project file paths this step works from' },
} as const

function requireSignedInPerson(actor: Actor, write: boolean): void {
  if (actor.kind !== 'you') {
    throw new ToolError('Only a signed-in person may use this route.', 403)
  }
  if (write && actor.role === 'viewer') {
    throw new ToolError('You may look, not touch.', 403)
  }
}

function resolveProject(input: Record<string, unknown>, ctx: ToolCtx): string {
  const id = (typeof input.project === 'string' && input.project.trim()) ? input.project.trim() : ctx.project
  if (!id) throw new ToolError('project is required', 400)
  return id
}

function resolveNodeId(input: Record<string, unknown>): string {
  const raw = input.node ?? input.id
  if (typeof raw !== 'string' || !raw.trim()) throw new ToolError('node is required', 400)
  return raw.trim()
}

export function register(core: Core): void {
  activeRegistrations.get(core)?.()

  core.migrate(
    'ladder.001',
    `CREATE TABLE ladder_projects (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       path TEXT NOT NULL UNIQUE
     );`,
  )
  core.migrate('ladder.002', DELTAS_MIGRATION_SQL)

  const ladder = createLadderStore(core)
  activeRegistrations.set(core, () => ladder.closeWatchers())
  core.services.ladder = ladder

  const resolveProject = (input: Record<string, unknown>, ctx: ToolCtx): string => {
    const id = (typeof input.project === 'string' && input.project.trim()) ? input.project.trim() : ctx.project
    if (!id) throw new ToolError('project is required', 400)
    if (ladder.get(id) && !ladder.canAccess(id, ctx.actor)) {
      throw new ToolError('Only an owner or a member of this project may access it.', 403)
    }
    return id
  }

  // Auto-register the current repository as Project One on a fresh hub when `.project/project.yaml` exists.
  const countRow = core.db.prepare('SELECT COUNT(*) AS n FROM ladder_projects').get() as { n: number } | undefined
  if ((countRow?.n ?? 0) === 0 && existsSync(join(process.cwd(), '.project', 'project.yaml'))) {
    try {
      ladder.register({ path: process.cwd() })
    } catch {
      // Do not block startup if cwd's .project/ is incomplete.
    }
  }

  // Hub-wide personal Remembrance routes (markdown files in <data>/remembrance/, isolated per user).
  core.app.get('/api/remembrance', (c) => c.json(ladder.remembrance.read('global', undefined, c.get('actor'))))
  core.app.put('/api/remembrance/:subject', async (c) => {
    const actor = c.get('actor')
    requireSignedInPerson(actor, true)
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(ladder.remembrance.write('global', c.req.param('subject'), String(body?.body ?? ''), actor))
  })
  core.app.delete('/api/remembrance/:subject', (c) => {
    const actor = c.get('actor')
    requireSignedInPerson(actor, true)
    const subject = c.req.param('subject').trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(subject)) throw new ToolError('Invalid remembrance subject', 400)
    const scope = ladder.remembrance.scopeFor(actor)
    const dir = scope.startsWith('user:')
      ? join(core.config.dataDir, 'remembrance', 'users', scope.slice('user:'.length))
      : join(core.config.dataDir, 'remembrance')
    const fp = join(dir, `${subject}.md`)
    if (existsSync(fp)) {
      unlinkSync(fp)
      core.scroll.append({
        type: 'remembrance.removed',
        actor,
        summary: `Removed personal remembrance '${subject}'`,
        data: { subject, scope, audience: scope.startsWith('user:') ? [scope.slice('user:'.length)] : ['*owner'] },
      })
    }
    return c.json({ ok: true })
  })

  function requireProjectAccess(projectId: string, actor: Actor): void {
    const exists = Boolean(ladder.get(projectId))
    if (!exists) throw new ToolError(`Project not found: ${projectId}`, 404)
    if (!ladder.canAccess(projectId, actor)) {
      throw new ToolError('Only an owner or a member of this project may access it.', 403)
    }
  }

  core.app.use('/api/projects/:id/*', async (c, next) => {
    requireProjectAccess(c.req.param('id'), c.get('actor'))
    await next()
  })

  // ── HTTP routes (docs/API.md) ───────────────────────────────────────────────
  core.app.get('/api/projects', (c) => c.json(ladder.list(c.get('actor'))))

  core.app.post('/api/projects', async (c) => {
    if (!isOwner(c.get('actor'))) {
      throw new ToolError('Only an owner may register a project.', 403)
    }
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    const actor = c.get('actor')
    const hasPath = typeof body?.path === 'string' && body.path.trim() !== ''
    if (!hasPath) {
      // No repository named: the hub keeps the folder itself (no repository attached).
      const project = ladder.create(
        {
          name: body?.name,
          id: body?.id,
          goals: body?.goals,
          area: body?.area,
          budget: body?.budget,
          members: body?.members,
          intent: body?.intent,
        },
        actor,
      )
      if (body?.breakdown === true) {
        const voice = core.services.voice
        if (voice?.enqueueWake) {
          try {
            voice.enqueueWake({
              conv: `senior:${project.id}`,
              source: 'project.breakdown',
              trust: 'you',
              lane: 'errands',
              payload: {
                project: project.id,
                name: project.name,
                text: typeof body?.intent === 'string' ? body.intent : project.name,
              },
            })
          } catch (err) {
            console.error('[ladder] could not wake the Senior to break the project down', err)
          }
        }
      }
      return c.json(project, 201)
    }
    const project = ladder.register(
      {
        path: body.path,
        name: body.name,
        id: body.id,
        members: body.members,
        goals: body.goals,
        area: body.area,
        budget: body.budget,
        intent: body.intent,
      },
      actor,
    )
    return c.json(project, 201)
  })

  core.app.get('/api/projects/:id', (c) => {
    requireProjectAccess(c.req.param('id'), c.get('actor'))
    const rawInclude = c.req.query('includeMerged')
    const includeMerged = rawInclude === '1' || rawInclude === 'true'
    const detail = ladder.get(c.req.param('id'), includeMerged ? { includeMerged: true } : undefined)
    if (!detail) throw new ToolError(`Project not found: ${c.req.param('id')}`, 404)
    return c.json(detail)
  })

  core.app.put('/api/projects/:id', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    if (body.dispensation !== undefined && !isOwner(c.get('actor'))) {
      throw new ToolError('Only an owner may change dispensation.', 403)
    }
    if (body.members !== undefined && !isOwner(c.get('actor'))) {
      throw new ToolError('Only an owner may change project members.', 403)
    }
    requireProjectAccess(c.req.param('id'), c.get('actor'))
    const project = ladder.updateProject(
      c.req.param('id'),
      {
        dispensation: body.dispensation,
        status: body.status,
        goals: body.goals,
        name: body.name,
        plugins: body.plugins,
        members: body.members,
        area: body.area,
        budget: body.budget,
      },
      c.get('actor'),
    )
    return c.json(project)
  })

  core.app.put('/api/projects/:id/brief', async (c) => {
    const actor = c.get('actor')
    requireSignedInPerson(actor, true)
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    return c.json(ladder.writeBrief(c.req.param('id'), body.body, actor))
  })

  core.app.put('/api/projects/:id/specs/:spec', async (c) => {
    const actor = c.get('actor')
    requireSignedInPerson(actor, true)
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    return c.json(
      ladder.writeSpec(
        c.req.param('id'),
        {
          id: c.req.param('spec'),
          title: body.title,
          musts: body.musts,
          body: body.body,
          renames: body.renames,
          reason: body.reason,
        },
        actor,
      ),
    )
  })

  core.app.get('/api/projects/:id/specs/:spec/deltas', (c) => {
    const stateParam = c.req.query('state')
    const state = stateParam ? (stateParam as SpecDeltaState) : undefined
    return c.json(ladder.listSpecDeltas(c.req.param('id'), c.req.param('spec'), state))
  })

  core.app.post('/api/projects/:id/specs/:spec/deltas', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    const delta = ladder.proposeSpecDelta(
      c.req.param('id'),
      {
        spec: c.req.param('spec'),
        ops: body.ops,
        reason: body.reason,
        slug: body.slug,
      },
      c.get('actor'),
    )
    return c.json(delta, 201)
  })

  core.app.post('/api/projects/:id/specs/:spec/deltas/:delta/apply', async (c) => {
    const projectId = c.req.param('id')
    const specId = c.req.param('spec')
    const deltaId = c.req.param('delta')
    const body = await c.req.json().catch(() => ({}))
    const existing = ladder.getSpecDelta(projectId, deltaId)
    if (!existing || existing.spec !== specId) {
      throw new ToolError(`Spec delta not found for ${specId}: ${deltaId}`, 404)
    }
    return c.json(
      ladder.applySpecDelta(deltaId, c.get('actor'), {
        project: projectId,
        petition: typeof body?.petition === 'string' ? body.petition : undefined,
      }),
    )
  })

  core.app.post('/api/projects/:id/specs/:spec/deltas/:delta/reject', async (c) => {
    const projectId = c.req.param('id')
    const specId = c.req.param('spec')
    const deltaId = c.req.param('delta')
    const body = await c.req.json().catch(() => ({}))
    const existing = ladder.getSpecDelta(projectId, deltaId)
    if (!existing || existing.spec !== specId) {
      throw new ToolError(`Spec delta not found for ${specId}: ${deltaId}`, 404)
    }
    return c.json(
      ladder.rejectSpecDelta(deltaId, c.get('actor'), {
        project: projectId,
        reason: typeof body?.reason === 'string' ? body.reason : undefined,
      }),
    )
  })

  core.app.get('/api/projects/:id/specs/:spec/history', (c) => {
    return c.json(ladder.specHistory(c.req.param('id'), c.req.param('spec')))
  })

  core.app.get('/api/projects/:id/gaps', (c) => {
    requireSignedInPerson(c.get('actor'), false)
    return c.json(ladder.gaps(c.req.param('id')))
  })

  core.app.post('/api/projects/:id/plan/merge', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    const projectId = c.req.param('id')
    if (body.project !== undefined && String(body.project).trim() !== '' && String(body.project).trim() !== projectId) {
      throw new ToolError('Cannot merge plan steps across projects.', 400)
    }
    const result = ladder.mergeNodes(
      projectId,
      { keep: body.keep, merge: body.merge, force: Boolean(body.force) },
      c.get('actor'),
    )
    return c.json(result)
  })

  core.app.post('/api/projects/:id/plan', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    const node = ladder.createNode(c.req.param('id'), body, c.get('actor'))
    return c.json(node, 201)
  })

  core.app.patch('/api/projects/:id/plan/:node', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ToolError('Invalid JSON body', 400)
    })
    const node = ladder.updateNode(c.req.param('id'), c.req.param('node'), body, c.get('actor'))
    return c.json(node)
  })

  core.app.delete('/api/projects/:id/plan/:node', (c) => {
    const out = ladder.deleteNode(c.req.param('id'), c.req.param('node'), c.get('actor'))
    return c.json(out)
  })

  core.app.get('/api/projects/:id/ready', (c) => {
    return c.json(ladder.ready(c.req.param('id')))
  })

  registerWorld(core, ladder, resolveProject)
  registerHomebase(core, ladder, resolveProject)

  // ── Tools (none are gated) ──────────────────────────────────────────────────
  core.tools.register({
    name: 'plan.ready',
    description: 'List ready leaf plan nodes (todo, lane agent, no open blocker) for a project.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
      },
    },
    palette: { title: 'Ready plan nodes', group: 'Ladder' },
    handler: (input, ctx) => ladder.ready(resolveProject(input, ctx)),
  })

  core.tools.register({
    name: 'plan.read',
    description: 'Read a plan node (with ancestors) or the full project plan. Merged steps are hidden unless includeMerged is true.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id' },
        node: { type: 'string', description: 'Optional plan node id (e.g. 3.2.1); omit to list the whole plan' },
        includeMerged: { type: 'boolean', description: 'Show steps that have been merged into another step (default false)' },
      },
    },
    handler: (input, ctx) => {
      const project = resolveProject(input, ctx)
      const includeMerged = Boolean(input.includeMerged)
      if (input.node !== undefined || input.id !== undefined) {
        return ladder.readNodeWithAncestors(project, resolveNodeId(input), { includeMerged })
      }
      return ladder.readPlan(project, { includeMerged })
    },
  })

  core.tools.register({
    name: 'plan.merge',
    description:
      'Merge one or more plan steps into a kept step, moving children, links, errands, specs, and note mentions while keeping merged steps for history. Owner or project Senior only; force for running errands is owner only.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['keep', 'merge'],
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        keep: { type: 'string', description: 'Plan node id to keep' },
        merge: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Plan node ids to merge into keep',
        },
        force: {
          type: 'boolean',
          description: 'Owner only: override refusal when a merged step has a running errand',
        },
      },
    },
    palette: { title: 'Merge plan steps', group: 'Ladder' },
    handler: (input, ctx) => {
      const project = resolveProject(input, ctx)
      return ladder.mergeNodes(
        project,
        { keep: input.keep, merge: input.merge, force: Boolean(input.force) },
        ctx.actor,
      )
    },
  })

  core.tools.register({
    name: 'plan.create',
    description: 'Create a new plan node under a parent or at the root of a project plan.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['title', 'outcome'],
      properties: {
        project: { type: 'string' },
        parent: { type: 'string' },
        after: { type: 'string' },
        title: { type: 'string' },
        outcome: { type: 'string' },
        done_when: { type: 'string' },
        lane: { type: 'string', enum: ['agent', 'research', 'you'] },
        size: { type: 'string', enum: ['s', 'm', 'l'] },
        specs: { type: 'array', items: { type: 'string' } },
        body: { type: 'string' },
        ...STEP_FIELD_SCHEMA,
      },
    },
    palette: { title: 'Add plan node', group: 'Ladder' },
    handler: (input, ctx) => ladder.createNode(resolveProject(input, ctx), input, ctx.actor),
  })

  core.tools.register({
    name: 'plan.update',
    description: 'Update fields on an existing plan node while preserving unknown frontmatter and body.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['node'],
      properties: {
        project: { type: 'string' },
        node: { type: 'string' },
        parent: { type: ['string', 'null'] },
        after: { type: ['string', 'null'] },
        title: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'ready', 'working', 'blocked', 'review_ready', 'done'] },
        size: { type: ['string', 'null'], enum: ['s', 'm', 'l', null] },
        lane: { type: 'string', enum: ['agent', 'research', 'you'] },
        worker: { type: ['string', 'null'] },
        outcome: { type: 'string' },
        done_when: { type: ['string', 'null'] },
        specs: { type: 'array', items: { type: 'string' } },
        errand: { type: ['string', 'null'] },
        body: { type: 'string' },
        ...STEP_FIELD_SCHEMA,
      },
    },
    handler: (input, ctx) => {
      const project = resolveProject(input, ctx)
      const node = resolveNodeId(input)
      const { project: _p, node: _n, id: _i, ...patch } = input
      return ladder.updateNode(project, node, patch, ctx.actor)
    },
  })

  core.tools.register({
    name: 'plan.claim',
    description: 'Atomically claim a todo/ready leaf plan node (transitions to working; fails if already taken).',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['node'],
      properties: {
        project: { type: 'string' },
        node: { type: 'string' },
        worker: { type: 'string' },
        errand: { type: 'string' },
      },
    },
    handler: (input, ctx) =>
      ladder.claimNode(
        resolveProject(input, ctx),
        resolveNodeId(input),
        { worker: input.worker, errand: input.errand ?? ctx.errand },
        ctx.actor,
      ),
  })

  core.tools.register({
    name: 'remembrance.read',
    description: 'Read one remembrance subject or list all remembrance entries for a project.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        subject: { type: 'string', description: 'Optional subject name (without .md)' },
      },
    },
    handler: (input, ctx) => {
      const project = (typeof input.project === 'string' && input.project.trim())
        ? input.project.trim()
        : (ctx.project || 'global')
      if (project !== 'global' && project !== 'hub' && !project.startsWith('user:') && !ladder.canAccess(project, ctx.actor)) {
        throw new ToolError('Only an owner or a member of this project may read its remembrance.', 403)
      }
      if (typeof input.subject === 'string' && input.subject.trim()) {
        const subject = input.subject.trim()
        const body = ladder.remembrance.read(project, subject, ctx.actor)
        return { subject, body: body ?? null }
      }
      return ladder.remembrance.read(project, undefined, ctx.actor)
    },
  })

  core.tools.register({
    name: 'remembrance.write',
    description: 'Write or update a remembrance markdown note for a project subject, or personal hub-wide memory when project is omitted or "global".',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['subject', 'body'],
      properties: {
        project: { type: 'string', description: 'Project id, or "global" for personal hub-wide memory' },
        subject: { type: 'string' },
        body: { type: 'string' },
      },
    },
    handler: (input, ctx) => {
      const project = (typeof input.project === 'string' && input.project.trim())
        ? input.project.trim()
        : (ctx.project || 'global')
      if (project !== 'global' && project !== 'hub' && !project.startsWith('user:') && !ladder.canAccess(project, ctx.actor)) {
        throw new ToolError('Only an owner or a member of this project may write its remembrance.', 403)
      }
      return ladder.remembrance.write(project, input.subject, input.body, ctx.actor)
    },
  })

  core.tools.register({
    name: 'ledger.read',
    description: 'Read finished-leaf entries from a project LEDGER.md.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        limit: { type: 'number', description: 'Optional max number of most recent entries' },
      },
    },
    handler: (input, ctx) => ladder.ledger(resolveProject(input, ctx), input.limit),
  })

  core.tools.register({
    name: 'brief.write',
    description: 'Replace .project/BRIEF.md with markdown, keeping the previous text in .project/.history/BRIEF-<ts>.md (last 20).',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['body'],
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        body: { type: 'string', description: 'Markdown content for BRIEF.md' },
      },
    },
    handler: (input, ctx) => ladder.writeBrief(resolveProject(input, ctx), input.body, ctx.actor),
  })

  core.tools.register({
    name: 'spec.write',
    description: 'Create or replace .project/specs/<id>.md with S-numbered must lines, preserving numbers for unchanged or renamed musts and recording an applied delta.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['id', 'title', 'musts'],
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        id: { type: 'string', description: 'Lowercase slug for the spec file (e.g. auth, api-v2)' },
        title: { type: 'string', description: 'Human title of the spec' },
        musts: { type: 'array', items: { type: 'string' }, description: 'Checkable requirement lines' },
        body: { type: 'string', description: 'Optional introductory markdown prose' },
        renames: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Optional map of existing S-n ids to new text to preserve their numbers',
        },
        reason: { type: 'string', description: 'Optional reason recorded on the applied delta' },
      },
    },
    handler: (input, ctx) =>
      ladder.writeSpec(
        resolveProject(input, ctx),
        {
          id: input.id,
          title: input.title,
          musts: input.musts,
          body: input.body,
          renames: input.renames,
          reason: input.reason,
        },
        ctx.actor,
      ),
  })

  core.tools.register({
    name: 'spec.propose',
    description: 'Propose a delta against a project spec (ADD must, CHANGE S-n, REMOVE S-n with reason, RETITLE, WHY). Opens a Petition for an owner when the proposer is not an owner.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['spec', 'ops'],
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        spec: { type: 'string', description: 'Lowercase slug of the target spec' },
        ops: {
          description: 'Delta operations as a markdown block string, array of op strings, or array of structured op objects',
          oneOf: [
            { type: 'string' },
            {
              type: 'array',
              items: {
                oneOf: [{ type: 'string' }, { type: 'object' }],
              },
            },
          ],
        },
        reason: { type: 'string', description: 'Why this change is proposed' },
        slug: { type: 'string', description: 'Optional filename slug for the delta file' },
      },
    },
    handler: (input, ctx) =>
      ladder.proposeSpecDelta(
        resolveProject(input, ctx),
        {
          spec: input.spec,
          ops: input.ops,
          reason: input.reason,
          slug: input.slug,
        },
        ctx.actor,
        { errand: ctx.errand },
      ),
  })

  core.tools.register({
    name: 'spec.apply',
    description: 'Apply a proposed spec delta, rewriting the spec file, archiving the delta, and flagging rungs orphaned by removed musts. Owner or an approved Petition only.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['delta'],
      properties: {
        delta: { type: 'string', description: 'Delta id (filename without .md)' },
        project: { type: 'string', description: 'Optional project id (inferred when unique)' },
        petition: { type: 'string', description: 'Optional approved petition id' },
      },
    },
    handler: (input, ctx) => {
      const deltaId = typeof input.delta === 'string' ? input.delta.trim() : ''
      if (!deltaId) throw new ToolError('delta is required', 400)
      const project =
        typeof input.project === 'string' && input.project.trim() ? input.project.trim() : ctx.project
      const petition =
        typeof input.petition === 'string' && input.petition.trim() ? input.petition.trim() : undefined
      return ladder.applySpecDelta(deltaId, ctx.actor, { project, petition })
    },
  })

  core.tools.register({
    name: 'spec.reject',
    description: 'Reject a proposed spec delta and leave the spec unchanged. Owner only.',
    plugin: 'ladder',
    gated: true,
    inputSchema: {
      type: 'object',
      required: ['delta'],
      properties: {
        delta: { type: 'string', description: 'Delta id (filename without .md)' },
        project: { type: 'string', description: 'Optional project id (inferred when unique)' },
        reason: { type: 'string', description: 'Optional reason for rejecting the delta' },
      },
    },
    handler: (input, ctx) => {
      const deltaId = typeof input.delta === 'string' ? input.delta.trim() : ''
      if (!deltaId) throw new ToolError('delta is required', 400)
      const project =
        typeof input.project === 'string' && input.project.trim() ? input.project.trim() : ctx.project
      const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : undefined
      return ladder.rejectSpecDelta(deltaId, ctx.actor, { project, reason })
    },
  })

  core.tools.register({
    name: 'spec.read',
    description: 'Read one spec by id or list all project specs with computed plan coverage.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        id: { type: 'string', description: 'Optional spec slug' },
      },
    },
    handler: (input, ctx) => {
      const project = resolveProject(input, ctx)
      if (typeof input.id === 'string' && input.id.trim()) {
        return ladder.readSpec(project, input.id.trim())
      }
      return ladder.readSpec(project)
    },
  })

  core.tools.register({
    name: 'project.update',
    description: 'Update project goals, status, name, area or budget in .project/project.yaml (never dispensation).',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
        goals: { type: 'array', items: { type: 'string' } },
        status: { type: 'string' },
        name: { type: 'string' },
        area: { type: ['string', 'null'] },
        budget: { type: ['number', 'null'], minimum: 0 },
      },
    },
    handler: (input, ctx) => {
      if (input.dispensation !== undefined) {
        throw new ToolError('dispensation cannot be changed through project.update; only an owner may change it.', 403)
      }
      const patch: { goals?: string[]; status?: string; name?: string; area?: string | null; budget?: number | null } = {}
      if (input.goals !== undefined) patch.goals = input.goals
      if (input.status !== undefined) patch.status = input.status
      if (input.name !== undefined) patch.name = input.name
      if (input.area !== undefined) patch.area = input.area
      if (input.budget !== undefined) patch.budget = input.budget
      if (Object.keys(patch).length === 0) {
        throw new ToolError('At least one of goals, status, name, area or budget is required', 400)
      }
      return ladder.updateProject(resolveProject(input, ctx), patch, ctx.actor)
    },
  })

  core.tools.register({
    name: 'plan.gaps',
    description: 'Review gaps: uncited spec musts, leaf plan nodes missing done_when, broken spec citations, and ready nodes with unmet dependencies.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
      },
    },
    palette: { title: 'Review plan gaps', group: 'Ladder' },
    handler: (input, ctx) => ladder.gaps(resolveProject(input, ctx)),
  })

  core.tools.register({
    name: 'project.list',
    description: 'List all registered projects with their status, goals, dispensation, plugins, and rung statistics.',
    plugin: 'ladder',
    inputSchema: { type: 'object', properties: {} },
    handler: (_input, ctx) => ladder.list(ctx.actor),
  })

  core.tools.register({
    name: 'project.read',
    description: 'Read a project overview: brief, goals, status, dispensation, plugins, specs summary, and rung stats.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
      },
    },
    handler: (input, ctx) => {
      const projId = resolveProject(input, ctx)
      if (!ladder.canAccess(projId, ctx.actor)) throw new ToolError('Only an owner or a member of this project may access it.', 403)
      const detail = ladder.get(projId)
      if (!detail) throw new ToolError('Project not found', 404)
      return {
        id: detail.id,
        name: detail.name,
        path: detail.path,
        ...(detail.repo ? { repo: true } : {}),
        ...(detail.kept ? { kept: true } : {}),
        ...(detail.area ? { area: detail.area } : {}),
        ...(detail.budget !== undefined ? { budget: detail.budget } : {}),
        status: detail.status,
        goals: detail.goals,
        dispensation: detail.dispensation,
        plugins: detail.plugins,
        stats: detail.stats,
        ...(detail.track ? { track: detail.track } : {}),
        parts: detail.parts?.length ?? 0,
        brief: detail.brief,
        specs: detail.specs.map((s) => ({ id: s.id, title: s.title, mustCount: s.musts.length })),
      }
    },
  })

  core.tools.register({
    name: 'brief.read',
    description: 'Read a project BRIEF.md and its goals.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project id (defaults to tool context project)' },
      },
    },
    handler: (input, ctx) => {
      const detail = ladder.get(resolveProject(input, ctx))
      if (!detail) throw new ToolError('Project not found', 404)
      return { project: detail.id, name: detail.name, goals: detail.goals, brief: detail.brief }
    },
  })
}
