// Coding agents that speak ACP, as data: the two Miracle has always driven (agy, Claude Code), presets for other
// common ones, and the agents an owner adds by hand or from the public registry. `acp.ts` turns a spec into a worker.
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CustomAgent } from '../../../shared/types.ts'
import type { Core } from '../../core/core.ts'
import { ToolError } from '../../core/tools.ts'
import { execQuiet, findOnPathSync } from './detect.ts'

export interface AcpAgentSpec {
  id: string
  label: string
  where: 'local' | 'cloud'
  /** The agent counts as installed when any of these is on PATH (an absolute path is checked where it is). */
  bins: string[]
  /** How to start it over ACP in a worktree. */
  launch(worktree: string): { cmd: string; args: string[] }
  /** Home-relative folders and files the agent may write inside the sandbox; only those that exist are bound. */
  stateDirs: string[]
  listModels?(bin: string): Promise<string[]>
  note: string
  enabledDescription: string
  modelDescription: string
  defaultModel: string
  /** What to say when the agent is there but the program that bridges it to ACP is not. */
  missingBridgeNote?: string
  /** Keep npm's cache in the errand's own folder when the home has none to write to, even if not started by npx. */
  npmCache?: boolean
  /** Ask Talent, when it is on, about this agent's quota or sign-in before an errand. */
  pathway?: 'agy' | 'claude'
  /** Plain, non-secret values put in the agent's environment. */
  env?: Record<string, string>
  /** `--version` is asked of the agent. Never of one an owner added: looking must not run it. */
  probeVersion: boolean
}

/** Where a program is: on PATH, or at the absolute path given. */
export function resolveProgram(name: string): string | null {
  if (!isAbsolute(name)) return findOnPathSync(name)
  try {
    if (!statSync(name).isFile()) return null
    if (process.platform !== 'win32') accessSync(name, constants.X_OK)
    return name
  } catch {
    return null
  }
}

export const specProgram = (spec: AcpAgentSpec): string | null => {
  for (const bin of spec.bins) {
    const found = resolveProgram(bin)
    if (found) return found
  }
  return null
}

/** Installed means the agent itself is there and so is whatever starts it. */
export const specInstalled = (spec: AcpAgentSpec): boolean => specProgram(spec) !== null && resolveProgram(spec.launch('.').cmd) !== null

function parseAgyModels(output: string): string[] {
  const models: string[] = []
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^fetching\b/i.test(line)) continue
    if (line.includes('\t')) {
      const id = line.split('\t')[0].trim()
      if (id && !models.includes(id)) models.push(id)
    } else if (/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(line) && !models.includes(line)) {
      models.push(line)
    }
  }
  return models
}

export const agySpec: AcpAgentSpec = {
  id: 'agy',
  label: 'agy',
  where: 'cloud',
  bins: ['agy'],
  launch: (worktree) => ({ cmd: 'agy', args: ['acp', '--dangerously-skip-permissions', '--add-dir', worktree] }),
  stateDirs: ['.gemini/antigravity-cli', '.config/antigravity', '.config/agy'],
  async listModels(bin) {
    const res = await execQuiet(bin, ['models'])
    return res.ok ? parseAgyModels(res.stdout) : []
  },
  note: 'Cloud coding agent over ACP (Antigravity).',
  enabledDescription: 'Allow Miracle to hire agy for cloud errands. Turning it on lets errands spend cloud quota.',
  modelDescription: 'Model ID for agy errands (for example gemini-4-neon-high). Stronger models cost more quota.',
  defaultModel: 'gemini-4-neon-high',
  pathway: 'agy',
  probeVersion: true,
}

/** The first of these on PATH, else the fallback. */
function firstOf(candidates: string[], fallback: { cmd: string; args: string[] }): { cmd: string; args: string[] } {
  const found = candidates.find((c) => findOnPathSync(c))
  return found ? { cmd: found, args: [] } : fallback
}

export const claudeSpec: AcpAgentSpec = {
  id: 'claude',
  label: 'Claude',
  where: 'cloud',
  bins: ['claude'],
  launch: () => firstOf(['claude-agent-acp', 'claude-code-acp'], { cmd: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp'] }),
  stateDirs: ['.claude', '.claude.json', '.config/claude', '.local/share/claude', '.npm'],
  note: 'Cloud coding agent over ACP (Claude Code).',
  enabledDescription: 'Allow Miracle to hire Claude Code for cloud errands. Turning it on lets errands spend Claude quota.',
  modelDescription: 'Optional model override for Claude Code. Leave blank to use Claude’s configured default; larger models cost more quota.',
  defaultModel: '',
  missingBridgeNote: 'claude is installed, but neither claude-agent-acp nor npx is on PATH.',
  npmCache: true,
  pathway: 'claude',
  probeVersion: true,
}

function preset(
  p: { id: string; label: string; bin: string; account: string; stateDirs: string[]; args?: string[]; launch?: AcpAgentSpec['launch'] },
): AcpAgentSpec {
  return {
    id: p.id,
    label: p.label,
    where: 'cloud',
    bins: [p.bin],
    launch: p.launch ?? (() => ({ cmd: p.bin, args: [...(p.args ?? [])] })),
    stateDirs: p.stateDirs,
    note: `${p.label}, over ACP, with your own ${p.account}.`,
    enabledDescription: `${p.label}, over ACP, with your own ${p.account}. Turning it on lets errands spend that account.`,
    modelDescription: `Model for ${p.label} errands, if it lets one be chosen. Leave blank for its own default.`,
    defaultModel: '',
    probeVersion: true,
  }
}

/** Common agents from the public ACP registry. Each runs on the person's own account or key, so each counts as cloud. */
export const PRESET_SPECS: AcpAgentSpec[] = [
  preset({ id: 'codex', label: 'Codex', bin: 'codex', account: 'OpenAI account', stateDirs: ['.codex'],
    launch: () => firstOf(['codex-acp'], { cmd: 'npx', args: ['-y', '@agentclientprotocol/codex-acp'] }) }),
  preset({ id: 'gemini', label: 'Gemini CLI', bin: 'gemini', account: 'Google account', stateDirs: ['.gemini'], args: ['--acp'] }),
  preset({ id: 'opencode', label: 'OpenCode', bin: 'opencode', account: 'model accounts', args: ['acp'],
    stateDirs: ['.config/opencode', '.local/share/opencode', '.local/state/opencode'] }),
  preset({ id: 'goose', label: 'Goose', bin: 'goose', account: 'model accounts', args: ['acp'],
    stateDirs: ['.config/goose', '.local/share/goose', '.local/state/goose'] }),
  preset({ id: 'copilot', label: 'GitHub Copilot', bin: 'copilot', account: 'GitHub account', args: ['--acp'],
    stateDirs: ['.copilot', '.config/github-copilot'] }),
  preset({ id: 'qwen', label: 'Qwen Code', bin: 'qwen', account: 'Qwen account', stateDirs: ['.qwen'], args: ['--acp'] }),
  preset({ id: 'cursor', label: 'Cursor', bin: 'cursor-agent', account: 'Cursor account', stateDirs: ['.cursor', '.config/cursor'], args: ['acp'] }),
  preset({ id: 'kimi', label: 'Kimi', bin: 'kimi', account: 'Moonshot account', stateDirs: ['.kimi'], args: ['acp'] }),
]

// ── Agents an owner added ────────────────────────────────────────────────

export function migrateAgents(core: Core): void {
  core.migrate(
    'ophanim.agents.001',
    `CREATE TABLE ophanim_agents (
       id TEXT PRIMARY KEY,
       label TEXT NOT NULL,
       command TEXT NOT NULL,
       args TEXT NOT NULL,
       where_ TEXT NOT NULL,
       state_dirs TEXT NOT NULL,
       env TEXT NOT NULL,
       from_registry TEXT,
       created_at TEXT NOT NULL
     );`,
  )
}

const toAgent = (r: any): CustomAgent => ({
  id: r.id,
  label: r.label,
  command: r.command,
  args: JSON.parse(r.args),
  where: r.where_ === 'local' ? 'local' : 'cloud',
  stateDirs: JSON.parse(r.state_dirs),
  env: JSON.parse(r.env),
  ...(r.from_registry ? { from_registry: r.from_registry } : {}),
  createdAt: r.created_at,
})

export function listCustomAgents(core: Core): CustomAgent[] {
  return core.db.prepare('SELECT * FROM ophanim_agents ORDER BY created_at, id').all().map(toAgent)
}

export function customSpec(a: CustomAgent): AcpAgentSpec {
  return {
    id: a.id,
    label: a.label,
    where: a.where,
    bins: [a.command],
    launch: (worktree) => ({ cmd: a.command, args: a.args.map((x) => x.replaceAll('{worktree}', worktree)) }),
    stateDirs: a.stateDirs,
    env: a.env,
    note: `An agent you added, run as “${a.command}” over ACP.`,
    enabledDescription: `Allow Miracle to run errands with ${a.label}, an agent you added. ${a.where === 'cloud' ? 'Turning it on lets errands spend whatever account it is signed in to.' : 'You said it runs on this machine.'}`,
    modelDescription: `Model for ${a.label} errands, if it lets one be chosen. Leave blank for its own default.`,
    defaultModel: '',
    probeVersion: false,
  }
}

export const AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** Folders that hold keys. An agent is never given one of these, nor a folder that contains one. */
const KEY_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.config/gh', '.config/miracle']

const overlaps = (a: string, b: string): boolean => {
  const inside = (parent: string, child: string) => {
    const r = relative(parent, child)
    return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r))
  }
  return inside(a, b) || inside(b, a)
}

/** The spec's state folders under `home`, leaving out any that would open the hub's data or a folder of keys. */
export function stateDirPaths(spec: AcpAgentSpec, home: string, dataDir: string): string[] {
  const guarded = [resolve(dataDir), ...KEY_DIRS.map((d) => join(home, d))]
  return spec.stateDirs.map((d) => join(home, d)).filter((p) => !guarded.some((g) => overlaps(p, g)))
}

const SECRET_NAME = /(api_?key|_key$|token$|secret|passw)/i
export const isPlainEnv = (k: string, v: unknown): boolean =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && v.length <= 2000 && !v.includes('\0') && !SECRET_NAME.test(k)

function text(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\0\r\n]/.test(v)) {
    throw new ToolError(`${what} is one line of text, up to ${max} characters.`, 400)
  }
  return v.trim()
}

/** Check what an owner sent for one agent. `reserved` holds the ids Miracle's own workers use. */
export function parseAgent(id: string, body: unknown, reserved: ReadonlySet<string>): Omit<CustomAgent, 'createdAt'> {
  if (!AGENT_ID.test(id)) throw new ToolError('An agent’s id is 1 to 32 lower-case letters, digits, dashes or underscores, starting with a letter or digit.', 400)
  if (reserved.has(id)) throw new ToolError(`“${id}” is one of Miracle’s own names. Choose another id.`, 400)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ToolError('Send the agent as a JSON object.', 400)
  const b = body as Record<string, unknown>

  const command = text(b.command, 'The command', 500)
  if (!isAbsolute(command) && (!/^[A-Za-z0-9_][A-Za-z0-9._+-]*$/.test(command))) {
    throw new ToolError('The command is a program name (like “my-agent”) or a full path to one. Put its options in args.', 400)
  }
  const args = b.args ?? []
  if (!Array.isArray(args) || args.length > 64 || !args.every((a) => typeof a === 'string' && a.length <= 2000 && !a.includes('\0'))) {
    throw new ToolError('args is a list of up to 64 pieces of text.', 400)
  }
  const where = b.where ?? 'cloud'
  if (where !== 'local' && where !== 'cloud') throw new ToolError('where is “local” or “cloud”.', 400)

  const dirs = b.stateDirs ?? []
  if (!Array.isArray(dirs) || dirs.length > 16) throw new ToolError('stateDirs is a list of up to 16 folders in your home folder.', 400)
  const stateDirs = dirs.map((d) => {
    const s = text(d, 'A state folder', 200).replace(/\\/g, '/').replace(/\/+$/, '')
    const parts = s.split('/')
    if (s.startsWith('~') || isAbsolute(s) || parts.some((p) => p === '' || p === '.' || p === '..')) {
      throw new ToolError(`State folders are written from your home folder, like “.myagent” or “.config/myagent”: not “${s}”.`, 400)
    }
    if (KEY_DIRS.some((k) => k === s || k.startsWith(`${s}/`) || s.startsWith(`${k}/`))) {
      throw new ToolError(`“${s}” holds keys, or contains a folder that does, so no agent is given it.`, 400)
    }
    return s
  })

  const env = b.env ?? {}
  if (typeof env !== 'object' || env === null || Array.isArray(env) || Object.keys(env).length > 32) {
    throw new ToolError('env is an object of up to 32 names and plain values.', 400)
  }
  for (const [k, v] of Object.entries(env)) {
    if (!isPlainEnv(k, v)) {
      throw new ToolError(`env holds plain settings only, and “${k.slice(0, 60)}” is not one. Keys and tokens do not go here: sign the agent in with its own tools.`, 400)
    }
  }

  return {
    id,
    label: b.label === undefined || b.label === '' ? id : text(b.label, 'The label', 60),
    command,
    args: args as string[],
    where,
    stateDirs,
    env: env as Record<string, string>,
    ...(b.from_registry === undefined || b.from_registry === null || b.from_registry === '' ? {} : { from_registry: text(b.from_registry, 'from_registry', 100) }),
  }
}

export function saveCustomAgent(core: Core, a: Omit<CustomAgent, 'createdAt'>): CustomAgent {
  core.db.prepare(
    `INSERT INTO ophanim_agents (id,label,command,args,where_,state_dirs,env,from_registry,created_at) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET label=excluded.label, command=excluded.command, args=excluded.args, where_=excluded.where_,
       state_dirs=excluded.state_dirs, env=excluded.env, from_registry=excluded.from_registry`,
  ).run(a.id, a.label, a.command, JSON.stringify(a.args), a.where, JSON.stringify(a.stateDirs), JSON.stringify(a.env), a.from_registry ?? null, core.now())
  return listCustomAgents(core).find((x) => x.id === a.id)!
}

export function deleteCustomAgent(core: Core, id: string): void {
  core.db.prepare('DELETE FROM ophanim_agents WHERE id = ?').run(id)
  // An agent added again under this id starts switched off, whatever the old one was set to.
  core.db.prepare('DELETE FROM settings WHERE key IN (?, ?)').run(`ophanim.worker.${id}.enabled`, `ophanim.worker.${id}.model`)
  core.settings.undefinePrefix(`ophanim.worker.${id}.`)
}
