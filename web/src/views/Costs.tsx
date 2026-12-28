// What the work cost: tokens, minutes and cloud dollars by day, by worker and by errand, for one project or the whole hub;
// and what the cloud models alone have cost against the daily limit.
import { useEffect, useState } from 'react'
import { api, type CloudSpend, type CostReport } from '../api'
import { linkProps } from '../router'
import { errText, useHub } from '../store'

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))
export const usd = (n: number) => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`)
const mins = (n: number) => (n >= 90 ? `${(n / 60).toFixed(1)} h` : `${Math.round(n)} min`)
const dayWord = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })

function Days({ days, set }: { days: number; set: (n: number) => void }) {
  return <span className="cost-days" role="group" aria-label="How far back">{[7, 30, 90].map((n) => <button key={n} className={`chip ${days === n ? 'on' : ''}`} aria-pressed={days === n} onClick={() => set(n)}>{`${n} days`}</button>)}</span>
}

export function Costs({ project }: { project?: string }) {
  const tick = useHub((s) => s.tick.errand ?? 0)
  const projects = useHub((s) => s.projects)
  const [days, setDays] = useState(30)
  const [r, setR] = useState<CostReport | null>(null)
  const [fail, setFail] = useState('')
  useEffect(() => { let live = true; api.costs(project, days).then((x) => { if (live) { setR(x); setFail('') } }).catch((e) => live && setFail(errText(e))); return () => { live = false } }, [project, days, tick])
  if (fail) return <p className="dim pad">{fail}</p>
  if (!r) return null
  const priced = r.pricing === 'known'
  const top = Math.max(1, ...r.byDay.map((d) => d.tokens))
  const cloud = r.total.tokens - r.local.tokens
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? id
  return (
    <div className="costs">
      <header className="cost-head"><p>{`Since ${new Date(r.since).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`}</p><Days days={days} set={setDays} /></header>
      <dl className="cost-facts plaque">
        <div><dt>Cloud</dt><dd>{priced ? usd(r.total.cloudUsd) : 'not priced'}</dd><small>{cloud > 0 ? `${k(cloud)} tokens sent out` : 'nothing left the machine'}</small></div>
        <div><dt>Local</dt><dd>{k(r.local.tokens)}</dd><small>{`tokens in ${r.local.calls} ${r.local.calls === 1 ? 'call' : 'calls'}, free`}</small></div>
        <div><dt>Worked</dt><dd>{mins(r.total.minutes)}</dd><small>{`across ${r.byErrand.length} ${r.byErrand.length === 1 ? 'errand' : 'errands'}`}</small></div>
        <div><dt>Model calls</dt><dd>{k(r.total.calls)}</dd><small>{`${k(r.total.tokensIn)} in, ${k(r.total.tokensOut)} out`}</small></div>
      </dl>
      {!priced && <p className="dim cost-note">No price is set for the cloud models, so dollars are not shown. Calls, tokens and minutes are counted all the same. Prices are under Settings, Models.</p>}
      {!r.total.calls && !r.byErrand.length ? <p className="dim pad">Nothing was spent in this time.</p> : <>
        {r.byDay.length > 1 && (
          <section><h4>By day</h4>
            <ol className="cost-bars" aria-label="Tokens by day">{r.byDay.map((d) => <li key={d.day} title={`${dayWord(d.day)}: ${k(d.tokens)} tokens, ${mins(d.minutes)}${priced ? `, ${usd(d.cloudUsd)}` : ''}`}><i style={{ ['--f' as any]: d.tokens / top }} /><span>{new Date(d.day + 'T12:00:00').getDate()}</span></li>)}</ol>
          </section>
        )}
        {r.byProject && r.byProject.length > 0 && (
          <section><h4>By project</h4>
            <table className="cost-table"><thead><tr><th>Project</th><th>Tokens</th><th>Time</th>{priced && <th>Cloud</th>}</tr></thead>
              <tbody>{r.byProject.map((p) => <tr key={p.project}><td><a {...linkProps(`/labors/${p.project}/costs`)} data-own>{name(p.project)}</a></td><td>{k(p.tokens)}</td><td>{mins(p.minutes)}</td>{priced && <td>{usd(p.cloudUsd)}</td>}</tr>)}</tbody></table>
          </section>
        )}
        {r.byWorker.length > 0 && (
          <section><h4>By worker</h4>
            <table className="cost-table"><thead><tr><th>Worker</th><th>Errands</th><th>Tokens</th><th>Time</th>{priced && <th>Cloud</th>}</tr></thead>
              <tbody>{r.byWorker.map((w) => <tr key={w.worker}><td><span data-own>{w.worker}</span> <em>{w.where === 'local' ? 'on this machine' : 'cloud'}</em></td><td>{w.errands}</td><td>{k(w.tokens)}</td><td>{mins(w.minutes)}</td>{priced && <td>{w.where === 'local' ? 'free' : usd(w.cloudUsd)}</td>}</tr>)}</tbody></table>
          </section>
        )}
        {r.byErrand.length > 0 && (
          <section><h4>By errand</h4>
            <table className="cost-table"><thead><tr><th>Errand</th><th className="txt">Worker</th><th>Tokens</th><th>Time</th>{priced && <th>Cloud</th>}</tr></thead>
              <tbody>{r.byErrand.slice(0, 40).map((e) => {
                const over = !!e.budget?.tokens && e.tokens > e.budget.tokens
                return <tr key={e.errand}><td><a {...linkProps('/errands/' + e.errand)} data-own>{e.title}</a></td><td className="txt" data-own>{e.worker}</td><td className={over ? 'over' : ''} title={e.budget?.tokens ? `Its budget was ${k(e.budget.tokens)}` : undefined}>{k(e.tokens)}{e.budget?.tokens ? <small>{` of ${k(e.budget.tokens)}`}</small> : null}</td><td>{mins(e.minutes)}</td>{priced && <td>{e.cloudUsd ? usd(e.cloudUsd) : ''}</td>}</tr>
              })}</tbody></table>
            {r.byErrand.length > 40 && <p className="dim">{`and ${r.byErrand.length - 40} smaller ones`}</p>}
          </section>
        )}
      </>}
    </div>
  )
}

/** The cloud models alone: today against the daily limit, and each day by model. */
export function Spend() {
  const tick = useHub((s) => (s.tick.choir ?? 0) + (s.tick.seraph ?? 0))
  const [days, setDays] = useState(7)
  const [s, setS] = useState<CloudSpend | null>(null)
  useEffect(() => { let live = true; api.cloudSpend(days).then((x) => live && setS(x)).catch(() => live && setS(null)); return () => { live = false } }, [days, Math.floor(tick / 20)])
  if (!s) return null
  const f = s.limitUsd > 0 ? Math.min(1, s.todayUsd / s.limitUsd) : 0
  const byDay = [...new Set(s.totals.map((t) => t.day))].sort().reverse()
  return (
    <>
      <div className={`plaque spend ${s.fuseBlown ? 'blown' : ''}`}>
      <header><div><b>{`${usd(s.todayUsd)} today`}</b><small>{s.limitUsd > 0 ? ` of a ${usd(s.limitUsd)} daily limit` : ' with no daily limit'}</small></div>{s.fuseBlown && <em className="spend-fuse" role="status">The limit is reached. Cloud models are off until tomorrow.</em>}<Days days={days} set={setDays} /></header>
      {s.limitUsd > 0 && <div className="spend-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f * 100)} aria-label="Today's cloud spend against the limit"><i style={{ ['--f' as any]: f }} className={f > 0.85 ? 'hot' : ''} /></div>}
      {s.fuseBlown && <p className="dim">Everything carries on with the local model. To go on with cloud models today, raise the daily limit below.</p>}
      {byDay.length ? (
        <table className="cost-table"><thead><tr><th>Day</th><th className="txt">Model</th><th>Calls</th><th>Tokens</th><th>Cost</th></tr></thead>
          <tbody>{byDay.flatMap((d) => s.totals.filter((t) => t.day === d).map((t, i) => <tr key={d + t.provider + t.model}><td>{i === 0 ? dayWord(d) : ''}</td><td className="txt"><span data-own>{t.model}</span> <em data-own>{t.provider}</em></td><td>{t.calls}</td><td>{`${k(t.tokensIn)} in, ${k(t.tokensOut)} out`}</td><td>{usd(t.costUsd)}</td></tr>))}</tbody>
          <tfoot><tr><td colSpan={4}>{`In ${s.days} days`}</td><td>{usd(s.totalUsd)}</td></tr></tfoot></table>
      ) : <p className="dim">{`No cloud model has been called in the last ${s.days} days.`}</p>}
      </div>
    </>
  )
}
