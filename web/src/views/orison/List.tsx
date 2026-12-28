// The notes as a phone shows them: cards that say what is in them at a glance (a checklist shows its boxes), grouped
// by when they were last touched, with a swipe to pin or put away and a long press for everything else.
import { memo, useRef, useState } from 'react'
import type { NotePerson, NoteSummary } from '../../api'
import { linkProps } from '../../router'
import { Icon } from '../../sigils'
import { tick } from '../../phone'
import { ago } from '../../store'

export interface Tidy { text: string; tasks: { done: boolean; text: string }[] }
const inline = (s: string) => s
  .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]]+)\]\]/g, '$1')
  .replace(/(\*\*|__|~~|`)/g, '').replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
/** What a note's first lines say, without the marks they are written with. A checklist comes back as its items. */
export function tidy(excerpt: string, title = ''): Tidy {
  let s = (excerpt || '').replace(/\s+/g, ' ').trim()
  s = s.replace(/^#{1,6}\s+/, '')
  // The first line is the title; the card already shows it.
  if (title && s.toLowerCase().startsWith(title.toLowerCase())) s = s.slice(title.length).replace(/^\s*[-–—:]?\s*/, '')
  const tasks: Tidy['tasks'] = []
  const T = /(?:^|\s)(?:[-*+]|\d{1,3}[.)])\s\[( |x|X)\](?:\s|$)/g
  const marks = [...s.matchAll(T)]
  if (marks.length) {
    for (let i = 0; i < marks.length; i++) {
      const from = marks[i].index! + marks[i][0].length, to = i + 1 < marks.length ? marks[i + 1].index! : s.length
      const text = inline(s.slice(from, to)).trim()
      if (text) tasks.push({ done: marks[i][1] !== ' ', text })
    }
    s = s.slice(0, marks[0].index!)
  }
  s = inline(s).replace(/(^|\s)#{1,6}\s+/g, '$1').replace(/(^|\s)(?:[-*+]|>)\s+/g, '$1· ').replace(/^·\s*/, '').replace(/\s+/g, ' ').trim()
  return { text: s === 'empty' ? '' : s, tasks }
}

/** A title taken from a first line that was a list item or a heading, without its mark. */
export const bare = (title: string) => (title || '').replace(/^\s*(?:(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?|#{1,6}\s+|>\s*)/, '').trim()
const DAY = 86_400_000
function bucket(iso: string, now: number): string {
  const d = new Date(iso), today = new Date(now); today.setHours(0, 0, 0, 0)
  const t = d.getTime()
  if (t >= today.getTime()) return 'Today'
  if (t >= today.getTime() - DAY) return 'Yesterday'
  if (t >= today.getTime() - 6 * DAY) return 'This week'
  if (d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth()) return 'This month'
  return d.getFullYear() === today.getFullYear() ? d.toLocaleString([], { month: 'long' }) : d.toLocaleString([], { month: 'long', year: 'numeric' })
}

export type RowDeed = 'pin' | 'archive' | 'menu'
interface ListProps {
  notes: NoteSummary[]
  people: NotePerson[]
  /** the search that produced them, if any: results keep the hub's order and show the passage that matched */
  query: string
  /** group by day with the pinned ones first; off for lenses that have their own order */
  grouped: boolean
  shared: (n: NoteSummary) => string
  act: (n: NoteSummary, what: RowDeed) => void
}

export function NoteList({ notes, query, grouped, shared, act }: ListProps) {
  if (!grouped || query) return <ul className="cards">{notes.map((n, i) => <NoteCard key={n.id} n={n} i={i} query={query} shared={shared(n)} act={act} />)}</ul>
  const now = Date.now()
  const pinned = notes.filter((n) => n.pinned), rest = notes.filter((n) => !n.pinned)
  const groups: [string, NoteSummary[]][] = []
  if (pinned.length) groups.push(['Pinned', pinned])
  for (const n of rest) { const b = bucket(n.updatedAt, now); const g = groups[groups.length - 1]; if (g && g[0] === b && g[0] !== 'Pinned') g[1].push(n); else groups.push([b, [n]]) }
  let i = 0
  return (
    <>
      {groups.map(([name, list]) => (
        <section key={name} className="card-group">
          <h4>{name === 'Pinned' && <Icon name="pin" size={12} />}{name}</h4>
          <ul className="cards">{list.map((n) => <NoteCard key={n.id} n={n} i={i++} query="" shared={shared(n)} act={act} />)}</ul>
        </section>
      ))}
    </>
  )
}

export const NoteCard = memo(function NoteCard({ n, i, query, shared, act, still }: { n: NoteSummary; i: number; query: string; shared: string; act: ListProps['act']; /** no swipe and no long press: a card that only opens */ still?: boolean }) {
  const own = !still && (!n.access || n.access === 'owner')
  const t = tidy(n.excerpt, n.title)
  const el = useRef<HTMLLIElement>(null)
  const drag = useRef<{ x: number; y: number; on: boolean; moved: boolean } | null>(null)
  const hold = useRef(0)
  const skip = useRef(false)
  const [pull, setPull] = useState(0)
  const stop = () => { clearTimeout(hold.current); hold.current = 0 }
  const down = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, on: false, moved: false }; skip.current = false
    stop()
    // Holding a card still opens what can be done with it.
    if (!still) hold.current = window.setTimeout(() => { if (drag.current && !drag.current.moved) { drag.current.moved = true; tick(14); act(n, 'menu') } }, 480)
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.on) {
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { d.moved = true; stop() }
      if (!own || Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.4) return
      d.on = true; el.current?.setPointerCapture(e.pointerId)
    }
    // It follows the thumb, and resists a little past the point where letting go would do something.
    const lim = 96, soft = Math.abs(dx) > lim ? Math.sign(dx) * (lim + (Math.abs(dx) - lim) * 0.25) : dx
    if ((Math.abs(pull) < lim) !== (Math.abs(soft) < lim)) tick(8)
    setPull(soft)
  }
  const up = () => {
    const d = drag.current; drag.current = null; stop()
    skip.current = !!d?.moved
    if (!d?.on) return
    const far = Math.abs(pull) >= 96
    if (far) act(n, pull > 0 ? 'pin' : 'archive')
    setPull(0)
  }
  const cancel = () => { drag.current = null; stop(); setPull(0) }
  const shown = t.tasks.slice(0, 4)
  return (
    <li ref={el} className={`card-wrap ${pull ? 'pulling' : ''} ${Math.abs(pull) >= 96 ? 'armed' : ''}`} style={{ '--i': Math.min(i, 10) } as React.CSSProperties}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onContextMenu={(e) => e.preventDefault()}>
      {pull !== 0 && <div className={`card-under ${pull > 0 ? 'left' : 'right'}`} aria-hidden>{pull > 0 ? <><Icon name="pin" size={20} /><span>{n.pinned ? 'Unpin' : 'Pin'}</span></> : <><span>{n.archived ? 'Bring back' : 'Archive'}</span><Icon name="archive" size={20} /></>}</div>}
      <a className={`card k-${n.kind} ${n.archived ? 'archived' : ''} ${n.pinned ? 'pinned' : ''}`} data-entity={`note:${n.id}`} style={pull ? { transform: `translateX(${pull}px)`, transition: 'none' } : undefined} draggable={false}
        {...linkProps('/orison/' + n.id)} onClick={(e) => { if (skip.current) { e.preventDefault(); skip.current = false; return } linkProps('/orison/' + n.id).onClick(e) }}>
        <b className="card-title" data-own>{bare(n.title) || t.text.slice(0, 60) || 'Untitled'}</b>
        {query && n.snippet
          ? <p className="card-text hit" data-own dangerouslySetInnerHTML={{ __html: n.snippet }} />
          : <>
            {t.text && n.title && <p className="card-text" data-own>{t.text}</p>}
            {shown.length > 0 && <ul className="card-tasks" data-own>{shown.map((x, k) => <li key={k} className={x.done ? 'done' : ''}><i />{x.text}</li>)}{t.tasks.length > shown.length && <li className="more">and more</li>}</ul>}
          </>}
        <span className="card-foot">
          {(n.kind === 'topic' || n.kind === 'work') && <em className={`card-kind ${n.sentAt ? 'sent' : ''} ${n.gather ? 'g-' + n.gather.state : ''}`}>{n.kind === 'topic' ? (n.gather?.state === 'gathering' ? 'Gathering' : n.gather?.state === 'done' ? 'Gathered' : 'Topic') : n.sentAt ? 'Sent' : 'Work'}</em>}
          {shared && <em className="card-with" data-own><Icon name="people" size={12} />{shared}</em>}
          {n.remindAt && <em className={Date.parse(n.remindAt) <= Date.now() ? 'card-due' : ''}><Icon name="bell" size={11} />{new Date(n.remindAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</em>}
          {n.notebook && <em data-own>{n.notebook}</em>}
          {n.tags.slice(0, 2).map((x) => <em key={x} data-own>#{x}</em>)}
          <time>{ago(n.updatedAt)}</time>
        </span>
      </a>
    </li>
  )
})
