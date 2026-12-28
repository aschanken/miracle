import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Actor, Errand, Seal } from '../shared/types.ts'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-published-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'

const { makeCore } = await import('../server/core/core.ts')
const { Hono } = await import('hono')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
const { publishedBlock, publishedBy, pageText } = await import('../server/ophanim/published.ts')
const { buildMechanicalHandoff } = await import('../server/ophanim/handoff.ts')
const { prepareVerifierDiff, runVerifierModel } = await import('../server/ophanim/verifier.ts')

const core = makeCore(new Hono())
registerEpiphany(core)
after(async () => {
  await core.services.epiphany.waitForChecks()
  rmSync(dataDir, { recursive: true, force: true })
})

const worker = (id: string): Actor => ({ kind: 'agent', id: `worker:${id}`, name: `Worker (${id})` })
const page = (words: string) => `<!doctype html><html><head><title>Not this</title><style>p{color:red}</style></head><body><h1>Nine days</h1><p>${words}</p><script>var hidden = 1</script></body></html>`
const errand = { id: 'err_pages', title: 'A page about the build', project: 'demo', brief: 'Make a page about the build.' } as Errand
const seal: Seal = { check: null, diffSummary: '', filesChanged: 0, verdict: 'unverified', sealedAt: new Date().toISOString() }

test('the hub knows which pages an errand published, at their newest version', () => {
  const ep = core.services.epiphany
  const { artifact: mine } = ep.create({ title: 'Nine days', html: page('266 commits &amp; one core.') }, worker(errand.id))
  ep.create({ title: 'Someone else’s', html: page('Other.') }, worker('err_other'))
  ep.update(mine.id, { html: page('267 commits &amp; one core.') }, worker(errand.id))

  const pages = publishedBy(core, errand.id)
  assert.deepEqual(pages.map((p) => [p.id, p.title, p.version]), [[mine.id, 'Nine days', 2]])
  assert.equal(pages[0].text, 'Nine days\n267 commits & one core.')
  assert.deepEqual(publishedBy(core, 'err_none'), [])
})

test('words only: styles, scripts and drawings are left out', () => {
  assert.equal(pageText('<p>One<svg><text>axis</text></svg></p><script>x("<p>no</p>")</script><p>Two</p>'), 'One\nTwo')
})

test('an errand whose work is a page is not handed over as "not done"', () => {
  const base = { errand: errand as any, seal, commits: [], changedFiles: [], diff: '' }
  assert.equal(buildMechanicalHandoff(base).asks[0].status, 'not done')
  const withPage = buildMechanicalHandoff({ ...base, pages: publishedBy(core, errand.id) })
  assert.equal(withPage.asks[0].status, 'done')
  assert.match(withPage.asks[0].evidence, /Published the page "Nine days"/)
})

test('the reviewer reads the page, fenced as data', async () => {
  let asked = ''
  const fake = {
    ...core,
    choir: { complete: async (o: any) => { asked = o.messages[1].content; return { text: '', json: { verdict: 'pass', reasons: [], unmet: [] }, model: 'm' } } },
  } as unknown as typeof core
  const pages = publishedBy(core, errand.id)
  const out = await runVerifierModel(fake, { errand, rung: { musts: [] }, preparedDiff: prepareVerifierDiff('', []), pages, check: null })
  assert.equal(out.status, 'ok')
  assert.match(asked, /Pages Published in Miracle \(1\)\n```published-pages-data/)
  assert.ok(asked.includes('267 commits & one core.'))
  assert.ok(publishedBlock([{ ...pages[0], text: 'x'.repeat(9000) }]).includes('[the rest is left out]'))
})
