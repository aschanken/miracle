// `.project/map.yaml`: the map of a codebase, and the truth of it. This file is read before every change and written
// whole after it; keys nobody here knows are kept. A file that cannot be read is never written over. Beside it stands
// MAP.md, the same map in words, for people and agents who read files.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { parseDocument, stringify } from 'yaml'
import type { CodeMap, FeatureState, MapArea, MapBy, MapFeature, MapPlan, MapQuestion, PlanState } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { writeFileAtomic } from '../ladder/paths.ts'
import { cutAreas, inArea, slugOf } from './areas.ts'
import { hideProse, sentence } from './clean.ts'
import type { Measured } from './facts.ts'

/** What the file holds besides `CodeMap`: features a person removed, so a reading does not bring them back. */
export interface StoredMap extends CodeMap { removed: { id: string; name: string; area?: string; files: string[] }[]; [key: string]: unknown }

export const READER_STATES: readonly FeatureState[] = ['built', 'partly', 'planned', 'unsure']
export const ALL_STATES: readonly FeatureState[] = ['works', 'built', 'partly', 'broken', 'planned', 'unsure']
export const PLAN_STATES: readonly PlanState[] = ['current', 'done', 'dropped', 'unsure']
/** Reading is not running: whatever a model says, a feature it read is one of these four. */
export const readState = (s: unknown): FeatureState => (READER_STATES.includes(s as FeatureState) ? (s as FeatureState) : 'unsure')

export const mapPath = (root: string) => join(root, '.project', 'map.yaml')
export const mapPagePath = (root: string) => join(root, '.project', 'MAP.md')
const HEADER = '# The map of this codebase: its parts, what they hold and what stands open. The hub writes it after a reading and\n# when someone changes it on the project page. Entries with `by: you` are a person\'s words and are never written over.\n'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const when = (v: unknown): string | undefined => (v instanceof Date ? v.toISOString() : str(v))
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [])
/** An entry without `by` was written by hand. */
const by = (v: unknown): MapBy => (v === 'reader' ? 'reader' : 'you')
export const hash8 = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8)

function unique<T extends { id: string }>(list: T[]): T[] {
  const seen = new Set<string>()
  for (const x of list) { const base = x.id; for (let n = 2; seen.has(x.id); n++) x.id = `${base}-${n}`; seen.add(x.id) }
  return list
}
const strip = <T extends object>(o: T): T => { for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]; return o }

export const emptyMap = (): StoredMap => ({ areas: [], features: [], plans: [], questions: [], removed: [] })

/** Take what a person may have written by hand and give every entry the fields the page counts on. */
export function normalise(raw: Record<string, unknown>): StoredMap {
  const areas = unique(rows(raw.areas).map((a): MapArea => strip({ ...a, id: str(a.id) ?? (slugOf(str(a.name) ?? strs(a.paths)[0] ?? '') || 'part'), name: str(a.name) ?? str(a.id) ?? strs(a.paths)[0] ?? 'A part', paths: strs(a.paths), files: num(a.files), lines: num(a.lines), what: str(a.what), how: str(a.how), by: by(a.by), readAt: when(a.readAt), readHead: str(a.readHead), changed: undefined })))
  const features = unique(rows(raw.features).filter((f) => str(f.name)).map((f): MapFeature => {
    const who = by(f.by)
    const state = who === 'reader' ? readState(f.state) : ALL_STATES.includes(f.state as FeatureState) ? (f.state as FeatureState) : 'unsure'
    return strip({ ...f, id: str(f.id) ?? (slugOf(str(f.name)!) || `f-${hash8(str(f.name)!)}`), name: str(f.name)!, what: str(f.what) ?? '', state, area: str(f.area), files: strs(f.files), why: str(f.why), note: str(f.note), by: who, at: when(f.at) ?? new Date(0).toISOString(), changed: undefined })
  }))
  const plans = unique(rows(raw.plans).filter((p) => str(p.path)).map((p): MapPlan => strip({ ...p, id: str(p.id) ?? (slugOf(str(p.path)!) || 'plan'), path: str(p.path)!, title: str(p.title) ?? str(p.path)!, says: str(p.says), state: PLAN_STATES.includes(p.state as PlanState) ? (p.state as PlanState) : 'unsure', open: strs(p.open), by: by(p.by), at: when(p.at) ?? new Date(0).toISOString(), written: when(p.written) })))
  const questions = unique(rows(raw.questions).filter((q) => str(q.ask)).map((q): MapQuestion => strip({ ...q, id: str(q.id) ?? hash8(str(q.ask)!), ask: str(q.ask)!, why: str(q.why), options: strs(q.options).length ? strs(q.options) : undefined, about: str(q.about), answer: str(q.answer), answeredAt: when(q.answeredAt), skipped: q.skipped === true ? true : undefined })))
  const removed = rows(raw.removed).filter((r) => str(r.id)).map((r) => strip({ id: str(r.id)!, name: str(r.name) ?? '', area: str(r.area), files: strs(r.files) }))
  return strip({ ...raw, summary: str(raw.summary), summaryBy: raw.summary ? by(raw.summaryBy) : undefined, areas, features, plans, questions, removed, readAt: when(raw.readAt), readHead: str(raw.readHead), model: str(raw.model) }) as StoredMap
}

export class MapError extends ToolError {}
/** Read the map; an empty one when there is no file yet. Throws a 409 that says what is wrong with a file it cannot read. */
export function loadMap(root: string): StoredMap {
  const file = mapPath(root)
  if (!existsSync(file)) return emptyMap()
  let text: string
  // A repository can carry a map.yaml of its own; one that is a link to somewhere else on this machine is not read.
  const top = realpathSync(root)
  if (!realpathSync(file).startsWith(top + sep)) throw new MapError('.project/map.yaml is a link to something outside the repository. Put a plain file there, or remove it.', 409)
  try { text = readFileSync(file, 'utf8') } catch { throw new MapError('.project/map.yaml is there but cannot be opened. Check who may read it.', 409) }
  if (!text.trim()) return emptyMap()
  let why = ''
  try {
    const doc = parseDocument(text)
    if (doc.errors.length) { const e = doc.errors[0]; const line = e.linePos?.[0]?.line; why = `${line ? `line ${line}: ` : ''}${e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '')}` } else {
      const v = doc.toJS({ maxAliasCount: 50 })
      if (v === null) return emptyMap()
      if (typeof v === 'object' && !Array.isArray(v)) return normalise(v as Record<string, unknown>)
      why = 'it is not a list of named entries'
    }
  } catch (e) { why = String((e as Error)?.message ?? e).split('\n')[0] }
  throw new MapError(`.project/map.yaml cannot be read (${why}). Fix the file or move it away; nothing was written over it.`, 409)
}

const stamp = (root: string): string => { try { const s = statSync(mapPath(root)); return `${s.mtimeMs}:${s.size}` } catch { return '' } }
const seen = new Map<string, { stamp: string; map: StoredMap }>()
/** The map for looking at, kept while the file is unchanged. Never change what this returns. */
export function peekMap(root: string): StoredMap {
  const at = stamp(root)
  const had = seen.get(root)
  if (had && had.stamp === at) return had.map
  const map = loadMap(root)
  seen.set(root, { stamp: at, map })
  if (seen.size > 100) seen.delete(seen.keys().next().value!)
  return map
}

/** Read, change and write in one step with nothing in between, so a person's change and a reading never undo each other. */
export function changeMap<T>(root: string, name: string, fn: (map: StoredMap) => T): T {
  const map = loadMap(root)
  const out = fn(map)
  const { removed, ...rest } = map
  const keep = { ...rest, areas: map.areas.map(({ changed: _c, ...a }) => a), features: map.features.map(({ changed: _c, ...f }) => f), ...(removed.length ? { removed } : {}) }
  writeFileAtomic(mapPath(root), HEADER + stringify(keep, { lineWidth: 110 }))
  writeFileAtomic(mapPagePath(root), renderMap(map, name))
  seen.delete(root)
  return out
}

/** Exactly the shape the page gets. The file may have been written by hand or come with the repository, so its words are looked over once more. */
export function toCodeMap(m: StoredMap): CodeMap {
  const say = <T extends string | undefined>(s: T): T => (s ? hideProse(s).text : s) as T
  const area = (a: MapArea): MapArea => strip({ id: a.id, name: say(a.name), paths: a.paths, files: a.files, lines: a.lines, what: say(a.what), how: say(a.how), by: a.by, readAt: a.readAt, readHead: a.readHead, changed: a.changed })
  const feature = (f: MapFeature): MapFeature => strip({ id: f.id, name: say(f.name), what: say(f.what), state: f.state, area: f.area, files: f.files, why: say(f.why), note: say(f.note), by: f.by, at: f.at, changed: f.changed })
  const plan = (p: MapPlan): MapPlan => strip({ id: p.id, path: p.path, title: say(p.title), says: say(p.says), state: p.state, open: p.open.map(say), by: p.by, at: p.at, written: p.written })
  const question = (q: MapQuestion): MapQuestion => strip({ id: q.id, ask: say(q.ask), why: say(q.why), options: q.options, about: q.about, answer: say(q.answer), answeredAt: q.answeredAt, skipped: q.skipped })
  return strip({ summary: say(m.summary), summaryBy: m.summaryBy, areas: m.areas.map(area), features: m.features.map(feature), plans: m.plans.map(plan), questions: m.questions.map(question), readAt: m.readAt, readHead: m.readHead, model: m.model })
}

// ── cutting it again ─────────────────────────────────────────────────────
/**
 * Cut the parts again. What belonged to a part that is gone goes with its files to the part that holds them now; the
 * answer says where each went. `gently`: only when every part that was described stays, for a reading of a few parts.
 */
export function recut(map: StoredMap, m: Pick<Measured, 'sources' | 'evidence'>, gently = false): Map<string, string | undefined> {
  const before = map.areas
  const areas = cutAreas(m.sources, before, m.evidence.aside)
  const now = new Set(areas.map((a) => a.id))
  if (gently && before.some((a) => a.what && !now.has(a.id))) return new Map()
  map.areas = areas
  const holder = (files: string[]): string | undefined => {
    const n = new Map<string, number>()
    for (const f of files) { const a = map.areas.find((x) => inArea(x, f)); if (a) n.set(a.id, (n.get(a.id) ?? 0) + 1) }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
  }
  const moved = new Map<string, string | undefined>()
  for (const a of before) if (!now.has(a.id)) moved.set(a.id, holder(m.sources.filter((s) => inArea(a, s.path)).map((s) => s.path)))
  const follow = (x: { area?: string; files?: string[] }): void => {
    if (!x.area) return
    const to = x.files?.length ? holder(x.files) : undefined
    if (now.has(x.area)) {
      // Its part is still there, but was cut smaller: what lay in it and does not any more goes where its files went.
      const [was, is] = [before, map.areas].map((l) => l.find((a) => a.id === x.area))
      if (to && was && is && x.files!.some((f) => inArea(was, f)) && !x.files!.some((f) => inArea(is, f))) x.area = to
      return
    }
    if (to ?? moved.get(x.area)) x.area = to ?? moved.get(x.area); else delete x.area
  }
  const set = (f: string) => m.evidence.aside.some((a) => f.startsWith(`${a}/`))
  // What a reading said of a folder that is no part any more, because it is only kept for reference, goes with it.
  map.features = map.features.filter((f) => !(f.by === 'reader' && f.area && !now.has(f.area) && f.files.length && f.files.every(set)))
  for (const x of [...map.features, ...map.removed]) follow(x)
  for (const q of map.questions) if (q.about && moved.get(q.about)) q.about = moved.get(q.about)
  return moved
}

// ── the same thing? ──────────────────────────────────────────────────────
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'your', 'its', 'all', 'one', 'own', 'support', 'management', 'handling', 'system'])
const stem = (w: string) => w.replace(/(ing|ers?|ed|es|s)$/, '')
export const wordsOf = (s: string): Set<string> => new Set((s.toLowerCase().normalize('NFKD').match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)).map(stem))
export function alike(a: Set<string>, b: Set<string>): number { if (!a.size || !b.size) return 0; let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.min(a.size, b.size) }
/** The same feature under another wording: the same id, the same words, or mostly the same words over the same files. */
export function sameFeature(a: { id?: string; name: string; files: string[] }, b: { id?: string; name: string; files: string[] }): boolean {
  if (a.id && a.id === b.id) return true
  const w = alike(wordsOf(a.name), wordsOf(b.name))
  if (w >= 1 && Math.min(wordsOf(a.name).size, wordsOf(b.name).size) >= 2) return true
  const share = a.files.filter((f) => b.files.includes(f)).length
  return share > 0 && (w >= 0.5 || (share === a.files.length && share === b.files.length && w > 0))
}

// ── in words ─────────────────────────────────────────────────────────────
export const STATE_WORDS: Record<FeatureState, string> = {
  works: 'Works (someone checked)', broken: 'Broken', partly: 'Partly built', built: 'Built, not checked', planned: 'Planned, no code yet', unsure: 'Unsure',
}
const STATE_ORDER: FeatureState[] = ['broken', 'partly', 'works', 'built', 'planned', 'unsure']
const one = (s: string | undefined) => sentence(s ?? '', 600)
const short = (list: string[], n: number) => `${list.slice(0, n).map((p) => `\`${p}\``).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`
export function renderMap(m: CodeMap, name: string): string {
  const out: string[] = ['<!-- Written from map.yaml by the hub. Change map.yaml or the project page; changes made here are lost. -->', '', `# ${one(name)}: the map`, '']
  out.push(m.summary ? m.summary.split(/\n{2,}/).map(one).join('\n\n') : 'Nobody has said yet what this is.', '')
  if (m.readAt) out.push(`Last read ${m.readAt.slice(0, 10)}${m.readHead ? ` at \`${m.readHead.slice(0, 8)}\`` : ''}${m.model ? ` by ${one(m.model)}` : ''}. A reading shows that code is there, not that it works.`, '')
  if (m.areas.length) {
    out.push('## The parts', '')
    for (const a of m.areas) out.push(`- **${one(a.name)}** (${short(a.paths, 6)}; ${a.files} ${a.files === 1 ? 'file' : 'files'}, ${a.lines.toLocaleString('en-US')} lines)${a.what ? `: ${one(a.what)}` : ''}${a.how ? `\n  ${one(a.how)}` : ''}`)
    out.push('')
  }
  if (m.features.length) {
    out.push('## What it does', '')
    for (const s of STATE_ORDER) {
      const list = m.features.filter((f) => f.state === s)
      if (!list.length) continue
      out.push(`### ${STATE_WORDS[s]}`, '')
      for (const f of list) out.push(`- **${one(f.name)}**${f.what ? `: ${one(f.what)}` : ''}${f.files.length ? ` (${short(f.files, 4)})` : ''}${f.note ? `\n  Note: ${one(f.note)}` : ''}`)
      out.push('')
    }
  }
  const open = m.plans.filter((p) => (p.state === 'current' || p.state === 'unsure') && p.open.length)
  if (open.length) {
    out.push('## Plans still open', '')
    for (const p of open) { out.push(`- **${one(p.title)}** (\`${p.path}\`)${p.says ? `: ${one(p.says)}` : ''}`); for (const o of p.open) out.push(`  - ${one(o)}`) }
    out.push('')
  }
  const said = m.questions.filter((q) => q.answer)
  if (said.length) { out.push('## What the owner said', ''); for (const q of said) out.push(`- ${one(q.ask)} ${one(q.answer)}`); out.push('') }
  return `${out.join('\n').trimEnd()}\n`
}
