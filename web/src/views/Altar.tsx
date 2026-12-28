import { KeepNote, KeepWork, keptWord, noCode } from './KeepWork'
import { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react'
import { api, WAITING, type Errand, type Petition, type PulseSnapshot, type Share, type VigilFinding, type Watchtower } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { MOD, term } from '../lexicon'
import { gist, Md } from '../md'
import { usePrefs } from '../prefs'
import { go, linkProps } from '../router'
import { Empty, FeedLine, State } from '../shell'
import { HoldSeal, Icon, Ophan, Script, Sigil, type SealNode } from '../sigils'
import { plain } from '../skin'
import { ago, attempt, choirSays, hearthWaitingCount, isHubOwner, since, useHub, worksHere } from '../store'
import { errandProgress, fraction, Orrery, type Focus, type Quarter } from './altar/Orrery'
import { Votives, type Votive } from './altar/Votives'
import { Mine } from './World'
import { sealVisual, SealVisualAssay, SecondReader, until } from './parts'
import { FindingLine, KIND, ORDER } from './Vigil'
import { claim } from '../goals/logic'
import { GoalsAsking, useWaitingGoals } from './goals/GoalsRoom'
import '../altar.css'
import '../hearth.css'

const NO_FINDINGS: VigilFinding[] = []

/** Pages that have an address outside the tailnet right now. Shown on the Altar so an open door is never forgotten. */
function Outside() {
  const tick = useHub((s) => s.tick.artifact ?? 0)
  const owner = useHub((s) => isHubOwner(s.me))
  const [list, setList] = useState<Share[]>([])
  const load = () => { if (!owner) return; api.shares().then(setList).catch(() => setList([])) }
  useEffect(load, [tick, owner])
  if (!owner || !list.length) return null
  return (
    <>
      <h2 className="rule"><span>Open to the outside · {list.length}</span><small>anyone with the address can open {list.length === 1 ? 'this page' : 'these pages'}</small></h2>
      <div className="plaque outside"><ul>{list.map((x) => (
        <li key={x.artifact}>
          <div><a {...linkProps('/epiphany/' + x.artifact)} data-own>{x.title}</a>
            <small>{x.ready === false ? `${WAITING.replace(/^W/, 'w')} · closes ${until(x.expiresAt)}` : `closes ${until(x.expiresAt)} · opened ${x.hits} ${x.hits === 1 ? 'time' : 'times'}${x.held ? ` · ${x.held} held for you` : ''}`}</small></div>
          <button className="ghost" onClick={() => void navigator.clipboard?.writeText(x.url).then(() => useHub.getState().toast('Copied.'), () => {})}>Copy link</button>
          {owner && <button className="ghost" onClick={async () => { if (await attempt(() => api.unshareArtifact(x.artifact), 'The link is closed. Its address no longer answers.')) load() }}>Close</button>}
        </li>
      ))}</ul></div>
    </>
  )
}
const CORE = ['sigil', 'shewstone', 'scroll', 'host', 'ophanim', 'choir', 'ark']
const worst = (ws: Watchtower[]): SealNode['status'] => ws.some((w) => w.status === 'down') ? 'down' : ws.some((w) => w.status === 'warn') ? 'warn' : ws.length ? 'ok' : 'unknown'
/** The eight offices of the day, as the hours are kept: each is three hours long and midnight begins the first. */
const OFFICES = ['The Midnight Office', 'Matins', 'The First Hour', 'The Third Hour', 'The Sixth Hour', 'The Ninth Hour', 'Vespers', 'Compline']

export function Altar() {
  const altar = useHub((s) => s.altar)
  const hearth = useHub((s) => s.hearth)
  const plugins = useHub((s) => s.plugins)
  const choir = useHub((s) => s.choir)
  const live = useHub((s) => s.live)
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const myUsername = me?.user?.username ?? me?.actor.id ?? ''
  const errands = useHub((s) => s.errands)
  const [gone, setGone] = useState<Record<string, number>>({})
  const [leaving, setLeaving] = useState<Record<string, number>>({})
  const [picked, setPicked] = useState<Focus | null>(null)
  const [hover, setHover] = useState<Focus | null>(null)
  const initiated = usePrefs((s) => s.initiated)
  const feed = useHub((s) => s.feed)

  // A card that is leaving stays where it was until it has gone, even if the hub has already dropped it.
  const held = useRef<Record<string, Petition>>({})
  const order = useRef<string[]>([])
  const now = altar?.petitions ?? []
  const all = Object.keys(held.current).some((id) => !now.some((p) => p.id === id))
    ? [...order.current.map((id) => now.find((p) => p.id === id) ?? held.current[id]).filter((p): p is Petition => !!p), ...now.filter((p) => !order.current.includes(p.id))]
    : now
  order.current = all.map((p) => p.id)
  const petitions = all.filter((p) => gone[p.id] === undefined)
  const allReviews = altar?.reviews ?? []
  // finished work of a goal shows once, under its goal; errands of no goal keep their own place
  const goalRows = useWaitingGoals()
  const { under: goalReviews, loose: reviews } = useMemo(() => claim(goalRows, allReviews), [goalRows, allReviews])
  const hearthWait = hearthWaitingCount(hearth, myUsername)
  const waiting = petitions.filter((p) => leaving[p.id] === undefined).length + allReviews.length + hearthWait
  // What the Vigil noticed while you were away. A second look at finished work rides on its review card instead.
  const allFound = useHub((s) => s.vigil?.findings) ?? NO_FINDINGS
  // What the Vigil already put to you as a card is answered on the card, not listed a second time.
  const found = useMemo(() => allFound.filter((f) => !f.card), [allFound])
  const looks = found.filter((f) => f.kind === 'risk' && reviews.some((e) => e.id === f.errand))
  const left = found.filter((f) => !looks.includes(f)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

  /** `i` is the option chosen, or DISMISSED when the card is put down, with or without words. */
  const answer = async (p: Petition, i: number, from?: Element | null, reply?: string) => {
    if (leaving[p.id] !== undefined) return
    held.current[p.id] = p
    // The card burns away from the choice you pressed.
    const card = document.querySelector<HTMLElement>(`[data-petition="${p.id}"]`), b = card?.getBoundingClientRect(), o = (from ?? card?.querySelector(`.option:nth-child(${i + 1})`))?.getBoundingClientRect()
    if (card && b && o) { card.style.setProperty('--bx', `${(o.left + Math.min(o.width / 2, 60) - b.left).toFixed(0)}px`); card.style.setProperty('--by', `${(o.top + o.height / 2 - b.top).toFixed(0)}px`) }
    // The request leaves at once. What you see is the answer being carried to the Seal while the card lets go.
    setLeaving((g) => ({ ...g, [p.id]: i }))
    if (i === DISMISSED) cast(reply ? { verb: 'send', from: from ?? undefined, to: 'seal', sigil: 'dismiss' } : { verb: 'banish', from: card ?? undefined })
    else if (p.undoable) cast({ verb: 'send', from: from ?? undefined, to: 'seal', sigil: p.options[i].label })
    const t = window.setTimeout(() => { delete held.current[p.id]; setGone((g) => ({ ...g, [p.id]: i })) }, 620)
    const r = await attempt(() => (i === DISMISSED ? api.dismissPetition(p.id, reply) : api.answer(p.id, i)))
    if (!r) { clearTimeout(t); delete held.current[p.id]; setGone((g) => { const n = { ...g }; delete n[p.id]; return n }); setLeaving((g) => { const n = { ...g }; delete n[p.id]; return n }) }
    else if (i === DISMISSED) dismissed(p.id, reply)
    else if (!p.undoable) useHub.getState().toast(`Sealed: ${p.options[i].label}`, 'seal')
  }

  // 1–4 answer the first petition when the step can be undone. The undoable-never kind needs a held press.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName) || e.metaKey || e.ctrlKey || e.altKey || useHub.getState().palette || usePrefs.getState().touring) return
      const p = petitions.find((x) => leaving[x.id] === undefined), i = Number(e.key) - 1
      if (p && p.undoable && i >= 0 && i < p.options.length) void answer(p, i, document.querySelector(`[data-petition="${p.id}"] .option:nth-child(${i + 1}) button`))
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  const { core, plug, voice } = useMemo(() => {
    const towers = altar?.watchtowers ?? []
    const byId = new Map(plugins.map((p) => [p.id, p]))
    const st = (id: string): SealNode['status'] => {
      if (id === 'shewstone') return 'ok'
      if (id === 'scroll') return live ? 'ok' : 'warn'
      if (id === 'choir') return choir?.current ? 'busy' : choir ? (choir.reachable ? 'ok' : 'warn') : 'unknown'
      if (id === 'ophanim' && errands.some((e) => e.state === 'working')) return 'busy'
      const p = byId.get(id)
      return p ? (p.status === 'ok' ? 'ok' : p.status === 'degraded' ? 'warn' : p.status === 'down' ? 'down' : 'unknown') : 'unknown'
    }
    const hint: Record<string, string> = {
      sigil: me ? `you are ${me.actor.name ?? me.actor.id}` : '', scroll: live ? 'live' : 'reconnecting',
      choir: choir ? `${choirSays(choir)}${choir.current ? ' · ' + choir.current.label : ''}` : '', ophanim: `${errands.filter((e) => e.state === 'working').length} errands working`,
    }
    const core = CORE.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), status: st(id), hint: hint[id] }))
    const plug = plugins.filter((p) => p.kind !== 'core').sort((a, b) => (a.kind === 'private' ? -1 : 1) - (b.kind === 'private' ? -1 : 1)).slice(0, 5)
      .map((p) => ({ id: p.id, label: p.name.split(/[ +]/)[0], status: (p.enabled ? worst(towers.filter((w) => w.plugin === p.id)) === 'unknown' ? (p.status === 'ok' ? 'ok' : p.status === 'down' ? 'down' : 'warn') : worst(towers.filter((w) => w.plugin === p.id)) : 'unknown') as SealNode['status'], hint: p.enabled ? p.status : 'off' }))
    return { core, plug, voice: { id: 'voice', label: 'The Voice', status: 'ok' as const, hint: 'speak to it' } }
  }, [altar, plugins, choir, live, me, errands])

  const today = new Date(), hour = today.getHours()
  const greeting = hour < 5 ? 'The Vigil keeps watch' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const date = today.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })

  // One candle for each thing that waits: what cannot be undone first, then petitions, finished work, and what the Vigil left.
  const votives = useMemo<Votive[]>(() => [
    ...petitions.filter((p) => leaving[p.id] === undefined).sort((a, b) => Number(a.undoable) - Number(b.undoable)).map((p) => ({ id: `petition:${p.id}`, kind: p.undoable ? 'petition' as const : 'grave' as const, title: p.question, at: p.createdAt, word: p.undoable ? 'Petition' : 'Cannot be undone' })),
    ...allReviews.map((e) => ({ id: `review:${e.id}`, kind: 'review' as const, title: e.title, at: e.seal?.sealedAt ?? e.updatedAt, word: 'Ready for your eye' })),
    ...left.slice(0, 4).map((f) => ({ id: `finding:${f.id}`, kind: 'finding' as const, title: f.title, at: f.createdAt, word: KIND[f.kind].label })),
  ], [petitions.map((p) => p.id).join(), Object.keys(leaving).join(), allReviews, left])

  const shownFocus = hover ?? picked
  const pick = (f: Focus) => {
    const same = picked && picked.kind === f.kind && JSON.stringify(focusKey(picked)) === JSON.stringify(focusKey(f))
    cast({ verb: 'reveal', silent: !!same })
    setPicked(same ? null : f)
  }

  return (
    <div className={`altar ${waiting ? 'asked' : 'still'}`}>
      <section className="altar-main">
        <header className="altar-head">
          <p className="altar-date"><Script text={date} size={11} /><span className="office">{OFFICES[Math.floor(hour / 3)]}</span><time dateTime={today.toISOString().slice(0, 10)}>{date}</time></p>
          <h1>{greeting}{me?.actor.name ? `, ${me.actor.name.split(/[ @]/)[0].replace(/^./, (c) => c.toUpperCase())}` : ''}.</h1>
          <p className="lede">
            {waiting ? <><b className="red">{waiting}</b> {waiting === 1 ? 'thing waits' : 'things wait'} on you. Everything else is in hand.</> : 'Nothing asks for you. Everything is in hand.'}
          </p>
          <Votives items={votives} />
          {/* The invocation, at the brow of the Altar: the one place to say what you want. */}
          <button className="threshold" onClick={() => useHub.setState({ palette: true })} aria-label="Open the invocation">
            <Icon name="search" size={17} /><span>Speak, and it is done: go somewhere, find, ask, do</span><kbd>{MOD} K</kbd>
          </button>
        </header>

        {!initiated && (
          <div className="welcome plaque">
            <Sigil name="welcome to miracle" size={52} draw />
            <div>
              <h3>New here?</h3>
              <p>The names are strange on purpose, and each one explains itself. A one-minute walk shows where everything is and how work moves.</p>
              <div className="acts">
                <button className="primary" onClick={() => usePrefs.getState().tour(true)}>Walk the initiation</button>
                <button onClick={() => { usePrefs.getState().tour(false); go('/lexicon') }}>Read the Lexicon</button>
                <button className="ghost" onClick={() => usePrefs.getState().tour(false)}>I know my way</button>
              </div>
            </div>
          </div>
        )}

        {petitions.map((p, n) => <PetitionCard key={p.id} p={p} first={n === 0} leaving={leaving[p.id]} onAnswer={(i, from) => void answer(p, i, from)} onDismiss={(reply, from) => void answer(p, DISMISSED, from, reply)} />)}
        <HearthWaitingOnAltar myUsername={myUsername} />
        {Object.entries(gone).length > 0 && petitions.length === 0 && allReviews.length === 0 && hearthWait === 0 && <div className="sealed-all"><Icon name="seal" size={28} /> All sealed.</div>}
        {altar && !waiting && <AtRest />}

        <GoalsAsking rows={goalRows} reviews={goalReviews} />
        <Mine />

        <Outside />

        {reviews.length > 0 && <h2 className="rule"><span>Ready for your eye</span></h2>}
        {reviews.map((e) => <ReviewCard key={e.id} e={e} look={looks.find((f) => f.errand === e.id)} />)}

        {owner && left.length > 0 && (
          <>
            <h2 className="rule"><span>Left by <Word id="vigil" bare>the Vigil</Word> · {left.length}</span><a className="chip" {...linkProps('/vigil')}>read them all</a></h2>
            <ul className="plaque vg-left">{left.slice(0, 4).map((f) => <FindingLine key={f.id} f={f} />)}</ul>
            {left.length > 4 && <p className="dim vg-more">and {left.length - 4} more on <a {...linkProps('/vigil')}>the Vigil</a>.</p>}
          </>
        )}

        {altar && altar.digest.lines.length > 0 && (
          <>
            <h2 className="rule"><span>While you were away</span><button className="ghost tiny" onClick={() => void api.altarSeen().then(() => useHub.getState().refresh('altar'))}>mark read</button></h2>
            <ol className="feed plaque">{altar.digest.lines.map((e) => <FeedLine key={e.id} e={e} />)}</ol>
          </>
        )}
        {!altar && <Empty title="Reading the Scroll…" />}
      </section>

      <aside className="altar-side">
        {owner ? (
          <>
            <div className="seal-wrap">
              <Orrery core={core} plugins={plug} voice={voice} errands={errands} feed={feed} towers={altar?.watchtowers ?? []} since={altar?.digest.lines.length ? altar.digest.since : undefined}
                thinking={choir?.current?.lane} heat={waiting} picked={picked} onFocus={setHover} onPick={pick} />
            </div>
            <Caption f={shownFocus} />
            {picked && <Inspect f={picked} onClose={() => setPicked(null)} />}
            <Watchtowers towers={altar?.watchtowers ?? []} hot={shownFocus?.kind === 'quarter' ? shownFocus.group : undefined} />
          </>
        ) : (
          <HouseholdAltarSide myUsername={myUsername} />
        )}
      </aside>
    </div>
  )
}

const focusKey = (f: Focus) => f.kind === 'node' ? f.node.id : f.kind === 'errand' ? f.errand.id : f.kind === 'hour' ? f.at : f.group
const QUARTER_NAME: Record<Quarter, string> = { host: 'East · the machine', models: 'South · the models', tunnels: 'West · the ways out', plugins: 'North · the plugins' }
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** What the hand is resting on, said in two lines. It keeps its height so nothing below it moves. */
function Caption({ f }: { f: Focus | null }) {
  let title: React.ReactNode, detail: React.ReactNode
  if (!f) { title = <Word id="seal-of-miracle" bare>The Seal of Miracle</Word>; detail = plain ? 'Every part of the hub, the tasks running around it, and the last 24 hours on the outer ring. Point at anything to see what it is.' : 'Every part of the hub, the errands in flight around it, and the last day on the rope. Rest on anything to ask what it is.' }
  else if (f.kind === 'node') { const t = term(NODE_TERM[f.node.id] ?? ''); title = <>{t?.name ?? f.node.label}{t && <em>{t.plain}</em>}</>; detail = `${STATUS_WORD[f.node.status]}${f.node.hint ? ` · ${f.node.hint}` : ''}` }
  else if (f.kind === 'errand') { const e = f.errand; title = <span data-own>{e.title}</span>; detail = `${e.state.replace('_', ' ')} · ${e.worker}${e.state === 'working' ? ` · ${Math.round(errandProgress(e) * 100)}%` : ''}${e.progress?.doing ? ` · ${e.progress.doing}` : e.summary ? ` · ${gist(e.seal?.diffSummary ?? e.summary)}` : ''}` }
  else if (f.kind === 'hour') { title = <>{clock(f.at)}<em>{since(new Date(f.at).toISOString())}</em></>; detail = f.events.length === 1 ? f.events[0].summary : `${f.events.length} things: ${f.events.slice(0, 2).map((e) => e.summary.replace(/\.$/, '')).join('; ')}${f.events.length > 2 ? '…' : '.'}` }
  else { title = QUARTER_NAME[f.group]; detail = f.towers.length ? f.towers.map((w) => `${w.label} ${w.value ?? w.status}`).join(' · ') : 'No watch is kept here.' }
  return <p className={`or-caption ${f ? 'on' : ''} ${f ? 'k-' + f.kind : ''}`} aria-live="polite"><b>{title}</b><span data-own={!f || f.kind === 'hour' || f.kind === 'errand' ? '' : undefined}>{detail}</span></p>
}

/** Ask the instrument what something is and it answers in place, with the way there. */
function Inspect({ f, onClose }: { f: Focus; onClose: () => void }) {
  if (f.kind === 'node') return <SealInspect n={f.node} onClose={onClose} />
  if (f.kind === 'errand') {
    const e = f.errand, pct = Math.round(errandProgress(e) * 100)
    return (
      <div className="seal-inspect plaque" data-entity={`errand:${e.id}`}>
        <Ophan state={e.state} cloud={!worksHere(e.worker)} spent={errandProgress(e)} size={46} />
        <div>
          <h3><span data-own>{e.title}</span><State s={e.state} /></h3>
          <p>{e.progress?.doing ?? (gist(e.seal?.diffSummary ?? e.summary) || 'An errand in flight.')}<em> {e.worker}{e.model ? ` (${e.model})` : ''} · {e.spent.minutes} of {e.budget.minutes} minutes{e.state === 'working' ? ` · ${pct}%` : ''}.</em></p>
          <div className="acts"><button className="chip" onClick={() => go('/errands/' + e.id)}>open the errand</button><button className="chip" onClick={onClose}>close</button></div>
        </div>
      </div>
    )
  }
  if (f.kind === 'hour') return (
    <div className="seal-inspect plaque hour">
      <div>
        <h3>{clock(f.at - 10 * 60_000)} to {clock(f.at + 10 * 60_000)}<button className="chip" onClick={onClose}>close</button></h3>
        <ol className="feed">{f.events.slice(0, 6).map((e) => <FeedLine key={e.id} e={e} />)}</ol>
      </div>
    </div>
  )
  return null
}

/** Nothing waits: the Altar offers what is worth doing next instead of standing empty. */
function AtRest() {
  const owner = useHub((s) => isHubOwner(s.me))
  const projects = useHub((s) => s.projects)
  const working = useHub((s) => s.errands.filter((e) => e.state === 'working').length)
  const found = useHub((s) => s.vigil?.findings.length ?? 0)
  const next = projects.find((p) => p.status !== 'archived' && p.stats.leaves > p.stats.done)
  const rites: { icon: string; title: string; hint: string; to?: string; run?: () => void }[] = owner
    ? [
        { icon: 'orison', title: 'Open today’s note', hint: 'Write what is on your mind', run: () => void api.today().then((n) => go('/orison/' + n.id)) },
        next ? { icon: 'labors', title: `Go on with ${next.name}`, hint: next.trees?.find((t) => t.stage === 'going')?.title ?? `${next.stats.done} of ${next.stats.leaves} steps done`, to: '/labors/' + next.id } : { icon: 'hearth', title: 'Visit the Hearth', hint: 'Concords, Parcels & shared baskets', to: '/hearth' },
        working ? { icon: 'errands', title: 'Watch the work', hint: `${working} ${working === 1 ? 'errand is' : 'errands are'} turning`, to: '/errands' } : found ? { icon: 'vigil', title: 'Read what the Vigil left', hint: `${found} ${found === 1 ? 'finding' : 'findings'}`, to: '/vigil' } : { icon: 'voice', title: 'Speak to the Voice', hint: 'Say what you want done', to: '/voice/voice' },
      ]
    : [
        { icon: 'orison', title: 'Open today’s note', hint: 'Write what is on your mind', run: () => void api.today().then((n) => go('/orison/' + n.id)) },
        { icon: 'hearth', title: 'Visit the Hearth', hint: 'Concords, Parcels & shared baskets', to: '/hearth' },
        { icon: 'voice', title: 'Speak to the Voice', hint: 'Your private assistant', to: '/voice/voice' },
      ]
  return (
    <div className="at-rest">
      {rites.map((r) => (
        <button key={r.title} className="plaque rest-rite" onClick={() => { cast({ verb: 'send', to: r.to ? 'rail:' + r.to.split('/')[1] : 'rail:orison', sigil: r.title }); r.run ? r.run() : go(r.to!) }}>
          <Sigil name={r.title} size={40} /><span><b><Icon name={r.icon} size={15} />{r.title}</b><small>{r.hint}</small></span>
        </button>
      ))}
    </div>
  )
}

function HearthWaitingOnAltar({ myUsername }: { myUsername: string }) {
  const hearth = useHub((s) => s.hearth)
  if (!hearth || !myUsername) return null
  const low = myUsername.toLowerCase()
  const nameOf = (u?: string) => hearth.people.find((p) => p.username.toLowerCase() === u?.toLowerCase())?.name ?? u ?? 'Partner'
  const sparks = hearth.sparks.filter((s) => s.to.toLowerCase() === low && !s.seenAt)
  const asks = hearth.asks.filter((a) => a.state === 'open' && (a.kind === 'concord' ? !a.voted.some((u) => u.toLowerCase() === low) : a.to?.toLowerCase() === low))
  const parcels = hearth.parcels.filter((p) => p.to.toLowerCase() === low && !p.openedAt && !p.locked)
  if (!sparks.length && !asks.length && !parcels.length) return null
  return (
    <div className="altar-hearth-cards">
      {sparks.length > 0 && (
        <div className="sparks-unseen plaque">
          <Icon name="hearth" size={20} className="gilt" />
          <ul>
            {sparks.map((s) => <li key={s.id}><b data-own>{nameOf(s.from)}:</b> <span data-own>{s.message}</span> <time>{ago(s.createdAt)}</time></li>)}
          </ul>
          <button className="chip lit" onClick={async () => { await api.markHearthSparksSeen(); useHub.getState().refresh('hearth') }}><Icon name="check" size={12} /> Seen</button>
          <a className="chip" {...linkProps('/hearth')}>Reply on the Hearth</a>
        </div>
      )}
      {asks.map((a) => (
        <article key={a.id} className="petition plaque">
          <header>
            <span className="eyebrow"><Icon name="hearth" size={13} /> {a.kind === 'concord' ? 'Blind Concord' : 'From ' + nameOf(a.from)}</span>
            <time>{ago(a.createdAt)}</time>
          </header>
          <h2 data-own>{a.question}</h2>
          <p className="dim">
            {a.kind === 'concord'
              ? `${nameOf(a.from)} started a two-key Concord (${a.options.length} choices). Turn your key on the Hearth to reveal where you agree.`
              : `${nameOf(a.from)} left a question for you on the Hearth.`}
          </p>
          <div className="acts" style={{ marginTop: 10 }}>
            <button className="primary" onClick={() => go('/hearth')}>
              <Icon name={a.kind === 'concord' ? 'key' : 'hearth'} size={14} /> {a.kind === 'concord' ? 'Turn your key on the Hearth' : 'Answer on the Hearth'}
            </button>
          </div>
        </article>
      ))}
      {parcels.map((p) => (
        <article key={p.id} className="parcel-card sealed-ready plaque">
          <header>
            <span className="eyebrow"><Icon name="seal" size={13} className="red" /> Wax-sealed Parcel from <span data-own>{nameOf(p.from)}</span></span>
            <time>{ago(p.createdAt)}</time>
          </header>
          <h3 data-own>{p.title}</h3>
          <button className="wax-seal-btn" onClick={() => go('/hearth')}>
            <Icon name="seal" size={14} /> Open on the Hearth
          </button>
        </article>
      ))}
    </div>
  )
}

function HouseholdAltarSide({ myUsername }: { myUsername: string }) {
  const hearth = useHub((s) => s.hearth)
  const low = myUsername.toLowerCase()
  const partner = hearth?.people.find((p) => p.username.toLowerCase() !== low)
  const myTurns = (hearth?.turns ?? []).filter((t) => t.nextUp?.toLowerCase() === low)
  const [pulse, setPulse] = useState<PulseSnapshot | null>(null)
  const [newFocus, setNewFocus] = useState('')
  useEffect(() => { api.pulse().then(setPulse).catch(() => {}) }, [])

  const saveFocus = async (items: Parameters<typeof api.setPulseFocus>[0]) => {
    const r = await attempt(() => api.setPulseFocus(items))
    if (r && pulse) setPulse({ ...pulse, focus: r.items })
  }

  return (
    <div className="altar-household">
      {partner && (
        <div className="person-card plaque" data-pcolor={partner.color || 'ember'}>
          <span className="medallion" data-pcolor={partner.color || 'ember'}>
            <span data-own>{(partner.name || partner.username)[0]?.toUpperCase()}</span>
            <i className={`presence ${partner.online ? 'on' : ''}`} aria-hidden />
          </span>
          <div className="person-body">
            <div className="person-head">
              <h3 data-own>{partner.name}</h3>
              <small className="dim">{partner.online ? 'here now' : partner.lastSeen ? `seen ${since(partner.lastSeen)}` : ''}</small>
            </div>
            {partner.statusText ? <p className="person-status" data-own>“{partner.statusText}”</p> : partner.about ? <p className="person-about" data-own>{partner.about}</p> : null}
            <div style={{ marginTop: 8 }}>
              <a className="chip" {...linkProps('/hearth')}><Icon name="hearth" size={12} /> Open the Hearth</a>
            </div>
          </div>
        </div>
      )}

      <div className="focus-card plaque">
        <h3><Icon name="check" size={16} className="gilt" /> Today’s focus</h3>
        {pulse && pulse.focus.length > 0 ? (
          <ul className="focus-list">
            {pulse.focus.map((f) => (
              <li key={f.id} className={f.done ? 'done' : ''}>
                <button
                  type="button"
                  className="basket-check"
                  aria-pressed={f.done}
                  onClick={() => void saveFocus(pulse.focus.map((x) => (x.id === f.id ? { ...x, done: !x.done } : x)))}
                >
                  {f.done && <Icon name="check" size={12} />}
                </button>
                <span style={{ flex: 1 }} data-own>{f.text}</span>
                <button
                  type="button"
                  className="ghost icon-btn"
                  aria-label="Remove"
                  onClick={() => void saveFocus(pulse.focus.filter((x) => x.id !== f.id))}
                >
                  <Icon name="x" size={11} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dim" style={{ fontSize: '.86rem' }}>Keep up to a few gentle priorities here for today—yours alone.</p>
        )}
        <form className="basket-add" onSubmit={(e) => {
          e.preventDefault()
          if (!newFocus.trim()) return
          const cur = pulse?.focus ?? []
          void saveFocus([...cur, { text: newFocus.trim(), done: false }])
          setNewFocus('')
        }}>
          <input value={newFocus} placeholder="Add to today…" onChange={(e) => setNewFocus(e.target.value)} />
          <button className="ghost" disabled={!newFocus.trim()}><Icon name="plus" size={13} /></button>
        </form>
      </div>

      {myTurns.length > 0 && (
        <div className="focus-card plaque">
          <h3><Icon name="hearth" size={16} className="red" /> Up next for you</h3>
          <ul className="focus-list">
            {myTurns.map((t) => (
              <li key={t.id}>
                <span style={{ flex: 1 }} data-own>{t.title}</span>
                <a className="chip" {...linkProps('/hearth')}>Take turn</a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

const NODE_TERM: Record<string, string> = { sigil: 'sigil', shewstone: 'shewstone', scroll: 'scroll', host: 'plugins', ophanim: 'ophanim', choir: 'choir', ark: 'ark', voice: 'the-voice' }
const NODE_TO: Record<string, string> = { voice: '/voice/voice', ophanim: '/errands', scroll: '', shewstone: '/lexicon', sigil: '/settings/people', ark: '/settings/secrets' }
const STATUS_WORD: Record<SealNode['status'], string> = { ok: 'well', warn: 'needs a look', down: 'failing', busy: 'at work', unknown: 'not reporting' }

/** Ask the Seal what a point is: it answers in place instead of sending you somewhere blind. */
function SealInspect({ n, onClose }: { n: SealNode; onClose: () => void }) {
  const t = term(NODE_TERM[n.id] ?? '')
  const to = NODE_TO[n.id] ?? '/plugins'
  return (
    <div className={`seal-inspect plaque s-${n.status}`}>
      <Sigil name={t?.name ?? n.label} size={46} draw key={n.id} />
      <div>
        <h3>{t?.name ?? n.label}{t && <span className="plain-tag always">{t.plain}</span>}<span className={`state st-${n.status === 'down' ? 'blocked' : n.status === 'busy' ? 'working' : n.status === 'warn' ? 'review_ready' : 'done'}`}>{STATUS_WORD[n.status]}</span></h3>
        <p>{t?.what ?? 'One of your plugins. Its tools belong to you, your agents and the invocation alike.'}{n.hint ? <em> Now: {n.hint}.</em> : null}</p>
        <div className="acts">
          {n.id === 'scroll' ? <button className="chip" onClick={() => (document.querySelector('[data-aether="scroll"]') as HTMLElement | null)?.click()}>unroll the Scroll</button> : <button className="chip" onClick={() => go(to)}>go to it</button>}
          <button className="chip" onClick={onClose}>close</button>
        </div>
      </div>
    </div>
  )
}

function classifyPetition(p: Petition): 'dynamo' | 'doctor' | null {
  const actorStr = `${p.from.id} ${p.from.name ?? ''}`
  const textStr = `${p.question} ${p.context ?? ''}`
  if (/\b(dynamo|circuit)\b/i.test(actorStr) || /\b(HUMAN checkpoint|Dynamo|circuit lap|circuit run|checkpoint block)\b/i.test(textStr)) return 'dynamo'
  if (/\b(doctor|talent:doctor)\b/i.test(actorStr) || /\b(Talent Doctor|Doctor remedy|Doctor fix)\b/i.test(textStr)) return 'doctor'
  return null
}

/** The stand-in for an option's number when a card is put down without choosing one. */
export const DISMISSED = -1
/** What you were typing on a card, kept while you look at something else. */
const drafts = new Map<string, string>()
export function dismissed(id: string, reply?: string) {
  drafts.delete(id)
  useHub.getState().toast(reply ? 'Dismissed, and your words were sent.' : 'Dismissed.')
}

/** Who reads what you type on a card: whoever raised it, where it can act on it. The hub sends it the same way. */
function reader(p: Petition, project?: string): string {
  if (p.errand && /^(scryer|worker):/.test(p.from.id)) return 'the errand, which carries on from them'
  if (/^voice(:|$)/.test(p.from.id)) return 'the Voice, which starts again from them'
  if (/^senior:/.test(p.from.id) || p.project) return `${project ? `${project}’s` : 'the project’s'} Senior, who starts again from them`
  return 'the Voice, which starts again from them'
}

/** None of the options fits: say so in your own words, or just put the card down. */
function Dismiss({ p, project, busy, onDismiss }: { p: Petition; project?: string; busy: boolean; onDismiss: (reply?: string, from?: Element | null) => void }) {
  const [text, setText] = useState(drafts.get(p.id) ?? '')
  const box = useRef<HTMLTextAreaElement>(null)
  const words = text.trim()
  useLayoutEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px` } }, [text])
  const id = `reply-${p.id}`
  return (
    <form className="pet-reply" onSubmit={(e) => { e.preventDefault(); if (!busy) onDismiss(words || undefined, e.currentTarget.querySelector('button')) }}>
      <label htmlFor={id}>None of these? Say what you want instead.</label>
      <textarea id={id} ref={box} rows={1} maxLength={8000} value={text} placeholder="Type a reply, or leave this empty" aria-describedby={`${id}-to`}
        onChange={(e) => { setText(e.target.value); drafts.set(p.id, e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && words) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} />
      <button className={words ? 'primary' : ''} disabled={busy}>{words ? 'Send and dismiss' : 'Dismiss'}</button>
      <small id={`${id}-to`}>{words ? `Your words go to ${reader(p, project)}. None of the options above is approved.` : 'Dismissing without a reply closes the card. Nothing it asks for is done.'}</small>
    </form>
  )
}

export function PetitionCard({ p, first, leaving, onAnswer, onDismiss }: { p: Petition; first: boolean; leaving?: number; onAnswer: (i: number, from?: Element | null) => void; onDismiss: (reply?: string, from?: Element | null) => void }) {
  const projects = useHub((s) => s.projects)
  const proj = projects.find((x) => x.id === p.project)
  const special = classifyPetition(p)
  return (
    <article className={`petition plaque ${p.undoable ? '' : 'grave'} ${special ? 'pet-' + special : ''} ${leaving !== undefined ? 'leaving' : ''}`} data-petition={p.id} data-waits={`petition:${p.id}`}>
      <header>
        <span className="eyebrow">
          <Word id="petition" />
          {special === 'dynamo' && <span className="pet-badge pb-dynamo"><Icon name="circuit" size={11} /> Dynamo HUMAN Checkpoint</span>}
          {special === 'doctor' && <span className="pet-badge pb-doctor"><Icon name="flame" size={11} /> Talent Doctor Remedy</span>}
          {proj ? <> · <a data-entity={`project:${proj.id}`} {...linkProps('/labors/' + proj.id)}>{proj.name}</a></> : ''}
          {p.errand ? <> · <a data-entity={`errand:${p.errand}`} {...linkProps('/errands/' + p.errand)}>its errand</a></> : ''}
        </span>
        <time>{ago(p.createdAt)}</time>
      </header>
      <h2>{p.question}</h2>
      {p.context && <Md src={p.context} className="context" />}
      {!p.undoable && <p className="warn"><Icon name="flame" size={14} /> This cannot be undone. Nothing has been done yet; the work is waiting on you. Press and hold your choice.</p>}
      <div className="options">
        {p.options.map((o, i) => (
          <div key={i} className={`option ${i === p.recommended ? 'rec' : ''} ${leaving === i ? 'chosen' : ''}`}>
            {p.undoable
              ? <button className={i === p.recommended ? 'primary' : ''} onClick={(ev) => onAnswer(i, ev.currentTarget)}>{first && <kbd>{i + 1}</kbd>}<span>{o.label}</span></button>
              : <HoldSeal label={o.label} onSeal={() => onAnswer(i)} danger={i === p.recommended} />}
            {o.consequence && <small>{o.consequence}</small>}
            {i === p.recommended && <em className="rec-mark">recommended</em>}
          </div>
        ))}
      </div>
      <Dismiss p={p} project={proj?.name} busy={leaving !== undefined} onDismiss={onDismiss} />
      <footer>asked by {p.from.name ?? p.from.id}{p.undoable ? ', which is carrying on with the recommended path meanwhile' : ''}</footer>
    </article>
  )
}

/** Finished work, with its receipt. You can read the seal and approve here without leaving the Altar. */
function ReviewCard({ e, look }: { e: Errand; look?: VigilFinding }) {
  const [open, setOpen] = useState(false)
  const approve = async () => { if (await attempt(() => api.errandAct(e.id, 'approve'))) useHub.getState().toast(keptWord(e?.seal), 'seal') }
  const v = e.seal?.verifier
  const visual = sealVisual(e.seal)
  const hasDoubt = v?.recommended === 'send_back' || visual?.verdict === 'fail'
  const [reason, setReason] = useState<string | null>(null)
  return (
    <article className={`review plaque ${open ? 'open' : ''} ${hasDoubt ? 'doubt' : ''}`} data-entity={`errand:${e.id}`} data-waits={`review:${e.id}`}>
      <button className="review-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="seal" size={26} className={e.seal?.verdict === 'pass' ? 'gilt' : 'red'} />
        <div>
          <h3>{e.title}</h3>
          {/* Opened, the whole of it stands below. */}
          {!(open && e.seal) && <p data-own>{gist(e.seal?.diffSummary ?? e.summary) || 'Work is finished and waiting for you to look.'}</p>}
          <small>{e.seal ? noCode(e.seal) ? 'no files changed' : `check ${e.seal.verdict} · ${e.seal.filesChanged} files` : 'no seal yet'} · {e.worker} · {ago(e.updatedAt)}</small>
          {v && v.verdict !== 'pass' && <small className={`reader-line r-${v.verdict}`}><Icon name="eye" size={13} /><span>{`${v.verdict === 'fail' ? 'A second reader says it is not done' : 'A second reader has doubts'}${v.unmet[0] ?? v.reasons[0] ? `: ${v.unmet[0] ?? v.reasons[0]}` : ''}`}</span></small>}
          {visual && (
            <small className={`reader-line va-summary r-${visual.verdict}`}>
              <Icon name={visual.verdict === 'pass' ? 'check' : 'camera'} size={13} />
              <span>
                Visual assay: <b>{visual.verdict}</b>
                {visual.issues[0] ? <span data-own>{` — ${visual.issues[0]}`}</span> : visual.verdict === 'pass' ? ' — rendered cleanly' : ''}
              </span>
            </small>
          )}
          {look && <small className="second-look"><Icon name="vigil" size={13} /><span>The Vigil took a second look: {look.title}</span></small>}
        </div>
        <State s={e.state} />
      </button>
      {open && (
        <div className="review-body">
          {e.seal && <>
            <Md src={e.seal.diffSummary} className="told" />
            <SecondReader seal={e.seal} open />
            {e.seal.check && <details><summary><code>{e.seal.check.command}</code> → exit {e.seal.check.exitCode}</summary><pre>{e.seal.check.output}</pre></details>}
            {(e.seal.shot || visual) && <SealVisualAssay errand={e.id} seal={e.seal} onSendBack={(txt) => setReason(txt)} />}
          </>}
          {look && <div className="look-body"><h4><Icon name="vigil" size={14} /> A second look, from the Vigil</h4><Md src={look.body} /></div>}
          {reason === null ? (
            <div className="start">
              {hasDoubt && <button className="primary" onClick={() => setReason([...(v?.unmet.map((u) => `Not met: ${u}`) ?? []), ...(visual && visual.verdict !== 'pass' ? visual.issues.map((x) => `Visual issue: ${x}`) : [])].join('\n'))}>Send back</button>}
              <KeepWork seal={e.seal} onKeep={() => void approve()} />
              {!hasDoubt && <button className="ghost" onClick={() => setReason('')}>Send back</button>}
              <a className="chip" {...linkProps('/errands/' + e.id)}><Icon name="errands" size={13} /> {noCode(e.seal) ? 'see what it did' : 'read the diff and the stream'}</a>
              <KeepNote seal={e.seal} />
            </div>
          ) : (
            <form className="review-back" onSubmit={async (ev) => { ev.preventDefault(); if (await attempt(() => api.errandReject(e.id, reason), 'Sent back with your words.')) setReason(null) }}>
              <textarea autoFocus rows={3} placeholder="What is wrong with it?" value={reason} onChange={(ev) => setReason(ev.target.value)} required />
              <button className="primary">Send back</button><button type="button" className="ghost" onClick={() => setReason(null)}>Cancel</button>
            </form>
          )}
        </div>
      )}
    </article>
  )
}

const QUARTERS: [Watchtower['group'], string][] = [['host', 'East · the machine'], ['models', 'South · the models'], ['tunnels', 'West · the ways out'], ['plugins', 'North · the plugins']]
export function Watchtowers({ towers, hot }: { towers: Watchtower[]; /** the quarter the hand is resting on, on the Orrery */ hot?: Watchtower['group'] }) {
  return (
    <div className="towers" aria-label="Watchtowers">
      {QUARTERS.map(([g, label]) => {
        const ws = towers.filter((w) => w.group === g)
        return (
          <section key={g} className={`tower ${hot === g ? 'hot' : ''}`}>
            <h4>{label}</h4>
            {ws.length ? ws.map((w) => {
              const f = fraction(w.value)
              return (
                <div key={w.id} className={`tile w-${w.status} ${f !== null ? 'gauged' : ''}`} title={w.detail}>
                  <i /><span>{w.label}</span><b>{w.value ?? w.status}</b>
                  {f !== null && <u aria-hidden style={{ ['--f' as any]: f.toFixed(3) }} />}
                </div>
              )
            }) : <div className="tile w-unknown"><i /><span className="dim">no watch kept</span></div>}
          </section>
        )
      })}
    </div>
  )
}
