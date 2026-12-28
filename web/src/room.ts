// The room itself answers to you: a candle that follows the hand, true sight while Shift is held,
// and threads between things that are the same thing. All of it is optional theatre; none of it
// is needed to use Miracle, and none of it runs on a phone or in quiet rites.
import { kin } from './aether'

let awake = false
export function wakeRoom() {
  if (awake) return
  awake = true

  // The candle. One composited element moved by transform: cheap in Firefox.
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const candle = document.createElement('div')
    candle.className = 'candle'
    document.body.appendChild(candle)
    let raf = 0, x = 0, y = 0
    window.addEventListener('pointermove', (e) => {
      x = e.clientX; y = e.clientY
      if (raf) return
      raf = requestAnimationFrame(() => { raf = 0; candle.style.transform = `translate3d(${x}px,${y}px,0)`; candle.classList.add('lit') })
    }, { passive: true })
    document.addEventListener('pointerleave', () => candle.classList.remove('lit'))
  }

  // True sight: hold Shift for a moment and every strange name shows its plain meaning in red.
  let sight = 0
  const blind = () => { clearTimeout(sight); delete document.documentElement.dataset.sight }
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Shift' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) { if (e.key !== 'Shift') blind(); return }
    clearTimeout(sight)
    sight = window.setTimeout(() => { document.documentElement.dataset.sight = 'on' }, 320)
  })
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') blind() })
  window.addEventListener('blur', blind)
  window.addEventListener('pointerdown', blind)

  // Kinship: rest on anything that stands for an errand, a project, a rung, and its other showings light.
  let over: Element | null = null, t = 0
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return
    const el = (e.target as Element | null)?.closest?.('[data-entity]') ?? null
    if (el === over) return
    over = el
    clearTimeout(t)
    if (!el) { kin(null); return }
    t = window.setTimeout(() => kin(el), 160)
  })
  window.addEventListener('scroll', () => { if (over) { over = null; clearTimeout(t); kin(null) } }, true)
}
