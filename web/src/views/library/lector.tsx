// The Lector as someone you talk to: a question, its answer with numbered sources and commands ready to copy,
// and the next question asked in the light of the last. One conversation for the hall, one for each shelf.
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { LibCommand } from '../../../../shared/types'
import { api, type LectorAnswer } from '../../api'
import { cast } from '../../aether'
import { renderCodex } from '../../codex'
import { go, linkProps } from '../../router'
import { Eye, Icon } from '../../sigils'
import { attempt, useHub } from '../../store'

export const bookHref = (id: string, q: Record<string, string | number | undefined> = {}, frag = '') => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return `/library/${encodeURIComponent(id)}${s ? `?${s}` : ''}${frag ? `#${frag}` : ''}`
}
export const shelfHref = (system: string) => `/library/system/${encodeURIComponent(system)}`

/** Put text on the clipboard and say so. Works on a plain-http tailnet address too, where the clipboard API is absent. */
export async function copyText(text: string, said = 'Copied.') {
  let ok = false
  try { await navigator.clipboard.writeText(text); ok = true } catch {
    const t = document.createElement('textarea')
    t.value = text; t.style.cssText = 'position:fixed;opacity:0'
    document.body.appendChild(t); t.select()
    try { ok = document.execCommand('copy') } catch { ok = false }
    t.remove()
  }
  useHub.getState().toast(ok ? said : 'This browser would not let the page copy. Select the text and copy it by hand.')
  return ok
}

// ── a command, ready to copy ────────────────────────────────────────────────
/** One command: what it does, the line itself, where it was written down. Pressing the line copies it. */
export function CommandCard({ c, showSystem, compact }: { c: LibCommand; showSystem?: boolean; compact?: boolean }) {
  const [done, setDone] = useState(false)
  const lines = c.run.split('\n')
  const copy = async () => { if (await copyText(c.run, lines.length > 1 ? `${lines.length} lines copied.` : 'The command is copied.')) { setDone(true); setTimeout(() => setDone(false), 1400) } }
  return (
    <div className={`cmd${c.danger ? ' danger' : ''}${compact ? ' compact' : ''}${done ? ' done' : ''}`}>
      <div className="cmd-what">
        <b data-own>{c.label}</b>
        {c.danger && <em title="This changes or stops something">changes things</em>}
        {showSystem && <a className="cmd-sys" {...linkProps(shelfHref(c.system))} data-own>{c.systemTitle}</a>}
        {!compact && c.from === 'book' && c.doc && <a className="cmd-src" {...linkProps(bookHref(c.doc, { s: c.section }))} title="Read where this was written down"><span data-own>{c.docTitle}</span>{c.section && <span data-own>{` § ${c.section.split(' > ').pop()}`}</span>}</a>}
      </div>
      <button type="button" className="cmd-run" onClick={() => void copy()} title="Copy this command" aria-label={`Copy the command: ${c.label}`}>
        <code data-own>{compact ? lines[0] + (lines.length > 1 ? ' …' : '') : c.run}</code>
        <span className="cmd-copy"><Icon name={done ? 'check' : 'copy'} size={13} />{done ? 'copied' : 'copy'}</span>
      </button>
      {!compact && c.note && <small data-own>{c.note}</small>}
    </div>
  )
}

// ── an answer ───────────────────────────────────────────────────────────────
/** An answer with its sources numbered in the margin, the way a book cites. */
function answerHtml(a: LectorAnswer): string {
  const text = a.answer.replace(/\[([^\]§|\n]{3,140}?)\s*[§|]\s*([^\]\n]{1,240}?)\]/g, (_m, id: string, sec: string) => {
    const exact = a.citations.findIndex((c) => c.doc === id.trim() && c.section.trim() === sec.trim())
    const i = exact >= 0 ? exact : a.citations.findIndex((c) => c.doc === id.trim())
    return i >= 0 ? `⟦${i + 1}⟧` : ''
  })
  return renderCodex(text, { idPrefix: 'ans-' }).html.replace(/\s*⟦(\d+)⟧/g, (_m, i: string) => `<sup class="cite"><a href="#" data-cite="${i}">${i}</a></sup>`)
}
const citeHref = (c: LectorAnswer['citations'][number]) => bookHref(c.doc, { s: c.section })
export function Answer({ answer, onLeave }: { answer: LectorAnswer; onLeave?: () => void }) {
  const html = useMemo(() => answerHtml(answer), [answer])
  const follow = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('[data-cite]')
    if (!a) return
    e.preventDefault()
    const c = answer.citations[+a.dataset.cite! - 1]
    if (c) { onLeave?.(); go(citeHref(c)) }
  }
  return (
    <>
      <div className="md codex" onClick={follow} dangerouslySetInnerHTML={{ __html: html }} />
      {!!answer.commands?.length && <div className="cmd-list">{answer.commands.map((c) => <CommandCard key={c.id} c={c} showSystem />)}</div>}
      {answer.proposal && <p className="ans-proposal"><Icon name="seal" size={13} />Written down as a proposal. Nothing on the shelves changes until you accept it. <a href="#librarians-desk" onClick={(e) => { e.preventDefault(); document.getElementById('librarians-desk')?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }}>Read it</a></p>}
      {answer.citations.length > 0 && <ol className="cites">{answer.citations.map((c, i) => (
        <li key={i}><a {...linkProps(citeHref(c))} onClick={(e) => { linkProps(citeHref(c)).onClick(e); onLeave?.() }}><b>{i + 1}</b><span data-own>{c.title}</span>{c.section && c.section !== c.title && <small data-own>{`§ ${c.section.split(' > ').slice(-2).join(' › ')}`}</small>}</a></li>))}</ol>}
    </>
  )
}

// ── the conversation ────────────────────────────────────────────────────────
export interface Turn { q: string; answer: LectorAnswer | null; failed?: boolean }
interface Talk {
  talks: Record<string, Turn[]>
  /** Ask in the conversation `key` ('hall', or a shelf's `system:<id>`); what was said before goes with the question. */
  ask: (key: string, q: string) => Promise<void>
  close: (key: string) => void
}
const NONE: Turn[] = []
export const useTalk = create<Talk>((set, get) => ({
  talks: {},
  async ask(key, q) {
    const before = get().talks[key] ?? NONE
    if (before.some((t) => !t.answer && !t.failed)) return
    const put = (turns: Turn[]) => set({ talks: { ...get().talks, [key]: turns } })
    put([...before, { q, answer: null }])
    const history = before.filter((t) => t.answer).slice(-6).map((t) => ({ q: t.q, a: t.answer!.answer }))
    const system = key.startsWith('system:') ? key.slice(7) : undefined
    const a = await attempt(() => api.ask(q, { system, history: history.length ? history : undefined }))
    put([...before, a ? { q, answer: a } : { q, answer: null, failed: true }])
    if (a?.proposal) window.dispatchEvent(new Event('lib:desk'))
  },
  close(key) { const { [key]: _gone, ...rest } = get().talks; set({ talks: rest }) },
}))
export const useTurns = (key: string) => useTalk((s) => s.talks[key] ?? NONE)

/** What was asked and answered so far, and a line to ask the next thing. */
export function LectorThread({ talk, about, placeholder }: { talk: string; /** the shelf the conversation is about, in words */ about?: string; placeholder?: string }) {
  const turns = useTurns(talk)
  const [q, setQ] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const busy = turns.some((t) => !t.answer && !t.failed)
  const last = turns[turns.length - 1]
  useEffect(() => { if (last?.answer) requestAnimationFrame(() => cast({ verb: 'reveal', from: '.lector .eyebrow' })) }, [last?.answer])
  useEffect(() => { if (turns.length > 1) end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [turns.length, !!last?.answer])
  if (!turns.length && !about) return null
  const send = (e: React.FormEvent) => { e.preventDefault(); const text = q.trim(); if (!text || busy) return; setQ(''); void useTalk.getState().ask(talk, text) }
  if (!turns.length) return (
    <form className="lector-ask" onSubmit={send}>
      <span className="eyebrow">Ask the Lector</span>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={`Ask the Lector about ${about}`} />
      <button className="primary" disabled={!q.trim()}>Ask</button>
    </form>
  )
  return (
    <section className={`lector plaque${about ? ' on-shelf' : ''}`} aria-live="polite">
      <header>
        <span className="eyebrow">The Lector</span>
        {about ? <q>{`Ask about ${about}`}</q> : <q data-own>{turns[0].q}</q>}
        {turns.length > 0 && <button className="ghost icon-btn" onClick={() => useTalk.getState().close(talk)} aria-label="Put the conversation away" title="Put the conversation away"><Icon name="x" size={14} /></button>}
      </header>
      {turns.map((t, i) => (
        <div className="lector-turn" key={i}>
          {(i > 0 || about) && <p className="lector-q" data-own>{t.q}</p>}
          {t.answer ? <Answer answer={t.answer} /> : t.failed ? <p className="dim">The Lector could not answer. What the shelves hold is still below.</p> : <div className="thinking"><Eye busy queue={0} size={34} label="reading" /> reading…</div>}
        </div>
      ))}
      <form className="lector-next" onSubmit={send}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder ?? (turns.length ? 'Ask the next thing: “and how do I stop it?”' : 'How do I restart it? Where does it keep its settings?')} aria-label="Ask the Lector" disabled={busy} />
        <button className="primary" disabled={!q.trim() || busy}>Ask</button>
      </form>
      <div ref={end} />
    </section>
  )
}

/** The same command written on a card and in a book is one command: keep the first (cards come first). */
export const oncePerLine = (list: LibCommand[]) => { const seen = new Set<string>(); return list.filter((c) => { const k = `${c.system}\0${c.run.trim()}`; if (seen.has(k)) return false; seen.add(k); return true }) }
