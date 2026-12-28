// Which look this browser wears. "rite" is Miracle as it was made: sigils, seals and the names of the house.
// "plain" is the same hub with ordinary names and a clean face. Both draw the same components; the skin only
// changes tokens (plain.css), names (plain.ts), icons (sigils.tsx) and how an action shows it happened (aether.ts).
// Read once when the page loads, so nothing has to re-think itself mid-render: changing it reloads the page.
export type Skin = 'rite' | 'plain'
export type Shade = 'auto' | 'light' | 'dark'

// A look this browser was given by the hub is marked 'hub', so it follows the hub if the owner changes it.
// A look a person picked (here, in Settings, or with ?skin=) is theirs and nothing overrides it.
const asked = new URLSearchParams(location.search).get('skin')
if (asked === 'plain' || asked === 'rite') { localStorage.setItem('miracle.skin', asked); localStorage.setItem('miracle.skin.by', 'you') }

const kept = localStorage.getItem('miracle.skin')
/** True when this browser has a look of its own: one a person chose. */
export const chosen = (kept === 'plain' || kept === 'rite') && localStorage.getItem('miracle.skin.by') !== 'hub'
// Until the hub says its look, guess: a browser that used this hub before looks were chosen saw Miracle's own; a new one is plain.
export const skin: Skin = kept === 'plain' || kept === 'rite' ? kept : localStorage.getItem('miracle.hub.known') ? 'rite' : 'plain'
export const plain = skin === 'plain'
export const shade = (): Shade => { const s = localStorage.getItem('miracle.shade'); return s === 'light' || s === 'dark' ? s : 'auto' }

const root = document.documentElement
root.dataset.skin = skin
root.dataset.shade = shade()

export function setSkin(next: Skin) {
  localStorage.setItem('miracle.skin', next)
  localStorage.setItem('miracle.skin.by', 'you')
  if (next === skin) return
  const u = new URL(location.href); u.searchParams.delete('skin')
  location.replace(u.toString())
}
/** The hub has said which look a browser gets when nobody chose one. Wear it, unless this browser has its own. */
export function hubLook(look: Skin | undefined) {
  if (chosen) return
  const want: Skin = look === 'rite' ? 'rite' : 'plain'
  try { localStorage.setItem('miracle.skin', want); localStorage.setItem('miracle.skin.by', 'hub') } catch { return /* a private window keeps what it drew */ }
  if (want !== skin) location.replace(location.href)
}
/** Light, dark, or whatever the device prefers. Only the plain look has a light side. */
export function setShade(next: Shade) { localStorage.setItem('miracle.shade', next); root.dataset.shade = next }
