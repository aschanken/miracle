import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

export interface ParsedMarkdown {
  frontmatter: Record<string, unknown>
  body: string
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const EMPTY_FM_RE = /^---\r?\n---(?:\r?\n|$)/

export function parseFrontmatter(raw: string): ParsedMarkdown {
  if (EMPTY_FM_RE.test(raw)) {
    return { frontmatter: {}, body: raw.replace(EMPTY_FM_RE, '') }
  }
  const m = FM_RE.exec(raw)
  if (!m) {
    return { frontmatter: {}, body: raw }
  }
  let fm: Record<string, unknown> = {}
  try {
    const parsed = parseYaml(m[1])
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fm = parsed as Record<string, unknown>
    }
  } catch {
    // Malformed YAML frontmatter: keep raw file as body so data is never lost.
    return { frontmatter: {}, body: raw }
  }
  return { frontmatter: fm, body: raw.slice(m[0].length) }
}

export function serializeFrontmatter(frontmatter: Record<string, unknown>, body: string): string {
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(frontmatter)) {
    if (v !== undefined) clean[k] = v
  }
  if (Object.keys(clean).length === 0) return body
  const yamlText = stringifyYaml(clean).trimEnd()
  return `---\n${yamlText}\n---\n${body}`
}

export function deriveTitle(frontmatter: Record<string, unknown>, body: string, fallbackId: string): string {
  if (typeof frontmatter.title === 'string' && frontmatter.title.trim()) {
    return frontmatter.title.trim()
  }
  const lines = body.split(/\r?\n/)
  for (const line of lines) {
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim())
    if (h && h[1].trim()) return h[1].trim()
  }
  for (const line of lines) {
    const t = line.trim()
    if (t) return t.slice(0, 120)
  }
  const base = fallbackId.split('/').pop() ?? fallbackId
  return base || 'Untitled'
}

export function makeExcerpt(body: string, title?: string, maxLen = 180): string {
  const lines = body.split(/\r?\n/)
  const kept: string[] = []
  let skippedTitle = false
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    if (!skippedTitle && title) {
      const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(t)
      if (h && h[1].trim() === title.trim()) {
        skippedTitle = true
        continue
      }
    }
    kept.push(t)
    if (kept.join(' ').length >= maxLen) break
  }
  const joined = kept.join(' ').replace(/\s+/g, ' ').trim()
  if (joined.length <= maxLen) return joined
  return `${joined.slice(0, maxLen - 1).trimEnd()}…`
}

export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return s || 'note'
}
