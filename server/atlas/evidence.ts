// What the repository itself says is not there, gathered without a model: code that answers "not built", raises
// NotImplementedError or calls itself a stub, routes that only refuse, source files and exports nothing uses, and the
// "Not done" sections of its living documents. A reading is judged by it, so a false "not built" is worse than a missed
// one: a line counts only when it says so about itself, not when it speaks of somebody else's error, a status table, a
// build step or an abstract method, and not when its file plays the part of another program.
import { sentence } from './clean.ts'
import { followImports } from './imports.ts'
import { isDocsPlace, isTest } from './languages.ts'
import { followNames, type Idle } from './names.ts'
import { followRoutes, type Refusal } from './routes.ts'
import { meaning, near } from './words.ts'

/** One line of code that says something is missing. */
export interface Said {
  path: string
  line: number
  /** its message, else the line itself */
  text: string
  /** the line it stands under: its function, route or case */
  in?: string
  /** every name around it, for telling what it is about */
  about: string
  /** it plainly says "not built"; without this it only answers 501 or raises, which can have other reasons */
  firm?: boolean
  /** it stands at the head of its file and speaks for all of it */
  whole?: boolean
}
/** What a living document lists as missing. It may be old. */
export interface Claim { path: string; line: number; under: string; text: string }
export interface Evidence {
  said: Said[]
  /** source files nothing uses */
  unused: string[]
  claims: Claim[]
  /** folders kept for reference that nothing uses */
  aside: string[]
  /** routes whose every answer is a refusal, and who asks them */
  refusals: Refusal[]
  /** exported functions and classes nothing names, tests aside */
  idle: Idle[]
}
export const NOTHING: Evidence = { said: [], unused: [], claims: [], aside: [], refusals: [], idle: [] }

// ── what only looks like a refusal ───────────────────────────────────────
/** A file that plays the part of another program: what it refuses, that program would refuse. */
const PRETENDS = /(?:^|[/_.-])(?:fakes?|mock(?:s|ed)?|dummy|dummies|fixtures?|stand-?ins?|stub[-_.]?(?:server|api|engine|backend|service|hub|daemon|gateway)s?)(?=[/_.-]|$)/i
/** Tools for whoever works on the project. A 501 in one of them is an answer it imitates. */
const FOR_MAKERS = /^(?:scripts?|tools?|tooling|hack|ci|bench\w*|perf|playground)\/|(?:^|\/)(?:dev|dev-?tools?|dev-?server\w*)[/.]/i
const SAYS_PRETENDS = /\b(?:fake|mock|stub|dummy|stand-?in|pretend|imitation)\b[^.\n]{0,50}\b(?:server|service|engine|backend|api|upstream|daemon|gateway|hub|provider|endpoint|comfyui|ollama|openai|llama\S*)\b|\b(?:imitates|pretends to be|stands in for|plays the part of)\b/i
export function imitates(path: string, text: string): boolean {
  if (PRETENDS.test(path.replace(/([a-z0-9])([A-Z])/g, '$1-$2'))) return true
  return text.slice(0, 1600).split('\n').slice(0, 14).some((l) => /^\s*(?:\/\/|\/\*|\*|#|"""|''')/.test(l) && SAYS_PRETENDS.test(l))
}
const PLAYS = /\b(?:function|const|let|class|def)\s+\w*(?:[Ff]ake|[Mm]ock|[Ss]tand_?[Ii]n)(?![a-z])\w*/
/** A type, an interface, an enum: names of what could be, not of what is. */
const SHAPES = /^(?:export\s+)?(?:declare\s+)?(?:type|interface|(?:const\s+)?enum)\s|^class \w+\([^)]*(?:Enum|TypedDict|Protocol|NamedTuple)|\b(?:Literal|Union)\[/
/** A list of reasons, labels or states: each stands there in case it is needed. */
const NAMES_LIST = /^(?:export\s+)?(?:(?:const|let|var)\s+)?\w*(?:gap|reason|label|kind|status|state|code|message|error|outcome|cause|word|phrase|title|text|copy|hint)(?:s|es)?\w*\s*(?::[^=]+)?=\s*(?:new \w+\(|Object\.freeze\()?\s*[[{(]/i
const DOES = /\b(?:throw|raise|return|fail|error|panic)\b|\(/

// ── lines of code ────────────────────────────────────────────────────────
/** Cheap and wide: what is looked at more closely. */
const LOOK = /\b501\b|not[ _-]?(?:yet[ _-]?)?(?:implemented|built|wired|finished|supported[ _-]yet)|n[’']t (?:been )?(?:implemented|built|wired)|unimplemented|to be implemented|coming soon|\btodo!\(|\b(?:stub|stubbed|placeholder)\b/gi
const ANY = new RegExp(LOOK.source, 'i')
const UNBUILT = String.raw`(?:not (?:yet )?(?:been )?(?:implemented|built|wired(?: up| in)?|finished|supported)(?= yet\b)|not yet (?:been )?(?:implemented|built|wired|finished|supported|available)|unimplemented|to be implemented|coming soon|n[’']t (?:been )?(?:implemented|built|wired(?: up| in)?))`
/** Said for certain, wherever it stands. */
const FIRM = new RegExp(String.raw`\b${UNBUILT}\b|\b(?:are|is|been) (?:not|n[’']t) yet (?:implemented|built)\b`, 'i')
/** Without "yet", only where the sentence ends or says where: "not built here", not "not built from strings". */
const FIRM_END = /\bnot (?:implemented|built|wired (?:up|in))(?=\s*(?:$|[.,;:!?)\]"'`’—–-]|here\b|in this\b|so far\b|on this\b))|^not[_-](?:implemented|built|yet)$/i
/** The comment opens with it: "Not built yet: …", "To be implemented". */
const OPENS = new RegExp(String.raw`^(?:todo:?\s*)?(?:${UNBUILT}|not (?:implemented|built|wired (?:up|in))(?: yet| here)?\s*(?:$|[.:;,!)—–-]))`, 'i')
/** Nothing but the bare words, as an abstract method says them. */
const BARE = /^(?:error:?\s*)?(?:['"‘“]?[\w.()]+['"’”]?\s+)?(?:(?:method|function)\s+)?(?:is\s+)?not implemented(?: yet)?[.!]*$/i
/** "Not built" as in "run the build first". */
const BUILD_STEP = /\b(?:npm|pnpm|yarn|bun|make|cargo|docker|compil\w*|bundl\w*|dist|run (?:the )?build|build (?:it|the|first)|rebuild)\b/i
/** Somebody else's: a check of what came back, a pattern that looks for the words, a definition of the error. */
const ABOUT_OTHERS = /===|!==|[^=!<>]==[^=]|!=[^=]|\bcatch\b|\bexcept\b|\binstanceof\b|\bisinstance\b|\bissubclass\b|\bcase\s+\d|\.(?:test|match|matchAll|includes|indexOf|search|replace|startsWith|exec)\(|\bassert\w*\b|\bexpect\(|\bimport\b|\bclass\b|\benum\b|^\s*(?:export\s+)?(?:type|interface)\b|^\s*\||\breturn NotImplemented\b/
const TEMPLATE = /\babstract class\b|\bclass (?:Base|Abstract|Generic|I[A-Z])\w*|\bclass \w+(?:Base|Interface|Template\w*)\b/
const PATTERN = /\\[bsdwS]|\(\?[:=!]|\|/
const SUBCLASS = /subclass|sub-class|child class|derived|overrid|does(?: not|n[’']t) implement|abstract|must (?:be )?implement|should (?:be )?implement|need(?:s)? to (?:be )?implement|by (?:the )?(?:concrete|platform|backend)/i
const GIVES_501 = /(?:[,(]\s*|status(?:_?code)?\s*[:=(]\s*|sendStatus\(\s*|writeHead\(\s*)501\b(?!\s*[:|'"])/i
const NAMED_501 = /\b(?:StatusNotImplemented|HTTP_501_NOT_IMPLEMENTED|StatusCode::NOT_IMPLEMENTED|HttpStatus\.NOT_IMPLEMENTED)\b/

const STRING = /(['"`])((?:\\.|(?!\1)[^\\\n]){2,400})\1/g
const strings = (l: string): string[] => [...l.matchAll(STRING)].map((m) => m[2].replace(/\\(['"`])/g, '$1'))
const indentOf = (l: string) => /^[ \t]*/.exec(l)![0].replace(/\t/g, '    ').length
/** Where in a line a position stands: in a comment, a string, a page's own words, or the code itself. */
function placeOf(line: string, at: number, markup: boolean): 'comment' | 'string' | 'page' | 'code' {
  if (/^\s*(?:\/\/|\/\*|\*|#(?!\[)|--\s|<!--|"""|''')/.test(line)) return 'comment'
  let quote = ''
  for (let i = 0; i < at; i++) {
    const c = line[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = '' } else if (c === '"' || c === "'" || c === '`') { if (!(c === "'" && /\w/.test(line[i - 1] ?? ''))) quote = c } else if ((c === '/' && line[i + 1] === '/' && line[i - 1] !== ':') || (c === '#' && /\s/.test(line[i - 1] ?? ' ') && /\s/.test(line[i + 1] ?? ''))) return 'comment'
  }
  if (markup && /(?:>|^\s*)[^<>={}();]*$/.test(line.slice(0, at)) && !/[=(;{]\s*$/.test(line.trimEnd())) return 'page'
  return quote ? 'string' : 'code'
}
/** Whether a comment line carries on the sentence of the one above it. */
const goesOn = (lines: string[], i: number): boolean => { const l = lines[i - 1] ?? ''; return /^\s*(?:\/\/|\*|#)\s*\S/.test(l) && !/[.:!?]\s*$/.test(l) }
/** The lines this one stands under, by indentation: its function, its route, its case. */
function above(lines: string[], i: number): string[] {
  const out: string[] = []
  let in_ = indentOf(lines[i])
  for (let k = i - 1; k >= Math.max(0, i - 80) && in_ > 0 && out.length < 4; k--) {
    const l = lines[k]
    if (!l.trim() || /^\s*(?:\/\/|\*|\/\*|#)/.test(l) || /^\s*[)\]}]/.test(l)) continue
    const n = indentOf(l)
    if (n < in_) { out.push(l.trim().slice(0, 200)); in_ = n }
  }
  return out
}
/** `NOT_BUILT.has(id)` names nothing by itself: the list it asks holds the names. */
function listed(text: string, near: string): string {
  const name = /\b([A-Za-z_]\w{2,})\.(?:has|includes)\(/.exec(near)?.[1] ?? /\bin ([A-Z][A-Z_]{2,})\b/.exec(near)?.[1]
  const at = name ? new RegExp(`(?:const|let|var)?\\s*\\b${name}\\b[^=\\n]{0,80}=[^=]`).exec(text) : null
  return at ? strings(text.slice(at.index, at.index + 700).split(/\n\s*\n|[\])}]\)?;?\n/)[0]).join(' ') : ''
}
const apart = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').trim()

/** The lines of one file that say something in it is missing. */
export function saidIn(path: string, language: string, text: string): Said[] {
  if (text.length > 900_000 || !ANY.test(text) || imitates(path, text)) return []
  const lines = text.split('\n')
  const starts: number[] = []
  let n = 0
  for (const l of lines) { starts.push(n); n += l.length + 1 }
  const markup = /^(TypeScript|JavaScript|Vue|Svelte|Astro|HTML)$/.test(language) && !/\.(ts|mts|cts|mjs|cjs)$/.test(path)
  // A table of every status there is.
  const table = /\b500\b/.test(text) && /\b502\b/.test(text) && /\b505\b/.test(text)
  const forMakers = FOR_MAKERS.test(path)
  const out: Said[] = []
  const done = new Set<number>()
  let i = 0
  LOOK.lastIndex = 0
  for (const m of text.matchAll(LOOK)) {
    while (i + 1 < starts.length && starts[i + 1] <= m.index) i++
    if (done.has(i) || out.length >= 12) continue
    const line = lines[i]
    if (line.length > 600 || (table && /501/.test(m[0]))) continue
    const found = judge(m[0], line, m.index - starts[i], i)
    if (!found) continue
    done.add(i)
    const under = above(lines, i)
    if (under.some((u) => SHAPES.test(u) || PLAYS.test(u)) || SHAPES.test(line.trim()) || (forMakers && /\b501\b/.test([lines[i - 1] ?? '', line, lines[i + 1] ?? ''].join('\n')))) continue
    // `not_built: 'Not built yet'`, or the same words where a page shows whatever state it was told.
    const bare = !meaning(found.text).size
    if (!DOES.test(line) && !/^\s*(?:\/\/|\/?\*|#|<)/.test(line) && ((bare && !meaning(line).size) || under.slice(0, 2).some((u) => NAMES_LIST.test(u)))) continue
    if (/\bcase\s+['"`]|\?\?|['"`]\s*:\s*['"`]/.test(line) && bare) continue
    // Nor is a line of instructions one: a prompt, a help text, a list in words.
    if ((found.page && bare) || /^[-*] \S.*<\w+>|^[-*] .{90}/.test(found.text)) found.firm = false
    const near = [line, lines[i - 1] ?? '', ...under].join('\n')
    const said = sentence(found.text.replace(/\$\{[^}]*\}|%[sd]|\{\w*\}/g, '…'), 180)
    // The words of a helper (`${what} is not built yet`) name nothing: the places that call it do.
    const names = listed(text, near)
    if (!said || (/^[…\s:]*(?:is |are )?not\b/i.test(said) && /\$\{|%s|\{\w*\}/.test(found.text) && !names && !under.some((u) => /['"`]/.test(u)))) continue
    const about = `${apart([line, ...under].join(' ').slice(0, 700))} ${apart(names).slice(0, 600)}`.trim()
    const same = BARE.test(said) ? undefined : out.find((o) => o.text === said)
    if (same) { if (same.about.length < 900) same.about = `${same.about} ${about}`; continue }
    out.push({ path, line: i + 1, text: said, ...(under[0] ? { in: sentence(under[0], 90) } : {}), about: sentence(about, 1300), ...(found.firm ? { firm: true } : {}), ...(found.whole ? { whole: true } : {}) })
  }
  // A class whose methods only say so is there to be filled in by others.
  const bare = out.filter((o) => BARE.test(o.text))
  if (!bare.length || !(TEMPLATE.test(text) || (bare.length >= 3 && !/\bclass \w+[^{\n]*\b(?:extends|implements)\b/.test(text)))) return out
  return out.filter((o) => !bare.includes(o))

  function judge(hit: string, line: string, at: number, i: number): { text: string; firm: boolean; whole?: boolean; page?: boolean } | undefined {
    const place = placeOf(line, at, markup)
    const around = line.slice(Math.max(0, at - 12), at + hit.length + 12)
    if (/501/.test(hit) || NAMED_501.test(line)) {
      if (place !== 'code' || ABOUT_OTHERS.test(line.slice(0, at)) || /=\s*\/.*\\[bws(]/.test(line) || !(GIVES_501.test(line) || (NAMED_501.test(line) && /\b(?:return|raise|throw|status|write\w*)\b|\(/i.test(line)))) return undefined
      const by = [line, lines[i - 1] ?? '', lines[i - 2] ?? '', lines[i + 1] ?? '', lines[i - 3] ?? ''].flatMap(strings).filter((s) => /[a-z]{2,}[\s_-]+[a-z]{2,}/i.test(s) && !/^application\//.test(s))
      const firm = by.filter((s) => FIRM.test(s) || FIRM_END.test(s))
      // `refuse(501, 'not built', 'Unloading is not built yet')`: the message says more than the error's name.
      const words = firm.length && !meaning(firm[0]).size ? firm.find((s) => s.length > firm[0].length + 8) ?? firm[0] : firm[0] ?? by[0]
      if (words && BUILD_STEP.test(words)) return undefined
      return { text: words ?? line.trim(), firm: !words || FIRM.test(words) || FIRM_END.test(words) }
    }
    if (/^todo!\($/i.test(hit) || /^unimplemented$/i.test(hit) && line[at + hit.length] === '!') return place === 'code' && language === 'Rust' ? { text: line.trim(), firm: true } : undefined
    // `501: 'Not Implemented'` gives the status its name.
    if (PATTERN.test(around) || (place !== 'comment' && ABOUT_OTHERS.test(line)) || /\b501['"]?\s*[:=]\s*['"`]not implemented/i.test(line)) return undefined
    if (/^(?:stub|stubbed|placeholder)$/i.test(hit)) {
      const c = place === 'comment' ? line.replace(/^\s*(?:\/\/+|\/\*+|\*+|#+|--|<!--|"""|''')\s*|\s*(?:\*\/|-->|"""|''')\s*$/g, '').trim() : ''
      // Only a comment that opens by calling its own code a stub: "Stub: …", "Placeholder until …".
      if (goesOn(lines, i) || !/^(?:(?:a |an |just a |only a |still a |temporary |todo:? )?(?:stub|stubbed out)\b\s*(?:[.:]|$|for now|until|implementation|that returns)|(?:just a |only a |still a |temporary |todo:? )?placeholder\b\s*(?:for now|until|implementation|that returns))/i.test(c)) return undefined
      return { text: c, firm: true, ...(i < 6 && !lines.slice(0, i).some((l) => /^\s*(?:export|function|def|class|const|import|from)\b/.test(l)) ? { whole: true } : {}) }
    }
    if (/NotImplemented/.test(line) && language === 'Python') {
      if (place !== 'code' || !/\braise\s+NotImplementedError\b/.test(line)) return undefined
      const words = strings([line, lines[i + 1] ?? '', lines[i + 2] ?? ''].join('\n').split(/\n\s*(?:def|class|return|@)/)[0]).filter((s) => /\s/.test(s)).join(' ')
      // A bare one, or one that speaks to subclasses, marks a method for others to fill in.
      if (!words || SUBCLASS.test(words)) { const inClass = above(lines, i).some((u) => /^class\b/.test(u)); return words || inClass || indentOf(line) > 4 ? undefined : { text: line.trim(), firm: true } }
      return FIRM.test(words) || FIRM_END.test(words) ? { text: words, firm: true } : undefined
    }
    if (place === 'code') {
      // `throw notBuilt('Parameter edits')`: the name says it, the string says what.
      const call = new RegExp(String.raw`\b\w*?${hit.replace(/[^\w]/g, '.')}\w*\s*\(\s*(['"\x60])([^'"\x60\n]{3,160})\1`, 'i').exec(line)
      if (!call || /\b(?:function|def|const|let|var|fn|func)\b/.test(line.slice(0, at)) || !/^not/i.test(hit)) return undefined
      return { text: /not (?:yet )?\w+/i.test(call[2]) ? call[2] : `${call[2]}: not built`, firm: true }
    }
    const words = place === 'string' ? strings(line).find((s) => s.toLowerCase().includes(hit.toLowerCase())) ?? line.slice(at) : place === 'page' ? line.replace(/<[^>]*>/g, ' ').trim() : line.replace(/^\s*(?:\/\/+|\/\*+|\*+|#+|--|<!--|"""|''')\s*|\s*(?:\*\/|-->|"""|''')\s*$/g, '').trim()
    if (BUILD_STEP.test(words) || SUBCLASS.test(words) || PATTERN.test(words)) return undefined
    // The words in quotes inside a sentence are spoken of, not said.
    if (/["“”'‘`]/.test(words[words.toLowerCase().indexOf(hit.toLowerCase()) - 1] ?? '')) return undefined
    if (/^not[_-]/i.test(words) && !/\s/.test(words)) {
      // An error's code beside its message: `fail(501, 'not_built', 'The Claude lane …')`.
      const said = strings(line).find((s) => s !== words && /\s/.test(s))
      return /\b(?:throw|raise|return|error|fail|new)\b|\(/i.test(line.slice(0, at)) && said ? { text: `${said}`, firm: true } : undefined
    }
    if (place === 'comment') {
      // A comment speaks of its own code only when it does not tell of a condition or of someone else's.
      const before = words.slice(0, Math.max(0, words.toLowerCase().indexOf(hit.toLowerCase())))
      if (/\b(?:if|when|unless|whether|where|while|in case|which|who|that|old(?:er)?|browsers?|servers?|safari|firefox|chrome|node|deno|bun|upstream|spec|because|since|until|so|may|might|error|throws?|raises?|returns?|answers?)\b/i.test(before)) return undefined
      if (!FIRM.test(words) && !FIRM_END.test(words)) return undefined
      if (/^@|\be\.g\.|\bfuture\b|\bwould\b|\bcould\b|[’']s own\b/i.test(words)) return undefined
      // Only one that opens with it is taken at its word; another is shown to the reader and decides nothing.
      const firm = OPENS.test(words) && !goesOn(lines, i)
      return { text: words, firm, ...(firm && i < 4 && lines.length < 60 ? { whole: true } : {}) }
    }
    // "Unimplemented type: …" is the last branch of a switch over what is there.
    if (/^unimplemented$/i.test(hit) && (/unimplemented\s+\w/i.test(words) || !/\b(?:throw|raise|panic|Err|errors?|fail|501)\b/.test(line))) return undefined
    if (!FIRM.test(words) && !FIRM_END.test(words)) return undefined
    return { text: words, firm: true, ...(place === 'page' ? { page: true } : {}) }
  }
}

// ── documents ────────────────────────────────────────────────────────────
/** Documents that say how things are now: a status page, a README, a handover at the top. Dated reports are not. */
export const isLiving = (path: string): boolean =>
  /(^|[/_. -])(readme|status|state|progress|hand-?over|hand-?off|known[-_ ]?issues|known[-_ ]?gaps|gaps|limitations|overview|current)\.(md|mdx|rst|txt)$/i.test(path) && path.split('/').length <= 4 && !/(^|\/)(tests?|bench\w*|scripts?|hand-?offs?|reports?|reviews?|briefs?|plans?|archived?|history|sessions?|examples?|templates?|node_modules|\.[^/]+)\//i.test(path) && !/\d{4}-?\d{2}-?\d{2}/.test(path)
const MISSING_HEAD = /^(?:(?:what(?:[’']s| is) )?(?:still )?(?:not (?:yet )?(?:done|built|implemented|wired|finished|supported|there|working)(?: yet)?|missing|left to do)|mock(?:ed|s)?(?: data)?|stubs?|stubbed|faked?|known gaps|gaps|left to do|still to do|to[- ]?do|remaining(?: work)?|unfinished|incomplete|not (?:done|built|implemented|verified)\b.*)(?:\s*[:(,&/–—-].*|\s+(?:and|or|yet|in|for|on)\b.*)?$/i
export function claimsIn(path: string, body: string): Claim[] {
  const out: (Claim & { part: number })[] = []
  let under = '', deep = 0, fenced = false, part = 0
  const lines = body.split(/\r?\n/)
  /** the day each section names, and the lines that say something was finished */
  const days: string[] = [''], done: { part: number; text: string }[] = []
  for (let i = 0; i < lines.length && i < 6000; i++) {
    const l = lines[i].slice(0, 600)
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; continue }
    if (fenced) continue
    const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(l) ?? /^()\*\*([^*]{3,60}?)[:.]?\*\*:?\s*$/.exec(l)
    if (h) {
      const level = h[1].length || 7
      const title = h[2].replace(/[*_`]/g, '').replace(/^[\d.)\s]+(?!-?\d)/, '').trim()
      part++
      days.push(/\b(20\d\d-\d\d-\d\d)\b/.exec(h[2])?.[1] ?? '')
      if (FINISHED.test(title) && !UNDONE.test(title)) done.push({ part, text: title })
      if (MISSING_HEAD.test(title)) { under = sentence(title, 60); deep = level } else if (level <= deep) under = ''
      continue
    }
    if (!under) { if (FINISHED.test(l)) done.push(...l.split(/(?<=[.;])\s+/).filter((x) => FINISHED.test(x) && !UNDONE.test(x)).map((x) => ({ part, text: x }))); continue }
    if (out.length >= 40) continue
    const item = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(?!\[[xX]\])(?:\[ \]\s+)?(.+)$/.exec(l)?.[1] ?? (/^\S/.test(l) && !lines[i - 1]?.trim() && !/^[|>!<]/.test(l) ? l : /^\|\s*([^|]{4,}?)\s*\|(?!\s*:?-)/.exec(l)?.[1] ?? '')
    if (!item || /^~~|^(?:none|nothing)\b|✅|\(done\)|:$/i.test(item)) continue
    const text = sentence(item.replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]{1,3}/g, ''), 200)
    if (/[A-Za-z]{3}/.test(text)) out.push({ path, line: i + 1, under, text, part })
  }
  // What a later section says was finished is not missing any more. Later by its day where both name one, else by its place.
  const later = (a: number, b: number) => (days[a] && days[b] && days[a] !== days[b] ? days[a] > days[b] : a > b)
  return out.filter((c) => !done.some((d) => later(d.part, c.part) && sameThing(c.text, d.text))).slice(0, 12).map(({ part: _p, ...c }) => c)
}
const FINISHED = /\b(?:built|merged|shipped|landed|released|deployed|enabled|finished|done|completed?|implemented|wired(?: up| in)?|added|turned on|switched on|went live|is live|in place|(?:is|are|now) (?:on|there))\b|✅/i
const UNDONE = /\b(?:not|never|no|without|until|before|once|when|if|should|will|would|could|to be|must|todo|next|later|plan(?:s|ned)?|half|partly|still|cannot|yet)\b|n[’']t\b/i
/** Whether a line that says something was finished speaks of what a claim says is missing: the claim's subject stands in it. */
function sameThing(claim: string, done: string): boolean {
  const lead = /^(.{3,80}?)(?::\s|\s[–—-]\s|\s\(|,\s|;\s|\.\s|\s(?:is|are|has|have|does|do|cannot|can|was|were)\b)/.exec(claim)?.[1] ?? claim
  let want = meaning(lead)
  if (!want.size) want = meaning(claim)
  if (!want.size) return false
  const n = near(want, meaning(done))
  return n === want.size || (want.size >= 4 && n / want.size >= 0.7)
}

// ── folders kept for reference ───────────────────────────────────────────
const ASIDE = /^(references?|refs?|archived?|archives|attic|old|_old|backups?|vendored|third[-_]?party|externals?|upstream|examples?|samples?|demos?)$/i
/** One folder down only the plain cases, and never inside the product: `app/archive` and `src/external` are features. */
const ASIDE_BELOW = /^(references?|attic|vendored|third[-_]?party|examples?|samples?)$/i
const PRODUCT = /^(src|source|app|apps|lib|libs|server|web|client|api|pkg|internal|cmd|core|backend|frontend|pages|views|components)$/i
/** The topmost folders with such a name. Whether something uses them is found out by following imports. */
export function asideFolders(paths: Iterable<string>): string[] {
  const out = new Set<string>()
  for (const p of paths) {
    const segs = p.split('/').slice(0, -1)
    if (segs.length && ASIDE.test(segs[0])) out.add(segs[0])
    else if (segs.length > 1 && ASIDE_BELOW.test(segs[1]) && !PRODUCT.test(segs[0])) out.add(segs.slice(0, 2).join('/'))
  }
  return [...out].sort()
}

// ── all of it, in the one pass that measures ─────────────────────────────
export interface Witness {
  code(path: string, language: string, body: Buffer): void
  paper(path: string, text: string): void
  settings(path: string, text: string, body: Buffer): void
  done(sources: { path: string; lines: number }[], stack: string[]): Evidence
}
export function createWitness(): Witness {
  const imports = followImports(), names = followNames((path) => asideFolders([path]).length > 0), routes = followRoutes()
  const said: Said[] = [], claims: Claim[] = []
  return {
    code(path, language, body) {
      if (language === 'CSS') return
      const text = body.toString('utf8')
      imports.code(path, language, text)
      names.code(path, language, text, body)
      if (isTest(path) || isDocsPlace(path)) return
      const hint = ANY.test(text)
      routes.code(path, language, text, hint, () => imitates(path, text) || FOR_MAKERS.test(path))
      if (hint && said.length < 600 && !/(^|\/)migrations?\//i.test(path)) said.push(...saidIn(path, language, text))
    },
    paper(path, text) { imports.names(path, text); if (claims.length < 80 && isLiving(path)) claims.push(...claimsIn(path, text)) },
    settings(path, text, body) { imports.names(path, text); names.settings(body) },
    done(sources, stack) {
      const named = asideFolders(sources.map((s) => s.path))
      const { unused, used, told } = imports.done(stack, named)
      const aside = named.filter((a) => !used.has(a))
      const off = (p: string) => aside.some((a) => p.startsWith(`${a}/`))
      // A repository that is mostly examples is a repository of examples.
      const mass = (f: (p: string) => boolean) => sources.filter((s) => !isTest(s.path) && !isDocsPlace(s.path) && f(s.path)).reduce((n, s) => n + s.lines, 0)
      const kept = aside.length && mass(off) > mass(() => true) * 0.6 ? [] : aside
      // Written out and read back: a name cut out of a text would keep all of that text in memory with it.
      return JSON.parse(JSON.stringify({
        said: said.filter((s) => !off(s.path)).slice(0, 400), unused: unused.slice(0, 200), claims: claims.slice(0, 60), aside: kept,
        refusals: routes.done().filter((r) => !off(r.file)), idle: names.done(told, off).filter((x) => !off(x.path)),
      } satisfies Evidence))
    },
  }
}
