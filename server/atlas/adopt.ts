// Bringing code in: a folder already on this machine, a clone, or a repository for a project that had none. In the
// repository this writes `.project/` and, unless the person wants the notes in git, one line in `.git/info/exclude`,
// which is this machine's own and never part of a commit.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Actor, Project } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { parseProjectYaml } from '../ladder/files.ts'
import { assertSafeId, slugify } from '../ladder/paths.ts'
import { cutAreas } from './areas.ts'
import { aboutOf, readmeOf, repoAt } from './checkouts.ts'
import { sentence } from './clean.ts'
import { docTitle, type Measured } from './facts.ts'
import { expand, git, isDir, listTree, real, say } from './git.ts'
import { changeMap } from './mapfile.ts'
import { askFirst } from './reader.ts'

// ── keeping `.project/` out of git ───────────────────────────────────────
/** `info/exclude` of the repository, shared by its worktrees. */
async function excludeFile(root: string): Promise<string> {
  const common = await say(root, ['rev-parse', '--git-common-dir'])
  if (!common) throw new ToolError('Git could not say where this repository keeps its settings.', 409)
  return join(resolve(root, common), 'info', 'exclude')
}
export const papersTracked = async (root: string): Promise<boolean> => (await say(root, ['ls-files', '-z', '--', '.project'])).length > 0
const ignored = async (root: string): Promise<boolean> => (await git(root, ['check-ignore', '-q', '--', '.project/map.yaml'])).ok
/** Whether git leaves `.project/` alone, whichever rule says so. */
export const isPrivate = async (root: string): Promise<boolean> => { const [t, i] = await Promise.all([papersTracked(root), ignored(root)]); return !t && i }
const WISH = 'miracle.notes'
/** Whether the person asked for the papers to be part of this repository. Kept in this checkout's own git settings. */
export const notesInGit = async (root: string): Promise<boolean> => (await say(root, ['config', '--local', '--get', WISH])) === 'in-git'
async function wishInGit(root: string, on: boolean): Promise<void> {
  if (on !== (await notesInGit(root))) await git(root, on ? ['config', '--local', WISH, 'in-git'] : ['config', '--local', '--unset', WISH])
}
/** Write or remove the one line. Returns whether the file changed. */
export async function setExclude(root: string, on: boolean): Promise<boolean> {
  const file = await excludeFile(root)
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const at = `${(await say(root, ['rev-parse', '--show-prefix'])).replace(/[\\*?[\]]/g, '\\$&')}.project`
  const ours = (l: string) => l.trim().replace(/^\/|\/$/g, '') === at
  const lines = text.split('\n')
  const has = lines.some(ours)
  if (on === has) return false
  if (on) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}/${at}/\n`)
  } else writeFileSync(file, lines.filter((l) => !ours(l)).join('\n'))
  return true
}
export async function setPrivate(root: string, on: unknown): Promise<{ privateNotes: boolean }> {
  if (typeof on !== 'boolean') throw new ToolError('Say on or off: {"on": true} or {"on": false}.', 400)
  if (on && await papersTracked(root)) throw new ToolError('.project/ is already in this repository’s history, so it cannot be kept private here. Take it out of git first (git rm -r --cached .project), then try again.', 409)
  await wishInGit(root, !on)
  await setExclude(root, on)
  const now = await isPrivate(root)
  if (!on && now) throw new ToolError('Another rule still keeps .project/ out of git: a .gitignore in the repository or your own global one. Change it there.', 409)
  return { privateNotes: now }
}

/** A repository can bring a `.project/` of its own. Its links must not lead the hub to files outside the repository. */
function checkPapers(root: string): void {
  const top = join(root, '.project')
  let st: import('node:fs').Stats
  try { st = lstatSync(top) } catch { return }
  if (!st.isDirectory()) throw new ToolError('.project in that repository is not a folder of its own. Move it away, then add the repository.', 409)
  let n = 0
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (++n > 20_000) return
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isSymbolicLink()) {
        let to: string
        try { to = realpathSync(p) } catch { to = resolve(dir, readlinkSync(p)) }
        if (to !== root && !to.startsWith(root + sep)) throw new ToolError(`${relative(root, p)} in that repository is a link to something outside it. Remove the link, then add the repository.`, 409)
      }
    }
  }
  walk(top)
}

// ── a URL to clone ───────────────────────────────────────────────────────
const HOST = String.raw`[A-Za-z0-9][A-Za-z0-9.-]*(?::\d{1,5})?`
const PATH = String.raw`[A-Za-z0-9._~+/%-]*[A-Za-z0-9._~+%-]\/?`
/** Only https and ssh, nothing written in to sign in with, and a folder name that comes out of it. */
export function cloneUrl(raw: unknown): { url: string; folder: string } {
  const url = typeof raw === 'string' ? raw.trim() : ''
  if (!url) throw new ToolError('Give the address of the repository, like https://github.com/owner/name.', 400)
  if (url.length <= 500 && /^https?:\/\/[^/]*@/i.test(url)) throw new ToolError('Leave the name and password out of the address. Sign in on this machine first (gh auth login), then paste the plain address.', 400)
  const ok = url.length <= 500 && (new RegExp(`^https://${HOST}/${PATH}$`).test(url) || new RegExp(`^ssh://(?:[A-Za-z0-9_][\\w.-]*@)?${HOST}/${PATH}$`).test(url) || new RegExp(`^[A-Za-z0-9_][\\w.-]*@[A-Za-z0-9][A-Za-z0-9.-]*:(?!/)${PATH}$`).test(url))
  if (!ok) throw new ToolError('Only https:// and ssh addresses can be cloned, like https://github.com/owner/name or git@github.com:owner/name.git.', 400)
  const folder = url.replace(/\/+$/, '').split(/[/:]/).pop()!.replace(/\.git$/, '')
  if (!/^[A-Za-z0-9_][\w.-]{0,99}$/.test(folder)) throw new ToolError('No folder name can be made from that address. Clone it yourself, then add the folder.', 400)
  return { url, folder }
}
export type CloneRunner = (url: string, target: string) => Promise<{ ok: boolean; err: string; timedOut?: boolean }>
export const runClone: CloneRunner = (url, target) => git(dirname(target), ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always', 'clone', '--quiet', '--', url, target], {
  timeout: 10 * 60_000, env: { GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes', GIT_NO_LAZY_FETCH: '0' },
})
/** Git's complaint as something to do next. */
export function cloneTrouble(r: { err: string; timedOut?: boolean }): string {
  if (r.timedOut) return 'It took longer than ten minutes, so it was stopped. Clone it yourself, then add the folder.'
  const e = r.err
  if (/host key verification failed/i.test(e)) return 'This machine has not met that host before. Connect to it once with ssh in a terminal, then try again.'
  if (/could not read (username|password)|authentication failed|permission denied|repository .*not found|does not appear to be a git repository|access rights|\b40[134]\b/i.test(e)) return 'There is no such repository, or this machine may not read it. Check the address, or sign in (gh auth login) and try again.'
  if (/could not resolve host|couldn't connect|connection (refused|timed out)|network is unreachable|operation timed out/i.test(e)) return 'The host did not answer. Check the address and the connection, then try again.'
  if (/no space left/i.test(e)) return 'The disk is full. Make room, then try again.'
  const line = e.split('\n').map((l) => l.trim()).filter((l) => /^(fatal|error):/i.test(l)).pop()
  return `Git could not clone it${line ? `: ${sentence(line.replace(/^(fatal|error):\s*/i, ''), 200)}` : '.'}`
}

// ── adopting ─────────────────────────────────────────────────────────────
export interface AdoptInput { path?: unknown; name?: unknown; id?: unknown; area?: unknown; inGit?: unknown; read?: unknown }
export interface CloneJob { state: 'cloning' | 'done' | 'failed'; project?: Project; error?: string }
export interface AdoptDeps {
  measured(root: string, head: string): Promise<Measured>
  /** start a reading; it waits when no model can be asked yet */
  read(project: string, actor: Actor): void
  lookIn(): string[]
  clone?: CloneRunner
}
export interface AdoptService {
  adopt(input: AdoptInput, actor: Actor): Promise<{ project: Project; made: boolean }>
  attach(project: string, input: { path?: unknown; inGit?: unknown; read?: unknown }, actor: Actor): Promise<Project>
  clone(input: AdoptInput & { url?: unknown; into?: unknown }, actor: Actor): Promise<{ job: string }>
  job(id: string): CloneJob
}
export const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : undefined)
/** What to call it: the README's own title when that is the folder's name properly written, else the folder's. */
export function nameFor(folder: string, readme: string | undefined): string {
  const h = readme ? docTitle('x.md', readme).title : ''
  for (const t of [h, h.split(/\s*[:|–—]\s*|\s+-\s+/)[0]]) if (t && t.length <= 60 && letters(t) === letters(folder)) return t
  return folder
}

export function createAdopt(core: Core, deps: AdoptDeps): AdoptService {
  const ladder = () => { const l = core.services.ladder; if (!l) throw new ToolError('Projects are not running on this hub.', 503); return l }
  const owner = (actor: Actor) => { if (!isOwner(actor)) throw new ToolError('Only an owner may add code from this machine.', 403) }
  const projects = () => ladder().list() as Project[]
  const jobs = new Map<string, CloneJob>()
  const clone = deps.clone ?? runClone

  /** Areas and first questions, so the page has something to show and to ask before anything was read. */
  async function seed(root: string, name: string): Promise<void> {
    try {
      changeMap(root, name, askFirst)
      const head = await say(root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
      if (!head) return
      const m = await deps.measured(root, head)
      changeMap(root, name, (map) => { map.areas = cutAreas(m.sources, map.areas) })
    } catch (e) { if (!(e instanceof ToolError)) console.error('[atlas] could not lay out the map', e) /* a map.yaml that cannot be read says so on the page */ }
  }
  const service: AdoptService = {
    async adopt(input, actor) {
      owner(actor)
      const root = await repoAt(input.path)
      const already = projects().find((p) => real(p.path) === root)
      if (already) return { project: already, made: false }
      if (root === real(core.config.dataDir) || root.startsWith(real(core.config.dataDir) + sep)) throw new ToolError('That folder is inside the hub’s own data. Choose a repository of yours.', 409)
      checkPapers(root)
      const yaml = join(root, '.project', 'project.yaml')
      const taken = new Map(projects().map((p) => [p.id, p]))
      const head = await say(root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
      const readme = head ? (await readmeOf(root, await listTree(root, head)))?.text : undefined
      const name = text(input.name, 80) ?? nameFor(basename(root), readme)
      let id = text(input.id, 64)
      if (id) assertSafeId(id, 'project id') // before anything is written in the repository
      if (existsSync(yaml)) {
        // It carries the papers of a project already: that id is the one it keeps.
        const own = parseProjectYaml(readFileSync(yaml, 'utf8'), slugify(name), name).id
        const other = taken.get(own)
        if (other) throw new ToolError(`Its .project folder says it is “${own}”, and that project is already here, at ${other.path}. Add that one, or change the id in ${yaml}.`, 409)
      } else if (id) { if (taken.has(id)) throw new ToolError(`There is already a project called “${id}”. Choose another id.`, 409) } else {
        const base = slugify(name) || slugify(basename(root)) || 'project'
        id = base
        for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
      }
      const inGit = input.inGit === true
      const about = readme ? aboutOf(readme, 400) : ''
      // The line is written before the first file, so `.project/` never shows as something new to commit.
      const wrote = !inGit && !(await papersTracked(root)) ? await setExclude(root, true) : false
      await wishInGit(root, inGit)
      let project: Project
      try { project = ladder().register({ path: root, name, ...(id ? { id } : {}), ...(text(input.area, 40) ? { area: text(input.area, 40) } : {}), ...(about ? { intent: about } : {}) }, actor) } catch (e) {
        if (wrote) await setExclude(root, false).catch(() => false)
        if (inGit) await wishInGit(root, false)
        throw e
      }
      if (inGit && !(await papersTracked(root))) await setExclude(root, false)
      core.scroll.append({ type: 'project.adopted', actor, project: project.id, summary: `Added ${project.name} from ${root}.`, data: { path: root, inGit } })
      await seed(root, project.name)
      if (input.read !== false) deps.read(project.id, actor)
      return { project, made: true }
    },

    async attach(project, input, actor) {
      owner(actor)
      const root = await repoAt(input.path)
      const l = ladder()
      if (!l.attachRepo) throw new ToolError('This hub cannot attach a repository yet.', 503)
      const tracked = await papersTracked(root)
      const wrote = input.inGit !== true && !tracked ? await setExclude(root, true) : false
      await wishInGit(root, input.inGit === true)
      let p: Project
      try { p = l.attachRepo(project, root, actor) } catch (e) { if (wrote) await setExclude(root, false).catch(() => false); await wishInGit(root, false); throw e }
      if (input.inGit === true && !tracked) await setExclude(root, false)
      await seed(root, p.name)
      if (input.read !== false) deps.read(project, actor)
      return p
    },

    async clone(input, actor) {
      owner(actor)
      const { url, folder } = cloneUrl(input.url)
      let into: string
      const asked = text(input.into, 1000)
      if (asked) {
        if (!asked.startsWith('/') && !/^~(\/|$)/.test(asked)) throw new ToolError('Give the full path of the folder to clone into, starting with / or ~.', 400)
        into = real(expand(asked))
        if (!isDir(into)) throw new ToolError(`There is no folder at ${asked}. Make it first, or leave this empty.`, 400)
      } else {
        const places = deps.lookIn()
        into = places.find(isDir) ?? places[0] ?? expand('~')
        mkdirSync(into, { recursive: true })
        into = real(into)
      }
      const inside = [...projects().map((p) => real(p.path)), real(core.config.dataDir)].find((p) => into === p || into.startsWith(p + sep))
      if (inside) throw new ToolError(`${into} is inside ${inside}. Clone into a folder that belongs to nothing else.`, 409)
      const target = join(into, folder)
      try { mkdirSync(target) } catch (e: any) {
        if (e?.code === 'EEXIST') throw new ToolError(`There is already something at ${target}. Add that folder, or clone into another place.`, 409)
        throw new ToolError(`No folder can be made in ${into}. Check who may write there.`, 409)
      }
      const id = randomUUID().slice(0, 12)
      const job: CloneJob = { state: 'cloning' }
      jobs.set(id, job)
      while (jobs.size > 50) jobs.delete(jobs.keys().next().value!)
      void (async () => {
        let cloned = false
        try {
          const r = await clone(url, target)
          if (!r.ok) throw new ToolError(cloneTrouble(r), 409)
          cloned = true
          const { project } = await service.adopt({ ...input, path: target }, actor)
          Object.assign(job, { state: 'done', project })
        } catch (e) {
          // `target` was made a moment ago by this call and by nothing else, so taking it away loses nobody's work.
          if (!cloned) rmSync(target, { recursive: true, force: true })
          const why = e instanceof ToolError ? e.message : 'Something went wrong. Try again.'
          if (!(e instanceof ToolError)) console.error('[atlas] a clone failed', e)
          Object.assign(job, { state: 'failed', error: cloned ? `It was cloned to ${target}, but could not be added: ${why}` : why })
          core.scroll.append({ type: 'code.clone.failed', actor, summary: `${folder} could not be cloned: ${job.error}`, data: { job: id } })
        }
      })()
      return { job: id }
    },

    job(id) {
      const j = jobs.get(id)
      if (!j) throw new ToolError('That clone is not known any more. Look for the folder in the list.', 404)
      return { ...j }
    },
  }
  return service
}
