// Headless Grok worker: one process per turn via `--prompt-file` and `--always-approve`.
// Runs only inside the Linux bubblewrap sandbox or, where none exists, after a first-turn Petition.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { wrap } from '../sandbox.ts'
import { attachWorkerOutput } from '../terminal.ts'
import { cachedDetect, execQuiet, findOnPath, findOnPathSync, firstLine } from './detect.ts'
import { AsyncQueue, existingPaths, scrubEnv, type DetectOpts, type WorkerCtx, type WorkerDef, type WorkerEvent, type WorkerSession } from './types.ts'

export function parseGrokModels(output: string): string[] {
  const models: string[] = []
  for (const raw of output.split(/\r?\n/)) {
    const bullet = raw.match(/^\s*[*-]\s+([A-Za-z0-9][A-Za-z0-9._:/-]*)/)
    if (bullet?.[1]) {
      if (!models.includes(bullet[1])) models.push(bullet[1])
    }
  }
  if (models.length > 0) return models

  for (const raw of output.split(/\r?\n/)) {
    const def = raw.match(/^default\s+model:\s*([A-Za-z0-9][A-Za-z0-9._:/-]*)/i)
    if (def?.[1] && !models.includes(def[1])) models.push(def[1])
  }
  if (models.length > 0) return models

  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (line && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(line) && !models.includes(line)) {
      models.push(line)
    }
  }
  return models
}

export const grokWorker: WorkerDef = {
  id: 'grok',
  label: 'Grok',
  where: 'cloud',
  defaultModel: 'grok-4.6',
  defaultNote: 'Cloud coding agent running headless one turn at a time.',
  enabledDescription: 'Allow Miracle to hire Grok for cloud errands. Runs headless with auto-approved tools inside the sandbox (or after owner approval without a sandbox) and spends Grok quota.',
  modelDescription: 'Model ID passed to grok -m (for example grok-4.6). Larger models are slower and spend more quota.',
  defaultEnabled: () => findOnPathSync('grok') !== null,
  installedSync: () => findOnPathSync('grok') !== null,

  async detect(opts: DetectOpts = {}) {
    return cachedDetect(
      'grok',
      async () => {
        const bin = await findOnPath('grok')
        if (!bin) {
          return { installed: false, models: [], note: 'grok is not installed on this machine.' }
        }
        const ver = await execQuiet(bin, ['--version'])
        const version = ver.ok ? firstLine(ver.stdout || ver.stderr) : undefined
        const modRes = await execQuiet(bin, ['models'])
        const models = modRes.ok ? parseGrokModels(modRes.stdout) : []
        return { installed: true, binary: bin, version, models }
      },
      { bypassCache: opts.bypassCache },
    )
  },

  async run(ctx: WorkerCtx): Promise<WorkerSession> {
    const queue = new AsyncQueue<WorkerEvent>()
    let cancelled = false
    let turn = 0
    let approvedUnsandboxed = Boolean(ctx.alreadyApprovedUnsandboxed)
    let priorSummary = ''
    let activeChild: ChildProcess | null = null

    async function runTurn(text: string): Promise<void> {
      if (cancelled) return
      turn++

      mkdirSync(ctx.tmpDir, { recursive: true })
      const promptFile = join(ctx.tmpDir, `grok-turn-${turn}.md`)
      const promptBody = priorSummary
        ? `## Prior progress\n${priorSummary}\n\n## Next instruction\n${text}`
        : text
      writeFileSync(promptFile, promptBody, 'utf8')

      // Verified against `grok --help` (v1.0.98): `--prompt-file <PATH>` runs single-turn
      // headless mode directly and conflicts with `-p`/`--single`.
      const rawArgs = [
        '--cwd', ctx.worktree,
        '--prompt-file', promptFile,
        ...(ctx.model ? ['-m', ctx.model] : []),
        '--always-approve',
      ]

      const home = homedir()
      const extraRw = existingPaths([join(home, '.grok')])
      const wrapped = wrap('grok', rawArgs, {
        cwd: ctx.worktree,
        network: true,
        extraRw,
        dataDir: ctx.dataDir,
        tmpDir: ctx.tmpDir,
        mode: ctx.sandboxMode,
        hiddenDirs: ctx.hiddenDirs,
      })

      // Defense in depth: without an active sandbox, `--always-approve` gives grok direct hands
      // on the host, so require an owner Petition once per errand before spawning.
      if (!wrapped.sandboxed && !approvedUnsandboxed) {
        const allowed = await new Promise<boolean>((resolvePerm) => {
          queue.push({
            kind: 'permission',
            id: `grok-unsandboxed-${ctx.errandId}`,
            tool: 'grok',
            command: `grok ${rawArgs.join(' ')}`,
            description: 'Run grok with --always-approve without a sandbox',
            requirePetition: true,
            reason: 'Grok uses --always-approve and no Linux sandbox is active, so it can edit files and run commands directly on this machine.',
            respond: (ok) => resolvePerm(ok),
          })
        })
        if (cancelled) return
        if (!allowed) {
          queue.push({ kind: 'error', error: 'Denied running grok --always-approve without a sandbox.' })
          return
        }
        approvedUnsandboxed = true
      }

      const env = scrubEnv({
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        XDG_DATA_HOME: process.env.XDG_DATA_HOME,
        XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
        ...(ctx.env ?? {}),
      })

      let child: ChildProcess
      try {
        child = spawn(wrapped.cmd, wrapped.args, {
          cwd: ctx.worktree,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err: any) {
        queue.push({ kind: 'error', error: `Failed to spawn grok: ${err?.message ?? err}` })
        return
      }
      attachWorkerOutput(ctx, child)
      activeChild = child

      let turnStdout = ''
      const stderrChunks: string[] = []

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (cancelled) return
        turnStdout += chunk
        queue.push({ kind: 'text', text: chunk })
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrChunks.length < 50) stderrChunks.push(chunk.toString('utf8'))
      })

      await new Promise<void>((resolveExit) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          resolveExit()
        }
        child.on('error', (err) => {
          if (!cancelled) {
            queue.push({ kind: 'error', error: `grok process error: ${err.message}` })
          }
          finish()
        })
        // Listen to `close` (not `exit`) so all buffered stdout/stderr chunks finish draining first.
        child.on('close', (code, signal) => {
          if (activeChild === child) activeChild = null
          if (cancelled) {
            finish()
            return
          }
          if (code !== 0) {
            const stderr = stderrChunks.join('').trim().slice(-400)
            queue.push({
              kind: 'error',
              error: `grok exited (${code ?? signal})${stderr ? ': ' + stderr : ''}`,
            })
            finish()
            return
          }
          const cleaned = turnStdout.trim()
          if (cleaned) {
            priorSummary = priorSummary
              ? `${priorSummary}\n\n---\n\n${cleaned}`.slice(-4000)
              : cleaned.slice(-4000)
          }
          queue.push({
            kind: 'done',
            summary: cleaned.slice(-500) || 'grok turn completed',
          })
          finish()
        })
      })
    }

    async function shutdown(): Promise<void> {
      if (cancelled) return
      cancelled = true
      const child = activeChild
      activeChild = null
      if (child && !child.killed) {
        child.kill('SIGTERM')
        setTimeout(() => { if (!child.killed) child.kill('SIGKILL') }, 3000).unref()
      }
      queue.close()
    }

    return {
      events: queue,
      prompt(text: string): Promise<void> {
        if (cancelled) return Promise.reject(new Error('grok session is closed'))
        void runTurn(text).catch((err: any) => {
          if (!cancelled) queue.push({ kind: 'error', error: err?.message ?? String(err) })
        })
        return Promise.resolve()
      },
      cancel: shutdown,
      close: shutdown,
    }
  },
}
