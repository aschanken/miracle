import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import vm from 'node:vm'
import { Hono } from 'hono'

const dataDir = mkdtempSync(join(tmpdir(), 'miracle-trumpet-test-'))
process.env.MIRACLE_DATA = dataDir
process.env.MIRACLE_DEV = '0'

const { makeCore } = await import('../server/core/core.ts')
const { mountAuth } = await import('../server/core/auth.ts')
const { AuthError, requireActor } = await import('../server/core/sigil.ts')
const { SettingError } = await import('../server/core/settings.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerAltar } = await import('../server/altar/index.ts')
const { register: registerTrumpet } = await import('../server/trumpet/index.ts')
const {
  buildVapidAuth,
  encryptWebPushPayload,
  generateVapidKeys,
  verifyVapidJwt,
} = await import('../server/trumpet/webpush.ts')

after(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

/** Independent RFC 8291 + RFC 8188 receiver-side decryption implemented with raw HMAC-SHA256 + AES-128-GCM. */
function makeTestReceiver() {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16)
  const p256dh = ecdh.getPublicKey()

  function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
    return createHmac('sha256', salt).update(ikm).digest()
  }
  function hkdfExpandOneBlock(prk: Buffer, info: Buffer, length: number): Buffer {
    return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([0x01])])).digest().subarray(0, length)
  }

  function decrypt(body: Buffer): Buffer {
    assert.ok(body.length > 86 + 16, 'encrypted payload must contain 86-byte header + ciphertext + tag')
    const salt = body.subarray(0, 16)
    const rs = body.readUInt32BE(16)
    assert.ok(rs >= 18, 'record size must be valid')
    const idlen = body[20]
    assert.equal(idlen, 65, 'sender ephemeral public key must be 65 bytes')
    const asPublic = body.subarray(21, 21 + idlen)
    const record = body.subarray(21 + idlen)
    assert.ok(record.length > 16, 'record must include GCM tag')

    const ecdhSecret = ecdh.computeSecret(asPublic)
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), p256dh, asPublic])
    const prkKey = hkdfExtract(auth, ecdhSecret)
    const ikm = hkdfExpandOneBlock(prkKey, keyInfo, 32)

    const prk = hkdfExtract(salt, ikm)
    const cek = hkdfExpandOneBlock(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16)
    const nonce = hkdfExpandOneBlock(prk, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12)

    const ct = record.subarray(0, record.length - 16)
    const tag = record.subarray(record.length - 16)
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
    decipher.setAuthTag(tag)
    const padded = Buffer.concat([decipher.update(ct), decipher.final()])

    // Strip trailing 0x00 padding and check final record delimiter 0x02 (RFC 8188 §2).
    let end = padded.length - 1
    while (end >= 0 && padded[end] === 0x00) end--
    assert.ok(end >= 0 && padded[end] === 0x02, 'missing RFC 8188 final record delimiter 0x02')
    return padded.subarray(0, end)
  }

  return {
    keys: {
      p256dh: p256dh.toString('base64url'),
      auth: auth.toString('base64url'),
    },
    decrypt,
  }
}

function makeApp() {
  const app = new Hono()
  app.onError((err, c) => {
    const status = err instanceof ToolError || err instanceof AuthError || err instanceof SettingError ? err.status : 500
    return c.json({ error: err.message }, status as any)
  })
  const OPEN = new Set(['/api/auth/state', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])
  app.use('/api/*', (c, next) => (OPEN.has(c.req.path) ? next() : requireActor(c, next)))
  mountAuth(app)
  return app
}

async function loginCookie(app: Hono, username: string, password: string): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200, `login failed for ${username}`)
  const setCookie = res.headers.get('set-cookie') ?? ''
  return setCookie.split(';')[0]
}

interface CapturedPush {
  url: string
  headers: Record<string, string>
  body: Buffer
}

describe('Trumpet Web Push', () => {
  it('signs ES256 VAPID JWTs that verify with the public key and round-trips RFC 8291 aes128gcm payloads', () => {
    const vapid = generateVapidKeys()
    const endpoint = 'https://fcm.googleapis.com/fcm/send/example-token'
    const fixedNow = Date.UTC(2026, 11, 16, 12, 0, 0)
    const { jwt, authorization } = buildVapidAuth(endpoint, vapid, { nowMs: fixedNow, ttlSeconds: 3600 })

    assert.equal(authorization, `vapid t=${jwt}, k=${vapid.publicKey}`)

    const verified = verifyVapidJwt(jwt, vapid.publicKey)
    assert.equal(verified.valid, true)
    assert.equal(verified.header?.alg, 'ES256')
    assert.equal(verified.header?.typ, 'JWT')
    assert.equal(verified.payload?.aud, 'https://fcm.googleapis.com')
    assert.equal(verified.payload?.exp, Math.floor(fixedNow / 1000) + 3600)
    assert.equal(verified.payload?.sub, 'mailto:hub@miracle.local')

    // Wrong key or tampered JWT must fail verification.
    const otherVapid = generateVapidKeys()
    assert.equal(verifyVapidJwt(jwt, otherVapid.publicKey).valid, false)
    const parts = jwt.split('.')
    const tamperedPayload = Buffer.from(JSON.stringify({ ...verified.payload, aud: 'https://evil.org' })).toString('base64url')
    assert.equal(verifyVapidJwt(`${parts[0]}.${tamperedPayload}.${parts[2]}`, vapid.publicKey).valid, false)

    // RFC 8291 aes128gcm round-trip decryption with independent test receiver.
    const receiver = makeTestReceiver()
    const sample = JSON.stringify({ title: 'Miracle needs you', body: 'Deploy v2?', url: '/altar', tag: 'pet_1' })
    const encrypted = encryptWebPushPayload(sample, receiver.keys)
    const decrypted = receiver.decrypt(encrypted).toString('utf8')
    assert.equal(decrypted, sample)

    // Tampering with ciphertext must fail GCM authentication.
    const tampered = Buffer.from(encrypted)
    tampered[tampered.length - 20] ^= 0xff
    assert.throws(() => receiver.decrypt(tampered))
  })

  it('enforces auth & public HTTPS endpoints, sends Petitions/closes/reminders only, removes 410s, backs off 5xx, and batches quiet hours', async () => {
    const app = makeApp()
    const core = makeCore(app)

    // Create owner, member, and viewer accounts.
    const owner = core.sigil.users.create({ username: 'ash', name: 'Ash', role: 'owner', password: 'owner-password-123' })
    core.sigil.users.create({ username: 'maya', name: 'Maya', role: 'member', password: 'member-password-123' })
    core.sigil.users.create({ username: 'guest', name: 'Guest', role: 'viewer', password: 'viewer-password-123' })
    const agentToken = core.sigil.issue('tok-trumpet', 'Test Agent', owner.id)

    let currentMs = new Date(2026, 11, 16, 14, 0, 0).getTime() // 14:00 local time
    const pushed: CapturedPush[] = []
    let nextStatusByUrl = new Map<string, number>()

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const hdrs: Record<string, string> = {}
      new Headers(init?.headers).forEach((v, k) => { hdrs[k.toLowerCase()] = v })
      const rawBody = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0)
      pushed.push({ url, headers: hdrs, body: rawBody })
      const status = nextStatusByUrl.get(url) ?? 201
      return new Response('', { status })
    }

    const fakeLookup = async (host: string): Promise<string[]> => {
      if (host === 'rebind-private.pushservice.org') return ['127.0.0.1']
      if (host === 'rebind-lan.pushservice.org') return ['192.168.1.10']
      return ['142.250.80.10']
    }

    registerAltar(core)
    const trumpet = registerTrumpet(core, {
      fetch: fakeFetch,
      lookup: fakeLookup,
      now: () => currentMs,
      timer: false,
    })

    const ownerCookie = await loginCookie(app, 'ash', 'owner-password-123')
    const memberCookie = await loginCookie(app, 'maya', 'member-password-123')
    const viewerCookie = await loginCookie(app, 'guest', 'viewer-password-123')

    try {
      // VAPID keys persisted in Ark under trumpet/vapid.
      assert.ok(core.ark.get('trumpet', 'vapid'), 'VAPID keys must be stored in Ark')

      // Agent token is refused on Trumpet routes.
      const agentGet = await app.request('/api/trumpet', {
        headers: { authorization: `Bearer ${agentToken}` },
      })
      assert.equal(agentGet.status, 403)

      // GET /api/trumpet returns publicKey, subscribed count, enabled.
      const statusRes = await app.request('/api/trumpet', { headers: { cookie: ownerCookie } })
      assert.equal(statusRes.status, 200)
      const statusBody: any = await statusRes.json()
      assert.equal(statusBody.publicKey, trumpet.publicKey())
      assert.equal(statusBody.subscribed, 0)
      assert.equal(statusBody.enabled, true)

      const ownerReceiver = makeTestReceiver()
      const memberReceiver = makeTestReceiver()

      // Viewer cannot subscribe (403).
      const viewerSub = await app.request('/api/trumpet/subscribe', {
        method: 'POST',
        headers: { cookie: viewerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/viewer', keys: ownerReceiver.keys }),
      })
      assert.equal(viewerSub.status, 403)

      // Private, non-HTTPS, tailnet, and DNS-rebinding endpoints are all refused (400).
      const badEndpoints = [
        'http://fcm.googleapis.com/fcm/send/no-tls',
        'https://127.0.0.1/push',
        'https://10.0.0.5/push',
        'https://192.168.1.25/push',
        'https://100.64.0.12/push',
        'https://hubpc.tail123.ts.net/push',
        'https://localhost/push',
        'https://rebind-private.pushservice.org/push',
        'https://rebind-lan.pushservice.org/push',
        'https://user:pass@fcm.googleapis.com/fcm/send/creds',
      ]
      for (const endpoint of badEndpoints) {
        const r = await app.request('/api/trumpet/subscribe', {
          method: 'POST',
          headers: { cookie: ownerCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, keys: ownerReceiver.keys }),
        })
        assert.equal(r.status, 400, `expected 400 for bad endpoint ${endpoint}`)
      }

      // Invalid keys refused.
      const badKeyRes = await app.request('/api/trumpet/subscribe', {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/bad-key',
          keys: { p256dh: 'not-a-valid-key', auth: 'short' },
        }),
      })
      assert.equal(badKeyRes.status, 400)

      // Valid subscriptions for owner and member.
      const ownerEndpoint = 'https://fcm.googleapis.com/fcm/send/owner-device-1'
      const memberEndpoint = 'https://updates.push.services.mozilla.com/wpush/v2/member-device-1'

      const sub1 = await app.request('/api/trumpet/subscribe', {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json', 'user-agent': 'MiracleTestBrowser/1' },
        body: JSON.stringify({ endpoint: ownerEndpoint, keys: ownerReceiver.keys }),
      })
      assert.equal(sub1.status, 200)
      assert.deepEqual(await sub1.json(), { ok: true, subscribed: 1 })

      const sub2 = await app.request('/api/trumpet/subscribe', {
        method: 'POST',
        headers: { cookie: memberCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: memberEndpoint, keys: memberReceiver.keys }),
      })
      assert.equal(sub2.status, 200)
      assert.deepEqual(await sub2.json(), { ok: true, subscribed: 1 })

      // POST /api/trumpet/test sends "The Trumpet works." ONLY to the caller's own device.
      const testRes = await app.request('/api/trumpet/test', {
        method: 'POST',
        headers: { cookie: memberCookie },
      })
      assert.equal(testRes.status, 200)
      assert.deepEqual(await testRes.json(), { ok: true, sent: 1, failed: 0, removed: 0 })
      assert.equal(pushed.length, 1)
      assert.equal(pushed[0].url, memberEndpoint)
      const testMsg = JSON.parse(memberReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(testMsg.body, 'The Trumpet works.')
      pushed.length = 0

      // Opening a Petition sends ONLY to owners (not member), trims question to 120 chars, valid VAPID header.
      const longQuestion =
        'Should the worker proceed with migrating the primary schema and rewriting every historical snapshot across all five repositories right now?'
      assert.ok(longQuestion.length > 120)
      const pet1 = core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: longQuestion,
        options: [{ label: 'Proceed' }, { label: 'Wait' }],
        recommended: 1,
        undoable: false,
      })
      await trumpet.drain()

      assert.equal(pushed.length, 1, 'petition.opened must push only to owner device')
      assert.equal(pushed[0].url, ownerEndpoint)
      assert.equal(pushed[0].headers['content-encoding'], 'aes128gcm')
      assert.equal(pushed[0].headers['content-type'], 'application/octet-stream')
      const authMatch = /^vapid t=([^,]+), k=(.+)$/.exec(pushed[0].headers.authorization ?? '')
      assert.ok(authMatch, 'Authorization header must use RFC 8292 vapid scheme')
      assert.equal(authMatch[2], trumpet.publicKey())
      assert.equal(verifyVapidJwt(authMatch[1], trumpet.publicKey()).valid, true)

      const petPayload = JSON.parse(ownerReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(petPayload.title, 'Miracle needs you')
      assert.ok(petPayload.body.length <= 120, `expected body <= 120 chars, got ${petPayload.body.length}`)
      assert.equal(petPayload.url, '/altar')
      assert.equal(petPayload.tag, pet1.id)
      pushed.length = 0

      // Answering the Petition sends a silent close payload with the same tag.
      await core.services.altar.answer(pet1.id, 1, { kind: 'you', id: 'ash', role: 'owner' })
      await trumpet.drain()

      assert.equal(pushed.length, 1)
      const closePayload = JSON.parse(ownerReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(closePayload.tag, pet1.id)
      assert.equal(closePayload.close, true)
      assert.equal(closePayload.silent, true)
      pushed.length = 0

      // Withdrawing a Petition also sends the silent close payload.
      const petWithdraw = core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Temporary question?',
        options: [{ label: 'A' }, { label: 'B' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      pushed.length = 0

      core.services.altar.withdraw(petWithdraw.id, { kind: 'agent', id: 'voice' })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      const wdClose = JSON.parse(ownerReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(wdClose.tag, petWithdraw.id)
      assert.equal(wdClose.close, true)
      pushed.length = 0

      // Non-petition events MUST NEVER trigger a push (no digests, no errand chatter).
      core.scroll.append({ type: 'errand.created', summary: 'Errand started' })
      core.scroll.append({ type: 'errand.state', summary: 'Errand finished', data: { from: 'working', to: 'review_ready' } })
      core.scroll.append({ type: 'errand.sealed', summary: 'Errand sealed' })
      core.scroll.append({ type: 'conv.message', summary: 'Coordinator replied', data: { role: 'coordinator' } })
      core.scroll.append({ type: 'note.sent', summary: 'Note sent' })
      core.scroll.append({ type: 'vigil.found', summary: 'Vigil found something' })
      await trumpet.drain()
      assert.equal(pushed.length, 0, 'chatter events must never trigger Trumpet pushes')

      // Note reminders sound when trumpet.reminders is on (default), and stop when off.
      core.scroll.append({ type: 'note.reminder', summary: 'Reminder: Renew domain', data: { note: 'inbox/renew', title: 'Renew domain' } })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      const remPayload = JSON.parse(ownerReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(remPayload.body, 'Renew domain')
      assert.equal(remPayload.url, '/orison/inbox/renew')
      assert.equal(remPayload.tag, 'reminder:inbox/renew')
      pushed.length = 0

      core.settings.set('trumpet.reminders', false, { kind: 'you', id: 'ash', role: 'owner' })
      core.scroll.append({ type: 'note.reminder', summary: 'Reminder: Silent one', data: { note: 'inbox/silent', title: 'Silent one' } })
      await trumpet.drain()
      assert.equal(pushed.length, 0)
      core.settings.set('trumpet.reminders', true, { kind: 'you', id: 'ash', role: 'owner' })

      // Named member receives undoable petition mentioning them, but NOT an undoable:false petition (OYAU).
      core.scroll.append({
        type: 'petition.opened',
        summary: 'Petition opened: Review draft for Maya?',
        data: { id: 'pet_member_ok', undoable: true, member: 'maya' },
      })
      await trumpet.drain()
      assert.equal(pushed.length, 2, 'undoable petition naming member pushes to owner and named member')
      assert.deepEqual(pushed.map((p) => p.url).sort(), [ownerEndpoint, memberEndpoint].sort())
      pushed.length = 0

      core.scroll.append({
        type: 'petition.opened',
        summary: 'Petition opened: Irreversible action?',
        data: { id: 'pet_owner_only', undoable: false, member: 'maya' },
      })
      await trumpet.drain()
      assert.equal(pushed.length, 1, 'undoable:false petition pushes to owners only even if member is named')
      assert.equal(pushed[0].url, ownerEndpoint)
      pushed.length = 0

      // When trumpet.enabled is false, petitions trigger zero pushes.
      core.settings.set('trumpet.enabled', false, { kind: 'you', id: 'ash', role: 'owner' })
      core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Disabled hub question?',
        options: [{ label: 'Yes' }, { label: 'No' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 0)
      core.settings.set('trumpet.enabled', true, { kind: 'you', id: 'ash', role: 'owner' })

      // Quiet hours: hold pushes during 22:00..07:00 and batch into one "n decisions waiting" at the end.
      core.settings.set('trumpet.quietFrom', '22', { kind: 'you', id: 'ash', role: 'owner' })
      core.settings.set('trumpet.quietTo', '7', { kind: 'you', id: 'ash', role: 'owner' })
      currentMs = new Date(2026, 11, 16, 23, 15, 0).getTime() // 23:15 -> quiet
      assert.equal(trumpet.isQuiet(), true)

      const q1 = core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Quiet decision 1?',
        options: [{ label: 'Yes' }, { label: 'No' }],
        recommended: 0,
        undoable: true,
      })
      const q2 = core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Quiet decision 2?',
        options: [{ label: 'Yes' }, { label: 'No' }],
        recommended: 0,
        undoable: true,
      })
      const q3 = core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Quiet decision 3 (answered before morning)?',
        options: [{ label: 'Yes' }, { label: 'No' }],
        recommended: 0,
        undoable: true,
      })
      // Answer q3 during quiet hours: should be dropped from held batch without sending a close push.
      await core.services.altar.answer(q3.id, 0, { kind: 'you', id: 'ash', role: 'owner' })
      await trumpet.drain()
      assert.equal(pushed.length, 0, 'no pushes may be sent during quiet hours')
      assert.ok(q1.id && q2.id)

      // Advance clock to 07:05 next morning -> quiet hours ended -> flush sends one batched summary.
      currentMs = new Date(2026, 11, 17, 7, 5, 0).getTime()
      assert.equal(trumpet.isQuiet(), false)
      const flushed = await trumpet.flushHeld()
      assert.equal(flushed.sent, 1)
      assert.equal(flushed.held, 2)
      assert.equal(pushed.length, 1)
      const batchPayload = JSON.parse(ownerReceiver.decrypt(pushed[0].body).toString('utf8'))
      assert.equal(batchPayload.title, 'Miracle needs you')
      assert.equal(batchPayload.body, '2 decisions waiting')
      assert.equal(batchPayload.url, '/altar')
      pushed.length = 0

      // Second flush is a no-op.
      const flushedAgain = await trumpet.flushHeld()
      assert.equal(flushedAgain.sent, 0)
      assert.equal(pushed.length, 0)

      // Clear quiet hours.
      core.settings.set('trumpet.quietFrom', '', { kind: 'you', id: 'ash', role: 'owner' })
      core.settings.set('trumpet.quietTo', '', { kind: 'you', id: 'ash', role: 'owner' })

      // 503 failure increments failures and backs off; after backoff passes and 201 returns, failures resets to 0.
      nextStatusByUrl.set(ownerEndpoint, 503)
      core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'First failure?',
        options: [{ label: 'A' }, { label: 'B' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      let subRow: any = core.db.prepare('SELECT failures, next_retry_at, last_ok FROM trumpet_subs WHERE endpoint = ?').get(ownerEndpoint)
      assert.equal(subRow.failures, 1)
      assert.ok(Date.parse(subRow.next_retry_at) > currentMs)
      pushed.length = 0

      // Immediate next petition is skipped due to backoff.
      core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'During backoff?',
        options: [{ label: 'A' }, { label: 'B' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 0, 'backed-off subscription must not be hit before next_retry_at')

      // Advance past backoff window (2 min) and recover with 201.
      currentMs += 120_000
      nextStatusByUrl.set(ownerEndpoint, 201)
      core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'After backoff?',
        options: [{ label: 'A' }, { label: 'B' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      subRow = core.db.prepare('SELECT failures, next_retry_at, last_ok FROM trumpet_subs WHERE endpoint = ?').get(ownerEndpoint)
      assert.equal(subRow.failures, 0)
      assert.equal(subRow.next_retry_at, null)
      assert.ok(subRow.last_ok)
      pushed.length = 0

      // 410 Gone removes the subscription automatically.
      nextStatusByUrl.set(ownerEndpoint, 410)
      core.services.altar.open({
        from: { kind: 'agent', id: 'voice' },
        question: 'Gone endpoint?',
        options: [{ label: 'A' }, { label: 'B' }],
        recommended: 0,
        undoable: true,
      })
      await trumpet.drain()
      assert.equal(pushed.length, 1)
      const after410: any = await (await app.request('/api/trumpet', { headers: { cookie: ownerCookie } })).json()
      assert.equal(after410.subscribed, 0, '410 response must delete subscription')
      const removedEvents = core.scroll.query({ type: 'trumpet.sub.removed' })
      assert.equal(removedEvents.length, 1)

      // DELETE /api/trumpet/subscribe removes caller's own subscription only.
      const delOther = await app.request('/api/trumpet/subscribe', {
        method: 'DELETE',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: memberEndpoint }),
      })
      assert.equal(delOther.status, 200)
      assert.equal((await delOther.json() as any).removed, 0, 'owner cannot delete member subscription via this route')

      const delMine = await app.request('/api/trumpet/subscribe', {
        method: 'DELETE',
        headers: { cookie: memberCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: memberEndpoint }),
      })
      assert.equal(delMine.status, 200)
      assert.deepEqual(await delMine.json(), { ok: true, removed: 1, subscribed: 0 })
    } finally {
      trumpet.dispose()
    }
  })

  it('service worker web/public/sw.js handles push show/close and notificationclick focus/open', async () => {
    const code = readFileSync(join(process.cwd(), 'web/public/sw.js'), 'utf8')
    const listeners = new Map<string, (ev: any) => void>()
    const shown: { title: string; opts: any }[] = []
    const closedTags: string[] = []
    const openWindows: string[] = []
    const navigated: string[] = []
    let focusedCount = 0
    let fakeClients: any[] = []

    const selfMock = {
      location: { origin: 'https://miracle.example.org' },
      skipWaiting() {},
      addEventListener(type: string, fn: (ev: any) => void) { listeners.set(type, fn) },
      registration: {
        async showNotification(title: string, opts: any) { shown.push({ title, opts }) },
        async getNotifications({ tag }: { tag?: string }) {
          return tag ? [{ tag, close: () => closedTags.push(tag) }] : []
        },
      },
      clients: {
        async claim() {},
        async matchAll() { return fakeClients },
        async openWindow(url: string) { openWindows.push(url) },
      },
    }

    vm.runInNewContext(code, { self: selfMock, URL })

    const runEvent = async (name: string, payload: Record<string, unknown>) => {
      const waits: Promise<unknown>[] = []
      const fn = listeners.get(name)
      assert.ok(fn, `missing listener for ${name}`)
      fn({ ...payload, waitUntil: (p: Promise<unknown>) => waits.push(p) })
      await Promise.all(waits)
    }

    // 1. Normal push displays notification.
    await runEvent('push', {
      data: { json: () => ({ title: 'Miracle needs you', body: 'Approve merge?', url: '/altar', tag: 'pet_42' }) },
    })
    assert.equal(shown.length, 1)
    assert.equal(shown[0].title, 'Miracle needs you')
    assert.equal(shown[0].opts.body, 'Approve merge?')
    assert.equal(shown[0].opts.tag, 'pet_42')
    assert.equal(shown[0].opts.data.url, '/altar')

    // 2. Close push dismisses existing notification by tag without showing a new one.
    await runEvent('push', {
      data: { json: () => ({ tag: 'pet_42', close: true, silent: true }) },
    })
    assert.equal(shown.length, 1)
    assert.deepEqual(closedTags, ['pet_42'])

    // 3. notificationclick with an open Miracle tab focuses and navigates it.
    let notifClosed = false
    fakeClients = [
      {
        url: 'https://miracle.example.org/orison',
        async focus() { focusedCount++ },
        async navigate(u: string) { navigated.push(u); return this },
      },
    ]
    await runEvent('notificationclick', {
      notification: { data: { url: '/altar' }, close: () => { notifClosed = true } },
    })
    assert.equal(notifClosed, true)
    assert.ok(focusedCount >= 1)
    assert.deepEqual(navigated, ['https://miracle.example.org/altar'])
    assert.equal(openWindows.length, 0)

    // 4. notificationclick with no open tab opens a new window.
    fakeClients = []
    await runEvent('notificationclick', {
      notification: { data: { url: '/altar' }, close: () => {} },
    })
    assert.deepEqual(openWindows, ['https://miracle.example.org/altar'])
  })
})
