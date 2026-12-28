// A project's to-do list: `.project/TODO.md`, plain markdown a person or an agent may edit by hand.
// The file is held as its lines. An operation changes only the line it is about; everything else stays where it was.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { Todo, TodoView } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { writeFileAtomic } from './paths.ts'

export interface TodoInput {
  text?: unknown
  list?: unknown
  top?: unknown
}

export interface TodoPatch {
  text?: unknown
  done?: unknown
  list?: unknown
  /** place it before this item; null puts it at the end of its list */
  before?: unknown
}

const STANDING = ['Now', 'Next', 'Someday']
const SKELETON = '# To do\n\n## Now\n\n## Next\n\n## Someday\n'
const HEADING_RE = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/
const ITEM_RE = /^([ \t]*[-*+][ \t]+\[)([ xX])(\][ \t]+)(.*\S)[ \t]*$/
const ERRAND_RE = /[ \t]+\^(er[a-z]*_[A-Za-z0-9_-]+)$/
const FENCE_RE = /^[ \t]*(```|~~~)/
const MAX_TEXT = 2000
const MAX_AT_ONCE = 200

interface Doc {
  lines: string[]
  eol: string
}

interface Item extends Todo {
  line: number
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const listName = (raw: string) => STANDING.find((s) => same(s, raw)) ?? raw

function parseDoc(raw: string): Doc {
  return { lines: raw.split(/\r?\n/), eol: raw.includes('\r\n') ? '\r\n' : '\n' }
}

/** Items and headings, by line. Items above the first `##` heading count as Next. Fenced blocks are not read. */
function scan(doc: Doc): { items: Item[]; headings: { name: string; line: number }[] } {
  const items: Item[] = []
  const headings: { name: string; line: number }[] = []
  const seen = new Map<string, number>()
  let list = 'Next'
  let fence = ''
  doc.lines.forEach((line, i) => {
    const f = FENCE_RE.exec(line)?.[1]
    if (fence) {
      if (f === fence) fence = ''
      return
    }
    // a fence nobody closed hides nothing
    if (f && doc.lines.slice(i + 1).some((l) => FENCE_RE.exec(l)?.[1] === f)) {
      fence = f
      return
    }
    const h = HEADING_RE.exec(line)
    if (h) {
      const name = listName(h[1].trim())
      list = headings.find((x) => same(x.name, name))?.name ?? name
      headings.push({ name: list, line: i })
      return
    }
    const m = ITEM_RE.exec(line)
    if (!m) return
    const errand = ERRAND_RE.exec(m[4])?.[1]
    const text = m[4].replace(ERRAND_RE, '').trim()
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 8)
    const n = (seen.get(hash) ?? 0) + 1
    seen.set(hash, n)
    items.push({
      id: n === 1 ? hash : `${hash}-${n}`,
      text,
      done: m[2] !== ' ',
      list,
      ...(errand ? { errand } : {}),
      line: i,
    })
  })
  return { items, headings }
}

function viewOf(doc: Doc): TodoView {
  const { items, headings } = scan(doc)
  const names = [...STANDING]
  for (const n of [...headings.map((h) => h.name), ...items.map((i) => i.list)]) {
    if (!names.some((x) => same(x, n))) names.push(n)
  }
  return {
    lists: names.map((name) => ({
      name,
      items: items.filter((i) => same(i.list, name)).map(({ line: _line, ...todo }) => todo),
    })),
    open: items.filter((i) => !i.done).length,
    done: items.filter((i) => i.done).length,
  }
}

function load(file: string): Doc {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : ''
  return parseDoc(raw.trim() ? raw : SKELETON)
}

function save(file: string, doc: Doc): TodoView {
  let out = doc.lines.join(doc.eol)
  if (!out.endsWith(doc.eol)) out += doc.eol
  writeFileAtomic(file, out)
  return viewOf(doc)
}

export function todoView(raw: string): TodoView {
  return viewOf(parseDoc(raw))
}

export function readTodoFile(file: string): TodoView {
  return todoView(existsSync(file) ? readFileSync(file, 'utf8') : '')
}

/** What the project's track says about the list. */
export function summarizeTodos(raw: string): { open: number; now: number; next?: string } {
  const view = todoView(raw)
  const now = view.lists[0].items.filter((i) => !i.done)
  return { open: view.open, now: now.length, ...(now.length ? { next: now[0].text } : {}) }
}

function find(doc: Doc, id: string): Item {
  const item = scan(doc).items.find((i) => i.id === id)
  if (!item) throw new ToolError('That line is not on the to-do list any more. Load the list again.', 404)
  return item
}

function cleanList(value: unknown): string {
  if (typeof value !== 'string') throw new ToolError('list must be the name of a list', 400)
  const name = value.replace(/\s+/g, ' ').replace(/^[# ]+|[# ]+$/g, '').slice(0, 60)
  if (!name) throw new ToolError('list must be the name of a list', 400)
  return listName(name)
}

/** One item's words from a line someone typed or pasted: no bullet, box or errand mark. */
function cleanLine(line: string): string {
  return line
    .replace(/^\s*(?:[-*+]\s+)?(?:\[[ xX]?\]\s*)?/, '')
    .replace(/^[-*+]$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(ERRAND_RE, '')
    .slice(0, MAX_TEXT)
    .trim()
}

const isBlank = (line: string | undefined) => line === undefined || !line.trim()

/** Where the lines of a list go when there is no item to put them beside. Makes the heading if it is missing. */
function endOfSection(doc: Doc, list: string): number {
  const { headings } = scan(doc)
  let at = headings.findIndex((h) => same(h.name, list))
  if (at === -1) {
    const rank = (n: string) => {
      const r = STANDING.findIndex((s) => same(s, n))
      return r === -1 ? STANDING.length : r
    }
    // before the next standing list; failing that, before the person's own lists that follow the standing ones
    const lastStanding = headings.reduce((n, h, i) => (rank(h.name) < STANDING.length ? i : n), -1)
    const later = rank(list) === STANDING.length
      ? undefined
      : headings.find((h) => rank(h.name) > rank(list) && rank(h.name) < STANDING.length) ?? headings[lastStanding + 1]
    let line = later ? later.line : doc.lines.length
    if (!later) while (line > 0 && isBlank(doc.lines[line - 1])) line--
    const block = [`## ${list}`]
    if (line > 0 && !isBlank(doc.lines[line - 1])) block.unshift('')
    if (later) block.push('')
    doc.lines.splice(line, 0, ...block)
    return line + block.lastIndexOf(`## ${list}`) + 1
  }
  const start = headings[at].line
  let end = headings[at + 1]?.line ?? doc.lines.length
  while (end - 1 > start && isBlank(doc.lines[end - 1])) end--
  return end
}

/** Put item lines into a list: at its top, or after its last item (and what is indented under that). */
function insert(doc: Doc, list: string, block: string[], top: boolean): void {
  const mine = scan(doc).items.filter((i) => same(i.list, list))
  if (mine.length) {
    if (top) {
      doc.lines.splice(mine[0].line, 0, ...block)
      return
    }
    let at = mine[mine.length - 1].line + 1
    while (at < doc.lines.length && /^[ \t]+\S/.test(doc.lines[at])) at++
    doc.lines.splice(at, 0, ...block)
    return
  }
  let at = endOfSection(doc, list)
  const lines = [...block]
  // one empty line between a heading and its items, and between the items and what follows
  if (/^##?[ \t]/.test(doc.lines[at - 1] ?? '')) {
    if (doc.lines[at] === '') at++
    else lines.unshift('')
  }
  if (at < doc.lines.length && !isBlank(doc.lines[at])) lines.push('')
  doc.lines.splice(at, 0, ...lines)
}

export function addTodos(file: string, input: TodoInput): { view: TodoView; texts: string[]; list: string } {
  if (typeof input.text !== 'string') throw new ToolError('Write what is to be done.', 400)
  const texts = input.text.split(/\r?\n/).map(cleanLine).filter(Boolean)
  if (!texts.length) throw new ToolError('Write what is to be done.', 400)
  if (texts.length > MAX_AT_ONCE) throw new ToolError(`Add at most ${MAX_AT_ONCE} lines at a time.`, 400)
  const wanted = input.list === undefined || input.list === null || input.list === '' ? 'Next' : cleanList(input.list)
  const doc = load(file)
  const list = scan(doc).headings.find((h) => same(h.name, wanted))?.name ?? wanted
  insert(doc, list, texts.map((t) => `- [ ] ${t}`), input.top === true)
  return { view: save(file, doc), texts, list }
}

export interface TodoChange {
  view: TodoView
  text: string
  /** `done`, `undone`, `moved` or `changed`; absent when nothing did */
  kind?: 'done' | 'undone' | 'moved' | 'changed'
  list: string
}

export function updateTodo(file: string, id: string, patch: TodoPatch): TodoChange {
  const doc = load(file)
  const item = find(doc, id)
  const m = ITEM_RE.exec(doc.lines[item.line])!

  let text = item.text
  if (patch.text !== undefined) {
    text = typeof patch.text === 'string' ? cleanLine(patch.text.replace(/\r?\n/g, ' ')) : ''
    if (!text) throw new ToolError('A line needs some words. To drop it, remove it.', 400)
  }
  if (patch.done !== undefined && typeof patch.done !== 'boolean') throw new ToolError('done must be true or false', 400)
  const done = typeof patch.done === 'boolean' ? patch.done : item.done
  const box = done === item.done ? m[2] : done ? 'x' : ' '
  const line = `${m[1]}${box}${m[3]}${text}${item.errand ? ` ^${item.errand}` : ''}`
  const changedLine = text !== item.text || done !== item.done
  if (changedLine) doc.lines[item.line] = line

  const wanted = patch.list === undefined || patch.list === null || patch.list === '' ? undefined : cleanList(patch.list)
  let list = item.list
  let moved = false
  const before = patch.before
  if (before !== undefined && before !== null && typeof before !== 'string') {
    throw new ToolError('before must be the id of a line, or null for the end', 400)
  }
  if (typeof before === 'string') {
    // ids are read before the line's words change, so `before` is found in the file as it was
    const original = load(file)
    const target = scan(original).items.find((i) => i.id === before)
    if (!target) throw new ToolError('The line to put it before is not on the to-do list any more. Load the list again.', 404)
    if (target.line !== item.line) {
      const [own] = doc.lines.splice(item.line, 1)
      doc.lines.splice(target.line > item.line ? target.line - 1 : target.line, 0, own)
      list = target.list
      moved = true
    }
  } else if (before === null || (wanted && !same(wanted, item.list))) {
    const [own] = doc.lines.splice(item.line, 1)
    const to = wanted ?? item.list
    list = scan(doc).headings.find((h) => same(h.name, to))?.name ?? to
    insert(doc, list, [own], false)
    moved = true
  }

  if (!changedLine && !moved) return { view: viewOf(doc), text, list }
  const kind = done !== item.done ? (done ? 'done' : 'undone') : text !== item.text ? 'changed' : 'moved'
  return { view: save(file, doc), text, list, kind }
}

export function removeTodo(file: string, id: string): { view: TodoView; text: string } {
  const doc = load(file)
  const item = find(doc, id)
  doc.lines.splice(item.line, 1)
  return { view: save(file, doc), text: item.text }
}

export function clearTodos(file: string): { view: TodoView; texts: string[] } {
  const doc = load(file)
  const ticked = scan(doc).items.filter((i) => i.done)
  if (!ticked.length) return { view: viewOf(doc), texts: [] }
  for (const item of [...ticked].reverse()) doc.lines.splice(item.line, 1)
  return { view: save(file, doc), texts: ticked.map((i) => i.text) }
}

export function setTodoErrand(file: string, id: string, errand: string): { view: TodoView; text: string } {
  const doc = load(file)
  const item = find(doc, id)
  doc.lines[item.line] = `${doc.lines[item.line].trimEnd().replace(ERRAND_RE, '')} ^${errand}`
  return { view: save(file, doc), text: item.text }
}

/** Tick the open lines that name this errand. Returns their words. */
export function tickErrand(file: string, errand: string): string[] {
  if (!existsSync(file)) return []
  const doc = load(file)
  const open = scan(doc).items.filter((i) => i.errand === errand && !i.done)
  for (const item of open) doc.lines[item.line] = doc.lines[item.line].replace(ITEM_RE, '$1x$3$4')
  if (open.length) save(file, doc)
  return open.map((i) => i.text)
}
