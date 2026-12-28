// Standard Web Push crypto using node:crypto only:
// - VAPID P-256 keys and ES256 JWT (RFC 8292)
// - Message Encryption for Web Push with aes128gcm, ECDH P-256, and HKDF-SHA-256 (RFC 8291 + RFC 8188)
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto'

export interface VapidKeys {
  /** 65-byte uncompressed P-256 point, base64url encoded (browser applicationServerKey). */
  publicKey: string
  /** Full EC P-256 private JWK for signing ES256 JWTs. */
  jwk: JsonWebKey
}

export interface PushSubscriptionKeys {
  p256dh: string
  auth: string
}

export interface EncryptOptions {
  /** Override salt (16 bytes) for deterministic test vectors only. */
  salt?: Buffer
  /** Override ephemeral sender private key (32 bytes) for deterministic test vectors only. */
  asPrivateKey?: Buffer
  /** Record size in the RFC 8188 header (defaults to 4096). */
  recordSize?: number
}

const MAX_PLAINTEXT_BYTES = 3993
const DEFAULT_RECORD_SIZE = 4096
const KEY_INFO_PREFIX = Buffer.from('WebPush: info\0', 'ascii')
const CEK_INFO = Buffer.from('Content-Encoding: aes128gcm\0', 'ascii')
const NONCE_INFO = Buffer.from('Content-Encoding: nonce\0', 'ascii')

/** Decode base64 or base64url into a Buffer, rejecting invalid characters. */
export function decodeBase64Url(input: string): Buffer {
  const clean = input.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) {
    throw new Error('Invalid base64url encoding.')
  }
  return Buffer.from(clean, 'base64url')
}

function pad32(buf: Buffer): Buffer {
  if (buf.length === 32) return buf
  if (buf.length > 32) throw new Error('EC coordinate exceeds 32 bytes.')
  return Buffer.concat([Buffer.alloc(32 - buf.length), buf])
}

/** Convert a 65-byte uncompressed P-256 point into a Node KeyObject. */
export function p256PublicKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error('Expected a 65-byte uncompressed P-256 public key.')
  }
  const x = raw.subarray(1, 33).toString('base64url')
  const y = raw.subarray(33, 65).toString('base64url')
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x, y },
    format: 'jwk',
  })
}

/** Validate browser PushSubscription keys (65-byte P-256 point + 16-byte auth secret). */
export function validateSubscriptionKeys(keys: unknown): { p256dh: Buffer; auth: Buffer } {
  if (!keys || typeof keys !== 'object') {
    throw new Error('Subscription keys are required.')
  }
  const { p256dh, auth } = keys as Record<string, unknown>
  if (typeof p256dh !== 'string' || typeof auth !== 'string') {
    throw new Error('Subscription keys.p256dh and keys.auth are required.')
  }
  const uaPublic = decodeBase64Url(p256dh)
  // Validates both byte layout and that the point lies on P-256.
  p256PublicKeyFromRaw(uaPublic)
  const authSecret = decodeBase64Url(auth)
  if (authSecret.length !== 16) {
    throw new Error('Subscription auth secret must be 16 bytes.')
  }
  return { p256dh: uaPublic, auth: authSecret }
}

/** Generate a fresh VAPID P-256 keypair. */
export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = privateKey.export({ format: 'jwk' })
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error('Failed to export P-256 VAPID keypair.')
  }
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    pad32(Buffer.from(jwk.x, 'base64url')),
    pad32(Buffer.from(jwk.y, 'base64url')),
  ])
  return {
    publicKey: rawPub.toString('base64url'),
    jwk,
  }
}

/** Parse a stored Ark JSON payload back into VapidKeys, returning null if malformed. */
export function parseVapidKeys(raw: string | undefined): VapidKeys | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<VapidKeys>
    if (typeof parsed.publicKey !== 'string' || !parsed.jwk || typeof parsed.jwk !== 'object') return null
    const jwk = parsed.jwk
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || !jwk.d) return null
    // Verify the keys load cleanly.
    createPrivateKey({ key: jwk, format: 'jwk' })
    p256PublicKeyFromRaw(decodeBase64Url(parsed.publicKey))
    return { publicKey: parsed.publicKey, jwk }
  } catch {
    return null
  }
}

/** Create an RFC 8292 ES256 VAPID JWT and Authorization header value for a push endpoint. */
export function buildVapidAuth(
  endpoint: string,
  vapid: VapidKeys,
  opts: { subject?: string; ttlSeconds?: number; nowMs?: number } = {},
): { jwt: string; authorization: string } {
  const aud = new URL(endpoint).origin
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000)
  const ttl = Math.min(Math.max(60, Math.floor(opts.ttlSeconds ?? 12 * 3600)), 24 * 3600)
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({
      aud,
      exp: nowSec + ttl,
      sub: opts.subject ?? 'mailto:hub@miracle.local',
    }),
  ).toString('base64url')
  const signingInput = `${header}.${payload}`
  const privateKey = createPrivateKey({ key: vapid.jwk, format: 'jwk' })
  const sig = sign('sha256', Buffer.from(signingInput, 'ascii'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  const jwt = `${signingInput}.${sig.toString('base64url')}`
  return {
    jwt,
    authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
  }
}

/** Verify an ES256 VAPID JWT against a base64url-encoded 65-byte uncompressed public key. */
export function verifyVapidJwt(
  jwt: string,
  publicKeyBase64Url: string,
): { valid: boolean; header?: Record<string, unknown>; payload?: Record<string, unknown> } {
  const parts = jwt.split('.')
  if (parts.length !== 3) return { valid: false }
  try {
    const [hB64, pB64, sB64] = parts
    const header = JSON.parse(decodeBase64Url(hB64).toString('utf8')) as Record<string, unknown>
    const payload = JSON.parse(decodeBase64Url(pB64).toString('utf8')) as Record<string, unknown>
    if (header.alg !== 'ES256') return { valid: false, header, payload }
    const pubKey = p256PublicKeyFromRaw(decodeBase64Url(publicKeyBase64Url))
    const sig = decodeBase64Url(sB64)
    if (sig.length !== 64) return { valid: false, header, payload }
    const valid = verify(
      'sha256',
      Buffer.from(`${hB64}.${pB64}`, 'ascii'),
      { key: pubKey, dsaEncoding: 'ieee-p1363' },
      sig,
    )
    return { valid, header, payload }
  } catch {
    return { valid: false }
  }
}

/**
 * Encrypt a Web Push payload using RFC 8291 (aes128gcm) + RFC 8188 content coding.
 * Returns the complete HTTP body ready to POST with `Content-Encoding: aes128gcm`.
 */
export function encryptWebPushPayload(
  plaintext: Buffer | string,
  keys: PushSubscriptionKeys,
  opts: EncryptOptions = {},
): Buffer {
  const plainBuf = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext
  if (plainBuf.length > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Web Push payload exceeds ${MAX_PLAINTEXT_BYTES} bytes.`)
  }
  const { p256dh: uaPublic, auth: authSecret } = validateSubscriptionKeys(keys)

  const ecdh = createECDH('prime256v1')
  if (opts.asPrivateKey) {
    ecdh.setPrivateKey(opts.asPrivateKey)
  } else {
    ecdh.generateKeys()
  }
  const asPublic = ecdh.getPublicKey()
  const ecdhSecret = ecdh.computeSecret(uaPublic)

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = Buffer.concat([KEY_INFO_PREFIX, uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32))

  const salt = opts.salt ?? randomBytes(16)
  if (salt.length !== 16) throw new Error('Salt must be 16 bytes.')

  // RFC 8291 §3.4 / RFC 8188 §2.2-2.3: CEK (16 bytes) and NONCE (12 bytes)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, CEK_INFO, 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, NONCE_INFO, 12))

  // RFC 8188 §2: single final record delimited by 0x02
  const padded = Buffer.concat([plainBuf, Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()])
  const authTag = cipher.getAuthTag()

  // RFC 8188 §2.1 header: salt (16) || rs (4, uint32be) || idlen (1) || keyid (65)
  const rs = opts.recordSize ?? DEFAULT_RECORD_SIZE
  const rsBuf = Buffer.alloc(4)
  rsBuf.writeUInt32BE(rs, 0)
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic])

  return Buffer.concat([header, ciphertext, authTag])
}
