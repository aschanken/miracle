import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const EMPTY_FM_RE = /^---\r?\n---(?:\r?\n|$)/

export function parseFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } {
  if (EMPTY_FM_RE.test(raw)) return { frontmatter: {}, body: raw.replace(EMPTY_FM_RE, '') }
  const m = FM_RE.exec(raw)
  if (!m) return { frontmatter: {}, body: raw }
  try {
    const parsed = parseYaml(m[1])
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { frontmatter: parsed as Record<string, unknown>, body: raw.slice(m[0].length) }
    }
  } catch {
    return { frontmatter: {}, body: raw }
  }
  return { frontmatter: {}, body: raw.slice(m[0].length) }
}

export function deriveTitle(frontmatter: Record<string, unknown>, body: string, fallback: string): string {
  if (typeof frontmatter.title === 'string' && frontmatter.title.trim()) return frontmatter.title.trim()
  const lines = body.split(/\r?\n/)
  for (const line of lines) {
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim())
    if (h && h[1].trim()) return plainTitle(h[1].trim()) || h[1].trim()
  }
  for (const line of lines) {
    const t = line.trim()
    if (t) return t.slice(0, 120)
  }
  return fallback.split('/').pop() || fallback || 'Untitled'
}

/** A heading as a title: the words, without the markdown that dressed them. */
export function plainTitle(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The first sentence or two of a document, as plain words for a card or a spine's slip. */
export function excerptOf(body: string, format: string): string {
  if (format === 'code') return ''
  const out: string[] = []
  let fence = false
  let length = 0
  for (const raw of body.split(/\r?\n/)) {
    const l = raw.trim().replace(/^(>\s?)+/, '')
    if (/^(`{3,}|~{3,})/.test(l)) { fence = !fence; if (out.length) break; continue }
    if (fence) continue
    if (!l) { if (out.length) break; continue }
    if (/^(#{1,6}\s|[=\-~^"*+_]{3,}\s*$|\||<!--|\[!|:::|\.\. |!\[|\[[^\]]+\]:\s)/.test(l) || /^<[^>]+>$/.test(l)) { if (out.length) break; continue }
    // A list under a sentence is not part of the sentence.
    if (out.length && /^([-*+]|\d+[.)])\s/.test(l)) break
    out.push(l); length += l.length + 1
    if (length > 280) break
  }
  // What is written as code keeps every character; only the prose around it loses its markdown.
  const kept: string[] = []
  const s = out.join(' ')
    .replace(/`+([^`]+)`+/g, (_m, c: string) => `\u0000${kept.push(c) - 1}\u0000`)
    .replace(/<\/?[a-zA-Z][\w-]*(\s[^>]*)?>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+>]+|\d+[.)])\s+/, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[+i])
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > 220 ? s.slice(0, 218).replace(/\s+\S*$/, '') + '…' : s
}

/** What a person would call a session: the first thing really asked, without the wrappers tools put around it. */
export function sessionTitle(text: string): string {
  let t = text.replace(/<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-message|command-args)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const cmd = /<command-name>\s*([^<]+?)\s*<\/command-name>/i.exec(t)
  t = t.replace(/<command-name>[\s\S]*?<\/command-name>/gi, ' ').replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ')
  const lines = t.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /\p{L}{3}/u.test(l))
  const goal = lines.slice(0, 40).find((l) => /^(goal|task|objective)\s*:\s*\S/i.test(l))
  const pick = goal ? goal.replace(/^[^:]+:\s*/, '') : (lines.find((l) => !/^(the (note|messages?) below (was|were|is|are) (written|picked) by|caveat:)/i.test(l)) ?? lines[0])
  const out = plainTitle((pick ?? (cmd ? cmd[1] : '')).replace(/^[#>*\-\s]+/, ''))
  return out.length > 110 ? out.slice(0, 108).replace(/\s+\S*$/, '') + '…' : out
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'doc'
}

export interface OutlineItem {
  level: number
  text: string
}

export interface DocSection {
  headingPath: string
  level: number
  text: string
}

export function splitMarkdownSections(body: string, fallbackTitle: string): {
  outline: OutlineItem[]
  sections: DocSection[]
} {
  const lines = body.split(/\r?\n/)
  const outline: OutlineItem[] = []
  const sections: DocSection[] = []

  const stack: { level: number; text: string }[] = []
  let currentPath = fallbackTitle
  let currentLevel = 0
  let currentLines: string[] = []
  let inFence = false
  let fenceChar = ''

  const flush = (force = false) => {
    const text = currentLines.join('\n').trim()
    if (text || force) {
      sections.push({ headingPath: currentPath, level: currentLevel, text: text || currentPath })
    }
    currentLines = []
  }

  for (const line of lines) {
    const trimmed = line.trimStart()
    const fence = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fence) {
      const ch = fence[1][0]
      if (!inFence) {
        inFence = true
        fenceChar = ch
      } else if (ch === fenceChar) {
        inFence = false
        fenceChar = ''
      }
      currentLines.push(line)
      continue
    }

    if (!inFence) {
      const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed)
      if (h) {
        // Flush previous section (only keep intro if non-empty; always keep heading sections).
        flush(currentLevel > 0)
        const level = h[1].length
        const text = h[2].trim()
        outline.push({ level, text })
        while (stack.length > 0 && stack[stack.length - 1].level >= level) {
          stack.pop()
        }
        stack.push({ level, text })
        currentPath = stack.map((s) => s.text).join(' > ')
        currentLevel = level
        continue
      }
    }

    currentLines.push(line)
  }

  flush(currentLevel > 0 || sections.length === 0)

  if (sections.length === 0) {
    sections.push({ headingPath: fallbackTitle, level: 0, text: '' })
  }

  return { outline, sections }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (item && typeof item === 'object' && (item as any).type === 'text' && typeof (item as any).text === 'string') {
      const t = (item as any).text.trim()
      if (t) parts.push(t)
    }
  }
  return parts.join('\n').trim()
}

export const TRANSCRIPT_MAX_BYTES = 200 * 1024
const TRANSCRIPT_MAX_RAW_READ = 32 * 1024 * 1024

function truncateUtf8(str: string, maxBytes: number): string {
  const buf = Buffer.from(str, 'utf8')
  if (buf.length <= maxBytes) return str
  let end = maxBytes
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
}

/**
 * Extract only user and assistant text turns from a Claude or Pi JSONL session transcript,
 * capping extracted output at 200 KB per file.
 */
export function parseTranscriptJsonl(filePath: string, fallbackTitle: string): {
  title: string
  body: string
} {
  const chunks: string[] = []
  let outBytes = 0
  let firstUserLine = ''
  let turnNum = 0

  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(64 * 1024)
    let leftover = ''
    let rawRead = 0

    const processLine = (line: string): boolean => {
      const trimmed = line.trim()
      if (!trimmed) return true
      let obj: any
      try {
        obj = JSON.parse(trimmed)
      } catch {
        return true
      }
      if (!obj || typeof obj !== 'object') return true

      // Filter strictly to user/assistant conversation turns across Claude and Pi schemas.
      let role: string | undefined
      let rawContent: unknown
      if (obj.type === 'user' || obj.type === 'assistant') {
        role = obj.message?.role ?? obj.type
        rawContent = obj.message?.content ?? obj.content
      } else if (obj.type === 'message' && obj.message && typeof obj.message === 'object') {
        role = obj.message.role
        rawContent = obj.message.content
      } else if (!obj.type && (obj.role === 'user' || obj.role === 'assistant')) {
        role = obj.role
        rawContent = obj.content
      } else {
        return true
      }

      if (role !== 'user' && role !== 'assistant') return true
      const text = extractTextContent(rawContent)
      if (!text) return true

      if (!firstUserLine && role === 'user') {
        firstUserLine = sessionTitle(text.slice(0, 6000))
      }

      turnNum++
      const heading = role === 'user' ? `## Turn ${turnNum} — User` : `## Turn ${turnNum} — Assistant`
      const entry = `${heading}\n${text}\n\n`
      const entryBytes = Buffer.byteLength(entry, 'utf8')
      if (outBytes + entryBytes > TRANSCRIPT_MAX_BYTES) {
        const remaining = TRANSCRIPT_MAX_BYTES - outBytes
        if (remaining > 32) {
          chunks.push(truncateUtf8(entry, remaining))
          outBytes = TRANSCRIPT_MAX_BYTES
        }
        return false
      }
      chunks.push(entry)
      outBytes += entryBytes
      return true
    }

    while (rawRead < TRANSCRIPT_MAX_RAW_READ && outBytes < TRANSCRIPT_MAX_BYTES) {
      const n = readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      rawRead += n
      const text = leftover + buf.subarray(0, n).toString('utf8')
      const lines = text.split('\n')
      leftover = lines.pop() ?? ''
      let cont = true
      for (const line of lines) {
        if (!processLine(line)) {
          cont = false
          break
        }
      }
      if (!cont) break
    }
    if (leftover && outBytes < TRANSCRIPT_MAX_BYTES) {
      processLine(leftover)
    }
  } finally {
    closeSync(fd)
  }

  return {
    title: firstUserLine || fallbackTitle,
    body: chunks.join('').trim(),
  }
}

const RST_ADORNMENT_RE = /^([=\-~`:#"^_*+#<>])\1{2,}\s*$/

/**
 * Split reStructuredText into sections by underlined headings while preserving a clean fallback.
 */
export function splitRstSections(body: string, fallbackTitle: string): {
  title: string
  outline: OutlineItem[]
  sections: DocSection[]
} {
  const lines = body.split(/\r?\n/)
  const outline: OutlineItem[] = []
  const sections: DocSection[] = []
  const levelByStyle = new Map<string, number>()
  const stack: { level: number; text: string }[] = []

  let docTitle = ''
  let currentPath = fallbackTitle
  let currentLevel = 0
  let currentLines: string[] = []

  const flush = (force = false) => {
    const text = currentLines.join('\n').trim()
    if (text || force) {
      sections.push({ headingPath: currentPath, level: currentLevel, text: text || currentPath })
    }
    currentLines = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const next = lines[i + 1]
    const prev = i > 0 ? lines[i - 1] : ''
    const trimmed = line.trim()

    if (
      trimmed.length > 0
      && !RST_ADORNMENT_RE.test(trimmed)
      && next !== undefined
      && RST_ADORNMENT_RE.test(next)
      && next.trim().length >= trimmed.length
    ) {
      const ch = next.trim()[0]
      const hasOverline = RST_ADORNMENT_RE.test(prev) && prev.trim()[0] === ch
      if (hasOverline && currentLines.length > 0) currentLines.pop()
      flush(currentLevel > 0)
      const styleKey = `${hasOverline ? 'o' : 'u'}:${ch}`
      let level = levelByStyle.get(styleKey)
      if (!level) {
        level = Math.min(levelByStyle.size + 1, 6)
        levelByStyle.set(styleKey, level)
      }
      if (!docTitle) docTitle = trimmed
      outline.push({ level, text: trimmed })
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, text: trimmed })
      currentPath = stack.map((s) => s.text).join(' > ')
      currentLevel = level
      i++ // skip underline
      continue
    }

    currentLines.push(line)
  }

  flush(currentLevel > 0 || sections.length === 0)
  if (sections.length === 0) {
    sections.push({ headingPath: fallbackTitle, level: 0, text: '' })
  }

  return { title: docTitle || fallbackTitle, outline, sections }
}

function normalizeAgyRole(raw: unknown): 'user' | 'assistant' | undefined {
  if (typeof raw !== 'string') return undefined
  const r = raw.trim().toLowerCase()
  if (r === 'user' || r === 'human' || r === 'prompt' || r === 'user_message') return 'user'
  if (r === 'assistant' || r === 'model' || r === 'agent' || r === 'bot' || r === 'ai' || r === 'response' || r === 'assistant_message' || r === 'agent_message') {
    return 'assistant'
  }
  return undefined
}

function extractAgyText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      if (typeof item === 'string') {
        const t = item.trim()
        if (t) parts.push(t)
        continue
      }
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      if (obj.thought === true) continue
      if (typeof obj.type === 'string') {
        const ty = obj.type.toLowerCase()
        if (ty === 'thinking' || ty === 'thought' || ty === 'tool_use' || ty === 'tool_call' || ty === 'tool_result' || ty === 'function_call' || ty === 'function_response') {
          continue
        }
        if ((ty === 'text' || ty === 'output_text' || ty === 'input_text') && typeof obj.text === 'string') {
          const t = obj.text.trim()
          if (t) parts.push(t)
          continue
        }
      }
      if (typeof obj.text === 'string' && !obj.functionCall && !obj.functionResponse && !obj.toolUse) {
        const t = obj.text.trim()
        if (t) parts.push(t)
      }
    }
    return parts.join('\n').trim()
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (Array.isArray(obj.parts)) return extractAgyText(obj.parts)
    if (obj.content !== undefined) return extractAgyText(obj.content)
    if (typeof obj.text === 'string') return obj.text.trim()
  }
  return ''
}

function extractAgyTurn(obj: unknown): { role: 'user' | 'assistant'; text: string } | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const rec = obj as Record<string, unknown>

  // Unwrap nested payload/message wrappers defensively.
  if (rec.type === 'message' && rec.message && typeof rec.message === 'object') {
    return extractAgyTurn(rec.message)
  }
  if (rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)) {
    const fromPayload = extractAgyTurn(rec.payload)
    if (fromPayload) return fromPayload
  }

  // Skip explicit non-conversation records.
  if (typeof rec.type === 'string') {
    const ty = rec.type.toLowerCase()
    if (ty === 'tool_use' || ty === 'tool_result' || ty === 'tool_call' || ty === 'thinking' || ty === 'system' || ty === 'metadata' || ty === 'session' || ty === 'api-request-blob') {
      return null
    }
  }

  const msg = rec.message && typeof rec.message === 'object' && !Array.isArray(rec.message)
    ? (rec.message as Record<string, unknown>)
    : undefined

  const role = normalizeAgyRole(
    msg?.role ?? rec.role ?? rec.sender ?? rec.author ?? rec.type,
  )
  if (!role) return null

  const rawContent = msg?.parts ?? msg?.content ?? msg?.text ?? rec.parts ?? rec.content ?? rec.text ?? rec.body
  const text = extractAgyText(rawContent)
  if (!text) return null
  return { role, text }
}

function collectAgyTurnsFromJson(root: unknown): { title?: string; turns: { role: 'user' | 'assistant'; text: string }[] } {
  const turns: { role: 'user' | 'assistant'; text: string }[] = []
  let title: string | undefined

  const pushArray = (arr: unknown[]) => {
    for (const item of arr) {
      const turn = extractAgyTurn(item)
      if (turn) turns.push(turn)
    }
  }

  if (Array.isArray(root)) {
    pushArray(root)
    return { turns }
  }
  if (!root || typeof root !== 'object') return { turns }

  const obj = root as Record<string, unknown>
  if (typeof obj.title === 'string' && obj.title.trim()) title = obj.title.trim().slice(0, 120)
  else if (typeof obj.name === 'string' && obj.name.trim()) title = obj.name.trim().slice(0, 120)

  const arrayKeys = ['messages', 'turns', 'history', 'events', 'entries', 'items', 'conversation', 'contents']
  for (const key of arrayKeys) {
    if (Array.isArray(obj[key])) {
      pushArray(obj[key] as unknown[])
      if (turns.length > 0) return { title, turns }
    }
  }

  for (const wrapper of ['session', 'data', 'chat']) {
    const inner = obj[wrapper]
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const nested = collectAgyTurnsFromJson(inner)
      if (nested.turns.length > 0) {
        return { title: title ?? nested.title, turns: nested.turns }
      }
    }
  }

  const single = extractAgyTurn(obj)
  if (single) turns.push(single)
  return { title, turns }
}

function formatAgyTurns(
  turns: { role: 'user' | 'assistant'; text: string }[],
  preferredTitle: string | undefined,
  fallbackTitle: string,
): { title: string; body: string } {
  const chunks: string[] = []
  let outBytes = 0
  let firstUserLine = ''
  let turnNum = 0

  for (const turn of turns) {
    if (!firstUserLine && turn.role === 'user') {
      firstUserLine = sessionTitle(turn.text.slice(0, 6000))
    }
    turnNum++
    const heading = turn.role === 'user' ? `## Turn ${turnNum} — User` : `## Turn ${turnNum} — Assistant`
    const entry = `${heading}\n${turn.text}\n\n`
    const entryBytes = Buffer.byteLength(entry, 'utf8')
    if (outBytes + entryBytes > TRANSCRIPT_MAX_BYTES) {
      const remaining = TRANSCRIPT_MAX_BYTES - outBytes
      if (remaining > 32) {
        chunks.push(truncateUtf8(entry, remaining))
        outBytes = TRANSCRIPT_MAX_BYTES
      }
      break
    }
    chunks.push(entry)
    outBytes += entryBytes
  }

  return {
    title: preferredTitle || firstUserLine || fallbackTitle,
    body: chunks.join('').trim(),
  }
}

function parseAgyJsonlStream(filePath: string, fallbackTitle: string): { title: string; body: string } {
  const turns: { role: 'user' | 'assistant'; text: string }[] = []
  let outBytes = 0

  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(64 * 1024)
    let leftover = ''
    let rawRead = 0

    const processLine = (line: string): boolean => {
      const trimmed = line.trim()
      if (!trimmed) return true
      let obj: unknown
      try {
        obj = JSON.parse(trimmed)
      } catch {
        return true
      }
      const turn = extractAgyTurn(obj)
      if (!turn) return true
      turns.push(turn)
      outBytes += Buffer.byteLength(turn.text, 'utf8') + 20
      return outBytes < TRANSCRIPT_MAX_BYTES
    }

    while (rawRead < TRANSCRIPT_MAX_RAW_READ && outBytes < TRANSCRIPT_MAX_BYTES) {
      const n = readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      rawRead += n
      const text = leftover + buf.subarray(0, n).toString('utf8')
      const lines = text.split('\n')
      leftover = lines.pop() ?? ''
      let cont = true
      for (const line of lines) {
        if (!processLine(line)) {
          cont = false
          break
        }
      }
      if (!cont) break
    }
    if (leftover && outBytes < TRANSCRIPT_MAX_BYTES) {
      processLine(leftover)
    }
  } finally {
    closeSync(fd)
  }

  return formatAgyTurns(turns, undefined, fallbackTitle)
}

function parseAgyJsonFile(filePath: string, fallbackTitle: string): { title: string; body: string } | null {
  let st
  try {
    st = statSync(filePath)
  } catch {
    return null
  }
  if (!st.isFile() || st.size === 0 || st.size > TRANSCRIPT_MAX_RAW_READ) return null
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const { title, turns } = collectAgyTurnsFromJson(parsed)
  if (turns.length === 0) return { title: title || fallbackTitle, body: '' }
  return formatAgyTurns(turns, title, fallbackTitle)
}

/**
 * Defensively parse an agy session or conversation transcript in either JSON or JSONL format.
 * Skips unparseable content and caps extracted text at 200 KB.
 */
export function parseAgyTranscript(filePath: string, fallbackTitle: string): {
  title: string
  body: string
} {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.json')) {
    const asJson = parseAgyJsonFile(filePath, fallbackTitle)
    if (asJson) return asJson
    // Defensively fall back to JSONL if a .json file holds newline-delimited records.
    try {
      return parseAgyJsonlStream(filePath, fallbackTitle)
    } catch {
      return { title: fallbackTitle, body: '' }
    }
  }

  try {
    const asJsonl = parseAgyJsonlStream(filePath, fallbackTitle)
    if (asJsonl.body) return asJsonl
  } catch {
    // fall through
  }
  const asJson = parseAgyJsonFile(filePath, fallbackTitle)
  return asJson ?? { title: fallbackTitle, body: '' }
}
