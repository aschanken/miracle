// A stand-in for the Seraph service, for tests: the routes Miracle calls, answering from a small script.
import { createServer, type IncomingMessage, type Server } from 'node:http'

export interface FakeSeraphCall { method: string; path: string; headers: IncomingMessage['headers']; body: any }

export interface FakeSeraph {
  url: string
  calls: FakeSeraphCall[]
  /** Change what it answers between steps of a test. */
  state: {
    up: boolean
    phase: string
    roster: any[]
    /** Answer a chat with this; return { status, body } to refuse instead. */
    chat: (body: any, headers: IncomingMessage['headers']) => any
    claim: (body: any) => { status: number; body: any }
    admin: boolean
    /** Seraph's route board (GET /api/routes); undefined answers 404 like an older Seraph. */
    routes?: any[]
    /** Headers Seraph stamps on a chat reply (x-seraph-where and the like). */
    stamp?: (body: any, headers: IncomingMessage['headers']) => Record<string, string>
  }
  close(): Promise<void>
}

export async function startFakeSeraph(init: Partial<FakeSeraph['state']> = {}): Promise<FakeSeraph> {
  const calls: FakeSeraphCall[] = []
  const state: FakeSeraph['state'] = {
    up: true,
    phase: 'ready',
    roster: [{ id: 'local', lane: 'local', upstream: '', label: 'Local engine', window: null, enabled: true, ready: true }],
    chat: (body) => ({ model: body.model === 'local' ? 'qwen-test' : body.model, choices: [{ message: { content: `ok from ${body.model}` } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    claim: (body) => ({ status: 200, body: { ok: true, claim: { kind: body.kind, holder: body.holder, profile: 'vision-test' }, moved: true, message: 'loaded' } }),
    admin: false,
    ...init,
  }
  const srv: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]
      let body: any = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = raw }
      calls.push({ method: req.method ?? 'GET', path, headers: req.headers, body })
      const send = (status: number, obj: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)) }
      if (!state.up) { req.socket.destroy(); return }
      if (path === '/api/health') return send(200, { ok: true, version: '0.1.0-test', observe: false, uptimeS: 1, engineUrl: 'http://127.0.0.1:8091' })
      if (path === '/api/models') return send(200, { models: state.roster })
      if (path === '/api/routes' && state.routes) return send(200, { at: Date.now(), circuits: state.routes, sources: [], providers: [], tape: [] })
      if (path === '/api/glance') return send(200, { t: Date.now(), phase: state.phase, modelId: 'qwen-test', profile: 'test-profile', nCtx: 8192, writeTps: 50, slots: [{ id: 0, busy: false }], lanes: [] })
      if (path === '/v1/chat/completions' && req.method === 'POST') {
        const out = state.chat(body, req.headers)
        if (out && typeof out.status === 'number' && out.body) return send(out.status, out.body)
        for (const [k, v] of Object.entries(state.stamp?.(body, req.headers) ?? {})) res.setHeader(k, v)
        return send(200, out)
      }
      if (path === '/api/engine/claim') {
        if (req.method === 'DELETE') return send(200, { ok: true, released: [], restored: true, message: 'released' })
        const r = state.claim(body)
        return send(r.status, r.body)
      }
      if (path.startsWith('/api/engine/actions/')) return send(200, { message: 'done' })
      if (path === '/api/providers' || path.startsWith('/api/providers/') || (path.startsWith('/api/models/') && req.method !== 'GET')) {
        if (!state.admin) return send(403, { error: 'admin needs an owner login or a token granted it' })
        if (path === '/api/providers') return send(200, [{ id: 'deepseek', key: null }, { id: 'openrouter', key: '…abcd' }])
        return send(200, { ok: true })
      }
      send(404, { error: { message: 'not found', type: 'seraph', code: 'not_found' } })
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as any).port
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    state,
    close: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()) }),
  }
}
