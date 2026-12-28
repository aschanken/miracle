import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { ToolError } from '../core/tools.ts'

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
let tmpSeq = 0

/**
 * Validate a project, node, spec, errand, or remembrance identifier so it can
 * never escape `.project/` via traversal, slashes, or absolute paths.
 */
export function assertSafeId(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new ToolError(`Invalid ${label}`, 400)
  }
  if (
    isAbsolute(value) ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.includes('..') ||
    !SAFE_ID_RE.test(value)
  ) {
    throw new ToolError(`Unsafe ${label}: ${value}`, 400)
  }
  return value
}

/** Resolve parts beneath `baseDir` and assert the result stays inside `baseDir`. */
export function safeJoin(baseDir: string, ...parts: string[]): string {
  const root = resolve(baseDir)
  const target = resolve(root, ...parts)
  if (target !== root && !target.startsWith(root + sep)) {
    throw new ToolError('Path escapes .project/', 400)
  }
  return target
}

export function projectDir(repoPath: string): string {
  return resolve(repoPath, '.project')
}

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_.]+$/g, '')
    .replace(/\.{2,}/g, '-')
  return slug || 'project'
}

/** Write UTF-8 text atomically via a sibling temp file and rename. */
export function writeFileAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${++tmpSeq}`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, filePath)
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* ignore cleanup errors */ }
    throw err
  }
}
