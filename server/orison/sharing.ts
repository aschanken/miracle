// Whose a note is, and who else may see or change it.
//
// A note carries two plain frontmatter fields, so the file stays the truth:
//   owner: <username>                        the person who made it
//   shared: [{ with: <username>, can: view|edit }]
//
// A note with no owner (everything written before accounts mattered, and whatever an agent writes) belongs to
// the hub: every owner of the hub has it. The Voice, the Vigil and the library work on the hub's notes, on the
// notes of an owner, and on what was shared with an owner. A member's own notes stay out of their reach.
import type { Actor, Note, NoteAccess, NoteShare, UserInfo } from '../../shared/types.ts'

const low = (s: unknown) => String(s ?? '').trim().toLowerCase()
const RANK: Record<NoteAccess, number> = { view: 1, edit: 2, owner: 3 }
export const atLeast = (have: NoteAccess | undefined, need: NoteAccess) => !!have && RANK[have] >= RANK[need]

export function ownerOf(frontmatter: Record<string, unknown>): string | undefined {
  return typeof frontmatter.owner === 'string' && frontmatter.owner.trim() ? frontmatter.owner.trim() : undefined
}

export function sharesOf(frontmatter: Record<string, unknown>): NoteShare[] {
  if (!Array.isArray(frontmatter.shared)) return []
  const seen = new Set<string>()
  const out: NoteShare[] = []
  for (const s of frontmatter.shared) {
    if (!s || typeof s !== 'object') continue
    const who = String((s as any).with ?? '').trim()
    if (!who || seen.has(low(who))) continue
    seen.add(low(who))
    out.push({ with: who, can: (s as any).can === 'edit' ? 'edit' : 'view' })
  }
  return out
}

export interface People {
  /** lower-case username → the account, for accounts that are not disabled */
  byName: Map<string, UserInfo>
  isHubOwner(username: string | undefined): boolean
  exists(username: string | undefined): boolean
}

export function peopleFrom(users: UserInfo[], devOwner?: string): People {
  const byName = new Map<string, UserInfo>()
  for (const u of users) if (!u.disabled) byName.set(low(u.username), u)
  const dev = devOwner ? low(devOwner) : undefined
  return {
    byName,
    isHubOwner: (name) => !!name && (byName.get(low(name))?.role === 'owner' || low(name) === dev),
    exists: (name) => !!name && (byName.has(low(name)) || low(name) === dev),
  }
}

type Owned = { owner?: string; shared?: NoteShare[] }

/** A note nobody living owns is the hub's. */
export const isHubNote = (note: Owned, people: People) => !note.owner || !people.exists(note.owner)

/** When a personal Voice coordinator ('voice:<username>') acts, it acts only on that person's own things. */
export function voiceUserOf(actor: Actor | undefined | null): string | undefined {
  if (actor?.kind === 'agent' && typeof actor.id === 'string' && actor.id.startsWith('voice:')) {
    const u = actor.id.slice('voice:'.length).trim()
    if (u) return u
  }
  return undefined
}

/** What this actor may do with this note, or undefined when it is not theirs to see. */
export function accessOf(note: Owned, actor: Actor | undefined | null, people: People): NoteAccess | undefined {
  if (!actor) return undefined
  const shares = note.shared ?? []
  const personalVoice = voiceUserOf(actor)
  if (actor.kind === 'you' || personalVoice) {
    const me = low(personalVoice ?? actor.id)
    const userRec = people.byName.get(me)
    const role = personalVoice ? (userRec?.role ?? 'member') : (actor.role ?? 'owner')
    if (note.owner && low(note.owner) === me) return personalVoice ? 'edit' : 'owner'
    if (isHubNote(note, people) && role === 'owner' && !personalVoice) return 'owner'
    const mine = shares.find((s) => low(s.with) === me)
    if (mine) return role === 'viewer' ? 'view' : mine.can
    return undefined
  }
  // Agents, the hub itself and its plugins work for the hub's owners.
  if (isHubNote(note, people) || people.isHubOwner(note.owner)) return 'edit'
  const viaOwner = shares.filter((s) => people.isHubOwner(s.with))
  if (viaOwner.length) return viaOwner.some((s) => s.can === 'edit') ? 'edit' : 'view'
  return undefined
}

/** The usernames who can see this note, for telling them about it. A hub note is every owner's. */
export function audienceOf(note: Owned, people: People): string[] {
  const names = new Set<string>()
  if (isHubNote(note, people)) { for (const u of people.byName.values()) if (u.role === 'owner') names.add(u.username) }
  else names.add(note.owner!)
  for (const s of note.shared ?? []) if (people.exists(s.with)) names.add(s.with)
  return [...names]
}
