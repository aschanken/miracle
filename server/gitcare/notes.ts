// The project's own papers (`.project/`) in a repository of the person's: kept out of that repository, so it only shows
// a change when the code changed, and given a history of their own beside the hub's other data.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Change } from '../../shared/types.ts'
import { isPrivate, notesInGit, papersTracked, setExclude } from '../atlas/adopt.ts'
import { insideHistory, ME, MEDIA, must, oneLine, run, type Row, rows, staysOut, trailers } from './repo.ts'

/** Tell git, on this machine only, to look past `.project/`. Left alone when it is tracked already or the person wants it in. */
export async function keepOut(path: string): Promise<void> {
  if (!(await insideHistory(path)) || (await notesInGit(path)) || (await papersTracked(path)) || (await isPrivate(path))) return
  await setExclude(path, true)
}

export const storeOf = (dataDir: string, project: string): string => join(dataDir, 'papers', `${project}.git`)
const on = (store: string, path: string) => ['-c', 'core.excludesFile=', '-c', 'core.autocrlf=false', `--git-dir=${store}`, `--work-tree=${join(path, '.project')}`]

/** Write down how the papers are now. Returns whether anything had changed. */
export async function savePapers(store: string, path: string, title?: string): Promise<boolean> {
  const dir = join(path, '.project')
  const has = existsSync(join(store, 'HEAD'))
  if (!existsSync(join(dir, 'project.yaml'))) {
    // The hub never removes this file. It is gone when a commit from elsewhere took the folder out of the repository.
    if (!has || !existsSync(path)) return false
    mkdirSync(dir, { recursive: true })
    const gone = (await must(dir, [...on(store, path), 'ls-files', '--deleted', '-z'])).split('\0').filter(Boolean)
    if (gone.length) await must(dir, [...on(store, path), 'checkout-index', '-q', '-z', '--stdin'], { input: gone.join('\0') + '\0' })
  }
  if (!has) {
    mkdirSync(store, { recursive: true })
    await must(store, ['init', '-q', '--bare', '-b', 'main'])
    mkdirSync(join(store, 'info'), { recursive: true })
    writeFileSync(join(store, 'info', 'exclude'), '/artifacts/\n*.tmp.*\n.tmp-*\n.trash\n')
  }
  const raw = await must(dir, [...on(store, path), 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])
  const files = raw.split('\0').filter((e) => e.length > 3).filter((e) => {
    const file = e.slice(3)
    if (file.endsWith('/')) return false
    return !(e.startsWith('??') && (staysOut(dir, file, false) || (file.startsWith('files/') && MEDIA.has(extname(file).slice(1).toLowerCase()))))
  }).map((e) => e.slice(3))
  if (!files.length) return false
  await must(dir, [...on(store, path), 'add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: files.map((f) => `:(top,literal)${f}`).join('\0') })
  const r = await run(dir, [...on(store, path), ...ME, 'commit', '-q', '-m', oneLine(title || 'The plan and notes'), '-m', trailers({ kind: 'papers' })])
  if (!r.ok && !/nothing to commit|nothing added/i.test(r.out + r.err)) throw new Error(`git commit: ${(r.err || r.out).trim().slice(0, 400)}`)
  return r.ok
}

/** One page of the project's history with the papers' own changes put between, by time; within one second the project's own come first. */
export async function withPapers(store: string, page: { changes: Change[]; more: boolean }, before?: string): Promise<Change[]> {
  if (!existsSync(join(store, 'HEAD'))) return page.changes
  const from = page.more ? page.changes.at(-1)?.at ?? '' : ''
  const papers = (await rows(store, 'HEAD', 600)).filter((r) => r.at > from && (!before || r.at <= before))
    .map(({ parents: _p, paths: _q, body: _b, ...c }: Row): Change => ({ ...c, canUndo: false }))
  const out: Change[] = []
  for (const c of page.changes) { while (papers.length && papers[0].at > c.at) out.push(papers.shift()!); out.push(c) }
  return [...out, ...papers]
}
