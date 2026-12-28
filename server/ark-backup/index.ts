// Real backups: notes in git, full tar.gz snapshots (consistent SQLite VACUUM INTO + notes, artifacts,
// uploads, plugin data), optional verified off-folder mirror with Ark-passphrase AES-256-GCM encryption,
// daily/weekly retention, Vigil office, owner-only routes, and gated backup.now tool.
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { encryptFile, hashFile, HEADER_SIZE, TAG_SIZE } from './crypto.ts'
import { createNotesGit, type GitCommitResult } from './notes-git.ts'
import { formatSnapshotName, parseSnapshotName, pruneDir } from './retention.ts'
import { collectEntries, writeTarGz } from './tar.ts'

const EXCLUDE_TOP = new Set([
  'miracle.db',
  'miracle.db-wal',
  'miracle.db-shm',
  'miracle.db-journal',
  'backups',
  'worktrees',
  'tmp',
  'cache',
  'caches',
  '.cache',
])

const VALID_DOWNLOAD_NAME = /^miracle-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz$/

export interface BackupInfo {
  name: string
  size: number
  when: string
  sha256?: string
  mirrored: boolean
  encrypted: boolean
  mirrorPath?: string
}

export interface MirrorResult {
  mirrored: boolean
  encrypted: boolean
  path?: string
  size?: number
  sha256?: string
  reason?: string
}

export interface SnapshotResult extends BackupInfo {
  path: string
  entries: number
  mirrorError?: string
  notesGit?: GitCommitResult
}

export interface PruneResult {
  localRemoved: string[]
  mirrorRemoved: string[]
}

export interface BackupService {
  commitNotes(actor?: Actor): Promise<GitCommitResult>
  snapshot(opts?: { actor?: Actor; at?: Date; commitNotes?: boolean }): Promise<SnapshotResult>
  mirror(localPath: string, sha256: string, size: number): Promise<MirrorResult>
  prune(actor?: Actor): PruneResult
  list(): BackupInfo[]
  dispose(): void
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function readSidecarSha(filePath: string): string | undefined {
  const sidecar = `${filePath}.sha256`
  if (!existsSync(sidecar)) return undefined
  try {
    const token = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0]
    return /^[0-9a-f]{64}$/i.test(token) ? token.toLowerCase() : undefined
  } catch {
    return undefined
  }
}

function writeSidecarSha(filePath: string, sha256: string, fileName: string): void {
  writeFileSync(`${filePath}.sha256`, `${sha256}  ${fileName}\n`, 'utf8')
}

export function register(
  core: Core,
  opts: { notesDebounceMs?: number; notesSettleMs?: number } = {},
): BackupService {
  const s = core.settings
  s.define({
    key: 'backup.mirrorDir',
    group: 'hub',
    label: 'Backup mirror folder',
    description: 'An absolute path to another disk, mounted share or synced folder where each verified snapshot is copied. Leave empty to keep backups only in the data folder.',
    type: 'string',
    default: '',
  })
  s.define({
    key: 'backup.keepDaily',
    group: 'hub',
    label: 'Daily backups kept',
    description: 'How many daily full snapshots to keep in both the data folder and the mirror folder.',
    type: 'number',
    default: 7,
    min: 1,
    max: 90,
    unit: 'days',
  })
  s.define({
    key: 'backup.keepWeekly',
    group: 'hub',
    label: 'Weekly backups kept',
    description: 'How many weekly full snapshots to keep in both the data folder and the mirror folder.',
    type: 'number',
    default: 4,
    min: 0,
    max: 52,
    unit: 'weeks',
  })

  const fullDir = join(core.config.dataDir, 'backups', 'full')
  const notesGit = createNotesGit(core, { debounceMs: opts.notesDebounceMs, settleMs: opts.notesSettleMs })

  // Debounced git commit whenever notes change through Orison.
  const offNotes = core.scroll.on('note.*', () => notesGit.schedule())

  function resolveMirrorDir(): { dir?: string; reason?: string } {
    const raw = String(s.get<string>('backup.mirrorDir') ?? '').trim()
    if (!raw) return { reason: 'No mirror folder is set (setting backup.mirrorDir is empty).' }
    if (!isAbsolute(raw)) return { reason: `Mirror folder "${raw}" must be an absolute path.` }
    const abs = resolve(raw)
    if (!existsSync(abs)) return { reason: `Mirror folder "${abs}" does not exist.` }
    let st
    try { st = statSync(abs) } catch { return { reason: `Mirror folder "${abs}" cannot be read.` } }
    if (!st.isDirectory()) return { reason: `Mirror path "${abs}" is not a folder.` }
    if (abs === resolve(fullDir)) return { reason: 'Mirror folder must be a different folder from backups/full.' }
    return { dir: abs }
  }

  async function mirror(localPath: string, localSha256: string, localSize: number): Promise<MirrorResult> {
    const resolved = resolveMirrorDir()
    if (!resolved.dir) {
      return { mirrored: false, encrypted: false, reason: resolved.reason }
    }
    const mirrorDir = resolved.dir
    const baseName = localPath.split(/[\\/]/).pop()!
    const passphrase = core.ark.get('backup', 'passphrase')
    const encrypted = Boolean(passphrase)
    const dstName = encrypted ? `${baseName}.enc` : baseName
    const dstPath = join(mirrorDir, dstName)
    const tmpPath = join(mirrorDir, `.tmp-${dstName}-${randomBytes(4).toString('hex')}`)

    try {
      let expectedSize: number
      let expectedSha: string

      if (encrypted && passphrase) {
        const enc = await encryptFile(localPath, tmpPath, passphrase)
        expectedSize = enc.size
        expectedSha = enc.sha256
        if (expectedSize !== localSize + HEADER_SIZE + TAG_SIZE) {
          throw new Error(`Encrypted mirror size mismatch (expected ${localSize + HEADER_SIZE + TAG_SIZE}, got ${expectedSize}).`)
        }
      } else {
        copyFileSync(localPath, tmpPath)
        expectedSize = localSize
        expectedSha = localSha256
      }

      renameSync(tmpPath, dstPath)

      // Read back from the mirror destination and verify both byte size and SHA-256.
      const check = await hashFile(dstPath)
      if (check.size !== expectedSize || check.sha256 !== expectedSha) {
        rmSync(dstPath, { force: true })
        throw new Error('Mirrored snapshot failed size/SHA-256 verification.')
      }

      writeSidecarSha(dstPath, check.sha256, dstName)
      return {
        mirrored: true,
        encrypted,
        path: dstPath,
        size: check.size,
        sha256: check.sha256,
      }
    } catch (err) {
      rmSync(tmpPath, { force: true })
      throw err
    }
  }

  async function snapshot(snapOpts: { actor?: Actor; at?: Date; commitNotes?: boolean } = {}): Promise<SnapshotResult> {
    const actor = snapOpts.actor ?? SYSTEM
    let gitRes: GitCommitResult | undefined
    if (snapOpts.commitNotes !== false) {
      gitRes = await notesGit.commitNow(actor)
    }

    mkdirSync(fullDir, { recursive: true })
    const name = formatSnapshotName(snapOpts.at ?? new Date())
    const finalPath = join(fullDir, name)
    const tmpTar = join(fullDir, `.tmp-${name}-${randomBytes(4).toString('hex')}`)
    const dbStageDir = mkdtempSync(join(tmpdir(), 'miracle-backup-db-'))
    const dbCopyPath = join(dbStageDir, 'miracle.db')

    let tarRes: { size: number; sha256: string; entries: number }
    try {
      // Lock against concurrent notes git commits so notes/.git is consistent while archiving.
      tarRes = await notesGit.withLock(async () => {
        core.db.exec(`VACUUM INTO '${dbCopyPath.replace(/'/g, "''")}'`)
        await core.services.gitcare?.saveNow?.()
        const projectArtifactEntries: { arcPath: string; fsPath: string }[] = []
        try {
          const projects = (core.services.ladder?.list?.() ?? []) as { id: string; path: string; kept?: boolean }[]
          for (const p of projects) {
            if (!p?.id || !p?.path) continue
            // A project the hub keeps lives under <data>/projects/, which the data walk below already takes whole.
            if (p.kept) continue
            const papers = resolve(p.path, '.project')
            // The rest of its papers are in no repository, so this is the only other copy of them.
            if (existsSync(papers)) for (const item of collectEntries(papers, new Set(['artifacts', '.trash']))) projectArtifactEntries.push({ arcPath: `project-notes/${p.id}/${item.arcPath}`, fsPath: item.fsPath })
            const pArtDir = join(papers, 'artifacts')
            if (!existsSync(pArtDir)) continue
            for (const item of collectEntries(pArtDir, new Set(['.trash']))) {
              projectArtifactEntries.push({
                arcPath: `project-artifacts/${p.id}/${item.arcPath}`,
                fsPath: item.fsPath,
              })
            }
          }
        } catch { /* optional */ }
        const entries = [
          { arcPath: 'miracle.db', fsPath: dbCopyPath },
          ...collectEntries(core.config.dataDir, EXCLUDE_TOP),
          ...projectArtifactEntries,
        ]
        return writeTarGz(tmpTar, entries)
      })
      renameSync(tmpTar, finalPath)
      try { chmodSync(finalPath, 0o600) } catch { /* windows */ }
      writeSidecarSha(finalPath, tarRes.sha256, name)
    } catch (err) {
      rmSync(tmpTar, { force: true })
      throw err
    } finally {
      rmSync(dbStageDir, { recursive: true, force: true })
    }

    const when = statSync(finalPath).mtime.toISOString()
    let mir: MirrorResult = { mirrored: false, encrypted: false }
    let mirrorError: string | undefined
    try {
      mir = await mirror(finalPath, tarRes.sha256, tarRes.size)
      if (!mir.mirrored) mirrorError = mir.reason
    } catch (err: any) {
      mirrorError = err instanceof Error ? err.message : String(err)
    }

    const where = mir.mirrored
      ? ` and mirrored${mir.encrypted ? ' (encrypted)' : ''} to ${mir.path}`
      : ''
    core.scroll.append({
      type: 'backup.created',
      actor,
      summary: `Created backup ${name} (${humanSize(tarRes.size)})${where}.`,
      data: {
        name,
        size: tarRes.size,
        sha256: tarRes.sha256,
        mirrored: mir.mirrored,
        encrypted: mir.encrypted,
        ...(mir.path ? { mirrorPath: mir.path } : {}),
        ...(mirrorError ? { mirrorError } : {}),
      },
    })

    return {
      name,
      path: finalPath,
      size: tarRes.size,
      when,
      sha256: tarRes.sha256,
      entries: tarRes.entries,
      mirrored: mir.mirrored,
      encrypted: mir.encrypted,
      mirrorPath: mir.path,
      ...(mirrorError ? { mirrorError } : {}),
      ...(gitRes ? { notesGit: gitRes } : {}),
    }
  }

  function prune(actor: Actor = SYSTEM): PruneResult {
    const keepDaily = s.get<number>('backup.keepDaily')
    const keepWeekly = s.get<number>('backup.keepWeekly')
    const localRemoved = pruneDir(fullDir, keepDaily, keepWeekly)
    const { dir: mirrorDir } = resolveMirrorDir()
    const mirrorRemoved = mirrorDir ? pruneDir(mirrorDir, keepDaily, keepWeekly) : []

    if (localRemoved.length || mirrorRemoved.length) {
      const parts = [
        localRemoved.length && `${localRemoved.length} local`,
        mirrorRemoved.length && `${mirrorRemoved.length} mirrored`,
      ].filter(Boolean)
      core.scroll.append({
        type: 'backup.pruned',
        actor,
        summary: `Pruned old backups (${parts.join(', ')}).`,
        data: { localRemoved, mirrorRemoved },
      })
    }
    return { localRemoved, mirrorRemoved }
  }

  function list(): BackupInfo[] {
    const byBase = new Map<string, BackupInfo>()
    const { dir: mirrorDir } = resolveMirrorDir()

    if (existsSync(fullDir)) {
      for (const name of readdirSync(fullDir)) {
        const parsed = parseSnapshotName(name)
        if (!parsed || parsed.encrypted) continue
        const p = join(fullDir, name)
        let st
        try { st = statSync(p) } catch { continue }
        byBase.set(parsed.baseName, {
          name: parsed.baseName,
          size: st.size,
          when: st.mtime.toISOString(),
          sha256: readSidecarSha(p),
          mirrored: false,
          encrypted: false,
        })
      }
    }

    if (mirrorDir && existsSync(mirrorDir)) {
      for (const name of readdirSync(mirrorDir)) {
        const parsed = parseSnapshotName(name)
        if (!parsed) continue
        const p = join(mirrorDir, name)
        let st
        try { st = statSync(p) } catch { continue }
        const existing = byBase.get(parsed.baseName)
        if (existing) {
          existing.mirrored = true
          existing.encrypted = existing.encrypted || parsed.encrypted
          existing.mirrorPath = p
        } else {
          byBase.set(parsed.baseName, {
            name: parsed.name,
            size: st.size,
            when: st.mtime.toISOString(),
            sha256: readSidecarSha(p),
            mirrored: true,
            encrypted: parsed.encrypted,
            mirrorPath: p,
          })
        }
      }
    }

    return [...byBase.values()].sort((a, b) => b.name.localeCompare(a.name))
  }

  // ── Vigil office: backup (order 12, every 24h, needsModel false, default on) ──
  const vigilActor: Actor = { kind: 'system', id: 'vigil', name: 'The Vigil' }
  core.services.vigil?.office({
    id: 'backup',
    label: 'Full backup',
    order: 12,
    everyHours: 24,
    needsModel: false,
    defaultEnabled: true,
    description: 'Commits note history to git, writes a full compressed snapshot of the database, notes, artifacts and uploads, mirrors and verifies it off the data folder when configured, and prunes old snapshots.',
    async run(ctx: any) {
      await ctx.breathe()
      const gitRes = await notesGit.commitNow(vigilActor)
      await ctx.breathe()
      const snap = await snapshot({ actor: vigilActor, commitNotes: false })
      await ctx.breathe()
      const pruned = prune(vigilActor)

      if (snap.mirrored) {
        ctx.resolve('backup:nomirror')
      } else {
        const reason = snap.mirrorError ?? 'No mirror folder is set.'
        ctx.find({
          key: 'backup:nomirror',
          kind: 'machine',
          title: 'Backups still live on one disk',
          body: `Every Miracle snapshot is still stored only inside the hub's own data folder (${reason})\n\nSet **Backup mirror folder** (\`backup.mirrorDir\` in Settings → The hub) to an absolute path on another disk, a mounted share, or a synced folder. To encrypt mirrored snapshots, also save a passphrase in the Ark under \`backup\` / \`passphrase\`.`,
        })
      }

      const parts: string[] = [
        `Saved ${snap.name} (${humanSize(snap.size)}) to ${snap.path}`,
      ]
      if (snap.mirrored && snap.mirrorPath) {
        const mirSize = existsSync(snap.mirrorPath) ? humanSize(statSync(snap.mirrorPath).size) : humanSize(snap.size)
        parts.push(`mirrored${snap.encrypted ? ' (encrypted)' : ''} (${mirSize}) to ${snap.mirrorPath}`)
      } else {
        parts.push('not mirrored (no working mirror folder)')
      }
      if (gitRes.committed && gitRes.message) parts.push(`git: ${gitRes.message}`)
      const totalPruned = pruned.localRemoved.length + pruned.mirrorRemoved.length
      if (totalPruned) parts.push(`pruned ${totalPruned} old ${totalPruned === 1 ? 'snapshot' : 'snapshots'}`)
      return { did: true, summary: `${parts.join('; ')}.` }
    },
  })

  // ── Owner-only HTTP routes ────────────────────────────────────────────────
  core.app.get('/api/backups', requireYou, (c) => c.json(list()))

  core.app.post('/api/backups', requireYou, async (c) => {
    const res = await snapshot({ actor: c.get('actor') })
    return c.json(res, 201)
  })

  core.app.get('/api/backups/:name', requireYou, (c) => {
    const name = c.req.param('name')
    if (!VALID_DOWNLOAD_NAME.test(name)) {
      throw new ToolError('Invalid backup name.', 400)
    }
    const filePath = join(fullDir, name)
    if (!existsSync(filePath)) {
      throw new ToolError('No such backup.', 404)
    }
    const st = statSync(filePath)
    const body = Readable.toWeb(createReadStream(filePath)) as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="${name}"`,
        'content-length': String(st.size),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    })
  })

  // ── Gated tool: backup.now ────────────────────────────────────────────────
  core.tools.register({
    name: 'backup.now',
    plugin: 'ark-backup',
    description: 'Commit pending note changes to git, write a full compressed snapshot of Miracle data, and copy (and optionally encrypt) it to the configured mirror folder.',
    gated: true,
    palette: { title: 'Back up now', group: 'Hub' },
    inputSchema: {
      type: 'object',
      properties: {
        prune: { type: 'boolean', description: 'Also prune snapshots older than retention limits.' },
      },
    },
    handler: async (input, ctx) => {
      const snap = await snapshot({ actor: ctx.actor })
      const pruned = input?.prune ? prune(ctx.actor) : undefined
      return pruned ? { ...snap, pruned } : snap
    },
  })

  const service: BackupService = {
    commitNotes: (actor) => notesGit.commitNow(actor),
    snapshot,
    mirror,
    prune,
    list,
    dispose: () => { offNotes(); notesGit.dispose() },
  }
  core.services.backup = service
  return service
}
