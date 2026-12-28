// What the code says over what the model said of it. A reading is believed only as far as the repository bears it out:
// a feature is `built` unless something in the code says otherwise, whatever the model thinks of it; one whose own code
// says "not built", or whose page asks a route that only refuses, is partly there; one that nothing calls is unsure. A
// promise the map already holds is not open, and a question no open matter stands behind is not asked. A wrong mark
// costs its owner a look, a missing one nothing, so in doubt these functions say nothing. All are pure.
import type { FeatureState, MapFeature } from '../../shared/types.ts'
import { inArea } from './areas.ts'
import { sentence } from './clean.ts'
import type { Evidence, Said } from './evidence.ts'
import { languageOf, isTest, MARKUP } from './languages.ts'
import { wordsOf } from './mapfile.ts'
import type { Matter } from './matters.ts'
import { both, contrary, doing, meaning, near, spread, subject } from './words.ts'

// ── whole sentences ──────────────────────────────────────────────────────
const DANGLES = /(?:[,;:(–—-]|\b(?:which|and|or|the|a|an|of|to|with|for|in|on|by|from|that|as|at|is|are|its|their|into|via|when|while|but|where|so|than|be|it))$/i
const LETTER = /\p{L}/gu, LATIN = /\p{Script=Latin}/gu
/** Letters and marks no Latin or Greek text holds: what a model lets slip in when it is cut off. */
const STRAY = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\u3000-\u303F\uFF01-\uFF5E]+/u
const SHORT_FORMS = /\b(?:e\.g|i\.e|vs|etc|cf|approx|incl|no|v\d*)\.$/i
/** The text up to the end of its last full sentence, or '' when none of any length ends in it. */
function toLastSentence(s: string): string {
  let end = 0
  for (const m of s.matchAll(/[.!?…][”"'’)\]]*(?=\s|$)/g)) if (!SHORT_FORMS.test(s.slice(0, m.index! + 1))) end = m.index! + m[0].length
  return end > 12 ? s.slice(0, end) : ''
}
/**
 * What a model wrote, fit to be shown: characters of another script dropped, and a text that was cut off (`limit` is
 * the length its schema stopped it at) ended at its last full sentence. At most `max` characters, secrets hidden.
 */
export function plainly(raw: unknown, max: number, limit = 0): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  let cut = limit > 0 && s.length >= limit - 3
  const letters = s.match(LETTER)?.length ?? 0
  if (STRAY.test(s) && (s.match(LATIN)?.length ?? 0) > letters * 0.7) {
    const at = s.search(STRAY)
    if (at >= s.length - 14 && at > 0) { s = s.slice(0, at).replace(/\S*$/, '').trim(); cut = true } else s = s.replace(new RegExp(STRAY.source, 'gu'), ' ').replace(/\s+([.,;:!?)])/g, '$1').replace(/\s+/g, ' ').trim()
  }
  // "Sign in" is a whole name; only something as long as a sentence can have lost its end.
  if (cut || (s.length > 40 && DANGLES.test(s))) {
    const whole = toLastSentence(s)
    if (whole) s = whole
    else {
      // Not one full sentence: the last clause that stands by itself.
      const clause = Math.max(s.lastIndexOf('; '), s.lastIndexOf(', '), s.lastIndexOf(' ('))
      if (clause > s.length * 0.4) s = s.slice(0, clause)
      else if (cut) s = s.replace(/\s+\S*$/, '')
      while (DANGLES.test(s) && /\s/.test(s)) s = s.replace(/\s*(?:[,;:(–—-]|\S+)$/, '')
    }
  }
  s = s.replace(/[\s,;:(–—-]+$/, '')
  if (s.length > max) { const whole = toLastSentence(s.slice(0, max)); if (whole.length > max * 0.4) s = whole }
  return sentence(s, max)
}
/** A claim no reading can make: that it was tried, and held. */
const TRIED = /\b(?:verified (?:against|on|in|with|by) (?:live|real|production|actual)|battle[- ]tested|production[- ]ready|(?:fully|thoroughly|well) tested|proven (?:in|on)|works (?:well|perfectly|reliably|flawlessly)|(?:fully|perfectly) (?:working|functional))\b/i
/** A summary without the sentences that say something was tried. */
export function withoutTried(s: string): string {
  if (!TRIED.test(s)) return s
  const kept = s.split(/(?<=[.!?])\s+/).filter((x) => !TRIED.test(x)).join(' ')
  return kept.length > 20 ? kept : s
}

// ── the code overrules the model ─────────────────────────────────────────
/** Words that only say when it will be there. */
const SOMETIME = wordsOf('plan planned phase version release milestone stage step moment time now later soon next still part first here but however')
/** Whether a line that says "not built" speaks of this feature, and not of another in the same file. */
export function speaksOf(s: Said, f: { name: string; what: string }, less: Set<string>): boolean {
  let name = meaning(f.name, less)
  if (!name.size) name = meaning(f.name)
  if (!name.size) return false
  const around = meaning(`${s.text} ${s.about}`), shared = both(name, around)
  // `… is not built in this phase` in `engine/actions.ts` names no one thing: it speaks of what that file is for.
  if (!meaning(s.text, SOMETIME).size) { const place = subject(s.path.replace(/\.[^./]+$/, '').split('/').slice(-2).join(' ')), whole = subject(f.name), n = near(whole, place); if (whole.size && n === whole.size && n >= Math.min(2, place.size)) return true }
  if (shared / name.size < 0.6) return false
  // What the line itself names has to be this feature, not a corner of it.
  const its = meaning(s.text, less)
  if (its.size) return both(its, meaning(`${f.name} ${f.what}`)) / its.size >= 0.5
  return shared >= 2 || (name.size === 1 && both(name, meaning(s.in ?? '')) === 1)
}
const NAMED = /^.*\//
const base = (p: string) => p.replace(NAMED, '')
/** Said of a feature whose code the model never saw: a gap in the reading, not in the code. */
export const NOT_SHOWN = 'The reading did not get to see the code for this.'
/** What stands before the model's own reason when its doubt was not borne out. */
export const DOUBTED = 'The reading was not sure that all of it is there:'
/** Whether something in the code stands behind the state. A feature called built needs none. */
export const hasWitness = (f: { state: FeatureState; why?: string }): boolean => f.state !== 'built' && !!f.why && f.why !== NOT_SHOWN

interface Told { name: string; what: string; state: FeatureState; files: string[]; why?: string }
/** A route this feature needs, that only refuses. */
function refused(f: Told, e: Evidence, less: Set<string>): string | undefined {
  let name = subject(f.name, less)
  if (!name.size) name = subject(f.name)
  const does = doing(f.name, f.what), all = doing(`${f.name} ${f.what}`)
  for (const r of e.refusals) {
    const caller = r.callers.find((c) => f.files.includes(c.path))
    if (!caller && !f.files.includes(r.file)) continue
    // To see a thing is another feature than to change it, and the route for that may well answer.
    if (r.method !== 'GET' && r.method !== '' && (does.size === 1 && does.has('look') || (r.read && ![...all].some((k) => k !== 'look')))) continue
    if (r.method === 'DELETE' && !all.has('remove')) continue
    const last = r.path.split('/').filter((s) => /^[\w.-]+$/.test(s)).pop() ?? ''
    let its = subject(last), of = name
    if (!its.size) { its = wordsOf(spread(last)); of = wordsOf(spread(f.name)) }
    if (!its.size || near(its, of) / its.size < 0.5) continue
    const around = new Set([...subject(`${r.path} ${r.text} ${caller?.in ?? ''} ${caller ? base(caller.path).replace(/\..*$/, '') : ''}`), ...its])
    if (near(of, around) / of.size < 0.5) continue
    const says = r.text ? `: “${r.text}”` : '.'
    const route = `${r.method ? `${r.method} ` : ''}${r.path}`, there = `${base(r.file)}, line ${r.line},`
    return sentence(caller ? `${base(caller.path)} sends ${route}, and ${there} always refuses it${says}` : `${there} always refuses ${route}${says}`, 240)
  }
  return undefined
}
/** The function this feature is about, when nothing calls it. */
function uncalled(f: Told, e: Evidence, less: Set<string>): string | undefined {
  const mine = e.idle.filter((x) => f.files.includes(x.path))
  if (!mine.length) return undefined
  const say = (list: typeof mine) => sentence(`Nothing${list.every((x) => x.tested) ? ' outside its tests' : ''} calls ${list.slice(0, 3).map((x) => `\`${x.name}\``).join(' or ')}.`, 240)
  // Nothing at all that its files offer is used.
  if (f.files.every((p) => e.unused.includes(p) || mine.some((x) => x.path === p && !x.beside.length))) return say(mine)
  let name = subject(f.name, less)
  if (!name.size) name = subject(f.name)
  const fit = (n: string): number => { const w = subject(n), k = near(w, name); return k && k / w.size >= 0.5 && k / name.size >= 0.5 ? k / (w.size + name.size - k) : 0 }
  const names = (n: string) => new RegExp(`(^|[^\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(f.why ?? '')
  // About this one, and not as much about another in the same file that is in use.
  // One small function left over beside many in use is not what a feature stands on, though the model named it. When
  // all it names are left over, and there are several, it is.
  const mostly = (x: (typeof mine)[number]) => mine.filter((y) => y.path === x.path).length * 3 >= x.beside.length && f.files.every((p) => p === x.path || mine.some((y) => y.path === p))
  const about = mine.map((x) => ({ x, fit: fit(x.name), best: Math.max(0, ...x.beside.map(fit)), said: names(x.name) && !x.beside.some(names), several: mine.filter((y) => y.path === x.path && names(y.name)).length > 1 }))
    .filter((a) => a.fit > a.best || (a.said && (a.several || (a.best === 0 && mostly(a.x))) && near(subject(a.x.name), name) > 0)).sort((a, b) => b.fit - a.fit)[0]
  return about ? say(about.several && about.said ? mine.filter((y) => y.path === about.x.path && names(y.name)) : [about.x]) : undefined
}
/**
 * The state the code bears out for a feature, with what decides it. `shown` are the files the model saw something of;
 * absent, it saw them all. Without a witness a feature is built, or unsure when the model never saw its code.
 */
export function overrule(f: Told, e: Evidence, less: Set<string>, shown?: string[]): { state: FeatureState; why?: string } {
  if (f.files.length && f.files.every((p) => e.unused.includes(p))) return { state: 'unsure', why: `No other file uses ${f.files.map(base).slice(0, 3).join(', ')}, so this may not be in use.` }
  // What the model itself doubts, a remark in passing may confirm; what it calls built, only a plain word changes.
  const doubted = f.state === 'partly' || f.state === 'planned'
  const speaks = (s: Said) => f.files.includes(s.path) && (s.whole ? f.files.length === 1 : speaksOf(s, f, less))
  const said = e.said.find((s) => s.firm && speaks(s)) ?? (doubted ? e.said.find(speaks) : undefined)
  const partly: FeatureState = doubted ? f.state : 'partly'
  if (said) return { state: partly, why: sentence(`${base(said.path)}, line ${said.line}, says: “${said.text}”`, 200) }
  const route = refused(f, e, less)
  if (route) return { state: partly, why: route }
  const idle = uncalled(f, e, less)
  if (idle) return { state: doubted ? f.state : 'unsure', why: idle }
  if (f.state === 'built') return { state: 'built', ...(f.why ? { why: f.why } : {}) }
  if (!f.files.some((p) => !shown || shown.includes(p))) return { state: 'unsure', why: NOT_SHOWN }
  // Nothing bears the doubt out, so it is no state. It is still worth a look by whoever goes through the map.
  return { state: 'built', ...(f.why ? { why: sentence(`${DOUBTED} ${f.why}`, 240) } : {}) }
}

// ── helpers are not features ─────────────────────────────────────────────
const PLUMBING = '(?:loading|parsing|assembl(?:y|ing)|conversion|converting|formatting|normali[sz](?:ation|ing)|coercion|seriali[sz]ation|deseriali[sz]ation|escaping|sanitisation|sanitization|wrapping|merging|decoding|encoding|lookup|resolution|validation|handling|reading|building)'
const HELPER = new RegExp([
  // "Safe artifact text loading", "Full snapshot assembly": how a piece of code does its work.
  `^(?:safe|atomic|full|partial|internal|generic|typed|robust|defensive|low-level)\\s.*\\b${PLUMBING}$`,
  // "Path normalization", "JSON parsing helpers", "Shared constants".
  `^(?:(?:json|yaml|string|text|path|date|time|type|error|env|environment|argument|args|id|uuid|hash|number|buffer|class ?name|object|array|url|shared|common|internal|general|misc)\\s+)+(?:and\\s+\\w+\\s+)?${PLUMBING}$`,
  '\\b(?:helpers?|utilit(?:y|ies)|utils|boilerplate|typings|type definitions|type declarations|shared types|shared constants|constants|shims?|polyfills?|re-?exports)$',
].join('|'), 'i')
/** A piece of plumbing told as if a person could do something with it, or the targets of a short Makefile. */
export function isHelper(f: { name: string; files: string[] }, lines: (path: string) => number, less: Set<string>): boolean {
  if (f.files.length && f.files.every((p) => /^(?:Make|Just)$/.test(languageOf(p) ?? '') && lines(p) < 60)) return true
  // What a whole project is about may sound like a helper anywhere else: "Date parsing" in a date library.
  return HELPER.test(f.name.trim()) && !both(wordsOf(spread(f.name)), less)
}

// ── what a plan still leaves open ────────────────────────────────────────
/** Work on something that is there: that it is there does not make it done. */
const ON_WHAT_IS = /^(?:re-?|remove|delete|drop|retire|replace|stop|rename|migrate|move|rewrite|fix|improve|speed|test|document|measure|check|verify|decide|review|extend|polish|refactor|split|merge|clean|update|upgrade|change|tune|finish|complete|harden|secure|redesign)\b/i
const DOING_IT = new Set([...wordsOf('add build implement create make write wire ship support show introduce provide offer expose allow let bring give put design define develop include enable display render handle new first full proper simple basic')])
/** The place a thing has in a program: "the Vigil room" is Vigil. */
const PLACE = new Set([...wordsOf('room page view screen panel tab dialog component module file service section office area part folder route endpoint')])
const BUILDS = /^(?:build|create|make|implement|write|ship|introduce|develop)\b/i
/** What there is besides features: the parts, the source files with their size, and the lines that say something is missing. */
export interface There { parts?: string[]; files?: { path: string; lines: number }[]; evidence?: Evidence; /** other projects and checkouts on this hub */ others?: string[] }
/** Lines from which a file is more than a beginning. */
const SUBSTANCE = 40
/** Whether something the map calls built, a part, or a file of some size plainly is what this promise asks for. */
export function covered(item: string, features: MapFeature[], less: Set<string>, there: There = {}): boolean {
  if (ON_WHAT_IS.test(item.trim())) return false
  const wanted = (s: string) => new Set([...meaning(s, less)].filter((w) => !DOING_IT.has(w)))
  const want = wanted(item)
  if (!want.size) return false
  if (features.some((f) => {
    if (f.state !== 'built' && f.state !== 'works') return false
    const name = meaning(f.name, less)
    const n = both(want, name)
    if (!n || (n < 2 && !(want.size === 1 && name.size === 1))) return false
    return n / Math.min(want.size, name.size) >= 0.6 && n / want.size >= 0.6
  })) return true
  // "Build the Vigil room with five cards" asks for the room; "Add filters to the Vigil room" asks for the filters.
  const thing = BUILDS.test(item.trim()) ? item.split(/\s+(?:with|for|that|which|so|from|on|in|to|as|where|using|via|under)\s+|[,;:(]|\s[–—-]\s/)[0] : item
  const its = new Set([...wanted(thing)].filter((w) => !PLACE.has(w)))
  if (!its.size) return false
  const holds = (name: string) => { const w = new Set([...meaning(name, less)].filter((x) => !PLACE.has(x))); return w.size > 0 && both(its, w) === its.size && its.size / w.size >= 0.5 }
  if (there.parts?.some(holds)) return true
  const e = there.evidence
  const unfinished = (path: string) => !!e && (e.unused.includes(path) || e.said.some((s) => s.firm && s.path === path && (s.whole || both(its, meaning(`${s.text} ${s.about}`)) === its.size)))
  const size = new Map<string, number>()
  for (const f of there.files ?? []) {
    if (isTest(f.path) || MARKUP.has(languageOf(f.path) ?? '')) continue
    const segs = f.path.replace(/\.[^./]+$/, '').split('/')
    if (holds(segs[segs.length - 1]) && f.lines >= SUBSTANCE && !unfinished(f.path)) return true
    // A folder called so, by what lies in it.
    const at = segs.slice(0, -1).findIndex(holds)
    if (at >= 0 && !unfinished(f.path)) { const dir = segs.slice(0, at + 1).join('/'), n = (size.get(dir) ?? 0) + f.lines; if (n >= SUBSTANCE) return true; size.set(dir, n) }
  }
  return false
}
/** Whether the work is to be done in another project: "Teach Talent to …", "Talent: …", "… in the Talent repo". */
export function belongsElsewhere(item: string, others: string[], less: Set<string>, there: There = {}): boolean {
  return others.some((name) => {
    // A name that also stands for something in here, or is a plain word, tells nothing.
    if (name.length < 4 || less.has([...wordsOf(name)][0] ?? '') || there.parts?.some((p) => wordsOf(p).has([...wordsOf(name)][0] ?? '')) || there.files?.some((f) => f.path.toLowerCase().split(/[/.]/).includes(name.toLowerCase()))) return false
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s_-]+/g, '[\\s_-]*'), Cap = /[-_ ]/.test(name) ? n : `${n[0].toUpperCase()}${n.slice(1)}`
    const it = `(?:${Cap}${/[-_ ]/.test(name) ? '' : `|\`${n}\`|~/${n}`})(?:[’']s)?`
    return new RegExp(`^(?:\\W{0,3}${it}\\]?\\)?\\s*[:–—-]\\s|(?:[A-Z][a-z]+)\\s+${it}(?!\\w)(?!\\s+(?:support|integration|client|bridge|adapter|import|sessions?|models?)\\b))`).test(item.trim())
      || new RegExp(`\\b(?:in|inside|within|on)\\s+(?:the\\s+)?${it}(?:\\s+(?:repo\\w*|side|project|codebase|checkout|itself))?\\s*(?:[.,;)]|$)`).test(item.trim())
  })
}

// ── questions only a person can answer ───────────────────────────────────
/** Asks whether something is there or how far it is: the reader's own work. */
const ASKS_STATE = /^(?:is|are|was|were|has|have|had|does|do|did|how (?:much|many|far|complete)|what (?:is|are) the (?:state|status))\b[^?]*\b(?:built|implemented|wired|finished|complete|completed|working|works?|measured|measurements?|mentioned|documented|stubs?|stubbed|placeholders?|tested|verified|connected|hooked|functional|in place|arrived|ready|done|partial|partially|exists?|supported|integrated|enforced)\b/i
const ASKS_WISH = /\bstill (?:wanted|needed|used|in use)\b|\b(?:should|do you|would you|may|want)\b/i
const ONLY_STATE = /\b(?:placeholders?|stubs?|stubbed|measured|measurements|arrived|mentioned|implemented|wired)\b/i
/** Whether something may be switched on or off, or set: that is what settings are for. */
const ASKS_SETTING = /\b(?:toggl\w+|configurable|customi[sz]able|adjustable|optional|opt[- ](?:in|out)|(?:on|off|enabled|disabled|hidden|shown) by default|(?:a|its own|the) (?:setting|default|toggle|preference|option)\b|be (?:enabled|disabled|turned (?:on|off)|switched (?:on|off)))/i
/** The reason is that a text does not speak of it, which says nothing of the code. */
const NOT_MENTIONED = /\b(?:no|not|never|nothing|nowhere|without|lacks?|isn[’']t|aren[’']t|doesn[’']t|don[’']t)\b[^.;]{0,70}\b(?:mention\w*|confirm\w*|say|says|said|state[sd]?|specif\w*|document\w*|indicat\w*|commits?|readme)\b/i
const NO_ANSWER = /^(?:yes|no|maybe|perhaps|unsure|not sure|unknown|other|none|neither|both|n\/a|i don[’']t know|don[’']t know|it depends|depends|later|to be decided|tbd)\b[.!]?$/i
/** A name only the code has: `useCtxGuard`, `max_tokens`, `server/x.ts`, `run()`. */
const CODE_NAME = /\b[a-z]+[A-Z]\w*|\w_\w|\w\(\)|`|\b(?!and\/or\b)[\w.-]+\/[\w.-]+|\.(?:tsx?|jsx?|mjs|py|go|rs|md|ya?ml|json|css|sh)\b/
export interface Asked { ask: string; why: string; options: string[]; file: string; matter: Matter }
/** A model's question when it is one worth a person's time: it names an open matter, has two real answers, and is neither about what is built nor about a setting. */
export function worthAsking(raw: unknown, matters: Matter[]): Asked | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const q = raw as Record<string, unknown>
  const matter = matters[Number(q.matter) - 1]
  if (!matter) return undefined
  const ask = plainly(q.ask, 180)
  if (!/\?\s*$/.test(ask) || ask.length < 12) return undefined
  if ((ASKS_STATE.test(ask) && (!ASKS_WISH.test(ask) || ONLY_STATE.test(ask))) || ASKS_SETTING.test(ask)) return undefined
  const options = [...new Set((Array.isArray(q.options) ? q.options : []).map((o) => plainly(o, 60)).filter((o) => o && !NO_ANSWER.test(o) && !CODE_NAME.test(o)))].slice(0, 4)
  if (options.length < 2) return undefined
  // How it is today, in the model's words when they say it, else in the code's.
  const said = plainly(q.why, 200, 240)
  const why = said.length >= 25 && !NOT_MENTIONED.test(said) && !/\?\s*$/.test(said) ? said : matter.today
  return { ask, options, file: matter.file, matter, why: why.includes(base(matter.file)) ? why : sentence(`${why.replace(/[.\s]+$/, '')} (${matter.file}).`, 280) }
}

// ── names ────────────────────────────────────────────────────────────────
/** A part's name without the project's in front of it: "Ork Stage Pipeline" is the stage pipeline. '' when nothing is left. */
export function partName(raw: unknown, project: string): string {
  let name = plainly(String(raw ?? '').replace(/^["'“`]+|["'”.`]+$/g, ''), 40)
  if (/[/\\]|\.\w{1,4}$|_/.test(name)) return ''
  const own = project.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s_-]+/g, '[\\s_-]*')
  if (own) name = name.replace(new RegExp(`^(?:the\\s+)?${own}(?:[’']s)?(?=\\s|$)[\\s:,-]*`, 'i'), '').replace(new RegExp(`\\s+(?:of|for|in)\\s+${own}$`, 'i'), '').trim()
  return name.length >= 2 ? name.charAt(0).toUpperCase() + name.slice(1) : ''
}
/** Whether a part is still called by its folders ("Components flare", "Web files", "Tui"), which tells its owner nothing. */
export function calledByFolder(a: { name: string; paths: string[] }): boolean {
  const said = a.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const path = new Set(a.paths.flatMap((p) => spread(p).toLowerCase().split(/\s+/)))
  if (/[/\\]|\.\w{1,4}$/.test(a.name)) return true
  return said.length >= 1 && said.every((w) => path.has(w) || w === 'files' || w === 'main')
}

// ── the same thing told twice ────────────────────────────────────────────
const RANK: FeatureState[] = ['partly', 'built', 'planned', 'unsure']
export interface Pair { a: MapFeature; b: MapFeature; sure: boolean }
/** Features that are, or could be, one: by their words and the files they share, in one part, or on a page and its server. The reader's own only. */
export function pairs(features: MapFeature[], less: Set<string>): Pair[] {
  const own = features.filter((f) => f.by === 'reader').map((f) => ({ f, w: meaning(f.name, less), its: subject(f.name, less), all: meaning(`${f.name} ${f.what}`, less) }))
  const out: (Pair & { near: number })[] = []
  for (let i = 0; i < own.length; i++) for (let k = i + 1; k < own.length; k++) {
    const a = own[i], b = own[k]
    const n = both(a.w, b.w), of = both(a.its, b.its)
    if ((!n && !of) || contrary(a.f, b.f)) continue
    const union = a.w.size + b.w.size - n
    const share = a.f.files.some((p) => b.f.files.includes(p))
    // "Launch parameter write" and "Saving launch parameters": the same thing, and the same done to it.
    const same = of > 0 && of === a.its.size && of === b.its.size && (of >= 2 || (share && a.f.area === b.f.area))
    const sure = same || (n / union >= 0.99 && n >= 2) || (share && n / Math.min(a.w.size, b.w.size) >= 0.99 && n >= 2)
    const said = both(a.all, b.all) / Math.max(1, Math.min(a.all.size, b.all.size))
    const close = n / Math.max(1, union) + said + (share ? 0.5 : 0)
    if (sure || (n > 0 && n / Math.min(a.w.size, b.w.size) >= 0.5 && close >= 0.75)) out.push({ a: a.f, b: b.f, sure, near: close })
  }
  return out.sort((x, y) => y.near - x.near).map(({ near: _n, ...p }) => p)
}
/** The state two tellings of one thing have together: the one the code bears out, else the lesser of the two. */
export function together(a: MapFeature, b: MapFeature): MapFeature { return hasWitness(a) !== hasWitness(b) ? (hasWitness(a) ? a : b) : RANK.indexOf(b.state) < RANK.indexOf(a.state) ? b : a }
/** Two features as one: it stays in the part that holds most of its files. */
export function joinPair(p: Pair, areas: { id: string; paths: string[] }[]): { keep: MapFeature; drop: MapFeature } {
  const files = [...new Set([...p.a.files, ...p.b.files])]
  const held = (f: MapFeature) => { const area = areas.find((x) => x.id === f.area); return area ? files.filter((x) => inArea(area, x)).length : 0 }
  const [keep, drop] = held(p.b) > held(p.a) || (held(p.b) === held(p.a) && p.b.what.length > p.a.what.length) ? [p.b, p.a] : [p.a, p.b]
  const { why: _w, ...rest } = keep, state = together(keep, drop)
  return { keep: { ...rest, files: [...new Set([...keep.files, ...drop.files])].slice(0, 6), state: state.state, ...(state.why ? { why: state.why } : {}) }, drop }
}
