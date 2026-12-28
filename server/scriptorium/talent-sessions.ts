// Scriptorium Talent Sessions Shelf:
// Indexes completed Talent conversations (forum, conductor, drafter, loop Field Log)
// from data/conversations/*.json into readable markdown documents inside the owner-only `sessions` wing.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Core } from '../core/core.ts'
import { talentOn } from '../talent/enabled.ts'

export const TALENT_DIR_SETTING_KEY = 'scriptorium.talentDir'
const DEFAULT_TALENT_CONVS_DIR = join(homedir(), 'talent', 'data', 'conversations')

export interface TalentSessionDoc {
  idKey: string
  mode: 'forum' | 'conductor' | 'drafter' | 'loop'
  scope: string
  displayPath: string
  title: string
  body: string
  updatedAt: string
}

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

function isTestRuntime(): boolean {
  if (process.env.NODE_ENV === 'test') return true
  if (process.env.MIRACLE_TEST === '1') return true
  if (process.execArgv.includes('--test')) return true
  if (process.argv.includes('--test')) return true
  return false
}

function isoOf(ms: unknown, fallbackMs: number): string {
  const n = Number(ms)
  const valid = Number.isFinite(n) && n > 0 ? n : fallbackMs
  return new Date(valid).toISOString()
}

function formatForum(conv: any): string | null {
  const st = conv?.forum
  if (!st || !st.motion) return null
  const hasPosts = Array.isArray(st.posts) && st.posts.length > 0
  if (!hasPosts && !st.minutes) return null
  const lines: string[] = [
    `# Forum: ${String(st.motion.title || conv.title || conv.id)}`,
    '',
    st.motion.body ? `> ${String(st.motion.body).trim().split('\n').join('\n> ')}\n` : '',
    `Bench: ${(Array.isArray(st.bench) ? st.bench : []).join(', ') || '(none)'}`,
    '',
  ]
  if (st.minutes) {
    const m = st.minutes
    lines.push('## Clerk Minutes', '')
    if (m.summary) lines.push(String(m.summary).trim(), '')
    if (Array.isArray(m.agreements) && m.agreements.length) {
      lines.push('### Agreements', ...m.agreements.map((a: unknown) => `- ${String(a)}`), '')
    }
    if (Array.isArray(m.disputes) && m.disputes.length) {
      lines.push('### Disputes', ...m.disputes.map((d: any) => `- **${String(d?.point ?? '')}**: ${String(d?.sides ?? '')}`), '')
    }
    if (Array.isArray(m.next) && m.next.length) {
      lines.push('### Next Steps', ...m.next.map((n: unknown) => `- ${String(n)}`), '')
    }
  }
  if (hasPosts) {
    lines.push('## Debate', '')
    for (const p of st.posts.slice(0, 60)) {
      lines.push(`### ${String(p.by ?? 'speaker')} (sitting ${Number(p.sitting ?? 0)})`, String(p.text ?? '').trim(), '')
    }
  }
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim()
}

function formatConductor(conv: any): string | null {
  const st = conv?.conductor
  if (!st || (st.phase === 'setup' && !st.coda)) return null
  const lines: string[] = [
    `# Conductor (${String(st.form ?? 'session')}): ${String(st.motion || conv.title || conv.id)}`,
    '',
    `Phase: ${String(st.phase ?? 'unknown')} · Access: ${String(st.access ?? 'read')} · Spend: $${Number(st.spend?.usd ?? 0).toFixed(4)}`,
    '',
  ]
  if (st.coda) {
    lines.push('## Coda', '', String(st.coda).trim(), '')
  }
  if (Array.isArray(st.phrases) && st.phrases.length) {
    lines.push('## Phrases', '')
    for (const p of st.phrases.slice(0, 40)) {
      const who = String(p?.seat ?? p?.who ?? 'seat')
      const txt = String(p?.text ?? '').trim()
      if (txt) lines.push(`### ${who}`, txt, '')
    }
  }
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim()
}

function formatDrafter(conv: any): string | null {
  const st = conv?.drafter
  if (!st) return null
  const sheet = st.sheet ?? {}
  const hasSheet = Object.values(sheet).some((v) => typeof v === 'string' && v.trim())
  if (!hasSheet && !st.goal) return null
  const lines: string[] = [
    `# Drafter: ${String(sheet.name || conv.title || conv.id)}`,
    '',
    `Stage: ${String(st.stage ?? 'unknown')} · Ready: ${st.ready ? 'yes' : 'no'}`,
    '',
  ]
  if (st.goal) lines.push('## Goal', '', String(st.goal).trim(), '')
  for (const [k, label] of [
    ['intent', 'Intent'],
    ['who', 'Who'],
    ['reach', 'Reach'],
    ['goals', 'Goals'],
    ['done', 'Done When'],
    ['never', 'Never'],
    ['constraints', 'Constraints'],
    ['nonGoals', 'Non-Goals'],
    ['decisions', 'Decisions'],
  ] as const) {
    const val = typeof sheet[k] === 'string' ? sheet[k].trim() : ''
    if (val) lines.push(`## ${label}`, '', val, '')
  }
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim()
}

function formatLoop(conv: any): string | null {
  const st = conv?.loop
  if (!st) return null
  const ledger: any[] = Array.isArray(st.ledger) ? st.ledger : []
  const rounds = Number(st.currentRound ?? (Array.isArray(st.rounds) ? st.rounds.length : 0))
  if (!ledger.length && rounds === 0) return null
  const lines: string[] = [
    `# Dynamo Circuit: ${String(conv.title || conv.id)}`,
    '',
    `Phase: ${String(st.phase ?? 'unknown')} · Rounds: ${rounds} · Spend: $${Number(st.spendUsd ?? 0).toFixed(4)}`,
    '',
  ]
  if (st.stopReason) lines.push(`Stop reason: ${String(st.stopReason)}`, '')
  if (ledger.length) {
    lines.push('## Field Log', '')
    for (const e of ledger.slice(0, 100)) {
      const outcome = String(e?.outcome ?? 'info')
      const kind = String(e?.kind ?? 'note')
      const title = String(e?.title ?? '').trim()
      const body = String(e?.body ?? '').trim()
      lines.push(`- [round ${Number(e?.round ?? 0)} · ${kind}/${outcome}] **${title}**${body ? `: ${body}` : ''}`)
    }
    lines.push('')
  }
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim()
}

export function discoverTalentSessions(core: Core): TalentSessionDoc[] {
  if (!talentOn(core)) return []
  let configured = ''
  try {
    configured = String(core.settings.get<string>(TALENT_DIR_SETTING_KEY) ?? '').trim()
  } catch {
    configured = ''
  }

  let dir = ''
  if (configured) {
    dir = resolve(expandHome(configured))
  } else if (!isTestRuntime()) {
    dir = DEFAULT_TALENT_CONVS_DIR
  } else {
    return []
  }

  if (!dir || !existsSync(dir)) return []

  let entries: any[] = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }

  const out: TalentSessionDoc[] = []
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue
    const full = join(dir, ent.name)
    let st
    try { st = statSync(full) } catch { continue }
    let conv: any
    try {
      conv = JSON.parse(readFileSync(full, 'utf8'))
    } catch {
      continue
    }
    if (!conv || typeof conv !== 'object') continue

    let mode: TalentSessionDoc['mode'] | null = null
    let body: string | null = null
    if (conv.forum) { mode = 'forum'; body = formatForum(conv) }
    else if (conv.conductor) { mode = 'conductor'; body = formatConductor(conv) }
    else if (conv.drafter) { mode = 'drafter'; body = formatDrafter(conv) }
    else if (conv.loop) { mode = 'loop'; body = formatLoop(conv) }

    if (!mode || !body) continue
    const id = String(conv.id ?? ent.name.replace(/\.json$/i, ''))
    const title = String(conv.title || conv.forum?.motion?.title || conv.conductor?.motion || conv.drafter?.sheet?.name || id).trim().slice(0, 120)
    out.push({
      idKey: `${mode}/${id}`,
      mode,
      scope: `talent:${mode}`,
      displayPath: `talent/${mode}/${id}.md`,
      title,
      body,
      updatedAt: isoOf(conv.updatedAt, st.mtimeMs),
    })
  }
  return out
}
