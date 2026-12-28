// Voice, Seniors, and Vigil module registration, routes, Scroll listeners, and voice.route tool.
import { streamSSE } from 'hono/streaming'
import type { Actor, Petition, ScrollEvent, Trust } from '../../shared/types.ts'
import { sameErrand } from '../altar/same.ts'
import type { Core } from '../core/core.ts'
import { isOwner, requireYou } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { createCoordinatorEngine, userFromVoiceConv, voiceConvFor, type StoredConvMessage } from './coordinator.ts'
import { MAX_SPEECH_BYTES, markdownToSpeechText, resolveSpeechMime } from './speech.ts'
import { runVigil, startVigilScheduler } from './vigil.ts'

export type AudioTranscriber = (buf: Buffer, mime: string) => Promise<{ text: string; seconds: number }>

export interface VoiceOpts {
  transcribeAudio?: AudioTranscriber
}

/** Whether an actor id is a coordinator's conversation: the Voice, a person's Voice, or a project's Senior. */
const isConv = (id: string | undefined) => /^(voice(:.+)?|senior:.+)$/.test(id ?? '')

let activeCleanup: (() => void) | null = null

function rowToConvMessage(r: any): StoredConvMessage {
  return {
    id: Number(r.id),
    conv: r.conv,
    ts: r.ts,
    role: r.role,
    text: r.text,
    acts: r.acts_json ? JSON.parse(r.acts_json) : undefined,
    ...(r.spoken ? { spoken: true } : {}),
    ...(r.tool_trace_json ? { toolTrace: JSON.parse(r.tool_trace_json) } : {}),
  }
}

export function register(core: Core, opts: VoiceOpts = {}): void {
  activeCleanup?.()
  activeCleanup = null

  core.migrate(
    'voice.001',
    `CREATE TABLE conv_messages (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       conv TEXT NOT NULL,
       ts TEXT NOT NULL,
       role TEXT NOT NULL,
       text TEXT NOT NULL,
       acts_json TEXT
     );
     CREATE INDEX conv_messages_conv ON conv_messages(conv, id);
     CREATE TABLE conv_wakes (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       conv TEXT NOT NULL,
       source TEXT NOT NULL,
       trust TEXT NOT NULL,
       lane TEXT NOT NULL,
       payload_json TEXT NOT NULL,
       state TEXT NOT NULL DEFAULT 'pending',
       created_at TEXT NOT NULL,
       done_at TEXT
     );
     CREATE INDEX conv_wakes_conv ON conv_wakes(conv, state, id);
     CREATE TABLE conv_reads (
       conv TEXT PRIMARY KEY,
       last_read_id INTEGER NOT NULL DEFAULT 0
     );
     CREATE TABLE pending_errand_starts (
       petition_id TEXT PRIMARY KEY,
       conv TEXT NOT NULL,
       payload_json TEXT NOT NULL,
       created_at TEXT NOT NULL
     );
     CREATE TABLE vigil_meta (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL
     );`,
  )
  core.migrate(
    'voice.002',
    `ALTER TABLE conv_messages ADD COLUMN spoken INTEGER NOT NULL DEFAULT 0;`,
  )
  core.migrate(
    'voice.003',
    `ALTER TABLE conv_messages ADD COLUMN tool_trace_json TEXT;`,
  )

  core.settings.define({
    key: 'voice.role',
    group: 'voice',
    label: 'Coordinator model tier',
    description: 'Which model tier powers the Voice and project Seniors. Large gives multi-step tool orchestration and planning much stronger reasoning.',
    type: 'select',
    default: 'large',
    options: [
      { value: 'large', label: 'Large (recommended)' },
      { value: 'small', label: 'Small (faster, lighter)' },
    ],
  })
  core.settings.define({
    key: 'voice.maxRounds',
    group: 'voice',
    label: 'Tool steps per turn',
    description: 'Maximum tool-calling rounds a coordinator may take in one wake before writing its reply.',
    type: 'number',
    default: 12,
    min: 2,
    max: 24,
    unit: 'rounds',
  })

  const engine = createCoordinatorEngine(core)
  const unsubs: (() => void)[] = []

  /** Marks a wake that carries an owner's own decision. A card that quotes someone outside does not count: its wording is theirs. */
  function byOwner(petId: string | undefined, actor: Actor): { byOwner?: true } {
    const pet = petId ? core.services.altar?.get?.(petId) as Petition | null : null
    return pet && pet.from.kind !== 'external' && isOwner(actor) ? { byOwner: true } : {}
  }

  // Wake source: note.sent -> Voice only
  unsubs.push(
    core.scroll.on('note.sent', (ev: ScrollEvent) => {
      const trust = ((ev.data?.trust as Trust | undefined) ?? ev.actor.kind) as Trust
      const noteId = typeof ev.data?.note === 'string' ? ev.data.note : undefined
      let body = ev.summary
      if (noteId && core.services.orison?.get) {
        try {
          const note = core.services.orison.get(noteId)
          if (note?.body) body = note.body
        } catch { /* ignore */ }
      }
      engine.enqueueWake({
        conv: voiceConvFor(core, ev.actor),
        source: 'note.sent',
        trust,
        lane: 'errands',
        payload: { note: noteId, title: ev.data?.title, category: ev.data?.category, text: body },
      })
    }),
  )

  // Wake source: errand.sealed -> Senior for project
  unsubs.push(
    core.scroll.on('errand.sealed', (ev: ScrollEvent) => {
      if (!ev.project) return
      engine.enqueueWake({
        conv: `senior:${ev.project}`,
        source: 'errand.sealed',
        trust: 'system',
        lane: 'errands',
        payload: { errand: ev.errand, summary: ev.summary, ...(ev.data ?? {}) },
      })
    }),
  )

  // Wake source: errand.state to blocked/failed -> Senior for project
  unsubs.push(
    core.scroll.on('errand.state', (ev: ScrollEvent) => {
      if (!ev.project) return
      const to = ev.data?.to
      if (to !== 'blocked' && to !== 'failed') return
      engine.enqueueWake({
        conv: `senior:${ev.project}`,
        source: 'errand.state',
        trust: 'system',
        lane: 'errands',
        payload: { errand: ev.errand, from: ev.data?.from, to, summary: ev.summary },
      })
    }),
  )

  // Wake source: petition.answered -> fulfill pending errand starts & wake Senior for project
  unsubs.push(
    core.scroll.on('petition.answered', (ev: ScrollEvent) => {
      const petId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
      let started = false
      if (petId) {
        const pending: any = core.db.prepare('SELECT * FROM pending_errand_starts WHERE petition_id = ?').get(petId)
        if (pending) {
          core.db.prepare('DELETE FROM pending_errand_starts WHERE petition_id = ?').run(petId)
          if (ev.data?.chosen === 0 && core.services.ophanim) {
            const payload = JSON.parse(pending.payload_json)
            started = true
            void core.services.ophanim.create({ ...payload, start: true }, ev.actor).catch((err: any) => {
              console.error('[voice] approved errand start failed', err)
            })
          }
        }
      }

      const fromConv = typeof ev.data?.from === 'string' ? ev.data.from : undefined
      const targetConv = ev.project
        ? `senior:${ev.project}`
        : (fromConv === 'voice' || fromConv?.startsWith('voice:'))
          ? fromConv
          : undefined
      if (!targetConv) return
      engine.enqueueWake({
        conv: targetConv,
        source: 'petition.answered',
        trust: 'you',
        lane: 'errands',
        payload: { petition: petId, chosen: ev.data?.chosen, label: ev.data?.label, summary: started ? `${ev.summary}. The hub has started it; do not start it again.` : ev.summary, ...(started || !isConv(fromConv) ? {} : byOwner(petId, ev.actor)) },
      })
    }),
  )

  // Wake source: petition.dismissed -> whoever raised it hears the words you typed instead of an answer.
  unsubs.push(
    core.scroll.on('petition.dismissed', (ev: ScrollEvent) => {
      const petId = typeof ev.data?.id === 'string' ? ev.data.id : undefined
      if (petId) core.db.prepare('DELETE FROM pending_errand_starts WHERE petition_id = ?').run(petId)
      const from = String(ev.data?.from ?? '')
      // An errand hears its own (server/ophanim).
      if (ev.errand && /^(scryer|worker):/.test(from)) return
      const asker = isConv(from) ? from : undefined
      const reply = typeof ev.data?.reply === 'string' ? ev.data.reply : undefined
      const pet = petId ? core.services.altar?.get?.(petId) as Petition | null : null
      const question = pet?.question ?? 'a card on the Altar'
      if (!reply) {
        // Nothing to act on, so nobody is woken; the asker only finds it in its history.
        if (asker) engine.insertMessage(asker, 'system', `Dismissed without an answer: "${question}". Leave it, and do not ask it again unless something changes.`)
        return
      }
      const conv = asker ?? (ev.project ? `senior:${ev.project}` : voiceConvFor(core, ev.actor))
      const msg = engine.insertMessage(conv, 'you', reply, undefined, undefined, undefined, ev.actor)
      engine.enqueueWake({
        conv,
        source: 'petition.dismissed',
        trust: 'you',
        lane: 'you',
        payload: { messageId: msg.id, petition: petId, text: reply, question, options: pet?.options.map((o) => o.label) ?? [], ...byOwner(petId, ev.actor) },
      })
    }),
  )

  // Started by hand elsewhere: the card that asks to start the same errand has its answer.
  unsubs.push(
    core.scroll.on('errand.created', (ev: ScrollEvent) => {
      if (ev.actor.kind !== 'you' || !ev.data?.start) return
      for (const r of core.db.prepare('SELECT * FROM pending_errand_starts').all() as any[]) {
        if (!sameErrand(JSON.parse(r.payload_json), ev)) continue
        try { core.services.altar?.withdraw?.(r.petition_id, ev.actor) } catch { continue /* not this person's to settle */ }
        core.db.prepare('DELETE FROM pending_errand_starts WHERE petition_id = ?').run(r.petition_id)
      }
    }),
  )

  const stopVigil = startVigilScheduler(core)
  unsubs.push(stopVigil)

  const dispose = () => {
    engine.dispose()
    for (const off of unsubs) off()
    unsubs.length = 0
  }
  activeCleanup = dispose

  // Tool: voice.route (Voice only: hand a note or message to a project's Senior as a wake)
  core.tools.register({
    name: 'voice.route',
    description: 'Route a message or note to a project Senior conversation as a quoted wake preserving trust.',
    plugin: 'voice',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Target project id' },
        text: { type: 'string', description: 'Content to hand off to the Senior' },
        trust: { type: 'string', enum: ['you', 'agent', 'external', 'system'] },
      },
      required: ['project', 'text'],
    },
    handler(input, ctx) {
      if (!input.project || !input.text) throw new ToolError('project and text are required', 400)
      const trust: Trust = input.trust ?? ctx.actor.kind
      const conv = `senior:${input.project}`
      const wakeId = engine.enqueueWake({
        conv,
        source: 'routed',
        trust,
        lane: 'errands',
        // What an owner said to the Voice goes along word for word, from the wake itself, never from the model.
        payload: { text: String(input.text), from: ctx.actor.id, ...engine.ownerWordsNow(ctx.actor) },
      })
      return { ok: true, conv, wakeId, trust }
    },
  })

  function readKey(conv: string, actor?: Actor): string {
    return actor?.kind === 'you' ? `${conv}::${actor.id.toLowerCase()}` : conv
  }

  function clientMsg(msg: StoredConvMessage | undefined, asConv?: string): StoredConvMessage | undefined {
    if (!msg) return undefined
    return asConv && msg.conv !== asConv ? { ...msg, conv: asConv } : msg
  }

  function resolveConv(rawConv: string, actor: Actor): { dbConv: string; clientConv: string } {
    if (rawConv === 'voice') {
      return { dbConv: voiceConvFor(core, actor), clientConv: 'voice' }
    }
    if (rawConv.startsWith('voice:')) {
      if (actor.kind === 'you' && voiceConvFor(core, actor) !== rawConv) {
        throw new ToolError('Conversation not found.', 404)
      }
      return { dbConv: rawConv, clientConv: 'voice' }
    }
    if (rawConv.startsWith('senior:')) {
      const projId = rawConv.slice('senior:'.length)
      if (actor.kind === 'you' && !isOwner(actor)) {
        const can = core.services.ladder?.canAccess ? core.services.ladder.canAccess(projId, actor) : false
        if (!can) throw new ToolError('Conversation not found.', 404)
      }
      return { dbConv: rawConv, clientConv: rawConv }
    }
    if (actor.kind === 'you' && !isOwner(actor)) {
      throw new ToolError('Conversation not found.', 404)
    }
    return { dbConv: rawConv, clientConv: rawConv }
  }

  // Helper queries for conversation listing / messages
  function lastMessage(conv: string): StoredConvMessage | undefined {
    const r = core.db.prepare('SELECT * FROM conv_messages WHERE conv = ? ORDER BY id DESC LIMIT 1').get(conv)
    return r ? rowToConvMessage(r) : undefined
  }

  function unreadCount(conv: string, actor?: Actor): number {
    const rKey = readKey(conv, actor)
    const readRow: any = core.db.prepare('SELECT last_read_id FROM conv_reads WHERE conv = ?').get(rKey)
      ?? core.db.prepare('SELECT last_read_id FROM conv_reads WHERE conv = ?').get(conv)
    const lastRead = Number(readRow?.last_read_id ?? 0)
    const countRow: any = core.db.prepare(
      `SELECT COUNT(*) AS n FROM conv_messages WHERE conv = ? AND role = 'coordinator' AND id > ?`,
    ).get(conv, lastRead)
    return Number(countRow?.n ?? 0)
  }

  function markRead(conv: string, actor?: Actor): void {
    const maxRow: any = core.db.prepare('SELECT MAX(id) AS m FROM conv_messages WHERE conv = ?').get(conv)
    const maxId = Number(maxRow?.m ?? 0)
    core.db.prepare('INSERT OR REPLACE INTO conv_reads (conv, last_read_id) VALUES (?, ?)').run(readKey(conv, actor), maxId)
    if (!actor || conv === 'voice') {
      core.db.prepare('INSERT OR REPLACE INTO conv_reads (conv, last_read_id) VALUES (?, ?)').run(conv, maxId)
    }
  }

  function listMessages(conv: string, before?: number, limit = 50): StoredConvMessage[] {
    const cap = Math.min(Math.max(1, limit || 50), 200)
    const rows = before != null
      ? core.db.prepare('SELECT * FROM conv_messages WHERE conv = ? AND id < ? ORDER BY id DESC LIMIT ?').all(conv, before, cap)
      : core.db.prepare('SELECT * FROM conv_messages WHERE conv = ? ORDER BY id DESC LIMIT ?').all(conv, cap)
    return rows.reverse().map(rowToConvMessage)
  }

  function postUserMessage(conv: string, text: string, actor: Actor, look?: string, spoken = false): StoredConvMessage {
    const msg = engine.insertMessage(conv, actor.kind === 'you' ? 'you' : 'system', text, undefined, spoken, undefined, actor)
    if (actor.kind === 'you') markRead(conv, actor)

    engine.enqueueWake({
      conv,
      source: 'user_message',
      trust: actor.kind,
      lane: actor.kind === 'you' ? 'you' : 'errands',
      // The plain look sends x-miracle-look: plain, so the coordinator answers with ordinary names for this turn.
      payload: {
        messageId: msg.id,
        text,
        actor,
        ...(isOwner(actor) ? { byOwner: true } : {}),
        ...(look === 'plain' ? { look: 'plain' } : {}),
        ...(spoken ? { spoken: true } : {}),
      },
    })

    return msg
  }

  function hears(ev: { type: string; project?: string; data?: Record<string, unknown> }, actor: Actor): boolean {
    if (ev.type !== 'conv.message') return true
    if (actor.kind !== 'you') return true
    const conv = typeof ev.data?.conv === 'string' ? ev.data.conv : ''
    if (conv === 'voice' || conv.startsWith('voice:')) {
      return voiceConvFor(core, actor) === conv
    }
    if (conv.startsWith('senior:')) {
      const projId = conv.slice('senior:'.length)
      return isOwner(actor) || Boolean(core.services.ladder?.canAccess?.(projId, actor))
    }
    return isOwner(actor)
  }

  function listUserVoiceTranscripts(): { conv: string; owner: string; ownerName: string; messages: StoredConvMessage[] }[] {
    const out: { conv: string; owner: string; ownerName: string; messages: StoredConvMessage[] }[] = []
    const users = core.sigil.users.list().filter((u) => !u.disabled)
    const firstOwner = users.find((u) => u.role === 'owner')
    if (firstOwner || core.config.dev) {
      const ownerUsername = firstOwner?.username ?? core.sigil.primaryOwner()
      const ownerName = firstOwner?.name ?? ownerUsername
      const msgs = listMessages('voice', undefined, 200)
      if (msgs.length > 0) out.push({ conv: 'voice', owner: ownerUsername, ownerName, messages: msgs })
    }
    const dbVoiceConvs: any[] = core.db.prepare(`SELECT DISTINCT conv FROM conv_messages WHERE conv LIKE 'voice:%'`).all()
    for (const r of dbVoiceConvs) {
      const uname = userFromVoiceConv(String(r.conv))
      if (!uname) continue
      const u = users.find((x) => x.username.toLowerCase() === uname.toLowerCase())
      const msgs = listMessages(String(r.conv), undefined, 200)
      if (msgs.length > 0) {
        out.push({ conv: String(r.conv), owner: u?.username ?? uname, ownerName: u?.name ?? uname, messages: msgs })
      }
    }
    return out
  }

  // Expose service for cross-module inspection / testing
  core.services.voice = {
    enqueueWake: engine.enqueueWake,
    mayAutoStart: engine.mayAutoStart,
    messages: listMessages,
    liveState: engine.liveState,
    convFor: (actor?: Actor | null) => voiceConvFor(core, actor),
    hears,
    userTranscripts: listUserVoiceTranscripts,
    runVigil: () => runVigil(core),
    dispose,
  }

  // Routes
  core.app.get('/api/conversations', async (c) => {
    const actor = c.get('actor')
    const myVoice = voiceConvFor(core, actor)
    const liveVoice = engine.liveState(myVoice)
    const convs: { id: string; title: string; project?: string; last?: StoredConvMessage; unread: number; active?: ReturnType<typeof engine.liveState> }[] = [
      {
        id: 'voice',
        title: 'The Voice',
        last: clientMsg(lastMessage(myVoice), 'voice'),
        unread: unreadCount(myVoice, actor),
        ...(liveVoice ? { active: { ...liveVoice, conv: 'voice' } } : {}),
      },
    ]

    const seen = new Set<string>(['voice', myVoice])
    let projects: any[] = []
    try {
      projects = (await core.services.ladder?.list?.(actor)) ?? []
    } catch { projects = [] }

    for (const p of projects) {
      const id = `senior:${p.id}`
      seen.add(id)
      // An archived project's Senior leaves the list unless it is talking or waiting to be read.
      if (p.status === 'archived' && !engine.liveState(id) && unreadCount(id) === 0) continue
      const active = engine.liveState(id)
      convs.push({
        id,
        title: p.name || p.id,
        project: p.id,
        last: lastMessage(id),
        unread: unreadCount(id, actor),
        ...(active ? { active } : {}),
      })
    }

    // Also include any senior:* conversations that have messages even if Ladder is absent (owners only).
    if (isOwner(actor)) {
      const dbConvs: any[] = core.db.prepare(`SELECT DISTINCT conv FROM conv_messages WHERE conv LIKE 'senior:%' ORDER BY conv`).all()
      for (const row of dbConvs) {
        if (seen.has(row.conv)) continue
        const projId = String(row.conv).slice('senior:'.length)
        seen.add(row.conv)
        convs.push({
          id: row.conv,
          title: projId,
          project: projId,
          last: lastMessage(row.conv),
          unread: unreadCount(row.conv, actor),
        })
      }
    }

    return c.json(convs)
  })

  core.app.get('/api/conversations/:conv/status', (c) => {
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), c.get('actor'))
    const st = engine.liveState(dbConv)
    return c.json(st ? { ...st, conv: clientConv } : { conv: clientConv, active: false, phase: 'idle', step: '', updatedAt: core.now() })
  })

  core.app.get('/api/conversations/:conv/stream', (c) => {
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), c.get('actor'))
    return streamSSE(c, async (stream) => {
      let open = true
      const cur = engine.liveState(dbConv)
      const current = cur ? { ...cur, conv: clientConv } : { conv: clientConv, active: false, phase: 'idle' as const, step: '', updatedAt: core.now() }
      const off = engine.onLive((st) => {
        if (st.conv !== dbConv) return
        const payload = JSON.stringify({ ...st, conv: clientConv })
        void stream.writeSSE({ event: 'step', data: payload })
        void stream.writeSSE({ event: 'status', data: payload })
      })
      stream.onAbort(() => { open = false; off() })
      const initPayload = JSON.stringify(current)
      await stream.writeSSE({ event: 'step', data: initPayload })
      await stream.writeSSE({ event: 'status', data: initPayload })
      while (open) {
        await stream.sleep(15000)
        if (open) await stream.writeSSE({ event: 'ping', data: '{}' })
      }
    })
  })

  core.app.get('/api/conversations/:conv/messages', (c) => {
    const actor = c.get('actor')
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), actor)
    const q = c.req.query()
    const before = q.before ? Number(q.before) : undefined
    const limit = q.limit ? Number(q.limit) : 50
    const msgs = listMessages(dbConv, before, limit).map((m) => clientMsg(m, clientConv)!)
    if (actor.kind === 'you') markRead(dbConv, actor)
    return c.json(msgs)
  })

  core.app.post('/api/conversations/:conv/messages', async (c) => {
    const actor = c.get('actor')
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), actor)
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body.text !== 'string' || !body.text.trim()) {
      throw new ToolError('text is required', 400)
    }
    const msg = postUserMessage(dbConv, body.text.trim(), actor, c.req.header('x-miracle-look'), false)
    return c.json(clientMsg(msg, clientConv)!, 201)
  })

  core.app.post('/api/conversations/:conv/speech', async (c) => {
    const actor = c.get('actor')
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), actor)
    const contentLength = Number(c.req.header('content-length') ?? 0)
    if (Number.isFinite(contentLength) && contentLength > MAX_SPEECH_BYTES + 1024 * 1024) {
      throw new ToolError('Audio recording is too large (maximum 25 MB).', 413)
    }
    const ct = (c.req.header('content-type') ?? '').toLowerCase()
    if (!ct.includes('multipart/form-data')) {
      throw new ToolError('Send audio as multipart/form-data in the "audio" field.', 400)
    }
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      throw new ToolError('Could not read multipart audio upload.', 400)
    }
    const audio = form.get('audio')
    if (!audio || typeof audio === 'string') {
      throw new ToolError('An "audio" file is required.', 400)
    }
    if (audio.size > MAX_SPEECH_BYTES) {
      throw new ToolError('Audio recording is too large (maximum 25 MB).', 413)
    }
    const fileName = 'name' in audio && typeof audio.name === 'string' ? audio.name : undefined
    const mime = resolveSpeechMime(audio.type ?? '', fileName)
    const buf = Buffer.from(await audio.arrayBuffer())
    if (buf.length > MAX_SPEECH_BYTES) {
      throw new ToolError('Audio recording is too large (maximum 25 MB).', 413)
    }
    if (buf.length === 0) {
      throw new ToolError('I heard nothing', 422)
    }

    const transcribe: AudioTranscriber | undefined =
      opts.transcribeAudio ?? core.services.whisper?.transcribeAudio
    if (!transcribe) {
      throw new ToolError('Speech transcription is not available. Configure whisper.url or whisper.model in Settings.', 503)
    }

    const result = await transcribe(buf, mime)
    const transcript = String(result?.text ?? '').trim()
    if (!transcript) {
      throw new ToolError('I heard nothing', 422)
    }

    const msg = postUserMessage(dbConv, transcript, actor, c.req.header('x-miracle-look'), true)
    return c.json({ ...clientMsg(msg, clientConv)!, transcript }, 201)
  })

  core.app.get('/api/conversations/:conv/messages/:id/speech-text', (c) => {
    const { dbConv, clientConv } = resolveConv(c.req.param('conv'), c.get('actor'))
    const rawId = c.req.param('id')
    if (!/^\d+$/.test(rawId)) {
      throw new ToolError('Message not found.', 404)
    }
    const row: any = core.db.prepare('SELECT id, conv, text FROM conv_messages WHERE conv = ? AND id = ?').get(dbConv, Number(rawId))
    if (!row) {
      throw new ToolError('Message not found.', 404)
    }
    return c.json({
      id: Number(row.id),
      conv: clientConv,
      text: markdownToSpeechText(String(row.text ?? '')),
    })
  })

  core.app.post('/api/vigil/run', requireYou, async (c) => {
    const result = await runVigil(core)
    return c.json(result)
  })

  // Recover any durable wakes left pending/running before restart.
  setTimeout(() => engine.recoverPendingWakes(), 0).unref()
}
