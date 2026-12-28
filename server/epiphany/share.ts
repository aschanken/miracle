// Share: one artifact at an outside address for a day, through a Cloudflare tunnel.
//
// Two ways out. With a tunnel token and a hostname on the owner's own Cloudflare domain, every share is a
// path under that one stable name (https://share.example.net/<random code>/) and works at once. Without
// them, each share gets Cloudflare's accountless quick tunnel and a random trycloudflare.com name, which
// Cloudflare may take minutes to publish.
//
// The tunnel never points at the hub. Each share gets its own tiny server on a loopback port that knows
// exactly three things: the artifact's page, the files beside it, and a held submission. It has no routes
// into /api, no sign-in and no store, so whatever reaches it from the internet can read one page and leave
// a note in that page's inbox for the owner to approve. Closing the share kills both the tunnel and the server.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { artifactCsp } from './validate.ts'

export interface ShareInfo {
  artifact: string
  url: string
  openedAt: string
  expiresAt: string
  /** false until the outside address has answered once: Cloudflare can take minutes to publish a new name */
  ready: boolean
  readyAt?: string
  /** 'named' is the owner's own domain; 'quick' is a random trycloudflare.com name */
  via: 'named' | 'quick'
  /** page loads served */
  hits: number
  /** submissions held from this link */
  held: number
}

export interface Tunnel {
  url: string
  close(): void
}

export interface ShareDeps {
  now(): number
  /** Folder of the artifact's latest version, or undefined when the artifact is gone. */
  latestDir(id: string): string | undefined
  canSubmit(id: string): boolean
  /** Put an outsider's input in the artifact's inbox, waiting for the owner. */
  hold(id: string, data: unknown): string
  mime: Record<string, string>
  /** Open a tunnel to a loopback port. Tests replace it. */
  tunnel?: (port: number) => Promise<Tunnel>
  cloudflared(): string
  /** The owner's own tunnel, when one is set up: the hostname it answers on, its token and the loopback port it points at. */
  named?(): { host: string; token: string; port: number } | undefined
  /** Run the owner's tunnel towards a loopback port. Tests replace it. */
  namedTunnel?: (port: number, token: string) => Promise<Tunnel>
  onClosed?(info: ShareInfo, reason: 'closed' | 'expired' | 'tunnel'): void
  onReady?(info: ShareInfo): void
  /** Ask the outside address for the share's own ping and return what it answered. Tests replace it. */
  probe?: (url: string) => Promise<string | undefined>
  probeMs?: number
}

// The hub asks the public address for a value only this share knows, so a parked page or someone
// else's tunnel on a reused name cannot pass for ours.
async function fetchPing(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/_ping`, { redirect: 'manual', signal: AbortSignal.timeout(8_000) })
    return res.ok ? (await res.text()).trim() : undefined
  } catch {
    return undefined
  }
}

const MAX_BODY = 64 * 1024
const PER_MINUTE = 10
const MAX_HELD = 200
export const MAX_SHARE_HOURS = 24 * 7

// The outside page gets a bridge that can only submit. The rest of hub.* says so plainly rather than failing oddly.
const SHARE_BRIDGE = `<script>(function () {
  function no(what) { return function () { return Promise.reject(new Error(what + ' is not available on a shared page')); }; }
  window.hub = {
    shared: true,
    // The datasets as they were when the owner published: read from files beside the page.
    data: {
      list: function () { return fetch('_data/index.json', { credentials: 'omit' }).then(function (r) { return r.ok ? r.json() : []; }); },
      get: function (name) { return fetch('_data/' + encodeURIComponent(String(name)) + '.json', { credentials: 'omit' }).then(function (r) { if (!r.ok) throw new Error('No dataset "' + name + '" on this page'); return r.json(); }); },
      on: function (name, cb) {
        if (typeof name === 'function') { cb = name; name = '*'; }
        var hub = window.hub;
        (name && name !== '*' ? Promise.resolve([{ name: String(name) }]) : hub.data.list()).then(function (all) {
          all.forEach(function (d) { hub.data.get(d.name).then(function (v) { cb(v, d); }).catch(function () {}); });
        }).catch(function () {});
        return function () {};
      },
    },
    store: { get: no('hub.store'), set: no('hub.store'), list: no('hub.store'), remove: no('hub.store') },
    files: { list: no('hub.files'), read: no('hub.files'), write: no('hub.files'), remove: no('hub.files') },
    ask: no('hub.ask'),
    live: function () { return function () {}; },
    submit: async function (data) {
      var res = await fetch('_submit', { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ data: data }) });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) { var err = new Error(body.error || ('Request failed: ' + res.status)); err.status = res.status; throw err; }
      return body;
    },
  };
})();</script>`

function withBridge(html: string): string {
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (open) => `${open}${SHARE_BRIDGE}`)
  if (/<body\b[^>]*>/i.test(html)) return html.replace(/<body\b[^>]*>/i, (open) => `${SHARE_BRIDGE}${open}`)
  return `${SHARE_BRIDGE}${html}`
}

/** Start cloudflared's accountless quick tunnel and wait for the address it prints. */
export function cloudflaredTunnel(bin: string, port: number, waitMs = 30_000): Promise<Tunnel> {
  return new Promise((done, fail) => {
    let child: ChildProcess
    try {
      child = spawn(bin || 'cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e: any) {
      fail(new Error(`Could not start cloudflared: ${e?.message ?? e}`))
      return
    }
    let settled = false
    let seen = ''
    const kill = () => { try { child.kill('SIGTERM') } catch { /* already gone */ } }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      kill()
      fail(new Error('cloudflared did not give an address within 30 seconds.'))
    }, waitMs)
    const onData = (buf: Buffer) => {
      if (settled) return
      seen = (seen + buf.toString('utf8')).slice(-8000)
      const m = seen.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)
      if (!m) return
      settled = true
      clearTimeout(timer)
      done({ url: m[0], close: kill })
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', (e: any) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fail(new Error(e?.code === 'ENOENT'
        ? 'cloudflared is not installed on this machine (or Settings, Epiphany points at the wrong file).'
        : `Could not start cloudflared: ${e?.message ?? e}`))
    })
    child.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fail(new Error(`cloudflared stopped before giving an address (exit ${code}).`))
    })
  })
}

/** Run the owner's own tunnel. The token goes in the environment so it never shows in the process list.
 * Where it leads is set on Cloudflare's side: the tunnel's public hostname must point at http://127.0.0.1:<port>. */
export function cloudflaredNamed(bin: string, _port: number, token: string): Promise<Tunnel> {
  return new Promise((done, fail) => {
    let child: ChildProcess
    try {
      child = spawn(bin || 'cloudflared', ['tunnel', '--no-autoupdate', 'run'], {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, TUNNEL_TOKEN: token },
      })
    } catch (e: any) {
      fail(new Error(`Could not start cloudflared: ${e?.message ?? e}`))
      return
    }
    let settled = false
    let seen = ''
    const kill = () => { try { child.kill('SIGTERM') } catch { /* already gone */ } }
    child.stderr?.on('data', (b: Buffer) => { seen = (seen + b.toString('utf8')).slice(-2000) })
    // A bad token makes cloudflared leave within a second or two; one that is still running after that is up.
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      done({ url: '', close: kill })
    }, 2_500)
    child.on('error', (e: any) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fail(new Error(e?.code === 'ENOENT'
        ? 'cloudflared is not installed on this machine (or Settings, Epiphany points at the wrong file).'
        : `Could not start cloudflared: ${e?.message ?? e}`))
    })
    child.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const why = /invalid|unauthorized|token/i.test(seen) ? ' Cloudflare did not accept the tunnel token.' : ''
      fail(new Error(`cloudflared stopped at once (exit ${code}).${why}`))
    })
  })
}

interface Open {
  info: ShareInfo
  /** quick shares own a server and a tunnel; named shares live on the shared gateway under their slug */
  server?: Server
  tunnel?: Tunnel
  slug?: string
  timer: ReturnType<typeof setTimeout>
  recent: number[]
  nonce: string
  watch?: ReturnType<typeof setTimeout>
}

export function createShares(deps: ShareDeps) {
  const open = new Map<string, Open>()
  const opening = new Set<string>()

  function send(res: ServerResponse, status: number, body: string | Buffer, type = 'application/json; charset=utf-8', extra: Record<string, string> = {}) {
    res.writeHead(status, {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extra,
    })
    res.end(body)
  }
  const sendJson = (res: ServerResponse, status: number, obj: unknown, extra?: Record<string, string>) =>
    // The page is sandboxed, so its own address counts as another origin: the answer must allow it.
    send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Access-Control-Allow-Origin': '*', ...extra })

  function pathOf(req: IncomingMessage): string | undefined {
    try {
      return decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    } catch {
      return undefined
    }
  }

  /** pathname is the path inside the share: '/' is the page, whatever prefix the outside address carries. */
  function handle(id: string, req: IncomingMessage, res: ServerResponse, pathname: string | undefined): void {
    const o = open.get(id)
    if (!o || deps.now() >= Date.parse(o.info.expiresAt)) {
      send(res, 410, 'This link has closed.', 'text/plain; charset=utf-8')
      return
    }
    if (pathname === undefined) {
      send(res, 400, 'Bad request', 'text/plain; charset=utf-8')
      return
    }

    if (pathname === '/_ping') {
      send(res, 200, o.nonce, 'text/plain; charset=utf-8')
      return
    }

    if (pathname === '/_submit') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type' })
        res.end()
        return
      }
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'POST only' }); return }
      if (!deps.canSubmit(id)) { sendJson(res, 403, { error: 'This page does not take submissions.' }); return }
      const t = deps.now()
      o.recent = o.recent.filter((x) => t - x < 60_000)
      if (o.recent.length >= PER_MINUTE || o.info.held >= MAX_HELD) {
        sendJson(res, 429, { error: 'Too many submissions. Try again in a minute.' }, { 'Retry-After': '60' })
        return
      }
      o.recent.push(t)
      const chunks: Buffer[] = []
      let size = 0
      let over = false
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BODY) { over = true; return }
        chunks.push(c)
      })
      req.on('end', () => {
        if (over) { sendJson(res, 413, { error: 'Too large.' }); return }
        let body: any
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { sendJson(res, 400, { error: 'Invalid JSON body' }); return }
        const data = body && typeof body === 'object' && 'data' in body ? body.data : body
        try {
          const sub = deps.hold(id, data)
          o.info.held++
          sendJson(res, 202, { status: 'waiting', id: sub, trust: 'external' })
        } catch (e: any) {
          sendJson(res, 400, { error: String(e?.message ?? 'Could not take this submission.') })
        }
      })
      req.on('error', () => { /* the visitor went away */ })
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8')
      return
    }
    const vDir = deps.latestDir(id)
    if (!vDir) { send(res, 404, 'Not found', 'text/plain; charset=utf-8'); return }
    const rel = pathname.replace(/^\/+/, '') || 'index.html'
    const target = resolve(vDir, rel)
    const inside = target.startsWith(resolve(vDir) + sep)
    if (!inside || rel.includes('\0') || rel.includes('\\') || rel.split('/').some((seg) => seg.startsWith('.'))
      || !existsSync(target) || !statSync(target).isFile()) {
      send(res, 404, 'Not found', 'text/plain; charset=utf-8')
      return
    }
    const ext = extname(target).toLowerCase()
    const type = deps.mime[ext] ?? 'application/octet-stream'
    const csp = { 'Content-Security-Policy': artifactCsp(new URL(o.info.url).origin) }
    if (ext === '.html' || ext === '.htm') {
      if (rel === 'index.html') o.info.hits++
      send(res, 200, req.method === 'HEAD' ? '' : withBridge(readFileSync(target, 'utf8')), type, csp)
      return
    }
    send(res, 200, req.method === 'HEAD' ? '' : readFileSync(target), type, csp)
  }

  function close(id: string, reason: 'closed' | 'expired' | 'tunnel' = 'closed'): ShareInfo | undefined {
    const o = open.get(id)
    if (!o) return undefined
    open.delete(id)
    clearTimeout(o.timer)
    clearTimeout(o.watch)
    try { o.tunnel?.close() } catch { /* already gone */ }
    o.server?.close()
    o.server?.closeAllConnections?.()
    if (o.slug) {
      bySlug.delete(o.slug)
      // Nothing left to serve: take the owner's tunnel down too, so the name answers nothing at all.
      if (bySlug.size === 0) stopGateway()
    }
    deps.onClosed?.(o.info, reason)
    return o.info
  }

  // ── The owner's own tunnel: one gateway on a fixed loopback port, each share under its own random code ──
  const bySlug = new Map<string, string>()
  let gateway: { server: Server; tunnel: Tunnel; port: number } | undefined
  let gatewayStarting: Promise<void> | undefined

  function stopGateway(): void {
    const g = gateway
    gateway = undefined
    if (!g) return
    try { g.tunnel.close() } catch { /* already gone */ }
    g.server.close()
    g.server.closeAllConnections?.()
  }

  function gatewayHandle(req: IncomingMessage, res: ServerResponse): void {
    const pathname = pathOf(req)
    const m = pathname ? /^\/([A-Za-z0-9_-]{16,})(\/.*)?$/.exec(pathname) : null
    const id = m ? bySlug.get(m[1]) : undefined
    if (!m || !id) {
      // No listing, no hint: an address without a live code is simply not there.
      send(res, 404, 'Not found', 'text/plain; charset=utf-8')
      return
    }
    if (m[2] === undefined) {
      // Files beside the page are fetched relative to it, so the page must live at <code>/.
      res.writeHead(308, { Location: `/${m[1]}/`, 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    handle(id, req, res, m[2])
  }

  async function ensureGateway(named: { host: string; token: string; port: number }): Promise<void> {
    if (gateway) return
    if (!gatewayStarting) {
      gatewayStarting = (async () => {
        const server = createServer((req, res) => {
          try { gatewayHandle(req, res) } catch { try { send(res, 500, 'Error', 'text/plain; charset=utf-8') } catch { /* socket gone */ } }
        })
        server.requestTimeout = 15_000
        server.headersTimeout = 10_000
        try {
          await new Promise<void>((ok, bad) => {
            server.once('error', (e: any) => bad(new Error(e?.code === 'EADDRINUSE'
              ? `Port ${named.port} is in use; set another under Settings, Epiphany and in the tunnel's hostname.`
              : String(e?.message ?? e))))
            server.listen(named.port, '127.0.0.1', () => ok())
          })
          const addr = server.address()
          const port = typeof addr === 'object' && addr ? addr.port : named.port
          const tunnel = await (deps.namedTunnel ?? ((p, t) => cloudflaredNamed(deps.cloudflared(), p, t)))(port, named.token)
          gateway = { server, tunnel, port }
        } catch (e) {
          server.close()
          throw e
        }
      })().finally(() => { gatewayStarting = undefined })
    }
    await gatewayStarting
  }

  function arm(id: string, o: Open): void {
    clearTimeout(o.timer)
    const ms = Math.max(0, Date.parse(o.info.expiresAt) - deps.now())
    // setTimeout overflows past about 24 days; a share never lasts that long.
    o.timer = setTimeout(() => close(id, 'expired'), Math.min(ms, 2 ** 31 - 1))
    o.timer.unref?.()
  }

  // Keep asking until the address answers. Quick: every few seconds at first, then every 15.
  function watch(id: string, o: Open, n = 0): void {
    const wait = deps.probeMs ?? (n < 4 ? 3_000 : 15_000)
    o.watch = setTimeout(async () => {
      if (open.get(id) !== o) return
      const got = await (deps.probe ?? fetchPing)(o.info.url)
      if (open.get(id) !== o) return
      if (got === o.nonce) {
        o.info.ready = true
        o.info.readyAt = new Date(deps.now()).toISOString()
        deps.onReady?.({ ...o.info })
        return
      }
      watch(id, o, n + 1)
    }, wait)
    o.watch.unref?.()
  }

  const clampHours = (h: unknown, fallback: number) => {
    const n = Number(h)
    return Math.min(MAX_SHARE_HOURS, Math.max(1 / 60, Number.isFinite(n) && n > 0 ? n : fallback))
  }

  /** Bring back a link on the owner's own domain after a hub restart: same code, same closing time. */
  async function restore(id: string, slug: string, openedAt: string, expiresAt: string): Promise<boolean> {
    const named = deps.named?.()
    if (!named || open.has(id) || !deps.latestDir(id) || Date.parse(expiresAt) <= deps.now() || !/^[A-Za-z0-9_-]{16,}$/.test(slug)) return false
    await ensureGateway(named)
    const o: Open = {
      info: { artifact: id, url: `https://${named.host}/${slug}/`, openedAt, expiresAt, ready: false, via: 'named', hits: 0, held: 0 },
      slug,
      timer: setTimeout(() => {}, 0),
      recent: [],
      nonce: randomBytes(16).toString('hex'),
    }
    bySlug.set(slug, id)
    open.set(id, o)
    arm(id, o)
    watch(id, o)
    return true
  }

  /** Open a link, or push an open one's closing time out. The closing time is never more than a week away. */
  async function share(id: string, hours: number): Promise<ShareInfo> {
    const expiresAt = new Date(deps.now() + clampHours(hours, 24) * 3_600_000).toISOString()
    const existing = open.get(id)
    if (existing) {
      existing.info.expiresAt = expiresAt
      arm(id, existing)
      return { ...existing.info }
    }
    if (opening.has(id)) throw new Error('This link is already being opened.')
    if (!deps.latestDir(id)) throw new Error('Artifact not found')
    const named = deps.named?.()
    if (named) {
      opening.add(id)
      try {
        await ensureGateway(named)
        const slug = randomBytes(18).toString('base64url')
        const o: Open = {
          info: { artifact: id, url: `https://${named.host}/${slug}/`, openedAt: new Date(deps.now()).toISOString(), expiresAt, ready: false, via: 'named', hits: 0, held: 0 },
          slug,
          timer: setTimeout(() => {}, 0),
          recent: [],
          nonce: randomBytes(16).toString('hex'),
        }
        bySlug.set(slug, id)
        open.set(id, o)
        arm(id, o)
        watch(id, o)
        return { ...o.info }
      } finally {
        opening.delete(id)
      }
    }
    opening.add(id)
    const server = createServer((req, res) => {
      try { handle(id, req, res, pathOf(req)) } catch { try { send(res, 500, 'Error', 'text/plain; charset=utf-8') } catch { /* socket gone */ } }
    })
    server.requestTimeout = 15_000
    server.headersTimeout = 10_000
    try {
      await new Promise<void>((ok, bad) => {
        server.once('error', bad)
        server.listen(0, '127.0.0.1', () => ok())
      })
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      const tunnel = await (deps.tunnel ?? ((p) => cloudflaredTunnel(deps.cloudflared(), p)))(port)
      const o: Open = {
        info: { artifact: id, url: tunnel.url, openedAt: new Date(deps.now()).toISOString(), expiresAt, ready: false, via: 'quick', hits: 0, held: 0 },
        server,
        tunnel,
        timer: setTimeout(() => {}, 0),
        recent: [],
        nonce: randomBytes(16).toString('hex'),
      }
      open.set(id, o)
      arm(id, o)
      watch(id, o)
      return { ...o.info }
    } catch (e) {
      server.close()
      throw e
    } finally {
      opening.delete(id)
    }
  }

  return {
    share,
    restore,
    slugOf: (id: string) => open.get(id)?.slug,
    close,
    get: (id: string): ShareInfo | undefined => {
      const o = open.get(id)
      return o ? { ...o.info } : undefined
    },
    list: (): ShareInfo[] => [...open.values()].map((o) => ({ ...o.info })),
    dispose: () => { for (const id of [...open.keys()]) close(id); stopGateway() },
    /** The loopback port the owner's tunnel is being served on right now, if it is up. */
    gatewayPort: () => gateway?.port,
  }
}
