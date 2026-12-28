import { useSyncExternalStore } from 'react'
import { remember, setWay, wayOf } from './phone'

const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
// Where the page was before the last move, so a move knows whether it goes in, comes back out, or changes rooms.
let was = location.pathname
const moved = () => { setWay(wayOf(was, location.pathname)); was = location.pathname; remember(was) }
window.addEventListener('popstate', () => {
  const d = document as any
  const run = () => { moved(); emit() }
  if (d.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches && was !== location.pathname) { setWay(wayOf(was, location.pathname)); d.startViewTransition(run) } else run()
})

export function go(path: string, replace = false) {
  if (path === location.pathname + location.search + location.hash) return
  const run = () => { if (!replace) cameFrom = location.pathname; history[replace ? 'replaceState' : 'pushState'](null, '', path); moved(); emit() }
  const d = document as any
  setWay(wayOf(was, path))
  // Cross-fade between views where the browser can; never wait on it.
  if (d.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) d.startViewTransition(run)
  else run()
}
export function usePath(): string[] {
  const p = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => location.pathname)
  return p.split('/').filter(Boolean).map(decodeURIComponent)
}
/** The #fragment, for pages that point at one of their own entries. */
export function useHash(): string {
  return useSyncExternalStore((f) => { subs.add(f); window.addEventListener('hashchange', f); return () => { subs.delete(f); window.removeEventListener('hashchange', f) } }, () => location.hash.slice(1))
}
/** One ?name= value of the address, for pages that follow it while they stay open. */
export function useQuery(name: string): string | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => new URLSearchParams(location.search).get(name))
}
/** Set or drop one ?name= of this address without leaving the page: a panel that opens over it. It is a step in the
 *  history, so the back button closes what was opened. */
export function setQuery(name: string, value: string | null, replace = false) {
  const q = new URLSearchParams(location.search)
  if (value === null) q.delete(name); else q.set(name, value)
  const s = q.toString()
  history[replace ? 'replaceState' : 'pushState'](null, '', location.pathname + (s ? `?${s}` : '') + location.hash)
  emit()
}
/** Step back out to `to`. When the last move was into this page from there, the phone's own back does it, so the
 *  back button and the back gesture stay one and the same; otherwise it simply goes there. */
export function back(to: string) {
  if (cameFrom === to && history.length > 1) history.back(); else go(to, true)
}
let cameFrom = ''
/** <a> that routes in-app but still opens in a new tab on modified clicks. */
export function linkProps(to: string) {
  return {
    href: to,
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
      e.preventDefault(); go(to)
    },
  }
}
