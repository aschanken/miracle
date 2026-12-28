// Simple schedule evaluation (`every: "<n>m|h|d"` or `at: "HH:MM"` with optional weekdays).
import { parseAtTime, parseEveryMs, WEEKDAY_NAMES, type AutomationRule, type Weekday } from './rules.ts'

function sameLocalMinute(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate() &&
    a.getHours() === b.getHours() &&
    a.getMinutes() === b.getMinutes()
  )
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** Check whether a Date falls on one of the configured weekdays (local time). */
export function matchesWeekday(date: Date, weekdays?: Weekday[]): boolean {
  if (!weekdays || weekdays.length === 0) return true
  const day = WEEKDAY_NAMES[date.getDay()]
  return weekdays.includes(day)
}

/** Determine whether a schedule rule is due at `now`. */
export function isScheduleDue(rule: AutomationRule, now: Date): boolean {
  if (!rule.enabled || rule.when.type !== 'schedule') return false
  if (!matchesWeekday(now, rule.when.weekdays)) return false

  const last = rule.lastFired ? new Date(rule.lastFired) : null
  const lastMs = last && !Number.isNaN(last.getTime()) ? last.getTime() : null

  if (rule.when.every) {
    const intervalMs = parseEveryMs(rule.when.every)
    if (lastMs === null) return true
    return now.getTime() - lastMs >= intervalMs
  }

  if (rule.when.at) {
    const { hour, minute } = parseAtTime(rule.when.at)
    if (now.getHours() !== hour || now.getMinutes() !== minute) return false
    if (last && lastMs !== null && (sameLocalMinute(last, now) || sameLocalDay(last, now))) {
      return false
    }
    return true
  }

  return false
}
