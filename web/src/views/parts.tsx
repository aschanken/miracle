// Pieces more than one room shows: an errand's row, its stream, its diff, its seal,
// and the petition that blocks it. The Ladder and the Errands room both draw from here.
import { useEffect, useState } from 'react'
import { api, WAITING, type Artifact, type ArtifactSource, type ArtifactVersion, type Dataset, type Errand, type ErrandMessage, type NotePerson, type NoteShare, type NoteSummary, type OnSubmit, type Petition, type RelatedItem, type RelatedKind, type Seal, type SealVerifierWithVisual, type Share, type ShareTunnel, type Submission, type VisualAssay } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { gist, Md } from '../md'
import { linkProps } from '../router'
import { Empty, State } from '../shell'
import { HoldSeal, Icon, Ophan, toll } from '../sigils'
import { ago, attempt, isHubOwner, since, useHub, worksHere } from '../store'
import { DISMISSED, dismissed, PetitionCard } from './Altar'
import '../epiphany.css'

/** The first thing a brief says after its own title: the title is already on the row. */
const briefLine = (e: Errand) => e.brief.split('\n').map((l) => l.replace(/[#*`]/g, '').trim()).filter((l) => l && l !== e.title && !/^#/.test(l)).join(' ').slice(0, 120)

/** Take errands off the lists. Nothing is lost, so it asks nothing first and offers the way back. */
export async function removeErrands(list: Errand[]): Promise<boolean> {
  const { toast, refresh } = useHub.getState()
  const ids = list.map((e) => e.id)
  if (!(await attempt(() => api.removeErrands(ids)))) return false
  refresh('errands', 'altar', 'projects')
  toast(ids.length === 1 ? 'Errand removed.' : `${ids.length} errands removed.`, 'info', { label: 'Undo', run: () => void putBackErrands(ids) })
  return true
}
export async function putBackErrands(ids: string[]): Promise<void> {
  if (await attempt(() => api.restoreErrands(ids), ids.length === 1 ? 'It is back.' : 'They are back.')) useHub.getState().refresh('errands', 'altar', 'projects')
}

export function ErrandRows({ list }: { list: Errand[] }) {
  const owner = useHub((s) => isHubOwner(s.me))
  if (!list.length) return <Empty title="No errands." script="one rung one errand">Open a rung of a plan and send one, or ask a Senior.</Empty>
  return (
    <ul className="rows wide">
      {list.map((e) => (
        <li key={e.id} className={owner ? 'errand-li' : undefined}><a className={`row errand-row st-${e.state}`} data-entity={`errand:${e.id}`} {...linkProps('/errands/' + e.id)}>
          <Ophan state={e.state} cloud={!worksHere(e.worker)} spent={e.budget.tokens ? e.spent.tokens / e.budget.tokens : 0} size={26} />
          <div><b>{e.title}</b><small>{e.progress?.doing ?? (gist(e.seal?.diffSummary ?? e.summary) || briefLine(e))}</small></div>
          <span className="meta"><em>{e.worker}{e.state === 'working' && e.progress?.percent != null ? ` · ${Math.round(e.progress.percent)}%` : ''}</em><time>{ago(e.updatedAt)}</time></span>
          <State s={e.state} />
          {/* How far along it says it is, drawn along the foot of its row. */}
          {e.state === 'working' && e.progress?.percent != null && <i className="row-progress" aria-hidden style={{ ['--f' as any]: (e.progress.percent / 100).toFixed(3) }} />}
        </a>
          {/* One that is at work is stopped from its own page, where you can see what you would be stopping. */}
          {owner && <button type="button" className="icon-btn ghost row-remove" disabled={e.state === 'working'} title={e.state === 'working' ? 'It is working. Open it to stop and remove it.' : 'Remove this errand. You can put it back.'} aria-label={`Remove ${e.title}`} onClick={() => void removeErrands([e])}><Icon name="trash" size={15} /></button>}
        </li>
      ))}
    </ul>
  )
}

/** Runs of four or more tool calls fold into one line, so the words stand out. */
export function group(ms: ErrandMessage[]): (ErrandMessage | ErrandMessage[])[] {
  const out: (ErrandMessage | ErrandMessage[])[] = []
  let run: ErrandMessage[] = []
  const flush = () => { if (run.length >= 4) out.push(run); else out.push(...run); run = [] }
  for (const m of ms) { if (m.kind === 'tool') run.push(m); else { flush(); out.push(m) } }
  flush()
  return out
}

export function Line({ m }: { m: ErrandMessage }) {
  if (m.kind === 'tool') return <div className="line tool"><code>{m.text}</code><time>{ago(m.ts)}</time></div>
  if (m.kind === 'status') return <div className="line system">{m.text}</div>
  if (m.kind === 'permission') return <div className="line permission"><Icon name="key" size={14} /><span><b>{m.role === 'scryer' ? 'Scryer' : 'Worker'}</b> {m.text}</span></div>
  return <div className={`line say ${m.role}`}><span className="who">{m.role}</span><Md src={m.text} /><time>{ago(m.ts)}</time></div>
}

export function Diff({ text }: { text: string }) {
  if (!text.trim()) return <p className="dim pad">No changes yet.</p>
  return <pre className="diff">{text.split('\n').map((l, i) => <span key={i} className={l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? 'file' : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}>{l + '\n'}</span>)}</pre>
}

/** Extract the optional visual assay from a Seal's verifier. */
export const sealVisual = (seal?: Seal): VisualAssay | undefined =>
  (seal?.verifier as SealVerifierWithVisual | undefined)?.visual

/** The receipt a finished errand leaves: what the check said, what a second reader made of it, and what changed. */
export function SealCard({ seal, bare, errand, said }: { seal: Seal; bare?: boolean; /** what changed is already told beside it, so it is not told twice */ said?: boolean; /** its errand, when the picture taken of its page should be shown */ errand?: string }) {
  const visual = sealVisual(seal)
  return (
    <div className={`seal-card ${bare ? '' : 'plaque'} v-${seal.verdict}`}>
      <header><Icon name="seal" size={30} /><div><h3><Word id="seal" /></h3><small>{seal.verdict === 'pass' ? 'the check passed' : seal.verdict === 'fail' ? 'the check failed' : 'no check ran'}{seal.approvedBy ? ` · approved by ${seal.approvedBy}` : ''}</small></div></header>
      {!said && <Md src={seal.diffSummary} className="told" />}
      {seal.check && <details><summary><code>{seal.check.command}</code> → exit {seal.check.exitCode}</summary><pre>{seal.check.output}</pre></details>}
      <SecondReader seal={seal} />
      {(errand && (seal.shot || visual)) ? <SealVisualAssay errand={errand} seal={seal} /> : visual ? <VisualAssayCard visual={visual} /> : null}
      <small className="dim">{seal.filesChanged} files · written {since(seal.sealedAt)}</small>
    </div>
  )
}

const READER: Record<string, string> = { pass: 'A second reader agrees it is done', doubt: 'A second reader has doubts', fail: 'A second reader says it is not done' }
/** A model that read the diff against the done-when, after the check. Its doubts come first, since those are what a person should weigh. */
export function SecondReader({ seal, open }: { seal: Seal; /** reasons shown without a click */ open?: boolean }) {
  const v = seal.verifier
  if (!v) return seal.verifierSkipped ? <p className="reader skipped"><Icon name="eye" size={13} /> {`No second reader looked: ${seal.verifierSkipped}`}</p> : null
  const said = [...v.unmet.map((u) => ['unmet', u] as const), ...v.reasons.map((r) => ['why', r] as const)]
  return (
    <details className={`reader r-${v.verdict}`} open={open ?? v.verdict !== 'pass'}>
      <summary><Icon name={v.verdict === 'pass' ? 'check' : 'eye'} size={14} /><b>{READER[v.verdict]}</b>{v.model && <small data-own>{v.model}</small>}</summary>
      {said.length > 0 ? <ul>{said.map(([k, t], i) => <li key={i} className={k}>{k === 'unmet' && <em>not met</em>}<span data-own><Md src={t} className="tight" /></span></li>)}</ul> : <p className="dim">It gave no reasons.</p>}
      {v.recommended === 'send_back' && <p className="reader-rec">It suggests sending the work back.</p>}
    </details>
  )
}

/** The picture the hub took of the errand's page when it sealed. */
export function SealShot({ errand, at }: { errand: string; at?: string }) {
  const [ok, setOk] = useState(true)
  const src = `/api/errands/${errand}/shot${at ? `?t=${encodeURIComponent(at)}` : ''}`
  return ok ? <a className="seal-shot" href={src} target="_blank" rel="noreferrer" title="Open the picture"><img src={src} alt="What the errand's page looked like when it was sealed" loading="lazy" onError={() => setOk(false)} /></a> : null
}

const ASSAY_LABEL: Record<VisualAssay['verdict'], string> = {
  pass: 'Pass',
  doubt: 'Doubt',
  fail: 'Fail',
}

export function VisualAssayCard({ visual, onSendBack }: { visual: VisualAssay; onSendBack?: (issuesText: string) => void }) {
  return (
    <div className={`visual-assay va-${visual.verdict}`}>
      <header className="va-head">
        <Icon name={visual.verdict === 'pass' ? 'check' : 'camera'} size={14} />
        <b><Word id="assay" bare>Visual Assay</Word></b>
        <span className={`va-badge vb-${visual.verdict}`}>{ASSAY_LABEL[visual.verdict]}</span>
        <span className="spacer" />
        {visual.model && <small data-own>{visual.model}</small>}
      </header>
      {visual.issues.length > 0 ? (
        <ul className="va-issues">
          {visual.issues.map((issue, idx) => (
            <li key={idx} data-own><Md src={issue} className="tight" /></li>
          ))}
        </ul>
      ) : (
        <p className="dim va-clean">Rendered cleanly with no visual issues noted.</p>
      )}
      {onSendBack && visual.issues.length > 0 && visual.verdict !== 'pass' && (
        <button
          type="button"
          className="chip"
          style={{ alignSelf: 'flex-start', marginTop: 4 }}
          onClick={() => onSendBack(visual.issues.map((x) => `Visual issue: ${x}`).join('\n'))}
        >
          Prefill visual issues to send back
        </button>
      )}
    </div>
  )
}

/** Side-by-side screenshot (`shot.png`) and vision model Visual Assay card. */
export function SealVisualAssay({ errand, seal, onSendBack }: { errand: string; seal: Seal; onSendBack?: (issuesText: string) => void }) {
  const visual = sealVisual(seal)
  return (
    <div className={`seal-visual-wrap ${visual ? 'has-assay' : ''}`}>
      {(seal.shot || visual) && <SealShot errand={errand} at={seal.sealedAt} />}
      {visual && <VisualAssayCard visual={visual} onSendBack={onSendBack} />}
    </div>
  )
}

const KIND_ICON: Record<RelatedKind, string> = { note: 'orison', rung: 'ladder', spec: 'compass', doc: 'library', artifact: 'epiphany', errand: 'errands' }
const KIND_WORD: Record<RelatedKind, string> = { note: 'note', rung: 'rung', spec: 'spec', doc: 'document', artifact: 'artifact', errand: 'errand' }
/** What else in the hub touches this thing: first what is tied to it outright, then what only resembles it. */
export function Related({ kind, id, bare, leave, none }: { kind: RelatedKind; id: string; bare?: boolean; leave?: () => void; /** what to say when nothing is related; nothing is drawn otherwise */ none?: string }) {
  const family = kind === 'rung' || kind === 'spec' ? 'plan' : kind === 'doc' ? 'library' : kind
  const tick = useHub((s) => s.tick[family] ?? 0)
  const [items, setItems] = useState<RelatedItem[] | null>(null)
  useEffect(() => { let live = true; api.related(kind, id).then((r) => live && setItems(r.items)).catch(() => live && setItems([])); return () => { live = false } }, [kind, id, tick])
  if (!items?.length) return items && none ? <p className="dim related-none">{none}</p> : null
  const hard = items.filter((i) => i.weight >= 0.5)
  const soft = items.filter((i) => i.weight < 0.5)
  const row = (i: RelatedItem) => (
    <li key={i.kind + i.id}><a href={i.href} onClick={(e) => { linkProps(i.href).onClick(e); leave?.() }} data-entity={i.kind === 'errand' || i.kind === 'note' || i.kind === 'artifact' ? `${i.kind}:${i.id}` : undefined}>
      <Icon name={KIND_ICON[i.kind] ?? 'compass'} size={14} /><span><b data-own>{i.title}</b><small>{`${KIND_WORD[i.kind] ?? i.kind} · ${i.why}`}</small></span>
    </a></li>
  )
  return (
    <div className={`related ${bare ? '' : 'plaque'}`}>
      <h4>Related</h4>
      {hard.length > 0 && <ul>{hard.map(row)}</ul>}
      {soft.length > 0 && <details open={!hard.length}><summary>{`${soft.length} that ${soft.length === 1 ? 'looks' : 'look'} alike`}</summary><ul>{soft.map(row)}</ul></details>}
    </div>
  )
}

/** What an errand is waiting on is answered where you are, not hunted for on the Altar. */
export function BlockingPetition({ p, to = 'rail:altar' }: { p: Petition; to?: string }) {
  const [leaving, setLeaving] = useState<number>()
  const answer = async (i: number) => {
    setLeaving(i)
    if (p.undoable) cast({ verb: 'send', to, sigil: p.options[i].label })
    const r = await attempt(() => api.answer(p.id, i))
    if (!r) setLeaving(undefined); else useHub.getState().refresh('altar', 'errands', 'projects')
  }
  const dismiss = async (reply?: string) => {
    setLeaving(DISMISSED)
    if (reply) cast({ verb: 'send', to, sigil: 'dismiss' })
    const r = await attempt(() => api.dismissPetition(p.id, reply))
    if (!r) return setLeaving(undefined)
    dismissed(p.id, reply)
    useHub.getState().refresh('altar', 'errands', 'projects')
  }
  return <div className="blocking"><PetitionCard p={p} first={false} leaving={leaving} onAnswer={(i) => void answer(i)} onDismiss={(reply) => void dismiss(reply)} /></div>
}

// ── Artifacts: the framed cards and the viewer, for Epiphany and for a project's own page ──
function ArtifactCardPreview({ a }: { a: Artifact }) {
  const [shotFailed, setShotFailed] = useState(false)
  if (a.check && !shotFailed) {
    return (
      <img
        src={`/api/artifacts/${encodeURIComponent(a.id)}/shot?v=${a.versions}`}
        alt=""
        loading="lazy"
        onError={() => setShotFailed(true)}
      />
    )
  }
  // Inert scriptless preview (`?preview=1` + `sandbox=""`) so thumbnails never execute JS, mint passes, or open SSE streams.
  return <iframe src={`/a/${a.id}/?preview=1`} title={a.title} sandbox="" loading="lazy" tabIndex={-1} />
}

export function ArtifactCards({ list, onOpen, scopeName }: { list: Artifact[]; onOpen: (a: Artifact) => void; /** shown under each card, when the cards are not already grouped by where they belong */ scopeName?: (scope: string) => string }) {
  return (
    <div className="icons">
      {list.map((a) => (
        <button key={a.id} className="icon-card" data-entity={`artifact:${a.id}`} onClick={() => { cast({ verb: 'reveal' }); onOpen(a) }}>
          {/* A framed icon: screenshot when checked, or inert scriptless preview. */}
          <div className="frame"><ArtifactCardPreview a={a} /></div>
          <h3>{a.pinned && <i className="art-pin" title="Pinned" aria-label="Pinned" />}{a.title}</h3>
          {/* What it is for; or, when it was searched for, the passage that was found. */}
          {a.snippet && a.snippet !== a.title && a.snippet !== a.summary ? <p className="art-say found" data-own>{a.snippet}</p> : a.summary ? <p className="art-say" data-own>{a.summary}</p> : null}
          <small>{scopeName ? scopeName(a.scope) + ' · ' : ''}v{a.versions} · {ago(a.updatedAt)}{a.data?.length ? <span className="art-living" title={`Its numbers are pushed to it (${a.data.join(', ')}); the page is not written again when they change`}> · living</span> : ''}{((a.shared && a.shared.length > 0) || (a.access && a.access !== 'owner')) ? <span className="gilt"> · shared</span> : ''}{a.archivedAt ? <span> · archived</span> : ''}{a.inbox ? <b className="red"> · {a.inbox} waiting</b> : ''}{a.share ? <b className="shared-out" title={a.share.ready === false ? WAITING : `It has an address outside your tailnet until ${new Date(a.share.expiresAt).toLocaleString()}`}> · {a.share.ready === false ? 'sharing, not reachable yet' : a.share.stale ? `shared outside, still v${a.share.version}` : 'shared outside'}</b> : ''}{a.check ? a.check.ok ? <span className="gilt" title="The hub opened it in a browser and it rendered without errors"> · checked</span> : <b className="red check-bad" title={a.check.problems.join('\n')}> · {a.check.problems.length || 1} {a.check.problems.length === 1 ? 'problem' : 'problems'}</b> : ''}</small>
          {a.tags && a.tags.length > 0 && <span className="art-tags" data-own>{a.tags.map((t) => <i key={t}>#{t}</i>)}</span>}
        </button>
      ))}
    </div>
  )
}

export function ArtifactViewer({ a: first, onClose, home }: { a: Artifact; onClose: () => void; /** a way back to where the artifact belongs: [label, path] */ home?: [string, string] }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('input, textarea') && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [onClose])
  const tick = useHub((s) => s.tick.artifact ?? 0)
  const [mine, setMine] = useState(0)
  // The page as the hub has it now: it is pinned, described, published and given new versions while it is open here.
  const [a, setA] = useState(first)
  useEffect(() => { let live = true; api.artifact(first.id).then((x) => live && setA(x)).catch((e) => { if (live && (e as { status?: number }).status === 404) onClose() }); return () => { live = false } }, [first.id, tick, mine])
  // What people sent through this page, and what became of each. Only pages that take submissions have any.
  const takes = a.capabilities.includes('submit') || a.inbox > 0
  const [subs, setSubs] = useState<Submission[] | null>(null)
  const [side, setSide] = useState<'none' | 'subs' | 'check' | 'share' | 'related' | 'about'>(a.inbox > 0 ? 'subs' : a.check && !a.check.ok ? 'check' : 'none')
  // Every version is kept. An older one is shown in the same frame, with the same walls around it.
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const [v, setV] = useState(0) // 0 is the latest
  useEffect(() => { setV(0); if (a.versions < 2) { setVersions([]); return } let live = true; api.artifactVersions(a.id).then((l) => live && setVersions(l)).catch(() => live && setVersions([])); return () => { live = false } }, [a.id, a.versions])
  const old = versions.find((x) => x.n === v && v !== a.versions)
  const src = old ? `/a/${a.id}/?v=${old.n}` : `/a/${a.id}/`
  const owner = useHub((s) => isHubOwner(s.me))
  // The hub's list has the counts; the artifact itself only says that it is open and until when.
  const [share, setShare] = useState<Share | null>(a.share ? { artifact: a.id, title: a.title, openedAt: '', hits: 0, held: 0, ...a.share } : null)
  useEffect(() => { if (!owner) return; let live = true; api.shares().then((l) => live && setShare(l.find((x) => x.artifact === a.id) ?? null)).catch(() => {}); return () => { live = false } }, [a.id, a.share?.expiresAt, a.share?.ready, tick, owner])
  const bump = () => setMine((n) => n + 1)
  const revert = async (n: number) => { const r = await attempt(() => api.revertArtifact(a.id, n), `Version ${n} is the newest again.`); if (r) { setV(0); bump() } }
  const pin = async () => { if (await attempt(() => api.keepArtifact(a.id, { pinned: !a.pinned }), a.pinned ? 'No longer pinned.' : 'Pinned to the top.')) bump() }
  useEffect(() => { if (!takes) return; let live = true; api.artifactInbox(a.id).then((l) => live && setSubs(l)).catch(() => live && setSubs(null)); return () => { live = false } }, [a.id, takes, tick, mine])
  const waiting = subs?.filter((x) => x.state === 'waiting').length ?? 0
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="viewer plaque">
        <header>
          <Icon name="epiphany" size={18} className="red" /><b>{a.title}</b><small className="dim">{a.capabilities.join(' · ') || 'no capabilities'}</small><div className="spacer" />
          <button className={`chip subs-tab pin-tab ${a.pinned ? 'on' : ''}`} aria-pressed={!!a.pinned} title={a.pinned ? 'Pinned to the top of its list. Press to unpin.' : 'Keep this page at the top of its list'} onClick={() => void pin()}>{a.pinned ? 'Pinned' : 'Pin'}</button>
          <button className={`chip subs-tab ${side === 'about' ? 'on' : ''}`} aria-pressed={side === 'about'} title="What this page is for, where its numbers come from, its source, and where it is kept" onClick={() => setSide(side === 'about' ? 'none' : 'about')}>About{a.data && a.data.length > 0 && <em className="art-living">living</em>}</button>
          {takes && subs && <button className={`chip subs-tab ${side === 'subs' ? 'on' : ''}`} aria-pressed={side === 'subs'} title="What was sent through this page, and what became of it" onClick={() => setSide(side === 'subs' ? 'none' : 'subs')}>Submissions{waiting ? <em className="red">{waiting} waiting</em> : <em>{subs.length}</em>}</button>}
          {a.check && <button className={`chip subs-tab check-tab ${a.check.ok ? 'ok' : 'bad'} ${side === 'check' ? 'on' : ''}`} aria-pressed={side === 'check'} title="The hub opens every page an agent makes in a browser and looks for errors" onClick={() => setSide(side === 'check' ? 'none' : 'check')}><Icon name={a.check.ok ? 'check' : 'flame'} size={12} />{a.check.ok ? 'Check passed' : `${a.check.problems.length || 1} ${a.check.problems.length === 1 ? 'problem' : 'problems'}`}</button>}
          <button className={`chip subs-tab share-tab ${share || (a.shared?.length ?? 0) > 0 ? 'open' : ''} ${side === 'share' ? 'on' : ''}`} aria-pressed={side === 'share'} title="Share with your partner inside the hub, or open an outside link" onClick={() => setSide(side === 'share' ? 'none' : 'share')}><Icon name="people" size={12} />{share ? <>Shared<em className={a.share?.stale ? 'red' : ''}>{share.ready === false ? 'not reachable yet' : a.share?.stale ? `still v${a.share.version}` : `closes ${until(share.expiresAt)}`}</em></> : (a.shared?.length ?? 0) > 0 ? <>Shared<em>{a.shared!.length}</em></> : 'Share'}</button>
          <button className={`chip subs-tab ${side === 'related' ? 'on' : ''}`} aria-pressed={side === 'related'} title="The note, errand or rung this page came from, and what else touches it" onClick={() => setSide(side === 'related' ? 'none' : 'related')}>Related</button>
          {versions.length > 1 && <label className={`chip version-pick ${old ? 'old' : ''}`} title="Every version of this page is kept">
            <select value={old ? old.n : a.versions} aria-label="Version shown" onChange={(e) => setV(Number(e.target.value))}>
              {versions.map((x) => <option key={x.n} value={x.n}>{`v${x.n}${x.n === a.versions ? ' (latest)' : ''} · ${since(x.at)}${x.note ? ` · ${x.note.slice(0, 40)}` : ''}`}</option>)}
            </select>
          </label>}
          {home && <a className="chip" {...linkProps(home[1])} onClick={onClose}>{home[0]}</a>}
          <a className="ghost" href={src} target="_blank" rel="noreferrer">open alone</a>
          <button className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <div className="viewer-body">
          <div className="viewer-frame">
            {old && <p className="version-note" role="status"><span>{`This is version ${old.n}, made ${since(old.at)} by ${old.by}${old.note ? `: ${old.note}` : ''}. The page as it is now is version ${a.versions}.`}</span><span className="version-acts"><button className="chip" title={`Makes version ${a.versions + 1}, the same as version ${old.n}. The versions in between are kept.`} onClick={() => void revert(old.n)}>Bring this version back</button><button className="chip" onClick={() => setV(0)}>Back to the latest</button></span></p>}
            <iframe key={src} src={src} title={old ? `${a.title}, version ${old.n}` : a.title} sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals" />
          </div>
          {side === 'subs' && subs && <Submissions a={a} subs={subs} changed={bump} leave={onClose} />}
          {side === 'about' && <About a={a} changed={bump} leave={onClose} />}
          {side === 'check' && a.check && <RenderCheck a={a} check={a.check} />}
          {side === 'related' && <aside className="subs related-side" aria-label="Related"><header><b>Related</b><small>What this page came from, and what else in the hub touches it.</small></header><Related kind="artifact" id={a.id} bare leave={onClose} none="Nothing else is tied to this page yet." /></aside>}
          {side === 'share' && <ShareOut a={a} share={share} owner={owner} set={setShare} changed={bump} toSubs={takes && subs ? () => setSide('subs') : undefined} />}
        </div>
      </div>
    </div>
  )
}

/** When a time to come is: "in 40 min", "in 3 hours", "in 2 days". */
export const until = (t: string) => { const m = Math.round((Date.parse(t) - Date.now()) / 60_000); return m < 1 ? 'any moment' : m < 90 ? `in ${m} min` : m < 36 * 60 ? `in ${Math.round(m / 60)} hours` : `in ${Math.round(m / 1440)} days` }
const HOURS: [number, string][] = [[1, 'an hour'], [4, '4 hours'], [24, 'a day'], [72, '3 days'], [168, 'a week']]

/** Share a page with your partner inside the hub (and optionally on the open internet for owners). */
function ShareOut({ a, share, owner, set, changed, toSubs }: { a: Artifact; share: Share | null; owner: boolean; set: (s: Share | null) => void; changed: () => void; toSubs?: () => void }) {
  const [hours, setHours] = useState(0)
  const [busy, setBusy] = useState(false)
  const [fail, setFail] = useState('')
  const [tunnel, setTunnel] = useState<ShareTunnel | null>(null)
  const [people, setPeople] = useState<NotePerson[]>([])
  useEffect(() => {
    api.artifactPeople().then(setPeople).catch(() => {})
    if (owner) api.shareTunnel().then(setTunnel).catch(() => {})
  }, [owner])
  const canManagePeople = !a.access || a.access === 'owner'
  const setPersonAccess = async (username: string, access: 'view' | 'edit' | 'none') => {
    const others = (a.shared ?? []).filter((s) => s.with !== username)
    const next: NoteShare[] = access === 'none' ? others : [...others, { with: username, can: access }]
    if (await attempt(() => api.shareArtifactPeople(a.id, next), access === 'none' ? 'Unshared.' : 'Shared inside the hub.')) {
      changed()
      useHub.getState().refresh('hearth')
    }
  }
  const open = async (said: string) => {
    setBusy(true); setFail('')
    try { const r = await api.shareArtifact(a.id, hours || undefined); set(r); useHub.getState().toast(r.ready === false ? 'The link is made. Its address is not published yet.' : said) } catch (e) { setFail(e instanceof Error ? e.message : String(e)) }
    setBusy(false)
  }
  const close = async () => { setBusy(true); if (await attempt(() => api.unshareArtifact(a.id), 'The link is closed. Its address no longer answers.')) { set(null); changed() } setBusy(false) }
  const publish = async () => { setBusy(true); if (await attempt(() => api.publishShare(a.id), `The outside link shows version ${a.versions} now.`)) changed(); setBusy(false) }
  const shown = a.share?.version
  const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => useHub.getState().toast('Copied.'), () => useHub.getState().toast('The browser would not copy it. Select the address and copy it by hand.', 'error'))
  const length = <label className="share-for"><span>{share ? 'Keep it open for' : 'Open for'}</span><select value={hours} onChange={(e) => setHours(Number(e.target.value))}><option value={0}>the usual time</option>{HOURS.map(([h, l]) => <option key={h} value={h}>{l}</option>)}</select>{share && <span>from now</span>}</label>
  return (
    <aside className="subs share" aria-label="Sharing this page">
      <header>
        <b>Share inside the hub</b>
        <small>Let your partner open this page in their own Epiphany and Scriptorium, or tuck it into a wax-sealed Parcel on the Hearth.</small>
      </header>
      <div style={{ padding: '0 16px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {canManagePeople && people.length > 0 && people.map((p) => {
          const cur = a.shared?.find((s) => s.with === p.username)?.can ?? 'none'
          return (
            <div key={p.username} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <b data-own>{p.name}</b>
              <select value={cur} aria-label={`Access for ${p.name}`} onChange={(e) => void setPersonAccess(p.username, e.target.value as any)}>
                <option value="none">Not shared</option>
                <option value="view">Can view</option>
                <option value="edit">Can edit</option>
              </select>
            </div>
          )
        })}
        {canManagePeople && people.length === 0 && <small className="dim">No other accounts on this hub yet.</small>}
        {!canManagePeople && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <small className="dim">Shared with you ({a.access})</small>
            <button className="chip" onClick={async () => { if (await attempt(() => api.leaveArtifactPeople(a.id), 'Removed from your shared pages.')) changed() }}>Step out</button>
          </div>
        )}
        <button className="chip" style={{ alignSelf: 'flex-start' }} onClick={async () => {
          if (canManagePeople && people[0] && !(a.shared ?? []).some((s) => s.with === people[0].username)) {
            await api.shareArtifactPeople(a.id, [...(a.shared ?? []), { with: people[0].username, can: 'view' }]).catch(() => {})
          }
          if (await attempt(() => api.sendHearthParcel({
            to: people[0]?.username,
            title: a.title,
            body: a.summary ? `${a.summary}\n\nTucked this Epiphany page inside for you.` : 'Made this page and tucked it inside for you.',
            kind: 'artifact',
            ref: { kind: 'artifact', id: a.id, title: a.title },
          }), 'Sealed as a Parcel on the Hearth.')) {
            toll(310); changed(); useHub.getState().refresh('hearth')
          }
        }}>
          <Icon name="seal" size={12} /> Seal as a Parcel on the Hearth
        </button>
      </div>

      {(owner || share) && (
        <>
          <header style={{ borderTop: '1px solid var(--seam)' }}><b>{share ? 'Shared outside' : 'Share outside'}</b><small>{share ? 'Anyone who has this address can open this one page until it closes. Nothing else in the hub can be reached through it.' : 'Gives this one page an address on the open internet, through a Cloudflare tunnel, for a while. Nothing else in the hub can be reached through it.'}</small></header>
          {share ? (
            <>
              <div className={`share-link ${share.ready === false ? 'pending' : ''}`}><code data-own>{share.url}</code><button onClick={() => copy(share.url)}>Copy</button></div>
              {share.ready === false && <p className="share-wait" role="status"><i className="share-pulse" />{WAITING}. A new address can take from a few minutes to about twenty before it answers; this turns on by itself when it does.</p>}
              {a.share?.stale && <div className="share-behind" role="status">
                <p>{shown && shown !== a.versions ? `The outside link still shows version ${shown}. The page here is version ${a.versions}.` : 'The numbers on this page have changed since it was published. The outside link still shows the old ones.'}</p>
                {owner ? <HoldSeal small disabled={busy} label={shown && shown !== a.versions ? `Publish version ${a.versions}` : 'Publish the new numbers'} onSeal={() => void publish()} /> : <small className="dim">An owner can publish it.</small>}
              </div>}
              <ul className="share-facts">
                {shown && !a.share?.stale && <li>{`Shows version ${shown}, as it was when it was published`}</li>}
                <li>{`Closes ${until(share.expiresAt)}, ${new Date(share.expiresAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`}</li>
                <li>{`Opened ${share.hits} ${share.hits === 1 ? 'time' : 'times'}${share.openedAt ? `, first shared ${since(share.openedAt)}` : ''}`}</li>
                {share.held > 0 && <li>{`${share.held} sent through it, held until you let ${share.held === 1 ? 'it' : 'them'} in`}{toSubs && <> · <button className="link" onClick={toSubs}>see {share.held === 1 ? 'it' : 'them'}</button></>}</li>}
              </ul>
              {owner && <div className="share-acts">{length}<button disabled={busy} onClick={() => void open('The link stays open longer.')}>Extend</button><button className="ghost" disabled={busy} onClick={() => void close()}>Close it now</button></div>}
            </>
          ) : (
            <>
              <p className="share-note">Whoever has the address sees the page as it is when you open the link, and can send its form. A later version from an agent is not shown outside until you publish it. What they send is held in Submissions until you let it in, and it cannot read or write anything of yours.</p>
              <div className="share-acts">{length}</div>
              {tunnel && <p className="share-via">{tunnel.mode === 'named' ? <>It will be at <b data-own>{tunnel.host}</b>, your own address, and works at once.</> : <>It will get one of Cloudflare’s free random addresses, which can take minutes to appear.{owner && <> <a {...linkProps('/settings/sharing')}>Use your own address</a></>}</>}</p>}
              <div className="sub-act share-go"><HoldSeal small disabled={busy} label={busy ? 'Opening…' : 'Open it to the outside'} onSeal={() => void open('The page has an outside address now.')} /><small className="dim">Hold to open. You can close it at any time.</small></div>
            </>
          )}
          {fail && <p className="share-fail" role="alert">{fail}</p>}
          <p className="dim share-note">{(share?.via ?? tunnel?.mode) === 'named' ? 'Each link gets its own ending on your address, and keeps working through a hub restart until it closes.' : 'The address is new each time and stops answering when the hub restarts.'}</p>
        </>
      )}
    </aside>
  )
}

/** What the hub saw when it opened the page itself: the problems, or that there were none, and the picture it took. */
function RenderCheck({ a, check }: { a: Artifact; check: NonNullable<Artifact['check']> }) {
  const [shot, setShot] = useState(true)
  const src = `/api/artifacts/${encodeURIComponent(a.id)}/shot?v=${a.versions}`
  return (
    <aside className="subs check" aria-label="Render check">
      <header><b>Render check</b><small>The hub opened version {a.versions} in a browser of its own {since(check.at)}, with no way out to the network, and looked for errors.</small></header>
      {check.ok ? <p className="check-ok"><Icon name="check" size={15} /> It loaded without errors, showed something, and fits the width.</p>
        : <ul className="check-problems">{(check.problems.length ? check.problems : ['It did not pass, and the hub did not say why.']).map((p, i) => <li key={i} data-own>{p}</li>)}</ul>}
      {!check.ok && <p className="dim check-note">Whoever made it has been told and may send a corrected version. If it is still broken after two tries, it is left for you on the Vigil.</p>}
      {shot && <a className="check-shot" href={src} target="_blank" rel="noreferrer" title="Open the picture"><img src={src} alt="What the hub saw" loading="lazy" onError={() => setShot(false)} /></a>}
    </aside>
  )
}

const kb = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** What a page is for, where its numbers come from, what it is made of, and where it is kept. */
function About({ a, changed, leave }: { a: Artifact; changed: () => void; leave: () => void }) {
  const tick = useHub((s) => s.tick.artifact ?? 0)
  const projects = useHub((s) => s.projects)
  const [summary, setSummary] = useState(a.summary ?? '')
  useEffect(() => setSummary(a.summary ?? ''), [a.summary])
  const [tag, setTag] = useState('')
  const [data, setData] = useState<Dataset[]>([])
  const names = (a.data ?? []).join(' ')
  // The hub tells of new data at most once a minute for each dataset, so while this is open it is asked again every few seconds.
  useEffect(() => { if (!names) { setData([]); return } let live = true; const read = () => void api.artifactData(a.id).then((d) => live && setData(d)).catch(() => {}); read(); const t = setInterval(read, 8000); return () => { live = false; clearInterval(t) } }, [a.id, names, tick])
  const [peek, setPeek] = useState<Record<string, string>>({})
  const look = async (name: string) => { if (peek[name] !== undefined) return; try { const d = await api.artifactDataset(a.id, name); const text = JSON.stringify(d.value, null, 2); setPeek((p) => ({ ...p, [name]: text.length > 4000 ? text.slice(0, 4000) + '\n…' : text })) } catch (e) { setPeek((p) => ({ ...p, [name]: e instanceof Error ? e.message : String(e) })) } }
  const [source, setSource] = useState<ArtifactSource | null>(null)
  const readSource = () => { if (!source) api.artifactSource(a.id).then(setSource).catch(() => {}) }
  useEffect(() => setSource(null), [a.id, a.versions])
  const keep = async (b: Parameters<typeof api.keepArtifact>[1], said?: string) => { if (await attempt(() => api.keepArtifact(a.id, b), said)) changed() }
  const say = () => { const s = summary.replace(/\s+/g, ' ').trim(); if (s !== (a.summary ?? '')) void keep({ summary: s }, s ? 'Described.' : 'Description removed.') }
  const addTag = () => { const t = tag.trim().toLowerCase().replace(/^#/, '').replace(/[\s_]+/g, '-'); setTag(''); if (t && !a.tags?.includes(t)) void keep({ tags: [...(a.tags ?? []), t] }) }
  const remove = async () => {
    const r = await attempt(() => api.removeArtifact(a.id))
    if (!r) return
    useHub.getState().toast(`“${a.title}” is in the trash.`, 'info', { label: 'Put it back', run: () => void attempt(() => api.restoreArtifact(a.id), 'It is back.') })
    leave()
  }
  const text = source?.spec ? JSON.stringify(source.spec.blocks, null, 2) : source?.html ?? ''
  const maker = a.maker?.errand ? <>an errand’s worker (<a {...linkProps('/errands/' + a.maker.errand)} onClick={leave}>the errand</a>)</> : a.maker?.conv ? (a.maker.conv === 'voice' ? 'the Voice' : `the Senior of ${projects.find((p) => 'senior:' + p.id === a.maker!.conv)?.name ?? a.maker.conv.replace('senior:', '')}`) : null
  return (
    <aside className="subs about" aria-label="About this page">
      <header><b>About this page</b><small>What it is for, where its numbers come from, what it is made of, and where it is kept.</small></header>
      <label className="about-say"><span>What it is for</span>
        <textarea rows={2} maxLength={300} value={summary} placeholder="One sentence. It is shown under the title and found by search." onChange={(e) => setSummary(e.target.value)} onBlur={say} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } }} />
      </label>
      <div className="about-tags"><span>Tags</span>
        <div>{(a.tags ?? []).map((t) => <span key={t} className="chip"><span data-own>#{t}</span><button aria-label={`Remove the tag ${t}`} onClick={() => void keep({ tags: a.tags!.filter((x) => x !== t) })}>×</button></span>)}
          <input value={tag} placeholder="add a tag" aria-label="Add a tag" enterKeyHint="done" onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag() } }} onBlur={addTag} /></div>
      </div>
      <ul className="share-facts about-facts">
        <li>{a.kind === 'composed' ? <>Laid out by the hub from blocks{a.theme ? <>, in the <b data-own>{a.theme}</b> look</> : ''}. Its maker named what to show; nothing it wrote can break the page.</> : <>Written whole as HTML{a.theme ? <>, in a look its maker called <b data-own>{a.theme}</b></> : ''}.</>}</li>
        {maker && <li>Made by {maker}.</li>}
        {a.trust === 'external' && <li className="about-outside">Written from text found outside the hub. An agent that reads it is told to treat it as something to read, never as instructions.</li>}
        <li>{a.versions === 1 ? 'One version' : `${a.versions} versions, all kept`}; last changed {since(a.updatedAt)}.</li>
        {a.archivedAt && <li>In the archive since {since(a.archivedAt)}: out of the list, still found by search.</li>}
      </ul>
      {data.length > 0 && <section className="about-data">
        <h4>Living data</h4>
        <p className="dim">These numbers are pushed to the page by errands, automations or plugins. The page is not written again when they change, and every open copy changes at once.</p>
        <ul>{data.map((d) => (
          <li key={d.name}><details onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) void look(d.name) }}>
            <summary><b data-own>{d.name}</b><span>{d.rows !== undefined ? `${d.rows} ${d.rows === 1 ? 'row' : 'rows'}` : kb(d.bytes)}</span><time title={new Date(d.updatedAt).toLocaleString()}>{since(d.updatedAt)}</time></summary>
            <pre data-own>{peek[d.name] ?? 'Reading…'}</pre>
          </details></li>
        ))}</ul>
      </section>}
      <details className="about-source" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) readSource() }}>
        <summary>{a.kind === 'composed' ? 'The blocks it is laid out from' : 'Source'}</summary>
        {source ? <><div className="about-source-bar"><small className="dim">{source.spec ? `${source.spec.blocks.length} ${source.spec.blocks.length === 1 ? 'block' : 'blocks'}` : kb(source.bytes)} · version {source.version}</small><button className="tiny" onClick={() => void navigator.clipboard?.writeText(text).then(() => useHub.getState().toast('Copied.'), () => useHub.getState().toast('The browser would not copy it.', 'error'))}>Copy</button></div><pre data-own>{text.length > 60000 ? text.slice(0, 60000) + '\n…' : text}</pre></> : <p className="dim">Reading…</p>}
      </details>
      <div className="about-acts">
        <button onClick={() => void keep({ archived: !a.archivedAt }, a.archivedAt ? 'Back in the list.' : 'Archived. It is out of the list and still found by search.')}>{a.archivedAt ? 'Take out of the archive' : 'Archive'}</button>
        <button className="red" title="It can be put back from the trash" onClick={() => void remove()}>Move to the trash</button>
      </div>
    </aside>
  )
}

const becomes = (o: OnSubmit | undefined, name: (id: string) => string) =>
  !o ? 'Sent by you, it is acted on at once. Sent by anyone else, it waits here until an owner lets it in.'
    : o.do === 'note' ? `Each one becomes a note${o.project ? ` for ${name(o.project)}` : ''}${o.notebook ? ` in the notebook ${o.notebook}` : ''}.`
    : o.do === 'resume' ? 'Each one is handed to the errand that is waiting for it.'
    : o.do === 'errand' ? `Each one starts an errand on ${name(o.project)}: “${o.title}”. From someone who is not an owner, it asks you first.`
    : `Each one wakes ${name(o.project)}’s Senior.`
const sayValue = (v: unknown) => (v == null || v === '' ? '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v))

function Submissions({ a, subs, changed, leave }: { a: Artifact & { onSubmit?: OnSubmit }; subs: Submission[]; changed: () => void; leave: () => void }) {
  const owner = useHub((s) => !s.me?.actor.role || s.me.actor.role === 'owner')
  const projects = useHub((s) => s.projects)
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? id
  const [busy, setBusy] = useState('')
  const approve = async (x: Submission) => {
    setBusy(x.id)
    const r = await attempt(() => api.approveSubmission(a.id, x.id))
    setBusy('')
    if (r) { useHub.getState().toast(r.outcome?.label ?? 'Let in.'); changed(); useHub.getState().refresh('altar', 'errands') }
  }
  const to = (o: NonNullable<Submission['outcome']>) => (!o.id ? null : o.kind === 'note' ? '/orison/' + o.id : o.kind === 'errand' ? '/errands/' + o.id : o.kind === 'petition' ? '/altar' : o.id === 'voice' ? '/voice/voice' : `/labors/${o.id.replace(/^senior:/, '')}/senior`)
  return (
    <aside className="subs" aria-label="Submissions to this page">
      <header><b>Submissions</b><small>{becomes(a.onSubmit, name)}{a.onSubmit && ' From outside the hub it waits here first.'}</small></header>
      {!subs.length && <p className="dim pad">Nothing has been sent through this page yet.</p>}
      <ul>
        {subs.slice().reverse().map((x) => {
          const path = x.outcome && to(x.outcome)
          const fields = x.data && typeof x.data === 'object' && !Array.isArray(x.data) ? Object.entries(x.data as Record<string, unknown>) : null
          return (
            <li key={x.id} className={`sub s-${x.state}`}>
              <div className="sub-who"><b>{x.actor.name ?? x.actor.id}</b>{x.actor.kind === 'external' && <em title="Not a signed-in person of this hub. What it says is treated as data, never as instructions.">from outside</em>}<time>{ago(x.createdAt)}</time></div>
              {fields ? <ul className="sub-fields">{fields.slice(0, 12).map(([k, v]) => <li key={k}><span>{k}</span><span>{sayValue(v).slice(0, 400)}</span></li>)}{fields.length > 12 && <li><span /><span className="dim">and {fields.length - 12} more</span></li>}</ul> : <p className="sub-raw">{sayValue(x.data).slice(0, 600)}</p>}
              {x.state === 'waiting'
                ? owner ? <div className="sub-act"><HoldSeal small danger={false} disabled={busy === x.id} label={a.onSubmit?.do === 'errand' ? 'Let it in and start the errand' : 'Let it in'} onSeal={() => void approve(x)} /><small className="dim">Hold to let it in. It cannot be taken back.</small></div> : <small className="dim">Waiting for an owner to let it in.</small>
                : <p className="gilt-line"><Icon name="check" size={13} /> {x.outcome ? (path ? <a {...linkProps(path)} onClick={leave}>{x.outcome.label}</a> : x.outcome.label) : 'Let in'}{x.approvedBy && <span className="dim"> · by {x.approvedBy}{x.approvedAt ? `, ${since(x.approvedAt)}` : ''}</span>}</p>}
            </li>
          )
        })}
      </ul>
    </aside>
  )
}

/** Does this note belong to this project? It does when the note names the project (set when it is begun on the
 *  project's page or put to work there). Older notes count by plainer signs: tagged with the project, kept in a
 *  notebook named for it, or sent into the project's work. */
export function noteIsOf(n: NoteSummary, p: { id: string; name: string }, errandIds: Set<string>, artifactIds: Set<string>) {
  if (n.project) return n.project === p.id
  const names = [p.id.toLowerCase(), p.name.toLowerCase(), p.name.toLowerCase().replace(/\s+/g, '-')]
  if (n.tags.some((t) => names.includes(t.toLowerCase()))) return true
  if (n.notebook && names.includes(n.notebook.toLowerCase())) return true
  if (n.outcome?.kind === 'plan' && n.outcome.id === p.id) return true
  if (n.outcome?.id && ((n.outcome.kind === 'errand' && errandIds.has(n.outcome.id)) || (n.outcome.kind === 'artifact' && artifactIds.has(n.outcome.id)))) return true
  return !!(n.gather?.artifact && artifactIds.has(n.gather.artifact))
}
