// One registry, three faces: Hub MCP tools for agents, the ⌘K palette for you,
// and the hands of the Voice and the Seniors.
import type { Actor, ToolInfo } from '../../shared/types.ts'
import { scroll } from './scroll.ts'
import { isOwner } from './sigil.ts'

export interface ToolCtx {
  actor: Actor
  project?: string
  errand?: string
}
export interface ToolDef extends ToolInfo {
  handler: (input: any, ctx: ToolCtx) => unknown | Promise<unknown>
}

const defs = new Map<string, ToolDef>()

export class ToolError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

export const tools = {
  register(def: ToolDef): void {
    defs.set(def.name, def)
  },
  unregisterPlugin(plugin: string): void {
    for (const [k, d] of defs) if (d.plugin === plugin) defs.delete(k)
  },
  list(): ToolInfo[] {
    return [...defs.values()].map(({ handler: _h, ...info }) => info).sort((a, b) => a.name.localeCompare(b.name))
  },
  get: (name: string) => defs.get(name),
  async call(name: string, input: unknown, ctx: ToolCtx): Promise<unknown> {
    const def = defs.get(name)
    if (!def) throw new ToolError(`unknown tool ${name}`, 404)
    // OYAU: only you approve what cannot be undone. An agent saying you agreed is not approval.
    if (def.gated && !isOwner(ctx.actor)) {
      throw new ToolError(`${name} cannot be undone, so only an owner may call it. Post a petition instead.`, 403)
    }
    const started = Date.now()
    try {
      const out = await def.handler(input ?? {}, ctx)
      scroll.append({ type: 'tool.called', actor: ctx.actor, project: ctx.project, errand: ctx.errand, summary: `${name}`, data: { ms: Date.now() - started } })
      return out
    } catch (e: any) {
      scroll.append({ type: 'tool.failed', actor: ctx.actor, project: ctx.project, errand: ctx.errand, summary: `${name}: ${e?.message ?? e}` })
      throw e
    }
  },
}
export type Tools = typeof tools
