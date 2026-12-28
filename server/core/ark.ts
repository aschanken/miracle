// Ark: secrets per plugin, in the data dir, never in a repo. AES-256-GCM with a key file beside it (0600).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { ensureDir } from './config.ts'
import { join } from 'node:path'

const dir = ensureDir('ark')
const keyFile = join(dir, 'key')
if (!existsSync(keyFile)) { writeFileSync(keyFile, randomBytes(32)); chmodSync(keyFile, 0o600) }
const key = readFileSync(keyFile)
const file = (plugin: string) => join(dir, `${plugin.replace(/[^a-z0-9_-]/gi, '_')}.enc`)

function load(plugin: string): Record<string, string> {
  if (!existsSync(file(plugin))) return {}
  const buf = readFileSync(file(plugin))
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
  d.setAuthTag(buf.subarray(12, 28))
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString())
}
function save(plugin: string, v: Record<string, string>) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([c.update(JSON.stringify(v)), c.final()])
  writeFileSync(file(plugin), Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 })
}

export const ark = {
  get: (plugin: string, name: string): string | undefined => load(plugin)[name],
  set(plugin: string, name: string, value: string) { const v = load(plugin); v[name] = value; save(plugin, v) },
  delete(plugin: string, name: string) { const v = load(plugin); delete v[name]; save(plugin, v) },
  /** names only: values never leave through an API */
  names: (plugin: string): string[] => Object.keys(load(plugin)),
  /** every scope that holds at least one secret, with when it last changed */
  scopes: (): { scope: string; names: string[]; updatedAt: string }[] => readdirSync(dir).filter((f) => f.endsWith('.enc'))
    .map((f) => ({ scope: f.slice(0, -4), names: Object.keys(load(f.slice(0, -4))), updatedAt: statSync(join(dir, f)).mtime.toISOString() })).filter((s) => s.names.length),
}
export type Ark = typeof ark
