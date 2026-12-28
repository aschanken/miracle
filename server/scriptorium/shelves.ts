import { execFile } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { hostLooksPublic, isPrivateAddress } from '../gather/index.ts'

export type ShelfSource =
  | { kind: 'git'; url: string; ref?: string; paths: string[] }
  | { kind: 'files'; dir: string }

export interface ShelfConfig {
  id: string
  title: string
  source: ShelfSource
  version?: string
  versionCommand?: string | string[]
  refTemplate?: string
  enabled?: boolean
}

export interface ShelfStateRow {
  id: string
  commit_sha: string | null
  fetched_at: string | null
  fetched_ref: string | null
  fetched_version: string | null
  installed_version: string | null
  last_error: string | null
}

export interface ShelfView extends ShelfConfig {
  enabled: boolean
  fetched: boolean
  commit?: string
  fetchedAt?: string
  fetchedRef?: string
  fetchedVersion?: string
  installedVersion?: string
  lastError?: string
  effectiveVersion?: string
}

export interface ShelfVersionCheck {
  shelf: ShelfView
  status: 'changed' | 'current' | 'skipped'
  previousVersion?: string
  installedVersion?: string
  targetRef?: string
  reason?: string
}

export interface ScriptoriumOpts {
  /** Override DNS lookup (useful for testing host checks). */
  lookup?: (host: string) => Promise<string[]>
  /** Test hook: maps an approved https:// URL to a local bare repo path after full URL validation. */
  gitRemoteMap?: Record<string, string>
}

export const SHELVES_SETTING_KEY = 'scriptorium.shelves'
export const AGY_DIR_SETTING_KEY = 'scriptorium.agyDir'
export const SESSIONS_LEFT_OUT_KEY = 'scriptorium.sessionsLeftOut'

export const DEFAULT_SHELVES: ShelfConfig[] = [
  {
    id: 'llama-cpp',
    title: 'llama.cpp docs',
    source: {
      kind: 'git',
      url: 'https://github.com/ggml-org/llama.cpp.git',
      paths: ['docs', 'README.md', 'tools/server/README.md'],
    },
    versionCommand: ['llama-server', '--version'],
    refTemplate: 'b{version}',
    enabled: false,
  },
  {
    id: 'comfyui',
    title: 'ComfyUI docs',
    source: {
      kind: 'git',
      url: 'https://github.com/Comfy-Org/docs.git',
      paths: ['README.md', 'tutorials', 'development', 'installation'],
    },
    enabled: false,
  },
]

const SHELF_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/
const VERSION_CMD_TIMEOUT_MS = 5_000
const GIT_TIMEOUT_MS = 120_000

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

export function isValidRef(ref: string): boolean {
  if (!ref || !SAFE_REF_RE.test(ref)) return false
  if (ref.includes('..') || ref.includes('@{') || ref.endsWith('/') || ref.endsWith('.lock')) return false
  return true
}

function validateSparsePath(p: string): string {
  const cleaned = p.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  if (!cleaned || cleaned.includes('\0') || cleaned.startsWith('-')) {
    throw new ToolError(`Invalid shelf path: ${p}`, 400)
  }
  const segs = cleaned.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new ToolError(`Shelf path must stay relative inside the repo: ${p}`, 400)
  }
  return cleaned
}

export function checkGitUrlSyntax(raw: string): URL {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ToolError('Git shelf URL is required.', 400)
  }
  const trimmed = raw.trim()
  if (trimmed.startsWith('-') || /[\s\0\r\n]/.test(trimmed)) {
    throw new ToolError('Git shelf URL contains invalid characters.', 400)
  }
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new ToolError(`Invalid git shelf URL: ${trimmed}`, 400)
  }
  if (u.protocol !== 'https:') {
    throw new ToolError('Only https:// git URLs are allowed for vendor shelves.', 400)
  }
  if (u.username || u.password) {
    throw new ToolError('Git shelf URLs must not contain credentials.', 400)
  }
  if (!hostLooksPublic(u.hostname)) {
    throw new ToolError(`Refused private or non-public host: ${u.hostname}`, 400)
  }
  return u
}

export async function assertPublicGitUrl(
  raw: string,
  resolveHost: (host: string) => Promise<string[]>,
): Promise<URL> {
  const u = checkGitUrlSyntax(raw)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!isIP(host)) {
    let addrs: string[]
    try {
      addrs = await resolveHost(host)
    } catch {
      addrs = []
    }
    if (!addrs.length || addrs.some(isPrivateAddress)) {
      throw new ToolError(`Refused git host resolving to private or unresolvable address: ${host}`, 400)
    }
  } else if (isPrivateAddress(host)) {
    throw new ToolError(`Refused private IP address: ${host}`, 400)
  }
  return u
}

export function normalizeShelves(raw: unknown): ShelfConfig[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as any).shelves) ? (raw as any).shelves : null)
  if (!list) throw new ToolError('Shelves must be a list of shelf definitions.', 400)

  const seen = new Set<string>()
  const out: ShelfConfig[] = []

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      throw new ToolError('Each shelf must be an object.', 400)
    }
    const obj = item as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    if (!SHELF_ID_RE.test(id)) {
      throw new ToolError(`Invalid shelf id "${id}": use letters, digits, dots, dashes or underscores.`, 400)
    }
    if (seen.has(id)) {
      throw new ToolError(`Duplicate shelf id: ${id}`, 400)
    }
    seen.add(id)

    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    if (!title || title.length > 120) {
      throw new ToolError(`Shelf "${id}" needs a title (1 to 120 characters).`, 400)
    }

    const src = obj.source as Record<string, unknown> | undefined
    if (!src || typeof src !== 'object') {
      throw new ToolError(`Shelf "${id}" needs a source.`, 400)
    }

    let source: ShelfSource
    if (src.kind === 'git') {
      const url = typeof src.url === 'string' ? src.url.trim() : ''
      checkGitUrlSyntax(url)
      let ref: string | undefined
      if (src.ref !== undefined && src.ref !== null && String(src.ref).trim() !== '') {
        ref = String(src.ref).trim()
        if (!isValidRef(ref)) {
          throw new ToolError(`Shelf "${id}" has an invalid git ref: ${ref}`, 400)
        }
      }
      const rawPaths = src.paths === undefined ? [] : src.paths
      if (!Array.isArray(rawPaths)) {
        throw new ToolError(`Shelf "${id}" source.paths must be an array of paths.`, 400)
      }
      const paths = rawPaths.map((p) => {
        if (typeof p !== 'string') throw new ToolError(`Shelf "${id}" source.paths entries must be strings.`, 400)
        return validateSparsePath(p)
      })
      source = { kind: 'git', url, ...(ref ? { ref } : {}), paths }
    } else if (src.kind === 'files') {
      const dir = typeof src.dir === 'string' ? src.dir.trim() : ''
      if (!dir || dir.includes('\0')) {
        throw new ToolError(`Shelf "${id}" files source needs a directory path.`, 400)
      }
      source = { kind: 'files', dir }
    } else {
      throw new ToolError(`Shelf "${id}" source.kind must be "git" or "files".`, 400)
    }

    const version = obj.version !== undefined && obj.version !== null && String(obj.version).trim() !== ''
      ? String(obj.version).trim().slice(0, 64)
      : undefined

    let versionCommand: string | string[] | undefined
    if (obj.versionCommand !== undefined && obj.versionCommand !== null && obj.versionCommand !== '') {
      if (typeof obj.versionCommand === 'string') {
        const trimmed = obj.versionCommand.trim()
        if (!trimmed || trimmed.includes('\0')) {
          throw new ToolError(`Shelf "${id}" has an invalid versionCommand.`, 400)
        }
        versionCommand = trimmed
      } else if (Array.isArray(obj.versionCommand)) {
        const argv = obj.versionCommand.map((a) => (typeof a === 'string' ? a : '')).filter((a) => a.length > 0)
        if (argv.length === 0 || argv.length !== obj.versionCommand.length || argv.some((a) => a.includes('\0'))) {
          throw new ToolError(`Shelf "${id}" versionCommand must be a non-empty list of strings.`, 400)
        }
        versionCommand = argv
      } else {
        throw new ToolError(`Shelf "${id}" versionCommand must be a command string or string array.`, 400)
      }
    }

    let refTemplate: string | undefined
    if (obj.refTemplate !== undefined && obj.refTemplate !== null && String(obj.refTemplate).trim() !== '') {
      refTemplate = String(obj.refTemplate).trim()
      if (refTemplate.length > 128 || /[\s\0\r\n]/.test(refTemplate)) {
        throw new ToolError(`Shelf "${id}" has an invalid refTemplate.`, 400)
      }
    }

    const enabled = obj.enabled === undefined ? true : Boolean(obj.enabled)

    out.push({
      id,
      title,
      source,
      ...(version ? { version } : {}),
      ...(versionCommand ? { versionCommand } : {}),
      ...(refTemplate ? { refTemplate } : {}),
      enabled,
    })
  }

  return out
}

export function parseVersionOutput(raw: string): string | undefined {
  const text = raw.trim()
  if (!text) return undefined
  const firstLine = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''
  if (!firstLine) return undefined
  if (/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(firstLine) && /\d/.test(firstLine)) {
    return firstLine
  }
  const verLabel = /\bversion[:\s=]+([vVbB]?\d+(?:\.\d+)*(?:[._-][A-Za-z0-9]+)?)/.exec(firstLine)
  if (verLabel) return verLabel[1]
  const semver = /\b([vV]?\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9._-]+)?)\b/.exec(firstLine)
  if (semver) return semver[1]
  const num = /\b([vVbB]?\d+[A-Za-z0-9._-]*)\b/.exec(firstLine)
  if (num) return num[1]
  return undefined
}

export function renderRefTemplate(template: string, version: string): string {
  let v = version
  const prefixMatch = /^([a-zA-Z]+)\{version\}/.exec(template)
  if (prefixMatch && v.toLowerCase().startsWith(prefixMatch[1].toLowerCase()) && /^\d/.test(v.slice(prefixMatch[1].length))) {
    v = v.slice(prefixMatch[1].length)
  }
  return template.replace(/\{version\}/g, v)
}

export function runVersionCommand(
  versionCommand: string | string[],
): Promise<{ status: 'ok'; version: string } | { status: 'skipped'; reason: string }> {
  const argv = Array.isArray(versionCommand)
    ? versionCommand
    : versionCommand.trim().split(/\s+/).filter(Boolean)
  if (argv.length === 0) {
    return Promise.resolve({ status: 'skipped', reason: 'empty versionCommand' })
  }
  const [cmd, ...args] = argv
  return new Promise((resolveDone) => {
    execFile(
      cmd,
      args,
      { timeout: VERSION_CMD_TIMEOUT_MS, shell: false, windowsHide: true, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolveDone({ status: 'skipped', reason: err.message })
          return
        }
        const combined = `${String(stdout ?? '')}\n${String(stderr ?? '')}`
        const version = parseVersionOutput(combined)
        if (!version) {
          resolveDone({ status: 'skipped', reason: 'no version token in output' })
          return
        }
        resolveDone({ status: 'ok', version })
      },
    )
  })
}

function runGit(
  args: string[],
  cwd: string,
  allowLocalFileProtocol: boolean,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const securityArgs = [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.symlinks=false',
    '-c', 'protocol.ext.allow=never',
    '-c', 'protocol.ssh.allow=never',
    '-c', `protocol.file.allow=${allowLocalFileProtocol ? 'always' : 'never'}`,
  ]
  return new Promise((resolveDone) => {
    execFile(
      'git',
      [...securityArgs, ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        shell: false,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' },
      },
      (err, stdout, stderr) => {
        resolveDone({
          ok: !err,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        })
      },
    )
  })
}

export function createShelfManager(
  core: Core,
  opts: ScriptoriumOpts,
  onAfterMutate: () => { docs: number },
) {
  const resolveHost = opts.lookup ?? (async (host: string) => (await dnsLookup(host, { all: true })).map((a) => a.address))

  const getStateStmt = core.db.prepare('SELECT * FROM lib_shelf_state WHERE id = ?')
  const allStateStmt = core.db.prepare('SELECT * FROM lib_shelf_state')
  const upsertStateStmt = core.db.prepare(
    `INSERT INTO lib_shelf_state (id, commit_sha, fetched_at, fetched_ref, fetched_version, installed_version, last_error)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       commit_sha = excluded.commit_sha,
       fetched_at = excluded.fetched_at,
       fetched_ref = excluded.fetched_ref,
       fetched_version = excluded.fetched_version,
       installed_version = excluded.installed_version,
       last_error = excluded.last_error`,
  )
  const updateInstalledStmt = core.db.prepare(
    `INSERT INTO lib_shelf_state (id, installed_version)
     VALUES (?, ?)
     ON CONFLICT(id) DO UPDATE SET installed_version = excluded.installed_version`,
  )

  function vendorRoot(): string {
    return resolve(core.config.dataDir, 'library', 'vendor')
  }

  function vendorDirFor(id: string): string {
    if (!SHELF_ID_RE.test(id)) throw new ToolError(`Invalid shelf id: ${id}`, 400)
    const root = vendorRoot()
    const target = resolve(root, id)
    const rel = relative(root, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep)) {
      throw new ToolError(`Invalid shelf directory for id: ${id}`, 400)
    }
    return target
  }

  function readConfigs(): ShelfConfig[] {
    let raw = ''
    try {
      raw = core.settings.get<string>(SHELVES_SETTING_KEY)
    } catch {
      return DEFAULT_SHELVES.map((s) => ({ ...s }))
    }
    if (!raw || !raw.trim()) return []
    try {
      const parsed = JSON.parse(raw)
      return normalizeShelves(parsed)
    } catch {
      return DEFAULT_SHELVES.map((s) => ({ ...s }))
    }
  }

  function toView(cfg: ShelfConfig, st?: ShelfStateRow): ShelfView {
    const enabled = cfg.enabled !== false
    const commit = st?.commit_sha ?? undefined
    const fetchedAt = st?.fetched_at ?? undefined
    const fetchedRef = st?.fetched_ref ?? undefined
    const fetchedVersion = st?.fetched_version ?? undefined
    const installedVersion = st?.installed_version ?? undefined
    const lastError = st?.last_error ?? undefined

    const fetched = cfg.source.kind === 'git'
      ? Boolean(fetchedAt && existsSync(join(vendorDirFor(cfg.id), '.git')))
      : Boolean(fetchedAt || (enabled && existsSync(resolve(expandHome(cfg.source.dir)))))

    const effectiveVersion = cfg.version
      ?? fetchedVersion
      ?? fetchedRef
      ?? (cfg.source.kind === 'git' ? cfg.source.ref : undefined)
      ?? (commit ? commit.slice(0, 12) : undefined)

    return {
      ...cfg,
      enabled,
      fetched,
      ...(commit ? { commit } : {}),
      ...(fetchedAt ? { fetchedAt } : {}),
      ...(fetchedRef ? { fetchedRef } : {}),
      ...(fetchedVersion ? { fetchedVersion } : {}),
      ...(installedVersion ? { installedVersion } : {}),
      ...(lastError ? { lastError } : {}),
      ...(effectiveVersion ? { effectiveVersion } : {}),
    }
  }

  function list(): ShelfView[] {
    const cfgs = readConfigs()
    const states = new Map<string, ShelfStateRow>()
    for (const row of allStateStmt.all() as unknown as ShelfStateRow[]) {
      states.set(row.id, row)
    }
    return cfgs.map((c) => toView(c, states.get(c.id)))
  }

  function listIndexable(): { shelf: ShelfView; dir: string; version?: string }[] {
    const out: { shelf: ShelfView; dir: string; version?: string }[] = []
    for (const s of list()) {
      if (!s.enabled) continue
      const dir = s.source.kind === 'git'
        ? vendorDirFor(s.id)
        : resolve(expandHome(s.source.dir))
      if (!existsSync(dir)) continue
      try {
        if (!statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      out.push({ shelf: s, dir, version: s.effectiveVersion })
    }
    return out
  }

  function set(raw: unknown, actor: Actor): ShelfView[] {
    const normalized = normalizeShelves(raw)
    core.settings.set(SHELVES_SETTING_KEY, JSON.stringify(normalized, null, 2), actor)
    core.scroll.append({
      type: 'library.shelves.updated',
      actor,
      summary: `Updated Scriptorium vendor shelves (${normalized.length} configured).`,
      data: { count: normalized.length, ids: normalized.map((s) => s.id) },
    })
    onAfterMutate()
    return list()
  }

  async function fetchShelf(id: string, actor: Actor): Promise<{
    shelf: ShelfView
    commit?: string
    ref?: string
    version?: string
    docs: number
  }> {
    const cfgs = readConfigs()
    const idx = cfgs.findIndex((c) => c.id === id)
    if (idx === -1) throw new ToolError(`Vendor shelf not found: ${id}`, 404)
    const cfg = cfgs[idx]
    const prev = getStateStmt.get(id) as ShelfStateRow | undefined

    let detectedVersion: string | undefined
    if (cfg.versionCommand) {
      const vr = await runVersionCommand(cfg.versionCommand)
      if (vr.status === 'ok') detectedVersion = vr.version
    }

    let commit: string | undefined
    let usedRef: string | undefined

    if (cfg.source.kind === 'git') {
      await assertPublicGitUrl(cfg.source.url, resolveHost)
      const mappedLocal = opts.gitRemoteMap?.[cfg.source.url]
      const remoteUrl = mappedLocal ?? cfg.source.url
      const allowLocalFile = Boolean(mappedLocal)

      if (detectedVersion && cfg.refTemplate) {
        const rendered = renderRefTemplate(cfg.refTemplate, detectedVersion)
        if (!isValidRef(rendered)) {
          throw new ToolError(`Rendered refTemplate "${rendered}" is not a valid git ref.`, 400)
        }
        usedRef = rendered
      } else if (cfg.source.ref) {
        usedRef = cfg.source.ref
      }

      const targetDir = vendorDirFor(cfg.id)
      mkdirSync(targetDir, { recursive: true })

      try {
        if (!existsSync(join(targetDir, '.git'))) {
          const init = await runGit(['init', '-q'], targetDir, allowLocalFile)
          if (!init.ok) throw new ToolError(`git init failed: ${init.stderr.trim() || init.stdout.trim()}`, 500)
        }

        const existingOrigin = await runGit(['remote', 'get-url', 'origin'], targetDir, allowLocalFile)
        const remoteRes = existingOrigin.ok
          ? await runGit(['remote', 'set-url', 'origin', '--', remoteUrl], targetDir, allowLocalFile)
          : await runGit(['remote', 'add', 'origin', '--', remoteUrl], targetDir, allowLocalFile)
        if (!remoteRes.ok) {
          throw new ToolError(`git remote setup failed: ${remoteRes.stderr.trim() || remoteRes.stdout.trim()}`, 500)
        }

        if (cfg.source.paths.length > 0) {
          const spInit = await runGit(['sparse-checkout', 'init', '--no-cone'], targetDir, allowLocalFile)
          if (!spInit.ok) {
            throw new ToolError(`git sparse-checkout init failed: ${spInit.stderr.trim()}`, 500)
          }
          const patterns = cfg.source.paths.map((p) => `/${p}`)
          const spSet = await runGit(['sparse-checkout', 'set', '--no-cone', '--', ...patterns], targetDir, allowLocalFile)
          if (!spSet.ok) {
            throw new ToolError(`git sparse-checkout set failed: ${spSet.stderr.trim()}`, 500)
          }
        } else {
          await runGit(['sparse-checkout', 'disable'], targetDir, allowLocalFile)
        }

        const fetchArgs = usedRef
          ? ['fetch', '--depth', '1', '--no-tags', 'origin', '--', usedRef]
          : ['fetch', '--depth', '1', '--no-tags', 'origin', 'HEAD']
        const fetchRes = await runGit(fetchArgs, targetDir, allowLocalFile)
        if (!fetchRes.ok) {
          throw new ToolError(`git fetch failed for shelf "${cfg.id}": ${fetchRes.stderr.trim() || fetchRes.stdout.trim()}`, 502)
        }

        const coRes = await runGit(['checkout', '-q', '--force', 'FETCH_HEAD'], targetDir, allowLocalFile)
        if (!coRes.ok) {
          throw new ToolError(`git checkout failed for shelf "${cfg.id}": ${coRes.stderr.trim()}`, 500)
        }
        await runGit(['clean', '-fdq'], targetDir, allowLocalFile)

        const revRes = await runGit(['rev-parse', 'HEAD'], targetDir, allowLocalFile)
        if (!revRes.ok || !revRes.stdout.trim()) {
          throw new ToolError(`git rev-parse failed for shelf "${cfg.id}".`, 500)
        }
        commit = revRes.stdout.trim()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        upsertStateStmt.run(
          cfg.id,
          prev?.commit_sha ?? null,
          prev?.fetched_at ?? null,
          prev?.fetched_ref ?? null,
          prev?.fetched_version ?? null,
          detectedVersion ?? prev?.installed_version ?? null,
          msg.slice(0, 500),
        )
        throw err
      }
    } else {
      const dir = resolve(expandHome(cfg.source.dir))
      if (!existsSync(dir)) {
        throw new ToolError(`Shelf directory does not exist: ${dir}`, 400)
      }
      let st
      try { st = statSync(dir) } catch { st = null }
      if (!st?.isDirectory()) {
        throw new ToolError(`Shelf path is not a directory: ${dir}`, 400)
      }
    }

    const fetchedAt = core.now()
    const fetchedVersion = detectedVersion ?? cfg.version ?? prev?.fetched_version ?? undefined
    upsertStateStmt.run(
      cfg.id,
      commit ?? null,
      fetchedAt,
      usedRef ?? null,
      fetchedVersion ?? null,
      detectedVersion ?? prev?.installed_version ?? null,
      null,
    )

    // Defaults ship disabled until fetched; fetching enables the shelf.
    if (cfg.enabled === false) {
      const updated = cfgs.map((c, i) => (i === idx ? { ...c, enabled: true } : c))
      core.settings.set(SHELVES_SETTING_KEY, JSON.stringify(updated, null, 2), actor)
    }

    onAfterMutate()

    const countRow: any = core.db.prepare('SELECT COUNT(*) AS n FROM lib_docs WHERE shelf = ?').get(cfg.id)
    const docs = Number(countRow?.n ?? 0)
    const view = list().find((s) => s.id === cfg.id)!

    core.scroll.append({
      type: 'library.shelf.fetched',
      actor,
      summary: `Fetched vendor shelf ${cfg.title}${commit ? ` (${commit.slice(0, 8)})` : ''} and indexed ${docs} doc${docs === 1 ? '' : 's'}.`,
      data: {
        shelf: cfg.id,
        ...(commit ? { commit } : {}),
        ...(usedRef ? { ref: usedRef } : {}),
        ...(view.effectiveVersion ? { version: view.effectiveVersion } : {}),
        docs,
      },
    })

    return {
      shelf: view,
      ...(commit ? { commit } : {}),
      ...(usedRef ? { ref: usedRef } : {}),
      ...(view.effectiveVersion ? { version: view.effectiveVersion } : {}),
      docs,
    }
  }

  async function checkVersions(): Promise<ShelfVersionCheck[]> {
    const results: ShelfVersionCheck[] = []
    for (const shelf of list()) {
      if (!shelf.enabled || !shelf.versionCommand) continue
      const vr = await runVersionCommand(shelf.versionCommand)
      if (vr.status === 'skipped') {
        results.push({ shelf, status: 'skipped', reason: vr.reason })
        continue
      }
      const installed = vr.version
      const baseline = shelf.fetchedVersion ?? shelf.version ?? shelf.installedVersion
      updateInstalledStmt.run(shelf.id, installed)
      if (!baseline) {
        results.push({ shelf: { ...shelf, installedVersion: installed }, status: 'current', installedVersion: installed })
        continue
      }
      if (installed !== baseline) {
        const targetRef = shelf.refTemplate ? renderRefTemplate(shelf.refTemplate, installed) : undefined
        results.push({
          shelf: { ...shelf, installedVersion: installed },
          status: 'changed',
          previousVersion: baseline,
          installedVersion: installed,
          ...(targetRef ? { targetRef } : {}),
        })
      } else {
        results.push({
          shelf: { ...shelf, installedVersion: installed },
          status: 'current',
          previousVersion: baseline,
          installedVersion: installed,
        })
      }
    }
    return results
  }

  return { list, listIndexable, set, fetch: fetchShelf, checkVersions, vendorDirFor }
}

export type ShelfManager = ReturnType<typeof createShelfManager>
