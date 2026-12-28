// The to-do list: `.project/TODO.md`, three lists and any the person added. A line is ticked, reworded where it stands,
// dragged to where it belongs, or handed on: to the plan as a step, or to a worker as an errand.
import { useMemo, useRef, useState, type DragEvent } from 'react'
import { api, type Errand, type ProjectDetail, type Todo, type TodoView } from '../../api'
import { cast } from '../../aether'
import { go, linkProps } from '../../router'
import { Icon, Ophan } from '../../sigils'
import { attempt, useHub } from '../../store'
import { Inline, Menu, Rewrite } from './bits'
import { hasCode, plural, type Todos } from './data'

export const LISTS = ['Now', 'Next', 'Someday']
const SAYS: Record<string, string> = { Now: 'what you are on', Next: 'after that', Someday: 'not forgotten' }

/** A box that adds a line. Pasting several lines adds each one. */
export function AddTodo({ id, todos, list, placeholder = 'Add a to-do' }: { id: string; todos: Todos; list: string; placeholder?: string }) {
  const [text, setText] = useState('')
  const add = async (t: string) => { if (!t.trim()) return; setText(''); if (!(await todos.run(() => api.addTodo(id, { text: t.trim(), list })))) setText(t) }
  return (
    <form className="td-add" onSubmit={(e) => { e.preventDefault(); void add(text) }}>
      <Icon name="plus" size={14} />
      <input value={text} placeholder={placeholder} aria-label={`${placeholder} under ${list}`} onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/\n\s*\S/.test(t.trim())) { e.preventDefault(); void add(t) } }} />
      {text.trim() && <button className="ghost small">Add</button>}
    </form>
  )
}

const NO: Errand[] = []
export function TodoLine({ p, t, todos, lists, drag, can }: { p: ProjectDetail; t: Todo; todos: Todos; lists: string[]; drag?: { start: (e: DragEvent, t: Todo) => void; end: () => void }; can: boolean }) {
  const errands = useHub((s) => s.errands) ?? NO
  const errand = t.errand ? errands.find((e) => e.id === t.errand) : undefined
  const live = !!errand && ['queued', 'working', 'blocked', 'review_ready'].includes(errand.state)
  const tick = (el: Element | null) => {
    if (!t.done) cast({ verb: 'seal', from: el, silent: true })
    todos.put((v) => ({ ...v, open: v.open + (t.done ? 1 : -1), done: v.done + (t.done ? -1 : 1), lists: v.lists.map((l) => ({ ...l, items: l.items.map((x) => (x.id === t.id && l.name === t.list ? { ...x, done: !t.done } : x)) })) }))
    void todos.run(() => api.patchTodo(p.id, t.id, { done: !t.done }))
  }
  const promote = async (to: 'step' | 'errand') => {
    const r = await attempt(() => api.promoteTodo(p.id, t.id, { to }))
    if (!r) { void todos.again(); return }
    todos.put(() => r.todos)
    if (to === 'step' && r.node) useHub.getState().toast('It is a step of the plan now.', 'info', { label: 'Open it', run: () => go(`/labors/${p.id}/plan?rung=${encodeURIComponent(r.node!.id)}`) })
    if (to === 'errand') { useHub.getState().refresh('errands', 'projects'); useHub.getState().toast('Sent to a worker. The line ticks itself when you approve the work.') }
  }
  return (
    <li className={`td ${t.done ? 'done' : ''}`} draggable={can && !t.done && !!drag} onDragStart={(e) => drag?.start(e, t)} onDragEnd={() => drag?.end()} data-todo={t.id}>
      <button type="button" className="td-tick" role="checkbox" aria-checked={t.done} aria-label={t.done ? `Not done after all: ${t.text}` : `Done: ${t.text}`} disabled={!can} onClick={(e) => tick(e.currentTarget)}><Icon name="check" size={13} /></button>
      <div className="td-body">
        <Rewrite value={t.text} can={can && !t.done} label="Reword this" onSave={(text) => todos.run(() => api.patchTodo(p.id, t.id, { text }))}><Inline text={t.text} /></Rewrite>
        {t.errand && <a className={`chip ${live ? 'lit' : ''}`} {...linkProps('/errands/' + t.errand)}>{live && <Ophan state={errand!.state} size={13} />}{errand ? errand.state === 'review_ready' ? 'ready for your eye' : errand.state.replace('_', ' ') : 'errand'}</a>}
      </div>
      {can && !t.done && <Menu label={`What to do with: ${t.text}`} items={[
        ...lists.filter((l) => l !== t.list).map((l) => ({ label: `Move to ${l}`, icon: 'next', run: () => void todos.run(() => api.patchTodo(p.id, t.id, { list: l })) })),
        { label: 'Make it a step of the plan', icon: 'ladder', run: () => void promote('step') },
        hasCode(p) && !live && { label: 'Send a worker to do it', icon: 'errands', hint: 'It works on a copy and brings the change back for you to approve', run: () => void promote('errand') },
        { label: 'Take it off the list', icon: 'x', run: () => void todos.run(() => api.removeTodo(p.id, t.id), 'Taken off the list.') },
      ]} />}
    </li>
  )
}

/** The whole list, its three columns side by side. */
export function ProjectTodo({ p, todos, can }: { p: ProjectDetail; todos: Todos; can: boolean }) {
  const [held, setHeld] = useState<Todo | null>(null)
  const [over, setOver] = useState<{ list: string; before: string | null } | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const [extra, setExtra] = useState<string[]>([])
  const holds = useRef<Todo | null>(null)
  const v: TodoView | undefined = todos.view
  const lists = useMemo(() => { const l = v?.lists ?? []; return [...l, ...extra.filter((n) => !l.some((x) => x.name === n)).map((name) => ({ name, items: [] as Todo[] }))] }, [v, extra])
  const names = lists.map((l) => l.name)
  if (!v) return <p className="dim pad">Opening the list…</p>
  const place = (e: DragEvent, list: string) => {
    if (!holds.current) return
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('li.td:not(.done)')]
    const next = rows.find((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2 })
    const before = next?.dataset.todo ?? null
    setOver((o) => (o?.list === list && o.before === before ? o : { list, before }))
  }
  const drop = (e: DragEvent, list: string) => {
    e.preventDefault()
    const t = holds.current, before = over?.before ?? null
    holds.current = null; setHeld(null); setOver(null)
    if (!t || before === t.id) return
    todos.put((w) => {
      const line = { ...t, list }
      return { ...w, lists: w.lists.map((l) => { const items = l.items.filter((x) => !(x.id === t.id && l.name === t.list)); if (l.name !== list) return { ...l, items }; const i = before ? items.findIndex((x) => x.id === before) : items.length; return { ...l, items: [...items.slice(0, i < 0 ? items.length : i), line, ...items.slice(i < 0 ? items.length : i)] } }) }
    })
    void todos.run(() => api.patchTodo(p.id, t.id, { ...(list !== t.list ? { list } : {}), before }))
  }
  const drag = { start: (e: DragEvent, t: Todo) => { if ((e.target as HTMLElement).closest('input, textarea')) return; holds.current = t; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.text); window.setTimeout(() => setHeld(t), 0) }, end: () => { holds.current = null; setHeld(null); setOver(null) } }
  return (
    <section className="td-page">
      <div className="hb-lede"><p>What to do, in your own words. It lives in <code>.project/TODO.md</code>, so an agent working here reads the same list.</p>
        {can && v.done > 0 && <button type="button" className="chip" onClick={() => void todos.run(() => api.clearTodos(p.id), 'Cleared. What was done is written in the Chronicle.')}><Icon name="check" size={13} /> Clear {v.done} done</button>}</div>
      <div className={`td-lists ${held ? 'moving' : ''}`}>
        {lists.map((l) => {
          const open = l.items.filter((t) => !t.done), done = l.items.filter((t) => t.done)
          return (
            <section key={l.name} className={`td-list plaque l-${LISTS.includes(l.name) ? l.name.toLowerCase() : 'own'} ${over?.list === l.name ? 'over' : ''}`} onDragOver={(e) => place(e, l.name)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) }} onDrop={(e) => drop(e, l.name)}>
              <header><h3 data-own={LISTS.includes(l.name) ? undefined : ''}>{l.name}</h3><small>{open.length || ''}</small><span className="spacer" /><small className="dim">{SAYS[l.name]}</small></header>
              {can && <AddTodo id={p.id} todos={todos} list={l.name} placeholder={l.name === 'Now' ? 'What are you on?' : 'Add a line'} />}
              <ul>
                {open.map((t) => <FragmentLine key={t.id} mark={over?.list === l.name && over.before === t.id && held?.id !== t.id}><TodoLine p={p} t={t} todos={todos} lists={names} drag={drag} can={can} /></FragmentLine>)}
                {over?.list === l.name && over.before === null && <li className="td-gap" aria-hidden />}
              </ul>
              {!open.length && !done.length && <p className="td-none dim">{l.name === 'Now' ? 'Nothing is on your desk. Drag a line here when you start it.' : l.name === 'Next' ? 'Nothing is lined up.' : l.name === 'Someday' ? 'Ideas you do not want to lose.' : 'Nothing here yet.'}</p>}
              {done.length > 0 && <details className="td-done"><summary>{done.length} done</summary><ul>{done.map((t) => <TodoLine key={t.id} p={p} t={t} todos={todos} lists={names} can={can} />)}</ul></details>}
            </section>
          )
        })}
      </div>
      {can && <div className="td-foot">
        {naming === null ? <button type="button" className="ghost" onClick={() => setNaming('')}><Icon name="plus" size={13} /> Another list</button>
          : <form onSubmit={(e) => { e.preventDefault(); const n = naming.trim(); if (n && !names.some((x) => x.toLowerCase() === n.toLowerCase())) setExtra((x) => [...x, n]); setNaming(null) }}><input autoFocus value={naming} placeholder="Name of the list" aria-label="Name of the list" onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null) }} onBlur={() => { if (!naming.trim()) setNaming(null) }} /><button className="chip">Add it</button></form>}
        <small className="dim">{v.open ? plural(v.open, 'line') + ' open.' : 'Nothing open.'} Drag a line to reorder it or move it. Paste several lines to add them all.</small>
      </div>}
    </section>
  )
}
const FragmentLine = ({ mark, children }: { mark: boolean; children: React.ReactNode }) => <>{mark && <li className="td-gap" aria-hidden />}{children}</>
