import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-backup-'))
const mirrorDir = mkdtempSync(join(tmpdir(), 'miracle-mirror-'))
const restoreRoot = mkdtempSync(join(tmpdir(), 'miracle-restore-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')
const epiphany = await import('../server/epiphany/index.ts')
const vigilMod = await import('../server/vigil/index.ts')
const backupMod = await import('../server/ark-backup/index.ts')
const { createNotesGit } = await import('../server/ark-backup/notes-git.ts')
const { MAGIC } = await import('../server/ark-backup/crypto.ts')
const { selectPrunable } = await import('../server/ark-backup/retention.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError || err instanceof AuthError || err instanceof SettingError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)
const core = makeCore(app)

orison.register(core)
epiphany.register(core)
const vigil = vigilMod.register(core, { timer: false })
const backup = backupMod.register(core, { notesDebounceMs: 60, notesSettleMs: 30 })

// Create real accounts: one owner and one member (to prove OYAU owner-only gating).
const ownerUser = sigil.users.create({ username: 'ash', name: 'Ash', role: 'owner', password: 'owner-password-123', tailscaleLogin: 'ash@ts', trustTailnet: true })
const memberUser = sigil.users.create({ username: 'guest', name: 'Guest', role: 'member', password: 'member-password-123', tailscaleLogin: 'guest@ts', trustTailnet: true })
const agentToken = sigil.issue('agt1', 'Test Agent')

const ownerHeaders = { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'application/json' }
const memberHeaders = { 'tailscale-user-login': memberUser.tailscaleLogin!, 'content-type': 'application/json' }
const agentHeaders = { authorization: `Bearer ${agentToken}`, 'content-type': 'application/json' }
const ownerActor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

const RESTORE_SCRIPT = resolve('scripts/restore.mjs')

after(() => {
  backup.dispose()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(mirrorDir, { recursive: true, force: true })
  rmSync(restoreRoot, { recursive: true, force: true })
})

describe('ark-backup: real backups', () => {
  it('initialises MIRACLE_DATA/notes as a git repo and commits changes with debounced commits', async () => {
    const res = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Backup Note', body: 'Remember to test backups thoroughly.' }),
    })
    assert.equal(res.status, 201)

    // Wait briefly for the debounced commit (30ms settle in test).
    await new Promise((r) => setTimeout(r, 250))

    const notesDir = join(dataDir, 'notes')
    assert.ok(existsSync(join(notesDir, '.git')), 'notes/.git should exist')
    const log = execFileSync('git', ['log', '--format=%an <%ae> | %s', '-n', '5'], { cwd: notesDir, encoding: 'utf8' }).trim()
    assert.match(log, /Miracle <hub@miracle\.local> \| \d+ notes? changed/)

    // A second clean commit is a no-op.
    const noop = await backup.commitNotes(ownerActor)
    assert.equal(noop.committed, false)

    // Modify two notes and call explicit commitNotes().
    const n2 = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Second Note', body: 'Another note body.' }),
    })
    assert.equal(n2.status, 201)
    const n3 = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Third Note', body: 'Third note body.' }),
    })
    assert.equal(n3.status, 201)

    const committed = await backup.commitNotes(ownerActor)
    assert.equal(committed.committed, true)
    assert.equal(committed.message, '2 notes changed')
  })

  it('enforces owner-only access on backup routes and gated tool backup.now', async () => {
    for (const headers of [memberHeaders, agentHeaders]) {
      assert.equal((await app.request('/api/backups', { headers })).status, 403)
      assert.equal((await app.request('/api/backups', { method: 'POST', headers })).status, 403)
      assert.equal((await app.request('/api/backups/miracle-2026-12-16-0900.tar.gz', { headers })).status, 403)
    }
    await assert.rejects(
      () => core.tools.call('backup.now', {}, { actor: { kind: 'agent', id: 'agt1' } }),
      /only an owner/,
    )
    // Path traversal is rejected.
    const bad = await app.request('/api/backups/..%2F..%2Fmiracle.db', { headers: ownerHeaders })
    assert.equal(bad.status, 400)
  })

  it('creates a full snapshot with note, artifact, uploads, plugin data, readable DB and excludes backups/worktrees/caches/tmp', async () => {
    // Create an artifact via Epiphany.
    const artRes = await app.request('/api/artifacts', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Status Page', html: '<h1>All Systems Nominal</h1>' }),
    })
    assert.equal(artRes.status, 201)
    const art = await artRes.json() as any

    // Add upload & plugin data files.
    mkdirSync(join(dataDir, 'uploads'), { recursive: true })
    writeFileSync(join(dataDir, 'uploads', 'diagram.txt'), 'binary-upload-payload')
    mkdirSync(join(dataDir, 'plugins', 'demo'), { recursive: true })
    writeFileSync(join(dataDir, 'plugins', 'demo', 'state.json'), '{"ok":true}')

    // Add excluded directories that must NOT enter the snapshot.
    mkdirSync(join(dataDir, 'worktrees', 'err_1'), { recursive: true })
    writeFileSync(join(dataDir, 'worktrees', 'err_1', 'junk.txt'), 'exclude-me')
    mkdirSync(join(dataDir, 'tmp'), { recursive: true })
    writeFileSync(join(dataDir, 'tmp', 'temp.txt'), 'exclude-me')
    mkdirSync(join(dataDir, 'caches'), { recursive: true })
    writeFileSync(join(dataDir, 'caches', 'blob.bin'), 'exclude-me')

    // Trigger snapshot via POST /api/backups as owner.
    const snapRes = await app.request('/api/backups', { method: 'POST', headers: ownerHeaders })
    assert.equal(snapRes.status, 201)
    const snap = await snapRes.json() as any
    assert.match(snap.name, /^miracle-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz$/)
    assert.ok(snap.size > 100)
    assert.equal(snap.mirrored, false)
    assert.equal(snap.encrypted, false)

    // GET /api/backups lists it.
    const listRes = await app.request('/api/backups', { headers: ownerHeaders })
    assert.equal(listRes.status, 200)
    const list = await listRes.json() as any[]
    assert.ok(list.some((b) => b.name === snap.name && b.size === snap.size && b.mirrored === false && b.encrypted === false))

    // GET /api/backups/:name downloads the exact archive bytes.
    const dlRes = await app.request(`/api/backups/${snap.name}`, { headers: ownerHeaders })
    assert.equal(dlRes.status, 200)
    assert.equal(dlRes.headers.get('content-type'), 'application/gzip')
    const dlBuf = Buffer.from(await dlRes.arrayBuffer())
    assert.equal(dlBuf.length, snap.size)

    // Verify archive entries with standard system `tar -tzf` as an interoperability check.
    const tarList = execFileSync('tar', ['-tzf', snap.path], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
    assert.ok(tarList.includes('miracle.db'), 'snapshot includes miracle.db')
    assert.ok(tarList.some((e) => e.startsWith('notes/.git/')), 'snapshot includes notes/.git')
    assert.ok(tarList.some((e) => e.startsWith('notes/') && e.endsWith('.md')), 'snapshot includes notes')
    assert.ok(tarList.some((e) => e.startsWith(`artifacts/${art.id}/`)), 'snapshot includes artifact')
    assert.ok(tarList.includes('uploads/diagram.txt'), 'snapshot includes uploads')
    assert.ok(tarList.includes('plugins/demo/state.json'), 'snapshot includes plugin data')
    assert.ok(!tarList.some((e) => e.startsWith('backups/')), 'excludes backups/')
    assert.ok(!tarList.some((e) => e.startsWith('worktrees/')), 'excludes worktrees/')
    assert.ok(!tarList.some((e) => e.startsWith('tmp/')), 'excludes tmp/')
    assert.ok(!tarList.some((e) => e.startsWith('caches/')), 'excludes caches/')
    assert.ok(!tarList.some((e) => e === 'miracle.db-wal' || e === 'miracle.db-shm'), 'excludes live WAL/SHM')

    // Round-trip via scripts/restore.mjs into an empty folder.
    const outDir = join(restoreRoot, 'plain')
    const out = execFileSync(process.execPath, [RESTORE_SCRIPT, snap.path, outDir], { encoding: 'utf8' })
    assert.match(out, /sha256 verified/)
    assert.match(out, /miracle\.db integrity ok/)

    // Verify restored database is readable and contains real user + scroll rows.
    const restoredDb = new DatabaseSync(join(outDir, 'miracle.db'), { readOnly: true })
    try {
      const uRow: any = restoredDb.prepare('SELECT username, role FROM users WHERE username = ?').get('ash')
      assert.equal(uRow?.role, 'owner')
      const evRow: any = restoredDb.prepare("SELECT summary FROM scroll WHERE type = 'artifact.created' ORDER BY id DESC LIMIT 1").get()
      assert.match(evRow?.summary ?? '', /Status Page/)
    } finally {
      restoredDb.close()
    }
    // Verify restored note, git history, artifact HTML, upload, plugin data.
    const restoredNotes = (readdirSync(join(outDir, 'notes'), { recursive: true }) as string[]).filter((f) => f.endsWith('.md') && !f.startsWith('.'))
    assert.ok(restoredNotes.length >= 3, `expected >=3 restored notes, got ${restoredNotes.length}`)
    assert.ok(restoredNotes.some((f) => readFileSync(join(outDir, 'notes', f), 'utf8').includes('Remember to test backups thoroughly.')))
    const gitLog = execFileSync('git', ['log', '--oneline'], { cwd: join(outDir, 'notes'), encoding: 'utf8' })
    assert.match(gitLog, /notes? changed/)
    const restoredArtFiles = readdirSync(join(outDir, 'artifacts', art.id), { recursive: true }) as string[]
    const htmlFile = restoredArtFiles.find((f) => f.endsWith('.html'))
    assert.ok(htmlFile, 'restored artifact contains HTML file')
    assert.match(readFileSync(join(outDir, 'artifacts', art.id, htmlFile), 'utf8'), /All Systems Nominal/)
    assert.equal(readFileSync(join(outDir, 'uploads', 'diagram.txt'), 'utf8'), 'binary-upload-payload')
    assert.equal(readFileSync(join(outDir, 'plugins', 'demo', 'state.json'), 'utf8'), '{"ok":true}')

    // Falsification: restore.mjs refuses a non-empty target folder and refuses a bad sha256.
    assert.throws(
      () => execFileSync(process.execPath, [RESTORE_SCRIPT, snap.path, outDir], { stdio: 'pipe' }),
      /not empty/,
    )
    assert.throws(
      () => execFileSync(process.execPath, [RESTORE_SCRIPT, snap.path, join(restoreRoot, 'bad-sha'), '--sha256', '0'.repeat(64)], { stdio: 'pipe' }),
      /SHA-256 mismatch/,
    )
  })

  it('mirrors and encrypts snapshots with Ark backup.passphrase and decrypts cleanly via restore.mjs', async () => {
    core.settings.set('backup.mirrorDir', mirrorDir, ownerActor)
    const pass = 'very-secret-backup-passphrase-42'
    core.ark.set('backup', 'passphrase', pass)

    // Invoke via gated tool `backup.now` as owner.
    const snap = await core.tools.call('backup.now', {}, { actor: ownerActor }) as any
    assert.equal(snap.mirrored, true)
    assert.equal(snap.encrypted, true)
    assert.ok(snap.mirrorPath?.endsWith('.tar.gz.enc'))
    assert.ok(existsSync(snap.mirrorPath))
    assert.ok(existsSync(`${snap.mirrorPath}.sha256`))

    // Check MIRBAK01 header magic on the encrypted mirror file.
    const rawEnc = readFileSync(snap.mirrorPath)
    assert.ok(rawEnc.subarray(0, 8).equals(MAGIC), 'encrypted mirror starts with MIRBAK01')

    // GET /api/backups reports mirrored & encrypted.
    const list = await (await app.request('/api/backups', { headers: ownerHeaders })).json() as any[]
    const item = list.find((b) => b.name === snap.name)
    assert.equal(item?.mirrored, true)
    assert.equal(item?.encrypted, true)

    // Wrong passphrase fails cleanly.
    const badDir = join(restoreRoot, 'wrong-pass')
    assert.throws(
      () => execFileSync(process.execPath, [RESTORE_SCRIPT, snap.mirrorPath, badDir, '--passphrase', 'wrong-pass'], { stdio: 'pipe' }),
      /Decryption failed/,
    )

    // Tampered ciphertext fails GCM authentication cleanly.
    const tamperedPath = join(restoreRoot, 'tampered.tar.gz.enc')
    const tamperedBytes = Buffer.from(rawEnc)
    tamperedBytes[60] ^= 0xff
    writeFileSync(tamperedPath, tamperedBytes)
    assert.throws(
      () => execFileSync(process.execPath, [RESTORE_SCRIPT, tamperedPath, join(restoreRoot, 'tampered-out'), '--passphrase', pass], { stdio: 'pipe' }),
      /Decryption failed/,
    )

    // Correct passphrase decrypts, verifies sha256, unpacks, and passes DB integrity check.
    const decDir = join(restoreRoot, 'decrypted')
    const out = execFileSync(
      process.execPath,
      [RESTORE_SCRIPT, snap.mirrorPath, decDir, '--passphrase-env', 'TEST_BAK_PASS'],
      { encoding: 'utf8', env: { ...process.env, TEST_BAK_PASS: pass } },
    )
    assert.match(out, /decrypted \(MIRBAK01\)/)
    assert.match(out, /sha256 verified/)
    assert.match(out, /miracle\.db integrity ok/)
    assert.equal(readFileSync(join(decDir, 'uploads', 'diagram.txt'), 'utf8'), 'binary-upload-payload')

    // Clean passphrase for subsequent tests.
    core.ark.delete('backup', 'passphrase')
  })

  it('prunes daily and weekly retention in both local and mirror folders without touching unrelated files', () => {
    // Pure unit check on selectPrunable across 6 weeks of daily snapshots.
    const names: string[] = []
    const base = new Date(Date.UTC(2026, 10, 1, 2, 0)) // 2026-11-01
    for (let d = 0; d < 42; d++) {
      const dt = new Date(base.getTime() + d * 86_400_000)
      const pad = (n: number) => String(n).padStart(2, '0')
      names.push(`miracle-${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}-0200.tar.gz`)
    }
    const drop = selectPrunable(names, 7, 4)
    const kept = names.filter((n) => !drop.includes(n))
    // 7 most recent days + up to 4 most recent ISO weeks (some overlap with the 7 days).
    assert.ok(kept.length >= 7 && kept.length <= 11, `expected 7..11 kept, got ${kept.length}`)
    assert.ok(drop.length >= 31, `expected >=31 dropped, got ${drop.length}`)

    // Real filesystem pruning in both backups/full and mirrorDir.
    const fullDir = join(dataDir, 'backups', 'full')
    const testMirror = mkdtempSync(join(tmpdir(), 'miracle-prune-mirror-'))
    try {
      // Clear existing snapshots in fullDir to test exact counts cleanly.
      for (const f of readdirSync(fullDir)) rmSync(join(fullDir, f), { force: true })

      const dates = [
        '2026-10-01-0300',
        '2026-10-08-0300',
        '2026-10-15-0300',
        '2026-10-22-0300',
        '2026-10-29-0300',
        '2026-10-30-0300',
        '2026-10-31-0300',
      ]
      for (const d of dates) {
        writeFileSync(join(fullDir, `miracle-${d}.tar.gz`), 'x')
        writeFileSync(join(fullDir, `miracle-${d}.tar.gz.sha256`), '0'.repeat(64))
        writeFileSync(join(testMirror, `miracle-${d}.tar.gz.enc`), 'x')
        writeFileSync(join(testMirror, `miracle-${d}.tar.gz.enc.sha256`), '0'.repeat(64))
      }
      writeFileSync(join(testMirror, 'unrelated.txt'), 'do-not-delete')

      core.settings.set('backup.mirrorDir', testMirror, ownerActor)
      core.settings.set('backup.keepDaily', 2, ownerActor)
      core.settings.set('backup.keepWeekly', 2, ownerActor)

      const res = backup.prune(ownerActor)
      assert.equal(res.localRemoved.length, 4)
      assert.equal(res.mirrorRemoved.length, 4)

      const leftLocal = readdirSync(fullDir).filter((f) => f.endsWith('.tar.gz')).sort()
      const leftMirror = readdirSync(testMirror).filter((f) => f.endsWith('.tar.gz.enc')).sort()
      // Keeps newest 2 days (Oct 31, Oct 30 — both in week 44) plus newest of week 43 (Oct 22).
      assert.deepEqual(leftLocal, [
        'miracle-2026-10-22-0300.tar.gz',
        'miracle-2026-10-30-0300.tar.gz',
        'miracle-2026-10-31-0300.tar.gz',
      ])
      assert.deepEqual(leftMirror, [
        'miracle-2026-10-22-0300.tar.gz.enc',
        'miracle-2026-10-30-0300.tar.gz.enc',
        'miracle-2026-10-31-0300.tar.gz.enc',
      ])
      // Sidecars for dropped snapshots were also removed; unrelated file kept.
      assert.equal(existsSync(join(fullDir, 'miracle-2026-10-01-0300.tar.gz.sha256')), false)
      assert.equal(existsSync(join(testMirror, 'unrelated.txt')), true)
    } finally {
      rmSync(testMirror, { recursive: true, force: true })
      core.settings.reset('backup.keepDaily', ownerActor)
      core.settings.reset('backup.keepWeekly', ownerActor)
    }
  })

  it('registers Vigil office backup (order 12, 24h, needsModel false, on) and manages backup:nomirror finding', async () => {
    const view = await vigil.view()
    const office = view.offices.find((o) => o.id === 'backup')
    assert.ok(office, 'backup office is registered')
    assert.equal(office.everyHours, 24)
    assert.equal(office.needsModel, false)
    assert.equal(office.enabled, true)

    // Order check: housekeeping (10) comes right before backup (12) which comes before ladder (20).
    const idxHouse = view.offices.findIndex((o) => o.id === 'housekeeping')
    const idxBackup = view.offices.findIndex((o) => o.id === 'backup')
    const idxLadder = view.offices.findIndex((o) => o.id === 'ladder')
    assert.ok(idxHouse < idxBackup && idxBackup < idxLadder, 'backup office order is 12 (between housekeeping and ladder)')

    // Run without mirror -> raises finding backup:nomirror (kind: machine).
    core.settings.set('backup.mirrorDir', '', ownerActor)
    const run1 = await vigil.run('backup', true)
    assert.equal(run1.outcome, 'done')
    assert.match(run1.summary, /Saved miracle-/)
    assert.match(run1.summary, /not mirrored/)

    const open1 = vigil.findings().filter((f) => f.office === 'backup')
    assert.equal(open1.length, 1)
    assert.equal(open1[0].kind, 'machine')
    assert.match(open1[0].body, /backup\.mirrorDir/)

    // Configure a working mirror -> next run verifies mirror and resolves backup:nomirror.
    core.settings.set('backup.mirrorDir', mirrorDir, ownerActor)
    const run2 = await vigil.run('backup', true)
    assert.equal(run2.outcome, 'done')
    assert.match(run2.summary, /mirrored/)

    const open2 = vigil.findings().filter((f) => f.office === 'backup')
    assert.equal(open2.length, 0, 'backup:nomirror finding resolved once mirror works')
  })

  it('logs missing git once in the Scroll and carries on without failing', async () => {
    const before = core.scroll.query({ type: 'backup.git.missing' }).length
    const noGit = createNotesGit(core, { gitBin: 'definitely-nonexistent-git-binary-xyz' })
    const r1 = await noGit.commitNow(ownerActor)
    const r2 = await noGit.commitNow(ownerActor)
    noGit.dispose()
    assert.equal(r1.gitMissing, true)
    assert.equal(r2.gitMissing, true)
    const afterEvents = core.scroll.query({ type: 'backup.git.missing' })
    assert.equal(afterEvents.length - before, 1, 'git missing is logged once, not on every call')
  })
})
