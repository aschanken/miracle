// Headless Chromium-family render check over the Chrome DevTools Protocol (CDP),
// using Node's built-in WebSocket with zero external dependencies.
import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const
export const DEFAULT_TIMEOUT_MS = 20_000
export const DEFAULT_SETTLE_MS = 800
export const DEFAULT_LOAD_TIMEOUT_MS = 5_000

const CANDIDATE_NAMES = [
  'chromium',
  'chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  'msedge',
]

const WINDOWS_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

const MACOS_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
]

export interface RenderStats {
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  textLength: number
  elements: number
  mediaCount: number
  failedRequests: number
  exceptions: number
  consoleErrors: number
}

export interface DomMetrics {
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  textLength: number
  elements: number
  mediaCount: number
}

export interface CdpEvent {
  method: string
  params?: Record<string, any>
}

export interface RenderCheckResult {
  ok: boolean
  problems: string[]
  stats: RenderStats
  screenshot?: Buffer
  engine: string
  /** set when no verdict was reached (engine 'none'): why the check did not run */
  skipped?: string
}

export interface CheckRenderOpts {
  /** Override browser binary path/command (from setting epiphany.browser). */
  browser?: string
  /** Hard timeout in ms for the whole check (default 20 000). */
  timeoutMs?: number
  /** Wait after load event before measuring and capturing (default 800). */
  settleMs?: number
  /** Max wait for Page.loadEventFired before proceeding (default 5 000). */
  loadTimeoutMs?: number
  /** Viewport dimensions (default 1280x800). */
  viewport?: { width: number; height: number }
  /** Connect directly to an existing DevTools page WebSocket URL (used in tests). */
  wsUrl?: string
  /** Engine label when connecting via wsUrl directly. */
  engine?: string
  /** Send Browser.close on teardown (enabled when checkRender spawns a real browser). */
  closeBrowser?: boolean
}

export function emptyStats(viewport: { width: number; height: number } = DEFAULT_VIEWPORT): RenderStats {
  return {
    width: 0,
    height: 0,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    textLength: 0,
    elements: 0,
    mediaCount: 0,
    failedRequests: 0,
    exceptions: 0,
    consoleErrors: 0,
  }
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!existsSync(filePath)) return false
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (platform !== 'win32') accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveOnPath(
  cmd: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const trimmed = cmd.trim()
  if (!trimmed) return undefined
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return isExecutableFile(trimmed, platform) ? trimmed : undefined
  }
  const pathEnv = env.PATH ?? env.Path ?? ''
  const dirs = pathEnv.split(delimiter).filter(Boolean)
  const exts = platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']

  for (const dir of dirs) {
    if (platform === 'win32') {
      const direct = join(dir, trimmed)
      if (isExecutableFile(direct, platform)) return direct
      for (const ext of exts) {
        const candidate = join(dir, `${trimmed}${ext.toLowerCase()}`)
        if (isExecutableFile(candidate, platform)) return candidate
      }
    } else {
      const candidate = join(dir, trimmed)
      if (isExecutableFile(candidate, platform)) return candidate
    }
  }
  return undefined
}

/** Locate a Chromium-family browser binary from setting or system defaults. */
export function findBrowser(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const explicit = configured?.trim()
  if (explicit) {
    return resolveOnPath(explicit, env, platform)
  }

  for (const name of CANDIDATE_NAMES) {
    const found = resolveOnPath(name, env, platform)
    if (found) return found
  }

  const extraPaths: string[] = []
  if (platform === 'win32') {
    extraPaths.push(...WINDOWS_PATHS)
    if (env.LOCALAPPDATA) {
      extraPaths.push(
        join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(env.LOCALAPPDATA, 'Chromium', 'Application', 'chrome.exe'),
      )
    }
  } else if (platform === 'darwin') {
    extraPaths.push(...MACOS_PATHS)
  }

  for (const p of extraPaths) {
    if (isExecutableFile(p, platform)) return p
  }
  return undefined
}

function clip(text: string, max = 240): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

function formatConsoleArgs(args: unknown): string {
  if (!Array.isArray(args)) return ''
  return args
    .map((a: any) => {
      if (a && typeof a === 'object') {
        if (typeof a.value === 'string') return a.value
        if (a.value !== undefined) return String(a.value)
        if (typeof a.description === 'string') return a.description
        if (typeof a.type === 'string') return a.type
      }
      return String(a ?? '')
    })
    .filter(Boolean)
    .join(' ')
}

/** Pure verdict evaluator from collected CDP events and DOM measurements. */
export function evaluateRender(
  events: CdpEvent[],
  metrics: Partial<DomMetrics>,
  viewport: { width: number; height: number } = DEFAULT_VIEWPORT,
): { ok: boolean; problems: string[]; stats: RenderStats } {
  const stats: RenderStats = {
    width: Math.max(0, Number(metrics.width) || 0),
    height: Math.max(0, Number(metrics.height) || 0),
    viewportWidth: Math.max(0, Number(metrics.viewportWidth) || viewport.width),
    viewportHeight: Math.max(0, Number(metrics.viewportHeight) || viewport.height),
    textLength: Math.max(0, Number(metrics.textLength) || 0),
    elements: Math.max(0, Number(metrics.elements) || 0),
    mediaCount: Math.max(0, Number(metrics.mediaCount) || 0),
    failedRequests: 0,
    exceptions: 0,
    consoleErrors: 0,
  }

  const rawProblems: string[] = []

  for (const ev of events) {
    const p = ev.params ?? {}
    switch (ev.method) {
      case 'Network.loadingFailed': {
        if (!p.canceled) {
          stats.failedRequests++
        }
        break
      }
      case 'Runtime.exceptionThrown': {
        stats.exceptions++
        const details = p.exceptionDetails ?? {}
        const desc = typeof details.exception?.description === 'string'
          ? details.exception.description.split('\n')[0].trim()
          : typeof details.exception?.value === 'string'
            ? details.exception.value
            : ''
        const msg = desc || (typeof details.text === 'string' ? details.text : 'Uncaught exception')
        const loc = typeof details.lineNumber === 'number' ? ` (line ${details.lineNumber + 1})` : ''
        rawProblems.push(clip(`Uncaught exception: ${msg}${loc}`))
        break
      }
      case 'Log.entryAdded': {
        const entry = p.entry
        if (entry && entry.level === 'error') {
          stats.consoleErrors++
          const base = typeof entry.text === 'string' && entry.text.trim()
            ? entry.text.trim()
            : 'Error logged'
          const url = typeof entry.url === 'string' && entry.url && !base.includes(entry.url)
            ? ` (${entry.url})`
            : ''
          rawProblems.push(clip(`Console error: ${base}${url}`))
        }
        break
      }
      case 'Runtime.consoleAPICalled': {
        if (p.type === 'error') {
          stats.consoleErrors++
          const text = formatConsoleArgs(p.args) || 'console.error()'
          rawProblems.push(clip(`Console error: ${text}`))
        }
        break
      }
      default:
        break
    }
  }

  // Blank means nothing to see at all. A short page ("Hello World") is a page: calling it blank made a
  // coordinator rewrite one that was fine.
  if (stats.textLength < 3 && stats.mediaCount === 0) {
    rawProblems.push(
      `Page looks blank (${stats.textLength} characters of visible text and no canvas, svg, or img)`,
    )
  }

  if (stats.viewportWidth > 0 && stats.width > stats.viewportWidth * 1.4) {
    const pct = Math.round(((stats.width - stats.viewportWidth) / stats.viewportWidth) * 100)
    rawProblems.push(
      `Page overflows viewport horizontally (${stats.width}px wide in a ${stats.viewportWidth}px viewport, +${pct}%)`,
    )
  }

  const seen = new Set<string>()
  const problems: string[] = []
  for (const item of rawProblems) {
    if (!seen.has(item)) {
      seen.add(item)
      problems.push(item)
      if (problems.length >= 20) break
    }
  }

  return { ok: problems.length === 0, problems, stats }
}

class CdpClient {
  private ws: WebSocket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private listeners = new Set<(ev: CdpEvent) => void>()
  private closed = false

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (msgEv) => {
      let data: any
      try {
        data = JSON.parse(typeof msgEv.data === 'string' ? msgEv.data : String(msgEv.data))
      } catch {
        return
      }
      if (typeof data.id === 'number') {
        const p = this.pending.get(data.id)
        if (!p) return
        this.pending.delete(data.id)
        if (data.error) {
          p.reject(new Error(String(data.error.message ?? JSON.stringify(data.error))))
        } else {
          p.resolve(data.result ?? {})
        }
      } else if (typeof data.method === 'string') {
        const ev: CdpEvent = { method: data.method, params: data.params }
        for (const fn of this.listeners) {
          try { fn(ev) } catch { /* listener never breaks transport */ }
        }
      }
    })
    const onEnd = (reason: string) => {
      if (this.closed) return
      this.closed = true
      const err = new Error(reason)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
    ws.addEventListener('close', () => onEnd('DevTools WebSocket closed'))
    ws.addEventListener('error', () => onEnd('DevTools WebSocket error'))
  }

  static connect(url: string, deadline: number): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const remaining = Math.max(100, deadline - Date.now())
      const ws = new WebSocket(url)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { ws.close() } catch { /* ignore */ }
        reject(new Error('Timed out connecting to DevTools WebSocket'))
      }, remaining)
      timer.unref()

      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(new CdpClient(ws))
      })
      ws.addEventListener('error', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`Failed to connect to DevTools WebSocket: ${url}`))
      })
    })
  }

  onEvent(fn: (ev: CdpEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  send(method: string, params: Record<string, unknown> = {}, deadline?: number): Promise<any> {
    if (this.closed) return Promise.reject(new Error(`CDP closed before ${method}`))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      if (deadline !== undefined) {
        const ms = Math.max(50, deadline - Date.now())
        timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`CDP call timed out: ${method}`))
        }, ms)
        timer.unref()
      }
      this.pending.set(id, {
        resolve: (v) => { if (timer) clearTimeout(timer); resolve(v) },
        reject: (e) => { if (timer) clearTimeout(timer); reject(e) },
      })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (err: any) {
        if (timer) clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  close(): void {
    this.closed = true
    try { this.ws.close() } catch { /* ignore */ }
  }
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    // Not unref'd: something awaits this, and with nothing else alive the wait would never come back.
    setTimeout(resolve, ms)
  })
}

const METRICS_EXPRESSION = `(() => {
  const doc = document.documentElement;
  const body = document.body;
  const text = (body && typeof body.innerText === 'string' ? body.innerText : '').trim();
  return {
    width: Math.max(doc ? doc.scrollWidth : 0, body ? body.scrollWidth : 0),
    height: Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0),
    viewportWidth: window.innerWidth || 1280,
    viewportHeight: window.innerHeight || 800,
    textLength: text.length,
    elements: document.querySelectorAll('*').length,
    mediaCount: document.querySelectorAll('canvas, svg, img').length,
  };
})()`

type PageTarget =
  | { kind: 'html'; html: string }
  | { kind: 'url'; url: string }

function normalizeLoopbackUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    if (u.hostname === 'localhost') {
      u.hostname = '127.0.0.1'
      return u.toString()
    }
  } catch {
    // Let CDP report invalid URL cleanly.
  }
  return rawUrl
}

async function inspectCdpTarget(
  wsUrl: string,
  target: PageTarget,
  opts: CheckRenderOpts = {},
): Promise<RenderCheckResult> {
  const viewport = opts.viewport ?? DEFAULT_VIEWPORT
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS
  const loadTimeoutMs = opts.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS
  const engine = opts.engine ?? 'cdp'
  const deadline = Date.now() + timeoutMs

  const client = await CdpClient.connect(wsUrl, deadline)
  const events: CdpEvent[] = []
  let loaded = false
  let resolveLoad: (() => void) | null = null
  const loadPromise = new Promise<void>((resolve) => { resolveLoad = resolve })

  const unsub = client.onEvent((ev) => {
    events.push(ev)
    if (ev.method === 'Page.loadEventFired') {
      loaded = true
      resolveLoad?.()
    }
  })

  try {
    await client.send('Page.enable', {}, deadline)
    await client.send('Runtime.enable', {}, deadline)
    await client.send('Log.enable', {}, deadline)
    await client.send('Network.enable', {}, deadline)
    await client.send(
      'Emulation.setDeviceMetricsOverride',
      { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false },
      deadline,
    )

    if (target.kind === 'html') {
      const tree = await client.send('Page.getFrameTree', {}, deadline)
      const frameId: string | undefined = tree?.frameTree?.frame?.id
      if (!frameId) throw new Error('DevTools did not return a main frame id')
      await client.send('Page.setDocumentContent', { frameId, html: target.html }, deadline)
    } else {
      const navRes = await client.send('Page.navigate', { url: target.url }, deadline)
      if (navRes?.errorText) {
        throw new Error(`Navigation failed: ${navRes.errorText}`)
      }
    }

    if (!loaded) {
      const waitLoad = Math.max(0, Math.min(loadTimeoutMs, deadline - Date.now()))
      if (waitLoad > 0) {
        await Promise.race([loadPromise, delay(waitLoad)])
      }
    }

    const waitSettle = Math.max(0, Math.min(settleMs, deadline - Date.now()))
    if (waitSettle > 0) await delay(waitSettle)

    const evalRes = await client.send(
      'Runtime.evaluate',
      { expression: METRICS_EXPRESSION, returnByValue: true },
      deadline,
    )
    let rawMetrics = evalRes?.result?.value
    if (typeof rawMetrics === 'string') {
      try { rawMetrics = JSON.parse(rawMetrics) } catch { rawMetrics = {} }
    }
    const metrics: Partial<DomMetrics> = rawMetrics && typeof rawMetrics === 'object' ? rawMetrics : {}

    const shotRes = await client.send('Page.captureScreenshot', { format: 'png' }, deadline)
    const screenshot = typeof shotRes?.data === 'string' && shotRes.data.length > 0
      ? Buffer.from(shotRes.data, 'base64')
      : undefined

    const verdict = evaluateRender(events, metrics, viewport)
    return {
      ok: verdict.ok,
      problems: verdict.problems,
      stats: verdict.stats,
      ...(screenshot ? { screenshot } : {}),
      engine,
    }
  } finally {
    unsub()
    if (opts.closeBrowser) {
      await client.send('Browser.close', {}, Date.now() + 1000).catch(() => {})
    }
    client.close()
  }
}

/** Drive a DevTools page target WebSocket to load HTML, collect events/metrics, and capture a PNG. */
export function inspectCdpPage(
  wsUrl: string,
  html: string,
  opts: CheckRenderOpts = {},
): Promise<RenderCheckResult> {
  return inspectCdpTarget(wsUrl, { kind: 'html', html }, opts)
}

/** Drive a DevTools page target WebSocket to navigate to a URL, collect events/metrics, and capture a PNG. */
export function inspectCdpUrl(
  wsUrl: string,
  url: string,
  opts: CheckRenderOpts = {},
): Promise<RenderCheckResult> {
  return inspectCdpTarget(wsUrl, { kind: 'url', url: normalizeLoopbackUrl(url) }, opts)
}

async function waitForDevToolsEndpoint(proc: ChildProcess, deadline: number): Promise<{ host: string; port: number }> {
  return new Promise((resolve, reject) => {
    let stderrBuf = ''
    let done = false
    const remaining = Math.max(100, deadline - Date.now())
    const timer = setTimeout(() => {
      if (done) return
      done = true
      reject(new Error('Timed out waiting for browser DevTools port'))
    }, remaining)
    timer.unref()

    const fail = (err: Error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(err)
    }

    proc.stderr?.on('data', (chunk) => {
      if (done) return
      stderrBuf += chunk.toString('utf8')
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) {
        try {
          const u = new URL(m[1])
          const port = Number(u.port)
          if (port > 0) {
            done = true
            clearTimeout(timer)
            resolve({ host: u.hostname, port })
          }
        } catch {
          // Wait for complete line.
        }
      }
    })
    proc.once('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
    proc.once('exit', (code, sig) => {
      fail(new Error(`Browser exited before opening DevTools (code=${code}, signal=${sig}): ${clip(stderrBuf, 200)}`))
    })
  })
}

async function findPageWsUrl(host: string, port: number, deadline: number): Promise<string> {
  const baseHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  let tries = 0
  while (Date.now() < deadline) {
    tries++
    try {
      const res = await fetch(`http://${baseHost}:${port}/json/list`, {
        signal: AbortSignal.timeout(Math.max(200, Math.min(2000, deadline - Date.now()))),
      })
      if (res.ok) {
        const list = (await res.json()) as any[]
        const page = Array.isArray(list)
          ? list.find((t) => t?.type === 'page' && typeof t?.webSocketDebuggerUrl === 'string')
          : undefined
        if (page) return page.webSocketDebuggerUrl
      }
      if (tries >= 3) {
        const created = await fetch(`http://${baseHost}:${port}/json/new?about:blank`, {
          method: 'PUT',
          signal: AbortSignal.timeout(Math.max(200, Math.min(2000, deadline - Date.now()))),
        })
        if (created.ok) {
          const target = (await created.json()) as any
          if (typeof target?.webSocketDebuggerUrl === 'string') return target.webSocketDebuggerUrl
        }
      }
    } catch {
      // DevTools HTTP endpoint may still be starting up.
    }
    await delay(50)
  }
  throw new Error('Timed out waiting for a DevTools page target')
}

function safeKill(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  try {
    proc.kill(signal)
  } catch {
    // Snap-confined Chromium on Linux can return EACCES on kill after Browser.close; ignore.
  }
}

async function cleanupProcessAndDir(proc: ChildProcess | null, userDataDir: string): Promise<void> {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((resolve) => {
      proc.once('exit', () => resolve())
    })
    safeKill(proc, 'SIGTERM')
    await Promise.race([exited, delay(500)])
    if (proc.exitCode === null && proc.signalCode === null) {
      safeKill(proc, 'SIGKILL')
      await Promise.race([exited, delay(500)])
    }
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      rmSync(userDataDir, { recursive: true, force: true })
      return
    } catch {
      await delay(100)
    }
  }
}

// Serialize checks so only one headless browser process runs at a time.
let queueTail: Promise<unknown> = Promise.resolve()
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = queueTail.then(fn, fn)
  queueTail = next.then(() => undefined, () => undefined)
  return next
}

function runInBrowser(target: PageTarget, opts: CheckRenderOpts = {}): Promise<RenderCheckResult> {
  return serialize(async () => {
    const viewport = opts.viewport ?? DEFAULT_VIEWPORT
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS

    if (opts.wsUrl) {
      try {
        return await inspectCdpTarget(opts.wsUrl, target, opts)
      } catch (err: any) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          problems: [clip(`Render check failed: ${msg}`)],
          stats: emptyStats(viewport),
          engine: opts.engine ?? 'cdp',
        }
      }
    }

    const browserPath = findBrowser(opts.browser)
    if (!browserPath) {
      return {
        ok: true,
        problems: [],
        stats: emptyStats(viewport),
        engine: 'none',
      }
    }

    const engine = basename(browserPath)
    const deadline = Date.now() + timeoutMs

    // Two different failures must not be confused. A browser that cannot start says nothing about the page:
    // reporting it as a broken page made a coordinator rewrite a good page three times (2026-12-16). So a
    // launch failure is retried once without Chromium's own sandbox (Ubuntu's AppArmor refuses it to browsers
    // outside /usr or snap: "No usable sandbox!"), and if that fails too the check is skipped, never failed.
    // Without its sandbox the browser still has no network (every host maps to NOTFOUND) and a throwaway profile.
    let lastLaunchError = ''
    for (const noSandbox of [false, true]) {
      const userDataDir = mkdtempSync(join(tmpdir(), 'miracle-render-'))
      let proc: ChildProcess | null = null
      let pageWsUrl: string
      try {
        try {
          proc = spawn(
            browserPath,
            [
              '--headless=new',
              '--remote-debugging-port=0',
              `--user-data-dir=${userDataDir}`,
              '--no-first-run',
              '--disable-gpu',
              ...(noSandbox ? ['--no-sandbox'] : []),
              '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
              'about:blank',
            ],
            { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
          )
          // Absorb EACCES/ENOENT process errors so cleanup never emits unhandled 'error' events.
          proc.on('error', () => {})
          // A sandboxed launch can hang instead of failing (seen on CI runners), so it gets at most half
          // the time and the retry without the sandbox still has room to start.
          const launchBy = noSandbox ? deadline : Math.min(deadline, Date.now() + Math.floor(timeoutMs / 2))
          const endpoint = await waitForDevToolsEndpoint(proc, launchBy)
          pageWsUrl = await findPageWsUrl(endpoint.host, endpoint.port, launchBy)
        } catch (err: any) {
          lastLaunchError = err instanceof Error ? err.message : String(err)
          continue
        }
        try {
          const remaining = Math.max(200, deadline - Date.now())
          return await inspectCdpTarget(pageWsUrl, target, {
            ...opts,
            timeoutMs: remaining,
            engine,
            closeBrowser: true,
          })
        } catch (err: any) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            problems: [clip(`Render check failed: ${msg}`)],
            stats: emptyStats(viewport),
            engine,
          }
        }
      } finally {
        await cleanupProcessAndDir(proc, userDataDir)
      }
    }
    console.warn(`[epiphany] render check skipped: the browser at ${browserPath} would not start (${clip(lastLaunchError, 200)})`)
    return {
      ok: true,
      problems: [],
      stats: emptyStats(viewport),
      engine: 'none',
      skipped: clip(`The browser would not start: ${lastLaunchError}`, 300),
    }
  })
}

/**
 * Render an artifact's HTML in a headless Chromium-family browser over CDP and check for
 * runtime errors, blank content, and horizontal overflow.
 */
export function checkRender(html: string, opts: CheckRenderOpts = {}): Promise<RenderCheckResult> {
  return runInBrowser({ kind: 'html', html }, opts)
}

/**
 * Navigate a headless Chromium-family browser over CDP to a loopback URL and capture a PNG.
 * Retries once without Chromium's sandbox and returns `engine: 'none'` when no browser starts.
 */
export function captureUrl(url: string, opts: CheckRenderOpts = {}): Promise<RenderCheckResult> {
  return runInBrowser({ kind: 'url', url: normalizeLoopbackUrl(url) }, opts)
}
