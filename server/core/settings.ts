// Settings: one registry that every module and plugin defines into, one page that renders it.
// A setting is defined where it is used; the core only stores, validates and announces changes.
import type { Actor } from '../../shared/types.ts'
import type { SettingDef, SettingValue, SettingsGroup } from '../../shared/types.ts'
import { db, migrate, now } from './db.ts'
import { scroll } from './scroll.ts'

migrate('settings.001', `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);`)

const defs = new Map<string, SettingDef>()
const listeners = new Map<string, Set<(v: SettingValue) => void>>()
const GROUPS: Record<string, string> = { hub: 'The hub', sigil: 'Sign-in', choir: 'Choir: models', ophanim: 'Ophanim: workers and errands', voice: 'Voice and Seniors', vigil: 'Vigil: work in the quiet hours', orison: 'Orison: notes', atlas: 'Projects: the map of the code', scriptorium: 'Scriptorium', epiphany: 'Epiphany', host: 'Host: plugins' }

export class SettingError extends Error { status = 400 }

function coerce(def: SettingDef, v: unknown): SettingValue {
  if (def.type === 'boolean') { if (typeof v !== 'boolean') throw new SettingError(`${def.label} is on or off.`); return v }
  if (def.type === 'number') {
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) throw new SettingError(`${def.label} needs a number.`)
    if (def.min != null && n < def.min) throw new SettingError(`${def.label} is at least ${def.min}.`)
    if (def.max != null && n > def.max) throw new SettingError(`${def.label} is at most ${def.max}.`)
    return n
  }
  const s = String(v ?? '')
  if (def.type === 'select' && !def.options?.some((o) => o.value === s)) throw new SettingError(`${def.label} is one of: ${def.options?.map((o) => o.value).join(', ')}.`)
  if (def.pattern && s && !new RegExp(def.pattern).test(s)) throw new SettingError(`${def.label} does not look right.`)
  return s
}

export const settings = {
  /** Call during register(). Defining twice replaces the definition and keeps the stored value. */
  define(def: SettingDef): void { defs.set(def.key, def) },
  undefinePrefix(prefix: string): void { for (const k of defs.keys()) if (k.startsWith(prefix)) defs.delete(k) },
  get<V extends SettingValue = SettingValue>(key: string): V {
    const def = defs.get(key)
    const r: any = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    if (r) { try { return (def ? coerce(def, JSON.parse(r.value)) : JSON.parse(r.value)) as V } catch { /* a stored value the definition no longer accepts falls back to the default */ } }
    if (!def) throw new SettingError(`Unknown setting ${key}.`)
    return def.default as V
  },
  set(key: string, value: unknown, actor: Actor): SettingValue {
    const def = defs.get(key)
    if (!def) throw new SettingError(`Unknown setting ${key}.`)
    const v = coerce(def, value)
    db.prepare('INSERT INTO settings (key,value,updated_at,updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by')
      .run(key, JSON.stringify(v), now(), actor.id)
    scroll.append({ type: 'settings.changed', actor, summary: `${def.label} was set to ${def.type === 'boolean' ? (v ? 'on' : 'off') : `“${String(v).slice(0, 60)}”`}.`, data: { key } })
    for (const fn of listeners.get(key) ?? []) { try { fn(v) } catch (e) { console.error('[settings] listener failed', key, e) } }
    return v
  },
  reset(key: string, actor: Actor): SettingValue {
    const def = defs.get(key)
    if (!def) throw new SettingError(`Unknown setting ${key}.`)
    db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    scroll.append({ type: 'settings.changed', actor, summary: `${def.label} went back to its default.`, data: { key } })
    for (const fn of listeners.get(key) ?? []) { try { fn(def.default) } catch { /* a listener never breaks a write */ } }
    return def.default
  },
  /** Runs when the value changes, so a module can apply it without a restart. */
  on(key: string, fn: (v: SettingValue) => void): void { if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key)!.add(fn) },
  groups(): SettingsGroup[] {
    const stored = new Map(db.prepare('SELECT key, updated_at FROM settings').all().map((r: any) => [r.key, r.updated_at]))
    const out = new Map<string, SettingsGroup>()
    for (const def of defs.values()) {
      if (!out.has(def.group)) out.set(def.group, { id: def.group, label: GROUPS[def.group] ?? def.group, settings: [] })
      out.get(def.group)!.settings.push({ ...def, value: settings.get(def.key), changed: stored.has(def.key), updatedAt: stored.get(def.key) })
    }
    const order = Object.keys(GROUPS)
    return [...out.values()].sort((a, b) => (order.indexOf(a.id) + 99) % 99 - (order.indexOf(b.id) + 99) % 99)
  },
}
export type Settings = typeof settings
