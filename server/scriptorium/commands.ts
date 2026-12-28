// Commands lifted from the books on a system's shelf: every fenced shell block is one command.
import { DANGER_RE } from './manifest.ts'

export const SHELL_LANGS = new Set(['sh', 'bash', 'shell', 'zsh', 'console', 'powershell', 'ps1', 'cmd', 'bat'])

export interface LiftedCommand { label: string; run: string; lang: string; section?: string; danger: boolean }

const plain = (s: string) => s
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[`*_~]+/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
  .replace(/^>\s*/, '')
  .replace(/\s+/g, ' ')
  .trim()

/** The last sentence of a line that ends in a colon, without the colon. */
function leadIn(line: string): string | undefined {
  const t = plain(line)
  if (!t.endsWith(':')) return undefined
  const sentences = t.slice(0, -1).split(/(?<=[.!?])\s+/)
  const last = sentences[sentences.length - 1]?.trim()
  return last || undefined
}

export function liftCommands(body: string, title?: string): LiftedCommand[] {
  const out: LiftedCommand[] = []
  const lines = body.split(/\r?\n/)
  const headings: { level: number; text: string }[] = []
  let lastText: string | undefined // the last paragraph of prose before a block, cleared by a heading or a block
  let gap = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)?.*$/.exec(line)
    if (fence) {
      const marker = fence[2]
      const lang = (fence[3] ?? '').toLowerCase().replace(/^\{\.?|\}$/g, '')
      const content: string[] = []
      let j = i + 1
      for (; j < lines.length; j++) {
        const close = new RegExp(`^\\s*${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`)
        if (close.test(lines[j])) break
        content.push(fence[1].length ? lines[j].replace(new RegExp(`^ {0,${fence[1].length}}`), '') : lines[j])
      }
      i = j
      if (SHELL_LANGS.has(lang)) {
        const run = content.map((l) => l.replace(/^(\s*)\$ /, '$1')).join('\n').replace(/^\s*\n|\n\s*$/g, '').trim()
        if (run) {
          const section = headings.map((h) => h.text).join(' > ') || undefined
          const label = (lastText && leadIn(lastText)) || headings[headings.length - 1]?.text || title || run.split('\n')[0].slice(0, 80)
          out.push({ label: label.slice(0, 200), run: run.slice(0, 4000), lang, ...(section ? { section } : {}), danger: DANGER_RE.test(run) })
        }
      }
      lastText = undefined
      continue
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      const level = h[1].length
      while (headings.length && headings[headings.length - 1].level >= level) headings.pop()
      headings.push({ level, text: plain(h[2]) })
      lastText = undefined
      continue
    }
    if (!line.trim()) { gap = true; continue }
    lastText = gap || lastText === undefined ? line : `${lastText} ${line}`
    gap = false
  }
  return out
}
