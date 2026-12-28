// What every module receives. A module is `export function register(core: Core)`.
import type { Hono } from 'hono'
import type { Lane, ModelPlace, ChoirState, Watchtower } from '../../shared/types.ts'
import { ark } from './ark.ts'
import { config } from './config.ts'
import { db, migrate, now, tx, uid } from './db.ts'
import { scroll } from './scroll.ts'
import { settings } from './settings.ts'
import { sigil } from './sigil.ts'
import { tools } from './tools.ts'

export interface ChatMsg { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; name?: string; tool_call_id?: string; tool_calls?: unknown }
export interface CompleteOpts {
  lane: Lane
  /** shown in the Choir's queue */
  label: string
  role?: 'small' | 'large'
  messages: ChatMsg[]
  /** JSON Schema: the reply is constrained to it and returned parsed in `json` */
  schema?: Record<string, unknown>
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[]
  maxTokens?: number
  temperature?: number
  /** false asks a reasoning model to answer without thinking first, so a small token budget is spent on the answer */
  think?: boolean
  project?: string
  errand?: string
}
export interface CompleteResult {
  text: string
  json?: any
  toolCalls?: { id: string; name: string; arguments: any }[]
  usage: { in: number; out: number }
  model: string
}
/** Implemented by server/choir. Other modules call it through core.choir. */
export interface Choir {
  complete(opts: CompleteOpts): Promise<CompleteResult>
  state(): ChoirState
  /** Where a model id would be served if asked now. Circuits (seraph/<alias>) are followed to the hop that would answer. */
  place?(model: string): ModelPlace
}

export type WatchFn = () => Watchtower[] | Promise<Watchtower[]>

export interface Core {
  app: Hono
  config: typeof config
  db: typeof db
  migrate: typeof migrate
  tx: typeof tx
  now: typeof now
  uid: typeof uid
  scroll: typeof scroll
  tools: typeof tools
  sigil: typeof sigil
  ark: typeof ark
  /** define settings at register; read with get(); the admin page renders them all */
  settings: typeof settings
  /** set by the choir module during register; use lazily (inside handlers), never at import time */
  choir: Choir
  /** modules contribute status tiles; the Altar and /api/watchtowers call them all */
  watch: { add(fn: WatchFn): void; all(): Promise<Watchtower[]> }
  /** loose service locator for cross-module calls that have no tool: core.services.ladder, .ophanim … */
  services: Record<string, any>
}

const watchers: WatchFn[] = []
export function makeCore(app: Hono): Core {
  return {
    app, config, db, migrate, tx, now, uid, scroll, tools, sigil, ark, settings,
    choir: {
      complete: async () => { throw new Error('The Choir is not registered') },
      state: () => ({ provider: 'none', reachable: false, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
    },
    watch: {
      add: (fn) => { watchers.push(fn) },
      all: async () => (await Promise.all(watchers.map(async (w) => { try { return await w() } catch { return [] } }))).flat(),
    },
    services: {},
  }
}
