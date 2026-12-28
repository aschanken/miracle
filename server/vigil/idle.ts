// When is the machine quiet enough for the Vigil to work? Facts only, read cheaply: no model is asked.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Core } from '../core/core.ts'
import { blockedReasonMessage } from '../choir/providers.ts'
import { modelForLane, vigilLocalOnly } from '../choir/routing.ts'
import type { ModelPlace } from '../../shared/types.ts'

/** Workers that keep the local engine busy while they run. */
const ON_THE_ENGINE = new Set(['hermes', 'pi'])

export interface Gpu { busy?: number; tempC?: number }

/** How busy and how hot the busiest GPU is. Fields stay undefined when the machine cannot say, and then never hold the Vigil back. */
export async function readGpu(): Promise<Gpu> {
  // Under test there is no card to read: a deploy must not fail because the real GPU happens to be busy.
  if (process.env.NODE_TEST_CONTEXT) return {}
  if (process.platform === 'linux') {
    // AMD and Intel expose both in sysfs; reading them costs nothing.
    try {
      const drm = '/sys/class/drm'
      let busy: number | undefined, tempC: number | undefined
      for (const card of readdirSync(drm).filter((d) => /^card\d+$/.test(d))) {
        const dev = join(drm, card, 'device')
        if (!existsSync(join(dev, 'gpu_busy_percent'))) continue
        const b = Number(readFileSync(join(dev, 'gpu_busy_percent'), 'utf8').trim())
        if (Number.isFinite(b)) busy = Math.max(busy ?? 0, b)
        try {
          for (const h of readdirSync(join(dev, 'hwmon'))) {
            const t = Math.round(Number(readFileSync(join(dev, 'hwmon', h, 'temp1_input'), 'utf8').trim()) / 1000)
            if (Number.isFinite(t)) { tempC = Math.max(tempC ?? 0, t); break }
          }
        } catch { /* no temperature sensor */ }
      }
      if (busy !== undefined) return { busy, tempC }
    } catch { /* fall through to nvidia-smi */ }
  }
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 3000, windowsHide: true }, (err, out) => {
      if (err) return resolve({})
      const rows = String(out).trim().split('\n').map((l) => l.split(',').map((x) => Number(x.trim()))).filter((r) => Number.isFinite(r[0]))
      if (!rows.length) return resolve({})
      const temps = rows.map((r) => r[1]).filter((n) => Number.isFinite(n))
      resolve({ busy: Math.max(...rows.map((r) => r[0])), tempC: temps.length ? Math.max(...temps) : undefined })
    })
  })
}

/** The Vigil's own calls heat the GPU too; load seen right after one of them is its own, not someone else's. */
let ownCallAt = 0
export const markOwnCall = () => { ownCallAt = Date.now() }

/**
 * Minutes since a person last did something: moved or typed in the web app (it tells the hub at most once a
 * minute), or changed anything on the Scroll. A tab left open and polling does not count as a person.
 */
export function minutesSincePerson(core: Core): number {
  let last = 0
  try {
    const r: any = core.db.prepare("SELECT value FROM vigil_state WHERE key = 'lastPerson'").get()
    if (r?.value) last = Date.parse(r.value)
  } catch { /* table not made yet */ }
  for (const e of core.scroll.query({ limit: 60 })) {
    if (e.actor?.kind === 'you') { last = Math.max(last, Date.parse(e.ts)); break }
  }
  return last ? (Date.now() - last) / 60_000 : Number.POSITIVE_INFINITY
}

export const inHours = (from: number, to: number, hour = new Date().getHours()): boolean =>
  from === to ? true : from < to ? hour >= from && hour < to : hour >= from || hour < to

export interface Quiet { ok: boolean; waitingOn: string[]; gpu?: number; tempC?: number; quietMinutes: number; model?: string; place?: ModelPlace }

/** Everything that must hold before an office starts, and again before each call to the model. */
export async function quiet(core: Core, needsModel: boolean): Promise<Quiet> {
  const s = core.settings
  const waitingOn: string[] = []
  const quietMinutes = minutesSincePerson(core)
  const want = s.get<number>('vigil.quietMinutes')
  if (quietMinutes < want) waitingOn.push(`You were here ${Math.max(0, Math.round(quietMinutes))} min ago; it waits for ${want} quiet minutes.`)
  const from = s.get<number>('vigil.fromHour'), to = s.get<number>('vigil.toHour')
  if (!inHours(from, to)) waitingOn.push(`It only works between ${from}:00 and ${to}:00.`)
  let gpu: number | undefined, tempC: number | undefined
  let model: string | undefined, place: ModelPlace | undefined
  if (needsModel) {
    model = modelForLane(core, 'vigil', 'small')
    place = core.choir.place?.(model) ?? { where: 'local' }
    const onlyLocal = vigilLocalOnly(core)
    const elsewhere = place.where === 'cloud'
    if (elsewhere && onlyLocal) {
      waitingOn.push(`Its model, ${model}, is being served from the cloud right now${place.label ? ` (${place.label})` : ''}. It waits until it runs on this machine again.`)
    } else if (!elsewhere && model.startsWith('seraph/') && place.where === 'unknown') {
      waitingOn.push(`Seraph will not say where ${model} is served, so it waits. Miracle's token needs the engine-read scope.`)
    }
  }
  // Served from the cloud, with a person's leave: the engine, the GPU and local errands do not matter.
  if (needsModel && !(place?.where === 'cloud' && !vigilLocalOnly(core))) {
    const state = core.choir.state()
    const blocked = state.localStatus?.blocked
    const allowMock = process.env.SERAPH_PROVIDER === 'mock' && state.provider === 'mock' && !blocked
    if (blocked) {
      waitingOn.push(blockedReasonMessage(blocked))
    } else if (!allowMock && (state.localReachable === false || !state.reachable || state.provider === 'none' || state.provider === 'mock')) {
      waitingOn.push('No local model is answering.')
    }
    if (state.queue.you + state.queue.errands > 0 || (state.current && state.current.lane !== 'vigil')) waitingOn.push('The model is busy with you or an errand.')
    const g = await readGpu()
    gpu = g.busy; tempC = g.tempC
    const cap = s.get<number>('vigil.gpuBusyPercent')
    const own = state.current?.lane === 'vigil' || Date.now() - ownCallAt < 20_000
    if (gpu !== undefined && gpu > cap && !own) waitingOn.push(`The GPU is ${Math.round(gpu)}% busy with something else.`)
    const hot = s.get<number>('vigil.gpuMaxTemp')
    if (tempC !== undefined && tempC >= hot) waitingOn.push(`The GPU is at ${tempC} °C; it waits for it to cool below ${hot}.`)
    try {
      const working = (core.services.ophanim?.list?.({ state: 'working' }) ?? []) as { worker: string }[]
      if (working.some((e) => ON_THE_ENGINE.has(e.worker))) waitingOn.push('A local errand is using the model.')
    } catch { /* the runner is optional */ }
  } else if (needsModel) {
    const state = core.choir.state()
    if (state.queue.you + state.queue.errands > 0 || (state.current && state.current.lane !== 'vigil')) waitingOn.push('The model is busy with you or an errand.')
  }
  if (needsModel && place?.where === 'dark' && !waitingOn.length) waitingOn.push(`No model source can serve ${model} right now.`)
  return { ok: waitingOn.length === 0, waitingOn, gpu, tempC, quietMinutes: Number.isFinite(quietMinutes) ? Math.round(quietMinutes) : 100_000, model, place }
}
