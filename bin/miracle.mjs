#!/usr/bin/env node
// The `miracle` command: start, stop, check, update and back up the hub that lives in this folder.
// Plain Node, no dependencies, so it works even when the install is half broken.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync, chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The folder this copy of Miracle is in (symlinks followed). */
const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..')
/** Installed by the installer: <base>/<version>/ with a `current` link beside the versions. */
const BASE = dirname(ROOT)
const INSTALLED = existsSync(join(ROOT, 'VERSION')) && isLink(join(BASE, 'current'))
/** The path a service should use: through `current`, so an update takes effect on restart. */
const HOME_DIR = INSTALLED ? join(BASE, 'current') : ROOT

const MAC = process.platform === 'darwin'
const LINUX = process.platform === 'linux'
const MARK = 'Written by "miracle service install"'
const UNIT = join(process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(homedir(), '.config'), 'systemd', 'user', 'miracle.service')
const LABEL = 'net.miracle.hub'
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
const MAC_LOG = join(homedir(), 'Library', 'Logs', 'Miracle', 'hub.log')

// Node calls its built-in database experimental; that notice is noise to the person reading this.
process.removeAllListeners('warning')
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w.message) })

class Stop extends Error {}
const stop = (message) => { throw new Stop(message) }
const say = (line = '') => console.log(line)

function isLink(path) {
  try { return lstatSync(path).isSymbolicLink() } catch { return false }
}

function miracleVersion(root = ROOT) {
  try { return readFileSync(join(root, 'VERSION'), 'utf8').trim() } catch { /* a source checkout */ }
  try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version } catch { return 'unknown' }
}

// ── settings ────────────────────────────────────────────────────────────────

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** The environment the installed service runs with, so `miracle status` looks where the service does. */
function serviceEnv() {
  const env = {}
  try {
    if (MAC) {
      const block = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(readFileSync(PLIST, 'utf8'))?.[1] ?? ''
      for (const m of block.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) env[unxml(m[1])] = unxml(m[2])
    } else {
      for (const line of readFileSync(UNIT, 'utf8').split('\n')) {
        const m = /^Environment="?([A-Za-z_][A-Za-z0-9_]*)=(.*?)"?\s*$/.exec(line)
        if (m) env[m[1]] = m[2].replace(/\\(["\\])/g, '$1').replace(/%h/g, homedir()).replace(/%%/g, '%')
      }
    }
  } catch { /* no service */ }
  return env
}

/** What is set in this shell wins over what the service file says. */
function effectiveEnv() {
  return { ...serviceEnv(), ...process.env }
}

// Keep in step with resolveDataDir in server/core/config.ts.
function resolveDataDir(e = effectiveEnv(), cwd = ROOT) {
  if (e.MIRACLE_DATA) return resolve(cwd, e.MIRACLE_DATA)
  const here = resolve(cwd, 'data')
  if (e.MIRACLE_DEV === '1' || existsSync(join(here, 'miracle.db'))) return here
  if (MAC) return join(homedir(), 'Library', 'Application Support', 'Miracle')
  if (process.platform === 'win32') return join(e.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Miracle')
  return join(e.XDG_DATA_HOME && isAbsolute(e.XDG_DATA_HOME) ? e.XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'miracle')
}

const port = () => Number(effectiveEnv().MIRACLE_PORT || 7440)
const host = () => effectiveEnv().MIRACLE_HOST || '127.0.0.1'
function address() {
  let h = host()
  if (h === '0.0.0.0') h = '127.0.0.1'
  else if (h === '::') h = '::1'
  return `http://${h.includes(':') ? `[${h}]` : h}:${port()}`
}

async function getJson(url, timeoutMs = 2000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

/** The hub's public answer about itself, or null when no Miracle answers there. */
async function hubState(timeoutMs = 2000) {
  try {
    const s = await getJson(`${address()}/api/auth/state`, timeoutMs)
    return typeof s?.setup === 'boolean' ? s : null
  } catch { return null }
}

async function waitForHub(seconds = 60) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) {
    const s = await hubState(1000)
    if (s) return s
    await new Promise((r) => setTimeout(r, 500))
  }
  return null
}

const portFree = () => new Promise((done) => {
  const s = createServer()
  s.once('error', () => done(false))
  s.listen(port(), host(), () => s.close(() => done(true)))
})

function onPath(name, path = process.env.PATH ?? '') {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const file = join(dir, name)
    try {
      if (statSync(file).isFile()) { accessSync(file, constants.X_OK); return file }
    } catch { /* keep looking */ }
  }
  return null
}

/** Run a command the person should see the output of. */
function show(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (r.error) stop(`Could not run ${cmd}: ${r.error.message}`)
  return r.status ?? 1
}
const quiet = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' })

/** Environment the hub always gets: git must not wander above an installed copy and treat a parent folder as Miracle's. */
function hubEnv() {
  return INSTALLED ? { GIT_CEILING_DIRECTORIES: BASE } : {}
}

// ── start and the background service ────────────────────────────────────────

async function start() {
  if (!existsSync(join(ROOT, 'node_modules', 'tsx'))) stop(`Miracle's packages are not installed. Run:  cd "${ROOT}" && npm ci`)
  if (await hubState()) stop(`Miracle is already running at ${address()}.`)
  if (!(await portFree())) stop(`Something else is using port ${port()}. Set MIRACLE_PORT to another number and try again.`)
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: ROOT, stdio: 'inherit', env: { ...effectiveEnv(), ...hubEnv() } })
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig))
  await new Promise((done) => child.on('exit', (code) => { process.exitCode = code ?? 0; done() }))
}

const serviceFile = () => (MAC ? PLIST : UNIT)
const serviceInstalled = () => (MAC || LINUX) && existsSync(serviceFile())
function needPlatform() {
  if (!MAC && !LINUX) stop('The background service works on Linux and macOS. Elsewhere, use Docker or "miracle start".')
}
function needSystemd() {
  if (quiet('systemctl', ['--user', 'show-environment']).status !== 0) {
    stop('This computer has no systemd user session, so Miracle cannot install a service here. Run "miracle start" instead, or have your own init system run it.')
  }
}

/** The way to this Node that survives its upgrades: Homebrew and others keep a steady link on PATH to a versioned folder. */
function nodePath() {
  const found = onPath('node')
  if (found && isAbsolute(found) && !found.includes('fnm_multishells') && realpathSync(found) === realpathSync(process.execPath)) return found
  return process.execPath
}

/** PATH for the service: services start with a bare one, and errands need to find node, git and coding agents. */
function servicePath() {
  const parts = [dirname(nodePath()), ...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/bin']
  // Version managers make throwaway folders for each shell; they are gone after a reboot.
  return [...new Set(parts.filter((p) => p && isAbsolute(p) && !p.includes('fnm_multishells')))].join(delimiter)
}

function serviceVars() {
  const old = serviceEnv()
  const pick = (k, fallback) => process.env[k] || old[k] || fallback
  const env = {
    ...old,
    PATH: servicePath(),
    NODE_ENV: 'production',
    MIRACLE_DEV: '0',
    MIRACLE_HOST: pick('MIRACLE_HOST', '127.0.0.1'),
    MIRACLE_PORT: String(pick('MIRACLE_PORT', 7440)),
    ...hubEnv(),
  }
  for (const k of ['MIRACLE_DATA', 'XDG_DATA_HOME', 'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'MIRACLE_MODEL']) {
    // A key in your shell is only copied along when an address for it is too.
    if (k === 'OPENAI_API_KEY' && !old[k] && !pick('OPENAI_BASE_URL')) continue
    const v = pick(k)
    if (v) env[k] = k === 'MIRACLE_DATA' ? resolve(process.env[k] ? process.cwd() : HOME_DIR, v) : v
  }
  return env
}

function unitText(env) {
  const q = (s) => String(s).replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `# ${MARK}. Running that again rewrites this file.
# Your own additions belong in:  systemctl --user edit miracle
[Unit]
Description=Miracle personal hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${HOME_DIR.replace(/%/g, '%%')}
${Object.entries(env).map(([k, v]) => `Environment="${k}=${q(v)}"`).join('\n')}
ExecStart="${q(nodePath())}" --import tsx server/index.ts
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`
}

function plistText(env) {
  const s = (v) => `<string>${xml(String(v))}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by miracle service install. Running that again rewrites this file. -->
<plist version="1.0">
<dict>
  <key>Label</key>${s(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[nodePath(), '--import', 'tsx', 'server/index.ts'].map(s).join('\n    ')}
  </array>
  <key>WorkingDirectory</key>${s(HOME_DIR)}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>${s(v)}`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key>${s(MAC_LOG)}
  <key>StandardErrorPath</key>${s(MAC_LOG)}
</dict>
</plist>
`
}

const domain = () => `gui/${process.getuid()}`
const loaded = () => quiet('launchctl', ['print', `${domain()}/${LABEL}`]).status === 0
async function bootstrap() {
  // launchd can take a moment to let go of a job that was just removed.
  for (let i = 0; i < 10; i++) {
    const r = quiet('launchctl', ['bootstrap', domain(), PLIST])
    if (r.status === 0 || loaded()) return
    await new Promise((done) => setTimeout(done, 500))
  }
  stop(`launchd would not load ${PLIST}. Try:  launchctl bootstrap ${domain()} "${PLIST}"`)
}

async function serviceInstall(force) {
  needPlatform()
  if (LINUX) needSystemd()
  const file = serviceFile()
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8')
    if (!text.includes('miracle service install')) {
      if (!force) stop(`${file} already exists and was not written by this command, so it was left alone.\nTo replace it (a copy is kept), run:  miracle service install --force`)
      copyFileSync(file, `${file}.bak`)
      say(`Kept a copy of the old service file at ${file}.bak`)
    }
  }
  const env = serviceVars()
  mkdirSync(dirname(file), { recursive: true })
  // The file can hold a model key, so only you may read it.
  writeFileSync(file, MAC ? plistText(env) : unitText(env), { mode: 0o600 })
  chmodSync(file, 0o600)
  if (MAC) {
    mkdirSync(dirname(MAC_LOG), { recursive: true })
    if (loaded()) quiet('launchctl', ['bootout', `${domain()}/${LABEL}`])
    await bootstrap()
    say('Miracle now runs in the background and starts when you log in.')
  } else {
    if (show('systemctl', ['--user', 'daemon-reload'])) stop('systemd could not reload.')
    if (show('systemctl', ['--user', 'enable', 'miracle.service'])) stop('systemd could not enable the service.')
    if (show('systemctl', ['--user', 'restart', 'miracle.service'])) stop('The service did not start. See:  miracle logs')
    say('Miracle now runs in the background.')
    const linger = quiet('loginctl', ['show-user', userInfo().username, '--property=Linger'])
    if (!/Linger=yes/.test(linger.stdout ?? '')) {
      say(`To keep it running after you log out, and to start it at boot, run once:  sudo loginctl enable-linger ${userInfo().username}`)
    }
  }
}

function serviceRemove() {
  needPlatform()
  if (!serviceInstalled()) return say('No Miracle service is installed.')
  if (!readFileSync(serviceFile(), 'utf8').includes('miracle service install')) stop(`${serviceFile()} was not written by this command, so it was left alone.`)
  if (MAC) quiet('launchctl', ['bootout', `${domain()}/${LABEL}`])
  else quiet('systemctl', ['--user', 'disable', '--now', 'miracle.service'])
  rmSync(serviceFile())
  if (LINUX) quiet('systemctl', ['--user', 'daemon-reload'])
  say('The service is removed. Your data is where it was.')
}

function needService() {
  needPlatform()
  if (!serviceInstalled()) stop('No Miracle service is installed. Install it with "miracle service install", or if you ran "miracle start", press Ctrl+C in that window.')
}

async function stopService() {
  needService()
  if (MAC) { if (loaded() && show('launchctl', ['bootout', `${domain()}/${LABEL}`])) stop('launchd could not stop Miracle.') }
  else if (show('systemctl', ['--user', 'stop', 'miracle.service'])) stop('systemd could not stop Miracle.')
  say('Miracle is stopped.')
}

async function restartService() {
  needService()
  if (MAC) {
    if (loaded()) { if (show('launchctl', ['kickstart', '-k', `${domain()}/${LABEL}`])) stop('launchd could not restart Miracle.') }
    else await bootstrap()
  } else if (show('systemctl', ['--user', 'restart', 'miracle.service'])) stop('systemd could not restart Miracle.')
  if (await waitForHub()) say(`Miracle is running at ${address()}`)
  else stop('Miracle was restarted but does not answer yet. See:  miracle logs')
}

function logs() {
  if (MAC) {
    if (!existsSync(MAC_LOG)) stop(`There is no log yet (${MAC_LOG}).`)
    process.exitCode = show('tail', ['-n', '100', '-f', MAC_LOG])
  } else {
    if (!onPath('journalctl')) stop('journalctl is not on this computer. "miracle start" prints the log as it runs.')
    process.exitCode = show('journalctl', ['--user', '-u', 'miracle', '-f'])
  }
}

// ── looking ─────────────────────────────────────────────────────────────────

async function status() {
  const s = await hubState()
  say(`Miracle ${miracleVersion()}`)
  say(`Running:      ${s ? 'yes' : 'no'}`)
  say(`Address:      ${address()}`)
  say(`Data folder:  ${resolveDataDir()}`)
  say(`Owner:        ${!s ? 'unknown while it is not running' : s.setup ? 'none yet. Open the address and create your account ("miracle setup-code" shows the code).' : 'yes'}`)
  say(`Service:      ${serviceInstalled() ? 'installed' : 'not installed'}`)
  if (!s) process.exitCode = 3
}

function setupCode() {
  const file = join(resolveDataDir(), 'setup-code')
  if (!existsSync(file)) stop('There is no setup code. Either an owner already exists, or Miracle has not started yet.')
  say(readFileSync(file, 'utf8').trim())
}

async function open() {
  if (!(await hubState())) say('Miracle does not answer yet. Start it with "miracle start" or "miracle restart".')
  const url = address()
  const opener = MAC ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  if (MAC || process.platform === 'win32' || onPath(opener)) spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  say(url)
}

const AGENTS = ['claude', 'codex', 'gemini', 'opencode', 'goose', 'copilot', 'qwen', 'cursor-agent', 'kimi', 'agy', 'hermes', 'pi']
const MODEL_SERVERS = [
  ['Ollama', 'http://127.0.0.1:11434/api/tags'],
  ['LM Studio', 'http://127.0.0.1:1234/v1/models'],
  ['llama.cpp', 'http://127.0.0.1:8080/v1/models'],
  ['Seraph', 'http://127.0.0.1:6226/api/health'],
]

async function doctor() {
  let problems = 0
  const ok = (m) => say(`ok       ${m}`)
  const warn = (m) => say(`warn     ${m}`)
  const problem = (m) => { problems++; say(`problem  ${m}`) }

  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major > 22 || (major === 22 && minor >= 13)) ok(`Node ${process.versions.node}.`)
  else problem(`Node ${process.versions.node} is too old; install Node 22.13 or newer from nodejs.org.`)

  try { const { DatabaseSync } = await import('node:sqlite'); new DatabaseSync(':memory:').close(); ok('The built-in database (node:sqlite) loads.') }
  catch { problem('This Node has no built-in database (node:sqlite); install an official Node 22.13 or newer.') }

  if (existsSync(join(ROOT, 'node_modules', 'tsx'))) ok('Packages are installed.')
  else problem(`Packages are missing; run "npm ci" in ${ROOT}.`)

  if (existsSync(join(ROOT, 'web', 'dist', 'index.html'))) ok('The web app is built.')
  else problem(`The web app is not built; run "npm run build" in ${ROOT}.`)

  const data = resolveDataDir()
  try {
    // Look without making the folder: a check should change nothing.
    let at = data
    while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
    accessSync(at, constants.W_OK)
    ok(`The data folder can be written: ${data}`)
  } catch { problem(`The data folder cannot be written: ${data}. Fix its permissions or set MIRACLE_DATA.`) }

  const state = await hubState()
  if (state) ok(`Miracle answers at ${address()}.`)
  else {
    if (await portFree()) warn(`Miracle is not running; port ${port()} is free. Start it with "miracle service install" or "miracle start".`)
    else problem(`Port ${port()} is taken by something that is not answering as Miracle; stop it, or set MIRACLE_PORT to another number.`)
  }

  const found = []
  await Promise.all(MODEL_SERVERS.map(async ([name, url]) => {
    try { await getJson(url, 1500); found.push(`${name} (port ${new URL(url).port})`) } catch { /* not there */ }
  }))
  if (found.length) ok(`Model servers answering here: ${found.sort().join(', ')}. Add one under Settings, Model sources.`)
  else if (effectiveEnv().OPENAI_BASE_URL) ok('A model source is given by OPENAI_BASE_URL.')
  else warn('No local model server answers; start one (for example Ollama), or add an online one under Settings, Model sources.')

  const path = serviceInstalled() ? serviceEnv().PATH || process.env.PATH : process.env.PATH
  const agents = AGENTS.filter((a) => onPath(a, path))
  if (agents.length) ok(`Coding agents found: ${agents.join(', ')}.`)
  else warn('No coding agent found; install one (for example claude, codex or opencode) if you want Miracle to run errands, then run "miracle service install" again.')

  if (LINUX) {
    const bwrap = onPath('bwrap', path)
    if (!bwrap) warn('bubblewrap is missing, so errands are not sandboxed; install the "bubblewrap" package.')
    else if (quiet(bwrap, ['--ro-bind', '/', '/', 'true']).status !== 0) warn('bubblewrap is installed but this system does not let it start, so errands are not sandboxed; allow unprivileged user namespaces for bwrap.')
    else ok('The errand sandbox (bubblewrap) works.')
  }

  if (onPath('git', path)) ok('git is installed.')
  else problem('git is missing; install it so Miracle can keep project history.')

  if (problems) process.exitCode = 1
}

// ── update and rollback ─────────────────────────────────────────────────────

const VERSION_NAME = /^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?$/

function needInstalled() {
  if (!INSTALLED) stop(`This copy was not set up by the installer (${ROOT}). Update a source checkout with:  git pull && npm ci && npm run build\nIn Docker, run on the host:  git pull && docker compose up -d --build`)
}

async function release(wanted) {
  const repo = process.env.MIRACLE_REPO || 'aschanken/miracle'
  const api = process.env.MIRACLE_RELEASES_URL || `https://api.github.com/repos/${repo}/releases`
  const url = wanted ? `${api}/tags/v${wanted.replace(/^v/, '')}` : `${api}/latest`
  let json
  try {
    const r = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'miracle' }, signal: AbortSignal.timeout(20_000) })
    if (r.status === 404) stop(wanted ? `There is no release ${wanted} in ${repo}.` : `There is no release in ${repo} yet.`)
    if (!r.ok) stop(`GitHub answered ${r.status}. It limits how often you may ask; try again later.`)
    json = await r.json()
  } catch (e) {
    if (e instanceof Stop) throw e
    stop(`Could not reach GitHub: ${e.message}`)
  }
  const version = String(json.tag_name ?? '').replace(/^v/, '')
  if (!VERSION_NAME.test(version)) stop('The release has a version number Miracle cannot read.')
  const asset = (name) => (json.assets ?? []).find((a) => a.name === name)?.browser_download_url
  const tarball = asset(`miracle-${version}.tar.gz`)
  const sum = asset(`miracle-${version}.tar.gz.sha256`)
  if (!tarball || !sum) stop(`Release ${version} has no download attached.`)
  return { version, tarball, sum }
}

async function download(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'miracle' }, signal: AbortSignal.timeout(300_000) })
  if (!r.ok) stop(`Download failed (${r.status}): ${url}`)
  return Buffer.from(await r.arrayBuffer())
}

function npmCommand() {
  const beside = join(dirname(process.execPath), 'npm')
  return existsSync(beside) ? beside : onPath('npm') ?? stop('npm was not found beside Node. Install Node from nodejs.org.')
}

const complete = (dir) => existsSync(join(dir, 'VERSION')) && existsSync(join(dir, 'node_modules', '.miracle-complete'))

/** Point <base>/<name> at a version, in one step. */
function point(name, version) {
  const tmp = join(BASE, `.${name}-${process.pid}`)
  rmSync(tmp, { force: true })
  symlinkSync(version, tmp)
  renameSync(tmp, join(BASE, name))
}
const linked = (name) => { try { return basename(readlinkSync(join(BASE, name))) } catch { return null } }

async function fetchVersion(rel) {
  const target = join(BASE, rel.version)
  if (complete(target)) return
  const work = mkdtempSync(join(BASE, '.new-'))
  try {
    say(`Downloading Miracle ${rel.version}...`)
    const file = join(work, 'miracle.tar.gz')
    const bytes = await download(rel.tarball)
    const want = String(await download(rel.sum)).trim().split(/\s+/)[0].toLowerCase()
    const got = createHash('sha256').update(bytes).digest('hex')
    if (got !== want) stop('The download does not match its checksum, so it was thrown away. Try again.')
    writeFileSync(file, bytes)
    if (show('tar', ['-xzf', file, '-C', work])) stop('Could not unpack the download.')
    const unpacked = join(work, `miracle-${rel.version}`)
    say('Installing its packages...')
    const env = { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` }
    if (show(npmCommand(), ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: unpacked, env })) stop('npm could not install the packages. Nothing was changed.')
    writeFileSync(join(unpacked, 'node_modules', '.miracle-complete'), '')
    rmSync(target, { recursive: true, force: true })
    renameSync(unpacked, target)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function switchTo(version) {
  const was = linked('current')
  point('current', version)
  if (was && was !== version) point('previous', was)
  if (serviceInstalled()) {
    // Ask the new copy to write the service file, so changes to it arrive with the update.
    const own = readFileSync(serviceFile(), 'utf8').includes('miracle service install')
    const args = own ? ['service', 'install'] : ['restart']
    if (show(process.execPath, [join(BASE, 'current', 'bin', 'miracle.mjs'), ...args])) stop('The new version is in place but did not start. See "miracle logs", or go back with "miracle rollback".')
    if (!(await waitForHub())) stop('The new version does not answer. See "miracle logs", or go back with "miracle rollback".')
    say(`Miracle ${version} is running at ${address()}`)
  } else {
    say(`Miracle ${version} is installed. If it is running, stop it and start it again.`)
  }
}

async function update(wanted) {
  needInstalled()
  const rel = await release(wanted)
  if (rel.version === linked('current') && complete(join(BASE, rel.version))) return say(`Miracle ${rel.version} is already installed.`)
  await fetchVersion(rel)
  await switchTo(rel.version)
  // Keep this version and the one before it.
  const keep = new Set([linked('current'), linked('previous')])
  for (const name of readdirSync(BASE)) {
    if (VERSION_NAME.test(name) && !keep.has(name) && existsSync(join(BASE, name, 'VERSION'))) rmSync(join(BASE, name), { recursive: true, force: true })
  }
}

async function rollback() {
  needInstalled()
  const before = linked('previous')
  if (!before || before === linked('current') || !existsSync(join(BASE, before, 'VERSION'))) stop('There is no earlier version to go back to.')
  say(`Going back to ${before}. Your data stays as it is now; if the older version cannot read it, run "miracle rollback" again to return.`)
  await switchTo(before)
}

// ── backup ──────────────────────────────────────────────────────────────────

// The same things the hub's own backup leaves out (server/ark-backup/index.ts).
const LEFT_OUT = new Set(['miracle.db', 'miracle.db-wal', 'miracle.db-shm', 'miracle.db-journal', 'backups', 'worktrees', 'tmp', 'cache', 'caches', '.cache'])

async function backup(to) {
  const data = resolveDataDir()
  const db = join(data, 'miracle.db')
  if (!existsSync(db)) stop(`There is no Miracle data in ${data}.`)
  const now = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const name = `miracle-backup-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.tar.gz`
  let out = resolve(to ?? name)
  if (existsSync(out) && statSync(out).isDirectory()) out = join(out, name)
  if (existsSync(out)) stop(`${out} already exists.`)
  const inData = (dirname(out) + sep).startsWith(resolve(data) + sep) && !(dirname(out) + sep).startsWith(join(data, 'backups') + sep)
  if (inData) stop('Choose a place outside the data folder.')
  mkdirSync(dirname(out), { recursive: true })

  const stage = mkdtempSync(join(tmpdir(), 'miracle-backup-'))
  try {
    // VACUUM INTO makes a whole, consistent copy of the database even while the hub is writing to it.
    const { DatabaseSync } = await import('node:sqlite')
    const live = new DatabaseSync(db)
    try {
      live.exec('PRAGMA busy_timeout = 10000')
      live.exec(`VACUUM INTO '${join(stage, 'miracle.db').replace(/'/g, "''")}'`)
    } finally { live.close() }
    const rest = readdirSync(data).filter((n) => !LEFT_OUT.has(n) && !n.startsWith('.tmp-')).map((n) => `./${n}`)
    const partial = `${out}.partial`
    writeFileSync(partial, '', { mode: 0o600 })
    const r = spawnSync('tar', ['-czf', partial, '-C', stage, 'miracle.db', ...(rest.length ? ['-C', data, ...rest] : [])], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, COPYFILE_DISABLE: '1' } })
    // GNU tar says 1 when a file changed while it was read; the archive is still whole.
    if (r.error || r.status === null || r.status > 1) { rmSync(partial, { force: true }); stop('tar could not write the backup.') }
    renameSync(partial, out)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  const sha = createHash('sha256').update(readFileSync(out)).digest('hex')
  writeFileSync(`${out}.sha256`, `${sha}  ${basename(out)}\n`, { mode: 0o600 })
  say(`Backup written: ${out}`)
  say('It holds your notes, your keys and the sign-in records, so keep it somewhere private.')
  say(`To restore into an empty folder:  node "${join(HOME_DIR, 'scripts', 'restore.mjs')}" "${out}" <empty folder>`)
}

// ── the command line ────────────────────────────────────────────────────────

const HELP = `Miracle ${miracleVersion()}

  miracle start                  run the hub in this window
  miracle service install        run it in the background, and at login
  miracle service remove         take that away again (your data stays)
  miracle stop | restart         the background service
  miracle status                 is it running, where, and is there an owner
  miracle logs                   follow the log
  miracle setup-code             the code for creating the first account
  miracle open                   open Miracle in the browser
  miracle doctor                 check this computer and say what to fix
  miracle update [--version v1.2.3]   get a newer release
  miracle rollback               go back to the release before
  miracle backup [file or folder]     copy your data into one file
  miracle version | help`

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2)
  switch (command) {
    case 'start': return start()
    case 'service':
      if (rest[0] === 'install') return serviceInstall(rest.includes('--force'))
      if (rest[0] === 'remove') return serviceRemove()
      return stop('Say "miracle service install" or "miracle service remove".')
    case 'stop': return stopService()
    case 'restart': return restartService()
    case 'status': return status()
    case 'logs': return logs()
    case 'setup-code': return setupCode()
    case 'open': return open()
    case 'doctor': return doctor()
    case 'update': {
      if (!rest.length) return update()
      const v = rest[0] === '--version' ? rest[1] : /^--version=(.+)$/.exec(rest[0])?.[1]
      if (!v) return stop('Use:  miracle update  or  miracle update --version v1.2.3')
      return update(v)
    }
    case 'rollback': return rollback()
    case 'backup': return backup(rest[0])
    case 'version': case '--version': case '-v': return say(miracleVersion())
    case 'help': case '--help': case '-h': return say(HELP)
    default: return stop(`There is no "miracle ${command}". Run "miracle help".`)
  }
}

main().catch((e) => {
  console.error(e instanceof Stop ? e.message : `Something went wrong: ${e?.message ?? e}`)
  process.exitCode = 1
})
