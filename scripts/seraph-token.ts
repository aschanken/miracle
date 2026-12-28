// Seal Miracle's Seraph token in the Ark from the command line, for when no one is signed in to the page.
// Usage on the hub's computer: MIRACLE_DATA=<the hub's data dir> npx tsx scripts/seraph-token.ts < token-file   (or pipe it in)
import { readFileSync } from 'node:fs'
import { ark } from '../server/core/ark.ts'

const token = readFileSync(0, 'utf8').trim()
if (!/^seraph_[A-Za-z0-9_-]+$/.test(token)) {
  console.error('Pipe in a token that starts with seraph_.')
  process.exit(1)
}
ark.set('seraph', 'token', token)
console.log('The Seraph token is sealed in the Ark. Restart Miracle or press "Check again" in Settings, Models.')
