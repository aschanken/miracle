// The plain look's words. Every piece of interface copy is written once, in Miracle's own vocabulary; in the plain
// skin this file says the same thing with ordinary names. It works on the page, not in the components: text the
// interface draws is passed through `plainly`, so a new screen is covered the day it is written. Two rules keep it
// honest: what a person or an agent wrote (notes, titles, chat, markdown) is never touched, and a word that is also
// ordinary English ("voice", "host", "must") changes only where the interface uses it as a name.
//
// To fix a sentence that reads badly in the plain look, add a line to PHRASES. To rename a thing, change NAMES.

/** A themed name and the ordinary one. Order matters: longer names first. `s` adds the plural. */
const NAMES: [string, string][] = [
  ['Seal of Miracle', 'status map'], ['The Voice', 'The assistant'], ['the Voice', 'the assistant'], ['Voice’s', 'assistant’s'],
  ['Scriptorium', 'Library'], ['Marginalia', 'Margin notes'], ['Epiphany', 'Artifacts'], ['Orison', 'Notes'], ['Hearth', 'Together'], ['Concord', 'Blind vote'], ['Altar', 'Home'], ['Lexicon', 'Help'],
  ['Watchtowers', 'System status'], ['Watchtower', 'Status check'], ['Dispensation', 'Autonomy'], ['Remembrance', 'Memory'],
  ['Ophanim', 'Task runner'], ['Shewstone', 'Interface'], ['Trumpet', 'Notifications'], ['Chronicle', 'Logbook'],
  ['Privy Council', 'Advisory panel'], ['Pathway Oracle', 'Provider quotas'], ['Visual Assay', 'Screenshot check'],
  ['The Choir', 'Models'], ['the Choir', 'Models'], ['Choir', 'Models'], ['Scryer', 'Supervisor'], ['Lector', 'Librarian'], ['Invocation', 'Command bar'],
  ['Petition', 'Decision'], ['Errand', 'Task'], ['Rung', 'Step'], ['Senior', 'Project lead'], ['Vigil', 'Background work'],
  ['Sigil', 'Sign-in'], ['Ark', 'Vault'], ['Labors', 'Projects'],
]
/** Names that are ordinary words too: changed only when written with a capital, as the interface writes a name. */
const CAPITAL_ONLY: [string, string][] = [['Ladder', 'Steps'], ['Host', 'Plugins'], ['Scroll', 'Activity'], ['Seal', 'Receipt'], ['Parcel', 'Keepsake'], ['Spark', 'Nudge'], ['Flight', 'Phase'], ['Office', 'Job'], ['Voice', 'Chat']]

/** Whole labels: a button, a tab, a heading that is exactly this. */
const LABELS: Record<string, string> = {
  'hours': 'Calendar', 'labors': 'Projects', 'ladder': 'Steps', 'errands': 'Tasks', 'voice': 'Chat', 'host': 'Plugins', 'invoke': 'Search', 'vigil': 'Background',
  'the scroll': 'Activity', 'scroll': 'Activity', 'seal': 'Approve', 'seal it': 'Save it', 'musts': 'Requirements', 'specs': 'Specs',
  'away': 'Idle', 'again': 'Replay', 'cast': 'run', 'the compass': 'go to', 'yours alone': 'Your own', 'bundled': 'Built in', 'the thin core': 'Core', '✠': '✓', 'must': 'requirement', 'lit': 'on', 'kept': 'saved', 'keeping…': 'saving…', 'writing': 'editing',
}

/** A label that means something else in one place: [where, the label, what to say there]. */
const HERE: [string, string, string][] = [['.seal-card h3', 'Seal', 'Receipt'], ['.verdict h3', 'Your eye, then your seal', 'Look it over, then approve']]

/** Sentences and turns of phrase, before the names are swapped. First match wins for each stretch of text. */
const PHRASES: [RegExp, string][] = [
  // Whole sentences first: where the plain look would rather say something else than translate word for word
  [/\bThe Choir is working\b/g, 'A model is working'], [/\bThe Choir is at rest\b/g, 'No model is working'], [/\bThe Choir, every model\b/g, 'Models'], [/\bto the Choir\b/g, 'to a model'],
  [/\bSpeak, and it is done: go somewhere, find, ask, do\b/g, 'Search, ask, or run a command'],
  [/\bTrace a sign\b/g, 'Draw a gesture'], [/\bDraw a sign\b/g, 'Draw a gesture'], [/\btrace a sign\b/g, 'draw a gesture'], [/\bto cast it\b/g, 'to run it'], [/\bputs the hand down\b/g, 'cancels'], [/\bSpells you cast by tracing them\b/g, 'Shortcuts you draw'], [/\bA stroke that is no sign falls slack and nothing happens\./g, 'A stroke that matches nothing does nothing.'], [/\ba thread follows your hand\b/g, 'a line follows the pointer'], [/^Signs$/g, 'Gestures'], [/\bAll sealed\./g, 'All approved.'], [/\bThe names are strange on purpose, and each one explains itself\. A one-minute walk\b/g, 'A one-minute tour'],
  [/\bEvery name here stands for something ordinary\. This is the whole list\./g, 'What each part of Miracle is and does.'], [/\bFind a name, or the plain word for it\b/g, 'Find a part'], [/\bFilter the Lexicon\b/g, 'Filter'],
  [/\bSigils, embers in flight and the darkening seal\. Off keeps only a brief flare where things land\./g, 'A ticket travels to where your work went. Off keeps only a brief bump where things land.'], [/\bQuiet sounds when a spell leaves, lands or is sealed\./g, 'Quiet sounds when work is sent, arrives or is approved.'],
  [/\bEach project is a ladder\. Each $/g, 'Each project is a plan. Each '], [/\bA new ladder stands\./g, 'Project added.'], [/\bTake this ladder off the wall\b/g, 'Take this project off the list'], [/\bPut this ladder back on the wall\b/g, 'Put this project back on the list'], [/\bThe foot of the ladder is the brief: what\b/g, 'The brief says what'], [/\bprojects stand on the wall\b/g, 'projects added'], [/\barchived ladder\b/g, 'archived project'], [/\barchived ladders\b/g, 'archived projects'], [/\bRaise a new ladder\b/g, 'Add a project'], [/\bThe climb\b/g, 'Progress'], [/\bits Ladder page\b/g, 'its project page'], [/\bsmall steps called rungs\b/g, 'small steps'],
  [/\bPull a thread from here onto\b/g, 'Drag from here onto'], [/\bConsider cleaving it\b/g, 'Consider splitting it'], [/\bawaits your seal\b/g, 'awaits your approval'], [/\bno seal yet\b/g, 'no check yet'],
  [/\bReady for your eye\b/g, 'Ready for review'], [/\b(waits|waiting) for your eye\b/g, '$1 for your review'], [/^Left by $/g, 'Found by '], [/\bEast · the machine\b/g, 'This machine'], [/\bSouth · the models\b/g, 'Models'], [/\bWest · the ways out\b/g, 'Connections'], [/\bNorth · the plugins\b/g, 'Plugins'],
  [/\bOwns the inbox\. Routes to the Seniors\./g, 'Owns the inbox. Routes to the project leads.'], [/\bHas no hands\./g, 'Never edits code itself.'], [/\bspeaks through\b/g, 'runs on'], [/\bSpeak to\b/g, 'Message'], [/\bSpeak into\b/g, 'Message'], [/\bthe sign-in door\b/g, 'the sign-in page'], [/\bthe door\b/g, 'the sign-in page'], [/\bSpeak with\b/g, 'Chat with'], [/\bspeak into it\b/g, 'message it'], [/\bspeak to it\b/g, 'chat with it'], [/\bis considering…/g, 'is thinking…'],
  [/\bKeeping the Ladder\b/g, 'Watching the projects'], [/\bDo the seals still hold\b/g, 'Do finished steps still pass'], [/\bThe chronicle\b/g, 'The logbook'], [/\bCounsel\b/g, 'Suggestions'], [/\bThrough the Vigil\b/g, 'Keep working overnight'], [/\bset to (the )?Vigil\b/g, 'set to keep working overnight'], [/\bThe Vigil will gather\b/g, 'It will be gathered'],
  [/\bWaiting for quiet\b/g, 'Waiting for the computer to be idle'], [/\b(\d+) quiet minutes\b/g, '$1 idle minutes'], [/\bquiet for\b/g, 'idle for'], [/\bas soon as it is quiet\b/g, 'as soon as the computer is idle'], [/\b,? ?without waiting for the quiet\b/g, ' without waiting'], [/\bthe machine falls quiet\b/g, 'the computer is idle'], [/\bThe machine is quiet; it is keeping watch\b/g, 'The computer is idle; it is working'], [/\bIt is waiting for quiet\b/g, 'It is waiting for the computer to be idle'], [/\bIt is not keeping watch\b/g, 'It is switched off'],
  [/\bRest for (\d+) hours\b/g, 'Pause for $1 hours'], [/\brests for eight hours\b/g, 'is paused for eight hours'], [/\bIt is resting\b/g, 'It is paused'], [/\bCarry on\b/g, 'Resume'], [/\bcarries on\b/g, 'resumes'],
  [/\bThe offices it keeps\b/g, 'Scheduled jobs'], [/^\s*is one duty, and each has a candle:[^]*$/g, ' runs on its own schedule. Switch any of them off, or run one now without waiting.'], [/\bLast kept\b/g, 'Last run'], [/\bNot kept yet\b/g, 'Not run yet'], [/\bStanding duty\b/g, 'Scheduled job'], [/\bOne duty the Vigil keeps\b/g, 'One thing background work does on a schedule'], [/\bcan be kept right now\b/g, 'can be run right now'],
  [/\bThe flame is what the Vigil is doing; the oil is today's model minutes\b/g, 'What background work is doing, and today’s model minutes'], [/\bEvery version is kept\b/g, 'Every version is saved'], [/\bis hired per (errand|task)\b/g, 'is brought in per task'], [/\bWho may be hired for an errand\b/g, 'Which agents may be used for a task'], [/\bhired workers\b/g, 'cloud workers'],
  [/\bThe eye in the corner opens wide while a model is thinking\b/g, 'The dial in the corner spins while a model is working'], [/\bGilt means it passed\b/g, 'Green means it passed'], [/\bto unroll it\b/g, 'to open it'], [/\bunroll the Scroll\b/g, 'open the activity log'], [/\bin four quarters beside the Seal\b/g, 'in four groups on Home'],
  [/\bThe great wheel on the Altar\.[^]*$/g, 'The System panel on Home: every core part and plugin with its health. Click one to see what it is.'], [/\bthe Altar is empty\b/g, 'Home is empty'], [/\bis laid here first\b/g, 'is shown here first'],
  // The library
  [/^On the lectern$/g, 'Continue reading'], [/^Fresh ink$/g, 'Recently changed'], [/^Ribbons$/g, 'Bookmarks'], [/^Sortes$/g, 'Random page'], [/^Every wing$/g, 'Everything'], [/^Stacks$/g, 'Shelves'], [/^Vellum$/g, 'Paper'], [/^Night$/g, 'Dark'],
  [/\bDust the shelves: read every source again now\b/g, 'Reindex: read every source again now'], [/\bDust the shelves\b/g, 'Reindex'], [/\bThe shelves are dusted: /g, 'Reindexed: '], [/ stand on them\./g, ' indexed.'],
  [/\bTie a ribbon in a book you mean to come back to\b/g, 'Bookmark a document you mean to come back to'], [/\bTie a ribbon here, to come back to\b/g, 'Bookmark this place'], [/\bTie a ribbon here\b/g, 'Bookmark this place'], [/\bTake the ribbon out\b/g, 'Remove the bookmark'], [/\bA ribbon is tied in it\./g, 'Bookmarked.'], [/\band (\d+) more, each marked on its spine\b/g, 'and $1 more'],
  [/\bPut it back\b/g, 'Back to the library'], [/\bBack to the Stacks\b/g, 'Back to the library'], [/\bThat book is not on the shelves\./g, 'That document is not in the library.'], [/\bWalk the shelves, or ask\b/g, 'Browse, or ask'], [/\bWings of the library\b/g, 'Collections'],
  [/\bNothing is open\. Pull any book from the shelves below; the library keeps your place in each\./g, 'Nothing is open. Open any document below; the library keeps your place in each.'], [/\ba book opened at random\b/g, 'a passage picked at random'], [/\bDraw again\b/g, 'Another'], [/\bOpening a book…/g, 'Picking a passage…'],
  [/\bSession folders left off the shelves\b/g, 'Session folders not indexed'], [/ is off the shelves\. Its files are untouched\./g, ' is no longer indexed. Its files are untouched.'], [/ is back on the shelves\./g, ' is indexed again.'], [/^leave out$/g, 'exclude'], [/^put back$/g, 'include'],
  [/\bWhat was asked\b/g, 'Your turns'], [/\bBefore it on the shelf\b/g, 'Previous'], [/\bAfter it on the shelf\b/g, 'Next'], [/\bThe (first|last) book on its shelf\b/g, 'The $1 document in its group'], [/\bOn the shelves\b/g, 'On the shelves'], [/\bLight the books that answer, where they stand\b/g, 'Highlight the matching documents where they are shelved'],
  [/\b(\d[\d.]*k?) books\b/g, '$1 documents'], [/\b1 book\b/g, '1 document'], [/\bbooks? answers?\b/g, 'documents match'], [/\bSearch every book\b/g, 'Search every document'], [/\bFind in this book\b/g, 'Find in this document'], [/\bA question about this book\b/g, 'A question about this document'], [/\bOpen the rung on the Ladder\b/g, 'Open the step in the plan'], [/\bOpen the spec on the Ladder\b/g, 'Open the spec in the project'],
  [/\bShelves\b/g, 'Browse'], [/\bRites are quiet: no flights[^]*$/g, 'Motion reduced.'], [/\bManner\b/g, 'Preferences'], [/\bThe names stand alone now\./g, 'Plain names hidden.'], [/^Station $/g, 'Step '], [/\bGo to a room: press its letter\b/g, 'Go to a page: press its letter'], [/\bWalk the initiation again\b/g, 'Take the tour again'], [/\bmake it a rung\b/g, 'add it as a step'], [/\bMake it a rung\b/g, 'Add it as a step'], [/\bWho may enter, and as what\b/g, 'Who can sign in, and with what role'], [/\bMiracle’s own face, or a plain one\b/g, 'Miracle’s own look, or this plain one'],
  // Projects and plans
  [/\bits Ladder\b/g, 'its project page'], [/(’|')s Ladder\b/g, '$1s project page'], [/\bLadder\b(?= ·|$)/g, 'Projects'], [/\bthe Ladder\b/g, 'the plan'], [/\bThe Ladder\b/g, 'The plan'],
  [/\bwall of ladders\b/g, 'list of projects'], [/\ba ladder of small steps\b/g, 'a list of small steps'], [/\bEvery project is a ladder leaning there\b/g, 'Every project and how far along it is'],
  [/\bmust lines?\b/g, 'requirements'], [/\bmusts\b/g, 'requirements'], [/\bMusts\b/g, 'Requirements'], [/\b(a|A|each|Each|every|one|One|this|that|another|the|The|new|claimed) must(?=$|[.,;:!?)]| that| which| is\b| was\b| keeps| gets| it\b| a rung| no | of )/g, '$1 requirement'], [/\bMust (S-\d+)/g, 'Requirement $1'], [/\bA new must\b/g, 'A new requirement'],
  [/\bflights\b/g, 'phases'], [/\bflight\b/g, 'phase'], [/\bsealed rungs\b/g, 'finished steps'], [/\bRUNGS SEALED\b/gi, 'steps finished'], [/\brungs sealed\b/g, 'steps finished'],
  [/\b(\d+) to seal\b/g, '$1 to approve'], [/\bwaiting for your seal\b/g, 'waiting for your approval'], [/\ba passing seal\b/g, 'a passing check'], [/\bits seal has nothing to check\b/g, 'its check has nothing to test'],
  [/\bverified by a passing check\b/g, 'verified by a passing check'], [/\b(\d+) turning\b/g, '$1 running'], [/\bNone turning\b/g, 'None running'], [/\bturning\b/g, 'running'],
  [/\bThe summit is whatever the brief says it is\b/g, 'The goal is whatever the brief says it is'], [/\bThe summit\b/g, 'The goal'], [/\bclimb\b/g, 'move'], [/\bcleave\b/g, 'split'], [/\bCleave\b/g, 'Split'],
  [/\bDocked under the plan\b/g, 'Below the plan'], [/\bask its Senior\b/gi, 'ask its project lead'],
  // Notifications and automations
  [/\bThe hub can call a browser\b/g, 'The hub can notify a browser'], [/\bevery device you want called\b/g, 'every device you want notified'], [/\bThis browser is called\b/g, 'Notifications are on for this browser'], [/\bThis browser is not called\b/g, 'Notifications are off for this browser'],
  [/\bCall this browser\b/g, 'Turn on for this browser'], [/\bStop calling this browser\b/g, 'Turn off for this browser'], [/\bWhen this browser is called\b/g, 'When this browser is notified'], [/\bThis browser will be called\b/g, 'This browser will be notified'], [/\bThis browser will not be called\b/g, 'This browser will not be notified'],
  [/\bother browser of yours is also called\b/g, 'other browser of yours is on too'], [/\bother browsers of yours are also called\b/g, 'other browsers of yours are on too'],
  [/\bWrite the rule\b/g, 'Save rule'], [/\bThe rule is written and on\b/g, 'The rule is saved and on'], [/\bNever mind\b/g, 'Cancel'], [/\bA trial, nothing was done\b/g, 'Dry run, nothing was done'], [/\bWhat set them off\b/g, 'Recent triggers'], [/\bsets a rule off\b/g, 'triggers a rule'],
  [/\bis written on the Scroll\b/g, 'appears in the activity log'], [/\bRecordings are written out\b/g, 'Recordings are transcribed'], [/\bIt was already written out\b/g, 'It was already transcribed'], [/\bis written out under its link\b/g, 'is transcribed under its link'], [/\bwritten out below it\b/g, 'transcribed below it'], [/\bWritten out under the recording\b/g, 'Transcribed under the recording'],
  [/\bwhen a Petition asks for your decision\b/g, 'when a decision is waiting on you'], [/\bit is left for you on the Vigil\b/g, 'it is listed for you under Background'],
  [/\boutside your tailnet\b/g, 'outside your private network'], [/\bOpen it to the outside\b/g, 'Create public link'], [/\bHold to open\. You can close it at any time\b/g, 'Hold to create it. You can close it at any time'], [/\buntil you let (it|them) in\b/g, 'until you accept $1'],
  [/\bsaved in the Ark; it is never shown again\b/g, 'saved in the vault; it is never shown again'], [/\bare listed on the Altar\b/g, 'are listed on Home'],
  // Sealing, keeping, holding
  [/\bHold to seal\b/g, 'Hold to confirm'], [/\bhold to seal\b/g, 'hold to confirm'], [/\bHold to let it in\b/g, 'Hold to accept it'], [/\bLet it in\b/g, 'Accept'], [/\blet in\b/g, 'accepted'], [/\bLet in\b/g, 'Accepted'], [/\blets it in\b/g, 'accepts it'],
  [/\bis sealed in the Ark\b/g, 'is stored in the vault'], [/\bsealed in the Ark\b/g, 'stored in the vault'], [/\bSeal a passphrase\b/g, 'Set a passphrase'], [/\bseal a passphrase\b/g, 'set a passphrase'], [/\bWith a passphrase sealed\b/g, 'With a passphrase set'], [/\bSeal it\b/g, 'Save it'],
  [/\bto seal\b/g, 'to approve'], [/\bsealed\b/g, 'approved'], [/\bSealed\b/g, 'Approved'], [/\bseals\b/g, 'receipts'], [/\bseal\b/g, 'receipt'],
  [/\bKeep this brief\b/g, 'Save this brief'], [/\bKeep this spec\b/g, 'Save this spec'], [/\bKeep the new spec\b/g, 'Save the new spec'], [/\bKeep it this way\b/g, 'Save it this way'], [/\bLeave it as it was\b/g, 'Cancel'], [/\bNever mind\b/g, 'Cancel'],
  [/\bIt is kept as you type\b/g, 'It saves as you type'], [/\bEnter keeps it\b/g, 'Enter saves it'], [/\bCtrl\+Enter keeps\b/g, 'Ctrl+Enter saves'], [/\bnot kept, will retry\b/g, 'not saved, will retry'],
  // Notes
  [/\bCatch a thought\b/g, 'Jot something down'], [/\bChoose a knot, or tie a new one\b/g, 'Choose a note, or start a new one'], [/\bEach knot on the rope is a note\.[^]*$/g, 'Each note is marked by what it is for: a thought, a note to keep, a topic to research, or work to hand off.'],
  [/\bNote untied\. It waits in the trash\b/g, 'Note moved to the trash'], [/\bTie it again\b/g, 'Undo'], [/\bPin to the top of the rope\b/g, 'Pin to the top of the list'], [/\bBack on the rope\b/g, 'Back in the list'], [/\bthe rope\b/g, 'the list'],
  [/\bPut it to work\b/g, 'Hand it off'], [/\bput it to work\b/g, 'hand it off'], [/\bput to work\b/g, 'handed off'], [/\bSharpen it into a brief\b/g, 'Turn it into a brief'], [/\bSharpen into a brief\b/g, 'Turn into a brief'],
  [/\bAsk on the Altar\b/g, 'Ask me with a decision card'], [/\ba card on the Altar\b/g, 'a decision card on Home'], [/\bA card on the Altar\b/g, 'A decision card on Home'], [/\bon the Altar\b/g, 'on Home'], [/\bthe Altar\b/g, 'Home'], [/\bThe Altar\b/g, 'Home'],
  [/\bwhile the machine is quiet\b/g, 'when the computer is idle'], [/\bwhen the machine is quiet\b/g, 'when the computer is idle'], [/\ba quiet hour\b/g, 'the computer to be idle'], [/\bThe Vigil will gather\b/g, 'It will be gathered'],
  // People and agents
  [/\bHave the Senior interview you\b/g, 'Have the project lead interview you'], [/\b([A-Z][\w-]*)’s Senior\b/g, '$1’s project lead'], [/\b([A-Z][\w-]*)'s Senior\b/g, "$1's project lead"], [/\bSenior of\b/g, 'Project lead of'], [/\bthe Senior\b/g, 'the project lead'], [/\bThe Senior\b/g, 'The project lead'], [/\ba Senior\b/g, 'a project lead'], [/\bA Senior\b/g, 'A project lead'], [/\bSeniors\b/g, 'project leads'],
  [/\bSend to the Voice\b/g, 'Send to the assistant'], [/\bSent to the Voice\b/g, 'Sent to the assistant'], [/\bthe Voice decides\b/g, 'the assistant decides'],
  // The night shift
  [/\bThe Vigil\b/g, 'Background work'], [/\bthe Vigil\b/g, 'background work'], [/\bThrough the Vigil\b/g, 'Keep working overnight'], [/\bLeft by Background work\b/g, 'Found while you were away'], [/\bKeep it now\b/g, 'Run it now'], [/\bKeeping the Ladder\b/g, 'Watching the projects'], [/\bDo the seals still hold\b/g, 'Do finished steps still pass'],
  [/\bAn office\b/g, 'A job'], [/\boffices\b/g, 'jobs'], [/\boffice\b/g, 'job'],
  // Shell
  [/\bThe invocation: say what you want\b/g, 'Search or run a command'], [/\bThe Scroll: everything that has happened\b/g, 'Activity: everything that has happened'], [/\breading the Scroll live\b/g, 'live updates on'], [/\bon the Scroll\b/g, 'in the activity log'], [/\bthe Scroll\b/g, 'the activity log'], [/\bThe Scroll\b/g, 'Activity'],
  [/\bThe Shewstone · Live Observatory\b/g, 'Live overview'], [/\bDocked Glass\b/g, 'Side panel'], [/\bWiden the glass\b/g, 'Widen panel'], [/\bClose glass\b/g, 'Close panel'], [/\bResize the glass\b/gi, 'Resize panel'],
  [/\bWalk the initiation\b/g, 'Take the tour'], [/\bthe initiation\b/g, 'the tour'], [/\bI know my way\b/g, 'Skip the tour'], [/\bRead the Lexicon\b/g, 'Open Help'], [/\bthe Lexicon\b/g, 'Help'], [/\bThe Lexicon\b/g, 'Help'],
  [/\bthe Ark keeps\b/g, 'the vault keeps'], [/\bthe Ark\b/g, 'the vault'], [/\bThe Ark\b/g, 'The vault'], [/\ba vision, not the hub\b/g, 'demo data, no hub connected'],
  [/\bFull rites\b/g, 'Full motion'], [/\bThe bell\b/g, 'Sounds'], [/\ba bell tolls when something is sealed\b/g, 'a chime plays when something is approved'], [/\bSilence the bell\b/g, 'Turn sounds off'], [/\bLet the bell sound\b/g, 'Turn sounds on'], [/\bQuiet the rites\b/g, 'Reduce motion'], [/\bRestore the full rites\b/g, 'Full motion'],
  [/\bErrands\b/g, 'Tasks'], [/\berrands\b/g, 'tasks'], [/\berrand\b/g, 'task'], [/\brungs\b/g, 'steps'], [/\brung\b/g, 'step'], [/\bRungs\b/g, 'Steps'], [/\bpetitions\b/g, 'decisions'], [/\bpetition\b/g, 'decision'], [/\bPetitions\b/g, 'Decisions'],
  [/\bAppeal to the Salon\b/g, 'Ask the tie-breaker panel'], [/\bVerdict of the Salon\b/g, 'Tie-breaker panel verdict'], [/\bConvene bench\b/g, 'Run advisory panel'], [/\bConvene Forum\b/g, 'Run advisory panel'], [/\bUnison Audit\b/g, 'Multi-agent audit'], [/\bCharter project\b/g, 'Create project'], [/\bCharter it\b/g, 'Create project'],
  [/\bMiracle is awake again\.\b/g, 'Miracle is back online.'], [/\bDoctor remedies\b/g, 'health fixes'],
]

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NAME_RULES: [RegExp, string][] = [
  ...NAMES.map(([a, b]): [RegExp, string] => [new RegExp(`(?<![\\w-])${esc(a)}(s?)(?![\\w-])`, 'g'), b + '$1']),
  ...NAMES.filter(([a]) => /^[A-Z]/.test(a) && !a.includes(' ')).map(([a, b]): [RegExp, string] => [new RegExp(`(?<![\\w-])${esc(a.toLowerCase())}(s?)(?![\\w-])`, 'g'), b.toLowerCase() + '$1']),
  ...CAPITAL_ONLY.map(([a, b]): [RegExp, string] => [new RegExp(`(?<![\\w-])${esc(a)}(s?)(?![\\w-])`, 'g'), b + '$1']),
]

/** For a heading that may be a person's own title: change it only when the whole of it is one of Miracle's names. */
const WHOLE = new Map<string, string>([...NAMES, ...CAPITAL_ONLY].map(([a, b]) => [a.toLowerCase(), b]))
const TITLES = '.page-head h1'
function whole(text: string): string {
  const core = text.trim(), to = LABELS[core.toLowerCase()] ?? WHOLE.get(core.toLowerCase())
  return to === undefined ? text : text.replace(core, to)
}

const seen = new Map<string, string>()
/** The same thing, said with ordinary names. Text with no Miracle word in it comes back as it was. */
export function plainly(text: string): string {
  let out = seen.get(text)
  if (out !== undefined) return out
  const lead = text.match(/^\s*/)![0], tail = text.match(/\s*$/)![0], core = text.slice(lead.length, text.length - tail.length || undefined)
  const label = LABELS[core.toLowerCase()]
  if (label !== undefined) out = lead + (core === core.toUpperCase() && core.length > 1 ? label.toUpperCase() : label) + tail
  else {
    out = text
    for (const [re, to] of PHRASES) out = out.replace(re, to)
    for (const [re, to] of NAME_RULES) out = out.replace(re, to)
    out = out.replace(/\b(a) (A|a)(rtifacts?|ssistant|utonomy|ctivity)\b/g, 'an $2$3').replace(/\b(An|an) (Task|task|Step|step|Decision|decision|Project lead|project lead)\b/g, (_m, a: string, w: string) => (a === 'An' ? 'A ' : 'a ') + w)
  }
  if (seen.size > 6000) seen.clear()
  seen.set(text, out)
  return out
}

// ── On the page ─────────────────────────────────────────────────────────────
/** Never touched: what people and agents wrote, what is typed into, code, drawings, and anything marked `data-own`. */
const OWN = '.md, textarea, input, code, pre, kbd, iframe, [data-own], .term-host, .row > div > b, .rope .row small, .row-tags, .review h3, .rung .t, .flight-bar .t, .icon-card h3, .viewer header b, .sub-fields, .place pre, .hits small'
const ATTRS = ['title', 'aria-label', 'placeholder']

function text(node: Text) {
  const v = node.data
  if (!node.parentElement) return // already taken off the page again, as a terminal does with its rows
  const own = node.parentElement.closest(OWN)
  if (!v.trim() || (own && !own.hasAttribute('data-say'))) return // data-say: a title the hub wrote, not a person
  let p = HERE.find(([sel, from]) => v.trim() === from && node.parentElement!.closest(sel))?.[2] ?? (node.parentElement!.closest(TITLES) ? whole(v) : plainly(v))
  // A name in the middle of a sentence is a proper noun in Miracle's own speech and an ordinary word here.
  if (p !== v && node.parentElement?.classList.contains('term') && /[a-z,;] $/.test(node.parentElement.previousSibling?.textContent ?? '') && !/^[A-Z]{2}/.test(p)) p = p[0].toLowerCase() + p.slice(1)
  if (p !== v) node.data = p
}
function attrs(el: Element) {
  if (el.closest('[data-own]')) return
  for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const p = plainly(v); if (p !== v) el.setAttribute(a, p) } }
}
function sweep(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) { text(root as Text); return }
  if (root.nodeType !== Node.ELEMENT_NODE) return
  const el = root as Element
  attrs(el)
  for (const x of el.querySelectorAll('[title], [aria-label], [placeholder]')) attrs(x)
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) text(n as Text)
}

/** Start saying things plainly, everywhere, from now on. Called once, and only in the plain look. */
export function speakPlainly() {
  sweep(document.body)
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') text(m.target as Text)
      else if (m.type === 'attributes') attrs(m.target as Element)
      else for (const n of m.addedNodes) sweep(n)
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS })
  // The tab's own title is set by the rooms as you move; it is said plainly too.
  const title = () => { const p = plainly(document.title); if (p !== document.title) document.title = p }
  title()
  const el = document.querySelector('title')
  if (el) new MutationObserver(title).observe(el, { childList: true, characterData: true, subtree: true })
}
