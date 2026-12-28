// The check: one of the repository's own test, check or build commands, run on a copy of what is committed, inside
// the errand sandbox with no network. The project's folder itself is hidden from it; installed dependencies are lent
// read-only. The approach is the Vigil's `seals` office. Only an owner starts one, and nothing runs without the sandbox.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Actor, CodeCheck, CodeFacts } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { getSandboxStatus, wrap } from '../ophanim/sandbox.ts'
import { hide } from './clean.ts'
import { git, listTree, real } from './git.ts'

const CAP_MS = 10 * 60_000
const KEEP = 8 * 1024
const RUNNABLE = new Set(['test', 'check', 'build'])

export interface CheckService {
  last(project: string): CodeCheck | undefined
  start(project: string, at: { root: string; name: string; head: string; facts: CodeFacts }, command: unknown, actor: Actor): CodeCheck
  /** Resolves when nothing is running; for tests and shutdown. */
  idle(): Promise<void>
}

/** Which command to run: one the repository names for testing, checking or building, one kept with the project, or the last one used. */
export function chooseCommand(raw: unknown, facts: CodeFacts, kept: string[], last?: string): string {
  const own = facts.commands.filter((c) => RUNNABLE.has(c.kind))
  if (raw === undefined || raw === null || raw === '') {
    const first = last && (own.some((c) => c.run === last) || kept.includes(last)) ? last : (['test', 'check', 'build'] as const).map((k) => own.find((c) => c.kind === k)?.run).find(Boolean)
    if (!first) throw new ToolError('This repository names no test, check or build command. Keep one with the project’s resources, then choose it here.', 409)
    return first
  }
  if (typeof raw !== 'string' || (!own.some((c) => c.run === raw) && !kept.includes(raw) && raw !== last)) throw new ToolError('Only a test, check or build command the repository names, or a command kept with the project, can be run here.', 400)
  return raw
}

/** Put what is committed into `tree`. Uses an index of its own, so the repository's is never touched. */
async function exportHead(root: string, head: string, tree: string, base: string): Promise<string | undefined> {
  const env = { GIT_INDEX_FILE: join(base, 'index') }
  const lfs = ['-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false']
  const a = await git(root, ['read-tree', head], { env, timeout: 60_000 })
  if (!a.ok) return a.err
  const b = await git(root, [...lfs, 'checkout-index', '-a', '-f', '-q', `--prefix=${tree}${sep}`], { env, timeout: 180_000 })
  return b.ok ? undefined : b.err || 'git could not write the copy'
}
/** Installed dependencies beside each manifest: not in git, so lent from the real folder, mounted where the copy expects them. */
async function lent(root: string, head: string): Promise<string[]> {
  const dirs = new Set([''])
  for (const f of await listTree(root, head)) if (/(^|\/)(package\.json|pyproject\.toml|requirements\.txt)$/.test(f.path) && !/(^|\/)node_modules\//.test(f.path)) dirs.add(dirname(f.path) === '.' ? '' : dirname(f.path))
  return [...dirs].slice(0, 60).flatMap((d) => ['node_modules', '.venv', 'venv'].map((n) => join(d, n))).filter((d) => existsSync(join(root, d)))
}
const holds = (dir: string, p: string) => { const r = relative(dir, p); return r === '' || (!r.startsWith('..') && !r.startsWith(sep)) }

/** The environment a check gets: enough to find its tools, nothing the hub was started with besides. */
function checkEnv(tree: string, scratch: string): NodeJS.ProcessEnv {
  const home = homedir()
  const env: NodeJS.ProcessEnv = {
    PATH: [join(tree, 'node_modules', '.bin'), join(tree, '.venv', 'bin'), process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'].join(':'),
    HOME: join(scratch, 'home'), LANG: process.env.LANG ?? 'C.UTF-8', CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb',
    TMPDIR: scratch, XDG_CACHE_HOME: join(scratch, 'cache'), npm_config_cache: join(scratch, 'npm'), npm_config_update_notifier: 'false', GOCACHE: join(scratch, 'go'), PYTHONDONTWRITEBYTECODE: '1', CARGO_NET_OFFLINE: 'true',
  }
  // Toolchains and fetched packages live in the home folder; they may be read there.
  for (const [k, p] of [['CARGO_HOME', '.cargo'], ['RUSTUP_HOME', '.rustup'], ['GOMODCACHE', 'go/pkg/mod'], ['PLAYWRIGHT_BROWSERS_PATH', '.cache/ms-playwright']] as const) { const at = process.env[k] ?? join(home, p); if (existsSync(at)) env[k] = at }
  return env
}
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(\u0007|\u001b\\)|[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f]/g
/** The end of the output, colours off, secrets hidden, the copy's own path left out. */
export function tail(raw: string, tree = ''): string {
  let t = raw.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/\r\n/g, '\n')
  if (tree) t = t.split(tree + sep).join('').split(tree).join('.')
  t = hide(t).text.replace(/^\n+/, '').trimEnd()
  return t.length > KEEP ? t.slice(-KEEP).replace(/^[^\n]*\n/, '') : t
}

export function createCheck(core: Core, opts: { capMs?: number } = {}): CheckService {
  const cap = opts.capMs ?? CAP_MS
  core.migrate('atlas.check.001', 'CREATE TABLE atlas_checks (project TEXT PRIMARY KEY, result TEXT NOT NULL);')
  const save = (project: string, c: CodeCheck) => { core.db.prepare('INSERT INTO atlas_checks (project,result) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET result = excluded.result').run(project, JSON.stringify(c)) }
  const last = (project: string): CodeCheck | undefined => { const r = core.db.prepare('SELECT result FROM atlas_checks WHERE project = ?').get(project) as { result: string } | undefined; try { return r ? JSON.parse(r.result) : undefined } catch { return undefined } }
  for (const r of core.db.prepare('SELECT project, result FROM atlas_checks').all() as { project: string; result: string }[]) {
    try { const c = JSON.parse(r.result) as CodeCheck; if (c.state === 'running') save(r.project, { ...c, state: 'failed', output: 'The hub restarted while this ran, so it has no result. Run it again.' }) } catch { /* unreadable: overwritten by the next one */ }
  }
  const running = new Map<string, Promise<void>>()

  async function run(project: string, at: { root: string; name: string; head: string }, check: CodeCheck, actor: Actor): Promise<void> {
    const began = Date.now()
    const base = mkdtempSync(join(real(tmpdir()), 'miracle-check-'))
    const tree = join(base, 'tree'), scratch = join(base, 'tmp')
    let end: Pick<CodeCheck, 'state' | 'output' | 'exitCode'>
    try {
      mkdirSync(tree); mkdirSync(join(scratch, 'home'), { recursive: true })
      const wrong = await exportHead(at.root, at.head, tree, base)
      if (wrong) throw new Error(`What is committed could not be copied: ${wrong}`)
      const deps = await lent(at.root, at.head)
      for (const d of deps) if (!existsSync(join(tree, d))) mkdirSync(join(tree, d), { recursive: true })
      const others = ((): string[] => { try { return core.services.ladder?.list?.().filter((p: { id: string }) => p.id !== project).map((p: { path: string }) => p.path) ?? [] } catch { return [] } })()
      // The project's own folder is hidden as well: an untracked `.env` or an uncommitted edit is not part of the check.
      const hidden = [at.root, ...others].filter((d) => ![homedir(), process.execPath, base].some((p) => holds(resolve(d), p)))
      const w = wrap('sh', ['-c', check.command], { cwd: tree, network: false, tmpDir: scratch, hiddenDirs: hidden, extraRo: deps.filter((d) => !d.endsWith('node_modules')).map((d) => join(at.root, d)) })
      if (!w.sandboxed) throw new Error('The sandbox went away before the check could start.')
      const mounts = deps.flatMap((d) => ['--ro-bind', join(at.root, d), join(tree, d)])
      const i = w.args.indexOf('--unshare-pid')
      const args = [...w.args.slice(0, i), ...mounts, ...w.args.slice(i)]
      const r = await new Promise<{ code: number | null; out: string; late: boolean }>((done) => {
        let out = '', late = false
        const p = spawn(w.cmd, args, { cwd: tree, env: checkEnv(tree, scratch), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        const timer = setTimeout(() => { late = true; p.kill('SIGKILL') }, cap)
        const take = (b: Buffer) => { out += b.toString('utf8'); if (out.length > 256 * 1024) out = out.slice(-128 * 1024) }
        p.stdout.on('data', take); p.stderr.on('data', take)
        p.on('error', (e) => { clearTimeout(timer); done({ code: null, out: `${out}\n${e.message}`, late }) })
        p.on('close', (code) => { clearTimeout(timer); done({ code, out, late }) })
      })
      const said = tail(r.out, tree)
      end = r.late ? { state: 'failed', output: `${said}\n\nStopped: it ran for more than ${Math.max(1, Math.round(cap / 60_000))} minutes.`.trim() } : { state: r.code === 0 ? 'passed' : 'failed', ...(r.code !== null ? { exitCode: r.code } : {}), output: said }
    } catch (e) {
      end = { state: 'failed', output: tail(e instanceof Error ? e.message : String(e), tree) }
    } finally { try { rmSync(base, { recursive: true, force: true }) } catch { /* the system clears its temp folder */ } }
    const result: CodeCheck = { ...check, ...end, seconds: Math.round((Date.now() - began) / 1000) }
    save(project, result)
    core.scroll.append({ type: result.state === 'passed' ? 'code.check.passed' : 'code.check.failed', actor, project, summary: result.state === 'passed' ? `The check of ${at.name} passed (${check.command}).` : `The check of ${at.name} failed (${check.command}).`, data: { command: check.command, head: check.head, seconds: result.seconds } })
  }

  return {
    last,
    start(project, at, raw, actor) {
      if (running.has(project)) throw new ToolError('A check of this project is running. Wait for it to end.', 409)
      if (!at.head) throw new ToolError('Nothing is committed in this repository yet, so there is nothing to check.', 409)
      const kept = ((): string[] => { try { return (core.services.ladder?.resources?.list?.(project) ?? []).filter((r: { kind: string }) => r.kind === 'command').map((r: { value: string }) => r.value) } catch { return [] } })()
      const command = chooseCommand(raw, at.facts, kept, last(project)?.command)
      if (!getSandboxStatus().active) throw new ToolError(`Checks run only inside the sandbox, and it is not there: ${getSandboxStatus().reason ?? 'bubblewrap is missing.'} Install bubblewrap (bwrap) or turn the sandbox on in Settings.`, 409)
      const check: CodeCheck = { command, state: 'running', output: '', head: at.head, at: core.now() }
      save(project, check)
      core.scroll.append({ type: 'code.check.began', actor, project, summary: `Checking ${at.name}: ${command}`, data: { command, head: at.head } })
      const p = run(project, at, check, actor).catch((e) => { console.error('[atlas] a check could not be finished', e); save(project, { ...check, state: 'failed', output: 'The check could not be finished. Try again.' }) }).finally(() => running.delete(project))
      running.set(project, p)
      return check
    },
    async idle() { await Promise.all(running.values()) },
  }
}
