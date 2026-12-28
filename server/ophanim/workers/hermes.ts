// Hermes Agent (Nous Research) over ACP, on this machine's model through Seraph.
// Miracle keeps a Hermes home of its own and empties it before each errand, so an errand never reads or changes the owner's Hermes: not its
// keys, its chosen (perhaps cloud) model, its memory or its sessions. The owner's skills and Miracle's own are lent read-only.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { startAcpSession } from './acp.ts'
import { cachedDetect, execQuiet, findOnPath, findOnPathSync, firstLine } from './detect.ts'
import { listLocalModels, LOCAL_CONTEXT_TOKENS, resolveLocalModel, v1Base, type LocalModel } from './local-models.ts'
import { existingPaths, scrubEnv, type DetectOpts, type WorkerCtx, type WorkerDef, type WorkerSession } from './types.ts'

/** Hermes starts a Python program, so asking it anything takes longer than asking the other workers. */
const PROBE_TIMEOUT_MS = 20_000

/** Hermes sums up its work as it nears the window, so a smaller one keeps a long errand quick on a local model. */
const MAX_CONTEXT_TOKENS = 131_072

/** Parts of the owner's Hermes home that hold the program rather than the person. */
const PROGRAM_DIRS = ['hermes-agent', 'tools', 'installs', 'runtime', 'node']

/** What stays in Miracle's Hermes home from one errand to the next. */
const KEPT_DIRS = new Set(['installs', 'runtime', 'tools'])

/**
 * Hermes keeps its Python environment (about 500 MB) in its home and ties it to that path, so a new home for each
 * errand means a minute of installing. The home is therefore one fixed place, emptied of everything an earlier errand
 * left but the program, and kept under `cache` so backups leave it out. That is safe because Miracle runs one local errand at a time.
 */
function freshHome(dataDir: string): string {
  const home = join(dataDir, 'cache', 'hermes-home')
  mkdirSync(home, { recursive: true })
  for (const name of readdirSync(home)) {
    if (!KEPT_DIRS.has(name)) rmSync(join(home, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  return home
}

/** Miracle's own skills (making, drawing and publishing artifacts), kept in this repository. */
const MIRACLE_SKILLS = fileURLToPath(new URL('../../../skills', import.meta.url))

function ownerHermesHome(): string {
  return process.env.HERMES_HOME || join(homedir(), '.hermes')
}

export function hermesConfig(llamaUrl: string, model: LocalModel, opts: { sandboxed: boolean; skillDirs: string[]; key?: string }): Record<string, unknown> {
  return {
    model: {
      provider: 'custom',
      base_url: v1Base(llamaUrl),
      api_key: opts.key || 'local',
      default: model.id,
      context_length: Math.min(model.context ?? LOCAL_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS),
    },
    // Inside the sandbox Hermes works freely, as pi does. Without one, its risky commands go to the Scryer.
    approvals: { mode: opts.sandboxed ? 'off' : 'manual' },
    skills: { external_dirs: opts.skillDirs },
    // Hermes keeps its own environment from the commands it runs. The skills' tool needs the hub's address; the token passes because the skill declares it.
    terminal: { env_passthrough: ['MIRACLE_URL'] },
    // The home is emptied before the next errand, so nothing here is worth remembering or tidying.
    memory: { memory_enabled: false, user_profile_enabled: false },
    curator: { enabled: false },
    security: { allow_lazy_installs: false },
  }
}

export const hermesWorker: WorkerDef = {
  id: 'hermes',
  label: 'Hermes',
  where: 'local',
  defaultModel: '',
  defaultNote: 'Runs on the errands lane’s model from your model source, with your Hermes skills to read and a clean home for each errand.',
  enabledDescription: 'Allow Miracle to run errands locally with Hermes on this machine’s model. It never uses the cloud models or keys set up in your own Hermes.',
  modelDescription: 'Model ID asked of the model source. Leave blank to use the errands lane’s heavy model.',
  defaultEnabled: () => true,
  installedSync: () => findOnPathSync('hermes') !== null,

  async detect(opts: DetectOpts = {}) {
    return cachedDetect(
      'hermes',
      async () => {
        const bin = await findOnPath('hermes')
        if (!bin) {
          return { installed: false, models: [], note: 'hermes is not installed on this machine.' }
        }
        const [ver, check, models] = await Promise.all([
          execQuiet(bin, ['--version'], { timeoutMs: PROBE_TIMEOUT_MS }),
          execQuiet(bin, ['acp', '--check'], { timeoutMs: PROBE_TIMEOUT_MS }),
          opts.llamaUrl ? listLocalModels(opts.llamaUrl, opts.llamaKey) : [],
        ])
        const version = ver.ok ? firstLine(ver.stdout || ver.stderr) : undefined
        if (!check.ok) {
          return {
            installed: false,
            binary: bin,
            version,
            models: [],
            note: 'hermes is installed, but without the ACP part Miracle talks to it through (hermes-agent[acp]).',
          }
        }
        return { installed: true, binary: bin, version, models: models.map((m) => m.id) }
      },
      { bypassCache: opts.bypassCache },
    )
  },

  async run(ctx: WorkerCtx): Promise<WorkerSession> {
    const owner = ownerHermesHome()
    const skillDirs = existingPaths([join(owner, 'skills'), MIRACLE_SKILLS])
    const model = await resolveLocalModel(ctx.llamaUrl, ctx.model, { key: ctx.llamaKey, fallback: ctx.llamaModel })
    const home = freshHome(ctx.dataDir)
    writeFileSync(join(home, 'config.yaml'), stringify(hermesConfig(ctx.llamaUrl, model, { sandboxed: ctx.sandboxed, skillDirs, key: ctx.llamaKey })), 'utf8')

    // The errand's own hub token, under the names the skills know. It ends with the errand.
    const hub = {
      MIRACLE_URL: ctx.env?.MIRACLE_MCP_URL?.replace(/\/mcp$/, ''),
      MIRACLE_TOKEN: ctx.env?.MIRACLE_ERRAND_TOKEN,
    }

    return startAcpSession(ctx, {
      id: 'hermes',
      cmd: 'hermes',
      args: ['acp'],
      env: scrubEnv({ HERMES_HOME: home, ...hub, ...(ctx.env ?? {}) }),
      // The owner's keys and sessions are hidden; the program itself may be installed beside them.
      extraRw: [home],
      hiddenDirs: [owner],
      extraRo: [...existingPaths(PROGRAM_DIRS.map((d) => join(owner, d))), ...skillDirs],
      sessionMode: ctx.sandboxed ? 'dont_ask' : 'accept_edits',
      sessionUsage: true,
    })
  },
}
