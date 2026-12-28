import type * as T from '../../shared/types'
export type * from '../../shared/types'
import { skin } from './skin'

/** A model server found on this machine by its usual port. */
export interface FoundSource { id: string; label: string; kind: 'seraph' | 'openai'; url: string; models: string[]; added: boolean }
/** What one short real question to a source came back with. */
export interface SourceTest { ok: boolean; model?: string; reply?: string; models?: number; message?: string }
export class ApiError extends Error {
  /** `body` is what the hub sent with the refusal: a 409 on a note carries the note as it now stands. */
  constructor(message: string, public status: number, public body?: any) { super(message) }
}

/** Swapped for an in-browser hub in demo mode (see demo.ts). */
export const transport = { fetch: (input: string, init?: RequestInit) => fetch(input, init), demo: false }

async function req<R>(method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<R> {
  const r = await transport.fetch(path, {
    method,
    headers: body === undefined ? extra : { 'content-type': 'application/json', ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { throw new ApiError(r.ok ? 'The hub answered with something that is not JSON.' : `${r.status} ${r.statusText}`, r.ok ? 502 : r.status) }
  if (!r.ok) throw new ApiError(json?.error ?? `${r.status} ${r.statusText}`, r.status, json)
  return json as R
}
const get = <R,>(p: string) => req<R>('GET', p)
const post = <R,>(p: string, b: unknown = {}) => req<R>('POST', p, b)
const qs = (o: Record<string, unknown>) => {
  const s = Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')
  return s ? `?${s}` : ''
}
const nid = (id: string) => id.split('/').map(encodeURIComponent).join('/')

export interface NoteFields { kind?: T.NoteKind; tags?: string[]; /** tags to put on the note beside the ones it has */ addTags?: string[]; pinned?: boolean; archived?: boolean; notebook?: string; /** the project the note belongs to; null takes it out */ project?: string | null; remindAt?: string | null }
export interface ConvSummary { id: string; title: string; project?: string; last?: T.ConvMessage; unread: number; active?: ConvLiveState | null }
export interface ConvActApp { plugin: string; name: string; uri: string; tool: string; input?: unknown; result?: unknown }
export interface ConvLiveState { conv: string; active: boolean; phase: 'thinking' | 'tool' | 'synthesizing' | 'idle'; step?: string; tool?: string; round?: number; maxRounds?: number; acts?: (NonNullable<T.ConvMessage['acts']>[number] & { app?: ConvActApp })[]; startedAt?: string }
export interface OmnisearchItem { kind: 'note' | 'library' | 'artifact' | 'project' | 'rung' | 'spec' | 'errand' | 'petition' | 'remembrance' | 'hearth'; id: string; title: string; subtitle: string; snippet: string; score: number; href: string; project?: string }
export interface PulseSnapshot { now: string; today: string; headline: string; attentionCount: number; focus: { id: string; text: string; done: boolean; project?: string; updatedAt: string }[]; briefArtifactId?: string }
export interface Category { id: string; label: string; idleMinutes?: number; actions: string[] }
/** Something a note can be turned into: built in, or offered by a plugin. */
export interface NoteAction { id: string; label: string; description: string; builtin: boolean; plugin?: string; needsProject?: boolean; supportsOutput?: boolean }
/** Where the answer to a note goes: under the note, into a new note linked both ways, or onto a page in Epiphany. */
export type NoteOutput = 'append' | 'linked' | 'artifact'
export interface NoteRuleAct { do: string; project?: string; when?: 'now' | 'quiet'; worker?: string; output?: NoteOutput }
export interface NoteRule { onSend?: NoteRuleAct; onIdle?: NoteRuleAct & { minutes: number } }
export interface NoteRules { categories: Record<string, NoteRule>; kinds: Partial<Record<T.NoteKind, NoteRule>> }
export interface NoteMerge { merged: string; conflicts: { base?: string; mine: string; theirs: string }[] }
export interface AdoptFields { name?: string; area?: string; /** keep Miracle's papers in the repository's history; they stay on this machine otherwise */ inGit?: boolean; /** have the local model read it now */ read?: boolean }
export interface FeatureFields { name?: string; what?: string; state?: T.FeatureState; area?: string; files?: string[]; note?: string | null }
export interface CodeFile { path: string; text: string; from: number; to: number; lines: number; truncated: boolean; hidden: number }
export interface TaskFields { title?: string; kind?: T.TaskKind; why?: string; needs?: string[]; /** [] links it straight to the goal */ feeds?: string[]; steps?: string[]; guess?: boolean; doneWhen?: string; question?: string; options?: { label: string; why?: string }[]; due?: string | null; waitingOn?: string | null; checkBack?: string | null; cost?: number | null; spent?: number | null; hours?: number | null; hoursDone?: number | null; body?: string }
export interface PlanGaps {
  ok: boolean
  uncitedMusts: { spec: string; must: string; ref: string; text: string }[]
  missingDoneWhen: { id: string; title: string }[]
  brokenCitations: { node: string; title: string; ref: string; reason: string }[]
  unmetDependencies: { node: string; title: string; after: string; afterStatus: string; viaParent?: string }[]
  /** rungs that still cite a must removed from its spec; an older hub does not say */
  orphanedRungs?: { node: string; title: string; refs: string[] }[]
}
export type WrittenSpec = T.Spec & { file: string; removed: { id: string; text: string; ref: string; citedBy: string[] }[]; orphanedNodes?: string[] }
/** One step of a change to a spec: a must added, reworded (it keeps its number), or removed with a reason; a new title; or the reason for it all. */
export type SpecOp = { op: 'ADD'; text: string } | { op: 'CHANGE'; id: string; text: string } | { op: 'REMOVE'; id: string; reason: string } | { op: 'RETITLE'; title: string } | { op: 'WHY'; text: string }
/** A change to a spec, proposed or already decided. `direct` marks an edit made straight in the editor. */
export interface SpecDelta { id: string; project: string; spec: string; state: 'proposed' | 'applied' | 'rejected'; by: string; at: string; appliedAt?: string; rejectedAt?: string; rejectReason?: string; petition?: string; reason?: string; why: string; direct?: boolean; ops: SpecOp[]; summary: string; file: string }
export interface SpecApplied { delta: SpecDelta; spec: T.Spec; removed: WrittenSpec['removed']; orphanedNodes: string[] }
/** One moment of an errand, from any of its records, in the order things happened. `why` marks the moments worth jumping to. */
export interface ReplayRow { at: string; kind: 'message' | 'step' | 'commit' | 'scroll' | 'progress' | 'check'; actor: string; summary: string; /** the record itself, in whatever shape its kind keeps */ detail?: unknown; why?: unknown }
export type ReplayWhy = 'first_failing_check' | 'stall_without_commit' | 'petition_raised'
export interface Replay { errand: string; project: string; title: string; state: string; stallMinutes: number; timeline: ReplayRow[]; why: { index: number; at: string; kind: ReplayWhy; summary: string }[] }
export interface CostLine { calls: number; tokensIn: number; tokensOut: number; tokens: number; cloudUsd: number; minutes: number }
export interface CostReport {
  project?: string; days: number; since: string; pricing: 'known' | 'unknown'; total: CostLine
  byDay: (CostLine & { day: string })[]
  byWorker: (CostLine & { worker: string; where: 'local' | 'cloud'; errands: number })[]
  byErrand: { errand: string; project?: string; title: string; worker: string; tokens: number; cloudUsd: number; minutes: number; budget?: { tokens?: number; minutes?: number } }[]
  local: { calls: number; tokens: number }
  byProject?: (CostLine & { project: string })[]
}
/** What the cloud models have cost: today against the daily limit, and each day by provider and model. */
export interface CloudSpend { days: number; todayUsd: number; limitUsd: number; fuseBlown: boolean; totalUsd: number; totals: { day: string; provider: string; model: string; calls: number; tokensIn: number; tokensOut: number; costUsd: number }[] }
export type RelatedKind = 'note' | 'rung' | 'spec' | 'doc' | 'artifact' | 'errand'
export interface RelatedItem { kind: RelatedKind; id: string; title: string; project?: string; why: string; weight: number; href: string }
export interface ArtifactVersion { n: number; at: string; by: string; note?: string; bytes: number; check?: { ok: boolean; problems: string[]; at: string } }
export type ShelfSource = { kind: 'git'; url: string; ref?: string; paths?: string[] } | { kind: 'files'; dir: string }
export interface Shelf { id: string; title: string; source: ShelfSource; version?: string; versionCommand?: string | string[]; refTemplate?: string; enabled: boolean; fetched?: boolean; commit?: string; fetchedAt?: string; fetchedRef?: string; fetchedVersion?: string; installedVersion?: string; lastError?: string; effectiveVersion?: string }
export interface PlanMerged { keep: T.PlanNode; merged: T.PlanNode[]; moved: { children: number; links: number; errands: number; specs: number; notes: number } }
/** An artifact in the trash: it can be put back whole; only an owner deletes it for good. */
export interface TrashedArtifact { id: string; title: string; scope: string; versions: number; bytes: number; trashedAt: string; trashedBy: string }
/** A named JSON value pushed to a page from the hub; `rows` when it is a list. */
export interface Dataset { name: string; bytes: number; rows?: number; updatedAt: string; value?: unknown }
/** A page as it stands: its HTML, or for a page laid out by the hub, the blocks it was laid out from. */
export interface ArtifactSource { id: string; version: number; versions: number; kind?: 'html' | 'composed'; theme?: string; bytes: number; html?: string; text?: string; spec?: { title: string; intro?: string; look?: string; blocks: { type: string }[] }; trust?: 'external'; warning?: string }
/** What a submission to an artifact turns into once it is let in. Not every hub says. */
export type OnSubmit = { do: 'note'; notebook?: string; project?: string } | { do: 'resume'; errand: string } | { do: 'errand'; project: string; title: string; worker?: string } | { do: 'senior'; project: string }
export interface Submission { id: string; artifact: string; data: unknown; actor: { kind: string; id: string; name?: string }; state: 'waiting' | 'approved'; createdAt: string; approvedAt?: string; approvedBy?: string; outcome?: { kind: 'note' | 'errand' | 'petition' | 'senior'; id?: string; label: string } }
/** One artifact's address outside the tailnet, while it is open. `hits` counts openings, `held` what was sent through it and waits in the inbox. */
export const WAITING = 'Waiting for Cloudflare to publish the address'
export interface Share { artifact: string; title: string; url: string; openedAt: string; expiresAt: string; hits: number; held: number; /** on the owner's own domain, or one of Cloudflare's free random addresses */ via?: 'named' | 'quick'; /** false until the outside address has answered once; a hub that does not say is taken as ready */ ready?: boolean; readyAt?: string; /** the version the link shows, and whether the hub holds something newer */ version?: number; stale?: boolean }
/** How shared links leave the machine: `named` when a hostname and a tunnel token are both set. The token is never sent back. */
export interface ShareTunnel { mode: 'named' | 'quick'; host: string; port: number; hasToken: boolean }
/** Push notifications for this person: the hub's public key, how many of their browsers are subscribed, and whether it sends at all. */
export interface Trumpet { publicKey: string; subscribed: number; enabled: boolean }
export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'
export type RuleWhen =
  | { type: 'hook'; hook?: string; event?: string; project?: string }
  | { type: 'file'; project: string; path: string; glob?: string }
  | { type: 'schedule'; every?: string; at?: string; weekdays?: Weekday[] }
  | { type: 'scroll'; pattern: string; project?: string }
export type RuleThen =
  | { do: 'petition'; question: string; context?: string; options: T.PetitionOption[]; recommended: number; undoable: boolean; project?: string }
  | { do: 'senior'; project?: string; message?: string }
  | { do: 'note'; title?: string; body?: string; kind?: T.NoteKind; project?: string }
  | { do: 'errand'; project?: string; title: string; brief: string }
  | { do: 'gather'; topic: string; when: 'now' | 'quiet' }
  | { do: 'tool'; tool: string; args: Record<string, unknown>; project?: string }
export interface AutomationRule { id: string; name: string; enabled: boolean; when: RuleWhen; then: RuleThen; project?: string; maxPerHour: number; lastFired?: string; fires: number; createdAt: string; updatedAt: string }
export interface AutomationHook { id: string; name: string; project?: string; path: string; createdAt: string; lastReceived?: string; receivedCount: number }
export interface AutomationEvent { id: number; ts: string; kind: 'hook' | 'file' | 'schedule' | 'scroll'; source: string; project?: string; trust: string; summary: string }
export interface DryRun { matched: boolean; trust: string; wouldDo: string; description: string; warnings: string[] }
export interface Whisper { available: boolean; engine: 'http' | 'binary' | 'none'; summary: string; checks: { source: string; ok: boolean; detail: string }[] }
export interface Lookup { summary: string; links: { title: string; url: string; source: string }[] }
export interface Backup { name: string; size: number; when: string; sha256?: string; mirrored: boolean; encrypted: boolean; mirrorPath?: string }
export type DocFormat = 'markdown' | 'rst' | 'text' | 'code' | 'transcript' | 'page'
/** A document as the Stacks show it: what a spine needs, without the text. */
export interface LibBook extends T.LibDoc { format: DocFormat; words: number; sections: number; excerpt: string; label: string; vendor?: string; kind?: string }
export interface StackShelf { id: string; title: string; books: LibBook[]; words: number; system?: T.LibSystemView }
export interface StackWing { id: string; title: string; kind: 'systems' | 'files' | 'project' | 'notes' | 'machine' | 'vendor' | 'pages' | 'sessions'; shelves: StackShelf[]; books: number; words: number }
export interface Stacks { wings: StackWing[]; docs: number; words: number; leftOut?: { scope: string; title: string }[]; prefs?: T.LibPrefs }
export type Rooms = 'front' | 'back' | 'all'
export interface SystemDetail { system: T.LibSystemView; books: LibBook[]; commands: T.LibCommand[] }
export type DocBody = T.LibDoc & {
  body: string; outline: { level: number; text: string }[]
  format?: DocFormat; words?: number; excerpt?: string; meta?: Record<string, unknown>; vendor?: string; kind?: string
  place?: { wing: string; wingTitle: string; shelf: string; shelfTitle: string; label: string }
  /** a link or a path written in the text, and the document it leads to */
  links?: Record<string, { doc: string; title: string }>
  backlinks?: T.LibDoc[]
  home?: { kind: 'artifact' | 'rung' | 'note' | 'spec'; href: string }
  assets?: boolean
  /** why the library takes this book for a record or for a living document */
  natureWhy?: string
}
export type LibHit = T.SearchHit & { heading?: number; where?: string }
export interface Ribbon { doc: LibBook; heading?: string; at: string }
export interface Sortes { doc: LibBook; section: string; heading: number; text: string }
export interface ArkName { scope: string; name: string; updatedAt?: string }
export interface TokenRow { id: string; name: string; createdAt: string; lastUsed?: string; revoked: boolean }

export const api = {
  me: () => get<T.Me>('/api/me'),
  authState: () => get<T.AuthState>('/api/auth/state'),
  setup: (b: { username: string; name: string; password: string; code?: string }) => post<T.Me>('/api/auth/setup', b),
  login: (username: string, password: string) => post<T.Me>('/api/auth/login', { username, password }),
  logout: () => post<{ ok: boolean; next?: string }>('/api/auth/logout'),
  changePassword: (current: string, next: string) => post('/api/auth/password', { current, next }),
  saveProfile: (b: { name?: string; about?: string; color?: string; statusText?: string }) => req<T.UserInfo>('PATCH', '/api/auth/profile', b),
  myTokens: () => get<TokenRow[]>('/api/auth/tokens'),
  createMyToken: (name: string) => post<{ id: string; name: string; secret: string }>('/api/auth/tokens', { name }),
  revokeMyToken: (id: string) => req('DELETE', `/api/auth/tokens/${encodeURIComponent(id)}`),
  sessions: () => get<T.SessionInfo[]>('/api/auth/sessions'),
  revokeSession: (id: string) => req('DELETE', `/api/auth/sessions/${id}`),
  users: () => get<T.UserInfo[]>('/api/users'),
  addUser: (b: { username: string; name: string; role: string; password: string; about?: string; color?: string }) => post<T.UserInfo>('/api/users', b),
  patchUser: (id: string, b: { name?: string; role?: T.Role; disabled?: boolean; password?: string; tailscaleLogin?: string | null; trustTailnet?: boolean; accessEmail?: string | null; about?: string; color?: string; statusText?: string }) => req<T.UserInfo>('PATCH', `/api/users/${id}`, b),
  removeUser: (id: string) => req('DELETE', `/api/users/${id}`),
  scroll: (q: { limit?: number; before?: number; project?: string; errand?: string } = {}) => get<T.ScrollEvent[]>('/api/scroll' + qs(q)),
  tools: () => get<T.ToolInfo[]>('/api/tools'),
  callTool: (name: string, input: unknown) => post<{ result: unknown }>(`/api/tools/${name}/call`, { input }),
  watchtowers: () => get<T.Watchtower[]>('/api/watchtowers'),
  choir: () => get<T.ChoirState>('/api/choir'),

  altar: () => get<T.AltarView>('/api/altar'),
  altarSeen: () => post('/api/altar/seen'),
  dismissPetition: (id: string, reply?: string) => post<T.Petition>(`/api/petitions/${id}/dismiss`, reply ? { reply } : {}),
  answer: (id: string, chosen: number) => post<T.Petition>(`/api/petitions/${id}/answer`, { chosen }),

  errands: (q: { project?: string; state?: string; removed?: 1 } = {}) => get<T.Errand[]>('/api/errands' + qs(q)),
  errand: (id: string) => get<T.ErrandDetail>(`/api/errands/${id}`),
  createErrand: (b: { project: string; title: string; brief: string; node?: string; worker?: string; start?: boolean }) => post<T.Errand>('/api/errands', b),
  errandAct: (id: string, act: 'start' | 'stop' | 'approve', b: unknown = {}) => post<T.Errand>(`/api/errands/${id}/${act}`, b),
  removeErrands: (ids: string[]) => post<T.Errand[]>('/api/errands/remove', { ids }),
  restoreErrands: (ids: string[]) => post<T.Errand[]>('/api/errands/restore', { ids }),
  errandReject: (id: string, reason: string) => post<T.Errand>(`/api/errands/${id}/reject`, { reason }),
  errandSay: (id: string, text: string) => post<T.ErrandMessage>(`/api/errands/${id}/message`, { text }),
  /** What the errand wrote for whoever reviews it, as markdown; null when it wrote none. */
  errandHandoff: async (id: string): Promise<string | null> => { const r = await transport.fetch(`/api/errands/${id}/handoff`); return r.ok ? r.text() : null },
  errandReplay: (id: string) => get<Replay>(`/api/errands/${id}/replay`),
  /** The worker's own raw output from byte `from` on; `next` is where to ask from the next time. */
  errandOutput: (id: string, from = 0) => get<{ text: string; next: number }>(`/api/errands/${id}/output` + qs({ from })),
  openShell: (id: string, size: { cols: number; rows: number }) => post<{ session: string }>(`/api/errands/${id}/shell`, size),
  shellInput: (id: string, session: string, data: string) => post<unknown>(`/api/errands/${id}/shell/${session}/input`, { data }),
  shellResize: (id: string, session: string, size: { cols: number; rows: number }) => post<unknown>(`/api/errands/${id}/shell/${session}/resize`, size),
  closeShell: (id: string, session: string) => req<unknown>('DELETE', `/api/errands/${id}/shell/${session}`),
  costs: (project?: string, days = 30) => get<CostReport>((project ? `/api/projects/${project}/costs` : '/api/costs') + qs({ days })),
  /** Model sources: the servers the Choir asks. Owners only. */
  sources: () => get<{ sources: T.ModelSourceState[] }>('/api/choir/sources'),
  detectSources: () => get<{ found: FoundSource[] }>('/api/choir/sources/detect'),
  putSource: (id: string, body: { kind?: 'seraph' | 'openai'; label?: string; url?: string; where?: 'local' | 'cloud' | 'auto'; model?: string; order?: number; key?: string }) => req<{ ok: boolean; source?: T.ModelSourceState }>('PUT', `/api/choir/sources/${encodeURIComponent(id)}`, body),
  /** A blank key removes the one that is kept. */
  setSourceKey: (id: string, key: string) => req<{ ok: boolean }>('PUT', `/api/choir/sources/${encodeURIComponent(id)}/key`, { key }),
  testSource: (id: string) => post<SourceTest>(`/api/choir/sources/${encodeURIComponent(id)}/test`, {}),
  dropSource: (id: string) => req<{ ok: boolean }>('DELETE', `/api/choir/sources/${encodeURIComponent(id)}`),
  /** Seraph's providers and whether Miracle's token may change them (it needs Seraph's admin scope). */
  seraphProviders: () => get<{ admin: boolean; providers: { id: string; key?: string | null; set?: boolean; label?: string }[]; reason?: 'not-admin' | 'unreachable' | 'error'; message?: string }>('/api/choir/seraph/providers'),
  setSeraphToken: (token: string) => req<unknown>('PUT', '/api/choir/seraph/token', { token }),
  dropSeraphToken: () => req<unknown>('DELETE', '/api/choir/seraph/token'),
  probeChoir: () => post<T.ChoirState>('/api/choir/probe', {}),
  putSeraphModel: (id: string, body: { label?: string; upstream?: string; enabled?: boolean; window?: number | null; price?: { input: number; output: number } }) => req<unknown>('PUT', `/api/choir/seraph/models/${encodeURIComponent(id)}`, body),
  dropSeraphModel: (id: string) => req<unknown>('DELETE', `/api/choir/seraph/models/${encodeURIComponent(id)}`),
  setCloudKey: (provider: string, key: string) => req<unknown>('PUT', `/api/choir/seraph/keys/${encodeURIComponent(provider)}`, { key }),
  dropCloudKey: (provider: string) => req<unknown>('DELETE', `/api/choir/seraph/keys/${encodeURIComponent(provider)}`),
  cloudSpend: (days = 7) => get<CloudSpend>('/api/choir/spend' + qs({ days })),
  related: (kind: RelatedKind, id: string, limit = 12) => get<{ items: RelatedItem[] }>('/api/related' + qs({ kind, id, limit })),

  convs: () => get<ConvSummary[]>('/api/conversations'),
  conv: (id: string) => get<T.ConvMessage[]>(`/api/conversations/${encodeURIComponent(id)}/messages`),
  convStatus: (id: string) => get<ConvLiveState>(`/api/conversations/${encodeURIComponent(id)}/status`),
  pulse: () => get<PulseSnapshot>('/api/pulse'),
  pulseSearch: (q: string, limit = 16) => get<{ query: string; items: OmnisearchItem[] }>('/api/pulse/search' + qs({ q, limit })),
  setPulseFocus: (items: Array<string | { id?: string; text: string; done?: boolean; project?: string }>) => post<{ items: PulseSnapshot['focus'] }>('/api/pulse/focus', { items }),
  pulseBrief: () => post<{ id: string; url: string; title: string; snapshot: PulseSnapshot }>('/api/pulse/brief'),
  /** The look goes along, so a coordinator answers with the names this browser is showing. */
  say: (id: string, text: string) => req<T.ConvMessage>('POST', `/api/conversations/${encodeURIComponent(id)}/messages`, { text }, { 'x-miracle-look': skin }),
  /** A recording said to the Voice or a Senior: the hub writes it down and posts it as your message. 422 when it heard nothing. */
  speak: async (id: string, audio: Blob): Promise<T.ConvMessage & { transcript: string }> => {
    const form = new FormData()
    form.append('audio', audio, 'speech.' + (audio.type.includes('ogg') ? 'ogg' : audio.type.includes('mp4') ? 'mp4' : audio.type.includes('wav') ? 'wav' : 'webm'))
    const r = await transport.fetch(`/api/conversations/${encodeURIComponent(id)}/speech`, { method: 'POST', headers: { 'x-miracle-look': skin }, body: form })
    const json = await r.json().catch(() => null)
    if (!r.ok) throw new ApiError(json?.error ?? `${r.status} ${r.statusText}`, r.status, json)
    return json
  },
  /** A message's words without markdown, links or code, fit to be read aloud. */
  speechText: (id: string, msg: number) => get<{ id: number; conv: string; text: string }>(`/api/conversations/${encodeURIComponent(id)}/messages/${msg}/speech-text`),

  notes: (q: { category?: string; q?: string; kind?: string; tag?: string; notebook?: string; project?: string; archived?: 1; pinned?: 1; reminders?: 1; shared?: 1 } = {}) => get<T.NoteSummary[]>('/api/notes' + qs(q)),
  /** Everyone else with an account here: who a note can be shared with. */
  notePeople: () => get<T.NotePerson[]>('/api/notes/people'),
  /** Set the whole list of people a note is shared with. Only its owner may. */
  shareNote: (id: string, people: T.NoteShare[]) => req<T.Note>('PUT', `/api/notes/${nid(id)}/share`, { people }),
  /** Step out of a note someone shared with you. */
  leaveNote: (id: string) => req('DELETE', `/api/notes/${nid(id)}/share`),
  note: (id: string) => get<T.NoteDetail>(`/api/notes/${nid(id)}`),
  createNote: (b: { title?: string; body: string; category?: string } & NoteFields) => post<T.Note>('/api/notes', b),
  /** With `baseVersion`, a body that changed elsewhere since that version is refused (409, `body.current` is the note now). */
  saveNote: (id: string, b: { body?: string; title?: string; category?: string; baseVersion?: string } & NoteFields) => req<T.Note>('PUT', `/api/notes/${nid(id)}`, b),
  /** Today's daily note; the hub makes it if it is not there yet. */
  today: () => get<T.Note>('/api/notes/today'),
  deleteNote: (id: string) => req('DELETE', `/api/notes/${nid(id)}`),
  sendNote: (id: string) => post<T.Note>(`/api/notes/${nid(id)}/send`),
  /** With no `action`, the note goes where its own @mentions say. */
  actNote: (id: string, b: { action?: string; project?: string; when?: 'now' | 'quiet'; output?: NoteOutput }) => post<T.Note>(`/api/notes/${nid(id)}/act`, b),
  mergeNote: (id: string, base: string | undefined, mine: string) => post<NoteMerge>(`/api/notes/${nid(id)}/merge`, { base, mine }),
  noteActions: () => get<NoteAction[]>('/api/notes/actions'),
  noteRules: () => get<NoteRules>('/api/notes/rules'),
  saveNoteRules: (rules: NoteRules) => req<NoteRules>('PUT', '/api/notes/rules', rules),
  notesMeta: () => get<T.NotesMeta>('/api/notes/meta'),
  /** Notebooks and tags as things of their own. A notebook's name may be a path: "House/Garden" sits inside "House". */
  createNotebook: (name: string) => post<{ name: string }>('/api/notes/notebooks', { name }),
  renameNotebook: (from: string, to: string) => req<{ name: string; moved: number }>('PUT', '/api/notes/notebooks', { from, to }),
  removeNotebook: (name: string) => req<{ moved: number }>('DELETE', '/api/notes/notebooks' + qs({ name })),
  renameTag: (from: string, to: string) => req<{ tag: string; changed: number }>('PUT', '/api/notes/tags', { from, to }),
  removeTag: (tag: string) => req<{ tag: string; changed: number }>('DELETE', '/api/notes/tags' + qs({ tag })),
  noteTrash: () => get<T.TrashedNote[]>('/api/notes/trash'),
  restoreNote: (id: string) => post<T.Note>('/api/notes/trash/restore', { id }),
  emptyTrash: () => req<{ ok: true; removed: number }>('DELETE', '/api/notes/trash'),
  noteHistory: (id: string) => get<T.NoteVersion[]>('/api/notes/history' + qs({ id })),
  noteVersion: (id: string, ts: string) => get<{ ts: string; body: string }>('/api/notes/history' + qs({ id, ts })),
  /** A picture, recording or paper kept beside the notes. Sent as it is, not as JSON. */
  uploadNoteFile: async (file: Blob): Promise<{ url: string; name: string; bytes: number; type: string }> => {
    if (transport.demo) return { url: URL.createObjectURL(file), name: 'picture', bytes: file.size, type: file.type }
    const r = await fetch('/api/notes/files', { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file })
    const json = await r.json().catch(() => null)
    if (!r.ok) throw new ApiError(json?.error ?? `${r.status} ${r.statusText}`, r.status)
    return json
  },
  gather: (b: { note?: string; topic?: string; when?: 'now' | 'quiet' }) => post<T.Note>('/api/gather', b),
  suggestNote: (note: string) => post<{ by?: string; kind?: { kind: T.NoteKind; p: number }; project?: { id: string; name: string; p: number }; none?: string }>('/api/talent/suggest', { note }),
  sharpenNote: (b: { note: string; session?: string; answers?: Record<string, string>; remark?: string }) => post<Refined>('/api/talent/sharpen', b),
  talent: () => get<{ up: boolean; ok: boolean; model?: string; error?: string; decide?: string }>('/api/talent'),
  talentControl: () => get<TalentControl>('/api/talent/control'),
  talentStandby: (b: { enabled: boolean; pauseHours?: number }) => post<{ standby: boolean; vigilPaused: boolean; summary: string }>('/api/talent/standby', b),
  talentDoctorFix: (b: { action: string; params?: Record<string, unknown>; findingId?: string; title?: string }) => post<{ ok: boolean; summary?: string }>('/api/talent/doctor/fix', b),
  projectCircuits: (id: string) => get<{ circuits: CircuitInfo[]; runs: CircuitRun[] }>(`/api/projects/${encodeURIComponent(id)}/circuits`),
  saveProjectCircuit: (id: string, slug: string, yaml: string) => req<{ slug: string; file: string }>('PUT', `/api/projects/${encodeURIComponent(id)}/circuits/${encodeURIComponent(slug)}`, { yaml }),
  runProjectCircuit: (id: string, slug: string, b: { vars?: Record<string, unknown>; maxRounds?: number; capUsd?: number; timeLimitMin?: number } = {}) => post<CircuitRun>(`/api/projects/${encodeURIComponent(id)}/circuits/${encodeURIComponent(slug)}/run`, b),
  stopCircuitRun: (runId: string) => post<{ ok?: boolean; id?: string; state?: string }>(`/api/talent/circuits/runs/${encodeURIComponent(runId)}/stop`),
  conveneForum: (b: { topic: string; context?: string; project?: string; spec?: string; note?: string; engineering?: boolean; sittings?: number; recordDecision?: boolean }) => post<ForumMinutes>('/api/talent/forum/convene', b),
  drafterStart: (b: { goal: string; noteId?: string; folder?: string }) => post<DrafterTurn>('/api/talent/drafter/start', b),
  drafterTurn: (session: string, b: { answers?: Record<string, string>; remark?: string }) => post<DrafterTurn>(`/api/talent/drafter/${encodeURIComponent(session)}/turn`, b),
  drafterCommit: (session: string, b: { name?: string; area?: string; budget?: number } = {}) => post<DrafterCommitResult>(`/api/talent/drafter/${encodeURIComponent(session)}/commit`, b),
  conductorAudit: (b: { project: string; errand?: string; focus?: string; seats?: number | Record<string, unknown>[]; capUsd?: number }) => post<ConductorAuditResult>('/api/talent/conductor/audit', b),
  illustrate: (b: { prompt: string; mode?: 'svg' | 'cutout' | 'generate'; artifactId?: string; project?: string; filename?: string }) => post<IllustrateResult>('/api/talent/illustrate', b),
  workbenchScan: (b: { project: string; imageDataUrl?: string; filePath?: string }) => post<WorkbenchScanResult>('/api/talent/workbench-scan', b),
  cancelGather: (note: string) => post<T.Note>('/api/gather/cancel', { note }),
  categories: () => get<Category[]>('/api/notes/categories'),

  projects: () => get<T.Project[]>('/api/projects'),
  project: (id: string, merged = false) => get<T.ProjectDetail>(`/api/projects/${id}` + (merged ? '?includeMerged=1' : '')),
  registerProject: (path: string) => post<T.Project>('/api/projects', { path }),
  /** One door for every project: a name is enough, and the hub keeps its folder. Name a `path` to attach a repository. */
  createProject: (b: { name?: string; path?: string; intent?: string; goals?: string[]; area?: string; budget?: number; breakdown?: boolean }) => post<T.Project>('/api/projects', b),
  // Goals: what a project is for, each a tree of tasks (docs/briefs/goals.md). Every write answers with the goal as it now stands.
  goals: (id: string) => get<T.GoalGlance[]>(`/api/projects/${id}/goals`),
  goal: (id: string, goal: string) => get<T.Goal>(`/api/projects/${id}/goals/${encodeURIComponent(goal)}`),
  nameGoal: (id: string, words: string, detail?: T.GoalDetail) => post<T.Goal>(`/api/projects/${id}/goals`, detail ? { words, detail } : { words }),
  renameGoal: (id: string, goal: string, title: string) => req<T.Goal>('PATCH', `/api/projects/${id}/goals/${encodeURIComponent(goal)}`, { title }),
  removeGoal: (id: string, goal: string) => req<{ ok: true }>('DELETE', `/api/projects/${id}/goals/${encodeURIComponent(goal)}`),
  /** answer or skip a question, take the last answer back, say that is enough, draw, approve, rest, tell what you found, take or leave a redraw, set how far it is broken down */
  goalDo: (id: string, goal: string, act: 'answer' | 'back' | 'again' | 'enough' | 'draw' | 'approve' | 'rest' | 'tell' | 'redraw' | 'detail', b: unknown = {}) => post<T.Goal>(`/api/projects/${id}/goals/${encodeURIComponent(goal)}/${act}`, b),
  goalMeaning: (id: string, goal: string, m: T.GoalMeaning) => req<T.Goal>('PUT', `/api/projects/${id}/goals/${encodeURIComponent(goal)}/meaning`, m),
  addTask: (id: string, goal: string, b: { title: string; kind?: T.TaskKind; why?: string; needs?: string[]; feeds?: string[]; steps?: string[]; guess?: boolean }) => post<T.Goal>(`/api/projects/${id}/goals/${encodeURIComponent(goal)}/tasks`, b),
  patchTask: (id: string, goal: string, task: string, b: TaskFields) => req<T.Goal>('PATCH', `/api/projects/${id}/goals/${encodeURIComponent(goal)}/tasks/${encodeURIComponent(task)}`, b),
  removeTask: (id: string, goal: string, task: string) => req<T.Goal>('DELETE', `/api/projects/${id}/goals/${encodeURIComponent(goal)}/tasks/${encodeURIComponent(task)}`),
  /** tick a step, say it is done, decide, agree with what was found, start it now */
  taskDo: (id: string, goal: string, task: string, act: 'step' | 'done' | 'decide' | 'agree' | 'start', b: unknown = {}) => post<T.Goal>(`/api/projects/${id}/goals/${encodeURIComponent(goal)}/tasks/${encodeURIComponent(task)}/${act}`, b),
  // A project's history: what was kept, what you changed, and taking a change back out.
  history: (id: string, q: { before?: string; limit?: number } = {}) => get<T.ProjectHistory>(`/api/projects/${id}/history` + qs(q)),
  saveHistory: (id: string) => post<T.ProjectHistory>(`/api/projects/${id}/history/save`, {}),
  undoLook: (id: string, change: string) => get<T.UndoLook>(`/api/projects/${id}/history/${encodeURIComponent(change)}/undo`),
  undo: (id: string, change: string, also: string[] = []) => post<T.ProjectHistory>(`/api/projects/${id}/history/${encodeURIComponent(change)}/undo`, also.length ? { with: also } : {}),
  makeGithub: (id: string, b: { name?: string; public?: boolean } = {}) => post<T.GithubState>(`/api/projects/${id}/github`, b),
  sendGithub: (id: string) => post<T.GithubState>(`/api/projects/${id}/github/send`),
  makeWorkshop: (id: string) => post<T.GithubState>(`/api/projects/${id}/github/workshop`),
  sendDirect: (id: string, direct: boolean) => post<T.GithubState>(`/api/projects/${id}/github/direct`, { direct }),
  publishLook: (id: string, version?: string) => post<T.PublishLook>(`/api/projects/${id}/publish/look`, version ? { version } : {}),
  publish: (id: string, b: { version: string; sha: string; confirm: string; notes: string }) => post<T.Published>(`/api/projects/${id}/publish`, b),
  publishReady: (id: string) => post<{ errand: string }>(`/api/projects/${id}/publish/ready`),
  /** What is yours to do, from every project you can see. */
  mine: () => get<T.MineItem[]>('/api/mine'),
  tickCheck: (id: string, node: string, index: number, done: boolean) => post<T.PlanNode>(`/api/projects/${id}/plan/${encodeURIComponent(node)}/check`, { index, done }),
  logLine: (id: string, text: string, node?: string) => post<T.LedgerLine>(`/api/projects/${id}/log`, { text, node }),
  files: (id: string) => get<T.ProjectFile[]>(`/api/projects/${id}/files`),
  fileUrl: (id: string, path: string, download = false) => `/api/projects/${id}/files/raw/${nid(path)}${download ? '?download=1' : ''}`,
  uploadFiles: async (id: string, files: Iterable<File>, o: { dir?: string; step?: string; as?: 'files' | 'proof' } = {}): Promise<T.ProjectFile[]> => {
    const form = new FormData()
    for (const f of files) form.append('file', f, f.name)
    if (o.dir) form.append('dir', o.dir)
    if (o.step) { form.append('step', o.step); form.append('as', o.as ?? 'files') }
    const r = await transport.fetch(`/api/projects/${id}/files`, { method: 'POST', body: form })
    const json = await r.json().catch(() => null)
    if (!r.ok) throw new ApiError(json?.error ?? `${r.status} ${r.statusText}`, r.status, json)
    return json
  },
  newFolder: (id: string, path: string) => post<T.ProjectFile>(`/api/projects/${id}/files/folder`, { path }),
  moveFile: (id: string, from: string, to: string) => post<T.ProjectFile>(`/api/projects/${id}/files/move`, { from, to }),
  removeFile: (id: string, path: string) => req<{ ok: true }>('DELETE', `/api/projects/${id}/files/${nid(path)}`),
  parts: (id: string) => get<T.Part[]>(`/api/projects/${id}/parts`),
  addPart: (id: string, b: Partial<T.Part> & { name: string }) => post<T.Part>(`/api/projects/${id}/parts`, b),
  patchPart: (id: string, part: string, b: { [K in keyof T.Part]?: T.Part[K] | null }) => req<T.Part>('PATCH', `/api/projects/${id}/parts/${encodeURIComponent(part)}`, b),
  removePart: (id: string, part: string) => req<{ ok: true }>('DELETE', `/api/projects/${id}/parts/${encodeURIComponent(part)}`),
  // The to-do list and what is kept at hand. Every write to the list answers with the whole list: ids follow the words.
  todos: (id: string) => get<T.TodoView>(`/api/projects/${id}/todos`),
  addTodo: (id: string, b: { text: string; list?: string; top?: boolean }) => post<T.TodoView>(`/api/projects/${id}/todos`, b),
  patchTodo: (id: string, todo: string, b: { text?: string; done?: boolean; list?: string; before?: string | null }) => req<T.TodoView>('PATCH', `/api/projects/${id}/todos/${encodeURIComponent(todo)}`, b),
  removeTodo: (id: string, todo: string) => req<T.TodoView>('DELETE', `/api/projects/${id}/todos/${encodeURIComponent(todo)}`),
  clearTodos: (id: string) => post<T.TodoView>(`/api/projects/${id}/todos/clear`),
  promoteTodo: (id: string, todo: string, b: { to: 'step'; parent?: string } | { to: 'errand'; worker?: string }) => post<{ todos: T.TodoView; node?: T.PlanNode; errand?: T.Errand }>(`/api/projects/${id}/todos/${encodeURIComponent(todo)}/promote`, b),
  resources: (id: string) => get<T.ResourceView>(`/api/projects/${id}/resources`),
  addResource: (id: string, b: { value: string; label?: string; kind?: T.ResourceKind; note?: string; group?: string }) => post<T.Resource>(`/api/projects/${id}/resources`, b),
  patchResource: (id: string, resource: string, b: { value?: string; label?: string; kind?: T.ResourceKind; note?: string | null; group?: string | null }) => req<T.Resource>('PATCH', `/api/projects/${id}/resources/${encodeURIComponent(resource)}`, b),
  removeResource: (id: string, resource: string) => req<{ ok: true }>('DELETE', `/api/projects/${id}/resources/${encodeURIComponent(resource)}`),

  // Code that was there before the project: what is on this machine, what a repository holds, and the map of it.
  checkouts: (o: { path?: string; fresh?: boolean } = {}) => get<T.CodeCheckout[]>('/api/atlas/checkouts' + qs({ path: o.path, fresh: o.fresh ? 1 : undefined })),
  adopt: (b: { path: string } & AdoptFields) => post<T.Project>('/api/atlas/adopt', b),
  clone: (b: { url: string; into?: string } & AdoptFields) => post<{ job: string }>('/api/atlas/clone', b),
  cloneJob: (job: string) => get<{ state: 'cloning' | 'done' | 'failed'; project?: T.Project; error?: string }>(`/api/atlas/jobs/${encodeURIComponent(job)}`),
  glance: () => get<Record<string, T.CodeGlance>>('/api/atlas/glance'),
  attachCode: (id: string, b: { path: string; inGit?: boolean; read?: boolean }) => post<T.Project>(`/api/projects/${id}/code/attach`, b),
  code: (id: string) => get<T.CodeView>(`/api/projects/${id}/code`),
  codeSeen: (id: string) => post<{ at: string; head: string }>(`/api/projects/${id}/code/seen`),
  codePrivate: (id: string, on: boolean) => req<{ privateNotes: boolean }>('PUT', `/api/projects/${id}/code/private`, { on }),
  codeFile: (id: string, path: string, from?: number, to?: number) => get<CodeFile>(`/api/projects/${id}/code/file` + qs({ path, from, to })),
  mapSummary: (id: string, summary: string) => req<T.CodeMap>('PATCH', `/api/projects/${id}/code/map`, { summary }),
  mapArea: (id: string, area: string, b: { name?: string; what?: string; how?: string }) => req<T.CodeMap>('PATCH', `/api/projects/${id}/code/areas/${encodeURIComponent(area)}`, b),
  addFeature: (id: string, b: FeatureFields & { name: string }) => post<T.CodeMap>(`/api/projects/${id}/code/features`, b),
  patchFeature: (id: string, feature: string, b: FeatureFields) => req<T.CodeMap>('PATCH', `/api/projects/${id}/code/features/${encodeURIComponent(feature)}`, b),
  removeFeature: (id: string, feature: string) => req<T.CodeMap>('DELETE', `/api/projects/${id}/code/features/${encodeURIComponent(feature)}`),
  mapPlan: (id: string, plan: string, state: T.PlanState) => req<T.CodeMap>('PATCH', `/api/projects/${id}/code/plans/${encodeURIComponent(plan)}`, { state }),
  answerMap: (id: string, question: string, b: { answer: string } | { skip: true }) => post<T.CodeMap>(`/api/projects/${id}/code/questions/${encodeURIComponent(question)}`, b),
  readCode: (id: string, b: { areas?: string[]; plans?: boolean } = {}) => post<T.ReadingStatus>(`/api/projects/${id}/code/read`, b),
  stopReading: (id: string) => req<T.ReadingStatus>('DELETE', `/api/projects/${id}/code/read`),
  checkCode: (id: string, command?: string) => post<T.CodeCheck>(`/api/projects/${id}/code/check`, command ? { command } : {}),
  found: (id: string) => get<T.FoundWork[]>(`/api/projects/${id}/code/found`),
  keepFound: (id: string, items: { id: string; text?: string }[], to: 'todo' | 'step', list?: string) => post<{ kept: number }>(`/api/projects/${id}/code/found/keep`, { items, to, ...(list ? { list } : {}) }),
  dismissFound: (id: string, items: string[]) => post<{ dismissed: number }>(`/api/projects/${id}/code/found/dismiss`, { items }),
  restoreFound: (id: string) => post<{ restored: number }>(`/api/projects/${id}/code/found/restore`),

  setProject: (id: string, b: Partial<Pick<T.Project, 'dispensation' | 'status' | 'members' | 'area' | 'goals' | 'name'>> & { budget?: number | null }) => req<T.Project>('PUT', `/api/projects/${id}`, b),
  saveBrief: (id: string, body: string) => req<{ brief: string; file: string }>('PUT', `/api/projects/${id}/brief`, { body }),
  /** `renames` says which numbered musts were only reworded, so each keeps its number and the rungs that claim it. */
  saveSpec: (id: string, spec: string, b: { title: string; musts: string[]; body?: string; renames?: Record<string, string>; reason?: string }) => req<WrittenSpec>('PUT', `/api/projects/${id}/specs/${encodeURIComponent(spec)}`, b),
  specDeltas: (id: string, spec: string, state?: SpecDelta['state']) => get<SpecDelta[]>(`/api/projects/${id}/specs/${encodeURIComponent(spec)}/deltas` + qs({ state })),
  proposeDelta: (id: string, spec: string, b: { ops: SpecOp[]; reason?: string }) => post<SpecDelta>(`/api/projects/${id}/specs/${encodeURIComponent(spec)}/deltas`, b),
  applyDelta: (id: string, spec: string, delta: string) => post<SpecApplied>(`/api/projects/${id}/specs/${encodeURIComponent(spec)}/deltas/${encodeURIComponent(delta)}/apply`),
  rejectDelta: (id: string, spec: string, delta: string, reason?: string) => post<SpecDelta>(`/api/projects/${id}/specs/${encodeURIComponent(spec)}/deltas/${encodeURIComponent(delta)}/reject`, reason ? { reason } : {}),
  /** 409 when one of the steps has a running errand: an owner may ask again with `force`. */
  mergeNodes: (id: string, b: { keep: string; merge: string[]; force?: boolean }) => post<PlanMerged>(`/api/projects/${id}/plan/merge`, b),
  gaps: (id: string) => get<PlanGaps>(`/api/projects/${id}/gaps`),
  addNode: (id: string, b: Partial<T.PlanNode> & { title: string; outcome: string }) => post<T.PlanNode>(`/api/projects/${id}/plan`, b),
  patchNode: (id: string, node: string, b: { [K in keyof T.PlanNode]?: T.PlanNode[K] | null }) => req<T.PlanNode>('PATCH', `/api/projects/${id}/plan/${encodeURIComponent(node)}`, b),
  deleteNode: (id: string, node: string) => req('DELETE', `/api/projects/${id}/plan/${encodeURIComponent(node)}`),

  search: (q: string, scope?: string, o: { doc?: string; limit?: number; rooms?: Rooms } = {}) => get<LibHit[]>('/api/library/search' + qs({ q, scope, doc: o.doc, limit: o.limit ?? 60, prefix: 1, rooms: o.rooms })),
  stacks: () => get<Stacks>('/api/library/stacks'),
  match: (q: string, rooms?: Rooms) => get<{ doc: string; hits: number }[]>('/api/library/match' + qs({ q, rooms })),
  sortes: (wing?: string) => get<Sortes | undefined>('/api/library/sortes' + qs({ wing })),
  ribbons: () => get<Ribbon[]>('/api/library/ribbons'),
  tieRibbon: (id: string, heading?: string) => req<Ribbon>('PUT', `/api/library/ribbons/${encodeURIComponent(id)}`, { heading }),
  untieRibbon: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/ribbons/${encodeURIComponent(id)}`),
  reindex: () => post<{ docs: number }>('/api/library/reindex'),
  docs: () => get<T.LibDoc[]>('/api/library/docs'),
  doc: (id: string) => get<DocBody>(`/api/library/docs/${encodeURIComponent(id)}`),
  saveLibraryFile: (b: { title?: string; filename?: string; folder?: string; content: string; shared?: T.NoteShare[] }) => post<DocBody>('/api/library/files', b),
  updateLibraryFile: (id: string, b: { content: string }) => req<DocBody>('PUT', `/api/library/files/${encodeURIComponent(id)}`, b),
  deleteLibraryFile: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/files/${encodeURIComponent(id)}`),
  shareLibraryDoc: (id: string, people: T.NoteShare[]) => req<DocBody>('PUT', `/api/library/docs/${encodeURIComponent(id)}/share`, { people }),
  leaveLibraryDoc: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/docs/${encodeURIComponent(id)}/share`),
  marginalia: (id: string) => get<T.Marginalia[]>(`/api/library/docs/${encodeURIComponent(id)}/marginalia`),
  addMarginalia: (id: string, b: { heading?: string; quote?: string; body: string }) => post<T.Marginalia>(`/api/library/docs/${encodeURIComponent(id)}/marginalia`, b),
  removeMarginalia: (id: string, mid: string) => req<{ ok: boolean }>('DELETE', `/api/library/docs/${encodeURIComponent(id)}/marginalia/${encodeURIComponent(mid)}`),
  ask: (question: string, o: { scope?: string; doc?: string; system?: string; history?: { q: string; a: string }[] } = {}) => post<T.LectorAnswer>('/api/library/ask', { question, ...o }),
  systems: () => get<T.LibSystemView[]>('/api/library/systems'),
  system: (id: string) => get<SystemDetail>(`/api/library/systems/${encodeURIComponent(id)}`),
  createSystem: (b: Partial<T.LibSystem> & { title: string }) => post<T.LibSystemView>('/api/library/systems', b),
  saveSystem: (id: string, b: Partial<T.LibSystem>) => req<T.LibSystemView>('PUT', `/api/library/systems/${encodeURIComponent(id)}`, b),
  removeSystem: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/systems/${encodeURIComponent(id)}`),
  writeSystemBook: (id: string, name: string, b: { content: string; title?: string; keeper?: 'librarian' | 'you' }) => req<{ doc: string; created: boolean }>('PUT', `/api/library/systems/${encodeURIComponent(id)}/books/${encodeURIComponent(name)}`, b),
  removeSystemBook: (id: string, name: string) => req<{ ok: boolean }>('DELETE', `/api/library/systems/${encodeURIComponent(id)}/books/${encodeURIComponent(name)}`),
  libCommands: (q?: string, system?: string) => get<T.LibCommand[]>('/api/library/commands' + qs({ q, system })),
  setLibPrefs: (p: T.LibPrefs) => req<T.LibPrefs>('PUT', '/api/library/prefs', p),
  libSuggestions: () => get<T.LibSuggestion[]>('/api/library/suggestions'),
  acceptSuggestion: (id: string, system?: Partial<T.LibSystem>) => post<{ system: T.LibSystemView }>(`/api/library/suggestions/${encodeURIComponent(id)}/accept`, system ? { system } : {}),
  dismissSuggestion: (id: string) => post<{ ok: boolean }>(`/api/library/suggestions/${encodeURIComponent(id)}/dismiss`),
  probeFolder: (path: string) => post<T.LibSuggestion>('/api/library/suggestions/probe', { path }),
  setNature: (id: string, record: boolean | null) => req<{ doc: LibBook; record: boolean; why: string }>('PUT', `/api/library/docs/${encodeURIComponent(id)}/nature`, { record }),
  libRound: () => get<T.LibRound | null>('/api/library/rounds'),
  makeRound: (write: boolean) => post<T.LibRound>('/api/library/rounds', { write }),
  libProposals: () => get<T.LibProposal[]>('/api/library/proposals'),
  acceptProposal: (id: string) => post<{ doc?: string }>(`/api/library/proposals/${encodeURIComponent(id)}/accept`),
  declineProposal: (id: string) => post<{ ok: boolean }>(`/api/library/proposals/${encodeURIComponent(id)}/decline`),
  shelves: () => get<Shelf[]>('/api/library/shelves'),
  saveShelves: (shelves: Partial<Shelf>[]) => req<Shelf[]>('PUT', '/api/library/shelves', { shelves }),
  fetchShelf: (id: string) => post<{ shelf: Shelf; commit?: string; ref?: string; version?: string; docs: number }>(`/api/library/shelves/${encodeURIComponent(id)}/fetch`),

  artifacts: (scope?: string, find?: { q?: string; tag?: string; archived?: boolean; shared?: boolean }) => get<T.Artifact[]>('/api/artifacts' + qs({ scope, q: find?.q, tag: find?.tag, archived: find?.archived ? 1 : undefined, shared: find?.shared ? 1 : undefined })),
  artifactPeople: () => get<T.NotePerson[]>('/api/artifacts/people'),
  shareArtifactPeople: (id: string, people: T.NoteShare[]) => req<T.Artifact>('PUT', `/api/artifacts/${encodeURIComponent(id)}/people`, { people }),
  leaveArtifactPeople: (id: string) => req<{ ok: boolean }>('DELETE', `/api/artifacts/${encodeURIComponent(id)}/people`),
  artifact: (id: string) => get<T.Artifact>(`/api/artifacts/${encodeURIComponent(id)}`),
  keepArtifact: (id: string, b: { summary?: string; tags?: string[]; pinned?: boolean; archived?: boolean }) => req<T.Artifact>('PATCH', `/api/artifacts/${encodeURIComponent(id)}`, b),
  removeArtifact: (id: string) => req<{ ok: boolean; trashed: TrashedArtifact }>('DELETE', `/api/artifacts/${encodeURIComponent(id)}`),
  artifactTrash: () => get<TrashedArtifact[]>('/api/artifacts/trash'),
  restoreArtifact: (id: string) => post<T.Artifact>(`/api/artifacts/trash/${encodeURIComponent(id)}/restore`),
  purgeArtifact: (id: string) => req<{ ok: boolean; removed: number }>('DELETE', `/api/artifacts/trash/${encodeURIComponent(id)}`),
  emptyArtifactTrash: () => req<{ ok: boolean; removed: number }>('DELETE', '/api/artifacts/trash'),
  revertArtifact: (id: string, n: number) => post<T.Artifact>(`/api/artifacts/${encodeURIComponent(id)}/versions/${n}/restore`),
  artifactSource: (id: string, v?: number) => get<ArtifactSource>(`/api/artifacts/${encodeURIComponent(id)}/source` + qs({ v })),
  artifactData: (id: string) => get<{ datasets: Dataset[] }>(`/api/artifacts/${encodeURIComponent(id)}/data`).then((r) => r.datasets),
  artifactDataset: (id: string, name: string) => get<Dataset>(`/api/artifacts/${encodeURIComponent(id)}/data/${encodeURIComponent(name)}`),
  publishShare: (id: string) => post<Share>(`/api/artifacts/${encodeURIComponent(id)}/share/publish`),
  /** Opens the outside address, or moves an open one's closing time. With no hours the hub uses its own setting. */
  shareArtifact: (id: string, hours?: number) => post<Share>(`/api/artifacts/${encodeURIComponent(id)}/share`, hours ? { hours } : {}),
  unshareArtifact: (id: string) => req<unknown>('DELETE', `/api/artifacts/${encodeURIComponent(id)}/share`),
  shares: () => get<Share[]>('/api/shares'),
  shareTunnel: () => get<ShareTunnel>('/api/shares/tunnel'),
  /** An empty token forgets the saved one. Cloudflare's whole install command may be given as the token. */
  setShareTunnel: (b: { host?: string; token?: string }) => req<unknown>('PUT', '/api/shares/tunnel', b),
  artifactVersions: (id: string) => get<ArtifactVersion[]>(`/api/artifacts/${encodeURIComponent(id)}/versions`),
  artifactInbox: (id: string) => get<Submission[]>(`/api/artifacts/${encodeURIComponent(id)}/inbox`),
  approveSubmission: (id: string, sub: string) => post<Submission>(`/api/artifacts/${encodeURIComponent(id)}/inbox/${encodeURIComponent(sub)}/approve`),
  trumpet: () => get<Trumpet>('/api/trumpet'),
  trumpetSubscribe: (sub: unknown) => post<{ ok: boolean; subscribed: number }>('/api/trumpet/subscribe', sub),
  trumpetUnsubscribe: (endpoint?: string) => req<{ ok: boolean; removed: number; subscribed: number }>('DELETE', '/api/trumpet/subscribe', endpoint ? { endpoint } : {}),
  trumpetTest: () => post<{ ok: boolean; sent: number; failed: number; removed: number }>('/api/trumpet/test'),
  automations: () => get<AutomationRule[]>('/api/automations'),
  createAutomation: (r: { name: string; enabled?: boolean; when: RuleWhen; then: RuleThen; project?: string; maxPerHour?: number }) => post<AutomationRule>('/api/automations', r),
  saveAutomation: (id: string, patch: Partial<Pick<AutomationRule, 'name' | 'enabled' | 'when' | 'then' | 'maxPerHour'>>) => req<AutomationRule>('PUT', `/api/automations/${encodeURIComponent(id)}`, patch),
  deleteAutomation: (id: string) => req('DELETE', `/api/automations/${encodeURIComponent(id)}`),
  testAutomation: (id: string) => post<DryRun>(`/api/automations/${encodeURIComponent(id)}/test`),
  automationEvents: (limit = 30) => get<AutomationEvent[]>('/api/automations/events' + qs({ limit })),
  hooks: () => get<AutomationHook[]>('/api/automations/hooks'),
  createHook: (h: { name?: string; project?: string }) => post<AutomationHook & { secret: string }>('/api/automations/hooks', h),
  deleteHook: (id: string) => req('DELETE', `/api/automations/hooks/${encodeURIComponent(id)}`),
  whisper: () => get<Whisper>('/api/whisper'),
  transcribe: (id: string, file?: string) => post<{ note: T.Note; file: string; transcript: string; skipped: boolean }>(`/api/notes/${nid(id)}/transcribe`, file ? { file } : {}),
  lookup: (id: string, text?: string) => post<Lookup>(`/api/notes/${nid(id)}/lookup`, text ? { text } : {}),
  backups: () => get<Backup[]>('/api/backups'),
  backupNow: () => post<unknown>('/api/backups'),
  plugins: () => get<T.PluginInfo[]>('/api/plugins'),
  togglePlugin: (id: string, on: boolean) => post<T.PluginInfo>(`/api/plugins/${id}/${on ? 'enable' : 'disable'}`),
  tokens: () => get<TokenRow[]>('/api/sigil/tokens'),
  issueToken: (id: string, name: string) => post<{ secret: string }>('/api/sigil/tokens', { id, name }),
  revokeToken: (id: string) => req('DELETE', `/api/sigil/tokens/${id}`),
  settings: () => get<T.SettingsGroup[]>('/api/settings'),
  saveSettings: (b: Record<string, T.SettingValue | null>) => req<T.SettingsGroup[]>('PATCH', '/api/settings', b),
  version: () => get<T.VersionInfo>('/api/version'),
  hubService: () => get<HubServiceStatus>('/api/hub/service'),
  hubServiceCheck: () => post<HubServiceStatus>('/api/hub/service/check'),
  hubServiceUpdate: (opts: { restart?: boolean; allowBranch?: boolean } = {}) =>
    post<HubServiceUpdateResult>('/api/hub/service/update', { confirm: true, ...opts }),
  hubServiceRestart: () =>
    post<{ ok: boolean; action: 'restart'; supervised: boolean; summary: string }>('/api/hub/service/restart', { confirm: true }),
  hubServiceStop: () =>
    post<{ ok: boolean; action: 'stop'; supervised: boolean; summary: string }>('/api/hub/service/stop', { confirm: true }),
  hubServiceStart: () =>
    post<{ ok: boolean; action: 'start'; alreadyRunning?: boolean; summary: string }>('/api/hub/service/start', {}),
  hubCompanionAction: (target: HubCompanionTarget, action: HubCompanionAction, opts?: { confirm?: boolean }) =>
    post<{ ok: boolean; target: string; action: string; summary: string }>(
      `/api/hub/services/${encodeURIComponent(target)}/${encodeURIComponent(action)}`,
      action === 'start' ? {} : { confirm: opts?.confirm ?? true },
    ),
  workers: () => get<T.WorkerInfo[]>('/api/workers'),
  /** The coding agents an owner added, and the public ACP registry they can be added from. */
  agents: () => get<T.CustomAgent[]>('/api/workers/agents'),
  putAgent: (id: string, body: { command: string; args?: string[]; label?: string; where?: 'local' | 'cloud'; stateDirs?: string[]; env?: Record<string, string>; from_registry?: string }) => req<T.CustomAgent>('PUT', `/api/workers/agents/${encodeURIComponent(id)}`, body),
  dropAgent: (id: string) => req<{ ok: boolean }>('DELETE', `/api/workers/agents/${encodeURIComponent(id)}`),
  agentRegistry: () => get<T.RegistryList>('/api/workers/registry'),
  ark: () => get<ArkName[]>('/api/ark'),
  setSecret: (scope: string, name: string, value: string) => req('PUT', `/api/ark/${encodeURIComponent(scope)}/${encodeURIComponent(name)}`, { value }),
  deleteSecret: (scope: string, name: string) => req('DELETE', `/api/ark/${encodeURIComponent(scope)}/${encodeURIComponent(name)}`),
  vigil: () => get<T.VigilView>('/api/vigil'),
  here: () => post('/api/vigil/here'),
  vigilKeep: (office: string) => post<T.VigilView>(`/api/vigil/offices/${office}/run`),
  vigilPause: (hours: number) => post<T.VigilView>('/api/vigil/pause', { hours }),
  vigilDismiss: (id: string) => post<T.VigilView>(`/api/vigil/findings/${id}/dismiss`),
  vigilRung: (id: string) => post<{ view: T.VigilView }>(`/api/vigil/findings/${id}/rung`),
  /** Writes a finding's drafted passage into the project's file, uncommitted. 409 when the file has moved on since. */
  vigilApplyDraft: (id: string) => post<{ ok: boolean; path: string; project: string; view: T.VigilView }>(`/api/vigil/findings/${id}/apply-draft`),
  reloadPlugins: () => post<T.PluginInfo[]>('/api/plugins/reload'),

  hearth: () => get<T.HearthView>('/api/hearth'),
  hours: (from: string, to: string) => get<T.HoursView>(`/api/hours${qs({ from, to })}`),
  hoursEntry: (id: string) => get<T.HoursEntry>(`/api/hours/entries/${encodeURIComponent(id)}`),
  addHoursEntry: (b: T.HoursEntryInput) => post<T.HoursEntry>('/api/hours/entries', b),
  setHoursEntry: (id: string, b: T.HoursEntryInput, scope: 'one' | 'all' = 'one') => req<T.HoursEntry>('PATCH', `/api/hours/entries/${encodeURIComponent(id)}?scope=${scope}`, b),
  dropHoursEntry: (id: string, scope: 'one' | 'all' = 'one') => req<{ ok: boolean }>('DELETE', `/api/hours/entries/${encodeURIComponent(id)}?scope=${scope}`),
  addHoursCalendar: (b: { name: string; color?: string; description?: string; shared?: T.HoursShare[] }) => post<T.HoursCalendar>('/api/hours/calendars', b),
  setHoursCalendar: (id: string, b: { name?: string; color?: string; description?: string; shared?: T.HoursShare[]; visible?: boolean }) => req<T.HoursCalendar>('PATCH', `/api/hours/calendars/${encodeURIComponent(id)}`, b),
  dropHoursCalendar: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hours/calendars/${encodeURIComponent(id)}`),
  addHoursWatch: (b: T.HoursWatchInput) => post<T.HoursWatch>('/api/hours/watches', b),
  setHoursWatch: (id: string, b: T.HoursWatchInput) => req<T.HoursWatch>('PATCH', `/api/hours/watches/${encodeURIComponent(id)}`, b),
  dropHoursWatch: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hours/watches/${encodeURIComponent(id)}`),
  setHoursWatchDay: (id: string, date: string, b: { kind: 'on' | 'off'; note?: string }) => req<T.HoursWatch>('PUT', `/api/hours/watches/${encodeURIComponent(id)}/days/${date}`, b),
  clearHoursWatchDay: (id: string, date: string) => req<T.HoursWatch>('DELETE', `/api/hours/watches/${encodeURIComponent(id)}/days/${date}`),
  setHoursGoogleClient: (b: { clientId: string; clientSecret: string }) => req<T.HoursGoogleState>('PUT', '/api/hours/google/client', b),
  dropHoursGoogle: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hours/google/accounts/${encodeURIComponent(id)}`),
  addHoursGoogleCalendar: (b: { account: string; name: string; color?: string; shareWith?: { email: string; role: 'reader' | 'writer' }[] }) => post<T.HoursCalendar>('/api/hours/google/calendars', b),
  addHoursFeed: (b: { url: string; name?: string; color?: string }) => post<T.HoursCalendar>('/api/hours/feeds', b),
  dropHoursFeed: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hours/feeds/${encodeURIComponent(id)}`),
  syncHours: () => post<{ changed: boolean }>('/api/hours/sync'),
  createHearthAsk: (b: { kind: T.HearthAsk['kind']; to?: string; question: string; context?: string; options?: string[]; myVote?: { primary: number; also?: number[] } }) => post<T.HearthAsk>('/api/hearth/asks', b),
  voteHearthAsk: (id: string, b: { primary?: number; chosen?: number; also?: number[]; note?: string }) => post<T.HearthAsk>(`/api/hearth/asks/${encodeURIComponent(id)}/vote`, b),
  drawHearthLot: (id: string) => post<T.HearthAsk>(`/api/hearth/asks/${encodeURIComponent(id)}/draw`),
  appealHearthSalon: (id: string) => post<HearthAskWithSalon>(`/api/hearth/asks/${encodeURIComponent(id)}/salon`),
  deleteHearthAsk: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hearth/asks/${encodeURIComponent(id)}`),
  sendHearthParcel: (b: { to?: string; title: string; body: string; kind?: T.HearthParcel['kind']; ref?: { kind: 'note' | 'artifact' | 'doc'; id: string; title?: string; section?: string; quote?: string }; unlockAt?: string }) => post<T.HearthParcel>('/api/hearth/parcels', b),
  openHearthParcel: (id: string) => post<T.HearthParcel>(`/api/hearth/parcels/${encodeURIComponent(id)}/open`),
  reactHearthParcel: (id: string, reaction: string) => post<T.HearthParcel>(`/api/hearth/parcels/${encodeURIComponent(id)}/react`, { reaction }),
  deleteHearthParcel: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hearth/parcels/${encodeURIComponent(id)}`),
  createHearthList: (b: { title: string; icon?: string; items?: string[] }) => post<T.HearthList>('/api/hearth/lists', b),
  deleteHearthList: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hearth/lists/${encodeURIComponent(id)}`),
  addHearthItem: (listId: string, b: { text: string; note?: string }) => post<T.HearthListItem>(`/api/hearth/lists/${encodeURIComponent(listId)}/items`, b),
  patchHearthItem: (listId: string, itemId: string, b: { done?: boolean; text?: string; note?: string }) => req<T.HearthListItem>('PATCH', `/api/hearth/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`, b),
  deleteHearthItem: (listId: string, itemId: string) => req<{ ok: boolean }>('DELETE', `/api/hearth/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`),
  clearHearthDone: (listId: string) => post<{ removed: number }>(`/api/hearth/lists/${encodeURIComponent(listId)}/clear-done`),
  createHearthTurn: (b: { title: string; icon?: string }) => post<T.HearthTurn>('/api/hearth/turns', b),
  takeHearthTurn: (id: string, note?: string) => post<T.HearthTurn>(`/api/hearth/turns/${encodeURIComponent(id)}/take`, note ? { note } : {}),
  deleteHearthTurn: (id: string) => req<{ ok: boolean }>('DELETE', `/api/hearth/turns/${encodeURIComponent(id)}`),
  sendHearthSpark: (b: { to?: string; kind?: string; message: string }) => post<T.HearthSpark>('/api/hearth/sparks', b),
  markHearthSparksSeen: () => post<{ ok: boolean }>('/api/hearth/sparks/seen'),
}

/** One stage of Talent's Refinery on a note: the brief as it stands and what it still wants to know. */
export interface Refined { session: string; brief: string; reading: string; changes: string[]; open: string[]; ready: boolean; questions: { id: string; text: string; options: string[] }[] }

// ── Talent control plane, circuits, council, drafter, conductor, FLARE & visual assay ──
export interface TalentDoctorFix {
  findingId: string
  id: string
  title: string
  severity: string
  action: string
  label: string
  params?: Record<string, unknown>
}

export interface TalentPathwayWindow {
  id?: string
  label?: string
  name?: string
  pct?: number
  usedPct?: number
  percent?: number
  resetAt?: string | number
  resetsAt?: string | number
}

export interface TalentControl {
  up: boolean
  ok: boolean
  local: {
    engine?: string
    profile?: string
    vision?: boolean
    parallel?: number
    ctxSize?: number
    blocked?: 'standby' | 'comfy' | 'lent' | 'loading' | 'switching' | 'cloud' | 'down'
    tokPerSec?: number
    vramUsedMiB?: number
    vramTotalMiB?: number
    vramSpill?: string | boolean | { level?: string; mib?: number; lineMiB?: number }
    standby?: boolean
    lentTo?: string
    comfyHoldsGpu?: boolean
  }
  lease: { holder: string; profile?: string; expiresAt?: string; acquiredAt?: string; ttlSec?: number } | null
  pathways: {
    available?: boolean
    claude?: {
      preferred?: string
      live?: string
      fiveHourPct?: number
      sevenDayPct?: number
      resetAt?: string | number
      apiCreditUsd?: number
      tripped?: boolean
      stalled?: boolean
      fellBack?: boolean
      plan?: string
      note?: string
      api?: { creditUsd?: number; balance?: number } | null
      windows?: TalentPathwayWindow[]
    } | null
    deepseek?: {
      order?: string | string[]
      live?: string
      balance?: number | string
      money?: { balance?: number | string; remainingUsd?: number } | string | null
      note?: string
    } | null
    openrouter?: {
      remainingUsd?: number
      money?: { remainingUsd?: number; remaining?: number; balance?: number | string } | string | null
      note?: string
    } | null
    grok?: { signedIn?: boolean; runsToday?: number; enabled?: boolean; status?: string; installed?: boolean } | null
    antigravity?: { signedIn?: boolean | null; runsToday?: number; enabled?: boolean; status?: string; installed?: boolean } | null
    agy?: { signedIn?: boolean | null; runsToday?: number; enabled?: boolean; status?: string; installed?: boolean } | null
  } | null
  doctorFixes: TalentDoctorFix[]
}

export interface CircuitInfo {
  slug: string
  name: string
  description?: string
  blocks: number | Record<string, unknown>[]
  edges: number | Record<string, unknown>[]
  vars?: Record<string, string>
  config?: Record<string, unknown>
  file: string
  updatedAt?: string
}

export interface CircuitRun {
  id: string
  project: string
  slug: string
  talentSession: string
  artifactId?: string
  state: string
  round: number
  maxRounds: number
  spendUsd: number
  startedAt: string
  updatedAt: string
  error?: string
}

export interface ForumMinutes {
  session: string
  cast: { id: string; name?: string; why?: string }[]
  headline: string
  summary: string
  agreements: string[]
  disputes: (string | { point: string; sides?: string })[]
  nextSteps: string[]
  artifactId?: string
}

export interface HearthSalonVerdict {
  cast: { id: string; name: string }[]
  headline: string
  verdict: string
  quote?: string
  at: string
}

export type HearthAskWithSalon = T.HearthAsk & { salon?: HearthSalonVerdict }

export interface DrafterQuestion {
  id: string
  topic?: string
  about?: string
  text: string
  options: string[]
}

export interface DrafterTurn {
  session: string
  reply: string
  questions: DrafterQuestion[]
  sheet: Record<string, unknown>
  ready: boolean
}

export interface DrafterCommitResult {
  project: T.Project | string
  specs?: string[]
  spec?: string
  musts?: number
  guardrails?: number
  rungs: number | string[]
}

export interface ConductorAuditFinding {
  title: string
  body: string
}

export interface ConductorAuditResult {
  session: string
  coda: string
  findings: number | ConductorAuditFinding[]
  spendUsd: number
}

export interface IllustrateResult {
  ok?: boolean
  session?: string
  mode?: string
  filename?: string
  bytes?: number
  path?: string
  url?: string
  mime: string
  project?: string
  artifactId?: string
}

export interface WorkbenchScanMatch {
  partId: string
  name: string
  currentStatus: T.PartStatus | string
  confidence: number
  note: string
}

export interface WorkbenchScanResult {
  matches: WorkbenchScanMatch[]
  rawSummary: string
}

export interface VisualAssay {
  verdict: 'pass' | 'doubt' | 'fail'
  issues: string[]
  model?: string
  checkedAt: string
}

export type SealVerifierWithVisual = NonNullable<T.Seal['verifier']> & { visual?: VisualAssay }

// ── Hub service lifecycle & remote git updates ──────────────────────────────
export interface HubServiceUpdateStep {
  step: string
  ok: boolean
  detail?: string
}

export interface HubServiceLastUpdate {
  at: string
  ok: boolean
  from?: string
  to?: string
  updated: boolean
  restarted: boolean
  summary: string
  steps: HubServiceUpdateStep[]
}

export interface HubServiceStatus {
  unit: string
  active: boolean
  subState: string
  pid: number
  uptimeSec: number
  supervised: boolean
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
  lastUpdate?: HubServiceLastUpdate
  companions: {
    /** `off` when this hub was told not to use Talent: its card is not shown */
    talent: { unit: string; active: boolean; subState: string; up: boolean; ok: boolean; canControl: boolean; off?: boolean }
    llama: { up: boolean; phase: string; profile?: string; canControl: boolean }
  }
}

export interface HubServiceUpdateResult {
  ok: boolean
  updated: boolean
  restarted: boolean
  from?: string
  to?: string
  summary: string
  steps: HubServiceUpdateStep[]
  status: HubServiceStatus
}

export type HubCompanionTarget = 'talent' | 'llama'
export type HubCompanionAction = 'start' | 'stop' | 'restart' | 'update'
