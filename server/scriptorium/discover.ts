// Shelves the Librarian could put up: services that run from a folder with a README or docs, projects the Ladder
// knows, scopes `library.yaml` names. It only offers; nothing is shelved until a person presses accept.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { LibCommandInput, LibFact, LibSuggestion, LibSystem, LibSystemView } from '../../shared/types.ts'
import type { MachineFacts } from './survey.ts'

export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'system'
export const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
export const tildify = (p: string) => { const h = homedir(); return p === h ? '~' : p.startsWith(h + '/') ? `~${p.slice(h.length)}` : p }
const real = (p: string) => { try { return realpathSync(resolve(expandHome(p))) } catch { return resolve(expandHome(p)) } }
const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }

export function findReadme(dir: string): string | undefined {
  try { return readdirSync(dir).filter((n) => /^readme(\.(md|mdx|rst|txt))?$/i.test(n)).sort((a, b) => Number(!/\.md$/i.test(a)) - Number(!/\.md$/i.test(b)))[0] } catch { return undefined }
}
const countDocs = (dir: string, cap = 500): number => {
  let n = 0
  const walk = (d: string, depth: number) => {
    if (depth > 6 || n >= cap) return
    let ents: import('node:fs').Dirent[] = []
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      if (e.isDirectory()) walk(join(d, e.name), depth + 1)
      else if (/\.(md|mdx|rst|txt)$/i.test(e.name)) n++
    }
  }
  walk(dir, 0)
  return n
}

/** The README's first paragraph of prose, on one line: headings, badges, pictures and HTML left out. */
export function firstParagraph(text: string, max = 220): string {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/```[\s\S]*?```/g, '').replace(/<!--[\s\S]*?-->/g, '')
  for (const para of body.split(/\n\s*\n/)) {
    const lines = para.split('\n').map((l) => l.trim()).filter((l) => l && !/^(#|!\[|\[!\[|<|>|\||[-=]{3,}|\* \* \*)/.test(l))
    const t = lines.join(' ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
    if (t.length >= 12) return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : t
  }
  return ''
}

export function unitCommands(unit: string): LibCommandInput[] {
  return [
    { label: 'See whether it is running', run: `systemctl --user status ${unit}`, danger: false },
    { label: 'Restart it', run: `systemctl --user restart ${unit}`, danger: true },
    { label: 'Read its last 100 log lines', run: `journalctl --user -u ${unit} -n 100 --no-pager`, danger: false },
  ]
}

/** A unit file that sets secret-looking variables is not offered for indexing: the library would show its text. */
const unitFileIsSafe = (path: string): boolean => {
  try { return !/^\s*Environment\s*=.*(token|secret|pass|key|auth)/im.test(readFileSync(path, 'utf8')) } catch { return false }
}

/** A ready manifest for a folder: README, docs/, repo when it is a checkout. */
function folderSystem(id: string, title: string, dir: string): Omit<LibSystem, 'kind' | 'facts' | 'commands'> & { docs: number } {
  const readme = findReadme(dir)
  const sources: LibSystem['sources'] = []
  let docs = 0
  let summary = ''
  if (readme) {
    sources.push({ path: tildify(join(dir, readme)), as: 'docs' })
    docs++
    try { summary = firstParagraph(readFileSync(join(dir, readme), 'utf8')) } catch { /* unreadable */ }
  }
  if (isDir(join(dir, 'docs'))) { sources.push({ path: tildify(join(dir, 'docs')), as: 'docs' }); docs += countDocs(join(dir, 'docs')) }
  return { id, title, summary, sources, docs, ...(existsSync(join(dir, '.git')) ? { repo: tildify(dir) } : {}) }
}

export interface DiscoverInput {
  facts?: MachineFacts
  projects: { id: string; name?: string; path?: string; status?: string }[]
  scopes: { scope: string; path: string; source?: string }[]
  existing: LibSystemView[]
  dismissed: Set<string>
  /** a `system.yaml` exists for this id (an implicit shelf from library.yaml has none) */
  hasManifest(id: string): boolean
  /** folders whose direct children are looked at as checkouts (the `scriptorium.lookIn` setting), `~` allowed */
  lookIn?: string[]
}

const LOOK_CAP = 40
const isCheckout = (dir: string) => existsSync(join(dir, '.git'))
/** A git worktree's `.git` is a file naming the main checkout's `.git/worktrees/<name>`. */
function worktreeOf(dir: string): string | undefined {
  try {
    if (!statSync(join(dir, '.git')).isFile()) return undefined
    const m = /^gitdir:\s*(.+?)\/\.git\/worktrees\/[^/\n]+\s*$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))
    return m ? real(m[1]) : undefined
  } catch { return undefined }
}
/** Direct children of the look-in folders that are documented checkouts: README, and a .git or a docs/ folder. */
export function lookInFolders(roots: string[]): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const r of roots) {
    const rootDir = real(r)
    let names: string[] = []
    try { names = readdirSync(rootDir).sort() } catch { continue }
    for (const n of names) {
      if (found.length >= LOOK_CAP * 2) break
      if (n.startsWith('.') || n === 'node_modules') continue
      const dir = real(join(rootDir, n))
      if (seen.has(dir) || !isDir(dir)) continue
      seen.add(dir)
      if (!findReadme(dir) || !(isCheckout(dir) || isDir(join(dir, 'docs')))) continue
      found.push(dir)
    }
  }
  // A worktree of another checkout found here (`miracle-wt`, `talent-wt-2`) is that checkout's, not a shelf of its own.
  const names = new Set(found.map((d) => basename(d)))
  const dirs = new Set(found)
  return found.filter((d) => {
    const main = worktreeOf(d)
    if (main && dirs.has(main)) return false
    const wt = /^(.+?)-wt(?:[-_.]?\w*)?$/.exec(basename(d))
    return !(wt && names.has(wt[1]))
  }).slice(0, LOOK_CAP)
}

const titleOf = (name: string) => name.replace(/(^|[-_])(\w)/g, (_m, sep, c) => `${sep ? ' ' : ''}${c.toUpperCase()}`)

/** The offer for a service that runs from a documented folder. */
function serviceSuggestion(unit: string, s: { workdir?: string; unitFile?: string }, dir: string, facts: MachineFacts | undefined, proj?: { id: string; name?: string }): LibSuggestion {
  const short = unit.replace(/\.service$/, '')
  const base = folderSystem(slug(proj?.id ?? short), proj?.name ?? titleOf(short), dir)
  const ports = facts?.ports.filter((p) => p.unit === unit) ?? []
  const tail = facts?.tailnet ? (facts.tailnet.dns ?? facts.tailnet.name) : undefined
  const factsOut: LibFact[] = [{ label: 'Unit', value: unit, kind: 'unit' }, { label: 'Folder', value: tildify(dir), kind: 'path' }]
  for (const p of ports.slice(0, 3)) factsOut.push({ label: 'Listens on', value: `${p.addr}:${p.port}`, kind: 'port' })
  if (tail) factsOut.push({ label: 'Tailnet', value: tail, kind: 'text' })
  const sources = [...base.sources]
  if (s.unitFile && unitFileIsSafe(s.unitFile)) sources.push({ path: tildify(s.unitFile), as: 'config' })
  const { docs, ...sys } = base
  return {
    id: sys.id,
    why: `${unit} runs from ${tildify(dir)}, which has ${findReadme(dir) ? 'a README' : 'a docs folder'}${proj ? `; it is also the Ladder project ${proj.name ?? proj.id}` : ''}.`,
    system: { ...sys, kind: 'service', unit, facts: factsOut, sources, commands: unitCommands(unit) },
    docs,
  }
}

/** The offer for a documented folder that runs as nothing: a tool. */
function folderSuggestion(dir: string, why: (docs: number) => string, id?: string, title?: string): LibSuggestion | undefined {
  const base = folderSystem(slug(id ?? basename(dir)), title ?? titleOf(basename(dir)), dir)
  if (!base.sources.length) return undefined
  const { docs, ...sys } = base
  return { id: sys.id, why: why(docs), system: { ...sys, kind: 'tool', facts: [{ label: 'Folder', value: tildify(dir), kind: 'path' }], commands: [] }, docs }
}

/** What a shelf for this folder would be, whether or not discovery offers it. Undefined when it has nothing to read. */
export function probeFolder(path: string, facts: MachineFacts | undefined, projects: DiscoverInput['projects'] = []): LibSuggestion | undefined {
  const dir = real(path)
  if (!isDir(dir)) return undefined
  const proj = projects.find((p) => p.path && real(p.path) === dir)
  const svc = Object.entries(facts?.services ?? {}).find(([, s]) => s.workdir && real(s.workdir) === dir)
  if (svc && (findReadme(dir) || isDir(join(dir, 'docs')))) return serviceSuggestion(svc[0], svc[1], dir, facts, proj)
  return folderSuggestion(dir, (docs) => `${tildify(dir)} has ${docs ? `${docs} document${docs === 1 ? '' : 's'} to read` : 'a README'}${isCheckout(dir) ? ' and is a git checkout' : ''}.`, proj?.id, proj?.name)
}

export function discover(input: DiscoverInput): LibSuggestion[] {
  const { facts } = input
  const shelvedIds = new Set(input.existing.filter((s) => input.hasManifest(s.id)).map((s) => s.id))
  const shelvedUnits = new Set(input.existing.map((s) => s.unit).filter(Boolean).map((u) => u!.replace(/\.service$/, '')))
  const shelvedPaths = new Set<string>()
  for (const s of input.existing) {
    if (s.repo) shelvedPaths.add(real(s.repo))
    for (const src of s.sources) { const p = real(src.path); shelvedPaths.add(p); shelvedPaths.add(resolve(p, '..')) }
  }
  const out: LibSuggestion[] = []
  const taken = new Set<string>()
  const offer = (sug: LibSuggestion, paths: string[]) => {
    if (taken.has(sug.id) || shelvedIds.has(sug.id) || input.dismissed.has(sug.id)) return
    if (paths.some((p) => shelvedPaths.has(real(p)))) return
    taken.add(sug.id)
    out.push(sug)
  }
  const projectsByPath = new Map(input.projects.filter((p) => p.path && p.status !== 'archived').map((p) => [real(p.path!), p]))

  // 1. Services that run from a documented folder.
  const offeredDirs = new Set<string>()
  for (const [unit, s] of Object.entries(facts?.services ?? {})) {
    if (!s.workdir || shelvedUnits.has(unit.replace(/\.service$/, ''))) continue
    const dir = real(s.workdir)
    if (!isDir(dir) || (!findReadme(dir) && !isDir(join(dir, 'docs')))) continue
    offeredDirs.add(dir)
    offer(serviceSuggestion(unit, s, dir, facts, projectsByPath.get(dir)), [dir])
  }

  // 2. Projects the Ladder knows.
  for (const p of input.projects) {
    if (!p.path || p.status === 'archived' || !isDir(expandHome(p.path))) continue
    const dir = real(p.path)
    if (offeredDirs.has(dir)) continue
    offeredDirs.add(dir)
    const base = folderSystem(slug(p.id), p.name ?? p.id, dir)
    if (!base.sources.length) continue
    const { docs, ...sys } = base
    offer({ id: sys.id, why: `${p.name ?? p.id} is a project on the Ladder${docs ? ` with ${docs} document${docs === 1 ? '' : 's'}` : ''}.`, system: { ...sys, kind: 'tool', facts: [{ label: 'Folder', value: tildify(dir), kind: 'path' }], commands: [] }, docs }, [dir])
  }

  // 3. Checkouts in the folders the owner keeps work in. One a user service runs from was offered as that service.
  for (const dir of lookInFolders(input.lookIn ?? [])) {
    if (offeredDirs.has(dir)) continue
    offeredDirs.add(dir)
    const sug = folderSuggestion(dir, (docs) => `${tildify(dir)} is ${isCheckout(dir) ? 'a git checkout' : 'a folder'} with a README${docs > 1 ? ` and ${docs - 1} more document${docs === 2 ? '' : 's'}` : ''}.`)
    if (sug) offer(sug, [dir])
  }

  // 4. Scopes library.yaml names without a manifest of their own.
  const byScope = new Map<string, { scope: string; path: string; source?: string }[]>()
  for (const e of input.scopes) { const k = slug(e.scope); byScope.set(k, [...(byScope.get(k) ?? []), e]) }
  for (const [id, entries] of byScope) {
    if (input.hasManifest(id)) continue
    const docs = entries.reduce((n, e) => n + (isDir(expandHome(e.path)) ? countDocs(expandHome(e.path)) : existsSync(expandHome(e.path)) ? 1 : 0), 0)
    offer({
      id, why: `library.yaml keeps documents under “${entries[0].scope}”; a shelf of its own gives them a card, commands and upkeep.`,
      system: { id, title: entries[0].scope, summary: '', kind: entries.some((e) => e.source === 'config') ? 'tool' : 'concept', facts: [], sources: entries.map((e) => ({ path: tildify(expandHome(e.path)), as: e.source === 'config' ? 'config' : 'docs' })), commands: [] },
      docs,
    }, [])
  }
  return out
}
