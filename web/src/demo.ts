// A hub that lives in the tab. Used only when no real hub answers /api/me,
// so the interface can be explored anywhere. Nothing here is real and nothing is kept.
import { transport, type HubServiceStatus, type HubServiceUpdateResult, type Shelf, type SpecDelta, type WrittenSpec } from './api'
import { installHours } from './demoHours'
import { installCode } from './demoCode'
import { installGoals } from './demoGoals'
import type * as T from '../../shared/types'
import { onScroll } from './store'
import { ASKED } from './firstrun'

// Ways to see the screens a new install shows: ?firstrun=1 is a hub with no model source yet (the first-run walk
// opens), ?installed=1 is a copy put there by the installer rather than a git checkout.
const FRESH = ASKED.has('firstrun'), INSTALLED = ASKED.has('installed')
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60000).toISOString()
const you: T.Actor = { kind: 'you', id: 'ash', name: 'Ash' }
const senior: T.Actor = { kind: 'agent', id: 'senior:miracle', name: "Miracle's Senior" }
let seq = 100

const scroll: T.ScrollEvent[] = []
function log(type: string, summary: string, extra: Partial<T.ScrollEvent> = {}, mins = 0) {
  const e: T.ScrollEvent = { id: ++seq, ts: iso(mins), type, actor: { kind: 'system', id: 'miracle' }, summary, ...extra }
  scroll.unshift(e)
  if (!mins) setTimeout(() => onScroll(e), 0)
  return e
}

const errand = (p: Partial<T.Errand> & { id: string; title: string }): T.Errand => ({
  project: 'miracle', worker: 'hermes', state: 'working', brief: `# ${p.title}\n\n**Outcome:** it works and the check proves it.`, checklist: [], budget: { minutes: 40, tokens: 400000 }, spent: { minutes: 0, tokens: 0 }, attempts: 1, createdAt: iso(90), updatedAt: iso(3), ...p,
})
const errands: T.Errand[] = [
  errand({ id: 'er_seal', title: 'Seals: write a receipt for every finished rung', node: '5.1', state: 'review_ready', branch: 'errand/er_seal', summary: 'Adds seal.json with the check output, a diff summary and a verdict. 6 files changed, tests pass.', spent: { minutes: 23, tokens: 212000 }, checklist: [{ text: 'Write seal.json after done_when', done: true }, { text: 'Summarise the diff with the small model', done: true }, { text: 'Show the seal on the errand page', done: true }],
    seal: { check: { command: 'npm test -- seal', exitCode: 0, output: '✔ writes a seal after the check (41ms)\n✔ a failing check seals as fail (12ms)\n✔ approve records who approved (9ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0' }, diffSummary: 'Every finished errand now leaves a receipt, so you can see what was checked before you approve it.\n\n- **The receipt** says whether the check passed and shows what it printed.\n- **A short summary** tells you what changed, in plain words.\n- **Your approval** is written on it, with the time.\n\n**Check:** open an errand whose check failed. Its receipt does not show on the page yet.', filesChanged: 6, verdict: 'pass', sealedAt: iso(12), shot: true,
      verifier: { verdict: 'doubt', reasons: ['When a check fails, the receipt is saved but you cannot see it anywhere. See `web/src/views/Errands.tsx`.', 'If the model is not running, the receipt has no summary at all.'], unmet: ['Show the receipt when the check failed, too'], model: 'qwen4-35b-a3b', checkedAt: iso(11), recommended: 'send_back',
        visual: { verdict: 'doubt', issues: ['On a phone, the title of the receipt is cut off.', 'The mark for a failed check is hard to see on the dark background.'], model: 'qwen4-35b-a3b-vision', checkedAt: iso(11) } } as any } }),
  errand({ id: 'er_fts', title: 'Scriptorium: index session transcripts', node: '6.3', worker: 'hermes', model: 'qwen4-35b', state: 'working', spent: { minutes: 11, tokens: 96000 }, checklist: [{ text: 'Find transcripts under ~/.claude and ~/.pi', done: true }, { text: 'Strip tool noise, keep the words', done: true }, { text: 'Index per turn with a citation back to the file', done: false }, { text: 'Test with a real transcript', done: false }],
    ports: { first: 17510, last: 17519 }, progress: { done: ['Found 212 transcripts under ~/.claude and ~/.pi', 'Stripped tool calls and thinking, kept what was said'], doing: 'Indexing each turn with a citation back to its file and line', next: ['Run the indexer over one real transcript and search it', 'Write the test'], percent: 55, at: iso(2) } }),
  errand({ id: 'er_tunnel', title: 'Epiphany: share an artifact through a 24h tunnel', node: '7.4', worker: 'agy', model: 'gemini-4-neon', state: 'blocked', summary: 'Waiting on you: it wants to install cloudflared.', spent: { minutes: 6, tokens: 51000 } }),
  errand({ id: 'er_vigil', title: 'Vigil: write the morning brief', node: '5.4', state: 'queued', spent: { minutes: 0, tokens: 0 } }),
  errand({ id: 'er_sigil', title: 'Sigil: agent tokens and the audit trail', node: '1.2', state: 'done', summary: 'Merged.', spent: { minutes: 17, tokens: 140000 }, updatedAt: iso(600) }),
]
const messages: Record<string, T.ErrandMessage[]> = {
  er_seal: [
    { id: 1, errand: 'er_seal', ts: iso(40), role: 'scryer', kind: 'status', text: 'Worktree ready on errand/er_seal. Sent the brief to Hermes.' },
    { id: 2, errand: 'er_seal', ts: iso(38), role: 'worker', kind: 'text', text: 'Reading `server/ophanim/scryer.ts` to find where the check finishes.' },
    { id: 3, errand: 'er_seal', ts: iso(36), role: 'worker', kind: 'tool', text: 'read server/ophanim/scryer.ts' },
    { id: 4, errand: 'er_seal', ts: iso(31), role: 'worker', kind: 'tool', text: 'write server/ophanim/seal.ts (+88)' },
    { id: 5, errand: 'er_seal', ts: iso(30), role: 'worker', kind: 'permission', text: 'asked to run `npm test -- seal`' },
    { id: 6, errand: 'er_seal', ts: iso(30), role: 'scryer', kind: 'permission', text: 'allowed: inside the worktree, and the brief names this check.' },
    { id: 7, errand: 'er_seal', ts: iso(24), role: 'worker', kind: 'text', text: 'Should a failing check still write a seal? The brief does not say.' },
    { id: 8, errand: 'er_seal', ts: iso(24), role: 'scryer', kind: 'text', text: 'Yes. Spec **errands#S-6** says every finished attempt leaves a receipt, pass or fail.' },
    { id: 9, errand: 'er_seal', ts: iso(14), role: 'worker', kind: 'text', text: 'Done. Three tests cover pass, fail and approval.' },
    { id: 10, errand: 'er_seal', ts: iso(12), role: 'scryer', kind: 'status', text: 'Check passed. Sealed. Ready for your eye.' },
  ],
  er_tunnel: [
    { id: 11, errand: 'er_tunnel', ts: iso(9), role: 'worker', kind: 'permission', text: 'asked to run `sudo apt install cloudflared`' },
    { id: 12, errand: 'er_tunnel', ts: iso(9), role: 'scryer', kind: 'text', text: 'This reaches outside the worktree and changes the machine, so I have asked Ash.' },
  ],
}
const DIFF = `diff --git a/server/ophanim/seal.ts b/server/ophanim/seal.ts
+++ b/server/ophanim/seal.ts
@@ -0,0 +1,12 @@
+// A Seal is the receipt a finished errand leaves behind.
+export function writeSeal(dir: string, seal: Seal) {
+  const file = join(dir, 'seal.json')
+  writeFileSync(file, JSON.stringify(seal, null, 2))
+  return file
+}
diff --git a/server/ophanim/scryer.ts b/server/ophanim/scryer.ts
--- a/server/ophanim/scryer.ts
+++ b/server/ophanim/scryer.ts
@@ -141,7 +141,9 @@ async function finish(e: Errand) {
   const check = await runCheck(e)
-  setState(e, check.exitCode === 0 ? 'done' : 'failed')
+  const seal = await sealFor(e, check)
+  writeSeal(errandDir(e), seal)
+  setState(e, check.exitCode === 0 ? 'review_ready' : 'working')
 }`

const petitions: T.Petition[] = [
  { id: 'pt_1', project: 'miracle', errand: 'er_tunnel', from: { kind: 'agent', id: 'scryer:er_tunnel', name: 'the Scryer of the tunnel errand' }, question: 'Install cloudflared on hubpc so artifacts can be shared for 24 hours?', context: 'The worker wants to run `sudo apt install cloudflared`. It is a system package from Cloudflare\'s apt repo, and it would be the first thing on hubpc that can open a way out of the tailnet.\n\nThe alternative is `tailscale funnel`, which is already installed and needs nothing new.', options: [{ label: 'Use tailscale funnel instead', consequence: 'Nothing new installed. Links live under your tailnet name.' }, { label: 'Install cloudflared', consequence: 'Nicer links. A new daemon with a way out.' }, { label: 'Neither; stop the errand' }], recommended: 0, undoable: false, state: 'open', createdAt: iso(9) },
  { id: 'pt_2', project: 'miracle', from: senior, question: 'Split rung 6.3 in two? Transcripts turned out bigger than one errand.', context: 'Indexing Claude Code and pi transcripts are separate formats. I would make **6.3.1** for Claude Code and **6.3.2** for pi, each with its own check.', options: [{ label: 'Split it', consequence: 'Two small errands, run one after the other.' }, { label: 'Keep it whole', consequence: 'One longer errand; more likely to need a cloud worker.' }], recommended: 0, undoable: true, state: 'open', createdAt: iso(26) },
  { id: 'pt_3', project: 'talent', from: { kind: 'agent', id: 'voice', name: 'the Voice' }, question: 'Your note “picker should remember the last model per mode” reads like a Talent feature. Hand it to Talent\'s Senior?', options: [{ label: 'Yes, hand it over' }, { label: 'Leave it as a note' }], recommended: 0, undoable: true, state: 'open', createdAt: iso(55) },
]

const towers: T.Watchtower[] = [
  { id: 'cpu', label: 'CPU', group: 'host', status: 'ok', value: '14%' }, { id: 'mem', label: 'Memory', group: 'host', status: 'ok', value: '21 / 64 GB' }, { id: 'gpu', label: 'RTX 4090', group: 'host', status: 'ok', value: '18.2 / 24 GB', detail: '61°C' }, { id: 'disk', label: 'Disk', group: 'host', status: 'warn', value: '88% full' },
  { id: 'llama', label: 'llama.cpp', group: 'models', status: 'ok', value: ':8091' }, { id: 'm1', label: 'qwen4-35b', group: 'models', status: 'ok', value: 'loaded' }, { id: 'm2', label: 'whisper.cpp', group: 'models', status: 'unknown', value: 'idle' },
  { id: 'ts', label: 'Tailscale', group: 'tunnels', status: 'ok', value: 'online' }, { id: 'share', label: 'Shared links', group: 'tunnels', status: 'ok', value: 'none open' },
  { id: 'talent', label: 'Talent', group: 'plugins', status: 'ok', value: ':7420', plugin: 'talent' }, { id: 'lantern', label: 'Lantern', group: 'plugins', status: 'down', value: 'no answer', plugin: 'lantern', detail: 'last seen 14m ago' },
]
const plugins: T.PluginInfo[] = [
  ...['Sigil|Who is asking: Tailscale identity and agent tokens', 'Scroll|The one event log: bus, audit trail and replay', 'Host|Every plugin is an MCP server', 'Ophanim|Runs errands, schedules and the Vigil', 'Choir|Models: any OpenAI-compatible source, local first', 'Ark|Secrets, per plugin, never in a repo'].map((s): T.PluginInfo => { const [n, d] = s.split('|'); return { id: n.toLowerCase(), name: n, description: d, kind: 'core', tier: 1, enabled: true, status: 'ok', tools: [] } }),
  { id: 'orison', name: 'Orison', description: 'Notes: capture, autosave, Send to the Voice', kind: 'bundled', tier: 3, enabled: true, status: 'ok', tools: ['orison.create', 'orison.append', 'orison.search'], rail: { label: 'Orison', glyph: 'orison' } },
  { id: 'ladder', name: 'Ladder', description: 'Projects: specs, plans, errands', kind: 'bundled', tier: 3, enabled: true, status: 'ok', tools: ['plan.ready', 'plan.read', 'plan.create', 'plan.update', 'plan.claim'], rail: { label: 'Ladder', glyph: 'ladder' } },
  { id: 'scriptorium', name: 'Scriptorium + Lector', description: 'The library and its librarian', kind: 'bundled', tier: 3, enabled: true, status: 'ok', tools: ['lector.search', 'lector.outline', 'lector.read', 'lector.whereis'], rail: { label: 'Library', glyph: 'library' } },
  { id: 'epiphany', name: 'Epiphany', description: 'Artifacts on your own machine', kind: 'bundled', tier: 3, enabled: true, status: 'ok', tools: ['artifact.create', 'artifact.update', 'artifact.list'], rail: { label: 'Epiphany', glyph: 'epiphany' } },
  { id: 'talent', name: 'Talent', description: 'The local model harness: status, start and stop llama.cpp, pick a model, Deep research', kind: 'private', tier: 3, enabled: true, status: 'ok', tools: ['talent.status', 'talent.models', 'talent.load_model', 'talent.stop'], rail: { label: 'Talent', glyph: 'flame' } },
  { id: 'lantern', name: 'Lantern', description: 'Cloudflare, the container, accounts and bugs', kind: 'private', tier: 1, enabled: true, status: 'down', tools: [], error: 'The watch url has not answered for 14 minutes.' },
]
const toolList: T.ToolInfo[] = [
  { name: 'orison.create', description: 'Create a note', plugin: 'orison', inputSchema: { type: 'object', properties: { body: { type: 'string', description: 'What to write' } } }, palette: { title: 'New note with text', group: 'Orison' } },
  { name: 'talent.status', description: 'What Talent is running', plugin: 'talent', inputSchema: { type: 'object', properties: {} }, palette: { title: 'Talent: status', group: 'Talent' } },
  { name: 'talent.load_model', description: 'Load a model into llama.cpp', plugin: 'talent', inputSchema: { type: 'object', properties: { model: { type: 'string', description: 'model id' } }, required: ['model'] }, palette: { title: 'Talent: load a model', group: 'Talent' }, gated: true },
  { name: 'vigil.run', description: 'Write the morning brief now', plugin: 'ophanim', inputSchema: { type: 'object', properties: {} }, palette: { title: 'Run the Vigil now', group: 'Ophanim' } },
]

const node = (id: string, title: string, status: T.NodeStatus = 'todo', x: Partial<T.PlanNode> = {}): T.PlanNode => ({
  id, parent: id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : undefined, title, status, lane: 'agent', outcome: x.outcome ?? `${title} works end to end.`, specs: [], body: '', done_when: id.split('.').length > 1 ? `npm test -- ${title.split(/[ :]/)[0].toLowerCase()}` : undefined, ...x,
})
const plan: T.PlanNode[] = [
  node('1', 'The thin core', 'working'), node('1.1', 'Scroll: one append-only log', 'done', { specs: ['scroll#S-1', 'scroll#S-2', 'scroll#S-3'] }), node('1.2', 'Sigil: identity and agent tokens', 'done', { errand: 'er_sigil', specs: ['scroll#S-4'] }), node('1.3', 'Ark: secrets per plugin', 'done'), node('1.4', 'Tool registry: MCP, palette and coordinators', 'done'), node('1.5', 'Host: plugins as MCP servers', 'working'),
  node('2', 'Shewstone: the interface', 'working'), node('2.1', 'The Altar', 'done', { specs: ['altar#S-1', 'altar#S-2'] }), node('2.2', 'Invocation palette', 'done'), node('2.3', 'Phone layout', 'ready'), node('2.4', 'Trumpet: push for petitions only', 'todo', { specs: ['altar#S-4'] }),
  node('3', 'Orison: thought to action', 'working'), node('3.1', 'Capture and autosave', 'done'), node('3.2', 'Send to the Voice', 'working'), node('3.3', 'iOS Shortcut and Share Sheet', 'todo', { lane: 'you', done_when: undefined }), node('3.4', 'Voice memos through whisper.cpp', 'todo'),
  node('4', 'Ladder: the plan tree', 'working'), node('4.1', 'The .project protocol', 'done'), node('4.2', 'Spec coverage map', 'done'), node('4.3', 'Planning interview', 'ready'), node('4.4', 'Spec deltas and archive', 'todo', { lane: 'research' }),
  node('5', 'Errands, Scryers and the Vigil', 'working'), node('5.1', 'Seals: a receipt for every rung', 'review_ready', { errand: 'er_seal', specs: ['errands#S-5', 'errands#S-6'], outcome: 'Every finished errand leaves seal.json with the check output, a diff summary and a verdict.', done_when: 'npm test -- seal' }), node('5.2', 'Sandbox per errand', 'ready', { size: 'l' }), node('5.3', 'Hire a cloud worker after two local failures', 'todo', { specs: ['errands#S-3'] }), node('5.4', 'Vigil: the morning brief', 'todo', { errand: 'er_vigil' }),
  node('6', 'Scriptorium and the Lector', 'working'), node('6.1', 'Full-text index', 'done'), node('6.2', 'The Lector answers with citations', 'done'), node('6.3', 'Index session transcripts', 'working', { errand: 'er_fts' }), node('6.4', 'Flag docs older than what they describe', 'todo'),
  node('7', 'Epiphany: artifacts', 'blocked'), node('7.1', 'Artifact folders and versions', 'done'), node('7.2', 'The window.hub bridge', 'done'), node('7.3', 'Public writes wait for approval', 'done', { specs: ['altar#S-3'] }), node('7.4', 'Share through a 24h tunnel', 'blocked', { errand: 'er_tunnel' }),
]
const must = (id: string, text: string, k: 0 | 1 | 2 | 3, by: string[] = []): T.SpecMust => ({ id, text, claimedBy: by, delivered: k >= 2, verified: k >= 3 })
const deltas: SpecDelta[] = [
  { id: 'd2', project: 'miracle', spec: 'errands', state: 'proposed', by: 'Senior of Miracle', at: iso(34), why: 'The budget rule is too blunt for local workers, which cost nothing, and S-3 says the same thing twice now that workers are chosen per rung.', summary: '', file: '.project/specs/deltas/2026-12-16-budgets.md', ops: [{ op: 'CHANGE', id: 'S-7', text: 'A cloud budget overrun must stop the worker and ask; a local one must only warn.' }, { op: 'ADD', text: 'An errand must report what it is doing at least every ten minutes.' }, { op: 'REMOVE', id: 'S-3', reason: 'covered by the per-rung worker setting' }] },
  { id: 'd1', project: 'miracle', spec: 'errands', state: 'applied', by: 'Ash', at: iso(2900), appliedAt: iso(2890), why: 'Approval was implied; say it.', direct: true, summary: '', file: '', ops: [{ op: 'CHANGE', id: 'S-5', text: 'A rung must not be done until you approve it.' }] },
]
const folded: T.PlanNode[] = []
const specs: T.Spec[] = [
  { id: 'scroll', title: 'Scroll', body: '', musts: [must('S-1', 'Every state change must append exactly one event.', 3, ['1.1']), must('S-2', 'An event must never be edited or deleted.', 3, ['1.1']), must('S-3', 'A subscriber that throws must not stop the writer.', 3, ['1.1']), must('S-4', 'Every event must name its actor and trust.', 2, ['1.2']), must('S-5', 'A restart must lose no event.', 0)] },
  { id: 'altar', title: 'Altar', body: '', musts: [must('S-1', 'Open petitions must come before everything else.', 3, ['2.1']), must('S-2', 'Only you may answer a petition.', 3, ['2.1']), must('S-3', 'A public submission must wait for your approval before it reaches an agent with tools.', 2, ['7.3']), must('S-4', 'The Trumpet must sound for petitions and nothing else.', 1, ['2.4'])] },
  { id: 'errands', title: 'Errands', body: '', musts: [must('S-1', 'A Senior must have no hands.', 3), must('S-2', 'An errand must resume after a restart.', 2), must('S-3', 'The default worker must be local.', 1, ['5.3']), must('S-4', 'The undoable must become a petition.', 3), must('S-5', 'A rung must not be done until you approve it.', 1, ['5.1']), must('S-6', 'Every finished attempt must leave a seal.', 1, ['5.1']), must('S-7', 'A budget overrun must stop the worker and ask.', 0)] },
]
const leaves = plan.filter((n) => !plan.some((c) => c.parent === n.id))
const projects: T.Project[] = [
  { id: 'miracle', name: 'Miracle', path: '/home/ash/workspace/miracle', status: 'building', goals: ['One hub for notes, projects, agents and artifacts, built by itself.'], dispensation: 'act_then_tell', plugins: [], stats: { leaves: leaves.length, done: leaves.filter((l) => l.status === 'done').length, working: 2, blocked: 1, review: 1 }, updatedAt: iso(3) },
  { id: 'talent', name: 'Talent', path: '/home/ash/talent', status: 'active', goals: ['Get the most out of local models.'], dispensation: 'ask_first', plugins: ['talent'], stats: { leaves: 22, done: 15, working: 0, blocked: 0, review: 0 }, updatedAt: iso(400) },
  { id: 'lantern', name: 'Lantern', path: '/home/ash/lantern', status: 'live', goals: ['Keep the site up and the bug list short.'], dispensation: 'ask_first', plugins: ['lantern'], stats: { leaves: 9, done: 7, working: 0, blocked: 0, review: 0 }, updatedAt: iso(2000) },
]
const briefs: Record<string, string> = {}
let demoGoals: ReturnType<typeof installGoals>
const detail = (p: T.Project): T.ProjectDetail => ({
  ...p, plan: p.id === 'miracle' ? plan : [], specs: p.id === 'miracle' ? specs : [], scratch: '',
  brief: briefs[p.id] ?? `# ${p.name}\n\n${p.goals[0]}\n\n## Constraints\n- Thin core, everything a plugin.\n- Local first, cloud hired.\n- Only you approve the undoable.\n- Reachable only over your tailnet.\n\n## Not goals\n- Multi-user anything.\n- A cloud service.`,
  ledger: p.id === 'miracle' ? [{ ts: iso(4000), node: '1.1', text: 'Scroll appends and replays; subscribers cannot break the writer.' }, { ts: iso(2900), node: '4.1', text: 'The .project protocol round-trips unknown frontmatter.' }, { ts: iso(600), node: '1.2', text: 'Agent tokens feed the audit trail under their own names.' }] : [],
  decisions: p.id === 'miracle' ? [{ ts: iso(3000), question: 'Which language is the hub written in?', answer: 'TypeScript on Node, the same as Talent.' }, { ts: iso(1500), question: 'How strong is the sandbox per errand?', answer: 'Worktree and a scrubbed environment now; bubblewrap next.' }] : [],
  remembrance: p.id === 'miracle' ? [{ subject: 'hubpc', body: 'llama.cpp answers on **:8091**, Talent on **:7420**. One GPU: local work is serial.' }, { subject: 'ash', body: 'Decides inside an artifact rather than in chat. Wants push for petitions only.' }] : [],
})

const KIND_CAT: Record<T.NoteKind, string> = { thought: 'thought', note: 'reference', topic: 'research', work: 'task' }
const inlineTags = (body: string) => [...body.replace(/```[\s\S]*?```|`[^`]*`/g, '').matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}_-]*)/gu)].map((m) => m[1].toLowerCase())
const mkNote = (id: string, kind: T.NoteKind, body: string, mins: number, extra: Partial<T.Note> & { own?: string[] } = {}): T.Note => {
  const { own = [], ...rest } = extra
  return { id, kind, title: body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80), category: KIND_CAT[kind], frontmatter: own.length ? { tags: own } : {}, body, createdAt: iso(mins * 3 + 200), updatedAt: iso(mins), tags: [...new Set([...own, ...inlineTags(body)])], pinned: false, archived: false, ...rest }
}
const notes: T.Note[] = [
  mkNote('inbox/2026-12-16-week', 'note', '# This week\n\n- [x] Review the seal errand\n- [ ] Decide on the tunnel\n- [ ] Call the HVAC people\n- [ ] Order wool for the ropes\n\nThe Vigil brief was actually useful this morning. See [[llama-server flags worth remembering]].\n\n[Recording 16 Dec, on the walk](/api/notes/files/rec-1216-walk.webm)', 20, { pinned: true, notebook: 'House', remindAt: new Date(Date.now() + 26 * 3600_000).toISOString() }),
  mkNote('inbox/2026-12-16-picker', 'work', 'Picker should remember the last model per mode\n\nWhen I switch from chat to deep research the picker forgets what I had loaded. Remember the last model for each mode, and show VRAM headroom beside each name. #talent', 55, { sentAt: iso(54), outcome: { kind: 'reply', label: 'The Voice asked on the Altar before handing it to Talent’s Senior.' } }),
  mkNote('inbox/2026-12-16-ropes', 'topic', 'Prayer ropes: where the knots come from\n\nHow the knot is tied, who is said to have invented it, and why a hundred knots. https://en.wikipedia.org/wiki/Prayer_rope', 140, { gather: { state: 'done', when: 'quiet', at: iso(400), artifact: 'gathered-ropes' }, outcome: { kind: 'artifact', id: 'gathered-ropes', label: 'Gathered into “Prayer ropes”' }, own: ['orthodox'] }),
  mkNote('inbox/2026-12-15-sigillum', 'topic', 'The Sigillum Dei Aemeth\n\nWhat Dee actually wrote about how the seal is constructed.', 300, { gather: { state: 'waiting', when: 'quiet', at: iso(280) } }),
  mkNote('inbox/2026-12-15-chart', 'work', 'Lantern: the weekly chart draws upside down\n\nSaw it on the tablet this morning. The weekly chart is flipped compared to the desktop. Probably the axis sign in the tablet layout. #lantern', 900),
  mkNote('reference/llama-flags', 'note', '# llama-server flags worth remembering\n\n`--models-dir` with `--models-max 2` serves a small and a large model together.\n\n`cache_prompt` reuses a stable prefix, so coordinator wakes are cheap. #llama', 3000, { notebook: 'Machines' }),
  mkNote('inbox/2026-12-14-book', 'thought', 'Barlowe’s Inferno, the plate with the ridge of towers\n\nThe way the architecture is grown rather than built. Use that for the plan tree: rungs like vertebrae.', 2600),
  mkNote('inbox/2026-12-13-rain', 'thought', 'Rain on the skylight sounds like a queue draining', 4100),
  mkNote('inbox/2026-11-02-receipt', 'note', 'GPU receipt and warranty\n\nBought 2 November. Three years. Serial on the box in the hall closet.', 60000, { archived: true, notebook: 'House' }),
]
const noteTrash: (T.Note & { deletedAt: string })[] = [{ ...mkNote('inbox/2026-12-10-old', 'thought', 'Maybe the rail should be on the right', 8000), deletedAt: iso(7000) }]
const noteHistory: Record<string, { ts: string; body: string }[]> = { 'inbox/2026-12-16-week': [{ ts: iso(200), body: '# This week\n\n- [ ] Review the seal errand\n- [ ] Decide on the tunnel' }, { ts: iso(1500), body: '# This week\n\n- [ ] Review the seal errand' }] }

const convs: Record<string, T.ConvMessage[]> = {
  voice: [
    { id: 1, conv: 'voice', ts: iso(56), role: 'you', text: 'the picker thing I just wrote down, is that talent or miracle' },
    { id: 2, conv: 'voice', ts: iso(55), role: 'coordinator', text: 'It reads like **Talent**: the picker lives in its system panel. I have asked you on the Altar before handing it to Talent\'s Senior, because that project is set to ask first.', acts: [{ kind: 'petition', id: 'pt_3', label: 'asked on the Altar' }, { kind: 'note', id: 'inbox/2026-12-16-picker', label: 'your note' }] },
  ],
  'senior:miracle': [
    { id: 3, conv: 'senior:miracle', ts: iso(42), role: 'you', text: 'start the seal work, local is fine' },
    { id: 4, conv: 'senior:miracle', ts: iso(41), role: 'coordinator', text: 'Started on **Hermes** with the local model. The check is `npm test -- seal`. I will tell you when it is sealed.', acts: [{ kind: 'errand', id: 'er_seal', label: 'Seals: a receipt for every rung' }] },
    { id: 5, conv: 'senior:miracle', ts: iso(12), role: 'coordinator', text: 'The seal errand passed its check on the first attempt: 6 files, 23 minutes, no cloud. It is waiting for your eye.\n\nSeparately, rung **6.3** is larger than one errand. I have asked whether to split it.', acts: [{ kind: 'errand', id: 'er_seal', label: 'review it' }, { kind: 'petition', id: 'pt_2', label: 'split 6.3?' }] },
  ],
  'senior:talent': [], 'senior:lantern': [],
}

const docs: (T.LibDoc & { body: string })[] = [
  { id: 'miracle:brief', source: 'project', scope: 'miracle', path: '.project/BRIEF.md', title: 'Miracle: brief', updatedAt: iso(3000), body: detail(projects[0]).brief },
  { id: 'llama:server', source: 'component', scope: 'llama.cpp', path: 'docs/server.md', title: 'llama-server reference', version: 'b6123', updatedAt: iso(9000), stale: true, body: '# llama-server\n\n## Router mode\n`--models-dir` serves several models; `--models-max` caps how many stay loaded.\n\n## Prompt cache\n`cache_prompt: true` reuses the longest common prefix of the previous request.\n\n## Slots\n`-np` sets the number of parallel slots.' },
  { id: 'cfg:miracle.service', source: 'config', scope: 'systemd', path: '~/.config/systemd/user/miracle.service', title: 'miracle.service', updatedAt: iso(500), body: '# miracle.service\n\n```\n[Service]\nWorkingDirectory=%h/workspace/miracle\nExecStart=/usr/bin/npm start\nEnvironment=MIRACLE_DEV=0\nRestart=on-failure\n```' },
  { id: 'tx:claude-1214', source: 'transcript', scope: 'miracle', path: '~/.claude/projects/miracle/1214.jsonl', title: 'Session, 14 December: why one file per plan node', updatedAt: iso(2800), body: '# Why one file per plan node\n\nAgents in parallel worktrees edit different nodes. With one `plan.yaml` every pair of errands conflicts on merge; with one file per node none do.' },
]
const artHtml = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title><style>body{margin:0;background:#0d0b0c;color:#efe6d2;font:17px/1.6 Georgia,serif;padding:48px 56px}h1{font-weight:500;letter-spacing:.06em;border-bottom:1px solid #b3261e;padding-bottom:.3em}b{color:#e4482f}.bar{height:14px;background:#efe6d2;margin:6px 0}</style></head><body><h1>${title}</h1>${body}</body></html>`
const gatheredHtml = (title: string) => `<!doctype html><html><head><title>${title}</title><style>html{background:#0b0a0a;color:#efe6d2;font:18px/1.65 Spectral,Georgia,serif}body{margin:0;padding:0 20px 80px}main{max-width:720px;margin:0 auto}header{padding:56px 0 28px;border-bottom:1px solid #2c2625}.e{font:500 12px ui-monospace,monospace;letter-spacing:.22em;text-transform:uppercase;color:#b3261e}h1{font:500 44px/1.1 'Cormorant Unicase',Georgia,serif;letter-spacing:.03em;margin:14px 0 0}h2{font:500 1.5rem 'Cormorant Unicase',Georgia,serif;margin:38px 0 12px}.l{font-size:1.2rem;margin:30px 0}.l::first-letter{font:500 3.1em/.82 'Cormorant Unicase',Georgia,serif;float:left;padding:.06em .1em 0 0;color:#b3261e}sup{color:#e4482f;font:500 .62em ui-monospace,monospace}.b{margin-top:40px;padding:22px 24px;border:1px solid #2c2625;background:#131011}</style></head><body><main><header><p class="e">Gathered · a picture, not a real gathering</p><h1>${title}</h1></header><p class="l">This is what a gathered page looks like: a lede that says the most interesting thing first, a few questions answered from numbered sources, and what to pull on next.<sup>1</sup></p><div class="b"><b>What you might not expect</b><p>In the real hub these lines come from your library, Wikipedia and the links in the note.<sup>2</sup></p></div><h2>Where does it come from?</h2><p>Each section answers one question a curious person would ask, and every claim carries the number of the source it rests on.<sup>1 3</sup></p><h2>Where this came from</h2><p>1 · Wikipedia &nbsp; 2 · your library &nbsp; 3 · a link from the note</p></main></body></html>`
const artifacts: (T.Artifact & { html: string; onSubmit?: unknown })[] = [
  { id: 'gathered-ropes', title: 'Prayer ropes', scope: 'global', capabilities: [], versions: 1, updatedAt: iso(400), inbox: 0, html: gatheredHtml('Prayer ropes') },
  { id: 'vigil-1216', title: 'Morning brief, 16 December', scope: 'global', capabilities: ['store'], versions: 1, updatedAt: iso(420), inbox: 0, check: { ok: true, problems: [], at: iso(419) }, html: artHtml('Morning brief', '<p>Overnight the Vigil re-indexed <b>214</b> documents, drafted updates for <b>2</b> stale docs, and pre-sorted <b>3</b> notes.</p><p>One errand finished and waits for your eye. Nothing failed.</p>') },
  { id: 'cost-week', title: 'What the week cost', scope: 'miracle', capabilities: ['live'], versions: 4, updatedAt: iso(1400), inbox: 0, check: { ok: false, problems: ['A script threw while the page loaded: TypeError: totals.cloud is undefined (line 41).', 'The page is wider than the window: 1,920 px in a 1,280 px view.'], at: iso(1399) }, html: artHtml('What the week cost', '<p>Local: <b>41 errands</b>, electricity only.</p><div class="bar" style="width:88%"></div><p>Cloud: <b>3 errands</b>, $1.92.</p><div class="bar" style="width:12%;background:#b3261e"></div>') },
  { id: 'plan-review', title: 'Review the plan for Epiphany', scope: 'miracle', onSubmit: { do: 'senior', project: 'miracle' }, capabilities: ['submit'], versions: 2, updatedAt: iso(2900), inbox: 1, html: artHtml('Review the plan', '<p>Four rungs. Reorder or strike any, then submit.</p><ol><li>Artifact folders and versions</li><li>The window.hub bridge</li><li>Public writes wait for approval</li><li>Share through a 24h tunnel</li></ol>') },
]
// The pretend hub's models: one Ollama on this machine and one cloud source, as a fresh install might have them.
const demoSources: (T.ModelSourceState & { list: [string, string][] })[] = [
  { id: 'ollama', kind: 'openai', label: 'Ollama', url: 'http://127.0.0.1:11434', where: 'local', model: 'qwen3:14b', key: false, reachable: true, models: 3, list: [['qwen3:14b', 'Qwen3 14B'], ['gemma3:4b', 'Gemma 3 4B'], ['llama3.2:3b', 'Llama 3.2 3B']] },
  { id: 'openrouter', kind: 'openai', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', where: 'cloud', model: 'deepseek/deepseek-chat', key: true, reachable: true, models: 3, list: [['deepseek/deepseek-chat', 'DeepSeek V3'], ['anthropic/claude-sonnet-5', 'Claude Sonnet 5'], ['google/gemini-3-flash', 'Gemini 3 Flash']] },
]
const demoPrices: Record<string, { input: number; output: number }> = { 'deepseek/deepseek-chat': { input: 0.27, output: 1.1 }, 'anthropic/claude-sonnet-5': { input: 3, output: 15 }, 'google/gemini-3-flash': { input: 0.3, output: 2.5 } }
const choir: T.ChoirState = { provider: 'ollama', reachable: true, localReachable: true, models: [], sources: [], queue: { you: 0, errands: 1, vigil: 0 }, current: { lane: 'errands', label: 'pi · index session transcripts', startedAt: iso(1) }, today: { calls: 312, tokensIn: 1840000, tokensOut: 212000, cloudUsd: 0.64 } }
/** Works the state out again from the sources, as the hub does after any change. */
const choirNow = (): T.ChoirState => {
  const first = demoSources[0], ser = demoSources.find((x) => x.kind === 'seraph')
  choir.provider = !first ? 'none' : first.kind === 'seraph' ? 'seraph' : first.id
  choir.reachable = demoSources.some((x) => x.reachable)
  choir.localReachable = demoSources.some((x) => x.reachable && x.where === 'local')
  choir.sources = demoSources.map(({ list, ...x }) => ({ ...x, models: x.reachable ? list.length : 0 }))
  choir.models = demoSources.flatMap((x, i) => !x.reachable ? [] : x.kind === 'seraph'
    ? [{ id: i ? `${x.id}:local` : 'local', role: 'small' as const, loaded: true, label: 'Local engine', lane: 'local', enabled: true, source: x.id }]
    : x.list.map(([id, label]) => ({ id: i ? `${x.id}:${id}` : id, role: (x.where === 'cloud' ? 'large' : id === x.model ? 'small' : 'other') as 'small' | 'large' | 'other', loaded: true, label, enabled: true, source: x.id, ...(demoPrices[id] ? { price: demoPrices[id] } : {}) })))
  if (ser) { choir.seraph = { url: ser.url, token: ser.key, version: '0.1.0', phase: 'ready', tokPerSec: 87 }; choir.localStatus = { engine: 'qwen4-35b-a3b', profile: 'qwen4ista-iq3s-128k' } }
  else { delete choir.seraph; delete choir.localStatus }
  return choir
}
if (FRESH) demoSources.length = 0
choirNow()

;[['errand.sealed', 'The seal errand passed its check and waits for your eye.', { errand: 'er_seal', project: 'miracle' }, 12], ['petition.opened', 'A Scryer asks whether to install cloudflared.', { errand: 'er_tunnel', project: 'miracle' }, 9], ['errand.state', 'Index session transcripts began on pi.', { errand: 'er_fts', project: 'miracle' }, 11], ['petition.opened', 'Miracle\'s Senior asks whether to split rung 6.3.', { project: 'miracle' }, 26], ['note.sent', 'You sent “Picker should remember the last model per mode”.', { actor: you, data: { note: 'inbox/2026-12-16-picker' } }, 54], ['plugin.down', 'Lantern stopped answering.', {}, 14], ['ledger.appended', 'Rung 1.2 is done: agent tokens feed the audit trail.', { project: 'miracle' }, 600], ['artifact.created', 'The Vigil wrote the morning brief.', {}, 420]]
  .sort((a, b) => (b[3] as number) - (a[3] as number)).forEach(([t, s, x, m]) => log(t as string, s as string, x as any, m as number))

const HANDOFF = `# Handoff: seals for finished rungs

## What was asked

- **[done]** Write a receipt after the check
  - Each errand now has one saved beside it. \`server/ophanim/seal.ts\`
- **[done]** Sum up what changed
  - The receipt opens with a short summary.
- **[partly]** Show the receipt on the errand page
  - It shows when the check passed. When it failed, nothing shows yet.

## Changed, though nobody asked

- Renamed \`writeReceipt\` to \`writeSeal\` in two callers.

## Still open

- When an errand has no check at all, should its receipt say it passed, or say nobody checked?
`
const OUTPUT = `\x1b[2m$ hermes acp\x1b[0m\n\x1b[36m●\x1b[0m Reading server/ophanim/scryer.ts\n\x1b[36m●\x1b[0m Writing server/ophanim/seal.ts\n\x1b[2m$ npm test -- seal\x1b[0m\n\x1b[32m✔\x1b[0m writes a seal after the check (41ms)\n\x1b[32m✔\x1b[0m a failing check seals as fail (12ms)\n\x1b[31m✖\x1b[0m approve records who approved (9ms)\n  AssertionError: expected 'ash', got undefined\n\x1b[36m●\x1b[0m Fixing server/ophanim/index.ts\n\x1b[32m✔\x1b[0m approve records who approved (9ms)\n\x1b[1mtests 3, pass 3, fail 0\x1b[0m\n`
const REPLAY = (e: T.Errand) => [
  { at: iso(90), kind: 'scroll', actor: 'hub', summary: `${e.title} was begun.` },
  { at: iso(88), kind: 'message', actor: 'scryer', summary: 'Handed the brief to the worker.' },
  { at: iso(80), kind: 'step', actor: e.worker, summary: 'Read scryer.ts and the seal types.' },
  { at: iso(71), kind: 'progress', actor: e.worker, summary: 'Writing seal.ts', detail: 'done: read the contract\nnext: wire it into the Scryer, tests' },
  { at: iso(58), kind: 'commit', actor: e.worker, summary: '4c1e9a2 Write seal.json after the check' },
  { at: iso(44), kind: 'check', actor: 'scryer', summary: 'npm test -- seal failed with exit 1', detail: '✖ approve records who approved\n  AssertionError: expected \'ash\', got undefined', why: 'first_failing_check' },
  { at: iso(43), kind: 'step', actor: e.worker, summary: 'Looking at why the approver is missing.', why: 'stall_without_commit' },
  { at: iso(29), kind: 'scroll', actor: 'hub', summary: 'It asked whether an unverified seal may be approved.', why: 'petition_raised' },
  { at: iso(24), kind: 'commit', actor: e.worker, summary: 'b07f331 Summarise the diff with the small model' },
  { at: iso(13), kind: 'check', actor: 'scryer', summary: 'npm test -- seal passed' },
  { at: iso(12), kind: 'scroll', actor: 'hub', summary: 'Sealed, and ready for your eye.' },
]

// ── routing ─────────────────────────────────────────────────────────────────
type H = (m: RegExpMatchArray, body: any, url: URL) => unknown
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const routes: [string, RegExp, H][] = []
const on = (method: string, pattern: string, h: H) => routes.push([method, new RegExp('^' + pattern.replace(/:(\w+)\+/g, '(?<$1>.+)').replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), h])
const find = <X extends { id: string }>(list: X[], id: string) => { const x = list.find((i) => i.id === decodeURIComponent(id)); if (!x) throw Object.assign(new Error('Not found'), { status: 404 }); return x }
const summary = ({ body, frontmatter: _f, ...n }: T.Note): T.NoteSummary => ({ ...n, excerpt: body.split('\n').slice(1).join(' ').replace(/[#*`\[\]-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) })

installHours(on, (type, summary) => log(type, summary, { actor: you }))
on('GET', '/api/auth/state', () => ({ setup: false, look: 'plain', me: { actor: { ...you, role: 'owner' }, host: 'hubpc', version: '0.1.0', dev: true } }) satisfies T.AuthState)
on('GET', '/api/users', () => [{ id: 'u1', username: 'ash', name: 'Ash', role: 'owner', disabled: false, trustTailnet: false, createdAt: iso(9000), lastSeen: iso(1) }] satisfies T.UserInfo[])
on('GET', '/api/me', () => ({ actor: you, host: 'hubpc', version: '0.1.0', dev: true }) satisfies T.Me)
on('GET', '/api/scroll', (_m, _b, u) => scroll.slice(0, Number(u.searchParams.get('limit') ?? 100)))
on('GET', '/api/tools', () => toolList)
on('POST', '/api/tools/:name/call', (m) => { log('tool.called', m.groups!.name, { actor: you }); return { result: 'ok' } })
on('GET', '/api/watchtowers', () => towers)
on('GET', '/api/choir', () => choirNow())
on('GET', '/api/altar', () => ({ petitions: petitions.filter((p) => p.state === 'open'), reviews: errands.filter((e) => e.state === 'review_ready'), digest: { since: iso(700), lines: scroll.filter((e) => !e.type.startsWith('tool.')).slice(0, 12) }, watchtowers: towers }) satisfies T.AltarView)
on('POST', '/api/altar/seen', () => ({ ok: true }))
on('POST', '/api/petitions/:id/dismiss', (m, b) => {
  const p = find(petitions, m.groups!.id); p.state = 'dismissed'; p.reply = b?.reply; p.answeredAt = iso(0)
  log('petition.dismissed', `You dismissed “${p.question}”${b?.reply ? `: ${b.reply}` : '.'}`, { actor: you, project: p.project, errand: p.errand })
  return p
})
on('POST', '/api/petitions/:id/answer', (m, b) => {
  const p = find(petitions, m.groups!.id); p.state = 'answered'; p.chosen = b.chosen; p.answeredAt = iso(0)
  log('petition.answered', `You chose “${p.options[b.chosen].label}”.`, { actor: you, project: p.project, errand: p.errand })
  if (p.errand) { const e = find(errands, p.errand); e.state = b.chosen === p.options.length - 1 && p.options.length > 2 ? 'stopped' : 'working'; e.summary = undefined; setTimeout(() => log('errand.state', `${e.title} carries on.`, { errand: e.id, project: e.project }), 900) }
  return p
})
on('GET', '/api/errands', (_m, _b, u) => errands.filter((e) => (!u.searchParams.get('project') || e.project === u.searchParams.get('project')) && !!e.removedAt === (u.searchParams.get('removed') === '1')))
on('GET', '/api/errands/:id', (m) => { const e = find(errands, m.groups!.id); return { ...e, messages: messages[e.id] ?? [], diff: e.seal ? DIFF : '', commits: e.id === 'er_seal' ? [{ sha: '4c1e9a27d0', subject: 'Write seal.json after the check', task: '5.1' }, { sha: 'b07f3312aa', subject: 'Summarise the diff with the small model', task: '5.1' }, { sha: '9d2e41c6f3', subject: 'Show the seal on the errand page', task: '5.1' }] : undefined } satisfies T.ErrandDetail })
on('GET', '/api/errands/:id/handoff', (m) => { if (m.groups!.id !== 'er_seal') throw Object.assign(new Error('No handoff yet.'), { status: 404 }); return new Response(HANDOFF, { status: 200, headers: { 'content-type': 'text/markdown' } }) })
on('GET', '/api/errands/:id/shot', (m) => {
  if (m.groups!.id === 'er_gpush') return new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 320"><rect width="560" height="320" fill="#1b1d2b"/><rect x="150" y="20" width="260" height="280" rx="30" fill="#0c0d14" stroke="#3a3f66"/><rect x="166" y="70" width="228" height="66" rx="14" fill="#eceefa"/><text x="180" y="94" fill="#14172a" font-family="sans-serif" font-weight="700" font-size="13">Miracle</text><text x="180" y="113" fill="#3a3e55" font-family="sans-serif" font-size="12">A question waits: install cloudflared?</text><text x="356" y="94" fill="#82869b" font-family="sans-serif" font-size="11">now</text><text x="280" y="52" fill="#eceefa" font-family="sans-serif" font-size="15" text-anchor="middle">9:41</text></svg>`, { status: 200, headers: { 'content-type': 'image/svg+xml' } })
  if (m.groups!.id !== 'er_seal') throw Object.assign(new Error('No shot.'), { status: 404 })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 320"><rect width="560" height="320" fill="#0d0b0c"/><rect x="24" y="24" width="512" height="272" fill="#151112" stroke="#3a3032"/><text x="46" y="66" fill="#efe6d2" font-family="Georgia,serif" font-size="20">Seal · Rung 5.1 Receipt</text><rect x="46" y="88" width="128" height="24" fill="none" stroke="#c9a24a"/><text x="56" y="105" fill="#c9a24a" font-family="monospace" font-size="12">CHECK PASSED</text><text x="46" y="145" fill="#c2b8a2" font-family="Georgia,serif" font-size="14">6 files changed · npm test -- seal → exit 0</text><rect x="46" y="168" width="468" height="96" fill="#070607" stroke="#241d1f"/><text x="60" y="196" fill="#8b8172" font-family="monospace" font-size="12">✔ writes a seal after the check (41ms)</text><text x="60" y="218" fill="#8b8172" font-family="monospace" font-size="12">✔ a failing check seals as fail (12ms)</text><text x="60" y="240" fill="#8b8172" font-family="monospace" font-size="12">✔ approve records who approved (9ms)</text></svg>`
  return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } })
})
on('GET', '/api/errands/:id/output', (m, _b, u) => { const from = Number(u.searchParams.get('from') ?? 0); const e = find(errands, m.groups!.id); const all = e.state === 'queued' ? '' : OUTPUT; return { text: all.slice(from), next: all.length } })
on('GET', '/api/errands/:id/replay', (m) => { const e = find(errands, m.groups!.id); const t = REPLAY(e); return { errand: e.id, project: e.project, title: e.title, state: e.state, stallMinutes: 10, timeline: t, why: t.flatMap((x, index) => (x.why ? [{ index, at: x.at, kind: x.why as any, summary: x.summary }] : [])) } })
on('POST', '/api/errands/:id/shell', () => { throw Object.assign(new Error('The picture has no machine behind it, so there is no shell to open here.'), { status: 409 }) })
on('GET', '/api/related', (_m, _b, u) => {
  const kind = u.searchParams.get('kind'); const id = u.searchParams.get('id') ?? ''
  const e = kind === 'errand' ? errands.find((x) => x.id === id) : undefined
  if (e) return { items: [
    ...(e.node ? [{ kind: 'rung', id: `${e.project}:${e.node}`, title: plan.find((n) => n.id === e.node)?.title ?? `Rung ${e.node}`, project: e.project, why: 'the step this errand serves', weight: 1, href: `/labors/${e.project}?rung=${e.node}` }] : []),
    ...errands.filter((x) => x.id !== e.id && x.project === e.project).slice(0, 1).map((x) => ({ kind: 'errand', id: x.id, title: x.title, project: x.project, why: 'touches the same file', weight: 0.7, href: '/errands/' + x.id })),
    ...notes.slice(0, 1).map((n) => ({ kind: 'note', id: n.id, title: n.title, why: 'similar words', weight: 0.4, href: '/orison/' + n.id })),
  ] }
  return { items: errands.slice(0, 2).map((x, i) => ({ kind: 'errand', id: x.id, title: x.title, project: x.project, why: i ? 'same project, close in time' : 'sent from here', weight: i ? 0.3 : 0.9, href: '/errands/' + x.id })) }
})
on('POST', '/api/errands', (_m, b) => {
  const e = errand({ id: 'er_' + (++seq), title: b.title, brief: b.brief, project: b.project, node: b.node, worker: b.worker ?? 'hermes', state: 'working', createdAt: iso(0), updatedAt: iso(0) })
  errands.unshift(e); const n = plan.find((x) => x.id === b.node); if (n) { n.status = 'working'; n.errand = e.id }
  messages[e.id] = [{ id: ++seq, errand: e.id, ts: iso(0), role: 'scryer', kind: 'status', text: `Worktree ready on errand/${e.id}. Sent the brief to ${e.worker}.` }]
  log('errand.created', `An errand began: ${e.title}.`, { errand: e.id, project: e.project })
  const say = (ms: number, msg: Partial<T.ErrandMessage>) => setTimeout(() => { messages[e.id].push({ id: ++seq, errand: e.id, ts: iso(0), role: 'worker', kind: 'text', text: '', ...msg }); log('errand.message', `${e.title}: ${msg.text}`.slice(0, 90), { errand: e.id, project: e.project }) }, ms)
  say(1400, { text: 'Reading the brief and the rung it serves.' }); say(3200, { kind: 'tool', text: `read .project/plan/${b.node ?? 'brief'}.md` }); say(5600, { text: 'I have a plan. Starting with the smallest piece that the check can prove.' })
  return e
})
for (const act of ['remove', 'restore'] as const) on('POST', `/api/errands/${act}`, (_m, b) => {
  const hit = errands.filter((e) => b.ids.includes(e.id))
  for (const e of hit) {
    if (act === 'restore') { delete e.removedAt; continue }
    e.removedAt = iso(0)
    if (['working', 'queued', 'blocked'].includes(e.state)) e.state = 'stopped'
    const n = plan.find((x) => x.id === e.node); if (n?.errand === e.id && n.status !== 'done') { n.status = 'todo'; delete n.errand }
  }
  log(act === 'remove' ? 'errand.removed' : 'errand.restored', `${act === 'remove' ? 'Removed' : 'Put back'} ${hit.length === 1 ? `the errand "${hit[0].title}"` : `${hit.length} errands`}`, { actor: you })
  return hit
})
on('POST', '/api/errands/:id/:act', (m, b) => {
  const e = find(errands, m.groups!.id); const act = m.groups!.act
  if (act === 'message') { const msg: T.ErrandMessage = { id: ++seq, errand: e.id, ts: iso(0), role: 'you', kind: 'text', text: b.text }; (messages[e.id] ??= []).push(msg); log('errand.message', `You spoke into ${e.title}.`, { errand: e.id, actor: you }); return msg }
  const from = e.state
  e.state = act === 'approve' ? 'done' : act === 'stop' ? 'stopped' : 'working'; e.updatedAt = iso(0)
  if (act === 'approve') { if (e.seal) e.seal.approvedBy = 'ash'; const n = plan.find((x) => x.id === e.node); if (n) n.status = 'done'; log('ledger.appended', `Rung ${e.node} is done: ${e.title}.`, { project: e.project, errand: e.id, actor: you }) }
  demoGoals.errandActed(e.id, act, b.reason)
  if (act === 'reject') (messages[e.id] ??= []).push({ id: ++seq, errand: e.id, ts: iso(0), role: 'you', kind: 'text', text: b.reason })
  log('errand.state', `${e.title}: ${from.replace('_', ' ')} → ${e.state}.`, { errand: e.id, project: e.project, actor: you })
  return e
})
on('GET', '/api/conversations', () => [{ id: 'voice', title: 'The Voice', last: convs.voice.at(-1), unread: 0 }, ...projects.map((p) => ({ id: `senior:${p.id}`, title: `${p.name}'s Senior`, project: p.id, last: convs[`senior:${p.id}`]?.at(-1), unread: p.id === 'miracle' ? 1 : 0 }))])
on('GET', '/api/conversations/:c/messages', (m) => convs[decodeURIComponent(m.groups!.c)] ?? [])
on('POST', '/api/conversations/:c/messages', (m, b) => {
  const c = decodeURIComponent(m.groups!.c); const list = (convs[c] ??= [])
  const mine: T.ConvMessage = { id: ++seq, conv: c, ts: iso(0), role: 'you', text: b.text }; list.push(mine)
  setTimeout(() => {
    const starts = /^(start|build|make|fix|do)\b/i.test(b.text)
    list.push({ id: ++seq, conv: c, ts: iso(0), role: 'coordinator', text: starts ? 'I can start that as an errand on the local worker. This is only a picture of the hub, so nothing will really run, but this is where I would say what I started and why.' : c === 'voice' ? 'Heard. In the real hub I would work out which project this belongs to and hand it to that Senior, or simply answer.' : 'Heard. In the real hub I would read the plan and Remembrance, then act through my tools: start an errand, edit the plan, or ask you on the Altar.', acts: starts ? [{ kind: 'plan', label: 'the plan' }] : undefined })
    log('conv.message', `${c === 'voice' ? 'The Voice' : 'A Senior'} replied.`, { data: { conv: c } })
  }, 1300)
  return mine
})
on('GET', '/api/notes/categories', () => ['inbox', 'daily', 'task', 'idea', 'reference', 'research'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), actions: [] })))
// A note's version is a short digest of what is stored, as on the hub; the words under each version are kept so two
// sets of changes can be fitted together.
const wordsAt: Record<string, string> = {}
const stamp = (n: T.Note) => { let h = 5381; for (const ch of n.body + JSON.stringify(n.frontmatter) + (n.pinned ? 'p' : '') + n.kind) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0; n.version = h.toString(16).padStart(12, '0'); wordsAt[n.version] = n.body; return n }
/** Fit `mine` and `theirs` together around what both began from: one stretch in the middle, taken from whoever changed it. */
const fit = (base: string | undefined, mine: string, theirs: string): { merged: string; conflicts: { base?: string; mine: string; theirs: string }[] } => {
  if (mine === theirs) return { merged: mine, conflicts: [] }
  const A = mine.split('\n'), B = theirs.split('\n'), O = base?.split('\n')
  let pre = 0; while (pre < A.length && pre < B.length && A[pre] === B[pre] && (!O || O[pre] === A[pre])) pre++
  let post = 0; while (post < A.length - pre && post < B.length - pre && A[A.length - 1 - post] === B[B.length - 1 - post] && (!O || O[O.length - 1 - post] === A[A.length - 1 - post])) post++
  const mid = (L: string[]) => L.slice(pre, L.length - post).join('\n'), a = mid(A), b = mid(B), o = O ? mid(O) : undefined
  const head = A.slice(0, pre), tail = A.slice(A.length - post)
  const whole = (x: string[]) => [...head, ...x, ...tail].join('\n')
  if (o !== undefined && a === o) return { merged: theirs, conflicts: [] }
  if (o !== undefined && b === o) return { merged: mine, conflicts: [] }
  // Each side changed a different end of the middle: both fit.
  if (o !== undefined && O) { const om = O.slice(pre, O.length - post), am = A.slice(pre, A.length - post), bm = B.slice(pre, B.length - post); if (om.length && am.slice(0, om.length).join('\n') === o && bm.slice(bm.length - om.length).join('\n') === o) return { merged: whole([...bm, ...am.slice(om.length)]), conflicts: [] }; if (om.length && bm.slice(0, om.length).join('\n') === o && am.slice(am.length - om.length).join('\n') === o) return { merged: whole([...am, ...bm.slice(om.length)]), conflicts: [] } }
  return { merged: whole(['<<<<<<< mine', ...(a ? [a] : []), '=======', ...(b ? [b] : []), '>>>>>>> current']), conflicts: [{ base: o, mine: a, theirs: b }] }
}
const applyNote = (n: T.Note, b: any) => {
  if (b.body != null) { (noteHistory[n.id] ??= []).unshift({ ts: iso(0), body: n.body }); n.body = b.body; n.title = b.body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80) || 'Untitled' }
  if (b.kind) { n.kind = b.kind; n.category = KIND_CAT[n.kind] }
  if (b.tags) n.frontmatter = { ...n.frontmatter, tags: b.tags }
  if (b.addTags) n.frontmatter = { ...n.frontmatter, tags: [...new Set([...((n.frontmatter.tags as string[] | undefined) ?? []), ...b.addTags])] }
  if (b.pinned != null) n.pinned = !!b.pinned
  if (b.archived != null) n.archived = !!b.archived
  if (b.notebook != null) n.notebook = b.notebook || undefined
  if (b.project !== undefined) n.project = b.project || undefined
  if (b.remindAt !== undefined) { n.remindAt = b.remindAt || undefined; n.reminded = undefined }
  n.tags = [...new Set([...((n.frontmatter.tags as string[] | undefined) ?? []), ...inlineTags(n.body)])]
  n.updatedAt = iso(0)
  return stamp(n)
}
const noteDetail = (n: T.Note): T.NoteDetail => {
  const names = (x: T.Note) => [x.id.toLowerCase(), x.title.toLowerCase()]
  const linked = (x: T.Note) => [...x.body.matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1].trim())
  return { ...n, links: linked(n).flatMap((text) => { const to = notes.find((x) => names(x).includes(text.toLowerCase())); return to ? [{ text, id: to.id }] : [] }), backlinks: notes.filter((x) => x !== n && linked(x).some((t) => names(n).includes(t.toLowerCase()))).map((x) => ({ id: x.id, title: x.title })) }
}
let keptBooks: string[] = ['House/Garden']
const inBook = (have: string | undefined, book: string) => !!have && (have === book || have.startsWith(book + '/'))
on('POST', '/api/notes/notebooks', (_m, b) => { const name = String(b.name ?? '').split('/').map((x) => x.trim()).filter(Boolean).join('/'); if (!name) throw Object.assign(new Error('A notebook needs a name.'), { status: 400 }); keptBooks = [...new Set([...keptBooks, name])]; log('note.notebook.created', `Made the notebook “${name}”.`, { actor: you }); return { name } })
on('PUT', '/api/notes/notebooks', (_m, b) => { const from = String(b.from), to = String(b.to).trim(); let moved = 0; for (const n of notes) if (inBook(n.notebook, from)) { n.notebook = to + n.notebook!.slice(from.length); moved++ } keptBooks = [...new Set([...keptBooks.map((k) => (inBook(k, from) ? to + k.slice(from.length) : k)), to])]; log('note.notebook.renamed', `Renamed the notebook “${from}” to “${to}”.`, { actor: you }); return { name: to, moved } })
on('DELETE', '/api/notes/notebooks', (_m, _b, u) => { const name = u.searchParams.get('name') ?? '', parent = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : ''; let moved = 0; for (const n of notes) if (inBook(n.notebook, name)) { n.notebook = parent || undefined; moved++ } keptBooks = keptBooks.filter((k) => !inBook(k, name)); if (parent) keptBooks.push(parent); log('note.notebook.removed', `Removed the notebook “${name}”.`, { actor: you }); return { moved } })
const retag = (from: string, to: string) => { let changed = 0; for (const n of notes) { if (!n.tags.some((t) => t === from || (to && t.startsWith(from + '/')))) continue; const own = ((n.frontmatter.tags as string[] | undefined) ?? []).flatMap((t) => (t === from || (to && t.startsWith(from + '/')) ? (to ? [to + t.slice(from.length)] : []) : [t])); n.frontmatter = { ...n.frontmatter, tags: own }; n.body = n.body.replace(new RegExp(`(^|[\\s(])#${from}(?![\\p{L}\\p{N}_-])`, 'giu'), (_x, lead) => lead + (to ? '#' + to : from)); n.tags = [...new Set([...own, ...inlineTags(n.body)])]; changed++ } log(to ? 'note.tag.renamed' : 'note.tag.removed', to ? `Renamed the tag #${from} to #${to}.` : `Took the tag #${from} off your notes.`, { actor: you }); return { tag: to, changed } }
on('PUT', '/api/notes/tags', (_m, b) => retag(String(b.from).toLowerCase(), String(b.to).replace(/^#/, '').trim().toLowerCase()))
on('DELETE', '/api/notes/tags', (_m, _b, u) => retag((u.searchParams.get('tag') ?? '').toLowerCase(), ''))
on('GET', '/api/notes/meta', (): T.NotesMeta => {
  const live = notes.filter((n) => !n.archived)
  const tally = (keys: string[]) => Object.entries(keys.reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {}))
  return { kinds: { thought: 0, note: 0, topic: 0, work: 0, ...Object.fromEntries(tally(live.map((n) => n.kind))) } as T.NotesMeta['kinds'], tags: tally(live.flatMap((n) => n.tags)).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count), notebooks: [...tally(live.flatMap((n) => (n.notebook ? [n.notebook] : []))).map(([name, count]) => ({ name, count })), ...keptBooks.filter((b) => !live.some((n) => n.notebook === b)).map((name) => ({ name, count: 0 }))].sort((a, b) => a.name.localeCompare(b.name)), unfiled: live.filter((n) => !n.notebook).length, pinned: live.filter((n) => n.pinned).length, archived: notes.length - live.length, trash: noteTrash.length, reminders: live.filter((n) => n.remindAt).length, due: live.filter((n) => n.remindAt && Date.parse(n.remindAt) <= Date.now()).length }
})
on('GET', '/api/notes/trash', (): T.TrashedNote[] => noteTrash.map((n) => ({ id: n.id, title: n.title, deletedAt: n.deletedAt, excerpt: summary(n).excerpt })))
on('POST', '/api/notes/trash/restore', (_m, b) => { const i = noteTrash.findIndex((n) => n.id === b.id); if (i < 0) throw Object.assign(new Error('That note is not in the trash.'), { status: 404 }); const [{ deletedAt: _d, ...n }] = noteTrash.splice(i, 1); notes.unshift(n); log('note.restored', `Took “${n.title}” back out of the trash.`, { actor: you, data: { note: n.id } }); return n })
on('DELETE', '/api/notes/trash', () => { const removed = noteTrash.length; noteTrash.length = 0; log('note.trash.emptied', 'Emptied the trash.', { actor: you }); return { ok: true, removed } })
on('GET', '/api/notes/history', (_m, _b, u) => { const list = noteHistory[u.searchParams.get('id') ?? ''] ?? []; const ts = u.searchParams.get('ts'); return ts ? list.find((v) => v.ts === ts) : list.map((v) => ({ ts: v.ts, words: v.body.trim().split(/\s+/).length })) })
const noteActs = [
  { id: 'voice', label: 'Send to the Voice', description: 'Hand the note to the hub coordinator.', builtin: true, supportsOutput: true },
  { id: 'gather', label: 'Gather into a page', description: 'Research the topic into a sourced page.', builtin: true, supportsOutput: true },
  { id: 'rung', label: 'Add a rung', description: 'Add the note as a plan node.', builtin: true, needsProject: true },
  { id: 'errand', label: 'Start an errand', description: 'Start a worker with the note as its brief.', builtin: true, needsProject: true },
  { id: 'senior', label: 'Ask a Senior', description: 'Hand the note to a project coordinator.', builtin: true, needsProject: true, supportsOutput: true },
  { id: 'card', label: 'Ask on the Altar', description: 'Open a decision card.', builtin: true },
  { id: 'plugin:talent.eval', label: 'Try it against the models', description: 'runs the note as a prompt and compares the answers', builtin: false, plugin: 'talent', supportsOutput: true },
]
let noteRules: { categories: Record<string, unknown>; kinds: Record<string, unknown> } = { categories: {}, kinds: { topic: { onIdle: { minutes: 240, do: 'gather', when: 'quiet' } } } }
on('GET', '/api/notes/actions', () => noteActs)
on('GET', '/api/notes/rules', () => noteRules)
on('PUT', '/api/notes/rules', (_m, b) => { noteRules = { categories: b.categories ?? {}, kinds: b.kinds ?? {} }; log('note.rules.updated', 'Updated note routing rules.', { actor: you }); return noteRules })
on('POST', '/api/notes/:id+/merge', (m, b) => fit(wordsAt[b.base ?? b.baseVersion], b.mine, find(notes, m.groups!.id).body))
on('GET', '/api/notes', (_m, _b, u) => {
  const p = u.searchParams; const q = (p.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return notes.filter((n) => (q.length ? q.every((w) => (n.title + ' ' + n.body + ' ' + n.tags.join(' ')).toLowerCase().includes(w)) : !!p.get('archived') === n.archived)
    && (!p.get('kind') || n.kind === p.get('kind')) && (!p.get('tag') || n.tags.includes(p.get('tag')!)) && (!p.get('notebook') || inBook(n.notebook, p.get('notebook')!)) && (!p.get('pinned') || n.pinned) && (!p.get('reminders') || n.remindAt))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
    .map((n) => { const sm = summary(n); if (q.length) { const at = Math.max(0, n.body.toLowerCase().indexOf(q[0]) - 40); let sn = n.body.slice(at, at + 170).replace(/\s+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;'); for (const w of q) sn = sn.replace(new RegExp(w.replace(/[^\p{L}\p{N}]/gu, ''), 'ig'), (m) => (m ? `<mark>${m}</mark>` : m)); sm.snippet = (at ? '…' : '') + sn } return sm })
})
on('GET', '/api/notes/today', () => { const d = new Date(); const id = `daily/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; /* the local day, as the hub counts it */ let n = notes.find((x) => x.id === id); if (!n) { n = { ...mkNote(id, 'note', '', 0), title: new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), category: 'daily' }; notes.unshift(n); log('note.created', 'Opened today’s daily note.', { actor: you, data: { note: n.id } }) } return n })
on('POST', '/api/notes', (_m, b) => { const n = applyNote(mkNote(`inbox/${Date.now()}`, b.kind ?? 'thought', b.body ?? '', 0), { ...b, body: undefined }); notes.unshift(n); log('note.created', 'A note began.', { actor: you, data: { note: n.id } }); return n })
on('POST', '/api/notes/:id+/send', (m) => { const n = find(notes, m.groups!.id); n.sentAt = iso(0); log('note.sent', `You sent “${n.title}”.`, { actor: you, data: { note: n.id } }); setTimeout(() => { n.outcome = { kind: 'reply', label: 'The Voice has routed it to a Senior.' }; log('conv.message', 'The Voice routed your note.', { data: { conv: 'voice' } }); log('note.outcome', `“${n.title}” was routed.`, { data: { note: n.id } }) }, 1500); return n })
on('POST', '/api/notes/:id+/act', (m, b) => {
  const n = find(notes, m.groups!.id)
  if (b.action === 'gather' || b.action === 'voice') return routes.find(([me, re]) => me === 'POST' && re.test(b.action === 'gather' ? '/api/gather' : `/api/notes/${n.id}/send`))![2](`/api/notes/${n.id}/send`.match(/^\/api\/notes\/(?<id>.+)\/send$/)!, { note: n.id, when: b.when }, new URL(location.href))
  if (!b.action || b.action === 'card' || String(b.action).startsWith('plugin:')) { n.sentAt = iso(0); n.outcome = { kind: 'reply', label: !b.action ? 'Sent where the note itself says.' : b.action === 'card' ? 'A card on the Altar asks what this should become.' : 'Talent tried it against three models.' }; log('note.acted', `“${n.title}” became: ${n.outcome.label}.`, { actor: you, data: { note: n.id } }); return n }
  const p = find(projects, b.project)
  n.kind = 'work'; n.category = 'task'; n.sentAt = iso(0)
  if (b.action === 'errand') { const e = errand({ id: 'er_' + (++seq), title: n.title, brief: n.body, project: p.id, worker: 'hermes', state: 'working', createdAt: iso(0), updatedAt: iso(0) }); errands.unshift(e); messages[e.id] = [{ id: ++seq, errand: e.id, ts: iso(0), role: 'scryer', kind: 'status', text: 'Worktree ready. Sent the note to pi as its brief.' }]; n.outcome = { kind: 'errand', id: e.id, label: `Errand on ${p.name}: ${n.title}` }; log('errand.created', `An errand began: ${n.title}.`, { errand: e.id, project: p.id }) }
  else if (b.action === 'rung') { const id = String(plan.filter((x) => !x.parent).length + 1); plan.push(node(id, n.title, 'ready', { outcome: n.body.split('\n').slice(1).join(' ').trim().slice(0, 200), lane: 'agent', specs: [] })); n.outcome = { kind: 'plan', id: p.id, label: `Rung ${id} on ${p.name}’s Ladder` }; log('plan.node.created', `Rung ${id} was added: ${n.title}.`, { project: p.id, actor: you }) }
  else n.outcome = { kind: 'reply', id: `senior:${p.id}`, label: `Handed to ${p.name}’s Senior` }
  log('note.acted', `“${n.title}” became: ${n.outcome!.label}.`, { actor: you, project: p.id, data: { note: n.id } })
  return n
})
on('GET', '/api/notes/:id+', (m) => noteDetail(stamp(find(notes, m.groups!.id))))
on('PUT', '/api/notes/:id+', (m, b) => {
  const n = find(notes, m.groups!.id)
  if (b.baseVersion && b.body != null && b.body !== n.body && b.baseVersion !== (n.version ?? stamp(n).version)) throw Object.assign(new Error('This note changed somewhere else.'), { status: 409, more: { current: n } })
  return applyNote(n, b)
})
on('DELETE', '/api/notes/:id+', (m) => { const n = find(notes, m.groups!.id); notes.splice(notes.indexOf(n), 1); noteTrash.unshift({ ...n, deletedAt: iso(0) }); log('note.deleted', `“${n.title}” went to the trash.`, { actor: you, data: { note: n.id } }); return { ok: true } })
// Talent's guess and the Refinery, acted out so the page can be tried with no Talent behind it.
on('POST', '/api/talent/suggest', (_m, b) => {
  const n = find(notes, b.note)
  const text = String(n.body ?? '').toLowerCase()
  if (text.length < 12) return { none: 'There is too little here to judge.' }
  const p = projects[0]
  if (/\b(fix|build|add|make|should|must|need|bug|ship)\b/.test(text)) return { by: 'local', kind: { kind: 'work', p: 0.86 }, ...(p ? { project: { id: p.id, name: p.name, p: 0.78 } } : {}) }
  if (/\b(why|how|history|wonder|curious|learn)\b|\?/.test(text)) return { by: 'local', kind: { kind: 'topic', p: 0.81 } }
  return { by: 'local' }
})
on('POST', '/api/talent/sharpen', async (_m, b) => {
  const n = find(notes, b.note)
  await new Promise((r) => setTimeout(r, 1400))
  const said = Object.values(b.answers ?? {}).filter(Boolean) as string[]
  const first = String(n.body).split('\n')[0].replace(/^#+\s*/, '')
  const round = b.session ? 2 : 1
  return {
    session: b.session ?? 'demo-refinery', ready: round > 1, reading: 'Shaped as a brief.', changes: round > 1 ? ['worked the answers in'] : ['named the outcome', 'added done-when'],
    open: round > 1 ? [] : ['how it is checked'],
    brief: `**Outcome.** ${first}.\n\n**In scope.** Only what the note names.${said.length ? ` ${said.join('. ')}.` : ''}\n\n**Keep.** Existing behaviour and tests stay as they are.\n\n**Done when**\n- the change is in place and the test suite passes\n- a short note says what changed and why`,
    questions: round > 1 ? [] : [{ id: 'q1', text: 'How will we know it worked?', options: ['The existing tests pass', 'A new test covers it', 'I will look at it myself'] }, { id: 'q2', text: 'May it touch anything outside this one area?', options: ['No, stay inside it', 'Yes, where it must'] }],
  }
})
// Gathering, played out in a few seconds so the whole motion can be seen without a model.
on('POST', '/api/gather', (_m, b) => {
  let n = b.note ? find(notes, b.note) : undefined
  if (!n) { n = mkNote(`inbox/${Date.now()}`, 'topic', b.topic ?? 'A topic', 0); notes.unshift(n) }
  const note = n; note.kind = 'topic'; note.category = 'research'
  const when = b.when === 'quiet' ? 'quiet' : 'now'
  note.gather = { state: 'waiting', when, at: iso(0), artifact: note.gather?.artifact }
  log('gather.asked', when === 'quiet' ? `Asked the Vigil to gather “${note.title}” when the machine is quiet.` : `Asked for “${note.title}” to be gathered now.`, { actor: you, data: { note: note.id } })
  if (when === 'now') {
    const steps = ['Working out what to ask', 'Reading the sources', 'Writing 1 of 4: where it comes from', 'Writing 3 of 4: what most people get wrong', 'Drawing it together']
    steps.forEach((step, i) => setTimeout(() => { note.gather = { ...note.gather!, state: 'gathering', step, at: iso(0) }; if (!i) log('gather.began', `Gathering “${note.title}” into a page.`, { data: { note: note.id } }) }, 300 + i * 1500))
    setTimeout(() => {
      const id = note.gather?.artifact ?? 'gathered-' + (++seq)
      if (!artifacts.some((a) => a.id === id)) artifacts.unshift({ id, title: note.title, scope: 'global', capabilities: [], versions: 1, updatedAt: iso(0), inbox: 0, html: gatheredHtml(note.title) })
      note.gather = { state: 'done', when, at: iso(0), artifact: id }; note.outcome = { kind: 'artifact', id, label: `Gathered into “${note.title}”` }
      log('gather.done', `“${note.title}” is gathered: 4 questions, 6 sources.`, { data: { note: note.id, artifact: id } })
    }, 300 + steps.length * 1500)
  }
  return note
})
on('POST', '/api/gather/cancel', (_m, b) => { const n = find(notes, b.note); n.gather = n.gather?.artifact ? { state: 'done', when: n.gather.when, at: iso(0), artifact: n.gather.artifact } : undefined; return n })
on('GET', '/api/projects', () => projects.map((p) => ({ ...p, trees: demoGoals.trees(p.id) })))
on('POST', '/api/projects', (_m, b) => { const name = b.name || (String(b.path ?? '').split('/').filter(Boolean).pop() ?? 'project'); if (!b.path) { b.path = ''; } const p: T.Project = { id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, path: b.path, ...(b.path ? { repo: true } : { kept: true }), status: 'new', goals: b.intent ? [b.intent] : [], dispensation: 'ask_first', plugins: [], stats: { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 }, updatedAt: iso(0) }; projects.push(p); log('project.registered', `${name} was registered.`, { project: p.id, actor: you }); return p })
// The demo keeps no files and no parts; these answer so the rooms that ask do not fail.
const demoParts: Record<string, T.Part[]> = {}
on('GET', '/api/mine', () => [...demoGoals.mine(), ...plan.filter((n) => n.lane === 'you' && n.status !== 'done').slice(0, 2).map((n): T.MineItem => ({ project: 'miracle', projectName: 'Miracle', node: n, why: 'next' }))])
on('GET', '/api/projects/:id/files', () => [])
on('GET', '/api/projects/:id/parts', (m) => demoParts[m.groups!.id] ?? [])
on('POST', '/api/projects/:id/parts', (m, b) => { const x: T.Part = { id: `p${Date.now()}`, qty: 1, status: 'wanted', ...b }; (demoParts[m.groups!.id] ??= []).push(x); log('part.added', `${x.name} was added to the parts list.`, { project: m.groups!.id, actor: you }); return x })
on('PATCH', '/api/projects/:id/parts/:part', (m, b) => { const x = find(demoParts[m.groups!.id] ?? [], m.groups!.part); for (const [k, v] of Object.entries(b)) { if (v === null) delete (x as any)[k]; else (x as any)[k] = v } log('part.updated', `${x.name} changed.`, { project: m.groups!.id, actor: you }); return x })
on('DELETE', '/api/projects/:id/parts/:part', (m) => { const l = demoParts[m.groups!.id] ?? []; l.splice(l.indexOf(find(l, m.groups!.part)), 1); log('part.removed', 'A part was taken off the list.', { project: m.groups!.id, actor: you }); return { ok: true } })
on('POST', '/api/projects/:id/plan/:node/check', (m, b) => { const n = find(plan, m.groups!.node); let i = -1; n.body = n.body.split('\n').map((l) => (/^\s*[-*]\s+\[[ xX]\]/.test(l) && ++i === b.index ? l.replace(/\[[ xX]\]/, b.done ? '[x]' : '[ ]') : l)).join('\n'); log('plan.node.updated', `Rung ${n.id} was ticked.`, { project: m.groups!.id, actor: you }); return n })
on('GET', '/api/projects/:id', (m, _b, u) => { const d = detail(find(projects, m.groups!.id)); const full = { ...d, parts: demoParts[d.id] ?? [] }; return u.searchParams.get('includeMerged') ? { ...full, plan: [...d.plan, ...folded] } : full })
on('PUT', '/api/projects/:id', (m, b) => Object.assign(find(projects, m.groups!.id), b))
on('PUT', '/api/projects/:id/brief', (m, b) => { const id = m.groups!.id; briefs[id] = String(b.body ?? ''); log('brief.written', 'The brief was rewritten.', { project: id, actor: you }); return { brief: briefs[id], file: '.project/BRIEF.md' } })
on('PUT', '/api/projects/:id/specs/:spec', (m, b) => {
  const id = m.groups!.spec; let sp = specs.find((x) => x.id === id)
  const old = sp?.musts ?? []; const free = old.map((x) => ({ ...x })); let top = Math.max(0, ...old.map((x) => Number(x.id.slice(2)) || 0))
  const renamed = Object.entries((b.renames ?? {}) as Record<string, string>)
  const musts = (b.musts as string[]).map((text) => { const rn = renamed.find(([, t]) => t === text); const i = free.findIndex((x) => (rn ? x.id === rn[0] : x.text === text)); return i >= 0 ? { ...free.splice(i, 1)[0], text } : { id: `S-${++top}`, text, claimedBy: [], delivered: false, verified: false } })
  if (old.length) deltas.unshift({ id: `d${deltas.length + 1}`, project: m.groups!.id, spec: id, state: 'applied', by: 'Ash', at: iso(0), appliedAt: iso(0), why: b.reason ?? '', direct: true, summary: 'Edited in place', file: '', ops: [...renamed.map(([rid, text]) => ({ op: 'CHANGE' as const, id: rid, text })), ...free.map((x) => ({ op: 'REMOVE' as const, id: x.id, reason: b.reason ?? '' }))] })
  for (const x of free) for (const n of plan) if (n.specs.includes(`${id}#${x.id}`)) { n.orphan = true; n.orphanedSpecs = [...(n.orphanedSpecs ?? []), `${id}#${x.id}`] }
  const body = `# ${b.title}\n\n${b.body ? b.body + '\n\n' : ''}## Requirements\n\n${musts.map((x) => `- **${x.id}** ${x.text}`).join('\n')}\n`
  if (sp) Object.assign(sp, { title: b.title, musts, body }); else { sp = { id, title: b.title, musts, body }; specs.push(sp) }
  log('spec.written', `The spec “${b.title}” was ${old.length ? 'rewritten' : 'written'}.`, { project: m.groups!.id, actor: you })
  return { ...sp, file: `.project/specs/${id}.md`, removed: free.map((x) => ({ id: x.id, text: x.text, ref: `${id}#${x.id}`, citedBy: plan.filter((n) => n.specs.includes(`${id}#${x.id}`)).map((n) => n.id) })) }
})
on('GET', '/api/projects/:id/specs/:spec/deltas', (m) => deltas.filter((d) => d.spec === m.groups!.spec))
on('POST', '/api/projects/:id/specs/:spec/deltas', (m, b) => { const d: SpecDelta = { id: `d${deltas.length + 1}`, project: m.groups!.id, spec: m.groups!.spec, state: 'proposed', by: 'Ash', at: iso(0), why: b.reason ?? '', ops: b.ops, summary: '', file: '' }; deltas.unshift(d); log('spec.delta.proposed', 'A change to a spec was proposed.', { project: d.project, actor: you }); return d })
on('POST', '/api/projects/:id/specs/:spec/deltas/:delta/:act', (m, b) => {
  const d = find(deltas, m.groups!.delta); const sp = find(specs, m.groups!.spec)
  if (m.groups!.act === 'reject') { d.state = 'rejected'; d.rejectedAt = iso(0); d.rejectReason = b.reason; log('spec.delta.rejected', 'A proposed change to a spec was refused.', { project: d.project, actor: you }); return d }
  const removed: WrittenSpec['removed'] = []
  for (const o of d.ops) {
    if (o.op === 'ADD') sp.musts.push({ id: `S-${Math.max(0, ...sp.musts.map((x) => Number(x.id.slice(2)) || 0)) + 1}`, text: o.text, claimedBy: [], delivered: false, verified: false })
    else if (o.op === 'CHANGE') { const mu = sp.musts.find((x) => x.id === o.id); if (mu) mu.text = o.text }
    else if (o.op === 'REMOVE') { const i = sp.musts.findIndex((x) => x.id === o.id); if (i >= 0) { const [mu] = sp.musts.splice(i, 1); const ref = `${sp.id}#${mu.id}`; removed.push({ id: mu.id, text: mu.text, ref, citedBy: mu.claimedBy }); for (const n of plan) if (n.specs.includes(ref)) { n.orphan = true; n.orphanedSpecs = [...(n.orphanedSpecs ?? []), ref] } } }
    else if (o.op === 'RETITLE') sp.title = o.title
  }
  d.state = 'applied'; d.appliedAt = iso(0)
  log('spec.changed', `The spec “${sp.title}” was changed.`, { project: d.project, actor: you })
  return { delta: d, spec: sp, removed, orphanedNodes: removed.flatMap((r) => r.citedBy) }
})
on('GET', '/api/projects/:id/gaps', () => {
  const leaf = (n: T.PlanNode) => !plan.some((x) => x.parent === n.id)
  const uncitedMusts = specs.flatMap((sp) => sp.musts.filter((mu) => !plan.some((n) => n.specs.includes(`${sp.id}#${mu.id}`))).map((mu) => ({ spec: sp.id, must: mu.id, ref: `${sp.id}#${mu.id}`, text: mu.text })))
  const missingDoneWhen = plan.filter((n) => leaf(n) && n.status !== 'done' && !n.done_when?.trim()).map((n) => ({ id: n.id, title: n.title }))
  const brokenCitations = plan.flatMap((n) => n.specs.filter((ref) => !specs.some((sp) => sp.musts.some((mu) => `${sp.id}#${mu.id}` === ref))).map((ref) => ({ node: n.id, title: n.title, ref, reason: specs.some((sp) => ref.startsWith(sp.id + '#')) ? 'missing_must' : 'missing_spec' })))
  const unmetDependencies = plan.filter((n) => n.status === 'ready' && n.after && plan.find((x) => x.id === n.after)?.status !== 'done').map((n) => ({ node: n.id, title: n.title, after: n.after!, afterStatus: plan.find((x) => x.id === n.after)?.status ?? 'missing' }))
  const orphanedRungs = plan.filter((n) => n.orphanedSpecs?.length).map((n) => ({ node: n.id, title: n.title, refs: n.orphanedSpecs! }))
  const broken = brokenCitations.filter((c) => !orphanedRungs.some((o) => o.node === c.node && o.refs.includes(c.ref)))
  return { ok: !(uncitedMusts.length + missingDoneWhen.length + broken.length + unmetDependencies.length + orphanedRungs.length), uncitedMusts, missingDoneWhen, brokenCitations: broken, unmetDependencies, orphanedRungs }
})
on('POST', '/api/projects/:id/plan', (m, b) => { const sib = plan.filter((n) => n.parent === b.parent); const id = b.parent ? `${b.parent}.${sib.length + 1}` : String(plan.filter((n) => !n.parent).length + 1); const n = node(id, b.title, b.status ?? 'todo', { outcome: b.outcome, done_when: b.done_when, lane: b.lane ?? 'agent', size: b.size, after: b.after, specs: b.specs ?? [] }); plan.push(n); log('plan.node.created', `Rung ${id} was added: ${b.title}.`, { project: m.groups!.id, actor: you }); return n })
on('PATCH', '/api/projects/:id/plan/:node', (m, b) => { const n = find(plan, m.groups!.node); Object.assign(n, b); if (b.specs && n.orphanedSpecs) { n.orphanedSpecs = n.orphanedSpecs.filter((r) => n.specs.includes(r)); if (!n.orphanedSpecs.length) { delete n.orphanedSpecs; delete n.orphan } } if (b.specs) for (const sp of specs) for (const mu of sp.musts) mu.claimedBy = plan.filter((x) => x.specs.includes(`${sp.id}#${mu.id}`)).map((x) => x.id); log('plan.node.updated', `Rung ${n.id} is ${n.status}.`, { project: m.groups!.id, actor: you }); return n })
on('DELETE', '/api/projects/:id/plan/:node', (m) => { const n = find(plan, m.groups!.node); for (const x of plan.filter((x) => x === n || x.id.startsWith(n.id + '.'))) plan.splice(plan.indexOf(x), 1); log('plan.node.deleted', `Rung ${n.id} was struck from the plan.`, { project: m.groups!.id, actor: you }); return { ok: true } })
demoGoals = installGoals(on, (type, summary, project, data) => log(type, summary, { project, data }), { projects, errands, errand })
installCode(on, (type, summary, project) => log(type, summary, { actor: you, project }), { projects, step: (title) => { const n = node(String(plan.filter((x) => !x.parent).length + 1), title); plan.push(n); log('plan.node.added', `Rung ${n.id} “${title}” was added.`, { project: 'miracle', actor: you }); return n } })
on('GET', '/api/library/docs', () => docs.map(({ body: _b, ...d }) => d))
// The Stacks, Sortes and ribbons of the pretend hub, drawn from the same pretend documents.
const demoBook = (d: typeof docs[number]) => { const { body, ...doc } = d; return { ...doc, format: 'markdown' as const, words: body.split(/\s+/).length * 9, sections: body.split('\n#').length, excerpt: body.replace(/^#.*$/gm, '').replace(/[`*#]/g, '').trim().split('\n')[0].slice(0, 200), label: '' } }
const demoPlace = (d: T.LibDoc) => (d.source === 'project' ? { wing: 'project:' + d.scope, wingTitle: 'Miracle', kind: 'project' as const, shelf: 'charter', shelfTitle: 'Charter' } : d.source === 'transcript' ? { wing: 'sessions', wingTitle: 'Sessions', kind: 'sessions' as const, shelf: 'sessions:' + d.scope, shelfTitle: '~/workspace/' + d.scope } : { wing: 'machine', wingTitle: 'This machine', kind: 'machine' as const, shelf: 'machine:' + d.scope, shelfTitle: `${d.scope} · ${d.source === 'config' ? 'configuration' : d.source}` })
const demoRibbons: { doc: string; heading?: string; at: string }[] = [{ doc: 'llama:server', heading: 'Prompt cache', at: iso(700) }]
on('GET', '/api/library/docs/:id', (m) => { const d = find(docs, m.groups!.id); const at = demoPlace(d); return { ...d, ...demoBook(d), body: d.body, outline: d.body.split('\n').filter((l) => l.startsWith('#')).map((l) => ({ level: l.match(/^#+/)![0].length, text: l.replace(/^#+\s*/, '') })), meta: {}, place: { wing: at.wing, wingTitle: at.wingTitle, shelf: at.shelf, shelfTitle: at.shelfTitle, label: '' }, links: {}, backlinks: [], assets: false } })
on('GET', '/api/library/stacks', () => {
  const wings: { id: string; title: string; kind: string; shelves: { id: string; title: string; books: ReturnType<typeof demoBook>[]; words: number }[]; books: number; words: number }[] = []
  for (const d of docs) {
    const at = demoPlace(d), b = demoBook(d)
    let w = wings.find((x) => x.id === at.wing); if (!w) wings.push(w = { id: at.wing, title: at.wingTitle, kind: at.kind, shelves: [], books: 0, words: 0 })
    let s = w.shelves.find((x) => x.id === at.shelf); if (!s) w.shelves.push(s = { id: at.shelf, title: at.shelfTitle, books: [], words: 0 })
    s.books.push(b); s.words += b.words; w.books++; w.words += b.words
  }
  return { wings, docs: docs.length, words: wings.reduce((n, w) => n + w.words, 0) }
})
on('GET', '/api/library/match', (_m, _b, u) => { const q = (u.searchParams.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean); return docs.filter((d) => q.every((w) => (d.title + d.body).toLowerCase().includes(w))).map((d) => ({ doc: d.id, hits: 1 })) })
on('GET', '/api/library/sortes', () => { const d = docs[Math.floor(Math.random() * docs.length)]; const paras = d.body.split(/\n\n/).filter((p) => !p.startsWith('#') && !p.startsWith('```')); return { doc: demoBook(d), section: d.title, heading: -1, text: paras[Math.floor(Math.random() * paras.length)] ?? d.title } })
on('GET', '/api/library/ribbons', () => demoRibbons.map((r) => ({ ...r, doc: demoBook(find(docs, r.doc)) })))
on('PUT', '/api/library/ribbons/:id', (m, b) => { const had = demoRibbons.findIndex((r) => r.doc === m.groups!.id); if (had >= 0) demoRibbons.splice(had, 1); const r = { doc: m.groups!.id, heading: b?.heading as string | undefined, at: iso(0) }; demoRibbons.unshift(r); return { ...r, doc: demoBook(find(docs, r.doc)) } })
on('DELETE', '/api/library/ribbons/:id', (m) => { const had = demoRibbons.findIndex((r) => r.doc === m.groups!.id); if (had >= 0) demoRibbons.splice(had, 1); return { ok: true } })
on('POST', '/api/library/reindex', () => ({ docs: docs.length }))
on('GET', '/api/library/search', (_m, _b, u) => {
  const q = (u.searchParams.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return docs.flatMap((d) => d.body.split(/\n(?=#)/).map((sec) => ({ d, sec }))).filter(({ d, sec }) => q.every((w) => (d.title + sec).toLowerCase().includes(w))).slice(0, 12)
    .map(({ d, sec }): T.SearchHit => { const { body: _b, ...doc } = d; let snip = sec.replace(/^#+.*\n/, '').replace(/[`#]/g, '').slice(0, 160).replace(/</g, '&lt;'); for (const w of q) snip = snip.replace(new RegExp(`(${w.replace(/[^\w]/g, '')})`, 'ig'), '<mark>$1</mark>'); return { doc, section: sec.match(/^#+\s*(.*)/)?.[1] ?? '', snippet: snip, score: 1 } })
})
on('POST', '/api/library/ask', async (_m, b) => { await new Promise((r) => setTimeout(r, 1200)); return { answer: `On the question “${b.question}”: the plan is kept as **one file per node** so that agents in parallel worktrees never collide on merge.`, citations: [{ doc: 'tx:claude-1214', title: 'Session, 14 December', section: 'Why one file per plan node' }] } satisfies T.LectorAnswer })
// Sharing: one page is already open to the outside, so the Altar and the viewer have something to show.
const shares: { artifact: string; title: string; url: string; openedAt: string; expiresAt: string; hits: number; held: number; ready: boolean; readyAt?: string; via?: string }[] = []
const later = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
const openShare = (id: string, hours: number, seed?: Partial<(typeof shares)[number]>) => {
  const art = find(artifacts, id); let sh = shares.find((x) => x.artifact === id)
  if (sh) sh.expiresAt = later(hours); else { sh = { artifact: id, title: art.title, url: tunnelState().mode === 'named' ? `https://${tunnel.host}/${Math.random().toString(36).slice(2, 10)}/` : `https://${['quiet', 'amber', 'cedar'][shares.length % 3]}-lantern-${Math.random().toString(36).slice(2, 6)}.trycloudflare.com/`, via: tunnelState().mode, openedAt: iso(0), expiresAt: later(hours), hits: 0, held: 0, ready: tunnelState().mode === 'named', ...seed }; shares.push(sh); const made = sh; if (!made.ready) setTimeout(() => { if (!shares.includes(made)) return; made.ready = true; made.readyAt = iso(0); art.share = { url: made.url, expiresAt: made.expiresAt, ready: true }; log('artifact.share.ready', `The outside link to “${made.title}” is reachable now.`) }, 9000) }
  art.share = { url: sh.url, expiresAt: sh.expiresAt, ready: sh.ready }
  return sh
}
on('GET', '/api/shares', () => shares)
// The owner's own tunnel: quick until a hostname and a token are both given.
const tunnel = { host: '', token: '', port: 7446 }
const tunnelState = () => ({ mode: tunnel.host && tunnel.token ? 'named' : 'quick', host: tunnel.host, port: tunnel.port, hasToken: !!tunnel.token })
on('GET', '/api/shares/tunnel', tunnelState)
on('PUT', '/api/shares/tunnel', (_m, b) => {
  if (b?.host !== undefined) { const raw = String(b.host ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); if (raw && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(raw)) throw new Error('That does not look like a hostname (for example share.example.net).'); tunnel.host = raw }
  if (b?.token !== undefined) { const raw = String(b.token ?? '').trim(); const tok = raw.split(/\s+/).filter((w) => w.length > 40).pop() ?? raw; if (raw && !tok.startsWith('eyJ')) throw new Error('That is not a Cloudflare tunnel token. Copy it from the tunnel\'s page in Zero Trust (it starts with eyJ).'); tunnel.token = raw ? tok : '' }
  log('share.tunnel.set', 'How shared links leave the machine was changed.', { actor: you }); return tunnelState()
})
on('POST', '/api/artifacts/:id/share', async (m, b) => { await new Promise((r) => setTimeout(r, 900)); const had = shares.some((x) => x.artifact === m.groups!.id); const sh = openShare(m.groups!.id, Number(b?.hours) || 24); log(had ? 'artifact.share.extended' : 'artifact.shared', had ? `The link to “${sh.title}” stays open longer.` : `“${sh.title}” has an address outside the tailnet.`, { actor: you }); return sh })
on('DELETE', '/api/artifacts/:id/share', (m) => { const i = shares.findIndex((x) => x.artifact === m.groups!.id); if (i < 0) throw new Error('This page is not shared.'); const [sh] = shares.splice(i, 1); delete find(artifacts, m.groups!.id).share; log('artifact.unshared', `The link to “${sh.title}” was closed.`, { actor: you }); return { ok: true } })
openShare('plan-review', 5, { openedAt: iso(140), hits: 3, held: 1, ready: true })
// Keeping artifacts in order: described, tagged, pinned, archived, searched, trashed and put back; and the numbers pushed to a page.
Object.assign(find(artifacts, 'vigil-1216'), { pinned: true, kind: 'composed', theme: 'field-guide', summary: 'What the Vigil did overnight, and what waits for you.', tags: ['vigil', 'daily'], data: ['overnight'], maker: { conv: 'voice' } })
Object.assign(find(artifacts, 'cost-week'), { summary: 'Local and cloud spend for the last seven days.', tags: ['costs'], data: ['week'], maker: { conv: 'senior:miracle' } })
Object.assign(find(artifacts, 'gathered-ropes'), { trust: 'external', theme: 'magazine' })
const artData: Record<string, Record<string, unknown>> = { 'vigil-1216': { overnight: { reindexed: 214, drafts: 2, sorted: 3 } }, 'cost-week': { week: [{ day: 'Mon', local: 210, cloud: 4 }, { day: 'Tue', local: 340, cloud: 0 }, { day: 'Wed', local: 180, cloud: 12 }] } }
const artTrash: { art: (typeof artifacts)[number]; trashedAt: string; trashedBy: string }[] = []
const bare = ({ html: _h, ...a }: (typeof artifacts)[number]) => a
on('GET', '/api/artifacts/trash', () => artTrash.map((t) => ({ id: t.art.id, title: t.art.title, scope: t.art.scope, versions: t.art.versions, bytes: t.art.html.length * t.art.versions, trashedAt: t.trashedAt, trashedBy: t.trashedBy })))
on('POST', '/api/artifacts/trash/:id/restore', (m) => { const i = artTrash.findIndex((t) => t.art.id === m.groups!.id); if (i < 0) throw Object.assign(new Error('Not in the trash.'), { status: 404 }); const [t] = artTrash.splice(i, 1); artifacts.unshift(t.art); log('artifact.restored', `Put “${t.art.title}” back from the trash`, { data: { artifact: t.art.id } }); return bare(t.art) })
on('DELETE', '/api/artifacts/trash/:id', (m) => { const i = artTrash.findIndex((t) => t.art.id === m.groups!.id); if (i < 0) throw Object.assign(new Error('Not in the trash.'), { status: 404 }); const [t] = artTrash.splice(i, 1); log('artifact.purged', `Deleted “${t.art.title}” for good`, { data: { artifact: t.art.id } }); return { ok: true, removed: 1 } })
on('DELETE', '/api/artifacts/trash', () => { const n = artTrash.length; artTrash.length = 0; log('artifact.purged', 'The artifact trash was emptied', {}); return { ok: true, removed: n } })
on('GET', '/api/artifacts/:id', (m) => bare(find(artifacts, m.groups!.id)))
on('PATCH', '/api/artifacts/:id', (m, b) => {
  const a = find(artifacts, m.groups!.id)
  if (b.summary !== undefined) a.summary = String(b.summary).trim() || undefined
  if (b.tags !== undefined) a.tags = b.tags.length ? b.tags : undefined
  if (b.pinned !== undefined) a.pinned = b.pinned || undefined
  if (b.archived !== undefined) a.archivedAt = b.archived ? iso(0) : undefined
  log(b.archived !== undefined ? (b.archived ? 'artifact.archived' : 'artifact.unarchived') : b.pinned !== undefined ? (b.pinned ? 'artifact.pinned' : 'artifact.unpinned') : 'artifact.described', `“${a.title}” was ${b.archived !== undefined ? (b.archived ? 'archived' : 'brought back from the archive') : b.pinned !== undefined ? (b.pinned ? 'pinned' : 'unpinned') : 'described'}`, { data: { artifact: a.id } })
  return bare(a)
})
on('DELETE', '/api/artifacts/:id', (m) => { const i = artifacts.findIndex((a) => a.id === m.groups!.id); if (i < 0) throw Object.assign(new Error('Not found'), { status: 404 }); const [art] = artifacts.splice(i, 1); const sh = shares.findIndex((x) => x.artifact === art.id); if (sh >= 0) shares.splice(sh, 1); delete art.share; const t = { art, trashedAt: iso(0), trashedBy: 'ash' }; artTrash.unshift(t); log('artifact.trashed', `Moved “${art.title}” to the trash`, { data: { artifact: art.id } }); return { ok: true, trashed: { id: art.id, title: art.title, scope: art.scope, versions: art.versions, bytes: art.html.length, trashedAt: t.trashedAt, trashedBy: t.trashedBy } } })
on('POST', '/api/artifacts/:id/versions/:n/restore', (m) => { const a = find(artifacts, m.groups!.id); a.versions++; a.updatedAt = iso(0); log('artifact.updated', `Updated artifact “${a.title}” to v${a.versions}`, { data: { artifact: a.id } }); return bare(a) })
on('GET', '/api/artifacts/:id/source', (m) => { const a = find(artifacts, m.groups!.id); return { id: a.id, version: a.versions, versions: a.versions, kind: a.kind ?? 'html', theme: a.theme, bytes: a.html.length, ...(a.kind === 'composed' ? { spec: { title: a.title, look: a.theme, blocks: [{ type: 'stats', data: a.data?.[0] }, { type: 'text', text: 'One errand finished and waits for your eye. Nothing failed.' }] } } : { html: a.html }) } })
on('GET', '/api/artifacts/:id/data', (m) => ({ datasets: Object.entries(artData[m.groups!.id] ?? {}).map(([name, value]) => ({ name, bytes: JSON.stringify(value).length, ...(Array.isArray(value) ? { rows: value.length } : {}), updatedAt: iso(7) })) }))
on('GET', '/api/artifacts/:id/data/:name', (m) => { const value = artData[m.groups!.id]?.[m.groups!.name]; if (value === undefined) throw Object.assign(new Error('No such dataset.'), { status: 404 }); return { name: m.groups!.name, bytes: JSON.stringify(value).length, updatedAt: iso(7), value } })
on('POST', '/api/artifacts/:id/share/publish', (m) => { const a = find(artifacts, m.groups!.id); const sh = shares.find((x) => x.artifact === a.id); if (!sh || !a.share) throw Object.assign(new Error('This artifact is not shared.'), { status: 404 }); a.share = { ...a.share, version: a.versions, stale: false }; log('artifact.published', `The outside link to “${a.title}” now shows v${a.versions}`, { data: { artifact: a.id, version: a.versions } }); return { ...sh, version: a.versions, stale: false } })
on('GET', '/api/artifacts', (_m, _b, u) => {
  const scope = u.searchParams.get('scope'), q = (u.searchParams.get('q') ?? '').toLowerCase(), tag = u.searchParams.get('tag'), arch = u.searchParams.get('archived') === '1'
  return artifacts.filter((a) => (!scope || a.scope === scope) && (arch || q || !a.archivedAt) && (!tag || a.tags?.includes(tag)))
    .map((a) => ({ a, hay: [a.title, a.summary, ...(a.tags ?? []), a.html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')].join(' · ') }))
    .filter(({ hay }) => !q || q.split(/\s+/).every((w) => hay.toLowerCase().includes(w)))
    .map(({ a, hay }) => { const at = q ? hay.toLowerCase().indexOf(q.split(/\s+/)[0]) : -1; return { ...bare(a), ...(q ? { snippet: (at > 40 ? '…' : '') + hay.slice(Math.max(0, at - 40), at + 100).replace(/\s+/g, ' ').trim() + '…' } : {}) } })
    .sort((x, y) => Number(!!y.pinned) - Number(!!x.pinned))
})
const inbox: Record<string, any[]> = { 'plan-review': [
  { id: 'sub_2', artifact: 'plan-review', data: { order: '3, 1, 2, 4', strike: 'none', remark: 'Do the share links before the theme tokens; I need to send one this week.' }, actor: { kind: 'external', id: 'share:plan-review', name: 'Someone with the share link' }, state: 'waiting', createdAt: iso(55) },
  { id: 'sub_1', artifact: 'plan-review', data: { order: '1, 2, 3, 4', remark: 'Looks right.' }, actor: { kind: 'external', id: 'share:plan-review', name: 'Someone with the share link' }, state: 'approved', createdAt: iso(1300), approvedAt: iso(1280), approvedBy: 'ash', outcome: { kind: 'senior', id: 'senior:miracle', label: 'Woke Senior for miracle' } },
] }
on('GET', '/api/artifacts/:id/inbox', (m) => (inbox[m.groups!.id] ?? []).slice().reverse())
on('POST', '/api/artifacts/:id/inbox/:sub/approve', (m) => { const x = find(inbox[m.groups!.id] ?? [], m.groups!.sub); Object.assign(x, { state: 'approved', approvedAt: iso(0), approvedBy: 'ash', outcome: { kind: 'senior', id: 'senior:miracle', label: 'Woke Senior for miracle' } }); const a = find(artifacts, m.groups!.id); a.inbox = (inbox[a.id] ?? []).filter((y) => y.state === 'waiting').length; log('artifact.submitted', `A submission to “${a.title}” was let in.`, { actor: you, project: 'miracle' }); return x })
const backups = [0, 1, 2, 3].map((d) => ({ name: `miracle-2026-12-${16 - d}-0310.tar.gz`, size: 48_200_000 - d * 1_150_000, when: iso(430 + d * 1440), mirrored: d < 2, encrypted: d < 2 }))
// The Trumpet, automations, and the ear: enough of each for the interface to be walked through.
const trumpet = { publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', subscribed: 1, enabled: true }
on('GET', '/api/trumpet', () => trumpet)
on('POST', '/api/trumpet/subscribe', () => { trumpet.subscribed += 1; log('trumpet.subscribed', 'A browser will be called for decisions.', { actor: you }); return { ok: true, subscribed: trumpet.subscribed } })
on('DELETE', '/api/trumpet/subscribe', () => { trumpet.subscribed = Math.max(0, trumpet.subscribed - 1); return { ok: true, removed: 1, subscribed: trumpet.subscribed } })
on('POST', '/api/trumpet/test', () => ({ ok: true, sent: trumpet.subscribed, failed: 0, removed: 0 }))
const hooks: any[] = [{ id: 'build', name: 'the build server', path: '/hooks/build', createdAt: iso(5000), lastReceived: iso(95), receivedCount: 14 }]
const autos: any[] = [
  { id: 'au_brief', name: 'Morning look at the build', enabled: true, when: { type: 'schedule', at: '07:30', weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] }, then: { do: 'senior', project: 'miracle', message: 'Say in three lines what changed since yesterday and what is stuck.' }, maxPerHour: 6, lastFired: iso(520), fires: 9, createdAt: iso(20000), updatedAt: iso(20000) },
  { id: 'au_fail', name: 'When the build fails', enabled: true, when: { type: 'hook', hook: 'build', event: 'workflow_run' }, then: { do: 'errand', project: 'miracle', title: 'Fix the failing build', brief: 'What happened: {{summary}}. Make the tests pass.' }, maxPerHour: 3, lastFired: iso(95), fires: 2, createdAt: iso(9000), updatedAt: iso(9000) },
  { id: 'au_docs', name: 'Docs changed', enabled: false, when: { type: 'file', project: 'miracle', path: 'docs', glob: '*.md' }, then: { do: 'note', title: 'Docs changed', body: '{{summary}}' }, maxPerHour: 6, fires: 0, createdAt: iso(3000), updatedAt: iso(3000) },
]
const autoEvents = [['hook', 'build', 'workflow_run: "CI" failed on main (run 412).', 95], ['schedule', 'au_brief', 'Morning look at the build came due.', 520], ['file', 'miracle', 'docs/API.md changed.', 760], ['hook', 'build', 'push: 3 commits to main by aschanken.', 1300]].map(([kind, source, summary, m], i) => ({ id: 40 - i, ts: iso(m as number), kind, source, trust: kind === 'hook' ? 'external' : 'system', summary }))
on('GET', '/api/automations', () => autos)
on('POST', '/api/automations', (_m, b) => { const r = { id: 'au_' + Math.random().toString(36).slice(2, 7), enabled: true, maxPerHour: 6, fires: 0, createdAt: iso(0), updatedAt: iso(0), ...b }; autos.push(r); log('automation.created', `A rule was written: ${r.name}.`, { actor: you }); return r })
on('GET', '/api/automations/events', () => autoEvents)
on('GET', '/api/automations/hooks', () => hooks)
on('POST', '/api/automations/hooks', (_m, b) => { const id = (b.name || 'hook').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'hook'; const h = { id, name: b.name || id, path: '/hooks/' + id, createdAt: iso(0), receivedCount: 0 }; hooks.push(h); log('automation.hook.created', `A hook was made: ${h.name}.`, { actor: you }); return { ...h, secret: 'whsec_' + Array.from({ length: 32 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('') } })
on('DELETE', '/api/automations/hooks/:id', (m) => { const i = hooks.findIndex((h) => h.id === m.groups!.id); if (i >= 0) hooks.splice(i, 1); return { ok: true } })
on('PUT', '/api/automations/:id', (m, b) => { const r = find(autos, m.groups!.id); Object.assign(r, b, { updatedAt: iso(0) }); log('automation.updated', `${r.name} was ${r.enabled ? 'turned on' : 'turned off'}.`, { actor: you }); return r })
on('DELETE', '/api/automations/:id', (m) => { const i = autos.findIndex((r) => r.id === m.groups!.id); if (i >= 0) autos.splice(i, 1); log('automation.deleted', 'A rule was removed.', { actor: you }); return { ok: true } })
on('POST', '/api/automations/:id/test', (m) => { const r = find(autos, m.groups!.id); const outside = r.when.type === 'hook' && (r.then.do === 'errand' || r.then.do === 'tool'); return { dryRun: true, rule: r.id, name: r.name, enabled: r.enabled, matched: true, trust: r.when.type === 'hook' ? 'external' : 'system', wouldDo: outside ? 'petition' : r.then.do, description: outside ? 'It would open a card on the Altar asking you whether to start the errand, with “Do nothing” recommended.' : r.then.do === 'senior' ? 'It would wake the Senior with the message.' : r.then.do === 'note' ? 'It would write a note in the inbox.' : `It would ${r.then.do}.`, preview: {}, warnings: r.enabled ? [] : ['The rule is off, so nothing fires until you turn it on.'] } })
on('GET', '/api/whisper', () => ({ available: true, engine: 'binary', summary: 'Using whisper-cli on this machine with the model ggml-base.en.', checks: [{ source: 'whisper.url', ok: false, detail: 'not set' }, { source: 'Talent', ok: false, detail: 'does not offer transcription' }, { source: 'whisper-cli', ok: true, detail: 'found on PATH; ffmpeg found for converting recordings' }] }))
on('POST', '/api/notes/:id+/transcribe', async (m, b) => {
  const n = find(notes, m.groups!.id); await new Promise((r) => setTimeout(r, 1500))
  const file = b.file ?? (n.body.match(/\/api\/notes\/files\/([^)\s]+)/)?.[1] ?? '')
  const done = Array.isArray(n.frontmatter.transcribed) ? (n.frontmatter.transcribed as string[]) : []
  if (!file || done.includes(file)) return { note: n, file, transcript: '', skipped: true }
  const transcript = 'Remember to ask the HVAC people whether the quote covers the attic run, and whether Thursday morning still works.'
  n.body = n.body.replace(new RegExp(`(\\[[^\\]]*\\]\\(/api/notes/files/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\))`), `$1\n> Transcript: ${transcript}`)
  n.frontmatter = { ...n.frontmatter, transcribed: [...done, file] }; n.updatedAt = iso(0); stamp(n)
  log('note.transcribed', `A recording in “${n.title}” was written out.`, { data: { note: n.id } })
  return { note: n, file, transcript, skipped: false }
})
on('POST', '/api/notes/:id+/lookup', async (m, b) => {
  const n = find(notes, m.groups!.id); await new Promise((r) => setTimeout(r, 600))
  const about = (b.text || n.title || '').trim()
  return { summary: `${about}: in the real hub this is the opening of its encyclopedia article, a sentence or two, fetched without any model.`, links: [{ title: about, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(about.replace(/ /g, '_')), source: 'Wikipedia' }, ...(/film|movie|series/i.test(about) ? [{ title: `${about} on IMDb`, url: 'https://www.imdb.com/find/?q=' + encodeURIComponent(about), source: 'IMDb' }] : [])] }
})
on('GET', '/api/backups', () => backups)
on('POST', '/api/backups', async () => { await new Promise((r) => setTimeout(r, 1400)); const d = new Date(); const p2 = (n: number) => String(n).padStart(2, '0'); const b = { name: `miracle-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.tar.gz`, size: 48_900_000, when: iso(0), mirrored: backups[0].mirrored, encrypted: backups[0].encrypted }; backups.unshift(b); log('backup.written', 'A backup was written.', { actor: you }); return b })
on('GET', '/api/plugins', () => plugins)
on('POST', '/api/plugins/:id/:act', (m) => { const p = find(plugins, m.groups!.id); p.enabled = m.groups!.act === 'enable'; log(`plugin.${p.enabled ? 'enabled' : 'disabled'}`, `${p.name} was ${p.enabled ? 'enabled' : 'disabled'}.`, { actor: you }); return p })
const tokens = [{ id: 'pi-hubpc', name: 'pi on hubpc', createdAt: iso(9000), lastUsed: iso(11), revoked: false }, { id: 'agy', name: 'agy', createdAt: iso(8000), lastUsed: iso(6), revoked: false }]
on('GET', '/api/sigil/tokens', () => tokens)
on('POST', '/api/sigil/tokens', (_m, b) => { tokens.push({ id: b.id, name: b.name, createdAt: iso(0), lastUsed: undefined as any, revoked: false }); return { secret: 'mir_' + Math.random().toString(36).slice(2).padEnd(24, 'x') } })
on('DELETE', '/api/sigil/tokens/:id', (m) => { find(tokens, m.groups!.id).revoked = true; return { ok: true } })

// Settings, workers, secrets, version: enough for the page to be tried without a hub.
const def = (key: string, group: string, label: string, description: string, type: T.SettingDef['type'], dflt: T.SettingValue, extra: Partial<T.SettingDef> = {}): T.SettingDef => ({ key, group, label, description, type, default: dflt, ...extra })
const defs: T.SettingDef[] = [
  def('hub.name', 'hub', 'Name of this hub', 'Shown on the sign-in door and in the browser tab.', 'string', 'Miracle'),
  def('sigil.sessionDays', 'sigil', 'Session length', 'How many days a device stays signed in after you last used Miracle on it. Each visit starts the count again.', 'number', 90, { min: 1, max: 365, unit: 'days' }),
  def('hub.look', 'hub', 'Look for new browsers', 'The look a browser gets until the person picks one under Settings, Look: plain, or Miracle\'s own themed look.', 'select', 'plain', { options: [{ value: 'plain', label: 'Plain' }, { value: 'rite', label: 'Miracle\'s own look' }] }),
  def('ophanim.defaultWorker', 'ophanim', 'Default worker', 'Who does an errand when its brief does not say. Automatic takes the first agent that is switched on and installed, one on this machine before a cloud one.', 'select', '', { options: [{ value: '', label: 'Automatic' }, { value: 'hermes', label: 'Hermes (local)' }, { value: 'pi', label: 'pi (local)' }, { value: 'agy', label: 'agy (cloud)' }] }),
  def('ophanim.cloudMax', 'ophanim', 'Cloud workers at once', 'How many hired workers may run side by side. More is faster and spends quota faster.', 'number', 2, { min: 1, max: 6 }),
  def('backup.mirrorDir', 'hub', 'Backup mirror folder', 'A second place each backup is copied to, such as another disk. Empty keeps backups on this machine only.', 'string', '/mnt/vault/miracle'),
  def('backup.keepDaily', 'hub', 'Daily backups kept', 'How many of the most recent daily backups are kept.', 'number', 7, { min: 1, max: 60 }),
  def('trumpet.enabled', 'hub', 'Trumpet: push notifications', 'Send Web Push notifications to your subscribed devices when a Petition asks for your decision.', 'boolean', true),
  def('trumpet.reminders', 'hub', 'Trumpet: note reminders', 'Also send a push notification when a note reminder comes due.', 'boolean', true),
  def('trumpet.quietFrom', 'hub', 'Trumpet: quiet hours from', 'Hour (0–23) when quiet hours begin and pushes are held until morning. Leave empty for no quiet hours.', 'string', '22'),
  def('trumpet.quietTo', 'hub', 'Trumpet: quiet hours until', 'Hour (0–23) when quiet hours end and held decisions are sent as one summary. Leave empty for no quiet hours.', 'string', '7'),
  def('whisper.url', 'orison', 'Transcription: server address', 'Address of a whisper.cpp whisper-server or other OpenAI-compatible /v1/audio/transcriptions endpoint, for example http://127.0.0.1:8178. Leave empty to check Talent or a local whisper binary instead.', 'string', ''),
  def('whisper.bin', 'orison', 'Transcription: whisper binary', 'Path or command name of a local whisper.cpp binary (whisper-cli, whisper-cpp, or main). Leave empty to search PATH automatically.', 'string', ''),
  def('whisper.model', 'orison', 'Transcription: model file', 'Path to a GGML whisper model file (for example ggml-base.en.bin) used by the local whisper binary. Not needed when using a server address.', 'string', '/models/ggml-base.en.bin'),
  def('share.hours', 'epiphany', 'A shared link stays open for', 'Sharing gives one artifact an address outside your tailnet through a Cloudflare tunnel. The link closes by itself after this long; you can extend or close it sooner.', 'number', 24, { min: 1, max: 168, unit: 'hours' }),
  def('share.port', 'epiphany', 'Port your tunnel points at', 'The tunnel\'s hostname must point at http://127.0.0.1:<this port>. Only shared pages are served there, never the hub, and only while a link is open.', 'number', 7446),
  def('share.cloudflared', 'epiphany', 'Where the cloudflared program is', 'Only if cloudflared is installed somewhere unusual: the full path of the program file. Leave empty to use the one on PATH. This is not where the tunnel token goes.', 'string', ''),
  def('epiphany.renderCheck', 'epiphany', 'Check rendered artifacts', 'Open agent-made and gathered artifacts in a headless browser after publishing to catch load errors, blank pages, and horizontal overflow.', 'boolean', true),
  def('choir.cloudDailyUsd', 'choir', 'Daily cloud limit', 'The most the hub may spend on cloud models in one day. When it is reached, cloud models are off until midnight and everything carries on locally.', 'number', 2, { min: 0, max: 100, unit: 'dollars' }),
  def('choir.model.you.small', 'choir', 'Your lane, quick work', '', 'string', 'local'),
  def('choir.model.you.large', 'choir', 'Your lane, heavy work', '', 'string', 'local'),
  def('choir.model.errands.small', 'choir', 'Errands lane, quick work', '', 'string', 'local'),
  def('choir.model.errands.large', 'choir', 'Errands lane, heavy work', '', 'string', FRESH ? 'local' : 'openrouter:deepseek/deepseek-chat'),
  def('choir.fallback.you', 'choir', 'Your lane, when the local engine is away', '', 'string', ''),
  def('choir.fallback.errands', 'choir', 'Errands lane, when the local engine is away', '', 'string', 'openrouter:deepseek/deepseek-chat'),
  def('choir.consult.model', 'choir', 'Second opinion model', '', 'string', ''),
  def('choir.prices', 'choir', 'Price list', 'Dollars per million tokens in and out, per model, as JSON.', 'string', '{}'),
  def('ophanim.worker.hermes.enabled', 'ophanim', 'Hermes', '', 'boolean', true), def('ophanim.worker.pi.enabled', 'ophanim', 'pi', '', 'boolean', true), def('ophanim.worker.agy.enabled', 'ophanim', 'agy', '', 'boolean', true),
  def('ophanim.worker.agy.model', 'ophanim', 'agy model', '', 'string', 'gemini-4-neon-high'),
]
const set: Record<string, T.SettingValue> = {}
const groups = (): T.SettingsGroup[] => [['hub', 'The hub'], ['sigil', 'Sign-in'], ['ophanim', 'Ophanim: workers and errands'], ['orison', 'Orison: notes'], ['epiphany', 'Epiphany: artifacts'], ['choir', 'Choir: models']].map(([id, label]) => ({ id, label, settings: defs.filter((d) => d.group === id).map((d) => ({ ...d, value: set[d.key] ?? d.default, changed: d.key in set })) }))
on('GET', '/api/settings', groups)
on('PATCH', '/api/settings', (_m, b) => { for (const [k, v] of Object.entries(b)) { if (v === null) delete set[k]; else set[k] = v as T.SettingValue } log('settings.changed', 'A setting was changed.', { actor: you }); return groups() })
on('GET', '/api/version', () => ({ version: '0.1.0', commit: 'vision', node: 'v26.0.0', platform: 'a browser tab', startedAt: iso(0), dataDir: '', changelog: '# Changelog\n\n## Unreleased\n\n### Added\n- This is the in-tab vision of Miracle; the real changelog comes from the hub.\n' }) satisfies T.VersionInfo)
// Workers are data: the ones Miracle ships, presets for common ACP agents, and the agents an owner added.
const demoAgents: T.CustomAgent[] = [
  { id: 'house-agent', label: 'House agent', command: '/usr/local/bin/house-agent', args: ['acp', '--cwd', '{worktree}'], where: 'local', stateDirs: ['.config/house-agent'], env: {}, createdAt: iso(4000) },
]
const demoRegistry: Omit<T.RegistryEntry, 'added'>[] = [
  { id: 'codex-acp', name: 'Codex', description: 'OpenAI\'s coding agent, speaking ACP through its adapter.', website: 'https://github.com/zed-industries/codex-acp', version: '0.9.2', launch: { cmd: 'npx', args: ['-y', '@zed-industries/codex-acp'] }, installed: true, agentId: 'codex-acp' },
  { id: 'gemini', name: 'Gemini CLI', description: 'Google\'s open-source terminal agent for Gemini models.', website: 'https://github.com/google-gemini/gemini-cli', version: '0.31.0', launch: { cmd: 'npx', args: ['-y', '@google/gemini-cli', '--experimental-acp'] }, installed: true, agentId: 'gemini-cli' },
  { id: 'goose', name: 'goose', description: 'A local, extensible agent that works with any model provider you give it.', website: 'https://block.github.io/goose/', version: '1.24.0', launch: null, installed: false, agentId: 'goose-acp' },
  { id: 'mistral-vibe', name: 'Mistral Vibe', description: 'Mistral\'s coding assistant for the terminal.', website: 'https://github.com/mistralai/mistral-vibe', version: '2.3.0', launch: { cmd: 'uvx', args: ['mistral-vibe', 'acp'] }, installed: false, agentId: 'mistral-vibe' },
  { id: 'opencode', name: 'OpenCode', description: 'An open-source coding agent that can use many model providers.', website: 'https://opencode.ai', version: '1.2.6', launch: { cmd: 'npx', args: ['-y', 'opencode-ai', 'acp'] }, installed: true, agentId: 'opencode-acp' },
  { id: 'qwen-code', name: 'Qwen Code', description: 'Alibaba\'s terminal agent for Qwen models.', website: 'http://example.invalid/not-https', version: '0.10.1', launch: { cmd: 'npx', args: ['-y', '@qwen-code/qwen-code', '--acp'] }, installed: true, agentId: 'qwen-code' },
]
const demoWorkers = (): T.WorkerInfo[] => {
  const on = (id: string, dflt: boolean) => (set[`ophanim.worker.${id}.enabled`] ?? dflt) === true
  const list: T.WorkerInfo[] = [
    { id: 'hermes', label: 'Hermes', where: 'local', installed: true, version: 'v1.0.8', models: ['qwen4-35b-a3b'], enabled: on('hermes', true), note: 'Runs on the local model.' },
    { id: 'pi', label: 'pi', where: 'local', installed: true, version: '0.9', models: ['qwen4-35b-a3b'], enabled: on('pi', true), note: 'Runs on the local model.' },
    { id: 'agy', label: 'agy', where: 'cloud', installed: true, version: '1.5.31', models: ['gemini-4-neon-high'], enabled: on('agy', true) },
    { id: 'claude', label: 'Claude Code', where: 'cloud', installed: false, models: [], enabled: false, note: 'Claude Code is not installed on this machine.' },
    { id: 'codex', label: 'Codex', where: 'cloud', installed: true, version: '0.9.2', models: [], enabled: on('codex', true), preset: true, command: 'codex-acp', note: 'Uses your own OpenAI account.' },
    { id: 'gemini', label: 'Gemini CLI', where: 'cloud', installed: false, models: [], enabled: false, preset: true, command: 'gemini --experimental-acp' },
    { id: 'opencode', label: 'OpenCode', where: 'cloud', installed: false, models: [], enabled: false, preset: true, command: 'opencode acp' },
    { id: 'goose', label: 'goose', where: 'cloud', installed: false, models: [], enabled: false, preset: true, command: 'goose acp' },
    ...demoAgents.map((a): T.WorkerInfo => ({ id: a.id, label: a.label, where: a.where, installed: a.command.startsWith('/') || a.command === 'npx', models: [], enabled: on(a.id, false), custom: true, command: [a.command, ...a.args].join(' ') })),
  ]
  const usable = list.filter((w) => w.enabled && w.installed)
  const chosen = String(set['ophanim.defaultWorker'] ?? '')
  const pick = usable.find((w) => w.id === chosen) ?? usable.find((w) => w.where === 'local') ?? usable[0]
  return list.map((w) => ({ ...w, ...(pick && w.id === pick.id ? { isDefault: true } : {}) }))
}
on('GET', '/api/workers', () => demoWorkers())
on('GET', '/api/workers/agents', () => demoAgents)
on('GET', '/api/workers/registry', async () => { await wait(500); return { entries: demoRegistry.map((e) => ({ ...e, added: demoAgents.some((a) => a.id === e.agentId) })) } satisfies T.RegistryList })
on('PUT', '/api/workers/agents/:id', (m, b) => {
  const id = decodeURIComponent(m.groups!.id)
  const refuse = (msg: string) => { throw Object.assign(new Error(msg), { status: 400 }) }
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) refuse('An agent\'s short name is lowercase letters, digits, - or _, at most 32.')
  if (demoWorkers().some((w) => w.id === id && !w.custom)) refuse(`"${id}" is one of the agents Miracle ships. Pick another short name.`)
  const command = String(b.command ?? '').trim()
  if (!command || (command.includes('/') && !command.startsWith('/')) || /\s/.test(command)) refuse('The command is a program\'s name, or its full path starting with /.')
  const was = demoAgents.find((a) => a.id === id)
  const agent: T.CustomAgent = { id, label: String(b.label ?? '').trim() || id, command, args: Array.isArray(b.args) ? b.args.map(String) : [], where: b.where === 'local' ? 'local' : 'cloud', stateDirs: Array.isArray(b.stateDirs) ? b.stateDirs.map(String) : [], env: b.env && typeof b.env === 'object' ? b.env : {}, ...(b.from_registry ? { from_registry: String(b.from_registry) } : {}), createdAt: was?.createdAt ?? iso(0) }
  if (was) demoAgents[demoAgents.indexOf(was)] = agent; else demoAgents.push(agent)
  log(was ? 'ophanim.agent.changed' : 'ophanim.agent.added', `The agent ${agent.label} was ${was ? 'changed' : 'added'}.`, { actor: you })
  return agent
})
on('DELETE', '/api/workers/agents/:id', (m) => { const a = find(demoAgents, m.groups!.id); demoAgents.splice(demoAgents.indexOf(a), 1); delete set[`ophanim.worker.${a.id}.enabled`]; log('ophanim.agent.removed', `The agent ${a.label} was removed.`, { actor: you }); return { ok: true } })
const cloudKeys = ['deepseek']
on('GET', '/api/choir/seraph/providers', () => ({ admin: true, providers: ['anthropic', 'deepseek', 'opencode', 'openrouter'].map((id) => ({ id, key: cloudKeys.includes(id) ? '…a1b2' : null })) }))
const demoSeraph = () => demoSources.find((x) => x.kind === 'seraph')
on('PUT', '/api/choir/seraph/token', () => { const x = demoSeraph(); if (x) x.key = true; return { ok: true } })
on('DELETE', '/api/choir/seraph/token', () => { const x = demoSeraph(); if (x) x.key = false; return { ok: true } })
on('POST', '/api/choir/probe', () => choirNow())
on('PUT', '/api/choir/seraph/keys/:provider', (m) => { if (!cloudKeys.includes(m.groups!.provider)) cloudKeys.push(m.groups!.provider); return { ok: true, provider: m.groups!.provider } })
on('DELETE', '/api/choir/seraph/keys/:provider', (m) => { const i = cloudKeys.indexOf(m.groups!.provider); if (i >= 0) cloudKeys.splice(i, 1); return { ok: true } })
on('PUT', '/api/choir/seraph/models/:id', (m) => ({ ok: true, id: m.groups!.id }))
on('DELETE', '/api/choir/seraph/models/:id', (m) => ({ ok: true, id: m.groups!.id }))
// Model sources. What "Look on this machine" would find here: the Ollama already added, and an LM Studio that is not.
const demoFound = [
  { id: 'ollama', label: 'Ollama', kind: 'openai' as const, url: 'http://127.0.0.1:11434', models: ['qwen3:14b', 'gemma3:4b', 'llama3.2:3b'] },
  { id: 'lmstudio', label: 'LM Studio', kind: 'openai' as const, url: 'http://127.0.0.1:1234', models: ['mistral-small-3.2', 'phi-4-mini'] },
]
const isLocalUrl = (url: string) => /^https?:\/\/(127\.|localhost|10\.|192\.168\.|\[::1\]|[^./]+(:\d+)?(\/|$)|[^/]*\.(local|lan|ts\.net))/i.test(url)
on('GET', '/api/choir/sources', () => ({ sources: choirNow().sources ?? [] }))
on('GET', '/api/choir/sources/detect', async () => { await wait(700); return { found: demoFound.map((f) => ({ ...f, added: demoSources.some((x) => x.url.replace(/\/+$/, '') === f.url) })) } })
on('PUT', '/api/choir/sources/:id/key', (m, b) => { const x = find(demoSources, m.groups!.id); x.key = Boolean(String(b.key ?? '').trim()); if (x.where === 'cloud') x.reachable = x.key; log(x.key ? 'models.key.set' : 'models.key.deleted', x.key ? `A key for ${x.label} was sealed in the Ark.` : `The key for ${x.label} was removed.`, { actor: you }); return { ok: true } })
on('POST', '/api/choir/sources/:id/test', async (m) => {
  const x = find(demoSources, m.groups!.id); await wait(900)
  if (!x.reachable) return { ok: false, message: x.error ?? 'No answer.' }
  return { ok: true, model: x.kind === 'seraph' ? 'local' : x.model || x.list[0]?.[0], reply: 'Ready when you are.', models: x.list.length }
})
on('PUT', '/api/choir/sources/:id', (m, b) => {
  const id = m.groups!.id.toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw Object.assign(new Error('A source name is a short word of letters, digits, - or _.'), { status: 400 })
  let x = demoSources.find((y) => y.id === id)
  const fresh = !x
  if (!x) { x = { id, kind: b.kind === 'seraph' ? 'seraph' : 'openai', label: id, url: '', where: 'local', key: false, reachable: true, models: 0, list: [] }; demoSources.push(x) }
  if (typeof b.label === 'string' && b.label.trim()) x.label = b.label.trim()
  if (typeof b.url === 'string') x.url = b.url.trim()
  if (!/^https?:\/\/\S+$/i.test(x.url)) { if (fresh) demoSources.pop(); throw Object.assign(new Error('The address starts with http:// or https://.'), { status: 400 }) }
  if (b.where === 'local' || b.where === 'cloud') { x.where = b.where; x.whereSet = true } else if (b.where === 'auto' || b.where === null || fresh) { x.where = x.kind === 'seraph' || isLocalUrl(x.url) ? 'local' : 'cloud'; delete x.whereSet }
  if (typeof b.model === 'string') { if (b.model.trim()) x.model = b.model.trim(); else delete x.model }
  if (typeof b.key === 'string' && b.key.trim()) x.key = true
  if (fresh) {
    x.list = (demoFound.find((f) => f.url === x!.url.replace(/\/+$/, ''))?.models ?? (x.kind === 'seraph' ? [] : ['gpt-5-mini', 'gpt-5'])).map((n) => [n, n])
    // A cloud server with no key is refused, as a real one would refuse.
    if (x.where === 'cloud' && !x.key) { x.reachable = false; x.error = '401: this server wants a key.' }
  }
  if (x.key && x.error?.startsWith('401')) { x.reachable = true; delete x.error }
  log(fresh ? 'models.source.added' : 'models.source.changed', `${x.label} was ${fresh ? 'added' : 'changed'} as a model source.`, { actor: you })
  return { ok: true, source: choirNow().sources!.find((y) => y.id === id) }
})
on('DELETE', '/api/choir/sources/:id', (m) => { const x = find(demoSources, m.groups!.id); demoSources.splice(demoSources.indexOf(x), 1); log('models.source.removed', `${x.label} is no longer a model source.`, { actor: you }); return { ok: true } })
const dayOf = (back: number) => new Date(Date.now() - back * 864e5).toISOString().slice(0, 10)
on('GET', '/api/choir/spend', (_m, _b, u) => { const days = Number(u.searchParams.get('days') ?? 7); const limit = Number(set['choir.cloudDailyUsd'] ?? 2); const totals = [0, 1, 2, 4].filter((d) => d < days).map((d) => ({ day: dayOf(d), provider: 'openrouter', model: 'deepseek/deepseek-chat', calls: 9 + d * 4, tokensIn: 84000 + d * 21000, tokensOut: 9100 + d * 2000, costUsd: [1.74, 0.62, 1.1, 0.31][Math.min(d, 3)] })); return { days, todayUsd: 1.74, limitUsd: limit, fuseBlown: 1.74 >= limit, totalUsd: totals.reduce((a, t) => a + t.costUsd, 0), totals } })
const costs = (project?: string, days = 30) => {
  const list = errands.filter((e) => !project || e.project === project)
  const line = (tokens: number, minutes: number, cloudUsd = 0) => ({ calls: Math.round(tokens / 9000), tokensIn: Math.round(tokens * 0.86), tokensOut: Math.round(tokens * 0.14), tokens, cloudUsd, minutes })
  const byDay = Array.from({ length: Math.min(days, 14) }, (_x, i) => ({ day: dayOf(Math.min(days, 14) - 1 - i), ...line([0, 42000, 0, 118000, 96000, 20000, 0, 0, 61000, 140000, 212000, 33000, 51000, 96000][i] ?? 0, 12 + i * 2, i % 5 === 4 ? 0.62 : 0) }))
  const total = line(list.reduce((a, e) => a + e.spent.tokens, 0), list.reduce((a, e) => a + e.spent.minutes, 0), 3.77)
  const local = list.filter((e) => e.worker === 'hermes').reduce((a, e) => a + e.spent.tokens, 0)
  return { project, days, since: new Date(Date.now() - days * 864e5).toISOString(), pricing: 'known', total, byDay,
    byWorker: ['hermes', 'agy'].map((w) => { const mine = list.filter((e) => e.worker === w); return { worker: w, where: w === 'hermes' ? 'local' : 'cloud', errands: mine.length, ...line(mine.reduce((a, e) => a + e.spent.tokens, 0), mine.reduce((a, e) => a + e.spent.minutes, 0), w === 'hermes' ? 0 : 3.77) } }).filter((w) => w.errands),
    byErrand: list.filter((e) => e.spent.tokens).map((e) => ({ errand: e.id, project: e.project, title: e.title, worker: e.worker, tokens: e.spent.tokens, cloudUsd: e.worker === 'hermes' ? 0 : 3.77, minutes: e.spent.minutes, budget: e.budget })).sort((a, b) => b.tokens - a.tokens),
    local: { calls: Math.round(local / 9000), tokens: local }, ...(project ? {} : { byProject: projects.map((p) => ({ project: p.id, ...line(errands.filter((e) => e.project === p.id).reduce((a, e) => a + e.spent.tokens, 0), errands.filter((e) => e.project === p.id).reduce((a, e) => a + e.spent.minutes, 0), p.id === 'miracle' ? 3.77 : 0) })).filter((p) => p.tokens) }) }
}
on('GET', '/api/costs', (_m, _b, u) => costs(undefined, Number(u.searchParams.get('days') ?? 30)))
on('GET', '/api/projects/:id/costs', (m, _b, u) => costs(m.groups!.id, Number(u.searchParams.get('days') ?? 30)))
const shelves: Shelf[] = [
  { id: 'llama-cpp', title: 'llama.cpp', source: { kind: 'git', url: 'https://github.com/ggml-org/llama.cpp.git', paths: ['docs', 'tools/server/README.md'] }, versionCommand: ['llama-server', '--version'], refTemplate: 'b{version}', enabled: true, fetched: true, commit: '8f2c1e07aa41', fetchedAt: iso(4300), fetchedVersion: '6102', installedVersion: '6240', effectiveVersion: '6102' },
  { id: 'comfyui', title: 'ComfyUI', source: { kind: 'git', url: 'https://github.com/Comfy-Org/docs.git', paths: ['.'] }, enabled: false, fetched: false },
]
on('GET', '/api/library/shelves', () => shelves)
on('PUT', '/api/library/shelves', (_m, b) => { const next = (b.shelves ?? b) as Shelf[]; shelves.splice(0, shelves.length, ...next.map((x) => ({ fetched: false, ...shelves.find((y) => y.id === x.id), ...x }))); return shelves })
on('POST', '/api/library/shelves/:id/fetch', async (m) => { const x = find(shelves, m.groups!.id); await new Promise((r) => setTimeout(r, 900)); Object.assign(x, { enabled: true, fetched: true, commit: 'c41d07e9b2f0', fetchedAt: iso(0), fetchedVersion: x.installedVersion, effectiveVersion: x.installedVersion }); return { shelf: x, commit: x.commit, version: x.fetchedVersion, docs: 86 } })
on('GET', '/api/artifacts/:id/versions', (m) => { const a = find(artifacts, m.groups!.id); return Array.from({ length: a.versions }, (_x, i) => ({ n: a.versions - i, at: iso(1400 + i * 1500), by: i % 2 ? 'Senior of Miracle' : 'pi', note: i === a.versions - 1 ? 'first draft' : i === 0 ? 'adds the cloud column' : undefined, bytes: 18200 - i * 900 })) })
on('POST', '/api/vigil/findings/:id/apply-draft', (m) => { const f = find(vigil.findings, m.groups!.id); vigil.findings = vigil.findings.filter((x) => x !== f); log('vigil.draft.applied', `A drafted rewrite was written into ${f.draft?.path}.`, { actor: you }); return { ok: true, path: f.draft?.path, project: f.project, view: vigil } })
on('POST', '/api/projects/:id/plan/merge', (m, b) => {
  const keep = find(plan, b.keep); const gone = (b.merge as string[]).map((x) => find(plan, x))
  if (!b.force && gone.some((n) => n.errand && errands.find((e) => e.id === n.errand)?.state === 'working')) throw Object.assign(new Error('An errand is running on one of these rungs.'), { status: 409 })
  let specsMoved = 0
  for (const n of gone) { for (const ref of n.specs) if (!keep.specs.includes(ref)) { keep.specs.push(ref); specsMoved++ } keep.body = `${keep.body ?? ''}\n\n## Merged from\n- ${n.id} ${n.title}`.trim(); plan.splice(plan.indexOf(n), 1); folded.push({ ...n, status: 'merged', mergedInto: keep.id, mergedAt: iso(0) }) }
  for (const sp of specs) for (const mu of sp.musts) mu.claimedBy = plan.filter((x) => x.specs.includes(`${sp.id}#${mu.id}`)).map((x) => x.id)
  log('plan.node.merged', `Rung ${gone.map((n) => n.id).join(', ')} was folded into ${keep.id}.`, { project: m.groups!.id, actor: you })
  return { keep, merged: gone, moved: { children: 0, links: 0, errands: gone.filter((n) => n.errand).length, specs: specsMoved, notes: 0 } }
})
on('POST', '/api/conversations/:conv/speech', () => { throw Object.assign(new Error('The picture has no ears: there is no hub here to write down what you say.'), { status: 503 }) })
on('GET', '/api/conversations/:conv/messages/:id/speech-text', (m) => { const msg = (convs[decodeURIComponent(m.groups!.conv)] ?? []).find((x) => String(x.id) === m.groups!.id); return { id: Number(m.groups!.id), conv: m.groups!.conv, text: (msg?.text ?? '').replace(/[#*`_>]/g, '') } })
const arkNames: { scope: string; name: string; updatedAt?: string }[] = [{ scope: 'talent', name: 'TALENT_TOKEN', updatedAt: iso(4000) }]
on('GET', '/api/ark', () => arkNames)
on('PUT', '/api/ark/:scope/:name', (m) => { const { scope, name } = m.groups!; if (!arkNames.some((n) => n.scope === scope && n.name === name)) arkNames.push({ scope, name, updatedAt: iso(0) }); return { ok: true } })
on('DELETE', '/api/ark/:scope/:name', (m) => { const i = arkNames.findIndex((n) => n.scope === m.groups!.scope && n.name === m.groups!.name); if (i >= 0) arkNames.splice(i, 1); return { ok: true } })

// The Vigil, as it might look after a night.
const office = (id: string, label: string, description: string, everyHours: number, needsModel: boolean, summary?: string, mins = 400): T.OfficeInfo => ({ id, label, description, everyHours, needsModel, enabled: true, lastRun: summary ? { id: 'r-' + id, office: id, startedAt: iso(mins), endedAt: iso(mins - 2), outcome: 'done', summary, tokens: needsModel ? 4200 : 0 } : undefined, nextDue: iso(mins - everyHours * 60) })
const vigil: T.VigilView = {
  status: { enabled: true, idle: false, waitingOn: ['You were here 0 min ago; it waits for 15 quiet minutes.'], quietMinutes: 0, gpu: 3, spentMinutes: 38, maxMinutes: 120 },
  offices: [
    office('housekeeping', 'Housekeeping', 'Backs up the database, compacts it, clears expired sign-ins and finished worktrees, and refreshes the library index.', 24, false, 'Backed up the database, cleared 2 expired sign-ins, refreshed the library index.'),
    office('ladder', 'Keeping the Ladder', 'Walks every project: work that failed or is stuck, reviews and petitions left waiting. On a project set to Vigil, it sends the next ready rung to the local worker.', 3, false, '2 things need you; sent 1 rung to the local worker.', 190),
    office('second-look', 'A second look', 'Reads the changes of every errand waiting for your review and notes what deserves a careful eye before you approve.', 2, true, 'Read 2 finished errands; 1 deserves a careful look.', 170),
    office('inbox', 'Sorting the inbox', 'Suggests where each inbox note belongs. It never moves, sends or deletes a note.', 6, true, 'Suggested a place for 3 inbox notes.', 300),
    office('chronicle', 'The chronicle', 'Writes a short dated account of what was done, decided and left open on each project that moved.', 24, true, 'Wrote the chronicle for 2 projects.', 320),
    office('docs', 'Documentation that fell behind', 'Proposes a rung when a project\'s documents have fallen behind its code. It never edits the repository.', 72, true),
    office('counsel', 'Counsel', 'Proposes up to three next moves per project, each ready to become a rung with one press.', 24, true, 'Offered 3 next moves.', 280),
    office('seals', 'Do the seals still hold', 'Runs the check of recently finished rungs again and tells you if work that once passed has since broken.', 24, false),
    office('brief', 'The morning brief', 'One short page for the morning: what happened, what the Vigil found, and what is waiting on you.', 20, true, 'Wrote the morning brief.', 120),
  ],
  runs: [], findings: [
    { id: 'f1', office: 'second-look', kind: 'risk', title: 'Add the token route: medium risk before you approve', body: 'The route works, but it is not behind the owner check.\n\n**Look at**\n- `server/host/tokens.ts` mounts `POST /api/sigil/tokens` without `requireYou`.\n\n**Ask**\n- Should a member be able to issue agent tokens?', project: 'miracle', errand: errands[0]?.id, createdAt: iso(170) },
    { id: 'f2', office: 'counsel', kind: 'counsel', title: 'Miracle: prove a restore from backup', body: 'Backups are written every night and nobody has restored one. A backup that has never been restored is a hope, not a backup.', project: 'miracle', rung: { title: 'Prove a restore from backup', outcome: 'A fresh hub started from last night\'s snapshot shows the same notes and plan.' }, createdAt: iso(280) },
    { id: 'f4', office: 'docs', kind: 'docs', title: 'Miracle: docs/API.md still says seals have no second reader', body: 'The code now adds a `verifier` to every seal, and `docs/API.md` describes the seal without it.', project: 'miracle', rung: { title: 'Bring docs/API.md up to date with the verifier', outcome: 'The Seal section of docs/API.md describes the verifier fields.' }, draft: { path: 'docs/API.md', section: 'Seal', oldText: 'A Seal records the check that ran, a summary of the diff and a verdict.', newText: 'A Seal records the check that ran, a summary of the diff and a verdict. When a second reader is set, it also carries `verifier`: that reader\'s own verdict, its reasons, and each done-when it found unmet.' }, createdAt: iso(260) },
    { id: 'f3', office: 'ladder', kind: 'stalled', title: 'Trumpet push has waited 19 hours for review', body: '**Trumpet push** finished and is waiting for you to approve or reject it. Until then nothing that waits behind it can start.', project: 'miracle', createdAt: iso(190) },
  ],
}
vigil.runs = vigil.offices.flatMap((o) => (o.lastRun ? [o.lastRun] : [])).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
on('GET', '/api/vigil', () => vigil)
on('POST', '/api/vigil/pause', (_m, b) => { vigil.status.pausedUntil = b.hours ? new Date(Date.now() + b.hours * 3600_000).toISOString() : undefined; return vigil })
on('POST', '/api/vigil/offices/:id/run', (m) => { const o = find(vigil.offices, m.groups!.id); vigil.status.running = { office: o.id, label: o.label, since: iso(0) }; setTimeout(() => { vigil.status.running = undefined; log('vigil.office.done', `${o.label}: done.`) }, 2500); log('vigil.office.began', `The Vigil began ${o.label}.`); return vigil })
on('POST', '/api/vigil/findings/:id/dismiss', (m) => { vigil.findings = vigil.findings.filter((f) => f.id !== m.groups!.id); return vigil })
on('POST', '/api/vigil/findings/:id/rung', (m) => { vigil.findings = vigil.findings.filter((f) => f.id !== m.groups!.id); return { view: vigil } })
on('GET', '/api/auth/tokens', () => [])
on('GET', '/api/artifacts/people', () => [{ username: 'wren', name: 'Wren' }])
on('GET', '/api/library/docs/:id/marginalia', () => [])

const demoHearth: T.HearthView = {
  people: [
    { username: 'ash', name: 'Ash', role: 'owner', color: 'gilt', statusText: 'In the workshop', lastSeen: iso(1), online: true },
    { username: 'wren', name: 'Wren', role: 'member', color: 'ember', statusText: 'Reading on the porch', lastSeen: iso(4), online: true },
  ],
  asks: [
    { id: 'ha_1', kind: 'concord', from: 'wren', fromName: 'Wren', to: 'ash', toName: 'Ash', participants: ['wren', 'ash'], question: 'Where should we go for dinner Friday?', options: ['Thai on Elm', 'Wood-fired pizza', 'Stay in & cook risotto'], state: 'open', voted: ['wren'], createdAt: iso(25) },
    { id: 'ha_2', kind: 'concord', from: 'ash', fromName: 'Ash', to: 'wren', toName: 'Wren', participants: ['ash', 'wren'], question: 'Sunday afternoon film?', options: ['The Red Shoes', 'Stalker', 'My Neighbor Totoro'], state: 'sealed', voted: ['ash', 'wren'], votes: { ash: { primary: 1, also: [], at: iso(90) }, wren: { primary: 0, also: [], at: iso(85) } }, outcome: { kind: 'split', summary: 'Split down the middle — Ash chose Stalker and Wren chose The Red Shoes.' }, createdAt: iso(110), sealedAt: iso(85) },
  ],
  parcels: [
    { id: 'hp_1', from: 'wren', fromName: 'Wren', to: 'ash', toName: 'Ash', kind: 'letter', title: 'For when you finish the seal rung', locked: false, createdAt: iso(40) },
  ],
  lists: [
    { id: 'hl_1', title: 'Saturday market', createdBy: 'wren', updatedAt: iso(20), items: [
      { id: 'hi_1', text: 'Sourdough loaf', addedBy: 'wren', addedByName: 'Wren', done: false, createdAt: iso(120) },
      { id: 'hi_2', text: 'Meyer lemons', addedBy: 'ash', addedByName: 'Ash', done: true, doneBy: 'wren', doneByName: 'Wren', doneAt: iso(20), createdAt: iso(200) },
    ] },
  ],
  turns: [
    { id: 'ht_1', title: 'Coffee in the morning', nextUp: 'ash', nextUpName: 'Ash', lastBy: 'wren', lastByName: 'Wren', lastAt: iso(600), counts: { ash: 7, wren: 7 }, history: [], updatedAt: iso(600) },
  ],
  sparks: [],
  sharedNotes: [],
  sharedArtifacts: [],
}
on('GET', '/api/hearth', () => demoHearth)
on('POST', '/api/hearth/asks/:id/salon', async (m) => {
  const a = find(demoHearth.asks, m.groups!.id) as any
  await new Promise((r) => setTimeout(r, 900))
  a.salon = {
    cast: [{ id: 'colette', name: 'Colette' }, { id: 'tarkovsky', name: 'Andrei Tarkovsky' }, { id: 'montaigne', name: 'Michel de Montaigne' }],
    headline: 'Crimson slippers before damp concrete, with tea between.',
    verdict: 'The Salon observes that three hours of drenched Zone contemplation after lunch risks mutual torpor, whereas Technicolor ballet leaves the evening intact. Watch The Red Shoes today; save Stalker for the next rainstorm.',
    quote: 'In marriage, yield first to colour, and keep melancholy for Tuesday. — Colette',
    at: iso(0),
  }
  log('hearth.salon', `The Salon rendered its verdict on “${a.question}”.`, { actor: you })
  return a
})
on('POST', '/api/hearth/asks/:id/draw', (m) => {
  const a = find(demoHearth.asks, m.groups!.id)
  const winner = Math.floor(Math.random() * a.options.length)
  a.chosen = winner
  a.outcome = { kind: 'drawn', winner, label: a.options[winner], summary: `The lot fell on ${a.options[winner]}.`, drewLots: true }
  return a
})

// Demo Talent control plane, circuits, drafter, forum, conductor, illustrate & workbench scan
let demoStandby = false
let demoTalentActive = true
let demoLlamaRunning = true
const demoDoctorFinding: T.VigilFinding = {
  id: 'doctor:kv-spill', office: 'doctor', kind: 'machine',
  title: 'Talent Doctor: KV cache spilling 640 MiB over optimal VRAM line',
  body: 'Running `qwen4-35b-a3b` at 65,536 context leaves 640 MiB in shared host memory. Fitting context to free VRAM will keep generation at full speed.',
  createdAt: iso(45),
}
vigil.findings.unshift(demoDoctorFinding)
let demoDoctorFixes = [
  { findingId: 'doctor:kv-spill', id: 'kv-spill', title: demoDoctorFinding.title, severity: 'warn', action: 'llama.fitContext', label: 'Fit context to free VRAM' },
]
on('GET', '/api/talent', () => ({
  up: demoTalentActive,
  ok: demoTalentActive && demoLlamaRunning && !demoStandby,
  model: demoTalentActive && demoLlamaRunning && !demoStandby ? 'qwen4-35b-a3b' : undefined,
  decide: 'local',
}))
on('GET', '/api/talent/control', () => ({
  up: demoTalentActive,
  ok: demoTalentActive && demoLlamaRunning && !demoStandby,
  local: {
    engine: 'llama.cpp',
    profile: demoStandby ? 'standby' : demoLlamaRunning ? 'qwen4-35b-a3b' : undefined,
    vision: demoLlamaRunning && !demoStandby,
    parallel: 2,
    ctxSize: 65536,
    blocked: demoStandby ? 'standby' as const : !demoLlamaRunning ? 'down' as const : undefined,
    tokPerSec: demoStandby || !demoLlamaRunning ? 0 : 54.8,
    vramUsedMiB: demoStandby || !demoLlamaRunning ? 410 : 18640,
    vramTotalMiB: 24576,
    vramSpill: demoLlamaRunning && !demoStandby && demoDoctorFixes.length > 0 ? 'warn' : undefined,
    standby: demoStandby,
    comfyHoldsGpu: false,
  },
  lease: demoStandby ? null : { holder: 'miracle:errands', profile: 'qwen4-35b-a3b', expiresAt: later(0.5) },
  pathways: {
    claude: { preferred: 'sub', live: 'sub', fiveHourPct: 34, sevenDayPct: 58, resetAt: later(3), apiCreditUsd: 18.4, tripped: false },
    deepseek: { order: 'direct → openrouter', live: 'direct', balance: '$12.80' },
    openrouter: { remainingUsd: 24.5 },
    grok: { signedIn: true, runsToday: 3 },
    antigravity: { signedIn: true, runsToday: 7 },
  },
  doctorFixes: demoDoctorFixes,
}))
on('POST', '/api/talent/standby', (_m, b) => {
  demoStandby = !!b.enabled
  vigil.status.pausedUntil = demoStandby ? later(Number(b.pauseHours) || 4) : undefined
  const summary = demoStandby ? 'Gaming Standby engaged: llama.cpp unloaded and Vigil paused.' : 'Gaming Standby lifted: Qwen 4 ready and Vigil resumed.'
  log('talent.standby', summary, { actor: you })
  return { standby: demoStandby, vigilPaused: demoStandby, summary }
})
on('POST', '/api/talent/doctor/fix', async (_m, b) => {
  await new Promise((r) => setTimeout(r, 700))
  demoDoctorFixes = demoDoctorFixes.filter((f) => f.action !== b.action && f.findingId !== b.findingId)
  if (b.findingId) vigil.findings = vigil.findings.filter((f) => f.id !== b.findingId)
  const summary = `Applied Talent remedy (${b.action}): KV window fitted cleanly into 24 GiB VRAM.`
  log('talent.doctor.fixed', summary, { actor: you })
  return { ok: true, summary }
})

const demoCircuits: Record<string, { slug: string; name: string; description: string; blocks: number; edges: number; file: string; updatedAt: string; yaml: string }[]> = {
  miracle: [
    { slug: 'verify-and-polish', name: 'Verify & Polish Loop', description: 'Local Qwen 4 implementer paired with visual seal verifier and human gate.', blocks: 3, edges: 3, file: '.project/circuits/verify-and-polish.yaml', updatedAt: iso(120), yaml: 'name: Verify & Polish Loop\ndescription: Local Qwen 4 implementer paired with visual seal verifier and human gate.\nblocks:\n  - id: build\n    kind: agent\n    role: implementer\n  - id: verify\n    kind: verify\n  - id: gate\n    kind: HUMAN\nedges:\n  - from: build\n    to: verify\n  - from: verify\n    to: gate\n' },
  ],
}
const demoCircuitRuns: any[] = [
  { id: 'cr_1', project: 'miracle', slug: 'verify-and-polish', talentSession: 'dyn-881', artifactId: 'cost-week', state: 'running', round: 2, maxRounds: 4, spendUsd: 0.12, startedAt: iso(18), updatedAt: iso(2) },
]
on('GET', '/api/projects/:id/circuits', (m) => ({
  circuits: (demoCircuits[m.groups!.id] ?? []).map(({ yaml: _y, ...c }) => c),
  runs: demoCircuitRuns.filter((r) => r.project === m.groups!.id),
}))
on('PUT', '/api/projects/:id/circuits/:slug', (m, b) => {
  const pid = m.groups!.id, slug = m.groups!.slug, yaml = String(b.yaml ?? '')
  const list = (demoCircuits[pid] ??= [])
  const nameMatch = /^name:\s*(.+)$/m.exec(yaml)
  const descMatch = /^description:\s*(.+)$/m.exec(yaml)
  const existing = list.find((c) => c.slug === slug)
  const entry = {
    slug,
    name: nameMatch?.[1]?.trim() || slug,
    description: descMatch?.[1]?.trim() || 'Versioned Dynamo circuit',
    blocks: Math.max(1, (yaml.match(/-\s+id:/g) ?? []).length || 3),
    edges: Math.max(1, (yaml.match(/-\s+from:/g) ?? []).length || 2),
    file: `.project/circuits/${slug}.yaml`,
    updatedAt: iso(0),
    yaml,
  }
  if (existing) Object.assign(existing, entry); else list.push(entry)
  log('circuit.saved', `Saved circuit ${slug} on ${pid}.`, { project: pid, actor: you })
  return { slug, file: entry.file }
})
on('POST', '/api/projects/:id/circuits/:slug/run', (m, b) => {
  const pid = m.groups!.id, slug = m.groups!.slug
  const artId = `obs-${slug}-${++seq}`
  artifacts.unshift({ id: artId, title: `Observatory: ${slug}`, scope: pid, capabilities: ['live'], versions: 1, updatedAt: iso(0), inbox: 0, html: artHtml(`Dynamo Observatory · ${slug}`, '<p>Circuit lap <b>1</b> in progress on Qwen 4.</p>') })
  const run = { id: 'cr_' + seq, project: pid, slug, talentSession: 'dyn-' + seq, artifactId: artId, state: 'running', round: 1, maxRounds: Number(b.maxRounds) || 4, spendUsd: 0, startedAt: iso(0), updatedAt: iso(0) }
  demoCircuitRuns.unshift(run)
  log('circuit.started', `Started circuit ${slug} (${run.maxRounds} laps).`, { project: pid, actor: you })
  return run
})
on('POST', '/api/talent/circuits/runs/:runId/stop', (m) => {
  const r = demoCircuitRuns.find((x) => x.id === m.groups!.runId)
  if (r) { r.state = 'stopped'; r.updatedAt = iso(0) }
  log('circuit.stopped', `Stopped circuit run ${m.groups!.runId}.`, { actor: you })
  return { ok: true }
})
on('POST', '/api/talent/forum/convene', async (_m, b) => {
  await new Promise((r) => setTimeout(r, 950))
  const out = {
    session: 'forum-' + (++seq),
    cast: [{ id: 'edsger', name: 'Edsger Dijkstra' }, { id: 'barbara', name: 'Barbara Liskov' }, { id: 'vitruvius', name: 'Vitruvius' }],
    headline: `Keep the boundary strict on “${String(b.topic).slice(0, 48)}”`,
    summary: 'The bench agrees that protocol files in .project/ should remain human-readable truth, while database tables stay disposable caches.',
    agreements: ['Keep .project/ markdown and YAML authoritative (PFMB).', 'Fail gracefully whenever an auxiliary daemon is asleep.'],
    disputes: ['Dijkstra argues for refusing unverified runs outright; Vitruvius prefers sealing with an explicit doubt mark so human judgment stays final.'],
    nextSteps: ['Add an explicit done_when check for offline fallback.', 'Record the boundary in project Decisions.'],
  }
  if (b.recordDecision && b.project) log('decision.recorded', `Privy Council recorded a decision on ${b.project}.`, { project: b.project, actor: you })
  return out
})
const demoDrafterSessions: Record<string, { goal: string; sheet: Record<string, unknown>; turn: number }> = {}
on('POST', '/api/talent/drafter/start', async (_m, b) => {
  await new Promise((r) => setTimeout(r, 700))
  const sid = 'draft-' + (++seq)
  const goal = String(b.goal || 'New project').trim()
  const sheet = { who: 'You on hubpc over the tailnet', reach: goal, done: '', never: '' }
  demoDrafterSessions[sid] = { goal, sheet, turn: 1 }
  return {
    session: sid,
    reply: 'I have sketched Who and Reach from your opening words. Two sharp boundaries will let us charter specs and first rungs:',
    questions: [
      { id: 'done', topic: 'done', text: 'How will we prove the first milestone is genuinely done?', options: ['Automated test suite passes', 'Live hardware / workbench proof photo', 'Interactive artifact review'] },
      { id: 'never', topic: 'never', text: 'What must this project explicitly never do?', options: ['Never depend on external cloud lock-in', 'Never mutate outside its folder', 'Never spend above budget without a Petition'] },
    ],
    sheet,
    ready: false,
  }
})
on('POST', '/api/talent/drafter/:session/turn', async (m, b) => {
  await new Promise((r) => setTimeout(r, 650))
  const sid = m.groups!.session
  const cur = demoDrafterSessions[sid] ?? { goal: 'Chartered project', sheet: {}, turn: 1 }
  cur.turn++
  const ans = (b.answers ?? {}) as Record<string, string>
  cur.sheet = {
    ...cur.sheet,
    ...(ans.done ? { done: ans.done } : { done: cur.sheet.done || 'Verified by passing checks and human seal' }),
    ...(ans.never ? { never: ans.never } : { never: cur.sheet.never || 'No hidden cloud dependencies or unapproved spend' }),
    ...(b.remark ? { notes: String(b.remark) } : {}),
  }
  return {
    session: sid,
    reply: 'All four axes (Who, Reach, Done, Never) are clear and ready to charter into .project/ specs and rungs.',
    questions: [],
    sheet: cur.sheet,
    ready: true,
  }
})
on('POST', '/api/talent/drafter/:session/commit', (m, b) => {
  const cur = demoDrafterSessions[m.groups!.session]
  const name = String(b.name || cur?.goal || 'Chartered Project').trim().slice(0, 60)
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project-' + (++seq)
  const p: T.Project = {
    id, name, path: '', kept: true, area: b.area || undefined, budget: b.budget !== undefined ? Number(b.budget) : undefined,
    status: 'active', goals: [String(cur?.sheet?.reach ?? name)], dispensation: 'ask_first', plugins: [],
    stats: { leaves: 3, done: 0, working: 0, blocked: 0, review: 0 }, updatedAt: iso(0),
  }
  projects.push(p)
  log('project.created', `Chartered ${name} through Talent Drafter (2 specs, 3 rungs).`, { project: id, actor: you })
  return { project: p, specs: ['core', 'boundaries'], rungs: 3 }
})
on('POST', '/api/talent/conductor/audit', async (_m, b) => {
  await new Promise((r) => setTimeout(r, 950))
  return {
    session: 'cond-' + (++seq),
    findings: 2,
    spendUsd: 0.04,
    coda: `### Unison Coda · ${b.project}\n\nThree independent seats audited the repository${b.focus ? ` with focus on **${b.focus}**` : ''}.\n\n- **Consensus 1 (High confidence):** All state mutations append to the Scroll and respect \`isOwner\` gates.\n- **Consensus 2 (Worth watching):** Verify offline fallback paths when local inference is in Gaming Standby.`,
  }
})
on('POST', '/api/talent/illustrate', async (_m, b) => {
  await new Promise((r) => setTimeout(r, 800))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#151112"/><circle cx="160" cy="90" r="56" fill="none" stroke="#c9a24a" stroke-width="2"/><path d="M160 34v112M104 90h112" stroke="#b3261e" stroke-width="2"/></svg>`
  const url = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
  return { ok: true, path: b.filename || 'flare-illustration.svg', url, mime: 'image/svg+xml' }
})
on('POST', '/api/talent/workbench-scan', async (m, b) => {
  await new Promise((r) => setTimeout(r, 850))
  const list = demoParts[b.project] ?? []
  const matches = list.length
    ? list.slice(0, 3).map((x, i) => ({ partId: x.id, name: x.name, currentStatus: x.status, confidence: i === 0 ? 0.94 : 0.82, note: 'Spotted on workbench mat in anti-static sleeve.' }))
    : [{ partId: 'demo-part', name: 'ESP32-S3 DevKitC', currentStatus: 'ordered', confidence: 0.91, note: 'Identified 44-pin module with USB-C dual ports on bench.' }]
  return { matches, rawSummary: `Vision scan inspected workbench photo for ${b.project} and matched ${matches.length} ${matches.length === 1 ? 'component' : 'components'}.` }
})

// Demo Hub Service & Updates (Miracle, Talent, and llama.cpp)
let demoHubActive = true
let demoHubPid = 41820
let demoHubBootMs = Date.now() - 18_420_000
const demoHubGit: HubServiceStatus['git'] = {
  isRepo: true,
  branch: 'main',
  commit: 'dda99458c3e1b0492f7e812a6c40b91f3e7d1204',
  shortCommit: 'dda9945',
  committedAt: iso(190),
  remote: 'origin',
  upstream: 'origin/main',
  dirty: false,
  dirtyFiles: [],
  ahead: 0,
  behind: 2,
  incoming: [
    { sha: '9b41e2c', subject: 'Vigil: quieter morning brief when no errands ran' },
    { sha: '7f03a8d', subject: 'Choir: keep small model warm across back-to-back notes' },
  ],
  checkedAt: iso(14),
}
let demoLastUpdate: HubServiceStatus['lastUpdate'] = {
  at: iso(1420),
  ok: true,
  from: '8c12f09',
  to: 'dda9945',
  updated: true,
  restarted: true,
  summary: 'Miracle updated from 8c12f09 to dda9945.',
  steps: [
    { step: 'fetch', ok: true },
    { step: 'compare', ok: true, detail: '3 incoming commit(s)' },
    { step: 'deps-check', ok: true, detail: 'no dependency changes' },
    { step: 'pull', ok: true },
    { step: 'build', ok: true },
    { step: 'restart', ok: true, detail: 'Scheduled miracle.service restart' },
  ],
}

function buildDemoHubService(): HubServiceStatus {
  const llamaUp = demoTalentActive && demoLlamaRunning && !demoStandby
  const llamaPhase = !demoTalentActive ? 'unknown' : demoStandby ? 'standby' : demoLlamaRunning ? 'ready' : 'stopped'
  return {
    unit: 'miracle.service',
    active: demoHubActive,
    subState: demoHubActive ? 'running' : 'inactive',
    pid: demoHubActive ? demoHubPid : 0,
    uptimeSec: demoHubActive ? Math.max(1, Math.floor((Date.now() - demoHubBootMs) / 1000)) : 0,
    supervised: true,
    git: INSTALLED ? { isRepo: false, branch: '', commit: '', shortCommit: '', remote: '', upstream: '', dirty: false, dirtyFiles: [], ahead: 0, behind: 0, incoming: [] } : { ...demoHubGit, dirtyFiles: [...demoHubGit.dirtyFiles], incoming: [...demoHubGit.incoming] },
    updating: false,
    ...(demoLastUpdate && !INSTALLED ? { lastUpdate: demoLastUpdate } : {}),
    companions: {
      talent: {
        unit: 'talent.service',
        active: demoTalentActive,
        subState: demoTalentActive ? 'running' : 'inactive',
        up: demoTalentActive,
        ok: llamaUp,
        canControl: true,
        ...(INSTALLED ? { off: true } : {}),
      },
      llama: {
        up: llamaUp,
        phase: llamaPhase,
        profile: llamaUp ? 'qwen4-35b-a3b' : demoStandby ? 'standby' : undefined,
        canControl: demoTalentActive,
      },
    },
  }
}

on('GET', '/api/hub/service', () => buildDemoHubService())
on('POST', '/api/hub/service/check', async () => {
  await new Promise((r) => setTimeout(r, 420))
  demoHubGit.checkedAt = iso(0)
  log(
    'hub.update.checked',
    demoHubGit.behind > 0
      ? `Checked for Miracle updates: ${demoHubGit.behind} incoming ${demoHubGit.behind === 1 ? 'commit' : 'commits'} on ${demoHubGit.upstream}.`
      : 'Checked for Miracle updates: Miracle is up to date.',
    { actor: you },
  )
  return buildDemoHubService()
})
on('POST', '/api/hub/service/update', async (_m, b) => {
  if (!b?.confirm) throw Object.assign(new Error('Confirmation required: pass { confirm: true }.'), { status: 400 })
  if (demoHubGit.dirty) throw Object.assign(new Error('Cannot update Miracle while working tree has uncommitted changes.'), { status: 409 })
  await new Promise((r) => setTimeout(r, 700))
  const from = demoHubGit.shortCommit
  if (demoHubGit.behind === 0) {
    const steps = [
      { step: 'fetch', ok: true },
      { step: 'compare', ok: true, detail: 'Already up to date' },
    ]
    const summary = 'Miracle is already up to date.'
    demoHubGit.checkedAt = iso(0)
    demoLastUpdate = { at: iso(0), ok: true, from, to: from, updated: false, restarted: false, summary, steps }
    return { ok: true, updated: false, restarted: false, from, to: from, summary, steps, status: buildDemoHubService() } satisfies HubServiceUpdateResult
  }
  const to = demoHubGit.incoming[0]?.sha ?? '9b41e2c'
  const count = demoHubGit.behind
  const restarted = b?.restart !== false
  demoHubGit.shortCommit = to
  demoHubGit.commit = `${to}9f84a201c3b7e504d1829a7c6b4e3f102`
  demoHubGit.committedAt = iso(0)
  demoHubGit.behind = 0
  demoHubGit.incoming = []
  demoHubGit.checkedAt = iso(0)
  if (restarted) {
    demoHubActive = true
    demoHubPid += 1
    demoHubBootMs = Date.now()
  }
  const steps = [
    { step: 'fetch', ok: true },
    { step: 'compare', ok: true, detail: `${count} incoming commit(s)` },
    { step: 'deps-check', ok: true, detail: 'no dependency changes' },
    { step: 'pull', ok: true },
    { step: 'build', ok: true },
    ...(restarted ? [{ step: 'restart', ok: true, detail: 'Scheduled miracle.service restart' }] : []),
  ]
  const summary = `Miracle updated from ${from} to ${to}.`
  demoLastUpdate = { at: iso(0), ok: true, from, to, updated: true, restarted, summary, steps }
  log('hub.updated', summary, { actor: you })
  return { ok: true, updated: true, restarted, from, to, summary, steps, status: buildDemoHubService() } satisfies HubServiceUpdateResult
})
on('POST', '/api/hub/service/restart', (_m, b) => {
  if (!b?.confirm) throw Object.assign(new Error('Confirmation required: pass { confirm: true }.'), { status: 400 })
  demoHubActive = true
  demoHubPid += 1
  demoHubBootMs = Date.now()
  log('hub.restarting', 'Miracle is restarting.', { actor: you })
  return { ok: true, action: 'restart', supervised: true, summary: 'Miracle is restarting.' }
})
on('POST', '/api/hub/service/stop', (_m, b) => {
  if (!b?.confirm) throw Object.assign(new Error('Confirmation required: pass { confirm: true }.'), { status: 400 })
  demoHubActive = false
  log('hub.stopping', 'Miracle is stopping.', { actor: you })
  return { ok: true, action: 'stop', supervised: true, summary: 'Miracle is stopping.' }
})
on('POST', '/api/hub/service/start', () => {
  const alreadyRunning = demoHubActive
  if (!alreadyRunning) {
    demoHubActive = true
    demoHubPid += 1
    demoHubBootMs = Date.now()
  }
  const summary = alreadyRunning ? 'Miracle is already running.' : 'Started Miracle (miracle.service).'
  log('hub.service.action', summary, { actor: you })
  return { ok: true, action: 'start', alreadyRunning, summary }
})
on('POST', '/api/hub/services/:target/:action', async (m, b) => {
  const target = m.groups!.target
  const action = m.groups!.action
  if (action !== 'start' && !b?.confirm) throw Object.assign(new Error('Confirmation required: pass { confirm: true }.'), { status: 400 })
  await new Promise((r) => setTimeout(r, 420))
  let summary = ''
  if (target === 'talent') {
    if (action === 'start') { demoTalentActive = true; summary = 'Started Talent (talent.service).' }
    else if (action === 'stop') { demoTalentActive = false; summary = 'Stopped Talent (talent.service).' }
    else if (action === 'restart') { demoTalentActive = true; summary = 'Restarted Talent (talent.service).' }
    else if (action === 'update') { demoTalentActive = true; summary = 'Updated and restarted Talent.' }
    else throw Object.assign(new Error(`Action "${action}" is not allowed for "talent".`), { status: 400 })
  } else if (target === 'llama') {
    if (!demoTalentActive) throw Object.assign(new Error('Talent is offline, so llama cannot be controlled.'), { status: 503 })
    if (action === 'start') { demoStandby = false; demoLlamaRunning = true; summary = 'Started the local engine.' }
    else if (action === 'stop') { demoLlamaRunning = false; summary = 'Stopped the local engine.' }
    else if (action === 'restart') { demoStandby = false; demoLlamaRunning = true; summary = 'Restarted the local engine.' }
    else throw Object.assign(new Error(`Action "${action}" is not allowed for "llama".`), { status: 400 })
  } else {
    throw Object.assign(new Error(`Unknown service target "${target}".`), { status: 400 })
  }
  log('hub.service.action', summary, { actor: you })
  return { ok: true, target, action, summary }
})

export function installDemo() {
  transport.demo = true
  // The picture has only one device, so this stands in for the other one: `miracleDemo.elsewhere(noteId, change)`.
  ;(window as any).miracleDemo = { elsewhere: (id: string, change: (body: string) => string) => { const n = find(notes, id); applyNote(n, { body: change(n.body) }); log('note.updated', `“${n.title}” was changed on another device.`, { data: { note: n.id } }) } }
  transport.fetch = async (input, init) => {
    const url = new URL(input, location.origin)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    for (const [m, re, h] of routes) {
      if (m !== method) continue
      const match = url.pathname.match(re)
      if (!match) continue
      try { const out = await h(match, body, url); return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 }) }
      catch (e: any) { return new Response(JSON.stringify({ error: e.message, ...e.more }), { status: e.status ?? 500 }) }
    }
    return new Response(JSON.stringify({ error: 'This part is not in the picture.' }), { status: 404 })
  }
  // Artifacts are served by the hub at /a/:id/. With no hub, hand the frames their pages directly.
  new MutationObserver(() => document.querySelectorAll<HTMLIFrameElement>('iframe[src^="/a/"]').forEach((f) => { const a = artifacts.find((x) => f.getAttribute('src') === `/a/${x.id}/`); if (a) { f.removeAttribute('src'); f.srcdoc = a.html } })).observe(document.body, { childList: true, subtree: true })
  // A little life: the working errand keeps talking.
  setInterval(() => { choir.current = choir.current ? undefined : { lane: 'errands', label: 'pi · index session transcripts', startedAt: iso(0) }; log('choir.call', choir.current ? 'pi asked the large model.' : 'The large model answered pi.', { errand: 'er_fts' }) }, 9000)
}
