// Lightweight text, keyword, and file-path helpers for server/related (zero model calls, zero deps).

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an', 'and', 'any',
  'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both',
  'but', 'by', 'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'down', 'during', 'each',
  'few', 'for', 'from', 'further', 'get', 'got', 'had', 'has', 'have', 'having', 'he', 'her',
  'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'http', 'https', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'itself', 'just', 'like', 'made', 'make', 'many', 'may', 'me',
  'might', 'more', 'most', 'must', 'my', 'myself', 'need', 'new', 'no', 'nor', 'not', 'now',
  'of', 'off', 'on', 'once', 'one', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own',
  'same', 'see', 'she', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'theirs',
  'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'use', 'used', 'using', 'very', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'www', 'you', 'your',
  'yours', 'yourself', 'true', 'false', 'null', 'undefined', 'note', 'file', 'files', 'text',
  'item', 'items', 'page', 'step', 'work', 'task', 'data', 'html', 'body', 'head', 'div', 'span',
  'class', 'style', 'script', 'com', 'org', 'net',
])

const WORD_RE = /[\p{L}\p{N}]{3,}/gu
const WIKILINK_RE = /\[\[([^\]\n|]{1,120})(?:\|[^\]\n]*)?\]\]/g
const TASK_TRAILER_RE = /(?:^|\n)\s*Task:\s*([A-Za-z0-9][A-Za-z0-9._-]{0,63})\b/gi
const RUNG_LABEL_RE = /\bRung\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})\b/i
const DIFF_STAT_LINE_RE = /^\s*([^\s|][^|\n]*?)\s+\|\s+(?:\d+|Bin\b)/
const PATH_TOKEN_RE = /(?:^|[\s`'"(,;])((?:\.[a-zA-Z0-9_-]+\/)?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.[a-zA-Z0-9]{1,10})(?=$|[\s`'".,;:)\]])/g

/** Strip HTML tags/scripts/styles so artifact pages can be scored on their readable text. */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** Extract lowercased non-stop-word tokens from text. */
export function tokenize(text: string): string[] {
  const cleaned = text.replace(/```[\s\S]*?```/g, ' ')
  const matches = cleaned.match(WORD_RE) ?? []
  const out: string[] = []
  for (const raw of matches) {
    const w = raw.toLowerCase().replace(/^[-_]+|[-_]+$/g, '')
    if (w.length < 3) continue
    if (/^\d+$/.test(w)) continue
    if (STOP_WORDS.has(w)) continue
    out.push(w)
  }
  return out
}

/**
 * Extract the title terms plus the most telling words from body text for FTS and lexical similarity.
 * Title tokens receive higher weight; longer body terms with repeated signal rise above filler.
 */
export function extractTellingWords(title: string, body: string, maxWords = 10): {
  titleTerms: Set<string>
  terms: string[]
  allTerms: Set<string>
} {
  const titleList = tokenize(title)
  const titleTerms = new Set(titleList)
  const bodyList = tokenize(body.slice(0, 12_000))
  const scores = new Map<string, number>()

  for (const t of titleList) {
    scores.set(t, (scores.get(t) ?? 0) + 4 + Math.min(t.length, 10) * 0.15)
  }

  const bodyCounts = new Map<string, number>()
  for (const t of bodyList) {
    bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1)
  }
  for (const [t, count] of bodyCounts) {
    const tf = Math.min(count, 4)
    const lenBonus = Math.min(t.length, 12) * 0.12
    scores.set(t, (scores.get(t) ?? 0) + tf + lenBonus)
  }

  const ranked = [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([w]) => w)

  const terms = ranked.slice(0, maxWords)
  const allTerms = new Set([...titleTerms, ...bodyCounts.keys()])
  return { titleTerms, terms, allTerms }
}

/** Extract [[wikilink]] targets from note markdown body. */
export function extractWikilinks(body: string): string[] {
  const out: string[] = []
  for (const m of body.matchAll(WIKILINK_RE)) {
    const target = m[1].trim()
    if (target) out.push(target)
  }
  return out
}

/** Extract `Task: <nodeId>` trailers from text (commit messages, briefs, notes, seals). */
export function extractTaskTrailers(text: string): string[] {
  if (!text) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of text.matchAll(TASK_TRAILER_RE)) {
    const id = m[1].trim()
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/** Extract rung id from an Orison plan outcome label like `Rung 1.2 on Alpha's Ladder`. */
export function extractRungFromLabel(label: string | undefined): string | undefined {
  if (!label) return undefined
  const m = RUNG_LABEL_RE.exec(label)
  return m?.[1]?.trim() || undefined
}

/** Normalize a relative file path to forward slashes without leading `./` or `/`. */
export function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
}

/** Expand git rename syntax `dir/{old.md => new.md}` or `old.md => new.md` into candidate paths. */
function expandRenamePath(raw: string): string[] {
  const trimmed = raw.trim()
  const brace = trimmed.match(/^(.*)\{([^{}]+?)\s*=>\s*([^{}]+?)\}(.*)$/)
  if (brace) {
    const [, prefix, before, after, suffix] = brace
    return [normalizePath(`${prefix}${before}${suffix}`), normalizePath(`${prefix}${after}${suffix}`)].filter(Boolean)
  }
  const arrow = trimmed.match(/^(.+?)\s*=>\s*(.+)$/)
  if (arrow) {
    return [normalizePath(arrow[1]), normalizePath(arrow[2])].filter(Boolean)
  }
  const norm = normalizePath(trimmed)
  return norm ? [norm] : []
}

/** Extract relative file paths mentioned in a git diff --stat or Seal summary string. */
export function extractPathsFromText(text: string): string[] {
  if (!text) return []
  const out = new Set<string>()

  for (const line of text.split('\n')) {
    const stat = DIFF_STAT_LINE_RE.exec(line)
    if (stat) {
      for (const p of expandRenamePath(stat[1])) out.add(p)
    }
  }

  for (const m of text.matchAll(PATH_TOKEN_RE)) {
    const norm = normalizePath(m[1])
    if (norm && !norm.startsWith('http://') && !norm.startsWith('https://')) {
      out.add(norm)
    }
  }

  return [...out]
}

/** Compare a Seal's changed file path with a Scriptorium LibDoc path. */
export function pathsMatch(sealPath: string, docPath: string): boolean {
  const a = normalizePath(sealPath)
  const b = normalizePath(docPath)
  if (!a || !b) return false
  if (a === b) return true
  if (b.endsWith('/' + a) || a.endsWith('/' + b)) return true
  return false
}

/** Check if a standalone filename (e.g. `README.md`) appears as a bounded token in prose. */
export function textMentionsPath(text: string, docPath: string): boolean {
  const norm = normalizePath(docPath)
  if (!text || !norm) return false
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|[\\s\`'"(,;/])${escaped}(?=$|[\\s\`'".,;:)\\]])`, 'i')
  return re.test(text)
}

/** Escape SQL LIKE wildcards (`%`, `_`, `\`). */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => '\\' + ch)
}
