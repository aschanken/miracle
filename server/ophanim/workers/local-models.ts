// What the chosen model source offers, for workers that bring their own agent loop (Hermes, pi).

export interface LocalModel {
  id: string
  /** Context window in tokens, when the engine says. */
  context?: number
}

/** A window every local coding worker can live with; Hermes refuses to start with less. */
export const LOCAL_CONTEXT_TOKENS = 65_536

/** An OpenAI-style base address with its /v1 (given with or without it). */
export function v1Base(url: string): string {
  const b = url.trim().replace(/\/+$/, '')
  return /\/v1$/.test(b) ? b : `${b}/v1`
}

export async function listLocalModels(llamaUrl: string, key?: string): Promise<LocalModel[]> {
  if (!llamaUrl || process.env.SERAPH_PROVIDER === 'mock') return []
  try {
    const res = await fetch(`${v1Base(llamaUrl)}/models`, { signal: AbortSignal.timeout(1500), ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}) })
    if (!res.ok) return []
    const body: any = await res.json().catch(() => ({}))
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
    const out: LocalModel[] = []
    for (const item of list) {
      const id = item?.id ?? item?.model ?? item?.name
      if (typeof id !== 'string' || !id || out.some((m) => m.id === id)) continue
      const context = Number(item?.context_length ?? item?.contextLength ?? item?.meta?.n_ctx)
      out.push(context > 0 ? { id, context } : { id })
    }
    return out
  } catch {
    return []
  }
}

/** The model an errand asked for, then the source's chosen one, then whichever one the server lists first. */
export async function resolveLocalModel(llamaUrl: string, preferred?: string, opts: { key?: string; fallback?: string } = {}): Promise<LocalModel> {
  const models = await listLocalModels(llamaUrl, opts.key)
  const want = [preferred, opts.fallback].find((m) => m && m !== 'mock')
  if (want) return models.find((m) => m.id === want) ?? { id: want }
  return models[0] ?? { id: 'local' }
}
