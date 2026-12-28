// A repository as it stands this moment, read live with a handful of git calls side by side and never stored.
import type { CodeBranch, CodeCommit, CodeGlance, CodeState } from '../../shared/types.ts'
import { sentence } from './clean.ts'
import { git, isSha, iso, mainRemote, pool, real, say } from './git.ts'

const SEP = '\x1f'
const COMMIT = `--format=%H${SEP}%s${SEP}%an${SEP}%ct`
export const readCommits = (out: string): CodeCommit[] => out.split('\0').map((l) => l.replace(/^\n/, '')).filter(Boolean).map((l) => {
  const [sha, subject, author, at] = l.split(SEP)
  return { sha, subject: sentence(subject, 200), author: author ?? '', at: iso(at) }
})

interface Status { head: string; branch?: string; detached: boolean; upstream?: string; ahead?: number; behind?: number; dirty: CodeState['dirty']; count: number }
export async function readStatus(repo: string, untracked = true): Promise<Status> {
  const r = await git(repo, ['status', '--porcelain=v2', '--branch', '-z', `--untracked-files=${untracked ? 'normal' : 'no'}`, '--ignore-submodules=dirty'], { timeout: 15_000 })
  const s: Status = { head: '', detached: false, dirty: [], count: 0 }
  const parts = r.out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const l = parts[i]
    if (!l) continue
    if (l.startsWith('# branch.oid ')) { const v = l.slice(13); s.head = isSha(v) ? v : '' } else if (l.startsWith('# branch.head ')) { const v = l.slice(14); if (v === '(detached)') s.detached = true; else s.branch = v } else if (l.startsWith('# branch.upstream ')) s.upstream = l.slice(18)
    else if (l.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(l); if (m) { s.ahead = Number(m[1]); s.behind = Number(m[2]) } } else if (!l.startsWith('#')) {
      s.count++
      const kind = l[0]
      let path = '', state: CodeState['dirty'][number]['state'] = 'changed'
      if (kind === '?') { path = l.slice(2); state = 'new' } else if (kind === '1' || kind === 'u') {
        const f = l.split(' ')
        path = f.slice(kind === '1' ? 8 : 10).join(' ')
        state = /D/.test(f[1]) ? 'deleted' : /^A/.test(f[1]) ? 'new' : 'changed'
      } else if (kind === '2') { path = l.split(' ').slice(9).join(' '); state = 'renamed'; i++ /* the old name follows */ }
      if (path && s.dirty.length < 200) s.dirty.push({ path, state })
    }
  }
  return s
}

/** The branch the others are measured against, by its short name and its full ref. */
async function mainBranch(repo: string, branch: string | undefined, refs: Set<string>): Promise<{ name: string; ref: string } | undefined> {
  const origin = (await say(repo, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])).replace(/^refs\/remotes\/origin\//, '')
  for (const n of [origin, 'main', 'master', 'trunk', 'develop'].filter(Boolean)) if (refs.has(n)) return { name: n, ref: `refs/heads/${n}` }
  if (origin) return { name: origin, ref: `refs/remotes/origin/${origin}` }
  return branch && refs.has(branch) ? { name: branch, ref: `refs/heads/${branch}` } : undefined
}

const BRANCH = `--format=%(refname)${SEP}%(committerdate:unix)${SEP}%(contents:subject)`
async function readBranches(repo: string, branch: string | undefined): Promise<{ main?: string; branches: CodeBranch[]; merged: number }> {
  const names = (await say(repo, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])).split('\n').filter(Boolean)
  const main = await mainBranch(repo, branch, new Set(names))
  if (!main) return { branches: [], merged: 0 }
  const [open, done] = await Promise.all([
    git(repo, ['for-each-ref', `--no-merged=${main.ref}`, '--sort=-committerdate', '--count=40', BRANCH, 'refs/heads/']),
    say(repo, ['for-each-ref', `--merged=${main.ref}`, '--format=%(refname:lstrip=2)', 'refs/heads/']),
  ])
  const rows = open.out.split('\n').filter(Boolean).map((l) => l.split(SEP))
  // One call for all of them where git is new enough (2.41), else one call each.
  const counts = new Map<string, [number, number]>()
  if (rows.length) {
    const all = await git(repo, ['for-each-ref', `--no-merged=${main.ref}`, '--sort=-committerdate', '--count=40', `--format=%(refname)${SEP}%(ahead-behind:${main.ref})`, 'refs/heads/'], { timeout: 8000 })
    if (all.ok) for (const l of all.out.split('\n').filter(Boolean)) { const [ref, ab] = l.split(SEP); const [a, b] = ab.split(' ').map(Number); counts.set(ref, [a, b]) }
    else await pool(rows, 8, async ([ref]) => { const m = /^(\d+)\s+(\d+)$/.exec(await say(repo, ['rev-list', '--left-right', '--count', `${ref}...${main.ref}`, '--'])); if (m) counts.set(ref, [Number(m[1]), Number(m[2])]) })
  }
  const trees = await worktrees(repo)
  const here = real(repo)
  const branches = rows.map(([ref, at, subject]): CodeBranch => {
    const name = ref.replace(/^refs\/heads\//, '')
    const [ahead, behind] = counts.get(ref) ?? [0, 0]
    const wt = trees.find((t) => t.branch === name && real(t.path) !== here)
    return { name, at: iso(at), subject: sentence(subject, 200), ahead, behind, ...(name === branch ? { current: true } : {}), ...(wt ? { worktree: wt.path } : {}) }
  })
  return { main: main.name, branches, merged: done.split('\n').filter((n) => n && n !== main.name).length }
}

export interface Worktree { path: string; branch?: string; prunable?: boolean }
/** Every checkout of this repository, the main one first. */
export async function worktrees(repo: string): Promise<Worktree[]> {
  const out: Worktree[] = []
  for (const block of (await say(repo, ['worktree', 'list', '--porcelain'])).split(/\n\n+/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    if (path) out.push({ path, ...(/^branch refs\/heads\/(.+)$/m.exec(block) ? { branch: /^branch refs\/heads\/(.+)$/m.exec(block)![1] } : {}), ...(/^prunable/m.test(block) ? { prunable: true } : {}) })
  }
  return out
}
export const extraWorktrees = (list: Worktree[]): number => list.slice(1).filter((w) => !w.prunable).length

const WEEK = 7 * 864e5
export async function readState(repo: string): Promise<CodeState> {
  const st = await readStatus(repo)
  const at = st.head ? ['HEAD'] : undefined
  const [log, count, stash, br, remote, tag, trees, weekly] = await Promise.all([
    at ? git(repo, ['log', '-z', '-n', '10', COMMIT, 'HEAD', '--']) : undefined,
    at ? say(repo, ['rev-list', '--count', 'HEAD', '--'], { timeout: 15_000 }) : '0',
    git(repo, ['stash', 'list', '-z', `--format=%gd${SEP}%gs${SEP}%ct`]),
    readBranches(repo, st.branch),
    mainRemote(repo),
    at ? say(repo, ['describe', '--tags', '--long', '--abbrev=40', 'HEAD']) : '',
    worktrees(repo),
    at ? say(repo, ['log', `--since=${new Date(Date.now() - 26 * WEEK).toISOString()}`, '--format=%ct', 'HEAD', '--'], { timeout: 15_000 }) : '',
  ])
  const weeks = new Array<number>(26).fill(0)
  for (const t of weekly.split('\n').filter(Boolean)) { const i = 25 - Math.floor((Date.now() - Number(t) * 1000) / WEEK); if (i >= 0 && i < 26) weeks[i]++; else if (i >= 26) weeks[25]++ }
  const t = /^(.+)-(\d+)-g[0-9a-f]+$/.exec(tag)
  const tagAt = t ? await say(repo, ['log', '-n', '1', '--format=%ct', `refs/tags/${t[1]}`, '--']) : ''
  return {
    head: st.head, ...(st.branch ? { branch: st.branch } : {}), ...(br.main ? { main: br.main } : {}), ...(st.detached ? { detached: true } : {}),
    ...(st.upstream ? { upstream: st.upstream } : {}), ...(st.ahead !== undefined ? { ahead: st.ahead } : {}), ...(st.behind !== undefined ? { behind: st.behind } : {}),
    dirty: st.dirty, dirtyCount: st.count,
    stashes: stash.out.split('\0').map((l) => l.replace(/^\n/, '')).filter(Boolean).slice(0, 40).map((l) => { const [ref, subject, when] = l.split(SEP); return { ref, subject: sentence(subject, 200), at: iso(when) } }),
    commits: log?.ok ? readCommits(log.out) : [], commitCount: Number(count) || 0,
    branches: br.branches, mergedBranches: br.merged, worktrees: extraWorktrees(trees),
    ...(remote ? { remote: { name: remote.name, ...(remote.url ? { url: remote.url } : {}) } } : {}),
    ...(t && tagAt ? { tag: { name: t[1], at: iso(tagAt), since: Number(t[2]) } } : {}),
    weeks,
  }
}

/** The line on the wall: two calls. */
export async function readGlance(repo: string): Promise<CodeGlance> {
  const [st, log] = await Promise.all([readStatus(repo), git(repo, ['log', '-z', '-n', '1', COMMIT, 'HEAD', '--'])])
  const last = log.ok ? readCommits(log.out)[0] : undefined
  return { ...(st.branch ? { branch: st.branch } : {}), ...(last ? { lastCommit: { at: last.at, subject: last.subject } } : {}), dirty: st.count, ...(st.ahead !== undefined ? { ahead: st.ahead } : {}) }
}

/** What is new since `old`: undefined when that commit is no longer part of this history. */
export async function since(repo: string, old: string, head: string): Promise<{ commits: CodeCommit[]; count: number } | undefined> {
  if (!isSha(old) || !isSha(head)) return undefined
  if (old === head) return { commits: [], count: 0 }
  if (!(await git(repo, ['merge-base', '--is-ancestor', old, head])).ok) return undefined
  const [log, n] = await Promise.all([git(repo, ['log', '-z', '-n', '20', COMMIT, `${old}..${head}`, '--']), say(repo, ['rev-list', '--count', `${old}..${head}`, '--'])])
  return { commits: readCommits(log.out), count: Number(n) || 0 }
}

// ── what moved under the map ─────────────────────────────────────────────
interface Touch { sha: string; at: number; files: string[] }
const touches = new Map<string, Promise<Touch[]>>()
/** The newest commits and the files each touched, kept for one head. */
export function recentTouches(repo: string, head: string): Promise<Touch[]> {
  const key = `${repo}\0${head}`
  const had = touches.get(key)
  if (had) return had
  const p = git(repo, ['log', '--no-merges', '--no-renames', '-n', '1200', '--format=%x01%H %ct', '--name-only', '-z', head, '--'], { timeout: 15_000 }).then((r) => r.out.split('\x01').slice(1).map((chunk): Touch => {
    const [h, ...files] = chunk.split('\0')
    const [sha, at] = h.trim().split(' ')
    return { sha, at: Number(at) * 1000, files: files.map((f) => f.replace(/^\n+/, '')).filter(Boolean) }
  }))
  touches.set(key, p)
  p.catch(() => touches.delete(key))
  while (touches.size > 16) touches.delete(touches.keys().next().value!)
  return p
}
const ranges = new Map<string, Promise<Set<string> | undefined>>()
/** The commits `head` has that `old` lacks; undefined when `old` is gone. */
export function newerThan(repo: string, old: string, head: string): Promise<Set<string> | undefined> {
  if (old === head) return Promise.resolve(new Set())
  const key = `${repo}\0${old}\0${head}`
  const had = ranges.get(key)
  if (had) return had
  const p = isSha(old) && isSha(head) ? git(repo, ['rev-list', '-n', '1500', `${old}..${head}`, '--']).then((r) => (r.ok ? new Set(r.out.split('\n').filter(Boolean)) : undefined)) : Promise.resolve(undefined)
  ranges.set(key, p)
  while (ranges.size > 200) ranges.delete(ranges.keys().next().value!)
  return p
}
