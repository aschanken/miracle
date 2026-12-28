// A project's code, list and resources in the picture shown when no hub is behind the page: one repository that has
// been read, one that has not, and one with neither. Invented, kept in this tab, and answered on the hub's own routes.
import type * as T from '../../shared/types'

type H = (m: RegExpMatchArray, body: any, url: URL) => unknown
type On = (method: string, pattern: string, h: H) => void
const ago = (days: number, hours = 0) => new Date(Date.now() - (days * 24 + hours) * 3600000).toISOString()
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })
let made = 1
const key = (p: string) => `${p}${made++}`

// ── The map: a part, its size, its features ─────────────────────────────────
type F = [name: string, what: string, state: T.FeatureState, files: string, by?: 'you', note?: string]
const parts: [id: string, name: string, lines: number, files: number, what: string, how: string, features: F[]][] = [
  ['web', 'The rooms of the app', 21400, 96, 'Every page you open: home, notes, projects, errands, artifacts, the library.', 'React views over one store in `web/src/store.ts`, fed by the hub’s event stream.', [
    ['Decide from the home page', 'Questions stack with their evidence and are answered in place.', 'works', 'web/src/views/Altar.tsx', 'you'],
    ['See what happened while you were away', 'Groups the night’s actions and leaves out background churn.', 'built', 'web/src/views/Altar.tsx'],
    ['Do anything from the keyboard', 'One palette for pages, projects, notes and tools.', 'built', 'web/src/shell.tsx'],
    ['Install it on a phone', 'Opens from the Home Screen with a tab bar of its own.', 'unsure', 'web/src/phone.ts'],
  ]],
  ['errands', 'Workers and errands', 14100, 41, 'Sends coding agents to do one step of a plan, each in its own copy of the repository.', 'An errand gets a git worktree and a sandbox; a second model reads the diff before you are asked.', [
    ['Send an errand', 'A worker takes one step, works on a branch, and brings back a handoff.', 'works', 'server/ophanim/index.ts', 'you'],
    ['A second reader for every diff', 'Another model checks the change against the step’s own words.', 'partly', 'server/ophanim/verifier.ts', 'you', 'Large diffs go through unread. Has to split them.'],
    ['Keep workers off the network', 'Each errand runs sealed off, with a proxy that allows named hosts.', 'built', 'server/ophanim/sandbox.ts'],
  ]],
  ['library', 'Library and librarian', 9800, 33, 'Indexes documents on your machines and answers from them, with the place it found it.', 'Files are read in place, cut into passages and kept in SQLite.', [
    ['Search every document', 'Words and meaning together, across all shelves.', 'works', 'server/scriptorium/index.ts', 'you'],
    ['Hide keys before indexing', 'Lines that look like secrets never reach the index.', 'built', 'server/scriptorium/redact.ts'],
  ]],
  ['projects', 'Projects and plans', 8700, 28, 'Plans as files in `.project/`: steps, specs, decisions, and what each step left behind.', 'The Markdown is the truth; `store.ts` reads it and writes it back whole.', [
    ['Plan as a tree of steps', 'Steps nest, wait on each other and cite the requirement they deliver.', 'works', 'server/labors/store.ts', 'you'],
    ['Track steps you do yourself', 'Due days, costs, proof, and what a step waits on.', 'built', 'server/labors/steps.ts'],
  ]],
  ['artifacts', 'Artifacts', 6200, 22, 'Pages an agent makes for you: reports, forms, dashboards, kept in every version.', 'A page runs in a sealed frame and speaks to the hub through a small bridge.', [
    ['Make a page from a request', 'Written, checked in a browser, then kept.', 'works', 'server/epiphany/authoring.ts', 'you'],
    ['Share a page by link', 'One page, for people without an account.', 'broken', 'server/epiphany/share.ts', 'you', 'The link dies when the hub restarts.'],
    ['Print a page', 'A clean copy on paper or as a PDF.', 'planned', 'server/epiphany/index.ts'],
  ]],
  ['notes', 'Notes', 5400, 19, 'Markdown notes that can turn into work, a goal or a page.', 'Each note is a file in the vault; versions are kept beside it.', [
    ['Write and link notes', 'Tags, tasks, links between notes and a daily note.', 'works', 'server/orison/index.ts', 'you'],
    ['Merge an edit made elsewhere', 'Two people’s changes to one note are joined.', 'partly', 'server/orison/merge.ts'],
  ]],
  ['calendar', 'The calendar', 3900, 14, 'One calendar for the house, with Google’s laid over it.', 'Events and repeats in `store.ts`; Google is polled through `google.ts`.', [
    ['Shared calendar', 'Events, shifts and reminders for everyone in the house.', 'works', 'server/hours/index.ts', 'you'],
    ['Two-way sync with Google', 'Changes on either side reach the other.', 'unsure', 'server/hours/google.ts'],
  ]],
  ['models', 'Models', 3100, 11, 'One door to every model, on this machine or hired.', 'Asks every model source and records what each call cost.', [['Know what work has cost', 'Tokens, minutes and dollars by project.', 'built', 'server/choir/index.ts']]],
  ['people', 'Accounts', 2200, 9, 'Who may sign in, and what each person sees.', 'Sessions in SQLite; tokens for agents are hashed.', [['Sign in from the tailnet', 'Your own devices are recognised.', 'works', 'server/sigil/index.ts', 'you']]],
  ['log', 'The event log', 1300, 5, 'Every change, one line each, in order.', 'Appended before anything else hears of it.', [['Replay the day', 'Read back what happened, by project or by agent.', 'built', 'server/scroll/index.ts']]],
]
const roots: Record<string, string> = { web: 'web/', errands: 'server/ophanim/', library: 'server/scriptorium/', projects: 'server/labors/', artifacts: 'server/epiphany/', notes: 'server/orison/', calendar: 'server/hours/', models: 'server/choir/', people: 'server/sigil/', log: 'server/scroll/' }
const areas = (read: boolean): T.MapArea[] => parts.map(([id, name, lines, files, what, how]) => ({ id, name: read ? name : roots[id].replace(/\/$/, ''), paths: [roots[id]], files, lines, by: 'reader', ...(read ? { what, how, readAt: ago(2), readHead: '9b657a2', ...(id === 'errands' ? { changed: 6 } : {}) } : {}) }))
const features = (): T.MapFeature[] => parts.flatMap(([area, , , , , , fs]) => fs.map(([name, what, state, files, by, note]): T.MapFeature => ({ id: key('f'), name, what, state, area, files: [files], by: by ?? 'reader', at: ago(by ? 1 : 2), ...(note ? { note } : {}), ...(by ? {} : { why: `Read from ${files.split('/').pop()}.` }), ...(area === 'errands' && state === 'works' ? { changed: 3 } : {}) })))
const maps: Record<string, T.CodeMap> = {
  miracle: {
    summary: 'One hub for notes, projects, agents and artifacts on your own machine. Notes, projects and errands are in daily use. Sharing a page by link is broken, and the second reader of a worker’s diff skips large ones.',
    summaryBy: 'reader', areas: areas(true), features: features(), readAt: ago(2), readHead: '9b657a2', model: 'the local model',
    plans: [
      { id: 'pl1', path: 'docs/PLAN.md', title: 'The first build, in ten rungs', says: 'From an empty folder to a hub that builds itself.', state: 'done', open: [], by: 'you', at: ago(1), written: ago(9) },
      { id: 'pl2', path: 'docs/plans/offsite.md', title: 'Backups off the machine', says: 'A second copy of the vault and the database, encrypted, once a night.', state: 'current', open: ['Choose where the copy lives', 'Restore from it once, for real', 'Say on the home page when a night was missed'], by: 'reader', at: ago(2), written: ago(5) },
    ],
    questions: [
      { id: 'q1', ask: 'Is syncing with Google in use?', why: 'The code is complete but needs an account that is not set up here.', options: ['Yes, daily', 'Not set up yet', 'No longer wanted'], about: 'calendar' },
      { id: 'q2', ask: 'Which of these would you miss first if it broke?', why: 'Nothing in the code says which part matters most to you.', options: ['Notes', 'Errands', 'The calendar'] },
    ],
  },
  talent: { areas: areas(false).slice(0, 7), features: [], plans: [], questions: [] },
}
const coded = (id: string) => { const x = maps[id]; if (!x) throw fail('This project has no repository.', 404); return x }

const commits: T.CodeCommit[] = ['Hermes is the default worker, on this machine’s model', 'Both looks redrawn: small caps, brighter bone', 'The library keeps its records as they were written', 'Survey the shell, the terminal and ssh', 'Fold a wing, or send it to the back rooms', 'Hours: a shift that repeats every four days', 'The Lector keeps a conversation'].map((subject, i) => ({ sha: `9b657a${(2 + i).toString(16)}f04`, subject, author: 'Ash', at: ago(i * 0.6, 3) }))
const state = (id: string): T.CodeState => ({
  head: '9b657a2f04', branch: 'main', main: 'main', upstream: 'origin/main', ahead: id === 'miracle' ? 2 : 0, behind: 0,
  dirty: id === 'miracle' ? [{ path: 'server/epiphany/share.ts', state: 'changed' }, { path: 'docs/plans/offsite.md', state: 'changed' }, { path: 'scripts/restore.sh', state: 'new' }] : [], dirtyCount: id === 'miracle' ? 3 : 0,
  stashes: id === 'miracle' ? [{ ref: 'stash@{0}', subject: 'half of the print stylesheet', at: ago(6) }] : [], commits, commitCount: id === 'miracle' ? 534 : 1210,
  branches: id === 'miracle' ? [{ name: 'share-links', at: ago(3), subject: 'Keep a link through a restart', ahead: 4, behind: 11 }, { name: 'print', at: ago(16), subject: 'A page on paper', ahead: 2, behind: 60 }] : [], mergedBranches: 12, worktrees: 2,
  remote: { name: `ash/${id}`, url: `https://example.com/ash/${id}` }, tag: { name: 'v0.1', at: ago(8), since: 96 },
  weeks: [0, 0, 0, 0, 0, 0, 0, 0, 2, 5, 3, 9, 12, 8, 14, 22, 18, 9, 25, 31, 28, 40, 36, 52, 61, 47],
})
const facts: T.CodeFacts = {
  head: '9b657a2f04', at: ago(0), files: 312, lines: 76100, languages: [{ name: 'TypeScript', files: 248, lines: 63800 }, { name: 'CSS', files: 14, lines: 9100 }, { name: 'Markdown', files: 50, lines: 3200 }],
  stack: ['Node 22', 'Hono', 'SQLite', 'React', 'Vite'],
  commands: [{ label: 'dev', run: 'npm run dev', kind: 'run', from: 'package.json' }, { label: 'test', run: 'npm test', kind: 'test', from: 'package.json' }, { label: 'typecheck', run: 'npm run typecheck', kind: 'check', from: 'package.json' }, { label: 'build', run: 'npm run build', kind: 'build', from: 'package.json' }],
  docs: [{ path: 'README.md', title: 'Miracle', at: ago(1), words: 1400, record: false }, { path: 'docs/API.md', title: 'The contract', at: ago(1), words: 9200, record: false }, { path: 'docs/PLAN.md', title: 'The first build, in ten rungs', at: ago(9), words: 2600, record: true, plan: true }, { path: 'docs/plans/offsite.md', title: 'Backups off the machine', at: ago(5), words: 700, record: true, plan: true }],
  tests: { files: 58 }, env: ['MIRACLE_PORT', 'MIRACLE_DATA'], hot: [{ path: 'web/src/shell.tsx', changes: 31 }, { path: 'server/ophanim/index.ts', changes: 27 }, { path: 'server/labors/store.ts', changes: 19 }], services: [{ name: 'miracle.service', from: 'deploy/miracle.service' }],
}
const seen: Record<string, boolean> = {}, hidden: Record<string, boolean> = { miracle: false, talent: true }
const checks: Record<string, T.CodeCheck> = {}
const readings: Record<string, T.ReadingStatus> = {}
const reading = (id: string) => readings[id] ?? { state: maps[id]?.readAt ? 'done' : 'idle', done: 0, total: 0 } as T.ReadingStatus

let found: T.FoundWork[] = [
  { id: 'fw1', kind: 'plan', title: 'Backups off the machine', path: 'docs/plans/offsite.md', at: ago(5), items: [{ id: 'fi1', text: 'Choose where the copy lives', line: 12 }, { id: 'fi2', text: 'Restore from it once, for real', line: 13 }, { id: 'fi3', text: 'Say on the home page when a night was missed', line: 14 }] },
  { id: 'fw2', kind: 'comments', title: 'Notes left in the code', items: [{ id: 'fi4', text: 'split a diff that is too long to read at once', path: 'server/ophanim/verifier.ts', line: 88 }, { id: 'fi5', text: 'keep the link across a restart', path: 'server/epiphany/share.ts', line: 41 }] },
  { id: 'fw3', kind: 'branches', title: 'Branches with work main does not have', items: [{ id: 'fi6', text: 'share-links: Keep a link through a restart' }, { id: 'fi7', text: 'print: A page on paper' }] },
]
let aside: T.FoundWork[] = []
const without = (list: T.FoundWork[], ids: string[]) => list.map((w) => ({ ...w, items: w.items.filter((i) => !ids.includes(i.id)) })).filter((w) => w.items.length)

// ── The list and what is kept at hand ───────────────────────────────────────
const line = (list: string, text: string, done = false): T.Todo => ({ id: key('t'), text, done, list })
const todos: Record<string, T.Todo[]> = {
  miracle: [line('Now', 'Keep a shared link alive through a restart'), line('Now', 'Try the restore script on the spare disk'), line('Next', 'Split a long diff for the second reader'), line('Next', 'Decide whether Google sync stays'), line('Someday', 'Print a page on one sheet'), line('Now', 'Hide keys before the library reads a file', true)],
}
const heads = ['Now', 'Next', 'Someday']
const listOf = (id: string): T.TodoView => {
  const all = (todos[id] ??= [])
  return { lists: [...heads, ...new Set(all.map((t) => t.list).filter((l) => !heads.includes(l)))].map((name) => ({ name, items: all.filter((t) => t.list === name) })), open: all.filter((t) => !t.done).length, done: all.filter((t) => t.done).length }
}
const todo = (id: string, t: string) => { const x = (todos[id] ?? []).find((i) => i.id === decodeURIComponent(t)); if (!x) throw fail('That line is not on the list any more.', 404); return x }
const kept: Record<string, T.Resource[]> = {
  miracle: [
    { id: 'r1', kind: 'link', label: 'The live hub', value: 'https://hub.example.com', group: 'Running' },
    { id: 'r2', kind: 'command', label: 'Restart it', value: 'systemctl --user restart miracle', group: 'Running', note: 'Errands under way start again by themselves.' },
    { id: 'r3', kind: 'path', label: 'The data', value: '~/workspace/miracle/data', group: 'Running' },
    { id: 'r4', kind: 'note', label: 'Before a deploy', value: 'Look for commits on the machine that were never pushed.', group: 'Rules' },
  ],
}
const kindOf = (v: string): T.ResourceKind => (/^https?:\/\//.test(v) ? 'link' : /^[~/.]/.test(v) ? 'path' : /^[a-z][\w-]*( |$)/.test(v) && !/[.!?]$/.test(v) ? 'command' : 'note')

export function installCode(on: On, log: (type: string, summary: string, project?: string) => void, o: { projects: T.Project[]; step: (title: string) => T.PlanNode }) {
  for (const p of o.projects) p.repo = !!maps[p.id]
  const P = '/api/projects/:id'
  const id = (m: RegExpMatchArray) => m.groups!.id
  const feat = (m: RegExpMatchArray) => { const x = coded(id(m)).features.find((f) => f.id === m.groups!.feature); if (!x) throw fail('That feature is not on the map.', 404); return x }

  on('GET', `${P}/todos`, (m) => listOf(id(m)))
  on('POST', `${P}/todos`, (m, b) => { const l = (todos[id(m)] ??= []); const x = line(b.list ?? 'Next', String(b.text)); b.top ? l.unshift(x) : l.push(x); log('todo.added', `“${x.text}” was put on the list.`, id(m)); return listOf(id(m)) })
  on('POST', `${P}/todos/clear`, (m) => { todos[id(m)] = (todos[id(m)] ?? []).filter((t) => !t.done); log('todo.cleared', 'The finished lines were taken off the list.', id(m)); return listOf(id(m)) })
  on('PATCH', `${P}/todos/:todo`, (m, b) => {
    const l = todos[id(m)] ?? [], x = todo(id(m), m.groups!.todo)
    if (b.text !== undefined) x.text = b.text
    if (b.done !== undefined) x.done = b.done
    if (b.list !== undefined) x.list = b.list
    if ('before' in b) { l.splice(l.indexOf(x), 1); const i = b.before ? l.findIndex((t) => t.id === b.before) : -1; i < 0 ? l.push(x) : l.splice(i, 0, x) }
    log(b.done ? 'todo.done' : 'todo.updated', `“${x.text}” ${b.done ? 'is done' : 'was changed'}.`, id(m)); return listOf(id(m))
  })
  on('DELETE', `${P}/todos/:todo`, (m) => { const x = todo(id(m), m.groups!.todo); todos[id(m)].splice(todos[id(m)].indexOf(x), 1); log('todo.removed', `“${x.text}” was taken off the list.`, id(m)); return listOf(id(m)) })
  on('POST', `${P}/todos/:todo/promote`, (m, b) => {
    if (b.to === 'errand') throw fail('Nobody works in this picture. Open a real hub to send an errand.', 409)
    const x = todo(id(m), m.groups!.todo); const n = o.step(x.text); todos[id(m)].splice(todos[id(m)].indexOf(x), 1); return { todos: listOf(id(m)), node: n }
  })

  on('GET', `${P}/resources`, (m) => ({ kept: kept[id(m)] ?? [], found: maps[id(m)] ? [{ id: 'x1', kind: 'command', label: 'dev', value: 'npm run dev', from: 'package.json' }, { id: 'x2', kind: 'command', label: 'test', value: 'npm test', from: 'package.json' }, { id: 'x3', kind: 'link', label: 'Hono', value: 'https://hono.dev', from: 'README.md' }] : [] }) satisfies T.ResourceView)
  on('POST', `${P}/resources`, (m, b) => { const x: T.Resource = { id: key('r'), kind: b.kind ?? kindOf(b.value), label: b.label || String(b.value).replace(/^https?:\/\//, '').slice(0, 60), value: b.value, ...(b.note ? { note: b.note } : {}), ...(b.group ? { group: b.group } : {}) }; (kept[id(m)] ??= []).push(x); log('resource.added', `“${x.label}” was kept.`, id(m)); return x })
  on('PATCH', `${P}/resources/:resource`, (m, b) => { const x = (kept[id(m)] ?? []).find((r) => r.id === m.groups!.resource); if (!x) throw fail('That is not kept any more.', 404); for (const [k, v] of Object.entries(b)) { if (v === null) delete (x as any)[k]; else (x as any)[k] = v } log('resource.updated', `“${x.label}” was changed.`, id(m)); return x })
  on('DELETE', `${P}/resources/:resource`, (m) => { kept[id(m)] = (kept[id(m)] ?? []).filter((r) => r.id !== m.groups!.resource); log('resource.removed', 'Something was taken out of the resources.', id(m)); return { ok: true } })

  on('GET', '/api/atlas/glance', () => Object.fromEntries(Object.entries(maps).map(([p, map]): [string, T.CodeGlance] => {
    const s = state(p), n: Partial<Record<T.FeatureState, number>> = {}
    for (const f of map.features) n[f.state] = (n[f.state] ?? 0) + 1
    return [p, { branch: s.branch, lastCommit: s.commits[0], dirty: s.dirtyCount, ahead: s.ahead, ...(map.features.length ? { features: n } : {}), reading: reading(p).state === 'reading' }]
  })))
  on('GET', '/api/atlas/checkouts', () => [
    { path: '~/workspace/ork', name: 'ork', about: 'A workbench for running agents side by side.', branch: 'main', commits: 220, lastCommit: { at: ago(1), subject: 'Lanes keep their order' }, dirty: 2, files: 180, languages: ['TypeScript'], clones: [], worktrees: 0, mine: true },
    { path: '~/workspace/seraph', name: 'seraph', about: 'One door to every model.', branch: 'main', commits: 410, lastCommit: { at: ago(4), subject: 'Say which circuit answered' }, dirty: 0, files: 260, languages: ['TypeScript'], clones: [{ path: '~/seraph', branch: 'main', at: ago(20) }], worktrees: 3, mine: true },
  ] satisfies T.CodeCheckout[])
  const closed: H = () => { throw fail('There is no machine behind this picture. Open a real hub to bring in code.', 409) }
  on('POST', '/api/atlas/adopt', closed); on('POST', '/api/atlas/clone', closed); on('POST', `${P}/code/attach`, closed)

  on('GET', `${P}/code`, (m) => ({ state: state(id(m)), facts, map: coded(id(m)), reading: reading(id(m)), ...(seen[id(m)] ? {} : { since: { at: ago(1, 6), head: 'a1', commits: commits.slice(0, 3), count: 3 } }), ...(checks[id(m)] ? { check: checks[id(m)] } : {}), privateNotes: hidden[id(m)] ?? true, canRead: true }) satisfies T.CodeView)
  on('POST', `${P}/code/seen`, (m) => { setTimeout(() => { seen[id(m)] = true }, 60000); return { at: ago(0), head: '9b657a2f04' } })
  on('PUT', `${P}/code/private`, (m, b) => { hidden[id(m)] = !!b.on; return { privateNotes: !!b.on } })
  on('GET', `${P}/code/file`, (m, _b, u) => { const path = u.searchParams.get('path') ?? ''; coded(id(m)); const text = /\.md$/.test(path) ? `# ${facts.docs.find((d) => d.path === path)?.title ?? path}\n\nThis picture holds no files. On a real hub the document opens here.\n` : '// This picture holds no files. On a real hub the file opens here.\n'; return { path, text, from: 1, to: 3, lines: 3, truncated: false, hidden: 0 } })
  on('PATCH', `${P}/code/map`, (m, b) => Object.assign(coded(id(m)), { summary: b.summary, summaryBy: 'you' }))
  on('PATCH', `${P}/code/areas/:area`, (m, b) => { const map = coded(id(m)); const a = map.areas.find((x) => x.id === m.groups!.area); if (!a) throw fail('That part is not on the map.', 404); Object.assign(a, b, { by: 'you' }); return map })
  on('POST', `${P}/code/features`, (m, b) => { const map = coded(id(m)); map.features.push({ id: key('f'), name: b.name, what: b.what ?? '', state: b.state ?? 'works', files: b.files ?? [], by: 'you', at: ago(0), ...(b.area ? { area: b.area } : {}), ...(b.note ? { note: b.note } : {}) }); log('code.map.updated', `“${b.name}” was put on the map.`, id(m)); return map })
  on('PATCH', `${P}/code/features/:feature`, (m, b) => { const f = feat(m); Object.assign(f, b, { by: 'you', at: ago(0) }); delete f.changed; if (b.note === null) delete f.note; log('code.map.updated', `“${f.name}” was marked ${f.state}.`, id(m)); return coded(id(m)) })
  on('DELETE', `${P}/code/features/:feature`, (m) => { const map = coded(id(m)); map.features.splice(map.features.indexOf(feat(m)), 1); return map })
  on('PATCH', `${P}/code/plans/:plan`, (m, b) => { const map = coded(id(m)); const x = map.plans.find((q) => q.id === m.groups!.plan); if (!x) throw fail('That plan is not on the map.', 404); Object.assign(x, { state: b.state, by: 'you' }); return map })
  on('POST', `${P}/code/questions/:question`, (m, b) => { const map = coded(id(m)); const x = map.questions.find((q) => q.id === m.groups!.question); if (!x) throw fail('That question was withdrawn.', 404); Object.assign(x, b.skip ? { skipped: true } : { answer: b.answer, answeredAt: ago(0) }); return map })
  on('POST', `${P}/code/read`, (m, b) => {
    const p = id(m), map = coded(p); const todo = parts.filter(([a]) => map.areas.some((x) => x.id === a) && (!b?.areas || b.areas.includes(a)))
    const step = (k: number) => `Reading ${map.areas.find((x) => x.id === todo[k]?.[0])?.name ?? 'the plans'}`
    const r: T.ReadingStatus = (readings[p] = { state: 'reading', step: step(0), done: 0, total: todo.length, startedAt: ago(0) }); log('code.reading.began', 'The code is being read.', p)
    const next = () => {
      if (r.state !== 'reading') return
      if (!todo.length) { r.state = 'done'; r.endedAt = ago(0); delete r.step; return }
      const [a, name, , , what, how, fs] = todo[r.done++]
      Object.assign(map.areas.find((x) => x.id === a)!, { name, what, how, readAt: ago(0), readHead: '9b657a2f04', changed: undefined })
      if (!map.features.some((f) => f.area === a)) map.features.push(...fs.map(([n, w, s, f]): T.MapFeature => ({ id: key('f'), name: n, what: w, state: s === 'works' || s === 'broken' ? 'built' : s, area: a, files: [f], by: 'reader', at: ago(0) })))
      if (r.done < todo.length) { r.step = step(r.done); log('code.reading.part', r.step, p); setTimeout(next, 2500) } else { r.state = 'done'; r.endedAt = ago(0); delete r.step; map.readAt = ago(0); map.readHead = '9b657a2f04'; log('code.reading.done', 'The code was read.', p) }
    }
    setTimeout(next, 2500); return r
  })
  on('DELETE', `${P}/code/read`, (m) => { const r = readings[id(m)]; if (r) { r.state = 'stopped'; r.endedAt = ago(0); delete r.step; log('code.reading.stopped', 'The reading was stopped.', id(m)) } return reading(id(m)) })
  on('POST', `${P}/code/check`, (m, b) => (checks[id(m)] = { command: b.command ?? 'npm test', state: 'passed', exitCode: 0, output: '# tests 534\n# pass 534\n# fail 0\n', head: '9b657a2f04', at: ago(0), seconds: 48 }))
  on('GET', `${P}/code/found`, (m) => (id(m) === 'miracle' ? found : []))
  on('POST', `${P}/code/found/keep`, (m, b) => {
    const ids = (b.items as { id: string; text?: string }[]).map((i) => i.id)
    for (const w of found) for (const i of w.items) if (ids.includes(i.id)) { const text = b.items.find((x: any) => x.id === i.id).text ?? i.text; b.to === 'step' ? o.step(text) : (todos[id(m)] ??= []).push(line(b.list ?? 'Next', text)) }
    found = without(found, ids); log('code.found.kept', `${ids.length} loose ends were kept.`, id(m)); return { kept: ids.length }
  })
  on('POST', `${P}/code/found/dismiss`, (m, b) => { aside.push(...found.map((w) => ({ ...w, items: w.items.filter((i) => b.items.includes(i.id)) })).filter((w) => w.items.length)); found = without(found, b.items); log('code.found.dismissed', 'Loose ends were set aside.', id(m)); return { dismissed: b.items.length } })
  on('POST', `${P}/code/found/restore`, () => { const n = aside.reduce((k, w) => k + w.items.length, 0); for (const w of aside) { const at = found.find((x) => x.id === w.id); at ? at.items.push(...w.items) : found.push(w) } aside = []; return { restored: n } })
}
