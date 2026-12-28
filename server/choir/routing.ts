// The Choir's settings: which model each kind of work uses. Models live on sources (see sources.ts).
// LFCH: everything defaults to the first source's local model. The Vigil stays on this machine unless a person turns that off.
import type { Lane } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { ToolError } from '../core/tools.ts'
import { isCloudModel, seraphIdFor } from './client.ts'
import { DEFAULT_PRICES_TEXT } from './spend.ts'

export type RouteMode = 'local' | 'cloud' | 'auto'
export type RoleKind = 'small' | 'large'

export const DEFAULT_SERAPH_URL = process.env.SERAPH_URL ?? 'http://127.0.0.1:6226'

export function defineChoirSettings(core: Core): void {
  // Before sources, Miracle's settings sat under "seraph."; carry every choice across once under the new name.
  core.migrate('choir.001-rename-settings', `UPDATE OR IGNORE settings SET key = 'choir.' || substr(key, 8) WHERE key LIKE 'seraph.%' AND key <> 'seraph.url';`)

  // Which model does what. A model is "source:model" ("ollama:qwen3:14b"), or a plain name for the first source.
  // "local" is the first source's own model: Seraph's engine, or the model chosen for an OpenAI-compatible server.
  for (const lane of ['you', 'errands'] as const) {
    const laneTitle = lane === 'you' ? 'Your lane' : 'Errands lane'
    for (const role of ['small', 'large'] as const) {
      core.settings.define({
        key: `choir.model.${lane}.${role}`,
        group: 'choir',
        label: `${laneTitle}, ${role === 'small' ? 'quick' : 'heavy'} work`,
        description: `The model for ${role === 'small' ? 'quick' : 'heavy'} calls on the ${lane === 'you' ? 'interactive' : 'errands'} lane, as source:model. "local" is the first source's own model.`,
        type: 'string',
        default: 'local',
      })
    }
    core.settings.define({
      key: `choir.fallback.${lane}`,
      group: 'choir',
      label: `${laneTitle}, when its model is away`,
      description: `A model to ask instead when the lane's own is busy, loading or down, on the same source or another. Leave blank to wait for it.`,
      type: 'string',
      default: '',
    })
  }
  core.settings.define({
    key: 'choir.model.vigil',
    group: 'choir',
    label: 'The Vigil, idle work',
    description: 'The model the Vigil uses while the machine is quiet. "local" is the first source\'s own model; a cloud model (or a Seraph circuit that may fall to the cloud) is used only when the Vigil setting "Only on this machine" is off.',
    type: 'string',
    default: 'local',
  })
  core.settings.define({
    key: 'choir.consult.model',
    group: 'choir',
    label: 'Second opinion model',
    description: 'The model the choir.consult tool asks. Leave blank for the first ready cloud model.',
    type: 'string',
    default: '',
  })

  // Spend: Seraph keeps its own fuses per token and per day; this one is Miracle's own, on top of them.
  core.settings.define({
    key: 'choir.cloudDailyUsd',
    group: 'choir',
    label: 'Daily cloud spend limit',
    description: 'The most Miracle may spend on cloud models in a day, across every cloud source. A Seraph also keeps its own limit.',
    type: 'number',
    default: 2,
    min: 0,
    max: 10000,
    unit: 'USD',
  })
  core.settings.define({
    key: 'choir.prices',
    group: 'choir',
    label: 'Price list for cloud models that report no price (USD / 1M tokens)',
    description: 'JSON or YAML map of model name to { in, out }. A source\'s own prices, and Seraph\'s roster prices, come first.',
    type: 'text',
    default: DEFAULT_PRICES_TEXT,
  })

  migrateOldRoutes(core)
}

/** Before Seraph, Miracle named a provider and a model per lane. Carry a cloud choice across once, as a Seraph id. */
function migrateOldRoutes(core: Core): void {
  const raw = (key: string): string | undefined => {
    try {
      const r: any = core.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
      if (!r) return undefined
      const v = JSON.parse(r.value)
      return typeof v === 'string' ? v : undefined
    } catch { return undefined }
  }
  const has = (key: string) => {
    try { return Boolean(core.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key)) } catch { return false }
  }
  for (const lane of ['you', 'errands'] as const) {
    for (const role of ['small', 'large'] as const) {
      const next = `choir.model.${lane}.${role}`
      if (has(next)) continue
      const provider = raw(`choir.route.${lane}.${role}.provider`)
      const model = raw(`choir.route.${lane}.${role}.model`)
      if (!provider || provider === 'local') {
        if (model && !isCloudModel(model)) core.settings.set(next, model, SYSTEM)
        continue
      }
      const id = seraphIdFor(provider, model)
      if (id) core.settings.set(next, id, SYSTEM)
    }
  }
  if (!has('choir.consult.model')) {
    const id = seraphIdFor(raw('choir.consult.provider'), raw('choir.consult.model'))
    if (id && isCloudModel(id)) core.settings.set('choir.consult.model', id, SYSTEM)
  }
}

function safeSetting<T extends string | number | boolean>(core: Core, key: string, fallback: T): T {
  try {
    return core.settings.get<T>(key)
  } catch {
    return fallback
  }
}

/** Where a Seraph usually answers: the address of the first Seraph source, else SERAPH_URL or its usual port. */
export function seraphUrl(core: Core): string {
  try {
    const r: any = core.db.prepare("SELECT url FROM model_sources WHERE kind = 'seraph' ORDER BY ord LIMIT 1").get()
    if (r?.url) return String(r.url)
  } catch { /* no sources table yet */ }
  try {
    const r: any = core.db.prepare("SELECT value FROM settings WHERE key = 'seraph.url'").get()
    const v = r ? String(JSON.parse(r.value) ?? '').trim() : ''
    if (v) return v
  } catch { /* nothing stored */ }
  return DEFAULT_SERAPH_URL
}

/** The model a lane and role use. The Vigil has one model for all its work. */
export function modelForLane(core: Core, lane: Lane, role: RoleKind): string {
  if (lane === 'vigil') return safeSetting<string>(core, 'choir.model.vigil', 'local').trim() || 'local'
  return safeSetting<string>(core, `choir.model.${lane}.${role}`, 'local').trim() || 'local'
}

export function fallbackForLane(core: Core, lane: Lane): string {
  if (lane === 'vigil') return ''
  return safeSetting<string>(core, `choir.fallback.${lane}`, '').trim()
}

/** Whether the Vigil may only work while its model is served on this machine (the default). */
export function vigilLocalOnly(core: Core): boolean {
  return safeSetting<boolean>(core, 'vigil.onlyWhenLocal', true) !== false
}

export function consultModel(core: Core): string {
  return safeSetting<string>(core, 'choir.consult.model', '').trim()
}

export function validateRouteMode(raw: unknown): RouteMode | undefined {
  if (raw === undefined || raw === null) return undefined
  if (raw === 'local' || raw === 'cloud' || raw === 'auto') return raw
  throw new ToolError('route must be "local", "cloud", or "auto".', 400)
}
