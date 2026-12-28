// The Talent team: Talent's Decompose mode hired as one worker. Talent plans the brief into subtasks, hands each
// to a seat (the local model, or an agent it leads), checks every result and writes a report. Miracle gives it the
// errand's worktree as its folder and watches the run over Talent's own API. Talent is its own process, so the team
// works outside Miracle's sandbox: an owner allows that once per errand, on a Petition.
import { readEvents, talentHealth } from '../../talent/client.ts'
import { appendErrandOutput } from '../terminal.ts'
import { cachedDetect } from './detect.ts'
import { AsyncQueue, type DetectOpts, type WorkerCtx, type WorkerDef, type WorkerEvent, type WorkerSession } from './types.ts'

const HEAD = { 'content-type': 'application/json', 'x-talent': '1' }
const baseOf = (url?: string) => String(url ?? process.env.TALENT_URL ?? 'http://127.0.0.1:7420').replace(/\/+$/, '')
const DONE = new Set(['done', 'skipped'])

export const talentWorker: WorkerDef = {
  id: 'talent',
  label: 'Talent team',
  where: 'local',
  defaultModel: '',
  defaultNote: 'Talent plans the brief into subtasks, leads a small team through them and checks each result.',
  enabledDescription: 'Allow Miracle to hire Talent\'s Decompose mode for an errand. Talent plans the work, runs it with the seats set up in its own Settings and checks each piece. It works in the errand\'s own copy of the project but outside Miracle\'s sandbox, so the first turn of each errand asks an owner.',
  modelDescription: 'Leave empty: the seats and their models are chosen in Talent\'s Settings, under Decomposition executors.',
  defaultEnabled: () => true,
  // Whether Talent answers cannot be known without asking it, and each errand asks an owner: never picked unasked.
  installedSync: () => false,

  async detect(opts: DetectOpts = {}) {
    const base = baseOf(opts.talentUrl)
    return cachedDetect(`talent\0${base}`, async () => {
      const h = await talentHealth(base)
      if (!h.up) return { installed: false, models: [], note: 'Talent is not answering on this machine.' }
      let seats: string[] = []
      try { seats = (((await (await fetch(`${base}/api/decomp/executors`, { signal: AbortSignal.timeout(4000) })).json()) as any)?.available ?? []).map(String) } catch { /* an older Talent: still hireable */ }
      return { installed: true, models: [], version: seats.length ? `seats: ${seats.join(', ')}`.slice(0, 80) : undefined, note: h.ok ? undefined : 'Talent is up but its model is not loaded, so a team cannot start yet.' }
    }, { bypassCache: opts.bypassCache, ttlMs: 30_000 })
  },

  async run(ctx: WorkerCtx): Promise<WorkerSession> {
    const base = baseOf(ctx.talentUrl)
    const queue = new AsyncQueue<WorkerEvent>()
    let cancelled = false
    let approved = Boolean(ctx.alreadyApprovedUnsandboxed)
    let live: { id: string; ctrl: AbortController } | null = null
    let prior = ''
    const post = (path: string, body: unknown, method = 'POST', signal: AbortSignal = AbortSignal.timeout(15_000)) => fetch(`${base}${path}`, { method, headers: HEAD, body: JSON.stringify(body), signal })
    const refused = async (r: Response) => { try { return String(((await r.json()) as any)?.error ?? r.status) } catch { return String(r.status) } }

    async function runTurn(text: string): Promise<void> {
      if (!approved) {
        const ok = await new Promise<boolean>((resolve) => queue.push({
          kind: 'permission', id: `talent-team-${ctx.errandId}`, tool: 'talent', path: ctx.worktree,
          description: 'Let Talent\'s team work on this errand',
          requirePetition: true,
          reason: 'Talent runs as its own program, outside Miracle\'s sandbox. Its team will read and change files in this errand\'s copy of the project, with the seats and limits set in Talent.',
          respond: (allow) => resolve(allow),
        }))
        if (cancelled) return
        if (!ok) { queue.push({ kind: 'error', error: 'Talent\'s team was not allowed to work on this errand.' }); return }
        approved = true
      }
      const made = await post('/api/decomp', {})
      if (!made.ok) throw new Error(`Talent would not open a session: ${await refused(made)}`)
      const id = String(((await made.json()) as any)?.id ?? '')
      if (!id) throw new Error('Talent opened no session.')
      const request = prior ? `${text}\n\nWhat an earlier pass on this same work reported:\n${prior}` : text
      const put = await post(`/api/decomp/${id}`, { request: request.slice(0, 60_000), folder: { kind: 'path', path: ctx.worktree } }, 'PUT')
      if (!put.ok) throw new Error(`Talent would not take the brief: ${await refused(put)}`)
      await post(`/api/conversations/${id}`, { title: `Miracle errand ${ctx.errandId}`.slice(0, 80) }, 'PATCH').catch(() => {})

      const ctrl = new AbortController()
      live = { id, ctrl }
      const tasks = new Map<string, { title: string; status: string }>()
      const showPlan = () => queue.push({ kind: 'plan', items: [...tasks.values()].map((t) => ({ text: t.status === 'escalated' || t.status === 'not_done' ? `${t.title} (${t.status === 'escalated' ? 'needs a person' : 'not done'})` : t.title, done: DONE.has(t.status) })) })
      const take = (list: any[]) => { for (const t of list ?? []) if (t?.id) tasks.set(String(t.id), { title: String(t.title ?? t.id), status: String(t.status ?? 'pending') }) }
      const logRaw = (s: string) => { try { appendErrandOutput(ctx.dataDir, ctx.errandId, s) } catch { /* ignore */ } }
      const watch = async (res: Response) => readEvents(res, (e) => {
        if (cancelled) return
        if (e.type === 'error') throw new Error(`Talent: ${String(e.message ?? 'the run failed').slice(0, 300)}`)
        if (e.type === 'phase') { logRaw(`[talent] phase: ${e.phase}\n`); queue.push({ kind: 'text', text: `\n[Talent: ${e.phase}]\n` }) }
        else if (e.type === 'state') { tasks.clear(); take(e.state?.subtasks); if (tasks.size) showPlan() }
        else if (e.type === 'subtask') { take([e.subtask]); showPlan() }
        else if (e.type === 'subtask_removed') { tasks.delete(String(e.id)); showPlan() }
        else if (e.type === 'log' && e.entry?.text) { const line = `${String(e.entry.text).slice(0, 600)}\n`; logRaw(line); queue.push({ kind: 'text', text: line }) }
      })
      const read = async () => { const r = await fetch(`${base}/api/conversations/${id}`, { signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw new Error('Talent finished but its session could not be read back.'); return ((await r.json()) as any)?.decomp ?? {} }
      try {
        const res = await fetch(`${base}/api/decomp/${id}/plan?run=1`, { method: 'POST', headers: HEAD, body: '{}', signal: ctrl.signal })
        if (!res.ok) throw new Error(`Talent would not plan the work: ${await refused(res)}`)
        await watch(res)
        let st = await read()
        // A plan larger than one run should be waits for review in Talent; an errand was already sent on purpose.
        if (!cancelled && st.phase === 'review' && (st.subtasks ?? []).length) {
          queue.push({ kind: 'text', text: `\n[Talent planned ${st.subtasks.length} subtasks; running them]\n` })
          const again = await fetch(`${base}/api/decomp/${id}/run`, { method: 'POST', headers: HEAD, body: '{}', signal: ctrl.signal })
          if (!again.ok) throw new Error(`Talent would not run the plan: ${await refused(again)}`)
          await watch(again)
          st = await read()
        }
        if (cancelled) return
        const subs: any[] = st.subtasks ?? []
        if (!subs.length) throw new Error('Talent made no plan for this. Is its model loaded?')
        const left = subs.filter((t) => !DONE.has(String(t.status)))
        const report = String(st.report ?? '').trim()
        const tail = left.length ? `\n\nNot finished: ${left.map((t) => `${t.title} (${t.status})`).join('; ')}.` : ''
        prior = `${report}${tail}`.slice(-4000)
        const tok = st.orchestratorTokens ?? {}
        queue.push({ kind: 'text', text: `\n${report}${tail}\n` })
        queue.push({ kind: 'done', summary: `${subs.length - left.length} of ${subs.length} subtasks done by Talent's team.${tail} ${report}`.trim().slice(0, 500), tokens: Number(tok.input ?? 0) + Number(tok.output ?? 0) || undefined })
      } finally { if (live?.id === id) live = null }
    }

    async function shutdown(): Promise<void> {
      if (cancelled) return
      cancelled = true
      const l = live
      live = null
      if (l) {
        await post(`/api/decomp/${l.id}/stop`, {}, 'POST', AbortSignal.timeout(5000)).catch(() => {})
        l.ctrl.abort()
      }
      queue.close()
    }

    return {
      events: queue,
      prompt(text: string): Promise<void> {
        if (cancelled) return Promise.reject(new Error('The Talent team session is closed'))
        void runTurn(text).catch((err: any) => { if (!cancelled) queue.push({ kind: 'error', error: err?.message ?? String(err) }) })
        return Promise.resolve()
      },
      cancel: shutdown,
      close: shutdown,
    }
  },
}
