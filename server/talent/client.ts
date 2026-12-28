// Talent is the harness that already runs on this machine beside Miracle. Besides serving the model it knows how
// to answer fixed questions as probabilities (Decisions), sharpen a crude ask over short rounds of questions (the
// Refinery), lead a small team through a planned piece of work (Decompose), run Dynamo Loop circuits, host the Forum,
// draft project charters (Drafter), conduct blind Unison audits (Conductor), generate/cutout/vectorize assets (FLARE),
// and say what is wrong with the machine (the Systems doctor). Everything here drives those over Talent's own HTTP API,
// exactly as its pages do. Nothing here starts, stops or swaps a model, and no doctor fix is ever pressed from Miracle.

export interface TalentHealth { up: boolean; ok: boolean; model?: string; error?: string }
export type TalentQuestion = { type: 'noul'; instructions: string } | { type: 'choice'; instructions: string; options: Record<string, string> }
export type TalentAnswer = { type: 'noul'; p: number } | { type: 'choice'; choice: string; probabilities: Record<string, number> }
export interface TalentFinding { id: string; component: string; severity: 'fault' | 'warn' | 'info'; title: string; evidence: string; impact?: string; manual?: string; fixes?: { label?: string }[]; firstSeen?: number; stillFailing?: boolean }
export interface TalentSystems { worst: string; headline?: string; faults: number; warns: number; findings: TalentFinding[] }
export interface Refined { session: string; brief: string; reading: string; changes: string[]; open: string[]; ready: boolean; questions: { id: string; text: string; options: string[] }[] }

// ── Dynamo (Loop) types ───────────────────────────────────────────────────────
export interface TalentLoopGraph {
  blocks: Record<string, unknown>[]
  edges: Record<string, unknown>[]
  vars?: Record<string, string>
  config?: {
    maxRounds?: number
    timeLimitMin?: number
    capUsd?: number
    delaySec?: number
    workdir?: string
    stopOnError?: boolean
  }
  templateNotes?: string
  title?: string
  autoLayout?: boolean
}

export interface TalentLoopHumanDecision {
  decision: 'approve' | 'reject' | 'stop'
  note?: string
  rating?: number
  choice?: string
  varPatch?: Record<string, string>
  step?: boolean
}

export interface TalentLoopLedgerInput {
  round?: number
  kind?: 'attempt' | 'lesson' | 'persona' | 'champion' | 'note'
  title: string
  body?: string
  outcome?: 'worked' | 'dead-end' | 'partial' | 'info'
}

// ── Forum types ───────────────────────────────────────────────────────────────
export interface TalentForumCast {
  reading: string
  picks: { id: string; why: string }[]
}

export interface TalentForumRosterItem {
  id: string
  name: string
  era?: string
  role?: string
  [k: string]: unknown
}

// ── Drafter types ─────────────────────────────────────────────────────────────
export interface TalentDrafterSheet {
  name?: string
  intent?: string
  goals?: string
  nonGoals?: string
  constraints?: string
  decisions?: string
  questions?: string
  who?: string
  reach?: string
  done?: string
  never?: string
  notInScope?: string
  [k: string]: unknown
}

export interface TalentDrafterTurnInput {
  goal?: string
  answers?: Record<string, string>
  remark?: string
  deeper?: boolean
}

// ── Conductor types ───────────────────────────────────────────────────────────
export interface TalentConductorSeat {
  harness: string
  model?: string
  via?: 'opencode' | 'openrouter'
}

export interface TalentConductorConfig {
  motion?: string
  context?: string
  form?: 'round' | 'unison' | 'jam' | 'assign'
  conductor?: string
  seats?: TalentConductorSeat[]
  rounds?: number
  dynamics?: 'p' | 'mf' | 'f'
  folder?: { kind: 'scratch' | 'new' | 'path'; path?: string }
  access?: 'read' | 'edit' | 'full'
  capUsd?: number
}

// ── FLARE types ───────────────────────────────────────────────────────────────
export interface TalentFlareUploadInput {
  data: string
  slot?: 'base' | 'ref' | 'mask' | 'sketch' | 'pose'
  label?: string
}

export interface TalentFlareFile {
  bytes: Buffer
  mime: string
}

const HEAD = { 'content-type': 'application/json', 'x-talent': '1' }
const READ_HEAD = { 'x-talent': '1' }
const trim = (base: string) => base.replace(/\/+$/, '')
const safeId = (id: string, label = 'session') => {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error(`That is not a valid ${label} id.`)
  return id
}
const why = async (r: Response) => { try { return String(((await r.json()) as any)?.error ?? r.status).slice(0, 240) } catch { return String(r.status) } }

/** `up` is Talent's own process answering; `ok` is the model behind it answering too. */
export async function talentHealth(base: string, doFetch: typeof fetch = fetch): Promise<TalentHealth> {
  try {
    const r = await doFetch(`${trim(base)}/api/health`, { signal: AbortSignal.timeout(4000) })
    const j: any = await r.json()
    return { up: true, ok: !!j?.ok, model: typeof j?.model?.id === 'string' ? j.model.id : undefined, error: j?.ok ? undefined : String(j?.error ?? 'the model is not answering').slice(0, 200) }
  } catch { return { up: false, ok: false, error: 'Talent is not answering.' } }
}

/** Fixed-answer questions about a text, answered as probabilities. Throws when nobody can answer; the caller keeps its own rule. */
export async function talentDecide<K extends string>(base: string, state: string | Record<string, string>, questions: Record<K, TalentQuestion>, o: { provider?: 'local' | 'jev'; fetch?: typeof fetch } = {}): Promise<Record<K, TalentAnswer>> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/decide`, { method: 'POST', headers: HEAD, body: JSON.stringify({ state, questions, ...(o.provider ? { provider: o.provider } : {}) }), signal: AbortSignal.timeout(60_000) })
  if (!r.ok) throw new Error(`Talent could not decide: ${await why(r)}`)
  return ((await r.json()) as any).answers
}

/** What Talent's doctor currently holds against the machine. A read; it sweeps nothing and fixes nothing. */
export async function talentSystems(base: string, doFetch: typeof fetch = fetch): Promise<TalentSystems> {
  const r = await doFetch(`${trim(base)}/api/systems`, { signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new Error(`Talent's Systems page would not answer (${r.status}).`)
  const snap: any = ((await r.json()) as any)?.snap ?? {}
  return { worst: String(snap.worst ?? 'unknown'), headline: snap.headline, faults: Number(snap.faults ?? 0), warns: Number(snap.warns ?? 0), findings: Array.isArray(snap.doctor?.findings) ? snap.doctor.findings : [] }
}

/** Read a Talent event stream to its end. `on` may throw to give up; a `done` event ends it. */
export async function readEvents(res: Response, on: (e: any) => void | Promise<void>): Promise<void> {
  if (!res.body) return
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buf += dec.decode(chunk.value, { stream: true })
      let cut: number
      while ((cut = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, cut).trim()
        buf = buf.slice(cut + 1)
        if (!line.startsWith('data:')) continue
        let e: any
        try { e = JSON.parse(line.slice(5)) } catch { continue }
        if (e?.type === 'done') return
        await on(e)
      }
    }
  } finally { reader.cancel().catch(() => {}) }
}

/** The standing direction the Refinery follows when the product is a brief for one of Miracle's workers. */
export const BRIEF_DIRECTION = [
  'The product is a brief for a coding agent that will work alone in a fresh copy of a project and cannot ask anything back.',
  'Shape it as: one sentence saying the outcome; what is in scope and what is not; constraints it must keep; and "Done when", a short list of things that can be checked.',
  'Keep every fact the author gave and add none of your own. Where something that changes the work is not said, ask rather than guess.',
  'Plain words, no preamble, no praise.',
].join(' ')

/**
 * One stage of the Refinery on a note: the first call opens a session with the note as the crude ask, later calls
 * carry the person's answers. The session stays in Talent's sidebar, so it can be opened and carried on there.
 */
export async function talentRefine(base: string, input: { session?: string; crude?: string; title?: string; answers?: Record<string, string>; remark?: string }, o: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<Refined> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  let id = input.session
  if (!id) {
    if (!input.crude?.trim()) throw new Error('There is nothing to sharpen yet.')
    const made = await doFetch(`${b}/api/refinery`, { method: 'POST', headers: HEAD, body: JSON.stringify({ line: 'gas' }), signal: AbortSignal.timeout(10_000) })
    if (!made.ok) throw new Error(`Talent would not open the Refinery: ${await why(made)}`)
    id = String(((await made.json()) as any)?.id ?? '')
    if (!id) throw new Error('Talent opened no session.')
    const put = await doFetch(`${b}/api/refinery/${id}`, { method: 'PUT', headers: HEAD, body: JSON.stringify({ line: 'gas', crude: input.crude.slice(0, 12000), target: 'a coding agent', instructions: BRIEF_DIRECTION }), signal: AbortSignal.timeout(10_000) })
    if (!put.ok) throw new Error(`Talent would not take the note: ${await why(put)}`)
    if (input.title) await doFetch(`${b}/api/conversations/${id}`, { method: 'PATCH', headers: HEAD, body: JSON.stringify({ title: input.title.slice(0, 80) }), signal: AbortSignal.timeout(10_000) }).catch(() => {})
  } else safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 6 * 60_000)
  try {
    const res = await doFetch(`${b}/api/refinery/${id}/turn`, { method: 'POST', headers: HEAD, body: JSON.stringify({ answers: input.answers ?? {}, ...(input.remark?.trim() ? { remark: input.remark.trim().slice(0, 2000) } : {}) }), signal: ctrl.signal })
    if (!res.ok) throw new Error(`The Refinery would not run: ${await why(res)}`)
    await readEvents(res, (e) => { if (e?.type === 'error') throw new Error(`The Refinery: ${String(e.message ?? 'the stage failed').slice(0, 200)}`) })
  } catch (err) {
    await doFetch(`${b}/api/refinery/${id}/stop`, { method: 'POST', headers: HEAD, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {})
    if (ctrl.signal.aborted) throw new Error('The Refinery took too long, so it was stopped.')
    throw err
  } finally { clearTimeout(timer) }
  const got = await doFetch(`${b}/api/conversations/${id}`, { signal: AbortSignal.timeout(10_000) })
  if (!got.ok) throw new Error('The Refinery finished but its session could not be read back.')
  const st: any = ((await got.json()) as any)?.refinery
  if (!st) throw new Error('That session is not a Refinery batch.')
  if (!String(st.product ?? '').trim()) throw new Error(st.error ? `The Refinery: ${String(st.error).slice(0, 200)}` : 'The Refinery wrote nothing. Is the local model loaded?')
  const last = [...(st.turns ?? [])].reverse().find((t: any) => t.role === 'refinery')
  return {
    session: id, brief: String(st.product).trim(), reading: String(last?.text ?? '').trim(), changes: (last?.changes ?? []).map(String), open: (st.open ?? []).map(String), ready: !!st.ready,
    questions: (last?.questions ?? []).filter((q: any) => !q.answer).map((q: any) => ({ id: String(q.id), text: String(q.text), options: (q.options ?? []).map(String).slice(0, 5) })),
  }
}

// ── Dynamo (Loop) API helpers ─────────────────────────────────────────────────

export async function talentLoopCreate(
  base: string,
  input: { title?: string; templateId?: string; folderId?: string | null; mode?: string } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not create a Loop session: ${await why(r)}`)
  return r.json()
}

export async function talentLoopPutGraph(
  base: string,
  id: string,
  graph: TalentLoopGraph,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/graph`, {
    method: 'PUT',
    headers: HEAD,
    body: JSON.stringify(graph),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not save the Loop graph: ${await why(r)}`)
  return r.json()
}

export async function talentLoopPlay(
  base: string,
  id: string,
  input: { step?: boolean } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<{ started: boolean }> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/play`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not start the Loop session: ${await why(r)}`)
  return r.json() as Promise<{ started: boolean }>
}

export async function talentLoopStop(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<{ ok: boolean }> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/stop`, {
    method: 'POST',
    headers: HEAD,
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  })
  if (!r.ok) throw new Error(`Talent would not stop the Loop session: ${await why(r)}`)
  return r.json() as Promise<{ ok: boolean }>
}

export async function talentLoopHuman(
  base: string,
  id: string,
  input: TalentLoopHumanDecision,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/human`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not accept the human decision: ${await why(r)}`)
  return r.json()
}

export async function talentLoopLedgerAdd(
  base: string,
  id: string,
  entry: TalentLoopLedgerInput,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/ledger`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(entry),
    signal: AbortSignal.timeout(10_000),
  })
  if (!r.ok) throw new Error(`Talent would not add a Field Log entry: ${await why(r)}`)
  return r.json()
}

export async function talentLoopGet(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conversations/${safeId(id)}`, {
    headers: READ_HEAD,
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not return the Loop session: ${await why(r)}`)
  return r.json()
}

export async function talentLoopStream(
  base: string,
  id: string,
  onEvent: (e: any) => void | Promise<void>,
  o: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<void> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/loop/${safeId(id)}/stream`, {
    headers: { ...READ_HEAD, accept: 'text/event-stream' },
    signal: o.signal,
  })
  if (!r.ok) throw new Error(`Talent would not stream the Loop session: ${await why(r)}`)
  await readEvents(r, onEvent)
}

// ── The Forum API helpers ─────────────────────────────────────────────────────

export async function talentForumRoster(
  base: string,
  o: { fetch?: typeof fetch } = {},
): Promise<{ figures: TalentForumRosterItem[]; [k: string]: unknown }> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/forum/roster`, {
    headers: READ_HEAD,
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not return the Forum roster: ${await why(r)}`)
  return r.json() as Promise<{ figures: TalentForumRosterItem[] }>
}

export async function talentForumCast(
  base: string,
  input: { title: string; body?: string; engineering?: boolean },
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<TalentForumCast> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/forum/cast`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify({
      title: input.title.slice(0, 160),
      body: (input.body ?? '').slice(0, 8000),
      engineering: Boolean(input.engineering),
    }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
  })
  if (!r.ok) throw new Error(`The Forum would not cast a bench: ${await why(r)}`)
  return r.json() as Promise<TalentForumCast>
}

export async function talentForumCreate(
  base: string,
  input: {
    mode?: string
    motion?: { title: string; body?: string }
    bench?: string[]
    engineering?: boolean
  } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const r = await doFetch(`${b}/api/forum`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify({ mode: input.mode ?? 'forum' }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not open the Forum: ${await why(r)}`)
  const conv: any = await r.json()
  const id = String(conv?.id ?? '')
  if (!id) throw new Error('Talent opened no Forum session.')
  if (input.motion || input.bench || input.engineering !== undefined) {
    return talentForumPut(b, id, {
      ...(input.motion ? { motion: input.motion } : {}),
      ...(input.bench ? { bench: input.bench } : {}),
      ...(input.engineering !== undefined ? { engineering: input.engineering } : {}),
    }, { fetch: doFetch })
  }
  return conv
}

export async function talentForumPut(
  base: string,
  id: string,
  input: { motion?: { title: string; body?: string }; bench?: string[]; engineering?: boolean },
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/forum/${safeId(id)}`, {
    method: 'PUT',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`The Forum would not update the motion: ${await why(r)}`)
  return r.json()
}

export async function talentForumSit(
  base: string,
  id: string,
  input: { count?: number } = {},
  o: { fetch?: typeof fetch; timeoutMs?: number; onEvent?: (e: any) => void | Promise<void> } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const sid = safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 6 * 60_000)
  try {
    const r = await doFetch(`${b}/api/forum/${sid}/sit`, {
      method: 'POST',
      headers: HEAD,
      body: JSON.stringify({ count: input.count ?? 1 }),
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`The Forum would not sit: ${await why(r)}`)
    await readEvents(r, async (e) => {
      if (e?.type === 'error') throw new Error(`The Forum: ${String(e.message ?? 'sitting failed').slice(0, 200)}`)
      if (o.onEvent) await o.onEvent(e)
    })
  } catch (err) {
    await doFetch(`${b}/api/forum/${sid}/stop`, { method: 'POST', headers: HEAD, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {})
    if (ctrl.signal.aborted) throw new Error('The Forum sitting took too long, so it was stopped.')
    throw err
  } finally { clearTimeout(timer) }
  const got = await doFetch(`${b}/api/conversations/${sid}`, { headers: READ_HEAD, signal: AbortSignal.timeout(15_000) })
  if (!got.ok) throw new Error('The Forum finished sitting but its thread could not be read back.')
  return got.json()
}

export async function talentForumMinutes(
  base: string,
  id: string,
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const sid = safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 3 * 60_000)
  try {
    const r = await doFetch(`${b}/api/forum/${sid}/minutes`, {
      method: 'POST',
      headers: HEAD,
      body: '{}',
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`The Forum clerk would not write minutes: ${await why(r)}`)
    await readEvents(r, (e) => {
      if (e?.type === 'error') throw new Error(`The Forum clerk: ${String(e.message ?? 'minutes failed').slice(0, 200)}`)
    })
  } catch (err) {
    await doFetch(`${b}/api/forum/${sid}/stop`, { method: 'POST', headers: HEAD, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {})
    if (ctrl.signal.aborted) throw new Error('The Forum clerk took too long, so it was stopped.')
    throw err
  } finally { clearTimeout(timer) }
  const got = await doFetch(`${b}/api/conversations/${sid}`, { headers: READ_HEAD, signal: AbortSignal.timeout(15_000) })
  if (!got.ok) throw new Error('The Forum clerk finished but the minutes could not be read back.')
  return got.json()
}

// ── Drafter API helpers ───────────────────────────────────────────────────────

export async function talentDrafterCreate(
  base: string,
  input: { mode?: string } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/drafter`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify({ mode: input.mode ?? 'drafter' }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not open the Drafter: ${await why(r)}`)
  return r.json()
}

export async function talentDrafterPut(
  base: string,
  id: string,
  input: { goal?: string; folder?: string; lookups?: boolean; sheet?: TalentDrafterSheet },
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/drafter/${safeId(id)}`, {
    method: 'PUT',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`The Drafter would not update the draft: ${await why(r)}`)
  return r.json()
}

export async function talentDrafterTurn(
  base: string,
  id: string,
  input: TalentDrafterTurnInput = {},
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const sid = safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 6 * 60_000)
  try {
    const r = await doFetch(`${b}/api/drafter/${sid}/turn`, {
      method: 'POST',
      headers: HEAD,
      body: JSON.stringify({
        ...(input.goal !== undefined ? { goal: input.goal.slice(0, 8000) } : {}),
        ...(input.answers ? { answers: input.answers } : {}),
        ...(input.remark ? { remark: input.remark.slice(0, 2000) } : {}),
        ...(input.deeper ? { deeper: true } : {}),
      }),
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`The Drafter would not run a turn: ${await why(r)}`)
    await readEvents(r, (e) => {
      if (e?.type === 'error') throw new Error(`The Drafter: ${String(e.message ?? 'turn failed').slice(0, 200)}`)
    })
  } catch (err) {
    await doFetch(`${b}/api/drafter/${sid}/stop`, { method: 'POST', headers: HEAD, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {})
    if (ctrl.signal.aborted) throw new Error('The Drafter took too long, so it was stopped.')
    throw err
  } finally { clearTimeout(timer) }
  return talentDrafterGet(b, sid, { fetch: doFetch })
}

export async function talentDrafterGet(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conversations/${safeId(id)}`, {
    headers: READ_HEAD,
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not return the Drafter session: ${await why(r)}`)
  return r.json()
}

// ── Conductor API helpers ─────────────────────────────────────────────────────

export async function talentConductorCreate(
  base: string,
  input: { mode?: string; folderId?: string | null } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conductor`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not create a Conductor session: ${await why(r)}`)
  return r.json()
}

export async function talentConductorConfigure(
  base: string,
  id: string,
  cfg: TalentConductorConfig,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conductor/${safeId(id)}`, {
    method: 'PUT',
    headers: HEAD,
    body: JSON.stringify(cfg),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`The Conductor would not accept that configuration: ${await why(r)}`)
  return r.json()
}

export async function talentConductorPlay(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<{ ok: boolean; title?: string }> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conductor/${safeId(id)}/play`, {
    method: 'POST',
    headers: HEAD,
    body: '{}',
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`The Conductor would not start: ${await why(r)}`)
  return r.json() as Promise<{ ok: boolean; title?: string }>
}

export async function talentConductorStop(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<{ ok: boolean }> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conductor/${safeId(id)}/stop`, {
    method: 'POST',
    headers: HEAD,
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  })
  if (!r.ok) throw new Error(`The Conductor would not stop: ${await why(r)}`)
  return r.json() as Promise<{ ok: boolean }>
}

export async function talentConductorGet(
  base: string,
  id: string,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conversations/${safeId(id)}`, {
    headers: READ_HEAD,
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not return the Conductor session: ${await why(r)}`)
  return r.json()
}

export async function talentConductorStream(
  base: string,
  id: string,
  onEvent: (e: any) => void | Promise<void>,
  o: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<void> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/conductor/${safeId(id)}/stream`, {
    headers: { ...READ_HEAD, accept: 'text/event-stream' },
    signal: o.signal,
  })
  if (!r.ok) throw new Error(`The Conductor would not stream: ${await why(r)}`)
  await readEvents(r, onEvent)
}

// ── FLARE API helpers ─────────────────────────────────────────────────────────

export async function talentFlareCreate(
  base: string,
  input: { mode?: string; folderId?: string | null } = {},
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/flare`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`Talent would not open FLARE: ${await why(r)}`)
  return r.json()
}

export async function talentFlareUpload(
  base: string,
  id: string,
  input: TalentFlareUploadInput,
  o: { fetch?: typeof fetch } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/flare/${safeId(id)}/upload`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(30_000),
  })
  if (!r.ok) throw new Error(`FLARE would not accept the upload: ${await why(r)}`)
  return r.json()
}

export async function talentFlareGenerate(
  base: string,
  id: string,
  input: { prompt: string; [k: string]: unknown },
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const sid = safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 6 * 60_000)
  try {
    const r = await doFetch(`${b}/api/flare/${sid}/generate`, {
      method: 'POST',
      headers: HEAD,
      body: JSON.stringify(input),
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`FLARE would not generate: ${await why(r)}`)
    await readEvents(r, (e) => {
      if (e?.type === 'error') throw new Error(`FLARE: ${String(e.message ?? 'generation failed').slice(0, 200)}`)
    })
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error('FLARE generation took too long.')
    throw err
  } finally { clearTimeout(timer) }
  const got = await doFetch(`${b}/api/conversations/${sid}`, { headers: READ_HEAD, signal: AbortSignal.timeout(15_000) })
  if (!got.ok) throw new Error('FLARE finished but its session could not be read back.')
  return got.json()
}

export async function talentFlarePreset(
  base: string,
  id: string,
  input: { presetId: string; frameId?: string; params?: Record<string, unknown> },
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<any> {
  const doFetch = o.fetch ?? fetch
  const b = trim(base)
  const sid = safeId(id)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 6 * 60_000)
  try {
    const r = await doFetch(`${b}/api/flare/${sid}/preset`, {
      method: 'POST',
      headers: HEAD,
      body: JSON.stringify(input),
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`FLARE would not run preset ${input.presetId}: ${await why(r)}`)
    await readEvents(r, (e) => {
      if (e?.type === 'error') throw new Error(`FLARE preset: ${String(e.message ?? 'preset failed').slice(0, 200)}`)
    })
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(`FLARE preset ${input.presetId} took too long.`)
    throw err
  } finally { clearTimeout(timer) }
  const got = await doFetch(`${b}/api/conversations/${sid}`, { headers: READ_HEAD, signal: AbortSignal.timeout(15_000) })
  if (!got.ok) throw new Error('FLARE preset finished but its session could not be read back.')
  return got.json()
}

export async function talentFlareVisionSegment(
  base: string,
  id: string,
  input: { frameId?: string } = {},
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<any> {
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/flare/${safeId(id)}/segment/vision`, {
    method: 'POST',
    headers: HEAD,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(o.timeoutMs ?? 90_000),
  })
  if (!r.ok) throw new Error(`FLARE vision scan failed: ${await why(r)}`)
  return r.json()
}

export async function talentFlareReadFile(
  base: string,
  id: string,
  file: string,
  o: { fetch?: typeof fetch } = {},
): Promise<TalentFlareFile> {
  if (!/^[a-zA-Z0-9._-]+$/.test(file)) throw new Error('Invalid FLARE filename.')
  const r = await (o.fetch ?? fetch)(`${trim(base)}/api/flare/${safeId(id)}/files/${encodeURIComponent(file)}`, {
    headers: READ_HEAD,
    signal: AbortSignal.timeout(30_000),
  })
  if (!r.ok) throw new Error(`FLARE could not read ${file}: ${await why(r)}`)
  const mime = r.headers.get('content-type') || 'application/octet-stream'
  const bytes = Buffer.from(await r.arrayBuffer())
  return { bytes, mime }
}
