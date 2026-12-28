// The open matters of a codebase: what stands in the code half done, unused, twice, or promised, and that only its
// owner can settle. A question to them starts from one of these or is not asked. Gathered from the evidence and the
// map without a model, numbered, and each told as it is today, so it can be answered without looking.
import { areaFiles } from './areas.ts'
import { sentence } from './clean.ts'
import type { Evidence } from './evidence.ts'
import type { SourceFile } from './facts.ts'
import type { StoredMap } from './mapfile.ts'
import { type Pair, pairs } from './judge.ts'
import { both, meaning } from './words.ts'

export interface Matter { /** how it is now, in one sentence */ today: string; /** where it stands */ file: string }

/** At most so many, and so many characters of them: they share the last call with everything else that is known. */
const MOST = 10, ROOM = 2100
/** One file and another that could have taken its place: `engine.ts` and `engine-v2.ts`, `old/engine.ts`. */
const LATER = /[-_.]?(?:v?\d{1,2}|new|next|old|legacy|classic|deprecated|orig(?:inal)?|backup|copy|rewrite|alt)$/i
/** Kept to show how something is used: nobody has to decide about those. */
const FOR_READERS = /(?:^|\/)(?:docs?|examples?|samples?|demos?|templates?|fixtures?|testdata)(?:\/|$)/i
function twice(sources: SourceFile[]): [string, string][] {
  const at = (p: string) => { const m = /^(.*?)([^/]+?)(\.[^./]+)$/.exec(p); return m ? { dir: m[1], stem: m[2], end: m[3] } : undefined }
  const all = new Map(sources.filter((s) => s.lines >= 40).map((s) => [s.path, s]))
  const out: [string, string][] = []
  for (const p of all.keys()) {
    const x = at(p), plain = x?.stem.replace(LATER, '')
    if (!x || !plain || plain === x.stem || plain.length < 4 || /^\d|(?:base|utf|sha|md|int|float|es|i18|h)$/i.test(plain)) continue
    const other = `${x.dir}${plain}${x.end}`
    if (all.has(other)) out.push([other, p])
  }
  return out
}

/** Every open matter worth deciding, the weightiest first, without those the owner has already spoken about. */
export function openMatters(map: StoredMap, e: Evidence, sources: SourceFile[], less: Set<string>): Matter[] {
  const settled = map.questions.filter((q) => q.answer || q.skipped).map((q) => q.why ?? '').join('\n')
  const out: Matter[] = []
  let left = ROOM
  const add = (raw: string, file: string) => {
    const today = sentence(raw, 260)
    if (out.length >= MOST || today.length + 4 > left || settled.includes(file) || out.some((m) => m.today === today)) return
    out.push({ today, file }); left -= today.length + 4
  }
  const some = <T>(list: T[], n: number, each: (x: T) => void) => list.slice(0, n).forEach(each)
  const size = new Map(sources.map((s) => [s.path, s.lines]))

  const routes = e.refusals.filter((r) => r.callers.length)
  some(routes, 4, (r) => add(`${r.callers[0].path} sends ${r.method} ${r.path}, and ${r.file}, line ${r.line}, always refuses${r.text ? `: “${r.text}”` : ''}`, r.file))
  // One matter for each thing that is missing, not for each line that says so.
  const said = e.said.filter((s) => s.firm && meaning(s.text, less).size > 0 && !routes.some((r) => r.file === s.path && Math.abs(r.line - s.line) < 8))
  some(said.filter((s, i) => said.findIndex((o) => o.path === s.path) === i || meaning(s.text).size > 1), 5, (s) => add(`${s.path}, line ${s.line}, says: “${s.text}”`, s.path))
  some(twice(areaFiles(sources, e.aside)), 2, ([a, b]) => add(`${a} and ${b} are both there and may do the same job.`, b))
  const told = (p: Pair) => p.a.area !== p.b.area && !!p.a.files[0] && !!p.b.files[0] && p.a.files[0] !== p.b.files[0] && both(meaning(p.a.name, less), meaning(p.b.name, less)) >= 2
  some(pairs(map.features, less).filter((p) => !p.sure && told(p)), 2, (p) => add(`“${p.a.name}” (${p.a.files[0]}) and “${p.b.name}” (${p.b.files[0]}) may do the same job.`, p.b.files[0]))
  some(map.plans.filter((p) => p.state === 'current' && p.open.length), 3, (p) => add(`The plan “${p.title}” (${p.path}) still leaves open: ${p.open.slice(0, 3).map((o) => o.replace(/\.$/, '')).join('; ')}.`, p.path))
  some([...e.unused].filter((p) => (size.get(p) ?? 0) >= 40).sort((a, b) => (size.get(b) ?? 0) - (size.get(a) ?? 0)), 2, (p) => add(`No other file uses ${p} (${size.get(p)} lines).`, p))
  some(e.idle.filter((x) => !e.unused.includes(x.path) && !x.beside.length), 2, (x) => add(`Nothing${x.tested ? ' outside its tests' : ''} calls ${x.name} in ${x.path}.`, x.path))
  some(e.aside.filter((a) => !FOR_READERS.test(a)), 2, (a) => add(`The folder ${a} is kept for reference, and nothing uses it.`, a))
  return out
}
