// The words a person would read on a page, for search, snippets and cheap reading by a model.

/** Visible text of an HTML document: scripts, styles and markup gone, whitespace folded. */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/tr|\/div|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** The passage around the first match of every word of `q`, or undefined when a word is missing. */
export function snippetOf(text: string, q: string, width = 140): string | undefined {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return undefined
  const low = text.toLowerCase()
  if (!words.every((w) => low.includes(w))) return undefined
  const at = low.indexOf(words[0])
  const from = Math.max(0, at - Math.floor(width / 3))
  const piece = text.slice(from, from + width).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${piece}${from + width < text.length ? '…' : ''}`
}
