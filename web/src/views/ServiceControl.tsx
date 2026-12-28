import { useCallback, useEffect, useState } from 'react'
import {
  ApiError,
  api,
  transport,
  type HubCompanionAction,
  type HubCompanionTarget,
  type HubServiceLastUpdate,
  type HubServiceStatus,
} from '../api'
import { cast } from '../aether'
import { Empty } from '../shell'
import { Icon } from '../sigils'
import { errText, isHubOwner, since, useHub } from '../store'
import '../talent.css'

type ConfirmKey =
  | 'hub:update'
  | 'hub:restart'
  | 'hub:stop'
  | 'talent:stop'
  | 'talent:restart'
  | 'talent:update'
  | 'llama:stop'
  | 'llama:restart'

const STEP_LABELS: Record<string, string> = {
  fetch: 'git fetch',
  compare: 'compare',
  'deps-check': 'deps check',
  pull: 'git pull --ff-only',
  install: 'npm install',
  build: 'npm run build',
  restart: 'restart service',
}

function fmtUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
}

function isNetworkDisconnect(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true
  if ((e.status === 502 || e.status === 503 || e.status === 504) && !e.body?.error) return true
  return false
}

export function ServiceControl({ owner: ownerProp }: { owner?: boolean } = {}) {
  const me = useHub((s) => s.me)
  const owner = ownerProp ?? isHubOwner(me)
  // Talent is a separate app; a hub without it shows neither its plaque nor the engine it runs.
  const talentHere = useHub((s) => s.talent) !== false
  const tick = useHub((s) => (s.tick.service ?? 0) + (s.tick.hub ?? 0) + (s.tick.talent ?? 0))

  const [status, setStatus] = useState<HubServiceStatus | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [confirm, setConfirm] = useState<ConfirmKey | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [stoppedOffline, setStoppedOffline] = useState(false)
  const [version, setVersion] = useState('')
  useEffect(() => { if (owner) api.version().then((v) => setVersion(v.version)).catch(() => {}) }, [owner])
  const [recentUpdate, setRecentUpdate] = useState<HubServiceLastUpdate | null>(null)
  const [receipts, setReceipts] = useState<Partial<Record<HubCompanionTarget, { summary: string; at: string; ok: boolean }>>>({})
  const [reconnecting, setReconnecting] = useState<{
    startedAt: number
    attempts: number
    prevPid?: number
    label: string
  } | null>(null)

  const load = useCallback(async (quiet = false) => {
    try {
      const next = await api.hubService()
      setStatus(next)
      setLoadErr('')
      setStoppedOffline(false)
      if (next.lastUpdate) setRecentUpdate(next.lastUpdate)
      return next
    } catch (e) {
      if (!quiet) setLoadErr(errText(e))
      return null
    }
  }, [])

  useEffect(() => {
    if (!owner || reconnecting || stoppedOffline) return
    void load(status !== null)
  }, [owner, tick, load]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!owner || reconnecting || stoppedOffline) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true)
    }, 20_000)
    return () => window.clearInterval(id)
  }, [owner, reconnecting, stoppedOffline, load])

  // Escape dismisses any open two-step confirmation bar.
  useEffect(() => {
    if (!confirm) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirm(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm])

  // Smooth Reconnecting loop: polls GET /api/auth/state every 1.5s until Miracle answers again.
  useEffect(() => {
    if (!reconnecting) return
    let cancelled = false
    let inFlight = false
    const { startedAt, prevPid } = reconnecting

    const timer = window.setInterval(async () => {
      if (cancelled || inFlight) return
      inFlight = true
      setReconnecting((cur) => (cur ? { ...cur, attempts: cur.attempts + 1 } : null))
      try {
        await api.authState()
        if (cancelled) return
        const fresh = await api.hubService().catch(() => null)
        if (cancelled) return
        // Give systemd's 400-600ms detached restart delay room so we don't latch onto the exiting PID.
        if (!transport.demo && prevPid && prevPid > 0 && fresh && fresh.pid === prevPid && Date.now() - startedAt < 4500) {
          return
        }
        if (fresh) {
          setStatus(fresh)
          if (fresh.lastUpdate) setRecentUpdate(fresh.lastUpdate)
        } else {
          await load(true)
        }
        setLoadErr('')
        setStoppedOffline(false)
        setReconnecting(null)
        setBusy(null)
        useHub.getState().refresh('altar', 'choir', 'plugins', 'vigil', 'feed')
        useHub.getState().toast('Miracle is awake again.', 'seal')
      } catch (e) {
        if (cancelled) return
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          setReconnecting(null)
          setBusy(null)
          location.reload()
        }
      } finally {
        inFlight = false
      }
    }, 1500)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [reconnecting !== null]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!owner) return null

  if (!status && loadErr) {
    return (
      <>
        <h2 className="rule"><span>Service &amp; updates</span></h2>
        <Empty
          title="Could not read service status."
          script="service unreachable"
          acts={<button className="primary" onClick={() => void load(false)}>Try again</button>}
        >
          {loadErr}
        </Empty>
      </>
    )
  }

  if (!status) return null

  const { git, companions } = status
  const { talent, llama } = companions
  // A hub that was told Talent is off says so itself.
  const talentOn = talentHere && !talent.off
  // A copy put there by the installer is not a git checkout: it is updated from a terminal, not from here.
  const installed = !git.isRepo
  const upstream = git.upstream || (git.remote && git.branch ? `${git.remote}/${git.branch}` : 'origin/main')
  const anyBusy = busy !== null || Boolean(reconnecting) || status.updating
  const shownUpdate = status.lastUpdate ?? recentUpdate

  const arm = (key: ConfirmKey) => {
    setConfirm((cur) => (cur === key ? null : key))
  }

  const beginReconnect = (label: string, prevPid?: number) => {
    setConfirm(null)
    setStoppedOffline(false)
    setReconnecting({ startedAt: Date.now(), attempts: 0, prevPid, label })
  }

  const handleCheck = async () => {
    setConfirm(null)
    setBusy('hub:check')
    cast({ verb: 'turn' })
    try {
      const next = await api.hubServiceCheck()
      setStatus(next)
      if (next.lastUpdate) setRecentUpdate(next.lastUpdate)
      useHub.getState().toast(
        next.git.behind > 0
          ? `${next.git.behind} incoming ${next.git.behind === 1 ? 'commit' : 'commits'} waiting on ${next.git.upstream || 'origin'}.`
          : `Up to date with ${next.git.upstream || 'origin'}.`,
      )
    } catch (e) {
      cast({ verb: 'refuse' })
      useHub.getState().toast(errText(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleHubUpdate = async () => {
    const prevPid = status.pid
    const allowBranch = Boolean(git.branch && git.branch !== 'main')
    setConfirm(null)
    setBusy('hub:update')
    cast({ verb: 'seal' })
    try {
      const res = await api.hubServiceUpdate({
        restart: true,
        ...(allowBranch ? { allowBranch: true } : {}),
      })
      const updateRecord: HubServiceLastUpdate = res.status?.lastUpdate ?? {
        at: new Date().toISOString(),
        ok: res.ok,
        from: res.from,
        to: res.to,
        updated: res.updated,
        restarted: res.restarted,
        summary: res.summary,
        steps: res.steps ?? [],
      }
      setRecentUpdate(updateRecord)
      if (res.status) setStatus(res.status)
      if (res.restarted) {
        beginReconnect(res.summary || 'Updated Miracle — waiting for service restart…', prevPid)
      } else {
        setBusy(null)
        useHub.getState().toast(res.summary || 'Update check completed.', res.updated ? 'seal' : 'info')
      }
    } catch (e) {
      if (isNetworkDisconnect(e)) {
        beginReconnect('Update restarting Miracle — waiting for service to answer…', prevPid)
        return
      }
      setBusy(null)
      cast({ verb: 'refuse' })
      useHub.getState().toast(errText(e), 'error')
      void load(true)
    }
  }

  const handleHubRestart = async () => {
    const prevPid = status.pid
    setConfirm(null)
    setBusy('hub:restart')
    cast({ verb: 'turn' })
    try {
      const res = await api.hubServiceRestart()
      beginReconnect(res.summary || `Restarting ${status.unit || 'miracle.service'}…`, prevPid)
    } catch (e) {
      if (isNetworkDisconnect(e)) {
        beginReconnect(`Restarting ${status.unit || 'miracle.service'}…`, prevPid)
        return
      }
      setBusy(null)
      cast({ verb: 'refuse' })
      useHub.getState().toast(errText(e), 'error')
    }
  }

  const handleHubStop = async () => {
    setConfirm(null)
    setBusy('hub:stop')
    cast({ verb: 'turn' })
    try {
      const res = await api.hubServiceStop()
      setBusy(null)
      if (transport.demo) {
        await load(true)
        useHub.getState().toast(res.summary || 'Miracle stopped.')
      } else {
        setStoppedOffline(true)
        setStatus((cur) => (cur ? { ...cur, active: false, subState: 'stopped', pid: 0, uptimeSec: 0 } : cur))
        useHub.getState().toast(res.summary || 'Miracle is stopping.')
      }
    } catch (e) {
      if (isNetworkDisconnect(e)) {
        setBusy(null)
        setStoppedOffline(true)
        setStatus((cur) => (cur ? { ...cur, active: false, subState: 'stopped', pid: 0, uptimeSec: 0 } : cur))
        return
      }
      setBusy(null)
      cast({ verb: 'refuse' })
      useHub.getState().toast(errText(e), 'error')
    }
  }

  const handleHubStart = async () => {
    setConfirm(null)
    setBusy('hub:start')
    cast({ verb: 'turn' })
    try {
      const res = await api.hubServiceStart()
      setStoppedOffline(false)
      await load(true)
      useHub.getState().toast(res.summary || 'Miracle is running.', 'seal')
    } catch (e) {
      cast({ verb: 'refuse' })
      useHub.getState().toast(
        isNetworkDisconnect(e)
          ? `Miracle is offline — run systemctl --user start ${status.unit || 'miracle.service'} on the hub's computer.`
          : errText(e),
        'error',
      )
    } finally {
      setBusy(null)
    }
  }

  const runCompanion = async (target: HubCompanionTarget, action: HubCompanionAction) => {
    setConfirm(null)
    setBusy(`${target}:${action}`)
    cast({ verb: action === 'update' ? 'seal' : 'turn' })
    try {
      const res = await api.hubCompanionAction(target, action)
      setReceipts((cur) => ({ ...cur, [target]: { summary: res.summary, at: new Date().toISOString(), ok: res.ok } }))
      useHub.getState().toast(res.summary, action === 'update' || action === 'start' ? 'seal' : 'info')
      await load(true)
      useHub.getState().refresh('choir', 'altar', 'plugins', 'vigil')
      window.setTimeout(() => { void load(true) }, 1800)
    } catch (e) {
      cast({ verb: 'refuse' })
      useHub.getState().toast(errText(e), 'error')
      void load(true)
    } finally {
      setBusy(null)
    }
  }

  // Badge helpers
  const hubRunning = !stoppedOffline && (status.active || (!status.supervised && status.pid > 0))
  const hubBadge = reconnecting
    ? { cls: 'tb-loading', text: 'Reconnecting…' }
    : status.updating || busy === 'hub:update'
      ? { cls: 'tb-loading', text: 'Updating…' }
      : stoppedOffline || (!status.active && status.supervised)
        ? { cls: 'tb-down', text: 'Stopped' }
        : status.active
          ? {
              cls: 'tb-ready',
              text: `Running${status.pid ? ` · PID ${status.pid}` : ''} · Up ${fmtUptime(status.uptimeSec)}`,
            }
          : {
              cls: 'tb-standby',
              text: `Running (unsupervised)${status.pid ? ` · PID ${status.pid}` : ''} · Up ${fmtUptime(status.uptimeSec)}`,
            }

  const talentBadge = talent.active
    ? talent.up
      ? talent.ok
        ? { cls: 'tb-ready', text: 'Running · Healthy' }
        : { cls: 'tb-standby', text: 'Running · Standby' }
      : { cls: 'tb-loading', text: `Running · ${talent.subState || 'starting'}` }
    : talent.up
      ? { cls: 'tb-standby', text: 'Reachable · Unsupervised' }
      : { cls: 'tb-down', text: 'Stopped' }

  const llamaPhase = !talent.up
    ? 'offline'
    : llama.phase && llama.phase !== 'unknown'
      ? llama.phase
      : llama.up
        ? 'ready'
        : 'stopped'
  const llamaBadgeCls = !talent.up
    ? 'tb-down'
    : llamaPhase === 'standby'
      ? 'tb-standby'
      : llamaPhase === 'loading' || llamaPhase === 'starting' || llamaPhase === 'switching'
        ? 'tb-loading'
        : llama.up || llamaPhase === 'ready'
          ? 'tb-ready'
          : 'tb-down'

  const llamaControlsDisabled = !talent.up || !llama.canControl || anyBusy || stoppedOffline
  const reconnectSec = reconnecting ? Math.max(1, Math.round((Date.now() - reconnecting.startedAt) / 1000)) : 0

  return (
    <div className="svc-stack">
      <p className="dim set-lede">
        {installed ? (talentOn ? 'Start, stop and restart Miracle, Talent and the local inference engine on this computer. ' : 'Start, stop and restart Miracle on this computer. ') : talentOn ? 'Inspect and operate Miracle, Talent and the local inference engine on this host, or pull fast-forward updates from git. ' : 'Inspect and operate Miracle on this host, or pull fast-forward updates from git. '}
        Destructive controls ask once inline before acting, and every action is written on the Scroll.
      </p>

      {reconnecting && (
        <div className="plaque svc-banner svc-reconnecting" role="status" aria-live="polite">
          <span className="svc-pulse" aria-hidden />
          <div className="svc-banner-text">
            <b>Reconnecting to Miracle…</b>
            <small>
              {reconnecting.label} Polling <code data-own>GET /api/auth/state</code> every 1.5s ({reconnectSec}s elapsed)
            </small>
          </div>
        </div>
      )}

      {stoppedOffline && !reconnecting && (
        <div className="plaque svc-banner svc-offline" role="alert">
          <Icon name="standby" size={18} />
          <div className="svc-banner-text">
            <b>Miracle service is stopped</b>
            <small>
              This page cannot reach <code data-own>{status.unit || 'miracle.service'}</code> while it is stopped. Start it on{' '}
              the hub's computer with <code data-own>systemctl --user start {status.unit || 'miracle.service'}</code>, then reconnect.
            </small>
          </div>
          <button
            type="button"
            className="primary"
            onClick={() => beginReconnect('Checking whether Miracle is back online…')}
          >
            Reconnect
          </button>
        </div>
      )}

      {/* ── Plaque 1: Miracle Hub (miracle.service) ─────────────────────── */}
      <h2 className="rule">
        <span>Miracle Hub</span>
        <small data-own>{status.unit || 'miracle.service'}</small>
      </h2>
      <section className="plaque svc-plaque" aria-label="Miracle Hub service and updates">
        <div className="svc-head">
          <div className="svc-badges">
            <span className={`tl-badge ${hubBadge.cls}`} data-own>
              <i aria-hidden />
              {hubBadge.text}
            </span>
            <span className="tl-pill">
              <span data-own>{status.unit || 'miracle.service'}</span> · {status.supervised ? 'systemd' : 'unsupervised'}
            </span>
          </div>
          {git.isRepo && (
            <span className="svc-ref" title={git.commit || undefined}>
              <Icon name="merge" size={13} />
              <code data-own>
                {git.branch || 'HEAD'} @ {git.shortCommit || git.commit.slice(0, 7)}
              </code>
              {git.committedAt && <small>{since(git.committedAt)}</small>}
            </span>
          )}
        </div>

        {git.isRepo ? (
          <div className="svc-readouts">
            <div className={`svc-stat ${git.dirty ? 'warn' : 'ok'}`}>
              <Icon name={git.dirty ? 'x' : 'check'} size={14} />
              <span>
                <b>Working tree:</b>{' '}
                {git.dirty
                  ? `${git.dirtyFiles.length || 'Modified'} uncommitted ${git.dirtyFiles.length === 1 ? 'file' : 'files'}`
                  : 'Clean'}
              </span>
            </div>

            <div className={`svc-stat ${git.error ? 'warn' : git.behind > 0 ? 'behind' : 'ok'}`}>
              <Icon name={git.error ? 'x' : git.behind > 0 ? 'download' : 'check'} size={14} />
              <span>
                {git.error ? (
                  <>
                    <b>Remote error:</b> <span data-own>{git.error}</span>
                  </>
                ) : git.behind > 0 ? (
                  <>
                    <b className="gilt">
                      {git.behind} {git.behind === 1 ? 'commit' : 'commits'} behind <code data-own>{upstream}</code>
                    </b>
                    {git.ahead > 0 ? ` · ${git.ahead} ahead` : ''}
                  </>
                ) : git.ahead > 0 ? (
                  <>
                    <b>
                      {git.ahead} {git.ahead === 1 ? 'commit' : 'commits'} ahead
                    </b>{' '}
                    of <code data-own>{upstream}</code>
                  </>
                ) : (
                  <>
                    Up to date with <code data-own>{upstream}</code>
                  </>
                )}
                {git.checkedAt && <small className="svc-checked"> · checked {since(git.checkedAt)}</small>}
              </span>
            </div>
          </div>
        ) : (
          <div className="svc-installed">
            <b>This copy was installed by the installer{version ? <>, version <span data-own>{version}</span></> : null}.</b>
            <p>To update, run <code data-own>miracle update</code> in a terminal on this computer. <code data-own>miracle rollback</code> goes back to the version before.</p>
          </div>
        )}

        {git.dirty && git.dirtyFiles.length > 0 && (
          <details className="svc-collapse warn">
            <summary>
              <span>
                Uncommitted files ({git.dirtyFiles.length}) — commit or stash before updating from remote
              </span>
            </summary>
            <ul className="svc-files">
              {git.dirtyFiles.map((f) => (
                <li key={f}>
                  <code data-own>{f}</code>
                </li>
              ))}
            </ul>
          </details>
        )}

        {git.incoming.length > 0 && (
          <details className="svc-collapse incoming" open={git.incoming.length <= 6}>
            <summary>
              <span>
                Incoming commits on <code data-own>{upstream}</code> ({git.incoming.length})
              </span>
            </summary>
            <ul className="svc-commits">
              {git.incoming.map((c) => (
                <li key={c.sha}>
                  <code data-own>{c.sha}</code>
                  <span data-own>{c.subject}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {git.isRepo && git.dirty && (
          <p className="svc-note warn">
            Update from remote is disabled because the working tree has{' '}
            {git.dirtyFiles.length
              ? `${git.dirtyFiles.length} uncommitted ${git.dirtyFiles.length === 1 ? 'file' : 'files'}`
              : 'local modifications'}
            . Clean or commit the tree first so fast-forward updates never overwrite local work.
          </p>
        )}

        <div className="svc-actions">
          {!installed && <>
          <button
            type="button"
            disabled={anyBusy || !git.isRepo || stoppedOffline}
            onClick={() => void handleCheck()}
          >
            <Icon name="search" size={14} />
            {busy === 'hub:check' ? 'Checking…' : 'Check for updates'}
          </button>

          <button
            type="button"
            className={git.behind > 0 && !git.dirty ? 'primary' : ''}
            disabled={anyBusy || !git.isRepo || git.dirty || stoppedOffline}
            title={
              git.dirty
                ? 'Disabled while the working tree has uncommitted changes'
                : !git.isRepo
                  ? 'Not a git checkout'
                  : `Fast-forward from ${upstream}, rebuild web bundle, and restart`
            }
            onClick={() => arm('hub:update')}
          >
            <Icon name="download" size={14} />
            {busy === 'hub:update' || status.updating
              ? 'Updating…'
              : git.behind > 0
                ? `Update from remote (${git.behind})`
                : 'Update from remote'}
          </button>

          </>}

          {(!status.active || stoppedOffline) && (
            <button
              type="button"
              className={!hubRunning ? 'primary' : ''}
              disabled={anyBusy}
              onClick={() => void handleHubStart()}
            >
              {busy === 'hub:start' ? 'Starting…' : 'Start'}
            </button>
          )}

          {hubRunning && (
            <>
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => arm('hub:restart')}
              >
                <Icon name="undo" size={14} />
                {busy === 'hub:restart' ? 'Restarting…' : 'Restart (Reset)'}
              </button>

              <button
                type="button"
                className="ghost svc-stop-trigger"
                disabled={anyBusy}
                onClick={() => arm('hub:stop')}
              >
                <Icon name="stop" size={14} />
                {busy === 'hub:stop' ? 'Stopping…' : 'Stop'}
              </button>
            </>
          )}
        </div>

        {confirm === 'hub:update' && (
          <div className="svc-confirm" role="region" aria-label="Confirm Miracle update">
            <div className="svc-confirm-copy">
              <b>Pull, rebuild &amp; restart Miracle?</b>
              <small>
                {git.branch && git.branch !== 'main' ? (
                  <>
                    Checked out on branch <code data-own>{git.branch}</code>. Pulls fast-forward from{' '}
                    <code data-own>{upstream}</code>, installs any changed packages, runs <code data-own>npm run build</code>, and
                    restarts <code data-own>{status.unit || 'miracle.service'}</code>.
                  </>
                ) : (
                  <>
                    Fast-forwards {git.behind > 0 ? `${git.behind} ${git.behind === 1 ? 'commit' : 'commits'} from ` : 'from '}
                    <code data-own>{upstream}</code>, rebuilds the web bundle, and restarts{' '}
                    <code data-own>{status.unit || 'miracle.service'}</code>.
                  </>
                )}
              </small>
            </div>
            <div className="svc-confirm-acts">
              <button type="button" className="primary" disabled={anyBusy} onClick={() => void handleHubUpdate()}>
                Pull, rebuild &amp; restart
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirm === 'hub:restart' && (
          <div className="svc-confirm" role="region" aria-label="Confirm Miracle restart">
            <div className="svc-confirm-copy">
              <b>Restart <code data-own>{status.unit || 'miracle.service'}</code>?</b>
              <small>
                Resets the hub process. Active streams pause for a couple of seconds while this page reconnects automatically.
              </small>
            </div>
            <div className="svc-confirm-acts">
              <button type="button" className="primary" disabled={anyBusy} onClick={() => void handleHubRestart()}>
                Confirm restart
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirm === 'hub:stop' && (
          <div className="svc-confirm danger" role="alert" aria-label="Confirm stopping Miracle">
            <div className="svc-confirm-copy">
              <b>
                Stops <code data-own>{status.unit || 'miracle.service'}</code> — this page will go offline until started on{' '}
                the hub's computer.
              </b>
            </div>
            <div className="svc-confirm-acts">
              <button type="button" className="svc-danger-btn" disabled={anyBusy} onClick={() => void handleHubStop()}>
                Stop Miracle
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {shownUpdate && !installed && (
          <div className={`svc-update-log ${shownUpdate.ok ? 'ok' : 'fail'}`}>
            <div className="svc-update-head">
              <Icon name={shownUpdate.ok ? 'check' : 'x'} size={14} />
              <span>
                <b>{shownUpdate.ok ? 'Last update' : 'Last update failed'}:</b> {shownUpdate.summary}
                {shownUpdate.from && shownUpdate.to && shownUpdate.from !== shownUpdate.to && (
                  <>
                    {' '}
                    (<code data-own>{shownUpdate.from}</code> → <code data-own>{shownUpdate.to}</code>)
                  </>
                )}
              </span>
              <time title={new Date(shownUpdate.at).toLocaleString()}>{since(shownUpdate.at)}</time>
            </div>
            {shownUpdate.steps.length > 0 && (
              <div className="svc-steps" aria-label="Update steps">
                {shownUpdate.steps.map((st, idx) => (
                  <span
                    key={`${st.step}-${idx}`}
                    className={`svc-step ${st.ok ? 'ok' : 'fail'}`}
                    title={st.detail || st.step}
                  >
                    <Icon name={st.ok ? 'check' : 'x'} size={11} />
                    <b data-own>{STEP_LABELS[st.step] ?? st.step}</b>
                    {st.detail && <small data-own>{st.detail}</small>}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {talentOn && <>
      {/* ── Plaque 2: Talent (talent.service) ───────────────────────────── */}
      <h2 className="rule">
        <span>Talent</span>
        <small data-own>{talent.unit || 'talent.service'}</small>
      </h2>
      <section className="plaque svc-plaque" aria-label="Talent service controls">
        <div className="svc-head">
          <div className="svc-badges">
            <span className={`tl-badge ${talentBadge.cls}`}>
              <i aria-hidden />
              {talentBadge.text}
            </span>
            <span className="tl-pill">
              <span data-own>{talent.unit || 'talent.service'}</span> ·{' '}
              <span data-own>{talent.subState || (talent.active ? 'running' : 'inactive')}</span>
            </span>
            <span className={`tl-pill ${talent.ok ? 'tl-vision' : ''}`}>
              {talent.up ? (talent.ok ? 'model health: ok' : 'API up · engine standby/idle') : 'API unreachable'}
            </span>
          </div>
        </div>

        <p className="dim svc-desc">
          Local model harness, Pathway Oracle, circuits and Doctor remedies.
        </p>

        {!talent.canControl && (
          <p className="svc-note">
            Systemd user unit <code data-own>{talent.unit || 'talent.service'}</code> cannot be controlled on this host.
          </p>
        )}

        <div className="svc-actions">
          <button
            type="button"
            className={!talent.active && talent.canControl ? 'primary' : ''}
            disabled={!talent.canControl || talent.active || anyBusy || stoppedOffline}
            title={talent.active ? 'Talent is already running' : 'Start talent.service'}
            onClick={() => void runCompanion('talent', 'start')}
          >
            {busy === 'talent:start' ? 'Starting…' : 'Start'}
          </button>

          <button
            type="button"
            disabled={!talent.canControl || anyBusy || stoppedOffline}
            onClick={() => arm('talent:restart')}
          >
            <Icon name="undo" size={14} />
            {busy === 'talent:restart' ? 'Restarting…' : 'Restart (Reset)'}
          </button>

          <button
            type="button"
            disabled={!talent.canControl || anyBusy || stoppedOffline}
            onClick={() => arm('talent:update')}
          >
            <Icon name="download" size={14} />
            {busy === 'talent:update' ? 'Updating…' : 'Update from remote'}
          </button>

          <button
            type="button"
            className="ghost svc-stop-trigger"
            disabled={!talent.canControl || !talent.active || anyBusy || stoppedOffline}
            title={!talent.active ? 'Talent is already stopped' : 'Stop talent.service'}
            onClick={() => arm('talent:stop')}
          >
            <Icon name="stop" size={14} />
            {busy === 'talent:stop' ? 'Stopping…' : 'Stop'}
          </button>
        </div>

        {confirm === 'talent:restart' && (
          <div className="svc-confirm" role="region" aria-label="Confirm Talent restart">
            <div className="svc-confirm-copy">
              <b>Restart <code data-own>{talent.unit || 'talent.service'}</code>?</b>
              <small>Resets the Talent daemon. Active local sessions and circuits will pause briefly while it restarts.</small>
            </div>
            <div className="svc-confirm-acts">
              <button
                type="button"
                className="primary"
                disabled={anyBusy}
                onClick={() => void runCompanion('talent', 'restart')}
              >
                Confirm restart
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirm === 'talent:update' && (
          <div className="svc-confirm" role="region" aria-label="Confirm Talent update">
            <div className="svc-confirm-copy">
              <b>Pull, rebuild &amp; restart Talent?</b>
              <small>
                Fetches and fast-forwards Talent from its remote repository, rebuilds if needed, and restarts{' '}
                <code data-own>{talent.unit || 'talent.service'}</code>.
              </small>
            </div>
            <div className="svc-confirm-acts">
              <button
                type="button"
                className="primary"
                disabled={anyBusy}
                onClick={() => void runCompanion('talent', 'update')}
              >
                Update Talent
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirm === 'talent:stop' && (
          <div className="svc-confirm danger" role="alert" aria-label="Confirm stopping Talent">
            <div className="svc-confirm-copy">
              <b>Stop <code data-own>{talent.unit || 'talent.service'}</code>?</b>
              <small>
                Local model routing, circuits, and engine controls will go offline until <code data-own>talent.service</code> is
                started again.
              </small>
            </div>
            <div className="svc-confirm-acts">
              <button
                type="button"
                className="svc-danger-btn"
                disabled={anyBusy}
                onClick={() => void runCompanion('talent', 'stop')}
              >
                Stop Talent
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {receipts.talent && (
          <p className="svc-receipt">
            <Icon name="check" size={13} />
            <span>{receipts.talent.summary}</span>
            <time>{since(receipts.talent.at)}</time>
          </p>
        )}
      </section>

      {/* ── Plaque 3: Local Engine (llama.cpp) ──────────────────────────── */}
      <h2 className="rule">
        <span>Local Engine</span>
        <small data-own>llama.cpp</small>
      </h2>
      <section className="plaque svc-plaque" aria-label="Local llama.cpp engine controls">
        <div className="svc-head">
          <div className="svc-badges">
            <span className={`tl-badge ${llamaBadgeCls}`}>
              <i aria-hidden />
              <span data-own>{llamaPhase}</span>
            </span>
            {llama.profile ? (
              <span className="tl-pill tl-tps">
                profile: <b data-own>{llama.profile}</b>
              </span>
            ) : (
              <span className="tl-pill tl-lease">no active profile</span>
            )}
          </div>
        </div>

        <p className="dim svc-desc">
          Local GGUF inference server routed through Talent’s allowlisted engine actions.
        </p>

        {(!talent.up || !llama.canControl) && (
          <p className="svc-note">
            {!talent.up
              ? 'Talent is offline — start talent.service above to start, stop or reset llama.cpp.'
              : 'Engine controls are unavailable because Talent did not advertise llama.cpp control.'}
          </p>
        )}

        <div className="svc-actions">
          <button
            type="button"
            className={!llama.up && talent.up && llama.canControl ? 'primary' : ''}
            disabled={llamaControlsDisabled || (llama.up && llamaPhase === 'ready')}
            title={
              !talent.up
                ? 'Talent is offline'
                : llama.up && llamaPhase === 'ready'
                  ? 'llama.cpp is already ready'
                  : 'Start llama.cpp via Talent'
            }
            onClick={() => void runCompanion('llama', 'start')}
          >
            {busy === 'llama:start' ? 'Starting…' : 'Start'}
          </button>

          <button
            type="button"
            disabled={llamaControlsDisabled}
            title={!talent.up ? 'Talent is offline' : 'Restart llama.cpp via Talent'}
            onClick={() => arm('llama:restart')}
          >
            <Icon name="undo" size={14} />
            {busy === 'llama:restart' ? 'Restarting…' : 'Restart (Reset)'}
          </button>

          <button
            type="button"
            className="ghost svc-stop-trigger"
            disabled={llamaControlsDisabled || (!llama.up && llamaPhase === 'stopped')}
            title={
              !talent.up
                ? 'Talent is offline'
                : !llama.up && llamaPhase === 'stopped'
                  ? 'llama.cpp is already stopped'
                  : 'Stop llama.cpp via Talent'
            }
            onClick={() => arm('llama:stop')}
          >
            <Icon name="stop" size={14} />
            {busy === 'llama:stop' ? 'Stopping…' : 'Stop'}
          </button>
        </div>

        {confirm === 'llama:restart' && (
          <div className="svc-confirm" role="region" aria-label="Confirm llama.cpp restart">
            <div className="svc-confirm-copy">
              <b>Restart <code data-own>llama.cpp</code>?</b>
              <small>
                Resets the local inference engine{llama.profile ? <> and reloads <code data-own>{llama.profile}</code></> : ''}.
              </small>
            </div>
            <div className="svc-confirm-acts">
              <button
                type="button"
                className="primary"
                disabled={anyBusy}
                onClick={() => void runCompanion('llama', 'restart')}
              >
                Confirm restart
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirm === 'llama:stop' && (
          <div className="svc-confirm danger" role="alert" aria-label="Confirm stopping llama.cpp">
            <div className="svc-confirm-copy">
              <b>Stop <code data-own>llama.cpp</code>?</b>
              <small>Unloads model weights from GPU VRAM until started again or woken by Talent.</small>
            </div>
            <div className="svc-confirm-acts">
              <button
                type="button"
                className="svc-danger-btn"
                disabled={anyBusy}
                onClick={() => void runCompanion('llama', 'stop')}
              >
                Stop engine
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {receipts.llama && (
          <p className="svc-receipt">
            <Icon name="check" size={13} />
            <span>{receipts.llama.summary}</span>
            <time>{since(receipts.llama.at)}</time>
          </p>
        )}
      </section>
      </>}
    </div>
  )
}
