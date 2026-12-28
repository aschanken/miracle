// Routes and tools for the to-do list and the resources. Mounted by server/ladder/index.ts behind its
// `/api/projects/:id/*` access check.
import type { Context } from 'hono'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor, ResourceView } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError, type ToolCtx } from '../core/tools.ts'
import type { LadderService } from './store.ts'

const LIVE_ERRAND = new Set(['queued', 'working', 'blocked', 'review_ready'])

async function body(c: Context): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ToolError('Send a JSON object.', 400)
  return b as Record<string, unknown>
}

function requireWriter(actor: Actor): void {
  if (actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
  if (actor.kind === 'external') throw new ToolError('External trust cannot write project files.', 403)
}

export function registerHomebase(
  core: Core,
  ladder: LadderService,
  resolveProject: (input: Record<string, unknown>, ctx: ToolCtx) => string,
): void {
  // ── The to-do list ──────────────────────────────────────────────────────────
  core.app.get('/api/projects/:id/todos', (c) => c.json(ladder.todos.list(c.req.param('id'))))

  core.app.post('/api/projects/:id/todos', async (c) =>
    c.json(ladder.todos.add(c.req.param('id'), await body(c), c.get('actor'))))

  core.app.post('/api/projects/:id/todos/clear', (c) =>
    c.json(ladder.todos.clear(c.req.param('id'), c.get('actor'))))

  core.app.patch('/api/projects/:id/todos/:todo', async (c) =>
    c.json(ladder.todos.update(c.req.param('id'), c.req.param('todo'), await body(c), c.get('actor'))))

  core.app.delete('/api/projects/:id/todos/:todo', (c) =>
    c.json(ladder.todos.remove(c.req.param('id'), c.req.param('todo'), c.get('actor'))))

  const sending = new Set<string>()

  core.app.post('/api/projects/:id/todos/:todo/promote', async (c) => {
    const actor = c.get('actor')
    requireWriter(actor)
    const project = c.req.param('id')
    const todoId = c.req.param('todo')
    const input = await body(c)
    const item = ladder.todos.list(project).lists.flatMap((l) => l.items).find((i) => i.id === todoId)
    if (!item) throw new ToolError('That line is not on the to-do list any more. Load the list again.', 404)
    const title = item.text.slice(0, 88).trim()
    const detail = ladder.get(project)!
    const hasRepo = Boolean(core.services.gitcare) || existsSync(join(detail.path, '.git'))

    if (input.to === 'step') {
      const parent = typeof input.parent === 'string' && input.parent.trim() ? input.parent.trim() : undefined
      if (parent && !ladder.node(project, parent)) throw new ToolError(`Plan node not found: ${parent}`, 404)
      const node = ladder.createNode(
        project,
        // with no repository no worker can take it, so it is yours
        { title, outcome: item.text, ...(parent ? { parent } : {}), ...(hasRepo ? {} : { lane: 'you' }) },
        actor,
      )
      return c.json({ todos: ladder.todos.promoted(project, todoId, node.id, actor), node })
    }

    if (input.to !== 'errand') throw new ToolError('to must be step or errand', 400)
    const ophanim = core.services.ophanim
    if (!ophanim?.create) throw new ToolError('Workers are not running on this hub. Make it a step instead.', 409)
    if (!hasRepo) {
      throw new ToolError('This project has no repository, so a worker cannot run here. Make it a step, or attach a repository first.', 409)
    }
    const busy = 'A worker is already on this line. Open that errand, or stop it first.'
    const key = `${project}:${todoId}`
    if (sending.has(key)) throw new ToolError(busy, 409)
    sending.add(key)
    try {
      if (item.errand) {
        const prior = await ophanim.get?.(item.errand)
        if (prior && LIVE_ERRAND.has(prior.errand?.state ?? prior.state)) throw new ToolError(busy, 409)
      }
      const worker = typeof input.worker === 'string' && input.worker.trim() ? input.worker.trim() : undefined
      const errand = await ophanim.create(
        { project, title, brief: item.text, ...(worker ? { worker } : {}), start: true },
        actor,
      )
      return c.json({ todos: ladder.todos.sent(project, todoId, errand.id, actor), errand })
    } finally {
      sending.delete(key)
    }
  })

  // ── Resources ───────────────────────────────────────────────────────────────
  core.app.get('/api/projects/:id/resources', async (c) => {
    const id = c.req.param('id')
    const kept = ladder.resources.list(id)
    let found: ResourceView['found'] = []
    try {
      const got = await core.services.atlas?.found_resources?.(id)
      if (Array.isArray(got)) found = got
    } catch (err) {
      console.error('[ladder] could not read what the repository offers', err)
    }
    const values = new Set(kept.map((r) => r.value))
    return c.json({ kept, found: found.filter((r) => !values.has(r.value)) } satisfies ResourceView)
  })

  core.app.post('/api/projects/:id/resources', async (c) =>
    c.json(ladder.resources.add(c.req.param('id'), await body(c), c.get('actor')), 201))

  core.app.patch('/api/projects/:id/resources/:resource', async (c) =>
    c.json(ladder.resources.update(c.req.param('id'), c.req.param('resource'), await body(c), c.get('actor'))))

  core.app.delete('/api/projects/:id/resources/:resource', (c) =>
    c.json(ladder.resources.remove(c.req.param('id'), c.req.param('resource'), c.get('actor'))))

  // ── Tools (none gated: lines and notes are easy to change back) ─────────────
  const projectProp = { project: { type: 'string', description: 'Project id (defaults to tool context project)' } }

  core.tools.register({
    name: 'todo.list',
    description: 'Read a project\'s to-do list (.project/TODO.md): Now, Next, Someday and any other list, with each line\'s id.',
    plugin: 'ladder',
    inputSchema: { type: 'object', properties: { ...projectProp } },
    handler: (input, ctx) => ladder.todos.list(resolveProject(input, ctx)),
  })

  core.tools.register({
    name: 'todo.add',
    description: 'Put a small thing on a project\'s to-do list. Several lines of text add one item a line. Real multi-step work belongs in the plan instead.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        ...projectProp,
        text: { type: 'string' },
        list: { type: 'string', description: 'Now, Next (default), Someday or another list' },
        top: { type: 'boolean', description: 'Put it at the top of the list' },
      },
    },
    handler: (input, ctx) => ladder.todos.add(resolveProject(input, ctx), input, ctx.actor),
  })

  core.tools.register({
    name: 'todo.update',
    description: 'Tick, reword or move a line on a project\'s to-do list. Ids follow the words: use the ones in the latest list.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['todo'],
      properties: {
        ...projectProp,
        todo: { type: 'string', description: 'Line id from todo.list' },
        text: { type: 'string' },
        done: { type: 'boolean' },
        list: { type: 'string' },
        before: { type: ['string', 'null'], description: 'Place it before this line id; null puts it at the end' },
      },
    },
    handler: (input, ctx) => {
      const { project: _p, todo, ...patch } = input
      if (typeof todo !== 'string' || !todo.trim()) throw new ToolError('todo is required', 400)
      return ladder.todos.update(resolveProject(input, ctx), todo.trim(), patch, ctx.actor)
    },
  })

  core.tools.register({
    name: 'resources.list',
    description: 'List the links, commands, paths and notes kept with a project (.project/resources.yaml).',
    plugin: 'ladder',
    inputSchema: { type: 'object', properties: { ...projectProp } },
    handler: (input, ctx) => ladder.resources.list(resolveProject(input, ctx)),
  })

  core.tools.register({
    name: 'resources.add',
    description: 'Keep a link, command, path or note with a project. Never a password, token or key: write down its name in the Ark instead.',
    plugin: 'ladder',
    inputSchema: {
      type: 'object',
      required: ['value'],
      properties: {
        ...projectProp,
        value: { type: 'string', description: 'The address, command line, path or words' },
        label: { type: 'string' },
        kind: { type: 'string', enum: ['link', 'command', 'path', 'note'] },
        note: { type: 'string' },
        group: { type: 'string', description: 'A free heading: Production, Design, Accounts' },
      },
    },
    handler: (input, ctx) => {
      const { project: _p, ...rest } = input
      return ladder.resources.add(resolveProject(input, ctx), rest, ctx.actor)
    },
  })
}
