// Cutting a codebase into the parts a person would name, without a model: from the tree of source files by lines.
// Folders of one name on two sides of a program (`server/flare`, `web/src/components/flare`) are one product and one
// part. A large folder is opened into its children, a chain of only children is followed, and what is left too small
// is folded together. A folder is something its author named; a single file is a part only when it is very long, or
// when there would be next to no parts without it. An id is made from a part's own path and stays when the cut is made
// again, whatever joined it.
import type { MapArea } from '../../shared/types.ts'
import type { SourceFile } from './facts.ts'
import { isDocsPlace, isTest, MARKUP } from './languages.ts'

export const REST_ID = 'everything-else'
/** `web/src/*` in an area's paths means the files directly in that folder, not the folders below it. */
export function covers(areaPath: string, file: string): boolean {
  if (areaPath === '*') return !file.includes('/')
  // Asked for every file and every path of every part, so the cheap look at one character comes first.
  const n = areaPath.length
  if (areaPath.endsWith('/*')) return file.charCodeAt(n - 2) === 47 && file.indexOf('/', n - 1) < 0 && file.startsWith(areaPath.slice(0, -1))
  return file.length === n ? file === areaPath : file.charCodeAt(n) === 47 && file.startsWith(areaPath)
}
export const inArea = (a: Pick<MapArea, 'paths'>, file: string): boolean => a.paths.some((p) => covers(p, file))

export const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')

/** A folder that only tools look into: `.github`, `.devcontainer`. */
const HIDDEN_DIR = /(^|\/)\.[^/]+\//
const under = (p: string, folders: string[]) => folders.some((a) => p.startsWith(`${a}/`))
/** Files that count toward the cut: source that does the work, not tests, documents or folders kept for reference (`aside`). */
export const areaFiles = (sources: SourceFile[], aside: string[] = []): SourceFile[] => sources.filter((s) => !isTest(s.path) && !isDocsPlace(s.path) && !HIDDEN_DIR.test(s.path) && !under(s.path, aside))
/** What a file weighs in the cut and in the order of the parts. A stylesheet is long and says little about what a program does. */
const weigh = (s: SourceFile) => (s.language === 'CSS' ? Math.ceil(s.lines / 15) : MARKUP.has(s.language) ? Math.ceil(s.lines / 4) : s.lines)

interface Node { path: string; own: number; ownFiles: SourceFile[]; weight: number; files: number; kids: Map<string, Node> }
const node = (path: string): Node => ({ path, own: 0, ownFiles: [], weight: 0, files: 0, kids: new Map() })
function plant(files: SourceFile[]): Node {
  const root = node('')
  for (const f of files) {
    const w = weigh(f)
    let at = root
    at.weight += w; at.files++
    for (const s of f.path.split('/').slice(0, -1)) {
      let k = at.kids.get(s)
      if (!k) at.kids.set(s, k = node(at.path ? `${at.path}/${s}` : s))
      k.weight += w; k.files++
      at = k
    }
    at.own += w; at.ownFiles.push(f)
  }
  return root
}
/** Follow a folder that holds little but one child. */
function follow(n: Node): Node {
  let at = n
  for (;;) {
    const big = [...at.kids.values()].filter((k) => k.weight > 0).sort((a, b) => b.weight - a.weight)
    if (!big.length || at.weight - big[0].weight > at.weight * 0.04) return at
    at = big[0]
  }
}

/** `key` is the path its id and first name are made from; `also` are other paths an older cut may have named it by. */
interface Piece { key: string; paths: string[]; weight: number; files: number; node?: Node; /** files lying directly in one folder */ own?: SourceFile[]; also?: string[] }

// ── the same product on two sides ────────────────────────────────────────
/** Names every codebase has, so two folders that share one have nothing else in common. */
const COMMON = new Set(('src source lib libs app apps web server client api main core base common shared utils util helpers helper internal pkg packages cmd include modules module components component views view pages page screens rooms routes router routers hooks models model services service controllers handlers middleware middlewares widgets types type data db database schema schemas store stores state context contexts providers provider config configs settings constants assets static public images icons styles style css theme themes ui backend frontend layout layouts panel panels tests test spec specs fixtures mocks scripts tools bin resources templates template forms form plugins plugin extensions features feature i18n locales lang workers worker jobs events event errors validators adapters adapter node python js ts index ios android mobile desktop browser background electron dist build docs examples demo parts part elements blocks dialogs modals tables actions commands command').split(' '))
/** The side a person sees. Two folders are the same product when one stands here and the other does not, or when they stand under different tops. */
const SEEN_SIDE = /^(web|client|frontend|front-?end|ui|www|components|views|pages|screens|rooms|panels|widgets|browser|mobile|desktop|electron|gui|tui|dashboard|console)$/i
/** Measures and checks of a product are not a side of it. */
const NOT_A_SIDE = /^(bench\w*|perf[\w-]*|scripts?|tools?|ci|.*tests?|e2e|examples?|samples?|demos?|docs?|migrations?|stubs|typings|\..+)$/i
const plainName = (path: string) => path.split('/').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '')
function twins(root: Node, least: number): Node[][] {
  const by = new Map<string, Node[]>()
  const walk = (n: Node, names: Set<string>) => {
    for (const k of n.kids.values()) {
      const name = plainName(k.path)
      if (NOT_A_SIDE.test(k.path.split('/').pop()!)) continue
      const usable = name.length >= 3 && !COMMON.has(name) && !names.has(name)
      if (usable) by.set(name, [...(by.get(name) ?? []), k])
      walk(k, usable ? new Set([...names, name]) : names)
    }
  }
  walk(root, new Set())
  const seen = (n: Node) => n.path.split('/').slice(0, -1).some((s) => SEEN_SIDE.test(s))
  const out: Node[][] = []
  const groups = [...by.values()].filter((g) => g.length >= 2 && g.length <= 4).map((g) => g.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path))).sort((a, b) => b.reduce((n, x) => n + x.weight, 0) - a.reduce((n, x) => n + x.weight, 0))
  for (const g of groups) {
    const free = g.filter((n) => !out.some((o) => o.some((x) => n.path.startsWith(`${x.path}/`) || x.path.startsWith(`${n.path}/`))))
    const [first, ...others] = free
    if (!first) continue
    const same = [first, ...others.filter((n) => n.weight >= Math.max(40, first.weight * 0.1) && (n.path.split('/')[0] !== first.path.split('/')[0] || seen(n) !== seen(first)))]
    if (same.length >= 2 && same.reduce((n, x) => n + x.weight, 0) >= least) out.push(same)
  }
  return out
}

// ── the cut ──────────────────────────────────────────────────────────────
function cut(files: SourceFile[], yours: MapArea[]): { pieces: Piece[]; rest: Piece[] } {
  // What a person described is theirs: it is taken out first, and the rest is cut around it.
  const free = files.filter((f) => !yours.some((a) => inArea(a, f.path)))
  const carved = yours.flatMap((a) => a.paths)
  const whole = plant(free)
  const total = whole.weight
  if (!total) return { pieces: [], rest: [] }
  /** Enough to stand by itself; a folder of this size is never folded away while there is room on the page. */
  const real = Math.max(40, Math.min(700, total * 0.015))
  const max = total > 250_000 ? 36 : total > 80_000 ? 28 : total > 25_000 ? 22 : 16

  const pairs = twins(whole, real)
  const joined = pairs.map((g): Piece => ({ key: g[0].path, paths: g.map((n) => n.path), also: g.map((n) => n.path), weight: g.reduce((n, x) => n + x.weight, 0), files: g.reduce((n, x) => n + x.files, 0) }))
  carved.push(...joined.flatMap((p) => p.paths))
  const root = joined.length ? plant(free.filter((f) => !joined.some((p) => under(f.path, p.paths)))) : whole
  /** A folder's path, or the paths around what was taken out of it. */
  const pathsOf = (n: Node): string[] => {
    if (n.path && !carved.some((c) => c.startsWith(`${n.path}/`))) return [n.path]
    return [...(n.ownFiles.length ? [n.path ? `${n.path}/*` : '*'] : []), ...[...n.kids.values()].flatMap(pathsOf)]
  }
  const loose = (n: Node): Piece => ({ key: n.path ? `${n.path}/*` : '*', paths: [n.path ? `${n.path}/*` : '*'], weight: n.own, files: n.ownFiles.length, own: n.ownFiles })
  const piece = (k: Node): Piece => { const f = follow(k); return { key: k.files > f.files ? k.path : f.path, paths: pathsOf(k.files > f.files ? k : f), weight: k.weight, files: k.files, node: k } }
  /** The children of a folder, or of the one large folder in it; what lies beside that on the way down stands by itself. */
  const open = (n: Node): Piece[] => {
    const f = follow(n)
    const out: Piece[] = []
    for (let at = n; at !== f;) {
      const next = [...at.kids.values()].find((k) => f.path === k.path || f.path.startsWith(`${k.path}/`))!
      if (at.ownFiles.length) out.push(loose(at))
      for (const k of at.kids.values()) if (k !== next && k.files) out.push(piece(k))
      at = next
    }
    out.push(...[...f.kids.values()].filter((k) => k.files > 0).map(piece))
    if (f.ownFiles.length) out.push(loose(f))
    return out
  }
  const kidsWorth = (p: Piece): number => { if (!p.node) return 0; const f = follow(p.node); return [...f.kids.values()].filter((k) => k.weight >= real).length + (f.own >= real ? 1 : 0) }

  let pieces = open(root)
  for (let guard = 0; guard < 80; guard++) {
    const worth = joined.length + pieces.filter((p) => p.weight >= real).length
    const next = pieces.filter((p) => kidsWorth(p) >= 2).sort((a, b) => b.weight - a.weight)[0]
    if (!next) break
    if (!(next.weight > Math.max(total * 0.12, 7000)) && !(worth < 5 && next.weight > Math.max(600, total * 0.1))) break
    pieces = [...pieces.filter((p) => p !== next), ...open(next.node!)]
  }
  pieces = openFlat(pieces, joined.length, total)
  const all = [...joined, ...pieces].sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key))
  let keep = all.filter((p) => p.weight >= real)
  let rest = all.filter((p) => p.weight < real)
  if (keep.length < 3) { keep = all.slice(0, 5); rest = all.slice(5) }
  const long = new Map<Piece, number>()
  const lines = (p: Piece) => { let n = long.get(p); if (n === undefined) long.set(p, n = free.reduce((m, f) => (inArea(p, f.path) ? m + f.lines : m), 0)); return n }
  /** Too little to describe by itself; a loose file is that too, up to a length, while there are parts enough without it. */
  const slight = (p: Piece) => lines(p) < LEAST
  keep = keep.filter((p, _i, l) => { const goes = slight(p) || (p.files === 1 && !!p.own && lines(p) < ONE_FILE && l.filter((x) => x !== p && !slight(x)).length >= FEW); if (goes) rest.push(p); return !goes })
  if (keep.length + (rest.length ? 1 : 0) > max) { rest = [...keep.slice(max - 1), ...rest]; keep = keep.slice(0, max - 1) }
  if (!keep.length) return { pieces: [join(all[0], all.slice(1))], rest: [] }
  // One piece left over is not "everything else": a folder stands by itself, and next to nothing goes to the part it
  // lies nearest to. Only one loose file of some length stays there: it belongs to none of the folders beside it.
  if (rest.length === 1 && slight(rest[0])) { const near = nearest(rest[0], keep); keep = keep.map((p) => (p === near ? join(p, rest) : p)); rest = [] }
  else if (rest.length === 1 && !(rest[0].files === 1 && rest[0].own && keep.length >= FEW)) { keep = [...keep, ...rest]; rest = [] }
  return { pieces: keep, rest }
}
/** Lines a part has at least; lines that make one file a part of its own; parts below which it is one anyway. */
const LEAST = 150, ONE_FILE = 2500, FEW = 4
const join = (p: Piece, others: Piece[]): Piece => (others.length ? { ...p, paths: [...new Set([p, ...others].flatMap((x) => x.paths))], weight: [p, ...others].reduce((n, x) => n + x.weight, 0), files: [p, ...others].reduce((n, x) => n + x.files, 0) } : p)
/** The part that shares the most folders with this piece, else the largest. */
function nearest(p: Piece, parts: Piece[]): Piece {
  const segs = (x: string) => x.replace(/\/?\*$/, '').split('/').filter(Boolean)
  const shared = (a: string, b: string) => { const [x, y] = [segs(a), segs(b)]; let n = 0; while (n < x.length && x[n] === y[n]) n++; return n }
  const depth = (x: Piece) => Math.max(...x.paths.map((q) => Math.max(...p.paths.map((r) => shared(q, r)))))
  return [...parts].sort((a, b) => depth(b) - depth(a) || b.weight - a.weight)[0]
}
/**
 * A program that lies in one flat folder has no folders to go by: its longest files are its parts, the others stay
 * together. Below `ONE_FILE` lines a file is taken only until there are `FEW` parts.
 */
function openFlat(pieces: Piece[], others: number, total: number): Piece[] {
  if (total < 3000 || others + pieces.filter((p) => p.weight >= total * 0.05).length >= FEW) return pieces
  const flat = [...pieces].sort((a, b) => b.weight - a.weight)[0]
  const own = flat.own ?? (flat.node && !flat.node.kids.size ? flat.node.ownFiles : undefined)
  if (!own || flat.weight < total * 0.5) return pieces
  const worth = own.filter((f) => weigh(f) >= Math.max(500, total * 0.06)).sort((a, b) => weigh(b) - weigh(a)).slice(0, 10)
  if (worth.length < 3 || own.length - worth.length > 40) return pieces
  // The rest of the folder is a part too, when it is of any size.
  const already = others + pieces.filter((p) => p !== flat && p.weight >= total * 0.05).length
  const parts = (n: number) => already + n + (own.reduce((m, f) => m + weigh(f), 0) - worth.slice(0, n).reduce((m, f) => m + weigh(f), 0) >= LEAST ? 1 : 0)
  let n = worth.filter((f) => f.lines >= ONE_FILE).length
  while (n < worth.length && parts(n) < FEW) n++
  const large = worth.slice(0, n), small = own.filter((f) => !large.includes(f))
  if (!large.length) return pieces
  return [
    ...pieces.filter((p) => p !== flat), ...large.map((f): Piece => ({ key: f.path, paths: [f.path], weight: weigh(f), files: 1 })),
    ...(small.length ? [{ key: flat.key, paths: small.map((f) => f.path), weight: small.reduce((n, f) => n + weigh(f), 0), files: small.length }] : []),
  ]
}

const PLAIN = new Set(['src', 'lib', 'libs', 'app', 'apps', 'core', 'common', 'shared', 'utils', 'util', 'internal', 'pkg', 'packages', 'main', 'server', 'client', 'api', 'cmd', 'include', 'source', 'modules', 'components', 'views', 'pages', 'screens', 'routes', 'hooks', 'models', 'services', 'controllers', 'widgets', 'helpers', 'handlers', 'types', 'data', 'ui', 'backend', 'frontend'])
/** Folders that are only layout: never part of a name when there is another word. */
const LAYOUT = new Set(['src', 'source', 'main', 'java', 'kotlin', 'python', 'lib', 'app', 'pkg', 'packages'])
const words = (s: string) => s.replace(/^\.+/, '').replace(/\.[a-z0-9]+$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[-_.\s]+/).filter(Boolean).join(' ')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** A name for a part nobody has read yet: its folder in words, with the folder above when that alone says little. */
function firstName(path: string, taken: Set<string>): string {
  if (path === '*') return 'Top-level files'
  const loose = path.endsWith('/*')
  const all = (loose ? path.slice(0, -2) : path).split('/')
  const segs = all.length > 1 ? all.filter((s) => !LAYOUT.has(s.toLowerCase())) : [...all]
  if (!segs.length || (loose && LAYOUT.has(segs[0].toLowerCase()))) { if (loose) segs.splice(0, segs.length, 'main'); else segs.push(all[all.length - 1]) }
  let name = words(segs[segs.length - 1])
  let i = segs.length - 2
  if (PLAIN.has(segs[segs.length - 1].toLowerCase()) && i >= 0) name = `${words(segs[i--])} ${name}`
  const say = (n: string) => cap(loose ? `${n} files` : n)
  let full = say(name)
  while (taken.has(full.toLowerCase()) && i >= 0) { name = `${words(segs[i--])} ${name}`; full = say(name) }
  taken.add(full.toLowerCase())
  return full
}

/** Cut the sources into areas. What `prev` says of a part that is still there is kept, and a part a person described stays whatever the cut. */
export function cutAreas(sources: SourceFile[], prev: MapArea[] = [], aside: string[] = []): MapArea[] {
  const files = areaFiles(sources, aside)
  const yours = prev.filter((a) => a.by === 'you' && a.id !== REST_ID)
  const { pieces, rest } = cut(files, yours)
  const taken = new Set<string>()
  const ids = new Set<string>(yours.map((a) => a.id))
  const idFor = (path: string) => {
    const base = path === '*' ? 'top-level-files' : slugOf(path.endsWith('/*') ? `${path.slice(0, -2)}-files` : path) || 'part'
    let id = base
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`
    ids.add(id)
    return id
  }
  const count = (a: Pick<MapArea, 'paths'>, of: SourceFile[]) => { let n = 0, lines = 0, weight = 0; for (const f of of) if (inArea(a, f.path)) { n++; lines += f.lines; weight += weigh(f) } return { files: n, lines, weight } }
  const older = new Map(prev.filter((a) => a.by !== 'you' || a.id === REST_ID).map((a) => [a.id, a]))
  /** The part an older cut made of this one: one that was read before one that was not, then the larger. */
  const before = (p: Piece): MapArea | undefined => {
    const slugs = new Set([p.key, ...(p.also ?? [])].map((x) => slugOf(x.endsWith('/*') ? `${x.slice(0, -2)}-files` : x)))
    return [...older.values()].filter((a) => a.id !== REST_ID && !ids.has(a.id) && (slugs.has(a.id) || (p.also ?? [p.key]).includes(a.paths[0]))).sort((a, b) => Number(!!b.what) - Number(!!a.what) || b.lines - a.lines)[0]
  }
  const exact = pieces.map((p) => { const was = before(p); if (was) ids.add(was.id); return was })
  /** A part whose folder was renamed, or that is written with other paths now: the same if most of either is the other. */
  const nearly = (p: Piece): MapArea | undefined => {
    const mine = files.filter((f) => inArea(p, f.path))
    const mass = (l: SourceFile[]) => l.reduce((n, f) => n + weigh(f), 0)
    const was = [...older.values()].find((a) => { if (a.id === REST_ID || ids.has(a.id)) return false; const its = files.filter((f) => inArea(a, f.path)); const both = mass(mine.filter((f) => inArea(a, f.path))); return both > 0 && both > mass(mine) * 0.6 && both > mass(its) * 0.6 })
    if (was) ids.add(was.id)
    return was
  }
  type Weighed = MapArea & { weight: number }
  const make = (paths: string[], name: string, was: MapArea | undefined, id: string): Weighed => ({ ...(was ?? {}), id, name: was?.what || was?.by === 'you' ? was.name : name, paths, ...count({ paths }, files), by: was?.by ?? 'reader' })
  const areas: Weighed[] = pieces.map((p, i) => { const was = exact[i] ?? (prev.length ? nearly(p) : undefined); return make(p.paths, firstName(p.key, taken), was, was?.id ?? idFor(p.key)) })
  if (rest.length) areas.push(make(rest.flatMap((p) => p.paths), 'Everything else', older.get(REST_ID), REST_ID))
  // What a person took for a part is counted with everything in it, tests and reference too.
  for (const h of yours) { const c = count(h, files); areas.push({ ...h, ...(c.files ? c : count(h, sources)) }) }
  return areas.sort((a, b) => Number(a.id === REST_ID) - Number(b.id === REST_ID) || b.weight - a.weight || a.id.localeCompare(b.id)).map(({ weight: _w, ...a }) => a)
}

/** Files no area covers: new folders since the cut, or a map edited by hand. */
export const uncovered = (areas: MapArea[], sources: SourceFile[], aside: string[] = []): SourceFile[] => areaFiles(sources, aside).filter((f) => !areas.some((a) => inArea(a, f.path)))
