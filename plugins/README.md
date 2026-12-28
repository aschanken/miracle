# Miracle Plugins

A plugin is a directory containing `plugin.yaml`. Bundled plugins live in `plugins/<id>/`; machine-specific plugins live in `plugins/local/<id>/` (gitignored). Bad manifests never crash Miracle — they appear in Host as `down` with a plain-English error.

## The three tiers

1. **Tier 1 (manifest only):** Links an external service into Host and Watchtowers without spawning a process. See `plugins/examples/lantern/`.
2. **Tier 2 (MCP backend):** Runs a stdio or Streamable HTTP MCP server. Miracle calls `listTools()` and registers each tool as `<plugin>.<tool>` in `core.tools`, making it available to the Hub MCP (`POST /mcp`), the `⌘K` palette, and coordinators. Crashed stdio processes restart with `1s → 5s → 30s → down` backoff. See `plugins/hello/`.
3. **Tier 3 (UI panel):** Adds static files under `panel/` (starting with `panel/index.html`), served at `/plugins/<id>/panel/` with a strict CSP and framed in `<iframe sandbox="allow-scripts allow-forms">`. See `plugins/examples/talent/`.

## Manifest reference (`plugin.yaml`)

```yaml
id: myplugin              # Required. Letters, digits, - or _ (1–64 chars).
name: My Plugin           # Display name (defaults to id).
description: What it does # Plain sentence shown on the Host page.
tier: 3                   # 1, 2, or 3 (default 1).
enabled: true             # Optional initial state before toggled in UI (default true).

rail:                     # Optional sidebar/card icon hint.
  label: My Plugin
  glyph: flame            # Optional icon name.

settings:                 # Relative keys; registered as <id>.<key> under group <id>.
  - key: url              # Exposed to stdio as MIRACLE_SETTING_URL (UPPER_SNAKE).
    label: Service URL    # Shown in Settings.
    description: Where the service answers on this machine.
    type: string          # string | text | number | boolean | select
    default: "http://127.0.0.1:8080"
    # Optional constraints: options: [{value, label}], min, max, unit, pattern, restart

secrets:                  # Stored in the Ark (Settings), never in plugin.yaml.
  - OPTIONAL_KEY          # Shorthand: injected into stdio env if set; starts anyway.
  - name: API_TOKEN       # Object form: required: true holds the plugin off until set.
    required: true
    description: Bearer token for the remote API.

mcp:                      # Tier 2/3 backend: set either command (stdio) OR url (HTTP).
  command: node
  args: [server.mjs]
  env:
    SERVICE_URL: "${settings.url}" # ${settings.<key>} works in env, args, url, headers, watch, panel.
# Or Streamable HTTP:
# mcp:
#   url: "${settings.url}/mcp"
#   headers:
#     Authorization: "Bearer ${API_TOKEN}" # ${SECRET} substitutes from Ark.

gated:                    # Tool names (short or full) restricted to owners (OYAU).
  - delete_item           # MCP annotations.destructiveHint: true also gates a tool.

watch:                    # HTTP GET health checks (2s timeout) shown in Watchtowers.
  - id: myplugin          # Entries whose ${settings.<key>} is empty are skipped;
    label: My Plugin      # a tier-1 plugin with all watches empty reads off ("Set its address in Settings.").
    url: "${settings.url}/health"
    group: plugins        # host | models | tunnels | plugins (default plugins).

panel: /plugins/myplugin/panel/ # Tier 3 iframe URL (defaults to /plugins/<id>/panel/ if panel/ exists).
```

Changing a plugin's setting or Ark secret automatically restarts that plugin and re-applies its watch entries (logged on the Scroll).

## Panel bridge (`postMessage`)

Tier-3 panels run inside `<iframe sandbox="allow-scripts allow-forms">` (opaque origin) and call hub tools through `window.parent.postMessage`:

- **Panel → shell:** `{ type: 'tool', name: 'talent.status', args: {}, id: 'req-1' }`
- **Shell → panel:** `{ id: 'req-1', ok: true, result: ... }` or `{ id: 'req-1', ok: false, error: '...' }`

The shell forwards `type: 'tool'` to `POST /api/tools/:name/call` with the signed-in user's session cookie, so `core.tools.call` still enforces the owner check (`isOwner`) for every gated tool on the server. Avoid `window.confirm()` / `window.alert()` inside panels (blocked in sandboxed frames); use inline confirmation UI instead.

## Reloading without a restart

After adding, editing, or removing a plugin in `plugins/` or `plugins/local/`:

- **HTTP (owners only):** `POST /api/plugins/reload`
- **Palette / MCP (gated):** `host.reload`

Reload hashes each `plugin.yaml`, starts new plugins, stops and unregisters removed ones (cleaning up their tools and settings), restarts only plugins whose manifest changed, leaves everything else running, and writes one line to the Scroll.

## From `plugins/hello` to your own plugin (10 steps)

1. Copy `plugins/hello/` to `plugins/local/mytool/`.
2. Edit `plugin.yaml`: set `id`, `name`, `description`, and add a `settings:` entry (e.g. `url`).
3. If your backend needs an API key, add `secrets: [{ name: MY_KEY, required: true }]`.
4. Add a `watch:` entry pointing at `${settings.url}/health` so Watchtowers tracks it.
5. In `server.mjs`, read `process.env.MIRACLE_SETTING_URL` and `process.env.MY_KEY`.
6. Replace `greet` in `ListToolsRequestSchema` and `CallToolRequestSchema` with your tools.
7. Mark any destructive or undoable tool with `annotations: { destructiveHint: true }` (and list it under `gated:`).
8. If you want a dedicated UI, set `tier: 3`, add `panel/index.html`, and call your tools over the `postMessage` bridge.
9. Run `host.reload` (or `POST /api/plugins/reload`) — Miracle loads it live without restarting.
10. Open Settings to fill in its settings and Ark secrets; saving restarts the plugin automatically.
