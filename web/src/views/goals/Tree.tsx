// The tree: a goal at the top, tasks joining upward until the last one completes it.
//   reading   a task's seal says what it is (done, yours now, Miracle's, to try, waiting, a guess, stuck); threads
//             from finished work are lit, so the eye follows what is open straight up to the goal
//   hanging   point at a task and everything it hangs on, and everything it opens, stays lit while the rest steps back
//   finishing when a task becomes done its seal is struck, the light runs up its threads, and what it opens wakes
//   editing   on the tree itself: the knot on top of a task is dragged onto another to join them (or onto one it is
//             already joined to, to cut), + below and + beside add a task, a thread offers + between and cut
// It lays itself out (goals/layout.ts), fits the space it has, and can be moved and zoomed when it is large.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as RKey, type PointerEvent as RPointer, type ReactNode } from 'react'
import type { GoalStage, GoalTask } from '../../api'
import { GOAL, layout, reach, wouldLoop, type Layout } from '../../goals/layout'
import { KEY, KIND, MARK_ICON, markOf, spoken, stateLine, type Change, type Mark } from '../../goals/logic'
import { tick } from '../../phone'
import { Icon, toll } from '../../sigils'

export interface TreeEdit {
  add(b: { title: string; needs?: string[]; feeds?: string[] }): void
  rename(id: string, title: string): void
  /** `upper` needs `lower`, or stops needing it. The goal as `upper` means: nothing else needs it. */
  link(lower: string, upper: string, on: boolean): void
  remove(id: string): void
}
interface Props {
  title: string
  stage: GoalStage
  tasks: GoalTask[]
  picked?: string | null
  onPick?: (id: string | null) => void
  edit?: TreeEdit | null
  onTitle?: (title: string) => void
  /** a changed tree shown with the old one */
  marks?: Record<string, Change>
  /** fills the height it is given instead of taking what it needs */
  fill?: boolean
  /** bumps when the tree is approved: everything that can begin wakes, row by row */
  wave?: number
  /** bumps when the tree has just been drawn: it grows from its first tasks up to the goal */
  grow?: number
  children?: ReactNode
}
type Adding = { at: 'below' | 'beside' | 'between' | 'first'; id?: string; lower?: string; upper?: string; x: number; y: number }

const BIG = 16
export function Tree({ title, stage, tasks, picked, onPick, edit, onTitle, marks, fill, wave, grow, children }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0, room: 0 })
  useLayoutEffect(() => {
    const el = box.current!
    const read = () => { const r = el.getBoundingClientRect(); setSize((s) => { const room = Math.max(260, window.innerHeight - r.top - 58 - (matchMedia('(max-width: 860px)').matches ? 70 : 0)); return s.w === Math.round(r.width) && s.h === Math.round(r.height) && s.room === Math.round(room) ? s : { w: Math.round(r.width), h: Math.round(r.height), room: Math.round(room) } }) }
    read()
    const ro = new ResizeObserver(read); ro.observe(el)
    window.addEventListener('resize', read)
    return () => { ro.disconnect(); window.removeEventListener('resize', read) }
  }, [])

  // ── where everything stands ───────────────────────────────────────────────
  const big = tasks.length > BIG, narrow = size.w > 0 && size.w < 560
  const dims = useMemo(() => (narrow ? { w: 166, h: 52, gapX: 8, gapY: 26, goalW: 250, goalH: 56 } : big ? { w: 158, h: 50, gapX: 14, gapY: 30, goalW: 250, goalH: 56 } : { w: 214, h: 64, gapX: 18, gapY: 28, goalW: 344, goalH: 66 }), [big, narrow])
  const shape = useMemo(() => tasks.map((t) => ({ id: t.id, needs: t.needs })), [tasks])
  const shapeKey = useMemo(() => JSON.stringify(shape), [shape])
  const last = useRef<{ key: string; wrap?: number; centres?: Record<string, number>; lay?: Layout }>({ key: '' })
  // how many abreast: whichever folding shows the tree largest in the room there is. It only changes its mind for a clear gain, so the tree does not reshuffle while it is worked on
  // a small tree is drawn large: it owns the room it has
  const PAD = 18, CAP = big ? 1 : narrow ? 1.12 : tasks.length <= 4 ? 1.5 : tasks.length <= 9 ? 1.35 : 1.2, FLOOR = 0.8
  const roomH = fill ? size.h : size.room
  const lay = useMemo(() => {
    const W = (size.w || 900) - PAD * 2, H = Math.max(200, (roomH || 500) - PAD * 2)
    const score = (l: Layout) => Math.min(CAP, W / l.width, Math.max(H / l.height, (fill || big) && !narrow ? 0 : FLOOR))
    const make = (wrap: number) => layout(shape, { ...dims, wrap, fit: narrow ? W : undefined, prev: last.current.key === `${wrap}|${dims.w}` ? last.current.centres : undefined })
    const most = Math.max(2, Math.min(big ? 8 : 6, Math.floor((W * (big ? 1.7 : 1.3) + dims.gapX) / (dims.w + dims.gapX))))
    let wrap = most, l = make(most), best = score(l)
    for (let w = most - 1; w >= (narrow ? 2 : 3) && best < CAP - 0.01; w--) { const c = make(w), k = score(c); if (k > best + 0.1) { wrap = w; l = c; best = k } }
    const held = last.current.wrap
    if (held && held !== wrap && last.current.key.endsWith(`|${dims.w}`)) { const c = make(held); if (score(c) > best - 0.08) { wrap = held; l = c } }
    last.current = { key: `${wrap}|${dims.w}`, wrap, centres: l.centres, lay: l }
    return l
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shapeKey, dims, size.w, roomH, big, narrow, fill])
  const by = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])

  // ── the view onto it: fitted, unless it has been moved ────────────────────
  // on a phone it is never shrunk to fit the height: it stays readable and is moved with a finger
  const fitK = useCallback((w: number, h: number) => Math.max(fill && narrow ? FLOOR : 0, Math.min(CAP, (w - PAD * 2) / lay.width, (h - PAD * 2) / lay.height)), [lay.width, lay.height, CAP, fill, narrow])
  // a normal goal takes the height it needs; only when that is more than the window has does it shrink, and never to unreadable
  const natural = useMemo(() => {
    if (!size.w) return 320
    const k = Math.min(CAP, (size.w - PAD * 2) / lay.width)
    const want = lay.height * k + PAD * 2
    if (big) return Math.max(300, size.room)
    // the tree owns the room there is; a tall one takes more, and the page scrolls, before it shrinks to unreadable
    return Math.max(size.room, want <= size.room ? 0 : lay.height * Math.min(k, FLOOR) + PAD * 2)
  }, [size.w, size.room, lay.width, lay.height, big, CAP])
  const height = fill ? undefined : Math.round(natural)
  const [view, setView] = useState<{ k: number; x: number; y: number } | null>(null) // null: fitted
  const vh = fill ? size.h : natural
  const fitted = useMemo(() => { const k = Math.max(0.2, fitK(size.w || 900, vh || 400)); return { k, x: ((size.w || 900) - lay.width * k) / 2 + (fill && narrow && lay.width * k > (size.w || 900) ? (lay.width / 2 - lay.centres[GOAL]) * k : 0), y: fill && narrow ? PAD * 0.7 : Math.max(PAD * 0.6, ((vh || 400) - lay.height * k) * 0.44) } }, [fitK, size.w, vh, lay.width, lay.height, lay.centres, fill, narrow])
  const v = view ?? fitted
  const small = fitted.k < 0.62
  const zoom = (to: number, cx = (size.w || 0) / 2, cy = (vh || 0) / 2) => setView(() => { const k = Math.max(0.25, Math.min(1.6, to)); const wx = (cx - v.x) / v.k, wy = (cy - v.y) / v.k; return { k, x: cx - wx * k, y: cy - wy * k } })
  useEffect(() => {
    const el = box.current!
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const r = el.getBoundingClientRect(); zoom(v.k * Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })
  // a task picked from outside is brought into sight
  useEffect(() => {
    const n = picked ? lay.byId[picked] : undefined
    if (!n || !size.w) return
    const x = (n.x + n.w / 2) * v.k + v.x, y = (n.y + n.h / 2) * v.k + v.y
    if (x < 30 || x > size.w - 30 || y < 20 || y > (vh || 0) - 20) setView({ k: v.k, x: size.w / 2 - (n.x + n.w / 2) * v.k, y: (vh || 0) / 2 - (n.y + n.h / 2) * v.k })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked])

  // ── pointing: moving the picture, pinching, and pulling a thread ──────────
  const [hover, setHover] = useState<string | null>(null)
  const [pull, setPull] = useState<{ from: string; x: number; y: number; over: string | null; ok: boolean; cut: boolean } | null>(null)
  const [linkSel, setLinkSel] = useState<string | null>(null)
  const [adding, setAdding] = useState<Adding | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pan = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean; hit?: string | null; pinch?: { d: number; k: number } } | null>(null)
  const world = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k } }
  const under = (p: { x: number; y: number }): string | null => {
    if (p.x >= lay.goal.x && p.x <= lay.goal.x + lay.goal.w && p.y >= lay.goal.y - 8 && p.y <= lay.goal.y + lay.goal.h + 8) return GOAL
    for (const n of lay.nodes) if (p.x >= n.x - 6 && p.x <= n.x + n.w + 6 && p.y >= n.y - 6 && p.y <= n.y + n.h + 6) return n.id
    return null
  }
  const down = (e: RPointer) => {
    if ((e.target as HTMLElement).closest('.gt-node, .gt-goal, .gt-tools, .gt-mid, .gt-add, button, input')) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const pts = [...pointers.current.values()]
    pan.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false, hit: (e.target as Element).closest?.('.gt-hit')?.getAttribute('data-link'), pinch: pts.length === 2 ? { d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), k: v.k } : undefined }
  }
  const move = (e: RPointer) => {
    if (pull) {
      const p = world(e), over = under(p)
      const cut = !!over && over !== pull.from && (over === GOAL ? false : by.get(over)!.needs.includes(pull.from))
      const ok = !!over && over !== pull.from && (over === GOAL ? (by.get(pull.from)?.feeds.length ?? 0) > 0 : cut || !wouldLoop(shape, over, pull.from))
      setPull({ ...pull, x: p.x, y: p.y, over, ok, cut })
      return
    }
    if (!pan.current || !pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const pts = [...pointers.current.values()]
    if (pts.length === 2 && pan.current.pinch) { const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y); const r = box.current!.getBoundingClientRect(); zoom(pan.current.pinch.k * (d / pan.current.pinch.d), (pts[0].x + pts[1].x) / 2 - r.left, (pts[0].y + pts[1].y) / 2 - r.top); pan.current.moved = true; return }
    const dx = e.clientX - pan.current.x, dy = e.clientY - pan.current.y
    if (!pan.current.moved && Math.hypot(dx, dy) < 5) return
    pan.current.moved = true
    setView({ k: v.k, x: pan.current.vx + dx, y: pan.current.vy + dy })
  }
  const up = (e: RPointer) => {
    if (pull) {
      if (pull.over && pull.ok && edit) { edit.link(pull.from, pull.over, pull.over === GOAL ? false : !pull.cut); tick(10) }
      setPull(null); return
    }
    pointers.current.delete(e.pointerId)
    if (pan.current && !pan.current.moved && !pointers.current.size) { if (pan.current.hit) { setLinkSel(pan.current.hit); setAdding(null) } else { onPick?.(null); setLinkSel(null); setAdding(null) } }
    if (!pointers.current.size) pan.current = null
  }
  const startPull = (e: RPointer, id: string) => { e.preventDefault(); e.stopPropagation(); box.current!.setPointerCapture(e.pointerId); const p = world(e); setPull({ from: id, x: p.x, y: p.y, over: null, ok: false, cut: false }); setLinkSel(null); setAdding(null) }

  // ── what is lit ───────────────────────────────────────────────────────────
  const focus = pull?.from ?? hover ?? picked ?? null
  const lit = useMemo(() => { if (!focus || !by.has(focus)) return null; const r = reach(shape, focus); return { below: r.below, above: r.above, all: new Set([focus, ...r.below, ...r.above]) } }, [focus, shape, by])
  const [keyMark, setKeyMark] = useState<Mark | null>(null)

  // ── the felt moment: a task finished, and what it opened ──────────────────
  const [flash, setFlash] = useState<{ done: Set<string>; woke: Set<string> } | null>(null)
  const before = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const was = before.current
    const done = new Set<string>(), woke = new Set<string>()
    if (was.size) for (const t of tasks) { const w = was.get(t.id); if (w && w !== 'done' && t.state === 'done') done.add(t.id) }
    for (const id of done) for (const f of by.get(id)!.feeds) { const t = by.get(f)!; if (t.state === 'ready' || t.state === 'working') woke.add(f) }
    before.current = new Map(tasks.map((t) => [t.id, t.state]))
    if (!done.size || marks) return
    setFlash({ done, woke }); toll(294); tick(14)
    const t = setTimeout(() => setFlash(null), 1100)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks])
  // the goal reached: the last task was finished while you watched
  const [reached, setReached] = useState(false)
  const wasAll = useRef<boolean | null>(null)
  const allNow = tasks.length > 0 && tasks.every((t) => t.state === 'done')
  useEffect(() => {
    const was = wasAll.current; wasAll.current = allNow
    if (was !== false || !allNow || marks) return
    setReached(true); setTimeout(() => toll(392), 380); setTimeout(() => toll(587), 620); tick(30)
    const t = setTimeout(() => setReached(false), 2600)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allNow])
  // drawn for the first time: it grows from its first tasks up to the goal
  const [growing, setGrowing] = useState(false)
  useEffect(() => { if (!grow) return; setGrowing(true); const t = setTimeout(() => setGrowing(false), 500 + lay.rows * 110 + 700); return () => clearTimeout(t) }, [grow]) // eslint-disable-line react-hooks/exhaustive-deps
  const [waving, setWaving] = useState(false)
  useEffect(() => { if (!wave) return; setWaving(true); const t = setTimeout(() => setWaving(false), 1200); return () => clearTimeout(t) }, [wave])

  // ── keys ──────────────────────────────────────────────────────────────────
  const nodeEl = (id: string) => box.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)
  const go = (id: string | undefined) => { if (id) nodeEl(id)?.focus() }
  const nearest = (ids: string[], from: string) => { const x = lay.centres[from]; return [...ids].sort((a, b) => Math.abs(lay.centres[a] - x) - Math.abs(lay.centres[b] - x))[0] }
  const keys = (e: RKey, t: GoalTask) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const n = lay.byId[t.id]
    const row = lay.nodes.filter((x) => x.row === n.row).sort((a, b) => a.x - b.x), i = row.findIndex((x) => x.id === t.id)
    if (e.key === 'ArrowUp') { e.preventDefault(); if (t.feeds.length) go(nearest(t.feeds, t.id)); else box.current?.querySelector<HTMLElement>('.gt-goal')?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); go(nearest(t.needs, t.id)) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(row[i - 1]?.id) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(row[i + 1]?.id) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick?.(t.id) }
    else if (edit && (e.key === 'F2' || e.key === 'e')) { e.preventDefault(); setRenaming(t.id) }
    else if (edit && (e.key === 'Delete' || e.key === 'Backspace') && t.state !== 'done') { e.preventDefault(); edit.remove(t.id); go(t.feeds[0] ?? t.needs[0]) }
    else if (edit && e.key === 'a') { e.preventDefault(); setAdding({ at: 'below', id: t.id, x: n.x + n.w / 2, y: n.y + n.h + 8 }) }
    else if (edit && e.key === 's') { e.preventDefault(); setAdding({ at: 'beside', id: t.id, x: n.x + n.w + 8, y: n.y + n.h / 2 }) }
  }

  const doneAll = tasks.length > 0 && tasks.every((t) => t.state === 'done')
  const doneN = tasks.filter((t) => t.state === 'done').length
  const linkKey = (from: string, to: string) => from + '>' + to
  const linkClass = (from: string, to: string) => {
    const a = by.get(from)!, b = to === GOAL ? undefined : by.get(to)
    const m = marks && (marks[from] === 'removed' || (b && marks[to] === 'removed')) ? 'x-removed' : marks && (marks[from] === 'added' || (b && marks[to] === 'added')) ? 'x-added' : ''
    const st = a.state === 'done' ? 'done' : a.state === 'working' ? 'live' : a.state === 'try' ? 'try' : a.guess || b?.guess ? 'guess' : 'wait'
    const hot = lit ? (lit.all.has(from) && (to === GOAL ? lit.above.has(from) || from === focus : lit.all.has(to)) && (lit.below.has(from) || from === focus || lit.above.has(from)) ? 'hot' : 'dim') : keyMark ? 'dim' : ''
    return `gt-link l-${st} ${m} ${hot} ${linkSel === linkKey(from, to) ? 'sel' : ''}`
  }
  const mid = (l: Layout['links'][number]) => { const [a, b] = [l.pts[0], l.pts[1]]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 } }
  const sel = linkSel ? lay.links.find((l) => linkKey(l.from, l.to) === linkSel) : undefined
  const submitAdd = (text: string) => {
    const title = text.trim(), a = adding
    setAdding(null)
    if (!title || !a || !edit) return
    if (a.at === 'first') edit.add({ title })
    else if (a.at === 'below') edit.add({ title, feeds: [a.id!] })
    else if (a.at === 'beside') edit.add({ title, feeds: by.get(a.id!)?.feeds ?? [] })
    else edit.add({ title, needs: [a.lower!], feeds: a.upper === GOAL ? [] : [a.upper!] })
  }
  const moved = !!view
  return (
    <div className={`gt ${big ? "big" : ""} ${big || narrow ? "tight" : ""} ${edit ? 'can-edit' : ''} ${pull ? 'pulling' : ''} ${lit || keyMark ? 'focused' : ''} ${waving ? 'waving' : ''} ${growing ? 'growing' : ''} ${reached ? 'reached' : ''} ${marks ? "gt-marked" : ""}`}>
      <div ref={box} className="gt-box" style={{ height: fill ? '100%' : height, ['--gx' as string]: `${v.x.toFixed(1)}px`, ['--gy' as string]: `${v.y.toFixed(1)}px`, ['--gk' as string]: v.k.toFixed(3), ['--rows' as string]: lay.rows } as CSSProperties} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        role="group" aria-label={`The tree of “${title}”: ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}, ${doneN} done. Arrow keys move between tasks, Enter opens one.`}>
        <div className="gt-world" style={{ visibility: size.w ? undefined : "hidden", transform: `translate(${v.x.toFixed(1)}px, ${v.y.toFixed(1)}px) scale(${v.k.toFixed(4)})`, width: lay.width, height: lay.height }}>
          <svg className="gt-threads" width={lay.width} height={lay.height} viewBox={`0 0 ${lay.width} ${lay.height}`} aria-hidden>
            {lay.links.map((l) => <path key={linkKey(l.from, l.to)} className={linkClass(l.from, l.to)} d={l.d} style={{ ['--row' as string]: lay.byId[l.from].row } as CSSProperties} />)}
            {growing && lay.links.map((l) => <path key={'g' + linkKey(l.from, l.to)} className="gt-grow" d={l.d} pathLength={1} style={{ ['--row' as string]: lay.byId[l.from].row } as CSSProperties} />)}
            {reached && lay.links.map((l) => <path key={'r' + linkKey(l.from, l.to)} className="gt-light gt-rise" d={l.d} pathLength={1} style={{ ['--row' as string]: lay.byId[l.from].row } as CSSProperties} />)}
            {lay.links.filter((l) => by.get(l.from)!.state === 'done').map((l) => <path key={'s' + linkKey(l.from, l.to)} className={`gt-stitch ${lit && !(lit.all.has(l.from)) ? 'dim' : ''}`} d={l.d} />)}
            {flash && lay.links.filter((l) => flash.done.has(l.from)).map((l) => <path key={'f' + linkKey(l.from, l.to)} className="gt-light" d={l.d} pathLength={1} />)}
            {edit && lay.links.map((l) => <path key={'h' + linkKey(l.from, l.to)} className="gt-hit" d={l.d} data-link={linkKey(l.from, l.to)}><title>This thread: press to add a task between, or to cut it</title></path>)}
            {pull && lay.byId[pull.from] && <path className={`gt-pull ${pull.over ? (pull.ok ? (pull.cut ? 'cut' : 'ok') : 'no') : ''}`} d={`M${lay.byId[pull.from].x + lay.byId[pull.from].w / 2},${lay.byId[pull.from].y}L${pull.x},${pull.y}`} />}
          </svg>

          {reached && <span className="gt-glory" aria-hidden style={{ left: lay.goal.x + lay.goal.w / 2, top: lay.goal.y + lay.goal.h / 2 }}><i /><i /><i /></span>}
          <div className={`gt-goal ${doneAll && stage !== 'drawn' ? 'done' : ''} s-${stage} ${pull?.over === GOAL ? (pull.ok ? 'drop-ok' : 'drop-no') : ''}`} style={{ left: lay.goal.x, top: lay.goal.y, width: lay.goal.w, height: lay.goal.h }} tabIndex={0}
            aria-label={`The goal: ${title}. ${doneN} of ${tasks.length} tasks done.`} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); go(lay.links.find((l) => l.to === GOAL)?.from) } }}>
            <Ring done={doneN} total={tasks.length} all={doneAll} />
            <span className="gt-goal-text">
              {onTitle ? <GoalTitle value={title} onSave={onTitle} /> : <b data-own>{title}</b>}
              <small>{tasks.length ? `${doneN} of ${tasks.length} done` : 'No tasks yet'}</small>
            </span>
          </div>

          {lay.nodes.map((n) => {
            const t = by.get(n.id)!
            const m = markOf(t), mk = marks?.[t.id]
            const dim = lit ? !lit.all.has(t.id) : keyMark ? m !== keyMark : false
            const rel = lit && t.id !== focus ? (lit.below.has(t.id) ? 'is-below' : lit.above.has(t.id) ? 'is-above' : '') : ''
            const stepsDone = t.steps.filter((s) => s.state === 'done').length
            const cls = `gt-node m-${m} k-${t.kind} ${t.guess ? 'guess' : ''} ${picked === t.id ? 'sel' : ''} ${dim ? 'dim' : ''} ${rel} ${mk ? 'x-' + mk : ''} ${flash?.done.has(t.id) ? 'gt-struck' : ''} ${flash?.woke.has(t.id) ? 'gt-woke' : ''} ${pull?.over === t.id ? (pull.ok ? (pull.cut ? 'drop-cut' : 'drop-ok') : 'drop-no') : ''} ${pull?.from === t.id ? 'pull-from' : ''}`
            return (
              <div key={t.id} className={cls} data-task={t.id} style={{ left: n.x, top: n.y, width: n.w, height: n.h, ['--row' as string]: n.row } as CSSProperties}
                role="button" tabIndex={0} aria-pressed={picked === t.id} aria-label={spoken(t, by) + (mk ? ` In the new tree this is ${mk === 'removed' ? 'taken out' : mk}.` : '')}
                onClick={(e) => { if ((e.target as HTMLElement).closest('.gt-tools, input')) return; onPick?.(t.id); setLinkSel(null) }}
                onDoubleClick={() => { if (edit) setRenaming(t.id) }}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(t.id) }} onPointerLeave={() => setHover((h) => (h === t.id ? null : h))}
                onFocus={() => setHover(t.id)} onBlur={() => setHover((h) => (h === t.id ? null : h))} onKeyDown={(e) => keys(e, t)}>
                <span className="gt-seal" aria-hidden><Icon name={MARK_ICON[m]} size={big || narrow ? 13 : 15} className={m === 'working' ? 'spin' : ''} /></span>
                <span className="gt-text">
                  {renaming === t.id && edit
                    ? <input autoFocus className="gt-rename" defaultValue={t.title} aria-label="Reword this task" onClick={(e) => e.stopPropagation()} onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { const val = e.currentTarget.value.trim(); setRenaming(null); if (val && val !== t.title) edit.rename(t.id, val); nodeEl(t.id)?.focus() } else if (e.key === 'Escape') { setRenaming(null); nodeEl(t.id)?.focus() } }}
                        onBlur={(e) => { const val = e.currentTarget.value.trim(); setRenaming(null); if (val && val !== t.title) edit.rename(t.id, val) }} />
                    : <b data-own>{t.title}</b>}
                  <small><span data-own>{mk === 'added' ? 'New' : mk === 'removed' ? 'Taken out' : mk === 'changed' ? 'Changed' : stateLine(t, by)}</span></small>
                </span>
                <span className="gt-kind" title={`${KIND[t.kind].label}: ${KIND[t.kind].what}`} aria-hidden><Icon name={KIND[t.kind].icon} size={12} /></span>
                {t.steps.length > 0 && t.steps.length <= 12 && m !== 'done' && <span className="gt-rungs" aria-hidden>{t.steps.map((s) => <i key={s.id} className={s.state} />)}</span>}
                {t.steps.length > 12 && m !== 'done' && <span className="gt-rungs bar" aria-hidden><i className="done" style={{ flex: stepsDone }} /><i style={{ flex: t.steps.length - stepsDone }} /></span>}
                {edit && !marks && (
                  <span className="gt-tools">
                    <button type="button" className="gt-port" tabIndex={-1} aria-label={`Join “${t.title}” to another task: drag this onto it`} title="Drag onto another task: this one must be done first. Drag onto one it is already joined to, to cut." onPointerDown={(e) => startPull(e, t.id)} onClick={(e) => e.stopPropagation()} />
                    <button type="button" className="gt-plus below" tabIndex={-1} aria-label={`Add a task that “${t.title}” needs first`} title="Add a task below: something this needs first (a)" onClick={(e) => { e.stopPropagation(); setLinkSel(null); setAdding({ at: 'below', id: t.id, x: n.x + n.w / 2, y: n.y + n.h + 8 }) }}><Icon name="plus" size={11} /></button>
                    <button type="button" className="gt-plus beside" tabIndex={-1} aria-label={`Add a task beside “${t.title}”`} title="Add a task beside: it opens the same thing (s)" onClick={(e) => { e.stopPropagation(); setLinkSel(null); setAdding({ at: 'beside', id: t.id, x: n.x + n.w + 8, y: n.y + n.h / 2 }) }}><Icon name="plus" size={11} /></button>
                  </span>
                )}
              </div>
            )
          })}

          {edit && sel && !adding && (() => { const p = mid(sel); return (
            <span className="gt-mid" style={{ left: p.x, top: p.y }}>
              <button type="button" title="Add a task between these two" aria-label="Add a task between these two" onClick={() => setAdding({ at: 'between', lower: sel.from, upper: sel.to, x: p.x, y: p.y })}><Icon name="plus" size={12} /> between</button>
              {sel.to !== GOAL && <button type="button" title="Cut this thread: the upper task no longer waits for the lower one" aria-label="Cut this thread" onClick={() => { edit.link(sel.from, sel.to, false); setLinkSel(null) }}><Icon name="x" size={12} /> cut</button>}
            </span>
          ) })()}
          {edit && adding && (
            <form className={`gt-add at-${adding.at}`} style={{ left: adding.x, top: adding.y }} onSubmit={(e) => { e.preventDefault(); submitAdd((e.currentTarget.elements.namedItem('t') as HTMLInputElement).value) }}>
              <input name="t" autoFocus autoComplete="off" placeholder={adding.at === 'below' ? 'What has to be done first?' : adding.at === 'between' ? 'What goes between?' : 'What has to be done?'} aria-label="Name the new task" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setAdding(null) }} onBlur={(e) => { if (!e.currentTarget.value.trim()) setAdding(null) }} />
              <button className="primary" aria-label="Add it"><Icon name="check" size={13} /></button>
            </form>
          )}
          {edit && !tasks.length && !adding && <button type="button" className="gt-first" style={{ left: lay.goal.x + lay.goal.w / 2, top: lay.goal.h + 26 }} onClick={() => setAdding({ at: 'first', x: lay.goal.x + lay.goal.w / 2, y: lay.goal.h + 30 })}><Icon name="plus" size={14} /> Add the first task</button>}
        </div>

        {(big || moved || small) && (
          <div className="gt-zoom" role="toolbar" aria-label="Move around the tree">
            <button type="button" onClick={() => zoom(v.k * 1.25)} aria-label="Closer" title="Closer"><Icon name="plus" size={14} /></button>
            <button type="button" onClick={() => zoom(v.k / 1.25)} aria-label="Further away" title="Further away"><Icon name="minus" size={14} /></button>
            <button type="button" onClick={() => setView(null)} aria-label="Fit the whole tree" title="Fit the whole tree" disabled={!moved}><Icon name="fit" size={14} /></button>
          </div>
        )}
        {pull && <p className="gt-hint live-hint" role="status">{!pull.over ? 'Drop it on the task that needs this one first.' : pull.over === GOAL ? (pull.ok ? 'Let go: nothing else waits for it, it leads straight to the goal.' : 'It already leads straight to the goal.') : pull.cut ? 'Let go to cut: it no longer waits for this one.' : pull.ok ? `Let go: “${by.get(pull.over)!.title}” waits for this one.` : 'That would make a loop: each would wait for the other.'}</p>}
        {children}
      </div>
      <div className="gt-foot">
        <ul className="gt-key" aria-label="How to read the tree">
          {KEY.filter(([m]) => tasks.some((t) => markOf(t) === m)).map(([m, word, what]) => (
            <li key={m} className={`m-${m} ${keyMark === m ? 'on' : ''}`} title={what} onPointerEnter={() => setKeyMark(m)} onPointerLeave={() => setKeyMark(null)}>
              <span className="gt-seal" aria-hidden><Icon name={MARK_ICON[m]} size={10} /></span><span data-own>{word}</span> <b>{tasks.filter((t) => markOf(t) === m).length}</b>
            </li>
          ))}
        </ul>
        {(big || small) && <small className="gt-how">Drag to move. Pinch, or hold Ctrl and scroll, to zoom.</small>}
        {edit && !big && !small && !marks && <small className="gt-how">Double-click a name to reword it. Drag the knot on a task onto another to join them.</small>}
      </div>
    </div>
  )
}

/** How far the goal is, as a ring that closes. */
function Ring({ done, total, all }: { done: number; total: number; all: boolean }) {
  const c = 2 * Math.PI * 15, f = total ? done / total : 0
  return (
    <svg className="gt-ring" viewBox="-20 -20 40 40" width="44" height="44" aria-hidden>
      <circle r="15" className="track" />
      <circle r="15" className="fill" strokeDasharray={`${(c * f).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90)" />
      {all ? <path className="tick" d="M-6,0.5L-1.5,5L7,-5" /> : <path className="peak" d="M0,-7V7M-5,-2.5H5M-3.2,4H3.2" />}
    </svg>
  )
}

function GoalTitle({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) return <b data-own role="button" tabIndex={0} title="Reword the goal" onDoubleClick={() => setDraft(value)} onKeyDown={(e) => { if (e.key === 'F2' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setDraft(value) } }}>{value}</b>
  const keep = () => { const v = draft.trim(); setDraft(null); if (v && v !== value) onSave(v) }
  return <input autoFocus className="gt-rename" value={draft} aria-label="Reword the goal" onChange={(e) => setDraft(e.target.value)} onBlur={keep} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') keep(); else if (e.key === 'Escape') setDraft(null) }} />
}

// ── a goal's tree, small: for a card, a list, the home page ──────────────────
const DOT = { w: 9, h: 9, gapX: 6, gapY: 8, goalW: 13, goalH: 9, wrap: 9, limb: 4 }
export function Sprig({ shape, stage, width = 96, height = 60 }: { shape: { id: string; needs: string[]; state: GoalTask['state']; who?: GoalTask['who'] }[]; stage: GoalStage; width?: number; height?: number }) {
  const lay = useMemo(() => layout(shape.map((s) => ({ id: s.id, needs: s.needs })), DOT), [shape])
  // a ready task is yours (a full knot) or Miracle's (an open one)
  const state = useMemo(() => new Map(shape.map((s) => [s.id, s.state === 'ready' && s.who === 'miracle' ? 'ready mir' : s.state])), [shape])
  const all = shape.length > 0 && shape.every((s) => s.state === 'done')
  // never blown up: a goal with two tasks is two small knots, not two large ones
  const pad = 3, vw = Math.max(lay.width + pad * 2, width * 0.72), vh = Math.max(lay.height + pad * 2, height * 0.72)
  return (
    <svg className={`gt-sprig s-${stage} ${all ? 'all' : ''}`} width={width} height={height} viewBox={`${(lay.width - vw) / 2} ${(lay.height - vh) / 2} ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet" aria-hidden>
      {lay.links.map((l) => <path key={l.from + l.to} className={`sl l-${state.get(l.from) === 'done' ? 'done' : state.get(l.from) === 'guess' ? 'guess' : 'wait'}`} d={l.d} />)}
      <path className="sg" d={`M${lay.goal.x + lay.goal.w / 2},${lay.goal.y - 1}l${lay.goal.w / 2},${lay.goal.h / 2 + 0.5}l${-lay.goal.w / 2},${lay.goal.h / 2 + 0.5}l${-lay.goal.w / 2},${-lay.goal.h / 2 - 0.5}Z`} />
      {lay.nodes.map((n) => <circle key={n.id} className={`sd d-${state.get(n.id)}`.replace(' mir', ' d-mir')} cx={n.x + n.w / 2} cy={n.y + n.h / 2} r={n.w / 2 - 0.6} />)}
      {!shape.length && <path className="sl l-guess" d={`M${lay.goal.x + lay.goal.w / 2},${lay.goal.h + 1}v9`} />}
    </svg>
  )
}
