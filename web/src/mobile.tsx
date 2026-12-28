// The phone's own shell. On a narrow window the rail and the lintel step aside for a bar of five things a thumb can
// reach (home, notes, a new note, chat, everything else) and for sheets that rise from the bottom of the screen.
// The rooms themselves are the same rooms; only how you move between them changes.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AREAS } from './shell'
import { usePrefs } from './prefs'
import { go, usePath } from './router'
import { Icon } from './sigils'
import { plain, setShade, setSkin, shade, type Shade } from './skin'
import { paintChrome, tick } from './phone'
import { hearthWaitingCount, useHub, vigilMood } from './store'

// ── sheets and the phone's back button ──────────────────────────────────────
// A sheet that is open owns one step of history, so the back button (or the back swipe) closes it the way it would
// in any app, instead of leaving the page behind it.
const open: (() => void)[] = []
let skip = 0
// A sheet that closes as another opens (the menu giving way to what was picked from it) hands its step over.
let spare = false, spareT = 0
window.addEventListener('popstate', () => { if (skip) { skip--; return } open.pop()?.() })
function mark(onBack: () => void) {
  if (spare) { spare = false; clearTimeout(spareT) } else history.pushState({ ...(history.state ?? {}), sheet: true }, '')
  open.push(onBack)
}
function unmark(onBack: () => void) {
  const i = open.indexOf(onBack); if (i < 0) return
  open.splice(i, 1); spare = true
  spareT = window.setTimeout(() => { if (!spare) return; spare = false; if (history.state?.sheet) { skip++; history.back() } }, 0)
}
/** Go somewhere from inside a sheet: the sheet's step of history becomes the new page, so back still means back. */
export function leaveTo(path: string) { open.pop(); go(path, true) }

export function Sheet({ title, onClose, children, className = '', tall }: { title?: ReactNode; onClose: () => void; children: ReactNode; className?: string; /** takes most of the screen and scrolls inside */ tall?: boolean }) {
  const el = useRef<HTMLDivElement>(null)
  const close = useRef(onClose); close.current = onClose
  useEffect(() => {
    const onBack = () => close.current()
    mark(onBack)
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current() }
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('keydown', esc); unmark(onBack) }
  }, [])
  // Pull it down by its handle to put it away.
  const drag = useRef<{ y: number; t: number } | null>(null)
  const down = (e: React.PointerEvent) => { drag.current = { y: e.clientY, t: performance.now() }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
  const move = (e: React.PointerEvent) => { if (!drag.current || !el.current) return; const d = Math.max(0, e.clientY - drag.current.y); el.current.style.transition = 'none'; el.current.style.transform = `translateY(${d}px)` }
  const up = (e: React.PointerEvent) => {
    if (!drag.current || !el.current) return
    const d = e.clientY - drag.current.y, fast = d / Math.max(1, performance.now() - drag.current.t) > 0.6
    drag.current = null
    el.current.style.transition = ''
    if (d > 90 || (fast && d > 24)) { el.current.style.transform = 'translateY(105%)'; setTimeout(() => close.current(), 140) } else el.current.style.transform = ''
  }
  // Drawn on the body, above every room and the bar, whatever the room it was opened from is doing.
  return createPortal(
    <div className="sheet-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={el} className={`sheet ${tall ? 'tall' : ''} ${className}`} role="dialog" aria-modal="true">
        <div className="sheet-grip" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}><i />{title && <h2>{title}</h2>}</div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/** A row of a sheet: an icon, what it does, and optionally what state it is in. */
export function SheetRow({ icon, children, hint, on, danger, onClick, disabled }: { icon: string; children: ReactNode; hint?: ReactNode; on?: boolean; danger?: boolean; onClick: () => void; disabled?: boolean }) {
  return <button className={`sheet-row ${on ? 'on' : ''} ${danger ? 'danger' : ''}`} disabled={disabled} onClick={onClick}><Icon name={icon} size={20} /><span>{children}</span>{hint && <small>{hint}</small>}</button>
}

// ── the bar ─────────────────────────────────────────────────────────────────
const TABS = ['altar', 'orison', 'voice'] as const
const NEW_NOTE = '/orison/~new'

export function TabBar({ onScroll, onAccount }: { onScroll: () => void; onAccount: () => void }) {
  const [area = 'altar', sub] = usePath()
  const altar = useHub((s) => s.altar)
  const convs = useHub((s) => s.convs)
  const errands = useHub((s) => s.errands)
  const vigil = useHub((s) => s.vigil)
  const together = useHub((s) => hearthWaitingCount(s.hearth, s.me?.user?.username ?? s.me?.actor.id))
  const [more, setMore] = useState(false)
  const counts: Record<string, number> = {
    altar: (altar?.petitions.length ?? 0) + (altar?.reviews.length ?? 0) + together,
    voice: convs.reduce((n, c) => n + c.unread, 0),
  }
  const elsewhere = errands.filter((e) => e.state === 'working').length + (vigil?.findings.length ?? 0)
  const inMore = !TABS.includes(area as typeof TABS[number])
  const bar = useRef<HTMLElement>(null)
  // The mark under the tab you are on slides to the next one.
  useLayoutEffect(() => {
    const el = bar.current, on = el?.querySelector<HTMLElement>('.tab.on'), ink = el?.querySelector<HTMLElement>('.tab-ink')
    if (!el || !ink) return
    if (!on) { ink.style.opacity = '0'; return }
    ink.style.opacity = '1'; ink.style.transform = `translateX(${on.offsetLeft + on.offsetWidth / 2}px)`
  }, [area, more])
  const tab = (id: string) => {
    const a = AREAS.find((x) => x.id === id)!
    const on = area === id && !more
    return (
      <a key={id} className={`tab ${on ? 'on' : ''}`} href={'/' + id} data-aether={`rail:${id}`} aria-current={on ? 'page' : undefined} aria-label={`${a.label}: ${a.plain}`}
        onClick={(e) => {
          e.preventDefault(); tick()
          // Pressing the tab you are on takes you back to its front and to the top.
          if (area === id && !sub) document.querySelector('main.view')?.scrollTo({ top: 0, behavior: 'smooth' }), document.querySelector('.orison .list-pane, .phone-scroll')?.scrollTo({ top: 0, behavior: 'smooth' })
          else go('/' + id)
        }}>
        <Icon name={id} size={23} /><span className="tab-name">{a.label}</span>
        {counts[id] ? <b className={id === 'altar' ? 'count red' : 'count'}>{counts[id]}</b> : null}
      </a>
    )
  }
  return (
    <>
      <nav ref={bar} className="tabbar" aria-label="Miracle">
        <i className="tab-ink" aria-hidden />
        {tab('altar')}
        {tab('orison')}
        <button className="tab tab-new" aria-label="New note" title="New note" data-aether="summon" onClick={() => { tick(12); if (location.pathname !== NEW_NOTE) go(NEW_NOTE) }}><span><Icon name="plus" size={24} /></span></button>
        {tab('voice')}
        <button className={`tab ${more || inMore ? 'on' : ''}`} aria-expanded={more} aria-label="More: everything else" onClick={() => { tick(); setMore(true) }}>
          <Icon name="more" size={23} /><span className="tab-name" data-own>More</span>
          {elsewhere ? <b className="count">{elsewhere}</b> : null}
        </button>
      </nav>
      {more && <More area={area} onClose={() => setMore(false)} onScroll={onScroll} onAccount={onAccount} />}
    </>
  )
}

const ELSE = ['hours', 'hearth', 'labors', 'errands', 'library', 'epiphany', 'plugins'] as const

function More({ area, onClose, onScroll, onAccount }: { area: string; onClose: () => void; onScroll: () => void; onAccount: () => void }) {
  const me = useHub((s) => s.me)
  const errands = useHub((s) => s.errands)
  const vigil = useHub((s) => s.vigil)
  const live = useHub((s) => s.live)
  const sound = usePrefs((s) => s.sound)
  const [look, setLook] = useState<Shade>(shade())
  const together = useHub((s) => hearthWaitingCount(s.hearth, s.me?.user?.username ?? s.me?.actor.id))
  const working = errands.filter((e) => e.state === 'working').length
  const left = vigil?.findings.length ?? 0
  const to = (path: string) => { tick(); leaveTo(path); onClose() }
  const then = (f: () => void) => { onClose(); setTimeout(f, 180) }
  const tile = (id: string, icon: string, name: string, what: string, path: string, n = 0) => (
    <a key={id} className={`tile ${area === id ? 'on' : ''}`} href={path} onClick={(e) => { e.preventDefault(); to(path) }}>
      <Icon name={icon} size={24} /><b>{name}</b><small>{what}</small>{n ? <em className="count">{n}</em> : null}
    </a>
  )
  return (
    <Sheet onClose={onClose} className="more-sheet" tall>
      <button className="more-search" onClick={() => then(() => useHub.setState({ palette: true }))}><Icon name="search" size={18} /><span>Search everything, or say what you want</span></button>
      <div className="tiles">
        {ELSE.map((id) => { const a = AREAS.find((x) => x.id === id)!; return tile(id, id, a.label, a.plain, '/' + id, id === 'errands' ? working : id === 'hearth' ? together : 0) })}
        {vigil && tile('vigil', 'vigil', 'Vigil', vigilMood(vigil) === 'work' ? 'At work now' : 'Away', '/vigil', left)}
        {tile('lexicon', 'lexicon', 'Lexicon', 'Help', '/lexicon')}
        {tile('settings', 'settings', 'Settings', 'Controls', '/settings')}
      </div>
      <div className="more-rows">
        <SheetRow icon="scroll" onClick={() => then(onScroll)} hint={live ? 'live' : 'reconnecting'}>The Scroll</SheetRow>
        <SheetRow icon={sound ? 'bell' : 'mute'} on={sound} onClick={() => usePrefs.getState().setSound(!sound)} hint={sound ? 'on' : 'off'}>Sounds</SheetRow>
        {plain && (
          <div className="sheet-row seg-row"><Icon name={look === 'dark' ? 'moon' : 'sun'} size={20} /><span data-own>Appearance</span>
            <span className="seg" role="radiogroup" aria-label="Light or dark">
              {(['auto', 'light', 'dark'] as Shade[]).map((s) => <button key={s} role="radio" aria-checked={look === s} className={look === s ? 'on' : ''} data-own onClick={() => { setShade(s); setLook(s); requestAnimationFrame(paintChrome) }}>{s === 'auto' ? 'Auto' : s === 'light' ? 'Light' : 'Dark'}</button>)}
            </span>
          </div>
        )}
        <SheetRow icon="eye" onClick={() => setSkin(plain ? 'rite' : 'plain')} hint={plain ? 'plain' : 'Miracle’s own'}><span data-own>{plain ? 'Switch to Miracle’s own look' : 'Switch to the plain look'}</span></SheetRow>
        {me && <SheetRow icon="key" onClick={() => then(onAccount)} hint={<span data-own>{me.actor.name ?? me.actor.id}</span>}><span data-own>Your account</span></SheetRow>}
      </div>
    </Sheet>
  )
}
