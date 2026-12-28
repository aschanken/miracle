// The Codex: markdown as a book prints it. Headings, emphasis, links, pictures, tables, nested and task lists,
// fenced code with its language coloured, quotes, callouts, footnotes, reference links, details, rules.
// It is pure (text in, HTML out, no DOM), so it runs the same in a test as in the reader.
// Everything a writer typed is escaped first; only what this file builds is ever markup.

export interface CodexHeading { level: number; text: string; id: string; slug: string }
export interface CodexOut { html: string; headings: CodexHeading[] }
export interface CodexLink { href: string; cls?: string; title?: string; blank?: boolean; /** drawn instead of a link: markup the caller built and answers for */ html?: string }
export interface CodexOpts {
  /** Where a link written in the text leads. Return null for a link that leads nowhere here. */
  link?: (href: string, text?: string) => CodexLink | null | undefined
  /** Something that is not a picture but is written like one (a recording, a paper): the markup to draw for it. */
  media?: (src: string, alt: string) => string | null | undefined
  /** `[[A note]]` and `[[A note|shown as]]` are links between notes (`a.wl[data-wl]`); the caller follows them. */
  wiki?: boolean
  /** `#word` in a sentence is a tag (`span.tag[data-tag]`). */
  tags?: boolean
  /** Headings carry no id and no anchor: for a message or a card, where many texts share the page. */
  plainHeadings?: boolean
  /** Where a picture is fetched from. Return null to show its caption instead of loading it. */
  image?: (src: string) => string | null | undefined
  /** A path written as `code` that is itself a document: make it a link. */
  code?: (text: string) => CodexLink | null | undefined
  /** Put before every heading id, when several texts share one page. */
  idPrefix?: string
  /** The first heading is the page's own title and is printed elsewhere. */
  dropTitle?: boolean
  /** Text that was never written as markdown (a turn of a session): tags a tool wrapped around it are dropped
   *  rather than shown, and a line set in by spaces is still a line, not code. */
  loose?: boolean
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

export function slugOf(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'section'
}
/** A URL a reader may be sent to. Anything that could run is refused. */
export function safeUrl(u: string): string | null {
  const t = u.trim()
  if (!t) return null
  if (/^(https?:|mailto:|tel:)/i.test(t)) return t
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return null
  return t
}

// ── code, coloured ──────────────────────────────────────────────────────────
const KW = {
  js: 'as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface is keyof let namespace new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield true false null undefined',
  py: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self',
  sh: 'if then else elif fi for in do done while until case esac function return exit export local readonly set unset source alias sudo cd echo',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
  rs: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while true false',
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace template public private protected virtual new delete this nullptr true false bool',
  sql: 'select from where and or not in is null as join left right inner outer full on group by order having limit offset insert into values update set delete create table index view virtual drop alter add column primary key foreign references unique default if exists begin commit rollback with union all distinct case when then else end like between asc desc using integer text real blob',
  yaml: 'true false null yes no on off',
}
const FAMILY: Record<string, { kw: string; hash?: boolean; slash?: boolean; dash?: boolean; ci?: boolean; keys?: boolean; vars?: boolean; tick?: boolean }> = {
  js: { kw: KW.js, slash: true, tick: true }, py: { kw: KW.py, hash: true }, sh: { kw: KW.sh, hash: true, vars: true }, go: { kw: KW.go, slash: true, tick: true },
  rs: { kw: KW.rs, slash: true }, c: { kw: KW.c, slash: true }, sql: { kw: KW.sql, dash: true, ci: true }, yaml: { kw: KW.yaml, hash: true, keys: true },
  json: { kw: 'true false null', keys: true, slash: true }, conf: { kw: KW.yaml, hash: true, keys: true },
}
const ALIAS: Record<string, string> = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', typescript: 'js', java: 'c', kotlin: 'c', swift: 'c', cpp: 'c', 'c++': 'c', h: 'c', cs: 'c', csharp: 'c', php: 'c', css: 'c', scss: 'c',
  python: 'py', rb: 'py', ruby: 'py', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', shellsession: 'sh', powershell: 'sh', ps1: 'sh', dockerfile: 'sh', makefile: 'sh', make: 'sh',
  golang: 'go', rust: 'rs', sqlite: 'sql', postgres: 'sql', psql: 'sql', yml: 'yaml', toml: 'conf', ini: 'conf', env: 'conf', properties: 'conf', service: 'conf', json5: 'json', jsonc: 'json', jsonl: 'json',
  html: 'xml', htm: 'xml', svg: 'xml', vue: 'xml', patch: 'diff',
}
const kwSets = new Map<string, Set<string>>()
const span = (c: string, s: string) => `<span class="tk-${c}">${esc(s)}</span>`

export function highlight(code: string, lang: string): string {
  const name = ALIAS[lang] ?? lang
  if (name === 'diff') {
    return code.split('\n').map((l) => (/^(\+\+\+|---|diff |index )/.test(l) ? span('p', l) : l.startsWith('@@') ? span('k', l) : l.startsWith('+') ? `<span class="tk-add">${esc(l)}</span>` : l.startsWith('-') ? `<span class="tk-del">${esc(l)}</span>` : esc(l))).join('\n')
  }
  if (name === 'xml') {
    return esc(code)
      .replace(/&lt;!--[\s\S]*?--&gt;/g, (m) => `<span class="tk-c">${m}</span>`)
      .replace(/(&lt;\/?)([A-Za-z][\w:.-]*)((?:(?!&gt;)[\s\S])*?)(\/?&gt;)/g, (_m, o: string, tag: string, attrs: string, c: string) =>
        `${o}<span class="tk-t">${tag}</span>${attrs.replace(/([\w:@.-]+)(=)(&quot;[\s\S]*?&quot;|'[^']*')/g, '<span class="tk-p">$1</span>$2<span class="tk-s">$3</span>')}${c}`)
  }
  const fam = FAMILY[name]
  if (!fam) return esc(code)
  let kws = kwSets.get(name)
  if (!kws) { kws = new Set(fam.kw.split(' ')); kwSets.set(name, kws) }
  const parts = [
    fam.slash ? '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/' : '', fam.hash ? '(?:^|(?<=\\s))#[^\\n]*' : '', fam.dash ? '--[^\\n]*' : '',
  ].filter(Boolean).join('|')
  const re = new RegExp(
    `(${parts || '(?!)'})` +                                              // 1 comment
    `|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'${fam.tick ? '|`(?:\\\\.|[^`\\\\])*`' : ''})` + // 2 string
    `|(\\$\\{?[A-Za-z_][\\w]*\\}?|\\$\\d)` +                             // 3 variable
    `|(\\b0x[\\da-fA-F]+\\b|\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b)` + // 4 number
    `|([A-Za-z_$][\\w$-]*)`,                                              // 5 word
    'gm')
  let out = ''
  let last = 0
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (!m[0]) { re.lastIndex++; continue }
    out += esc(code.slice(last, m.index))
    const rest = code.slice(m.index + m[0].length)
    if (m[1]) out += span('c', m[1])
    else if (m[2]) out += span(fam.keys && /^\s*:/.test(rest) ? 'p' : 's', m[2])
    else if (m[3]) out += fam.vars ? span('v', m[3]) : esc(m[3])
    else if (m[4]) out += span('n', m[4])
    else {
      const w = m[5]
      const before = code.slice(Math.max(0, code.lastIndexOf('\n', m.index - 1) + 1), m.index)
      if (fam.keys && name !== 'json' && /^[\s-]*$/.test(before) && /^\s*[:=]/.test(rest)) out += span('p', w)
      else if (kws.has(fam.ci ? w.toLowerCase() : w)) out += span('k', w)
      else if (/^\(/.test(rest) && name !== 'sh') out += span('f', w)
      else if (name === 'sh' && /^\s*$/.test(before.replace(/^.*[|;&]\s*|^\s*(sudo|\$)\s+/, ''))) out += span('f', w)
      else if (/^[A-Z][a-z]/.test(w) && (name === 'js' || name === 'rs' || name === 'go' || name === 'c')) out += span('t', w)
      else out += esc(w)
    }
    last = m.index + m[0].length
  }
  return out + esc(code.slice(last))
}

// ── the words inside a line ─────────────────────────────────────────────────
interface Env {
  opts: CodexOpts
  refs: Map<string, { href: string; title?: string }>
  notes: Map<string, string[]>
  noteOrder: string[]
  headings: CodexHeading[]
  slugs: Map<string, number>
  /** headings written with #, counted the way the index counts them */
  atx: number
  other: number
  kept: string[]
  droppedTitle: boolean
}
const HELD = /\u0000(\d+)\u0000/g
const SAFE_TAGS = new Set(['b', 'i', 'em', 'strong', 'u', 's', 'del', 'ins', 'mark', 'kbd', 'sub', 'sup', 'small', 'code', 'abbr', 'cite', 'q', 'var', 'samp'])
const LAYOUT_TAGS = new Set(['div', 'span', 'p', 'center', 'picture', 'source', 'section', 'article', 'font', 'details', 'summary', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'blockquote', 'pre', 'figure', 'figcaption', 'nobr', 'wbr', 'a', 'img'])

function anchor(env: Env, href: string, inner: string, title?: string): string {
  const raw = unesc(href)
  const to = env.opts.link ? env.opts.link(raw, unesc(inner.replace(/<[^>]+>/g, ''))) : undefined
  if (to?.html) return to.html
  if (to === null) return `<span class="dead-link" title="${esc(raw)} is not in the library">${inner}</span>`
  if (to) return `<a href="${esc(to.href)}"${to.cls ? ` class="${esc(to.cls)}"` : ''}${to.blank ? ' target="_blank" rel="noreferrer noopener"' : ''}${to.title ?? title ? ` title="${esc(to.title ?? title!)}"` : ''}>${inner}</a>`
  const safe = safeUrl(raw)
  if (!safe) return inner
  const out = /^https?:/i.test(safe)
  return `<a href="${esc(safe)}"${out ? ' class="ext" target="_blank" rel="noreferrer noopener"' : ''}${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`
}
function picture(env: Env, src: string, alt: string, title?: string): string {
  const raw = unesc(src)
  const other = env.opts.media?.(raw, alt)
  if (other) return other
  const url = env.opts.image ? env.opts.image(raw) : (/^(https?:)?\/\//i.test(raw) ? null : safeUrl(raw))
  const cap = esc(alt || title || '')
  if (url) return `<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async"${title ? ` title="${esc(title)}"` : ''} />`
  // A picture kept on another site is not fetched until the reader asks for it.
  if (/^https?:\/\//i.test(raw)) return `<span class="far-picture" data-src="${esc(raw)}" data-alt="${esc(alt)}" role="button" tabindex="0"><i>picture kept elsewhere</i>${cap ? ` <b>${cap}</b>` : ''} <u>show it</u></span>`
  return `<span class="far-picture missing"><i>picture</i>${cap ? ` <b>${cap}</b>` : ''}</span>`
}

function inline(src: string, env: Env, depth = 0): string {
  const keep = (html: string) => `\u0000${env.kept.push(html) - 1}\u0000`
  let s = src
  // code first: nothing inside it is anything but itself
  s = s.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (_m, _t: string, c: string) => {
    const text = c.replace(/\n/g, ' ').replace(/^ (.*\S.*) $/, '$1')
    const to = env.opts.code?.(text)
    const code = `<code>${esc(text)}</code>`
    return keep(to ? `<a href="${esc(to.href)}" class="${esc(to.cls ?? 'doclink')}"${to.title ? ` title="${esc(to.title)}"` : ''}>${code}</a>` : code)
  })
  s = s.replace(/\\([!-/:-@[-`{-~])/g, (_m, c: string) => keep(esc(c)))
  if (env.opts.wiki) s = s.replace(/\[\[([^\]\n|]{1,120})(?:\|([^\]\n]+))?\]\]/g, (_m, to: string, label?: string) => keep(`<a href="#" class="wl" data-wl="${esc(to.trim())}">${esc((label ?? to).trim())}</a>`))
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  // <https://…> and the few tags a writer may use by hand; any other tag is shown as it was typed
  s = s.replace(/<((?:https?:\/\/|mailto:)[^\s>]+)>/gi, (_m, u: string) => keep(anchor(env, u, esc(u.replace(/^mailto:/i, '')))))
  s = s.replace(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g, (m, close: string, tag: string, attrs: string) => {
    const t = tag.toLowerCase()
    if (t === 'br') return keep('<br />')
    if (SAFE_TAGS.has(t)) return keep(`<${close}${t}>`)
    if (t === 'img' && !close) {
      const a = (n: string) => new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs)
      const pick = (n: string) => { const x = a(n); return x ? (x[1] ?? x[2] ?? x[3] ?? '') : '' }
      return pick('src') ? keep(picture(env, pick('src'), pick('alt'), pick('title') || undefined)) : ''
    }
    if (t === 'a') {
      if (close) return '\u0001/a\u0001'
      const h = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs)
      return `\u0001a ${keep(h ? (h[1] ?? h[2] ?? h[3] ?? '') : '')}\u0001`
    }
    return LAYOUT_TAGS.has(t) || env.opts.loose ? '' : m
  })
  s = s.replace(/\u0001a \u0000(\d+)\u0000\u0001([\s\S]*?)\u0001\/a\u0001/g, (_m, i: string, text: string) => keep(anchor(env, env.kept[+i], inline(text, env, depth + 1))))
  s = s.replace(/\u0001[^\u0001]*\u0001/g, '')
  // pictures, then links (a picture may be the words of a link)
  const TARGET = '\\(\\s*(<[^>\\n]*>|[^\\s()]*(?:\\([^\\s()]*\\)[^\\s()]*)*)(?:\\s+(?:"([^"]*)"|\'([^\']*)\'|\\(([^)]*)\\)))?\\s*\\)'
  s = s.replace(new RegExp(`!\\[([^\\]]*)\\]${TARGET}`, 'g'), (_m, alt: string, u: string, t1?: string, t2?: string, t3?: string) => keep(picture(env, u.replace(/^<|>$/g, ''), alt, t1 ?? t2 ?? t3)))
  s = s.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (m, alt: string, ref: string) => { const r = env.refs.get((ref || alt).toLowerCase()); return r ? keep(picture(env, r.href, alt, r.title)) : m })
  if (depth < 3) {
    const TEXT = '\\[((?:[^\\[\\]]|\\[[^\\[\\]]*\\])+)\\]'
    s = s.replace(new RegExp(`${TEXT}${TARGET}`, 'g'), (_m, text: string, u: string, t1?: string, t2?: string, t3?: string) => keep(anchor(env, u.replace(/^<|>$/g, ''), inline(text, env, depth + 1), t1 ?? t2 ?? t3)))
    s = s.replace(/\[\^([^\]\s]+)\]/g, (m, label: string) => {
      if (!env.notes.has(label)) return m
      if (!env.noteOrder.includes(label)) env.noteOrder.push(label)
      const n = env.noteOrder.indexOf(label) + 1
      const p = env.opts.idPrefix ?? ''
      return keep(`<sup class="fn-ref"><a href="#${p}fn-${n}" id="${p}fnref-${n}" data-fn="${n}">${n}</a></sup>`)
    })
    s = s.replace(new RegExp(`${TEXT}\\[([^\\]]*)\\]`, 'g'), (m, text: string, ref: string) => { const r = env.refs.get((ref || text).toLowerCase()); return r ? keep(anchor(env, r.href, inline(text, env, depth + 1), r.title)) : m })
    s = s.replace(/\[([^\[\]]+)\](?![[(:])/g, (m, text: string) => { const r = env.refs.get(text.toLowerCase()); return r ? keep(anchor(env, r.href, inline(text, env, depth + 1), r.title)) : m })
    s = s.replace(/(^|[\s(>（「*_])((?:https?:\/\/|www\.)[^\s<>\u0000]+)/g, (_m, pre: string, all: string) => {
      // The full stop after an address is the sentence's; a closing bracket is the address's only if it opened inside it.
      let u = all
      for (;;) {
        const cut = /[.,;:!?'"*_\]]$/.test(u) || (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0))
        if (!cut || u.length < 9) break
        u = u.slice(0, -1)
      }
      return pre + keep(anchor(env, u.startsWith('www.') ? `https://${u}` : u, esc(u))) + all.slice(u.length)
    })
  }
  if (env.opts.tags) s = s.replace(/(^|[\s(])#([\p{L}][\p{L}\p{N}_-]{0,40})/gu, (_m, pre: string, tag: string) => pre + keep(`<span class="tag" data-tag="${esc(tag)}">#${esc(tag)}</span>`))
  s = esc(s)
  s = s
    .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w\\])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\\])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w\\])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/==(?=\S)([^=\n]*?\S)==/g, '<mark>$1</mark>')
    .replace(/( {2,}|\\)\n/g, '<br />\n')
  return s.replace(HELD, (_m, i: string) => env.kept[+i]).replace(HELD, (_m, i: string) => env.kept[+i])
}

// ── the shape of a page ─────────────────────────────────────────────────────
const RE = {
  fence: /^ {0,3}(`{3,}|~{3,})\s*([^`]*?)\s*$/,
  atx: /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  quote: /^ {0,3}>/,
  item: /^( *)([-*+]|\d{1,9}[.)])( +|$)/,
  delim: /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/,
  setext: /^ {0,3}(=+|-+)[ \t]*$/,
  callout: /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|DANGER)\][ \t]*(.*)$/i,
  footnote: /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/,
  ref: /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*<?(\S+?)>?(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/,
}
const blank = (l: string | undefined) => l === undefined || !l.trim()
const indentOf = (l: string) => /^ */.exec(l)![0].length
const CALLOUT_WORD: Record<string, string> = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution', info: 'Note', danger: 'Caution' }

/** Cells of one table row. A pipe inside `code` or after a backslash is part of the cell. */
function cells(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let tick = 0
  const t = line.trim().replace(/^\|/, '')
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]
    if (ch === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue }
    if (ch === '`') { let n = 1; while (t[i + n] === '`') n++; if (!tick) { if (t.indexOf('`'.repeat(n), i + n) >= 0) tick = n } else if (tick === n) tick = 0; cur += '`'.repeat(n); i += n - 1; continue }
    if (ch === '|' && !tick) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim() || !t.endsWith('|')) out.push(cur.trim())
  return out
}

function startsBlock(l: string, next: string | undefined): boolean {
  return RE.fence.test(l) || RE.atx.test(l.trimStart()) && indentOf(l) < 4 || RE.hr.test(l) || RE.quote.test(l) || /^ {0,3}([-*+]|1[.)]) +\S/.test(l) || /^ {0,3}<(details|\/details)\b/i.test(l)
    || (l.includes('|') && next !== undefined && RE.delim.test(next) && next.includes('-'))
}

function heading(env: Env, level: number, text: string, atx: boolean): string {
  const inner = inline(text, env)
  const plain = unesc(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
  const n = atx ? env.atx++ : -1
  if (env.opts.dropTitle && !env.droppedTitle && env.headings.length === 0 && n <= 0) { env.droppedTitle = true; if (level === 1) return '' }
  const base = slugOf(plain)
  const seen = env.slugs.get(base) ?? 0
  env.slugs.set(base, seen + 1)
  const slug = seen ? `${base}-${seen + 1}` : base
  const id = `${env.opts.idPrefix ?? ''}${atx ? `h-${n}` : `hx-${env.other++}`}`
  env.headings.push({ level, text: plain, id, slug })
  if (env.opts.plainHeadings) return `<h${level}>${inner}</h${level}>`
  return `<h${level} id="${id}" data-slug="${esc(slug)}"><a class="anchor" href="#${esc(slug)}" aria-label="Link to this heading" tabindex="-1">§</a>${inner}</h${level}>`
}

function codeBlock(code: string, info: string): string {
  const lang = (info.split(/[\s{,]/)[0] ?? '').toLowerCase().replace(/^\./, '')
  const title = /title="?([^"}\s]+)"?/.exec(info)?.[1]
  const label = title ?? (lang === 'mermaid' ? 'diagram · mermaid' : lang)
  return `<figure class="code${label ? '' : ' bare'}${lang ? ` lang-${esc(lang.replace(/[^\w+-]/g, ''))}` : ''}"><figcaption><span>${esc(label)}</span><button type="button" class="copy" data-copy aria-label="Copy this code">copy</button></figcaption><pre><code>${highlight(code, lang)}</code></pre></figure>`
}

function blocks(lines: string[], env: Env, depth: number, tight = false): string {
  const out: string[] = []
  let i = 0
  const n = lines.length
  while (i < n) {
    const l = lines[i]
    if (blank(l)) { i++; continue }
    // fenced code
    const f = RE.fence.exec(l)
    if (f) {
      const ch = f[1][0], len = f[1].length, ind = indentOf(l)
      const buf: string[] = []
      i++
      while (i < n && !(new RegExp(`^ {0,3}\\${ch}{${len},}[ \\t]*$`).test(lines[i]))) { buf.push(lines[i].slice(Math.min(ind, indentOf(lines[i])))); i++ }
      i++
      out.push(codeBlock(buf.join('\n'), f[2])); continue
    }
    // $$ … $$ is shown as it was written
    if (/^ {0,3}\$\$[ \t]*$/.test(l)) {
      const buf: string[] = []
      i++
      while (i < n && !/^ {0,3}\$\$[ \t]*$/.test(lines[i])) buf.push(lines[i++])
      i++
      out.push(`<pre class="math"><code>${esc(buf.join('\n'))}</code></pre>`); continue
    }
    const trimmed = l.trimStart()
    const h = RE.atx.exec(trimmed)
    if (h && (depth > 0 ? indentOf(l) < 4 : true) && (h[2] !== undefined || trimmed.replace(/#/g, '').trim() === '')) {
      if (h[2]?.trim()) out.push(heading(env, h[1].length, h[2].trim(), depth === 0))
      i++; continue
    }
    if (RE.hr.test(l)) { out.push('<hr />'); i++; continue }
    // comments, and the one block of HTML that earns its keep: <details>
    if (/^ {0,3}<!--/.test(l)) { while (i < n && !lines[i].includes('-->')) i++; i++; continue }
    if (/^ {0,3}<details\b/i.test(l)) {
      const buf: string[] = []
      let open = 0
      for (; i < n; i++) {
        open += (lines[i].match(/<details\b/gi) ?? []).length - (lines[i].match(/<\/details>/gi) ?? []).length
        buf.push(lines[i])
        if (open <= 0) { i++; break }
      }
      const all = buf.join('\n').replace(/^\s*<details\b[^>]*>/i, '').replace(/<\/details>\s*$/i, '')
      const sum = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(all)
      const isOpen = /^\s*<details\b[^>]*\bopen\b/i.test(buf[0])
      out.push(`<details${isOpen ? ' open' : ''}><summary>${inline(sum ? sum[1].trim() : 'Details', env)}</summary>${blocks(all.replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/i, '').split('\n'), env, depth + 1)}</details>`)
      continue
    }
    // footnotes and reference links were gathered before the page was read; their lines are not printed
    if (RE.footnote.test(l)) { i++; while (i < n && (blank(lines[i]) ? !blank(lines[i + 1]) && indentOf(lines[i + 1]) >= 2 : indentOf(lines[i]) >= 2)) i++; continue }
    if (RE.ref.test(l) && env.refs.has(RE.ref.exec(l)![1].toLowerCase())) { i++; continue }
    // a quote, or a callout
    if (RE.quote.test(l)) {
      const buf: string[] = []
      while (i < n && (RE.quote.test(lines[i]) || (!blank(lines[i]) && buf.length > 0 && !blank(buf[buf.length - 1]) && !startsBlock(lines[i], lines[i + 1])))) { buf.push(lines[i].replace(/^ {0,3}> ?/, '')); i++ }
      const c = RE.callout.exec(buf[0] ?? '')
      if (c) {
        const kind = c[1].toLowerCase()
        out.push(`<aside class="callout c-${kind === 'info' ? 'note' : kind === 'danger' ? 'caution' : kind}"><b class="callout-t">${inline(c[2].trim() || CALLOUT_WORD[kind], env)}</b>${blocks(buf.slice(1), env, depth + 1)}</aside>`)
      } else out.push(`<blockquote>${blocks(buf, env, depth + 1)}</blockquote>`)
      continue
    }
    // a list
    const it = RE.item.exec(l)
    if (it && (it[3] || true) && indentOf(l) < (depth === 0 ? 4 : 99)) {
      const base = it[1].length
      const ordered = /\d/.test(it[2])
      const start = ordered ? parseInt(it[2], 10) : 1
      const items: { lines: string[] }[] = []
      let loose = false
      while (i < n) {
        const m = RE.item.exec(lines[i])
        if (!m || m[1].length < base || m[1].length > base + 1 || /\d/.test(m[2]) !== ordered || RE.hr.test(lines[i])) break
        const offset = m[1].length + m[2].length + (m[3].length >= 1 && m[3].length <= 4 ? m[3].length : 1)
        const need = Math.min(offset, base + 2)
        const buf = [lines[i].slice(offset)]
        i++
        while (i < n) {
          const x = lines[i]
          if (blank(x)) {
            let j = i
            while (j < n && blank(lines[j])) j++
            if (j >= n || indentOf(lines[j]) < need) break
            buf.push(''); i++; continue
          }
          const ind = indentOf(x)
          if (ind >= need) { buf.push(x.slice(Math.min(ind, offset))); i++; continue }
          if (RE.item.test(x) || startsBlock(x, lines[i + 1])) break
          if (blank(buf[buf.length - 1])) break
          buf.push(x.trim()); i++
        }
        items.push({ lines: buf })
        let j = i
        while (j < n && blank(lines[j])) j++
        if (j > i) {
          const m2 = j < n ? RE.item.exec(lines[j]) : null
          if (m2 && m2[1].length >= base && m2[1].length <= base + 1 && /\d/.test(m2[2]) === ordered && !RE.hr.test(lines[j])) { loose = true; i = j } else break
        }
      }
      if (items.some((x) => x.lines.some((y, k) => blank(y) && k < x.lines.length - 1 && !blank(x.lines[k + 1]) && !RE.item.test(x.lines[k + 1]) && !RE.fence.test(x.lines[k + 1])))) loose = true
      const html = items.map((x) => {
        const box = /^\[([ xX])\](?:\s+|$)/.exec(x.lines[0])
        const body = box ? [x.lines[0].slice(box[0].length), ...x.lines.slice(1)] : x.lines
        const inner = blocks(body, env, depth + 1, !loose)
        return box ? `<li class="task${box[1] !== ' ' ? ' done' : ''}"><i class="box" aria-hidden="true"></i><span class="sr">${box[1] !== ' ' ? 'done: ' : 'to do: '}</span>${inner}</li>` : `<li>${inner}</li>`
      }).join('')
      const hasTasks = html.includes('<li class="task')
      out.push(ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${html}</ol>` : `<ul${hasTasks ? ' class="tasks"' : ''}>${html}</ul>`)
      continue
    }
    // a table
    if (l.includes('|') && i + 1 < n && RE.delim.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(l)
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : ''))
      if (align.length >= head.length || head.length === align.length) {
        i += 2
        const rows: string[][] = []
        while (i < n && !blank(lines[i]) && lines[i].includes('|') && !RE.fence.test(lines[i])) { rows.push(cells(lines[i])); i++ }
        const cols = head.length
        const fit = (r: string[]) => (r.length > cols ? [...r.slice(0, cols - 1), r.slice(cols - 1).join(' | ')] : [...r, ...Array(cols - r.length).fill('')])
        const at = (k: number) => (align[k] ? ` style="text-align:${align[k]}"` : '')
        out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c, k) => `<th${at(k)}>${inline(c, env)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${fit(r).map((c, k) => `<td${at(k)}>${inline(c, env)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
        continue
      }
    }
    // code set in by four spaces, where nothing above it is a paragraph
    if (depth === 0 && !env.opts.loose && indentOf(l) >= 4 && blank(lines[i - 1]) && !RE.atx.test(trimmed)) {
      const buf: string[] = []
      while (i < n && (blank(lines[i]) || indentOf(lines[i]) >= 4)) { buf.push(lines[i].slice(4)); i++ }
      while (buf.length && blank(buf[buf.length - 1])) buf.pop()
      out.push(codeBlock(buf.join('\n'), '')); continue
    }
    // a paragraph, or a heading underlined with === or ---
    const para: string[] = [l.trim().replace(/^<\/?(p|div|center)\b[^>]*>\s*$/i, '')]
    i++
    let setext = 0
    while (i < n && !blank(lines[i])) {
      if (RE.setext.test(lines[i]) && para.join('').trim()) { setext = lines[i].trim()[0] === '=' ? 1 : 2; i++; break }
      if (startsBlock(lines[i], lines[i + 1])) break
      para.push(lines[i].replace(/^ +/, '')); i++
    }
    const text = para.join('\n').trim()
    if (!text) continue
    if (setext) { out.push(heading(env, setext, text.replace(/\n/g, ' '), false)); continue }
    const html = inline(text, env)
    if (!html.trim()) continue
    out.push(tight ? html : (/^(<img [^>]*>\s*)+$/.test(html) ? `<p class="figure">${html}</p>` : `<p>${html}</p>`))
  }
  return out.join(tight ? '\n' : '')
}

export function renderCodex(src: string, opts: CodexOpts = {}): CodexOut {
  const lines = (src ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
  const env: Env = { opts, refs: new Map(), notes: new Map(), noteOrder: [], headings: [], slugs: new Map(), atx: 0, other: 0, kept: [], droppedTitle: false }
  // Before the page is read: the footnotes and the reference links it will call on, wherever they were written.
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const f = RE.fence.exec(lines[i])
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence && !f[2]) fence = null; continue }
    if (fence) continue
    const fn = RE.footnote.exec(lines[i])
    if (fn) {
      const buf = [fn[2]]
      let j = i + 1
      while (j < lines.length && (blank(lines[j]) ? !blank(lines[j + 1]) && indentOf(lines[j + 1]) >= 2 : indentOf(lines[j]) >= 2)) { buf.push(lines[j].replace(/^ {1,4}/, '')); j++ }
      env.notes.set(fn[1], buf)
      continue
    }
    const r = RE.ref.exec(lines[i])
    if (r && !env.refs.has(r[1].toLowerCase())) env.refs.set(r[1].toLowerCase(), { href: r[2], title: r[3] ?? r[4] ?? r[5] })
  }
  if (opts.loose) {
    // Words that were set in under a wrapper are still a paragraph or a list: each run of lines loses the indent it shares.
    let inFence = false
    // A line that is only a wrapper's tag was never part of the words: it parts them, like an empty line.
    for (let i = 0; i < lines.length; i++) {
      if (RE.fence.test(lines[i])) inFence = !inFence
      else if (!inFence && /^\s*<\/?[a-zA-Z][\w-]*(\s[^<>]*)?>\s*$/.test(lines[i]) && !/^\s*<\/?(details|summary|br|img)\b/i.test(lines[i])) lines[i] = ''
    }
    inFence = false
    for (let i = 0; i < lines.length;) {
      if (RE.fence.test(lines[i])) { inFence = !inFence; i++; continue }
      if (inFence || blank(lines[i])) { i++; continue }
      let j = i
      while (j < lines.length && !blank(lines[j]) && !RE.fence.test(lines[j])) j++
      const cut = Math.min(...lines.slice(i, j).map(indentOf))
      if (cut > 0) for (let k = i; k < j; k++) lines[k] = lines[k].slice(cut)
      i = j
    }
  }
  let html = blocks(lines, env, 0)
  if (env.noteOrder.length) {
    const p = opts.idPrefix ?? ''
    // A footnote may call on another; they are printed in the order they were first called.
    let printed = 0
    let list = ''
    while (printed < env.noteOrder.length) {
      const label = env.noteOrder[printed++]
      const body = blocks(env.notes.get(label) ?? [], env, 1)
      const back = ` <a href="#${p}fnref-${printed}" class="fn-back" aria-label="Back to the text">↩</a>`
      list += `<li id="${p}fn-${printed}">${body.endsWith('</p>') ? body.slice(0, -4) + back + '</p>' : body + back}</li>`
    }
    html += `<section class="footnotes" aria-label="Footnotes"><ol>${list}</ol></section>`
  }
  return { html, headings: env.headings }
}

// ── other hands: reStructuredText and sessions ──────────────────────────────
/** reStructuredText said as markdown, well enough to be read: headings, code, notes, links, pictures. */
export function rstToMarkdown(src: string): string {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  const levels = new Map<string, number>()
  const adorn = /^([=\-~`:#"^_*+<>])\1{2,}\s*$/
  const words = (s: string) => s
    .replace(/``([^`]+)``/g, '`$1`')
    .replace(/`([^`<]+?)\s*<([^>]+)>`__?/g, '[$1]($2)')
    .replace(/:[a-z:]+:`([^`<]+?)(?:\s*<[^>]+>)?`/g, '`$1`')
    .replace(/(^|\s)\|([^|\s][^|]*)\|/g, '$1$2')
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], next = lines[i + 1] ?? ''
    if (l.trim() && !adorn.test(l.trim()) && adorn.test(next) && next.trim().length >= l.trim().length) {
      const over = i > 0 && adorn.test(lines[i - 1]) && lines[i - 1].trim()[0] === next.trim()[0]
      if (over && out.length && adorn.test(out[out.length - 1])) out.pop()
      const key = `${over ? 'o' : 'u'}:${next.trim()[0]}`
      if (!levels.has(key)) levels.set(key, Math.min(levels.size + 1, 6))
      out.push('', `${'#'.repeat(levels.get(key)!)} ${l.trim()}`, '')
      i++; continue
    }
    const dir = /^(\s*)\.\. ([\w-]+)::\s*(.*)$/.exec(l)
    const literal = !dir && /::\s*$/.test(l) && !l.trim().startsWith('..')
    if (dir || literal) {
      const base = dir ? dir[1].length : indentOf(l)
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && (blank(lines[j]) || indentOf(lines[j]) > base)) { body.push(lines[j]); j++ }
      while (body.length && blank(body[body.length - 1])) body.pop()
      const opts = body.filter((b) => /^\s+:[\w-]+:/.test(b))
      const text = body.filter((b) => !/^\s+:[\w-]+:/.test(b))
      while (text.length && blank(text[0])) text.shift()
      const cut = Math.min(...text.filter((b) => !blank(b)).map(indentOf), 99)
      const plain = text.map((b) => b.slice(Math.min(cut, b.length)))
      const name = dir?.[2].toLowerCase() ?? ''
      if (literal) { const lead = l.replace(/::\s*$/, l.trim() === '::' ? '' : ':'); if (lead.trim()) out.push(words(lead)); out.push('', '```', ...plain, '```', '') }
      else if (['code-block', 'code', 'sourcecode', 'parsed-literal', 'literalinclude', 'highlight'].includes(name)) out.push('', '```' + dir![3].trim(), ...plain, '```', '')
      else if (['note', 'tip', 'hint', 'important', 'warning', 'caution', 'attention', 'danger', 'error', 'seealso', 'admonition', 'versionadded', 'versionchanged', 'deprecated'].includes(name)) {
        const kind = ['warning', 'attention', 'deprecated'].includes(name) ? 'WARNING' : ['caution', 'danger', 'error'].includes(name) ? 'CAUTION' : ['tip', 'hint'].includes(name) ? 'TIP' : name === 'important' ? 'IMPORTANT' : 'NOTE'
        const head = ['admonition', 'versionadded', 'versionchanged', 'deprecated', 'seealso'].includes(name) ? `${name === 'admonition' ? '' : name.replace('version', 'version ') + ' '}${dir![3]}`.trim() : ''
        out.push('', `> [!${kind}] ${head}`, ...[...(head || !dir![3] ? [] : [dir![3]]), ...plain].map((b) => `> ${words(b)}`), '')
      } else if (name === 'image' || name === 'figure') {
        const alt = opts.map((o) => /:alt:\s*(.*)/.exec(o)?.[1]).find(Boolean) ?? ''
        out.push('', `![${alt}](${dir![3].trim()})`, ...plain.map(words), '')
      } else if (name === 'toctree' || name === 'contents' || name === 'include' || name === 'raw') { /* nothing a reader needs */ }
      else out.push(...plain.map(words))
      i = j - 1; continue
    }
    if (/^\s*\.\. _[^:]+:\s*\S*$/.test(l) || /^\s*\.\.\s*$/.test(l) || /^\s*\.\. [^[_]/.test(l) && !/::/.test(l)) continue
    if (adorn.test(l.trim()) && blank(next)) { out.push('---'); continue }
    out.push(words(l))
  }
  return out.join('\n')
}

export interface Turn { n: number; who: 'user' | 'assistant'; text: string }
/** A session as the index keeps it ("## Turn 3 — User") taken apart into its turns again. */
export function splitTurns(body: string): Turn[] {
  const out: Turn[] = []
  const re = /^## Turn (\d+) — (User|Assistant)[ \t]*$/gm
  let m: RegExpExecArray | null
  let last: { n: number; who: Turn['who']; from: number } | null = null
  while ((m = re.exec(body)) !== null) {
    if (last) out.push({ n: last.n, who: last.who, text: body.slice(last.from, m.index).trim() })
    last = { n: +m[1], who: m[2] === 'User' ? 'user' : 'assistant', from: m.index + m[0].length }
  }
  if (last) out.push({ n: last.n, who: last.who, text: body.slice(last.from).trim() })
  return out
}
/** What tools wrap around a person's words in a session is folded away, so the words can be read. */
export function foldWrappers(text: string): string {
  return text.replace(/<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|task-notification|command-message|command-args|command-name)\b[^>]*>([\s\S]*?)<\/\1>/g, (_m, tag: string, inner: string) => {
    const t = inner.trim()
    if (!t) return ''
    if (tag === 'command-name') return `\n\n\`${t}\`\n\n`
    return `\n\n<details><summary>${tag.replace(/-/g, ' ')}</summary>\n\n~~~~\n${t}\n~~~~\n\n</details>\n\n`
  })
}

/** A search snippet or a line of markdown as plain words; <mark> is kept. */
export function plainSnippet(s: string): string {
  return esc(s.replace(/<(?!\/?mark>)/g, '\u0001'))
    .replace(/&lt;(\/?)mark&gt;/g, '<$1mark>').replace(/\u0001/g, '&lt;')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)#{1,6}\s+/g, '$1').replace(/(\*\*|__|~~|`+)/g, '').replace(/(^|\s)[|>]+(?=\s|$)/g, '$1').replace(/\|/g, ' · ').replace(/(\s·\s)+/g, ' · ').replace(/\s+/g, ' ').trim()
}
