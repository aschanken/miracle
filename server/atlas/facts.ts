// What can be measured without a model, for one commit: size by language, what it is built with, the commands its own
// files name, its documents, tests, environment names, and which files change most. Everything is read from the commit
// itself (`readBlobs`), so an untracked file or an uncommitted edit is never in it.
import { posix } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { CodeCommand, CodeDoc, CodeFacts, CommandKind, Resource } from '../../shared/types.ts'
import { natureOf } from '../scriptorium/nature.ts'
import { refuse, sentence } from './clean.ts'
import { createWitness, type Evidence } from './evidence.ts'
import { git, iso, listTree, readBlobs, type TreeFile } from './git.ts'
import { isBinaryName, isBuilt, isDocFile, isLfsPointer, isLock, isPapers, isSource, isTestFile, isVendored, languageOf, looksGenerated } from './languages.ts'

/** Raised when what is measured changes, so facts kept in the table are measured again. */
export const FACTS_VERSION = 6
/** A source file and its size, kept beside the facts for cutting areas and choosing what to read. */
export interface SourceFile { path: string; sha: string; lines: number; language: string }
export interface Measured { facts: CodeFacts; sources: SourceFile[]; /** what the repository says is not there */ evidence: Evidence }

const MAX_BLOB = 2_000_000
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|setup\.(py|cfg)|pipfile|cargo\.toml|go\.mod|gemfile|composer\.json|pubspec\.yaml|mix\.exs|deno\.jsonc?|platformio\.ini|pom\.xml|build\.gradle(\.kts)?|cmakelists\.txt|makefile|justfile|\.justfile|(docker-)?compose[^/]*\.ya?ml|dockerfile[^/]*|tsconfig\.json|procfile|[^/]+\.(service|timer)|\.?env\.(example|sample|template|dist)|\.env\.(example|sample|template|dist)|example\.env|sample\.env|\.nvmrc|\.python-version|[^/]+\.csproj|package\.swift|manage\.py)$/i
/** Settings of any kind, read only for the files they name: what they name is in use. */
const isSettings = (f: TreeFile) => f.size < 60_000 && /\.(ya?ml|toml|jsonc?|json5|cfg|ini|conf|plist|desktop)$/i.test(f.path) && !isVendored(f.path) && !/(^|\/)(tests?|fixtures|testdata|__\w+__|locales?|i18n|lang|translations|data)\//i.test(f.path)
const isManifest = (p: string) => MANIFEST.test(p) && !isVendored(p) && !/(^|\/)(fixtures?|testdata|examples?|templates?)\//i.test(p)

// ── the pieces ───────────────────────────────────────────────────────────
const countLines = (b: Buffer): number => { if (!b.length) return 0; let n = 0, i = -1; while ((i = b.indexOf(10, i + 1)) >= 0) n++; return b[b.length - 1] === 10 ? n : n + 1 }
const depth = (p: string) => p.split('/').length
const json = (s: string): any => { try { return JSON.parse(s.replace(/^\uFEFF/, '')) } catch { try { return JSON.parse(s.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) } catch { return undefined } } }
const yaml = (s: string): any => { try { return parseYaml(s, { maxAliasCount: 50 }) } catch { return undefined } }

/** A folder or a name that can stand in a command line as it is; anything stranger is left out rather than quoted. */
const plainWord = (s: string) => /^[A-Za-z0-9_@.][\w@.:/+-]*$/.test(s)
const inDir = (dir: string, run: string) => (dir ? `cd ${dir} && ${run}` : run)
const labelIn = (dir: string, label: string) => (dir ? `${posix.basename(dir)}: ${label}` : label)

export function kindOf(name: string): CommandKind {
  const n = name.toLowerCase()
  const has = (re: string) => new RegExp(`(^|[:._/-])(${re})([:._/-]|$)`).test(n)
  if (has('deploy|release|publish|push|ship|rollout')) return 'deploy'
  if (has('test|tests|spec|e2e|unit|vitest|jest|pytest|playwright|cypress|smoke')) return 'test'
  if (has('typecheck|type-check|types|lint|check|checks|format:check|fmt:check|tsc|audit|verify|validate|clippy|vet|ruff|mypy|ci')) return 'check'
  if (has('build|compile|bundle|package|dist|make')) return 'build'
  if (has('dev|start|serve|server|run|preview|watch|up|storybook|develop')) return 'run'
  return 'other'
}

const STACK_JS: [RegExp, string][] = [
  [/^next$/, 'Next.js'], [/^nuxt$/, 'Nuxt'], [/^@remix-run\//, 'Remix'], [/^@sveltejs\/kit$/, 'SvelteKit'], [/^astro$/, 'Astro'], [/^electron$/, 'Electron'], [/^@tauri-apps\//, 'Tauri'], [/^(expo|react-native)$/, 'React Native'],
  [/^hono$/, 'Hono'], [/^express$/, 'Express'], [/^fastify$/, 'Fastify'], [/^@nestjs\/core$/, 'NestJS'], [/^koa$/, 'Koa'], [/^@trpc\/server$/, 'tRPC'], [/^(graphql-yoga|@apollo\/server|apollo-server.*)$/, 'GraphQL'],
  [/^react$/, 'React'], [/^vue$/, 'Vue'], [/^svelte$/, 'Svelte'], [/^@angular\/core$/, 'Angular'], [/^solid-js$/, 'Solid'], [/^preact$/, 'Preact'], [/^(three|@react-three\/fiber)$/, 'Three.js'], [/^phaser$/, 'Phaser'], [/^pixi\.js$/, 'PixiJS'], [/^d3$/, 'D3'],
  [/^(better-sqlite3|sqlite3|sql\.js|libsql|@libsql\/client)$/, 'SQLite'], [/^(pg|postgres|@neondatabase\/serverless)$/, 'PostgreSQL'], [/^(mysql|mysql2)$/, 'MySQL'], [/^(mongodb|mongoose)$/, 'MongoDB'], [/^(redis|ioredis)$/, 'Redis'], [/^(@prisma\/client|prisma)$/, 'Prisma'], [/^drizzle-orm$/, 'Drizzle'], [/^@supabase\//, 'Supabase'], [/^firebase(-admin)?$/, 'Firebase'],
  [/^tailwindcss$/, 'Tailwind'], [/^vite$/, 'Vite'], [/^webpack$/, 'webpack'], [/^esbuild$/, 'esbuild'], [/^typescript$/, 'TypeScript'], [/^@modelcontextprotocol\/sdk$/, 'MCP'], [/^(openai|@anthropic-ai\/sdk|ai)$/, 'LLM APIs'], [/^@playwright\/test$/, 'Playwright'], [/^ws$|^socket\.io$/, 'WebSockets'], [/^discord\.js$/, 'Discord'],
]
const STACK_PY: [RegExp, string][] = [
  [/^fastapi$/, 'FastAPI'], [/^flask$/, 'Flask'], [/^django$/, 'Django'], [/^(streamlit)$/, 'Streamlit'], [/^gradio$/, 'Gradio'], [/^(torch|pytorch)$/, 'PyTorch'], [/^tensorflow$/, 'TensorFlow'], [/^jax$/, 'JAX'], [/^transformers$/, 'Transformers'], [/^diffusers$/, 'Diffusers'], [/^vllm$/, 'vLLM'], [/^llama-cpp-python$/, 'llama.cpp'],
  [/^numpy$/, 'NumPy'], [/^pandas$/, 'pandas'], [/^scikit-learn$/, 'scikit-learn'], [/^opencv-python/, 'OpenCV'], [/^sqlalchemy$/, 'SQLAlchemy'], [/^(psycopg|psycopg2|asyncpg)/, 'PostgreSQL'], [/^redis$/, 'Redis'], [/^celery$/, 'Celery'], [/^(pygame|pygame-ce)$/, 'pygame'], [/^(pyqt|pyside)\d?$/, 'Qt'], [/^(typer|click)$/, 'command line'], [/^textual$/, 'Textual'], [/^mcp$/, 'MCP'], [/^(openai|anthropic)$/, 'LLM APIs'],
]
const STACK_RS: [RegExp, string][] = [[/^axum$/, 'Axum'], [/^actix-web$/, 'Actix'], [/^rocket$/, 'Rocket'], [/^tauri$/, 'Tauri'], [/^bevy$/, 'Bevy'], [/^tokio$/, 'Tokio'], [/^(sqlx|diesel)$/, 'SQL'], [/^rusqlite$/, 'SQLite'], [/^clap$/, 'command line'], [/^(ratatui|tui)$/, 'terminal UI'], [/^wgpu$/, 'wgpu']]
const STACK_GO: [RegExp, string][] = [[/gin-gonic\/gin/, 'Gin'], [/labstack\/echo/, 'Echo'], [/gofiber\/fiber/, 'Fiber'], [/go-chi\/chi/, 'chi'], [/spf13\/cobra/, 'command line'], [/charmbracelet\/bubbletea/, 'terminal UI'], [/gorm\.io\/gorm/, 'GORM'], [/lib\/pq|jackc\/pgx/, 'PostgreSQL'], [/go-sqlite3|modernc\.org\/sqlite/, 'SQLite']]
const IMAGES: [RegExp, string][] = [[/postgres|postgis|pgvector/, 'PostgreSQL'], [/redis|valkey/, 'Redis'], [/mysql|mariadb/, 'MySQL'], [/mongo/, 'MongoDB'], [/nginx/, 'nginx'], [/caddy/, 'Caddy'], [/traefik/, 'Traefik'], [/qdrant/, 'Qdrant'], [/ollama/, 'Ollama'], [/grafana/, 'Grafana']]
/** What is worth saying first when there is room for a handful. */
const RANK: [RegExp, number][] = [[/^(Node|Python|Go|Rust|Ruby|PHP|Java|Kotlin|\.NET|Deno|Bun|Swift|Elixir|Flutter|Arduino|PlatformIO|C\+\+)( |$)/, 0], [/^(TypeScript)$/, 1], [/^(Vite|webpack|esbuild|Tailwind|Playwright|command line|LLM APIs|MCP|NumPy|pandas|Tokio|SQL|WebSockets|CMake)$/, 4], [/^Docker$/, 3]]
const rank = (s: string) => RANK.find(([re]) => re.test(s))?.[1] ?? 2

interface Seen { path: string; dir: string; base: string; text: string }

/** A TOML table's `name = "…"` lines, good enough for the few tables read here. */
function tomlTable(text: string, table: string): [string, string][] {
  const out: [string, string][] = []
  let on = false
  for (const line of text.split('\n')) {
    const h = /^\s*\[+\s*([^\]]+?)\s*\]+\s*(#.*)?$/.exec(line)
    if (h) { on = h[1].replace(/["']/g, '') === table; continue }
    const m = on ? /^\s*["']?([\w.@/-]+)["']?\s*=\s*(.+?)\s*$/.exec(line) : null
    if (m) out.push([m[1], m[2]])
  }
  return out
}
const pyName = (s: string) => /^\s*["']?([A-Za-z0-9][\w.-]*)/.exec(s)?.[1].toLowerCase().replace(/_/g, '-') ?? ''

function readManifests(seen: Seen[], paths: Set<string>, tests: string[]) {
  const stack = new Set<string>()
  const commands: CodeCommand[] = []
  const env = new Set<string>()
  const services = new Map<string, { name: string; from: string }>()
  const add = (c: CodeCommand) => { if (!commands.some((x) => x.run === c.run)) commands.push(c) }
  const pick = (table: [RegExp, string][], name: string) => { for (const [re, label] of table) if (re.test(name)) stack.add(label) }
  const nearest = (dir: string, names: string[]): string | undefined => {
    for (let d = dir; ; d = posix.dirname(d)) { const at = d === '.' ? '' : d; for (const n of names) if (paths.has(at ? `${at}/${n}` : n)) return n; if (!at) return undefined }
  }
  const lang = [...paths]
  if (lang.some((p) => /\.(cpp|cc|cxx|hpp)$/i.test(p) && !isVendored(p))) stack.add('C++')

  for (const f of [...seen].sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path))) {
    const { path, dir, text } = f
    const base = f.base.toLowerCase()
    const usable = dir === '' || dir.split('/').every(plainWord)
    if (base === 'package.json') {
      const p = json(text)
      if (!p || typeof p !== 'object') continue
      const node = /(\d{1,2})/.exec(String(p.engines?.node ?? ''))?.[1]
      if (node) { for (const s of [...stack]) if (s === 'Node') stack.delete(s); if (![...stack].some((s) => s.startsWith('Node '))) stack.add(`Node ${node}`) } else if (![...stack].some((s) => /^(Node|Bun|Deno)/.test(s))) stack.add('Node')
      for (const d of Object.keys({ ...p.dependencies, ...p.devDependencies })) pick(STACK_JS, d)
      const pm = String(p.packageManager ?? '')
      const lock = nearest(dir, ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'])
      const tool = /^(pnpm|yarn|bun)@/.exec(pm)?.[1] ?? (lock?.startsWith('pnpm') ? 'pnpm' : lock?.startsWith('yarn') ? 'yarn' : lock?.startsWith('bun') ? 'bun' : 'npm')
      const scripts = p.scripts && typeof p.scripts === 'object' ? Object.keys(p.scripts) : []
      for (const s of scripts) {
        if (!usable || !plainWord(s) || s.length > 40) continue
        if (/^(prepare|prepack|postpack|prepublishOnly|preinstall|install|postinstall)$/.test(s) || (/^(pre|post)/.test(s) && scripts.includes(s.replace(/^(pre|post)/, '')))) continue
        if (s === 'test' && /no test specified/.test(String(p.scripts[s]))) continue
        const run = tool === 'npm' ? (s === 'test' || s === 'start' ? `npm ${s}` : `npm run ${s}`) : tool === 'bun' ? `bun run ${s}` : `${tool} ${s}`
        add({ label: labelIn(dir, s), run: inDir(dir, run), kind: kindOf(s), from: path })
      }
    } else if (base === 'tsconfig.json') stack.add('TypeScript')
    else if (/^deno\.jsonc?$/.test(base)) {
      stack.add('Deno')
      const p = json(text)
      for (const s of Object.keys(p?.tasks ?? {})) if (usable && plainWord(s)) add({ label: labelIn(dir, s), run: inDir(dir, `deno task ${s}`), kind: kindOf(s), from: path })
    } else if (base === 'pyproject.toml' || /^requirements.*\.txt$/.test(base) || base === 'setup.py' || base === 'setup.cfg' || base === 'pipfile') {
      const v = base === 'pyproject.toml' ? /requires-python\s*=\s*["'][^\d]*(3(?:\.\d+)?)/.exec(text)?.[1] ?? /^python\s*=\s*["'][^\d]*(3(?:\.\d+)?)/m.exec(text)?.[1] : undefined
      if (v) { stack.delete('Python'); if (![...stack].some((s) => s.startsWith('Python '))) stack.add(`Python ${v}`) } else if (![...stack].some((s) => s.startsWith('Python'))) stack.add('Python')
      if (/^requirements/.test(base)) for (const l of text.split('\n')) pick(STACK_PY, pyName(l.replace(/#.*/, '')))
      else for (const m of text.matchAll(/^\s*["']?([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*(?=["'=<>~!;,\s])|["']([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*(?:[=<>~!;][^"']*)?["']/gm)) pick(STACK_PY, (m[1] ?? m[2]).toLowerCase().replace(/_/g, '-'))
      if (base === 'pyproject.toml' && usable) {
        const uv = nearest(dir, ['uv.lock']) ? 'uv run ' : nearest(dir, ['poetry.lock']) ? 'poetry run ' : ''
        for (const table of ['project.scripts', 'tool.poetry.scripts']) for (const [name] of tomlTable(text, table).slice(0, 8)) if (plainWord(name)) add({ label: labelIn(dir, name), run: inDir(dir, `${uv}${name}`), kind: kindOf(name) === 'other' ? 'run' : kindOf(name), from: path })
        for (const table of ['tool.poe.tasks', 'tool.taskipy.tasks', 'tool.pdm.scripts']) for (const [name] of tomlTable(text, table).slice(0, 10)) if (plainWord(name)) add({ label: labelIn(dir, name), run: inDir(dir, `${table.includes('poe') ? 'poe' : table.includes('pdm') ? 'pdm run' : 'task'} ${name}`), kind: kindOf(name), from: path })
        if (/\[tool\.ruff/.test(text)) add({ label: labelIn(dir, 'lint'), run: inDir(dir, `${uv}ruff check .`), kind: 'check', from: path })
        if (/\[tool\.mypy/.test(text)) add({ label: labelIn(dir, 'types'), run: inDir(dir, `${uv}mypy .`), kind: 'check', from: path })
      }
      if (usable && (/\bpytest\b/.test(text) || tests.some((t) => /(^|\/)test_[^/]+\.py$/.test(t) && (!dir || t.startsWith(`${dir}/`))))) add({ label: labelIn(dir, 'tests'), run: inDir(dir, nearest(dir, ['uv.lock']) ? 'uv run pytest' : 'python -m pytest'), kind: 'test', from: path })
    } else if (base === '.python-version') { const v = /3\.\d+/.exec(text)?.[0]; if (v && dir === '') { stack.delete('Python'); if (![...stack].some((s) => s.startsWith('Python '))) stack.add(`Python ${v}`) } }
    else if (base === '.nvmrc') { const v = /\d{2}/.exec(text)?.[0]; if (v && dir === '') { stack.delete('Node'); if (![...stack].some((s) => s.startsWith('Node '))) stack.add(`Node ${v}`) } }
    else if (base === 'manage.py') { if (usable && /django/i.test(text)) add({ label: labelIn(dir, 'run the server'), run: inDir(dir, 'python manage.py runserver'), kind: 'run', from: path }) }
    else if (base === 'cargo.toml') {
      stack.add('Rust')
      for (const t of ['dependencies', 'workspace.dependencies']) for (const [name] of tomlTable(text, t)) pick(STACK_RS, name)
      // A member of a workspace is built from the top.
      if (!usable || (dir && nearest(posix.dirname(dir) === '.' ? '' : posix.dirname(dir), ['Cargo.toml']))) continue
      const at = dir ? `${dir}/` : ''
      if (paths.has(`${at}src/main.rs`) || /\[\[bin\]\]/.test(text)) add({ label: labelIn(dir, 'run'), run: inDir(dir, 'cargo run'), kind: 'run', from: path })
      add({ label: labelIn(dir, 'tests'), run: inDir(dir, 'cargo test'), kind: 'test', from: path })
      add({ label: labelIn(dir, 'check'), run: inDir(dir, 'cargo check'), kind: 'check', from: path })
      add({ label: labelIn(dir, 'build'), run: inDir(dir, 'cargo build --release'), kind: 'build', from: path })
    } else if (base === 'go.mod') {
      const v = /^go\s+(\d+\.\d+)/m.exec(text)?.[1]
      stack.add(v ? `Go ${v}` : 'Go')
      for (const l of text.split('\n')) if (!/\/\/ indirect/.test(l)) pick(STACK_GO, l)
      if (!usable) continue
      if (paths.has(dir ? `${dir}/main.go` : 'main.go')) add({ label: labelIn(dir, 'run'), run: inDir(dir, 'go run .'), kind: 'run', from: path })
      add({ label: labelIn(dir, 'tests'), run: inDir(dir, 'go test ./...'), kind: 'test', from: path })
      add({ label: labelIn(dir, 'vet'), run: inDir(dir, 'go vet ./...'), kind: 'check', from: path })
      add({ label: labelIn(dir, 'build'), run: inDir(dir, 'go build ./...'), kind: 'build', from: path })
    } else if (base === 'gemfile') { stack.add('Ruby'); if (/['"]rails['"]/.test(text)) stack.add('Rails'); if (/['"]sinatra['"]/.test(text)) stack.add('Sinatra') }
    else if (base === 'composer.json') { stack.add('PHP'); if (/laravel\/framework/.test(text)) stack.add('Laravel'); if (/symfony\//.test(text)) stack.add('Symfony') }
    else if (base === 'pubspec.yaml') stack.add(/flutter:/.test(text) ? 'Flutter' : 'Dart')
    else if (base === 'mix.exs') { stack.add('Elixir'); if (/:phoenix\b/.test(text)) stack.add('Phoenix') }
    else if (base === 'platformio.ini') stack.add('PlatformIO')
    else if (base === 'package.swift') stack.add('Swift')
    else if (base.endsWith('.csproj')) stack.add('.NET')
    else if (base === 'cmakelists.txt') { if (!dir) stack.add('CMake') }
    else if (base === 'pom.xml' || base.startsWith('build.gradle')) {
      stack.add(/kotlin/.test(text) ? 'Kotlin' : 'Java')
      if (/spring-boot/.test(text)) stack.add('Spring Boot')
      if (/com\.android\./.test(text)) stack.add('Android')
      if (base.startsWith('build.gradle') && !dir && paths.has('gradlew')) { add({ label: 'tests', run: './gradlew test', kind: 'test', from: path }); add({ label: 'build', run: './gradlew build', kind: 'build', from: path }) }
    } else if (base === 'makefile' || base === 'justfile' || base === '.justfile') {
      if (!usable) continue
      const just = base !== 'makefile'
      let n = 0
      for (const line of text.split('\n')) {
        if (n >= 14) break
        const m = just ? /^@?([A-Za-z][\w-]*)((?:\s+[+*$]?[\w-]+(?:=(?:"[^"]*"|'[^']*'|\S+))?)*)\s*:(?!=)/.exec(line) : /^([A-Za-z][\w-]*)\s*:(?![=:])/.exec(line)
        if (!m || (just && (m[2].trim().split(/\s+/).filter(Boolean).some((a) => !a.includes('=')) || /^(set|alias|import|export|mod)$/.test(m[1])))) continue
        n++
        add({ label: labelIn(dir, m[1]), run: inDir(dir, `${just ? 'just' : 'make'} ${m[1]}`), kind: kindOf(m[1]), from: path })
      }
    } else if (/^(docker-)?compose.*\.ya?ml$/.test(base)) {
      stack.add('Docker')
      const y = yaml(text)
      const list = y && typeof y === 'object' && y.services && typeof y.services === 'object' ? Object.entries(y.services as Record<string, any>) : []
      for (const [name, s] of list.slice(0, 20)) {
        if (/^[\w.-]{1,60}$/.test(name) && !services.has(name)) services.set(name, { name, from: path })
        for (const [re, label] of IMAGES) if (typeof s?.image === 'string' && re.test(s.image)) stack.add(label)
      }
      const file = /^(docker-)?compose\.ya?ml$/.test(base) ? '' : `-f ${f.base} `
      if (usable && list.length && plainWord(f.base) && !/override/.test(base)) add({ label: labelIn(dir, file ? `containers (${f.base})` : 'containers'), run: inDir(dir, `docker compose ${file}up -d`), kind: 'run', from: path })
    } else if (base.startsWith('dockerfile')) stack.add('Docker')
    else if (base === 'procfile') { for (const l of text.split('\n')) { const m = /^([\w-]+):\s*\S/.exec(l); if (m && !services.has(m[1])) services.set(m[1], { name: m[1], from: path }) } }
    else if (/\.(service|timer)$/.test(base)) { if (/^[\w@.-]+$/.test(f.base) && !services.has(f.base)) services.set(f.base, { name: f.base, from: path }) }
    else if (/env/.test(base)) { for (const l of text.split('\n')) { const m = /^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]{1,60})\s*=/.exec(l); if (m && env.size < 80) env.add(m[1]) } }
  }
  if ([...stack].some((s) => /^(Node|Python|Rust|Java|Go) /.test(s))) for (const s of ['Node', 'Python']) stack.delete(s)
  return { stack, commands, env, services }
}

const ORDER: CommandKind[] = ['run', 'test', 'check', 'build', 'deploy', 'other']
/** At most 30: the top folder's first, and every kind that names a use before the ones that do not. */
function chooseCommands(all: CodeCommand[]): CodeCommand[] {
  const far = (c: CodeCommand) => depth(c.from)
  const kept = [...all].sort((a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || far(a) - far(b)).slice(0, 30)
  return kept.sort((a, b) => far(a) - far(b) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
}

// ── documents ────────────────────────────────────────────────────────────
const PLAN_WORDS = 'plans?|roadmaps?|todos?|backlog|scratch|next|milestones?|proposals?|rfcs?|briefs?|design'
const PLAN_DIR = new RegExp(`^(${PLAN_WORDS})$`, 'i')
const PLAN_STEM = new RegExp(`^(?:\\d{4}-?\\d{2}-?\\d{2}[-_ ]?)?(?:.*[-_. ])?(${PLAN_WORDS})(?:[-_. ].*)?$`, 'i')
/** `brief-writer`, `plan-template`, `design-system`: about how such things are made, not one of them. */
const NOT_THE_PLAN = /(^|[-_. ])(plan|plans|brief|briefs|design|next|todo|proposal|rfc|roadmap|milestone|scratch|backlog)[-_. ]?(writer|reviewer|editor|maker|planner|agent|persona|prompt|template|format|schema|guide|guidelines|rules|system|tokens|opinions|patterns|principles|language|philosophy|decisions|js|auth|app|mode|how-?to|instructions)s?$/i
const INSTRUCTION_DIR = /(^|\/)(skills?|prompts?|personas?|roles?|characters?|agents?|commands|rules|instructions|templates?|schemas?|examples?|samples?|fixtures|testdata|tests?|handoffs?|reports?|reviews?|audits?|changelogs?|guides?|how-?tos?|tutorials?|reference|manual|handbook|blog|\.[^/]+|node_modules)\//i
/** A page that explains how something is thought out, for whoever uses it: nothing in it is still to be done. */
const EXPLAINS = /\bdesign (?:decisions|principles|guidelines|opinions|philosophy|patterns|system|language|tokens)\b/i
const GUIDANCE = /^(agents|claude|gemini|copilot-instructions|cursorrules|conventions|contributing|code_of_conduct|security|skill|readme|changelog|index)$/i
/** A document that says what someone means to do: by the folder it stands in or its own name, never an agent's guidance file. */
export function isPlan(path: string): boolean {
  const segs = path.split('/')
  const stem = segs.pop()!.replace(/\.[^.]+$/, '')
  if (GUIDANCE.test(stem) || stem.startsWith('_') || NOT_THE_PLAN.test(stem) || INSTRUCTION_DIR.test(path)) return false
  return segs.some((s) => PLAN_DIR.test(s)) || PLAN_STEM.test(stem)
}
/** A text written to a model: an agent's or a skill's front matter, or an opening that tells the reader who to be. */
export function isInstruction(text: string, meta: Record<string, unknown>): boolean {
  if (typeof meta.name === 'string' && typeof meta.description === 'string') return true
  if (['tools', 'allowed-tools', 'model', 'temperature', 'persona', 'role'].some((k) => k in meta)) return true
  const body = text.replace(/^---\r?\n[\s\S]{0,4000}?\n---\r?\n/, '').slice(0, 1500).split('\n').filter((l) => l.trim() && !l.startsWith('#'))[0] ?? ''
  return /^\W*(?:you are|you[’']re|your (?:task|job|role) is|act as)\b/i.test(body)
}
/** Its title: front matter, else the first heading, else its file name in words. */
export function docTitle(path: string, text: string): { title: string; meta: Record<string, unknown> } {
  let meta: Record<string, unknown> = {}
  const fm = /^---\r?\n([\s\S]{0,4000}?)\r?\n---\r?\n/.exec(text)
  if (fm) { const y = yaml(fm[1]); if (y && typeof y === 'object' && !Array.isArray(y)) meta = y }
  const body = fm ? text.slice(fm[0].length) : text
  const h = (typeof meta.title === 'string' && meta.title.trim()) || /^#\s+(.+?)\s*#*\s*$/m.exec(body.replace(/^(```|~~~)[\s\S]*?^\1/gm, ''))?.[1] || /^([^\n]+)\n={3,}\s*$/m.exec(body)?.[1]
  const base = posix.basename(path).replace(/\.[^.]+$/, '')
  const name = /^(readme|index)$/i.test(base) && path.includes('/') ? `${posix.basename(posix.dirname(path))} ${base}` : base
  return { title: sentence(h ? h.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*_`]/g, '') : name.replace(/[-_]+/g, ' '), 140) || base, meta }
}

// ── the measure ──────────────────────────────────────────────────────────
export async function measure(repo: string, head: string): Promise<Measured> {
  const tree = await listTree(repo, head)
  const paths = new Set(tree.map((f) => f.path))
  const code: { f: TreeFile; lang: string }[] = []
  const docs: TreeFile[] = []
  const manifests: TreeFile[] = []
  const settings: TreeFile[] = []
  for (const f of tree) {
    if (isPapers(f.path) || f.size > MAX_BLOB || refuse(f.path) || isLock(f.path)) continue
    if (isManifest(f.path)) manifests.push(f)
    else if (settings.length < 400 && isSettings(f)) settings.push(f)
    if (isDocFile(f.path) && !isVendored(f.path)) { if (docs.length < 3000) docs.push(f) } else if (!isBinaryName(f.path) && isSource(f.path)) code.push({ f, lang: languageOf(f.path)! })
  }
  const byLang = new Map<string, { files: number; lines: number }>()
  const sources: SourceFile[] = []
  const seen: Seen[] = []
  const docOut: CodeDoc[] = []
  const tells = new Set<string>()
  const witness = createWitness()
  const want = [...code.map((c) => c.f), ...docs, ...manifests, ...settings]
  await readBlobs(repo, want.map((f) => f.sha), (i, body) => {
    const f = want[i]
    if (i < code.length) {
      if (isLfsPointer(body) || body.subarray(0, 4096).includes(0)) return
      const lines = countLines(body)
      if (looksGenerated(body, lines)) return
      const lang = code[i].lang
      const l = byLang.get(lang) ?? { files: 0, lines: 0 }
      l.files++; l.lines += lines
      byLang.set(lang, l)
      sources.push({ path: f.path, sha: f.sha, lines, language: lang })
      witness.code(f.path, lang, body)
      if (body.includes('node:sqlite') && /^(Type|Java)Script$/.test(lang) && /from ['"]node:sqlite['"]|require\(['"]node:sqlite['"]\)/.test(body.toString('latin1'))) tells.add('SQLite')
      if (lang === 'Python' && /^\s*import sqlite3\b/m.test(body.toString('latin1'))) tells.add('SQLite')
    } else if (i < code.length + docs.length) {
      const text = body.toString('utf8')
      const { title, meta } = docTitle(f.path, text.slice(0, 20_000))
      docOut.push({
        path: f.path, title, words: (text.match(/\S+/g) ?? []).length,
        record: natureOf({ path: f.path, title, meta }).record, ...(isPlan(f.path) && !EXPLAINS.test(title) && !isInstruction(text, meta) ? { plan: true } : {}),
      })
      witness.paper(f.path, text)
    } else if (i >= want.length - settings.length) witness.settings(f.path, body.toString('utf8'), body)
    else { const dir = posix.dirname(f.path); if (body.length <= 400_000) { const text = body.toString('utf8'); seen.push({ path: f.path, dir: dir === '.' ? '' : dir, base: posix.basename(f.path), text }); witness.settings(f.path, text, body) } }
  })
  sources.sort((a, b) => a.path.localeCompare(b.path))
  const tests = sources.filter((s) => isTestFile(s.path)).map((s) => s.path)
  const m = readManifests(seen, paths, tests)
  for (const t of tells) m.stack.add(t)
  const [at, hot] = await Promise.all([docDates(repo, head, docOut), hotFiles(repo, head, new Set(sources.map((s) => s.path)))])
  for (const d of docOut) { const t = at.get(d.path); if (t) d.at = t }
  docOut.sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path))
  const stack = [...m.stack].map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).slice(0, 10).map((x) => x.s)
  const languages = [...byLang].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.lines - a.lines)
  return {
    sources, evidence: witness.done(sources, [...m.stack]),
    facts: {
      head, at: new Date().toISOString(), files: tree.length, lines: languages.reduce((n, l) => n + l.lines, 0), languages,
      stack, commands: chooseCommands(m.commands), docs: docOut, tests: { files: tests.length }, env: [...m.env], hot, services: [...m.services.values()].slice(0, 30),
    },
  }
}

/** When each document last changed, from one walk of the log. */
async function docDates(repo: string, head: string, docs: CodeDoc[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!head || !docs.length) return out
  const want = new Set(docs.map((d) => d.path))
  const r = await git(repo, ['log', '--no-renames', '--format=%x01%ct', '--name-only', '-z', '-n', '6000', head, '--', ...[...new Set(docs.map((d) => d.path.includes('/') ? d.path.split('/')[0] : d.path))].slice(0, 400)], { timeout: 15_000 })
  for (const chunk of r.out.split('\x01').slice(1)) {
    const [when, ...files] = chunk.split('\0')
    for (const raw of files) { const f = raw.replace(/^\n/, ''); if (want.has(f) && !out.has(f)) out.set(f, iso(when)) }
    if (out.size === want.size) break
  }
  return out
}
/** The source files that changed most in the last 90 days. */
export async function hotFiles(repo: string, head: string, sources: Set<string>): Promise<CodeFacts['hot']> {
  if (!head) return []
  const r = await git(repo, ['log', '--no-merges', '--no-renames', '--since=90.days', '--format=', '--name-only', '-z', '-n', '4000', head], { timeout: 15_000 })
  const n = new Map<string, number>()
  for (const raw of r.out.split('\0')) { const f = raw.replace(/^\n+/, ''); if (f && sources.has(f) && !isBuilt(f)) n.set(f, (n.get(f) ?? 0) + 1) }
  return [...n].map(([path, changes]) => ({ path, changes })).sort((a, b) => b.changes - a.changes || a.path.localeCompare(b.path)).slice(0, 12)
}

// ── what a project would want at hand ────────────────────────────────────
type Found = Resource & { from: string }
/** Resources read out of the repository: its page, its site, the commands worth having at hand, its folder, its services. */
export function resourcesOf(facts: CodeFacts, where: { path: string; remote?: { name: string; url?: string }; homepage?: string }): Found[] {
  const out: Found[] = []
  const add = (id: string, r: Omit<Found, 'id'>) => { if (!out.some((x) => x.value === r.value)) out.push({ id: `found-${id}`, ...r }) }
  if (where.remote?.url) add('remote', { kind: 'link', label: where.remote.name, value: where.remote.url, note: 'Where the code is hosted', from: 'the git remote' })
  if (where.homepage) add('site', { kind: 'link', label: 'Its site', value: where.homepage, from: 'package.json' })
  const worth = facts.commands.filter((c) => c.kind !== 'other')
  const per: Partial<Record<CommandKind, number>> = {}
  worth.filter((c) => (per[c.kind] = (per[c.kind] ?? 0) + 1) <= 3).slice(0, 10).forEach((c, i) => add(`cmd-${i + 1}`, { kind: 'command', label: c.label, value: c.run, group: 'Commands', from: c.from }))
  add('folder', { kind: 'path', label: 'The folder', value: where.path, from: 'this project' })
  for (const s of facts.services.slice(0, 12)) {
    if (/\.(service|timer)$/.test(s.name)) add(`unit-${s.name}`, { kind: 'command', label: `Is ${s.name} running`, value: `systemctl --user status ${s.name}`, group: 'Services', from: s.from })
    else add(`svc-${s.name}`, { kind: 'note', label: s.name, value: `${s.name} is a service named in ${s.from}`, group: 'Services', from: s.from })
  }
  return out
}
/** `homepage` of the top package.json, when it is a web address. */
export async function homepageOf(repo: string, head: string): Promise<string | undefined> {
  const f = (await listTree(repo, head)).find((x) => x.path === 'package.json')
  if (!f || f.size > MAX_BLOB) return undefined
  let page: string | undefined
  await readBlobs(repo, [f.sha], (_i, b) => { const h = json(b.toString('utf8'))?.homepage; if (typeof h === 'string' && /^https?:\/\/[^\s@]+$/.test(h)) page = h })
  return page
}
