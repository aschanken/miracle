// Git, handled for the person: every project has a history from day one, finished work joins it when they keep it,
// anything can be taken back out, and what a project has on GitHub stays current. The owner (2026-12-23): "I want Miracle
// to uniformly handle gitops, pushing completed work, and cleaning up after itself."
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor, GithubState, ProjectHistory, Published, PublishLook, ScrollEvent } from '../../shared/types.ts'
import { type GhRunner, runGh } from '../atlas/found.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { prepareWorktree } from '../ophanim/worktree.ts'
import { papersTracked } from '../atlas/adopt.ts'
import { real } from '../atlas/git.ts'
import { keepOut, savePapers as writePapers, storeOf, withPapers } from './notes.ts'
import * as repo from './repo.ts'
import * as pub from './publish.ts'

export interface KeepInput { project: string; errand: string; title: string; task?: string; branch: string; worktree?: string; base?: string; actor?: Actor }
export type Kept =
  | { ok: true; change?: string }
  /** newer work touched the same lines: the copy now holds both versions, marked, for the worker to settle */
  | { ok: false; clash: string[]; worktree: string }

export interface GitCare {
  /** Make sure the project has a history, and one entry to stand on. */
  ready(project: string): Promise<void>
  keep(input: KeepInput): Promise<Kept>
  tidy(project: string, worktree?: string, branch?: string): Promise<void>
  /** Have a file of the project changed, and saved in its history unless the person was in the middle of changing it. */
  change(project: string, file: string, title: string, write: () => void, actor?: Actor): Promise<boolean>
  /** Take the papers out of the project's repository if they are in it. The files stay on this disk. */
  untrackNotes(project: string, actor?: Actor): Promise<boolean>
  /** Bring in newer work from GitHub if nothing here is unsaved. Returns how many changes came. */
  refresh(project: string): Promise<number>
  /** Tidy what errands left behind, and close those whose work was dealt with outside Miracle. */
  sweep(): Promise<void>
  /** Files in a copy that still hold the marks of a clash. */
  unsettled(worktree: string): Promise<string[]>
  history(project: string, o?: { limit?: number; before?: string }): Promise<ProjectHistory>
  /** The change that keeping a task's work made, newest work first. */
  changeOf(project: string, task: string): { id: string; undone?: boolean } | undefined
  /** Wait until nothing is being saved, combined or sent (tests, shutdown). */
  settle(): Promise<void>
  /** Save the papers of every project with changes waiting, now. */
  saveNow(): Promise<void>
}
export interface GitCareOptions { gh?: GhRunner; /** how long the plan and notes rest before they are saved */ restMs?: number }

const WAITS = [60, 300, 900, 3600, 6 * 3600]
let stopLast: (() => void) | undefined

export function register(core: Core, opts: GitCareOptions = {}): void {
  stopLast?.()
  core.migrate('gitcare.001', `CREATE TABLE gitcare_send (
    project TEXT PRIMARY KEY, state TEXT NOT NULL, why TEXT, tries INTEGER NOT NULL DEFAULT 0, next_at TEXT, last_sent_at TEXT);
  CREATE TABLE gitcare_kept (errand TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT, change_id TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
  CREATE INDEX gitcare_kept_task ON gitcare_kept(project, task);`)
  const gh = opts.gh ?? runGh
  let stopped = false

  const place = (id: string): { path: string; kept: boolean; name: string; archived: boolean } => {
    const p = core.services.ladder?.get?.(id)
    if (!p) throw new ToolError(`Project not found: ${id}`, 404)
    return { path: p.path, kept: p.kept === true, name: p.name, archived: p.status === 'archived' }
  }

  // One thing at a time in each project's folder.
  const lines = new Map<string, Promise<unknown>>()
  function inLine<T>(project: string, fn: () => Promise<T>): Promise<T> {
    const next = (lines.get(project) ?? Promise.resolve()).catch(() => {}).then(fn)
    lines.set(project, next)
    void next.catch(() => {}).finally(() => { if (lines.get(project) === next) lines.delete(project) })
    return next
  }

  // ── sending to GitHub ─────────────────────────────────────────────────────
  interface SendRow { project: string; state: string; why: string | null; tries: number; next_at: string | null; last_sent_at: string | null }
  const sendRow = (id: string) => core.db.prepare('SELECT * FROM gitcare_send WHERE project = ?').get(id) as unknown as SendRow | undefined
  const note = (id: string, r: { state: string; why?: string; tries?: number; nextAt?: string; sentAt?: string }) =>
    core.db.prepare(`INSERT INTO gitcare_send (project,state,why,tries,next_at,last_sent_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(project) DO UPDATE SET state=excluded.state, why=excluded.why, tries=excluded.tries, next_at=excluded.next_at, last_sent_at=COALESCE(excluded.last_sent_at, last_sent_at)`)
      .run(id, r.state, r.why ?? null, r.tries ?? 0, r.nextAt ?? null, r.sentAt ?? null)

  async function sendNow(id: string, actor: Actor = SYSTEM): Promise<void> {
    const { path, name } = place(id)
    const remote = await repo.githubOf(path)
    if (!remote) { core.db.prepare('DELETE FROM gitcare_send WHERE project = ?').run(id); return }
    const before = sendRow(id)
    // The playbook: unreleased work never goes straight to a public repository, unless the owner said so for this one.
    if ((await pub.visibilityOf(gh, remote.repo)) === 'public' && !(await pub.isDirect(path))) {
      const why = `${remote.repo} is public, so Miracle holds the work back. Make a private workshop for it, and the public repository gets only the releases you publish.`
      note(id, { state: 'public', why })
      if (before?.state !== 'public') core.scroll.append({ type: 'history.waiting', project: id, summary: `${name} is not sent to GitHub: ${remote.repo} is public`, data: { state: 'public' } })
      return
    }
    const r = await repo.send(path, remote).catch((e): Extract<repo.Sent, { ok: false }> => { console.error('[gitcare] sending failed', id, e); return { ok: false, state: 'waiting', why: 'Something went wrong while it was being sent. Miracle tries again by itself.' } })
    if (r.ok) {
      note(id, { state: 'sent', sentAt: core.now() })
      if (r.sent) core.scroll.append({ type: 'history.sent', actor, project: id, summary: `${name} is up to date on GitHub`, data: { repo: remote.repo, changes: r.sent } })
      return
    }
    const tries = (before?.tries ?? 0) + 1
    const wait = r.state === 'stuck' ? WAITS.at(-1)! : WAITS[Math.min(tries, WAITS.length) - 1]
    note(id, { state: r.state, why: r.why, tries, nextAt: new Date(Date.now() + wait * 1000).toISOString() })
    if (before?.why !== r.why) core.scroll.append({ type: 'history.waiting', project: id, summary: `${name} is not on GitHub yet: ${r.why}`, data: { state: r.state } })
    if (r.clash) await settleWithGithub(id, remote.tracking)
  }
  /** Not waited for: keeping work must never hang on somebody else's server. */
  const sendSoon = (id: string, actor?: Actor) => void inLine(id, () => sendNow(id, actor)).catch((e) => console.error('[gitcare] sending failed', id, e))

  /** Newer work on GitHub touches the same lines as work here. A worker fits the two together and the person looks at it like any other work. */
  async function settleWithGithub(id: string, ref: string): Promise<void> {
    const oph = core.services.ophanim
    if (!oph?.create || oph.list({ project: id }).some((e: any) => e.title === FIT_TITLE && !['done', 'failed', 'stopped'].includes(e.state))) return
    const { path } = place(id)
    try {
      const e = await oph.create({ project: id, title: FIT_TITLE, brief: fitBrief('the newer work on GitHub', []) }, SYSTEM)
      const w = await prepareWorktree(path, core.config.dataDir, e.id)
      await repo.fitInto(w.worktree, ref, 'Newer work from GitHub')
      await oph.start(e.id, SYSTEM)
    } catch (e) { console.error('[gitcare] could not start fitting in the work from GitHub', id, e) }
  }

  // ── the papers: in the project's own history when Miracle keeps it, else in one beside it ─────────────────────────────────
  const resting = new Map<string, { timer: ReturnType<typeof setTimeout>; said: Set<string> }>()
  const SAVES = /^(goal|plan|todo|resource|part|file|brief|spec|project|ledger|decision|remembrance|errand)\./
  const offScroll = core.scroll.on('*', (e: ScrollEvent) => {
    if (stopped || !e.project || e.type.startsWith('history.')) return
    if (e.type === 'project.created' || e.type === 'project.registered' || e.type === 'project.attached') void service.ready(e.project).catch((err) => console.error('[gitcare] could not begin a history', e.project, err))
    let p: any
    try { p = core.services.ladder?.get?.(e.project) } catch { return }
    if (!p || (p.kept && !SAVES.test(e.type))) return
    const had = resting.get(e.project)
    const said = had?.said ?? new Set<string>()
    if (e.actor.kind !== 'system' && SAVES.test(e.type) && !/^(errand|project)\./.test(e.type)) said.add(e.summary)
    const id = e.project
    if (had && !p.kept) return // a busy project is still written down now and then
    if (had) clearTimeout(had.timer)
    const timer = setTimeout(() => void savePapers(id).catch((err) => console.error('[gitcare] saving failed', id, err)), opts.restMs ?? 30_000)
    timer.unref()
    resting.set(id, { timer, said })
  })
  function savePapers(id: string): Promise<void> {
    const r = resting.get(id)
    if (r) { clearTimeout(r.timer); resting.delete(id) }
    return inLine(id, async () => {
      const { path, kept } = place(id)
      if (!existsSync(path)) return
      const said = [...(r?.said ?? [])]
      const title = said.length === 0 ? undefined : said.length === 1 ? said[0] : `${said[0]}, and ${said.length - 1} more`
      if (!kept) {
        if (await writePapers(storeOf(core.config.dataDir, id), path, title)) core.scroll.append({ type: 'history.saved', project: id, summary: 'Saved the latest plan and notes', data: { quiet: true } })
        return
      }
      await repo.begin(path, true)
      if (await repo.halfDone(path)) return
      const done = await repo.saveOwn(path, { kept, papers: title })
      if (done.yours || done.papers) {
        core.scroll.append({ type: 'history.saved', project: id, summary: 'Saved the latest plan and notes', data: { quiet: true } })
        if (await repo.githubOf(path)) await sendNow(id)
      }
    })
  }

  // ── the service ───────────────────────────────────────────────────────────
  const service: GitCare = {
    ready: (id) => inLine(id, async () => {
      const { path, kept } = place(id)
      if (!existsSync(path)) return
      await repo.begin(path, kept)
      if (!kept) await keepOut(path)
    }),

    keep: (o) => inLine(o.project, async (): Promise<Kept> => {
      const { path, kept } = place(o.project)
      const work = await repo.headOf(path, `refs/heads/${o.branch}`)
      if (work && !(await repo.touchedBy(path, work, o.base && (await repo.headOf(path, `refs/heads/${o.base}`)) ? o.base : 'HEAD')).length) {
        // It made something other than code, such as a page or an answer: there is nothing to add and nothing to send.
        await repo.tidy(path, o.worktree, o.branch)
        return { ok: true }
      }
      // Unfinished edits of the person's stay as they are. Papers they chose to have in the repository go along.
      await repo.saveOwn(path, { kept, papersOnly: !kept })
      const remote = await repo.githubOf(path)
      const branch = await repo.branchOf(path)
      const base = o.base && o.base !== 'HEAD' && o.base !== branch && (await repo.headOf(path, `refs/heads/${o.base}`)) ? o.base : undefined
      if (remote && !base) await repo.receive(path, remote) // when GitHub is away or clashes, the work is still kept here
      const copy = (await prepareWorktree(path, core.config.dataDir, o.errand)).worktree
      if (!base) await repo.makeRoom(path, await repo.touchedBy(path, await repo.headOf(copy)))
      const fit = await repo.fitInto(copy, (await repo.headOf(path, base ?? 'HEAD')), 'Newer work in the project')
      if (!fit.ok) return { ok: false, clash: fit.files, worktree: copy }
      const change = await repo.combine(path, { work: await repo.headOf(copy), base, title: o.title, marks: { kind: 'kept', errand: o.errand, task: o.task } })
      if (change) core.db.prepare('INSERT OR REPLACE INTO gitcare_kept (errand,project,task,change_id,at) VALUES (?,?,?,?,?)').run(o.errand, o.project, o.task ?? null, change, core.now())
      await repo.tidy(path, copy, o.branch)
      if (remote) sendSoon(o.project, o.actor)
      return { ok: true, ...(change ? { change } : {}) }
    }),

    tidy: (id, worktree, branch) => inLine(id, () => repo.tidy(place(id).path, worktree, branch)),
    sweep: () => sweep(),
    unsettled: repo.unsettled,

    change: (id, file, title, write, actor) => inLine(id, async () => {
      const { path } = place(id)
      const done = await repo.changeFile(path, file, title, write)
      if (done && (await repo.githubOf(path))) sendSoon(id, actor)
      return !!done
    }),
    untrackNotes: (id, actor) => inLine(id, async () => {
      const { path, kept } = place(id)
      if (kept || !(await repo.untrackPapers(path))) return false
      if (await repo.githubOf(path)) sendSoon(id, actor)
      return true
    }),
    refresh: (id) => inLine(id, async () => {
      const { path, name, archived } = place(id)
      // The hub's own code is left for an update to bring in: that also installs and builds it.
      if (archived || !existsSync(path) || real(path) === real(process.cwd())) return 0
      const remote = await repo.githubOf(path)
      const n = remote ? await repo.refresh(path, remote) : 0
      if (n) core.scroll.append({ type: 'history.received', project: id, summary: `Brought in ${n === 1 ? 'a newer change' : `${n} newer changes`} to ${name} from GitHub`, data: { repo: remote!.repo, changes: n } })
      return n
    }),

    async history(id, o = {}) {
      const { path, kept } = place(id)
      const remote = await repo.githubOf(path)
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(o.limit)) || 40))
      const [h, unsaved, branch, github] = await Promise.all([repo.history(path, { limit, before: o.before, sentTo: remote?.tracking }), repo.unsavedCount(path, kept), repo.branchOf(path), githubState(id)])
      if (!kept && !(await papersTracked(path))) h.changes = await withPapers(storeOf(core.config.dataDir, id), h, o.before && (await repo.whenOf(path, o.before)))
      return { ...h, ...(branch ? { branch } : {}), unsaved, github }
    },

    changeOf(project, task) {
      const r = core.db.prepare('SELECT change_id, undone FROM gitcare_kept WHERE project = ? AND task = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(project, task) as any
      return r ? { id: r.change_id, ...(r.undone ? { undone: true } : {}) } : undefined
    },

    async settle() { while (lines.size) await Promise.allSettled([...lines.values()]) },
    async saveNow() { await Promise.allSettled([...resting.keys()].map(savePapers)) },
  }
  core.services.gitcare = service

  let signedIn: { at: number; yes: Promise<boolean> } | undefined
  const canMake = () => {
    if (!signedIn || Date.now() - signedIn.at > 300_000) signedIn = { at: Date.now(), yes: gh(['api', 'user', '--jq', '.login'], 10_000).then((r) => r.ok && !!r.out.trim(), () => false) }
    return signedIn.yes
  }
  async function githubState(id: string): Promise<GithubState> {
    const { path } = place(id)
    const remote = await repo.githubOf(path)
    if (!remote) return { state: 'none', behind: 0, canMake: await canMake() }
    const behind = await repo.unsent(path, remote)
    const r = sendRow(id)
    const [vis, direct, front] = [await pub.visibilityOf(gh, remote.repo), await pub.isDirect(path), await pub.storefrontName(path)]
    let state = r && r.state !== 'sent' ? (r.state as GithubState['state']) : behind ? 'waiting' : 'sent'
    if (state === 'public' && (vis !== 'public' || direct)) state = behind ? 'waiting' : 'sent'
    const storefront = front && front !== remote.repo ? { repo: front, url: `https://github.com/${front}`, made: !!(await pub.visibilityOf(gh, front)) } : undefined
    return {
      repo: remote.repo, url: remote.url, state, behind, ...(vis ? { private: vis !== 'public' } : {}), ...(direct && vis === 'public' ? { direct: true } : {}),
      ...(storefront ? { storefront } : {}), ...(r?.why && state !== 'sent' ? { why: r.why } : {}), ...(r?.last_sent_at ? { lastSentAt: r.last_sent_at } : {}),
    }
  }

  // ── routes ────────────────────────────────────────────────────────────────
  const owner = (a: Actor) => { if (!isOwner(a)) throw new ToolError('Only the owner may change a project’s history.', 403) }
  const at = '/api/projects/:id'
  core.app.get(`${at}/history`, async (c) => {
    await service.ready(c.req.param('id'))
    return c.json(await service.history(c.req.param('id'), { limit: Number(c.req.query('limit')), before: c.req.query('before') }))
  })
  core.app.get(`${at}/history/:change/undo`, async (c) => {
    const id = c.req.param('id')
    return c.json(await inLine(id, () => repo.lookUndo(place(id).path, c.req.param('change'))))
  })
  core.app.post(`${at}/history/:change/undo`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))
    const also = Array.isArray(body?.with) ? body.with.filter((x: unknown): x is string => typeof x === 'string').slice(0, 50) : []
    const { path, kept } = place(id)
    const done = await inLine(id, async () => {
      await repo.saveOwn(path, { kept, papersOnly: !kept })
      return repo.undo(path, c.req.param('change'), also)
    })
    for (const r of done.out) {
      if (r.errand) core.db.prepare('UPDATE gitcare_kept SET undone = ? WHERE errand = ? AND project = ?').run(r.out ? 1 : 0, r.errand, id)
      const what = r.title.replace(/^(Taken out|Brought back): /, '')
      core.scroll.append({
        type: 'history.undone', actor, project: id, summary: r.out ? `Took “${what}” back out` : `Brought back “${what}”`,
        data: { change: r.id, by: done.sha, kind: r.kind, out: r.out, ...(r.errand ? { errand: r.errand } : {}), ...(r.task ? { task: r.task } : {}) },
      })
    }
    if (await repo.githubOf(path)) sendSoon(id, actor)
    return c.json(await service.history(id))
  })
  core.app.post(`${at}/history/save`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const { path, kept } = place(id)
    await inLine(id, () => repo.saveOwn(path, { kept }))
    if (await repo.githubOf(path)) sendSoon(id, actor)
    return c.json(await service.history(id))
  })
  core.app.get(`${at}/github`, async (c) => c.json(await githubState(c.req.param('id'))))
  core.app.post(`${at}/github/send`, async (c) => {
    owner(c.get('actor'))
    const id = c.req.param('id')
    await inLine(id, () => sendNow(id, c.get('actor')))
    return c.json(await githubState(id))
  })
  core.app.post(`${at}/github`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))
    const { path, kept, name: title } = place(id)
    const name = String(body?.name ?? '').trim() || title.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').toLowerCase().slice(0, 90) || id
    if (!/^[A-Za-z0-9_][\w.-]{0,99}$/.test(name) || /\.git$/i.test(name)) throw new ToolError('A repository name can only have letters, numbers, dashes, dots and underscores.', 400)
    return c.json(await inLine(id, async () => {
      await repo.begin(path, kept)
      const had = await repo.githubOf(path)
      if (had) throw new ToolError(`This project is already on GitHub, at ${had.repo}.`, 409)
      if ((await repo.run(path, ['remote', 'get-url', 'origin'])).ok) throw new ToolError('This project already sends its history somewhere other than GitHub.', 409)
      const who = await gh(['api', 'user', '--jq', '.login'], 15_000)
      const login = who.out.trim()
      if (!who.ok || !/^[\w-]+$/.test(login)) throw new ToolError('This computer is not signed in to GitHub. Run gh auth login on it once, then try again.', 409)
      await repo.saveOwn(path, { kept })
      // Meant for others one day: the work goes to a private workshop, and the good name waits for the first release.
      const later = body?.public === true
      const work = later && !/-workshop$/i.test(name) ? `${name}-workshop` : name
      const made = await gh(['repo', 'create', `${login}/${work}`, '--private'], 60_000)
      if (!made.ok) throw new ToolError(`GitHub would not make ${login}/${work}. You may already have one with that name.`, 409)
      const add = await repo.run(path, ['remote', 'add', 'origin', `https://github.com/${login}/${work}.git`])
      if (!add.ok) throw new ToolError('The repository was made, but the project could not be joined to it.', 500)
      if (later) await repo.run(path, ['config', 'miracle.storefront', `${login}/${work.replace(/-workshop$/i, '')}`])
      pub.forgetVisibility(`${login}/${work}`)
      core.scroll.append({ type: 'history.github', actor, project: id, summary: `Made ${login}/${work} on GitHub (private)${later ? `; ${login}/${work.replace(/-workshop$/i, '')} is made public with the first release` : ''}`, data: { repo: `${login}/${work}` } })
      await sendNow(id, actor)
      return { ...(await githubState(id)), private: true }
    }), 201)
  })

  // ── the playbook: a private workshop, and a public storefront that only gets the releases the owner publishes ──
  const loginOf = async (): Promise<string> => {
    const who = await gh(['api', 'user', '--jq', '.login'], 15_000)
    const login = who.out.trim()
    if (!who.ok || !/^[\w-]+$/.test(login)) throw new ToolError('This computer is not signed in to GitHub. Run gh auth login on it once, then try again.', 409)
    return login
  }
  core.app.post(`${at}/github/workshop`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const { path, name } = place(id)
    return c.json(await inLine(id, async () => {
      const remote = await repo.githubOf(path)
      if (!remote) throw new ToolError('This project is not on GitHub.', 409)
      pub.forgetVisibility(remote.repo)
      if ((await pub.visibilityOf(gh, remote.repo)) !== 'public') throw new ToolError(`${remote.repo} is not public, so it already is a workshop.`, 409)
      if (remote.name !== 'origin' && (await repo.run(path, ['remote', 'get-url', 'origin'])).ok) throw new ToolError('This project already has another place called origin. Rename it first.', 409)
      if ((await repo.run(path, ['remote', 'get-url', 'storefront'])).ok) throw new ToolError('This project already has a place called storefront.', 409)
      const work = `${await loginOf()}/${remote.repo.split('/')[1].replace(/-workshop$/i, '')}-workshop`
      const made = await gh(['repo', 'create', work, '--private'], 60_000)
      if (!made.ok) throw new ToolError(`GitHub would not make ${work}. You may already have one with that name.`, 409)
      const branch = await repo.branchOf(path)
      await repo.must(path, ['remote', 'rename', remote.name, 'storefront'])
      await repo.must(path, ['remote', 'add', 'origin', `https://github.com/${work}.git`])
      if (branch) { await repo.must(path, ['config', `branch.${branch}.remote`, 'origin']); await repo.must(path, ['config', `branch.${branch}.merge`, `refs/heads/${remote.branch}`]) }
      await repo.must(path, ['config', 'miracle.storefront', remote.repo])
      await repo.run(path, ['config', '--unset', 'miracle.public'])
      pub.forgetVisibility(work)
      core.db.prepare('DELETE FROM gitcare_send WHERE project = ?').run(id)
      core.scroll.append({ type: 'history.github', actor, project: id, summary: `Made ${work} the private workshop of ${name}; ${remote.repo} now gets only the releases you publish`, data: { repo: work, storefront: remote.repo } })
      await sendNow(id, actor)
      return githubState(id)
    }))
  })
  core.app.post(`${at}/github/direct`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))
    const { path, name } = place(id)
    const on = body?.direct !== false
    await inLine(id, async () => {
      if (on) await repo.must(path, ['config', 'miracle.public', 'direct'])
      else await repo.run(path, ['config', '--unset', 'miracle.public'])
      core.scroll.append({ type: 'history.github', actor, project: id, summary: on ? `Kept work in ${name} now goes straight to its public repository` : `Kept work in ${name} is held back from its public repository again`, data: { direct: on } })
      if (on) await sendNow(id, actor)
    })
    return c.json(await githubState(id))
  })

  async function lookFor(id: string, version?: string): Promise<PublishLook> {
    const { path, kept } = place(id)
    const remote = await repo.githubOf(path)
    if (!remote) throw new ToolError('Put the project on GitHub first. Releases are made from its private workshop.', 409)
    if ((await pub.visibilityOf(gh, remote.repo)) === 'public') throw new ToolError(`${remote.repo} is public. Make a private workshop for it first, and releases go to ${remote.repo}.`, 409)
    const front = await pub.storefrontName(path)
    const plan = front ? { repo: front } : pub.storefrontFor(remote.repo)
    const made = 'rename' in plan && plan.rename ? false : !!(await pub.visibilityOf(gh, plan.repo))
    try {
      return await pub.look({ path, dir: join(core.config.dataDir, 'publish', id), version, workshop: remote.repo, storefront: front, made, unsaved: await repo.unsavedCount(path, kept) })
    } catch (e) { throw e instanceof ToolError ? e : new ToolError(String((e as Error)?.message ?? e), 500) }
  }
  core.app.post(`${at}/publish/look`, async (c) => {
    owner(c.get('actor'))
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))
    return c.json(await inLine(id, () => lookFor(id, typeof body?.version === 'string' ? body.version : undefined)))
  })
  core.app.post(`${at}/publish`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))
    const version = String(body?.version ?? '').trim()
    if (!pub.VERSION.test(version)) throw new ToolError('A version looks like v0.4.0.', 400)
    if (String(body?.confirm ?? '').trim() !== version) throw new ToolError(`Type ${version} to publish it.`, 400)
    const notes = String(body?.notes ?? '').slice(0, 20_000).trim()
    const done: Published = await inLine(id, async () => {
      const { path, name } = place(id)
      const l = await lookFor(id, version)
      if (l.sha !== body?.sha) throw new ToolError('The project changed since you looked. Look again before publishing.', 409)
      if (l.missing.length) throw new ToolError(`Not ready to publish: ${l.missing[0]}`, 409)
      if (l.hits.length) throw new ToolError(`The release holds ${l.hits.length === 1 ? 'one thing' : `${l.hits.length} things`} that must stay private. Nothing was published.`, 409)
      const remote = (await repo.githubOf(path))!
      if (l.storefront.rename) {
        const r = await gh(['api', '-X', 'PATCH', `repos/${remote.repo}`, '-f', `name=${l.storefront.rename}`, '--jq', '.full_name'], 60_000)
        const renamed = r.out.trim()
        if (!r.ok || !renamed.includes('/')) throw new ToolError(`GitHub would not rename ${remote.repo} to ${l.storefront.rename}. Nothing was published.`, 409)
        await repo.must(path, ['remote', 'set-url', remote.name, `https://github.com/${renamed}.git`])
        pub.forgetVisibility()
        core.scroll.append({ type: 'history.github', actor, project: id, summary: `Renamed ${remote.repo} to ${renamed}, the private workshop, so the public repository can have its name`, data: { repo: renamed } })
      }
      const front = l.storefront.repo
      if (!l.storefront.made) {
        const made = await gh(['repo', 'create', front, '--public'], 60_000)
        if (!made.ok) throw new ToolError(`GitHub would not make ${front}. Nothing was published.`, 409)
        pub.forgetVisibility(front)
      }
      await repo.must(path, ['config', 'miracle.storefront', front])
      try {
        await pub.fillStorefront({ path, sha: l.sha, clone: join(core.config.dataDir, 'storefronts', id), storefront: front, version })
      } catch (e) { throw new ToolError(String((e as Error).message), 502) }
      // The tag stays in the workshop, the named point to come back to.
      await repo.must(path, [...repo.ME, 'tag', '-a', version, '-m', `Release ${version}`, l.sha])
      await repo.net(path, ['push', '-q', 'origin', `refs/tags/${version}`])
      const rel = await gh(['release', 'create', version, '--repo', front, '--title', version, '--notes', notes || l.notes, '--target', 'main'], 60_000)
      const release = rel.ok ? rel.out.trim().split('\n').pop() : undefined
      rmSync(join(core.config.dataDir, 'publish', id), { recursive: true, force: true })
      core.scroll.append({ type: 'history.published', actor, project: id, summary: `Published ${name} ${version} to ${front}`, data: { version, storefront: front, files: l.files.length, ...(release ? { release } : {}) } })
      return { version, storefront: front, url: `https://github.com/${front}`, ...(release ? { release } : {}) }
    })
    return c.json(done, 201)
  })
  core.app.post(`${at}/publish/ready`, async (c) => {
    const actor = c.get('actor')
    owner(actor)
    const id = c.req.param('id')
    const oph = core.services.ophanim
    if (!oph?.create) throw new ToolError('Errands are not running on this hub.', 503)
    const open = oph.list({ project: id }).find((e: any) => e.title === READY_TITLE && !['done', 'failed', 'stopped'].includes(e.state))
    if (open) return c.json({ errand: open.id })
    const e = await oph.create({ project: id, title: READY_TITLE, brief: READY_BRIEF }, actor)
    await oph.start(e.id, actor)
    return c.json({ errand: e.id }, 201)
  })

  // ── looking after things ──────────────────────────────────────────────────
  async function round(): Promise<void> {
    const due = core.db.prepare("SELECT project FROM gitcare_send WHERE state IN ('waiting','stuck') AND next_at <= ?").all(core.now()) as unknown as { project: string }[]
    for (const { project } of due) await inLine(project, () => sendNow(project)).catch(() => core.db.prepare('DELETE FROM gitcare_send WHERE project = ?').run(project))
  }
  /** Copies and branches errands left behind. Work that was never kept is set aside, not lost (see `tidy`). */
  async function sweep(): Promise<void> {
    for (const p of core.services.ladder?.list?.() ?? []) {
      if (stopped) return
      if (!p.path || !existsSync(p.path)) continue
      if (p.kept ? !existsSync(join(p.path, '.git')) : await repo.insideHistory(p.path)) await service.ready(p.id).catch((e) => console.error('[gitcare] could not begin a history', p.id, e))
      if (!p.kept) await savePapers(p.id).catch((e) => console.error('[gitcare] saving failed', p.id, e))
      if (!repo.hasOwnHistory(p.path) || !core.services.ophanim) continue
      for (const e of core.services.ophanim.list({ project: p.id })) {
        if (!e.branch || e.removedAt || !['review_ready', 'blocked'].includes(e.state)) continue
        const fate = await repo.fateOf(p.path, e.branch)
        // A branch that never held a change looks combined too: that work was something else, and is still to be looked at.
        if (fate === 'gone' ? existsSync(e.worktree ?? '') : fate === 'waiting' || !e.seal?.filesChanged) continue
        await core.services.ophanim.settledElsewhere(e.id, fate).catch((err: unknown) => console.error('[gitcare] could not close an errand', e.id, err))
      }
      for (const b of await repo.errandBranches(p.path)) {
        const e = await core.services.ophanim.get(b.slice('errand/'.length)).catch(() => null)
        if (e?.state === 'done') { await service.tidy(p.id, e.worktree, b).catch(() => {}); continue }
        if (e && (e.worktree || !(e.removedAt || ['failed', 'stopped'].includes(e.state)))) continue
        const { merged, days } = await repo.branchAge(p.path, b)
        if ((e && merged) || days > 14) await service.tidy(p.id, undefined, b).catch(() => {})
      }
    }
  }
  let looking = false
  /** What was done elsewhere, such as work merged on GitHub, comes in by itself. */
  async function look(): Promise<void> {
    if (looking) return
    looking = true
    try {
      for (const p of core.services.ladder?.list?.() ?? []) if (!stopped) await service.refresh(p.id).catch((e) => console.error('[gitcare] could not look for newer work', p.id, e))
    } finally { looking = false }
  }
  const timers = [setInterval(() => void look(), 15 * 60_000), setTimeout(() => void look(), 60_000), setInterval(() => void sweep().catch((e) => console.error('[gitcare] tidying failed', e)), 12 * 3600_000), setInterval(() => void round().catch((e) => console.error('[gitcare]', e)), 60_000), setTimeout(() => void sweep().catch((e) => console.error('[gitcare] tidying failed', e)), 5_000)]
  for (const t of timers) t.unref()
  stopLast = () => { stopped = true; offScroll(); for (const t of timers) clearTimeout(t as NodeJS.Timeout); for (const r of resting.values()) clearTimeout(r.timer); resting.clear() }
}

export const FIT_TITLE = 'Fit in the newer work from GitHub'
/** What a worker is told when finished work met newer work on the same lines. */
export function fitBrief(what: string, files: string[]): string {
  return [
    `Your copy of the project has just been combined with ${what}, and both changed the same lines.`,
    `The places are marked in the files between <<<<<<< and >>>>>>>${files.length ? `: ${files.slice(0, 30).join(', ')}` : '. Search the project for those marks to find them'}.`,
    'Settle each one so that both changes still do what they were made for, and remove the marks. Read enough around each place to know what both sides were after. Change nothing else.',
    'Do not run git commands that commit, reset or abort: Miracle records the result when you are done.',
    'In your last message, say in one or two plain sentences how you fitted them together.',
  ].join('\n')
}

export const READY_TITLE = 'Get the project ready to publish'
/** The playbook's "before anything is published" pass, as an errand. General: nothing in it is about one project. */
export const READY_BRIEF = [
  'Get this project ready to be published as a public repository. Only the files listed in .gitattributes with export-ignore stay private; everything else that is tracked will be public.',
  '1. Search every tracked file for: passwords, keys and tokens; the owner\'s email addresses, home folder paths, machine names, network addresses and domains; content the owner may not have the rights to; and files only the owner needs, such as deploy scripts, plans, audits and notes.',
  '2. For each one: move the value into an ignored config file or an environment variable, with a neutral default in the code; or reword it; or add the file to .gitattributes with export-ignore. Never paste a real password or key anywhere; name it in your last message so the owner can replace it.',
  '3. Make sure .gitattributes holds these lines: `.gitattributes export-ignore`, `.publish-banned export-ignore`, `.project/** export-ignore`.',
  '4. Write .publish-banned: the personal words you found (names, email addresses, machine names, domains, home paths), one per line. Lines starting with # are notes.',
  '5. If there is no LICENSE file, do not choose one: say so in your last message, because the owner picks the license.',
  '6. Check the README tells a stranger how to install and run the project with nothing from this computer. Add what is missing, and an .env.example if settings are read from the environment.',
  'In your last message, give a short table: the file, what you found, and what you did about it.',
].join('\n')
