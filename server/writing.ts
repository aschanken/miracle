// How Miracle's models write to a person. The owner (2026-12-23): generated text was "too technically verbose, dense and
// can be harder to understand than I'd like"; he asked for simpler language, formatted to be easy to read.
// Every prompt whose answer a person reads takes its rules from here, so the hub has one voice and one place to tune it.
// Written for a mid-size local model: few rules, each one checkable, with an example, since it copies an example best.

/** The words. For any text a person reads, whatever its shape. */
export const PLAIN_WORDS = [
  'How to write (a busy person reads this, often on a phone, and has not seen the work):',
  '- Say the main thing first: what happened or what is true, and what it means for them.',
  '- Use everyday words and short sentences, one idea in each, under about 20 words.',
  '- Say what a thing does, not what it is called in the code. Name a file, function or setting only when the reader has to find it, once, in backticks.',
  '- If a technical term is needed, explain it in a few words. No strings of nouns, no chains of semicolons, no abbreviations left unexplained.',
  '- Keep commands, numbers, names and citations exact. Simple does not mean vague: say which thing, how many, and what is still wrong.',
  '- Not like this: "Canonicalises worktree-relative paths prior to policy evaluation, eliminating false-positive escalations."',
  '- Like this: "Workers no longer stop to ask about files in their own folder. The check was reading one folder as two."',
].join('\n')

/** The shape, for answers in markdown. */
export const PLAIN_LAYOUT = [
  'How to lay it out (markdown):',
  '- Open with one or two sentences that answer or sum up. A short answer needs nothing more: no heading, no list.',
  '- Keep paragraphs to three sentences, with an empty line between them.',
  '- Put three or more things of the same kind in a list, one short line each. Start a line with two or three **bold** words when that helps the eye.',
  '- Use a heading only when there are several parts. Put a command in its own fenced block. Use a table only to compare.',
].join('\n')

/** The shape, for strings inside a JSON answer: each is shown on a line of its own. */
export const PLAIN_LINES = 'Each piece of text in the JSON stands on a line of its own: one plain sentence, two at most, under about 30 words, with no heading or list inside it.'

/** For markdown a person reads. */
export const PLAIN_MARKDOWN = `${PLAIN_WORDS}\n${PLAIN_LAYOUT}`
/** For JSON whose strings a person reads. */
export const PLAIN_JSON = `${PLAIN_WORDS}\n${PLAIN_LINES}`

/** Said to every worker with its brief. One line, with no file names in it: some workers read those as targets. */
export const WORKER_WORDS = 'What you say while you work, your progress reports, your questions and your last message are read by the owner, who is not looking at the code. Use everyday words and short sentences, say what changed for them before how it was done, and put several points in a short list. Code, commits and documents keep their own style.'
