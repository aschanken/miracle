// One entry: the card that shows it, and the form that writes it. The form reads the title as it is typed
// ("Dinner fri 7pm") and fills in the day and the time, so most entries need nothing but a sentence.
import { B } from './B'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type HoursEntry, type HoursShare } from '../../api'
import { Icon } from '../../sigils'
import { attempt, useHub } from '../../store'
import { addDays, clockOf, lay, PALETTE, say, when } from './dates'
import { hear } from './speak'
import { draftOf, inputOf, REMINDS, REPEATS, repeatKey, repeatSay, useHours, type Draft } from './ctx'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
const hhmm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const mins = (s: string) => { const [h, m] = s.split(':').map(Number); return (h || 0) * 60 + (m || 0) }
/** The draft's day and time, said the way the card says them. */
export function draftWhen(d: Draft): string {
  const days = d.endDay > d.day ? `${say.dayShort(d.day)} – ${say.dayShort(d.endDay)}` : say.near(d.day) === say.day(d.day) ? say.dayShort(d.day) : `${say.near(d.day)}, ${say.md(d.day)}`
  if (d.allDay) return `${days} · all day`
  const a = clockOf(d.startMin), b = clockOf(d.endMin % 1440)
  return `${days} · ${a.slice(-2) === b.slice(-2) ? a.replace(/\s?[AP]M$/i, '') : a} – ${b}`
}

/** Who else has an entry or a calendar: press a name to step through not shared, can see, can change. */
export function Sharing({ value, onChange, viewOnly }: { value: HoursShare[]; onChange: (v: HoursShare[]) => void; viewOnly?: boolean }) {
  const { view } = useHours()
  if (!view.people.length) return <p className="hf-none">No one else has an account on this hub yet. Add one in Settings, under People, to share with them.</p>
  return (
    <div className="hf-people">
      {view.people.map((p) => {
        const s = value.find((x) => x.with.toLowerCase() === p.username.toLowerCase())
        const next = () => onChange(!s ? [...value, { with: p.username, can: 'view' }] : s.can === 'view' && !viewOnly ? value.map((x) => (x === s ? { ...x, can: 'edit' as const } : x)) : value.filter((x) => x !== s))
        return <B key={p.username} className={`hf-person ${s ? 'on' : ''}`} onClick={next} aria-pressed={!!s}><i>{p.name[0]}</i><span>{p.name}</span><em>{!s ? 'not shared' : s.can === 'edit' ? 'can change it' : 'can see it'}</em></B>
      })}
    </div>
  )
}

// ── the card ────────────────────────────────────────────────────────────────
export function EntryCard({ entry, onClose }: { entry: HoursEntry; onClose: () => void }) {
  const { cal, colorOf, setDraft, setOpen, open, reload, view, patch } = useHours()
  const [asking, setAsking] = useState(false)
  const l = lay(entry), c = cal(entry.calendar)
  const remove = async (scope: 'one' | 'all') => {
    onClose()
    patch((v) => ({ ...v, entries: v.entries.filter((e) => (scope === 'all' && entry.series ? e.series !== entry.series : e.id !== entry.id)) }))
    const ok = await attempt(() => api.dropHoursEntry(entry.id, scope))
    if (ok && !(scope === 'all' && entry.series)) useHub.getState().toast(`Removed “${entry.title}”.`, 'info', { label: 'Undo', run: () => void attempt(() => api.addHoursEntry(inputOf(draftOf(entry)))).then(reload) })
    reload()
  }
  const names = (entry.shared ?? []).map((s) => `${view.people.find((p) => p.username.toLowerCase() === s.with.toLowerCase())?.name ?? s.with}${s.can === 'edit' ? ' (can change it)' : ''}`)
  return (
    <div className="hcard" style={css({ '--c': colorOf(entry) })} data-own>
      <header>
        <i className="hcard-dot" />
        <div><h2>{entry.title}</h2><p>{when(l, true)}</p>{entry.repeat && <p className="dim">{repeatSay(entry.repeat)}</p>}</div>
        <button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
      </header>
      <dl>
        {entry.location && <div><dt><Icon name="pin" size={15} /></dt><dd><a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(entry.location)}`} target="_blank" rel="noreferrer">{entry.location}</a></dd></div>}
        {entry.meet && <div><dt><Icon name="voice" size={15} /></dt><dd><a href={entry.meet} target="_blank" rel="noreferrer">Join the call</a></dd></div>}
        {entry.notes && <div><dt><Icon name="orison" size={15} /></dt><dd className="hcard-notes">{entry.notes}</dd></div>}
        {!!entry.attendees?.length && <div><dt><Icon name="people" size={15} /></dt><dd>{entry.attendees.map((a) => <span key={a.email} className={`hcard-guest r-${a.response ?? 'needsAction'}`}>{a.name ?? a.email}</span>)}</dd></div>}
        {!!entry.remind?.length && <div><dt><Icon name="bell" size={15} /></dt><dd>{entry.remind.map((m) => REMINDS.find((r) => r[0] === m)?.[1] ?? `${m} minutes before`).join(', ')}</dd></div>}
        <div><dt><i className="hcard-cal" style={{ background: c?.color }} /></dt><dd>{c?.name ?? 'A calendar'}<small>{entry.source === 'google' ? `Google · ${c?.account ?? ''}` : entry.source === 'feed' ? 'Followed by link · read only' : entry.mine ? (names.length ? `Shared with ${names.join(', ')}` : c?.shared?.length ? 'Everyone on this calendar sees it' : 'Only you see this') : `From ${entry.ownerName ?? entry.owner ?? 'someone else'}`}</small></dd></div>
      </dl>
      {asking ? (
        <footer className="hcard-ask"><span>Remove which?</span><button onClick={() => void remove('one')}>Only this one</button><button onClick={() => void remove('all')}>All of them</button><button className="ghost" onClick={() => setAsking(false)}>Keep</button></footer>
      ) : (
        <footer>
          {entry.canEdit && <button className="primary" onClick={() => { setDraft(draftOf(entry)); setOpen({ kind: 'draft', at: open && 'at' in open ? open.at : undefined, full: true }) }}><Icon name="edit" size={15} />Change</button>}
          {entry.canEdit && <button onClick={() => (entry.series ? setAsking(true) : void remove('one'))}><Icon name="trash" size={15} />Remove</button>}
          {entry.link && <a className="hcard-out" href={entry.link} target="_blank" rel="noreferrer">Open in Google</a>}
          {!entry.canEdit && <span className="dim">You can see this but not change it.</span>}
        </footer>
      )}
    </div>
  )
}

// ── the form ────────────────────────────────────────────────────────────────
export function EntryForm({ full: startFull, onClose }: { full?: boolean; onClose: () => void }) {
  const { draft, setDraft, view, cal, reload, fresh, phone } = useHours()
  const d = draft!
  const base = useRef(d)
  const [full, setFull] = useState(!!startFull || !!d.id)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const title = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!d.id) requestAnimationFrame(() => title.current?.focus()) }, [])
  const set = (p: Partial<Draft>) => setDraft({ ...d, ...p })
  const hand = (p: Partial<Draft>) => setDraft({ ...d, ...p, touched: true })
  const said = (text: string) => {
    if (d.id || d.touched) return set({ said: text, title: text })
    const b = base.current, h = hear(text, b.day)
    // what was not said goes back to what the page was pointing at when the form opened
    set({
      said: text, title: h.title, day: h.day ?? b.day, endDay: h.until ?? h.day ?? (h.start !== undefined ? b.day : b.endDay),
      allDay: h.start !== undefined ? false : h.allDay ?? b.allDay, startMin: h.start ?? b.startMin, endMin: h.end ?? b.endMin,
      repeat: h.repeat ?? b.repeat, location: h.location ?? b.location,
    })
  }
  const writable = useMemo(() => view.calendars.filter((c) => c.canEdit && (!d.id || c.id === d.calendar || (cal(d.calendar)?.source === 'miracle' && c.source === 'miracle'))), [view.calendars, d.id, d.calendar])
  const c = cal(d.calendar)
  const mine = c?.source === 'miracle' && (!d.id || view.entries.find((e) => e.id === d.id)?.mine !== false)
  const save = async (scope: 'one' | 'all' = 'one') => {
    if (busy) return
    if (d.series && !asking && scope === 'one') { setAsking(true); return }
    setBusy(true)
    const input = inputOf(d)
    if (!mine) delete input.shared
    const done = await attempt(() => (d.id ? api.setHoursEntry(d.id, input, scope) : api.addHoursEntry(input)))
    setBusy(false)
    if (!done) return
    fresh.add(done.id); setTimeout(() => fresh.delete(done.id), 1400)
    onClose(); reload()
  }
  const key = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text')) { e.preventDefault(); void save() } }
  return (
    <form className={`hf ${full ? 'full' : 'quick'}`} style={css({ '--c': d.color ?? c?.color ?? '#888' })} onSubmit={(e) => { e.preventDefault(); void save() }} onKeyDown={key} data-own>
      <div className="hf-title">
        <input ref={title} type="text" value={d.said} onChange={(e) => said(e.target.value)} placeholder={d.id ? 'Title' : 'Dinner at Rosa’s fri 7pm'} aria-label="What is it" autoComplete="off" enterKeyHint="done" />
        <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
      </div>
      <B className="hf-when" onClick={() => setFull(true)} title="Change the day or the time">
        <Icon name="hours" size={15} /><span>{draftWhen(d)}</span>{d.repeat && <em>{repeatSay(d.repeat).replace('Repeats ', '')}</em>}{!full && d.location && <em>at {d.location}</em>}
      </B>
      {!d.id && !d.touched && !full && <p className="hf-hint">Say the day and time in the title: “tomorrow 2-3pm”, “every tuesday”, “dec 27 to jan 2”.</p>}
      {full && (
        <div className="hf-fields">
          <label className="hf-check"><input type="checkbox" checked={d.allDay} onChange={(e) => hand({ allDay: e.target.checked, ...(e.target.checked ? {} : d.endMin - d.startMin >= 1440 || d.endMin <= d.startMin ? { startMin: 540, endMin: 600, endDay: d.day } : {}) })} /><span>All day</span></label>
          <div className="hf-row">
            <label><span>Starts</span><input type="date" value={d.day} onChange={(e) => e.target.value && hand({ day: e.target.value, endDay: addDays(e.target.value, Math.max(0, (Date.parse(d.endDay) - Date.parse(d.day)) / 86400000)) })} /></label>
            {!d.allDay && <label><span>&nbsp;</span><input type="time" step={300} value={hhmm(d.startMin)} onChange={(e) => { const m = mins(e.target.value); hand({ startMin: m, endMin: Math.min(1440, m + Math.max(15, d.endMin - d.startMin)) }) }} /></label>}
          </div>
          <div className="hf-row">
            <label><span>Ends</span><input type="date" value={d.endDay} min={d.day} onChange={(e) => e.target.value && hand({ endDay: e.target.value < d.day ? d.day : e.target.value })} /></label>
            {!d.allDay && <label><span>&nbsp;</span><input type="time" step={300} value={hhmm(d.endMin)} onChange={(e) => hand({ endMin: mins(e.target.value) || (e.target.value === '00:00' ? 1440 : 0) })} /></label>}
          </div>
          <div className="hf-row">
            <label><span>Repeats</span><select value={repeatKey(d.repeat)} onChange={(e) => hand({ repeat: REPEATS.find((r) => r.key === e.target.value)!.make(d.day) })}>{REPEATS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
            <label><span>Remind me</span><select value={d.remind} onChange={(e) => set({ remind: +e.target.value })}>{REMINDS.map(([m, t]) => <option key={m} value={m}>{t}</option>)}</select></label>
          </div>
          <label><span>Where</span><input type="text" value={d.location} onChange={(e) => set({ location: e.target.value })} placeholder="A place or an address" /></label>
          <label><span>Notes</span><textarea rows={phone ? 3 : 2} value={d.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Anything worth remembering" /></label>
        </div>
      )}
      <div className="hf-cals" role="radiogroup" aria-label="Which calendar">
        {writable.map((w) => <B key={w.id} role="radio" aria-checked={w.id === d.calendar} className={`hf-cal ${w.id === d.calendar ? 'on' : ''}`} style={css({ '--c': w.color })} onClick={() => set({ calendar: w.id, color: undefined, shared: w.source === 'miracle' ? d.shared : [] })}><i />{w.name}</B>)}
      </div>
      {full && (
        <>
          <div className="hf-swatches" role="radiogroup" aria-label="Colour">
            <B role="radio" aria-checked={!d.color} className={`${!d.color ? 'on' : ''}`} style={css({ '--s': c?.color ?? '#888' })} onClick={() => set({ color: undefined })} title="The calendar’s colour" />
            {PALETTE.filter((p) => p !== c?.color).map((p) => <B key={p} role="radio" aria-checked={d.color === p} className={`${d.color === p ? 'on' : ''}`} style={css({ '--s': p })} onClick={() => set({ color: p })} title="Give this entry its own colour" />)}
          </div>
          {mine && <div className="hf-share"><h4>{c?.shared?.length ? 'Also share it with' : 'Share it with'}</h4><Sharing value={d.shared} onChange={(shared) => set({ shared })} />{!d.shared.length && <p className="hf-none">{c?.shared?.length ? `Everyone on “${c.name}” sees it.` : 'Only you see this entry.'}</p>}</div>}
        </>
      )}
      {asking ? (
        <footer className="hcard-ask"><span>Change which?</span><button type="button" onClick={() => void save('one')}>Only this one</button><button type="button" onClick={() => void save('all')}>All of them</button><button type="button" className="ghost" onClick={() => setAsking(false)}>Back</button></footer>
      ) : (
        <footer>
          {!full && <button type="button" className="ghost" onClick={() => setFull(true)}>More</button>}
          <span className="spacer" />
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || (!d.title.trim() && !d.id)}>{d.id ? 'Save' : 'Add'}</button>
        </footer>
      )}
    </form>
  )
}
