// Trumpet: Web Push for Petitions (and optional note reminders) only.
// Pure node:crypto VAPID + RFC 8291 aes128gcm; VAPID keys live in the Ark under scope 'trumpet', name 'vapid'.
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { Context } from 'hono'
import type { Actor, ScrollEvent } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { ToolError } from '../core/tools.ts'
import { hostLooksPublic, isPrivateAddress } from '../gather/index.ts'
import {
  buildVapidAuth,
  encryptWebPushPayload,
  generateVapidKeys,
  parseVapidKeys,
  validateSubscriptionKeys,
  type VapidKeys,
} from './webpush.ts'

export interface TrumpetOpts {
  fetch?: typeof fetch
  lookup?: (host: string) => Promise<string[]>
  now?: () => number
  timer?: boolean
  subject?: string
}

export interface TrumpetPayload {
  title?: string
  body?: string
  url?: string
  tag?: string
  close?: boolean
  silent?: boolean
}

export interface TrumpetSubRow {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  user_id: string
  user_agent: string
  created_at: string
  last_ok: string | null
  failures: number
  next_retry_at: string | null
}

export interface TrumpetService {
  publicKey(): string
  enabled(): boolean
  isQuiet(atMs?: number): boolean
  flushHeld(): Promise<{ sent: number; held: number }>
  drain(): Promise<void>
  /** Push one thing to one person's devices, for a module that keeps its own clock (a calendar reminder). Sent when notifications and reminders are on; a reminder the person asked for is not held for quiet hours. */
  notify(username: string, p: { title: string; body: string; url?: string; tag?: string }): Promise<void>
  dispose(): void
}

const MAX_ENDPOINT_LEN = 2048
const MAX_BACKOFF_MS = 24 * 3600_000
const BASE_BACKOFF_MS = 60_000

function trimBody(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

function parseHour(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 23) return raw
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (!t) return null
    if (/^([01]?[0-9]|2[0-3])$/.test(t)) return Number(t)
  }
  return null
}

function isQuietAt(from: number | null, to: number | null, atMs: number): boolean {
  if (from === null || to === null || from === to) return false
  const hour = new Date(atMs).getHours()
  return from < to ? hour >= from && hour < to : hour >= from || hour < to
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 0
  const secs = Number(header.trim())
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, MAX_BACKOFF_MS)
  const dateMs = Date.parse(header)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    if (delta > 0) return Math.min(delta, MAX_BACKOFF_MS)
  }
  return 0
}

function extractNamedTarget(ev: ScrollEvent, petition: unknown): string | undefined {
  const d = ev.data as Record<string, unknown> | undefined
  const p = petition && typeof petition === 'object' ? (petition as Record<string, unknown>) : undefined
  for (const candidate of [d?.member, d?.for, d?.to, p?.member, p?.for, p?.to]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return undefined
}

export function register(core: Core, opts: TrumpetOpts = {}): TrumpetService {
  const doFetch = opts.fetch ?? fetch
  const resolveHost = opts.lookup ?? (async (host: string) => (await dnsLookup(host, { all: true })).map((a) => a.address))
  const nowMs = opts.now ?? (() => Date.now())
  const nowIso = () => new Date(nowMs()).toISOString()

  core.migrate(
    'trumpet.001',
    `CREATE TABLE trumpet_subs (
       id TEXT PRIMARY KEY,
       endpoint TEXT NOT NULL UNIQUE,
       p256dh TEXT NOT NULL,
       auth TEXT NOT NULL,
       user_id TEXT NOT NULL,
       user_agent TEXT NOT NULL DEFAULT '',
       created_at TEXT NOT NULL,
       last_ok TEXT,
       failures INTEGER NOT NULL DEFAULT 0,
       next_retry_at TEXT
     );
     CREATE INDEX trumpet_subs_user ON trumpet_subs(user_id);
     CREATE TABLE trumpet_held (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       kind TEXT NOT NULL,
       tag TEXT NOT NULL UNIQUE,
       target_user TEXT,
       created_at TEXT NOT NULL
     );`,
  )

  const s = core.settings
  s.define({
    key: 'trumpet.enabled',
    group: 'hub',
    label: 'Trumpet: push notifications',
    description: 'Send Web Push notifications to your subscribed devices when a Petition is waiting on you.',
    type: 'boolean',
    default: true,
  })
  s.define({
    key: 'trumpet.reminders',
    group: 'hub',
    label: 'Trumpet: note reminders',
    description: 'Also send a push notification when a note reminder comes due.',
    type: 'boolean',
    default: true,
  })
  s.define({
    key: 'trumpet.quietFrom',
    group: 'hub',
    label: 'Trumpet: quiet hours from',
    description: 'Hour (0–23) when quiet hours begin and pushes are held until morning. Leave empty for no quiet hours.',
    type: 'string',
    default: '',
    pattern: '^([01]?[0-9]|2[0-3])$',
  })
  s.define({
    key: 'trumpet.quietTo',
    group: 'hub',
    label: 'Trumpet: quiet hours until',
    description: 'Hour (0–23) when quiet hours end and held decisions are sent as one summary. Leave empty for no quiet hours.',
    type: 'string',
    default: '',
    pattern: '^([01]?[0-9]|2[0-3])$',
  })

  function ensureVapidKeys(): VapidKeys {
    const existing = parseVapidKeys(core.ark.get('trumpet', 'vapid'))
    if (existing) return existing
    const fresh = generateVapidKeys()
    core.ark.set('trumpet', 'vapid', JSON.stringify(fresh))
    return fresh
  }

  // Generate VAPID keys on first run so they are ready in the Ark immediately.
  ensureVapidKeys()

  const enabled = (): boolean => Boolean(s.get<boolean>('trumpet.enabled'))
  const remindersEnabled = (): boolean => Boolean(s.get<boolean>('trumpet.reminders'))
  const isQuiet = (atMs = nowMs()): boolean =>
    isQuietAt(parseHour(s.get<string>('trumpet.quietFrom')), parseHour(s.get<string>('trumpet.quietTo')), atMs)

  async function assertPublicHttpsEndpoint(raw: string): Promise<URL> {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_ENDPOINT_LEN) {
      throw new ToolError('Push subscription endpoint must be a valid HTTPS URL.', 400)
    }
    let u: URL
    try {
      u = new URL(raw.trim())
    } catch {
      throw new ToolError('Push subscription endpoint must be a valid HTTPS URL.', 400)
    }
    if (u.protocol !== 'https:') {
      throw new ToolError('Push subscription endpoint must use https.', 400)
    }
    if (u.username || u.password) {
      throw new ToolError('Push subscription endpoint must not contain credentials.', 400)
    }
    if (!hostLooksPublic(u.hostname)) {
      throw new ToolError('Push subscription endpoint must point to a public push service.', 400)
    }
    const bareHost = u.hostname.replace(/^\[|\]$/g, '')
    if (!isIP(bareHost)) {
      const addrs = await resolveHost(bareHost).catch(() => [] as string[])
      if (!addrs.length || addrs.some(isPrivateAddress)) {
        throw new ToolError('Push subscription endpoint must resolve to a public address.', 400)
      }
    }
    return u
  }

  function requirePerson(c: Context): { actor: Actor; userId: string } {
    const actor = c.get('actor')
    if (!actor || actor.kind !== 'you') {
      throw new ToolError('Only a signed-in person may use the Trumpet.', 403)
    }
    const user = core.sigil.user(c)
    return { actor, userId: user?.id ?? actor.id }
  }

  function ownerUserIds(): Set<string> {
    const ids = new Set<string>()
    for (const u of core.sigil.users.list()) {
      if (u.role === 'owner' && !u.disabled) {
        ids.add(u.id)
        ids.add(u.username)
      }
    }
    if (core.config.dev) {
      ids.add('dev')
      ids.add(core.config.owner)
    }
    return ids
  }

  function resolveMemberIds(named: string | undefined): Set<string> {
    const ids = new Set<string>()
    if (!named) return ids
    const low = named.toLowerCase()
    for (const u of core.sigil.users.list()) {
      if (u.disabled || u.role === 'viewer') continue
      if (u.id === named || u.username.toLowerCase() === low) {
        ids.add(u.id)
        ids.add(u.username)
      }
    }
    return ids
  }

  function subsForUserIds(ids: Set<string>): TrumpetSubRow[] {
    if (!ids.size) return []
    const list = [...ids]
    const placeholders = list.map(() => '?').join(',')
    return core.db
      .prepare(`SELECT * FROM trumpet_subs WHERE user_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...list) as unknown as TrumpetSubRow[]
  }

  function countForUser(userId: string): number {
    const row = core.db.prepare('SELECT COUNT(*) AS n FROM trumpet_subs WHERE user_id = ?').get(userId) as { n: number }
    return Number(row?.n ?? 0)
  }

  async function sendToSub(
    sub: TrumpetSubRow,
    payload: TrumpetPayload,
    sendOpts: { ttl?: number; urgency?: 'high' | 'normal' | 'low'; ignoreBackoff?: boolean } = {},
  ): Promise<'sent' | 'removed' | 'failed' | 'skipped'> {
    const currentMs = nowMs()
    if (!sendOpts.ignoreBackoff && sub.next_retry_at && Date.parse(sub.next_retry_at) > currentMs) {
      return 'skipped'
    }

    let endpointUrl: URL
    try {
      endpointUrl = await assertPublicHttpsEndpoint(sub.endpoint)
    } catch {
      recordFailure(sub, 0, currentMs)
      return 'failed'
    }

    const vapid = ensureVapidKeys()
    const { authorization } = buildVapidAuth(endpointUrl.toString(), vapid, {
      subject: opts.subject,
      nowMs: currentMs,
    })
    const encrypted = encryptWebPushPayload(JSON.stringify(payload), {
      p256dh: sub.p256dh,
      auth: sub.auth,
    })

    try {
      const res = await doFetch(endpointUrl.toString(), {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(sendOpts.ttl ?? 86400),
          urgency: sendOpts.urgency ?? 'high',
        },
        body: new Uint8Array(encrypted),
        signal: AbortSignal.timeout(15_000),
      })

      if (res.ok) {
        core.db
          .prepare('UPDATE trumpet_subs SET last_ok = ?, failures = 0, next_retry_at = NULL WHERE id = ?')
          .run(new Date(currentMs).toISOString(), sub.id)
        return 'sent'
      }

      if (res.status === 404 || res.status === 410) {
        core.db.prepare('DELETE FROM trumpet_subs WHERE id = ?').run(sub.id)
        core.scroll.append({
          type: 'trumpet.sub.removed',
          actor: SYSTEM,
          summary: 'Removed an expired push subscription.',
          data: { host: endpointUrl.hostname, status: res.status },
        })
        return 'removed'
      }

      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
      recordFailure(sub, retryAfterMs, currentMs)
      return 'failed'
    } catch {
      recordFailure(sub, 0, currentMs)
      return 'failed'
    }
  }

  function recordFailure(sub: TrumpetSubRow, minDelayMs: number, currentMs: number): void {
    const failures = sub.failures + 1
    const expDelay = Math.min(BASE_BACKOFF_MS * Math.pow(2, failures - 1), MAX_BACKOFF_MS)
    const delayMs = Math.min(Math.max(expDelay, minDelayMs), MAX_BACKOFF_MS)
    const nextRetryAt = new Date(currentMs + delayMs).toISOString()
    core.db
      .prepare('UPDATE trumpet_subs SET failures = ?, next_retry_at = ? WHERE id = ?')
      .run(failures, nextRetryAt, sub.id)
  }

  async function sendToSubs(
    subs: TrumpetSubRow[],
    payload: TrumpetPayload,
    sendOpts: { ttl?: number; urgency?: 'high' | 'normal' | 'low'; ignoreBackoff?: boolean } = {},
  ): Promise<{ sent: number; failed: number; removed: number; skipped: number }> {
    let sent = 0
    let failed = 0
    let removed = 0
    let skipped = 0
    for (const sub of subs) {
      const outcome = await sendToSub(sub, payload, sendOpts)
      if (outcome === 'sent') sent++
      else if (outcome === 'removed') removed++
      else if (outcome === 'failed') failed++
      else skipped++
    }
    return { sent, failed, removed, skipped }
  }

  async function flushHeld(): Promise<{ sent: number; held: number }> {
    const rows = core.db
      .prepare('SELECT id, kind, tag, target_user FROM trumpet_held ORDER BY id ASC')
      .all() as unknown as { id: number; kind: string; tag: string; target_user: string | null }[]
    if (!rows.length) return { sent: 0, held: 0 }
    if (!enabled() || isQuiet()) return { sent: 0, held: rows.length }

    // Claim the rows before sending so concurrent checks cannot double-send.
    const maxId = rows[rows.length - 1].id
    core.db.prepare('DELETE FROM trumpet_held WHERE id <= ?').run(maxId)

    const owners = ownerUserIds()
    const targetIds = new Set<string>(owners)
    for (const r of rows) {
      if (r.target_user) {
        for (const id of resolveMemberIds(r.target_user)) targetIds.add(id)
      }
    }
    const subs = subsForUserIds(targetIds)
    let totalSent = 0

    for (const sub of subs) {
      const isOwnerSub = owners.has(sub.user_id)
      let decisions = 0
      let reminders = 0
      for (const r of rows) {
        const matchesSub = isOwnerSub || (r.target_user ? resolveMemberIds(r.target_user).has(sub.user_id) : false)
        if (!matchesSub) continue
        if (r.kind === 'reminder') reminders++
        else decisions++
      }
      if (decisions === 0 && reminders === 0) continue

      let body: string
      if (decisions > 0 && reminders === 0) {
        body = `${decisions} ${decisions === 1 ? 'decision' : 'decisions'} waiting`
      } else if (decisions > 0 && reminders > 0) {
        body = `${decisions} ${decisions === 1 ? 'decision' : 'decisions'} and ${reminders} ${reminders === 1 ? 'reminder' : 'reminders'} waiting`
      } else {
        body = `${reminders} ${reminders === 1 ? 'reminder' : 'reminders'} waiting`
      }

      const outcome = await sendToSub(
        sub,
        {
          title: 'Miracle needs you',
          body,
          url: decisions > 0 ? '/altar' : '/orison',
          tag: 'trumpet-quiet-batch',
        },
        { ttl: 86400, urgency: 'high' },
      )
      if (outcome === 'sent') totalSent++
    }

    return { sent: totalSent, held: rows.length }
  }

  // Track in-flight async push dispatches so callers/tests can drain deterministically.
  const pending = new Set<Promise<void>>()
  function track(promise: Promise<unknown>): void {
    const p = promise
      .then(() => undefined)
      .catch((err) => console.error('[trumpet] dispatch failed', err))
      .finally(() => { pending.delete(p) })
    pending.add(p)
  }

  async function drain(): Promise<void> {
    while (pending.size > 0) {
      await Promise.all([...pending])
    }
  }

  // ── Scroll listeners: ONLY Petitions and optional Note reminders ────────────
  const offOpened = core.scroll.on('petition.opened', (ev) => {
    if (!enabled()) return
    const petitionId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
    if (!petitionId) return
    const petition = core.services.altar?.get?.(petitionId) ?? null
    const undoable =
      typeof ev.data?.undoable === 'boolean'
        ? ev.data.undoable
        : typeof petition?.undoable === 'boolean'
          ? petition.undoable
          : true
    const namedTarget = undoable ? extractNamedTarget(ev, petition) : undefined

    const audience = Array.isArray(ev.data?.audience) ? (ev.data.audience as unknown[]).map(String) : undefined
    if (isQuiet()) {
      const heldTarget = audience?.length === 1 ? audience[0] : (namedTarget ?? null)
      core.db
        .prepare('INSERT OR IGNORE INTO trumpet_held (kind, tag, target_user, created_at) VALUES (?, ?, ?, ?)')
        .run('petition', petitionId, heldTarget, nowIso())
      return
    }

    const question =
      (typeof petition?.question === 'string' && petition.question) ||
      ev.summary.replace(/^Petition opened:\s*/i, '')
    const recipients = new Set<string>()
    if (audience && audience.length > 0) {
      for (const name of audience) for (const id of resolveMemberIds(name)) recipients.add(id)
    } else {
      for (const id of ownerUserIds()) recipients.add(id)
      if (namedTarget) {
        for (const id of resolveMemberIds(namedTarget)) recipients.add(id)
      }
    }
    const subs = subsForUserIds(recipients)
    if (!subs.length) return

    track(
      sendToSubs(
        subs,
        {
          title: 'Miracle needs you',
          body: trimBody(question, 120),
          url: '/altar',
          tag: petitionId,
        },
        { ttl: 86400, urgency: 'high' },
      ),
    )
  })

  function handlePetitionClosed(ev: ScrollEvent): void {
    const petitionId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
    if (!petitionId) return
    // If it was still held for quiet hours and never pushed, drop it without sending a close.
    const removedHeld = core.db.prepare('DELETE FROM trumpet_held WHERE tag = ?').run(petitionId)
    if (removedHeld.changes > 0) return
    if (!enabled()) return

    const petition = core.services.altar?.get?.(petitionId) ?? null
    const undoable = typeof petition?.undoable === 'boolean' ? petition.undoable : true
    const namedTarget = undoable ? extractNamedTarget(ev, petition) : undefined
    const recipients = ownerUserIds()
    if (namedTarget) {
      for (const id of resolveMemberIds(namedTarget)) recipients.add(id)
    }
    const subs = subsForUserIds(recipients)
    if (!subs.length) return

    track(
      sendToSubs(
        subs,
        { tag: petitionId, close: true, silent: true },
        { ttl: 300, urgency: 'low' },
      ),
    )
  }

  const offAnswered = core.scroll.on('petition.answered', handlePetitionClosed)
  const offDismissed = core.scroll.on('petition.dismissed', handlePetitionClosed)
  const offWithdrawn = core.scroll.on('petition.withdrawn', handlePetitionClosed)

  // Someone shared a note, page, book, or Hearth interaction with you: only that person's devices hear of it.
  const offShared = core.scroll.on('note.shared', (ev) => {
    if (!enabled() || isQuiet()) return
    const who = typeof ev.data?.with === 'string' ? ev.data.with : undefined
    const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
    if (!who || !noteId) return
    const subs = subsForUserIds(resolveMemberIds(who))
    if (!subs.length) return
    track(
      sendToSubs(
        subs,
        { title: 'A note was shared with you', body: trimBody(ev.summary, 120), url: `/orison/${encodeURI(noteId)}`, tag: `shared:${noteId}` },
        { ttl: 86400, urgency: 'normal' },
      ),
    )
  })

  const offArtifactShared = core.scroll.on('artifact.person.shared', (ev) => {
    if (!enabled() || isQuiet()) return
    const who = typeof ev.data?.with === 'string' ? ev.data.with : undefined
    const artId = typeof ev.data?.artifact === 'string' ? ev.data.artifact : undefined
    if (!who || !artId) return
    const subs = subsForUserIds(resolveMemberIds(who))
    if (!subs.length) return
    track(
      sendToSubs(
        subs,
        { title: 'A page was shared with you', body: trimBody(ev.summary, 120), url: `/epiphany/${encodeURIComponent(artId)}`, tag: `shared-art:${artId}` },
        { ttl: 86400, urgency: 'normal' },
      ),
    )
  })

  const offDocShared = core.scroll.on('library.doc.shared', (ev) => {
    if (!enabled() || isQuiet()) return
    const who = typeof ev.data?.with === 'string' ? ev.data.with : undefined
    const docId = typeof ev.data?.doc === 'string' ? ev.data.doc : undefined
    if (!who || !docId) return
    const subs = subsForUserIds(resolveMemberIds(who))
    if (!subs.length) return
    track(
      sendToSubs(
        subs,
        { title: 'A book was shared with you', body: trimBody(ev.summary, 120), url: `/library?doc=${encodeURIComponent(docId)}`, tag: `shared-doc:${docId}` },
        { ttl: 86400, urgency: 'normal' },
      ),
    )
  })

  const offHearth = core.scroll.on('hearth.*', (ev) => {
    if (!enabled() || isQuiet()) return
    let who: string | undefined
    let title = 'The Hearth'
    let tag = `hearth:${ev.id}`
    if (ev.type === 'hearth.ask.opened') {
      who = typeof ev.data?.to === 'string' ? ev.data.to : undefined
      title = 'A question on the Hearth'
      if (typeof ev.data?.id === 'string') tag = `hearth-ask:${ev.data.id}`
    } else if (ev.type === 'hearth.concord.opened') {
      who = typeof ev.data?.to === 'string' ? ev.data.to : undefined
      title = 'A blind Concord awaits your seal'
      if (typeof ev.data?.id === 'string') tag = `hearth-concord:${ev.data.id}`
    } else if (ev.type === 'hearth.concord.sealed') {
      who = typeof ev.data?.notify === 'string' ? ev.data.notify : undefined
      title = 'Your Concord seal broke!'
      if (typeof ev.data?.id === 'string') tag = `hearth-concord:${ev.data.id}`
    } else if (ev.type === 'hearth.parcel.sent') {
      who = typeof ev.data?.to === 'string' ? ev.data.to : undefined
      title = 'A sealed parcel was left for you'
      if (typeof ev.data?.id === 'string') tag = `hearth-parcel:${ev.data.id}`
    } else if (ev.type === 'hearth.spark') {
      who = typeof ev.data?.to === 'string' ? ev.data.to : undefined
      title = `A spark from ${ev.actor.name ?? ev.actor.id}`
      if (typeof ev.data?.id === 'string') tag = `hearth-spark:${ev.data.id}`
    }
    if (!who) return
    const subs = subsForUserIds(resolveMemberIds(who))
    if (!subs.length) return
    track(
      sendToSubs(
        subs,
        { title, body: trimBody(ev.summary, 120), url: '/hearth', tag },
        { ttl: 86400, urgency: 'normal' },
      ),
    )
  })

  const offReminder = core.scroll.on('note.reminder', (ev) => {
    if (!enabled() || !remindersEnabled()) return
    const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
    const title =
      (typeof ev.data?.title === 'string' && ev.data.title) ||
      ev.summary.replace(/^Reminder:\s*/i, '')
    const tag = noteId ? `reminder:${noteId}` : `reminder:${ev.id}`

    if (isQuiet()) {
      core.db
        .prepare('INSERT OR IGNORE INTO trumpet_held (kind, tag, target_user, created_at) VALUES (?, ?, ?, ?)')
        .run('reminder', tag, null, nowIso())
      return
    }

    // A reminder rings for the people who can see the note; an older event with no audience is the owners'.
    const audience = Array.isArray(ev.data?.audience) ? (ev.data.audience as unknown[]).map(String) : undefined
    const ring = new Set<string>()
    if (audience) for (const name of audience) for (const id of resolveMemberIds(name)) ring.add(id)
    const subs = subsForUserIds(audience ? ring : ownerUserIds())
    if (!subs.length) return

    track(
      sendToSubs(
        subs,
        {
          title: 'Miracle reminder',
          body: trimBody(title, 120),
          url: noteId ? `/orison/${encodeURI(noteId)}` : '/orison',
          tag,
        },
        { ttl: 86400, urgency: 'high' },
      ),
    )
  })

  // Flush held notifications promptly if quiet hours are changed/cleared or expire on the clock.
  const onQuietChange = () => {
    if (!isQuiet()) track(flushHeld())
  }
  s.on('trumpet.quietFrom', onQuietChange)
  s.on('trumpet.quietTo', onQuietChange)

  let quietTimer: ReturnType<typeof setInterval> | undefined
  if (opts.timer !== false) {
    quietTimer = setInterval(() => {
      if (!isQuiet()) track(flushHeld())
    }, 60_000)
    quietTimer.unref()
  }

  // ── Routes (signed-in people only) ─────────────────────────────────────────
  core.app.get('/api/trumpet', (c) => {
    const { userId } = requirePerson(c)
    return c.json({
      publicKey: ensureVapidKeys().publicKey,
      subscribed: countForUser(userId),
      enabled: enabled(),
    })
  })

  core.app.post('/api/trumpet/subscribe', async (c) => {
    const { actor, userId } = requirePerson(c)
    const body = (await c.req.json().catch(() => null)) as
      | { endpoint?: unknown; keys?: unknown }
      | null
    if (!body || typeof body !== 'object') {
      throw new ToolError('PushSubscription JSON is required.', 400)
    }
    const endpointUrl = await assertPublicHttpsEndpoint(String(body.endpoint ?? ''))
    let keys: { p256dh: Buffer; auth: Buffer }
    try {
      keys = validateSubscriptionKeys(body.keys)
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : 'Invalid PushSubscription keys.', 400)
    }

    const endpoint = endpointUrl.toString()
    const p256dh = keys.p256dh.toString('base64url')
    const auth = keys.auth.toString('base64url')
    const userAgent = (c.req.header('user-agent') ?? '').slice(0, 200)
    const ts = nowIso()

    const existing = core.db.prepare('SELECT id FROM trumpet_subs WHERE endpoint = ?').get(endpoint) as
      | { id: string }
      | undefined
    if (existing) {
      core.db
        .prepare(
          `UPDATE trumpet_subs
             SET p256dh = ?, auth = ?, user_id = ?, user_agent = ?, failures = 0, next_retry_at = NULL
           WHERE id = ?`,
        )
        .run(p256dh, auth, userId, userAgent, existing.id)
    } else {
      core.db
        .prepare(
          `INSERT INTO trumpet_subs (id, endpoint, p256dh, auth, user_id, user_agent, created_at, failures)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        )
        .run(core.uid('sub'), endpoint, p256dh, auth, userId, userAgent, ts)
    }

    core.scroll.append({
      type: 'trumpet.subscribed',
      actor,
      summary: 'A device subscribed to Trumpet push notifications.',
      data: { host: endpointUrl.hostname },
    })

    return c.json({ ok: true, subscribed: countForUser(userId) })
  })

  core.app.delete('/api/trumpet/subscribe', async (c) => {
    const { actor, userId } = requirePerson(c)
    const body = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown }
    const endpointRaw = typeof body?.endpoint === 'string' ? body.endpoint : c.req.query('endpoint')
    const res = endpointRaw
      ? core.db.prepare('DELETE FROM trumpet_subs WHERE endpoint = ? AND user_id = ?').run(endpointRaw.trim(), userId)
      : core.db.prepare('DELETE FROM trumpet_subs WHERE user_id = ?').run(userId)

    const removed = Number(res.changes ?? 0)
    if (removed > 0) {
      core.scroll.append({
        type: 'trumpet.unsubscribed',
        actor,
        summary: 'A device unsubscribed from Trumpet push notifications.',
        data: { removed },
      })
    }
    return c.json({ ok: true, removed, subscribed: countForUser(userId) })
  })

  core.app.post('/api/trumpet/test', async (c) => {
    const { actor, userId } = requirePerson(c)
    const subs = core.db
      .prepare('SELECT * FROM trumpet_subs WHERE user_id = ? ORDER BY created_at ASC')
      .all(userId) as unknown as TrumpetSubRow[]

    const result = await sendToSubs(
      subs,
      {
        title: 'Miracle',
        body: 'The Trumpet works.',
        url: '/altar',
        tag: 'trumpet-test',
      },
      { ttl: 300, urgency: 'high', ignoreBackoff: true },
    )

    core.scroll.append({
      type: 'trumpet.tested',
      actor,
      summary: `Sent a test push to ${result.sent} of ${subs.length} ${subs.length === 1 ? 'device' : 'devices'}.`,
      data: { sent: result.sent, failed: result.failed, removed: result.removed },
    })

    return c.json({
      ok: true,
      sent: result.sent,
      failed: result.failed,
      removed: result.removed,
    })
  })

  const service: TrumpetService = {
    publicKey: () => ensureVapidKeys().publicKey,
    enabled,
    isQuiet,
    flushHeld,
    drain,
    async notify(username, p) {
      if (!enabled() || !remindersEnabled()) return
      const subs = subsForUserIds(resolveMemberIds(username))
      if (!subs.length) return
      await sendToSubs(subs, { title: trimBody(p.title, 80), body: trimBody(p.body, 160), url: p.url ?? '/hours', tag: p.tag }, { ttl: 3600, urgency: 'high' })
    },
    dispose() {
      offOpened()
      offAnswered()
      offDismissed()
      offWithdrawn()
      offReminder()
      offShared()
      offArtifactShared()
      offDocShared()
      offHearth()
      if (quietTimer) {
        clearInterval(quietTimer)
        quietTimer = undefined
      }
    },
  }
  core.services.trumpet = service
  return service
}
