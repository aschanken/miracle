// Seraph helpers: the engine's blocked states, thinking stripping, and the deterministic stand-in used in tests.
import type { ChatMsg, CompleteOpts, CompleteResult } from '../core/core.ts'

export interface StandIn {
  readonly name: string
  complete(opts: CompleteOpts, model: string): Promise<CompleteResult>
}

export type LocalBlockedReason = 'standby' | 'comfy' | 'lent' | 'loading' | 'switching' | 'cloud' | 'down'

export interface LocalStatus {
  engine?: string
  profile?: string
  vision?: boolean
  parallel?: number
  ctxSize?: number
  blocked?: LocalBlockedReason
}

export interface ProbeResult {
  reachable: boolean
  models: string[]
  talentReachable?: boolean
  talentHasV1?: boolean
  talentModel?: string
  local?: LocalStatus
}

const BLOCKED_MAP: Record<string, LocalBlockedReason> = {
  standby: 'standby',
  engine_standby: 'standby',
  comfy: 'comfy',
  gpu_held_by_comfy: 'comfy',
  flare: 'comfy',
  lent: 'lent',
  engine_lent: 'lent',
  engine_lent_lip: 'lent',
  loading: 'loading',
  engine_loading: 'loading',
  switching: 'switching',
  engine_switching: 'switching',
  cloud: 'cloud',
  cloud_only: 'cloud',
  down: 'down',
  engine_down: 'down',
}

export function normalizeBlockedReason(raw: unknown): LocalBlockedReason | undefined {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim().toLowerCase()
  return BLOCKED_MAP[key]
}

export function blockedReasonMessage(blocked: LocalBlockedReason): string {
  switch (blocked) {
    case 'standby': return 'The engine is in Gaming Standby.'
    case 'comfy': return 'FLARE holds the GPU for ComfyUI.'
    case 'lent': return 'The local engine is held by someone else right now.'
    case 'loading': return 'The local model is loading.'
    case 'switching': return 'The local model is switching profiles.'
    case 'cloud': return 'Inference is set to cloud-only mode.'
    case 'down': return 'The local model is down, or Seraph is not answering.'
  }
}

export function blockedBadgeLabel(blocked: LocalBlockedReason): string {
  switch (blocked) {
    case 'standby': return 'Gaming Standby'
    case 'comfy': return 'FLARE holds GPU'
    case 'lent': return 'Held elsewhere'
    case 'loading': return 'Loading model'
    case 'switching': return 'Switching profile'
    case 'cloud': return 'Cloud-only mode'
    case 'down': return 'Offline'
  }
}

/** Strip <think>...</think> blocks and trim whitespace. Never leak raw unclosed CoT when output truncates inside <think>. */
export function stripThinking(text: string): string {
  if (!text) return ''
  let out = text.replace(/<think>[\s\S]*?<\/think>\s*/gi, '')
  // If truncated mid-think tag, keep only preceding non-thought text; never leak unclosed internal reasoning.
  const openIdx = out.search(/<think>/i)
  if (openIdx >= 0) {
    out = out.slice(0, openIdx).trim()
  }
  return out.replace(/<\/think>/gi, '').trim()
}

function safeParseJson(raw: unknown): any {
  if (typeof raw !== 'string') return raw
  const trimmed = raw.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fenced) {
      try { return JSON.parse(fenced[1].trim()) } catch { /* fall through */ }
    }
    return undefined
  }
}

function lastUserGist(messages: ChatMsg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && messages[i].content.trim()) {
      const cleaned = messages[i].content.replace(/\s+/g, ' ').trim()
      return cleaned.length > 80 ? cleaned.slice(0, 77) + '...' : cleaned
    }
  }
  return 'request'
}

/** Build a minimal deterministic value satisfying a JSON Schema. */
export function buildFromSchema(schema: Record<string, unknown>, gist: string, depth = 0): any {
  if (!schema || typeof schema !== 'object' || depth > 8) return null
  if ('const' in schema) return schema.const
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0]
  if ('default' in schema && schema.default !== undefined) return schema.default
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return buildFromSchema(schema.anyOf[0] as Record<string, unknown>, gist, depth + 1)
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return buildFromSchema(schema.oneOf[0] as Record<string, unknown>, gist, depth + 1)
  }

  const rawType = Array.isArray(schema.type) ? schema.type[0] : schema.type
  const type = rawType ?? (schema.properties ? 'object' : schema.items ? 'array' : 'string')

  switch (type) {
    case 'object': {
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(props)) {
        out[k] = buildFromSchema(v, gist, depth + 1)
      }
      return out
    }
    case 'array': {
      const min = typeof schema.minItems === 'number' ? schema.minItems : 0
      const itemSchema = (schema.items ?? { type: 'string' }) as Record<string, unknown>
      const arr: unknown[] = []
      for (let i = 0; i < min; i++) arr.push(buildFromSchema(itemSchema, gist, depth + 1))
      return arr
    }
    case 'boolean':
      return true
    case 'integer':
    case 'number':
      return typeof schema.minimum === 'number' ? schema.minimum : 0
    case 'null':
      return null
    case 'string':
    default: {
      const maxLen = typeof schema.maxLength === 'number' ? schema.maxLength : undefined
      const base = gist || 'ok'
      return maxLen != null && base.length > maxLen ? base.slice(0, maxLen) : base
    }
  }
}

export function createMockProvider(): StandIn {
  return {
    name: 'mock',
    async complete(opts: CompleteOpts): Promise<CompleteResult> {
      const gist = lastUserGist(opts.messages)
      const inChars = opts.messages.reduce((s, m) => s + (m.content?.length ?? 0), 0)
      if (opts.schema) {
        const obj = buildFromSchema(opts.schema, gist)
        const text = JSON.stringify(obj)
        return {
          text,
          json: obj,
          usage: { in: Math.max(1, Math.ceil(inChars / 4)), out: Math.max(1, Math.ceil(text.length / 4)) },
          model: 'mock',
        }
      }
      // Deterministic one-paragraph plain reply; never invokes tools.
      const text = `Mock Seraph reply for "${gist}". Local inference is currently using the deterministic mock provider, so no external model or tool call was executed.`
      return {
        text,
        usage: { in: Math.max(1, Math.ceil(inChars / 4)), out: Math.max(1, Math.ceil(text.length / 4)) },
        model: 'mock',
      }
    },
  }
}
