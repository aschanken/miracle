import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { parse } from 'yaml'

const root = mkdtempSync(join(tmpdir(), 'miracle-hermes-'))
process.env.MIRACLE_DATA = join(root, 'data')
const ownerHome = join(root, 'owner-hermes')
const bin = join(root, 'bin')
const worktree = join(root, 'worktree')
for (const d of [process.env.MIRACLE_DATA, join(ownerHome, 'skills'), bin, worktree]) mkdirSync(d, { recursive: true })

const { hermesWorker, hermesConfig } = await import('../server/ophanim/workers/hermes.ts')
const { clearWorkerDetectCache } = await import('../server/ophanim/workers/index.ts')
type WorkerEvent = import('../server/ophanim/workers/types.ts').WorkerEvent

// A stand-in for `hermes acp`: it notes what it was asked and answers as Hermes does (token use is summed over the session).
const AGENT = `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('Hermes Agent v1.0.8 (test)'); process.exit(0) }
if (args[1] === '--check') process.exit(process.env.FAKE_NO_ACP ? 1 : 0)
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (u) => out({ method: 'session/update', params: { sessionId: 's1', update: u } })
let turn = 0
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method: m.method, params: m.params, home: process.env.HERMES_HOME, hub: process.env.MIRACLE_URL, token: process.env.MIRACLE_TOKEN }) + '\\n')
  if (m.id === undefined) return
  const reply = (result) => out({ id: m.id, result })
  if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} })
  if (m.method === 'session/new') return reply({ sessionId: 's1' })
  if (m.method !== 'session/prompt') return reply({})
  turn++
  if (m.params.prompt[0].text === 'fail') {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'API call failed after 3 retries: HTTP 503: engine down' } })
    return reply({ stopReason: 'end_turn' })
  }
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'write: a.txt', status: 'pending' })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
  reply({ stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0, totalTokens: turn * 1000 } })
})
`

const PATH = process.env.PATH
let engine: Server
let llamaUrl = ''

before(async () => {
  writeFileSync(join(bin, 'hermes'), AGENT)
  chmodSync(join(bin, 'hermes'), 0o755)
  process.env.PATH = `${bin}${delimiter}${PATH}`
  process.env.HERMES_HOME = ownerHome
  engine = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ id: 'loaded-model', context_length: 524_288 }] }))
  })
  await new Promise<void>((r) => engine.listen(0, '127.0.0.1', r))
  llamaUrl = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`
})

after(() => {
  engine.close()
  process.env.PATH = PATH
  delete process.env.HERMES_HOME
  clearWorkerDetectCache()
  rmSync(root, { recursive: true, force: true })
})

async function start(name: string) {
  const tmpDir = join(root, name)
  mkdirSync(tmpDir)
  const log = join(tmpDir, 'log.jsonl')
  const session = await hermesWorker.run({
    errandId: name, worktree, llamaUrl, dataDir: process.env.MIRACLE_DATA!, tmpDir, sandboxMode: 'off', sandboxed: false,
    env: { FAKE_LOG: log, MIRACLE_MCP_URL: 'http://127.0.0.1:7440/mcp', MIRACLE_ERRAND_TOKEN: 'tok' },
  })
  const events = session.events[Symbol.asyncIterator]()
  /** Everything up to the end of the turn. */
  const turn = async (text: string): Promise<WorkerEvent[]> => {
    await session.prompt(text)
    const seen: WorkerEvent[] = []
    for (;;) {
      const { value, done } = await events.next()
      if (done) return seen
      seen.push(value)
      if (value.kind === 'done' || value.kind === 'error') return seen
    }
  }
  const asked = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  return { session, turn, asked }
}

test('Hermes is a local worker, found only when its ACP part is there', async () => {
  assert.equal(hermesWorker.where, 'local')
  const found = await hermesWorker.detect({ llamaUrl, bypassCache: true })
  assert.equal(found.installed, true)
  assert.equal(found.version, 'Hermes Agent v1.0.8 (test)')
  assert.deepEqual(found.models, ['loaded-model'])

  process.env.FAKE_NO_ACP = '1'
  try {
    const without = await hermesWorker.detect({ bypassCache: true })
    assert.equal(without.installed, false)
    assert.match(without.note!, /hermes-agent\[acp\]/)
  } finally { delete process.env.FAKE_NO_ACP }
})

test('an errand gets a clean Hermes home on the local model, the owner’s skills and the hub’s tools', async () => {
  const home = join(process.env.MIRACLE_DATA!, 'cache', 'hermes-home')
  mkdirSync(join(home, 'installs', 'env'), { recursive: true })
  writeFileSync(join(home, 'state.db'), 'an earlier errand')
  const { session, turn, asked } = await start('own-home')
  assert.equal(existsSync(join(home, 'state.db')), false, 'nothing of an earlier errand is left')
  assert.equal(existsSync(join(home, 'installs', 'env')), true, 'the program is not installed again')
  const first = await turn('go')
  assert.deepEqual(first.at(-1), { kind: 'done', summary: 'stopReason=end_turn', tokens: 1000 })
  const finished = first.filter((e) => e.kind === 'tool').at(-1)
  assert.equal(finished?.kind === 'tool' && finished.title, 'write: a.txt', 'a finished tool keeps its name')
  const second = (await turn('more')).at(-1)
  assert.equal(second?.kind === 'done' && second.tokens, 1000, 'only this turn is counted, not the session so far')
  await session.close!()

  const log = asked()
  assert.ok(log.every((l) => l.home === home))
  const created = log.find((l) => l.method === 'session/new').params
  assert.equal(created.cwd, worktree)
  assert.equal(created.mcpServers[0].url, 'http://127.0.0.1:7440/mcp')
  assert.equal(log.find((l) => l.method === 'session/set_mode').params.modeId, 'accept_edits')

  const cfg = parse(readFileSync(join(home, 'config.yaml'), 'utf8'))
  assert.deepEqual(cfg.model, { provider: 'custom', base_url: `${llamaUrl}/v1`, api_key: 'local', default: 'loaded-model', context_length: 131_072 })
  assert.equal(cfg.approvals.mode, 'manual')
  assert.deepEqual(cfg.skills.external_dirs, [join(ownerHome, 'skills'), resolve('skills')], 'the owner’s skills and Miracle’s own')
  assert.deepEqual(cfg.terminal.env_passthrough, ['MIRACLE_URL'])
  assert.ok(log.every((l) => l.hub === 'http://127.0.0.1:7440' && l.token === 'tok'), 'the skills find the hub and the errand’s own token')
  assert.equal(existsSync(join(ownerHome, 'config.yaml')), false, 'the owner’s Hermes is left alone')
})

test('a turn the engine never answered is an error, not finished work', async () => {
  const { session, turn } = await start('engine-down')
  const last = (await turn('fail')).at(-1)
  assert.equal(last?.kind, 'error')
  assert.match(last?.kind === 'error' ? last.error : '', /engine down/)
  await session.close!()
})

test('Hermes asks before risky commands only when there is no sandbox', () => {
  const mode = (sandboxed: boolean) => (hermesConfig('http://x/', { id: 'm' }, { sandboxed, skillDirs: [] }).approvals as { mode: string }).mode
  assert.equal(mode(true), 'off')
  assert.equal(mode(false), 'manual')
})
