// Which words of a name, a line of code or a sentence tell what it is about, so that two of them can be held against
// each other: "Launch parameter write" and `saveLaunchParams` speak of one thing, "Not built yet" speaks of nothing.
import { wordsOf } from './mapfile.ts'

/** Words of code and of saying "not there": they tell nothing of what a line is about. */
const EMPTY = new Set([...wordsOf('const let var function async await return export default import class new throw error errors if else case switch break this self def raise public private static void null undefined true false string number boolean object array json status code message text type types not yet built implemented wired finished supported available coming soon stub placeholder todo missing unimplemented here only just still until for now get set has have does will can use used using file files data value name item items list app api server client web page app support method params args req res ctx event http route handler')])
export const spread = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ')
/** The telling words of a text, `less` those that say nothing here: the project's own name, the part's. */
export function meaning(s: string, less: Set<string> = new Set()): Set<string> {
  return new Set([...wordsOf(spread(s))].filter((w) => !EMPTY.has(w) && !less.has(w)))
}
export const both = (a: Set<string>, b: Set<string>): number => { let n = 0; for (const w of a) if (b.has(w)) n++; return n }
export const lessOf = (...names: string[]): Set<string> => new Set(names.flatMap((n) => [...wordsOf(spread(n))]))

// ── names of code ────────────────────────────────────────────────────────
/** What code shortens and people write out. */
const LONG: Record<string, string> = { ctx: 'context', cfg: 'config', conf: 'config', params: 'parameters', param: 'parameter', msg: 'message', msgs: 'messages', db: 'database', img: 'image', btn: 'button', idx: 'index', env: 'environment', auth: 'authentication', ws: 'websocket', tz: 'timezone', repo: 'repository', repos: 'repositories', prefs: 'preferences', stats: 'statistics', perf: 'performance', gen: 'generation', nav: 'navigation', cmd: 'command', cmds: 'commands', temp: 'temperature', attrs: 'attributes', deps: 'dependencies', info: 'information' }
/** Words that only say that something is done, or where it is shown. */
const VERBS = new Set([...wordsOf('use get set make create build add new put write save store update edit change adjust modify show view display see read render watch open start run do handle manage control on to of by in api app rest http page panel room screen tab dialog modal card button hook feature functionality management manager using getting setting making creating building adding putting writing saving storing updating editing changing adjusting modifying showing viewing displaying seeing reading rendering watching opening starting running handling managing controlling')])
/** The words a name of code or of a feature stands for: shortened ones written out, those that only say "do" left out. */
export function subject(s: string, less: Set<string> = new Set()): Set<string> {
  const long = spread(s).toLowerCase().split(/\s+/).map((w) => LONG[w] ?? w).join(' ')
  const all = [...wordsOf(long)].filter((w) => !less.has(w))
  const telling = all.filter((w) => !VERBS.has(w))
  return new Set(telling)
}
/** How many of these the others hold too, a word counting for one it only begins: "param" and "parameter". */
export function near(a: Set<string>, b: Set<string>): number {
  let n = 0
  for (const w of a) if (b.has(w) || (w.length >= 4 && [...b].some((x) => x.length >= 4 && (x.startsWith(w) || w.startsWith(x))))) n++
  return n
}

// ── what is done to it ───────────────────────────────────────────────────
const DOING: [string, RegExp][] = [
  ['look', /\b(?:view(?:s|er|ing)?|show(?:s|ing|n)?|display(?:s|ing|ed)?|list(?:s|ing)?|see(?:s|ing)?|read(?:s|ing)?|brows(?:e|es|ing)|status|monitor(?:s|ing)?|inspect(?:s|ion|ing)?|overview|preview(?:s|ing)?|watch(?:es|ing)?|report(?:s|ing)?|history|explorer?)\b/i],
  ['change', /\b(?:writ(?:e|es|ing|ten)|sav(?:e|es|ing)|edit(?:s|ing|or)?|set(?:s|ting)?|chang(?:e|es|ing)|updat(?:e|es|ing)|adjust(?:s|ing|ment)?|modif(?:y|ies|ying)|tun(?:e|es|ing)|configur\w*|control(?:s|ling)?|switch(?:es|ing)?|apply(?:ing)?|applies|stor(?:e|es|ing))\b/i],
  ['remove', /\b(?:delet(?:e|es|ing|ion)|remov(?:e|es|al|ing)|clear(?:s|ing)?|drop(?:s|ping)?|unload\w*|cancel\w*|stop(?:s|ping)?)\b/i],
  ['add', /\b(?:add(?:s|ing)?|creat(?:e|es|ing|ion)|mak(?:e|es|ing)|new|upload(?:s|ing)?|send(?:s|ing)?|submit\w*|import(?:s|ing)?|load(?:s|ing)?|start(?:s|ing)?|restart\w*|launch(?:es|ing)|run(?:s|ning)?)\b/i],
]
/** Whether something is only looked at, or changed, added, taken away: by its name, and by its description when the name does not say. */
export function doing(name: string, what = ''): Set<string> {
  const of = (s: string) => DOING.filter(([, re]) => re.test(s)).map(([k]) => k)
  const said = of(name)
  return new Set(said.length ? said : of(what))
}
/** One shows a thing and the other changes it: two features, however alike their names. */
export const contrary = (a: { name: string; what?: string }, b: { name: string; what?: string }): boolean => { const x = doing(a.name, a.what), y = doing(b.name, b.what); return x.size > 0 && y.size > 0 && ![...x].some((k) => y.has(k)) }
