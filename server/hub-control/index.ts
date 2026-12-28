// Hub Service Lifecycle & Remote Git Update (`server/hub-control`).
// Strictly owner-only (OYAU) with fixed allowlisted systemd/git/npm actions (ROYT).
import { execFile, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { talentOn } from '../talent/enabled.ts'

const execFileAsync = promisify(execFile)

export interface HubServiceStatus {
  unit: string // 'miracle.service'
  active: boolean
  subState: string // e.g. 'running', 'inactive', 'unknown'
  pid: number
  uptimeSec: number
  supervised: boolean // true if INVOCATION_ID set or systemctl --user shows miracle.service active
  git: {
    isRepo: boolean
    branch: string
    commit: string
    shortCommit: string
    committedAt?: string
    remote: string
    upstream: string
    dirty: boolean
    dirtyFiles: string[]
    ahead: number
    behind: number
    incoming: { sha: string; subject: string }[]
    checkedAt?: string
    error?: string
  }
  updating: boolean
  lastUpdate?: {
    at: string
    ok: boolean
    from?: string
    to?: string
    updated: boolean
    restarted: boolean
    summary: string
    steps: { step: string; ok: boolean; detail?: string }[]
  }
  companions: {
    talent: {
      unit: string // 'talent.service'
      active: boolean
      subState: string
      up: boolean
      ok: boolean
      canControl: boolean
      /** true: this hub does not use Talent, so there is nothing to show */
      off?: boolean
    }
    llama: {
      up: boolean
      phase: string
      profile?: string
      canControl: boolean
    }
  }
}

export interface ExecResult {
  ok: boolean
  stdout: string
  stderr: string
  code?: number | null
  error?: string
}

export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; timeout?: number; env?: Record<string, string | undefined> },
) => Promise<ExecResult | { stdout?: string; stderr?: string }>

export type SpawnDetachedFn = (cmd: string, args: string[], opts?: { cwd?: string }) => void

export interface HubControlOptions {
  exec?: ExecFn
  spawnDetached?: SpawnDetachedFn
  fetch?: typeof fetch
  repoDir?: string
  talentDir?: string
  exit?: (code?: number) => void
  restartDelayMs?: number
  invocationId?: string
}

const MIRACLE_UNIT = 'miracle.service'
const TALENT_UNIT = 'talent.service'

const ALLOWED_TARGETS = new Set(['talent', 'llama'])
const ALLOWED_ACTIONS: Record<string, Set<string>> = {
  talent: new Set(['start', 'stop', 'restart', 'update']),
  llama: new Set(['start', 'stop', 'restart']),
}

function assertOwner(actor: Actor | undefined | null): asserts actor is Actor {
  if (!isOwner(actor)) {
    throw new ToolError('Only an owner may manage hub services.', 403)
  }
}

function requireConfirm(body: unknown): void {
  const b = body as { confirm?: unknown } | null | undefined
  if (b?.confirm !== true) {
    throw new ToolError('Confirmation required: pass { confirm: true }.', 400)
  }
}

async function defaultExec(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number; env?: Record<string, string | undefined> } = {},
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeout ?? 15_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    })
    return { ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: 0 }
  } catch (err: any) {
    return {
      ok: false,
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? ''),
      code: typeof err?.code === 'number' ? err.code : null,
      error: err?.message ?? String(err),
    }
  }
}

function defaultSpawnDetached(cmd: string, args: string[], opts: { cwd?: string } = {}): void {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('error', (err) => {
    console.error(`[hub-control] detached spawn failed (${cmd} ${args.join(' ')}):`, err)
  })
  child.unref()
}

function parsePorcelain(stdout: string): string[] {
  const files: string[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw.trim()) continue
    files.push(raw.length > 3 ? raw.slice(3).trim() : raw.trim())
  }
  return files
}

function parseSystemctlShow(stdout: string): { active: boolean; subState: string; pid: number } {
  const props: Record<string, string> = {}
  for (const line of stdout.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq > 0) props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  const activeState = props.ActiveState || 'unknown'
  const subState = props.SubState || 'unknown'
  const pid = Number.parseInt(props.MainPID ?? '0', 10)
  return {
    active: activeState === 'active',
    subState,
    pid: Number.isFinite(pid) && pid > 0 ? pid : 0,
  }
}

function trimErr(res: ExecResult): string {
  return (res.stderr || res.stdout || res.error || 'Command failed').trim().slice(0, 300)
}

async function readResponseError(res: Response): Promise<string> {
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

export function register(core: Core, opts: HubControlOptions = {}) {
  const repoDir = opts.repoDir ?? process.cwd()
  const talentDir = opts.talentDir ?? join(homedir(), 'talent')
  const doFetch = opts.fetch ?? fetch
  const spawnDetached = opts.spawnDetached ?? defaultSpawnDetached
  const exitFn = opts.exit ?? ((code = 0) => process.exit(code))
  const restartDelayMs = opts.restartDelayMs ?? 600
  const stopRestartDelayMs = opts.restartDelayMs ?? 400

  const exec = async (
    cmd: string,
    args: string[],
    runOpts: { cwd?: string; timeout?: number; env?: Record<string, string | undefined> } = {},
  ): Promise<ExecResult> => {
    if (!opts.exec) return defaultExec(cmd, args, runOpts)
    try {
      const res: any = await opts.exec(cmd, args, runOpts)
      if (typeof res?.ok === 'boolean') {
        return {
          ok: res.ok,
          stdout: String(res.stdout ?? ''),
          stderr: String(res.stderr ?? ''),
          code: res.code ?? (res.ok ? 0 : 1),
          error: res.error,
        }
      }
      return {
        ok: true,
        stdout: String(res?.stdout ?? ''),
        stderr: String(res?.stderr ?? ''),
        code: 0,
      }
    } catch (err: any) {
      return {
        ok: false,
        stdout: String(err?.stdout ?? ''),
        stderr: String(err?.stderr ?? ''),
        code: typeof err?.code === 'number' ? err.code : null,
        error: err?.message ?? String(err),
      }
    }
  }

  let updating = false
  let checkedAt: string | undefined
  let lastUpdate: HubServiceStatus['lastUpdate'] | undefined

  async function queryUnit(unit: string): Promise<{ available: boolean; active: boolean; subState: string; pid: number }> {
    const res = await exec(
      'systemctl',
      ['--user', 'show', unit, '--property=ActiveState,SubState,MainPID', '--no-pager'],
      { timeout: 5000 },
    )
    if (!res.ok) {
      return { available: false, active: false, subState: 'unknown', pid: 0 }
    }
    return { available: true, ...parseSystemctlShow(res.stdout) }
  }

  function isSupervised(unitActive: boolean): boolean {
    const inv = opts.invocationId !== undefined ? opts.invocationId : process.env.INVOCATION_ID
    return Boolean(inv && String(inv).trim()) || unitActive
  }

  async function readGitStatus(): Promise<HubServiceStatus['git']> {
    const base: HubServiceStatus['git'] = {
      isRepo: false,
      branch: '',
      commit: '',
      shortCommit: '',
      remote: 'origin',
      upstream: '',
      dirty: false,
      dirtyFiles: [],
      ahead: 0,
      behind: 0,
      incoming: [],
      ...(checkedAt ? { checkedAt } : {}),
    }

    const inside = await exec('git', ['-C', repoDir, 'rev-parse', '--is-inside-work-tree'], { timeout: 5000 })
    if (!inside.ok || inside.stdout.trim() !== 'true') {
      return { ...base, error: trimErr(inside) || 'Not a git repository.' }
    }

    const [branchRes, commitRes, shortRes, committedAtRes, statusRes, upstreamRes] = await Promise.all([
      exec('git', ['-C', repoDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'rev-parse', '--short', 'HEAD'], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'log', '-1', '--format=%cI'], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'status', '--porcelain'], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { timeout: 5000 }),
    ])

    const branch = branchRes.ok ? branchRes.stdout.trim() : ''
    const commit = commitRes.ok ? commitRes.stdout.trim() : ''
    const shortCommit = shortRes.ok ? shortRes.stdout.trim() : commit.slice(0, 7)
    const committedAt = committedAtRes.ok && committedAtRes.stdout.trim() ? committedAtRes.stdout.trim() : undefined
    const dirtyFiles = statusRes.ok ? parsePorcelain(statusRes.stdout) : []
    const dirty = dirtyFiles.length > 0

    const tracked = upstreamRes.ok ? upstreamRes.stdout.trim() : ''
    const upstream = tracked || (branch && branch !== 'HEAD' ? `origin/${branch}` : 'origin/main')
    const slashIdx = upstream.indexOf('/')
    const remote = slashIdx > 0 ? upstream.slice(0, slashIdx) : 'origin'

    const [revListRes, logRes] = await Promise.all([
      exec('git', ['-C', repoDir, 'rev-list', '--left-right', '--count', `HEAD...${upstream}`], { timeout: 5000 }),
      exec('git', ['-C', repoDir, 'log', '--oneline', `HEAD..${upstream}`, '-n', '15'], { timeout: 5000 }),
    ])

    let ahead = 0
    let behind = 0
    if (revListRes.ok) {
      const parts = revListRes.stdout.trim().split(/\s+/)
      ahead = Number.parseInt(parts[0] ?? '0', 10) || 0
      behind = Number.parseInt(parts[1] ?? '0', 10) || 0
    }

    const incoming: { sha: string; subject: string }[] = []
    if (logRes.ok) {
      for (const line of logRes.stdout.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const m = /^(\S+)\s+(.*)$/.exec(trimmed)
        if (m) incoming.push({ sha: m[1], subject: m[2] })
      }
    }

    return {
      isRepo: true,
      branch,
      commit,
      shortCommit,
      ...(committedAt ? { committedAt } : {}),
      remote,
      upstream,
      dirty,
      dirtyFiles,
      ahead,
      behind,
      incoming,
      ...(checkedAt ? { checkedAt } : {}),
    }
  }

  async function readCompanions(talentUnit: { available: boolean; active: boolean; subState: string }) {
    let health: { up: boolean; ok: boolean; model?: string; error?: string } = { up: false, ok: false }
    try {
      const res = await core.services.talent?.health?.()
      if (res && typeof res === 'object') {
        health = {
          up: Boolean(res.up),
          ok: Boolean(res.ok),
          ...(typeof res.model === 'string' ? { model: res.model } : {}),
        }
      }
    } catch {
      // Talent unavailable
    }

    // The engine is Seraph's now: read its state from Miracle's door to Seraph.
    let st: any = null
    try { st = core.choir?.state?.() ?? null } catch { st = null }
    const seraphUp = Boolean(st?.reachable) && st?.provider === 'seraph'
    const blocked = typeof st?.localStatus?.blocked === 'string' ? st.localStatus.blocked : undefined
    const profile = (typeof st?.localStatus?.profile === 'string' && st.localStatus.profile) || (typeof st?.localStatus?.engine === 'string' && st.localStatus.engine) || undefined
    const phase = !seraphUp ? 'unknown' : (typeof st?.seraph?.phase === 'string' && st.seraph.phase) || blocked || 'ready'

    return {
      talent: {
        unit: TALENT_UNIT,
        active: talentUnit.active,
        subState: talentUnit.subState,
        up: health.up,
        ok: health.ok,
        canControl: talentUnit.available,
        ...(talentOn(core) ? {} : { off: true }),
      },
      llama: {
        up: seraphUp && !blocked,
        phase,
        ...(profile ? { profile } : {}),
        canControl: seraphUp,
      },
    }
  }

  async function getStatus(): Promise<HubServiceStatus> {
    const [miracleUnit, talentUnit, git] = await Promise.all([
      queryUnit(MIRACLE_UNIT),
      talentOn(core) ? queryUnit(TALENT_UNIT) : { available: false, active: false, subState: 'off' },
      readGitStatus(),
    ])
    const companions = await readCompanions(talentUnit)
    return {
      unit: MIRACLE_UNIT,
      active: miracleUnit.active,
      subState: miracleUnit.subState,
      pid: miracleUnit.pid > 0 ? miracleUnit.pid : process.pid,
      uptimeSec: Math.floor(process.uptime()),
      supervised: isSupervised(miracleUnit.active),
      git,
      updating,
      ...(lastUpdate ? { lastUpdate } : {}),
      companions,
    }
  }

  async function checkUpdates(actor: Actor): Promise<HubServiceStatus> {
    const res = await exec('git', ['-C', repoDir, 'fetch', '--prune', 'origin'], {
      timeout: 20_000,
      env: { GIT_TERMINAL_PROMPT: '0' },
    })
    if (!res.ok) {
      throw new ToolError(`Failed to fetch updates from origin: ${trimErr(res)}`, 502)
    }
    checkedAt = core.now()
    const status = await getStatus()
    const summary =
      status.git.behind > 0
        ? `Checked for Miracle updates: ${status.git.behind} incoming ${status.git.behind === 1 ? 'commit' : 'commits'} on ${status.git.upstream}.`
        : 'Checked for Miracle updates: Miracle is up to date.'
    core.scroll.append({
      type: 'hub.update.checked',
      actor,
      summary,
      data: {
        branch: status.git.branch,
        upstream: status.git.upstream,
        ahead: status.git.ahead,
        behind: status.git.behind,
      },
    })
    return status
  }

  async function runUpdate(
    actor: Actor,
    input: { restart?: boolean; allowBranch?: boolean } = {},
  ) {
    if (updating) {
      throw new ToolError('A Miracle update is already running.', 409)
    }
    updating = true
    try {
      const preGit = await readGitStatus()
      if (!preGit.isRepo) {
        throw new ToolError('Miracle directory is not a git repository.', 409)
      }
      if (preGit.dirty) {
        const preview = preGit.dirtyFiles.slice(0, 10).join(', ')
        const more = preGit.dirtyFiles.length > 10 ? ` (and ${preGit.dirtyFiles.length - 10} more)` : ''
        throw new ToolError(
          `Cannot update Miracle while working tree has uncommitted changes: ${preview}${more}.`,
          409,
        )
      }
      if (!preGit.branch || preGit.branch === 'HEAD') {
        throw new ToolError('Cannot update Miracle from a detached HEAD. Check out main first.', 409)
      }
      if (preGit.branch !== 'main' && input.allowBranch !== true) {
        throw new ToolError(
          `Cannot update Miracle from branch "${preGit.branch}". Switch to main or pass allowBranch: true.`,
          409,
        )
      }

      const branch = preGit.branch
      const targetRef = `origin/${branch}`
      const from = preGit.shortCommit
      const steps: { step: string; ok: boolean; detail?: string }[] = []

      core.scroll.append({
        type: 'hub.update.started',
        actor,
        summary: `Started updating Miracle on ${branch} from ${targetRef}.`,
        data: { branch, from },
      })

      const failStep = (step: string, detail: string, statusCode = 500): never => {
        steps.push({ step, ok: false, detail })
        const summary = `Miracle update failed at ${step}: ${detail}`
        lastUpdate = {
          at: core.now(),
          ok: false,
          from,
          updated: false,
          restarted: false,
          summary,
          steps,
        }
        core.scroll.append({
          type: 'hub.update.failed',
          actor,
          summary,
          data: { step, detail, from },
        })
        throw new ToolError(summary, statusCode)
      }

      // 1. Fetch
      const fetchRes = await exec('git', ['-C', repoDir, 'fetch', '--prune', 'origin'], {
        timeout: 20_000,
        env: { GIT_TERMINAL_PROMPT: '0' },
      })
      if (!fetchRes.ok) failStep('fetch', trimErr(fetchRes), 502)
      checkedAt = core.now()
      steps.push({ step: 'fetch', ok: true })

      // 2. Check behind count
      const countRes = await exec(
        'git',
        ['-C', repoDir, 'rev-list', '--left-right', '--count', `HEAD...${targetRef}`],
        { timeout: 10_000 },
      )
      if (!countRes.ok) failStep('compare', trimErr(countRes), 502)
      const countParts = countRes.stdout.trim().split(/\s+/)
      const behind = Number.parseInt(countParts[1] ?? '0', 10) || 0

      if (behind === 0) {
        steps.push({ step: 'compare', ok: true, detail: 'Already up to date' })
        const summary = 'Miracle is already up to date.'
        lastUpdate = {
          at: core.now(),
          ok: true,
          from,
          to: from,
          updated: false,
          restarted: false,
          summary,
          steps,
        }
        updating = false
        const status = await getStatus()
        return {
          ok: true,
          updated: false,
          restarted: false,
          from,
          to: from,
          summary,
          steps,
          status,
        }
      }
      steps.push({ step: 'compare', ok: true, detail: `${behind} incoming commit(s)` })

      // 3. Check package.json / package-lock.json diff
      const depsDiff = await exec(
        'git',
        ['-C', repoDir, 'diff', '--name-only', `HEAD..${targetRef}`, '--', 'package.json', 'package-lock.json'],
        { timeout: 10_000 },
      )
      const depsChanged = depsDiff.ok && depsDiff.stdout.trim().length > 0
      steps.push({
        step: 'deps-check',
        ok: true,
        detail: depsChanged ? 'package files changed' : 'no dependency changes',
      })

      // 4. Fast-forward pull
      const pullRes = await exec('git', ['-C', repoDir, 'pull', '--ff-only', 'origin', branch], {
        timeout: 30_000,
        env: { GIT_TERMINAL_PROMPT: '0' },
      })
      if (!pullRes.ok) failStep('pull', trimErr(pullRes), 409)
      steps.push({ step: 'pull', ok: true })

      // 5. Install dependencies if changed
      if (depsChanged) {
        const installRes = await exec('npm', ['install', '--no-audit', '--no-fund'], {
          cwd: repoDir,
          timeout: 180_000,
        })
        if (!installRes.ok) failStep('install', trimErr(installRes), 500)
        steps.push({ step: 'install', ok: true })
      }

      // 6. Rebuild Vite bundle
      const buildRes = await exec('npm', ['run', 'build'], {
        cwd: repoDir,
        timeout: 180_000,
      })
      if (!buildRes.ok) failStep('build', trimErr(buildRes), 500)
      steps.push({ step: 'build', ok: true })

      // 7. Record new commit + lastUpdate + Scroll
      const newCommitRes = await exec('git', ['-C', repoDir, 'rev-parse', '--short', 'HEAD'], { timeout: 5000 })
      const to = newCommitRes.ok && newCommitRes.stdout.trim() ? newCommitRes.stdout.trim() : from
      const miracleUnit = await queryUnit(MIRACLE_UNIT)
      const supervised = isSupervised(miracleUnit.active)
      const restarted = input.restart !== false && supervised
      if (restarted) {
        steps.push({ step: 'restart', ok: true, detail: `Scheduled ${MIRACLE_UNIT} restart` })
      }

      const summary = `Miracle updated from ${from} to ${to}.`
      lastUpdate = {
        at: core.now(),
        ok: true,
        from,
        to,
        updated: true,
        restarted,
        summary,
        steps,
      }

      core.scroll.append({
        type: 'hub.updated',
        actor,
        summary,
        data: { from, to, restarted, depsChanged },
      })

      // 8. Schedule detached restart if supervised
      if (restarted) {
        const timer = setTimeout(() => {
          spawnDetached('systemctl', ['--user', 'restart', MIRACLE_UNIT], { cwd: repoDir })
        }, restartDelayMs)
        timer.unref()
      }

      updating = false
      const status = await getStatus()
      return {
        ok: true,
        updated: true,
        restarted,
        from,
        to,
        summary,
        steps,
        status,
      }
    } finally {
      updating = false
    }
  }

  // ── Routes (all strictly owner-only) ────────────────────────────────────────
  core.app.get('/api/hub/service', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    return c.json(await getStatus())
  })

  core.app.post('/api/hub/service/check', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    return c.json(await checkUpdates(c.get('actor')))
  })

  core.app.post('/api/hub/service/update', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = (await c.req.json().catch(() => null)) as {
      confirm?: unknown
      restart?: unknown
      allowBranch?: unknown
    } | null
    requireConfirm(body)
    const restart = typeof body?.restart === 'boolean' ? body.restart : true
    const allowBranch = body?.allowBranch === true
    return c.json(await runUpdate(c.get('actor'), { restart, allowBranch }))
  })

  core.app.post('/api/hub/service/restart', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = await c.req.json().catch(() => null)
    requireConfirm(body)

    const unit = await queryUnit(MIRACLE_UNIT)
    const supervised = isSupervised(unit.active)
    const summary = 'Miracle is restarting.'
    core.scroll.append({
      type: 'hub.restarting',
      actor: c.get('actor'),
      summary,
      data: { supervised },
    })

    const timer = setTimeout(() => {
      if (supervised) {
        spawnDetached('systemctl', ['--user', 'restart', MIRACLE_UNIT], { cwd: repoDir })
      } else {
        exitFn(0)
      }
    }, stopRestartDelayMs)
    timer.unref()

    return c.json({ ok: true, action: 'restart', supervised, summary })
  })

  core.app.post('/api/hub/service/stop', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const body = await c.req.json().catch(() => null)
    requireConfirm(body)

    const unit = await queryUnit(MIRACLE_UNIT)
    const supervised = isSupervised(unit.active)
    const summary = 'Miracle is stopping.'
    core.scroll.append({
      type: 'hub.stopping',
      actor: c.get('actor'),
      summary,
      data: { supervised },
    })

    const timer = setTimeout(() => {
      if (supervised) {
        spawnDetached('systemctl', ['--user', 'stop', MIRACLE_UNIT], { cwd: repoDir })
      } else {
        exitFn(0)
      }
    }, stopRestartDelayMs)
    timer.unref()

    return c.json({ ok: true, action: 'stop', supervised, summary })
  })

  core.app.post('/api/hub/service/start', requireYou, (c) => {
    assertOwner(c.get('actor'))
    return c.json({
      ok: true,
      action: 'start',
      alreadyRunning: true,
      summary: 'Miracle is already running.',
    })
  })

  core.app.post('/api/hub/services/:target/:action', requireYou, async (c) => {
    assertOwner(c.get('actor'))
    const target = c.req.param('target')
    const action = c.req.param('action')

    if (!ALLOWED_TARGETS.has(target)) {
      throw new ToolError(`Unknown service target "${target}".`, 400)
    }
    if (target === 'talent' && !talentOn(core)) throw new ToolError('Talent is turned off on this hub.', 404)
    if (!ALLOWED_ACTIONS[target].has(action)) {
      throw new ToolError(`Action "${action}" is not allowed for "${target}".`, 400)
    }

    const body = await c.req.json().catch(() => null)
    if (action !== 'start') {
      requireConfirm(body)
    }

    const talentUrl = String(core.config.talentUrl ?? '').trim().replace(/\/+$/, '')
    let summary = ''

    if (target === 'talent') {
      if (action === 'start' || action === 'stop' || action === 'restart') {
        const res = await exec('systemctl', ['--user', action, TALENT_UNIT], { timeout: 20_000 })
        if (!res.ok) {
          throw new ToolError(`Failed to ${action} ${TALENT_UNIT}: ${trimErr(res)}`, 502)
        }
        const verb = action === 'start' ? 'Started' : action === 'stop' ? 'Stopped' : 'Restarted'
        summary = `${verb} Talent (${TALENT_UNIT}).`
      } else {
        // talent/update: try Talent's own action first if up, else local repo update + rebuild + restart
        let doneViaTalent = false
        let talentUp = false
        try {
          const h = await core.services.talent?.health?.()
          talentUp = Boolean(h?.up)
        } catch {
          talentUp = false
        }

        if (talentUrl && (talentUp || !core.services.talent?.health)) {
          try {
            const res = await doFetch(`${talentUrl}/api/systems/actions/talent.update`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-talent': '1' },
              body: JSON.stringify({ params: {}, confirm: true }),
              signal: AbortSignal.timeout(30_000),
            })
            if (res.ok) {
              doneViaTalent = true
              summary = 'Updated Talent via Talent action.'
            } else if (res.status === 409 || res.status === 400) {
              const msg = await readResponseError(res)
              if (res.status === 409 || !/unknown|not found|no such/i.test(msg)) {
                throw new ToolError(`Talent update refused: ${msg}`, res.status)
              }
            }
            // 404 / 501 / 502 / 503 / unknown action falls back to local update below
          } catch (err) {
            if (err instanceof ToolError) throw err
            // Talent unreachable; fall back to local update below
          }
        }

        if (!doneViaTalent) {
          const st = await exec('git', ['-C', talentDir, 'status', '--porcelain'], { timeout: 5000 })
          if (!st.ok) {
            throw new ToolError(`Could not inspect Talent repository at ${talentDir}: ${trimErr(st)}`, 500)
          }
          const dirtyFiles = parsePorcelain(st.stdout)
          if (dirtyFiles.length > 0) {
            throw new ToolError(
              `Cannot update Talent while ${talentDir} has uncommitted changes: ${dirtyFiles.join(', ')}.`,
              409,
            )
          }

          const pull = await exec('git', ['-C', talentDir, 'pull', '--ff-only'], {
            timeout: 30_000,
            env: { GIT_TERMINAL_PROMPT: '0' },
          })
          if (!pull.ok) {
            throw new ToolError(`Talent git pull failed: ${trimErr(pull)}`, 502)
          }

          const build = await exec('npm', ['run', 'build'], {
            cwd: talentDir,
            timeout: 180_000,
          })
          if (!build.ok) {
            throw new ToolError(`Talent build failed: ${trimErr(build)}`, 500)
          }

          const restart = await exec('systemctl', ['--user', 'restart', TALENT_UNIT], { timeout: 20_000 })
          if (!restart.ok) {
            throw new ToolError(`Failed to restart ${TALENT_UNIT} after update: ${trimErr(restart)}`, 502)
          }
          summary = 'Updated and restarted Talent.'
        }
      }
    } else {
      // target === 'llama': the engine is Seraph's. Seraph asks for confirmation on a risky action; the owner
      // confirmed here already (requireConfirm above), so Miracle passes that on.
      const door = (core.services.choir as any)?.client
      if (!door?.action) throw new ToolError('Seraph is not set up in Miracle, so the engine cannot be controlled.', 503)
      try {
        await door.action(action, action !== 'start')
      } catch (err: any) {
        if (err?.unreachable) throw new ToolError('Seraph is not answering, so the engine cannot be controlled.', 503)
        if (err?.status === 401 || err?.status === 403) throw new ToolError('Seraph does not let Miracle control the engine: its token needs the engine-control scope.', 403)
        throw new ToolError(`Seraph refused to ${action} the engine: ${err?.message ?? err}`, err?.status && err.status < 500 ? err.status : 502)
      }
      const verb = action === 'start' ? 'Started' : action === 'stop' ? 'Stopped' : 'Restarted'
      summary = `${verb} the local engine through Seraph.`
    }

    core.scroll.append({
      type: 'hub.service.action',
      actor: c.get('actor'),
      summary,
      data: { target, action },
    })
    return c.json({ ok: true, target, action, summary })
  })

  // ── Tools ─────────────────────────────────────────────────────────────────
  core.tools.register({
    name: 'hub.service.status',
    plugin: 'hub-control',
    description: 'Read Miracle service status, git branch/commit/incoming updates, and companion Talent/llama state.',
    palette: { title: 'Hub service status', group: 'Hub' },
    inputSchema: { type: 'object', properties: {} },
    handler: async () => getStatus(),
  })

  core.tools.register({
    name: 'hub.service.update',
    plugin: 'hub-control',
    description: 'Fetch from origin, fast-forward pull Miracle, install deps if changed, rebuild the web bundle, and schedule a supervised restart.',
    gated: true,
    palette: { title: 'Update Miracle', group: 'Hub' },
    inputSchema: {
      type: 'object',
      properties: {
        restart: { type: 'boolean', description: 'Restart miracle.service after updating (default true when supervised).' },
        allowBranch: { type: 'boolean', description: 'Allow updating when checked out on a branch other than main.' },
      },
    },
    handler: async (input, ctx) => {
      assertOwner(ctx.actor)
      return runUpdate(ctx.actor, {
        restart: typeof input?.restart === 'boolean' ? input.restart : true,
        allowBranch: input?.allowBranch === true,
      })
    },
  })

  return {
    status: getStatus,
    check: checkUpdates,
    update: runUpdate,
  }
}
