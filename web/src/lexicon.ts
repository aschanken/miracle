// The Lexicon: every strange name in Miracle, said plainly. One source for the rail, the page
// headings, the hover glosses, the invocation's hints and the Lexicon page itself.

export interface Term {
  id: string
  name: string
  /** The plain word or two it stands for. Shown beside the name wherever it helps. */
  plain: string
  /** One or two plain sentences: what it is and what you do with it. */
  what: string
  kind: 'room' | 'being' | 'thing' | 'power'
  /** Where it lives in the app, when it has a place. */
  to?: string
  /** Icon in sigils.tsx, when it has one. */
  icon?: string
  /** The keyboard chord that goes there (after g). */
  key?: string
}

export const TERMS: Term[] = [
  // The nine rooms, in the order of the rail.
  { id: 'altar', name: 'Altar', plain: 'Home', kind: 'room', to: '/altar', icon: 'altar', key: 'a', what: 'Your home page. Anything waiting on a decision from you is laid here first; when it is empty, nothing needs you.' },
  { id: 'hearth', name: 'Hearth', plain: 'Together', kind: 'room', to: '/hearth', icon: 'hearth', key: 't', what: 'The room the two of you share: questions for each other, blind two-key Concords, wax-sealed Parcels, shared baskets, whose-turn rituals and gentle sparks.' },
  { id: 'hours', name: 'Hours', plain: 'Calendar', kind: 'room', to: '/hours', icon: 'hours', key: 'k', what: 'The calendar. Your Google calendars, calendars you follow by link, your own private entries and the days you work, on one page. An entry is yours alone until you share it.' },
  { id: 'voice', name: 'Voice', plain: 'Chat', kind: 'room', to: '/voice', icon: 'voice', key: 'v', what: 'Talk to Miracle. Each person has their own private Voice; on a shared project it also routes to that project\'s Senior.' },
  { id: 'orison', name: 'Orison', plain: 'Notes', kind: 'room', to: '/orison', icon: 'orison', key: 'o', what: 'Your notes. Write freely; when a note should turn into work, send it to the Voice.' },
  { id: 'labors', name: 'Labors', plain: 'Projects', kind: 'room', to: '/labors', icon: 'labors', key: 'l', what: 'Your projects. Each one holds goals, and each goal is drawn as a tree of tasks that join upward until the last one completes it. A project\'s own page also holds its to-do list, its code, its notes, its files and its history.' },
  { id: 'errands', name: 'Errands', plain: 'Agent tasks', kind: 'room', to: '/errands', icon: 'errands', key: 'e', what: 'Work that agents are doing for you right now, and work they have finished. Open one to watch it, speak into it, or approve it.' },
  { id: 'library', name: 'Scriptorium', plain: 'Library', kind: 'room', to: '/library', icon: 'library', key: 's', what: 'Every document from your projects, indexed and searchable. Ask a question and the Lector answers with citations.' },
  { id: 'epiphany', name: 'Epiphany', plain: 'Artifacts', kind: 'room', to: '/epiphany', icon: 'epiphany', key: 'x', what: 'Pages your agents make for you: reports, forms, dashboards. Every version is kept.' },
  { id: 'plugins', name: 'Host', plain: 'Plugins', kind: 'room', to: '/plugins', icon: 'plugins', key: 'h', what: 'Everything Miracle can do is a plugin. Turn them on and off here, and see the models that do the thinking.' },

  // Those who act.
  { id: 'the-voice', name: 'The Voice', plain: 'Hub coordinator', kind: 'being', to: '/voice/voice', icon: 'voice', what: 'The agent that owns your inbox. It reads what you say or send and hands it to the right project\'s Senior.' },
  { id: 'senior', name: 'Senior', plain: 'Project coordinator', kind: 'being', to: '/voice', icon: 'ladder', what: 'One per project. It plans, writes briefs, sends errands and brings you decisions. It never edits code itself.' },
  { id: 'scryer', name: 'Scryer', plain: 'Task supervisor', kind: 'being', to: '/errands', icon: 'errands', what: 'One per errand. It answers the worker\'s questions, guards the time and token budget, and runs the check at the end.' },
  { id: 'worker', name: 'Worker', plain: 'Coding agent', kind: 'being', to: '/errands', what: 'The agent that does an errand\'s actual work in a sandbox. Local by default; a cloud worker such as agy or Claude is hired per errand.' },
  { id: 'choir', name: 'Choir', plain: 'Models', kind: 'being', to: '/settings/models', icon: 'flame', what: 'Every model Miracle uses, wherever it runs. It asks your model sources: a program on this machine such as Ollama or LM Studio, or a cloud service. Here you add sources and choose which model does what. The eye in the corner opens wide while a model is thinking.' },
  { id: 'seraph', name: 'Seraph', plain: 'Engine service', kind: 'thing', to: '/settings/models', icon: 'flame', what: 'A separate program that runs a model on this machine and lends its engine out. It is one kind of model source, and Miracle works without it.' },
  { id: 'lector', name: 'Lector', plain: 'Librarian', kind: 'being', to: '/library', icon: 'library', what: 'Answers questions from your own documents and shows where each answer came from.' },

  // The things that pass between you.
  { id: 'petition', name: 'Petition', plain: 'Decision for you', kind: 'thing', to: '/altar', icon: 'altar', what: 'A question an agent cannot answer alone. It appears on the Altar with options and a recommendation. Choose one, or dismiss it and say in your own words what you want instead. Your answer is recorded.' },
  { id: 'concord', name: 'Concord', plain: 'Blind vote', kind: 'thing', to: '/hearth', icon: 'hearth', what: 'A question for the two of you where each ballot stays sealed until both keys are turned. When both have chosen, it reveals where you agree—or draws lots if you split.' },
  { id: 'parcel', name: 'Parcel', plain: 'Keepsake', kind: 'thing', to: '/hearth', icon: 'seal', what: 'A wax-sealed note, passage, or page sent across the hub to your partner—opened right away, or locked until a chosen hour.' },
  { id: 'marginalia', name: 'Marginalia', plain: 'Margin notes', kind: 'thing', to: '/library', icon: 'library', what: 'Notes pencilled in the margin of a book in the Scriptorium. On a shared book, both of you can read and leave them.' },
  { id: 'watch', name: 'Watch', plain: 'Shift pattern', kind: 'thing', to: '/hours', icon: 'hours', what: 'A rotating work pattern, such as 24 hours on and 72 off. The calendar marks every day it puts you at work, and a single day can be changed for a trade, overtime or leave.' },
  { id: 'errand', name: 'Errand', plain: 'One agent task', kind: 'thing', to: '/errands', icon: 'errands', what: 'One piece of work given to one worker, with a brief, a budget and a check that proves it is done.' },
  { id: 'stacks', name: 'Stacks', plain: 'Shelves', kind: 'thing', to: '/library', icon: 'library', what: 'The Scriptorium laid out as a bookcase. Each wing is a source (a project, your notes, sessions with agents, manuals); each shelf is a folder; each spine is one document, as thick as it is long.' },
  { id: 'ribbon', name: 'Ribbon', plain: 'Bookmark', kind: 'thing', to: '/library', icon: 'library', what: 'A mark you tie in a document to come back to it. It shows on the spine and waits on the Lectern, on every device you sign in from.' },
  { id: 'sortes', name: 'Sortes', plain: 'Random page', kind: 'thing', to: '/library', icon: 'library', what: 'A book opened at random: one passage from your own documents, shown on the Lectern. Draw again for another.' },
  { id: 'goal', name: 'Goal', plain: 'What a project is for', kind: 'thing', to: '/labors', icon: 'labors', what: 'One thing you want from a project, in a sentence. Miracle asks a few questions, says the goal back, and draws it as a tree of tasks. Nothing starts until you approve the tree.' },
  { id: 'task', name: 'Task', plain: 'One piece of a goal', kind: 'thing', to: '/labors', icon: 'labors', what: 'One piece of work in a goal\'s tree. It opens into what suits it: steps Miracle builds, a checklist you do by hand, a question to decide, or something Miracle finds out. A task drawn faint is a guess that may change.' },
  { id: 'ladder', name: 'Ladder', plain: 'Steps of a coding task', kind: 'thing', to: '/labors', icon: 'ladder', what: 'The steps inside one coding task, climbed from the bottom. When the top is reached the work waits for you to try it.' },
  { id: 'rung', name: 'Rung', plain: 'One step', kind: 'thing', to: '/labors', icon: 'ladder', what: 'One step of a coding task\'s ladder, or of an older plan.' },
  { id: 'flight', name: 'Flight', plain: 'Part of a plan', kind: 'thing', to: '/labors', icon: 'ladder', what: 'A numbered part of a plan: a handful of rungs that belong together. It is finished when every rung in it is sealed.' },
  { id: 'must', name: 'Must', plain: 'Requirement line', kind: 'thing', to: '/labors', what: 'One numbered line of a spec that has to be true. A rung claims the musts it delivers; a passing seal verifies them.' },
  { id: 'brief', name: 'Brief', plain: 'Instructions', kind: 'thing', what: 'What a worker is told: the outcome wanted and how it will be checked.' },
  { id: 'seal', name: 'Seal', plain: 'Receipt', kind: 'thing', to: '/errands', icon: 'seal', what: 'The receipt a finished errand leaves: the check it ran, what changed, and whether it passed. Gilt means it passed.' },
  { id: 'scroll', name: 'Scroll', plain: 'Activity log', kind: 'thing', icon: 'scroll', what: 'Everything that happens, one plain line each, newest first. Press s anywhere to unroll it.' },
  { id: 'remembrance', name: 'Remembrance', plain: 'Memory', kind: 'thing', to: '/labors', what: 'What a project has learned and should not have to be told again.' },
  { id: 'finding', name: 'Finding', plain: 'Something it noticed', kind: 'thing', to: '/vigil', icon: 'vigil', what: 'Something the Vigil noticed and left for you: work that is stuck, a change worth a careful look, a next move. It is never an action already taken. Make it a rung, open what it points at, or set it aside.' },
  { id: 'spec', name: 'Spec', plain: 'Requirements', kind: 'thing', to: '/labors', what: 'A short list of numbered "must" lines for one feature. The coverage map shows which are claimed, delivered and verified.' },
  { id: 'circuit', name: 'Circuit', plain: 'Workflow loop', kind: 'thing', to: '/labors', icon: 'circuit', what: 'A versioned Dynamo workflow graph kept in a project’s .project/circuits/ folder, run with lap and spend rails and watched through a live Epiphany observatory.' },
  { id: 'salon', name: 'Salon', plain: 'Tie-breaker bench', kind: 'thing', to: '/hearth', icon: 'bench', what: 'A light-hearted historical panel summoned on the Hearth when a blind Concord settles in a split, offering a wry verdict before you draw lots.' },
  { id: 'assay', name: 'Visual Assay', plain: 'Screenshot check', kind: 'thing', to: '/altar', icon: 'eye', what: 'A vision model’s inspection of a finished errand’s captured page beside its Seal, noting layout or rendering flaws before you approve.' },

  // Powers, laws and places behind the wall.
  { id: 'dispensation', name: 'Dispensation', plain: 'Autonomy level', kind: 'power', to: '/labors', what: 'How much a project may do without asking you first: ask first, act then tell, or keep working through the night.' },
  { id: 'vigil', name: 'Vigil', plain: 'While you are away', kind: 'power', to: '/vigil', icon: 'vigil', key: 'w', what: 'What the hub does when you step away and the machine falls quiet: it tidies up, checks on your projects and writes things down. It puts the work down the moment you return, and it never approves, deletes or spends on your behalf.' },
  { id: 'office', name: 'Office', plain: 'Standing duty', kind: 'power', to: '/vigil', icon: 'vigil', what: 'One duty the Vigil keeps, such as the nightly backup or a second look at finished work. Each has its own switch, and can be kept right now without waiting for the quiet.' },
  { id: 'watchtowers', name: 'Watchtowers', plain: 'System status', kind: 'power', to: '/altar', what: 'Live health of the machine, the models, the ways out and the plugins, in four quarters beside the Seal.' },
  { id: 'seal-of-miracle', name: 'Seal of Miracle', plain: 'Live status map', kind: 'power', to: '/altar', icon: 'seal', what: 'The great wheel on the Altar. Seven core parts on the outer star, your plugins on the inner one, the Voice at the centre, each lit by its health. Around it turn the errands in flight; around those runs the last day, a knot wherever something happened; the four Watchtowers stand in the corners. Rest on anything to ask what it is.' },
  { id: 'votives', name: 'Votives', plain: 'Waiting list', kind: 'power', to: '/altar', icon: 'flame', what: 'The candles at the head of the Altar: one for each thing that waits on you. The longer it has waited, the lower it has burned. Red cannot be undone, gilt is work ready to seal. Press one to go to its card; answer the card and the candle goes out.' },
  { id: 'hours', name: 'The Hours', plain: 'Last 24 hours', kind: 'power', to: '/altar', icon: 'hour', what: 'The outer ring of the Seal: a prayer rope of the last day, noon at its head and midnight at its foot, with a knot wherever something happened and a red line along the stretch since you were last here.' },
  { id: 'sign', name: 'Sign', plain: 'Gesture', kind: 'power', to: '/lexicon#signs', icon: 'sign', what: 'A spell cast by tracing it. Hold D and move the pointer to draw a figure (a peak for the Altar, a ring for Orison, a stroke upward for the Labors), then let go. The Lexicon shows them all.' },
  { id: 'invocation', name: 'Invocation', plain: 'Command bar', kind: 'power', what: 'Press Ctrl K (or ⌘ K) anywhere and say what you want: go somewhere, find something, ask a question, run a tool.' },
  { id: 'hold-to-seal', name: 'Hold to seal', plain: 'Confirm by holding', kind: 'power', what: 'Anything that cannot be undone needs a press held for a moment. Let go early and nothing happens.' },
  { id: 'sigil', name: 'Sigil', plain: 'Sign-in and access', kind: 'power', to: '/plugins', icon: 'key', what: 'Who may enter and as what: your password, the people you add, and one token per agent.' },
  { id: 'ophanim', name: 'Ophanim', plain: 'Task runner', kind: 'power', to: '/errands', icon: 'errands', what: 'The wheels that carry errands: sandboxes, workers and their supervisors.' },
  { id: 'ark', name: 'Ark', plain: 'Secrets vault', kind: 'power', what: 'Where keys and secrets are kept. Agents use them without ever seeing them.' },
  { id: 'shewstone', name: 'Shewstone', plain: 'This interface', kind: 'power', what: 'The glass you are looking into right now.' },
  { id: 'trumpet', name: 'Trumpet', plain: 'Push alerts', kind: 'power', what: 'A notification on your phone, sounded only for decisions that wait on you.' },
]

const byId = new Map(TERMS.map((t) => [t.id, t]))
export const term = (id: string): Term | undefined => byId.get(id)
export const ROOMS = TERMS.filter((t) => t.kind === 'room')
/** Places that are not rooms but still answer to a letter after g. */
export const ELSEWHERE = TERMS.filter((t) => t.kind !== 'room' && t.key && t.to)
/** Older or plainer letters that still work after g: n for notes, p for projects, i for icons, u for plugins. */
export const KEY_ALIAS: Record<string, string> = { n: 'orison', p: 'labors', i: 'epiphany', u: 'plugins', c: 'voice' }
export const KIND_TITLE: Record<Term['kind'], [string, string]> = {
  room: ['The rooms', 'Where you go'],
  being: ['Those who act', 'Who does the work'],
  thing: ['What passes between you', 'What you will be handed'],
  power: ['Powers and places', 'How it is governed'],
}

/** The key that opens the invocation on this machine. */
export const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl'
