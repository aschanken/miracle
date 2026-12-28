// What the model is shown of one part, inside a budget of characters: which files there are, what the repository says
// is missing in it, what its tests call themselves, an outline of its most telling files, and then code until the
// budget is used. A comment says what was meant; only the code says what is there.
import type { CodeFacts, MapArea } from '../../shared/types.ts'
import { areaFiles, inArea } from './areas.ts'
import { hide, refuse, sentence } from './clean.ts'
import type { Claim, Evidence, Said } from './evidence.ts'
import type { SourceFile } from './facts.ts'
import { readBlobs } from './git.ts'
import { isTestFile, MARKUP } from './languages.ts'
import { outline } from './outline.ts'

const breathe = () => new Promise<void>((r) => { setImmediate(r) })
export const stemOf = (p: string) => p.split('/').pop()!.replace(/\..*$/, '')
const DOOR = /^(index|main|app|server|cli|mod|lib|routes?|router|api|store|schema|models?|views?|__init__|manage|handlers?|service|commands?|register|page|layout)$/i
/** How much a file tells about its part: doors into it, what keeps changing, and size. */
export function telling(f: SourceFile, changes = 0): number {
  return (DOOR.test(stemOf(f.path)) ? 3 : 0) + Math.min(3, changes / 4) + Math.log2(Math.max(2, f.lines)) / 2 - (MARKUP.has(f.language) ? 5 : 0) - (/(^|\/)(types?|constants?)\.[jt]s$/.test(f.path) ? 1 : 0)
}
/** Share `budget` between texts: the short ones whole, what they leave going to the long ones in order. */
export function shares(lengths: number[], budget: number): number[] {
  const out = lengths.map(() => 0)
  let left = budget
  let open = lengths.map((_, i) => i)
  while (open.length && left > 0) {
    const each = Math.floor(left / open.length)
    const fits = open.filter((i) => lengths[i] <= each)
    if (!fits.length) { open.forEach((i, k) => { const w = Math.floor(each * (k < open.length / 2 ? 1.25 : 0.75)); out[i] = Math.min(lengths[i], w) }); break }
    for (const i of fits) { out[i] = lengths[i]; left -= lengths[i] }
    open = open.filter((i) => !fits.includes(i))
  }
  return out
}
/** Files by folder, one line a folder: `server/ladder/  store.ts 1,872 · index.ts 700`. */
export function fileList(files: SourceFile[], max: number): string {
  const by = new Map<string, SourceFile[]>()
  for (const f of files) { const d = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : './'; by.set(d, [...(by.get(d) ?? []), f]) }
  const lines: string[] = []
  let used = 0, shown = 0
  for (const [d, list] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...list].sort((a, b) => b.lines - a.lines)
    const n = Math.max(4, Math.min(sorted.length, 24))
    const line = `${d}  ${sorted.slice(0, n).map((f) => `${f.path.split('/').pop()} ${f.lines}`).join(' · ')}${sorted.length > n ? ` · and ${sorted.length - n} more` : ''}`
    if (used + line.length > max) { lines.push(`(${files.length - shown} more files in ${by.size - lines.length} folders)`); break }
    lines.push(line); used += line.length + 1; shown += list.length
  }
  return lines.join('\n')
}

// ── tests ────────────────────────────────────────────────────────────────
export interface TestSaid { path: string; titles: string[]; names: string }
/** What the tests call themselves: often the plainest list of what a part is meant to do. */
export async function readTests(root: string, sources: SourceFile[]): Promise<TestSaid[]> {
  const files = sources.filter((s) => isTestFile(s.path) && !refuse(s.path)).slice(0, 400)
  const out: TestSaid[] = []
  await readBlobs(root, files.map((f) => f.sha), (i, b) => {
    const t = b.toString('utf8')
    const titles = [...t.matchAll(/\b(?:it|test|describe)(?:\.\w+)?\(\s*(['"`])((?:\\.|(?!\1)[^\\\n]){6,160})\1/g)].map((m) => m[2].replace(/\\(['"`])/g, '$1'))
    for (const m of t.matchAll(/^\s*(?:async\s+)?def test_(\w+)|^func Test(\w+)|fn (?:test_)?(\w+)\(\)\s*\{/gm)) { const n = m[1] ?? m[2] ?? m[3]; if (n) titles.push(n.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()) }
    out.push({ path: files[i].path, titles, names: [...t.matchAll(/(?:from|import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g)].map((m) => m[1].replace(/^(\.\.?\/)+/, '')).join(' ') })
  })
  return out
}
function testsFor(a: Pick<MapArea, 'paths'>, files: SourceFile[], tests: TestSaid[], max: number): string {
  const names = a.paths.map((p) => p.replace(/\/\*$/, '')).filter((p) => p && p !== '*')
  const last = new Set(names.map((p) => p.split('/').pop()!.toLowerCase()).filter((s) => s.length > 3 && !/^(src|views|server|components|pages)$/.test(s)))
  const stems = new Set(files.map((f) => stemOf(f.path).toLowerCase()).filter((s) => s.length > 3 && !DOOR.test(s)))
  const mine = tests.filter((t) => stems.has(stemOf(t.path).toLowerCase().replace(/^test_|_test$/g, '')) || a.paths.some((p) => t.path.startsWith(`${p.replace(/\/\*$/, '')}/`)) || names.some((p) => p.includes('/') && t.names.includes(`${p}/`)) || [...last].some((l) => new RegExp(`(^|[-_./])${l.replace(/[^\w-]/g, '.')}([-_./]|$)`).test(t.path.toLowerCase())))
  let out = ''
  const room = Math.max(1, Math.min(10, Math.floor(180 / Math.max(6, mine.length))))
  for (const t of mine) { const l = `${t.path.split('/').pop()}: ${t.titles.slice(0, room).map((x) => sentence(x, 90)).join('; ')}\n`; if (t.titles.length && out.length + l.length <= max) out += l }
  return out.trimEnd()
}

// ── what is not there ────────────────────────────────────────────────────
const words = (s: string) => s.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? []
/** The claims of documents that speak of these files or folders, by name. */
export function claimsFor(claims: Claim[], a: Pick<MapArea, 'paths'>, files: string[]): Claim[] {
  const stems = new Set([...files.map((f) => stemOf(f).toLowerCase()), ...a.paths.map((p) => p.replace(/\/\*$/, '').split('/').pop()!.replace(/\..*$/, '').toLowerCase())].filter((s) => s.length > 3 && !DOOR.test(s) && !/^(types?|utils?|helpers?|common|shared|constants?|components|core|files|test|tests|plugins|scripts)$/.test(s)))
  return claims.filter((c) => files.some((f) => c.text.includes(f)) || words(c.text).some((w) => stems.has(w) || (w.endsWith('s') && stems.has(w.slice(0, -1)))))
}
/** Everything the repository says is missing in one part, as lines with their place. */
export function missingLines(e: Evidence, a: Pick<MapArea, 'paths'>, files: string[], max: number): string {
  const mine = new Set(files)
  const out: string[] = []
  let left = max
  const add = (l: string) => { if (l.length + 1 <= left) { out.push(l); left -= l.length + 1 } }
  const say = (s: Said) => add(`${s.path}:${s.line} “${s.text}”${s.in ? ` in: ${s.in}` : ''}`)
  const said = e.said.filter((s) => mine.has(s.path))
  // What a page asks and never gets stands in another part, so it is told first.
  for (const r of e.refusals) for (const c of r.callers.filter((x) => mine.has(x.path)).slice(0, 2)) add(`${c.path}:${c.line} sends ${r.method} ${r.path}, and ${r.file}:${r.line} always refuses it${r.text ? `: “${r.text}”` : ''}`)
  for (const s of said.filter((x) => x.firm)) say(s)
  const unused = e.unused.filter((f) => mine.has(f))
  if (unused.length) add(`No other file uses: ${unused.slice(0, 8).join(', ')}${unused.length > 8 ? ` and ${unused.length - 8} more` : ''}`)
  const idle = e.idle.filter((x) => mine.has(x.path))
  if (idle.length) add(`Nothing outside tests calls: ${idle.slice(0, 8).map((x) => `${x.name} (${x.path}:${x.line})`).join(', ')}`)
  for (const s of said.filter((x) => !x.firm)) say(s)
  for (const c of claimsFor(e.claims, a, files).slice(0, 6)) add(`${c.path}, under “${c.under}” (it may be old): ${c.text}`)
  return hide(out.join('\n')).text
}

// ── code ─────────────────────────────────────────────────────────────────
/** A stretch of a file, by line, and the line of the thing it lies in when it is a piece of something larger. */
export interface Block { from: number; to: number; in?: number; score: number }
const indentOf = (l: string) => { let n = 0; for (const c of l) { if (c === ' ') n++; else if (c === '\t') n += 4; else break } return n }
/** A line that goes on with what stands above it: the end of a signature, a bracket, another arm of an if or a try. */
const CLOSES = /^\s*(?:[)\]}]|>\s*[({]|>\s*$|(?:end|else|elif|except|finally|catch|then|do)\b|\{\s*$)/
const LEADS = /^\s*(?:\/\/|\/\*|\*|#(?!include|define|if|endif)|--|@\w|"""|''')/
/** `tall`: the most characters one stretch may take. */
interface Sheet { lines: string[]; inside: boolean[]; tall: number }
const LONG = 60, WIDE = 200, WORDS = 3
/** Which lines lie inside a long string or comment that began on a line above: words about the code, not code. */
function wordy(lines: string[]): boolean[] {
  const out: boolean[] = new Array(lines.length).fill(false)
  let end = ''
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (end) { out[i] = true; if (l.includes(end)) end = ''; continue }
    if (l.length > 2000) continue
    const at = /^\s*\/\*/.exec(l) ?? /^[^#'"]{0,160}?[rbuf]{0,2}("""|''')/.exec(l)
    if (at) { const mark = at[1] ?? '*/'; if (!l.slice(at.index + at[0].length).includes(mark)) end = mark }
  }
  // Left open to the end of the file: it was not one after all.
  if (end) for (let i = lines.length - 1; i >= 0 && out[i]; i--) out[i] = false
  return out
}
/** How many characters of code stand in these lines. */
function heft({ lines, inside, tall }: Sheet, from: number, to: number): number { let n = 0; for (let i = from; i <= to && n <= tall; i++) if (!inside[i]) n += Math.min(WIDE, lines[i].trim().length + 1); return n }
/** Cut a file into its functions and statements by indentation; what is long is cut again inside, a few levels down. */
function blocks(sheet: Sheet, from: number, to: number, depth: number, in_?: number): Omit<Block, 'score'>[] {
  const { lines, inside } = sheet
  let level = Infinity
  for (let i = from; i <= to; i++) if (lines[i].trim() && !inside[i] && !CLOSES.test(lines[i])) level = Math.min(level, indentOf(lines[i]))
  if (level === Infinity) return []
  const starts: number[] = []
  let led = false
  for (let i = from; i <= to; i++) {
    const l = lines[i]
    if (!l.trim() || inside[i] || indentOf(l) > level || CLOSES.test(l)) continue
    // A comment or a decorator belongs to what follows it.
    const lead = LEADS.test(l)
    if (!led) starts.push(i)
    led = lead
  }
  const out: Omit<Block, 'score'>[] = []
  starts.forEach((s, k) => {
    let e = (starts[k + 1] ?? to + 1) - 1
    while (e > s && !lines[e].trim()) e--
    // What can be shown whole stays whole: half a function says less than all of it.
    if (depth > 0 && heft(sheet, s, e) > sheet.tall) {
      let head = s
      while (head < e && (inside[head] || LEADS.test(lines[head]))) head++
      const inner = blocks(sheet, head + 1, e, depth - 1, head)
      if (inner.length > 1) { const { in: _in, ...first } = inner[0]; out.push({ ...first, from: s, ...(in_ !== undefined ? { in: in_ } : {}) }, ...inner.slice(1)); return }
    }
    // Short neighbours are kept together: a line by itself tells little.
    const last = out[out.length - 1]
    if (last && last.to - last.from < 12 && e - s < 12 && e - last.from < 30 && s - last.to <= 3) last.to = e
    else out.push({ from: s, to: e, ...(in_ !== undefined ? { in: in_ } : {}) })
  })
  return out
}
const OFFERS = /\.(?:get|post|put|patch|delete|command|tool|registerTool|register|on|route|define|office)\(\s*['"`{]|@[\w.]*(?:route|get|post|put|delete|command|tool|task)\b|add_parser\(|\bcase\s+['"]|CREATE TABLE|\bBINDINGS\b|\bon_\w+\(/
const ACTS = /\b(?:if|for|while|switch|match|return|await|throw|raise|yield|try|with|go|defer)\b|\w\(/
/** How much a stretch of code tells of what the part does. */
function worth({ lines, inside }: Sheet, b: Omit<Block, 'score'>, said: Set<number>): number {
  let acts = 0, data = 0, brings = 0, n = 0, remarks = 0
  for (let i = b.from; i <= b.to; i++) {
    const l = lines[i].trim()
    if (!l) continue
    if (inside[i]) { remarks++; continue }
    n++
    if (/^(?:import|from|use|using|#include|require|export \* from|package)\b/.test(l) || /^(?:const|let|var)\b[^=]*=\s*(?:await import|require)\(/.test(l)) brings++
    else if (LEADS.test(l)) remarks++
    else if (/^(?:["'`\d\-[{(].*|[\w'"]+:\s*(?:["'`\d[{].*))$/.test(l) && !/\w\(|=>/.test(l)) data++
    else if (ACTS.test(l)) acts++
  }
  if (!n) return -10
  const text = lines.slice(b.from, Math.min(b.to, b.from + 80) + 1).join('\n')
  const first = lines[b.from].trim()
  return (OFFERS.test(text) ? 2.5 : 0) + (acts / n) * 3 + Math.min(4, Math.log2(n + 1) * 0.7) - (brings / n > 0.5 ? 12 : 0) - (data / n > 0.5 ? 5 : 0) - (remarks > n * 0.7 && acts < 4 ? 3 : 0)
    + (/^(?:export\b|pub\b|def [a-z]|async def [a-z]|class\b|func [A-Z(])/.test(first) ? 1 : 0) - (/^(?:export\s+)?(?:declare\s+)?(?:type|interface|enum)\b/.test(first) ? 3 : 0) - (/\bmod tests\b/.test(first) ? 8 : 0)
    + ([...said].some((l) => l - 1 >= b.from && l - 1 <= b.to) ? 6 : 0) - (n < 3 ? 2 : 0)
}
/** The lines of a stretch without the empty ones, and with only the first lines of a long comment: the room is for code. */
function spare({ lines, inside }: Sheet, b: Block): string[] {
  const out: string[] = []
  let run = 0
  for (let i = b.from; i <= b.to; i++) {
    const l = lines[i]
    if (!l.trim()) continue
    const wordsOnly = inside[i] || (LEADS.test(l) && !/^\s*@/.test(l))
    run = wordsOnly ? run + 1 : 0
    if (run <= WORDS) out.push(l)
    else if (run === WORDS + 1) out.push(`${l.slice(0, indentOf(l))}…`)
  }
  return out
}
/** A stretch as it is shown: no empty lines, moved to the left, its secrets hidden. */
function show(sheet: Sheet, b: Block): string {
  const own = spare(sheet, b)
  if (!own.length) return ''
  const by = Math.min(...own.map(indentOf))
  const left = own.map((l) => l.replace(/^\t+/, (x) => '    '.repeat(x.length)).slice(by).trimEnd().slice(0, 2000)).join('\n')
  // Hidden before it is cut: half a secret is no longer known for one.
  let text = hide(left).text.split('\n').map((l) => (l.length > WIDE ? `${l.slice(0, WIDE)} …` : l)).join('\n')
  if (text.length > sheet.tall) { const cut = text.slice(0, sheet.tall).replace(/\n[^\n]*$/, ''); text = `${cut}\n… (${text.slice(cut.length + 1).split('\n').length} more lines)` }
  const within = b.in === undefined ? '' : `, in ${hide(sheet.lines[b.in].trim().slice(0, 2000)).text.slice(0, 90)}`
  return `[lines ${b.from + 1}-${b.to + 1}${within}]\n${text}\n`
}
interface Body { file: SourceFile; text: string; rank: number; said: Set<number> }
/** The most telling stretches of these files, as many as fit in `max` characters, in the order they stand in. */
export async function codeOf(bodies: Body[], max: number): Promise<{ text: string; shown: string[] }> {
  const all: { b: Block; of: number; sheet: Sheet }[] = []
  // Many files share the room in shorter stretches: what no code was shown of cannot be called built.
  const tall = Math.max(1600, Math.min(4200, Math.floor(max / Math.min(14, bodies.length))))
  for (let i = 0; i < bodies.length; i++) {
    const x = bodies[i]
    if (MARKUP.has(x.file.language) && x.file.language !== 'HTML') continue
    // A key takes several lines, so it is hidden before the file is cut; everything else is hidden line by line.
    const src = /PRIVATE KEY/.test(x.text) ? hide(x.text).text : x.text
    const lines = src.slice(0, 700_000).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
    const sheet = { lines, inside: wordy(lines), tall }
    const list = lines.length <= LONG ? [{ from: 0, to: lines.length - 1 }] : blocks(sheet, 0, lines.length - 1, 3)
    for (const b of list) all.push({ b: { ...b, score: worth(sheet, b, x.said) + x.rank / 2 }, of: i, sheet })
    await breathe()
  }
  all.sort((p, q) => q.b.score - p.b.score || p.of - q.of || p.b.from - q.b.from)
  const taken: { b: Block; of: number; text: string }[] = []
  const texts = new Map<Block, string>()
  const from = new Map<number, number>()
  let left = max
  // Half the room goes round the files, the best of each; the rest to what tells most, no file taking all of it.
  for (const [again, keep] of [[1, max * 0.45], [5, 160], [Infinity, 160]]) for (const x of all) {
    if (left < keep) break
    const n = from.get(x.of) ?? 0
    if (n >= again || x.b.score < -4 || taken.some((t) => t.b === x.b)) continue
    let text = texts.get(x.b)
    if (text === undefined) { text = show(x.sheet, x.b); texts.set(x.b, text); if (texts.size % 24 === 0) await breathe() }
    if (!text) continue
    const cost = text.length + (n ? 0 : bodies[x.of].file.path.length + 5)
    if (cost > left) continue
    taken.push({ b: x.b, of: x.of, text }); from.set(x.of, n + 1); left -= cost
  }
  taken.sort((p, q) => p.of - q.of || p.b.from - q.b.from)
  let text = '', at = -1
  for (const t of taken) { if (t.of !== at) { text += `## ${bodies[t.of].file.path}\n`; at = t.of } text += t.text }
  return { text: text.trimEnd(), shown: [...new Set(taken.map((t) => bodies[t.of].file.path))] }
}

export interface Material { files: string; missing: string; tests: string; outlines: string; code: string; shown: string[] }
/** Everything one part's call is made of, inside `budget` characters. */
export async function areaMaterial(root: string, area: Pick<MapArea, 'paths'>, sources: SourceFile[], hot: CodeFacts['hot'], tests: TestSaid[], evidence: Evidence, budget: number): Promise<Material> {
  const files = areaFiles(sources, evidence.aside).filter((f) => inArea(area, f.path) && !refuse(f.path))
  const list = fileList(files, Math.min(2800, Math.floor(budget * 0.1)))
  const said = testsFor(area, files, tests, Math.min(1800, Math.floor(budget * 0.06)))
  const missing = missingLines(evidence, area, files.map((f) => f.path), Math.min(3000, Math.floor(budget * 0.1)))
  const changes = new Map(hot.map((h) => [h.path, h.changes]))
  const room = budget - list.length - said.length - missing.length
  const rank = (f: SourceFile) => telling(f, changes.get(f.path))
  const pick = [...files].sort((a, b) => rank(b) - rank(a) || a.path.localeCompare(b.path)).slice(0, Math.max(3, Math.min(36, Math.floor(room / 700))))
  const texts: string[] = []
  await readBlobs(root, pick.map((f) => f.sha), (i, b) => { texts[i] = b.toString('utf8') })
  const outs: string[] = new Array(pick.length).fill('')
  for (let i = 0; i < pick.length; i++) {
    outs[i] = hide(outline(pick[i].path, texts[i] ?? '', 6000)).text
    // Outlining a large file takes some milliseconds; let the hub answer in between.
    await breathe()
  }
  const head = (f: SourceFile) => `## ${f.path} (${f.lines} lines)\n`
  // Under half goes to outlines when there is more code than fits; a small part gets both whole.
  const heads = pick.reduce((n, f) => n + head(f).length + 2, 0)
  const code = texts.reduce((n, t, i) => n + (MARKUP.has(pick[i].language) ? 0 : (t ?? '').length), 0)
  const give = shares(outs.map((o) => o.length), Math.max(Math.floor(room * 0.45), room - Math.floor(code * 0.85)) - heads)
  let outlines = ''
  const shown = new Set<string>()
  pick.forEach((f, i) => {
    if (!outs[i] || (give[i] < 60 && outs[i].length > give[i])) return
    let o = outs[i]
    if (o.length > give[i]) o = `${o.slice(0, give[i] - 8).replace(/\n[^\n]*$/, '')}\n(more)`
    outlines += `${head(f)}${o}\n\n`; shown.add(f.path)
  })
  outlines = outlines.trimEnd()
  const lines = (path: string) => new Set(evidence.said.filter((s) => s.path === path).map((s) => s.line))
  const body = await codeOf(pick.map((f, i) => ({ file: f, text: texts[i] ?? '', rank: rank(f), said: lines(f.path) })), room - outlines.length)
  for (const p of body.shown) shown.add(p)
  return { files: list, missing, tests: said, outlines, code: body.text, shown: [...shown] }
}
