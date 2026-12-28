// Talent stdio MCP server: wraps Talent's /api/health, /api/systems, and allowlisted llama.cpp actions.
// Status and engine control only — never touches Lip Service or personal data.
// Tools: talent.status, talent.models, talent.doctor, talent.load_model (gated),
// talent.stop (gated), talent.restart (gated), talent.fit_context (gated).
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const BASE_URL = (process.env.MIRACLE_SETTING_URL || process.env.TALENT_URL || 'http://127.0.0.1:7420').replace(/\/+$/, '')
const TOKEN = process.env.TALENT_TOKEN || ''

function headers(isWrite = false) {
  const h = {}
  if (TOKEN) h.authorization = `Bearer ${TOKEN}`
  if (isWrite) {
    h['x-talent'] = '1'
    h['content-type'] = 'application/json'
  }
  return h
}

async function getJson(path, timeoutMs = 8000) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: headers(false),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `Talent HTTP ${res.status}`)
  return data
}

async function postAction(action, params, confirm) {
  const res = await fetch(`${BASE_URL}/api/systems/actions/${encodeURIComponent(action)}`, {
    method: 'POST',
    headers: headers(true),
    body: JSON.stringify(confirm ? { params, confirm } : { params }),
    signal: AbortSignal.timeout(120000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `Talent action ${action} failed (HTTP ${res.status})`)
  return data
}

function summarizeGpu(gpu) {
  if (!gpu || typeof gpu !== 'object') return null
  return {
    name: gpu.name ?? null,
    utilPct: gpu.utilPct ?? null,
    vramUsedMiB: gpu.vramUsedMiB ?? null,
    vramTotalMiB: gpu.vramTotalMiB ?? null,
    tempC: gpu.tempC ?? null,
    powerW: gpu.powerW ?? null,
    spill: gpu.spill
      ? { level: gpu.spill.level ?? 'off', mib: gpu.spill.mib ?? null, lineMiB: gpu.spill.lineMiB ?? null }
      : null,
    parts: Array.isArray(gpu.parts)
      ? gpu.parts.map((p) => ({ who: p.who, label: p.label, mib: p.mib }))
      : [],
  }
}

function summarizeDoctor(snap) {
  if (!snap || typeof snap !== 'object') return null
  const findings = Array.isArray(snap.doctor?.findings)
    ? snap.doctor.findings.map((f) => ({
        id: f.id,
        component: f.component ?? null,
        severity: f.severity ?? 'info',
        title: f.title ?? f.id,
        evidence: f.evidence ?? null,
      }))
    : []
  return {
    worst: snap.worst ?? 'ok',
    faults: snap.faults ?? 0,
    warns: snap.warns ?? 0,
    lastSweepAt: snap.doctor?.lastSweepAt ?? null,
    findings,
  }
}

function summarizeLlama(llama) {
  if (!llama || typeof llama !== 'object') return null
  const m = llama.metrics ?? null
  const slots = Array.isArray(llama.slots)
    ? llama.slots.map((s) => ({
        id: s.id,
        busy: Boolean(s.busy),
        phase: s.phase ?? null,
        ctxUsed: s.ctxUsed ?? null,
        nCtx: s.nCtx ?? null,
      }))
    : []
  return {
    phase: llama.phase ?? null,
    profile: llama.profile ?? null,
    alias: llama.alias ?? null,
    port: llama.port ?? null,
    pid: llama.pid ?? null,
    startedAt: llama.startedAt ?? null,
    ctx: {
      nCtx: llama.nCtx ?? llama.running?.ctx ?? null,
      perSlotCtx: llama.perSlotCtx ?? null,
      totalSlots: llama.totalSlots ?? null,
      talentWindow: llama.talentCtx?.window ?? null,
    },
    speed: m
      ? {
          ppTps: m.ppTps ?? null,
          tgTps: m.tgTps ?? null,
          processing: m.processing ?? 0,
          deferred: m.deferred ?? 0,
        }
      : null,
    slots,
  }
}

const SAFE_COMPONENT_IDS = new Set(['tailnet', 'talent', 'llama', 'lmstudio', 'strata', 'gpu', 'searxng', 'docker', 'host'])

const server = new Server(
  { name: 'talent', version: '0.2.0' },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'status',
      description: 'Read Talent health, loaded model, engine phase, context, tok/s speed, GPU VRAM, and doctor verdict.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Talent status', readOnlyHint: true },
    },
    {
      name: 'models',
      description: 'List available llama.cpp profiles and the currently loaded model in Talent.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional substring filter for profile id or note' },
          limit: { type: 'number', description: 'Optional maximum number of profiles to return' },
        },
      },
      annotations: { title: 'Talent models', readOnlyHint: true },
    },
    {
      name: 'doctor',
      description: 'Read Talent Systems doctor verdict, findings, and core infrastructure component states.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Talent doctor', readOnlyHint: true },
    },
    {
      name: 'load_model',
      description: 'Start llama.cpp or switch to a named profile in Talent (may interrupt live runs).',
      inputSchema: {
        type: 'object',
        properties: {
          profile: { type: 'string', description: 'Profile id from talent.models (omit to start current profile)' },
          start: { type: 'boolean', description: 'Start llama.cpp immediately if stopped (default true)' },
          confirm: { type: 'string', enum: ['interrupts', 'risky'], description: 'Risk confirmation level (default interrupts)' },
        },
      },
      annotations: { title: 'Load Talent model', destructiveHint: true },
    },
    {
      name: 'stop',
      description: 'Stop llama.cpp through Talent and free GPU VRAM.',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'string', enum: ['interrupts', 'risky'], description: 'Risk confirmation level (default interrupts)' },
        },
      },
      annotations: { title: 'Stop llama.cpp', destructiveHint: true },
    },
    {
      name: 'restart',
      description: 'Restart llama.cpp through Talent on its active profile.',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'string', enum: ['interrupts', 'risky'], description: 'Risk confirmation level (default interrupts)' },
        },
      },
      annotations: { title: 'Restart llama.cpp', destructiveHint: true },
    },
    {
      name: 'fit_context',
      description: 'Ask Talent to size llama.cpp context to fit currently free VRAM (restarts engine).',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'string', enum: ['interrupts', 'risky'], description: 'Risk confirmation level (default interrupts)' },
        },
      },
      annotations: { title: 'Fit llama.cpp context to VRAM', destructiveHint: true },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const args = req.params.arguments ?? {}
  try {
    if (req.params.name === 'status') {
      const [health, systems] = await Promise.all([
        getJson('/api/health'),
        getJson('/api/systems').catch(() => null),
      ])
      const snap = systems?.snap ?? null
      const out = {
        ok: Boolean(health.ok),
        server: health.server ?? null,
        model: health.model ?? null,
        running: health.running ?? [],
        systems: health.systems ?? null,
        route: snap?.route ?? null,
        llama: summarizeLlama(snap?.llama),
        gpu: summarizeGpu(snap?.host?.gpu),
        doctor: summarizeDoctor(snap),
      }
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
    }

    if (req.params.name === 'models') {
      const [health, systems] = await Promise.all([
        getJson('/api/health').catch(() => ({})),
        getJson('/api/systems'),
      ])
      const llama = systems?.snap?.llama ?? {}
      const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      const rawProfiles = Array.isArray(llama.profiles) ? llama.profiles : []
      let profiles = rawProfiles
        .map((p) => ({
          id: p.id,
          active: Boolean(p.active),
          ctx: p.ctx ?? null,
          vision: Boolean(p.vision),
          spec: p.spec ?? null,
          note: typeof p.note === 'string' ? p.note.slice(0, 140) : null,
        }))
        .filter((p) => !q || String(p.id).toLowerCase().includes(q) || (p.note && p.note.toLowerCase().includes(q)))
        .sort((a, b) => Number(b.active) - Number(a.active))
      const totalProfiles = profiles.length
      if (typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0) {
        profiles = profiles.slice(0, Math.floor(args.limit))
      }
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            loadedModel: health.model ?? null,
            activeProfile: llama.profile ?? null,
            phase: llama.phase ?? null,
            totalProfiles,
            profiles,
          }, null, 2),
        }],
      }
    }

    if (req.params.name === 'doctor') {
      const systems = await getJson('/api/systems')
      const snap = systems?.snap ?? {}
      const findings = Array.isArray(snap.doctor?.findings)
        ? snap.doctor.findings.map((f) => ({
            id: f.id,
            component: f.component ?? null,
            severity: f.severity ?? 'info',
            title: f.title ?? f.id,
            evidence: f.evidence ?? null,
            impact: f.impact ?? null,
            fixes: Array.isArray(f.fixes)
              ? f.fixes.map((x) => ({ action: x.action, label: x.label, risk: x.risk }))
              : [],
          }))
        : []
      const components = Array.isArray(snap.components)
        ? snap.components
            .filter((c) => SAFE_COMPONENT_IDS.has(c.id))
            .map((c) => ({ id: c.id, label: c.label, level: c.level, status: c.status, vital: c.vital ?? null }))
        : []
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            worst: snap.worst ?? 'ok',
            faults: snap.faults ?? 0,
            warns: snap.warns ?? 0,
            lastSweepAt: snap.doctor?.lastSweepAt ?? null,
            findings,
            components,
          }, null, 2),
        }],
      }
    }

    if (req.params.name === 'load_model') {
      const profile = typeof args.profile === 'string' && args.profile.trim() ? args.profile.trim() : undefined
      const confirm = args.confirm === 'risky' ? 'risky' : 'interrupts'
      const out = profile
        ? await postAction('llama.useProfile', { profile, start: args.start !== false }, confirm)
        : await postAction('llama.start', {})
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
    }

    if (req.params.name === 'stop') {
      const confirm = args.confirm === 'risky' ? 'risky' : 'interrupts'
      const out = await postAction('llama.stop', {}, confirm)
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
    }

    if (req.params.name === 'restart') {
      const confirm = args.confirm === 'risky' ? 'risky' : 'interrupts'
      const out = await postAction('llama.restart', {}, confirm)
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
    }

    if (req.params.name === 'fit_context') {
      const confirm = args.confirm === 'risky' ? 'risky' : 'interrupts'
      const out = await postAction('llama.fitContext', {}, confirm)
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
    }

    return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${req.params.name}` }] }
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: err?.message ? String(err.message) : String(err) }] }
  }
})

await server.connect(new StdioServerTransport())
