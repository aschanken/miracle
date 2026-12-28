// Miracle's shared contract. The server implements it; the web app consumes it.
// Every module must return exactly these shapes from the routes in docs/API.md.

export type Trust = 'you' | 'agent' | 'external' | 'system'

export type Role = 'owner' | 'member' | 'viewer'

export interface Actor {
  kind: Trust
  /** set for people: an owner may do anything; a member may not approve the undoable or manage users; a viewer only reads */
  role?: Role
  /** 'ash', an agent token id, a plugin id, a webhook name… */
  id: string
  name?: string
}

// ── Scroll: the one append-only event log ───────────────────────────────────
export interface ScrollEvent {
  id: number
  ts: string // ISO
  /** dotted, e.g. 'note.sent', 'errand.state', 'petition.opened', 'choir.call' */
  type: string
  actor: Actor
  project?: string
  errand?: string
  /** One human line, shown in feeds and the digest. */
  summary: string
  data?: Record<string, unknown>
}

// ── Altar: petitions and reviews ────────────────────────────────────────────
export interface PetitionOption {
  label: string
  consequence?: string
}
export interface Petition {
  id: string
  project?: string
  errand?: string
  from: Actor
  question: string
  context?: string // markdown
  options: PetitionOption[]
  recommended: number
  /** false = the step cannot be undone, so the asker is waiting and has not proceeded. */
  undoable: boolean
  /** dismissed = a person put the card down without choosing any option, perhaps with words of their own (`reply`) */
  state: 'open' | 'answered' | 'dismissed' | 'withdrawn'
  chosen?: number
  /** what the person typed instead of choosing; it goes to whatever raised the petition */
  reply?: string
  createdAt: string
  answeredAt?: string
}

export interface Watchtower {
  id: string
  label: string
  group: 'host' | 'models' | 'tunnels' | 'plugins'
  status: 'ok' | 'warn' | 'down' | 'unknown'
  value?: string
  detail?: string
  plugin?: string
}

export interface AltarView {
  petitions: Petition[]
  reviews: Errand[] // errands in state 'review_ready'
  digest: { since: string; lines: ScrollEvent[] }
  watchtowers: Watchtower[]
}

// ── Errands (Ophanim) ───────────────────────────────────────────────────────
export type ErrandState =
  | 'queued'
  | 'working'
  | 'blocked'
  | 'review_ready'
  | 'done'
  | 'failed'
  | 'stopped'

export type WorkerKind = 'hermes' | 'pi' | 'claude' | 'agy' | 'mock' | (string & {})

export interface Seal {
  check: { command: string; exitCode: number; output: string } | null
  diffSummary: string
  filesChanged: number
  verdict: 'pass' | 'fail' | 'unverified'
  sealedAt: string
  approvedBy?: string
  /** A second opinion on whether the work meets its done-when, from a model that read the diff. */
  verifier?: {
    verdict: 'pass' | 'doubt' | 'fail'
    reasons: string[]
    unmet: string[]
    model?: string
    checkedAt: string
    recommended?: 'send_back'
    visual?: { verdict: 'pass' | 'doubt' | 'fail'; issues: string[]; model?: string; checkedAt: string }
  }
  /** why no second opinion was given, in plain words */
  verifierSkipped?: string
  /** a picture of the errand's page was taken: GET /api/errands/:id/shot */
  shot?: boolean
}

export interface Errand {
  id: string
  project: string
  title: string
  /** plan node this errand serves, if any */
  node?: string
  worker: WorkerKind
  model?: string
  state: ErrandState
  brief: string // markdown
  branch?: string
  worktree?: string
  summary?: string
  checklist: { text: string; done: boolean }[]
  seal?: Seal
  budget: { tokens?: number; minutes?: number }
  spent: { tokens: number; minutes: number }
  attempts: number
  createdAt: string
  updatedAt: string
  /** set when an owner took it off the lists; it keeps its records and can be put back */
  removedAt?: string
  /** the block of ports that is this errand's alone while it lives */
  ports?: { first: number; last: number }
  /** what the worker last said it has done, is doing and will do */
  progress?: { done: string[]; doing: string; next: string[]; blocked?: string; percent?: number; at: string }
}

export interface ErrandMessage {
  id: number
  errand: string
  ts: string
  role: 'scryer' | 'worker' | 'you' | 'senior' | 'system'
  kind: 'text' | 'tool' | 'plan' | 'permission' | 'status' | 'diff'
  text: string
  data?: Record<string, unknown>
}

export interface ErrandDetail extends Errand {
  messages: ErrandMessage[]
  diff?: string
  /** the commits on its branch, each with the rung its `Task:` trailer names */
  commits?: { sha: string; subject: string; task?: string }[]
}

// ── Conversations: the Voice ('voice') and each Senior ('senior:<projectId>') ─
export interface ConvMessage {
  id: number
  conv: string
  ts: string
  role: 'you' | 'coordinator' | 'system'
  text: string // markdown
  /** things the coordinator did during this wake, shown as chips */
  acts?: { kind: 'errand' | 'petition' | 'plan' | 'note' | 'remembrance' | 'lector' | 'artifact'; id?: string; label: string }[]
  pending?: boolean
  /** it was said aloud and transcribed, not typed */
  spoken?: boolean
}

// ── Orison: notes ───────────────────────────────────────────────────────────
/** What a note is for. Most notes are not work: a thought stays a thought. */
export type NoteKind = 'thought' | 'note' | 'topic' | 'work'
/** A topic being gathered into a page: where it stands. */
export interface GatherState {
  state: 'waiting' | 'gathering' | 'done' | 'failed'
  /** 'quiet' waits for the Vigil; 'now' started when asked */
  when: 'now' | 'quiet'
  /** what it is doing at this moment, or why it failed, in plain words */
  step?: string
  artifact?: string
  at: string
}
/** What one person may do with a note: its owner shares and deletes it; edit changes it; view reads it. */
export type NoteAccess = 'owner' | 'edit' | 'view'
export interface NoteShare { /** username */ with: string; can: 'view' | 'edit' }
/** GET /api/notes/people: who a note can be shared with */
export interface NotePerson { username: string; name: string }

export interface Note {
  /** username of the person whose note this is; absent on the hub's own notes, which every owner has */
  owner?: string
  /** who else may see or change it */
  shared?: NoteShare[]
  /** what the person asking may do with it; set on what the notes API returns to a person */
  access?: NoteAccess
  /** thought: just kept · note: kept and findable in the library · topic: gathered into a page · work: sent to the Voice */
  kind: NoteKind
  gather?: GatherState
  /** from frontmatter `tags` and from #tags written in the body, lower case, no '#' */
  tags: string[]
  pinned: boolean
  archived: boolean
  /** a notebook is a name, nothing more; a note is in at most one */
  notebook?: string
  /** the project this note belongs to, when it belongs to one */
  project?: string
  /** when to remind, and whether it has */
  remindAt?: string
  reminded?: boolean
  /** path relative to notes dir without .md, e.g. 'inbox/2026-12-16-idea' */
  id: string
  title: string
  category?: string
  frontmatter: Record<string, unknown>
  body: string
  /** short hash of frontmatter and body as stored, for optimistic concurrency */
  version?: string
  /** when it was first written; older notes say when their file was made */
  createdAt?: string
  updatedAt: string
  sentAt?: string
  /** what Send produced, if anything */
  outcome?: { kind: 'errand' | 'reply' | 'plan' | 'artifact'; id?: string; label: string }
}
export type NoteSummary = Omit<Note, 'body' | 'frontmatter'> & { excerpt: string; /** with ?q: the matching passage, the match wrapped in <mark> */ snippet?: string }
/** GET /api/notes/:id */
export type NoteDetail = Note & { backlinks: { id: string; title: string }[]; /** [[links]] in the body that name an existing note */ links: { text: string; id: string }[] }
export interface NotesMeta { kinds: Record<NoteKind, number>; tags: { tag: string; count: number }[]; /** a name may be a path ("House/Garden"): the inner notebook sits inside the outer one. One with no notes yet is listed too */ notebooks: { name: string; count: number }[]; /** notes in no notebook */ unfiled?: number; pinned: number; archived: number; trash: number; /** notes with a reminder set, and how many of those have come due */ reminders: number; due: number; /** notes you share with someone or someone shares with you */ shared?: number }
export interface TrashedNote { id: string; title: string; deletedAt: string; excerpt: string }
export interface NoteVersion { ts: string; words: number }

// ── Ladder: projects and the plan tree ──────────────────────────────────────
export type Dispensation = 'ask_first' | 'act_then_tell' | 'vigil'
export type NodeStatus = 'todo' | 'ready' | 'working' | 'blocked' | 'review_ready' | 'done' | 'merged'

export interface Project {
  id: string
  name: string
  path: string
  /** there is code here: a repository was brought in, or work on it has written some. Every project has a history (git) either way */
  repo?: boolean
  /** true when the hub keeps the folder itself (no repository was named) */
  kept?: boolean
  /** a free grouping word: Hobby, Career, Home */
  area?: string
  /** money you mean to spend on it, in the hub's currency */
  budget?: number
  /** what keeps a real-world project on track; absent on older hubs */
  track?: ProjectTrack
  status: string
  goals: string[]
  dispensation: Dispensation
  plugins: string[]
  /** usernames of non-owner members invited to see and work on this project */
  members?: string[]
  /** its goals, newest work first; absent on older hubs */
  trees?: GoalGlance[]
  stats: { leaves: number; done: number; working: number; blocked: number; review: number }
  updatedAt: string
}

export interface PlanNode {
  id: string // '3.2.1' style or slug
  parent?: string
  after?: string
  /** every task that must be done first, `after` included */
  needs?: string[]
  /** what the task opens into, when somebody chose it; otherwise it follows from the lane */
  kind?: TaskKind
  /** what it is depends on something not known yet, so nothing starts it */
  guess?: boolean
  /** a decision: what to settle, the ways to settle it, and what was decided */
  question?: string
  options?: { label: string; why?: string }[]
  answer?: string
  /** something to find out: in the project itself, or out in the world */
  lookIn?: 'project' | 'world'
  /** why it is stuck, in plain words */
  trouble?: string
  title: string
  status: NodeStatus
  size?: 's' | 'm' | 'l'
  lane: 'agent' | 'research' | 'you'
  worker?: WorkerKind
  outcome: string
  done_when?: string
  /** citations like 'auth#S-1' */
  specs: string[]
  errand?: string
  body: string
  /** it cites a must that has since been removed from its spec; `orphanedSpecs` names which */
  orphan?: boolean
  orphanedSpecs?: string[]
  /** only on a step asked for with includeMerged: it was folded into another step and is kept for history */
  mergedInto?: string
  mergedAt?: string
  /** the day it should be done by, YYYY-MM-DD */
  due?: string
  /** who or what you are waiting on (a delivery, a background check); a waiting step is not "next" */
  waitingOn?: string
  /** the day to look again at what you are waiting on, YYYY-MM-DD */
  checkBack?: string
  /** what it should cost */
  cost?: number
  /** what it did cost */
  spent?: number
  /** hours it asks of you, and hours put in so far */
  hours?: number
  hoursDone?: number
  /** project files kept as proof it was done, paths under the project's files */
  proof?: string[]
  /** project files this step works from, paths under the project's files */
  files?: string[]
  /** when it was marked done */
  doneAt?: string
  /** `- [ ]` lines in the body: how many, and how many ticked */
  checks?: { total: number; done: number }
}

/** What keeps a project on track, worked out from its steps. Dates are YYYY-MM-DD, times ISO. */
export interface ProjectTrack {
  /** open steps in your own lane */
  mine: number
  overdue: number
  waiting: number
  /** the next step that is yours and can be done now */
  next?: { id: string; title: string; due?: string }
  nextDue?: string
  /** when a step last changed or a line was last written in the chronicle */
  lastMoved?: string
  /** whole days since lastMoved */
  quietDays?: number
  /** sum of steps' spent plus parts ordered, arrived or used */
  spent: number
  /** sum of open steps' cost plus parts still wanted */
  toSpend: number
  files: number
  parts: number
  /** open lines on the to-do list, how many stand under Now, and the first of those */
  todo?: { open: number; now: number; next?: string }
}

/** A file kept with a project. `path` is relative to the project's files, with forward slashes. */
export interface ProjectFile {
  path: string
  name: string
  dir: boolean
  size: number
  mtime: string
  mime: string
  /** step ids that name it under files or proof */
  steps: string[]
}

export type PartStatus = 'wanted' | 'ordered' | 'arrived' | 'used'
/** One line of a project's parts list. */
export interface Part {
  id: string
  name: string
  qty: number
  /** price of one */
  price?: number
  link?: string
  /** where it comes from: a shop or a person */
  source?: string
  status: PartStatus
  note?: string
  /** the step that needs it */
  step?: string
}

/** One thing that is yours to do, from any project. */
export interface MineItem {
  project: string
  projectName: string
  node: PlanNode
  /** overdue: past its due day. due: due within a week. waiting: check-back day has come. next: can be done now. */
  why: 'overdue' | 'due' | 'waiting' | 'next'
  /** the goal it belongs to */
  goal?: { id: string; title: string }
}

// ── Goals: what a project is for, each drawn as a tree of tasks (`server/goals`, docs/briefs/goals.md) ──
/**
 * asking: the interview has a question for you · told: it has said the goal back and waits for you to agree ·
 * drawing: the tree is being drawn · drawn: a draft waits for your approval · going: approved, work happens ·
 * resting: nothing starts by itself (you paused it, or it is an older plan nobody approved as a goal) · done.
 */
export type GoalStage = 'asking' | 'told' | 'drawing' | 'drawn' | 'going' | 'resting' | 'done'
/** What a task opens into. Miracle picks it from the work and you can change it. code: a ladder of steps Miracle builds · hands: a checklist you do · think: a question to settle · look: something Miracle finds out. */
export type TaskKind = 'code' | 'hands' | 'think' | 'look'
/** ready: can be done now (by you or by Miracle, see `who`) · try: finished, waiting for you to try or read it · guess: may change once what it needs is done · stuck: its work failed or is blocked. */
export type TaskState = 'done' | 'working' | 'try' | 'ready' | 'waiting' | 'stuck' | 'guess'

export interface GoalStep {
  /** the step's place in the list ('0', '1', …), or the plan node it is */
  id: string
  text: string
  state: 'done' | 'doing' | 'todo'
  /** set when the step is a plan node of its own (older, nested plans) */
  node?: string
}

export interface GoalTask {
  id: string
  title: string
  kind: TaskKind
  who: 'you' | 'miracle'
  state: TaskState
  /** drawn faint: what it is depends on something not known yet */
  guess?: boolean
  /** tasks that must be done first (they stand below it), and tasks it opens (above it; none = it feeds the goal) */
  needs: string[]
  feeds: string[]
  /** what is true when it is done, in one plain sentence */
  why: string
  /** the ladder of a code task, the checklist of a hands task */
  steps: GoalStep[]
  /** anything written under the steps, markdown */
  body?: string
  size?: 's' | 'm' | 'l'
  /** the check that proves a code task */
  doneWhen?: string
  /** the work under way or finished for it */
  errand?: { id: string; state: ErrandState; doing?: string; percent?: number; blocked?: string; summary?: string; verdict?: Seal['verdict']; doubts?: string[]; filesChanged?: number; shot?: boolean; /** it met newer work and was fitted to it, so look again */ refitted?: boolean }
  /** think: what to settle, the ways to settle it, and what was decided */
  question?: string
  options?: { label: string; why?: string }[]
  answer?: string
  /** look: what was found, markdown, and where from */
  findings?: { text: string; sources: { title: string; url?: string }[]; at: string }
  due?: string
  waitingOn?: string
  checkBack?: string
  cost?: number
  spent?: number
  hours?: number
  hoursDone?: number
  proof?: string[]
  files?: string[]
  doneAt?: string
  /** the change in the project's history that keeping it made; `undone` when it was taken back out */
  change?: { id: string; undone?: boolean }
  /** why it is stuck, in plain words */
  trouble?: string
}

/** How far a goal is broken down: a few big pieces, in between, or every step. */
export type GoalDetail = 'broad' | 'even' | 'fine'
export interface GoalQuestion { id: string; text: string; /** one line on why it asks */ why?: string; options: { label: string; hint?: string }[]; /** several options may be picked */ many?: boolean }
export interface GoalTurn { question: string; answer: string; skipped?: boolean; at: string }
/** The goal said back in plain words. */
export interface GoalMeaning { says: string; done: string[]; limits: string[]; leave: string[] }
/** A changed tree waiting for your word. `tasks` is the whole tree as it would be. */
export interface GoalRedraw { because: string; says: string; tasks: GoalTask[]; added: string[]; removed: { id: string; title: string }[]; changed: { id: string; what: string[] }[]; at: string; /** the level of detail that comes with this tree, when that is what changed */ detail?: GoalDetail }

/** GET /api/projects/:id/goals: enough for a small picture of the tree. */
export interface GoalGlance {
  id: string
  title: string
  stage: GoalStage
  done: number
  total: number
  /** tasks you can do now, tasks Miracle is on, and finished ones to try */
  yours: number
  working: number
  toTry: number
  stuck: number
  /** a question, a draft or a redraw waits for you */
  asks?: 'question' | 'meaning' | 'draft' | 'redraw'
  next?: { id: string; title: string; who: 'you' | 'miracle' }
  shape: { id: string; needs: string[]; state: TaskState; who?: 'you' | 'miracle' }[]
  doneAt?: string
}

/** GET /api/projects/:id/goals/:goal */
export interface Goal extends Omit<GoalGlance, 'shape'> {
  project: string
  /** what you first wrote */
  words: string
  detail: GoalDetail
  /** the level its tree is being cut to, or could not be cut to when `trouble` is set */
  recut?: GoalDetail
  /** an older plan shown as a goal; approving it lets Miracle work through it */
  old?: boolean
  interview: GoalTurn[]
  /** the question waiting for you */
  ask?: GoalQuestion
  /** about how many questions are left, when it can tell */
  left?: number
  meaning?: GoalMeaning
  /** while 'drawn' these are the draft's tasks; once approved they are the real ones */
  tasks: GoalTask[]
  redraw?: GoalRedraw
  /** it is working this moment, and on what */
  busy?: { what: 'asking' | 'meaning' | 'drawing' | 'redrawing'; since: string }
  /** the last thing that went wrong with the interview or the drawing, in plain words */
  trouble?: string
  /** the short record written when it was finished, markdown */
  record?: string
  createdAt?: string
  approvedAt?: string
}

// ── A project's history: git, handled for you (`server/gitcare`) ─────────────
/** kept: finished work you kept · yours: files you changed yourself · papers: the plan, notes and lists · undo: an earlier change taken back out · other: anything else in the history. */
export type ChangeKind = 'kept' | 'yours' | 'papers' | 'undo' | 'other'
export interface Change {
  /** the commit */
  id: string
  at: string
  title: string
  kind: ChangeKind
  files: number
  added: number
  removed: number
  errand?: string
  task?: string
  /** the change that took this one back out, or (on an undo) the one it took out */
  undoneBy?: string
  undoes?: string
  /** it is on GitHub */
  sent?: boolean
  canUndo: boolean
}
/** What undoing would do, before it is done. */
export interface UndoLook { change: string; title: string; /** it comes out cleanly by itself */ clean: boolean; files: string[]; /** later changes that build on it; `must` ones have to come out with it */ affects: { id: string; title: string; must: boolean }[]; /** set when it cannot be taken out here */ why?: string }
export interface GithubState {
  /** owner/name, and its page */
  repo?: string
  url?: string
  private?: boolean
  /** none: this project does not use GitHub · sent: everything is there · waiting: it will be tried again · stuck: it needs you
   *  · public: the repository is public, so work is held back until the owner makes a private workshop or lets it go there directly */
  state: 'none' | 'sent' | 'waiting' | 'stuck' | 'public'
  /** changes not there yet */
  behind: number
  why?: string
  lastSentAt?: string
  /** whether this machine is signed in to GitHub, so a repository could be made */
  canMake?: boolean
  /** the public repository releases go to (git playbook: the workshop is private, the storefront only gets releases); made says whether it exists yet */
  storefront?: { repo: string; url: string; made: boolean }
  /** the owner chose to send every kept change straight to this public repository */
  direct?: boolean
}
/** GET /api/projects/:id/history */
/** Something in a release that must not be published: a banned word, this computer's name or home folder, or what looks like a key. */
export interface PrivateHit { file: string; /** 0 when it is in the file's name */ line: number; what: string }
/** What publishing a release would do, looked at before anything is done. */
export interface PublishLook {
  /** the commit of main the release is made from */
  sha: string
  version: string
  lastTag?: string
  /** what is still needed before anything can be published, in plain words; empty when ready */
  missing: string[]
  /** files the release holds, and tracked files the keep-private list leaves behind */
  files: string[]
  left: string[]
  hits: PrivateHit[]
  /** gitleaks: clean, found (with hits added to hits), or missing on this computer */
  gitleaks: 'clean' | 'found' | 'missing'
  /** where it goes; rename says the workshop is renamed first so the public repository can have the project's name */
  storefront: { repo: string; url: string; made: boolean; rename?: string }
  /** changes kept since the last release, as a first draft of the notes */
  notes: string
  /** files changed by hand and not saved, so not in the release */
  unsaved: number
}
export interface Published { version: string; storefront: string; url: string; release?: string }

export interface ProjectHistory { changes: Change[]; more: boolean; branch?: string; /** files changed by hand and not saved yet */ unsaved: number; github: GithubState }

// ── The to-do list and the resources: `.project/TODO.md`, `.project/resources.yaml` ──
/** One line of a project's to-do list. */
export interface Todo {
  /** worked out from the words, so it changes when they do; every write returns the whole list again */
  id: string
  text: string
  done: boolean
  /** the heading it stands under: Now, Next, Someday, or one the person added */
  list: string
  /** the errand that was sent to do it; its approval ticks the line */
  errand?: string
}
export interface TodoView { lists: { name: string; items: Todo[] }[]; open: number; done: number }

export type ResourceKind = 'link' | 'command' | 'path' | 'note'
/** Something the project needs at hand: an address, a command, a place on disk, a fact worth keeping. */
export interface Resource {
  id: string
  kind: ResourceKind
  label: string
  /** the address, the command line, the path, or the words */
  value: string
  note?: string
  /** a free heading: Production, Design, Accounts */
  group?: string
}
/** `found` is read out of the repository each time and was never written down; keeping one adds it to `kept`. */
export interface ResourceView { kept: Resource[]; found: (Resource & { from: string })[] }

// ── Atlas: what an existing codebase holds (`server/atlas`, docs/briefs/homebase.md) ──
/** A checkout on the hub's machine that could become a project. Clones of the same history are one entry. */
export interface CodeCheckout {
  path: string
  name: string
  /** the README's first paragraph */
  about?: string
  branch?: string
  commits: number
  lastCommit?: { at: string; subject: string }
  /** uncommitted entries */
  dirty: number
  files: number
  languages: string[]
  /** `owner/name` when the remote says so */
  remote?: string
  /** the project it already is */
  project?: string
  /** other checkouts of the same history: clones, not worktrees */
  clones: { path: string; branch?: string; at?: string }[]
  worktrees: number
  /** the person's own commits are in it; false for somebody else's project */
  mine: boolean
}

export interface CodeCommit { sha: string; subject: string; author: string; at: string }
export interface CodeBranch { name: string; at: string; subject: string; /** commits it has that the main branch lacks */ ahead: number; behind: number; current?: boolean; /** where it is checked out besides the project's folder */ worktree?: string }
/** The repository as it stands this moment. Read live, never stored. */
export interface CodeState {
  head: string
  branch?: string
  main?: string
  detached?: boolean
  upstream?: string
  /** against the upstream; absent when there is none */
  ahead?: number
  behind?: number
  dirty: { path: string; state: 'new' | 'changed' | 'deleted' | 'renamed' }[]
  dirtyCount: number
  stashes: { ref: string; subject: string; at: string }[]
  /** the newest ten */
  commits: CodeCommit[]
  commitCount: number
  /** branches with work the main branch lacks, newest first, at most 40 */
  branches: CodeBranch[]
  /** branches with nothing the main branch lacks */
  mergedBranches: number
  worktrees: number
  remote?: { name: string; url?: string }
  tag?: { name: string; at: string; since: number }
  /** commits a week for the last 26 weeks, oldest first */
  weeks: number[]
}
export type CommandKind = 'run' | 'test' | 'check' | 'build' | 'deploy' | 'other'
export interface CodeCommand { label: string; run: string; kind: CommandKind; /** the file that names it */ from: string }
export interface CodeDoc { path: string; title: string; at?: string; words: number; /** a plan, brief, report or note that stands as written */ record: boolean; plan?: boolean }
/** What can be measured without a model, for one commit. */
export interface CodeFacts {
  head: string
  at: string
  files: number
  lines: number
  languages: { name: string; files: number; lines: number }[]
  /** "Node 22", "Hono", "React", "SQLite": from manifests, plainly named */
  stack: string[]
  commands: CodeCommand[]
  docs: CodeDoc[]
  tests: { files: number }
  /** names only, from .env.example and the like */
  env: string[]
  /** files changed most in the last 90 days */
  hot: { path: string; changes: number }[]
  /** services, containers and units the repository defines */
  services: { name: string; from: string }[]
}

/** Reading code can only show that a thing is `built`. `works` and `broken` come from a person or a check that ran. */
export type FeatureState = 'works' | 'built' | 'partly' | 'broken' | 'planned' | 'unsure'
export type MapBy = 'reader' | 'you'
export interface MapFeature {
  id: string
  name: string
  what: string
  state: FeatureState
  area?: string
  /** where it lives, for anyone who wants to look */
  files: string[]
  /** why the state was given, in one line */
  why?: string
  /** your own words about it */
  note?: string
  by: MapBy
  at: string
  /** commits that touched its files since `at`; worked out on reading */
  changed?: number
}
export interface MapArea {
  id: string
  name: string
  paths: string[]
  files: number
  lines: number
  /** absent until it has been read */
  what?: string
  how?: string
  by: MapBy
  readAt?: string
  readHead?: string
  /** commits that touched it since it was read; worked out on reading */
  changed?: number
}
export type PlanState = 'current' | 'done' | 'dropped' | 'unsure'
/** A plan document found in the repository, and what it still leaves open. */
export interface MapPlan { id: string; path: string; title: string; says?: string; state: PlanState; open: string[]; by: MapBy; at: string; written?: string }
/** Something only a person can say. */
export interface MapQuestion { id: string; ask: string; why?: string; options?: string[]; /** a feature or an area it is about */ about?: string; answer?: string; answeredAt?: string; skipped?: boolean }
export interface CodeMap {
  /** what it is and where it stands, a few sentences */
  summary?: string
  summaryBy?: MapBy
  areas: MapArea[]
  features: MapFeature[]
  plans: MapPlan[]
  questions: MapQuestion[]
  readAt?: string
  readHead?: string
  /** the model that read it */
  model?: string
}
export interface ReadingStatus {
  state: 'idle' | 'reading' | 'done' | 'failed' | 'stopped'
  /** "Reading Notes" */
  step?: string
  done: number
  total: number
  startedAt?: string
  endedAt?: string
  error?: string
}
export interface CodeCheck { command: string; state: 'running' | 'passed' | 'failed'; exitCode?: number; output: string; head: string; at: string; seconds?: number }
/** GET /api/projects/:id/code */
export interface CodeView {
  state: CodeState
  facts: CodeFacts
  map: CodeMap
  reading: ReadingStatus
  /** what is new since this person last looked at the project; absent on a first look */
  since?: { at: string; head: string; commits: CodeCommit[]; count: number }
  check?: CodeCheck
  /** `.project/` is kept out of git, on this machine only */
  privateNotes: boolean
  /** a model can be asked to read */
  canRead: boolean
}
/** Work that was already written down somewhere in the repository. Nothing here joins the project until it is kept. */
export interface FoundWork {
  id: string
  kind: 'plan' | 'list' | 'comments' | 'branches' | 'stashes' | 'issues'
  title: string
  path?: string
  at?: string
  items: { id: string; text: string; line?: number; path?: string; url?: string }[]
  /** items past the ones listed */
  more?: number
}
/** One line on the wall for each project with a repository. */
export interface CodeGlance { branch?: string; lastCommit?: { at: string; subject: string }; dirty: number; ahead?: number; features?: Partial<Record<FeatureState, number>>; reading?: boolean }

export interface SpecMust {
  id: string // 'S-1'
  text: string
  claimedBy: string[] // plan node ids citing it
  delivered: boolean // a citing node is done
  verified: boolean // …and its errand's seal passed
}
export interface Spec {
  id: string
  title: string
  musts: SpecMust[]
  body: string
}

export interface LedgerLine { ts: string; node?: string; text: string }
export interface Decision { ts: string; question: string; answer: string; petition?: string }

export interface ProjectDetail extends Project {
  brief: string
  plan: PlanNode[]
  specs: Spec[]
  ledger: LedgerLine[]
  decisions: Decision[]
  remembrance: { subject: string; body: string }[]
  scratch: string
  parts?: Part[]
}

// ── Scriptorium + Lector ────────────────────────────────────────────────────
export interface LibDoc {
  id: string
  source: 'project' | 'product' | 'component' | 'config' | 'note' | 'transcript' | 'file' | 'system'
  scope: string // project id, component name…
  /** the system whose reference shelf this document stands on, whatever its source */
  system?: string
  /** who keeps a book on a system's shelf: the Librarian rewrites its own, proposes changes to yours, and only reads a source file in place */
  keeper?: 'librarian' | 'you' | 'source'
  /** true for a record: a brief, report, handoff, plan or dated write-up that stands as written and is never checked against the code */
  record?: boolean
  path: string
  title: string
  version?: string
  updatedAt: string
  stale?: boolean
  /** username of the person whose document this is, when personal */
  owner?: string
  /** who else on the hub may read or annotate this document */
  shared?: NoteShare[]
  /** what the caller may do with this document */
  access?: NoteAccess
  /** true when uploaded directly into the Scriptorium shelves */
  uploaded?: boolean
}
export interface Marginalia {
  id: string
  docId: string
  author: string
  authorName: string
  heading?: string
  quote?: string
  body: string
  createdAt: string
}
export interface SearchHit {
  doc: LibDoc
  section: string
  snippet: string // may contain <mark>
  score: number
  /** a hit on a vendor documentation shelf, and the version of the product its text is for */
  shelf?: string
  version?: string
  /** 'agy' when the hit is in a transcript of an agy session */
  source?: string
}
export interface LectorAnswer {
  answer: string // markdown
  citations: { doc: string; title: string; section: string }[]
  /** commands that answer the question, ready to copy */
  commands?: LibCommand[]
  /** a change to a book the Librarian wrote down for the owner to accept */
  proposal?: string
}

// ── Scriptorium: the reference shelves (see docs/briefs/library-reference.md) ──
export interface LibFact { label: string; value: string; kind?: 'text' | 'url' | 'path' | 'unit' | 'port' }
/** A command as its shelf's card gives it. */
export interface LibCommandInput { label: string; run: string; note?: string; /** it changes or stops something */ danger?: boolean }
/** A command the library knows: from a shelf's card, or lifted from a code block in one of its books. */
export interface LibCommand extends LibCommandInput {
  id: string
  system: string
  systemTitle: string
  lang?: string
  from: 'card' | 'book'
  doc?: string
  docTitle?: string
  /** heading path of the passage it was lifted from */
  section?: string
}
export interface LibSystemSource { path: string; as?: 'docs' | 'config'; include?: string[] }
/** One "thing" the library keeps reference for: a service, the machine itself, a tool, an idea. `system.yaml` on disk. */
export interface LibSystem {
  id: string
  title: string
  summary: string
  kind: 'service' | 'machine' | 'tool' | 'concept'
  order?: number
  facts: LibFact[]
  /** files and folders read where they are */
  sources: LibSystemSource[]
  /** the checkout whose history says whether the books fell behind */
  repo?: string
  /** systemd unit, when it runs as one */
  unit?: string
  commands: LibCommandInput[]
  /** books the owner says are records, whatever the Librarian guessed: file names or paths as the shelf shows them, simple globs allowed */
  records?: string[]
  /** books the owner says are kept current, whatever the Librarian guessed */
  living?: string[]
}
export interface LibHealthNote { kind: 'stale' | 'missing-source' | 'no-overview' | 'no-commands' | 'changed' | 'dead-command' | 'reported'; text: string; doc?: string }
export interface LibHealth { state: 'kept' | 'behind' | 'thin' | 'unread'; notes: LibHealthNote[]; checkedAt?: string }
export interface LibSystemView extends LibSystem { books: number; words: number; commandCount: number; health: LibHealth; updatedAt?: string }
/** A shelf the Librarian found on this machine and offers to put up. */
export interface LibSuggestion { id: string; why: string; system: LibSystem; docs: number }
export type WingMode = 'open' | 'folded' | 'hidden'
/** How one person keeps the hall: by wing id (`systems`, `project:<id>`, `files`, `notes`, `vendor`, `pages`, `sessions`). */
export interface LibPrefs { wings: Record<string, WingMode> }
export interface LibProposal {
  id: string
  system: string
  systemTitle: string
  /** file name of the book on the shelf, `overview.md`; a new name makes a new book */
  book: string
  title: string
  content: string
  why: string
  /** who wrote it: `librarian`, an agent's id, a person's username */
  by: string
  kind: 'write' | 'report'
  at: string
  /** the book as it stands, when it exists, so the change can be read side by side */
  current?: string
}
export interface LibRound { at: string; did: string[]; systems: { id: string; title: string; health: LibHealth }[]; model: boolean }

// ── Epiphany: artifacts ─────────────────────────────────────────────────────
export interface Artifact {
  id: string
  title: string
  scope: string // 'global' or project id
  /** username of the person whose artifact this is; absent on hub/project artifacts */
  owner?: string
  /** who else on the hub may see or interact with this artifact */
  shared?: NoteShare[]
  /** what the person asking may do with it */
  access?: NoteAccess
  theme?: string
  capabilities: string[] // 'store' | 'submit' | 'ask' | 'files' | 'live'
  versions: number
  updatedAt: string
  /** ready is false until the outside address has answered once (Cloudflare can take minutes to publish it).
   *  version is what the link shows (what an owner last published); stale says the hub now holds something newer. */
  share?: { url: string; expiresAt: string; ready?: boolean; version?: number; stale?: boolean }
  inbox: number // submissions waiting for approval
  /** What a submission becomes once approved. */
  onSubmit?:
    | { do: 'note'; notebook?: string; project?: string }
    | { do: 'resume'; errand: string }
    | { do: 'errand'; project: string; title: string; worker?: string }
    | { do: 'senior'; project: string }
  /** Render check of the latest version, when one ran. */
  check?: { ok: boolean; problems: string[]; at: string }
  /** plugins whose live readings the page may follow, granted by an owner */
  livePlugins?: string[]
  /** one plain sentence saying what the page is for */
  summary?: string
  tags?: string[]
  pinned?: boolean
  /** set while the page is in the archive: out of the list, still openable */
  archivedAt?: string
  /** 'external' when the page was written from text found outside the hub */
  trust?: 'external'
  /** who made it: an errand's worker, or a coordinator conversation ('voice', 'senior:<project>') */
  maker?: { errand?: string; conv?: string }
  /** 'composed' pages are laid out by the hub from blocks; 'html' pages were written whole */
  kind?: 'html' | 'composed'
  /** names of the datasets the page reads: its numbers are pushed to it, not written into it */
  data?: string[]
  /** with ?q: the passage that matched */
  snippet?: string
  /** an update that gave the page already published: no version was added */
  unchanged?: boolean
}

// ── Host: plugins ───────────────────────────────────────────────────────────
export interface PluginInfo {
  id: string
  name: string
  description: string
  kind: 'core' | 'bundled' | 'private'
  tier: 1 | 2 | 3
  enabled: boolean
  status: 'ok' | 'degraded' | 'down' | 'off'
  tools: string[]
  /** url of a panel page rendered in a sandboxed frame, if tier 3 */
  panel?: string
  rail?: { label: string; glyph?: string }
  error?: string
  /** the Ark secrets the manifest asks for, and whether each one is set (never the value) */
  secrets?: { name: string; set: boolean }[]
  /** where its plugin.yaml lives, relative to the repo */
  path?: string
  /** panels the plugin offers as MCP Apps: GET /api/plugins/:id/apps/:name */
  apps?: { uri: string; name: string; tool?: string }[]
}

export interface ToolInfo {
  name: string // 'orison.create', 'errand.start'…
  description: string
  plugin: string
  inputSchema: Record<string, unknown> // JSON Schema
  /** shown in the ⌘K palette */
  palette?: { title: string; group?: string }
  /** the step cannot be undone: only you may call it */
  gated?: boolean
}

// ── Seraph: inference ───────────────────────────────────────────────────────
export type Lane = 'you' | 'errands' | 'vigil'
/** Where a model would be served if asked now: on this machine, in the cloud, by nothing, or Seraph cannot say. */
export type ModelWhere = 'local' | 'cloud' | 'dark' | 'unknown'
export interface ModelPlace { where: ModelWhere; /** the roster id that would answer */ servedBy?: string; /** its name, for people */ label?: string }
export interface SeraphCircuit extends ModelPlace { id: string; name: string; state: string }

/** One model source: an OpenAI-compatible server (Ollama, LM Studio, llama.cpp, OpenRouter…) or a Seraph. */
export interface ModelSourceState {
  id: string
  kind: 'seraph' | 'openai'
  label: string
  url: string
  /** 'local' keeps calls on this machine or network; guessed from the address unless whereSet. */
  where: 'local' | 'cloud'
  whereSet?: boolean
  /** The model used when a lane names only this source. */
  model?: string
  /** whether a key or token is sealed for it (the key itself never leaves the hub) */
  key: boolean
  reachable: boolean
  error?: string
  /** how many models it lists */
  models: number
  /** set from OPENAI_BASE_URL / MIRACLE_MODEL_URL rather than stored */
  fromEnv?: boolean
}

export interface ChoirState {
  provider: string // 'seraph' | 'mock'
  reachable: boolean
  localReachable?: boolean
  localStatus?: {
    engine?: string
    profile?: string
    vision?: boolean
    parallel?: number
    ctxSize?: number
    blocked?: 'standby' | 'comfy' | 'lent' | 'loading' | 'switching' | 'cloud' | 'down'
  }
  /** Miracle's door to the Seraph service: where it is and what it said last. Owners only. */
  seraph?: { url: string; token: boolean; version?: string; error?: string; phase?: string; tokPerSec?: number }
  /** Seraph's roster: `loaded` means ready to serve now; `why` says why not. */
  models: { id: string; role: 'small' | 'large' | 'other'; loaded: boolean; label?: string; lane?: string; enabled?: boolean; why?: string; price?: { input: number; output: number; cacheRead?: number }; window?: number; source?: string }[]
  /** Every model source Miracle asks, first source first. Owners only. Model names are "source:model", plain for the first source. */
  sources?: ModelSourceState[]
  /** Seraph's circuits (aliases such as seraph/talent) and where each would be served right now. */
  circuits?: SeraphCircuit[]
  queue: Record<Lane, number>
  current?: { lane: Lane; label: string; startedAt: string }
  today: { calls: number; tokensIn: number; tokensOut: number; cloudUsd: number }
}

export interface UserInfo {
  id: string
  username: string
  name: string
  role: Role
  disabled: boolean
  /** a short personal motto or bio shown on your account and the Hearth */
  about?: string
  /** personal accent tint for monograms and household cards */
  color?: string
  /** a one-line status or intention shared with the household */
  statusText?: string
  statusAt?: string
  /** a Tailscale login that signs this user in without a password, when trusted */
  tailscaleLogin?: string
  /** the email Cloudflare Access (Google sign-in) vouches for; signs this user in when it arrives through Access */
  accessEmail?: string
  trustTailnet: boolean
  createdAt: string
  lastSeen?: string
}
export interface AuthState {
  /** true while no account exists: the first person to arrive creates the owner */
  setup: boolean
  /** creating the first owner also needs `code`: the one-time code in the hub's log and in <data>/setup-code */
  setupCode?: boolean
  me: Me | null
  /** the hub's own look for a browser that has not chosen one: 'plain' on a new hub */
  look?: 'rite' | 'plain'
  /** present when Cloudflare Access vouched for this browser: the email it signed in, and whether an account has it */
  access?: { email: string; linked: boolean }
}
export interface SessionInfo { id: string; createdAt: string; lastSeen: string; agent: string; current: boolean }

export interface Me {
  user?: UserInfo
  actor: Actor
  host: string
  version: string
  dev: boolean
}

// ── Settings ────────────────────────────────────────────────────────────────
export type SettingValue = string | number | boolean
export interface SettingDef {
  /** dotted, prefixed by the module or plugin: 'ophanim.defaultWorker' */
  key: string
  /** a core module id ('seraph', 'ophanim'…) or a plugin id; one section of the page each */
  group: string
  label: string
  /** one plain sentence: what it does and what changing it costs */
  description: string
  type: 'string' | 'text' | 'number' | 'boolean' | 'select'
  default: SettingValue
  options?: { value: string; label: string }[]
  min?: number
  max?: number
  unit?: string
  pattern?: string
  /** takes effect only after the hub restarts */
  restart?: boolean
}
export interface SettingsGroup { id: string; label: string; settings: (SettingDef & { value: SettingValue; changed: boolean; updatedAt?: string })[] }

export interface VersionInfo { version: string; commit?: string; committedAt?: string; node: string; platform: string; startedAt: string; dataDir: string; changelog: string }

/** A worker the hub could hire for an errand, and whether it is actually there. */
export interface WorkerInfo {
  id: string // 'hermes' | 'pi' | 'agy' | 'claude' | 'grok' | 'mock'
  label: string
  where: 'local' | 'cloud'
  installed: boolean
  version?: string
  models: string[]
  enabled: boolean
  note?: string // why it is unavailable, or what it is good for
  /** an ACP agent Miracle ships a spec for, beyond its long-standing workers */
  preset?: boolean
  /** an agent an owner added */
  custom?: boolean
  /** the command line a preset or added agent is started with */
  command?: string
  /** the worker a new errand gets when nobody names one */
  isDefault?: boolean
}

/** A coding agent an owner added: `/api/workers/agents`. */
export interface CustomAgent {
  id: string
  label: string
  command: string
  args: string[]
  where: 'local' | 'cloud'
  /** folders in the home folder it may write inside the sandbox */
  stateDirs: string[]
  /** plain, non-secret environment values */
  env: Record<string, string>
  from_registry?: string
  createdAt: string
}

/** One agent of the public ACP registry, as `GET /api/workers/registry` offers it. Its words are outside text. */
export interface RegistryEntry {
  id: string
  name: string
  description: string
  website?: string
  version: string
  /** how it would be started, or null when Miracle cannot start it on this machine */
  launch: { cmd: string; args: string[]; env?: Record<string, string> } | null
  installed: boolean
  added: boolean
  /** the id to add it under (or the one it already has) */
  agentId: string
}

export interface RegistryList {
  entries: RegistryEntry[]
  error?: string
}

// ── Vigil: work done while the machine is quiet ─────────────────────────────
/** Why the Vigil is or is not at work right now. */
export interface VigilStatus {
  enabled: boolean
  /** true when every condition for working holds */
  idle: boolean
  /** plain sentences: what the Vigil is waiting for, empty when idle */
  waitingOn: string[]
  /** the office being kept right now */
  running?: { office: string; label: string; since: string }
  pausedUntil?: string
  /** percent busy, when the machine can say */
  gpu?: number
  /** degrees Celsius, when the machine can say */
  gpuTemp?: number
  /** minutes since a person last did anything */
  quietMinutes: number
  /** minutes of model time used in the last 24 hours, and the cap */
  spentMinutes: number
  maxMinutes: number
  /** the Seraph model the Vigil uses, and where it would be served right now */
  model?: string
  place?: ModelPlace
  /** true when the Vigil only works while its model runs on this machine */
  onlyWhenLocal?: boolean
}
/** One duty the Vigil keeps. */
export interface OfficeInfo {
  id: string
  label: string
  description: string
  /** hours between runs */
  everyHours: number
  /** needs the local model, so it waits for the GPU as well as for you */
  needsModel: boolean
  enabled: boolean
  /** registered by a plugin, if any */
  plugin?: string
  lastRun?: VigilRun
  nextDue?: string
}
export interface VigilRun {
  id: string
  office: string
  startedAt: string
  endedAt?: string
  outcome: 'running' | 'done' | 'nothing' | 'yielded' | 'failed'
  summary: string
  tokens: number
}
/** Something the Vigil found and left for a person: never an action already taken. */
export interface VigilFinding {
  id: string
  office: string
  kind: 'risk' | 'stalled' | 'counsel' | 'docs' | 'triage' | 'broken' | 'hygiene' | 'note' | 'machine'
  title: string
  body: string // markdown
  project?: string
  errand?: string
  note?: string
  /** when present, the finding can be turned into a rung on the Ladder with one press */
  rung?: { title: string; outcome: string; done_when?: string }
  /** the Petition that puts this finding to the person as a choice, while it is open */
  card?: string
  /** a rewrite of one passage of a document that has drifted from the code, ready for an owner to apply */
  draft?: { path: string; oldText: string; newText: string; section?: string }
  createdAt: string
}
export interface VigilView { status: VigilStatus; offices: OfficeInfo[]; runs: VigilRun[]; findings: VigilFinding[] }

// ── Hearth: what two people on one hub keep between them ────────────────────
export interface HearthPerson {
  username: string
  name: string
  role: Role
  color?: string
  about?: string
  statusText?: string
  statusAt?: string
  lastSeen?: string
  online: boolean
}

export interface HearthBallot {
  primary: number
  also: number[]
  at: string
}

export interface HearthConcordOutcome {
  kind: 'unanimous' | 'overlap' | 'split' | 'drawn'
  winner?: number
  label?: string
  summary: string
  drewLots?: boolean
}

export interface HearthAsk {
  id: string
  /** 'ask': a question put to one person; 'concord': a blind two-key choice sealed until both choose */
  kind: 'ask' | 'concord'
  from: string
  fromName: string
  to?: string
  toName?: string
  participants: string[]
  question: string
  context?: string
  options: string[]
  state: 'open' | 'sealed' | 'withdrawn'
  /** set once answered ('ask') or once both ballots match/draw ('concord') */
  chosen?: number
  chosenNote?: string
  answeredBy?: string
  answeredAt?: string
  /** usernames who have cast their lot so far */
  voted: string[]
  /** the caller's own ballot while open */
  myVote?: HearthBallot
  /** revealed to everyone only once state === 'sealed' */
  votes?: Record<string, HearthBallot>
  outcome?: HearthConcordOutcome
  createdAt: string
  sealedAt?: string
}

export interface HearthParcel {
  id: string
  from: string
  fromName: string
  to: string
  toName: string
  title: string
  kind: 'letter' | 'passage' | 'note' | 'artifact'
  /** true while unlockAt is still in the future (body and ref are withheld server-side) */
  locked: boolean
  unlockAt?: string
  openedAt?: string
  body?: string
  ref?: { kind: 'note' | 'artifact' | 'doc'; id: string; title: string; section?: string; quote?: string; href: string }
  reaction?: string
  createdAt: string
}

export interface HearthListItem {
  id: string
  text: string
  done: boolean
  addedBy: string
  addedByName: string
  doneBy?: string
  doneByName?: string
  note?: string
  createdAt: string
  doneAt?: string
}

export interface HearthList {
  id: string
  title: string
  icon?: string
  createdBy: string
  items: HearthListItem[]
  updatedAt: string
}

export interface HearthTurn {
  id: string
  title: string
  icon?: string
  lastBy?: string
  lastByName?: string
  lastAt?: string
  lastNote?: string
  nextUp?: string
  nextUpName?: string
  counts: Record<string, number>
  history: { by: string; byName: string; note?: string; at: string }[]
  updatedAt: string
}

export interface HearthSpark {
  id: string
  from: string
  fromName: string
  to: string
  toName: string
  kind: string
  message: string
  createdAt: string
  seenAt?: string
}

export interface HearthView {
  people: HearthPerson[]
  asks: HearthAsk[]
  parcels: HearthParcel[]
  lists: HearthList[]
  turns: HearthTurn[]
  sparks: HearthSpark[]
  sharedNotes: NoteSummary[]
  sharedArtifacts: Artifact[]
}

// ── Hours: the calendar (`server/hours`) ────────────────────────────────────
// Times: a timed entry's `start`/`end` are ISO 8601 instants ("2026-12-24T18:00:00.000Z" or with an offset).
// An all-day entry's `start`/`end` are plain dates "YYYY-MM-DD"; `end` is exclusive (a one-day entry on the 24th
// ends on the 25th). The page draws instants in the browser's own time zone.
export type HoursSource = 'miracle' | 'google' | 'feed'
export type HoursCan = 'view' | 'edit'
export interface HoursShare { with: string; can: HoursCan }

export interface HoursCalendar {
  /** 'cal_…' (Miracle's own), 'g.…' (Google), 'f.…' (a subscribed link). URL-safe: letters, digits, . _ - ~ only */
  id: string
  source: HoursSource
  name: string
  /** '#rrggbb'; the viewer's own choice when they made one, else the calendar's */
  color: string
  /** the viewer's own switch: false keeps the calendar listed but leaves its entries off the page */
  visible: boolean
  /** the viewer may add, change and remove entries in it */
  canEdit: boolean
  /** the viewer made it (Miracle), connected it (Google) or subscribed to it (feed) */
  mine: boolean
  /** the Miracle username it belongs to */
  owner: string
  ownerName?: string
  /** Miracle calendars only: the accounts that also have it. Only its owner sees and changes this list. */
  shared?: HoursShare[]
  /** each person's first Miracle calendar: where a new private entry goes */
  primary?: boolean
  description?: string
  /** Google: the connected account's email, and the role that account holds on the calendar */
  account?: string
  googleRole?: 'owner' | 'writer' | 'reader' | 'freeBusyReader'
  /** Google: the people the Google calendar itself is shared with, when the account may see them */
  googleShared?: { email: string; role: string }[]
  /** feed: when it was last read, and the sentence to show when the last read failed */
  syncedAt?: string
  error?: string
}

export interface HoursRepeat {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly'
  /** every N days/weeks/months/years; default 1 */
  interval?: number
  /** weekly only: the weekdays it falls on; default is the start's own weekday */
  byDay?: ('MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU')[]
  /** last day it may fall on, 'YYYY-MM-DD' inclusive */
  until?: string
  /** or: stop after this many */
  count?: number
}

export interface HoursEntry {
  /** URL-safe. One occurrence of a repeating entry has its own id and carries `series`. */
  id: string
  calendar: string
  source: HoursSource
  title: string
  start: string
  end: string
  allDay: boolean
  /** IANA zone the entry was written in ("America/New_York"); a repeating entry keeps its wall-clock time in it */
  tz?: string
  location?: string
  notes?: string
  /** the entry's own colour, when it has one; otherwise the page uses its calendar's */
  color?: string
  /** set on the series and on each occurrence */
  repeat?: HoursRepeat
  /** an occurrence of a repeating entry: the id of the series it belongs to */
  series?: string
  /** minutes before the start to send a push; [] or absent means none */
  remind?: number[]
  /** Miracle entries: the username that wrote it, and the accounts it is shared with beyond its calendar's own sharing */
  owner?: string
  ownerName?: string
  shared?: HoursShare[]
  /** the viewer wrote it */
  mine: boolean
  /** the viewer may change or remove it */
  canEdit: boolean
  /** Google: open it there; who else is invited */
  link?: string
  attendees?: { name?: string; email: string; response?: 'accepted' | 'declined' | 'tentative' | 'needsAction'; self?: boolean }[]
  /** Google: a video-call link when the entry has one */
  meet?: string
  createdAt?: string
  updatedAt?: string
}

/** What the page sends to write an entry. On PATCH every field is optional and only the fields sent change. */
export interface HoursEntryInput {
  calendar?: string
  title?: string
  start?: string
  end?: string
  allDay?: boolean
  tz?: string
  location?: string | null
  notes?: string | null
  color?: string | null
  repeat?: HoursRepeat | null
  remind?: number[]
  shared?: HoursShare[]
}

/** A rotating work pattern (plain: a shift schedule) that marks the days someone works. */
export interface HoursWatch {
  id: string
  owner: string
  ownerName?: string
  /** "B shift" */
  name: string
  color: string
  /** a day worked, 'YYYY-MM-DD': the first day of the cycle */
  anchor: string
  /** alternating runs of days, on then off, repeating from the anchor: 24 on / 72 off is [1, 3] */
  cycle: number[]
  /** when a working day starts, 'HH:MM' local, and how many hours it lasts (24 runs into the next morning) */
  startTime: string
  hours: number
  /** single days that differ from the pattern: a trade, overtime, leave */
  days: { date: string; kind: 'on' | 'off'; note?: string }[]
  /** accounts that also see it (view only) */
  shared: string[]
  /** the viewer's own switch */
  visible: boolean
  mine: boolean
}
export interface HoursWatchInput { name?: string; color?: string; anchor?: string; cycle?: number[]; startTime?: string; hours?: number; shared?: string[]; visible?: boolean }

export interface HoursGoogleAccount {
  /** short id used in routes and in calendar ids */
  id: string
  email: string
  name?: string
  /** 'expired' means Google refused the stored sign-in and the person must connect again */
  state: 'ok' | 'expired' | 'error'
  error?: string
  syncedAt?: string
}
export interface HoursGoogleState {
  /** the hub holds a Google client id and secret, so Connect can start */
  configured: boolean
  /** the address to register with Google as an authorised redirect URI */
  redirectUri: string
  accounts: HoursGoogleAccount[]
}

export interface HoursView {
  from: string
  to: string
  calendars: HoursCalendar[]
  /** every entry that touches [from, to), repeating ones expanded, hidden calendars left out, sorted by start */
  entries: HoursEntry[]
  watches: HoursWatch[]
  google: HoursGoogleState
  /** the other accounts on the hub that something can be shared with */
  people: { username: string; name: string; color?: string }[]
  /** true when a Google or feed calendar was stale and is being read again; a `hours.synced` Scroll line follows */
  syncing: boolean
}
