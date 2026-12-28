// Snapshot filename parsing and daily/weekly retention pruning.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const SNAPSHOT_RE = /^miracle-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\.tar\.gz(\.enc)?$/

export interface ParsedSnapshot {
  name: string
  baseName: string
  encrypted: boolean
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dayKey: string
  weekKey: string
  sortKey: string
}

function isoWeekKey(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day))
  const dow = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dow)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export function parseSnapshotName(name: string): ParsedSnapshot | null {
  const m = SNAPSHOT_RE.exec(name)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const encrypted = Boolean(m[6])
  const baseName = encrypted ? name.slice(0, -4) : name
  return {
    name,
    baseName,
    encrypted,
    year,
    month,
    day,
    hour,
    minute,
    dayKey: `${m[1]}-${m[2]}-${m[3]}`,
    weekKey: isoWeekKey(year, month, day),
    sortKey: `${m[1]}-${m[2]}-${m[3]}-${m[4]}${m[5]}`,
  }
}

export function formatSnapshotName(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `miracle-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.tar.gz`
}

/**
 * Choose which snapshot filenames to delete given daily and weekly retention counts.
 * Keeps the newest snapshot for each of the `keepDaily` most recent distinct days,
 * union the newest snapshot for each of the `keepWeekly` most recent distinct ISO weeks.
 */
export function selectPrunable(names: string[], keepDaily: number, keepWeekly: number): string[] {
  const parsed = names
    .map(parseSnapshotName)
    .filter((p): p is ParsedSnapshot => p !== null)
    .sort((a, b) => b.sortKey.localeCompare(a.sortKey) || a.name.localeCompare(b.name))

  const keep = new Set<string>()
  const keptDays = new Set<string>()
  const keptWeeks = new Set<string>()

  for (const s of parsed) {
    if (keptDays.size < keepDaily && !keptDays.has(s.dayKey)) {
      keptDays.add(s.dayKey)
      keep.add(s.name)
    }
    if (keptWeeks.size < keepWeekly && !keptWeeks.has(s.weekKey)) {
      keptWeeks.add(s.weekKey)
      keep.add(s.name)
    }
  }

  return parsed.filter((s) => !keep.has(s.name)).map((s) => s.name)
}

/** Delete prunable snapshots (and their .sha256 sidecars) from a directory. Never touches unrelated files. */
export function pruneDir(dir: string, keepDaily: number, keepWeekly: number): string[] {
  if (!dir || !existsSync(dir)) return []
  let files: string[]
  try { files = readdirSync(dir) } catch { return [] }
  const drop = selectPrunable(files, Math.max(1, keepDaily), Math.max(0, keepWeekly))
  const removed: string[] = []
  for (const name of drop) {
    try {
      rmSync(join(dir, name), { force: true })
      rmSync(join(dir, `${name}.sha256`), { force: true })
      removed.push(name)
    } catch { /* leave locked files for the next round */ }
  }
  return removed
}
