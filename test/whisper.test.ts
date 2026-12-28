import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-whisper-'))
const binNoFfmpeg = mkdtempSync(join(tmpdir(), 'miracle-whisper-bin-'))
const binWithFfmpeg = mkdtempSync(join(tmpdir(), 'miracle-whisper-binff-'))
const emptyBin = mkdtempSync(join(tmpdir(), 'miracle-whisper-empty-'))

process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'
process.env.TALENT_URL = ''
process.env.LLAMA_URL = ''

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { AuthError, requireActor, sigil } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const orison = await import('../server/orison/index.ts')
const vigilMod = await import('../server/vigil/index.ts')
const whisperMod = await import('../server/whisper/index.ts')

// Create fake GGML model file.
const fakeModelPath = join(dataDir, 'ggml-base.en.bin')
writeFileSync(fakeModelPath, 'FAKE-GGML-MODEL', 'utf8')

// Create fake whisper-cli executable node script on PATH (verifies --help flags and outputs transcript).
function writeExecutable(dir: string, name: string, source: string): string {
  const full = join(dir, name)
  writeFileSync(full, source, 'utf8')
  chmodSync(full, 0o755)
  return full
}

const fakeWhisperScript = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('whisper-cli usage: whisper-cli [options]')
  console.log('  -m FNAME, --model FNAME     model path')
  console.log('  -f FNAME, --file FNAME      input WAV audio file')
  console.log('  -nt, --no-timestamps        do not print timestamps')
  process.exit(0)
}
const mIdx = args.indexOf('-m')
const fIdx = args.indexOf('-f')
const hasNt = args.includes('-nt')
if (mIdx < 0 || !args[mIdx + 1] || !fs.existsSync(args[mIdx + 1])) {
  console.error('missing or invalid -m model')
  process.exit(2)
}
if (fIdx < 0 || !args[fIdx + 1] || !fs.existsSync(args[fIdx + 1])) {
  console.error('missing or invalid -f audio')
  process.exit(2)
}
if (!hasNt) {
  console.error('expected -nt flag verified from --help')
  process.exit(3)
}
const audioPath = args[fIdx + 1]
if (!audioPath.endsWith('.wav')) {
  console.error('unsupported audio format: only .wav supported')
  process.exit(4)
}
const content = fs.readFileSync(audioPath, 'utf8').trim()
console.log('Binary transcript: ' + (content || 'hello from fake binary'))
`

const fakeFfmpegScript = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const iIdx = args.indexOf('-i')
const arIdx = args.indexOf('-ar')
const acIdx = args.indexOf('-ac')
const out = args[args.length - 1]
if (iIdx < 0 || arIdx < 0 || args[arIdx + 1] !== '16000' || acIdx < 0 || args[acIdx + 1] !== '1' || !out) {
  console.error('unexpected ffmpeg args: ' + args.join(' '))
  process.exit(2)
}
const input = fs.readFileSync(args[iIdx + 1], 'utf8').trim()
fs.writeFileSync(out, 'converted-16khz:' + input, 'utf8')
`

writeExecutable(binNoFfmpeg, 'whisper-cli', fakeWhisperScript)
writeExecutable(binWithFfmpeg, 'whisper-cli', fakeWhisperScript)
writeExecutable(binWithFfmpeg, 'ffmpeg', fakeFfmpegScript)

// Helper to start an ephemeral local HTTP server on 127.0.0.1:0.
async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as { port: number }
  return {
    server,
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
  return Buffer.concat(chunks).toString('utf8')
}

// Build real Hono app + core + orison + vigil.
const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError || err instanceof AuthError || err instanceof SettingError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', requireActor)
const core = makeCore(app)

// Track Seraph state and ensure quick lookup never calls core.choir.complete.
let seraphCurrent: { lane: 'you' | 'errands' | 'vigil'; label: string; startedAt: string } | undefined
let seraphCompleteCalls = 0
core.choir = {
  complete: async () => {
    seraphCompleteCalls++
    throw new Error('seraph.complete should not be called by whisper/lookup')
  },
  state: () => ({
    provider: 'llama.cpp',
    reachable: true,
    models: [{ id: 'local-model', role: 'small', loaded: true }],
    queue: { you: 0, errands: 0, vigil: 0 },
    current: seraphCurrent,
    today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 },
  }),
}

orison.register(core)
const vigil = vigilMod.register(core, { timer: false })

// Test accounts: owner, member, viewer, agent.
const ownerUser = sigil.users.create({ username: 'ash', name: 'Ash', role: 'owner', password: 'owner-password-123', tailscaleLogin: 'ash@ts', trustTailnet: true })
const memberUser = sigil.users.create({ username: 'sam', name: 'Sam', role: 'member', password: 'member-password-123', tailscaleLogin: 'sam@ts', trustTailnet: true })
const viewerUser = sigil.users.create({ username: 'guest', name: 'Guest', role: 'viewer', password: 'viewer-password-123', tailscaleLogin: 'guest@ts', trustTailnet: true })
const agentToken = sigil.issue('agt1', 'Test Agent')

const ownerHeaders = { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'application/json' }
const memberHeaders = { 'tailscale-user-login': memberUser.tailscaleLogin!, 'content-type': 'application/json' }
const viewerHeaders = { 'tailscale-user-login': viewerUser.tailscaleLogin!, 'content-type': 'application/json' }
const agentHeaders = { authorization: `Bearer ${agentToken}`, 'content-type': 'application/json' }
const ownerActor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

// Controllable lookup fetch & DNS for quick lookup tests; passes through 127.0.0.1 for fake whisper/talent servers.
const lookupFetchLog: string[] = []
let lookupFetchHandler: ((url: string) => Response | Promise<Response>) | null = null
let dnsResolver: (host: string) => Promise<string[]> = async () => ['93.184.216.34']

const testFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) {
    return fetch(input, init)
  }
  lookupFetchLog.push(url)
  if (!lookupFetchHandler) return new Response('not mocked', { status: 404 })
  return lookupFetchHandler(url)
}

// Mount whisper once on the main app (initial PATH empty; settings updated per test).
const whisper = whisperMod.register(core, {
  fetch: testFetch,
  lookup: (host) => dnsResolver(host),
  pathEnv: emptyBin,
  talentUrl: '',
  gpuPollMs: 25,
  gpuWaitMs: 1_500,
})

// Helper to test detection with custom PATH/talentUrl directly via detectEngine without re-mounting routes.
const { detectEngine } = await import('../server/whisper/engine.ts')

const serversToClose: (() => Promise<void>)[] = []

after(async () => {
  whisper.dispose()
  for (const close of serversToClose) await close()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(binNoFfmpeg, { recursive: true, force: true })
  rmSync(binWithFfmpeg, { recursive: true, force: true })
  rmSync(emptyBin, { recursive: true, force: true })
})

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

describe('whisper: detection messages (GET /api/whisper and priority order)', () => {
  it('reports plain-word reason when nothing is configured or on PATH', async () => {
    core.settings.reset('whisper.url', ownerActor)
    core.settings.reset('whisper.bin', ownerActor)
    core.settings.reset('whisper.model', ownerActor)

    const res = await app.request('/api/whisper', { headers: ownerHeaders })
    assert.equal(res.status, 200)
    const status = await res.json()
    assert.equal(status.available, false)
    assert.equal(status.engine, 'none')
    assert.match(status.summary, /No transcription engine is ready/i)
    assert.ok(Array.isArray(status.checks) && status.checks.length >= 3)
  })

  it('checks Talent GET /api/health ONLY and never guesses routes', async () => {
    const seenPaths: string[] = []
    let advertiseUrl: string | undefined

    const fakeTalent = await startServer((req, res) => {
      seenPaths.push(req.url ?? '')
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, ...(advertiseUrl ? { whisper: { url: advertiseUrl } } : {}) }))
        return
      }
      res.writeHead(404).end('not found')
    })
    serversToClose.push(fakeTalent.close)

    // Without advertised whisper endpoint
    const d1 = await detectEngine({
      whisperUrl: '',
      whisperBin: '',
      whisperModel: '',
      talentUrl: fakeTalent.url,
      pathEnv: emptyBin,
    })
    assert.equal(d1.status.available, false)
    assert.deepEqual(seenPaths, ['/api/health'])
    assert.match(d1.status.checks.find((c) => c.source === 'talent')!.detail, /does not advertise/i)

    // With advertised whisper endpoint in /api/health
    seenPaths.length = 0
    advertiseUrl = '/v1/audio/transcriptions'
    const d2 = await detectEngine({
      whisperUrl: '',
      whisperBin: '',
      whisperModel: '',
      talentUrl: fakeTalent.url,
      pathEnv: emptyBin,
    })
    assert.equal(d2.status.available, true)
    assert.equal(d2.status.engine, 'http')
    assert.equal(d2.status.url, `${fakeTalent.url}/v1/audio/transcriptions`)
    assert.deepEqual(seenPaths, ['/api/health'])
  })

  it('reports binary without model, binary with model without ffmpeg, and binary with ffmpeg + verified --help flags', async () => {
    // Binary found, whisper.model empty
    const noModel = await detectEngine({
      whisperUrl: '',
      whisperBin: '',
      whisperModel: '',
      talentUrl: '',
      pathEnv: binNoFfmpeg,
    })
    assert.equal(noModel.status.available, false)
    assert.match(noModel.status.summary, /whisper\.model is empty/i)

    // Binary + model, no ffmpeg
    const wavOnly = await detectEngine({
      whisperUrl: '',
      whisperBin: '',
      whisperModel: fakeModelPath,
      talentUrl: '',
      pathEnv: binNoFfmpeg,
    })
    assert.equal(wavOnly.status.available, true)
    assert.equal(wavOnly.status.engine, 'binary')
    assert.ok(wavOnly.status.flags?.includes('-nt'))
    assert.ok(wavOnly.status.flags?.includes('-m'))
    assert.ok(wavOnly.status.flags?.includes('-f'))
    assert.equal(wavOnly.status.ffmpeg, undefined)
    assert.match(wavOnly.status.summary, /only WAV/i)

    // Binary + model + ffmpeg
    const withFf = await detectEngine({
      whisperUrl: '',
      whisperBin: '',
      whisperModel: fakeModelPath,
      talentUrl: '',
      pathEnv: binWithFfmpeg,
    })
    assert.equal(withFf.status.available, true)
    assert.equal(withFf.status.engine, 'binary')
    assert.ok(withFf.status.ffmpeg?.endsWith('ffmpeg'))
    assert.match(withFf.status.summary, /ffmpeg is available/i)
  })
})

describe('whisper: fake HTTP endpoint, auth, idempotency, and concurrent edits', () => {
  it('transcribes via whisper.url, inserts once under the link, enforces auth, and keeps concurrent edits', async () => {
    let endpointHits = 0
    let delayMs = 0
    let replyText = 'Pick up groceries on the way home.'

    const fakeWhisperHttp = await startServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok' }))
        return
      }
      if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
        endpointHits++
        await readBody(req)
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ text: replyText }))
        return
      }
      res.writeHead(404).end('not found')
    })
    serversToClose.push(fakeWhisperHttp.close)

    core.settings.set('whisper.url', fakeWhisperHttp.url, ownerActor)

    // GET /api/whisper now reports HTTP engine ready
    const stRes = await app.request('/api/whisper', { headers: ownerHeaders })
    assert.equal(stRes.status, 200)
    const st = await stRes.json()
    assert.equal(st.available, true)
    assert.equal(st.engine, 'http')
    assert.equal(st.url, `${fakeWhisperHttp.url}/v1/audio/transcriptions`)

    // Upload audio via POST /api/notes/files
    const uploadRes = await app.request('/api/notes/files', {
      method: 'POST',
      headers: { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'audio/webm' },
      body: Buffer.from('fake-webm-bytes'),
    })
    assert.equal(uploadRes.status, 201)
    const uploaded = await uploadRes.json()

    // Pause auto-transcribe for this first explicit test by creating note WITHOUT the link first, then testing auth + explicit route
    // Actually let's test explicit route on a note whose link is present while setting whisper.url AFTER note creation.
    core.settings.reset('whisper.url', ownerActor)
    const createRes = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        title: 'Voice Memo',
        body: `Before link\n\n[Recording 9:14 AM](${uploaded.url})\n\nAfter link`,
      }),
    })
    assert.equal(createRes.status, 201)
    const note = await createRes.json()

    // Re-enable HTTP engine
    core.settings.set('whisper.url', fakeWhisperHttp.url, ownerActor)

    // Viewer and agent are rejected (403)
    const viewerAttempt = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ file: uploaded.name }),
    })
    assert.equal(viewerAttempt.status, 403)

    const agentAttempt = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ file: uploaded.name }),
    })
    assert.equal(agentAttempt.status, 403)

    // Non-audio file is refused (415) and path traversal is refused (400)
    const traversal = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ file: '../../miracle.db' }),
    })
    assert.equal(traversal.status, 400)

    const imgUpload = await app.request('/api/notes/files', {
      method: 'POST',
      headers: { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'image/png' },
      body: Buffer.from('not-audio'),
    })
    const img = await imgUpload.json()
    const badType = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ file: img.name }),
    })
    assert.equal(badType.status, 415)

    // A signed-in member succeeds once the note is shared with them to change; before that it is not there for them.
    const notTheirs = await app.request(`/api/notes/${note.id}/transcribe`, { method: 'POST', headers: memberHeaders, body: JSON.stringify({ file: uploaded.name }) })
    assert.equal(notTheirs.status, 404)
    const sharedIt = await app.request(`/api/notes/${note.id}/share`, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ people: [{ with: 'sam', can: 'edit' }] }) })
    assert.equal(sharedIt.status, 200)
    const trRes = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({ file: uploaded.name }),
    })
    assert.equal(trRes.status, 200)
    const tr = await trRes.json()
    assert.equal(tr.skipped, false)
    assert.equal(tr.transcript, 'Pick up groceries on the way home.')
    assert.deepEqual(tr.note.frontmatter.transcribed, [uploaded.name])
    assert.equal(
      tr.note.body,
      `Before link\n\n[Recording 9:14 AM](${uploaded.url})\n> Transcript: Pick up groceries on the way home.\n\nAfter link`,
    )
    assert.equal(endpointHits, 1)

    // Scroll recorded note.transcribed
    const scrollEvs = core.scroll.query({ type: 'note.transcribed', limit: 10 })
    assert.ok(scrollEvs.some((e) => e.data?.note === note.id && e.data?.file === uploaded.name))

    // Second call for the same file does NOT insert again or hit the endpoint again
    const trAgainRes = await app.request(`/api/notes/${note.id}/transcribe`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ file: uploaded.name }),
    })
    assert.equal(trAgainRes.status, 200)
    const trAgain = await trAgainRes.json()
    assert.equal(trAgain.skipped, true)
    assert.equal(endpointHits, 1)
    assert.equal((trAgain.note.body.match(/> Transcript:/g) ?? []).length, 1)

    // Concurrent edit kept: upload second recording, delay transcription, edit note while in flight
    const up2Res = await app.request('/api/notes/files', {
      method: 'POST',
      headers: { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'audio/webm' },
      body: Buffer.from('second-webm'),
    })
    const up2 = await up2Res.json()

    core.settings.reset('whisper.url', ownerActor)
    const n2Res = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        title: 'Concurrent Note',
        body: `Intro\n[Recording 10:00 AM](${up2.url})`,
      }),
    })
    const n2 = await n2Res.json()

    core.settings.set('whisper.url', fakeWhisperHttp.url, ownerActor)
    delayMs = 150
    replyText = 'Second memo transcript.'

    const inFlightReq = app.request(`/api/notes/${n2.id}/transcribe`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ file: up2.name }),
    })

    // Wait briefly so transcription is in flight, then concurrently edit the note
    await new Promise((r) => setTimeout(r, 40))
    const editRes = await app.request(`/api/notes/${n2.id}`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({
        body: `Intro\n[Recording 10:00 AM](${up2.url})\n\nTyped concurrently while transcribing!`,
        baseVersion: n2.version,
      }),
    })
    assert.equal(editRes.status, 200)

    const tr2Res = await inFlightReq
    assert.equal(tr2Res.status, 200)
    const tr2 = await tr2Res.json()
    assert.ok(tr2.note.body.includes('Typed concurrently while transcribing!'), 'concurrent edit must be preserved')
    assert.ok(tr2.note.body.includes(`[Recording 10:00 AM](${up2.url})\n> Transcript: Second memo transcript.`), 'transcript must be inserted under link')

    // Also prove explicit 409 version-conflict retry path re-reads and inserts without overwriting
    const up3Res = await app.request('/api/notes/files', {
      method: 'POST',
      headers: { 'tailscale-user-login': ownerUser.tailscaleLogin!, 'content-type': 'audio/webm' },
      body: Buffer.from('third-webm'),
    })
    const up3 = await up3Res.json()
    core.settings.reset('whisper.url', ownerActor)
    const n3Res = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Retry Note', body: `[Recording 11:00 AM](${up3.url})` }),
    })
    const n3 = await n3Res.json()

    core.settings.set('whisper.url', fakeWhisperHttp.url, ownerActor)
    delayMs = 0
    replyText = 'Recovered after 409.'

    const origUpdate = core.services.orison.update
    let injectedConflict = false
    core.services.orison.update = (id: string, input: any, actor: any) => {
      if (!injectedConflict && id === n3.id && input.baseVersion) {
        injectedConflict = true
        // Simulate a concurrent edit landing right before whisper's save
        origUpdate(id, { body: `[Recording 11:00 AM](${up3.url})\n\nJust arrived edit.` }, ownerActor)
        // Now call original update with the stale baseVersion so Orison throws a real 409 NoteConflictError
        return origUpdate(id, input, actor)
      }
      return origUpdate(id, input, actor)
    }
    try {
      const tr3Res = await app.request(`/api/notes/${n3.id}/transcribe`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ file: up3.name }),
      })
      assert.equal(tr3Res.status, 200)
      const tr3 = await tr3Res.json()
      assert.equal(injectedConflict, true)
      assert.ok(tr3.note.body.includes('Just arrived edit.'), 'edit that caused 409 must be preserved')
      assert.ok(tr3.note.body.includes('> Transcript: Recovered after 409.'))
    } finally {
      core.services.orison.update = origUpdate
    }

    core.settings.reset('whisper.url', ownerActor)
  })
})

describe('whisper: fake binary on PATH, unsupported format refusal, and ffmpeg conversion', () => {
  it('transcribes WAV via fake binary, refuses webm without ffmpeg, and converts webm when ffmpeg is present', async () => {
    // Isolate a whisper service instance with binNoFfmpeg on PATH
    const filesDir = join(dataDir, 'notes', '.files')
    mkdirSync(filesDir, { recursive: true })
    const wavName = '2026-12-16-sample.wav'
    const webmName = '2026-12-16-sample.webm'
    writeFileSync(join(filesDir, wavName), 'hello from wav file', 'utf8')
    writeFileSync(join(filesDir, webmName), 'hello from webm file', 'utf8')

    core.settings.reset('whisper.url', ownerActor)
    core.settings.set('whisper.bin', join(binNoFfmpeg, 'whisper-cli'), ownerActor)
    core.settings.set('whisper.model', fakeModelPath, ownerActor)

    // Note with WAV recording -> succeeds via fake binary (no ffmpeg needed)
    const wavNoteRes = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'WAV Test', body: `[Recording 1:00 PM](/api/notes/files/${wavName})` }),
    })
    const wavNote = await wavNoteRes.json()

    // Auto-transcribe may already have run or we can wait/invoke explicitly; test explicit & idempotency
    const wavTr = await whisper.transcribe(wavNote.id, wavName, { actor: ownerActor, forced: true })
    assert.ok(wavTr.note.body.includes('> Transcript: Binary transcript: hello from wav file'))
    assert.deepEqual(wavTr.note.frontmatter.transcribed, [wavName])

    // Note with WEBM recording and NO ffmpeg on PATH -> refused with 415
    const webmNote = core.services.orison.create({
      title: 'WebM Without FFmpeg',
      body: `[Recording 2:00 PM](/api/notes/files/${webmName})`,
    }, ownerActor)
    await assert.rejects(
      () => whisper.transcribe(webmNote.id, webmName, { actor: ownerActor, forced: true }),
      (err: any) => err instanceof ToolError && err.status === 415 && /ffmpeg/i.test(err.message),
    )

    // With fake ffmpeg on PATH and empty whisper.bin (auto-discovered via PATH), webm converts to 16 kHz WAV and transcribes
    core.settings.reset('whisper.bin', ownerActor)
    const app2 = new Hono()
    const core2 = makeCore(app2)
    core2.services.orison = core.services.orison
    const w2 = whisperMod.register(core2, { pathEnv: binWithFfmpeg, talentUrl: '', fetch: testFetch, lookup: (host) => dnsResolver(host) })
    try {
      const converted = await w2.transcribe(webmNote.id, webmName, { actor: ownerActor, forced: true })
      assert.ok(converted.note.body.includes('> Transcript: Binary transcript: converted-16khz:hello from webm file'))
      assert.deepEqual(converted.note.frontmatter.transcribed, [webmName])
    } finally {
      w2.dispose()
      core.settings.reset('whisper.bin', ownerActor)
      core.settings.reset('whisper.model', ownerActor)
    }
  })
})

describe('whisper: auto-transcribe on save, Seraph GPU turn waiting, and Vigil transcribe office', () => {
  it('auto-transcribes new audio attachments past debounce, waits behind busy Seraph, and Vigil office catches leftovers', async () => {
    let hits = 0
    const fakeHttp = await startServer(async (req, res) => {
      if (req.method === 'GET') { res.writeHead(200).end('ok'); return }
      hits++
      await readBody(req)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: `Auto transcript #${hits}` }))
    })
    serversToClose.push(fakeHttp.close)

    try {
      const filesDir = join(dataDir, 'notes', '.files')
      mkdirSync(filesDir, { recursive: true })
      const a1 = '2026-12-16-auto1.webm'
      const a2 = '2026-12-16-auto2.webm'
      const a3 = '2026-12-16-vigil1.webm'
      writeFileSync(join(filesDir, a1), 'audio1', 'utf8')
      writeFileSync(join(filesDir, a2), 'audio2', 'utf8')
      writeFileSync(join(filesDir, a3), 'audio3', 'utf8')

      // 1. Auto-transcribe while Seraph is busy -> waits until Seraph clears
      core.settings.set('whisper.url', fakeHttp.url, ownerActor)
      seraphCurrent = { lane: 'vigil', label: 'busy-llm', startedAt: new Date().toISOString() }

      const noteAuto = core.services.orison.create({
        title: 'Auto Note',
        body: `First line\n[Recording 9:00 AM](/api/notes/files/${a1})`,
      }, ownerActor)

      await new Promise((r) => setTimeout(r, 100))
      assert.equal(hits, 0, 'local auto-transcribe must wait while Seraph is busy')

      // Free Seraph -> auto-transcribe proceeds
      seraphCurrent = undefined
      await waitFor(() => {
        const cur = core.services.orison.get(noteAuto.id)
        return Boolean(cur?.body.includes('> Transcript: Auto transcript #1'))
      })

      // 2. Immediate follow-up save (well within Orison's 60s note.saved debounce) adding a second audio file
      const cur1 = core.services.orison.get(noteAuto.id)!
      core.services.orison.update(noteAuto.id, {
        body: `${cur1.body}\n\n[Recording 9:01 AM](/api/notes/files/${a2})`,
      }, ownerActor)

      await waitFor(() => {
        const cur = core.services.orison.get(noteAuto.id)
        return Boolean(cur?.body.includes('> Transcript: Auto transcript #2'))
      })
      const cur2 = core.services.orison.get(noteAuto.id)!
      assert.deepEqual(cur2.frontmatter.transcribed, [a1, a2])
      assert.equal(hits, 2, 'first recording must not be transcribed twice')

      // 3. Vigil office `transcribe` (hourly, needsModel false) picks up recordings added while engine was off
      core.settings.reset('whisper.url', ownerActor)
      const noteLater = core.services.orison.create({
        title: 'Vigil Pickup',
        body: `Offline recording\n[Recording 11:30 PM](/api/notes/files/${a3})`,
      }, ownerActor)
      await new Promise((r) => setTimeout(r, 80))
      assert.ok(!core.services.orison.get(noteLater.id)!.body.includes('> Transcript:'))

      const view = await vigil.view()
      const office = view.offices.find((o) => o.id === 'transcribe')
      assert.ok(office, 'Vigil transcribe office must be registered')
      assert.equal(office.everyHours, 1)
      assert.equal(office.needsModel, false)

      // Engine comes back online -> Vigil office transcribes the leftover recording
      core.settings.set('whisper.url', fakeHttp.url, ownerActor)
      const run1 = await vigil.run('transcribe', true)
      assert.equal(run1.outcome, 'done')
      assert.match(run1.summary, /Transcribed 1 recording/)
      assert.ok(core.services.orison.get(noteLater.id)!.body.includes('> Transcript: Auto transcript #3'))

      // Running Vigil office again finds nothing left
      const run2 = await vigil.run('transcribe', true)
      assert.equal(run2.outcome, 'nothing')
    } finally {
      seraphCurrent = undefined
      core.settings.reset('whisper.url', ownerActor)
    }
  })
})

describe('whisper: quick lookup (POST /api/notes/:id/lookup and whisper.lookup tool)', () => {
  it('returns Wikipedia REST summary, caches 24h, adds film search + IMDb search link without scraping IMDb, blocks private redirects, and makes no model calls', async () => {
    lookupFetchLog.length = 0
    seraphCompleteCalls = 0
    dnsResolver = async () => ['93.184.216.34']

    lookupFetchHandler = (url) => {
      if (url.includes('imdb.com')) {
        throw new Error('Must NEVER fetch or scrape IMDb!')
      }
      if (url.includes('/api/rest_v1/page/summary/Ada_Lovelace')) {
        return new Response(JSON.stringify({
          type: 'standard',
          title: 'Ada Lovelace',
          description: 'English mathematician and writer',
          extract: 'Augusta Ada King, Countess of Lovelace was an English mathematician and writer.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Ada_Lovelace' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/rest_v1/page/summary/Parasite') && !url.includes('2019')) {
        return new Response(JSON.stringify({
          type: 'disambiguation',
          title: 'Parasite',
          description: 'Topics referred to by the same term',
          extract: 'Parasite may refer to an organism or the 2019 South Korean film.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Parasite' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/w/api.php') && url.includes('Infobox%20film')) {
        return new Response(JSON.stringify({
          query: {
            search: [{ title: 'Parasite (2019 film)' }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/rest_v1/page/summary/Parasite_(2019_film)')) {
        return new Response(JSON.stringify({
          type: 'standard',
          title: 'Parasite (2019 film)',
          description: '2019 South Korean film by Bong Joon-ho',
          extract: 'Parasite is a 2019 South Korean black comedy thriller film directed by Bong Joon-ho.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Parasite_(2019_film)' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/rest_v1/page/summary/Redirect_Trap')) {
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:7440/api/me' } })
      }
      return new Response('not found', { status: 404 })
    }

    // 1. Standard topic lookup via route
    const noteRes = await app.request('/api/notes', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Ada Lovelace', body: 'Ada Lovelace' }),
    })
    const note = await noteRes.json()

    const l1Res = await app.request(`/api/notes/${note.id}/lookup`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({}),
    })
    assert.equal(l1Res.status, 200)
    const l1 = await l1Res.json()
    assert.match(l1.summary, /mathematician and writer/)
    assert.equal(l1.links.length, 1)
    assert.equal(l1.links[0].source, 'wikipedia')
    assert.equal(l1.links[0].url, 'https://en.wikipedia.org/wiki/Ada_Lovelace')

    // 2. Second lookup for the same phrase hits 24h in-memory cache (zero additional fetches)
    const fetchesBeforeCache = lookupFetchLog.length
    const l1Cached = await app.request(`/api/notes/${note.id}/lookup`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ text: 'Ada Lovelace' }),
    })
    assert.equal(l1Cached.status, 200)
    assert.equal(lookupFetchLog.length, fetchesBeforeCache, 'second lookup should be served from 24h cache')

    // 3. Film-looking title via tool `whisper.lookup`: uses film-restricted Wikipedia search + IMDb search link, never fetches IMDb
    const filmResult = (await core.tools.call(
      'whisper.lookup',
      { text: 'watch Parasite (2019)' },
      { actor: ownerActor },
    )) as { summary: string; links: { title: string; url: string; source: string }[] }
    assert.match(filmResult.summary, /Bong Joon-ho/)
    assert.ok(filmResult.links.some((l) => l.source === 'wikipedia' && l.url.includes('Parasite_(2019_film)')))
    const imdb = filmResult.links.find((l) => l.source === 'imdb')
    assert.ok(imdb, 'should include constructed IMDb search link')
    assert.equal(imdb.url, 'https://www.imdb.com/find/?q=Parasite')
    assert.ok(!lookupFetchLog.some((u) => u.includes('imdb.com')), 'must never fetch IMDb')
    assert.ok(lookupFetchLog.some((u) => u.includes('Infobox%20film')), 'must restrict film search to film pages')

    // 4. Public-host check blocks redirects to loopback / private hosts
    const trapRes = await app.request(`/api/notes/${note.id}/lookup`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ text: 'Redirect Trap' }),
    })
    assert.equal(trapRes.status, 200)
    const trap = await trapRes.json()
    assert.equal(trap.summary, '')
    assert.deepEqual(trap.links, [])
    assert.ok(!lookupFetchLog.some((u) => u.includes('127.0.0.1:7440')))

    // 5. Private DNS resolution (tailnet CGNAT 100.64.0.1) is blocked before fetch
    const fetchesBeforePrivateDns = lookupFetchLog.length
    dnsResolver = async () => ['100.64.0.1']
    const privRes = await app.request(`/api/notes/${note.id}/lookup`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ text: 'Private Host Test' }),
    })
    assert.equal(privRes.status, 200)
    assert.equal(lookupFetchLog.length, fetchesBeforePrivateDns, 'private DNS address must be blocked before fetch')

    // 6. Zero model calls
    assert.equal(seraphCompleteCalls, 0)
  })
})
