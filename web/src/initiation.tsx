// The initiation: a two-minute walk for someone who has never seen Miracle. Seven stations,
// each lighting one part of the real interface. It can be waved away at any step and walked
// again from the Lexicon. It teaches by showing: the third station sends an ember around the
// rail along the path real work takes.
import { useEffect, useLayoutEffect, useState } from 'react'
import { relay } from './aether'
import { MOD } from './lexicon'
import { usePrefs } from './prefs'
import { Sigil } from './sigils'
import { voice } from './sound'
import { plain } from './skin'

interface Station { at?: string; title: string; body: string; enter?: () => void; again?: string }
const flow = () => relay(['rail:orison', 'rail:voice', 'rail:labors', 'rail:errands', 'rail:altar'])
const STATIONS: Station[] = [
  { title: 'Welcome to Miracle', body: 'This is your own hub: your notes, your projects, and the agents that work on them. The names are strange on purpose, and every one of them explains itself. Look for the small plain word beside a name, or rest the pointer on any underlined word.' },
  { at: '.rail-items', title: 'The eight rooms', body: 'Each emblem is a room. The plain word beneath says what it is: Orison is your notes, the Labors are your projects. Press g at any time and the rooms stand around you with their letters.' },
  { at: '.rail-items', title: 'How work moves', body: 'A thought begins as a note in Orison. Send it to the Voice, which hands it to the right project among the Labors. There it becomes an Errand that an agent carries out. Whatever then needs your decision comes back to the Altar. Watch the ember.', enter: flow, again: 'Again' },
  { at: '.altar-main', title: 'The Altar', body: 'Home. Anything waiting on you is laid here as a Petition, with options and a recommendation, and a candle is lit for it at the head of the page: the longer it waits, the lower it burns. Click to answer. If a step cannot be undone, press and hold until the seal is struck; let go early and nothing happens.' },
  { at: '.seal-wrap', title: 'The Seal of Miracle', body: 'A living map of the whole hub. Its points are the parts: bone means well, gilt means look, red means failing, and a glow means busy. The wheels turning around it are errands in flight, the outer ring is the last day with a knot wherever something happened, and the four corners are the machine, the models, the ways out and the plugins. Rest on anything to ask what it is.' },
  { at: '[data-aether="invoke"]', title: 'The invocation', body: `Press ${MOD} K anywhere and say what you want: a place, a thing to find, a question, a task. Plain words work. Type "notes" and Orison answers.` },
  { at: '[data-aether="rail:lexicon"]', title: 'The Lexicon', body: 'Every name said plainly, the keys, and the switches for plain speech, the rites and the bell. Press ? whenever a word puzzles you.' },
]

/** The same seven stops for someone wearing the plain look: no strange names to explain, so it just shows the way. */
const PLAIN_STATIONS: Pick<Station, 'title' | 'body'>[] = [
  { title: 'Welcome to Miracle', body: 'This is your own hub: your notes, your projects, and the agents that work on them. This short tour shows where things are and how work moves through it.' },
  { title: 'Where things are', body: 'Each icon on the left is one part of the hub: Notes, Projects, Tasks and the rest. Press g at any time to jump to one by its letter.' },
  { title: 'How work moves', body: 'A thought begins as a note. Send it to the assistant, which hands it to the right project. There it becomes a task that an agent carries out. Whatever then needs your decision comes back to Home. Watch it travel.' },
  { title: 'Home', body: 'Anything waiting on you is shown here as a decision, with options and a recommendation, and listed at the top of the page. Click to answer. If a step cannot be undone, press and hold until the button fills; let go early and nothing happens.' },
  { title: 'System', body: 'Every part of the hub and its health. Green is running, amber needs a look, red is failing, and blue is busy. The small rings around the map are tasks in progress, the outer ring is the last 24 hours of activity, and the corners are this machine, the models, the connections and the plugins. Point at anything to see what it is.' },
  { title: 'Search and commands', body: `Press ${MOD} K anywhere and say what you want: a place, a thing to find, a question, a task.` },
  { title: 'Help', body: 'What each part is, the keyboard shortcuts, and the switches for motion and sound. Press ? at any time.' },
]

export function Initiation() {
  const touring = usePrefs((s) => s.touring)
  const tour = usePrefs((s) => s.tour)
  const [i, setI] = useState(0)
  const [box, setBox] = useState<DOMRect | null>(null)
  const st = plain ? { ...STATIONS[i], ...PLAIN_STATIONS[i] } : STATIONS[i]
  useEffect(() => { if (touring) setI(0) }, [touring])
  useLayoutEffect(() => {
    if (!touring) return
    const measure = () => {
      const el = st.at ? document.querySelector(st.at) : null
      const r = el?.getBoundingClientRect()
      setBox(r && r.width && r.height ? r : null)
    }
    const el = st.at ? document.querySelector(st.at) : null
    el?.scrollIntoView({ block: 'nearest' })
    measure()
    voice('reveal')
    const t = window.setTimeout(() => { measure(); st.enter?.() }, 380)
    window.addEventListener('resize', measure)
    return () => { clearTimeout(t); window.removeEventListener('resize', measure) }
  }, [i, touring])
  useEffect(() => {
    if (!touring) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') tour(false)
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); i < STATIONS.length - 1 ? setI(i + 1) : tour(false) }
      else if (e.key === 'ArrowLeft') setI(Math.max(0, i - 1))
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [touring, i])
  if (!touring) return null

  // The plaque stands beside what it describes, wherever there is room.
  const W = Math.min(380, innerWidth - 24), pad = 14
  let style: React.CSSProperties = { left: (innerWidth - W) / 2, top: Math.max(40, innerHeight * 0.26), width: W }
  if (box) {
    const right = box.right + pad + W < innerWidth, left = box.left - pad - W > 0, below = box.bottom + 260 < innerHeight
    const top = Math.max(12, Math.min(innerHeight - 300, box.top + Math.min(box.height / 2, 160) - 110))
    style = right ? { left: box.right + pad, top, width: W }
      : left ? { left: box.left - pad - W, top, width: W }
      : below ? { left: Math.max(12, Math.min(innerWidth - W - 12, box.left)), top: box.bottom + pad, width: W }
      : { left: Math.max(12, Math.min(innerWidth - W - 12, box.left)), bottom: Math.max(12, innerHeight - box.top + pad), width: W }
  }
  const last = i === STATIONS.length - 1
  return (
    <div className="initiation" role="dialog" aria-label="The initiation" aria-modal>
      <div className="init-light" style={box ? { left: box.left - 8, top: box.top - 8, width: box.width + 16, height: box.height + 16 } : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 }} />
      <div className="init-plaque plaque" style={style} key={i}>
        <header><Sigil name={st.title} size={40} draw className="red" /><div><span className="eyebrow">Station {i + 1} of {STATIONS.length}</span><h3>{st.title}</h3></div></header>
        <p>{st.body}</p>
        <footer>
          <button className="ghost" onClick={() => tour(false)}>{last ? 'Close' : 'Skip'}</button>
          <div className="spacer" />
          {st.again && <button className="ghost" onClick={() => st.enter?.()}>{st.again}</button>}
          {i > 0 && <button className="ghost" onClick={() => setI(i - 1)}>Back</button>}
          <button className="primary" autoFocus onClick={() => (last ? tour(false) : setI(i + 1))}>{last ? 'Enter Miracle' : i === 0 ? 'Begin' : 'Next'}</button>
        </footer>
        <ol className="init-beads" aria-hidden>{STATIONS.map((_, n) => <li key={n} className={n === i ? 'on' : n < i ? 'done' : ''} />)}</ol>
      </div>
    </div>
  )
}
