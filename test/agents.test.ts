// Coding agents as data: the shipped specs and presets, agents an owner adds, the public registry, and which one
// gets an errand nobody named a worker for.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { Hono } from 'hono'

const root = mkdtempSync(join(tmpdir(), 'miracle-agents-'))
const bins = join(root, 'bins')
process.env.MIRACLE_DATA = join(root, 'data')
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'
const ORIG_PATH = process.env.PATH ?? ''

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerOphanim } = await import('../server/ophanim/index.ts')
const { getDefaultWorker } = await import('../server/ophanim/settings.ts')
const { createAcpWorker } = await import('../server/ophanim/workers/acp.ts')
const { agySpec, claudeSpec, customSpec, PRESET_SPECS, specInstalled, stateDirPaths } = await import('../server/ophanim/workers/agents.ts')
const { clearWorkerDetectCache, getWorker } = await import('../server/ophanim/workers/index.ts')

const OWNER = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError || err instanceof SettingError ? err.status : 500) as any))
app.use('/api/*', requireActor)
const core = makeCore(app)
core.services.ladder = { get: () => ({ id: 'p', path: root }), list: () => [] }
process.env.PATH = bins
mkdirSync(bins, { recursive: true })
registerOphanim(core)

const fake = (name: string, body = 'echo "1.0.0"') => {
  writeFileSync(join(bins, name), `#!/bin/sh\n${body}\n`, 'utf8')
  chmodSync(join(bins, name), 0o755)
}
const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, body: (await res.json()) as any }
}
const preset = (id: string) => PRESET_SPECS.find((s) => s.id === id)!

beforeEach(() => {
  rmSync(bins, { recursive: true, force: true })
  mkdirSync(bins, { recursive: true })
  clearWorkerDetectCache()
  for (const a of core.db.prepare('SELECT id FROM ophanim_agents').all() as any[]) core.db.prepare('DELETE FROM ophanim_agents WHERE id = ?').run(a.id)
  core.db.prepare("DELETE FROM settings WHERE key LIKE 'ophanim.%'").run()
})

after(async () => {
  process.env.PATH = ORIG_PATH
  await core.services.ophanim.dispose()
  rmSync(root, { recursive: true, force: true })
})

describe('shipped specs', () => {
  it('starts agy and Claude Code with the command lines they always had', () => {
    assert.deepEqual(agySpec.launch('/w'), { cmd: 'agy', args: ['acp', '--dangerously-skip-permissions', '--add-dir', '/w'] })
    assert.equal(agySpec.defaultModel, 'gemini-4-neon-high')
    assert.deepEqual(claudeSpec.launch('/w'), { cmd: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp'] })
    fake('claude-code-acp')
    assert.deepEqual(claudeSpec.launch('/w'), { cmd: 'claude-code-acp', args: [] })
    fake('claude-agent-acp')
    assert.deepEqual(claudeSpec.launch('/w'), { cmd: 'claude-agent-acp', args: [] })
  })

  it('counts Claude Code as installed only with claude and something to bridge it', async () => {
    const claude = createAcpWorker(claudeSpec)
    fake('claude-agent-acp')
    assert.equal((await claude.detect({ bypassCache: true })).installed, false)
    rmSync(join(bins, 'claude-agent-acp'))
    fake('claude')
    const bare = await claude.detect({ bypassCache: true })
    assert.equal(bare.installed, false)
    assert.match(bare.note ?? '', /neither claude-agent-acp nor npx/)
    fake('npx')
    assert.equal((await claude.detect({ bypassCache: true })).installed, true)
  })

  it('finds presets on PATH and starts each as its own program says', async () => {
    assert.deepEqual(PRESET_SPECS.filter(specInstalled), [])
    for (const b of ['codex', 'gemini', 'opencode', 'goose', 'copilot', 'qwen', 'cursor-agent', 'kimi']) fake(b)
    assert.equal(specInstalled(preset('codex')), false, 'codex needs codex-acp or npx')
    fake('npx')
    assert.deepEqual(preset('codex').launch('/w'), { cmd: 'npx', args: ['-y', '@agentclientprotocol/codex-acp'] })
    fake('codex-acp')
    assert.deepEqual(preset('codex').launch('/w'), { cmd: 'codex-acp', args: [] })
    const lines = PRESET_SPECS.slice(1).map((s) => [s.launch('/w').cmd, ...s.launch('/w').args].join(' '))
    assert.deepEqual(lines, ['gemini --acp', 'opencode acp', 'goose acp', 'copilot --acp', 'qwen --acp', 'cursor-agent acp', 'kimi acp'])
    assert.ok(PRESET_SPECS.every((s) => specInstalled(s) && s.where === 'cloud'))

    clearWorkerDetectCache()
    const list = (await req('GET', '/api/workers')).body as any[]
    const gemini = list.find((w) => w.id === 'gemini')
    assert.equal(gemini.preset, true)
    assert.equal(gemini.command, 'gemini --acp')
    assert.equal(gemini.installed, true)
    assert.equal(gemini.version, '1.0.0')
    assert.equal(list.find((w) => w.id === 'agy').preset, undefined)
  })
})

describe('agents an owner adds', () => {
  const mine = { command: 'my-agent', args: ['serve', '--dir', '{worktree}'], label: 'Mine' }

  it('adds, lists, changes and removes one, defining its settings and logging each step', async () => {
    fake('my-agent', 'echo ran >> "$0.ran"')
    const made = await req('PUT', '/api/workers/agents/mine', { ...mine, where: 'local', stateDirs: ['.config/mine'], env: { OPENAI_BASE_URL: 'http://127.0.0.1:1/v1' } })
    assert.equal(made.status, 200, JSON.stringify(made.body))
    assert.equal(core.settings.get('ophanim.worker.mine.enabled'), false, 'the owner turns it on')
    assert.equal(core.settings.get('ophanim.worker.mine.model'), '')
    assert.ok(core.settings.groups().flatMap((g) => g.settings).find((s) => s.key === 'ophanim.defaultWorker')!.options!.some((o) => o.value === 'mine'))
    assert.ok((core.tools.get('errand.start') as any).inputSchema.properties.worker.enum.includes('mine'))
    assert.ok(core.services.ophanim.workerIds().includes('mine'))

    const info = ((await req('GET', '/api/workers')).body as any[]).find((w) => w.id === 'mine')
    assert.deepEqual({ custom: info.custom, installed: info.installed, enabled: info.enabled, command: info.command },
      { custom: true, installed: true, enabled: false, command: 'my-agent serve --dir {worktree}' })
    assert.equal(readdirSync(bins).includes('my-agent.ran'), false, 'looking at an added agent never runs it')

    core.settings.set('ophanim.worker.mine.enabled', true, OWNER)
    assert.equal((await req('PUT', '/api/workers/agents/mine', { command: join(bins, 'my-agent') })).status, 200)
    assert.equal((await req('GET', '/api/workers/agents')).body[0].command, join(bins, 'my-agent'))
    assert.equal(((await req('GET', '/api/workers')).body as any[]).find((w) => w.id === 'mine').installed, true, 'a full path is looked for where it is')

    const errand = await core.services.ophanim.create({ project: 'p', title: 't', brief: 'b', worker: 'mine' })
    assert.equal((await req('DELETE', '/api/workers/agents/mine')).status, 200)
    assert.equal((await req('DELETE', '/api/workers/agents/mine')).status, 404)
    assert.equal(getWorker(core, 'mine'), undefined)
    assert.equal((await req('GET', `/api/errands/${errand.id}`)).body.worker, 'mine', 'its errands still show')
    assert.ok(!(core.tools.get('errand.start') as any).inputSchema.properties.worker.enum.includes('mine'))
    for (const type of ['ophanim.agent.added', 'ophanim.agent.changed', 'ophanim.agent.removed']) assert.ok(core.scroll.query({ type }).length >= 1, type)

    await req('PUT', '/api/workers/agents/mine', mine)
    assert.equal(core.settings.get('ophanim.worker.mine.enabled'), false, 'an id used again starts off')
  })

  it('refuses what it should', async () => {
    for (const id of ['hermes', 'agy', 'codex', 'mock', 'voice', 'Bad', '-x', 'a'.repeat(33)]) {
      assert.equal((await req('PUT', `/api/workers/agents/${id}`, mine)).status, 400, id)
    }
    const bad: unknown[] = [
      null, [], {}, { command: 'my agent' }, { command: './agent' }, { command: '-rf' }, { command: 'a', args: 'x' }, { command: 'a', args: [1] },
      { command: 'a', where: 'moon' }, { command: 'a', stateDirs: ['/etc'] }, { command: 'a', stateDirs: ['../x'] }, { command: 'a', stateDirs: ['.'] },
      { command: 'a', stateDirs: ['.ssh'] }, { command: 'a', stateDirs: ['.config'] }, { command: 'a', env: { OPENAI_API_KEY: 'sk' } }, { command: 'a', env: { N: 1 } },
    ]
    for (const body of bad) assert.equal((await req('PUT', '/api/workers/agents/x', body)).status, 400, JSON.stringify(body))
    assert.deepEqual((await req('GET', '/api/workers/agents')).body, [])
    assert.equal((await req('DELETE', '/api/workers/agents/hermes')).status, 400)

    const token = { authorization: `Bearer ${core.sigil.issue('t-agent', 'Some agent')}` }
    assert.equal((await req('GET', '/api/workers/agents', undefined, token)).status, 403)
    assert.equal((await req('PUT', '/api/workers/agents/x', mine, token)).status, 403)
    assert.equal((await req('DELETE', '/api/workers/agents/x', undefined, token)).status, 403)
    assert.equal((await req('GET', '/api/workers/registry', undefined, token)).status, 403)
  })

  it('never binds the hub’s data or a folder of keys into the sandbox', () => {
    const spec = customSpec({ id: 'x', label: 'x', command: 'x', args: [], where: 'cloud', stateDirs: ['.local/share', '.config', '.xagent'], env: {}, createdAt: '' })
    assert.deepEqual(stateDirPaths(spec, '/home/u', '/home/u/.local/share/miracle'), ['/home/u/.xagent'])
  })

  it('runs one over ACP with its arguments and environment', async () => {
    const worktree = join(root, 'wt')
    mkdirSync(worktree, { recursive: true })
    const log = join(root, 'asked.json')
    writeFileSync(join(bins, 'acp-agent'), `#!${process.execPath}
require('node:fs').writeFileSync(process.env.LOG, JSON.stringify({ args: process.argv.slice(2), env: process.env.AGENT_MODE }))
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (method === 'initialize') out({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  else if (method === 'session/new') out({ id, result: { sessionId: 's1' } })
  else if (method === 'session/prompt') out({ id, result: { stopReason: 'end_turn' } })
})
`, 'utf8')
    chmodSync(join(bins, 'acp-agent'), 0o755)
    const worker = createAcpWorker(customSpec({ id: 'x', label: 'x', command: 'acp-agent', args: ['--in', '{worktree}'], where: 'cloud', stateDirs: [], env: { AGENT_MODE: 'quiet', LOG: log }, createdAt: '' }))
    const session = await worker.run({ errandId: 'e', worktree, llamaUrl: '', dataDir: process.env.MIRACLE_DATA!, tmpDir: join(root, 'tmp'), sandboxMode: 'off', sandboxed: false })
    const events = session.events[Symbol.asyncIterator]()
    await session.prompt('hello')
    assert.equal((await events.next()).value.kind, 'done')
    await session.close!()
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), { args: ['--in', worktree], env: 'quiet' })
  })
})

describe('the public registry', () => {
  const platform = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`
  const registry = {
    version: '1.0.0',
    agents: [
      { id: 'goose', name: 'goose', version: '1', description: 'Binary', distribution: { binary: { [platform]: { archive: 'https://x/a.tar.gz', cmd: './goose', args: ['acp'] } } } },
      { id: 'node-agent', name: 'Node Agent', version: '2', description: 'npx', website: 'https://example.com', distribution: { npx: { package: 'node-agent@2', args: ['--acp'], env: { MODE: 'acp', SOME_API_KEY: 'x' } } } },
      { id: 'py-agent', name: 'Py', version: '3', description: 'uvx', repository: 'javascript:alert(1)', distribution: { uvx: { package: 'py-agent' } } },
      { id: 'absent', name: 'Absent', version: '4', description: 'binary not here', distribution: { binary: { [platform]: { cmd: './absent' } } } },
      { id: 'sly', name: 'Sly', version: '5', description: 'option as package', distribution: { npx: { package: '--call=rm' } } },
    ],
  }

  async function serve(status: number, body: string, run: (url: string) => Promise<void>) {
    const server = createServer((_q, res) => { res.writeHead(status); res.end(body) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/registry.json`
    core.settings.set('ophanim.acpRegistryUrl', url, OWNER)
    try { await run(url) } finally { await new Promise((done) => server.close(done)) }
  }

  it('turns npx, uvx and already-present binaries into launch lines, running nothing', async () => {
    fake('goose', 'echo ran >> "$0.ran"')
    fake('npx', 'echo ran >> "$0.ran"')
    await serve(200, JSON.stringify(registry), async () => {
      const got = await req('GET', '/api/workers/registry')
      assert.equal(got.status, 200)
      const by = Object.fromEntries(got.body.entries.map((e: any) => [e.id, e]))
      assert.deepEqual(by.goose.launch, { cmd: 'goose', args: ['acp'] })
      assert.equal(by.goose.installed, true)
      assert.notEqual(by.goose.agentId, 'goose', 'a preset already has that id')
      assert.deepEqual(by['node-agent'].launch, { cmd: 'npx', args: ['-y', 'node-agent@2', '--acp'], env: { MODE: 'acp' } })
      assert.equal(by['node-agent'].website, 'https://example.com')
      assert.deepEqual(by['py-agent'].launch, { cmd: 'uvx', args: ['py-agent'] })
      assert.equal(by['py-agent'].installed, false)
      assert.equal(by['py-agent'].website, undefined)
      assert.equal(by.absent.launch, null)
      assert.equal(by.sly.launch, null)
      assert.deepEqual(readdirSync(bins).filter((f) => f.endsWith('.ran')), [])

      const entry = by['node-agent']
      const added = await req('PUT', `/api/workers/agents/${entry.agentId}`, { label: entry.name, command: entry.launch.cmd, args: entry.launch.args, env: entry.launch.env, from_registry: entry.id })
      assert.equal(added.status, 200)
      const again = (await req('GET', '/api/workers/registry')).body.entries.find((e: any) => e.id === 'node-agent')
      assert.equal(again.added, true)
      assert.equal(again.agentId, 'node-agent')
    })
  })

  it('answers with an empty list and a reason when it cannot be read', async () => {
    for (const [status, body] of [[500, 'no'], [200, '<html>'], [200, '{}']] as const) {
      await serve(status, body, async () => {
        const got = await req('GET', '/api/workers/registry')
        assert.equal(got.status, 200)
        assert.deepEqual(got.body.entries, [])
        assert.match(got.body.error, /Could not read/)
      })
    }
  })
})

describe('the worker nobody named', () => {
  it('is the first ready one, on this machine before the cloud, unless one was chosen', () => {
    // `mock` is a stand-in for development and is never picked.
    assert.equal(getDefaultWorker(core), 'hermes', 'with nothing ready the error still names hermes')
    fake('agy')
    fake('gemini')
    // Shipped agents found at start are on; these were defined with nothing on PATH.
    core.settings.set('ophanim.worker.agy.enabled', true, OWNER)
    core.settings.set('ophanim.worker.gemini.enabled', true, OWNER)
    assert.equal(getDefaultWorker(core), 'agy')
    fake('pi')
    assert.equal(getDefaultWorker(core), 'pi')
    fake('hermes')
    assert.equal(getDefaultWorker(core), 'hermes')
    core.settings.set('ophanim.worker.hermes.enabled', false, OWNER)
    assert.equal(getDefaultWorker(core), 'pi')
    core.settings.set('ophanim.defaultWorker', 'gemini', OWNER)
    assert.equal(getDefaultWorker(core), 'gemini')
  })
})
