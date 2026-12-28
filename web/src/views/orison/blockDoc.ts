// A note as the lines a person sees: a title, paragraphs, checklist items, bullets, headings. The note itself stays
// Markdown, byte for byte; this only reads it into lines that can each be shown and typed into as what they are,
// and writes them back. Pure (no DOM), so the page and its tests share it.
//
// The one promise: write(read(text)) === text for any text. Whatever this does not understand as a single line
// (code, tables, pictures, rules) is kept whole as a `raw` block and shown as the page would show it.

export type BlockKind = 'p' | 'h' | 'task' | 'li' | 'ol' | 'quote' | 'raw'
export interface Block {
  id: string
  kind: BlockKind
  /** the empty lines above it, exactly as written */
  blank: string[]
  /** what stands before the words on its line: "- [ ] ", "## ", "  1. ", "> " … */
  pre: string
  /** the words; for `raw`, every line of the block joined by newlines */
  text: string
}
export interface Doc { blocks: Block[]; /** empty lines after the last block */ tail: string[] }

let seq = 0
export const newId = () => `b${++seq}`

const FENCE = /^\s*(```|~~~)/
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const TABLE = /^\s*\|/
const HTML = /^\s*<[a-zA-Z!/]/
const ALONE = /^\s*!?\[[^\]]*\]\((?:[^)\s]+)\)\s*$/ // a picture, or a link, standing on a line by itself
const FILE = /\]\(\/api\/notes\/files\//
const TASK = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\])(?:\s+(.*)|\s*)$/
const LI = /^(\s*[-*+]\s+)(.*)$/
const OL = /^(\s*\d{1,9}[.)]\s+)(.*)$/
const H = /^(#{1,6}\s+)(.*)$/
const QUOTE = /^(\s*>\s?)(.*)$/

/** What one line is. A line this cannot hold as a single typed-in line comes back as `raw`. */
export function readLine(line: string): Pick<Block, 'kind' | 'pre' | 'text'> {
  if (RULE.test(line) || TABLE.test(line) || HTML.test(line) || FENCE.test(line)) return { kind: 'raw', pre: '', text: line }
  if (ALONE.test(line) && (line.trimStart().startsWith('!') || FILE.test(line))) return { kind: 'raw', pre: '', text: line }
  let m = TASK.exec(line)
  if (m) { const text = m[2] ?? ''; return { kind: 'task', pre: line.slice(0, line.length - text.length), text } }
  if ((m = LI.exec(line))) return { kind: 'li', pre: m[1], text: m[2] }
  if ((m = OL.exec(line))) return { kind: 'ol', pre: m[1], text: m[2] }
  if ((m = H.exec(line))) return { kind: 'h', pre: m[1], text: m[2] }
  if ((m = QUOTE.exec(line))) return { kind: 'quote', pre: m[1], text: m[2] }
  return { kind: 'p', pre: '', text: line }
}

export function read(src: string): Doc {
  const lines = src.split('\n')
  const blocks: Block[] = []
  let blank: string[] = []
  const push = (b: Pick<Block, 'kind' | 'pre' | 'text'>) => { blocks.push({ id: newId(), blank, ...b }); blank = [] }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) { blank.push(line); continue }
    const f = FENCE.exec(line)
    if (f) {
      // A fence runs to the line that closes it, or to the end of the note.
      let j = i + 1
      while (j < lines.length && !(lines[j].trim().startsWith(f[1]) && lines[j].trim().replace(/^[`~]+/, '') === '')) j++
      push({ kind: 'raw', pre: '', text: lines.slice(i, Math.min(j + 1, lines.length)).join('\n') })
      i = Math.min(j, lines.length - 1)
      continue
    }
    const b = readLine(line)
    const last = blocks[blocks.length - 1]
    // Lines of one table (or one run of HTML) stay together.
    if (b.kind === 'raw' && last?.kind === 'raw' && !blank.length && (TABLE.test(line) || HTML.test(line)) && !FENCE.test(last.text)) { last.text += '\n' + line; continue }
    push(b)
  }
  return { blocks, tail: blank }
}

/** A paragraph with nothing in it is only a place for the cursor: it is not written, and neither is the gap above it. */
const written = (b: Block) => !(b.kind === 'p' && !b.pre && !b.text)

export function write(doc: Doc): string {
  const lines: string[] = []
  for (const b of doc.blocks) { if (!written(b)) continue; lines.push(...b.blank, ...(b.kind === 'raw' ? b.text.split('\n') : [b.pre + b.text])) }
  lines.push(...doc.tail)
  return lines.join('\n')
}

export const indentOf = (b: Block) => /^\s*/.exec(b.pre)![0]
export const isDone = (b: Block) => b.kind === 'task' && /\[[xX]\]\s*$/.test(b.pre)
export const levelOf = (b: Block) => (b.kind === 'h' ? b.pre.trim().length : 0)
export const isList = (k: BlockKind) => k === 'task' || k === 'li' || k === 'ol'

/** The same block as another kind of line, keeping its words and how far in it stands. */
export function turn(b: Block, kind: BlockKind, n = 1): Block {
  const ind = kind === 'h' || kind === 'p' ? '' : indentOf(b)
  const pre = kind === 'task' ? `${ind}- [ ] ` : kind === 'li' ? `${ind}- ` : kind === 'ol' ? `${ind}${n}. ` : kind === 'h' ? '## ' : kind === 'quote' ? '> ' : ''
  return { ...b, kind, pre }
}
export function check(b: Block, done: boolean): Block {
  return b.kind === 'task' ? { ...b, pre: b.pre.replace(/\[[ xX]\](\s*)$/, `[${done ? 'x' : ' '}]$1`) } : b
}
/** One step further in, or back out. Only lines of a list move. */
export function shift(b: Block, by: 1 | -1): Block {
  if (!isList(b.kind)) return b
  const ind = indentOf(b)
  const next = by > 0 ? ind + '  ' : ind.replace(/^( {1,2}|\t)/, '')
  return { ...b, pre: next + b.pre.slice(ind.length) }
}
/** The line that follows `b` when Enter is pressed in it: the next item of the same list, or a new paragraph. */
export function after(b: Block, text = ''): Block {
  const base = { id: newId(), blank: [] as string[], text }
  if (b.kind === 'task') return { ...base, kind: 'task', pre: check(b, false).pre }
  if (b.kind === 'li' || b.kind === 'quote') return { ...base, kind: b.kind, pre: b.pre }
  if (b.kind === 'ol') { const m = /^(\s*)(\d+)([.)]\s+)$/.exec(b.pre); return { ...base, kind: 'ol', pre: m ? `${m[1]}${Number(m[2]) + 1}${m[3]}` : b.pre } }
  return { ...base, kind: 'p', pre: '', blank: [''] }
}

/** Every checklist box unticked, for a list that is used again and again. */
export const uncheckAll = (src: string) => write({ ...read(src), blocks: read(src).blocks.map((b) => check(b, false)) })
/** The ticked lines taken out. */
export function dropDone(src: string): string {
  const d = read(src)
  const keep: Block[] = []
  let carry: string[] | null = null
  for (const b of d.blocks) {
    if (isDone(b)) { if (!carry) carry = b.blank; continue }
    keep.push(carry && !b.blank.length ? { ...b, blank: carry } : b); carry = null
  }
  return write({ blocks: keep, tail: d.tail })
}
export function countTasks(src: string): { done: number; all: number } {
  let done = 0, all = 0
  for (const b of read(src).blocks) if (b.kind === 'task') { all++; if (isDone(b)) done++ }
  return { done, all }
}
