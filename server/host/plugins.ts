// Plugin host: discovers plugins/*/plugin.yaml (bundled) and plugins/local/*/plugin.yaml (private),
// validates manifests with zod, wires plugin settings & Ark secrets, connects tier 2+ MCP servers
// (stdio or Streamable HTTP) with crash backoff, serves tier 3 panel/ files with a tight CSP,
// supports live reload without restarting the hub, and exposes plugin watch entries.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'
import type { Actor, PluginInfo, SettingValue, Watchtower } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireActor, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { talentOn } from '../talent/enabled.ts'
import {
  discoverPluginApps,
  PANEL_CSP,
  registerPluginAppRoutes,
  type PluginAppInfo,
  type PluginAppTarget,
} from './apps.ts'
import {
  isStdioMcp,
  readManifestFile,
  substituteSettings,
  toUpperSnake,
  type ParsedManifestFile,
  type PluginManifest,
  type PluginMcpHttp,
  type PluginMcpStdio,
  type PluginWatchEntry,
} from './manifest.ts'

export type { PluginManifest, PluginMcpHttp, PluginMcpStdio, PluginWatchEntry } from './manifest.ts'

export interface HostPluginOptions {
  pluginsDir?: string
  backoffMs?: number[]
  stableMs?: number
}

interface StaticEntry {
  id: string
  name: string
  description: string
  kind: 'core' | 'bundled'
  prefixes: string[]
}

const STATIC_ENTRIES: StaticEntry[] = [
  { id: 'sigil', name: 'Sigil', description: 'Tailscale identity and agent token auth', kind: 'core', prefixes: ['sigil.'] },
  { id: 'scroll', name: 'Scroll', description: 'Append-only event log and live stream', kind: 'core', prefixes: ['scroll.'] },
  { id: 'host', name: 'Host', description: 'Plugin host, Hub MCP server, and host watchtowers', kind: 'core', prefixes: ['host.'] },
  { id: 'ophanim', name: 'Ophanim', description: 'Errand runner and Scryer', kind: 'core', prefixes: ['errand.', 'ophanim.'] },
  { id: 'choir', name: 'Choir', description: 'Models: OpenAI-compatible sources and Seraph, local first', kind: 'core', prefixes: ['choir.'] },
  { id: 'ark', name: 'Ark', description: 'Encrypted per-plugin secrets', kind: 'core', prefixes: ['ark.'] },
  { id: 'voice', name: 'Voice', description: 'Hub and project coordinators', kind: 'core', prefixes: ['voice.', 'senior.', 'petition.'] },
  { id: 'orison', name: 'Orison', description: 'Obsidian-compatible markdown notes', kind: 'bundled', prefixes: ['orison.', 'note.'] },
  { id: 'ladder', name: 'Ladder', description: 'Projects, plan tree, specs, and ledger', kind: 'bundled', prefixes: ['ladder.', 'project.', 'plan.', 'remembrance.'] },
  { id: 'scriptorium', name: 'Scriptorium', description: 'Library search and Lector Q&A', kind: 'bundled', prefixes: ['lector.', 'scriptorium.', 'library.'] },
  { id: 'epiphany', name: 'Epiphany', description: 'Versioned interactive artifacts', kind: 'bundled', prefixes: ['artifact.', 'epiphany.'] },
]

const STATIC_IDS = new Set(STATIC_ENTRIES.map((e) => e.id))

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
}

function unwrapToolResult(res: any): unknown {
  if (res?.isError) {
    const msg = Array.isArray(res.content)
      ? res.content.map((c: any) => (c?.type === 'text' ? String(c.text) : JSON.stringify(c))).join('\n')
      : 'Plugin tool failed'
    throw new ToolError(msg || 'Plugin tool failed', 502)
  }
  if (res?.structuredContent !== undefined) return res.structuredContent
  const items = Array.isArray(res?.content) ? res.content : []
  if (items.length === 1 && items[0]?.type === 'text') {
    const text = String(items[0].text ?? '')
    try {
      const parsed = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object') return parsed
    } catch { /* plain text */ }
    return text
  }
  if (items.length > 0 && items.every((c: any) => c?.type === 'text')) {
    return items.map((c: any) => String(c.text ?? '')).join('\n')
  }
  return res?.content ?? null
}

function toPosixRelative(baseDir: string, filePath: string): string {
  return relative(baseDir, filePath).split(sep).join('/')
}

interface DiscoveredPlugin {
  id: string
  kind: 'bundled' | 'private'
  dir: string
  relPath: string
  parsed: ParsedManifestFile
}

class ManagedPlugin {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly tier: 1 | 2 | 3
  readonly manifest: PluginManifest | null
  readonly broken: boolean
  readonly brokenError?: string
  readonly hash: string
  readonly kind: 'bundled' | 'private'
  readonly dir: string
  readonly relPath: string

  enabled: boolean
  status: PluginInfo['status'] = 'off'
  error?: string
  resolvedWatch: PluginWatchEntry[] = []
  apps: PluginAppInfo[] = []

  private core: Core
  private backoffMs: number[]
  private stableMs: number
  private client: Client | null = null
  private transport: StdioClientTransport | StreamableHTTPClientTransport | null = null
  private remoteToFull = new Map<string, string>()
  private fullToRemote = new Map<string, string>()
  private stopping = false
  private restartAttempts = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private stableTimer: ReturnType<typeof setTimeout> | null = null
  private lastStderr = ''

  constructor(
    core: Core,
    entry: DiscoveredPlugin,
    enabled: boolean,
    backoffMs: number[],
    stableMs: number,
  ) {
    this.core = core
    this.manifest = entry.parsed.manifest
    this.broken = entry.parsed.manifest === null
    this.brokenError = entry.parsed.error ?? undefined
    this.id = entry.id
    this.name = entry.parsed.manifest?.name ?? entry.parsed.fallbackName
    this.description = entry.parsed.manifest?.description ?? entry.parsed.fallbackDescription
    this.tier = entry.parsed.manifest?.tier ?? entry.parsed.fallbackTier
    this.hash = entry.parsed.hash
    this.kind = entry.kind
    this.dir = entry.dir
    this.relPath = entry.relPath
    this.enabled = enabled
    this.backoffMs = backoffMs
    this.stableMs = stableMs
  }

  defineSettings(): void {
    if (!this.manifest?.settings?.length) return
    for (const def of this.manifest.settings) {
      this.core.settings.define({ ...def, key: `${this.id}.${def.key}`, group: this.id })
    }
  }

  undefineSettings(): void {
    this.core.settings.undefinePrefix(`${this.id}.`)
  }

  hasSetting(relKey: string): boolean {
    return Boolean(this.manifest?.settings?.some((s) => s.key === relKey))
  }

  private lookupSetting = (relKey: string): SettingValue | undefined => {
    try {
      return this.core.settings.get(`${this.id}.${relKey}`)
    } catch {
      return undefined
    }
  }

  private substitute(template: string) {
    return substituteSettings(template, this.lookupSetting)
  }

  info(): PluginInfo & { apps?: PluginAppInfo[] } {
    const tools = this.core.tools.list().filter((t) => t.plugin === this.id).map((t) => t.name)
    let panel: string | undefined
    if (!this.broken && this.tier === 3) {
      if (this.manifest?.panel) {
        const sub = this.substitute(this.manifest.panel).value.trim()
        if (sub) panel = sub
      } else if (existsSync(join(this.dir, 'panel'))) {
        panel = `/plugins/${this.id}/panel/`
      }
    }

    let secrets: { name: string; set: boolean }[] | undefined
    if (this.manifest?.secrets?.length) {
      const stored = new Set(this.core.ark.names(this.id))
      secrets = this.manifest.secrets.map((s) => ({ name: s.name, set: stored.has(s.name) }))
    }

    const effectiveError = this.enabled ? (this.broken ? this.brokenError : this.error) : undefined
    const effectiveStatus: PluginInfo['status'] = !this.enabled
      ? 'off'
      : this.broken
        ? 'down'
        : this.status

    return {
      id: this.id,
      name: this.name,
      description: this.description,
      kind: this.kind,
      tier: this.tier,
      enabled: this.enabled,
      status: effectiveStatus,
      tools,
      ...(panel ? { panel } : {}),
      ...(this.apps.length ? { apps: this.apps.map((a) => ({ ...a })) } : {}),
      ...(this.manifest?.rail ? { rail: this.manifest.rail } : {}),
      ...(effectiveError ? { error: effectiveError } : {}),
      ...(secrets ? { secrets } : {}),
      path: this.relPath,
    }
  }

  asAppTarget(): PluginAppTarget {
    return {
      id: this.id,
      enabled: this.enabled,
      broken: this.broken,
      connected: this.client !== null,
      apps: this.apps,
      resolveTool: (name: string) => {
        const byRemote = this.remoteToFull.get(name)
        if (byRemote) return { remoteName: name, fullName: byRemote }
        const byFull = this.fullToRemote.get(name)
        if (byFull) return { remoteName: byFull, fullName: name }
        return undefined
      },
      callToolRaw: async (remoteName: string, args: Record<string, unknown>) => {
        if (!this.client) throw new ToolError(`Plugin ${this.id} is not connected`, 503)
        return this.client.callTool({ name: remoteName, arguments: args })
      },
      readResourceRaw: async (uri: string) => {
        if (!this.client) throw new ToolError(`Plugin ${this.id} is not connected`, 503)
        return this.client.readResource({ uri })
      },
    }
  }

  private resolveWatch(): { entries: PluginWatchEntry[]; skippedEmpty: boolean } {
    if (!this.manifest?.watch?.length) return { entries: [], skippedEmpty: false }
    const entries: PluginWatchEntry[] = []
    let skippedEmpty = false
    for (const w of this.manifest.watch) {
      const sub = this.substitute(w.url)
      const url = sub.value.trim()
      if (sub.hadEmptySetting || !url) {
        if (sub.hadEmptySetting || !url) skippedEmpty = true
        continue
      }
      entries.push({ ...w, url })
    }
    return { entries, skippedEmpty }
  }

  async start(): Promise<void> {
    this.clearTimers()
    this.stopping = false
    this.restartAttempts = 0
    this.error = undefined
    this.resolvedWatch = []

    if (!this.enabled) {
      this.status = 'off'
      return
    }
    if (this.broken || !this.manifest) {
      this.status = 'down'
      this.error = this.brokenError ?? 'Bad plugin.yaml.'
      return
    }

    // Hold the plugin off if any secret marked required: true is missing from the Ark.
    if (this.manifest.secrets?.length) {
      const stored = new Set(this.core.ark.names(this.id))
      const missing = this.manifest.secrets.filter((s) => s.required && !stored.has(s.name))
      if (missing.length > 0) {
        this.status = 'off'
        this.error = missing.length === 1
          ? `Needs the secret ${missing[0].name}. Set it in Settings.`
          : `Needs the secrets ${missing.map((s) => s.name).join(', ')}. Set them in Settings.`
        return
      }
    }

    const { entries, skippedEmpty } = this.resolveWatch()
    this.resolvedWatch = entries

    if (this.tier < 2 || !this.manifest.mcp) {
      if (this.manifest.watch?.length && entries.length === 0 && skippedEmpty) {
        this.status = 'off'
        this.error = 'Set its address in Settings.'
      } else {
        this.status = 'ok'
      }
      return
    }

    await this.connect(false)
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.clearTimers()
    this.resolvedWatch = []
    this.apps = []
    this.remoteToFull.clear()
    this.fullToRemote.clear()
    this.core.tools.unregisterPlugin(this.id)
    const client = this.client
    const transport = this.transport
    this.client = null
    this.transport = null
    if (client) await client.close().catch(() => {})
    else if (transport) await transport.close().catch(() => {})
    this.status = 'off'
    this.error = undefined
  }

  private clearTimers(): void {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    if (this.stableTimer) { clearTimeout(this.stableTimer); this.stableTimer = null }
  }

  private buildEnv(mcp: PluginMcpStdio): Record<string, string> {
    const env: Record<string, string> = { ...getDefaultEnvironment() }
    for (const def of this.manifest?.settings ?? []) {
      const val = this.lookupSetting(def.key)
      if (val !== undefined) env[`MIRACLE_SETTING_${toUpperSnake(def.key)}`] = String(val)
    }
    // So a plugin can leave Talent alone on a hub that does not use it.
    env.MIRACLE_TALENT = talentOn(this.core) ? 'on' : 'off'
    for (const [k, v] of Object.entries(mcp.env ?? {})) {
      env[k] = this.substitute(v).value
    }
    for (const s of this.manifest?.secrets ?? []) {
      const val = this.core.ark.get(this.id, s.name)
      if (val !== undefined) env[s.name] = val
    }
    return env
  }

  private buildHeaders(mcp: PluginMcpHttp): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(mcp.headers ?? {})) {
      const withSettings = this.substitute(v).value
      out[k] = withSettings.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, name) => this.core.ark.get(this.id, name) ?? '')
    }
    return out
  }

  private async connect(isRetry: boolean): Promise<void> {
    if (!this.enabled || this.stopping || !this.manifest?.mcp) return
    const mcp = this.manifest.mcp
    const wasUnhealthy = this.status === 'degraded' || this.status === 'down'
    this.lastStderr = ''

    const client = new Client({ name: 'miracle-host', version: this.core.config.version })
    let transport: StdioClientTransport | StreamableHTTPClientTransport

    if (isStdioMcp(mcp)) {
      const stdio = new StdioClientTransport({
        command: mcp.command,
        args: (mcp.args ?? []).map((a) => this.substitute(a).value),
        env: this.buildEnv(mcp),
        cwd: this.dir,
        stderr: 'pipe',
      })
      stdio.stderr?.on('data', (chunk: Buffer | string) => {
        const line = String(chunk).trim().split(/\r?\n/).filter(Boolean).pop()
        if (line) this.lastStderr = line.slice(0, 240)
      })
      transport = stdio
    } else {
      const subUrl = this.substitute(mcp.url)
      const urlStr = subUrl.value.trim()
      if (subUrl.hadEmptySetting || !urlStr) {
        this.status = 'off'
        this.error = 'Set its address in Settings.'
        return
      }
      let parsedUrl: URL
      try {
        parsedUrl = new URL(urlStr)
      } catch {
        this.markDown(`Invalid MCP URL: ${urlStr}`)
        return
      }
      const headers = this.buildHeaders(mcp)
      transport = new StreamableHTTPClientTransport(parsedUrl, {
        requestInit: Object.keys(headers).length ? { headers } : undefined,
      })
    }

    const handleDisconnect = () => {
      if (this.transport !== transport || this.stopping || !this.enabled) return
      this.clearTimers()
      this.client = null
      this.transport = null
      this.apps = []
      this.remoteToFull.clear()
      this.fullToRemote.clear()
      this.core.tools.unregisterPlugin(this.id)
      if (isStdioMcp(mcp)) {
        this.scheduleRestart(this.lastStderr || 'MCP process exited')
      } else {
        this.markDown('MCP HTTP connection closed')
      }
    }

    this.client = client
    this.transport = transport

    try {
      await client.connect(transport)
      // Attach onclose after connect so SDK's connect() does not overwrite our listener.
      const prevOnClose = transport.onclose
      transport.onclose = () => {
        prevOnClose?.()
        handleDisconnect()
      }

      const listed = await client.listTools()
      this.core.tools.unregisterPlugin(this.id)
      this.remoteToFull.clear()
      this.fullToRemote.clear()
      const gatedSet = new Set(this.manifest.gated ?? [])

      for (const t of listed.tools ?? []) {
        const fullName = t.name.startsWith(`${this.id}.`) ? t.name : `${this.id}.${t.name}`
        const gated = Boolean(
          t.annotations?.destructiveHint ||
          (t as any)._meta?.gated ||
          gatedSet.has(t.name) ||
          gatedSet.has(fullName),
        )
        const remoteName = t.name
        this.remoteToFull.set(remoteName, fullName)
        this.fullToRemote.set(fullName, remoteName)
        this.core.tools.register({
          name: fullName,
          description: t.description ?? '',
          plugin: this.id,
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
          palette: { title: t.annotations?.title ?? fullName, group: this.name },
          gated,
          handler: async (input) => {
            if (!this.client) throw new ToolError(`Plugin ${this.id} is not connected`, 503)
            const res = await this.client.callTool({ name: remoteName, arguments: (input ?? {}) as Record<string, unknown> })
            return unwrapToolResult(res)
          },
        })
      }

      this.apps = await discoverPluginApps(client, this.id, listed.tools ?? [])

      this.status = 'ok'
      this.error = undefined
      if (wasUnhealthy || isRetry) {
        this.core.scroll.append({
          type: 'plugin.recovered',
          summary: `Plugin ${this.name} recovered`,
          data: { plugin: this.id },
        })
      }
      // Reset backoff counter only after the process stays healthy for stableMs.
      this.stableTimer = setTimeout(() => { this.restartAttempts = 0 }, this.stableMs)
      this.stableTimer.unref?.()
    } catch (err: any) {
      this.client = null
      this.transport = null
      this.apps = []
      this.remoteToFull.clear()
      this.fullToRemote.clear()
      await client.close().catch(() => {})
      await transport.close().catch(() => {})
      this.core.tools.unregisterPlugin(this.id)
      const msg = this.lastStderr || String(err?.message ?? err)
      if (isStdioMcp(mcp) && !this.stopping && this.enabled) {
        this.scheduleRestart(msg)
      } else if (!this.stopping && this.enabled) {
        this.markDown(msg)
      }
    }
  }

  private scheduleRestart(reason: string): void {
    if (this.stopping || !this.enabled) return
    if (this.restartAttempts >= this.backoffMs.length) {
      this.markDown(reason)
      return
    }
    const delay = this.backoffMs[this.restartAttempts++]
    this.status = 'degraded'
    this.error = `${reason} (restarting in ${Math.round(delay / 1000)}s)`
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.connect(true)
    }, delay)
    this.retryTimer.unref?.()
  }

  private markDown(reason: string): void {
    const alreadyDown = this.status === 'down'
    this.status = 'down'
    this.error = reason
    if (!alreadyDown) {
      this.core.scroll.append({
        type: 'plugin.down',
        summary: `Plugin ${this.name} is down: ${reason}`,
        data: { plugin: this.id, error: reason },
      })
    }
  }
}

export interface PluginHostService {
  list(): PluginInfo[]
  enable(id: string): Promise<PluginInfo>
  disable(id: string): Promise<PluginInfo>
  reload(actor?: Actor): Promise<PluginInfo[]>
  readAppResource?(uri: string): Promise<{ uri: string; mimeType: string; text: string } | null>
  close(): Promise<void>
}

export async function registerPlugins(core: Core, opts: HostPluginOptions = {}): Promise<PluginHostService> {
  core.migrate(
    'host.001',
    `CREATE TABLE host_plugins (
       id TEXT PRIMARY KEY,
       enabled INTEGER NOT NULL,
       updated_at TEXT NOT NULL
     );`,
  )

  const pluginsDir = resolve(opts.pluginsDir ?? process.env.MIRACLE_PLUGINS_DIR ?? 'plugins')
  const repoBaseDir = resolve(pluginsDir, '..')
  const backoffMs = opts.backoffMs ?? [1000, 5000, 30000]
  const stableMs = opts.stableMs ?? 30000

  let active = true
  const managed = new Map<string, ManagedPlugin>()
  const subscribedSettings = new Set<string>()
  const restartChains = new Map<string, Promise<void>>()
  const pendingReasons = new Map<string, Set<string>>()
  let reloadChain: Promise<PluginInfo[]> = Promise.resolve([])

  function getSavedEnabled(id: string): boolean | null {
    const row: any = core.db.prepare('SELECT enabled FROM host_plugins WHERE id = ?').get(id)
    return row ? Boolean(row.enabled) : null
  }

  function saveEnabled(id: string, enabled: boolean): void {
    core.db.prepare(
      'INSERT OR REPLACE INTO host_plugins (id, enabled, updated_at) VALUES (?, ?, ?)',
    ).run(id, enabled ? 1 : 0, core.now())
  }

  function queueRestart(pluginId: string, reason: string): Promise<void> {
    if (!active) return Promise.resolve()
    let reasons = pendingReasons.get(pluginId)
    const alreadyScheduled = Boolean(reasons)
    if (!reasons) {
      reasons = new Set()
      pendingReasons.set(pluginId, reasons)
    }
    reasons.add(reason)
    if (alreadyScheduled) return restartChains.get(pluginId) ?? Promise.resolve()

    const prev = restartChains.get(pluginId) ?? Promise.resolve()
    const next = prev.then(() => new Promise<void>((r) => queueMicrotask(r))).then(async () => {
      const collected = [...(pendingReasons.get(pluginId) ?? [])]
      pendingReasons.delete(pluginId)
      if (!active) return
      const plugin = managed.get(pluginId)
      if (!plugin || !plugin.enabled || plugin.broken) return
      await plugin.stop()
      await plugin.start()
      const why = collected.length ? collected.join(', ') : 'configuration changed'
      core.scroll.append({
        type: 'plugin.restarted',
        summary: `Restarted plugin ${plugin.name} (${why}).`,
        data: { plugin: pluginId, reasons: collected },
      })
    }).catch((err) => {
      console.error(`[host] restart failed for ${pluginId}:`, err)
    })
    restartChains.set(pluginId, next)
    return next
  }

  function subscribePluginSettings(plugin: ManagedPlugin): void {
    for (const def of plugin.manifest?.settings ?? []) {
      const fullKey = `${plugin.id}.${def.key}`
      if (subscribedSettings.has(fullKey)) continue
      subscribedSettings.add(fullKey)
      const relKey = def.key
      const pluginId = plugin.id
      core.settings.on(fullKey, () => {
        if (!active) return
        const current = managed.get(pluginId)
        if (!current || !current.enabled || current.broken || !current.hasSetting(relKey)) return
        void queueRestart(pluginId, `setting ${relKey} changed`)
      })
    }
  }

  function scanDir(baseDir: string, kind: 'bundled' | 'private', out: Map<string, DiscoveredPlugin>): void {
    if (!existsSync(baseDir)) return
    let entries: string[]
    try { entries = readdirSync(baseDir).sort() } catch { return }
    for (const dirName of entries) {
      if (kind === 'bundled' && (dirName === 'local' || dirName === 'examples')) continue
      const dir = join(baseDir, dirName)
      try { if (!statSync(dir).isDirectory()) continue } catch { continue }
      const manifestPath = join(dir, 'plugin.yaml')
      if (!existsSync(manifestPath)) continue
      const parsed = readManifestFile(manifestPath, dirName, STATIC_IDS)
      const id = parsed.manifest?.id ?? parsed.fallbackId
      if (!id || STATIC_IDS.has(id) || out.has(id)) continue
      if (kind === 'bundled' && id === 'talent' && !talentOn(core)) continue
      out.set(id, {
        id,
        kind,
        dir,
        relPath: toPosixRelative(repoBaseDir, manifestPath),
        parsed,
      })
    }
  }

  function scanAll(): Map<string, DiscoveredPlugin> {
    const out = new Map<string, DiscoveredPlugin>()
    scanDir(pluginsDir, 'bundled', out)
    scanDir(join(pluginsDir, 'local'), 'private', out)
    return out
  }

  function createManaged(entry: DiscoveredPlugin): ManagedPlugin {
    const saved = getSavedEnabled(entry.id)
    const enabled = saved !== null ? saved : (entry.parsed.manifest?.enabled !== false)
    const plugin = new ManagedPlugin(core, entry, enabled, backoffMs, stableMs)
    plugin.defineSettings()
    subscribePluginSettings(plugin)
    return plugin
  }

  // Initial boot scan.
  for (const entry of scanAll().values()) {
    managed.set(entry.id, createManaged(entry))
  }
  await Promise.all([...managed.values()].map((p) => p.start()))

  // Subscribe to Ark secret writes/deletes so affected plugins restart (or unlock when a required secret arrives).
  const offArk = core.scroll.on('ark.*', (ev) => {
    if (!active) return
    const scope = typeof ev.data?.scope === 'string' ? ev.data.scope : ''
    if (!scope) return
    const plugin = managed.get(scope)
    if (!plugin || !plugin.enabled || plugin.broken) return
    const secretName = typeof ev.data?.name === 'string' ? ev.data.name : 'secret'
    const verb = ev.type === 'ark.deleted' ? 'removed' : 'updated'
    void queueRestart(scope, `secret ${secretName} ${verb}`)
  })

  function buildStaticInfo(entry: StaticEntry): PluginInfo {
    const tools = core.tools
      .list()
      .filter((t) => t.plugin === entry.id || entry.prefixes.some((p) => t.name.startsWith(p)))
      .map((t) => t.name)
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      kind: entry.kind,
      tier: 3,
      enabled: true,
      status: 'ok',
      tools,
    }
  }

  function listAll(): PluginInfo[] {
    const statics = STATIC_ENTRIES.map(buildStaticInfo)
    const dynamic = [...managed.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => p.info())
    return [...statics, ...dynamic]
  }

  async function doReload(actor?: Actor): Promise<PluginInfo[]> {
    const discovered = scanAll()
    const added: string[] = []
    const restarted: string[] = []
    const removed: string[] = []

    // Stop and unregister plugins that disappeared from disk.
    for (const [id, existing] of [...managed.entries()]) {
      if (!discovered.has(id)) {
        await existing.stop()
        existing.undefineSettings()
        managed.delete(id)
        removed.push(id)
      }
    }

    // Add new plugins and restart ones whose plugin.yaml hash or location changed.
    const toStart: ManagedPlugin[] = []
    for (const [id, entry] of discovered.entries()) {
      const existing = managed.get(id)
      if (!existing) {
        const plugin = createManaged(entry)
        managed.set(id, plugin)
        toStart.push(plugin)
        added.push(id)
        continue
      }
      const changed =
        existing.hash !== entry.parsed.hash ||
        existing.dir !== entry.dir ||
        existing.kind !== entry.kind
      if (!changed) continue
      await existing.stop()
      existing.undefineSettings()
      const next = createManaged(entry)
      managed.set(id, next)
      toStart.push(next)
      restarted.push(id)
    }

    await Promise.all(toStart.map((p) => p.start()))

    const parts: string[] = []
    if (added.length) parts.push(`added ${added.join(', ')}`)
    if (restarted.length) parts.push(`restarted ${restarted.join(', ')}`)
    if (removed.length) parts.push(`removed ${removed.join(', ')}`)
    const summary = parts.length ? `Reloaded plugins: ${parts.join('; ')}.` : 'Reloaded plugins: no changes.'

    core.scroll.append({
      type: 'plugin.reloaded',
      actor,
      summary,
      data: { added, restarted, removed },
    })

    return listAll()
  }

  function reload(actor?: Actor): Promise<PluginInfo[]> {
    const next = reloadChain.then(() => doReload(actor))
    reloadChain = next.catch(() => listAll())
    return next
  }

  async function setPluginEnabled(id: string, enabled: boolean, actor?: Actor): Promise<PluginInfo> {
    const staticEntry = STATIC_ENTRIES.find((e) => e.id === id)
    if (staticEntry) {
      if (!enabled) throw new ToolError(`${staticEntry.name} is always on and cannot be disabled.`, 400)
      return buildStaticInfo(staticEntry)
    }
    const plugin = managed.get(id)
    if (!plugin) throw new ToolError(`Unknown plugin ${id}`, 404)
    plugin.enabled = enabled
    saveEnabled(id, enabled)
    if (enabled) {
      await plugin.start()
      core.scroll.append({
        type: 'plugin.enabled',
        actor,
        summary: `Enabled plugin ${plugin.name}`,
        data: { plugin: id },
      })
    } else {
      await plugin.stop()
      core.scroll.append({
        type: 'plugin.disabled',
        actor,
        summary: `Disabled plugin ${plugin.name}`,
        data: { plugin: id },
      })
    }
    return plugin.info()
  }

  core.tools.register({
    name: 'host.reload',
    description: 'Rescan plugin directories and start, stop, or restart plugins whose plugin.yaml changed.',
    plugin: 'host',
    inputSchema: { type: 'object', properties: {} },
    palette: { title: 'Reload plugins', group: 'Host' },
    gated: true,
    handler: async (_input, ctx) => reload(ctx.actor),
  })

  core.app.get('/api/plugins', (c) => c.json(isOwner(c.get('actor')) ? listAll() : []))

  core.app.post('/api/plugins/reload', requireYou, async (c) => {
    const list = await reload(c.get('actor'))
    return c.json(list)
  })

  core.app.post('/api/plugins/:id/enable', requireYou, async (c) => {
    const info = await setPluginEnabled(c.req.param('id'), true, c.get('actor'))
    return c.json(info)
  })

  core.app.post('/api/plugins/:id/disable', requireYou, async (c) => {
    const info = await setPluginEnabled(c.req.param('id'), false, c.get('actor'))
    return c.json(info)
  })

  // Mount MCP App routes (/plugins/_apphost.js, GET /api/plugins/:id/apps/:name, POST /api/plugins/:id/apps/rpc).
  registerPluginAppRoutes(core, (id) => managed.get(id)?.asAppTarget())

  // Serve tier 3 plugin panels statically with a tight CSP (owner only).
  const servePanel = (c: any, relPath: string) => {
    if (!isOwner(c.get('actor'))) return c.json({ error: 'Only an owner may open system plugin panels.' }, 403)
    const id = c.req.param('id')
    const plugin = managed.get(id)
    if (!plugin || !plugin.enabled || plugin.broken) return c.json({ error: `Plugin ${id} is not available.` }, 404)
    const panelRoot = resolve(plugin.dir, 'panel')
    if (!existsSync(panelRoot)) return c.json({ error: `Plugin ${id} has no panel.` }, 404)

    let rel: string
    try { rel = decodeURIComponent(relPath).replace(/^\/+/, '') } catch { return c.json({ error: 'Invalid path' }, 400) }
    if (!rel || rel.endsWith('/')) rel = `${rel}index.html`
    if (rel.includes('\0')) return c.json({ error: 'Invalid path' }, 400)
    const target = resolve(panelRoot, rel)
    if (target !== panelRoot && !target.startsWith(panelRoot + sep)) {
      return c.json({ error: 'Forbidden path' }, 403)
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      return c.json({ error: 'Panel file not found' }, 404)
    }
    const content = readFileSync(target)
    const mime = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream'
    return new Response(content, {
      status: 200,
      headers: {
        'content-type': mime,
        'content-security-policy': PANEL_CSP,
        'x-content-type-options': 'nosniff',
      },
    })
  }

  core.app.get('/plugins/:id/panel', requireActor, (c) => servePanel(c, 'index.html'))
  core.app.get('/plugins/:id/panel/', requireActor, (c) => servePanel(c, 'index.html'))
  core.app.get('/plugins/:id/panel/*', requireActor, (c) => {
    const prefix = `/plugins/${c.req.param('id')}/panel/`
    const rel = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : ''
    return servePanel(c, rel)
  })

  // Plugin watch entries become Watchtowers (GET with 2s timeout: 2xx ok, timeout/5xx down).
  core.watch.add(async (): Promise<Watchtower[]> => {
    if (!active) return []
    const checks: { pluginId: string; entry: PluginWatchEntry }[] = []
    for (const p of managed.values()) {
      if (!p.enabled || p.broken || !p.resolvedWatch.length) continue
      for (const entry of p.resolvedWatch) checks.push({ pluginId: p.id, entry })
    }
    return Promise.all(
      checks.map(async ({ pluginId, entry }): Promise<Watchtower> => {
        const started = Date.now()
        try {
          const res = await fetch(entry.url, { signal: AbortSignal.timeout(2000) })
          const ms = Date.now() - started
          const status: Watchtower['status'] =
            res.status >= 200 && res.status < 300 ? 'ok' : res.status >= 500 ? 'down' : 'warn'
          return {
            id: entry.id,
            label: entry.label,
            group: entry.group ?? 'plugins',
            status,
            value: status === 'ok' ? `${ms}ms` : `HTTP ${res.status}`,
            detail: `HTTP ${res.status}`,
            plugin: pluginId,
          }
        } catch (err: any) {
          return {
            id: entry.id,
            label: entry.label,
            group: entry.group ?? 'plugins',
            status: 'down',
            value: 'down',
            detail: String(err?.name === 'TimeoutError' ? 'timeout (2s)' : (err?.message ?? 'unreachable')).slice(0, 120),
            plugin: pluginId,
          }
        }
      }),
    )
  })

  const closeAll = async () => {
    active = false
    offArk()
    await Promise.all([...managed.values()].map(async (p) => {
      await p.stop()
      p.undefineSettings()
    }))
    managed.clear()
  }

  // The hub's own shutdown (server/index.ts) calls close() on SIGTERM/SIGINT.

  async function readAppResource(uri: string): Promise<{ uri: string; mimeType: string; text: string } | null> {
    if (!uri.startsWith('ui://')) return null
    for (const p of managed.values()) {
      if (!p.enabled || p.broken) continue
      const match = p.apps.find((a) => a.uri === uri)
      if (!match) continue
      const target = p.asAppTarget()
      if (!target.connected) return null
      const res: any = await target.readResourceRaw(uri)
      const contents = Array.isArray(res?.contents) ? res.contents : []
      for (const item of contents) {
        if (typeof item?.text === 'string') {
          return { uri, mimeType: item.mimeType || 'text/html;profile=mcp-app', text: item.text }
        }
      }
    }
    return null
  }

  return {
    list: listAll,
    enable: (id: string) => setPluginEnabled(id, true),
    disable: (id: string) => setPluginEnabled(id, false),
    reload,
    readAppResource,
    close: async () => {
      await closeAll()
    },
  }
}
