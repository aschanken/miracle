import { useCallback, useEffect, useState } from 'react'
import {
  api,
  type ConductorAuditResult,
  type DrafterTurn,
  type ForumMinutes,
  type IllustrateResult,
  type TalentControl,
  type TalentDoctorFix,
} from '../api'
import { cast } from '../aether'
import { Md } from '../md'
import { go, linkProps } from '../router'
import { Icon, Rubric } from '../sigils'
import { attempt, errText, isHubOwner, useHub } from '../store'
import { until } from './parts'
import '../talent.css'

export function useTalentControl(wanted = true) {
  // A hub without Talent is never asked about it.
  const enabled = useHub((s) => s.talent) !== false && wanted
  const tick = useHub((s) => (s.tick.talent ?? 0) + (s.tick.vigil ?? 0) + (s.tick.choir ?? 0))
  const [ctrl, setCtrl] = useState<TalentControl | null>(null)
  const [offline, setOffline] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const refresh = useCallback(async () => {
    if (!enabled) return
    try {
      const next = await api.talentControl()
      setCtrl(next)
      setOffline(!next.up)
    } catch {
      setOffline(true)
    } finally {
      setLoaded(true)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 15_000)
    return () => window.clearInterval(t)
  }, [enabled, refresh, tick])

  return { ctrl, offline, loaded, refresh }
}

function spillLevel(spill: TalentControl['local']['vramSpill'], pct: number): 'none' | 'warn' | 'crit' {
  if (typeof spill === 'string') {
    const low = spill.toLowerCase()
    if (low === 'crit' || low === 'critical' || low === 'bad' || low === 'high' || low === 'red') return 'crit'
    if (low && low !== 'off' && low !== 'none' && low !== 'ok') return 'warn'
  } else if (typeof spill === 'boolean' && spill) {
    return pct >= 95 ? 'crit' : 'warn'
  } else if (spill && typeof spill === 'object') {
    const lv = String(spill.level ?? '').toLowerCase()
    if (lv === 'crit' || lv === 'critical' || lv === 'bad' || lv === 'high') return 'crit'
    if ((lv && lv !== 'off' && lv !== 'none' && lv !== 'ok') || (typeof spill.mib === 'number' && spill.mib > 0)) return 'warn'
  }
  if (pct >= 96) return 'crit'
  if (pct >= 89) return 'warn'
  return 'none'
}

function formatGiB(mib?: number): string {
  if (typeof mib !== 'number' || !Number.isFinite(mib)) return '—'
  if (mib >= 1024) return `${(mib / 1024).toFixed(1)}G`
  return `${Math.round(mib)}M`
}

function engineBadge(ctrl: TalentControl): { label: string; cls: string } {
  const loc = ctrl.local ?? {}
  if (!ctrl.up) return { label: 'Offline', cls: 'tb-down' }
  if (loc.standby || loc.blocked === 'standby') return { label: 'Gaming Standby', cls: 'tb-standby' }
  if (loc.comfyHoldsGpu || loc.blocked === 'comfy') return { label: 'FLARE GPU', cls: 'tb-flare' }
  if (loc.blocked === 'lent' || loc.lentTo) return { label: loc.lentTo ? `Lip Service · ${loc.lentTo}` : 'Lip Service', cls: 'tb-lent' }
  if (loc.blocked === 'loading' || loc.blocked === 'switching') return { label: loc.blocked === 'switching' ? 'Switching' : 'Loading', cls: 'tb-loading' }
  if (loc.blocked === 'down') return { label: 'Engine Down', cls: 'tb-down' }
  if (loc.blocked === 'cloud') return { label: 'Cloud Route', cls: 'tb-standby' }
  return { label: 'Ready', cls: 'tb-ready' }
}

export function TalentEngineBand({
  compact = false,
  ctrl: externalCtrl,
  offline: externalOffline,
  onRefresh,
}: {
  compact?: boolean
  ctrl?: TalentControl | null
  offline?: boolean
  onRefresh?: () => void
}) {
  const me = useHub((s) => s.me)
  const owner = isHubOwner(me)
  const internal = useTalentControl(owner && externalCtrl === undefined)
  const ctrl = externalCtrl !== undefined ? externalCtrl : internal.ctrl
  const offline = externalOffline !== undefined ? externalOffline : internal.offline
  const reload = onRefresh ?? internal.refresh
  const [toggling, setToggling] = useState(false)

  if (!owner) return null
  if (!ctrl && !offline) return null

  if (!ctrl || !ctrl.up) {
    return (
      <section className={`plaque tl-band tl-offline ${compact ? 'compact' : ''}`} aria-label="Talent Engine">
        <Icon name="flame" size={16} className="dim" />
        <span>
          <b>Talent</b>{' '}
          <small className="dim">is away right now — local inference and offices fall back quietly to whichever model answers.</small>
        </span>
      </section>
    )
  }

  const loc = ctrl.local ?? {}
  const badge = engineBadge(ctrl)
  const isStandby = Boolean(loc.standby || loc.blocked === 'standby')
  const vramUsed = loc.vramUsedMiB ?? 0
  const vramTotal = loc.vramTotalMiB ?? 0
  const vramPct = vramTotal > 0 ? Math.min(100, Math.round((vramUsed / vramTotal) * 100)) : 0
  const spill = spillLevel(loc.vramSpill, vramPct)
  const spillMib = typeof loc.vramSpill === 'object' && loc.vramSpill ? loc.vramSpill.mib : undefined

  const toggleStandby = async () => {
    if (toggling) return
    setToggling(true)
    cast({ verb: 'turn' })
    const res = await attempt(() => api.talentStandby({ enabled: !isStandby, pauseHours: 4 }))
    setToggling(false)
    if (res) {
      useHub.getState().toast(res.summary || (!isStandby ? 'Gaming Standby engaged.' : 'Talent resumed.'))
      useHub.getState().refresh('vigil', 'choir', 'altar')
      void reload()
    }
  }

  const pw = ctrl.pathways
  const cl = pw?.claude ?? null
  const ds = pw?.deepseek ?? null
  const or = pw?.openrouter ?? null
  const gk = pw?.grok ?? null
  const agy = pw?.antigravity ?? pw?.agy ?? null

  const findWinPct = (re: RegExp): number | undefined => {
    const win = cl?.windows?.find((w) => re.test(String(w?.label ?? w?.name ?? w?.id ?? '')))
    const val = win?.pct ?? win?.usedPct ?? win?.percent
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined
  }
  const cl5h = typeof cl?.fiveHourPct === 'number' ? cl.fiveHourPct : findWinPct(/5\s*h|five|session/i)
  const cl7d = typeof cl?.sevenDayPct === 'number' ? cl.sevenDayPct : findWinPct(/7\s*d|week|seven/i)
  const rawReset = cl?.resetAt ?? cl?.windows?.find((w) => w?.resetAt || w?.resetsAt)?.resetAt ?? cl?.windows?.find((w) => w?.resetsAt)?.resetsAt
  const clReset = typeof rawReset === 'number' ? new Date(rawReset < 1e11 ? rawReset * 1000 : rawReset).toISOString() : rawReset
  const clCredit = typeof cl?.apiCreditUsd === 'number'
    ? cl.apiCreditUsd
    : (typeof cl?.api?.creditUsd === 'number' ? cl.api.creditUsd : (typeof cl?.api?.balance === 'number' ? cl.api.balance : undefined))
  const clTripped = Boolean(cl?.tripped || cl?.stalled)

  const dsMoney = ds?.balance !== undefined
    ? ds.balance
    : (ds?.money && typeof ds.money === 'object' ? (ds.money.balance ?? ds.money.remainingUsd) : (typeof ds?.money === 'string' ? ds.money : undefined))

  const orMoney = typeof or?.remainingUsd === 'number'
    ? or.remainingUsd
    : (or?.money && typeof or.money === 'object' ? (or.money.remainingUsd ?? or.money.remaining ?? or.money.balance) : (typeof or?.money === 'string' ? or.money : undefined))

  const leaseExpiresAt = ctrl.lease?.expiresAt
    ?? (ctrl.lease?.acquiredAt && typeof ctrl.lease.ttlSec === 'number'
      ? new Date(Date.parse(ctrl.lease.acquiredAt) + ctrl.lease.ttlSec * 1000).toISOString()
      : undefined)

  const hasAnyPathway = Boolean(cl || ds || or || gk || agy)
  const quotaCls = (pct?: number) => ((pct ?? 0) >= 90 ? 'max' : (pct ?? 0) >= 75 ? 'hot' : '')

  return (
    <section className={`plaque tl-band ${compact ? 'compact' : ''}`} aria-label="Talent Engine and Pathway Oracle">
      <div className="tl-top">
        <div className="tl-engine">
          <span className={`tl-badge ${badge.cls}`}><i aria-hidden />{badge.label}</span>
          <span className="tl-title">
            <b data-own>{loc.profile || loc.engine || 'llama.cpp'}</b>
            {(loc.ctxSize || loc.parallel) && (
              <small>
                {loc.ctxSize ? `${Math.round(loc.ctxSize / 1024)}k ctx` : ''}
                {loc.ctxSize && loc.parallel ? ' · ' : ''}
                {loc.parallel ? `${loc.parallel}× slots` : ''}
              </small>
            )}
          </span>
          {loc.vision && (
            <span className="tl-pill tl-vision" title="Multimodal vision projector (mmproj) active">
              <Icon name="eye" size={12} /> vision · mmproj
            </span>
          )}
          {typeof loc.tokPerSec === 'number' && loc.tokPerSec > 0 && (
            <span className="tl-pill tl-tps" title="Recent generation throughput">
              {loc.tokPerSec.toFixed(1)} tok/s
            </span>
          )}
          {ctrl.lease && (
            <span
              className="tl-pill tl-lease"
              title={`Profile ${ctrl.lease.profile || 'default'} leased${leaseExpiresAt ? ` until ${new Date(leaseExpiresAt).toLocaleTimeString()}` : ''}`}
            >
              lease: <span data-own>{ctrl.lease.holder}</span>{leaseExpiresAt ? ` · ${until(leaseExpiresAt)}` : ''}
            </span>
          )}
        </div>

        {vramTotal > 0 && (
          <div className={`tl-vram ${spill !== 'none' ? 'spill-' + spill : ''}`} title={`VRAM: ${vramUsed} / ${vramTotal} MiB (${vramPct}%)`}>
            <span>VRAM</span>
            <span className="tl-vram-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={vramPct}>
              <i className="tl-vram-fill" style={{ width: `${vramPct}%` }} />
            </span>
            <span>
              {formatGiB(vramUsed)}/{formatGiB(vramTotal)}
              {spill !== 'none' && (
                <> <em className={`tl-spill-tag ${spill}`}>{spillMib ? `+${spillMib}M spill` : 'spill'}</em></>
              )}
            </span>
          </div>
        )}

        <button
          type="button"
          className={`tl-standby-btn ${isStandby ? 'on' : ''}`}
          disabled={toggling}
          onClick={() => void toggleStandby()}
          title={isStandby ? 'Wake Talent inference and let the Vigil keep watch again' : 'Unified Gaming Standby: pause the Vigil and unload Talent VRAM together'}
        >
          <Icon name="standby" size={14} /> {toggling ? 'Switching…' : isStandby ? 'Resume Engine' : 'Gaming Standby'}
        </button>
      </div>

      {pw && hasAnyPathway && (
        <div className="tl-pathways" aria-label="Pathway Oracle">
          {cl && (
            <div className={`tl-pw ${clTripped ? 'tripped' : ''}`} title={clReset ? `Resets ${until(clReset)}` : cl.note || undefined}>
              <div className="tl-pw-head">
                <b>Claude</b>
                <span className={`tl-pw-route ${clTripped ? 'bad' : 'live'}`}>
                  {clTripped ? 'Tripped' : (cl.live || cl.preferred || cl.plan || 'auto').toUpperCase()}
                </span>
              </div>
              {(cl5h !== undefined || cl7d !== undefined) && (
                <div className="tl-pw-bars">
                  {cl5h !== undefined && (
                    <div className={`tl-qbar ${quotaCls(cl5h)}`}>
                      <span>5h</span><u aria-hidden><i style={{ width: `${Math.min(100, Math.max(0, cl5h))}%` }} /></u><span>{Math.round(cl5h)}%</span>
                    </div>
                  )}
                  {cl7d !== undefined && (
                    <div className={`tl-qbar ${quotaCls(cl7d)}`}>
                      <span>7d</span><u aria-hidden><i style={{ width: `${Math.min(100, Math.max(0, cl7d))}%` }} /></u><span>{Math.round(cl7d)}%</span>
                    </div>
                  )}
                </div>
              )}
              {(clCredit !== undefined || clReset || (cl5h === undefined && cl7d === undefined && cl.note)) && (
                <div className="tl-pw-sub">
                  <span data-own>{clCredit !== undefined ? `API $${clCredit.toFixed(2)}` : (cl.note ?? '')}</span>
                  <span>{clReset ? `↻ ${until(clReset)}` : ''}</span>
                </div>
              )}
            </div>
          )}

          {ds && (
            <div className="tl-pw">
              <div className="tl-pw-head">
                <b>DeepSeek</b>
                {ds.live && <span className="tl-pw-route live" data-own>{ds.live}</span>}
              </div>
              <div className="tl-pw-sub">
                <span data-own>{(Array.isArray(ds.order) ? (ds.order.length ? ds.order.join(' → ') : '') : ds.order) || ds.note || 'local-first'}</span>
                {dsMoney !== undefined && <b data-own>{typeof dsMoney === 'number' ? `$${dsMoney.toFixed(2)}` : dsMoney}</b>}
              </div>
            </div>
          )}

          {or && (
            <div className="tl-pw">
              <div className="tl-pw-head">
                <b>OpenRouter</b>
                <span className="tl-pw-route live">credit</span>
              </div>
              <div className="tl-pw-sub">
                <span>Remaining</span>
                <b data-own>{typeof orMoney === 'number' ? `$${orMoney.toFixed(2)}` : (orMoney || or.note || '—')}</b>
              </div>
            </div>
          )}

          {(gk || agy) && (
            <div className="tl-pw">
              <div className="tl-pw-head">
                <b>Harnesses</b>
                <span className="tl-pw-route">ready</span>
              </div>
              {gk && (
                <div className="tl-pw-sub">
                  <span><i className={`tl-pip ${gk.signedIn ? 'on' : ''}`} />Grok</span>
                  <span data-own>{gk.signedIn ? (typeof gk.runsToday === 'number' ? `${gk.runsToday} today` : (gk.status || 'ready')) : 'off'}</span>
                </div>
              )}
              {agy && (
                <div className="tl-pw-sub">
                  <span><i className={`tl-pip ${agy.signedIn ? 'on' : ''}`} />Agy</span>
                  <span data-own>{agy.signedIn ? (typeof agy.runsToday === 'number' ? `${agy.runsToday} today` : (agy.status || 'ready')) : 'off'}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function DoctorFixAction({ fix, onFixed }: { fix: TalentDoctorFix; onFixed?: () => void }) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    cast({ verb: 'seal' })
    const res = await attempt(() => api.talentDoctorFix({ action: fix.action, params: fix.params, findingId: fix.findingId, title: fix.title }))
    setBusy(false)
    if (res) {
      setArmed(false)
      useHub.getState().toast(res.summary || `Applied remedy: ${fix.label}`, 'seal')
      useHub.getState().refresh('vigil', 'altar')
      onFixed?.()
    }
  }
  if (!armed) {
    return (
      <button type="button" className="chip lit" onClick={() => setArmed(true)} title={`Talent Doctor remedy: ${fix.action}`}>
        <Icon name="flame" size={12} /> <span data-own>{fix.label}</span>
      </button>
    )
  }
  return (
    <span className="tl-fix-confirm" role="group" aria-label={`Confirm ${fix.label}`}>
      <span>Apply <b data-own>{fix.label}</b>?</span>
      <button type="button" className="primary small" disabled={busy} onClick={() => void run()}>
        {busy ? 'Applying…' : 'Confirm fix'}
      </button>
      <button type="button" className="ghost small" disabled={busy} onClick={() => setArmed(false)}>
        Cancel
      </button>
    </span>
  )
}

// ── 4-Axis Drafter Wizard (`who` / `reach` / `done` / `never`) ──────────────
const AXES: [string, string][] = [
  ['who', 'Who'],
  ['reach', 'Reach'],
  ['done', 'Done'],
  ['never', 'Never'],
]

function axisHasValue(sheet: Record<string, unknown>, key: string): boolean {
  const direct = sheet[key] ?? sheet[key.toUpperCase()] ?? sheet[key[0].toUpperCase() + key.slice(1)]
  if (direct == null) return false
  if (typeof direct === 'string') return direct.trim().length > 0
  if (Array.isArray(direct)) return direct.length > 0
  if (typeof direct === 'object') return Object.keys(direct).length > 0
  return Boolean(direct)
}

function formatSheetVal(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(formatSheetVal).filter(Boolean).join(' · ')
  if (typeof v === 'object') return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${formatSheetVal(x)}`).join('; ')
  return String(v)
}

export function DrafterModal({
  seedGoal = '',
  seedName = '',
  noteId,
  onClose,
}: {
  seedGoal?: string
  seedName?: string
  noteId?: string
  onClose: () => void
}) {
  const [goal, setGoal] = useState(seedGoal)
  const [folder, setFolder] = useState('')
  const [turn, setTurn] = useState<DrafterTurn | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [remark, setRemark] = useState('')
  const [name, setName] = useState(seedName)
  const [area, setArea] = useState('')
  const [budget, setBudget] = useState('')

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const start = useCallback(async (initialGoal: string) => {
    if (!initialGoal.trim()) return
    setBusy(true); setErr('')
    try {
      const res = await api.drafterStart({
        goal: initialGoal.trim(),
        ...(noteId ? { noteId } : {}),
        ...(folder.trim() ? { folder: folder.trim() } : {}),
      })
      setTurn(res)
      setAnswers({})
      setRemark('')
      if (!name.trim()) {
        const candidate = res.sheet?.name ?? res.sheet?.title ?? seedName
        if (typeof candidate === 'string' && candidate.trim()) setName(candidate.trim())
        else setName(initialGoal.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 52))
      }
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }, [folder, name, noteId, seedName])

  useEffect(() => {
    if (noteId && seedGoal.trim() && !turn) void start(seedGoal)
  }, [noteId])

  const sendTurn = async () => {
    if (!turn || busy) return
    setBusy(true); setErr('')
    try {
      const cleanAnswers = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))
      const res = await api.drafterTurn(turn.session, {
        ...(Object.keys(cleanAnswers).length ? { answers: cleanAnswers } : {}),
        ...(remark.trim() ? { remark: remark.trim() } : {}),
      })
      setTurn(res)
      setAnswers({})
      setRemark('')
      const candidate = res.sheet?.name ?? res.sheet?.title
      if (!name.trim() && typeof candidate === 'string' && candidate.trim()) setName(candidate.trim())
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const commit = async () => {
    if (!turn || busy) return
    setBusy(true); setErr('')
    cast({ verb: 'seal' })
    const bNum = budget.trim() !== '' && Number.isFinite(Number(budget)) && Number(budget) >= 0 ? Number(budget) : undefined
    const res = await attempt(() => api.drafterCommit(turn.session, {
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(area.trim() ? { area: area.trim() } : {}),
      ...(bNum !== undefined ? { budget: bNum } : {}),
    }))
    setBusy(false)
    if (res) {
      const pid = typeof res.project === 'string' ? res.project : res.project?.id
      const specCount = Array.isArray(res.specs) ? res.specs.length : (res.spec ? 1 : 1)
      const rungCount = Array.isArray(res.rungs) ? res.rungs.length : (typeof res.rungs === 'number' ? res.rungs : 0)
      useHub.getState().toast(`Chartered with ${specCount} ${specCount === 1 ? 'spec' : 'specs'} and ${rungCount} ${rungCount === 1 ? 'rung' : 'rungs'}.`, 'seal')
      useHub.getState().refresh('projects', 'convs')
      onClose()
      if (pid) go('/labors/' + pid)
    }
  }

  const hasAnswer = Object.values(answers).some((v) => v.trim()) || !!remark.trim()
  const sheet = turn?.sheet ?? {}
  const sheetEntries = Object.entries(sheet).filter(([, v]) => formatSheetVal(v).trim().length > 0)

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tl-modal plaque" role="dialog" aria-label="Draft project with Talent">
        <header>
          <Icon name="ladder" size={22} className="red" />
          <div>
            <h3>Draft with Talent</h3>
            <small>Four-axis planning interview (Who · Reach · Done · Never) → chartered <code>.project/</code> specs and rungs</small>
          </div>
          <div className="spacer" />
          <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <div className="tl-modal-body">
          {!turn ? (
            <form onSubmit={(e) => { e.preventDefault(); void start(goal) }} style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'grid', gap: 5 }}>
                <span className="eyebrow">What do you want to build or accomplish?</span>
                <textarea
                  autoFocus
                  rows={4}
                  required
                  value={goal}
                  placeholder="Describe the project, idea, or problem in plain words…"
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="eyebrow">Existing folder on this machine (optional)</span>
                <input
                  value={folder}
                  placeholder="/home/you/workspace/my-repo — leave blank for Miracle to keep the folder"
                  onChange={(e) => setFolder(e.target.value)}
                />
              </label>
              {err && <p className="red">{err}</p>}
              <div className="acts" style={{ marginTop: 4 }}>
                <button className="primary" data-wakes disabled={busy || !goal.trim()}>
                  <Icon name="flame" size={14} /> {busy ? 'Opening interview…' : 'Begin 4-axis interview'}
                </button>
                <button type="button" className="ghost" onClick={onClose}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="tl-drafter-grid">
              <div>
                <Md src={turn.reply} />
                {err && <p className="red" style={{ marginTop: 8 }}>{err}</p>}

                {turn.questions.length > 0 && (
                  <div className="tl-qlist">
                    {turn.questions.map((q) => (
                      <div key={q.id} className="tl-qcard">
                        <header>
                          {(q.topic || q.about) && <em data-own>{q.topic || q.about}</em>}
                          <b data-own>{q.text}</b>
                        </header>
                        {q.options.length > 0 && (
                          <div className="tl-qopts">
                            {q.options.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                className={`chip ${answers[q.id] === opt ? 'on' : ''}`}
                                aria-pressed={answers[q.id] === opt}
                                onClick={() => setAnswers((a) => ({ ...a, [q.id]: a[q.id] === opt ? '' : opt }))}
                                data-own
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        )}
                        <input
                          placeholder="Or answer in your own words…"
                          value={q.options.includes(answers[q.id] ?? '') ? '' : (answers[q.id] ?? '')}
                          disabled={busy}
                          onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
                  <input
                    placeholder="Any additional constraint, scope note, or steering remark…"
                    value={remark}
                    disabled={busy}
                    onChange={(e) => setRemark(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && hasAnswer && !busy) { e.preventDefault(); void sendTurn() } }}
                  />
                  <div className="acts">
                    <button type="button" className={turn.ready ? 'ghost' : 'primary'} data-wakes disabled={busy || !hasAnswer} onClick={() => void sendTurn()}>
                      {busy ? 'Refining sheet…' : 'Send answers'}
                    </button>
                    {turn.ready && <span className="gilt" style={{ fontSize: '.86rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="check" size={14} /> Ready to charter</span>}
                  </div>
                </div>
              </div>

              <aside>
                <div className="tl-axes" aria-label="4-axis completion">
                  {AXES.map(([key, label]) => (
                    <div key={key} className={`tl-axis ${axisHasValue(sheet, key) ? 'done' : ''}`}>
                      {axisHasValue(sheet, key) ? '✓ ' : ''}{label}
                    </div>
                  ))}
                </div>

                <div className="tl-sheet">
                  <h4>Intent Sheet</h4>
                  {sheetEntries.length > 0 ? (
                    <dl style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                      {sheetEntries.map(([k, v]) => (
                        <div key={k} className="tl-sheet-row">
                          <dt data-own>{k}</dt>
                          <dd data-own>{formatSheetVal(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="dim" style={{ fontSize: '.86rem', margin: 0 }}>Your answers populate Who, Reach, Done, and Never here live.</p>
                  )}

                  <div className="tl-commit-box">
                    <input
                      value={name}
                      placeholder="Project name"
                      aria-label="Project name"
                      onChange={(e) => setName(e.target.value)}
                    />
                    <div className="tl-commit-row">
                      <input value={area} placeholder="Area (e.g. Lab, Home)" aria-label="Project area" onChange={(e) => setArea(e.target.value)} />
                      <input inputMode="decimal" value={budget} placeholder="Budget $ (optional)" aria-label="Budget" onChange={(e) => setBudget(e.target.value)} />
                    </div>
                    <button type="button" className="primary" disabled={busy} onClick={() => void commit()}>
                      <Icon name="seal" size={14} /> {busy ? 'Chartering…' : 'Charter project'}
                    </button>
                  </div>
                </div>
              </aside>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Privy Council (`POST /api/talent/forum/convene`) ────────────────────────
function formatDispute(d: string | { point: string; sides?: string }): string {
  if (typeof d === 'string') return d
  return d.sides ? `${d.point} — ${d.sides}` : d.point
}

export function formatMinutesMarkdown(m: ForumMinutes): string {
  const lines = [
    `### Privy Council: ${m.headline}`,
    `*Seated: ${m.cast.map((c) => c.name || c.id).join(', ')}*`,
    '',
    m.summary,
  ]
  if (m.agreements.length) lines.push('', '**Agreements**', ...m.agreements.map((a) => `- ${a}`))
  if (m.disputes.length) lines.push('', '**Disputes**', ...m.disputes.map((d) => `- ${formatDispute(d)}`))
  if (m.nextSteps.length) lines.push('', '**Next steps**', ...m.nextSteps.map((s) => `- [ ] ${s}`))
  return lines.join('\n')
}

export function ForumModal({
  project,
  spec,
  note,
  seedTopic = '',
  seedContext = '',
  onClose,
  onInsertNote,
  onMakeRung,
}: {
  project?: string
  spec?: string
  note?: string
  seedTopic?: string
  seedContext?: string
  onClose: () => void
  onInsertNote?: (markdown: string) => void
  onMakeRung?: (step: string) => void
}) {
  const [topic, setTopic] = useState(seedTopic)
  const [context, setContext] = useState(seedContext)
  const [engineering, setEngineering] = useState(Boolean(project))
  const [sittings, setSittings] = useState(2)
  const [recordDecision, setRecordDecision] = useState(Boolean(project))
  const [busy, setBusy] = useState(false)
  const [minutes, setMinutes] = useState<ForumMinutes | null>(null)

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const convene = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!topic.trim() || busy) return
    setBusy(true)
    const res = await attempt(() => api.conveneForum({
      topic: topic.trim(),
      ...(context.trim() ? { context: context.trim() } : {}),
      ...(project ? { project } : {}),
      ...(spec ? { spec } : {}),
      ...(note ? { note } : {}),
      engineering,
      sittings,
      ...(project ? { recordDecision } : {}),
    }))
    setBusy(false)
    if (res) {
      setMinutes(res)
      if (project && recordDecision) useHub.getState().refresh('projects')
    }
  }

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tl-modal plaque" role="dialog" aria-label="Privy Council">
        <header>
          <Icon name="bench" size={22} className="gilt" />
          <div>
            <h3>Privy Council</h3>
            <small>Convene a historical & technical bench through Talent Forum and read the Clerk’s minutes</small>
          </div>
          <div className="spacer" />
          <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <div className="tl-modal-body">
          {!minutes ? (
            <form onSubmit={convene} style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="eyebrow">Question or proposition before the bench</span>
                <input autoFocus required value={topic} placeholder="e.g. Should spec deltas require a passing dry-run check before human approval?" onChange={(e) => setTopic(e.target.value)} />
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="eyebrow">Context (optional)</span>
                <textarea rows={3} value={context} placeholder="Relevant trade-offs, constraints, or background…" onChange={(e) => setContext(e.target.value)} />
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 18px', alignItems: 'center' }}>
                <label className="w-tick" style={{ margin: 0 }}>
                  <input type="checkbox" checked={engineering} onChange={(e) => setEngineering(e.target.checked)} />
                  <span>Engineering bench</span>
                </label>
                {project && (
                  <label className="w-tick" style={{ margin: 0 }}>
                    <input type="checkbox" checked={recordDecision} onChange={(e) => setRecordDecision(e.target.checked)} />
                    <span>Record Clerk summary in project Decisions</span>
                  </label>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '.86rem', color: 'var(--bone-3)' }}>
                  <span>Sittings</span>
                  <select value={sittings} onChange={(e) => setSittings(Number(e.target.value))}>
                    <option value={1}>1 sitting (swift)</option>
                    <option value={2}>2 sittings</option>
                    <option value={3}>3 sittings (thorough)</option>
                  </select>
                </label>
              </div>
              <div className="acts" style={{ marginTop: 4 }}>
                <button className="primary" data-wakes disabled={busy || !topic.trim()}>
                  <Icon name="bench" size={14} /> {busy ? 'The bench is sitting…' : 'Convene Forum'}
                </button>
                <button type="button" className="ghost" onClick={onClose}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="tl-minutes">
              <div className="tl-cast" aria-label="Seated bench">
                {minutes.cast.map((c) => (
                  <span key={c.id} className="tl-seat" title={c.why} data-own><Icon name="people" size={12} /> {c.name || c.id}</span>
                ))}
              </div>
              <h2 data-own>{minutes.headline}</h2>
              <Md src={minutes.summary} />

              <div className="tl-min-cols">
                {minutes.agreements.length > 0 && (
                  <div className="tl-min-box">
                    <h4>Where they agree</h4>
                    <ul>
                      {minutes.agreements.map((a, i) => (
                        <li key={i}><Icon name="check" size={13} className="gilt" /><span data-own>{a}</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {minutes.disputes.length > 0 && (
                  <div className="tl-min-box">
                    <h4>Where they divide</h4>
                    <ul>
                      {minutes.disputes.map((d, i) => (
                        <li key={i}><Rubric /><span data-own>{formatDispute(d)}</span></li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {minutes.nextSteps.length > 0 && (
                <div className="tl-min-box">
                  <h4>Clerk’s recommended next steps</h4>
                  <ul>
                    {minutes.nextSteps.map((s, i) => (
                      <li key={i} style={{ justifyContent: 'space-between' }}>
                        <span data-own style={{ flex: 1 }}>{s}</span>
                        {onMakeRung && (
                          <button type="button" className="chip" onClick={() => onMakeRung(s)}>
                            <Icon name="plus" size={11} /> make rung
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="acts">
                {onInsertNote && (
                  <button type="button" className="primary" onClick={() => { onInsertNote(formatMinutesMarkdown(minutes)); onClose() }}>
                    <Icon name="orison" size={14} /> Insert minutes into note
                  </button>
                )}
                {minutes.artifactId && (
                  <a className="chip lit" {...linkProps('/epiphany/' + minutes.artifactId)} onClick={onClose}>
                    <Icon name="epiphany" size={13} /> Open full transcript in Epiphany
                  </a>
                )}
                <button type="button" className="ghost" onClick={() => setMinutes(null)}>Convene another</button>
                <button type="button" className="ghost" onClick={onClose}>Done</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Conductor Unison Read-Only Audit (`POST /api/talent/conductor/audit`) ───
export function ConductorModal({
  project,
  projectName,
  errands = [],
  onClose,
}: {
  project: string
  projectName: string
  errands?: { id: string; title: string }[]
  onClose: () => void
}) {
  const [focus, setFocus] = useState('')
  const [errand, setErrand] = useState('')
  const [capUsd, setCapUsd] = useState('0.50')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<ConductorAuditResult | null>(null)

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const run = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const cap = Number.isFinite(Number(capUsd)) && Number(capUsd) > 0 ? Number(capUsd) : undefined
    const out = await attempt(() => api.conductorAudit({
      project,
      ...(errand ? { errand } : {}),
      ...(focus.trim() ? { focus: focus.trim() } : {}),
      ...(cap !== undefined ? { capUsd: cap } : {}),
    }))
    setBusy(false)
    if (out) setRes(out)
  }

  const findingList = res && Array.isArray(res.findings) ? res.findings : []
  const findingCount = res ? (Array.isArray(res.findings) ? res.findings.length : (res.findings ?? 0)) : 0

  const keepAsNote = async () => {
    if (!res) return
    const n = await attempt(
      () => api.createNote({
        title: `Unison Audit · ${projectName}${focus.trim() ? ` (${focus.trim().slice(0, 32)})` : ''}`,
        body: `# Unison Audit · ${projectName}\n\n*Session \`${res.session}\` · ${findingCount} findings · $${res.spendUsd.toFixed(2)}*\n\n${res.coda}`,
        kind: 'note',
        project,
      }),
      'Saved to this project’s notes.',
    )
    if (n) {
      useHub.getState().refresh('notes')
      onClose()
      go('/orison/' + n.id)
    }
  }

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tl-modal narrow plaque" role="dialog" aria-label="Conductor Unison Audit">
        <header>
          <Icon name="seal" size={22} className="gilt" />
          <div>
            <h3>Conductor Unison Audit</h3>
            <small>Read-only multi-harness inspection across {projectName} — synthesizes one consensus Coda</small>
          </div>
          <div className="spacer" />
          <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <div className="tl-modal-body">
          {!res ? (
            <form onSubmit={run} style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="eyebrow">Audit focus (optional)</span>
                <input autoFocus value={focus} placeholder="e.g. Security gates, spec drift, race conditions, dead paths…" onChange={(e) => setFocus(e.target.value)} />
              </label>
              {errands.length > 0 && (
                <label style={{ display: 'grid', gap: 4 }}>
                  <span className="eyebrow">Scope to a specific errand (optional)</span>
                  <select value={errand} onChange={(e) => setErrand(e.target.value)}>
                    <option value="">Whole project repository</option>
                    {errands.slice(0, 20).map((er) => <option key={er.id} value={er.id}>{er.title}</option>)}
                  </select>
                </label>
              )}
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <label style={{ display: 'grid', gap: 4 }}>
                  <span className="eyebrow">Spend cap ($)</span>
                  <input inputMode="decimal" style={{ width: '7em' }} value={capUsd} onChange={(e) => setCapUsd(e.target.value)} />
                </label>
              </div>
              <div className="acts" style={{ marginTop: 4 }}>
                <button className="primary" data-wakes disabled={busy}>
                  <Icon name="eye" size={14} /> {busy ? 'Auditing in unison…' : 'Run Unison Audit'}
                </button>
                <button type="button" className="ghost" onClick={onClose}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="tl-minutes">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="tl-badge tb-ready"><i aria-hidden />{findingCount} {findingCount === 1 ? 'finding' : 'findings'}</span>
                <span className="tl-pill">${res.spendUsd.toFixed(2)} spent</span>
                <span className="tl-pill" data-own>session {res.session}</span>
              </div>
              <div className="tl-min-box">
                <Md src={res.coda} />
              </div>
              {findingList.length > 0 && (
                <div className="tl-min-box">
                  <h4>Filed audit findings</h4>
                  <ul>
                    {findingList.map((f, i) => (
                      <li key={i}><Rubric /><span data-own>{f.title}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="acts">
                <button type="button" className="primary" onClick={() => void keepAsNote()}>
                  <Icon name="orison" size={14} /> Keep Coda as project note
                </button>
                <button type="button" className="ghost" onClick={() => setRes(null)}>Run another</button>
                <button type="button" className="ghost" onClick={onClose}>Done</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── FLARE Illustrate (`POST /api/talent/illustrate`) ────────────────────────
export function IllustrateModal({
  project,
  artifactId,
  onDone,
  onClose,
}: {
  project?: string
  artifactId?: string
  onDone?: (res: IllustrateResult) => void
  onClose: () => void
}) {
  const [prompt, setPrompt] = useState('')
  const [mode, setMode] = useState<'svg' | 'cutout' | 'generate'>('svg')
  const [filename, setFilename] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<IllustrateResult | null>(null)

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!prompt.trim() || busy) return
    setBusy(true)
    const out = await attempt(() => api.illustrate({
      prompt: prompt.trim(),
      mode,
      ...(project ? { project } : {}),
      ...(artifactId ? { artifactId } : {}),
      ...(filename.trim() ? { filename: filename.trim() } : {}),
    }), 'Illustration crafted.')
    setBusy(false)
    if (out) {
      setRes(out)
      onDone?.(out)
    }
  }

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tl-modal narrow plaque" role="dialog" aria-label="Illustrate with FLARE">
        <header>
          <Icon name="epiphany" size={22} className="red" />
          <div>
            <h3>FLARE Illustrate</h3>
            <small>Craft a schematic SVG, transparent cutout, or rendered plate into {project ? 'this project’s files' : 'the hub'}</small>
          </div>
          <div className="spacer" />
          <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>
        <div className="tl-modal-body">
          <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
            <div className="seg" role="radiogroup" aria-label="Illustration mode">
              {([['svg', 'Vector SVG'], ['cutout', 'Transparent Cutout'], ['generate', 'Full Plate (FLARE GPU)']] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={mode === v} className={mode === v ? 'on' : ''} onClick={() => setMode(v)}>
                  {label}
                </button>
              ))}
            </div>
            <label style={{ display: 'grid', gap: 4 }}>
              <span className="eyebrow">What to draw</span>
              <textarea autoFocus required rows={3} value={prompt} placeholder="e.g. Clean wiring diagram for ESP32-S3 connected to WS2812B strip and 5V buck converter…" onChange={(e) => setPrompt(e.target.value)} />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              <span className="eyebrow">Filename (optional)</span>
              <input value={filename} placeholder={mode === 'svg' ? 'diagram.svg' : 'plate.png'} onChange={(e) => setFilename(e.target.value)} />
            </label>
            <div className="acts">
              <button className="primary" data-wakes disabled={busy || !prompt.trim()}>
                <Icon name="flame" size={14} /> {busy ? 'Drawing with FLARE…' : 'Illustrate'}
              </button>
              <button type="button" className="ghost" onClick={onClose}>Close</button>
            </div>
          </form>

          {res && (() => {
            const previewUrl = res.url
              ?? ((res.project || project) && res.filename ? api.fileUrl((res.project || project)!, res.filename) : undefined)
            const displayPath = res.path || res.filename || 'illustration'
            return (
              <div className="tl-min-box" style={{ marginTop: 14, display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <code data-own>{displayPath}</code>
                  {previewUrl && <a className="chip" href={previewUrl} target="_blank" rel="noreferrer">Open image</a>}
                </div>
                {previewUrl && (
                  <img src={previewUrl} alt={prompt} style={{ maxWidth: '100%', maxHeight: 300, objectFit: 'contain', border: '1px solid var(--seam)', background: 'var(--deep)' }} />
                )}
              </div>
            )
          })()}
        </div>
      </div>
    </div>
  )
}
