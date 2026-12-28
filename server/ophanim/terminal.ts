// Per-errand raw worker output ring buffer (2 MB on disk) and owner-only interactive shell sessions.
import { spawn, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { streamSSE } from 'hono/streaming'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import type { ErrandRecord, OphanimStore } from './store.ts'
import { findOnPathSync } from './workers/detect.ts'
import { scrubEnv, type WorkerCtx } from './workers/types.ts'

export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
export const DEFAULT_SHELL_IDLE_MS = 30 * 60 * 1000
const DEFAULT_SHELL_IDLE_CHECK_MS = 30_000
const MAX_SHELL_INPUT_BYTES = 64 * 1024
const SHELL_BACKLOG_BYTES = 128 * 1024
const ENDED_STATES = new Set(['done', 'failed', 'stopped'])

export interface OutputChunkEvent {
  text: string
  next: number
}

interface OutputLogState {
  baseOffset: number
  size: number
  listeners: Set<(ev: OutputChunkEvent) => void>
}

const outputStates = new Map<string, OutputLogState>()

function assertSafeErrandId(errandId: string): void {
  if (!errandId || errandId.includes('/') || errandId.includes('\\') || errandId.includes('..')) {
    throw new ToolError('Invalid errand id', 400)
  }
}

export function outputLogPath(dataDir: string, errandId: string): string {
  assertSafeErrandId(errandId)
  return join(resolve(dataDir), 'errands', errandId, 'output.log')
}

function getOutputState(filePath: string, maxBytes = MAX_OUTPUT_BYTES): OutputLogState {
  let state = outputStates.get(filePath)
  if (!state) {
    let size = 0
    if (existsSync(filePath)) {
      try {
        size = statSync(filePath).size
      } catch {
        size = 0
      }
    }
    state = { baseOffset: 0, size, listeners: new Set() }
    if (size > maxBytes) {
      const keep = readTail(filePath, size, maxBytes)
      writeFileSync(filePath, keep)
      state.baseOffset = size - keep.length
      state.size = keep.length
    }
    outputStates.set(filePath, state)
  } else if (state.size === 0 && existsSync(filePath)) {
    try {
      const diskSize = statSync(filePath).size
      if (diskSize > 0) {
        if (diskSize > maxBytes) {
          const keep = readTail(filePath, diskSize, maxBytes)
          writeFileSync(filePath, keep)
          state.baseOffset += diskSize - keep.length
          state.size = keep.length
        } else {
          state.size = diskSize
        }
      }
    } catch { /* ignore */ }
  }
  return state
}

function readRange(filePath: string, offset: number, length: number): Buffer {
  if (length <= 0 || !existsSync(filePath)) return Buffer.alloc(0)
  const buf = Buffer.allocUnsafe(length)
  const fd = openSync(filePath, 'r')
  try {
    const n = readSync(fd, buf, 0, length, offset)
    return n === length ? buf : buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

function readTail(filePath: string, fileSize: number, maxBytes: number): Buffer {
  const start = Math.max(0, fileSize - maxBytes)
  const len = Math.max(0, fileSize - start)
  return readRange(filePath, start, len)
}

/** Append raw worker bytes to the per-errand 2 MB ring buffer on disk and notify SSE subscribers. */
export function appendErrandOutput(
  dataDir: string,
  errandId: string,
  chunk: Buffer | string,
  maxBytes = MAX_OUTPUT_BYTES,
): OutputChunkEvent {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
  const filePath = outputLogPath(dataDir, errandId)
  const state = getOutputState(filePath, maxBytes)
  if (buf.length === 0) {
    return { text: '', next: state.baseOffset + state.size }
  }

  mkdirSync(dirname(filePath), { recursive: true })

  let emittedBuf = buf
  if (state.size + buf.length <= maxBytes) {
    appendFileSync(filePath, buf)
    state.size += buf.length
  } else if (buf.length >= maxBytes) {
    const kept = buf.subarray(buf.length - maxBytes)
    const dropped = state.size + (buf.length - maxBytes)
    writeFileSync(filePath, kept)
    state.baseOffset += dropped
    state.size = kept.length
    emittedBuf = kept
  } else {
    const keepFromOld = maxBytes - buf.length
    const dropFromOld = state.size - keepFromOld
    const tail = keepFromOld > 0 ? readRange(filePath, dropFromOld, keepFromOld) : Buffer.alloc(0)
    const combined = Buffer.concat([tail, buf])
    writeFileSync(filePath, combined)
    state.baseOffset += dropFromOld
    state.size = combined.length
  }

  const ev: OutputChunkEvent = {
    text: emittedBuf.toString('utf8'),
    next: state.baseOffset + state.size,
  }
  for (const fn of state.listeners) {
    try {
      fn(ev)
    } catch { /* never break worker output capture */ }
  }
  return ev
}

/** Single helper for worker adapters' spawn points to capture stdout and stderr into output.log. */
export function attachWorkerOutput(
  ctx: Pick<WorkerCtx, 'dataDir' | 'errandId'>,
  child: ChildProcess,
): void {
  const onData = (chunk: Buffer | string) => {
    try {
      appendErrandOutput(ctx.dataDir, ctx.errandId, chunk)
    } catch { /* never crash worker on log write failure */ }
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)
}

/** Read raw worker output from a cumulative byte offset, returning `{ text, next }`. */
export function readErrandOutput(
  dataDir: string,
  errandId: string,
  from = 0,
  limit?: number,
  maxBytes = MAX_OUTPUT_BYTES,
): OutputChunkEvent {
  const filePath = outputLogPath(dataDir, errandId)
  const state = getOutputState(filePath, maxBytes)
  const total = state.baseOffset + state.size
  const reqFrom = Number.isFinite(from) && from > 0 ? Math.floor(from) : 0
  if (state.size === 0 || reqFrom >= total || !existsSync(filePath)) {
    return { text: '', next: total }
  }

  const effectiveFrom = Math.max(reqFrom, state.baseOffset)
  const fileStart = effectiveFrom - state.baseOffset
  const available = state.size - fileStart
  const toRead = limit !== undefined && Number.isFinite(limit) && limit > 0
    ? Math.min(available, Math.floor(limit))
    : available
  if (toRead <= 0) {
    return { text: '', next: effectiveFrom }
  }

  const slice = readRange(filePath, fileStart, toRead)
  return {
    text: slice.toString('utf8'),
    next: effectiveFrom + slice.length,
  }
}

export function subscribeErrandOutput(
  dataDir: string,
  errandId: string,
  fn: (ev: OutputChunkEvent) => void,
): () => void {
  const filePath = outputLogPath(dataDir, errandId)
  const state = getOutputState(filePath)
  state.listeners.add(fn)
  return () => {
    state.listeners.delete(fn)
  }
}

// ── Shell sessions ───────────────────────────────────────────────────────────

export interface ShellSpec {
  cmd: string
  args: string[]
  pty: boolean
  mode: 'script-bash' | 'bash' | 'powershell' | 'sh' | 'cmd'
}

export function resolveShellCommand(platform: NodeJS.Platform = process.platform): ShellSpec {
  if (platform === 'win32') {
    const ps = findOnPathSync('powershell') ?? findOnPathSync('pwsh')
    if (ps) return { cmd: ps, args: ['-NoLogo'], pty: false, mode: 'powershell' }
    return { cmd: process.env.COMSPEC || 'cmd.exe', args: [], pty: false, mode: 'cmd' }
  }
  const bash = findOnPathSync('bash')
  const script = findOnPathSync('script')
  if (platform === 'linux' && script && bash) {
    return { cmd: script, args: ['-qfc', 'bash -i', '/dev/null'], pty: true, mode: 'script-bash' }
  }
  if (platform === 'darwin' && script && bash) {
    return { cmd: script, args: ['-q', '/dev/null', 'bash', '-i'], pty: true, mode: 'script-bash' }
  }
  if (bash) {
    return { cmd: bash, args: ['-i'], pty: false, mode: 'bash' }
  }
  const sh = findOnPathSync('sh') ?? '/bin/sh'
  return { cmd: sh, args: ['-i'], pty: false, mode: 'sh' }
}

/** Read port allocation env vars if brief s (errand ports) has recorded them on the errand. */
export function extractErrandPortsEnv(rec: ErrandRecord): Record<string, string> {
  const out: Record<string, string> = {}
  const anyRec = rec as any
  const anyErrand = rec.errand as any

  const rawEnv = anyRec.env ?? anyErrand.env
  if (rawEnv && typeof rawEnv === 'object') {
    for (const [k, v] of Object.entries(rawEnv)) {
      if (typeof v === 'string') out[k] = v
    }
  }

  const ports = anyRec.ports ?? anyErrand.ports
  if (typeof ports === 'string') {
    const m = ports.trim().match(/^(\d+)-(\d+)$/)
    if (m) {
      out.PORT = out.PORT ?? m[1]
      out.MIRACLE_PORTS = out.MIRACLE_PORTS ?? `${m[1]}-${m[2]}`
    }
  } else if (Array.isArray(ports) && ports.length > 0) {
    const nums = ports.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    if (nums.length > 0) {
      out.PORT = out.PORT ?? String(nums[0])
      out.MIRACLE_PORTS = out.MIRACLE_PORTS ?? `${nums[0]}-${nums[nums.length - 1]}`
    }
  } else if (ports && typeof ports === 'object') {
    const first = Number(ports.first ?? ports.start ?? ports.from ?? ports.base)
    const last = Number(
      ports.last ?? ports.end ?? ports.to ?? (Number.isFinite(first) && ports.count ? first + Number(ports.count) - 1 : NaN),
    )
    if (Number.isInteger(first) && first > 0) {
      out.PORT = out.PORT ?? String(first)
      if (Number.isInteger(last) && last >= first) {
        out.MIRACLE_PORTS = out.MIRACLE_PORTS ?? `${first}-${last}`
      }
    }
  }

  const singlePort = Number(anyRec.port ?? anyErrand.port)
  if (Number.isInteger(singlePort) && singlePort > 0 && !out.PORT) {
    out.PORT = String(singlePort)
  }

  return out
}

function buildShellEnv(rec: ErrandRecord, worktree: string, cols?: number, rows?: number): Record<string, string> {
  const extras: Record<string, string | undefined> = {
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: process.env.SHELL,
    LC_ALL: process.env.LC_ALL,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    HISTCONTROL: process.env.HISTCONTROL || 'ignorespace',
    MIRACLE_ERRAND: rec.errand.id,
    MIRACLE_PROJECT: rec.errand.project,
    MIRACLE_WORKTREE: worktree,
    ...(cols ? { COLUMNS: String(cols) } : {}),
    ...(rows ? { LINES: String(rows) } : {}),
    ...extractErrandPortsEnv(rec),
  }
  return scrubEnv(extras)
}

interface ShellChunk {
  seq: number
  data: string // base64
  bytes: number
}

interface ShellCloseInfo {
  code: number | null
  signal: NodeJS.Signals | null
  reason: string
}

interface ShellSession {
  id: string
  errandId: string
  project: string
  title: string
  spec: ShellSpec
  child: ChildProcess
  createdAt: number
  lastActivityAt: number
  closed: boolean
  seq: number
  backlog: ShellChunk[]
  backlogBytes: number
  chunkListeners: Set<(chunk: ShellChunk) => void>
  closeListeners: Set<(info: ShellCloseInfo) => void>
  killTimer: NodeJS.Timeout | null
}

export interface TerminalOptions {
  /** Clock function in ms (defaults to Date.now). */
  nowMs?: () => number
  /** Idle close threshold in ms (defaults to 30 minutes). */
  shellIdleMs?: number
  /** Sweep interval in ms (defaults to 30 seconds). */
  shellIdleCheckMs?: number
  /** Override shell command resolution (for tests). */
  resolveShell?: () => ShellSpec
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.killed || child.exitCode !== null) return
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal)
      return
    } catch { /* fall back to direct kill */ }
  }
  try {
    child.kill(signal)
  } catch { /* ignore */ }
}

function parseDimension(val: unknown): number | undefined {
  if (val === undefined || val === null) return undefined
  const n = Number(val)
  if (!Number.isFinite(n) || n < 1 || n > 500) return undefined
  return Math.floor(n)
}

export function createTerminalManager(core: Core, store: OphanimStore, opts: TerminalOptions = {}) {
  const nowMs = opts.nowMs ?? (() => Date.now())
  const shellIdleMs = opts.shellIdleMs ?? DEFAULT_SHELL_IDLE_MS
  const shellIdleCheckMs = opts.shellIdleCheckMs ?? DEFAULT_SHELL_IDLE_CHECK_MS
  const resolveShell = opts.resolveShell ?? (() => resolveShellCommand())

  const byErrand = new Map<string, ShellSession>()
  const openStreamClosers = new Set<() => void>()
  let disposed = false

  function finalizeClose(
    session: ShellSession,
    reason: string,
    actor?: Actor,
    code: number | null = null,
    signal: NodeJS.Signals | null = null,
  ): void {
    if (session.closed) return
    session.closed = true
    if (byErrand.get(session.errandId) === session) {
      byErrand.delete(session.errandId)
    }
    if (session.killTimer) {
      clearTimeout(session.killTimer)
      session.killTimer = null
    }

    killProcessGroup(session.child, 'SIGTERM')
    if (session.child.exitCode === null && !session.child.killed) {
      session.killTimer = setTimeout(() => {
        session.killTimer = null
        killProcessGroup(session.child, 'SIGKILL')
      }, 2000)
      session.killTimer.unref()
    }

    const info: ShellCloseInfo = { code, signal, reason }
    for (const fn of session.closeListeners) {
      try { fn(info) } catch { /* ignore */ }
    }
    session.closeListeners.clear()
    session.chunkListeners.clear()

    try {
      core.scroll.append({
        type: 'errand.shell.closed',
        actor: actor ?? { kind: 'system', id: 'ophanim' },
        project: session.project,
        errand: session.errandId,
        summary: `Closed shell on errand "${session.title}" (${reason})`,
        data: { session: session.id, reason, code, signal },
      })
    } catch { /* ignore if db closed during teardown */ }
  }

  function requireErrand(errandId: string): ErrandRecord {
    const rec = store.getRecord(errandId)
    if (!rec) throw new ToolError(`Errand ${errandId} not found`, 404)
    return rec
  }

  function requireSession(errandId: string, sessionId: string): ShellSession {
    requireErrand(errandId)
    const s = byErrand.get(errandId)
    if (!s || s.id !== sessionId || s.closed) {
      throw new ToolError(`Shell session ${sessionId} not found`, 404)
    }
    return s
  }

  function openShell(
    errandId: string,
    actor: Actor,
    size?: { cols?: number; rows?: number },
  ): { session: string } {
    const rec = requireErrand(errandId)
    if (ENDED_STATES.has(rec.errand.state)) {
      throw new ToolError(`Cannot open a shell on an ended errand (${rec.errand.state}).`, 409)
    }
    const worktree = rec.errand.worktree
    if (!worktree || !existsSync(worktree)) {
      throw new ToolError('Errand does not have an active worktree yet.', 409)
    }
    const existing = byErrand.get(errandId)
    if (existing && !existing.closed) {
      throw new ToolError('A shell session is already open for this errand.', 409)
    }

    const cols = parseDimension(size?.cols)
    const rows = parseDimension(size?.rows)
    const spec = resolveShell()
    const env = buildShellEnv(rec, worktree, cols, rows)

    let child: ChildProcess
    try {
      child = spawn(spec.cmd, spec.args, {
        cwd: worktree,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    } catch (err: any) {
      throw new ToolError(`Failed to open shell: ${err?.message ?? err}`, 500)
    }

    const now = nowMs()
    const session: ShellSession = {
      id: core.uid('sh'),
      errandId,
      project: rec.errand.project,
      title: rec.errand.title,
      spec,
      child,
      createdAt: now,
      lastActivityAt: now,
      closed: false,
      seq: 0,
      backlog: [],
      backlogBytes: 0,
      chunkListeners: new Set(),
      closeListeners: new Set(),
      killTimer: null,
    }
    byErrand.set(errandId, session)

    const pushChunk = (raw: Buffer | string) => {
      if (session.closed) return
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
      if (buf.length === 0) return
      const chunk: ShellChunk = {
        seq: ++session.seq,
        data: buf.toString('base64'),
        bytes: buf.length,
      }
      session.backlog.push(chunk)
      session.backlogBytes += buf.length
      while (session.backlogBytes > SHELL_BACKLOG_BYTES && session.backlog.length > 1) {
        const dropped = session.backlog.shift()!
        session.backlogBytes -= dropped.bytes
      }
      for (const fn of session.chunkListeners) {
        try { fn(chunk) } catch { /* ignore */ }
      }
    }

    child.stdout?.on('data', pushChunk)
    child.stderr?.on('data', pushChunk)
    child.on('error', () => {
      finalizeClose(session, 'error')
    })
    child.on('close', (code, signal) => {
      if (session.killTimer) {
        clearTimeout(session.killTimer)
        session.killTimer = null
      }
      finalizeClose(session, 'exited', undefined, code, signal)
    })

    if (spec.pty && cols && rows && child.stdin && !child.stdin.destroyed) {
      try {
        child.stdin.write(` stty rows ${rows} cols ${cols} 2>/dev/null\n`)
      } catch { /* best effort */ }
    }

    core.scroll.append({
      type: 'errand.shell.opened',
      actor,
      project: rec.errand.project,
      errand: errandId,
      summary: `Opened shell on errand "${rec.errand.title}"`,
      data: { session: session.id, mode: spec.mode, pty: spec.pty },
    })

    return { session: session.id }
  }

  function writeShellInput(errandId: string, sessionId: string, data: unknown): void {
    if (typeof data !== 'string') {
      throw new ToolError('data string is required', 400)
    }
    if (Buffer.byteLength(data, 'utf8') > MAX_SHELL_INPUT_BYTES) {
      throw new ToolError(`Input exceeds ${MAX_SHELL_INPUT_BYTES} bytes.`, 413)
    }
    const session = requireSession(errandId, sessionId)
    if (!session.child.stdin || session.child.stdin.destroyed || !session.child.stdin.writable) {
      throw new ToolError('Shell input stream is closed.', 409)
    }
    session.lastActivityAt = nowMs()
    session.child.stdin.write(data, 'utf8')
  }

  function resizeShell(errandId: string, sessionId: string, colsRaw: unknown, rowsRaw: unknown): { ok: true; applied: boolean } {
    const cols = parseDimension(colsRaw)
    const rows = parseDimension(rowsRaw)
    if (!cols || !rows) {
      throw new ToolError('cols and rows must be integers between 1 and 500.', 400)
    }
    const session = requireSession(errandId, sessionId)
    session.lastActivityAt = nowMs()
    if (!session.spec.pty || !session.child.stdin || session.child.stdin.destroyed || !session.child.stdin.writable) {
      return { ok: true, applied: false }
    }
    try {
      session.child.stdin.write(` stty rows ${rows} cols ${cols} 2>/dev/null\n`)
      return { ok: true, applied: true }
    } catch {
      return { ok: true, applied: false }
    }
  }

  function closeShell(errandId: string, sessionId: string, actor?: Actor, reason = 'closed'): void {
    const session = requireSession(errandId, sessionId)
    finalizeClose(session, reason, actor)
  }

  function closeErrandShell(errandId: string, reason = 'errand_ended', actor?: Actor): void {
    const session = byErrand.get(errandId)
    if (session && !session.closed) {
      finalizeClose(session, reason, actor)
    }
  }

  function sweepIdle(): number {
    const t = nowMs()
    let closedCount = 0
    for (const session of [...byErrand.values()]) {
      if (!session.closed && t - session.lastActivityAt >= shellIdleMs) {
        finalizeClose(session, 'idle')
        closedCount++
      }
    }
    return closedCount
  }

  const idleTimer = setInterval(() => {
    if (!disposed) sweepIdle()
  }, Math.max(10, shellIdleCheckMs))
  idleTimer.unref()

  async function dispose(): Promise<void> {
    disposed = true
    clearInterval(idleTimer)
    for (const close of [...openStreamClosers]) {
      try { close() } catch { /* ignore */ }
    }
    openStreamClosers.clear()
    for (const session of [...byErrand.values()]) {
      finalizeClose(session, 'shutdown')
    }
  }

  function mountRoutes(): void {
    // Raw worker output: paginated read
    core.app.get('/api/errands/:id/output', (c) => {
      const id = c.req.param('id')
      requireErrand(id)
      const fromRaw = c.req.query('from')
      const limitRaw = c.req.query('limit')
      const from = fromRaw !== undefined && fromRaw !== '' ? Number(fromRaw) : 0
      const limit = limitRaw !== undefined && limitRaw !== '' ? Number(limitRaw) : undefined
      return c.json(readErrandOutput(core.config.dataDir, id, from, limit))
    })

    // Raw worker output: SSE stream of new chunks (pattern from server/epiphany)
    core.app.get('/api/errands/:id/output/stream', (c) => {
      const id = c.req.param('id')
      requireErrand(id)
      const fromRaw = c.req.query('from')
      const hasFrom = fromRaw !== undefined && fromRaw !== ''
      const requestedFrom = hasFrom ? Number(fromRaw) : undefined

      return streamSSE(c, async (stream) => {
        let open = true
        let sentOffset = 0

        const pending: OutputChunkEvent[] = []
        let ready = false

        const sendChunk = (ev: OutputChunkEvent) => {
          if (!open || ev.next <= sentOffset || !ev.text) return
          sentOffset = ev.next
          void stream.writeSSE({
            id: String(ev.next),
            event: 'chunk',
            data: JSON.stringify(ev),
          })
        }

        const off = subscribeErrandOutput(core.config.dataDir, id, (ev) => {
          if (!open) return
          if (!ready) {
            pending.push(ev)
            return
          }
          sendChunk(ev)
        })

        const initial = readErrandOutput(
          core.config.dataDir,
          id,
          requestedFrom !== undefined && Number.isFinite(requestedFrom) ? requestedFrom : Number.MAX_SAFE_INTEGER,
        )
        sentOffset = initial.next

        await stream.writeSSE({
          event: 'hello',
          data: JSON.stringify({ errand: id, next: initial.next }),
        })

        if (hasFrom && initial.text) {
          await stream.writeSSE({
            id: String(initial.next),
            event: 'chunk',
            data: JSON.stringify(initial),
          })
        }

        ready = true
        for (const ev of pending) sendChunk(ev)
        pending.length = 0

        await new Promise<void>((resolveStream) => {
          const ping = setInterval(() => {
            if (!open) return
            void stream.writeSSE({ event: 'ping', data: '{}' })
          }, 20_000)

          const done = () => {
            if (!open) return
            open = false
            clearInterval(ping)
            off()
            openStreamClosers.delete(done)
            resolveStream()
          }
          openStreamClosers.add(done)
          stream.onAbort(done)
          if (disposed) done()
        })
      })
    })

    // Shell: open (owner only)
    core.app.post('/api/errands/:id/shell', requireYou, async (c) => {
      // Owners only reach here, so hand back an open session: another tab, or a browser that lost it, can rejoin.
      const open = byErrand.get(c.req.param('id'))
      if (open && !open.closed) {
        return c.json({ error: 'A shell session is already open for this errand.', session: open.id }, 409)
      }
      const body = await c.req.json().catch(() => ({}))
      const res = openShell(c.req.param('id'), c.get('actor'), {
        cols: body?.cols,
        rows: body?.rows,
      })
      return c.json(res, 201)
    })

    // Shell: write keystrokes (owner only, never logged)
    core.app.post('/api/errands/:id/shell/:session/input', requireYou, async (c) => {
      const body = await c.req.json().catch(() => null)
      if (!body || typeof body !== 'object') throw new ToolError('JSON body required', 400)
      writeShellInput(c.req.param('id'), c.req.param('session'), (body as any).data)
      return c.json({ ok: true })
    })

    // Shell: SSE stream of base64 output chunks (owner only)
    core.app.get('/api/errands/:id/shell/:session/stream', requireYou, (c) => {
      const id = c.req.param('id')
      const sessionId = c.req.param('session')
      const session = requireSession(id, sessionId)
      const fromRaw = c.req.query('from')
      const fromSeq = fromRaw !== undefined && fromRaw !== '' && Number.isFinite(Number(fromRaw))
        ? Math.floor(Number(fromRaw))
        : 0

      return streamSSE(c, async (stream) => {
        let open = true
        let lastSeq = fromSeq
        let ready = false
        const pending: ShellChunk[] = []

        const emitChunk = (chunk: ShellChunk) => {
          if (!open || chunk.seq <= lastSeq) return
          lastSeq = chunk.seq
          void stream.writeSSE({
            id: String(chunk.seq),
            event: 'chunk',
            data: JSON.stringify({ data: chunk.data, seq: chunk.seq }),
          })
        }

        const onChunk = (chunk: ShellChunk) => {
          if (!open) return
          if (!ready) {
            pending.push(chunk)
            return
          }
          emitChunk(chunk)
        }
        session.chunkListeners.add(onChunk)

        await stream.writeSSE({
          event: 'hello',
          data: JSON.stringify({
            session: session.id,
            errand: id,
            pty: session.spec.pty,
            mode: session.spec.mode,
          }),
        })

        for (const item of session.backlog) {
          if (item.seq > lastSeq) emitChunk(item)
        }
        ready = true
        for (const item of pending) emitChunk(item)
        pending.length = 0

        await new Promise<void>((resolveStream) => {
          const ping = setInterval(() => {
            if (!open) return
            void stream.writeSSE({ event: 'ping', data: '{}' })
          }, 20_000)

          const done = () => {
            if (!open) return
            open = false
            clearInterval(ping)
            session.chunkListeners.delete(onChunk)
            session.closeListeners.delete(onClose)
            openStreamClosers.delete(done)
            resolveStream()
          }

          const onClose = (info: ShellCloseInfo) => {
            if (!open) return
            void stream.writeSSE({
              event: 'exit',
              data: JSON.stringify(info),
            }).finally(done)
          }

          session.closeListeners.add(onClose)
          openStreamClosers.add(done)
          stream.onAbort(done)
          if (session.closed || disposed) done()
        })
      })
    })

    // Shell: best-effort resize via stty (owner only)
    core.app.post('/api/errands/:id/shell/:session/resize', requireYou, async (c) => {
      const body = await c.req.json().catch(() => null)
      if (!body || typeof body !== 'object') throw new ToolError('JSON body required', 400)
      return c.json(resizeShell(c.req.param('id'), c.req.param('session'), (body as any).cols, (body as any).rows))
    })

    // Shell: close (owner only)
    core.app.delete('/api/errands/:id/shell/:session', requireYou, (c) => {
      closeShell(c.req.param('id'), c.req.param('session'), c.get('actor'), 'closed')
      return c.json({ ok: true })
    })
  }

  return {
    openShell,
    writeShellInput,
    resizeShell,
    closeShell,
    closeErrandShell,
    sweepIdle,
    hasActiveShell: (errandId: string) => {
      const s = byErrand.get(errandId)
      return Boolean(s && !s.closed)
    },
    mountRoutes,
    dispose,
  }
}

export type TerminalManager = ReturnType<typeof createTerminalManager>
