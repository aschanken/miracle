import { create } from 'zustand'
import { cast, herald } from './aether'
import { hubLook } from './skin'
import { api, transport, type AltarView, type ConvSummary, type Errand, type HearthView, type Me, type NoteSummary, type PluginInfo, type Project, type ScrollEvent, type ChoirState, type ToolInfo, type VigilView } from './api'

export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'seal'; act?: { label: string; run: () => void } }

export const isHubOwner = (me: Me | null) => !me?.actor.role || me.actor.role === 'owner' || transport.demo

/** Workers that run on this machine's own model; any other is hired from the cloud. */
const LOCAL_WORKERS = new Set(['hermes', 'pi', 'talent', 'mock'])
export const worksHere = (worker: string) => LOCAL_WORKERS.has(worker)

export function hearthWaitingCount(h: HearthView | null, me?: string): number {
  if (!h || !me) return 0
  const low = me.toLowerCase()
  const asks = h.asks.filter((a) => a.state === 'open' && (a.kind === 'concord' ? !a.voted.some((u) => u.toLowerCase() === low) : a.to?.toLowerCase() === low)).length
  const parcels = h.parcels.filter((p) => p.to.toLowerCase() === low && !p.openedAt && !p.locked).length
  const sparks = h.sparks.filter((s) => s.to.toLowerCase() === low && !s.seenAt).length
  return asks + parcels + sparks
}

interface State {
  me: Me | null
  denied: string | null
  /** A hub was here before and does not answer now: wait for it, never show a pretend one. */
  away: boolean
  gate: 'setup' | 'login' | null
  /** the Google email Cloudflare Access signed this browser in with, when Miracle sits behind Access */
  access: { email: string; linked: boolean } | null
  /** first-run setup asks for the one-time code the hub printed in its log */
  setupCode: boolean
  /** whether Talent, a separate app, is part of this hub: null until asked */
  talent: boolean | null
  enter: () => void
  live: boolean
  feed: ScrollEvent[]
  altar: AltarView | null
  hearth: HearthView | null
  choir: ChoirState | null
  /** what the hub does while nobody is here; null on a hub that has no Vigil */
  vigil: VigilView | null
  projects: Project[]
  errands: Errand[]
  convs: ConvSummary[]
  notes: NoteSummary[]
  plugins: PluginInfo[]
  tools: ToolInfo[]
  toasts: Toast[]
  palette: boolean
  /** the ring of rooms that g opens */
  compass: boolean
  /** bumps when a scroll event of that family arrives; views key their own fetches on it */
  tick: Record<string, number>
  set: (p: Partial<State>) => void
  toast: (text: string, kind?: Toast['kind'], act?: Toast['act']) => void
  refresh: (...what: Slice[]) => void
}
type Slice = 'altar' | 'hearth' | 'choir' | 'projects' | 'errands' | 'convs' | 'notes' | 'plugins' | 'tools' | 'feed' | 'vigil'

let toastId = 0
export const useHub = create<State>((set, get) => ({
  me: null, denied: null, away: false, gate: null, access: null, setupCode: false, talent: null, enter: () => enter(), live: false, feed: [], altar: null, hearth: null, choir: null, vigil: null, projects: [], errands: [], convs: [], notes: [], plugins: [], tools: [],
  toasts: [], palette: false, compass: false, tick: {},
  set,
  toast(text, kind = 'info', act) {
    const id = ++toastId
    set({ toasts: [...get().toasts, { id, text, kind, act }] })
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' || act ? 6000 : 3200)
  },
  refresh(...what) { for (const w of what) schedule(w) },
}))

const loaders: Record<Slice, () => Promise<Partial<State>>> = {
  altar: async () => ({ altar: await api.altar() }),
  hearth: async () => ({ hearth: await api.hearth() }),
  choir: async () => ({ choir: await api.choir() }),
  projects: async () => ({ projects: await api.projects() }),
  errands: async () => ({ errands: await api.errands() }),
  convs: async () => ({ convs: await api.convs() }),
  notes: async () => ({ notes: await api.notes() }),
  plugins: async () => ({ plugins: await api.plugins() }),
  tools: async () => ({ tools: await api.tools() }),
  feed: async () => ({ feed: await api.scroll({ limit: 120 }) }),
  vigil: async () => ({ vigil: await api.vigil() }),
}
// Coalesce bursts: many scroll events in one frame cause one fetch per slice.
const pending = new Map<Slice, number>()
const latest = new Map<Slice, number>()
function schedule(s: Slice) {
  if ((s === 'vigil' || s === 'plugins') && useHub.getState().me && !isHubOwner(useHub.getState().me)) return
  if (pending.has(s)) return
  pending.set(s, window.setTimeout(async () => {
    pending.delete(s)
    const mine = (latest.get(s) ?? 0) + 1
    latest.set(s, mine)
    try { const part = await loaders[s](); if (latest.get(s) === mine) useHub.setState(part) } catch (e) {
      // A slice whose module is not installed stays empty. A session that ended sends you back to the door.
      if ((e as { status?: number }).status === 401 && useHub.getState().me && !transport.demo) location.reload()
      else if (!(e as { status?: number }).status) void backToDoor()
    }
  }, 40))
}

const FAMILIES: [string, Slice[]][] = [
  ['petition.', ['altar']], ['hearth.', ['hearth', 'altar']], ['user.', ['hearth']],
  ['errand.', ['altar', 'errands', 'projects']], ['conv.', ['convs']], ['note.', ['notes', 'hearth']],
  ['plan.', ['projects']], ['file.', ['projects']], ['part.', ['projects']], ['todo.', ['projects']], ['ledger.', ['projects', 'altar']], ['project.', ['projects', 'convs']], ['plugin.', ['plugins', 'tools', 'altar']],
  ['choir.', ['choir']], ['models.', ['choir']], ['seraph.', ['choir']], ['artifact.', ['altar', 'hearth']], ['gather.', ['notes']], ['decision.', ['projects']], ['vigil.', ['vigil']],
  ['talent.', ['vigil', 'altar', 'projects']], ['circuit.', ['projects', 'altar']],
  ['goal.', ['projects']], ['history.', ['projects']],
  ['hub.', ['altar', 'choir', 'plugins']],
]
export function onScroll(e: ScrollEvent) {
  const s = useHub.getState()
  const family = e.type.split('.')[0]
  const nextTick: Record<string, number> = { ...s.tick, [family]: (s.tick[family] ?? 0) + 1 }
  if (family === 'hub') nextTick.service = (s.tick.service ?? 0) + 1
  useHub.setState({ feed: [e, ...s.feed].slice(0, 300), tick: nextTick })
  for (const [prefix, slices] of FAMILIES) if (e.type.startsWith(prefix)) slices.forEach(schedule)
  // An office that finds nothing to do ends without a line on the Scroll, so look again shortly after one begins.
  if (e.type === 'vigil.office.began') setTimeout(() => schedule('vigil'), 6000)
  herald(e) // the room answers: the emblem of whatever just changed flares
}

/** Through Cloudflare a sign-in page of its own stands in front of Miracle. When that sign-in ends, every request is
 *  redirected to it, which a script sees only as a dead network. Loading the page again follows the redirect, and
 *  Google usually lets you straight through. Returns true when it has taken the page there. */
const DOOR = 'miracle.door'
let doorAsked = 0
async function backToDoor(): Promise<boolean> {
  if (transport.demo || !navigator.onLine || Date.now() - doorAsked < 10_000) return false
  doorAsked = Date.now()
  try { if ((await fetch('/api/auth/state', { redirect: 'manual', cache: 'no-store' })).type !== 'opaqueredirect') return false } catch { return false }
  try {
    // Once a minute at most, so a door that will not open cannot keep the page reloading.
    if (Date.now() - Number(sessionStorage.getItem(DOOR) ?? 0) < 60_000) return false
    // Someone in the middle of writing decides for themselves when to leave the page.
    const at = document.activeElement
    if (useHub.getState().me && at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA)$/.test(at.tagName))) {
      doorAsked = Date.now() + 50_000
      useHub.getState().toast('Your sign-in ended. Copy anything you have not saved, then sign in again.', 'error', { label: 'Sign in', run: () => location.reload() })
      return false
    }
    sessionStorage.setItem(DOOR, String(Date.now()))
  } catch { return false }
  location.reload()
  return true
}

const KNOWN = 'miracle.hub.known'
let waiting = false
function waitForHub() {
  if (waiting) return
  waiting = true
  const again = () => { waiting = false; removeEventListener('online', again); clearTimeout(t); void boot() }
  const t = setTimeout(again, 3000)
  addEventListener('online', again)
}

export async function boot() {
  let state
  try { state = await api.authState() } catch (firstErr) {
    // A real hub that refuses you is not a reason to show a pretend one.
    const st = (firstErr as { status?: number }).status
    if (st === 401 || st === 403) { useHub.setState({ denied: errText(firstErr) }); return }
    // Retry once after 700 ms so a 1-second server restart never traps the tab in fake demo mode!
    await new Promise((r) => setTimeout(r, 700))
    try {
      state = await api.authState()
    } catch (e) {
      if ((e as { status?: number }).status === 401 || (e as { status?: number }).status === 403) { useHub.setState({ denied: errText(e) }); return }
      if (await backToDoor()) return
      // This browser has spoken to a real hub from this address before, so the hub is only out of reach
      // (no signal, or it is restarting). Say so and keep trying: invented notes here would be a lie.
      if (localStorage.getItem(KNOWN)) { useHub.setState({ away: true }); waitForHub(); return }
      // No hub behind this page: run the whole thing in the browser so the app can still be explored.
      const { installDemo } = await import('./demo')
      installDemo()
      state = await api.authState()
    }
  }
  if (!transport.demo) try { localStorage.setItem(KNOWN, '1') } catch { /* private window */ }
  hubLook(state.look)
  useHub.setState({ access: state.access ?? null, away: false, setupCode: Boolean((state as { setupCode?: boolean }).setupCode) })
  if (!state.me) { useHub.setState({ gate: state.setup ? 'setup' : 'login' }); return }
  useHub.setState({ me: state.me })
  enter()
}
let entered = false
function enter() {
  if (entered) return
  entered = true
  const owner = isHubOwner(useHub.getState().me)
  useHub.getState().refresh('altar', 'hearth', 'choir', 'projects', 'errands', 'convs', 'notes', 'tools', 'feed', ...(owner ? ['plugins', 'vigil'] as const : []))
  // Talent is optional: a hub without it answers 404 on its routes, and its panels stay off the page.
  api.talent().then(() => useHub.setState({ talent: true })).catch((e) => useHub.setState({ talent: (e as { status?: number }).status !== 404 }))
  connect()
  let beat = 0
  setInterval(() => {
    schedule('choir')
    if (document.visibilityState === 'visible') {
      schedule('altar')
      if (++beat % 4 === 0) { schedule('hearth'); if (isHubOwner(useHub.getState().me)) schedule('vigil') }
    }
  }, 15000)
}

function connect() {
  if (transport.demo) { useHub.setState({ live: true }); return }
  const es = new EventSource('/api/scroll/stream')
  let connectedOnce = false
  es.addEventListener('hello', () => {
    const s = useHub.getState()
    const was = s.live
    const nextTick: Record<string, number> = { ...s.tick }
    if (connectedOnce && !was) {
      for (const k of ['conv', 'artifact', 'errand', 'note', 'plan', 'petition', 'vigil', 'hearth', 'hours', 'library', 'todo', 'resource', 'code', 'project', 'hub', 'service', 'goal', 'history']) {
        nextTick[k] = (nextTick[k] ?? 0) + 1
      }
    }
    connectedOnce = true
    useHub.setState({ live: true, tick: nextTick })
    if (!was) useHub.getState().refresh('altar', 'hearth', 'errands', 'convs', 'projects', 'notes', 'feed', ...(isHubOwner(s.me) ? ['vigil'] as const : []))
  })
  es.addEventListener('scroll', (m) => onScroll(JSON.parse((m as MessageEvent).data)))
  es.onerror = () => { useHub.setState({ live: false }); void backToDoor() } // EventSource reconnects by itself with Last-Event-ID
}

/** The Vigil's state in one word: at work, off, resting, keeping watch, or waiting for quiet. */
export const vigilMood = (v: VigilView | null) => !v ? 'none' : v.status.running ? 'work' : !v.status.enabled ? 'off' : v.status.pausedUntil ? 'rest' : v.status.idle ? 'ready' : 'wait'

export const ago = (iso?: string): string => {
  if (!iso) return ''
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 50) return 'now'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  if (s < 86400 * 14) return `${Math.round(s / 86400)}d`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
export const since = (iso?: string) => { const a = ago(iso); return a === 'now' ? 'just now' : a.includes(' ') ? `on ${a}` : `${a} ago` }
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** Run an action; failures become a toast instead of an unhandled rejection. */
export async function attempt<R>(fn: () => Promise<R>, ok?: string): Promise<R | undefined> {
  try { const r = await fn(); if (ok) useHub.getState().toast(ok); return r } catch (e) { cast({ verb: 'refuse' }); useHub.getState().toast(errText(e), 'error'); return undefined }
}

/** What answers when the Choir is asked, in a few words: the engine a Seraph runs, or the first source's name. */
export const choirSays = (c: ChoirState) => {
  if (c.provider === 'none') return 'no model source yet'
  if (c.provider === 'seraph') return `Seraph${c.localStatus?.engine ? ` · ${c.localStatus.engine}` : ''}`
  return c.sources?.find((s) => s.id === c.provider)?.label ?? c.provider
}
