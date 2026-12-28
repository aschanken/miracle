// The public list of ACP agents, read so an owner can add one without typing its command. Everything in it is
// text from outside: it is shaped and filtered here, shown to the owner, and never run.
import type { RegistryEntry, RegistryList } from '../../../shared/types.ts'
import type { Core } from '../../core/core.ts'
import { AGENT_ID, isPlainEnv, listCustomAgents } from './agents.ts'
import { findOnPathSync } from './detect.ts'

export const DEFAULT_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const CACHE_MS = 3_600_000
const TIMEOUT_MS = 5_000
const MAX_BYTES = 4_000_000
const MAX_ENTRIES = 500

const cache = new Map<string, { at: number; agents: unknown[] }>()

async function fetchAgents(url: string): Promise<unknown[]> {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.agents
  if (!/^https?:\/\//i.test(url)) throw new Error('the registry address is not a web address')
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`the registry answered ${res.status}`)
  const body = await res.text()
  if (body.length > MAX_BYTES) throw new Error('the registry is larger than Miracle will read')
  let agents: unknown
  try { agents = (JSON.parse(body) as any)?.agents } catch { throw new Error('the registry did not send JSON') }
  if (!Array.isArray(agents)) throw new Error('the registry holds no list of agents')
  const kept = agents.slice(0, MAX_ENTRIES)
  cache.set(url, { at: Date.now(), agents: kept })
  return kept
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\0-\x1f\x7f]+/g, ' ').trim().slice(0, max) : '')
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !x.includes('\0')).slice(0, 60) : [])

function plainEnv(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object') return undefined
  const out = Object.fromEntries(Object.entries(v).filter(([k, x]) => isPlainEnv(k, x))) as Record<string, string>
  return Object.keys(out).length ? out : undefined
}

function platformKey(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch
  return `${os}-${arch}`
}

function launchOf(distribution: any): RegistryEntry['launch'] {
  const made = (cmd: string, args: string[], env: unknown) => ({ cmd, args, ...(plainEnv(env) ? { env: plainEnv(env) } : {}) })
  for (const [kind, runner, lead] of [['npx', 'npx', ['-y']], ['uvx', 'uvx', []]] as const) {
    const d = distribution?.[kind]
    // A package name that begins with a dash would be read as an option to the runner.
    if (typeof d?.package === 'string' && /^[@A-Za-z0-9][^\s\0]{0,199}$/.test(d.package)) {
      return made(runner, [...lead, d.package, ...strings(d.args)], d.env)
    }
  }
  const bin = distribution?.binary?.[platformKey()]
  // Miracle downloads nothing: a program is offered only when the person already has it.
  const name = typeof bin?.cmd === 'string' ? bin.cmd.split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '') : ''
  if (/^[A-Za-z0-9_][A-Za-z0-9._+-]*$/.test(name) && findOnPathSync(name)) return made(name, strings(bin.args), bin.env)
  return null
}

/** An id the agent can be added under: the registry's own, unless Miracle already uses that name. */
function idFor(registryId: string, reserved: ReadonlySet<string>): string {
  const base = registryId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 32) || 'agent'
  const id = reserved.has(base) ? `${base.slice(0, 27)}-acp2` : base
  return AGENT_ID.test(id) ? id : 'agent'
}

export async function readRegistry(core: Core, url: string, reserved: ReadonlySet<string>): Promise<RegistryList> {
  let agents: unknown[]
  try {
    agents = await fetchAgents(url)
  } catch (err: any) {
    const why = err?.name === 'TimeoutError' ? 'it did not answer in time' : String(err?.cause?.code ?? err?.message ?? err)
    return { entries: [], error: `Could not read the agent registry: ${why}.` }
  }
  const mine = listCustomAgents(core)
  const entries: RegistryEntry[] = []
  for (const raw of agents as any[]) {
    const id = str(raw?.id, 100)
    if (!id) continue
    const launch = launchOf(raw.distribution)
    const added = mine.find((a) => a.from_registry === id)
    const website = [raw.website, raw.repository].map((u) => str(u, 500)).find((u) => /^https?:\/\//i.test(u))
    entries.push({
      id,
      name: str(raw.name, 100) || id,
      description: str(raw.description, 500),
      ...(website ? { website } : {}),
      version: str(raw.version, 50),
      launch,
      installed: launch ? findOnPathSync(launch.cmd) !== null : false,
      added: Boolean(added),
      agentId: added?.id ?? idFor(id, reserved),
    })
  }
  return { entries }
}
