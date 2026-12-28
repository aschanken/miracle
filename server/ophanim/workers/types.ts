// Worker interface and shared utilities for Ophanim execution backends.
import { existsSync } from 'node:fs'
import type { WorkerKind } from '../../../shared/types.ts'
import type { SandboxMode } from '../sandbox.ts'
import type { WorkerDetection } from './detect.ts'

export type WorkerEvent =
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      id?: string
      name: string
      title?: string
      input?: unknown
      output?: unknown
      status?: 'start' | 'update' | 'done' | 'error'
    }
  | { kind: 'plan'; items: { text: string; done: boolean }[] }
  | {
      kind: 'permission'
      id: string
      tool: string
      command?: string
      path?: string
      description: string
      /** When true, Scryer must open a Petition and never auto-allow. */
      requirePetition?: boolean
      reason?: string
      respond: (allow: boolean, reason?: string) => void
    }
  | { kind: 'done'; summary?: string; tokens?: number }
  | { kind: 'error'; error: string }

export interface WorkerCtx {
  errandId: string
  worktree: string
  projectPath?: string
  model?: string
  /** The OpenAI-compatible address a worker with its own agent loop (Hermes, pi) asks for its model. */
  llamaUrl: string
  /** That address's key, when the chosen source needs one (never Seraph's token). */
  llamaKey?: string
  /** The model the chosen source should serve, when no errand or worker setting names one. */
  llamaModel?: string
  talentUrl?: string
  dataDir: string
  tmpDir: string
  sandboxMode: SandboxMode
  sandboxed: boolean
  alreadyApprovedUnsandboxed?: boolean
  hiddenDirs?: string[]
  env?: Record<string, string>
}

export interface WorkerSession {
  readonly events: AsyncIterable<WorkerEvent>
  prompt(text: string): Promise<void>
  cancel(): Promise<void>
  close?(): Promise<void>
}

export interface DetectOpts {
  llamaUrl?: string
  llamaKey?: string
  talentUrl?: string
  /** False when this hub does not use Talent, so it is not asked about anything. */
  talentOn?: boolean
  bypassCache?: boolean
}

export interface WorkerDef {
  readonly id: WorkerKind
  readonly label: string
  readonly where: 'local' | 'cloud'
  readonly defaultModel: string
  readonly defaultNote: string
  readonly enabledDescription: string
  readonly modelDescription: string
  readonly devOnly?: boolean
  /** An ACP agent Miracle ships a spec for, beyond its long-standing workers. */
  readonly preset?: boolean
  /** An agent an owner added. */
  readonly custom?: boolean
  /** The command line an ACP preset or added agent is started with. */
  readonly command?: string
  /** Is its program here, without running anything? Used to pick a worker when none is chosen. */
  installedSync(): boolean
  /** Fast synchronous check for initial default enabled value at register(). */
  defaultEnabled(): boolean
  /** Probe binary presence, version, and offered models (cached 60s, never throws). */
  detect(opts?: DetectOpts): Promise<WorkerDetection>
  /** Launch a worker session for an errand. */
  run(ctx: WorkerCtx): Promise<WorkerSession>
}

/** Return only paths that currently exist on disk (so bubblewrap --bind never fails on absent dirs). */
export function existingPaths(paths: string[]): string[] {
  const out: string[] = []
  for (const p of paths) {
    try {
      if (p && existsSync(p)) out.push(p)
    } catch { /* ignore */ }
  }
  return out
}

/** Return a scrubbed environment containing only safe base vars plus explicit worker extras. */
export function scrubEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const baseKeys = process.platform === 'win32'
    ? ['PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'TERM']
    : ['PATH', 'HOME', 'LANG', 'TERM']
  // A fixed identity for anything a worker commits, so a machine with no global git identity never
  // tempts a worker into writing one into the project's own git config.
  const out: Record<string, string> = {
    GIT_AUTHOR_NAME: 'Miracle worker', GIT_AUTHOR_EMAIL: 'worker@miracle.local',
    GIT_COMMITTER_NAME: 'Miracle worker', GIT_COMMITTER_EMAIL: 'worker@miracle.local',
  }
  for (const key of baseKeys) {
    const v = process.env[key]
    if (v !== undefined) out[key] = v
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

/** Minimal push/pull async queue for streaming WorkerEvents. */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private buf: T[] = []
  private waiters: ((r: IteratorResult<T>) => void)[] = []
  private closed = false

  push(item: T): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter) waiter({ value: item, done: false })
    else this.buf.push(item)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as any, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buf.length > 0) {
          return Promise.resolve({ value: this.buf.shift()!, done: false })
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as any, done: true })
        }
        return new Promise((resolve) => { this.waiters.push(resolve) })
      },
    }
  }
}
