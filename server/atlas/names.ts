// Which exported functions and classes no other file names, for JavaScript, TypeScript and Python. A file can be in
// use while the one function a feature is about is called by nobody but its test. Every word of every source file is
// counted once, by its hash, in the pass that measures, so this costs little even in a large repository. As with
// files, a doubt counts as a use: the same word anywhere else, in a string or a settings file too, is enough.
import { isTest } from './languages.ts'

/** An exported function or class nothing uses. */
export interface Idle {
  path: string
  name: string
  line: number
  /** its tests name it, nothing else does */
  tested?: boolean
  /** what else its file offers that is in use */
  beside: string[]
}

const JS = /^(TypeScript|JavaScript)$/
/** Letters, digits, `_`, `$`, and every byte of a letter outside ASCII. */
const WORD = new Uint8Array(256).map((_, c) => Number((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c >= 128))
const SPACE = 32, TAB = 9, NEWLINE = 10, HASH = 35, SLASH = 47, STAR = 42, BRACE = 123
const HASHED = new Set(['Python', 'Shell', 'Ruby', 'YAML', 'Elixir', 'R', 'Perl', 'Make', 'Docker', 'Nix', 'Terraform'])

/** After `export`: a function, a class, a constant that is one, or a list of names. Tried where the word stands, one after another. */
const JS_FUNCTION = /(?:default\s+)?(?:(?:async\s+)?function\*?\s+([\w$]+)|(?:abstract\s+)?class\s+([\w$]+)|const\s+([\w$]+)\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:function\b|<[^>\n]*>\s*\(|\([^\n]*(?:=>|[,({[]\s*\n)|\(\s*\n|[\w$]+\s*=>))/y
const JS_OTHER = /(?:const|let|var|enum)\s+([\w$]+)/y
const JS_LIST = /\{([^}]*)\}(?!\s*from\b)/y
const PY_DEF = /^(?:async[ \t]+)?def[ \t]+([A-Za-z]\w*)|^class[ \t]+([A-Za-z]\w*)[ \t]*(?:\([ \t]*(?:object)?[ \t]*\))?[ \t]*:/gm
/** Called by a framework, a runner or a loader, by its name. */
const HOOKS = /^(main|setup|teardown|register|init|default|handler|loader|action|config|metadata|run|start|stop|activate|deactivate|install|uninstall|upgrade|downgrade|apply|create_?app|make_?app|plugin|middleware|generate\w*Params|generateMetadata|getServerSideProps|getStaticProps|getStaticPaths|getInitialProps|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|pytest_\w+|on_\w+|visit_\w+|test\w*|bench\w*|do_[A-Z]+)$/
/** Put there for the tests: `setKeyFetcher`, `clearCache`. */
const SEAM = /^(?:set|clear|reset|inject|override|get|peek|drain|flush)[A-Z_]|(?:ForTests?|Testing)$|^_/
/** `paths.helpers.ts`: a file that may be there for the tests alone. */
const FOR_TESTS = /[/._-](?:helpers?|fixtures?|mocks?|factor(?:y|ies))[/.]/i

export interface Names {
  /** one file of code, as it is committed */
  code(path: string, language: string, text: string, body: Buffer): void
  /** a settings file: what it names is in use */
  settings(body: Buffer): void
  /** `told`: the files of which it can be said that nothing uses them. `off`: those in a folder kept for reference */
  done(told: (path: string) => boolean, off: (path: string) => boolean): Idle[]
}

const SLOTS = 1 << 19
/** The fields of a slot after its hash, side by side so that looking one up touches memory once. */
const OWNER = 1, OFTEN = 2
/** `aside`: whether a file may turn out to be kept for reference; that is known only when every import was followed. */
export function followNames(aside: (path: string) => boolean = () => false): Names {
  // Each word has one slot, found by its hash: the one file that names it (-1 for several), and how often that does.
  const slots = new Int32Array(SLOTS * 4)
  let words = 0, files = 0
  const offers: { path: string; id: number; name: string; at: number; line: number; allowed: number }[] = []
  const others: { path: string; name: string }[] = []
  /** looked through at the end, for the few names nothing else holds */
  const tests: string[] = []
  /** Files that may be there for reference: what an old copy names is not in use for that. */
  const copies: { path: string; text: string }[] = []

  const slot = (hash: number): number => {
    const h = hash || 1
    let i = (Math.imul(h, 0x9e3779b1) >>> 13) * 4
    while (slots[i] !== 0 && slots[i] !== h) i = (i + 4) & (SLOTS * 4 - 1)
    if (slots[i] === 0) { if (words > SLOTS * 0.7) return -1; slots[i] = h; words++ }
    return i
  }
  const hashOf = (word: string): number => { let h = 0x811c9dc5 | 0; for (const c of Buffer.from(word)) h = Math.imul(h ^ c, 0x01000193); return h }
  /** Every word of a file that is not in a comment of its own lines. A call that stands in a comment calls nothing. */
  function count(b: Buffer, id: number, language: string): void {
    const hashed = HASHED.has(language), end = b.length
    let fresh = true
    for (let i = 0; i < end; i++) {
      let c = b[i]
      if (WORD[c]) {
        const from = i
        let h = 0x811c9dc5 | 0
        while (i < end && WORD[c = b[i]]) { h = Math.imul(h ^ c, 0x01000193); i++ }
        fresh = false
        // Shorter names are never asked about.
        if (i - from > 3) {
          const s = slot(h)
          if (s >= 0) { const of = slots[s + OWNER]; if (of === 0) { slots[s + OWNER] = id; slots[s + OFTEN] = 1 } else if (of === id) slots[s + OFTEN]++; else if (of !== -1) slots[s + OWNER] = -1 }
        }
        if (i >= end) break
      }
      if (c === NEWLINE) fresh = true
      else if (fresh && c !== SPACE && c !== TAB) {
        fresh = c === BRACE // `{/* … */}` in a page's markup
        if (hashed ? c === HASH : c === SLASH && b[i + 1] === SLASH) { const to = b.indexOf(NEWLINE, i); i = to < 0 ? end : to - 1 } else if (!hashed && c === SLASH && b[i + 1] === STAR) { const to = b.indexOf('*/', i + 2); i = to < 0 ? end : to + 1 }
      }
    }
  }

  return {
    code(path, language, text, body) {
      if (isTest(path)) { tests.push(text); return }
      if (aside(path)) { copies.push({ path, text }); return }
      const id = ++files
      count(body, id, language)
      if (text.length > 600_000) return
      let at = 0, line = 1
      const lineOf = (i: number) => { for (let k = text.indexOf('\n', at); k >= 0 && k < i; k = text.indexOf('\n', k + 1)) { line++; at = k + 1 } return line }
      const found = new Map<string, (typeof offers)[number]>()
      const add = (name: string | undefined, i: number, dflt = false) => {
        if (!name || name.length < 4 || HOOKS.test(name)) return
        const had = found.get(name)
        if (had) had.allowed++ // another signature of the same function
        else if (!dflt) found.set(name, { path, id, name, at: i, line: lineOf(i), allowed: 1 })
      }
      if (JS.test(language)) {
        for (let i = text.startsWith('export ') ? 0 : text.indexOf('\nexport '); i >= 0; i = text.indexOf('\nexport ', i + 6)) {
          const from = i ? i + 1 : 0, next = from + 7
          const at = (re: RegExp) => { re.lastIndex = next; return re.exec(text) }
          const f = at(JS_FUNCTION)
          if (f) { add(f[1] ?? f[2] ?? f[3], from, f[0].startsWith('default')); continue }
          const o = at(JS_OTHER)
          if (o) { others.push({ path, name: o[1] }); continue }
          for (const part of at(JS_LIST)?.[1].split(',') ?? []) {
            const [name, as] = part.trim().split(/\s+as\s+/)
            if (!as && /^[\w$]{4,}$/.test(name) && !found.has(name) && new RegExp(`^(?:async\\s+)?(?:function\\*?|class)\\s+${name.replace(/\$/g, '\\$')}\\b`, 'm').test(text)) found.set(name, { path, id, name, at: from, line: 0, allowed: 2 })
          }
        }
      } else if (language === 'Python') {
        for (const m of text.matchAll(PY_DEF)) {
          // What a decorator takes in hand is called by whoever wrote the decorator.
          const before = text.slice(Math.max(0, m.index - 200), m.index).trimEnd(), last = before.slice(before.lastIndexOf('\n') + 1).trimStart()
          if ((last[0] === '@' || last === ')') && /(?:^|\n)@/.test(before)) continue
          add(m[1] ?? m[2], m.index)
        }
      }
      for (const o of found.values()) { if (!o.line) { const d = new RegExp(`(?:function\\*?|class)\\s+${o.name.replace(/\$/g, '\\$')}\\b`).exec(text); o.line = d ? text.slice(0, d.index).split('\n').length : 1 } offers.push(o) }
    },
    settings(body) { count(body, ++files, 'YAML') },
    done(told, off) {
      if (words > SLOTS * 0.7) return []
      const tested = (name: string) => tests.some((t) => t.includes(name))
      const inUse = copies.filter((x) => !off(x.path))
      const idle = offers.filter((o) => { const s = slot(hashOf(o.name)); return s >= 0 && slots[s + OWNER] === o.id && slots[s + OFTEN] <= o.allowed && !inUse.some((x) => x.text.includes(o.name)) })
      // Many of them: this is a library, or its functions are called in a way this does not know. A grown program has
      // its share of leftovers, so that is asked of the whole and of each folder, and not of a handful.
      const many = (n: number, of: number, share: number) => n > 5 && n > of * share
      if (many(idle.length, offers.length, 0.4)) return []
      const all = offers.filter((o) => told(o.path))
      let out = idle.filter((o) => told(o.path) && !((SEAM.test(o.name) || FOR_TESTS.test(o.path)) && tested(o.name)))
      if (!out.length || many(out.length, all.length, 0.2)) return []
      const folder = (o: { path: string }) => o.path.slice(0, o.path.lastIndexOf('/') + 1)
      const sum = (l: { path: string }[]) => { const n = new Map<string, number>(); for (const o of l) n.set(folder(o), (n.get(folder(o)) ?? 0) + 1); return n }
      const quiet = sum(out), has = sum(all)
      out = out.filter((o) => !many(quiet.get(folder(o))!, has.get(folder(o))!, 0.5))
      const gone = new Set(out.map((o) => `${o.path}\0${o.name}`))
      return out.slice(0, 120).map((o): Idle => ({
        path: o.path, name: o.name, line: o.line, ...(tested(o.name) ? { tested: true } : {}),
        beside: [...offers, ...others].filter((x) => x.path === o.path && !gone.has(`${x.path}\0${x.name}`)).map((x) => x.name).slice(0, 40),
      }))
    },
  }
}
