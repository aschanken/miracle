// Audio transcription engine detection and execution.
// Priority order (each optional, never installs anything):
//   1. Setting `whisper.url` (OpenAI-compatible /v1/audio/transcriptions)
//   2. Talent (checks GET <talentUrl>/api/health only; never guesses routes)
//   3. Local binary (`whisper.bin` or PATH: whisper-cli / whisper-cpp / main) + `whisper.model`
//      with optional `ffmpeg` conversion to 16 kHz mono WAV.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { accessSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, extname, join, resolve } from 'node:path'
import { hostLooksPublic } from '../gather/index.ts'
import { ToolError } from '../core/tools.ts'

export const AUDIO_EXTS = new Set(['webm', 'mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac', 'aac'])
const BINARY_NATIVE_EXTS = new Set(['wav'])
const AUDIO_MIME: Record<string, string> = {
  webm: 'audio/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
  aac: 'audio/aac',
}
const MIME_TO_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/x-mpeg': 'mp3',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000
const FFMPEG_TIMEOUT_MS = 2 * 60_000
const PROBE_TIMEOUT_MS = 2_500
const HELP_TIMEOUT_MS = 5_000

export interface VerifiedFlags {
  model: string
  noTimestamps?: string
  noPrints?: string
  file?: string
}

export interface WhisperCheck {
  source: 'url' | 'talent' | 'binary' | 'ffmpeg'
  ok: boolean
  detail: string
}

export type ResolvedEngine =
  | { kind: 'http'; source: 'setting' | 'talent'; url: string; local: boolean }
  | { kind: 'binary'; bin: string; model: string; flags: VerifiedFlags; ffmpeg?: string; local: true }
  | { kind: 'none' }

export interface WhisperStatus {
  available: boolean
  engine: 'http' | 'binary' | 'none'
  /** Plain-word summary of what was found or why nothing is ready. */
  summary: string
  checks: WhisperCheck[]
  url?: string
  bin?: string
  model?: string
  flags?: string[]
  ffmpeg?: string
  local?: boolean
}

export interface DetectOpts {
  whisperUrl: string
  whisperBin: string
  whisperModel: string
  talentUrl: string
  /** false: this hub does not use Talent, so it is neither asked nor mentioned */
  talent?: boolean
  fetch?: typeof fetch
  pathEnv?: string
}

export interface TranscribeRunOpts {
  fetch?: typeof fetch
  timeoutMs?: number
}

export function audioExtension(fileName: string): string {
  return extname(fileName).replace(/^\./, '').toLowerCase()
}

export function isAudioFileName(fileName: string): boolean {
  return AUDIO_EXTS.has(audioExtension(fileName))
}

export function audioExtForMime(mime: string): string | undefined {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  return MIME_TO_EXT[base]
}

/** Read audio duration from a RIFF/WAVE header without loading PCM data into memory. */
export function wavDurationSeconds(filePath: string): number | undefined {
  let fd: number | undefined
  try {
    fd = openSync(filePath, 'r')
    const fileSize = fstatSync(fd).size
    if (fileSize < 44) return undefined
    const head = Buffer.alloc(12)
    if (readSync(fd, head, 0, 12, 0) < 12) return undefined
    if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') return undefined

    let offset = 12
    let byteRate = 0
    let dataSize: number | undefined
    const chunkHdr = Buffer.alloc(8)
    const fmtBuf = Buffer.alloc(16)
    let hops = 0
    while (offset + 8 <= fileSize && hops++ < 64) {
      if (readSync(fd, chunkHdr, 0, 8, offset) < 8) break
      const chunkId = chunkHdr.toString('ascii', 0, 4)
      const chunkSize = chunkHdr.readUInt32LE(4)
      const bodyStart = offset + 8
      if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= fileSize) {
        if (readSync(fd, fmtBuf, 0, 16, bodyStart) === 16) {
          byteRate = fmtBuf.readUInt32LE(8)
        }
      } else if (chunkId === 'data') {
        dataSize = Math.min(chunkSize, Math.max(0, fileSize - bodyStart))
        if (byteRate > 0) break
      }
      offset = bodyStart + chunkSize + (chunkSize % 2)
    }
    if (byteRate > 0 && dataSize !== undefined) {
      return Math.round((dataSize / byteRate) * 100) / 100
    }
  } catch {
    /* not a readable WAV file */
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
  return undefined
}

function isExecutableFile(p: string): boolean {
  try {
    const st = statSync(p)
    if (!st.isFile()) return false
    accessSync(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function findExecutable(name: string, pathEnv?: string): string | undefined {
  const clean = name.trim()
  if (!clean) return undefined
  if (clean.includes('/') || clean.includes('\\')) {
    const full = resolve(clean)
    return isExecutableFile(full) ? full : undefined
  }
  const rawPath = pathEnv ?? process.env.PATH ?? ''
  const dirs = rawPath.split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, clean + ext)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return undefined
}

function runExec(
  cmd: string,
  args: string[],
  timeoutMs: number,
  maxBuffer = 10 * 1024 * 1024,
): Promise<{ stdout: string; stderr: string; error?: NodeJS.ErrnoException & { killed?: boolean; signal?: string } }> {
  return new Promise((resolvePromise) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolvePromise({
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        error: err ? (err as NodeJS.ErrnoException & { killed?: boolean; signal?: string }) : undefined,
      })
    })
  })
}

function hasFlag(helpText: string, flag: string): boolean {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[\\s,\\[\\(])${escaped}(?=[\\s,=\\]\\)|]|$)`, 'm').test(helpText)
}

function looksLikeWhisperHelp(helpText: string): boolean {
  const low = helpText.toLowerCase()
  if (low.includes('whisper') || low.includes('ggml')) return true
  const hasModel = hasFlag(helpText, '-m') || hasFlag(helpText, '--model')
  const hasAudioCue =
    hasFlag(helpText, '-nt') ||
    hasFlag(helpText, '--no-timestamps') ||
    low.includes('transcrib') ||
    low.includes('audio')
  return hasModel && hasAudioCue
}

async function inspectBinary(binPath: string, requireWhisperMatch: boolean): Promise<{ ok: boolean; flags?: VerifiedFlags; detail: string }> {
  const res = await runExec(binPath, ['--help'], HELP_TIMEOUT_MS, 1024 * 1024)
  if (res.error && (res.error.code === 'ENOENT' || res.error.code === 'EACCES')) {
    return { ok: false, detail: `Could not execute ${binPath}: ${res.error.code}.` }
  }
  const help = `${res.stdout}\n${res.stderr}`.trim()
  if (!help) {
    return { ok: false, detail: `${binPath} --help produced no output.` }
  }
  if (requireWhisperMatch && !looksLikeWhisperHelp(help)) {
    return { ok: false, detail: `${binPath} on PATH does not appear to be a whisper.cpp binary.` }
  }
  const modelFlag = hasFlag(help, '-m') ? '-m' : hasFlag(help, '--model') ? '--model' : undefined
  if (!modelFlag) {
    return { ok: false, detail: `${binPath} --help does not advertise -m or --model.` }
  }
  const flags: VerifiedFlags = {
    model: modelFlag,
    ...(hasFlag(help, '-nt') ? { noTimestamps: '-nt' } : hasFlag(help, '--no-timestamps') ? { noTimestamps: '--no-timestamps' } : {}),
    ...(hasFlag(help, '-np') ? { noPrints: '-np' } : hasFlag(help, '--no-prints') ? { noPrints: '--no-prints' } : {}),
    ...(hasFlag(help, '-f') ? { file: '-f' } : hasFlag(help, '--file') ? { file: '--file' } : {}),
  }
  return { ok: true, flags, detail: `Verified flags on ${binPath}.` }
}

function normalizeTranscriptionsUrl(raw: string): { transcriptionsUrl: string; probeUrl: string; local: boolean } | undefined {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (!/^https?:$/.test(u.protocol)) return undefined
  const cleanPath = u.pathname.replace(/\/+$/, '')
  const transcriptionsPath = cleanPath.endsWith('/v1/audio/transcriptions')
    ? cleanPath
    : `${cleanPath}/v1/audio/transcriptions`
  const basePath = cleanPath.endsWith('/v1/audio/transcriptions')
    ? cleanPath.slice(0, -'/v1/audio/transcriptions'.length)
    : cleanPath
  const transcriptionsUrl = `${u.origin}${transcriptionsPath}`
  const probeUrl = `${u.origin}${basePath}/health`
  return { transcriptionsUrl, probeUrl, local: !hostLooksPublic(u.hostname) }
}

function extractTalentTranscriptionUrl(health: any, talentBase: string): string | undefined {
  if (!health || typeof health !== 'object') return undefined
  const candidates: unknown[] = [
    health.whisper?.enabled === false || health.whisper?.ok === false ? undefined : health.whisper?.url ?? health.whisper?.endpoint,
    health.transcription?.enabled === false || health.transcription?.ok === false ? undefined : health.transcription?.url ?? health.transcription?.endpoint,
    health.transcriptions?.enabled === false || health.transcriptions?.ok === false ? undefined : health.transcriptions?.url ?? health.transcriptions?.endpoint,
    health.audio?.transcriptions,
    health.endpoints?.transcriptions,
    health.whisperUrl,
  ]
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim()) continue
    try {
      const resolved = new URL(c.trim(), `${talentBase.replace(/\/+$/, '')}/`)
      if (/^https?:$/.test(resolved.protocol)) return resolved.toString()
    } catch {
      /* ignore malformed entry */
    }
  }
  return undefined
}

function formatFlagList(flags: VerifiedFlags): string[] {
  return [flags.model, flags.noTimestamps, flags.noPrints, flags.file].filter((x): x is string => Boolean(x))
}

export async function detectEngine(opts: DetectOpts): Promise<{ status: WhisperStatus; engine: ResolvedEngine }> {
  const doFetch = opts.fetch ?? fetch
  const checks: WhisperCheck[] = []
  let selected: ResolvedEngine = { kind: 'none' }

  // 1a. Configured whisper.url
  const configuredUrl = opts.whisperUrl.trim()
  if (configuredUrl) {
    const parsed = normalizeTranscriptionsUrl(configuredUrl)
    if (!parsed) {
      checks.push({ source: 'url', ok: false, detail: `Setting whisper.url ("${configuredUrl}") is not a valid http:// or https:// address.` })
    } else {
      try {
        const res = await doFetch(parsed.probeUrl, { method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        await res.body?.cancel().catch(() => {})
        // Any non-5xx response (including 404/405 when a server only mounts /v1/audio/transcriptions) shows it is listening.
        if (res.status < 500) {
          checks.push({ source: 'url', ok: true, detail: `Server is reachable at ${parsed.transcriptionsUrl}.` })
          selected = { kind: 'http', source: 'setting', url: parsed.transcriptionsUrl, local: parsed.local }
        } else {
          checks.push({ source: 'url', ok: false, detail: `Server at ${configuredUrl} returned HTTP ${res.status}.` })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        checks.push({ source: 'url', ok: false, detail: `Could not reach whisper.url (${configuredUrl}): ${msg}.` })
      }
    }
  } else {
    checks.push({ source: 'url', ok: false, detail: 'Setting whisper.url is not set.' })
  }

  // 1b. Talent health check ONLY (never guess routes)
  const talentBase = opts.talentUrl.trim().replace(/\/+$/, '')
  if (selected.kind === 'none' && opts.talent !== false) {
    if (!talentBase) {
      checks.push({ source: 'talent', ok: false, detail: 'No Talent address is configured.' })
    } else {
      try {
        const res = await doFetch(`${talentBase}/api/health`, { method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        if (!res.ok) {
          checks.push({ source: 'talent', ok: false, detail: `Talent /api/health returned HTTP ${res.status}.` })
        } else {
          const j = await res.json().catch(() => null)
          const advertised = extractTalentTranscriptionUrl(j, talentBase)
          if (advertised) {
            const parsed = normalizeTranscriptionsUrl(advertised)
            if (parsed) {
              checks.push({ source: 'talent', ok: true, detail: `Talent advertised a transcription endpoint at ${parsed.transcriptionsUrl}.` })
              selected = { kind: 'http', source: 'talent', url: parsed.transcriptionsUrl, local: parsed.local }
            } else {
              checks.push({ source: 'talent', ok: false, detail: `Talent advertised an invalid transcription URL ("${advertised}").` })
            }
          } else {
            checks.push({ source: 'talent', ok: false, detail: `Talent is answering at ${talentBase}, but /api/health does not advertise a transcription endpoint.` })
          }
        }
      } catch {
        checks.push({ source: 'talent', ok: false, detail: `Talent at ${talentBase} is not answering.` })
      }
    }
  }

  // 2. Local whisper binary + model + ffmpeg
  const ffmpegPath = findExecutable('ffmpeg', opts.pathEnv)
  checks.push({
    source: 'ffmpeg',
    ok: Boolean(ffmpegPath),
    detail: ffmpegPath
      ? `Found ffmpeg at ${ffmpegPath} (can convert webm/mp3/m4a to 16 kHz WAV).`
      : 'ffmpeg was not found on PATH; local binary mode can only transcribe WAV files.',
  })

  const configuredBin = opts.whisperBin.trim()
  const modelPath = opts.whisperModel.trim()
  let foundBin: string | undefined
  let foundFlags: VerifiedFlags | undefined
  let binaryDetail = ''

  if (configuredBin) {
    const candidate = findExecutable(configuredBin, opts.pathEnv)
    if (!candidate) {
      binaryDetail = `Configured whisper.bin ("${configuredBin}") was not found or is not executable.`
    } else {
      const inspected = await inspectBinary(candidate, false)
      if (!inspected.ok || !inspected.flags) {
        binaryDetail = inspected.detail
      } else {
        foundBin = candidate
        foundFlags = inspected.flags
      }
    }
  } else {
    const candidates = ['whisper-cli', 'whisper-cpp', 'main']
    const notes: string[] = []
    for (const name of candidates) {
      const candidate = findExecutable(name, opts.pathEnv)
      if (!candidate) continue
      const inspected = await inspectBinary(candidate, name === 'main')
      if (inspected.ok && inspected.flags) {
        foundBin = candidate
        foundFlags = inspected.flags
        break
      }
      notes.push(inspected.detail)
    }
    if (!foundBin) {
      binaryDetail = notes.length
        ? notes.join(' ')
        : 'No whisper-cli, whisper-cpp, or main binary was found on PATH.'
    }
  }

  let resolvedModel: string | undefined
  if (foundBin && foundFlags) {
    if (!modelPath) {
      binaryDetail = `Found whisper binary at ${foundBin}, but setting whisper.model is empty. Set it to a GGML model file (for example ggml-base.en.bin).`
      checks.push({ source: 'binary', ok: false, detail: binaryDetail })
    } else {
      const fullModel = resolve(modelPath)
      let modelExists = false
      try {
        modelExists = existsSync(fullModel) && statSync(fullModel).isFile()
      } catch {
        modelExists = false
      }
      if (!modelExists) {
        binaryDetail = `Found whisper binary at ${foundBin}, but setting whisper.model ("${modelPath}") was not found.`
        checks.push({ source: 'binary', ok: false, detail: binaryDetail })
      } else {
        resolvedModel = fullModel
        binaryDetail = `Found whisper binary at ${foundBin} with model ${fullModel} (flags: ${formatFlagList(foundFlags).join(' ')}).`
        checks.push({ source: 'binary', ok: true, detail: binaryDetail })
        if (selected.kind === 'none') {
          selected = {
            kind: 'binary',
            bin: foundBin,
            model: fullModel,
            flags: foundFlags,
            ffmpeg: ffmpegPath,
            local: true,
          }
        }
      }
    }
  } else {
    checks.push({ source: 'binary', ok: false, detail: binaryDetail })
  }

  // Plain-word summary
  if (selected.kind === 'http') {
    const via = selected.source === 'talent' ? 'Talent transcription endpoint' : 'transcription server'
    return {
      engine: selected,
      status: {
        available: true,
        engine: 'http',
        summary: `Ready: using ${via} at ${selected.url}.`,
        checks,
        url: selected.url,
        ffmpeg: ffmpegPath,
        local: selected.local,
      },
    }
  }

  if (selected.kind === 'binary') {
    const ffNote = selected.ffmpeg
      ? 'ffmpeg is available for webm, mp3, and m4a recordings.'
      : 'ffmpeg is not installed, so only WAV recordings can be transcribed.'
    return {
      engine: selected,
      status: {
        available: true,
        engine: 'binary',
        summary: `Ready: using local binary ${selected.bin} with model ${selected.model}. ${ffNote}`,
        checks,
        bin: selected.bin,
        model: selected.model,
        flags: formatFlagList(selected.flags),
        ffmpeg: selected.ffmpeg,
        local: true,
      },
    }
  }

  // Nothing available: craft the most helpful plain-word reason
  const urlCheck = checks.find((c) => c.source === 'url')
  const binCheck = checks.find((c) => c.source === 'binary')
  let summary = 'No transcription engine is ready. Set whisper.url to a whisper-server address, or install whisper-cli and set whisper.model.'
  if (configuredUrl && urlCheck && !urlCheck.ok) {
    summary = `No transcription engine is ready. ${urlCheck.detail}`
  } else if (foundBin && binCheck && !binCheck.ok) {
    summary = `No transcription engine is ready. ${binCheck.detail}`
  } else if (configuredBin && binCheck && !binCheck.ok) {
    summary = `No transcription engine is ready. ${binCheck.detail}`
  }

  return {
    engine: { kind: 'none' },
    status: {
      available: false,
      engine: 'none',
      summary,
      checks,
      ...(foundBin ? { bin: foundBin } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(ffmpegPath ? { ffmpeg: ffmpegPath } : {}),
    },
  }
}

export function cleanTranscript(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*\[\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\s*-->\s*\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\]\s*/, '').trim())
    .filter((line) => line.length > 0)
  return lines.join('\n').trim()
}

export interface TranscribeAudioResult {
  text: string
  seconds: number
}

export async function runTranscriptionWithMeta(
  engine: ResolvedEngine,
  filePath: string,
  opts: TranscribeRunOpts = {},
): Promise<TranscribeAudioResult> {
  if (engine.kind === 'none') {
    throw new ToolError('No transcription engine is configured or available. Set whisper.url or whisper.model.', 503)
  }
  if (!existsSync(filePath)) {
    throw new ToolError('The audio file does not exist.', 404)
  }
  const ext = audioExtension(filePath)
  if (!AUDIO_EXTS.has(ext)) {
    throw new ToolError(`Cannot transcribe ".${ext || 'unknown'}" files. Only audio recordings are supported.`, 415)
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const started = Date.now()
  const elapsedSeconds = () => Math.round((Date.now() - started) / 10) / 100

  if (engine.kind === 'http') {
    const doFetch = opts.fetch ?? fetch
    const bytes = readFileSync(filePath)
    const form = new FormData()
    const mime = AUDIO_MIME[ext] ?? 'application/octet-stream'
    form.append('file', new Blob([bytes], { type: mime }), basename(filePath))
    form.append('response_format', 'json')
    let res: Response
    try {
      res = await doFetch(engine.url, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new ToolError(`Transcription server request failed: ${msg}`, 502)
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 240)
      throw new ToolError(`Transcription server returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`, res.status === 415 ? 415 : 502)
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('application/json')) {
      const j: any = await res.json().catch(() => null)
      if (!j || typeof j.text !== 'string') {
        throw new ToolError('Transcription server returned unexpected JSON without a "text" field.', 502)
      }
      const seconds = typeof j.duration === 'number' && Number.isFinite(j.duration) && j.duration >= 0
        ? Math.round(j.duration * 100) / 100
        : elapsedSeconds()
      return { text: cleanTranscript(j.text), seconds }
    }
    const txt = await res.text()
    try {
      const j = JSON.parse(txt)
      if (j && typeof j.text === 'string') {
        const seconds = typeof j.duration === 'number' && Number.isFinite(j.duration) && j.duration >= 0
          ? Math.round(j.duration * 100) / 100
          : elapsedSeconds()
        return { text: cleanTranscript(j.text), seconds }
      }
    } catch {
      /* plain text response */
    }
    return { text: cleanTranscript(txt), seconds: elapsedSeconds() }
  }

  // Local binary path
  let audioPath = filePath
  let tmpWav: string | undefined
  try {
    if (!BINARY_NATIVE_EXTS.has(ext)) {
      if (!engine.ffmpeg) {
        throw new ToolError(
          `Cannot transcribe .${ext} audio with the local whisper binary because ffmpeg is not installed. Only WAV files are supported without ffmpeg, or configure whisper.url.`,
          415,
        )
      }
      tmpWav = join(tmpdir(), `miracle-whisper-${process.pid}-${randomBytes(6).toString('hex')}.wav`)
      const conv = await runExec(
        engine.ffmpeg,
        ['-y', '-i', filePath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', tmpWav],
        FFMPEG_TIMEOUT_MS,
        2 * 1024 * 1024,
      )
      if (conv.error || !existsSync(tmpWav)) {
        const why = conv.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200) || conv.error?.message || 'unknown error'
        throw new ToolError(`ffmpeg could not convert the audio to 16 kHz WAV: ${why}`, 422)
      }
      audioPath = tmpWav
    }

    const wavSec = wavDurationSeconds(audioPath)
    const args: string[] = [engine.flags.model, engine.model]
    if (engine.flags.noTimestamps) args.push(engine.flags.noTimestamps)
    if (engine.flags.noPrints) args.push(engine.flags.noPrints)
    if (engine.flags.file) args.push(engine.flags.file, audioPath)
    else args.push(audioPath)

    const run = await runExec(engine.bin, args, timeoutMs)
    if (run.error) {
      if (run.error.killed || run.error.signal === 'SIGTERM') {
        throw new ToolError('Transcription timed out after 10 minutes.', 504)
      }
      const why = run.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 240) || run.error.message
      throw new ToolError(`Whisper binary failed: ${why}`, 502)
    }
    return { text: cleanTranscript(run.stdout), seconds: wavSec ?? elapsedSeconds() }
  } finally {
    if (tmpWav) {
      try { unlinkSync(tmpWav) } catch { /* ignore */ }
    }
  }
}

export async function runTranscription(engine: ResolvedEngine, filePath: string, opts: TranscribeRunOpts = {}): Promise<string> {
  return (await runTranscriptionWithMeta(engine, filePath, opts)).text
}
