// MCP Apps (SEP-1865 / io.modelcontextprotocol/ui) support for Miracle Host:
// - Discovers ui:// resources (`text/html;profile=mcp-app`) from connected plugin MCP servers
// - Serves plugin app HTML with tight CSP + `sandbox allow-scripts` (never `allow-same-origin`)
// - Serves `/plugins/_apphost.js` parent-page bridge relaying JSON-RPC to `POST /api/plugins/:id/apps/rpc`
// - Provides the read-only Epiphany artifact viewer app (`ui://miracle/artifact`) for Miracle's Hub MCP
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { artifactPass, isOwner, requireActor } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'

export const MCP_APP_MIME = 'text/html;profile=mcp-app'
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26'
export const ARTIFACT_APP_URI = 'ui://miracle/artifact'

export const PANEL_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"

/** Tight panel CSP plus `sandbox allow-scripts` (never `allow-same-origin`). Interpolates origin so subresources resolve from opaque sandboxed frames. */
export const APP_CSP = `${PANEL_CSP}; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox`

export function buildAppCsp(origin?: string): string {
  const here = origin ? ` ${origin}` : ''
  return `default-src 'self'${here}; script-src 'self'${here} 'unsafe-inline'; style-src 'self'${here} 'unsafe-inline'; img-src 'self'${here} data: blob:; connect-src 'self'${here}; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox`
}

export interface PluginAppInfo {
  uri: string
  name: string
  tool?: string
}

export interface PluginAppTarget {
  id: string
  enabled: boolean
  broken: boolean
  connected: boolean
  apps: PluginAppInfo[]
  resolveTool(name: string): { remoteName: string; fullName: string } | undefined
  callToolRaw(remoteName: string, args: Record<string, unknown>): Promise<unknown>
  readResourceRaw(uri: string): Promise<unknown>
}

interface JsonRpcError {
  code: number
  message: string
}

function rpcError(id: string | number | null, code: number, message: string): {
  jsonrpc: '2.0'
  id: string | number | null
  error: JsonRpcError
} {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function rpcResult(id: string | number | null, result: unknown): {
  jsonrpc: '2.0'
  id: string | number | null
  result: unknown
} {
  return { jsonrpc: '2.0', id, result }
}

/** Extract `_meta.ui.resourceUri` (or legacy `_meta['ui/resourceUri']`) from an MCP tool definition. */
export function extractToolResourceUri(tool: any): string | undefined {
  const meta = tool?._meta
  if (!meta || typeof meta !== 'object') return undefined
  const direct = meta.ui && typeof meta.ui === 'object' ? meta.ui.resourceUri : undefined
  const legacy = meta['ui/resourceUri']
  const uri = typeof direct === 'string' ? direct : typeof legacy === 'string' ? legacy : undefined
  return uri && uri.startsWith('ui://') ? uri : undefined
}

export function isUiAppResource(resource: any): boolean {
  if (!resource || typeof resource.uri !== 'string' || !resource.uri.startsWith('ui://')) return false
  if (resource.mimeType === undefined || resource.mimeType === null || resource.mimeType === '') return true
  return typeof resource.mimeType === 'string' && resource.mimeType.toLowerCase().startsWith('text/html')
}

const CLEAN_SEGMENT = /^[a-zA-Z0-9._-]{1,64}$/

function deriveAppName(resource: { uri: string; name?: string }, used: Set<string>): string {
  let base = ''
  if (typeof resource.name === 'string' && CLEAN_SEGMENT.test(resource.name.trim())) {
    base = resource.name.trim()
  } else {
    try {
      const parsed = new URL(resource.uri)
      const segs = parsed.pathname.split('/').filter(Boolean)
      const raw = segs[segs.length - 1] || parsed.hostname || 'app'
      base = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
    } catch {
      base = 'app'
    }
  }
  if (!base) base = 'app'
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let n = 2
  while (used.has(`${base}-${n}`)) n++
  const unique = `${base}-${n}`
  used.add(unique)
  return unique
}

/** Discover `ui://` MCP App resources from a connected plugin MCP client and link them to tools via `_meta.ui.resourceUri`. */
export async function discoverPluginApps(
  client: Client,
  pluginId: string,
  listedTools: any[],
): Promise<PluginAppInfo[]> {
  const caps = client.getServerCapabilities()
  if (!caps?.resources) return []

  const toolByUri = new Map<string, string>()
  for (const t of listedTools) {
    const uri = extractToolResourceUri(t)
    if (!uri || toolByUri.has(uri)) continue
    const remoteName = typeof t?.name === 'string' ? t.name : ''
    if (!remoteName) continue
    const fullName = remoteName.startsWith(`${pluginId}.`) ? remoteName : `${pluginId}.${remoteName}`
    toolByUri.set(uri, fullName)
  }

  let resources: any[] = []
  try {
    const listed = await client.listResources()
    resources = Array.isArray(listed?.resources) ? listed.resources : []
  } catch {
    return []
  }

  const usedNames = new Set<string>()
  const apps: PluginAppInfo[] = []
  for (const res of resources) {
    if (!isUiAppResource(res)) continue
    const name = deriveAppName({ uri: res.uri, name: res.name }, usedNames)
    const tool = toolByUri.get(res.uri)
    apps.push({
      uri: res.uri,
      name,
      ...(tool ? { tool } : {}),
    })
  }
  return apps
}

/** Extract HTML text from an MCP `resources/read` result. */
export function extractResourceHtml(readResult: any): string | null {
  const contents = Array.isArray(readResult?.contents) ? readResult.contents : []
  for (const item of contents) {
    if (typeof item?.text === 'string') return item.text
    if (typeof item?.blob === 'string') return Buffer.from(item.blob, 'base64').toString('utf8')
  }
  return null
}

/** Parent-page host bridge served at `/plugins/_apphost.js`. */
export function buildAppHostJs(version: string): string {
  return `// Miracle MCP Apps host bridge (SEP-1865 / protocol ${MCP_APPS_PROTOCOL_VERSION}).
// Load in the parent page and call window.MiracleAppHost.mount(iframe, { pluginId, theme, toolInput, toolResult, onSizeChanged, onReady }).
(function () {
  var PROTOCOL_VERSION = ${JSON.stringify(MCP_APPS_PROTOCOL_VERSION)};
  var HOST_INFO = { name: 'Miracle', version: ${JSON.stringify(version)} };

  function mount(iframe, opts) {
    if (!iframe || !opts || typeof opts.pluginId !== 'string' || !opts.pluginId) {
      throw new Error('MiracleAppHost.mount requires an iframe and opts.pluginId');
    }
    var pluginId = opts.pluginId;
    var rpcUrl = '/api/plugins/' + encodeURIComponent(pluginId) + '/apps/rpc';
    var initialized = false;
    var disposed = false;
    var nextHostId = 1;
    var queuedToolInput = opts.toolInput !== undefined ? opts.toolInput : null;
    var queuedToolResult = opts.toolResult !== undefined ? opts.toolResult : null;

    var hostContext = {
      theme: opts.theme === 'light' ? 'light' : 'dark',
      displayMode: opts.displayMode === 'fullscreen' ? 'fullscreen' : 'inline',
      availableDisplayModes: ['inline'],
      locale: opts.locale || (typeof navigator !== 'undefined' && navigator.language) || 'en-US',
    };

    function post(payload) {
      if (disposed || !iframe.contentWindow) return;
      // Sandboxed iframes without allow-same-origin have an opaque "null" origin.
      iframe.contentWindow.postMessage(payload, '*');
    }

    function flushQueued() {
      if (!initialized) return;
      if (queuedToolInput !== null) {
        var inp = queuedToolInput;
        queuedToolInput = null;
        post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: inp } });
      }
      if (queuedToolResult !== null) {
        var res = queuedToolResult;
        queuedToolResult = null;
        post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: res });
      }
    }

    async function relayRpc(msg) {
      try {
        var response = await fetch(rpcUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            method: msg.method,
            params: msg.params || {},
          }),
        });
        var body = await response.json().catch(function () { return null; });
        if (body && typeof body === 'object' && body.jsonrpc === '2.0') {
          post(body);
          return;
        }
        var errMsg = (body && body.error) ? String(body.error) : ('RPC failed with HTTP ' + response.status);
        post({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: errMsg } });
      } catch (err) {
        post({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: err && err.message ? String(err.message) : String(err) },
        });
      }
    }

    function onMessage(ev) {
      if (disposed || !iframe.contentWindow || ev.source !== iframe.contentWindow) return;
      var msg = ev.data;
      if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return;
      var hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;

      if (msg.method === 'ui/initialize') {
        if (!hasId) return;
        post({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: HOST_INFO,
            hostCapabilities: {
              serverTools: {},
              serverResources: {},
            },
            hostContext: hostContext,
          },
        });
        return;
      }

      if (msg.method === 'ui/notifications/initialized') {
        initialized = true;
        flushQueued();
        if (typeof opts.onReady === 'function') opts.onReady();
        return;
      }

      if (msg.method === 'ui/notifications/size-changed') {
        if (typeof opts.onSizeChanged === 'function') opts.onSizeChanged(msg.params || {});
        return;
      }

      if (msg.method === 'notifications/message') {
        if (typeof opts.onLog === 'function') opts.onLog(msg.params || {});
        return;
      }

      if (msg.method === 'tools/call' || msg.method === 'resources/read') {
        if (!hasId) return;
        void relayRpc(msg);
        return;
      }

      if (hasId) {
        post({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not allowed: ' + msg.method },
        });
      }
    }

    window.addEventListener('message', onMessage);

    return {
      sendToolInput: function (args) {
        queuedToolInput = args || {};
        flushQueued();
      },
      sendToolResult: function (result) {
        queuedToolResult = result;
        flushQueued();
      },
      sendHostContextChanged: function (patch) {
        if (!patch || typeof patch !== 'object') return;
        hostContext = Object.assign({}, hostContext, patch);
        if (initialized) {
          post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: patch });
        }
      },
      teardown: function () {
        if (initialized) {
          post({ jsonrpc: '2.0', id: 'host-teardown-' + (nextHostId++), method: 'ui/resource-teardown', params: {} });
        }
      },
      dispose: function () {
        disposed = true;
        window.removeEventListener('message', onMessage);
      },
    };
  }

  window.MiracleAppHost = {
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    mount: mount,
  };
})();
`
}

/** Mount plugin MCP App routes: `/plugins/_apphost.js`, `GET /api/plugins/:id/apps/:name`, `POST /api/plugins/:id/apps/rpc`. */
export function registerPluginAppRoutes(
  core: Core,
  getPlugin: (id: string) => PluginAppTarget | undefined,
): void {
  const appHostJs = buildAppHostJs(core.config.version)

  core.app.get('/plugins/_apphost.js', requireActor, (c) => {
    return new Response(appHostJs, {
      status: 200,
      headers: {
        'content-type': 'application/javascript; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      },
    })
  })

  core.app.get('/api/plugins/:id/apps/:name', requireActor, async (c) => {
    const id = c.req.param('id')
    const name = c.req.param('name')
    const plugin = getPlugin(id)
    if (!plugin || !plugin.enabled || plugin.broken) {
      return c.json({ error: `Plugin ${id} is not available.` }, 404)
    }
    if (!plugin.connected) {
      return c.json({ error: `Plugin ${id} is not connected.` }, 503)
    }
    const app = plugin.apps.find((a) => a.name === name)
    if (!app) {
      return c.json({ error: `App "${name}" not found on plugin ${id}.` }, 404)
    }

    let readResult: unknown
    try {
      readResult = await plugin.readResourceRaw(app.uri)
    } catch (err: any) {
      return c.json({ error: err?.message ? String(err.message) : `Failed to load app ${name}` }, 502)
    }

    const html = extractResourceHtml(readResult)
    if (html === null) {
      return c.json({ error: `App "${name}" returned no HTML content.` }, 502)
    }

    const reqUrl = new URL(c.req.url)
    const rawHost = c.req.header('x-forwarded-host') ?? c.req.header('host')
    const proto = c.req.header('x-forwarded-proto') === 'https' || reqUrl.protocol === 'https:' ? 'https' : 'http'
    const origin = rawHost && /^[\w.-]+(:\d+)?$/.test(rawHost) ? `${proto}://${rawHost}` : reqUrl.origin

    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': buildAppCsp(origin),
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
      },
    })
  })

  core.app.post('/api/plugins/:id/apps/rpc', requireActor, async (c) => {
    const id = c.req.param('id')
    const actor = c.get('actor')

    let reqBody: any
    try {
      reqBody = await c.req.json()
    } catch {
      return c.json(rpcError(null, -32700, 'Parse error: invalid JSON.'), 400)
    }

    if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) {
      return c.json(rpcError(null, -32600, 'Invalid Request: expected a JSON-RPC 2.0 object.'), 400)
    }

    const reqId: string | number | null =
      typeof reqBody.id === 'string' || typeof reqBody.id === 'number' ? reqBody.id : null

    if (reqBody.jsonrpc !== '2.0' || typeof reqBody.method !== 'string') {
      return c.json(rpcError(reqId, -32600, 'Invalid Request: jsonrpc "2.0" and string method are required.'), 400)
    }

    const plugin = getPlugin(id)
    if (!plugin || !plugin.enabled || plugin.broken) {
      return c.json(rpcError(reqId, -32002, `Plugin ${id} is not available.`), 404)
    }
    if (!plugin.connected) {
      return c.json(rpcError(reqId, -32002, `Plugin ${id} is not connected.`), 503)
    }

    const method: string = reqBody.method
    const params = reqBody.params && typeof reqBody.params === 'object' && !Array.isArray(reqBody.params)
      ? (reqBody.params as Record<string, unknown>)
      : {}

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name.trim() : ''
      if (!toolName) {
        return c.json(rpcError(reqId, -32602, 'Invalid params: tools/call requires params.name.'), 200)
      }
      const resolved = plugin.resolveTool(toolName)
      const def = resolved ? core.tools.get(resolved.fullName) : undefined
      if (!resolved || !def || def.plugin !== plugin.id) {
        return c.json(rpcError(reqId, -32602, `Tool "${toolName}" does not belong to plugin "${plugin.id}".`), 200)
      }
      // OYAU: gated tools require an owner even when called from a plugin app.
      if (def.gated && !isOwner(actor)) {
        return c.json(
          rpcError(reqId, -32003, `${resolved.fullName} cannot be undone, so only an owner may call it.`),
          200,
        )
      }
      if (params.arguments !== undefined && (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments))) {
        return c.json(rpcError(reqId, -32602, 'Invalid params: tools/call arguments must be an object.'), 200)
      }
      const toolArgs = (params.arguments ?? {}) as Record<string, unknown>
      const started = Date.now()
      try {
        const result = await plugin.callToolRaw(resolved.remoteName, toolArgs)
        core.scroll.append({
          type: 'tool.called',
          actor,
          summary: resolved.fullName,
          data: { ms: Date.now() - started, via: 'mcp-app', plugin: plugin.id },
        })
        return c.json(rpcResult(reqId, result), 200)
      } catch (err: any) {
        const msg = err?.message ? String(err.message) : String(err)
        core.scroll.append({
          type: 'tool.failed',
          actor,
          summary: `${resolved.fullName}: ${msg}`,
          data: { via: 'mcp-app', plugin: plugin.id },
        })
        return c.json(rpcError(reqId, -32603, msg), 200)
      }
    }

    if (method === 'resources/read') {
      const uri = typeof params.uri === 'string' ? params.uri.trim() : ''
      if (!uri) {
        return c.json(rpcError(reqId, -32602, 'Invalid params: resources/read requires params.uri.'), 200)
      }
      const allowed = uri.startsWith('ui://') && plugin.apps.some((a) => a.uri === uri)
      if (!allowed) {
        return c.json(
          rpcError(reqId, -32602, `Resource "${uri}" is not an allowed ui:// resource for plugin "${plugin.id}".`),
          200,
        )
      }
      try {
        const result = await plugin.readResourceRaw(uri)
        return c.json(rpcResult(reqId, result), 200)
      } catch (err: any) {
        return c.json(rpcError(reqId, -32603, err?.message ? String(err.message) : String(err)), 200)
      }
    }

    return c.json(rpcError(reqId, -32601, `Method not allowed: ${method}`), 200)
  })
}

// ── Miracle's own Hub MCP App: read-only Epiphany artifact viewer ───────────

const ARTIFACT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export interface ArtifactShowResult {
  id: string
  title: string
  scope: string
  version: number
  versions: number
  pass: string
  path: string
  url: string
  readOnly: true
}

/** Resolve an Epiphany artifact and mint a strictly read-only (`role: 'viewer'`) artifact pass for inline display. */
export function resolveArtifactForShow(
  core: Core,
  input: { id?: unknown; version?: unknown },
  actor: Actor,
): ArtifactShowResult {
  const id = typeof input?.id === 'string' ? input.id.trim() : ''
  if (!ARTIFACT_ID_RE.test(id)) {
    throw new ToolError('Invalid artifact id', 400)
  }
  if (core.services.epiphany?.canAccess && !core.services.epiphany.canAccess(id, actor)) {
    throw new ToolError(`Artifact not found: ${id}`, 404)
  }

  const artifactsRoot = resolve(core.config.dataDir, 'artifacts')
  let artDir = resolve(artifactsRoot, id)
  if (!artDir.startsWith(artifactsRoot + sep)) {
    throw new ToolError('Invalid artifact id', 400)
  }
  // A project's artifacts live in that project's `.project/artifacts/`: Epiphany says where when it is loaded.
  const located = core.services.epiphany?.locate?.(id) as { dir?: string } | undefined
  if (typeof located?.dir === 'string') artDir = located.dir

  // Prefer epiphany service when loaded, and read artifact.yaml for version metadata so this also works standalone.
  const svcArt = core.services.epiphany?.get?.(id) as
    | { id: string; title: string; scope: string; versions: number }
    | undefined
  const metaPath = join(artDir, 'artifact.yaml')
  let title = svcArt?.title
  let scope = svcArt?.scope
  let versionNums: number[] = []

  if (existsSync(metaPath)) {
    const parsed = parseYaml(readFileSync(metaPath, 'utf8')) as any
    if (parsed && typeof parsed === 'object') {
      if (!title && typeof parsed.title === 'string') title = parsed.title
      if (!scope && typeof parsed.scope === 'string') scope = parsed.scope
      if (Array.isArray(parsed.versions)) {
        versionNums = parsed.versions
          .map((v: any) => Number(v?.n))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      }
    }
  }

  if (!svcArt && versionNums.length === 0) {
    throw new ToolError(`Artifact not found: ${id}`, 404)
  }

  const latestVersion = versionNums.length > 0 ? versionNums[versionNums.length - 1] : (svcArt?.versions ?? 1)
  let version = latestVersion
  if (input?.version !== undefined && input?.version !== null) {
    const requested = Number(input.version)
    if (!Number.isInteger(requested) || requested < 1) {
      throw new ToolError(`Invalid version: ${String(input.version)}`, 400)
    }
    if (versionNums.length > 0 && !versionNums.includes(requested)) {
      throw new ToolError(`Version not found: ${requested}`, 404)
    }
    version = requested
  }

  const htmlFile = join(artDir, `v${version}`, 'index.html')
  if (!existsSync(htmlFile)) {
    throw new ToolError(`Artifact HTML not found for ${id} v${version}`, 404)
  }

  // Mint a dedicated viewer-role pass so it can NEVER reuse a writable owner pass or carry the owner's cookie,
  // while preserving a person's identity (`kind: 'you'`) so cross-user privacy checks hold.
  const viewerActor: Actor = actor.kind === 'you'
    ? { kind: 'you', id: actor.id, ...(actor.name ? { name: `${actor.name} (MCP App)` } : {}), role: 'viewer' }
    : {
        kind: 'agent',
        id: `mcp-app:${actor.id}`,
        ...(actor.name ? { name: `${actor.name} (MCP App)` } : { name: 'MCP App viewer' }),
        role: 'viewer',
      }
  const pass = artifactPass.mint(id, viewerActor)
  const qs = input?.version !== undefined && input?.version !== null ? `?v=${version}` : ''
  const path = `/a/${encodeURIComponent(id)}/~${pass}/index.html${qs}`

  return {
    id,
    title: title || id,
    scope: scope || 'global',
    version,
    versions: versionNums.length || svcArt?.versions || 1,
    pass,
    path,
    url: path,
    readOnly: true,
  }
}

/** Read-only MCP App HTML resource served at `ui://miracle/artifact` by Miracle's Hub MCP. */
export const ARTIFACT_VIEWER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Miracle Artifact Viewer</title>
<style>
  :root {
    --bg: #0a0908;
    --fg: #efe6d2;
    --dim: #a89e8b;
    --rule: #2e2a25;
    --accent: #b3261e;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --serif: Georgia, "Times New Roman", serif;
  }
  :root[data-theme="light"] {
    --bg: #f8f5ee;
    --fg: #181512;
    --dim: #645c52;
    --rule: #d8d0c2;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--mono);
    font-size: 13px;
  }
  body { display: flex; flex-direction: column; min-height: 420px; }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--rule);
    flex-wrap: wrap;
  }
  h1 {
    margin: 0;
    font-family: var(--serif);
    font-size: 17px;
    font-weight: 400;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    color: var(--dim);
  }
  .badge {
    border: 1px solid var(--rule);
    padding: 2px 6px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
  .badge.ro { border-color: var(--accent); color: var(--fg); }
  main { flex: 1; display: flex; flex-direction: column; min-height: 360px; position: relative; }
  .status {
    padding: 18px 14px;
    color: var(--dim);
  }
  .status.err { color: var(--accent); }
  iframe {
    width: 100%;
    flex: 1;
    min-height: 380px;
    border: 0;
    background: #ffffff;
    display: none;
  }
  iframe.ready { display: block; }
</style>
</head>
<body>
  <header>
    <h1 id="title">Miracle Artifact</h1>
    <div class="meta">
      <span id="scope" class="badge" style="display:none"></span>
      <span id="ver" class="badge" style="display:none"></span>
      <span class="badge ro">Read-only</span>
    </div>
  </header>
  <main>
    <div id="status" class="status">Waiting for artifact…</div>
    <iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Miracle artifact"></iframe>
  </main>
<script>
(function () {
  var titleEl = document.getElementById('title');
  var scopeEl = document.getElementById('scope');
  var verEl = document.getElementById('ver');
  var statusEl = document.getElementById('status');
  var frameEl = document.getElementById('frame');

  function applyTheme(ctx) {
    if (ctx && (ctx.theme === 'light' || ctx.theme === 'dark')) {
      document.documentElement.dataset.theme = ctx.theme;
    }
  }

  function showError(msg) {
    frameEl.classList.remove('ready');
    frameEl.removeAttribute('src');
    statusEl.className = 'status err';
    statusEl.style.display = 'block';
    statusEl.textContent = msg;
  }

  function isSafeUrl(u) {
    return typeof u === 'string' && (/^https?:\\/\\//i.test(u) || u.indexOf('/a/') === 0);
  }

  function extractPayload(params) {
    if (!params || typeof params !== 'object') return null;
    if (params.structuredContent && typeof params.structuredContent === 'object') {
      return params.structuredContent;
    }
    var items = Array.isArray(params.content) ? params.content : [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].type === 'text' && typeof items[i].text === 'string') {
        try {
          var parsed = JSON.parse(items[i].text);
          if (parsed && typeof parsed === 'object') return parsed;
        } catch (_) {}
      }
    }
    return null;
  }

  function renderArtifact(payload) {
    if (!payload || !isSafeUrl(payload.url)) {
      showError('Artifact result did not include a valid pass URL.');
      return;
    }
    titleEl.textContent = payload.title || payload.id || 'Miracle Artifact';
    if (payload.scope) {
      scopeEl.textContent = payload.scope;
      scopeEl.style.display = 'inline-block';
    }
    if (payload.version) {
      verEl.textContent = 'v' + payload.version;
      verEl.style.display = 'inline-block';
    }
    statusEl.style.display = 'none';
    frameEl.src = payload.url;
    frameEl.classList.add('ready');
  }

  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    if (msg.id === 1 && msg.result) {
      applyTheme(msg.result.hostContext);
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
      return;
    }

    if (msg.method === 'ui/notifications/host-context-changed') {
      applyTheme(msg.params);
      return;
    }

    if (msg.method === 'ui/notifications/tool-input') {
      var args = msg.params && msg.params.arguments;
      var id = args && args.id ? String(args.id) : '';
      statusEl.className = 'status';
      statusEl.style.display = 'block';
      statusEl.textContent = id ? ('Loading artifact ' + id + '…') : 'Loading artifact…';
      return;
    }

    if (msg.method === 'ui/notifications/tool-result') {
      if (msg.params && msg.params.isError) {
        var errText = (msg.params.content && msg.params.content[0] && msg.params.content[0].text) || 'Failed to load artifact.';
        showError(errText);
        return;
      }
      renderArtifact(extractPayload(msg.params));
      return;
    }

    if (msg.method === 'ui/resource-teardown' && msg.id !== undefined) {
      frameEl.removeAttribute('src');
      window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
    }
  });

  window.parent.postMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/initialize',
    params: {
      protocolVersion: ${JSON.stringify(MCP_APPS_PROTOCOL_VERSION)},
      appInfo: { name: 'miracle-artifact-viewer', version: '0.1.0' },
      appCapabilities: {},
    },
  }, '*');
})();
</script>
</body>
</html>
`
