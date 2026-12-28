// How the plain look shows that something happened. Where Miracle's own face traces a sigil and sends an ember,
// the plain look hands over a ticket: a small labelled slip leaves the control you pressed, travels to the place
// the work now lives, and that place takes it with a bump. Same rules as the Aether: under about 600 ms, never
// blocks input, and the request has already left. Drawn with plain DOM and the Web Animations API.
import type { Spell, Tone, Verb } from './aether'
import { plainly } from './plain'

type P = { x: number; y: number }
const ARROW = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"/></svg>'
const CHECK = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>'

function slip(kind: string, icon: string, label?: string) {
  const el = document.createElement('div')
  el.className = 'ticket ' + kind + (label ? '' : ' dot')
  el.setAttribute('data-own', '')
  if (label) { el.innerHTML = icon; const s = document.createElement('span'); s.textContent = plainly(label.length > 34 ? label.slice(0, 33) + '…' : label); el.append(s) }
  document.body.append(el)
  return el
}
const centred = (el: HTMLElement, p: P, scale = 1) => `translate(${p.x - el.offsetWidth / 2}px, ${p.y - el.offsetHeight / 2}px) scale(${scale})`

/** A ring that opens where something landed or began. */
export function ping(p: P, kind = '', delay = 0) {
  const el = document.createElement('div')
  el.className = 'ping ' + kind
  document.body.append(el)
  const at = `translate(${p.x}px, ${p.y}px)`
  el.animate([{ transform: `${at} scale(.3)`, opacity: 0.9 }, { transform: `${at} scale(1.9)`, opacity: 0 }], { duration: 420, delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }).onfinish = () => el.remove()
}

/** A slip that appears at `a`, and if there is somewhere to go, travels there on a shallow arc and is taken in. */
function carry(el: HTMLElement, a: P, b: P | null, ms: number, land: () => void) {
  if (!b) {
    el.animate([{ transform: centred(el, a, 0.6), opacity: 0 }, { transform: centred(el, { x: a.x, y: a.y - 26 }), opacity: 1, offset: 0.25 }, { transform: centred(el, { x: a.x, y: a.y - 34 }), opacity: 1, offset: 0.7 }, { transform: centred(el, { x: a.x, y: a.y - 46 }, 0.96), opacity: 0 }], { duration: 700, easing: 'ease-out', fill: 'both' }).onfinish = () => el.remove()
    land()
    return
  }
  const lift = Math.min(70, 18 + Math.hypot(b.x - a.x, b.y - a.y) * 0.12)
  const mid = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - lift + Math.abs(a.y - b.y) / 2 }
  el.animate([
    { transform: centred(el, a, 0.6), opacity: 0 },
    { transform: centred(el, { x: a.x, y: a.y - 14 }), opacity: 1, offset: 0.16 },
    { transform: centred(el, mid, 0.94), opacity: 1, offset: 0.6 },
    { transform: centred(el, b, 0.3), opacity: 0.2 },
  ], { duration: ms, easing: 'cubic-bezier(.45,.05,.3,1)', fill: 'both' }).onfinish = () => { el.remove(); land() }
}

/** A plain dot handed from one place to the next: how the tour shows work moving. */
export function hop(a: P, b: P, then: () => void) { carry(slip('', ARROW), a, b, 480, () => { ping(b); then() }) }

function mark(el: Element | null, cls: string, ms: number) {
  if (!el) return
  el.classList.remove(cls); void el.getBoundingClientRect(); el.classList.add(cls)
  window.setTimeout(() => el.classList.remove(cls), ms)
}

/** The plain look's answer to `cast`. `strike` makes the destination bump; `say` plays the sound. */
export function dispatch(s: Spell, verb: Verb, fromEl: Element | null, a: P | null, b: P | null, strike: (tone: Tone) => void, say: (v: 'cast' | 'arrive' | 'seal' | 'summon' | 'banish' | 'reveal' | 'turn') => void) {
  const land = (tone: Tone, kind = '') => () => { if (b) ping(b, kind); strike(tone); s.then?.() }
  if (verb === 'send') {
    say('cast')
    if (a) carry(slip('', ARROW, s.sigil), a, b, b ? Math.min(560, 300 + Math.hypot(b.x - a.x, b.y - a.y) * 0.22) : 0, () => { if (b) say('arrive'); land('ember')() })
    else land('ember')()
    if (fromEl && s.sigil) mark(fromEl, 'handed', 900)
  } else if (verb === 'seal') {
    say('seal')
    if (a) { ping(a, 'ok'); carry(slip('ok', CHECK, s.sigil ?? 'Done'), a, b, 520, land('gilt', 'ok')) } else land('gilt', 'ok')()
  } else if (verb === 'summon') {
    say('summon')
    const p = b ?? a
    if (p) { ping(p, 'soft'); ping(p, '', 110) }
    if (s.to) window.setTimeout(() => strike('bone'), 200)
    s.then?.()
  } else if (verb === 'banish') {
    say('banish')
    mark(fromEl, 'leaving-plain', 320)
    if (a && b) carry(slip('quiet', ARROW), a, b, 420, land('ember')); else s.then?.()
  } else if (verb === 'reveal') {
    say('reveal')
    const p = a ?? b
    if (p) ping(p, 'soft')
    s.then?.()
  } else {
    say('turn')
    if (fromEl) strike('bone')
    s.then?.()
  }
}
