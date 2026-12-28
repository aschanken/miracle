import { DatabaseSync } from 'node:sqlite'
import { config, ensureDir } from './config.ts'
import { join } from 'node:path'

ensureDir()
export const db = new DatabaseSync(join(config.dataDir, 'miracle.db'))
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;')
db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL)')

/** Run a named migration once. Modules own their tables; prefix names with the module, e.g. 'orison.001'. */
export function migrate(name: string, sql: string): void {
  const done = db.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(name)
  if (done) return
  db.exec('BEGIN')
  try {
    db.exec(sql)
    db.prepare('INSERT INTO _migrations (name, at) VALUES (?, ?)').run(name, new Date().toISOString())
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export const now = () => new Date().toISOString()
export const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
