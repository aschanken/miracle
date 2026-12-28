// Model sources: the servers Miracle asks for answers. A source is any OpenAI-compatible address (Ollama, LM Studio,
// llama.cpp, vLLM, OpenRouter, OpenAI and the like) or a Seraph, which adds its engine, roster and circuits.
// A model is named "source:model" ("ollama:qwen3:14b", "seraph:deepseek/deepseek-chat"); a name with no known source
// in front belongs to the first source, so older settings ("local", "deepseek/deepseek-chat") keep their meaning.
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'

export type SourceKind = 'seraph' | 'openai'

export interface SourceConfig {
  /** Short name used in model names: letters, digits, - and _. */
  id: string
  kind: SourceKind
  label: string
  url: string
  /** Whether calls stay on this machine or network. Guessed from the address when not set. */
  where?: 'local' | 'cloud'
  /** The model used when a lane names only this source (or "local"). Blank: the first model the server lists. */
  model?: string
  /** USD per million tokens, for cloud sources that do not report cost. */
  prices?: Record<string, { input: number; output: number }>
  order: number
}

/** Where a source's key is sealed in the Ark. Seraph's older token place is still read. */
export const KEY_SCOPE = 'models'
export const keyName = (id: string) => `key.${id}`
const LEGACY_SERAPH_SCOPE = 'seraph'
const LEGACY_SERAPH_TOKEN = 'token'

export const SOURCE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

let schemaReady = false
function ensureSchema(core: Core): void {
  if (schemaReady) return
  core.migrate('models.001', `CREATE TABLE model_sources (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, url TEXT NOT NULL,
    where_ TEXT, model TEXT, prices TEXT, ord INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);`)
  schemaReady = true
}

function rowToConfig(r: any): SourceConfig {
  let prices: SourceConfig['prices']
  try { prices = r.prices ? JSON.parse(r.prices) : undefined } catch { prices = undefined }
  return {
    id: r.id,
    kind: r.kind === 'seraph' ? 'seraph' : 'openai',
    label: r.label,
    url: r.url,
    ...(r.where_ === 'local' || r.where_ === 'cloud' ? { where: r.where_ } : {}),
    ...(r.model ? { model: r.model } : {}),
    ...(prices ? { prices } : {}),
    order: Number(r.ord) || 0,
  }
}

export function listStoredSources(core: Core): SourceConfig[] {
  ensureSchema(core)
  return (core.db.prepare('SELECT * FROM model_sources ORDER BY ord, id').all() as any[]).map(rowToConfig)
}

export function saveSource(core: Core, input: Partial<Omit<SourceConfig, 'where'>> & { id: string; where?: 'local' | 'cloud' | null }): SourceConfig {
  ensureSchema(core)
  const id = String(input.id ?? '').trim().toLowerCase()
  if (!SOURCE_ID.test(id)) throw new ToolError('A source name is a short word of letters, digits, - or _.', 400)
  const existing = listStoredSources(core).find((s) => s.id === id)
  const kind: SourceKind = input.kind === 'seraph' ? 'seraph' : input.kind === 'openai' ? 'openai' : existing?.kind ?? 'openai'
  const url = String(input.url ?? existing?.url ?? '').trim()
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new ToolError('The address starts with http:// or https://.', 400)
  // undefined keeps the old choice; null goes back to guessing from the address.
  const where = input.where === 'local' || input.where === 'cloud' ? input.where : input.where === null ? undefined : existing?.where
  const model = input.model !== undefined ? String(input.model).trim() : existing?.model
  const prices = input.prices !== undefined ? input.prices : existing?.prices
  const order = typeof input.order === 'number' ? input.order : existing?.order ?? listStoredSources(core).length
  const label = String(input.label ?? existing?.label ?? id).trim().slice(0, 60) || id
  core.db.prepare(`INSERT INTO model_sources (id, kind, label, url, where_, model, prices, ord, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, label=excluded.label, url=excluded.url, where_=excluded.where_, model=excluded.model, prices=excluded.prices, ord=excluded.ord, updated_at=excluded.updated_at`)
    .run(id, kind, label, url, where ?? null, model || null, prices ? JSON.stringify(prices) : null, order, core.now())
  return listStoredSources(core).find((s) => s.id === id)!
}

export function deleteSource(core: Core, id: string): boolean {
  ensureSchema(core)
  const r = core.db.prepare('DELETE FROM model_sources WHERE id = ?').run(id)
  try { core.ark.delete(KEY_SCOPE, keyName(id)) } catch { /* no key kept */ }
  return Number(r.changes) > 0
}

/** The key or token Miracle shows a source. Never leaves the hub through an API. */
export function sourceKey(core: Core, src: Pick<SourceConfig, 'id' | 'kind'>): string | undefined {
  const own = core.ark.get(KEY_SCOPE, keyName(src.id))
  if (own) return own
  if (src.kind === 'seraph') return core.ark.get(LEGACY_SERAPH_SCOPE, LEGACY_SERAPH_TOKEN) ?? process.env.SERAPH_TOKEN
  if (src.id === 'env') return process.env.OPENAI_API_KEY
  return undefined
}

export function setSourceKey(core: Core, src: Pick<SourceConfig, 'id' | 'kind'>, key: string | null): void {
  if (key) core.ark.set(KEY_SCOPE, keyName(src.id), key)
  else {
    core.ark.delete(KEY_SCOPE, keyName(src.id))
    if (src.kind === 'seraph') core.ark.delete(LEGACY_SERAPH_SCOPE, LEGACY_SERAPH_TOKEN)
  }
}

/**
 * A hub that used Seraph before sources existed (a Seraph token in the Ark, or a Seraph address set) gets that
 * Seraph as its first source, once, so it keeps working. A new hub starts with none and is asked on first run.
 */
export function adoptLegacySeraph(core: Core, defaultUrl: string): void {
  ensureSchema(core)
  if (listStoredSources(core).length > 0) return
  const done = core.db.prepare("SELECT 1 FROM _migrations WHERE name = 'models.adopt-seraph'").get()
  if (done) return
  const stored: any = core.db.prepare("SELECT value FROM settings WHERE key = 'seraph.url'").get()
  let url = ''
  try { url = stored ? String(JSON.parse(stored.value) ?? '') : '' } catch { url = '' }
  const hasToken = Boolean(core.ark.get(LEGACY_SERAPH_SCOPE, LEGACY_SERAPH_TOKEN))
  const hasModelChoice = Boolean(core.db.prepare("SELECT 1 FROM settings WHERE key LIKE 'choir.model.%' OR key LIKE 'choir.fallback.%'").get())
  if (url || hasToken || hasModelChoice || process.env.SERAPH_URL) {
    saveSource(core, { id: 'seraph', kind: 'seraph', label: 'Seraph', url: url || defaultUrl, order: 0 })
  }
  core.db.prepare('INSERT OR IGNORE INTO _migrations (name, at) VALUES (?, ?)').run('models.adopt-seraph', core.now())
}

/** A source given by the environment (for Docker and headless installs): OPENAI_BASE_URL and OPENAI_API_KEY. */
export function envSource(): SourceConfig | null {
  const url = (process.env.MIRACLE_MODEL_URL || process.env.OPENAI_BASE_URL || '').trim()
  if (!url) return null
  const model = (process.env.MIRACLE_MODEL || '').trim()
  return { id: 'env', kind: 'openai', label: 'From the environment', url, ...(model ? { model } : {}), order: -1 }
}

/** Loopback, private ranges, the tailnet and .local names count as this machine or network. */
export function guessWhere(url: string): 'local' | 'cloud' {
  let host = ''
  try { host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '') } catch { return 'cloud' }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal') || host.endsWith('.ts.net')) return 'local'
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return 'local'
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  if (m) {
    const a = Number(m[1]), b = Number(m[2])
    if (a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)) return 'local'
  }
  if (!host.includes('.')) return 'local'
  return 'cloud'
}

export const whereOf = (src: SourceConfig): 'local' | 'cloud' => src.where ?? guessWhere(src.url)

/** Split "source:model" when the part before the first colon is a known source; otherwise it is the first source's. */
export function splitRef(ref: string, ids: string[]): { source: string | undefined; model: string } {
  const r = ref.trim()
  const i = r.indexOf(':')
  if (i > 0) {
    const head = r.slice(0, i).toLowerCase()
    if (ids.includes(head)) return { source: head, model: r.slice(i + 1) }
  }
  return { source: ids[0], model: r }
}

/** Common local servers and the ports they answer on, for the first-run search. */
export const KNOWN_LOCAL_SERVERS: { id: string; label: string; kind: SourceKind; url: string; probe: string }[] = [
  { id: 'seraph', label: 'Seraph', kind: 'seraph', url: 'http://127.0.0.1:6226', probe: '/api/health' },
  { id: 'ollama', label: 'Ollama', kind: 'openai', url: 'http://127.0.0.1:11434', probe: '/v1/models' },
  { id: 'lmstudio', label: 'LM Studio', kind: 'openai', url: 'http://127.0.0.1:1234', probe: '/v1/models' },
  { id: 'llamacpp', label: 'llama.cpp server', kind: 'openai', url: 'http://127.0.0.1:8080', probe: '/v1/models' },
  { id: 'vllm', label: 'vLLM', kind: 'openai', url: 'http://127.0.0.1:8000', probe: '/v1/models' },
]

export async function detectLocalServers(fetchImpl: typeof fetch = fetch): Promise<{ id: string; label: string; kind: SourceKind; url: string; models: string[] }[]> {
  const found = await Promise.all(KNOWN_LOCAL_SERVERS.map(async (s) => {
    try {
      const res = await fetchImpl(`${s.url}${s.probe}`, { signal: AbortSignal.timeout(1200) })
      if (!res.ok) return null
      let models: string[] = []
      if (s.kind === 'openai') {
        const body: any = await res.json().catch(() => ({}))
        const list: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
        models = list.map((m) => m?.id ?? m?.name).filter((x): x is string => typeof x === 'string')
      }
      return { id: s.id, label: s.label, kind: s.kind, url: s.url, models }
    } catch { return null }
  }))
  return found.filter((x): x is NonNullable<typeof x> => Boolean(x))
}

/** The settings that hold a model name. */
const CHOICE_KEYS = ['choir.model.you.small', 'choir.model.you.large', 'choir.model.errands.small', 'choir.model.errands.large', 'choir.model.vigil', 'choir.fallback.you', 'choir.fallback.errands', 'choir.consult.model']

/**
 * A plain model name belongs to whichever source is first, so when the first source changes (one removed, added
 * in front, or moved) every stored choice is rewritten against the new order and keeps meaning the same model.
 * A choice whose source is gone keeps its source's name in front, so it shows as not found instead of quietly
 * pointing somewhere else.
 */
export function pinChoices(core: Core, before: string[], after: string[]): number {
  if (before[0] === after[0]) return 0
  let changed = 0
  for (const key of CHOICE_KEYS) {
    const row: any = core.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    let v: unknown
    try { v = row ? JSON.parse(row.value) : undefined } catch { v = undefined }
    // A choice left at its default ("local", or blank) means "the first source's own model" and follows the order.
    if (typeof v !== 'string' || !v.trim()) continue
    const { source, model } = splitRef(v, before)
    if (!source) continue
    const next = source === after[0] ? model : `${source}:${model}`
    if (next === v) continue
    core.db.prepare('UPDATE settings SET value = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(next), core.now(), key)
    changed++
  }
  return changed
}
