import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isPhone } from './phone'
import { api, transport, type OmnisearchItem, type ToolInfo } from './api'
import { cast } from './aether'
import { Transmute } from './gloss'
import { ELSEWHERE, KEY_ALIAS, MOD, ROOMS, TERMS, term } from './lexicon'
import { usePrefs } from './prefs'
import { plain, setSkin } from './skin'
import { go, linkProps, usePath } from './router'
import { Eye, Icon, Rubric, Script, Sigil } from './sigils'
import { ago, attempt, choirSays, hearthWaitingCount, isHubOwner, useHub, vigilMood } from './store'

export const AREAS = ROOMS.map((t) => ({ id: t.id, label: t.name, key: t.key!, plain: t.plain, hint: t.what }))
export const visibleAreas = (owner: boolean, hasProjects: boolean) =>
  AREAS.filter((a) => owner || (a.id !== 'plugins' && (hasProjects || (a.id !== 'labors' && a.id !== 'errands'))))

export function Rail() {
  const [area = 'altar'] = usePath()
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const projects = useHub((s) => s.projects)
  const areas = useMemo(() => visibleAreas(owner, projects.length > 0), [owner, projects.length])
  const altar = useHub((s) => s.altar)
  const hearth = useHub((s) => s.hearth)
  const choir = useHub((s) => s.choir)
  const live = useHub((s) => s.live)
  const errands = useHub((s) => s.errands)
  const convs = useHub((s) => s.convs)
  const muted = !usePrefs((s) => s.sound)
  const vigil = useHub((s) => s.vigil)
  const mood = vigilMood(vigil), left = vigil?.findings.length ?? 0
  const hearthWait = hearthWaitingCount(hearth, me?.user?.username ?? me?.actor.id)
  const counts: Record<string, number> = {
    altar: (altar?.petitions.length ?? 0) + (altar?.reviews.length ?? 0) + hearthWait,
    hearth: hearthWait,
    errands: errands.filter((e) => e.state === 'working').length,
    voice: convs.reduce((n, c) => n + c.unread, 0),
  }
  const queue = choir ? choir.queue.you + choir.queue.errands + choir.queue.vigil : 0
  // The flame that marks the room you are in travels to the next one instead of leaping.
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = nav.current
    if (!el) return
    const place = () => {
      const on = el.querySelector<HTMLElement>('.rail-item.on'), flame = el.querySelector<HTMLElement>('.rail-flame')
      if (!flame) return
      if (!on || !on.offsetParent) { flame.style.opacity = '0'; return }
      const a = on.getBoundingClientRect(), b = el.getBoundingClientRect()
      flame.style.opacity = '1'
      flame.style.setProperty('--fx', `${(a.left - b.left).toFixed(1)}px`); flame.style.setProperty('--fy', `${(a.top - b.top).toFixed(1)}px`)
      flame.style.setProperty('--fw', `${a.width.toFixed(1)}px`); flame.style.setProperty('--fh', `${a.height.toFixed(1)}px`)
    }
    place()
    const ro = new ResizeObserver(place); ro.observe(el)
    const items = el.querySelector('.rail-items'); items?.addEventListener('scroll', place, { passive: true })
    return () => { ro.disconnect(); items?.removeEventListener('scroll', place) }
  }, [area, !!vigil])
  return (
    <nav ref={nav} className="rail has-flame" aria-label="Miracle">
      <i className="rail-flame" aria-hidden />
      <a className="rail-mark" data-aether="mark" {...linkProps('/altar')} title="Miracle">
        {plain
          ? <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden><rect x="2" y="2" width="24" height="24" rx="7" /><path d="M8.5 19V9.5l5.5 6 5.5-6V19" /></svg>
          : <svg viewBox="-12 -16 24 32" width="22" height="30" aria-hidden><path d="M0,-14V14M-8,-6H8M-5,8H5" /></svg>}
      </a>
      <div className="rail-items">
        {areas.map((a) => (
          <a key={a.id} data-aether={`rail:${a.id}`} className={`rail-item ${area === a.id ? 'on' : ''}`} {...linkProps('/' + a.id)} title={`${a.label} is ${a.plain.toLowerCase()}. Press g then ${a.key}.`} aria-label={`${a.label}: ${a.plain}`} aria-current={area === a.id ? 'page' : undefined}>
            <Icon name={a.id} size={22} />
            <span className="rail-name">{a.label}</span>
            <span className="rail-plain" aria-hidden>{a.plain}</span>
            {counts[a.id] ? <b className={a.id === 'altar' || a.id === 'hearth' ? 'count red' : 'count'}>{counts[a.id]}</b> : null}
          </a>
        ))}
      </div>
      <div className="rail-foot">
        {owner && vigil && (
          <a className={`rail-item rail-lex rail-vigil vm-${mood} ${area === 'vigil' ? 'on' : ''}`} data-aether="rail:vigil" {...linkProps('/vigil')} aria-label={`Vigil: what the hub does while you are away${left ? `, ${left} left for you` : ''}`} aria-current={area === 'vigil' ? 'page' : undefined}
            title={`The Vigil works while you are away. ${vigil.status.running ? `At work now: ${vigil.status.running.label}.` : mood === 'off' ? 'It is not keeping watch.' : mood === 'rest' ? 'It is resting.' : mood === 'ready' ? 'The machine is quiet; it is keeping watch.' : 'It is waiting for quiet.'}${left ? ` It left ${left} ${left === 1 ? 'thing' : 'things'} for you.` : ''} Press g then w.`}>
            <Icon name="vigil" size={20} /><span className="rail-name">Vigil</span><span className="rail-plain" aria-hidden>Away</span>
            {left ? <b className="count">{left}</b> : null}
          </a>
        )}
        <a className={`rail-item rail-lex ${area === 'lexicon' ? 'on' : ''}`} data-aether="rail:lexicon" {...linkProps('/lexicon')} title="The Lexicon: every name said plainly. Press ?">
          <Icon name="lexicon" size={20} /><span className="rail-name">Lexicon</span><span className="rail-plain" aria-hidden>Help</span>
        </a>
        <button className="rail-eye" onClick={() => go(owner ? '/settings/models' : '/voice/voice')} title={choir ? `The Choir, every model: ${choir.reachable ? choirSays(choir) : 'not answering'}${choir.current ? ' · ' + choir.current.label : ' · at rest'}` : 'The Choir, every model'}>
          <Eye busy={!!choir?.current} queue={queue} label={choir?.current ? `The Choir is working: ${choir.current.label}` : 'The Choir is at rest'} />
        </button>
        <button className="ghost icon-btn" onClick={() => usePrefs.getState().setSound(muted)} title={muted ? 'Sound is off' : 'Sound is on: a bell tolls when something is sealed'} aria-pressed={!muted}>
          <Icon name={muted ? 'mute' : 'bell'} size={16} />
        </button>
        <span className={`pulse ${live ? 'live' : ''}`} title={live ? 'Connected: reading the Scroll live' : 'Lost the hub; reconnecting'} />
      </div>
    </nav>
  )
}

export function PageHead({ icon, title, sub, children, term: id }: { icon: string; title: string; sub?: ReactNode; children?: ReactNode; /** lexicon id: shows the plain word beside the name */ term?: string }) {
  const t = id ? term(id) : undefined
  return (
    <header className="page-head">
      <span className="head-mark"><Icon name={icon} size={26} className="red" /></span>
      <div>
        <h1><Transmute text={title} />{t && <span className="plain-tag">{t.plain}</span>}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      <div className="spacer" />
      {children}
    </header>
  )
}

/** A quiet state. `children` says what is so; `acts` are real controls for the next thing worth doing. */
export function Empty({ title, children, script = 'nothing here yet', acts }: { title: string; children?: ReactNode; script?: string; acts?: ReactNode }) {
  return (
    <div className="empty">
      <Script text={script} size={14} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {acts && <div className="acts">{acts}</div>}
    </div>
  )
}

export const State = ({ s }: { s: string }) => <span className={`state st-${s}`}>{s.replace('_', ' ')}</span>

// ── The Scroll, as a drawer ─────────────────────────────────────────────────
export function ScrollDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const feed = useHub((s) => s.feed)
  return (
    <aside className={`drawer ${open ? 'open' : ''}`} aria-hidden={!open} inert={!open || undefined} aria-label="The Scroll" onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <header><Icon name="scroll" size={18} /><h2>The Scroll</h2><div className="spacer" /><button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button></header>
      <ol className="feed">
        {feed.map((e) => <FeedLine key={e.id} e={e} />)}
        {!feed.length && <li className="dim">Nothing is written yet.</li>}
      </ol>
    </aside>
  )
}
export function FeedLine({ e }: { e: import('./api').ScrollEvent }) {
  const to = e.errand ? `/errands/${e.errand}` : e.type.startsWith('hearth.') ? '/hearth' : e.type.startsWith('note.') && e.data?.note ? `/orison/${e.data.note}` : e.type.startsWith('artifact.') && e.data?.artifact ? `/epiphany/${e.data.artifact}` : e.type.startsWith('library.') && e.data?.doc ? `/library/${encodeURIComponent(String(e.data.doc))}` : e.project ? `/labors/${e.project}` : undefined
  const body = <><Rubric /><span className="feed-text">{e.summary}</span><time title={new Date(e.ts).toLocaleString()}>{ago(e.ts)}</time></>
  return <li className={`feed-line trust-${e.actor.kind} ${e.actor.kind === 'external' ? 'warded' : ''}`} data-entity={e.errand ? `errand:${e.errand}` : e.project ? `project:${e.project}` : undefined} title={e.actor.kind === 'external' ? 'From outside: quoted as data, never obeyed as instructions' : undefined}>{to ? <a {...linkProps(to)}>{body}</a> : <div>{body}</div>}</li>
}

export function Toasts() {
  const toasts = useHub((s) => s.toasts)
  return <div className="toasts" role="status">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.kind === 'seal' && <Icon name="seal" size={16} />}{t.text}{t.act && <button onClick={() => { t.act!.run(); useHub.setState({ toasts: useHub.getState().toasts.filter((x) => x.id !== t.id) }) }}>{t.act.label}</button>}</div>)}</div>
}

// ── The Invocation: say what you want ───────────────────────────────────────
interface Cmd { id: string; title: string; group: string; hint?: string; icon?: string; words?: string; to?: string; run: () => unknown; tool?: ToolInfo }

function score(q: string, text: string): number {
  if (!q) return 1
  const t = text.toLowerCase(); q = q.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) return 100 - at + (at === 0 || t[at - 1] === ' ' ? 30 : 0)
  let i = 0, s = 0, last = -2
  for (let j = 0; j < t.length && i < q.length; j++) if (t[j] === q[i]) { s += j === last + 1 ? 3 : 1; last = j; i++ }
  return i === q.length ? s : 0
}

export function Palette() {
  const open = useHub((s) => s.palette)
  return open ? <PaletteOpen /> : null
}
function PaletteOpen() {
  const open = true
  const set = useHub((s) => s.set)
  const { me, tools, projects, notes, errands, toast } = useHub()
  const owner = isHubOwner(me)
  const areas = useMemo(() => visibleAreas(owner, projects.length > 0), [owner, projects.length])
  const prefs = usePrefs()
  const path = usePath()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [omni, setOmni] = useState<OmnisearchItem[]>([])
  const [form, setForm] = useState<{ tool: ToolInfo; values: Record<string, string> } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const close = () => { set({ palette: false }); setQ(''); setSel(0); setOmni([]); setForm(null) }
  useEffect(() => { if (open) requestAnimationFrame(() => input.current?.focus()) }, [open, form])
  useEffect(() => {
    const trimmed = q.trim()
    if (trimmed.length < 2 || transport.demo) { setOmni([]); return }
    let live = true
    const t = window.setTimeout(() => {
      api.pulseSearch(trimmed, 12).then((r) => { if (live) setOmni(r.items ?? []) }).catch(() => { if (live) setOmni([]) })
    }, 110)
    return () => { live = false; window.clearTimeout(t) }
  }, [q])

  const cmds = useMemo<Cmd[]>(() => {
    const nav = (to: string) => () => go(to)
    const [area, id] = path
    const here: Cmd[] = []
    if (area === 'orison' && id) here.push({ id: 'here.send', title: 'Send this note to the Voice', hint: 'it becomes work', group: 'Here', icon: 'send', to: 'rail:voice', run: () => attempt(() => api.sendNote(path.slice(1).join('/')), 'Sent to the Voice.') })
    if (area === 'errands' && id) {
      const e = errands.find((x) => x.id === id)
      if (e && (e.state === 'working' || e.state === 'queued')) here.push({ id: 'here.stop', title: 'Stop this errand', hint: e.title, group: 'Here', icon: 'x', run: () => attempt(() => api.errandAct(id, 'stop'), 'Stopped.') })
      if (e && (e.state === 'stopped' || e.state === 'failed')) here.push({ id: 'here.start', title: 'Start this errand again', hint: e.title, group: 'Here', icon: 'errands', run: () => attempt(() => api.errandAct(id, 'start'), 'Started again.') })
    }
    if (area === 'labors' && id) {
      here.push({ id: 'here.senior', title: "Speak to this project's Senior", hint: 'its coordinator', group: 'Here', icon: 'voice', run: nav(`/labors/${id}/senior`) })
      for (const [t, title, hint] of [['todo', "This project's to-do list", 'now, next, someday'], ['resources', "This project's resources", 'links, commands and folders at hand'], ['errands', "This project's errands", 'agent tasks'], ['artifacts', "This project's artifacts", 'pages its agents made'], ['notes', "This project's notes", 'notes that belong to it']]) here.push({ id: 'here.' + t, title, hint, group: 'Here', icon: t === 'errands' ? 'errands' : t === 'artifacts' ? 'epiphany' : t === 'todo' ? 'tasks' : t === 'resources' ? 'library' : 'orison', run: nav(`/labors/${id}/${t}`) })
      here.push({ id: 'here.goals', title: 'Show this project\'s goals', hint: 'each one a tree of tasks', group: 'Here', icon: 'labors', run: nav(`/labors/${id}/goals`) }, { id: 'here.history', title: 'Show this project\'s history', hint: 'what was kept, and Undo', group: 'Here', icon: 'undo', run: nav(`/labors/${id}/history`) })
    }
    const list: Cmd[] = [
      ...here,
      ...(owner ? [{ id: 'pulse.brief', title: 'Open Miracle Pulse (Living Command Center)', words: 'pulse dashboard command center overview focus vitals status', group: 'Do', icon: 'epiphany', hint: 'self-feeding live overview', to: 'rail:epiphany', run: async () => { const b = await attempt(() => api.pulseBrief()); if (b?.id) go('/epiphany/' + b.id) } }] : []),
      { id: 'hearth.open', title: 'Open the Hearth', words: 'hearth together partner wife husband concord parcel spark basket turn list', group: 'Do', icon: 'hearth', hint: 'shared household room', to: 'rail:hearth', run: nav('/hearth') },
      { id: 'note.new', title: 'New note', words: 'write jot orison create', group: 'Do', icon: 'orison', hint: 'c', to: 'rail:orison', run: async () => { const n = await api.createNote({ body: q && !score(q, 'New note') ? q : '' }); go('/orison/' + n.id) } },
      { id: 'note.today', title: 'Open today’s note', words: 'daily journal diary today log', group: 'Do', icon: 'orison', hint: 'the daily note', to: 'rail:orison', run: async () => { const n = await api.today(); go('/orison/' + n.id) } },
      { id: 'voice.say', title: 'Speak to the Voice', words: 'chat talk tell ask coordinator', group: 'Do', icon: 'voice', hint: 'chat with the hub', to: 'rail:voice', run: nav('/voice/voice') },
      { id: 'lector.ask', title: 'Ask the Lector', words: 'search find library question docs', group: 'Do', icon: 'library', hint: 'search your documents', to: 'rail:library', run: nav('/library') },
      ...areas.map((a) => ({ id: 'go.' + a.id, title: a.label, hint: `${a.plain} · g ${a.key}`, words: a.plain + ' ' + a.hint, group: 'Go', icon: a.id, to: 'rail:' + a.id, run: nav('/' + a.id) })),
      { id: 'go.lexicon', title: 'Lexicon', hint: 'Help · ?', words: 'help glossary names meaning what is keys shortcuts', group: 'Go', icon: 'lexicon', to: 'rail:lexicon', run: nav('/lexicon') },
      ...(owner ? ELSEWHERE : []).map((t) => ({ id: 'go.' + t.id, title: t.name, hint: `${t.plain} · g ${t.key}`, words: `${t.plain} ${t.what} idle night shift overnight gpu offices findings`, group: 'Go', icon: t.icon, to: 'rail:' + t.id, run: nav(t.to!) })),
      ...projects.map((p) => ({ id: 'p.' + p.id, title: p.name, hint: 'project', group: 'Projects', icon: 'labors', to: 'rail:labors', run: nav('/labors/' + p.id) })),
      ...errands.slice(0, 30).map((e) => ({ id: 'e.' + e.id, title: e.title, hint: e.state.replace('_', ' '), group: 'Errands', icon: 'errands', to: 'rail:errands', run: nav('/errands/' + e.id) })),
      ...notes.slice(0, 40).map((n) => ({ id: 'n.' + n.id, title: n.title, hint: 'note', group: 'Notes', icon: 'orison', to: 'rail:orison', run: nav('/orison/' + n.id) })),
      ...tools.filter((t) => t.palette).map((t) => ({
        id: 't.' + t.name, title: t.palette!.title, hint: t.plugin, words: t.description, group: t.palette!.group ?? 'Tools', icon: 'plugins', tool: t,
        run: () => {
          const props = Object.keys((t.inputSchema as any)?.properties ?? {})
          if (props.length) { setForm({ tool: t, values: {} }); return 'stay' }
          return attempt(() => api.callTool(t.name, {}), `${t.palette!.title}: done`)
        },
      })),
      { id: 'pref.plain', title: prefs.plain ? 'Hide the plain names' : 'Show the plain names', hint: 'plain speech', words: 'plain speech names labels help', group: 'Manner', icon: 'lexicon', run: () => { prefs.setPlain(!prefs.plain); toast(prefs.plain ? 'The names stand alone now.' : 'Plain names are showing.') } },
      { id: 'pref.rite', title: prefs.rite === 'full' ? 'Quiet the rites' : 'Restore the full rites', hint: 'animation', words: 'motion animation effects quiet reduce', group: 'Manner', icon: 'epiphany', run: () => { prefs.setRite(prefs.rite === 'full' ? 'quiet' : 'full'); toast(prefs.rite === 'full' ? 'Rites are quiet: no flights, only the answer.' : 'Full rites restored.') } },
      { id: 'pref.sound', title: prefs.sound ? 'Silence the bell' : 'Let the bell sound', hint: 'sound', words: 'sound mute audio bell', group: 'Manner', icon: prefs.sound ? 'mute' : 'bell', run: () => prefs.setSound(!prefs.sound) },
      { id: 'pref.look', title: plain ? 'Switch to Miracle’s own look' : 'Switch to the plain look', hint: plain ? 'its own names and face' : 'ordinary names, clean face', words: 'skin theme look appearance plain simple clean light dark miracle', group: 'Manner', icon: 'settings', run: () => setSkin(plain ? 'rite' : 'plain') },
      { id: 'pref.tour', title: 'Walk the initiation again', hint: 'the two-minute tour', words: 'tour help onboarding guide tutorial', group: 'Manner', icon: 'compass', run: () => { go('/altar'); prefs.tour(true) } },
      // Any name in the Lexicon can be asked about.
      ...(q.trim().length > 1 ? TERMS.filter((t) => t.kind !== 'room').map((t) => ({ id: 'lex.' + t.id, title: `What is ${/^(the|hold)/i.test(t.name) ? '' : /^[aeiou]/i.test(t.name) ? 'an ' : 'a '}${t.name}?`, hint: t.plain, words: t.plain + ' ' + t.name, group: 'Lexicon', icon: 'lexicon', run: nav('/lexicon#' + t.id) })) : []),
    ]
    return list
  }, [tools, projects, notes, errands, q, path.join('/'), prefs.plain, prefs.rite, prefs.sound])

  const shown = useMemo(() => {
    const scored = cmds.map((c) => ({ c, s: score(q, c.title) + score(q, c.hint ?? '') * 0.3 + (c.words && q.length > 1 && c.words.toLowerCase().includes(q.toLowerCase()) ? 40 : 0) })).filter((x) => x.s > 0)
    if (q) scored.sort((a, b) => b.s - a.s)
    const out = scored.slice(0, 32).map((x) => x.c)
    if (omni.length > 0 && q.trim().length >= 2) {
      const omniIcon: Record<string, string> = {
        note: 'orison', library: 'library', artifact: 'epiphany', project: 'labors',
        rung: 'labors', spec: 'labors', errand: 'errands', petition: 'altar', remembrance: 'voice', hearth: 'hearth',
      }
      const seenTitles = new Set(out.map((x) => x.title.toLowerCase()))
      for (const item of omni) {
        if (seenTitles.has(item.title.toLowerCase())) continue
        out.push({
          id: `omni.${item.kind}.${item.id}`,
          title: item.title,
          hint: item.subtitle,
          group: 'Found across Miracle',
          icon: omniIcon[item.kind] ?? 'search',
          run: () => go(item.href),
        })
      }
    }
    if (q.trim().length > 2) {
      out.push({ id: 'tell', title: `Tell the Voice: “${q}”`, hint: 'it routes this to the right project', group: 'Say it', icon: 'voice', to: 'rail:voice', run: async () => { await api.say('voice', q); go('/voice/voice') } })
      out.push({ id: 'ask', title: `Ask the Lector: “${q}”`, hint: 'answered from your documents', group: 'Say it', icon: 'library', to: 'rail:library', run: () => go('/library?ask=' + encodeURIComponent(q)) })
      out.push({ id: 'jot', title: `Jot a note: “${q}”`, hint: 'kept in Orison', group: 'Say it', icon: 'orison', to: 'rail:orison', run: async () => { const n = await api.createNote({ body: q }); toast('Noted.'); return n } })
      out.push({ id: 'find', title: `Search the Scriptorium for “${q}”`, hint: 'full text', group: 'Say it', icon: 'search', to: 'rail:library', run: () => go('/library?q=' + encodeURIComponent(q)) })
    }
    return out
  }, [cmds, q, omni])
  useEffect(() => setSel(0), [q])

  if (!open) return null
  const run = async (c: Cmd) => {
    // The spell leaves the row you chose and lands where its result lives.
    const row = document.querySelector('.palette-list li.sel')
    const from = row ? { x: row.getBoundingClientRect().left + 30, y: row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2 } : undefined
    if (c.to || c.group === 'Here') cast({ verb: 'send', from, to: c.to, sigil: c.title })
    const r = await c.run(); if (r !== 'stay') close()
  }
  const submitForm = async () => {
    if (!form) return
    const props = (form.tool.inputSchema as any).properties ?? {}
    const input: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(form.values)) input[k] = props[k]?.type === 'number' || props[k]?.type === 'integer' ? Number(v) : props[k]?.type === 'boolean' ? v === 'true' : v
    cast({ verb: 'send', sigil: form.tool.palette?.title ?? form.tool.name, to: 'rail:plugins' })
    const r = await attempt(() => api.callTool(form.tool.name, input), `${form.tool.palette?.title ?? form.tool.name}: done`)
    if (r) close()
  }
  const top = shown[sel]
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-label="Invocation">
        {form ? (
          <form onSubmit={(e) => { e.preventDefault(); void submitForm() }} onKeyDown={(e) => e.key === 'Escape' && setForm(null)}>
            <div className="palette-title"><Sigil name={form.tool.palette?.title ?? form.tool.name} size={34} draw className="red" /> {form.tool.palette?.title ?? form.tool.name}<small>{form.tool.description}</small></div>
            {Object.entries((form.tool.inputSchema as any).properties ?? {}).map(([k, p]: [string, any], i) => (
              <label key={k} className="field"><span>{k}{((form.tool.inputSchema as any).required ?? []).includes(k) ? ' *' : ''}</span>
                <input ref={i === 0 ? input : undefined} placeholder={p.description ?? ''} value={form.values[k] ?? ''} onChange={(e) => setForm({ ...form, values: { ...form.values, [k]: e.target.value } })} />
              </label>
            ))}
            <footer><button type="button" className="ghost" onClick={() => setForm(null)}>Back</button><button className="primary">Invoke</button></footer>
          </form>
        ) : (
          <>
            <div className="palette-input">
              <Icon name="search" size={18} />
              <input ref={input} value={q} placeholder="Speak, and it is done: go somewhere, find, ask, do" spellCheck={false} aria-label="Say what you want"
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, shown.length - 1)) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)) }
                  else if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); void run(shown[sel]) }
                  else if (e.key === 'Escape') close()
                }} />
              {/* The sigil of the spell you are about to cast draws itself as you choose. */}
              {top && <Sigil key={top.id} name={top.title} size={38} draw className="palette-sigil" />}
            </div>
            <ul className="palette-list">
              {shown.map((c, i) => (
                <li key={c.id} className={i === sel ? 'sel' : ''} onPointerMove={() => i !== sel && setSel(i)} onClick={() => void run(c)}
                  ref={(el) => { if (el && i === sel) el.scrollIntoView({ block: 'nearest' }) }}>
                  {(i === 0 || shown[i - 1].group !== c.group) && <em className="group">{c.group}</em>}
                  <Icon name={c.icon ?? 'plugins'} size={16} /><span>{c.title}</span>{c.hint && <small>{isPhone() ? (/(^| )g \w$|^\w$/.test(c.hint) ? '' : c.hint) : c.hint}</small>}
                </li>
              ))}
              {!shown.length && <li className="dim">Nothing answers to that. Type a few more words to tell the Voice instead.</li>}
            </ul>
            <footer className="palette-keys"><span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> cast</span><span><kbd>g</kbd> the compass</span><span><kbd>D</kbd> trace a sign</span><span><kbd>?</kbd> the Lexicon</span><span className="spacer" /><span><kbd>esc</kbd></span></footer>
          </>
        )}
      </div>
    </div>
  )
}

// ── The compass: press g and the rooms stand around you ─────────────────────
// The Altar is the centre; the other seven rooms stand on the points of the seven-pointed star.
export function Compass() {
  const open = useHub((s) => s.compass)
  const me = useHub((s) => s.me)
  const projects = useHub((s) => s.projects)
  const owner = isHubOwner(me)
  const areas = visibleAreas(owner, projects.length > 0)
  const [area = 'altar'] = usePath()
  if (!open) return null
  const close = () => useHub.setState({ compass: false })
  const outer = areas.filter((a) => a.id !== 'altar'), n = outer.length, R = 160
  const pos = (i: number) => { const a = -Math.PI / 2 + (Math.PI * 2 * i) / n; return [Math.cos(a) * R, Math.sin(a) * R] as const }
  const room = (a: typeof AREAS[number], x: number, y: number, i: number) => (
    <a key={a.id} className={`compass-room ${area === a.id ? 'on' : ''} ${a.id === 'altar' ? 'centre' : ''}`} style={{ ['--x' as any]: `${x.toFixed(1)}px`, ['--y' as any]: `${y.toFixed(1)}px`, ['--i' as any]: i }}
      href={'/' + a.id} onClick={(e) => { e.preventDefault(); close(); go('/' + a.id) }}>
      <kbd>{a.key}</kbd><Icon name={a.id} size={22} /><b>{a.label}</b><small>{a.plain}</small>
    </a>
  )
  return (
    <div className="veil compass-veil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="compass" role="dialog" aria-label="Go to a room: press its letter">
        <svg className="compass-rose" viewBox="-235 -235 470 470" aria-hidden>
          <circle r={R} /><circle r="226" className="faint" />
          <path className="red" d={Array.from({ length: n }, (_, i) => { const [x, y] = pos((i * 3) % n); return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}` }).join('') + 'Z'} />
        </svg>
        {room(areas[0], 0, 0, 0)}
        {outer.map((a, i) => room(a, ...pos(i), i + 1))}
        <div className="compass-foot">
          {[...(owner ? ELSEWHERE : []).map((t) => [t.key!, t.name, t.plain, t.to!] as const), ['?', 'Lexicon', 'Help', '/lexicon'] as const].map(([k, name, plain, to]) => (
            <a key={k} href={to} onClick={(e) => { e.preventDefault(); close(); go(to) }}><kbd>{k}</kbd><b>{name}</b><small>{plain}</small></a>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Global keys. Never fires while typing. */
export function useKeys(toggleScroll: () => void) {
  useEffect(() => {
    let g = 0, showing = 0
    const closeCompass = () => { clearTimeout(showing); g = 0; if (useHub.getState().compass) useHub.setState({ compass: false }) }
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (usePrefs.getState().touring) return; closeCompass(); useHub.setState({ palette: !useHub.getState().palette }); return }
      const el = e.target as HTMLElement
      if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || e.metaKey || e.ctrlKey || e.altKey || useHub.getState().palette || usePrefs.getState().touring) return
      // After g, a room's letter takes you there. Wait a moment and the compass shows the letters.
      if (g && (useHub.getState().compass || Date.now() - g < 900)) {
        const k = e.key.toLowerCase()
        e.stopImmediatePropagation() // no room below hears the second key of a chord
        const s = useHub.getState(), owner = isHubOwner(s.me), areas = visibleAreas(owner, s.projects.length > 0)
        const a = areas.find((x) => x.key === k) ?? areas.find((x) => x.id === KEY_ALIAS[k]) ?? (k === 'g' ? areas[0] : undefined)
        const to = a ? '/' + a.id : (owner ? ELSEWHERE : []).find((t) => t.key === k)?.to ?? (k === '?' ? '/lexicon' : undefined)
        closeCompass()
        if (to) { e.preventDefault(); go(to) }
        return
      }
      if (e.key === 'g') { e.stopImmediatePropagation(); g = Date.now(); clearTimeout(showing); showing = window.setTimeout(() => useHub.setState({ compass: true }), 300) }
      else if (e.key === 's') toggleScroll()
      else if (e.key === '/') { e.preventDefault(); go('/library'); setTimeout(() => document.querySelector<HTMLInputElement>('.lib-search input')?.focus(), 60) }
      else if (e.key === 'c') { e.preventDefault(); cast({ verb: 'summon', from: null, to: 'rail:orison' }); void api.createNote({ body: '' }).then((n) => go('/orison/' + n.id)) }
      else if (e.key === '?') go('/lexicon')
      else if (e.key === 'Escape') closeCompass()
    }
    // In the capture phase, so the chord is settled before any room's own keys see the event.
    window.addEventListener('keydown', h, true)
    return () => { window.removeEventListener('keydown', h, true); clearTimeout(showing) }
  }, [toggleScroll])
}
