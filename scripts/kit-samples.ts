// Writes one sample page for every look of the artifact kit, to look at in a browser:
//   npx tsx scripts/kit-samples.ts [folder]        (default: a folder in the system's temp directory)
// Nothing here touches the hub or its data folder; the pages are plain files.
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { KIT_LOOK_NAMES, renderSpec, validateSpec } from '../server/epiphany/kit.ts'

const out = resolve(process.argv[2] ?? join(tmpdir(), 'miracle-kit-samples'))
mkdirSync(out, { recursive: true })

const check = validateSpec({
  title: 'Errand board',
  intro: 'What the hub did this week, and what is **waiting on you**. The charts and the table read datasets, so they stay current.',
  blocks: [
    { type: 'stats', items: [
      { label: 'Errands sealed', value: 14, delta: 3 },
      { label: 'Waiting on you', value: 2, delta: -1, tone: 'good' },
      { label: 'Local tokens', value: 1840000, note: 'all on llama.cpp' },
      { label: 'Cloud spend', value: '$0.42', delta: '0.10', tone: 'bad' },
    ] },
    { type: 'columns', columns: [
      [{ type: 'chart', kind: 'bar', title: 'Sealed per day', data: 'week', x: 'day', y: 'sealed' }],
      [{ type: 'chart', kind: 'line', title: 'Tokens per day', unit: 'k', data: 'week', x: 'day', y: ['local', 'cloud'] }],
    ] },
    { type: 'heading', text: 'Needs a decision' },
    { type: 'callout', tone: 'warn', title: 'Review ready', text: 'The second reader **doubts** one errand: a must is unmet. [Open it](#).' },
    { type: 'table', title: 'Open errands', data: 'errands' },
    { type: 'columns', columns: [
      [{ type: 'heading', text: 'This week', level: 3 }, { type: 'timeline', items: [
        { at: 'Mon 09:12', title: 'Backups verified', text: 'The mirror matched the snapshot.' },
        { at: 'Tue 14:40', title: 'Cloud fuse raised to $2' },
        { at: 'Thu 22:05', title: 'The Vigil found 3 documents out of date' },
      ] }],
      [{ type: 'heading', text: 'Rungs', level: 3 },
        { type: 'progress', items: [{ label: 'Core', value: 5, max: 5 }, { label: 'Modules', value: 11, max: 16 }, { label: 'Shewstone', value: 38 }] },
        { type: 'list', items: [{ text: 'Approve the Trumpet seal', done: false }, { text: 'Answer the petition', done: true }, { text: 'Pick a look for the weekly brief', done: false }] }],
    ] },
    { type: 'heading', text: 'Tell the Senior' },
    { type: 'form', fields: [
      { name: 'priority', label: 'What matters most next week?', type: 'radio', options: ['Ship v1', 'Polish', 'Rest'], required: true },
      { name: 'notes', label: 'Anything else', type: 'textarea', placeholder: 'Optional' },
      { name: 'confidence', label: 'How sure are you?', type: 'rating' },
    ], submit: 'Send to the Senior' },
  ],
})
if (!check.ok) throw new Error(check.reasons.join('; '))

const datasets = {
  week: [
    { day: 'Mon', sealed: 2, local: 210, cloud: 4 }, { day: 'Tue', sealed: 3, local: 340, cloud: 0 }, { day: 'Wed', sealed: 1, local: 180, cloud: 12 },
    { day: 'Thu', sealed: 4, local: 420, cloud: 30 }, { day: 'Fri', sealed: 2, local: 390, cloud: 8 }, { day: 'Sat', sealed: 0, local: 90, cloud: 0 }, { day: 'Sun', sealed: 2, local: 210, cloud: 2 },
  ],
  errands: [
    { errand: 'Library shelves', worker: 'pi', state: 'working', minutes: 42, cloud: 0 },
    { errand: 'Trumpet quiet hours', worker: 'claude', state: 'review_ready', minutes: 118, cloud: 0.31 },
    { errand: 'Lantern import', worker: 'pi', state: 'blocked', minutes: 9, cloud: null },
  ],
}

for (const look of KIT_LOOK_NAMES) {
  writeFileSync(join(out, `${look}.html`), renderSpec({ ...check.spec, look }, { datasets, asOf: 'Sample data' }), 'utf8')
}
writeFileSync(join(out, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Artifact kit: the looks</title><style>body{font:17px/1.6 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}li{margin:.4rem 0}</style><h1>Artifact kit: the looks</h1><p>The same page in each look. The form does not send from a file; in the hub it does.</p><ul>${KIT_LOOK_NAMES.map((l) => `<li><a href="${l}.html">${l}</a></li>`).join('')}</ul>`, 'utf8')
console.log(`Wrote ${KIT_LOOK_NAMES.length} sample pages. Open ${join(out, 'index.html')}`)
