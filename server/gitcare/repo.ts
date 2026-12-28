// A project's history: the git work behind Keep, Undo and GitHub. Nothing here rewrites or drops history: work is
// combined with a merge, taken out with a reversing commit, and sent without force. Anything that can clash is tried
// in a separate copy first, so the project's own folder only ever moves to a state that is known to be good.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import type { Change, ChangeKind, UndoLook } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'

export interface Ran { ok: boolean; out: string; err: string; timedOut?: boolean }

/** This process's environment, minus anything that would point git elsewhere or let it stop and ask. */
function env(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|EDITOR)|SERAPH_|MIRACLE_)/.test(k)) out[k] = v
  return { ...out, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes -oConnectTimeout=15' }
}
/** The person's own hooks and signing are for commits they make by hand; one that stops to ask would hang the hub. */
const ALWAYS = ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'core.fsmonitor=false', '-c', 'rerere.enabled=false', '-c', 'merge.conflictStyle=merge']
export const ME = ['-c', 'user.name=Miracle', '-c', 'user.email=miracle@local']

export function run(cwd: string, args: string[], o: { timeout?: number; input?: string } = {}): Promise<Ran> {
  return new Promise((done) => {
    const p = execFile('git', [...ALWAYS, ...args], { cwd, timeout: o.timeout ?? 60_000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: env() },
      (e, out, err) => done({ ok: !e, out: String(out ?? ''), err: String(err ?? ''), ...((e as any)?.killed ? { timedOut: true } : {}) }))
    p.stdin?.on('error', () => { /* git closed early; the exit code says why */ })
    p.stdin?.end(o.input ?? '')
  })
}
export async function must(cwd: string, args: string[], o?: { timeout?: number; input?: string }): Promise<string> {
  const r = await run(cwd, args, o)
  if (!r.ok) throw new Error(`git ${args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? ''}: ${(r.err || r.out).trim().slice(0, 600)}`)
  return r.out
}
/** A file that is written or moved between looking and saving is looked at again. */
async function steady<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) try { return await fn() } catch (e) { if (i >= 3 || !/did not match any file/.test(String(e))) throw e }
}
export const line = async (cwd: string, args: string[]): Promise<string> => { const r = await run(cwd, args); return r.ok ? r.out.trim() : '' }

export const hasOwnHistory = (path: string): boolean => existsSync(join(path, '.git'))
export const insideHistory = async (path: string): Promise<boolean> => (await line(path, ['rev-parse', '--is-inside-work-tree'])) === 'true'
export const headOf = (path: string, ref = 'HEAD'): Promise<string> => line(path, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
export async function branchOf(path: string): Promise<string | undefined> { return (await line(path, ['symbolic-ref', '--short', '-q', 'HEAD'])) || undefined }
const isAncestor = async (path: string, a: string, b: string): Promise<boolean> => (await run(path, ['merge-base', '--is-ancestor', a, b])).ok

// ── what stays out ────────────────────────────────────────────────────────
export const MEDIA = new Set('jpg jpeg png gif webp heic heif tif tiff bmp raw cr2 nef arw dng mp4 mov m4v avi mkv webm mp3 wav m4a aac flac ogg psd'.split(' '))
const LARGE = 10 * 1024 * 1024
/** Names that usually hold a password or a key. Never saved by Miracle: a history is easy to send somewhere and hard to clean. */
const SECRET = /(^|\/)(\.env(\.(?!example$|sample$|template$)[\w.-]+)?|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|client_secret[\w.-]*\.json|service[-_]?account[\w.-]*\.json|[\w.-]+\.(pem|key|p12|pfx|keystore|jks|kdbx))$/i

export function staysOut(root: string, path: string, kept: boolean): boolean {
  if (SECRET.test(path)) return true
  if (kept && path.startsWith('files/') && MEDIA.has(extname(path).slice(1).toLowerCase())) return true
  try { return statSync(join(root, path)).size > LARGE } catch { return false }
}

const MOST_FILES = 20_000
/** A folder nobody meant as one project, such as a home folder or a disk: it is left without a history. */
function tooMuch(root: string): boolean {
  if (same(root, homedir())) return true
  let n = 0
  const open = [root]
  while (open.length) {
    const dir = open.pop()!
    let list
    try { list = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const e of list) {
      if (e.isDirectory()) { if (!/^(node_modules|\.venv|\.git|__pycache__)$/.test(e.name)) open.push(join(dir, e.name)) } else if (++n > MOST_FILES) return true
    }
  }
  return false
}
/** Give a folder a history of its own if it has none, with what is in it now as the first entry. */
export async function begin(path: string, kept: boolean): Promise<boolean> {
  const fresh = kept ? !hasOwnHistory(path) : !(await insideHistory(path))
  if (fresh && !kept && tooMuch(path)) return false
  if (fresh) {
    await must(path, ['init', '-q', '-b', 'main'])
    const ex = join(path, '.git', 'info', 'exclude')
    mkdirSync(dirname(ex), { recursive: true })
    writeFileSync(ex, `${existsSync(ex) ? readFileSync(ex, 'utf8').trimEnd() + '\n' : ''}# Miracle: work in progress and what was thrown away\n*.tmp.*\n.trash\n/.project/artifacts/\nnode_modules\n.venv\n__pycache__\n`)
  }
  if (await headOf(path)) return fresh
  // Something to stand on: without a first entry nothing can be compared, combined or taken back.
  await steady(async () => { const { add } = await dirty(path, kept); if (add.length) await stage(path, add) })
  await must(path, [...ME, 'commit', '-q', '--allow-empty', '-m', 'Where it started', '-m', 'Miracle-Kind: papers'])
  return fresh
}

interface Dirty { add: string[]; left: string[] }
async function dirty(path: string, kept: boolean): Promise<Dirty> {
  const raw = (await run(path, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=dirty'])).out
  const top = (await line(path, ['rev-parse', '--show-toplevel'])) || path
  const add: string[] = [], left: string[] = []
  // In a repository of the person's own, the project's papers join the history only if they already are in it.
  const papers = kept || !!(await line(top, ['ls-files', '--', '.project']))
  for (const e of raw.split('\0')) {
    if (e.length < 4) continue
    const file = e.slice(3)
    // a folder that is a repository of its own shows with a slash and cannot be saved as files
    if (file.endsWith('/')) continue
    if (!papers && isPaper(file)) continue
    if (e.startsWith('??') && staysOut(top, file, kept)) left.push(file)
    else add.push(file)
  }
  return { add, left }
}
export const unsavedCount = async (path: string, kept: boolean): Promise<number> => (await dirty(path, kept)).add.filter((f) => !isPaper(f)).length
const stage = async (path: string, files: string[]) => {
  const top = (await line(path, ['rev-parse', '--show-toplevel'])) || path
  await must(top, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: files.map((f) => `:(top,literal)${f}`).join('\0') })
}
const isPaper = (f: string) => f.startsWith('.project/')

export interface Marks { kind: ChangeKind; errand?: string; task?: string; undoes?: string }
export const trailers = (m: Marks) => [`Miracle-Kind: ${m.kind}`, m.errand && `Miracle-Errand: ${m.errand}`, m.task && `Miracle-Task: ${m.task}`, m.undoes && `Miracle-Undoes: ${m.undoes}`].filter(Boolean).join('\n')
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 180) || 'A change'

/** A merge, rebase or revert somebody left half done in the folder. Miracle keeps its hands off until it is finished. */
export async function halfDone(path: string): Promise<boolean> {
  const dir = await line(path, ['rev-parse', '--absolute-git-dir'])
  return !!dir && ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'].some((f) => existsSync(join(dir, f)))
}

function nameFiles(files: string[]): string {
  const names = files.map((f) => f.split('/').pop()!)
  return names.length <= 2 ? names.join(' and ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`
}
/** Save what is changed but not in the history: the person's own files as one change, the project's papers as another. */
type Own = { kept: boolean; papers?: string; papersOnly?: boolean }
export const saveOwn = (path: string, o: Own): Promise<{ yours?: string; papers?: string }> => steady(() => saveOnce(path, o))
async function saveOnce(path: string, o: Own): Promise<{ yours?: string; papers?: string }> {
  await mustBeWhole(path)
  const { add } = await dirty(path, o.kept)
  const out: { yours?: string; papers?: string } = {}
  if (!o.papersOnly) out.yours = await saveYours(path, add.filter((f) => !isPaper(f)))
  out.papers = await commitFiles(path, add.filter(isPaper), oneLine(o.papers || 'The plan and notes'), 'papers')
  return out
}
export async function mustBeWhole(path: string): Promise<void> {
  if (await halfDone(path)) throw new ToolError('This project’s folder has a change that somebody started combining by hand and did not finish. Finish or cancel that first, then try again.', 409)
}
async function commitFiles(path: string, files: string[], title: string, kind: ChangeKind): Promise<string | undefined> {
  if (!files.length) return undefined
  await stage(path, files)
  const top = (await line(path, ['rev-parse', '--show-toplevel'])) || path
  // the person's own name on their own edits, when git knows it
  const who = kind === 'yours' && (await line(path, ['config', 'user.email'])) && (await line(path, ['config', 'user.name'])) ? [] : ME
  const r = await run(top, [...who, 'commit', '-q', '-m', title, '-m', trailers({ kind }), '--pathspec-from-file=-', '--pathspec-file-nul'], { input: files.map((f) => `:(top,literal)${f}`).join('\0') })
  if (!r.ok && !/nothing to commit|no changes added|nothing added/i.test(r.out + r.err)) throw new Error(`git commit: ${(r.err || r.out).trim().slice(0, 400)}`)
  return r.ok ? headOf(path) : undefined
}
const saveYours = (path: string, files: string[]) => commitFiles(path, files, `Your own changes: ${oneLine(nameFiles(files))}`, 'yours')

/** Files the person has changed and not saved that stand where `coming` is about to be written. */
const inTheWay = async (path: string, coming: string[]): Promise<string[]> => {
  const all = new Set(coming)
  return (await dirty(path, false)).add.filter((f) => all.has(f) || coming.some((c) => c.startsWith(`${f}/`) || f.startsWith(`${c}/`)))
}
/** Save only what stands in the way; every other unfinished edit stays as it is. Returns whether anything was saved. */
export const makeRoom = (path: string, coming: string[]): Promise<boolean> => steady(async () => {
  const files = coming.length ? await inTheWay(path, coming) : []
  const papers = files.filter(isPaper)
  const a = await saveYours(path, files.filter((f) => !isPaper(f)))
  const b = await commitFiles(path, papers, 'The plan and notes', 'papers')
  return !!(a || b)
})
const between = async (path: string, a: string, b: string): Promise<string[]> => (await run(path, ['diff', '--name-only', '-z', '--no-renames', a, b])).out.split('\0').filter(Boolean)
/** The files a piece of work changed since it left the project. */
export async function touchedBy(path: string, work: string, from = 'HEAD'): Promise<string[]> {
  const base = await line(path, ['merge-base', from, work])
  return base ? between(path, base, work) : []
}
/** Change one file and save just that, unless the person was already changing it: then it stays with their edits. */
export async function changeFile(path: string, file: string, title: string, write: () => void): Promise<string | undefined> {
  const mine = (await insideHistory(path)) && !(await halfDone(path)) && !(await line(path, ['status', '--porcelain', '--', `:(literal)${file}`]))
  write()
  if (!mine) return undefined
  const prefix = await line(path, ['rev-parse', '--show-prefix'])
  if ((await run(path, ['check-ignore', '-q', '--', file])).ok) return undefined
  return commitFiles(path, [prefix + file], oneLine(title), 'other')
}
/** Take `.project/` out of the repository and leave the files where they are. Whatever else is staged stays staged. */
export async function untrackPapers(path: string): Promise<boolean> {
  await mustBeWhole(path)
  if (!(await line(path, ['ls-files', '--', '.project']))) return false
  const from = await headOf(path)
  const prefix = await line(path, ['rev-parse', '--show-prefix'])
  const sha = from && await withCopy(path, from, async (copy) => {
    await must(copy, ['rm', '-r', '-q', '--ignore-unmatch', '--', `${prefix}.project`])
    if (!(await line(copy, ['status', '--porcelain']))) return ''
    await must(copy, [...ME, 'commit', '-q', '-m', 'Miracle’s notes no longer live in this repository', '-m', trailers({ kind: 'papers' })])
    return headOf(copy)
  })
  if (sha) await must(path, ['update-ref', 'HEAD', sha, from])
  await must(path, ['rm', '-r', '-q', '-f', '--cached', '--', '.project'])
  return true
}

// ── combining ─────────────────────────────────────────────────────────────
async function withCopy<T>(path: string, at: string, fn: (copy: string) => Promise<T>): Promise<T> {
  const holder = mkdtempSync(join(tmpdir(), 'miracle-history-'))
  const copy = join(holder, 'w')
  try {
    await must(path, ['worktree', 'add', '-q', '--detach', copy, at], { timeout: 120_000 })
    return await fn(copy)
  } finally {
    await run(path, ['worktree', 'remove', '--force', copy])
    rmSync(holder, { recursive: true, force: true })
    await run(path, ['worktree', 'prune'])
  }
}
/** Move a branch forward to a commit made elsewhere. In the project's folder when the branch is open there. */
async function moveTo(path: string, branch: string | undefined, to: string, from: string): Promise<void> {
  if (!branch || branch === (await branchOf(path))) {
    const had = await line(path, ['ls-files', '--', '.project'])
    await must(path, ['merge', '-q', '--ff-only', to], { timeout: 120_000 })
    // Somebody took the papers out of the repository: that is no reason for them to leave this disk.
    if (had && !(await line(path, ['ls-files', '--', '.project']))) await must(path, ['restore', `--source=${from}`, '--worktree', '--', '.project'])
  } else await must(path, ['update-ref', `refs/heads/${branch}`, to, from])
}
const clashing = async (copy: string): Promise<string[]> => (await run(copy, ['diff', '--name-only', '-z', '--diff-filter=U'])).out.split('\0').filter(Boolean)

/** Files that still hold the marks of a clash. */
export async function unsettled(copy: string): Promise<string[]> {
  if (!(await halfDone(copy))) return []
  return (await clashing(copy)).filter((f) => { try { return /^(<{7} |>{7} )/m.test(readFileSync(join(copy, f), 'utf8')) } catch { return false } })
}

export type Fit = { ok: true; moved: boolean } | { ok: false; files: string[] }
/** Bring `ref` into the copy where work was done. On a clash the copy is left with both versions marked, for a worker to settle. */
export async function fitInto(copy: string, ref: string, why: string): Promise<Fit> {
  const at = await headOf(copy, ref)
  if (!at) throw new Error(`nothing called ${ref}`)
  if (await isAncestor(copy, at, 'HEAD')) return { ok: true, moved: false }
  const r = await run(copy, [...ME, 'merge', '--no-ff', '-m', why, at], { timeout: 120_000 })
  if (r.ok) return { ok: true, moved: true }
  let files = await clashing(copy)
  if (!files.length) { await run(copy, ['merge', '--abort']); throw new Error((r.err || r.out).trim().slice(0, 400)) }
  // The plan and notes are Miracle's to keep, and the project's own version is the newer one.
  for (const f of files.filter(isPaper)) {
    if ((await run(copy, ['checkout', '--theirs', '--', f])).ok) await must(copy, ['add', '--', f])
    else await must(copy, ['rm', '-q', '-f', '--ignore-unmatch', '--', f])
  }
  files = files.filter((f) => !isPaper(f))
  if (files.length) return { ok: false, files }
  await must(copy, [...ME, 'commit', '-q', '--no-edit'])
  return { ok: true, moved: true }
}

/** Add finished work to the project as one entry in its history. The work must already be fitted to `base`. */
export async function combine(path: string, o: { work: string; base?: string; title: string; marks: Marks }): Promise<string | undefined> {
  const base = o.base ?? 'HEAD'
  const from = await headOf(path, base)
  if (await isAncestor(path, o.work, from)) return undefined // it changed no files
  const sha = await withCopy(path, from, async (copy) => {
    await must(copy, [...ME, 'merge', '--no-ff', '-m', oneLine(o.title), '-m', trailers(o.marks), o.work], { timeout: 120_000 })
    return headOf(copy)
  })
  await moveTo(path, o.base, sha, from)
  return sha
}

// ── reading the history ───────────────────────────────────────────────────
export interface Row extends Change { parents: number; paths?: string[]; body: string }
const SEP = '\x1f', END = '\x1e'
export async function rows(path: string, ref: string, limit: number, before?: string): Promise<Row[]> {
  const at = before ? `${before}~1` : ref
  if (!(await headOf(path, at))) return []
  const r = await run(path, ['log', '--first-parent', '--diff-merges=first-parent', '--shortstat', '-n', String(limit), `--format=${END}%H${SEP}%P${SEP}%cI${SEP}%s${SEP}%b${SEP}`, at, '--'], { timeout: 30_000 })
  return r.out.split(END).slice(1).map((e): Row => {
    const [id, parents, at2, subject, body = '', stat = ''] = e.split(SEP)
    const t = (k: string) => new RegExp(`^Miracle-${k}: (.+)$`, 'm').exec(body)?.[1]?.trim()
    const n = (re: RegExp) => Number(re.exec(stat)?.[1] ?? 0)
    // work kept before Miracle wrote these marks still reads as kept
    const old = /^Merge branch 'errand\/([\w-]+)'/.exec(subject)?.[1]
    const pr = /^Merge pull request #\d+/.test(subject) ? body.trim().split('\n')[0] : ''
    const kind = (t('Kind') as ChangeKind) || (old ? 'kept' : 'other')
    const undoes = t('Undoes')
    return {
      id, at: new Date(at2).toISOString(), title: (old && 'Finished work') || pr || subject, kind, files: n(/(\d+) files? changed/), added: n(/(\d+) insertion/), removed: n(/(\d+) deletion/),
      ...(t('Errand') || old ? { errand: t('Errand') || old } : {}), ...(t('Task') ? { task: t('Task') } : {}), ...(undoes ? { undoes } : {}),
      canUndo: parents.trim() !== '', parents: parents.trim() ? parents.trim().split(' ').length : 0, body,
    }
  })
}
/** Newest first: an undo that was itself undone no longer counts. */
function markUndone(list: Row[]): void {
  const by = new Map(list.map((r) => [r.id, r]))
  for (const r of list) if (r.undoes && !r.undoneBy) { const x = by.get(r.undoes); if (x && !x.undoneBy) x.undoneBy = r.id }
  // the plan and notes are changed where they are shown; turning them back under a running tree would only confuse it
  for (const r of list) if (r.undoneBy || !r.files || r.kind === 'papers') r.canUndo = false
}
export const whenOf = async (path: string, sha: string): Promise<string | undefined> => { const t = await line(path, ['show', '-s', '--format=%cI', sha, '--']); return t ? new Date(t).toISOString() : undefined }
const LOOKBACK = 600
export async function history(path: string, o: { limit: number; before?: string; sentTo?: string }): Promise<{ changes: Change[]; more: boolean }> {
  if (o.before && !/^[0-9a-f]{7,64}$/.test(o.before)) throw new ToolError('That change is not known.', 404)
  const all = await rows(path, 'HEAD', LOOKBACK)
  markUndone(all)
  let from = 0
  let list = all
  if (o.before) {
    from = all.findIndex((r) => r.id === o.before) + 1
    if (from === 0) { list = await rows(path, 'HEAD', o.limit + 1, o.before); markUndone(list) }
  }
  const page = list.slice(from, from + o.limit + 1)
  const more = page.length > o.limit
  let unsent: Set<string> | undefined
  if (o.sentTo && (await headOf(path, o.sentTo))) unsent = new Set((await run(path, ['rev-list', '--max-count=5000', `${o.sentTo}..HEAD`])).out.split('\n').filter(Boolean))
  return { more, changes: page.slice(0, o.limit).map(({ parents: _p, paths: _q, body: _b, ...c }) => ({ ...c, ...(unsent ? { sent: !unsent.has(c.id) } : {}) })) }
}

const pathsOf = async (path: string, sha: string): Promise<string[]> => (await run(path, ['diff', '--name-only', '-z', '--no-renames', `${sha}^1`, sha])).out.split('\0').filter(Boolean)

/** Take changes out in a separate copy, newest first. Returns the commit that has them out, or the files that would not come. */
async function tryOut(path: string, list: Row[], write: boolean): Promise<{ sha: string } | { files: string[] }> {
  return withCopy(path, await headOf(path), async (copy) => {
    for (const r of list) {
      const x = await run(copy, [...ME, 'revert', '--no-commit', ...(r.parents > 1 ? ['-m', '1'] : []), r.id])
      if (!x.ok) return { files: await clashing(copy) }
      if (!write) { await must(copy, [...ME, 'commit', '-q', '--allow-empty', '-m', 'try']); continue }
      const back = takesOut(r) === false
      await must(copy, [...ME, 'commit', '-q', '--allow-empty', '-m', oneLine(back ? `Brought back: ${r.title.replace(/^(Taken out|Brought back): /, '')}` : `Taken out: ${r.title.replace(/^Brought back: /, '')}`), '-m', trailers({ kind: 'undo', undoes: r.id, errand: r.errand, task: r.task })])
    }
    return { sha: await headOf(copy) }
  })
}
/** Undoing a change takes it out, unless the change was itself something being taken out: then it comes back. */
const takesOut = (r: { kind: ChangeKind; title: string }): boolean => !(r.kind === 'undo' && r.title.startsWith('Taken out: '))
async function findForUndo(path: string, sha: string): Promise<{ all: Row[]; it: Row; at: number }> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) throw new ToolError('That change is not known.', 404)
  const all = await rows(path, 'HEAD', LOOKBACK)
  markUndone(all)
  const at = all.findIndex((r) => r.id === sha)
  if (at < 0) throw new ToolError('That change is not in this project’s recent history.', 404)
  const it = all[at]
  if (it.undoneBy) throw new ToolError('That change was already taken out.', 409)
  if (!it.canUndo) throw new ToolError(it.kind === 'papers' ? 'The plan and notes are changed where you see them, not here.' : it.files ? 'This is where the history starts, so there is nothing before it to go back to.' : 'That change altered no files, so there is nothing to take out.', 409)
  return { all, it, at }
}
export async function lookUndo(path: string, sha: string): Promise<UndoLook> {
  const { all, it, at } = await findForUndo(path, sha)
  const files = await pathsOf(path, sha)
  const own = new Set(files.filter((f) => !isPaper(f)))
  const later: { row: Row; paths: string[] }[] = []
  for (const r of all.slice(0, at)) {
    if (r.kind === 'papers' || r.undoneBy || r.kind === 'undo' && all.some((x) => x.undoneBy === r.id)) continue
    const paths = await pathsOf(path, r.id)
    if (paths.some((p) => own.has(p))) later.push({ row: r, paths })
  }
  const base = { change: sha, title: it.title, files }
  const alone = await tryOut(path, [it], false)
  if ('sha' in alone) return { ...base, clean: true, affects: later.map((l) => ({ id: l.row.id, title: l.row.title, must: false })) }
  const stuck = new Set(alone.files)
  const need = later.filter((l) => l.paths.some((p) => stuck.has(p)))
  const together = need.length ? await tryOut(path, [...need.map((n) => n.row), it], false) : { files: alone.files }
  const affects = later.map((l) => ({ id: l.row.id, title: l.row.title, must: need.includes(l) }))
  if ('sha' in together) return { ...base, clean: false, affects }
  return { ...base, clean: false, affects, why: 'Later work is woven into this one too closely to lift it out by itself. Ask Miracle to change it instead: add a task that says what should be different.' }
}
export async function undo(path: string, sha: string, also: string[]): Promise<{ sha: string; out: { id: string; title: string; kind: ChangeKind; errand?: string; task?: string; undoes?: string; /** how the work stands now */ out: boolean }[] }> {
  const { all, it } = await findForUndo(path, sha)
  const list = [it]
  for (const id of new Set(also)) { const r = all.find((x) => x.id === id); if (!r || !r.canUndo) throw new ToolError('One of the changes to take out with it is not there any more. Look again.', 409); if (r !== it) list.push(r) }
  list.sort((a, b) => all.indexOf(a) - all.indexOf(b))
  await mustBeWhole(path)
  await makeRoom(path, (await Promise.all(list.map((r) => pathsOf(path, r.id)))).flat())
  const from = await headOf(path)
  const r = await tryOut(path, list, true)
  if (!('sha' in r)) throw new ToolError('Later work builds on this change, so it cannot come out by itself. Look at what else would have to come out with it.', 409)
  await moveTo(path, undefined, r.sha, from)
  return { sha: r.sha, out: list.map(({ id, title, kind, errand, task, undoes }) => ({ id, title, kind, errand, task, undoes, out: takesOut({ kind, title }) })) }
}

// ── tidying ───────────────────────────────────────────────────────────────
/** Remove a finished errand's copy and its branch. Work that was never kept is set aside under refs/miracle/aside, off every list but not gone. */
export async function tidy(path: string, copy: string | undefined, branch: string | undefined): Promise<void> {
  if (copy && existsSync(copy)) {
    if (!(await run(path, ['worktree', 'remove', '--force', copy])).ok) rmSync(copy, { recursive: true, force: true })
  }
  await run(path, ['worktree', 'prune'])
  if (!branch || !branch.startsWith('errand/')) return
  const at = await headOf(path, `refs/heads/${branch}`)
  if (!at) return
  if (!(await isAncestor(path, at, 'HEAD'))) await run(path, ['update-ref', `refs/miracle/aside/${branch.slice('errand/'.length)}`, at])
  await run(path, ['branch', '-D', '-q', branch])
}
export async function errandBranches(path: string): Promise<string[]> {
  return (await line(path, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/errand/'])).split('\n').filter(Boolean)
}

/** Whether everything on this branch is in the project already, and how many days ago it last moved. */
export async function branchAge(path: string, branch: string): Promise<{ merged: boolean; days: number }> {
  const at = Number(await line(path, ['show', '-s', '--format=%ct', `refs/heads/${branch}`, '--']))
  return { merged: await isAncestor(path, `refs/heads/${branch}`, 'HEAD'), days: at ? (Date.now() / 1000 - at) / 86_400 : 0 }
}

/** What became of an errand's branch: still waiting, already in the project (also when it was squashed), or gone. */
export async function fateOf(path: string, branch: string): Promise<'waiting' | 'combined' | 'gone'> {
  const at = await headOf(path, `refs/heads/${branch}`)
  if (!at) return (await headOf(path, `refs/miracle/aside/${branch.slice('errand/'.length)}`)) ? 'waiting' : 'gone'
  if (await isAncestor(path, at, 'HEAD')) return 'combined'
  const files = await touchedBy(path, at)
  return files.length && (await run(path, ['diff', '--quiet', at, 'HEAD', '--', ...files.map((f) => `:(top,literal)${f}`)])).ok ? 'combined' : 'waiting'
}

// ── GitHub ────────────────────────────────────────────────────────────────
export interface Remote { name: string; repo: string; url: string; branch: string; tracking: string }
export async function githubOf(path: string): Promise<Remote | undefined> {
  const branch = await branchOf(path)
  if (!branch) return undefined
  const lines = (await line(path, ['config', '--get-regexp', '^remote\\..*\\.url$'])).split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return { name: l.slice('remote.'.length, i - '.url'.length), url: l.slice(i + 1).trim() } })
  const at = (await line(path, ['config', `branch.${branch}.remote`])) || 'origin'
  const pick = lines.find((l) => l.name === at) ?? lines.find((l) => l.name === 'origin')
  const m = pick && /(?:^|@|\/\/(?:[^/@]*@)?)(?:ssh\.)?github\.com(?::\d+)?[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(pick.url)
  if (!pick || !m) return undefined
  const up = (await line(path, ['config', `branch.${branch}.merge`])).replace(/^refs\/heads\//, '') || branch
  return { name: pick.name, repo: m[1], url: `https://github.com/${m[1]}`, branch: up, tracking: `refs/remotes/${pick.name}/${up}` }
}
const LOGIN = ['-c', 'credential.https://github.com.helper=!gh auth git-credential']
export const net = (path: string, args: string[]) => run(path, [...LOGIN, ...args], { timeout: 180_000 })
export async function unsent(path: string, r: Remote): Promise<number> {
  const known = await headOf(path, r.tracking)
  return Number(await line(path, ['rev-list', '--count', '--first-parent', known ? `${r.tracking}..HEAD` : 'HEAD'])) || 0
}
export type Sent = { ok: true; sent: number } | { ok: false; state: 'waiting' | 'stuck'; why: string; clash?: boolean }
function trouble(r: Ran, repo: string): Sent {
  const t = `${r.err}\n${r.out}`
  if (/protected branch|GH006|GH013|repository rule/i.test(t)) return { ok: false, state: 'stuck', why: `GitHub is set to refuse direct changes to ${repo}. Turn that rule off on GitHub, or send the work there yourself.` }
  if (/GH001|exceeds GitHub's file size limit|large files detected/i.test(t)) return { ok: false, state: 'stuck', why: 'A file in the history is larger than GitHub takes (100 MB).' }
  if (/push protection|GH009|secret/i.test(t)) return { ok: false, state: 'stuck', why: 'GitHub found what looks like a password or key in the files and refused them.' }
  if (/(403|denied|not have permission|could not read Username|Authentication failed|Invalid username|Permission denied|Repository not found|terminal prompts disabled|correct access rights)/i.test(t)) return { ok: false, state: 'stuck', why: `This computer is not signed in to GitHub as somebody who may change ${repo}.` }
  return { ok: false, state: 'waiting', why: r.timedOut ? 'GitHub did not answer in time.' : 'GitHub could not be reached.' }
}
type Received = { ok: true; got: boolean } | Extract<Sent, { ok: false }>
/** Bring in anything newer from GitHub. Unsaved edits stay as they are unless they stand in its way. A clash leaves the project as it was. */
export async function receive(path: string, r: Remote): Promise<Received> {
  const f = await net(path, ['fetch', '-q', '--no-tags', r.name, `+refs/heads/${r.branch}:${r.tracking}`])
  if (!f.ok) {
    if (/couldn't find remote ref/i.test(f.err)) return { ok: true, got: false } // an empty repository
    return trouble(f, r.repo) as Extract<Sent, { ok: false }>
  }
  for (let i = 0; i < 3; i++) {
    const got = await takeIn(path, r)
    if (got) return got
  }
  return { ok: false, state: 'waiting', why: 'Files here kept changing while newer work was being brought in.' }
}
/** Nothing is returned when an edit had to be saved first, so there is something new to fit to. */
async function takeIn(path: string, r: Remote): Promise<Received | undefined> {
  const [mine, theirs] = [await headOf(path), await headOf(path, r.tracking)]
  if (!theirs || await isAncestor(path, theirs, mine)) return { ok: true, got: false }
  if (await isAncestor(path, mine, theirs)) { if (await makeRoom(path, await between(path, mine, theirs))) return undefined; await moveTo(path, undefined, theirs, mine); return { ok: true, got: true } }
  if (!(await line(path, ['merge-base', mine, theirs]))) return { ok: false, state: 'stuck', why: `${r.repo} on GitHub holds a different project, with nothing in common with this one. Nothing was sent. Rename or remove that repository on GitHub, or make one under another name.` }
  const sha = await withCopy(path, mine, async (copy) => {
    const fit = await fitInto(copy, theirs, `Newer work from GitHub\n\nMiracle-Kind: other`)
    return fit.ok ? headOf(copy) : undefined
  })
  if (!sha) return { ok: false, state: 'stuck', clash: true, why: 'GitHub has newer work that touches the same lines as yours. Miracle can fit the two together.' }
  if (await makeRoom(path, await between(path, mine, sha))) return undefined
  await moveTo(path, undefined, sha, mine)
  return { ok: true, got: true }
}
/** Bring in newer work from GitHub when that disturbs nothing: no unsaved change here, and no work GitHub lacks. */
export async function refresh(path: string, r: Remote): Promise<number> {
  const calm = async () => !(await halfDone(path)) && !(await dirty(path, false)).add.some((f) => !isPaper(f))
  if (!(await calm())) return 0
  const f = await net(path, ['fetch', '-q', '--no-tags', r.name, `+refs/heads/${r.branch}:${r.tracking}`])
  if (!f.ok) return 0
  const [mine, theirs] = [await headOf(path), await headOf(path, r.tracking)]
  if (!mine || !theirs || mine === theirs || !(await isAncestor(path, mine, theirs)) || !(await calm())) return 0
  await moveTo(path, undefined, theirs, mine)
  return Number(await line(path, ['rev-list', '--count', '--first-parent', `${mine}..${theirs}`])) || 1
}
export async function send(path: string, r: Remote): Promise<Sent> {
  for (let i = 0; i < 2; i++) {
    const n = await unsent(path, r)
    const head = await headOf(path)
    const p = await net(path, ['push', '-q', r.name, `${head}:refs/heads/${r.branch}`])
    if (p.ok) { await run(path, ['update-ref', r.tracking, head]); return { ok: true, sent: n } }
    if (!/non-fast-forward|fetch first|\[rejected\]/i.test(p.err)) return trouble(p, r.repo)
    const got = await receive(path, r)
    if (!got.ok) return got
  }
  return { ok: false, state: 'waiting', why: 'GitHub kept changing while this was being sent.' }
}

/** Whether a kept project holds anything besides its papers and files: then there is code to work on. */
export function holdsWork(path: string): boolean {
  try { return readdirSync(path).some((n) => !['files', '.project', '.git', '.trash', '.gitignore', '.DS_Store'].includes(n)) } catch { return false }
}
export const same = (a: string, b: string) => resolve(a) === resolve(b)
