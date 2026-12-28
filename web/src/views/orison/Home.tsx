// Home, for someone who comes to Miracle for their notes rather than to run the hub. On a phone it greets them,
// takes down a thought in one line, and puts what matters today within a thumb's reach: what is due, what someone
// shared, what they pinned, what they last touched.
import { useEffect, useRef, useState } from 'react'
import { api, type NotePerson, type NoteSummary } from '../../api'
import { go } from '../../router'
import { Icon } from '../../sigils'
import { stash, stashed, tick } from '../../phone'
import { attempt, hearthWaitingCount, useHub } from '../../store'
import { NoteCard } from './List'

const NOBODY: NotePerson[] = []
const hello = () => { const h = new Date().getHours(); return h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening' }
export const NEW_LIST = 'miracle.orison.newlist'

export function PhoneHome() {
  const me = useHub((s) => s.me)
  const beat = useHub((s) => s.tick.note ?? 0)
  const toast = useHub((s) => s.toast)
  const hearth = useHub((s) => s.hearth)
  const waiting = hearthWaitingCount(hearth, me?.user?.username ?? me?.actor.id)
  const other = hearth?.people.find((p) => p.username.toLowerCase() !== (me?.user?.username ?? me?.actor.id ?? '').toLowerCase())
  const [notes, setNotes] = useState<NoteSummary[] | null>(() => stashed<NoteSummary[]>(me?.actor.id, 'notes'))
  const [people, setPeople] = useState<NotePerson[]>(NOBODY)
  const [mine, setMine] = useState(0)
  const line = useRef<HTMLInputElement>(null)
  useEffect(() => { api.notePeople().then(setPeople).catch(() => {}) }, [])
  useEffect(() => { let live = true; api.notes().then((l) => { if (!live) return; setNotes(l); stash(me?.actor.id, 'notes', l.slice(0, 60)) }).catch(() => live && setNotes((was) => was ?? [])); return () => { live = false } }, [beat, mine])
  const name = (me?.actor.name ?? me?.actor.id ?? '').split(' ')[0]
  const who = (u?: string) => people.find((p) => p.username.toLowerCase() === u?.toLowerCase())?.name ?? u ?? 'someone'
  const from = (n: NoteSummary) => (n.access && n.access !== 'owner' ? `from ${who(n.owner)}` : n.shared?.length ? `with ${n.shared.map((s) => who(s.with)).join(', ')}` : '')
  const keep = async (e: React.FormEvent) => {
    e.preventDefault()
    const text = line.current?.value.trim(); if (!text) return
    line.current!.value = ''; tick(10)
    const n = await attempt(() => api.createNote({ body: text }))
    if (n) { setMine((x) => x + 1); toast('Kept in your notes.', 'info', { label: 'Open', run: () => go('/orison/' + n.id) }) }
  }
  const act = useRef((n: NoteSummary) => go('/orison/' + n.id)).current
  const now = Date.now()
  const all = notes ?? []
  const due = all.filter((n) => n.remindAt && Date.parse(n.remindAt) <= now)
  const theirs = all.filter((n) => n.access && n.access !== 'owner').slice(0, 3)
  const pinned = all.filter((n) => n.pinned && !due.includes(n)).slice(0, 4)
  const seen = new Set([...due, ...theirs, ...pinned].map((n) => n.id))
  const recent = all.filter((n) => !seen.has(n.id)).slice(0, 4)
  const group = (title: string, icon: string, list: NoteSummary[]) => list.length > 0 && (
    <section className="card-group" key={title}>
      <h4><Icon name={icon} size={12} />{title}</h4>
      <ul className="cards">{list.map((n, i) => <NoteCard key={n.id} n={n} i={i} query="" shared={from(n)} act={act} still />)}</ul>
    </section>
  )
  return (
    <div className="page ph-home">
      <header className="ph-hello">
        <small>{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</small>
        <h1><span>{hello()}</span>{name && <>, <span data-own>{name}</span></>}.</h1>
      </header>
      <form className="ph-jot" onSubmit={(e) => void keep(e)}>
        <input ref={line} placeholder="Jot something down" aria-label="Jot something down" enterKeyHint="done" autoComplete="off" autoCapitalize="sentences" />
        <button className="primary" aria-label="Keep it"><Icon name="check" size={20} /></button>
      </form>
      <div className="ph-quick">
        <button onClick={() => { tick(); go('/orison/~new') }}><Icon name="orison" size={22} /><span>New note</span></button>
        <button onClick={() => { tick(); sessionStorage.setItem(NEW_LIST, '1'); go('/orison/~new') }}><Icon name="tasks" size={22} /><span>New list</span></button>
        <button onClick={async () => { tick(); const n = await attempt(() => api.today()); if (n) go('/orison/' + n.id) }}><Icon name="hour" size={22} /><span>Today</span></button>
      </div>
      {hearth && other && (
        <button className={`ph-together ${waiting ? 'has' : ''}`} onClick={() => { tick(); go('/hearth') }}>
          <span className="ph-together-mark"><Icon name="hearth" size={22} /></span>
          <span className="ph-together-text"><b>Together</b><small data-own>{waiting ? `${waiting} waiting for you from ${other.name || other.username}` : `The room you and ${other.name || other.username} share`}</small></span>
          {waiting ? <em className="count red">{waiting}</em> : <Icon name="back" size={16} />}
        </button>
      )}
      {group('Due now', 'bell', due)}
      {group('Shared with you', 'people', theirs)}
      {group('Pinned', 'pin', pinned)}
      {group('Lately', 'hour', recent)}
      {notes && !all.length && <p className="ph-home-empty">Your notes will gather here. Start with a line above, or a list.</p>}
      {all.length > 0 && <button className="ghost ph-all" onClick={() => go('/orison')}>All notes <Icon name="back" size={15} /></button>}
    </div>
  )
}
