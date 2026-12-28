// Cross-platform binary discovery (no shell), version/model probing, and 60s detection cache.
import { execFile, spawnSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const DETECT_TIMEOUT_MS = 3_000
export const DETECT_CACHE_TTL_MS = 60_000

export interface WorkerDetection {
  installed: boolean
  binary?: string
  version?: string
  models: string[]
  note?: string
}

interface CacheEntry {
  expiresAt: number
  value: WorkerDetection
}

const detectCache = new Map<string, CacheEntry>()

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (process.platform !== 'win32') {
      accessSync(filePath, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function windowsCandidates(name: string, env: NodeJS.ProcessEnv): string[] {
  if (/\.[a-z0-9]+$/i.test(name)) return [name]
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean)
  return [name, ...exts.map((ext) => `${name}${ext}`)]
}

/** Synchronous PATH walk without a shell (used for fast register-time defaults). */
export function findOnPathSync(binary: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!binary) return null
  const pathVal = env.PATH ?? env.Path ?? ''
  if (!pathVal) return null
  const dirs = pathVal.split(delimiter).filter(Boolean)
  const names = process.platform === 'win32' ? windowsCandidates(binary, env) : [binary]
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * Find an executable on PATH without spawning a shell.
 * Uses `where` on Windows and a direct PATH walk on POSIX platforms. Never throws.
 */
export async function findOnPath(binary: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (!binary) return null
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where', [binary], {
        timeout: DETECT_TIMEOUT_MS,
        env,
        maxBuffer: 256 * 1024,
      })
      for (const raw of String(stdout).split(/\r?\n/)) {
        const line = raw.trim()
        if (line && isExecutableFile(line)) return line
      }
      return null
    } catch {
      return findOnPathSync(binary, env)
    }
  }
  return findOnPathSync(binary, env)
}

/** Run a binary with args (no shell) and a hard timeout. Never throws. */
export async function execQuiet(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: opts.timeoutMs ?? DETECT_TIMEOUT_MS,
      env: opts.env ?? process.env,
      maxBuffer: 512 * 1024,
    })
    return { ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
  } catch (err: any) {
    return {
      ok: false,
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? ''),
    }
  }
}

/** First non-empty trimmed line of command output, or undefined. */
export function firstLine(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line) return line
  }
  return undefined
}

/** Run `probe()` with a 60s cache keyed by worker id and current PATH. Never throws. */
export async function cachedDetect(
  id: string,
  probe: () => Promise<WorkerDetection>,
  opts: { bypassCache?: boolean; ttlMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<WorkerDetection> {
  const env = opts.env ?? process.env
  const pathKey = env.PATH ?? env.Path ?? ''
  const cacheKey = `${id}\0${pathKey}`
  const now = Date.now()

  if (!opts.bypassCache) {
    const hit = detectCache.get(cacheKey)
    if (hit && hit.expiresAt > now) {
      return { ...hit.value, models: [...hit.value.models] }
    }
  }

  let result: WorkerDetection
  try {
    result = await probe()
  } catch {
    result = { installed: false, models: [], note: `${id} could not be probed on this machine.` }
  }

  detectCache.set(cacheKey, {
    expiresAt: now + (opts.ttlMs ?? DETECT_CACHE_TTL_MS),
    value: result,
  })
  return { ...result, models: [...result.models] }
}

export function clearDetectCache(): void {
  detectCache.clear()
}

/** Synchronous `where` helper on Windows, PATH walk elsewhere (unused in hot paths). */
export function hasBinarySync(binary: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform === 'win32') {
    try {
      const res = spawnSync('where', [binary], { stdio: 'ignore', timeout: 1500, env })
      if (res.status === 0) return true
    } catch { /* fall back */ }
  }
  return findOnPathSync(binary, env) !== null
}
