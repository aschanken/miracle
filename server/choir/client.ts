// The door to Seraph, the engine wrapper on this machine that serves every model (the local engine and the cloud
// lanes) through one OpenAI-compatible endpoint. Miracle no longer talks to llama.cpp, Talent or a cloud provider
// for inference: it asks Seraph, names itself in Seraph's ledger, and lets Seraph hold the keys.
import type { ChatMsg, CompleteOpts, CompleteResult } from '../core/core.ts'
import { stripThinking } from './providers.ts'

export const CLIENT_NAME = 'miracle'

/** One model as Seraph's roster lists it (GET /api/models). */
export interface RosterEntry {
  id: string
  /** 'local' | 'anthropic' | 'deepseek' | 'openrouter' | 'claude-sub' */
  lane: string
  upstream?: string
  label?: string
  window?: number | null
  /** USD per million tokens */
  price?: { input: number; output: number; cacheRead?: number }
  enabled: boolean
  ready: boolean
  why?: string
}

export type EnginePhase = 'absent' | 'stopped' | 'starting' | 'loading' | 'ready' | 'sleeping' | 'stopping' | 'crashed' | 'external' | 'unreachable'

/** The parts of Seraph's live frame (GET /api/glance) that Miracle shows. */
export interface Glance {
  phase: EnginePhase | string
  progress?: number
  modelId: string | null
  profile: string | null
  nCtx: number | null
  readTps?: number | null
  writeTps?: number | null
  inflight?: number
  slots?: { id: number; busy: boolean }[]
  vram?: { usedMiB: number | null; totalMiB: number | null }
  lanes?: { lane: string; inflight: number; lastAt: number | null; lastModel: string | null }[]
}

/** One circuit as Seraph's route board shows it (GET /api/routes). Only the fields Miracle reads. */
export interface RouteHop { id: string; target: string; kind: 'source' | 'circuit'; state: string; label?: string; provider?: string | null; lane?: string | null; why?: string }
export interface RouteCircuit { id: string; alias: string; label?: string; enabled?: boolean; state: string; activeHop: string | null; hops: RouteHop[] }

export interface Health { ok: boolean; version?: string; observe?: boolean; uptimeS?: number; engineUrl?: string | null }

export interface ProviderRow { id: string; label?: string; key?: string | null; set?: boolean; [k: string]: unknown }

/** Seraph refused or could not be reached. `code` is Seraph's own error code when it gave one. */
export class SourceError extends Error {
  readonly status: number
  readonly code?: string
  /** true when Seraph itself did not answer (connection refused, timeout) */
  readonly unreachable: boolean
  constructor(message: string, status: number, code?: string, unreachable = false) {
    super(message)
    this.status = status
    this.code = code
    this.unreachable = unreachable
  }
}

/** Codes that mean the local engine cannot take this call right now, so a configured fallback may. */
export const LOCAL_BUSY_CODES = new Set(['talent_holds', 'engine_unreachable', 'engine_absent', 'engine_loading', 'standby'])

/** A model id that Seraph sends to a cloud lane: it carries a lane prefix ("claude/…", "deepseek/…", "openrouter/…"). */
export function isCloudModel(id: string | undefined | null): boolean {
  if (!id) return false
  return /^(claude|claude-sub|deepseek(@[a-z0-9_-]+)?|openrouter)\//i.test(id.trim())
}

/** The Seraph lane a model id goes to. */
export function laneOfModel(id: string): string {
  const m = id.trim().toLowerCase()
  if (m.startsWith('claude-sub/')) return 'claude-sub'
  if (m.startsWith('claude/')) return 'anthropic'
  if (/^deepseek(@[a-z0-9_-]+)?\//.test(m)) return 'deepseek'
  if (m.startsWith('openrouter/')) return 'openrouter'
  return 'local'
}

/** Old Miracle settings named a provider and a bare model. Seraph names both in one id. */
export function seraphIdFor(provider: string | undefined, model: string | undefined): string {
  const p = (provider ?? '').trim().toLowerCase()
  const m = (model ?? '').trim()
  if (!m) return p && p !== 'local' ? '' : 'local'
  if (isCloudModel(m) || !p || p === 'local') return m
  if (p === 'anthropic') return `claude/${m}`
  if (p === 'deepseek') return `deepseek/${m}`
  if (p === 'openrouter') return `openrouter/${m}`
  return m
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

async function readError(res: Response): Promise<{ message: string; code?: string }> {
  const raw = await res.text().catch(() => '')
  let j: any = null
  try { j = raw ? JSON.parse(raw) : null } catch { j = null }
  const e = j?.error
  if (e && typeof e === 'object') {
    const code = typeof e.code === 'string' ? e.code : undefined
    return { message: String(e.message ?? raw).slice(0, 400), code }
  }
  if (typeof e === 'string') return { message: [e, typeof j?.detail === 'string' ? j.detail : ''].filter(Boolean).join(': ').slice(0, 400), code: typeof j?.code === 'string' ? j.code : undefined }
  return { message: raw.slice(0, 400) || `HTTP ${res.status}` }
}

export interface SourceClientOptions {
  /** Base address, read on every call so a changed setting applies at once. */
  url: () => string
  /** The seraph_… token or the source's API key, when one is kept. */
  token: () => string | undefined
  /**
   * 'seraph' speaks Seraph's own extras (its headers, /api/health, the roster, the engine). 'openai' is any
   * OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, OpenAI…): only /v1 is used.
   */
  flavor?: 'seraph' | 'openai'
  /** A name for the server in error messages ("Seraph", "Ollama"…). */
  name?: () => string
  fetch?: typeof fetch
  timeoutMs?: number
}

export interface ChatCallOptions {
  /** Ask Seraph to refuse rather than leave this machine. */
  localOnly?: boolean
  /** The server runs on this machine or network, so llama.cpp's own switches (prompt cache, thinking) may be sent. */
  local?: boolean
  /** Ledger tag (x-seraph-mode). */
  mode?: string
  timeoutMs?: number
}

export function createSourceClient(o: SourceClientOptions) {
  const doFetch = o.fetch ?? fetch
  const defaultTimeout = o.timeoutMs && o.timeoutMs > 0 ? o.timeoutMs : (Number(process.env.SERAPH_LOCAL_TIMEOUT_MS) || 300_000)
  const flavor = o.flavor ?? 'seraph'
  const isSeraph = flavor === 'seraph'
  const name = () => o.name?.() || (isSeraph ? 'Seraph' : 'The model server')
  // An OpenAI-style base often already ends in /v1 (https://openrouter.ai/api/v1); the paths below add their own.
  const base = () => {
    const b = o.url().trim().replace(/\/+$/, '')
    return isSeraph ? b : b.replace(/\/v1$/, '')
  }

  function headers(extra: Record<string, string> = {}, write = false): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', ...(isSeraph ? { 'x-seraph-client': CLIENT_NAME } : {}), ...extra }
    const t = o.token()?.trim()
    if (t) h.authorization = `Bearer ${t}`
    if (write && isSeraph) h['x-seraph'] = '1'
    return h
  }

  async function send(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number; write?: boolean } = {}): Promise<Response> {
    const b = base()
    if (!b) throw new SourceError(`No address is set for ${name()}.`, 503, 'no_address', true)
    try {
      return await doFetch(`${b}${path}`, {
        method: init.method ?? 'GET',
        headers: headers(init.headers, init.write),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
      })
    } catch (err: any) {
      throw new SourceError(`${name()} is not answering at ${b}: ${err?.message ?? err}`, 503, 'seraph_unreachable', true)
    }
  }

  async function json<T>(path: string, init: Parameters<typeof send>[1] = {}): Promise<T> {
    const res = await send(path, init)
    if (!res.ok) {
      const e = await readError(res)
      throw new SourceError(e.message, res.status, e.code)
    }
    return (await res.json()) as T
  }

  function chatBody(opts: CompleteOpts, model: string, localServer?: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model,
      messages: opts.messages.map((m: ChatMsg) => {
        const out: Record<string, unknown> = { role: m.role, content: m.content }
        if (m.name) out.name = m.name
        if (m.tool_call_id) out.tool_call_id = m.tool_call_id
        if (m.tool_calls) out.tool_calls = m.tool_calls
        return out
      }),
    }
    // llama.cpp's own switches; a cloud API refuses fields it does not know.
    const local = localServer ?? (isSeraph && !isCloudModel(model))
    if (local) body.cache_prompt = true
    if (opts.schema) body.response_format = { type: 'json_schema', json_schema: { name: 'out', schema: opts.schema, strict: true } }
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
    }
    if (opts.maxTokens != null) body.max_tokens = opts.maxTokens
    if (opts.temperature != null) body.temperature = opts.temperature
    // The local model thinks by default and spends a short budget on thoughts nobody reads. Both keys together:
    // its template refuses either one alone as a conflict with the profile's own reasoning effort.
    if (opts.think === false && local) body.chat_template_kwargs = { enable_thinking: false, reasoning_effort: 'off' }
    return body
  }

  /** One chat completion through Seraph. Never streams; returns the answer with thinking stripped. */
  async function chat(opts: CompleteOpts, model: string, call: ChatCallOptions = {}): Promise<CompleteResult & { costUsd?: number; where?: string; servedBy?: string }> {
    const extra = callHeaders(call)
    const timeoutMs = call.timeoutMs ?? ((opts as { timeoutMs?: number }).timeoutMs || defaultTimeout)
    const body = chatBody(opts, model, call.local)
    let res = await send('/v1/chat/completions', { method: 'POST', body, headers: extra, timeoutMs })
    // A chat template that does not take the thinking switch says so with a 500: ask again the ordinary way.
    if (body.chat_template_kwargs && !res.ok && res.status >= 500 && ![502, 503, 504].includes(res.status)) {
      const { chat_template_kwargs: _k, ...plain } = body
      res = await send('/v1/chat/completions', { method: 'POST', body: plain, headers: extra, timeoutMs })
    }
    if (!res.ok) {
      const e = await readError(res)
      throw new SourceError(`${name()}: ${e.message}`, res.status, e.code)
    }
    const data: any = await res.json()
    const msg = data?.choices?.[0]?.message ?? {}
    const text = stripThinking(typeof msg.content === 'string' ? msg.content : '')
    let toolCalls: CompleteResult['toolCalls']
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      toolCalls = msg.tool_calls.map((tc: any, idx: number) => ({
        id: tc.id ?? `call_${idx}`,
        name: tc.function?.name ?? '',
        arguments: safeParseJson(tc.function?.arguments) ?? {},
      }))
    }
    const cost = Number(data?.usage?.cost)
    // Seraph stamps every reply with where it was served; for a circuit that is the only way to know.
    const where = res.headers.get('x-seraph-where') ?? undefined
    const servedBy = res.headers.get('x-seraph-served-by') ?? undefined
    return {
      text,
      json: opts.schema ? safeParseJson(text) : undefined,
      toolCalls,
      usage: { in: Number(data?.usage?.prompt_tokens ?? 0), out: Number(data?.usage?.completion_tokens ?? 0) },
      model: typeof data?.model === 'string' && data.model ? data.model : model,
      ...(Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
      ...(where ? { where } : {}),
      ...(servedBy ? { servedBy } : {}),
    }
  }

  /** A raw OpenAI-style body, for callers that build their own (the verifier's image question). */
  async function chatRaw(body: Record<string, unknown>, call: ChatCallOptions = {}): Promise<any> {
    const res = await send('/v1/chat/completions', { method: 'POST', body, headers: callHeaders(call), timeoutMs: call.timeoutMs ?? defaultTimeout })
    if (!res.ok) {
      const e = await readError(res)
      throw new SourceError(`${name()}: ${e.message}`, res.status, e.code)
    }
    return res.json()
  }

  function callHeaders(call: ChatCallOptions): Record<string, string> {
    const extra: Record<string, string> = {}
    if (!isSeraph) return extra
    if (call.localOnly) extra['x-seraph-local-only'] = '1'
    if (call.mode) extra['x-seraph-mode'] = call.mode.slice(0, 60)
    return extra
  }

  /** The models an OpenAI-compatible server lists (GET /v1/models), as roster rows. */
  async function openaiModels(where: 'local' | 'cloud'): Promise<RosterEntry[]> {
    const body = await json<any>('/v1/models', { timeoutMs: 4000 })
    const list: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
    const out: RosterEntry[] = []
    for (const item of list) {
      const id = item?.id ?? item?.model ?? item?.name
      if (typeof id !== 'string' || !id || out.some((m) => m.id === id)) continue
      const window = Number(item?.context_length ?? item?.contextLength ?? item?.meta?.n_ctx) || null
      out.push({ id, lane: where, label: typeof item?.name === 'string' && item.name !== id ? item.name : id, window, enabled: true, ready: true })
    }
    return out
  }

  return {
    base,
    flavor,
    chat,
    chatRaw,
    openaiModels,
    health: () => json<Health>('/api/health', { timeoutMs: 1500 }),
    models: async () => (await json<{ models: RosterEntry[] }>('/api/models', { timeoutMs: 2500 })).models ?? [],
    glance: () => json<Glance>('/api/glance', { timeoutMs: 2500 }),
    /** The route board: every circuit and the hop a request sent now would take. Needs engine-read or admin. */
    routes: async () => (await json<{ circuits?: RouteCircuit[] }>('/api/routes', { timeoutMs: 2500 })).circuits ?? [],
    claim: (body: { kind: 'use' | 'profile' | 'card'; holder: string; ttlSec?: number; profile?: string; vision?: boolean; minCtx?: number }) =>
      json<{ ok: true; claim: { profile?: string }; moved: boolean; message: string; state?: any }>('/api/engine/claim', { method: 'POST', body, write: true, timeoutMs: 180_000 }),
    release: (holder: string, kind?: string) =>
      json<{ ok: true; restored: boolean; message: string }>('/api/engine/claim', { method: 'DELETE', body: { holder, ...(kind ? { kind } : {}) }, write: true, timeoutMs: 60_000 }),
    /** An engine action (start, stop, restart). Seraph's 428 asks for confirmation; Miracle confirms on the owner's press. */
    action: (id: string, confirm = false) =>
      json<{ message: string }>(`/api/engine/actions/${encodeURIComponent(id)}`, { method: 'POST', body: {}, write: true, headers: confirm ? { 'x-seraph-confirm': id } : {}, timeoutMs: 60_000 }),
    // Owner-only in Seraph: these answer 403 unless the token was granted admin.
    providers: () => json<ProviderRow[] | { providers: ProviderRow[] }>('/api/providers').then((r) => (Array.isArray(r) ? r : r.providers ?? [])),
    setProviderKey: (id: string, key: string | null) => json<unknown>(`/api/providers/${encodeURIComponent(id)}/key`, { method: 'PUT', body: { key }, write: true }),
    putModel: (id: string, body: Record<string, unknown>) => json<unknown>(`/api/models/${encodeURIComponent(id)}`, { method: 'PUT', body, write: true }),
    deleteModel: (id: string) => json<unknown>(`/api/models/${encodeURIComponent(id)}`, { method: 'DELETE', body: {}, write: true }),
  }
}

export type SourceClient = ReturnType<typeof createSourceClient>
