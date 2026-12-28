// The version is package.json's major.minor plus the count of first-parent commits, as Talent does it:
// every merge to main adds one, with nothing to bump by hand.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import type { VersionInfo } from '../../shared/types.ts'
import { config } from './config.ts'

const git = (...args: string[]): string | undefined => {
  try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000, windowsHide: true }).trim() } catch { return undefined }
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const [major, minor] = pkg.version.split('.')
const count = git('rev-list', '--count', '--first-parent', 'HEAD')
const startedAt = new Date().toISOString()

export const version = count ? `${major}.${minor}.${count}` : pkg.version
config.version = version

export function versionInfo(): VersionInfo {
  return {
    version, commit: git('rev-parse', '--short', 'HEAD'), committedAt: git('log', '-1', '--format=%cI'),
    node: process.version, platform: `${process.platform} ${process.arch}`, startedAt, dataDir: config.dataDir,
    changelog: existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8') : '',
  }
}
