// Seraph spend ledger, editable price table, daily fuse, and per-day/per-model reporting.
import YAML from 'yaml'
import type { Actor, Lane } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'

export interface ModelPrice {
  in: number
  out: number
}

/** Default cloud prices in USD per 1,000,000 tokens (in / out). Editable via setting `seraph.prices`. */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  'claude-sonnet-4-5': { in: 3.0, out: 15.0 },
  'claude-sonnet-4-20250514': { in: 3.0, out: 15.0 },
  'claude-opus-4-1': { in: 15.0, out: 75.0 },
  'claude-haiku-4-5': { in: 0.8, out: 4.0 },
  'claude-3-5-sonnet-20241022': { in: 3.0, out: 15.0 },
  'claude-3-5-haiku-20241022': { in: 0.8, out: 4.0 },
  'deepseek-chat': { in: 0.27, out: 1.1 },
  'deepseek-reasoner': { in: 0.55, out: 2.19 },
  'gpt-4o': { in: 2.5, out: 10.0 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'o3-mini': { in: 1.1, out: 4.4 },
  'anthropic/claude-sonnet-4-5': { in: 3.0, out: 15.0 },
  'anthropic/claude-haiku-4-5': { in: 0.8, out: 4.0 },
  'deepseek/deepseek-chat': { in: 0.27, out: 1.1 },
  'openai/gpt-4o-mini': { in: 0.15, out: 0.6 },
  default: { in: 3.0, out: 15.0 },
}

export const DEFAULT_PRICES_TEXT = JSON.stringify(DEFAULT_PRICES, null, 2)

export function ensureSpendSchema(core: Core): void {
  core.migrate(
    'seraph.001',
    `CREATE TABLE seraph_spend (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       ts TEXT NOT NULL,
       day TEXT NOT NULL,
       provider TEXT NOT NULL,
       model TEXT NOT NULL,
       lane TEXT NOT NULL,
       label TEXT NOT NULL,
       tokens_in INTEGER NOT NULL,
       tokens_out INTEGER NOT NULL,
       cost_usd REAL NOT NULL,
       project TEXT,
       errand TEXT
     );
     CREATE INDEX seraph_spend_day ON seraph_spend(day);
     CREATE INDEX seraph_spend_day_model ON seraph_spend(day, provider, model);`,
  )
}

export function localDayKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function startOfLocalDayIso(d = new Date()): string {
  const copy = new Date(d.getTime())
  copy.setHours(0, 0, 0, 0)
  return copy.toISOString()
}

export function parsePriceTable(raw: unknown): Record<string, ModelPrice> {
  const merged: Record<string, ModelPrice> = { ...DEFAULT_PRICES }
  if (typeof raw !== 'string' || !raw.trim()) return merged
  try {
    const parsed: any = YAML.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return merged
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue
      const inP = Number((v as any).in)
      const outP = Number((v as any).out)
      if (Number.isFinite(inP) && inP >= 0 && Number.isFinite(outP) && outP >= 0) {
        merged[k] = { in: inP, out: outP }
      }
    }
  } catch {
    // Keep defaults if unparseable
  }
  return merged
}

export function getPriceTable(core: Core): Record<string, ModelPrice> {
  try {
    return parsePriceTable(core.settings.get<string>('choir.prices'))
  } catch {
    return { ...DEFAULT_PRICES }
  }
}

export function priceForModel(model: string, table: Record<string, ModelPrice>): ModelPrice {
  const m = model.trim()
  if (table[m]) return table[m]
  const lower = m.toLowerCase()
  if (table[lower]) return table[lower]

  // OpenRouter-style "provider/model" -> try stripped model id
  if (m.includes('/')) {
    const stripped = m.split('/').slice(1).join('/')
    if (table[stripped]) return table[stripped]
    if (table[stripped.toLowerCase()]) return table[stripped.toLowerCase()]
  }

  // Prefix match for dated snapshots (e.g. claude-sonnet-4-5-20250929 -> claude-sonnet-4-5)
  let bestKey = ''
  for (const key of Object.keys(table)) {
    if (key === 'default') continue
    if ((lower.startsWith(`${key.toLowerCase()}-`) || lower.startsWith(`${key.toLowerCase()}:`)) && key.length > bestKey.length) {
      bestKey = key
    }
  }
  if (bestKey) return table[bestKey]

  return table.default ?? DEFAULT_PRICES.default
}

export function roundUsd(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000
}

export function computeCostUsd(model: string, tokensIn: number, tokensOut: number, table: Record<string, ModelPrice>): number {
  const p = priceForModel(model, table)
  const usd = (Math.max(0, tokensIn) * p.in + Math.max(0, tokensOut) * p.out) / 1_000_000
  return roundUsd(usd)
}

export function getDailyFuseUsd(core: Core): number {
  try {
    const v = core.settings.get<number>('choir.cloudDailyUsd')
    return Number.isFinite(v) && v >= 0 ? v : 2
  } catch {
    return 2
  }
}

export function todayCloudUsd(core: Core, now = new Date()): number {
  const row: any = core.db.prepare(
    'SELECT COALESCE(SUM(cost_usd), 0) AS total FROM seraph_spend WHERE day = ?',
  ).get(localDayKey(now))
  return roundUsd(Number(row?.total ?? 0))
}

export function todayProviderUsd(core: Core, provider: string, now = new Date()): number {
  const row: any = core.db.prepare(
    'SELECT COALESCE(SUM(cost_usd), 0) AS total FROM seraph_spend WHERE day = ? AND provider = ?',
  ).get(localDayKey(now), provider)
  return roundUsd(Number(row?.total ?? 0))
}

export interface RecordSpendInput {
  provider: string
  model: string
  lane: Lane
  label: string
  tokensIn: number
  tokensOut: number
  costUsd: number
  project?: string
  errand?: string
  now?: Date
}

export function recordSpend(core: Core, input: RecordSpendInput): void {
  const when = input.now ?? new Date()
  core.db.prepare(
    `INSERT INTO seraph_spend (ts, day, provider, model, lane, label, tokens_in, tokens_out, cost_usd, project, errand)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    when.toISOString(),
    localDayKey(when),
    input.provider,
    input.model,
    input.lane,
    input.label,
    Math.max(0, Math.floor(input.tokensIn)),
    Math.max(0, Math.floor(input.tokensOut)),
    roundUsd(input.costUsd),
    input.project ?? null,
    input.errand ?? null,
  )
}

/** Check daily spend against `seraph.cloudDailyUsd`. Refuses with ToolError(429) and emits one
 *  `choir.fuse.blown` Scroll line per day (per limit) when blown. */
export function assertUnderDailyFuse(
  core: Core,
  ctx?: { actor?: Actor; project?: string; errand?: string; now?: Date },
): { spentUsd: number; limitUsd: number } {
  const when = ctx?.now ?? new Date()
  const limitUsd = getDailyFuseUsd(core)
  const spentUsd = todayCloudUsd(core, when)
  if (spentUsd >= limitUsd) {
    const day = localDayKey(when)
    const existing = core.scroll.query({ type: 'choir.fuse.blown', since: startOfLocalDayIso(when), limit: 50 })
    const alreadyLogged = existing.some((ev) => ev.data?.day === day && Number(ev.data?.limitUsd) === limitUsd)
    if (!alreadyLogged) {
      core.scroll.append({
        type: 'choir.fuse.blown',
        actor: ctx?.actor,
        project: ctx?.project,
        errand: ctx?.errand,
        summary: `Daily cloud spend fuse blown ($${spentUsd.toFixed(4)} / $${limitUsd.toFixed(2)}); refusing further cloud calls today.`,
        data: { day, spentUsd, limitUsd },
      })
    }
    throw new ToolError(
      `Daily cloud spend fuse blown ($${spentUsd.toFixed(4)} spent of $${limitUsd.toFixed(2)} daily limit). Raise seraph.cloudDailyUsd in Settings or wait until tomorrow.`,
      429,
    )
  }
  return { spentUsd, limitUsd }
}

export interface SpendRow {
  day: string
  provider: string
  model: string
  calls: number
  tokensIn: number
  tokensOut: number
  costUsd: number
}

export interface SpendReport {
  days: number
  todayUsd: number
  limitUsd: number
  fuseBlown: boolean
  totalUsd: number
  totals: SpendRow[]
}

export function querySpend(core: Core, days = 7, now = new Date()): SpendReport {
  const clamped = Math.min(365, Math.max(1, Math.floor(days)))
  const startDate = new Date(now.getTime())
  startDate.setDate(startDate.getDate() - (clamped - 1))
  const minDay = localDayKey(startDate)

  const rows: any[] = core.db.prepare(
    `SELECT day, provider, model,
            COUNT(*) AS calls,
            COALESCE(SUM(tokens_in), 0) AS tokens_in,
            COALESCE(SUM(tokens_out), 0) AS tokens_out,
            COALESCE(SUM(cost_usd), 0) AS cost_usd
     FROM seraph_spend
     WHERE day >= ?
     GROUP BY day, provider, model
     ORDER BY day DESC, cost_usd DESC, provider ASC, model ASC`,
  ).all(minDay)

  const totals: SpendRow[] = rows.map((r) => ({
    day: String(r.day),
    provider: String(r.provider),
    model: String(r.model),
    calls: Number(r.calls ?? 0),
    tokensIn: Number(r.tokens_in ?? 0),
    tokensOut: Number(r.tokens_out ?? 0),
    costUsd: roundUsd(Number(r.cost_usd ?? 0)),
  }))

  const totalUsd = roundUsd(totals.reduce((s, r) => s + r.costUsd, 0))
  const todayUsd = todayCloudUsd(core, now)
  const limitUsd = getDailyFuseUsd(core)

  return {
    days: clamped,
    todayUsd,
    limitUsd,
    fuseBlown: todayUsd >= limitUsd,
    totalUsd,
    totals,
  }
}
