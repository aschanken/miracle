// The plans kept in a repository, made ready to be held against its code: which are finished by their own word, what
// of a long one matters, what was reported when it was handed over, and which of the names it uses the code has.
import type { CodeDoc } from '../../shared/types.ts'
import { refuse } from './clean.ts'
import { docTitle } from './facts.ts'
import { git, type TreeFile } from './git.ts'
import { isDocFile, isDocsPlace, isPapers, isTest, languageOf, MARKUP } from './languages.ts'
import { shares, stemOf } from './material.ts'

const FINISHED = 'done|complete[d]?|shipped|merged|implemented|superseded|archived|historical|final|abandoned|closed|obsolete'
/** A record that says itself it is finished: its front matter, a status line, an archive folder, every box ticked. */
export function finished(path: string, body: string): boolean {
  if (/(^|\/)(archive[ds]?|done|old|completed|history)\//i.test(path)) return true
  const { meta } = docTitle(path, body)
  if (typeof meta.status === 'string' && new RegExp(`^(${FINISHED})$`, 'i').test(meta.status.trim())) return true
  if (new RegExp(`^[\\s>*_-]*status[*_]*\\s*:?[*_:]*\\s*[*_✅]*\\s*(${FINISHED})\\b`, 'im').test(body.split('\n').slice(0, 40).join('\n'))) return true
  const boxes = [...body.matchAll(/^\s*[-*+]\s+\[([ xX])\]/gm)]
  return boxes.length >= 3 && boxes.every((b) => b[1] !== ' ')
}
/** A long document cut to what matters for what is left: its opening, its headings, and the sections about next steps. */
export function condense(body: string, max: number): string {
  if (body.length <= max) return body
  const parts = body.split(/\n(?=#{1,4}\s)/)
  const start = parts.shift() ?? ''
  const head = start.slice(0, Math.floor(max * 0.25))
  const wanted = /^#{1,4}\s.*\b(next|to-?do|open|remaining|later|missing|not yet|phases?|milestones?|roadmap|steps?|scope|goals?|build|deliver|must|gaps?|follow-?ups?|what)\b/i
  const each = Math.max(260, Math.floor((max - head.length) / Math.max(1, parts.length)))
  let out = head
  const full = shares(parts.map((p) => (wanted.test(p) ? p.length : Math.min(p.length, each))), max - head.length - 20)
  parts.forEach((p, i) => { if (full[i] > 20) out += `\n${p.length > full[i] ? `${p.slice(0, full[i] - 6).replace(/\s+\S*$/, '')} (…)` : p}` })
  return out.slice(0, max)
}
/** What was written when a plan's work was handed over, when the repository keeps such reports: the best sign of what is done. */
export function reportsFor(path: string, docs: CodeDoc[]): CodeDoc[] {
  const stem = (p: string) => stemOf(p).toLowerCase().replace(/^\d{4}-?\d{2}-?\d{2}[-_ ]?/, '').replace(/^([a-z]{1,2}|\d{1,3})[-_ ](?=\w)/, '').replace(/[-_ ]?(plan|brief|design|handoff|report|spec)$/, '')
  const s = stem(path)
  if (s.length < 3) return []
  const reports = docs.filter((d) => d.path !== path && /(^|\/)(handoffs?|reports?|reviews?|results?|done|completed)\//i.test(d.path))
  const same = reports.filter((d) => stem(d.path) === s)
  return (same.length ? same : s.length < 6 ? [] : reports.filter((d) => stem(d.path).startsWith(`${s}-`) || stem(d.path).endsWith(`-${s}`))).slice(0, 4)
}

// ── the names a plan uses ────────────────────────────────────────────────
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Too common to prove anything when a file happens to be called so. */
const ORDINARY = new Set('index main server client common shared utils types readme config package test tests docs data page pages view views home list item items file files code text name type status state error events models routes store start build plan plans project projects settings search notes next todo open done work works phase step steps goal goals overview summary table example examples version default user users owner every other after before'.split(' '))
export interface Named { /** name in the plan, and a file or folder called so */ have: [string, string][]; /** names of code that stand nowhere in it */ lack: string[] }
/** Which files, folders and names of code a plan speaks of exist. A plan's word for something, found in the tree, is the plainest sign that it was built. */
export async function namesInCode(root: string, head: string, body: string, tree: TreeFile[]): Promise<Named> {
  const text = body.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')
  const called = new Map<string, string>()
  const files = tree.filter((f) => !isDocFile(f.path) && !isPapers(f.path) && !refuse(f.path))
  const add = (name: string, path: string) => { const k = flat(name); if (k.length >= 4 && !ORDINARY.has(k) && (!called.has(k) || called.get(k)!.split('/').length > path.split('/').length || isTest(called.get(k)!))) called.set(k, path) }
  for (const f of files) { if (isTest(f.path)) continue; add(stemOf(f.path), f.path); f.path.split('/').slice(0, -1).forEach((s, i, all) => add(s, `${all.slice(0, i + 1).join('/')}/`)) }
  const ticked = [...new Set([...text.matchAll(/`([^`\n]{3,90})`/g)].map((m) => m[1].trim()))]
  const words = [...new Set([...text.matchAll(/(?<![`\w/.])(?:[A-Z][a-z]+(?:[A-Z][a-z]+)+|[A-Z][a-z]{3,})(?![`\w/])/g)].map((m) => m[0]))]
  const have = new Map<string, string>()
  const paths = new Set(files.map((f) => f.path))
  for (const t of ticked) {
    const p = t.replace(/^\.?\//, '').replace(/[:#].*$/, '').replace(/\/$/, '')
    if (paths.has(p) || files.some((f) => f.path.startsWith(`${p}/`))) { have.set(t, t); continue }
    // `core.services.x` is no file, and `seal.json` is not `seal.svg`: a name with a dot needs a source file on both sides.
    if (!/^[\w./-]+$/.test(p) || t.includes('#')) continue
    const by = called.get(flat(stemOf(p)))
    if (by && (!p.includes('.') || (languageOf(p) && languageOf(by) && !MARKUP.has(languageOf(by)!)))) have.set(t, by)
  }
  for (const w of words) { const by = called.get(flat(w)); if (by) have.set(w, by) }
  // Names only code has: a function, a route, a flag, a table. Looked for word for word.
  const coded = ticked.filter((t) => !have.has(t) && t.length <= 60 && !/\s/.test(t) && /[a-z][A-Z]|_|^\/\w|^--\w|\w\.\w|\(\)$/.test(t) && !/^https?:|\*|[<>{}…]|^\d|\.(md|txt)$/.test(t)).map((t) => ({ t, find: t.replace(/\(.*$/, ''), bits: t.replace(/\(.*$/, '').match(/[A-Za-z_][\w-]{3,}/g) ?? [] })).filter((x) => x.find.length >= 4 && x.bits.length).slice(0, 40)
  const lack: string[] = []
  if (head && coded.length) {
    // Two calls: with both in one, a whole name would hide the pieces it is made of, and the other way round.
    const look = (what: string[]) => git(root, ['grep', '-o', '-h', '-I', '-F', ...[...new Set(what)].flatMap((w) => ['-e', w]), head, '--', ...topFolders(files)], { timeout: 6000 }).then((r) => (r.timedOut || /fatal/.test(r.err) ? undefined : new Set(r.out.split('\n'))))
    // It answers with an error also when nothing is found; only one that was cut short says nothing.
    const whole = await look(coded.map((c) => c.find))
    for (const c of coded) if (whole?.has(c.find) || [...(whole ?? [])].some((s) => s.includes(c.find))) have.set(c.t, '')
    const left = coded.filter((c) => !have.has(c.t))
    // `LibDoc.record` or `a.b|c` is written otherwise in the code: a name is nowhere only when a piece of it is nowhere.
    const bits = left.length ? await look(left.flatMap((c) => c.bits)) : undefined
    if (whole && bits) { const all = [...bits].join('\n'); for (const c of left) if (c.bits.some((b) => !all.includes(b))) lack.push(c.t) }
  }
  return { have: [...have].slice(0, 40), lack: lack.slice(0, 16) }
}
/** Where the code is: the top folders and files that are not documents. */
function topFolders(files: TreeFile[]): string[] {
  const out = new Set<string>()
  for (const f of files) if (!isDocsPlace(f.path) && !/^\.|\.(lock|svg|json)$/.test(f.path)) out.add(f.path.split('/')[0])
  return [...out].slice(0, 60)
}
