// Try the goal interview and the drawing of a tree on the model this machine really uses, without touching a hub.
// Usage: npx tsx scripts/try-goals.ts [car|app|code] [redraw] [broad|even|fine]     (SERAPH_URL when Seraph is not on this machine)
// Someone who wants the goal is played by the same model from a few facts, so what it asks can be judged too.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MIRACLE_DATA = mkdtempSync(join(tmpdir(), 'miracle-try-goals-'))
const { Hono } = await import('hono')
const { makeCore } = await import('../server/core/core.ts')
const { register } = await import('../server/choir/index.ts')
const ask = await import('../server/goals/ask.ts')

const TRIALS = {
  car: { words: 'Help me get my Mustang running again.', hasCode: false, context: 'The project: Mustang\n\nNotes:\n- Mustang: 1968, 289 V8, C4 automatic. Parked in the garage under a cover.', person: 'Your 1968 Mustang has sat since 2021. It cranks but does not start. You never checked why. You have hand tools and a jack, about $1,500, and free weekends. You want to drive it to a show in May. You do not care about paint now. The brakes feel soft.', news: 'I checked the spark and it is strong. But the fuel in the tank smells like varnish and the filter is full of rust.' },
  app: { words: 'I want an app that tells my family which nights I am on shift.', hasCode: false, context: 'The project: Shift app', person: 'You work 24-hour shifts with three days off between them. Your wife and two kids keep asking which nights you are away. They use iPhones. You want something they open and see at once. You sometimes trade shifts. You have a home server. No money for it. You would like it before summer.', news: 'It turns out my wife would rather see it in her normal calendar than open another app.' },
  code: { words: 'Give Miracle a way to send me a short morning summary on my phone.', hasCode: true, context: 'The project: Miracle\n\nIts code, as last mapped:\nA self-hosted hub (TypeScript, Node, Hono, SQLite, React). Parts: Altar (decisions waiting), Vigil (night jobs; it already writes a morning brief as a note), Trumpet (push notifications to phones through web push, built), Hours (family calendar), Orison (notes). Tests: npm test.', person: 'You want one notification at 7 in the morning on your phone with what matters: decisions waiting, the calendar for today, and what got done overnight. Tapping it opens the full brief. On shift days it should come at 6. Nothing should go to an outside service. Keep it under five lines.', news: 'Trumpet already has a schedule setting I forgot about, so sending at a set time works today.' },
}
const which = (process.argv[2] ?? 'car') as keyof typeof TRIALS
const t = TRIALS[which]
if (!t) { console.error('car, app or code'); process.exit(1) }

const detail = (['broad', 'even', 'fine'] as const).find((d) => process.argv.includes(d)) ?? 'even'
const core = makeCore(new Hono())
register(core)
const timed = async <T>(what: string, fn: () => Promise<T>): Promise<T> => { const at = Date.now(); try { return await fn() } finally { console.log(`   (${what}: ${((Date.now() - at) / 1000).toFixed(1)} s)`) } }
const about: import('../server/goals/ask.ts').About = { words: t.words, context: t.context, interview: [], hasCode: t.hasCode, detail }
console.log(`GOAL: ${t.words}   (${detail})\n`)
for (let i = 0; i < ask.LEVELS[detail].questions; i++) {
  const q = await timed('question', () => ask.nextQuestion(core, which, about))
  if (q.enough) { console.log('Enough.\n'); break }
  console.log(`Q${i + 1}: ${q.ask.text}   [about ${q.left} left]${q.ask.many ? ' (several)' : ''}\n   why: ${q.ask.why ?? '-'}\n   ${q.ask.options.map((o) => `[${o.label}${o.hint ? ` / ${o.hint}` : ''}]`).join(' ')}`)
  const r = await core.choir.complete({ lane: 'you', label: 'Playing the person', role: 'small', think: false, temperature: 0.4, maxTokens: 120, messages: [{ role: 'system', content: `You play this person: ${t.person}\nAnswer the question in one short sentence, as they would type it on a phone. Pick one of the offered answers when it fits. If the facts do not say, answer that you do not know.` }, { role: 'user', content: `${q.ask.text}\nOffered: ${q.ask.options.map((o) => o.label).join('; ') || 'nothing'}` }] })
  about.interview.push({ question: q.ask.text, answer: r.text.trim(), at: '' })
  console.log(`   A: ${r.text.trim()}`)
}
const told = await timed('saying it back', () => ask.sayBack(core, which, about))
about.meaning = told.meaning
console.log(`\n${told.title}\n${ask.meant(told.meaning)}\n`)
const show = (tasks: Awaited<ReturnType<typeof ask.drawTree>>) => { for (const x of tasks) console.log(`${x.id} [${x.kind}${x.guess ? ', guess' : ''}, ${x.size ?? '-'}] ${x.title}   <- ${x.needs.join(', ') || 'nothing'}\n      ${x.why}${x.question ? `\n      ? ${x.question} ${(x.options ?? []).map((o) => `[${o.label}]`).join(' ')}` : ''}${x.steps.map((s) => `\n      - ${s}`).join('')}${x.doneWhen ? `\n      check: ${x.doneWhen}` : ''}`) }
const tree = await timed('drawing', () => ask.drawTree(core, which, '1', about))
show(tree)
if (process.argv[3] === 'redraw') {
  const first = tree.find((x) => !x.needs.length)!
  const r = await timed('\nredrawing', () => ask.redrawTree(core, which, '1', about, tree.map((d) => ({ draft: d, state: d === first ? 'done' : 'waiting' })), t.news, []))
  console.log(`NEWS: ${t.news}\n${r.says}\n`)
  show(r.tasks)
}
process.exit(0)
