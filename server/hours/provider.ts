// What the Hours module asks of a source of calendars that Miracle does not keep itself.
// `google.ts` (Google Calendar) and `feed.ts` (a subscribed iCalendar link) each export one of these.
// The module (`index.ts`) owns /api/hours, sharing, per-person colour and visibility, and the Scroll lines;
// a provider owns its own tables, its own routes under /api/hours/<id>/…, and talking to the outside.
import type { Actor, HoursCalendar, HoursEntry, HoursEntryInput } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'

export interface HoursProvider {
  /** also the first letter rule: Google ids start 'g.', feed ids start 'f.' */
  id: 'google' | 'feed'
  /** run migrations, define settings, mount own routes. Called once from the module's register(). */
  register(core: Core): void
  /** does this calendar or entry id belong to this provider? (prefix check; no I/O) */
  owns(id: string): boolean
  /** this person's calendars, from the local cache; never waits on the network. `visible` true and `color` the source's own: the module overlays the person's choices. */
  calendars(username: string): HoursCalendar[]
  /** this person's entries that touch [from, to) (ISO instants), repeating ones expanded, from the local cache; never waits on the network */
  entries(username: string, from: string, to: string): HoursEntry[]
  /** read the outside again when the cache is older than `maxAgeMs` (default 60 s; 0 forces). Resolves true when anything changed. Never throws: a failure is kept on the account or calendar as `error`. */
  refresh(username: string, maxAgeMs?: number): Promise<boolean>
  /** writes, when the source allows them. Throw ToolError(message, status) with a sentence a person can read. `scope` 'all' means the whole repeating series. */
  create?(actor: Actor, calendar: string, input: HoursEntryInput): Promise<HoursEntry>
  update?(actor: Actor, id: string, patch: HoursEntryInput, scope: 'one' | 'all'): Promise<HoursEntry>
  remove?(actor: Actor, id: string, scope: 'one' | 'all'): Promise<void>
}
