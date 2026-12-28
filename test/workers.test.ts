import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-workers-test-'))
const reposDir = mkdtempSync(join(tmpdir(), 'miracle-workers-repos-'))
const binsDir = mkdtempSync(join(tmpdir(), 'miracle-workers-bins-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { requireActor, requireYou } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerSeraph, createChoir } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { detectSandbox, sandboxWatchtower, wrap } = await import('../server/ophanim/sandbox.ts')
const { detectWorkerQuestion } = await import('../server/ophanim/scryer.ts')
const { clearWorkerDetectCache, isCloudWorker } = await import('../server/ophanim/workers/index.ts')
const { findOnPathSync } = await import('../server/ophanim/workers/detect.ts')

const ORIG_PATH = process.env.PATH ?? ''
const OWNER = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

function makeTempGitRepo(name: string): string {
  const dir = join(reposDir, name)
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@local'])
  writeFileSync(join(dir, 'README.md'), '# Workers Test Repo\n', 'utf8')
  execFileSync('git', ['-C', dir, 'add', '.'])
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'])
  return dir
}

function makeFakeBin(dir: string, name: string, script: string): string {
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\n${script}\n`, 'utf8')
  chmodSync(p, 0o755)
  return p
}

function makeApp(core?: ReturnType<typeof makeCore>) {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof SettingError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  if (core) {
    app.get('/api/settings', (c) => c.json(core.settings.groups()))
    app.patch('/api/settings', requireYou, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      for (const [k, v] of Object.entries(body)) {
        if (v !== null) core.settings.set(k, v, c.get('actor'))
        else core.settings.reset(k, c.get('actor'))
      }
      return c.json(core.settings.groups())
    })
    app.get('/api/watchtowers', async (c) => c.json(await core.watch.all()))
  }
  return app
}

async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

after(() => {
  process.env.PATH = ORIG_PATH
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(reposDir, { recursive: true, force: true })
  rmSync(binsDir, { recursive: true, force: true })
})

describe('Workers registry, Grok, Sandbox, Settings, and Question Loop', () => {
  it('detects workers on a temp PATH (with 60s cache) and refuses missing or disabled workers before creating a worktree', async () => {
    const fakeBinDir = mkdtempSync(join(binsDir, 'reg-'))
    const agyHitsFile = join(fakeBinDir, 'agy-hits.log')

    makeFakeBin(fakeBinDir, 'pi', 'if [ "$1" = "--version" ]; then echo "0.9.5"; fi')
    makeFakeBin(
      fakeBinDir,
      'agy',
      `echo hit >> "${agyHitsFile}"
if [ "$1" = "--version" ]; then echo "1.5.99"; exit 0; fi
if [ "$1" = "models" ]; then printf "Fetching available models...\\ngemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-carbon-high\\tGemini 4 Carbon (High)\\n"; exit 0; fi`,
    )
    makeFakeBin(
      fakeBinDir,
      'grok',
      `if [ "$1" = "--version" ]; then echo "grok 1.0.98 [test]"; exit 0; fi
if [ "$1" = "models" ]; then printf "Available models:\\n  * grok-4.7 (default)\\n  - grok-4.6\\n"; exit 0; fi`,
    )
    // Intentionally omit `claude` so it is missing on this PATH.

    const baseBin = '/usr/bin:/bin'
    process.env.PATH = `${fakeBinDir}:${baseBin}`
    clearWorkerDetectCache()

    const repo = makeTempGitRepo('reg-repo')
    const app = makeApp()
    const core = makeCore(app)
    app.patch('/api/settings', requireYou, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      for (const [k, v] of Object.entries(body)) {
        if (v !== null) core.settings.set(k, v, c.get('actor'))
        else core.settings.reset(k, c.get('actor'))
      }
      return c.json(core.settings.groups())
    })
    core.services.ladder = {
      get: () => ({ id: 'proj-reg', path: repo, dispensation: 'ask_first', remembrance: [] }),
      list: () => [{ id: 'proj-reg', path: repo }],
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    try {
      const res1 = await app.request('/api/workers')
      assert.equal(res1.status, 200)
      const list1: any[] = await res1.json()

      const pi = list1.find((w) => w.id === 'pi')
      const agy = list1.find((w) => w.id === 'agy')
      const claude = list1.find((w) => w.id === 'claude')
      const grok = list1.find((w) => w.id === 'grok')
      const mock = list1.find((w) => w.id === 'mock')

      assert.ok(pi && agy && claude && grok && mock, 'all expected workers listed in dev/test')
      assert.equal(pi.where, 'local')
      assert.equal(pi.installed, true)
      assert.equal(pi.version, '0.9.5')
      assert.equal(pi.enabled, true)

      assert.equal(agy.where, 'cloud')
      assert.equal(agy.installed, true)
      assert.equal(agy.version, '1.5.99')
      assert.deepEqual(agy.models, ['gemini-4-neon-high', 'gemini-4-carbon-high'])
      assert.equal(agy.enabled, true)

      assert.equal(grok.where, 'cloud')
      assert.equal(grok.installed, true)
      assert.equal(grok.version, 'grok 1.0.98 [test]')
      assert.deepEqual(grok.models, ['grok-4.7', 'grok-4.6'])
      assert.equal(isCloudWorker(core, 'grok'), true)

      assert.equal(claude.installed, false)
      assert.equal(claude.enabled, false)
      assert.match(claude.note, /claude is not installed on this machine/i)

      // 60s cache: calling GET /api/workers again must not re-run fake agy.
      const hitsAfterFirst = readFileSync(agyHitsFile, 'utf8').trim().split('\n').length
      const res2 = await app.request('/api/workers')
      assert.equal(res2.status, 200)
      const hitsAfterSecond = readFileSync(agyHitsFile, 'utf8').trim().split('\n').length
      assert.equal(hitsAfterSecond, hitsAfterFirst)

      // Refusing a missing worker: 400 with the sentence, before any worktree is created.
      const wtDir = join(dataDir, 'worktrees')
      const beforeWts = existsSync(wtDir) ? readdirSync(wtDir) : []
      const missingRes = await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'proj-reg', title: 'Missing', brief: 'Do it', worker: 'claude', start: true }),
      })
      assert.equal(missingRes.status, 400)
      const missingBody: any = await missingRes.json()
      assert.match(missingBody.error, /claude is not installed on this machine/i)
      const afterMissingWts = existsSync(wtDir) ? readdirSync(wtDir) : []
      assert.deepEqual(afterMissingWts, beforeWts)

      // Disable an installed worker via settings (applies without restart).
      const patchRes = await app.request('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ 'ophanim.worker.agy.enabled': false }),
      })
      assert.equal(patchRes.status, 200)

      const listAfterDisable: any[] = await (await app.request('/api/workers')).json()
      const agyDisabled = listAfterDisable.find((w) => w.id === 'agy')
      assert.equal(agyDisabled.installed, true)
      assert.equal(agyDisabled.enabled, false)
      assert.match(agyDisabled.note, /disabled/i)

      // Starting directly fails with 400 before creating a worktree.
      const disabledStart = await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'proj-reg', title: 'Disabled', brief: 'Do it', worker: 'agy', start: true }),
      })
      assert.equal(disabledStart.status, 400)
      assert.match((await disabledStart.json() as any).error, /agy is disabled/i)

      // Creating without start then calling POST /start also refuses with 400 and no worktree.
      const queuedAgy: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'proj-reg', title: 'Deferred', brief: 'Do it', worker: 'agy', start: false }),
      })).json()
      const startDisabled = await app.request(`/api/errands/${queuedAgy.id}/start`, { method: 'POST' })
      assert.equal(startDisabled.status, 400)
      assert.match((await startDisabled.json() as any).error, /agy is disabled/i)
      assert.ok(!existsSync(join(wtDir, queuedAgy.id)))
    } finally {
      core.settings.reset('ophanim.worker.agy.enabled', OWNER)
      process.env.PATH = ORIG_PATH
      clearWorkerDetectCache()
      await core.services.ophanim.dispose()
    }
  })

  it('runs the Grok adapter against a fake grok binary (multi-turn prior summary + unsandboxed Petition gate)', async () => {
    const fakeBinDir = mkdtempSync(join(binsDir, 'grok-'))
    const logDir = mkdtempSync(join(binsDir, 'grok-logs-'))
    // Fake grok script: parses --cwd, --prompt-file, -m, --always-approve.
    // On turn 1 it writes only partial work (done_when fails); on turn 2 it writes `grok-done.txt` with the received prompt!
    makeFakeBin(
      fakeBinDir,
      'grok',
      `if [ "$1" = "--version" ]; then echo "grok 1.0.98"; exit 0; fi
if [ "$1" = "models" ]; then echo "  - grok-4.6"; exit 0; fi
CWD=""
PROMPT_FILE=""
MODEL=""
ALWAYS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --cwd) CWD="$2"; shift 2 ;;
    --prompt-file) PROMPT_FILE="$2"; shift 2 ;;
    -m) MODEL="$2"; shift 2 ;;
    --always-approve) ALWAYS=1; shift ;;
    *) shift ;;
  esac
done
if [ "$ALWAYS" != "1" ] || [ -z "$CWD" ] || [ -z "$PROMPT_FILE" ]; then
  echo "missing required args" >&2
  exit 2
fi
cd "$CWD"
if [ ! -f ".grok-turn1" ]; then
  echo "1" > .grok-turn1
  printf "TURN1_SUMMARY: inspected repo with model=%s\\n" "$MODEL"
  exit 0
fi
cp "$PROMPT_FILE" "grok-turn2-prompt.txt"
printf "model=%s\\n" "$MODEL" > grok-done.txt
echo "TURN2_COMPLETE: created grok-done.txt"
`,
    )

    const bwrapBin = findOnPathSync('bwrap')
    const bwrapDir = bwrapBin ? dirname(bwrapBin) : ''
    process.env.PATH = [fakeBinDir, bwrapDir, '/usr/bin', '/bin'].filter(Boolean).join(':')
    clearWorkerDetectCache()

    const repo = makeTempGitRepo('grok-repo')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-grok', path: repo, dispensation: 'ask_first', remembrance: [] }),
      node: (_p: string, n: string) => n === 'g1' ? { id: 'g1', title: 'Grok task', done_when: 'test -f grok-done.txt' } : null,
      list: () => [{ id: 'proj-grok', path: repo }],
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)
    core.settings.set('ophanim.worker.grok.enabled', true, OWNER)
    core.settings.set('ophanim.worker.grok.model', 'grok-4.6', OWNER)

    try {
      // Part A: Run unsandboxed (`ophanim.sandbox = 'off'`) -> must require Petition once, not twice,
      // and must note "ran without a sandbox" in first transcript line and Seal!
      core.settings.set('ophanim.sandbox', 'off', OWNER)

      // Verify GET /api/workers notes unsandboxed mode
      const workersOff: any[] = await (await app.request('/api/workers')).json()
      const grokInfo = workersOff.find((w) => w.id === 'grok')
      assert.match(grokInfo.note, /without a sandbox/i)

      // Denied Petition must fail errand without running grok
      const deniedErrand = await core.services.ophanim.create({
        project: 'proj-grok',
        title: 'Grok denied unsandboxed',
        brief: 'Write grok-done.txt',
        node: 'g1',
        worker: 'grok',
        start: true,
      })
      await waitUntil(() => core.services.altar.list({ state: 'open' }).some((p: any) => p.errand === deniedErrand.id))
      const denyPet = core.services.altar.list({ state: 'open' }).find((p: any) => p.errand === deniedErrand.id)
      assert.equal(denyPet.undoable, false)
      assert.match(denyPet.question, /without a sandbox/i)
      await core.services.altar.answer(denyPet.id, 1, OWNER)
      await waitUntil(async () => (await core.services.ophanim.get(deniedErrand.id))?.state === 'failed')

      // Approved Petition -> Turn 1 runs, done_when fails, Turn 2 runs WITHOUT a 2nd Petition,
      // receives prior summary in prompt file, and completes to review_ready!
      const okErrand = await core.services.ophanim.create({
        project: 'proj-grok',
        title: 'Grok multi-turn',
        brief: 'Create grok-done.txt cleanly.',
        node: 'g1',
        worker: 'grok',
        start: true,
      })
      await waitUntil(() => core.services.altar.list({ state: 'open' }).some((p: any) => p.errand === okErrand.id))
      const allowPet = core.services.altar.list({ state: 'open' }).find((p: any) => p.errand === okErrand.id)
      await core.services.altar.answer(allowPet.id, 0, OWNER)

      await waitUntil(async () => (await core.services.ophanim.get(okErrand.id))?.state === 'review_ready')
      const detail = (await core.services.ophanim.get(okErrand.id))!
      assert.equal(detail.state, 'review_ready')
      assert.equal(detail.seal?.verdict, 'pass')
      // First transcript message and Seal both say "ran without a sandbox"
      assert.match(detail.messages[0].text, /ran without a sandbox/i)
      assert.match(detail.seal!.diffSummary, /ran without a sandbox/i)
      // Coalesced stdout messages from turn 1 and turn 2
      assert.ok(detail.messages.some((m: any) => m.role === 'worker' && m.kind === 'text' && m.text.includes('TURN1_SUMMARY: inspected repo with model=grok-4.6')))
      assert.ok(detail.messages.some((m: any) => m.role === 'worker' && m.kind === 'text' && m.text.includes('TURN2_COMPLETE')))
      // Turn 2 prompt file included the prior summary from Turn 1
      assert.ok(detail.diff?.includes('TURN1_SUMMARY: inspected repo with model=grok-4.6'))
      // Only ONE Petition was opened for this errand (first turn only!)
      const allPetsForErrand = core.services.altar.list().filter((p: any) => p.errand === okErrand.id)
      assert.equal(allPetsForErrand.length, 1)

      // Part B: If bwrap is available on Linux, run Grok inside real sandbox -> NO Petition required!
      if (detectSandbox().available) {
        core.settings.set('ophanim.sandbox', 'auto', OWNER)
        core.settings.set('ophanim.worker.grok.model', 'grok-4.7', OWNER)
        const sbErrand = await core.services.ophanim.create({
          project: 'proj-grok',
          title: 'Grok sandboxed',
          brief: 'Create grok-done.txt inside bwrap.',
          node: 'g1',
          worker: 'grok',
          start: true,
        })
        await waitUntil(async () => (await core.services.ophanim.get(sbErrand.id))?.state === 'review_ready')
        const sbDetail = (await core.services.ophanim.get(sbErrand.id))!
        assert.equal(sbDetail.seal?.verdict, 'pass')
        assert.ok(!/ran without a sandbox/i.test(sbDetail.seal!.diffSummary))
        // Model setting change applied without restart (grok-4.7)!
        assert.ok(sbDetail.diff?.includes('model=grok-4.7'))
        // Zero Petitions opened when sandboxed!
        assert.equal(core.services.altar.list().filter((p: any) => p.errand === sbErrand.id).length, 0)
      }
    } finally {
      core.settings.reset('ophanim.sandbox', OWNER)
      core.settings.reset('ophanim.worker.grok.model', OWNER)
      process.env.PATH = ORIG_PATH
      clearWorkerDetectCache()
      rmSync(logDir, { recursive: true, force: true })
      await core.services.ophanim.dispose()
    }
  })

  it('isolates filesystem, hides dataDir and other projects, and commits inside real bwrap sandbox (or skips if bwrap unavailable)', (t) => {
    const avail = detectSandbox()
    if (!avail.available) {
      t.skip(avail.reason ?? 'bwrap not installed on this machine')
      return
    }

    // Use /var/tmp (outside /tmp) so --ro-bind / / and --tmpfs hides are exercised directly rather than only via --tmpfs /tmp.
    const sbBase = existsSync('/var/tmp') ? '/var/tmp' : tmpdir()
    const sbRoot = mkdtempSync(join(sbBase, 'miracle-bwrap-real-'))
    const repo = join(sbRoot, 'repo')
    const otherProj = join(sbRoot, 'other-project')
    const sbData = join(sbRoot, 'data')
    const sbTmp = join(sbData, 'tmp', 'err1')
    const wtPath = join(sbData, 'worktrees', 'err1')

    execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' })
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test'])
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@local'])
    writeFileSync(join(repo, 'README.md'), '# Sandbox Repo\n', 'utf8')
    execFileSync('git', ['-C', repo, 'add', '.'])
    execFileSync('git', ['-C', repo, 'commit', '-m', 'init'], { stdio: 'pipe' })

    execFileSync('mkdir', ['-p', otherProj, sbData, sbTmp])
    writeFileSync(join(otherProj, 'secret.txt'), 'OTHER_PROJECT_SECRET', 'utf8')
    writeFileSync(join(sbData, 'ark.key'), 'SUPER_SECRET_ARK_KEY', 'utf8')
    execFileSync('git', ['-C', repo, 'worktree', 'add', wtPath, '-b', 'errand/bwrap-1'], { stdio: 'pipe' })

    try {
      const wrapped = wrap('sh', ['-c', [
        'echo "inside-ok" > sandbox-file.txt',
        'if echo bad > /etc/miracle-should-fail 2>/dev/null; then echo "OUTSIDE_ETC_ALLOWED"; exit 11; fi',
        `if echo bad > "${repo}/outside-repo.txt" 2>/dev/null; then echo "REPO_WRITE_ALLOWED"; exit 12; fi`,
        `if cat "${join(sbData, 'ark.key')}" 2>/dev/null; then echo "DATA_DIR_READABLE"; exit 13; fi`,
        `if cat "${join(otherProj, 'secret.txt')}" 2>/dev/null; then echo "OTHER_PROJECT_READABLE"; exit 14; fi`,
        'git add sandbox-file.txt',
        'git -c user.name=Sandbox -c user.email=sb@local commit -m "commit from sandbox"',
      ].join(' && ')], {
        cwd: wtPath,
        network: false,
        dataDir: sbData,
        tmpDir: sbTmp,
        hiddenDirs: [otherProj],
        mode: 'auto',
      })

      assert.equal(wrapped.sandboxed, true)
      assert.ok(wrapped.args.includes('--unshare-net'))
      assert.ok(wrapped.args.includes('--unshare-pid'))
      assert.ok(wrapped.args.includes('--die-with-parent'))
      assert.ok(wrapped.args.includes('--new-session'))
      assert.ok(wrapped.args.includes('--tmpfs'))

      execFileSync(wrapped.cmd, wrapped.args, { cwd: wtPath, stdio: 'pipe' })

      // 1. Write inside worktree succeeded
      assert.equal(readFileSync(join(wtPath, 'sandbox-file.txt'), 'utf8').trim(), 'inside-ok')
      // 2. Outside repo working tree remained read-only and untouched
      assert.ok(!existsSync(join(repo, 'outside-repo.txt')))
      // 3. Commit made inside sandbox landed in the host git repo!
      const log = execFileSync('git', ['-C', repo, 'log', '--oneline', 'errand/bwrap-1'], { encoding: 'utf8' })
      assert.match(log, /commit from sandbox/)
    } finally {
      try { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', wtPath], { stdio: 'pipe' }) } catch { /* ignore */ }
      rmSync(sbRoot, { recursive: true, force: true })
    }
  })

  it('degrades sandbox gracefully when missing or off, enforces required mode, and publishes sandbox Watchtower', async () => {
    // 1. Degraded wrap on non-Linux and missing bwrap
    const winWrap = wrap('echo', ['hi'], { cwd: dataDir, network: false, mode: 'auto', platform: 'win32' })
    assert.equal(winWrap.sandboxed, false)
    assert.equal(winWrap.cmd, 'echo')
    assert.deepEqual(winWrap.args, ['hi'])

    const missingWrap = wrap('echo', ['hi'], { cwd: dataDir, network: true, mode: 'auto', bwrapPath: null })
    assert.equal(missingWrap.sandboxed, false)
    assert.equal(missingWrap.cmd, 'echo')

    assert.throws(
      () => wrap('echo', ['hi'], { cwd: dataDir, network: false, mode: 'required', bwrapPath: null }),
      /required/i,
    )

    // 2. Watchtower states: on, off, missing (warn vs down)
    const wtOff = sandboxWatchtower('off', { bwrapPath: '/usr/bin/bwrap', platform: 'linux' })
    assert.equal(wtOff.id, 'sandbox')
    assert.equal(wtOff.group, 'host')
    assert.equal(wtOff.value, 'off')

    const wtOn = sandboxWatchtower('auto', { bwrapPath: '/usr/bin/bwrap', platform: 'linux' })
    assert.equal(wtOn.status, 'ok')
    assert.equal(wtOn.value, 'on')

    const wtMissingAuto = sandboxWatchtower('auto', { bwrapPath: null, platform: 'linux' })
    assert.equal(wtMissingAuto.status, 'warn')
    assert.equal(wtMissingAuto.value, 'missing')

    const wtMissingReq = sandboxWatchtower('required', { bwrapPath: null, platform: 'linux' })
    assert.equal(wtMissingReq.status, 'down')
    assert.equal(wtMissingReq.value, 'missing')

    // 3. Required mode blocks POST /api/errands when bwrap is absent on PATH
    const emptyBin = mkdtempSync(join(binsDir, 'nobwrap-'))
    process.env.PATH = emptyBin
    clearWorkerDetectCache()

    const app = makeApp()
    const core = makeCore(app)
    app.get('/api/watchtowers', async (c) => c.json(await core.watch.all()))
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)
    core.settings.set('ophanim.sandbox', 'required', OWNER)

    try {
      const res = await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'p1', title: 'Needs sandbox', brief: 'Work', worker: 'mock', start: true }),
      })
      assert.equal(res.status, 400)
      const body: any = await res.json()
      assert.match(body.error, /sandbox is required/i)

      const tiles: any[] = await (await app.request('/api/watchtowers')).json()
      const sbTile = tiles.find((x) => x.id === 'sandbox')
      assert.ok(sbTile)
      assert.equal(sbTile.group, 'host')
      assert.equal(sbTile.value, 'missing')
      assert.equal(sbTile.status, 'down')
    } finally {
      core.settings.reset('ophanim.sandbox', OWNER)
      process.env.PATH = ORIG_PATH
      clearWorkerDetectCache()
      await core.services.ophanim.dispose()
    }
  })

  it('defines all ophanim settings with human descriptions and applies changes live without restart (including worktree reaper)', async () => {
    const repo = makeTempGitRepo('settings-repo')
    const app = makeApp()
    const core = makeCore(app)
    app.get('/api/settings', (c) => c.json(core.settings.groups()))
    app.patch('/api/settings', requireYou, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      for (const [k, v] of Object.entries(body)) {
        if (v !== null) core.settings.set(k, v, c.get('actor'))
        else core.settings.reset(k, c.get('actor'))
      }
      return c.json(core.settings.groups())
    })
    core.services.ladder = {
      get: () => ({ id: 'proj-set', path: repo, dispensation: 'ask_first', remembrance: [] }),
      list: () => [{ id: 'proj-set', path: repo }],
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    try {
      const groups: any[] = await (await app.request('/api/settings')).json()
      const oph = groups.find((g) => g.id === 'ophanim')
      assert.ok(oph)

      const byKey = new Map<string, any>(oph.settings.map((s: any) => [s.key, s]))
      const requiredKeys = [
        'ophanim.defaultWorker',
        'ophanim.cloudMax',
        'ophanim.sandbox',
        'ophanim.maxMinutes',
        'ophanim.stallMinutes',
        'ophanim.doneWhenMinutes',
        'ophanim.keepWorktreeDays',
        'ophanim.worker.hermes.enabled',
        'ophanim.worker.hermes.model',
        'ophanim.worker.pi.enabled',
        'ophanim.worker.pi.model',
        'ophanim.worker.agy.enabled',
        'ophanim.worker.agy.model',
        'ophanim.worker.claude.enabled',
        'ophanim.worker.claude.model',
        'ophanim.worker.grok.enabled',
        'ophanim.worker.grok.model',
      ]
      for (const k of requiredKeys) {
        const def = byKey.get(k)
        assert.ok(def, `missing setting ${k}`)
        assert.ok(typeof def.description === 'string' && def.description.length > 15, `plain description for ${k}`)
      }
      assert.equal(byKey.get('ophanim.defaultWorker').default, '')
      assert.equal(byKey.get('ophanim.maxMinutes').default, 45)
      assert.equal(byKey.get('ophanim.doneWhenMinutes').default, 10)
      assert.equal(byKey.get('ophanim.worker.agy.model').default, 'gemini-4-neon-high')
      assert.equal(byKey.get('ophanim.worker.grok.model').default, 'grok-4.6')

      // Changing defaultWorker applies immediately to new errands omitting `worker`.
      const p1 = await app.request('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ 'ophanim.defaultWorker': 'mock' }),
      })
      assert.equal(p1.status, 200)

      const created: any = await (await app.request('/api/errands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'proj-set', title: 'Uses default', brief: 'Write `def.txt`', start: true }),
      })).json()
      assert.equal(created.worker, 'mock')
      await waitUntil(async () => (await core.services.ophanim.get(created.id))?.state === 'review_ready')

      // Stop a second errand so its worktree remains on disk, backdate updated_at by 10 days, test reaper.
      const toReap = await core.services.ophanim.create({
        project: 'proj-set',
        title: 'Old stopped errand',
        brief: 'Write `old.txt`',
        worker: 'mock',
        start: true,
      })
      await waitUntil(async () => (await core.services.ophanim.get(toReap.id))?.state === 'review_ready')
      await core.services.ophanim.stop(toReap.id, OWNER)
      const stoppedDetail = (await core.services.ophanim.get(toReap.id))!
      assert.ok(stoppedDetail.worktree && existsSync(stoppedDetail.worktree))

      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString()
      core.db.prepare('UPDATE errands SET updated_at = ? WHERE id = ?').run(tenDaysAgo, toReap.id)

      // keepWorktreeDays = 0 keeps forever
      core.settings.set('ophanim.keepWorktreeDays', 0, OWNER)
      assert.equal(await core.services.ophanim.reapWorktrees(), 0)
      assert.ok(existsSync(stoppedDetail.worktree))

      // Changing keepWorktreeDays to 3 reaps old stopped worktree without restart (leaves review_ready untouched)
      core.settings.set('ophanim.keepWorktreeDays', 3, OWNER)
      await waitUntil(() => !existsSync(stoppedDetail.worktree!))
      assert.ok(!existsSync(stoppedDetail.worktree))
      const stillReview = (await core.services.ophanim.get(created.id))!
      assert.ok(stillReview.worktree && existsSync(stillReview.worktree))
    } finally {
      core.settings.reset('ophanim.defaultWorker', OWNER)
      core.settings.reset('ophanim.keepWorktreeDays', OWNER)
      await core.services.ophanim.dispose()
    }
  })

  it('routes worker questions back as follow-up turns (MOCK_ASK=1), caps at 3 then blocks on Altar (MOCK_ASK=4), and uses Seraph only when non-mock', async () => {
    const repo = makeTempGitRepo('ask-repo')
    const app = makeApp()
    const core = makeCore(app)
    core.services.ladder = {
      get: () => ({ id: 'proj-ask', path: repo, dispensation: 'ask_first', remembrance: [{ subject: 'style', body: 'Always use strict TypeScript.' }] }),
      node: (_p: string, n: string) => n === 'q1' ? { id: 'q1', title: 'Ask node', done_when: 'test -f asked.txt' } : null,
      list: () => [{ id: 'proj-ask', path: repo }],
    }
    registerSeraph(core, { disablePolling: true })
    registerAltar(core)
    registerOphanim(core)

    try {
      // 1. MOCK_ASK=1: turn 1 asks a `?` question while done_when fails; Scryer answers via Remembrance/Seraph and feeds turn 2 -> review_ready!
      process.env.MOCK_ASK = '1'
      const e1 = await core.services.ophanim.create({
        project: 'proj-ask',
        title: 'Single question',
        brief: 'Create `asked.txt` using project conventions.',
        node: 'q1',
        worker: 'mock',
        start: true,
      })
      await waitUntil(async () => (await core.services.ophanim.get(e1.id))?.state === 'review_ready')
      const d1 = (await core.services.ophanim.get(e1.id))!
      assert.equal(d1.seal?.verdict, 'pass')
      assert.equal(d1.attempts, 0, 'question turn must not consume done_when failure attempts')
      assert.ok(d1.messages.some((m: any) => m.role === 'scryer' && /Worker asked a question \(1\/3\)/.test(m.text)))
      assert.ok(d1.messages.some((m: any) => m.role === 'scryer' && m.text.startsWith('Answer:')))
      assert.ok(d1.diff?.includes('Answer to your question'))

      // 2. MOCK_ASK=4: answers 3 times, then on 4th question transitions to `blocked` with a Petition on the Altar!
      process.env.MOCK_ASK = '4'
      const e2 = await core.services.ophanim.create({
        project: 'proj-ask',
        title: 'Too many questions',
        brief: 'Create `never.txt`',
        worker: 'mock',
        start: true,
      })
      await waitUntil(async () => (await core.services.ophanim.get(e2.id))?.state === 'blocked')
      const d2 = (await core.services.ophanim.get(e2.id))!
      assert.equal(d2.state, 'blocked')
      assert.match(d2.summary ?? '', /3 worker questions/i)
      const qMsgs = d2.messages.filter((m: any) => m.role === 'scryer' && /Worker asked a question \(\d\/3\)/.test(m.text))
      assert.equal(qMsgs.length, 3)
      const altarPet = core.services.altar.list({ state: 'open' }).find((p: any) => p.errand === e2.id)
      assert.ok(altarPet, '4th question must be posted as a Petition on the Altar')
      assert.match(altarPet.context, /Question 4/i)

      // 3. detectWorkerQuestion skips small-model call silently when Seraph is mock, and invokes it when Seraph is non-mock.
      let calledNonMock = false
      const resMock = await detectWorkerQuestion(core, d1, 'Please tell me which database engine to pick.')
      assert.equal(resMock.asks, false)

      const fakeSeraph = createChoir(core, {
        disablePolling: true,
        provider: {
          name: 'llama.cpp',
          async complete(opts) {
            calledNonMock = true
            assert.equal(opts.lane, 'errands')
            return {
              text: '{"asks":true,"question":"Which database engine should I pick?"}',
              json: { asks: true, question: 'Which database engine should I pick?' },
              usage: { in: 12, out: 10 },
              model: 'small-test',
            }
          },
        },
      })
      core.choir = fakeSeraph
      const resReal = await detectWorkerQuestion(core, d1, 'Please tell me which database engine to pick.')
      assert.equal(calledNonMock, true)
      assert.equal(resReal.asks, true)
      assert.equal(resReal.question, 'Which database engine should I pick?')
      fakeSeraph.dispose()
    } finally {
      delete process.env.MOCK_ASK
      await core.services.ophanim.dispose()
    }
  })
})
