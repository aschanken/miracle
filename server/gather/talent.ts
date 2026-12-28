// Talent already knows how to research: readers that search, open pages and hand back briefs, with every
// citation checked against a page that was really read. When Talent answers on this machine, a gathering is one
// Research session there, driven over its own HTTP API exactly as its page drives it. The session stays in
// Talent's sidebar, so the digging behind a page can be opened and continued.
import type { Gathered, Source } from './index.ts'

export interface TalentRun { answer: string; sources: { id: string; url: string; title: string; kind?: string }[]; conversation: string; model?: string }
export interface TalentOpts {
  base: string
  fetch?: typeof fetch
  /** called with a plain sentence as the session moves along */
  step?: (s: string) => void
  /** throws when the work must be put down; the session in Talent is stopped first */
  breathe?: () => Promise<void>
  /** the whole session may take this long */
  timeoutMs?: number
  title?: string
}

const HEAD = { 'content-type': 'application/json', 'x-talent': '1' }

export async function talentReady(base: string, doFetch: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await doFetch(`${base}/api/health`, { signal: AbortSignal.timeout(4000) })
    const j: any = await r.json()
    return !!j?.ok
  } catch { return false }
}

/** One Research session in Talent: ask, wait for it to finish, read the answer and the pages it read. */
export async function talentResearch(text: string, o: TalentOpts): Promise<TalentRun> {
  const doFetch = o.fetch ?? fetch
  const base = o.base.replace(/\/+$/, '')
  const made = await doFetch(`${base}/api/conversations`, { method: 'POST', headers: HEAD, body: JSON.stringify({ mode: 'research' }), signal: AbortSignal.timeout(10_000) })
  if (!made.ok) throw new Error(`Talent would not open a research session (${made.status}).`)
  const id = String(((await made.json()) as any)?.id ?? '')
  if (!id) throw new Error('Talent opened no session.')
  if (o.title) await doFetch(`${base}/api/conversations/${id}`, { method: 'PATCH', headers: HEAD, body: JSON.stringify({ title: o.title.slice(0, 80) }), signal: AbortSignal.timeout(10_000) }).catch(() => {})

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 25 * 60_000)
  const stop = () => doFetch(`${base}/api/conversations/${id}/stop`, { method: 'POST', headers: HEAD, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {})
  let read = 0
  let lastBreath = Date.now()
  try {
    const res = await doFetch(`${base}/api/conversations/${id}/run`, { method: 'POST', headers: HEAD, body: JSON.stringify({ text, thinking: true }), signal: ctrl.signal })
    if (!res.ok || !res.body) throw new Error(`Talent would not start the research (${res.status}).`)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let done = false
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done) break
      buf += dec.decode(chunk.value, { stream: true })
      let cut: number
      while ((cut = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, cut).trim()
        buf = buf.slice(cut + 1)
        if (!line.startsWith('data:')) continue
        let e: any
        try { e = JSON.parse(line.slice(5)) } catch { continue }
        if (e.type === 'error') throw new Error(`Talent: ${String(e.message ?? 'the research failed').slice(0, 200)}`)
        if (e.type === 'done') { done = true; break }
        if (e.type === 'sources' && Array.isArray(e.sources)) { read = e.sources.length; o.step?.(`Talent is reading: ${read} ${read === 1 ? 'page' : 'pages'} so far`) }
        else if (e.type === 'tool_start') o.step?.(e.name === 'web_research' ? 'Talent is searching the web' : e.name === 'research' ? 'Talent sent a reader after a question' : e.name === 'fetch_page' ? 'Talent is opening a page' : `Talent is working${read ? `: ${read} pages read` : ''}`)
        else if (e.type === 'delta' && e.kind === 'text' && read) o.step?.(`Talent is writing from ${read} ${read === 1 ? 'page' : 'pages'}`)
      }
      if (o.breathe && Date.now() - lastBreath > 15_000) { lastBreath = Date.now(); await o.breathe() }
    }
  } catch (err) {
    await stop()
    if (ctrl.signal.aborted) throw new Error('Talent took too long over this, so it was stopped.')
    throw err
  } finally { clearTimeout(timer) }

  const got = await doFetch(`${base}/api/conversations/${id}`, { signal: AbortSignal.timeout(10_000) })
  if (!got.ok) throw new Error('Talent finished but its session could not be read back.')
  const conv: any = await got.json()
  const last = [...(conv.messages ?? [])].reverse().find((m: any) => m.role === 'assistant')
  const answer = !last ? '' : typeof last.content === 'string' ? last.content : (Array.isArray(last.content) ? last.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') : '')
  if (!answer.trim()) throw new Error('Talent finished without an answer.')
  return { answer: answer.trim(), sources: Array.isArray(conv.sources) ? conv.sources : [], conversation: id, model: typeof last?.model === 'string' ? last.model : undefined }
}

/** What Talent is asked for: a briefing in a fixed shape, so code can lay it out without guessing. */
export const briefingAsk = (topic: string, questions: number) => `Write a briefing on the topic below for one curious reader. Research it on the web first.

Shape, exactly:
- Open with one paragraph of two or three sentences that says the most interesting thing first. No heading above it.
- Then ${Math.max(2, questions - 1)} to ${questions} sections. Each starts with a "## " heading that is a question a curious person would ask (the essentials first, then the surprising or little known) and answers it in 90 to 170 words.
- Then "## What you might not expect": up to 4 bullets, one sentence each.
- Then "## Threads worth pulling next": up to 3 bullets, each a short open question.
Put the source id beside every fact, like [S1]. No other headings, no preamble, no closing remarks, no table.

Topic:
${topic}`

/** Talent's markdown answer and its sources, as the parts of a page. Citations are renumbered in order of first use. */
export function briefingFromTalent(title: string, run: TalentRun, at: string): Gathered {
  const order: string[] = []
  const number = (id: string) => { const k = id.toUpperCase(); if (!order.includes(k)) order.push(k); return order.indexOf(k) + 1 }
  const known = new Map(run.sources.map((s) => [String(s.id).toUpperCase(), s]))
  const cite = (text: string) => text.replace(/\[(S\d+(?:\s*[,;]\s*S\d+)*)\]/gi, (whole, list: string) => {
    const ids = list.split(/[,;]/).map((x) => x.trim()).filter((x) => known.has(x.toUpperCase()))
    return ids.length ? `[${ids.map(number).join(', ')}]` : ''
  })
  // [S1][S2] and [S1, S2] are the same thing said two ways.
  const body = cite(run.answer.replace(/\r/g, '').replace(/(S\d+)\]\s*\[(?=S\d)/gi, '$1, '))
  const parts = body.split(/^##+\s+/m)
  const lede = (parts.shift() ?? '').split('\n').filter((l) => !/^#\s/.test(l)).join('\n').trim()
  const bullets = (t: string) => t.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean)
  const sections: Gathered['sections'] = []
  let surprises: string[] = []
  let threads: string[] = []
  for (const p of parts) {
    const nl = p.indexOf('\n')
    const head = (nl < 0 ? p : p.slice(0, nl)).trim().replace(/[#*]+/g, '')
    const text = nl < 0 ? '' : p.slice(nl + 1).trim()
    if (!text) continue
    if (/might not expect|surpris/i.test(head)) surprises = bullets(text).slice(0, 4)
    else if (/threads? worth|pull(ing)? next|open questions/i.test(head)) threads = bullets(text).slice(0, 3)
    else sections.push({ question: head, body: text })
  }
  if (!sections.length && lede) sections.push({ question: `What is worth knowing about ${title}?`, body: lede })
  const sources: Source[] = order.map((id, i) => {
    const s = known.get(id)!
    let where = 'the web'
    try { where = new URL(s.url).hostname.replace(/^www\./, '') } catch { /* keep the plain word */ }
    return { n: i + 1, kind: 'search', title: s.title || where, url: s.url, where, text: '' }
  })
  return { title, lede: sections.length && sections[0].body === lede ? '' : lede.split('\n\n')[0], sections, surprises, threads, sources, at, model: `Talent Research${run.model ? ` (${run.model})` : ''}` }
}
