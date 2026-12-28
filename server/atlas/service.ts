// What the project page shows of a codebase, and what a person may change on its map. The state of the repository is
// read live; what was measured is kept for one commit; the map is `.project/map.yaml`.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor, CodeCheckout, CodeFacts, CodeGlance, CodeMap, CodeView, FeatureState, MapArea, MapFeature, PlanState, Project, ReadingStatus, Resource } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { inArea, slugOf } from './areas.ts'
import type { CheckService } from './check.ts'
import { addressesOf, findCheckouts, lookAt, readmeOf, repoAt } from './checkouts.ts'
import { hide, hideProse, looksSecret, refuse, sentence } from './clean.ts'
import { NOTHING } from './evidence.ts'
import { FACTS_VERSION, homepageOf, hotFiles, measure, type Measured, resourcesOf, type SourceFile } from './facts.ts'
import type { FoundInput } from './found.ts'
import { cleanPath, git, isDir, isRepo, listTree, mainRemote, pool, readInside, real, say } from './git.ts'
import { isDocFile } from './languages.ts'
import { ALL_STATES, changeMap, hash8, loadMap, MapError, mapPath, peekMap, PLAN_STATES, recut, STATE_WORDS, type StoredMap, toCodeMap } from './mapfile.ts'
import { askFirst, type Reader } from './reader.ts'
import { isPrivate } from './adopt.ts'
import { newerThan, readGlance, readState, recentTouches, since } from './state.ts'

export interface Where { id: string; root: string; name: string }
export const NO_REPO = 'This project has no repository. Attach one to see its code here.'
const DAY = 864e5

/** A person who may change things here. What they write is kept as their word, so an agent may not write in their place. */
export function person(actor: Actor): void {
  if (actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
  if (actor.kind !== 'you') throw new ToolError('Only a person may change the map.', 403)
}
/** Put a section into a Remembrance page: the one under the same heading is replaced, everything else stays. */
export function putSection(page: string, heading: string, body: string): string {
  const head = `## ${heading.replace(/\s+/g, ' ').trim()}`
  const safe = body.trim().replace(/^(#{1,6})(?=\s)/gm, '\\$1')
  const parts = page.trimEnd().split(/\n(?=## )/)
  const i = parts.findIndex((p) => p.split('\n')[0].trim() === head)
  const text = `${head}\n\n${safe}\n`
  if (i >= 0) parts[i] = text; else if (page.trim()) parts.push(`\n${text}`); else return text
  return `${parts.map((p) => p.trimEnd()).join('\n\n')}\n`
}

export function createService(core: Core, deps: { reader: () => Reader; checks: () => CheckService; canRead: () => boolean; lookIn: () => string[] }) {
  core.migrate('atlas.001', `
    CREATE TABLE atlas_facts (root TEXT NOT NULL, head TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL, facts TEXT NOT NULL, sources TEXT NOT NULL, PRIMARY KEY (root, head));
    CREATE TABLE atlas_seen (project TEXT NOT NULL, person TEXT NOT NULL, head TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (project, person));`)
  core.migrate('atlas.002', "ALTER TABLE atlas_facts ADD COLUMN evidence TEXT NOT NULL DEFAULT '{}';")
  const ladder = () => { const l = core.services.ladder; if (!l) throw new ToolError('Projects are not running on this hub.', 503); return l }

  /** The project's folder, for someone who may open it; 404 when it is not a repository. */
  function where(id: string, actor?: Actor): Where {
    const p = ladder().get(id)
    if (!p) throw new ToolError(`Project not found: ${id}`, 404)
    if (actor && !ladder().canAccess(id, actor)) throw new ToolError('Only an owner or a member of this project may access it.', 403)
    const root = real(p.path)
    if (!isDir(root) || !isRepo(root)) throw new ToolError(NO_REPO, 404)
    return { id, root, name: p.name }
  }
  const headOf = (root: string) => say(root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])

  // ── facts, once a commit ──────────────────────────────────────────────
  const memory = new Map<string, Promise<Measured>>()
  function fromTable(root: string, head: string): Measured | undefined {
    const r = core.db.prepare('SELECT facts, sources, evidence FROM atlas_facts WHERE root = ? AND head = ? AND version = ?').get(root, head, FACTS_VERSION) as { facts: string; sources: string; evidence: string } | undefined
    if (!r) return undefined
    try { return { facts: JSON.parse(r.facts), sources: (JSON.parse(r.sources) as [string, string, number, string][]).map(([path, sha, lines, language]): SourceFile => ({ path, sha, lines, language })), evidence: { ...NOTHING, ...JSON.parse(r.evidence) } } } catch { return undefined }
  }
  function keep(root: string, m: Measured): void {
    core.db.prepare('INSERT INTO atlas_facts (root,head,version,at,facts,sources,evidence) VALUES (?,?,?,?,?,?,?) ON CONFLICT(root,head) DO UPDATE SET version = excluded.version, at = excluded.at, facts = excluded.facts, sources = excluded.sources, evidence = excluded.evidence')
      .run(root, m.facts.head, FACTS_VERSION, m.facts.at, JSON.stringify(m.facts), JSON.stringify(m.sources.map((s) => [s.path, s.sha, s.lines, s.language])), JSON.stringify(m.evidence))
    core.db.prepare('DELETE FROM atlas_facts WHERE root = ? AND head NOT IN (SELECT head FROM atlas_facts WHERE root = ? ORDER BY at DESC LIMIT 3)').run(root, root)
  }
  async function measured(root: string, head: string): Promise<Measured> {
    if (!head) return measure(root, head)
    const key = `${root}\0${head}`
    let p = memory.get(key)
    if (!p) {
      p = (async () => { const had = fromTable(root, head); if (had) return had; const m = await measure(root, head); keep(root, m); return m })()
      p.catch(() => memory.delete(key))
    }
    memory.delete(key); memory.set(key, p)
    while (memory.size > 24) memory.delete(memory.keys().next().value!)
    const m = await p
    // "Changed most in the last 90 days" moves with the calendar, not with the commit.
    if (Date.now() - Date.parse(m.facts.at) > DAY) {
      m.facts.at = core.now()
      m.facts.hot = await hotFiles(root, head, new Set(m.sources.map((s) => s.path)))
      keep(root, m)
    }
    return m
  }
  const readme = async (root: string, head: string): Promise<string> => (await readmeOf(root, await listTree(root, head)))?.text ?? ''

  // ── the map, as it is shown ───────────────────────────────────────────
  /** What stands in the map before anyone wrote one: the parts by size, and the first questions. */
  function begin(map: StoredMap, m: Measured, fresh: boolean): void {
    if (fresh) askFirst(map)
    if (!map.areas.length) recut(map, m)
  }
  const counts = new Map<string, { key: string; areas: MapArea[]; features: MapFeature[] }>()
  /** Sizes as they are at this commit, and how many commits touched each part and feature since it was read or written. */
  async function lively(root: string, head: string, map: StoredMap, m: Measured): Promise<CodeMap> {
    const out = toCodeMap(map)
    const key = `${head}\0${hash8(JSON.stringify([out.areas, out.features]))}`
    const had = counts.get(root)
    if (had?.key === key) return { ...out, areas: had.areas, features: had.features }
    const touches = head ? await recentTouches(root, head) : []
    const sources = m.sources
    const at = (iso: string | undefined) => Date.parse(iso ?? '') || Date.now()
    const range = async (readHead: string | undefined) => (readHead && head ? newerThan(root, readHead, head) : undefined)
    const sinceRead = new Map<string, Set<string> | undefined>()
    out.areas = await Promise.all(out.areas.map(async (a) => {
      let files = 0, lines = 0
      for (const s of sources) if (inArea(a, s.path)) { files++; lines += s.lines }
      const newer = await range(a.readHead)
      sinceRead.set(a.id, newer)
      const n = a.readAt ? touches.filter((t) => (newer ? newer.has(t.sha) : t.at > at(a.readAt)) && t.files.some((f) => inArea(a, f))).length : 0
      return { ...a, ...(files ? { files, lines } : {}), ...(n ? { changed: n } : {}) }
    }))
    const areas = new Map(out.areas.map((a) => [a.id, a]))
    out.features = out.features.map((f) => {
      const a = f.area ? areas.get(f.area) : undefined
      const newer = f.by === 'reader' && a?.readAt === f.at ? sinceRead.get(a.id) : undefined
      const mine = new Set(f.files)
      const n = mine.size ? touches.filter((t) => (newer ? newer.has(t.sha) : t.at > at(f.at)) && t.files.some((x) => mine.has(x))).length : 0
      return n ? { ...f, changed: n } : f
    })
    counts.set(root, { key, areas: out.areas, features: out.features })
    while (counts.size > 40) counts.delete(counts.keys().next().value!)
    return out
  }
  async function mapOf(w: Where, head: string, m: Measured): Promise<CodeMap> {
    const map = structuredClone(peekMap(w.root))
    begin(map, m, !existsSync(mapPath(w.root)))
    return lively(w.root, head, map, m)
  }

  async function view(id: string, actor: Actor): Promise<CodeView> {
    const w = where(id, actor)
    const head = await headOf(w.root)
    const seen = actor.kind === 'you' ? core.db.prepare('SELECT head, at FROM atlas_seen WHERE project = ? AND person = ?').get(id, actor.id.toLowerCase()) as { head: string; at: string } | undefined : undefined
    const [state, m, privateNotes, fresh] = await Promise.all([readState(w.root), measured(w.root, head), isPrivate(w.root), seen ? since(w.root, seen.head, head) : undefined])
    let map: CodeMap
    let reading: ReadingStatus = deps.reader().status(id)
    try { map = await mapOf(w, head, m) } catch (e) {
      if (!(e instanceof MapError)) throw e
      map = { areas: [], features: [], plans: [], questions: [] }
      reading = { state: 'failed', done: 0, total: 0, error: e.message }
    }
    const check = deps.checks().last(id)
    return { state, facts: m.facts, map, reading, ...(seen && fresh ? { since: { at: seen.at, head: seen.head, ...fresh } } : {}), ...(check ? { check } : {}), privateNotes, canRead: deps.canRead() }
  }
  async function markSeen(id: string, actor: Actor): Promise<{ at: string; head: string }> {
    const w = where(id, actor)
    const head = await headOf(w.root)
    const at = core.now()
    if (actor.kind === 'you' && head) core.db.prepare('INSERT INTO atlas_seen (project,person,head,at) VALUES (?,?,?,?) ON CONFLICT(project,person) DO UPDATE SET head = excluded.head, at = excluded.at').run(id, actor.id.toLowerCase(), head, at)
    return { at, head }
  }

  // ── the wall ──────────────────────────────────────────────────────────
  const glances = new Map<string, { at: number; glance: Promise<CodeGlance | undefined> }>()
  async function glance(actor: Actor): Promise<Record<string, CodeGlance>> {
    const out: Record<string, CodeGlance> = {}
    await pool((ladder().list(actor) as Project[]).filter((p) => p.path && isRepo(p.path)), 8, async (p) => {
      let had = glances.get(p.id)
      if (!had || Date.now() - had.at > 30_000) {
        const slow = new Promise<undefined>((r) => { setTimeout(() => r(undefined), 5000).unref() })
        had = { at: Date.now(), glance: Promise.race([readGlance(real(p.path)), slow]).catch(() => undefined) }
        glances.set(p.id, had)
      }
      const g = await had.glance
      if (!g) return
      const features: Partial<Record<FeatureState, number>> = {}
      try { for (const f of peekMap(real(p.path)).features) features[f.state] = (features[f.state] ?? 0) + 1 } catch { /* a map that cannot be read says so on its own page */ }
      out[p.id] = { ...g, ...(Object.keys(features).length ? { features } : {}), ...(deps.reader().status(p.id).state === 'reading' ? { reading: true } : {}) }
    })
    return out
  }
  let shelf: { key: string; at: number; list: Promise<CodeCheckout[]> } | undefined
  async function checkouts(path?: string, fresh = false): Promise<CodeCheckout[]> {
    const known = (ladder().list() as Project[]).map((p) => ({ id: p.id, name: p.name, path: p.path }))
    if (path !== undefined) return lookAt([await repoAt(path)], known, await addressesOf(known.map((k) => k.path).filter(Boolean)))
    const roots = deps.lookIn()
    const key = JSON.stringify([roots, known.map((k) => [k.id, k.path])])
    if (!fresh && shelf && shelf.key === key && Date.now() - shelf.at < 60_000) return shelf.list
    const list = lookAt(findCheckouts(roots), known)
    shelf = { key, at: Date.now(), list }
    list.catch(() => { shelf = undefined })
    return list
  }

  // ── one file ──────────────────────────────────────────────────────────
  const MAX_LINES = 2000, MAX_BYTES = 200 * 1024
  const wholeNumber = (v: unknown, what: string): number | undefined => { if (v === undefined || v === '') return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new ToolError(`${what} must be a line number, 1 or more.`, 400); return n }
  /** A tracked text file as it is on disk, with anything that looks secret hidden. */
  async function file(root: string, q: { path?: unknown; from?: unknown; to?: unknown }, most = MAX_LINES) {
    const path = cleanPath(q.path)
    if (!path) throw new ToolError('Say which file.', 400)
    if (refuse(path)) throw new ToolError('Files of this kind can hold keys or passwords, so they are never opened here.', 403)
    const row = (await git(root, ['ls-files', '-s', '-z', '--', path])).out.split('\0').find((l) => l.slice(l.indexOf('\t') + 1) === path)
    if (!row) throw new ToolError(`${path} is not a file git tracks here.`, 404)
    if (!row.startsWith('100')) throw new ToolError(`${path} is a link or another repository, not a file to read.`, 415)
    const b = readInside(root, path, 4 * 1024 * 1024)
    if (b === 'missing') throw new ToolError(`${path} is not on disk any more. It was deleted and that is not committed yet.`, 404)
    if (b === 'link') throw new ToolError(`${path} is a link, not a file to read.`, 415)
    if (b === 'large') throw new ToolError(`${path} is too large to show here.`, 415)
    if (b.subarray(0, 8192).includes(0)) throw new ToolError(`${path} is not text.`, 415)
    const clean = (isDocFile(path) ? hideProse : hide)(b.toString('utf8').replace(/^\uFEFF/, ''))
    const all = clean.text.replace(/\n$/, '').split('\n')
    const from = Math.min(wholeNumber(q.from, 'from') ?? 1, all.length)
    const wanted = Math.min(Math.max(wholeNumber(q.to, 'to') ?? all.length, from), all.length)
    let to = Math.min(wanted, from + most - 1)
    let text = all.slice(from - 1, to).join('\n')
    while (Buffer.byteLength(text) > MAX_BYTES && to > from) { to = from + Math.floor((to - from) / 2); text = all.slice(from - 1, to).join('\n') }
    return { path, text, from, to, lines: all.length, truncated: to < wanted, hidden: clean.hidden }
  }

  // ── what a person writes ──────────────────────────────────────────────
  const words = (v: unknown, what: string, max: number): string | undefined => {
    if (v === undefined) return undefined
    if (v === null) return ''
    if (typeof v !== 'string') throw new ToolError(`${what} must be text.`, 400)
    const t = v.trim()
    if (t.length > max) throw new ToolError(`${what} is too long; keep it under ${max} characters.`, 400)
    if (looksSecret(t)) throw new ToolError('That looks like a secret. Keep it in the Ark and write down its name here.', 400)
    return t
  }
  const quote = (s: string) => `“${s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s}”`
  /** Every change goes through here: checked, written in one step, told, and answered with the whole map. */
  async function edit(id: string, actor: Actor, fn: (map: StoredMap, ctx: { at: string; head: string; m: Measured; tracked: Set<string> }) => string): Promise<CodeMap> {
    person(actor)
    const w = where(id, actor)
    const head = await headOf(w.root)
    const [m, tree] = await Promise.all([measured(w.root, head), listTree(w.root, head)])
    const fresh = !existsSync(mapPath(w.root))
    const said = changeMap(w.root, w.name, (map) => { begin(map, m, fresh); return fn(map, { at: core.now(), head, m, tracked: new Set(tree.map((f) => f.path)) }) })
    core.scroll.append({ type: 'code.map.updated', actor, project: id, summary: `${said} on the map of ${w.name}.`, data: { name: w.name } })
    return mapOf(w, head, m)
  }
  const areaOf = (map: StoredMap, v: unknown): string | undefined => {
    if (v === null || v === '') return undefined
    if (typeof v !== 'string' || !map.areas.some((a) => a.id === v)) throw new ToolError('There is no such part on the map.', 400)
    return v
  }
  const stateOf = (v: unknown): FeatureState => { if (!ALL_STATES.includes(v as FeatureState)) throw new ToolError(`A feature is one of: ${ALL_STATES.join(', ')}.`, 400); return v as FeatureState }
  const filesOf = (v: unknown, tracked: Set<string>): string[] => {
    if (v === null) return []
    if (!Array.isArray(v) || v.length > 20) throw new ToolError('files must be a list of at most 20 paths.', 400)
    return [...new Set(v.map((x) => { const p = cleanPath(x, 'file'); if (!tracked.has(p)) throw new ToolError(`There is no committed file ${p || String(x)} in this repository.`, 400); return p }))]
  }
  function set<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | '' | undefined): void { if (v === '' || v === undefined) delete o[k]; else o[k] = v as T[K] }

  const edits = {
    summary: (id: string, b: Record<string, unknown>, actor: Actor) => edit(id, actor, (map) => {
      const t = words(b.summary, 'The summary', 3000)
      if (t === undefined) throw new ToolError('Send a summary.', 400)
      set(map, 'summary', t); set(map, 'summaryBy', t ? 'you' : undefined)
      return t ? 'Rewrote what it is' : 'Cleared what it is'
    }),
    area: (id: string, area: string, b: Record<string, unknown>, actor: Actor) => edit(id, actor, (map, { at, head }) => {
      const a = map.areas.find((x) => x.id === area)
      if (!a) throw new ToolError('There is no such part on the map.', 404)
      const name = words(b.name, 'The name', 60), what = words(b.what, 'What it is', 2000), how = words(b.how, 'How it works', 4000)
      if (name === undefined && what === undefined && how === undefined) throw new ToolError('Send a name, what or how.', 400)
      if (name === '') throw new ToolError('A part needs a name.', 400)
      if (name) a.name = name
      if (what !== undefined) set(a, 'what', what)
      if (how !== undefined) set(a, 'how', how)
      a.by = 'you'; a.readAt = at; if (head) a.readHead = head
      return `Described ${quote(a.name)}`
    }),
    addFeature: (id: string, b: Record<string, unknown>, actor: Actor) => edit(id, actor, (map, { at, tracked }) => {
      const name = words(b.name, 'The name', 80)
      if (!name) throw new ToolError('A feature needs a name.', 400)
      const base = slugOf(name) || `f-${hash8(name)}`
      map.removed = map.removed.filter((r) => r.id !== base && r.name.toLowerCase() !== name.toLowerCase())
      let fid = base
      for (let n = 2; map.features.some((f) => f.id === fid) || map.removed.some((r) => r.id === fid); n++) fid = `${base}-${n}`
      const area = b.area === undefined ? undefined : areaOf(map, b.area), note = words(b.note, 'The note', 2000)
      map.features.push({ id: fid, name, what: words(b.what, 'What it is', 1000) ?? '', state: b.state === undefined ? 'unsure' : stateOf(b.state), ...(area ? { area } : {}), files: b.files === undefined ? [] : filesOf(b.files, tracked), ...(note ? { note } : {}), by: 'you', at })
      return `Added ${quote(name)}`
    }),
    feature: (id: string, feature: string, b: Record<string, unknown>, actor: Actor) => edit(id, actor, (map, { at, tracked }) => {
      const f = map.features.find((x) => x.id === feature)
      if (!f) throw new ToolError('There is no such feature on the map any more. Load the page again.', 404)
      const name = words(b.name, 'The name', 80), what = words(b.what, 'What it is', 1000), note = words(b.note, 'The note', 2000)
      if (![b.name, b.what, b.note, b.state, b.area, b.files].some((v) => v !== undefined)) throw new ToolError('Send what to change: name, what, state, area, files or note.', 400)
      if (name === '') throw new ToolError('A feature needs a name.', 400)
      const state = b.state === undefined ? undefined : stateOf(b.state)
      const files = b.files === undefined ? undefined : filesOf(b.files, tracked)
      if (b.area !== undefined) set(f, 'area', areaOf(map, b.area))
      if (name) f.name = name
      if (what !== undefined) f.what = what
      if (note !== undefined) set(f, 'note', note)
      if (files) f.files = files
      // The reason belonged to the state a reading gave it, not to the one a person gives it.
      if (state && state !== f.state) { f.state = state; delete f.why }
      f.by = 'you'; f.at = at
      return state ? `Marked ${quote(f.name)} as ${STATE_WORDS[state].toLowerCase()}` : `Changed ${quote(f.name)}`
    }),
    dropFeature: (id: string, feature: string, actor: Actor) => edit(id, actor, (map) => {
      const f = map.features.find((x) => x.id === feature)
      if (!f) throw new ToolError('There is no such feature on the map any more. Load the page again.', 404)
      map.features = map.features.filter((x) => x !== f)
      map.removed = [...map.removed.filter((r) => r.id !== f.id), { id: f.id, name: f.name, ...(f.area ? { area: f.area } : {}), files: f.files }].slice(-400)
      return `Removed ${quote(f.name)}`
    }),
    plan: (id: string, plan: string, b: Record<string, unknown>, actor: Actor) => edit(id, actor, (map, { at }) => {
      const p = map.plans.find((x) => x.id === plan)
      if (!p) throw new ToolError('There is no such plan on the map.', 404)
      if (!PLAN_STATES.includes(b.state as PlanState)) throw new ToolError(`A plan is one of: ${PLAN_STATES.join(', ')}.`, 400)
      p.state = b.state as PlanState; p.by = 'you'; p.at = at
      return `Marked the plan ${quote(p.title)} as ${p.state}`
    }),
    async question(id: string, question: string, b: Record<string, unknown>, actor: Actor): Promise<CodeMap> {
      const answer = words(b.answer, 'The answer', 2000)
      if (!answer && b.skip !== true) throw new ToolError('Send an answer, or {"skip": true}.', 400)
      let ask = '', before: string | undefined
      const map = await edit(id, actor, (m, { at }) => {
        const q = m.questions.find((x) => x.id === question)
        if (!q) throw new ToolError('That question is not asked any more. Load the page again.', 404)
        ask = q.ask; before = q.answer
        if (answer) { q.answer = answer; q.answeredAt = at; delete q.skipped } else q.skipped = true
        return answer ? `Answered ${quote(q.ask)}` : `Skipped ${quote(q.ask)}`
      })
      if (answer) remember(id, question, ask, answer, before, actor)
      return map
    },
  }
  /** An answer is told to everyone who works on the project: it goes where the Senior and the workers look. */
  function remember(id: string, question: string, ask: string, answer: string, before: string | undefined, actor: Actor): void {
    const l = ladder()
    const put = (subject: string, heading: string) => { const page = l.remembrance.read(id, subject, actor); l.remembrance.write(id, subject, putSection(typeof page === 'string' ? page : '', heading, answer), actor) }
    try {
      put('owner-answers', ask)
      if (question === 'must-not-break') put('guardrails', 'What must not break')
      if (question === 'next') {
        const goal = (s: string) => sentence(s, 300)
        const goals: string[] = l.get(id)?.goals ?? []
        const next = [...goals.filter((g) => !(before && g === goal(before))), goal(answer)]
        if (!goals.includes(goal(answer))) l.updateProject(id, { goals: next }, actor)
      }
    } catch (e) { console.error('[atlas] an answer is on the map but could not be written to Remembrance', e) }
  }

  // ── for the other parts of the hub ────────────────────────────────────
  async function foundInput(w: Where): Promise<FoundInput> {
    const head = await headOf(w.root)
    const [state, m, remote] = await Promise.all([readState(w.root), measured(w.root, head), mainRemote(w.root)])
    let plans: CodeMap['plans'] = []
    try { plans = peekMap(w.root).plans } catch { /* the page says what is wrong with the map; the rest is still found */ }
    return { root: w.root, state, measured: m, plans, ...(remote ? { remote } : {}) }
  }
  async function foundResources(id: string): Promise<(Resource & { from: string })[]> {
    let w: Where
    try { w = where(id) } catch { return [] }
    const head = await headOf(w.root)
    const [m, remote, homepage] = await Promise.all([measured(w.root, head), mainRemote(w.root), homepageOf(w.root, head)])
    return resourcesOf(m.facts, { path: w.root, ...(remote ? { remote } : {}), ...(homepage ? { homepage } : {}) })
  }
  /** Where the project stands, in a few lines, for the Senior's prompt: from the map and the to-do list, nothing opened. */
  function briefing(id: string, max = 1400): string {
    const out: string[] = []
    try {
      const w = where(id)
      const map = peekMap(w.root)
      if (map.summary) out.push(sentence(map.summary, 520))
      const unsure = map.features.filter((f) => f.state !== 'works')
      const order: FeatureState[] = ['broken', 'partly', 'planned', 'unsure', 'built']
      for (const s of order) {
        const l = unsure.filter((f) => f.state === s)
        if (l.length) out.push(`${STATE_WORDS[s]}: ${l.slice(0, s === 'built' ? 8 : 10).map((f) => sentence(f.name, 60)).join('; ')}${l.length > (s === 'built' ? 8 : 10) ? `; and ${l.length - (s === 'built' ? 8 : 10)} more` : ''}`)
      }
    } catch { /* no repository, or a map that cannot be read */ }
    try {
      const now = (core.services.ladder?.todos?.list(id)?.lists ?? []).find((l: { name: string }) => l.name.toLowerCase() === 'now')?.items.filter((i: { done: boolean }) => !i.done) ?? []
      if (now.length) out.push(`On the to-do list for now: ${now.slice(0, 8).map((i: { text: string }) => sentence(i.text, 120)).join('; ')}${now.length > 8 ? `; and ${now.length - 8} more` : ''}`)
    } catch { /* no list */ }
    let text = ''
    for (const l of out) { if (text.length + l.length + 1 > max) { const room = max - text.length - 1; if (room > 80) text += `${sentence(l, room)}\n`; break } text += `${l}\n` }
    return text.trimEnd()
  }

  return { where, headOf, measured, readme, begin, view, markSeen, glance, checkouts, file, edits, foundInput, foundResources, briefing, mapOf, forget: () => { shelf = undefined; glances.clear() } }
}
export type AtlasService = ReturnType<typeof createService>
export type { CodeFacts }
export { loadMap }
