// Inbound webhook verification, payload summarization, rate limiting, and hook management.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import type { Actor } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { HOOK_ID_RE, type AutomationEvent, type AutomationHook } from './rules.ts'

export const MAX_HOOK_BYTES = 256 * 1024
export const HOOK_RATE_LIMIT = 30
export const HOOK_RATE_WINDOW_MS = 60_000
export const MAX_EVENTS_KEPT = 500
export const ARK_SCOPE = 'automations'

const SIG_RE = /^sha256=([a-f0-9]{64})$/i

export const hookSecretKey = (id: string) => `hook_${id}`

/** Verify an HMAC-SHA256 signature header (`sha256=<hex>`) in constant time against raw request bytes. */
export function verifyHookSignature(rawBody: Buffer, secret: string, signatureHeader: string | undefined): boolean {
  if (!signatureHeader || !secret) return false
  const m = SIG_RE.exec(signatureHeader.trim())
  if (!m) return false
  const provided = Buffer.from(m[1], 'hex')
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  if (provided.length !== expected.length) return false
  return timingSafeEqual(provided, expected)
}

/** Read raw request bytes while enforcing a strict maximum byte ceiling (even without Content-Length). */
export async function readBoundedBody(c: Context, maxBytes = MAX_HOOK_BYTES): Promise<Buffer> {
  const lenHeader = c.req.header('content-length')
  if (lenHeader !== undefined) {
    const parsed = Number(lenHeader)
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new ToolError(`Hook body exceeds ${maxBytes} bytes (256 KB) limit.`, 413)
    }
  }
  const stream = c.req.raw.body
  if (!stream) return Buffer.alloc(0)
  const reader = stream.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* ignore */ }
        throw new ToolError(`Hook body exceeds ${maxBytes} bytes (256 KB) limit.`, 413)
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock()
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
}

function asObj(v: unknown): Record<string, any> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null
}

function cleanLine(s: string, maxLen = 300): string {
  return s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

/** Build a short human summary and event kind from known webhook shapes (GitHub workflow_run, issues, push) or first 300 chars. */
export function summarizeHookPayload(
  rawText: string,
  parsed: unknown,
  githubEventHeader?: string,
): { eventKind: string; summary: string } {
  const obj = asObj(parsed)
  const ghEvent = githubEventHeader?.trim().toLowerCase()
  const repo = typeof obj?.repository?.full_name === 'string'
    ? obj.repository.full_name
    : typeof obj?.repository?.name === 'string'
      ? obj.repository.name
      : undefined

  // GitHub workflow_run
  const wfRun = asObj(obj?.workflow_run)
  if (obj && (ghEvent === 'workflow_run' || wfRun)) {
    const name = typeof wfRun?.name === 'string' && wfRun.name.trim()
      ? wfRun.name.trim()
      : typeof obj.workflow?.name === 'string' && obj.workflow.name.trim()
        ? obj.workflow.name.trim()
        : 'workflow'
    const outcome = typeof wfRun?.conclusion === 'string' && wfRun.conclusion
      ? wfRun.conclusion
      : typeof wfRun?.status === 'string' && wfRun.status
        ? wfRun.status
        : typeof obj.action === 'string' && obj.action
          ? obj.action
          : 'updated'
    const branch = typeof wfRun?.head_branch === 'string' && wfRun.head_branch ? ` on ${wfRun.head_branch}` : ''
    const where = repo ? ` (${repo})` : ''
    return {
      eventKind: 'workflow_run',
      summary: cleanLine(`GitHub workflow_run${where}: ${name} ${outcome}${branch}`),
    }
  }

  // GitHub issues
  const issue = asObj(obj?.issue)
  if (obj && (ghEvent === 'issues' || issue)) {
    const action = typeof obj.action === 'string' && obj.action ? obj.action : 'updated'
    const num = issue?.number != null ? `#${issue.number}` : ''
    const title = typeof issue?.title === 'string' ? issue.title : ''
    const where = repo ? ` in ${repo}` : ''
    return {
      eventKind: 'issues',
      summary: cleanLine(`GitHub issue ${action}${where}: ${[num, title].filter(Boolean).join(' ')}`),
    }
  }

  // GitHub push
  if (obj && (ghEvent === 'push' || (typeof obj.ref === 'string' && (Array.isArray(obj.commits) || obj.head_commit || obj.pusher)))) {
    const ref = typeof obj.ref === 'string' ? obj.ref.replace(/^refs\/heads\//, '') : 'unknown'
    const commits = Array.isArray(obj.commits) ? obj.commits : []
    const count = commits.length || (obj.head_commit ? 1 : 0)
    const who = typeof obj.pusher?.name === 'string'
      ? obj.pusher.name
      : typeof obj.sender?.login === 'string'
        ? obj.sender.login
        : undefined
    const headMsg = typeof obj.head_commit?.message === 'string'
      ? obj.head_commit.message.split('\n')[0].trim()
      : typeof commits[commits.length - 1]?.message === 'string'
        ? commits[commits.length - 1].message.split('\n')[0].trim()
        : ''
    const where = repo ? ` to ${repo}` : ''
    const by = who ? ` by ${who}` : ''
    const msg = headMsg ? ` — ${headMsg}` : ''
    return {
      eventKind: 'push',
      summary: cleanLine(`GitHub push${where} (${ref}): ${count} ${count === 1 ? 'commit' : 'commits'}${by}${msg}`),
    }
  }

  const fallback = cleanLine(rawText, 300) || '(empty payload)'
  return {
    eventKind: ghEvent || 'generic',
    summary: fallback,
  }
}

/** Insert an event into `automation_events` and prune rows beyond the newest 500. */
export function recordAutomationEvent(
  core: Core,
  input: {
    kind: AutomationEvent['kind']
    source: string
    project?: string
    trust: AutomationEvent['trust']
    summary: string
    payload: unknown
    scrollId?: number
  },
): number {
  const ts = core.now()
  const payloadJson = JSON.stringify(input.payload ?? null)
  const r = core.db.prepare(
    `INSERT INTO automation_events (ts, kind, source, project, trust, summary, payload_json, scroll_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(ts, input.kind, input.source, input.project ?? null, input.trust, input.summary, payloadJson, input.scrollId ?? null)
  const id = Number(r.lastInsertRowid)
  core.db.prepare(
    `DELETE FROM automation_events
     WHERE id NOT IN (SELECT id FROM automation_events ORDER BY id DESC LIMIT ?)`,
  ).run(MAX_EVENTS_KEPT)
  return id
}

function rowToHook(r: any): AutomationHook {
  return {
    id: r.id,
    name: r.name,
    project: r.project ?? undefined,
    path: `/hooks/${r.id}`,
    createdAt: r.created_at,
    lastReceived: r.last_received ?? undefined,
    receivedCount: Number(r.received_count ?? 0),
  }
}

export function rowToEvent(r: any): AutomationEvent {
  let payload: unknown = null
  try { payload = JSON.parse(r.payload_json) } catch { payload = r.payload_json }
  return {
    id: Number(r.id),
    ts: r.ts,
    kind: r.kind,
    source: r.source,
    project: r.project ?? undefined,
    trust: r.trust,
    summary: r.summary,
    payload,
    scrollId: r.scroll_id != null ? Number(r.scroll_id) : undefined,
  }
}

export interface HookManagerOpts {
  hookRateLimit?: number
  hookRateWindowMs?: number
  nowMs?: () => number
}

export function createHookManager(core: Core, opts: HookManagerOpts = {}) {
  const rateLimit = opts.hookRateLimit ?? HOOK_RATE_LIMIT
  const rateWindowMs = opts.hookRateWindowMs ?? HOOK_RATE_WINDOW_MS
  const getNowMs = opts.nowMs ?? (() => Date.now())
  const buckets = new Map<string, number[]>()

  function checkRateLimit(hookId: string): boolean {
    const now = getNowMs()
    const cutoff = now - rateWindowMs
    const prev = buckets.get(hookId) ?? []
    const recent = prev.filter((t) => t > cutoff)
    if (recent.length >= rateLimit) {
      buckets.set(hookId, recent)
      return false
    }
    recent.push(now)
    buckets.set(hookId, recent)
    return true
  }

  function listHooks(): AutomationHook[] {
    return (core.db.prepare('SELECT * FROM automation_hooks ORDER BY created_at DESC, id ASC').all() as any[]).map(rowToHook)
  }

  function getHook(id: string): AutomationHook | null {
    const r = core.db.prepare('SELECT * FROM automation_hooks WHERE id = ?').get(id)
    return r ? rowToHook(r) : null
  }

  function createHook(input: { id?: string; name?: string; project?: string }, actor: Actor): AutomationHook & { secret: string } {
    const rawId = input.id !== undefined && input.id !== '' ? String(input.id).trim() : core.uid('hk')
    if (!HOOK_ID_RE.test(rawId)) {
      throw new ToolError('Hook id must be 1 to 48 letters, digits, dashes, or underscores.', 400)
    }
    if (getHook(rawId)) {
      throw new ToolError(`Hook "${rawId}" already exists.`, 409)
    }
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : rawId
    const project = typeof input.project === 'string' && input.project.trim() ? input.project.trim() : undefined
    const secret = `whsec_${randomBytes(24).toString('base64url')}`
    const createdAt = core.now()

    core.ark.set(ARK_SCOPE, hookSecretKey(rawId), secret)
    core.db.prepare(
      `INSERT INTO automation_hooks (id, name, project, created_at, received_count) VALUES (?, ?, ?, ?, 0)`,
    ).run(rawId, name, project ?? null, createdAt)

    core.scroll.append({
      type: 'automation.hook.created',
      actor,
      project,
      summary: `Created inbound hook "${name}" (${rawId}).`,
      data: { hook: rawId, name },
    })

    return { ...getHook(rawId)!, secret }
  }

  function deleteHook(id: string, actor: Actor): void {
    if (!HOOK_ID_RE.test(id)) throw new ToolError('Hook not found.', 404)
    const existing = getHook(id)
    if (!existing) throw new ToolError(`Hook "${id}" not found.`, 404)
    core.db.prepare('DELETE FROM automation_hooks WHERE id = ?').run(id)
    core.ark.delete(ARK_SCOPE, hookSecretKey(id))
    buckets.delete(id)

    core.scroll.append({
      type: 'automation.hook.deleted',
      actor,
      project: existing.project,
      summary: `Deleted inbound hook "${existing.name}" (${id}).`,
      data: { hook: id, name: existing.name },
    })
  }

  async function receiveHook(
    c: Context,
    flushRules: () => Promise<void>,
  ): Promise<{ id: number; hook: string; event: string; summary: string; scrollId: number }> {
    const id = c.req.param('id') ?? ''
    if (!id || !HOOK_ID_RE.test(id)) throw new ToolError('Unknown hook.', 404)
    const hook = getHook(id)
    const secret = hook ? core.ark.get(ARK_SCOPE, hookSecretKey(id)) : undefined
    if (!hook || !secret) throw new ToolError('Unknown hook.', 404)

    if (!checkRateLimit(id)) {
      throw new ToolError(`Hook "${id}" exceeded its rate limit (${rateLimit} requests per minute).`, 429)
    }

    const rawBody = await readBoundedBody(c, MAX_HOOK_BYTES)
    const sig = c.req.header('x-miracle-signature') ?? c.req.header('x-hub-signature-256')
    if (!verifyHookSignature(rawBody, secret, sig)) {
      throw new ToolError('Invalid hook signature.', 401)
    }

    const rawText = rawBody.toString('utf8')
    let parsed: unknown = null
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = { raw: rawText }
      }
    }

    const { eventKind, summary } = summarizeHookPayload(rawText, parsed, c.req.header('x-github-event'))
    const eventId = recordAutomationEvent(core, {
      kind: 'hook',
      source: hook.id,
      project: hook.project,
      trust: 'external',
      summary,
      payload: parsed,
    })

    const ev = core.scroll.append({
      type: 'hook.received',
      actor: { kind: 'external', id: `hook:${hook.id}`, name: hook.name },
      project: hook.project,
      summary: `Hook "${hook.name}" (${hook.id}): ${summary}`,
      data: {
        trust: 'external',
        hook: hook.id,
        hookName: hook.name,
        event: eventKind,
        eventId,
        summary,
      },
    })

    core.db.prepare('UPDATE automation_events SET scroll_id = ? WHERE id = ?').run(ev.id, eventId)
    core.db.prepare('UPDATE automation_hooks SET last_received = ?, received_count = received_count + 1 WHERE id = ?')
      .run(core.now(), hook.id)

    await flushRules()
    return { id: eventId, hook: hook.id, event: eventKind, summary, scrollId: ev.id }
  }

  function listEvents(filter: { limit?: number; source?: string; kind?: string } = {}): AutomationEvent[] {
    const where: string[] = []
    const args: any[] = []
    if (filter.source) { where.push('source = ?'); args.push(filter.source) }
    if (filter.kind) { where.push('kind = ?'); args.push(filter.kind) }
    const limit = Math.min(Math.max(1, Number(filter.limit) || 100), MAX_EVENTS_KEPT)
    const sql = `SELECT * FROM automation_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`
    args.push(limit)
    return (core.db.prepare(sql).all(...args) as any[]).map(rowToEvent)
  }

  return {
    listHooks,
    getHook,
    createHook,
    deleteHook,
    receiveHook,
    listEvents,
  }
}
