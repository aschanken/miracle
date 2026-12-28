// Registry of Ophanim workers: discovery, status, availability notes, and adapter lookup.
import type { WorkerInfo, WorkerKind } from '../../../shared/types.ts'
import type { Core } from '../../core/core.ts'
import { workerModelOpts } from '../../choir/index.ts'
import { talentOn } from '../../talent/enabled.ts'
import { getSandboxStatus } from '../sandbox.ts'
import { getDefaultWorker, getSandboxMode, isWorkerSettingEnabled } from '../settings.ts'
import { createAcpWorker } from './acp.ts'
import { agySpec, claudeSpec, customSpec, listCustomAgents, PRESET_SPECS, type AcpAgentSpec } from './agents.ts'
import { clearDetectCache, type WorkerDetection } from './detect.ts'
import { grokWorker } from './grok.ts'
import { hermesWorker } from './hermes.ts'
import { mockWorker } from './mock.ts'
import { piWorker } from './pi.ts'
import { talentWorker } from './talent.ts'
import type { DetectOpts, WorkerDef } from './types.ts'

const BUILT_IN: WorkerDef[] = [
  hermesWorker,
  piWorker,
  createAcpWorker(agySpec),
  createAcpWorker(claudeSpec),
  grokWorker,
  talentWorker,
  mockWorker,
]

const commandLine = (spec: AcpAgentSpec): string => {
  const { cmd, args } = spec.launch('{worktree}')
  return [cmd, ...args].join(' ')
}

/** A preset's command depends on what is on PATH, so it is read when asked. */
const described = (spec: AcpAgentSpec, kind: 'preset' | 'custom'): WorkerDef =>
  Object.defineProperty({ ...createAcpWorker(spec), [kind]: true }, 'command', { get: () => commandLine(spec), enumerable: true })

const SHIPPED: WorkerDef[] = [...BUILT_IN, ...PRESET_SPECS.map((s) => described(s, 'preset'))]

/** Ids an added agent may not take: Miracle's own workers, and the other words a mention can name. */
export const RESERVED_WORKER_IDS: ReadonlySet<string> = new Set([...SHIPPED.map((w) => w.id), 'voice', 'senior', 'gather', 'you'])

/** Every worker there is: the shipped ones, then those an owner added. */
function allWorkers(core: Core): WorkerDef[] {
  // Added agents are never on until an owner says so.
  const added = listCustomAgents(core).map((a) => ({ ...described(customSpec(a), 'custom'), defaultEnabled: () => false }))
  return [...SHIPPED, ...added]
}

export function isTestEnv(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)
}

export function includeMockWorker(dev: boolean): boolean {
  return dev || isTestEnv()
}

export function listVisibleWorkers(core: Core, dev: boolean): WorkerDef[] {
  const showMock = includeMockWorker(dev)
  return allWorkers(core).filter((w) => !w.devOnly || showMock)
}

/** The workers this hub offers: without Talent there is no Talent team. */
export function hubWorkers(core: Core, dev = core.config.dev): WorkerDef[] {
  return listVisibleWorkers(core, dev).filter((w) => w.id !== 'talent' || talentOn(core))
}

export function getWorker(core: Core, kind: WorkerKind): WorkerDef | undefined {
  return allWorkers(core).find((w) => w.id === kind)
}

export function getWorkerAdapter(core: Core, kind: WorkerKind): WorkerDef {
  const worker = getWorker(core, kind)
  if (!worker) throw new Error(`Unknown worker: ${kind}`)
  return worker
}

export function isCloudWorker(core: Core, kind: WorkerKind): boolean {
  return getWorker(core, kind)?.where === 'cloud'
}

/** Ready to be handed work: offered, switched on and its program here. */
function isReady(core: Core, w: WorkerDef): boolean {
  return !w.devOnly && isWorkerSettingEnabled(core, w.id) && w.installedSync()
}

/** The worker used when none is chosen: the first ready one on this machine, else the first ready cloud one. */
export function firstReadyWorker(core: Core): WorkerKind | undefined {
  const ready = hubWorkers(core).filter((w) => isReady(core, w))
  return (ready.find((w) => w.where === 'local') ?? ready[0])?.id
}

/** The cloud worker offered when a local one could not do the job: agy where it is ready, else another that is. */
export function cloudRetryWorker(core: Core): WorkerKind {
  const ready = hubWorkers(core).filter((w) => w.where === 'cloud' && isReady(core, w))
  return ready.some((w) => w.id === 'agy') ? 'agy' : ready[0]?.id ?? 'agy'
}

export function clearWorkerDetectCache(): void {
  clearDetectCache()
}

export async function detectWorker(core: Core, kind: WorkerKind, opts: DetectOpts = {}): Promise<WorkerDetection> {
  const worker = getWorker(core, kind)
  if (!worker) {
    return { installed: false, models: [], note: `${kind} is not a known worker.` }
  }
  return worker.detect(opts)
}

/** Build `WorkerInfo[]` for `GET /api/workers` with installation, setting, and sandbox notes. */
export async function getWorkersInfo(core: Core, opts: { bypassCache?: boolean } = {}): Promise<WorkerInfo[]> {
  const visible = hubWorkers(core)
  const sandbox = getSandboxStatus(getSandboxMode(core))
  const fallback = getDefaultWorker(core)

  const results = await Promise.all(
    visible.map(async (w): Promise<WorkerInfo> => {
      const det = await w.detect({ ...workerModelOpts(core), talentUrl: core.config.talentUrl, talentOn: talentOn(core), bypassCache: opts.bypassCache })
      const settingOn = isWorkerSettingEnabled(core, w.id)
      const enabled = det.installed && settingOn

      let note: string
      if (!det.installed) {
        note = det.note ?? `${w.id} is not installed on this machine.`
      } else if (!settingOn) {
        note = `${w.id} is disabled in settings.`
      } else {
        note = det.note ?? w.defaultNote
        if (!sandbox.active && w.id !== 'mock' && w.id !== 'talent') {
          const sbSuffix = sandbox.mode === 'off'
            ? 'Runs without a sandbox (sandbox is off).'
            : `Runs without a sandbox (${sandbox.reason ?? 'bwrap unavailable'}).`
          const grokExtra = w.id === 'grok' ? ' Requires a Petition on the first turn.' : ''
          note = `${note} ${sbSuffix}${grokExtra}`
        }
      }

      const info: WorkerInfo = {
        id: w.id,
        label: w.label,
        where: w.where,
        installed: det.installed,
        models: det.models,
        enabled,
        note,
      }
      if (det.version) info.version = det.version
      if (w.preset) info.preset = true
      if (w.custom) info.custom = true
      if (w.command) info.command = w.command
      if (w.id === fallback) info.isDefault = true
      return info
    }),
  )

  return results
}
