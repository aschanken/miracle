// Hub MCP server: stateless Streamable HTTP at POST /mcp exposing every registered tool in core.tools
// plus the read-only Epiphany artifact viewer MCP App (`ui://miracle/artifact`) attached to `artifact.show`.
// Guarded by Sigil (requireActor); every tool call flows through core.tools.call with the caller's actor so gating holds.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireActor } from '../core/sigil.ts'
import {
  ARTIFACT_APP_URI,
  ARTIFACT_VIEWER_HTML,
  MCP_APP_MIME,
  resolveArtifactForShow,
} from './apps.ts'

function normalizeSchema(schema: Record<string, unknown> | undefined): {
  type: 'object'
  properties?: Record<string, object>
  required?: string[]
  [k: string]: unknown
} {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} }
  return { type: 'object', ...schema } as {
    type: 'object'
    properties?: Record<string, object>
    required?: string[]
    [k: string]: unknown
  }
}

function buildHubServer(core: Core, actor: Actor, origin: string): Server {
  const server = new Server(
    { name: 'miracle', version: core.config.version },
    { capabilities: { tools: {}, resources: {} } },
  )

  function pluginToolAppMap(): Map<string, string> {
    const map = new Map<string, string>()
    try {
      const plugins = (core.services.host?.list?.() ?? []) as any[]
      for (const p of plugins) {
        if (!p?.enabled || !Array.isArray(p?.apps)) continue
        for (const a of p.apps) {
          if (typeof a?.tool === 'string' && typeof a?.uri === 'string' && a.uri.startsWith('ui://')) {
            map.set(a.tool, a.uri)
          }
        }
      }
    } catch { /* optional */ }
    return map
  }

  const allowTool = (t: { name: string; plugin: string; gated?: boolean }) =>
    core.services.canUseTool ? Boolean(core.services.canUseTool(t, actor)) : (isOwner(actor) || actor.kind !== 'you' || !t.gated)

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const appByTool = isOwner(actor) || actor.kind !== 'you' ? pluginToolAppMap() : new Map<string, string>()
    return {
      tools: core.tools.list().filter(allowTool).map((t) => {
        const pluginAppUri = appByTool.get(t.name)
        return {
          name: t.name,
          description: t.description,
          inputSchema: normalizeSchema(t.inputSchema),
          ...(t.gated ? { annotations: { destructiveHint: true } } : {}),
          ...(t.name === 'artifact.show'
            ? {
                annotations: { readOnlyHint: true },
                _meta: { ui: { resourceUri: ARTIFACT_APP_URI } },
              }
            : pluginAppUri
              ? { _meta: { ui: { resourceUri: pluginAppUri } } }
              : {}),
        }
      }),
    }
  })

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name
    const args = (req.params.arguments ?? {}) as Record<string, unknown>
    try {
      const def = core.tools.get(name)
      if (def && !allowTool(def)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Only an owner may use system infrastructure tools.' }],
        }
      }
      const out = await core.tools.call(name, args, { actor })
      if (
        name === 'artifact.show' &&
        out &&
        typeof out === 'object' &&
        !Array.isArray(out) &&
        typeof (out as any).path === 'string'
      ) {
        const rec = out as Record<string, unknown>
        const payload = origin ? { ...rec, url: `${origin}${rec.path}` } : rec
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        }
      }
      const text = typeof out === 'string' ? out : JSON.stringify(out ?? null, null, 2)
      return { content: [{ type: 'text', text }] }
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: 'text', text: err?.message ? String(err.message) : String(err) }],
      }
    }
  })

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const resources: { uri: string; name: string; title?: string; description?: string; mimeType: string }[] = [
      {
        uri: ARTIFACT_APP_URI,
        name: 'artifact',
        title: 'Miracle Artifact Viewer',
        description: 'Read-only inline viewer for Epiphany artifacts.',
        mimeType: MCP_APP_MIME,
      },
    ]
    if (isOwner(actor) || actor.kind !== 'you') {
      try {
        const plugins = (core.services.host?.list?.() ?? []) as any[]
        for (const p of plugins) {
          if (!p?.enabled || !Array.isArray(p?.apps)) continue
          for (const a of p.apps) {
            if (typeof a?.uri === 'string' && a.uri.startsWith('ui://')) {
              resources.push({
                uri: a.uri,
                name: `${p.id}:${a.name}`,
                title: `${p.name} (${a.name})`,
                description: p.description,
                mimeType: MCP_APP_MIME,
              })
            }
          }
        }
      } catch { /* optional */ }
    }
    return { resources }
  })

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (req.params.uri === ARTIFACT_APP_URI) {
      return {
        contents: [
          {
            uri: ARTIFACT_APP_URI,
            mimeType: MCP_APP_MIME,
            text: ARTIFACT_VIEWER_HTML,
          },
        ],
      }
    }
    if (req.params.uri.startsWith('ui://') && core.services.host?.readAppResource) {
      const pluginRes = await core.services.host.readAppResource(req.params.uri)
      if (pluginRes) {
        return {
          contents: [
            {
              uri: pluginRes.uri,
              mimeType: pluginRes.mimeType || MCP_APP_MIME,
              text: pluginRes.text,
            },
          ],
        }
      }
    }
    throw new McpError(ErrorCode.InvalidParams, `Unknown resource: ${req.params.uri}`)
  })

  return server
}

export function registerHubMcp(core: Core): void {
  core.tools.register({
    name: 'artifact.show',
    description: 'Show an Epiphany artifact inline using a read-only artifact pass (never the owner cookie).',
    plugin: 'epiphany',
    palette: { title: 'Show artifact', group: 'Artifacts' },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id' },
        version: { type: 'number', description: 'Optional version number (defaults to latest)' },
      },
      required: ['id'],
    },
    handler: (input, ctx) => resolveArtifactForShow(core, input ?? {}, ctx.actor),
  })

  core.app.use('/mcp', requireActor)

  core.app.all('/mcp', async (c) => {
    const actor = c.get('actor')
    const rawHost = c.req.header('x-forwarded-host') ?? c.req.header('host')
    const reqUrl = new URL(c.req.url)
    const proto = c.req.header('x-forwarded-proto') === 'https' || reqUrl.protocol === 'https:' ? 'https' : 'http'
    const origin = rawHost && /^[\w.-]+(:\d+)?$/.test(rawHost) ? `${proto}://${rawHost}` : reqUrl.origin

    // Stateless JSON-response transport per request isolates caller actor cleanly.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    const server = buildHubServer(core, actor, origin)
    await server.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await transport.close().catch(() => {})
      await server.close().catch(() => {})
    }
  })
}
