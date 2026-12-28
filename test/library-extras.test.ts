import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { Actor } from '../shared/types.ts'

const rootTmp = mkdtempSync(join(tmpdir(), 'miracle-library-extras-'))
const dataDir = join(rootTmp, 'data')
const fakeHome = join(rootTmp, 'home')
const bareRepo = join(rootTmp, 'acme-vendor.git')
const seedWork = join(rootTmp, 'acme-seed')
const filesShelfDir = join(rootTmp, 'local-vendor-files')
const customAgyDir = join(rootTmp, 'custom-agy')
const projectRepo = join(rootTmp, 'proj-docs')
const outsideDir = join(rootTmp, 'outside')
const versionFile = join(rootTmp, 'installed-version.txt')
const versionScript = join(rootTmp, 'print-version.mjs')

mkdirSync(dataDir, { recursive: true })
mkdirSync(fakeHome, { recursive: true })
mkdirSync(filesShelfDir, { recursive: true })
mkdirSync(customAgyDir, { recursive: true })
mkdirSync(outsideDir, { recursive: true })

// Helper script for versionCommand (no shell needed, executed directly via process.execPath).
writeFileSync(versionFile, '100\n')
writeFileSync(
  versionScript,
  `import { readFileSync } from 'node:fs'\nconst v = readFileSync(${JSON.stringify(versionFile)}, 'utf8').trim()\nconsole.log('version: ' + v + ' (deadbeef)')\n`,
)

// Build a real local bare git repo with tags b100 and b200 + sparse vs excluded paths.
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], {
    encoding: 'utf8',
  }).trim()
}
execFileSync('git', ['init', '--bare', '-q', '-b', 'main', bareRepo])
mkdirSync(seedWork, { recursive: true })
execFileSync('git', ['init', '-q', '-b', 'main', seedWork])
mkdirSync(join(seedWork, 'docs'), { recursive: true })
mkdirSync(join(seedWork, 'src'), { recursive: true })
writeFileSync(join(seedWork, 'docs', 'guide.md'), '# Acme Server\n\n## Flags\nUse `--ctx-size 4096` for initial context window.\n')
writeFileSync(join(seedWork, 'docs', 'api.rst'), 'Acme REST API\n=============\n\nEndpoints\n---------\nPOST /v1/completions accepts prompt_v100_token.\n')
writeFileSync(join(seedWork, 'docs', 'notes.txt'), 'Plaintext release notes for acme_plain_v100.\n')
writeFileSync(join(seedWork, 'src', 'secret.md'), '# Internal Only\nOUTSIDE_SPARSE_PATH_TOKEN should never be checked out.\n')
git(seedWork, 'add', '.')
git(seedWork, 'commit', '-qm', 'v100 release')
git(seedWork, 'tag', 'b100')
const commitB100 = git(seedWork, 'rev-parse', 'HEAD')

// Second commit tagged b200.
writeFileSync(join(seedWork, 'docs', 'guide.md'), '# Acme Server\n\n## Flags\nUse `--ctx-size 8192` and `--flash-attn` in build 200.\n')
git(seedWork, 'add', '.')
git(seedWork, 'commit', '-qm', 'v200 release')
git(seedWork, 'tag', 'b200')
const commitB200 = git(seedWork, 'rev-parse', 'HEAD')

git(seedWork, 'remote', 'add', 'origin', bareRepo)
git(seedWork, 'push', '-q', 'origin', 'main', '--tags')

// Seed local files vendor shelf.
writeFileSync(join(filesShelfDir, 'manual.rst'), 'Widget Manual\n=============\n\nCalibration\n-----------\nSet flux_capacitor_gain to 42.\n')

// Seed default agy transcript directories (JSON + JSONL + malformed + noise + auth.json).
mkdirSync(join(fakeHome, '.config', 'agy', 'sessions'), { recursive: true })
mkdirSync(join(fakeHome, '.agy', 'conversations'), { recursive: true })
mkdirSync(join(fakeHome, '.local', 'share', 'agy', 'chats'), { recursive: true })

writeFileSync(
  join(fakeHome, '.config', 'agy', 'sessions', 'session-json.json'),
  JSON.stringify({
    title: 'Tailscale Setup Chat',
    messages: [
      { role: 'user', content: 'How do I expose port 7440 over tailscale serve?' },
      { role: 'model', parts: [{ thought: true, text: 'AGY_THOUGHT_NOISE' }, { text: 'Run tailscale serve --bg 7440 for agydefaultjson.' }] },
    ],
  }),
)
writeFileSync(
  join(fakeHome, '.config', 'agy', 'auth.json'),
  JSON.stringify({ role: 'user', content: 'AGY_AUTH_SECRET_MUST_NOT_INDEX' }),
)
writeFileSync(
  join(fakeHome, '.config', 'agy', 'sessions', 'corrupt.json'),
  '{ this is definitely not valid json',
)
writeFileSync(
  join(fakeHome, '.agy', 'conversations', 'session-jsonl.jsonl'),
  [
    'not-valid-json-line',
    JSON.stringify({ type: 'system', content: 'AGY_SYSTEM_NOISE' }),
    JSON.stringify({ type: 'tool_use', name: 'bash', input: { cmd: 'AGY_TOOL_NOISE' } }),
    JSON.stringify({ role: 'user', content: 'Debug systemd unit for miracle agydefaultjsonl.' }),
    JSON.stringify({ role: 'assistant', content: [{ type: 'thinking', text: 'AGY_THINK_NOISE' }, { type: 'text', text: 'Check journalctl --user -u miracle.' }] }),
  ].join('\n') + '\n',
)
writeFileSync(
  join(fakeHome, '.local', 'share', 'agy', 'chats', 'gemini-style.json'),
  JSON.stringify({
    contents: [
      { role: 'user', parts: [{ text: 'Explain agylocalshare caching.' }] },
      { role: 'model', parts: [{ text: 'Use incremental mtime and size checks.' }] },
    ],
  }),
)

// Seed custom agy dir for scriptorium.agyDir setting test.
writeFileSync(
  join(customAgyDir, 'custom-chat.json'),
  JSON.stringify([
    { sender: 'user', text: 'Custom directory agycustomdirjson query.' },
    { sender: 'agent', text: 'Custom directory reply.' },
  ]),
)
writeFileSync(
  join(customAgyDir, 'custom-stream.jsonl'),
  JSON.stringify({ type: 'user_message', text: 'Custom stream agycustomdirjsonl.' }) + '\n',
)

// Seed a project git repository for doc drafts + apply-draft tests.
mkdirSync(join(projectRepo, 'src'), { recursive: true })
mkdirSync(join(projectRepo, 'docs'), { recursive: true })
execFileSync('git', ['init', '-q', '-b', 'main', projectRepo])
writeFileSync(
  join(projectRepo, 'README.md'),
  '# Demo Project\n\n## Configuration\nDefault port is 3000.\n\n## Usage\nRun `npm start`.\n',
)
writeFileSync(join(projectRepo, 'src', 'a.ts'), 'export const PORT = 3000\n')
writeFileSync(join(projectRepo, 'src', 'b.ts'), 'export const HOST = "127.0.0.1"\n')
writeFileSync(join(projectRepo, 'src', 'c.ts'), 'export const MODE = "prod"\n')
git(projectRepo, 'add', '.')
git(projectRepo, 'commit', '-qm', 'initial commit')

// Recent commits modifying 3 code files without updating README.md.
writeFileSync(join(projectRepo, 'src', 'a.ts'), 'export const PORT = 7440\n')
writeFileSync(join(projectRepo, 'src', 'b.ts'), 'export const HOST = "127.0.0.1"\nexport const SECURE = true\n')
writeFileSync(join(projectRepo, 'src', 'c.ts'), 'export const MODE = "tailnet"\n')
git(projectRepo, 'add', '.')
git(projectRepo, 'commit', '-qm', 'switch default port to 7440')

// Outside files for path-confinement negative tests.
const outsideFile = join(outsideDir, 'escape.md')
writeFileSync(outsideFile, 'OUTSIDE_ORIGINAL_CONTENT\n')
const siblingEscape = join(rootTmp, 'escape.md')
writeFileSync(siblingEscape, 'SIBLING_ORIGINAL_CONTENT\n')
symlinkSync(outsideFile, join(projectRepo, 'docs', 'sneaky-link.md'))

const origHome = process.env.HOME
process.env.MIRACLE_DATA = dataDir
process.env.HOME = fakeHome
delete process.env.MIRACLE_DEV

const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { ToolError } = await import('../server/core/tools.ts')
const { register: registerScriptorium } = await import('../server/scriptorium/index.ts')
const { register: registerVigil } = await import('../server/vigil/index.ts')

const OWNER: Actor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' }
const MEMBER: Actor = { kind: 'you', id: 'alex', name: 'Alex', role: 'member' }
const VIEWER: Actor = { kind: 'you', id: 'pat', name: 'Pat', role: 'viewer' }
const AGENT: Actor = { kind: 'agent', id: 'bot-1', name: 'Bot' }

let currentActor: Actor = OWNER

const app = new Hono()
app.onError((err, c) => {
  const status = err instanceof ToolError ? err.status : 500
  return c.json({ error: err.message }, status as any)
})
app.use('/api/*', async (c, next) => {
  c.set('actor', currentActor)
  await next()
})

const core = makeCore(app)

// Track Seraph calls to verify lane === 'vigil'.
const seraphCalls: { lane: string; label: string }[] = []
let docDraftEnabled = false
core.choir = {
  state: () => ({
    provider: 'llama.cpp',
    reachable: true,
    models: [{ id: 'local-qwen', role: 'large', loaded: true }],
    queue: { you: 0, errands: 0, vigil: 0 },
    today: { calls: 0, tokensIn: 0, tokensOut: 0, cloudUsd: 0 },
  }),
  complete: async (opts) => {
    seraphCalls.push({ lane: opts.lane, label: opts.label })
    if (opts.label === 'vigil:docs:draft') {
      return {
        text: '',
        json: {
          path: 'README.md',
          oldText: 'Default port is 3000.',
          newText: 'Default port is 7440.',
          section: 'Configuration',
        },
        usage: { in: 40, out: 20 },
        model: 'local-qwen',
      }
    }
    if (opts.label === 'vigil:docs' && docDraftEnabled) {
      return {
        text: '',
        json: {
          behind: true,
          what: ['README.md still documents port 3000 instead of 7440.'],
          doc: 'README.md',
        },
        usage: { in: 30, out: 15 },
        model: 'local-qwen',
      }
    }
    return {
      text: '',
      json: { behind: false, what: [] },
      usage: { in: 10, out: 5 },
      model: 'local-qwen',
    }
  },
}

const fakeProjects = [
  {
    id: 'demo',
    name: 'Demo',
    path: projectRepo,
    status: 'active',
    goals: ['Ship docs'],
    dispensation: 'ask_first',
    plugins: [],
    stats: { leaves: 0, done: 0, working: 0, blocked: 0, review: 0 },
    updatedAt: core.now(),
    brief: 'Demo project.',
    plan: [],
    specs: [],
    ledger: [],
    decisions: [],
    remembrance: [],
    scratch: '',
  },
]
core.services.ladder = {
  list: () => fakeProjects,
  get: (id: string) => fakeProjects.find((p) => p.id === id),
}

const VENDOR_URL = 'https://docs.vendor.org/acme.git'
const SNEAKY_URL = 'https://sneaky.vendor.org/private.git'

registerScriptorium(core, {
  lookup: async (host) => {
    if (host === 'docs.vendor.org') return ['93.184.216.34']
    if (host === 'sneaky.vendor.org') return ['10.0.0.42']
    return ['93.184.216.34']
  },
  gitRemoteMap: {
    [VENDOR_URL]: bareRepo,
  },
})

const vigil = registerVigil(core, { timer: false })

async function req(method: string, path: string, body?: unknown, actor: Actor = OWNER) {
  currentActor = actor
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() as any }
}

after(() => {
  process.env.HOME = origHome
  rmSync(rootTmp, { recursive: true, force: true })
})

describe('Brief u: vendor shelves, agy transcripts, and doc drafts', () => {
  it('ships llama.cpp and ComfyUI default shelves disabled until fetched, and restricts shelf routes to owners', async () => {
    const res = await req('GET', '/api/library/shelves')
    assert.equal(res.status, 200)
    const ids = res.json.map((s: any) => s.id)
    assert.ok(ids.includes('llama-cpp'))
    assert.ok(ids.includes('comfyui'))
    for (const def of res.json) {
      assert.equal(def.enabled, false)
      assert.equal(def.fetched, false)
    }

    // Non-owners cannot read, edit, or fetch shelves.
    for (const actor of [MEMBER, VIEWER, AGENT]) {
      assert.equal((await req('GET', '/api/library/shelves', undefined, actor)).status, 403)
      assert.equal((await req('PUT', '/api/library/shelves', [], actor)).status, 403)
      assert.equal((await req('POST', '/api/library/shelves/llama-cpp/fetch', undefined, actor)).status, 403)
    }
  })

  it('fetches a vendor shelf from a local bare git repo (shallow + sparse), indexes md/rst/txt with shelf and version, and records commit', async () => {
    const shelves = [
      {
        id: 'acme',
        title: 'Acme Docs',
        source: { kind: 'git', url: VENDOR_URL, paths: ['docs'] },
        versionCommand: [process.execPath, versionScript],
        refTemplate: 'b{version}',
        enabled: false,
      },
      {
        id: 'local-widgets',
        title: 'Local Widgets',
        source: { kind: 'files', dir: filesShelfDir },
        version: '3.4',
        enabled: true,
      },
      {
        id: 'missing-tool',
        title: 'Missing Tool Docs',
        source: { kind: 'files', dir: filesShelfDir },
        versionCommand: ['nonexistent-binary-miracle-test-xyz', '--version'],
        enabled: true,
      },
    ]
    const put = await req('PUT', '/api/library/shelves', shelves)
    assert.equal(put.status, 200)

    const fetched = await req('POST', '/api/library/shelves/acme/fetch')
    assert.equal(fetched.status, 200)
    assert.equal(fetched.json.commit, commitB100)
    assert.equal(fetched.json.ref, 'b100')
    assert.equal(fetched.json.version, '100')
    assert.equal(fetched.json.docs, 3)
    assert.equal(fetched.json.shelf.enabled, true)
    assert.equal(fetched.json.shelf.fetched, true)

    // Verify checkout lives under dataDir/library/vendor/acme, is shallow, and honored sparse paths.
    const vendorDir = join(dataDir, 'library', 'vendor', 'acme')
    assert.ok(existsSync(join(vendorDir, 'docs', 'guide.md')))
    assert.ok(existsSync(join(vendorDir, 'docs', 'api.rst')))
    assert.ok(existsSync(join(vendorDir, 'docs', 'notes.txt')))
    assert.equal(existsSync(join(vendorDir, 'src', 'secret.md')), false, 'sparse checkout must omit excluded paths')
    assert.equal(git(vendorDir, 'rev-list', '--count', 'HEAD'), '1', 'checkout must be shallow')

    // Verify md, rst, and txt search hits carry shelf and version.
    const mdHits = (await req('GET', '/api/library/search?q=4096&scope=acme')).json as any[]
    assert.equal(mdHits.length, 1)
    assert.equal(mdHits[0].shelf, 'acme')
    assert.equal(mdHits[0].version, '100')
    assert.equal(mdHits[0].doc.version, '100')

    const rstHits = (await req('GET', '/api/library/search?q=prompt_v100_token')).json as any[]
    assert.equal(rstHits.length, 1)
    assert.equal(rstHits[0].shelf, 'acme')
    assert.equal(rstHits[0].version, '100')
    assert.match(rstHits[0].section, /Endpoints/)

    const txtHits = (await req('GET', '/api/library/search?q=acme_plain_v100')).json as any[]
    assert.equal(txtHits.length, 1)
    assert.equal(txtHits[0].shelf, 'acme')
    assert.equal(txtHits[0].version, '100')

    // Excluded path was never indexed.
    const secretHits = (await req('GET', '/api/library/search?q=OUTSIDE_SPARSE_PATH_TOKEN')).json as any[]
    assert.equal(secretHits.length, 0)

    // Local files shelf also indexes with shelf and version.
    const filesHits = (await req('GET', '/api/library/search?q=flux_capacitor_gain&scope=local-widgets')).json as any[]
    assert.equal(filesHits.length, 1)
    assert.equal(filesHits[0].shelf, 'local-widgets')
    assert.equal(filesHits[0].version, '3.4')

    // Lector tool also returns shelf and version on vendor hits.
    const toolHits = await core.tools.call('lector.search', { query: 'prompt_v100_token' }, { actor: AGENT }) as any[]
    assert.equal(toolHits.length, 1)
    assert.equal(toolHits[0].shelf, 'acme')
    assert.equal(toolHits[0].version, '100')

    // Scroll recorded the fetch.
    const events = core.scroll.query({ type: 'library.shelf.fetched', limit: 5 })
    assert.ok(events.some((e) => e.data?.shelf === 'acme' && e.data?.commit === commitB100))
  })

  it('refuses non-https git URLs, URLs with credentials, private hosts, and DNS resolving to private IPs', async () => {
    const badUrls = [
      'http://github.com/org/repo.git',
      'file:///tmp/some-repo.git',
      'ssh://git@github.com/org/repo.git',
      'https://user:secret@github.com/org/repo.git',
      'https://127.0.0.1/repo.git',
      'https://localhost/repo.git',
      'https://10.0.0.1/repo.git',
      'https://192.168.1.50/repo.git',
      'https://172.16.0.10/repo.git',
      'https://100.64.0.5/repo.git',
      'https://mybox.tailnet.ts.net/repo.git',
      'https://[::1]/repo.git',
    ]
    for (const url of badUrls) {
      const r = await req('PUT', '/api/library/shelves', [
        { id: 'bad', title: 'Bad', source: { kind: 'git', url, paths: ['docs'] } },
      ])
      assert.equal(r.status, 400, `expected 400 for ${url}, got ${r.status}`)
    }

    // DNS-resolved private address is refused on fetch.
    const current = (await req('GET', '/api/library/shelves')).json
    const put = await req('PUT', '/api/library/shelves', [
      ...current,
      { id: 'sneaky', title: 'Sneaky', source: { kind: 'git', url: SNEAKY_URL, paths: ['docs'] } },
    ])
    assert.equal(put.status, 200)

    const fetched = await req('POST', '/api/library/shelves/sneaky/fetch')
    assert.equal(fetched.status, 400)
    assert.match(fetched.json.error, /private|refused/i)
    assert.equal(existsSync(join(dataDir, 'library', 'vendor', 'sneaky')), false)
  })

  it('raises one Vigil finding (not many) when installed version changes, skips unrunnable commands, and resolves after refetch', async () => {
    // Bump installed version from 100 -> 200.
    writeFileSync(versionFile, '200\n')

    const r1 = await vigil.run('docs', true)
    assert.equal(r1.outcome, 'done')
    const r2 = await vigil.run('docs', true)
    assert.equal(r2.outcome, 'done')
    const r3 = await vigil.run('docs', true)
    assert.equal(r3.outcome, 'done')

    const shelfFindings = vigil.findings().filter((f) => f.kind === 'docs' && f.title.includes('Acme Docs'))
    assert.equal(shelfFindings.length, 1, 'repeated runs must keep strictly one finding, not many')
    assert.match(shelfFindings[0].title, /100/)
    assert.match(shelfFindings[0].title, /200/)
    assert.match(shelfFindings[0].body, /b200/)
    assert.match(shelfFindings[0].body, /\/api\/library\/shelves\/acme\/fetch/)

    // Unrunnable versionCommand reports skipped internally and raises no finding.
    const missingFindings = vigil.findings().filter((f) => f.title.includes('Missing Tool Docs'))
    assert.equal(missingFindings.length, 0)
    const checks = await core.services.scriptorium.shelves.checkVersions()
    const skippedCheck = checks.find((c: any) => c.shelf.id === 'missing-tool')
    assert.equal(skippedCheck?.status, 'skipped')

    // Refetch acme -> now pulls b200 and indexes updated docs with version 200.
    const refetched = await req('POST', '/api/library/shelves/acme/fetch')
    assert.equal(refetched.status, 200)
    assert.equal(refetched.json.commit, commitB200)
    assert.equal(refetched.json.ref, 'b200')
    assert.equal(refetched.json.version, '200')

    const newHits = (await req('GET', '/api/library/search?q=8192&scope=acme')).json as any[]
    assert.equal(newHits.length, 1)
    assert.equal(newHits[0].shelf, 'acme')
    assert.equal(newHits[0].version, '200')

    // Next Vigil docs run resolves the finding automatically.
    await vigil.run('docs', true)
    const afterResolve = vigil.findings().filter((f) => f.kind === 'docs' && f.title.includes('Acme Docs'))
    assert.equal(afterResolve.length, 0)
  })

  it('indexes agy transcripts in both JSON and JSONL formats, skips unparseable files, tags hits with source: agy, and honours scriptorium.agyDir', async () => {
    const jsonHits = (await req('GET', '/api/library/search?q=agydefaultjson')).json as any[]
    assert.equal(jsonHits.length, 1)
    assert.equal(jsonHits[0].source, 'agy')
    assert.equal(jsonHits[0].doc.scope, 'agy')
    assert.equal(jsonHits[0].doc.source, 'transcript')

    const jsonlHits = (await req('GET', '/api/library/search?q=agydefaultjsonl')).json as any[]
    assert.equal(jsonlHits.length, 1)
    assert.equal(jsonlHits[0].source, 'agy')

    const localShareHits = (await req('GET', '/api/library/search?q=agylocalshare')).json as any[]
    assert.equal(localShareHits.length, 1)
    assert.equal(localShareHits[0].source, 'agy')

    // Noise and auth.json must never be indexed.
    for (const secret of ['AGY_THOUGHT_NOISE', 'AGY_SYSTEM_NOISE', 'AGY_TOOL_NOISE', 'AGY_THINK_NOISE', 'AGY_AUTH_SECRET_MUST_NOT_INDEX']) {
      const h = (await req('GET', `/api/library/search?q=${secret}`)).json as any[]
      assert.equal(h.length, 0, `noise should not be indexed: ${secret}`)
    }

    // Setting scriptorium.agyDir switches discovery live.
    core.settings.set('scriptorium.agyDir', customAgyDir, OWNER)
    const customJson = (await req('GET', '/api/library/search?q=agycustomdirjson')).json as any[]
    assert.equal(customJson.length, 1)
    assert.equal(customJson[0].source, 'agy')

    const customJsonl = (await req('GET', '/api/library/search?q=agycustomdirjsonl')).json as any[]
    assert.equal(customJsonl.length, 1)
    assert.equal(customJsonl[0].source, 'agy')

    const toolAgy = await core.tools.call('lector.search', { query: 'agycustomdirjson' }, { actor: AGENT }) as any[]
    assert.equal(toolAgy.length, 1)
    assert.equal(toolAgy[0].source, 'agy')

    // Default dir files no longer indexed once custom agyDir is set.
    const oldHits = (await req('GET', '/api/library/search?q=agydefaultjson')).json as any[]
    assert.equal(oldHits.length, 0)
  })

  it('writes doc drafts via Seraph vigil lane and enforces owner-only + path-confined + uncommitted apply-draft', async () => {
    // Reset prior docs run history so git log --since includes the project's recent code commits.
    core.db.prepare("DELETE FROM vigil_runs WHERE office = 'docs'").run()
    docDraftEnabled = true
    seraphCalls.length = 0
    const run = await vigil.run('docs', true)
    assert.equal(run.outcome, 'done')

    // Verify Seraph was called strictly on the vigil lane.
    assert.ok(seraphCalls.some((c) => c.label === 'vigil:docs:draft' && c.lane === 'vigil'))

    const finding = vigil.findings({ project: 'demo' }).find((f) => f.kind === 'docs')
    assert.ok(finding, 'expected a docs finding for demo project')
    assert.ok(finding.rung, 'expected a proposed rung alongside the draft')
    assert.deepEqual(finding.draft, {
      path: 'README.md',
      oldText: 'Default port is 3000.',
      newText: 'Default port is 7440.',
      section: 'Configuration',
    })

    // Vigil must never edit the repo by itself.
    assert.ok(readFileSync(join(projectRepo, 'README.md'), 'utf8').includes('Default port is 3000.'))

    // Non-owners are refused (403).
    for (const actor of [MEMBER, VIEWER, AGENT]) {
      const denied = await req('POST', `/api/vigil/findings/${finding.id}/apply-draft`, undefined, actor)
      assert.equal(denied.status, 403, `expected 403 for ${actor.id}`)
    }
    assert.ok(readFileSync(join(projectRepo, 'README.md'), 'utf8').includes('Default port is 3000.'))

    // Path confinement negative probes: traversal, absolute path, .git, symlink escape.
    const badDrafts = [
      { id: 'fnd_trav', path: '../escape.md', oldText: 'SIBLING_ORIGINAL_CONTENT', newText: 'HACKED' },
      { id: 'fnd_abs', path: outsideFile, oldText: 'OUTSIDE_ORIGINAL_CONTENT', newText: 'HACKED' },
      { id: 'fnd_git', path: '.git/config', oldText: '[core]', newText: '[hacked]' },
      { id: 'fnd_sym', path: 'docs/sneaky-link.md', oldText: 'OUTSIDE_ORIGINAL_CONTENT', newText: 'HACKED' },
    ]
    for (const bd of badDrafts) {
      core.db.prepare(
        'INSERT INTO vigil_findings (id,key,office,kind,title,body,project,draft,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(
        bd.id,
        `test:${bd.id}`,
        'docs',
        'docs',
        'Bad draft',
        'Test',
        'demo',
        JSON.stringify({ path: bd.path, oldText: bd.oldText, newText: bd.newText }),
        core.now(),
      )
      const res = await req('POST', `/api/vigil/findings/${bd.id}/apply-draft`, undefined, OWNER)
      assert.equal(res.status, 400, `expected 400 for confined path probe: ${bd.path}`)
    }
    assert.equal(readFileSync(outsideFile, 'utf8'), 'OUTSIDE_ORIGINAL_CONTENT\n')
    assert.equal(readFileSync(siblingEscape, 'utf8'), 'SIBLING_ORIGINAL_CONTENT\n')

    // Stale oldText returns 409 without touching file.
    core.db.prepare(
      'INSERT INTO vigil_findings (id,key,office,kind,title,body,project,draft,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(
      'fnd_stale',
      'test:stale',
      'docs',
      'docs',
      'Stale draft',
      'Test',
      'demo',
      JSON.stringify({ path: 'README.md', oldText: 'TEXT_THAT_DOES_NOT_EXIST', newText: 'NEW' }),
      core.now(),
    )
    assert.equal((await req('POST', '/api/vigil/findings/fnd_stale/apply-draft', undefined, OWNER)).status, 409)

    // Owner applies the valid draft -> working tree updated, never committed, Scroll appended.
    const commitsBefore = git(projectRepo, 'rev-list', '--count', 'HEAD')
    const applied = await req('POST', `/api/vigil/findings/${finding.id}/apply-draft`, undefined, OWNER)
    assert.equal(applied.status, 200)
    assert.equal(applied.json.ok, true)
    assert.equal(applied.json.path, 'README.md')

    const readmeAfter = readFileSync(join(projectRepo, 'README.md'), 'utf8')
    assert.ok(readmeAfter.includes('Default port is 7440.'))
    assert.equal(readmeAfter.includes('Default port is 3000.'), false)

    // Uncommitted change only — never commits.
    const status = git(projectRepo, 'status', '--porcelain=v1', '--', 'README.md')
    assert.equal(status, 'M README.md')
    assert.equal(git(projectRepo, 'rev-list', '--count', 'HEAD'), commitsBefore)

    // Finding is now closed and Scroll recorded the apply.
    assert.equal(vigil.findings({ project: 'demo' }).some((f) => f.id === finding.id), false)
    const scrollEvents = core.scroll.query({ type: 'vigil.draft.applied', project: 'demo', limit: 5 })
    assert.ok(scrollEvents.some((e) => e.data?.finding === finding.id && e.data?.path === 'README.md'))
  })
})
