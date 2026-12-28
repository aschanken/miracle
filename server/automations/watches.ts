// Project-scoped file watches (`fs.watch`, 2s debounce, strictly inside registered project roots).
import { existsSync, lstatSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { recordAutomationEvent } from './hooks.ts'
import type { AutomationRule } from './rules.ts'

export const DEFAULT_WATCH_DEBOUNCE_MS = 2_000
export const WATCH_ACTOR: Actor = { kind: 'system', id: 'automations:watch', name: 'File watch' }

/** Return true if a relative path inside a project touches `.git`, `node_modules`, or `.project/errands`. */
export function isForbiddenWatchRelPath(relPath: string): boolean {
  const segs = relPath.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.')
  if (segs.length === 0) return false
  for (const s of segs) {
    if (s === '.git' || s === 'node_modules') return true
  }
  if (segs[0] === '.project' && segs[1] === 'errands') return true
  return false
}

function nearestExistingRealpath(p: string): string {
  let cur = p
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return existsSync(cur) ? realpathSync(cur) : cur
}

/**
 * Validate that `rawPath` stays strictly inside `projectRoot` (even across symlinks)
 * and never targets `.git`, `node_modules`, or `.project/errands`.
 */
export function validateWatchPath(
  projectRoot: string,
  rawPath: string,
): { realRoot: string; target: string; relPath: string } {
  if (!projectRoot || !existsSync(projectRoot)) {
    throw new ToolError('Project root directory does not exist.', 400)
  }
  if (rawPath.includes('\0')) {
    throw new ToolError('Watch path contains an invalid character.', 400)
  }
  const trimmed = rawPath.trim() || '.'
  if (isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed)) {
    throw new ToolError('Watch path must be relative to the project root.', 400)
  }

  const realRoot = realpathSync(projectRoot)
  const candidate = resolve(realRoot, trimmed)
  const lexicalRel = relative(realRoot, candidate)
  if (lexicalRel.startsWith('..') || isAbsolute(lexicalRel)) {
    throw new ToolError('Watch path must stay inside the registered project root.', 400)
  }
  if (isForbiddenWatchRelPath(lexicalRel)) {
    throw new ToolError('Cannot watch .git, node_modules, or .project/errands.', 400)
  }

  // Resolve symlinks on the target (or nearest existing ancestor) so symlinks cannot escape the project root.
  const realTarget = existsSync(candidate) ? realpathSync(candidate) : nearestExistingRealpath(candidate)
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    throw new ToolError('Watch path must stay inside the registered project root (symlinks outside are forbidden).', 400)
  }
  const realRel = relative(realRoot, realTarget)
  if (isForbiddenWatchRelPath(realRel)) {
    throw new ToolError('Cannot watch .git, node_modules, or .project/errands.', 400)
  }

  const normalizedRel = lexicalRel ? lexicalRel.replace(/\\/g, '/') : '.'
  return { realRoot, target: candidate, relPath: normalizedRel }
}

interface ActiveWatch {
  key: string
  project: string
  realRoot: string
  watcher: FSWatcher
}

export function createFileWatchManager(core: Core, opts: { watchDebounceMs?: number } = {}) {
  const debounceMs = opts.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
  const active = new Map<string, ActiveWatch>()
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  function resolveProjectRoot(projectId: string): string | undefined {
    try {
      const p = core.services.ladder?.get?.(projectId)
      if (typeof p?.path === 'string' && p.path) return p.path
    } catch { /* ignore */ }
    return undefined
  }

  function emitFileChanged(project: string, realRoot: string, absPath: string, relPath: string, eventType: string): void {
    if (disposed) return
    if (isForbiddenWatchRelPath(relPath)) return
    // Re-check symlink containment if the file still exists on disk.
    if (existsSync(absPath)) {
      try {
        const real = realpathSync(absPath)
        if (real !== realRoot && !real.startsWith(realRoot + sep)) return
        if (isForbiddenWatchRelPath(relative(realRoot, real))) return
      } catch {
        return
      }
    }

    const summary = `File changed in ${project}: ${relPath}`
    const eventId = recordAutomationEvent(core, {
      kind: 'file',
      source: `${project}:${relPath}`,
      project,
      trust: 'system',
      summary,
      payload: { project, path: relPath, eventType },
    })

    const ev = core.scroll.append({
      type: 'file.changed',
      actor: WATCH_ACTOR,
      project,
      summary,
      data: {
        trust: 'system',
        project,
        path: relPath,
        eventType,
        eventId,
      },
    })

    core.db.prepare('UPDATE automation_events SET scroll_id = ? WHERE id = ?').run(ev.id, eventId)
  }

  function scheduleEmit(project: string, realRoot: string, absPath: string, relPath: string, eventType: string): void {
    if (disposed) return
    if (isForbiddenWatchRelPath(relPath)) return
    const key = `${project}\0${relPath}`
    const existing = pending.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      pending.delete(key)
      emitFileChanged(project, realRoot, absPath, relPath, eventType)
    }, debounceMs)
    timer.unref()
    pending.set(key, timer)
  }

  function startOne(key: string, project: string, watchPath: string): void {
    const root = resolveProjectRoot(project)
    if (!root || !existsSync(root)) return
    let validated: { realRoot: string; target: string; relPath: string }
    try {
      validated = validateWatchPath(root, watchPath)
    } catch {
      return
    }
    if (!existsSync(validated.target)) return

    let isDir = false
    try {
      const st = lstatSync(validated.target)
      if (st.isSymbolicLink()) {
        const real = realpathSync(validated.target)
        if (real !== validated.realRoot && !real.startsWith(validated.realRoot + sep)) return
      }
      isDir = statSync(validated.target).isDirectory()
    } catch {
      return
    }

    const dirToWatch = isDir ? validated.target : dirname(validated.target)
    const onlyFile = isDir ? undefined : basename(validated.target)

    const onEvent = (eventType: string, filename: string | Buffer | null) => {
      if (disposed) return
      const name = filename ? String(filename) : onlyFile
      if (!name) return
      if (onlyFile && name !== onlyFile) return
      const absPath = resolve(dirToWatch, name)
      const rel = relative(validated.realRoot, absPath)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
      const posixRel = rel.replace(/\\/g, '/')
      if (isForbiddenWatchRelPath(posixRel)) return
      scheduleEmit(project, validated.realRoot, absPath, posixRel, eventType)
    }

    let watcher: FSWatcher
    try {
      watcher = isDir
        ? watch(dirToWatch, { recursive: true, persistent: false }, onEvent)
        : watch(dirToWatch, { persistent: false }, onEvent)
    } catch {
      try {
        watcher = watch(dirToWatch, { persistent: false }, onEvent)
      } catch {
        return
      }
    }

    watcher.on('error', () => {
      try { watcher.close() } catch { /* ignore */ }
      if (active.get(key)?.watcher === watcher) active.delete(key)
    })

    active.set(key, { key, project, realRoot: validated.realRoot, watcher })
  }

  /** Reconcile active `fs.watch` handles with the current list of enabled file rules. */
  function sync(rules: AutomationRule[]): void {
    if (disposed) return
    const wanted = new Map<string, { project: string; path: string }>()
    for (const r of rules) {
      if (!r.enabled || r.when.type !== 'file') continue
      const key = `${r.when.project}\0${r.when.path}`
      if (!wanted.has(key)) wanted.set(key, { project: r.when.project, path: r.when.path })
    }

    for (const [key, item] of active) {
      if (!wanted.has(key)) {
        try { item.watcher.close() } catch { /* ignore */ }
        active.delete(key)
      }
    }

    for (const [key, spec] of wanted) {
      if (!active.has(key)) startOne(key, spec.project, spec.path)
    }
  }

  function dispose(): void {
    disposed = true
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
    for (const item of active.values()) {
      try { item.watcher.close() } catch { /* ignore */ }
    }
    active.clear()
  }

  return {
    sync,
    dispose,
    activeCount: () => active.size,
  }
}
