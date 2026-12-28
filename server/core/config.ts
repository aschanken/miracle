import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const env = process.env

/** Where the hub keeps its data: MIRACLE_DATA; else ./data for a development hub or one that already lives
 *  there; else the person's own data folder, so an install does not depend on where it was started from. */
export function resolveDataDir(e: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), platform: NodeJS.Platform = process.platform, home = homedir()): string {
  if (e.MIRACLE_DATA) return resolve(cwd, e.MIRACLE_DATA)
  const here = resolve(cwd, 'data')
  if (e.MIRACLE_DEV === '1' || existsSync(join(here, 'miracle.db'))) return here
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Miracle')
  if (platform === 'win32') return join(e.APPDATA || join(home, 'AppData', 'Roaming'), 'Miracle')
  // The XDG rules say a relative value is to be ignored.
  return join(e.XDG_DATA_HOME && isAbsolute(e.XDG_DATA_HOME) ? e.XDG_DATA_HOME : join(home, '.local', 'share'), 'miracle')
}

export const config = {
  port: Number(env.MIRACLE_PORT ?? 7440),
  host: env.MIRACLE_HOST ?? '127.0.0.1',
  dataDir: resolveDataDir(),
  /** dev: opt-in only (MIRACLE_DEV=1); every request is the owner. Never set on a reachable interface. */
  dev: env.MIRACLE_DEV === '1',
  /** The owner's name where no account says otherwise (dev mode, or before setup). See sigil.primaryOwner(). */
  owner: env.MIRACLE_OWNER ?? 'owner',
  /** Talent, for its own features (research, studios, its team). Models are no longer reached through it. */
  talentUrl: env.TALENT_URL ?? 'http://127.0.0.1:7420',
  /** Where a Seraph engine usually answers. Model sources (server/choir/sources.ts) say where models really are. */
  seraphUrl: env.SERAPH_URL ?? 'http://127.0.0.1:6226',
  version: '0.1.0',
}
export type Config = typeof config

export function dataPath(...parts: string[]): string {
  const p = resolve(config.dataDir, ...parts)
  return p
}
export function ensureDir(...parts: string[]): string {
  const p = dataPath(...parts)
  mkdirSync(p, { recursive: true })
  return p
}
