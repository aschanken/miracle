import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-note-versions-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.MIRACLE_OWNER = 'ash'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register, todayStamp } = await import('../server/orison/index.ts')
const { conflictWhole, mergeThreeWay } = await import('../server/orison/merge.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)

const core = makeCore(app)
register(core)

const J = (method: string, body?: unknown, headers: Record<string, string> = {}) => ({
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
})

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Pure three-way merge (server/orison/merge.ts)', () => {
  it('merges cleanly when one side is unchanged or both make identical edits', () => {
    const base = 'one\ntwo\nthree'
    assert.deepEqual(mergeThreeWay(base, 'one\nTWO\nthree', base), {
      merged: 'one\nTWO\nthree',
      conflicts: [],
    })
    assert.deepEqual(mergeThreeWay(base, base, 'one\ntwo\nTHREE'), {
      merged: 'one\ntwo\nTHREE',
      conflicts: [],
    })
    assert.deepEqual(mergeThreeWay(base, 'one\nSAME\nthree', 'one\nSAME\nthree'), {
      merged: 'one\nSAME\nthree',
      conflicts: [],
    })
  })

  it('merges non-overlapping edits, insertions, and deletions without conflict', () => {
    const base = 'alpha\nbeta\ngamma\ndelta\nepsilon'
    const mine = 'ALPHA\nbeta\ngamma\ndelta\nepsilon'
    const theirs = 'alpha\nbeta\ndelta\nepsilon\nzeta'
    const res = mergeThreeWay(base, mine, theirs)
    assert.equal(res.conflicts.length, 0)
    assert.equal(res.merged, 'ALPHA\nbeta\ndelta\nepsilon\nzeta')
  })

  it('merges an insertion at the top with an append at the bottom cleanly', () => {
    const base = 'line 1\nline 2'
    const mine = 'header\nline 1\nline 2'
    const theirs = 'line 1\nline 2\nfooter'
    const res = mergeThreeWay(base, mine, theirs)
    assert.equal(res.conflicts.length, 0)
    assert.equal(res.merged, 'header\nline 1\nline 2\nfooter')
  })

  it('reports overlapping conflicting edits with markers and structured hunks', () => {
    const base = 'a\nx\nb\nc\nd\ne'
    const mine = 'A\nx\nMINE\nc\nd\ne'
    const theirs = 'a\nx\nTHEIRS\nc\nd\nE'
    const res = mergeThreeWay(base, mine, theirs)
    assert.equal(res.conflicts.length, 1)
    assert.deepEqual(res.conflicts[0], { base: 'b', mine: 'MINE', theirs: 'THEIRS' })
    assert.equal(
      res.merged,
      'A\nx\n<<<<<<< mine\nMINE\n=======\nTHEIRS\n>>>>>>> current\nc\nd\nE',
    )

    // Adjacent lines with no unchanged anchor between them coalesce into one diff3 conflict region.
    const adj = mergeThreeWay('a\nb\nc', 'A\nMINE\nc', 'a\nTHEIRS\nc')
    assert.equal(adj.conflicts.length, 1)
    assert.deepEqual(adj.conflicts[0], { base: 'a\nb', mine: 'A\nMINE', theirs: 'a\nTHEIRS' })
  })

  it('reports delete-vs-edit and same-point divergent insertions as conflicts', () => {
    const delVsEdit = mergeThreeWay('a\nb\nc', 'a\nc', 'a\nB\nc')
    assert.equal(delVsEdit.conflicts.length, 1)
    assert.deepEqual(delVsEdit.conflicts[0], { base: 'b', mine: '', theirs: 'B' })

    const bothInsert = mergeThreeWay('a\nb', 'a\nx\nb', 'a\ny\nb')
    assert.equal(bothInsert.conflicts.length, 1)
    assert.deepEqual(bothInsert.conflicts[0], { base: '', mine: 'x', theirs: 'y' })

    const sameInsert = mergeThreeWay('a\nb', 'a\nx\nb', 'a\nx\nb')
    assert.equal(sameInsert.conflicts.length, 0)
    assert.equal(sameInsert.merged, 'a\nx\nb')
  })

  it('handles transitive overlapping hunks, multiple conflicts, CRLF, and empty strings', () => {
    const trans = mergeThreeWay('1\n2\n3\n4\n5', '1a\n2a\n3\n4a\n5a', '1\n2b\n3b\n4b\n5')
    assert.equal(trans.conflicts.length, 1)
    assert.equal(trans.conflicts[0].base, '1\n2\n3\n4\n5')

    const multi = mergeThreeWay('a\nb\nc\nd', 'A1\nb\nc\nD1', 'A2\nb\nc\nD2')
    assert.equal(multi.conflicts.length, 2)
    assert.equal(multi.conflicts[0].mine, 'A1')
    assert.equal(multi.conflicts[1].theirs, 'D2')

    const crlf = mergeThreeWay('a\r\nb\r\nc', 'A\r\nb\r\nc', 'a\r\nb\r\nC')
    assert.equal(crlf.conflicts.length, 0)
    assert.equal(crlf.merged, 'A\nb\nC')

    const empty = mergeThreeWay('', 'mine', 'theirs')
    assert.equal(empty.conflicts.length, 1)

    const whole = conflictWhole('my version', 'their version')
    assert.equal(whole.conflicts.length, 1)
    assert.deepEqual(whole.conflicts[0], { mine: 'my version', theirs: 'their version' })
    assert.match(whole.merged, /<<<<<<< mine[\s\S]*my version[\s\S]*=======[\s\S]*their version[\s\S]*>>>>>>> current/)
    assert.deepEqual(conflictWhole('same', 'same'), { merged: 'same', conflicts: [] })
  })
})

describe('Note versions and optimistic concurrency', () => {
  it('attaches version hash to every returned note and updates it on body or frontmatter change', async () => {
    const r = await app.request('/api/notes', J('POST', { title: 'Versioned', body: 'line 1\nline 2' }))
    assert.equal(r.status, 201)
    const created = await r.json() as any
    assert.match(created.version, /^[a-f0-9]{12}$/)

    const got = await (await app.request(`/api/notes/${created.id}`)).json() as any
    assert.equal(got.version, created.version)

    const list = await (await app.request('/api/notes')).json() as any[]
    const summary = list.find((n) => n.id === created.id)
    assert.equal(summary.version, created.version)

    // Pinning changes frontmatter as stored, so version changes too.
    const pinned = await (await app.request(`/api/notes/${created.id}`, J('PUT', { pinned: true }))).json() as any
    assert.match(pinned.version, /^[a-f0-9]{12}$/)
    assert.notEqual(pinned.version, created.version)

    // Tool read also carries version.
    const fromTool = await core.tools.call('orison.read', { id: created.id }, { actor: { kind: 'you', id: 'ash' } }) as any
    assert.equal(fromTool.version, pinned.version)
  })

  it('refuses stale body saves via baseVersion or If-Match with 409 { error, current } and changes nothing', async () => {
    const created = await (await app.request('/api/notes', J('POST', { body: 'original body' }))).json() as any
    const v0 = created.version

    // Matching baseVersion succeeds.
    const ok1 = await app.request(`/api/notes/${created.id}`, J('PUT', { body: 'tab B body', baseVersion: v0 }))
    assert.equal(ok1.status, 200)
    const n1 = await ok1.json() as any
    assert.notEqual(n1.version, v0)

    // Matching If-Match (quoted ETag style) succeeds.
    const ok2 = await app.request(
      `/api/notes/${created.id}`,
      J('PUT', { body: 'tab B body v2' }, { 'If-Match': `"${n1.version}"` }),
    )
    assert.equal(ok2.status, 200)
    const n2 = await ok2.json() as any
    assert.equal(n2.body, 'tab B body v2')

    const scrollBefore = core.scroll.query({ limit: 50 }).length

    // Stale baseVersion in body -> 409 { error, current } and nothing changes.
    const staleBody = await app.request(
      `/api/notes/${created.id}`,
      J('PUT', { body: 'tab A stale write', pinned: true, baseVersion: v0 }),
    )
    assert.equal(staleBody.status, 409)
    const conflict1 = await staleBody.json() as any
    assert.equal(typeof conflict1.error, 'string')
    assert.equal(conflict1.current.id, created.id)
    assert.equal(conflict1.current.body, 'tab B body v2')
    assert.equal(conflict1.current.version, n2.version)
    assert.equal(conflict1.current.pinned, false)

    // Stale If-Match header -> 409 { error, current } and nothing changes.
    const staleHeader = await app.request(
      `/api/notes/${created.id}`,
      J('PUT', { body: 'tab A header write' }, { 'If-Match': `W/"${v0}"` }),
    )
    assert.equal(staleHeader.status, 409)
    const conflict2 = await staleHeader.json() as any
    assert.equal(conflict2.current.version, n2.version)
    assert.equal(conflict2.current.body, 'tab B body v2')

    // Stored note and Scroll are untouched.
    const afterCheck = await (await app.request(`/api/notes/${created.id}`)).json() as any
    assert.equal(afterCheck.body, 'tab B body v2')
    assert.equal(afterCheck.pinned, false)
    assert.equal(core.scroll.query({ limit: 50 }).length, scrollBefore)

    // Without baseVersion / If-Match: behaves as today (overwrites).
    const noVer = await app.request(`/api/notes/${created.id}`, J('PUT', { body: 'agent overwrite' }))
    assert.equal(noVer.status, 200)
    assert.equal((await noVer.json() as any).body, 'agent overwrite')
  })

  it('never conflicts on frontmatter-only updates (pin, tags, kind, reminder) even with a stale baseVersion', async () => {
    const created = await (await app.request('/api/notes', J('POST', { body: 'first draft' }))).json() as any
    const v0 = created.version

    // Another tab updates the body.
    const updated = await (await app.request(`/api/notes/${created.id}`, J('PUT', { body: 'newer draft from phone' }))).json() as any
    assert.notEqual(updated.version, v0)

    // Stale client pins, tags, changes kind, sets reminder — all apply on top of the current body.
    const rPin = await app.request(`/api/notes/${created.id}`, J('PUT', { pinned: true, baseVersion: v0 }))
    assert.equal(rPin.status, 200)
    const nPin = await rPin.json() as any
    assert.equal(nPin.pinned, true)
    assert.equal(nPin.body, 'newer draft from phone')

    const rTags = await app.request(`/api/notes/${created.id}`, J('PUT', { tags: ['work', 'urgent'], baseVersion: v0 }))
    assert.equal(rTags.status, 200)
    const nTags = await rTags.json() as any
    assert.deepEqual(nTags.tags, ['urgent', 'work'])
    assert.equal(nTags.body, 'newer draft from phone')

    const rKind = await app.request(`/api/notes/${created.id}`, J('PUT', { kind: 'note', baseVersion: v0 }))
    assert.equal(rKind.status, 200)
    assert.equal((await rKind.json() as any).kind, 'note')

    const rRem = await app.request(`/api/notes/${created.id}`, J('PUT', { remindAt: '2030-05-01T10:00:00Z', baseVersion: v0 }))
    assert.equal(rRem.status, 200)
    const nRem = await rRem.json() as any
    assert.equal(nRem.remindAt, '2030-05-01T10:00:00.000Z')
    assert.equal(nRem.body, 'newer draft from phone')

    // Sending identical current body alongside frontmatter with stale baseVersion also does not conflict.
    const rSameBody = await app.request(
      `/api/notes/${created.id}`,
      J('PUT', { body: 'newer draft from phone', notebook: 'Desk', baseVersion: v0 }),
    )
    assert.equal(rSameBody.status, 200)
    assert.equal((await rSameBody.json() as any).notebook, 'Desk')
  })

  it('lands two orison.append calls in quick succession without losing either', async () => {
    const created = await (await app.request('/api/notes', J('POST', { body: 'start' }))).json() as any
    const actor = { kind: 'agent' as const, id: 'voice' }

    const [a1, a2] = await Promise.all([
      core.tools.call('orison.append', { id: created.id, text: 'first append' }, { actor }),
      core.tools.call('orison.append', { id: created.id, text: 'second append' }, { actor }),
    ]) as [any, any]

    assert.notEqual(a1.version, created.version)
    assert.notEqual(a2.version, a1.version)

    const finalNote = await (await app.request(`/api/notes/${created.id}`)).json() as any
    assert.equal(finalNote.body, 'start\nfirst append\nsecond append')

    // Also verify two quick appends on a fresh daily note both land.
    await Promise.all([
      core.tools.call('orison.append', { id: 'daily', text: 'morning entry' }, { actor }),
      core.tools.call('orison.append', { id: 'daily', text: 'noon entry' }, { actor }),
    ])
    const dailyId = `daily/${todayStamp()}`
    const daily = await (await app.request(`/api/notes/${dailyId}`)).json() as any
    assert.ok(daily.body.includes('morning entry'))
    assert.ok(daily.body.includes('noon entry'))
  })

  it('POST /api/notes/:id/merge performs three-way merge using .history and falls back to one conflict when base is missing', async () => {
    const created = await (await app.request('/api/notes', J('POST', {
      body: 'Title\nLine two\nLine three\nLine four',
    }))).json() as any
    const v0 = created.version

    // Stored note gets two rapid edits (plus a pin) within seconds.
    await app.request(`/api/notes/${created.id}`, J('PUT', { pinned: true }))
    const v2 = await (await app.request(`/api/notes/${created.id}`, J('PUT', {
      body: 'Title\nLine two\nLine three\nLine four edited on phone',
    }))).json() as any

    // Tab A tries to save with stale v0 (edited Line one).
    const mineClean = 'Title edited on laptop\nLine two\nLine three\nLine four'
    const conflictRes = await app.request(`/api/notes/${created.id}`, J('PUT', { body: mineClean, baseVersion: v0 }))
    assert.equal(conflictRes.status, 409)

    // Ask server for three-way merge using v0.
    const mergeCleanRes = await app.request(`/api/notes/${created.id}/merge`, J('POST', { base: v0, mine: mineClean }))
    assert.equal(mergeCleanRes.status, 200)
    const mergeClean = await mergeCleanRes.json() as any
    assert.equal(mergeClean.conflicts.length, 0)
    assert.equal(mergeClean.merged, 'Title edited on laptop\nLine two\nLine three\nLine four edited on phone')

    // Save the merged body with the current version -> succeeds!
    const saved = await app.request(`/api/notes/${created.id}`, J('PUT', { body: mergeClean.merged, baseVersion: v2.version }))
    assert.equal(saved.status, 200)

    // Conflicting change against v0 (Line four changed on both sides).
    const mineConflict = 'Title\nLine two\nLine three\nLine four edited on laptop'
    const mergeConflictRes = await app.request(`/api/notes/${created.id}/merge`, J('POST', { base: v0, mine: mineConflict }))
    assert.equal(mergeConflictRes.status, 200)
    const mergeConflict = await mergeConflictRes.json() as any
    assert.equal(mergeConflict.conflicts.length, 1)
    assert.equal(mergeConflict.conflicts[0].base, 'Line four')
    assert.equal(mergeConflict.conflicts[0].mine, 'Line four edited on laptop')
    assert.equal(mergeConflict.conflicts[0].theirs, 'Line four edited on phone')

    // Unknown baseVersion not in .history -> returns both sides as one conflict.
    const missingBaseRes = await app.request(`/api/notes/${created.id}/merge`, J('POST', { base: 'deadbeef0000', mine: 'completely mine' }))
    assert.equal(missingBaseRes.status, 200)
    const missingBase = await missingBaseRes.json() as any
    assert.equal(missingBase.conflicts.length, 1)
    assert.equal(missingBase.conflicts[0].mine, 'completely mine')
    assert.equal(missingBase.conflicts[0].theirs, mergeClean.merged)
    assert.equal('base' in missingBase.conflicts[0], false)

    // GET /api/notes/history still only lists timestamped .md snapshots (not .v files).
    const hist = await (await app.request(`/api/notes/history?id=${encodeURIComponent(created.id)}`)).json() as any[]
    assert.ok(hist.every((h) => typeof h.ts === 'string' && typeof h.words === 'number'))

    // Error cases: 404 on missing note, 400 on missing mine, 400 on invalid id.
    assert.equal((await app.request('/api/notes/inbox/does-not-exist/merge', J('POST', { base: v0, mine: 'x' }))).status, 404)
    assert.equal((await app.request(`/api/notes/${created.id}/merge`, J('POST', { base: v0 }))).status, 400)
    assert.equal((await app.request('/api/notes/..%2Fsecret/merge', J('POST', { base: v0, mine: 'x' }))).status, 400)
  })
})

describe('Dev mode is opt-in (MIRACLE_DEV=1 only)', () => {
  it('defaults to dev=false without MIRACLE_DEV=1 and shows first-run setup when no owner exists', () => {
    const freshDir = mkdtempSync(join(tmpdir(), 'miracle-optin-dev-'))
    try {
      const env = { ...process.env }
      delete env.MIRACLE_DEV
      delete env.NODE_ENV
      env.MIRACLE_DATA = freshDir

      const script = `
        const { Hono } = await import('hono')
        const { config } = await import('./server/core/config.ts')
        const { mountAuth } = await import('./server/core/auth.ts')
        const { AuthError, requireActor } = await import('./server/core/sigil.ts')
        const app = new Hono()
        app.onError((e, c) => c.json({ error: e.message }, e instanceof AuthError ? e.status : 500))
        const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
        app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
        mountAuth(app)
        app.get('/api/protected', (c) => c.json({ ok: true }))
        const stateBefore = await (await app.request('/api/auth/state')).json()
        const unauthStatus = (await app.request('/api/protected')).status
        const setupRes = await app.request('/api/auth/setup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'ash', name: 'Ash', password: 'a long enough secret' }),
        })
        const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? ''
        const stateAfter = await (await app.request('/api/auth/state', { headers: { cookie } })).json()
        console.log(JSON.stringify({ dev: config.dev, stateBefore, unauthStatus, setupStatus: setupRes.status, stateAfter }))
      `
      const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        cwd: resolve('.'),
        env,
        encoding: 'utf8',
      })
      const res = JSON.parse(out.trim().split('\n').pop()!)
      assert.equal(res.dev, false)
      assert.deepEqual(res.stateBefore, { setup: true, look: 'plain', me: null })
      assert.equal(res.unauthStatus, 401)
      assert.equal(res.setupStatus, 200)
      assert.equal(res.stateAfter.setup, false)
      assert.equal(res.stateAfter.me.dev, false)
      assert.equal(res.stateAfter.me.actor.role, 'owner')

      // Even NODE_ENV=development or MIRACLE_DEV=true must NOT enable dev mode.
      for (const extra of [{ NODE_ENV: 'development' }, { MIRACLE_DEV: '0' }, { MIRACLE_DEV: 'true' }]) {
        const out2 = execFileSync(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '-e', `const { config } = await import('./server/core/config.ts'); console.log(JSON.stringify(config.dev))`],
          { cwd: resolve('.'), env: { ...env, ...extra }, encoding: 'utf8' },
        )
        assert.equal(JSON.parse(out2.trim().split('\n').pop()!), false)
      }

      // Only MIRACLE_DEV=1 enables dev mode.
      const out3 = execFileSync(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', `const { config } = await import('./server/core/config.ts'); console.log(JSON.stringify(config.dev))`],
        { cwd: resolve('.'), env: { ...env, MIRACLE_DEV: '1', NODE_ENV: 'production' }, encoding: 'utf8' },
      )
      assert.equal(JSON.parse(out3.trim().split('\n').pop()!), true)
    } finally {
      rmSync(freshDir, { recursive: true, force: true })
    }
  })

  it('sets MIRACLE_DEV=1 in npm run dev, not in npm start or systemd unit', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    assert.match(pkg.scripts.dev, /MIRACLE_DEV=1/)
    assert.doesNotMatch(pkg.scripts.start, /MIRACLE_DEV=1/)
    const unit = readFileSync(resolve('scripts/miracle.service'), 'utf8')
    assert.doesNotMatch(unit, /MIRACLE_DEV=1/)
  })
})
