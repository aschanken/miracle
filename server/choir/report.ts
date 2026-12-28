// Cost report per project and across projects: aggregates Scroll `seraph.call` lines,
// Ophanim errand budgets/spend, and (when brief p is merged) `seraph_spend` / price tables.
import YAML from 'yaml'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'

export type PricingStatus = 'known' | 'unknown'

export interface CostTotals {
  calls: number
  tokensIn: number
  tokensOut: number
  tokens: number
  cloudUsd: number
  minutes: number
}

export interface CostByDay {
  day: string
  calls: number
  tokensIn: number
  tokensOut: number
  tokens: number
  cloudUsd: number
  minutes: number
}

export interface CostByWorker {
  worker: string
  where: 'local' | 'cloud'
  calls: number
  errands: number
  tokensIn: number
  tokensOut: number
  tokens: number
  cloudUsd: number
  minutes: number
}

export interface CostByErrand {
  errand: string
  project?: string
  title: string
  worker: string
  tokens: number
  cloudUsd: number
  minutes: number
  budget?: { tokens?: number; minutes?: number }
}

export interface CostByProject {
  project: string
  calls: number
  tokensIn: number
  tokensOut: number
  tokens: number
  cloudUsd: number
  minutes: number
}

export interface CostReport {
  project?: string
  days: number
  since: string
  pricing: PricingStatus
  total: CostTotals
  byDay: CostByDay[]
  byWorker: CostByWorker[]
  byErrand: CostByErrand[]
  local: { calls: number; tokens: number }
  byProject?: CostByProject[]
}

export interface CostReportOptions {
  project?: string
  days?: number
  /** Override current time (ms) for deterministic tests. */
  nowMs?: number
}

const CLOUD_WORKERS = new Set([
  'claude',
  'agy',
  'grok',
  'anthropic',
  'openai',
  'openrouter',
  'deepseek',
  'google',
  'gemini',
  'xai',
  'cloud',
])

const LOCAL_PROVIDERS = new Set(['llama.cpp', 'llama', 'mock', 'local', 'talent', 'seraph', 'hermes', 'pi'])

function roundUsd(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000
}

function roundMin(n: number): number {
  return Math.round(n * 1000) / 1000
}

function safeNum(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function toLocalDay(iso: string): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 10)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function classifyWorker(core: Core, worker: string): 'local' | 'cloud' {
  // The worker registry knows presets and added agents; the lists below cover providers and names it does not.
  const known = core.services.ophanim?.workerWhere?.(worker)
  if (known) return known
  const key = worker.toLowerCase()
  if (LOCAL_PROVIDERS.has(key)) return 'local'
  if (CLOUD_WORKERS.has(key)) return 'cloud'
  return 'local'
}

function isCloudProvider(provider: string): boolean {
  const key = provider.toLowerCase()
  return !LOCAL_PROVIDERS.has(key)
}

function tableExists(core: Core, name: string): boolean {
  const row = core.db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name)
  return Boolean(row)
}

function tableColumns(core: Core, name: string): Set<string> {
  const rows = core.db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]
  return new Set(rows.map((r) => r.name))
}

function pickCol(cols: Set<string>, candidates: string[]): string | undefined {
  return candidates.find((c) => cols.has(c))
}

interface ModelPrice {
  in: number
  out: number
}

function extractPriceTable(core: Core): {
  hasPricingSource: boolean
  estimate(model: string | undefined, tokensIn: number, tokensOut: number): number | undefined
} {
  const svc = core.services.choir
  const estimateFn = typeof svc?.estimateCost === 'function' ? svc.estimateCost : undefined

  const rawTable: Record<string, ModelPrice> = {}
  let foundTable = false

  const ingestMap = (obj: unknown) => {
    if (!obj || typeof obj !== 'object') return
    for (const [k, v] of Object.entries(obj as Record<string, any>)) {
      if (v && typeof v === 'object') {
        const pin = Number(v.in ?? v.input ?? v.prompt)
        const pout = Number(v.out ?? v.output ?? v.completion)
        if (Number.isFinite(pin) && Number.isFinite(pout) && (pin >= 0 || pout >= 0)) {
          rawTable[k] = { in: pin, out: pout }
          foundTable = true
        }
      }
    }
  }

  ingestMap(svc?.priceTable)
  ingestMap(svc?.pricing)
  ingestMap(svc?.prices)

  // Check optional Seraph pricing settings defined by brief p without throwing when absent.
  for (const key of ['choir.prices', 'choir.priceTable', 'choir.pricing']) {
    try {
      const val: unknown = core.settings.get(key)
      if (typeof val === 'string' && val.trim()) {
        try { ingestMap(YAML.parse(val)) } catch { /* ignore unparseable */ }
      } else if (val && typeof val === 'object') {
        ingestMap(val)
      }
    } catch { /* setting not defined */ }
  }

  return {
    hasPricingSource: Boolean(estimateFn || foundTable),
    estimate(model: string | undefined, tokensIn: number, tokensOut: number): number | undefined {
      if (!model) return undefined
      if (estimateFn) {
        try {
          const v = estimateFn(model, tokensIn, tokensOut)
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
        } catch { /* fallback to table */ }
      }
      const p = rawTable[model]
      if (!p) return undefined
      return (tokensIn * p.in + tokensOut * p.out) / 1_000_000
    },
  }
}

interface SpendRow {
  ts: string
  project?: string
  errand?: string
  provider?: string
  model?: string
  tokensIn: number
  tokensOut: number
  usd: number
  ms: number
  matched?: boolean
}

function readSeraphSpend(core: Core, sinceIso: string, project?: string): { exists: boolean; rows: SpendRow[] } {
  if (!tableExists(core, 'seraph_spend')) return { exists: false, rows: [] }
  const cols = tableColumns(core, 'seraph_spend')
  const tsCol = pickCol(cols, ['ts', 'at', 'created_at'])
  const usdCol = pickCol(cols, ['usd', 'cloud_usd', 'cost_usd', 'cost'])
  if (!tsCol || !usdCol) return { exists: true, rows: [] }

  const projCol = pickCol(cols, ['project'])
  const errandCol = pickCol(cols, ['errand'])
  const provCol = pickCol(cols, ['provider'])
  const modelCol = pickCol(cols, ['model'])
  const inCol = pickCol(cols, ['tokens_in', 'tokensIn'])
  const outCol = pickCol(cols, ['tokens_out', 'tokensOut'])
  const msCol = pickCol(cols, ['ms'])

  const where = [`${tsCol} >= ?`]
  const args: any[] = [sinceIso]
  if (project && projCol) {
    where.push(`${projCol} = ?`)
    args.push(project)
  }

  try {
    const rawRows = core.db
      .prepare(`SELECT * FROM seraph_spend WHERE ${where.join(' AND ')} ORDER BY ${tsCol} ASC, rowid ASC`)
      .all(...args) as any[]

    const rows: SpendRow[] = rawRows.map((r) => ({
      ts: String(r[tsCol]),
      project: projCol && r[projCol] ? String(r[projCol]) : undefined,
      errand: errandCol && r[errandCol] ? String(r[errandCol]) : undefined,
      provider: provCol && r[provCol] ? String(r[provCol]) : undefined,
      model: modelCol && r[modelCol] ? String(r[modelCol]) : undefined,
      tokensIn: inCol ? safeNum(r[inCol]) : 0,
      tokensOut: outCol ? safeNum(r[outCol]) : 0,
      usd: safeNum(r[usdCol]),
      ms: msCol ? safeNum(r[msCol]) : 0,
    }))
    return { exists: true, rows }
  } catch {
    return { exists: true, rows: [] }
  }
}

interface ErrandRow {
  id: string
  project: string
  title: string
  worker: string
  model?: string
  budget: { tokens?: number; minutes?: number }
  spent: { tokens: number; minutes: number }
  createdAt: string
  updatedAt: string
}

function parseErrandRow(r: any): ErrandRow {
  let budget: { tokens?: number; minutes?: number } = {}
  let spent: { tokens: number; minutes: number } = { tokens: 0, minutes: 0 }
  try { budget = JSON.parse(r.budget_json || '{}') } catch { /* ignore */ }
  try {
    const s = JSON.parse(r.spent_json || '{}')
    spent = { tokens: safeNum(s.tokens), minutes: safeNum(s.minutes) }
  } catch { /* ignore */ }
  return {
    id: String(r.id),
    project: String(r.project),
    title: String(r.title),
    worker: String(r.worker || 'unknown'),
    model: r.model ? String(r.model) : undefined,
    budget,
    spent,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at || r.created_at),
  }
}

function readWindowErrands(core: Core, sinceIso: string, project?: string): ErrandRow[] {
  if (!tableExists(core, 'errands')) return []
  const where = ['(updated_at >= ? OR created_at >= ?)']
  const args: any[] = [sinceIso, sinceIso]
  if (project) {
    where.push('project = ?')
    args.push(project)
  }
  try {
    return core.db
      .prepare(
        `SELECT id, project, title, worker, model, budget_json, spent_json, created_at, updated_at
         FROM errands WHERE ${where.join(' AND ')} ORDER BY created_at ASC, rowid ASC`,
      )
      .all(...args)
      .map(parseErrandRow)
  } catch {
    return []
  }
}

function lookupErrandsById(core: Core, ids: string[]): Map<string, ErrandRow> {
  const map = new Map<string, ErrandRow>()
  if (ids.length === 0 || !tableExists(core, 'errands')) return map
  const placeholders = ids.map(() => '?').join(', ')
  try {
    const rows = core.db
      .prepare(
        `SELECT id, project, title, worker, model, budget_json, spent_json, created_at, updated_at
         FROM errands WHERE id IN (${placeholders})`,
      )
      .all(...ids) as any[]
    for (const r of rows) {
      const parsed = parseErrandRow(r)
      map.set(parsed.id, parsed)
    }
  } catch { /* ignore */ }
  return map
}

export function parseDaysParam(raw: string | undefined, defaultDays = 30): number {
  if (raw === undefined || raw === '') return defaultDays
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new ToolError('days must be a whole number between 1 and 3650', 400)
  }
  return n
}

/**
 * Build a cost report for one project or across all projects over the last `days` days.
 */
export function buildCostReport(core: Core, opts: CostReportOptions = {}): CostReport {
  const days = opts.days ?? 30
  const nowMs = opts.nowMs ?? Date.now()
  const sinceIso = new Date(nowMs - days * 86_400_000).toISOString()
  const projectFilter = opts.project

  const pricingHelper = extractPriceTable(core)
  const spendData = readSeraphSpend(core, sinceIso, projectFilter)

  // 1. Read Scroll `seraph.call` rows in the window.
  const scrollWhere = [`type IN ('choir.call', 'seraph.call')`, 'ts >= ?']
  const scrollArgs: any[] = [sinceIso]
  if (projectFilter) {
    scrollWhere.push('project = ?')
    scrollArgs.push(projectFilter)
  }
  const scrollRows = core.db
    .prepare(`SELECT ts, project, errand, data FROM scroll WHERE ${scrollWhere.join(' AND ')} ORDER BY ts ASC, id ASC`)
    .all(...scrollArgs) as any[]

  interface CallRecord {
    ts: string
    project?: string
    errand?: string
    worker: string
    model?: string
    isCloud: boolean
    tokensIn: number
    tokensOut: number
    tokens: number
    cloudUsd: number
    minutes: number
  }

  let sawPositiveScrollUsd = false
  const calls: CallRecord[] = []

  for (const r of scrollRows) {
    let data: Record<string, any> = {}
    if (r.data) {
      try { data = JSON.parse(r.data) } catch { /* ignore */ }
    }
    const tokensIn = safeNum(data.tokensIn)
    const tokensOut = safeNum(data.tokensOut)
    const tokens = safeNum(data.tokens) || tokensIn + tokensOut
    const ms = safeNum(data.ms)
    const minutes = ms / 60_000
    let cloudUsd = safeNum(data.cloudUsd ?? data.usd ?? data.costUsd)
    if (cloudUsd > 0) sawPositiveScrollUsd = true

    const provider = typeof data.provider === 'string' && data.provider ? data.provider : undefined
    const model = typeof data.model === 'string' && data.model ? data.model : undefined
    let isCloud =
      cloudUsd > 0 ||
      data.route === 'cloud' ||
      data.cloud === true ||
      (provider != null && isCloudProvider(provider))

    let worker =
      typeof data.worker === 'string' && data.worker
        ? data.worker
        : isCloud
          ? (provider || 'cloud')
          : 'seraph'

    // Match against `seraph_spend` row if present so we attach cloud cost without double-counting.
    const callMs = Date.parse(r.ts)
    for (const sp of spendData.rows) {
      if (sp.matched) continue
      const spMs = Date.parse(sp.ts)
      if (Number.isFinite(callMs) && Number.isFinite(spMs) && Math.abs(spMs - callMs) > 5000) continue
      if (sp.model && model && sp.model !== model) continue
      if ((sp.tokensIn || sp.tokensOut) && (sp.tokensIn !== tokensIn || sp.tokensOut !== tokensOut)) continue
      if (sp.project && r.project && sp.project !== r.project) continue
      if (sp.errand && r.errand && sp.errand !== r.errand) continue
      sp.matched = true
      if (cloudUsd === 0 && sp.usd > 0) {
        cloudUsd = sp.usd
        isCloud = true
        if (worker === 'seraph') worker = sp.provider || 'cloud'
      }
      break
    }

    if (isCloud && cloudUsd === 0 && pricingHelper.hasPricingSource) {
      const est = pricingHelper.estimate(model, tokensIn, tokensOut)
      if (est != null && est > 0) cloudUsd = est
    }

    calls.push({
      ts: String(r.ts),
      project: r.project ? String(r.project) : undefined,
      errand: r.errand ? String(r.errand) : undefined,
      worker,
      model,
      isCloud,
      tokensIn,
      tokensOut,
      tokens,
      cloudUsd,
      minutes,
    })
  }

  // Add any unmatched `seraph_spend` rows (e.g., cloud spend not echoed as a `seraph.call` Scroll line).
  for (const sp of spendData.rows) {
    if (sp.matched) continue
    if (projectFilter && sp.project !== projectFilter) continue
    const tokens = sp.tokensIn + sp.tokensOut
    calls.push({
      ts: sp.ts,
      project: sp.project,
      errand: sp.errand,
      worker: sp.provider || 'cloud',
      model: sp.model,
      isCloud: true,
      tokensIn: sp.tokensIn,
      tokensOut: sp.tokensOut,
      tokens,
      cloudUsd: sp.usd,
      minutes: sp.ms / 60_000,
    })
  }

  const hasPricingData = spendData.exists || pricingHelper.hasPricingSource || sawPositiveScrollUsd
  const pricing: PricingStatus = hasPricingData ? 'known' : 'unknown'
  if (pricing === 'unknown') {
    for (const c of calls) c.cloudUsd = 0
  }

  // 2. Read errands in the window + metadata for errands referenced by calls.
  const windowErrands = readWindowErrands(core, sinceIso, projectFilter)
  const errandMap = new Map<string, ErrandRow>(windowErrands.map((e) => [e.id, e]))
  const missingErrandIds = [
    ...new Set(calls.map((c) => c.errand).filter((id): id is string => Boolean(id && !errandMap.has(id)))),
  ]
  for (const [id, row] of lookupErrandsById(core, missingErrandIds)) {
    errandMap.set(id, row)
  }

  // 3. Aggregate totals and breakdowns.
  const total: CostTotals = { calls: 0, tokensIn: 0, tokensOut: 0, tokens: 0, cloudUsd: 0, minutes: 0 }
  const local = { calls: 0, tokens: 0 }

  const dayMap = new Map<string, CostByDay>()
  const workerMap = new Map<string, CostByWorker>()
  const errandAggMap = new Map<string, CostByErrand>()
  const projectMap = new Map<string, CostByProject>()

  const getDay = (day: string): CostByDay => {
    let row = dayMap.get(day)
    if (!row) {
      row = { day, calls: 0, tokensIn: 0, tokensOut: 0, tokens: 0, cloudUsd: 0, minutes: 0 }
      dayMap.set(day, row)
    }
    return row
  }

  const getWorker = (worker: string, where?: 'local' | 'cloud'): CostByWorker => {
    let row = workerMap.get(worker)
    if (!row) {
      row = {
        worker,
        where: where ?? classifyWorker(core, worker),
        calls: 0,
        errands: 0,
        tokensIn: 0,
        tokensOut: 0,
        tokens: 0,
        cloudUsd: 0,
        minutes: 0,
      }
      workerMap.set(worker, row)
    }
    return row
  }

  const getErrandAgg = (id: string, meta?: ErrandRow): CostByErrand => {
    let row = errandAggMap.get(id)
    if (!row) {
      const m = meta ?? errandMap.get(id)
      const hasBudget = m && (m.budget.tokens != null || m.budget.minutes != null)
      row = {
        errand: id,
        project: m?.project,
        title: m?.title ?? id,
        worker: m?.worker ?? 'unknown',
        tokens: 0,
        cloudUsd: 0,
        minutes: 0,
        ...(hasBudget ? { budget: m.budget } : {}),
      }
      errandAggMap.set(id, row)
    }
    return row
  }

  const getProject = (proj: string): CostByProject => {
    let row = projectMap.get(proj)
    if (!row) {
      row = { project: proj, calls: 0, tokensIn: 0, tokensOut: 0, tokens: 0, cloudUsd: 0, minutes: 0 }
      projectMap.set(proj, row)
    }
    return row
  }

  // Fold Seraph / spend calls.
  for (const c of calls) {
    total.calls += 1
    total.tokensIn += c.tokensIn
    total.tokensOut += c.tokensOut
    total.tokens += c.tokens
    total.cloudUsd += c.cloudUsd
    total.minutes += c.minutes

    if (!c.isCloud) {
      local.calls += 1
      local.tokens += c.tokens
    }

    const d = getDay(toLocalDay(c.ts))
    d.calls += 1
    d.tokensIn += c.tokensIn
    d.tokensOut += c.tokensOut
    d.tokens += c.tokens
    d.cloudUsd += c.cloudUsd
    d.minutes += c.minutes

    const w = getWorker(c.worker, c.isCloud ? 'cloud' : 'local')
    w.calls += 1
    w.tokensIn += c.tokensIn
    w.tokensOut += c.tokensOut
    w.tokens += c.tokens
    w.cloudUsd += c.cloudUsd
    w.minutes += c.minutes

    if (c.errand) {
      const e = getErrandAgg(c.errand)
      if (!e.project && c.project) e.project = c.project
      e.tokens += c.tokens
      e.cloudUsd += c.cloudUsd
      e.minutes += c.minutes
    }

    const projKey = c.project ?? '(hub)'
    const p = getProject(projKey)
    p.calls += 1
    p.tokensIn += c.tokensIn
    p.tokensOut += c.tokensOut
    p.tokens += c.tokens
    p.cloudUsd += c.cloudUsd
    p.minutes += c.minutes
  }

  // Fold errand worker spend (`errands.spent_json`).
  for (const err of windowErrands) {
    const where = classifyWorker(core, err.worker)
    const eTokens = err.spent.tokens
    const eMinutes = err.spent.minutes

    total.tokens += eTokens
    total.minutes += eMinutes

    if (where === 'local') {
      local.tokens += eTokens
    }

    const d = getDay(toLocalDay(err.updatedAt || err.createdAt))
    d.tokens += eTokens
    d.minutes += eMinutes

    const w = getWorker(err.worker, where)
    w.errands += 1
    w.tokens += eTokens
    w.minutes += eMinutes

    const eAgg = getErrandAgg(err.id, err)
    eAgg.tokens += eTokens
    eAgg.minutes += eMinutes

    const p = getProject(err.project)
    p.tokens += eTokens
    p.minutes += eMinutes
  }

  // Round & sort.
  total.cloudUsd = roundUsd(total.cloudUsd)
  total.minutes = roundMin(total.minutes)

  const byDay = [...dayMap.values()]
    .map((d) => ({ ...d, cloudUsd: roundUsd(d.cloudUsd), minutes: roundMin(d.minutes) }))
    .sort((a, b) => a.day.localeCompare(b.day))

  const byWorker = [...workerMap.values()]
    .map((w) => ({ ...w, cloudUsd: roundUsd(w.cloudUsd), minutes: roundMin(w.minutes) }))
    .sort((a, b) => b.cloudUsd - a.cloudUsd || b.tokens - a.tokens || b.calls - a.calls || a.worker.localeCompare(b.worker))

  const byErrand = [...errandAggMap.values()]
    .map((e) => ({ ...e, cloudUsd: roundUsd(e.cloudUsd), minutes: roundMin(e.minutes) }))
    .sort((a, b) => b.cloudUsd - a.cloudUsd || b.tokens - a.tokens || b.minutes - a.minutes || a.errand.localeCompare(b.errand))

  const report: CostReport = {
    ...(projectFilter ? { project: projectFilter } : {}),
    days,
    since: sinceIso,
    pricing,
    total,
    byDay,
    byWorker,
    byErrand,
    local,
  }

  if (!projectFilter) {
    report.byProject = [...projectMap.values()]
      .map((p) => ({ ...p, cloudUsd: roundUsd(p.cloudUsd), minutes: roundMin(p.minutes) }))
      .sort((a, b) => b.cloudUsd - a.cloudUsd || b.tokens - a.tokens || b.calls - a.calls || a.project.localeCompare(b.project))
  }

  return report
}
