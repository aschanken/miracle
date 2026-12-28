// Glosses: the strange names explain themselves. <Word id="scryer" /> renders the name with a
// faint thread under it; hover, focus or tap and a small plaque says what it means in plain
// words and offers to take you there. One popover for the whole app.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { cast } from './aether'
import { term } from './lexicon'
import { go } from './router'
import { enochianPath, Sigil } from './sigils'

interface GlossState { id: string | null; rect: DOMRect | null; show: (id: string, el: Element) => void; hide: () => void }
const useGloss = create<GlossState>((set) => ({
  id: null, rect: null,
  show: (id, el) => set({ id, rect: el.getBoundingClientRect() }),
  hide: () => set({ id: null, rect: null }),
}))
let opening = 0, closing = 0
const openSoon = (id: string, el: Element, ms = 260) => { clearTimeout(closing); clearTimeout(opening); opening = window.setTimeout(() => useGloss.getState().show(id, el), ms) }
const closeSoon = (ms = 200) => { clearTimeout(opening); clearTimeout(closing); closing = window.setTimeout(() => useGloss.getState().hide(), ms) }

/** An esoteric name that can explain itself. Children override the shown text (plurals, "its Scryer"). */
export function Word({ id, children, bare }: { id: string; children?: ReactNode; /** no plain word after it, even in plain speech */ bare?: boolean }) {
  const t = term(id)
  if (!t) return <>{children ?? id}</>
  return (
    <span className="term" tabIndex={0} role="button" aria-label={`${t.name}: ${t.plain}. ${t.what}`} data-plain={bare ? undefined : t.plain.toLowerCase()}
      onPointerEnter={(e) => e.pointerType === 'mouse' && openSoon(id, e.currentTarget)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && closeSoon()}
      onFocus={(e) => openSoon(id, e.currentTarget, 0)} onBlur={() => closeSoon(120)}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); useGloss.getState().id === id ? closeSoon(0) : openSoon(id, e.currentTarget, 0) }}
      onKeyDown={(e) => { if (e.key === 'Escape') closeSoon(0); if (e.key === 'Enter' && t.to) { closeSoon(0); go(t.to) } }}>
      {children ?? t.name}
    </span>
  )
}

/** Mount once. Draws the plaque for whichever word is asking. */
export function GlossLayer() {
  const { id, rect } = useGloss()
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!rect || !box.current) { setPos(null); return }
    const b = box.current.getBoundingClientRect()
    const above = rect.bottom + b.height + 14 > innerHeight && rect.top - b.height - 10 > 0
    setPos({ left: Math.max(10, Math.min(innerWidth - b.width - 10, rect.left + rect.width / 2 - b.width / 2)), top: above ? rect.top - b.height - 10 : rect.bottom + 10, above })
  }, [id, rect])
  useEffect(() => {
    if (!id) return
    const away = () => useGloss.getState().hide()
    window.addEventListener('scroll', away, true); window.addEventListener('resize', away)
    return () => { window.removeEventListener('scroll', away, true); window.removeEventListener('resize', away) }
  }, [id])
  const t = id ? term(id) : undefined
  if (!t) return null
  return (
    <div ref={box} className={`gloss plaque ${pos ? 'shown' : ''} ${pos?.above ? 'above' : ''}`} role="tooltip" style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
      onPointerEnter={() => clearTimeout(closing)} onPointerLeave={() => closeSoon()}>
      <Sigil name={t.name} size={44} draw />
      <div>
        <h4>{t.name} <span>means</span> <b>{t.plain}</b></h4>
        <p>{t.what}</p>
        <footer>
          {t.to && <button className="chip" onClick={() => { useGloss.getState().hide(); cast({ verb: 'send', to: t.kind === 'room' ? 'rail:' + t.id : undefined }); go(t.to!) }}>take me there</button>}
          <button className="chip" onClick={() => { useGloss.getState().hide(); go('/lexicon#' + t.id) }}>the Lexicon</button>
        </footer>
      </div>
    </div>
  )
}

/** A heading that arrives in Enochian and resolves into letters you can read. */
export function Transmute({ text }: { text: string }) {
  const chars = [...text.replace(/[^a-z ]/gi, '')].slice(0, 28)
  const w = chars.length * 6.5
  return (
    <span className="transmute" key={text}>
      <svg className="tm-script" aria-hidden viewBox={`-1 -1 ${w + 1} 8`} preserveAspectRatio="none">
        {chars.map((c, i) => c === ' ' ? null : <path key={i} d={enochianPath(c)} transform={`translate(${i * 6.5},0)`} />)}
      </svg>
      <span className="tm-text">{text}</span>
    </span>
  )
}
