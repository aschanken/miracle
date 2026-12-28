// Hearth (Plain: Together): two-person household presence, Partner Asks, double-blind Two-Key Concords,
// time-locked wax-sealed Parcels, shared live Baskets (checklists), "Whose Turn" rituals, and gentle Sparks.
import type {
  Actor,
  HearthAsk,
  HearthBallot,
  HearthConcordOutcome,
  HearthList,
  HearthListItem,
  HearthParcel,
  HearthPerson,
  HearthSpark,
  HearthTurn,
  HearthView,
  NoteSummary,
  ScrollEvent,
  UserInfo,
} from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'

export interface HearthSearchHit {
  id: string
  title: string
  subtitle: string
  body: string
}

export interface HearthService {
  view(actor: Actor): HearthView
  hears(e: ScrollEvent, actor: Actor): boolean
  search(query: string, actor: Actor): HearthSearchHit[]
  waitingCount(actor: Actor): number
}

const ONLINE_WINDOW_MS = 10 * 60_000

export function register(core: Core): HearthService {
  core.migrate(
    'hearth.001',
    `CREATE TABLE hearth_asks (
       id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       from_user TEXT NOT NULL,
       from_name TEXT NOT NULL,
       to_user TEXT,
       question TEXT NOT NULL,
       context TEXT,
       options_json TEXT NOT NULL,
       state TEXT NOT NULL DEFAULT 'open',
       chosen INTEGER,
       chosen_by TEXT,
       chosen_note TEXT,
       ballots_json TEXT NOT NULL DEFAULT '{}',
       outcome_json TEXT,
       created_at TEXT NOT NULL,
       closed_at TEXT
     );
     CREATE INDEX hearth_asks_state ON hearth_asks(state, created_at DESC);

     CREATE TABLE hearth_parcels (
       id TEXT PRIMARY KEY,
       from_user TEXT NOT NULL,
       from_name TEXT NOT NULL,
       to_user TEXT NOT NULL,
       to_name TEXT NOT NULL,
       title TEXT NOT NULL,
       body TEXT NOT NULL DEFAULT '',
       kind TEXT NOT NULL DEFAULT 'letter',
       ref_json TEXT,
       unlock_at TEXT,
       opened_at TEXT,
       reaction TEXT,
       created_at TEXT NOT NULL
     );
     CREATE INDEX hearth_parcels_to ON hearth_parcels(to_user, created_at DESC);
     CREATE INDEX hearth_parcels_from ON hearth_parcels(from_user, created_at DESC);

     CREATE TABLE hearth_lists (
       id TEXT PRIMARY KEY,
       title TEXT NOT NULL,
       icon TEXT,
       created_by TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );

     CREATE TABLE hearth_list_items (
       id TEXT PRIMARY KEY,
       list_id TEXT NOT NULL REFERENCES hearth_lists(id) ON DELETE CASCADE,
       text TEXT NOT NULL,
       note TEXT,
       added_by TEXT NOT NULL,
       done INTEGER NOT NULL DEFAULT 0,
       done_by TEXT,
       done_at TEXT,
       created_at TEXT NOT NULL
     );
     CREATE INDEX hearth_list_items_list ON hearth_list_items(list_id, done, created_at ASC);

     CREATE TABLE hearth_turns (
       id TEXT PRIMARY KEY,
       title TEXT NOT NULL,
       icon TEXT,
       history_json TEXT NOT NULL DEFAULT '[]',
       updated_at TEXT NOT NULL
     );

     CREATE TABLE hearth_sparks (
       id TEXT PRIMARY KEY,
       from_user TEXT NOT NULL,
       from_name TEXT NOT NULL,
       to_user TEXT NOT NULL,
       kind TEXT NOT NULL DEFAULT 'note',
       message TEXT NOT NULL,
       created_at TEXT NOT NULL,
       seen_at TEXT
     );
     CREATE INDEX hearth_sparks_to ON hearth_sparks(to_user, created_at DESC);`,
  )
  core.migrate('hearth.002', 'ALTER TABLE hearth_asks ADD COLUMN salon TEXT;')

  function resolvePersonUsername(actor: Actor | undefined): string {
    const vUser = voiceUserOf(actor)
    if (vUser) return vUser.toLowerCase()
    if (actor?.kind === 'you') return actor.id.toLowerCase()
    // Primary owner coordinator ('voice') acts on behalf of the primary owner.
    if (actor?.kind === 'agent' && actor.id === 'voice') {
      const firstOwner = core.sigil.users.list().find((u) => u.role === 'owner' && !u.disabled)
      if (firstOwner) return firstOwner.username.toLowerCase()
      if (core.config.dev) return core.config.owner.toLowerCase()
    }
    throw new ToolError('Only household members may use the Hearth.', 403)
  }

  function requireWriterPerson(actor: Actor | undefined): { username: string; name: string } {
    if (actor?.kind === 'you' && actor.role === 'viewer') {
      throw new ToolError('Viewers may read the Hearth, not change it.', 403)
    }
    const username = resolvePersonUsername(actor)
    const u = core.sigil.users.byUsername?.(username)
    return {
      username: u?.username ?? username,
      name: u?.name ?? (actor?.kind === 'you' ? (actor.name ?? actor.id) : username),
    }
  }

  function displayNameOf(username: string): string {
    return core.sigil.users.byUsername?.(username)?.name ?? username
  }

  function householdUsers(): UserInfo[] {
    const listed = core.sigil.users.list().filter((u) => !u.disabled)
    if (listed.length > 0) return listed
    if (core.config.dev) {
      return [{
        id: 'dev',
        username: core.config.owner,
        name: core.config.owner,
        role: 'owner',
        trustTailnet: false,
        disabled: false,
        createdAt: core.now(),
      }]
    }
    return []
  }

  function resolvePartnerUsername(meLow: string, explicitTo?: string): { username: string; name: string } {
    const users = householdUsers()
    if (explicitTo && explicitTo.trim()) {
      const targetLow = explicitTo.trim().toLowerCase()
      const found = users.find((u) => u.username.toLowerCase() === targetLow)
      if (!found) throw new ToolError(`Nobody here is called "${explicitTo.trim()}".`, 400)
      if (found.username.toLowerCase() === meLow) {
        throw new ToolError('Choose your partner, not yourself.', 400)
      }
      return { username: found.username, name: found.name }
    }
    const others = users.filter((u) => u.username.toLowerCase() !== meLow && u.role !== 'viewer')
    if (others.length === 1) return { username: others[0].username, name: others[0].name }
    const anyOther = users.filter((u) => u.username.toLowerCase() !== meLow)
    if (anyOther.length === 1) return { username: anyOther[0].username, name: anyOther[0].name }
    if (anyOther.length === 0) {
      throw new ToolError('Add your partner under Settings → People first.', 400)
    }
    throw new ToolError('Name who this is for (`to`).', 400)
  }

  function allHouseholdAudience(): string[] {
    return householdUsers().map((u) => u.username)
  }

  function listPeople(): HearthPerson[] {
    const users = householdUsers()
    const nowMs = Date.now()
    let recentUsers = new Set<string>()
    try {
      const rows = core.db.prepare(
        `SELECT DISTINCT lower(u.username) AS uname
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.expires_at > ? AND s.last_seen_at >= ?`,
      ).all(core.now(), new Date(nowMs - ONLINE_WINDOW_MS).toISOString()) as { uname: string }[]
      recentUsers = new Set(rows.map((r) => r.uname))
    } catch { /* sessions table unavailable in standalone tests */ }

    return users.map((u) => ({
      username: u.username,
      name: u.name,
      role: u.role,
      ...(u.about ? { about: u.about } : {}),
      ...(u.color ? { color: u.color } : {}),
      ...(u.statusText ? { statusText: u.statusText } : {}),
      ...(u.statusAt ? { statusAt: u.statusAt } : {}),
      online: recentUsers.has(u.username.toLowerCase()) || Boolean(core.config.dev && u.username === core.config.owner),
    }))
  }

  // ── 1. Partner Asks & Double-Blind Two-Key Concords ─────────────────────────
  function computeConcordOutcome(options: string[], ballots: Record<string, HearthBallot>): HearthConcordOutcome {
    const entries = Object.entries(ballots)
    if (entries.length < 2) {
      return { kind: 'split', summary: 'Waiting on both seals.' }
    }
    const [[userA, bA], [userB, bB]] = entries
    const nameA = core.sigil.users.byUsername?.(userA)?.name ?? userA
    const nameB = core.sigil.users.byUsername?.(userB)?.name ?? userB

    if (bA.primary === bB.primary) {
      return {
        kind: 'unanimous',
        winner: bA.primary,
        label: options[bA.primary],
        summary: `Unanimous! Both ${nameA} and ${nameB} picked “${options[bA.primary]}” first.`,
      }
    }

    // Score every option that BOTH partners accept (primary = 3 pts, also = 1 pt).
    const acceptA = new Set([bA.primary, ...(bA.also ?? [])])
    const acceptB = new Set([bB.primary, ...(bB.also ?? [])])
    let bestIdx = -1
    let bestScore = -1
    for (let i = 0; i < options.length; i++) {
      if (!acceptA.has(i) || !acceptB.has(i)) continue
      const score = (bA.primary === i ? 3 : 1) + (bB.primary === i ? 3 : 1)
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    if (bestIdx >= 0) {
      return {
        kind: 'overlap',
        winner: bestIdx,
        label: options[bestIdx],
        summary: `Concord found on “${options[bestIdx]}” — ${nameA} and ${nameB}'s choices overlapped.`,
      }
    }

    return {
      kind: 'split',
      summary: `${nameA} picked “${options[bA.primary]}” while ${nameB} picked “${options[bB.primary]}”. Talk it over or draw lots!`,
    }
  }

  function rowToAsk(r: any, viewerLow: string): HearthAsk {
    const options: string[] = JSON.parse(r.options_json)
    const rawBallots: Record<string, HearthBallot> = r.ballots_json ? JSON.parse(r.ballots_json) : {}
    const voted = Object.keys(rawBallots)
    const myKey = voted.find((k) => k.toLowerCase() === viewerLow)
    const isSealed = r.state === 'sealed' || r.state === 'withdrawn'
    const outcome: HearthConcordOutcome | undefined = isSealed && r.outcome_json ? JSON.parse(r.outcome_json) : undefined
    const salon = r.salon ? (() => { try { return JSON.parse(String(r.salon)) } catch { return undefined } })() : undefined
    const toUser = r.to_user ? String(r.to_user) : undefined
    const participants = [String(r.from_user), ...(toUser ? [toUser] : [])]

    return {
      id: String(r.id),
      kind: r.kind === 'concord' ? 'concord' : 'ask',
      from: String(r.from_user),
      fromName: String(r.from_name),
      ...(toUser ? { to: toUser, toName: displayNameOf(toUser) } : {}),
      participants,
      question: String(r.question),
      ...(r.context ? { context: String(r.context) } : {}),
      options,
      state: r.state,
      ...(r.chosen !== null && r.chosen !== undefined ? { chosen: Number(r.chosen) } : {}),
      ...(r.chosen_by ? { answeredBy: String(r.chosen_by) } : {}),
      ...(r.chosen_note ? { chosenNote: String(r.chosen_note) } : {}),
      ...(r.closed_at ? { answeredAt: String(r.closed_at), sealedAt: String(r.closed_at) } : {}),
      voted,
      ...(myKey ? { myVote: rawBallots[myKey] } : {}),
      // STRICT DOUBLE-BLIND INVARIANT: never reveal the other partner's ballot until the Concord is sealed!
      ...(isSealed && r.kind === 'concord' ? { votes: rawBallots } : {}),
      ...(outcome ? { outcome } : {}),
      ...(salon ? { salon } : {}),
      createdAt: String(r.created_at),
    } as HearthAsk
  }

  function askVisibleTo(r: any, viewerLow: string): boolean {
    if (String(r.from_user).toLowerCase() === viewerLow) return true
    if (!r.to_user) return true
    return String(r.to_user).toLowerCase() === viewerLow
  }

  function createAsk(
    input: { kind?: string; to?: string; question?: string; context?: string; options?: unknown; myVote?: { primary?: number; also?: number[] } },
    actor: Actor,
  ): HearthAsk {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const kind: 'ask' | 'concord' = input.kind === 'concord' ? 'concord' : 'ask'
    const question = typeof input.question === 'string' ? input.question.trim().slice(0, 240) : ''
    if (!question) throw new ToolError('Write a question first.', 400)
    const context = typeof input.context === 'string' && input.context.trim() ? input.context.trim().slice(0, 2000) : null
    if (!Array.isArray(input.options)) throw new ToolError('Give between 2 and 6 options.', 400)
    const options = input.options.map((o) => String(o ?? '').trim().slice(0, 140)).filter(Boolean)
    if (options.length < 2 || options.length > 6) {
      throw new ToolError('A Hearth question needs between 2 and 6 options.', 400)
    }

    const partner = resolvePartnerUsername(meLow, input.to)
    const id = core.uid(kind === 'concord' ? 'cnc' : 'hsk')
    const now = core.now()
    const ballots: Record<string, HearthBallot> = {}
    if (kind === 'concord' && input.myVote && Number.isInteger(input.myVote.primary)) {
      const p = Number(input.myVote.primary)
      if (p < 0 || p >= options.length) throw new ToolError('Primary vote is out of range.', 400)
      const also = Array.isArray(input.myVote.also)
        ? [...new Set(input.myVote.also.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < options.length && i !== p))]
        : []
      ballots[me.username] = { primary: p, also, at: now }
    }

    core.db.prepare(
      `INSERT INTO hearth_asks
         (id, kind, from_user, from_name, to_user, question, context, options_json, state, ballots_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(id, kind, me.username, me.name, partner.username, question, context, JSON.stringify(options), JSON.stringify(ballots), now)

    const audience = [me.username, partner.username]
    core.scroll.append({
      type: kind === 'concord' ? 'hearth.concord.opened' : 'hearth.ask.opened',
      actor,
      summary: kind === 'concord'
        ? `${me.name} opened a blind Concord with ${partner.name}: “${question}”`
        : `${me.name} asked ${partner.name}: “${question}”`,
      data: { id, kind, from: me.username, to: partner.username, question, audience },
    })

    const row = core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id)
    return rowToAsk(row, meLow)
  }

  function voteAsk(
    id: string,
    input: { primary?: number; chosen?: number; also?: number[]; note?: string },
    actor: Actor,
  ): HearthAsk {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id)
    if (!r || !askVisibleTo(r, meLow)) throw new ToolError('Question not found.', 404)
    if (r.state !== 'open') throw new ToolError('This question is already closed.', 409)

    const options: string[] = JSON.parse(r.options_json)
    const choice = Number(input.primary ?? input.chosen)
    if (!Number.isInteger(choice) || choice < 0 || choice >= options.length) {
      throw new ToolError(`Choose an option between 0 and ${options.length - 1}.`, 400)
    }
    const now = core.now()
    const audience = [String(r.from_user), ...(r.to_user ? [String(r.to_user)] : [])]

    if (r.kind === 'ask') {
      if (r.to_user && String(r.to_user).toLowerCase() !== meLow) {
        throw new ToolError('This question is waiting for your partner’s answer.', 403)
      }
      const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 300) : null
      core.db.prepare(
        `UPDATE hearth_asks SET state = 'sealed', chosen = ?, chosen_by = ?, chosen_note = ?, closed_at = ? WHERE id = ?`,
      ).run(choice, me.username, note, now, id)
      core.scroll.append({
        type: 'hearth.ask.answered',
        actor,
        summary: `${me.name} answered “${r.question}”: ${options[choice]}${note ? ` — “${note}”` : ''}`,
        data: { id, chosen: choice, label: options[choice], from: r.from_user, to: me.username, audience },
      })
      return rowToAsk(core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id), meLow)
    }

    // Concord: record secret ballot, and break seal only once both partners have voted!
    const isParticipant = String(r.from_user).toLowerCase() === meLow || (r.to_user && String(r.to_user).toLowerCase() === meLow)
    if (!isParticipant) throw new ToolError('You are not a voter on this Concord.', 403)

    const rawBallots: Record<string, HearthBallot> = r.ballots_json ? JSON.parse(r.ballots_json) : {}
    const existingKey = Object.keys(rawBallots).find((k) => k.toLowerCase() === meLow)
    if (existingKey) delete rawBallots[existingKey]

    const also = Array.isArray(input.also)
      ? [...new Set(input.also.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < options.length && i !== choice))]
      : []
    rawBallots[me.username] = { primary: choice, also, at: now }

    const voters = Object.keys(rawBallots)
    const bothVoted = voters.some((v) => v.toLowerCase() === String(r.from_user).toLowerCase()) &&
      Boolean(r.to_user && voters.some((v) => v.toLowerCase() === String(r.to_user).toLowerCase()))

    if (bothVoted) {
      const outcome = computeConcordOutcome(options, rawBallots)
      core.db.prepare(
        `UPDATE hearth_asks
         SET state = 'sealed', chosen = ?, ballots_json = ?, outcome_json = ?, closed_at = ?
         WHERE id = ?`,
      ).run(outcome.winner ?? null, JSON.stringify(rawBallots), JSON.stringify(outcome), now, id)
      const otherVoter = voters.find((v) => v.toLowerCase() !== meLow)
      core.scroll.append({
        type: 'hearth.concord.sealed',
        actor,
        summary: `Concord sealed on “${r.question}” — ${outcome.summary}`,
        data: { id, outcome, notify: otherVoter, audience },
      })
    } else {
      core.db.prepare(`UPDATE hearth_asks SET ballots_json = ? WHERE id = ?`).run(JSON.stringify(rawBallots), id)
      core.scroll.append({
        type: 'hearth.concord.voted',
        actor,
        summary: `${me.name} sealed a ballot on “${r.question}”.`,
        data: { id, voter: me.username, audience },
      })
    }

    return rowToAsk(core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id), meLow)
  }

  function drawConcordLot(id: string, actor: Actor): HearthAsk {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id)
    if (!r || !askVisibleTo(r, meLow)) throw new ToolError('Concord not found.', 404)
    if (r.kind !== 'concord' || r.state !== 'sealed') {
      throw new ToolError('Lots can only be drawn on a sealed split Concord.', 409)
    }
    const curOutcome: HearthConcordOutcome | undefined = r.outcome_json ? JSON.parse(r.outcome_json) : undefined
    if (!curOutcome || curOutcome.kind !== 'split' || curOutcome.winner !== undefined) {
      throw new ToolError('This Concord already has a winner.', 409)
    }
    const options: string[] = JSON.parse(r.options_json)
    const rawBallots: Record<string, HearthBallot> = JSON.parse(r.ballots_json)
    const candidateIndices = [...new Set(Object.values(rawBallots).map((b) => b.primary))]
    const pool = candidateIndices.length >= 2 ? candidateIndices : options.map((_, i) => i)
    const winner = pool[Math.floor(Math.random() * pool.length)]
    const nextOutcome: HearthConcordOutcome = {
      kind: 'drawn',
      winner,
      label: options[winner],
      drewLots: true,
      summary: `Lots were drawn between your picks — fate chose “${options[winner]}”!`,
    }
    core.db.prepare(`UPDATE hearth_asks SET chosen = ?, outcome_json = ? WHERE id = ?`)
      .run(winner, JSON.stringify(nextOutcome), id)
    const audience = [String(r.from_user), ...(r.to_user ? [String(r.to_user)] : [])]
    core.scroll.append({
      type: 'hearth.concord.drawn',
      actor,
      summary: `${me.name} drew lots on “${r.question}” — “${options[winner]}” won!`,
      data: { id, winner, label: options[winner], audience },
    })
    return rowToAsk(core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id), meLow)
  }

  function withdrawAsk(id: string, actor: Actor): void {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id)
    if (!r || !askVisibleTo(r, meLow)) throw new ToolError('Question not found.', 404)
    if (String(r.from_user).toLowerCase() !== meLow) {
      throw new ToolError('Only the person who asked may withdraw this card.', 403)
    }
    const audience = [String(r.from_user), ...(r.to_user ? [String(r.to_user)] : [])]
    core.db.prepare('DELETE FROM hearth_asks WHERE id = ?').run(id)
    core.scroll.append({
      type: 'hearth.ask.withdrawn',
      actor,
      summary: `${me.name} withdrew “${r.question}”.`,
      data: { id, audience },
    })
  }

  // ── 2. Wax-Sealed Parcels & Time Capsules ───────────────────────────────────
  function isParcelLocked(r: any): boolean {
    if (!r.unlock_at) return false
    const unlockMs = Date.parse(String(r.unlock_at))
    return Number.isFinite(unlockMs) && Date.now() < unlockMs
  }

  function rowToParcel(r: any): HearthParcel {
    const locked = isParcelLocked(r)
    const ref = !locked && r.ref_json ? JSON.parse(r.ref_json) : undefined
    return {
      id: String(r.id),
      from: String(r.from_user),
      fromName: String(r.from_name),
      to: String(r.to_user),
      toName: String(r.to_name),
      title: String(r.title),
      kind: r.kind,
      ...(r.unlock_at ? { unlockAt: String(r.unlock_at) } : {}),
      locked,
      // STRICT TIME-LOCK INVARIANT: body and ref are withheld server-side while locked!
      ...(locked ? {} : { body: String(r.body ?? '') }),
      ...(ref ? { ref } : {}),
      createdAt: String(r.created_at),
      ...(r.opened_at ? { openedAt: String(r.opened_at) } : {}),
      ...(r.reaction ? { reaction: String(r.reaction) } : {}),
    }
  }

  function sendParcel(
    input: {
      to?: string
      title?: string
      body?: string
      kind?: string
      unlockAt?: string
      ref?: { kind?: string; id?: string; title?: string; section?: string; quote?: string }
    },
    actor: Actor,
  ): HearthParcel {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const partner = resolvePartnerUsername(meLow, input.to)

    const validKinds = new Set(['letter', 'passage', 'note', 'artifact'])
    const kind = (typeof input.kind === 'string' && validKinds.has(input.kind) ? input.kind : 'letter') as HearthParcel['kind']
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : ''
    if (!title) throw new ToolError('Give your parcel a title or envelope inscription.', 400)
    const body = typeof input.body === 'string' ? input.body.trim().slice(0, 12_000) : ''

    let unlockAt: string | null = null
    if (typeof input.unlockAt === 'string' && input.unlockAt.trim()) {
      const ms = Date.parse(input.unlockAt.trim())
      if (!Number.isFinite(ms)) throw new ToolError('unlockAt must be a valid ISO date/time.', 400)
      unlockAt = new Date(ms).toISOString()
    }

    let refObj: HearthParcel['ref'] | undefined
    if (input.ref && typeof input.ref === 'object' && typeof input.ref.id === 'string' && input.ref.id.trim()) {
      const rKind = input.ref.kind === 'note' || input.ref.kind === 'artifact' || input.ref.kind === 'doc'
        ? input.ref.kind
        : (kind === 'note' ? 'note' : kind === 'artifact' ? 'artifact' : 'doc')
      const refId = input.ref.id.trim()
      const personActor: Actor = { kind: 'you', id: me.username, name: me.name, role: core.sigil.users.byUsername?.(me.username)?.role ?? 'member' }

      if (rKind === 'note') {
        core.services.orison?.guard?.(refId, personActor, 'view')
        const note = core.services.orison?.get?.(refId)
        // Automatically share the note with the partner if we own it and it isn't shared yet!
        if (note && (!note.owner || note.owner.toLowerCase() === meLow)) {
          const existingShares = note.shared ?? []
          if (!existingShares.some((s: any) => s.with.toLowerCase() === partner.username.toLowerCase())) {
            try {
              core.services.orison?.share?.(refId, [...existingShares, { with: partner.username, can: 'view' }], personActor)
            } catch { /* ignore if already shared */ }
          }
        }
        refObj = { kind: 'note', id: refId, title: input.ref.title?.trim() || note?.title || refId, href: `/orison/${refId.split('/').map(encodeURIComponent).join('/')}` }
      } else if (rKind === 'artifact') {
        if (core.services.epiphany?.canAccess && !core.services.epiphany.canAccess(refId, personActor)) {
          throw new ToolError(`Artifact not found: ${refId}`, 404)
        }
        const art = core.services.epiphany?.get?.(refId, personActor)
        refObj = { kind: 'artifact', id: refId, title: input.ref.title?.trim() || art?.title || refId, href: `/epiphany/${encodeURIComponent(refId)}` }
      } else {
        if (core.services.scriptorium?.canRead && !core.services.scriptorium.canRead(refId, personActor)) {
          throw new ToolError(`Document not found: ${refId}`, 404)
        }
        const doc = core.services.scriptorium?.getDoc?.(refId, personActor)
        refObj = {
          kind: 'doc',
          id: refId,
          title: input.ref.title?.trim() || doc?.title || refId,
          ...(typeof input.ref.section === 'string' && input.ref.section.trim() ? { section: input.ref.section.trim().slice(0, 200) } : {}),
          ...(typeof input.ref.quote === 'string' && input.ref.quote.trim() ? { quote: input.ref.quote.trim().slice(0, 1500) } : {}),
          href: `/library?doc=${encodeURIComponent(refId)}`,
        }
      }
    }

    if (!body && !refObj) {
      throw new ToolError('Write a message or attach a passage, note, or page inside the parcel.', 400)
    }

    const id = core.uid('prc')
    const now = core.now()
    core.db.prepare(
      `INSERT INTO hearth_parcels
         (id, from_user, from_name, to_user, to_name, title, body, kind, ref_json, unlock_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      me.username,
      me.name,
      partner.username,
      partner.name,
      title,
      body,
      kind,
      refObj ? JSON.stringify(refObj) : null,
      unlockAt,
      now,
    )

    const lockedNow = unlockAt ? Date.now() < Date.parse(unlockAt) : false
    const audience = [me.username, partner.username]
    core.scroll.append({
      type: 'hearth.parcel.sent',
      actor,
      summary: lockedNow
        ? `${me.name} left a time-locked parcel for ${partner.name}: “${title}”`
        : `${me.name} left a sealed parcel for ${partner.name}: “${title}”`,
      data: { id, from: me.username, to: partner.username, title, kind, ...(unlockAt ? { unlockAt } : {}), audience },
    })

    return rowToParcel(core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id))
  }

  function openParcel(id: string, actor: Actor): HearthParcel {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id)
    if (!r || (String(r.to_user).toLowerCase() !== meLow && String(r.from_user).toLowerCase() !== meLow)) {
      throw new ToolError('Parcel not found.', 404)
    }
    if (String(r.to_user).toLowerCase() !== meLow) {
      throw new ToolError('Only the recipient breaks the wax seal on a parcel.', 403)
    }
    if (isParcelLocked(r)) {
      throw new ToolError(`This parcel stays sealed until ${r.unlock_at}.`, 423)
    }
    if (!r.opened_at) {
      const now = core.now()
      core.db.prepare('UPDATE hearth_parcels SET opened_at = ? WHERE id = ?').run(now, id)
      core.scroll.append({
        type: 'hearth.parcel.opened',
        actor,
        summary: `${me.name} broke the seal on “${r.title}”.`,
        data: { id, from: r.from_user, to: r.to_user, title: r.title, audience: [String(r.from_user), String(r.to_user)] },
      })
    }
    return rowToParcel(core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id))
  }

  function reactParcel(id: string, reactionRaw: unknown, actor: Actor): HearthParcel {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id)
    if (!r || String(r.to_user).toLowerCase() !== meLow) {
      throw new ToolError('Parcel not found.', 404)
    }
    if (isParcelLocked(r) || !r.opened_at) {
      throw new ToolError('Open the parcel before reacting to it.', 409)
    }
    const reaction = typeof reactionRaw === 'string' ? reactionRaw.trim().slice(0, 80) : ''
    core.db.prepare('UPDATE hearth_parcels SET reaction = ? WHERE id = ?').run(reaction || null, id)
    if (reaction) {
      core.scroll.append({
        type: 'hearth.parcel.reacted',
        actor,
        summary: `${me.name} reacted to “${r.title}”: ${reaction}`,
        data: { id, reaction, from: r.from_user, to: r.to_user, audience: [String(r.from_user), String(r.to_user)] },
      })
    }
    return rowToParcel(core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id))
  }

  function deleteParcel(id: string, actor: Actor): void {
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const r: any = core.db.prepare('SELECT * FROM hearth_parcels WHERE id = ?').get(id)
    if (!r || (String(r.from_user).toLowerCase() !== meLow && String(r.to_user).toLowerCase() !== meLow)) {
      throw new ToolError('Parcel not found.', 404)
    }
    core.db.prepare('DELETE FROM hearth_parcels WHERE id = ?').run(id)
    core.scroll.append({
      type: 'hearth.parcel.removed',
      actor,
      summary: `${me.name} tucked away parcel “${r.title}”.`,
      data: { id, audience: [String(r.from_user), String(r.to_user)] },
    })
  }

  // ── 3. Shared Household Baskets (Live Checklists) ───────────────────────────
  function readLists(): HearthList[] {
    const lists = core.db.prepare('SELECT * FROM hearth_lists ORDER BY updated_at DESC, id ASC').all() as any[]
    const items = core.db.prepare('SELECT * FROM hearth_list_items ORDER BY done ASC, created_at ASC').all() as any[]
    const byList = new Map<string, HearthListItem[]>()
    for (const it of items) {
      const arr = byList.get(it.list_id) ?? []
      const addedBy = String(it.added_by)
      const doneBy = it.done_by ? String(it.done_by) : undefined
      arr.push({
        id: String(it.id),
        text: String(it.text),
        ...(it.note ? { note: String(it.note) } : {}),
        addedBy,
        addedByName: displayNameOf(addedBy),
        done: Boolean(it.done),
        ...(doneBy ? { doneBy, doneByName: displayNameOf(doneBy) } : {}),
        ...(it.done_at ? { doneAt: String(it.done_at) } : {}),
        createdAt: String(it.created_at),
      })
      byList.set(it.list_id, arr)
    }
    return lists.map((l) => ({
      id: String(l.id),
      title: String(l.title),
      ...(l.icon ? { icon: String(l.icon) } : {}),
      createdBy: String(l.created_by),
      updatedAt: String(l.updated_at),
      items: byList.get(l.id) ?? [],
    }))
  }

  function createList(input: { title?: string; icon?: string; items?: unknown }, actor: Actor): HearthList {
    const me = requireWriterPerson(actor)
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 100) : ''
    if (!title) throw new ToolError('Give the shared list a name.', 400)
    const icon = typeof input.icon === 'string' && input.icon.trim() ? input.icon.trim().slice(0, 12) : null
    const id = core.uid('hls')
    const now = core.now()
    core.db.prepare('INSERT INTO hearth_lists (id, title, icon, created_by, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, icon, me.username, now)
    const items: HearthListItem[] = []
    if (Array.isArray(input.items)) {
      for (const raw of input.items) {
        const text = String(raw ?? '').trim().slice(0, 240)
        if (!text) continue
        const itemId = core.uid('hli')
        core.db.prepare(
          `INSERT INTO hearth_list_items (id, list_id, text, note, added_by, done, created_at) VALUES (?, ?, ?, NULL, ?, 0, ?)`,
        ).run(itemId, id, text, me.username, now)
        items.push({ id: itemId, text, addedBy: me.username, addedByName: me.name, done: false, createdAt: now })
      }
    }
    core.scroll.append({
      type: 'hearth.list.created',
      actor,
      summary: `${me.name} started shared list “${title}”.`,
      data: { id, title, audience: allHouseholdAudience() },
    })
    return { id, title, ...(icon ? { icon } : {}), createdBy: me.username, updatedAt: now, items }
  }

  function deleteList(id: string, actor: Actor): void {
    const me = requireWriterPerson(actor)
    const l: any = core.db.prepare('SELECT * FROM hearth_lists WHERE id = ?').get(id)
    if (!l) throw new ToolError('List not found.', 404)
    core.db.prepare('DELETE FROM hearth_list_items WHERE list_id = ?').run(id)
    core.db.prepare('DELETE FROM hearth_lists WHERE id = ?').run(id)
    core.scroll.append({
      type: 'hearth.list.deleted',
      actor,
      summary: `${me.name} removed shared list “${l.title}”.`,
      data: { id, title: l.title, audience: allHouseholdAudience() },
    })
  }

  function findListByIdOrTitle(idOrTitle: string): any {
    const direct = core.db.prepare('SELECT * FROM hearth_lists WHERE id = ?').get(idOrTitle)
    if (direct) return direct
    return core.db.prepare('SELECT * FROM hearth_lists WHERE lower(title) = lower(?)').get(idOrTitle.trim())
  }

  function addListItem(listIdOrTitle: string, input: { text?: string; note?: string }, actor: Actor): HearthListItem {
    const me = requireWriterPerson(actor)
    let list = findListByIdOrTitle(listIdOrTitle)
    if (!list) {
      // If called via Voice with a natural list name like "Groceries" that doesn't exist yet, create it!
      if (!listIdOrTitle.startsWith('hls_') && listIdOrTitle.trim().length >= 2) {
        const created = createList({ title: listIdOrTitle.trim() }, actor)
        list = core.db.prepare('SELECT * FROM hearth_lists WHERE id = ?').get(created.id)
      } else {
        throw new ToolError(`List not found: ${listIdOrTitle}`, 404)
      }
    }
    const text = typeof input.text === 'string' ? input.text.trim().slice(0, 240) : ''
    if (!text) throw new ToolError('Write an item to add.', 400)
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 240) : null
    const id = core.uid('hli')
    const now = core.now()
    core.db.prepare(
      `INSERT INTO hearth_list_items (id, list_id, text, note, added_by, done, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(id, list.id, text, note, me.username, now)
    core.db.prepare('UPDATE hearth_lists SET updated_at = ? WHERE id = ?').run(now, list.id)
    core.scroll.append({
      type: 'hearth.list.added',
      actor,
      summary: `${me.name} added “${text}” to ${list.title}.`,
      data: { list: list.id, item: id, text, audience: allHouseholdAudience() },
    })
    return { id, text, ...(note ? { note } : {}), addedBy: me.username, addedByName: me.name, done: false, createdAt: now }
  }

  function updateListItem(listId: string, itemId: string, input: { done?: boolean; text?: string; note?: string }, actor: Actor): HearthListItem {
    const me = requireWriterPerson(actor)
    const list: any = findListByIdOrTitle(listId)
    if (!list) throw new ToolError('List not found.', 404)
    const it: any = core.db.prepare('SELECT * FROM hearth_list_items WHERE id = ? AND list_id = ?').get(itemId, list.id)
    if (!it) throw new ToolError('Item not found.', 404)
    const now = core.now()
    const nextText = typeof input.text === 'string' && input.text.trim() ? input.text.trim().slice(0, 240) : String(it.text)
    const nextNote = input.note === undefined
      ? it.note
      : (typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 240) : null)
    const nextDone = input.done !== undefined ? Boolean(input.done) : Boolean(it.done)
    const doneBy = nextDone ? (it.done ? (it.done_by ?? me.username) : me.username) : null
    const doneAt = nextDone ? (it.done ? (it.done_at ?? now) : now) : null

    core.db.prepare(
      `UPDATE hearth_list_items SET text = ?, note = ?, done = ?, done_by = ?, done_at = ? WHERE id = ?`,
    ).run(nextText, nextNote, nextDone ? 1 : 0, doneBy, doneAt, itemId)
    core.db.prepare('UPDATE hearth_lists SET updated_at = ? WHERE id = ?').run(now, list.id)

    if (Boolean(it.done) !== nextDone) {
      core.scroll.append({
        type: 'hearth.list.toggled',
        actor,
        summary: `${me.name} ${nextDone ? 'checked off' : 'unchecked'} “${nextText}” on ${list.title}.`,
        data: { list: list.id, item: itemId, done: nextDone, audience: allHouseholdAudience() },
      })
    }
    const addedBy = String(it.added_by)
    return {
      id: itemId,
      text: nextText,
      ...(nextNote ? { note: String(nextNote) } : {}),
      addedBy,
      addedByName: displayNameOf(addedBy),
      done: nextDone,
      ...(doneBy ? { doneBy: String(doneBy), doneByName: displayNameOf(String(doneBy)) } : {}),
      ...(doneAt ? { doneAt: String(doneAt) } : {}),
      createdAt: String(it.created_at),
    }
  }

  function removeListItem(listId: string, itemId: string, actor: Actor): void {
    requireWriterPerson(actor)
    const list: any = findListByIdOrTitle(listId)
    if (!list) throw new ToolError('List not found.', 404)
    core.db.prepare('DELETE FROM hearth_list_items WHERE id = ? AND list_id = ?').run(itemId, list.id)
    core.db.prepare('UPDATE hearth_lists SET updated_at = ? WHERE id = ?').run(core.now(), list.id)
  }

  function clearDoneItems(listId: string, actor: Actor): { removed: number } {
    const me = requireWriterPerson(actor)
    const list: any = findListByIdOrTitle(listId)
    if (!list) throw new ToolError('List not found.', 404)
    const res = core.db.prepare('DELETE FROM hearth_list_items WHERE list_id = ? AND done = 1').run(list.id)
    const removed = Number(res.changes ?? 0)
    if (removed > 0) {
      core.db.prepare('UPDATE hearth_lists SET updated_at = ? WHERE id = ?').run(core.now(), list.id)
      core.scroll.append({
        type: 'hearth.list.cleared',
        actor,
        summary: `${me.name} cleared ${removed} checked ${removed === 1 ? 'item' : 'items'} from ${list.title}.`,
        data: { list: list.id, removed, audience: allHouseholdAudience() },
      })
    }
    return { removed }
  }

  // ── 4. "Whose Turn" Household Rituals ───────────────────────────────────────
  function computeNextUp(history: HearthTurn['history']): string | undefined {
    const users = householdUsers().filter((u) => u.role !== 'viewer')
    if (users.length === 0) return undefined
    if (history.length === 0) return users[0].username
    const lastBy = history[0].by.toLowerCase()
    const idx = users.findIndex((u) => u.username.toLowerCase() === lastBy)
    if (idx < 0) return users[0].username
    return users[(idx + 1) % users.length].username
  }

  function rowToTurn(r: any): HearthTurn {
    const rawHistory: { by: string; at: string; note?: string }[] = r.history_json ? JSON.parse(r.history_json) : []
    const history: HearthTurn['history'] = rawHistory.map((h) => ({
      by: h.by,
      byName: displayNameOf(h.by),
      at: h.at,
      ...(h.note ? { note: h.note } : {}),
    }))
    const counts: Record<string, number> = {}
    for (const h of history) {
      counts[h.by] = (counts[h.by] ?? 0) + 1
    }
    const nextUp = computeNextUp(history)
    return {
      id: String(r.id),
      title: String(r.title),
      ...(r.icon ? { icon: String(r.icon) } : {}),
      ...(history[0]
        ? {
            lastBy: history[0].by,
            lastByName: history[0].byName,
            lastAt: history[0].at,
            ...(history[0].note ? { lastNote: history[0].note } : {}),
          }
        : {}),
      ...(nextUp ? { nextUp, nextUpName: displayNameOf(nextUp) } : {}),
      counts,
      history,
      updatedAt: String(r.updated_at),
    }
  }

  function readTurns(): HearthTurn[] {
    const rows = core.db.prepare('SELECT * FROM hearth_turns ORDER BY updated_at DESC, id ASC').all() as any[]
    return rows.map(rowToTurn)
  }

  function createTurn(input: { title?: string; icon?: string }, actor: Actor): HearthTurn {
    const me = requireWriterPerson(actor)
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : ''
    if (!title) throw new ToolError('Name the turn ritual (for example “Pick tonight’s movie”).', 400)
    const icon = typeof input.icon === 'string' && input.icon.trim() ? input.icon.trim().slice(0, 12) : null
    const id = core.uid('htn')
    const now = core.now()
    core.db.prepare('INSERT INTO hearth_turns (id, title, icon, history_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, icon, '[]', now)
    core.scroll.append({
      type: 'hearth.turn.created',
      actor,
      summary: `${me.name} added turn ritual “${title}”.`,
      data: { id, title, audience: allHouseholdAudience() },
    })
    return rowToTurn(core.db.prepare('SELECT * FROM hearth_turns WHERE id = ?').get(id))
  }

  function takeTurn(idOrTitle: string, input: { note?: string }, actor: Actor): HearthTurn {
    const me = requireWriterPerson(actor)
    let row: any = core.db.prepare('SELECT * FROM hearth_turns WHERE id = ?').get(idOrTitle)
    if (!row) row = core.db.prepare('SELECT * FROM hearth_turns WHERE lower(title) = lower(?)').get(idOrTitle.trim())
    if (!row) throw new ToolError('Turn ritual not found.', 404)
    const rawHistory: { by: string; at: string; note?: string }[] = row.history_json ? JSON.parse(row.history_json) : []
    const now = core.now()
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 160) : undefined
    const nextHistory = [{ by: me.username, at: now, ...(note ? { note } : {}) }, ...rawHistory].slice(0, 25)
    core.db.prepare('UPDATE hearth_turns SET history_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextHistory), now, row.id)
    const updated = rowToTurn(core.db.prepare('SELECT * FROM hearth_turns WHERE id = ?').get(row.id))
    const nextName = updated.nextUp ? (core.sigil.users.byUsername?.(updated.nextUp)?.name ?? updated.nextUp) : undefined
    core.scroll.append({
      type: 'hearth.turn.taken',
      actor,
      summary: `${me.name} took “${row.title}”${note ? ` (${note})` : ''}${nextName ? ` — ${nextName} is up next.` : '.'}`,
      data: { id: row.id, title: row.title, by: me.username, nextUp: updated.nextUp, audience: allHouseholdAudience() },
    })
    return updated
  }

  function deleteTurn(id: string, actor: Actor): void {
    const me = requireWriterPerson(actor)
    const row: any = core.db.prepare('SELECT * FROM hearth_turns WHERE id = ?').get(id)
    if (!row) throw new ToolError('Turn ritual not found.', 404)
    core.db.prepare('DELETE FROM hearth_turns WHERE id = ?').run(id)
    core.scroll.append({
      type: 'hearth.turn.deleted',
      actor,
      summary: `${me.name} removed turn ritual “${row.title}”.`,
      data: { id, audience: allHouseholdAudience() },
    })
  }

  // ── 5. Gentle Sparks ────────────────────────────────────────────────────────
  function rowToSpark(r: any): HearthSpark {
    const to = String(r.to_user)
    return {
      id: String(r.id),
      from: String(r.from_user),
      fromName: String(r.from_name),
      to,
      toName: displayNameOf(to),
      kind: String(r.kind),
      message: String(r.message),
      createdAt: String(r.created_at),
      ...(r.seen_at ? { seenAt: String(r.seen_at) } : {}),
    }
  }

  const SPARK_DEFAULTS: Record<string, string> = {
    thinking: 'Thinking of you.',
    home: 'Heading home soon.',
    tea: 'Put the kettle on — tea or coffee is ready.',
    thanks: 'Thank you for today.',
    note: 'Thinking of you.',
  }

  function sendSpark(input: { to?: string; kind?: string; message?: string }, actor: Actor): HearthSpark {
    const me = requireWriterPerson(actor)
    const partner = resolvePartnerUsername(me.username.toLowerCase(), input.to)
    const validKinds = new Set(['thinking', 'home', 'tea', 'thanks', 'note'])
    const kind = (typeof input.kind === 'string' && validKinds.has(input.kind) ? input.kind : 'note') as HearthSpark['kind']
    const message = (typeof input.message === 'string' && input.message.trim()
      ? input.message.trim()
      : SPARK_DEFAULTS[kind]).slice(0, 200)
    const id = core.uid('spk')
    const now = core.now()
    core.db.prepare(
      `INSERT INTO hearth_sparks (id, from_user, from_name, to_user, kind, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, me.username, me.name, partner.username, kind, message, now)
    core.scroll.append({
      type: 'hearth.spark',
      actor,
      summary: `${me.name} sent ${partner.name} a spark: “${message}”`,
      data: { id, from: me.username, to: partner.username, kind, message, audience: [me.username, partner.username] },
    })
    return rowToSpark(core.db.prepare('SELECT * FROM hearth_sparks WHERE id = ?').get(id))
  }

  function markSparksSeen(actor: Actor): { seen: number } {
    const meLow = resolvePersonUsername(actor)
    const now = core.now()
    const res = core.db.prepare('UPDATE hearth_sparks SET seen_at = ? WHERE lower(to_user) = ? AND seen_at IS NULL')
      .run(now, meLow)
    return { seen: Number(res.changes ?? 0) }
  }

  // ── Full Hearth View, Waiting Count, Search, and Scroll Filter ──────────────
  function view(actor: Actor): HearthView {
    const meLow = resolvePersonUsername(actor)
    const personActor: Actor = actor.kind === 'you'
      ? actor
      : { kind: 'you', id: meLow, role: core.sigil.users.byUsername?.(meLow)?.role ?? 'member' }

    const askRows = core.db.prepare('SELECT * FROM hearth_asks ORDER BY CASE state WHEN \'open\' THEN 0 ELSE 1 END, created_at DESC LIMIT 30').all() as any[]
    const asks = askRows.filter((r) => askVisibleTo(r, meLow)).map((r) => rowToAsk(r, meLow))

    const parcelRows = core.db.prepare(
      'SELECT * FROM hearth_parcels WHERE lower(to_user) = ? OR lower(from_user) = ? ORDER BY created_at DESC LIMIT 30',
    ).all(meLow, meLow) as any[]
    const parcels = parcelRows.map(rowToParcel)

    const sparkRows = core.db.prepare(
      'SELECT * FROM hearth_sparks WHERE lower(to_user) = ? OR lower(from_user) = ? ORDER BY created_at DESC LIMIT 20',
    ).all(meLow, meLow) as any[]
    const sparks = sparkRows.map(rowToSpark)

    let sharedNotes: NoteSummary[] = []
    try {
      const listed = core.services.orison?.list?.({ limit: 40 }, personActor) as NoteSummary[] | undefined
      if (Array.isArray(listed)) {
        sharedNotes = listed.filter((n) => (n.shared?.length ?? 0) > 0 || (n.owner && n.owner.toLowerCase() !== meLow)).slice(0, 12)
      }
    } catch { /* optional */ }

    let sharedArtifacts: HearthView['sharedArtifacts'] = []
    try {
      const arts = core.services.epiphany?.list?.(undefined, personActor) as any[] | undefined
      if (Array.isArray(arts)) {
        sharedArtifacts = arts
          .filter((a) => !a.archivedAt && ((a.shared?.length ?? 0) > 0 || (a.owner && a.owner.toLowerCase() !== meLow)))
          .slice(0, 12)
      }
    } catch { /* optional */ }

    return {
      people: listPeople(),
      asks,
      parcels,
      lists: readLists(),
      turns: readTurns(),
      sparks,
      sharedNotes,
      sharedArtifacts,
    }
  }

  function waitingCount(actor: Actor): number {
    let meLow: string
    try { meLow = resolvePersonUsername(actor) } catch { return 0 }
    let count = 0
    const openAsks = core.db.prepare("SELECT * FROM hearth_asks WHERE state = 'open'").all() as any[]
    for (const r of openAsks) {
      if (!askVisibleTo(r, meLow)) continue
      if (r.kind === 'ask' && r.to_user && String(r.to_user).toLowerCase() === meLow) count++
      else if (r.kind === 'concord') {
        const ballots = r.ballots_json ? JSON.parse(r.ballots_json) : {}
        const alreadyVoted = Object.keys(ballots).some((k) => k.toLowerCase() === meLow)
        if (!alreadyVoted) count++
      }
    }
    const unopenedParcels = core.db.prepare('SELECT * FROM hearth_parcels WHERE lower(to_user) = ? AND opened_at IS NULL').all(meLow) as any[]
    for (const p of unopenedParcels) {
      if (!isParcelLocked(p)) count++
    }
    const unseenSparks = core.db.prepare('SELECT COUNT(*) AS n FROM hearth_sparks WHERE lower(to_user) = ? AND seen_at IS NULL').get(meLow) as { n: number }
    count += Number(unseenSparks?.n ?? 0)
    return count
  }

  function search(query: string, actor: Actor): HearthSearchHit[] {
    let meLow: string
    try { meLow = resolvePersonUsername(actor) } catch { return [] }
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hits: HearthSearchHit[] = []

    for (const r of core.db.prepare('SELECT * FROM hearth_asks ORDER BY created_at DESC LIMIT 40').all() as any[]) {
      if (!askVisibleTo(r, meLow)) continue
      const a = rowToAsk(r, meLow)
      const body = `${a.options.join(' · ')} ${a.outcome?.summary ?? ''} ${a.chosenNote ?? ''}`
      if (`${a.question} ${body}`.toLowerCase().includes(q)) {
        hits.push({
          id: `ask:${a.id}`,
          title: a.question,
          subtitle: a.kind === 'concord' ? `hearth concord · ${a.state}` : `hearth question · ${a.state}`,
          body,
        })
      }
    }

    for (const r of core.db.prepare('SELECT * FROM hearth_parcels WHERE lower(to_user) = ? OR lower(from_user) = ? ORDER BY created_at DESC LIMIT 40').all(meLow, meLow) as any[]) {
      const p = rowToParcel(r)
      // Never search inside locked parcels!
      const body = p.locked ? '' : `${p.body ?? ''} ${p.ref?.title ?? ''} ${p.ref?.quote ?? ''}`
      if (`${p.title} ${body}`.toLowerCase().includes(q)) {
        hits.push({
          id: `parcel:${p.id}`,
          title: p.title,
          subtitle: `hearth parcel · from ${p.fromName}`,
          body: p.locked ? `Sealed until ${p.unlockAt}` : body,
        })
      }
    }

    for (const l of readLists()) {
      const body = l.items.map((i) => i.text).join(' · ')
      if (`${l.title} ${body}`.toLowerCase().includes(q)) {
        hits.push({
          id: `list:${l.id}`,
          title: l.title,
          subtitle: `shared list · ${l.items.filter((i) => !i.done).length} open`,
          body,
        })
      }
    }

    return hits
  }

  function hears(e: ScrollEvent, actor: Actor): boolean {
    if (actor.kind !== 'you') return true
    const audience = e.data?.audience
    if (Array.isArray(audience)) {
      return audience.some((a) => String(a).toLowerCase() === actor.id.toLowerCase())
    }
    return true
  }

  // ── HTTP Routes ─────────────────────────────────────────────────────────────
  core.app.get('/api/hearth', (c) => c.json(view(c.get('actor'))))

  core.app.post('/api/hearth/asks', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(createAsk(body ?? {}, c.get('actor')), 201)
  })
  core.app.post('/api/hearth/asks/:id/vote', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(voteAsk(c.req.param('id'), body ?? {}, c.get('actor')))
  })
  core.app.post('/api/hearth/asks/:id/draw', (c) => {
    return c.json(drawConcordLot(c.req.param('id'), c.get('actor')))
  })
  core.app.post('/api/hearth/asks/:id/salon', async (c) => {
    const actor = c.get('actor')
    const me = requireWriterPerson(actor)
    const meLow = me.username.toLowerCase()
    const id = c.req.param('id')
    const r: any = core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id)
    if (!r || !askVisibleTo(r, meLow)) throw new ToolError('Concord not found.', 404)
    const ask = rowToAsk(r, meLow)
    if (ask.kind !== 'concord' || ask.state !== 'sealed' || ask.outcome?.kind !== 'split') {
      throw new ToolError('The Salon can only be appealed to on a sealed split Concord.', 409)
    }
    const salonFn = core.services.talent?.salon
    if (!salonFn) {
      throw new ToolError('The Forum Salon is not available right now.', 503)
    }
    const verdict = await salonFn(ask)
    core.db.prepare('UPDATE hearth_asks SET salon = ? WHERE id = ?').run(JSON.stringify(verdict), id)
    const audience = [String(r.from_user), ...(r.to_user ? [String(r.to_user)] : [])]
    core.scroll.append({
      type: 'hearth.concord.salon',
      actor,
      summary: `${me.name} appealed split Concord “${ask.question}” to the Salon: ${verdict.headline}`,
      data: { id, cast: verdict.cast.map((p: { id: string }) => p.id), headline: verdict.headline, audience },
    })
    return c.json(rowToAsk(core.db.prepare('SELECT * FROM hearth_asks WHERE id = ?').get(id), meLow))
  })
  core.app.delete('/api/hearth/asks/:id', (c) => {
    withdrawAsk(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.post('/api/hearth/parcels', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(sendParcel(body ?? {}, c.get('actor')), 201)
  })
  core.app.post('/api/hearth/parcels/:id/open', (c) => {
    return c.json(openParcel(c.req.param('id'), c.get('actor')))
  })
  core.app.post('/api/hearth/parcels/:id/react', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(reactParcel(c.req.param('id'), body?.reaction, c.get('actor')))
  })
  core.app.delete('/api/hearth/parcels/:id', (c) => {
    deleteParcel(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.post('/api/hearth/lists', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(createList(body ?? {}, c.get('actor')), 201)
  })
  core.app.delete('/api/hearth/lists/:id', (c) => {
    deleteList(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })
  core.app.post('/api/hearth/lists/:id/items', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(addListItem(c.req.param('id'), body ?? {}, c.get('actor')), 201)
  })
  core.app.patch('/api/hearth/lists/:id/items/:itemId', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(updateListItem(c.req.param('id'), c.req.param('itemId'), body ?? {}, c.get('actor')))
  })
  core.app.delete('/api/hearth/lists/:id/items/:itemId', (c) => {
    removeListItem(c.req.param('id'), c.req.param('itemId'), c.get('actor'))
    return c.json({ ok: true })
  })
  core.app.post('/api/hearth/lists/:id/clear-done', (c) => {
    return c.json(clearDoneItems(c.req.param('id'), c.get('actor')))
  })

  core.app.post('/api/hearth/turns', async (c) => {
    const body = await c.req.json().catch(() => { throw new ToolError('Invalid JSON body', 400) })
    return c.json(createTurn(body ?? {}, c.get('actor')), 201)
  })
  core.app.post('/api/hearth/turns/:id/take', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    return c.json(takeTurn(c.req.param('id'), body ?? {}, c.get('actor')))
  })
  core.app.delete('/api/hearth/turns/:id', (c) => {
    deleteTurn(c.req.param('id'), c.get('actor'))
    return c.json({ ok: true })
  })

  core.app.post('/api/hearth/sparks', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    return c.json(sendSpark(body ?? {}, c.get('actor')), 201)
  })
  core.app.post('/api/hearth/sparks/seen', (c) => {
    return c.json(markSparksSeen(c.get('actor')))
  })

  // ── Tools (usable from both partners' Voice coordinators and the Command Palette) ──
  core.tools.register({
    name: 'hearth.view',
    plugin: 'hearth',
    description: 'Read the shared household Hearth: both partners’ status, open Partner Asks & blind Concords, Parcels, shared checklists, Whose Turn rituals, and recent Sparks.',
    palette: { title: 'View the Hearth', group: 'Hearth' },
    inputSchema: { type: 'object', properties: {} },
    handler: (_input, ctx) => view(ctx.actor),
  })

  core.tools.register({
    name: 'hearth.ask',
    plugin: 'hearth',
    description: 'Leave a Partner Ask decision card (2–6 options) for your partner on the Hearth and their Altar.',
    palette: { title: 'Ask your partner', group: 'Hearth' },
    inputSchema: {
      type: 'object',
      required: ['question', 'options'],
      properties: {
        question: { type: 'string', description: 'The question to ask your partner' },
        context: { type: 'string', description: 'Optional note or context' },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6 },
        to: { type: 'string', description: 'Optional partner username (defaults to your partner)' },
      },
    },
    handler: (input, ctx) => createAsk({ ...(input ?? {}), kind: 'ask' }, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.concord',
    plugin: 'hearth',
    description: 'Start a double-blind Two-Key Concord vote with your partner (2–6 options). Neither partner sees the other’s pick until both ballots are sealed.',
    palette: { title: 'Start a blind Concord vote', group: 'Hearth' },
    inputSchema: {
      type: 'object',
      required: ['question', 'options'],
      properties: {
        question: { type: 'string', description: 'What you are deciding together (for example dinner, movie, weekend plan)' },
        context: { type: 'string', description: 'Optional context' },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6 },
        to: { type: 'string', description: 'Optional partner username' },
      },
    },
    handler: (input, ctx) => createAsk({ ...(input ?? {}), kind: 'concord' }, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.parcel',
    plugin: 'hearth',
    description: 'Leave a wax-sealed Parcel (and optional time-locked capsule via unlockAt ISO timestamp) for your partner on their Altar & Hearth.',
    palette: { title: 'Send a sealed Parcel', group: 'Hearth' },
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', description: 'Inscription on the outside of the sealed envelope' },
        body: { type: 'string', description: 'Message inside the parcel (hidden until unlocked and opened)' },
        kind: { type: 'string', enum: ['letter', 'passage', 'note', 'artifact'] },
        unlockAt: { type: 'string', description: 'Optional future ISO timestamp before which the parcel stays locked' },
        ref: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['doc', 'note', 'artifact'] },
            id: { type: 'string' },
            title: { type: 'string' },
            section: { type: 'string' },
            quote: { type: 'string' },
          },
        },
        to: { type: 'string', description: 'Optional partner username' },
      },
    },
    handler: (input, ctx) => sendParcel(input ?? {}, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.lists',
    plugin: 'hearth',
    description: 'Read all shared household checklists (Baskets) and their items.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => readLists(),
  })

  core.tools.register({
    name: 'hearth.list.add',
    plugin: 'hearth',
    description: 'Add an item to a shared household checklist (creates the list if given a new list title like "Groceries").',
    palette: { title: 'Add to shared list', group: 'Hearth' },
    inputSchema: {
      type: 'object',
      required: ['list', 'text'],
      properties: {
        list: { type: 'string', description: 'List id or title (e.g. "Groceries", "Movies")' },
        text: { type: 'string', description: 'Item text' },
        note: { type: 'string', description: 'Optional short note or quantity' },
      },
    },
    handler: (input, ctx) => addListItem(String(input?.list ?? ''), { text: input?.text, note: input?.note }, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.list.toggle',
    plugin: 'hearth',
    description: 'Check or uncheck an item on a shared household checklist.',
    inputSchema: {
      type: 'object',
      required: ['list', 'item', 'done'],
      properties: {
        list: { type: 'string', description: 'List id or title' },
        item: { type: 'string', description: 'Item id' },
        done: { type: 'boolean' },
      },
    },
    handler: (input, ctx) => updateListItem(String(input?.list ?? ''), String(input?.item ?? ''), { done: Boolean(input?.done) }, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.turns',
    plugin: 'hearth',
    description: 'Read shared "Whose Turn" household rituals and who is up next.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => readTurns(),
  })

  core.tools.register({
    name: 'hearth.turn.take',
    plugin: 'hearth',
    description: 'Record that you took a turn on a shared household ritual (rotates nextUp to your partner).',
    inputSchema: {
      type: 'object',
      required: ['turn'],
      properties: {
        turn: { type: 'string', description: 'Turn ritual id or title' },
        note: { type: 'string', description: 'Optional short note (for example what movie you picked)' },
      },
    },
    handler: (input, ctx) => takeTurn(String(input?.turn ?? ''), { note: input?.note }, ctx.actor),
  })

  core.tools.register({
    name: 'hearth.spark',
    plugin: 'hearth',
    description: 'Send a gentle one-line Spark signal to your partner (for example "Thinking of you", "Heading home", "Tea is ready").',
    palette: { title: 'Send a Spark', group: 'Hearth' },
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['thinking', 'home', 'tea', 'thanks', 'note'] },
        message: { type: 'string', description: 'Short warm message' },
        to: { type: 'string', description: 'Optional partner username' },
      },
    },
    handler: (input, ctx) => sendSpark(input ?? {}, ctx.actor),
  })

  const service: HearthService = { view, hears, search, waitingCount }
  core.services.hearth = service
  return service
}
