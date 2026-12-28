// Altar: petitions (decision cards), digest of person-relevant Scroll events, and the Altar home view.
import type { Actor, AltarView, Petition, PetitionOption, ScrollEvent } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'
import { awayLines } from './away.ts'

const MAX_REPLY = 8000

export type OpenPetitionInput = Omit<Petition, 'id' | 'state' | 'createdAt' | 'chosen' | 'answeredAt'> & { forUser?: string }

export interface AltarService {
  open(p: OpenPetitionInput): Petition
  get(id: string, actor?: Actor): Petition | null
  list(filter?: { state?: string; project?: string }, actor?: Actor): Petition[]
  answer(id: string, chosen: number, actor: Actor): Promise<Petition>
  /** Put a card down without choosing. Nothing it offered is approved; the words, if any, go to whoever raised it. */
  dismiss(id: string, reply: string | undefined, actor: Actor): Promise<Petition>
  withdraw(id: string, actor: Actor): Petition
  waitFor(id: string): Promise<Petition>
  hears(e: ScrollEvent, actor: Actor): boolean
}

function rowToPetition(r: any): Petition {
  return {
    id: r.id,
    project: r.project ?? undefined,
    errand: r.errand ?? undefined,
    from: { kind: r.from_kind, id: r.from_id, name: r.from_name ?? undefined },
    question: r.question,
    context: r.context ?? undefined,
    options: JSON.parse(r.options_json) as PetitionOption[],
    recommended: r.recommended,
    undoable: Boolean(r.undoable),
    state: r.state,
    chosen: r.chosen == null ? undefined : Number(r.chosen),
    reply: r.reply ?? undefined,
    createdAt: r.created_at,
    answeredAt: r.answered_at ?? undefined,
  }
}

export function register(core: Core): void {
  core.migrate(
    'altar.001',
    `CREATE TABLE petitions (
       id TEXT PRIMARY KEY,
       project TEXT,
       errand TEXT,
       from_kind TEXT NOT NULL,
       from_id TEXT NOT NULL,
       from_name TEXT,
       question TEXT NOT NULL,
       context TEXT,
       options_json TEXT NOT NULL,
       recommended INTEGER NOT NULL,
       undoable INTEGER NOT NULL,
       state TEXT NOT NULL,
       chosen INTEGER,
       created_at TEXT NOT NULL,
       answered_at TEXT
     );
     CREATE INDEX petitions_state ON petitions(state, created_at);
     CREATE INDEX petitions_project ON petitions(project, state);
     CREATE TABLE altar_meta (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL
     );`,
  )

  core.migrate(
    'altar.002',
    `ALTER TABLE petitions ADD COLUMN for_user TEXT;`,
  )

  core.migrate(
    'altar.003',
    `ALTER TABLE petitions ADD COLUMN reply TEXT;`,
  )

  function primaryOwnerUsername(): string | undefined {
    try {
      const users = core.sigil.users.list()
      const firstOwner = users.find((u) => u.role === 'owner' && !u.disabled)
      return firstOwner?.username
    } catch {
      return undefined
    }
  }

  function petitionVisibleTo(r: any, actor?: Actor): boolean {
    if (!actor) return true
    const forUser = typeof r.for_user === 'string' && r.for_user.trim() ? r.for_user.trim().toLowerCase() : undefined
    const vUser = voiceUserOf(actor)?.toLowerCase()
    if (forUser) {
      if (actor.kind === 'you') return actor.id.toLowerCase() === forUser
      if (vUser) return vUser === forUser
      return false
    }
    if (isOwner(actor) || actor.kind === 'system') return true
    if (actor.kind === 'agent') return !vUser
    // Non-owner signed-in person: only undoable petitions on shared projects.
    if (!r.undoable) return false
    if (r.project && core.services.ladder?.canAccess) {
      return Boolean(core.services.ladder.canAccess(String(r.project), actor))
    }
    return false
  }
  // In-memory waiters: intentionally ephemeral (callers re-read DB state on restart).
  const waiters = new Map<string, Set<(p: Petition) => void>>()

  function notifyWaiters(p: Petition): void {
    const set = waiters.get(p.id)
    if (!set) return
    waiters.delete(p.id)
    for (const fn of set) {
      try { fn(p) } catch { /* ignore listener failure */ }
    }
  }

  function getMeta(key: string): string | undefined {
    const r: any = core.db.prepare('SELECT value FROM altar_meta WHERE key = ?').get(key)
    return r?.value
  }

  function setMeta(key: string, value: string): void {
    core.db.prepare('INSERT OR REPLACE INTO altar_meta (key, value) VALUES (?, ?)').run(key, value)
  }

  function get(id: string, actor?: Actor): Petition | null {
    const r = core.db.prepare('SELECT * FROM petitions WHERE id = ?').get(id)
    if (!r || !petitionVisibleTo(r, actor)) return null
    return rowToPetition(r)
  }

  function list(filter: { state?: string; project?: string } = {}, actor?: Actor): Petition[] {
    const where: string[] = []
    const args: any[] = []
    if (filter.state) { where.push('state = ?'); args.push(filter.state) }
    if (filter.project) { where.push('project = ?'); args.push(filter.project) }
    const sql = `SELECT * FROM petitions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at ASC, rowid ASC`
    return (core.db.prepare(sql).all(...args) as any[])
      .filter((r) => petitionVisibleTo(r, actor))
      .map(rowToPetition)
  }

  function open(p: OpenPetitionInput): Petition {
    if (!p || typeof p.question !== 'string' || !p.question.trim()) {
      throw new ToolError('Petition question is required', 400)
    }
    if (!Array.isArray(p.options) || p.options.length < 2 || p.options.length > 4) {
      throw new ToolError('Petition must have between 2 and 4 options', 400)
    }
    const cleanOptions: PetitionOption[] = p.options.map((o, idx) => {
      if (!o || typeof o.label !== 'string' || !o.label.trim()) {
        throw new ToolError(`Option ${idx} must have a non-empty label`, 400)
      }
      return o.consequence != null ? { label: o.label.trim(), consequence: String(o.consequence) } : { label: o.label.trim() }
    })
    if (!Number.isInteger(p.recommended) || p.recommended < 0 || p.recommended >= cleanOptions.length) {
      throw new ToolError(`recommended index must be an integer between 0 and ${cleanOptions.length - 1}`, 400)
    }
    if (!p.from || !p.from.kind || !p.from.id) {
      throw new ToolError('Petition from actor is required', 400)
    }

    const id = core.uid('pet')
    const createdAt = core.now()
    const undoable = Boolean(p.undoable)
    const forUser = (p.forUser?.trim() || voiceUserOf(p.from)) ?? null

    core.db.prepare(
      `INSERT INTO petitions
         (id, project, errand, from_kind, from_id, from_name, question, context, options_json, recommended, undoable, state, created_at, for_user)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(
      id,
      p.project ?? null,
      p.errand ?? null,
      p.from.kind,
      p.from.id,
      p.from.name ?? null,
      p.question.trim(),
      p.context ?? null,
      JSON.stringify(cleanOptions),
      p.recommended,
      undoable ? 1 : 0,
      createdAt,
      forUser,
    )

    const petition: Petition = {
      id,
      project: p.project,
      errand: p.errand,
      from: p.from,
      question: p.question.trim(),
      context: p.context,
      options: cleanOptions,
      recommended: p.recommended,
      undoable,
      state: 'open',
      createdAt,
    }

    core.scroll.append({
      type: 'petition.opened',
      actor: p.from,
      project: p.project,
      errand: p.errand,
      summary: `Petition opened: ${petition.question}`,
      data: { id, undoable, options: cleanOptions.map((o) => o.label), ...(forUser ? { audience: [forUser] } : {}) },
    })

    return petition
  }

  /** The open petition this person may settle, or the reason they may not. */
  function settleable(id: string, actor: Actor): Petition {
    if (actor.kind !== 'you' || actor.role === 'viewer') {
      throw new ToolError('Only you may answer a petition.', 403)
    }
    const rawRow: any = core.db.prepare('SELECT * FROM petitions WHERE id = ?').get(id)
    if (!rawRow) throw new ToolError(`Petition ${id} not found`, 404)
    const existing = rowToPetition(rawRow)
    // A member may steer work that can be undone. What cannot be undone waits for an owner.
    if (!existing.undoable && !isOwner(actor)) {
      throw new ToolError('This cannot be undone, so only an owner may answer it.', 403)
    }
    if (!petitionVisibleTo(rawRow, actor)) {
      throw new ToolError(`Petition ${id} not found`, 404)
    }
    if (existing.state !== 'open') {
      throw new ToolError(`Petition ${id} is already ${existing.state}`, 409)
    }
    return existing
  }

  async function record(p: Petition, answer: string): Promise<void> {
    if (!p.project || !core.services.ladder?.appendDecision) return
    try {
      await core.services.ladder.appendDecision(p.project, { ts: p.answeredAt, question: p.question, answer, petition: p.id })
    } catch (err) {
      console.error('[altar] ladder.appendDecision failed', err)
    }
  }

  async function answer(id: string, chosen: number, actor: Actor): Promise<Petition> {
    const existing = settleable(id, actor)
    if (!Number.isInteger(chosen) || chosen < 0 || chosen >= existing.options.length) {
      throw new ToolError(`chosen must be an integer between 0 and ${existing.options.length - 1}`, 400)
    }

    const answeredAt = core.now()
    const res = core.db.prepare(
      `UPDATE petitions SET state = 'answered', chosen = ?, answered_at = ? WHERE id = ? AND state = 'open'`,
    ).run(chosen, answeredAt, id)
    if (res.changes === 0) {
      throw new ToolError(`Petition ${id} is already closed`, 409)
    }

    const updated: Petition = { ...existing, state: 'answered', chosen, answeredAt }
    const chosenOption = existing.options[chosen]

    core.scroll.append({
      type: 'petition.answered',
      actor,
      project: updated.project,
      errand: updated.errand,
      summary: `Answered "${updated.question}": ${chosenOption.label}`,
      data: { id: updated.id, chosen, label: chosenOption.label, actorRole: actor.role ?? 'owner', from: existing.from.id },
    })

    await record(updated, chosenOption.label)

    notifyWaiters(updated)
    return updated
  }

  async function dismiss(id: string, rawReply: string | undefined, actor: Actor): Promise<Petition> {
    const existing = settleable(id, actor)
    const reply = rawReply?.trim() || undefined
    if (reply && reply.length > MAX_REPLY) throw new ToolError(`Keep the reply under ${MAX_REPLY} characters.`, 400)

    const answeredAt = core.now()
    const res = core.db.prepare(
      `UPDATE petitions SET state = 'dismissed', reply = ?, answered_at = ? WHERE id = ? AND state = 'open'`,
    ).run(reply ?? null, answeredAt, id)
    if (res.changes === 0) {
      throw new ToolError(`Petition ${id} is already closed`, 409)
    }

    const updated: Petition = { ...existing, state: 'dismissed', answeredAt, ...(reply ? { reply } : {}) }
    // Its own event, never `petition.answered`: a listener that only knows answers can not mistake it for a yes.
    core.scroll.append({
      type: 'petition.dismissed',
      actor,
      project: updated.project,
      errand: updated.errand,
      summary: `Dismissed "${updated.question}"${reply ? `: ${reply.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`,
      data: { id: updated.id, from: existing.from.id, ...(reply ? { reply } : {}) },
    })
    // Words are a decision worth keeping. Putting a card down in silence is not.
    if (reply) await record(updated, `None of the options. ${reply}`)

    notifyWaiters(updated)
    return updated
  }

  function withdraw(id: string, actor: Actor): Petition {
    const rawRow: any = core.db.prepare('SELECT * FROM petitions WHERE id = ?').get(id)
    if (!rawRow) throw new ToolError(`Petition ${id} not found`, 404)
    const existing = rowToPetition(rawRow)
    const isAsker = actor.kind === existing.from.kind && actor.id === existing.from.id
    if (!existing.undoable && !isOwner(actor) && !isAsker) {
      throw new ToolError('Only an owner or the petitioner may withdraw an owner-gated petition.', 403)
    }
    if (!isAsker && !petitionVisibleTo(rawRow, actor)) {
      throw new ToolError(`Petition ${id} not found`, 404)
    }
    if (existing.state !== 'open') {
      throw new ToolError(`Petition ${id} is already ${existing.state}`, 409)
    }
    const answeredAt = core.now()
    const res = core.db.prepare(
      `UPDATE petitions SET state = 'withdrawn', answered_at = ? WHERE id = ? AND state = 'open'`,
    ).run(answeredAt, id)
    if (res.changes === 0) {
      throw new ToolError(`Petition ${id} is already closed`, 409)
    }

    const updated: Petition = { ...existing, state: 'withdrawn', answeredAt }
    core.scroll.append({
      type: 'petition.withdrawn',
      actor,
      project: updated.project,
      errand: updated.errand,
      summary: `Petition withdrawn: ${updated.question}`,
      data: { id: updated.id },
    })

    notifyWaiters(updated)
    return updated
  }

  function waitFor(id: string): Promise<Petition> {
    const existing = get(id)
    if (!existing) return Promise.reject(new ToolError(`Petition ${id} not found`, 404))
    if (existing.state !== 'open') return Promise.resolve(existing)
    return new Promise<Petition>((resolve) => {
      let set = waiters.get(id)
      if (!set) { set = new Set(); waiters.set(id, set) }
      set.add(resolve)
    })
  }

  function hears(e: ScrollEvent, actor: Actor): boolean {
    const audience = e.data?.audience
    if (Array.isArray(audience) && actor.kind === 'you') {
      return audience.some((a) => String(a).toLowerCase() === actor.id.toLowerCase())
    }
    const petId = typeof e.data?.id === 'string' ? e.data.id : undefined
    if (petId) {
      const r = core.db.prepare('SELECT * FROM petitions WHERE id = ?').get(petId)
      if (r) return petitionVisibleTo(r, actor)
    }
    return isOwner(actor)
  }

  function digestMetaKeys(actor: Actor): { sinceKey: string; afterKey: string } {
    if (actor.kind === 'you') {
      const prim = primaryOwnerUsername()
      if (prim && actor.id.toLowerCase() !== prim.toLowerCase()) {
        const u = actor.id.toLowerCase()
        return { sinceKey: `digest_since:${u}`, afterKey: `digest_after_id:${u}` }
      }
    }
    return { sinceKey: 'digest_since', afterKey: 'digest_after_id' }
  }

  const service: AltarService = { open, get, list, answer, dismiss, withdraw, waitFor, hears }
  core.services.altar = service

  // Routes
  core.app.get('/api/altar', async (c) => {
    const actor = c.get('actor')
    const owner = isOwner(actor)
    const petitions = list({ state: 'open' }, actor)
    const allReviews = await Promise.resolve(core.services.ophanim?.list?.({ state: 'review_ready' }) ?? [])
    const reviews = owner
      ? allReviews
      : allReviews.filter((e: any) => e?.project && core.services.ladder?.canAccess?.(e.project, actor))

    const { sinceKey, afterKey } = digestMetaKeys(actor)
    const since = getMeta(sinceKey) ?? new Date(Date.now() - 86_400_000).toISOString()
    const afterIdRaw = getMeta(afterKey)
    const afterId = afterIdRaw != null ? Number(afterIdRaw) : undefined

    const rawEvents = core.scroll.query(
      afterId != null ? { after: afterId, limit: 1000 } : { since, limit: 1000 },
    )
    const scrollHears = core.services.scrollHears as ((ev: ScrollEvent, a: Actor) => boolean) | undefined
    const lines = awayLines(rawEvents, actor, (ev) => !scrollHears || scrollHears(ev, actor))
    const watchtowers = owner ? await core.watch.all() : []

    const view: AltarView = {
      petitions,
      reviews,
      digest: { since, lines },
      watchtowers,
    }
    return c.json(view)
  })

  core.app.post('/api/altar/seen', (c) => {
    const actor = c.get('actor')
    const { sinceKey, afterKey } = digestMetaKeys(actor)
    const ts = core.now()
    const latest = core.scroll.query({ limit: 1 })[0]
    setMeta(sinceKey, ts)
    setMeta(afterKey, String(latest?.id ?? 0))
    return c.json({ ok: true })
  })

  core.app.get('/api/petitions', (c) => {
    const state = c.req.query('state')
    const project = c.req.query('project')
    return c.json(list({ state: state || undefined, project: project || undefined }, c.get('actor')))
  })

  core.app.post('/api/petitions/:id/answer', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body.chosen !== 'number') {
      throw new ToolError('chosen option index is required', 400)
    }
    const p = await answer(c.req.param('id'), body.chosen, c.get('actor'))
    return c.json(p)
  })

  core.app.post('/api/petitions/:id/dismiss', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    if (body?.reply !== undefined && body.reply !== null && typeof body.reply !== 'string') {
      throw new ToolError('reply must be text', 400)
    }
    return c.json(await dismiss(c.req.param('id'), body?.reply ?? undefined, c.get('actor')))
  })

  core.app.post('/api/petitions/:id/withdraw', (c) => {
    const p = withdraw(c.req.param('id'), c.get('actor'))
    return c.json(p)
  })

  // Tool: petition.open
  core.tools.register({
    name: 'petition.open',
    description: 'Open a Petition decision card asking the owner to choose between 2 to 4 options.',
    plugin: 'altar',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'One short question in everyday words, under 20 words; the owner has not seen the work' },
        context: { type: 'string', description: 'Optional markdown, at most three short sentences or a short list: what this is about, why it came up, what hangs on it. Explain any technical term' },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'A few plain words' },
              consequence: { type: 'string', description: 'One plain line: what happens if this is chosen' },
            },
            required: ['label'],
          },
        },
        recommended: { type: 'integer', minimum: 0, description: '0-based index of the recommended option' },
        undoable: { type: 'boolean', description: 'false if the action cannot be undone and the asker is waiting' },
        project: { type: 'string' },
        errand: { type: 'string' },
      },
      required: ['question', 'options'],
    },
    handler(input, ctx) {
      return open({
        project: input.project ?? ctx.project,
        errand: input.errand ?? ctx.errand,
        from: ctx.actor,
        question: input.question,
        context: input.context,
        options: input.options,
        recommended: input.recommended ?? 0,
        undoable: input.undoable ?? true,
      })
    },
  })
}
