// Host watchtowers (group 'host'): CPU, memory, disk free on dataDir, GPU, Tailscale, uptime.
// Cached for 5 seconds so repeated /api/watchtowers or /api/altar hits stay cheap.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs'
import { cpus, freemem, loadavg, totalmem, uptime } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Watchtower } from '../../shared/types.ts'

const execFileAsync = promisify(execFile)
const CACHE_TTL_MS = 5000
const GIB = 1024 ** 3

export function formatGb(bytes: number): string {
  const gb = bytes / GIB
  return gb >= 100 ? `${Math.round(gb)}` : gb.toFixed(1)
}

export function formatUptime(seconds: number): string {
  const totalMin = Math.max(0, Math.floor(seconds / 60))
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

function readCpuTile(): Watchtower {
  const [load1, load5, load15] = loadavg()
  const cores = Math.max(1, cpus().length)
  const pct = Math.round((load1 / cores) * 100)
  return {
    id: 'host.cpu',
    label: 'CPU',
    group: 'host',
    status: pct >= 95 ? 'down' : pct >= 80 ? 'warn' : 'ok',
    value: `${pct}%`,
    detail: `load ${load1.toFixed(2)}, ${load5.toFixed(2)}, ${load15.toFixed(2)} (${cores} cores)`,
  }
}

function readMemoryTile(): Watchtower {
  let total = totalmem()
  let avail = freemem()
  // On Linux, MemAvailable reflects reclaimable page cache rather than raw MemFree.
  try {
    const raw = readFileSync('/proc/meminfo', 'utf8')
    const mt = /^MemTotal:\s+(\d+)\s+kB/m.exec(raw)
    const ma = /^MemAvailable:\s+(\d+)\s+kB/m.exec(raw)
    if (mt && ma) {
      total = Number(mt[1]) * 1024
      avail = Number(ma[1]) * 1024
    }
  } catch { /* non-Linux fallback */ }
  const used = Math.max(0, total - avail)
  const ratio = total > 0 ? used / total : 0
  return {
    id: 'host.memory',
    label: 'Memory',
    group: 'host',
    status: ratio >= 0.95 ? 'down' : ratio >= 0.85 ? 'warn' : 'ok',
    value: `${formatGb(used)} / ${formatGb(total)} GB`,
    detail: `${Math.round(ratio * 100)}% used`,
  }
}

function readDiskTile(dataDir: string): Watchtower {
  try {
    const s = statfsSync(dataDir)
    const total = s.blocks * s.bsize
    const free = s.bavail * s.bsize
    const used = Math.max(0, total - free)
    const freeRatio = total > 0 ? free / total : 1
    return {
      id: 'host.disk',
      label: 'Disk',
      group: 'host',
      status: freeRatio <= 0.05 ? 'down' : freeRatio <= 0.15 ? 'warn' : 'ok',
      value: `${formatGb(free)} GB free`,
      detail: `${formatGb(used)} / ${formatGb(total)} GB (${Math.round((1 - freeRatio) * 100)}% used)`,
    }
  } catch (e: any) {
    return {
      id: 'host.disk',
      label: 'Disk',
      group: 'host',
      status: 'unknown',
      value: 'n/a',
      detail: e?.message ?? 'statfs failed',
    }
  }
}

/** Parse CSV output from `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(csv: string): Watchtower[] {
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const out: Watchtower[] = []
  lines.forEach((line, i) => {
    const parts = line.split(',').map((s) => s.trim())
    if (parts.length < 5) return
    const [name, utilStr, usedStr, totalStr, tempStr] = parts
    const util = Number(utilStr)
    const usedMib = Number(usedStr)
    const totalMib = Number(totalStr)
    const temp = Number(tempStr)
    const usedGb = Number.isFinite(usedMib) ? (usedMib / 1024).toFixed(1) : '?'
    const totalGb = Number.isFinite(totalMib) ? (totalMib / 1024).toFixed(totalMib >= 10240 ? 0 : 1) : '?'
    const status: Watchtower['status'] =
      Number.isFinite(temp) && temp >= 90 ? 'warn' : 'ok'
    out.push({
      id: lines.length === 1 ? 'host.gpu' : `host.gpu.${i}`,
      label: lines.length === 1 ? 'GPU' : `GPU ${i}`,
      group: 'host',
      status,
      value: `${usedGb} / ${totalGb} GB`,
      detail: `${name} · ${Number.isFinite(util) ? `${Math.round(util)}%` : '?%'} · ${Number.isFinite(temp) ? `${Math.round(temp)}°C` : '?°C'}`,
    })
  })
  return out
}

function readAmdGpuTiles(): Watchtower[] {
  const drmDir = '/sys/class/drm'
  if (!existsSync(drmDir)) return []
  const out: Watchtower[] = []
  try {
    const cards = readdirSync(drmDir).filter((d) => /^card\d+$/.test(d)).sort()
    for (const card of cards) {
      const dev = join(drmDir, card, 'device')
      const totalPath = join(dev, 'mem_info_vram_total')
      const usedPath = join(dev, 'mem_info_vram_used')
      if (!existsSync(totalPath) || !existsSync(usedPath)) continue
      const total = Number(readFileSync(totalPath, 'utf8').trim())
      const used = Number(readFileSync(usedPath, 'utf8').trim())
      if (!Number.isFinite(total) || total <= 0) continue
      let util: number | undefined
      try {
        util = Number(readFileSync(join(dev, 'gpu_busy_percent'), 'utf8').trim())
      } catch { /* optional */ }
      let tempC: number | undefined
      try {
        const hwmons = readdirSync(join(dev, 'hwmon'))
        for (const h of hwmons) {
          const tp = join(dev, 'hwmon', h, 'temp1_input')
          if (existsSync(tp)) {
            tempC = Math.round(Number(readFileSync(tp, 'utf8').trim()) / 1000)
            break
          }
        }
      } catch { /* optional */ }
      const detailParts = [
        'AMD GPU',
        util !== undefined && Number.isFinite(util) ? `${util}%` : '',
        tempC !== undefined && Number.isFinite(tempC) ? `${tempC}°C` : '',
      ].filter(Boolean)
      out.push({
        id: out.length === 0 ? 'host.gpu' : `host.gpu.${out.length}`,
        label: out.length === 0 ? 'GPU' : `GPU ${out.length}`,
        group: 'host',
        status: tempC !== undefined && tempC >= 95 ? 'warn' : 'ok',
        value: `${formatGb(used)} / ${formatGb(total)} GB`,
        detail: detailParts.join(' · '),
      })
    }
  } catch { /* ignore sysfs read errors */ }
  return out
}

async function readGpuTiles(): Promise<Watchtower[]> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 1500 },
    )
    const parsed = parseNvidiaSmi(stdout)
    if (parsed.length > 0) return parsed
  } catch { /* nvidia-smi absent or failed; try Linux AMD sysfs */ }
  return readAmdGpuTiles()
}

export function parseTailscaleStatus(raw: string): Watchtower {
  const data = JSON.parse(raw)
  const state = String(data.BackendState ?? 'unknown')
  const online = state === 'Running' && data.Self?.Online !== false
  const tailnet =
    data.CurrentTailnet?.Name ??
    data.MagicDNSSuffix ??
    (typeof data.Self?.DNSName === 'string' ? data.Self.DNSName.replace(/\.$/, '') : undefined)
  return {
    id: 'host.tailscale',
    label: 'Tailscale',
    group: 'host',
    status: online ? 'ok' : 'down',
    value: online ? 'online' : state.toLowerCase(),
    detail: tailnet || undefined,
  }
}

async function readTailscaleTile(): Promise<Watchtower> {
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2000 })
    return parseTailscaleStatus(stdout)
  } catch (e: any) {
    const missing = e?.code === 'ENOENT'
    return {
      id: 'host.tailscale',
      label: 'Tailscale',
      group: 'host',
      status: missing ? 'unknown' : 'down',
      value: missing ? 'not installed' : 'offline',
      detail: missing ? undefined : String(e?.message ?? 'tailscale status failed').slice(0, 120),
    }
  }
}

function readUptimeTile(): Watchtower {
  const secs = uptime()
  return {
    id: 'host.uptime',
    label: 'Uptime',
    group: 'host',
    status: 'ok',
    value: formatUptime(secs),
  }
}

export function createHostWatcher(dataDir: string, ttlMs = CACHE_TTL_MS): () => Promise<Watchtower[]> {
  let cached: { at: number; tiles: Watchtower[] } | null = null
  let inflight: Promise<Watchtower[]> | null = null

  return async () => {
    const now = Date.now()
    if (cached && now - cached.at < ttlMs) return cached.tiles
    if (inflight) return inflight
    inflight = (async () => {
      const [gpuTiles, tsTile] = await Promise.all([readGpuTiles(), readTailscaleTile()])
      const tiles: Watchtower[] = [
        readCpuTile(),
        readMemoryTile(),
        readDiskTile(dataDir),
        ...gpuTiles,
        tsTile,
        readUptimeTile(),
      ]
      cached = { at: Date.now(), tiles }
      return tiles
    })().finally(() => { inflight = null })
    return inflight
  }
}
