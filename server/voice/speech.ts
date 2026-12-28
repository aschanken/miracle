// Speech upload validation and markdown-to-plain-text conversion for reading Voice replies aloud.
import { extname } from 'node:path'
import { ToolError } from '../core/tools.ts'

export const MAX_SPEECH_BYTES = 25 * 1024 * 1024 // 25 MB

const SPEECH_MIME_MAP: Record<string, string> = {
  'audio/webm': 'audio/webm',
  'audio/ogg': 'audio/ogg',
  'application/ogg': 'audio/ogg',
  'audio/mp4': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
}

const SPEECH_EXT_MAP: Record<string, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  mp4: 'audio/mp4',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
}

/** Validate an uploaded speech clip's MIME type (or filename fallback when octet-stream) against webm/ogg/mp4/m4a/wav/mp3. */
export function resolveSpeechMime(rawMime: string, fileName?: string): string {
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? ''
  if (base && base !== 'application/octet-stream') {
    const mapped = SPEECH_MIME_MAP[base]
    if (!mapped) {
      throw new ToolError('Unsupported audio format. Use webm, ogg, mp4, m4a, wav, or mp3.', 415)
    }
    return mapped
  }
  const ext = fileName ? extname(fileName).replace(/^\./, '').toLowerCase() : ''
  const fromExt = SPEECH_EXT_MAP[ext]
  if (!fromExt) {
    throw new ToolError('Unsupported audio format. Use webm, ogg, mp4, m4a, wav, or mp3.', 415)
  }
  return fromExt
}

const CODE_BLOCK_SENTINEL = '\u0000MIRACLE_CODE_BLOCK\u0000'
const CODE_BLOCK_SPOKEN = '(code shown on screen)'

/** Replace fenced code blocks (``` or ~~~) line-by-line with a sentinel before inline markdown stripping. */
function replaceFencedCodeBlocks(input: string): string {
  const lines = input.split('\n')
  const out: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (const line of lines) {
    if (fenceChar === null) {
      const open = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (open) {
        const marker = open[1]
        const info = open[2] ?? ''
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (marker[0] === '`' && info.includes('`')) {
          out.push(line)
          continue
        }
        fenceChar = marker[0] as '`' | '~'
        fenceLen = marker.length
        out.push(CODE_BLOCK_SENTINEL)
        continue
      }
      out.push(line)
    } else {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        fenceChar = null
        fenceLen = 0
      }
    }
  }
  return out.join('\n')
}

/** Replace markdown inline links `[label](url)` and images `![alt](url)`, handling balanced parentheses inside URLs. */
function stripInlineLinksAndImages(input: string): string {
  let out = ''
  let i = 0
  while (i < input.length) {
    const isImage = input[i] === '!' && input[i + 1] === '['
    if (isImage || input[i] === '[') {
      const labelStart = isImage ? i + 2 : i + 1
      let depth = 1
      let j = labelStart
      while (j < input.length && depth > 0) {
        if (input[j] === '\\' && j + 1 < input.length) { j += 2; continue }
        if (input[j] === '[') depth++
        else if (input[j] === ']') depth--
        j++
      }
      if (depth === 0 && input[j] === '(') {
        const label = input.slice(labelStart, j - 1)
        let k = j + 1
        let parenDepth = 1
        while (k < input.length && parenDepth > 0) {
          if (input[k] === '\\' && k + 1 < input.length) { k += 2; continue }
          if (input[k] === '(') parenDepth++
          else if (input[k] === ')') parenDepth--
          k++
        }
        if (parenDepth === 0) {
          out += label
          i = k
          continue
        }
      }
    }
    out += input[i]
    i++
  }
  return out
}

/** Strip bare http(s) URLs while keeping trailing sentence punctuation outside balanced URL parentheses. */
function stripBareUrls(input: string): string {
  return input.replace(/https?:\/\/[^\s<>]+/gi, (match) => {
    let url = match
    let suffix = ''
    while (url.length > 0) {
      const last = url[url.length - 1]
      if (/[.,!?;:]/.test(last)) {
        suffix = last + suffix
        url = url.slice(0, -1)
        continue
      }
      if (last === ')' || last === ']' || last === '}') {
        const openChar = last === ')' ? '(' : last === ']' ? '[' : '{'
        const opens = url.split(openChar).length - 1
        const closes = url.split(last).length - 1
        if (closes > opens) {
          suffix = last + suffix
          url = url.slice(0, -1)
          continue
        }
      }
      break
    }
    return suffix
  })
}

/** Convert a markdown coordinator reply into plain text fit to read aloud. */
export function markdownToSpeechText(markdown: string): string {
  if (!markdown) return ''
  let text = markdown.replace(/\r\n?/g, '\n')

  // 1. Replace fenced code blocks with a protected sentinel.
  text = replaceFencedCodeBlocks(text)

  // 2. Strip HTML comments and reference-style link definitions.
  text = text.replace(/<!--[\s\S]*?-->/g, '')
  text = text.replace(/^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S.*$/gm, '')

  // 3. Strip markdown links, images, reference links, wiki-links, autolinks, and bare URLs.
  text = stripInlineLinksAndImages(text)
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
  text = text.replace(/\[\[[^\]\n|]+\|([^\]\n]+)\]\]/g, '$1')
  text = text.replace(/\[\[([^\]\n]+)\]\]/g, '$1')
  text = text.replace(/<(?:https?:\/\/|mailto:)[^>]+>/gi, '')
  text = stripBareUrls(text)

  // 4. Strip inline code backticks, keeping the readable text inside.
  text = text.replace(/(`+)([^`\n]+?)\1/g, (_m, _ticks, inner: string) => inner.trim())

  // 5. Strip HTML tags (<br> becomes a line break).
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, '')

  // 6. Line-level block syntax: headings, blockquotes, horizontal rules, tables, lists.
  const rawLines = text.split('\n')
  const cleanedLines: string[] = []
  for (let idx = 0; idx < rawLines.length; idx++) {
    let line = rawLines[idx]
    if (line.trim() === CODE_BLOCK_SENTINEL) {
      cleanedLines.push(CODE_BLOCK_SENTINEL)
      continue
    }
    // Setext heading underline (=== or --- directly under a text line) or horizontal rule.
    if (/^[ \t]{0,3}(?:={3,}|-{3,})[ \t]*$/.test(line) || /^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/.test(line)) {
      cleanedLines.push('')
      continue
    }
    // Strip blockquote prefixes.
    line = line.replace(/^(?:\s*>\s?)+/, '')
    // Strip ATX headings.
    line = line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/\s+#+\s*$/, '')
    // Skip markdown table divider rows.
    if (/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)) {
      continue
    }
    // Turn markdown table rows into comma-separated cells.
    if (/^\s*\|.+\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean)
      line = cells.join(', ')
    }
    // Strip task-list checkboxes, unordered bullets, and ordered list numbers.
    line = line.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, '')
    line = line.replace(/^\s*[-*+]\s+/, '')
    line = line.replace(/^\s*\d+[.)]\s+/, '')
    cleanedLines.push(line)
  }
  text = cleanedLines.join('\n')

  // 7. Strip emphasis and strikethrough (two passes for nested bold+italic).
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/~~([^~\n]+)~~/g, '$1')
    text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1')
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1')
    text = text.replace(/\*([^*\n]+)\*/g, '$1')
    text = text.replace(/(?<![\p{L}\p{N}_])___([^_\n]+)___(?![\p{L}\p{N}_])/gu, '$1')
    text = text.replace(/(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, '$1')
    text = text.replace(/(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, '$1')
  }

  // 8. Unescape markdown backslash escapes.
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')

  // 9. Remove empty parentheses/brackets left behind by stripped URLs (without touching `fn()`).
  text = text.replace(/(^|\s)\(\s*\)/g, '$1')
  text = text.replace(/(^|\s)\[\s*\]/g, '$1')

  // 10. Clean up whitespace and restore code block placeholders.
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s+([.,!?;:])/g, '$1').replace(/,\s*,+/g, ',').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replaceAll(CODE_BLOCK_SENTINEL, CODE_BLOCK_SPOKEN)
    .trim()

  return text
}
