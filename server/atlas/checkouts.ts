// The checkouts on this machine that could become a project. Clones of one history are one entry, worktrees are
// counted on their main checkout, and a repository that is slow or broken is listed with what is known of it.
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { CodeCheckout } from '../../shared/types.ts'
import { firstParagraph } from '../scriptorium/discover.ts'
import { ToolError } from '../core/tools.ts'
import { refuse, sentence } from './clean.ts'
import { expand, git, iso, isDir, isRepo, listTree, mainRemote, pool, readBlob, real, say, worktreeOf, type TreeFile } from './git.ts'
import { isSource, languageOf } from './languages.ts'
import { extraWorktrees, readStatus, worktrees } from './state.ts'

const SLOW_MS = 5000
export interface Known { id: string; name: string; path: string }
interface Look extends CodeCheckout { root?: string; remoteBase?: string; /** the address set for it, and those of its last commits */ me?: string; authors?: Set<string> }

/** README at the top, as committed. */
export async function readmeOf(repo: string, tree: TreeFile[]): Promise<{ path: string; text: string } | undefined> {
  const f = tree.filter((x) => /^readme(\.(md|mdx|rst|txt))?$/i.test(x.path) && x.size < 1_000_000).sort((a, b) => Number(!/\.md$/i.test(a.path)) - Number(!/\.md$/i.test(b.path)))[0]
  if (!f || refuse(f.path)) return undefined
  const b = await readBlob(repo, f.sha)
  return b ? { path: f.path, text: b.toString('utf8') } : undefined
}
export const aboutOf = (text: string, max = 220): string => sentence(firstParagraph(text, max), max)

/** Everything worth knowing about one checkout, filled in piece by piece so a slow one still says something. */
async function look(dir: string): Promise<Look> {
  const out: Look = { path: dir, name: basename(dir), commits: 0, dirty: 0, files: 0, languages: [], clones: [], worktrees: 0, mine: true }
  const work = async () => {
    const head = await say(dir, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
    await Promise.all([
      readStatus(dir).then((s) => { if (s.branch) out.branch = s.branch; out.dirty = s.count }),
      mainRemote(dir).then((r) => { if (r) { if (r.host) out.remote = r.name; out.remoteBase = r.name.split('/').pop() } }),
      worktrees(dir).then((w) => { out.worktrees = extraWorktrees(w) }),
      listTree(dir, head).then(async (tree) => {
        out.files = tree.length
        const size = new Map<string, number>()
        for (const f of tree) if (isSource(f.path) && f.size < 1_000_000) { const l = languageOf(f.path)!; size.set(l, (size.get(l) ?? 0) + Math.max(1, f.size)) }
        out.languages = [...size].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l]) => l)
        const readme = head ? await readmeOf(dir, tree) : undefined
        const about = readme && aboutOf(readme.text)
        if (about) out.about = about
      }),
      ...(head ? [
        git(dir, ['log', '-n', '1', '--format=%ct\x1f%s', 'HEAD', '--']).then((r) => { const [at, subject] = r.out.trim().split('\x1f'); if (r.ok && at) out.lastCommit = { at: iso(at), subject: sentence(subject, 200) } }),
        say(dir, ['rev-list', '--count', 'HEAD', '--']).then((n) => { out.commits = Number(n) || 0 }),
        say(dir, ['rev-list', '--max-parents=0', 'HEAD', '--']).then((r) => { out.root = r.split('\n').filter(Boolean).pop() }),
        Promise.all([say(dir, ['config', 'user.email']), say(dir, ['log', '-n', '300', '--format=%ae', 'HEAD', '--'])]).then(([me, them]) => { out.me = me.toLowerCase(); out.authors = new Set(them.toLowerCase().split('\n').filter(Boolean)) }),
      ] : []),
    ])
  }
  await Promise.race([work().catch((e) => console.error('[atlas] could not look at', dir, e)), new Promise<void>((r) => { setTimeout(r, SLOW_MS).unref() })])
  return { ...out }
}

/** The direct children of these folders that are the top of a checkout, links followed, each once. */
export function findCheckouts(roots: string[]): string[] {
  const seen = new Set<string>()
  for (const r of roots) {
    let names: string[] = []
    const base = real(r)
    try { names = readdirSync(base).sort() } catch { continue }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue
      const dir = real(join(base, n))
      if (seen.has(dir) || !isDir(dir) || !isRepo(dir) || worktreeOf(dir)) continue
      seen.add(dir)
    }
  }
  return [...seen]
}

/** The addresses the owner commits with in these folders, as git is told there. */
export async function addressesOf(dirs: string[]): Promise<Set<string>> {
  const all = await pool(dirs.filter(isRepo).slice(0, 60), 8, (d) => say(d, ['config', 'user.email']))
  return new Set(all.map((a) => a.toLowerCase()).filter(Boolean))
}
/** Whether the owner works in it. One where git knows no address is theirs only when its commits carry one they use elsewhere here. */
function isMine(l: Look, addresses: Set<string>): boolean {
  if (!l.authors) return l.mine
  return l.me ? l.authors.has(l.me) : [...addresses].some((a) => l.authors!.has(a))
}

const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const when = (c: CodeCheckout) => (c.lastCommit ? Date.parse(c.lastCommit.at) : 0)
export async function lookAt(dirs: string[], projects: Known[], addresses = new Set<string>()): Promise<CodeCheckout[]> {
  const byPath = new Map(projects.map((p) => [real(p.path), p]))
  const looks = await pool(dirs, 8, look)
  const known = new Set([...addresses, ...looks.map((l) => l.me).filter((m): m is string => !!m)])
  for (const l of looks) l.mine = isMine(l, known)
  const groups = new Map<string, Look[]>()
  for (const l of looks) { const p = byPath.get(l.path); if (p) l.project = p.id; const k = l.root ?? l.path; groups.set(k, [...(groups.get(k) ?? []), l]) }
  const out: CodeCheckout[] = []
  for (const g of groups.values()) {
    const names = new Set([...g.map((x) => x.remoteBase), ...g.map((x) => byPath.get(x.path)?.name)].filter(Boolean).map((n) => bare(n!)))
    const rank = (x: Look) => (x.project ? 0 : names.has(bare(x.name)) ? 1 : 2)
    const [first, ...others] = g.sort((a, b) => rank(a) - rank(b) || when(b) - when(a) || a.path.localeCompare(b.path))
    const { root: _r, remoteBase: _b, me: _m, authors: _a, ...entry } = first
    out.push({
      ...entry, worktrees: g.reduce((n, x) => n + x.worktrees, 0),
      clones: others.map((o) => ({ path: o.path, ...(o.branch ? { branch: o.branch } : {}), ...(o.lastCommit ? { at: o.lastCommit.at } : {}) })),
    })
  }
  return out.sort((a, b) => Number(b.mine) - Number(a.mine) || when(b) - when(a) || a.name.localeCompare(b.name))
}

/** The folder a person named, as the top of a repository; a plain sentence when it is not one. */
export async function repoAt(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) throw new ToolError('Say which folder: its full path, like ~/workspace/talent.', 400)
  const given = raw.trim()
  if (!given.startsWith('/') && !given.startsWith('~')) throw new ToolError('Give the full path of the folder, starting with / or ~.', 400)
  const dir = real(expand(given))
  if (!isDir(dir)) throw new ToolError(`There is no folder at ${given}.`, 400)
  const main = worktreeOf(dir)
  if (main) throw new ToolError(`${given} is a worktree of ${main}. Add that one instead; its worktrees come with it.`, 400)
  if (!isRepo(dir)) {
    const top = await say(dir, ['rev-parse', '--show-toplevel'])
    throw new ToolError(top ? `${given} is a folder inside the repository at ${top}. Add that one instead.` : `${given} is not a git repository.`, 400)
  }
  return dir
}
