// What an outside link shows.
//
// Sharing is owner only because it puts a page on the public internet. But the link served the artifact's
// newest version, and any signed-in writer or agent token may publish a new version: so an agent could change
// what the internet saw, with nobody approving it. Now a link serves a copy made when an owner published
// (<artifact>/.pub/): the version as it was, a composed page laid out with the data of that moment, and the
// datasets beside it. Later versions and later data stay inside the hub until an owner publishes again.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Actor } from '../../shared/types.ts'
import type { Composer } from './compose.ts'
import { datasetNames } from './data.ts'
import type { ArtifactMeta, Ep } from './ep.ts'
import { collectDirFiles } from './storage.ts'

export interface Publisher {
  /** Copy the newest version and today's data to where the outside link reads; records it on the artifact. */
  publish(meta: ArtifactMeta, actor: Actor): { version: number; at: string }
  /** The folder an outside link serves, when something was published. */
  dir(id: string): string | undefined
  /** Remove the published copy: the link has closed. */
  forget(id: string): void
  /** True when the hub holds a newer version, or newer data, than the link shows. */
  stale(meta: ArtifactMeta): boolean
}

export function createPublisher(ep: Ep, composer: () => Composer | undefined): Publisher {
  const pubOf = (meta: ArtifactMeta) => join(ep.artifactDir(meta), '.pub')

  function publish(meta: ArtifactMeta, actor: Actor): { version: number; at: string } {
    const version = ep.latest(meta)
    const root = ep.artifactDir(meta)
    const vDir = join(root, `v${version}`)
    const tmp = join(root, '.pub.next')
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    for (const rel of collectDirFiles(vDir, true).keys()) {
      if (rel === 'spec.json') continue
      mkdirSync(dirname(join(tmp, rel)), { recursive: true })
      copyFileSync(join(vDir, rel), join(tmp, rel))
    }
    // A composed page goes out laid out with the data as it is now, and does not follow the hub afterwards.
    const laidOut = composer()?.renderLive(meta, version, { shared: true })
    if (laidOut) writeFileSync(join(tmp, 'index.html'), laidOut, 'utf8')
    const names = datasetNames(root)
    if (names.length) {
      mkdirSync(join(tmp, '_data'), { recursive: true })
      const index = names.map((name) => {
        const src = join(root, 'data', `${name}.json`)
        copyFileSync(src, join(tmp, '_data', `${name}.json`))
        const st = statSync(src)
        return { name, bytes: st.size, updatedAt: new Date(st.mtimeMs).toISOString() }
      })
      writeFileSync(join(tmp, '_data', 'index.json'), JSON.stringify(index), 'utf8')
    }
    rmSync(pubOf(meta), { recursive: true, force: true })
    renameSync(tmp, pubOf(meta))
    const at = ep.core.now()
    meta.published = { version, at, by: actor.id }
    ep.writeMeta(meta, actor)
    return { version, at }
  }

  return {
    publish,
    dir(id) {
      const meta = ep.readMeta(id)
      if (!meta?.published) return undefined
      const dir = pubOf(meta)
      return existsSync(join(dir, 'index.html')) ? dir : undefined
    },
    forget(id) {
      const meta = ep.readMeta(id)
      if (!meta) return
      rmSync(pubOf(meta), { recursive: true, force: true })
      if (meta.published) { delete meta.published; ep.writeMeta(meta) }
    },
    stale(meta) {
      if (!meta.published) return false
      if (ep.latest(meta) !== meta.published.version) return true
      const root = ep.artifactDir(meta)
      const names = datasetNames(root)
      let was: string[] = []
      try { was = (JSON.parse(readFileSync(join(pubOf(meta), '_data', 'index.json'), 'utf8')) as { name: string }[]).map((d) => d.name) } catch { /* nothing was published with it */ }
      if (names.join('\n') !== was.sort().join('\n')) return true
      return names.some((name) => { try { return statSync(join(root, 'data', `${name}.json`)).mtimeMs > Date.parse(meta.published!.at) } catch { return false } })
    },
  }
}
