// The Scroll: one append-only log. The bus is whoever reads the tail; the audit trail is a query.
import type { Actor, ScrollEvent } from '../../shared/types.ts'
import { db, migrate, now } from './db.ts'

migrate(
  'scroll.001',
  `CREATE TABLE scroll (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     ts TEXT NOT NULL, type TEXT NOT NULL,
     actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, actor_name TEXT,
     project TEXT, errand TEXT, summary TEXT NOT NULL, data TEXT);
   CREATE INDEX scroll_type ON scroll(type);
   CREATE INDEX scroll_project ON scroll(project, id);
   CREATE INDEX scroll_errand ON scroll(errand, id);`,
)

export const SYSTEM: Actor = { kind: 'system', id: 'miracle' }

export interface AppendInput {
  type: string
  actor?: Actor
  project?: string
  errand?: string
  summary: string
  data?: Record<string, unknown>
}
type Listener = (e: ScrollEvent) => void
const listeners = new Set<{ pattern: string; fn: Listener }>()

const ins = db.prepare(
  `INSERT INTO scroll (ts,type,actor_kind,actor_id,actor_name,project,errand,summary,data)
   VALUES (?,?,?,?,?,?,?,?,?)`,
)

function row(r: any): ScrollEvent {
  return {
    id: r.id,
    ts: r.ts,
    type: r.type,
    actor: { kind: r.actor_kind, id: r.actor_id, name: r.actor_name ?? undefined },
    project: r.project ?? undefined,
    errand: r.errand ?? undefined,
    summary: r.summary,
    data: r.data ? JSON.parse(r.data) : undefined,
  }
}

const matches = (pattern: string, type: string) =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)))

export const scroll = {
  append(e: AppendInput): ScrollEvent {
    const actor = e.actor ?? SYSTEM
    const ts = now()
    const r = ins.run(
      ts, e.type, actor.kind, actor.id, actor.name ?? null,
      e.project ?? null, e.errand ?? null, e.summary, e.data ? JSON.stringify(e.data) : null,
    )
    const ev: ScrollEvent = { id: Number(r.lastInsertRowid), ts, type: e.type, actor, project: e.project, errand: e.errand, summary: e.summary, data: e.data }
    for (const l of listeners) {
      if (!matches(l.pattern, ev.type)) continue
      // Listeners never break the writer.
      try { l.fn(ev) } catch (err) { console.error('[scroll] listener failed', ev.type, err) }
    }
    return ev
  },
  /** Subscribe to a type, a 'prefix.*', or '*'. Returns unsubscribe. */
  on(pattern: string, fn: Listener): () => void {
    const l = { pattern, fn }
    listeners.add(l)
    return () => listeners.delete(l)
  },
  query(q: { after?: number; before?: number; limit?: number; project?: string; errand?: string; type?: string; since?: string } = {}): ScrollEvent[] {
    const where: string[] = []
    const args: any[] = []
    if (q.after != null) { where.push('id > ?'); args.push(q.after) }
    if (q.before != null) { where.push('id < ?'); args.push(q.before) }
    if (q.project) { where.push('project = ?'); args.push(q.project) }
    if (q.errand) { where.push('errand = ?'); args.push(q.errand) }
    if (q.since) { where.push('ts >= ?'); args.push(q.since) }
    if (q.type) {
      if (q.type.endsWith('.*')) { where.push('type LIKE ?'); args.push(q.type.slice(0, -1) + '%') }
      else { where.push('type = ?'); args.push(q.type) }
    }
    const sql = `SELECT * FROM scroll ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`
    args.push(Math.min(q.limit ?? 100, 1000))
    return db.prepare(sql).all(...args).map(row)
  },
}
export type Scroll = typeof scroll
