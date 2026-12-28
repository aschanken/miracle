// Deterministic scripted mock worker for development and tests.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { appendErrandOutput } from '../terminal.ts'
import { AsyncQueue, type WorkerCtx, type WorkerDef, type WorkerEvent, type WorkerSession } from './types.ts'

export interface MockRunRecord {
  errandId: string
  worktree: string
  env?: Record<string, string>
  prompts: string[]
}

export type MockPromptHook = (
  ctx: WorkerCtx,
  text: string,
  turn: number,
  queue: AsyncQueue<WorkerEvent>,
) => Promise<void | 'skip_default'> | void | 'skip_default'

const mockRuns = new Map<string, MockRunRecord>()
let promptHook: MockPromptHook | null = null

/** Inspect recorded env and prompts received by the mock worker for a given errand (tests only). */
export function getMockRun(errandId: string): MockRunRecord | undefined {
  return mockRuns.get(errandId)
}

/** Clear recorded mock worker runs (tests only). */
export function clearMockRuns(): void {
  mockRuns.clear()
}

/** Install an optional per-prompt hook on the mock worker for integration tests. */
export function setMockPromptHook(hook: MockPromptHook | null): void {
  promptHook = hook
}

/** Extract a target relative filename from the brief text, staying inside worktree. */
function extractTargetFile(text: string, errandId: string): string {
  const patterns = [
    /`([a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+)`/,
    /\b(?:write|create|edit|file|touch)\s+["'`]?([a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+)["'`]?/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m?.[1]) {
      const candidate = m[1].replace(/^\.\//, '')
      if (!isAbsolute(candidate) && !candidate.startsWith('..') && !candidate.includes('/../')) {
        return candidate
      }
    }
  }
  return `errand-${errandId}.txt`
}

export const mockWorker: WorkerDef = {
  id: 'mock',
  label: 'mock',
  where: 'local',
  defaultModel: 'mock',
  defaultNote: 'Deterministic test worker for development and automated tests.',
  enabledDescription: 'Allow the deterministic mock worker in development and test runs.',
  modelDescription: 'Model label recorded on mock errands.',
  devOnly: true,
  defaultEnabled: () => true,
  installedSync: () => true,

  async detect() {
    return { installed: true, version: 'mock', models: ['mock'] }
  },

  async run(ctx: WorkerCtx): Promise<WorkerSession> {
    const queue = new AsyncQueue<WorkerEvent>()
    const record: MockRunRecord = {
      errandId: ctx.errandId,
      worktree: ctx.worktree,
      env: ctx.env ? { ...ctx.env } : undefined,
      prompts: [],
    }
    mockRuns.set(ctx.errandId, record)
    let cancelled = false
    let turn = 0
    let targetFile: string | null = null
    let delayTimer: NodeJS.Timeout | null = null
    let resolveDelay: (() => void) | null = null

    async function handlePrompt(text: string): Promise<void> {
      if (cancelled) return
      turn++
      record.prompts.push(text)
      if (promptHook) {
        const hookRes = await promptHook(ctx, text, turn, queue)
        if (cancelled || hookRes === 'skip_default') return
      }
      if (!targetFile) targetFile = extractTargetFile(text, ctx.errandId)
      const relPath = targetFile
      const absPath = resolve(ctx.worktree, relPath)
      const relCheck = relative(ctx.worktree, absPath)
      if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
        queue.push({ kind: 'error', error: `Refusing to write outside worktree: ${relPath}` })
        return
      }

      const log = (line: string) => {
        try { appendErrandOutput(ctx.dataDir, ctx.errandId, line) } catch { /* ignore */ }
      }
      log(`[mock] turn ${turn}: start ${relPath}\n`)
      const extraOutput = ctx.env?.MOCK_OUTPUT ?? process.env.MOCK_OUTPUT
      if (extraOutput) log(extraOutput)

      // Optional delay for restart/cancel tests via env var MOCK_DELAY_MS
      const delayMs = Number(ctx.env?.MOCK_DELAY_MS ?? process.env.MOCK_DELAY_MS ?? 0)
      if (delayMs > 0) {
        await new Promise<void>((r) => {
          resolveDelay = r
          delayTimer = setTimeout(() => { delayTimer = null; resolveDelay = null; r() }, delayMs)
          delayTimer.unref()
        })
        if (cancelled) return
      }

      // Optional question-asking mode via env var MOCK_ASK=<count> (e.g., MOCK_ASK=1 asks once, MOCK_ASK=4 hits 3-question cap)
      const askRaw = ctx.env?.MOCK_ASK ?? process.env.MOCK_ASK
      const askCount = askRaw ? (Number(askRaw) || 1) : 0
      if (askCount > 0 && turn <= askCount) {
        queue.push({ kind: 'text', text: `Question ${turn}: which approach should I use for ${relPath}?` })
        queue.push({ kind: 'done', summary: `Asked question ${turn}`, tokens: 40 })
        return
      }

      // 1. Emit initial plan
      queue.push({
        kind: 'plan',
        items: [
          { text: 'Read brief', done: true },
          { text: `Write ${relPath}`, done: false },
          { text: 'Verify output', done: false },
        ],
      })

      // 2. Emit tool call start
      const toolId = `mock-write-${turn}`
      queue.push({
        kind: 'tool',
        id: toolId,
        name: 'write_file',
        title: `Write ${relPath}`,
        input: { path: relPath },
        status: 'start',
      })

      // 3. Emit one permission request and wait for Scryer callback
      const dangerousMatch = text.match(/\[PERMISSION:\s*([^\]]+)\]/i)
      const allowed = await new Promise<boolean>((resolvePerm) => {
        if (dangerousMatch) {
          queue.push({
            kind: 'permission',
            id: `perm-${turn}`,
            tool: 'shell',
            command: dangerousMatch[1].trim(),
            description: `Run command: ${dangerousMatch[1].trim()}`,
            respond: (ok) => resolvePerm(ok),
          })
        } else {
          queue.push({
            kind: 'permission',
            id: `perm-${turn}`,
            tool: 'write_file',
            path: absPath,
            description: `Write ${relPath} inside worktree`,
            respond: (ok) => resolvePerm(ok),
          })
        }
      })

      if (cancelled) return
      if (!allowed) {
        queue.push({ kind: 'tool', id: toolId, name: 'write_file', status: 'error', output: 'Permission denied' })
        queue.push({ kind: 'error', error: 'Permission denied by policy or owner' })
        return
      }

      // 4. Honor MOCK_FAIL=1
      if ((ctx.env?.MOCK_FAIL ?? process.env.MOCK_FAIL) === '1') {
        queue.push({ kind: 'tool', id: toolId, name: 'write_file', status: 'error', output: 'MOCK_FAIL=1' })
        queue.push({ kind: 'error', error: 'Mock worker failed (MOCK_FAIL=1)' })
        return
      }

      // 5. Write file (or append revision on subsequent turns such as reject/retry/answer)
      mkdirSync(dirname(absPath), { recursive: true })
      const prev = existsSync(absPath) ? readFileSync(absPath, 'utf8') : ''
      const content = !prev
        ? `// Generated by mock worker for ${ctx.errandId}\n${text.trim()}\n`
        : `${prev}\n// Revision ${turn}\n${text.trim()}\n`
      writeFileSync(absPath, content, 'utf8')
      log(`[mock] turn ${turn}: wrote ${content.length} bytes to ${relPath}\n`)

      queue.push({
        kind: 'tool',
        id: toolId,
        name: 'write_file',
        title: `Write ${relPath}`,
        output: `Wrote ${content.length} bytes to ${relPath}`,
        status: 'done',
      })

      queue.push({
        kind: 'plan',
        items: [
          { text: 'Read brief', done: true },
          { text: `Write ${relPath}`, done: true },
          { text: 'Verify output', done: true },
        ],
      })

      queue.push({ kind: 'text', text: `Completed turn ${turn}: updated ${relPath}.` })
      log(`[mock] turn ${turn}: done\n`)
      queue.push({ kind: 'done', summary: `Updated ${relPath}`, tokens: 120 })
    }

    return {
      events: queue,
      prompt(text: string): Promise<void> {
        // Kick off asynchronously so the consumer reading `events` handles permissions without deadlocking.
        void handlePrompt(text).catch((err: any) => {
          queue.push({ kind: 'error', error: err?.message ?? String(err) })
        })
        return Promise.resolve()
      },
      async cancel(): Promise<void> {
        cancelled = true
        if (delayTimer) { clearTimeout(delayTimer); delayTimer = null }
        resolveDelay?.()
        resolveDelay = null
        queue.close()
      },
      async close(): Promise<void> {
        cancelled = true
        if (delayTimer) { clearTimeout(delayTimer); delayTimer = null }
        resolveDelay?.()
        resolveDelay = null
        queue.close()
      },
    }
  },
}
