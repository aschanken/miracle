// Minimal POSIX ustar (+ PAX extended header) streaming .tar.gz writer.
// Zero external dependencies; archives are standard tarballs readable by GNU/BSD tar and scripts/restore.mjs.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { createGzip } from 'node:zlib'

const BLOCK = 512
const ZERO_BLOCK = Buffer.alloc(BLOCK)

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = length - 1
  const oct = Math.max(0, Math.floor(value)).toString(8)
  const str = oct.length > digits ? '7'.repeat(digits) : oct.padStart(digits, '0')
  buf.write(str, offset, digits, 'ascii')
  buf[offset + digits] = 0
}

function asciiFallback(str: string, maxLen: number): string {
  // Strip non-ASCII for the legacy ustar slot; the PAX header carries the exact UTF-8 string.
  const clean = str.replace(/[^\x20-\x7e]/g, '_')
  return clean.length <= maxLen ? clean : clean.slice(clean.length - maxLen)
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  const bodyLen = Buffer.byteLength(body, 'utf8')
  let total = bodyLen + 1
  while (true) {
    const next = String(total).length + bodyLen
    if (next === total) break
    total = next
  }
  return Buffer.from(`${total}${body}`, 'utf8')
}

function buildHeader(opts: {
  name: string
  typeflag: '0' | '2' | '5' | 'x'
  size: number
  mode: number
  mtime: number
  linkname?: string
}): Buffer {
  const h = Buffer.alloc(BLOCK)
  const nameBytes = Buffer.byteLength(opts.name, 'utf8')
  let ustarName = opts.name
  let prefix = ''
  if (nameBytes > 100 && !/[^\x20-\x7e]/.test(opts.name)) {
    const slash = opts.name.lastIndexOf('/', 155)
    if (slash > 0 && opts.name.length - slash - 1 <= 100) {
      prefix = opts.name.slice(0, slash)
      ustarName = opts.name.slice(slash + 1)
    }
  }
  h.write(asciiFallback(ustarName, 100), 0, 100, 'ascii')
  writeOctal(h, 100, 8, opts.mode & 0o7777)
  writeOctal(h, 108, 8, 0)
  writeOctal(h, 116, 8, 0)
  writeOctal(h, 124, 12, opts.size)
  writeOctal(h, 136, 12, Math.floor(opts.mtime))
  // Checksum field is filled with spaces during computation.
  h.fill(0x20, 148, 156)
  h.write(opts.typeflag, 156, 1, 'ascii')
  if (opts.linkname) h.write(asciiFallback(opts.linkname, 100), 157, 100, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  writeOctal(h, 329, 8, 0)
  writeOctal(h, 337, 8, 0)
  if (prefix) h.write(asciiFallback(prefix, 155), 345, 155, 'ascii')

  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += h[i]
  const chk = sum.toString(8).padStart(6, '0')
  h.write(chk, 148, 6, 'ascii')
  h[154] = 0
  h[155] = 0x20
  return h
}

function needsPax(name: string, size: number, linkname?: string): boolean {
  if (/[^\x20-\x7e]/.test(name) || Buffer.byteLength(name, 'utf8') > 100) return true
  if (linkname && (/[^\x20-\x7e]/.test(linkname) || Buffer.byteLength(linkname, 'utf8') > 100)) return true
  if (size > 0o77777777777) return true
  return false
}

async function writeChunk(stream: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => { cleanup(); resolve() }
      const onError = (err: Error) => { cleanup(); reject(err) }
      const cleanup = () => {
        stream.off('drain', onDrain)
        stream.off('error', onError)
      }
      stream.on('drain', onDrain)
      stream.on('error', onError)
    })
  }
}

async function writePaxIfNeeded(
  out: NodeJS.WritableStream,
  name: string,
  size: number,
  mtime: number,
  linkname?: string,
): Promise<void> {
  if (!needsPax(name, size, linkname)) return
  const parts: Buffer[] = [paxRecord('path', name)]
  if (linkname) parts.push(paxRecord('linkpath', linkname))
  if (size > 0o77777777777) parts.push(paxRecord('size', String(size)))
  const payload = Buffer.concat(parts)
  const paxHeader = buildHeader({
    name: `PaxHeaders.0/${asciiFallback(name, 80)}`,
    typeflag: 'x',
    size: payload.length,
    mode: 0o644,
    mtime,
  })
  await writeChunk(out, paxHeader)
  await writeChunk(out, payload)
  const rem = payload.length % BLOCK
  if (rem) await writeChunk(out, ZERO_BLOCK.subarray(0, BLOCK - rem))
}

export interface TarEntry {
  /** Archive-relative POSIX path (no leading slash). */
  arcPath: string
  /** Absolute path on disk. */
  fsPath: string
}

export interface TarResult {
  size: number
  sha256: string
  entries: number
}

/** Collect archive entries from a root directory, skipping excluded top-level names. */
export function collectEntries(
  rootDir: string,
  excludeTop: ReadonlySet<string>,
): TarEntry[] {
  const out: TarEntry[] = []
  const walk = (absDir: string, relPrefix: string) => {
    const names = readdirSync(absDir).sort()
    for (const name of names) {
      if (!relPrefix && excludeTop.has(name)) continue
      // Skip transient Orison atomic-write temp files.
      if (name.startsWith('.tmp-')) continue
      const fsPath = join(absDir, name)
      const arcPath = relPrefix ? `${relPrefix}/${name}` : name
      let st
      try { st = lstatSync(fsPath) } catch { continue }
      if (st.isDirectory()) {
        out.push({ arcPath: `${arcPath}/`, fsPath })
        walk(fsPath, arcPath)
      } else if (st.isFile() || st.isSymbolicLink()) {
        out.push({ arcPath, fsPath })
      }
    }
  }
  walk(rootDir, '')
  return out
}

/** Stream the given entries into a .tar.gz file and return its byte size and SHA-256 hex digest. */
export async function writeTarGz(outPath: string, entries: TarEntry[]): Promise<TarResult> {
  const gzip = createGzip({ level: 6 })
  const hash = createHash('sha256')
  let totalBytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      totalBytes += chunk.length
      hash.update(chunk)
      cb(null, chunk)
    },
  })
  const fileOut = createWriteStream(outPath)

  const finished = new Promise<void>((resolve, reject) => {
    const fail = (err: Error) => reject(err)
    gzip.on('error', fail)
    meter.on('error', fail)
    fileOut.on('error', fail)
    fileOut.on('finish', resolve)
  })

  gzip.pipe(meter).pipe(fileOut)

  let count = 0
  try {
    for (const entry of entries) {
      let st
      try { st = lstatSync(entry.fsPath) } catch { continue }
      const mtime = st.mtimeMs / 1000
      const cleanPath = entry.arcPath.replace(/\\/g, '/').replace(/^\/+/, '')

      if (st.isDirectory()) {
        const dirName = cleanPath.endsWith('/') ? cleanPath : `${cleanPath}/`
        await writePaxIfNeeded(gzip, dirName, 0, mtime)
        await writeChunk(gzip, buildHeader({ name: dirName, typeflag: '5', size: 0, mode: st.mode || 0o755, mtime }))
        count++
      } else if (st.isSymbolicLink()) {
        const target = readlinkSync(entry.fsPath)
        await writePaxIfNeeded(gzip, cleanPath, 0, mtime, target)
        await writeChunk(gzip, buildHeader({ name: cleanPath, typeflag: '2', size: 0, mode: 0o777, mtime, linkname: target }))
        count++
      } else if (st.isFile()) {
        const size = st.size
        await writePaxIfNeeded(gzip, cleanPath, size, mtime)
        await writeChunk(gzip, buildHeader({ name: cleanPath, typeflag: '0', size, mode: st.mode || 0o644, mtime }))

        let written = 0
        await new Promise<void>((resolve, reject) => {
          const rs = createReadStream(entry.fsPath)
          rs.on('error', reject)
          rs.on('data', (raw: Buffer | string) => {
            const buf = typeof raw === 'string' ? Buffer.from(raw) : raw
            const remaining = size - written
            if (remaining <= 0) return
            const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf
            written += slice.length
            if (!gzip.write(slice)) {
              rs.pause()
              gzip.once('drain', () => rs.resume())
            }
          })
          rs.on('end', resolve)
        })
        if (written < size) {
          // If the file shrank during read, pad remaining declared bytes with NULs so tar framing stays valid.
          let pad = size - written
          while (pad > 0) {
            const n = Math.min(pad, BLOCK)
            await writeChunk(gzip, ZERO_BLOCK.subarray(0, n))
            pad -= n
          }
        }
        const rem = size % BLOCK
        if (rem) await writeChunk(gzip, ZERO_BLOCK.subarray(0, BLOCK - rem))
        count++
      }
    }

    // Standard tar end-of-archive marker: two 512-byte zero blocks.
    await writeChunk(gzip, ZERO_BLOCK)
    await writeChunk(gzip, ZERO_BLOCK)
    gzip.end()
    await finished
  } catch (err) {
    gzip.destroy()
    fileOut.destroy()
    throw err
  }

  return { size: totalBytes, sha256: hash.digest('hex'), entries: count }
}
