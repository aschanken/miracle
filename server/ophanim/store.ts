// SQLite persistence for Ophanim: errands, errand_messages, errand_steps.
import type { Errand, ErrandDetail, ErrandMessage, ErrandState, Seal, WorkerKind } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import type { ErrandPorts } from './ports.ts'

export interface ErrandProgress {
  done: string[]
  doing: string
  next: string[]
  blocked?: string
  percent?: number
  at: string
}

export interface ErrandCommit {
  sha: string
  subject: string
  task?: string
}

export type OphanimErrand = Errand & {
  ports?: ErrandPorts
  progress?: ErrandProgress
}

export type OphanimErrandDetail = ErrandDetail & {
  ports?: ErrandPorts
  progress?: ErrandProgress
  commits: ErrandCommit[]
}

export interface ErrandRecord {
  errand: OphanimErrand
  baseBranch?: string
  wantRun: boolean
  pendingPetition?: string
  resumePrompt?: string
  commits?: ErrandCommit[]
}

export interface ErrandStep {
  id: number
  errand: string
  ts: string
  step: string
  detail?: Record<string, unknown>
}

export function migrateOphanim(core: Core): void {
  core.migrate(
    'ophanim.001',
    `CREATE TABLE errands (
       id TEXT PRIMARY KEY,
       project TEXT NOT NULL,
       title TEXT NOT NULL,
       node TEXT,
       worker TEXT NOT NULL,
       model TEXT,
       state TEXT NOT NULL,
       brief TEXT NOT NULL,
       branch TEXT,
       base_branch TEXT,
       worktree TEXT,
       summary TEXT,
       checklist_json TEXT NOT NULL,
       seal_json TEXT,
       budget_json TEXT NOT NULL,
       spent_json TEXT NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       want_run INTEGER NOT NULL DEFAULT 0,
       pending_petition TEXT,
       resume_prompt TEXT,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );
     CREATE INDEX errands_project ON errands(project, created_at);
     CREATE INDEX errands_state ON errands(state, created_at);
     CREATE TABLE errand_messages (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       errand TEXT NOT NULL,
       ts TEXT NOT NULL,
       role TEXT NOT NULL,
       kind TEXT NOT NULL,
       text TEXT NOT NULL,
       data_json TEXT
     );
     CREATE INDEX errand_messages_errand ON errand_messages(errand, id);
     CREATE TABLE errand_steps (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       errand TEXT NOT NULL,
       ts TEXT NOT NULL,
       step TEXT NOT NULL,
       detail_json TEXT
     );
     CREATE INDEX errand_steps_errand ON errand_steps(errand, id);`,
  )
  core.migrate(
    'ophanim.002',
    `ALTER TABLE errands ADD COLUMN port_first INTEGER;
     ALTER TABLE errands ADD COLUMN port_last INTEGER;
     ALTER TABLE errands ADD COLUMN progress_json TEXT;
     ALTER TABLE errands ADD COLUMN commits_json TEXT;`,
  )
  core.migrate('ophanim.003', 'ALTER TABLE errands ADD COLUMN removed_at TEXT;')
}

const TERMINAL_STATES = new Set<ErrandState>(['done', 'failed', 'stopped'])

function rowToRecord(r: any): ErrandRecord {
  const ports: ErrandPorts | undefined =
    r.port_first != null && r.port_last != null
      ? { first: Number(r.port_first), last: Number(r.port_last) }
      : undefined
  const progress: ErrandProgress | undefined = r.progress_json
    ? (JSON.parse(r.progress_json) as ErrandProgress)
    : undefined
  const commits: ErrandCommit[] | undefined = r.commits_json
    ? (JSON.parse(r.commits_json) as ErrandCommit[])
    : undefined

  const errand: OphanimErrand = {
    id: r.id,
    project: r.project,
    title: r.title,
    node: r.node ?? undefined,
    worker: r.worker as WorkerKind,
    model: r.model ?? undefined,
    state: r.state as ErrandState,
    brief: r.brief,
    branch: r.branch ?? undefined,
    worktree: r.worktree ?? undefined,
    summary: r.summary ?? undefined,
    checklist: JSON.parse(r.checklist_json),
    seal: r.seal_json ? (JSON.parse(r.seal_json) as Seal) : undefined,
    budget: JSON.parse(r.budget_json),
    spent: JSON.parse(r.spent_json),
    attempts: Number(r.attempts ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(r.removed_at ? { removedAt: r.removed_at } : {}),
    ...(ports ? { ports } : {}),
    ...(progress ? { progress } : {}),
  }
  return {
    errand,
    baseBranch: r.base_branch ?? undefined,
    wantRun: Boolean(r.want_run),
    pendingPetition: r.pending_petition ?? undefined,
    resumePrompt: r.resume_prompt ?? undefined,
    commits,
  }
}

function rowToMessage(r: any): ErrandMessage {
  return {
    id: Number(r.id),
    errand: r.errand,
    ts: r.ts,
    role: r.role,
    kind: r.kind,
    text: r.text,
    data: r.data_json ? JSON.parse(r.data_json) : undefined,
  }
}

export function createOphanimStore(core: Core) {
  return {
    insertErrand(input: {
      id: string
      project: string
      title: string
      node?: string
      worker: WorkerKind
      model?: string
      state: ErrandState
      brief: string
      budget: { tokens?: number; minutes?: number }
      wantRun: boolean
      ports?: ErrandPorts
    }): ErrandRecord {
      const ts = core.now()
      const spent = { tokens: 0, minutes: 0 }
      core.db.prepare(
        `INSERT INTO errands
           (id, project, title, node, worker, model, state, brief, checklist_json, budget_json, spent_json, attempts, want_run, port_first, port_last, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 0, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.project,
        input.title,
        input.node ?? null,
        input.worker,
        input.model ?? null,
        input.state,
        input.brief,
        JSON.stringify(input.budget),
        JSON.stringify(spent),
        input.wantRun ? 1 : 0,
        input.ports ? input.ports.first : null,
        input.ports ? input.ports.last : null,
        ts,
        ts,
      )
      return this.getRecord(input.id)!
    },

    getRecord(id: string): ErrandRecord | null {
      const r = core.db.prepare('SELECT * FROM errands WHERE id = ?').get(id)
      return r ? rowToRecord(r) : null
    },

    listRecords(filter: { project?: string; state?: string; wantRun?: boolean; order?: 'asc' | 'desc' } = {}): ErrandRecord[] {
      const where: string[] = []
      const args: any[] = []
      if (filter.project) { where.push('project = ?'); args.push(filter.project) }
      if (filter.state) { where.push('state = ?'); args.push(filter.state) }
      if (filter.wantRun !== undefined) { where.push('want_run = ?'); args.push(filter.wantRun ? 1 : 0) }
      const dir = filter.order === 'asc' ? 'ASC' : 'DESC'
      const sql = `SELECT * FROM errands ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at ${dir}, rowid ${dir}`
      return core.db.prepare(sql).all(...args).map(rowToRecord)
    },

    /** Off the lists, or back on them. `updatedAt` is left alone: nothing about the work changed. */
    setRemoved(id: string, removed: boolean): void {
      core.db.prepare('UPDATE errands SET removed_at = ? WHERE id = ?').run(removed ? core.now() : null, id)
    },

    updateErrand(
      id: string,
      patch: Partial<{
        worker: WorkerKind
        model: string | null
        state: ErrandState
        branch: string | null
        baseBranch: string | null
        worktree: string | null
        summary: string | null
        checklist: { text: string; done: boolean }[]
        seal: Seal | null
        budget: { tokens?: number; minutes?: number }
        spent: { tokens: number; minutes: number }
        attempts: number
        wantRun: boolean
        pendingPetition: string | null
        resumePrompt: string | null
        ports: ErrandPorts | null
        progress: ErrandProgress | null
        commits: ErrandCommit[] | null
      }>,
    ): ErrandRecord {
      const sets: string[] = []
      const args: any[] = []
      const setCol = (col: string, val: unknown) => { sets.push(`${col} = ?`); args.push(val) }

      if (patch.worker !== undefined) setCol('worker', patch.worker)
      if (patch.model !== undefined) setCol('model', patch.model)
      if (patch.state !== undefined) setCol('state', patch.state)
      if (patch.branch !== undefined) setCol('branch', patch.branch)
      if (patch.baseBranch !== undefined) setCol('base_branch', patch.baseBranch)
      if (patch.worktree !== undefined) setCol('worktree', patch.worktree)
      if (patch.summary !== undefined) setCol('summary', patch.summary)
      if (patch.checklist !== undefined) setCol('checklist_json', JSON.stringify(patch.checklist))
      if (patch.seal !== undefined) setCol('seal_json', patch.seal ? JSON.stringify(patch.seal) : null)
      if (patch.budget !== undefined) setCol('budget_json', JSON.stringify(patch.budget))
      if (patch.spent !== undefined) setCol('spent_json', JSON.stringify(patch.spent))
      if (patch.attempts !== undefined) setCol('attempts', patch.attempts)
      if (patch.wantRun !== undefined) setCol('want_run', patch.wantRun ? 1 : 0)
      if (patch.pendingPetition !== undefined) setCol('pending_petition', patch.pendingPetition)
      if (patch.resumePrompt !== undefined) setCol('resume_prompt', patch.resumePrompt)
      if (patch.ports !== undefined) {
        setCol('port_first', patch.ports ? patch.ports.first : null)
        setCol('port_last', patch.ports ? patch.ports.last : null)
      } else if (patch.state !== undefined && TERMINAL_STATES.has(patch.state)) {
        // Free port block automatically whenever an errand ends.
        setCol('port_first', null)
        setCol('port_last', null)
      }
      if (patch.progress !== undefined) {
        setCol('progress_json', patch.progress ? JSON.stringify(patch.progress) : null)
      }
      if (patch.commits !== undefined) {
        setCol('commits_json', patch.commits ? JSON.stringify(patch.commits) : null)
      }

      setCol('updated_at', core.now())
      args.push(id)
      core.db.prepare(`UPDATE errands SET ${sets.join(', ')} WHERE id = ?`).run(...args)
      return this.getRecord(id)!
    },

    listLivePortRanges(excludeErrandId?: string): ErrandPorts[] {
      const sql = excludeErrandId
        ? `SELECT port_first, port_last FROM errands WHERE port_first IS NOT NULL AND port_last IS NOT NULL AND state NOT IN ('done', 'failed', 'stopped') AND id != ?`
        : `SELECT port_first, port_last FROM errands WHERE port_first IS NOT NULL AND port_last IS NOT NULL AND state NOT IN ('done', 'failed', 'stopped')`
      const rows = excludeErrandId
        ? core.db.prepare(sql).all(excludeErrandId)
        : core.db.prepare(sql).all()
      return rows.map((r: any) => ({ first: Number(r.port_first), last: Number(r.port_last) }))
    },

    freeTerminalPorts(): void {
      core.db.prepare(
        `UPDATE errands SET port_first = NULL, port_last = NULL WHERE port_first IS NOT NULL AND state IN ('done', 'failed', 'stopped')`,
      ).run()
    },

    addMessage(
      errand: string,
      role: ErrandMessage['role'],
      kind: ErrandMessage['kind'],
      text: string,
      data?: Record<string, unknown>,
      emitScroll = true,
    ): ErrandMessage {
      const ts = core.now()
      const r = core.db.prepare(
        `INSERT INTO errand_messages (errand, ts, role, kind, text, data_json) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(errand, ts, role, kind, text, data ? JSON.stringify(data) : null)
      const msg: ErrandMessage = { id: Number(r.lastInsertRowid), errand, ts, role, kind, text, data }
      if (emitScroll) {
        const rec = this.getRecord(errand)
        const summary = `${role}: ${text.replace(/\s+/g, ' ').trim().slice(0, 140)}`
        core.scroll.append({
          type: 'errand.message',
          actor: role === 'you'
            ? { kind: 'you', id: core.sigil.primaryOwner() }
            : role === 'system'
              ? { kind: 'system', id: 'ophanim' }
              : { kind: 'agent', id: `${role}:${errand}`, name: role },
          project: rec?.errand.project,
          errand,
          summary,
          data: { id: msg.id, role, kind },
        })
      }
      return msg
    },

    updateMessage(id: number, text: string, data?: Record<string, unknown>): void {
      core.db.prepare('UPDATE errand_messages SET text = ?, data_json = ? WHERE id = ?').run(
        text,
        data ? JSON.stringify(data) : null,
        id,
      )
    },

    listMessages(errand: string): ErrandMessage[] {
      return core.db.prepare('SELECT * FROM errand_messages WHERE errand = ? ORDER BY id ASC').all(errand).map(rowToMessage)
    },

    addStep(errand: string, step: string, detail?: Record<string, unknown>): void {
      core.db.prepare(
        'INSERT INTO errand_steps (errand, ts, step, detail_json) VALUES (?, ?, ?, ?)',
      ).run(errand, core.now(), step, detail ? JSON.stringify(detail) : null)
    },

    listSteps(errand: string): ErrandStep[] {
      return core.db.prepare('SELECT * FROM errand_steps WHERE errand = ? ORDER BY id ASC').all(errand).map((r: any) => ({
        id: Number(r.id),
        errand: r.errand,
        ts: r.ts,
        step: r.step,
        detail: r.detail_json ? JSON.parse(r.detail_json) : undefined,
      }))
    },
  }
}

export type OphanimStore = ReturnType<typeof createOphanimStore>
