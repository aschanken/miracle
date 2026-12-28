// Notes in git: keeps MIRACLE_DATA/notes as a local git repository with debounced commits.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'

const GIT_TIMEOUT_MS = 30_000
const GIT_NAME = 'Miracle'
const GIT_EMAIL = 'hub@miracle.local'

export interface GitCommitResult {
  committed: boolean
  files: number
  message?: string
  gitMissing?: boolean
}

interface ExecResult {
  ok: boolean
  stdout: string
  stderr: string
  missing: boolean
}

function runGit(gitBin: string, args: string[], cwd: string, timeoutMs = GIT_TIMEOUT_MS): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      gitBin,
      args,
      {
        cwd,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err: any, stdout, stderr) => {
        const missing = err?.code === 'ENOENT'
        resolve({
          ok: !err,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          missing,
        })
      },
    )
  })
}

function summarizeChanges(porcelain: string): { total: number; message: string } {
  const lines = porcelain.split(/\r?\n/).filter(Boolean)
  let notes = 0
  for (const line of lines) {
    // Porcelain format: XY <path> (or XY <old> -> <new>)
    const pathPart = line.slice(3).replace(/^"|"$/g, '')
    const isNote = pathPart.endsWith('.md') && !pathPart.startsWith('.history/') && !pathPart.startsWith('.files/')
    if (isNote) notes++
  }
  const total = lines.length
  if (notes > 0) {
    return { total, message: notes === 1 ? '1 note changed' : `${notes} notes changed` }
  }
  return { total, message: total === 1 ? '1 file changed' : `${total} files changed` }
}

export interface NotesGit {
  /** Ensure repo exists and commit any pending changes now. Serialized with debounced commits. */
  commitNow(actor?: Actor): Promise<GitCommitResult>
  /** Schedule a debounced commit (at most one per debounceMs). */
  schedule(): void
  /** Run an exclusive operation while no git commit is touching notes/.git. */
  withLock<T>(fn: () => Promise<T>): Promise<T>
  /** Clear any pending debounce timer (useful for shutdown/tests). */
  dispose(): void
}

export function createNotesGit(core: Core, opts: { debounceMs?: number; settleMs?: number; gitBin?: string } = {}): NotesGit {
  const notesDir = join(core.config.dataDir, 'notes')
  const debounceMs = opts.debounceMs ?? 5 * 60_000
  const settleMs = opts.settleMs ?? Math.min(debounceMs, 2_000)
  const gitBin = opts.gitBin ?? 'git'

  let gitMissingLogged = false
  let lastCommitAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  function noteGitMissing(): void {
    if (gitMissingLogged) return
    gitMissingLogged = true
    core.scroll.append({
      type: 'backup.git.missing',
      actor: SYSTEM,
      summary: 'Git is not installed, so note changes are not being committed to a local repository.',
    })
  }

  function withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn)
    queue = next.catch(() => {})
    return next
  }

  async function ensureRepo(): Promise<'ok' | 'missing' | 'error'> {
    mkdirSync(notesDir, { recursive: true })
    if (existsSync(join(notesDir, '.git'))) return 'ok'

    let init = await runGit(gitBin, ['init', '-b', 'main'], notesDir)
    if (init.missing) { noteGitMissing(); return 'missing' }
    if (!init.ok) {
      // Fallback for older git versions without -b.
      init = await runGit(gitBin, ['init'], notesDir)
      if (init.missing) { noteGitMissing(); return 'missing' }
      if (!init.ok) return 'error'
    }
    await runGit(gitBin, ['config', 'user.name', GIT_NAME], notesDir)
    await runGit(gitBin, ['config', 'user.email', GIT_EMAIL], notesDir)
    // Ensure a user's global gitignore does not skip anything in notes/.
    await runGit(gitBin, ['config', 'core.excludesFile', ''], notesDir)
    return 'ok'
  }

  async function doCommit(actor: Actor = SYSTEM): Promise<GitCommitResult> {
    const state = await ensureRepo()
    if (state === 'missing') return { committed: false, files: 0, gitMissing: true }
    if (state === 'error') return { committed: false, files: 0 }

    const add = await runGit(gitBin, ['-c', 'core.excludesFile=', 'add', '-A'], notesDir)
    if (add.missing) { noteGitMissing(); return { committed: false, files: 0, gitMissing: true } }
    if (!add.ok) return { committed: false, files: 0 }

    const status = await runGit(gitBin, ['status', '--porcelain'], notesDir)
    if (!status.ok || !status.stdout.trim()) {
      return { committed: false, files: 0 }
    }

    const { total, message } = summarizeChanges(status.stdout)
    const commit = await runGit(
      gitBin,
      ['-c', `user.name=${GIT_NAME}`, '-c', `user.email=${GIT_EMAIL}`, 'commit', '-m', message, '--no-gpg-sign'],
      notesDir,
    )
    if (!commit.ok) return { committed: false, files: 0 }

    lastCommitAt = Date.now()
    core.scroll.append({
      type: 'backup.notes.committed',
      actor,
      summary: `Recorded note history in git: ${message}.`,
      data: { files: total, message },
    })
    return { committed: true, files: total, message }
  }

  function commitNow(actor?: Actor): Promise<GitCommitResult> {
    if (timer) { clearTimeout(timer); timer = undefined }
    return withLock(() => doCommit(actor))
  }

  function schedule(): void {
    if (timer) return
    const elapsed = lastCommitAt ? Date.now() - lastCommitAt : debounceMs
    const wait = lastCommitAt === 0 ? settleMs : Math.max(settleMs, debounceMs - elapsed)
    timer = setTimeout(() => {
      timer = undefined
      void withLock(() => doCommit(SYSTEM)).catch((err) => console.error('[ark-backup] notes git commit failed', err))
    }, wait)
    timer.unref()
  }

  function dispose(): void {
    if (timer) { clearTimeout(timer); timer = undefined }
  }

  return { commitNow, schedule, withLock, dispose }
}
