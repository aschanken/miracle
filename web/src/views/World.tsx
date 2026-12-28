// What makes a project hold work that is not code: steps you do yourself (a day they are due, what they wait on,
// what they cost, the proof they were done), the project's own files, its parts and money, and what is yours to do.
// Every project has all of it; none of it depends on there being a repository.
//   NewProject    the one door on the wall: a name is enough
//   TrackBar      where the project stands for you, above the plan
//   StepWorld     an open step's day, waiting, money, checklist, files and proof
//   ProjectFiles  the Files tab
//   ProjectParts  the Parts and money tab
//   Mine          what is yours to do across every project, on the home page
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { api, type MineItem, type Part, type PartStatus, type PlanNode, type Project, type ProjectDetail, type ProjectFile, type WorkbenchScanResult } from '../api'
import { cast } from '../aether'
import { go, linkProps, useQuery } from '../router'
import { Icon } from '../sigils'
import { ago, attempt, useHub } from '../store'
import { DrafterModal, IllustrateModal } from './TalentUI'
import './world.css'

// ── small things ────────────────────────────────────────────────────────────
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const days = (day: string) => Math.round((Date.parse(day + 'T12:00:00') - Date.parse(today() + 'T12:00:00')) / 86400000)
/** A day said the way a person would: today, tomorrow, Friday, 3 Mar. */
export function dayWord(day: string): string {
  const n = days(day), d = new Date(day + 'T12:00:00')
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n === -1) return 'yesterday'
  if (n > 1 && n < 7) return d.toLocaleDateString([], { weekday: 'long' })
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
}
const late = (n: PlanNode) => !!n.due && n.status !== 'done' && days(n.due) < 0
export const money = (v: number) => (Number.isInteger(v) ? `$${v.toLocaleString()}` : `$${v.toLocaleString([], { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB` : `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`)
const isImage = (f: { mime: string }) => /^image\/(png|jpe?g|gif|webp)$/.test(f.mime)
const base = (path: string) => path.split('/').pop() ?? path
const num = (s: string): number | null => { const v = Number(s); return s.trim() === '' || !Number.isFinite(v) || v < 0 ? null : v }
const noRepo = (p: Project) => !!p.kept && !p.repo

/** The line under a step's title on the plan: its day, what it waits on, how far its checklist is. */
export function StepFacts({ n }: { n: PlanNode }) {
  if (n.status === 'done' || !(n.due || n.waitingOn || n.checks)) return null
  return (
    <span className="w-facts">
      {n.due && <span className={late(n) ? 'w-late' : ''}>{late(n) ? 'was due' : 'due'} {dayWord(n.due)}</span>}
      {n.waitingOn && <span data-own>waiting on {n.waitingOn}</span>}
      {n.checks && <span>{n.checks.done} of {n.checks.total} ticked</span>}
    </span>
  )
}

// ── The one door: any project starts from a name ────────────────────────────
export function NewProject({ ladder, onBring }: { ladder: ReactNode; /** opens the panel that brings in code; the hub's owner only */ onBring?: () => void }) {
  const talentOn = useHub((s) => s.talent) !== false
  const wantDrafter = useQuery('drafter')
  const [mode, setMode] = useState<'quick' | 'drafter'>('quick')
  const [drafterOpen, setDrafterOpen] = useState(() => wantDrafter === '1')
  const [name, setName] = useState(''); const [intent, setIntent] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (wantDrafter === '1') setDrafterOpen(true) }, [wantDrafter])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return
    if (mode === 'drafter' && talentOn) { setDrafterOpen(true); return }
    setBusy(true); cast({ verb: 'summon' })
    const want = intent.trim()
    const p = await attempt(() => api.createProject({ name: name.trim(), intent: want || undefined, breakdown: false }))
    if (!p) { setBusy(false); return }
    // what you want from it becomes its first goal, and the interview begins
    const g = want ? await attempt(() => api.nameGoal(p.id, want)) : undefined
    setBusy(false); setName(''); setIntent('')
    useHub.getState().refresh('projects', 'convs')
    go(g ? `/labors/${p.id}/goals/${encodeURIComponent(g.id)}` : `/labors/${p.id}/goals`)
  }
  return (
    <>
      <form className="ladder-card plaque raise w-new" onSubmit={submit}>
        {ladder}
        <div>
          <h3>Begin something new</h3>
          {talentOn && <div className="seg" role="tablist" aria-label="How to start this project" style={{ margin: '6px 0 4px' }}>
            <button type="button" role="tab" aria-selected={mode === 'quick'} className={mode === 'quick' ? 'on' : ''} onClick={() => setMode('quick')}>
              By name
            </button>
            <button type="button" role="tab" aria-selected={mode === 'drafter'} className={mode === 'drafter' ? 'on' : ''} onClick={() => setMode('drafter')}>
              Draft through interview
            </button>
          </div>}
          {mode === 'quick' || !talentOn ? (
            <>
              <p>Anything you want to get done: software, something you are building, a licence, a move. A name is enough to start.</p>
              <input placeholder="What is it called?" aria-label="Name of the project" value={name} onChange={(e) => setName(e.target.value)} required />
              <textarea rows={2} placeholder="What do you want from it? One sentence becomes its first goal." aria-label="What you want from it: its first goal" value={intent} onChange={(e) => setIntent(e.target.value)} />
              <div className="w-acts">
                <button className="primary" disabled={busy}>{busy ? 'Beginning…' : 'Begin'}</button>
                {talentOn && <button type="button" className="ghost" onClick={() => setDrafterOpen(true)} title="4-axis Talent Drafter interview">Draft with Talent…</button>}
              </div>
            </>
          ) : (
            <>
              <p>Walk four crisp axes with Talent’s Drafter — <b>Who</b>, <b>Reach</b>, <b>Done</b>, and <b>Never</b> — and charter straight into versioned specs and rungs.</p>
              <textarea rows={3} placeholder="What do you want to build or accomplish?" aria-label="Project goal for Drafter" value={intent} onChange={(e) => setIntent(e.target.value)} />
              <div className="w-acts">
                <button className="primary" type="button" data-wakes onClick={() => setDrafterOpen(true)}>
                  <Icon name="flame" size={14} /> Open 4-axis interview
                </button>
              </div>
            </>
          )}
          {onBring && <p className="w-bring">Code you already have? <button type="button" className="link" onClick={onBring}>Bring it in</button></p>}
        </div>
      </form>
      {drafterOpen && (
        <DrafterModal
          seedGoal={intent.trim() || name.trim()}
          seedName={name.trim()}
          onClose={() => setDrafterOpen(false)}
        />
      )}
    </>
  )
}

// ── Where the project stands for you ────────────────────────────────────────
export function TrackBar({ p, onPick, onSpeak }: { p: ProjectDetail; onPick: (id: string) => void; onSpeak: (text: string) => void }) {
  const t = p.track
  if (!t) return null
  const moneyed = t.spent > 0 || t.toSpend > 0 || p.budget !== undefined
  const quiet = (t.quietDays ?? 0) >= 7 && p.status !== 'archived' && p.stats.done < p.stats.leaves
  if (!t.mine && !t.overdue && !t.waiting && !moneyed && !quiet) return null
  const lateSteps = p.plan.filter((n) => late(n))
  const waits = p.plan.filter((n) => n.waitingOn && n.status !== 'done')
  const over = p.budget !== undefined && t.spent + t.toSpend > p.budget
  return (
    <div className="w-track plaque">
      <div className="w-track-next">
        {t.next
          ? <><span className="dim">Next for you</span><button className="link" onClick={() => onPick(t.next!.id)}><b data-own>{t.next.title}</b></button>{t.next.due && <span className={`chip ${days(t.next.due) < 0 ? 'w-late' : ''}`}>{days(t.next.due) < 0 ? 'was due' : 'due'} {dayWord(t.next.due)}</span>}</>
          : t.mine > 0 ? <span className="dim">Your {t.mine === 1 ? 'step is' : `${t.mine} steps are`} waiting on something else first.</span>
          : <span className="dim">Nothing here is yours to do right now.</span>}
      </div>
      <div className="w-track-facts">
        {lateSteps.length > 0 && <button className="chip w-late" onClick={() => onPick(lateSteps[0].id)} title={lateSteps.map((n) => n.title).join('\n')}>{lateSteps.length} overdue</button>}
        {waits.length > 0 && <button className="chip" onClick={() => onPick(waits[0].id)} title={waits.map((n) => `${n.title}: ${n.waitingOn}`).join('\n')}>waiting on {waits.length === 1 ? waits[0].waitingOn : `${waits.length} things`}</button>}
        {moneyed && <a className={`chip ${over ? 'w-late' : ''}`} {...linkProps(`/labors/${p.id}/parts`)} title="Money spent so far, and what is still to buy">{money(t.spent)} spent{t.toSpend > 0 && <> · {money(t.toSpend)} to go</>}{p.budget !== undefined && <> · of {money(p.budget)}</>}</a>}
        {t.files > 0 && <a className="chip" {...linkProps(`/labors/${p.id}/files`)}>{t.files} {t.files === 1 ? 'file' : 'files'}</a>}
        {quiet && <button className="chip w-quiet" onClick={() => onSpeak('Nothing has moved here for a while. What is the smallest next step, and is anything in the way?')} title="Ask the Senior what would get it moving">quiet for {t.quietDays} days</button>}
      </div>
    </div>
  )
}

// ── An open step, as something done in the world ────────────────────────────
type Fields = { due: string; waitingOn: string; checkBack: string; cost: string; spent: string; hours: string; hoursDone: string }
const fieldsOf = (n: PlanNode): Fields => ({ due: n.due ?? '', waitingOn: n.waitingOn ?? '', checkBack: n.checkBack ?? '', cost: n.cost?.toString() ?? '', spent: n.spent?.toString() ?? '', hours: n.hours?.toString() ?? '', hoursDone: n.hoursDone?.toString() ?? '' })
const CHECK_RE = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.*)$/

export function StepWorld({ p, n, reload, canWrite }: { p: ProjectDetail; n: PlanNode; reload: () => void; canWrite: boolean }) {
  const [f, setF] = useState<Fields>(() => fieldsOf(n))
  const stored = JSON.stringify(fieldsOf(n))
  const was = useRef(stored)
  // The hub's copy replaces what is shown only where you have not written since.
  useEffect(() => { setF((cur) => (JSON.stringify(cur) === was.current ? fieldsOf(n) : cur)); was.current = stored }, [stored])
  const [item, setItem] = useState('')
  const [files, setFiles] = useState<ProjectFile[] | null>(null)
  const [picking, setPicking] = useState<'files' | 'proof' | null>(null)
  const [busy, setBusy] = useState(false)
  const mine = n.lane === 'you'
  const has = !!(n.due || n.waitingOn || n.cost !== undefined || n.spent !== undefined || n.hours !== undefined || n.checks || n.files?.length || n.proof?.length)
  const [open, setOpen] = useState(mine || has)
  const patch = async (b: Parameters<typeof api.patchNode>[2]) => { if (await attempt(() => api.patchNode(p.id, n.id, b))) reload() }
  const commit = (k: keyof Fields) => {
    const before = fieldsOf(n)
    if (f[k] === before[k]) return
    const numeric = k === 'cost' || k === 'spent' || k === 'hours' || k === 'hoursDone'
    if (numeric && f[k].trim() !== '' && num(f[k]) === null) { setF((x) => ({ ...x, [k]: before[k] })); useHub.getState().toast('That needs to be a number.', 'error'); return }
    void patch({ [k]: numeric ? num(f[k]) : f[k].trim() || null, ...(k === 'waitingOn' && !f[k].trim() ? { checkBack: null } : {}) })
  }
  const bind = (k: keyof Fields) => ({ value: f[k], disabled: !canWrite, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value })), onBlur: () => commit(k), onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur() } } })
  const day = (k: 'due' | 'checkBack') => ({ type: 'date' as const, value: f[k], disabled: !canWrite, onChange: (e: React.ChangeEvent<HTMLInputElement>) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v })); void patch({ [k]: v || null }) } })

  const checks = useMemo(() => n.body.split('\n').map((line) => CHECK_RE.exec(line)).filter((m): m is RegExpExecArray => !!m).map((m) => ({ done: m[2] !== ' ', text: m[4] })), [n.body])
  const tick = async (i: number, done: boolean) => { if (await attempt(() => api.tickCheck(p.id, n.id, i, done))) reload() }
  const addItem = async (e: React.FormEvent) => { e.preventDefault(); const t = item.trim(); if (!t) return; setItem(''); await patch({ body: `${n.body.replace(/\s+$/, '')}${n.body.trim() ? '\n' : ''}- [ ] ${t}\n` }) }

  const upload = async (list: FileList | null, as: 'files' | 'proof') => {
    if (!list?.length) return
    setBusy(true)
    const r = await attempt(() => api.uploadFiles(p.id, Array.from(list), { step: n.id, as, dir: as === 'proof' ? 'Proof' : undefined }), as === 'proof' ? 'Kept as proof.' : 'Attached.')
    setBusy(false); setFiles(null)
    if (r) reload()
  }
  const startPick = (as: 'files' | 'proof') => { setPicking((x) => (x === as ? null : as)); if (!files) void api.files(p.id).then(setFiles).catch(() => setFiles([])) }
  const attach = (as: 'files' | 'proof', path: string) => { setPicking(null); void patch({ [as]: [...(n[as] ?? []), path] }) }
  const detach = (as: 'files' | 'proof', path: string) => void patch({ [as]: (n[as] ?? []).filter((x) => x !== path) })
  const row = (as: 'files' | 'proof', label: string, hint: string) => {
    const list = n[as] ?? []
    const free = (files ?? []).filter((x) => !x.dir && !list.includes(x.path))
    return (
      <div className="w-row w-files">
        <span className="w-label" title={hint}>{label}</span>
        <div className="w-chips">
          {list.map((path) => (
            <span key={path} className={`chip ${as === 'proof' ? 'lit' : ''}`}>
              <a href={api.fileUrl(p.id, path)} target="_blank" rel="noreferrer" title={path} data-own>{base(path)}</a>
              {canWrite && <button type="button" className="w-x" aria-label={`Take ${base(path)} off this step`} title="Take it off this step. The file stays in the project." onClick={() => detach(as, path)}>×</button>}
            </span>
          ))}
          {canWrite && <>
            <label className={`chip w-up ${busy ? 'busy' : ''}`} title={as === 'proof' ? 'A photo, certificate or receipt that shows it was done' : 'A file this step works from'}>
              <Icon name="plus" size={12} /> {as === 'proof' ? 'add proof' : 'add a file'}
              <input type="file" multiple {...(as === 'proof' ? { accept: 'image/*,application/pdf,.pdf' } : {})} onChange={(e) => { void upload(e.target.files, as); e.target.value = '' }} />
            </label>
            {(p.track?.files ?? 0) > 0 && <button type="button" className="chip" onClick={() => startPick(as)}>from the project's files</button>}
          </>}
          {!list.length && !canWrite && <span className="dim">none</span>}
        </div>
        {picking === as && (
          <div className="w-pick">
            {!files ? <span className="dim">Reading…</span> : free.length ? free.slice(0, 60).map((x) => <button type="button" key={x.path} className="chip" onClick={() => attach(as, x.path)} title={x.path} data-own>{x.name}</button>) : <span className="dim">Every file is already on this step.</span>}
          </div>
        )}
      </div>
    )
  }

  if (!open) return <button className="chip w-open" onClick={() => setOpen(true)} title="Give this step a due day, something it waits on, a cost, a checklist or files">Day, money, checklist, files</button>
  const waitLate = !!n.waitingOn && !!n.checkBack && days(n.checkBack) <= 0 && n.status !== 'done'
  return (
    <div className="w-step">
      <div className="w-row">
        <label className="w-cell"><span className="w-label">Due</span><input {...day('due')} className={late(n) ? 'w-late' : ''} />{n.due && <small className={late(n) ? 'w-late' : 'dim'}>{days(n.due) < 0 ? `${-days(n.due)} ${days(n.due) === -1 ? 'day' : 'days'} late` : dayWord(n.due)}</small>}</label>
        {n.status === 'done' && n.doneAt && <span className="w-cell"><span className="w-label">Done</span><small>{ago(n.doneAt)}</small></span>}
      </div>
      <div className="w-row">
        <label className="w-cell grow"><span className="w-label">Waiting on</span><input placeholder="nothing. Or: the background check, a parts delivery" {...bind('waitingOn')} /></label>
        {(n.waitingOn || f.waitingOn) && <label className="w-cell"><span className="w-label">Look again</span><input {...day('checkBack')} />{waitLate && <small className="w-late">time to check</small>}</label>}
      </div>
      <div className="w-row">
        <label className="w-cell"><span className="w-label">Should cost</span><input inputMode="decimal" className="w-num" placeholder="0" {...bind('cost')} /></label>
        <label className="w-cell"><span className="w-label">Did cost</span><input inputMode="decimal" className="w-num" placeholder="0" {...bind('spent')} /></label>
        <label className="w-cell"><span className="w-label">Hours</span><input inputMode="decimal" className="w-num" placeholder="0" aria-label="Hours put in so far" {...bind('hoursDone')} /><span className="dim">of</span><input inputMode="decimal" className="w-num" placeholder="0" aria-label="Hours it asks of you" {...bind('hours')} /></label>
      </div>
      {n.hours !== undefined && n.hours > 0 && <div className="w-bar" role="progressbar" aria-valuemin={0} aria-valuemax={n.hours} aria-valuenow={n.hoursDone ?? 0} aria-label="Hours put in"><i style={{ width: `${Math.min(100, ((n.hoursDone ?? 0) / n.hours) * 100)}%` }} /></div>}
      <div className="w-row w-checks">
        <span className="w-label">Checklist</span>
        <div>
          {checks.map((c, i) => <label key={i} className={`w-check ${c.done ? 'done' : ''}`}><input type="checkbox" checked={c.done} disabled={!canWrite} onChange={(e) => void tick(i, e.target.checked)} /><span data-own>{c.text}</span></label>)}
          {canWrite && <form className="w-add" onSubmit={addItem}><input placeholder={checks.length ? 'Add another' : 'Break it into things to tick off'} value={item} onChange={(e) => setItem(e.target.value)} aria-label="Add a checklist item" />{item.trim() && <button className="chip">add</button>}</form>}
        </div>
      </div>
      {row('files', 'Works from', 'Files this step needs: a diagram, a form, a datasheet')}
      {row('proof', 'Proof', 'What shows it was done: a photo, a certificate, a receipt')}
    </div>
  )
}

// ── Files ───────────────────────────────────────────────────────────────────
export function ProjectFiles({ p, canWrite, reload }: { p: ProjectDetail; canWrite: boolean; reload: () => void }) {
  const tick = useHub((s) => (s.tick.file ?? 0) + (s.tick.plan ?? 0))
  const [all, setAll] = useState<ProjectFile[] | null>(null)
  const [dir, setDir] = useState('')
  const [bump, setBump] = useState(0)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const [naming, setNaming] = useState<{ path: string | null; text: string } | null>(null) // path null: a new folder
  const [moving, setMoving] = useState<string | null>(null)
  const [illustrating, setIllustrating] = useState(false)
  useEffect(() => { let live = true; api.files(p.id).then((l) => live && setAll(l)).catch(() => live && setAll([])); return () => { live = false } }, [p.id, tick, bump])
  const again = () => { setBump((b) => b + 1); reload() }
  const here = useMemo(() => (all ?? []).filter((f) => f.path === (dir ? `${dir}/${f.name}` : f.name)), [all, dir])
  const folders = useMemo(() => (all ?? []).filter((f) => f.dir).map((f) => f.path), [all])
  const within = (path: string) => (all ?? []).filter((f) => !f.dir && f.path.startsWith(path + '/')).length
  useEffect(() => { if (dir && all && !folders.includes(dir)) setDir('') }, [all, dir, folders])
  const upload = async (list: FileList | File[] | null) => {
    const files = list ? Array.from(list) : []
    if (!files.length) return
    setBusy(true)
    await attempt(() => api.uploadFiles(p.id, files, { dir: dir || undefined }), files.length === 1 ? `${files[0].name} is kept.` : `${files.length} files are kept.`)
    setBusy(false); again()
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (canWrite) void upload(e.dataTransfer.files) }
  const name = async (e: React.FormEvent) => {
    e.preventDefault(); if (!naming) return
    const text = naming.text.trim().replace(/[\\/]+/g, ' ')
    if (!text) { setNaming(null); return }
    const ok = naming.path === null
      ? await attempt(() => api.newFolder(p.id, dir ? `${dir}/${text}` : text))
      : text === base(naming.path) ? true : await attempt(() => api.moveFile(p.id, naming.path!, [...naming.path!.split('/').slice(0, -1), text].join('/')), 'Renamed.')
    if (ok) { setNaming(null); again() }
  }
  const move = async (path: string, to: string) => { setMoving(null); const dest = to ? `${to}/${base(path)}` : base(path); if (dest !== path && await attempt(() => api.moveFile(p.id, path, dest), 'Moved.')) again() }
  const remove = async (f: ProjectFile) => {
    if (!(await attempt(() => api.removeFile(p.id, f.path)))) return
    useHub.getState().toast(`${f.name} was put aside. It is in the project folder's .trash if you want it back.`)
    again()
  }
  const crumbs = dir ? dir.split('/') : []
  return (
    <section className={`w-filesroom ${over ? 'over' : ''}`} onDragOver={(e) => { if (canWrite && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false) }} onDrop={drop}>
      <header className="w-bar-head">
        <nav className="w-crumbs" aria-label="Folder">
          <button className="link" data-own onClick={() => setDir('')}>{p.name}</button>
          {crumbs.map((c, i) => <span key={i}><span className="dim"> / </span><button className="link" onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))}>{c}</button></span>)}
        </nav>
        <span className="spacer" />
        {canWrite && <>
          {useHub.getState().talent !== false && <button className="ghost" onClick={() => setIllustrating(true)} title="Generate an SVG diagram, cutout, or plate with FLARE"><Icon name="epiphany" size={14} /> Illustrate</button>}
          <button className="ghost" onClick={() => setNaming({ path: null, text: '' })}>New folder</button>
          <label className={`primary w-upbtn ${busy ? 'busy' : ''}`}><Icon name="plus" size={14} /> {busy ? 'Keeping…' : 'Add files'}<input type="file" multiple onChange={(e) => { void upload(e.target.files); e.target.value = '' }} /></label>
        </>}
      </header>
      {illustrating && <IllustrateModal project={p.id} onDone={() => again()} onClose={() => setIllustrating(false)} />}
      {naming?.path === null && <form className="w-naming plaque" onSubmit={name}><input autoFocus placeholder="Name of the folder" value={naming.text} onChange={(e) => setNaming({ path: null, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null) }} /><button className="primary">Make it</button><button type="button" className="ghost" onClick={() => setNaming(null)}>Cancel</button></form>}
      {all && !all.length && !naming && (
        <div className="w-empty plaque">
          <h3>Nothing is kept here yet.</h3>
          <p>Everything the project needs that is not a note: drawings, datasheets, forms, photos, certificates, receipts, firmware. {canWrite ? 'Drop files anywhere on this page, or press Add files. On a phone that opens the camera too.' : ''}</p>
        </div>
      )}
      {all && all.length > 0 && (
        <ul className="w-list plaque">
          {dir && <li className="w-file up"><button className="w-name link" onClick={() => setDir(crumbs.slice(0, -1).join('/'))}><Icon name="back" size={16} /> Up</button></li>}
          {here.map((f) => (
            <li key={f.path} className={`w-file ${f.dir ? 'dir' : ''}`}>
              {naming?.path === f.path ? (
                <form className="w-naming" onSubmit={name}><input autoFocus value={naming.text} onChange={(e) => setNaming({ path: f.path, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null) }} /><button className="primary">Rename</button><button type="button" className="ghost" onClick={() => setNaming(null)}>Cancel</button></form>
              ) : (
                <>
                  {f.dir
                    ? <button className="w-name link" onClick={() => setDir(f.path)}><span className="w-thumb folder" aria-hidden><Icon name="archive" size={18} /></span><span><b data-own>{f.name}</b><small>{within(f.path)} {within(f.path) === 1 ? 'file' : 'files'}</small></span></button>
                    : <a className="w-name" href={api.fileUrl(p.id, f.path)} target="_blank" rel="noreferrer">{isImage(f) ? <img className="w-thumb" src={api.fileUrl(p.id, f.path)} alt="" loading="lazy" /> : <span className="w-thumb" aria-hidden>{(f.name.split('.').pop() ?? '').slice(0, 4)}</span>}<span><b data-own>{f.name}</b><small>{size(f.size)} · {ago(f.mtime)}</small></span></a>}
                  <span className="w-on">{f.steps.map((s) => <a key={s} className="chip" title={p.plan.find((n) => n.id === s)?.title} {...linkProps(`/labors/${p.id}/plan?rung=${encodeURIComponent(s)}`)}>{s}</a>)}</span>
                  {moving === f.path
                    ? <select autoFocus aria-label={`Move ${f.name} to`} defaultValue="" onBlur={() => setMoving(null)} onChange={(e) => void move(f.path, e.target.value === '/' ? '' : e.target.value)}><option value="" disabled>Move to…</option>{dir && <option value="/">{p.name} (top)</option>}{folders.filter((d) => d !== dir && d !== f.path && !d.startsWith(f.path + '/')).map((d) => <option key={d} value={d}>{d}</option>)}</select>
                    : <span className="w-file-acts">
                        {!f.dir && <a className="ghost icon-btn" href={api.fileUrl(p.id, f.path, true)} title="Download" aria-label={`Download ${f.name}`}><Icon name="down" size={15} /></a>}
                        {canWrite && <>
                          <button className="ghost" onClick={() => setNaming({ path: f.path, text: f.name })}>Rename</button>
                          {(folders.length > (f.dir ? 1 : 0) || !!dir) && <button className="ghost" onClick={() => setMoving(f.path)}>Move</button>}
                          <button className="ghost icon-btn" onClick={() => void remove(f)} title="Put it aside. It goes to the project folder's .trash, not away for good." aria-label={`Remove ${f.name}`}><Icon name="trash" size={15} /></button>
                        </>}
                      </span>}
                </>
              )}
            </li>
          ))}
          {!here.length && <li className="dim pad">This folder is empty.</li>}
        </ul>
      )}
      {over && <div className="w-drop" aria-hidden>Let go to keep {dir ? `in ${base(dir)}` : 'with this project'}</div>}
    </section>
  )
}

// ── Parts and money ─────────────────────────────────────────────────────────
const STATUS: [PartStatus, string][] = [['wanted', 'to buy'], ['ordered', 'ordered'], ['arrived', 'arrived'], ['used', 'used']]
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Could not read photo.'))
    reader.readAsDataURL(file)
  })
}

export function ProjectParts({ p, canWrite, reload }: { p: ProjectDetail; canWrite: boolean; reload: () => void }) {
  const parts = p.parts ?? []
  const [draft, setDraft] = useState({ name: '', qty: '1', price: '', source: '', link: '' })
  const [edit, setEdit] = useState<string | null>(null)
  const [budget, setBudget] = useState(p.budget?.toString() ?? '')
  const [scanning, setScanning] = useState(false)
  const [scanRes, setScanRes] = useState<WorkbenchScanResult | null>(null)
  const [arrivedIds, setArrivedIds] = useState<Set<string>>(new Set())
  useEffect(() => setBudget(p.budget?.toString() ?? ''), [p.budget])
  const steps = p.plan.filter((n) => n.cost !== undefined || n.spent !== undefined)
  const t = p.track
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = draft.name.trim(); if (!name) return
    const link = draft.link.trim()
    if (await attempt(() => api.addPart(p.id, { name, qty: num(draft.qty) ?? 1, ...(num(draft.price) !== null ? { price: num(draft.price)! } : {}), ...(draft.source.trim() ? { source: draft.source.trim() } : {}), ...(link ? { link: /^https?:\/\//i.test(link) ? link : `https://${link}` } : {}) }))) { setDraft({ name: '', qty: '1', price: '', source: '', link: '' }); reload() }
  }
  const patch = async (part: Part, b: Parameters<typeof api.patchPart>[2]) => { if (await attempt(() => api.patchPart(p.id, part.id, b))) reload() }
  const markMatchArrived = async (partId: string, name: string) => {
    const existing = parts.find((x) => x.id === partId)
    if (existing) {
      if (await attempt(() => api.patchPart(p.id, partId, { status: 'arrived' }), `${name} marked arrived.`)) {
        setArrivedIds((s) => new Set(s).add(partId))
        reload()
      }
    } else {
      if (await attempt(() => api.addPart(p.id, { name, qty: 1, status: 'arrived' }), `${name} added as arrived.`)) {
        setArrivedIds((s) => new Set(s).add(partId))
        reload()
      }
    }
  }
  const scanPhoto = async (file?: File | null) => {
    if (!file || scanning) return
    setScanning(true)
    try {
      const imageDataUrl = await readFileAsDataUrl(file)
      const res = await attempt(() => api.workbenchScan({ project: p.id, imageDataUrl }))
      if (res) {
        setScanRes(res)
        setArrivedIds(new Set())
      }
    } finally {
      setScanning(false)
    }
  }
  const saveBudget = async () => { const v = num(budget); if ((v ?? undefined) === p.budget) return; if (await attempt(() => api.setProject(p.id, { budget: v }))) { reload(); useHub.getState().refresh('projects') } }
  const total = (x: Part) => (x.price ?? 0) * x.qty
  const over = p.budget !== undefined && !!t && t.spent + t.toSpend > p.budget
  return (
    <section className="w-parts">
      <div className="w-sums plaque">
        <div><small>Spent</small><b>{money(t?.spent ?? 0)}</b></div>
        <div><small>Still to spend</small><b>{money(t?.toSpend ?? 0)}</b></div>
        <div className={over ? 'w-late' : ''}><small>Budget</small>{canWrite ? <span className="w-budget">$<input inputMode="decimal" className="w-num" placeholder="none" aria-label="Budget" value={budget} onChange={(e) => setBudget(e.target.value)} onBlur={() => void saveBudget()} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></span> : <b>{p.budget !== undefined ? money(p.budget) : 'none'}</b>}{over && <small>{money(t!.spent + t!.toSpend - p.budget!)} over</small>}</div>
        {p.budget !== undefined && p.budget > 0 && t && <div className="w-bar wide" aria-hidden><i style={{ width: `${Math.min(100, (t.spent / p.budget) * 100)}%` }} /><i className="soft" style={{ width: `${Math.max(0, Math.min(100 - (t.spent / p.budget) * 100, (t.toSpend / p.budget) * 100))}%` }} /></div>}
      </div>

      <h2 className="rule">
        <span>Parts</span>
        <small>what the project needs to buy or find</small>
        {canWrite && useHub.getState().talent !== false && (
          <label className={`chip w-up ${scanning ? 'busy' : ''}`} title="Upload a workbench or delivery photo to match parts using Talent vision">
            <Icon name="camera" size={13} /> {scanning ? 'Scanning photo…' : 'Scan photo'}
            <input type="file" accept="image/*" disabled={scanning} onChange={(e) => { void scanPhoto(e.target.files?.[0]); e.target.value = '' }} />
          </label>
        )}
      </h2>

      {scanRes && (
        <div className="tl-scan-box plaque" role="region" aria-label="Workbench photo scan results">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <b style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><Icon name="camera" size={15} className="gilt" /> Workbench Vision Scan</b>
            <button type="button" className="ghost icon-btn" onClick={() => setScanRes(null)} aria-label="Dismiss scan"><Icon name="x" size={14} /></button>
          </div>
          {scanRes.rawSummary && <p className="dim" style={{ margin: 0, fontSize: '.9rem' }} data-own>{scanRes.rawSummary}</p>}
          {scanRes.matches.length > 0 ? (
            <ul className="tl-scan-list">
              {scanRes.matches.map((m) => {
                const livePart = parts.find((x) => x.id === m.partId)
                const statusNow = livePart?.status ?? m.currentStatus
                const isArrived = statusNow === 'arrived' || statusNow === 'used' || arrivedIds.has(m.partId)
                const confPct = m.confidence <= 1 ? Math.round(m.confidence * 100) : Math.round(m.confidence)
                return (
                  <li key={m.partId + m.name} className="tl-scan-row">
                    <div>
                      <b data-own>{m.name}</b>{' '}
                      <small className="dim">({statusNow})</small>
                      {m.note && <div className="dim" style={{ fontSize: '.82rem', marginTop: 2 }} data-own>{m.note}</div>}
                    </div>
                    <span className="tl-conf" title="Vision match confidence">{confPct}% match</span>
                    {canWrite && (
                      isArrived ? (
                        <span className="gilt" style={{ fontSize: '.84rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Icon name="check" size={13} /> Arrived
                        </span>
                      ) : (
                        <button type="button" className="primary small" onClick={() => void markMatchArrived(m.partId, m.name)}>
                          Mark arrived
                        </button>
                      )
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="dim" style={{ margin: 0 }}>No parts from this project’s list were spotted in the photo.</p>
          )}
        </div>
      )}
      <div className="w-table plaque" role="table" aria-label="Parts">
        {parts.length > 0 && <div className="w-tr head" role="row"><span>Part</span><span>From</span><span className="r">How many</span><span className="r">Each</span><span className="r">Total</span><span>Where it is</span><span /></div>}
        {parts.map((x) => edit === x.id && canWrite ? <PartEdit key={x.id} p={p} part={x} onDone={(changed) => { setEdit(null); if (changed) reload() }} /> : (
          <div key={x.id} className={`w-tr s-${x.status}`} role="row">
            <span className="w-part" data-own><b>{x.link ? <a href={x.link} target="_blank" rel="noreferrer noopener">{x.name}</a> : x.name}</b>{(x.note || x.step) && <small>{x.note}{x.note && x.step ? ' · ' : ''}{x.step && <a {...linkProps(`/labors/${p.id}/plan?rung=${encodeURIComponent(x.step)}`)}>for {p.plan.find((n) => n.id === x.step)?.title ?? x.step}</a>}</small>}</span>
            <span data-l="From" data-own>{x.source ?? ''}</span>
            <span className="r" data-l="How many">{x.qty}</span>
            <span className="r" data-l="Each">{x.price !== undefined ? money(x.price) : ''}</span>
            <span className="r" data-l="Total">{x.price !== undefined ? money(total(x)) : ''}</span>
            <span>{canWrite ? <select className={`w-status s-${x.status}`} aria-label={`Where ${x.name} is`} value={x.status} onChange={(e) => void patch(x, { status: e.target.value as PartStatus })}>{STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select> : STATUS.find((s) => s[0] === x.status)?.[1]}</span>
            <span className="w-file-acts">{canWrite && <><button className="ghost" onClick={() => setEdit(x.id)}>Edit</button><button className="ghost icon-btn" aria-label={`Remove ${x.name}`} title="Take it off the list" onClick={() => void attempt(() => api.removePart(p.id, x.id)).then((r) => r && reload())}><Icon name="x" size={14} /></button></>}</span>
          </div>
        ))}
        {!parts.length && <p className="dim pad">No parts yet. List what the project needs and what each costs; the totals above keep themselves.</p>}
        {canWrite && (
          <form className="w-tr add" onSubmit={add}>
            <input placeholder="Add a part" aria-label="Name of the part" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
            <input placeholder="shop or person" aria-label="Where it comes from" value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value })} />
            <input className="w-num" inputMode="numeric" aria-label="How many" value={draft.qty} onChange={(e) => setDraft({ ...draft, qty: e.target.value })} />
            <input className="w-num" inputMode="decimal" placeholder="price" aria-label="Price of one" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
            <input className="w-link" placeholder="link (optional)" aria-label="Link to the part" value={draft.link} onChange={(e) => setDraft({ ...draft, link: e.target.value })} />
            <button className="primary">Add</button>
          </form>
        )}
      </div>

      {steps.length > 0 && <>
        <h2 className="rule"><span>Costs on steps</span><small>fees, classes, anything that is not a part</small></h2>
        <ul className="w-list plaque">
          {steps.map((n) => <li key={n.id} className="w-file"><a className="w-name" {...linkProps(`/labors/${p.id}/plan?rung=${encodeURIComponent(n.id)}`)}><span><b data-own>{n.title}</b><small>{n.status === 'done' ? 'done' : n.due ? `due ${dayWord(n.due)}` : 'not done yet'}</small></span></a><span className="r">{n.spent !== undefined ? <>{money(n.spent)} <small className="dim">spent</small></> : <>{money(n.cost ?? 0)} <small className="dim">expected</small></>}</span></li>)}
        </ul>
      </>}
    </section>
  )
}

function PartEdit({ p, part, onDone }: { p: ProjectDetail; part: Part; onDone: (changed: boolean) => void }) {
  const [b, setB] = useState({ name: part.name, source: part.source ?? '', qty: String(part.qty), price: part.price?.toString() ?? '', link: part.link ?? '', note: part.note ?? '', step: part.step ?? '' })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const link = b.link.trim()
    const ok = await attempt(() => api.patchPart(p.id, part.id, { name: b.name.trim() || part.name, source: b.source.trim() || null, qty: num(b.qty) ?? part.qty, price: num(b.price), link: link ? (/^https?:\/\//i.test(link) ? link : `https://${link}`) : null, note: b.note.trim() || null, step: b.step || null }))
    if (ok) onDone(true)
  }
  const leaves = p.plan.filter((n) => !p.plan.some((c) => c.parent === n.id))
  return (
    <form className="w-part-edit" onSubmit={save} onKeyDown={(e) => { if (e.key === 'Escape') onDone(false) }}>
      <label><span>Part</span><input autoFocus value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} required /></label>
      <label><span>From</span><input value={b.source} onChange={(e) => setB({ ...b, source: e.target.value })} /></label>
      <label><span>How many</span><input className="w-num" inputMode="numeric" value={b.qty} onChange={(e) => setB({ ...b, qty: e.target.value })} /></label>
      <label><span>Each</span><input className="w-num" inputMode="decimal" value={b.price} onChange={(e) => setB({ ...b, price: e.target.value })} /></label>
      <label className="wide"><span>Link</span><input value={b.link} onChange={(e) => setB({ ...b, link: e.target.value })} /></label>
      <label className="wide"><span>Note</span><input value={b.note} onChange={(e) => setB({ ...b, note: e.target.value })} /></label>
      <label className="wide"><span>Needed for</span><select value={b.step} onChange={(e) => setB({ ...b, step: e.target.value })}><option value="">no step in particular</option>{leaves.map((n) => <option key={n.id} value={n.id}>{n.id} {n.title}</option>)}</select></label>
      <div className="w-acts"><button className="primary">Save</button><button type="button" className="ghost" onClick={() => onDone(false)}>Cancel</button></div>
    </form>
  )
}

// ── Yours to do, from every project ─────────────────────────────────────────
const NONE: MineItem[] = []
const WHY: Record<MineItem['why'], string> = { overdue: 'overdue', due: 'due soon', waiting: 'time to check', next: 'next' }
export function Mine({ limit = 6 }: { limit?: number }) {
  const tick = useHub((s) => (s.tick.plan ?? 0) + (s.tick.project ?? 0) + (s.tick.goal ?? 0))
  const [items, setItems] = useState<MineItem[]>(NONE)
  const [all, setAll] = useState(false)
  const [gone, setGone] = useState<Set<string>>(new Set())
  useEffect(() => { let live = true; api.mine().then((l) => live && setItems(Array.isArray(l) ? l : NONE)).catch(() => {}); return () => { live = false } }, [tick])
  const shown = items.filter((m) => !gone.has(`${m.project}:${m.node.id}`))
  if (!shown.length) return null
  const done = async (m: MineItem, el: Element) => {
    const k = `${m.project}:${m.node.id}`
    cast({ verb: 'seal', from: el, silent: true })
    setGone((g) => new Set(g).add(k))
    if (!(await attempt<unknown>(() => (m.goal ? api.taskDo(m.project, m.goal.id, m.node.id, 'done', { done: true }) : api.patchNode(m.project, m.node.id, { status: 'done' })), `Done: ${m.node.title}`))) setGone((g) => { const n = new Set(g); n.delete(k); return n })
  }
  return (
    <>
      <h2 className="rule"><span>Yours to do · {shown.length}</span></h2>
      <ul className="w-mine plaque">
        {(all ? shown : shown.slice(0, limit)).map((m) => {
          const n = m.node, to = m.goal ? `/labors/${m.project}/goals/${encodeURIComponent(m.goal.id)}?task=${encodeURIComponent(n.id)}` : `/labors/${m.project}/plan?rung=${encodeURIComponent(n.id)}`
          return (
            <li key={`${m.project}:${n.id}`} className={`w-mine-item y-${m.why}`}>
              {m.why === 'waiting' || n.kind === 'think'
                ? <span className="w-done wait" aria-hidden><Icon name={n.kind === 'think' ? 'think' : 'hour'} size={15} /></span>
                : <button className="w-done" aria-label={`Mark done: ${n.title}`} title="I did this" onClick={(e) => void done(m, e.currentTarget)}><Icon name="check" size={15} /></button>}
              <a className="w-mine-body" {...linkProps(to)}>
                <b data-own>{n.title}</b>
                <small data-own>{m.projectName}{m.goal ? ` · ${m.goal.title}` : ''}{n.waitingOn ? ` · waiting on ${n.waitingOn}` : ''}{n.checks ? ` · ${n.checks.done} of ${n.checks.total} ticked` : ''}</small>
              </a>
              <span className={`chip ${m.why === 'overdue' ? 'w-late' : ''}`}>{m.why === 'next' && !n.due ? WHY.next : n.due && m.why !== 'waiting' ? `${days(n.due) < 0 ? 'was due' : 'due'} ${dayWord(n.due)}` : WHY[m.why]}</span>
            </li>
          )
        })}
      </ul>
      {shown.length > limit && <p className="dim vg-more"><button className="link" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `and ${shown.length - limit} more`}</button></p>}
    </>
  )
}
