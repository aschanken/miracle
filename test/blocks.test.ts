import { test } from 'node:test'
import assert from 'node:assert/strict'
import { after, check, countTasks, dropDone, isDone, read, readLine, shift, turn, uncheckAll, write } from '../web/src/views/orison/blockDoc.ts'

const SAMPLES = [
  '',
  '\n',
  'one line',
  '# Groceries\n\n- [ ] Oat milk\n- [x] Eggs\n  - [ ] free range\n\nRemember the bags.\n',
  '# T\n\n```js\nconst a = 1\n\n- [ ] not a task\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quoted\n> again\n\n1. one\n2) two\n\n---\n\n![pic](/api/notes/files/a.png)\n[Recording 9:01](/api/notes/files/r.webm)\n\n   \n\ntrailing   \n\n\n',
  '- [ ]\n- [x] \n-\n- \n#nospace\n# \n>\n* star\n+ plus\n\t- tabbed\n<div>html</div>\n<p>more</p>\ntext [link](https://example.com) alone\n',
  '```\nunclosed fence\n- [ ] x',
  'a\r\nb\r\n',
]

test('a note read into lines and written back is the same note', () => {
  for (const s of SAMPLES) assert.equal(write(read(s)), s)
  // and any mix of lines
  const bits = ['', '   ', '# h', '## h2', '- a', '- [ ] t', '- [x] d', '1. n', '> q', 'plain', '```', '| t |', '---', '  - in', '![p](/api/notes/files/p.png)', '<b>x</b>', '~~~']
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 400; i++) {
    const s = Array.from({ length: Math.floor(rnd() * 14) }, () => bits[Math.floor(rnd() * bits.length)]).join('\n')
    assert.equal(write(read(s)), s)
  }
})

test('lines are read as what they are', () => {
  assert.deepEqual(readLine('- [ ] Oat milk'), { kind: 'task', pre: '- [ ] ', text: 'Oat milk' })
  assert.deepEqual(readLine('  - [x] Eggs'), { kind: 'task', pre: '  - [x] ', text: 'Eggs' })
  assert.deepEqual(readLine('- [ ]'), { kind: 'task', pre: '- [ ]', text: '' })
  assert.deepEqual(readLine('- item'), { kind: 'li', pre: '- ', text: 'item' })
  assert.deepEqual(readLine('12. item'), { kind: 'ol', pre: '12. ', text: 'item' })
  assert.deepEqual(readLine('## Head'), { kind: 'h', pre: '## ', text: 'Head' })
  assert.deepEqual(readLine('> said'), { kind: 'quote', pre: '> ', text: 'said' })
  assert.equal(readLine('---').kind, 'raw')
  assert.equal(readLine('#tag at the start').kind, 'p')
  assert.equal(readLine('see [this](https://example.com)').kind, 'p')
  const d = read('# T\n\n```\n- [ ] inside\n```\n- [ ] outside')
  assert.deepEqual(d.blocks.map((b) => b.kind), ['h', 'raw', 'task'])
})

test('ticking, turning, moving in and the next line', () => {
  const [t] = read('- [ ] milk').blocks
  assert.equal(isDone(t), false)
  assert.equal(check(t, true).pre, '- [x] ')
  assert.equal(isDone(check(t, true)), true)
  assert.equal(turn(t, 'li').pre, '- ')
  assert.equal(turn(t, 'p').pre, '')
  assert.equal(shift(t, 1).pre, '  - [ ] ')
  assert.equal(shift(shift(t, 1), -1).pre, '- [ ] ')
  assert.equal(after(check(t, true)).pre, '- [ ] ')
  assert.equal(after(read('3. c').blocks[0]).pre, '4. ')
  assert.deepEqual(after(read('words').blocks[0]).blank, [''])
})

test('a list used again: untick all, drop the ticked, count', () => {
  const s = '# G\n\n- [x] a\n- [ ] b\n- [x] c\n\nafter'
  assert.equal(uncheckAll(s), '# G\n\n- [ ] a\n- [ ] b\n- [ ] c\n\nafter')
  assert.equal(dropDone(s), '# G\n\n- [ ] b\n\nafter')
  assert.deepEqual(countTasks(s), { done: 2, all: 3 })
  // an empty paragraph is a place for the cursor, not a line of the note
  const d = read('a')
  d.blocks.push({ id: 'x', kind: 'p', blank: [''], pre: '', text: '' })
  assert.equal(write(d), 'a')
})
