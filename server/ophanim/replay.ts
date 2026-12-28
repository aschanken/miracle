// Errand replay: merge messages, steps, branch commits, Scroll lines, progress reports,
// and Seal checks into one chronological timeline with `why` jump hints.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ErrandState, Seal, ScrollEvent } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { getStallMinutes } from './settings.ts'
import type { ErrandRecord, ErrandStep, OphanimStore } from './store.ts'
import { isGitRepo } from './worktree.ts'

const execFileAsync = promisify(execFile)

export type ReplayEntryKind = 'message' | 'step' | 'commit' | 'scroll' | 'progress' | 'check'
export type ReplayWhyKind = 'first_failing_check' | 'stall_without_commit' | 'petition_raised'

export interface ReplayEntry {
  at: string
  kind: ReplayEntryKind
  actor: string
  summary: string
  detail?: Record<string, unknown>
  why?: ReplayWhyKind
}

export interface ReplayWhyHint {
  index: number
  at: string
  kind: ReplayWhyKind
  summary: string
}

export interface ErrandReplay {
  errand: string
  project: string
  title: string
  state: ErrandState
  stallMinutes: number
  timeline: ReplayEntry[]
  why: ReplayWhyHint[]
}

export interface BuildReplayOptions {
  resolveProjectPath?: (projectId: string) => Promise<string | undefined>
  /** Override current time (ms) for deterministic tests. */
  nowMs?: number
}

const KIND_ORDER: Record<ReplayEntryKind, number> = {
  step: 0,
  commit: 1,
  progress: 2,
  message: 3,
  check: 4,
  scroll: 5,
}

const NON_ACTIVE_STEPS = new Set([
  'created',
  'sealed',
  'approved',
  'stopped',
  'failed',
  'stalled',
  'budget_overrun',
  'merge_conflict',
  'question_limit_reached',
  'worktree_reaped',
])

const WORK_BOUNDARY_STEPS = new Set([
  'sealed',
  'approved',
  'stopped',
  'failed',
  'stalled',
  'budget_overrun',
  'merge_conflict',
  'question_limit_reached',
  'worktree_reaped',
])

function normalizeIso(ts: string | undefined, fallback: string): string {
  if (!ts) return fallback
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback
}

function truncateLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return flat.slice(0, max - 1) + '…'
}

function tableExists(core: Core, name: string): boolean {
  const row = core.db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name)
  return Boolean(row)
}

function columnExists(core: Core, table: string, column: string): boolean {
  if (!tableExists(core, table)) return false
  const cols = core.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return cols.some((c) => c.name === column)
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 15_000,
  })
  return String(stdout)
}

interface GitCommitInfo {
  sha: string
  at: string
  author: string
  subject: string
  task?: string
}

function parseGitLog(stdout: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = []
  const records = stdout.split('\x1e')
  for (const raw of records) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const parts = trimmed.split('\x1f')
    const [sha, iso, author, subject, body = ''] = parts
    if (!sha || !iso) continue
    const taskMatch = body.match(/^Task:\s*(.+)$/im)
    commits.push({
      sha: sha.trim(),
      at: normalizeIso(iso.trim(), iso.trim()),
      author: (author || 'git').trim(),
      subject: (subject || '(no subject)').trim(),
      task: taskMatch ? taskMatch[1].trim() : undefined,
    })
  }
  return commits
}

async function listBranchCommits(
  projectPath: string | undefined,
  rec: ErrandRecord,
): Promise<GitCommitInfo[]> {
  const branch = rec.errand.branch
  if (!branch) return []

  const candidates = [projectPath, rec.errand.worktree].filter(
    (d): d is string => typeof d === 'string' && d.length > 0 && existsSync(d),
  )
  let gitDir: string | undefined
  for (const dir of candidates) {
    if (await isGitRepo(dir)) {
      gitDir = dir
      break
    }
  }
  if (!gitDir) return []

  const fmt = '--format=%H%x1f%aI%x1f%an%x1f%s%x1f%b%x1e'
  const base = rec.baseBranch

  // 1. Unmerged errand branch: commits reachable from branch but not base.
  if (base) {
    try {
      const out = await git(gitDir, ['log', '--reverse', fmt, `${base}..${branch}`])
      const parsed = parseGitLog(out)
      if (parsed.length > 0) return parsed
    } catch { /* try merged / fallback paths */ }

    // 2. Already merged with --no-ff: find merge commit whose 2nd parent is branch tip (or message names branch).
    try {
      let branchSha = ''
      try {
        branchSha = (await git(gitDir, ['rev-parse', '--verify', `refs/heads/${branch}`])).trim()
      } catch { /* branch ref may have been pruned after merge */ }

      const merges = await git(gitDir, ['rev-list', '--merges', '--parents', '-n', '200', base])
      for (const line of merges.split('\n')) {
        const toks = line.trim().split(/\s+/)
        if (toks.length < 3) continue
        const [mergeSha, p1, p2] = toks
        if (branchSha && p2 === branchSha) {
          const out = await git(gitDir, ['log', '--reverse', fmt, `${p1}..${p2}`])
          return parseGitLog(out)
        }
        if (!branchSha) {
          try {
            const msg = (await git(gitDir, ['show', '-s', '--format=%s', mergeSha])).trim()
            if (msg.includes(branch)) {
              const out = await git(gitDir, ['log', '--reverse', fmt, `${p1}..${p2}`])
              return parseGitLog(out)
            }
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  // 3. Fallback when baseBranch is absent: recent commits on branch since errand creation.
  try {
    const out = await git(gitDir, ['log', '--reverse', '-n', '50', `--since=${rec.errand.createdAt}`, fmt, branch])
    return parseGitLog(out)
  } catch {
    return []
  }
}

function summarizeStep(s: ErrandStep): { actor: string; summary: string } {
  const d = s.detail ?? {}
  switch (s.step) {
    case 'created':
      return {
        actor: 'ophanim',
        summary: `Errand created (worker: ${d.worker ?? 'default'}${d.node ? `, node: ${d.node}` : ''})`,
      }
    case 'worktree_ready':
      return {
        actor: 'scryer',
        summary: d.branch ? `Worktree ready on branch ${d.branch}` : 'Worktree ready',
      }
    case 'worker_started':
      return {
        actor: String(d.worker ?? 'worker'),
        summary: `Worker started (${d.worker ?? 'worker'}${d.model ? `, ${d.model}` : ''}${d.sandboxed === false ? ', unsandboxed' : ''})`,
      }
    case 'permission':
      return {
        actor: 'scryer',
        summary: `Permission ${d.decision ?? 'checked'} for ${d.tool ?? 'tool'}${d.reason ? `: ${d.reason}` : ''}`,
      }
    case 'permission_settled':
      return {
        actor: 'scryer',
        summary: `Permission ${d.allowed ? 'approved' : 'denied'} for ${d.tool ?? 'tool'}${d.petition ? ` (${d.petition})` : ''}`,
      }
    case 'worker_question':
      return {
        actor: 'scryer',
        summary: `Worker question #${d.count ?? '?'}: ${truncateLine(String(d.question ?? ''), 140)}`,
      }
    case 'question_limit_reached':
      return {
        actor: 'scryer',
        summary: `Worker exceeded question limit (${d.count ?? '?'})`,
      }
    case 'check_run':
      return {
        actor: 'scryer',
        summary: `Running check: ${truncateLine(String(d.command ?? ''), 140)}`,
      }
    case 'stall_nudge':
      return { actor: 'scryer', summary: 'Worker stalled; sent progress nudge' }
    case 'stalled':
      return { actor: 'scryer', summary: 'Worker remained silent after nudge; marked blocked' }
    case 'budget_overrun':
      return { actor: 'scryer', summary: 'Errand exceeded its budget limit' }
    case 'sealed':
      return {
        actor: 'scryer',
        summary: `Errand sealed (verdict: ${d.verdict ?? 'unknown'}, ${d.filesChanged ?? 0} files changed)`,
      }
    case 'approved':
      return {
        actor: String(d.approvedBy ?? 'you'),
        summary: `Errand approved by ${d.approvedBy ?? 'owner'}`,
      }
    case 'rejected':
      return {
        actor: 'you',
        summary: `Errand rejected: ${truncateLine(String(d.reason ?? ''), 140)}`,
      }
    case 'stopped':
      return { actor: 'ophanim', summary: 'Errand stopped' }
    case 'failed':
      return {
        actor: 'scryer',
        summary: `Errand failed: ${truncateLine(String(d.error ?? 'unknown error'), 140)}`,
      }
    case 'merge_conflict':
      return {
        actor: 'ophanim',
        summary: `Merge conflict: ${truncateLine(String(d.error ?? ''), 140)}`,
      }
    case 'resumed':
      return { actor: 'ophanim', summary: `Errand resumed (${d.reason ?? 'recovery'})` }
    case 'worktree_reaped':
      return { actor: 'ophanim', summary: `Worktree reaped after ${d.days ?? '?'} days` }
    default:
      return { actor: 'scryer', summary: s.step.replace(/_/g, ' ') }
  }
}

function loadFallbackSeal(core: Core, errandId: string): Seal | undefined {
  const file = join(core.config.dataDir, 'errands', errandId, 'seal.json')
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Seal
  } catch {
    return undefined
  }
}

function formatProgressSummary(data: Record<string, unknown> | undefined): string {
  if (!data) return 'Progress reported'
  const doing = typeof data.doing === 'string' && data.doing.trim() ? data.doing.trim() : ''
  const pct = typeof data.percent === 'number' && Number.isFinite(data.percent) ? ` (${Math.round(data.percent)}%)` : ''
  const blocked = typeof data.blocked === 'string' && data.blocked.trim() ? ` [blocked: ${data.blocked.trim()}]` : ''
  if (doing) return `${truncateLine(doing, 160)}${pct}${blocked}`
  if (blocked) return `Blocked: ${truncateLine(String(data.blocked), 160)}`
  return `Progress reported${pct}`
}

function isFailingCheckEntry(entry: ReplayEntry): boolean {
  if (entry.kind !== 'check') return false
  const d = entry.detail
  if (!d) return false
  if (d.passed === false) return true
  if (typeof d.exitCode === 'number' && d.exitCode !== 0) return true
  if (d.verdict === 'fail') return true
  return false
}

/**
 * Build the merged chronological replay timeline and `why` jump hints for an errand.
 */
export async function buildErrandReplay(
  core: Core,
  store: OphanimStore,
  errandId: string,
  opts: BuildReplayOptions = {},
): Promise<ErrandReplay | null> {
  const rec = store.getRecord(errandId)
  if (!rec) return null

  const errand = rec.errand
  const fallbackTs = errand.createdAt
  const entries: ReplayEntry[] = []

  // 1. Messages from `errand_messages`
  const messages = store.listMessages(errandId)
  const messageIds = new Set<number>()
  for (const m of messages) {
    messageIds.add(m.id)
    entries.push({
      at: normalizeIso(m.ts, fallbackTs),
      kind: 'message',
      actor: m.role,
      summary: truncateLine(m.text, 200),
      detail: {
        id: m.id,
        role: m.role,
        messageKind: m.kind,
        text: m.text,
        ...(m.data ? { data: m.data } : {}),
      },
    })
  }

  // 2. Steps from `errand_steps` (and convert check_failed / progress steps into their dedicated kinds)
  const steps = store.listSteps(errandId)
  let lastCheckCommand: string | undefined
  const seenProgressAt = new Set<string>()
  for (const s of steps) {
    const at = normalizeIso(s.ts, fallbackTs)
    if (s.step === 'check_run' && typeof s.detail?.command === 'string') {
      lastCheckCommand = s.detail.command
    }
    if (s.step === 'check_failed') {
      const exitCode = typeof s.detail?.exitCode === 'number' ? s.detail.exitCode : 1
      const attempt = s.detail?.attempt
      const cmd = typeof s.detail?.command === 'string' ? s.detail.command : lastCheckCommand
      entries.push({
        at,
        kind: 'check',
        actor: 'scryer',
        summary: `Check failed${cmd ? ` (${truncateLine(cmd, 80)})` : ''} — attempt ${attempt ?? '?'}, exit ${exitCode}`,
        detail: {
          source: 'step',
          stepId: s.id,
          step: s.step,
          passed: false,
          exitCode,
          ...(attempt != null ? { attempt } : {}),
          ...(cmd ? { command: cmd } : {}),
        },
      })
      continue
    }
    if (s.step === 'progress') {
      seenProgressAt.add(at)
      entries.push({
        at,
        kind: 'progress',
        actor: String(s.detail?.actor ?? errand.worker),
        summary: formatProgressSummary(s.detail),
        detail: { stepId: s.id, ...(s.detail ?? {}) },
      })
      continue
    }
    const { actor, summary } = summarizeStep(s)
    entries.push({
      at,
      kind: 'step',
      actor,
      summary,
      detail: { id: s.id, step: s.step, ...(s.detail ?? {}) },
    })
  }

  // 3. Branch commits (with commit time)
  const projectPath = opts.resolveProjectPath
    ? await opts.resolveProjectPath(errand.project)
    : undefined
  const commits = await listBranchCommits(projectPath, rec)
  for (const c of commits) {
    entries.push({
      at: c.at,
      kind: 'commit',
      actor: c.author,
      summary: `${c.sha.slice(0, 7)} ${c.subject}`,
      detail: {
        sha: c.sha,
        shortSha: c.sha.slice(0, 7),
        subject: c.subject,
        author: c.author,
        ...(c.task ? { task: c.task } : {}),
      },
    })
  }

  // 4. Scroll lines for this errand (deduplicating redundant `errand.message` echoes)
  const scrollEvents: ScrollEvent[] = core.db
    .prepare('SELECT * FROM scroll WHERE errand = ? ORDER BY id ASC')
    .all(errandId)
    .map((r: any) => ({
      id: Number(r.id),
      ts: r.ts,
      type: r.type,
      actor: { kind: r.actor_kind, id: r.actor_id, name: r.actor_name ?? undefined },
      project: r.project ?? undefined,
      errand: r.errand ?? undefined,
      summary: r.summary,
      data: r.data ? JSON.parse(r.data) : undefined,
    }))

  const seenPetitionIds = new Set<string>()
  let sawVerifierScroll = false

  for (const ev of scrollEvents) {
    if (ev.type === 'errand.message' && ev.data?.id != null && messageIds.has(Number(ev.data.id))) {
      continue
    }
    const at = normalizeIso(ev.ts, fallbackTs)
    const actor = ev.actor.name || ev.actor.id

    if (ev.type === 'errand.progress') {
      seenProgressAt.add(at)
      entries.push({
        at,
        kind: 'progress',
        actor,
        summary: ev.summary || formatProgressSummary(ev.data),
        detail: { scrollId: ev.id, ...(ev.data ?? {}) },
      })
      continue
    }

    if (ev.type === 'errand.verified') {
      sawVerifierScroll = true
      const verdict = typeof ev.data?.verdict === 'string' ? ev.data.verdict : undefined
      entries.push({
        at,
        kind: 'check',
        actor,
        summary: ev.summary,
        detail: {
          source: 'verifier',
          scrollId: ev.id,
          passed: verdict ? verdict === 'pass' : undefined,
          ...(ev.data ?? {}),
        },
      })
      continue
    }

    if (ev.type === 'petition.opened' && typeof ev.data?.id === 'string') {
      seenPetitionIds.add(ev.data.id)
    }

    entries.push({
      at,
      kind: 'scroll',
      actor,
      summary: ev.summary,
      detail: {
        id: ev.id,
        type: ev.type,
        actor: ev.actor,
        ...(ev.data ? { data: ev.data } : {}),
      },
    })
  }

  // 5. Optional progress reports stored directly in DB by sibling brief `s-errand-reports`
  if (tableExists(core, 'errand_progress')) {
    try {
      const rows = core.db
        .prepare('SELECT * FROM errand_progress WHERE errand = ? ORDER BY rowid ASC')
        .all(errandId) as any[]
      for (const r of rows) {
        const at = normalizeIso(r.at ?? r.ts ?? r.created_at, fallbackTs)
        if (seenProgressAt.has(at)) continue
        seenProgressAt.add(at)
        const parsed = r.data_json ? JSON.parse(r.data_json) : r.progress_json ? JSON.parse(r.progress_json) : r
        entries.push({
          at,
          kind: 'progress',
          actor: errand.worker,
          summary: formatProgressSummary(parsed),
          detail: typeof parsed === 'object' && parsed ? parsed : { raw: parsed },
        })
      }
    } catch { /* degrade gracefully if schema differs */ }
  } else if (columnExists(core, 'errands', 'progress_json')) {
    try {
      const row = core.db.prepare('SELECT progress_json FROM errands WHERE id = ?').get(errandId) as any
      if (row?.progress_json) {
        const parsed = JSON.parse(row.progress_json)
        const at = normalizeIso(parsed?.at ?? parsed?.ts ?? errand.updatedAt, fallbackTs)
        if (!seenProgressAt.has(at)) {
          seenProgressAt.add(at)
          entries.push({
            at,
            kind: 'progress',
            actor: errand.worker,
            summary: formatProgressSummary(parsed),
            detail: parsed,
          })
        }
      }
    } catch { /* degrade gracefully */ }
  }

  // 6. Optional Petitions table fallback (in case a Petition exists without a Scroll line)
  if (tableExists(core, 'petitions')) {
    try {
      const pets = core.db
        .prepare('SELECT * FROM petitions WHERE errand = ? ORDER BY created_at ASC, rowid ASC')
        .all(errandId) as any[]
      for (const p of pets) {
        if (seenPetitionIds.has(p.id)) continue
        seenPetitionIds.add(p.id)
        entries.push({
          at: normalizeIso(p.created_at, fallbackTs),
          kind: 'scroll',
          actor: p.from_name || p.from_id || 'agent',
          summary: `Petition opened: ${p.question}`,
          detail: {
            type: 'petition.opened',
            data: { id: p.id, state: p.state, undoable: Boolean(p.undoable) },
          },
        })
      }
    } catch { /* degrade gracefully */ }
  }

  // 7. Seal check (and verifier verdict if present from brief q)
  const seal = errand.seal ?? loadFallbackSeal(core, errandId)
  if (seal) {
    const sealedAt = normalizeIso(seal.sealedAt, errand.updatedAt)
    if (seal.check) {
      const passed = seal.check.exitCode === 0 && seal.verdict !== 'fail'
      entries.push({
        at: sealedAt,
        kind: 'check',
        actor: 'scryer',
        summary: `Seal check ${passed ? 'passed' : 'failed'} (${truncateLine(seal.check.command, 80)}, exit ${seal.check.exitCode})`,
        detail: {
          source: 'seal',
          passed,
          verdict: seal.verdict,
          command: seal.check.command,
          exitCode: seal.check.exitCode,
          output: seal.check.output,
        },
      })
    }
    const verifier = (seal as any).verifier
    if (verifier && typeof verifier === 'object' && !sawVerifierScroll) {
      const verdict = String(verifier.verdict ?? 'unknown')
      const firstReason = Array.isArray(verifier.reasons) && verifier.reasons[0]
        ? ` — ${truncateLine(String(verifier.reasons[0]), 120)}`
        : ''
      entries.push({
        at: sealedAt,
        kind: 'check',
        actor: 'verifier',
        summary: `Seal verifier: ${verdict}${firstReason}`,
        detail: {
          source: 'verifier',
          passed: verdict === 'pass',
          verdict,
          reasons: verifier.reasons,
          unmet: verifier.unmet,
        },
      })
    }
  }

  // Sort chronologically with deterministic tie-breaking.
  entries.sort((a, b) => {
    const dt = Date.parse(a.at) - Date.parse(b.at)
    if (dt !== 0) return dt
    return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
  })

  // Compute `why` jump hints.
  const stallMinutes = getStallMinutes(core)
  const stallMs = Math.max(1, stallMinutes * 60_000)
  const nowMs = opts.nowMs ?? Date.now()
  const why: ReplayWhyHint[] = []

  // Hint 1: first failing check
  for (let i = 0; i < entries.length; i++) {
    if (isFailingCheckEntry(entries[i])) {
      entries[i].why = 'first_failing_check'
      why.push({
        index: i,
        at: entries[i].at,
        kind: 'first_failing_check',
        summary: entries[i].summary,
      })
      break
    }
  }

  // Hint 2: first step after which no commit came for the stall window
  const commitTimes = entries
    .filter((e) => e.kind === 'commit')
    .map((e) => Date.parse(e.at))
  const boundaryStepTimes = entries
    .filter((e) => e.kind === 'step' && WORK_BOUNDARY_STEPS.has(String(e.detail?.step ?? '')))
    .map((e) => Date.parse(e.at))
  const lastEntryMs = entries.length > 0 ? Date.parse(entries[entries.length - 1].at) : Date.parse(errand.updatedAt)

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.kind !== 'step') continue
    const stepName = String(e.detail?.step ?? '')
    if (NON_ACTIVE_STEPS.has(stepName)) continue

    const tStep = Date.parse(e.at)
    if (!Number.isFinite(tStep)) continue

    const nextCommit = commitTimes.find((t) => t >= tStep)
    const nextBoundary = boundaryStepTimes.find((t) => t >= tStep)
    const workEnd = nextBoundary != null
      ? nextBoundary
      : errand.state === 'working'
        ? Math.max(lastEntryMs, nowMs)
        : lastEntryMs

    const effectiveEnd = nextCommit != null && nextCommit <= workEnd ? nextCommit : workEnd
    const gapMs = effectiveEnd - tStep
    if (gapMs >= stallMs) {
      if (!e.why) e.why = 'stall_without_commit'
      const gapMin = Math.round((gapMs / 60_000) * 10) / 10
      why.push({
        index: i,
        at: e.at,
        kind: 'stall_without_commit',
        summary: `No commit for ${gapMin}m after "${e.summary}" (stall window ${stallMinutes}m)`,
      })
      break
    }
  }

  // Hint 3: any Petition raised
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.kind === 'scroll' && e.detail?.type === 'petition.opened') {
      if (!e.why) e.why = 'petition_raised'
      why.push({
        index: i,
        at: e.at,
        kind: 'petition_raised',
        summary: e.summary,
      })
    }
  }

  why.sort((a, b) => a.index - b.index)

  return {
    errand: errand.id,
    project: errand.project,
    title: errand.title,
    state: errand.state,
    stallMinutes,
    timeline: entries,
    why,
  }
}
