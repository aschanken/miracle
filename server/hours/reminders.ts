// Reminders: a push to each person who can see an entry, once per occurrence and offset, even across a restart.
// The Trumpet is looked up when a reminder is due; without it (or without a way to push to one person) nothing is sent
// and nothing is marked, so a reminder still due when the Trumpet arrives is not lost.
import { dayOf } from '../../shared/hours.ts'
import type { Core } from '../core/core.ts'
import { dayStart, rangeOf } from './repeat.ts'
import { type Store, VIA, whenText } from './store.ts'

export const MIGRATION = `CREATE TABLE hours_reminded (key TEXT PRIMARY KEY, at TEXT NOT NULL);`

/** A reminder late by at most this much (the hub was asleep) still goes out; later than that it is let go. */
const GRACE_MS = 15 * 60_000

export interface Push { title: string; body: string; url: string; tag: string }
type Notify = (username: string, payload: Push) => unknown

export function makeReminders(core: Core, store: Store) {
  const claim = core.db.prepare('INSERT OR IGNORE INTO hours_reminded (key, at) VALUES (?, ?)')

  /** Send every reminder due at `nowMs`. Returns how many pushes were asked of the Trumpet. */
  async function check(nowMs = Date.now()): Promise<number> {
    const notify: Notify | undefined = typeof core.services.trumpet?.notify === 'function' ? core.services.trumpet.notify.bind(core.services.trumpet) : undefined
    if (!notify) return 0
    let sent = 0
    for (const { row, f, audience } of store.remindable()) {
      const reach = Math.max(...f.remind) * 60_000
      const range = rangeOf(dayOf(Math.floor((nowMs - GRACE_MS) / 86_400_000) - 1), dayOf(Math.floor((nowMs + reach) / 86_400_000) + 2))
      for (const o of store.occurrencesOf(row, f, range)) {
        const startMs = o.f.allDay ? dayStart(o.f.start, o.f.tz) : Date.parse(o.f.start)
        for (const minutes of o.f.remind) {
          const due = startMs - minutes * 60_000
          if (due > nowMs || nowMs - due > GRACE_MS) continue
          if (!Number(claim.run(`${o.id}|${minutes}`, new Date(nowMs).toISOString()).changes)) continue
          const body = `${o.f.title} ${minutes ? whenText(o.f.start, o.f.allDay, o.f.tz) : 'is starting now'}${o.f.location ? ` · ${o.f.location}` : ''}`
          for (const who of audience) {
            // Someone who switched the calendar off is not rung for it.
            const prefs = store.prefs(who)
            if (prefs.get(row.calendar)?.visible === false || prefs.get(VIA + row.cal_owner)?.visible === false) continue
            try { await notify(who, { title: 'Coming up', body, url: `/hours?entry=${encodeURIComponent(o.id)}`, tag: `hours:${o.id}:${minutes}` }); sent++ } catch (e) { console.error('[hours] reminder push failed', (e as Error).message) }
          }
        }
      }
    }
    core.db.prepare('DELETE FROM hours_reminded WHERE at < ?').run(new Date(nowMs - 90 * 86_400_000).toISOString())
    return sent
  }

  let timer: ReturnType<typeof setInterval> | undefined
  function start(everyMs = 30_000) {
    timer ??= setInterval(() => { check().catch((e) => console.error('[hours] reminders failed', e)) }, everyMs)
    timer.unref?.()
  }
  const stop = () => { if (timer) clearInterval(timer); timer = undefined }
  return { check, start, stop }
}
