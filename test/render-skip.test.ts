import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { checkRender } from '../server/epiphany/render.ts'

const dir = mkdtempSync(join(tmpdir(), 'miracle-render-skip-'))
after(() => rmSync(dir, { recursive: true, force: true }))

describe('render check: a browser that cannot start', { skip: process.platform === 'win32' }, () => {
  it('is tried again without its sandbox, then skipped, and never counted against the page', async () => {
    const log = join(dir, 'calls.log')
    const fake = join(dir, 'chromium')
    // Stands in for a Chromium that AppArmor refuses: it notes how it was called and leaves at once.
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${log}"\necho "No usable sandbox!" >&2\nexit 1\n`)
    chmodSync(fake, 0o755)

    const res = await checkRender('<html><body><h1>fine</h1></body></html>', { browser: fake, timeoutMs: 8000 })
    assert.equal(res.ok, true)
    assert.deepEqual(res.problems, [])
    assert.equal(res.engine, 'none')
    assert.match(res.skipped ?? '', /would not start/)

    const calls = readFileSync(log, 'utf8').trim().split('\n')
    assert.equal(calls.length, 2)
    assert.ok(!calls[0].includes('--no-sandbox'))
    assert.ok(calls[1].includes('--no-sandbox'))
    assert.ok(calls.every((c) => c.includes('MAP * ~NOTFOUND')), 'never given the network')
  })
})
