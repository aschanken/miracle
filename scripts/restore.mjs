#!/usr/bin/env node
/**
 * Standalone Miracle backup restore utility (zero external dependencies, Node 22+).
 *
 * Usage:
 *   node scripts/restore.mjs <snapshot.tar.gz | snapshot.tar.gz.enc> <empty-target-dir> [options]
 *
 * Options:
 *   --passphrase <secret>        Passphrase for encrypted (.tar.gz.enc) snapshots
 *   --passphrase-env <VAR>       Read passphrase from environment variable VAR
 *   --sha256 <hex>               Expected SHA-256 hex digest (auto-checked against <file>.sha256 if present)
 *   (Also honours MIRACLE_BACKUP_PASSPHRASE env var when --passphrase is omitted.)
 *
 * MIRBAK01 encrypted file format (so snapshots can be decrypted without Miracle):
 *   Bytes  0..8    ASCII magic "MIRBAK01" (8 bytes)
 *   Bytes  8..12   scrypt N (uint32 big-endian, default 16384)
 *   Bytes 12..16   scrypt r (uint32 big-endian, default 8)
 *   Bytes 16..20   scrypt p (uint32 big-endian, default 1)
 *   Bytes 20..36   random salt (16 bytes)
 *   Bytes 36..48   random AES-256-GCM nonce / IV (12 bytes)
 *   Bytes 48..L-16 AES-256-GCM ciphertext (AAD = bytes 0..48)
 *   Bytes L-16..L  AES-256-GCM authentication tag (16 bytes)
 *   Key = scrypt(passphrase_utf8, salt, keylen=32, { N, r, p })
 */
import { createDecipheriv, createHash, scryptSync } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createGunzip } from 'node:zlib'

const MAGIC = Buffer.from('MIRBAK01', 'ascii')
const HEADER_SIZE = 48
const TAG_SIZE = 16
const BLOCK = 512

function usage(msg) {
  if (msg) console.error(`Error: ${msg}\n`)
  console.error('Usage: node scripts/restore.mjs <snapshot.tar.gz|.tar.gz.enc> <empty-target-dir> [--passphrase <p> | --passphrase-env <VAR>] [--sha256 <hex>]')
  process.exit(1)
}

function parseArgs(argv) {
  const pos = []
  let passphrase
  let sha256
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--passphrase') {
      passphrase = argv[++i]
      if (passphrase === undefined) usage('--passphrase requires a value.')
    } else if (a === '--passphrase-env') {
      const envName = argv[++i]
      if (!envName) usage('--passphrase-env requires a variable name.')
      passphrase = process.env[envName]
    } else if (a === '--sha256') {
      sha256 = argv[++i]
      if (!sha256) usage('--sha256 requires a hex digest.')
    } else if (a === '-h' || a === '--help') {
      usage()
    } else if (a.startsWith('-')) {
      usage(`Unknown option: ${a}`)
    } else {
      pos.push(a)
    }
  }
  if (pos.length !== 2) usage('Expected <snapshot> and <empty-target-dir>.')
  if (passphrase === undefined && process.env.MIRACLE_BACKUP_PASSPHRASE) {
    passphrase = process.env.MIRACLE_BACKUP_PASSPHRASE
  }
  return { snapshotPath: resolve(pos[0]), targetDir: resolve(pos[1]), passphrase, sha256 }
}

async function hashFile(filePath) {
  const h = createHash('sha256')
  let size = 0
  await new Promise((res, rej) => {
    const rs = createReadStream(filePath)
    rs.on('error', rej)
    rs.on('data', (c) => { size += c.length; h.update(c) })
    rs.on('end', res)
  })
  return { sha256: h.digest('hex'), size }
}

function readSidecarSha(filePath) {
  const sidecar = `${filePath}.sha256`
  if (!existsSync(sidecar)) return undefined
  const token = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0]
  return /^[0-9a-f]{64}$/i.test(token) ? token.toLowerCase() : undefined
}

function isEncryptedSnapshot(filePath) {
  const fd = openSync(filePath, 'r')
  const head = Buffer.alloc(8)
  try {
    const n = readSync(fd, head, 0, 8, 0)
    return n === 8 && head.equals(MAGIC)
  } finally {
    closeSync(fd)
  }
}

async function decryptMirbak(srcPath, dstPath, passphrase) {
  if (!passphrase) {
    throw new Error('Snapshot is encrypted. Pass --passphrase, --passphrase-env, or set MIRACLE_BACKUP_PASSPHRASE.')
  }
  const st = statSync(srcPath)
  if (st.size < HEADER_SIZE + TAG_SIZE) {
    throw new Error('Encrypted snapshot is truncated.')
  }
  const fd = openSync(srcPath, 'r')
  const header = Buffer.alloc(HEADER_SIZE)
  const tag = Buffer.alloc(TAG_SIZE)
  try {
    if (readSync(fd, header, 0, HEADER_SIZE, 0) !== HEADER_SIZE) throw new Error('Could not read MIRBAK01 header.')
    if (readSync(fd, tag, 0, TAG_SIZE, st.size - TAG_SIZE) !== TAG_SIZE) throw new Error('Could not read GCM tag.')
  } finally {
    closeSync(fd)
  }
  if (!header.subarray(0, 8).equals(MAGIC)) {
    throw new Error('Not a MIRBAK01 encrypted snapshot.')
  }
  const N = header.readUInt32BE(8)
  const r = header.readUInt32BE(12)
  const p = header.readUInt32BE(16)
  if (N < 1024 || N > (1 << 20) || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) {
    throw new Error('Unsupported scrypt parameters in encrypted backup header.')
  }
  const salt = header.subarray(20, 36)
  const iv = header.subarray(36, 48)
  const maxmem = Math.max(64 * 1024 * 1024, 256 * N * r)
  const key = scryptSync(passphrase, salt, 32, { N, r, p, maxmem })

  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(header)
  decipher.setAuthTag(tag)

  const bodyEnd = st.size - TAG_SIZE - 1
  const rs = bodyEnd >= HEADER_SIZE
    ? createReadStream(srcPath, { start: HEADER_SIZE, end: bodyEnd })
    : Readable.from([])

  try {
    await pipeline(rs, decipher, createWriteStream(dstPath))
  } catch (err) {
    if (String(err?.message ?? '').includes('authenticate')) {
      throw new Error('Decryption failed: wrong passphrase or corrupted snapshot.')
    }
    throw err
  }
}

function parseOctal(buf, start, len) {
  const s = buf.subarray(start, start + len).toString('ascii').replace(/\0.*$/, '').trim()
  return s ? parseInt(s, 8) : 0
}

function parseString(buf, start, len) {
  const slice = buf.subarray(start, start + len)
  const nul = slice.indexOf(0)
  return (nul >= 0 ? slice.subarray(0, nul) : slice).toString('utf8')
}

function parsePax(buf) {
  const kv = {}
  let pos = 0
  while (pos < buf.length) {
    const sp = buf.indexOf(0x20, pos)
    if (sp < 0) break
    const len = parseInt(buf.subarray(pos, sp).toString('ascii'), 10)
    if (!Number.isFinite(len) || len <= 0 || pos + len > buf.length) break
    const rec = buf.subarray(sp + 1, pos + len - 1).toString('utf8')
    const eq = rec.indexOf('=')
    if (eq > 0) kv[rec.slice(0, eq)] = rec.slice(eq + 1)
    pos += len
  }
  return kv
}

function safeResolve(targetDir, entryName) {
  const clean = entryName.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (!clean || clean === '.') return null
  if (clean.startsWith('/') || isAbsolute(clean)) {
    throw new Error(`Refusing absolute archive entry: ${entryName}`)
  }
  const parts = clean.split('/')
  if (parts.some((p) => p === '..' || p === '' || p.includes('\0'))) {
    throw new Error(`Refusing unsafe archive entry: ${entryName}`)
  }
  const dest = resolve(targetDir, normalize(clean))
  const root = resolve(targetDir)
  if (dest !== root && !dest.startsWith(root + sep)) {
    throw new Error(`Archive entry escapes target folder: ${entryName}`)
  }
  return dest
}

async function extractTarGz(tarGzPath, targetDir) {
  const gunzip = createGunzip()
  const rs = createReadStream(tarGzPath)
  rs.on('error', (err) => gunzip.destroy(err))
  rs.pipe(gunzip)

  const iter = gunzip[Symbol.asyncIterator]()
  let stash = Buffer.alloc(0)
  let eof = false

  async function readExact(n) {
    while (stash.length < n && !eof) {
      const next = await iter.next()
      if (next.done) { eof = true; break }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
      stash = stash.length ? Buffer.concat([stash, chunk]) : chunk
    }
    if (stash.length < n) return null
    const out = stash.subarray(0, n)
    stash = stash.subarray(n)
    return out
  }

  async function drainToFile(filePath, byteCount, mode, mtime) {
    mkdirSync(dirname(filePath), { recursive: true })
    const ws = createWriteStream(filePath, { mode: mode & 0o777 })
    let left = byteCount
    try {
      while (left > 0) {
        if (!stash.length) {
          const next = await iter.next()
          if (next.done) throw new Error(`Unexpected EOF while extracting ${filePath}`)
          stash = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
        }
        const take = Math.min(left, stash.length)
        const slice = stash.subarray(0, take)
        stash = stash.subarray(take)
        left -= take
        if (!ws.write(slice)) {
          await new Promise((res, rej) => {
            const onDrain = () => { ws.off('error', onErr); res() }
            const onErr = (e) => { ws.off('drain', onDrain); rej(e) }
            ws.once('drain', onDrain)
            ws.once('error', onErr)
          })
        }
      }
      await new Promise((res, rej) => { ws.once('error', rej); ws.end(res) })
    } catch (err) {
      ws.destroy()
      throw err
    }
    try { if (mode) chmodSync(filePath, mode & 0o777) } catch { /* Windows/umask */ }
    if (mtime > 0) {
      try { utimesSync(filePath, mtime, mtime) } catch { /* ignore */ }
    }
  }

  let files = 0
  let dirs = 0
  let paxNext = null
  let gnuLongName = null
  let gnuLongLink = null

  while (true) {
    const header = await readExact(BLOCK)
    if (!header) break
    if (header.every((b) => b === 0)) break

    // Verify header checksum.
    const wantSum = parseOctal(header, 148, 8)
    let gotSum = 0
    for (let i = 0; i < BLOCK; i++) gotSum += (i >= 148 && i < 156) ? 0x20 : header[i]
    if (wantSum !== gotSum) {
      throw new Error(`Corrupted tar header checksum (expected ${wantSum}, got ${gotSum}).`)
    }

    const rawName = parseString(header, 0, 100)
    const prefix = parseString(header, 345, 155)
    let name = prefix ? `${prefix}/${rawName}` : rawName
    const mode = parseOctal(header, 100, 8)
    let size = parseOctal(header, 124, 12)
    const mtime = parseOctal(header, 136, 12)
    const typeflag = String.fromCharCode(header[156] || 0x30)
    let linkname = parseString(header, 157, 100)

    if (typeflag === 'x') {
      const data = await readExact(size)
      if (!data) throw new Error('Unexpected EOF inside PAX header.')
      const pad = (BLOCK - (size % BLOCK)) % BLOCK
      if (pad) await readExact(pad)
      paxNext = parsePax(data)
      continue
    }
    if (typeflag === 'L' || typeflag === 'K') {
      const data = await readExact(size)
      if (!data) throw new Error('Unexpected EOF inside GNU long header.')
      const pad = (BLOCK - (size % BLOCK)) % BLOCK
      if (pad) await readExact(pad)
      const val = data.toString('utf8').replace(/\0+$/, '')
      if (typeflag === 'L') gnuLongName = val
      else gnuLongLink = val
      continue
    }

    if (paxNext) {
      if (paxNext.path) name = paxNext.path
      if (paxNext.linkpath) linkname = paxNext.linkpath
      if (paxNext.size) size = Number(paxNext.size)
      paxNext = null
    }
    if (gnuLongName !== null) { name = gnuLongName; gnuLongName = null }
    if (gnuLongLink !== null) { linkname = gnuLongLink; gnuLongLink = null }

    const dest = safeResolve(targetDir, name)
    const pad = (BLOCK - (size % BLOCK)) % BLOCK

    if (typeflag === '5' || name.endsWith('/')) {
      if (dest) {
        mkdirSync(dest, { recursive: true })
        dirs++
      }
      if (size > 0) await readExact(size)
      if (pad) await readExact(pad)
    } else if (typeflag === '2') {
      if (dest) {
        if (isAbsolute(linkname)) throw new Error(`Refusing absolute symlink target: ${linkname}`)
        const resolvedTarget = resolve(dirname(dest), linkname)
        const root = resolve(targetDir)
        if (resolvedTarget !== root && !resolvedTarget.startsWith(root + sep)) {
          throw new Error(`Refusing symlink escaping target folder: ${name} -> ${linkname}`)
        }
        mkdirSync(dirname(dest), { recursive: true })
        symlinkSync(linkname, dest)
        files++
      }
      if (size > 0) await readExact(size)
      if (pad) await readExact(pad)
    } else if (typeflag === '0' || typeflag === '\0') {
      if (dest) {
        await drainToFile(dest, size, mode || 0o644, mtime)
        files++
      } else if (size > 0) {
        await readExact(size)
      }
      if (pad) await readExact(pad)
    } else {
      // Unknown/global header (e.g. 'g'): skip payload cleanly.
      if (size > 0) await readExact(size)
      if (pad) await readExact(pad)
    }
  }

  return { files, dirs }
}

async function verifySqlite(targetDir) {
  const dbPath = join(targetDir, 'miracle.db')
  if (!existsSync(dbPath)) return { checked: false }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('PRAGMA integrity_check').get()
    const ok = row?.integrity_check === 'ok'
    if (!ok) throw new Error(`Restored miracle.db failed integrity_check: ${JSON.stringify(row)}`)
    return { checked: true, ok: true }
  } finally {
    db.close()
  }
}

export async function restoreSnapshot({ snapshotPath, targetDir, passphrase, sha256 }) {
  if (!existsSync(snapshotPath)) {
    throw new Error(`Snapshot not found: ${snapshotPath}`)
  }
  if (existsSync(targetDir)) {
    const st = statSync(targetDir)
    if (!st.isDirectory()) throw new Error(`Target path is not a directory: ${targetDir}`)
    if (readdirSync(targetDir).length > 0) {
      throw new Error(`Target folder is not empty: ${targetDir}`)
    }
  } else {
    mkdirSync(targetDir, { recursive: true })
  }

  const actual = await hashFile(snapshotPath)
  const expectedSha = (sha256 ? sha256.trim().toLowerCase() : undefined) ?? readSidecarSha(snapshotPath)
  let shaVerified = false
  if (expectedSha) {
    if (actual.sha256 !== expectedSha) {
      throw new Error(`SHA-256 mismatch: expected ${expectedSha}, got ${actual.sha256}`)
    }
    shaVerified = true
  }

  const encrypted = isEncryptedSnapshot(snapshotPath) || snapshotPath.endsWith('.enc')
  let tarGzPath = snapshotPath
  let workTmp = null

  try {
    if (encrypted) {
      workTmp = mkdtempSync(join(tmpdir(), 'miracle-restore-'))
      tarGzPath = join(workTmp, 'snapshot.tar.gz')
      await decryptMirbak(snapshotPath, tarGzPath, passphrase)
    }
    const extracted = await extractTarGz(tarGzPath, targetDir)
    const dbCheck = await verifySqlite(targetDir)
    return {
      files: extracted.files,
      dirs: extracted.dirs,
      encrypted,
      sha256: actual.sha256,
      shaVerified,
      dbOk: dbCheck.checked ? dbCheck.ok : undefined,
    }
  } finally {
    if (workTmp) rmSync(workTmp, { recursive: true, force: true })
  }
}

// Compared by real path: the installed app is reached through a `current` link.
const isMain = process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const res = await restoreSnapshot(args)
    const parts = [
      `Restored ${res.files} files (${res.dirs} dirs) into ${args.targetDir}`,
      res.encrypted ? 'decrypted (MIRBAK01)' : 'unencrypted',
      res.shaVerified ? 'sha256 verified' : `sha256=${res.sha256.slice(0, 12)}…`,
      res.dbOk ? 'miracle.db integrity ok' : null,
    ].filter(Boolean)
    console.log(parts.join(' · '))
  } catch (err) {
    console.error(`Restore failed: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
