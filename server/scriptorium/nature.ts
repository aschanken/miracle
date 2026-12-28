// A book's nature: living or record. A living book says how things are now and must keep up with them (a README, a
// guide, a runbook, a configuration); a record stands as it was written (a brief, a handoff, a report, a dated
// write-up) and is never checked against the code, never proposed for a rewrite, never written over.
// Pure: what the book says about itself and where it stands in, a verdict and a plain reason out.
import { posix } from 'node:path'
import { globMatcher } from './manifest.ts'

export interface NatureInput {
  /** the path the book is shown under, best relative to the folder it was read from (`docs/briefs/x.md`) */
  path: string
  title?: string
  /** its front matter */
  meta?: Record<string, unknown>
  body?: string
  /** `LibDoc.source`; a `transcript` is always a record unless the owner said otherwise */
  source?: string
  /** the shelf's card: the owner's word (`records` / `living` in `system.yaml`) */
  owner?: { records?: string[]; living?: string[] }
  /** other names the owner's word may use for the book: its file name, the path the shelf shows, the full path */
  aliases?: string[]
  /** a configuration file read in place (`as: config`): living unless the owner or the file says otherwise */
  config?: boolean
}
export interface Nature {
  record: boolean
  /** a short plain phrase: "it stands in a briefs folder", "you said so" */
  why: string
  /** which rule spoke: the owner's word, the book's own, or a guess from where it stands, its name, title or front matter */
  by: 'owner' | 'book' | 'place' | 'name' | 'title' | 'meta' | 'default'
}

const RECORD_DIRS = new Set([
  'briefs', 'prompts', 'handoffs', 'reports', 'reviews', 'audits', 'plans', 'plan', 'errands', 'deltas', 'proposals',
  'rfcs', 'rfc', 'adr', 'adrs', 'decisions', 'postmortems', 'retros', 'meetings', 'minutes', 'archive', 'archived',
  'history', 'changelogs', 'logs', 'journal', 'sessions', 'transcripts',
])
const RECORD_NAMES = new Set(['CHANGELOG', 'HISTORY', 'STATUS', 'TODO', 'ROADMAP', 'NOTES', 'PLAN'])
const RECORD_SUFFIX = /[-_.](brief|prompt|handoff|report|review|audit|plan|proposal|postmortem|retro|notes|log|switchover|migration)$/i
const DATED_STEM = /^(\d{4}-\d{2}-\d{2}|\d{8})(?!\d)/
const RECORD_TITLE = /^(brief|prompt|handoff|report|review|audit|plan|proposal|postmortem|retro|meeting|minutes|changelog|status)\b/i
const DATED_TITLE = /[([]\s*\d{4}-\d{2}-\d{2}\s*[)\]]\s*$/
const RECORD_STATUS = new Set(['superseded', 'archived', 'historical', 'done', 'final'])
const RECORD_KINDS = new Set([
  'record', 'brief', 'prompt', 'handoff', 'report', 'review', 'audit', 'plan', 'proposal', 'postmortem', 'retro',
  'retrospective', 'meeting', 'minutes', 'changelog', 'status', 'log', 'session', 'transcript', 'decision', 'adr',
  'rfc', 'delta', 'journal', 'errand',
])
const CONFIG_NAME = /\.(ya?ml|json|toml|conf|cfg|ini|service|timer|sh|lua|fish|zsh|bash|vim|rc)$|\.env\.example$/i
const UPDATED_KEYS = ['updated', 'updated_at', 'updatedAt', 'last_updated', 'lastUpdated', 'modified']

const RECORD = (why: string, by: Nature['by']): Nature => ({ record: true, why, by })
const LIVING = (why: string, by: Nature['by']): Nature => ({ record: false, why, by })

/** true, false or undefined from what front matter wrote: `true`, `"yes"`, `false`, `"no"`. */
function flag(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (['true', 'yes', 'y', '1'].includes(s)) return true
    if (['false', 'no', 'n', '0'].includes(s)) return false
  }
  return undefined
}
const word = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '')

const norm = (p: string) => p.split('\\').join('/').replace(/^\.\//, '')
/** `~/x` and `/home/me/x` name the same file; the owner may have written either. */
const tilde = (p: string, home?: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)

/** Does one of the owner's patterns name this book? Exact names first; a glob only when no exact name speaks. */
function ownerSays(input: NatureInput, home?: string): Nature | undefined {
  const records = (input.owner?.records ?? []).map((s) => norm(String(s).trim())).filter(Boolean)
  const living = (input.owner?.living ?? []).map((s) => norm(String(s).trim())).filter(Boolean)
  if (!records.length && !living.length) return undefined
  const names = new Set<string>()
  for (const n of [input.path, ...(input.aliases ?? [])]) {
    if (!n) continue
    const p = norm(n)
    names.add(p)
    names.add(tilde(p, home))
    names.add(posix.basename(p))
  }
  const exact = (list: string[]) => list.some((x) => names.has(x) || names.has(tilde(x, home)))
  if (exact(living)) return LIVING('you said so', 'owner')
  if (exact(records)) return RECORD('you said so', 'owner')
  const globbed = (list: string[]) => {
    const m = globMatcher(list.filter((x) => /[*?]/.test(x)))
    return !!m && [...names].some((n) => m(n.replace(/^\/+/, '')))
  }
  if (globbed(living)) return LIVING('you said so', 'owner')
  if (globbed(records)) return RECORD('you said so', 'owner')
  return undefined
}

function bookSays(meta: Record<string, unknown>): Nature | undefined {
  const nature = word(meta.nature)
  if (nature === 'record') return RECORD('it says it is a record', 'book')
  if (nature === 'living') return LIVING('it says it is kept current', 'book')
  const rec = flag(meta.record)
  if (rec !== undefined) return rec ? RECORD('it says it is a record', 'book') : LIVING('it says it is kept current', 'book')
  const liv = flag(meta.living)
  if (liv !== undefined) return liv ? LIVING('it says it is kept current', 'book') : RECORD('it says it is a record', 'book')
  const status = word(meta.status)
  if (RECORD_STATUS.has(status)) return RECORD(`it says it is ${status}`, 'book')
  return undefined
}

function placeSays(path: string, source?: string): Nature | undefined {
  if (source === 'transcript') return RECORD('it is a session transcript', 'place')
  const segs = norm(path).split('/').filter(Boolean)
  const dirs = segs.slice(0, -1)
  const p = dirs.indexOf('.project')
  if (p >= 0) {
    const rest = segs.slice(p + 1).join('/')
    if (/^specs\/[^/]+\.md$/i.test(rest)) return LIVING('it is one of the project’s specs', 'place')
    if (/^remembrance\//i.test(rest)) return LIVING('it is the project’s remembrance', 'place')
    return RECORD('it stands in the project’s working papers', 'place')
  }
  for (let i = dirs.length - 1; i >= 0; i--) {
    const d = dirs[i].toLowerCase()
    if (RECORD_DIRS.has(d)) return RECORD(`it stands in a ${d} folder`, 'place')
  }
  return undefined
}

function nameSays(path: string): Nature | undefined {
  const base = posix.basename(norm(path))
  const stem = base.replace(/^\.+/, '').replace(/\.[^.]+$/, '') || base
  if (RECORD_NAMES.has(stem.toUpperCase())) return RECORD(`it is a ${stem.toUpperCase()} file`, 'name')
  const end = RECORD_SUFFIX.exec(stem)
  if (end) return RECORD(`its name marks it as a ${end[1].toLowerCase()}`, 'name')
  if (DATED_STEM.test(stem)) return RECORD('its name starts with a date', 'name')
  return undefined
}

function titleSays(title: string): Nature | undefined {
  const t = title.trim()
  if (!t) return undefined
  const m = RECORD_TITLE.exec(t)
  if (m) return RECORD(`its title calls it a ${m[1].toLowerCase()}`, 'title')
  if (DATED_TITLE.test(t)) return RECORD('its title ends with the date it was written', 'title')
  return undefined
}

function metaSays(meta: Record<string, unknown>): Nature | undefined {
  for (const k of ['type', 'kind']) {
    const v = word(meta[k])
    if (v && RECORD_KINDS.has(v)) return RECORD(`its ${k} is ${v}`, 'meta')
  }
  const date = meta.date
  const dated = (typeof date === 'string' && date.trim()) || typeof date === 'number' || date instanceof Date
  if (dated && !UPDATED_KEYS.some((k) => meta[k] !== undefined && meta[k] !== null && meta[k] !== '')) {
    return RECORD('it carries the date it was written and no date it was updated', 'meta')
  }
  return undefined
}

/** Decide whether a book is a record or a living document. First rule that speaks wins. */
export function natureOf(input: NatureInput, home?: string): Nature {
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const path = input.path ?? ''
  // 1. the owner's word; 2. the book's own
  const said = ownerSays(input, home) ?? bookSays(meta)
  if (said) return said
  if (input.source === 'transcript') return RECORD('it is a session transcript', 'place')
  // A README and a configuration file describe how things are now, whatever folder they stand in.
  const base = posix.basename(norm(path))
  if (/^readme(\.|$)/i.test(base)) return LIVING('it is a README', 'default')
  if (input.config || CONFIG_NAME.test(base) || (/^\.[^.]+$/.test(base) && !/\.(md|mdx|markdown|rst|txt)$/i.test(base))) {
    return LIVING('it is a configuration file', 'default')
  }
  // 3. where it stands; 4. its name; 5. its title; 6. its front matter
  return placeSays(path, input.source)
    ?? nameSays(path)
    ?? titleSays(input.title ?? '')
    ?? metaSays(meta)
    ?? LIVING('it describes how things are now', 'default')
}
