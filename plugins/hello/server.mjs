// Reference Miracle plugin: a minimal stdio MCP server exposing one tool (`hello.greet`)
// and one MCP App (`ui://hello/panel`, mime `text/html;profile=mcp-app`).
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const APP_URI = 'ui://hello/panel'
const APP_MIME = 'text/html;profile=mcp-app'
const PROTOCOL_VERSION = '2026-01-26'

const PANEL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Hello</title>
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
    background: var(--bg);
    color: var(--fg);
    font-family: var(--mono);
    font-size: 13px;
    line-height: 1.5;
  }
  body { padding: 18px; max-width: 560px; margin: 0 auto; }
  h1 {
    margin: 0 0 12px;
    font-family: var(--serif);
    font-size: 22px;
    font-weight: 400;
    border-bottom: 1px solid var(--rule);
    padding-bottom: 8px;
  }
  .row { display: flex; gap: 8px; margin-bottom: 12px; }
  input {
    flex: 1;
    background: transparent;
    color: var(--fg);
    border: 1px solid var(--rule);
    padding: 7px 10px;
    font: inherit;
  }
  button {
    background: var(--accent);
    color: #efe6d2;
    border: 1px solid var(--accent);
    padding: 7px 14px;
    font: inherit;
    cursor: pointer;
  }
  .out {
    padding: 12px;
    border: 1px solid var(--rule);
    min-height: 44px;
    color: var(--fg);
  }
  .meta { margin-top: 8px; font-size: 11px; color: var(--dim); }
</style>
</head>
<body>
  <h1>Hello</h1>
  <div class="row">
    <input id="who" type="text" placeholder="world" aria-label="Who to greet" />
    <button id="send" type="button">Greet</button>
  </div>
  <div id="out" class="out">Ready.</div>
  <div id="status" class="meta">Connecting to MCP App host…</div>
<script>
(function () {
  var whoEl = document.getElementById('who');
  var sendEl = document.getElementById('send');
  var outEl = document.getElementById('out');
  var statusEl = document.getElementById('status');
  var nextId = 1;
  var pending = {};

  function applyTheme(ctx) {
    if (ctx && (ctx.theme === 'light' || ctx.theme === 'dark')) {
      document.documentElement.dataset.theme = ctx.theme;
    }
  }

  function showResult(result) {
    if (!result || typeof result !== 'object') return;
    if (result.isError) {
      var errText = (result.content && result.content[0] && result.content[0].text) || 'Tool failed.';
      outEl.textContent = errText;
      return;
    }
    var text = result.content && result.content[0] && result.content[0].text;
    if (typeof text === 'string') {
      try {
        var parsed = JSON.parse(text);
        if (parsed && typeof parsed.greeting === 'string') {
          outEl.textContent = parsed.greeting;
          return;
        }
      } catch (_) {}
      outEl.textContent = text;
    }
  }

  function rpc(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params || {} }, '*');
    });
  }

  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
    if (msg.id !== undefined && pending[msg.id]) {
      var h = pending[msg.id];
      delete pending[msg.id];
      if (msg.error) h.reject(new Error(msg.error.message || 'RPC error'));
      else h.resolve(msg.result);
      return;
    }
    if (msg.method === 'ui/notifications/host-context-changed') {
      applyTheme(msg.params);
    } else if (msg.method === 'ui/notifications/tool-input') {
      var args = msg.params && msg.params.arguments;
      if (args && typeof args.name === 'string') whoEl.value = args.name;
    } else if (msg.method === 'ui/notifications/tool-result') {
      showResult(msg.params);
    } else if (msg.method === 'ui/resource-teardown' && msg.id !== undefined) {
      window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
    }
  });

  sendEl.addEventListener('click', function () {
    var name = whoEl.value.trim() || 'world';
    statusEl.textContent = 'Calling greet…';
    rpc('tools/call', { name: 'greet', arguments: { name: name } })
      .then(function (res) {
        showResult(res);
        statusEl.textContent = 'Greeted via MCP App bridge.';
      })
      .catch(function (err) {
        outEl.textContent = err.message;
        statusEl.textContent = 'Error';
      });
  });

  rpc('ui/initialize', {
    protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
    appInfo: { name: 'hello-panel', version: '0.1.0' },
    appCapabilities: {},
  }).then(function (res) {
    applyTheme(res && res.hostContext);
    window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    statusEl.textContent = 'Connected to ' + ((res && res.hostInfo && res.hostInfo.name) || 'host') + '.';
  }).catch(function (err) {
    statusEl.textContent = err.message;
  });
})();
</script>
</body>
</html>
`

const server = new Server(
  { name: 'hello', version: '0.1.0' },
  { capabilities: { tools: {}, resources: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'greet',
      description: 'Return a friendly greeting from the reference Hello plugin.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Who to greet (defaults to world)' },
        },
      },
      annotations: { title: 'Say hello', readOnlyHint: true },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
      },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== 'greet') {
    return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${req.params.name}` }] }
  }
  const who = typeof req.params.arguments?.name === 'string' && req.params.arguments.name.trim()
    ? req.params.arguments.name.trim()
    : 'world'
  return {
    content: [{ type: 'text', text: JSON.stringify({ greeting: `Hello, ${who}!` }) }],
  }
})

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'panel',
      title: 'Hello',
      description: 'Interactive MCP App panel for the reference Hello plugin.',
      mimeType: APP_MIME,
    },
  ],
}))

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new McpError(ErrorCode.InvalidParams, `Unknown resource: ${req.params.uri}`)
  }
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: PANEL_HTML,
      },
    ],
  }
})

await server.connect(new StdioServerTransport())
