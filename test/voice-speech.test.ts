import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-voice-speech-'))
const binDir = mkdtempSync(join(tmpdir(), 'miracle-voice-speech-bin-'))
const emptyBinDir = mkdtempSync(join(tmpdir(), 'miracle-voice-speech-empty-'))

process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '1'
process.env.SERAPH_PROVIDER = 'mock'
process.env.TALENT_URL = ''
process.env.LLAMA_URL = ''

const { makeCore } = await import('../server/core/core.ts')
const { requireActor } = await import('../server/core/sigil.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { createChoir } = await import('../server/choir/index.ts')
const { register: registerVoice } = await import('../server/voice/index.ts')
const { markdownToSpeechText, MAX_SPEECH_BYTES } = await import('../server/voice/speech.ts')
const { register: registerWhisper } = await import('../server/whisper/index.ts')

const ownerActor = { kind: 'you' as const, id: 'ash', role: 'owner' as const }

// Build a valid 16 kHz mono 16-bit PCM WAV buffer of exact duration.
function makeWavBuffer(seconds: number): Buffer {
  const sampleRate = 16000
  const channels = 1
  const bitsPerSample = 16
  const byteRate = sampleRate * channels * (bitsPerSample / 8)
  const dataSize = Math.round(seconds * byteRate)
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(byteRate, 28)
  buf.writeUInt16LE(channels * (bitsPerSample / 8), 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

function writeExecutable(dir: string, name: string, source: string): string {
  const full = join(dir, name)
  writeFileSync(full, source, 'utf8')
  chmodSync(full, 0o755)
  return full
}

const fakeModelPath = join(dataDir, 'ggml-base.en.bin')
writeFileSync(fakeModelPath, 'FAKE-GGML-MODEL', 'utf8')

writeExecutable(binDir, 'whisper-cli', `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('whisper-cli usage: whisper-cli [options]')
  console.log('  -m FNAME, --model FNAME     model path')
  console.log('  -f FNAME, --file FNAME      input WAV audio file')
  console.log('  -nt, --no-timestamps        do not print timestamps')
  process.exit(0)
}
const fIdx = args.indexOf('-f')
const audioPath = args[fIdx + 1]
if (!audioPath || !audioPath.endsWith('.wav') || !fs.existsSync(audioPath)) {
  console.error('missing wav file')
  process.exit(2)
}
const buf = fs.readFileSync(audioPath)
if (buf.toString('utf8').includes('FAIL_WHISPER')) {
  console.error('simulated whisper failure')
  process.exit(5)
}
if (buf.toString('ascii', 0, 4) === 'RIFF') {
  console.log('Spoken from WAV buffer')
} else {
  console.log('Transcript: ' + buf.toString('utf8').trim())
}
`)

writeExecutable(binDir, 'ffmpeg', `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const iIdx = args.indexOf('-i')
const out = args[args.length - 1]
const input = fs.readFileSync(args[iIdx + 1], 'utf8').trim()
if (input === 'FAIL_FFMPEG') {
  console.error('simulated ffmpeg failure')
  process.exit(1)
}
fs.writeFileSync(out, 'ffmpeg-wav:' + input, 'utf8')
`)

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  app.use('/api/*', requireActor)
  return app
}

function makeAudioForm(data: Uint8Array | Buffer | string, mime: string, fileName = 'clip.webm', field = 'audio'): FormData {
  const form = new FormData()
  const part: BlobPart = typeof data === 'string' ? data : new Uint8Array(data)
  form.append(field, new File([part], fileName, { type: mime }))
  return form
}

async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

function listMiracleSpeechTmpFiles(): string[] {
  return readdirSync(tmpdir()).filter((f) => f.startsWith(`miracle-speech-${process.pid}-`) || f.startsWith(`miracle-whisper-${process.pid}-`))
}

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(binDir, { recursive: true, force: true })
  rmSync(emptyBinDir, { recursive: true, force: true })
})

describe('whisper.transcribeAudio service method', () => {
  it('throws 503 naming the missing setting when unconfigured, transcribes WAV and WebM via temp files, and cleans temp files up', async () => {
    const app = makeApp()
    const core = makeCore(app)

    // 1. No whisper.url and no binary on PATH -> 503 naming whisper.url / whisper.model
    const whisperEmpty = registerWhisper(core, { pathEnv: emptyBinDir, talentUrl: '' })
    core.settings.reset('whisper.url', ownerActor)
    core.settings.reset('whisper.bin', ownerActor)
    core.settings.reset('whisper.model', ownerActor)

    await assert.rejects(
      () => whisperEmpty.transcribeAudio(Buffer.from('hello'), 'audio/wav'),
      (err: any) => err instanceof ToolError && err.status === 503 && /whisper\.url|whisper\.model/.test(err.message),
    )

    // Unsupported mime -> 415
    await assert.rejects(
      () => whisperEmpty.transcribeAudio(Buffer.from('hi'), 'text/plain'),
      (err: any) => err instanceof ToolError && err.status === 415,
    )
    whisperEmpty.dispose()

    // 2. Binary on PATH, whisper.model empty -> 503 naming whisper.model
    const whisperBin = registerWhisper(core, { pathEnv: binDir, talentUrl: '' })
    await assert.rejects(
      () => whisperBin.transcribeAudio(makeWavBuffer(1.5), 'audio/wav'),
      (err: any) => err instanceof ToolError && err.status === 503 && /whisper\.model/.test(err.message),
    )

    // 3. Binary on PATH, whisper.model pointing to missing file -> 503 naming whisper.model
    core.settings.set('whisper.model', join(dataDir, 'does-not-exist.bin'), ownerActor)
    await assert.rejects(
      () => whisperBin.transcribeAudio(makeWavBuffer(1.5), 'audio/wav'),
      (err: any) => err instanceof ToolError && err.status === 503 && /whisper\.model/.test(err.message),
    )

    // 4. Configured model: WAV transcribes directly with exact WAV duration in seconds, no temp files left behind
    core.settings.set('whisper.model', fakeModelPath, ownerActor)
    const beforeTmp = listMiracleSpeechTmpFiles()
    const wavRes = await whisperBin.transcribeAudio(makeWavBuffer(2.5), 'audio/wav')
    assert.equal(wavRes.text, 'Spoken from WAV buffer')
    assert.equal(wavRes.seconds, 2.5)
    assert.deepEqual(listMiracleSpeechTmpFiles(), beforeTmp)

    // 5. WebM (with codec parameter) converts through ffmpeg -> whisper-cli and removes both temp files
    const webmRes = await whisperBin.transcribeAudio(Buffer.from('check the build'), 'audio/webm; codecs=opus')
    assert.equal(webmRes.text, 'Transcript: ffmpeg-wav:check the build')
    assert.equal(typeof webmRes.seconds, 'number')
    assert.ok(webmRes.seconds >= 0)
    assert.deepEqual(listMiracleSpeechTmpFiles(), beforeTmp)

    // 6. Failure inside whisper/ffmpeg still cleans up temp files
    await assert.rejects(
      () => whisperBin.transcribeAudio(Buffer.from('FAIL_FFMPEG'), 'audio/webm'),
      (err: any) => err instanceof ToolError && err.status === 422,
    )
    assert.deepEqual(listMiracleSpeechTmpFiles(), beforeTmp)

    await assert.rejects(
      () => whisperBin.transcribeAudio(Buffer.from('FAIL_WHISPER'), 'audio/wav'),
      (err: any) => err instanceof ToolError && err.status === 502,
    )
    assert.deepEqual(listMiracleSpeechTmpFiles(), beforeTmp)

    whisperBin.dispose()
  })
})

describe('POST /api/conversations/:conv/speech and GET .../speech-text', () => {
  it('completes a speech round trip with spoken: true, Scroll event, coordinator reply, and speech-text endpoint', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const calls: { bytes: number; mime: string }[] = []
    const seenSystems: string[] = []

    const fakeReplyMarkdown = [
      '# Status Update',
      '',
      'I checked **the plan** and [the docs](https://example.com/guide_(v2)) for `voice_speech`.',
      '',
      '```ts',
      'const secret = "never read aloud"',
      'console.log(secret)',
      '```',
      '',
      '- Ready to ship — see https://example.com/release.',
    ].join('\n')

    const fakeProvider = {
      name: 'speech-test-fake',
      async complete(opts: any) {
        seenSystems.push(opts.messages[0]?.content ?? '')
        return {
          text: fakeReplyMarkdown,
          usage: { in: 20, out: 15 },
          model: 'speech-test-fake',
        }
      },
    }

    const seraph = createChoir(core, { provider: fakeProvider, disablePolling: true })
    core.choir = seraph

    // Inject fake transcriber via VoiceOpts (no real whisper)
    registerVoice(core, {
      transcribeAudio: async (buf, mime) => {
        calls.push({ bytes: buf.length, mime })
        return { text: '  Check the status of Miracle  ', seconds: 1.8 }
      },
    })

    const res = await app.request('/api/conversations/voice/speech', {
      method: 'POST',
      headers: { 'x-miracle-look': 'plain' },
      body: makeAudioForm('fake-webm-bytes', 'audio/webm;codecs=opus', 'memo.webm'),
    })

    assert.equal(res.status, 201)
    const body: any = await res.json()
    assert.equal(body.conv, 'voice')
    assert.equal(body.role, 'you')
    assert.equal(body.text, 'Check the status of Miracle')
    assert.equal(body.transcript, 'Check the status of Miracle')
    assert.equal(body.spoken, true)
    assert.equal(typeof body.id, 'number')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].mime, 'audio/webm')

    // Scroll recorded conv.message with spoken: true
    const scrollEvents = core.scroll.query({ type: 'conv.message', limit: 10 })
    const spokenEv = scrollEvents.find((e) => e.data?.id === body.id)
    assert.ok(spokenEv)
    assert.equal(spokenEv.data?.spoken, true)

    // Wait for coordinator reply and check plain look header was honored
    await waitUntil(() => core.services.voice.messages('voice').some((m: any) => m.role === 'coordinator' && m.id > body.id))
    assert.match(seenSystems[0], /plain look/i)

    // Stored messages preserve spoken: true on spoken message, omit on typed message
    const typedRes = await app.request('/api/conversations/voice/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Typed follow-up' }),
    })
    assert.equal(typedRes.status, 201)
    const typedMsg: any = await typedRes.json()
    assert.equal(typedMsg.spoken, undefined)

    const allMsgs: any[] = await (await app.request('/api/conversations/voice/messages')).json()
    const storedSpoken = allMsgs.find((m) => m.id === body.id)
    const storedTyped = allMsgs.find((m) => m.id === typedMsg.id)
    const replyMsg = allMsgs.find((m) => m.role === 'coordinator' && m.id > body.id)
    assert.equal(storedSpoken?.spoken, true)
    assert.equal(storedTyped?.spoken, undefined)
    assert.ok(replyMsg)

    // GET /api/conversations/:conv/messages/:id/speech-text strips markdown, links, and code blocks
    const speechTextRes = await app.request(`/api/conversations/voice/messages/${replyMsg.id}/speech-text`)
    assert.equal(speechTextRes.status, 200)
    const speechTextBody: any = await speechTextRes.json()
    assert.equal(speechTextBody.id, replyMsg.id)
    assert.equal(speechTextBody.conv, 'voice')
    assert.equal(
      speechTextBody.text,
      [
        'Status Update',
        '',
        'I checked the plan and the docs for voice_speech.',
        '',
        '(code shown on screen)',
        '',
        'Ready to ship — see.',
      ].join('\n'),
    )
    assert.ok(!speechTextBody.text.includes('https://'))
    assert.ok(!speechTextBody.text.includes('never read aloud'))

    // Mismatched conversation or missing message id -> 404
    const wrongConv = await app.request(`/api/conversations/senior:other/messages/${replyMsg.id}/speech-text`)
    assert.equal(wrongConv.status, 404)
    const badId = await app.request('/api/conversations/voice/messages/not-a-number/speech-text')
    assert.equal(badId.status, 404)

    core.services.voice.dispose()
    seraph.dispose()
  })

  it('supports lazy lookup via core.services.whisper.transcribeAudio and degrades with 503 when absent', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const seraph = createChoir(core, { disablePolling: true })
    core.choir = seraph
    registerVoice(core) // No injected transcriber and no whisper registered yet

    const missing = await app.request('/api/conversations/senior:demo/speech', {
      method: 'POST',
      body: makeAudioForm('audio-bytes', 'audio/wav', 'clip.wav'),
    })
    assert.equal(missing.status, 503)
    const missingBody: any = await missing.json()
    assert.match(missingBody.error, /whisper\.url|whisper\.model/)

    // Now attach whisper service lazily AFTER voice registered (as server/index.ts does)
    core.services.whisper = {
      transcribeAudio: async (_buf: Buffer, mime: string) => ({ text: `Heard ${mime}`, seconds: 0.7 }),
    }

    const ok = await app.request('/api/conversations/senior:demo/speech', {
      method: 'POST',
      body: makeAudioForm('audio-bytes', 'audio/mp4', 'voice.m4a'),
    })
    assert.equal(ok.status, 201)
    const okBody: any = await ok.json()
    assert.equal(okBody.conv, 'senior:demo')
    assert.equal(okBody.transcript, 'Heard audio/mp4')
    assert.equal(okBody.spoken, true)

    await waitUntil(() => core.services.voice.messages('senior:demo').some((m: any) => m.role === 'coordinator'))
    core.services.voice.dispose()
    seraph.dispose()
  })

  it('returns 422 "I heard nothing" and posts nothing for empty audio or empty transcript', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const seraph = createChoir(core, { disablePolling: true })
    core.choir = seraph

    let transcriberCalls = 0
    registerVoice(core, {
      transcribeAudio: async () => {
        transcriberCalls++
        return { text: '   \n\t  ', seconds: 0.3 }
      },
    })

    const conv = 'senior:silence'
    const beforeMsgs = core.services.voice.messages(conv).length
    const beforeScroll = core.scroll.query({ type: 'conv.message', limit: 100 }).length

    // 1. 0-byte audio upload -> 422 "I heard nothing", transcriber not even called
    const zeroRes = await app.request(`/api/conversations/${conv}/speech`, {
      method: 'POST',
      body: makeAudioForm(Buffer.alloc(0), 'audio/webm', 'empty.webm'),
    })
    assert.equal(zeroRes.status, 422)
    assert.deepEqual(await zeroRes.json(), { error: 'I heard nothing' })
    assert.equal(transcriberCalls, 0)

    // 2. Non-empty audio with blank/whitespace transcript -> 422 "I heard nothing"
    const silentRes = await app.request(`/api/conversations/${conv}/speech`, {
      method: 'POST',
      body: makeAudioForm('quiet-room-noise', 'audio/ogg', 'quiet.ogg'),
    })
    assert.equal(silentRes.status, 422)
    assert.deepEqual(await silentRes.json(), { error: 'I heard nothing' })
    assert.equal(transcriberCalls, 1)

    // Nothing was stored or logged to Scroll
    assert.equal(core.services.voice.messages(conv).length, beforeMsgs)
    assert.equal(core.scroll.query({ type: 'conv.message', limit: 100 }).length, beforeScroll)

    core.services.voice.dispose()
    seraph.dispose()
  })

  it('enforces size limits (25 MB), type limits (webm/ogg/mp4/m4a/wav/mp3), and multipart requirements', async () => {
    const app = makeApp()
    const core = makeCore(app)
    const seraph = createChoir(core, { disablePolling: true })
    core.choir = seraph

    const acceptedMimes: string[] = []
    registerVoice(core, {
      transcribeAudio: async (_buf, mime) => {
        acceptedMimes.push(mime)
        return { text: `ok:${mime}`, seconds: 0.5 }
      },
    })

    // 1. All allowed formats succeed
    const allowed: [string, string, string][] = [
      ['audio/webm', 'a.webm', 'audio/webm'],
      ['audio/ogg; codecs=opus', 'b.ogg', 'audio/ogg'],
      ['audio/mp4', 'c.mp4', 'audio/mp4'],
      ['audio/x-m4a', 'd.m4a', 'audio/mp4'],
      ['audio/wav', 'e.wav', 'audio/wav'],
      ['audio/mpeg', 'f.mp3', 'audio/mpeg'],
      ['application/octet-stream', 'g.m4a', 'audio/mp4'],
    ]
    for (const [mime, name, expected] of allowed) {
      const r = await app.request('/api/conversations/senior:formats/speech', {
        method: 'POST',
        body: makeAudioForm('bytes', mime, name),
      })
      assert.equal(r.status, 201, `expected ${mime} (${name}) to be accepted`)
      const j: any = await r.json()
      assert.equal(j.transcript, `ok:${expected}`)
    }
    assert.equal(acceptedMimes.length, allowed.length)

    // 2. Unsupported MIME types -> 415, transcriber NOT called
    const countBeforeRejects = acceptedMimes.length
    for (const [mime, name] of [
      ['text/plain', 'note.txt'],
      ['image/png', 'pic.png'],
      ['application/pdf', 'doc.pdf'],
      ['video/mp4', 'clip.mp4'],
      ['audio/flac', 'lossless.flac'],
      ['application/octet-stream', 'unknown.bin'],
    ]) {
      const r = await app.request('/api/conversations/senior:formats/speech', {
        method: 'POST',
        body: makeAudioForm('bytes', mime, name),
      })
      assert.equal(r.status, 415, `expected ${mime} (${name}) to be rejected with 415`)
    }
    assert.equal(acceptedMimes.length, countBeforeRejects)

    // 3. Non-multipart and missing audio field -> 400
    const nonMultipart = await app.request('/api/conversations/senior:formats/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audio: 'nope' }),
    })
    assert.equal(nonMultipart.status, 400)

    const wrongField = await app.request('/api/conversations/senior:formats/speech', {
      method: 'POST',
      body: makeAudioForm('bytes', 'audio/wav', 'a.wav', 'file'),
    })
    assert.equal(wrongField.status, 400)

    // 4. Oversized audio (> 25 MB) -> 413, transcriber NOT called
    const oversized = Buffer.alloc(MAX_SPEECH_BYTES + 1)
    const tooBig = await app.request('/api/conversations/senior:formats/speech', {
      method: 'POST',
      body: makeAudioForm(oversized, 'audio/wav', 'huge.wav'),
    })
    assert.equal(tooBig.status, 413)

    // 5. Huge Content-Length header -> fast-rejected 413
    const hugeHeader = await app.request('/api/conversations/senior:formats/speech', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=---x',
        'content-length': String(MAX_SPEECH_BYTES + 2 * 1024 * 1024),
      },
      body: '',
    })
    assert.equal(hugeHeader.status, 413)
    assert.equal(acceptedMimes.length, countBeforeRejects)

    await waitUntil(() => core.services.voice.messages('senior:formats').some((m: any) => m.role === 'coordinator'))
    core.services.voice.dispose()
    seraph.dispose()
  })
})

describe('markdownToSpeechText stripping', () => {
  it('strips headings, emphasis, links, wiki-links, images, tables, lists, HTML, and replaces code blocks', () => {
    const md = [
      '## Daily Brief ##',
      '',
      '> Read **this** _carefully_ and ~~ignore~~ `run_check()` in `server/voice/index.ts`.',
      '',
      'Links: [Miracle docs](https://example.com/wiki/Miracle_(hub)), [Ref Link][r1], [[notes/today|Today]], [[Roadmap]], <https://hidden.example>, and https://bare.example/path_(1).',
      'Image: ![System diagram](https://example.com/a.png) and ![](https://example.com/empty.png)',
      '',
      '[r1]: https://example.com/ref "Ref Title"',
      '',
      '---',
      '',
      '```python',
      '# comment inside code block',
      'def greet():',
      '    return "[not a link](https://x.test)"',
      '```',
      '',
      '~~~bash',
      'echo "tilde fence"',
      '~~~',
      '',
      '| Item | State |',
      '| --- | :---: |',
      '| Voice | Ready |',
      '',
      '- [x] Transcribe audio',
      '- [ ] Speak reply',
      '1. First step',
      '2) Second step <!-- hidden comment -->',
      'Line with <b>HTML</b><br/>break (https://example.com/paren).',
    ].join('\n')

    const out = markdownToSpeechText(md)

    assert.ok(out.includes('Daily Brief'))
    assert.ok(out.includes('Read this carefully and ignore run_check() in server/voice/index.ts.'))
    assert.ok(out.includes('Links: Miracle docs, Ref Link, Today, Roadmap, and.'))
    assert.ok(out.includes('Image: System diagram and'))
    assert.ok(out.includes('Voice, Ready'))
    assert.ok(out.includes('Transcribe audio'))
    assert.ok(out.includes('Speak reply'))
    assert.ok(out.includes('First step'))
    assert.ok(out.includes('Second step'))
    assert.ok(out.includes('Line with HTML\nbreak.'))

    // Exactly two fenced code blocks replaced by "(code shown on screen)"
    const matches = out.match(/\(code shown on screen\)/g) ?? []
    assert.equal(matches.length, 2)

    // No raw markdown, URLs, HTML tags, or code body leaked
    assert.ok(!out.includes('https://'))
    assert.ok(!out.includes('def greet'))
    assert.ok(!out.includes('tilde fence'))
    assert.ok(!out.includes('hidden comment'))
    assert.ok(!out.includes('<b>'))
    assert.ok(!out.includes('```'))
    assert.ok(!out.includes('~~~'))
    assert.ok(!out.includes('##'))
    assert.ok(!out.includes('**'))
    assert.ok(!out.includes('~~'))
  })

  it('handles code-only replies and preserves snake_case identifiers', () => {
    assert.equal(
      markdownToSpeechText('```js\nconst x = 1\n```'),
      '(code shown on screen)',
    )
    assert.equal(
      markdownToSpeechText('Check `conv_messages` and my_var_name with _emphasis_.'),
      'Check conv_messages and my_var_name with emphasis.',
    )
  })
})
