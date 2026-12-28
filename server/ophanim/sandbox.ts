// Per-errand Linux sandbox using bubblewrap (bwrap); honest degradation on other OSes or when missing.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Watchtower } from '../../shared/types.ts'
import { config } from '../core/config.ts'
import { settings } from '../core/settings.ts'
import { findOnPathSync } from './workers/detect.ts'

export type SandboxMode = 'auto' | 'required' | 'off'

export interface SandboxAvailability {
  available: boolean
  bwrapPath?: string
  reason?: string
}

export interface SandboxStatus {
  mode: SandboxMode
  available: boolean
  active: boolean
  bwrapPath?: string
  reason?: string
}

export interface SandboxWrapOpts {
  cwd: string
  network: boolean
  extraRo?: string[]
  extraRw?: string[]
  /** Optional overrides (auto-resolved from settings, config, git worktree, and homedir when omitted). */
  mode?: SandboxMode
  dataDir?: string
  gitCommonDir?: string
  tmpDir?: string
  hiddenDirs?: string[]
  homeDir?: string
  /** Override bwrap binary path for tests (pass null to simulate missing bwrap). */
  bwrapPath?: string | null
  /** Override platform for tests. */
  platform?: NodeJS.Platform
}

export interface WrappedCommand {
  cmd: string
  args: string[]
  sandboxed: boolean
  reason?: string
}

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function isExistingPath(p: string): boolean {
  try {
    return existsSync(p)
  } catch {
    return false
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Read the git common dir of a worktree synchronously (no subprocess). */
export function resolveGitCommonDirSync(worktree: string): { gitDir?: string; commonDir?: string } {
  const dotGit = join(worktree, '.git')
  if (!existsSync(dotGit)) return {}
  try {
    const st = statSync(dotGit)
    if (st.isDirectory()) {
      return { gitDir: resolve(dotGit), commonDir: resolve(dotGit) }
    }
    if (!st.isFile()) return {}
    const content = readFileSync(dotGit, 'utf8')
    const match = content.match(/^gitdir:\s*(.+)$/m)
    if (!match?.[1]) return {}
    const gitDir = resolve(worktree, match[1].trim())
    const commonFile = join(gitDir, 'commondir')
    if (existsSync(commonFile)) {
      const rel = readFileSync(commonFile, 'utf8').trim()
      if (rel) {
        return { gitDir, commonDir: resolve(gitDir, rel) }
      }
    }
    return { gitDir, commonDir: gitDir }
  } catch {
    return {}
  }
}

export function readSandboxMode(): SandboxMode {
  try {
    const v = settings.get<string>('ophanim.sandbox')
    if (v === 'auto' || v === 'required' || v === 'off') return v
  } catch { /* setting not defined yet */ }
  return 'auto'
}

export function detectSandbox(opts: { bwrapPath?: string | null; platform?: NodeJS.Platform } = {}): SandboxAvailability {
  const platform = opts.platform ?? process.platform
  if (platform !== 'linux') {
    const osName = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform
    return { available: false, reason: `Bubblewrap sandboxing is only available on Linux (this machine runs ${osName}).` }
  }
  const found = opts.bwrapPath !== undefined ? opts.bwrapPath : findOnPathSync('bwrap')
  if (!found) {
    return { available: false, reason: 'bwrap is not installed on this machine.' }
  }
  return { available: true, bwrapPath: found }
}

export function getSandboxStatus(
  mode: SandboxMode = readSandboxMode(),
  opts: { bwrapPath?: string | null; platform?: NodeJS.Platform } = {},
): SandboxStatus {
  if (mode === 'off') {
    return {
      mode,
      available: detectSandbox(opts).available,
      active: false,
      reason: 'Sandbox is turned off in settings (ophanim.sandbox = off).',
    }
  }
  const avail = detectSandbox(opts)
  return {
    mode,
    available: avail.available,
    active: avail.available,
    bwrapPath: avail.bwrapPath,
    reason: avail.reason,
  }
}

export function sandboxRequiredMessage(status: SandboxStatus): string {
  const detail = status.reason ?? 'bwrap is not available on this machine.'
  return `Sandbox is required by ophanim.sandbox, but it is unavailable: ${detail}`
}

/**
 * Wrap a command invocation in Linux bubblewrap when available and enabled.
 * Returns the command unchanged when sandbox is off or unavailable (throws if mode is 'required').
 */
export function wrap(cmd: string, args: string[], opts: SandboxWrapOpts): WrappedCommand {
  const mode = opts.mode ?? readSandboxMode()
  if (mode === 'off') {
    return { cmd, args: [...args], sandboxed: false, reason: 'Sandbox is turned off in settings.' }
  }

  const avail = detectSandbox({ bwrapPath: opts.bwrapPath, platform: opts.platform })
  if (!avail.available || !avail.bwrapPath) {
    if (mode === 'required') {
      throw new Error(sandboxRequiredMessage({ mode, available: false, active: false, reason: avail.reason }))
    }
    return { cmd, args: [...args], sandboxed: false, reason: avail.reason }
  }

  const cwd = resolve(opts.cwd)
  const home = resolve(opts.homeDir ?? homedir())
  const dataDir = opts.dataDir ? resolve(opts.dataDir) : resolve(config.dataDir)
  const { gitDir, commonDir } = opts.gitCommonDir
    ? { gitDir: undefined, commonDir: resolve(opts.gitCommonDir) }
    : resolveGitCommonDirSync(cwd)

  const bwrapArgs: string[] = [
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
  ]

  // Hide ~/.ssh, ~/.gnupg, hub data dir (Ark key + DB), and every other project with --tmpfs.
  // Skip paths inside /tmp (already replaced by a fresh --tmpfs /tmp) and non-existent paths
  // (bwrap cannot mkdir a mountpoint on top of --ro-bind / /).
  const rawHidden = [
    join(home, '.ssh'),
    join(home, '.gnupg'),
    join(home, '.aws'),
    join(home, '.kube'),
    join(home, '.docker'),
    join(home, '.config', 'gh'),
    join(home, '.config', 'miracle'), // a lasting agent key (scripts/agent-login.ts); an errand has its own
    dataDir,
    ...(opts.hiddenDirs ?? []),
  ]

  const hiddenSet = new Set<string>()
  for (const h of rawHidden) {
    if (!h) continue
    const abs = resolve(h)
    if (abs === '/' || abs === '/tmp' || isInside('/tmp', abs)) continue
    if (isInside(cwd, abs)) continue
    if (commonDir && (abs === commonDir || isInside(commonDir, abs))) continue
    if (!isExistingDir(abs)) continue
    hiddenSet.add(abs)
  }

  // Apply shallowest hides first so subsequent binds can punch through cleanly.
  const hiddenSorted = [...hiddenSet].sort((a, b) => a.length - b.length)
  for (const dir of hiddenSorted) {
    bwrapArgs.push('--tmpfs', dir)
  }

  // Extra read-only binds (applied after hides so explicitly allowed paths remain readable).
  // Also preserve a command binary that lives under /tmp (common in tests with fake PATH scripts).
  const roCandidates = [...(opts.extraRo ?? [])]
  const resolvedCmd = isAbsolute(cmd) ? cmd : findOnPathSync(cmd)
  if (resolvedCmd && isInside('/tmp', resolvedCmd)) {
    roCandidates.push(resolvedCmd)
  }

  const seenRo = new Set<string>()
  for (const p of roCandidates) {
    if (!p) continue
    const abs = resolve(p)
    if (seenRo.has(abs) || !isExistingPath(abs)) continue
    seenRo.add(abs)
    bwrapArgs.push('--ro-bind', abs, abs)
  }

  // Writable binds: worktree, git common dir (+ gitdir if outside common dir), per-errand tmp, worker state dirs.
  const rwCandidates: string[] = [cwd]
  if (commonDir && !isInside(cwd, commonDir)) rwCandidates.push(commonDir)
  if (gitDir && !isInside(cwd, gitDir) && (!commonDir || !isInside(commonDir, gitDir))) {
    rwCandidates.push(gitDir)
  }
  if (opts.tmpDir) rwCandidates.push(resolve(opts.tmpDir))
  for (const p of opts.extraRw ?? []) {
    if (p) rwCandidates.push(resolve(p))
  }

  const seenRw = new Set<string>()
  for (const abs of rwCandidates) {
    if (seenRw.has(abs) || !isExistingPath(abs)) continue
    seenRw.add(abs)
    bwrapArgs.push('--bind', abs, abs)
  }

  // Mask repository git hooks and config read-only so a sandboxed worker cannot plant a post-merge hook escape.
  if (commonDir) {
    for (const protectedSub of ['hooks', 'config']) {
      const target = join(commonDir, protectedSub)
      if (isExistingPath(target)) {
        bwrapArgs.push('--ro-bind', target, target)
      }
    }
  }

  bwrapArgs.push('--unshare-pid', '--die-with-parent', '--new-session')
  if (!opts.network) {
    bwrapArgs.push('--unshare-net')
  }
  bwrapArgs.push('--chdir', cwd, '--', cmd, ...args)

  return {
    cmd: avail.bwrapPath,
    args: bwrapArgs,
    sandboxed: true,
  }
}

/** Build the `sandbox` host Watchtower tile showing on, off, or missing. */
export function sandboxWatchtower(
  mode: SandboxMode = readSandboxMode(),
  opts: { bwrapPath?: string | null; platform?: NodeJS.Platform } = {},
): Watchtower {
  if (mode === 'off') {
    return {
      id: 'sandbox',
      label: 'Sandbox',
      group: 'host',
      status: 'warn',
      value: 'off',
      detail: 'Turned off in settings (ophanim.sandbox = off). Workers run directly on the host.',
    }
  }
  const avail = detectSandbox(opts)
  if (avail.available) {
    return {
      id: 'sandbox',
      label: 'Sandbox',
      group: 'host',
      status: 'ok',
      value: 'on',
      detail: 'Bubblewrap (bwrap) isolates each errand worktree.',
    }
  }
  return {
    id: 'sandbox',
    label: 'Sandbox',
    group: 'host',
    status: mode === 'required' ? 'down' : 'warn',
    value: 'missing',
    detail: mode === 'required'
      ? `${avail.reason ?? 'bwrap not found.'} Errands are blocked while ophanim.sandbox is required.`
      : `${avail.reason ?? 'bwrap not found.'} Errands run without a sandbox.`,
  }
}
