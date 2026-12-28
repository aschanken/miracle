// ACP worker adapter using @agentclientprotocol/sdk over stdio: any agent described by a spec (agents.ts).
import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  client as createAcpClient,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import { getActiveTalentControl, type TalentControlService } from '../../talent/control.ts'
import { wrap } from '../sandbox.ts'
import { attachWorkerOutput } from '../terminal.ts'
import { resolveProgram, specInstalled, specProgram, stateDirPaths, type AcpAgentSpec } from './agents.ts'
import { cachedDetect, execQuiet, firstLine } from './detect.ts'
import { AsyncQueue, existingPaths, scrubEnv, type DetectOpts, type WorkerCtx, type WorkerDef, type WorkerEvent, type WorkerSession } from './types.ts'

function extractPathFromToolCall(tc: RequestPermissionRequest['toolCall']): string | undefined {
  if (Array.isArray(tc.locations) && tc.locations[0]?.path) return tc.locations[0].path
  const raw = tc.rawInput as any
  if (raw && typeof raw === 'object') {
    for (const k of ['path', 'file_path', 'filePath', 'target_file', 'TargetFile', 'Path']) {
      if (typeof raw[k] === 'string') return raw[k]
    }
  }
  return undefined
}

function extractCommandFromToolCall(tc: RequestPermissionRequest['toolCall']): string | undefined {
  const raw = tc.rawInput as any
  if (raw && typeof raw === 'object') {
    for (const k of ['command', 'CommandLine', 'cmd']) {
      if (typeof raw[k] === 'string') return raw[k]
    }
  }
  return undefined
}

async function pathwayPreflightNote(kind: 'agy' | 'claude', opts: DetectOpts): Promise<string | undefined> {
  const overrideTc = (opts as { talentControl?: TalentControlService }).talentControl
  const inTest = process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)
  if (inTest && !overrideTc) return undefined

  const tc = overrideTc ?? getActiveTalentControl()
  if (!tc) return undefined

  let timer: NodeJS.Timeout | undefined
  try {
    const pw = await Promise.race([
      tc.pathways(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('pathway preflight timeout')), 1500)
        timer.unref()
      }),
    ])
    if (!pw || pw.available === false) return undefined

    const notes: string[] = []
    if (kind === 'claude' && pw.claude) {
      const windows: any[] = Array.isArray(pw.claude.windows) ? pw.claude.windows : []
      for (const w of windows) {
        if (typeof w?.pct === 'number' && w.pct >= 80) {
          const label = String(w.label || w.id || 'usage')
          const resetSuffix =
            typeof w.resetsAt === 'number' && w.resetsAt > Date.now()
              ? `; resets in ${Math.max(1, Math.round((w.resetsAt - Date.now()) / 60_000))}m`
              : ''
          notes.push(`Claude ${label} window at ${Math.round(w.pct)}%${resetSuffix}`)
        }
      }
      if (pw.claude.stalled) {
        notes.push(`Claude pathway stalled (${pw.claude.why || 'unavailable'})`)
      } else if (pw.claude.fellBack) {
        notes.push(`Claude fell back to ${pw.claude.live}${pw.claude.why ? ` (${pw.claude.why})` : ''}`)
      }
    } else if (kind === 'agy' && pw.agy) {
      if (pw.agy.signedIn === false) {
        notes.push('Agy signed out in Talent')
      } else if (pw.agy.level === 'fault' || pw.agy.level === 'warn') {
        notes.push(String(pw.agy.note || `Agy ${pw.agy.status || 'warning'}`))
      }
    }

    return notes.length > 0 ? notes.join('. ') + '.' : undefined
  } catch {
    return undefined
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** How to start one ACP agent: what each worker decides for itself before the shared session takes over. */
export interface AcpLaunch {
  id: string
  cmd: string
  args: string[]
  env: Record<string, string>
  extraRo?: string[]
  extraRw?: string[]
  /** Hidden from the worker on top of the errand's own hidden folders. */
  hiddenDirs?: string[]
  /** ACP session mode to switch to once the session exists. */
  sessionMode?: string
  /** The agent reports real token use, summed over the session, with each finished turn. */
  sessionUsage?: boolean
}

/** Spawn an ACP agent over stdio and turn its session into a WorkerSession. */
export async function startAcpSession(ctx: WorkerCtx, launch: AcpLaunch): Promise<WorkerSession> {
  const queue = new AsyncQueue<WorkerEvent>()
  const wrapped = wrap(launch.cmd, launch.args, {
    cwd: ctx.worktree,
    network: true,
    extraRo: launch.extraRo,
    extraRw: launch.extraRw,
    dataDir: ctx.dataDir,
    tmpDir: ctx.tmpDir,
    mode: ctx.sandboxMode,
    hiddenDirs: [...(ctx.hiddenDirs ?? []), ...(launch.hiddenDirs ?? [])],
  })

  let child: ChildProcess
  try {
    child = spawn(wrapped.cmd, wrapped.args, {
      cwd: ctx.worktree,
      env: launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (err: any) {
    throw new Error(`Failed to spawn ${launch.cmd}: ${err?.message ?? err}`)
  }

  const stderrChunks: string[] = []
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderrChunks.length < 50) stderrChunks.push(chunk.toString('utf8'))
  })

  let closed = false
  let totalTokens = 0
  let sessionTokens = 0
  let turnText = ''
  // An update may name its tool only by id, so keep what each call was first called.
  const toolNames = new Map<string, { name: string; title?: string }>()
  let activeSessionId: string | null = null

  const acpClient = createAcpClient({ name: `miracle-${launch.id}` })
    .onNotification('session/update', ({ params }: { params: SessionNotification }) => {
      const u = params.update
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': {
          if (u.content.type === 'text' && u.content.text) {
            turnText = (turnText + u.content.text).slice(-2000)
            queue.push({ kind: 'text', text: u.content.text })
          }
          break
        }
        case 'tool_call': {
          toolNames.set(u.toolCallId, { name: u.name ?? u.title, title: u.title })
          queue.push({
            kind: 'tool',
            id: u.toolCallId,
            name: u.name ?? u.title,
            title: u.title,
            input: u.rawInput,
            status: u.status === 'completed' ? 'done' : u.status === 'failed' ? 'error' : 'start',
          })
          break
        }
        case 'tool_call_update': {
          const known = toolNames.get(u.toolCallId)
          queue.push({
            kind: 'tool',
            id: u.toolCallId,
            name: u.name ?? known?.name ?? u.title ?? u.toolCallId,
            title: u.title ?? known?.title,
            output: u.rawOutput,
            status: u.status === 'completed' ? 'done' : u.status === 'failed' ? 'error' : 'update',
          })
          break
        }
        case 'plan':
        case 'plan_update': {
          if (Array.isArray((u as any).entries)) {
            queue.push({
              kind: 'plan',
              items: (u as any).entries.map((e: any) => ({
                text: String(e.content ?? ''),
                done: e.status === 'completed',
              })),
            })
          }
          break
        }
        case 'usage_update': {
          const used = Number((u as any).used ?? 0)
          if (used > totalTokens) totalTokens = used
          break
        }
      }
    })
    .onRequest('session/request_permission', async ({ params }: { params: RequestPermissionRequest }): Promise<RequestPermissionResponse> => {
      const allow = await new Promise<boolean>((resolvePerm) => {
        queue.push({
          kind: 'permission',
          id: params.toolCall.toolCallId,
          tool: params.toolCall.name ?? params.toolCall.title ?? 'tool',
          command: extractCommandFromToolCall(params.toolCall),
          path: extractPathFromToolCall(params.toolCall),
          description: params.toolCall.title ?? params.toolCall.name ?? 'Permission requested',
          respond: (ok) => resolvePerm(ok),
        })
      })

      const preferredKinds = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
      for (const k of preferredKinds) {
        const opt = params.options.find((o) => o.kind === k)
        if (opt) {
          return { outcome: { outcome: 'selected', optionId: opt.optionId } }
        }
      }
      return { outcome: { outcome: 'cancelled' } }
    })

  if (!child.stdin || !child.stdout) {
    child.kill()
    throw new Error(`${launch.cmd} stdio streams unavailable`)
  }

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  )
  attachWorkerOutput(ctx, child)
  const conn = acpClient.connect(stream)

  child.on('error', (err) => {
    if (!closed) queue.push({ kind: 'error', error: `${launch.cmd} process error: ${err.message}` })
  })
  child.on('exit', (code, signal) => {
    if (!closed && code !== 0 && code !== null) {
      const stderr = stderrChunks.join('').trim().slice(-400)
      queue.push({ kind: 'error', error: `${launch.cmd} exited (${code ?? signal})${stderr ? ': ' + stderr : ''}` })
    }
    queue.close()
  })

  try {
    await conn.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'miracle', version: '0.1.0' },
      clientCapabilities: {},
    })
    const mcpUrl = ctx.env?.MIRACLE_MCP_URL
    const mcpToken = ctx.env?.MIRACLE_ERRAND_TOKEN
    const hubMcpServers = mcpUrl && mcpToken
      ? [
          {
            type: 'http' as const,
            name: 'miracle',
            url: mcpUrl,
            headers: [{ name: 'Authorization', value: `Bearer ${mcpToken}` }],
          },
        ]
      : []
    let created: any
    try {
      created = await conn.agent.request('session/new', {
        cwd: ctx.worktree,
        mcpServers: hubMcpServers,
      })
    } catch (mcpErr) {
      if (hubMcpServers.length > 0) {
        created = await conn.agent.request('session/new', {
          cwd: ctx.worktree,
          mcpServers: [],
        })
      } else {
        throw mcpErr
      }
    }
    activeSessionId = created.sessionId

    if (launch.sessionMode) {
      await conn.agent.request('session/set_mode', { sessionId: created.sessionId, modeId: launch.sessionMode })
    }

    // Apply configured model if the ACP agent exposes a model config option.
    if (ctx.model && activeSessionId && Array.isArray(created?.configOptions)) {
      const modelOpt = created.configOptions.find(
        (o: any) => o && (o.category === 'model' || o.id === 'model'),
      )
      if (modelOpt?.id) {
        try {
          await (conn.agent as any).request('session/set_config_option', {
            sessionId: activeSessionId,
            configId: modelOpt.id,
            value: ctx.model,
          })
        } catch { /* ignore unsupported model override */ }
      }
    }
  } catch (err: any) {
    closed = true
    conn.close()
    child.kill('SIGTERM')
    const stderr = stderrChunks.join('').trim().slice(-400)
    throw new Error(`ACP handshake with ${launch.cmd} failed: ${err?.message ?? err}${stderr ? ` (${stderr})` : ''}`)
  }

  async function shutdown(): Promise<void> {
    if (closed) return
    closed = true
    try {
      if (activeSessionId) {
        await conn.agent.notify('session/cancel', { sessionId: activeSessionId }).catch(() => {})
      }
    } catch { /* ignore */ }
    conn.close()
    if (!child.killed) {
      child.kill('SIGTERM')
      setTimeout(() => { if (!child.killed) child.kill('SIGKILL') }, 3000).unref()
    }
    queue.close()
  }

  return {
    events: queue,
    prompt(text: string): Promise<void> {
      if (closed || !activeSessionId) {
        return Promise.reject(new Error('ACP session is closed'))
      }
      const sessionId = activeSessionId
      turnText = ''
      // Run prompt turn asynchronously while events stream through `queue`.
      void conn.agent
        .request('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text }],
        })
        .then((res) => {
          if (!closed) {
            if (!launch.sessionUsage) {
              queue.push({ kind: 'done', summary: `stopReason=${res.stopReason}`, tokens: totalTokens || undefined })
              return
            }
            const total = Number((res as any).usage?.totalTokens ?? 0)
            const turnTokens = Math.max(0, total - sessionTokens)
            sessionTokens = Math.max(sessionTokens, total)
            // Hermes ends such a turn normally and only says so in words; no work was done, so do not check it.
            if (!turnTokens && /^\s*API call failed/.test(turnText)) {
              queue.push({ kind: 'error', error: turnText.trim() })
              return
            }
            queue.push({ kind: 'done', summary: `stopReason=${res.stopReason}`, tokens: turnTokens || undefined })
          }
        })
        .catch((err: any) => {
          if (!closed) {
            queue.push({ kind: 'error', error: err?.message ?? String(err) })
          }
        })
      return Promise.resolve()
    },
    cancel: shutdown,
    close: shutdown,
  }
}

export function createAcpWorker(spec: AcpAgentSpec): WorkerDef {
  const kind = spec.id
  return {
    id: kind,
    label: spec.label,
    where: spec.where,
    defaultModel: spec.defaultModel,
    defaultNote: spec.note,
    enabledDescription: spec.enabledDescription,
    modelDescription: spec.modelDescription,
    defaultEnabled: () => specInstalled(spec),
    installedSync: () => specInstalled(spec),

    async detect(opts: DetectOpts = {}) {
      return cachedDetect(
        kind,
        async () => {
          const bin = specProgram(spec)
          if (!bin) {
            return { installed: false, models: [], note: `${kind} is not installed on this machine.` }
          }
          const ver = spec.probeVersion ? await execQuiet(bin, ['--version']) : undefined
          const version = ver?.ok ? firstLine(ver.stdout || ver.stderr) : undefined
          const models = spec.listModels ? await spec.listModels(bin) : []

          // Some agents speak ACP through a second program; without it the agent cannot be driven.
          const { cmd } = spec.launch('.')
          if (!resolveProgram(cmd)) {
            return {
              installed: false,
              binary: bin,
              version,
              models: [],
              note: spec.missingBridgeNote ?? `${kind} is installed, but ${cmd} is not on PATH.`,
            }
          }
          const preflight = spec.pathway && opts.talentOn !== false ? await pathwayPreflightNote(spec.pathway, opts) : undefined
          return { installed: true, binary: bin, version, models, ...(preflight ? { note: preflight } : {}) }
        },
        { bypassCache: opts.bypassCache },
      )
    },

    async run(ctx: WorkerCtx): Promise<WorkerSession> {
      const raw = spec.launch(ctx.worktree)
      const extraRw = existingPaths(stateDirPaths(spec, homedir(), ctx.dataDir))
      const runner = basename(raw.cmd)
      // Package runners write a cache; when the home's is not writable, give them one in the errand's folder.
      const npmCache = (spec.npmCache || runner === 'npx') && !extraRw.some((p) => p.endsWith('.npm'))

      // Scrubbed env: base vars + XDG dirs (needed for CLI auth/config) + explicit extras.
      const env = scrubEnv({
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        XDG_DATA_HOME: process.env.XDG_DATA_HOME,
        XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
        ...(npmCache ? { npm_config_cache: join(ctx.tmpDir, 'npm-cache') } : {}),
        ...(runner === 'uvx' ? { UV_CACHE_DIR: join(ctx.tmpDir, 'uv-cache'), UV_TOOL_DIR: join(ctx.tmpDir, 'uv-tools') } : {}),
        ...(spec.env ?? {}),
        ...(ctx.env ?? {}),
      })

      return startAcpSession(ctx, { id: kind, cmd: raw.cmd, args: raw.args, env, extraRw })
    },
  }
}
