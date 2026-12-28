// Settings › Look. Two faces for the same hub: Miracle's own, and a plain one with ordinary names.
// The choice belongs to this browser, not to the hub, so each person and each device can wear its own.
import { useState } from 'react'
import { setShade, setSkin, shade, skin, type Shade, type Skin } from '../skin'

const FACES: { id: Skin; name: string; line: string; has: string[] }[] = [
  { id: 'plain', name: 'Plain', line: 'The same hub with ordinary names and a clean face. Nothing is missing.', has: ['Home, Projects, Tasks, Notes', 'A ticket travels to where the work went', 'Light or dark'] },
  { id: 'rite', name: 'Miracle', line: 'The hub as it was made: black, bone and red, with its own names for things.', has: ['Altar, Labors, Errands, Orison', 'Sigils, seals and embers when you act', 'The plain word beside each name'] },
]
const SHADES: { id: Shade; label: string }[] = [{ id: 'auto', label: 'Match this device' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]

/** The two looks side by side. `onChoose` is told which one was pressed; the one in use is marked. */
export function Faces({ onChoose, disabled }: { onChoose: (id: Skin) => void; disabled?: boolean }) {
  return (
    <div className="looks" role="radiogroup" aria-label="Look">
      {FACES.map((f) => (
        <button key={f.id} type="button" role="radio" aria-checked={skin === f.id} disabled={disabled} className={`look plaque ${skin === f.id ? 'on' : ''}`} onClick={() => onChoose(f.id)} data-own>
          <span className={`look-thumb lt-${f.id}`} aria-hidden>
            <i className="lt-rail"><b /><b /><b /><b /></i>
            <i className="lt-body"><b className="lt-h" /><b className="lt-card"><em /><em /><u /></b><b className="lt-card"><em /><em /></b></i>
          </span>
          <span className="look-text">
            <b>{f.name}{skin === f.id && <span className="state st-done">in use</span>}</b>
            <small>{f.line}</small>
            <ul>{f.has.map((h) => <li key={h}>{h}</li>)}</ul>
          </span>
        </button>
      ))}
    </div>
  )
}

export function Look() {
  const [tone, setTone] = useState<Shade>(shade())
  return (
    <>
      <h2 className="rule"><span>Look</span><small>kept by this browser</small></h2>
      <p className="dim set-lede">Choose how this hub looks and speaks on this device. Both draw the same screens and do the same work; switching reloads the page.</p>
      <Faces onChoose={setSkin} />
      {skin === 'plain' && (
        <div className="plaque set-group">
          <div className="set-row">
            <div className="set-text"><label>Light or dark</label><p>The plain look has both. Miracle's own look is always dark.</p></div>
            <div className="set-control"><div className="lens" role="radiogroup" aria-label="Light or dark">{SHADES.map((s) => <button key={s.id} role="radio" aria-checked={tone === s.id} className={tone === s.id ? 'on' : ''} onClick={() => { setShade(s.id); setTone(s.id) }}>{s.label}</button>)}</div></div>
          </div>
        </div>
      )}
    </>
  )
}
