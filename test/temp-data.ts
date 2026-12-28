// Imported first by a test that reaches the database through static imports: without it the hub's modules would
// open this computer's real data folder.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MIRACLE_DATA ??= mkdtempSync(join(tmpdir(), 'miracle-test-'))
