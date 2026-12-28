// Git worktree, diff, commit, and safe merge helpers for Ophanim.
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ErrandCommit } from './store.ts'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
    maxBuffer,
    timeout: 60_000,
  })
  return { stdout: String(stdout), stderr: String(stderr) }
}

export async function isGitRepo(dir: string): Promise<boolean> {
  if (!dir || !existsSync(dir)) return false
  try {
    const { stdout } = await git(dir, ['rev-parse', '--is-inside-work-tree'])
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

export async function currentBranch(repoPath: string): Promise<string> {
  try {
    const { stdout } = await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const b = stdout.trim()
    return b && b !== 'HEAD' ? b : 'HEAD'
  } catch {
    return 'main'
  }
}

export interface PreparedWorktree {
  worktree: string
  branch?: string
  baseBranch?: string
  isGit: boolean
}

export async function prepareWorktree(
  projectPath: string | undefined,
  dataDir: string,
  errandId: string,
): Promise<PreparedWorktree> {
  const wtRoot = join(dataDir, 'worktrees')
  mkdirSync(wtRoot, { recursive: true })
  const wtPath = join(wtRoot, errandId)

  if (projectPath && (await isGitRepo(projectPath))) {
    const branch = `errand/${errandId}`
    const baseBranch = await currentBranch(projectPath)
    if (existsSync(wtPath)) {
      return { worktree: wtPath, branch, baseBranch, isGit: true }
    }
    // Check if the branch already exists (e.g., resuming after worktree dir removal).
    let branchExists = false
    try {
      await git(projectPath, ['rev-parse', '--verify', `refs/heads/${branch}`])
      branchExists = true
    } catch {
      branchExists = false
    }
    if (!branchExists) {
      // An errand taken up again after its copy was tidied away goes on from the work that was set aside.
      const aside = `refs/miracle/aside/${errandId}`
      try {
        await git(projectPath, ['branch', branch, aside])
        await git(projectPath, ['update-ref', '-d', aside])
        branchExists = true
      } catch { /* nothing was set aside */ }
    }
    if (branchExists) {
      await git(projectPath, ['worktree', 'add', wtPath, branch])
    } else {
      await git(projectPath, ['worktree', 'add', wtPath, '-b', branch])
    }
    // Borrow installed project dependencies (node_modules, .venv) when absent in the checkout so offline done_when checks work.
    for (const dep of ['node_modules', '.venv']) {
      const srcDep = join(projectPath, dep)
      const dstDep = join(wtPath, dep)
      if (existsSync(srcDep) && !existsSync(dstDep)) {
        try { symlinkSync(srcDep, dstDep, 'dir') } catch { /* ignore */ }
      }
    }
    return { worktree: wtPath, branch, baseBranch, isGit: true }
  }

  // Non-git project: run in a copy-free temp directory under worktrees/.
  mkdirSync(wtPath, { recursive: true })
  return { worktree: wtPath, isGit: false }
}

/**
 * Folders a page was built in and published from: the artifact tool writes the page's id into their `artifact.json`.
 * The page is kept by the hub, so what it was made with is no change to the project. A worker whose brief wants the
 * folder in the repository commits it itself.
 */
async function workshops(worktree: string, published: string[]): Promise<string[]> {
  if (!published.length) return []
  const { stdout } = await git(worktree, ['ls-files', '-z', '--others', '--exclude-standard'])
  const out: string[] = []
  for (const f of stdout.split('\0').filter((x) => x.endsWith('/artifact.json'))) {
    try { if (published.includes(JSON.parse(readFileSync(join(worktree, f), 'utf8')).id)) out.push(dirname(f)) } catch { /* not the tool's */ }
  }
  return out
}

/** Stage and commit any uncommitted worker edits inside the errand worktree. */
export async function commitWorktreeChanges(worktree: string, title: string, node?: string, published: string[] = []): Promise<boolean> {
  if (!(await isGitRepo(worktree))) return false
  const { stdout } = await git(worktree, ['status', '--porcelain'])
  if (!stdout.trim()) return false

  // node_modules and .venv may be borrowed links (see prepareWorktree), which an ignore rule for a folder does not catch
  const borrowed = ['node_modules', '.venv'].filter((d) => { try { return lstatSync(join(worktree, d)).isSymbolicLink() } catch { return false } })
  const out = [...borrowed, ...(await workshops(worktree, published))]
  await git(worktree, ['add', '-A', ...(out.length ? ['--', '.', ...out.map((d) => `:(exclude,literal)${d}`)] : [])])
  if (!(await git(worktree, ['diff', '--cached', '--name-only'])).stdout.trim() && !existsSync(join((await git(worktree, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'MERGE_HEAD'))) return false
  const msg = node ? `errand: ${title}\n\nTask: ${node}` : `errand: ${title}`
  await git(worktree, [
    '-c', 'user.name=Miracle',
    '-c', 'user.email=miracle@local',
    'commit', '-m', msg,
  ])
  return true
}

/** Whether the project's work can become public: it has a storefront for releases, or sends straight to a public repository. */
export async function isPublished(projectPath: string | undefined): Promise<boolean> {
  if (!projectPath) return false
  for (const key of ['miracle.storefront', 'miracle.public']) {
    try { if ((await git(projectPath, ['config', '--get', key])).stdout.trim()) return true } catch { /* not set */ }
  }
  return false
}

/** The git playbook's rules, as they apply to a worker in its own copy. Merging, sending, tagging and publishing are Miracle's and the owner's. */
export const GIT_RULES = [
  'Git rules: this one task is your branch. Change only the files it needs; if something outside it is in your way, stop and say so.',
  'Commit after each step that works, with a title like "fix: what changed" under 70 characters and any detail in the body, so a stopped errand loses nothing.',
  'Do not merge, push, pull, tag, publish, or delete branches: Miracle does that once the owner keeps the work. Ask first before anything that throws work away, such as git reset --hard, git clean, git restore ., git checkout -- over edits, or a rebase.',
  'Never commit passwords, keys, tokens, .env files or data folders, or the owner\'s personal details: home folder paths, this computer\'s name, network addresses, email addresses, domains. Read them from an ignored config file or the environment, with a neutral default in the code.',
  'Before you finish, run the project\'s tests if it has them, and commit everything.',
]

/**
 * What a worker must know about where it stands. Without it, a worker sees the sandbox from inside, takes it for a
 * broken disk, and the Senior then asks the owner to repair a disk that has nothing wrong with it.
 */
export function formatWorkplacePreamble(at: { worktree: string; projectPath?: string; isGit: boolean; sandboxed: boolean; published?: boolean }): string[] {
  const lines = [`Where you work: ${at.worktree} is your own ${at.isGit ? 'copy of the project, on its own branch' : 'folder for this errand'}. Make every change there, even when the brief names another path.`]
  if (at.isGit && at.projectPath) {
    lines.push(
      `The project's main folder is ${at.projectPath}. Read it if you need files that are not committed, but do not change it: Miracle merges your branch into it once the owner approves.`,
      'Miracle keeps the errand records (brief, handoff, summary, seal) itself. Do not write or commit them; put your report in your last message.',
      ...GIT_RULES,
    )
    if (at.published) lines.push('This project is published: everything you commit can become public in its next release. Files listed in .gitattributes with export-ignore stay private; when you add a file only the owner needs, add it there.')
  }
  if (at.sandboxed) {
    lines.push('You are in a sandbox, so everything outside your copy looks read-only to you, the root folder included. That is on purpose and is not a fault of this machine: do not report it as a problem or ask for anything to be remounted.')
  }
  return lines
}

/**
 * Take the errand's own records off its branch when the worker committed them. Miracle writes the same files into the
 * project's main folder, uncommitted, and git refuses to merge over them. Files the project already tracked are left alone.
 */
export async function dropHubPapers(projectPath: string, worktree: string, errandId: string): Promise<boolean> {
  const base = await getHeadSha(projectPath)
  if (!base || !(await isGitRepo(worktree))) return false
  const { stdout } = await git(worktree, [
    'diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', `${base}...HEAD`, '--', `.project/errands/${errandId}`,
  ])
  const files = stdout.split('\0').filter(Boolean)
  if (files.length === 0) return false
  await git(worktree, ['rm', '-q', '-f', '--', ...files])
  await git(worktree, [
    '-c', 'user.name=Miracle',
    '-c', 'user.email=miracle@local',
    'commit', '-q', '-m', 'Leave the errand records to Miracle', '--', ...files,
  ])
  return true
}

const MAX_DIFF_BYTES = 200 * 1024

export async function getBranchDiff(
  projectPath: string | undefined,
  baseBranch: string | undefined,
  branch: string | undefined,
  maxBytes = MAX_DIFF_BYTES,
): Promise<string | undefined> {
  if (!projectPath || !branch || !(await isGitRepo(projectPath))) return undefined
  const base = baseBranch || 'main'
  try {
    const { stdout } = await git(projectPath, ['diff', `${base}...${branch}`], maxBytes + 512 * 1024)
    if (Buffer.byteLength(stdout, 'utf8') <= maxBytes) return stdout
    // Truncate cleanly at byte limit.
    const truncated = Buffer.from(stdout, 'utf8').subarray(0, maxBytes).toString('utf8')
    return truncated + '\n... [diff truncated at 200 KB]\n'
  } catch {
    return undefined
  }
}

export async function getBranchDiffStat(
  projectPath: string | undefined,
  baseBranch: string | undefined,
  branch: string | undefined,
): Promise<{ stat: string; filesChanged: number }> {
  if (!projectPath || !branch || !(await isGitRepo(projectPath))) {
    return { stat: '', filesChanged: 0 }
  }
  const base = baseBranch || 'main'
  try {
    const { stdout: stat } = await git(projectPath, ['diff', '--stat', `${base}...${branch}`])
    const { stdout: names } = await git(projectPath, ['diff', '--name-only', `${base}...${branch}`])
    const filesChanged = names.trim() ? names.trim().split('\n').length : 0
    return { stat: stat.trim(), filesChanged }
  } catch {
    return { stat: '', filesChanged: 0 }
  }
}

/** Return the list of changed file paths between baseBranch and branch. */
export async function getBranchChangedFiles(
  projectPath: string | undefined,
  baseBranch: string | undefined,
  branch: string | undefined,
): Promise<string[]> {
  if (!projectPath || !branch || !(await isGitRepo(projectPath))) return []
  const base = baseBranch || 'main'
  try {
    const { stdout } = await git(projectPath, ['diff', '--name-only', `${base}...${branch}`])
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/** Return the current HEAD commit SHA of a git worktree (used to detect commit activity). */
export async function getHeadSha(worktree: string | undefined): Promise<string | undefined> {
  if (!worktree || !(await isGitRepo(worktree))) return undefined
  try {
    const { stdout } = await git(worktree, ['rev-parse', 'HEAD'])
    const sha = stdout.trim()
    return sha || undefined
  } catch {
    return undefined
  }
}

/** Read commits on the errand branch (`base..branch`) along with any `Task:` git trailers. */
export async function getBranchCommits(
  projectPath: string | undefined,
  baseBranch: string | undefined,
  branch: string | undefined,
): Promise<ErrandCommit[]> {
  if (!projectPath || !branch || !(await isGitRepo(projectPath))) return []
  const base = baseBranch || 'main'
  try {
    const { stdout } = await git(projectPath, [
      'log',
      '--reverse',
      '--format=%H%x1f%s%x1f%(trailers:key=Task,valueonly,separator=%x2c)%x1e',
      `${base}..${branch}`,
    ])
    const commits: ErrandCommit[] = []
    for (const record of stdout.split('\x1e')) {
      const cleaned = record.replace(/^\r?\n/, '')
      if (!cleaned.trim()) continue
      const [rawSha, rawSubject, rawTask] = cleaned.split('\x1f')
      const sha = (rawSha ?? '').trim()
      const subject = (rawSubject ?? '').trim()
      if (!sha) continue
      const firstTask = (rawTask ?? '')
        .split(/[,\r\n]+/)
        .map((t) => t.trim())
        .find(Boolean)
      const entry: ErrandCommit = { sha, subject }
      if (firstTask) entry.task = firstTask
      commits.push(entry)
    }
    return commits
  } catch {
    return []
  }
}

export async function mergeAndCleanup(
  projectPath: string,
  branch: string,
  worktree?: string,
): Promise<{ ok: true } | { ok: false; conflict: boolean; error: string }> {
  // Branches sealed before the records were taken off at the seal still carry them.
  if (worktree && existsSync(worktree) && branch.startsWith('errand/')) {
    try { await dropHubPapers(projectPath, worktree, branch.slice('errand/'.length)) } catch { /* the merge will say what is wrong */ }
  }
  try {
    await git(projectPath, [
      '-c', 'user.name=Miracle',
      '-c', 'user.email=miracle@local',
      'merge', '--no-ff', '--no-edit', branch,
    ])
  } catch (err: any) {
    // Check for merge conflict and abort cleanly; never force.
    let conflict = false
    try {
      const { stdout } = await git(projectPath, ['status', '--porcelain'])
      conflict = stdout.split('\n').some((l) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(l))
    } catch { /* ignore */ }
    try { await git(projectPath, ['merge', '--abort']) } catch { /* ignore */ }
    const detail = err?.stderr?.trim() || err?.stdout?.trim() || err?.message || 'Merge failed'
    return { ok: false, conflict: conflict || /CONFLICT/i.test(detail), error: detail }
  }

  if (worktree && existsSync(worktree)) {
    await removeWorktree(projectPath, worktree)
  }
  return { ok: true }
}

/** Remove an errand worktree directory safely, pruning git worktree metadata when applicable. */
export async function removeWorktree(projectPath: string | undefined, worktree: string): Promise<void> {
  if (!worktree || !existsSync(worktree)) return
  if (projectPath && (await isGitRepo(projectPath))) {
    try {
      await git(projectPath, ['worktree', 'remove', '--force', worktree])
      return
    } catch { /* fall through to rmSync + prune */ }
    try { rmSync(worktree, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await git(projectPath, ['worktree', 'prune']) } catch { /* ignore */ }
    return
  }
  try { rmSync(worktree, { recursive: true, force: true }) } catch { /* ignore */ }
}
