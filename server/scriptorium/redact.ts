// What the library may read from a person's dot-files, and what it hides when it does. Pure: no file is opened here.
// A config file is redacted before it is indexed, served or quoted to a model: the value of anything named like a
// secret, bearer tokens, passwords inside URLs, private-key blocks and strings shaped like a provider's key become
// `‹hidden›`. When unsure it hides; ordinary settings (`IdentityFile ~/.ssh/id_ed25519`, `set -g prefix C-a`,
// `bind-key r …`, `KeyRepeat`, `PasswordAuthentication no`) are left as they are.
import { basename, sep } from 'node:path'

export const HIDDEN = '‹hidden›'

// ── what may be read ─────────────────────────────────────────────────────
/** Endings a `docs` source takes from a folder. */
export const DOC_ENDINGS = /\.(md|mdx|rst|txt)$/i
/** Endings a `config` source takes from a folder, besides the doc endings; plus dot-files with no ending and files called `config` (ssh, git). */
export const CONFIG_ENDINGS = /\.(ya?ml|toml|json|ini|conf|cfg|service|timer|sh|lua|fish|zsh|bash|vim|rc)$|\.env\.example$/i
/** The largest single file read in place. */
export const MAX_SOURCE_BYTES = 200 * 1024

/** A dot-file with no ending of its own: `.bashrc`, `.profile`, `.gitconfig` (not `.env`, which is never read). */
export const isBareDotFile = (name: string) => /^\.[^.]+$/.test(name)

/** Whether a file found while walking a `config` folder is one to read. */
export const isConfigName = (name: string) => CONFIG_ENDINGS.test(name) || DOC_ENDINGS.test(name) || isBareDotFile(name) || name === 'config'

/** Files the library never reads, whatever a manifest says: keys, key lists, credential stores, `.env`. */
export function neverRead(path: string): boolean {
  const name = basename(path)
  const n = name.toLowerCase()
  if (/^id_/.test(n) || /\.(pem|key|p12|pfx|gpg|asc|kdbx|keystore|jks)$/.test(n)) return true
  if (/^(authorized_keys|known_hosts)/.test(n) || /^ssh_host_/.test(n)) return true
  if (['.netrc', '_netrc', '.npmrc', '.pypirc', '.pgpass', '.git-credentials', '.htpasswd', 'shadow', 'gshadow'].includes(n)) return true
  if (/^credentials/.test(n) || /^\.?secrets?(\.|$)/.test(n)) return true
  if (/^\.env(\..+)?$/.test(n) && !/^\.env\.(example|sample|template|dist)$/.test(n)) return true
  const parts = path.split(sep)
  // Inside ~/.ssh only the client config is read; keys there need not be called id_*. Nothing under ~/.gnupg.
  const ssh = parts.lastIndexOf('.ssh')
  if (ssh >= 0 && ssh < parts.length - 1 && !(parts[ssh + 1] === 'config' || parts[ssh + 1] === 'config.d')) return true
  if (parts.includes('.gnupg') || parts.includes('.password-store')) return true
  return false
}

/** Text, not a binary: no NUL in its first 8 KB. */
export const looksLikeText = (buf: Buffer) => !buf.subarray(0, 8192).includes(0)

// ── what is hidden ───────────────────────────────────────────────────────
const EXACT = new Set(['token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'pass', 'passphrase', 'credential', 'credentials', 'auth', 'cookie', 'cookies', 'pwd'])
const ENDS = /(token|secret|password|passwd|passphrase|apikey|authkey)$/
/** A last word that makes the name about the secret, not the secret itself: `DB_PASSWORD_FILE`, `credential.helper`. */
const HARMLESS_TAIL = new Set(['file', 'files', 'path', 'dir', 'url', 'uri', 'helper', 'command', 'cmd', 'program', 'authentication', 'method', 'methods', 'type', 'name', 'user', 'username', 'prompt', 'length', 'timeout', 'store', 'enabled', 'required', 'mode', 'policy', 'manager'])
/** Commands whose first word looks like a name but is not one being set. */
const NOT_NAMES = new Set(['bind-key', 'unbind-key', 'bind', 'unbind', 'send-key', 'send-keys', 'key-table', 'pass'])

/** The words of a name: `OPENAI_API_KEY`, `apiKey`, `credential.helper`, `api-key`. */
export function nameWords(name: string): string[] {
  return name.replace(/^[-"'@$]+|["']+$/g, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
}
/** Whether a setting of this name holds a secret: the secret word is one of its words (KEY only as the last one). */
export function isSecretName(name: string): boolean {
  if (NOT_NAMES.has(name.toLowerCase())) return false
  const w = nameWords(name)
  if (!w.length) return false
  const last = w[w.length - 1]
  if (last === 'key' || last === 'keys' && w.length > 1 && /^(api|access|secret|private|auth)$/.test(w[w.length - 2])) return true
  if (HARMLESS_TAIL.has(last)) return false
  return w.some((x) => EXACT.has(x) || (x.length > 6 && ENDS.test(x)))
}

const unquote = (v: string) => v.replace(/^(["'])([\s\S]*)\1$/, '$2').trim()
/** Values no secret looks like: on/off words, a variable named instead of a value, a path to a file, a table opening. */
function harmlessValue(raw: string, name: string): boolean {
  const v = unquote(raw.trim().replace(/[,;]$/, ''))
  if (!v || /^[{[(]/.test(v)) return true
  if (/^(yes|no|true|false|on|off|none|null|nil|ask|confirm|prohibit-password|without-password|forced-commands-only|any|all)$/i.test(v)) return true
  if (/^\$\{?[A-Za-z_]\w*\}?$/.test(v) || /^%\(\w+\)s$/.test(v)) return true
  if (/^(~|\.{1,2}|%[dh])?\/[\w.@%~+/-]*$/.test(v)) return true
  // a bare `key` names a key on a keyboard far more often than a secret: `key = 'a'`, `key = "LeftArrow"`
  // (`key = '-'`, `key = '|'`, `key = '1'`, `key = 'phys:Space'`). A secret there is long and opaque, so only short values and plain key names pass.
  if (nameWords(name).join('_') === 'key' && (v.length <= 12 || /^[A-Za-z]{1,24}$|^(phys|mapped|raw):\w+$/.test(v))) return true
  return false
}

const QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`
// `NAME = value`, `NAME: value`, `"name": "value"`, `--name=value`, anywhere on a line (so `Environment=API_KEY=…` too).
const ASSIGN = new RegExp(String.raw`(^|[\s;,{(\x60]|--?)(["']?)([A-Za-z_@][\w.@-]*)\2(\s*(?::=|=|:(?![/:\\]))\s*)(${QUOTED}|[^\s;,)}\]]+)`, 'g')
// `Name value` at the head of a line: ssh_config, sshd_config, fish's `set -gx NAME value`, csh's `setenv`.
const KEYWORD = new RegExp(String.raw`^(\s*(?:(?:export|setenv|readonly|local)\s+|set\s+(?:-[A-Za-z]+\s+)*)?)([A-Za-z_][\w.-]*)(\s+)(?![=:])(${QUOTED}|[^#\n]*[^#\s])`)
// YAML's `name: several words` takes the rest of the line
const YAML_LINE = new RegExp(String.raw`^(\s*(?:-\s+)?)(["']?)([A-Za-z_][\w.-]*)\2(\s*:\s+)(?!["'|>])([^#\n]*[^#\s])`)
// `--password value`, `--api-key value`
const FLAG = new RegExp(String.raw`(\s--?)([A-Za-z][\w-]*)(\s+)(?!-)(${QUOTED}|[^\s;|&)]+)`, 'g')
const LITERALS: [RegExp, (m: string, ...g: string[]) => string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----|$)/g, () => `-----${HIDDEN} private key-----`],
  [/\b(Bearer|Basic|Token)(\s+)([A-Za-z0-9._~+/=-]{8,})/g, (_m, a, s) => `${a}${s}${HIDDEN}`],
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@'"]+):([^\s@/'"]+)@/gi, (_m, scheme) => `${scheme}${HIDDEN}@`],
  [/\b(sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{30,}|tskey-[A-Za-z0-9-]{16,}|npm_[A-Za-z0-9]{30,})\b/g, () => HIDDEN],
  // a long opaque string right after `=` or `:` (or opening a quote there): hex or base64, letters and digits mixed
  [/([=:]\s*["']?)([A-Za-z0-9+_-]{32,}={0,2})(?=["'\s,;]|$)/gm, (m, pre, v) => (/\d/.test(v) && /[A-Za-z]/.test(v) ? `${pre}${HIDDEN}` : m)],
]

/** Hide what looks secret in a config file's text. `hidden` counts the values replaced. */
export function redact(text: string): { text: string; hidden: number } {
  let hidden = 0
  const keepQuotes = (v: string) => { const q = /^(["'])[\s\S]*\1$/.exec(v)?.[1]; return q ? `${q}${HIDDEN}${q}` : HIDDEN }
  let out = text
  for (const [re, fn] of LITERALS) out = out.replace(re, (...a: any[]) => { const r = fn(...(a as [string, ...string[]])); if (r !== a[0]) hidden++; return r })
  out = out.split('\n').map((line) => {
    if (!line.trim() || line.length > 4000) return line
    let l = line.replace(YAML_LINE, (m, lead, q, name, sepr, value) => {
      if (value.includes(HIDDEN) || !isSecretName(name) || harmlessValue(value, name)) return m
      hidden++
      return `${lead}${q}${name}${q}${sepr}${HIDDEN}`
    })
    const assign = (s: string): string => s.replace(ASSIGN, (m, lead, q, name, sepr, value) => {
      if (value.includes(HIDDEN)) return m
      // `Environment=API_KEY=…`, `"FOO=bar TOKEN=…"`: look inside a value that is itself assignments
      if (!isSecretName(name)) return /[=:]/.test(value) ? `${lead}${q}${name}${q}${sepr}${assign(value)}` : m
      if (harmlessValue(value, name)) return m
      hidden++
      return `${lead}${q}${name}${q}${sepr}${keepQuotes(value)}`
    })
    l = assign(l)
    l = l.replace(KEYWORD, (m, lead, name, gap, value) => {
      if (NOT_NAMES.has(name.toLowerCase()) || value.includes(HIDDEN) || !isSecretName(name) || harmlessValue(value, name)) return m
      hidden++
      return `${lead}${name}${gap}${keepQuotes(value)}`
    })
    l = l.replace(FLAG, (m, dash, name, gap, value) => {
      if (value.includes(HIDDEN) || !isSecretName(name) || harmlessValue(value, name)) return m
      hidden++
      return `${dash}${name}${gap}${keepQuotes(value)}`
    })
    return l
  }).join('\n')
  return { text: out, hidden }
}

/** The line a redacted book opens with. */
export const redactionNote = (hidden: number) =>
  `${HIDDEN} The library hid ${hidden} ${hidden === 1 ? 'value' : 'values'} in this file that looked like ${hidden === 1 ? 'a key, a token or a password' : 'keys, tokens or passwords'}. The file itself is unchanged.`

/** Redacted text with the note at its head when anything was hidden. */
export function redactForShelf(text: string): { text: string; hidden: number } {
  const r = redact(text)
  return r.hidden ? { text: `${redactionNote(r.hidden)}\n\n${r.text}`, hidden: r.hidden } : r
}
