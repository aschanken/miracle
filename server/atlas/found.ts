// Work that is already written down somewhere in a repository: what its plans leave open, unticked boxes in its notes,
// issues on GitHub, branches and stashes nobody finished, and TODOs in the code. Nothing here joins the project until
// a person keeps it, and what was kept or put aside is not listed again.
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { Actor, CodeState, FoundWork, MapPlan } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { findOnPathSync } from '../ophanim/workers/detect.ts'
import { looksSecret, refuse, sentence } from './clean.ts'
import type { Measured } from './facts.ts'
import { git, gitEnv, listTree, readBlobs } from './git.ts'
import { alike, hash8, wordsOf } from './mapfile.ts'

type Kind = FoundWork['kind']
type Item = FoundWork['items'][number]
const PER_GROUP = 40

// ── boxes in documents ───────────────────────────────────────────────────
const NOT_WORK = /template|checklist|(^|\/)(skills?|prompts?|agents|commands|rules|examples?|fixtures?|\.github|\.claude|\.cursor|\.agents?)\//i
const GUIDANCE = /(^|\/)(agents|claude|gemini|contributing|security|skill|code_of_conduct)\.[^/]+$/i
const NOTES = /(^|[/_. -])(notes?|ideas?|todos?|next|backlog|roadmap|tasks?|wishlist|punch-?list)([/_. -]|$)/i
const AHEAD = /\b(road ?map|to-?do|next|planned|plans?|later|coming|backlog|ideas|remaining|open)\b/i
/** Whether the open boxes of this document are somebody's work, not a form to fill in each time. */
export const holdsWork = (d: { path: string; record: boolean; plan?: boolean }): boolean =>
  !NOT_WORK.test(d.path) && !GUIDANCE.test(d.path) && !refuse(d.path) && Boolean(d.plan || d.record || NOTES.test(d.path) || /^readme\.\w+$/i.test(d.path))

/** Open `- [ ]` lines outside code, with the line each stands on. In a README only those under a heading about what is ahead. */
export function openBoxes(path: string, body: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  const readme = /^readme\.\w+$/i.test(path)
  let fenced = '', heading = ''
  body.split(/\r?\n/).forEach((l, i) => {
    const f = /^\s*(```+|~~~+)/.exec(l)
    if (f) { if (!fenced) fenced = f[1][0]; else if (fenced === f[1][0]) fenced = ''; return }
    if (fenced) return
    const h = /^#{1,6}\s+(.+)/.exec(l)
    if (h) { heading = h[1]; return }
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.+?)\s*$/.exec(l)
    if (!m || (readme && !AHEAD.test(heading))) return
    const text = sentence(m[1].replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/\*\*|__|`/g, ''), 240)
    // A blank left to fill in (`- [ ] <name>`, `- [ ] …`) is a form.
    if (/[\p{L}\p{N}]{2}/u.test(text)) out.push({ text, line: i + 1 })
  })
  return out
}

// ── marks in the code ────────────────────────────────────────────────────
const MARK = /(?:\/\/|#|\/\*|^\s*\*|--|<!--|^\s*;|^\s*%|"""|''')\s*(?:.*?[\s(])??(?:@|\*+\s*)?(TODO|FIXME|HACK|XXX)\b(\s*\([^)]{0,40}\))?(\s*[:\-–—]\s*|\s+)?(.*)$/
/** What a TODO in a comment says, or undefined when the word stands there for another reason. */
export function markIn(line: string): string | undefined {
  const m = MARK.exec(line.slice(0, 1000))
  if (!m) return undefined
  const [whole, tag, , gap = '', rest] = m
  // Not at the start of its comment: it counts only with a colon, so "see the TODO file" stays out.
  const first = /^\s*(?:\/\/+[!/]?|#+|\/\*+|\*|--+|<!--|;+|%+|"""|''')\s*(?:@|\*+\s*)?$/.test(whole.slice(0, whole.indexOf(tag)))
  if (!first && !gap.includes(':')) return undefined
  const text = sentence(rest.replace(/\s*(\*\/|-->|"""|''')\s*\}?\s*$/, ''), 220)
  return /[A-Za-z]{3}/.test(text) ? (tag === 'TODO' ? text : `${tag}: ${text}`) : undefined
}
const GOES_ON = /^\s*(?:\/\/+|#+|\*(?!\/)|--+|;+|%+)\s+(\S.*)$/
/** Every mark in one file, with the lines of comment that finish its sentence. */
export function marksIn(body: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  const lines = body.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (!/\b(TODO|FIXME|HACK|XXX)\b/.test(lines[i])) continue
    let text = markIn(lines[i])
    if (!text) continue
    const line = i + 1
    for (let k = 0; k < 3 && text.length < 160 && !/[.!?…)]$/.test(text); k++) {
      const more = GOES_ON.exec(lines[i + 1] ?? '')?.[1]
      if (!more || markIn(lines[i + 1])) break
      text = sentence(`${text} ${more.replace(/\s*(\*\/|-->)\s*$/, '')}`, 220)
      i++
    }
    out.push({ text, line })
  }
  return out
}
async function readMarks(root: string, m: Measured): Promise<Item[]> {
  if (!m.facts.head) return []
  const r = await git(root, ['grep', '-z', '-l', '-I', '-w', '-e', 'TODO', '-e', 'FIXME', '-e', 'HACK', '-e', 'XXX', m.facts.head, '--'], { timeout: 15_000 })
  const named = new Set(r.out.split('\0').map((l) => l.slice(l.indexOf(':') + 1)))
  const files = m.sources.filter((s) => named.has(s.path) && !refuse(s.path) && !/(^|\/)(fixtures|testdata|__fixtures__|__snapshots__)\//.test(s.path)).slice(0, 2000)
  const out: Item[] = []
  await readBlobs(root, files.map((f) => f.sha), (i, b) => {
    const { path } = files[i]
    const seen = new Map<string, number>()
    for (const { text, line } of marksIn(b.toString('utf8'))) {
      // The id follows the words, not the line, so it stays when code above it grows.
      const n = (seen.get(text) ?? 0) + 1
      seen.set(text, n)
      out.push({ id: `comments-${hash8(`${path}\0${text}\0${n}`)}`, text, line, path })
    }
  })
  // What someone meant to do before what someone was unsure of.
  const doubt = (x: Item) => Number(/^(XXX|HACK): /.test(x.text))
  return out.sort((a, b) => doubt(a) - doubt(b) || a.path!.localeCompare(b.path!) || a.line! - b.line!)
}

// ── issues ───────────────────────────────────────────────────────────────
export type GhRunner = (args: string[], timeoutMs: number) => Promise<{ ok: boolean; out: string }>
/** GitHub's own tool, signed in as the person it belongs to. Run away from the repository, so nothing in it is consulted. */
export const runGh: GhRunner = (args, timeoutMs) => new Promise((done) => {
  if (!findOnPathSync('gh')) { done({ ok: false, out: '' }); return }
  const sign: Record<string, string> = {}
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR']) if (process.env[k]) sign[k] = process.env[k]!
  execFile('gh', args, { cwd: tmpdir(), timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: gitEnv({ ...sign, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1', NO_COLOR: '1' }) }, (e, stdout) => done({ ok: !e, out: String(stdout ?? '') }))
})
const isGitHubName = (n: string) => /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/.test(n) && !/\/\.{1,2}$/.test(n)
function createIssues(gh: GhRunner): (repo: string) => Promise<Item[]> {
  const cache = new Map<string, { at: number; items: Promise<Item[]> }>()
  return (repo) => {
    const had = cache.get(repo)
    if (had && Date.now() - had.at < 600_000) return had.items
    const items = gh(['issue', 'list', `--repo=${repo}`, '--state=open', '--limit=200', '--json=number,title,url,updatedAt'], 8000).then((r): Item[] => {
      if (!r.ok) return []
      let rows: unknown
      try { rows = JSON.parse(r.out) } catch { return [] }
      return (Array.isArray(rows) ? rows : []).filter((x) => x && Number.isInteger(x.number) && typeof x.title === 'string').map((x) => ({
        id: `issues-${x.number}`, text: `${sentence(x.title, 200)} (#${x.number})`,
        ...(typeof x.url === 'string' && /^https:\/\/github\.com\/[\w./-]+$/.test(x.url) ? { url: x.url } : {}),
      }))
    }).catch(() => [])
    cache.set(repo, { at: Date.now(), items })
    if (cache.size > 200) cache.delete(cache.keys().next().value!)
    return items
  }
}

// ── all of it ────────────────────────────────────────────────────────────
export interface FoundInput { root: string; state: CodeState; measured: Measured; plans: MapPlan[]; /** `owner/name` and the host, when there is a remote */ remote?: { name: string; host?: string } }
export interface FoundService {
  list(project: string, input: FoundInput): Promise<FoundWork[]>
  keep(project: string, input: FoundInput, body: { items?: unknown; to?: unknown; list?: unknown }, actor: Actor): Promise<{ kept: number }>
  dismiss(project: string, input: FoundInput, items: unknown, actor: Actor): Promise<{ dismissed: number }>
  restore(project: string, items: unknown, actor: Actor): { restored: number }
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const day = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) || d.getTime() <= 0 ? '' : `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}` }
/** The words an item gets on the to-do list when the person did not choose their own: a branch's name alone is no task. */
const asTask = (kind: Kind, text: string) => (kind === 'branches' ? `Finish or drop the branch ${text}` : kind === 'stashes' ? `Take up or drop the stash “${text}”` : text)

export function createFound(core: Core, gh: GhRunner = runGh): FoundService {
  core.settings.define({ key: 'atlas.github', group: 'atlas', label: 'Show open GitHub issues', description: 'On a project whose repository is on GitHub, its open issues stand beside the other work found in it. They are asked for with the gh tool on this machine, as whoever is signed in there. Off: GitHub is never asked.', type: 'boolean', default: true })
  core.migrate('atlas.found.001', `CREATE TABLE atlas_found (project TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY (project, id));`)
  const issues = createIssues(gh)
  const put = core.db.prepare('INSERT INTO atlas_found (project,id,state,text,at,by) VALUES (?,?,?,?,?,?) ON CONFLICT(project,id) DO UPDATE SET state = excluded.state, at = excluded.at, by = excluded.by')
  const settled = (project: string) => core.db.prepare('SELECT id, state, text FROM atlas_found WHERE project = ?').all(project) as { id: string; state: string; text: string }[]
  /** What was kept or put aside; a plan's item also under other words, since each reading words it anew. */
  function isSettled(rows: { id: string; text: string }[]): (id: string, text: string) => boolean {
    const ids = new Set(rows.map((r) => r.id))
    const plans = rows.filter((r) => r.id.startsWith('plan-')).map((r) => ({ of: r.id.slice(0, r.id.lastIndexOf('-')), words: wordsOf(r.text) }))
    return (id, text) => ids.has(id) || (id.startsWith('plan-') && plans.some((p) => p.of === id.slice(0, id.lastIndexOf('-')) && alike(p.words, wordsOf(text)) >= 0.75))
  }

  /** Boxes and marks are read once a commit. */
  const read = new Map<string, Promise<{ boxes: Map<string, { text: string; line: number }[]>; marks: Item[] }>>()
  function written(root: string, m: Measured) {
    const key = `${root}\0${m.facts.head}`
    const had = read.get(key)
    if (had) return had
    const p = (async () => {
      const tree = new Map((await listTree(root, m.facts.head)).map((f) => [f.path, f]))
      const docs = m.facts.docs.filter((d) => holdsWork(d) && tree.has(d.path)).slice(0, 1500)
      const boxes = new Map<string, { text: string; line: number }[]>()
      const [marks] = await Promise.all([readMarks(root, m), readBlobs(root, docs.map((d) => tree.get(d.path)!.sha), (i, b) => { const l = openBoxes(docs[i].path, b.toString('utf8')); if (l.length) boxes.set(docs[i].path, l) })])
      return { boxes, marks }
    })()
    read.set(key, p)
    p.catch(() => read.delete(key))
    while (read.size > 16) read.delete(read.keys().next().value!)
    return p
  }
  function liveErrandBranches(project: string): Set<string> {
    const out = new Set<string>()
    try { for (const e of core.services.ophanim?.list?.({ project }) ?? []) if (e.branch && !['done', 'failed', 'stopped'].includes(e.state)) out.add(e.branch) } catch { /* no workers on this hub */ }
    return out
  }

  /** Every group whole, with nothing left out for being settled. */
  async function gather(project: string, x: FoundInput): Promise<FoundWork[]> {
    const { state, measured: m } = x
    const onGitHub = x.remote?.host === 'github.com' && isGitHubName(x.remote.name) && core.settings.get<boolean>('atlas.github') !== false
    const [{ boxes, marks }, asked] = await Promise.all([written(x.root, m), onGitHub ? issues(x.remote!.name) : []])
    const docs = new Map(m.facts.docs.map((d) => [d.path, d]))
    const out: FoundWork[] = []
    const standing = x.plans.filter((p) => (p.state === 'current' || p.state === 'unsure') && p.open.length)
    for (const p of standing) {
      const of = `plan-${hash8(p.path)}`
      out.push({ id: of, kind: 'plan', title: p.title, path: p.path, ...(p.written ? { at: p.written } : {}), items: p.open.map((text) => ({ id: `${of}-${hash8(text)}`, text: sentence(text, 240), path: p.path })) })
    }
    // A plan the map calls finished has no work left in its boxes, ticked or not.
    const over = new Set(x.plans.filter((p) => p.state === 'done' || p.state === 'dropped').map((p) => p.path))
    const lists: FoundWork[] = []
    for (const [path, list] of boxes) {
      if (over.has(path)) continue
      const said = (standing.find((p) => p.path === path)?.open ?? []).map(wordsOf)
      const seen = new Map<string, number>()
      const items = list.filter((b) => !said.some((w) => alike(w, wordsOf(b.text)) >= 0.75)).map((b) => { const n = (seen.get(b.text) ?? 0) + 1; seen.set(b.text, n); return { id: `list-${hash8(`${path}\0${b.text}\0${n}`)}`, text: b.text, line: b.line, path } })
      const d = docs.get(path)
      if (items.length) lists.push({ id: `list-of-${hash8(path)}`, kind: 'list', title: d?.title ?? path, path, ...(d?.at ? { at: d.at } : {}), items })
    }
    out.push(...lists.sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0) || a.path!.localeCompare(b.path!)))
    if (asked.length) out.push({ id: 'issues', kind: 'issues', title: `Open issues on GitHub`, items: asked })
    const live = liveErrandBranches(project)
    const branches = state.branches.filter((b) => !b.current && !live.has(b.name) && b.ahead > 0)
    if (branches.length) out.push({ id: 'branches', kind: 'branches', title: `Branches with work ${state.main ?? 'the main branch'} does not have`, at: branches[0].at, items: branches.map((b) => ({ id: `branches-${hash8(b.name)}`, text: `${b.name}: ${b.subject} (${plural(b.ahead, 'commit')}, last on ${day(b.at)})` })) })
    if (state.stashes.length) out.push({ id: 'stashes', kind: 'stashes', title: 'Changes set aside with git stash', at: state.stashes[0].at, items: state.stashes.map((s) => ({ id: `stashes-${hash8(`${s.subject}\0${s.at}`)}`, text: `${s.subject.replace(/^WIP on ([^:]+): [0-9a-f]{7,40} /, 'On $1, after: ')} (${day(s.at)})` })) })
    if (marks.length) out.push({ id: 'comments', kind: 'comments', title: 'Notes left in the code', items: marks })
    return out
  }
  async function open(project: string, x: FoundInput): Promise<FoundWork[]> {
    const groups = await gather(project, x)
    const gone = isSettled(settled(project))
    return groups.map((g) => ({ ...g, items: g.items.filter((i) => !gone(i.id, i.text)) })).filter((g) => g.items.length)
  }

  return {
    async list(project, x) {
      return (await open(project, x)).map((g) => (g.items.length > PER_GROUP ? { ...g, items: g.items.slice(0, PER_GROUP), more: g.items.length - PER_GROUP } : g))
    },
    async keep(project, x, body, actor) {
      const to = body.to ?? 'todo'
      if (to !== 'todo' && to !== 'step') throw new ToolError('Say where it goes: “todo” or “step”.', 400)
      const asked = (Array.isArray(body.items) ? body.items : []).map((i) => (typeof i === 'string' ? { id: i } : i)).filter((i): i is { id: string; text?: unknown } => i && typeof i.id === 'string').slice(0, 200)
      if (!asked.length) throw new ToolError('Say which items to keep.', 400)
      for (const i of asked) if (typeof i.text === 'string' && looksSecret(i.text)) throw new ToolError('That looks like a secret. Keep it in the Ark and write down its name here.', 400)
      const ladder = core.services.ladder
      if (!ladder || (to === 'todo' && !ladder.todos)) throw new ToolError('Projects are not running on this hub, so nothing can be kept.', 503)
      const groups = await open(project, x)
      // From here on nothing waits, so the same item sent twice is kept once.
      const gone = isSettled(settled(project))
      let kept = 0
      for (const want of asked) {
        const g = groups.find((y) => y.items.some((i) => i.id === want.id))
        const item = g?.items.find((i) => i.id === want.id)
        if (!g || !item || gone(item.id, item.text) || settled(project).some((r) => r.id === item.id)) continue
        const own = typeof want.text === 'string' ? want.text.replace(/\s+/g, ' ').trim().slice(0, 400) : ''
        const text = own || asTask(g.kind, item.text)
        const from = item.url ?? (item.path ? `\`${item.path}\`${item.line ? `, line ${item.line}` : ''}` : g.title)
        if (to === 'todo') ladder.todos.add(project, { text, ...(typeof body.list === 'string' && body.list.trim() ? { list: body.list.trim() } : {}) }, actor)
        else ladder.createNode(project, { title: text.length > 88 ? text.slice(0, 88).replace(/\s+\S*$/, '') : text, outcome: text, body: `Found in the repository: ${from}.` }, actor)
        put.run(project, item.id, 'kept', item.text, core.now(), actor.id)
        kept++
      }
      if (!kept) throw new ToolError('Those are not in the list any more. Load the page again.', 404)
      return { kept }
    },
    async dismiss(project, x, items, actor) {
      const ids = new Set((Array.isArray(items) ? items : []).filter((i): i is string => typeof i === 'string').slice(0, 2000))
      if (!ids.size) throw new ToolError('Say which items to put aside.', 400)
      let n = 0
      // A group's own id puts the whole group aside, the part past the first forty too.
      for (const g of await open(project, x)) for (const i of g.items) if (ids.has(i.id) || ids.has(g.id)) { put.run(project, i.id, 'dismissed', i.text, core.now(), actor.id); n++ }
      if (n) core.scroll.append({ type: 'code.found.dismissed', actor, project, summary: `Put ${n} found ${n === 1 ? 'thing' : 'things'} aside.`, data: { count: n } })
      return { dismissed: n }
    },
    restore(project, items, actor) {
      const ids = Array.isArray(items) ? items.filter((i): i is string => typeof i === 'string') : undefined
      let n = 0
      for (const r of settled(project)) if (r.state === 'dismissed' && (!ids || ids.includes(r.id))) { core.db.prepare('DELETE FROM atlas_found WHERE project = ? AND id = ?').run(project, r.id); n++ }
      if (n) core.scroll.append({ type: 'code.found.restored', actor, project, summary: `Brought ${n} found ${n === 1 ? 'thing' : 'things'} back.`, data: { count: n } })
      return { restored: n }
    },
  }
}
