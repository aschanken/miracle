import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { stringify as stringifyYaml } from 'yaml'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-project-artifacts-test-'))
const projRootA = mkdtempSync(join(tmpdir(), 'miracle-proj-a-'))
const projRootB = mkdtempSync(join(tmpdir(), 'miracle-proj-b-'))
const projRootAlreadyIgnored = mkdtempSync(join(tmpdir(), 'miracle-proj-ignored-'))
const projRootMissing = mkdtempSync(join(tmpdir(), 'miracle-proj-missing-'))

process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerLadder } = await import('../server/ladder/index.ts')
const { register: registerEpiphany } = await import('../server/epiphany/index.ts')
const { validateArtifactFileName } = await import('../server/epiphany/storage.ts')

// Prepare initial .gitignore states before registering projects.
writeFileSync(join(projRootA, '.gitignore'), 'node_modules/\n.DS_Store', 'utf8')
writeFileSync(join(projRootAlreadyIgnored, '.gitignore'), 'node_modules/\n.project/artifacts/\n', 'utf8')

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : err instanceof AuthError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
app.use('/a/*', requireActor)
mountAuth(app)

const core = makeCore(app)
registerLadder(core)

const projA = core.services.ladder.register({ path: projRootA, id: 'proj-a', name: 'Project A' })
const projB = core.services.ladder.register({ path: projRootB, id: 'proj-b', name: 'Project B' })
const projIgnored = core.services.ladder.register({ path: projRootAlreadyIgnored, id: 'proj-ign', name: 'Project Ignored' })
const projMissing = core.services.ladder.register({ path: projRootMissing, id: 'proj-missing', name: 'Project Missing' })

// Remove projRootMissing from disk so boot migration exercises the missing-root branch.
rmSync(projRootMissing, { recursive: true, force: true })

// Seed pre-existing legacy artifacts in <dataDir>/artifacts/ BEFORE registering Epiphany to test boot migration.
const legacyRoot = join(dataDir, 'artifacts')
mkdirSync(join(legacyRoot, 'legacy-proj-b', 'v1'), { recursive: true })
mkdirSync(join(legacyRoot, 'legacy-proj-b', 'files'), { recursive: true })
writeFileSync(
  join(legacyRoot, 'legacy-proj-b', 'artifact.yaml'),
  stringifyYaml({
    id: 'legacy-proj-b',
    title: 'Legacy Project Page',
    scope: projB.id,
    capabilities: ['files'],
    versions: [{ n: 1, at: '2026-12-15T10:00:00.000Z', by: 'owner1' }],
  }),
  'utf8',
)
writeFileSync(join(legacyRoot, 'legacy-proj-b', 'v1', 'index.html'), '<html><head><title>Legacy B</title></head><body>Legacy B</body></html>', 'utf8')
writeFileSync(join(legacyRoot, 'legacy-proj-b', 'v1', 'app.js'), 'console.log("legacy-b");', 'utf8')
writeFileSync(join(legacyRoot, 'legacy-proj-b', 'files', 'seed.txt'), 'migrated-file-content', 'utf8')

mkdirSync(join(legacyRoot, 'legacy-missing', 'v1'), { recursive: true })
writeFileSync(
  join(legacyRoot, 'legacy-missing', 'artifact.yaml'),
  stringifyYaml({
    id: 'legacy-missing',
    title: 'Orphaned Project Page',
    scope: projMissing.id,
    capabilities: [],
    versions: [{ n: 1, at: '2026-12-15T11:00:00.000Z', by: 'owner1' }],
  }),
  'utf8',
)
writeFileSync(join(legacyRoot, 'legacy-missing', 'v1', 'index.html'), '<html><head><title>Missing</title></head><body>Still Here</body></html>', 'utf8')

mkdirSync(join(legacyRoot, 'legacy-global', 'v1'), { recursive: true })
writeFileSync(
  join(legacyRoot, 'legacy-global', 'artifact.yaml'),
  stringifyYaml({
    id: 'legacy-global',
    title: 'Global Legacy Page',
    scope: 'global',
    capabilities: [],
    versions: [{ n: 1, at: '2026-12-15T12:00:00.000Z', by: 'owner1' }],
  }),
  'utf8',
)
writeFileSync(join(legacyRoot, 'legacy-global', 'v1', 'index.html'), '<html><head><title>Global</title></head><body>Global</body></html>', 'utf8')

// Register Epiphany with a fast plugin poll interval and deterministic mock render checker.
const epiphanyOpts = {
  pluginPollMs: 40,
  autoRenderCheck: false,
  checkRender: async () => ({
    ok: true,
    problems: [],
    stats: {
      width: 1280,
      height: 800,
      viewportWidth: 1280,
      viewportHeight: 800,
      textLength: 100,
      elements: 5,
      mediaCount: 0,
      failedRequests: 0,
      exceptions: 0,
      consoleErrors: 0,
    },
    screenshot: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    engine: 'cdp' as const,
  }),
}
registerEpiphany(core, epiphanyOpts)

// Accounts: owner, member, viewer + agent token.
sigil.users.create({ username: 'owner1', name: 'Owner One', role: 'owner', password: 'owner-password-123' })
sigil.users.create({ username: 'member1', name: 'Member One', role: 'member', password: 'member-password-123' })
sigil.users.create({ username: 'viewer1', name: 'Viewer One', role: 'viewer', password: 'viewer-password-123' })

async function login(username: string, password: string): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  return res.headers.get('set-cookie')!.split(';')[0]
}

const ownerCookie = await login('owner1', 'owner-password-123')
const memberCookie = await login('member1', 'member-password-123')
const viewerCookie = await login('viewer1', 'viewer-password-123')
const agentSecret = core.sigil.issue('agent-1', 'Test Agent')

after(async () => {
  await core.services.epiphany?.waitForChecks?.()
  core.services.ladder?.closeWatchers?.()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(projRootA, { recursive: true, force: true })
  rmSync(projRootB, { recursive: true, force: true })
  rmSync(projRootAlreadyIgnored, { recursive: true, force: true })
  rmSync(projRootMissing, { recursive: true, force: true })
})

/** Read SSE `event: plugin` JSON payloads until `count` events arrive or timeout expires. */
async function readPluginEvents(
  res: Response,
  count: number,
  timeoutMs = 2000,
): Promise<{ events: any[]; reader: ReadableStreamDefaultReader<Uint8Array> }> {
  assert.ok(res.body, 'SSE response must have a readable body')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const events: any[] = []
  const deadline = Date.now() + timeoutMs

  while (events.length < count) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    let timer: ReturnType<typeof setTimeout> | undefined
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout({ done: true, value: undefined }), remaining)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (chunk.done && !chunk.value) break
    buf += decoder.decode(chunk.value, { stream: true })
    let idx: number
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      const lines = frame.split('\n')
      let eventType = ''
      let dataLine = ''
      for (const line of lines) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLine += line.slice(5).trim()
      }
      if (eventType === 'plugin' && dataLine) {
        events.push(JSON.parse(dataLine))
      }
    }
  }
  return { events, reader }
}

describe('Brief v: project-scoped artifacts, boot move, versions, files, live plugins', () => {
  it('migrates existing project artifacts on boot, leaves global and missing-root artifacts in place, and logs each', async () => {
    // 1. legacy-proj-b moved to projRootB/.project/artifacts/legacy-proj-b and old folder deleted
    const movedDir = join(projRootB, '.project', 'artifacts', 'legacy-proj-b')
    assert.ok(existsSync(join(movedDir, 'artifact.yaml')), 'artifact.yaml copied to project')
    assert.ok(existsSync(join(movedDir, 'v1', 'index.html')), 'v1/index.html copied to project')
    assert.ok(existsSync(join(movedDir, 'v1', 'app.js')), 'v1/app.js copied to project')
    assert.equal(readFileSync(join(movedDir, 'files', 'seed.txt'), 'utf8'), 'migrated-file-content')
    assert.equal(existsSync(join(legacyRoot, 'legacy-proj-b')), false, 'old folder deleted after verified copy')

    // One Scroll line for the move + .gitignore of projB left alone
    const movedEvents = core.scroll.query({ type: 'artifact.moved' }).filter((e) => e.data?.artifact === 'legacy-proj-b')
    assert.equal(movedEvents.length, 1)
    assert.equal(movedEvents[0].project, projB.id)
    assert.equal(movedEvents[0].data?.files, 4)
    assert.equal(existsSync(join(projRootB, '.gitignore')), false)

    // Still readable through API and files route after migration
    const migratedGet = await app.request('/api/artifacts/legacy-proj-b', { headers: { Cookie: ownerCookie } })
    assert.equal(migratedGet.status, 200)
    const migratedFile = await app.request('/api/artifacts/legacy-proj-b/files/seed.txt', { headers: { Cookie: ownerCookie } })
    assert.equal(migratedFile.status, 200)
    assert.equal(await migratedFile.text(), 'migrated-file-content')

    // 2. legacy-missing stayed in dataDir because projRootMissing is gone, and logged why on Scroll
    assert.ok(existsSync(join(legacyRoot, 'legacy-missing', 'artifact.yaml')), 'missing-root artifact stays in dataDir')
    const skipEvents = core.scroll.query({ type: 'artifact.migration.skipped' }).filter((e) => e.data?.artifact === 'legacy-missing')
    assert.equal(skipEvents.length, 1)
    assert.equal(skipEvents[0].project, projMissing.id)
    assert.match(String(skipEvents[0].data?.reason ?? ''), /missing/i)
    const missingServe = await app.request('/a/legacy-missing/', { headers: { Cookie: ownerCookie } })
    assert.equal(missingServe.status, 200)
    assert.match(await missingServe.text(), /Still Here/)

    // 3. legacy-global stayed in dataDir
    assert.ok(existsSync(join(legacyRoot, 'legacy-global', 'artifact.yaml')), 'global artifact stays in dataDir')
  })

  it('stores project artifacts under .project/artifacts, keeps global in dataDir, and leaves .gitignore alone', async () => {
    const res1 = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Project A Dashboard',
        scope: projA.id,
        html: '<!doctype html><html><head></head><body><h1>Proj A</h1></body></html>',
      }),
    })
    assert.equal(res1.status, 201)
    const artA1 = await res1.json() as any

    const expectedDir = join(projRootA, '.project', 'artifacts', artA1.id)
    assert.ok(existsSync(join(expectedDir, 'artifact.yaml')), 'project artifact lands under .project/artifacts/')
    assert.ok(existsSync(join(expectedDir, 'v1', 'index.html')))
    assert.equal(existsSync(join(dataDir, 'artifacts', artA1.id)), false, 'not written to hub dataDir')

    // The repository's own .gitignore is the person's: nothing is written there
    const gitignore1 = readFileSync(join(projRootA, '.gitignore'), 'utf8')
    assert.equal(gitignore1, 'node_modules/\n.DS_Store')

    // Nor by a second artifact
    const res2 = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Project A Second',
        scope: projA.id,
        html: '<!doctype html><html><head></head><body><h1>Proj A 2</h1></body></html>',
      }),
    })
    assert.equal(res2.status, 201)
    assert.equal(readFileSync(join(projRootA, '.gitignore'), 'utf8'), gitignore1)

    // Nor in a project that already had the line
    const resIgn = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Already Ignored',
        scope: projIgnored.id,
        html: '<!doctype html><html><head></head><body><p>ok</p></body></html>',
      }),
    })
    assert.equal(resIgn.status, 201)
    assert.equal(readFileSync(join(projRootAlreadyIgnored, '.gitignore'), 'utf8'), 'node_modules/\n.project/artifacts/\n')

    // Global artifact stays in dataDir
    const resG = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Hub Wide Page',
        scope: 'global',
        html: '<!doctype html><html><head></head><body><p>global</p></body></html>',
      }),
    })
    assert.equal(resG.status, 201)
    const artG = await resG.json() as any
    assert.ok(existsSync(join(dataDir, 'artifacts', artG.id, 'artifact.yaml')))

    // List filters work across project and global locations
    const projList = await (await app.request(`/api/artifacts?scope=${projA.id}`, { headers: { Cookie: ownerCookie } })).json() as any[]
    assert.equal(projList.length, 2)
    assert.ok(projList.every((a) => a.scope === projA.id))
  })

  it('lists versions newest first and serves old version relative assets with the same CSP as latest', async () => {
    const v1Html = '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="sub/app.js"></script></head><body><h1>V1</h1></body></html>'
    const v1Css = 'body { color: red; }'
    const v1Js = 'window.VERSION = 1;'
    const created = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Versioned Page',
        scope: projA.id,
        note: 'Initial draft',
        html: v1Html,
        assets: { 'style.css': v1Css, 'sub/app.js': v1Js },
      }),
    })).json() as any

    // Run a render check on v1 so check verdict + .shot.png are recorded
    await core.services.epiphany.check(created.id, 1)

    const v2Html = '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>V2</h1></body></html>'
    const v2Css = 'body { color: blue; }'
    const upRes = await app.request(`/api/artifacts/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        note: 'Switched to blue',
        html: v2Html,
        assets: { 'style.css': v2Css },
      }),
    })
    assert.equal(upRes.status, 200)

    // GET /api/artifacts/:id/versions returns newest first with n, at, by, note?, bytes, check?
    const versionsRes = await app.request(`/api/artifacts/${created.id}/versions`, { headers: { Cookie: ownerCookie } })
    assert.equal(versionsRes.status, 200)
    const versions = await versionsRes.json() as any[]
    assert.equal(versions.length, 2)
    assert.equal(versions[0].n, 2)
    assert.equal(versions[0].by, 'owner1')
    assert.equal(versions[0].note, 'Switched to blue')
    assert.ok(typeof versions[0].at === 'string' && versions[0].at.length > 0)
    assert.ok(versions[0].bytes > v2Css.length)
    assert.equal(versions[0].check, undefined)

    assert.equal(versions[1].n, 1)
    assert.equal(versions[1].by, 'owner1')
    assert.equal(versions[1].note, 'Initial draft')
    assert.equal(versions[1].check?.ok, true)
    assert.deepEqual(versions[1].check?.problems, [])
    // .shot.png is a dotfile and must not inflate version bytes; bytes equals index.html + style.css + sub/app.js
    const v1Dir = join(projRootA, '.project', 'artifacts', created.id, 'v1')
    const expectedV1Bytes = readFileSync(join(v1Dir, 'index.html')).length + Buffer.byteLength(v1Css) + Buffer.byteLength(v1Js)
    assert.equal(versions[1].bytes, expectedV1Bytes)

    // Serve latest (v2) and old version (v1) and verify identical CSP
    const latestRes = await app.request(`/a/${created.id}/`, { headers: { Cookie: ownerCookie } })
    assert.equal(latestRes.status, 200)
    const latestCsp = latestRes.headers.get('content-security-policy')
    assert.ok(latestCsp && latestCsp.includes('sandbox allow-scripts') && !latestCsp.includes('allow-same-origin'))
    const latestHtml = await latestRes.text()

    const oldRes = await app.request(`/a/${created.id}/?v=1`, { headers: { Cookie: ownerCookie } })
    assert.equal(oldRes.status, 200)
    assert.equal(oldRes.headers.get('content-security-policy'), latestCsp, 'old version uses identical CSP to latest')
    const oldHtml = await oldRes.text()
    assert.match(oldHtml, /<h1>V1<\/h1>/)

    // Extract <base href="..."> injected into v1 HTML and fetch relative assets WITHOUT any session cookie (pass-only)
    const baseMatchV1 = /<base href="([^"]+)">/.exec(oldHtml)
    assert.ok(baseMatchV1, 'old version HTML carries a version-pinned <base> href')
    const v1StyleUrl = new URL('style.css', `http://hub.local${baseMatchV1[1]}`).pathname
    const v1SubJsUrl = new URL('sub/app.js', `http://hub.local${baseMatchV1[1]}`).pathname

    const cssV1Res = await app.request(v1StyleUrl)
    assert.equal(cssV1Res.status, 200)
    assert.equal(cssV1Res.headers.get('content-security-policy'), latestCsp, 'old version asset uses identical CSP')
    assert.equal(await cssV1Res.text(), v1Css, 'relative style.css on v1 serves v1 copy, not latest')

    const jsV1Res = await app.request(v1SubJsUrl)
    assert.equal(jsV1Res.status, 200)
    assert.equal(jsV1Res.headers.get('content-security-policy'), latestCsp)
    assert.equal(await jsV1Res.text(), v1Js, 'nested relative asset only present in v1 is served')

    // Latest version's relative style.css serves v2 copy
    const baseMatchV2 = /<base href="([^"]+)">/.exec(latestHtml)
    assert.ok(baseMatchV2)
    const v2StyleUrl = new URL('style.css', `http://hub.local${baseMatchV2[1]}`).pathname
    const cssV2Res = await app.request(v2StyleUrl)
    assert.equal(cssV2Res.status, 200)
    assert.equal(await cssV2Res.text(), v2Css)

    // Direct ?v=1 asset URL also works with same CSP
    const directV1Css = await app.request(`/a/${created.id}/style.css?v=1`, { headers: { Cookie: ownerCookie } })
    assert.equal(directV1Css.status, 200)
    assert.equal(directV1Css.headers.get('content-security-policy'), latestCsp)
    assert.equal(await directV1Css.text(), v1Css)

    // Missing version returns 404
    const badVer = await app.request(`/a/${created.id}/?v=99`, { headers: { Cookie: ownerCookie } })
    assert.equal(badVer.status, 404)
  })

  it('enforces files capability gate, path validation, bridge pass access, and 5 MB / 50 MB size limits', async () => {
    // 1. Page WITHOUT `files` capability is refused (403)
    const noFiles = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'No Files Page',
        scope: projA.id,
        capabilities: ['store'],
        html: '<html><body>No files</body></html>',
      }),
    })).json() as any

    assert.equal((await app.request(`/api/artifacts/${noFiles.id}/files`, { headers: { Cookie: ownerCookie } })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${noFiles.id}/files/a.txt`, { headers: { Cookie: ownerCookie } })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${noFiles.id}/files/a.txt`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'text/plain' },
      body: 'nope',
    })).status, 403)
    assert.equal((await app.request(`/api/artifacts/${noFiles.id}/files/a.txt`, {
      method: 'DELETE',
      headers: { Cookie: ownerCookie },
    })).status, 403)

    // Pass-alias also refuses page without `files`
    const noFilesHtml = await (await app.request(`/a/${noFiles.id}/`, { headers: { Cookie: ownerCookie } })).text()
    const noFilesPass = /"t":"([\w-]+)"/.exec(noFilesHtml)![1]
    assert.equal((await app.request(`/a/${noFiles.id}/~${noFilesPass}/~files`)).status, 403)

    // 2. Project-scoped artifact WITH `files` capability
    const withFiles = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Files Workbench',
        scope: projA.id,
        capabilities: ['files'],
        html: '<html><body>Files</body></html>',
      }),
    })).json() as any

    // Write, list, read, remove via API routes
    const put1 = await app.request(`/api/artifacts/${withFiles.id}/files/report.txt`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'text/plain' },
      body: 'hello project files',
    })
    assert.equal(put1.status, 200)
    const put1Body = await put1.json() as any
    assert.equal(put1Body.name, 'report.txt')
    assert.equal(put1Body.bytes, 19)

    // Verify stored under <projRootA>/.project/artifacts/<id>/files/report.txt
    const diskFile = join(projRootA, '.project', 'artifacts', withFiles.id, 'files', 'report.txt')
    assert.equal(readFileSync(diskFile, 'utf8'), 'hello project files')

    const list1 = await (await app.request(`/api/artifacts/${withFiles.id}/files`, { headers: { Cookie: ownerCookie } })).json() as any
    assert.equal(list1.files.length, 1)
    assert.equal(list1.files[0].name, 'report.txt')
    assert.equal(list1.totalBytes, 19)

    const read1 = await app.request(`/api/artifacts/${withFiles.id}/files/report.txt`, { headers: { Cookie: ownerCookie } })
    assert.equal(read1.status, 200)
    assert.equal(read1.headers.get('x-content-type-options'), 'nosniff')
    assert.match(read1.headers.get('content-security-policy') ?? '', /sandbox/)
    assert.equal(await read1.text(), 'hello project files')

    // Bridge pass works without session cookie via /a/:id/~<pass>/~files (as called by _bridge.js)
    const pageHtml = await (await app.request(`/a/${withFiles.id}/`, { headers: { Cookie: ownerCookie } })).text()
    const ownerPass = /"t":"([\w-]+)"/.exec(pageHtml)![1]
    const passPut = await app.request(`/a/${withFiles.id}/~${ownerPass}/~files/pass-note.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true }),
    })
    assert.equal(passPut.status, 200)
    assert.equal(passPut.headers.get('access-control-allow-origin'), '*')

    const passRead = await app.request(`/a/${withFiles.id}/~${ownerPass}/~files/pass-note.json`)
    assert.equal(passRead.status, 200)
    assert.deepEqual(await passRead.json(), { ok: true })

    // Another artifact's pass is rejected (401)
    assert.equal((await app.request(`/a/${withFiles.id}/~${noFilesPass}/~files`)).status, 401)

    // Viewer pass (once project is shared with viewer1) may read/list but cannot write or delete (403)
    await app.request(`/api/projects/${projA.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ members: ['viewer1', 'member1'] }),
    })
    const viewerHtml = await (await app.request(`/a/${withFiles.id}/`, { headers: { Cookie: viewerCookie } })).text()
    const viewerPass = /"t":"([\w-]+)"/.exec(viewerHtml)![1]
    assert.equal((await app.request(`/a/${withFiles.id}/~${viewerPass}/~files`)).status, 200)
    assert.equal((await app.request(`/a/${withFiles.id}/~${viewerPass}/~files/v.txt`, { method: 'PUT', body: 'no' })).status, 403)
    assert.equal((await app.request(`/a/${withFiles.id}/~${viewerPass}/~files/pass-note.json`, { method: 'DELETE' })).status, 403)

    // Delete file and verify Scroll events
    const del1 = await app.request(`/api/artifacts/${withFiles.id}/files/pass-note.json`, {
      method: 'DELETE',
      headers: { Cookie: ownerCookie },
    })
    assert.equal(del1.status, 200)
    assert.equal((await app.request(`/api/artifacts/${withFiles.id}/files/pass-note.json`, { headers: { Cookie: ownerCookie } })).status, 404)
    assert.ok(core.scroll.query({ type: 'artifact.file.written' }).some((e) => e.data?.artifact === withFiles.id && e.data?.name === 'report.txt'))
    assert.ok(core.scroll.query({ type: 'artifact.file.removed' }).some((e) => e.data?.artifact === withFiles.id && e.data?.name === 'pass-note.json'))

    // 3. Global artifact stores files under <dataDir>/artifacts/<id>/files/
    const globalFiles = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Global Files',
        scope: 'global',
        capabilities: ['files'],
        html: '<html><body>Global Files</body></html>',
      }),
    })).json() as any
    const gPut = await app.request(`/api/artifacts/${globalFiles.id}/files/memo.txt`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie },
      body: 'global-memo',
    })
    assert.equal(gPut.status, 200)
    assert.equal(readFileSync(join(dataDir, 'artifacts', globalFiles.id, 'files', 'memo.txt'), 'utf8'), 'global-memo')

    // 4. Path traversal and non-plain names refused (400)
    assert.throws(() => validateArtifactFileName('..'), /Invalid file name/i)
    assert.throws(() => validateArtifactFileName('.'), /Invalid file name/i)
    assert.throws(() => validateArtifactFileName('../artifact.yaml'), /Invalid file name/i)
    const badNames = ['%2e%2e%2fartifact.yaml', 'foo..bar', '.secret', 'dir%2Ffile.txt', 'dir%5Cfile.txt', 'nested/file.txt']
    for (const bad of badNames) {
      const rPut = await app.request(`/api/artifacts/${withFiles.id}/files/${bad}`, {
        method: 'PUT',
        headers: { Cookie: ownerCookie },
        body: 'bad',
      })
      assert.equal(rPut.status, 400, `expected 400 for PUT ${bad}, got ${rPut.status}`)
      const rGet = await app.request(`/api/artifacts/${withFiles.id}/files/${bad}`, {
        headers: { Cookie: ownerCookie },
      })
      assert.equal(rGet.status, 400, `expected 400 for GET ${bad}, got ${rGet.status}`)
    }

    // 5. Size limits: max 5 MB single file, max 50 MB folder
    const sized = await (await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Size Limits',
        scope: projA.id,
        capabilities: ['files'],
        html: '<html><body>Sizes</body></html>',
      }),
    })).json() as any

    const fiveMb = 5 * 1024 * 1024
    const tooBigFile = Buffer.alloc(fiveMb + 1, 0x61)
    const overFileRes = await app.request(`/api/artifacts/${sized.id}/files/too-big.bin`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/octet-stream' },
      body: tooBigFile,
    })
    assert.equal(overFileRes.status, 413, 'file > 5 MB must be refused with 413')

    const chunk5Mb = Buffer.alloc(fiveMb, 0x62)
    for (let i = 0; i < 10; i++) {
      const r = await app.request(`/api/artifacts/${sized.id}/files/chunk-${i}.bin`, {
        method: 'PUT',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/octet-stream' },
        body: chunk5Mb,
      })
      assert.equal(r.status, 200, `chunk-${i} (5 MB) should succeed within 50 MB folder cap`)
    }
    // Overwriting an existing 5 MB file stays at 50 MB and must succeed
    const overwriteOk = await app.request(`/api/artifacts/${sized.id}/files/chunk-0.bin`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/octet-stream' },
      body: chunk5Mb,
    })
    assert.equal(overwriteOk.status, 200, 'overwriting an existing file must replace its size in folder budget')

    // Adding even 1 more byte pushes folder to 50 MB + 1 -> 413
    const overFolderRes = await app.request(`/api/artifacts/${sized.id}/files/one-byte-over.txt`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'text/plain' },
      body: 'x',
    })
    assert.equal(overFolderRes.status, 413, 'folder > 50 MB must be refused with 413')

    // Clean up large test blobs early
    for (let i = 0; i < 10; i++) {
      await app.request(`/api/artifacts/${sized.id}/files/chunk-${i}.bin`, { method: 'DELETE', headers: { Cookie: ownerCookie } })
    }

    // 6. /a/_bridge.js exposes hub.files.{list, read, write, remove}
    const bridgeText = await (await app.request('/a/_bridge.js')).text()
    assert.match(bridgeText, /files:\s*\{/)
    assert.match(bridgeText, /list:/)
    assert.match(bridgeText, /read:/)
    assert.match(bridgeText, /write:/)
    assert.match(bridgeText, /remove:/)
  })

  it('gates livePlugins to owner, sends one {down: true} when Host is absent, and streams fake plugin watchtower changes', async () => {
    // 1. Non-owners (member and agent) cannot grant livePlugins
    const memberCreate = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
      body: JSON.stringify({
        title: 'Member Live',
        capabilities: ['live'],
        livePlugins: ['lantern'],
        html: '<html><body>m</body></html>',
      }),
    })
    assert.equal(memberCreate.status, 403)

    const agentCreate = await app.request('/api/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentSecret}` },
      body: JSON.stringify({
        title: 'Agent Live',
        capabilities: ['live'],
        livePlugins: ['lantern'],
        html: '<html><body>a</body></html>',
      }),
    })
    assert.equal(agentCreate.status, 403)

    // 2. Owner grants livePlugins via artifact.create / artifact.update
    const created = await core.tools.call('artifact.create', {
      title: 'Lantern Monitor',
      scope: projA.id,
      capabilities: ['live'],
      livePlugins: ['lantern'],
      html: '<html><body><h1>Lantern</h1></body></html>',
    }, { actor: { kind: 'you', id: 'owner1', role: 'owner' } }) as any
    assert.deepEqual(created.livePlugins, ['lantern'])

    // Member (even on a shared project) cannot update livePlugins on an existing artifact
    await app.request(`/api/projects/${projA.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ members: ['member1'] }),
    })
    const memberUpdate = await app.request(`/api/artifacts/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
      body: JSON.stringify({ livePlugins: ['lantern', 'talent'] }),
    })
    assert.equal(memberUpdate.status, 403)

    // Unlisted plugin is refused (403)
    const unlisted = await app.request(`/api/artifacts/${created.id}/live?plugin=other-plugin`, {
      headers: { Cookie: ownerCookie },
    })
    assert.equal(unlisted.status, 403)

    // Mint an artifact pass to test live?plugin over the bridge pass without session cookie
    const pageHtml = await (await app.request(`/a/${created.id}/`, { headers: { Cookie: ownerCookie } })).text()
    const pass = /"t":"([\w-]+)"/.exec(pageHtml)![1]

    // 3. Absent Host -> sends one { down: true } event and stays open until aborted
    delete core.services.host
    const absentCtrl = new AbortController()
    const absentRes = await app.request(`/api/artifacts/${created.id}/live?plugin=lantern&t=${pass}`, {
      signal: absentCtrl.signal,
    })
    assert.equal(absentRes.status, 200)
    assert.equal(absentRes.headers.get('access-control-allow-origin'), '*')
    const absentStream = await readPluginEvents(absentRes, 1, 1500)
    assert.equal(absentStream.events.length, 1)
    assert.equal(absentStream.events[0].down, true)
    assert.equal(absentStream.events[0].plugin, 'lantern')

    // Confirm stream stays open (does not immediately close after the first event)
    let closedEarly = false
    let stayTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      absentStream.reader.read().then((r) => { if (r.done) closedEarly = true }),
      new Promise<void>((resolveWait) => { stayTimer = setTimeout(resolveWait, 120) }),
    ])
    if (stayTimer) clearTimeout(stayTimer)
    assert.equal(closedEarly, false, 'absent-Host live stream must stay open')
    absentCtrl.abort()
    await absentStream.reader.cancel().catch(() => {})

    // 4. Fake plugin via Host + Watchtowers -> streams initial reading and subsequent changes
    let simState = { status: 'ok' as 'ok' | 'warn' | 'down', value: '14ms', detail: '3 active sims' }
    core.watch.add(() => [{
      id: 'lantern-api',
      label: 'Lantern',
      group: 'plugins',
      status: simState.status,
      value: simState.value,
      detail: simState.detail,
      plugin: 'lantern',
    }])
    core.services.host = {
      list: () => [{
        id: 'lantern',
        name: 'Lantern',
        description: 'Fake Lantern plugin',
        kind: 'private',
        tier: 3,
        enabled: true,
        status: simState.status === 'down' ? 'down' : 'ok',
        tools: [],
      }],
    }

    const liveCtrl = new AbortController()
    const liveRes = await app.request(`/api/artifacts/${created.id}/live?plugin=lantern&t=${pass}`, {
      signal: liveCtrl.signal,
    })
    assert.equal(liveRes.status, 200)

    // Change the fake plugin reading shortly after connect so the stream emits a second event.
    const mutateTimer = setTimeout(() => {
      simState = { status: 'warn', value: '410ms', detail: '7 active sims' }
    }, 100)

    const liveStream = await readPluginEvents(liveRes, 2, 2000)
    clearTimeout(mutateTimer)
    liveCtrl.abort()
    await liveStream.reader.cancel().catch(() => {})

    assert.equal(liveStream.events.length, 2, 'should emit initial reading and updated reading when stats change')
    assert.equal(liveStream.events[0].plugin, 'lantern')
    assert.equal(liveStream.events[0].status, 'ok')
    assert.equal(liveStream.events[0].down, false)
    assert.equal(liveStream.events[0].stats['lantern-api'].detail, '3 active sims')

    assert.equal(liveStream.events[1].status, 'warn')
    assert.equal(liveStream.events[1].down, false)
    assert.equal(liveStream.events[1].stats['lantern-api'].value, '410ms')
    assert.equal(liveStream.events[1].stats['lantern-api'].detail, '7 active sims')
  })
})
