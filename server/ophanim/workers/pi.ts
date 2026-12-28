// Pi RPC worker adapter pointing at Seraph's OpenAI-compatible endpoint (the local engine).
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { wrap } from '../sandbox.ts'
import { attachWorkerOutput } from '../terminal.ts'
import { cachedDetect, execQuiet, findOnPath, findOnPathSync, firstLine } from './detect.ts'
import { listLocalModels, resolveLocalModel, v1Base } from './local-models.ts'
import { AsyncQueue, scrubEnv, type DetectOpts, type WorkerCtx, type WorkerDef, type WorkerEvent, type WorkerSession } from './types.ts'

function isReasoningModel(modelId: string): boolean {
  return /\b(qwen[34]|deepseek-r1|qwq|o[134]|gpt-oss|reason|think)/i.test(modelId)
}

function writeLocalPiModelsConfig(tmpDir: string, llamaUrl: string, modelId: string, reasoning: boolean, key?: string): string {
  const agentDir = join(tmpDir, 'pi-agent')
  mkdirSync(agentDir, { recursive: true })
  const baseUrl = v1Base(llamaUrl)
  const cfg = {
    providers: {
      'local-llama': {
        name: 'Miracle model source',
        baseUrl,
        api: 'openai-completions',
        apiKey: key || 'local',
        models: [
          {
            id: modelId,
            name: modelId,
            reasoning,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 65536,
            maxTokens: 16384,
          },
        ],
      },
    },
  }
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify(cfg, null, 2), 'utf8')
  return agentDir
}

export const piWorker: WorkerDef = {
  id: 'pi',
  label: 'pi',
  where: 'local',
  defaultModel: '',
  defaultNote: 'Runs on the errands lane’s model from your model source; keeps local loopback network access for a server on this machine.',
  enabledDescription: 'Allow Miracle to run errands locally with pi on this machine’s model. It is the lighter of the two local workers.',
  modelDescription: 'Model ID requested from local llama.cpp. Leave blank to use whichever local model is currently loaded.',
  defaultEnabled: () => true,
  installedSync: () => findOnPathSync('pi') !== null,

  async detect(opts: DetectOpts = {}) {
    return cachedDetect(
      'pi',
      async () => {
        const bin = await findOnPath('pi')
        if (!bin) {
          return { installed: false, models: [], note: 'pi is not installed on this machine.' }
        }
        const ver = await execQuiet(bin, ['--version'])
        const version = ver.ok ? firstLine(ver.stdout || ver.stderr) : undefined
        const models = opts.llamaUrl ? (await listLocalModels(opts.llamaUrl, opts.llamaKey)).map((m) => m.id) : []
        return { installed: true, binary: bin, version, models }
      },
      { bypassCache: opts.bypassCache },
    )
  },

  async run(ctx: WorkerCtx): Promise<WorkerSession> {
    const queue = new AsyncQueue<WorkerEvent>()
    const { id: modelId } = await resolveLocalModel(ctx.llamaUrl, ctx.model, { key: ctx.llamaKey, fallback: ctx.llamaModel })
    const enableReasoning = isReasoningModel(modelId)
    const agentDir = writeLocalPiModelsConfig(ctx.tmpDir, ctx.llamaUrl, modelId, enableReasoning, ctx.llamaKey)

    const env = scrubEnv({
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: '1',
      ...(ctx.env ?? {}),
    })

    const rawArgs = [
      '--mode', 'rpc',
      '--no-session',
      '--no-extensions',
      '--no-prompt-templates',
      '--no-themes',
      '--no-mcp',
      '--provider', 'local-llama',
      '--model', modelId,
      '--thinking', enableReasoning ? 'medium' : 'off',
    ]

    // pi needs loopback network access to talk to local llama.cpp on 127.0.0.1.
    const wrapped = wrap('pi', rawArgs, {
      cwd: ctx.worktree,
      network: true,
      dataDir: ctx.dataDir,
      tmpDir: ctx.tmpDir,
      mode: ctx.sandboxMode,
      hiddenDirs: ctx.hiddenDirs,
    })

    let child: ChildProcess
    try {
      child = spawn(wrapped.cmd, wrapped.args, {
        cwd: ctx.worktree,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err: any) {
      throw new Error(`Failed to spawn pi: ${err?.message ?? err}`)
    }
    attachWorkerOutput(ctx, child)

    let closed = false
    let streaming = false
    let reqSeq = 0
    let totalTokens = 0
    let lineBuf = ''
    const stderrChunks: string[] = []

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 50) stderrChunks.push(chunk.toString('utf8'))
    })

    function handleRecord(rec: any): void {
      if (!rec || typeof rec !== 'object') return
      switch (rec.type) {
        case 'agent_start':
          streaming = true
          break
        case 'message_update': {
          const ev = rec.assistantMessageEvent
          if (ev?.type === 'text_delta' && typeof ev.delta === 'string' && ev.delta) {
            queue.push({ kind: 'text', text: ev.delta })
          }
          break
        }
        case 'message_end': {
          const u = rec.message?.usage
          if (u && typeof u.totalTokens === 'number') totalTokens += u.totalTokens
          else if (u && typeof u.input === 'number') totalTokens += u.input + Number(u.output ?? 0)
          if (rec.message?.stopReason === 'error' && rec.message?.errorMessage) {
            queue.push({ kind: 'error', error: String(rec.message.errorMessage) })
          }
          break
        }
        case 'tool_execution_start': {
          queue.push({
            kind: 'tool',
            id: rec.toolCallId,
            name: rec.toolName ?? 'tool',
            title: rec.toolName ?? 'tool',
            input: rec.args,
            status: 'start',
          })
          break
        }
        case 'tool_execution_end': {
          const outText = Array.isArray(rec.result?.content)
            ? rec.result.content.map((c: any) => c.text ?? '').join('\n')
            : rec.result
          queue.push({
            kind: 'tool',
            id: rec.toolCallId,
            name: rec.toolName ?? 'tool',
            title: rec.toolName ?? 'tool',
            output: outText,
            status: rec.isError ? 'error' : 'done',
          })
          break
        }
        case 'agent_settled': {
          streaming = false
          if (rec.aborted) {
            if (!closed) queue.push({ kind: 'error', error: 'pi run aborted' })
          } else {
            queue.push({ kind: 'done', summary: 'pi run settled', tokens: totalTokens || undefined })
          }
          break
        }
        case 'response': {
          if (rec.success === false && rec.error) {
            queue.push({ kind: 'error', error: `pi RPC ${rec.command ?? ''}: ${rec.error}` })
          }
          break
        }
      }
    }

    // Strict LF framing (do NOT use readline because U+2028/U+2029 are valid inside JSON strings).
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      lineBuf += chunk
      let nl = lineBuf.indexOf('\n')
      while (nl >= 0) {
        let line = lineBuf.slice(0, nl)
        lineBuf = lineBuf.slice(nl + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.trim()) {
          try {
            handleRecord(JSON.parse(line))
          } catch {
            // ignore non-JSON diagnostic noise
          }
        }
        nl = lineBuf.indexOf('\n')
      }
    })

    child.on('error', (err) => {
      if (!closed) queue.push({ kind: 'error', error: `pi process error: ${err.message}` })
    })
    child.on('exit', (code, signal) => {
      if (!closed && code !== 0 && code !== null) {
        const stderr = stderrChunks.join('').trim().slice(-400)
        queue.push({ kind: 'error', error: `pi exited (${code ?? signal})${stderr ? ': ' + stderr : ''}` })
      }
      queue.close()
    })

    function writeCmd(obj: Record<string, unknown>): void {
      if (closed || !child.stdin || child.stdin.destroyed) return
      child.stdin.write(JSON.stringify(obj) + '\n')
    }

    async function shutdown(): Promise<void> {
      if (closed) return
      closed = true
      try { writeCmd({ id: `abort-${++reqSeq}`, type: 'abort' }) } catch { /* ignore */ }
      try { child.stdin?.end() } catch { /* ignore */ }
      if (!child.killed) {
        child.kill('SIGTERM')
        setTimeout(() => { if (!child.killed) child.kill('SIGKILL') }, 3000).unref()
      }
      queue.close()
    }

    return {
      events: queue,
      async prompt(text: string): Promise<void> {
        if (closed) throw new Error('pi session is closed')
        const id = `req-${++reqSeq}`
        if (streaming) {
          writeCmd({ id, type: 'prompt', message: text, streamingBehavior: 'steer' })
        } else {
          streaming = true
          writeCmd({ id, type: 'prompt', message: text })
        }
      },
      cancel: shutdown,
      close: shutdown,
    }
  },
}
