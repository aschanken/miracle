// Plugin manifest schema (Zod), plain-English error formatting, and ${settings.key} substitution.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { SettingDef, SettingValue, Watchtower } from '../../shared/types.ts'

export interface PluginWatchEntry {
  id: string
  label: string
  url: string
  group?: Watchtower['group']
}

export interface PluginMcpStdio {
  command: string
  args?: string[]
  env?: Record<string, string>
}

export interface PluginMcpHttp {
  url: string
  headers?: Record<string, string>
}

export interface PluginSecretSpec {
  name: string
  required: boolean
  description?: string
}

export type PluginSettingDef = Omit<SettingDef, 'group'>

export interface PluginManifest {
  id: string
  name: string
  description: string
  tier: 1 | 2 | 3
  enabled?: boolean
  mcp?: PluginMcpStdio | PluginMcpHttp
  panel?: string
  rail?: { label: string; glyph?: string }
  watch?: PluginWatchEntry[]
  secrets?: PluginSecretSpec[]
  gated?: string[]
  settings?: PluginSettingDef[]
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const SETTING_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i
const SECRET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/

const settingOptionSchema = z.object({
  value: z.string(),
  label: z.string().min(1, 'option label cannot be empty'),
})

const settingDefSchema = z.object({
  key: z.string().trim().regex(SETTING_KEY_RE, 'must be letters, digits, dots, dashes, or underscores'),
  label: z.string().trim().min(1, 'must not be empty'),
  description: z.string().default(''),
  type: z.enum(['string', 'text', 'number', 'boolean', 'select']),
  default: z.union([z.string(), z.number(), z.boolean()]),
  options: z.array(settingOptionSchema).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  unit: z.string().optional(),
  pattern: z.string().optional(),
  restart: z.boolean().optional(),
}).superRefine((def, ctx) => {
  if (def.type === 'number' && typeof def.default !== 'number') {
    ctx.addIssue({ code: 'custom', path: ['default'], message: 'must be a number when type is number' })
  }
  if (def.type === 'boolean' && typeof def.default !== 'boolean') {
    ctx.addIssue({ code: 'custom', path: ['default'], message: 'must be true or false when type is boolean' })
  }
  if ((def.type === 'string' || def.type === 'text' || def.type === 'select') && typeof def.default !== 'string') {
    ctx.addIssue({ code: 'custom', path: ['default'], message: `must be text when type is ${def.type}` })
  }
  if (def.type === 'select') {
    if (!def.options?.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'select settings need at least one option' })
    } else if (typeof def.default === 'string' && !def.options.some((o) => o.value === def.default)) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: 'must match one of the select options' })
    }
  }
  if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
    ctx.addIssue({ code: 'custom', path: ['min'], message: 'min cannot be greater than max' })
  }
  if (def.pattern) {
    try { new RegExp(def.pattern) } catch {
      ctx.addIssue({ code: 'custom', path: ['pattern'], message: 'must be a valid regular expression' })
    }
  }
})

const secretEntrySchema = z.union([
  z.string().trim().regex(SECRET_NAME_RE, 'secret name must use letters, digits, dashes, or underscores'),
  z.object({
    name: z.string().trim().regex(SECRET_NAME_RE, 'secret name must use letters, digits, dashes, or underscores'),
    required: z.boolean().optional(),
    description: z.string().optional(),
  }),
])

const watchEntrySchema = z.object({
  id: z.string().trim().min(1, 'watch id cannot be empty'),
  label: z.string().trim().min(1, 'watch label cannot be empty'),
  url: z.string(),
  group: z.enum(['host', 'models', 'tunnels', 'plugins']).optional(),
})

const mcpSchema = z.object({
  command: z.string().trim().min(1, 'mcp.command cannot be empty').optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().trim().min(1, 'mcp.url cannot be empty').optional(),
  headers: z.record(z.string(), z.string()).optional(),
}).superRefine((mcp, ctx) => {
  const hasCmd = Boolean(mcp.command)
  const hasUrl = Boolean(mcp.url)
  if (!hasCmd && !hasUrl) {
    ctx.addIssue({ code: 'custom', message: 'mcp needs either command (stdio) or url (HTTP)' })
  }
  if (hasCmd && hasUrl) {
    ctx.addIssue({ code: 'custom', message: 'mcp cannot set both command and url' })
  }
})

const manifestSchema = z.object({
  id: z.string().trim().regex(ID_RE, 'id must start with a letter or digit and use only letters, digits, dashes, or underscores'),
  name: z.string().trim().min(1, 'name cannot be empty').optional(),
  description: z.string().default(''),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)], {
    error: 'tier must be 1, 2, or 3',
  }).default(1),
  enabled: z.boolean().optional(),
  mcp: mcpSchema.optional(),
  panel: z.string().trim().min(1, 'panel cannot be empty').optional(),
  rail: z.object({
    label: z.string().trim().min(1, 'rail.label cannot be empty'),
    glyph: z.string().trim().min(1).optional(),
  }).optional(),
  watch: z.array(watchEntrySchema).optional(),
  secrets: z.array(secretEntrySchema).optional(),
  gated: z.array(z.string().trim().min(1)).optional(),
  settings: z.array(settingDefSchema).optional(),
}).superRefine((m, ctx) => {
  if (m.settings?.length) {
    const seen = new Set<string>()
    for (let i = 0; i < m.settings.length; i++) {
      const k = m.settings[i].key
      if (seen.has(k)) {
        ctx.addIssue({ code: 'custom', path: ['settings', i, 'key'], message: `duplicate setting key "${k}"` })
      }
      seen.add(k)
    }
  }
  if (m.secrets?.length) {
    const seen = new Set<string>()
    for (let i = 0; i < m.secrets.length; i++) {
      const entry = m.secrets[i]
      const name = typeof entry === 'string' ? entry : entry.name
      if (seen.has(name)) {
        ctx.addIssue({ code: 'custom', path: ['secrets', i], message: `duplicate secret "${name}"` })
      }
      seen.add(name)
    }
  }
})

export function isStdioMcp(mcp: PluginMcpStdio | PluginMcpHttp): mcp is PluginMcpStdio {
  return 'command' in mcp && typeof mcp.command === 'string'
}

export function formatZodError(err: z.ZodError): string {
  const parts = err.issues.slice(0, 4).map((issue) => {
    const where = issue.path.length ? `${issue.path.join('.')}: ` : ''
    return `${where}${issue.message}`
  })
  const more = err.issues.length > 4 ? ` (+${err.issues.length - 4} more)` : ''
  return `Bad plugin.yaml: ${parts.join('; ')}${more}.`
}

export interface ParsedManifestFile {
  hash: string
  manifest: PluginManifest | null
  error: string | null
  fallbackId: string
  fallbackName: string
  fallbackDescription: string
  fallbackTier: 1 | 2 | 3
}

export function readManifestFile(filePath: string, dirName: string, reservedIds: Set<string>): ParsedManifestFile {
  let rawBytes: Buffer
  try {
    rawBytes = readFileSync(filePath)
  } catch (err: any) {
    return {
      hash: '',
      manifest: null,
      error: `Could not read plugin.yaml: ${err?.message ?? err}`,
      fallbackId: dirName,
      fallbackName: dirName,
      fallbackDescription: '',
      fallbackTier: 1,
    }
  }

  const hash = createHash('sha256').update(rawBytes).digest('hex')
  let raw: unknown
  try {
    raw = parseYaml(rawBytes.toString('utf8'))
  } catch (err: any) {
    const firstLine = String(err?.message ?? err).split(/\r?\n/)[0]
    return {
      hash,
      manifest: null,
      error: `Bad plugin.yaml syntax: ${firstLine}`,
      fallbackId: dirName,
      fallbackName: dirName,
      fallbackDescription: '',
      fallbackTier: 1,
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      hash,
      manifest: null,
      error: 'Bad plugin.yaml: expected a YAML mapping of plugin fields.',
      fallbackId: dirName,
      fallbackName: dirName,
      fallbackDescription: '',
      fallbackTier: 1,
    }
  }

  const obj = raw as Record<string, unknown>
  const rawId = typeof obj.id === 'string' ? obj.id.trim() : ''
  const fallbackId = rawId && ID_RE.test(rawId) && !reservedIds.has(rawId) ? rawId : dirName
  const fallbackName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : fallbackId
  const fallbackDescription = typeof obj.description === 'string' ? obj.description : ''
  const fallbackTier = obj.tier === 1 || obj.tier === 2 || obj.tier === 3 ? obj.tier : 1

  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      hash,
      manifest: null,
      error: formatZodError(parsed.error),
      fallbackId,
      fallbackName,
      fallbackDescription,
      fallbackTier,
    }
  }

  const data = parsed.data
  if (reservedIds.has(data.id)) {
    return {
      hash,
      manifest: null,
      error: `Bad plugin.yaml: id "${data.id}" is reserved by a built-in part of Miracle.`,
      fallbackId: dirName,
      fallbackName,
      fallbackDescription,
      fallbackTier,
    }
  }

  const secrets: PluginSecretSpec[] | undefined = data.secrets?.map((s) =>
    typeof s === 'string'
      ? { name: s, required: false }
      : { name: s.name, required: Boolean(s.required), ...(s.description ? { description: s.description } : {}) },
  )

  const mcp: PluginMcpStdio | PluginMcpHttp | undefined = data.mcp
    ? data.mcp.command
      ? { command: data.mcp.command, ...(data.mcp.args ? { args: data.mcp.args } : {}), ...(data.mcp.env ? { env: data.mcp.env } : {}) }
      : { url: data.mcp.url!, ...(data.mcp.headers ? { headers: data.mcp.headers } : {}) }
    : undefined

  return {
    hash,
    manifest: {
      id: data.id,
      name: data.name ?? data.id,
      description: data.description,
      tier: data.tier,
      enabled: data.enabled,
      mcp,
      panel: data.panel,
      rail: data.rail,
      watch: data.watch,
      secrets,
      gated: data.gated,
      settings: data.settings,
    },
    error: null,
    fallbackId: data.id,
    fallbackName: data.name ?? data.id,
    fallbackDescription: data.description,
    fallbackTier: data.tier,
  }
}

/** Convert a relative setting key (e.g. "adminUrl" or "poll-interval") to UPPER_SNAKE ("ADMIN_URL"). */
export function toUpperSnake(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
}

export interface SubstitutionResult {
  value: string
  referencedKeys: string[]
  hadEmptySetting: boolean
}

/** Substitute ${settings.key} placeholders; strips a trailing slash if followed immediately by "/". */
export function substituteSettings(
  template: string,
  lookup: (key: string) => SettingValue | undefined,
): SubstitutionResult {
  const referencedKeys: string[] = []
  let hadEmptySetting = false
  const value = template.replace(/\$\{settings\.([A-Za-z0-9_.-]+)\}(\/?)/g, (_match, key: string, slash: string) => {
    referencedKeys.push(key)
    const raw = lookup(key)
    const str = raw === undefined ? '' : String(raw)
    if (!str.trim()) {
      hadEmptySetting = true
      return slash
    }
    if (slash) return `${str.replace(/\/+$/, '')}${slash}`
    return str
  })
  return { value, referencedKeys, hadEmptySetting }
}
