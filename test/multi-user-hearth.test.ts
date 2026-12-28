import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(join(tmpdir(), 'miracle-multi-user-hearth-'))
const dataDir = join(tmpRoot, 'data')
const fakeHome = join(tmpRoot, 'home')
mkdirSync(dataDir, { recursive: true })
mkdirSync(fakeHome, { recursive: true })

const prevHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.HOME = fakeHome
delete process.env.MIRACLE_DEV

// Seed a fake host ~/.claude session transcript and ~/.config file to verify non-owners never see host machine files
mkdirSync(join(fakeHome, '.claude', 'projects', 'secret-repo'), { recursive: true })
writeFileSync(
  join(fakeHome, '.claude', 'projects', 'secret-repo', 'sess1.jsonl'),
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'HOST_CLI_SECRET_TRANSCRIPT_TOKEN' } }) + '\n' +
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'Ack host transcript.' } }) + '\n',
)
mkdirSync(join(fakeHome, '.config', 'systemd', 'user'), { recursive: true })
writeFileSync(
  join(fakeHome, '.config', 'systemd', 'user', 'miracle-test.service'),
  '[Unit]\nDescription=HOST_SYSTEMD_SECRET_UNIT\n',
)

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, isOwner, requireActor, requireYou, sigil } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')

const seraph = await import('../server/choir/index.ts')
const { createMockProvider } = await import('../server/choir/providers.ts')
const altar = await import('../server/altar/index.ts')
const trumpet = await import('../server/trumpet/index.ts')
const ladder = await import('../server/ladder/index.ts')
const orison = await import('../server/orison/index.ts')
const scriptorium = await import('../server/scriptorium/index.ts')
const epiphany = await import('../server/epiphany/index.ts')
const related = await import('../server/related/index.ts')
const ophanim = await import('../server/ophanim/index.ts')
const voice = await import('../server/voice/index.ts')
const host = await import('../server/host/index.ts')
const vigil = await import('../server/vigil/index.ts')
const automations = await import('../server/automations/index.ts')
const hearth = await import('../server/hearth/index.ts')
const pulse = await import('../server/pulse/index.ts')

const app = new Hono()
const core = makeCore(app)

app.onError((err, c) => {
  const status = err instanceof ToolError || err instanceof AuthError || err instanceof SettingError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})

const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
app.use('/a/*', requireActor)
app.use('/plugins/*', requireActor)
mountAuth(app)

app.get('/api/me', (c) =>
  c.json({ user: sigil.user(c) ?? undefined, actor: c.get('actor'), host: 'hubpc', version: '0.1.0', dev: false }),
)

const PERSONAL_TOOL_PLUGINS = new Set([
  'orison', 'scriptorium', 'epiphany', 'related', 'pulse', 'gather', 'whisper', 'altar', 'hearth',
])
function canUseTool(tool: { name: string; plugin: string; gated?: boolean }, actor: any): boolean {
  if (isOwner(actor) || actor.kind === 'system') return true
  if (tool.gated) return false
  if (actor.kind === 'you') {
    if (PERSONAL_TOOL_PLUGINS.has(tool.plugin)) return true
    if ((tool.plugin === 'ladder' || tool.plugin === 'ophanim') && (core.services.ladder?.list?.(actor)?.length ?? 0) > 0) return true
    return false
  }
  return true
}
const hears = (e: any, actor: any): boolean => {
  const audience = e.data?.audience
  if (Array.isArray(audience) && actor.kind === 'you') {
    return audience.some((a: any) => String(a).toLowerCase() === actor.id.toLowerCase())
  }
  if (e.type === 'conv.message' && core.services.voice?.hears) return Boolean(core.services.voice.hears(e, actor))
  if (typeof e.data?.note === 'string' && core.services.orison?.hears) return Boolean(core.services.orison.hears(e, actor))
  if (e.type.startsWith('artifact.') && core.services.epiphany?.hears) return Boolean(core.services.epiphany.hears(e, actor))
  if (e.type.startsWith('library.') && core.services.scriptorium?.hears) return Boolean(core.services.scriptorium.hears(e, actor))
  if (e.type.startsWith('petition.') && core.services.altar?.hears) return Boolean(core.services.altar.hears(e, actor))
  if (e.type.startsWith('hearth.') && core.services.hearth?.hears) return Boolean(core.services.hearth.hears(e, actor))
  if (isOwner(actor) || actor.kind !== 'you') return true
  return false
}
core.services.scrollHears = hears
core.services.canUseTool = canUseTool

app.get('/api/scroll', (c) => {
  const actor = c.get('actor')
  return c.json(core.scroll.query({ limit: 200 }).filter((e) => hears(e, actor)))
})
app.get('/api/settings', (c) => c.json(isOwner(c.get('actor')) ? core.settings.groups() : []))
app.patch('/api/settings', requireYou, async (c) => c.json(core.settings.groups()))
app.get('/api/watchtowers', async (c) => c.json(isOwner(c.get('actor')) ? await core.watch.all() : []))
app.get('/api/tools', (c) => c.json(core.tools.list().filter((t) => canUseTool(t, c.get('actor')))))
app.post('/api/tools/:name/call', async (c) => {
  const actor = c.get('actor')
  const name = c.req.param('name')
  const def = core.tools.get(name)
  if (def && !canUseTool(def, actor)) throw new ToolError('Only an owner may use system infrastructure tools.', 403)
  const body = await c.req.json().catch(() => ({}))
  const out = await core.tools.call(name, body.input ?? body, { actor, project: body.project, errand: body.errand })
  return c.json({ result: out ?? null })
})

const PASS = 'a-very-good-household-secret'
let ashCookie = ''
let wrenCookie = ''
let projectId = ''

async function call(cookie: string | undefined, method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...extraHeaders }
  let payload: BodyInit | undefined
  if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    payload = body as any
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await app.request(path, { method, headers, body: payload })
  const text = await r.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return {
    status: r.status,
    json,
    text,
    cookie: r.headers.get('set-cookie')?.split(';')[0],
  }
}

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('Timed out in waitUntil')
}

before(async () => {
  seraph.register(core, { provider: createMockProvider(), disablePolling: true })
  altar.register(core)
  trumpet.register(core)
  ladder.register(core)
  orison.register(core)
  epiphany.register(core)
  core.settings.set('epiphany.renderCheck', false, { kind: 'you', id: 'ash', role: 'owner' })
  scriptorium.register(core)
  related.register(core)
  ophanim.register(core)
  voice.register(core)
  const emptyPlugins = join(tmpRoot, 'plugins')
  mkdirSync(emptyPlugins, { recursive: true })
  await host.register(core, { pluginsDir: emptyPlugins })
  vigil.register(core)
  automations.register(core)
  hearth.register(core)
  pulse.register(core)

  // Setup owner (Ash) and partner (Wren, member)
  const setup = await call(undefined, 'POST', '/api/auth/setup', { username: 'ash', name: 'Ash', password: PASS })
  assert.equal(setup.status, 200)
  ashCookie = setup.cookie!

  const addWren = await call(ashCookie, 'POST', '/api/users', {
    username: 'wren',
    name: 'Wren',
    role: 'member',
    password: PASS,
    color: 'rose',
    about: 'Keeper of the garden',
  })
  assert.equal(addWren.status, 200)
  assert.equal(addWren.json.color, 'rose')

  const loginWren = await call(undefined, 'POST', '/api/auth/login', { username: 'wren', password: PASS })
  assert.equal(loginWren.status, 200)
  wrenCookie = loginWren.cookie!

  // Register an owner-only project
  const repoDir = join(tmpRoot, 'owner-repo')
  mkdirSync(join(repoDir, 'docs'), { recursive: true })
  writeFileSync(join(repoDir, 'docs', 'architecture.md'), '# Secret Repo Architecture\n\nOWNER_PROJECT_ARCH_SECRET.\n')
  const regProj = await call(ashCookie, 'POST', '/api/projects', { path: repoDir, name: 'Secret Repo' })
  assert.equal(regProj.status, 201)
  projectId = regProj.json.id
})

after(async () => {
  await core.services.host?.close?.()
  core.services.ladder?.closeWatchers?.()
  core.services.voice?.dispose?.()
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('Multi-user profile, phone capture tokens, and infrastructure gating', () => {
  it('supports self-service profile updates and personal phone capture tokens isolated to each user', async () => {
    // Non-owner cannot manage all users
    assert.equal((await call(wrenCookie, 'GET', '/api/users')).status, 403)

    // Wren updates her own profile and status line
    const prof = await call(wrenCookie, 'PATCH', '/api/auth/profile', {
      name: 'Wren S.',
      about: 'Botanist & reader',
      color: 'sage',
      statusText: 'At the greenhouse',
    })
    assert.equal(prof.status, 200)
    assert.equal(prof.json.name, 'Wren S.')
    assert.equal(prof.json.color, 'sage')
    assert.equal(prof.json.statusText, 'At the greenhouse')
    assert.ok(prof.json.statusAt)

    // Wren creates a personal phone capture key and captures a note via POST /api/capture
    const tok = await call(wrenCookie, 'POST', '/api/auth/tokens', { name: 'Wren iPhone' })
    assert.equal(tok.status, 201)
    assert.ok(tok.json.secret)

    // Ash cannot see Wren's personal token in her list and Wren cannot see /api/sigil/tokens
    assert.equal((await call(wrenCookie, 'GET', '/api/sigil/tokens')).status, 403)
    const wrenTokens = await call(wrenCookie, 'GET', '/api/auth/tokens')
    assert.equal(wrenTokens.json.length, 1)

    const cap = await call(
      undefined,
      'POST',
      '/api/capture',
      { text: 'Buy heirloom tomato seeds WREN_PHONE_CAPTURE_SECRET' },
      { authorization: `Bearer ${tok.json.secret}` },
    )
    assert.equal(cap.status, 201)

    // Captured note belongs strictly to Wren, invisible to Ash!
    const wrenNotes = (await call(wrenCookie, 'GET', '/api/notes')).json
    assert.ok(wrenNotes.some((n: any) => n.id === cap.json.id && n.owner === 'wren'))
    assert.equal((await call(ashCookie, 'GET', `/api/notes/${cap.json.id}`)).status, 404)

    // Revoking personal token disables capture with it
    assert.equal((await call(wrenCookie, 'DELETE', `/api/auth/tokens/${tok.json.id}`)).status, 200)
    const afterRevoke = await call(
      undefined,
      'POST',
      '/api/capture',
      { text: 'Should fail' },
      { authorization: `Bearer ${tok.json.secret}` },
    )
    assert.equal(afterRevoke.status, 401)
  })

  it('hides deeper system infrastructure routes and tools from non-owner members', async () => {
    for (const [method, path] of [
      ['GET', '/api/vigil'],
      ['GET', '/api/workers'],
      ['GET', '/api/automations'],
      ['GET', '/api/automations/hooks'],
      ['GET', '/api/choir/seraph/providers'],
      ['PUT', '/api/choir/seraph/token'],
      ['GET', '/api/choir/spend'],
      ['GET', '/api/costs'],
      ['POST', '/api/plugins/reload'],
      ['GET', '/api/shares/tunnel'],
      ['PUT', '/api/shares/tunnel'],
      ['POST', '/api/pulse/brief'],
    ] as const) {
      const res = await call(wrenCookie, method, path)
      assert.equal(res.status, 403, `Expected 403 for member on ${method} ${path}, got ${res.status}`)
    }

    // /api/vigil/here remains open so presence tracking does not error
    assert.equal((await call(wrenCookie, 'POST', '/api/vigil/here')).status, 200)

    // Redacted / empty system state for non-owners
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/shares')).json, [])
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/plugins')).json, [])
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/settings')).json, [])
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/watchtowers')).json, [])
    const seraphForWren = (await call(wrenCookie, 'GET', '/api/choir')).json
    assert.deepEqual(seraphForWren.models, [])
    assert.equal(seraphForWren.today.cloudUsd, 0)

    // Unshared projects & errands stay invisible
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/projects')).json, [])
    assert.equal((await call(wrenCookie, 'GET', `/api/projects/${projectId}`)).status, 403)
    assert.deepEqual((await call(wrenCookie, 'GET', '/api/errands')).json, [])

    // Tools list hides system/project tools from Wren while keeping personal & Hearth tools
    const wrenTools = (await call(wrenCookie, 'GET', '/api/tools')).json.map((t: any) => t.name)
    assert.ok(wrenTools.includes('orison.create'))
    assert.ok(wrenTools.includes('lector.search'))
    assert.ok(wrenTools.includes('hearth.ask'))
    assert.ok(!wrenTools.includes('vigil.run'))
    assert.ok(!wrenTools.includes('automation.list'))
    assert.ok(!wrenTools.includes('plan.create'))
    assert.equal((await call(wrenCookie, 'POST', '/api/tools/automation.list/call', {})).status, 403)
    assert.equal((await call(wrenCookie, 'POST', '/api/tools/plan.create/call', {})).status, 403)
  })
})

describe('Per-user isolation across Scriptorium, Orison attachments, Voice, Epiphany, Remembrance, Pulse & Related', () => {
  let ashFileId = ''
  let wrenFileId = ''

  it('isolates Scriptorium shelves, files, notes, memories, configs, and transcripts per user, plus sharing & Marginalia', async () => {
    // Personal Hub Remembrance for Ash vs Wren
    assert.equal((await call(ashCookie, 'PUT', '/api/remembrance/prefs', { body: 'ASH_PRIVATE_REMEMBRANCE_FACT' })).status, 200)
    assert.equal((await call(wrenCookie, 'PUT', '/api/remembrance/prefs', { body: 'WREN_PRIVATE_REMEMBRANCE_FACT' })).status, 200)

    assert.match(JSON.stringify((await call(ashCookie, 'GET', '/api/remembrance')).json), /ASH_PRIVATE_REMEMBRANCE_FACT/)
    assert.doesNotMatch(JSON.stringify((await call(ashCookie, 'GET', '/api/remembrance')).json), /WREN_PRIVATE_REMEMBRANCE_FACT/)
    assert.match(JSON.stringify((await call(wrenCookie, 'GET', '/api/remembrance')).json), /WREN_PRIVATE_REMEMBRANCE_FACT/)
    assert.doesNotMatch(JSON.stringify((await call(wrenCookie, 'GET', '/api/remembrance')).json), /ASH_PRIVATE_REMEMBRANCE_FACT/)

    // Reference notes (kind: 'note') indexed into Scriptorium
    await call(ashCookie, 'POST', '/api/notes', { kind: 'note', title: 'Ash Ref', body: 'ASH_REFERENCE_SECRET_WORD' })
    await call(wrenCookie, 'POST', '/api/notes', { kind: 'note', title: 'Wren Ref', body: 'WREN_REFERENCE_SECRET_WORD' })

    // Personal uploaded Scriptorium shelf files
    const af = await call(ashCookie, 'POST', '/api/library/files', {
      title: 'Ash Workshop Notes',
      folder: 'Workshop',
      content: '# Workshop\n\nASH_SHELF_FILE_SECRET mortise and tenon.',
    })
    assert.equal(af.status, 201)
    ashFileId = af.json.id

    const rf = await call(wrenCookie, 'POST', '/api/library/files', {
      title: 'Wren Sourdough Formula',
      folder: 'Recipes',
      content: '# Sourdough\n\nWREN_SHELF_FILE_SECRET 78% hydration.',
    })
    assert.equal(rf.status, 201)
    wrenFileId = rf.json.id

    await call(ashCookie, 'POST', '/api/library/reindex')

    // Verify Ash sees his file, ref note, project, host CLI session & systemd unit, and NEVER Wren's!
    for (const secret of ['ASH_SHELF_FILE_SECRET', 'ASH_REFERENCE_SECRET_WORD', 'ASH_PRIVATE_REMEMBRANCE_FACT', 'OWNER_PROJECT_ARCH_SECRET', 'HOST_CLI_SECRET_TRANSCRIPT_TOKEN']) {
      const hits = (await call(ashCookie, 'GET', `/api/library/search?q=${secret}`)).json
      assert.ok(hits.length >= 1, `Ash should find ${secret} in Scriptorium`)
    }
    for (const secret of ['WREN_SHELF_FILE_SECRET', 'WREN_REFERENCE_SECRET_WORD', 'WREN_PRIVATE_REMEMBRANCE_FACT']) {
      const hits = (await call(ashCookie, 'GET', `/api/library/search?q=${secret}`)).json
      assert.equal(hits.length, 0, `Ash must NOT find Wren's ${secret}`)
    }
    assert.equal((await call(ashCookie, 'GET', `/api/library/docs/${encodeURIComponent(wrenFileId)}`)).status, 404)

    // Verify Wren sees her file, ref note & memory, and NEVER Ash's files, project, configs, or host CLI sessions!
    for (const secret of ['WREN_SHELF_FILE_SECRET', 'WREN_REFERENCE_SECRET_WORD', 'WREN_PRIVATE_REMEMBRANCE_FACT']) {
      const hits = (await call(wrenCookie, 'GET', `/api/library/search?q=${secret}`)).json
      assert.ok(hits.length >= 1, `Wren should find ${secret} in Scriptorium`)
    }
    for (const secret of ['ASH_SHELF_FILE_SECRET', 'ASH_REFERENCE_SECRET_WORD', 'ASH_PRIVATE_REMEMBRANCE_FACT', 'OWNER_PROJECT_ARCH_SECRET', 'HOST_CLI_SECRET_TRANSCRIPT_TOKEN', 'HOST_SYSTEMD_SECRET_UNIT']) {
      const hits = (await call(wrenCookie, 'GET', `/api/library/search?q=${secret}`)).json
      assert.equal(hits.length, 0, `Wren must NOT find Ash's/host's ${secret}`)
    }
    assert.equal((await call(wrenCookie, 'GET', `/api/library/docs/${encodeURIComponent(ashFileId)}`)).status, 404)
    assert.equal((await call(wrenCookie, 'GET', `/api/library/docs/${encodeURIComponent(ashFileId)}/marginalia`)).status, 404)

    // Wren shares her Sourdough book with Ash (can: 'edit')
    const shareRes = await call(wrenCookie, 'PUT', `/api/library/docs/${encodeURIComponent(wrenFileId)}/share`, {
      people: [{ with: 'ash', can: 'edit' }],
    })
    assert.equal(shareRes.status, 200)
    assert.equal(shareRes.json.shared[0].with, 'ash')

    // Now Ash can read, search, edit, and exchange Marginalia with Wren on the shared book!
    const ashReadsShared = await call(ashCookie, 'GET', `/api/library/docs/${encodeURIComponent(wrenFileId)}`)
    assert.equal(ashReadsShared.status, 200)
    assert.equal(ashReadsShared.json.access, 'edit')

    const ashStacks = (await call(ashCookie, 'GET', '/api/library/stacks')).json
    const filesWing = ashStacks.wings.find((w: any) => w.kind === 'files')
    assert.ok(filesWing?.shelves.some((s: any) => s.id === 'files:shared'))

    const m1 = await call(ashCookie, 'POST', `/api/library/docs/${encodeURIComponent(wrenFileId)}/marginalia`, {
      heading: 'Sourdough',
      quote: '78% hydration',
      body: 'Tried 80% with bread flour — worked great!',
    })
    assert.equal(m1.status, 201)

    const m2 = await call(wrenCookie, 'POST', `/api/library/docs/${encodeURIComponent(wrenFileId)}/marginalia`, {
      body: 'Ooh let us do that this Saturday!',
    })
    assert.equal(m2.status, 201)

    const margins = (await call(wrenCookie, 'GET', `/api/library/docs/${encodeURIComponent(wrenFileId)}/marginalia`)).json
    assert.equal(margins.length, 2)
    assert.equal(margins[0].author, 'ash')
    assert.equal(margins[1].author, 'wren')
  })

  it('protects Orison uploaded attachments per note/user ownership', async () => {
    const upload = await call(
      wrenCookie,
      'POST',
      '/api/notes/files',
      Buffer.from('PRIVATE_ATTACHMENT_BYTES'),
      { 'content-type': 'text/plain' },
    )
    assert.equal(upload.status, 201)
    const fileUrl = upload.json.url as string

    const privNote = await call(wrenCookie, 'POST', '/api/notes', {
      title: 'Private attachment note',
      body: `See [file](${fileUrl})`,
    })
    assert.equal(privNote.status, 201)

    // Wren can read her file; Ash gets 404 until the note referencing it is shared with him
    assert.equal((await call(wrenCookie, 'GET', fileUrl)).status, 200)
    assert.equal((await call(ashCookie, 'GET', fileUrl)).status, 404)

    await call(wrenCookie, 'PUT', `/api/notes/${privNote.json.id}/share`, {
      people: [{ with: 'ash', can: 'view' }],
    })
    assert.equal((await call(ashCookie, 'GET', fileUrl)).status, 200)
  })

  it('gives each user their own private Voice conversation and blocks cross-user Voice/Senior access', async () => {
    const aSay = await call(ashCookie, 'POST', '/api/conversations/voice/messages', { text: 'ASH_PRIVATE_VOICE_MSG' })
    assert.equal(aSay.status, 201)
    const rSay = await call(wrenCookie, 'POST', '/api/conversations/voice/messages', { text: 'WREN_PRIVATE_VOICE_MSG' })
    assert.equal(rSay.status, 201)

    await waitUntil(() =>
      core.services.voice.messages('voice').some((m: any) => m.role === 'coordinator') &&
      core.services.voice.messages('voice:wren').some((m: any) => m.role === 'coordinator'),
    )

    const aMsgs = (await call(ashCookie, 'GET', '/api/conversations/voice/messages')).json
    const rMsgs = (await call(wrenCookie, 'GET', '/api/conversations/voice/messages')).json
    assert.ok(aMsgs.some((m: any) => m.text.includes('ASH_PRIVATE_VOICE_MSG')))
    assert.ok(!aMsgs.some((m: any) => m.text.includes('WREN_PRIVATE_VOICE_MSG')))
    assert.ok(rMsgs.some((m: any) => m.text.includes('WREN_PRIVATE_VOICE_MSG')))
    assert.ok(!rMsgs.some((m: any) => m.text.includes('ASH_PRIVATE_VOICE_MSG')))

    // Cross-user direct conv IDs and unshared project Seniors return 404
    assert.equal((await call(ashCookie, 'GET', `/api/conversations/${encodeURIComponent('voice:wren')}/messages`)).status, 404)
    assert.equal((await call(wrenCookie, 'GET', `/api/conversations/${encodeURIComponent('voice:ash')}/messages`)).status, 404)
    assert.equal((await call(wrenCookie, 'GET', `/api/conversations/${encodeURIComponent(`senior:${projectId}`)}/messages`)).status, 404)

    const rConvs = (await call(wrenCookie, 'GET', '/api/conversations')).json
    assert.deepEqual(rConvs.map((c: any) => c.id), ['voice'])

    // Scroll feed only shows each user their own Voice messages
    const rScroll = (await call(wrenCookie, 'GET', '/api/scroll')).json
    assert.ok(!JSON.stringify(rScroll).includes('ASH_PRIVATE_VOICE_MSG'))
  })

  it('isolates Epiphany artifacts per user, supports in-hub partner sharing, and isolates Pulse & Related', async () => {
    const aArt = await call(ashCookie, 'POST', '/api/artifacts', {
      title: 'Ash Private Tax Sheet',
      html: '<html><body><h1>ASH_TAX_ARTIFACT_SECRET</h1></body></html>',
    })
    assert.equal(aArt.status, 201)

    const rArt = await call(wrenCookie, 'POST', '/api/artifacts', {
      title: 'Wren Autumn Trip',
      html: '<html><body><h1>WREN_TRIP_ARTIFACT_SECRET</h1></body></html>',
    })
    assert.equal(rArt.status, 201)

    // Unshared artifacts are invisible across users
    assert.equal((await call(wrenCookie, 'GET', `/api/artifacts/${aArt.json.id}`)).status, 404)
    assert.equal((await call(wrenCookie, 'GET', `/a/${aArt.json.id}/`)).status, 404)
    assert.equal((await call(ashCookie, 'GET', `/api/artifacts/${rArt.json.id}`)).status, 404)
    assert.equal((await call(ashCookie, 'GET', `/a/${rArt.json.id}/`)).status, 404)

    // Non-owner cannot open public Cloudflare tunnel share
    assert.equal((await call(wrenCookie, 'POST', `/api/artifacts/${rArt.json.id}/share`, {})).status, 403)

    // Wren shares her Trip page with Ash in-hub (view-only)
    const shared = await call(wrenCookie, 'PUT', `/api/artifacts/${rArt.json.id}/people`, {
      people: [{ with: 'ash', can: 'view' }],
    })
    assert.equal(shared.status, 200)
    assert.equal((await call(ashCookie, 'GET', `/api/artifacts/${rArt.json.id}`)).json.access, 'view')
    assert.equal((await call(ashCookie, 'GET', `/a/${rArt.json.id}/`)).status, 200)
    assert.equal((await call(ashCookie, 'PUT', `/api/artifacts/${rArt.json.id}`, { html: '<html><body>hack</body></html>' })).status, 403)

    // Pulse daily focus is isolated per user
    await call(ashCookie, 'POST', '/api/pulse/focus', { items: ['Ash focus item'] })
    await call(wrenCookie, 'POST', '/api/pulse/focus', { items: ['Wren focus item'] })
    assert.equal((await call(ashCookie, 'GET', '/api/pulse')).json.focus[0].text, 'Ash focus item')
    assert.equal((await call(wrenCookie, 'GET', '/api/pulse')).json.focus[0].text, 'Wren focus item')

    // Pulse omnisearch never leaks across users
    const rOmni = (await call(wrenCookie, 'GET', '/api/pulse/search?q=ASH_')).json
    assert.equal(rOmni.items.length, 0)
    const aOmni = (await call(ashCookie, 'GET', '/api/pulse/search?q=WREN_PRIVATE_REMEMBRANCE_FACT')).json
    assert.equal(aOmni.items.length, 0)
  })
})

describe('Hearth: two-person household Concords, Time-Locked Parcels, Shared Baskets, Turns & Sparks', () => {
  it('enforces strict double-blind ballots on open Concords, reveals overlap on seal, and draws lots on split', async () => {
    const cnc = await call(wrenCookie, 'POST', '/api/hearth/asks', {
      kind: 'concord',
      question: 'Where to go for anniversary dinner?',
      options: ['Oyster bar', 'Wood-fired Italian', 'French bistro'],
      myVote: { primary: 1, also: [2] },
    })
    assert.equal(cnc.status, 201)
    assert.equal(cnc.json.state, 'open')

    // While open, Ash sees that Wren voted, but her ballot choices are strictly withheld!
    const ashViewOpen = (await call(ashCookie, 'GET', '/api/hearth')).json
    const openCard = ashViewOpen.asks.find((a: any) => a.id === cnc.json.id)
    assert.ok(openCard)
    assert.deepEqual(openCard.voted, ['wren'])
    assert.equal(openCard.votes, undefined, 'partner ballot must remain secret until both keys turn')
    assert.equal(openCard.myVote, undefined)

    // Ash turns his key -> Concord seals and reveals overlap on option 2 or 1!
    const sealed = await call(ashCookie, 'POST', `/api/hearth/asks/${cnc.json.id}/vote`, {
      primary: 2,
      also: [1],
    })
    assert.equal(sealed.status, 200)
    assert.equal(sealed.json.state, 'sealed')
    assert.equal(sealed.json.outcome.kind, 'overlap')
    assert.ok(sealed.json.votes.wren && sealed.json.votes.ash)

    // Split Concord + drawing lots
    const splitCnc = await call(ashCookie, 'POST', '/api/hearth/asks', {
      kind: 'concord',
      question: 'Movie tonight?',
      options: ['Noir thriller', 'Studio Ghibli'],
      myVote: { primary: 0, also: [] },
    })
    const afterSplit = await call(wrenCookie, 'POST', `/api/hearth/asks/${splitCnc.json.id}/vote`, {
      primary: 1,
      also: [],
    })
    assert.equal(afterSplit.json.state, 'sealed')
    assert.equal(afterSplit.json.outcome.kind, 'split')

    const drawn = await call(wrenCookie, 'POST', `/api/hearth/asks/${splitCnc.json.id}/draw`)
    assert.equal(drawn.status, 200)
    assert.equal(drawn.json.outcome.kind, 'drawn')
    assert.ok(drawn.json.outcome.winner === 0 || drawn.json.outcome.winner === 1)
  })

  it('withholds body and ref on time-locked Parcels until unlockAt, auto-shares attached notes, and records reactions', async () => {
    const future = new Date(Date.now() + 3600_000).toISOString()
    const locked = await call(ashCookie, 'POST', '/api/hearth/parcels', {
      title: 'Open tomorrow morning',
      body: 'LOCKED_PARCEL_SURPRISE_BODY',
      unlockAt: future,
    })
    assert.equal(locked.status, 201)
    assert.equal(locked.json.locked, true)
    assert.equal(locked.json.body, undefined, 'server must withhold locked parcel body')

    // Recipient cannot peek via GET /api/hearth, POST .../open (423), or Omnisearch!
    const rHearth = (await call(wrenCookie, 'GET', '/api/hearth')).json
    const rLocked = rHearth.parcels.find((p: any) => p.id === locked.json.id)
    assert.equal(rLocked.locked, true)
    assert.equal(rLocked.body, undefined)
    assert.equal((await call(wrenCookie, 'POST', `/api/hearth/parcels/${locked.json.id}/open`)).status, 423)
    assert.equal((await call(wrenCookie, 'GET', '/api/pulse/search?q=LOCKED_PARCEL_SURPRISE_BODY')).json.items.length, 0)

    // Unlocked Parcel with an attached private note auto-shares that note with Wren, opens, and reacts
    const poemNote = await call(ashCookie, 'POST', '/api/notes', {
      title: 'Poem for Wren',
      body: 'Two lamps on one table.',
    })
    const readyParcel = await call(ashCookie, 'POST', '/api/hearth/parcels', {
      title: 'Wrote this for you',
      body: 'Thought of you this afternoon.',
      kind: 'note',
      ref: { kind: 'note', id: poemNote.json.id, title: poemNote.json.title },
    })
    assert.equal(readyParcel.status, 201)
    assert.equal(readyParcel.json.locked, false)

    // Wren can now read the attached note, break the parcel's wax seal, and react!
    assert.equal((await call(wrenCookie, 'GET', `/api/notes/${poemNote.json.id}`)).status, 200)
    const opened = await call(wrenCookie, 'POST', `/api/hearth/parcels/${readyParcel.json.id}/open`)
    assert.equal(opened.status, 200)
    assert.ok(opened.json.openedAt)
    assert.equal(opened.json.body, 'Thought of you this afternoon.')

    const reacted = await call(wrenCookie, 'POST', `/api/hearth/parcels/${readyParcel.json.id}/react`, {
      reaction: 'Made my day',
    })
    assert.equal(reacted.status, 200)
    assert.equal(reacted.json.reaction, 'Made my day')
  })

  it('coordinates Shared Baskets, Whose Turn rituals, and gentle Sparks between partners', async () => {
    // Shared Basket
    const list = await call(wrenCookie, 'POST', '/api/hearth/lists', {
      title: 'Saturday Market',
      items: ['Peaches', 'Sourdough'],
    })
    assert.equal(list.status, 201)
    assert.equal(list.json.items.length, 2)

    const added = await call(ashCookie, 'POST', `/api/hearth/lists/${list.json.id}/items`, { text: 'Coffee beans' })
    assert.equal(added.status, 201)
    assert.equal(added.json.text, 'Coffee beans')

    const peachesId = list.json.items[0].id
    const checked = await call(ashCookie, 'PATCH', `/api/hearth/lists/${list.json.id}/items/${peachesId}`, { done: true })
    assert.equal(checked.json.doneBy, 'ash')

    const cleared = await call(wrenCookie, 'POST', `/api/hearth/lists/${list.json.id}/clear-done`)
    assert.equal(cleared.json.removed, 1)
    const afterClear = (await call(wrenCookie, 'GET', '/api/hearth')).json.lists.find((l: any) => l.id === list.json.id)
    assert.equal(afterClear.items.length, 2)

    // Whose Turn alternating ritual
    const turn = await call(ashCookie, 'POST', '/api/hearth/turns', { title: 'Morning coffee' })
    assert.equal(turn.status, 201)
    const t1 = await call(ashCookie, 'POST', `/api/hearth/turns/${turn.json.id}/take`, { note: 'Chemex batch' })
    assert.equal(t1.json.lastBy, 'ash')
    assert.equal(t1.json.nextUp, 'wren')
    const t2 = await call(wrenCookie, 'POST', `/api/hearth/turns/${turn.json.id}/take`, { note: 'Oat lattes' })
    assert.equal(t2.json.lastBy, 'wren')
    assert.equal(t2.json.nextUp, 'ash')

    // Sparks
    const spark = await call(ashCookie, 'POST', '/api/hearth/sparks', { kind: 'warmth', message: 'Thinking of you ♥' })
    assert.equal(spark.status, 201)
    const beforeSeen = (await call(wrenCookie, 'GET', '/api/hearth')).json
    assert.equal(beforeSeen.sparks.filter((s: any) => !s.seenAt).length, 1)
    await call(wrenCookie, 'POST', '/api/hearth/sparks/seen')
    const afterSeen = (await call(wrenCookie, 'GET', '/api/hearth')).json
    assert.equal(afterSeen.sparks.filter((s: any) => !s.seenAt).length, 0)
  })
})
