// Goals in the picture shown when no hub is behind the page: every stage of a goal can be seen and pressed. A coding
// goal under way, a car to get running, an app being asked about, a draft, a redraw waiting, an old plan and a
// finished goal. Invented, kept in this tab, and answered on the hub's own routes (docs/briefs/goals.md).
import type * as T from '../../shared/types'

type H = (m: RegExpMatchArray, body: any, url: URL) => unknown
type On = (method: string, pattern: string, h: H) => void
type Log = (type: string, summary: string, project: string, data?: Record<string, unknown>) => void
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60000).toISOString()
const day = (fromNow: number) => { const d = new Date(Date.now() + fromNow * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })
/** How long the picture's "model" takes. Short enough to try, long enough to see the waiting. */
const PACE = Number(new URLSearchParams(location.search).get('pace') ?? 1)
const later = (ms: number, f: () => void) => setTimeout(f, ms * PACE)

type Kind = T.TaskKind
type Seed = Partial<T.GoalTask> & { id: string; title: string; kind: Kind }
const steps = (list: string[], done = 0, doing = false): T.GoalStep[] => list.map((text, i) => ({ id: String(i), text, state: i < done ? 'done' : i === done && doing ? 'doing' : 'todo' }))
const task = (s: Seed): T.GoalTask => ({ who: s.kind === 'hands' || s.kind === 'think' ? 'you' : 'miracle', state: 'waiting', needs: [], feeds: [], why: '', steps: [], ...s })

interface Held { goal: T.Goal; /** the tasks of a redraw's "before", kept for nothing but symmetry */ timers: number[] }
const goals: Held[] = []
const key = (p: string, g: string) => goals.find((h) => h.goal.project === p && h.goal.id === g)

/** Work out what follows from the facts: who a task opens, and whether it can be done now. */
function settle(g: T.Goal, list = g.tasks) {
  const by = new Map(list.map((t) => [t.id, t]))
  for (const t of list) { t.needs = t.needs.filter((n) => by.has(n) && n !== t.id); t.feeds = [] }
  for (const t of list) for (const n of t.needs) by.get(n)!.feeds.push(t.id)
  const live = g.stage === 'going' || g.stage === 'resting' || g.stage === 'done'
  for (const t of list) {
    if (t.state === 'done' || t.state === 'working' || t.state === 'try' || t.state === 'stuck') continue
    const open = t.needs.every((n) => by.get(n)!.state === 'done')
    t.state = t.guess && !open ? 'guess' : open && live ? 'ready' : t.guess ? 'guess' : 'waiting'
    if (!live && !t.guess) t.state = open ? 'ready' : 'waiting'
    // waiting on someone: it cannot be done now, whatever else is finished
    if (t.waitingOn && t.state === 'ready') t.state = 'waiting'
  }
  return g
}
function glance(g: T.Goal): T.GoalGlance {
  const t = g.tasks, on = g.stage === 'going'
  const next = on ? t.find((x) => x.state === 'try') ?? t.find((x) => x.state === 'ready' && x.who === 'you') ?? t.find((x) => x.state === 'working') ?? t.find((x) => x.state === 'ready') : undefined
  return {
    id: g.id, title: g.title, stage: g.stage, done: t.filter((x) => x.state === 'done').length, total: t.length,
    yours: on ? t.filter((x) => x.state === 'ready' && x.who === 'you').length : 0, working: t.filter((x) => x.state === 'working').length, toTry: t.filter((x) => x.state === 'try').length, stuck: t.filter((x) => x.state === 'stuck').length,
    asks: g.busy ? undefined : g.redraw ? 'redraw' : g.stage === 'asking' && g.ask ? 'question' : g.stage === 'told' ? 'meaning' : g.stage === 'drawn' ? 'draft' : undefined,
    next: next && { id: next.id, title: next.title, who: next.who }, shape: t.map((x) => ({ id: x.id, needs: x.needs, state: x.state, who: x.who })), doneAt: g.doneAt,
  }
}
const view = (g: T.Goal): T.Goal => { const { shape: _s, ...rest } = glance(g); return JSON.parse(JSON.stringify({ ...g, ...rest })) }
function make(project: string, id: string, title: string, stage: T.GoalStage, tasks: Seed[], more: Partial<T.Goal> = {}): T.Goal {
  const g = { id, title, project, words: title, detail: 'even', stage, interview: [], tasks: tasks.map(task), done: 0, total: 0, yours: 0, working: 0, toTry: 0, stuck: 0, createdAt: iso(4000), ...more } as T.Goal
  goals.push({ goal: settle(g), timers: [] })
  return g
}

// ── Miracle: a coding goal under way ─────────────────────────────────────────
const PUSH_MEANING: T.GoalMeaning = {
  says: 'When something is waiting on you, your phone says so, once, and takes you straight to it. Nothing else ever makes it buzz.',
  done: ['A question on the home page reaches the phone within a minute.', 'Pressing the notice opens that question.', 'Finished work to try shows as a count on the app’s icon, without a sound.'],
  limits: ['Only over your own network: nothing goes through a service you do not run, apart from the phone maker’s own delivery.', 'One notice per question, never a second one.'],
  leave: ['The home page itself', 'How questions are written'],
}
make('miracle', 'push', 'Tell me on my phone when something needs me', 'going', [
  { id: 'push.1', title: 'Find out what an installed iPhone app may receive', kind: 'look', state: 'done', why: 'We know what the phone allows before building for it.', doneAt: iso(2600), findings: { at: iso(2600), text: 'An app added to the Home Screen from Safari **can** receive notices since iOS 16.4, but only after you allow it from inside the app, on a press.\n\n- It needs a small file the phone fetches (a service worker). Miracle already has one.\n- Notices are delivered by Apple, so the hub must be able to reach `web.push.apple.com`.\n- A count on the icon works without any sound.', sources: [{ title: 'WebKit: Web Push for Web Apps on iOS', url: 'https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/' }, { title: 'web/public/sw.js in this project' }] } },
  { id: 'push.2', title: 'Which things are worth a buzz?', kind: 'think', state: 'done', why: 'One rule for what may interrupt you.', doneAt: iso(2400), question: 'What should make the phone buzz?', options: [{ label: 'Only questions that wait on me', why: 'The quietest. Finished work shows as a count.' }, { label: 'Questions and finished work' }, { label: 'Everything the home page shows' }], answer: 'Only questions that wait on me' },
  { id: 'push.3', title: 'Keep each phone’s address safely', kind: 'code', state: 'done', needs: ['push.1'], why: 'The hub remembers where to reach each of your devices.', doneAt: iso(1500), doneWhen: 'npm test -- trumpet', steps: steps(['A table for devices', 'Save and forget a device', 'Keys kept in the vault', 'Test: a device survives a restart'], 4), change: { id: 'c7f2a91' } },
  { id: 'push.4', title: 'Send a notice when a question appears', kind: 'code', state: 'try', needs: ['push.2', 'push.3'], why: 'A new question reaches every phone you allowed.', doneWhen: 'npm test -- trumpet', size: 'm', steps: steps(['Listen for new questions', 'Write the notice in one plain line', 'Send to every device, forget dead ones', 'Never send the same one twice', 'Test with a pretend phone'], 5),
    errand: { id: 'er_gpush', state: 'review_ready', summary: 'A new question on the home page now sends one notice to each phone you allowed. If a phone has been removed, it is quietly forgotten.\n\n**Try it:** ask the assistant anything that needs a decision, with the app closed on your phone.', verdict: 'pass', doubts: ['A question that is answered within a few seconds still sends its notice.'], filesChanged: 5, shot: true } },
  { id: 'push.5', title: 'Ask to allow notices, on a press', kind: 'code', state: 'working', needs: ['push.1'], why: 'The phone asks once, from a button you pressed.', doneWhen: 'npm test -- phone', steps: steps(['A row under More: “Notices on this phone”', 'Ask the phone when it is pressed', 'Say plainly when the phone refused', 'Test on a narrow window'], 1, true),
    errand: { id: 'er_gask', state: 'working', doing: 'Asking the phone for permission when the row is pressed', percent: 42 } },
  { id: 'push.6', title: 'Allow it on your iPhone', kind: 'hands', needs: ['push.5'], why: 'Your phone is one of the devices.', steps: steps(['Open Miracle from the Home Screen', 'More, then “Notices on this phone”', 'Press Allow when the phone asks']) },
  { id: 'push.7', title: 'Open the right question from the notice', kind: 'code', needs: ['push.4'], why: 'Pressing a notice lands on what it is about.', doneWhen: 'npm test -- phone', steps: steps(['Carry the question’s address in the notice', 'Open or focus the app there', 'Test: pressed twice opens once']) },
  { id: 'push.8', title: 'A count on the icon for work to try', kind: 'code', needs: ['push.4'], guess: true, why: 'Finished work is visible without a sound.', steps: steps(['Count finished work', 'Set and clear the count']) },
  { id: 'push.9', title: 'Live with it for two days', kind: 'hands', needs: ['push.6', 'push.7', 'push.8'], why: 'It buzzes when it should and never otherwise.', steps: steps(['Day one: note every buzz', 'Day two: note anything it missed']) },
], { meaning: PUSH_MEANING, approvedAt: iso(2700), interview: [{ question: 'What should make the phone buzz?', answer: 'Only questions that wait on me', at: iso(2800) }, { question: 'Which phones?', answer: 'My iPhone, installed from Safari', at: iso(2790) }] })

// a redraw waiting: he said what he found, and the tree changed
{
  const g = make('miracle', 'share', 'Share a page with someone outside for a day', 'going', [
    { id: 'share.1', title: 'Choose how the page gets out', kind: 'think', state: 'done', why: 'One way out, decided once.', doneAt: iso(3000), question: 'How should a page leave your network?', options: [{ label: 'A tunnel that opens for a day' }, { label: 'Copy it to a public host' }], answer: 'A tunnel that opens for a day' },
    { id: 'share.2', title: 'Install the tunnel program', kind: 'hands', why: 'The machine can open a way out.', steps: steps(['Download cloudflared', 'Put it on the path', 'Run it once to see it start']) },
    { id: 'share.3', title: 'Open a link that closes itself', kind: 'code', needs: ['share.1', 'share.2'], why: 'A page gets an address that works for 24 hours.', steps: steps(['Start the tunnel for one page', 'Close it after a day', 'Show the link and when it ends']) },
    { id: 'share.4', title: 'Hold what strangers send until you look', kind: 'code', needs: ['share.3'], why: 'Nothing typed by an outsider reaches an agent unseen.', steps: steps(['Queue what comes in', 'A card on the home page', 'Test: nothing passes unapproved']) },
    { id: 'share.5', title: 'Send one to a friend', kind: 'hands', needs: ['share.4'], guess: true, why: 'Someone outside opened it and it closed by itself.' },
  ], { approvedAt: iso(2900), meaning: { says: 'You can hand one page to someone outside your network for a day, and it closes by itself.', done: ['A link that works from anywhere for 24 hours.', 'Anything a stranger sends waits for you.'], limits: ['Only the one page, never the hub.'], leave: ['Sign-in'] } })
  const after: T.GoalTask[] = JSON.parse(JSON.stringify(g.tasks.filter((t) => t.id !== 'share.2')))
  after.splice(1, 0, task({ id: 'share.6', title: 'Use the tunnel Tailscale already has', kind: 'look', why: 'We know whether Funnel can do it with nothing new installed.' }), task({ id: 'share.7', title: 'Turn Funnel on for this machine', kind: 'hands', needs: ['share.6'], why: 'The machine may open a way out.', steps: steps(['Open the Tailscale admin page', 'Allow Funnel for hubpc']) }))
  const t3 = after.find((t) => t.id === 'share.3')!; t3.needs = ['share.1', 'share.7']; t3.title = 'Open a Funnel link that closes itself'
  g.redraw = { at: iso(18), because: 'I do not want to install cloudflared. Tailscale is already on this machine and has something called Funnel.', says: 'Then nothing new needs installing. I would first check that Funnel can open one page and close it again, then you turn it on once. The rest stays as it was.', tasks: settle({ ...g, tasks: after }, after).tasks, added: ['share.6', 'share.7'], removed: [{ id: 'share.2', title: 'Install the tunnel program' }], changed: [{ id: 'share.3', what: ['its name', 'what it needs'] }] }
}

// a draft waiting for his approval
make('miracle', 'meaning', 'Search my notes by what they mean, not only their words', 'drawn', [
  { id: 'd1', title: 'Which model turns a note into numbers?', kind: 'look', why: 'We know which local model is good and small enough.' },
  { id: 'd2', title: 'How fresh must it be?', kind: 'think', why: 'One rule for when a note is read again.', question: 'When should a changed note be searchable by meaning?', options: [{ label: 'Within a minute', why: 'Costs a little of the GPU all day.' }, { label: 'Overnight', why: 'Free, but today’s notes are found by their words only.' }] },
  { id: 'd3', title: 'Keep the numbers beside each note', kind: 'code', needs: ['d1'], why: 'Every note has its meaning stored.', steps: steps(['A table for meanings', 'Fill it for every note', 'Refill when a note changes']) },
  { id: 'd4', title: 'Read new notes as they change', kind: 'code', needs: ['d2', 'd3'], why: 'New notes join without you doing anything.', steps: steps(['Queue changed notes', 'Read them when the GPU is free']) },
  { id: 'd5', title: 'Blend both kinds of search', kind: 'code', needs: ['d3'], why: 'One box finds by word and by meaning.', steps: steps(['Ask both', 'Merge the two lists', 'Say why each was found']) },
  { id: 'd6', title: 'Try twenty searches you remember failing', kind: 'hands', needs: ['d4', 'd5'], why: 'It finds what the old search missed.', steps: steps(['Write down ten things you could not find', 'Search for each', 'Mark what is still missing']) },
  { id: 'd7', title: 'Tune what it gets wrong', kind: 'code', needs: ['d6'], guess: true, why: 'The misses from your test are fixed.' },
], { meaning: { says: 'Typing what you remember about a note finds it, even when you remember none of its words.', done: ['“that idea about the rail on the right” finds the note.', 'It works with the network unplugged.'], limits: ['Local model only.', 'Search stays as fast as it is now.'], leave: ['How notes are written and saved'] }, interview: [{ question: 'Where should this run?', answer: 'Only on this machine', at: iso(300) }, { question: 'What matters more?', answer: 'Finding the note, even if it takes a second', at: iso(298) }] })

// finished, with its record
make('miracle', 'signin', 'Sign in once and stay signed in', 'done', [
  { id: 's1', title: 'What makes it forget me?', kind: 'look', state: 'done', why: 'We know why it asked again each morning.', doneAt: iso(9000), findings: { at: iso(9000), text: 'The sign-in was kept for **12 hours** and never renewed while you used it.', sources: [{ title: 'server/core/sigil.ts' }] } },
  { id: 's2', title: 'Renew the sign-in while it is used', kind: 'code', state: 'done', needs: ['s1'], why: 'Using the hub keeps you signed in.', doneAt: iso(8600), steps: steps(['Renew on every visit', 'Thirty days without a visit ends it', 'Test both'], 3), change: { id: 'a41c0de' } },
  { id: 's3', title: 'Trust devices on your own network', kind: 'code', state: 'done', needs: ['s1'], why: 'Your own machines never ask.', doneAt: iso(8300), steps: steps(['Know a tailnet address', 'A switch per person', 'Test'], 3), change: { id: 'b5290af' } },
  { id: 's4', title: 'Use it for a week', kind: 'hands', state: 'done', needs: ['s2', 's3'], why: 'It never asked again.', doneAt: iso(1200), steps: steps(['Phone', 'Laptop', 'After a restart of the hub'], 3) },
], { doneAt: iso(1200), approvedAt: iso(9100), record: 'It used to ask for the password every morning. The sign-in lasted twelve hours and was never renewed.\n\n**What changed**\n- Using the hub renews the sign-in; thirty quiet days end it.\n- Devices on your own network can be trusted per person.\n\n**What you decided:** thirty days, not forever.\n\nA week of use on the phone and the laptop, across one restart: it did not ask again.', meaning: { says: 'You sign in once on a device and it stays signed in while you keep using it.', done: ['A week without being asked.'], limits: ['A lost phone can still be signed out from another device.'], leave: [] } })

// ── The Mustang: real-world work, with guesses ───────────────────────────────
make('mustang', 'running', 'Get the Mustang running again', 'going', [
  { id: 'm1', title: 'Does it get spark?', kind: 'hands', state: 'done', why: 'We know whether the ignition side is alive.', doneAt: iso(4300), steps: steps(['Pull one plug wire', 'Hold the tester to it', 'Have someone crank'], 3), body: 'Weak orange spark on all eight. Points look burnt.' },
  { id: 'm2', title: 'Does fuel reach the carburettor?', kind: 'hands', why: 'We know whether the fuel side is alive.', steps: steps(['Pull the fuel line at the carb into a jar', 'Crank for five seconds', 'Look and smell: is it fuel, and is it clean?']), hours: 0.5 },
  { id: 'm3', title: 'Read the compression on all eight', kind: 'hands', why: 'We know the engine itself is healthy.', steps: steps(['Borrow the gauge from Dale', 'Warm is better, cold will do', 'Write down each cylinder']), waitingOn: 'Dale’s compression gauge', checkBack: day(2), hours: 1.5 },
  { id: 'm4', title: 'What does a 289 need to idle?', kind: 'look', state: 'done', why: 'We know the numbers to tune toward.', doneAt: iso(4000), findings: { at: iso(4000), text: 'For a 1966 289 two-barrel:\n\n- Points gap **0.017 in**, dwell 26 to 31 degrees\n- Timing **6 degrees before top** at idle, vacuum line off\n- Plugs gapped **0.034 in**\n- Idle 575 to 600 rpm in gear', sources: [{ title: '1966 Ford shop manual, group 9' }, { title: 'Vintage Mustang Forum: 289 tune-up numbers', url: 'https://www.vintage-mustang.com/' }] } },
  { id: 'm5', title: 'Decide: rebuild the carb or replace it', kind: 'think', needs: ['m2'], why: 'One way forward for the fuel side.', question: 'Rebuild the Autolite 2100 or buy another?', options: [{ label: 'Rebuild it', why: 'About $45 and an afternoon. Keeps it original.' }, { label: 'Buy a rebuilt one', why: 'About $260. Faster, and it comes tested.' }] },
  { id: 'm6', title: 'New points, condenser, cap and rotor', kind: 'hands', needs: ['m1', 'm4'], why: 'A strong blue spark at every plug.', steps: steps(['Order the tune-up kit', 'Fit points and condenser, gap to 0.017', 'Cap and rotor', 'Check the spark again']), cost: 62, due: day(5), hours: 2 },
  { id: 'm7', title: 'Sort the fuel side', kind: 'hands', needs: ['m5'], guess: true, why: 'Clean fuel at the right pressure.', cost: 45 },
  { id: 'm8', title: 'Whatever the compression says', kind: 'hands', needs: ['m3'], guess: true, why: 'Nothing mechanical stands in the way.' },
  { id: 'm9', title: 'Fresh battery and clean grounds', kind: 'hands', why: 'It cranks strongly every time.', steps: steps(['Charge and load-test the battery', 'Clean both battery posts', 'Clean the engine-to-body ground strap']), cost: 140, hours: 1 },
  { id: 'm10', title: 'First start, and set the timing', kind: 'hands', needs: ['m6', 'm7', 'm8', 'm9'], why: 'It starts, idles and stays running.', steps: steps(['Fire extinguisher within reach', 'Start it', 'Timing light: 6 degrees before top', 'Idle mixture screws', 'Let it reach temperature']) },
  { id: 'm11', title: 'Brakes hold before it moves', kind: 'hands', why: 'It can be stopped.', steps: steps(['Pedal feel', 'Look for leaks at all four wheels', 'Top up the fluid']) },
  { id: 'm12', title: 'Around the block', kind: 'hands', needs: ['m10', 'm11'], why: 'It drives.' },
], { approvedAt: iso(4400), meaning: { says: 'The Mustang starts on the key, idles by itself and can be driven around the block. It has sat for three years, so first we find out what is actually wrong before buying anything.', done: ['Starts within a few seconds, hot or cold.', 'Idles without your foot on it.', 'One drive around the block and back.'], limits: ['Keep the original engine.', 'About $500 before asking again.'], leave: ['Paint and interior', 'The radio'] }, interview: [{ question: 'What does it do when you turn the key?', answer: 'Cranks but will not fire', at: iso(4500) }, { question: 'How long has it sat?', answer: 'About three years', at: iso(4499) }, { question: 'What tools do you have?', answer: 'Hand tools, a timing light, a multimeter', at: iso(4498) }] })

// ── An app from scratch, mid-interview ───────────────────────────────────────
make('pantry', 'app', 'An app that knows what is in the pantry', 'asking', [], {
  createdAt: iso(40), words: 'An app that knows what is in the pantry and tells me what to buy',
  interview: [{ question: 'Who will use it?', answer: 'Wren and me', at: iso(38) }, { question: 'Where will you have it open?', answer: 'On our phones, in the kitchen and in the shop', at: iso(37) }],
  ask: { id: 'q3', text: 'How should things get into it?', why: 'This decides most of what has to be built.', many: true, options: [{ label: 'Type them in', hint: 'Simple, slow' }, { label: 'Scan the barcode', hint: 'Needs the camera' }, { label: 'Photograph the receipt', hint: 'The model reads it' }, { label: 'Say it out loud' }] }, left: 3,
})

// ── An older, large plan: forty steps, shown as a goal that rests ────────────
{
  const parts: [string, string[]][] = [
    ['Rooms', ['Read a room from its files', 'Score a run', 'Keep every run', 'A room that needs the network', 'Rooms in a folder of their own', 'A room made from a real bug']],
    ['Harness', ['One loop for every model', 'Tools the model may call', 'Cut the context when it is full', 'Retry a tool that failed', 'Stop when nothing changes', 'Record every step', 'Replay a run']],
    ['Models', ['Local engine through one door', 'Sampling per model', 'A grammar for tool calls', 'Thinking kept out of the answer', 'Two models, one checks the other', 'Cloud lanes, off by default']],
    ['Presets', ['Presets as files', 'Try a preset on one room', 'Compare two presets', 'Pick the best per kind of work', 'A preset can name its own tools']],
    ['Reports', ['A table of runs', 'Why a run failed, in a sentence', 'Charts over time', 'A page per campaign', 'Send the report to the hub']],
    ['Campaigns', ['Many rooms, many presets', 'Run overnight', 'Carry on after a crash', 'Spend limit', 'Only rerun what changed', 'Seeds that make it repeatable']],
    ['Hub', ['Suggest a note’s kind', 'Sharpen a note into a brief', 'An advisory panel', 'A second reader for diffs', 'Read a photo of the workbench']],
  ]
  const tasks: Seed[] = []
  let n = 0
  parts.forEach(([part, list], pi) => list.forEach((title, i) => {
    n++
    const id = `${pi + 1}.${i + 1}`, done = n <= 27 || (pi === 6 && i < 2)
    tasks.push({ id, title, kind: 'code', state: done ? 'done' : 'waiting', needs: i > 0 && (i % 3 !== 0 || pi % 2 === 0) ? [`${pi + 1}.${i}`] : pi > 0 && i === 0 ? [`${pi}.1`] : [], why: `${part}: ${title.toLowerCase()}.`, doneAt: done ? iso(20000 - n * 300) : undefined, steps: i % 4 === 1 ? steps(['Write it', 'Test it', 'Use it on a real run'], done ? 3 : 0).map((s, k) => ({ ...s, node: `${id}.${k + 1}` })) : [] })
  }))
  make('talent', '1', 'Get the most out of local models', 'resting', tasks, { old: true, createdAt: iso(60000) })
}
make('lantern', '1', 'Keep the site up', 'resting', [
  { id: '1.1', title: 'Watch that it answers', kind: 'code', state: 'done', why: 'A check every five minutes.', doneAt: iso(30000) },
  { id: '1.2', title: 'Restart it when it does not', kind: 'code', state: 'done', needs: ['1.1'], why: 'It comes back by itself.', doneAt: iso(29000) },
  { id: '1.3', title: 'Tell me when it restarted twice', kind: 'code', needs: ['1.2'], why: 'A real fault reaches you.' },
  { id: '1.4', title: 'Weekly: read the bug list', kind: 'hands', why: 'The list stays short.' },
], { old: true })

// ── history: what was kept, changed by hand, and undone ──────────────────────
const change = (id: string, mins: number, title: string, kind: T.ChangeKind, files: number, added: number, removed: number, more: Partial<T.Change> = {}): T.Change => ({ id, at: iso(mins), title, kind, files, added, removed, sent: true, ...more, canUndo: kind === 'papers' ? false : more.canUndo ?? true })
const histories: Record<string, T.ProjectHistory> = {
  miracle: { unsaved: 2, more: true, branch: 'main', github: { repo: 'aschanken/miracle', url: 'https://github.com/aschanken/miracle', private: true, state: 'waiting', behind: 2, why: 'GitHub did not answer a minute ago. It will be tried again shortly.', lastSentAt: iso(190), canMake: true }, changes: [
    change('e19b7c2', 14, 'The plan and notes for “Tell me on my phone when something needs me”', 'papers', 3, 41, 6, { sent: false }),
    change('e08d4b1', 21, 'A note on “Send a test message to my phone”', 'papers', 1, 5, 0, { sent: false }),
    change('d02a6f1', 55, 'You changed 2 files: web/src/mobile.css, web/src/phone.ts', 'yours', 2, 18, 4, { sent: false }),
    change('c7f2a91', 1500, 'Keep each phone’s address safely', 'kept', 6, 212, 9, { task: 'push.3', errand: 'er_gdev' }),
    change('b90e113', 2100, 'Took back out: “Show the weather on the home page”', 'undo', 4, 3, 96, { undoes: '9a3f6d0' }),
    change('9a3f6d0', 2300, 'Show the weather on the home page', 'kept', 4, 96, 3, { undoneBy: 'b90e113', canUndo: false }),
    change('b5290af', 8300, 'Trust devices on your own network', 'kept', 5, 140, 22, { task: 's3' }),
    change('a41c0de', 8600, 'Renew the sign-in while it is used', 'kept', 3, 58, 11, { task: 's2' }),
    change('7c1d5e8', 9400, 'Brought in from GitHub: 3 changes made elsewhere', 'other', 7, 88, 40),
  ] },
  mustang: { unsaved: 0, more: false, github: { state: 'none', behind: 0, canMake: true }, changes: [
    change('f3c0a17', 4000, 'What a 289 needs to idle: findings', 'papers', 1, 14, 0, { sent: false, task: 'm4' }),
    change('e77b2d4', 4300, 'Spark test done, with your note', 'papers', 1, 6, 1, { sent: false, task: 'm1' }),
    change('d1a9e02', 4400, 'The plan for “Get the Mustang running again”', 'papers', 13, 190, 0, { sent: false }),
  ] },
}
const LOOKS: Record<string, Partial<T.UndoLook>> = {
  c7f2a91: { clean: false, files: ['server/trumpet/devices.ts', 'server/trumpet/index.ts', 'test/trumpet.test.ts', 'web/src/views/Settings.tsx'], affects: [{ id: 'er_gpush', title: 'Send a notice when a question appears (finished, waiting for you to try)', must: true }] },
  a41c0de: { clean: true, files: ['server/core/sigil.ts', 'test/sigil.test.ts'], affects: [{ id: 'b5290af', title: 'Trust devices on your own network', must: false }] },
  '9a3f6d0': { clean: false, files: [], affects: [], why: 'It was already taken back out.' },
}
const historyOf = (p: string): T.ProjectHistory => (histories[p] ??= { unsaved: 0, more: false, github: { state: 'none', behind: 0, canMake: true }, changes: [] })

// ── the interview the picture gives ──────────────────────────────────────────
const SCRIPT: T.GoalQuestion[] = [
  { id: 'q1', text: 'Who is it for?', why: 'So I know whose habits to build around.', options: [{ label: 'Only me' }, { label: 'Me and Wren' }, { label: 'Anyone I give it to' }] },
  { id: 'q2', text: 'Where will you use it most?', options: [{ label: 'On my phone', hint: 'Small screen, one hand' }, { label: 'At the laptop' }, { label: 'Both, equally' }] },
  { id: 'q3', text: 'What would make you say it is finished?', why: 'This becomes the top of the tree.', options: [{ label: 'I used it for a week without swearing' }, { label: 'It does the one main thing well' }, { label: 'Someone else could use it without me explaining' }] },
  { id: 'q4', text: 'What must it never do?', many: true, options: [{ label: 'Send anything off this machine' }, { label: 'Cost money to run' }, { label: 'Need the internet to work' }, { label: 'Change things without asking' }] },
]
/** A finer cut asks more, a broader one less. */
const MORE: T.GoalQuestion[] = [
  { id: 'q5', text: 'What do you already have that it should use?', why: 'So nothing is built or bought twice.', options: [{ label: 'Nothing yet' }, { label: 'Some notes and a list' }, { label: 'An older attempt' }] },
  { id: 'q6', text: 'How much of it do you want to do yourself?', options: [{ label: 'As little as possible' }, { label: 'The parts I enjoy' }, { label: 'Most of it, with help' }] },
]
const scriptOf = (g: T.Goal): T.GoalQuestion[] => (g.detail === 'broad' ? SCRIPT.slice(0, 2) : g.detail === 'fine' ? [...SCRIPT, ...MORE] : SCRIPT)
const ORDER: T.GoalDetail[] = ['broad', 'even', 'fine']
const open = (t: T.GoalTask) => !t.guess && t.state !== 'done' && t.state !== 'try' && t.state !== 'working' && t.state !== 'stuck'
/** The same tree cut finer or broader, the way the hub's model would: open tasks are split or joined, finished ones stay. */
function cut(g: T.Goal, from: T.GoalDetail, to: T.GoalDetail): Pick<T.GoalRedraw, 'tasks' | 'added' | 'removed' | 'changed' | 'says'> {
  const far = Math.abs(ORDER.indexOf(to) - ORDER.indexOf(from)) > 1
  let tasks: T.GoalTask[] = JSON.parse(JSON.stringify(g.tasks))
  settle({ ...g, tasks }, tasks)
  const added: string[] = [], removed: T.GoalRedraw['removed'] = [], changed: T.GoalRedraw['changed'] = []
  const note = (id: string, what: string) => { const c = changed.find((x) => x.id === id); if (c) { if (!c.what.includes(what)) c.what.push(what) } else if (!added.includes(id)) changed.push({ id, what: [what] }) }
  if (ORDER.indexOf(to) > ORDER.indexOf(from)) {
    // finer: the first step of a task becomes a task of its own, and of a long one the last step too
    let n = 0
    for (const t of [...tasks]) {
      if (!open(t) || t.steps.length < (far ? 2 : 3) || t.steps.some((s) => s.state !== 'todo' || s.node)) continue
      const piece = (text: string, needs: string[]) => { const id = `${t.id}.${String.fromCharCode(97 + n++ % 26)}${n}`; const x = task({ id, title: text.replace(/\.$/, ''), kind: t.kind, needs, why: `One part of “${t.title}”, small enough for one sitting.`, hours: t.hours ? Math.round(t.hours * 5) / 10 : undefined }); added.push(id); return x }
      const first = piece(t.steps[0].text, t.needs)
      tasks.splice(tasks.indexOf(t), 0, first)
      t.steps = t.steps.slice(1).map((s, i) => ({ ...s, id: String(i) })); t.needs = [first.id]; note(t.id, 'its steps'); note(t.id, 'what it needs')
      if (t.steps.length >= (far ? 3 : 4)) {
        const last = piece(t.steps[t.steps.length - 1].text, [t.id])
        for (const up of tasks) if (up !== last && up.needs.includes(t.id)) { up.needs = up.needs.map((x) => (x === t.id ? last.id : x)); note(up.id, 'what it needs') }
        tasks.splice(tasks.indexOf(t) + 1, 0, last); t.steps = t.steps.slice(0, -1)
      }
    }
  } else {
    // broader: a task that only one other waits for goes into that one, and tasks that feed the same thing become one
    const into = (keep: T.GoalTask, gone: T.GoalTask, before: boolean) => {
      const part = gone.steps.length ? gone.steps : steps([gone.title])
      keep.steps = (before ? [...part, ...keep.steps] : [...keep.steps, ...part]).map((s, i) => ({ ...s, id: String(i) }))
      keep.needs = [...new Set([...keep.needs.filter((x) => x !== gone.id), ...gone.needs])].filter((x) => x !== keep.id)
      if (gone.cost) keep.cost = (keep.cost ?? 0) + gone.cost
      if (gone.hours) keep.hours = (keep.hours ?? 0) + gone.hours
      for (const up of tasks) if (up.needs.includes(gone.id)) up.needs = [...new Set(up.needs.map((x) => (x === gone.id ? keep.id : x)))]
      tasks = tasks.filter((x) => x !== gone); removed.push({ id: gone.id, title: gone.title }); note(keep.id, 'its steps'); note(keep.id, 'what it needs')
      settle({ ...g, tasks }, tasks)
    }
    let left = far ? 9 : 2
    for (let again = true; again && left > 0;) {
      again = false
      for (const t of tasks) {
        if (!open(t)) continue
        const below = t.needs.length === 1 ? tasks.find((x) => x.id === t.needs[0]) : undefined
        if (below && open(below) && below.feeds.length === 1 && below.kind === t.kind && !below.waitingOn) { into(t, below, true); left--; again = true; break }
        const twin = tasks.find((x) => x !== t && open({ ...x, guess: undefined }) && x.kind === t.kind && !x.waitingOn && !t.waitingOn && x.feeds.length > 0 && x.feeds.join() === t.feeds.join())
        if (twin) { into(t, twin, false); left--; again = true; break }
      }
    }
  }
  settle({ ...g, tasks }, tasks)
  const says = !added.length && !removed.length ? '' : added.length
    ? `I cut ${changed.filter((c) => c.what.includes('its steps')).length === 1 ? 'one open task' : `${changed.filter((c) => c.what.includes('its steps')).length} open tasks`} into smaller ones: ${added.length} ${added.length === 1 ? 'task is' : 'tasks are'} new, each small enough for one sitting. Nothing that is finished or under way was touched.`
    : `I joined ${removed.length + new Set(changed.filter((c) => c.what.includes('its steps')).map((c) => c.id)).size} open tasks into ${new Set(changed.filter((c) => c.what.includes('its steps')).map((c) => c.id)).size === 1 ? 'one bigger piece' : 'bigger pieces'}. Their steps are all still there. Nothing that is finished or under way was touched.`
  return { tasks, added, removed, changed: changed.filter((c) => tasks.some((t) => t.id === c.id)), says }
}
function drawn(g: T.Goal): T.GoalTask[] {
  const p = g.id
  const who = g.interview.find((t) => /who/i.test(t.question))?.answer ?? 'you'
  return [
    task({ id: `${p}.1`, title: 'Look at what is already there', kind: 'look', why: 'Nothing is built twice.' }),
    task({ id: `${p}.2`, title: 'Decide the one main thing', kind: 'think', why: 'Everything else waits behind it.', question: 'If it could only do one thing, what would that be?', options: [{ label: 'The thing in the goal’s own words' }, { label: 'Something smaller that I can use this week' }] }),
    task({ id: `${p}.3`, title: 'The smallest version that works', kind: 'code', needs: [`${p}.1`, `${p}.2`], why: 'It does the main thing, plainly.', steps: steps(['Keep the data', 'One screen that shows it', 'One way to change it', 'A test that proves it']) }),
    task({ id: `${p}.4`, title: `Use it yourself for two days`, kind: 'hands', needs: [`${p}.3`], why: `It holds up in real use by ${who.toLowerCase()}.`, steps: steps(['Day one', 'Day two', 'Write down what annoyed you']) }),
    task({ id: `${p}.5`, title: 'Make it good on the phone', kind: 'code', needs: [`${p}.3`], why: 'One thumb is enough.', steps: steps(['Narrow layout', 'Big targets', 'Works from the Home Screen']) }),
    task({ id: `${p}.6`, title: 'Fix what the two days showed', kind: 'code', needs: [`${p}.4`], guess: true, why: 'The annoyances are gone.' }),
    task({ id: `${p}.7`, title: 'Call it finished, or say what is missing', kind: 'think', needs: [`${p}.5`, `${p}.6`], guess: true, why: 'You said it is done.' }),
  ]
}
/** A first draft at the goal's own level. */
const drawnAt = (g: T.Goal): T.GoalTask[] => { const even = drawn(g); return g.detail === 'even' ? even : cut({ ...g, stage: 'drawn', tasks: even }, 'even', g.detail).tasks }

export function installGoals(on: On, log: Log, ctx: { projects: T.Project[]; errands: T.Errand[]; errand: (p: Partial<T.Errand> & { id: string; title: string }) => T.Errand }) {
  // the projects these goals belong to, and the work behind the coding tasks
  ctx.projects.push(
    { id: 'mustang', name: '’66 Mustang', path: '', kept: true, repo: false, area: 'Garage', budget: 500, status: 'active', goals: ['Get it running and around the block.'], dispensation: 'ask_first', plugins: [], stats: { leaves: 12, done: 2, working: 0, blocked: 0, review: 0 }, updatedAt: iso(300), track: { mine: 9, overdue: 0, waiting: 1, spent: 0, toSpend: 247, files: 0, parts: 0, next: { id: 'm2', title: 'Does fuel reach the carburettor?' } } },
    { id: 'pantry', name: 'Pantry', path: '', kept: true, repo: false, area: 'Home', status: 'new', goals: [], dispensation: 'ask_first', plugins: [], stats: { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 }, updatedAt: iso(37) },
  )
  ctx.errands.push(
    ctx.errand({ id: 'er_gpush', title: 'Send a notice when a question appears', node: 'push.4', state: 'review_ready', branch: 'errand/er_gpush', summary: 'A new question on the home page now sends one notice to each phone you allowed.', spent: { minutes: 19, tokens: 180000 }, checklist: [{ text: 'Listen for new questions', done: true }, { text: 'Send to every device', done: true }, { text: 'Never twice', done: true }], seal: { check: { command: 'npm test -- trumpet', exitCode: 0, output: '✔ one notice per question (22ms)\n✔ a dead device is forgotten (9ms)\n✔ nothing is sent for finished work (4ms)\nℹ pass 3\nℹ fail 0' }, diffSummary: 'A new question on the home page now sends one notice to each phone you allowed.', filesChanged: 5, verdict: 'pass', sealedAt: iso(26) } }),
    ctx.errand({ id: 'er_gask', title: 'Ask to allow notices, on a press', node: 'push.5', state: 'working', spent: { minutes: 7, tokens: 61000 }, checklist: [{ text: 'A row under More', done: true }, { text: 'Ask the phone when pressed', done: false }, { text: 'Say when the phone refused', done: false }], progress: { done: ['Added the row under More'], doing: 'Asking the phone for permission when the row is pressed', next: ['Say plainly when the phone refused'], percent: 42, at: iso(1) } }),
  )
  const said = (g: T.Goal, type: string, summary: string) => log(type, summary, g.project, { goal: g.id })
  const get = (m: RegExpMatchArray) => { const h = key(m.groups!.id, decodeURIComponent(m.groups!.goal)); if (!h) throw fail('That goal is not here.', 404); return h }
  const one = (g: T.Goal, id: string) => { const t = g.tasks.find((x) => x.id === decodeURIComponent(id)); if (!t) throw fail('That task is not in this goal.', 404); return t }
  const finish = (g: T.Goal) => { if (g.stage === 'going' && g.tasks.length && g.tasks.every((t) => t.state === 'done')) { g.stage = 'done'; g.doneAt = iso(0); g.record = `**${g.title}** is done.\n\n${g.tasks.map((t) => `- ${t.title}`).join('\n')}`; said(g, 'goal.done', `“${g.title}” is finished.`) } }
  /** Miracle takes the next task that is its own and can be done now, one at a time, the way a single GPU would. */
  const work = (h: Held) => {
    const g = h.goal
    if (g.stage !== 'going' || g.tasks.some((t) => t.state === 'working' && !t.errand?.id.startsWith('er_g'))) return
    const t = g.tasks.find((x) => x.state === 'ready' && x.who === 'miracle')
    if (!t) return
    begin(h, t)
  }
  const begin = (h: Held, t: T.GoalTask) => {
    const g = h.goal
    t.state = 'working'; t.trouble = undefined
    if (!t.steps.length && t.kind === 'code') t.steps = steps(['Read what is there', 'Make the change', 'Prove it with a test'])
    const id = `er_d${Date.now().toString(36)}`
    if (t.kind === 'code') { t.errand = { id, state: 'working', doing: t.steps[0]?.text, percent: 4 }; ctx.errands.push(ctx.errand({ id, title: t.title, project: g.project, node: t.id, state: 'working', spent: { minutes: 1, tokens: 9000 } })) }
    said(g, 'goal.changed', `Miracle began “${t.title}”.`)
    const n = Math.max(1, t.steps.length)
    let i = t.steps.findIndex((s) => s.state !== 'done'); if (i < 0) i = 0
    const tickStep = () => {
      if (t.state !== 'working' || !g.tasks.includes(t)) return
      if (t.steps[i]) t.steps[i].state = 'done'
      i++
      if (i < n) { if (t.steps[i]) t.steps[i].state = 'doing'; if (t.errand) { t.errand.doing = t.steps[i]?.text; t.errand.percent = Math.round((i / n) * 100) } said(g, 'goal.changed', `“${t.title}”: ${t.steps[i]?.text ?? 'working'}.`); h.timers.push(later(2600, tickStep) as unknown as number); return }
      if (t.kind === 'look') { t.state = 'try'; t.findings = { at: iso(0), text: `Here is what I found about **${t.title.replace(/\?$/, '').toLowerCase()}**.\n\n- It can be done with what is already on this machine.\n- Nothing has to be bought or installed.\n- One thing is uncertain and is marked as a guess in the tree.`, sources: [{ title: 'The project’s own files' }, { title: 'Notes you wrote about it' }] } }
      else { t.state = 'try'; const e = ctx.errands.find((x) => x.id === t.errand?.id); if (e) { e.state = 'review_ready'; e.summary = `“${t.title}” is built and its check passes.` } t.errand = { id: t.errand?.id ?? id, state: 'review_ready', summary: `It is built and its check passes.\n\n**Try it:** ${t.why}`, verdict: 'pass', filesChanged: 3 + (t.title.length % 4), shot: false } }
      said(g, 'goal.changed', t.kind === 'look' ? `Miracle found out: “${t.title}”. It is ready to read.` : `“${t.title}” is finished and waits for you to try it.`)
      work(h)
    }
    if (t.steps[i]) t.steps[i].state = 'doing'
    h.timers.push(later(2600, tickStep) as unknown as number)
  }
  const after = (h: Held) => { settle(h.goal); finish(h.goal); work(h) }

  on('GET', '/api/projects/:id/goals', (m) => goals.filter((h) => h.goal.project === m.groups!.id).map((h) => glance(h.goal)))
  on('POST', '/api/projects/:id/goals', (m, b) => {
    const words = String(b.words ?? '').trim()
    if (!words) throw fail('Say what the goal is, in a sentence.')
    const id = `g${Date.now().toString(36)}`
    const detail: T.GoalDetail = ORDER.includes(b.detail) ? b.detail : 'even'
    const g = make(m.groups!.id, id, words.length > 70 ? words.slice(0, 68).replace(/\s+\S*$/, '') + '…' : words, 'asking', [], { words, detail, createdAt: iso(0), busy: { what: 'asking', since: iso(0) } })
    g.left = scriptOf(g).length
    said(g, 'goal.named', `A new goal: “${g.title}”.`)
    later(2400, () => { if (g.stage !== 'asking') return; g.busy = undefined; g.ask = scriptOf(g)[0]; said(g, 'goal.asked', `Miracle has a question about “${g.title}”.`) })
    return view(g)
  })
  on('GET', '/api/projects/:id/goals/:goal', (m) => view(get(m).goal))
  on('PATCH', '/api/projects/:id/goals/:goal', (m, b) => { const g = get(m).goal; if (b.title) g.title = String(b.title); said(g, 'goal.changed', 'The goal was renamed.'); return view(g) })
  on('DELETE', '/api/projects/:id/goals/:goal', (m) => { const h = get(m); h.timers.forEach(clearTimeout); goals.splice(goals.indexOf(h), 1); said(h.goal, 'goal.changed', `“${h.goal.title}” was put away.`); return { ok: true } })
  const tell = (g: T.Goal) => {
    g.ask = undefined; g.busy = { what: 'meaning', since: iso(0) }
    later(3200, () => {
      const a = (i: number) => g.interview.filter((t) => !t.skipped)[i]?.answer
      g.busy = undefined; g.stage = 'told'
      g.meaning = { says: `${g.words.replace(/\.$/, '')}. ${a(0) ? `It is for ${a(0)!.toLowerCase()}. ` : ''}I would build the smallest version that does the main thing, have you use it, and only then decide the rest.`, done: [a(2) ?? 'It does the one main thing well.', 'You used it for two days and it held up.'], limits: (a(3) ?? 'Runs on this machine').split(/, | and /).map((x) => x.trim()).filter(Boolean), leave: ['Anything the goal does not name'] }
      said(g, 'goal.told', `Miracle said “${g.title}” back to you.`)
    })
  }
  on('POST', '/api/projects/:id/goals/:goal/answer', (m, b) => {
    const g = get(m).goal
    if (!g.ask) throw fail('No question is waiting.', 409)
    g.interview.push({ question: g.ask.text, answer: b.skip ? '' : String(b.answer ?? ''), skipped: b.skip ? true : undefined, at: iso(0) })
    const next: T.GoalQuestion | undefined = scriptOf(g)[g.interview.length]
    g.ask = undefined
    if (!next) { tell(g); return view(g) }
    g.busy = { what: 'asking', since: iso(0) }; g.left = Math.max(0, (g.left ?? 2) - 1)
    later(1700, () => { if (g.stage !== 'asking' || g.busy?.what !== 'asking') return; g.busy = undefined; g.ask = next; said(g, 'goal.asked', `Miracle has another question about “${g.title}”.`) })
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/back', (m) => {
    const g = get(m).goal
    if (g.stage === 'told') { g.stage = 'asking'; g.meaning = undefined }
    const last = g.interview.pop()
    const q = last ? [...SCRIPT, ...MORE, ...(g.project === 'pantry' ? [{ id: 'q3', text: 'How should things get into it?', many: true, options: [{ label: 'Type them in' }, { label: 'Scan the barcode' }, { label: 'Photograph the receipt' }, { label: 'Say it out loud' }] }] : [])].find((x) => x.text === last.question) : undefined
    g.busy = undefined; g.ask = q ?? { id: 'q0', text: last?.question ?? SCRIPT[0].text, options: [] }; g.left = (g.left ?? 0) + 1
    said(g, 'goal.asked', 'The last answer was taken back.')
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/enough', (m) => { const g = get(m).goal; tell(g); return view(g) })
  on('PUT', '/api/projects/:id/goals/:goal/meaning', (m, b) => { const g = get(m).goal; g.meaning = { says: String(b.says ?? ''), done: b.done ?? [], limits: b.limits ?? [], leave: b.leave ?? [] }; said(g, 'goal.changed', 'You corrected what the goal means.'); return view(g) })
  on('POST', '/api/projects/:id/goals/:goal/draw', (m) => {
    const g = get(m).goal
    startDrawing(g)
    return view(g)
  })
  // one turn of thinking at a time for a goal: a newer one makes the older one's result count for nothing
  const turns = new Map<T.Goal, number>()
  const turn = (g: T.Goal) => { const n = (turns.get(g) ?? 0) + 1; turns.set(g, n); return () => turns.get(g) === n }
  const startDrawing = (g: T.Goal) => {
    const still = turn(g)
    g.stage = 'drawing'; g.busy = { what: 'drawing', since: iso(0) }; g.trouble = undefined; g.tasks = []
    later(5200, () => { if (g.stage !== 'drawing' || !still()) return; g.busy = undefined; g.stage = 'drawn'; g.tasks = drawnAt(g); settle(g); said(g, 'goal.drawn', `A tree for “${g.title}” is drawn and waits for you.`) })
  }
  // the level of detail: before there is a tree it only steers what comes; after, the open tasks are cut again
  const recuts = new Map<T.Goal, T.GoalDetail>()
  let failOnce = new URLSearchParams(location.search).get('recut') === 'fail'
  const recut = (g: T.Goal) => {
    const to = recuts.get(g)!, still = turn(g)
    g.busy = { what: 'redrawing', since: iso(0) }
    later(3600, () => {
      if (!still()) return
      g.busy = undefined
      if (failOnce) { failOnce = false; g.trouble = 'The model stopped answering before the new tree was whole.'; said(g, 'goal.trouble', `Miracle could not redraw “${g.title}”.`); return }
      const r = cut(g, g.detail, to)
      recuts.delete(g)
      if (!r.says) { g.trouble = 'Miracle looked at the tree again and found nothing in it to change. Say it another way if something should.'; said(g, 'goal.changed', `“${g.title}” stays as it was.`); return }
      if (g.stage === 'drawn') { g.tasks = r.tasks; g.detail = to; settle(g); said(g, 'goal.drawn', `The tree for “${g.title}” was drawn again: ${r.says}`); return }
      g.redraw = { at: iso(0), because: ORDER.indexOf(to) > ORDER.indexOf(g.detail) ? 'You asked for more detail.' : 'You asked for less detail.', detail: to, ...r }
      said(g, 'goal.redrawn', `“${g.title}” has a changed tree waiting for you: ${r.says}`)
    })
  }
  on('POST', '/api/projects/:id/goals/:goal/detail', (m, b) => {
    const g = get(m).goal, to: T.GoalDetail = b.detail
    if (!ORDER.includes(to)) throw fail('detail is broad, even or fine')
    if (to === g.detail && !g.redraw?.detail && !recuts.has(g)) return view(g)
    if (g.stage === 'done') throw fail('This goal is reached. There is nothing left to cut.', 409)
    if (g.stage === 'asking' || g.stage === 'told' || g.stage === 'drawing') {
      g.detail = to
      if (g.left !== undefined) g.left = Math.max(0, scriptOf(g).length - g.interview.length - 1)
      said(g, 'goal.changed', `“${g.title}” will be planned at another level of detail.`)
      if (g.stage === 'drawing') startDrawing(g)
      return view(g)
    }
    g.trouble = undefined; g.redraw = undefined; recuts.delete(g)
    if (to === g.detail) { turn(g); g.busy = undefined; said(g, 'goal.changed', `“${g.title}” keeps its level of detail.`); return view(g) }
    recuts.set(g, to)
    said(g, 'goal.changed', `Asked for another level of detail in “${g.title}”.`)
    recut(g)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/again', (m) => {
    const g = get(m).goal
    if (g.busy || !g.trouble) return view(g)
    if (!recuts.has(g)) throw fail('There is nothing to try again.', 409)
    g.trouble = undefined; recut(g)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/approve', (m) => { const h = get(m), g = h.goal; g.stage = 'going'; g.old = undefined; g.approvedAt ??= iso(0); settle(g); said(g, 'goal.approved', `“${g.title}” is approved. Work begins.`); later(900, () => work(h)); return view(g) })
  on('POST', '/api/projects/:id/goals/:goal/rest', (m) => { const g = get(m).goal; g.stage = 'resting'; said(g, 'goal.changed', `“${g.title}” rests. Nothing new starts.`); return view(g) })
  on('POST', '/api/projects/:id/goals/:goal/tell', (m, b) => {
    const g = get(m).goal, text = String(b.text ?? '').trim()
    if (!text) throw fail('Say what you found.')
    g.busy = { what: 'redrawing', since: iso(0) }; g.redraw = undefined; g.trouble = undefined
    later(4200, () => {
      g.busy = undefined
      if (/^(nothing|never mind|no)\b/i.test(text)) { g.trouble = 'I could not see what should change from that. Say it another way, or change the tree by hand.'; said(g, 'goal.trouble', `Miracle could not redraw “${g.title}”.`); return }
      const tasks: T.GoalTask[] = JSON.parse(JSON.stringify(g.tasks))
      const open = tasks.filter((t) => t.state !== 'done' && t.state !== 'try' && t.state !== 'working')
      const guess = open.find((t) => t.guess), drop = open.find((t) => !t.guess && t !== guess && t.feeds.length > 0 && t.kind !== 'think')
      const added = task({ id: `n${Date.now().toString(36)}`, title: text.length > 46 ? `Deal with: ${text.slice(0, 40).replace(/\s+\S*$/, '')}…` : `Deal with: ${text.replace(/\.$/, '')}`, kind: g.tasks.some((t) => t.kind === 'hands') && !g.tasks.some((t) => t.kind === 'code') ? 'hands' : 'code', needs: drop ? drop.needs : [], why: 'What you found is taken care of.' })
      const changed: T.GoalRedraw['changed'] = []
      if (guess) { guess.guess = undefined; guess.title = guess.title.replace(/^Whatever .*$/, 'Act on what was found'); guess.needs = [...new Set([...guess.needs, added.id])]; changed.push({ id: guess.id, what: ['no longer a guess', 'what it needs'] }) }
      let out = tasks
      const removed: T.GoalRedraw['removed'] = []
      if (drop) { out = tasks.filter((t) => t !== drop); for (const t of out) if (t.needs.includes(drop.id)) { t.needs = [...new Set([...t.needs.filter((n) => n !== drop.id), added.id])]; if (!changed.some((c) => c.id === t.id)) changed.push({ id: t.id, what: ['what it needs'] }) } removed.push({ id: drop.id, title: drop.title }) }
      out.push(added)
      g.redraw = { at: iso(0), because: text, says: `I changed the tree for that. ${drop ? `“${drop.title}” is no longer needed, ` : ''}one task is new${guess ? ', and one guess is now certain' : ''}. Finished tasks stay as they are.`, tasks: settle({ ...g, tasks: out }, out).tasks, added: [added.id], removed, changed }
      said(g, 'goal.redrawn', `The tree for “${g.title}” changed and waits for your word.`)
    })
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/redraw', (m, b) => {
    const h = get(m), g = h.goal
    if (g.redraw && b.accept) { g.tasks = g.redraw.tasks; if (g.redraw.detail) g.detail = g.redraw.detail; said(g, 'goal.changed', `The new tree for “${g.title}” is in use.`) } else said(g, 'goal.changed', 'The tree stays as it was.')
    g.redraw = undefined; after(h)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks', (m, b) => {
    const h = get(m), g = h.goal
    const kind: Kind = b.kind ?? (/\?$/.test(b.title ?? '') ? 'think' : g.tasks.filter((t) => t.kind === 'hands').length > g.tasks.length / 2 ? 'hands' : 'code')
    const t = task({ id: `${g.id}.${Date.now().toString(36)}`, title: String(b.title ?? 'A new task'), kind, why: b.why ?? '', needs: b.needs ?? [], guess: b.guess || undefined, steps: steps(b.steps ?? []) })
    g.tasks.push(t)
    for (const f of (b.feeds ?? []) as string[]) { const up = g.tasks.find((x) => x.id === f); if (up && !up.needs.includes(t.id)) up.needs.push(t.id) }
    // between: what the new task needs no longer feeds what the new task feeds
    if (b.needs?.length && b.feeds?.length) for (const f of b.feeds as string[]) { const up = g.tasks.find((x) => x.id === f); if (up) up.needs = up.needs.filter((n) => !(b.needs as string[]).includes(n)) }
    after(h); said(g, 'goal.changed', `A task was added: “${t.title}”.`)
    return view(g)
  })
  on('PATCH', '/api/projects/:id/goals/:goal/tasks/:task', (m, b) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task)
    if (b.needs) {
      const reaches = (from: string, to: string, seen = new Set<string>()): boolean => from === to || (!seen.has(from) && (seen.add(from), (from === t.id ? (b.needs as string[]) : g.tasks.find((x) => x.id === from)?.needs ?? []).some((n) => reaches(n, to, seen))))
      if ((b.needs as string[]).some((n) => reaches(n, t.id))) throw fail('That would make a loop: each would wait for the other.', 409)
    }
    const { steps: st, kind, feeds, ...rest } = b
    // feeds: [] links it straight to the goal: nothing else waits for it
    if (Array.isArray(feeds)) for (const up of g.tasks) { const has = up.needs.includes(t.id), want = (feeds as string[]).includes(up.id); if (has && !want) up.needs = up.needs.filter((n) => n !== t.id); else if (!has && want) up.needs.push(t.id) }
    for (const [k, v] of Object.entries(rest)) { if (v === null || v === '') delete (t as any)[k]; else (t as any)[k] = v }
    if (b.guess === false) delete t.guess
    if (kind) { t.kind = kind; t.who = kind === 'hands' || kind === 'think' ? 'you' : 'miracle' }
    if (st) t.steps = (st as string[]).map((text, i) => ({ id: String(i), text, state: t.steps.find((s) => s.text === text)?.state ?? 'todo' }))
    if (t.state !== 'done' && t.state !== 'working' && t.state !== 'try') t.state = 'waiting'
    after(h); said(g, 'goal.changed', `“${t.title}” was changed.`)
    return view(g)
  })
  on('DELETE', '/api/projects/:id/goals/:goal/tasks/:task', (m) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task)
    for (const up of g.tasks) if (up.needs.includes(t.id)) up.needs = [...new Set([...up.needs.filter((n) => n !== t.id), ...t.needs])]
    g.tasks.splice(g.tasks.indexOf(t), 1)
    after(h); said(g, 'goal.changed', `“${t.title}” was taken out.`)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks/:task/step', (m, b) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task), s = t.steps.find((x) => x.id === String(b.step))
    if (!s) throw fail('That step is not there.', 404)
    s.state = b.done ? 'done' : 'todo'
    said(g, 'goal.changed', `${b.done ? 'Ticked' : 'Unticked'}: ${s.text}.`)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks/:task/done', (m, b) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task)
    if (b.done) { t.state = 'done'; t.doneAt = iso(0); for (const s of t.steps) s.state = 'done'; if (b.note) t.body = [t.body, b.note].filter(Boolean).join('\n\n'); historyOf(g.project).changes.unshift(change(Math.random().toString(16).slice(2, 9), 0, `Done by you: ${t.title}`, 'papers', 1, 3, 1, { sent: false, task: t.id })) }
    else { t.state = 'waiting'; t.doneAt = undefined }
    after(h); said(g, 'goal.changed', b.done ? `You did “${t.title}”.` : `“${t.title}” is open again.`)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks/:task/decide', (m, b) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task)
    t.answer = String(b.answer ?? ''); t.state = t.answer ? 'done' : 'waiting'; t.doneAt = t.answer ? iso(0) : undefined
    // a guess that hung on this decision is known now
    if (t.answer) for (const f of g.tasks) if (f.guess && f.needs.includes(t.id) && f.needs.every((n) => n === t.id || g.tasks.find((x) => x.id === n)?.state === 'done')) { delete f.guess; if (/^Sort the fuel side$/.test(f.title)) { f.title = /rebuild it/i.test(t.answer) ? 'Rebuild the Autolite 2100' : 'Fit the rebuilt carburettor'; f.steps = steps(/rebuild it/i.test(t.answer) ? ['Order the rebuild kit', 'Strip and soak it overnight', 'New gaskets, needle and seat', 'Set the float level', 'Refit and check for leaks'] : ['Order it', 'Swap it over', 'Check for leaks']) } }
    after(h); said(g, 'goal.changed', `You decided: ${t.answer}.`)
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks/:task/agree', (m, b) => {
    const h = get(m), g = h.goal, t = one(g, m.groups!.task)
    if (b.agree) { t.state = 'done'; t.doneAt = iso(0); said(g, 'goal.changed', `You read “${t.title}”.`); after(h) }
    else { t.state = 'ready'; t.findings = undefined; said(g, 'goal.changed', `Miracle looks again at “${t.title}”.`); begin(h, t) }
    return view(g)
  })
  on('POST', '/api/projects/:id/goals/:goal/tasks/:task/start', (m) => { const h = get(m), t = one(h.goal, m.groups!.task); if (t.state === 'working') return view(h.goal); begin(h, t); return view(h.goal) })

  on('GET', '/api/projects/:id/history', (m) => JSON.parse(JSON.stringify(historyOf(m.groups!.id))))
  on('POST', '/api/projects/:id/history/save', (m) => {
    const p = m.groups!.id, hist = historyOf(p)
    if (hist.unsaved) hist.changes.unshift(change(Math.random().toString(16).slice(2, 9), 0, 'Your own changes', 'yours', hist.unsaved, 12, 3, { sent: false }))
    hist.unsaved = 0
    log('history.saved', 'Saved your own changes.', p)
    return JSON.parse(JSON.stringify(hist))
  })
  on('GET', '/api/projects/:id/history/:change/undo', (m): T.UndoLook => {
    const hist = historyOf(m.groups!.id), c = hist.changes.find((x) => x.id === m.groups!.change)
    if (!c) throw fail('That change is not in the history.', 404)
    const l = LOOKS[c.id]
    return { change: c.id, title: c.title, clean: l?.clean ?? true, files: l?.files ?? Array.from({ length: Math.min(c.files, 5) }, (_, i) => ['web/src/mobile.css', 'web/src/phone.ts', '.project/plan/7.md', 'server/trumpet/index.ts', 'README.md'][i]), affects: l?.affects ?? [], why: l?.why }
  })
  on('POST', '/api/projects/:id/history/:change/undo', (m, b) => {
    const p = m.groups!.id, hist = historyOf(p), c = hist.changes.find((x) => x.id === m.groups!.change)
    if (!c) throw fail('That change is not in the history.', 404)
    const also = ((b.with ?? []) as string[]).map((id) => hist.changes.find((x) => x.id === id)).filter((x): x is T.Change => !!x)
    for (const x of [...also, c]) {
      const id = Math.random().toString(16).slice(2, 9)
      if (x.kind === 'undo' && x.undoes) { const orig = hist.changes.find((y) => y.id === x.undoes); if (orig) { orig.undoneBy = undefined; orig.canUndo = true } hist.changes.unshift(change(id, 0, `Put back: ${orig?.title ?? x.title.replace(/^Took back out: /, '')}`, 'other', x.files, x.removed, x.added, { sent: false })); x.canUndo = false }
      else { x.undoneBy = id; x.canUndo = false; hist.changes.unshift(change(id, 0, `Took back out: “${x.title}”`, 'undo', x.files, x.removed, x.added, { undoes: x.id, sent: false })) }
      for (const h of goals) for (const t of h.goal.tasks) if (t.change?.id === x.id) t.change.undone = true
    }
    if (hist.github.state !== 'none') { hist.github.state = 'waiting'; hist.github.behind += 1 + also.length; delete hist.github.why; later(3000, () => { hist.github.state = 'sent'; hist.github.behind = 0; hist.github.lastSentAt = iso(0); for (const x of hist.changes) x.sent = true; log('history.sent', 'Everything is on GitHub.', p) }) }
    log('history.undone', `Took back out: ${c.title}.`, p)
    return JSON.parse(JSON.stringify(hist))
  })
  on('POST', '/api/projects/:id/github', (m, b) => {
    const p = m.groups!.id, hist = historyOf(p)
    const name = String(b.name || p).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    hist.github = { repo: `aschanken/${name}`, url: `https://github.com/aschanken/${name}`, private: !b.public, state: 'waiting', behind: hist.changes.length, canMake: true }
    later(2600, () => { hist.github.state = 'sent'; hist.github.behind = 0; hist.github.lastSentAt = iso(0); for (const x of hist.changes) x.sent = true; log('history.sent', `${hist.github.repo} is on GitHub.`, p) })
    log('history.waiting', `Making ${hist.github.repo} on GitHub.`, p)
    return hist.github
  })
  on('POST', '/api/projects/:id/github/send', (m) => {
    const p = m.groups!.id, hist = historyOf(p)
    if (hist.github.state === 'none') throw fail('This project is not on GitHub.', 409)
    hist.github.state = 'waiting'; delete hist.github.why
    later(1800, () => { hist.github.state = 'sent'; hist.github.behind = 0; hist.github.lastSentAt = iso(0); for (const x of hist.changes) x.sent = true; log('history.sent', 'Everything is on GitHub.', p) })
    return hist.github
  })

  return {
    /** `trees` of a project, for the list of all projects. */
    trees: (p: string) => goals.filter((h) => h.goal.project === p).map((h) => glance(h.goal)),
    /** Tasks of going goals that are yours and can be done now. */
    mine: (): T.MineItem[] => goals.filter((h) => h.goal.stage === 'going').flatMap((h) => h.goal.tasks.filter((t) => t.who === 'you' && t.state === 'ready').map((t): T.MineItem => {
      const waiting = !!t.waitingOn, total = t.steps.length
      return { project: h.goal.project, projectName: ctx.projects.find((p) => p.id === h.goal.project)?.name ?? h.goal.project, goal: { id: h.goal.id, title: h.goal.title }, why: waiting ? 'waiting' : t.due ? 'due' : 'next',
        node: { id: t.id, title: t.title, status: 'ready', lane: 'you', outcome: t.why, specs: [], body: '', kind: t.kind, due: t.due, waitingOn: t.waitingOn, checkBack: t.checkBack, checks: total ? { total, done: t.steps.filter((s) => s.state === 'done').length } : undefined } }
    })),
    /** Keep or send back: the errand's task follows. */
    errandActed: (id: string, act: string, reason?: string) => {
      for (const h of goals) for (const t of h.goal.tasks) if (t.errand?.id === id) {
        const g = h.goal
        if (act === 'approve') { t.state = 'done'; t.doneAt = iso(0); t.errand.state = 'done'; for (const s of t.steps) s.state = 'done'; const cid = Math.random().toString(16).slice(2, 9); t.change = { id: cid }; const hist = historyOf(g.project); hist.changes.unshift(change(cid, 0, t.title, 'kept', t.errand.filesChanged ?? 3, 120, 14, { task: t.id, errand: id, sent: false })); if (hist.github.state !== 'none') { hist.github.behind++; hist.github.state = 'waiting'; later(2500, () => { hist.github.state = 'sent'; hist.github.behind = 0; for (const x of hist.changes) x.sent = true; log('history.sent', 'Everything is on GitHub.', g.project) }) } log('history.saved', `Kept: ${t.title}.`, g.project); said(g, 'goal.changed', `You kept “${t.title}”.`); after(h) }
        if (act === 'reject') { t.state = 'working'; t.errand = { id, state: 'working', doing: `Going back over it: ${reason ?? ''}`.slice(0, 90), percent: 60 }; const s = t.steps.at(-1); if (s) s.state = 'doing'; said(g, 'goal.changed', `“${t.title}” went back with your reason.`); h.timers.push(later(5200, () => { if (t.state !== 'working') return; t.state = 'try'; if (s) s.state = 'done'; t.errand = { id, state: 'review_ready', summary: `Changed as you asked: ${reason ?? ''}\n\n**Try it again.**`, verdict: 'pass', filesChanged: 4 }; const e = ctx.errands.find((x) => x.id === id); if (e) e.state = 'review_ready'; said(g, 'goal.changed', `“${t.title}” is ready to try again.`) }) as unknown as number) }
      }
    },
  }
}
