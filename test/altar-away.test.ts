import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Actor, ScrollEvent } from '../shared/types.ts'

const { awayLines } = await import('../server/altar/away.ts')

const me: Actor = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' }
const cait: Actor = { kind: 'you', id: 'cait', name: 'Cait', role: 'member' }
const sys: Actor = { kind: 'system', id: 'miracle' }
const agent: Actor = { kind: 'agent', id: 'scryer:e1', name: 'Scryer' }

let n = 0
function ev(type: string, summary: string, extra: Partial<ScrollEvent> = {}): ScrollEvent {
  n++
  return { id: n, ts: new Date(1_700_000_000_000 + n * 1000).toISOString(), type, actor: sys, summary, ...extra }
}

describe('Altar away summary', () => {
  it('keeps actions, drops file and Pulse churn, and folds repeats', () => {
    const oldest: ScrollEvent[] = [
      // Pulse churn: data files, file writes, living page versions, published links.
      ...Array.from({ length: 20 }, (_, i) => ev('artifact.data.written', `Wrote data "focus${i}" in "Miracle Pulse"`, { data: { artifact: 'pulse' } })),
      ev('artifact.file.written', 'Saved file "a.json" (12 bytes) in artifact "Miracle Pulse"', { data: { artifact: 'pulse' } }),
      ev('artifact.updated', 'Updated artifact "Miracle Pulse" to v40', { actor: { kind: 'agent', id: 'voice' }, data: { artifact: 'pulse', title: 'Miracle Pulse', version: 40, living: true } }),
      ev('artifact.updated', 'Updated artifact "Miracle Pulse" to v41', { data: { artifact: 'pulse', title: 'Miracle Pulse', version: 41, living: true } }),
      ev('artifact.published', 'The outside link to "Miracle Pulse" now shows v41', { data: { artifact: 'pulse' } }),
      ev('pulse.focus', 'Focus set'),
      // An errand going through its states.
      ev('errand.state', 'Errand "Fix login" queued -> working', { errand: 'e1', data: { from: 'queued', to: 'working' } }),
      ev('errand.progress', 'Edited server/a.ts', { errand: 'e1' }),
      ev('errand.state', 'Errand "Fix login" working -> review_ready', { errand: 'e1', data: { from: 'working', to: 'review_ready' } }),
      ev('errand.sealed', 'Errand "Fix login" is review-ready (pass, 3 files): ok', { actor: agent, errand: 'e1' }),
      ev('errand.state', 'Errand "Fix login" review_ready -> done', { errand: 'e1', data: { from: 'review_ready', to: 'done' } }),
      // An automation that ran three times.
      ev('automation.fired', 'Automation "Tidy inbox" fired: Called tool x', { data: { rule: 'r1', status: 'executed' } }),
      ev('automation.fired', 'Automation "Tidy inbox" fired: Called tool x', { data: { rule: 'r1', status: 'executed' } }),
      ev('automation.fired', 'Automation "Tidy inbox" fired: Called tool x', { data: { rule: 'r1', status: 'executed' } }),
      // Someone else shared a note; I shared one myself.
      ev('note.shared', 'Cait shared "Groceries" with Ash.', { actor: cait, data: { note: 'n1', audience: ['ash', 'cait'] } }),
      ev('note.shared', 'Ash shared "Plans" with Cait.', { actor: me, data: { note: 'n2' } }),
      ev('note.saved', 'Saved note "Groceries"', { actor: cait, data: { note: 'n1' } }),
      // A plugin that fell over and came back.
      ev('plugin.down', 'Plugin Lantern is down: timeout', { data: { plugin: 'lantern' } }),
      ev('plugin.recovered', 'Plugin Lantern recovered', { data: { plugin: 'lantern' } }),
      // Cait adding to a list twice.
      ev('hearth.list.added', 'Cait added “milk” to Groceries.', { actor: cait, data: { list: 'l1' } }),
      ev('hearth.list.added', 'Cait added “eggs” to Groceries.', { actor: cait, data: { list: 'l1' } }),
    ]
    const lines = awayLines([...oldest].reverse(), me)
    const said = lines.map((l) => l.summary)
    assert.deepEqual(said, [
      'Cait added 2 things to Groceries.',
      'Plugin Lantern went down and came back.',
      'Cait shared "Groceries" with Ash.',
      'Automation “Tidy inbox” ran 3 times.',
      'Errand “Fix login” finished.',
    ])
    assert.equal(lines.find((l) => l.errand === 'e1')?.data?.count, 3)
  })

  it('respects who may hear an event and the line limit', () => {
    const many = Array.from({ length: 50 }, (_, i) => ev('note.reminder', `Reminder: thing ${i}`, { data: { note: `n${i}` } }))
    assert.equal(awayLines(many, me).length, 30)
    assert.equal(awayLines(many, me, (e) => e.data?.note === 'n3').length, 1)
  })
})
