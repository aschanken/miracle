// Automation rule types, validation, glob matching, fencing, and template rendering.
import type { NoteKind, PetitionOption, Trust } from '../../shared/types.ts'
import { ToolError, type Tools } from '../core/tools.ts'

export const DEFAULT_MAX_PER_HOUR = 6
export const MAX_ALLOWED_PER_HOUR = 1000
export const HOOK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i

const VALID_NOTE_KINDS = new Set<NoteKind>(['thought', 'note', 'topic', 'work'])

export const WEEKDAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type Weekday = (typeof WEEKDAY_NAMES)[number]

const WEEKDAY_ALIASES: Record<string, Weekday> = {
  '0': 'sun', sun: 'sun', sunday: 'sun',
  '1': 'mon', mon: 'mon', monday: 'mon',
  '2': 'tue', tue: 'tue', tues: 'tue', tuesday: 'tue',
  '3': 'wed', wed: 'wed', wednesday: 'wed',
  '4': 'thu', thu: 'thu', thur: 'thu', thurs: 'thu', thursday: 'thu',
  '5': 'fri', fri: 'fri', friday: 'fri',
  '6': 'sat', sat: 'sat', saturday: 'sat',
}

export type RuleWhen =
  | { type: 'hook'; hook?: string; event?: string; project?: string }
  | { type: 'file'; project: string; path: string; glob?: string }
  | { type: 'schedule'; every?: string; at?: string; weekdays?: Weekday[] }
  | { type: 'scroll'; pattern: string; project?: string }

export type RuleThen =
  | { do: 'petition'; question: string; context?: string; options: PetitionOption[]; recommended: number; undoable: boolean; project?: string }
  | { do: 'senior'; project?: string; message?: string }
  | { do: 'note'; title?: string; body?: string; category?: string; kind?: NoteKind; notebook?: string; tags?: string[]; project?: string }
  | { do: 'errand'; project?: string; title: string; brief: string; worker?: string; model?: string; node?: string }
  | { do: 'gather'; topic: string; when: 'now' | 'quiet' }
  | { do: 'tool'; tool: string; args: Record<string, unknown>; project?: string }

export interface AutomationRule {
  id: string
  name: string
  enabled: boolean
  when: RuleWhen
  then: RuleThen
  project?: string
  maxPerHour: number
  lastFired?: string
  fires: number
  createdAt: string
  updatedAt: string
}

export interface AutomationHook {
  id: string
  name: string
  project?: string
  path: string
  createdAt: string
  lastReceived?: string
  receivedCount: number
}

export interface AutomationEvent {
  id: number
  ts: string
  kind: 'hook' | 'file' | 'schedule' | 'scroll'
  source: string
  project?: string
  trust: Trust
  summary: string
  payload: unknown
  scrollId?: number
}

export interface TriggerEvent {
  kind: 'hook' | 'file' | 'schedule' | 'scroll'
  type: string
  summary: string
  trust: Trust
  ts: string
  project?: string
  errand?: string
  hook?: string
  hookEvent?: string
  path?: string
  payload?: unknown
  scrollId?: number
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function optionalStr(v: unknown, label: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`${label} must be a non-empty string.`, 400)
  return v.trim()
}

function requiredStr(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`${label} is required.`, 400)
  return v.trim()
}

/** Parse a schedule `every` string such as "15m", "2h", or "1d" into milliseconds. */
export function parseEveryMs(raw: string): number {
  const m = /^(\d+)([mhd])$/i.exec(raw.trim())
  if (!m) throw new ToolError('schedule.every must look like "15m", "2h", or "1d".', 400)
  const n = Number(m[1])
  if (!Number.isInteger(n) || n < 1 || n > 10_000) {
    throw new ToolError('schedule.every count must be an integer between 1 and 10000.', 400)
  }
  const unit = m[2].toLowerCase()
  return unit === 'm' ? n * 60_000 : unit === 'h' ? n * 3_600_000 : n * 86_400_000
}

/** Parse a 24-hour "HH:MM" string into normalized hours and minutes. */
export function parseAtTime(raw: string): { hour: number; minute: number; normalized: string } {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(raw.trim())
  if (!m) throw new ToolError('schedule.at must be in 24-hour "HH:MM" format.', 400)
  const hour = Number(m[1])
  const minute = Number(m[2])
  return { hour, minute, normalized: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}

/** Parse optional weekday list into canonical three-letter weekday names. */
export function parseWeekdays(raw: unknown): Weekday[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw) || raw.length === 0) throw new ToolError('schedule.weekdays must be a non-empty array.', 400)
  const out: Weekday[] = []
  const seen = new Set<Weekday>()
  for (const item of raw) {
    const key = String(item).trim().toLowerCase()
    const mapped = WEEKDAY_ALIASES[key]
    if (!mapped) throw new ToolError(`Unknown weekday "${String(item)}". Use mon, tue, wed, thu, fri, sat, or sun.`, 400)
    if (!seen.has(mapped)) {
      seen.add(mapped)
      out.push(mapped)
    }
  }
  return out
}

/** Match a dotted Scroll event type or hook name against a glob supporting `*` and `?`. */
export function matchEventGlob(pattern: string, value: string): boolean {
  const p = pattern.trim()
  if (!p) return false
  if (p === '*') return true
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`).test(value)
}

/** Match a POSIX relative path against a path glob supporting `**`, `*`, and `?`. */
export function matchPathGlob(pattern: string, relPath: string): boolean {
  const p = pattern.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  const v = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!p) return false
  if (p === '*' || p === '**') return true
  let rx = '^'
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]
    if (ch === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          rx += '(?:.*/)?'
          i += 2
        } else {
          rx += '.*'
          i += 1
        }
      } else {
        rx += '[^/]*'
      }
    } else if (ch === '?') {
      rx += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      rx += '\\' + ch
    } else {
      rx += ch
    }
  }
  rx += '$'
  return new RegExp(rx).test(v)
}

/** Wrap untrusted or structured text in a fence longer than any backtick run inside it. */
export function fenceBlock(lang: string, content: string): string {
  const runs = content.match(/`+/g)
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0
  const fence = '`'.repeat(Math.max(3, maxRun + 1))
  return `${fence}${lang}\n${content}\n${fence}`
}

/** Substitute `{{placeholder}}` tokens in a template string from a triggering event and rule. */
export function renderTemplate(template: string, ev: TriggerEvent, ruleName: string): string {
  const vars: Record<string, string> = {
    summary: ev.summary ?? '',
    type: ev.type ?? '',
    kind: ev.kind ?? '',
    project: ev.project ?? '',
    errand: ev.errand ?? '',
    hook: ev.hook ?? '',
    event: ev.hookEvent ?? ev.type ?? '',
    path: ev.path ?? '',
    rule: ruleName,
    ts: ev.ts ?? '',
  }
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? '')
}

/** Validate and normalize a rule's `when` trigger definition. */
export function validateWhen(raw: unknown, ruleProject?: string): RuleWhen {
  if (!isPlainObject(raw)) throw new ToolError('when must be an object.', 400)
  const type = raw.type
  if (typeof type !== 'string') throw new ToolError('when.type is required (hook, file, schedule, or scroll).', 400)

  switch (type) {
    case 'hook': {
      const hook = optionalStr(raw.hook, 'when.hook')
      const event = optionalStr(raw.event, 'when.event')
      const project = optionalStr(raw.project, 'when.project')
      return {
        type: 'hook',
        ...(hook ? { hook } : {}),
        ...(event ? { event } : {}),
        ...(project ? { project } : {}),
      }
    }
    case 'file': {
      const project = optionalStr(raw.project, 'when.project') ?? ruleProject
      if (!project) throw new ToolError('A file watch rule requires a project.', 400)
      const path = raw.path === undefined || raw.path === null || raw.path === ''
        ? '.'
        : requiredStr(raw.path, 'when.path')
      const glob = optionalStr(raw.glob, 'when.glob')
      return {
        type: 'file',
        project,
        path,
        ...(glob ? { glob } : {}),
      }
    }
    case 'schedule': {
      const every = optionalStr(raw.every, 'when.every')
      const at = optionalStr(raw.at, 'when.at')
      if ((every && at) || (!every && !at)) {
        throw new ToolError('A schedule rule requires exactly one of when.every or when.at.', 400)
      }
      const weekdays = parseWeekdays(raw.weekdays)
      if (every) {
        parseEveryMs(every)
        return { type: 'schedule', every: every.toLowerCase(), ...(weekdays ? { weekdays } : {}) }
      }
      const parsed = parseAtTime(at!)
      return { type: 'schedule', at: parsed.normalized, ...(weekdays ? { weekdays } : {}) }
    }
    case 'scroll': {
      const pattern = optionalStr(raw.pattern ?? raw.event ?? raw.match, 'when.pattern')
      if (!pattern) throw new ToolError('A scroll rule requires when.pattern (e.g. "errand.failed" or "seal.*").', 400)
      const project = optionalStr(raw.project, 'when.project') ?? ruleProject
      return {
        type: 'scroll',
        pattern,
        ...(project ? { project } : {}),
      }
    }
    default:
      throw new ToolError(`Unknown when.type "${type}". Expected hook, file, schedule, or scroll.`, 400)
  }
}

/** Validate and normalize a rule's `then` action definition. */
export function validateThen(raw: unknown, tools: Pick<Tools, 'get'>): RuleThen {
  if (!isPlainObject(raw)) throw new ToolError('then must be an object.', 400)
  const action = raw.do
  if (typeof action !== 'string') {
    throw new ToolError('then.do is required (petition, senior, note, errand, gather, or tool).', 400)
  }

  switch (action) {
    case 'petition': {
      const question = requiredStr(raw.question, 'then.question')
      const context = optionalStr(raw.context, 'then.context')
      const project = optionalStr(raw.project, 'then.project')
      if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 4) {
        throw new ToolError('then.options must have between 2 and 4 options.', 400)
      }
      const options: PetitionOption[] = raw.options.map((o, i) => {
        if (typeof o === 'string' && o.trim()) return { label: o.trim() }
        if (isPlainObject(o) && typeof o.label === 'string' && o.label.trim()) {
          return o.consequence != null
            ? { label: o.label.trim(), consequence: String(o.consequence) }
            : { label: o.label.trim() }
        }
        throw new ToolError(`then.options[${i}] must have a non-empty label.`, 400)
      })
      const recommended = raw.recommended === undefined ? 0 : Number(raw.recommended)
      if (!Number.isInteger(recommended) || recommended < 0 || recommended >= options.length) {
        throw new ToolError(`then.recommended must be an integer between 0 and ${options.length - 1}.`, 400)
      }
      const undoable = raw.undoable === undefined ? true : Boolean(raw.undoable)
      return {
        do: 'petition',
        question,
        ...(context ? { context } : {}),
        options,
        recommended,
        undoable,
        ...(project ? { project } : {}),
      }
    }
    case 'senior': {
      const project = optionalStr(raw.project, 'then.project')
      const message = optionalStr(raw.message, 'then.message')
      return {
        do: 'senior',
        ...(project ? { project } : {}),
        ...(message ? { message } : {}),
      }
    }
    case 'note': {
      const title = optionalStr(raw.title, 'then.title')
      const body = optionalStr(raw.body, 'then.body')
      const category = optionalStr(raw.category, 'then.category')
      const notebook = optionalStr(raw.notebook, 'then.notebook')
      const project = optionalStr(raw.project, 'then.project')
      let kind: NoteKind | undefined
      if (raw.kind !== undefined) {
        if (typeof raw.kind !== 'string' || !VALID_NOTE_KINDS.has(raw.kind as NoteKind)) {
          throw new ToolError('then.kind must be thought, note, topic, or work.', 400)
        }
        kind = raw.kind as NoteKind
      }
      let tags: string[] | undefined
      if (raw.tags !== undefined) {
        if (!Array.isArray(raw.tags) || raw.tags.some((t) => typeof t !== 'string' || !t.trim())) {
          throw new ToolError('then.tags must be an array of non-empty strings.', 400)
        }
        tags = raw.tags.map((t) => t.trim())
      }
      return {
        do: 'note',
        ...(title ? { title } : {}),
        ...(body ? { body } : {}),
        ...(category ? { category } : {}),
        ...(kind ? { kind } : {}),
        ...(notebook ? { notebook } : {}),
        ...(tags ? { tags } : {}),
        ...(project ? { project } : {}),
      }
    }
    case 'errand': {
      const title = requiredStr(raw.title, 'then.title')
      const brief = requiredStr(raw.brief, 'then.brief')
      const project = optionalStr(raw.project, 'then.project')
      const worker = optionalStr(raw.worker, 'then.worker')
      const model = optionalStr(raw.model, 'then.model')
      const node = optionalStr(raw.node, 'then.node')
      return {
        do: 'errand',
        title,
        brief,
        ...(project ? { project } : {}),
        ...(worker ? { worker } : {}),
        ...(model ? { model } : {}),
        ...(node ? { node } : {}),
      }
    }
    case 'gather': {
      const topic = requiredStr(raw.topic, 'then.topic')
      const when = raw.when === 'now' ? 'now' : 'quiet'
      if (raw.when !== undefined && raw.when !== 'now' && raw.when !== 'quiet') {
        throw new ToolError('then.when must be "now" or "quiet".', 400)
      }
      return { do: 'gather', topic, when }
    }
    case 'tool': {
      const tool = requiredStr(raw.tool, 'then.tool')
      const def = tools.get(tool)
      if (def?.gated) {
        throw new ToolError(`Tool "${tool}" is gated and cannot be run by an automation rule.`, 400)
      }
      let args: Record<string, unknown> = {}
      if (raw.args !== undefined) {
        if (!isPlainObject(raw.args)) throw new ToolError('then.args must be a plain object.', 400)
        args = raw.args
      }
      const project = optionalStr(raw.project, 'then.project')
      return {
        do: 'tool',
        tool,
        args,
        ...(project ? { project } : {}),
      }
    }
    default:
      throw new ToolError(`Unknown then.do "${action}". Expected petition, senior, note, errand, gather, or tool.`, 400)
  }
}

/** Validate optional `maxPerHour` limit (defaults to 6). */
export function validateMaxPerHour(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_MAX_PER_HOUR
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_ALLOWED_PER_HOUR) {
    throw new ToolError(`maxPerHour must be an integer between 1 and ${MAX_ALLOWED_PER_HOUR}.`, 400)
  }
  return n
}

/** Check whether a triggering event matches a rule's `when` matcher. */
export function ruleMatchesEvent(rule: AutomationRule, ev: TriggerEvent): boolean {
  const w = rule.when
  if (w.type === 'hook') {
    if (ev.kind !== 'hook') return false
    if (w.hook && (!ev.hook || !matchEventGlob(w.hook, ev.hook))) return false
    if (w.event && (!ev.hookEvent || !matchEventGlob(w.event, ev.hookEvent))) return false
    if (w.project && ev.project !== w.project) return false
    if (!w.project && rule.project && ev.project && ev.project !== rule.project) return false
    return true
  }
  if (w.type === 'file') {
    if (ev.kind !== 'file') return false
    if (ev.project !== w.project) return false
    const rel = (ev.path ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
    const base = w.path.replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '')
    if (base && base !== '.' && rel !== base && !rel.startsWith(base + '/')) return false
    if (w.glob && !matchPathGlob(w.glob, rel)) return false
    return true
  }
  if (w.type === 'scroll') {
    if (!matchEventGlob(w.pattern, ev.type)) return false
    const expectedProject = w.project ?? rule.project
    if (expectedProject && ev.project !== expectedProject) return false
    return true
  }
  return false
}
