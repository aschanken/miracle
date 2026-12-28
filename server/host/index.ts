// Host module: plugins as MCP servers, Hub MCP at POST /mcp, Sigil token routes, and host Watchtowers.
import type { Core } from '../core/core.ts'
import { registerHubMcp } from './mcp.ts'
import { registerPlugins, type HostPluginOptions } from './plugins.ts'
import { registerTokenRoutes } from './tokens.ts'
import { createHostWatcher } from './watchtowers.ts'

export async function register(core: Core, opts?: HostPluginOptions): Promise<void> {
  const plugins = await registerPlugins(core, opts)
  registerTokenRoutes(core)
  registerHubMcp(core)
  core.watch.add(createHostWatcher(core.config.dataDir))
  core.services.host = plugins
}
