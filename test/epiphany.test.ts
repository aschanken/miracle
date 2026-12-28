import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-epiphany-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/epiphany/index.ts')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)
app.use('/a/*', requireActor)

const core = makeCore(app)
core.choir = {
  state: () => ({
    provider: 'mock',
    reachable: true,
    models: [],
    queue: { you: 0, errands: 0, vigil: 0 },
    today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 },
  }),
  complete: async (opts) => ({
    text: `Answer to: ${opts.messages[0]?.content}`,
    usage: { in: 5, out: 5 },
    model: 'mock',
  }),
}
register(core)

const agentSecret = core.sigil.issue('agent-test', 'Agent Test')

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Epiphany (artifacts)', () => {
  it('validates HTML on create/update and returns failure reasons', async () => {
    const cases = [
      { title: 'Empty', html: '   ', expectMatch: /non-empty/i },
      { title: 'Not HTML', html: 'just plain text without tags', expectMatch: /HTML/i },
      { title: 'Unclosed script', html: '<html><body><script>alert(1)</body></html>', expectMatch: /Unbalanced <script>/i },
      { title: 'Remote script', html: '<html><head><script src="https://evil.example/a.js"></script></head><body>hi</body></html>', expectMatch: /Cross-origin/i },
      { title: 'Protocol-relative script', html: '<html><head><script src="//evil.example/a.js"></script></head><body>hi</body></html>', expectMatch: /Cross-origin/i },
      { title: 'Too big', html: `<html><body>${'a'.repeat(2 * 1024 * 1024 + 10)}</body></html>`, expectMatch: /2 MB/i },
      { title: 'Bad cap', html: '<html><body><p>ok</p></body></html>', capabilities: ['shell'], expectMatch: /Unknown capability/i },
    ]
    for (const tc of cases) {
      const res = await app.request('/api/artifacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tc),
      })
      assert.equal(res.status, 400, `expected 400 for ${tc.title}`)
      const body = await res.json() as any
      assert.ok(Array.isArray(body.reasons) && body.reasons.length > 0)
      assert.match(body.error, tc.expectMatch)
    }
  })

  it('creates versioned artifacts, injects <title>, serves /a/:id/* with CSP + bridge script, and preserves all versions', async () => {
    const createRes = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Budget Tracker',
        scope: 'proj-1',
        theme: 'warm',
        capabilities: ['store'],
        html: '<!doctype html><html><head></head><body><h1>Version 1</h1></body></html>',
      }),
    })
    assert.equal(createRes.status, 201)
    const art = await createRes.json() as any
    assert.equal(art.title, 'Budget Tracker')
    assert.equal(art.scope, 'proj-1')
    assert.equal(art.versions, 1)
    assert.equal(art.inbox, 0)
    assert.equal(art.share, undefined)
    assert.deepEqual(art.capabilities, ['store'])

    // Files stored on disk under <data>/artifacts/<id>/
    assert.ok(existsSync(join(dataDir, 'artifacts', art.id, 'artifact.yaml')))
    const v1Disk = readFileSync(join(dataDir, 'artifacts', art.id, 'v1', 'index.html'), 'utf8')
    assert.ok(v1Disk.includes('<title>Budget Tracker</title>'))

    // Publish v2
    const updateRes = await app.request(`/api/artifacts/${art.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: '<!doctype html><html><head><title>Budget v2</title></head><body><h1>Version 2</h1></body></html>',
      }),
    })
    assert.equal(updateRes.status, 200)
    const art2 = await updateRes.json() as any
    assert.equal(art2.versions, 2)

    // Serve latest (v2) with CSP + injected bridge script before </head>
    const serveLatest = await app.request(`/a/${art.id}/`)
    assert.equal(serveLatest.status, 200)
    // Sandboxed: the page gets an origin of its own, so no sign-in travels with what it does.
    const csp = serveLatest.headers.get('content-security-policy') ?? ''
    assert.match(csp, /sandbox allow-scripts/)
    assert.ok(!csp.includes('allow-same-origin'))
    const html2 = await serveLatest.text()
    assert.ok(html2.includes('<h1>Version 2</h1>'))
    const bridgeIdx = html2.indexOf('<script src="/a/_bridge.js"></script>')
    const headCloseIdx = html2.indexOf('</head>')
    assert.ok(bridgeIdx >= 0 && bridgeIdx < headCloseIdx)

    // The page carries a pass that opens this artifact's bridge and nothing else.
    const pass = /"t":"([\w-]+)"/.exec(html2)?.[1]
    assert.ok(pass, 'a pass is injected with the bridge')
    const other = await (await app.request('/api/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Other', html: '<html><body>o</body></html>', capabilities: ['store'] }) })).json() as any
    assert.equal((await app.request(`/api/artifacts/${other.id}/store?t=${pass}`)).status, 401, 'a pass does not open another artifact')
    assert.equal((await app.request(`/api/artifacts/${other.id}/store?t=nonsense`)).status, 401)
    const otherHtml = await (await app.request(`/a/${other.id}/`)).text()
    const otherPass = /"t":"([\w-]+)"/.exec(otherHtml)![1]
    const put = await app.request(`/api/artifacts/${other.id}/store/k?t=${otherPass}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ value: 7 }) })
    assert.equal(put.status, 200)
    assert.equal(put.headers.get('access-control-allow-origin'), '*')
    assert.equal((await app.request(`/a/${other.id}/~${otherPass}/index.html`)).status, 200, 'its own files open with the pass in the address')
    assert.equal((await app.request(`/a/${art.id}/~${otherPass}/index.html`)).status, 401)

    // Serve v1 via ?v=1
    const serveV1 = await app.request(`/a/${art.id}/index.html?v=1`)
    assert.equal(serveV1.status, 200)
    assert.ok((await serveV1.text()).includes('<h1>Version 1</h1>'))

    // Reject encoded path traversal out of version directory
    const travRes = await app.request(`/a/${art.id}/%2e%2e/artifact.yaml`)
    assert.equal(travRes.status, 400)

    // Bridge JS served at /a/_bridge.js
    const bridgeRes = await app.request('/a/_bridge.js')
    assert.equal(bridgeRes.status, 200)
    const bridgeJs = await bridgeRes.text()
    assert.ok(bridgeJs.includes('window.hub'))
    assert.ok(bridgeJs.includes('store'))
    assert.ok(bridgeJs.includes('submit'))
    assert.ok(bridgeJs.includes('ask'))
    assert.ok(bridgeJs.includes('live'))

    // List with scope filter
    const listAll = await (await app.request('/api/artifacts?scope=proj-1')).json() as any[]
    assert.equal(listAll.length, 1)
    assert.equal(listAll[0].id, art.id)
    const listOther = await (await app.request('/api/artifacts?scope=other')).json() as any[]
    assert.equal(listOther.length, 0)
  })

  it('enforces capability gates (403 when capability is absent)', async () => {
    const created = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Read Only Page',
        capabilities: [],
        html: '<html><head><title>RO</title></head><body>RO</body></html>',
      }),
    })).json() as any

    assert.equal((await app.request(`/api/artifacts/${created.id}/store`)).status, 403)
    assert.equal((await app.request(`/api/artifacts/${created.id}/store/k`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 1 }),
    })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${created.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { x: 1 } }),
    })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${created.id}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'hi' }),
    })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${created.id}/live`)).status, 403)

    // Now enable store + ask and verify they work
    await app.request(`/api/artifacts/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capabilities: ['store', 'ask'],
        html: '<html><head><title>RW</title></head><body>RW</body></html>',
      }),
    })

    const putKv = await app.request(`/api/artifacts/${created.id}/store/theme`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: { dark: true } }),
    })
    assert.equal(putKv.status, 200)
    const getKv = await (await app.request(`/api/artifacts/${created.id}/store/theme`)).json() as any
    assert.deepEqual(getKv.value, { dark: true })
    const listKv = await (await app.request(`/api/artifacts/${created.id}/store`)).json() as any
    assert.deepEqual(listKv.keys, ['theme'])

    const askYou = await app.request(`/api/artifacts/${created.id}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'summarize' }),
    })
    assert.equal(askYou.status, 200)
    assert.equal((await askYou.json() as any).text, 'Answer to: summarize')

    // Agent token cannot call hub.ask
    const askAgent = await app.request(`/api/artifacts/${created.id}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentSecret}` },
      body: JSON.stringify({ prompt: 'summarize' }),
    })
    assert.equal(askAgent.status, 403)
  })

  it('enforces external submission boundary: you submits immediately; x-miracle-share and agents queue in inbox until you approve', async () => {
    const form = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Intake Form',
        capabilities: ['submit'],
        html: '<html><head><title>Form</title></head><body><form></form></body></html>',
      }),
    })).json() as any

    // 1. Submission from `you` -> immediate artifact.submitted
    const youRes = await app.request(`/api/artifacts/${form.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { answer: 'mine' } }),
    })
    assert.equal(youRes.status, 200)
    assert.equal((await youRes.json() as any).status, 'submitted')
    assert.equal(
      core.scroll.query({ type: 'artifact.submitted' }).filter((e) => e.data?.artifact === form.id).length,
      1,
    )

    // 2. Submission with x-miracle-share (tunnel/public internet) -> waiting in inbox, NO artifact.submitted
    const shareRes = await app.request(`/api/artifacts/${form.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-miracle-share': 'pub-link-1' },
      body: JSON.stringify({ data: { promptInjection: 'rm -rf /' } }),
    })
    assert.equal(shareRes.status, 202)
    const shareBody = await shareRes.json() as any
    assert.equal(shareBody.status, 'waiting')
    assert.equal(shareBody.trust, 'external')

    // 3. Submission from agent token -> ALSO waiting in inbox, NO artifact.submitted
    const agentRes = await app.request(`/api/artifacts/${form.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentSecret}` },
      body: JSON.stringify({ data: { note: 'from agent' } }),
    })
    assert.equal(agentRes.status, 202)
    const agentBody = await agentRes.json() as any
    assert.equal(agentBody.status, 'waiting')

    // Still only 1 artifact.submitted (the trusted one), and 2 artifact.submission.waiting
    assert.equal(
      core.scroll.query({ type: 'artifact.submitted' }).filter((e) => e.data?.artifact === form.id).length,
      1,
    )
    assert.equal(
      core.scroll.query({ type: 'artifact.submission.waiting' }).filter((e) => e.data?.artifact === form.id).length,
      2,
    )

    // Artifact inbox count is 2
    const artState = await (await app.request(`/api/artifacts/${form.id}`)).json() as any
    assert.equal(artState.inbox, 2)

    const inbox = await (await app.request(`/api/artifacts/${form.id}/inbox`)).json() as any[]
    assert.equal(inbox.length, 2)

    // Agent CANNOT approve an external submission (403)
    const badApproveAgent = await app.request(`/api/artifacts/${form.id}/inbox/${shareBody.id}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentSecret}` },
    })
    assert.equal(badApproveAgent.status, 403)

    // Shared tunnel request CANNOT approve its own submission (403)
    const badApproveShare = await app.request(`/api/artifacts/${form.id}/inbox/${shareBody.id}/approve`, {
      method: 'POST',
      headers: { 'x-miracle-share': 'pub-link-1' },
    })
    assert.equal(badApproveShare.status, 403)

    // Only `you` can approve -> releases artifact.submitted
    const okApprove = await app.request(`/api/artifacts/${form.id}/inbox/${shareBody.id}/approve`, {
      method: 'POST',
    })
    assert.equal(okApprove.status, 200)
    const approved = await okApprove.json() as any
    assert.equal(approved.state, 'approved')
    assert.equal(approved.approvedBy, core.config.owner)

    assert.equal(
      core.scroll.query({ type: 'artifact.submitted' }).filter((e) => e.data?.artifact === form.id).length,
      2,
    )
    const artAfter = await (await app.request(`/api/artifacts/${form.id}`)).json() as any
    assert.equal(artAfter.inbox, 1)

    // Approving same submission twice -> 409
    const dupApprove = await app.request(`/api/artifacts/${form.id}/inbox/${shareBody.id}/approve`, {
      method: 'POST',
    })
    assert.equal(dupApprove.status, 409)
  })

  it('registers artifact.create, artifact.update, artifact.list tools', async () => {
    const actor = { kind: 'you' as const, id: core.config.owner }
    const created = await core.tools.call('artifact.create', {
      title: 'Tool Artifact',
      html: '<html><head><title>T</title></head><body>Tool v1</body></html>',
      scope: 'tools-scope',
    }, { actor }) as any
    assert.equal(created.versions, 1)

    const updated = await core.tools.call('artifact.update', {
      id: created.id,
      html: '<html><head><title>T</title></head><body>Tool v2</body></html>',
    }, { actor }) as any
    assert.equal(updated.versions, 2)

    const listed = await core.tools.call('artifact.list', { scope: 'tools-scope' }, { actor }) as any[]
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, created.id)
  })
})
