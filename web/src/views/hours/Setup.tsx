// Which calendars are on the page and where they come from: your own, Google, ones followed by a link, and the
// shift patterns that mark working days. Everything here changes what the calendar shows, never an entry.
import { B } from './B'
import { useState } from 'react'
import { api, transport, type HoursCalendar, type HoursShare, type HoursWatch } from '../../api'
import { Icon } from '../../sigils'
import { attempt, isHubOwner, useHub } from '../../store'
import { watchDay } from '../../../../shared/hours'
import { PALETTE, say, today } from './dates'
import { Sharing } from './Editor'
import { useHours, watchMark, type Rect } from './ctx'

const css = (o: Record<string, string | number>) => o as React.CSSProperties
const Swatches = ({ value, onChange }: { value: string; onChange: (c: string) => void }) => (
  <div className="hf-swatches" role="radiogroup" aria-label="Colour">{PALETTE.map((p) => <B key={p} role="radio" aria-checked={value === p} className={`${value === p ? 'on' : ''}`} style={css({ '--s': p })} onClick={() => onChange(p)} />)}</div>
)
const rectFrom = (e: React.MouseEvent): Rect => { const r = e.currentTarget.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }

// ── the list of calendars ───────────────────────────────────────────────────
export function Calendars() {
  const { view, setOpen, patch, reload } = useHours()
  const flip = (c: HoursCalendar) => { patch((v) => ({ ...v, calendars: v.calendars.map((x) => (x.id === c.id ? { ...x, visible: !c.visible } : x)) })); void attempt(() => api.setHoursCalendar(c.id, { visible: !c.visible })).then(reload) }
  const flipWatch = (w: HoursWatch) => { patch((v) => ({ ...v, watches: v.watches.map((x) => (x.id === w.id ? { ...x, visible: !w.visible } : x)) })); void attempt(() => api.setHoursWatch(w.id, { visible: !w.visible })).then(reload) }
  const row = (c: HoursCalendar, sub?: string) => (
    <li key={c.id} className={c.visible ? 'on' : ''} style={css({ '--c': c.color })}>
      <B className="hc-tog" role="switch" aria-checked={c.visible} onClick={() => flip(c)} title={c.visible ? 'Showing. Press to hide.' : 'Hidden. Press to show.'}><i /><span>{c.name}{sub || c.error ? <small className={c.error ? 'bad' : ''}>{c.error ?? sub}</small> : null}</span></B>
      <B className="hc-more" onClick={(e) => setOpen({ kind: 'calendar', id: c.id, at: rectFrom(e) })} aria-label={`${c.name}: colour, sharing and more`}><Icon name="dots" size={15} /></B>
    </li>
  )
  const mine = view.calendars.filter((c) => c.source === 'miracle' && c.mine), theirs = view.calendars.filter((c) => c.source === 'miracle' && !c.mine)
  const feeds = view.calendars.filter((c) => c.source === 'feed')
  const names = (s?: HoursShare[]) => s?.length ? `with ${s.map((x) => view.people.find((p) => p.username.toLowerCase() === x.with.toLowerCase())?.name ?? x.with).join(', ')}` : 'only you'
  const bare = !view.google.accounts.length && !feeds.length && !view.watches.length
  return (
    <div className="hc" data-own>
      {bare && (
        <div className="hc-start">
          <b>Make it yours</b>
          <B className="" onClick={(e) => setOpen({ kind: 'watch', at: rectFrom(e) })}><Icon name="flame" size={16} /><span>Mark the days you work<small>a shift pattern such as 24 on, 72 off</small></span></B>
          <B className="" onClick={(e) => setOpen({ kind: 'add', step: 'google', at: rectFrom(e) })}><Icon name="people" size={16} /><span>Bring in Google calendars<small>yours and the ones shared with you</small></span></B>
          <B className="" onClick={(e) => setOpen({ kind: 'add', step: 'feed', at: rectFrom(e) })}><Icon name="link" size={16} /><span>Follow a calendar by its link<small>a work schedule, a team, holidays</small></span></B>
        </div>
      )}
      {!!view.watches.length && <><h4>Working days</h4><ul>{view.watches.map((w) => (
        <li key={w.id} className={w.visible ? 'on' : ''} style={css({ '--c': w.color })}>
          <B className="hc-tog" role="switch" aria-checked={w.visible} onClick={() => flipWatch(w)}><i className="sq">{watchMark(w)}</i><span>{w.mine ? w.name : `${w.ownerName ?? w.owner}: ${w.name}`}<small>{w.cycle.map((n, i) => `${n * (w.hours >= 24 || i % 2 ? 24 : w.hours)} ${i % 2 ? 'off' : 'on'}`).join(', ')}{w.mine && w.shared.length ? ' · shared' : ''}</small></span></B>
          {w.mine && <B className="hc-more" onClick={(e) => setOpen({ kind: 'watch', id: w.id, at: rectFrom(e) })} aria-label={`${w.name}: change it`}><Icon name="dots" size={15} /></B>}
        </li>
      ))}</ul></>}
      <h4>Mine</h4>
      <ul>{mine.map((c) => row(c, names(c.shared)))}</ul>
      {!!theirs.length && <><h4>Shared with me</h4><ul>{theirs.map((c) => row(c, `from ${c.ownerName ?? c.owner}${c.canEdit ? '' : ' · read only'}`))}</ul></>}
      {view.google.accounts.map((a) => (
        <div key={a.id}>
          <h4 title={a.email}>Google<small>{a.email}</small></h4>
          {a.state !== 'ok' && <p className="hc-warn">{a.error ?? 'Google needs you to sign in again.'} <a href="/api/hours/google/connect">Connect again</a></p>}
          <ul>{view.calendars.filter((c) => c.source === 'google' && c.account === a.email).map((c) => row(c, c.canEdit ? (c.googleShared?.length ? `shared with ${c.googleShared.length}` : undefined) : 'read only'))}</ul>
        </div>
      ))}
      {!!feeds.length && <><h4>Followed by link</h4><ul>{feeds.map((c) => row(c, 'read only'))}</ul></>}
      <button className="hc-add" onClick={(e) => setOpen({ kind: 'add', at: rectFrom(e) })}><Icon name="plus" size={15} />Add a calendar</button>
    </div>
  )
}

// ── one calendar's own settings ─────────────────────────────────────────────
export function CalendarSettings({ id, onClose }: { id: string; onClose: () => void }) {
  const { cal, reload, view, patch } = useHours()
  const c = cal(id)
  const [name, setName] = useState(c?.name ?? '')
  const [sure, setSure] = useState(false)
  if (!c) return null
  const own = c.source === 'miracle' && c.mine && !c.id.startsWith('with_')
  const save = (b: Parameters<typeof api.setHoursCalendar>[1]) => { patch((v) => ({ ...v, calendars: v.calendars.map((x) => (x.id === id ? { ...x, ...b } : x)) })); void attempt(() => api.setHoursCalendar(id, b)).then(reload) }
  const count = view.entries.filter((e) => e.calendar === id).length
  const drop = async () => { const ok = await attempt(() => (c.source === 'feed' ? api.dropHoursFeed(id) : api.dropHoursCalendar(id)), c.source === 'feed' ? `Stopped following “${c.name}”.` : `Removed “${c.name}”.`); if (ok) { onClose(); reload() } }
  return (
    <div className="hset" style={css({ '--c': c.color })} data-own>
      <header><i className="hcard-dot" /><h2>{c.name}</h2><button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button></header>
      <p className="dim">{c.source === 'google' ? `A Google calendar on ${c.account}. ${c.canEdit ? 'Entries you add here are saved to Google.' : 'You can see it but not change it.'}` : c.source === 'feed' ? `Followed by its link and read again every quarter of an hour.${c.syncedAt ? ` Last read ${new Date(c.syncedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.` : ''}` : own ? 'Kept in Miracle. Nobody sees it unless you share it.' : `Shared with you by ${c.ownerName ?? c.owner}.`}</p>
      {own && <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== c.name && save({ name: name.trim() })} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></label>}
      <h4>Colour <small>only you see this choice</small></h4>
      <Swatches value={c.color} onChange={(color) => save({ color })} />
      {own && <><h4>Shared with</h4><Sharing value={c.shared ?? []} onChange={(shared) => save({ shared })} /></>}
      {!!c.googleShared?.length && <><h4>Shared in Google with</h4><ul className="hset-list">{c.googleShared.map((g) => <li key={g.email}>{g.email}<small>{g.role === 'writer' || g.role === 'owner' ? 'can change it' : 'can see it'}</small></li>)}</ul></>}
      {(own && !c.primary) || c.source === 'feed' ? (
        <footer>{sure ? <><span>{c.source === 'feed' ? 'Stop following it?' : `Remove it${count ? ` and its entries` : ''}?`}</span><button className="danger" onClick={() => void drop()}>Yes, remove</button><button className="ghost" onClick={() => setSure(false)}>Keep</button></> : <button onClick={() => setSure(true)}><Icon name="trash" size={15} />{c.source === 'feed' ? 'Stop following' : 'Remove calendar'}</button>}</footer>
      ) : null}
    </div>
  )
}

// ── adding one ──────────────────────────────────────────────────────────────
export function Add({ step: first, onClose }: { step?: 'miracle' | 'google' | 'feed'; onClose: () => void }) {
  const { view, setOpen, reload, open } = useHours()
  const me = useHub((s) => s.me)
  const [step, setStep] = useState(first)
  const [name, setName] = useState(''), [color, setColor] = useState(PALETTE[5]), [shared, setShared] = useState<HoursShare[]>([])
  const [url, setUrl] = useState(''), [busy, setBusy] = useState(false)
  const [clientId, setClientId] = useState(''), [secret, setSecret] = useState('')
  const [gName, setGName] = useState(''), [gWith, setGWith] = useState(''), [gRole, setGRole] = useState<'writer' | 'reader'>('writer'), [gAcct, setGAcct] = useState(view.google.accounts[0]?.id ?? '')
  const run = async <R,>(f: () => Promise<R>, ok: string) => { setBusy(true); const r = await attempt(f, ok); setBusy(false); if (r) { onClose(); reload() } }
  const head = (title: string) => <header>{step && !first ? <button className="ghost icon-btn" onClick={() => setStep(undefined)} aria-label="Back"><Icon name="back" size={16} /></button> : null}<h2>{title}</h2><button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button></header>
  if (!step) return (
    <div className="hset hadd" data-own>
      {head('Add a calendar')}
      <B className="hadd-tile" onClick={() => setStep('miracle')}><Icon name="hours" size={20} /><span><b>A new calendar of your own</b><small>Kept in Miracle. Private until you share it with someone here.</small></span></B>
      <B className="hadd-tile" onClick={() => setStep('google')}><Icon name="people" size={20} /><span><b>Google Calendar</b><small>Your calendars and the ones shared with you. Changes go both ways.</small></span></B>
      <B className="hadd-tile" onClick={() => setStep('feed')}><Icon name="link" size={20} /><span><b>Follow by link</b><small>Any calendar that gives an iCal address: a work schedule, a team, holidays. Read only.</small></span></B>
      <B className="hadd-tile" onClick={() => setOpen({ kind: 'watch', at: open && 'at' in open ? open.at : undefined })}><Icon name="flame" size={20} /><span><b>The days you work</b><small>A shift pattern that repeats, such as 24 hours on and 72 off.</small></span></B>
    </div>
  )
  if (step === 'miracle') return (
    <form className="hset" style={css({ '--c': color })} onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(() => api.addHoursCalendar({ name: name.trim(), color, shared }), `Made “${name.trim()}”.`) }} data-own>
      {head('A new calendar')}
      <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Family, Kids, House…" autoFocus /></label>
      <h4>Colour</h4><Swatches value={color} onChange={setColor} />
      <h4>Share it with</h4><Sharing value={shared} onChange={setShared} />
      <footer><span className="spacer" /><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>Make it</button></footer>
    </form>
  )
  if (step === 'feed') return (
    <form className="hset" onSubmit={(e) => { e.preventDefault(); if (url.trim()) void run(() => api.addHoursFeed({ url: url.trim(), name: name.trim() || undefined, color }), 'Following it. Its entries are on the page.') }} data-own>
      {head('Follow a calendar by link')}
      <p className="dim">Paste the calendar’s iCal address. In Google Calendar it is under the calendar’s settings, “Secret address in iCal format”. In Outlook it is “Publish calendar”, the ICS link. Miracle keeps the address locked away and reads it every quarter of an hour.</p>
      <label><span>Address</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… or webcal://…" inputMode="url" autoFocus /></label>
      <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Leave empty to use the calendar’s own" /></label>
      <h4>Colour</h4><Swatches value={color} onChange={setColor} />
      <footer><span className="spacer" /><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !url.trim()}>{busy ? 'Reading it…' : 'Follow'}</button></footer>
    </form>
  )
  const g = view.google
  return (
    <div className="hset" data-own>
      {head('Google Calendar')}
      {!g.configured ? (isHubOwner(me) ? (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => api.setHoursGoogleClient({ clientId: clientId.trim(), clientSecret: secret.trim() }), 'Saved. Now connect your Google account.') }}>
          <p className="dim">Once, for the whole hub: Google needs to know Miracle is allowed to ask. In the Google Cloud console, turn on the Calendar API, make an OAuth client of type “Web application”, and give it this redirect address:</p>
          <p className="hset-copy"><code>{g.redirectUri}</code><button type="button" className="ghost icon-btn" onClick={() => void navigator.clipboard?.writeText(g.redirectUri).then(() => useHub.getState().toast('Copied.'))} aria-label="Copy the address"><Icon name="copy" size={15} /></button></p>
          <label><span>Client ID</span><input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" /></label>
          <label><span>Client secret</span><input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
          <footer><span className="spacer" /><button className="primary" disabled={busy || !clientId.trim() || !secret.trim()}>Save</button></footer>
        </form>
      ) : <p className="dim">Google is not set up on this hub yet. Ask its owner to open the calendar and finish the Google step once; after that you can connect your own account here.</p>) : (
        <>
          {g.accounts.map((a) => (
            <div key={a.id} className="hset-acct"><span><b>{a.email}</b><small className={a.state === 'ok' ? '' : 'bad'}>{a.state === 'ok' ? `${view.calendars.filter((c) => c.account === a.email).length} calendars` : a.error ?? 'Needs you to sign in again'}</small></span>
              <button onClick={() => void run(() => api.dropHoursGoogle(a.id), `Disconnected ${a.email}.`)} disabled={busy}>Disconnect</button></div>
          ))}
          <a className={`hset-go ${transport.demo ? 'off' : ''}`} href={transport.demo ? undefined : '/api/hours/google/connect'}><Icon name="plus" size={15} />{g.accounts.length ? 'Connect another Google account' : 'Connect your Google account'}</a>
          <p className="dim">Google asks you to sign in and to allow Miracle to see and change your calendars. Each person on this hub connects their own account; nobody sees yours.</p>
          {!!g.accounts.filter((a) => a.state === 'ok').length && (
            <form className="hset-new" onSubmit={(e) => { e.preventDefault(); const shareWith = gWith.split(/[\s,;]+/).filter((x) => x.includes('@')).map((email) => ({ email, role: gRole })); if (gName.trim()) void run(() => api.addHoursGoogleCalendar({ account: gAcct || g.accounts[0].id, name: gName.trim(), shareWith }), `Made “${gName.trim()}” in Google.`) }}>
              <h4>Make a new Google calendar</h4>
              <label><span>Name</span><input value={gName} onChange={(e) => setGName(e.target.value)} placeholder="Family" /></label>
              <label><span>Share it with</span><input value={gWith} onChange={(e) => setGWith(e.target.value)} placeholder="Google addresses, separated by commas" inputMode="email" /></label>
              <div className="hf-row">
                <label><span>They</span><select value={gRole} onChange={(e) => setGRole(e.target.value as 'writer' | 'reader')}><option value="writer">can change it</option><option value="reader">can see it</option></select></label>
                {g.accounts.length > 1 && <label><span>On</span><select value={gAcct} onChange={(e) => setGAcct(e.target.value)}>{g.accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</select></label>}
              </div>
              <footer><span className="spacer" /><button className="primary" disabled={busy || !gName.trim()}>Make it</button></footer>
            </form>
          )}
        </>
      )}
    </div>
  )
}

// ── a shift pattern ─────────────────────────────────────────────────────────
const PATTERNS: [string, string][] = [['1,3', '24 on, 72 off'], ['1,2', '24 on, 48 off'], ['2,4', '48 on, 96 off'], ['1,1,1,1,1,4', '24 on, 24 off, three times, then 4 days off'], ['1,1,1,1,1,5', '24 on, 24 off, three times, then 5 days off'], ['4,4', '4 days on, 4 off'], ['5,2', '5 days on, 2 off']]
export function WatchForm({ id, onClose }: { id?: string; onClose: () => void }) {
  const { view, reload } = useHours()
  const w = view.watches.find((x) => x.id === id)
  const [name, setName] = useState(w?.name ?? ''), [color, setColor] = useState(w?.color ?? PALETTE[0])
  const [anchor, setAnchor] = useState(w?.anchor ?? today()), [cycle, setCycle] = useState(w?.cycle.join(',') ?? '1,3')
  const [startTime, setStartTime] = useState(w?.startTime ?? '07:00'), [hours, setHours] = useState(w?.hours ?? 24)
  const [shared, setShared] = useState<HoursShare[]>((w?.shared ?? []).map((u) => ({ with: u, can: 'view' as const })))
  const [busy, setBusy] = useState(false), [sure, setSure] = useState(false)
  const runs = cycle.split(/[\s,]+/).map(Number).filter((n) => n > 0)
  const ok = name.trim() && runs.length >= 2 && runs.length % 2 === 0 && /^\d{4}-\d\d-\d\d$/.test(anchor)
  const body = { name: name.trim(), color, anchor, cycle: runs, startTime, hours, shared: shared.map((s) => s.with) }
  const preview = ok ? Array.from({ length: 14 }, (_, i) => { const d = new Date(Date.now() + i * 86400000); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return { day, on: watchDay({ anchor, cycle: runs, days: w?.days ?? [] }, day).on } }) : []
  const save = async () => { setBusy(true); const r = await attempt(() => (w ? api.setHoursWatch(w.id, body) : api.addHoursWatch(body)), w ? 'Saved.' : `${body.name} is on the calendar.`); setBusy(false); if (r) { onClose(); reload() } }
  return (
    <form className="hset" style={css({ '--c': color })} onSubmit={(e) => { e.preventDefault(); if (ok) void save() }} data-own>
      <header><i className="hcard-dot" /><h2>{w ? w.name : 'The days you work'}</h2><button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button></header>
      <label><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="B shift" autoFocus={!w} /></label>
      <div className="hf-row">
        <label><span>Pattern</span><select value={PATTERNS.some((p) => p[0] === runs.join(',')) ? runs.join(',') : 'own'} onChange={(e) => e.target.value !== 'own' && setCycle(e.target.value)}>{PATTERNS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}<option value="own">My own pattern</option></select></label>
        <label className="narrow"><span>Days on, off, …</span><input value={cycle} onChange={(e) => setCycle(e.target.value)} inputMode="numeric" /></label>
      </div>
      <div className="hf-row">
        <label><span>A day you worked</span><input type="date" value={anchor} onChange={(e) => setAnchor(e.target.value)} /></label>
        <label className="narrow"><span>Starts at</span><input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
        <label className="narrow"><span>Hours</span><input type="number" min={1} max={96} value={hours} onChange={(e) => setHours(+e.target.value || 24)} /></label>
      </div>
      {!!preview.length && <div className="hw-preview" aria-label="The next two weeks">{preview.map((p) => <span key={p.day} className={p.on ? 'on' : ''} title={say.full(p.day)}><small>{say.wdNarrow(p.day)}</small>{+p.day.slice(8)}</span>)}</div>}
      <h4>Colour</h4><Swatches value={color} onChange={setColor} />
      <h4>Who else sees it</h4><Sharing value={shared} onChange={setShared} viewOnly />
      <footer>
        {w && (sure ? <><span>Remove it?</span><button type="button" className="danger" onClick={() => void attempt(() => api.dropHoursWatch(w.id), `Removed ${w.name}.`).then((r) => { if (r) { onClose(); reload() } })}>Yes, remove</button><button type="button" className="ghost" onClick={() => setSure(false)}>Keep</button></> : <button type="button" onClick={() => setSure(true)}><Icon name="trash" size={15} />Remove</button>)}
        <span className="spacer" /><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !ok}>{w ? 'Save' : 'Mark my days'}</button>
      </footer>
    </form>
  )
}

/** For one day: work it when the pattern says off (overtime, a trade), or take it off when the pattern says on. */
export function WatchDayActs({ day }: { day: string }) {
  const { view, reload } = useHours()
  const mine = view.watches.filter((w) => w.mine && w.visible)
  if (!mine.length) return null
  return (
    <div className="hw-acts" data-own>
      {mine.map((w) => {
        const d = watchDay(w, day), changed = w.days.some((x) => x.date === day)
        const put = (kind: 'on' | 'off', note: string) => void attempt(() => api.setHoursWatchDay(w.id, day, { kind, note }), kind === 'on' ? `Marked ${say.md(day)} as a working day.` : `Took ${say.md(day)} off.`).then(reload)
        if (changed) return <B key={w.id} className="" onClick={() => void attempt(() => api.clearHoursWatchDay(w.id, day), 'Back to the pattern.').then(reload)}><Icon name="undo" size={14} />Put {say.md(day)} back to the {w.name} pattern</B>
        return d.on
          ? <span key={w.id}><small>Not working {w.name} this day?</small><B className="" onClick={() => put('off', 'Traded')}>Traded away</B><B className="" onClick={() => put('off', 'Leave')}>On leave</B></span>
          : <span key={w.id}><small>Working anyway?</small><B className="" onClick={() => put('on', 'Overtime')}>Working overtime</B><B className="" onClick={() => put('on', 'Trade')}>Covering a trade</B></span>
      })}
    </div>
  )
}
