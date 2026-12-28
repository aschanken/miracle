// "While you were away": what happened on the hub, said as actions rather than as a log.
// The Scroll records every step (each Pulse refresh, each data file an artifact writes, each errand state change).
// A person coming back wants the outcomes: an errand finished, Cait shared a note, an automation ran three times.
// So this keeps only events that are actions, drops what the person did themselves, and folds repeats into one line.
import type { Actor, ScrollEvent } from '../../shared/types.ts'

/** Most lines the Altar shows. */
export const AWAY_LIMIT = 30

interface Line {
  key: string
  /** Newest event of the group: its id, time and links stand for the line. */
  head: ScrollEvent
  events: ScrollEvent[]
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const quoted = (summary: string): string | undefined => summary.match(/[“"]([^”"]+)[”"]/)?.[1]
const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const who = (a: Actor): string => a.name ?? a.id

function isSelf(e: ScrollEvent, viewer: Actor): boolean {
  return e.actor.kind === 'you' && viewer.kind === 'you' && e.actor.id.toLowerCase() === viewer.id.toLowerCase()
}

const ERRAND_STATES = new Set(['review_ready', 'done', 'failed', 'stopped', 'blocked'])
const ERRAND_WORDS: Record<string, string> = {
  review_ready: 'is ready for your review',
  done: 'finished',
  failed: 'failed',
  stopped: 'was stopped',
  blocked: 'is stuck and needs you',
}
const HEARTH_KEEP = new Set([
  'hearth.parcel.sent', 'hearth.spark', 'hearth.ask.opened', 'hearth.ask.answered', 'hearth.concord.opened',
  'hearth.concord.sealed', 'hearth.list.added', 'hearth.list.toggled', 'hearth.turn.taken', 'hearth.status',
])
const SHARED = new Set(['note.shared', 'library.doc.shared', 'artifact.person.shared'])

/** Which line an event belongs to, or undefined when it is not worth telling someone who was away. */
function keyOf(e: ScrollEvent, viewer: Actor): string | undefined {
  if (isSelf(e, viewer)) return undefined
  const t = e.type
  const d = e.data ?? {}
  if (t === 'errand.state') return ERRAND_STATES.has(String(d.to)) ? `errand:${e.errand ?? quoted(e.summary)}` : undefined
  if (t === 'errand.sealed' || t === 'errand.verified') return `errand:${e.errand ?? quoted(e.summary)}`
  if (t === 'automation.fired') return `auto:${str(d.rule) ?? quoted(e.summary)}`
  if (t === 'automation.tripped') return `auto-tripped:${str(d.rule) ?? e.id}`
  if (t === 'plugin.down' || t === 'plugin.recovered') return `plugin:${str(d.plugin) ?? e.actor.id}`
  if (SHARED.has(t)) return `${t}:${e.id}`
  if (t === 'note.reminder') return `reminder:${str(d.note) ?? e.id}`
  if (t === 'note.sent') return `sent:${e.actor.kind}:${e.actor.id}`
  if (t === 'petition.answered' || t === 'petition.dismissed') return `petition:${e.id}`
  if (t === 'artifact.created') return e.actor.kind === 'system' ? undefined : `art-new:${str(d.artifact) ?? e.id}`
  // A page an agent keeps working on: one line per page. Pages that rewrite themselves (the Pulse) never count.
  if (t === 'artifact.updated') return e.actor.kind === 'agent' && d.version != null && !d.living ? `art-upd:${str(d.artifact)}` : undefined
  if (t === 'artifact.submitted' || t === 'artifact.submission.waiting') return `art-sub:${t}:${str(d.artifact) ?? e.id}`
  if (t === 'library.marginalia.added') return `margin:${e.actor.id}:${str(d.doc)}`
  if (t === 'conv.message') return d.role === 'coordinator' || e.actor.kind === 'agent' ? `conv:${str(d.conv) ?? e.project ?? 'voice'}` : undefined
  if (HEARTH_KEEP.has(t)) {
    if (t === 'hearth.list.added' || t === 'hearth.list.toggled') return `${t}:${e.actor.id}:${str(d.list)}`
    if (t === 'hearth.status') return `${t}:${e.actor.id}`
    return `${t}:${e.id}`
  }
  // A codebase that was mapped is one line a project, however the reading went before it ended.
  if (t === 'code.reading.done' || (t.startsWith('code.reading.') && e.actor.kind === 'you')) return `mapped:${e.project}`
  // Maps, lists and resources: only what another person did, folded by person and project.
  const home = /^(code|todo|resource)\./.exec(t)
  if (home) return e.actor.kind === 'you' ? `home-${home[1]}:${e.actor.id}:${e.project}` : undefined
  return undefined
}

/** The one sentence a group of events becomes. */
function say(l: Line): string {
  const e = l.head
  const n = l.events.length
  const d = e.data ?? {}
  const t = e.type
  if (l.key.startsWith('errand:')) {
    const title = quoted(e.summary) ?? 'An errand'
    // Newest state wins: an errand that went to review and then finished just "finished".
    const stateEv = l.events.find((x) => x.type === 'errand.state' || x.type === 'errand.sealed')
    const to = stateEv ? (stateEv.type === 'errand.sealed' ? 'review_ready' : String(stateEv.data?.to)) : undefined
    const verified = l.events.find((x) => x.type === 'errand.verified')
    const verdict = str(verified?.data?.verdict)
    if (!to) return verified ? verified.summary : `Errand “${title}” moved on.`
    return `Errand “${title}” ${ERRAND_WORDS[to] ?? to}${verdict ? ` (checked: ${verdict})` : ''}.`
  }
  if (l.key.startsWith('auto:')) {
    const name = quoted(e.summary) ?? 'An automation'
    const failed = l.events.filter((x) => x.data?.status && !['executed', 'ok', 'opened', 'started'].includes(String(x.data.status))).length
    return `Automation “${name}” ran ${times(n)}${failed ? `, ${failed} without success` : ''}.`
  }
  if (l.key.startsWith('plugin:')) {
    const name = e.summary.match(/^Plugin (.+?) (?:is down|recovered)/)?.[1] ?? str(d.plugin) ?? 'A plugin'
    const wentDown = l.events.some((x) => x.type === 'plugin.down')
    if (t === 'plugin.recovered') return wentDown ? `Plugin ${name} went down and came back.` : `Plugin ${name} recovered.`
    return e.summary
  }
  if (t === 'note.sent') return n === 1 ? e.summary : `${plural(n, 'note')} sent in, the last “${str(d.title) ?? quoted(e.summary) ?? ''}”.`
  if (t === 'artifact.created') return `${who(e.actor)} made a new page, “${str(d.title) ?? quoted(e.summary) ?? 'untitled'}”.`
  if (t === 'artifact.updated') return `${who(e.actor)} updated “${str(d.title) ?? quoted(e.summary)}”${n > 1 ? ` (${plural(n, 'new version')})` : ''}.`
  if (t === 'artifact.submitted') return n === 1 ? e.summary : `${plural(n, 'submission')} on “${str(d.title) ?? quoted(e.summary)}”.`
  if (t === 'artifact.submission.waiting') return n === 1 ? e.summary : `${plural(n, 'outside submission')} waiting for approval on “${str(d.title) ?? quoted(e.summary)}”.`
  if (t === 'library.marginalia.added' && n > 1) return `${who(e.actor)} left ${plural(n, 'margin note')} in “${str(d.title) ?? quoted(e.summary)}”.`
  if (t === 'conv.message') {
    const speaker = e.summary.split(':')[0] || 'The Voice'
    return n === 1 ? e.summary : `${speaker} sent ${plural(n, 'message')}: ${e.summary.slice(speaker.length + 1).trim()}`
  }
  if (l.key.startsWith('home-')) {
    const where = str(d.name) ?? e.project ?? 'a project'
    if (n > 1) return `${who(e.actor)} made ${plural(n, 'change')} to ${t.startsWith('todo.') ? 'the to-do list' : t.startsWith('resource.') ? 'the resources' : 'the map'} of ${where}.`
    // These lines open with a verb ("Ticked off …"); a line about a check says who ran it well enough by itself.
    if (/^code\.(map|found)\./.test(t) || !t.startsWith('code.')) return `${who(e.actor)} ${e.summary.charAt(0).toLowerCase()}${e.summary.slice(1)}${/[.!?]$/.test(e.summary) ? '' : '.'}`
    return e.summary
  }
  if (t === 'hearth.list.added' && n > 1) {
    const list = e.summary.match(/ to (.+)\.$/)?.[1] ?? 'a list'
    return `${who(e.actor)} added ${plural(n, 'thing')} to ${list}.`
  }
  if (t === 'hearth.list.toggled' && n > 1) return `${who(e.actor)} ticked ${plural(n, 'item')} on a list.`
  return e.summary
}

/**
 * Turn raw Scroll events (newest first) into the away summary: one line per action, newest first.
 * Each line is the group's newest event with its summary rewritten and `data.count` set, so the
 * web feed keeps its links (errand, note, page) without knowing about grouping.
 */
export function awayLines(events: ScrollEvent[], viewer: Actor, hears: (e: ScrollEvent) => boolean = () => true, limit = AWAY_LIMIT): ScrollEvent[] {
  const groups = new Map<string, Line>()
  for (const e of events) {
    const key = keyOf(e, viewer)
    if (!key || !hears(e)) continue
    const g = groups.get(key)
    if (g) g.events.push(e)
    else groups.set(key, { key, head: e, events: [e] })
  }
  const lines: ScrollEvent[] = []
  for (const g of groups.values()) {
    lines.push({ ...g.head, summary: say(g), data: { ...(g.head.data ?? {}), count: g.events.length } })
    if (lines.length >= limit) break
  }
  return lines
}
