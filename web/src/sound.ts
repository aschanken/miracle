// Miracle's voices. A handful of small Web Audio sounds, one per verb of the motion grammar.
// Quiet, never on page load (the context is only made inside a gesture), and off with the bell toggle.

let ctx: AudioContext | null = null
export const sound = { on: localStorage.getItem('miracle.sound') !== 'off' }
export function setSound(on: boolean) { sound.on = on; localStorage.setItem('miracle.sound', on ? 'on' : 'off'); if (!on) hum.stop() }

function audio(): AudioContext | null {
  if (!sound.on) return null
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume()
    return ctx
  } catch { return null }
}

/** One partial: a sine (or other wave) with a fast attack and an exponential tail, optionally gliding. */
function partial(c: AudioContext, o: { f: number; to?: number; g: number; d: number; at?: number; type?: OscillatorType; attack?: number }) {
  const t = c.currentTime + (o.at ?? 0)
  const osc = c.createOscillator(), amp = c.createGain()
  osc.type = o.type ?? 'sine'
  osc.frequency.setValueAtTime(o.f, t)
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.d * 0.8)
  amp.gain.setValueAtTime(0, t)
  amp.gain.linearRampToValueAtTime(o.g, t + (o.attack ?? 0.012))
  amp.gain.exponentialRampToValueAtTime(0.0001, t + o.d)
  osc.connect(amp).connect(c.destination)
  osc.start(t); osc.stop(t + o.d + 0.05)
}

/** A breath of filtered noise: the sound of something moving through the air. */
function breath(c: AudioContext, o: { from: number; to: number; g: number; d: number; at?: number }) {
  const t = c.currentTime + (o.at ?? 0)
  const len = Math.ceil(c.sampleRate * o.d)
  const buf = c.createBuffer(1, len, c.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
  const src = c.createBufferSource(), band = c.createBiquadFilter(), amp = c.createGain()
  src.buffer = buf
  band.type = 'bandpass'; band.Q.value = 1.4
  band.frequency.setValueAtTime(o.from, t); band.frequency.exponentialRampToValueAtTime(o.to, t + o.d)
  amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(o.g, t + o.d * 0.3); amp.gain.exponentialRampToValueAtTime(0.0001, t + o.d)
  src.connect(band).connect(amp).connect(c.destination)
  src.start(t)
}

export type Voice = 'cast' | 'arrive' | 'seal' | 'summon' | 'banish' | 'reveal' | 'refuse' | 'unravel' | 'turn'

/** A knock on wood or stone: a short thump with a resonant body. */
function knock(c: AudioContext, o: { f: number; g: number; at?: number }) {
  partial(c, { f: o.f * 1.6, to: o.f, g: o.g, d: 0.07, at: o.at, type: 'triangle', attack: 0.003 })
  breath(c, { from: o.f * 3, to: o.f * 2, g: o.g * 0.35, d: 0.04, at: o.at })
}

// Every voice is a small physical thing: gut string, vellum, bronze, wood. No synth bleeps.
const VOICES: Record<Voice, (c: AudioContext) => void> = {
  // a plucked gut string and the breath of the thread leaving
  cast(c) { partial(c, { f: 220, to: 330, g: 0.06, d: 0.18, type: 'triangle', attack: 0.004 }); breath(c, { from: 900, to: 1800, g: 0.02, d: 0.06 }) },
  // bronze touched once: it landed
  arrive(c) { partial(c, { f: 528, g: 0.04, d: 0.38, attack: 0.006 }); partial(c, { f: 1056, g: 0.016, d: 0.3, attack: 0.006 }) },
  // wax struck, then the bell: what cannot be undone has been done
  seal(c) { knock(c, { f: 90, g: 0.14 }); for (const [f, g, d] of [[196, 0.16, 2.6], [196 * 2.4, 0.05, 1.6], [196 * 3.01, 0.03, 1.1], [98, 0.06, 2.2]] as const) partial(c, { f, g, d, at: 0.015 }) },
  // cloth drawn aside: something comes into being
  summon(c) { breath(c, { from: 300, to: 520, g: 0.03, d: 0.09 }); partial(c, { f: 293.7, g: 0.03, d: 0.4, at: 0.03 }); partial(c, { f: 392, g: 0.03, d: 0.5, at: 0.1 }) },
  // ash swept away
  banish(c) { breath(c, { from: 1200, to: 240, g: 0.035, d: 0.16 }) },
  // a page of vellum brushed: hidden writing resolves
  reveal(c) { breath(c, { from: 2000, to: 2600, g: 0.02, d: 0.05 }) },
  // the hub says no: two dry knocks
  refuse(c) { knock(c, { f: 130, g: 0.1 }); knock(c, { f: 108, g: 0.09, at: 0.085 }) },
  // a held seal let go too soon: the string goes slack
  unravel(c) { partial(c, { f: 190, to: 115, g: 0.05, d: 0.16 }); breath(c, { from: 700, to: 500, g: 0.015, d: 0.08 }) },
  // a dial moves one station: a small wooden click
  turn(c) { knock(c, { f: 420, g: 0.05 }) },
}

// A floor under repetition: the same voice never machine-guns.
const lastSaid: Partial<Record<Voice, number>> = {}
export function voice(name: Voice) {
  const now = performance.now()
  if (now - (lastSaid[name] ?? -1e9) < 120) return
  lastSaid[name] = now
  const c = audio()
  if (c) try { VOICES[name](c) } catch { /* no audio, no matter */ }
}
/** Kept for the places that toll directly. A higher bell (262) means it could still be undone. */
export function toll(freq = 196) {
  const c = audio()
  if (!c) return
  for (const [f, g, d] of [[freq, 0.16, 2.6], [freq * 2.4, 0.05, 1.6], [freq * 3.01, 0.03, 1.1]] as const) partial(c, { f, g, d })
}

/** The hum of a seal being held: it climbs while you hold, and stops the moment you let go. */
let humNodes: { osc: OscillatorNode; sub: OscillatorNode; amp: GainNode } | null = null
export const hum = {
  start(ms: number) {
    const c = audio()
    if (!c || humNodes) return
    const t = c.currentTime
    const osc = c.createOscillator(), sub = c.createOscillator(), amp = c.createGain()
    osc.type = 'sine'; sub.type = 'triangle'
    osc.frequency.setValueAtTime(98, t); osc.frequency.exponentialRampToValueAtTime(196, t + ms / 1000)
    sub.frequency.setValueAtTime(147, t); sub.frequency.exponentialRampToValueAtTime(294, t + ms / 1000)
    amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(0.07, t + ms / 1000)
    osc.connect(amp); sub.connect(amp); amp.connect(c.destination)
    osc.start(t); sub.start(t)
    humNodes = { osc, sub, amp }
  },
  stop() {
    if (!humNodes || !ctx) return
    const { osc, sub, amp } = humNodes
    humNodes = null
    const t = ctx.currentTime
    amp.gain.cancelScheduledValues(t); amp.gain.setTargetAtTime(0, t, 0.03)
    osc.stop(t + 0.2); sub.stop(t + 0.2)
  },
}
