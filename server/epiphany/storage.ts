// Storage helpers for project-scoped artifacts, boot migration, keeping them out of git, and the `files` capability.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { excludeFileSync, ignoredSync } from '../atlas/git.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { ToolError } from '../core/tools.ts'

export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const MAX_FILES_DIR_BYTES = 50 * 1024 * 1024

export interface ProjectRootLookup {
  root?: string
  reason?: string
}

/** Lazily look up a registered project's root folder through the Ladder service. */
export function lookupProjectRoot(core: Core, scope: string): ProjectRootLookup {
  if (!scope || scope === 'global') return {}
  const ladder = core.services.ladder
  if (!ladder) return { reason: 'Ladder service is not available' }

  const checkPath = (p: unknown): ProjectRootLookup => {
    if (typeof p !== 'string' || !p.trim()) return { reason: `project "${scope}" has no root path` }
    const abs = resolve(p)
    try {
      if (existsSync(abs) && statSync(abs).isDirectory()) return { root: abs }
    } catch {
      // Fall through to missing-root reason.
    }
    return { reason: `project root "${abs}" is missing on disk` }
  }

  let getErr: string | undefined
  if (typeof ladder.get === 'function') {
    try {
      const detail = ladder.get(scope)
      if (detail && typeof detail === 'object' && 'path' in detail) {
        return checkPath((detail as { path?: unknown }).path)
      }
    } catch (err: any) {
      getErr = String(err?.message ?? err)
    }
  }

  if (typeof ladder.list === 'function') {
    try {
      const list = ladder.list()
      if (Array.isArray(list)) {
        const found = list.find((p: any) => p && p.id === scope)
        if (found) return checkPath(found.path)
      }
    } catch {
      // Ignore list failure; fall through to reason below.
    }
  }

  return { reason: getErr ?? `project "${scope}" is not registered in Ladder` }
}

/** Collect every existing `.project/artifacts` folder across registered Ladder projects. */
export function listProjectArtifactRoots(core: Core): { project: string; dir: string }[] {
  const ladder = core.services.ladder
  if (!ladder || typeof ladder.list !== 'function') return []
  let list: any[]
  try {
    const raw = ladder.list()
    list = Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
  const out: { project: string; dir: string }[] = []
  for (const p of list) {
    if (!p || typeof p.id !== 'string' || typeof p.path !== 'string' || !p.path.trim()) continue
    const abs = resolve(p.path)
    try {
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue
      const dir = resolve(abs, '.project', 'artifacts')
      if (existsSync(dir) && statSync(dir).isDirectory()) {
        out.push({ project: p.id, dir })
      }
    } catch {
      // Skip unreadable project root.
    }
  }
  return out
}

/** Keep a project's artifacts out of its git history, in this machine's own list: the repository's files are left alone. */
export function keepArtifactsOut(projectRoot: string): boolean {
  if (ignoredSync(projectRoot, '.project/artifacts/index.html')) return false
  const file = excludeFileSync(projectRoot)
  if (!file) return false
  const line = '/.project/artifacts/'
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (text.split(/\r?\n/).includes(line)) return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`, 'utf8')
  return true
}

/** Recursively map relative POSIX paths of regular files under `rootDir` to byte sizes. */
export function collectDirFiles(rootDir: string, skipDotfiles = false): Map<string, number> {
  const files = new Map<string, number>()
  const walk = (dir: string, relPrefix: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (skipDotfiles && ent.name.startsWith('.')) continue
      const abs = join(dir, ent.name)
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        walk(abs, rel)
      } else if (ent.isFile()) {
        files.set(rel, statSync(abs).size)
      }
    }
  }
  walk(rootDir, '')
  return files
}

/** Total size in bytes of non-dotfile regular files in a directory tree (e.g. one artifact version). */
export function versionDirBytes(vDir: string): number {
  let total = 0
  for (const size of collectDirFiles(vDir, true).values()) total += size
  return total
}

function copyDirTree(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true })
  const entries = readdirSync(srcDir, { withFileTypes: true })
  for (const ent of entries) {
    const src = join(srcDir, ent.name)
    const dst = join(destDir, ent.name)
    if (ent.isDirectory()) {
      copyDirTree(src, dst)
    } else if (ent.isFile()) {
      copyFileSync(src, dst)
    }
  }
}

export interface MigrationMeta {
  id: string
  title: string
  scope: string
}

/**
 * On boot, move any project-scoped artifact folder from `<dataDir>/artifacts/<id>/`
 * to `<projectRoot>/.project/artifacts/<id>/` by copying, verifying file count and sizes,
 * then removing the old copy. Missing project roots leave the artifact in place and log why.
 */
export function migrateProjectArtifacts(
  core: Core,
  artifactsDir: string,
  readMetaFromDir: (dir: string, id: string) => MigrationMeta | undefined,
): void {
  let entries
  try {
    entries = readdirSync(artifactsDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue
    const srcDir = resolve(artifactsDir, ent.name)
    if (!srcDir.startsWith(artifactsDir + sep)) continue

    let meta: MigrationMeta | undefined
    try {
      meta = readMetaFromDir(srcDir, ent.name)
    } catch {
      continue
    }
    if (!meta || !meta.scope || meta.scope === 'global') continue

    const { root, reason } = lookupProjectRoot(core, meta.scope)
    if (!root) {
      const why = reason ?? `project root for "${meta.scope}" is missing`
      console.warn(`[epiphany] leaving artifact "${meta.id}" in data folder: ${why}`)
      core.scroll.append({
        type: 'artifact.migration.skipped',
        actor: SYSTEM,
        project: meta.scope,
        summary: `Left artifact "${meta.title}" in hub data folder: ${why}`,
        data: { artifact: meta.id, scope: meta.scope, reason: why },
      })
      continue
    }

    const base = resolve(root, '.project', 'artifacts')
    const destDir = resolve(base, ent.name)
    if (!destDir.startsWith(base + sep)) continue

    // Never clobber an artifact that already exists at the destination.
    if (existsSync(join(destDir, 'artifact.yaml'))) {
      const why = `destination ${destDir} already contains artifact.yaml`
      console.warn(`[epiphany] leaving artifact "${meta.id}" in data folder: ${why}`)
      core.scroll.append({
        type: 'artifact.migration.skipped',
        actor: SYSTEM,
        project: meta.scope,
        summary: `Left artifact "${meta.title}" in hub data folder: ${why}`,
        data: { artifact: meta.id, scope: meta.scope, reason: why },
      })
      continue
    }

    const hadDest = existsSync(destDir)
    try {
      const srcFiles = collectDirFiles(srcDir, false)
      if (hadDest) rmSync(destDir, { recursive: true, force: true })
      copyDirTree(srcDir, destDir)

      const dstFiles = collectDirFiles(destDir, false)
      let verified = dstFiles.size === srcFiles.size
      let totalBytes = 0
      if (verified) {
        for (const [rel, size] of srcFiles) {
          if (dstFiles.get(rel) !== size) {
            verified = false
            break
          }
          totalBytes += size
        }
      }

      if (!verified) {
        rmSync(destDir, { recursive: true, force: true })
        const why = `verification failed after copying to ${destDir} (expected ${srcFiles.size} files, found ${dstFiles.size})`
        console.warn(`[epiphany] leaving artifact "${meta.id}" in data folder: ${why}`)
        core.scroll.append({
          type: 'artifact.migration.skipped',
          actor: SYSTEM,
          project: meta.scope,
          summary: `Left artifact "${meta.title}" in hub data folder: ${why}`,
          data: { artifact: meta.id, scope: meta.scope, reason: why },
        })
        continue
      }

      try {
        keepArtifactsOut(root)
      } catch (err: any) {
        console.warn(`[epiphany] could not keep artifacts out of git in ${root}: ${err?.message ?? err}`)
      }

      rmSync(srcDir, { recursive: true, force: true })
      core.scroll.append({
        type: 'artifact.moved',
        actor: SYSTEM,
        project: meta.scope,
        summary: `Moved artifact "${meta.title}" to ${meta.scope}/.project/artifacts/${meta.id}`,
        data: {
          artifact: meta.id,
          scope: meta.scope,
          from: srcDir,
          to: destDir,
          files: srcFiles.size,
          bytes: totalBytes,
        },
      })
    } catch (err: any) {
      if (!hadDest && existsSync(destDir)) {
        try { rmSync(destDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
      const why = String(err?.message ?? err)
      console.warn(`[epiphany] failed moving artifact "${meta.id}" to ${destDir}: ${why}`)
      core.scroll.append({
        type: 'artifact.migration.skipped',
        actor: SYSTEM,
        project: meta.scope,
        summary: `Left artifact "${meta.title}" in hub data folder: ${why}`,
        data: { artifact: meta.id, scope: meta.scope, reason: why },
      })
    }
  }
}

/** Validate a plain filename for the `files` capability (no directories, no `..`, no leading dot). */
export function validateArtifactFileName(raw: string): string {
  if (typeof raw !== 'string' || !raw || raw.length > 255) {
    throw new ToolError('Invalid file name', 400)
  }
  if (
    raw === '.'
    || raw === '..'
    || raw.includes('..')
    || raw.includes('/')
    || raw.includes('\\')
    || raw.includes('\0')
    || raw.startsWith('.')
    || /[\x00-\x1f\x7f]/.test(raw)
  ) {
    throw new ToolError('Invalid file name: plain names only, no path separators or ".."', 400)
  }
  return raw
}

/** Resolve a validated file name inside an artifact's `files/` directory. */
export function resolveArtifactFilePath(filesDir: string, rawName: string): { name: string; path: string } {
  const name = validateArtifactFileName(rawName)
  const root = resolve(filesDir)
  const target = resolve(root, name)
  if (!target.startsWith(root + sep) || basename(target) !== name) {
    throw new ToolError('Invalid file name', 400)
  }
  return { name, path: target }
}

export interface ArtifactFileInfo {
  name: string
  bytes: number
  updatedAt: string
}

/** List regular non-dot files in an artifact's `files/` directory. */
export function listArtifactFiles(filesDir: string): { files: ArtifactFileInfo[]; totalBytes: number } {
  let entries
  try {
    entries = readdirSync(filesDir, { withFileTypes: true })
  } catch {
    return { files: [], totalBytes: 0 }
  }
  const files: ArtifactFileInfo[] = []
  let totalBytes = 0
  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('.')) continue
    try {
      const st = statSync(join(filesDir, ent.name))
      files.push({
        name: ent.name,
        bytes: st.size,
        updatedAt: new Date(st.mtimeMs).toISOString(),
      })
      totalBytes += st.size
    } catch {
      // Ignore files deleted concurrently.
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name))
  return { files, totalBytes }
}

/** Compute total bytes in `filesDir`, excluding one filename (for overwrite checks). */
export function otherFilesBytes(filesDir: string, excludeName?: string): number {
  const { files } = listArtifactFiles(filesDir)
  let total = 0
  for (const f of files) {
    if (f.name !== excludeName) total += f.bytes
  }
  return total
}
