// What a source file says of itself, in a few lines a small model can hold: its opening comment, the routes, tools,
// commands and tables it defines, its exported names with their parameters, the notes it leaves about what is missing,
// and the words it shows on a screen. Names only, never values: types and defaults are dropped, so a password's default
// is not in here to begin with; the caller hides what is left. By regular expressions, no parser and no dependency.
import { posix } from 'node:path'
import { languageOf } from './languages.ts'

interface Out { head: string; routes: string[]; tools: string[]; cli: string[]; tables: string[]; shape: string[]; inner: string[]; todo: string[]; says: string[] }
const blank = (): Out => ({ head: '', routes: [], tools: [], cli: [], tables: [], shape: [], inner: [], todo: [], says: [] })
const push = (list: string[], s: string, max: number) => { if (list.length < max && s && !list.includes(s)) list.push(s) }
const flat = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : t }

/** Where a string or a comment that starts at `i` ends; `i` itself when neither starts there. */
function skip(src: string, i: number): number {
  const c = src[i]
  if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i); return n < 0 ? src.length : n - 1 }
  if (c === '/' && src[i + 1] === '*') { const n = src.indexOf('*/', i + 2); return n < 0 ? src.length : n + 1 }
  if (c === '"' || c === "'" || c === '`') {
    for (let j = i + 1; j < src.length; j++) { if (src[j] === '\\') j++; else if (src[j] === c) return j; else if (src[j] === '\n' && c !== '`') return i }
  }
  return i
}
/** The text between the bracket at `from` and its partner; strings and comments do not count. */
function inside(src: string, from: number, max = 1500): string {
  const open = src[from]
  const close = open === '(' ? ')' : open === '{' ? '}' : open === '[' ? ']' : '>'
  let deep = 0
  for (let i = from; i < Math.min(src.length, from + max); i++) {
    const j = skip(src, i)
    if (j !== i) { i = j; continue }
    if (src[i] === open) deep++
    else if (src[i] === close && --deep === 0) return src.slice(from + 1, i)
  }
  return ''
}
/** Split at commas that are not inside brackets or strings. */
function pieces(s: string): string[] {
  const out: string[] = []
  let deep = 0, at = 0
  for (let i = 0; i < s.length; i++) {
    const j = skip(s, i)
    if (j !== i) { i = j; continue }
    const c = s[i]
    if ('([{<'.includes(c)) deep++
    else if (')]}'.includes(c) || (c === '>' && s[i - 1] !== '=' && s[i - 1] !== '-')) deep = Math.max(0, deep - 1)
    else if (c === ',' && deep === 0) { out.push(s.slice(at, i)); at = i + 1 }
  }
  out.push(s.slice(at))
  return out.map((x) => x.trim()).filter(Boolean)
}
/** Parameter names only. `kind` says which side of a parameter its name is on. */
export function params(src: string, kind: 'first' | 'last' = 'first'): string {
  const names = pieces(src).map((p) => {
    const t = p.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim()
    if (/^[{[]/.test(t)) { const n = pieces(inside(t, 0) || t.slice(1)).map((x) => /^\.{0,3}[\w$]+/.exec(x)?.[0] ?? '').filter(Boolean); return `{${n.slice(0, 6).join(', ')}${n.length > 6 ? ', …' : ''}}` }
    if (kind === 'first') return /^(?:(?:public|private|protected|readonly|override|mut|ref|&mut|&|@\w+(?:\([^)]*\))?)\s*)*(\.{3}|\*{0,2})([\w$]+)/.exec(t)?.slice(1, 3).join('') ?? ''
    return /([\w$]+)(?:\s*\[\s*\d*\s*\])*\s*$/.exec(t.replace(/\s*=\s*[\s\S]*$/, ''))?.[1] ?? ''
  }).filter((n) => n && n !== 'self' && n !== 'cls' && n !== 'void')
  return names.length > 7 ? `${names.slice(0, 7).join(', ')}, …` : names.join(', ')
}

const LICENSE = /copyright|licen[sc]e|spdx|all rights reserved|permission is hereby/i
const cleanComment = (s: string) => s.split('\n').map((l) => l.replace(/^\s*(\/\*\*?|\*\/|\*|\/\/[/!]?|#!?|--|;+|"""|'''|<!--|-->|%)?\s?/, '').replace(/\s*(\*\/|-->|"""|''')\s*$/, '')).filter((l) => !/^\s*(eslint|@ts-|prettier|vim:|-\*-|use strict|region|endregion|[-=*_#/]{3,}\s*$|@(file|module|license|author)\b)/.test(l)).join(' ').replace(/\s+/g, ' ').trim()
/** The comment a file opens with, past a shebang and a licence. */
export function opening(src: string, max = 420): string {
  let rest = src.replace(/^\uFEFF?(#!.*\n)?/, '')
  for (let n = 0; n < 4; n++) {
    rest = rest.replace(/^(\s*(['"]use \w+['"];?|<\?php|package [\w.]+;?)?\s*\n)+/, '').trimStart()
    const m = /^\/\*[\s\S]*?\*\//.exec(rest) ?? /^(?:\/\/.*(?:\n|$))+/.exec(rest) ?? /^(?:#(?![!\w]*(?:include|define|pragma|if|import)\b).*(?:\n|$))+/.exec(rest) ?? /^(?:--.*(?:\n|$))+/.exec(rest) ?? /^("""|''')[\s\S]*?\1/.exec(rest) ?? /^<!--[\s\S]*?-->/.exec(rest)
    if (!m) return ''
    if (LICENSE.test(m[0]) || cleanComment(m[0]).length < 12) { rest = rest.slice(m[0].length); continue }
    return flat(cleanComment(m[0]), max)
  }
  return ''
}
/** The comment or doc line standing right above a position, as a short remark. */
function above(src: string, at: number, max = 110): string {
  const before = src.slice(Math.max(0, at - 1600), at).replace(/(\n\s*(@[\w.]+(\([^)\n]*\))?|#\[[^\n]*\]|template\s*<[^\n]*>)\s*)+\n?\s*$/, '\n')
  const m = /\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*$/.exec(before) ?? /(?:^|\n)((?:[ \t]*(?:\/\/|#(?!\[|include|define|if|endif|pragma)).*\n)+)[ \t]*$/.exec(before)
  if (!m) return ''
  const t = cleanComment(m[1] ?? m[0]).replace(/\s@(param|returns?|throws|example)\b.*$/, '')
  if (/^[─═—\-=* ]*$/.test(t)) return ''
  const first = /^(.{20,}?[.!?])(\s|$)/.exec(t)?.[1] ?? t
  return flat(first.replace(/^[─═—\-=*\s]+|[─═—\-=*\s]+$/g, ''), max)
}
const remark = (src: string, at: number) => { const a = above(src, at); return a ? `  // ${a}` : '' }

// ── what a program offers, whatever its language ─────────────────────────
const VERB = 'get|post|put|patch|delete|head|options|all|any|ws|websocket'
function offers(src: string, path: string, o: Out): void {
  const add = (verb: string, p: string) => { if (p.startsWith('/') || p === '*' || /^\^/.test(p) || verb === 'RPC') push(o.routes, `${verb.toUpperCase()} ${flat(p, 90)}`, 60) }
  // app.get('/x', …) · router.post("/x") · @app.get("/x") · r.GET("/x")
  for (const m of src.matchAll(new RegExp(String.raw`(?:^|[^\w$'"])@?(?:[\w$]+\.)*(?:app|router|route|server|api|r|e|g|mux|group|bp|blueprint|web|http|fastify|hono|rt|routes|[\w$]*(?:Router|App|Api|_router|_bp))\.(${VERB})(?:<[^>\n]*>)?\(\s*(?:f|r)?(['"\x60])([^'"\x60\n]{1,120})\2`, 'gi'))) add(m[1], m[3])
  for (const m of src.matchAll(/@[\w.]+\.route\(\s*(['"])([^'"\n]+)\1(?:[^)\n]*methods\s*=\s*\[([^\]]*)\])?/g)) add(m[3] ? m[3].replace(/['"\s]/g, '') : 'GET', m[2])
  for (const m of src.matchAll(/#\[(get|post|put|patch|delete|head)\(\s*"([^"\n]+)"/g)) add(m[1], m[2])
  for (const m of src.matchAll(/\.(?:HandleFunc|Handle)\(\s*"([^"\n]+)"/g)) { const v = /^([A-Z]+)\s+(\/.*)$/.exec(m[1]); add(v?.[1] ?? 'ANY', v?.[2] ?? m[1]) }
  for (const m of src.matchAll(/\.route\(\s*"([^"\n]+)"\s*,\s*((?:\w+::)*(?:get|post|put|patch|delete))\b/g)) add(m[2].split('::').pop()!, m[1])
  for (const m of src.matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"\n]*)"/g)) add(m[1] === 'Request' ? 'ANY' : m[1], m[2] || '/')
  for (const m of src.matchAll(/Route::(get|post|put|patch|delete|any)\(\s*['"]([^'"\n]+)['"]/g)) add(m[1], m[2].startsWith('/') ? m[2] : `/${m[2]}`)
  if (/urls\.py$/.test(path)) for (const m of src.matchAll(/\b(?:re_)?path\(\s*r?(['"])([^'"\n]*)\1/g)) add('ANY', `/${m[2]}`)
  if (/routes\.rb$/.test(path)) for (const m of src.matchAll(/^\s*(get|post|put|patch|delete|resources?|root)\b\s*\(?\s*[:'"]?([\w/:.-]+)/gm)) add(/^res/.test(m[1]) ? 'ALL' : m[1], `/${m[2].replace(/^\//, '')}`)
  const next = /(?:^|\/)app\/(.*?)\/?route\.[jt]sx?$/.exec(path)
  if (next) for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) add(m[1], `/${next[1].replace(/\([^)]*\)\/?/g, '')}`)
  const page = /(?:^|\/)(?:app\/(.*?)\/?page|pages\/((?!api\/|_)[^.]*))\.[jt]sx?$/.exec(path)
  if (page) push(o.routes, `PAGE /${(page[1] ?? page[2] ?? '').replace(/\([^)]*\)\/?/g, '').replace(/(^|\/)index$/, '')}`, 60)

  // tools and commands an agent or a person can call by name
  for (const m of src.matchAll(/\bname:\s*(['"])([\w.:-]{2,60})\1\s*,(?:(?!\bname:)[\s\S]){0,260}?\bdescription:\s*(['"`])((?:\\.|(?!\3)[^\\]){6,600})\3/g)) push(o.tools, `${m[2]}: ${flat(m[4].replace(/\\(['"`])/g, '$1'), 140)}`, 50)
  for (const m of src.matchAll(/\.(?:tool|registerTool)\(\s*(['"])([\w.:-]{2,60})\1\s*,\s*(?:\{[^{}]{0,200}?description:\s*)?(['"`])((?:\\.|(?!\3)[^\\]){6,600})\3/g)) push(o.tools, `${m[2]}: ${flat(m[4], 110)}`, 50)
  for (const m of src.matchAll(/\.command\(\s*(['"])([^'"\n]{1,60})\1(?:[\s\S]{0,160}?\.description\(\s*(['"`])((?:(?!\3)[^\\\n]){3,200})\3)?/g)) push(o.cli, `${m[2]}${m[4] ? `: ${flat(m[4], 100)}` : ''}`, 30)
  for (const m of src.matchAll(/add_parser\(\s*(['"])([\w-]+)\1(?:[^)]*?help\s*=\s*(['"])([^'"\n]{3,200})\3)?/g)) push(o.cli, `${m[2]}${m[4] ? `: ${flat(m[4], 100)}` : ''}`, 30)
  for (const m of src.matchAll(/add_argument\(\s*(['"])(--?[\w-]+)\1(?:[^)]*?help\s*=\s*(['"])([^'"\n]{3,200})\3)?/g)) push(o.cli, `${m[2]}${m[4] ? `: ${flat(m[4], 80)}` : ''}`, 30)
  for (const m of src.matchAll(/@(?:\w+\.)?command\(\s*(?:(?:name\s*=\s*)?(['"])([\w-]+)\1)?[^)]*\)\s*(?:@[^\n]*\n\s*)*(?:async\s+)?def\s+(\w+)/g)) push(o.cli, m[2] ?? m[3].replace(/_/g, '-'), 30)
  for (const m of src.matchAll(/\bUse:\s*"([^"\n]{1,80})"(?:[^}]*?\bShort:\s*"([^"\n]{3,160})")?/g)) push(o.cli, `${m[1]}${m[2] ? `: ${flat(m[2], 100)}` : ''}`, 30)

  // tables
  for (const m of src.matchAll(/CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?([\w.$]+)[`"\]]?[^(;]{0,40}\(/gi)) {
    const cols = pieces(inside(src, m.index! + m[0].length - 1, 4000)).filter((c) => !/^(primary|foreign|unique|check|constraint|index)\b|^key\s+\w*\s*\(/i.test(c)).map((c) => /^[`"[]?([a-z_]\w*)/i.exec(c)?.[1] ?? '').filter(Boolean)
    push(o.tables, `${m[1]}${cols.length ? `(${cols.slice(0, 12).join(', ')}${cols.length > 12 ? ', …' : ''})` : ''}`, 24)
  }
  for (const m of src.matchAll(/__tablename__\s*=\s*['"](\w+)['"]/g)) push(o.tables, m[1], 24)
  for (const m of src.matchAll(/\b(?:pg|sqlite|mysql)Table\(\s*['"](\w+)['"]/g)) push(o.tables, m[1], 24)
  for (const m of src.matchAll(/class\s+(\w+)\([\w.]*models\.Model\)/g)) push(o.tables, m[1], 24)

  // what it says is not there yet
  for (const m of src.matchAll(/^.*?(?:\/\/|#|\/\*|\*|--|<!--)\s*((?:TODO|FIXME|HACK|XXX)\b.*)$/gm)) push(o.todo, flat(cleanComment(m[1]), 130), 8)
  for (const m of src.matchAll(/NotImplementedError|unimplemented!\(|\btodo!\(|['"`][^'"`\n]{0,60}(?:not (?:yet )?implemented|not yet (?:supported|available|built)|not supported yet)[^'"`\n]{0,60}['"`]|\/\/[^\n]*\b(?:stub|placeholder|not built yet|coming soon)\b[^\n]*/gi)) push(o.todo, flat(m[0].replace(/^['"`/\s]+|['"`]+$/g, ''), 130), 8)
}

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor', 'else', 'do', 'try', 'new', 'await', 'typeof', 'super', 'with', 'case', 'throw', 'delete', 'void', 'in', 'of'])
/** The names a type or a class holds, one level down. */
function members(body: string, methodsOnly: boolean): string[] {
  const out: string[] = []
  let deep = 0
  let head = ''
  const take = () => {
    const t = head.trim()
    head = ''
    const method = /^(?:(?:public|static|async|override|readonly|get|set|abstract)\s+)*\*?([\w$]+)\??\s*(?:<[^>]*>)?\(/.exec(t)
    const field = /^(?:readonly\s+)?['"]?([\w$]+)['"]?\??\s*:/.exec(t)
    if (method && !KEYWORDS.has(method[1]) && !/^(private|protected)\b/.test(t) && !method[1].startsWith('_')) out.push(`${method[1]}()`)
    else if (!methodsOnly && field) out.push(field[1])
  }
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    const j = skip(body, i)
    if (j !== i) { if (deep === 0 && (c === '"' || c === "'")) head += body.slice(i, j + 1); i = j; continue }
    if (deep === 0 && (c === ';' || c === ',' || c === '\n')) { take(); continue }
    if (deep === 0) head += c
    if ('{(['.includes(c)) deep++
    else if ('})]'.includes(c)) { deep = Math.max(0, deep - 1); if (deep === 0 && c === '}') { take() } }
  }
  take()
  return [...new Set(out)]
}
const some = (list: string[], n: number) => `${list.slice(0, n).join(', ')}${list.length > n ? `, and ${list.length - n} more` : ''}`

function script(src: string, o: Out): void {
  const decl = /^(export\s+)?(default\s+)?(?:declare\s+)?(async\s+)?(?:(function)\s*\*?\s*([\w$]*)|(abstract\s+)?(class)\s+([\w$]+)|(interface|enum|namespace)\s+([\w$]+)|(type)\s+([\w$]+)|(const|let|var)\s+([\w$]+))/gm
  for (const m of src.matchAll(decl)) {
    const at = m.index!
    const exported = !!m[1]
    const list = exported ? o.shape : o.inner
    const cap = exported ? 60 : 40
    const rest = at + m[0].length
    if (m[4]) { const p = src.indexOf('(', rest); if (p < 0) continue; push(list, `${m[5] || 'default'}(${params(inside(src, p))})${remark(src, at)}`, cap) } else if (m[7]) {
      const b = src.indexOf('{', rest)
      const up = /^\s+extends\s+([\w$.]+)/.exec(src.slice(rest, rest + 80))?.[1]
      const has = b > 0 ? members(inside(src, b, 60_000), true) : []
      push(list, `class ${m[8]}${up ? ` extends ${up}` : ''}${has.length ? `: ${some(has, 14)}` : ''}${remark(src, at)}`, cap)
    } else if (m[9] || m[11]) {
      if (!exported) continue
      const b = src.slice(rest, rest + 200).search(/\{/)
      const has = b >= 0 && !/[;\n]\s*(export|const|function|type|interface)\b/.test(src.slice(rest, rest + b)) ? members(inside(src, rest + b, 20_000), false) : []
      push(list, `${m[9] ?? m[11]} ${m[10] ?? m[12]}${has.length ? ` {${some(has, 10)}}` : ''}${remark(src, at)}`, cap)
    } else {
      const next = src.slice(rest, rest + 400)
      const fn = /^\s*(?::[^=\n]{1,200})?=\s*(?:(?:React\.)?(?:memo|forwardRef|useCallback)\s*(?:<[^>\n]*>)?\(\s*)?(?:async\s+)?(?:function\s*\*?\s*[\w$]*\s*)?(?:<[^>\n]*>\s*)?(\(|[\w$]+\s*=>)/.exec(next)
      const p = fn ? (fn[1] === '(' ? inside(src, rest + fn[0].length - 1) : fn[1].replace(/\s*=>/, '')) : ''
      const after = fn && fn[1] === '(' ? src.slice(rest + fn[0].length + p.length, rest + fn[0].length + p.length + 200) : ''
      const isFn = fn && (fn[1] !== '(' || /^\)?\s*(?::[^={]{1,160})?\s*(=>|\{)/.test(after))
      if (isFn) push(list, `${m[14]}(${params(p)})${remark(src, at)}`, cap)
      else if (exported) push(list, `const ${m[14]}${remark(src, at)}`, cap)
    }
  }
  for (const m of src.matchAll(/^export\s*\{([^}]{1,600})\}/gm)) push(o.shape, `also exports ${some(m[1].split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean), 14)}`, 60)
  if (/<[A-Za-z][^>]*>/.test(src)) for (const m of src.matchAll(/<(?:h[1-4]|button|label|summary|legend|th|Button|Title)\b[^>]*>\s*([A-Z][^<>{}\n]{2,70}?)\s*</g)) push(o.says, flat(m[1], 60), 16)
  if (/<\/[A-Za-z]|\/>/.test(src)) {
    for (const m of src.matchAll(/\b(?:title|label|heading|placeholder|aria-label|empty)=(?:"([^"\n]{4,80})"|\{'([^'\n]{4,80})'\})/g)) push(o.says, flat(m[1] ?? m[2], 60), 16)
    for (const m of src.matchAll(/>\s*([A-Z][a-z]+ [^<>{}\n]{4,60}?)\s*</g)) push(o.says, flat(m[1], 60), 16)
  }
}
function python(src: string, o: Out): void {
  for (const m of src.matchAll(/^( {4}|\t)?(async\s+)?(def|class)\s+(\w+)\s*(\()?/gm)) {
    const inner = !!m[1]
    if (inner && (m[3] === 'class' || m[4].startsWith('_'))) continue
    const at = m.index!
    const p = m[5] ? inside(src, at + m[0].length - 1) : ''
    const doc = /^[^\n]*(?:\n[^\n]*){0,8}?:\s*\n\s*(?:"""|''')\s*([^\n]+)/.exec(src.slice(at + m[0].length + p.length, at + m[0].length + p.length + 500))?.[1]?.replace(/("""|''').*$/, '')
    const said = doc ? `  // ${flat(doc, 100)}` : remark(src, at)
    if (inner) { const last = o.shape.length - 1; if (last >= 0 && o.shape[last].startsWith('class ') && o.shape[last].length < 420 && !new RegExp(`[ ,]${m[4]}\\(\\)`).test(o.shape[last])) o.shape[last] = o.shape[last].includes(' has ') ? `${o.shape[last]}, ${m[4]}()` : `${o.shape[last]} has ${m[4]}()`; continue }
    if (m[3] === 'class') push(o.shape, `class ${m[4]}${p.trim() ? `(${flat(p, 60)})` : ''}`, 60)
    else push(m[4].startsWith('_') ? o.inner : o.shape, `${m[4]}(${params(p)})${said}`, 60)
  }
}
function go(src: string, o: Out): void {
  for (const m of src.matchAll(/^func\s+(?:\(\s*\w*\s*\*?([\w.]+)(?:\[[^\]]*\])?\s*\)\s*)?(\w+)(?:\[[^\]]*\])?\(/gm)) push(/^[A-Z]|^main$/.test(m[2]) ? o.shape : o.inner, `${m[1] ? `${m[1]}.` : ''}${m[2]}(${params(inside(src, m.index! + m[0].length - 1))})${remark(src, m.index!)}`, 60)
  for (const m of src.matchAll(/^type\s+(\w+)(?:\[[^\]]*\])?\s+(struct|interface)\b/gm)) push(/^[A-Z]/.test(m[1]) ? o.shape : o.inner, `${m[2]} ${m[1]}${remark(src, m.index!)}`, 60)
}
function rust(src: string, o: Out): void {
  for (const m of src.matchAll(/^([ \t]*)(pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+|extern\s+"C"\s+)*(fn|struct|enum|trait|mod|type)\s+(\w+)(?:<[^>(]*>)?(\()?/gm)) {
    if (m[3] === 'mod' && !m[2]) continue
    push(m[2] || m[4] === 'main' ? o.shape : o.inner, `${m[3] === 'fn' ? '' : `${m[3]} `}${m[4]}${m[3] === 'fn' && m[5] ? `(${params(inside(src, m.index! + m[0].length - 1))})` : ''}${remark(src, m.index!)}`, 60)
  }
  for (const m of src.matchAll(/^impl(?:<[^>]*>)?\s+([\w:]+(?:<[^>]*>)?)\s+for\s+([\w:]+)/gm)) push(o.shape, `${m[2]} is a ${m[1]}`, 60)
}
function java(src: string, o: Out): void {
  for (const m of src.matchAll(/^[ \t]*(?:(?:public|protected|internal|open|abstract|final|static|sealed|data|suspend|override|inline|partial|async|virtual)\s+)*(class|interface|enum|record|object|struct)\s+(\w+)/gm)) push(o.shape, `${m[1]} ${m[2]}${remark(src, m.index!)}`, 60)
  for (const m of src.matchAll(/^[ \t]+(?:public|open|suspend|override|static|final|async|virtual|\s)*(?:public|fun)\s+(?:(?:static|final|async|override|virtual|synchronized|suspend)\s+)*(?:<[^>\n]+>\s*)?(?:[\w<>[\],.?\s]+?\s+)?(\w+)\s*\(/gm)) if (!KEYWORDS.has(m[1])) push(o.shape, `${m[1]}(${params(inside(src, m.index! + m[0].length - 1), /\bfun\b/.test(m[0]) ? 'first' : 'last')})${remark(src, m.index!)}`, 60)
}
function cish(src: string, o: Out): void {
  for (const m of src.matchAll(/^(?!\s|#|\/|\*|typedef|return|else|if|for|while|switch|using|namespace|extern "C")((?:[\w:<>,*&~]+[ \t*&]+)+)([\w:~]+)\s*\(([^;{}]*)\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?\{/gm)) push(/\bstatic\b/.test(m[1]) ? o.inner : o.shape, `${m[2]}(${params(m[3], 'last')})${remark(src, m.index!)}`, 60)
  for (const m of src.matchAll(/^(?:typedef\s+)?(struct|class|enum(?:\s+class)?|union)\s+(\w+)\s*(?:final\s*)?(?::[^{;]*)?\{/gm)) push(o.shape, `${m[1]} ${m[2]}${remark(src, m.index!)}`, 60)
}
function ruby(src: string, o: Out): void {
  for (const m of src.matchAll(/^\s*(class|module|def)\s+([\w:.?!=]+)(?:\s*<\s*([\w:]+))?(\()?/gm)) push(o.shape, m[1] === 'def' ? `${m[2]}(${m[4] ? params(inside(src, m.index! + m[0].length - 1)) : ''})${remark(src, m.index!)}` : `${m[1]} ${m[2]}${m[3] ? ` < ${m[3]}` : ''}${remark(src, m.index!)}`, 60)
}
function php(src: string, o: Out): void {
  for (const m of src.matchAll(/^\s*(?:(?:abstract|final|public|static)\s+)*(class|interface|trait|function)\s+(\w+)\s*(\()?/gm)) push(o.shape, m[1] === 'function' ? `${m[2]}(${m[3] ? params(inside(src, m.index! + m[0].length - 1).replace(/\$/g, ''), 'last') : ''})${remark(src, m.index!)}` : `${m[1]} ${m[2]}${remark(src, m.index!)}`, 60)
}
function shell(src: string, o: Out): void {
  for (const m of src.matchAll(/^(?:function\s+)?([\w-]+)\s*\(\)\s*\{|^function\s+([\w-]+)/gm)) push(o.shape, `${m[1] ?? m[2]}()${remark(src, m.index!)}`, 40)
  for (const m of src.matchAll(/^\s*(--?[\w-]+(?:\s*\|\s*--?[\w-]+)*|[a-z][\w-]*)\)\s/gm)) push(o.cli, m[1].replace(/\s+/g, ''), 20)
}

/** A page's own words, for markup. */
function markup(src: string, o: Out): void {
  const title = /<title>([^<]{2,120})<\/title>/i.exec(src)?.[1]
  if (title) o.head = o.head || flat(title, 120)
  for (const m of src.matchAll(/<(?:h[1-4]|button|summary|legend|label)\b[^>]*>\s*([^<>{}\n]{3,70}?)\s*</gi)) push(o.says, flat(m[1], 60), 14)
}

/** The outline as lines, the most telling first. `text` must already have its secrets hidden or be passed through `hide` after. */
export function outline(path: string, text: string, maxChars = 5000): string {
  const src = text.length > 600_000 ? text.slice(0, 600_000) : text.replace(/\r\n?/g, '\n')
  const o = blank()
  const lang = languageOf(path)
  o.head = opening(src)
  let known = true
  if (lang === 'TypeScript' || lang === 'JavaScript') script(src, o)
  else if (lang === 'Vue' || lang === 'Svelte' || lang === 'Astro') { for (const m of src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) script(m[1].replace(/^[ \t]{2,4}/gm, ''), o); markup(src.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''), o) } else if (lang === 'Python') python(src, o)
  else if (lang === 'Go') go(src, o)
  else if (lang === 'Rust') rust(src, o)
  else if (lang === 'Java' || lang === 'Kotlin' || lang === 'C#' || lang === 'Scala' || lang === 'Swift' || lang === 'Dart') java(src, o)
  else if (lang === 'C' || lang === 'C++' || lang === 'Arduino') cish(src, o)
  else if (lang === 'Ruby') ruby(src, o)
  else if (lang === 'PHP') php(src, o)
  else if (lang === 'Shell') shell(src, o)
  else if (lang === 'HTML') markup(src, o)
  else if (lang === 'SQL' || lang === 'Prisma') { for (const m of src.matchAll(/^model\s+(\w+)\s*\{/gm)) push(o.tables, m[1], 40); for (const m of src.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(VIEW|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([\w.]+)/gi)) push(o.shape, `${m[1].toLowerCase()} ${m[2]}`, 40) } else known = false
  if (lang !== 'CSS' && lang !== 'HTML') offers(src, path, o)

  const lines: string[] = []
  if (o.head) lines.push(`about: ${o.head}`)
  const row = (label: string, list: string[], per: number) => { if (list.length <= 3 && list.join('; ').length < 150) { if (list.length) lines.push(`${label}: ${list.join('; ')}`) } else for (let i = 0; i < list.length; i += per) lines.push(`${i ? '  ' : `${label}: `}${list.slice(i, i + per).join('; ')}`) }
  row('routes', o.routes, 4)
  row('tools', o.tools, 1)
  row('commands', o.cli, 3)
  row('tables', o.tables, 1)
  row('left open', o.todo, 1)
  const says = o.says.filter((s) => !/[{}$=+\\]|&(?!amp;|nbsp;)/.test(s)).map((s) => s.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' '))
  if (says.length) lines.push(`on screen: ${says.map((s) => `“${s}”`).join(', ')}`)
  for (const s of o.shape) lines.push(`- ${s}`)
  if (o.inner.length) { const names = o.inner.map((s) => s.replace(/\s+\/\/ .*$/, '').replace(/\(.*$/, '')); lines.push(`inside: ${some(names, 24)}`) }
  // Nothing recognised: its first lines, as they are.
  if (lines.length === (o.head ? 1 : 0) && lang !== 'CSS') { const first = src.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*(import|from|using|#include|require)\b/.test(l)).slice(0, known ? 8 : 16).map((l) => l.slice(0, 140)); lines.push(...first.map((l) => `| ${l}`)) }

  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].length > 420 ? `${lines[i].slice(0, 419)}…` : lines[i]
    if (out.length + l.length + 1 > maxChars - 24) { out += `(${lines.length - i} more)\n`; break }
    out += `${l}\n`
  }
  return out.trimEnd()
}
export const baseName = (p: string) => posix.basename(p)
