// The reference shelves on disk: `<data>/library/systems/<id>/system.yaml`. Pure file reading, shared by the indexer
// (which needs the manifests to know what to read) and the systems service (which writes them).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { LibCommandInput, LibFact, LibSystem, LibSystemSource } from '../../shared/types.ts'

export const SYSTEM_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
export const DANGER_RE = /\b(rm|restart|stop|kill|reboot|shutdown|drop|reset|prune|mkfs|dd)\b/i
const KINDS = new Set<LibSystem['kind']>(['service', 'machine', 'tool', 'concept'])
const FACT_KINDS = new Set(['text', 'url', 'path', 'unit', 'port'])

export const systemsRoot = (dataDir: string) => resolve(dataDir, 'library', 'systems')
export const systemDir = (dataDir: string, id: string) => join(systemsRoot(dataDir), id)

export function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}
/** A path as a person would write it: `~/talent/README.md`. */
export function tildify(p: string): string {
  const home = homedir()
  if (p === home) return '~'
  return p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
}

export function slugId(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'system'
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '')

/** Whatever a person or a file gave, as a `LibSystem` (the id is not read from the body). */
export function normalizeSystem(id: string, raw: any): LibSystem {
  const r = raw && typeof raw === 'object' ? raw : {}
  const facts: LibFact[] = []
  for (const f of Array.isArray(r.facts) ? r.facts : []) {
    const label = str(f?.label, 120), value = str(f?.value)
    if (!label || !value) continue
    facts.push({ label, value, ...(FACT_KINDS.has(f?.kind) ? { kind: f.kind } : {}) })
  }
  const sources: LibSystemSource[] = []
  for (const s of Array.isArray(r.sources) ? r.sources : []) {
    const path = typeof s === 'string' ? s.trim() : str(s?.path, 1000)
    if (!path) continue
    const include = Array.isArray(s?.include) ? s.include.map((g: unknown) => str(g, 200)).filter(Boolean) : []
    sources.push({ path, ...(s?.as === 'config' ? { as: 'config' as const } : s?.as === 'docs' ? { as: 'docs' as const } : {}), ...(include.length ? { include } : {}) })
  }
  const commands: LibCommandInput[] = []
  for (const c of Array.isArray(r.commands) ? r.commands : []) {
    const label = str(c?.label, 200), run = typeof c?.run === 'string' ? c.run.trim().slice(0, 4000) : ''
    if (!label || !run) continue
    const note = str(c?.note, 600)
    commands.push({ label, run, ...(note ? { note } : {}), danger: typeof c?.danger === 'boolean' ? c.danger : DANGER_RE.test(run) })
  }
  const unit = str(r.unit, 200), repo = str(r.repo, 1000)
  const order = Number(r.order)
  // The owner's word on which books are records and which are kept current (see nature.ts).
  const names = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map((x: unknown) => str(x, 1000)).filter(Boolean))].slice(0, 500)
  const records = names(r.records), living = names(r.living)
  return {
    id,
    title: str(r.title, 200) || id,
    summary: str(r.summary, 2000),
    kind: KINDS.has(r.kind) ? r.kind : unit ? 'service' : 'concept',
    ...(Number.isFinite(order) && r.order !== null && r.order !== '' && r.order !== undefined ? { order } : {}),
    facts,
    sources,
    ...(repo ? { repo } : {}),
    ...(unit ? { unit } : {}),
    commands,
    ...(records.length ? { records } : {}),
    ...(living.length ? { living } : {}),
  }
}

export function readManifest(dataDir: string, id: string): LibSystem | undefined {
  if (!SYSTEM_ID_RE.test(id)) return undefined
  const file = join(systemDir(dataDir, id), 'system.yaml')
  if (!existsSync(file)) return undefined
  try { return normalizeSystem(id, parseYaml(readFileSync(file, 'utf8'))) } catch { return normalizeSystem(id, {}) }
}

/** Every shelf with a `system.yaml`, by order then title. */
export function listManifests(dataDir: string): LibSystem[] {
  const root = systemsRoot(dataDir)
  let names: string[] = []
  try { names = readdirSync(root) } catch { return [] }
  const out: LibSystem[] = []
  for (const n of names) {
    if (!SYSTEM_ID_RE.test(n)) continue
    try { if (!statSync(join(root, n)).isDirectory()) continue } catch { continue }
    const m = readManifest(dataDir, n)
    if (m) out.push(m)
  }
  return out.sort(bySystemOrder)
}

export const bySystemOrder = (a: { order?: number; title: string }, b: { order?: number; title: string }) =>
  (a.order ?? 1e9) - (b.order ?? 1e9) || a.title.localeCompare(b.title)

/** `*` within a folder, `**` across folders, `?` one character. A pattern with no `/` also matches a file's name anywhere. */
export function globMatcher(patterns: string[] | undefined): ((rel: string) => boolean) | undefined {
  if (!patterns?.length) return undefined
  const res = patterns.map((p) => {
    const src = p.replace(/^\.\//, '').split('').map((ch, i, all) => {
      if (ch === '*') return all[i + 1] === '*' ? '' : all[i - 1] === '*' ? '.*' : '[^/]*'
      if (ch === '?') return '[^/]'
      return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }).join('').replace(/\.\*\//g, '(?:.*/)?')
    return { re: new RegExp(`^${src}$`), base: !p.includes('/') }
  })
  return (rel) => res.some(({ re, base }) => re.test(rel) || (base && re.test(rel.split('/').pop() ?? '')))
}
