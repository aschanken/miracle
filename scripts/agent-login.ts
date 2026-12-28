// Sign an agent on this machine in to Miracle for good: make it a token and keep it where only your account can read it.
// Usage on the hub's machine, in Miracle's folder: npm run agent-login            (safe to run again: a good key is kept)
//                                                 npm run agent-login -- --new   (replace the key)
// The token is an agent's, never an owner's: it cannot approve what cannot be undone. It is never printed.
// Take it back in Settings, agent tokens ("claude").
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { config } from '../server/core/config.ts'

const ID = 'claude'
if (!existsSync(join(config.dataDir, 'miracle.db'))) {
  console.error(`No hub data in ${config.dataDir}. Set MIRACLE_DATA to the hub's data folder, or start the hub once first.`)
  process.exit(1)
}
// Loaded only now: opening the database would create an empty one in the wrong folder.
const { sigil } = await import('../server/core/sigil.ts')
const { scroll } = await import('../server/core/scroll.ts')

const dir = join(homedir(), '.config', 'miracle')
const file = join(dir, 'token')
const kept = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
if (kept && sigil.knows(kept) && !process.argv.includes('--new')) {
  chmodSync(file, 0o600)
  console.log(`Already signed in. The key in ${file} is good.`)
} else {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const next = `${file}.new`
  writeFileSync(next, sigil.issue(ID, 'Claude and Hermes on this machine') + '\n', { mode: 0o600 })
  renameSync(next, file)
  scroll.append({ type: 'sigil.token.issued', summary: 'Issued a lasting agent token to Claude and Hermes on this machine.', data: { id: ID, audience: ['*owner'] } })
  console.log(`Signed in. The key is in ${file} and lasts until you revoke "${ID}" in Settings.`)
}
