// Where the tasks of a goal stand: web/src/goals/layout.ts. Pure geometry, so it is tested without a page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GOAL, layout, reach, soundNeeds, wouldLoop, type Layout, type LNode, type LayoutOpts } from '../web/src/goals/layout.ts'

const O: LayoutOpts = { w: 190, h: 64, gapX: 26, gapY: 56, goalW: 300, goalH: 84, wrap: 6 }
const t = (id: string, ...needs: string[]): LNode => ({ id, needs })

// the Mustang: two lines of work that join, one task feeding two others
const MUSTANG: LNode[] = [
  t('spark'), t('fuel'), t('compression'), t('decide', 'spark', 'fuel', 'compression'), t('battery'),
  t('carb', 'decide'), t('ignition', 'decide'), t('tank', 'fuel'), t('start', 'carb', 'ignition', 'tank', 'battery'), t('brakes'), t('drive', 'start', 'brakes'),
]

function overlaps(l: Layout): string[] {
  const out: string[] = []
  const boxes = [...l.nodes.map((n) => ({ ...n })), { id: 'goal', ...l.goal }]
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j]
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.push(`${a.id} on ${b.id}`)
  }
  return out
}
function sound(l: Layout, tasks: LNode[]) {
  assert.deepEqual(overlaps(l), [], 'no two boxes overlap')
  assert.equal(l.nodes.length, tasks.length, 'every task is placed')
  for (const n of l.nodes) { assert.ok(n.x >= 0 && n.x + n.w <= l.width + 0.5, `${n.id} is inside the picture`); assert.ok(n.y > l.goal.y + l.goal.h, `${n.id} is below the goal`) }
  for (const k of l.links) {
    for (let i = 1; i < k.pts.length; i++) assert.ok(k.pts[i][1] <= k.pts[i - 1][1], `the thread ${k.from} to ${k.to} never turns downward`)
    assert.ok(k.pts.at(-1)![1] < k.pts[0][1], `the thread ${k.from} to ${k.to} goes upward`)
    assert.ok(!/NaN|undefined/.test(k.d))
  }
}

test('a normal goal: nothing overlaps, every thread goes upward, the goal is on top', () => {
  const l = layout(MUSTANG, O)
  sound(l, MUSTANG)
  // every need stands below what it opens
  for (const task of MUSTANG) for (const n of task.needs) assert.ok(l.byId[n].y > l.byId[task.id].y, `${n} stands below ${task.id}`)
  // one thread per need, and one to the goal from each task nothing else needs
  assert.equal(l.links.length, MUSTANG.reduce((n, x) => n + x.needs.length, 0) + 1)
  assert.deepEqual(l.links.filter((k) => k.to === GOAL).map((k) => k.from), ['drive'])
  // it fits a laptop without scrolling sideways
  assert.ok(l.width <= 1100, `width ${l.width}`)
})

test('it is the same picture every time', () => {
  assert.deepEqual(layout(MUSTANG, O), layout(MUSTANG.map((x) => ({ ...x, needs: [...x.needs] })), O))
})

test('adding one task leaves the others in their order', () => {
  const before = layout(MUSTANG, O)
  const order = (l: Layout) => { const rows = new Map<number, string[]>(); for (const n of [...l.nodes].sort((a, b) => a.x - b.x)) rows.set(n.y, [...(rows.get(n.y) ?? []), n.id]); return rows }
  for (const extra of [t('plugs', 'spark'), t('wiring'), t('hoses', 'fuel')]) {
    const tasks = extra.id === 'plugs' ? MUSTANG.map((x) => (x.id === 'ignition' ? { ...x, needs: [...x.needs, 'plugs'] } : x)).concat(extra) : extra.id === 'hoses' ? MUSTANG.map((x) => (x.id === 'tank' ? { ...x, needs: ['hoses'] } : x)).concat(extra) : MUSTANG.map((x) => (x.id === 'start' ? { ...x, needs: [...x.needs, 'wiring'] } : x)).concat(extra)
    const after = layout(tasks, { ...O, prev: before.centres })
    sound(after, tasks)
    const was = [...order(before).values()], now = [...order(after).values()].map((r) => r.filter((id) => id !== extra.id))
    for (const row of was) {
      // every pair that shared a row before and still shares one keeps its left-to-right order
      for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length; j++) {
        const r = now.find((x) => x.includes(row[i]) && x.includes(row[j]))
        if (r) assert.ok(r.indexOf(row[i]) < r.indexOf(row[j]), `${row[i]} stays left of ${row[j]} when ${extra.id} is added`)
      }
    }
  }
})

test('an old plan of 40 tasks folds into rows instead of one endless line', () => {
  // an older plan: seven parts, most steps feeding the goal directly, a few in sequence
  const tasks: LNode[] = []
  for (let i = 0; i < 40; i++) tasks.push(t(`s${i}`, ...(i % 7 === 3 ? [`s${i - 1}`] : i % 11 === 5 ? [`s${i - 2}`, `s${i - 4}`] : [])))
  const start = performance.now()
  const l = layout(tasks, O)
  assert.ok(performance.now() - start < 400, 'quick enough to redo on every change')
  sound(l, tasks)
  const perRow = new Map<number, number>()
  for (const n of l.nodes) perRow.set(n.y, (perRow.get(n.y) ?? 0) + 1)
  assert.ok(Math.max(...perRow.values()) <= O.wrap, 'no row holds more than it may')
  assert.ok(l.width <= O.wrap * (O.w + O.gapX) + 700, `width ${l.width}`)
  assert.ok(l.rows >= 5)
})

test('a goal with no tasks, and one with a single task', () => {
  const none = layout([], O)
  assert.equal(none.nodes.length, 0); assert.equal(none.width, O.goalW); assert.equal(none.height, O.goalH)
  const one = layout([t('a')], O)
  sound(one, [t('a')])
  assert.equal(one.links.length, 1)
  assert.equal(one.byId.a.x + O.w / 2, one.goal.x + O.goalW / 2, 'a single task stands straight under the goal')
})

test('needs that cannot be drawn are left out: a missing task, itself, a loop', () => {
  const tasks = [t('a', 'b', 'ghost', 'a'), t('b', 'c'), t('c', 'a')]
  const needs = soundNeeds(tasks)
  assert.deepEqual(needs.get('a'), ['b']); assert.deepEqual(needs.get('b'), ['c']); assert.deepEqual(needs.get('c'), [])
  sound(layout(tasks, O), tasks)
})

test('a new need that would close a loop is known before it is asked for', () => {
  assert.equal(wouldLoop(MUSTANG, 'spark', 'drive'), true)
  assert.equal(wouldLoop(MUSTANG, 'spark', 'spark'), true)
  assert.equal(wouldLoop(MUSTANG, 'drive', 'battery'), false)
  assert.equal(wouldLoop(MUSTANG, 'brakes', 'battery'), false)
})

test('what a task hangs on and what it opens', () => {
  const r = reach(MUSTANG, 'decide')
  assert.deepEqual([...r.below].sort(), ['compression', 'fuel', 'spark'])
  assert.deepEqual([...r.above].sort(), ['carb', 'drive', 'ignition', 'start'])
})

test('a thread that passes several rows shares its way with others bound for the same task', () => {
  // battery and brakes both wait far below what they feed
  const l = layout(MUSTANG, O)
  const battery = l.links.find((k) => k.from === 'battery' && k.to === 'start')!
  assert.ok(battery.pts.length >= 2)
  const wide = layout([t('a'), t('b'), t('c'), t('d'), t('e'), t('f'), t('g'), t('h')], { ...O, wrap: 3 })
  const lower = wide.links.filter((k) => k.pts.length > 2)
  assert.ok(lower.length >= 3, 'tasks in the lower rows reach the goal through the rows above')
  const mids = new Set(lower.map((k) => `${k.pts.at(-2)![0]},${k.pts.at(-2)![1]}`))
  assert.equal(mids.size, 1, 'and they join into one limb before the goal')
})

test('a narrow place: the tree is pulled in to the width asked, without overlaps', () => {
  const tasks = [['a', []], ['b', []], ['c', ['a']], ['d', ['a', 'b']], ['e', ['c']], ['f', ['d']], ['g', []], ['h', ['e', 'f', 'g']]].map(([id, needs]) => ({ id, needs })) as { id: string; needs: string[] }[]
  const o = { w: 158, h: 50, gapX: 14, gapY: 30, goalW: 250, goalH: 56, wrap: 2 }
  const wide = layout(tasks, o), tight = layout(tasks, { ...o, fit: 357 })
  assert.ok(tight.width <= Math.max(357, 2 * 158 + 14 + 60), `width ${tight.width} (was ${wide.width})`)
  for (const a of tight.nodes) for (const b of tight.nodes) if (a.id < b.id && a.row === b.row) assert.ok(Math.abs(a.x - b.x) >= o.w, `${a.id} and ${b.id} overlap`)
})
