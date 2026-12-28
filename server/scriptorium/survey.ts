// The Librarian's survey: a read-only look at the machine. A fixed list of commands, run by execFile (no shell),
// five seconds each, never sudo; a tool that is not installed is skipped and named under "Not seen". Linux first;
// elsewhere it reports what node:os knows and stops. Environment values, tokens and keys are never printed, and
// unit files are named, never dumped.
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import * as os from 'node:os'

export interface RunResult { ok: boolean; out: string; /** the program is not installed */ missing?: boolean }
export type Runner = (cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }) => Promise<RunResult>
export type Reader = (path: string) => string | undefined

export const execRunner: Runner = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeout ?? 5000, windowsHide: true, maxBuffer: 4_000_000, env: { ...process.env, LC_ALL: 'C', SYSTEMD_PAGER: '', PAGER: 'cat', SYSTEMD_COLORS: '0' } },
    (err, stdout) => resolve({ ok: !err, out: String(stdout ?? ''), missing: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' }))
})
export const fileReader: Reader = (p) => { try { return readFileSync(p, 'utf8') } catch { return undefined } }
/** Names in a folder, or undefined when it cannot be listed. */
export type Lister = (dir: string) => string[] | undefined
export const dirLister: Lister = (d) => { try { return readdirSync(d).sort() } catch { return undefined } }
/** Where the survey looks for a person's own files; tests point it at a temp folder. */
export interface SurveyEnv { home?: string; user?: string; list?: Lister }

export interface ServiceFact {
  active: string
  sub?: string
  description?: string
  workdir?: string
  exec?: string
  unitFile?: string
  pid?: number
  /** installed by the person (a unit file under their home), as against one their distribution ships */
  own: boolean
}
export interface PortFact { port: number; addr: string; process?: string; pid?: number; unit?: string }
export interface DiskFact { name: string; size?: string; fstype?: string; label?: string; mount?: string; partlabel?: string; depth: number }
export interface MachineFacts {
  platform: string
  host: string
  os: string
  kernel: string
  arch: string
  wsl?: string
  cpu?: { model: string; cores: number }
  memoryGiB?: number
  gpus: string[]
  disks: DiskFact[]
  boot: { entries: { id: string; label: string; active: boolean }[]; current?: string; order: string[] }
  fstab: { spec: string; mount: string; type: string }[]
  dualBoot?: { windows: string; linux?: string; default?: string }
  services: Record<string, ServiceFact>
  ports: PortFact[]
  containers: { name: string; image: string; state: string }[]
  tailnet?: { name: string; dns?: string; ips: string[] }
  remote?: RemoteFacts
  shell?: ShellFacts
  runtimes: Record<string, string>
  /** what could not be seen, in plain words */
  unseen: string[]
}
export interface Change { text: string; unit?: string }
export interface SshdSetting { name: string; value: string; file: string }
export interface RemoteFacts {
  /** whether an ssh server runs, and the unit that says so */
  sshd: { running?: boolean; unit?: string; ports: number[]; listening?: boolean; settings: SshdSetting[]; files: string[] }
  /** how many keys may log in as this person, and their comments only */
  authorizedKeys?: { count: number; comments: string[] }
  /** `Host` aliases in ~/.ssh/config: name, HostName and User only */
  hosts: { alias: string; hostName?: string; user?: string }[]
}
export interface ShellFacts {
  login?: string
  rcFiles: string[]
  /** prompt and plugin managers named plainly in an rc file */
  managers: string[]
  editor?: string
  tmux?: { version?: string; config?: string; prefix?: string; plugins?: string }
  wezterm?: { config: string; font?: string; scheme?: string }
}

const SECRETISH = /(token|secret|passw|passwd|apikey|api[-_]?key|auth|bearer|credential|private)/i
/** A command line as it may be shown: secret-looking values replaced. */
export function redactArgs(line: string): string {
  const parts = line.split(/\s+/).filter(Boolean)
  const out: string[] = []
  let hideNext = false
  for (const p of parts) {
    if (hideNext) { out.push('…'); hideNext = false; continue }
    const eq = p.indexOf('=')
    if (SECRETISH.test(eq > 0 ? p.slice(0, eq) : p)) {
      if (eq > 0) out.push(`${p.slice(0, eq)}=…`)
      else { out.push(p); hideNext = p.startsWith('-') }
      continue
    }
    if (/^[A-Za-z0-9+_=-]{24,}$/.test(p) && !p.includes('/')) { out.push('…'); continue }
    out.push(p)
  }
  return out.join(' ').slice(0, 300)
}

const isOwnUnitFile = (p?: string) => !!p && (p.startsWith(os.homedir() + '/') || p.startsWith('/etc/systemd/user/'))

function parseShowBlocks(out: string): Record<string, Record<string, string>> {
  const res: Record<string, Record<string, string>> = {}
  for (const block of out.split(/\n\s*\n/)) {
    const kv: Record<string, string> = {}
    for (const line of block.split('\n')) { const i = line.indexOf('='); if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1) }
    if (kv.Id) res[kv.Id] = kv
  }
  return res
}

/** Look the machine over. Every command is optional; whatever cannot be seen is said so. */
export async function collectFacts(run: Runner = execRunner, read: Reader = fileReader, platform: string = process.platform, env: SurveyEnv = {}): Promise<MachineFacts> {
  const f: MachineFacts = {
    platform, host: os.hostname(), os: `${os.type()} ${os.release()}`, kernel: os.release(), arch: os.arch(),
    gpus: [], disks: [], boot: { entries: [], order: [] }, fstab: [], services: {}, ports: [], containers: [], runtimes: {}, unseen: [],
  }
  const cpus = os.cpus()
  if (cpus.length) f.cpu = { model: cpus[0].model.trim(), cores: cpus.length }
  f.memoryGiB = Math.round(os.totalmem() / 2 ** 30)
  if (platform !== 'linux') {
    f.unseen.push(`This is ${platform}, not Linux: the survey reports only what Node knows about the machine.`)
    return f
  }
  const pretty = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(read('/etc/os-release') ?? '')?.[1]
  if (pretty) f.os = pretty
  const osrelease = (read('/proc/sys/kernel/osrelease') ?? os.release()).trim()
  if (/microsoft|wsl/i.test(osrelease)) f.wsl = /wsl2/i.test(osrelease) ? 'WSL 2' : 'WSL'

  const miss = (what: string) => f.unseen.push(what)
  const tryRun = async (cmd: string, args: string[], what: string): Promise<string | undefined> => {
    const r = await run(cmd, args)
    if (r.missing) { miss(`${what}: \`${cmd}\` is not installed.`); return undefined }
    if (!r.ok && !r.out.trim()) { miss(`${what}: \`${cmd}\` gave nothing.`); return undefined }
    return r.out
  }

  // Hardware
  const [lspci, nvsmi, rocm] = await Promise.all([run('lspci', []), run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader']), run('rocm-smi', ['--showproductname'])])
  if (nvsmi.ok && nvsmi.out.trim()) f.gpus.push(...nvsmi.out.trim().split('\n').map((l) => l.split(',').map((x) => x.trim()).filter(Boolean)).map(([n, mem, drv]) => `${n}${mem ? `, ${mem}` : ''}${drv ? `, driver ${drv}` : ''}`))
  else if (rocm.ok && rocm.out.trim()) f.gpus.push(...[...new Set(rocm.out.split('\n').filter((l) => /Card (series|model)/i.test(l)).map((l) => l.split(':').slice(2).join(':').trim()).filter(Boolean))])
  if (!f.gpus.length && lspci.ok) f.gpus.push(...lspci.out.split('\n').filter((l) => /VGA|3D controller|Display controller/.test(l)).map((l) => l.replace(/^\S+\s+[^:]+:\s*/, '').trim()))
  if (lspci.missing && nvsmi.missing && rocm.missing) miss('Graphics: none of `lspci`, `nvidia-smi` or `rocm-smi` is installed.')

  // Disks and boot
  const lsblk = await tryRun('lsblk', ['-J', '-o', 'NAME,SIZE,FSTYPE,LABEL,MOUNTPOINT,PARTLABEL'], 'Disks')
  if (lsblk) {
    try {
      const walk = (devs: any[], depth: number) => {
        for (const d of devs ?? []) {
          if (/^(loop|zram|ram)/.test(String(d.name))) continue
          f.disks.push({ name: String(d.name), depth, ...(d.size ? { size: String(d.size) } : {}), ...(d.fstype ? { fstype: String(d.fstype) } : {}), ...(d.label ? { label: String(d.label) } : {}), ...(d.mountpoint ? { mount: String(d.mountpoint) } : {}), ...(d.partlabel ? { partlabel: String(d.partlabel) } : {}) })
          walk(d.children, depth + 1)
        }
      }
      walk(JSON.parse(lsblk).blockdevices, 0)
    } catch { miss('Disks: `lsblk` answered in a shape the survey could not read.') }
  }
  const efi = await run('efibootmgr', [])
  if (efi.missing) miss('Boot entries: `efibootmgr` is not installed.')
  else if (!efi.ok) miss('Boot entries: `efibootmgr` could not read them (a legacy BIOS boot, or no EFI variables here).')
  else {
    f.boot.current = /^BootCurrent:\s*(\S+)/m.exec(efi.out)?.[1]
    f.boot.order = (/^BootOrder:\s*(\S+)/m.exec(efi.out)?.[1] ?? '').split(',').filter(Boolean)
    for (const m of efi.out.matchAll(/^Boot([0-9A-Fa-f]{4})(\*?)\s+(.+)$/gm)) f.boot.entries.push({ id: m[1], active: m[2] === '*', label: m[3].split('\t')[0].replace(/\s+(HD|PciRoot|VenHw|BBS)\(.*$/, '').trim() })
  }
  const fstab = read('/etc/fstab')
  if (fstab === undefined) miss('Mounts: `/etc/fstab` could not be read.')
  else for (const line of fstab.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const [spec, mount, type] = t.split(/\s+/)
    if (spec && mount && type) f.fstab.push({ spec, mount, type })
  }
  const label = (id?: string) => f.boot.entries.find((e) => e.id === id)?.label
  const win = f.boot.entries.find((e) => /windows boot manager/i.test(e.label))
  const ntfs = f.disks.find((d) => d.fstype === 'ntfs')
  if (win || ntfs) {
    const linux = f.boot.entries.find((e) => e !== win && /ubuntu|fedora|debian|arch|linux|grub|pop|mint|systemd|refind/i.test(e.label))
    f.dualBoot = { windows: win?.label ?? `an NTFS partition (${ntfs!.name}${ntfs!.label ? `, “${ntfs!.label}”` : ''})`, ...(linux ? { linux: linux.label } : {}), ...(label(f.boot.order[0]) ? { default: label(f.boot.order[0]) } : {}) }
  }

  // Services, with where each lives
  const units = await tryRun('systemctl', ['--user', 'list-units', '--type=service', '--all', '--no-legend', '--plain', '--no-pager'], 'User services')
  if (units) {
    const names: string[] = []
    for (const line of units.split('\n')) {
      const cols = line.replace(/^[^\w@.-]+/, '').trim().split(/\s+/)
      if (!cols[0]?.endsWith('.service')) continue
      names.push(cols[0])
      f.services[cols[0]] = { active: cols[2] ?? 'unknown', sub: cols[3], description: cols.slice(4).join(' ').slice(0, 160) || undefined, own: false }
    }
    if (names.length) {
      const show = await run('systemctl', ['--user', 'show', '--no-pager', '-p', 'Id', '-p', 'WorkingDirectory', '-p', 'ExecStart', '-p', 'FragmentPath', '-p', 'MainPID', ...names.slice(0, 80)])
      const blocks = show.ok ? parseShowBlocks(show.out) : {}
      for (const n of names) {
        const kv = blocks[n]
        if (!kv) continue
        const s = f.services[n]
        if (kv.WorkingDirectory) s.workdir = kv.WorkingDirectory.replace(/^!/, '')
        const argv = /argv\[\]=([^;]*)/.exec(kv.ExecStart ?? '')?.[1]?.trim()
        if (argv) s.exec = redactArgs(argv)
        if (kv.FragmentPath) s.unitFile = kv.FragmentPath
        const pid = Number(kv.MainPID)
        if (pid > 0) s.pid = pid
        s.own = isOwnUnitFile(kv.FragmentPath)
      }
    }
  }

  // Listening ports, tied to a unit where the process belongs to one
  const ss = await run('ss', ['-ltnpH'])
  if (ss.missing) miss('Ports: `ss` is not installed.')
  else if (ss.ok) {
    const seen = new Set<string>()
    for (const line of ss.out.split('\n')) {
      const cols = line.trim().split(/\s+/)
      const local = cols[3]
      if (!local) continue
      const i = local.lastIndexOf(':')
      const port = Number(local.slice(i + 1)), addr = local.slice(0, i).replace(/^\[|\]$/g, '').replace(/%\w+$/, '')
      if (!port || seen.has(`${addr}:${port}`)) continue
      seen.add(`${addr}:${port}`)
      const proc = /users:\(\("([^"]+)",pid=(\d+)/.exec(line)
      const p: PortFact = { port, addr, ...(proc ? { process: proc[1], pid: Number(proc[2]) } : {}) }
      if (p.pid) {
        const cg = read(`/proc/${p.pid}/cgroup`) ?? ''
        const unit = /\/([^/\n]+\.service)(\/|$)/m.exec(cg)?.[1] ?? Object.entries(f.services).find(([, s]) => s.pid === p.pid)?.[0]
        if (unit && f.services[unit]) p.unit = unit
      }
      f.ports.push(p)
    }
    f.ports.sort((a, b) => a.port - b.port || a.addr.localeCompare(b.addr))
  }

  // Containers, network, runtimes
  const docker = await run('docker', ['ps', '--format', '{{.Names}}\t{{.Image}}\t{{.State}}'])
  if (docker.ok) f.containers = docker.out.split('\n').filter(Boolean).map((l) => { const [name, image, state] = l.split('\t'); return { name, image, state: state ?? '' } }).sort((a, b) => a.name.localeCompare(b.name))
  else if (!docker.missing) miss('Containers: `docker ps` did not answer (the daemon is down, or this user may not ask it).')
  const ts = await run('tailscale', ['status', '--json'])
  if (ts.missing) miss('Network: `tailscale` is not installed.')
  else {
    try {
      const self = JSON.parse(ts.out).Self
      if (self) f.tailnet = { name: String(self.HostName ?? ''), ...(self.DNSName ? { dns: String(self.DNSName).replace(/\.$/, '') } : {}), ips: (self.TailscaleIPs ?? []).map(String) }
    } catch { miss('Network: `tailscale status` did not answer.') }
  }
  const versions: [string, string, string[]][] = [['node', 'node', ['--version']], ['python3', 'python3', ['--version']], ['git', 'git', ['--version']], ['docker', 'docker', ['--version']]]
  await Promise.all(versions.map(async ([name, cmd, args]) => {
    const r = await run(cmd, args)
    const v = /\d+\.\d+(\.\d+)?/.exec(r.out)?.[0]
    if (r.ok && v) f.runtimes[name] = v
  }))
  const absent = versions.filter(([n]) => !f.runtimes[n]).map(([n]) => n)
  if (absent.length) miss(`Runtimes not found: ${absent.join(', ')}.`)

  const home = env.home ?? os.homedir()
  const list = env.list ?? dirLister
  f.remote = await remoteFacts(run, read, list, home, f.ports)
  if (!f.remote.sshd.files.length) miss('Remote access: `/etc/ssh/sshd_config` could not be read.')
  f.shell = await shellFacts(run, read, home, env.user ?? (() => { try { return os.userInfo().username } catch { return '' } })())
  return f
}

// ── remote access and the shell: read-only, names and settings only ─────────
const SSHD_KEYS = ['Port', 'PasswordAuthentication', 'PubkeyAuthentication', 'PermitRootLogin', 'AllowUsers', 'KbdInteractiveAuthentication', 'ListenAddress']
/**
 * sshd's own rule: for most keywords the FIRST value it reads wins, and an `Include` is read where it stands (Ubuntu
 * puts `Include /etc/ssh/sshd_config.d/*.conf` at the top, so a drop-in beats the main file). A `Match` block applies
 * only to some connections, so the global settings stop there. `Port` and `ListenAddress` may be given more than once.
 */
export function sshdSettings(read: Reader, list: Lister, main = '/etc/ssh/sshd_config'): { settings: SshdSetting[]; files: string[] } {
  const settings: SshdSetting[] = []
  const files: string[] = []
  const wanted = new Map(SSHD_KEYS.map((k) => [k.toLowerCase(), k]))
  let stopped = false
  const expand = (pattern: string): string[] => {
    const abs = pattern.startsWith('/') ? pattern : `/etc/ssh/${pattern}`
    const i = abs.lastIndexOf('/')
    const dir = abs.slice(0, i), base = abs.slice(i + 1)
    if (!/[*?]/.test(base)) return [abs]
    const re = new RegExp(`^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
    return (list(dir) ?? []).filter((n) => re.test(n)).sort().map((n) => `${dir}/${n}`)
  }
  const readFile = (file: string, depth: number) => {
    if (depth > 4 || stopped) return
    const text = read(file)
    if (text === undefined) return
    files.push(file)
    for (const raw of text.split('\n')) {
      if (stopped) return
      const line = raw.replace(/#.*$/, '').trim()
      if (!line) continue
      const m = /^(\S+)\s*(?:=\s*|\s+)(.*)$/.exec(line)
      if (!m) continue
      const key = m[1].toLowerCase(), value = m[2].trim().replace(/^"(.*)"$/, '$1')
      if (key === 'match') { stopped = true; return }
      if (key === 'include') { for (const p of value.split(/\s+/)) for (const f of expand(p)) readFile(f, depth + 1); continue }
      const name = wanted.get(key)
      if (!name) continue
      const many = name === 'Port' || name === 'ListenAddress' || name === 'AllowUsers'
      if (!many && settings.some((s) => s.name === name)) continue
      settings.push({ name, value: value.slice(0, 200), file })
    }
  }
  readFile(main, 0)
  return { settings, files }
}

/** What an authorized_keys file says, without the keys: how many, and their comments. */
export function keyComments(text: string): { count: number; comments: string[] } {
  const comments: string[] = []
  let count = 0
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const at = parts.findIndex((p) => /^(ssh-|ecdsa-|sk-)/.test(p))
    if (at < 0) continue
    count++
    const comment = parts.slice(at + 2).join(' ').slice(0, 80)
    if (comment) comments.push(comment)
  }
  return { count, comments }
}

/** `Host` aliases in an ssh client config, with HostName and User and nothing else. */
export function sshHosts(text: string): RemoteFacts['hosts'] {
  const out: RemoteFacts['hosts'] = []
  let cur: RemoteFacts['hosts'] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim()
    const m = /^(\S+)\s*(?:=\s*|\s+)(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase(), value = m[2].trim()
    if (key === 'host') { cur = value.split(/\s+/).filter((a) => a && !/[*?!]/.test(a)).map((alias) => ({ alias })); out.push(...cur) }
    else if (key === 'match') cur = []
    else if (key === 'hostname') for (const h of cur) h.hostName ??= value.slice(0, 120)
    else if (key === 'user') for (const h of cur) h.user ??= value.slice(0, 60)
  }
  return out.slice(0, 60)
}

async function remoteFacts(run: Runner, read: Reader, list: Lister, home: string, ports: PortFact[]): Promise<RemoteFacts> {
  const { settings, files } = sshdSettings(read, list)
  const portVals = settings.filter((s) => s.name === 'Port').map((s) => Number(s.value)).filter((n) => n > 0)
  const sshdPorts = portVals.length ? portVals : files.length ? [22] : []
  const sshd: RemoteFacts['sshd'] = { ports: sshdPorts, settings, files }
  const show = await run('systemctl', ['show', '--no-pager', '-p', 'Id', '-p', 'ActiveState', '-p', 'LoadState', 'ssh.service', 'sshd.service'])
  if (show.ok) {
    const units = parseShowBlocks(show.out)
    const found = Object.values(units).find((u) => u.LoadState === 'loaded')
    if (found) { sshd.unit = found.Id; sshd.running = found.ActiveState === 'active' }
  }
  const listening = ports.filter((p) => sshdPorts.includes(p.port))
  if (ports.length) sshd.listening = listening.length > 0
  if (sshd.running === undefined && listening.some((p) => p.process === 'sshd')) sshd.running = true
  const ak = read(`${home}/.ssh/authorized_keys`)
  const cfg = read(`${home}/.ssh/config`)
  return { sshd, ...(ak !== undefined ? { authorizedKeys: keyComments(ak) } : {}), hosts: cfg ? sshHosts(cfg) : [] }
}

const RC_FILES = ['.bashrc', '.bash_profile', '.bash_aliases', '.profile', '.zshrc', '.zprofile', '.zshenv', '.config/fish/config.fish']
const MANAGERS: [RegExp, string][] = [[/\bstarship\b/, 'starship'], [/\boh-my-zsh\b|\$ZSH\/oh-my-zsh|\bZSH_THEME\b/, 'oh-my-zsh'], [/\bzinit\b/, 'zinit'], [/\bantigen\b/, 'antigen'], [/\bantidote\b/, 'antidote'], [/\bzplug\b/, 'zplug'], [/\bprezto\b/, 'prezto'], [/\bpowerlevel10k\b|\bp10k\b/, 'powerlevel10k'], [/\boh-my-posh\b/, 'oh-my-posh'], [/\boh-my-bash\b|\bOSH_THEME\b/, 'oh-my-bash'], [/\bbash-it\b/, 'bash-it'], [/\bfisher\b/, 'fisher'], [/\bzimfw\b/, 'zim'], [/\bblesh\b|ble\.sh/, 'ble.sh'], [/\batuin\b/, 'atuin'], [/\bzoxide\b/, 'zoxide']]
const word = (v?: string) => { const w = v?.trim().replace(/^["']|["']$/g, ''); return w && /^[\w./~+-]{1,40}$/.test(w) ? w : undefined }

async function shellFacts(run: Runner, read: Reader, home: string, user: string): Promise<ShellFacts> {
  const sh: ShellFacts = { rcFiles: [], managers: [] }
  const pw = read('/etc/passwd')
  const mine = user ? pw?.split('\n').find((l) => l.startsWith(`${user}:`)) : undefined
  if (mine) sh.login = word(mine.split(':')[6])
  const managers = new Set<string>()
  for (const rc of RC_FILES) {
    const text = read(`${home}/${rc}`)
    if (text === undefined) continue
    sh.rcFiles.push(`~/${rc}`)
    const live = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
    for (const [re, name] of MANAGERS) if (re.test(live)) managers.add(name)
    sh.editor ??= word(/^\s*(?:export\s+|set\s+-[gUx]+\s+)?EDITOR[=\s]\s*("[^"\n]*"|'[^'\n]*'|\S+)/m.exec(live)?.[1])
  }
  sh.managers = [...managers]
  const tmuxConf = [`${home}/.tmux.conf`, `${home}/.config/tmux/tmux.conf`].find((p) => read(p) !== undefined)
  const tv = await run('tmux', ['-V'])
  if (tmuxConf || (tv.ok && tv.out.trim())) {
    const t: NonNullable<ShellFacts['tmux']> = {}
    const v = /\d+\.\d+\w*/.exec(tv.out)?.[0]
    if (tv.ok && v) t.version = v
    if (tmuxConf) {
      t.config = tmuxConf.replace(home, '~')
      const conf = read(tmuxConf) ?? ''
      // tmux reads its file top to bottom, so the last prefix set wins
      for (const m of conf.matchAll(/^\s*set(?:-option)?\s+(?:-\w+\s+)*prefix\s+(\S+)/gm)) t.prefix = m[1].replace(/^["']|["']$/g, '')
      if (/tmux-plugins\/tpm|\/tpm\/tpm\b/.test(conf)) t.plugins = 'tpm'
    }
    sh.tmux = t
  }
  const wez = [`${home}/.wezterm.lua`, `${home}/.config/wezterm/wezterm.lua`].find((p) => read(p) !== undefined)
  if (wez) {
    const conf = read(wez) ?? ''
    const font = /font\s*=\s*wezterm\.font(?:_with_fallback)?\s*\(?\s*[{(]?\s*(?:family\s*=\s*)?["']([^"'\n]{1,60})["']/.exec(conf)?.[1]
    const scheme = /color_scheme\s*=\s*["']([^"'\n]{1,60})["']/.exec(conf)?.[1]
    sh.wezterm = { config: wez.replace(home, '~'), ...(font ? { font } : {}), ...(scheme ? { scheme } : {}) }
  }
  return sh
}

const ownServices = (f: MachineFacts) => Object.entries(f.services).filter(([, s]) => s.own || s.workdir)
const cell = (s?: string | number) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ') || '·'

/** The survey book. Nothing in it changes from one run to the next unless the machine did. */
export function renderSurvey(f: MachineFacts): string {
  const gist = [`${f.host} runs ${f.os}${f.wsl ? ` under ${f.wsl}` : ''}`, f.cpu && `on ${f.cpu.cores} threads of ${f.cpu.model}`, f.memoryGiB && `with ${f.memoryGiB} GiB of memory`].filter(Boolean).join(' ')
  const L: string[] = [`# This machine: ${f.host}`, '', `${gist}.${f.dualBoot ? ' It dual-boots Linux and Windows.' : ''}${f.gpus.length ? ` Graphics: ${f.gpus[0]}.` : ''}`, '']
  L.push('## Identity', '', `- **Host:** ${f.host}`, `- **System:** ${f.os}`, `- **Kernel:** ${f.kernel} (${f.arch})`)
  if (f.wsl) L.push(`- **WSL:** this kernel is ${f.wsl}: Linux running inside Windows. Windows drives appear under \`/mnt/\`; services started by Windows are not visible here.`)
  L.push('', '## Hardware', '')
  if (f.cpu) L.push(`- **CPU:** ${f.cpu.model}, ${f.cpu.cores} threads`)
  if (f.memoryGiB) L.push(`- **Memory:** ${f.memoryGiB} GiB`)
  L.push(f.gpus.length ? `- **Graphics:** ${f.gpus.join('; ')}` : '- **Graphics:** none found')
  if (f.platform !== 'linux') { L.push('', '## Not seen', '', ...f.unseen.map((u) => `- ${u}`), ''); return L.join('\n') }

  L.push('', '## Disks and boot', '')
  if (f.dualBoot) L.push(`**This machine dual-boots** Linux${f.dualBoot.linux ? ` (${f.dualBoot.linux})` : ''} and Windows (${f.dualBoot.windows}).${f.dualBoot.default ? ` The firmware starts **${f.dualBoot.default}** by default.` : ''}`, '')
  else if (f.boot.entries.length || f.disks.length) L.push('No Windows partition or boot entry was found: this machine boots one system.', '')
  if (f.disks.length) {
    L.push('| Device | Size | Filesystem | Label | Mounted at |', '|---|---|---|---|---|')
    for (const d of f.disks) L.push(`| ${'  '.repeat(d.depth)}${d.depth ? '└ ' : ''}${cell(d.name)} | ${cell(d.size)} | ${cell(d.fstype)} | ${cell(d.label ?? d.partlabel)} | ${cell(d.mount)} |`)
    L.push('')
  }
  if (f.boot.entries.length) {
    L.push('Boot entries, in the order the firmware tries them:', '')
    const ordered = [...f.boot.order.map((id) => f.boot.entries.find((e) => e.id === id)).filter(Boolean) as typeof f.boot.entries, ...f.boot.entries.filter((e) => !f.boot.order.includes(e.id))]
    for (const e of ordered) L.push(`- \`Boot${e.id}\` ${e.label}${e.id === f.boot.current ? ' (started this time)' : ''}${e.active ? '' : ' (inactive)'}`)
    L.push('')
  }
  if (f.fstab.length) { L.push('Mounted at boot (`/etc/fstab`):', '', ...f.fstab.map((m) => `- \`${m.mount}\` ← ${m.spec} (${m.type})`), '') }

  L.push('## WSL', '', f.wsl ? `This kernel is ${f.wsl}.` : 'This kernel is not WSL: Linux runs on the machine itself.', '')

  L.push('## Services', '')
  const own = ownServices(f)
  if (own.length) {
    L.push('User services (`systemctl --user`):', '', '| Unit | State | Folder | Runs | Port |', '|---|---|---|---|---|')
    for (const [n, s] of own) {
      const ports = f.ports.filter((p) => p.unit === n).map((p) => p.port)
      L.push(`| \`${n}\` | ${cell(s.active)}${s.sub && s.sub !== s.active ? ` (${s.sub})` : ''} | ${cell(s.workdir && `\`${s.workdir}\``)} | ${cell(s.exec && `\`${s.exec.split(' ')[0]}\``)} | ${cell(ports.join(', '))} |`)
    }
    L.push('', `Unit files: ${own.map(([n, s]) => s.unitFile ? `\`${s.unitFile}\`` : `\`${n}\``).join(', ')}.`, '')
  } else L.push(Object.keys(f.services).length ? 'No user service of your own was found.' : 'No user services could be listed.', '')
  const others = Object.keys(f.services).length - own.length
  if (others > 0) L.push(`${others} other user units come with the system and are not listed.`, '')

  L.push('## Listening ports', '')
  if (f.ports.length) {
    L.push('| Port | Address | Process | Unit |', '|---|---|---|---|')
    for (const p of f.ports) L.push(`| ${p.port} | ${cell(p.addr)} | ${cell(p.process)} | ${cell(p.unit && `\`${p.unit}\``)} |`)
    L.push('')
  } else L.push('No listening ports could be seen.', '')

  if (f.containers.length) L.push('## Containers', '', ...f.containers.map((c) => `- **${c.name}** (${c.image}): ${c.state}`), '')
  L.push('## Network', '', f.tailnet ? `On the tailnet as **${f.tailnet.dns ?? f.tailnet.name}**${f.tailnet.ips.length ? ` (${f.tailnet.ips.join(', ')})` : ''}.` : 'Not seen on a tailnet.', '')
  if (f.remote) L.push(...renderRemote(f.remote))
  if (f.shell) L.push(...renderShell(f.shell))
  const rt = Object.entries(f.runtimes)
  L.push('## Runtimes', '', rt.length ? rt.sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `- ${k} ${v}`).join('\n') : 'None found.', '')
  L.push('## Not seen', '', ...(f.unseen.length ? f.unseen.map((u) => `- ${u}`) : ['- Everything the survey looks for answered.']), '')
  L.push('_The Librarian’s survey: what the machine says about itself. It only reads, and it is rewritten whenever the machine changes, so keep your own notes in another book on this shelf._', '')
  return L.join('\n')
}

export function renderRemote(r: RemoteFacts): string[] {
  const L = ['## Remote access', '']
  const s = r.sshd
  const state = s.running === true ? 'runs' : s.running === false ? 'is installed but not running' : s.files.length ? 'is configured' : 'was not found'
  L.push(`The SSH server${s.unit ? ` (\`${s.unit}\`)` : ''} ${state}${s.ports.length && s.files.length ? `, on port ${s.ports.join(', ')}` : ''}${s.listening === false && s.running ? ' (nothing was seen listening there)' : ''}.`, '')
  if (s.settings.length) {
    L.push('Its settings, as sshd takes them (the first value it reads wins, and a drop-in it includes first beats the main file):', '', '| Setting | Value | From |', '|---|---|---|')
    for (const x of s.settings.filter((x) => x.name !== 'Port')) L.push(`| ${x.name} | ${cell(x.value)} | \`${x.file}\` |`)
    for (const k of ['PasswordAuthentication', 'PubkeyAuthentication', 'PermitRootLogin']) if (!s.settings.some((x) => x.name === k)) L.push(`| ${k} | · (sshd's default) | · |`)
    L.push('')
  }
  if (r.authorizedKeys) L.push(`\`~/.ssh/authorized_keys\` lets ${r.authorizedKeys.count} ${r.authorizedKeys.count === 1 ? 'key' : 'keys'} log in${r.authorizedKeys.comments.length ? `: ${r.authorizedKeys.comments.map((c) => `“${c}”`).join(', ')}` : ''}.`, '')
  if (r.hosts.length) L.push('Hosts this machine knows by name (`~/.ssh/config`):', '', ...r.hosts.map((h) => `- \`${h.alias}\`${h.hostName ? ` → ${h.hostName}` : ''}${h.user ? ` as ${h.user}` : ''}`), '')
  return L
}

export function renderShell(s: ShellFacts): string[] {
  const L = ['## Shell and terminal', '']
  if (s.login) L.push(`- **Login shell:** \`${s.login}\``)
  L.push(`- **Startup files:** ${s.rcFiles.length ? s.rcFiles.map((f) => `\`${f}\``).join(', ') : 'none found'}`)
  if (s.managers.length) L.push(`- **Prompt and plugins:** ${s.managers.join(', ')}`)
  if (s.editor) L.push(`- **Editor:** \`${s.editor}\``)
  if (s.tmux) L.push(`- **tmux:** ${[s.tmux.version && `version ${s.tmux.version}`, s.tmux.config && `config \`${s.tmux.config}\``, s.tmux.prefix && `prefix \`${s.tmux.prefix}\``, s.tmux.plugins && `plugins through ${s.tmux.plugins}`].filter(Boolean).join(', ') || 'installed'}`)
  if (s.wezterm) L.push(`- **WezTerm:** config \`${s.wezterm.config}\`${s.wezterm.font ? `, font ${s.wezterm.font}` : ''}${s.wezterm.scheme ? `, colours ${s.wezterm.scheme}` : ''}`)
  L.push('')
  return L
}

/** What changed between two surveys, as sentences a person can read, each tied to a unit when it is about one. */
export function diffFacts(a: MachineFacts | undefined, b: MachineFacts): Change[] {
  if (!a) return []
  const out: Change[] = []
  if (a.os !== b.os) out.push({ text: `The system changed from ${a.os} to ${b.os}.` })
  if (a.kernel !== b.kernel) out.push({ text: `The kernel changed from ${a.kernel} to ${b.kernel}.` })
  for (const k of new Set([...Object.keys(a.runtimes), ...Object.keys(b.runtimes)])) {
    const x = a.runtimes[k], y = b.runtimes[k]
    if (x && !y) out.push({ text: `${k} is no longer installed (it was ${x}).` })
    else if (!x && y) out.push({ text: `${k} ${y} is now installed.` })
    else if (x !== y) out.push({ text: `${k} changed from ${x} to ${y}.` })
  }
  const as = Object.fromEntries(ownServices(a)), bs = Object.fromEntries(ownServices(b))
  for (const [n, s] of Object.entries(bs)) {
    const was = as[n]
    if (!was) { out.push({ text: `A new service appeared: ${n}.`, unit: n }); continue }
    if ((was.active === 'active') !== (s.active === 'active')) out.push({ text: s.active === 'active' ? `${n} is running again.` : `${n} is no longer running (it is ${s.active}).`, unit: n })
    if ((was.workdir ?? '') !== (s.workdir ?? '')) out.push({ text: `${n} now runs from ${s.workdir ?? 'no set folder'} (it was ${was.workdir ?? 'no set folder'}).`, unit: n })
    if ((was.exec ?? '') !== (s.exec ?? '')) out.push({ text: `${n} now starts with a different command.`, unit: n })
  }
  for (const n of Object.keys(as)) if (!bs[n]) out.push({ text: `A service is gone: ${n}.`, unit: n })
  const key = (p: PortFact) => `${p.port}`
  const ap = new Map(a.ports.map((p) => [key(p), p])), bp = new Map(b.ports.map((p) => [key(p), p]))
  for (const [k, p] of bp) if (!ap.has(k)) out.push({ text: `Port ${p.port} is now listening${p.unit ? ` (${p.unit})` : p.process ? ` (${p.process})` : ''}.`, unit: p.unit })
  for (const [k, p] of ap) if (!bp.has(k)) out.push({ text: `Port ${p.port} no longer listens${p.unit ? ` (it was ${p.unit})` : ''}.`, unit: p.unit })
  const ac = new Set(a.containers.map((c) => c.name)), bc = new Set(b.containers.map((c) => c.name))
  for (const c of bc) if (!ac.has(c)) out.push({ text: `A new container is running: ${c}.` })
  for (const c of ac) if (!bc.has(c)) out.push({ text: `A container is gone: ${c}.` })
  if (a.gpus.join('|') !== b.gpus.join('|')) out.push({ text: `The graphics changed: ${b.gpus.join('; ') || 'none found'}.` })
  const am = new Set(a.disks.map((d) => d.mount).filter(Boolean)), bm = new Set(b.disks.map((d) => d.mount).filter(Boolean))
  for (const m of bm) if (!am.has(m)) out.push({ text: `Something new is mounted at ${m}.` })
  for (const m of am) if (!bm.has(m)) out.push({ text: `Nothing is mounted at ${m} any more.` })
  if (a.dualBoot?.default !== b.dualBoot?.default && b.dualBoot?.default) out.push({ text: `The firmware now starts ${b.dualBoot.default} by default.` })
  for (const x of b.remote?.sshd.settings ?? []) {
    if (x.name === 'Port' || x.name === 'ListenAddress' || !a.remote) continue
    const was = a.remote.sshd.settings.find((y) => y.name === x.name)
    if (was && was.value !== x.value) out.push({ text: `SSH's ${x.name} changed from ${was.value} to ${x.value} (${x.file}).` })
  }
  if (a.shell?.tmux?.prefix && b.shell?.tmux?.prefix && a.shell.tmux.prefix !== b.shell.tmux.prefix) out.push({ text: `The tmux prefix changed from ${a.shell.tmux.prefix} to ${b.shell.tmux.prefix}.` })
  if (a.shell?.login && b.shell?.login && a.shell.login !== b.shell.login) out.push({ text: `The login shell changed from ${a.shell.login} to ${b.shell.login}.` })
  if ((a.tailnet?.dns ?? a.tailnet?.name) !== (b.tailnet?.dns ?? b.tailnet?.name)) out.push({ text: b.tailnet ? `On the tailnet as ${b.tailnet.dns ?? b.tailnet.name} now.` : 'The machine is no longer seen on the tailnet.' })
  return out
}
