// What a task says about itself, the history with its paperwork folded, and finished work claimed by its goal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { claim, dayWord, foldPapers, settle, stateLine } from '../web/src/goals/logic'
import type { Change, GoalTask } from '../shared/types'

const task = (b: Partial<GoalTask> & { id: string }): GoalTask => ({ title: b.id, kind: 'hands', who: 'you', state: 'waiting', needs: [], feeds: [], why: '', steps: [], ...b })
const NOW = new Date(2026, 11, 23, 15).getTime()

test('a task that waits on someone says who, and the day to check back', () => {
  assert.equal(stateLine(task({ id: 'a', waitingOn: 'Dale’s gauge' })), 'Waiting on Dale’s gauge')
  const line = stateLine(task({ id: 'a', waitingOn: 'Dale’s gauge', checkBack: new Date(Date.now() + 86400000).toISOString() }))
  assert.equal(line, 'Waiting on Dale’s gauge · check tomorrow')
  // without anyone to wait on it still names the task it comes after
  const by = new Map([['b', task({ id: 'b', title: 'Buy the pump' })]])
  assert.equal(stateLine(task({ id: 'a', needs: ['b'] }), by), 'After “Buy the pump”')
})

test('a day is said the short way', () => {
  assert.equal(dayWord('2026-12-23', NOW), 'today')
  assert.equal(dayWord('2026-12-24', NOW), 'tomorrow')
  assert.equal(dayWord('2026-12-22', NOW), 'yesterday')
  assert.equal(dayWord('2026-12-26', NOW), 'Saturday')
  assert.equal(dayWord('2027-01-09', NOW), '9 Jan 2027')
  assert.equal(dayWord('soon', NOW), 'soon')
})

test('a task waiting on someone is not ready, even with nothing below it', () => {
  const out = settle([task({ id: 'a', waitingOn: 'Dale' }), task({ id: 'b' })], 'going')
  assert.deepEqual(out.map((t) => t.state), ['waiting', 'ready'])
})

const ch = (id: string, kind: Change['kind'], more: Partial<Change> = {}): Change => ({ id, at: '2026-12-23T10:00:00Z', title: id, kind, files: 1, added: 1, removed: 0, canUndo: kind !== 'papers', ...more })
test('neighbouring changes to the plan and notes fold into one row', () => {
  const rows = foldPapers([ch('p1', 'papers'), ch('p2', 'papers'), ch('k1', 'kept'), ch('p3', 'papers'), ch('u1', 'undo'), ch('p4', 'papers', { undoneBy: 'u1' })])
  assert.deepEqual(rows.map((r) => ('papers' in r ? r.papers.map((c) => c.id) : r.one.id)), [['p1', 'p2'], 'k1', ['p3'], 'u1', 'p4'])
  assert.deepEqual(foldPapers([]), [])
})

test('finished work shows once: under its goal when the goal is shown, by itself otherwise', () => {
  const rows = [{ project: 'shift', name: 'Shift', g: { id: '1', shape: [{ id: '1.1', state: 'try' as const }, { id: '1.2', state: 'waiting' as const }] } }]
  const { under, loose } = claim(rows, [{ id: 'e1', project: 'shift', node: '1.1' }, { id: 'e2', project: 'other', node: '1.1' }, { id: 'e3', project: 'shift' }, { id: 'e4', project: 'shift', node: '9.9' }])
  assert.deepEqual([...under.values()].map((l) => l.map((e) => e.id)), [['e1']])
  assert.deepEqual(loose.map((e) => e.id), ['e2', 'e3', 'e4'])
})
