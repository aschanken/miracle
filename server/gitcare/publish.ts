// Releases, per the owner's "Git playbook for agents" (section 8): all work lives in a private workshop; a public storefront
// gets one clean commit per release, made from a tag with `git archive` (so the keep-private list in .gitattributes is
// honoured), after the copy has been looked at for anything private. Publishing is the owner's call every time.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PrivateHit, PublishLook } from '../../shared/types.ts'
import type { GhRunner } from '../atlas/found.ts'
import { findOnPathSync } from '../ophanim/workers/detect.ts'
import { bannedWords, lookAtFolder, machineWords } from './private.ts'
import * as repo from './repo.ts'

export const VERSION = /^v\d+\.\d+\.\d+$/

// ── which repositories are public ────────────────────────────────────────
const seen = new Map<string, { at: number; v: Promise<string | undefined> }>()
/** public, private or internal; undefined when GitHub cannot say (not signed in, no such repository). */
export function visibilityOf(gh: GhRunner, name: string): Promise<string | undefined> {
  const had = seen.get(name)
  if (had && Date.now() - had.at < 10 * 60_000) return had.v
  const v = gh(['api', `repos/${name}`, '--jq', '.visibility'], 15_000).then((r) => {
    const s = r.ok ? r.out.trim().toLowerCase() : ''
    return ['public', 'private', 'internal'].includes(s) ? s : undefined
  }, () => undefined)
  seen.set(name, { at: Date.now(), v })
  return v
}
export const forgetVisibility = (name?: string) => { if (name) seen.delete(name); else seen.clear() }

// ── the project's own settings, in its git config ──────────────────────────
/** The public repository releases go to (owner/name), made or not yet. */
export const storefrontName = async (path: string): Promise<string | undefined> => (await repo.line(path, ['config', '--get', 'miracle.storefront'])) || undefined
export const isDirect = async (path: string): Promise<boolean> => (await repo.line(path, ['config', '--get', 'miracle.public'])) === 'direct'

/** The name the storefront should have: the workshop's own without -workshop, else the same name, which means renaming the workshop. */
export function storefrontFor(workshop: string): { repo: string; rename?: string } {
  const [owner, name] = workshop.split('/')
  if (/-workshop$/i.test(name)) return { repo: `${owner}/${name.replace(/-workshop$/i, '')}` }
  return { repo: workshop, rename: `${name}-workshop` }
}

// ── a copy of one commit, as a release would have it ──────────────────────
function exec(cmd: string, args: string[], cwd: string, timeout = 120_000): Promise<{ ok: boolean; out: string; err: string; code: number | null }> {
  return new Promise((done) => execFile(cmd, args, { cwd, timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
    (e, out, err) => done({ ok: !e, out: String(out ?? ''), err: String(err ?? ''), code: e ? ((e as any).code ?? null) : 0 })))
}
/** Fill a folder with the files of one commit, minus what .gitattributes marks export-ignore. */
export async function snapshot(path: string, sha: string, into: string): Promise<void> {
  rmSync(into, { recursive: true, force: true })
  mkdirSync(into, { recursive: true })
  const tar = join(mkdtempSync(join(tmpdir(), 'miracle-release-')), 'r.tar')
  try {
    await repo.must(path, ['archive', '--format=tar', '-o', tar, sha])
    const x = await exec('tar', ['-xf', tar, '-C', into], into)
    if (!x.ok) throw new Error(`tar: ${x.err.trim().slice(0, 300)}`)
  } finally { rmSync(dirname(tar), { recursive: true, force: true }) }
}

/** Run gitleaks on the copy, from inside it so the project's own .gitleaks.toml applies. */
async function leaks(dir: string): Promise<{ state: PublishLook['gitleaks']; hits: PrivateHit[] }> {
  if (!findOnPathSync('gitleaks')) return { state: 'missing', hits: [] }
  const report = join(mkdtempSync(join(tmpdir(), 'miracle-leaks-')), 'r.json')
  try {
    const r = await exec('gitleaks', ['dir', '.', '--no-banner', '--redact', '--exit-code', '1', '--report-format', 'json', '--report-path', report], dir, 300_000)
    if (r.code === 0) return { state: 'clean', hits: [] }
    let found: any[] = []
    try { found = JSON.parse(readFileSync(report, 'utf8')) } catch { /* no report: say it found something unnamed */ }
    const hits = found.slice(0, 50).map((f) => ({ file: String(f.File ?? '').replace(/^\.\//, ''), line: Number(f.StartLine) || 0, what: `what gitleaks calls ${String(f.RuleID ?? 'a secret')}` }))
    return { state: 'found', hits: hits.length ? hits : [{ file: '', line: 0, what: `gitleaks stopped: ${(r.err || r.out).trim().slice(0, 200)}` }] }
  } finally { rmSync(dirname(report), { recursive: true, force: true }) }
}

const LICENSE = /^(LICEN[CS]E|COPYING|UNLICENSE)(\.(md|txt|rst))?$/i

export function nextVersion(last: string | undefined): string {
  const m = last && /^v(\d+)\.(\d+)\.(\d+)$/.exec(last)
  return m ? `v${m[1]}.${Number(m[2]) + 1}.0` : 'v0.1.0'
}

/** Everything about publishing main as it is now, without doing any of it. */
export async function look(o: { path: string; dir: string; version?: string; workshop?: string; storefront?: string; made: boolean; unsaved: number }): Promise<PublishLook> {
  const sha = await repo.headOf(o.path)
  if (!sha) throw new Error('This project has no history yet.')
  const lastTag = (await repo.line(o.path, ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', sha])) || undefined
  const version = o.version?.trim() || nextVersion(lastTag)
  const missing: string[] = []
  if (!VERSION.test(version)) missing.push('A version like v0.4.0.')
  else if (await repo.headOf(o.path, `refs/tags/${version}`)) missing.push(`A new version number: ${version} was already used.`)

  await snapshot(o.path, sha, o.dir)
  const tracked = (await repo.line(o.path, ['ls-tree', '-r', '--name-only', '-z', sha])).split('\0').filter(Boolean)
  const banned = await repo.run(o.path, ['show', `${sha}:.publish-banned`])
  const words = [...bannedWords(banned.ok ? banned.out : ''), ...machineWords()]
  const { files, hits } = lookAtFolder(o.dir, words)
  const inIt = new Set(files)
  const left = tracked.filter((f) => !inIt.has(f))

  if (!files.some((f) => LICENSE.test(f))) missing.push('A LICENSE file, so others may use the code.')
  if (!banned.ok) missing.push('A .publish-banned file: words that must never be public, one per line (your name, email, domains, machine names).')
  if (inIt.has('.publish-banned') || inIt.has('.gitattributes')) missing.push('The keep-private list (.gitattributes) must leave itself and .publish-banned out: add “.gitattributes export-ignore” and “.publish-banned export-ignore”.')
  if (files.some((f) => f.startsWith('.project/'))) missing.push('The keep-private list must leave out Miracle’s plan and notes: add “.project/** export-ignore” to .gitattributes.')
  if (!files.length) missing.push('Files to publish: the keep-private list leaves nothing.')
  const g = await leaks(o.dir)
  if (g.state === 'missing') missing.push('gitleaks on this computer, to look for keys and passwords before anything goes public.')

  const workshop = o.workshop ?? ''
  const planned = o.storefront ? { repo: o.storefront } : workshop ? storefrontFor(workshop) : { repo: '' }
  const notes = (await repo.line(o.path, ['log', '--first-parent', '--format=%s%x1f%b%x1e', lastTag ? `${lastTag}..${sha}` : sha]))
    .split('\x1e').map((r) => r.trim()).filter(Boolean)
    .filter((r) => !/Miracle-Kind: (papers|other)/.test(r))
    .map((r) => `- ${r.split('\x1f')[0].trim()}`).slice(0, 60).join('\n')
  return {
    sha, version, ...(lastTag ? { lastTag } : {}), missing, files, left, hits: [...hits, ...g.hits], gitleaks: g.state,
    storefront: { repo: planned.repo, url: planned.repo ? `https://github.com/${planned.repo}` : '', made: o.made, ...('rename' in planned && planned.rename ? { rename: planned.rename } : {}) },
    notes: notes || '- First release', unsaved: o.unsaved,
  }
}

/** Put the copy in the storefront as one commit, on top of whatever it held, and send it. The local clone is Miracle's own. */
export async function fillStorefront(o: { path: string; sha: string; clone: string; storefront: string; version: string }): Promise<void> {
  const url = `https://github.com/${o.storefront}.git`
  if (!existsSync(join(o.clone, '.git'))) {
    rmSync(o.clone, { recursive: true, force: true })
    mkdirSync(dirname(o.clone), { recursive: true })
    const c = await repo.net(dirname(o.clone), ['clone', '-q', '--no-tags', url, o.clone])
    if (!c.ok) throw new Error(`The public repository could not be copied here: ${c.err.trim().slice(0, 300)}`)
  } else {
    await repo.must(o.clone, ['remote', 'set-url', 'origin', url])
    const f = await repo.net(o.clone, ['fetch', '-q', '--no-tags', 'origin'])
    if (!f.ok) throw new Error(`The public repository could not be reached: ${f.err.trim().slice(0, 300)}`)
  }
  // Always stand on what is public now: nothing else is ever committed in this clone.
  const theirs = await repo.headOf(o.clone, 'refs/remotes/origin/main')
  if (theirs) await repo.must(o.clone, ['checkout', '-q', '-B', 'main', theirs])
  else if (!(await repo.headOf(o.clone))) await repo.must(o.clone, ['checkout', '-q', '--orphan', 'main'])
  await repo.must(o.clone, ['rm', '-rq', '--ignore-unmatch', '--cached', '.'])
  for (const e of (await repo.line(o.clone, ['ls-files', '-o', '-z'])).split('\0').filter(Boolean)) rmSync(join(o.clone, e), { force: true })
  const tracked = (await repo.line(o.clone, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'])).split('\0').filter(Boolean)
  for (const f of tracked) rmSync(join(o.clone, f), { force: true })
  const tar = join(mkdtempSync(join(tmpdir(), 'miracle-release-')), 'r.tar')
  try {
    await repo.must(o.path, ['archive', '--format=tar', '-o', tar, o.sha])
    const x = await exec('tar', ['-xf', tar, '-C', o.clone], o.clone)
    if (!x.ok) throw new Error(`tar: ${x.err.trim().slice(0, 300)}`)
  } finally { rmSync(dirname(tar), { recursive: true, force: true }) }
  await repo.must(o.clone, ['add', '-A', '.'])
  await repo.must(o.clone, [...repo.ME, 'commit', '-q', '--allow-empty', '-m', `Release ${o.version}`])
  const p = await repo.net(o.clone, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
  if (!p.ok) throw new Error(`GitHub did not take the release: ${p.err.trim().slice(0, 300)}`)
}
