// What a phone needs that a desk does not: knowing it is a phone, knowing when the keyboard is up, which way a
// move between screens goes (so the page can slide the right way), and where the app was when it was last put down.
// Everything here is inert on a wide window.
import { useSyncExternalStore } from 'react'

const root = document.documentElement
const narrow = matchMedia('(max-width: 860px)')
const listen = (f: () => void) => { narrow.addEventListener('change', f); return () => narrow.removeEventListener('change', f) }
/** True on a phone-sized window. The same line the stylesheet draws at 860px. */
export const usePhone = () => useSyncExternalStore(listen, () => narrow.matches)
export const isPhone = () => narrow.matches

/** Opened from the Home Screen rather than in a browser tab. */
export const installed = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true
root.dataset.installed = installed ? 'yes' : 'no'

// ── the keyboard ────────────────────────────────────────────────────────────
// A phone's keyboard covers the bottom of the page. Some browsers shrink the page for it and some only shrink what
// is visible; either way `--kb` is how much of the layout it hides and `data-kb` says it is up, so bars can dock
// on top of it and the tab bar can step out of the way.
const vv = window.visualViewport
let kbUp = false
const kbSubs = new Set<() => void>()
function measure() {
  if (!vv) return
  const typing = !!document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && !/^(checkbox|radio|range|file|button|submit)$/.test((document.activeElement as HTMLInputElement).type)
  const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
  // Browsers that shrink the page itself leave nothing hidden; there the keyboard is known by a field having focus
  // on a window much shorter than the screen.
  const shrunk = typing && narrow.matches && window.innerHeight < screen.height * 0.72
  const up = narrow.matches && typing && (hidden > 120 || shrunk)
  root.style.setProperty('--kb', `${hidden > 120 ? Math.round(hidden) : 0}px`)
  root.style.setProperty('--vvh', `${Math.round(vv.height)}px`)
  if (up !== kbUp) { kbUp = up; if (up) root.dataset.kb = 'up'; else delete root.dataset.kb; kbSubs.forEach((f) => f()) }
}
if (vv) {
  vv.addEventListener('resize', measure); vv.addEventListener('scroll', measure)
  window.addEventListener('focusin', () => { measure(); setTimeout(measure, 250) })
  window.addEventListener('focusout', () => setTimeout(measure, 60))
  measure()
}
export const useKeyboard = () => useSyncExternalStore((f) => { kbSubs.add(f); return () => kbSubs.delete(f) }, () => kbUp)

// ── which way a move goes ───────────────────────────────────────────────────
// Going into something slides it in from the right, coming back out slides it away, and changing rooms cross-fades.
export type Way = 'in' | 'out' | 'room'
const depth = (p: string) => p.split('?')[0].split('/').filter(Boolean)
export function wayOf(from: string, to: string): Way {
  const a = depth(from), b = depth(to)
  if ((a[0] ?? 'altar') !== (b[0] ?? 'altar')) return 'room'
  return b.length > a.length ? 'in' : b.length < a.length ? 'out' : 'room'
}
export function setWay(w: Way) { root.dataset.way = w }

// ── where it was put down ───────────────────────────────────────────────────
const LAST = 'miracle.phone.room'
const KEEP = /^\/(altar|hours|hearth|voice|orison|labors|errands|library|epiphany)(\/|$)/
/** The room to reopen: an app taken from the Home Screen opens where it was left, not at the front door. */
export function resume(): string | null {
  if (!narrow.matches || location.pathname !== '/' ) return null
  const last = localStorage.getItem(LAST)
  return last && KEEP.test(last) ? '/' + last.split('/')[1] : null
}
export function remember(path: string) { if (narrow.matches && KEEP.test(path)) localStorage.setItem(LAST, path) }

/** A short tick under the thumb where the phone allows it. Never an error where it does not. */
export function tick(ms = 8) { try { if (narrow.matches) (navigator as Navigator & { vibrate?: (p: number) => boolean }).vibrate?.(ms) } catch { /* not here */ } }

// The colour of the status bar follows the look that is worn.
export function paintChrome() {
  const bg = getComputedStyle(root).getPropertyValue('--void').trim()
  if (!bg) return
  let m = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m) }
  m.content = bg
}

// Done here, before anything reads the address: the router and the first room see the page as already resumed.
{ const r = resume(); if (r) history.replaceState(null, '', r) }

// ── what was on the page last time ──────────────────────────────────────────
// A list drawn from the last visit shows at once and is corrected a moment later by the hub's answer.
// It is kept per person on this phone and dropped at sign out.
const SEEN = 'miracle.phone.seen.'
export function stashed<T>(who: string | undefined, key: string): T | null {
  if (!who || !narrow.matches) return null
  try { const v = JSON.parse(localStorage.getItem(SEEN + key) ?? 'null'); return v && v.who === who ? (v.what as T) : null } catch { return null }
}
export function stash(who: string | undefined, key: string, what: unknown) {
  if (!who || !narrow.matches) return
  try { localStorage.setItem(SEEN + key, JSON.stringify({ who, what })) } catch { /* full or shut: the hub still answers */ }
}
export function forget() {
  try { for (const k of Object.keys(localStorage)) if (k.startsWith(SEEN) || k === LAST) localStorage.removeItem(k) } catch { /* nothing kept */ }
}

// ── the Home Screen app ─────────────────────────────────────────────────────
/** The worker keeps the app's own files on the phone, so a press on the icon paints before the network answers. */
export function settle() {
  if (!('serviceWorker' in navigator) || location.port === '5173') return // not under the dev server, whose files change under the same names
  const go = () => { navigator.serviceWorker.register('/sw.js').catch(() => {}) }
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true })
}
