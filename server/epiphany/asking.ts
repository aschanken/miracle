// An agent asking for a page to be shared.
//
// Sharing puts a page on the public internet (or in front of someone else in the house), so only an owner does
// it. That left an agent with nothing to do but say "please press Share". Here it asks: the tool opens a card on
// the Altar naming the page, the version and how long, and the hub does it itself when an owner says yes.
// What was approved is one version: if the page has a newer one by then, nothing is opened and the agent is
// told to ask again, so a page cannot be swapped between the asking and the answer.
import type { Actor, NoteAccess, ScrollEvent } from '../../shared/types.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'
import type { ArtifactMeta, Ep } from './ep.ts'
import { latestOf, projectOf } from './ep.ts'

export const SHARE_ACTS = ['open', 'publish', 'close', 'people'] as const
export type ShareAct = (typeof SHARE_ACTS)[number]
const MAX_HOURS = 168

export interface LinkState { url: string; expiresAt: string; ready: boolean; version?: number; stale?: boolean }

export interface AskingDeps {
  link(id: string): LinkState | undefined
  defaultHours(): number
  open(meta: ArtifactMeta, hours: number, publish: boolean, actor: Actor): Promise<unknown>
  publish(meta: ArtifactMeta, actor: Actor): unknown
  close(meta: ArtifactMeta): void
  setPeople(id: string, people: unknown, actor: Actor): unknown
  people(actor: Actor): { username: string; name: string }[]
}

interface Ask { act: ShareAct; hours?: number; people?: { with: string; can: 'view' | 'edit' }[] }

const oneLine = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
/** Words an agent chose are shown as words: nothing in them becomes a link or a picture on the card. */
const plain = (s: string) => s.replace(/[\\`*_[\]()<>!#|~]/g, (c) => `\\${c}`)
const hoursText = (h: number) => (h === 1 ? '1 hour' : h % 24 === 0 && h >= 48 ? `${h / 24} days` : `${h} hours`)

export function registerAsking(ep: Ep, deps: AskingDeps): { dispose: () => void; doneElsewhere: (id: string, acts: ShareAct[], actor: Actor) => void } {
  const { core } = ep
  core.migrate(
    'epiphany.share-asks.001',
    `CREATE TABLE epiphany_share_asks (
       petition_id TEXT PRIMARY KEY,
       artifact_id TEXT NOT NULL,
       act TEXT NOT NULL,
       payload_json TEXT NOT NULL,
       version INTEGER NOT NULL,
       asked_by_json TEXT NOT NULL,
       state TEXT NOT NULL DEFAULT 'waiting',
       reason TEXT,
       created_at TEXT NOT NULL,
       settled_at TEXT
     );
     CREATE INDEX epiphany_share_asks_artifact ON epiphany_share_asks(artifact_id, created_at);`,
  )

  function parse(input: any, actor: Actor): Ask {
    const act = input?.do as ShareAct
    if (!SHARE_ACTS.includes(act)) throw new ToolError(`do is one of status, ${SHARE_ACTS.join(', ')}`, 400)
    if (act === 'open') {
      if (input.hours !== undefined && input.hours !== null && !(Number(input.hours) >= 1 && Number(input.hours) <= MAX_HOURS)) {
        throw new ToolError(`hours is between 1 and ${MAX_HOURS}`, 400)
      }
      return { act, hours: Math.round(Number(input.hours ?? deps.defaultHours())) }
    }
    if (act === 'people') {
      if (!Array.isArray(input.people)) throw new ToolError('people is a list of { with, can }: everyone who should have the page; an empty list takes it back from all', 400)
      const known = deps.people(actor)
      const people = input.people.map((p: any) => {
        const who = known.find((u) => u.username.toLowerCase() === String(p?.with ?? '').trim().toLowerCase())
        if (!who) throw new ToolError(`Nobody here is called "${oneLine(p?.with, 40)}". Accounts: ${known.map((u) => u.username).join(', ') || 'none'}`, 400)
        return { with: who.username, can: p?.can === 'edit' ? 'edit' as const : 'view' as const }
      })
      return { act, people }
    }
    return { act }
  }

  async function perform(meta: ArtifactMeta, ask: Ask, actor: Actor, publish = false): Promise<void> {
    if (ask.act === 'open') await deps.open(meta, ask.hours ?? deps.defaultHours(), publish, actor)
    else if (ask.act === 'publish') deps.publish(meta, actor)
    else if (ask.act === 'close') deps.close(meta)
    else deps.setPeople(meta.id, ask.people, actor)
  }

  function status(meta: ArtifactMeta) {
    const link = deps.link(meta.id)
    const rows = core.db.prepare('SELECT * FROM epiphany_share_asks WHERE artifact_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 5').all(meta.id) as any[]
    return {
      id: meta.id,
      title: meta.title,
      version: latestOf(meta),
      page: `/a/${meta.id}/`,
      link: link ?? null,
      people: meta.shared ?? [],
      asks: rows.map((r) => ({
        petition: r.petition_id, do: r.act, version: r.version, state: r.state, ...(r.reason ? { reason: r.reason } : {}), askedAt: r.created_at,
      })),
    }
  }

  function card(meta: ArtifactMeta, ask: Ask, why: string): { question: string; context: string; yes: string; consequence: string } {
    const title = oneLine(meta.title, 80)
    const v = latestOf(meta)
    const lines = [`[Look at the page](/a/${meta.id}/) (version ${v}).`]
    if (meta.trust === 'external') lines.push('It was written from text found outside the hub.')
    if (why) lines.push(`The agent says: ${plain(why)}`)
    let question: string, yes: string, consequence: string
    if (ask.act === 'open') {
      const already = deps.link(meta.id)
      question = already ? `Keep the outside link to "${title}" open for ${hoursText(ask.hours!)}?` : `Open an outside link to "${title}" for ${hoursText(ask.hours!)}?`
      yes = already ? 'Keep it open' : 'Open the link'
      consequence = 'Anyone with the address can read the page until it closes'
      lines.push(already
        ? 'Only the closing time moves; what the link shows stays as it is.'
        : 'The link shows this version, with its numbers as they are when you say yes. It closes by itself.')
      if (!already && meta.capabilities.includes('submit')) lines.push('The page has a form: what visitors send waits for you in its inbox.')
    } else if (ask.act === 'publish') {
      question = `Put version ${v} of "${title}" on its outside link?`
      yes = 'Publish it'
      consequence = 'People with the link see the new version and today\'s numbers'
    } else if (ask.act === 'close') {
      question = `Close the outside link to "${title}"?`
      yes = 'Close the link'
      consequence = 'The address stops working now'
    } else {
      const list = ask.people!
      question = list.length ? `Share "${title}" with ${list.map((p) => p.with).join(', ')}?` : `Stop sharing "${title}" with everyone here?`
      yes = list.length ? 'Share it' : 'Stop sharing'
      consequence = list.length ? list.map((p) => `${p.with} can ${p.can === 'edit' ? 'change' : 'read'} it`).join('; ') : 'Only you will have it'
      const losing = (meta.shared ?? []).filter((s) => !list.some((p) => p.with.toLowerCase() === s.with.toLowerCase())).map((s) => s.with)
      if (losing.length && list.length) lines.push(`This takes it back from ${losing.join(', ')}.`)
    }
    return { question, context: lines.join('\n\n'), yes, consequence }
  }

  async function share(input: any, actor: Actor, errand?: string) {
    // A status carries the outside address, which members are not shown; a person's own Voice counts as that person.
    const personal = voiceUserOf(actor)
    if (!isOwner(actor) && (actor.kind !== 'agent' || personal)) throw new ToolError('Only an owner, or an agent asking an owner, may share a page this way.', 403)
    const need: NoteAccess = isOwner(actor) ? 'owner' : 'edit'
    const meta = ep.guard(String(input?.id ?? ''), actor, need)
    if (input?.do === undefined || input.do === 'status') return status(meta)
    const ask = parse(input, actor)
    if ((ask.act === 'publish' || ask.act === 'close') && !deps.link(meta.id)) throw new ToolError('This page has no outside link open. Use do: "open".', 409)
    if (meta.archivedAt && ask.act === 'open') throw new ToolError('This page is archived. Take it out of the archive first (artifact.organize, archived: false).', 409)

    if (isOwner(actor)) {
      await perform(meta, ask, actor)
      doneElsewhere(meta.id, [ask.act], actor)
      return { state: 'done', ...status(ep.requireMeta(meta.id)) }
    }

    const payload = JSON.stringify(ask)
    const altar = core.services.altar
    if (!altar?.open) throw new ToolError('The Altar is not running, so nobody can be asked.', 503)
    // One card for one wish: asking again while it waits returns the card that is there.
    for (const w of core.db.prepare(`SELECT * FROM epiphany_share_asks WHERE artifact_id = ? AND act = ? AND state = 'waiting'`).all(meta.id, ask.act) as any[]) {
      if (w.payload_json === payload && w.version === latestOf(meta)) return { state: 'waiting', petition: w.petition_id, ...status(meta) }
      settle(w.petition_id, 'replaced')
      try { altar.withdraw?.(w.petition_id, JSON.parse(w.asked_by_json)) } catch { /* answered in the meantime */ }
    }
    const c = card(meta, ask, oneLine(input.why, 300))
    const pet = altar.open({
      project: projectOf(meta),
      errand,
      from: actor,
      question: c.question,
      context: c.context,
      options: [{ label: c.yes, consequence: c.consequence }, { label: 'Not now', consequence: 'Nothing changes' }],
      recommended: meta.trust === 'external' ? 1 : 0,
      // Once read outside it cannot be unread: this makes the card an owner's alone.
      undoable: false,
    })
    core.db.prepare('INSERT INTO epiphany_share_asks (petition_id, artifact_id, act, payload_json, version, asked_by_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(pet.id, meta.id, ask.act, payload, latestOf(meta), JSON.stringify(actor), core.now())
    return { state: 'waiting', petition: pet.id, ...status(meta) }
  }

  function settle(petition: string, state: string, reason?: string): void {
    core.db.prepare(`UPDATE epiphany_share_asks SET state = ?, reason = ?, settled_at = ? WHERE petition_id = ?`).run(state, reason ?? null, core.now(), petition)
  }
  const waiting = (petition: unknown): any => (typeof petition === 'string'
    ? core.db.prepare(`SELECT * FROM epiphany_share_asks WHERE petition_id = ? AND state = 'waiting'`).get(petition)
    : undefined)

  /** An owner did it themselves on the page: the card asking for the same thing has its answer. */
  function doneElsewhere(id: string, acts: ShareAct[], actor: Actor): void {
    if (!isOwner(actor)) return
    for (const w of core.db.prepare(`SELECT petition_id, act FROM epiphany_share_asks WHERE artifact_id = ? AND state = 'waiting'`).all(id) as any[]) {
      if (!acts.includes(w.act)) continue
      settle(w.petition_id, 'done', 'The owner did it themselves.')
      try { core.services.altar?.withdraw?.(w.petition_id, actor) } catch { /* answered in the meantime */ }
    }
  }

  const running = new Set<Promise<void>>()
  async function answered(ev: ScrollEvent): Promise<void> {
    const row = waiting(ev.data?.id)
    if (!row) return
    if (ev.data?.chosen !== 0) return settle(row.petition_id, 'declined')
    if (!isOwner(ev.actor)) return settle(row.petition_id, 'failed', 'Only an owner may share a page.')
    settle(row.petition_id, 'opening')
    const fail = (reason: string) => {
      settle(row.petition_id, 'failed', reason)
      core.scroll.append({ type: 'artifact.share.failed', actor: ev.actor, summary: `Nothing was shared: ${reason}`, data: { artifact: row.artifact_id, petition: row.petition_id, reason } })
    }
    try {
      const meta = ep.requireMeta(row.artifact_id)
      const ask = JSON.parse(row.payload_json) as Ask
      if ((ask.act === 'open' || ask.act === 'publish') && latestOf(meta) !== row.version) {
        return fail(`"${meta.title}" changed after the card was opened (version ${row.version} was approved, it is now version ${latestOf(meta)}). Ask again.`)
      }
      await perform(meta, ask, ev.actor)
      settle(row.petition_id, 'done')
    } catch (e: any) {
      fail(String(e?.message ?? e))
    }
  }
  const offAnswered = core.scroll.on('petition.answered', (ev: ScrollEvent) => {
    const p = answered(ev).catch((e) => console.error('[epiphany] a share that was approved did not go through', e))
    running.add(p)
    void p.finally(() => running.delete(p))
  })
  const offWithdrawn = core.scroll.on('petition.withdrawn', (ev: ScrollEvent) => { const row = waiting(ev.data?.id); if (row) settle(row.petition_id, 'withdrawn') })
  const offDismissed = core.scroll.on('petition.dismissed', (ev: ScrollEvent) => { const row = waiting(ev.data?.id); if (row) settle(row.petition_id, 'declined', typeof ev.data?.reply === 'string' ? oneLine(ev.data.reply, 300) : undefined) })
  // A hub stopped between the yes and the link: say so, rather than leave the agent waiting for good.
  core.db.prepare(`UPDATE epiphany_share_asks SET state = 'failed', reason = 'The hub restarted before this was finished. Ask again.' WHERE state = 'opening'`).run()

  core.services.epiphany.sharesSettled = async () => { while (running.size) await Promise.all([...running]) }

  core.tools.register({
    name: 'artifact.share',
    description: [
      'Share a page, or see how it is shared. `do`: "status" (default) shows the outside link, the people here who have it, and what became of earlier asks;',
      '"open" gives the page an address on the public internet for `hours` (1 to 168), or moves an open link\'s closing time;',
      '"publish" puts the newest version on an open link; "close" closes it; "people" sets who in this hub has the page ({ with: username, can: "view" | "edit" }, the whole list).',
      'From an agent every change becomes a card on the Altar for the owner, and the hub does it when they say yes: the answer is { state: "waiting", petition }. Tell the owner a card is waiting, and read "status" later for the address. Asking again does not hurry it.',
    ].join(' '),
    plugin: 'epiphany',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id' },
        do: { type: 'string', enum: ['status', ...SHARE_ACTS] },
        hours: { type: 'number', description: 'With open: how long the link stays open' },
        people: {
          type: 'array',
          items: { type: 'object', properties: { with: { type: 'string' }, can: { type: 'string', enum: ['view', 'edit'] } }, required: ['with'] },
          description: 'With people: everyone who should have the page',
        },
        why: { type: 'string', description: 'One sentence for the owner: who it is for and why' },
      },
      required: ['id'],
    },
    handler: (input, ctx) => share(input ?? {}, ctx.actor, ctx.errand),
  })

  return { dispose: () => { offAnswered(); offWithdrawn(); offDismissed() }, doneElsewhere }
}
