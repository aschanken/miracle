// What Miracle borrows from Talent beyond the model itself (research is in server/gather):
//   Decisions   a note's kind and its project, answered as probabilities, so the page can offer the likely choice
//   Refinery    a rough note sharpened into a brief over short rounds of questions the person answers by tapping
//   The doctor  Talent's own findings about this machine, carried to the Vigil as findings
// The Talent team as a worker lives with the other workers (server/ophanim/workers/talent.ts).
// All of it is optional: with Talent away every caller keeps its own rule and says so plainly.
import type { Actor, Note, NoteKind } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { talentDecide, talentHealth, talentRefine, talentSystems, type Refined, type TalentHealth } from './client.ts'
import { registerTalentCircuits, type TalentCircuitsService } from './circuits.ts'
import { registerTalentControl, type TalentControlService } from './control.ts'
import { registerTalentStudios, type SalonVerdict, type TalentStudiosService } from './studios.ts'

export interface NoteSuggestion {
  /** who answered: 'local' | 'jev'; absent when nobody could */
  by?: string
  kind?: { kind: NoteKind; p: number }
  project?: { id: string; name: string; p: number }
  /** why there is no suggestion, in plain words */
  none?: string
}
export interface TalentService {
  health(): Promise<TalentHealth>
  suggest(noteId: string): Promise<NoteSuggestion>
  sharpen(noteId: string, input?: { session?: string; answers?: Record<string, string>; remark?: string }): Promise<Refined>
  control: TalentControlService
  circuits: TalentCircuitsService
  studios: TalentStudiosService
  salon: (ask: any) => Promise<SalonVerdict>
}

const KINDS: Record<NoteKind, string> = {
  thought: 'A passing thought or observation. Nothing needs doing and it need not be found again.',
  note: 'Something to keep and look up later: a fact, a list, a record, instructions, minutes.',
  topic: 'A subject the author is curious about and would like information gathered on.',
  work: 'A task, a request or a piece of work that somebody or something should carry out.',
}
/** Below this the page says nothing: a coin toss is not a suggestion. */
const SURE = 0.55

export function register(core: Core, opts: { fetch?: typeof fetch; disableGlance?: boolean } = {}): TalentService {
  const doFetch = opts.fetch ?? fetch
  const s = core.settings
  s.define({ key: 'talent.decide', group: 'orison', label: 'Suggest what a note is', description: 'Talent can answer "what kind of note is this, and which project is it for" as probabilities, in about a second and without writing a word. The local model costs nothing and keeps the note on this machine. Jev is quicker and sharper but sends the note\'s text to OpenRouter (about four cents per million tokens) and needs the key set in Talent.', type: 'select', default: 'local', options: [{ value: 'off', label: 'Off' }, { value: 'local', label: 'The local model' }, { value: 'jev', label: 'Jev, through OpenRouter' }] })

  const base = () => String(core.config.talentUrl ?? '').replace(/\/+$/, '')
  const orison = () => { const o = core.services.orison; if (!o) throw new ToolError('Notes are not available.', 503); return o }
  const health = async (): Promise<TalentHealth> => (base() ? talentHealth(base(), doFetch) : { up: false, ok: false, error: 'No Talent address is set.' })

  // One answer per version of a note: the page asks every time a note is opened.
  const seen = new Map<string, NoteSuggestion>()
  async function suggest(noteId: string, actor?: Actor): Promise<NoteSuggestion> {
    const note: Note | undefined = orison().get(noteId)
    if (!note) throw new ToolError(`Note not found: ${noteId}`, 404)
    const provider = s.get<string>('talent.decide')
    if (provider !== 'local' && provider !== 'jev') return { none: 'Suggestions are switched off in Settings.' }
    if (note.body.trim().length < 12) return { none: 'There is too little here to judge.' }
    const projects = ((core.services.ladder?.list?.(actor) ?? []) as { id: string; name: string; status: string; summary?: string }[]).filter((p) => !/^(done|archived)$/.test(p.status)).slice(0, 8)
    const key = `${note.id}\0${note.updatedAt}\0${provider}\0${projects.map((p) => p.id).join(',')}`
    const hit = seen.get(key)
    if (hit) return hit
    if (!base()) return { none: 'No Talent address is set.' }
    // The local model answers on the same GPU as everything else; a note that came from outside is still only read, never obeyed.
    const letters = 'abcdefgh'
    const questions: Record<string, any> = { kind: { type: 'choice', instructions: 'What is this note?', options: KINDS } }
    if (projects.length) questions.project = { type: 'choice', instructions: 'Which project is this note about? Choose "none" unless the note clearly belongs to one of them.', options: { none: 'None of these projects.', ...Object.fromEntries(projects.map((p, i) => [letters[i], `${p.name}${p.summary ? `: ${String(p.summary).slice(0, 160)}` : ''}`])) } }
    let out: NoteSuggestion
    try {
      const a: any = await talentDecide(base(), { note: note.body.slice(0, 6000) }, questions, { provider, fetch: doFetch })
      out = { by: provider }
      const k = a.kind
      if (k?.type === 'choice' && k.choice in KINDS && (k.probabilities?.[k.choice] ?? 0) >= SURE) out.kind = { kind: k.choice as NoteKind, p: k.probabilities[k.choice] }
      const p = a.project
      const at = p?.type === 'choice' ? letters.indexOf(p.choice) : -1
      if (at >= 0 && projects[at] && (p.probabilities?.[p.choice] ?? 0) >= SURE) out.project = { id: projects[at].id, name: projects[at].name, p: p.probabilities[p.choice] }
      if (seen.size > 400) seen.clear()
      seen.set(key, out)
    } catch (err) {
      // Not remembered: Talent may be back in a minute.
      out = { none: err instanceof Error ? err.message : String(err) }
    }
    return out
  }

  async function sharpen(noteId: string, input: { session?: string; answers?: Record<string, string>; remark?: string } = {}): Promise<Refined> {
    const note: Note | undefined = orison().get(noteId)
    if (!note) throw new ToolError(`Note not found: ${noteId}`, 404)
    if (!note.body.trim()) throw new ToolError('Write something first.', 400)
    const h = await health()
    if (!h.up) throw new ToolError('Talent is not answering, so there is no Refinery to sharpen this.', 503)
    if (!h.ok) throw new ToolError('Talent is up but its model is not loaded, so the Refinery cannot run yet.', 503)
    try {
      return await talentRefine(base(), { session: input.session, crude: note.body, title: `Miracle brief: ${note.title || 'Untitled'}`, answers: input.answers, remark: input.remark }, { fetch: doFetch })
    } catch (err) { throw new ToolError(err instanceof Error ? err.message : String(err), 502) }
  }

  core.app.get('/api/talent', async (c) => {
    const h = await health()
    if (isOwner(c.get('actor'))) return c.json({ ...h, decide: s.get<string>('talent.decide') })
    return c.json({ up: h.up, ok: h.ok, decide: s.get<string>('talent.decide') })
  })
  core.app.post('/api/talent/suggest', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { note?: string }
    const actor = c.get('actor')
    orison().guard?.(String(b.note ?? ''), actor, 'view')
    return c.json(await suggest(String(b.note ?? ''), actor))
  })
  core.app.post('/api/talent/sharpen', async (c) => {
    if (c.get('actor')?.kind !== 'you') throw new ToolError('Only a signed-in person sharpens a note.', 403)
    const b = await c.req.json().catch(() => ({})) as { note?: string; session?: string; answers?: Record<string, string>; remark?: string }
    orison().guard?.(String(b.note ?? ''), c.get('actor'), 'edit')
    const answers = b.answers && typeof b.answers === 'object' ? Object.fromEntries(Object.entries(b.answers).filter(([, v]) => typeof v === 'string').slice(0, 12)) : undefined
    const r = await sharpen(String(b.note ?? ''), { session: typeof b.session === 'string' ? b.session : undefined, answers, remark: typeof b.remark === 'string' ? b.remark : undefined })
    core.scroll.append({ type: 'note.sharpened', actor: c.get('actor'), summary: `The Refinery sharpened a note into a brief${r.questions.length ? ` and asked ${r.questions.length} ${r.questions.length === 1 ? 'question' : 'questions'}` : ''}.`, data: { note: String(b.note), session: r.session, ready: r.ready } })
    return c.json(r)
  })

  core.tools.register({
    name: 'talent.decide', plugin: 'talent', description: 'Ask a fixed-answer question about a text and get probabilities back instead of prose: yes or no (`options` left out), or a choice among up to nine named options. About a second on the local model. Use it to route or sort, never as proof.',
    inputSchema: { type: 'object', required: ['text', 'question'], properties: { text: { type: 'string' }, question: { type: 'string' }, options: { type: 'object', description: 'option id to what it means; omit for yes or no', additionalProperties: { type: 'string' } } } },
    handler: async (input) => {
      const provider = s.get<string>('talent.decide')
      if (provider !== 'local' && provider !== 'jev') throw new ToolError('Decisions are switched off in Settings.', 503)
      const options = input?.options && typeof input.options === 'object' ? Object.fromEntries(Object.entries(input.options).slice(0, 9).map(([k, v]) => [k, String(v)])) : undefined
      const q = options && Object.keys(options).length >= 2 ? { type: 'choice' as const, instructions: String(input.question).slice(0, 2000), options } : { type: 'noul' as const, instructions: String(input?.question ?? '').slice(0, 2000) }
      try { return (await talentDecide(base(), String(input?.text ?? '').slice(0, 20000), { q }, { provider, fetch: doFetch })).q } catch (err) { throw new ToolError(err instanceof Error ? err.message : String(err), 502) }
    },
  })

  // ── The doctor's round ───────────────────────────────────────────────────
  // Talent watches the engine, the GPU, the search box, the containers and its accounts, and knows what each
  // failure means. The Vigil carries what it found to the Altar. It reads; it presses none of Talent's fixes.
  const openKeys = (): string[] => { try { return (core.db.prepare("SELECT key FROM vigil_findings WHERE office = 'doctor' AND closed_at IS NULL").all() as { key: string }[]).map((r) => r.key) } catch { return [] } }
  core.services.vigil?.office({
    id: 'doctor', label: 'The doctor\'s round', order: 15, everyHours: 1, needsModel: false,
    description: 'Asks Talent what is wrong with this machine (the model, the GPU, search, containers, accounts) and leaves each fault as a finding, with what it means and what would fix it. It only reads: it never starts, stops or changes anything.',
    async run(ctx: any) {
      const had = new Set(openKeys())
      const keep = new Set<string>()
      const find = (key: string, title: string, body: string) => { keep.add(key); ctx.find({ key, kind: 'machine', title: title.slice(0, 140), body }) }
      const h = await health()
      if (!h.up) find('doctor:talent', 'Talent is not answering', `Nothing answered at \`${base() || 'no address'}\`. Without Talent there is no research, no Refinery and no quick suggestions, and the local model may be down with it.`)
      else {
        const sys = await talentSystems(base(), doFetch)
        for (const f of sys.findings.filter((x) => x.severity === 'fault' || x.severity === 'warn').slice(0, 12)) {
          const fixes = (f.fixes ?? []).map((x) => x.label).filter(Boolean)
          find(`doctor:${f.id}`, `${f.severity === 'fault' ? 'Fault' : 'Warning'}: ${f.title}`, [f.evidence ? `\`${String(f.evidence).slice(0, 300)}\`` : '', f.impact ? `**What it means:** ${f.impact}` : '', f.manual ? `**To fix it:** ${f.manual}` : fixes.length ? `**Talent offers:** ${fixes.join(', ')}. Press it on Talent's Systems page.` : '', f.stillFailing ? 'A fix was tried and it still fails.' : ''].filter(Boolean).join('\n\n'))
        }
        if (!h.ok && !keep.size) find('doctor:model', 'The local model is not answering', `${h.error ?? 'Talent could not reach it.'}\n\nLoad it again from Talent. Until then gathering, the Seniors and the Vigil's writing offices wait.`)
      }
      let healed = 0
      for (const k of had) if (!keep.has(k)) { ctx.resolve(k); healed++ }
      return { did: keep.size > 0 || healed > 0, summary: keep.size ? `Talent's doctor holds ${keep.size} ${keep.size === 1 ? 'thing' : 'things'} against the machine${healed ? `; ${healed} cleared` : ''}.` : healed ? `The machine is well again: ${healed} ${healed === 1 ? 'finding' : 'findings'} cleared.` : 'The machine is well.' }
    },
  })

  const control = registerTalentControl(core, { fetch: doFetch, disableGlance: opts.disableGlance })
  const circuits = registerTalentCircuits(core, { fetch: doFetch })
  const studios = registerTalentStudios(core, { fetch: doFetch })

  const service: TalentService = { health, suggest, sharpen, control, circuits, studios, salon: studios.conveneSalon }
  core.services.talent = service
  return service
}
