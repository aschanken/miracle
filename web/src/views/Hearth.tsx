// The Hearth: the room the two people on this hub share.
// Presence & status, gentle Sparks, Partner Asks & two-key blind Concords, wax-sealed & time-locked Parcels,
// shared household Baskets, and alternating Whose Turn rituals.
import { useEffect, useMemo, useState } from 'react'
import { api, type Artifact, type HearthAsk, type HearthAskWithSalon, type HearthList, type HearthParcel, type HearthPerson, type HearthSalonVerdict, type HearthTurn, type NoteSummary } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { Md } from '../md'
import { go, linkProps } from '../router'
import { Empty, PageHead } from '../shell'
import { Icon, toll } from '../sigils'
import { ago, attempt, isHubOwner, since, useHub } from '../store'
import { until } from './parts'
import '../hearth.css'

const SPARK_PRESETS: [string, string][] = [
  ['warmth', 'Thinking of you ♥'],
  ['home', 'Heading home soon'],
  ['tea', 'Tea’s ready'],
  ['out', 'Out running errands — need anything?'],
  ['thanks', 'Thank you for today'],
]

const REACTIONS = ['♥', 'Made my day', 'Thank you', 'Let’s do it', 'Saving this']

export function PersonMedallion({ p, small }: { p?: HearthPerson; small?: boolean }) {
  const letter = (p?.name || p?.username || '?').trim()[0]?.toUpperCase() || '?'
  return (
    <span className={`medallion ${small ? 'sm' : ''}`} data-pcolor={p?.color || 'gilt'} title={p ? `${p.name}${p.online ? ' · here recently' : ''}` : undefined}>
      <span data-own>{letter}</span>
      {!small && p && <i className={`presence ${p.online ? 'on' : ''}`} aria-hidden />}
    </span>
  )
}

function futureIso(preset: 'none' | 'morning' | 'friday' | 'custom', custom: string): string | undefined {
  if (preset === 'none') return undefined
  if (preset === 'custom') {
    if (!custom) return undefined
    const ms = Date.parse(custom)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
  }
  const d = new Date()
  if (preset === 'morning') {
    d.setDate(d.getDate() + 1)
    d.setHours(7, 30, 0, 0)
    return d.toISOString()
  }
  const day = d.getDay()
  const add = ((5 - day + 7) % 7) || 7
  d.setDate(d.getDate() + add)
  d.setHours(18, 0, 0, 0)
  return d.toISOString()
}

export function Hearth() {
  const hearth = useHub((s) => s.hearth)
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const myUsername = me?.user?.username ?? me?.actor.id ?? ''
  const myLow = myUsername.toLowerCase()

  useEffect(() => {
    document.title = 'Hearth · Miracle'
    useHub.getState().refresh('hearth')
    return () => { document.title = 'Miracle' }
  }, [])

  const peopleByUser = useMemo(() => new Map((hearth?.people ?? []).map((p) => [p.username.toLowerCase(), p])), [hearth?.people])
  const selfPerson = peopleByUser.get(myLow)
  const partner = hearth?.people.find((p) => p.username.toLowerCase() !== myLow)
  const nameOf = (u?: string) => (u ? peopleByUser.get(u.toLowerCase())?.name ?? u : 'Anyone')

  // Status inline editor
  const [editingStatus, setEditingStatus] = useState(false)
  const [statusDraft, setStatusDraft] = useState('')
  const saveStatus = async (text: string) => {
    const r = await attempt(() => api.saveProfile({ statusText: text }), text.trim() ? 'Status updated.' : 'Status cleared.')
    if (r) {
      setEditingStatus(false)
      useHub.getState().refresh('hearth')
    }
  }

  // Custom spark
  const [sparkText, setSparkText] = useState('')
  const sendSpark = async (kind: string, message: string) => {
    if (!message.trim()) return
    const r = await attempt(() => api.sendHearthSpark({ to: partner?.username, kind, message: message.trim() }), `Sent to ${partner?.name ?? 'the Hearth'}.`)
    if (r) {
      cast({ verb: 'send', to: 'rail:hearth', sigil: message.trim() })
      setSparkText('')
      useHub.getState().refresh('hearth')
    }
  }

  // Composers
  const [askForm, setAskForm] = useState<{ kind: 'concord' | 'ask'; question: string; context: string; options: string[] } | null>(null)
  const [parcelForm, setParcelForm] = useState<{
    title: string; body: string; attachKind: 'none' | 'note' | 'artifact'; refId: string
    lockMode: 'none' | 'morning' | 'friday' | 'custom'; customUnlock: string
  } | null>(null)
  const [notesForParcel, setNotesForParcel] = useState<NoteSummary[]>([])
  const [artsForParcel, setArtsForParcel] = useState<Artifact[]>([])
  const [newListTitle, setNewListTitle] = useState<string | null>(null)
  const [newTurnTitle, setNewTurnTitle] = useState<string | null>(null)
  const [showPastAsks, setShowPastAsks] = useState(false)

  useEffect(() => {
    if (!parcelForm) return
    api.notes().then(setNotesForParcel).catch(() => {})
    api.artifacts().then(setArtsForParcel).catch(() => {})
  }, [!!parcelForm])

  if (!hearth) return <div className="hearth"><Empty title="Warming the Hearth…" /></div>

  const unseenSparks = hearth.sparks.filter((s) => s.to.toLowerCase() === myLow && !s.seenAt)
  const openAsks = hearth.asks.filter((a) => a.state === 'open')
  const settledAsks = hearth.asks.filter((a) => a.state === 'sealed')

  const submitAsk = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!askForm) return
    const opts = askForm.options.map((o) => o.trim()).filter(Boolean)
    if (opts.length < 2 || opts.length > 6) { useHub.getState().toast('Give between two and six choices.', 'error'); return }
    const r = await attempt(
      () => api.createHearthAsk({
        kind: askForm.kind,
        to: partner?.username,
        question: askForm.question.trim(),
        context: askForm.context.trim() || undefined,
        options: opts,
      }),
      askForm.kind === 'concord' ? 'Concord opened. Turn your key whenever you are ready.' : `Asked ${partner?.name ?? 'your partner'}.`,
    )
    if (r) { setAskForm(null); useHub.getState().refresh('hearth') }
  }

  const submitParcel = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!parcelForm) return
    const unlockAt = futureIso(parcelForm.lockMode, parcelForm.customUnlock)
    let ref: { kind: 'note' | 'artifact' | 'doc'; id: string; title?: string } | undefined
    let kind: HearthParcel['kind'] = 'letter'
    if (parcelForm.attachKind === 'note' && parcelForm.refId) {
      const n = notesForParcel.find((x) => x.id === parcelForm.refId)
      if (n) { kind = 'note'; ref = { kind: 'note', id: n.id, title: n.title } }
    } else if (parcelForm.attachKind === 'artifact' && parcelForm.refId) {
      const a = artsForParcel.find((x) => x.id === parcelForm.refId)
      if (a) { kind = 'artifact'; ref = { kind: 'artifact', id: a.id, title: a.title } }
    }
    const r = await attempt(
      () => api.sendHearthParcel({
        to: partner?.username,
        title: parcelForm.title.trim(),
        body: parcelForm.body.trim(),
        kind,
        ref,
        unlockAt,
      }),
      unlockAt ? `Wax-sealed until ${new Date(unlockAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : 'Sealed and left on the Hearth.',
    )
    if (r) {
      toll(310); cast({ verb: 'seal', silent: true })
      setParcelForm(null)
      useHub.getState().refresh('hearth')
    }
  }

  return (
    <div className="hearth">
      <PageHead
        icon="hearth"
        title="Hearth"
        term="hearth"
        sub={partner
          ? <>What the two of you share here: <Word id="concord">Concords</Word>, wax-sealed <Word id="parcel">Parcels</Word>, shared baskets, and everyday rituals.</>
          : 'Your household room. Add a second account under Settings → People so the two of you can share it.'}
      />

      {/* Household presence */}
      <section className="hearth-people" aria-label="Household">
        {hearth.people.map((p) => {
          const isSelf = p.username.toLowerCase() === myLow
          return (
            <div key={p.username} className="person-card plaque" data-pcolor={p.color || 'gilt'}>
              <PersonMedallion p={p} />
              <div className="person-body">
                <div className="person-head">
                  <h3 data-own>{p.name}</h3>
                  <small className="dim">{isSelf ? 'you' : p.online ? 'here now' : p.lastSeen ? `seen ${since(p.lastSeen)}` : 'not signed in yet'}</small>
                </div>
                {p.about && <p className="person-about" data-own>{p.about}</p>}
                {isSelf && editingStatus ? (
                  <form className="person-status-form" onSubmit={(e) => { e.preventDefault(); void saveStatus(statusDraft) }}>
                    <input autoFocus value={statusDraft} maxLength={140} placeholder="Where you are or what you're up to…" onChange={(e) => setStatusDraft(e.target.value)} />
                    <button className="primary tiny">Keep</button>
                    {p.statusText && <button type="button" className="ghost tiny" onClick={() => void saveStatus('')}>Clear</button>}
                    <button type="button" className="ghost tiny" onClick={() => setEditingStatus(false)}>Cancel</button>
                  </form>
                ) : (
                  <p className="person-status">
                    {p.statusText ? <span data-own>“{p.statusText}”</span> : <span className="dim">{isSelf ? 'No status line set' : 'Quiet right now'}</span>}
                    {isSelf && (
                      <button className="chip" onClick={() => { setStatusDraft(p.statusText ?? ''); setEditingStatus(true) }}>
                        {p.statusText ? 'update' : 'leave a line'}
                      </button>
                    )}
                  </p>
                )}
              </div>
            </div>
          )
        })}
        {hearth.people.length < 2 && owner && (
          <div className="person-card plaque">
            <span className="medallion" data-pcolor="rose"><Icon name="people" size={18} /></span>
            <div className="person-body">
              <h3>Invite your partner</h3>
              <p className="person-about">Create their account so they get their own private notes, Scriptorium shelf, Voice, and half of this Hearth.</p>
              <button className="chip" onClick={() => go('/settings/people')}>Add in Settings → People</button>
            </div>
          </div>
        )}
      </section>

      {/* Unseen sparks */}
      {unseenSparks.length > 0 && (
        <div className="sparks-unseen plaque" role="status">
          <Icon name="flame" size={20} className="gilt" />
          <ul>
            {unseenSparks.map((s) => (
              <li key={s.id}>
                <b data-own>{s.fromName || nameOf(s.from)}:</b> <span data-own>{s.message}</span> <time>{ago(s.createdAt)}</time>
              </li>
            ))}
          </ul>
          <button className="chip lit" onClick={async () => { await api.markHearthSparksSeen(); useHub.getState().refresh('hearth') }}>
            <Icon name="check" size={13} /> Mark seen
          </button>
        </div>
      )}

      {/* Quick spark bar */}
      {partner && (
        <div className="spark-bar plaque">
          <span className="eyebrow">Send a spark</span>
          {SPARK_PRESETS.map(([kind, label]) => (
            <button key={kind} type="button" className="chip" onClick={() => void sendSpark(kind, label)} data-own>{label}</button>
          ))}
          <form className="spark-custom" onSubmit={(e) => { e.preventDefault(); void sendSpark('custom', sparkText) }}>
            <input value={sparkText} maxLength={200} placeholder={`A quick line for ${partner.name}…`} onChange={(e) => setSparkText(e.target.value)} />
            {sparkText.trim() && <button className="primary tiny">Send</button>}
          </form>
        </div>
      )}

      {/* ── Questions & Blind Concords ─────────────────────────────────────── */}
      <h2 className="rule">
        <span>Questions & <Word id="concord" bare>Concords</Word>{openAsks.length ? ` · ${openAsks.length}` : ''}</span>
        <button className="chip" onClick={() => setAskForm(askForm ? null : { kind: 'concord', question: '', context: '', options: ['', '', ''] })}>
          <Icon name={askForm ? 'x' : 'plus'} size={13} /> {askForm ? 'Close' : 'Ask or start a Concord'}
        </button>
      </h2>

      {askForm && (
        <form className="hearth-compose plaque" onSubmit={submitAsk}>
          <div className="seg" role="group" aria-label="Kind of question">
            <button type="button" className={askForm.kind === 'concord' ? 'on' : ''} onClick={() => setAskForm({ ...askForm, kind: 'concord' })}>
              Two-key blind Concord
            </button>
            <button type="button" className={askForm.kind === 'ask' ? 'on' : ''} onClick={() => setAskForm({ ...askForm, kind: 'ask' })}>
              Direct question for {partner?.name ?? 'partner'}
            </button>
          </div>
          <small className="dim">
            {askForm.kind === 'concord'
              ? 'First click picks your #1 favourite; additional clicks mark others you’d happily agree to. Neither ballot is shown until both keys are turned.'
              : `Lays a decision card straight on ${partner?.name ?? 'your partner'}’s Altar and Hearth.`}
          </small>
          <label>
            <span>Question</span>
            <input autoFocus required value={askForm.question} placeholder="Where should we go Friday night?" onChange={(e) => setAskForm({ ...askForm, question: e.target.value })} />
          </label>
          <label>
            <span>Choices (2 to 6)</span>
            <div className="hearth-opts-edit">
              {askForm.options.map((opt, idx) => (
                <div key={idx} className="hearth-opt-row">
                  <input value={opt} placeholder={`Option ${idx + 1}`} onChange={(e) => { const next = [...askForm.options]; next[idx] = e.target.value; setAskForm({ ...askForm, options: next }) }} />
                  {askForm.options.length > 2 && (
                    <button type="button" className="ghost icon-btn" aria-label="Remove option" onClick={() => setAskForm({ ...askForm, options: askForm.options.filter((_, j) => j !== idx) })}>
                      <Icon name="x" size={13} />
                    </button>
                  )}
                </div>
              ))}
              {askForm.options.length < 6 && (
                <button type="button" className="chip" style={{ alignSelf: 'flex-start' }} onClick={() => setAskForm({ ...askForm, options: [...askForm.options, ''] })}>
                  <Icon name="plus" size={12} /> another choice
                </button>
              )}
            </div>
          </label>
          <label>
            <span>Context (optional)</span>
            <textarea rows={2} value={askForm.context} placeholder="Any details, links, or timing…" onChange={(e) => setAskForm({ ...askForm, context: e.target.value })} />
          </label>
          <div className="hearth-compose-acts">
            <button className="primary">{askForm.kind === 'concord' ? 'Open blind Concord' : 'Send question'}</button>
            <button type="button" className="ghost" onClick={() => setAskForm(null)}>Never mind</button>
          </div>
        </form>
      )}

      <div className="hearth-cards">
        {openAsks.map((a) => <AskCard key={a.id} a={a} meLow={myLow} self={selfPerson} partner={partner} nameOf={nameOf} />)}
        {!openAsks.length && !askForm && (
          <p className="dim">No open questions right now. Start a blind Concord next time neither of you wants to bias the other’s pick.</p>
        )}
        {settledAsks.length > 0 && (
          <div>
            <button className="ghost tiny" onClick={() => setShowPastAsks(!showPastAsks)}>
              {showPastAsks ? 'Hide sealed Concords & answers' : `Show ${settledAsks.length} sealed ${settledAsks.length === 1 ? 'Concord' : 'Concords & answers'}`}
            </button>
            {showPastAsks && <div className="hearth-cards" style={{ marginTop: 10 }}>
              {settledAsks.slice(0, 10).map((a) => <AskCard key={a.id} a={a} meLow={myLow} self={selfPerson} partner={partner} nameOf={nameOf} />)}
            </div>}
          </div>
        )}
      </div>

      {/* ── Wax-Sealed Parcels & Time Capsules ────────────────────────────── */}
      <h2 className="rule">
        <span>Wax-Sealed <Word id="parcel" bare>Parcels</Word>{hearth.parcels.length ? ` · ${hearth.parcels.length}` : ''}</span>
        <button className="chip" onClick={() => setParcelForm(parcelForm ? null : { title: '', body: '', attachKind: 'none', refId: '', lockMode: 'none', customUnlock: '' })}>
          <Icon name={parcelForm ? 'x' : 'seal'} size={13} /> {parcelForm ? 'Close' : 'Seal a Parcel'}
        </button>
      </h2>

      {parcelForm && (
        <form className="hearth-compose plaque" onSubmit={submitParcel}>
          <label>
            <span>Title on the envelope</span>
            <input autoFocus required value={parcelForm.title} placeholder="Open with your morning coffee…" onChange={(e) => setParcelForm({ ...parcelForm, title: e.target.value })} />
          </label>
          <label>
            <span>Letter inside</span>
            <textarea rows={4} value={parcelForm.body} placeholder="Write a note, paste a favorite quote, or explain what you tucked inside…" onChange={(e) => setParcelForm({ ...parcelForm, body: e.target.value })} />
          </label>
          <div className="hearth-compose-acts">
            <label style={{ flex: 1, minWidth: 190 }}>
              <span>Tuck something inside (optional)</span>
              <select value={parcelForm.attachKind} onChange={(e) => setParcelForm({ ...parcelForm, attachKind: e.target.value as any, refId: '' })}>
                <option value="none">Just my letter</option>
                <option value="note">An Orison note</option>
                <option value="artifact">An Epiphany page</option>
              </select>
            </label>
            {parcelForm.attachKind === 'note' && (
              <label style={{ flex: 2, minWidth: 220 }}>
                <span>Which note</span>
                <select required value={parcelForm.refId} onChange={(e) => setParcelForm({ ...parcelForm, refId: e.target.value })}>
                  <option value="">Choose a note…</option>
                  {notesForParcel.slice(0, 50).map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
                </select>
              </label>
            )}
            {parcelForm.attachKind === 'artifact' && (
              <label style={{ flex: 2, minWidth: 220 }}>
                <span>Which page</span>
                <select required value={parcelForm.refId} onChange={(e) => setParcelForm({ ...parcelForm, refId: e.target.value })}>
                  <option value="">Choose a page…</option>
                  {artsForParcel.slice(0, 50).map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="hearth-compose-acts">
            <label style={{ flex: 1, minWidth: 200 }}>
              <span>When may the seal be broken?</span>
              <select value={parcelForm.lockMode} onChange={(e) => setParcelForm({ ...parcelForm, lockMode: e.target.value as any })}>
                <option value="none">As soon as they see it</option>
                <option value="morning">Tomorrow morning (7:30 AM)</option>
                <option value="friday">Friday evening (6:00 PM)</option>
                <option value="custom">A specific date & hour…</option>
              </select>
            </label>
            {parcelForm.lockMode === 'custom' && (
              <label style={{ flex: 1, minWidth: 210 }}>
                <span>Unlock date & time</span>
                <input type="datetime-local" required value={parcelForm.customUnlock} onChange={(e) => setParcelForm({ ...parcelForm, customUnlock: e.target.value })} />
              </label>
            )}
          </div>
          <div className="hearth-compose-acts">
            <button className="primary"><Icon name="seal" size={14} /> Press the wax seal</button>
            <button type="button" className="ghost" onClick={() => setParcelForm(null)}>Never mind</button>
          </div>
        </form>
      )}

      {hearth.parcels.length > 0 ? (
        <div className="parcel-grid">
          {hearth.parcels.map((p) => <ParcelCard key={p.id} p={p} meLow={myLow} />)}
        </div>
      ) : !parcelForm && (
        <p className="dim">Leave a wax-sealed letter, passage, or page for your partner—ready now, or time-locked until an anniversary, trip, or morning coffee.</p>
      )}

      {/* ── Shared Baskets & Whose Turn ────────────────────────────────────── */}
      <div className="hearth-columns">
        <section>
          <h2 className="rule">
            <span>Shared Baskets</span>
            <button className="chip" onClick={() => setNewListTitle(newListTitle === null ? '' : null)}>
              <Icon name={newListTitle !== null ? 'x' : 'plus'} size={12} /> {newListTitle !== null ? 'Close' : 'New basket'}
            </button>
          </h2>
          {newListTitle !== null && (
            <form className="row-form plaque" style={{ padding: 12, marginBottom: 12, display: 'flex', gap: 8 }} onSubmit={async (e) => {
              e.preventDefault()
              if (!newListTitle.trim()) return
              if (await attempt(() => api.createHearthList({ title: newListTitle.trim() }), 'Basket ready.')) {
                setNewListTitle(null); useHub.getState().refresh('hearth')
              }
            }}>
              <input autoFocus required style={{ flex: 1 }} value={newListTitle} placeholder="Saturday market, Movies to watch, Trip packing…" onChange={(e) => setNewListTitle(e.target.value)} />
              <button className="primary">Create</button>
            </form>
          )}
          <div className="basket-list">
            {hearth.lists.map((l) => <BasketCard key={l.id} list={l} />)}
            {!hearth.lists.length && newListTitle === null && (
              <p className="dim">Shared checklists for groceries, errands, weekend ideas, or shows to watch together.</p>
            )}
          </div>
        </section>

        <section>
          <h2 className="rule">
            <span>Whose Turn</span>
            <button className="chip" onClick={() => setNewTurnTitle(newTurnTitle === null ? '' : null)}>
              <Icon name={newTurnTitle !== null ? 'x' : 'plus'} size={12} /> {newTurnTitle !== null ? 'Close' : 'New ritual'}
            </button>
          </h2>
          {newTurnTitle !== null && (
            <form className="row-form plaque" style={{ padding: 12, marginBottom: 12, display: 'flex', gap: 8 }} onSubmit={async (e) => {
              e.preventDefault()
              if (!newTurnTitle.trim()) return
              if (await attempt(() => api.createHearthTurn({ title: newTurnTitle.trim() }), 'Added to Whose Turn.')) {
                setNewTurnTitle(null); useHub.getState().refresh('hearth')
              }
            }}>
              <input autoFocus required style={{ flex: 1 }} value={newTurnTitle} placeholder="Morning coffee, Pick Friday dinner, Walk the dog…" onChange={(e) => setNewTurnTitle(e.target.value)} />
              <button className="primary">Add</button>
            </form>
          )}
          <div className="turn-list">
            {hearth.turns.map((t) => <TurnCard key={t.id} turn={t} meLow={myLow} peopleByUser={peopleByUser} />)}
            {!hearth.turns.length && newTurnTitle === null && (
              <p className="dim">Keep playful track of alternating rituals—picking the movie, making morning coffee, or walking the dog.</p>
            )}
          </div>
        </section>
      </div>

      {/* ── Shared Between Us across Miracle ───────────────────────────────── */}
      <h2 className="rule"><span>Shared across the hub</span></h2>
      <div className="hearth-shared-strip">
        <a className="shared-tile plaque" {...linkProps('/orison')}>
          <Icon name="orison" size={22} className="gilt" />
          <div>
            <b>Shared notes</b>
            <small>{hearth.sharedNotes.length} {hearth.sharedNotes.length === 1 ? 'note' : 'notes'} in Orison</small>
          </div>
        </a>
        <a className="shared-tile plaque" {...linkProps('/epiphany')}>
          <Icon name="epiphany" size={22} className="red" />
          <div>
            <b>Shared pages</b>
            <small>{hearth.sharedArtifacts.length} {hearth.sharedArtifacts.length === 1 ? 'page' : 'pages'} in Epiphany</small>
          </div>
        </a>
        <a className="shared-tile plaque" {...linkProps('/library')}>
          <Icon name="library" size={22} />
          <div>
            <b>Shared shelves & Marginalia</b>
            <small>Books & margin notes in the Scriptorium</small>
          </div>
        </a>
      </div>
      {(hearth.sharedNotes.length > 0 || hearth.sharedArtifacts.length > 0) && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {hearth.sharedNotes.slice(0, 6).map((n) => (
            <a key={n.id} className="chip" {...linkProps('/orison/' + n.id)}><Icon name="orison" size={12} /><span data-own>{n.title}</span></a>
          ))}
          {hearth.sharedArtifacts.slice(0, 6).map((a) => (
            <a key={a.id} className="chip" {...linkProps('/epiphany/' + a.id)}><Icon name="epiphany" size={12} /><span data-own>{a.title}</span></a>
          ))}
        </div>
      )}
    </div>
  )
}

function AskCard({ a, meLow, self, partner, nameOf }: { a: HearthAsk; meLow: string; self?: HearthPerson; partner?: HearthPerson; nameOf: (u?: string) => string }) {
  // First click = primary (#1 favourite); subsequent clicks = also acceptable
  const [picked, setPicked] = useState<number[]>([])
  const [note, setNote] = useState('')
  const mySubmitted = a.voted.some((u) => u.toLowerCase() === meLow)
  const partnerSubmitted = partner ? a.voted.some((u) => u.toLowerCase() === partner.username.toLowerCase()) : false
  const waitingOnMe = a.state === 'open' && (a.kind === 'concord' ? !mySubmitted : a.to?.toLowerCase() === meLow)

  const toggleOpt = (i: number) => {
    if (a.kind === 'ask') setPicked([i])
    else setPicked((old) => (old.includes(i) ? old.filter((x) => x !== i) : [...old, i]))
  }
  const sealBallot = async (choices = picked) => {
    if (!choices.length) return
    const [primary, ...also] = choices
    const r = await attempt(
      () => api.voteHearthAsk(a.id, a.kind === 'concord' ? { primary, also } : { chosen: primary, note: note.trim() || undefined }),
      a.kind === 'concord' ? 'Your key is turned.' : 'Answered.',
    )
    if (r) {
      toll(294); cast({ verb: 'seal', silent: true })
      setPicked([]); setNote('')
      useHub.getState().refresh('hearth', 'altar')
    }
  }
  const drawLot = async () => {
    const r = await attempt(() => api.drawHearthLot(a.id), 'The lot is drawn!')
    if (r) { toll(350); useHub.getState().refresh('hearth', 'altar') }
  }
  const [appealing, setAppealing] = useState(false)
  const [localSalon, setLocalSalon] = useState<HearthSalonVerdict | undefined>(() => (a as HearthAskWithSalon).salon)
  useEffect(() => {
    const incoming = (a as HearthAskWithSalon).salon
    if (incoming) setLocalSalon(incoming)
  }, [(a as HearthAskWithSalon).salon])
  const appealSalon = async () => {
    if (appealing) return
    setAppealing(true)
    const r = await attempt(() => api.appealHearthSalon(a.id), 'The Salon has rendered its verdict.')
    setAppealing(false)
    if (r) {
      if (r.salon) setLocalSalon(r.salon)
      toll(330); cast({ verb: 'reveal' })
      useHub.getState().refresh('hearth', 'altar')
    }
  }
  const out = a.outcome
  const salon = localSalon ?? (a as HearthAskWithSalon).salon

  return (
    <article className={`concord-card plaque ${waitingOnMe ? 'waiting-me' : ''}`}>
      <header>
        <span className="eyebrow">
          {a.kind === 'concord' ? <><Icon name="key" size={12} /> Blind Concord</> : <><Icon name="hearth" size={12} /> Question for {a.toName ?? nameOf(a.to)}</>}
          {' · '}from <span data-own>{a.fromName || nameOf(a.from)}</span>
        </span>
        <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          <time>{ago(a.createdAt)}</time>
          {a.from.toLowerCase() === meLow && (
            <button className="ghost icon-btn" title="Withdraw" aria-label="Withdraw" onClick={async () => { if (await attempt(() => api.deleteHearthAsk(a.id))) useHub.getState().refresh('hearth', 'altar') }}>
              <Icon name="x" size={13} />
            </button>
          )}
        </span>
      </header>
      <h3 data-own>{a.question}</h3>
      {a.context && <Md src={a.context} className="context" />}

      {a.kind === 'concord' && a.state === 'open' && (
        <div className="concord-keys">
          <span className={`key-pill ${mySubmitted ? 'turned' : ''}`}>
            <Icon name={mySubmitted ? 'check' : 'key'} size={12} />
            <span data-own>{self?.name ?? 'Your'}</span> key: {mySubmitted ? 'turned & sealed' : 'waiting'}
          </span>
          {partner && (
            <span className={`key-pill ${partnerSubmitted ? 'turned' : ''}`}>
              <Icon name={partnerSubmitted ? 'check' : 'key'} size={12} />
              <span data-own>{partner.name}’s</span> key: {partnerSubmitted ? 'turned & sealed' : 'waiting'}
            </span>
          )}
        </div>
      )}

      {waitingOnMe && (
        <>
          <div className="concord-choices">
            {a.options.map((opt, i) => {
              const rank = picked.indexOf(i)
              return (
                <button
                  key={i}
                  type="button"
                  className={`choice-pill ${rank >= 0 ? 'picked' : ''}`}
                  onClick={() => (a.kind === 'ask' ? void sealBallot([i]) : toggleOpt(i))}
                >
                  {a.kind === 'concord' && (rank === 0 ? <b className="gilt">★ #1</b> : rank > 0 ? <Icon name="check" size={13} /> : <Icon name="plus" size={13} />)}
                  <span data-own>{opt}</span>
                </button>
              )
            })}
          </div>
          <div className="concord-note-row">
            {a.kind === 'ask' && (
              <input value={note} maxLength={240} placeholder="Add a short note before clicking your answer (optional)…" onChange={(e) => setNote(e.target.value)} />
            )}
            {a.kind === 'concord' && (
              <>
                <small className="dim" style={{ flex: 1 }}>
                  {picked.length === 0 ? 'Click your #1 choice first; click any others you’d also enjoy.' : `★ #1: ${a.options[picked[0]]}${picked.length > 1 ? ` · also: ${picked.slice(1).map((x) => a.options[x]).join(', ')}` : ''}`}
                </small>
                <button className="primary" disabled={!picked.length} onClick={() => void sealBallot()}>
                  <Icon name="key" size={14} /> Turn my key & seal
                </button>
              </>
            )}
          </div>
        </>
      )}

      {a.state === 'open' && !waitingOnMe && (
        <p className="dim" style={{ marginTop: 6 }}>
          {a.kind === 'concord'
            ? `Your ballot is sealed (${a.myVote ? [a.options[a.myVote.primary], ...a.myVote.also.map((i) => a.options[i])].filter(Boolean).join(', ') : 'recorded'}). Both ballots reveal the moment ${partner?.name ?? 'your partner'} turns their key.`
            : `Waiting for ${a.toName ?? nameOf(a.to)} to answer.`}
        </p>
      )}

      {a.state === 'sealed' && (
        <>
          {out ? (
            <div className={`concord-outcome ${out.kind === 'split' ? 'split' : ''}`}>
              <b data-own>{out.summary}</b>
              {out.kind === 'split' && out.winner === undefined && (
                <div className="concord-split-acts">
                  <button className="chip lit" onClick={() => void drawLot()}>
                    Draw lots between our picks
                  </button>
                  {!salon && (
                    <button
                      type="button"
                      className="chip salon-appeal-btn"
                      data-wakes
                      disabled={appealing}
                      onClick={() => void appealSalon()}
                    >
                      <Icon name="bench" size={13} /> {appealing ? 'Convening the Salon…' : 'Appeal to the Salon'}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : a.chosen !== undefined ? (
            <div className="concord-outcome">
              <b data-own>{nameOf(a.answeredBy)} chose: {a.options[a.chosen]}</b>
              {a.chosenNote && <small style={{ display: 'block', marginTop: 4 }} data-own>“{a.chosenNote}”</small>}
            </div>
          ) : null}
          {salon && (
            <aside className="salon-card" aria-label="Verdict of the Salon">
              <header className="salon-head">
                <span className="salon-eyebrow">
                  <Icon name="seal" size={13} className="red" /> Verdict of the <Word id="salon" bare>Salon</Word>
                </span>
                <time>{ago(salon.at)}</time>
              </header>
              <div className="salon-cast" aria-label="Seated figures">
                {salon.cast.map((c) => (
                  <span key={c.id} className="salon-seat" data-own>{c.name}</span>
                ))}
              </div>
              <h4 className="salon-headline" data-own>{salon.headline}</h4>
              <p className="salon-verdict" data-own>{salon.verdict}</p>
              {salon.quote && (
                <blockquote className="salon-quote" data-own>“{salon.quote.replace(/^[“"]|[”"]$/g, '')}”</blockquote>
              )}
            </aside>
          )}
          {a.votes && (
            <div className="concord-ballots">
              {Object.entries(a.votes).map(([u, b]) => (
                <div key={u} className="ballot-box">
                  <b data-own>{nameOf(u)}</b>
                  <span data-own>★ {a.options[b.primary]}</span>
                  {b.also.length > 0 && <small style={{ display: 'block', marginTop: 3 }} data-own>Also happy with: {b.also.map((i) => a.options[i]).filter(Boolean).join(', ')}</small>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  )
}

function ParcelCard({ p, meLow }: { p: HearthParcel; meLow: string }) {
  const isRecipient = p.to.toLowerCase() === meLow
  const isSender = p.from.toLowerCase() === meLow
  const sealedForMe = isRecipient && !p.openedAt && !p.locked
  const openIt = async () => {
    const r = await attempt(() => api.openHearthParcel(p.id), 'The wax seal gives way.')
    if (r) {
      toll(330); cast({ verb: 'reveal' })
      useHub.getState().refresh('hearth', 'altar')
    }
  }
  const react = async (reaction: string) => {
    if (await attempt(() => api.reactHearthParcel(p.id, p.reaction === reaction ? '' : reaction))) {
      useHub.getState().refresh('hearth')
    }
  }

  return (
    <article className={`parcel-card plaque ${sealedForMe ? 'sealed-ready' : ''} ${p.locked ? 'locked' : ''}`}>
      <header>
        <span className="eyebrow">
          <Icon name="seal" size={12} className={sealedForMe ? 'red' : p.openedAt ? 'gilt' : ''} />
          {' '}From <span data-own>{p.fromName}</span> to <span data-own>{p.toName}</span>
        </span>
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <time>{ago(p.createdAt)}</time>
          <button className="ghost icon-btn" title="Remove parcel" aria-label="Remove parcel" onClick={async () => { if (await attempt(() => api.deleteHearthParcel(p.id))) useHub.getState().refresh('hearth', 'altar') }}>
            <Icon name="x" size={12} />
          </button>
        </span>
      </header>
      <h3 data-own>{p.title}</h3>

      {p.locked && p.unlockAt ? (
        <p className="dim">
          <Icon name="hour" size={14} /> Wax-sealed until <b>{new Date(p.unlockAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b> ({until(p.unlockAt)}).
        </p>
      ) : sealedForMe ? (
        <>
          <p className="dim">Sealed in red wax and waiting for your hand.</p>
          <button className="wax-seal-btn" onClick={() => void openIt()}>
            <Icon name="seal" size={15} /> Break the seal
          </button>
        </>
      ) : !p.openedAt && isSender ? (
        <>
          {p.body && <Md src={p.body} />}
          {p.ref && (
            <a className="parcel-ref" {...linkProps(p.ref.href)}>
              <Icon name={p.ref.kind === 'note' ? 'orison' : p.ref.kind === 'artifact' ? 'epiphany' : 'library'} size={14} />
              <span data-own>{p.ref.title}</span>
            </a>
          )}
          <small className="dim">Unopened — waiting on {p.toName}’s Hearth.</small>
        </>
      ) : (
        <>
          {p.body && <Md src={p.body} />}
          {p.ref && (
            <a className="parcel-ref" {...linkProps(p.ref.href)}>
              <Icon name={p.ref.kind === 'note' ? 'orison' : p.ref.kind === 'artifact' ? 'epiphany' : 'library'} size={14} />
              <span data-own>{p.ref.title}</span>
            </a>
          )}
          {isRecipient && !isSender ? (
            <div className="parcel-reactions">
              {REACTIONS.map((r) => (
                <button key={r} type="button" className={`chip ${p.reaction === r ? 'on' : ''}`} onClick={() => void react(r)} data-own>{r}</button>
              ))}
            </div>
          ) : p.reaction ? (
            <small className="gilt" data-own>{p.toName} left: {p.reaction}</small>
          ) : (
            <small className="dim">Opened {p.openedAt ? since(p.openedAt) : ''}</small>
          )}
        </>
      )}
    </article>
  )
}

function BasketCard({ list }: { list: HearthList }) {
  const [text, setText] = useState('')
  const doneCount = list.items.filter((i) => i.done).length
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    if (await attempt(() => api.addHearthItem(list.id, { text: text.trim() }))) {
      setText('')
      useHub.getState().refresh('hearth')
    }
  }
  return (
    <article className="basket plaque">
      <header>
        <h3 data-own>{list.title}</h3>
        {doneCount > 0 && (
          <button className="ghost tiny" onClick={async () => { if (await attempt(() => api.clearHearthDone(list.id))) useHub.getState().refresh('hearth') }}>
            Clear {doneCount} checked
          </button>
        )}
        <button className="ghost icon-btn" title="Delete basket" aria-label="Delete basket" onClick={async () => { if (await attempt(() => api.deleteHearthList(list.id), 'Basket removed.')) useHub.getState().refresh('hearth') }}>
          <Icon name="x" size={13} />
        </button>
      </header>
      {list.items.length > 0 && (
        <ul className="basket-items">
          {list.items.map((item) => (
            <li key={item.id} className={item.done ? 'done' : ''}>
              <button
                type="button"
                className="basket-check"
                aria-pressed={item.done}
                aria-label={item.text}
                onClick={async () => { if (await attempt(() => api.patchHearthItem(list.id, item.id, { done: !item.done }))) useHub.getState().refresh('hearth') }}
              >
                {item.done && <Icon name="check" size={12} />}
              </button>
              <span className="item-text" data-own>{item.text}</span>
              <small className="dim" data-own>{item.done && item.doneByName ? `✓ ${item.doneByName}` : item.addedByName}</small>
              <button type="button" className="ghost icon-btn" aria-label="Remove item" onClick={async () => { if (await attempt(() => api.deleteHearthItem(list.id, item.id))) useHub.getState().refresh('hearth') }}>
                <Icon name="x" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="basket-add" onSubmit={add}>
        <input value={text} maxLength={240} placeholder="Add an item…" onChange={(e) => setText(e.target.value)} />
        <button className="ghost" disabled={!text.trim()}><Icon name="plus" size={13} /> Add</button>
      </form>
    </article>
  )
}

function TurnCard({ turn, meLow, peopleByUser }: { turn: HearthTurn; meLow: string; peopleByUser: Map<string, HearthPerson> }) {
  const [note, setNote] = useState('')
  const up = turn.nextUp ? peopleByUser.get(turn.nextUp.toLowerCase()) : undefined
  const isMine = turn.nextUp?.toLowerCase() === meLow
  const totalTurns = Object.values(turn.counts).reduce((sum, n) => sum + n, 0)
  const take = async () => {
    const r = await attempt(() => api.takeHearthTurn(turn.id, note.trim() || undefined), 'Turn logged!')
    if (r) {
      setNote('')
      useHub.getState().refresh('hearth')
    }
  }
  return (
    <article className="turn-card plaque">
      <div className="turn-head">
        <h3 data-own>{turn.title}</h3>
        <small className="dim">{totalTurns} {totalTurns === 1 ? 'turn' : 'turns'}</small>
        <button className="ghost icon-btn" title="Remove ritual" aria-label="Remove ritual" onClick={async () => { if (await attempt(() => api.deleteHearthTurn(turn.id))) useHub.getState().refresh('hearth') }}>
          <Icon name="x" size={13} />
        </button>
      </div>
      <div className={`turn-up ${isMine ? 'mine' : ''}`}>
        <PersonMedallion p={up} small />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b><span data-own>{isMine ? 'Your turn next' : turn.nextUpName ? `${turn.nextUpName}’s turn next` : 'Anyone can take the first turn'}</span></b>
          {turn.lastByName && (
            <small style={{ display: 'block' }}>
              Last: <span data-own>{turn.lastByName}</span> {turn.lastAt ? since(turn.lastAt) : ''}
              {turn.lastNote ? <span data-own>{` · “${turn.lastNote}”`}</span> : ''}
            </small>
          )}
        </div>
      </div>
      <div className="turn-acts">
        <input value={note} maxLength={140} placeholder="Optional note…" onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void take() } }} />
        <button className={isMine ? 'primary' : ''} onClick={() => void take()}>
          I got this one
        </button>
      </div>
    </article>
  )
}
