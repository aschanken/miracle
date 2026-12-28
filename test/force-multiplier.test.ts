// End-to-end regression & capability suite for the forensic audit repairs and force-multiplier upgrades:
// - Coordinator MCP plugin discovery, project.plugins scoping, personal hub remembrance, cross-turn toolTrace,
//   MCP App act metadata, live step telemetry, and global petition.answered wakes
// - Seraph cloud fallback when local llama.cpp is offline (no billed-and-discarded reply) + stripThinking safety
// - OYAU & sandbox security hardening (plugin toggle, spec delta owner check, non-undoable withdraw, ancestor claim guard, .git/hooks ro-bind)
// - Scriptorium kind:'note' + artifact + remembrance indexing & numbered transcript turns
// - Epiphany ?preview=1 scriptless mode, window.hub.query, and project-artifacts backup inclusion
// - Pulse module (situational awareness, daily focus, omnisearch, self-feeding living command center)
// - Bundled Host Ops MCP plugin + ui://ops/deck SEP-1865 MCP App
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-force-multiplier-'))
const dataDir = join(tmpRoot, 'data')
const pluginsDir = join(tmpRoot, 'plugins')
const fakeHome = join(tmpRoot, 'home')
const projDir = join(tmpRoot, 'demo-repo')

mkdirSync(dataDir, { recursive: true })
mkdirSync(join(pluginsDir, 'local'), { recursive: true })
mkdirSync(join(fakeHome, '.claude', 'projects', 'demo'), { recursive: true })
mkdirSync(projDir, { recursive: true })

const origHome = process.env.HOME
process.env.HOME = fakeHome
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.NODE_ENV = 'production'

// Seed a real git repo for project & workspace radar tests
execFileSync('git', ['init', '-b', 'main'], { cwd: projDir })
execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projDir })
execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projDir })
mkdirSync(join(projDir, '.project', 'specs'), { recursive: true })
mkdirSync(join(projDir, '.project', 'plan'), { recursive: true })
writeFileSync(
  join(projDir, '.project', 'project.yaml'),
  `id: alpha\nname: Alpha Project\nstatus: active\ndispensation: ask_first\ngoals:\n  - Ship local-first force multiplier\nplugins:\n  - ops\n`,
)
writeFileSync(join(projDir, '.project', 'BRIEF.md'), `# Alpha Brief\n\nBuild resilient local-first infrastructure.\n`)
writeFileSync(
  join(projDir, '.project', 'specs', 'core.md'),
  `# Core Spec\n\n- [S-1] Must preserve local-first sovereignty\n`,
)
writeFileSync(join(projDir, 'README.md'), '# Alpha\n')
execFileSync('git', ['add', '.'], { cwd: projDir })
execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: projDir })

// Seed a multi-turn Claude transcript to test numbered turn headings in lector.read
const transcriptLines = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'Turn one question about alpha?' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FIRST_TURN_ANSWER' }] } }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'What port does Nebula listen on?' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'NEBULA_PORT_9477_SECOND_TURN' }] } }),
]
writeFileSync(join(fakeHome, '.claude', 'projects', 'demo', 'multi.jsonl'), transcriptLines.join('\n') + '\n')

// Copy real bundled plugins/ops and plugins/hello into isolated pluginsDir
symlinkSync(resolve('node_modules'), join(pluginsDir, 'node_modules'), 'junction')
cpSync(resolve('plugins/ops'), join(pluginsDir, 'ops'), { recursive: true })
cpSync(resolve('plugins/hello'), join(pluginsDir, 'hello'), { recursive: true })

const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor, requireYou, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { startFakeSeraph } = await import('./fake-seraph.ts')
const { stripThinking } = await import('../server/choir/providers.ts')
const { wrap: wrapSandbox } = await import('../server/ophanim/sandbox.ts')
const { register: registerSeraph } = await import('../server/choir/index.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerOrison } = await import('../server/orison/index.ts')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
const { register: registerScriptorium } = await import('../server/scriptorium/index.ts')
const { register: registerHost } = await import('../server/host/index.ts')
const { register: registerVoice } = await import('../server/voice/index.ts')
const { register: registerBackup } = await import('../server/ark-backup/index.ts')
const { register: registerPulse } = await import('../server/pulse/index.ts')

sigil.users.create({
  username: 'owner',
  name: 'Owner',
  role: 'owner',
  password: 'correct horse battery',
  tailscaleLogin: 'owner@example.ts.net',
  trustTailnet: true,
})
sigil.users.create({
  username: 'member',
  name: 'Member',
  role: 'member',
  password: 'correct horse battery',
  tailscaleLogin: 'member@example.ts.net',
  trustTailnet: true,
})

const OWNER_ACTOR = { kind: 'you' as const, id: 'user:owner', name: 'Owner', role: 'owner' as const }
const OWNER_HEADERS = { 'tailscale-user-login': 'owner@example.ts.net', 'content-type': 'application/json' }
const MEMBER_HEADERS = { 'tailscale-user-login': 'member@example.ts.net', 'content-type': 'application/json' }

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('Timed out waiting for condition')
}

describe('Forensic Audit Repairs & Force-Multiplier Capabilities', () => {
  let app: InstanceType<typeof Hono>
  let core: ReturnType<typeof makeCore>
  let hubUrl = ''
  let closeHub: () => Promise<void>
  let fakeSeraph: Awaited<ReturnType<typeof startFakeSeraph>>
  let prevProvider: string | undefined
  let cloudCalls = 0

  before(async () => {
    // A fake Seraph with one ready cloud model; its chat answers play the cloud model (local engine is never asked)
    prevProvider = process.env.SERAPH_PROVIDER
    delete process.env.SERAPH_PROVIDER
    fakeSeraph = await startFakeSeraph({
      roster: [
        { id: 'local', lane: 'local', upstream: '', label: 'Local engine', window: null, enabled: true, ready: true },
        { id: 'deepseek/deepseek-chat', lane: 'deepseek', upstream: 'deepseek-chat', label: 'DeepSeek', window: null, enabled: true, ready: true },
      ],
      chat: (parsed) => {
        cloudCalls++
        const msgs = parsed.messages ?? []
        const lastUser = [...msgs].reverse().find((m: any) => m.role === 'user')?.content ?? ''
        const hasToolMsg = msgs.some((m: any) => m.role === 'tool')

        if (!hasToolMsg && String(lastUser).includes('RUN_OPS_VITALS') && Array.isArray(parsed.tools)) {
          const hasOps = parsed.tools.some((t: any) => t.function?.name === 'ops.vitals')
          if (hasOps) {
            return {
              model: 'gpt-cloud-test',
              choices: [{
                message: {
                  content: '',
                  tool_calls: [{
                    id: 'call_ops_1',
                    type: 'function',
                    function: { name: 'ops.vitals', arguments: '{}' },
                  }],
                },
              }],
              usage: { prompt_tokens: 50, completion_tokens: 15 },
            }
          }
        }

        // Echo back whether prior toolTrace & personal remembrance are visible in prompt/history!
        const sysText = String(msgs[0]?.content ?? '')
        const historyDump = msgs.map((m: any) => String(m.content ?? '')).join('\n')
        const remFlag = sysText.includes('PREFERS_CONCISE_RUST') ? 'REM_OK' : 'REM_MISSING'
        const traceFlag = historyDump.includes('[Turn actions:') ? 'TRACE_OK' : 'NO_PRIOR_TRACE'
        return {
          model: 'gpt-cloud-test',
          choices: [{ message: { content: `Cloud fallback reply (${remFlag}, ${traceFlag})` } }],
          usage: { prompt_tokens: 60, completion_tokens: 20 },
        }
      },
    })

    app = new Hono()
    app.onError((err, c) => {
      const status = err instanceof ToolError ? err.status : ((err as any)?.status ?? 500)
      return c.json({ error: err.message }, status as any)
    })
    app.use('/api/*', requireActor)
    app.use('/a/*', requireActor)
    app.use('/plugins/*', requireActor)
    core = makeCore(app)

        registerSeraph(core, { url: fakeSeraph.url, disablePolling: true })
    registerAltar(core)
    registerLadder(core)
    registerOrison(core)
    registerEpiphany(core)
    core.settings.set('epiphany.renderCheck', false, OWNER_ACTOR)
    registerScriptorium(core)
    await registerHost(core, { pluginsDir })
    registerVoice(core)
    registerBackup(core)
    registerPulse(core)

    // Register our alpha project
    core.services.ladder.register({ path: projDir })

    const srv = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    await new Promise<void>((ok) => {
      if (srv.listening) ok()
      else srv.once('listening', () => ok())
    })
    const addr = srv.address() as AddressInfo
    hubUrl = `http://127.0.0.1:${addr.port}`
    closeHub = async () => {
      await core.services.host?.close?.()
      await new Promise<void>((ok) => srv.close(() => ok()))
    }
  })

  after(async () => {
    await core?.services?.host?.close?.()
    await closeHub?.()
    await fakeSeraph?.close()
    if (prevProvider === undefined) delete process.env.SERAPH_PROVIDER
    else process.env.SERAPH_PROVIDER = prevProvider
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('strips truncated <think> blocks safely without leaking internal Chain-of-Thought', () => {
    assert.equal(stripThinking('<think>secret internal chain of thought truncated at maxTokens'), '')
    assert.equal(stripThinking('Visible answer first <think>truncated tail'), 'Visible answer first')
    assert.equal(stripThinking('<think>done thinking</think>Clean final reply'), 'Clean final reply')
  })

  it('protects .git/hooks and .git/config read-only and hides cloud credential dirs in bwrap sandbox', () => {
    const commonGit = join(projDir, '.git')
    mkdirSync(join(commonGit, 'hooks'), { recursive: true })
    mkdirSync(join(fakeHome, '.aws'), { recursive: true })
    const wrapped = wrapSandbox('echo', ['hi'], {
      cwd: projDir,
      gitCommonDir: commonGit,
      tmpDir: join(tmpRoot, 'sbx-tmp'),
      homeDir: fakeHome,
      hiddenDirs: [dataDir],
      bwrapPath: '/usr/bin/bwrap',
      platform: 'linux',
      mode: 'auto',
      network: false,
    })
    if (wrapped.sandboxed) {
      const joined = wrapped.args.join(' ')
      assert.ok(joined.includes(`--ro-bind ${join(commonGit, 'hooks')} ${join(commonGit, 'hooks')}`), 'hooks must be ro-bound')
      assert.ok(joined.includes(`--ro-bind ${join(commonGit, 'config')} ${join(commonGit, 'config')}`), 'git config must be ro-bound')
      if (!fakeHome.startsWith('/tmp/')) {
        assert.ok(joined.includes(join(fakeHome, '.aws')), '.aws hidden with --tmpfs')
      }
    }
  })

  it('runs Host Ops MCP plugin tools + serves ui://ops/deck SEP-1865 MCP App with proper CSP', async () => {
    const pluginsRes = await fetch(`${hubUrl}/api/plugins`, { headers: OWNER_HEADERS })
    assert.equal(pluginsRes.status, 200)
    const plugins = await pluginsRes.json() as any[]
    const ops = plugins.find((p) => p.id === 'ops')
    assert.ok(ops, 'ops plugin discovered')
    assert.equal(ops.status, 'ok')
    assert.ok(ops.tools.includes('ops.vitals'))
    assert.ok(ops.tools.includes('ops.workspaces'))
    assert.equal(ops.apps?.[0]?.uri, 'ui://ops/deck')

    const vitals = await core.tools.call('ops.vitals', {}, { actor: { kind: 'you', id: 'owner', role: 'owner' } }) as any
    assert.equal(vitals.kind, 'vitals')
    assert.ok(vitals.cpu.cores >= 1)
    assert.ok(vitals.memory.totalGb > 0)

    const ws = await core.tools.call('ops.workspaces', { dir: tmpRoot }, { actor: { kind: 'you', id: 'owner', role: 'owner' } }) as any
    assert.equal(ws.kind, 'workspaces')
    assert.ok(ws.repos.some((r: any) => r.name === 'demo-repo' && r.branch === 'main'))

    const deckRes = await fetch(`${hubUrl}/api/plugins/ops/apps/deck`, { headers: OWNER_HEADERS })
    assert.equal(deckRes.status, 200)
    const csp = deckRes.headers.get('content-security-policy') ?? ''
    assert.ok(csp.includes('sandbox allow-scripts') && !csp.includes('allow-same-origin'), 'sandboxed opaque iframe CSP')
    const html = await deckRes.text()
    assert.ok(html.includes('Host Ops Mission Deck'))
  })

  it('wires Seraph cloud fallback, Personal Hub Remembrance, MCP plugin tools + MCP App chips, and cross-turn toolTrace into Voice & Seniors', async () => {
    // 1. Store personal hub remembrance via route & tool
    const remPut = await fetch(`${hubUrl}/api/remembrance/preferences`, {
      method: 'PUT',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ body: 'Owner PREFERS_CONCISE_RUST and local-first tools.' }),
    })
    assert.equal(remPut.status, 200)

    // 2. Choose the ready cloud model in Seraph's roster for the interactive lane
    for (const role of ['small', 'large']) core.settings.set(`choir.model.you.${role}`, 'deepseek/deepseek-chat', OWNER_ACTOR)
    core.settings.set('choir.fallback.you', 'deepseek/deepseek-chat', OWNER_ACTOR)
    await waitUntil(() => core.choir.state().reachable)
    const st = core.choir.state()
    assert.equal(st.reachable, true, 'seraph reports reachable')
    assert.equal(st.provider, 'seraph')

    // 3. Turn 1: Voice discovers ops.vitals, invokes it, attaches MCP App chip, and delivers real cloud reply (not discarded mock!)
    const turn1Res = await fetch(`${hubUrl}/api/conversations/voice/messages`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ text: 'Please RUN_OPS_VITALS now' }),
    })
    assert.equal(turn1Res.status, 201)

    await waitUntil(() => {
      const msgs = core.services.voice.messages('voice')
      return msgs.some((m: any) => m.role === 'coordinator')
    })

    const msgs1 = core.services.voice.messages('voice')
    const reply1 = msgs1.find((m: any) => m.role === 'coordinator')
    assert.ok(reply1)
    assert.match(reply1.text, /Cloud fallback reply \(REM_OK/)
    assert.ok(Array.isArray(reply1.acts) && reply1.acts.length >= 1, 'ops.vitals produced an act chip')
    assert.equal(reply1.acts[0].app?.plugin, 'ops')
    assert.equal(reply1.acts[0].app?.uri, 'ui://ops/deck')

    // 4. Turn 2: Voice receives prior [Turn actions: ...] trace in history!
    const turn2Res = await fetch(`${hubUrl}/api/conversations/voice/messages`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ text: 'What did you just run?' }),
    })
    assert.equal(turn2Res.status, 201)

    await waitUntil(() => core.services.voice.messages('voice').filter((m: any) => m.role === 'coordinator').length >= 2)
    const replies = core.services.voice.messages('voice').filter((m: any) => m.role === 'coordinator')
    assert.match(replies[1].text, /TRACE_OK/, 'second turn saw [Turn actions: ...] from first turn')

    // 5. Senior for project alpha respects project.plugins: ['ops'] (sees ops.*, does NOT see hello.greet!)
    const seniorSay = await fetch(`${hubUrl}/api/conversations/${encodeURIComponent('senior:alpha')}/messages`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ text: 'RUN_OPS_VITALS for alpha' }),
    })
    assert.equal(seniorSay.status, 201)
    await waitUntil(() => core.services.voice.messages('senior:alpha').some((m: any) => m.role === 'coordinator'))
    const seniorReply = core.services.voice.messages('senior:alpha').find((m: any) => m.role === 'coordinator')
    assert.equal(seniorReply.acts?.[0]?.app?.plugin, 'ops')
  })

  it('enforces OYAU guards: member cannot disable plugins, withdraw non-undoable petitions, launder spec deltas, or claim ancestor-blocked rungs', async () => {
    // 1. Member cannot disable a plugin
    const disMember = await fetch(`${hubUrl}/api/plugins/hello/disable`, { method: 'POST', headers: MEMBER_HEADERS })
    assert.equal(disMember.status, 403)

    // 2. Member cannot withdraw a non-undoable petition opened by an agent
    const pet = core.services.altar.open({
      from: { kind: 'agent', id: 'voice', name: 'The Voice' },
      question: 'Approve production migration?',
      options: [{ label: 'Approve' }, { label: 'Cancel' }],
      recommended: 0,
      undoable: false,
    })
    assert.throws(
      () => core.services.altar.withdraw(pet.id, { kind: 'you', id: 'user:member', name: 'Member', role: 'member' }),
      /Only an owner/i,
    )

    // 3. Answering a global Voice petition wakes 'voice'
    const beforeVoiceCount = core.services.voice.messages('voice').filter((m: any) => m.role === 'coordinator').length
    const ansRes = await fetch(`${hubUrl}/api/petitions/${pet.id}/answer`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ chosen: 0 }),
    })
    assert.equal(ansRes.status, 200)
    await waitUntil(() => core.services.voice.messages('voice').filter((m: any) => m.role === 'coordinator').length > beforeVoiceCount)

    // 4. Ancestor dependency guard on plan.claim
    const p1 = core.services.ladder.createNode('alpha', { title: 'Phase 1', outcome: 'Done first', done_when: 'true' })
    const p2 = core.services.ladder.createNode('alpha', { title: 'Phase 2', outcome: 'After Phase 1', after: p1.id })
    const c21 = core.services.ladder.createNode('alpha', { parent: p2.id, title: 'Phase 2 Leaf', outcome: 'Blocked by Phase 1', done_when: 'true' })
    assert.throws(
      () => core.services.ladder.claimNode('alpha', c21.id),
      /dependency 1 \(via parent 2\) is (todo|ready)/i,
    )
  })

  it('indexes kind:note notes, personal remembrance, Epiphany artifacts, and numbered transcript turns in Scriptorium', async () => {
    // Create a kind:'note' note in inbox (NOT category:'reference')
    const noteRes = await fetch(`${hubUrl}/api/notes`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({
        title: 'Zirconium Calibration Note',
        body: 'Calibrate the zirconium resonator at 4321 Hz.',
        kind: 'note',
        category: 'inbox',
      }),
    })
    assert.equal(noteRes.status, 201)

    // Create an Epiphany artifact with capabilities: ['query']
    const art = await core.tools.call(
      'artifact.create',
      {
        title: 'Quantum Flux Dashboard',
        summary: 'Tracks hyperfine splitting metrics',
        scope: 'alpha',
        capabilities: ['query'],
        html: '<!doctype html><html><head><title>Quantum Flux</title></head><body><h1>Hyperfine Splitting 8842MHz</h1><script>window.__ran=1</script></body></html>',
      },
      { actor: { kind: 'you', id: 'user:owner', role: 'owner' } },
    ) as any

    await fetch(`${hubUrl}/api/library/reindex`, { method: 'POST', headers: OWNER_HEADERS })

    // 1. kind:'note' note is indexed!
    const noteHits = await (await fetch(`${hubUrl}/api/library/search?q=zirconium`, { headers: OWNER_HEADERS })).json() as any[]
    assert.equal(noteHits.length, 1)
    assert.equal(noteHits[0].doc.title, 'Zirconium Calibration Note')

    // 2. Epiphany artifact text is indexed!
    const artHits = await (await fetch(`${hubUrl}/api/library/search?q=8842MHz`, { headers: OWNER_HEADERS })).json() as any[]
    assert.equal(artHits.length, 1)

    // 3. Numbered transcript turns allow reading Turn 4 directly instead of returning Turn 2!
    const trHits = await (await fetch(`${hubUrl}/api/library/search?q=NEBULA_PORT_9477_SECOND_TURN`, { headers: OWNER_HEADERS })).json() as any[]
    assert.equal(trHits.length, 1)
    assert.match(trHits[0].section, /Turn 4 — Assistant/)
    const readTurn4 = await core.tools.call(
      'lector.read',
      { doc: trHits[0].doc.id, section: 'Turn 4' },
      { actor: { kind: 'you', id: 'user:owner', role: 'owner' } },
    ) as any
    assert.ok(readTurn4.text.includes('NEBULA_PORT_9477_SECOND_TURN'))
    assert.ok(!readTurn4.text.includes('FIRST_TURN_ANSWER'))

    // 4. Epiphany ?preview=1 strips scripts & bridge, and /api/artifacts/:id/query serves live hub state!
    const previewRes = await fetch(`${hubUrl}/a/${art.id}/?preview=1`, { headers: OWNER_HEADERS })
    assert.equal(previewRes.status, 200)
    const previewHtml = await previewRes.text()
    assert.ok(!previewHtml.includes('<script'), 'preview=1 strips scripts')
    assert.ok(!previewHtml.includes('_bridge.js'), 'preview=1 injects no pass or bridge')

    const queryRes = await fetch(`${hubUrl}/api/artifacts/${art.id}/query?kind=projects`, { headers: OWNER_HEADERS })
    assert.equal(queryRes.status, 200)
    const queriedProjects = await queryRes.json() as any
    assert.ok(queriedProjects.items.some((p: any) => p.id === 'alpha'))

    // 5. ark-backup snapshot includes project-scoped .project/artifacts/!
    const snapRes = await fetch(`${hubUrl}/api/backups`, { method: 'POST', headers: OWNER_HEADERS })
    assert.equal(snapRes.status, 201)
    const snap = await snapRes.json() as any
    const snapFile = join(dataDir, 'backups', 'full', snap.name)
    const mode = statSync(snapFile).mode & 0o777
    assert.equal(mode, 0o600, 'backup archive permissions restricted to 0600')
    const tarEntries = execFileSync('tar', ['-tzf', snapFile], { encoding: 'utf8' })
    assert.ok(tarEntries.includes(`project-artifacts/alpha/${art.id}/v1/index.html`), 'project artifacts backed up!')
    assert.ok(tarEntries.includes('project-notes/alpha/project.yaml'), 'the project’s own papers are backed up too')
    assert.ok(!tarEntries.includes('project-notes/alpha/artifacts'), 'and nothing twice')
  })

  it('powers Pulse situational awareness, daily focus, cross-hub Omnisearch, and self-feeding Miracle Pulse living command center', async () => {
    // 1. Set today's focus priorities
    const focusRes = await fetch(`${hubUrl}/api/pulse/focus`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({
        items: [
          { text: 'Ship Miracle force-multiplier upgrade', done: true, project: 'alpha' },
          { text: 'Review hubpc GPU & Tailscale mesh', done: false },
        ],
      }),
    })
    assert.equal(focusRes.status, 200)

    // 2. Snapshot reflects focus, projects, and seraph state
    const pulseSnap = await (await fetch(`${hubUrl}/api/pulse`, { headers: OWNER_HEADERS })).json() as any
    assert.equal(pulseSnap.focus.length, 2)
    assert.ok(pulseSnap.projects.some((p: any) => p.id === 'alpha'))
    assert.match(pulseSnap.headline, /focus priority today/i)

    // 3. Omnisearch finds notes, artifacts, remembrance, and specs in one query API
    const omniNote = await (await fetch(`${hubUrl}/api/pulse/search?q=zirconium`, { headers: OWNER_HEADERS })).json() as any
    assert.ok(omniNote.items.some((i: any) => i.kind === 'note' && i.href.startsWith('/orison/')))

    const omniRem = await (await fetch(`${hubUrl}/api/pulse/search?q=PREFERS_CONCISE_RUST`, { headers: OWNER_HEADERS })).json() as any
    assert.ok(omniRem.items.some((i: any) => i.kind === 'remembrance'))

    // 4. Compose self-feeding Miracle Pulse command-center artifact & verify Scroll auto-sync!
    const briefRes = await fetch(`${hubUrl}/api/pulse/brief`, { method: 'POST', headers: OWNER_HEADERS })
    assert.equal(briefRes.status, 200)
    const brief = await briefRes.json() as any
    assert.ok(brief.id)
    assert.equal(brief.url, `/a/${brief.id}/`)

    // Update focus -> debounced Scroll listener automatically pushes new `focus` dataset to Miracle Pulse!
    await fetch(`${hubUrl}/api/pulse/focus`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ items: [{ text: 'AUTO_SYNCED_LIVE_FOCUS_ITEM', done: false }] }),
    })

    await waitUntil(async () => {
      const dsRes = await fetch(`${hubUrl}/api/artifacts/${brief.id}/data/focus`, { headers: OWNER_HEADERS })
      if (!dsRes.ok) return false
      const ds = await dsRes.json() as any
      return JSON.stringify(ds.value).includes('AUTO_SYNCED_LIVE_FOCUS_ITEM')
    }, 5000)

    // The sync must not feed itself: pushing the datasets calls tools, and a tool call is a Scroll line too.
    // Once it has caught up, the Scroll is quiet until something in the hub really changes.
    await new Promise((r) => setTimeout(r, 1600))
    const settled = core.scroll.query({ limit: 1 })[0].id
    await new Promise((r) => setTimeout(r, 3200))
    const later = core.scroll.query({ limit: 400 }).filter((e) => e.id > settled)
    assert.deepEqual(later.map((e) => e.type), [], 'nothing happened in the hub, so nothing is written')
  })
})

function existsSyncSafe(p: string): boolean {
  try {
    statSync(p)
    return true
  } catch {
    return false
  }
}
