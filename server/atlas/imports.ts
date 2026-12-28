// Which source files nothing else in the repository uses, for JavaScript, TypeScript and Python. A wrong "nobody uses
// this" is far worse than a missed one, so every doubt counts as a use: any import that could mean the file, its name
// in a string or a settings file, a folder that is loaded by name, an entry point. When a repository still seems to be
// full of unused files, it loads them in a way this does not know, and nothing is said at all.
import { posix } from 'node:path'
import { isTest } from './languages.ts'

/** Data and shaders: they start and import none of our files, and can be very long. */
const NAMES_NOTHING = new Set(['CSS', 'SQL', 'GLSL', 'WGSL', 'HLSL', 'OpenSCAD', 'GraphQL', 'Prisma'])
const JS = new Set(['TypeScript', 'JavaScript', 'Vue', 'Svelte', 'Astro'])
/** Languages whose imports are followed. */
export const follows = (language: string): boolean => JS.has(language) || language === 'Python'

/** Started by a person, a tool or a framework, so nothing needs to import it. */
const DOOR = /^(index|main|app|cli|server|client|setup|conftest|manage|wsgi|asgi|fabfile|noxfile|tasks|gulpfile|gruntfile|sw|service-?worker|.*worker|preload|background|content|popup|entry.*|bootstrap|start|run|mod|lib|globals?|env|types?|typings|constants?|version|__\w+__|_app|_document|_error|page|layout|route|loading|error|not-found|template|default|middleware|proxy|instrumentation|\+.*)$/i
const TOOLING = /\.(config|conf|setup|stories|story|bench|worker|sw|cy|e2e|mock|polyfill|d)$|^\.|(^|[-_.])(config|settings?|polyfills?)$/i
const LOOSE_DIRS = /(^|\/)(scripts?|bin|tools?|tooling|hack|ci|benchmarks?|bench|perf[\w-]*|migrations?|versions|alembic|public|static|assets|\.[^/]+|examples?|demos?|samples?|playgrounds?|docs?|website|commands?|management|plugins?|extensions?|addons?|skills?|contrib|templates?|templatetags|locales?|i18n|lang|stubs|patches|build|config|themes?|dev-docs)\//i
/** Frameworks that load a file because of the folder it lies in. */
const BY_FOLDER = /^(Next\.js|Remix|SvelteKit|Astro|React Native|Angular|NestJS)$/
const DJANGO_FILES = /^(models|admin|apps|urls|views|signals|forms|middleware|context_processors|settings.*|serializers|tasks|receivers|checks)$/
/** What a package offers to others, who are not in this repository. */
const FRONT = /^(?:(?:packages|libs|crates)\/[^/]+\/)?(?:src\/|lib\/)?(?:[\w-]+\/)?(?:index|mod|lib|__init__|public[-_]?api|exports)\.\w+$/i
/** Not a test, and there for nothing else: `authTestServer.ts`, `e2e_tests/utils`. */
const HELPS_TESTS = /(?:^|[/._-])(?:e2e|tests?|testing|testutils?)(?=[/._-])/i
/** What a file does when it is loaded, not what it offers: a program of its own. */
const RUNS = /^#!|__name__\s*==|process\.argv|require\.main|import\.meta\.main|\b(?:Deno|Bun)\.serve\(|\.listen\(|createRoot\(|hydrateRoot\(|ReactDOM\.render|importScripts\(|registerProcessor\(|\bonmessage\b|customElements\.define|\bdeclare (?:global|module)\b|defineConfig\(|\b(?:Typer|FastAPI|Flask|Celery|ArgumentParser)\(|@(?:Module|Injectable|Component|Controller|NgModule)\(/
const OFFERS = /\bexport\b|\bmodule\.exports\b|\bexports\.\w/

/** Of a very long file, as much as its imports could take. */
const MOST = 600_000

const noExt = (p: string) => p.replace(/\.(d\.)?[A-Za-z0-9]+$/, '')
const stemOf = (p: string) => posix.basename(p).replace(/\.[^.]+$/, '')
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** `./pages/${name}/index.tsx`, `./x/*.ts`: what such a pattern can mean, as an expression over paths without their ending. */
function patternOf(dir: string, spec: string): RegExp | undefined {
  const at = spec.startsWith('.') ? posix.join(dir || '.', spec) : spec.replace(/^[@~#]?\//, '')
  if (at.startsWith('..')) return undefined
  // The holes past the third are one: an expression with many of them is slow, and as wide.
  let holes = 0
  const body = noExt(at.replace(/\$\{[^}]*\}/g, '\u0001').replace(/\*\*\/?/g, '\u0001').replace(/\*/g, '\u0002').replace(/\{[^}/]*\}/g, '\u0002'))
    .replace(/[\u0001\u0002][^\u0001\u0002]*/g, (x) => (++holes < 3 ? x : holes === 3 ? '\u0001' : ''))
  // A pattern with no folder of its own to stand in would mean everything.
  if (/^[\u0001\u0002/]*$/.test(body)) return undefined
  return new RegExp(`${spec.startsWith('.') ? '^' : '(^|/)'}${escape(body).replace(/\u0001/g, '.*').replace(/\u0002/g, '[^/]*')}$`)
}

export interface Imports {
  /** one file of code, as it is committed */
  code(path: string, language: string, text: string): void
  /** a settings file or a document: only the files and modules it names count */
  names(path: string, text: string): void
  /** Files nobody uses, which of the `aside` folders something outside them does use, and whether it can be told of a file's exports that nothing names them. */
  done(stack: string[], aside: string[]): { unused: string[]; used: Set<string>; told: (path: string) => boolean }
}

export function followImports(): Imports {
  /** `text` is looked at once more only for a file nothing seems to use. */
  const files: { path: string; python: boolean; language: string; text: string; door?: boolean; test: boolean }[] = []
  const isDoor = (f: (typeof files)[number]): boolean => { const stem = stemOf(f.path); return (f.door ??= f.text.length < 200 || DOOR.test(stem) || TOOLING.test(stem) || LOOSE_DIRS.test(f.path) || (!f.python && JS.has(f.language) && !OFFERS.test(f.text)) || RUNS.test(f.text)) }
  /** a relative or aliased import, or a dotted module, and who wrote it */
  const asks: { from: string; spec: string; python: boolean }[] = []
  /** file names named anywhere in a string or a settings file, and dotted modules */
  const stems = new Set<string>()
  const dotted = new Set<string>()
  const patterns: RegExp[] = []
  /** folders whose files are loaded by a name worked out while running */
  const loaded = new Set<string>()
  const ownFolder = new Set<string>()
  /** files another hands on whole (`export * from './x'`), for whoever is outside */
  const handedOn: { from: string; spec: string; python: boolean }[] = []
  /** words of other languages' import lines, for the folders set aside */
  const elsewhere: { from: string; line: string }[] = []

  function dynamic(path: string, text: string): void {
    ownFolder.add(posix.dirname(path))
    for (const m of text.matchAll(/(['"`])([^'"`\n]{2,120})\1/g)) for (const w of m[2].split(/[^\w-]+/)) if (w.length > 2) loaded.add(w)
  }
  function script(path: string, text: string): void {
    const dir = posix.dirname(path)
    for (const m of text.matchAll(/\b(?:from|import|require|resolve|mock|glob\w*|URL|Worker|import_module)\s*(?:<[^>\n]{0,200}>)?\s*\(?\s*(?:\/\*[^*]{0,200}\*\/\s*)?\[?\s*(['"`])([^'"`\n]{1,300})\1|(['"`])((?:\.{1,2}|[@~#])\/[^'"`\n]{1,240})\3/g)) {
      const spec = (m[2] ?? m[4]).replace(/[?#].*$/, (x) => (x.startsWith('#') && (m[2] ?? m[4]).startsWith('#') ? x : ''))
      if (/[*]|\$\{/.test(spec)) { const p = patternOf(dir, spec); if (p && patterns.length < 400) patterns.push(p) } else asks.push({ from: path, spec, python: false })
    }
    if (text.includes('export *')) for (const m of text.matchAll(/^export \*\s*from\s*['"]([^'"\n]+)['"]/gm)) handedOn.push({ from: path, spec: m[1], python: false })
    if (/\b(?:import|require)\(\s*(?![\s'"`/)])/.test(text) || /require\.context\(/.test(text)) dynamic(path, text)
  }
  function python(path: string, text: string): void {
    for (const m of text.matchAll(/^[ \t>.]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]{0,8000}\)|[^\n#;]*)/gm)) {
      asks.push({ from: path, spec: m[1], python: true })
      if (m[2].trim() === '*') handedOn.push({ from: path, spec: m[1], python: true })
      for (const n of m[2].replace(/#[^\n]*/g, '').split(/[(),\s\\]+/)) if (/^\w+$/.test(n) && n !== 'as') asks.push({ from: path, spec: m[1].endsWith('.') ? `${m[1]}${n}` : `${m[1]}.${n}`, python: true })
    }
    for (const m of text.matchAll(/^[ \t>.]*import[ \t]+([\w., \t]+)/gm)) for (const n of m[1].split(',')) { const s = n.trim().split(/\s/)[0]; if (s) asks.push({ from: path, spec: s, python: true }) }
    // Modules named in strings: lazy imports, settings, plug-in lists.
    for (const m of text.matchAll(/['"](\.{0,2}[A-Za-z_]\w*(?:\.\w+)*)(?::\w+)?['"]/g)) { if (m[1].startsWith('.')) asks.push({ from: path, spec: m[1], python: true }); else if (m[1].includes('.')) dotted.add(m[1]) }
    if (/\b(?:import_module|__import__)\(\s*(?!['"])|\b(?:iter_modules|walk_packages|spec_from_file_location|SourceFileLoader|run_path|run_module)\b/.test(text)) dynamic(path, text)
  }
  /** File names with an ending of ours, wherever a string holds one. A relative path in code is followed as an import. */
  function named(text: string, quoted: boolean): void {
    for (const m of text.matchAll(quoted ? /['"`]([^'"`\n]{0,200}\.(?:[cm]?[jt]sx?|py|vue|svelte)\b[^'"`\n]{0,80})['"`]/g : /(?<![\w@$./{}*-])([\w@$./{}*-]{1,160}?\.(?:[cm]?[jt]sx?|py|vue|svelte))\b/g)) {
      if (quoted && /^\.{1,2}\/[^\s]*$/.test(m[1])) continue
      for (const f of m[1].matchAll(/([\w@$.+-]{1,80}?)(?:\.d)?\.(?:[cm]?[jt]sx?|py|vue|svelte)\b/g)) stems.add(f[1])
    }
  }

  return {
    code(path, language, whole) {
      const text = whole.length > MOST ? whole.slice(0, MOST) : whole
      const py = language === 'Python'
      if (!py && !JS.has(language)) {
        if (NAMES_NOTHING.has(language)) return
        for (const m of text.matchAll(/^[ \t]*(?:import|use|using|require\w*|from|#\s*include|(?:pub )?mod|source|\.)\b[^\n]{1,200}|^[ \t]*"[\w./-]+"$/gm)) if (elsewhere.length < 20_000) elsewhere.push({ from: path, line: m[0] })
        named(text, false)
        return
      }
      files.push({ path, python: py, language, text, test: isTest(path) })
      if (py) python(path, text); else script(path, text)
      named(text, true)
    },
    names(path, text) {
      if (/\.(md|mdx|rst|txt)$/i.test(path)) {
        // Of a document, what it shows being imported or run.
        for (const m of text.matchAll(/^[ \t>$]*(?:from|import|export)\b[^\n]*['"]([^'"\n]+)['"]/gm)) asks.push({ from: path, spec: m[1], python: false })
        for (const m of text.matchAll(/^[ \t>.]*(?:from[ \t]+([\w.]+)[ \t]+import[ \t]+([\w, \t]+)|import[ \t]+([\w.]+))/gm)) { const base = m[1] ?? m[3]; dotted.add(base); for (const n of (m[2] ?? '').split(/[,\s]+/)) if (n) dotted.add(`${base}.${n}`) }
        for (const m of text.matchAll(/\b(?:node|tsx|bun|deno|python3?|uv run|run|exec|sh)\b[^\n`]{0,120}/g)) named(m[0], false)
        return
      }
      named(text, false)
      for (const m of text.matchAll(/\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+\b/g)) dotted.add(m[0])
    },
    done(stack, aside) {
      const used = new Set<string>()
      if (!files.length) { return { unused: [], used: outside(aside), told: () => false } }
      const byBare = new Map<string, string[]>(), byStem = new Map<string, string[]>(), byLast = new Map<string, string[]>()
      const put = (m: Map<string, string[]>, k: string, p: string) => { const l = m.get(k); if (l) l.push(p); else m.set(k, [p]) }
      for (const f of files) {
        const bare = noExt(f.path)
        put(byBare, bare, f.path)
        put(byStem, stemOf(f.path), f.path)
        const mod = bare.replace(/\/(index|__init__)$/, '')
        if (mod !== bare) put(byBare, mod, f.path)
        put(byLast, posix.basename(mod), f.path)
      }
      /** Every file an import could mean; an alias or a package's name in front is passed over. */
      const meant = (from: string, spec: string, python: boolean): string[] => {
        if (python) {
          const dots = /^\.*/.exec(spec)![0].length
          const segs = spec.slice(dots).split('.').filter(Boolean)
          if (dots) { let d = posix.dirname(from); for (let i = 1; i < dots; i++) d = posix.dirname(d); return byBare.get(posix.join(d, ...segs)) ?? [] }
          return ending(segs)
        }
        if (spec.startsWith('.')) { const at = posix.join(posix.dirname(from), spec); return [...(byBare.get(at.replace(/\/$/, '')) ?? []), ...(byBare.get(noExt(at)) ?? [])] }
        const segs = spec.split('/').filter(Boolean)
        const all = [...ending(segs), ...ending(noExt(spec).split('/').filter(Boolean))]
        for (let i = 1; i < Math.min(segs.length, 4); i++) all.push(...ending(noExt(segs.slice(i).join('/')).split('/')))
        return all
      }
      const ending = (segs: string[]): string[] => {
        if (!segs.length) return []
        const tail = segs.join('/')
        return (byLast.get(segs[segs.length - 1]) ?? []).filter((p) => { const b = noExt(p).replace(/\/(index|__init__)$/, ''); return b === tail || b.endsWith(`/${tail}`) })
      }
      const folder = (p: string) => aside.find((a) => p.startsWith(`${a}/`))
      const taken = outside(aside)
      const known = new Map<string, string[]>()
      const testy = new Map<string, boolean>()
      for (const a of asks) {
        const key = a.spec.startsWith('.') ? `${posix.dirname(a.from)}\0${a.spec}` : `${a.python ? 'p' : 'j'}\0${a.spec}`
        let to = known.get(key)
        if (!to) {
          known.set(key, to = meant(a.from, a.spec, a.python))
          // A path that leads nowhere from here was written for another folder: any file of that name may be the one.
          if (!to.length && a.spec.startsWith('.')) stems.add(stemOf(a.spec))
        }
        for (const t of to) if (t !== a.from) {
          used.add(t)
          const f = folder(t)
          // `router` may mean any file of that name, for a doubt; a folder is used only by an import that leads into it.
          if (f && !taken.has(f) && (a.spec.startsWith('.') || a.spec.includes(posix.basename(f))) && !a.from.startsWith(`${f}/`) && /\.(?!(md|mdx|rst|txt)$)\w+$/i.test(a.from)) { let is = testy.get(a.from); if (is === undefined) testy.set(a.from, is = isTest(a.from)); if (!is) taken.add(f) }
        }
      }
      for (const d of dotted) { const segs = d.split('.'); for (let n = segs.length; n > 0; n--) for (const p of ending(segs.slice(0, n))) used.add(p) }
      for (const s of stems) { const bare = s.split('/').pop()!; for (const p of byStem.get(bare) ?? []) used.add(p) }

      const byFolder = stack.some((s) => BY_FOLDER.test(s)), django = stack.includes('Django')
      // Nuxt imports by name whatever lies in its folders, so nothing can be said of its files.
      const nuxt = stack.includes('Nuxt')
      const byRule = (f: (typeof files)[number]): boolean => (byFolder && /(^|\/)(app|pages|routes|layouts|middleware|composables|components|server|modules)\//.test(f.path)) || (django && DJANGO_FILES.test(stemOf(f.path)))
      const immune = (f: (typeof files)[number]): boolean => {
        const dir = posix.dirname(f.path)
        return f.test || (nuxt && !f.python) || ownFolder.has(dir) || byRule(f)
          || dir.split('/').some((s) => loaded.has(s)) || folder(f.path) !== undefined || isDoor(f)
      }
      const idle = files.filter((f) => !used.has(f.path) && !immune(f) && !patterns.some((p) => p.test(noExt(f.path)))).map((f) => f.path).sort()
      // Whether these are many for a repository of this size is only counted when they could be.
      const lost = idle.length > 5 && (idle.length > files.length * 0.08 || idle.length > files.filter((f) => !immune(f)).length * 0.08)
      const by = new Map(files.map((f) => [f.path, f]))
      const handed = new Set(handedOn.flatMap((w) => meant(w.from, w.spec, w.python)))
      /** A function is called by its name wherever its file is loaded from, so only what a framework, a tool or an outsider calls stays in doubt. */
      const told = (p: string): boolean => {
        const f = by.get(p), stem = stemOf(p)
        return !lost && !!f && !f.test && !HELPS_TESTS.test(p.replace(/([a-z])([A-Z])/g, '$1-$2')) && !nuxt && !handed.has(p) && !TOOLING.test(stem) && !LOOSE_DIRS.test(p) && !FRONT.test(p) && !byRule(f) && folder(p) === undefined
      }
      return { unused: lost ? [] : idle, used: taken, told }

      function outside(list: string[]): Set<string> {
        const out = new Set<string>()
        for (const a of list) {
          const word = new RegExp(`(^|[/"'.: ])${escape(posix.basename(a))}([/."':;]|$)`)
          if (elsewhere.some((e) => !e.from.startsWith(`${a}/`) && !isTest(e.from) && word.test(e.line))) out.add(a)
        }
        return out
      }
    },
  }
}
