import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'miracle-lector-test-'))
process.env.MIRACLE_DATA = join(root, 'data')
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { createLector, textToolCalls } = await import('../server/scriptorium/lector.ts')

after(() => rmSync(root, { recursive: true, force: true }))

const doc = { id: 'd1', title: 'Talent Notes', source: 'project', scope: 'x', path: '/x.md', outline: [{ level: 1, text: 'Talent' }] }
const indexer: any = {
  search: () => [{ doc, section: 'Talent', snippet: 'Talent serves <mark>models</mark>.' }],
  getDoc: (id: string) => (id === 'd1' ? doc : undefined),
  readSection: () => ({ doc, section: 'Talent', text: 'Talent serves models.' }),
  whereis: () => [],
}

const restart = { id: 'c1', system: 'talent', systemTitle: 'Talent', label: 'Restart Talent', run: 'systemctl --user restart talent', from: 'card', danger: true }
const asked: { query?: string; system?: string }[] = []
const proposals: any[] = []
function makeServices(opts: { systems?: boolean; keeper?: boolean }) {
  const s: any = {}
  if (opts.systems !== false) {
    s.systems = {
      list: () => [{ id: 'talent', title: 'Talent', summary: 'Inference', health: { state: 'kept' }, books: 1, commandCount: 1 }],
      briefing: (id: string) => `# ${id} briefing`,
      commands: (q?: string, system?: string) => { asked.push({ query: q, system }); return /restart|stop/i.test(q ?? '') ? [restart] : [] },
    }
  }
  if (opts.keeper !== false) {
    s.keeper = { propose: (input: any) => { proposals.push(input); return { id: 'prop1' } } }
  }
  return s
}

function coreWith(services: any, complete?: (o: any) => Promise<any>) {
  const core = makeCore(new Hono())
  core.services.scriptorium = services
  if (complete) {
    core.choir = {
      state: () => ({ provider: 'llama.cpp', reachable: true, models: [], queue: { you: 0, errands: 0, vigil: 0 }, today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 } }),
      complete,
    } as any
  }
  return core
}
const owner: any = { kind: 'you', role: 'owner', id: 'o', name: 'o' }
const member: any = { kind: 'you', role: 'member', id: 'm', name: 'm' }
const reply = (text: string, toolCalls?: any[]) => ({ text, toolCalls, usage: { in: 1, out: 1 }, model: 'm' })

describe('Lector as librarian', () => {
  it('fallback looks up commands first for a how-do-I', async () => {
    const lector = createLector(coreWith(makeServices({})), indexer)
    const a = await lector.ask('how do I restart talent', undefined, undefined, owner)
    assert.equal(a.commands?.length, 1)
    assert.ok(a.commands?.some((c) => c.run === 'systemctl --user restart talent'))
    assert.ok(a.citations.length >= 1) // passages still follow
  })

  it('fallback without services has no commands and still answers from passages', async () => {
    const lector = createLector(coreWith(makeServices({ systems: false, keeper: false })), indexer)
    const a = await lector.ask('how do I restart talent', undefined, undefined, owner)
    assert.equal(a.commands, undefined)
    assert.ok(a.citations.length >= 1)
  })

  it('a throwing systems service is skipped', async () => {
    const svc = makeServices({})
    svc.systems.commands = () => { throw new Error('boom') }
    const a = await createLector(coreWith(svc), indexer).ask('how do I restart talent', undefined, undefined, owner)
    assert.equal(a.commands, undefined)
  })

  it('history is carried as prior turns and system scopes the question', async () => {
    let seen: any[] = []
    const core = coreWith(makeServices({}), async (o) => { seen = o.messages; return reply('Use the restart command from the shelf, as described in the briefing text.') })
    const history = [{ q: 'how do I start talent', a: 'Run the start unit.' }]
    await createLector(core, indexer).ask('and how do I stop it?', undefined, undefined, owner, { system: 'talent', history })
    assert.deepEqual(seen.slice(1, 3).map((m) => m.role), ['user', 'assistant'])
    assert.equal(seen[1].content, 'how do I start talent')
    assert.equal(seen[2].content, 'Run the start unit.')
    const final = seen[seen.length - 1]
    assert.equal(final.role, 'user')
    assert.ok(final.content.includes('and how do I stop it?') && final.content.includes('"talent"'))
  })

  it('tools are offered only with their services; propose only to owners who ask for a write', async () => {
    const names: string[][] = []
    const mk = (svcs: any) => coreWith(svcs, async (o) => { names.push((o.tools ?? []).map((t: any) => t.name)); return reply('Nothing here answers that, plainly said.') })
    await createLector(mk(makeServices({ systems: false, keeper: false })), indexer).ask('what is talent', undefined, undefined, owner)
    assert.ok(!names[0].includes('systems') && !names[0].includes('propose'))
    await createLector(mk(makeServices({})), indexer).ask('what is talent', undefined, undefined, owner)
    assert.ok(names[1].includes('systems') && names[1].includes('commands') && !names[1].includes('propose'))
    await createLector(mk(makeServices({})), indexer).ask('please update the talent overview', undefined, undefined, owner)
    assert.ok(names[2].includes('propose'))
    await createLector(mk(makeServices({})), indexer).ask('please update the talent overview', undefined, undefined, member)
    assert.ok(!names[3].includes('propose'))
  })

  it('commands the answer mentions are returned, and a proposal id', async () => {
    proposals.length = 0
    let n = 0
    const core = coreWith(makeServices({}), async () => {
      n++
      if (n === 1) return reply('', [{ id: 't1', name: 'commands', arguments: { query: 'restart', system: 'talent' } }])
      if (n === 2) return reply('', [{ id: 't2', name: 'propose', arguments: { system: 'talent', book: 'overview.md', content: '# Talent', why: 'missing' } }])
      return reply('Restart it with:\n```sh\nsystemctl --user restart talent\n```\nI filed a proposal.')
    })
    const a = await createLector(core, indexer).ask('write the talent overview and tell me how to restart', undefined, undefined, owner)
    assert.equal(a.commands?.[0].run, 'systemctl --user restart talent')
    assert.equal(a.proposal, 'prop1')
    assert.equal(proposals[0].kind, 'write')
  })

  it('a text-written tool call to a tool that was not offered is refused, not run', async () => {
    proposals.length = 0
    let n = 0
    const core = coreWith(makeServices({}), async (o) => {
      n++
      if (n === 1) return reply('<tool_call>{"name":"propose","arguments":{"system":"talent","book":"a.md","content":"x","why":"y"}}</tool_call>')
      return reply('Nothing in the library answers that, plainly.')
    })
    const a = await createLector(core, indexer).ask('what is talent', undefined, undefined, member)
    assert.equal(proposals.length, 0)
    assert.equal(a.proposal, undefined)
    assert.equal(textToolCalls('<tool_call>{"name":"commands","arguments":{"query":"x"}}</tool_call>').length, 1)
  })
})
