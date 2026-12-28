// Whisper: voice memo transcription and quick note lookup.
// Transcribes audio files linked in Orison notes (manual route, automatic on save, and hourly Vigil office),
// and provides a zero-model Wikipedia + film/IMDb quick lookup.
import { randomBytes } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Actor, Note } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { talentOn } from '../talent/enabled.ts'
import {
  audioExtForMime,
  detectEngine,
  isAudioFileName,
  runTranscription,
  runTranscriptionWithMeta,
  type ResolvedEngine,
  type TranscribeAudioResult,
  type WhisperStatus,
} from './engine.ts'
import {
  createLookup,
  extractQueryFromNote,
  type LookupHint,
  type LookupResult,
} from './lookup.ts'

export type { WhisperStatus, LookupResult, TranscribeAudioResult }

const WHISPER_ACTOR: Actor = { kind: 'system', id: 'whisper', name: 'Whisper' }
const FILE_NAME_RE = /^[\w.-]+$/
const AUDIO_LINK_RE = /!?\[[^\]]*\]\(\/api\/notes\/files\/([\w.-]+)\)/g

export interface TranscribeResult {
  note: Note
  file: string
  transcript: string
  skipped: boolean
}

export interface WhisperOpts {
  fetch?: typeof fetch
  lookup?: (host: string) => Promise<string[]>
  pathEnv?: string
  talentUrl?: string
  timeoutMs?: number
  lookupTimeoutMs?: number
  cacheTtlMs?: number
  now?: () => number
  gpuPollMs?: number
  gpuWaitMs?: number
}

export interface WhisperService {
  detect(): Promise<WhisperStatus>
  transcribe(noteId: string, file: string, opts?: { actor?: Actor; forced?: boolean; fromVigil?: boolean }): Promise<TranscribeResult>
  transcribeAudio(buf: Buffer, mime: string): Promise<TranscribeAudioResult>
  lookup(query: string, hint?: LookupHint): Promise<LookupResult>
  dispose(): void
}

const activeCleanups = new WeakMap<Core, () => void>()

export function normalizeFileName(raw: string): string {
  const stripped = raw.trim().replace(/^\/api\/notes\/files\//, '')
  if (!stripped || !FILE_NAME_RE.test(stripped) || stripped === '.' || stripped === '..') {
    throw new ToolError('Invalid audio file name.', 400)
  }
  return stripped
}

export function extractAudioLinks(body: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of body.matchAll(AUDIO_LINK_RE)) {
    const name = m[1]
    if (!name || seen.has(name) || !isAudioFileName(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

export function normalizeTranscribed(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

export function formatTranscriptBlockquote(transcript: string): string[] {
  const cleaned = transcript.replace(/\r\n?/g, '\n').trim()
  if (!cleaned) return ['> Transcript: (no speech detected)']
  const lines = cleaned.split('\n')
  return lines.map((line, i) => (i === 0 ? `> Transcript: ${line}` : line ? `> ${line}` : '>'))
}

export function insertTranscriptUnderLink(body: string, fileName: string, transcript: string): string {
  const quoteLines = formatTranscriptBlockquote(transcript)
  const target = `(/api/notes/files/${fileName})`
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const idx = lines.findIndex((line) => line.includes(target))
  if (idx >= 0) {
    lines.splice(idx + 1, 0, ...quoteLines)
    return lines.join('\n')
  }
  const trimmed = body.replace(/\s+$/, '')
  return trimmed ? `${trimmed}\n\n${quoteLines.join('\n')}\n` : `${quoteLines.join('\n')}\n`
}

export function register(core: Core, opts: WhisperOpts = {}): WhisperService {
  activeCleanups.get(core)?.()
  activeCleanups.delete(core)
  const cleanups: (() => void)[] = []
  let disposed = false

  const s = core.settings
  s.define({
    key: 'whisper.url',
    group: 'orison',
    label: 'Transcription: server address',
    description: 'Address of a whisper.cpp whisper-server or other OpenAI-compatible /v1/audio/transcriptions endpoint, for example http://127.0.0.1:8178. Leave empty to ' + (talentOn(core) ? 'check Talent or a local whisper binary' : 'use a local whisper binary') + ' instead.',
    type: 'string',
    default: '',
  })
  s.define({
    key: 'whisper.bin',
    group: 'orison',
    label: 'Transcription: whisper binary',
    description: 'Path or command name of a local whisper.cpp binary (whisper-cli, whisper-cpp, or main). Leave empty to search PATH automatically.',
    type: 'string',
    default: '',
  })
  s.define({
    key: 'whisper.model',
    group: 'orison',
    label: 'Transcription: model file',
    description: 'Path to a GGML whisper model file (for example ggml-base.en.bin) used by the local whisper binary. Not needed when using a server address.',
    type: 'string',
    default: '',
  })

  const filesDir = resolve(core.config.dataDir, 'notes', '.files')
  const doFetch = opts.fetch ?? fetch
  const gpuPollMs = opts.gpuPollMs ?? 2_000
  const gpuWaitMs = opts.gpuWaitMs ?? 30_000

  const lookupEngine = createLookup({
    fetch: doFetch,
    lookup: opts.lookup,
    timeoutMs: opts.lookupTimeoutMs,
    cacheTtlMs: opts.cacheTtlMs,
    now: opts.now,
  })

  const orison = () => {
    const o = core.services.orison
    if (!o) throw new ToolError('Notes are not available.', 503)
    return o
  }

  function readLanguage(): string {
    try {
      const lang = String(s.get<string>('gather.language') ?? 'en').trim().toLowerCase()
      return /^[a-z]{2,3}$/.test(lang) ? lang : 'en'
    } catch {
      return 'en'
    }
  }

  async function detectFull(): Promise<{ status: WhisperStatus; engine: ResolvedEngine }> {
    return detectEngine({
      whisperUrl: s.get<string>('whisper.url'),
      whisperBin: s.get<string>('whisper.bin'),
      whisperModel: s.get<string>('whisper.model'),
      talentUrl: opts.talentUrl !== undefined ? opts.talentUrl : String(core.config.talentUrl ?? ''),
      talent: talentOn(core),
      fetch: doFetch,
      pathEnv: opts.pathEnv,
    })
  }

  async function detect(): Promise<WhisperStatus> {
    return (await detectFull()).status
  }

  // ── Local GPU / Seraph / Vigil turn coordination ──────────────────────────
  let localChain: Promise<void> = Promise.resolve()
  const waiters = new Map<string, () => void>()

  function seraphBusy(): boolean {
    try {
      const st = core.choir.state()
      if (st.current) return true
      const queued = (st.queue?.you ?? 0) + (st.queue?.errands ?? 0) + (st.queue?.vigil ?? 0)
      if (queued > 0) return true
    } catch {
      /* seraph absent */
    }
    return false
  }

  async function isLocalMachineFree(fromVigil: boolean): Promise<boolean> {
    if (seraphBusy()) return false
    const vigil = core.services.vigil
    if (vigil?.status) {
      try {
        const vs = await vigil.status()
        if (vs.running && (!fromVigil || vs.running.office !== 'transcribe')) return false
        let gpuCap = 25
        let gpuMaxTemp = 85
        try { gpuCap = Number(s.get<number>('vigil.gpuBusyPercent')) || 25 } catch { /* default */ }
        try { gpuMaxTemp = Number(s.get<number>('vigil.gpuMaxTemp')) || 85 } catch { /* default */ }
        if (vs.gpu !== undefined && vs.gpu > gpuCap) return false
        if (vs.gpuTemp !== undefined && vs.gpuTemp >= gpuMaxTemp) return false
      } catch {
        /* ignore vigil errors */
      }
    }
    return true
  }

  function sleepCancellable(ms: number, key: string): Promise<'timeout' | 'woken'> {
    return new Promise((res) => {
      const timer = setTimeout(() => {
        waiters.delete(key)
        res('timeout')
      }, ms)
      timer.unref()
      waiters.set(key, () => {
        clearTimeout(timer)
        waiters.delete(key)
        res('woken')
      })
    })
  }

  async function waitForLocalTurn(key: string, forced: boolean, fromVigil: boolean): Promise<boolean> {
    if (forced) return true
    const deadline = Date.now() + gpuWaitMs
    while (!disposed) {
      if (await isLocalMachineFree(fromVigil)) return true
      const left = deadline - Date.now()
      if (left <= 0) return false
      const why = await sleepCancellable(Math.min(gpuPollMs, left), key)
      if (why === 'woken') return true
    }
    return false
  }

  function serializeLocal<T>(fn: () => Promise<T>): Promise<T> {
    const prev = localChain
    let release!: () => void
    localChain = new Promise<void>((r) => { release = r })
    return prev.then(fn).finally(() => release())
  }

  // ── Version-checked insertion & in-flight deduplication ───────────────────
  const inFlight = new Map<string, Promise<TranscribeResult>>()

  function insertWithRetry(
    noteId: string,
    fileName: string,
    transcript: string,
    engineKind: string,
    actor: Actor,
  ): TranscribeResult {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current: Note | undefined = orison().get(noteId)
      if (!current) throw new ToolError(`Note not found: ${noteId}`, 404)
      const already = normalizeTranscribed(current.frontmatter.transcribed)
      if (already.includes(fileName)) {
        return { note: current, file: fileName, transcript, skipped: true }
      }
      const nextBody = insertTranscriptUnderLink(current.body, fileName, transcript)
      const nextTranscribed = [...already, fileName]
      try {
        const updated: Note = orison().update(
          current.id,
          {
            body: nextBody,
            frontmatter: { transcribed: nextTranscribed },
            baseVersion: current.version,
          },
          actor,
        )
        core.scroll.append({
          type: 'note.transcribed',
          actor,
          project: updated.project,
          summary: `Transcribed ${fileName} in "${updated.title}".`,
          data: { note: updated.id, file: fileName, engine: engineKind, chars: transcript.length },
        })
        return { note: updated, file: fileName, transcript, skipped: false }
      } catch (err: any) {
        if (err?.status === 409 && attempt < 4) continue
        throw err
      }
    }
    throw new ToolError('The note kept changing while saving the transcript. Try again.', 409)
  }

  async function transcribe(
    noteId: string,
    rawFile: string,
    runOpts: { actor?: Actor; forced?: boolean; fromVigil?: boolean } = {},
  ): Promise<TranscribeResult> {
    const fileName = normalizeFileName(rawFile)
    if (!isAudioFileName(fileName)) {
      throw new ToolError(`"${fileName}" is not a supported audio recording.`, 415)
    }
    const note: Note | undefined = orison().get(noteId)
    if (!note) throw new ToolError(`Note not found: ${noteId}`, 404)

    const already = normalizeTranscribed(note.frontmatter.transcribed)
    if (already.includes(fileName)) {
      return { note, file: fileName, transcript: '', skipped: true }
    }

    const filePath = join(filesDir, fileName)
    if (!existsSync(filePath)) {
      throw new ToolError(`Audio file not found: ${fileName}`, 404)
    }

    const key = `${note.id}\0${fileName}`
    const forced = Boolean(runOpts.forced)
    const fromVigil = Boolean(runOpts.fromVigil)
    const actor = runOpts.actor ?? WHISPER_ACTOR

    if (forced) {
      waiters.get(key)?.()
    }
    const existing = inFlight.get(key)
    if (existing) return existing

    const task = (async (): Promise<TranscribeResult> => {
      const { engine, status } = await detectFull()
      if (engine.kind === 'none') {
        throw new ToolError(status.summary, 503)
      }

      const execute = async (): Promise<string> => {
        if (engine.local) {
          const ready = await waitForLocalTurn(key, forced, fromVigil)
          if (!ready) {
            throw new ToolError('The local GPU is busy right now; transcription will retry when the machine is quiet.', 503)
          }
          return serializeLocal(() => runTranscription(engine, filePath, { fetch: doFetch, timeoutMs: opts.timeoutMs }))
        }
        return runTranscription(engine, filePath, { fetch: doFetch, timeoutMs: opts.timeoutMs })
      }

      const transcript = await execute()
      return insertWithRetry(note.id, fileName, transcript, engine.kind, actor)
    })()

    inFlight.set(key, task)
    try {
      return await task
    } finally {
      if (inFlight.get(key) === task) inFlight.delete(key)
    }
  }

  async function transcribeAudio(buf: Buffer, mime: string): Promise<TranscribeAudioResult> {
    const ext = audioExtForMime(mime)
    if (!ext) {
      throw new ToolError(`Unsupported audio type "${mime || 'unknown'}".`, 415)
    }
    const { engine, status } = await detectFull()
    if (engine.kind === 'none') {
      throw new ToolError(status.summary, 503)
    }
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return { text: '', seconds: 0 }
    }
    const tmpFile = join(tmpdir(), `miracle-speech-${process.pid}-${randomBytes(6).toString('hex')}.${ext}`)
    writeFileSync(tmpFile, buf)
    try {
      const run = () => runTranscriptionWithMeta(engine, tmpFile, { fetch: doFetch, timeoutMs: opts.timeoutMs })
      return engine.local ? await serializeLocal(run) : await run()
    } finally {
      try { unlinkSync(tmpFile) } catch { /* ignore */ }
    }
  }

  // ── Automatic transcription when a note gains a new audio attachment ──────
  function scheduleNewAudio(note: Note | undefined, actor?: Actor): void {
    if (disposed || !note || note.archived) return
    if (actor?.id === WHISPER_ACTOR.id) return
    const links = extractAudioLinks(note.body)
    if (!links.length) return
    const already = new Set(normalizeTranscribed(note.frontmatter.transcribed))
    for (const fileName of links) {
      if (already.has(fileName)) continue
      const filePath = join(filesDir, fileName)
      if (!existsSync(filePath)) continue
      const key = `${note.id}\0${fileName}`
      if (inFlight.has(key)) continue
      void transcribe(note.id, fileName, { actor: WHISPER_ACTOR, forced: false }).catch(() => {
        /* Auto-transcribe degrades quietly when no engine is configured or GPU is busy; Vigil retries hourly. */
      })
    }
  }

  if (core.services.orison?.onSave) {
    cleanups.push(core.services.orison.onSave((note: Note, actor: Actor) => scheduleNewAudio(note, actor)))
  } else {
    const onScroll = (ev: { actor: Actor; data?: Record<string, unknown> }) => {
      const id = typeof ev.data?.note === 'string' ? ev.data.note : undefined
      if (!id) return
      try {
        scheduleNewAudio(core.services.orison?.get?.(id), ev.actor)
      } catch {
        /* ignore */
      }
    }
    cleanups.push(core.scroll.on('note.saved', onScroll))
    cleanups.push(core.scroll.on('note.created', onScroll))
  }

  // ── Vigil office: hourly sweep for recordings still without a transcript ──
  let vigilOfficeRegistered = false
  function tryRegisterVigilOffice(): void {
    if (vigilOfficeRegistered || !core.services.vigil?.office) return
    vigilOfficeRegistered = true
    core.services.vigil.office({
      id: 'transcribe',
      label: 'Transcribing voice memos',
      description: 'Finds audio recordings attached to notes that do not yet have a transcript and transcribes them with the configured whisper engine.',
      everyHours: 1,
      needsModel: false,
      order: 38,
      async run(ctx: any) {
        const { status, engine } = await detectFull()
        if (engine.kind === 'none') {
          return { did: false, summary: status.summary }
        }
        const notes = (core.services.orison?.every?.() ?? core.services.orison?.all?.() ?? []) as Note[]
        const pending: { note: Note; file: string }[] = []
        for (const note of notes) {
          if (note.archived) continue
          const done = new Set(normalizeTranscribed(note.frontmatter.transcribed))
          for (const file of extractAudioLinks(note.body)) {
            if (done.has(file)) continue
            if (!existsSync(join(filesDir, file))) continue
            pending.push({ note, file })
          }
        }
        if (!pending.length) {
          return { did: false, summary: 'Every voice memo already has a transcript.' }
        }
        let transcribed = 0
        const failed: string[] = []
        for (const item of pending.slice(0, 10)) {
          await ctx.breathe()
          try {
            const res = await transcribe(item.note.id, item.file, {
              actor: WHISPER_ACTOR,
              forced: Boolean(ctx.forced),
              fromVigil: true,
            })
            if (!res.skipped) transcribed++
          } catch (err) {
            if ((err as Error)?.constructor?.name === 'Yield') throw err
            failed.push(`${item.file}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
        const remaining = Math.max(0, pending.length - transcribed - failed.length)
        const parts: string[] = []
        if (transcribed) parts.push(`Transcribed ${transcribed} ${transcribed === 1 ? 'recording' : 'recordings'}`)
        if (failed.length) parts.push(`${failed.length} failed (${failed[0].slice(0, 100)})`)
        if (remaining) parts.push(`${remaining} still waiting`)
        return {
          did: transcribed > 0 || failed.length > 0,
          summary: parts.length ? `${parts.join('; ')}.` : 'Every voice memo already has a transcript.',
        }
      },
    })
  }
  tryRegisterVigilOffice()
  if (!vigilOfficeRegistered) {
    cleanups.push(core.scroll.on('hub.started', () => tryRegisterVigilOffice()))
  }

  // ── Routes ────────────────────────────────────────────────────────────────
  core.app.get('/api/whisper', async (c) => {
    const st = await detect()
    if (isOwner(c.get('actor'))) return c.json(st)
    return c.json({ available: st.available, engine: st.engine, local: st.local, summary: st.available ? 'Voice transcription ready.' : 'Voice transcription unavailable.' })
  })

  core.app.post('/api/notes/:id{.+}/transcribe', async (c) => {
    const actor = c.get('actor')
    if (actor?.kind !== 'you' || actor.role === 'viewer') {
      throw new ToolError('Only a signed-in person may transcribe a note.', 403)
    }
    const id = c.req.param('id')
    const body = (await c.req.json().catch(() => ({}))) as { file?: unknown }
    let file = typeof body?.file === 'string' && body.file.trim() ? body.file.trim() : undefined
    if (!file) {
      const note: Note | undefined = orison().get(id)
      if (!note) throw new ToolError(`Note not found: ${id}`, 404)
      const links = extractAudioLinks(note.body)
      if (!links.length) throw new ToolError('Specify a file or attach an audio recording to this note.', 400)
      const done = new Set(normalizeTranscribed(note.frontmatter.transcribed))
      file = links.find((f) => !done.has(f)) ?? links[0]
    }
    const res = await transcribe(id, file, { actor, forced: true })
    return c.json(res)
  })

  core.app.post('/api/notes/:id{.+}/lookup', async (c) => {
    const id = c.req.param('id')
    const note: Note | undefined = orison().get(id)
    if (!note) throw new ToolError(`Note not found: ${id}`, 404)
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown }
    const rawText = typeof body?.text === 'string' && body.text.trim()
      ? body.text.trim()
      : extractQueryFromNote(note.title, note.body)
    if (!rawText) {
      throw new ToolError('Write a short note or pass text to look up.', 400)
    }
    const result = await lookupEngine.lookup(rawText, {
      noteTitle: note.title,
      noteTags: note.tags,
      noteBody: note.body,
      lang: readLanguage(),
    })
    return c.json(result)
  })

  // ── Tool ──────────────────────────────────────────────────────────────────
  core.tools.register({
    name: 'whisper.lookup',
    plugin: 'whisper',
    description: 'Look up a short note or selected phrase on Wikipedia (and film pages + IMDb search link for film or TV titles). Public fetches only, cached 24 hours, no model call.',
    palette: { title: 'Quick lookup on Wikipedia', group: 'Notes' },
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'Optional note id to look up' },
        text: { type: 'string', description: 'Phrase or title to look up (overrides the note body when given)' },
      },
    },
    handler: async (input, ctx) => {
      const noteId = typeof input?.note === 'string' && input.note.trim() ? input.note.trim() : undefined
      let note: Note | undefined
      if (noteId) {
        orison().guard?.(noteId, ctx.actor, 'view')
        note = orison().get(noteId)
        if (!note) throw new ToolError(`Note not found: ${noteId}`, 404)
      }
      const rawText = typeof input?.text === 'string' && input.text.trim()
        ? input.text.trim()
        : note
          ? extractQueryFromNote(note.title, note.body)
          : ''
      if (!rawText) throw new ToolError('Give a phrase or a note id to look up.', 400)
      return lookupEngine.lookup(rawText, {
        noteTitle: note?.title,
        noteTags: note?.tags,
        noteBody: note?.body,
        lang: readLanguage(),
      })
    },
  })

  function dispose(): void {
    disposed = true
    for (const wake of waiters.values()) wake()
    waiters.clear()
    for (const off of cleanups) off()
    cleanups.length = 0
  }

  activeCleanups.set(core, dispose)

  const service: WhisperService = {
    detect,
    transcribe,
    transcribeAudio,
    lookup: (query, hint) => lookupEngine.lookup(query, { lang: readLanguage(), ...hint }),
    dispose,
  }
  core.services.whisper = service
  return service
}
