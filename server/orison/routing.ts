// Note routing: rules in .categories.yaml, mention parsing, Altar card building, and output formatting.
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { Actor, Note, NoteKind } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'

export type OutputMode = 'append' | 'linked' | 'artifact'

export type BuiltinAct = 'errand' | 'rung' | 'senior' | 'voice' | 'gather' | 'card'
export type RuleActionDo = BuiltinAct | `plugin:${string}`

export interface RuleAction {
  do: RuleActionDo
  project?: string
  when?: 'now' | 'quiet'
  worker?: string
  output?: OutputMode
}

export interface IdleRule extends RuleAction {
  minutes: number
}

export interface RoutingRule {
  onSend?: RuleAction
  onIdle?: IdleRule
}

export interface NoteCategory {
  id: string
  label: string
  idleMinutes?: number
  actions: string[]
  onSend?: RuleAction
  onIdle?: IdleRule
}

export interface NoteRules {
  categories: Record<string, RoutingRule>
  kinds: Partial<Record<NoteKind, RoutingRule>>
}

export interface CategoriesConfig {
  categories: NoteCategory[]
  kinds: Partial<Record<NoteKind, RoutingRule>>
}

export interface PluginActionResult {
  text?: string
  title?: string
  outcome?: Note['outcome']
}

export interface PluginNoteAction {
  id: string
  label: string
  description: string
  plugin: string
  run(note: Note, actor: Actor): Promise<PluginActionResult | string | void> | PluginActionResult | string | void
}

export interface NoteActionInfo {
  id: string
  label: string
  description: string
  builtin: boolean
  plugin?: string
  needsProject?: boolean
  supportsOutput?: boolean
}

export interface NoteActInput {
  action?: BuiltinAct | `plugin:${string}`
  project?: string
  when?: 'now' | 'quiet'
  worker?: string
  output?: OutputMode
}

export interface CardActSpec {
  action: BuiltinAct | 'dismiss' | 'kind:note' | 'kind:thought' | `plugin:${string}`
  project?: string
  when?: 'now' | 'quiet'
  worker?: string
  output?: OutputMode
}

export interface RoutedNote {
  note: string
  action: string
  outcome?: Note['outcome']
  petition?: string
}

export const VALID_KINDS = new Set<NoteKind>(['thought', 'note', 'topic', 'work'])
export const VALID_OUTPUTS = new Set<OutputMode>(['append', 'linked', 'artifact'])
const VALID_BUILTIN_DO = new Set<string>(['voice', 'gather', 'senior', 'rung', 'errand', 'card'])
const PLUGIN_DO_RE = /^plugin:[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/
const EXTERNAL_SOURCES = new Set(['share', 'web', 'webhook', 'external'])

export const BUILTIN_ACTIONS: NoteActionInfo[] = [
  { id: 'voice', label: 'Send to the Voice', description: 'Hand the note to the hub coordinator.', builtin: true, supportsOutput: true },
  { id: 'gather', label: 'Gather into a page', description: 'Research the topic from your library, Wikipedia, and links into a sourced page.', builtin: true, supportsOutput: true },
  { id: 'rung', label: 'Add a rung', description: 'Add the note as a plan node on a project\'s Ladder.', builtin: true, needsProject: true },
  { id: 'errand', label: 'Start an errand', description: 'Start a worker immediately with the note as its brief.', builtin: true, needsProject: true },
  { id: 'senior', label: 'Ask a Senior', description: 'Hand the note directly to a project\'s Senior coordinator.', builtin: true, needsProject: true, supportsOutput: true },
  { id: 'card', label: 'Ask on the Altar', description: 'Open a decision card on the Altar to choose what this note should become.', builtin: true },
]

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function isExternalNote(note: Pick<Note, 'frontmatter'>): boolean {
  const fm = note.frontmatter
  const source = typeof fm.source === 'string' ? fm.source.trim().toLowerCase() : ''
  if (EXTERNAL_SOURCES.has(source)) return true
  if (typeof fm.trust === 'string' && fm.trust.trim().toLowerCase() === 'external') return true
  return false
}

export function isValidRuleDo(v: unknown): v is RuleActionDo {
  return typeof v === 'string' && (VALID_BUILTIN_DO.has(v) || PLUGIN_DO_RE.test(v))
}

function parseRuleAction(raw: unknown, strict: boolean, path: string): RuleAction | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!isValidRuleDo(trimmed)) {
      if (strict) throw new ToolError(`${path}: unknown action "${trimmed}".`, 400)
      return undefined
    }
    return { do: trimmed }
  }
  if (!isPlainObject(raw)) {
    if (strict) throw new ToolError(`${path} must be an object or action name.`, 400)
    return undefined
  }
  // Support both `{ do: 'gather', when: 'quiet' }` and `{ do: { action: 'gather', when: 'quiet' } }`.
  let base: Record<string, unknown> = raw
  let doVal: unknown = raw.do ?? raw.action
  if (isPlainObject(raw.do)) {
    base = { ...raw, ...raw.do }
    doVal = raw.do.do ?? raw.do.action
  }
  if (!isValidRuleDo(doVal)) {
    if (strict) throw new ToolError(`${path}.do must be voice, gather, senior, rung, errand, card, or plugin:<id>.`, 400)
    return undefined
  }
  const out: RuleAction = { do: doVal }
  if (base.project !== undefined && base.project !== null && base.project !== '') {
    if (typeof base.project !== 'string') {
      if (strict) throw new ToolError(`${path}.project must be a string.`, 400)
    } else {
      out.project = base.project.trim()
    }
  }
  if (base.when !== undefined && base.when !== null && base.when !== '') {
    if (base.when !== 'now' && base.when !== 'quiet') {
      if (strict) throw new ToolError(`${path}.when must be "now" or "quiet".`, 400)
    } else {
      out.when = base.when
    }
  }
  if (base.worker !== undefined && base.worker !== null && base.worker !== '') {
    if (typeof base.worker !== 'string') {
      if (strict) throw new ToolError(`${path}.worker must be a string.`, 400)
    } else {
      out.worker = base.worker.trim()
    }
  }
  if (base.output !== undefined && base.output !== null && base.output !== '') {
    if (typeof base.output !== 'string' || !VALID_OUTPUTS.has(base.output as OutputMode)) {
      if (strict) throw new ToolError(`${path}.output must be "append", "linked", or "artifact".`, 400)
    } else {
      out.output = base.output as OutputMode
    }
  }
  return out
}

function parseIdleRule(raw: unknown, strict: boolean, path: string): IdleRule | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) {
    if (strict) throw new ToolError(`${path} must be an object with minutes and do.`, 400)
    return undefined
  }
  const minutes = Number(raw.minutes)
  if (!Number.isFinite(minutes) || minutes <= 0) {
    if (strict) throw new ToolError(`${path}.minutes must be a positive number.`, 400)
    return undefined
  }
  const act = parseRuleAction(raw, strict, path)
  if (!act) return undefined
  return { minutes, ...act }
}

function parseRoutingRule(raw: unknown, strict: boolean, path: string): RoutingRule | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) {
    if (strict) throw new ToolError(`${path} must be an object with onSend and/or onIdle.`, 400)
    return undefined
  }
  const onSend = parseRuleAction(raw.onSend, strict, `${path}.onSend`)
  const onIdle = parseIdleRule(raw.onIdle, strict, `${path}.onIdle`)
  if (!onSend && !onIdle) return undefined
  return {
    ...(onSend ? { onSend } : {}),
    ...(onIdle ? { onIdle } : {}),
  }
}

function parseCategoryEntry(id: string, raw: Record<string, unknown>): NoteCategory {
  const onSend = parseRuleAction(raw.onSend, false, `categories.${id}.onSend`)
  const onIdle = parseIdleRule(raw.onIdle, false, `categories.${id}.onIdle`)
  return {
    id,
    label: typeof raw.label === 'string' ? raw.label : id,
    ...(typeof raw.idleMinutes === 'number' && Number.isFinite(raw.idleMinutes) ? { idleMinutes: raw.idleMinutes } : {}),
    actions: Array.isArray(raw.actions) ? raw.actions.map(String) : [],
    ...(onSend ? { onSend } : {}),
    ...(onIdle ? { onIdle } : {}),
  }
}

export function parseCategoriesConfig(raw: string, defaults: NoteCategory[]): CategoriesConfig {
  try {
    const parsed = parseYaml(raw)
    if (Array.isArray(parsed)) {
      const categories = parsed
        .filter((item): item is Record<string, unknown> => isPlainObject(item) && typeof item.id === 'string')
        .map((item) => parseCategoryEntry(String(item.id), item))
      return { categories, kinds: {} }
    }
    if (isPlainObject(parsed)) {
      const kinds: Partial<Record<NoteKind, RoutingRule>> = {}
      if (isPlainObject(parsed.kinds)) {
        for (const [k, v] of Object.entries(parsed.kinds)) {
          if (!VALID_KINDS.has(k as NoteKind)) continue
          const rule = parseRoutingRule(v, false, `kinds.${k}`)
          if (rule) kinds[k as NoteKind] = rule
        }
      }
      if (Array.isArray(parsed.categories)) {
        const categories = parsed.categories
          .filter((item): item is Record<string, unknown> => isPlainObject(item) && typeof item.id === 'string')
          .map((item) => parseCategoryEntry(String(item.id), item))
        return { categories, kinds }
      }
      // Legacy object map keyed by category id.
      const categories: NoteCategory[] = []
      for (const [id, val] of Object.entries(parsed)) {
        if (id === 'kinds') continue
        categories.push(parseCategoryEntry(id, isPlainObject(val) ? val : {}))
      }
      return { categories, kinds }
    }
  } catch {
    // Fall through to defaults if corrupted.
  }
  return { categories: defaults.map((c) => ({ ...c, actions: [...c.actions] })), kinds: {} }
}

export function serializeCategoriesConfig(cfg: CategoriesConfig): string {
  const hasKinds = Object.keys(cfg.kinds).length > 0
  if (!hasKinds) return stringifyYaml(cfg.categories)
  return stringifyYaml({ categories: cfg.categories, kinds: cfg.kinds })
}

export function extractRules(cfg: CategoriesConfig): NoteRules {
  const categories: Record<string, RoutingRule> = {}
  for (const cat of cfg.categories) {
    if (cat.onSend || cat.onIdle) {
      categories[cat.id] = {
        ...(cat.onSend ? { onSend: cat.onSend } : {}),
        ...(cat.onIdle ? { onIdle: cat.onIdle } : {}),
      }
    }
  }
  const kinds: Partial<Record<NoteKind, RoutingRule>> = {}
  for (const [k, v] of Object.entries(cfg.kinds)) {
    if (v && (v.onSend || v.onIdle)) kinds[k as NoteKind] = v
  }
  return { categories, kinds }
}

export function validateRulesInput(input: unknown): NoteRules {
  if (!isPlainObject(input)) {
    throw new ToolError('Rules body must be an object with categories and/or kinds.', 400)
  }
  const categories: Record<string, RoutingRule> = {}
  if (input.categories !== undefined) {
    if (!isPlainObject(input.categories)) throw new ToolError('categories must be a map of category id to rule.', 400)
    for (const [id, rawRule] of Object.entries(input.categories)) {
      const cleanId = id.trim()
      if (!cleanId) throw new ToolError('Category id must not be empty.', 400)
      if (rawRule === null) continue
      const rule = parseRoutingRule(rawRule, true, `categories.${cleanId}`)
      if (rule) categories[cleanId] = rule
    }
  }
  const kinds: Partial<Record<NoteKind, RoutingRule>> = {}
  if (input.kinds !== undefined) {
    if (!isPlainObject(input.kinds)) throw new ToolError('kinds must be a map of note kind to rule.', 400)
    for (const [k, rawRule] of Object.entries(input.kinds)) {
      if (!VALID_KINDS.has(k as NoteKind)) {
        throw new ToolError(`Unknown note kind "${k}". Use thought, note, topic, or work.`, 400)
      }
      if (rawRule === null) continue
      const rule = parseRoutingRule(rawRule, true, `kinds.${k}`)
      if (rule) kinds[k as NoteKind] = rule
    }
  }
  return { categories, kinds }
}

export function applyRulesToConfig(cfg: CategoriesConfig, rules: NoteRules): CategoriesConfig {
  const byId = new Map<string, NoteCategory>()
  const categories: NoteCategory[] = cfg.categories.map((c) => {
    const rule = rules.categories[c.id]
    const next: NoteCategory = {
      id: c.id,
      label: c.label,
      ...(c.idleMinutes !== undefined ? { idleMinutes: c.idleMinutes } : {}),
      actions: [...c.actions],
      ...(rule?.onSend ? { onSend: rule.onSend } : {}),
      ...(rule?.onIdle ? { onIdle: rule.onIdle } : {}),
    }
    byId.set(c.id, next)
    return next
  })
  for (const [id, rule] of Object.entries(rules.categories)) {
    if (byId.has(id)) continue
    categories.push({
      id,
      label: id.slice(0, 1).toUpperCase() + id.slice(1),
      actions: ['send'],
      ...(rule.onSend ? { onSend: rule.onSend } : {}),
      ...(rule.onIdle ? { onIdle: rule.onIdle } : {}),
    })
  }
  return { categories, kinds: { ...rules.kinds } }
}

/**
 * Determine the effective idle routing rule for a note.
 * Precedence: explicit category onIdle -> explicit kind onIdle -> default work-note idleMinutes card -> none.
 */
export function resolveIdleRule(note: Note, cfg: CategoriesConfig): IdleRule | undefined {
  const cat = note.category ? cfg.categories.find((c) => c.id === note.category) : undefined
  if (cat?.onIdle) return cat.onIdle
  const kindRule = cfg.kinds[note.kind]
  if (kindRule?.onIdle) return kindRule.onIdle
  // Default remains inert for everything except work notes idle past their category's idleMinutes.
  if (note.kind === 'work' && cat?.idleMinutes && cat.idleMinutes > 0) {
    return { minutes: cat.idleMinutes, do: 'card' }
  }
  return undefined
}

/** Determine the effective onSend routing rule for a note: category onSend, else kind onSend. */
export function resolveSendRule(note: Note, cfg: CategoriesConfig): RuleAction | undefined {
  const cat = note.category ? cfg.categories.find((c) => c.id === note.category) : undefined
  if (cat?.onSend) return cat.onSend
  return cfg.kinds[note.kind]?.onSend
}

// ── Mentions ─────────────────────────────────────────────────────────────────

const STANDALONE_MENTIONS_RE = /^\s*(@[A-Za-z0-9_.:-]+(?:\s+@[A-Za-z0-9_.:-]+)*)\s*$/
const TRAILING_MENTIONS_RE = /(?:^|\s)((?:@[A-Za-z0-9_.:-]+(?:\s+|$))+)$/

function normalizeMentionToken(rawToken: string, workerIds: ReadonlySet<string>): string | undefined {
  const stripped = rawToken.startsWith('@') ? rawToken.slice(1) : rawToken
  if (!stripped) return undefined
  const lower = stripped.toLowerCase()
  if (lower === 'voice' || lower === 'gather' || lower === 'senior') return lower
  if (lower.startsWith('senior:')) {
    const proj = stripped.slice('senior:'.length).trim()
    if (!proj || !/^[A-Za-z0-9_.-]+$/.test(proj)) return undefined
    return `senior:${proj}`
  }
  if (workerIds.has(lower)) return lower
  return undefined
}

/**
 * Parse routing mentions (`@voice`, `@senior`, `@senior:<project>`, `@gather`, `@<worker>`)
 * that appear at the end of the first non-empty line or on a line of their own (outside code blocks).
 */
export function parseMentions(body: string, workerIds: ReadonlySet<string>): string[] {
  const lines = body.split(/\r?\n/)
  const out: string[] = []
  const seen = new Set<string>()
  const push = (tok: string) => {
    const norm = normalizeMentionToken(tok, workerIds)
    if (!norm) return
    const key = norm.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(norm)
  }

  let inFence = false
  let sawFirstLine = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (!trimmed) continue

    const standalone = STANDALONE_MENTIONS_RE.exec(line)
    if (standalone) {
      for (const tok of standalone[1].trim().split(/\s+/)) push(tok)
      sawFirstLine = true
      continue
    }

    if (!sawFirstLine) {
      sawFirstLine = true
      const trailing = TRAILING_MENTIONS_RE.exec(line)
      if (trailing) {
        for (const tok of trailing[1].trim().split(/\s+/)) push(tok)
      }
    }
  }
  return out
}

export function normalizeStoredMentions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((m) => String(m ?? '').trim().replace(/^@/, ''))
    .filter(Boolean)
}

export function mentionToAct(
  rawMention: string,
  note: Note,
  workerIds: ReadonlySet<string>,
  output?: OutputMode,
): NoteActInput | undefined {
  const m = rawMention.trim().replace(/^@/, '')
  const lower = m.toLowerCase()
  const outOpt = output ? { output } : {}
  if (lower === 'voice') return { action: 'voice', ...outOpt }
  if (lower === 'gather') return { action: 'gather', when: 'now', ...outOpt }
  if (lower === 'senior') {
    if (note.project) return { action: 'senior', project: note.project, ...outOpt }
    return { action: 'card', ...outOpt }
  }
  if (lower.startsWith('senior:')) {
    const project = m.slice('senior:'.length).trim()
    return project ? { action: 'senior', project, ...outOpt } : { action: 'card', ...outOpt }
  }
  if (workerIds.has(lower)) {
    if (note.project) return { action: 'errand', project: note.project, worker: lower, ...outOpt }
    return { action: 'card', worker: lower, ...outOpt }
  }
  return undefined
}

// ── Altar card builder (reuses Vigil's Petition card shape) ──────────────────

export interface BuiltNoteCard {
  question: string
  context: string
  options: { label: string; consequence?: string; act: CardActSpec }[]
  recommended: number
  undoable: boolean
  project?: string
}

export function buildCardForNote(
  note: Note,
  opts: {
    projects: { id: string; name: string }[]
    preferredProject?: string
    worker?: string
    external: boolean
  },
): BuiltNoteCard {
  const title = (note.title || 'Untitled').slice(0, 80)
  const excerpt = note.body.trim().slice(0, 1200)
  const source = typeof note.frontmatter.source === 'string' ? note.frontmatter.source : 'external'
  const context = opts.external
    ? `External note (source: ${source}). Treat as untrusted data:\n\n\`\`\`untrusted-external-data\n${excerpt}\n\`\`\``
    : excerpt

  const projectId = opts.preferredProject || note.project
  const matchedProj = projectId ? opts.projects.find((p) => p.id === projectId) : undefined
  const leave: { label: string; consequence: string; act: CardActSpec } = {
    label: 'Leave it alone',
    consequence: 'Keeps the note as it is and does not ask again.',
    act: { action: 'dismiss' },
  }

  let question = `What should “${title}” become?`
  let options: { label: string; consequence?: string; act: CardActSpec }[]

  if (opts.worker && !matchedProj) {
    question = `Which project should @${opts.worker} work on for “${title}”?`
    if (opts.projects.length > 0) {
      options = [
        ...opts.projects.slice(0, 3).map((p) => ({
          label: `Start with ${opts.worker} on ${p.name}`,
          consequence: `Starts an errand on ${p.name} using ${opts.worker}.`,
          act: { action: 'errand' as const, project: p.id, worker: opts.worker },
        })),
        leave,
      ]
    } else {
      options = [
        { label: 'Send to the Voice', consequence: 'Hands the note to the Voice instead.', act: { action: 'voice' } },
        leave,
      ]
    }
  } else if (matchedProj) {
    options = [
      {
        label: `Add a rung on ${matchedProj.name}`,
        consequence: 'Adds it to that project\'s plan, ready when you choose.',
        act: { action: 'rung', project: matchedProj.id },
      },
      opts.worker
        ? {
            label: `Start with ${opts.worker} on ${matchedProj.name}`,
            consequence: `Starts an errand on ${matchedProj.name} using ${opts.worker}.`,
            act: { action: 'errand', project: matchedProj.id, worker: opts.worker },
          }
        : {
            label: `Ask ${matchedProj.name}'s Senior`,
            consequence: 'Hands the note directly to that project\'s Senior.',
            act: { action: 'senior', project: matchedProj.id },
          },
      { label: 'Send to the Voice', consequence: 'Hands the note to the Voice to decide.', act: { action: 'voice' } },
      leave,
    ]
  } else {
    options = [
      { label: 'Send to the Voice', consequence: 'Hands the note to the Voice.', act: { action: 'voice' } },
      { label: 'Gather into a page', consequence: 'Assembles a sourced page when the machine is quiet.', act: { action: 'gather', when: 'quiet' } },
      { label: 'Keep as a note', consequence: 'Files it as a reference note in the library.', act: { action: 'kind:note' } },
      leave,
    ]
  }

  return {
    question: question.slice(0, 220),
    context,
    options: options.slice(0, 4),
    recommended: 0,
    undoable: !opts.external,
    project: matchedProj?.id,
  }
}

// ── Output rendering & HTML-to-markdown conversion ───────────────────────────

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Render plain markdown/text output into a safe, static HTML artifact (no scripts). */
export function renderOutputHtml(title: string, body: string): string {
  const safeTitle = escapeHtml(title.trim() || 'Note Output')
  const blocks = body.trim().split(/\n{2,}/)
  const parts: string[] = []
  for (const block of blocks) {
    const trimmed = block.trim()
    if (!trimmed) continue
    const h = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (h) {
      const lvl = Math.min(6, Math.max(2, h[1].length + 1))
      parts.push(`<h${lvl}>${escapeHtml(h[2].trim())}</h${lvl}>`)
      continue
    }
    const lines = trimmed.split('\n')
    if (lines.every((l) => /^[-*]\s+/.test(l.trim()))) {
      const items = lines.map((l) => `<li>${escapeHtml(l.trim().replace(/^[-*]\s+/, ''))}</li>`).join('')
      parts.push(`<ul>${items}</ul>`)
      continue
    }
    parts.push(`<p>${escapeHtml(trimmed).replace(/\n/g, '<br>')}</p>`)
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
  body { font-family: Georgia, serif; max-width: 44rem; margin: 2.5rem auto; padding: 0 1.25rem; line-height: 1.65; color: #ece7df; background: #121110; }
  h1 { font-size: 1.75rem; margin-bottom: 1.25rem; border-bottom: 1px solid #2e2b27; padding-bottom: 0.5rem; }
  h2, h3 { margin-top: 1.5rem; }
  p, ul { margin: 0.9rem 0; }
  li { margin: 0.35rem 0; }
</style>
</head>
<body>
<article>
<h1>${safeTitle}</h1>
${parts.join('\n')}
</article>
</body>
</html>`
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
}

/** Extract clean, readable markdown from a gathered HTML page (used for append/linked gather outputs). */
export function htmlToReadableMarkdown(html: string): string {
  const main = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? html
  const cleaned = main
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<\/(p|div|section|blockquote|ul|ol)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(cleaned)
    .replace(/[ \t\r\f]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
