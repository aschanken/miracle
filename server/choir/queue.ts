// Priority lane queue for Seraph: strict priority you > errands > vigil, FIFO within lane.
// Never preempts a running call.
import type { Lane } from '../../shared/types.ts'

const LANES: Lane[] = ['you', 'errands', 'vigil']

interface QueuedTask<T> {
  lane: Lane
  label: string
  fn: () => Promise<T>
  resolve: (v: T) => void
  reject: (err: unknown) => void
}

export interface ActiveCall {
  lane: Lane
  label: string
  startedAt: string
}

export class LaneQueue {
  private queues: Record<Lane, QueuedTask<any>[]> = { you: [], errands: [], vigil: [] }
  private active: ActiveCall[] = []
  private slots: number

  constructor(slots = 1) {
    this.slots = Math.max(1, Math.floor(slots) || 1)
  }

  enqueue<T>(lane: Lane, label: string, fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queues[lane].push({ lane, label, fn, resolve, reject })
      this.pump()
    })
  }

  counts(): Record<Lane, number> {
    return {
      you: this.queues.you.length,
      errands: this.queues.errands.length,
      vigil: this.queues.vigil.length,
    }
  }

  current(): ActiveCall | undefined {
    return this.active[0]
  }

  private nextTask(): QueuedTask<any> | undefined {
    for (const lane of LANES) {
      const q = this.queues[lane]
      if (q.length > 0) return q.shift()
    }
    return undefined
  }

  private pump(): void {
    while (this.active.length < this.slots) {
      const task = this.nextTask()
      if (!task) break
      const call: ActiveCall = { lane: task.lane, label: task.label, startedAt: new Date().toISOString() }
      this.active.push(call)
      void Promise.resolve()
        .then(() => task.fn())
        .then(
          (val) => { this.finish(call); task.resolve(val) },
          (err) => { this.finish(call); task.reject(err) },
        )
    }
  }

  private finish(call: ActiveCall): void {
    const idx = this.active.indexOf(call)
    if (idx >= 0) this.active.splice(idx, 1)
    this.pump()
  }
}
