// Per-errand port block allocator: 10 ports per live errand, skipping blocks bound on 127.0.0.1.
import { createServer } from 'node:net'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { getPortBase, getPortSpan } from './settings.ts'

export const PORT_BLOCK_SIZE = 10

export interface ErrandPorts {
  first: number
  last: number
}

/** Ranges currently being probed concurrently in this process so parallel creates never collide. */
const inFlightRanges = new Set<ErrandPorts>()

export function rangesOverlap(a: ErrandPorts, b: ErrandPorts): boolean {
  return a.first <= b.last && b.first <= a.last
}

/** Probe whether `port` can be bound exclusively on 127.0.0.1 right now. */
export function isPortFreeOnLoopback(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    let settled = false
    const finish = (free: boolean) => {
      if (settled) return
      settled = true
      resolve(free)
    }

    server.once('error', () => {
      try { server.close() } catch { /* ignore */ }
      finish(false)
    })

    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close(() => finish(true))
    })
  })
}

/**
 * Allocate a unique 10-port block from `[ophanim.portBase, ophanim.portBase + ophanim.portSpan)`
 * not held by any live errand and whose first port is free on 127.0.0.1.
 */
export async function allocatePortBlock(
  core: Core,
  liveRanges: ErrandPorts[],
): Promise<ErrandPorts> {
  const base = getPortBase(core)
  const span = getPortSpan(core)
  const limit = Math.min(65_535, base + span - 1)

  for (let first = base; first + PORT_BLOCK_SIZE - 1 <= limit; first += PORT_BLOCK_SIZE) {
    const candidate: ErrandPorts = { first, last: first + PORT_BLOCK_SIZE - 1 }
    if (liveRanges.some((r) => rangesOverlap(r, candidate))) continue
    let reserved = false
    for (const r of inFlightRanges) {
      if (rangesOverlap(r, candidate)) { reserved = true; break }
    }
    if (reserved) continue

    inFlightRanges.add(candidate)
    try {
      const free = await isPortFreeOnLoopback(first)
      if (free) {
        return candidate
      }
    } finally {
      inFlightRanges.delete(candidate)
    }
  }

  throw new ToolError(
    `No free ${PORT_BLOCK_SIZE}-port block available in ${base}-${limit}. Stop finished errands or widen ophanim.portSpan.`,
    503,
  )
}

/** Reserve a port range while the caller writes it to SQLite, then release the in-flight lock. */
export async function withPortAllocation<T>(
  core: Core,
  liveRanges: ErrandPorts[],
  commit: (ports: ErrandPorts) => T | Promise<T>,
): Promise<T> {
  const base = getPortBase(core)
  const span = getPortSpan(core)
  const limit = Math.min(65_535, base + span - 1)

  for (let first = base; first + PORT_BLOCK_SIZE - 1 <= limit; first += PORT_BLOCK_SIZE) {
    const candidate: ErrandPorts = { first, last: first + PORT_BLOCK_SIZE - 1 }
    if (liveRanges.some((r) => rangesOverlap(r, candidate))) continue
    let reserved = false
    for (const r of inFlightRanges) {
      if (rangesOverlap(r, candidate)) { reserved = true; break }
    }
    if (reserved) continue

    inFlightRanges.add(candidate)
    try {
      const free = await isPortFreeOnLoopback(first)
      if (!free) continue
      return await commit(candidate)
    } finally {
      inFlightRanges.delete(candidate)
    }
  }

  throw new ToolError(
    `No free ${PORT_BLOCK_SIZE}-port block available in ${base}-${limit}. Stop finished errands or widen ophanim.portSpan.`,
    503,
  )
}

export function portEnv(ports: ErrandPorts): { PORT: string; MIRACLE_PORTS: string } {
  return {
    PORT: String(ports.first),
    MIRACLE_PORTS: `${ports.first}-${ports.last}`,
  }
}

/** One-line preamble informing the worker of its assigned port block (no backticks or dotted tokens). */
export function formatPortPreamble(ports: ErrandPorts): string {
  return `Assigned ports: PORT=${ports.first}, MIRACLE_PORTS=${ports.first}-${ports.last} (use only ports in this block for dev servers).`
}
