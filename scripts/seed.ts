// Seed a running Miracle hub via its public HTTP API so the UI has realistic data.
// Skips any route that returns 404 (module slice not merged yet).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE_URL = (process.env.MIRACLE_URL ?? 'http://127.0.0.1:7440').replace(/\/+$/, '')

interface ApiResult {
  status: number
  ok: boolean
  data: any
}

async function api(method: string, path: string, body?: unknown): Promise<ApiResult | null> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  })
  if (res.status === 404) {
    console.log(`  · skip ${method} ${path} (404 — slice not merged)`)
    return null
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    console.warn(`  ! ${method} ${path} -> ${res.status}:`, data?.error ?? data)
  }
  return { status: res.status, ok: res.ok, data }
}

const NOTES = [
  {
    title: 'Morning triage',
    category: 'inbox',
    body: '# Morning triage\n\n- Check overnight Vigil summary\n- Review open petitions on the Altar\n- Confirm Talent VRAM stays under spill line',
  },
  {
    title: 'Tailnet backup checklist',
    category: 'reference',
    body: '# Tailnet backup checklist\n\n1. Litestream replicates `data/miracle.db` continuously.\n2. Nightly git commit snapshots `data/notes/`.\n3. Verify restore quarterly into a temp directory.',
  },
  {
    title: 'Plugin ideas',
    category: 'ideas',
    body: '# Plugin ideas\n\n- **Calendar**: read-only tier-2 MCP exposing upcoming events.\n- **Home lab UPS**: tier-1 watchtower polling NUT status.\n- **Reading queue**: tier-3 panel with quick triage buttons.',
  },
  {
    title: 'Local model latency notes',
    category: 'research',
    body: '# Local model latency\n\nPrompt caching (`cache_prompt: true`) keeps coordinator wakes under 1.2s when the system prefix stays stable.',
  },
  {
    title: 'Meeting with Alex — Q1 roadmap',
    category: 'journal',
    body: '# Q1 roadmap sync\n\nAgreed to keep the core thin (TCEP) and push integrations into stdio MCP plugins.',
  },
  {
    title: 'Errand brief template',
    category: 'reference',
    body: '# Errand brief template\n\n- **Outcome:** single observable result\n- **Done when:** exact shell check command\n- **Out of scope:** files and behaviors to leave alone',
  },
  {
    title: 'Weekend hardware cleanup',
    category: 'inbox',
    body: '# Hardware cleanup\n\n- Blow dust out of RX 7900 XT shroud\n- Label Ethernet patch cables behind desk\n- Rotate spare NVMe into external enclosure',
  },
  {
    title: 'Reading notes — Designing Data-Intensive Applications',
    category: 'research',
    body: '# Append-only logs\n\nA single ordered event log (the Scroll) unifies live UI updates, audit trails, and coordinator wakes.',
  },
]

const PETITIONS = [
  {
    question: 'Switch nightly Vigil summary from 03:00 to 04:30 local?',
    context: 'System backups finish around 03:20, so moving Vigil avoids overlapping disk I/O.',
    options: [
      { label: 'Move Vigil to 04:30', consequence: 'Runs after backups finish' },
      { label: 'Keep at 03:00', consequence: 'No schedule change' },
    ],
    recommended: 0,
    undoable: true,
  },
  {
    question: 'Enable automatic cloud fallback for large errands when local GPU is busy?',
    context: 'Keeps errands moving during heavy local sessions, at a small API cost.',
    options: [
      { label: 'Allow cloud fallback', consequence: 'May incur API spend when local slot is full' },
      { label: 'Stay local-only', consequence: 'Errands queue until the local GPU is free' },
      { label: 'Ask per errand', consequence: 'Opens a petition whenever the queue is full' },
    ],
    recommended: 2,
    undoable: false,
  },
  {
    question: 'Archive completed errands older than 30 days from the default list?',
    context: 'Seals and Scroll history remain untouched; only the active list view stays shorter.',
    options: [
      { label: 'Archive after 30 days', consequence: 'Keeps active errand list compact' },
      { label: 'Keep all visible', consequence: 'Full history stays in the main list' },
    ],
    recommended: 0,
    undoable: true,
  },
]

const ARTIFACTS = [
  {
    title: 'Focus Timer',
    scope: 'global',
    capabilities: ['store'],
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Focus Timer</title>
<style>
  body { font-family: system-ui, sans-serif; background: #141418; color: #f4f1ea; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  .card { background: #1e1e24; padding: 2rem; border-radius: 12px; text-align: center; min-width: 260px; box-shadow: 0 8px 30px rgba(0,0,0,.35); }
  .time { font-size: 3.5rem; font-variant-numeric: tabular-nums; margin: .5rem 0 1.25rem; letter-spacing: 2px; }
  button { background: #c98a3a; color: #141418; border: 0; padding: .55rem 1.1rem; border-radius: 6px; font-weight: 600; cursor: pointer; margin: 0 .25rem; }
  button.sec { background: #2e2e38; color: #f4f1ea; }
</style></head>
<body><div class="card">
  <div>Focus Timer</div>
  <div class="time" id="t">25:00</div>
  <button id="toggle">Start</button>
  <button class="sec" id="reset">Reset</button>
</div>
<script>
  let left = 25 * 60, timer = null;
  const el = document.getElementById('t'), btn = document.getElementById('toggle');
  const draw = () => { el.textContent = String(Math.floor(left/60)).padStart(2,'0') + ':' + String(left%60).padStart(2,'0'); };
  btn.onclick = () => {
    if (timer) { clearInterval(timer); timer = null; btn.textContent = 'Start'; return; }
    btn.textContent = 'Pause';
    timer = setInterval(() => { if (left > 0) { left--; draw(); } else { clearInterval(timer); timer = null; btn.textContent = 'Done'; } }, 1000);
  };
  document.getElementById('reset').onclick = () => { clearInterval(timer); timer = null; left = 25 * 60; btn.textContent = 'Start'; draw(); };
</script></body></html>`,
  },
  {
    title: 'JSON Inspector',
    scope: 'global',
    capabilities: [],
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>JSON Inspector</title>
<style>
  body { font-family: ui-monospace, monospace; background: #141418; color: #e8e6df; margin: 0; padding: 1.5rem; display: grid; gap: 1rem; }
  textarea, pre { width: 100%; box-sizing: border-box; background: #1e1e24; color: #e8e6df; border: 1px solid #32323d; border-radius: 8px; padding: .85rem; font-size: 13px; }
  textarea { min-height: 140px; }
  pre { min-height: 140px; margin: 0; white-space: pre-wrap; }
  .err { color: #ef6f6c; }
</style></head>
<body>
  <textarea id="in">{"hub":"miracle","localFirst":true,"tiers":[1,2,3]}</textarea>
  <pre id="out"></pre>
<script>
  const input = document.getElementById('in'), out = document.getElementById('out');
  const fmt = () => {
    try { out.className = ''; out.textContent = JSON.stringify(JSON.parse(input.value), null, 2); }
    catch (e) { out.className = 'err'; out.textContent = e.message; }
  };
  input.addEventListener('input', fmt); fmt();
</script></body></html>`,
  },
  {
    title: 'Quick Checklist',
    scope: 'global',
    capabilities: ['store'],
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Quick Checklist</title>
<style>
  body { font-family: system-ui, sans-serif; background: #141418; color: #f4f1ea; margin: 0; padding: 1.5rem; max-width: 480px; }
  form { display: flex; gap: .5rem; margin-bottom: 1rem; }
  input { flex: 1; background: #1e1e24; color: #f4f1ea; border: 1px solid #32323d; border-radius: 6px; padding: .5rem .75rem; }
  button { background: #c98a3a; color: #141418; border: 0; border-radius: 6px; padding: .5rem .9rem; font-weight: 600; cursor: pointer; }
  li { list-style: none; padding: .45rem 0; display: flex; align-items: center; gap: .5rem; border-bottom: 1px solid #24242c; }
  ul { padding: 0; margin: 0; }
  .done { text-decoration: line-through; opacity: .55; }
</style></head>
<body>
  <form id="f"><input id="q" placeholder="Add an item..." required><button>Add</button></form>
  <ul id="list"></ul>
<script>
  const items = [{ text: 'Check Altar petitions', done: false }, { text: 'Inspect Watchtowers', done: true }];
  const ul = document.getElementById('list');
  const render = () => {
    ul.innerHTML = '';
    items.forEach((it, i) => {
      const li = document.createElement('li');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = it.done;
      cb.onchange = () => { it.done = cb.checked; render(); };
      const sp = document.createElement('span'); sp.textContent = it.text; if (it.done) sp.className = 'done';
      li.append(cb, sp); ul.append(li);
    });
  };
  document.getElementById('f').onsubmit = (e) => {
    e.preventDefault(); const q = document.getElementById('q');
    if (q.value.trim()) { items.unshift({ text: q.value.trim(), done: false }); q.value = ''; render(); }
  };
  render();
</script></body></html>`,
  },
]

function ensureSeedRepo(): string {
  const dir = join(tmpdir(), 'miracle-seed-project')
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'README.md'), '# Miracle Seed Project\n\nThrowaway repo used by `scripts/seed.ts`.\n')
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'seed@miracle.local'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Miracle Seed'], { cwd: dir })
    execFileSync('git', ['add', 'README.md'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init seed repo'], { cwd: dir })
  }
  return dir
}

async function main() {
  console.log(`Seeding Miracle at ${BASE_URL} ...`)

  const me = await api('GET', '/api/me')
  if (!me?.ok) {
    console.error('Could not reach Miracle hub at', BASE_URL)
    process.exit(1)
  }

  // 1. Notes (8 varied notes)
  let notesCreated = 0
  for (const n of NOTES) {
    const r = await api('POST', '/api/notes', n)
    if (r === null) break
    if (r.ok) notesCreated++
  }
  if (notesCreated) console.log(`  ✓ notes: ${notesCreated}`)

  // 2. Petitions (3 through petition.open)
  let petitionsCreated = 0
  for (const p of PETITIONS) {
    const r = await api('POST', '/api/tools/petition.open/call', { input: p })
    if (r === null) break
    if (r.ok) petitionsCreated++
  }
  if (petitionsCreated) console.log(`  ✓ petitions: ${petitionsCreated}`)

  // 3. Project (for errands, if Ladder is present) & 2 mock errands
  let projectId = 'seed-project'
  const projectsRes = await api('GET', '/api/projects')
  if (projectsRes?.ok && Array.isArray(projectsRes.data)) {
    if (projectsRes.data.length > 0) {
      projectId = projectsRes.data[0].id
    } else {
      const repoDir = ensureSeedRepo()
      const created = await api('POST', '/api/projects', { path: repoDir, name: 'Seed Project' })
      if (created?.ok && created.data?.id) projectId = created.data.id
    }
  }

  const ERRANDS = [
    {
      project: projectId,
      title: 'Add health check badge to README',
      brief: 'Update `README.md` with a short health check section and verify formatting.',
      worker: 'mock',
      start: true,
    },
    {
      project: projectId,
      title: 'Draft changelog entry for v0.1',
      brief: 'Write `CHANGELOG.md` summarizing initial Miracle hub capabilities.',
      worker: 'mock',
      start: true,
    },
  ]
  let errandsCreated = 0
  for (const e of ERRANDS) {
    const r = await api('POST', '/api/errands', e)
    if (r === null) break
    if (r.ok) errandsCreated++
  }
  if (errandsCreated) console.log(`  ✓ errands: ${errandsCreated}`)

  // 4. Artifacts (3 interactive HTML pages)
  let artifactsCreated = 0
  for (const a of ARTIFACTS) {
    const r = await api('POST', '/api/artifacts', a)
    if (r === null) break
    if (r.ok) artifactsCreated++
  }
  if (artifactsCreated) console.log(`  ✓ artifacts: ${artifactsCreated}`)

  // 5. Agent token
  const tokenRes = await api('POST', '/api/sigil/tokens', { id: 'seed-agent', name: 'Seed Agent' })
  if (tokenRes?.ok && tokenRes.data?.secret) {
    console.log(`  ✓ agent token (seed-agent): ${tokenRes.data.secret}`)
  }

  console.log('Seed complete.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
