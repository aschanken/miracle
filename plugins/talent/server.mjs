// Talent tier-3 Miracle plugin: read-only stdio MCP server + SEP-1865 MCP App (`ui://talent/deck`).
// Exposes read-only tools (`deck`, `glance`, `pathways`, `circuits` -> registered as `talent.*`)
// and renders the interactive Talent Mission Deck showing live Qwen 4 profile, VRAM gauge,
// tok/s sparkbar, active lease, FLARE GPU baton status, Pathway Oracle gauges, and Dynamo circuits.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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

const APP_URI = 'ui://talent/deck'
const APP_MIME = 'text/html;profile=mcp-app'
const PROTOCOL_VERSION = '2026-01-26'

const TALENT_URL = (process.env.MIRACLE_SETTING_TALENT_URL || process.env.MIRACLE_SETTING_URL || process.env.TALENT_URL || 'http://127.0.0.1:7420')
  .trim()
  .replace(/\/+$/, '')
const LLAMA_URL = (process.env.MIRACLE_SETTING_LLAMA_URL || 'http://127.0.0.1:8091')
  .trim()
  .replace(/\/+$/, '')
const WORKSPACE_DIR = (process.env.MIRACLE_SETTING_WORKSPACE_DIR || '').trim() || DEFAULT_WORKSPACE_ROOT
const TOKEN = (process.env.TALENT_TOKEN || '').trim()

// Rolling tok/s samples kept in-memory by the stdio daemon for the Mission Deck sparkbar
const tpsHistory = []
const MAX_TPS_SAMPLES = 20

function recordTpsSample(tps) {
  if (typeof tps === 'number' && Number.isFinite(tps) && tps >= 0) {
    tpsHistory.push({ ts: new Date().toISOString(), tps: Math.round(tps * 10) / 10 })
    if (tpsHistory.length > MAX_TPS_SAMPLES) tpsHistory.splice(0, tpsHistory.length - MAX_TPS_SAMPLES)
  }
}

function authHeaders() {
  const h = {}
  if (TOKEN) h.authorization = `Bearer ${TOKEN}`
  return h
}

async function fetchJsonSafe(url, timeoutMs = 3500) {
  try {
    const res = await fetch(url, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    const data = text ? JSON.parse(text) : null
    return { ok: res.ok, status: res.status, data }
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err?.cause?.code || err?.message || 'unreachable' }
  }
}

async function queryLocalNvidiaSmi() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw',
      '--format=csv,noheader,nounits',
    ], { timeout: 2500, maxBuffer: 256 * 1024 })
    const first = String(stdout ?? '').trim().split('\n')[0]
    if (!first) return null
    const cols = first.split(',').map((s) => s.trim())
    if (cols.length < 5) return null
    return {
      name: cols[0],
      vramUsedMiB: Number(cols[1]) || 0,
      vramTotalMiB: Number(cols[2]) || 0,
      utilPct: Number(cols[3]) || 0,
      tempC: Number(cols[4]) || 0,
      powerW: Number(cols[5]) || null,
    }
  } catch {
    return null
  }
}

async function collectGlance() {
  const [healthRes, sysRes, llamaRes] = await Promise.all([
    fetchJsonSafe(`${TALENT_URL}/api/health`, 3000),
    fetchJsonSafe(`${TALENT_URL}/api/systems`, 4000),
    fetchJsonSafe(`${LLAMA_URL}/v1/models`, 2000),
  ])

  const health = healthRes.data || {}
  const snap = sysRes.data?.snap || sysRes.data || {}
  const llama = snap.llama || {}
  const hostGpu = snap.host?.gpu || (await queryLocalNvidiaSmi())
  const llamaModelId = llamaRes.data?.data?.[0]?.id || null

  const activeProfileObj = Array.isArray(llama.profiles)
    ? llama.profiles.find((p) => p && (p.active || p.id === llama.profile))
    : null

  const tgTps = llama.metrics?.tgTps ?? snap.tokPerSec ?? health.tokPerSec ?? null
  const ppTps = llama.metrics?.ppTps ?? null
  if (typeof tgTps === 'number') recordTpsSample(tgTps)

  const standby = Boolean(snap.standby || llama.standby || llama.phase === 'standby' || snap.mode === 'standby')
  const comfyHoldsGpu = Boolean(
    snap.flare?.holdsGpu ||
    snap.comfy?.holdsGpu ||
    snap.gpuOwner === 'comfy' ||
    snap.gpuOwner === 'flare' ||
    hostGpu?.parts?.some?.((p) => /comfy|flare/i.test(String(p.who || p.label || '')) && (p.mib || 0) > 1024),
  )
  const lentTo = snap.lentTo || llama.lentTo || (snap.gpuOwner === 'lipservice' ? 'Lip Service' : null)

  let baton = 'ready'
  if (!healthRes.ok && !sysRes.ok) baton = 'offline'
  else if (standby) baton = 'standby'
  else if (comfyHoldsGpu) baton = 'flare'
  else if (lentTo) baton = 'lent'
  else if (llama.phase === 'loading' || llama.phase === 'switching') baton = llama.phase
  else if (!llamaRes.ok && llama.phase === 'stopped') baton = 'stopped'

  const rawLease = snap.lease || health.lease || null
  const lease = rawLease && typeof rawLease === 'object' && (rawLease.holder || rawLease.owner)
    ? {
        holder: String(rawLease.holder || rawLease.owner),
        profile: String(rawLease.profile || llama.profile || health.model || 'default'),
        expiresAt: rawLease.expiresAt || null,
      }
    : null

  const findings = Array.isArray(snap.doctor?.findings)
    ? snap.doctor.findings.slice(0, 8).map((f) => ({
        id: f.id,
        severity: f.severity || 'info',
        title: f.title || f.id,
        component: f.component || null,
      }))
    : []

  return {
    kind: 'glance',
    up: Boolean(healthRes.ok || sysRes.ok),
    ok: Boolean(health.ok ?? sysRes.ok),
    talentUrl: TALENT_URL,
    baton,
    local: {
      engine: llamaRes.ok ? 'llama.cpp' : (llama.engine || 'llama.cpp'),
      profile: llama.profile || health.model?.id || health.model || llamaModelId || 'unloaded',
      vision: Boolean(activeProfileObj?.vision ?? llama.vision ?? /vl|vision|mmproj/i.test(String(llama.profile || llamaModelId || ''))),
      parallel: llama.totalSlots ?? llama.parallel ?? null,
      ctxSize: llama.nCtx ?? llama.running?.ctx ?? activeProfileObj?.ctx ?? null,
      tokPerSec: typeof tgTps === 'number' ? Math.round(tgTps * 10) / 10 : null,
      ppTokPerSec: typeof ppTps === 'number' ? Math.round(ppTps * 10) / 10 : null,
      busySlots: Array.isArray(llama.slots) ? llama.slots.filter((s) => s?.busy).length : 0,
      totalSlots: Array.isArray(llama.slots) ? llama.slots.length : (llama.totalSlots ?? null),
      standby,
      comfyHoldsGpu,
      lentTo,
    },
    gpu: hostGpu
      ? {
          name: hostGpu.name || 'GPU',
          vramUsedMiB: hostGpu.vramUsedMiB ?? null,
          vramTotalMiB: hostGpu.vramTotalMiB ?? null,
          utilPct: hostGpu.utilPct ?? null,
          tempC: hostGpu.tempC ?? null,
          powerW: hostGpu.powerW ?? null,
          spill: hostGpu.spill || null,
        }
      : null,
    lease,
    tpsHistory: tpsHistory.slice(),
    doctor: {
      worst: snap.worst || 'ok',
      faults: snap.faults ?? 0,
      warns: snap.warns ?? 0,
      findings,
    },
    checkedAt: new Date().toISOString(),
  }
}

async function collectPathways() {
  const [pwRes, sysRes] = await Promise.all([
    fetchJsonSafe(`${TALENT_URL}/api/pathways`, 3500),
    fetchJsonSafe(`${TALENT_URL}/api/systems`, 3500),
  ])

  const snap = sysRes.data?.snap || sysRes.data || null
  const raw = pwRes.data?.pathways || (pwRes.ok ? pwRes.data : null) || snap?.pathways || snap?.route || null
  const accounts = Array.isArray(snap?.accounts) ? snap.accounts : []
  const findAcct = (id) => accounts.find((a) => a && a.id === id) || null

  const hasSnapPathways = Boolean(accounts.length || snap?.claude || snap?.deepseekRoute || snap?.grok || snap?.antigravity)
  if ((!raw || typeof raw !== 'object') && !hasSnapPathways) {
    return {
      kind: 'pathways',
      up: Boolean(pwRes.ok || sysRes.ok),
      pathways: null,
      detail: pwRes.error || sysRes.error || 'Pathway Oracle telemetry not reported by Talent.',
      checkedAt: new Date().toISOString(),
    }
  }

  const clAcct = findAcct('claude')
  const cl = raw?.claude || raw?.anthropic || snap?.claude || clAcct || null
  const dsAcct = findAcct('deepseek')
  const ds = raw?.deepseek || snap?.deepseekRoute || dsAcct || null
  const orAcct = findAcct('openrouter')
  const or = raw?.openrouter || orAcct || null
  const gkAcct = findAcct('grok')
  const gk = raw?.grok || snap?.grok || gkAcct || null
  const agy = raw?.antigravity || raw?.agy || snap?.antigravity || null

  const windows = Array.isArray(cl?.windows) ? cl.windows : (Array.isArray(clAcct?.windows) ? clAcct.windows : [])
  const findWinPct = (re) => {
    const w = windows.find((x) => re.test(String(x?.label ?? x?.name ?? x?.id ?? '')))
    const v = w?.pct ?? w?.usedPct ?? w?.percent
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  }
  const winReset = windows.find((x) => x?.resetAt || x?.resetsAt)

  const dsMoney = ds?.balance ?? dsAcct?.money?.balance ?? dsAcct?.money?.remainingUsd ?? (typeof dsAcct?.money === 'string' ? dsAcct.money : null)
  const orMoney = or?.remainingUsd ?? or?.balanceUsd ?? orAcct?.money?.remainingUsd ?? orAcct?.money?.remaining ?? orAcct?.money?.balance ?? null

  return {
    kind: 'pathways',
    up: true,
    pathways: {
      claude: cl
        ? {
            preferred: cl.preferred ?? cl.mode ?? clAcct?.plan ?? null,
            live: cl.live ?? cl.active ?? cl.route ?? null,
            fiveHourPct: cl.fiveHourPct ?? cl.pct5h ?? findWinPct(/5\s*h|five|session/i),
            sevenDayPct: cl.sevenDayPct ?? cl.pct7d ?? findWinPct(/7\s*d|week|seven/i),
            resetAt: cl.resetAt ?? winReset?.resetAt ?? winReset?.resetsAt ?? null,
            apiCreditUsd: cl.apiCreditUsd ?? cl.creditUsd ?? cl.api?.creditUsd ?? null,
            tripped: Boolean(cl.tripped || cl.stalled),
          }
        : null,
      deepseek: ds
        ? {
            order: ds.order ?? null,
            live: ds.live ?? ds.active ?? null,
            balance: dsMoney,
          }
        : null,
      openrouter: or
        ? {
            remainingUsd: typeof orMoney === 'number' ? orMoney : null,
            note: orAcct?.note ?? or?.note ?? null,
          }
        : null,
      grok: gk
        ? {
            signedIn: Boolean(gk.signedIn ?? gk.ready ?? gk.available ?? gk.enabled),
            runsToday: gk.runsToday ?? null,
            status: gk.status ?? gkAcct?.status ?? null,
          }
        : null,
      antigravity: agy
        ? {
            signedIn: Boolean(agy.signedIn ?? agy.ready ?? agy.available ?? agy.enabled),
            runsToday: agy.runsToday ?? null,
            status: agy.status ?? null,
          }
        : null,
    },
    checkedAt: new Date().toISOString(),
  }
}

function parseCircuitYamlQuick(filePath, projectName, slug) {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const st = statSync(filePath)
    const nameMatch = /^name:\s*["']?([^"'\r\n]+)["']?/m.exec(raw)
    const descMatch = /^description:\s*["']?([^"'\r\n]+)["']?/m.exec(raw)
    const blockMatches = raw.match(/^\s*-\s+id:\s*/gm)
    const edgeMatches = raw.match(/^\s*-\s+from:\s*/gm)
    return {
      project: projectName,
      slug,
      name: nameMatch ? nameMatch[1].trim() : slug,
      description: descMatch ? descMatch[1].trim() : '',
      blocks: blockMatches ? blockMatches.length : 0,
      edges: edgeMatches ? edgeMatches.length : 0,
      file: `.project/circuits/${slug}.yaml`,
      updatedAt: st.mtime.toISOString(),
    }
  } catch {
    return null
  }
}

function scanWorkspaceCircuits(rootDir) {
  const found = []
  if (!existsSync(rootDir)) return found
  const candidates = []
  if (existsSync(join(rootDir, '.project', 'circuits'))) {
    candidates.push({ name: rootDir.split('/').pop() || 'workspace', dir: join(rootDir, '.project', 'circuits') })
  }
  try {
    for (const ent of readdirSync(rootDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const cDir = join(rootDir, ent.name, '.project', 'circuits')
      if (existsSync(cDir)) candidates.push({ name: ent.name, dir: cDir })
      if (candidates.length >= 30) break
    }
  } catch { /* ignore unreadable dirs */ }

  for (const c of candidates) {
    try {
      for (const f of readdirSync(c.dir)) {
        if (!/\.ya?ml$/i.test(f)) continue
        const slug = f.replace(/\.ya?ml$/i, '')
        const parsed = parseCircuitYamlQuick(join(c.dir, f), c.name, slug)
        if (parsed) found.push(parsed)
      }
    } catch { /* ignore */ }
  }
  found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return found
}

async function collectCircuits(customDir) {
  const root = resolve(typeof customDir === 'string' && customDir.trim() ? customDir.trim() : WORKSPACE_DIR)
  const circuits = scanWorkspaceCircuits(root)
  const dynRes = await fetchJsonSafe(`${TALENT_URL}/api/dynamo/sessions`, 2500)
  const rawSessions = Array.isArray(dynRes.data?.sessions) ? dynRes.data.sessions : Array.isArray(dynRes.data) ? dynRes.data : []
  const sessions = rawSessions.slice(0, 12).map((s) => ({
    id: s.id || s.session || 'session',
    title: s.title || s.name || s.slug || 'Dynamo run',
    state: s.state || s.status || 'unknown',
    round: s.round ?? s.lap ?? null,
    maxRounds: s.maxRounds ?? null,
    spendUsd: s.spendUsd ?? null,
  }))
  return {
    kind: 'circuits',
    root,
    circuits,
    sessions,
    checkedAt: new Date().toISOString(),
  }
}

async function collectDeck() {
  const [glance, pathways, circuits] = await Promise.all([
    collectGlance(),
    collectPathways(),
    collectCircuits(),
  ])
  return {
    kind: 'deck',
    glance,
    pathways,
    circuits,
    checkedAt: new Date().toISOString(),
  }
}

const DECK_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Talent Mission Deck</title>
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
    font: 400 13.5px/1.5 var(--body);
    -webkit-font-smoothing: antialiased;
  }
  body {
    padding: 18px 22px 32px;
    max-width: 1060px;
    margin: 0 auto;
    background-image: radial-gradient(760px 420px at 86% -10%, rgba(179, 38, 30, 0.14), transparent 64%);
  }
  :root[data-theme="light"] body { background-image: none; }
  header {
    display: flex; align-items: baseline; justify-content: space-between;
    flex-wrap: wrap; gap: 12px;
    border-bottom: 1px solid var(--seam); padding-bottom: 11px; margin-bottom: 16px;
  }
  h1 {
    margin: 0;
    font: 500 1.48rem/1.15 var(--display);
    letter-spacing: 0.08em;
    color: var(--bright);
  }
  :root[data-theme="light"] h1 { letter-spacing: -0.01em; font-weight: 650; }
  .sub { font: 400 11.5px var(--mono); color: var(--bone-3); margin-top: 3px; }
  .head-acts { display: flex; gap: 8px; align-items: center; }
  button {
    background: var(--ash); color: var(--bone); border: 1px solid var(--seam);
    padding: 5px 12px; font: 500 0.68rem var(--display); letter-spacing: 0.14em;
    text-transform: uppercase; cursor: pointer; border-radius: 2px;
  }
  :root[data-theme="light"] button { letter-spacing: 0.03em; border-radius: 6px; }
  button:hover { border-color: var(--ember); background: var(--char); }
  button.on { border-color: var(--gilt); color: var(--gilt); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 11px; margin-bottom: 16px; }
  .card {
    position: relative;
    background: linear-gradient(180deg, rgba(21, 17, 18, 0.94), rgba(13, 11, 12, 0.95));
    border: 1px solid var(--seam);
    outline: 1px dashed rgba(239, 230, 210, 0.11);
    outline-offset: -5px;
    border-radius: 3px;
    padding: 12px 14px;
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
  .k { font: 500 0.62rem var(--display); text-transform: uppercase; letter-spacing: 0.16em; color: var(--bone-3); display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .v { font: 500 1.24rem var(--body); color: var(--bright); margin: 4px 0 3px; font-variant-numeric: tabular-nums; word-break: break-word; }
  .bar { height: 6px; background: var(--char); margin-top: 7px; overflow: hidden; border-radius: 2px; }
  .fill { height: 100%; background: linear-gradient(90deg, var(--blood), var(--gilt)); transition: width 0.35s ease; }
  .fill.hot { background: linear-gradient(90deg, var(--gilt), var(--ember)); }
  .spark { display: flex; align-items: flex-end; gap: 3px; height: 28px; margin-top: 7px; padding-top: 2px; }
  .spark i { flex: 1; min-width: 4px; background: var(--gilt); opacity: 0.82; border-radius: 1px 1px 0 0; }
  h2 {
    display: flex; align-items: center; gap: 8px;
    font: 500 0.74rem var(--display); letter-spacing: 0.18em; text-transform: uppercase;
    color: var(--bone-2); margin: 18px 0 10px;
  }
  h2::before { content: "✠"; color: var(--blood); }
  :root[data-theme="light"] h2::before { content: none; }
  h2::after { content: ""; flex: 1; height: 1px; background: linear-gradient(90deg, var(--seam), transparent); }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 1px 7px; border: 1px solid currentColor;
    font: 600 0.6rem var(--mono); letter-spacing: 0.08em; text-transform: uppercase; border-radius: 2px;
  }
  .ok { color: var(--gilt); }
  .warn { color: var(--ember); }
  .bad { color: #fff; background: var(--blood); border-color: var(--blood); }
  .dim { color: var(--bone-3); }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(58, 48, 50, 0.48); }
  th { font: 500 0.6rem var(--display); letter-spacing: 0.15em; text-transform: uppercase; color: var(--bone-3); }
  .mono { font-family: var(--mono); font-size: 11.5px; }
  .ring-row { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
  .ring-svg { flex: none; }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Talent Mission Deck</h1>
      <div id="status" class="sub">Connecting to Miracle MCP App bridge…</div>
    </div>
    <div class="head-acts">
      <button id="liveBtn" type="button" class="on">Auto 10s</button>
      <button id="refresh" type="button">Refresh Deck</button>
    </div>
  </header>

  <div id="hero" class="grid"></div>
  <div id="pathways"></div>
  <div id="doctor"></div>
  <div id="circuits"></div>

<script>
(function () {
  var statusEl = document.getElementById('status');
  var refreshEl = document.getElementById('refresh');
  var liveBtn = document.getElementById('liveBtn');
  var state = { glance: null, pathways: null, circuits: null };
  var nextId = 1;
  var pending = {};
  var autoLive = true;
  var pollTimer = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function applyTheme(ctx) {
    if (ctx && (ctx.theme === 'light' || ctx.theme === 'dark')) {
      document.documentElement.dataset.theme = ctx.theme;
    }
  }

  function notifyHeight() {
    var h = document.documentElement.scrollHeight || document.body.scrollHeight;
    if (h > 0) {
      window.parent.postMessage({
        jsonrpc: '2.0',
        method: 'ui/notifications/size-changed',
        params: { height: h },
      }, '*');
    }
  }

  function rpc(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params || {} }, '*');
    });
  }

  function batonPill(b) {
    if (b === 'ready') return '<span class="pill ok">Ready</span>';
    if (b === 'standby') return '<span class="pill ok">Gaming Standby</span>';
    if (b === 'flare') return '<span class="pill warn">FLARE GPU Baton</span>';
    if (b === 'lent') return '<span class="pill warn">Lip Service</span>';
    if (b === 'offline') return '<span class="pill bad">Offline</span>';
    return '<span class="pill dim">' + esc(b || 'Unknown') + '</span>';
  }

  function ringSvg(pct, label) {
    var p = Math.max(0, Math.min(100, Number(pct) || 0));
    var c = 2 * Math.PI * 16;
    var dash = ((p / 100) * c).toFixed(1);
    var col = p >= 88 ? 'var(--ember)' : 'var(--gilt)';
    return '<svg class="ring-svg" width="42" height="42" viewBox="0 0 42 42">' +
      '<circle cx="21" cy="21" r="16" fill="none" stroke="var(--char)" stroke-width="4"/>' +
      '<circle cx="21" cy="21" r="16" fill="none" stroke="' + col + '" stroke-width="4" stroke-linecap="round" stroke-dasharray="' + dash + ' ' + c.toFixed(1) + '" transform="rotate(-90 21 21)"/>' +
      '<text x="21" y="24" text-anchor="middle" fill="var(--bone)" font-family="var(--mono)" font-size="9.5">' + Math.round(p) + '%</text>' +
      '<title>' + esc(label) + ': ' + Math.round(p) + '%</title></svg>';
  }

  function render() {
    var g = state.glance;
    if (g) {
      var loc = g.local || {};
      var gpu = g.gpu;
      var vUsed = gpu && gpu.vramUsedMiB != null ? gpu.vramUsedMiB : 0;
      var vTot = gpu && gpu.vramTotalMiB != null ? gpu.vramTotalMiB : 0;
      var vPct = vTot > 0 ? Math.min(100, Math.round((vUsed / vTot) * 100)) : 0;
      var spillLv = gpu && gpu.spill && gpu.spill.level && gpu.spill.level !== 'off' ? gpu.spill.level : (vPct >= 92 ? 'warn' : '');

      var samples = (g.tpsHistory && g.tpsHistory.length ? g.tpsHistory : (loc.tokPerSec ? [{ tps: loc.tokPerSec }] : []));
      var maxTps = 1;
      for (var i = 0; i < samples.length; i++) if (samples[i].tps > maxTps) maxTps = samples[i].tps;
      var sparkHtml = samples.length
        ? '<div class="spark">' + samples.map(function (s) {
            var h = Math.max(12, Math.round((s.tps / maxTps) * 100));
            return '<i style="height:' + h + '%" title="' + s.tps + ' tok/s"></i>';
          }).join('') + '</div>'
        : '<div class="sub">No recent generation bursts</div>';

      var leaseText = g.lease
        ? '<strong>' + esc(g.lease.holder) + '</strong> · ' + esc(g.lease.profile)
        : (loc.comfyHoldsGpu ? 'ComfyUI / FLARE holds GPU' : loc.standby ? 'Unloaded for Gaming Standby' : 'Unleased · open to Seraph lanes');

      document.getElementById('hero').innerHTML =
        '<div class="card">' +
          '<div class="k"><span>Qwen 4 Profile</span>' + batonPill(g.baton) + '</div>' +
          '<div class="v">' + esc(loc.profile || 'unloaded') + '</div>' +
          '<div class="sub">' +
            (loc.vision ? '<span class="pill ok">vision · mmproj</span> ' : '') +
            (loc.ctxSize ? Math.round(loc.ctxSize / 1024) + 'k ctx' : 'ctx —') +
            (loc.totalSlots ? ' · ' + (loc.busySlots || 0) + '/' + loc.totalSlots + ' slots' : '') +
          '</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="k"><span>VRAM Gauge</span>' + (spillLv ? '<span class="pill warn">Spill ' + esc(spillLv) + '</span>' : '<span class="mono dim">' + vPct + '%</span>') + '</div>' +
          '<div class="v">' + (vTot > 0 ? (vUsed / 1024).toFixed(1) + ' / ' + (vTot / 1024).toFixed(1) + ' GiB' : 'No GPU telemetry') + '</div>' +
          '<div class="sub">' + (gpu ? esc(gpu.name) + (gpu.tempC != null ? ' · ' + gpu.tempC + '°C' : '') + (gpu.utilPct != null ? ' · ' + gpu.utilPct + '% util' : '') : 'Talent offline') + '</div>' +
          '<div class="bar"><div class="fill ' + (spillLv ? 'hot' : '') + '" style="width:' + vPct + '%"></div></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="k"><span>Throughput Sparkbar</span><span class="mono dim">' + (loc.ppTokPerSec ? 'PP ' + loc.ppTokPerSec + '/s' : '') + '</span></div>' +
          '<div class="v">' + (loc.tokPerSec != null ? loc.tokPerSec + ' tok/s' : 'Idle') + '</div>' +
          sparkHtml +
        '</div>' +
        '<div class="card">' +
          '<div class="k"><span>Lease & FLARE Baton</span></div>' +
          '<div class="v" style="font-size:1.04rem">' + leaseText + '</div>' +
          '<div class="sub">' + (g.lease && g.lease.expiresAt ? 'Expires ' + new Date(g.lease.expiresAt).toLocaleTimeString() : 'Endpoint ' + esc(g.talentUrl)) + '</div>' +
        '</div>';

      if (g.doctor && g.doctor.findings && g.doctor.findings.length) {
        document.getElementById('doctor').innerHTML = '<h2>Talent Systems Doctor</h2><table><thead><tr><th>Severity</th><th>Component</th><th>Finding</th></tr></thead><tbody>' +
          g.doctor.findings.map(function (f) {
            var cls = f.severity === 'fault' || f.severity === 'crit' ? 'bad' : f.severity === 'warn' ? 'warn' : 'ok';
            return '<tr><td><span class="pill ' + cls + '">' + esc(f.severity) + '</span></td><td class="mono">' + esc(f.component || '—') + '</td><td>' + esc(f.title) + '</td></tr>';
          }).join('') + '</tbody></table>';
      } else {
        document.getElementById('doctor').innerHTML = '';
      }
    }

    var pwWrap = document.getElementById('pathways');
    var pw = state.pathways && state.pathways.pathways;
    if (pw) {
      var cards = [];
      if (pw.claude) {
        var cl = pw.claude;
        cards.push('<div class="card">' +
          '<div class="k"><span>Claude Pathway</span><span class="pill ' + (cl.tripped ? 'bad' : 'ok') + '">' + esc(cl.tripped ? 'Tripped' : (cl.live || cl.preferred || 'auto')) + '</span></div>' +
          '<div class="ring-row">' +
            ringSvg(cl.fiveHourPct || 0, '5-hour window') +
            ringSvg(cl.sevenDayPct || 0, '7-day window') +
            '<div class="sub"><div>5h: ' + Math.round(cl.fiveHourPct || 0) + '%</div><div>7d: ' + Math.round(cl.sevenDayPct || 0) + '%</div>' +
            (cl.apiCreditUsd != null ? '<div>API $' + Number(cl.apiCreditUsd).toFixed(2) + '</div>' : '') + '</div>' +
          '</div></div>');
      }
      if (pw.deepseek) {
        cards.push('<div class="card"><div class="k"><span>DeepSeek Route</span><span class="pill ok">' + esc(pw.deepseek.live || 'auto') + '</span></div>' +
          '<div class="v">' + esc(pw.deepseek.balance != null ? pw.deepseek.balance : 'Ready') + '</div>' +
          '<div class="sub">' + esc(Array.isArray(pw.deepseek.order) ? pw.deepseek.order.join(' → ') : (pw.deepseek.order || 'Direct / OpenRouter')) + '</div></div>');
      }
      if (pw.openrouter) {
        cards.push('<div class="card"><div class="k"><span>OpenRouter</span><span class="pill ok">Credit</span></div>' +
          '<div class="v">' + esc(pw.openrouter.remainingUsd != null ? '$' + Number(pw.openrouter.remainingUsd).toFixed(2) : (pw.openrouter.note || '—')) + '</div>' +
          '<div class="sub">Remaining balance</div></div>');
      }
      if (pw.grok || pw.antigravity) {
        var gk = pw.grok || {};
        var ag = pw.antigravity || {};
        var gkTxt = gk.signedIn ? (gk.runsToday != null ? 'Signed in (' + gk.runsToday + ' today)' : (gk.status || 'Signed in')) : 'Off';
        var agTxt = ag.signedIn ? (ag.runsToday != null ? 'Signed in (' + ag.runsToday + ' today)' : (ag.status || 'Signed in')) : 'Off';
        cards.push('<div class="card"><div class="k"><span>Cloud Harnesses</span></div>' +
          '<div class="sub" style="margin-top:6px">Grok: <span class="pill ' + (gk.signedIn ? 'ok' : 'dim') + '">' + esc(gkTxt) + '</span></div>' +
          '<div class="sub" style="margin-top:6px">Antigravity: <span class="pill ' + (ag.signedIn ? 'ok' : 'dim') + '">' + esc(agTxt) + '</span></div></div>');
      }
      pwWrap.innerHTML = cards.length ? '<h2>Pathway Oracle</h2><div class="grid">' + cards.join('') + '</div>' : '';
    } else {
      pwWrap.innerHTML = '';
    }

    var cWrap = document.getElementById('circuits');
    var cData = state.circuits;
    if (cData && ((cData.circuits && cData.circuits.length) || (cData.sessions && cData.sessions.length))) {
      var rows = (cData.circuits || []).map(function (c) {
        return '<tr><td><strong>' + esc(c.project) + '</strong></td><td>' + esc(c.name) + ' <span class="mono dim">(' + esc(c.slug) + ')</span></td><td class="mono">' + c.blocks + ' blocks · ' + c.edges + ' edges</td><td class="sub">' + esc(c.description || c.file) + '</td></tr>';
      }).join('');
      cWrap.innerHTML = '<h2>Versioned Dynamo Circuits</h2>' +
        (rows ? '<table><thead><tr><th>Project</th><th>Circuit</th><th>Topology</th><th>Description</th></tr></thead><tbody>' + rows + '</tbody></table>' : '<div class="sub">No .project/circuits/*.yaml files discovered yet.</div>');
    } else {
      cWrap.innerHTML = '<h2>Versioned Dynamo Circuits</h2><div class="sub">No .project/circuits/*.yaml workflows discovered in workspace yet.</div>';
    }

    notifyHeight();
  }

  function ingestResult(result) {
    if (!result || result.isError) return;
    var text = result.content && result.content[0] && result.content[0].text;
    if (typeof text !== 'string') return;
    try {
      var data = JSON.parse(text);
      if (!data) return;
      if (data.kind === 'deck') {
        state.glance = data.glance;
        state.pathways = data.pathways;
        state.circuits = data.circuits;
        render();
      } else if (data.kind && Object.prototype.hasOwnProperty.call(state, data.kind)) {
        state[data.kind] = data;
        render();
      }
    } catch (_) {}
  }

  function refreshAll() {
    statusEl.textContent = 'Polling Talent engine & Pathway Oracle…';
    rpc('tools/call', { name: 'deck', arguments: {} }).then(function (res) {
      ingestResult(res);
      var up = state.glance && state.glance.up;
      statusEl.textContent = (up ? 'Live · Talent answering' : 'Talent asleep · showing local GPU & workspace circuits') + ' · ' + new Date().toLocaleTimeString();
    }).catch(function (err) {
      statusEl.textContent = 'Deck telemetry error: ' + err.message;
    });
  }

  function resetPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = autoLive ? setInterval(refreshAll, 10000) : null;
    liveBtn.className = autoLive ? 'on' : '';
    liveBtn.textContent = autoLive ? 'Auto 10s' : 'Paused';
  }

  liveBtn.addEventListener('click', function () {
    autoLive = !autoLive;
    resetPoll();
  });
  refreshEl.addEventListener('click', refreshAll);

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
      if (pollTimer) clearInterval(pollTimer);
      window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(notifyHeight).observe(document.body);
  }

  rpc('ui/initialize', {
    protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
    appInfo: { name: 'talent-mission-deck', version: '0.1.0' },
    appCapabilities: {},
  }).then(function (res) {
    applyTheme(res && res.hostContext);
    window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    resetPoll();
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
  { name: 'talent', version: '0.1.0' },
  { capabilities: { tools: {}, resources: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'deck',
      description: 'Read the complete Talent Mission Deck snapshot: Qwen 4 engine profile, VRAM & tok/s sparkbar, active lease, FLARE GPU baton, Pathway Oracle quotas, and workspace Dynamo circuits.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Talent Mission Deck', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'glance',
      description: 'Read local Qwen 4 inference engine status, mmproj vision readiness, live tok/s throughput, GPU VRAM & spill state, active lease, and FLARE GPU baton.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Talent Engine & VRAM Glance', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'pathways',
      description: 'Read Talent Pathway Oracle quotas and live routing across Claude (5h/7d windows, Sub vs API), DeepSeek, OpenRouter, Grok, and Antigravity.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Talent Pathway Oracle', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    {
      name: 'circuits',
      description: 'Scan local workspace projects for versioned .project/circuits/*.yaml Dynamo workflows and list active Talent Dynamo sessions.',
      inputSchema: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Optional workspace root directory override' },
        },
      },
      annotations: { title: 'Talent Dynamo Circuits Radar', readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_URI } },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const rawName = String(req.params.name || '')
  const name = rawName.startsWith('talent.') ? rawName.slice('talent.'.length) : rawName
  let payload
  if (name === 'deck') payload = await collectDeck()
  else if (name === 'glance') payload = await collectGlance()
  else if (name === 'pathways') payload = await collectPathways()
  else if (name === 'circuits') payload = await collectCircuits(req.params.arguments?.dir)
  else {
    return { isError: true, content: [{ type: 'text', text: `Unknown talent tool: ${rawName}` }] }
  }
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
})

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'deck',
      title: 'Talent Mission Deck',
      description: 'Interactive SEP-1865 MCP App mission deck for Qwen 4 engine & VRAM telemetry, tok/s sparkbar, active lease, FLARE baton, Pathway Oracle gauges, and Dynamo circuits.',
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
