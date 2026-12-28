// What must never leave the workshop: the owner's own words (`.publish-banned`), this computer's name and home folder,
// and anything that looks like a password or a key. Used to look at an errand's work before it is kept, and at a
// release before it is published. the owner's "Git playbook for agents", rule 6 and section 8.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join, relative, sep } from 'node:path'

/** `.publish-banned`: one plain word or phrase per line, any case; blank lines and lines starting with # are skipped. */
export function bannedWords(text: string | undefined): string[] {
  const out = new Set<string>()
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const w = raw.trim()
    if (w && !w.startsWith('#') && w.length >= 3) out.add(w)
  }
  return [...out]
}

/** Words every check uses, whatever the project lists: this computer's name and the home folder's path. */
export function machineWords(): string[] {
  const out: string[] = []
  const host = hostname().split('.')[0]
  if (host && host.length >= 3 && !/^(localhost|ubuntu|debian|fedora|linux|desktop|laptop|computer|runner|codespace)$/i.test(host)) out.push(host)
  const home = homedir()
  if (home && home.split(/[\\/]/).filter(Boolean).length >= 2) out.push(home)
  return out
}

/** Lines that look like a key or a password with its value. Plain patterns, so a match is shown, never guessed at. */
const KEYS: { what: string; re: RegExp }[] = [
  { what: 'a private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { what: 'a GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { what: 'an AWS key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { what: 'a Slack token', re: /\bxox[abpors]-[A-Za-z0-9-]{10,}\b/ },
  { what: 'an API key', re: /\b(sk-(ant-|proj-)?[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{35})\b/ },
  { what: 'a password or secret with its value', re: /\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i },
]

export interface Hit { file: string; line: number; what: string }

/** What a line holds that must stay private, if anything. Words match as fixed strings in any case. */
export function lookAtLine(text: string, words: string[]): string | undefined {
  const low = text.toLowerCase()
  for (const w of words) if (low.includes(w.toLowerCase())) return `“${w}”`
  for (const k of KEYS) if (k.re.test(text)) return k.what
  return undefined
}

/** The lines an errand's diff adds that hold something private. File names are looked at too. */
export function lookAtDiff(diff: string, words: string[], most = 20): Hit[] {
  const hits: Hit[] = []
  let file = '', at = 0
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); const w = file !== '/dev/null' && lookAtLine(file, words); if (w) hits.push({ file, line: 0, what: w }); continue }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l)
    if (h) { at = Number(h[1]); continue }
    if (l.startsWith('+')) {
      const w = lookAtLine(l.slice(1), words)
      if (w) hits.push({ file, line: at, what: w })
      if (hits.length >= most) break
      at++
    } else if (!l.startsWith('-')) at++
  }
  return hits
}

const BIG = 2 * 1024 * 1024
/** Every file under a folder, and the lines in them that hold something private. Large and binary files are named, not read. */
export function lookAtFolder(root: string, words: string[], most = 200): { files: string[]; hits: Hit[] } {
  const files: string[] = [], hits: Hit[] = []
  const open = [root]
  while (open.length) {
    const dir = open.pop()!
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== '.git') open.push(full); continue }
      const rel = relative(root, full).split(sep).join('/')
      files.push(rel)
      const w = lookAtLine(rel, words)
      if (w && hits.length < most) hits.push({ file: rel, line: 0, what: w })
      let body: Buffer
      try { if (statSync(full).size > BIG) continue; body = readFileSync(full) } catch { continue }
      if (body.subarray(0, 8000).includes(0)) continue
      const lines = body.toString('utf8').split('\n')
      for (let i = 0; i < lines.length && hits.length < most; i++) {
        const what = lookAtLine(lines[i], words)
        if (what) hits.push({ file: rel, line: i + 1, what })
      }
    }
  }
  return { files: files.sort(), hits }
}

/** The project's own banned words, read from its main folder. */
export function projectWords(projectPath: string | undefined): string[] {
  if (!projectPath) return machineWords()
  const f = join(projectPath, '.publish-banned')
  return [...bannedWords(existsSync(f) ? readFileSync(f, 'utf8') : ''), ...machineWords()]
}
