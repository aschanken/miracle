import '@fontsource/cormorant-unicase/500.css'
import '@fontsource/cormorant-unicase/700.css'
import '@fontsource/spectral/400.css'
import '@fontsource/spectral/400-italic.css'
import '@fontsource/spectral/600.css'
import '@fontsource/spectral-sc/500.css'
import '@fontsource/spectral-sc/600.css'
import '@fontsource-variable/instrument-sans/wght.css'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import './codex.css'
import './plain.css'
import './mobile.css'
import { plain } from './skin'
import { speakPlainly } from './plain'
import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { api, transport } from './api'
import { go, usePath } from './router'
import { GlossLayer } from './gloss'
import { Initiation } from './initiation'
import { ASKED, firstRunWaiting, useFirstRun } from './firstrun'
import { usePrefs } from './prefs'
import { MOD } from './lexicon'
import { Compass, Palette, Rail, ScrollDrawer, Toasts, useKeys } from './shell'
import { TabBar } from './mobile'
import { paintChrome, settle, usePhone } from './phone'
import { Icon } from './sigils'
import { armSigns, Signs } from './signing'
import { wakeRoom } from './room'
import { boot, isHubOwner, useHub } from './store'
import { Altar } from './views/Altar'
import { Vigil } from './views/Vigil'

// The Altar is home and comes with the first load. Every other room is fetched when it is first entered,
// and all of them are fetched quietly once the page has settled, so walking between rooms never waits.
const ROOMS = {
  hearth: () => import('./views/Hearth'), hours: () => import('./views/Hours'),
  voice: () => import('./views/Voice'), orison: () => import('./views/Orison'), labors: () => import('./views/Ladder'), errands: () => import('./views/Errands'),
  rest: () => import('./views/Rest'), library: () => import('./views/Library'), settings: () => import('./views/Settings'), lexicon: () => import('./views/Lexicon'), gate: () => import('./views/Gate'),
}
const room = <M, K extends keyof M>(load: () => Promise<M>, name: K) => lazy(() => load().then((m) => ({ default: m[name] as React.ComponentType<any> })))
const Gate = room(ROOMS.gate, 'Gate'), Account = room(ROOMS.gate, 'Account')
// Home for someone who is here for their notes, on a phone.
const FirstRun = lazy(() => import('./views/FirstRun'))
// The demo hub shows the first-run walk when asked to: ?firstrun=1
const FIRSTRUN_ASKED = ASKED.has('firstrun')
const PhoneHome = lazy(() => import('./views/orison/Home').then((m) => ({ default: m.PhoneHome })))
const VIEWS: Record<string, React.ComponentType> = {
  altar: Altar, hearth: room(ROOMS.hearth, 'Hearth'), hours: room(ROOMS.hours, 'Hours'), vigil: Vigil, voice: room(ROOMS.voice, 'Voice'), orison: room(ROOMS.orison, 'Orison'), labors: room(ROOMS.labors, 'Ladder'), errands: room(ROOMS.errands, 'Errands'),
  library: room(ROOMS.library, 'Library'), epiphany: room(ROOMS.rest, 'Epiphany'), plugins: room(ROOMS.rest, 'Plugins'), settings: room(ROOMS.settings, 'Settings'), lexicon: room(ROOMS.lexicon, 'Lexicon'),
}
/** A room that fails to draw says so and stays a room: the rail, the lintel and every other room keep working. */
class Ward extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="page"><div className="empty">
        <h3>This room could not be drawn.</h3>
        <p>Nothing was lost; the fault is in the page, not in your hub. The other rooms still open.</p>
        <code data-own>{String(this.state.error.message || this.state.error).slice(0, 300)}</code>
        <div className="acts"><button className="primary" onClick={() => location.reload()}>Draw it again</button><button onClick={() => { this.setState({ error: null }); go('/lexicon') }}>Open the Lexicon</button></div>
      </div></div>
    )
  }
}
const WAKING = <div className="waking"><svg viewBox="-12 -16 24 32" width="40" height="54"><path d="M0,-14V14M-8,-6H8M-5,8H5" /></svg></div>

function App() {
  const [first = 'altar'] = usePath()
  // The list of projects was once at /ladder: old addresses, bookmarks and links in notes still arrive.
  const area = first === 'ladder' ? 'labors' : first
  useEffect(() => { if (first === 'ladder') go('/labors' + location.pathname.slice('/ladder'.length) + location.search + location.hash, true) }, [first])
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const denied = useHub((s) => s.denied)
  const away = useHub((s) => s.away)
  const gate = useHub((s) => s.gate)
  const [account, setAccount] = useState(false)
  const [scrollOpen, setScrollOpen] = useState(false)
  useKeys(useCallback(() => setScrollOpen((o) => !o), []))
  const phone = usePhone()
  // The first-run walk: after the first owner is made, and whenever an owner arrives at a hub with no model source yet.
  // Once it has been finished, skipped or closed it only opens again from Settings.
  const walking = useFirstRun((s) => s.open)
  const walked = useFirstRun((s) => s.seen)
  const noSource = useHub((s) => s.choir?.sources !== undefined && s.choir.sources.length === 0)
  const touring = usePrefs((s) => s.touring)
  useEffect(() => {
    if (!me || !owner || walking) return
    if (firstRunWaiting() || (transport.demo ? FIRSTRUN_ASKED && !walked : noSource && !walked)) useFirstRun.getState().begin()
  }, [me, owner, noSource, walked, walking])
  const View = area === 'altar' && phone && me && me.actor.role !== 'owner' ? PhoneHome : VIEWS[area]
  // Someone who is not the hub's owner comes here for their notes: a phone opens on them the first time.
  useEffect(() => { if (phone && me && me.actor.role !== 'owner' && location.pathname === '/') go('/orison', true) }, [phone, me])
  // Each room opens at its top, not wherever the last one was left.
  useEffect(() => { document.querySelector('main.view')?.scrollTo(0, 0) }, [area])
  if (away && !me) return <div className="waking away"><div className="empty"><svg viewBox="-12 -16 24 32" width="40" height="54"><path d="M0,-14V14M-8,-6H8M-5,8H5" /></svg><h3>Can’t reach Miracle</h3><p>Check your connection. This page keeps trying and opens by itself when Miracle answers.</p><button className="ghost" onClick={() => location.reload()}>Try now</button></div></div>
  if (denied) return <div className="waking"><div className="empty"><svg viewBox="-12 -16 24 32" width="40" height="54"><path d="M0,-14V14M-8,-6H8M-5,8H5" /></svg><h3>{denied}</h3><p>Miracle answers only over your tailnet, to you.</p></div></div>
  if (gate) return <Suspense fallback={WAKING}><Gate setup={gate === 'setup'} /></Suspense>
  if (!View || (me && !owner && (area === 'plugins' || area === 'vigil'))) { queueMicrotask(() => go('/altar', true)); return null }
  return (
    <div className={`shell ${phone ? 'phone' : ''}`}>
      {phone ? <TabBar onScroll={() => setScrollOpen(true)} onAccount={() => setAccount(true)} /> : <Rail />}
      <main className={`view view-${area}`}>
        {me ? <Ward key={area}><Suspense fallback={WAKING}><View /></Suspense></Ward> : WAKING}
      </main>
      {/* The lintel: the things that are always there get a strip of their own, so they never sit on top of a page. */}
      {!phone && <header className="lintel">
        {transport.demo && <span className="demo-flag" title="No hub is behind this page. Everything here is invented and lives in this tab.">a vision, not the hub</span>}
        <div className="spacer" />
        <div className="corner">
        <button className="invoke" data-aether="invoke" onClick={() => useHub.setState({ palette: true })} title={`The invocation: say what you want (${MOD} K)`}><Icon name="search" size={14} /><span>Invoke</span><kbd>{MOD} K</kbd></button>
        {me && <button className="ghost icon-btn sign-hand" data-sign-hand onClick={armSigns} title="Trace a sign to cast it. Hold D and move the pointer, or press this and draw." aria-label="Trace a sign"><Icon name="sign" size={16} /></button>}
        {me && !transport.demo && <button className="ghost icon-btn" onClick={() => setAccount(true)} title={`${me.actor.name ?? me.actor.id}: your account`} aria-label="Your account"><Icon name="key" size={16} /></button>}
        {me && owner && <button className="ghost icon-btn vigil-corner" onClick={() => go('/vigil')} title="The Vigil: what the hub does while you are away" aria-label="The Vigil"><Icon name="vigil" size={16} /></button>}
        {me && owner && <button className="ghost icon-btn" onClick={() => go('/settings/service')} title="System controls: start, stop, reset and update Miracle" aria-label="System controls"><Icon name="standby" size={16} /></button>}
        {me && <button className="ghost icon-btn" onClick={() => go('/settings')} title="Settings" aria-label="Settings"><Icon name="settings" size={16} /></button>}
        <button className="ghost icon-btn" data-aether="scroll" onClick={() => setScrollOpen((o) => !o)} title="The Scroll: everything that has happened (s)" aria-label="The Scroll" aria-expanded={scrollOpen}><Icon name="scroll" size={17} /></button>
        </div>
      </header>}
      <ScrollDrawer open={scrollOpen} onClose={() => setScrollOpen(false)} />
      {account && <Suspense fallback={null}><Account onClose={() => setAccount(false)} /></Suspense>}
      <Palette />
      <Compass />
      <GlossLayer />
      {walking && me && owner && !touring && <Suspense fallback={null}><FirstRun /></Suspense>}
      <Initiation />
      <Signs />
      <Toasts />
    </div>
  )
}

// Tell the hub a person is here, at most once a minute, so the Vigil knows when to put its work down.
let lastHere = 0
const here = () => { if (Date.now() - lastHere < 60_000 || !useHub.getState().me || transport.demo) return; lastHere = Date.now(); void api.here().catch(() => {}) }
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, here, { passive: true, capture: true })

if (plain) speakPlainly()
paintChrome()
settle()
createRoot(document.getElementById('root')!).render(<App />)
wakeRoom()
void boot().then(() => {
  const warm = () => { for (const load of Object.values(ROOMS)) void load().catch(() => {}) }
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 1500)
})
