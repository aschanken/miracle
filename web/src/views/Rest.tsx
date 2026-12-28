// Epiphany and the Host: two of the quieter rooms. (The Scriptorium has a room of its own: Library.tsx.)
import { useEffect, useRef, useState } from 'react'
import { api, type Artifact, type TrashedArtifact } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { go, linkProps, usePath } from '../router'
import { Empty, PageHead } from '../shell'
import { Eye, HoldSeal, Icon } from '../sigils'
import { ago, since, attempt, choirSays, isHubOwner, useHub } from '../store'
import { ArtifactCards, ArtifactViewer, Related } from './parts'

type ArtLens = 'all' | 'pinned' | 'living' | 'together' | 'shared' | 'waiting' | 'archive' | 'trash' | `tag:${string}`
const artLensName = (l: ArtLens) => l === 'all' ? 'All' : l === 'pinned' ? 'Pinned' : l === 'living' ? 'Living' : l === 'together' ? 'Shared with partner' : l === 'shared' ? 'Shared outside' : l === 'waiting' ? 'Waiting on you' : l === 'archive' ? 'Archive' : l === 'trash' ? 'Trash' : '#' + l.slice(4)
const ART_LENS_HINT: Partial<Record<ArtLens, string>> = { living: 'Pages whose numbers are pushed to them, so they stay current without being written again', together: 'Pages shared between the two of you inside the hub', waiting: 'Pages with something sent from outside that waits for an owner', archive: 'Out of the list, still openable and still found by search', trash: 'Removed pages. They can be put back; only an owner deletes one for good' }
const artSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

export function Epiphany() {
  const tick = useHub((s) => s.tick.artifact ?? 0)
  const projects = useHub((s) => s.projects)
  const owner = useHub((s) => isHubOwner(s.me))
  const [all, setAll] = useState<Artifact[] | null>(null)
  const [open, setOpen] = useState<Artifact | null>(null)
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 180); return () => clearTimeout(t) }, [q])
  const [lens, setLens] = useState<ArtLens>('all')
  const [shelves, setShelves] = useState(false)
  const [trash, setTrash] = useState<TrashedArtifact[]>([])
  const [n, setN] = useState(0)
  const bump = () => setN((x) => x + 1)
  // Archived pages come too, so the shelves can count them; they are left out below unless asked for or searched for.
  useEffect(() => { let live = true; api.artifacts(undefined, { q: dq || undefined, archived: true }).then((l) => live && setAll(l)).catch(() => live && setAll([])); return () => { live = false } }, [tick, dq, n])
  useEffect(() => { let live = true; api.artifactTrash().then((t) => live && setTrash(t)).catch(() => live && setTrash([])); return () => { live = false } }, [tick, n])
  // /epiphany/<id> opens that page, so a note can point straight at what was gathered from it.
  const wanted = usePath()[1]
  useEffect(() => { const a = wanted && all?.find((x) => x.id === wanted); if (a) setOpen(a) }, [wanted, all])
  const kept = (all ?? []).filter((a) => !a.archivedAt)
  const isPartnerShared = (a: Artifact) => !!((a.shared && a.shared.length > 0) || (a.access && a.access !== 'owner'))
  const count = (l: ArtLens) => l === 'all' ? kept.length : l === 'pinned' ? kept.filter((a) => a.pinned).length : l === 'living' ? kept.filter((a) => a.data?.length).length : l === 'together' ? kept.filter(isPartnerShared).length : l === 'shared' ? kept.filter((a) => a.share).length : l === 'waiting' ? kept.filter((a) => a.inbox > 0).length : l === 'archive' ? (all ?? []).filter((a) => a.archivedAt).length : l === 'trash' ? trash.length : kept.filter((a) => a.tags?.includes(l.slice(4))).length
  const list = !all ? null
    : lens === 'archive' ? all.filter((a) => a.archivedAt)
    : (dq ? all : kept).filter((a) => lens === 'pinned' ? a.pinned : lens === 'living' ? a.data?.length : lens === 'together' ? isPartnerShared(a) : lens === 'shared' ? a.share : lens === 'waiting' ? a.inbox > 0 : lens.startsWith('tag:') ? a.tags?.includes(lens.slice(4)) : true)
  const tags = [...new Set(kept.flatMap((a) => a.tags ?? []))].sort()
  // A shelf that has emptied (the last pinned page unpinned, the trash emptied) is left for the whole list.
  useEffect(() => { if (all && lens !== 'all' && lens !== 'trash' && lens !== 'archive' && !dq && count(lens) === 0) setLens('all') }, [all, lens, dq])
  // Grouped by where each belongs: the hub's own first, then one group per project, each with a way to that project.
  const scopes = [...new Set((list ?? []).map((a) => a.scope))].sort((x, y) => (x === 'global' ? -1 : y === 'global' ? 1 : x.localeCompare(y)))
  const nameOf = (scope: string) => (scope === 'global' ? 'The whole hub' : projects.find((p) => p.id === scope)?.name ?? scope)
  const isProject = (scope: string) => projects.some((p) => p.id === scope)
  const chip = (l: ArtLens, always = false) => { const c = count(l); return (always || c > 0 || lens === l) && <button key={l} className={`chip ${lens === l ? 'on' : ''}`} aria-pressed={lens === l} title={ART_LENS_HINT[l]} onClick={() => setLens(lens === l && l !== 'all' ? 'all' : l)}>{l.startsWith('tag:') ? <span data-own>{artLensName(l)}</span> : artLensName(l)}<em className={l === 'waiting' && c ? 'red' : ''}>{c}</em></button> }
  const nothing = !!all && all.length === 0 && !dq && trash.length === 0
  return (
    <div className="page epiphany">
      <PageHead icon="epiphany" title="Epiphany" term="epiphany" sub="Pages your agents make: reports, forms, dashboards. Every version is kept. A project's own are also on its Ladder page, under Artifacts." />
      {nothing && <Empty title="No artifacts yet." script="made manifest" acts={<button className="primary" onClick={() => go('/voice/voice')}>Ask the Voice for a report</button>}>Any agent can make one. Ask for a report or a dashboard and it arrives here.</Empty>}
      {!nothing && all && <>
        <div className="note-search art-find">
          <Icon name="search" size={15} />
          <input type="search" placeholder="Search every page by its words, archive too" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search artifacts" />
          <button type="button" className={`chip more ${shelves ? 'on' : ''}`} aria-expanded={shelves} onClick={() => setShelves(!shelves)} title="Tags, archive, trash">{shelves ? 'Less' : 'Shelves'}{trash.length > 0 && !shelves && <em>{trash.length} in the trash</em>}</button>
        </div>
        <div className="shelf art-shelf" role="group" aria-label="Which pages to show">{chip('all', true)}{chip('pinned')}{chip('living')}{chip('together')}{owner && chip('shared')}{owner && chip('waiting')}</div>
        {(shelves || /^(archive|trash|tag:)/.test(lens)) && <>
          <div className="shelf art-shelf">{chip('archive', true)}{chip('trash', true)}</div>
          {tags.length > 0 && <div className="shelf art-shelf"><small>Tags</small>{tags.slice(0, 30).map((t) => chip(`tag:${t}`))}</div>}
        </>}
      </>}
      {lens === 'trash' && !dq ? (
        <ul className="rows wide art-trash">
          {trash.map((t) => (
            <li key={t.id}><div className="row trashed"><i className="knot k-gone" /><div><b>{t.title}</b><small>{`${nameOf(t.scope)} · ${t.versions === 1 ? 'one version' : `${t.versions} versions`} · ${artSize(t.bytes)}`}</small></div>
              <span className="meta"><time title={`Removed by ${t.trashedBy}`}>{ago(t.trashedAt)}</time><button className="tiny" onClick={async () => { await attempt(() => api.restoreArtifact(t.id), 'It is back, with everything it had.'); bump() }}>Put back</button>{owner && <HoldSeal small label="Delete for good" onSeal={async () => { await attempt(() => api.purgeArtifact(t.id), 'Deleted for good.'); bump() }} />}</span></div></li>
          ))}
          {!trash.length && <Empty title="The trash is empty." script="nothing lost">A page moved to the trash waits here, with what it stored, until an owner deletes it for good.</Empty>}
          {trash.length > 1 && owner && <li className="trash-foot"><small>Emptying cannot be undone.</small><HoldSeal small label={`Empty the trash (${trash.length})`} onSeal={async () => { await attempt(() => api.emptyArtifactTrash(), 'The trash is empty.'); bump() }} /></li>}
        </ul>
      ) : <>
        {list && !list.length && !nothing && <Empty title={dq ? `Nothing says “${dq}”.` : lens === 'archive' ? 'Nothing is archived.' : 'Nothing here.'} script="not found">{dq ? 'Search reads each page’s title, its description, its tags and its own words.' : lens === 'archive' ? 'An archived page leaves the list but can still be opened and is still found by search. Archive one from its About panel.' : 'No page is on this shelf.'}</Empty>}
        {scopes.map((scope) => (
          <section key={scope} className="art-group">
            {scopes.length > 1 && <h2 className="rule"><span>{nameOf(scope)}</span>{isProject(scope) && <a className="chip" {...linkProps(`/labors/${scope}/artifacts`)}><Icon name="labors" size={12} /> its Ladder</a>}</h2>}
            <ArtifactCards list={list!.filter((a) => a.scope === scope)} onOpen={setOpen} scopeName={scopes.length > 1 ? undefined : nameOf} />
          </section>
        ))}
      </>}
      {open && <ArtifactViewer key={open.id} a={open} onClose={() => { setOpen(null); bump() }} home={isProject(open.scope) ? [`${nameOf(open.scope)}'s Ladder`, `/labors/${open.scope}/artifacts`] : undefined} />}
    </div>
  )
}

export function Plugins() {
  const plugins = useHub((s) => s.plugins)
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const choir = useHub((s) => s.choir)
  const [panel, setPanel] = useState<string | null>(null)
  const groups: [string, string][] = [['private', 'Yours alone'], ['bundled', 'Bundled'], ['core', 'The thin core']]
  const shown = plugins.find((p) => p.id === panel?.split('/')[0])
  // A plugin may offer its panel as an MCP App, which speaks to the hub through the hub's own bridge script.
  const app = shown?.apps?.find((x) => x.name === panel?.split('/')[1])
  const frame = useRef<HTMLIFrameElement>(null)
  const [tall, setTall] = useState(0)
  useEffect(() => {
    if (!shown || !app) return
    let ctrl: { dispose: () => void } | undefined
    let off = false
    setTall(0)
    void appHost().then((host) => { if (!off && frame.current) ctrl = host.mount(frame.current, { pluginId: shown.id, theme: getComputedStyle(document.documentElement).colorScheme.trim() === 'light' ? 'light' : 'dark', onSizeChanged: (z: { height?: number }) => { if (typeof z.height === 'number') setTall(Math.round(z.height)) } }) }).catch(() => {})
    return () => { off = true; ctrl?.dispose() }
  }, [shown?.id, app?.name])
  // The panel bridge: a sandboxed panel asks the shell to call a tool. It may only call its own plugin's tools,
  // and the hub still checks the signed-in person, so a gated tool stays an owner's to call.
  useEffect(() => {
    if (!shown?.panel || app) return
    const onMessage = async (ev: MessageEvent) => {
      const d = ev.data
      if (ev.source !== frame.current?.contentWindow || d?.type !== 'tool' || typeof d.name !== 'string' || d.id == null) return
      const reply = (m: object) => (ev.source as Window).postMessage({ id: d.id, ...m }, '*')
      if (!d.name.startsWith(`${shown.id}.`)) return reply({ ok: false, error: `A panel may only call its own plugin's tools.` })
      try { reply({ ok: true, result: (await api.callTool(d.name, d.args ?? {})).result }) } catch (e) { reply({ ok: false, error: e instanceof Error ? e.message : String(e) }) }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [shown?.id, shown?.panel, app?.name])
  return (
    <div className="page">
      <PageHead icon="plugins" title="Host" term="plugins" sub={<>Every feature is a plugin. Its tools belong to you, your agents and the <Word id="invocation">invocation</Word> alike.</>} />
      {choir && (
        <section className="choir-plaque plaque">
          <Eye busy={!!choir.current} queue={choir.queue.you + choir.queue.errands + choir.queue.vigil} size={84} label="The Choir" />
          <div>
            <h3><Word id="choir" /> <small className={choir.reachable ? 'dim' : 'red'}>{choirSays(choir)}{choir.reachable ? '' : ' · unreachable'}</small></h3>
            <p>{choir.current ? <>Now: <b>{choir.current.label}</b> on the {choir.current.lane} lane.</> : 'At rest.'} Waiting: {choir.queue.you} for you, {choir.queue.errands} for errands, {choir.queue.vigil} for the Vigil.</p>
            <div className="acts">{choir.models.map((m) => <span key={m.id} className={`chip ${m.loaded ? 'lit' : ''}`}>{m.id}<em>{m.role}</em></span>)}</div>
            <small className="dim">Today: {choir.today.calls} calls · {(choir.today.tokensIn / 1000).toFixed(1)}k in · {(choir.today.tokensOut / 1000).toFixed(1)}k out · ${choir.today.cloudUsd.toFixed(2)} cloud</small>
          </div>
        </section>
      )}
      {groups.map(([kind, title]) => {
        const list = plugins.filter((p) => p.kind === kind)
        return list.length ? (
          <section key={kind}><h2 className="rule"><span>{title}</span></h2>
            <div className="cards">{list.map((p) => (
              <div key={p.id} className={`card plaque plugin ps-${p.enabled ? p.status : 'off'}`}>
                <Icon name={p.rail?.glyph ?? 'plugins'} size={26} />
                <div>
                  <h3>{p.name}{p.kind !== 'core' && <small>tier {p.tier}</small>}</h3>
                  <p>{p.description}</p>
                  {p.error && <p className="red">{p.error}</p>}
                  {p.tools.length > 0 && <small>{p.tools.length} tools: {p.tools.slice(0, 4).join(', ')}{p.tools.length > 4 ? '…' : ''}</small>}
                  {p.enabled && (p.panel || !!p.apps?.length) && <span className="plugin-opens">
                    {p.panel && <button className="chip" onClick={() => setPanel(p.id)}>open its panel</button>}
                    {p.apps?.map((x) => <button key={x.name} className="chip" title={x.tool ? `The view that goes with ${x.tool}` : undefined} onClick={() => setPanel(`${p.id}/${x.name}`)}>{p.panel || p.apps!.length > 1 ? `open ${x.name}` : 'open its panel'}</button>)}
                  </span>}
                </div>
                {owner && (p.kind === 'private' || (p.kind === 'bundled' && !['orison', 'ladder', 'scriptorium', 'epiphany'].includes(p.id))) ? <button role="switch" aria-checked={p.enabled} className={`switch ${p.enabled ? 'on' : ''}`} aria-label={`${p.name} enabled`} onClick={async () => { cast({ verb: p.enabled ? 'banish' : 'summon', from: undefined, to: undefined }); await attempt(() => api.togglePlugin(p.id, !p.enabled)); useHub.getState().refresh('plugins', 'tools') }}><i /></button> : null}
              </div>
            ))}</div>
          </section>
        ) : null
      })}
      {!plugins.length && <Empty title="The Host is not answering." />}

      <p className="dim">People, agent tokens and secrets are in <a {...linkProps('/settings')}>Settings</a>.</p>

      {shown && (app || shown.panel) && (
        <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && setPanel(null)}>
          <div className="viewer plaque"><header><b>{shown.name}</b>{app && <small className="dim">{app.name}</small>}<div className="spacer" /><button className="ghost icon-btn" onClick={() => setPanel(null)} aria-label="Close"><Icon name="x" size={16} /></button></header>
            {/* Never allow-same-origin: a panel is another program's page. Popups are allowed so its links to other sites open in a tab of their own. */}
            {app
              ? <iframe key={app.name} ref={frame} src={`/api/plugins/${shown.id}/apps/${encodeURIComponent(app.name)}`} title={`${shown.name}: ${app.name}`} sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox" style={tall ? { minHeight: Math.min(tall, 4000) } : undefined} />
              : <iframe ref={frame} src={shown.panel} title={shown.name} sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox" />}
          </div>
        </div>
      )}
    </div>
  )
}

export interface AppHost { mount: (frame: HTMLIFrameElement, opts: Record<string, unknown>) => { dispose: () => void } }
let hostScript: Promise<AppHost> | undefined
/** The hub's bridge for MCP App panels, fetched once the first time such a panel is opened. */
export function appHost(): Promise<AppHost> {
  return (hostScript ??= new Promise<AppHost>((ok, no) => {
    const el = document.createElement('script')
    el.src = '/plugins/_apphost.js'
    el.onload = () => { const h = (window as unknown as { MiracleAppHost?: AppHost }).MiracleAppHost; if (h) ok(h); else no(new Error('The hub sent no app bridge.')) }
    el.onerror = () => { hostScript = undefined; no(new Error('The app bridge did not load.')) }
    document.head.appendChild(el)
  }))
}
