// Backup encryption (MIRBAK01): AES-256-GCM with scrypt key derivation.
//
// File layout for `.tar.gz.enc` (documented so snapshots can be decrypted without Miracle):
//   Bytes  0..8   : ASCII magic "MIRBAK01" (8 bytes)
//   Bytes  8..12  : scrypt N (uint32 big-endian, default 16384)
//   Bytes 12..16  : scrypt r (uint32 big-endian, default 8)
//   Bytes 16..20  : scrypt p (uint32 big-endian, default 1)
//   Bytes 20..36  : random salt (16 bytes)
//   Bytes 36..48  : random AES-256-GCM nonce / IV (12 bytes)
//   Bytes 48..L-16: AES-256-GCM ciphertext (AAD = the 48-byte header above)
//   Bytes L-16..L : AES-256-GCM authentication tag (16 bytes)
//
// Key = scrypt(passphrase_utf8, salt, keylen=32, { N, r, p })
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import { createReadStream, createWriteStream, openSync, readSync, closeSync, statSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'

export const MAGIC = Buffer.from('MIRBAK01', 'ascii')
export const HEADER_SIZE = 48
export const TAG_SIZE = 16
export const DEFAULT_SCRYPT = { N: 16384, r: 8, p: 1 } as const

export interface EncHeader {
  N: number
  r: number
  p: number
  salt: Buffer
  iv: Buffer
  raw: Buffer
}

export function encodeHeader(salt: Buffer, iv: Buffer, params = DEFAULT_SCRYPT): Buffer {
  const h = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(h, 0)
  h.writeUInt32BE(params.N, 8)
  h.writeUInt32BE(params.r, 12)
  h.writeUInt32BE(params.p, 16)
  salt.copy(h, 20, 0, 16)
  iv.copy(h, 36, 0, 12)
  return h
}

export function parseHeader(raw: Buffer): EncHeader {
  if (raw.length < HEADER_SIZE || !raw.subarray(0, 8).equals(MAGIC)) {
    throw new Error('Not a Miracle encrypted backup (missing MIRBAK01 header).')
  }
  const N = raw.readUInt32BE(8)
  const r = raw.readUInt32BE(12)
  const p = raw.readUInt32BE(16)
  if (N < 1024 || N > (1 << 20) || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) {
    throw new Error('Encrypted backup header has unsupported scrypt parameters.')
  }
  return {
    N, r, p,
    salt: Buffer.from(raw.subarray(20, 36)),
    iv: Buffer.from(raw.subarray(36, 48)),
    raw: Buffer.from(raw.subarray(0, HEADER_SIZE)),
  }
}

export function deriveKey(passphrase: string, salt: Buffer, params: { N: number; r: number; p: number }): Buffer {
  const maxmem = Math.max(64 * 1024 * 1024, 256 * params.N * params.r)
  return scryptSync(passphrase, salt, 32, { N: params.N, r: params.r, p: params.p, maxmem })
}

/** Stream-compute SHA-256 hex digest and byte size of a file on disk. */
export async function hashFile(filePath: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  let size = 0
  await new Promise<void>((resolve, reject) => {
    const rs = createReadStream(filePath)
    rs.on('error', reject)
    rs.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      hash.update(buf)
    })
    rs.on('end', resolve)
  })
  return { sha256: hash.digest('hex'), size }
}

/** Encrypt `srcPath` into `dstPath` in MIRBAK01 format; returns the encrypted file's byte size and SHA-256. */
export async function encryptFile(srcPath: string, dstPath: string, passphrase: string): Promise<{ sha256: string; size: number }> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const header = encodeHeader(salt, iv)
  const key = deriveKey(passphrase, salt, DEFAULT_SCRYPT)

  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(header)

  const hash = createHash('sha256')
  let size = 0
  const out = createWriteStream(dstPath)

  const writeOut = (buf: Buffer) => new Promise<void>((resolve, reject) => {
    hash.update(buf)
    size += buf.length
    if (out.write(buf)) { resolve(); return }
    const onDrain = () => { out.off('error', onErr); resolve() }
    const onErr = (e: Error) => { out.off('drain', onDrain); reject(e) }
    out.once('drain', onDrain)
    out.once('error', onErr)
  })

  try {
    await writeOut(header)
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk)
        size += chunk.length
        cb(null, chunk)
      },
    })
    await pipeline(createReadStream(srcPath), cipher, meter, out, { end: false })
    const tag = cipher.getAuthTag()
    await new Promise<void>((resolve, reject) => {
      hash.update(tag)
      size += tag.length
      out.once('error', reject)
      out.end(tag, () => resolve())
    })
  } catch (err) {
    out.destroy()
    throw err
  }

  return { sha256: hash.digest('hex'), size }
}

/** Decrypt a MIRBAK01 file into `dstPath`. Throws on wrong passphrase or any tampering. */
export async function decryptFile(srcPath: string, dstPath: string, passphrase: string): Promise<{ size: number }> {
  const st = statSync(srcPath)
  if (st.size < HEADER_SIZE + TAG_SIZE) {
    throw new Error('Encrypted backup file is truncated.')
  }
  const fd = openSync(srcPath, 'r')
  const headerBuf = Buffer.alloc(HEADER_SIZE)
  const tagBuf = Buffer.alloc(TAG_SIZE)
  try {
    if (readSync(fd, headerBuf, 0, HEADER_SIZE, 0) !== HEADER_SIZE) throw new Error('Could not read backup header.')
    if (readSync(fd, tagBuf, 0, TAG_SIZE, st.size - TAG_SIZE) !== TAG_SIZE) throw new Error('Could not read backup authentication tag.')
  } finally {
    closeSync(fd)
  }

  const hdr = parseHeader(headerBuf)
  const key = deriveKey(passphrase, hdr.salt, hdr)
  const decipher = createDecipheriv('aes-256-gcm', key, hdr.iv)
  decipher.setAAD(hdr.raw)
  decipher.setAuthTag(tagBuf)

  let size = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length
      cb(null, chunk)
    },
  })

  try {
    const bodyEnd = st.size - TAG_SIZE - 1
    const rs = bodyEnd >= HEADER_SIZE
      ? createReadStream(srcPath, { start: HEADER_SIZE, end: bodyEnd })
      : Readable.from([])
    await pipeline(rs, decipher, meter, createWriteStream(dstPath))
  } catch (err: any) {
    if (String(err?.message ?? '').includes('authenticate')) {
      throw new Error('Decryption failed: wrong passphrase or corrupted backup file.')
    }
    throw err
  }

  return { size }
}
