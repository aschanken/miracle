// The two terminals of an errand: what its worker printed (anyone may read), and an owner's own shell in its worktree.
// This file is loaded only when one of them is opened, so the terminal emulator stays out of the first page load.
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { api, transport } from '../api'
import { Icon } from '../sigils'
import { errText } from '../store'

const tok = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
/** The terminal draws on a canvas of its own, so it is told the look's colours once, as values. */
const theme = () => {
  // The sixteen colours a program may ask for by number have no token of their own: one set for dark paper, one for light.
  const light = getComputedStyle(document.documentElement).colorScheme.includes('light') && !getComputedStyle(document.documentElement).colorScheme.includes('dark')
  const ansi = light
    ? { green: '#1f7a45', brightGreen: '#1f7a45', blue: '#2f55e6', brightBlue: '#2f55e6', magenta: '#7a3fc4', brightMagenta: '#7a3fc4', cyan: '#0f6f80', brightCyan: '#0f6f80' }
    : { green: '#6fbf8b', brightGreen: '#8fd6a6', blue: '#7aa2f7', brightBlue: '#9ab8ff', magenta: '#bb9af7', brightMagenta: '#d0b5ff', cyan: '#73c6d6', brightCyan: '#9adbe8' }
  return {
    background: tok('--deep'), foreground: tok('--bone'), cursor: tok('--ember'), cursorAccent: tok('--deep'),
    selectionBackground: tok('--char-2'), black: tok('--char'), brightBlack: tok('--bone-4'), white: tok('--bone-2'), brightWhite: tok('--bright'),
    red: tok('--danger') || tok('--ember'), brightRed: tok('--danger') || tok('--ember'), yellow: tok('--warn') || tok('--gilt'), brightYellow: tok('--warn') || tok('--gilt'), ...ansi,
  }
}

function useTerm(opts: { input: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  useEffect(() => {
    const t = new Terminal({ fontFamily: tok('--mono') || 'monospace', fontSize: 13, lineHeight: 1.25, theme: theme(), convertEol: !opts.input, disableStdin: !opts.input, cursorBlink: opts.input, cursorStyle: opts.input ? 'block' : 'underline', scrollback: 8000 })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current!)
    const refit = () => { try { f.fit() } catch { /* not laid out yet */ } }
    refit()
    const ro = new ResizeObserver(refit)
    ro.observe(host.current!)
    // The bundled font may arrive after the first paint; the cells are measured again when it does.
    void document.fonts?.ready.then(refit)
    term.current = t; fit.current = f
    return () => { ro.disconnect(); t.dispose(); term.current = null }
  }, [opts.input])
  return { host, term }
}

/** Everything the worker's own process printed, as it printed it. It follows along while the errand runs. */
export function WorkerOutput({ id, live }: { id: string; live: boolean }) {
  const { host, term } = useTerm({ input: false })
  const [state, setState] = useState<'reading' | 'empty' | 'following' | 'ended' | 'lost'>('reading')
  useEffect(() => {
    let on = true
    let next = 0
    let es: EventSource | null = null
    const write = (text: string, n: number) => { if (!on || !text) return; next = n; term.current?.write(text) }
    void (async () => {
      try {
        // The log is read in pieces until it runs dry; then the stream carries what comes after.
        for (;;) { const r = await api.errandOutput(id, next); if (!on) return; if (!r.text) { next = Math.max(next, r.next); break } write(r.text, r.next) }
      } catch (e) { if (on) { term.current?.writeln(errText(e)); setState('lost') } return }
      if (!live || transport.demo) { setState(next ? 'ended' : 'empty'); return }
      setState('following')
      es = new EventSource(`/api/errands/${id}/output/stream?from=${next}`)
      es.addEventListener('chunk', (m) => { const c = JSON.parse((m as MessageEvent).data) as { text: string; next: number }; if (c.next > next) write(c.text, c.next) })
    })()
    return () => { on = false; es?.close() }
  }, [id, live])
  return (
    <div className="term-pane">
      <p className="term-bar"><span>{state === 'reading' ? 'Reading the log…' : state === 'empty' ? 'The worker has printed nothing yet.' : state === 'following' ? <><i className="term-dot on" /> Following the worker as it prints</> : state === 'lost' ? 'The log could not be read.' : 'The end of what the worker printed. The hub keeps the last 2 MB.'}</span></p>
      <div className="term-host" ref={host} />
    </div>
  )
}

const KEEP = (id: string) => `miracle.shell.${id}`
const ENDED: Record<string, string> = { closed: 'You closed it.', exited: 'The shell ended.', idle: 'It closed itself after thirty quiet minutes.', errand_ended: 'It closed because the errand ended.' }

/** An owner's own shell in the errand's worktree. It is a second process: the worker carries on beside it. */
export function Shell({ id, ended }: { id: string; ended: boolean }) {
  const { host, term } = useTerm({ input: true })
  const [session, setSession] = useState<string | null>(() => sessionStorage.getItem(KEEP(id)))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const open = async () => {
    setBusy(true); setNote('')
    try { const t = term.current!; const r = await api.openShell(id, { cols: t.cols, rows: t.rows }); sessionStorage.setItem(KEEP(id), r.session); t.reset(); setSession(r.session) } catch (e) {
      // A shell is already open for this errand (another tab, or this browser forgot it): the hub names it, so join it.
      const had = (e as { status?: number; body?: { session?: string } })
      if (had.status === 409 && had.body?.session) { sessionStorage.setItem(KEEP(id), had.body.session); term.current?.reset(); setSession(had.body.session) } else setNote(errText(e))
    }
    setBusy(false)
  }
  const close = async () => { const s = session; if (!s) return; sessionStorage.removeItem(KEEP(id)); setSession(null); setNote(ENDED.closed); try { await api.closeShell(id, s) } catch { /* already gone */ } }
  useEffect(() => {
    const t = term.current
    if (!session || !t) return
    let on = true
    let es: EventSource
    let seq = 0
    let retry = 0
    const gone = (why: string) => { if (!on) return; on = false; es.close(); sessionStorage.removeItem(KEEP(id)); setSession(null); setNote(why) }
    const listen = () => {
      es = new EventSource(`/api/errands/${id}/shell/${session}/stream?from=${seq}`)
      es.addEventListener('chunk', (m) => { const c = JSON.parse((m as MessageEvent).data) as { data: string; seq?: number }; if (typeof c.seq === 'number') seq = c.seq; t.write(Uint8Array.from(atob(c.data), (ch) => ch.charCodeAt(0))) })
      es.addEventListener('exit', (m) => { const x = JSON.parse((m as MessageEvent).data) as { reason?: string }; gone(ENDED[x.reason ?? 'exited'] ?? 'The shell ended.') })
      // A stream that closes for good is either a shell the hub no longer has (it answers 404) or a page that is being left.
      // Only the hub can say which, so it is asked; a page on its way out never gets to act on the answer.
      es.onerror = () => {
        if (es.readyState !== EventSource.CLOSED) return
        retry = window.setTimeout(() => { if (on) api.shellResize(id, session, { cols: t.cols, rows: t.rows }).then(() => { if (on) listen() }, (e) => ((e as { status?: number }).status === 404 ? gone('That shell is no longer open.') : on && listen())) }, 600)
      }
    }
    listen()
    // Keystrokes go in the order they were typed: one request at a time, with whatever was typed meanwhile sent together.
    let queue = ''
    let sending = false
    const flush = async () => { if (sending || !queue) return; sending = true; const data = queue; queue = ''; try { await api.shellInput(id, session, data) } catch { /* the exit event says why */ } sending = false; void flush() }
    const typed = t.onData((d) => { queue += d; void flush() })
    // The hub resizes by typing a command into the shell, so it is told only when the size really changes, and not too often.
    let last = `${t.cols}x${t.rows}`
    let timer = 0
    const sized = t.onResize(({ cols, rows }) => { window.clearTimeout(timer); timer = window.setTimeout(() => { const now = `${cols}x${rows}`; if (now !== last) { last = now; void api.shellResize(id, session, { cols, rows }).catch(() => {}) } }, 400) })
    t.focus()
    return () => { on = false; es.close(); typed.dispose(); sized.dispose(); window.clearTimeout(timer); window.clearTimeout(retry) }
  }, [id, session])
  return (
    <div className="term-pane shell">
      <p className="term-bar">
        {session ? <><span><i className="term-dot on" /> Your shell, in this errand's own folder. The worker is not disturbed by it.</span><button className="ghost" onClick={() => void close()}>Close the shell</button></>
          : <><span>{note || (ended ? 'The errand has ended, so its folder is no longer there to open a shell in.' : 'A shell of your own in the errand\'s folder, to look at what it built or try it. What you type is never recorded.')}</span>{!ended && <button className="primary" disabled={busy} onClick={() => void open()}><Icon name="key" size={13} /> {busy ? 'Opening…' : note ? 'Open another' : 'Open a shell'}</button>}</>}
      </p>
      <div className={`term-host ${session ? '' : 'idle'}`} ref={host} />
    </div>
  )
}
