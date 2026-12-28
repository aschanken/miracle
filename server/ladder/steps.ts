// Step fields for real-world projects: due dates, waiting, money, hours, proof and files, and body checkboxes.
import type YAML from 'yaml'
import type { PlanNode } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'

/** Frontmatter keys and the PlanNode fields they fill. */
export const STEP_DATE_KEYS = { due: 'due', check_back: 'checkBack' } as const
export const STEP_TEXT_KEYS = { waiting_on: 'waitingOn', done_at: 'doneAt' } as const
export const STEP_NUMBER_KEYS = { cost: 'cost', spent: 'spent', hours: 'hours', hours_done: 'hoursDone' } as const
export const STEP_LIST_KEYS = { proof: 'proof', files: 'files' } as const

export interface StepFieldPatch {
  due?: string | null
  check_back?: string | null
  waiting_on?: string | null
  done_at?: string | null
  cost?: number | null
  spent?: number | null
  hours?: number | null
  hours_done?: number | null
  proof?: string[] | null
  files?: string[] | null
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const CHECK_RE = /^(\s*[-*]\s+\[)([ xX])(\])/

export function isValidDate(v: string): boolean {
  const m = DATE_RE.exec(v)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

/** Today on the server's own calendar, YYYY-MM-DD. */
export function localDay(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function addDays(day: string, n: number): string {
  const m = DATE_RE.exec(day)
  if (!m) return day
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n)
  return localDay(d)
}

/** Normalise a path under a project's files: forward slashes, no leading slash, no `.`/`..` or hidden segments. */
export function normalizeFilePath(raw: unknown, label = 'path'): string {
  if (typeof raw !== 'string') throw new ToolError(`${label} must be a string`, 400)
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(raw)) throw new ToolError(`${label} has control characters`, 400)
  const s = raw.replace(/\\/g, '/').trim()
  if (!s) throw new ToolError(`${label} is required`, 400)
  if (s.startsWith('/') || /^[a-zA-Z]:/.test(s)) throw new ToolError(`${label} must be relative to the project's files`, 400)
  const parts = s.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.length === 0) throw new ToolError(`${label} is required`, 400)
  for (const p of parts) {
    if (p === '..') throw new ToolError(`${label} may not climb out of the project's files`, 400)
    if (p.startsWith('.')) throw new ToolError(`${label} may not name a hidden file or folder`, 400)
  }
  return parts.join('/')
}

function cleanDate(v: unknown, key: string): string | null {
  if (v === null || v === '') return null
  if (typeof v !== 'string' || !isValidDate(v.trim())) throw new ToolError(`${key} must be a date as YYYY-MM-DD`, 400)
  return v.trim()
}

function cleanNumber(v: unknown, key: string): number | null {
  if (v === null || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new ToolError(`${key} must be a number, 0 or more`, 400)
  return n
}

function cleanList(v: unknown, key: string): string[] | null {
  if (v === null) return null
  if (!Array.isArray(v)) throw new ToolError(`${key} must be a list of file paths`, 400)
  return [...new Set(v.map((p) => normalizeFilePath(p, key)))]
}

const CAMEL: Record<string, string> = {
  waitingOn: 'waiting_on',
  checkBack: 'check_back',
  hoursDone: 'hours_done',
  doneAt: 'done_at',
}

/**
 * Read and check step fields from create/update input. Accepts frontmatter names (`waiting_on`) and
 * PlanNode names (`waitingOn`). `null` (and '' for text and dates) clears a field.
 */
export function cleanStepFields(input: Record<string, unknown>): StepFieldPatch {
  const src: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input ?? {})) {
    const key = CAMEL[k] ?? k
    if (v !== undefined && src[key] === undefined) src[key] = v
  }
  const out: StepFieldPatch = {}
  for (const key of Object.keys(STEP_DATE_KEYS) as (keyof typeof STEP_DATE_KEYS)[]) {
    if (src[key] !== undefined) out[key] = cleanDate(src[key], key)
  }
  if (src.waiting_on !== undefined) {
    const v = src.waiting_on
    if (v !== null && typeof v !== 'string') throw new ToolError('waiting_on must be a string', 400)
    out.waiting_on = v === null || !v.trim() ? null : v.replace(/\s+/g, ' ').trim().slice(0, 300)
  }
  if (src.done_at !== undefined) {
    const v = src.done_at
    if (v !== null && (typeof v !== 'string' || (v.trim() && Number.isNaN(Date.parse(v.trim()))))) {
      throw new ToolError('done_at must be a date or time', 400)
    }
    out.done_at = v === null || !String(v).trim() ? null : String(v).trim()
  }
  for (const key of Object.keys(STEP_NUMBER_KEYS) as (keyof typeof STEP_NUMBER_KEYS)[]) {
    if (src[key] !== undefined) out[key] = cleanNumber(src[key], key)
  }
  for (const key of Object.keys(STEP_LIST_KEYS) as (keyof typeof STEP_LIST_KEYS)[]) {
    if (src[key] !== undefined) out[key] = cleanList(src[key], key)
  }
  return out
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
}

function str(v: unknown): string | undefined {
  if (v == null) return undefined
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).trim()
  return s || undefined
}

/** Fill a parsed node's step fields from its frontmatter object. */
export function readStepFields(obj: Record<string, unknown>, node: PlanNode): void {
  const due = str(obj.due)
  if (due) node.due = due
  const checkBack = str(obj.check_back)
  if (checkBack) node.checkBack = checkBack
  const waitingOn = str(obj.waiting_on)
  if (waitingOn) node.waitingOn = waitingOn
  const doneAt = str(obj.done_at)
  if (doneAt) node.doneAt = doneAt
  for (const [key, field] of Object.entries(STEP_NUMBER_KEYS)) {
    const n = num(obj[key])
    if (n !== undefined) node[field] = n
  }
  for (const [key, field] of Object.entries(STEP_LIST_KEYS)) {
    const v = obj[key]
    if (Array.isArray(v)) {
      const list = v.filter((x) => x != null && String(x).trim()).map((x) => String(x).trim())
      if (list.length > 0) node[field] = list
    }
  }
  const checks = countChecks(node.body)
  if (checks) node.checks = checks
}

/** Write a step-field patch into a YAML document (null clears). */
export function applyStepFields(doc: YAML.Document, patch: StepFieldPatch): void {
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue
    if (val === null || (Array.isArray(val) && val.length === 0)) doc.delete(key)
    else doc.set(key, val)
  }
}

export function countChecks(body: string): { total: number; done: number } | undefined {
  let total = 0
  let done = 0
  let fence = false
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const m = CHECK_RE.exec(line)
    if (!m) continue
    total++
    if (m[2] !== ' ') done++
  }
  return total > 0 ? { total, done } : undefined
}

/**
 * Tick or untick the index-th checkbox line (0-based) in a plan file's body, leaving every other byte as it was.
 * Lines in the frontmatter are never counted.
 */
export function toggleCheckInRaw(raw: string, bodyStart: number, index: number, done: boolean): string {
  if (!Number.isInteger(index) || index < 0) throw new ToolError('index must be a whole number, 0 or more', 400)
  let pos = bodyStart
  let seen = 0
  let fence = false
  while (pos <= raw.length) {
    const nl = raw.indexOf('\n', pos)
    const end = nl === -1 ? raw.length : nl
    const line = raw.slice(pos, end)
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = fence ? null : CHECK_RE.exec(line)
    if (m) {
      if (seen === index) {
        const at = pos + m[1].length
        return raw.slice(0, at) + (done ? 'x' : ' ') + raw.slice(at + 1)
      }
      seen++
    }
    if (nl === -1) break
    pos = nl + 1
  }
  throw new ToolError(`This step has no checkbox number ${index}`, 404)
}
