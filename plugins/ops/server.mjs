// Host Ops tier-3 Miracle plugin: read-only stdio MCP server + SEP-1865 MCP App (`ui://ops/deck`).
// Exposes host vitals (CPU, RAM, disk, NVIDIA GPU/VRAM), local service probes, Tailscale status,
// and a cross-workspace Git radar across all local repositories.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { cpus, freemem, hostname, loadavg, totalmem, uptime } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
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

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_WORKSPACE_ROOT = resolve(__dirname, '../../..')

const APP_URI = 'ui://ops/deck'
const APP_MIME = 'text/html;profile=mcp-app'
const PROTOCOL_VERSION = '2026-01-26'

const WORKSPACE_DIR = (process.env.MIRACLE_SETTING_WORKSPACE_DIR || '').trim() || DEFAULT_WORKSPACE_ROOT
const HUB_URL = (process.env.MIRACLE_SETTING_HUB_URL || 'http://127.0.0.1:7440').trim().replace(/\/+$/, '')
// Talent is a separate app: a hub that does not use it (or a blank address) probes nothing of it.
const TALENT_URL = process.env.MIRACLE_TALENT === 'off' ? '' : (process.env.MIRACLE_SETTING_TALENT_URL ?? 'http://127.0.0.1:7420').trim().replace(/\/+$/, '')
const LLAMA_URL = (process.env.MIRACLE_SETTING_LLAMA_URL || 'http://127.0.0.1:8091').trim().replace(/\/+$/, '')

async function runCmd(cmd, args, opts = {}) {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      timeout: opts.timeout ?? 4000,
      maxBuffer: 1024 * 1024,
      cwd: opts.cwd,
    })
    return { ok: true, stdout: String(stdout ?? '').trim() }
  } catch (err) {
    return { ok: false, stdout: '', error: err?.message || String(err) }
  }
}

function round1(n) {
  return Math.round(n * 10) / 10
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

function readMemInfo() {
  const totalBytes = totalmem()
  const freeBytes = freemem()
  let availBytes = freeBytes
  let swapTotalBytes = 0
  let swapFreeBytes = 0
  if (existsSync('/proc/meminfo')) {
    try {
      const raw = readFileSync('/proc/meminfo', 'utf8')
      const pickKb = (key) => {
        const m = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm').exec(raw)
        return m ? Number(m[1]) * 1024 : null
      }
      availBytes = pickKb('MemAvailable') ?? freeBytes
      swapTotalBytes = pickKb('SwapTotal') ?? 0
      swapFreeBytes = pickKb('SwapFree') ?? 0
    } catch { /* fallback to os.freemem */ }
  }
  const usedBytes = Math.max(0, totalBytes - availBytes)
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)
  return {
    totalGb: round1(totalBytes / 1073741824),
    usedGb: round1(usedBytes / 1073741824),
    availableGb: round1(availBytes / 1073741824),
    usedPercent: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
    swapTotalGb: round1(swapTotalBytes / 1073741824),
    swapUsedGb: round1(swapUsedBytes / 1073741824),
  }
}

async function collectVitals() {
  const cpuList = cpus()
  const [load1, load5, load15] = loadavg()
  const memory = readMemInfo()

  const disks = []
  const dfRes = await runCmd('df', ['-kP', '/', WORKSPACE_DIR])
  if (dfRes.ok && dfRes.stdout) {
    const seenMounts = new Set()
    for (const line of dfRes.stdout.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 6) continue
      const mount = parts.slice(5).join(' ')
      if (seenMounts.has(mount)) continue
      seenMounts.add(mount)
      const totalKb = Number(parts[1]) || 0
      const usedKb = Number(parts[2]) || 0
      const availKb = Number(parts[3]) || 0
      disks.push({
        filesystem: parts[0],
        mount,
        totalGb: round1(totalKb / 1048576),
        usedGb: round1(usedKb / 1048576),
        availGb: round1(availKb / 1048576),
        usedPercent: totalKb > 0 ? round1((usedKb / totalKb) * 100) : 0,
      })
    }
  }

  const gpus = []
  const smi = await runCmd('nvidia-smi', [
    '--query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw',
    '--format=csv,noheader,nounits',
  ])
  if (smi.ok && smi.stdout) {
    for (const line of smi.stdout.split('\n')) {
      const cols = line.split(',').map((s) => s.trim())
      if (cols.length < 6) continue
      const vramUsedMb = Number(cols[2]) || 0
      const vramTotalMb = Number(cols[3]) || 0
      gpus.push({
        index: Number(cols[0]) || 0,
        name: cols[1],
        vramUsedMb,
        vramTotalMb,
        vramPercent: vramTotalMb > 0 ? round1((vramUsedMb / vramTotalMb) * 100) : 0,
        utilPercent: Number(cols[4]) || 0,
        tempC: Number(cols[5]) || 0,
        powerWatts: Number(cols[6]) || undefined,
      })
    }
  }

  return {
    kind: 'vitals',
    host: hostname(),
    uptimeSeconds: Math.floor(uptime()),
    uptimeHuman: formatDuration(uptime()),
    cpu: {
      model: cpuList[0]?.model?.trim() || 'CPU',
      cores: cpuList.length,
      load1: round1(load1),
      load5: round1(load5),
      load15: round1(load15),
    },
    memory,
    disks,
    gpus,
    checkedAt: new Date().toISOString(),
  }
}

async function probeHttp(name, url) {
  const started = Date.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) })
    const latencyMs = Date.now() - started
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return {
      name,
      url,
      up: res.status < 500,
      status: res.status,
      latencyMs,
      detail: json?.model?.id || json?.data?.[0]?.id || (res.ok ? 'healthy' : `HTTP ${res.status}`),
    }
  } catch (err) {
    return {
      name,
      url,
      up: false,
      status: 0,
      latencyMs: Date.now() - started,
      detail: err?.cause?.code || err?.message || 'unreachable',
    }
  }
}

async function collectServices() {
  const probes = await Promise.all([
    probeHttp('Miracle Hub', `${HUB_URL}/api/auth/state`),
    ...(TALENT_URL ? [probeHttp('Talent Router', `${TALENT_URL}/api/health`)] : []),
    probeHttp('llama.cpp Server', `${LLAMA_URL}/v1/models`),
  ])

  const listening = []
  const ss = await runCmd('ss', ['-tlnH'])
  if (ss.ok && ss.stdout) {
    const seen = new Set()
    for (const line of ss.stdout.split('\n')) {
      const cols = line.trim().split(/\s+/)
      if (cols.length < 4) continue
      const local = cols[3]
      if (seen.has(local)) continue
      seen.add(local)
      listening.push(local)
      if (listening.length >= 25) break
    }
  }

  return {
    kind: 'services',
    probes,
    listening,
    checkedAt: new Date().toISOString(),
  }
}

async function inspectRepo(repoPath, name) {
  const branchRes = await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath })
  if (!branchRes.ok) return null
  const statusRes = await runCmd('git', ['status', '--porcelain'], { cwd: repoPath })
  const logRes = await runCmd('git', ['log', '-1', '--format=%cr|%s'], { cwd: repoPath })
  const aheadRes = await runCmd('git', ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], { cwd: repoPath })

  let modified = 0
  let untracked = 0
  if (statusRes.ok && statusRes.stdout) {
    for (const l of statusRes.stdout.split('\n')) {
      if (!l.trim()) continue
      if (l.startsWith('??')) untracked++
      else modified++
    }
  }

  let behind = 0
  let ahead = 0
  if (aheadRes.ok && aheadRes.stdout) {
    const [b, a] = aheadRes.stdout.split(/\s+/).map((x) => Number(x) || 0)
    behind = b
    ahead = a
  }

  let lastAge = ''
  let lastSubject = ''
  if (logRes.ok && logRes.stdout) {
    const idx = logRes.stdout.indexOf('|')
    if (idx !== -1) {
      lastAge = logRes.stdout.slice(0, idx)
      lastSubject = logRes.stdout.slice(idx + 1).slice(0, 90)
    }
  }

  return {
    name,
    path: repoPath,
    branch: branchRes.stdout || 'HEAD',
    clean: modified === 0 && untracked === 0,
    modified,
    untracked,
    ahead,
    behind,
    lastAge,
    lastSubject,
  }
}

async function collectWorkspaces(customDir) {
  const root = resolve(typeof customDir === 'string' && customDir.trim() ? customDir.trim() : WORKSPACE_DIR)
  const repos = []
  if (existsSync(root)) {
    let entries = []
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      entries = []
    }
    const candidates = []
    if (existsSync(join(root, '.git'))) {
      candidates.push({ path: root, name: root.split('/').pop() || root })
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const sub = join(root, ent.name)
      try {
        if (existsSync(join(sub, '.git')) && statSync(sub).isDirectory()) {
          candidates.push({ path: sub, name: ent.name })
        }
      } catch { /* skip unreadable */ }
      if (candidates.length >= 24) break
    }
    const inspected = await Promise.all(candidates.map((c) => inspectRepo(c.path, c.name)))
    for (const item of inspected) {
      if (item) repos.push(item)
    }
  }
  repos.sort((a, b) => Number(a.clean) - Number(b.clean) || a.name.localeCompare(b.name))
  return {
    kind: 'workspaces',
    root,
    total: repos.length,
    dirtyCount: repos.filter((r) => !r.clean).length,
    unpushedCount: repos.filter((r) => r.ahead > 0).length,
    repos,
    checkedAt: new Date().toISOString(),
  }
}

async function collectTailnet() {
  const ts = await runCmd('tailscale', ['status', '--json'])
  if (!ts.ok || !ts.stdout) {
    return {
      kind: 'tailnet',
      installed: false,
      online: false,
      detail: 'Tailscale CLI not available or not connected.',
      peers: [],
      checkedAt: new Date().toISOString(),
    }
  }
  try {
    const data = JSON.parse(ts.stdout)
    const self = data.Self || {}
    const peersObj = data.Peer || {}
    const peers = Object.values(peersObj).slice(0, 20).map((p) => ({
      hostName: p.HostName || p.DNSName || 'peer',
      dnsName: String(p.DNSName || '').replace(/\.$/, ''),
      ips: Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs : [],
      os: p.OS || '',
      online: Boolean(p.Online),
      active: Boolean(p.Active),
    }))
    peers.sort((a, b) => Number(b.online) - Number(a.online) || a.hostName.localeCompare(b.hostName))
    return {
      kind: 'tailnet',
      installed: true,
      online: data.BackendState === 'Running',
      backendState: data.BackendState || 'Unknown',
      selfHost: self.HostName || hostname(),
      selfDns: String(self.DNSName || '').replace(/\.$/, ''),
      selfIps: Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [],
      magicDnsSuffix: data.MagicDNSSuffix || '',
      peersOnline: peers.filter((p) => p.online).length,
      peersTotal: peers.length,
      peers,
      checkedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      kind: 'tailnet',
      installed: true,
      online: false,
      detail: err?.message || 'Failed to parse tailscale status',
      peers: [],
      checkedAt: new Date().toISOString(),
    }
  }
}

const DECK_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Host Ops Mission Deck</title>
<style>
  :root {
    --void: #070607;
    --pitch: #0d0b0c;
    --ash: #151112;
    --char: #241d1f;
    --seam: #3a3032;
    --bone: #efe6d2;
    --bone-2: #c2b8a2;
    --bone-3: #8b8172;
    --bone-4: #5a5248;
    --bright: #ffffff;
    --blood: #b3261e;
    --ember: #e4482f;
    --gilt: #c9a24a;
    --display: "Cormorant Unicase", "Cormorant Garamond", "Palatino Linotype", Georgia, serif;
    --body: "Spectral", "Iowan Old Style", Georgia, serif;
    --mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color-scheme: dark;
  }
  :root[data-theme="light"] {
    --void: #f4f5f8;
    --pitch: #ffffff;
    --ash: #ffffff;
    --char: #e9ecf2;
    --seam: #d6dae3;
    --bone: #151821;
    --bone-2: #3a4152;
    --bone-3: #636c80;
    --bone-4: #8d95a6;
    --bright: #0b0d12;
    --blood: #2f55e6;
    --ember: #c9302f;
    --gilt: #14804f;
    --display: system-ui, -apple-system, "Segoe UI", sans-serif;
    --body: system-ui, -apple-system, "Segoe UI", sans-serif;
    color-scheme: light;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background-color: var(--void); color: var(--bone);
    font: 400 13px/1.48 var(--body);
    -webkit-font-smoothing: antialiased;
  }
  body {
    padding: 18px 20px 30px;
    max-width: 1020px;
    margin: 0 auto;
    background-image: radial-gradient(760px 400px at 88% -8%, rgba(179, 38, 30, 0.13), transparent 62%);
  }
  :root[data-theme="light"] body { background-image: none; }
  header {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: 12px; border-bottom: 1px solid var(--seam); padding-bottom: 11px; margin-bottom: 15px;
  }
  h1 {
    margin: 0;
    font: 500 1.45rem/1.15 var(--display);
    letter-spacing: 0.08em;
    color: var(--bright);
  }
  :root[data-theme="light"] h1 { letter-spacing: -0.01em; font-weight: 650; }
  .sub { font: 400 11px var(--mono); color: var(--bone-3); margin-top: 3px; }
  button {
    background: var(--ash); color: var(--bone); border: 1px solid var(--seam);
    padding: 5px 12px; font: 500 0.68rem var(--display); letter-spacing: 0.14em;
    text-transform: uppercase; cursor: pointer; border-radius: 2px;
  }
  :root[data-theme="light"] button { letter-spacing: 0.03em; border-radius: 6px; }
  button:hover { border-color: var(--ember); background: var(--char); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 10px; margin-bottom: 15px; }
  .card {
    position: relative;
    background: linear-gradient(180deg, rgba(21, 17, 18, 0.92), rgba(13, 11, 12, 0.94));
    border: 1px solid var(--seam);
    outline: 1px dashed rgba(239, 230, 210, 0.11);
    outline-offset: -5px;
    border-radius: 3px;
    padding: 11px 13px;
  }
  :root[data-theme="light"] .card { background: var(--ash); outline: none; border-radius: 8px; }
  .card::before, .card::after {
    content: ""; position: absolute; width: 7px; height: 7px; opacity: 0.5; pointer-events: none;
    background:
      linear-gradient(var(--blood), var(--blood)) center / 1px 100% no-repeat,
      linear-gradient(var(--blood), var(--blood)) center / 100% 1px no-repeat;
  }
  .card::before { top: -4px; left: -4px; } .card::after { bottom: -4px; right: -4px; }
  :root[data-theme="light"] .card::before, :root[data-theme="light"] .card::after { content: none; }
  .k { font: 500 0.62rem var(--display); text-transform: uppercase; letter-spacing: 0.16em; color: var(--bone-3); }
  .v { font: 500 1.25rem var(--body); color: var(--bright); margin: 3px 0; font-variant-numeric: tabular-nums; }
  .bar { height: 5px; background: var(--char); margin-top: 7px; overflow: hidden; border-radius: 2px; }
  .fill { height: 100%; background: linear-gradient(90deg, var(--blood), var(--gilt)); }
  h2 {
    display: flex; align-items: center; gap: 8px;
    font: 500 0.74rem var(--display); letter-spacing: 0.18em; text-transform: uppercase;
    color: var(--bone-2); margin: 18px 0 9px;
  }
  h2::before { content: "✠"; color: var(--blood); }
  :root[data-theme="light"] h2::before { content: none; }
  h2::after { content: ""; flex: 1; height: 1px; background: linear-gradient(90deg, var(--seam), transparent); }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(58, 48, 50, 0.5); }
  th { font: 500 0.6rem var(--display); letter-spacing: 0.15em; text-transform: uppercase; color: var(--bone-3); }
  td.sub, .mono { font-family: var(--mono); font-size: 11.5px; }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 1px 7px; border: 1px solid currentColor;
    font: 600 0.6rem var(--mono); letter-spacing: 0.08em; text-transform: uppercase; border-radius: 2px;
  }
  .ok { color: var(--gilt); }
  .warn { color: var(--ember); }
  .bad { color: #fff; background: var(--blood); border-color: var(--blood); }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Host Ops Mission Deck</h1>
      <div id="status" class="sub">Connecting to Miracle MCP App bridge…</div>
    </div>
    <button id="refresh" type="button">Refresh Deck</button>
  </header>

  <div id="vitals" class="grid"></div>
  <div id="gpus"></div>
  <div id="services"></div>
  <div id="workspaces"></div>
  <div id="tailnet"></div>

<script>
(function () {
  var statusEl = document.getElementById('status');
  var refreshEl = document.getElementById('refresh');
  var state = { vitals: null, services: null, workspaces: null, tailnet: null };
  var nextId = 1;
  var pending = {};

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function applyTheme(ctx) {
    if (ctx && (ctx.theme === 'light' || ctx.theme === 'dark')) {
      document.documentElement.dataset.theme = ctx.theme;
    }
  }

  function rpc(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params || {} }, '*');
    });
  }

  function render() {
    var v = state.vitals;
    if (v) {
      var disk0 = (v.disks && v.disks[0]) || { usedPercent: 0, usedGb: 0, totalGb: 0, mount: '/' };
      document.getElementById('vitals').innerHTML =
        '<div class="card"><div class="k">Host & Uptime</div><div class="v">' + esc(v.host) + '</div><div class="sub">Up ' + esc(v.uptimeHuman) + '</div></div>' +
        '<div class="card"><div class="k">CPU Load (' + esc(v.cpu.cores) + ' cores)</div><div class="v">' + esc(v.cpu.load1) + ' / ' + esc(v.cpu.load5) + '</div><div class="sub">' + esc(v.cpu.model.slice(0, 34)) + '</div></div>' +
        '<div class="card"><div class="k">Memory</div><div class="v">' + esc(v.memory.usedGb) + ' / ' + esc(v.memory.totalGb) + ' GB</div><div class="bar"><div class="fill" style="width:' + Math.min(100, v.memory.usedPercent) + '%"></div></div></div>' +
        '<div class="card"><div class="k">Disk (' + esc(disk0.mount) + ')</div><div class="v">' + esc(disk0.usedGb) + ' / ' + esc(disk0.totalGb) + ' GB</div><div class="bar"><div class="fill" style="width:' + Math.min(100, disk0.usedPercent) + '%"></div></div></div>';

      if (v.gpus && v.gpus.length) {
        document.getElementById('gpus').innerHTML = '<h2>GPU Accelerators</h2><div class="grid">' +
          v.gpus.map(function (g) {
            return '<div class="card"><div class="k">GPU ' + g.index + ' · ' + esc(g.name) + '</div>' +
              '<div class="v">' + g.vramUsedMb + ' / ' + g.vramTotalMb + ' MB VRAM</div>' +
              '<div class="sub">Util ' + g.utilPercent + '% · Temp ' + g.tempC + '°C</div>' +
              '<div class="bar"><div class="fill" style="width:' + Math.min(100, g.vramPercent) + '%"></div></div></div>';
          }).join('') + '</div>';
      }
    }

    if (state.services && state.services.probes) {
      document.getElementById('services').innerHTML = '<h2>Local Services</h2><table><thead><tr><th>Service</th><th>URL</th><th>Status</th><th>Detail</th></tr></thead><tbody>' +
        state.services.probes.map(function (p) {
          return '<tr><td>' + esc(p.name) + '</td><td class="sub">' + esc(p.url) + '</td><td><span class="pill ' + (p.up ? 'ok' : 'bad') + '">' + (p.up ? 'UP ' + p.latencyMs + 'ms' : 'DOWN') + '</span></td><td>' + esc(p.detail) + '</td></tr>';
        }).join('') + '</tbody></table>';
    }

    if (state.workspaces && state.workspaces.repos) {
      document.getElementById('workspaces').innerHTML = '<h2>Workspace Git Radar (' + esc(state.workspaces.root) + ')</h2><table><thead><tr><th>Repository</th><th>Branch</th><th>Working Tree</th><th>Sync</th><th>Latest Commit</th></tr></thead><tbody>' +
        state.workspaces.repos.map(function (r) {
          var wt = r.clean ? '<span class="pill ok">clean</span>' : '<span class="pill warn">' + r.modified + ' mod · ' + r.untracked + ' new</span>';
          var sync = (r.ahead ? '↑' + r.ahead + ' ' : '') + (r.behind ? '↓' + r.behind : '') || '—';
          return '<tr><td><strong>' + esc(r.name) + '</strong></td><td>' + esc(r.branch) + '</td><td>' + wt + '</td><td>' + esc(sync) + '</td><td class="sub">' + esc(r.lastAge ? r.lastAge + ' — ' + r.lastSubject : '') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }

    if (state.tailnet) {
      var t = state.tailnet;
      document.getElementById('tailnet').innerHTML = '<h2>Tailnet Mesh</h2><div class="sub">' +
        (t.online
          ? 'Connected as <strong>' + esc(t.selfDns || t.selfHost) + '</strong> (' + esc((t.selfIps || []).join(', ')) + ') · ' + t.peersOnline + '/' + t.peersTotal + ' peers online'
          : esc(t.detail || t.backendState || 'Offline')) +
        '</div>';
    }
  }

  function ingestResult(result) {
    if (!result || result.isError) return;
    var text = result.content && result.content[0] && result.content[0].text;
    if (typeof text !== 'string') return;
    try {
      var data = JSON.parse(text);
      if (data && data.kind && Object.prototype.hasOwnProperty.call(state, data.kind)) {
        state[data.kind] = data;
        render();
      }
    } catch (_) {}
  }

  function refreshAll() {
    statusEl.textContent = 'Refreshing host telemetry…';
    Promise.all([
      rpc('tools/call', { name: 'vitals', arguments: {} }).then(ingestResult),
      rpc('tools/call', { name: 'services', arguments: {} }).then(ingestResult),
      rpc('tools/call', { name: 'workspaces', arguments: {} }).then(ingestResult),
      rpc('tools/call', { name: 'tailnet', arguments: {} }).then(ingestResult),
    ]).then(function () {
      statusEl.textContent = 'Live · updated ' + new Date().toLocaleTimeString();
    }).catch(function (err) {
      statusEl.textContent = 'Telemetry error: ' + err.message;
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
    } else if (msg.method === 'ui/notifications/tool-result') {
      ingestResult(msg.params);
    } else if (msg.method === 'ui/resource-teardown' && msg.id !== undefined) {
      window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
    }
  });

  refreshEl.addEventListener('click', refreshAll);

  rpc('ui/initialize', {
    protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
    appInfo: { name: 'host-ops-deck', version: '0.1.0' },
    appCapabilities: {},
  }).then(function (res) {
    applyTheme(res && res.hostContext);
    window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    refreshAll();
  }).catch(function (err) {
    statusEl.textContent = err.message;
  });
})();
</script>
</body>
</html>
`

const server = new Server(
  { name: 'ops', version: '0.1.0' },
  { capabilities: { tools: {}, resources: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'vitals',
      description: 'Read this host’s CPU load, RAM/swap, disk usage, uptime, and NVIDIA GPU/VRAM utilization and temperature.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Host & GPU Vitals', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'services',
      description: 'Probe local infrastructure endpoints (Miracle, llama.cpp, and Talent where the hub uses it) and summarize listening TCP ports on this host.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Local Services & Ports', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'workspaces',
      description: 'Scan all Git repositories in the local workspace root for current branches, uncommitted changes, untracked files, and unpushed commits.',
      inputSchema: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Optional workspace directory override' },
        },
      },
      annotations: { title: 'Cross-Workspace Git Radar', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'tailnet',
      description: 'Read Tailscale tailnet status, self DNS/IPs, and online peer devices.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Tailnet Mesh Status', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name
  let payload
  if (name === 'vitals') payload = await collectVitals()
  else if (name === 'services') payload = await collectServices()
  else if (name === 'workspaces') payload = await collectWorkspaces(req.params.arguments?.dir)
  else if (name === 'tailnet') payload = await collectTailnet()
  else {
    return { isError: true, content: [{ type: 'text', text: `Unknown ops tool: ${name}` }] }
  }
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
})

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'deck',
      title: 'Host Ops Mission Deck',
      description: 'Interactive MCP App mission deck for host CPU/RAM/GPU vitals, local services, Tailscale mesh, and cross-workspace Git radar.',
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
        text: DECK_HTML,
      },
    ],
  }
})

await server.connect(new StdioServerTransport())
