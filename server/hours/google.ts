// Hours: Google Calendar provider. Each person connects their own Google account(s); calendars and events are cached
// in SQLite (hours_g_*), tokens live only in the Ark (scope `hours`), and every Google call goes through one
// injectable fetch so tests run against a fake. Nothing secret reaches a response, a Scroll line, an error or a log.
import { createHash, randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import type { Actor, HoursCalendar, HoursEntry, HoursEntryInput, HoursGoogleAccount, HoursGoogleState } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import {
  EVENT_PALETTE, InputError, addDays, buildEventBody, calendarIdOf, eventSpan, isDateOnly, mapEvent, normColor, parseCalendarId,
  parseEntryId, readableOn, slimEvent,
} from './google-map.ts'
import type { HoursProvider } from './provider.ts'

const ARK = 'hours'
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const API = 'https://www.googleapis.com/calendar/v3'
export const GOOGLE_SCOPES = 'openid email https://www.googleapis.com/auth/calendar'
const CALLBACK_PATH = '/api/hours/google/callback'

// ── injectable edges ────────────────────────────────────────────────────────
export type GoogleFetch = (url: string, init?: RequestInit) => Promise<Response>
const realFetch: GoogleFetch = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) })
let doFetch: GoogleFetch = realFetch
/** Tests only: replace Google's HTTP (and the clock and back-off). Call with no arguments to restore. */
export function setGoogleFetch(fn?: GoogleFetch): void { doFetch = fn ?? realFetch }
export const tuning = { now: () => Date.now(), retryMs: 600, aclMaxAgeMs: 15 * 60_000, fullResyncMs: 30 * 86_400_000, concurrency: 3, pastMonths: 6, aheadMonths: 18 }

let core: Core
const D = () => core.db

// ── errors a person can read ────────────────────────────────────────────────
class GErr extends Error {
  constructor(public status: number, public reason: string, public kind: 'expired' | 'client' | 'http' | 'network' = 'http') { super(`Google ${status} ${reason}`) }
}
const expiredText = (email: string) => `Google refused the sign-in for ${email}. Connect it again.`
function sentence(e: unknown, email: string): { text: string; state: 'expired' | 'error'; status: number } {
  if (e instanceof GErr) {
    if (e.kind === 'expired' || e.status === 401) return { text: expiredText(email), state: 'expired', status: 409 }
    if (e.kind === 'client') return { text: 'Google did not accept this hub\'s client id and secret. An owner needs to check them.', state: 'error', status: 502 }
    if (e.status === 404 || e.status === 410) return { text: 'Google no longer has that calendar or entry.', state: 'error', status: 404 }
    if (e.status === 403) {
      if (/rate|quota/i.test(e.reason)) return { text: 'Google is limiting requests right now. Try again in a minute.', state: 'error', status: 503 }
      return { text: `Google says ${email} may not do that.`, state: 'error', status: 403 }
    }
    if (e.status === 429) return { text: 'Google is limiting requests right now. Try again in a minute.', state: 'error', status: 503 }
    if (e.status === 400) return { text: 'Google did not accept that. Check the entry and try again.', state: 'error', status: 400 }
    if (e.kind === 'network') return { text: 'Google could not be reached. It will try again.', state: 'error', status: 502 }
    return { text: `Google had a problem (${e.status}). It will try again.`, state: 'error', status: 502 }
  }
  return { text: 'Google could not be read just now. It will try again.', state: 'error', status: 502 }
}
const fail = (e: unknown, email: string): never => {
  if (e instanceof ToolError) throw e
  if (e instanceof InputError) throw new ToolError(e.message, 400)
  const s = sentence(e, email)
  throw new ToolError(s.text, s.status)
}

// ── small utilities ─────────────────────────────────────────────────────────
const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())
const lc = (s: string) => s.toLowerCase()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = [...items]
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x) }))
}
async function readJson(r: Response): Promise<any> { const t = await r.text(); try { return t ? JSON.parse(t) : {} } catch { return {} } }
const form = (o: Record<string, string>) => new URLSearchParams(o).toString()

function personOf(actor: Actor, write = false): string {
  if (actor?.kind !== 'you') throw new ToolError('Sign in as a person to use Google Calendar.', 403)
  if (write && actor.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
  return lc(actor.id)
}

// ── accounts, tokens ────────────────────────────────────────────────────────
interface Acct { id: string; username: string; email: string; name: string | null; state: 'ok' | 'expired' | 'error'; error: string | null; synced_at: string | null; tried_at: number | null; colors: string | null; colors_at: number | null }
const tokenName = (id: string) => `GOOGLE_TOKEN_${id}`
const account = (id: string): Acct | undefined => D().prepare('SELECT * FROM hours_g_accounts WHERE id = ?').get(id) as any
const accountsOf = (username: string): Acct[] => D().prepare('SELECT * FROM hours_g_accounts WHERE username = ? ORDER BY created_at, id').all(lc(username)) as any
/** An account of this person, or 404: another person's account does not exist for you. */
function ownAccount(username: string, id: string): Acct {
  const a = account(id)
  if (!a || a.username !== lc(username)) throw new ToolError('That Google account is not connected here.', 404)
  return a
}
const clientCreds = () => ({ id: core.ark.get(ARK, 'GOOGLE_CLIENT_ID') ?? '', secret: core.ark.get(ARK, 'GOOGLE_CLIENT_SECRET') ?? '' })
const configured = () => { const c = clientCreds(); return Boolean(c.id && c.secret) }

interface Tok { access?: string; refresh?: string; exp?: number }
const readTok = (id: string): Tok => { try { return JSON.parse(core.ark.get(ARK, tokenName(id)) ?? '{}') } catch { return {} } }
const writeTok = (id: string, t: Tok) => core.ark.set(ARK, tokenName(id), JSON.stringify(t))

function markAccount(id: string, state: Acct['state'], error: string | null) {
  D().prepare('UPDATE hours_g_accounts SET state = ?, error = ? WHERE id = ?').run(state, error, id)
}

const refreshing = new Map<string, Promise<string>>()
/** A usable access token; refreshed when under a minute is left. `invalid_grant` marks the account expired. */
async function accessToken(a: Acct, force = false): Promise<string> {
  const t = readTok(a.id)
  if (!force && t.access && (t.exp ?? 0) - tuning.now() > 60_000) return t.access
  const running = refreshing.get(a.id)
  if (running) return running
  const p = (async () => {
    const cur = readTok(a.id)
    if (!cur.refresh) { markAccount(a.id, 'expired', expiredText(a.email)); throw new GErr(401, 'no refresh token', 'expired') }
    const c = clientCreds()
    if (!c.id || !c.secret) throw new GErr(400, 'not configured', 'client')
    let r: Response
    try { r = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ client_id: c.id, client_secret: c.secret, refresh_token: cur.refresh, grant_type: 'refresh_token' }) }) } catch { throw new GErr(0, 'unreachable', 'network') }
    const j = await readJson(r)
    if (!r.ok) {
      if (j.error === 'invalid_grant') { markAccount(a.id, 'expired', expiredText(a.email)); throw new GErr(400, 'invalid_grant', 'expired') }
      if (j.error === 'invalid_client' || j.error === 'unauthorized_client') throw new GErr(r.status, String(j.error), 'client')
      throw new GErr(r.status, String(j.error ?? 'token'))
    }
    if (typeof j.access_token !== 'string') throw new GErr(502, 'no access token')
    writeTok(a.id, { access: j.access_token, refresh: typeof j.refresh_token === 'string' ? j.refresh_token : cur.refresh, exp: tuning.now() + Math.max(0, Number(j.expires_in) || 3600) * 1000 })
    return j.access_token as string
  })().finally(() => refreshing.delete(a.id))
  refreshing.set(a.id, p)
  return p
}

/** One call to the Calendar API with a refreshed token, one retry on 401, back-off on 429/5xx. */
async function gapi(a: Acct, method: string, path: string, o: { query?: Record<string, string | undefined>; body?: unknown } = {}): Promise<any> {
  const u = new URL(`${API}${path}`)
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) u.searchParams.set(k, v)
  let forced = false
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(a, forced)
    let r: Response
    try {
      r = await doFetch(u.toString(), { method, headers: { authorization: `Bearer ${token}`, ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined })
    } catch { if (attempt < 2) { await sleep(tuning.retryMs * (attempt + 1)); continue } throw new GErr(0, 'unreachable', 'network') }
    if (r.status === 401 && !forced) { forced = true; continue }
    const j = await readJson(r)
    if (r.ok) return j
    const reason = String(j?.error?.errors?.[0]?.reason ?? j?.error?.status ?? j?.error?.message ?? '').slice(0, 80)
    if ((r.status === 429 || r.status >= 500 || (r.status === 403 && /ratelimit|quota/i.test(reason))) && attempt < 2) { await sleep(tuning.retryMs * (attempt + 1)); continue }
    if (r.status === 401) { markAccount(a.id, 'expired', expiredText(a.email)); throw new GErr(401, reason, 'expired') }
    throw new GErr(r.status, reason)
  }
}

// ── cache ───────────────────────────────────────────────────────────────────
interface CalRow { account: string; cal: string; name: string; color: string; role: string; is_primary: number; selected: number; description: string | null; tz: string; defaults: string; shared: string | null; acl_at: number | null; sync_token: string | null; full_at: number | null; synced_at: string | null; error: string | null; sig: string | null }
const calRow = (acc: string, cal: string): CalRow | undefined => D().prepare('SELECT * FROM hours_g_calendars WHERE account = ? AND cal = ?').get(acc, cal) as any
const writable = (role: string) => role === 'owner' || role === 'writer'

function paletteOf(a: Acct): Record<string, string> {
  try { const p = a.colors ? JSON.parse(a.colors) : null; if (p && typeof p === 'object') return { ...EVENT_PALETTE, ...p } } catch { /* fall back */ }
  return EVENT_PALETTE
}
function ctxOf(a: Acct, c: CalRow) {
  let defaults: number[] = []; try { defaults = JSON.parse(c.defaults) } catch { /* none */ }
  return { account: a.id, email: a.email, cal: c.cal, role: c.role, tz: c.tz, defaults, palette: paletteOf(a), username: a.username }
}

function storeEvent(acc: string, cal: string, ev: any, tz: string): 'new' | 'same' | 'changed' | 'skip' {
  const span = eventSpan(ev, tz)
  if (!span || !ev.id) return 'skip'
  const old = D().prepare('SELECT etag FROM hours_g_events WHERE account = ? AND cal = ? AND id = ?').get(acc, cal, ev.id) as any
  if (old && ev.etag && old.etag === ev.etag) return 'same'
  D().prepare(`INSERT INTO hours_g_events (account, cal, id, etag, start_ms, end_ms, recurring, data) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(account, cal, id) DO UPDATE SET etag = excluded.etag, start_ms = excluded.start_ms, end_ms = excluded.end_ms, recurring = excluded.recurring, data = excluded.data`)
    .run(acc, cal, ev.id, ev.etag ?? null, span.startMs, span.endMs, ev.recurringEventId ?? null, JSON.stringify(slimEvent(ev)))
  return old ? 'changed' : 'new'
}

// ── sync ────────────────────────────────────────────────────────────────────
async function listAll(a: Acct, path: string, query: Record<string, string | undefined>): Promise<{ items: any[]; nextSyncToken?: string }> {
  const items: any[] = []
  let pageToken: string | undefined
  for (let i = 0; i < 200; i++) {
    const j = await gapi(a, 'GET', path, { query: { ...query, pageToken } })
    if (Array.isArray(j.items)) items.push(...j.items)
    if (!j.nextPageToken) return { items, nextSyncToken: j.nextSyncToken }
    pageToken = j.nextPageToken
  }
  throw new GErr(502, 'too many pages')
}

async function syncCalendar(a: Acct, c: CalRow): Promise<boolean> {
  const db = D()
  let changed = false
  const run = async (useToken: boolean) => {
    const full = !useToken
    const t = tuning.now()
    const query: Record<string, string | undefined> = { singleEvents: 'true', maxResults: '500', maxAttendees: '50' }
    if (useToken) query.syncToken = c.sync_token!
    else {
      const from = new Date(t); from.setUTCMonth(from.getUTCMonth() - tuning.pastMonths)
      const to = new Date(t); to.setUTCMonth(to.getUTCMonth() + tuning.aheadMonths)
      query.timeMin = from.toISOString(); query.timeMax = to.toISOString()
    }
    const { items, nextSyncToken } = await listAll(a, `/calendars/${encodeURIComponent(c.cal)}/events`, query)
    db.exec('BEGIN')
    try {
      if (full) {
        const seen = new Set<string>()
        for (const ev of items) { if (ev.status === 'cancelled') continue; const r = storeEvent(a.id, c.cal, ev, c.tz); if (r !== 'skip') seen.add(ev.id); if (r === 'new' || r === 'changed') changed = true }
        for (const row of db.prepare('SELECT id FROM hours_g_events WHERE account = ? AND cal = ?').all(a.id, c.cal) as any[]) {
          if (!seen.has(row.id)) { db.prepare('DELETE FROM hours_g_events WHERE account = ? AND cal = ? AND id = ?').run(a.id, c.cal, row.id); changed = true }
        }
      } else {
        for (const ev of items) {
          if (ev.status === 'cancelled') { const r = db.prepare('DELETE FROM hours_g_events WHERE account = ? AND cal = ? AND id = ?').run(a.id, c.cal, ev.id); if (Number(r.changes)) changed = true }
          else { const r = storeEvent(a.id, c.cal, ev, c.tz); if (r === 'new' || r === 'changed') changed = true }
        }
      }
      db.prepare('UPDATE hours_g_calendars SET sync_token = ?, full_at = ?, synced_at = ?, error = NULL WHERE account = ? AND cal = ?')
        .run(nextSyncToken ?? null, full ? t : c.full_at, new Date(t).toISOString(), a.id, c.cal)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  const stale = !c.sync_token || !c.full_at || tuning.now() - c.full_at > tuning.fullResyncMs
  try {
    try { await run(!stale) } catch (e) {
      if (!stale && e instanceof GErr && e.status === 410) {
        // The sync token is no good any more: start over for this calendar alone.
        db.prepare('DELETE FROM hours_g_events WHERE account = ? AND cal = ?').run(a.id, c.cal)
        db.prepare('UPDATE hours_g_calendars SET sync_token = NULL, full_at = NULL WHERE account = ? AND cal = ?').run(a.id, c.cal)
        changed = true
        await run(false)
      } else throw e
    }
  } catch (e) {
    if (e instanceof GErr && (e.kind === 'expired' || e.kind === 'client' || e.kind === 'network')) throw e
    const s = sentence(e, a.email)
    const text = e instanceof GErr && (e.status === 403 || e.status === 404) ? `${a.email} cannot read the entries of this calendar.` : s.text
    if (c.error !== text) { db.prepare('UPDATE hours_g_calendars SET error = ? WHERE account = ? AND cal = ?').run(text, a.id, c.cal); changed = true }
  }
  return changed
}

async function syncCalendarList(a: Acct): Promise<boolean> {
  const db = D()
  const { items } = await listAll(a, '/users/me/calendarList', { maxResults: '250', showHidden: 'false' })
  let changed = false
  const seen = new Set<string>()
  db.exec('BEGIN')
  try {
    for (const it of items) {
      if (!it.id || it.deleted || it.hidden) continue
      seen.add(it.id)
      const role = ['owner', 'writer', 'reader', 'freeBusyReader'].includes(it.accessRole) ? it.accessRole : 'reader'
      const defaults = (Array.isArray(it.defaultReminders) ? it.defaultReminders : []).map((r: any) => Number(r.minutes)).filter(Number.isFinite)
      const row = {
        name: String(it.summaryOverride ?? it.summary ?? it.id), color: normColor(it.backgroundColor), role, primary: it.primary ? 1 : 0,
        selected: it.selected || it.primary ? 1 : 0, description: it.description ?? null, tz: typeof it.timeZone === 'string' ? it.timeZone : 'UTC', defaults: JSON.stringify(defaults),
      }
      const sig = JSON.stringify(row)
      const old = calRow(a.id, it.id)
      if (!old) {
        db.prepare('INSERT INTO hours_g_calendars (account, cal, name, color, role, is_primary, selected, description, tz, defaults, sig) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(a.id, it.id, row.name, row.color, row.role, row.primary, row.selected, row.description, row.tz, row.defaults, sig)
        changed = true
      } else if (old.sig !== sig) {
        db.prepare('UPDATE hours_g_calendars SET name=?, color=?, role=?, is_primary=?, selected=?, description=?, tz=?, defaults=?, sig=? WHERE account=? AND cal=?')
          .run(row.name, row.color, row.role, row.primary, row.selected, row.description, row.tz, row.defaults, sig, a.id, it.id)
        changed = true
      }
    }
    for (const r of db.prepare('SELECT cal FROM hours_g_calendars WHERE account = ?').all(a.id) as any[]) {
      if (!seen.has(r.cal)) { db.prepare('DELETE FROM hours_g_calendars WHERE account = ? AND cal = ?').run(a.id, r.cal); changed = true }
    }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return changed
}

async function refreshAcl(a: Acct, c: CalRow): Promise<boolean> {
  if (c.role !== 'owner') return false
  if (c.acl_at && tuning.now() - c.acl_at < tuning.aclMaxAgeMs) return false
  let shared: { email: string; role: string }[] = []
  try {
    const { items } = await listAll(a, `/calendars/${encodeURIComponent(c.cal)}/acl`, { maxResults: '250' })
    shared = items.filter((r) => r?.scope?.type === 'user' && r.scope.value && lc(r.scope.value) !== lc(a.email) && r.role !== 'none').map((r) => ({ email: String(r.scope.value), role: String(r.role) }))
  } catch (e) { if (e instanceof GErr && (e.kind === 'expired' || e.kind === 'client')) throw e; D().prepare('UPDATE hours_g_calendars SET acl_at = ? WHERE account = ? AND cal = ?').run(tuning.now(), a.id, c.cal); return false }
  const json = JSON.stringify(shared)
  D().prepare('UPDATE hours_g_calendars SET shared = ?, acl_at = ? WHERE account = ? AND cal = ?').run(json, tuning.now(), a.id, c.cal)
  return json !== (c.shared ?? '[]')
}

async function syncColors(a: Acct) {
  if (a.colors_at && tuning.now() - a.colors_at < 7 * 86_400_000) return
  try {
    const j = await gapi(a, 'GET', '/colors')
    const p: Record<string, string> = {}
    for (const [k, v] of Object.entries<any>(j?.event ?? {})) if (v?.background) p[k] = normColor(v.background)
    D().prepare('UPDATE hours_g_accounts SET colors = ?, colors_at = ? WHERE id = ?').run(Object.keys(p).length ? JSON.stringify(p) : null, tuning.now(), a.id)
  } catch (e) { if (e instanceof GErr && (e.kind === 'expired' || e.kind === 'client')) throw e }
}

async function syncAccount(id: string): Promise<boolean> {
  const a = account(id)
  if (!a || a.state === 'expired') return false
  const db = D()
  db.prepare('UPDATE hours_g_accounts SET tried_at = ? WHERE id = ?').run(tuning.now(), id)
  let changed = false
  try {
    await syncColors(a)
    if (await syncCalendarList(a)) changed = true
    const cals = (db.prepare('SELECT * FROM hours_g_calendars WHERE account = ? AND selected = 1').all(id) as any[]) as CalRow[]
    await pool(cals, tuning.concurrency, async (c) => {
      if (await syncCalendar(a, c)) changed = true
      if (await refreshAcl(a, calRow(id, c.cal) ?? c)) changed = true
    })
    const now = new Date(tuning.now()).toISOString()
    const was = account(id)
    if (was && (was.state !== 'ok' || was.error)) changed = true
    db.prepare("UPDATE hours_g_accounts SET state = 'ok', error = NULL, synced_at = ? WHERE id = ?").run(now, id)
  } catch (e) {
    const s = sentence(e, a.email)
    const was = account(id)
    if (was && (was.state !== s.state || was.error !== s.text)) changed = true
    db.prepare('UPDATE hours_g_accounts SET state = ?, error = ? WHERE id = ?').run(s.state, s.text, id)
  }
  return changed
}
const inflight = new Map<string, Promise<boolean>>()
const syncOnce = (id: string) => {
  let p = inflight.get(id)
  if (!p) { p = syncAccount(id).catch(() => false).finally(() => inflight.delete(id)); inflight.set(id, p) }
  return p
}

// ── reading from the cache ──────────────────────────────────────────────────
function calendarsOf(username: string): HoursCalendar[] {
  const out: HoursCalendar[] = []
  for (const a of accountsOf(username)) {
    const rows = D().prepare('SELECT * FROM hours_g_calendars WHERE account = ? AND selected = 1 ORDER BY is_primary DESC, name COLLATE NOCASE').all(a.id) as any[]
    for (const c of rows as CalRow[]) {
      const cal: HoursCalendar = {
        id: calendarIdOf(a.id, c.cal), source: 'google', name: c.name, color: c.color, visible: true, canEdit: writable(c.role) && a.state !== 'expired',
        mine: true, owner: a.username, account: a.email, googleRole: c.role as HoursCalendar['googleRole'],
      }
      if (c.description) cal.description = c.description
      if (c.shared) { try { const s = JSON.parse(c.shared); if (s.length) cal.googleShared = s } catch { /* none */ } }
      if (c.synced_at) cal.syncedAt = c.synced_at
      const err = a.state !== 'ok' && a.error ? a.error : c.error
      if (err) cal.error = err
      out.push(cal)
    }
  }
  return out
}
function entriesOf(username: string, from: string, to: string): HoursEntry[] {
  const f = Date.parse(from), t = Date.parse(to)
  if (!Number.isFinite(f) || !Number.isFinite(t)) return []
  const fromD = new Date(f).toISOString().slice(0, 10), toD = new Date(t).toISOString().slice(0, 10)
  const out: HoursEntry[] = []
  for (const a of accountsOf(username)) {
    const rows = D().prepare(`SELECT e.data, e.cal FROM hours_g_events e JOIN hours_g_calendars c ON c.account = e.account AND c.cal = e.cal
      WHERE e.account = ? AND c.selected = 1 AND e.start_ms < ? AND e.end_ms > ? ORDER BY e.start_ms, e.id`).all(a.id, t + 86_400_000, f - 86_400_000) as any[]
    const ctxs = new Map<string, ReturnType<typeof ctxOf>>()
    for (const r of rows) {
      let x = ctxs.get(r.cal)
      if (!x) { const c = calRow(a.id, r.cal); if (!c) continue; x = ctxOf(a, c); ctxs.set(r.cal, x) }
      let ev: any; try { ev = JSON.parse(r.data) } catch { continue }
      const e = mapEvent(ev, x)
      if (!e) continue
      // all-day dates are floating: judge them against the asked window by their dates, instants by the instant
      const hit = e.allDay
        ? e.end > fromD && (e.start < toD || (e.start === toD && t > Date.parse(`${toD}T00:00:00Z`)))
        : (Date.parse(e.start) < t && Date.parse(e.end) > f) || (e.start === e.end && Date.parse(e.start) >= f && Date.parse(e.start) < t)
      if (hit) out.push(e)
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
}
function stateOf(username: string, redirectUri: string): HoursGoogleState {
  return {
    configured: configured(), redirectUri,
    accounts: accountsOf(username).map((a): HoursGoogleAccount => {
      const o: HoursGoogleAccount = { id: a.id, email: a.email, state: a.state }
      if (a.name) o.name = a.name
      if (a.error) o.error = a.error
      if (a.synced_at) o.syncedAt = a.synced_at
      return o
    }),
  }
}

// ── redirect uri ────────────────────────────────────────────────────────────
function originOf(c: Context): string {
  const pub = String(core.settings.get('hours.publicUrl') ?? '').trim().replace(/\/+$/, '')
  if (pub) return pub
  const first = (v?: string) => v?.split(',')[0]?.trim()
  let proto = first(c.req.header('x-forwarded-proto')) ?? ''
  let host = first(c.req.header('x-forwarded-host')) ?? first(c.req.header('host')) ?? ''
  const own = new URL(c.req.url)
  if (proto !== 'http' && proto !== 'https') proto = own.protocol.replace(':', '')
  if (!/^[a-z0-9.\-:[\]]+$/i.test(host)) host = own.host
  return `${proto}://${host}`
}
export const redirectUriFor = (c: Context) => `${originOf(c)}${CALLBACK_PATH}`
/** For the module's GET /api/hours: this person's Google state. */
export const googleState = (c: Context, username: string): HoursGoogleState => stateOf(username, redirectUriFor(c))

// ── writes ──────────────────────────────────────────────────────────────────
interface Target { a: Acct; c: CalRow; event?: string }
function targetCalendar(username: string, id: string, needWrite: boolean): Target {
  const p = parseCalendarId(id)
  if (!p) throw new ToolError('That calendar was not found.', 404)
  const a = ownAccount(username, p.account)
  const c = calRow(a.id, p.cal)
  if (!c || !c.selected) throw new ToolError('That calendar was not found.', 404)
  if (needWrite) {
    if (a.state === 'expired') throw new ToolError(a.error ?? expiredText(a.email), 409)
    if (!writable(c.role)) throw new ToolError('This calendar can only be read here.', 403)
  }
  return { a, c }
}
function targetEntry(username: string, id: string, needWrite: boolean): Target & { event: string; row: any } {
  const p = parseEntryId(id)
  if (!p) throw new ToolError('That entry was not found.', 404)
  const t = targetCalendar(username, calendarIdOf(p.account, p.cal), needWrite)
  const row = D().prepare('SELECT * FROM hours_g_events WHERE account = ? AND cal = ? AND id = ?').get(p.account, p.cal, p.event) as any
  if (!row) throw new ToolError('That entry was not found.', 404)
  return { ...t, event: p.event, row }
}
const entryFromRow = (t: Target, row: any): HoursEntry => {
  const e = mapEvent(JSON.parse(row.data), ctxOf(t.a, t.c))
  if (!e) throw new ToolError('That entry was not found.', 404)
  return e
}
const cacheEntry = (t: Target, ev: any): HoursEntry => {
  storeEvent(t.a.id, t.c.cal, ev, t.c.tz)
  const e = mapEvent(slimEvent(ev), ctxOf(t.a, t.c))
  if (!e) throw new ToolError('Google returned an entry that could not be read.', 502)
  return e
}
const evPath = (cal: string, id?: string) => `/calendars/${encodeURIComponent(cal)}/events${id ? `/${encodeURIComponent(id)}` : ''}`

/** pull in what a series write changed, then find the occurrence nearest to `wantMs` */
async function settleSeries(t: Target, series: string, wantMs: number): Promise<HoursEntry | undefined> {
  await syncCalendar(t.a, calRow(t.a.id, t.c.cal)!)
  const rows = D().prepare('SELECT * FROM hours_g_events WHERE account = ? AND cal = ? AND (recurring = ? OR id = ?) ORDER BY ABS(start_ms - ?) LIMIT 1').all(t.a.id, t.c.cal, series, series, wantMs) as any[]
  return rows[0] ? entryFromRow(t, rows[0]) : undefined
}

async function createEntry(actor: Actor, calendar: string, input: HoursEntryInput): Promise<HoursEntry> {
  const username = personOf(actor, true)
  const t = targetCalendar(username, calendar, true)
  if (!input.title?.trim()) throw new ToolError('An entry needs a title.', 400)
  if (!input.start || !input.end && !isDateOnly(input.start)) throw new ToolError('An entry needs a start and an end.', 400)
  try {
    const body = buildEventBody(input, { patch: false, calTz: t.c.tz, palette: paletteOf(t.a), allowRepeat: true })
    const ev = await gapi(t.a, 'POST', evPath(t.c.cal), { query: { sendUpdates: 'none' }, body })
    if (!ev?.id) throw new GErr(502, 'no event')
    if (!ev.recurrence) return cacheEntry(t, ev)
    const first = await settleSeries(t, ev.id, Date.parse(String(input.start)))
    return first ?? mapEvent(slimEvent(ev), ctxOf(t.a, t.c))!
  } catch (e) { return fail(e, t.a.email) }
}

async function updateEntry(actor: Actor, id: string, patch: HoursEntryInput, scope: 'one' | 'all'): Promise<HoursEntry> {
  const username = personOf(actor, true)
  const t = targetEntry(username, id, true)
  if (!t.c.selected || !writable(t.c.role)) throw new ToolError('This calendar can only be read here.', 403)
  if (patch.calendar && patch.calendar !== calendarIdOf(t.a.id, t.c.cal)) throw new ToolError('An entry cannot be moved between calendars here. Make a new one in the other calendar and remove this one.', 400)
  const cur = entryFromRow(t, t.row)
  if (!cur.canEdit) throw new ToolError('This entry cannot be changed.', 403)
  const series: string | undefined = t.row.recurring ?? undefined
  const whole = scope === 'all' && Boolean(series)
  try {
    const input: HoursEntryInput = { ...patch }
    delete input.calendar
    let target = t.event
    if (whole) {
      target = series!
      // The page sends the times of the occurrence it showed; the series moves by the same amount.
      if (input.start !== undefined || input.end !== undefined) {
        const master = await gapi(t.a, 'GET', evPath(t.c.cal, series))
        const ms = eventSpan(master, t.c.tz)
        if (ms && !ms.allDay && !cur.allDay && input.allDay !== true) {
          const newStart = input.start !== undefined ? Date.parse(input.start) : Date.parse(cur.start)
          const newEnd = input.end !== undefined ? Date.parse(input.end) : Date.parse(cur.end) + (newStart - Date.parse(cur.start))
          if (Number.isFinite(newStart) && Number.isFinite(newEnd)) {
            const s = ms.startMs + (newStart - Date.parse(cur.start))
            input.start = new Date(s).toISOString(); input.end = new Date(s + (newEnd - newStart)).toISOString()
          }
        } else if (ms?.allDay && cur.allDay && isDateOnly(input.start ?? cur.start)) {
          const days = Math.round((Date.parse(`${(input.start ?? cur.start).slice(0, 10)}T00:00:00Z`) - Date.parse(`${cur.start}T00:00:00Z`)) / 86_400_000)
          const len = input.end ? Math.round((Date.parse(`${input.end.slice(0, 10)}T00:00:00Z`) - Date.parse(`${(input.start ?? cur.start).slice(0, 10)}T00:00:00Z`)) / 86_400_000) : Math.round((Date.parse(`${cur.end}T00:00:00Z`) - Date.parse(`${cur.start}T00:00:00Z`)) / 86_400_000)
          input.start = addDays(ms.start, days); input.end = addDays(input.start, Math.max(1, len))
        }
      }
    }
    const body = buildEventBody(input, { patch: true, calTz: t.c.tz, palette: paletteOf(t.a), allowRepeat: whole })
    if (!Object.keys(body).length) return cur
    const ev = await gapi(t.a, 'PATCH', evPath(t.c.cal, target), { query: { sendUpdates: 'none' }, body })
    if (!whole) return cacheEntry(t, ev)
    return (await settleSeries(t, series!, Date.parse(input.start ?? cur.start))) ?? cur
  } catch (e) { return fail(e, t.a.email) }
}

async function removeEntry(actor: Actor, id: string, scope: 'one' | 'all'): Promise<void> {
  const username = personOf(actor, true)
  const t = targetEntry(username, id, true)
  if (!entryFromRow(t, t.row).canEdit) throw new ToolError('This entry cannot be removed.', 403)
  const series: string | undefined = t.row.recurring ?? undefined
  const whole = scope === 'all' && Boolean(series)
  try {
    try { await gapi(t.a, 'DELETE', evPath(t.c.cal, whole ? series : t.event), { query: { sendUpdates: 'none' } }) } catch (e) { if (!(e instanceof GErr && (e.status === 404 || e.status === 410))) throw e }
    if (whole) D().prepare('DELETE FROM hours_g_events WHERE account = ? AND cal = ? AND (recurring = ? OR id = ?)').run(t.a.id, t.c.cal, series ?? null, series ?? null)
    else D().prepare('DELETE FROM hours_g_events WHERE account = ? AND cal = ? AND id = ?').run(t.a.id, t.c.cal, t.event)
  } catch (e) { fail(e, t.a.email) }
}

const EMAIL = /^[^\s@<>,;]{1,64}@[^\s@<>,;]{1,255}\.[^\s@<>,;]{2,63}$/
async function createCalendar(actor: Actor, body: any): Promise<HoursCalendar> {
  const username = personOf(actor, true)
  const a = ownAccount(username, String(body?.account ?? ''))
  if (a.state === 'expired') throw new ToolError(a.error ?? expiredText(a.email), 409)
  const name = String(body?.name ?? '').trim()
  if (!name || name.length > 200) throw new ToolError('A calendar needs a name of up to 200 characters.', 400)
  if (body?.color != null && !/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(body.color))) throw new ToolError('The colour should look like #3b82f6.', 400)
  const shareWith: { email: string; role: 'reader' | 'writer' }[] = []
  if (body?.shareWith != null) {
    if (!Array.isArray(body.shareWith) || body.shareWith.length > 20) throw new ToolError('Share with up to 20 addresses.', 400)
    for (const s of body.shareWith) {
      if (!EMAIL.test(String(s?.email ?? '').trim())) throw new ToolError(`“${String(s?.email ?? '').slice(0, 80)}” is not an email address.`, 400)
      if (s.role !== 'reader' && s.role !== 'writer') throw new ToolError('Each person is shared as a reader or a writer.', 400)
      shareWith.push({ email: String(s.email).trim(), role: s.role })
    }
  }
  let cal: any
  const unshared: string[] = []
  try {
    const primary = D().prepare('SELECT tz FROM hours_g_calendars WHERE account = ? AND is_primary = 1').get(a.id) as any
    cal = await gapi(a, 'POST', '/calendars', { body: { summary: name, ...(primary?.tz ? { timeZone: primary.tz } : {}) } })
    if (!cal?.id) throw new GErr(502, 'no calendar')
    const color = body?.color ? normColor(body.color) : undefined
    try {
      await gapi(a, 'POST', '/users/me/calendarList', { query: { colorRgbFormat: 'true' }, body: { id: cal.id, selected: true, ...(color ? { backgroundColor: color, foregroundColor: readableOn(color) } : {}) } })
    } catch (e) {
      // the calendar is normally on the creator's list already; make sure it is selected (and coloured) there
      if (!(e instanceof GErr && (e.status === 409 || e.status === 400))) throw e
      await gapi(a, 'PATCH', `/users/me/calendarList/${encodeURIComponent(cal.id)}`, { query: { colorRgbFormat: 'true' }, body: { selected: true, ...(color ? { backgroundColor: color, foregroundColor: readableOn(color) } : {}) } })
    }
    for (const s of shareWith) {
      try { await gapi(a, 'POST', `/calendars/${encodeURIComponent(cal.id)}/acl`, { query: { sendNotifications: 'true' }, body: { role: s.role, scope: { type: 'user', value: s.email } } }) } catch (e) { if (e instanceof GErr && (e.kind === 'expired' || e.kind === 'client')) throw e; unshared.push(s.email) }
    }
    await syncCalendarList(a)
    const row = calRow(a.id, cal.id)
    if (row) { D().prepare('UPDATE hours_g_calendars SET acl_at = NULL WHERE account = ? AND cal = ?').run(a.id, cal.id); await syncCalendar(a, row); await refreshAcl(a, calRow(a.id, cal.id)!) }
  } catch (e) { return fail(e, a.email) }
  const made = calendarsOf(username).find((c) => c.id === calendarIdOf(a.id, cal.id))
  if (!made) throw new ToolError('Google made the calendar, but it did not appear on the list yet. Try Sync in a moment.', 502)
  if (unshared.length) made.error = `The calendar was made, but Google would not share it with ${unshared.join(', ')}. Share it from Google Calendar.`
  core.scroll.append({ type: 'hours.calendar.created', actor, summary: `${actor.name ?? actor.id} made the Google calendar ${name}.`, data: { audience: [username], calendar: made.id } })
  return made
}

// ── oauth ───────────────────────────────────────────────────────────────────
const STATE_LIFE_MS = 10 * 60_000
function failRedirect(c: Context, why: string) { return c.redirect(`/hours?google=failed&why=${encodeURIComponent(why)}`, 302) }

async function connect(c: Context) {
  const actor = c.get('actor') as Actor | undefined
  let username: string
  try { username = personOf(actor as Actor, true) } catch (e: any) { return failRedirect(c, e.message) }
  if (!configured()) return failRedirect(c, 'Google is not set up on this hub yet. An owner needs to add a client id and secret first.')
  const db = D()
  db.prepare('DELETE FROM hours_g_state WHERE expires < ?').run(tuning.now())
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const redirect = redirectUriFor(c)
  db.prepare('INSERT INTO hours_g_state (hash, username, redirect, verifier, expires) VALUES (?,?,?,?,?)').run(sha(state), username, redirect, verifier, tuning.now() + STATE_LIFE_MS)
  const u = new URL(AUTH_URL)
  const q: Record<string, string> = {
    client_id: clientCreds().id, redirect_uri: redirect, response_type: 'code', scope: GOOGLE_SCOPES, access_type: 'offline', prompt: 'consent',
    include_granted_scopes: 'true', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v)
  return c.redirect(u.toString(), 302)
}

async function callback(c: Context) {
  const actor = c.get('actor') as Actor | undefined
  let username: string
  try { username = personOf(actor as Actor, true) } catch { return failRedirect(c, 'Sign in to Miracle first, then connect Google again.') }
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  // single use: the row is gone the moment it is looked at, whatever happens next
  const row = state ? (D().prepare('DELETE FROM hours_g_state WHERE hash = ? RETURNING username, redirect, verifier, expires').get(sha(state)) as any) : undefined
  if (!row || row.expires < tuning.now()) return failRedirect(c, 'That Google sign-in took too long or was already used. Start again.')
  if (row.username !== username) return failRedirect(c, 'That Google sign-in was started by someone else.')
  if (c.req.query('error')) return failRedirect(c, c.req.query('error') === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google did not complete the sign-in.')
  if (!code) return failRedirect(c, 'Google did not send back a sign-in code. Start again.')
  const cred = clientCreds()
  if (!cred.id || !cred.secret) return failRedirect(c, 'Google is not set up on this hub yet.')
  let tok: any
  try {
    const r = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ code, client_id: cred.id, client_secret: cred.secret, redirect_uri: row.redirect, grant_type: 'authorization_code', code_verifier: row.verifier }) })
    tok = await readJson(r)
    if (!r.ok || typeof tok.access_token !== 'string') return failRedirect(c, tok?.error === 'invalid_client' ? 'Google did not accept this hub\'s client id and secret.' : 'Google would not accept that sign-in. Start again.')
  } catch { return failRedirect(c, 'Google could not be reached. Try again.') }
  const granted = String(tok.scope ?? '').split(/\s+/)
  if (!granted.includes('https://www.googleapis.com/auth/calendar')) return failRedirect(c, 'Miracle needs permission to use your calendars. Tick the calendar box on Google\'s page and try again.')
  let info: any
  try { const r = await doFetch(USERINFO_URL, { headers: { authorization: `Bearer ${tok.access_token}` } }); info = await readJson(r); if (!r.ok) info = null } catch { info = null }
  const email = typeof info?.email === 'string' ? lc(info.email) : ''
  if (!email) return failRedirect(c, 'Google did not say which account that was. Try again.')
  const db = D()
  const existing = db.prepare('SELECT id FROM hours_g_accounts WHERE username = ? AND email = ?').get(username, email) as any
  const id: string = existing?.id ?? `a${randomBytes(5).toString('hex')}`
  const prior = existing ? readTok(id) : {}
  const refresh = typeof tok.refresh_token === 'string' ? tok.refresh_token : prior.refresh
  if (!refresh) return failRedirect(c, 'Google did not allow Miracle to stay signed in. Remove Miracle in your Google account\'s connected apps and try again.')
  writeTok(id, { access: tok.access_token, refresh, exp: tuning.now() + Math.max(0, Number(tok.expires_in) || 3600) * 1000 })
  const name = typeof info?.name === 'string' ? info.name.slice(0, 120) : null
  if (existing) db.prepare("UPDATE hours_g_accounts SET state = 'ok', error = NULL, name = ?, sub = ? WHERE id = ?").run(name, String(info?.sub ?? ''), id)
  else db.prepare('INSERT INTO hours_g_accounts (id, username, email, name, sub, state, created_at) VALUES (?,?,?,?,?,?,?)').run(id, username, email, name, String(info?.sub ?? ''), 'ok', new Date(tuning.now()).toISOString())
  core.scroll.append({ type: 'hours.google.connected', actor, summary: `${actor!.name ?? actor!.id} connected ${email} to their calendar.`, data: { audience: [username], account: id } })
  // first read in the background: the page shows the calendars as they arrive
  void syncOnce(id)
  return c.redirect('/hours?google=connected', 302)
}

async function disconnect(actor: Actor, id: string): Promise<void> {
  const username = personOf(actor, true)
  const a = ownAccount(username, id)
  const t = readTok(a.id)
  if (t.refresh || t.access) { try { await doFetch(REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: t.refresh ?? t.access! }) }) } catch { /* best effort */ } }
  core.ark.delete(ARK, tokenName(a.id))
  D().prepare('DELETE FROM hours_g_accounts WHERE id = ?').run(a.id) // calendars and events go with it
  core.scroll.append({ type: 'hours.google.disconnected', actor, summary: `${actor.name ?? actor.id} disconnected ${a.email} from their calendar.`, data: { audience: [username], account: a.id } })
}

// ── provider ────────────────────────────────────────────────────────────────
export const google: HoursProvider = {
  id: 'google',
  register(c: Core) {
    core = c
    core.migrate('hours_g.001', `
      CREATE TABLE hours_g_accounts (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, email TEXT NOT NULL, name TEXT, sub TEXT,
        state TEXT NOT NULL DEFAULT 'ok', error TEXT, synced_at TEXT, tried_at INTEGER, colors TEXT, colors_at INTEGER, created_at TEXT NOT NULL,
        UNIQUE (username, email));
      CREATE TABLE hours_g_calendars (
        account TEXT NOT NULL REFERENCES hours_g_accounts(id) ON DELETE CASCADE, cal TEXT NOT NULL,
        name TEXT NOT NULL, color TEXT NOT NULL, role TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, selected INTEGER NOT NULL DEFAULT 0,
        description TEXT, tz TEXT NOT NULL DEFAULT 'UTC', defaults TEXT NOT NULL DEFAULT '[]', shared TEXT, acl_at INTEGER,
        sync_token TEXT, full_at INTEGER, synced_at TEXT, error TEXT, sig TEXT,
        PRIMARY KEY (account, cal));
      CREATE TABLE hours_g_events (
        account TEXT NOT NULL, cal TEXT NOT NULL, id TEXT NOT NULL, etag TEXT, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, recurring TEXT, data TEXT NOT NULL,
        PRIMARY KEY (account, cal, id),
        FOREIGN KEY (account, cal) REFERENCES hours_g_calendars(account, cal) ON DELETE CASCADE);
      CREATE INDEX hours_g_events_time ON hours_g_events(account, cal, start_ms);
      CREATE INDEX hours_g_events_series ON hours_g_events(account, cal, recurring);
      CREATE TABLE hours_g_state (hash TEXT PRIMARY KEY, username TEXT NOT NULL, redirect TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);`)
    core.settings.define({
      key: 'hours.publicUrl', group: 'hours', label: 'Hours: public address', type: 'string', default: '', pattern: '^https?://\\S+$',
      description: 'The address people reach this hub at (https://hub.example.ts.net). Google sends people back to it after sign-in, so it must match what is registered with Google. Empty works it out from the request.',
    })

    const app = core.app
    app.get('/api/hours/google', (c) => c.json(stateOf(personOf(c.get('actor')), redirectUriFor(c))))
    app.put('/api/hours/google/client', async (c) => {
      const actor = c.get('actor') as Actor
      personOf(actor, true)
      if (!isOwner(actor)) throw new ToolError('Only an owner may set the Google client.', 403)
      const b = await c.req.json().catch(() => ({}))
      const id = String(b?.clientId ?? '').trim(), secret = String(b?.clientSecret ?? '').trim()
      if (!id || !secret) throw new ToolError('Both the client id and the client secret are needed.', 400)
      if (id.length > 512 || secret.length > 512 || /\s/.test(id + secret)) throw new ToolError('Those do not look like a Google client id and secret.', 400)
      core.ark.set(ARK, 'GOOGLE_CLIENT_ID', id)
      core.ark.set(ARK, 'GOOGLE_CLIENT_SECRET', secret)
      return c.json(stateOf(lc(actor.id), redirectUriFor(c)))
    })
    app.get('/api/hours/google/connect', (c) => connect(c))
    app.get('/api/hours/google/callback', (c) => callback(c))
    app.delete('/api/hours/google/accounts/:id', async (c) => { await disconnect(c.get('actor'), c.req.param('id')); return c.json({ ok: true }) })
    app.post('/api/hours/google/calendars', async (c) => c.json(await createCalendar(c.get('actor'), await c.req.json().catch(() => ({}))), 201))
  },
  owns: (id) => id.startsWith('g.'),
  calendars: calendarsOf,
  entries: entriesOf,
  async refresh(username, maxAgeMs = 60_000) {
    try {
      const due = accountsOf(username).filter((a) => a.state !== 'expired' && (maxAgeMs <= 0 || !a.tried_at || tuning.now() - a.tried_at >= maxAgeMs))
      const r = await Promise.all(due.map((a) => syncOnce(a.id)))
      return r.some(Boolean)
    } catch { return false }
  },
  create: createEntry,
  update: updateEntry,
  remove: removeEntry,
}

