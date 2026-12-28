// The note as a page you write on directly. Every line is shown as what it is (a title, a paragraph, a checklist
// item with a box you can tap) and every line is also a place to type: tap anywhere and the cursor lands there.
// Underneath it is still the note's Markdown, read and written by blocks.ts, so nothing else in Miracle changes.
//
// Each line is its own small text field. That is what makes it dependable on a phone: the keyboard, autocorrect
// and the cursor are the browser's own, and Enter and Backspace are read from what happened to the text rather
// than from key events a phone keyboard does not always send.
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { Md } from '../../md'
import { Icon } from '../../sigils'
import { tick } from '../../phone'
import { after, check, indentOf, isDone, isList, levelOf, newId, read, readLine, shift, turn, write, type Block, type BlockKind, type Doc } from './blockDoc'

export interface BlocksHandle {
  /** Make the line the cursor is on a checklist item, a bullet, a heading… or plain again. */
  turn: (kind: BlockKind) => void
  shift: (by: 1 | -1) => void
  /** Put a line of Markdown (a picture, a recording) under the line the cursor is on. */
  insert: (line: string) => void
  blur: () => void
  focusEnd: () => void
}

const TITLE = 'title'
const RICH = /[*_`~[\]<]|#[\w-]|https?:\/\/|\\/
/** Give the lines of a freshly read note the ids of the lines they replace, so the cursor stays where it was. */
function adopt(next: Doc, old?: Doc): Doc {
  const blocks = next.blocks.map((b, i) => {
    const o = old?.blocks[i]
    return o && o.kind === b.kind && o.id !== TITLE ? { ...b, id: o.id } : b
  })
  if (blocks[0]?.kind === 'h' && levelOf(blocks[0]) === 1 && !blocks[0].blank.length) blocks[0] = { ...blocks[0], id: TITLE }
  else if (blocks[0]?.id === TITLE) blocks[0] = { ...blocks[0], id: newId() }
  // There is always somewhere to put the cursor under the title.
  if (!blocks.some((b) => b.id !== TITLE)) blocks.push({ id: old?.blocks.find((b) => b.id !== TITLE && b.kind === 'p' && !b.text)?.id ?? newId(), kind: 'p', blank: blocks.length ? [''] : [], pre: '', text: '' })
  return { blocks, tail: next.tail }
}

interface Props {
  body: string
  canWrite: boolean
  onChange: (body: string) => void
  /** a press on something inside rendered words: a [[link]], a #tag */
  onPress?: (e: React.MouseEvent<HTMLDivElement>) => void
  /** whether the cursor is in the note, and in what kind of line */
  onFocus?: (kind: BlockKind | 'title' | null) => void
  autoFocus?: boolean
  /** begin an empty note as this kind of line */
  startAs?: BlockKind
  onRaw?: (b: Block, save: (text: string | null) => void) => void
}

export const Blocks = forwardRef<BlocksHandle, Props>(function Blocks({ body, canWrite, onChange, onPress, onFocus, autoFocus, startAs, onRaw }, ref) {
  const [doc, setDoc] = useState(() => { const d = adopt(read(body)); return startAs && !body.trim() ? { ...d, blocks: d.blocks.map((b) => (b.id !== TITLE && b.kind === 'p' ? turn(b, startAs) : b)) } : d })
  const out = useRef(body)
  const cur = useRef(doc); cur.current = doc
  // The note changed somewhere else (another person ticking the same list, the hub adding to it): read it again.
  if (body !== out.current) { out.current = body; const d = adopt(read(body), doc); cur.current = d; setDoc(d) }
  const host = useRef<HTMLDivElement>(null)
  const want = useRef<{ id: string; at: number } | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const lastFocus = useRef<string | null>(null)
  const blurT = useRef(0)

  const field = (id: string) => host.current?.querySelector<HTMLTextAreaElement>(`textarea[data-b="${id}"]`) ?? null
  const commit = (blocks: Block[], go?: { id: string; at: number }, tail = cur.current.tail) => {
    const d = { blocks, tail }
    cur.current = d; setDoc(d)
    const s = write(d)
    if (s !== out.current) { out.current = s; onChange(s) }
    if (go) want.current = go
  }
  useLayoutEffect(() => {
    const w = want.current
    if (!w) return
    want.current = null
    const el = field(w.id)
    if (!el) return
    if (document.activeElement !== el) el.focus({ preventScroll: false })
    const at = w.at < 0 ? el.value.length : Math.min(w.at, el.value.length)
    try { el.setSelectionRange(at, at) } catch { /* not a text field any more */ }
  })
  useEffect(() => { if (autoFocus && canWrite) { const b = cur.current.blocks.find((x) => x.id !== TITLE && x.kind !== 'raw'); if (b) { want.current = { id: b.id, at: -1 }; setFocus(b.id) } } }, [])

  const at = (id: string) => cur.current.blocks.findIndex((b) => b.id === id)
  const hasTitle = doc.blocks[0]?.id === TITLE

  const change = (id: string, v: string) => {
    const blocks = [...cur.current.blocks]
    if (id === TITLE && !hasTitle) {
      // The first words written into the empty title make the note's first line.
      const [first, ...rest] = v.split('\n')
      if (!first) { const b = blocks.find((x) => x.kind !== 'raw'); if (rest.length && b) { want.current = { id: b.id, at: 0 }; setFocus(b.id) } return }
      const title: Block = { id: TITLE, kind: 'h', blank: [], pre: '# ', text: first }
      if (blocks[0] && !blocks[0].blank.length) blocks[0] = { ...blocks[0], blank: [''] }
      blocks.unshift(title)
      if (rest.length) { commit(blocks); enter(TITLE, [first, ...rest]); return }
      commit(blocks, undefined); return
    }
    const i = at(id); if (i < 0) return
    if (v.includes('\n')) { enter(id, v.split('\n')); return }
    let b = { ...blocks[i], text: v }
    if (id === TITLE && !v) { blocks.splice(i, 1); commit(blocks); return }
    // Typing "- ", "[] ", "1. " or "# " at the start of a paragraph makes it that kind of line.
    if (b.kind === 'p' && id !== TITLE) {
      const quick = /^\[ ?\] /.test(v) ? { kind: 'task' as const, pre: '- [ ] ', text: v.replace(/^\[ ?\] /, '') } : readLine(v)
      if (quick.kind !== 'p' && quick.kind !== 'raw') { b = { ...b, ...quick }; blocks[i] = b; commit(blocks, { id, at: 0 }); return }
    }
    blocks[i] = b; commit(blocks)
  }
  /** Enter was pressed (or lines were pasted): `parts` is the line's text split where the breaks fell. */
  const enter = (id: string, parts: string[]) => {
    const blocks = [...cur.current.blocks]
    const i = at(id); if (i < 0) return
    const b = blocks[i]
    // Enter on an empty item ends the list (or steps it back out one level).
    if (parts.length === 2 && !parts[0] && !parts[1] && (isList(b.kind) || b.kind === 'quote')) {
      blocks[i] = indentOf(b) ? shift(b, -1) : { ...turn(b, 'p'), blank: i > 0 ? [''] : [] }
      commit(blocks, { id, at: 0 }); return
    }
    blocks[i] = { ...b, text: parts[0] }
    let prev = id === TITLE ? { ...b, kind: 'p' as const, pre: '' } : b
    const made: Block[] = []
    for (const t of parts.slice(1)) {
      let n = after(prev, t)
      // Pasted lines keep what they are: a pasted checklist arrives as a checklist.
      if (parts.length > 2 && prev.kind === 'p') { const r = readLine(t); if (r.kind !== 'p') n = { ...n, ...r, blank: made.length ? [] : [''] } }
      made.push(n); prev = n
    }
    blocks.splice(i + 1, 0, ...made)
    const last = made[made.length - 1]
    commit(blocks, { id: last.id, at: parts.length === 2 ? 0 : -1 })
    tick(4)
  }
  /** Backspace at the very start of a line: a list item becomes plain words; plain words join the line above. */
  const joinBack = (id: string): boolean => {
    if (id === TITLE) return false
    const blocks = [...cur.current.blocks]
    const i = at(id); if (i < 0) return false
    const b = blocks[i]
    if (b.kind !== 'p') { blocks[i] = indentOf(b) ? shift(b, -1) : { ...turn(b, 'p'), blank: i > 0 && isList(blocks[i - 1].kind) ? [''] : b.blank }; commit(blocks, { id, at: 0 }); return true }
    const p = blocks[i - 1]
    if (!p) return false
    if (p.kind === 'raw') { if (b.text || blocks.length <= (hasTitle ? 2 : 1)) return false; blocks.splice(i, 1); commit(blocks); field(id)?.blur(); return true }
    const where = p.text.length
    blocks[i - 1] = { ...p, text: p.text + b.text }; blocks.splice(i, 1)
    commit(blocks, { id: p.id, at: where }); return true
  }
  const remove = (id: string) => {
    const blocks = [...cur.current.blocks]
    const i = at(id); if (i < 0) return
    const near = blocks[i - 1]?.kind !== 'raw' && blocks[i - 1] ? blocks[i - 1] : blocks[i + 1]
    blocks.splice(i, 1)
    commit(adopt({ blocks, tail: cur.current.tail }).blocks, near && near.kind !== 'raw' ? { id: near.id, at: -1 } : undefined)
    tick(6)
  }
  const toggle = (id: string) => {
    const blocks = [...cur.current.blocks]
    const i = at(id); if (i < 0) return
    blocks[i] = check(blocks[i], !isDone(blocks[i])); commit(blocks); tick(isDone(blocks[i]) ? 10 : 5)
  }
  const focusEnd = () => {
    const blocks = [...cur.current.blocks]
    const last = blocks[blocks.length - 1]
    if (last && last.kind !== 'raw' && (!last.text || !isList(last.kind)) && last.id !== TITLE) { want.current = { id: last.id, at: -1 }; setFocus(last.id); return }
    const n = last && isList(last.kind) ? after(last) : { id: newId(), kind: 'p' as const, blank: last ? [''] : [], pre: '', text: '' }
    blocks.push(n); commit(blocks, { id: n.id, at: 0 })
  }

  useImperativeHandle(ref, () => ({
    turn(kind) {
      const id = lastFocus.current; if (!id || id === TITLE) return
      const blocks = [...cur.current.blocks]; const i = at(id); if (i < 0 || blocks[i].kind === 'raw') return
      const b = blocks[i]
      let n = 1
      if (kind === 'ol') { const p = blocks[i - 1]; const m = p?.kind === 'ol' ? /(\d+)/.exec(p.pre) : null; n = m ? Number(m[1]) + 1 : 1 }
      const next = b.kind === kind ? turn(b, 'p') : turn(b, kind, n)
      // A list needs an empty line between it and the paragraph above it, or Markdown reads them as one.
      const p = blocks[i - 1]
      blocks[i] = { ...next, blank: p && isList(next.kind) !== isList(p.kind) && !b.blank.length && p.id !== TITLE ? [''] : b.blank.length || !p || p.id !== TITLE ? b.blank : [''] }
      const el = field(id)
      commit(blocks, { id, at: el ? el.selectionStart : -1 }); tick(5)
    },
    shift(by) {
      const id = lastFocus.current; if (!id) return
      const blocks = [...cur.current.blocks]; const i = at(id); if (i < 0) return
      blocks[i] = shift(blocks[i], by)
      const el = field(id)
      commit(blocks, { id, at: el ? el.selectionStart : -1 })
    },
    insert(line) {
      const blocks = [...cur.current.blocks]
      const i = lastFocus.current ? at(lastFocus.current) : -1
      const n: Block = { id: newId(), blank: [''], ...readLine(line) }
      const where = i < 0 ? blocks.length : i + 1
      blocks.splice(where, 0, n)
      if (blocks[where + 1] && !blocks[where + 1].blank.length) blocks[where + 1] = { ...blocks[where + 1], blank: [''] }
      commit(adopt({ blocks, tail: cur.current.tail }).blocks)
    },
    blur() { (document.activeElement as HTMLElement | null)?.blur?.() },
    focusEnd,
  }))

  // Backspace at the start of a line, heard however the keyboard says it.
  useEffect(() => {
    const el = host.current; if (!el) return
    const start = (t: EventTarget | null) => { const a = t as HTMLTextAreaElement; return a?.tagName === 'TEXTAREA' && a.dataset.b && a.selectionStart === 0 && a.selectionEnd === 0 ? a.dataset.b : null }
    const before = (e: InputEvent) => { if (e.inputType !== 'deleteContentBackward') return; const id = start(e.target); if (id && joinBack(id)) e.preventDefault() }
    const key = (e: KeyboardEvent) => {
      const a = e.target as HTMLTextAreaElement
      if (a?.tagName !== 'TEXTAREA' || !a.dataset.b) return
      if (e.key === 'Backspace') { const id = start(a); if (id && joinBack(id)) e.preventDefault(); return }
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { const b = cur.current.blocks[at(a.dataset.b)]; if (b && isList(b.kind)) { e.preventDefault(); lastFocus.current = b.id; const blocks = [...cur.current.blocks]; blocks[at(b.id)] = shift(b, e.shiftKey ? -1 : 1); commit(blocks, { id: b.id, at: a.selectionStart }) } return }
      // With a keyboard that has arrows, the lines read as one page.
      const all = [...el.querySelectorAll<HTMLTextAreaElement>('textarea[data-b]')], k = all.indexOf(a)
      if (e.key === 'ArrowUp' && a.selectionStart === 0 && all[k - 1]) { e.preventDefault(); all[k - 1].focus(); all[k - 1].setSelectionRange(all[k - 1].value.length, all[k - 1].value.length) }
      if (e.key === 'ArrowDown' && a.selectionEnd === a.value.length && all[k + 1]) { e.preventDefault(); all[k + 1].focus(); all[k + 1].setSelectionRange(0, 0) }
    }
    el.addEventListener('beforeinput', before as EventListener); el.addEventListener('keydown', key)
    return () => { el.removeEventListener('beforeinput', before as EventListener); el.removeEventListener('keydown', key) }
  }, [hasTitle])

  // Tell the page what kind of line the cursor is in, whenever that changes: by moving, or by the line turning
  // into something else under the cursor.
  const said = useRef<string | null>(null)
  const tell = (id: string | null) => { setFocus(id); if (id) lastFocus.current = id }
  useEffect(() => {
    const b = focus ? doc.blocks.find((x) => x.id === focus) : undefined
    const k = !focus ? null : focus === TITLE ? 'title' : b?.kind ?? 'title'
    if (said.current !== k) { said.current = k; onFocus?.(k) }
  }, [doc, focus])
  const onIn = (id: string) => { clearTimeout(blurT.current); tell(id) }
  const onOut = () => {
    clearTimeout(blurT.current)
    blurT.current = window.setTimeout(() => {
      if (host.current?.contains(document.activeElement)) return
      tell(null)
      // Putting the note down sweeps up list items that were opened and never written.
      const kept = cur.current.blocks.filter((b) => !((isList(b.kind) || b.kind === 'quote') && !b.text.trim()))
      if (kept.length !== cur.current.blocks.length && write({ blocks: kept, tail: cur.current.tail }).trim()) commit(adopt({ blocks: kept, tail: cur.current.tail }).blocks)
    }, 120)
  }
  useEffect(() => () => clearTimeout(blurT.current), [])

  // The lines are handed the same functions for as long as the page lives, so a keystroke redraws one line, not all.
  const live = useRef({ change, onIn, onOut, toggle, remove }); live.current = { change, onIn, onOut, toggle, remove }
  const h = useRef({ change: (id: string, v: string) => live.current.change(id, v), onIn: (id: string) => live.current.onIn(id), onOut: () => live.current.onOut(), toggle: (id: string) => live.current.toggle(id), remove: (id: string) => live.current.remove(id) }).current
  // The number an ordered item shows is its place in its run, whatever number was typed.
  let run = 0
  const last = doc.blocks[doc.blocks.length - 1]
  const empty = !doc.blocks.some((b) => b.id !== TITLE && (b.text || b.kind !== 'p'))
  const lines: Block[] = !hasTitle && canWrite ? [{ id: TITLE, kind: 'h', blank: [], pre: '# ', text: '' }, ...doc.blocks] : doc.blocks
  return (
    <div ref={host} className={`blocks ${canWrite ? '' : 'read-only'} ${focus ? 'typing' : ''}`}>
      {lines.map((b, i) => {
        run = b.kind === 'ol' ? run + 1 : 0
        if (b.kind === 'raw') return <Raw key={b.id} b={b} canWrite={canWrite} onPress={onPress} edit={() => onRaw?.(b, (text) => { const blocks = [...cur.current.blocks]; const j = at(b.id); if (j < 0) return; if (text === null || !text.trim()) blocks.splice(j, 1); else blocks[j] = { ...blocks[j], text }; commit(adopt(read(write({ blocks, tail: cur.current.tail })), cur.current).blocks) })} />
        return <Line key={b.id} b={b} n={run} title={b.id === TITLE} hint={empty && b.kind === 'p' ? 'Start writing, or tap the checklist below' : undefined} gap={b.blank.length > 0 && i > 0} focused={focus === b.id} canWrite={canWrite} onChange={h.change} onIn={h.onIn} onOut={h.onOut} onToggle={h.toggle} onRemove={h.remove} onPress={onPress} />
      })}
      {canWrite && <button type="button" className="bk-tail" aria-label="Write at the end" onClick={focusEnd}>{last && isList(last.kind) && last.text ? <span><Icon name="plus" size={15} /> {last.kind === 'task' ? 'List item' : 'Item'}</span> : null}</button>}
    </div>
  )
})

const PLACE: Record<string, string> = { p: '', task: 'List item', li: 'Item', ol: 'Item', h: 'Heading', quote: 'Quote' }

const Line = memo(function Line({ b, n = 0, title, gap, hint, focused, canWrite, onChange, onIn, onOut, onToggle, onRemove, onPress }: {
  b: Block; n?: number; title?: boolean; gap?: boolean; /** what to say in an empty note's first line */ hint?: string; focused: boolean; canWrite: boolean
  onChange: (id: string, v: string) => void; onIn: (id: string) => void; onOut: () => void
  onToggle?: (id: string) => void; onRemove?: (id: string) => void; onPress?: (e: React.MouseEvent<HTMLDivElement>) => void
}) {
  const done = isDone(b)
  const rich = !focused && RICH.test(b.text)
  const depth = Math.min(4, Math.floor(indentOf(b).replace(/\t/g, '  ').length / 2))
  const lvl = title ? 1 : levelOf(b)
  return (
    <div className={`bk bk-${title ? 'title' : b.kind} ${lvl ? 'lvl-' + Math.min(lvl, 3) : ''} ${done ? 'done' : ''} ${focused ? 'focus' : ''} ${gap ? 'gap' : ''}`} style={depth ? { paddingLeft: depth * 26 } : undefined}>
      {b.kind === 'task' && <button type="button" className="bk-box" role="checkbox" aria-checked={done} aria-label={done ? 'Done. Tap to untick' : 'Tap when done'} disabled={!canWrite} onMouseDown={(e) => e.preventDefault()} onClick={() => onToggle?.(b.id)}><svg viewBox="0 0 24 24" aria-hidden><path d="M5.5,12.5L10,17L18.5,7.5" /></svg></button>}
      {b.kind === 'li' && <i className="bk-dot" aria-hidden />}
      {b.kind === 'ol' && <span className="bk-num" aria-hidden>{n}.</span>}
      <div className="bk-field">
        <div className="bk-mirror" aria-hidden>{b.text + '\u200b'}</div>
        {rich && <Md src={b.text} className="bk-show" onClick={onPress} />}
        {canWrite
          ? <textarea className={`bk-in ${rich ? 'veiled' : ''}`} data-b={b.id} rows={1} value={b.text} spellCheck autoCapitalize="sentences" enterKeyHint={title ? 'next' : 'enter'}
              placeholder={title ? 'Title' : hint ?? (focused || b.kind !== 'p' ? PLACE[b.kind] : '')} aria-label={title ? 'Title' : b.kind === 'task' ? 'List item' : 'Line'}
              onChange={(e) => onChange(b.id, e.target.value)} onFocus={() => onIn(b.id)} onBlur={onOut} />
          : !rich && <div className="bk-show plain">{b.text}</div>}
      </div>
      {focused && !title && (isList(b.kind) || b.kind === 'quote') && <button type="button" className="bk-x" aria-label="Remove this line" onMouseDown={(e) => e.preventDefault()} onClick={() => onRemove?.(b.id)}><Icon name="x" size={15} /></button>}
    </div>
  )
})

/** What is not a single line: a picture, a recording, a table, code. Shown as the page shows it; a press opens it. */
const Raw = memo(function Raw({ b, canWrite, edit, onPress }: { b: Block; canWrite: boolean; edit: () => void; onPress?: (e: React.MouseEvent<HTMLDivElement>) => void }) {
  return (
    <div className="bk bk-raw gap">
      <Md src={b.text} onClick={onPress} />
      {canWrite && <button type="button" className="bk-raw-edit ghost icon-btn" aria-label="Change or remove this" onClick={edit}><Icon name="dots" size={18} /></button>}
    </div>
  )
})
