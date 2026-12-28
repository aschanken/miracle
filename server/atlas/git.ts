// The one way the Atlas talks to a repository. Every call is `execFile` with an argument list (never a shell), with
// no lock taken, no prompt, no network, no hook and no helper program from the repository's own configuration, a time
// limit, and at most a handful running at once. Nothing here changes a repository.
import { execFile, spawn, spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { ToolError } from '../core/tools.ts'

export interface GitResult { ok: boolean; out: string; err: string; timedOut?: boolean }
export interface GitOpts { timeout?: number; env?: Record<string, string> }

/** Configuration that could run a program or change what is printed, turned off for every call. */
const QUIET = [
  '--no-optional-locks', '--no-pager', '--literal-pathspecs',
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false',
  '-c', 'log.showSignature=false', '-c', 'log.mailmap=false', '-c', 'color.ui=false',
  '-c', 'status.showUntrackedFiles=normal', '-c', 'submodule.recurse=false',
]
/** `check-ignore` refuses to run with literal pathspecs; it is only ever asked about a path of ours. */
const quiet = (args: string[]): string[] => (args[0] === 'check-ignore' ? QUIET.filter((x) => x !== '--literal-pathspecs') : QUIET)
/** A copy of this process's environment with nothing in it that points git at another repository or lets it ask. */
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|GH_|SSH_ASKPASS|SERAPH_|MIRACLE_)/.test(k)) env[k] = v
  // Settings an administrator hands to git by environment (a proxy, a rewritten address) still count.
  for (const [k, v] of Object.entries(process.env)) if (/^GIT_(CONFIG_(COUNT|KEY_\d+|VALUE_\d+|GLOBAL|SYSTEM|PARAMETERS)|SSL_\w+)$/.test(k)) env[k] = v
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true', GIT_PAGER: 'cat', PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', ...extra }
}

// ── at most this many git processes at once ──────────────────────────────
const MAX = 12
let live = 0
const waiting: (() => void)[] = []
export async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (live >= MAX) await new Promise<void>((r) => waiting.push(r))
  live++
  try { return await fn() } finally { live--; waiting.shift()?.() }
}

export function git(repo: string, args: string[], opts: GitOpts = {}): Promise<GitResult> {
  return slot(() => new Promise((done) => {
    execFile('git', [...quiet(args), ...args], { cwd: repo, timeout: opts.timeout ?? 10_000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: gitEnv(opts.env) },
      (e, stdout, stderr) => done({ ok: !e, out: String(stdout ?? ''), err: String(stderr ?? ''), ...((e as any)?.killed ? { timedOut: true } : {}) }))
  }))
}
/** Trimmed output, or '' when the call failed. */
export const say = async (repo: string, args: string[], opts?: GitOpts): Promise<string> => { const r = await git(repo, args, opts); return r.ok ? r.out.trim() : '' }
/** Git's seconds as the ISO time the rest of the hub writes. */
export const iso = (seconds: string | number): string => new Date(Number(String(seconds).trim()) * 1000 || 0).toISOString()
export const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(s)

/** Whether git ignores this path. Used where a line would otherwise be added to a `.gitignore` for nothing. */
export function ignoredSync(repo: string, path: string): boolean {
  if (!existsSync(join(repo, '.git'))) return false
  const args = ['check-ignore', '-q', '--', path]
  const r = spawnSync('git', [...quiet(args), ...args], { cwd: repo, timeout: 5000, windowsHide: true, env: gitEnv() })
  return r.status === 0
}
/** This checkout's own list of what git should look past; undefined when the folder is not the top of one. */
export function excludeFileSync(repo: string): string | undefined {
  if (!existsSync(join(repo, '.git'))) return undefined
  const args = ['rev-parse', '--git-path', 'info/exclude']
  const r = spawnSync('git', [...quiet(args), ...args], { cwd: repo, timeout: 5000, windowsHide: true, env: gitEnv(), encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim() ? resolve(repo, r.stdout.trim()) : undefined
}

// ── folders ──────────────────────────────────────────────────────────────
export const expand = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
export const real = (p: string): string => { try { return realpathSync(resolve(expand(p))) } catch { return resolve(expand(p)) } }
export const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }
/** Whether this folder is the top of a checkout: it has a `.git` of its own. */
export const isRepo = (dir: string): boolean => existsSync(join(dir, '.git'))
/** The main checkout a worktree belongs to (its `.git` is a file naming the main one's `.git/worktrees/<name>`). */
export function worktreeOf(dir: string): string | undefined {
  try {
    const f = join(dir, '.git')
    if (!statSync(f).isFile()) return undefined
    const m = /^gitdir:\s*(.+?)\/\.git\/worktrees\/[^/\n]+\s*$/m.exec(readFileSync(f, 'utf8').slice(0, 4096))
    return m ? real(isAbsolute(m[1]) ? m[1] : resolve(dir, m[1])) : undefined
  } catch { return undefined }
}

/** A path inside a repository as git writes it: relative, forward slashes, nothing that climbs out. '' is the top. */
export function cleanPath(raw: unknown, what = 'path'): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string' || raw.includes('\0') || raw.length > 1000) throw new ToolError(`That ${what} is not one in the repository.`, 400)
  const p = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (p === '' || p === '.') return ''
  if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p) || p.split('/').some((s) => s === '..' || s === '' || s === '.' || s.toLowerCase() === '.git')) {
    throw new ToolError(`Give the ${what} from the top of the repository, like server/index.ts.`, 400)
  }
  return p
}

/** Read one tracked file as it is on disk, only when it is a plain file that really lies inside the repository. */
export function readInside(repo: string, path: string, maxBytes: number): Buffer | 'link' | 'missing' | 'large' {
  const root = real(repo)
  const full = join(root, path)
  let st: import('node:fs').Stats
  try { st = lstatSync(full) } catch { return 'missing' }
  if (st.isSymbolicLink() || !st.isFile()) return 'link'
  let there: string
  try { there = realpathSync(full) } catch { return 'missing' }
  if (there !== full && !there.startsWith(root + sep)) return 'link'
  let fd: number | undefined
  try {
    fd = openSync(there, constants.O_RDONLY | constants.O_NOFOLLOW)
    const at = fstatSync(fd)
    if (!at.isFile() || at.ino !== st.ino) return 'link'
    if (at.size > maxBytes) return 'large'
    const buf = Buffer.alloc(at.size)
    let n = 0
    while (n < at.size) { const got = readSync(fd, buf, n, at.size - n, n); if (!got) break; n += got }
    return buf.subarray(0, n)
  } catch { return 'missing' } finally { if (fd !== undefined) closeSync(fd) }
}

// ── the committed tree ───────────────────────────────────────────────────
export interface TreeFile { path: string; sha: string; /** bytes; -1 when git did not say */ size: number }

const trees = new Map<string, Promise<TreeFile[]>>()
/** Every plain file git tracks: from the commit when there is one, else from the index. Links and submodules are left out. */
export function listTree(repo: string, head: string): Promise<TreeFile[]> {
  const read = async (): Promise<TreeFile[]> => {
    const r = await git(repo, head ? ['ls-tree', '-r', '-l', '-z', '--full-tree', head] : ['ls-files', '-s', '-z'], { timeout: 20_000 })
    if (!r.ok) return []
    const out: TreeFile[] = []
    for (const line of r.out.split('\0')) {
      const tab = line.indexOf('\t')
      if (tab < 0) continue
      const [mode, a, b, c] = line.slice(0, tab).split(/\s+/)
      if (mode !== '100644' && mode !== '100755') continue
      const path = line.slice(tab + 1)
      out.push(head ? { path, sha: b, size: /^\d+$/.test(c ?? '') ? Number(c) : -1 } : { path, sha: a, size: -1 })
    }
    return out
  }
  if (!head) return read()
  const key = `${repo}\0${head}`
  const had = trees.get(key)
  if (had) { trees.delete(key); trees.set(key, had); return had }
  const p = read()
  trees.set(key, p)
  p.then((l) => { if (!l.length) trees.delete(key) }, () => trees.delete(key))
  while (trees.size > 24) trees.delete(trees.keys().next().value!)
  return p
}

/**
 * Hand each blob's bytes to `each`, in order, from one `git cat-file --batch`. Reads what is committed, so a file with
 * uncommitted edits, a link or anything untracked can never be read by mistake. Resolves false when git gave up.
 */
export function readBlobs(repo: string, shas: string[], each: (index: number, body: Buffer) => void, timeout = 60_000): Promise<boolean> {
  if (!shas.length) return Promise.resolve(true)
  return slot(() => new Promise((done) => {
    const p = spawn('git', [...QUIET, 'cat-file', '--batch'], { cwd: repo, env: gitEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout)
    let chunks: Buffer[] = []
    let have = 0
    let i = 0
    let need = -1 // bytes of the body being read; -1 while waiting for a header line
    let settled = false
    const finish = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(timer); done(ok) }
    const drain = () => {
      while (i < shas.length) {
        if (need < 0) {
          // Headers are short: only join when the first chunk does not hold the whole line.
          let nl = chunks[0]?.indexOf(10) ?? -1
          if (nl < 0) { if (chunks.length < 2) return; chunks = [Buffer.concat(chunks)]; nl = chunks[0].indexOf(10); if (nl < 0) return }
          const header = chunks[0].subarray(0, nl).toString('latin1')
          chunks[0] = chunks[0].subarray(nl + 1); have -= nl + 1
          const m = / blob (\d+)$/.exec(header)
          if (!m) { // missing or not a blob
            const size = / \w+ (\d+)$/.exec(header)
            if (!size) { i++; continue }
            need = Number(size[1])
          } else need = Number(m[1])
        }
        if (have < need + 1) return
        const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
        try { each(i, all.subarray(0, need)) } catch (e) { console.error('[atlas] could not read a file', e) }
        chunks = [all.subarray(need + 1)]; have = chunks[0].length
        need = -1; i++
      }
      finish(true)
      p.kill()
    }
    p.stdout.on('data', (c: Buffer) => { if (settled) return; chunks.push(c); have += c.length; drain() })
    p.on('error', () => finish(false))
    p.on('close', () => finish(i >= shas.length))
    p.stdin.on('error', () => { /* git went away; close says so */ })
    p.stdin.end(shas.join('\n') + '\n')
  }))
}

/** One committed file's bytes, or undefined. */
export async function readBlob(repo: string, sha: string): Promise<Buffer | undefined> {
  let out: Buffer | undefined
  await readBlobs(repo, [sha], (_i, b) => { out = Buffer.from(b) })
  return out
}

/** The remote as a person would name it: `owner/name`, and a web page when it has one. Never what was written in it to sign in. */
export function readRemote(url: string): { name: string; url?: string; host?: string } | undefined {
  const u = url.trim()
  if (!u) return undefined
  const m = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(u) ?? /^(?:[\w.-]+@)([\w.-]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(u)
  if (!m) return { name: u.replace(/\/+$/, '').split('/').pop()!.replace(/\.git$/, '') || 'remote' }
  const host = m[1].toLowerCase()
  const path = m[2].replace(/^\/+/, '')
  const parts = path.split('/')
  const web = /^[\w.-]+$/.test(host) && /^[\w./~+-]+$/.test(path) && /^(github|gitlab|bitbucket|codeberg|git\.|gitea)/.test(host)
  return { name: parts.length >= 2 ? parts.slice(-2).join('/') : path, host, ...(web ? { url: `https://${host}/${path}` } : {}) }
}
/** The remote to speak of: origin, else the first. */
export async function mainRemote(repo: string): Promise<ReturnType<typeof readRemote>> {
  const lines = (await say(repo, ['config', '--get-regexp', String.raw`^remote\..*\.url$`])).split('\n').filter(Boolean)
  const line = lines.find((l) => l.startsWith('remote.origin.url ')) ?? lines[0]
  return line ? readRemote(line.slice(line.indexOf(' ') + 1)) : undefined
}

/** Run `fn` over `items`, at most `n` at once, keeping order. */
export async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) } }))
  return out
}
