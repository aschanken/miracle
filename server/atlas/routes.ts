// Routes that only refuse, and the code that asks them. A page can be whole, and its server can be there, and still
// nothing happens because the one route between them always answers "not built". Followed for JavaScript, TypeScript
// and Python, through a prefix (`app.route('/api/engine', engine)`), a list of what is missing (`MISSING.has(action)`)
// and a table of actions. A route that refuses only sometimes, or that another file answers, is not listed.
import { posix } from 'node:path'

/** Who asks a route: the file, the line, and the function it stands in. */
export interface Caller { path: string; line: number; in?: string }
/** A route whose every answer is a refusal. */
export interface Refusal { /** '' for any */ method: string; path: string; file: string; line: number; /** what it answers */ text: string; callers: Caller[]; /** the same path answers to another method */ read?: boolean }

interface Asked { path: string; line: number; in?: string; method: string; url: string }
interface Def { file: string; on: string; method: string; url: string; line: number; /** absent when it does something */ says?: string; /** its handler, for the few that share a path with a refusal */ by?: { code: string; text: string } }
interface Mount { file: string; on: string; prefix: string; name: string; from?: string }

const METHOD = /^(get|post|put|patch|delete|del|all|route|any)$/i
/** `call('/a/path'`, with the method in front of it or a base before it. The hole a base leaves is passed over. */
const CALL = /\(\s*(?:(['"`])(GET|POST|PUT|PATCH|DELETE)\1\s*,\s*)?(?:[\w$.]{1,40}\s*\+\s*)?[rf]?(['"`])((?:https?:\/\/[^'"`/\s]+|\$?\{[^}`\n]{1,60}\})?(?:\/|(?:api|rest)\/)[^'"`\n\s]{0,200})\3/gi
const ROUTER = /^(app|router|routes?|server|hono|fastify|blueprint|bp|\w*(?:App|Router|Routes|Server|_app|_router|_bp))$/
const MAKES_ROUTER = /=\s*(?:await\s+)?(?:new\s+)?(?:Hono|OpenAPIHono|express|Router|fastify|Fastify|Elysia|Koa\w*|FastAPI|APIRouter|Flask|Blueprint)\b[\w.]*\s*(?:<[^>\n]*>)?\s*\(/
/** A helper called so refuses: `notBuilt(c, 'Launch parameters')`. */
const REFUSER = String.raw`\w*(?:[nN]ot_?(?:[yY]et_?)?(?:[bB]uilt|[iI]mplemented|[wW]ired)|[uU]nbuilt|[uU]nimplemented)\w*|[A-Za-z_]\w*501`
/** How a file refuses: by the names of such helpers, those it wrote itself among them, and by what a line says. */
interface Ways { helper: string; re: RegExp; says: Map<string, string> }
const ways = (own: [string, string][]): Ways => { const helper = `(?:${[REFUSER, ...own.map(([n]) => n.replace(/\$/g, '\\$'))].join('|')})`; return { helper, says: new Map(own), re: new RegExp(String.raw`[,(:=]\s*501\b|\b(?:StatusNotImplemented|HTTP_501_NOT_IMPLEMENTED)\b|\b${helper}\s*\(|\b(?:throw|raise|return|error)\b[^\n]{0,120}\bnot (?:yet )?(?:built|implemented|wired(?: up)?)\b(?!\s+(?:from|with|by|into|for)\b)`) } }
const PLAIN = ways([])
const BRANCHES = /\b(?:if|else|elif|case|default|catch|except|switch|for|while)\b|\?(?![.:?])|&&|\|\|/
const MOUNTS = ['.route(', '.use(', '.mount(', '.register(', '_router(', 'basePath(', '_blueprint(']
const FUNCTION = /\b(?:function\*?|const|def)\s+([\w$]+)(?=\s*(?:\(|=\s*(?:async\s*)?(?:\(|function|[\w$]+\s*=>|use\w+\()))/g
const ENDS_BADLY = /\b[45]\d\d\b|\bthrow\b|\braise\b|\bfail|\berror|\brefuse|abort\(|HTTPException/i

/** From an opening bracket to the one that closes it, strings passed over; at most `max` characters. */
function closing(text: string, open: number, max = 5000): number {
  let depth = 0, quote = ''
  for (let i = open; i < Math.min(text.length, open + max); i++) {
    const c = text[i]
    if (quote) { if (c === '\\') i++; else if (c === quote || (c === '\n' && quote !== '`')) quote = ''; continue }
    if (c === '"' || c === '`' || (c === "'" && !/\w/.test(text[i - 1] ?? ''))) quote = c
    else if (c === '/' && text[i + 1] === '/' && text[i - 1] !== ':') { const n = text.indexOf('\n', i); if (n < 0) return -1; i = n }
    else if (c === '(' || c === '[' || c === '{') depth++
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i
  }
  return -1
}
/** What stands in front of a bracket: `api.put`, `@app.get`, `fetch`; `<Types>` between them are passed over. */
function calledBy(text: string, open: number): string {
  let to = open
  if (text[to - 1] === '>') { const m = /<[^\n()]{0,160}>$/.exec(text.slice(Math.max(0, to - 162), to)); if (m) to -= m[0].length }
  let from = to
  // Letters, digits, `_`, `$`, `.`, `?`, `@`.
  for (let c = 0; from > 0 && to - from < 80; from--) { c = text.charCodeAt(from - 1); if (!((c >= 97 && c <= 122) || (c >= 63 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36 || c === 46)) break }
  return text.slice(from, to).replace(/^[^@\w$]+/, '')
}
const texts = (s: string): string[] => [...s.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n]){3,240})\1/g)].map((m) => m[2])
/** What the refusal says to whoever asked, or '' when it only gives the number. */
function words(statement: string, how: Ways): string {
  const all = texts(statement).filter((s) => /[a-z]{3}/i.test(s) && !/^(?:application|text)\//.test(s) && !/^not[_-]?\w+$/i.test(s))
  const named = new RegExp(String.raw`\b(${how.helper})\s*\(([^)\n]{0,200})`).exec(statement), what = named ? texts(named[2])[0] : undefined
  const said = all.find((s) => /\bnot\b|n[’']t\b/i.test(s)) ?? (what ? `${what}: not built` : all.find((s) => /\s/.test(s)) ?? how.says.get(named?.[1] ?? '') ?? '')
  return said.replace(/\$?\{[^}]*\}/g, '…').trim()
}
/** The refusal of a handler that does nothing else, or undefined when it can also answer. `list` when a list or a comparison decides. */
function refusalOf(handler: string, python: boolean, how: Ways): { says: string; list?: string; only?: string } | undefined {
  // `, notBuilt)` and `, notBuilt('Launch parameters'))`: the helper is the handler.
  const direct = new RegExp(String.raw`,\s*(${how.helper})\s*(\([^\n]*\))?\s*$`).exec(handler.trimEnd().replace(/\)$/, ''))
  if (direct && !/=>|\bfunction\b/.test(handler)) return { says: words(`${direct[1]}${direct[2] ?? '('}`, how) }
  const code = (python ? handler.replace(/^[^\n]*\bdef\b[\s\S]*?:[ \t]*\n/, '') : handler).replace(/^[ \t]*(?:\/\/|\*|#).*$/gm, '')
  const at = how.re.exec(code)
  if (!at) return undefined
  const before = code.slice(0, at.index)
  // The statement it stands in, back to where that begins.
  const from = Math.max(before.lastIndexOf('\n'), before.lastIndexOf(';'), before.lastIndexOf('{ return'), before.lastIndexOf('=> ')) + 1
  const line = code.slice(from).split(/\n(?=\s*(?:\}|return|if|const|case|def|@))/)[0].slice(0, 600)
  const earlier = before.slice(0, from)
  if (earlier.split('\n').some((l) => /\breturn\b(?!\s*;?\s*$)/.test(l) && !ENDS_BADLY.test(l))) return undefined
  const says = words(line, how) || words(code.slice(Math.max(0, from - 200), from + 400), how)
  /** What stands right around the refusal: the line itself, and the one that opens the block it is in. */
  const opens = python ? '' : /([^\n]*)\{\s*(?:\n\s*)*$/.exec(earlier)?.[1] ?? ''
  const near = `${opens}\n${before.slice(from)}`
  const list = /\b([A-Za-z_$][\w$]{2,})\.(?:has|includes)\(/.exec(near)?.[1] ?? /\bin\s+([A-Z][A-Z_]{2,})\b/.exec(near)?.[1]
  const only = /===?\s*(['"])([\w-]+)\1/.exec(near)?.[2] ?? /\bcase\s+(['"])([\w-]+)\1/.exec(near)?.[2]
  if (list) return { says, list }
  if (only) return { says, only }
  if (BRANCHES.test(before.slice(from))) return undefined
  if (python) { const pad = (l: string) => /^[ \t]*/.exec(l)![0].length; const body = code.split('\n').filter((l) => l.trim()); const mine = body.find((l) => l.includes(line.split('\n')[0].trim())); return mine && pad(mine) === pad(body[0]) ? { says } : undefined }
  // Inside a block of its own, it is one of several answers.
  let depth = 0
  for (const c of earlier.replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '')) if (c === '{') depth++; else if (c === '}') depth--
  return depth <= 1 && !(opens && BRANCHES.test(opens)) ? { says } : undefined
}
/** Whether a handler only turns whoever asks away, with a 409 while control is off or a 403: that is no answer, and no refusal for good. */
function turnsAway(by: { code: string; text: string }, find: (name: string) => string | undefined): boolean {
  const only = (code: string): boolean => {
    // What a callback inside gives back (`.catch(() => undefined)`) is not what the asker gets.
    const clean = code.replace(/^[ \t]*(?:\/\/|\*|#).*$/gm, '').replace(/([\w$]\()\s*(?:async\s*)?(?:\([^()\n]*\)|[\w$]+)\s*=>\s*[^(){}\n]*\)/g, '$1)')
    if (/\b[23]\d\d\b/.test(clean)) return false
    const ends = [...clean.matchAll(/\breturn\b\s*([^\n;]{0,400})|=>\s*(?!\s*\{)([^\n]{1,400})/g)].map((m) => m[1] ?? m[2]).filter((x) => !/^(?:async\s*)?\(?[^()\n]*\)?\s*(?::[^=\n]+)?=>/.test(x))
    return ends.length > 0 && ends.every((x) => /\b4\d\d\b/.test(x))
  }
  const code = by.code.trim().replace(/^,\s*/, '').replace(/\)$/, '').trim()
  // `, observe)`, `, observe('params'))` and `, (c) => observe(c))`: what counts is in the function named.
  const name = /^(?:(?:async\s*)?\(?[\w$,:\s]*\)?\s*=>\s*)?([A-Za-z_$][\w$]*)\s*(?:\([^()\n]*\))?$/.exec(code)?.[1]
  if (!name) return only(code)
  const body = find(name)
  return !!body && only(body)
}
/** A function of a file by its name, from its `=` or its bracket to where it closes, wherever it is written. */
function written(text: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\n)[ \\t]*(?:export[ \\t]+)?(?:const[ \\t]+${name.replace(/\$/g, '\\$')}\\b[^=\\n]*=|(?:async[ \\t]+)?function[ \\t]+${name.replace(/\$/g, '\\$')}[ \\t]*(?=\\())`).exec(text)
  if (!m) return undefined
  const from = m.index + m[0].length
  const arrows = /^(?:\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*(?::[^=\n{]+)?=>\s*)+/.exec(text.slice(from, from + 600))
  // Its block; without one, what the arrow points at, up to where its first call closes.
  const at = arrows ? from + arrows[0].length : text.indexOf('{', from)
  const open = text[at] === '{' ? at : at + text.slice(at, at + 200).indexOf('(')
  const end = open < at ? -1 : closing(text, open, 1500)
  return end < 0 ? undefined : text.slice(from, end + 1)
}
/** The names a list or a table holds, each with what it answers: `new Set(['params'])`, `{ params: notBuilt }` (`refusing` only those that refuse). */
function held(text: string, name: string, refusing: Ways | undefined): [string, string][] {
  const at = new RegExp(`(?:^|\\n)[ \\t]*(?:export[ \\t]+)?(?:const|let|var)?[ \\t]*${name.replace(/\$/g, '\\$')}\\b[^=\\n]{0,160}=(?!=)`).exec(text)
  if (!at) return []
  const start = text.slice(at.index + at[0].length).search(/[[{]/)
  if (start < 0 || start > 80) return []
  const open = at.index + at[0].length + start, end = closing(text, open, 12_000)
  if (end < 0) return []
  const body = text.slice(open + 1, end)
  if (!refusing) return (text[open] === '[' ? texts(body).filter((s) => /^[\w.-]+$/.test(s)) : [...body.matchAll(/(?:^|[,{\n])\s*['"]?([\w-]+)['"]?\s*[:,]/g)].map((m) => m[1])).map((x) => [x, ''])
  const out: [string, string][] = []
  for (const m of body.matchAll(/(?:^|[,{\n])\s*['"]?([\w-]+)['"]?\s*:\s*/g)) {
    const rest = body.slice(m.index + m[0].length, m.index + m[0].length + 400).split(/,\s*\n/)[0]
    if (new RegExp(`^${refusing.helper}\\b`).test(rest)) out.push([m[1], words(rest, refusing)])
    else if (/^(?:async\s*)?\(?[^\n]*=>/.test(rest) && !/=>\s*\{[\s\S]*\breturn\b[\s\S]*\breturn\b/.test(rest)) { const r = refusalOf(`, ${rest}`, false, refusing); if (r) out.push([m[1], r.says]) }
  }
  return out
}

export interface Routes {
  /** `hint`: something in it could be a refusal. `imitates`: what it serves plays the part of another program. */
  code(path: string, language: string, text: string, hint: boolean, imitates: () => boolean): void
  done(): Refusal[]
}
export function followRoutes(): Routes {
  const asked: Asked[] = [], defs: Def[] = [], mounts: Mount[] = []
  const bases = new Map<string, string>()

  function mounted(file: string, text: string): void {
    const names = new Map<string, string>()
    const imported = () => {
      if (names.size) return names
      for (const m of text.matchAll(/\bimport\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*(['"])([^'"\n]+)\3/g)) for (const n of [m[1], ...(m[2] ?? '').split(',').map((x) => x.trim().split(/\s+as\s+/).pop())]) if (n) names.set(n, m[4])
      for (const m of text.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+([^\n#]+)/gm)) for (const n of m[2].replace(/[()]/g, '').split(',')) { const [a, b] = n.trim().split(/\s+as\s+/); if (a) names.set(b ?? a, m[1].endsWith('.') ? `${m[1]}${a}` : `${m[1]}|${a}`) }
      names.set('', '')
      return names
    }
    const add = (on: string, prefix: string, name: string) => { const head = name.split('.')[0]; mounts.push({ file, on, prefix, name: name.split('.').pop()!, ...(imported().get(head) ? { from: imported().get(head)! } : {}) }) }
    // Each looks for its rare word first and for the name in front of it after: the other way round is slow.
    const before = (i: number, how: RegExp) => how.exec(text.slice(Math.max(0, i - 160), i))?.[1]
    const NAME = /([\w$]+)$/, GIVEN = /([\w$]+)\s*(?::[^=\n]+)?=\s*[^=\n]*$/
    for (const m of text.matchAll(/\.(?:route|use|mount|register)\(\s*(['"`])(\/[\w\-/.:]*)\1\s*,\s*(?:await\s+)?([\w$.]+)/g)) { const on = before(m.index, NAME); if (on) add(on, m[2], m[3]) }
    for (const m of text.matchAll(/\bbasePath\(\s*(['"`])(\/[^'"`\n]*)\1/g)) { const on = before(m.index, GIVEN); if (on) bases.set(`${file}\0${on}`, m[2]) }
    if (!text.includes('prefix')) return
    for (const m of text.matchAll(/\.(?:register|include_router|register_blueprint)\(\s*([\w$.]+)\s*,[^)]*?\b(?:url_)?prefix\s*[:=]\s*(['"])(\/[^'"]*)\2/g)) { const on = before(m.index, NAME); if (on) add(on, m[3], m[1]) }
    for (const m of text.matchAll(/\b(?:APIRouter|Router|Blueprint)\([^)]*?\b(?:url_)?prefix\s*[:=]\s*(['"])(\/[^'"]*)\1/g)) { const on = before(m.index, GIVEN); if (on) bases.set(`${file}\0${on}`, m[2]) }
  }

  /** A server without a router: `if (method === 'PUT' && path === '/api/x') return send(res, 501, …)`. */
  function byHand(file: string, lines: string[], python: boolean, how: Ways): void {
    for (let i = 0; i < lines.length; i++) {
      const at = /(?:===?|\bcase)\s*(['"`])(\/[\w\-/.:]{2,})\1/.exec(lines[i])
      if (!at) continue
      const verb = /(['"])(GET|POST|PUT|PATCH|DELETE)\1/.exec(lines[i])?.[2] ?? (python ? /def do_([A-Z]+)/.exec(lines.slice(Math.max(0, i - 60), i).filter((l) => /def do_/.test(l)).pop() ?? '')?.[1] : undefined) ?? ''
      const rest = lines[i].slice(at.index + at[0].length)
      const pad = /^\s*/.exec(lines[i])![0].length
      const block: string[] = []
      for (let k = i + 1; k < Math.min(lines.length, i + 25) && (!lines[k].trim() || /^\s*/.exec(lines[k])![0].length > pad); k++) block.push(lines[k])
      const same = how.re.test(rest)
      const first = block.findIndex((l) => how.re.test(l))
      const then = rest.replace(/^[^)]*\)+/, '')
      const always = same ? !/\bif\b|\?(?![.:?])/.test(then.slice(0, Math.max(0, then.search(how.re)))) : first >= 0 && !block.slice(0, first + 1).some((l, k) => (BRANCHES.test(l) && !(k < first && ENDS_BADLY.test(l))) || (k < first && /\breturn\b/.test(l) && !ENDS_BADLY.test(l)))
      defs.push({ file, on: '', method: verb, url: at[2], line: i + 1, ...(always ? { says: words(same ? rest : block.slice(first, first + 4).join('\n'), how) } : {}) })
    }
  }

  interface Kept { path: string; python: boolean; text: string; hint: boolean; imitates: () => boolean }
  const kept: Kept[] = []
  /** Functions of a file that only refuse: `const later = (c, what) => c.json({ error: `${what} is not built` }, 501)`. */
  function helpers({ text, python }: Kept): [string, string][] {
    const out: [string, string][] = []
    for (const m of text.matchAll(/^[ \t]*(?:export\s+)?(?:(?:async\s+)?function\s+([\w$]{3,})\s*(?=\()|const\s+([\w$]{3,})\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?=\([^)\n]*\)[^=\n]*=>)|(?:async\s+)?def\s+(\w{3,})\s*(?=\())/gm)) {
      const end = closing(text, m.index + m[0].length, 400)
      if (end < 0) continue
      let body = text.slice(end + 1, end + 500)
      if (python) body = body.split(/\n(?=\S)/)[0]
      else { const open = /^[^{\n]*?(?:=>\s*)?\{/.exec(body); body = open && !/=>\s*[^\s{]/.test(open[0]) ? body.slice(0, closing(body, open[0].length - 1, 500) + 1) : body.split('\n')[0] }
      const at = body.search(PLAIN.re)
      if (at >= 0 && !BRANCHES.test(body.slice(0, at).replace(/^[^\n]*?=>/, '')) && !/\breturn\b[^\n]*\n[\s\S]*\breturn\b/.test(body)) out.push([(m[1] ?? m[2] ?? m[3])!, words(body.slice(Math.max(0, at - 60)), PLAIN).replace(/^.*….*$/, '')])
    }
    return out
  }
  /** Everything one file serves, mounts and asks. */
  function scan({ path, python, text, hint, imitates }: Kept, how: Ways): void {
    const routers = new Map<string, boolean>()
    const router = (name: string): boolean => { let is = routers.get(name); if (is === undefined) routers.set(name, is = ROUTER.test(name) || new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b[^=\\n]{0,80}${MAKES_ROUTER.source}`).test(text)); return is }
    let line = 1, at = 0
    const lineOf = (i: number) => { for (let k = text.indexOf('\n', at); k >= 0 && k < i; k = text.indexOf('\n', k + 1)) { line++; at = k + 1 } return line }
    let serves = false, mounting = false, plays: boolean | undefined
    const mine: Asked[] = [], places: number[] = []
    for (const m of text.matchAll(CALL)) {
      const url = m[4]
      if (url === '/' || !/[a-z]{2}/i.test(url) || /^\/(?:\*|usr|etc|tmp|var|home|proc|dev|mnt|opt)\b|\.(?:png|svg|css|js|ts|json|html|ico)$/.test(url)) continue
      const callee = calledBy(text, m.index)
      const segs = callee.replace(/^@/, '').split(/\??\./), last = segs.pop() ?? '', on = segs.pop() ?? ''
      const end = m.index + m[0].length
      if (/^(?:route|use|mount|register|basePath)$/.test(last)) mounting = true
      if (on && METHOD.test(last)) {
        const next = text.slice(end, end + 200)
        const def = python ? callee.startsWith('@') : router(on) && /^\s*,/.test(next) && !/^\s*,\s*(?:\{|\)|[\w$.]+\s*\)\s*(?:$|[;.\n]))/.test(next) || /^\s*,\s*(?:async\s*)?(?:\([^)\n]*\)|[\w$]+)\s*(?::[^=\n]+)?=>|^\s*,\s*(?:async\s+)?function\b/.test(next) || (router(on) && new RegExp(`^\\s*,\\s*${how.helper}\\s*\\)`).test(next))
        if (def) {
          serves = true
          if (!(plays ??= imitates())) define(path, text, { on, verb: last, url, at: m.index, end, python })
          continue
        }
        if (router(on) && !python) { if (/^\s*,/.test(next)) { const close = closing(text, m.index, 1200); defs.push({ file: path, on, method: verbOf(last), url, line: lineOf(m.index), ...(close < 0 ? {} : { by: { code: text.slice(end, close + 1), text } }) }) } continue }
      }
      if (asked.length >= 20_000) continue
      const verb = m[2] ?? (METHOD.test(last) && !/^(all|route|any)$/i.test(last) ? last : undefined)
      let method = verb ? verbOf(verb) : ''
      if (!method) {
        const close = closing(text, m.index, 1200), rest = text.slice(end, close < 0 ? end + 300 : close)
        method = (/\bmethod\s*[:=]\s*['"`](\w+)/.exec(rest)?.[1] ?? /,\s*(['"`])(GET|POST|PUT|PATCH|DELETE)\1/i.exec(rest)?.[2] ?? (/\bmethod\b/.test(rest) ? '?' : 'GET')).toUpperCase()
      }
      if (method === '?') continue
      mine.push({ path, line: lineOf(m.index), method, url }); places.push(m.index)
    }
    if (mine.length) {
      // The function each call stands in: one walk over the names, beside one over the calls.
      let k = 0, fn: string | undefined, from = 0
      const name = (to: number) => { for (; k < mine.length && places[k] < to; k++) if (fn && places[k] - from < 3000) mine[k].in = fn }
      for (const m of text.matchAll(FUNCTION)) { name(m.index); fn = m[1]; from = m.index }
      name(Infinity)
      asked.push(...mine)
    }
    if (serves || mounting || text.includes('prefix')) mounted(path, text)
    if (hint && !serves && !(plays ??= imitates()) && /(?:===?|\bcase)\s*['"`]\//.test(text)) byHand(path, text.split('\n'), python, how)

    function define(file: string, text: string, d: { on: string; verb: string; url: string; at: number; end: number; python: boolean }): void {
      const line = lineOf(d.at)
      let handler: string
      if (d.python) {
        const def = /\n([ \t]*)(?:async[ \t]+)?def\b[^\n]*(?:\([^)]*\))?[^\n]*:[^\n]*\n/.exec(text.slice(d.at, d.at + 2000))
        if (!def) return
        const from = d.at + def.index + 1, pad = def[1].length
        const rows = text.slice(from, from + 5000).split('\n')
        const till = rows.findIndex((l, i) => i > 0 && l.trim() && !/^[ \t]*\)/.test(l) && /^[ \t]*/.exec(l)![0].length <= pad)
        handler = rows.slice(0, till < 0 ? rows.length : till).join('\n').replace(/^([ \t]+)("""|''')[\s\S]*?\2[ \t]*$/m, '')
      } else { const close = closing(text, d.at); if (close < 0) return; handler = text.slice(d.end, close + 1) }
      const methods = d.python && /^route$/.test(d.verb) ? [...(/methods\s*=\s*[[(]([^\])]*)/.exec(text.slice(d.end, d.end + 200))?.[1] ?? '"GET"').matchAll(/['"](\w+)['"]/g)].map((m) => m[1].toUpperCase()) : [verbOf(d.verb)]
      const r = hint ? refusalOf(handler, d.python, how) : undefined
      const table = hint && /[:{]\w+\}?$/.test(d.url) && !r ? /\b([A-Za-z_$][\w$]{2,})\s*(?:\[|\.get\()/g : undefined
      for (const method of methods) {
        const one = (url: string, says?: string) => defs.push({ file, on: d.on, method, url, line, ...(says !== undefined ? { says } : d.python ? {} : { by: { code: handler.slice(0, 1200), text } }) })
        const inPlace = (v: string) => d.url.replace(/(?::\w+|\{\w+(?::\w+)?\})(?=[^/]*$)/, v)
        if (r && !r.list && !r.only) { one(d.url, r.says); continue }
        one(d.url)
        // What a list names, or what a table answers with a refusal, is a route of its own.
        if (!/(?::\w+|\{\w+(?::\w+)?\})$/.test(d.url)) continue
        const some: [string, string][] = r?.only ? [[r.only, '']] : r?.list ? held(text, r.list, undefined) : table ? [...new Set([...handler.matchAll(table)].map((m) => m[1]))].flatMap((n) => held(text, n, how)) : []
        for (const [v, says] of some) one(inPlace(v), says || (r?.says ?? '').replace(/^…/, v))
      }
    }
  }

  return {
    code(path, language, text, hint, imitates) {
      const python = language === 'Python'
      if ((!python && !/^(TypeScript|JavaScript|Vue|Svelte|Astro|HTML)$/.test(language)) || text.length > 900_000) return
      kept.push({ path, python, text, hint, imitates })
    },

    done() {
      // Most repositories refuse nothing: then no file is looked at. Else those that could refuse, and only when a route
      // of theirs does, the others.
      const own = kept.filter((f) => f.hint).flatMap((f) => helpers(f).map(([name, says]) => ({ name, says, path: f.path, word: new RegExp(`\\bimport\\b[^;]{0,600}\\b${name.replace(/\$/g, '\\$')}\\b`) })))
      const rest: Kept[] = []
      for (const f of kept) {
        const mine = own.filter((h) => h.path === f.path || (f.text.includes(h.name) && h.word.test(f.text))).map((h): [string, string] => [h.name, h.says])
        if (f.hint || mine.length) scan({ ...f, hint: true }, mine.length ? ways(mine) : PLAIN); else rest.push(f)
      }
      const refusing = defs.filter((d) => d.says !== undefined)
      if (!refusing.length) return []
      const last = [...new Set(refusing.map((d) => d.url.split('/').filter((x) => /^[\w.-]{2,}$/.test(x)).pop()))].filter((x) => !!x) as string[]
      for (const f of rest) if ([...last, ...MOUNTS].some((x) => f.text.includes(x))) scan(f, PLAIN)
      const bare = (p: string) => p.replace(/\.[cm]?[jt]sx?$|\.py$/, '').replace(/\/(?:index|__init__)$/, '')
      const means = (m: Mount, file: string): boolean => {
        if (!m.from) return false
        const mine = bare(file)
        for (const spec of m.from.includes('|') ? [m.from.replace('|', '.'), m.from.split('|')[0]] : [m.from]) {
          const dots = /^\.+(?=\w|$)/.exec(spec)?.[0].length ?? 0
          const to = /^\.{1,2}\//.test(spec) ? bare(posix.join(posix.dirname(m.file), spec)) : m.file.endsWith('.py') ? posix.join(...(dots ? [posix.dirname(m.file), ...Array<string>(dots - 1).fill('..')] : ['']), spec.slice(dots).replace(/\./g, '/')) : bare(spec.replace(/^[@~#]?\//, ''))
          if (to && to !== '.' && (mine === to || mine.endsWith(`/${to}`))) return true
        }
        return false
      }
      const heads = (file: string, on: string, depth: number): string[] => {
        const own = bases.get(`${file}\0${on}`) ?? ''
        if (!on || depth > 4) return [own]
        const up = mounts.filter((m) => (m.file === file ? m.name === on && m.on !== on : means(m, file)))
        return up.length ? [...new Set(up.flatMap((m) => heads(m.file, m.on, depth + 1).map((h) => `${h}${m.prefix}${own}`)))].slice(0, 6) : [own]
      }
      const shape = (url: string): string[] => url.replace(/^https?:\/\/[^/]+/, '').replace(/^\$?\{[^}]*\}/, '').replace(/\$\{[^}]*\}/g, '\u0001').replace(/[?#].*$/, '').split('/').filter(Boolean).map((s) => (/^(?::\w+(?:\{.*\})?\??|\{\w+(?::\w+)?\}|<[\w:]+>|\u0001|\{[^}]*\})$/.test(s) ? '*' : /[\u0001{*]/.test(s) ? '?' : s))
      const known = new Map<string, string[]>()
      const full = defs.flatMap((d) => { const k = `${d.file}\0${d.on}`; let h = known.get(k); if (!h) known.set(k, h = heads(d.file, d.on, 0)); return h.map((x) => ({ d, path: `/${shape(`${x}/${d.url}`).join('/')}`, shown: `${x}/${d.url}`.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1') })) })
      const key = (method: string, path: string) => `${method} ${path}`
      // The same path given twice: `put('/params', observe)` while control is off, and the refusal when it is on.
      const no = new Set(full.filter((x) => x.d.says !== undefined).map((x) => key(x.d.method, x.path)))
      const find = (text: string) => (name: string) => written(text, name) ?? kept.map((f) => (f.text.includes(name) ? written(f.text, name) : undefined)).find((b) => b !== undefined)
      const answers = new Set(full.filter((x) => x.d.says === undefined && !(x.d.by && no.has(key(x.d.method, x.path)) && turnsAway(x.d.by, find(x.d.by.text)))).map((x) => key(x.d.method, x.path)))
      const out: Refusal[] = []
      for (const x of full) {
        if (x.d.says === undefined || x.shown.includes('*') || answers.has(key(x.d.method, x.path)) || answers.has(key('', x.path)) || out.some((r) => r.method === x.d.method && r.path === x.shown)) continue
        const want = x.path.split('/').filter(Boolean)
        const callers = asked.filter((a) => {
          if (a.path === x.d.file || (x.d.method && a.method !== x.d.method)) return false
          let has = shape(a.url)
          // A server made elsewhere is mounted under a prefix this cannot follow: `/engine/params` is asked for as `/api/engine/params`.
          while (has.length > want.length && /^(?:api|rest|v\d+)$/.test(has[0])) has = has.slice(1)
          // A client often leaves out what its base holds: `put('/engine/params')` for `/api/engine/params`.
          const missing = want.length - has.length
          if (missing < 0 || !has.length || !want.slice(0, missing).every((s) => /^(?:api|rest|v\d+)$/.test(s))) return false
          if (!has.every((s, i) => { const w = want[missing + i]; return w === '*' ? s !== '?' : s === w })) return false
          // `/engine/status` has an answer of its own, whatever `/engine/:action` says.
          return !answers.has(key(a.method, `/${[...want.slice(0, missing), ...has].join('/')}`))
        })
        const seen = new Set<string>()
        out.push({
          method: x.d.method, path: x.shown, file: x.d.file, line: x.d.line, text: x.d.says,
          callers: callers.filter((c) => !seen.has(`${c.path}\0${c.in}`) && !!seen.add(`${c.path}\0${c.in}`)).slice(0, 8).map((c) => ({ path: c.path, line: c.line, ...(c.in ? { in: c.in } : {}) })),
          ...(answers.has(key('GET', x.path)) && x.d.method !== 'GET' ? { read: true } : {}),
        })
      }
      return out.slice(0, 60)
    },
  }
}
const verbOf = (s: string): string => (/^(all|route|any)$/i.test(s) ? '' : /^del$/i.test(s) ? 'DELETE' : s.toUpperCase())
