// Who is asking, who exists, and who may see what in the Hours.
// The rule a second person has to be able to trust: what is not yours and not shared with you does not exist for you.
import type { Actor, HoursCan, HoursShare, UserInfo } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'

export const low = (s: unknown) => String(s ?? '').trim().toLowerCase()
export const same = (a: unknown, b: unknown) => low(a) === low(b)

/** The person a request acts for. `role` decides whether they may write. */
export interface Person { username: string; name: string; role: 'owner' | 'member' | 'viewer' }

export type Access = 'owner' | HoursCan
const RANK: Record<Access, number> = { view: 1, edit: 2, owner: 3 }
export const best = (...all: (Access | undefined | null)[]): Access | undefined =>
  all.reduce<Access | undefined>((a, b) => (b && (!a || RANK[b] > RANK[a]) ? b : a), undefined)
export const canWrite = (a: Access | undefined) => a === 'owner' || a === 'edit'

export function makePeople(core: Core) {
  const active = (): UserInfo[] => core.sigil.users.list().filter((u) => !u.disabled)
  const byName = (name: string) => active().find((u) => same(u.username, name))
  const nameOf = (username: string) => core.sigil.users.byUsername(username)?.name ?? username
  const asPerson = (u: UserInfo): Person => ({ username: u.username, name: u.name, role: u.role })

  /**
   * A person acts as themselves; an agent token acts for the person who holds it; a personal Voice ('voice:<name>')
   * for that person; anything else (an unowned agent, the hub, a plugin) works for the hub's first owner, as notes do.
   */
  function personOf(actor: Actor | undefined | null): Person {
    if (!actor) throw new ToolError('The Sigil does not know you.', 401)
    if (actor.kind === 'you') {
      const u = byName(actor.id)
      return u ? asPerson(u) : { username: actor.id, name: actor.name ?? actor.id, role: actor.role ?? 'owner' }
    }
    let holder: string | undefined
    if (actor.kind === 'agent' && actor.id.startsWith('voice:')) holder = actor.id.slice('voice:'.length)
    else if (actor.kind === 'agent') holder = core.sigil.tokenOwner(actor.id)
    if (holder) {
      const u = byName(holder)
      if (!u) throw new ToolError('The person this key belongs to has no account here any more.', 403)
      return asPerson(u)
    }
    const owner = active().find((u) => u.role === 'owner')
    if (owner) return asPerson(owner)
    if (core.config.dev) return { username: core.config.owner, name: core.config.owner, role: 'owner' }
    throw new ToolError('Nobody owns this hub yet.', 403)
  }

  /** Throws unless this person may write at all. */
  function writer(actor: Actor | undefined | null): Person {
    const p = personOf(actor)
    if (p.role === 'viewer') throw new ToolError('You may look, not touch.', 403)
    return p
  }

  /** A share list made safe: real accounts that are not disabled, each once, never the owner, spelled as the account is. */
  function cleanShares(input: unknown, owner: string): HoursShare[] {
    if (input == null) return []
    if (!Array.isArray(input)) throw new ToolError('`shared` is a list of {with, can}.')
    const out = new Map<string, HoursShare>()
    for (const s of input) {
      const who = typeof s === 'string' ? s : s?.with
      if (typeof who !== 'string' || !who.trim()) throw new ToolError('Each share names a person in `with`.')
      const u = byName(who)
      if (!u) throw new ToolError(`There is no account named ${who.trim().slice(0, 40)} to share with.`)
      if (same(u.username, owner)) continue
      out.set(low(u.username), { with: u.username, can: typeof s === 'object' && s?.can === 'edit' ? 'edit' : 'view' })
    }
    return [...out.values()]
  }

  /** Everyone else on the hub that something can be shared with. */
  const others = (me: string) => active().filter((u) => !same(u.username, me)).map((u) => ({ username: u.username, name: u.name, ...(u.color ? { color: u.color } : {}) }))

  return { personOf, writer, cleanShares, others, nameOf, byName }
}
export type People = ReturnType<typeof makePeople>

/** Usernames, each once (case-insensitive), first spelling kept. */
export function audience(...lists: (string | undefined | null)[][]): string[] {
  const out = new Map<string, string>()
  for (const l of lists) for (const n of l) if (n && !out.has(low(n))) out.set(low(n), n)
  return [...out.values()]
}
/** Those in `before` who are not in `after`. */
export const dropped = (before: string[], after: string[]) => before.filter((b) => !after.some((a) => same(a, b)))
