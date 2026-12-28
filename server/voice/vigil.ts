// Vigil: nightly 03:00 local morning-brief job + manual /api/vigil/run trigger.
import type { Core } from '../core/core.ts'
import { PLAIN_MARKDOWN } from '../writing.ts'

function localDateString(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export interface VigilResult {
  ok: true
  date: string
  summary: string
  noteId?: string
}

export async function runVigil(core: Core): Promise<VigilResult> {
  const date = localDateString()
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const events = core.scroll.query({ since, limit: 200 }).reverse()

  const lines = events
    .filter((e) => e.type !== 'choir.call' && e.type !== 'seraph.call' && e.type !== 'tool.called')
    .slice(-80)
    .map((e) => `- [${e.ts.slice(11, 16)}] (${e.type}) ${e.summary}`)

  let summary: string
  try {
    const res = await core.choir.complete({
      lane: 'vigil',
      role: 'small',
      label: `vigil:${date}`,
      messages: [
        {
          role: 'system',
          content:
            `You are Vigil, Miracle's night watch. Write a short morning brief in markdown from the last 24 hours of activity: what is waiting for the person first, then what was decided, what was finished or got stuck, and new notes. Under 200 words.\n\n${PLAIN_MARKDOWN}`,
        },
        {
          role: 'user',
          content: lines.length > 0
            ? `Scroll events for ${date}:\n${lines.join('\n')}`
            : `No notable Scroll events recorded for ${date}.`,
        },
      ],
    })
    summary = res.text.trim() || `No notable activity recorded for ${date}.`
  } catch {
    summary = lines.length > 0
      ? `## Morning Brief (${date})\n\n${lines.join('\n')}`
      : `## Morning Brief (${date})\n\nQuiet night. No notable events recorded.`
  }

  const noteId = `daily/${date}-vigil`
  let createdNoteId: string | undefined
  if (core.services.orison?.create) {
    try {
      const note = await core.services.orison.create({
        id: noteId,
        path: noteId,
        title: `Morning Brief (${date})`,
        category: 'daily',
        body: summary,
      })
      createdNoteId = note?.id ?? noteId
    } catch (err) {
      console.error('[vigil] orison.create failed', err)
    }
  }

  core.db.prepare('INSERT OR REPLACE INTO vigil_meta (key, value) VALUES (?, ?)').run('last_run_date', date)
  core.scroll.append({
    type: 'vigil.ran',
    actor: { kind: 'system', id: 'vigil' },
    summary: `Vigil wrote morning brief for ${date}${createdNoteId ? ` (${createdNoteId})` : ''}`,
    data: { date, noteId: createdNoteId, events: lines.length },
  })

  return { ok: true, date, summary, noteId: createdNoteId }
}

/** Start the 03:00 local nightly Vigil timer (returns stop cleanup function). */
export function startVigilScheduler(core: Core): () => void {
  const timer = setInterval(() => {
    // The Vigil module, when present, keeps the morning brief as one of its offices.
    if (core.services.vigil) return
    const now = new Date()
    if (now.getHours() !== 3 || now.getMinutes() > 5) return
    const today = localDateString(now)
    const row: any = core.db.prepare('SELECT value FROM vigil_meta WHERE key = ?').get('last_run_date')
    if (row?.value === today) return
    void runVigil(core).catch((err) => console.error('[vigil] nightly run failed', err))
  }, 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
