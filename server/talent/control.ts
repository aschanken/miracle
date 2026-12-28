// Talent Control Plane: live SysGlance telemetry, GPU/profile leases, Gaming Standby
// coordination with Vigil, Pathway Oracle (cloud quotas/routes), and owner-gated Doctor fixes.
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { normalizeBlockedReason, type LocalBlockedReason } from '../choir/providers.ts'

export interface TalentLocalStatus {
  engine?: string
  profile?: string
  vision?: boolean
  parallel?: number
  ctxSize?: number
  blocked?: 'standby' | 'comfy' | 'lent' | 'loading' | 'switching' | 'cloud' | 'down'
  tokPerSec?: number
  vramUsedMiB?: number
  vramTotalMiB?: number
  vramSpill?: boolean
  standby?: boolean
  lentTo?: string
  comfyHoldsGpu?: boolean
  updatedAt?: string
}

export interface TalentControlService {
  status(): TalentLocalStatus
  glance(): any | null
  lease(opts: {
    holder: string
    vision?: boolean
    minCtx?: number
    tier?: 'fast-ista' | 'deep-iq4'
    profile?: string
    ttlSec?: number
  }): Promise<{ ok: boolean; profile?: string; vision?: boolean; error?: string; code?: string }>
  releaseLease(holder: string): Promise<void>
  setStandby(
    enabled: boolean,
    actor: Actor,
    pauseHours?: number,
  ): Promise<{ standby: boolean; vigilPaused: boolean; summary: string }>
  pathways(): Promise<any>
  doctorFixes(): Promise<
    {
      findingId: string
      id: string
      title: string
      severity: string
      action: string
      label: string
      params?: Record<string, unknown>
    }[]
  >
  dispose(): void
}

interface ActiveLease {
  holder: string
  profile?: string
  vision?: boolean
  tier?: 'fast-ista' | 'deep-iq4'
  minCtx?: number
  ttlSec?: number
  acquiredAt: string
}

interface PendingPetitionFix {
  action: string
  findingId: string
  label: string
  title: string
  params?: Record<string, unknown>
}

let activeControl: TalentControlService | null = null

/** Lazy lookup used by worker preflight (`acp.ts`) without import-time coupling. */
export function getActiveTalentControl(): TalentControlService | null {
  return activeControl
}

function assertOwner(actor: Actor): void {
  if (actor.kind !== 'you' || !isOwner(actor)) {
    throw new ToolError('Only an owner may access Talent system controls.', 403)
  }
}

function trimBase(url: string | undefined): string {
  return String(url ?? '').trim().replace(/\/+$/, '')
}

async function readErrorText(res: Response): Promise<string> {
  try {
    const raw = await res.text()
    if (!raw) return `HTTP ${res.status}`
    try {
      const parsed: any = JSON.parse(raw)
      return String(parsed?.error ?? parsed?.message ?? raw).slice(0, 240)
    } catch {
      return raw.slice(0, 240)
    }
  } catch {
    return `HTTP ${res.status}`
  }
}

function parseGlanceFrame(raw: any, prev: TalentLocalStatus, nowIso: string): TalentLocalStatus {
  const g = raw?.glance && typeof raw.glance === 'object' ? raw.glance : raw
  if (!g || typeof g !== 'object') return prev

  const localObj = g.local && typeof g.local === 'object' ? g.local : undefined
  const llamaObj = g.llama && typeof g.llama === 'object' ? g.llama : undefined
  const gpuObj = g.gpu && typeof g.gpu === 'object' ? g.gpu : undefined
  const routeObj = g.route && typeof g.route === 'object' ? g.route : undefined
  const strataObj = g.strata && typeof g.strata === 'object' ? g.strata : undefined

  const activeRoute = typeof routeObj?.active === 'string' ? routeObj.active : undefined
  const engine =
    (typeof localObj?.engine === 'string' && localObj.engine) ||
    (activeRoute === 'llamacpp' ? 'llama.cpp' : activeRoute) ||
    prev.engine

  const profile =
    (typeof localObj?.profile === 'string' && localObj.profile) ||
    (typeof llamaObj?.alias === 'string' && llamaObj.alias) ||
    (typeof llamaObj?.profile === 'string' && llamaObj.profile) ||
    (typeof strataObj?.model === 'string' && strataObj.model) ||
    prev.profile

  const vision = typeof localObj?.vision === 'boolean' ? localObj.vision : prev.vision
  const parallel =
    typeof localObj?.parallel === 'number' && Number.isFinite(localObj.parallel)
      ? localObj.parallel
      : typeof llamaObj?.slots === 'number' && Number.isFinite(llamaObj.slots)
        ? llamaObj.slots
        : prev.parallel
  const ctxSize =
    typeof localObj?.ctxSize === 'number' && Number.isFinite(localObj.ctxSize)
      ? localObj.ctxSize
      : typeof llamaObj?.ctx === 'number' && Number.isFinite(llamaObj.ctx)
        ? llamaObj.ctx
        : prev.ctxSize

  const tokPerSec =
    typeof localObj?.tokPerSec === 'number' && Number.isFinite(localObj.tokPerSec)
      ? localObj.tokPerSec
      : typeof llamaObj?.tgTps === 'number' && Number.isFinite(llamaObj.tgTps)
        ? llamaObj.tgTps
        : typeof llamaObj?.lastTgTps === 'number' && Number.isFinite(llamaObj.lastTgTps)
          ? llamaObj.lastTgTps
          : typeof strataObj?.tokS === 'number' && Number.isFinite(strataObj.tokS)
            ? strataObj.tokS
            : prev.tokPerSec

  const vramUsedMiB =
    typeof gpuObj?.usedMiB === 'number' && Number.isFinite(gpuObj.usedMiB)
      ? gpuObj.usedMiB
      : typeof gpuObj?.vramUsedMiB === 'number' && Number.isFinite(gpuObj.vramUsedMiB)
        ? gpuObj.vramUsedMiB
        : prev.vramUsedMiB
  const vramTotalMiB =
    typeof gpuObj?.totalMiB === 'number' && Number.isFinite(gpuObj.totalMiB)
      ? gpuObj.totalMiB
      : typeof gpuObj?.vramTotalMiB === 'number' && Number.isFinite(gpuObj.vramTotalMiB)
        ? gpuObj.vramTotalMiB
        : prev.vramTotalMiB

  let vramSpill = prev.vramSpill
  if (gpuObj?.spill && typeof gpuObj.spill === 'object') {
    if (typeof gpuObj.spill.level === 'string') {
      vramSpill = gpuObj.spill.level === 'spilled' || gpuObj.spill.level === 'creep'
    } else if (typeof gpuObj.spill.spilling === 'boolean') {
      vramSpill = gpuObj.spill.spilling
    }
  } else if (typeof gpuObj?.spill === 'boolean') {
    vramSpill = gpuObj.spill
  }

  const standby = Boolean(
    routeObj?.standby ||
      g.standby === true ||
      localObj?.standby === true ||
      localObj?.blocked === 'standby',
  )
  const lentTo =
    typeof localObj?.lentTo === 'string' && localObj.lentTo
      ? localObj.lentTo
      : typeof g.lentTo === 'string' && g.lentTo
        ? g.lentTo
        : undefined
  const comfyParts = Array.isArray(gpuObj?.parts)
    ? gpuObj.parts.some((p: any) => String(p?.who ?? '').toLowerCase() === 'comfy' && Number(p?.mib ?? 0) > 0)
    : false
  const comfyHoldsGpu = Boolean(
    localObj?.comfyHoldsGpu ||
      g.comfyHoldsGpu ||
      localObj?.blocked === 'comfy' ||
      (comfyParts && llamaObj?.phase !== 'ready'),
  )

  const llamaPhase = typeof llamaObj?.phase === 'string' ? llamaObj.phase : undefined
  let blocked: LocalBlockedReason | undefined = normalizeBlockedReason(localObj?.blocked ?? g.blocked)
  if (!blocked) {
    if (standby) blocked = 'standby'
    else if (comfyHoldsGpu) blocked = 'comfy'
    else if (lentTo) blocked = 'lent'
    else if (llamaPhase === 'loading' || llamaPhase === 'starting') blocked = 'loading'
    else if (activeRoute === 'cloud') blocked = 'cloud'
    else if (
      llamaPhase === 'stopped' ||
      llamaPhase === 'crashed' ||
      llamaPhase === 'absent' ||
      llamaPhase === 'unreachable'
    ) {
      blocked = 'down'
    }
  }

  return {
    ...(engine ? { engine } : {}),
    ...(profile ? { profile } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(parallel !== undefined ? { parallel } : {}),
    ...(ctxSize !== undefined ? { ctxSize } : {}),
    ...(blocked ? { blocked } : {}),
    ...(tokPerSec !== undefined ? { tokPerSec } : {}),
    ...(vramUsedMiB !== undefined ? { vramUsedMiB } : {}),
    ...(vramTotalMiB !== undefined ? { vramTotalMiB } : {}),
    ...(vramSpill !== undefined ? { vramSpill } : {}),
    standby,
    ...(lentTo ? { lentTo } : {}),
    comfyHoldsGpu,
    updatedAt: nowIso,
  }
}

export function registerTalentControl(
  core: Core,
  opts: { fetch?: typeof fetch; disableGlance?: boolean } = {},
): TalentControlService {
  const doFetch = opts.fetch ?? fetch
  const base = () => trimBase(core.config.talentUrl)
  const HEAD = { 'content-type': 'application/json', 'x-talent': '1' }

  let disposed = false
  let latestGlance: any | null = null
  let latestStatus: TalentLocalStatus = {}
  let activeLease: ActiveLease | null = null

  let sseAbort: AbortController | null = null
  let sseReconnectTimer: NodeJS.Timeout | null = null
  let sseAttempt = 0

  const pendingPetitionFixes = new Map<string, PendingPetitionFix>()

  function scheduleReconnect(): void {
    if (disposed || opts.disableGlance || process.env.NODE_TEST_CONTEXT || !base()) return
    const delayMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(sseAttempt, 5)))
    sseAttempt++
    sseReconnectTimer = setTimeout(() => {
      sseReconnectTimer = null
      void connectGlance()
    }, delayMs)
    sseReconnectTimer.unref()
  }

  async function connectGlance(): Promise<void> {
    if (disposed || opts.disableGlance || process.env.NODE_TEST_CONTEXT) return
    const urlBase = base()
    if (!urlBase) return

    sseAbort?.abort()
    const ctrl = new AbortController()
    sseAbort = ctrl

    try {
      const res = await doFetch(`${urlBase}/api/systems/glance`, {
        headers: { accept: 'text/event-stream' },
        signal: ctrl.signal,
      })
      if (!res.ok || !res.body) {
        scheduleReconnect()
        return
      }
      sseAttempt = 0
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      while (!disposed && !ctrl.signal.aborted) {
        const chunk = await reader.read()
        if (chunk.done) break
        buf += dec.decode(chunk.value, { stream: true })
        let cut: number
        while ((cut = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, cut).trim()
          buf = buf.slice(cut + 1)
          if (!line.startsWith('data:')) continue
          const jsonStr = line.slice(5).trim()
          if (!jsonStr) continue
          try {
            const parsed = JSON.parse(jsonStr)
            if (parsed?.type === 'ping') continue
            const glanceObj = parsed?.type === 'glance' && parsed.glance ? parsed.glance : parsed
            latestGlance = glanceObj
            latestStatus = parseGlanceFrame(glanceObj, latestStatus, core.now())
          } catch {
            // Ignore malformed SSE frame
          }
        }
      }
      await reader.cancel().catch(() => {})
    } catch {
      // Reconnect below unless disposed
    }
    if (!disposed) scheduleReconnect()
  }

  if (!opts.disableGlance && !process.env.NODE_TEST_CONTEXT && base()) {
    void connectGlance()
  }

  async function fetchHealth(): Promise<{ up: boolean; ok: boolean; local?: TalentLocalStatus; model?: string; error?: string }> {
    const urlBase = base()
    if (!urlBase) return { up: false, ok: false, error: 'No Talent address is set.' }
    try {
      const res = await doFetch(`${urlBase}/api/health`, { signal: AbortSignal.timeout(4000) })
      const body: any = await res.json().catch(() => ({}))
      const rawLocal = body?.local && typeof body.local === 'object' ? body.local : undefined
      const blocked = normalizeBlockedReason(rawLocal?.blocked ?? body?.code)
        ?? (body?.systems?.standby ? 'standby' : undefined)
      const mergedLocal: TalentLocalStatus = {
        ...latestStatus,
        ...(typeof rawLocal?.engine === 'string' ? { engine: rawLocal.engine } : {}),
        ...(typeof rawLocal?.profile === 'string' ? { profile: rawLocal.profile } : {}),
        ...(typeof rawLocal?.vision === 'boolean' ? { vision: rawLocal.vision } : {}),
        ...(typeof rawLocal?.parallel === 'number' ? { parallel: rawLocal.parallel } : {}),
        ...(typeof rawLocal?.ctxSize === 'number' ? { ctxSize: rawLocal.ctxSize } : {}),
        ...(blocked ? { blocked } : {}),
        ...(body?.systems?.standby ? { standby: true } : {}),
        updatedAt: core.now(),
      }
      if (blocked || rawLocal) {
        latestStatus = mergedLocal
      }
      return {
        up: res.ok,
        ok: Boolean(body?.ok) && !blocked,
        local: mergedLocal,
        model: typeof body?.model?.id === 'string' ? body.model.id : undefined,
        error: body?.ok ? undefined : String(body?.error ?? 'Local model not ready').slice(0, 200),
      }
    } catch {
      return { up: false, ok: false, error: 'Talent is not answering.' }
    }
  }

  async function lease(leaseOpts: {
    holder: string
    vision?: boolean
    minCtx?: number
    tier?: 'fast-ista' | 'deep-iq4'
    profile?: string
    ttlSec?: number
  }): Promise<{ ok: boolean; profile?: string; vision?: boolean; error?: string; code?: string }> {
    const holder = typeof leaseOpts?.holder === 'string' ? leaseOpts.holder.trim() : ''
    if (!holder) return { ok: false, error: 'holder is required', code: 'invalid_request' }
    const urlBase = base()
    if (!urlBase) return { ok: false, error: 'No Talent address is set.', code: 'no_talent_url' }

    const payload = {
      holder,
      ...(leaseOpts.vision !== undefined ? { vision: Boolean(leaseOpts.vision) } : {}),
      ...(leaseOpts.minCtx !== undefined ? { minCtx: leaseOpts.minCtx } : {}),
      ...(leaseOpts.tier !== undefined ? { tier: leaseOpts.tier } : {}),
      ...(leaseOpts.profile !== undefined ? { profile: leaseOpts.profile } : {}),
      ...(leaseOpts.ttlSec !== undefined ? { ttlSec: leaseOpts.ttlSec } : {}),
    }

    const candidates = ['/api/lease', '/api/local/lease', '/v1/lease']
    let lastRes: Response | null = null
    for (const path of candidates) {
      try {
        const res = await doFetch(`${urlBase}${path}`, {
          method: 'POST',
          headers: HEAD,
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        })
        lastRes = res
        if (res.status === 404) continue
        const body: any = await res.json().catch(() => ({}))
        if (res.ok && body?.ok !== false) {
          activeLease = {
            holder,
            profile: typeof body?.profile === 'string' ? body.profile : leaseOpts.profile,
            vision: typeof body?.vision === 'boolean' ? body.vision : leaseOpts.vision,
            tier: leaseOpts.tier,
            minCtx: leaseOpts.minCtx,
            ttlSec: leaseOpts.ttlSec,
            acquiredAt: core.now(),
          }
          return {
            ok: true,
            ...(activeLease.profile ? { profile: activeLease.profile } : {}),
            ...(activeLease.vision !== undefined ? { vision: activeLease.vision } : {}),
          }
        }
        return {
          ok: false,
          error: String(body?.error ?? body?.message ?? `HTTP ${res.status}`),
          ...(typeof body?.code === 'string' ? { code: body.code } : {}),
        }
      } catch (err: any) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return { ok: false, error: `Talent lease endpoint unavailable (${lastRes?.status ?? 404})`, code: 'unsupported' }
  }

  async function releaseLease(holder: string): Promise<void> {
    const cleanHolder = typeof holder === 'string' ? holder.trim() : ''
    if (!cleanHolder) return
    if (activeLease?.holder === cleanHolder) activeLease = null
    const urlBase = base()
    if (!urlBase) return

    const candidates = [
      `/api/lease?holder=${encodeURIComponent(cleanHolder)}`,
      `/api/local/lease?holder=${encodeURIComponent(cleanHolder)}`,
      `/v1/lease?holder=${encodeURIComponent(cleanHolder)}`,
    ]
    for (const path of candidates) {
      try {
        const res = await doFetch(`${urlBase}${path}`, {
          method: 'DELETE',
          headers: HEAD,
          body: JSON.stringify({ holder: cleanHolder }),
          signal: AbortSignal.timeout(5000),
        })
        if (res.status !== 404) return
      } catch {
        return
      }
    }
  }

  function updateVigilPause(enabled: boolean, hours: number): boolean {
    try {
      const value = enabled ? new Date(Date.now() + hours * 3600_000).toISOString() : ''
      core.db
        .prepare('INSERT INTO vigil_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('pausedUntil', value)
      return enabled
    } catch {
      return false
    }
  }

  async function setStandby(
    enabled: boolean,
    actor: Actor,
    pauseHours = 24,
  ): Promise<{ standby: boolean; vigilPaused: boolean; summary: string }> {
    const urlBase = base()
    if (!urlBase) throw new ToolError('No Talent address is set.', 503)

    const primaryAction = enabled ? 'standby.enter' : 'standby.leave'
    const legacyAction = enabled ? 'talent.standby' : 'talent.wake'

    let res: Response
    try {
      res = await doFetch(`${urlBase}/api/systems/actions/${primaryAction}`, {
        method: 'POST',
        headers: HEAD,
        body: JSON.stringify({ confirm: true }),
        signal: AbortSignal.timeout(30_000),
      })
      if (res.status === 404) {
        res = await doFetch(`${urlBase}/api/systems/actions/${legacyAction}`, {
          method: 'POST',
          headers: HEAD,
          body: JSON.stringify({ confirm: true }),
          signal: AbortSignal.timeout(30_000),
        })
      }
    } catch (err: any) {
      throw new ToolError(`Talent did not answer: ${err?.message ?? err}`, 502)
    }

    if (!res.ok) {
      const msg = await readErrorText(res)
      throw new ToolError(`Talent standby failed: ${msg}`, res.status >= 500 ? 502 : res.status)
    }

    const hours = Math.max(1, Math.min(168, Number(pauseHours) || 24))
    const vigilPaused = updateVigilPause(enabled, hours)

    latestStatus = {
      ...latestStatus,
      standby: enabled,
      blocked: enabled ? 'standby' : undefined,
      updatedAt: core.now(),
    }

    const summary = enabled
      ? `Gaming Standby enabled in Talent${vigilPaused ? ` and Vigil paused for ${hours}h` : ''}.`
      : `Gaming Standby ended in Talent${vigilPaused === false ? ' and Vigil resumed' : ''}.`

    core.scroll.append({
      type: 'talent.standby',
      actor,
      summary,
      data: {
        standby: enabled,
        vigilPaused,
        ...(enabled ? { pauseHours: hours } : {}),
      },
    })

    // Refresh Seraph's cached reachability in background if available.
    try {
      const probe = core.services.choir?.probe
      if (typeof probe === 'function') void Promise.resolve(probe()).catch(() => {})
    } catch { /* optional */ }

    return { standby: enabled, vigilPaused, summary }
  }

  async function fetchSystemsSnapshot(): Promise<any | null> {
    const urlBase = base()
    if (!urlBase) return null
    const res = await doFetch(`${urlBase}/api/systems`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) throw new Error(`Talent /api/systems returned ${res.status}`)
    const body: any = await res.json()
    return body?.snap ?? body ?? null
  }

  async function pathways(): Promise<any> {
    const urlBase = base()
    if (!urlBase) {
      return { available: false, error: 'No Talent address is set.', claude: null, deepseek: null, openrouter: null, grok: null, agy: null }
    }
    try {
      const snap = await fetchSystemsSnapshot()
      if (!snap) {
        return { available: false, error: 'Empty systems snapshot.', claude: null, deepseek: null, openrouter: null, grok: null, agy: null }
      }
      const accounts: any[] = Array.isArray(snap.accounts) ? snap.accounts : []
      const findAccount = (id: string) => accounts.find((a) => a?.id === id)

      const claudeAcct = findAccount('claude')
      const claudeGate = snap.claude ?? null
      const claude = claudeGate || claudeAcct
        ? {
            preferred: claudeGate?.preferred,
            live: claudeGate?.live,
            fellBack: Boolean(claudeGate?.fellBack),
            why: claudeGate?.why,
            stalled: Boolean(claudeGate?.stalled),
            api: claudeGate?.api ?? null,
            subscription: claudeGate?.subscription ?? null,
            status: claudeAcct?.status,
            note: claudeAcct?.note,
            plan: claudeAcct?.plan,
            windows: Array.isArray(claudeAcct?.windows) ? claudeAcct.windows : [],
            error: claudeAcct?.error,
          }
        : null

      const dsRoute = snap.deepseekRoute ?? null
      const dsAcct = findAccount('deepseek')
      const deepseek = dsRoute || dsAcct
        ? {
            order: Array.isArray(dsRoute?.order) ? dsRoute.order : [],
            live: dsRoute?.live,
            fellBack: Boolean(dsRoute?.fellBack),
            stalled: Boolean(dsRoute?.stalled),
            why: dsRoute?.why,
            model: dsRoute?.model,
            sides: Array.isArray(dsRoute?.sides) ? dsRoute.sides : [],
            status: dsAcct?.status,
            note: dsAcct?.note,
            money: dsAcct?.money ?? null,
            error: dsAcct?.error,
          }
        : null

      const orAcct = findAccount('openrouter')
      const openrouter = orAcct
        ? {
            status: orAcct.status,
            note: orAcct.note,
            money: orAcct.money ?? null,
            error: orAcct.error,
          }
        : null

      const grokSnap = snap.grok ?? null
      const grokAcct = findAccount('grok')
      const grok = grokSnap || grokAcct
        ? {
            installed: Boolean(grokSnap?.installed),
            signedIn: Boolean(grokSnap?.signedIn),
            keyed: Boolean(grokSnap?.keyed),
            enabled: Boolean(grokSnap?.enabled),
            level: grokSnap?.level ?? grokAcct?.level,
            status: grokSnap?.status ?? grokAcct?.status,
            note: grokSnap?.note ?? grokAcct?.note,
            model: grokSnap?.model,
          }
        : null

      const agySnap = snap.antigravity ?? null
      const agy = agySnap
        ? {
            installed: Boolean(agySnap.installed),
            signedIn: agySnap.signedIn ?? null,
            enabled: Boolean(agySnap.enabled),
            level: agySnap.level,
            status: agySnap.status,
            note: agySnap.note,
            model: agySnap.model,
          }
        : null

      return {
        available: true,
        claude,
        deepseek,
        openrouter,
        grok,
        agy,
        standby: snap.standby ?? null,
        updatedAt: core.now(),
      }
    } catch (err: any) {
      return {
        available: false,
        error: err instanceof Error ? err.message : String(err),
        claude: null,
        deepseek: null,
        openrouter: null,
        grok: null,
        agy: null,
      }
    }
  }

  async function doctorFixes(): Promise<
    {
      findingId: string
      id: string
      title: string
      severity: string
      action: string
      label: string
      params?: Record<string, unknown>
    }[]
  > {
    const urlBase = base()
    if (!urlBase) return []
    try {
      const snap = await fetchSystemsSnapshot()
      const findings: any[] = Array.isArray(snap?.doctor?.findings) ? snap.doctor.findings : []
      const out: {
        findingId: string
        id: string
        title: string
        severity: string
        action: string
        label: string
        params?: Record<string, unknown>
      }[] = []
      for (const f of findings) {
        const findingId = String(f?.id ?? '')
        const title = String(f?.title ?? '')
        const severity = String(f?.severity ?? 'warn')
        const fixes: any[] = Array.isArray(f?.fixes) ? f.fixes : []
        for (const fx of fixes) {
          if (!fx || typeof fx.action !== 'string' || !fx.action.trim() || fx.disabled) continue
          out.push({
            findingId,
            id: `${findingId}:${fx.action}`,
            title,
            severity,
            action: fx.action,
            label: String(fx.label ?? fx.action),
            ...(fx.params && typeof fx.params === 'object' ? { params: fx.params } : {}),
          })
        }
      }
      return out
    } catch {
      return []
    }
  }

  async function executeDoctorFix(
    fix: { action: string; findingId: string; label: string; title: string; params?: Record<string, unknown> },
    actor: Actor,
  ): Promise<any> {
    const urlBase = base()
    if (!urlBase) throw new ToolError('No Talent address is set.', 503)

    let res: Response
    try {
      res = await doFetch(`${urlBase}/api/systems/actions/${encodeURIComponent(fix.action)}`, {
        method: 'POST',
        headers: HEAD,
        body: JSON.stringify({
          ...(fix.params ? { params: fix.params } : {}),
          confirm: true,
        }),
        signal: AbortSignal.timeout(60_000),
      })
    } catch (err: any) {
      throw new ToolError(`Talent did not answer: ${err?.message ?? err}`, 502)
    }

    if (!res.ok) {
      const msg = await readErrorText(res)
      throw new ToolError(`Doctor fix "${fix.action}" failed: ${msg}`, res.status >= 500 ? 502 : res.status)
    }

    const result: any = await res.json().catch(() => ({ ok: true }))
    core.scroll.append({
      type: 'talent.doctor.fixed',
      actor,
      summary: `Ran Talent doctor fix "${fix.label}" (${fix.action})${fix.title ? ` for "${fix.title}"` : ''}.`,
      data: {
        action: fix.action,
        findingId: fix.findingId,
        title: fix.title,
        ...(fix.params ? { params: fix.params } : {}),
      },
    })
    return result
  }

  const offPetition = core.scroll.on('petition.answered', (ev) => {
    const pid = String(ev.data?.id ?? '')
    const pending = pid ? pendingPetitionFixes.get(pid) : undefined
    if (!pending) return
    pendingPetitionFixes.delete(pid)
    if (Number(ev.data?.chosen) !== 0 || !isOwner(ev.actor)) return
    void executeDoctorFix(pending, ev.actor).catch((err) => {
      console.error('[talent-control] petition doctor fix failed:', err)
    })
  })

  const offPetitionDismissed = core.scroll.on('petition.dismissed', (ev) => { pendingPetitionFixes.delete(String(ev.data?.id ?? '')) })

  // ── HTTP routes (all owner-only system infrastructure) ──────────────────────
  core.app.get('/api/talent/control', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const [h, pw, fixes] = await Promise.all([fetchHealth(), pathways(), doctorFixes()])
    return c.json({
      up: h.up,
      ok: h.ok,
      local: h.local ?? latestStatus,
      lease: activeLease,
      pathways: pw,
      doctorFixes: fixes,
    })
  })

  core.app.post('/api/talent/standby', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown; standby?: unknown; pauseHours?: unknown } | null
    const enabled =
      typeof body?.enabled === 'boolean'
        ? body.enabled
        : typeof body?.standby === 'boolean'
          ? body.standby
          : undefined
    if (enabled === undefined) {
      throw new ToolError('enabled (boolean) is required.', 400)
    }
    const pauseHours = typeof body?.pauseHours === 'number' ? body.pauseHours : undefined
    return c.json(await setStandby(enabled, c.get('actor'), pauseHours))
  })

  core.app.post('/api/talent/lease', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = (await c.req.json().catch(() => ({}))) as {
      holder?: unknown
      vision?: unknown
      minCtx?: unknown
      tier?: unknown
      profile?: unknown
      ttlSec?: unknown
    }
    const holder =
      typeof body?.holder === 'string' && body.holder.trim()
        ? body.holder.trim()
        : `miracle:owner:${c.get('actor').id}`
    const tier = body?.tier === 'fast-ista' || body?.tier === 'deep-iq4' ? body.tier : undefined
    const res = await lease({
      holder,
      ...(typeof body?.vision === 'boolean' ? { vision: body.vision } : {}),
      ...(typeof body?.minCtx === 'number' && Number.isFinite(body.minCtx) ? { minCtx: body.minCtx } : {}),
      ...(tier ? { tier } : {}),
      ...(typeof body?.profile === 'string' && body.profile.trim() ? { profile: body.profile.trim() } : {}),
      ...(typeof body?.ttlSec === 'number' && Number.isFinite(body.ttlSec) ? { ttlSec: body.ttlSec } : {}),
    })
    if (!res.ok) {
      const status = res.code === 'conflict' || res.code === 'busy' || res.code === 'already_leased' ? 409 : 503
      return c.json(res, status as any)
    }
    return c.json(res)
  })

  core.app.delete('/api/talent/lease', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const qHolder = c.req.query('holder')
    const body = (await c.req.json().catch(() => ({}))) as { holder?: unknown }
    const holder =
      (typeof qHolder === 'string' && qHolder.trim()) ||
      (typeof body?.holder === 'string' && body.holder.trim()) ||
      activeLease?.holder ||
      ''
    if (!holder) throw new ToolError('holder is required to release a lease.', 400)
    await releaseLease(holder)
    return c.json({ ok: true, holder })
  })

  core.app.get('/api/talent/pathways', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    return c.json(await pathways())
  })

  core.app.post('/api/talent/doctor/fix', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = (await c.req.json().catch(() => null)) as {
      action?: unknown
      params?: unknown
      findingId?: unknown
      title?: unknown
      immediate?: unknown
      openPetition?: unknown
    } | null
    const action = typeof body?.action === 'string' ? body.action.trim() : ''
    if (!action) throw new ToolError('action is required.', 400)

    const findingId = typeof body?.findingId === 'string' ? body.findingId.trim() : ''
    const fixes = await doctorFixes()
    const matched = fixes.find((f) => f.action === action && (!findingId || f.findingId === findingId))
    if (!matched) {
      throw new ToolError(`Action "${action}" is not in Talent's current finding fix allowlist.`, 400)
    }

    const params =
      body?.params && typeof body.params === 'object' && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : matched.params
    const title = typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : matched.title

    if (body?.openPetition === true) {
      const altar = core.services.altar
      if (!altar?.open) throw new ToolError('Altar is not available.', 503)
      const petition = altar.open({
        from: c.get('actor'),
        question: title
          ? `Run Talent fix "${matched.label}" for "${title}"?`
          : `Run Talent fix "${matched.label}"?`,
        context: `Talent doctor finding \`${matched.findingId}\` proposes allowlisted action \`${matched.action}\`.`,
        options: [
          { label: `Run fix: ${matched.label}`, consequence: `Executes Talent action ${matched.action}.` },
          { label: 'Leave it for now', consequence: 'No action will be taken.' },
        ],
        recommended: 0,
        undoable: false,
      })
      pendingPetitionFixes.set(petition.id, {
        action: matched.action,
        findingId: matched.findingId,
        label: matched.label,
        title,
        params,
      })
      return c.json({ ok: true, petition })
    }

    const result = await executeDoctorFix(
      { action: matched.action, findingId: matched.findingId, label: matched.label, title, params },
      c.get('actor'),
    )
    // Run from the panel: a card still asking for the same fix has its answer.
    for (const [pid, p] of [...pendingPetitionFixes]) {
      if (p.action !== matched.action || p.findingId !== matched.findingId) continue
      pendingPetitionFixes.delete(pid)
      try { core.services.altar?.withdraw?.(pid, c.get('actor')) } catch { /* answered in the meantime */ }
    }
    return c.json({ ok: true, action: matched.action, findingId: matched.findingId, result })
  })

  const service: TalentControlService = {
    status: () => ({ ...latestStatus }),
    glance: () => latestGlance,
    lease,
    releaseLease,
    setStandby,
    pathways,
    doctorFixes,
    dispose() {
      disposed = true
      if (sseReconnectTimer) {
        clearTimeout(sseReconnectTimer)
        sseReconnectTimer = null
      }
      sseAbort?.abort()
      sseAbort = null
      offPetition()
      offPetitionDismissed()
      pendingPetitionFixes.clear()
      if (activeControl === service) activeControl = null
    },
  }

  activeControl = service
  core.services.talentControl = service
  return service
}
