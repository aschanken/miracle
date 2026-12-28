import type { Actor, LectorAnswer, LibCommand, SearchHit } from '../../shared/types.ts'
import type { ChatMsg, Core } from '../core/core.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import type { ScriptoriumIndexer } from './indexer.ts'
import { PLAIN_MARKDOWN } from '../writing.ts'

const MAX_ROUNDS = 4

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from',
  'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'that', 'the',
  'their', 'this', 'to', 'us', 'was', 'we', 'what', 'when', 'where', 'which', 'who',
  'why', 'will', 'with', 'you', 'your',
])

const LECTOR_TOOLS = [
  {
    name: 'search',
    description: 'Search the Scriptorium library by keyword query and optional scope.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms' },
        scope: { type: 'string', description: 'Optional source or scope filter' },
      },
      required: ['query'],
    },
  },
  {
    name: 'outline',
    description: 'Return the heading outline of a document by its doc id.',
    parameters: {
      type: 'object',
      properties: {
        doc: { type: 'string', description: 'Document id' },
      },
      required: ['doc'],
    },
  },
  {
    name: 'read',
    description: 'Read a specific section (or full text) of a document by doc id and section heading.',
    parameters: {
      type: 'object',
      properties: {
        doc: { type: 'string', description: 'Document id' },
        section: { type: 'string', description: 'Optional section heading path' },
      },
      required: ['doc'],
    },
  },
  {
    name: 'whereis',
    description: 'Locate documentation for a named component, service, or config.',
    parameters: {
      type: 'object',
      properties: {
        component: { type: 'string', description: 'Component, config, or product name' },
      },
      required: ['component'],
    },
  },
]

const SYSTEM_TOOLS = [
  {
    name: 'systems',
    description: 'List the systems (shelves) the library keeps reference for: id, title, summary, health.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'system',
    description: 'The briefing of one system: summary, facts, commands, books. Read it before answering about that system.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'System id' } },
      required: ['id'],
    },
  },
  {
    name: 'commands',
    description: 'Look up commands the library knows (restart, status, logs…), optionally on one system.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the command is for' },
        system: { type: 'string', description: 'Optional system id' },
      },
      required: ['query'],
    },
  },
]

const PROPOSE_TOOL = {
  name: 'propose',
  description: 'File a change to a reference book for the owner to accept. Nothing is written until they do.',
  parameters: {
    type: 'object',
    properties: {
      system: { type: 'string', description: 'System id' },
      book: { type: 'string', description: 'Book file name, e.g. overview.md' },
      title: { type: 'string', description: 'Book title' },
      content: { type: 'string', description: 'The full new text of the book (markdown)' },
      why: { type: 'string', description: 'Why the change is right' },
    },
    required: ['system', 'book', 'content', 'why'],
  },
}

const ALL_TOOL_NAMES = new Set([...LECTOR_TOOLS, ...SYSTEM_TOOLS, PROPOSE_TOOL].map((t) => t.name))

const SYSTEM_PROMPT = `You are the Librarian (the Lector) of a personal machine's reference library.
The library holds shelves, one per system (services, the machine itself, tools), plus project docs, notes and past sessions.
The systems' shelves outrank sessions: look there first (tools systems, system, commands), then search, outline, read, whereis.
You never edit documents yourself.
Answer briefly. When a command was asked for, give it first, in a fenced code block, with one line on what it does.
Every factual claim in your final answer MUST include an inline citation formatted exactly as [doc_id § section].
If the shelves do not hold the answer, say so plainly and name the shelf that should hold it.

${PLAIN_MARKDOWN}`

const HOW_TO = /^\s*(how\b|what\s+(is\s+the\s+)?command|restart|start|stop|where\b)/i
const WANTS_WRITE = /\b(write|rewrite|update|correct|fix|add|document|draft|propose|change|edit|amend)\b/i
const wordCount = (q: string) => (q.match(/[\p{L}\p{N}]+/gu) ?? []).length

function svc<T>(core: Core, key: 'systems' | 'keeper'): T | undefined {
  try { return (core.services.scriptorium?.[key] as T | undefined) ?? undefined } catch { return undefined }
}

/**
 * Some local models write a tool call out as text instead of making it (`<tool_call><function=read>…`),
 * most often when they are no longer offered tools. Read those calls back out of the text.
 */
export function textToolCalls(text: string, offered?: Set<string>): { id: string; name: string; arguments: Record<string, unknown> }[] {
  const out: { id: string; name: string; arguments: Record<string, unknown> }[] = []
  const known = offered ?? ALL_TOOL_NAMES
  let m: RegExpExecArray | null
  const xml = /<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/g
  while ((m = xml.exec(text)) !== null) {
    if (!known.has(m[1])) continue
    const args: Record<string, unknown> = {}
    const param = /<parameter=([\w.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g
    let p: RegExpExecArray | null
    while ((p = param.exec(m[2])) !== null) args[p[1]] = p[2]
    out.push({ id: `text-${out.length}`, name: m[1], arguments: args })
  }
  const json = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g
  while ((m = json.exec(text)) !== null) {
    try {
      const o = JSON.parse(m[1])
      const name = String(o?.name ?? '')
      if (known.has(name)) out.push({ id: `text-${out.length}`, name, arguments: typeof o.arguments === 'string' ? JSON.parse(o.arguments) : (o.arguments ?? o.parameters ?? {}) })
    } catch { /* not a call */ }
  }
  return out.slice(0, 6)
}

/** An answer a person can read: no tool calls written as text, no thinking left in. */
export function answerText(text: string): string {
  return text
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '')
    .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '')
    .replace(/<function=[\w.-]+>[\s\S]*?(?:<\/function>|$)/g, '')
    .replace(/<\/?(?:tool_call|function|parameter)[^>]*>/g, '')
    .trim()
}

function stripMarks(s: string): string {
  return s.replace(/<\/?mark>/g, '')
}

function lookupCommands(core: Core, question: string, system?: string, actor?: Actor): LibCommand[] {
  const systems = svc<any>(core, 'systems')
  if (!systems) return []
  try {
    let found: LibCommand[] = systems.commands(question, system, actor) ?? []
    if (found.length === 0) {
      const tokens = (question.match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 2 && !STOP_WORDS.has(t.toLowerCase()))
      if (tokens.length > 0) found = systems.commands(tokens.join(' '), system, actor) ?? []
    }
    // The same line written on a card and in a book is one command.
    const seen = new Set<string>()
    return found.filter((c) => { const k = `${c.system}\0${c.run.trim()}`; if (seen.has(k)) return false; seen.add(k); return true }).slice(0, 3)
  } catch { return [] }
}

function extractiveFallback(
  core: Core,
  indexer: ScriptoriumIndexer,
  question: string,
  scope?: string,
  doc?: string,
  actor?: Actor,
  system?: string,
  noModel = false,
  skipCommands = false,
): LectorAnswer {
  if (!skipCommands && !doc && (noModel || HOW_TO.test(question) || wordCount(question) < 6)) {
    const cmds = lookupCommands(core, question, system, actor)
    if (cmds.length > 0) {
      const rest = extractiveFallback(core, indexer, question, scope, doc, actor, system, false, true)
      const names = cmds.map((c) => `**${c.label}** (${c.systemTitle})`).join(', ')
      const hasRest = rest.citations.length > 0
      return {
        answer: `The shelves keep ${cmds.length === 1 ? 'a command' : 'commands'} for that: ${names}.${cmds.some((c) => c.danger) ? ' One of them changes or stops something.' : ''}${hasRest ? ' Where they are written down is cited below.' : ''}`,
        citations: rest.citations,
        commands: cmds,
      }
    }
  }
  // Asked on a shelf, the passages come from that shelf.
  if (!scope && system) scope = system
  let hits: SearchHit[] = indexer.search(question, { scope, doc, limit: 9, mode: 'and' }, actor)
  if (hits.length === 0) {
    const tokens = (question.match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((t) => t.length > 2 && !STOP_WORDS.has(t.toLowerCase()))
    if (tokens.length > 0) {
      hits = indexer.search(tokens.join(' '), { scope, doc, limit: 9, mode: 'or' }, actor)
    }
  }
  // What says how things are now outranks what was written down then, and both outrank what was said in passing:
  // living documents, then records, then sessions, unless sessions were asked for.
  if (scope !== 'transcript') {
    const rank = (h: SearchHit) => (h.doc.source === 'transcript' ? 2 : h.doc.record ? 1 : 0)
    hits = hits.map((h, i) => ({ h, i })).sort((a, b) => rank(a.h) - rank(b.h) || a.i - b.i).map(({ h }) => h)
  }
  hits = hits.slice(0, 3)
  if (hits.length === 0) {
    return {
      answer: doc
        ? 'Nothing in this document matches the question. Try asking the whole library.'
        : 'No matching documentation was found in the Scriptorium library.',
      citations: [],
    }
  }

  // A passage cut mid-block must not leave a code fence open over the rest of the answer.
  const lines = hits.map((h) => `- **${h.doc.title}** (*${h.section}*): ${stripMarks(h.snippet).replace(/```\w*/g, ' ').replace(/\s*\n\s*/g, ' ')} [${h.doc.id} § ${h.section}]`)
  const citations = hits.map((h) => ({
    doc: h.doc.id,
    title: h.doc.title,
    section: h.section,
  }))
  return {
    answer: `Based on the library:\n\n${lines.join('\n')}`,
    citations,
  }
}

function extractCitations(
  answer: string,
  indexer: ScriptoriumIndexer,
  evidence: Map<string, { doc: string; title: string; section: string }>,
  actor?: Actor,
): { doc: string; title: string; section: string }[] {
  const result: { doc: string; title: string; section: string }[] = []
  const seen = new Set<string>()
  const add = (doc: string, title: string, section: string) => {
    const key = `${doc}\0${section}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ doc, title, section })
  }

  // Match [doc_id § section] or [doc_id | section]
  const re = /\[([^\]§|]+?)\s*[§|]\s*([^\]]+?)\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(answer)) !== null) {
    const docId = m[1].trim()
    const section = m[2].trim()
    const d = indexer.getDoc(docId, actor)
    if (d) add(d.id, d.title, section)
  }

  // If the model referenced doc IDs without exact brackets, match any evidence cited in text.
  if (result.length === 0) {
    for (const ev of evidence.values()) {
      if (answer.includes(ev.doc) || answer.includes(ev.title)) {
        add(ev.doc, ev.title, ev.section)
      }
    }
  }
  // If still empty, only attach sections the model actually read (never pad negative "no answer" replies with unread search hits).
  const looksNegative = /\b(no answer|no matching|not found|does not mention|cannot find|nothing in the library)\b/i.test(answer)
  if (result.length === 0 && !looksNegative) {
    for (const ev of evidence.values()) {
      add(ev.doc, ev.title, ev.section)
      if (result.length >= 5) break
    }
  }
  return result
}

export function createLector(core: Core, indexer: ScriptoriumIndexer) {
  try {
    core.settings.define({
      key: 'scriptorium.lectorRole',
      group: 'scriptorium',
      label: 'Lector model tier',
      description: 'Which model tier answers questions in the Scriptorium library.',
      type: 'select',
      default: 'small',
      options: [
        { value: 'small', label: 'Small (fast)' },
        { value: 'large', label: 'Large (deeper synthesis)' },
      ],
    })
    core.settings.define({
      key: 'scriptorium.lectorRounds',
      group: 'scriptorium',
      label: 'Lector search rounds',
      description: 'Maximum search/read rounds the Lector takes before writing its cited answer.',
      type: 'number',
      default: 4,
      min: 2,
      max: 12,
      unit: 'rounds',
    })
  } catch { /* already defined */ }

  function runTool(
    name: string,
    args: any,
    defaultScope: string | undefined,
    evidence: Map<string, { doc: string; title: string; section: string }>,
    searched: Map<string, { doc: string; title: string; section: string }>,
    actor?: Actor,
    trace?: { commands: LibCommand[]; proposal?: string; canPropose: boolean },
  ): unknown {
    const input = args && typeof args === 'object' ? args : {}
    if (name === 'systems' || name === 'system' || name === 'commands') {
      const systems = svc<any>(core, 'systems')
      if (!systems) return { error: 'The reference shelves are not available.' }
      try {
        if (name === 'systems') {
          return systems.list(actor).map((v: any) => ({ id: v.id, title: v.title, summary: v.summary, health: v.health?.state, books: v.books, commands: v.commandCount }))
        }
        if (name === 'system') return { id: String(input.id ?? ''), briefing: String(systems.briefing(String(input.id ?? ''), actor)).slice(0, 6000) }
        const found: LibCommand[] = systems.commands(String(input.query ?? ''), input.system ? String(input.system) : undefined, actor).slice(0, 8)
        trace?.commands.push(...found)
        return found.map((c) => ({ label: c.label, run: c.run, system: c.system, danger: c.danger ?? false, ...(c.note ? { note: c.note } : {}), ...(c.doc ? { doc: c.doc, section: c.section } : {}) }))
      } catch (e: any) { return { error: e?.message ?? String(e) } }
    }
    if (name === 'propose') {
      const keeper = svc<any>(core, 'keeper')
      if (!trace?.canPropose || !keeper) return { error: 'Not available.' }
      try {
        const p = keeper.propose({ system: String(input.system ?? ''), book: String(input.book ?? ''), title: input.title ? String(input.title) : undefined, content: String(input.content ?? ''), why: String(input.why ?? ''), kind: 'write' }, actor)
        trace.proposal = p.id
        return { filed: p.id, note: 'The owner has to accept it before any book changes.' }
      } catch (e: any) { return { error: e?.message ?? String(e) } }
    }
    if (name === 'search') {
      const hits = indexer.search(String(input.query ?? ''), {
        scope: input.scope ?? defaultScope,
        limit: 6,
      }, actor)
      for (const h of hits.slice(0, 3)) {
        searched.set(`${h.doc.id}\0${h.section}`, {
          doc: h.doc.id,
          title: h.doc.title,
          section: h.section,
        })
      }
      return hits.map((h) => ({
        doc: h.doc.id,
        title: h.doc.title,
        section: h.section,
        snippet: stripMarks(h.snippet),
        ...(h.shelf ? { shelf: h.shelf } : {}),
        ...(h.version ? { version: h.version } : {}),
        ...(h.source ? { source: h.source } : {}),
      }))
    }
    if (name === 'outline') {
      const d = indexer.getDoc(String(input.doc ?? ''), actor)
      if (!d) return { error: `Document not found: ${input.doc}` }
      return { doc: d.id, title: d.title, outline: d.outline }
    }
    if (name === 'read') {
      try {
        const res = indexer.readSection(String(input.doc ?? ''), input.section ? String(input.section) : undefined, actor)
        evidence.set(`${res.doc.id}\0${res.section}`, {
          doc: res.doc.id,
          title: res.doc.title,
          section: res.section,
        })
        return { doc: res.doc.id, title: res.doc.title, section: res.section, text: res.text.slice(0, 4000) }
      } catch (e: any) {
        return { error: e?.message ?? String(e) }
      }
    }
    if (name === 'whereis') {
      const docs = indexer.whereis(String(input.component ?? ''), actor)
      return docs.map((d) => ({ doc: d.id, title: d.title, source: d.source, scope: d.scope, path: d.path }))
    }
    return { error: `Unknown tool: ${name}` }
  }

  async function ask(question: string, scope?: string, docId?: string, actor?: Actor, more: { system?: string; history?: { q: string; a: string }[] } = {}): Promise<LectorAnswer> {
    if (typeof question !== 'string' || !question.trim()) {
      throw new ToolError('question is required', 400)
    }
    const system = typeof more?.system === 'string' && more.system.trim() ? more.system.trim() : undefined

    // A question asked with a book open is a question about that book first.
    const open = docId ? indexer.getDoc(docId, actor) : undefined
    if (docId && !open) throw new ToolError(`Document not found: ${docId}`, 404)

    const fallback = (noModel = false) => extractiveFallback(core, indexer, question, scope, open?.id, actor, system, noModel)

    let state
    try {
      state = core.choir.state()
    } catch {
      return fallback(true)
    }

    if (!state || state.provider === 'mock' || state.provider === 'none' || !state.reachable) {
      return fallback(true)
    }

    // What this asker may be offered.
    const hasSystems = !!svc<any>(core, 'systems')
    const canPropose = hasSystems && !!svc<any>(core, 'keeper') && isOwner(actor) && WANTS_WRITE.test(question)
    const tools = [...LECTOR_TOOLS, ...(hasSystems ? SYSTEM_TOOLS : []), ...(canPropose ? [PROPOSE_TOOL] : [])]
    const offered = new Set(tools.map((t) => t.name))
    const trace = { commands: [] as LibCommand[], proposal: undefined as string | undefined, canPropose }

    const messages: ChatMsg[] = [{ role: 'system', content: SYSTEM_PROMPT }]
    for (const h of (Array.isArray(more?.history) ? more.history : []).slice(-6)) {
      if (typeof h?.q !== 'string' || typeof h?.a !== 'string' || !h.q.trim() || !h.a.trim()) continue
      messages.push({ role: 'user', content: h.q.slice(0, 2000) }, { role: 'assistant', content: h.a.slice(0, 4000) })
    }
    messages.push({ role: 'user', content: scope ? `${question}\n\n(Prefer scope: ${scope})` : question })
    const last = messages[messages.length - 1]
    if (system) last.content += `\n\nThis question is about the shelf ${JSON.stringify(system)}. ${hasSystems ? `Read its briefing first (tool system, id "${system}").` : ''}`
    if (canPropose) last.content += '\n\nIf a book should be written or corrected, use the propose tool with the full new text; it only files a proposal for the owner.'
    if (open) {
      // One user turn, not two: some local chat templates refuse two in a row.
      const outline = open.outline.slice(0, 60).map((o) => `${'  '.repeat(Math.max(0, o.level - 1))}- ${o.text}`).join('\n')
      last.content += `\n\nI have this document open, and the question is about it. Read from it first (tool read, doc "${open.id}"), and only look elsewhere if it does not answer.\nDocument id: ${open.id}\nTitle: ${JSON.stringify(open.title)}\nIts headings, quoted as data:\n${outline || '(no headings)'}`
    }
    const evidence = new Map<string, { doc: string; title: string; section: string }>()
    const searched = new Map<string, { doc: string; title: string; section: string }>()
    let lectorRole: 'small' | 'large' = 'small'
    let maxRounds = MAX_ROUNDS
    try {
      if (core.settings.get<string>('scriptorium.lectorRole') === 'large') lectorRole = 'large'
      const r = Number(core.settings.get<number>('scriptorium.lectorRounds'))
      if (Number.isInteger(r) && r >= 2 && r <= 12) maxRounds = r
    } catch { /* defaults */ }

    const finish = (answer: string, ev: typeof evidence): LectorAnswer => {
      const out: LectorAnswer = { answer, citations: extractCitations(answer, indexer, ev, actor) }
      const seen = new Set<string>()
      const used = trace.commands.filter((c) => {
        const first = c.run.split('\n')[0].trim()
        const key = `${c.system}\0${c.run}`
        if (seen.has(key) || !first || !answer.includes(first)) return false
        seen.add(key)
        return true
      }).slice(0, 4)
      if (used.length > 0) out.commands = used
      if (trace.proposal) out.proposal = trace.proposal
      return out
    }

    try {
      let lastText = ''
      for (let round = 0; round < maxRounds; round++) {
        const isLast = round === maxRounds - 1
        // The last round is for writing, and says so: a model that still wants to look something up is told to stop.
        if (isLast) {
          messages.push({
            role: 'user',
            content: 'You have read enough. Write the answer now, in plain sentences, from what you have read. Do not call a tool. Cite each claim as [doc_id § section]. If what you read does not answer the question, say so plainly.',
          })
        }
        const res = await core.choir.complete({
          lane: 'you',
          role: lectorRole,
          label: 'lector.ask',
          messages,
          tools: isLast ? undefined : tools,
        })
        lastText = res.text ?? ''
        const structured = res.toolCalls ?? []
        const calls = structured.length > 0 || isLast ? structured : textToolCalls(lastText, offered)
        if (calls !== structured) lastText = answerText(lastText)
        if (calls.length === 0 || isLast) {
          const answer = answerText(lastText)
          if (answer.length < 12) return fallback()
          return finish(answer, evidence.size > 0 ? evidence : searched)
        }

        messages.push({
          role: 'assistant',
          content: lastText,
          tool_calls: calls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}) },
          })),
        })

        for (const tc of calls) {
          const parsedArgs = typeof tc.arguments === 'string'
            ? (() => { try { return JSON.parse(tc.arguments) } catch { return {} } })()
            : tc.arguments
          const out = offered.has(tc.name)
            ? runTool(tc.name, parsedArgs, scope, evidence, searched, actor, trace)
            : { error: `Unknown tool: ${tc.name}` }
          messages.push({
            role: 'tool',
            name: tc.name,
            tool_call_id: tc.id,
            content: JSON.stringify(out),
          })
        }
      }

      if (answerText(lastText).length >= 12) return finish(answerText(lastText), evidence)
      return fallback()
    } catch {
      return fallback()
    }
  }

  return { ask }
}
