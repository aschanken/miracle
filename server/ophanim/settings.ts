// Ophanim settings definitions and lazy getters (read at moment of use so changes apply without restart).
import type { WorkerKind } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import type { SandboxMode } from './sandbox.ts'
import { firstReadyWorker, hubWorkers } from './workers/index.ts'
import { DEFAULT_REGISTRY_URL } from './workers/registry.ts'

function initialCloudMax(): number {
  const raw = Number(process.env.OPHANIM_CLOUD_MAX)
  if (Number.isFinite(raw) && raw >= 1) return Math.min(6, Math.max(1, Math.round(raw)))
  return 2
}

export function defineOphanimSettings(core: Core): void {
  const workers = hubWorkers(core)

  core.settings.define({
    key: 'ophanim.defaultWorker',
    group: 'ophanim',
    label: 'Default worker',
    description: 'Which worker runs a new errand when the brief does not name one. Automatic takes the first that is on and installed: one on this machine (Hermes, then pi) if there is one, else a cloud worker, which spends quota.',
    type: 'select',
    default: '',
    options: [{ value: '', label: 'Automatic' }, ...workers.map((w) => ({ value: w.id, label: `${w.label} (${w.where})` }))],
  })

  core.settings.define({
    key: 'ophanim.acpRegistryUrl',
    group: 'ophanim',
    label: 'Agent registry',
    description: 'The public list of coding agents shown when you add one. It is read only when you open that list, and nothing in it is run.',
    type: 'string',
    default: DEFAULT_REGISTRY_URL,
    pattern: '^https?://',
  })

  core.settings.define({
    key: 'ophanim.cloudMax',
    group: 'ophanim',
    label: 'Cloud workers at once',
    description: 'How many hired cloud errands may run side by side. Raising it finishes queues faster but spends cloud quota and rate limits faster.',
    type: 'number',
    default: initialCloudMax(),
    min: 1,
    max: 6,
    unit: 'errands',
  })

  core.settings.define({
    key: 'ophanim.sandbox',
    group: 'ophanim',
    label: 'Errand sandbox',
    description: 'Runs each worker inside Linux bubblewrap so it can only write to its worktree and cannot read secrets or other projects. Off removes that isolation; required blocks errands if bubblewrap is missing.',
    type: 'select',
    default: 'auto',
    options: [
      { value: 'auto', label: 'Auto (use when available)' },
      { value: 'required', label: 'Required (refuse without it)' },
      { value: 'off', label: 'Off (run directly on host)' },
    ],
  })

  core.settings.define({
    key: 'ophanim.maxMinutes',
    group: 'ophanim',
    label: 'Errand time limit',
    description: 'Wall-clock minutes an errand may run before the Scryer pauses it and asks whether to extend or stop. Raising it lets larger tasks finish unattended but lets a stuck run burn more time and quota.',
    type: 'number',
    default: 45,
    min: 1,
    max: 480,
    unit: 'minutes',
  })

  core.settings.define({
    key: 'ophanim.stallMinutes',
    group: 'ophanim',
    label: 'Stall timeout',
    description: 'Minutes of silence from a worker before the Scryer nudges it, then marks it blocked if it stays quiet. Lowering it catches hangs faster but may interrupt slow builds or reasoning turns.',
    type: 'number',
    default: 5,
    min: 1,
    max: 60,
    unit: 'minutes',
  })

  core.settings.define({
    key: 'ophanim.doneWhenMinutes',
    group: 'ophanim',
    label: 'Check command timeout',
    description: 'Minutes a done_when check command may run before it is stopped and counted as failed. Raising it lets slower test suites finish at the cost of holding the worker slot longer.',
    type: 'number',
    default: 10,
    min: 1,
    max: 60,
    unit: 'minutes',
  })

  core.settings.define({
    key: 'ophanim.keepWorktreeDays',
    group: 'ophanim',
    label: 'Keep finished worktrees',
    description: 'Days to keep git worktrees of finished, failed, or stopped errands before deleting them automatically (0 keeps them forever). Raising it uses more disk space; lowering it clears space sooner.',
    type: 'number',
    default: 7,
    min: 0,
    max: 365,
    unit: 'days',
  })

  core.settings.define({
    key: 'ophanim.portBase',
    group: 'ophanim',
    label: 'Errand port range start',
    description: 'First loopback port reserved for errands. Each live errand gets a block of 10 ports starting from this number so dev servers do not collide.',
    type: 'number',
    default: 17500,
    min: 1024,
    max: 65000,
  })

  core.settings.define({
    key: 'ophanim.portSpan',
    group: 'ophanim',
    label: 'Errand port range span',
    description: 'Total number of ports in the errand pool (10 ports per live errand). Widening it allows more live errands at once.',
    type: 'number',
    default: 500,
    min: 10,
    max: 10000,
    unit: 'ports',
  })

  for (const w of workers) {
    const defaultEnabled = w.where === 'local' && !w.custom ? true : w.defaultEnabled()
    core.settings.define({
      key: `ophanim.worker.${w.id}.enabled`,
      group: 'ophanim',
      label: `${w.label} enabled`,
      description: w.enabledDescription,
      type: 'boolean',
      default: defaultEnabled,
    })

    core.settings.define({
      key: `ophanim.worker.${w.id}.model`,
      group: 'ophanim',
      label: `${w.label} model`,
      description: w.modelDescription,
      type: 'string',
      default: w.defaultModel,
    })
  }
}

/** The chosen worker, else the first that is ready. With none, Hermes, so that the error says what is missing. */
export function getDefaultWorker(core: Core): WorkerKind {
  try {
    return (core.settings.get<string>('ophanim.defaultWorker') || firstReadyWorker(core) || 'hermes') as WorkerKind
  } catch {
    return 'hermes'
  }
}

export function getCloudMax(core: Core): number {
  try {
    return Math.max(1, Number(core.settings.get<number>('ophanim.cloudMax')) || 2)
  } catch {
    return initialCloudMax()
  }
}

export function getSandboxMode(core: Core): SandboxMode {
  try {
    const v = core.settings.get<string>('ophanim.sandbox')
    if (v === 'auto' || v === 'required' || v === 'off') return v
  } catch { /* fallback */ }
  return 'auto'
}

export function getMaxMinutes(core: Core): number {
  try {
    return Math.max(1, Number(core.settings.get<number>('ophanim.maxMinutes')) || 45)
  } catch {
    return 45
  }
}

export function getStallMinutes(core: Core): number {
  try {
    return Math.max(0.01, Number(core.settings.get<number>('ophanim.stallMinutes')) || 5)
  } catch {
    return 5
  }
}

export function getStallMs(core: Core): number {
  const override = Number(process.env.OPHANIM_STALL_MS)
  if (Number.isFinite(override) && override >= 50) return Math.round(override)
  return Math.max(100, Math.round(getStallMinutes(core) * 60_000))
}

export function getPortBase(core: Core): number {
  try {
    const n = Math.round(Number(core.settings.get<number>('ophanim.portBase')))
    if (Number.isFinite(n) && n >= 1024 && n <= 65000) return n
  } catch { /* fallback */ }
  return 17500
}

export function getPortSpan(core: Core): number {
  try {
    const n = Math.round(Number(core.settings.get<number>('ophanim.portSpan')))
    if (Number.isFinite(n) && n >= 10 && n <= 10000) return n
  } catch { /* fallback */ }
  return 500
}

export function getDoneWhenMinutes(core: Core): number {
  try {
    return Math.max(0.01, Number(core.settings.get<number>('ophanim.doneWhenMinutes')) || 10)
  } catch {
    return 10
  }
}

export function getKeepWorktreeDays(core: Core): number {
  try {
    const n = Number(core.settings.get<number>('ophanim.keepWorktreeDays'))
    return Number.isFinite(n) && n >= 0 ? n : 7
  } catch {
    return 7
  }
}

export function isWorkerSettingEnabled(core: Core, workerId: string): boolean {
  try {
    return Boolean(core.settings.get<boolean>(`ophanim.worker.${workerId}.enabled`))
  } catch {
    return workerId === 'hermes' || workerId === 'pi' || workerId === 'mock'
  }
}

export function getWorkerModel(core: Core, workerId: string): string | undefined {
  try {
    const m = core.settings.get<string>(`ophanim.worker.${workerId}.model`)
    return typeof m === 'string' && m.trim() ? m.trim() : undefined
  } catch {
    return undefined
  }
}
