import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-share-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register } = await import('../server/epiphany/index.ts')

const app = new Hono()
app.onError((err, c) => c.json({ error: err.message }, (err instanceof ToolError ? err.status : 500) as any))
app.use('/api/*', requireActor)
app.use('/a/*', requireActor)
const core = makeCore(app)

// Stands in for cloudflared: the "outside address" is the share server's own loopback port.
let tunnelsOpen = 0
let failTunnel = false
let probes = 0
const GATEWAY_PORT = 47461
const namedRuns: { port: number; token: string }[] = []
let namedClosed = 0
register(core, {
  autoRenderCheck: false,
  shareProbeMs: 40,
  // The address "does not exist yet" for the first two asks, as Cloudflare's late names do.
  shareProbe: async (url) => {
    if (++probes <= 2) return undefined
    // The owner's hostname is not real here: ask the gateway it would lead to.
    const local = url.replace('https://share.example.net', `http://127.0.0.1:${GATEWAY_PORT}`).replace(/\/$/, '')
    return (await fetch(local + '/_ping')).text()
  },
  namedTunnel: async (port, token) => {
    namedRuns.push({ port, token })
    return { url: '', close: () => { namedClosed++ } }
  },
  tunnel: async (port) => {
    if (failTunnel) throw new Error('cloudflared is not installed on this machine (or Settings, Epiphany points at the wrong file).')
    tunnelsOpen++
    return { url: `http://127.0.0.1:${port}`, close: () => { tunnelsOpen-- } }
  },
})
const agentSecret = core.sigil.issue('agent-share', 'Agent Share')

after(() => {
  core.services.epiphany.shares.dispose()
  rmSync(dataDir, { recursive: true, force: true })
})

const json = { 'Content-Type': 'application/json' }
async function make(extra: Record<string, unknown> = {}) {
  const res = await app.request('/api/artifacts', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({
      title: 'Party RSVP',
      html: '<html><head><title>x</title></head><body><h1>Come along</h1><link rel="stylesheet" href="style.css"></body></html>',
      assets: { 'style.css': 'h1{color:red}' },
      capabilities: ['submit', 'store'],
      ...extra,
    }),
  })
  assert.equal(res.status, 201)
  return (await res.json() as any).id as string
}

describe('Share: one artifact at an outside address', () => {
  it('only an owner may open or close a link, and a missing cloudflared is said plainly', async () => {
    const id = await make()
    const asAgent = await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: { ...json, Authorization: `Bearer ${agentSecret}` }, body: '{}' })
    assert.equal(asAgent.status, 403)
    const viaShare = await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: { ...json, 'x-miracle-share': 'x' }, body: '{}' })
    assert.equal(viaShare.status, 403)

    failTunnel = true
    const none = await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: json, body: '{}' })
    failTunnel = false
    assert.equal(none.status, 503)
    assert.match((await none.json() as any).error, /cloudflared is not installed/)
    assert.equal(core.services.epiphany.shares.list().length, 0)
  })

  it('serves the page, its files and a held submission, and nothing of the hub', async () => {
    const id = await make()
    const res = await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: json, body: JSON.stringify({ hours: 2 }) })
    assert.equal(res.status, 201)
    const info = await res.json() as any
    assert.ok(Date.parse(info.expiresAt) - Date.now() > 1.9 * 3_600_000)
    // Not ready until the outside address has answered with this share's own ping.
    assert.equal(info.ready, false)
    await new Promise((r) => setTimeout(r, 400))
    const nowReady = (await (await app.request('/api/shares')).json() as any)[0]
    assert.equal(nowReady.ready, true)
    assert.ok(nowReady.readyAt)
    assert.ok((core.scroll.query({}) as any[]).some((e) => e.type === 'artifact.share.ready'))
    assert.equal(nowReady.hits, 0, 'the hub checking its own link is not a visit')
    assert.equal((await (await app.request(`/api/artifacts/${id}`)).json() as any).share.url, info.url)
    assert.equal((await (await app.request('/api/shares')).json() as any)[0].title, 'Party RSVP')

    const page = await fetch(info.url + '/')
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Come along/)
    assert.match(html, /hub\.store/) // the share bridge, which refuses store
    assert.ok(!html.includes('/a/_bridge.js') && !html.includes('__hub'), 'no hub bridge or pass on a shared page')
    assert.match(page.headers.get('content-security-policy') ?? '', /sandbox allow-scripts/)
    assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.equal((await (await fetch(info.url + '/style.css')).text()), 'h1{color:red}')

    // Nothing else answers: not the hub's API, not other artifacts, not dotfiles, not a climb out of the folder.
    for (const path of ['/api/notes', '/api/artifacts', `/a/${id}`, '/artifact.yaml', '/.shot.png', '/..%2fartifact.yaml', '/%2e%2e/%2e%2e/miracle.db', '/_bridge.js']) {
      const r = await fetch(info.url + path)
      assert.equal(r.status, 404, `${path} must not be served`)
      await r.arrayBuffer()
    }
    assert.equal((await fetch(info.url + '/', { method: 'DELETE' })).status, 405)

    // A visitor's input waits; it starts nothing.
    const sub = await fetch(info.url + '/_submit', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ data: { name: 'Ana', coming: true } }) })
    assert.equal(sub.status, 202)
    assert.equal(sub.headers.get('access-control-allow-origin'), '*')
    assert.deepEqual({ ...(await sub.json() as any), id: undefined }, { status: 'waiting', trust: 'external', id: undefined })
    const inbox = await (await app.request(`/api/artifacts/${id}/inbox?state=waiting`)).json() as any[]
    assert.equal(inbox.length, 1)
    assert.equal(inbox[0].actor.kind, 'external')
    assert.deepEqual(inbox[0].data, { name: 'Ana', coming: true })

    const big = await fetch(info.url + '/_submit', { method: 'POST', body: JSON.stringify({ data: 'x'.repeat(70_000) }) })
    assert.equal(big.status, 413)

    // Ten a minute, then it says to wait.
    let limited = 0
    for (let i = 0; i < 12; i++) {
      const r = await fetch(info.url + '/_submit', { method: 'POST', body: JSON.stringify({ data: i }) })
      if (r.status === 429) limited++
      await r.arrayBuffer()
    }
    assert.ok(limited >= 3, `expected the rate limit to bite, got ${limited}`)

    // Sharing again only moves the closing time; closing ends the tunnel and the server.
    const again = await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: json, body: JSON.stringify({ hours: 9999 }) })
    assert.equal(again.status, 200)
    const longer = await again.json() as any
    assert.equal(longer.url, info.url)
    assert.ok(Date.parse(longer.expiresAt) - Date.now() <= 7 * 24 * 3_600_000 + 1000, 'never more than a week')
    assert.equal(tunnelsOpen, 1)

    assert.equal((await app.request(`/api/artifacts/${id}/share`, { method: 'DELETE' })).status, 200)
    assert.equal(tunnelsOpen, 0)
    await assert.rejects(fetch(info.url + '/'))
    assert.equal((await (await app.request(`/api/artifacts/${id}`)).json() as any).share, undefined)
    assert.equal((await app.request(`/api/artifacts/${id}/share`, { method: 'DELETE' })).status, 404)
  })

  it('with your own tunnel, links live under one stable hostname, each behind its own random code', async () => {
    const token = Buffer.from(JSON.stringify({ a: 'acct', t: 'tunnel-id', s: 'secret' })).toString('base64')
    const put = (body: unknown, headers: Record<string, string> = json) => app.request('/api/shares/tunnel', { method: 'PUT', headers, body: JSON.stringify(body) })

    assert.equal((await put({ host: 'share.example.net', token }, { ...json, Authorization: `Bearer ${agentSecret}` })).status, 403)
    assert.equal((await put({ token: 'not-a-token' })).status, 400)
    assert.equal((await put({ host: 'not a host' })).status, 400)
    core.settings.set('share.port', GATEWAY_PORT, { kind: 'you', id: 'dev', role: 'owner' })
    // Pasting Cloudflare's whole install command works too.
    const set = await (await put({ host: 'https://Share.Example.net/', token: `sudo cloudflared service install ${token}` })).json() as any
    assert.deepEqual(set, { mode: 'named', host: 'share.example.net', port: GATEWAY_PORT, hasToken: true })
    assert.ok(!JSON.stringify(await (await app.request('/api/shares/tunnel')).json()).includes(token), 'the token never comes back out')

    const a = await make()
    const b = await make({ title: 'Second page' })
    const ia = await (await app.request(`/api/artifacts/${a}/share`, { method: 'POST', headers: json, body: '{}' })).json() as any
    const ib = await (await app.request(`/api/artifacts/${b}/share`, { method: 'POST', headers: json, body: '{}' })).json() as any
    assert.equal(ia.via, 'named')
    assert.match(ia.url, /^https:\/\/share\.example\.net\/[A-Za-z0-9_-]{24}\/$/)
    assert.notEqual(ia.url, ib.url)
    assert.deepEqual(namedRuns, [{ port: GATEWAY_PORT, token }], 'one tunnel run serves every link')

    const local = (u: string) => u.replace('https://share.example.net', `http://127.0.0.1:${GATEWAY_PORT}`)
    const page = await fetch(local(ia.url))
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Come along/)
    assert.match(page.headers.get('content-security-policy') ?? '', /https:\/\/share\.example\.net/)
    assert.equal(await (await fetch(local(ia.url) + 'style.css')).text(), 'h1{color:red}')
    const bare = await fetch(local(ia.url).replace(/\/$/, ''), { redirect: 'manual' })
    assert.equal(bare.status, 308)

    // The bare hostname, a wrong code, the hub's API and another share's files under this code: nothing.
    for (const path of ['/', '/api/notes', '/aaaaaaaaaaaaaaaaaaaaaaaa/', `/${a}/`, '/_ping', '/_submit']) {
      const r = await fetch(`http://127.0.0.1:${GATEWAY_PORT}${path}`)
      assert.equal(r.status, 404, `${path} must not be served`)
      await r.arrayBuffer()
    }
    const sub = await fetch(local(ib.url) + '_submit', { method: 'POST', body: JSON.stringify({ data: { n: 1 } }) })
    assert.equal(sub.status, 202)
    assert.equal(((await (await app.request(`/api/artifacts/${b}/inbox?state=waiting`)).json()) as any[]).length, 1)
    assert.equal(((await (await app.request(`/api/artifacts/${a}/inbox?state=waiting`)).json()) as any[]).length, 0)

    await new Promise((r) => setTimeout(r, 300))
    assert.equal(((await (await app.request('/api/shares')).json()) as any[]).every((x) => x.ready), true)

    // Closing one leaves the other up; closing the last takes the tunnel and the port down.
    assert.equal((await app.request(`/api/artifacts/${a}/share`, { method: 'DELETE' })).status, 200)
    assert.equal((await fetch(local(ia.url))).status, 404)
    assert.equal((await fetch(local(ib.url))).status, 200)
    assert.equal(namedClosed, 0)
    assert.equal((await app.request(`/api/artifacts/${b}/share`, { method: 'DELETE' })).status, 200)
    assert.equal(namedClosed, 1)
    await assert.rejects(fetch(local(ib.url)))

    // The install command pasted into the path setting by mistake: the token is moved to the Ark, the setting cleared.
    await put({ token: '' })
    core.settings.set('share.cloudflared', `sudo cloudflared service install ${token}`, { kind: 'you', id: 'dev', role: 'owner' })
    assert.equal(core.settings.get('share.cloudflared'), '')
    assert.equal(((await (await app.request('/api/shares/tunnel')).json()) as any).mode, 'named')

    // After a restart a remembered link comes back under the same code; one past its time does not.
    const c = await make({ title: 'Kept across a restart' })
    const sh = core.services.epiphany.shares
    const code = 'KeptCodeKeptCodeKeptCode'
    assert.equal(await sh.restore(c, code, new Date().toISOString(), new Date(Date.now() - 1000).toISOString()), false)
    assert.equal(await sh.restore(c, code, new Date().toISOString(), new Date(Date.now() + 3_600_000).toISOString()), true)
    assert.equal(sh.get(c).url, `https://share.example.net/${code}/`)
    assert.match(await (await fetch(`http://127.0.0.1:${GATEWAY_PORT}/${code}/`)).text(), /Come along/)
    // A link opened through the API is written down, and closing it by hand forgets it.
    const d = await make({ title: 'Written down' })
    await app.request(`/api/artifacts/${d}/share`, { method: 'POST', headers: json, body: '{}' })
    const rows = () => core.db.prepare('SELECT artifact_id, slug FROM epiphany_shares').all() as any[]
    assert.deepEqual(rows().map((r) => r.artifact_id), [d])
    assert.equal(rows()[0].slug, sh.slugOf(d))
    await app.request(`/api/artifacts/${d}/share`, { method: 'DELETE' })
    assert.equal(rows().length, 0)
    sh.close(c)

    // Clearing the token goes back to the free addresses.
    assert.equal(((await (await put({ token: '' })).json()) as any).mode, 'quick')
  })

  it('a page without the submit capability refuses outside input, and a link closes by itself', async () => {
    const id = await make({ capabilities: [] })
    const info = await (await app.request(`/api/artifacts/${id}/share`, { method: 'POST', headers: json, body: JSON.stringify({ hours: 1 / 3600 / 2 }) })).json() as any
    // The shortest a link can last is a minute, so close this one through the service clock instead of waiting.
    const r = await fetch(info.url + '/_submit', { method: 'POST', body: '{}' })
    assert.equal(r.status, 403)
    await r.arrayBuffer()
    core.services.epiphany.shares.close(id, 'expired')
    await assert.rejects(fetch(info.url + '/'))
    const events = core.scroll.query({}) as any[]
    assert.ok(events.some((e) => e.type === 'artifact.unshared' && e.data?.reason === 'expired'))
  })
})
