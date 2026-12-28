import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, transport, type ConvActApp, type ConvLiveState, type ConvMessage } from '../api'
import { cast } from '../aether'
import { Word } from '../gloss'
import { Md } from '../md'
import { Sheet, SheetRow } from '../mobile'
import { usePhone } from '../phone'
import { go, linkProps, usePath } from '../router'
import { Empty, PageHead } from '../shell'
import { Eye, Icon, Rubric, Script } from '../sigils'
import { shade, skin } from '../skin'
import { ago, attempt, choirSays, errText, useHub } from '../store'
import { useWhisper } from './Orison'
import { appHost } from './Rest'

const ACT_ROUTE: Record<string, (id: string) => string> = {
  errand: (id) => '/errands/' + id, note: (id) => '/orison/' + id, petition: () => '/altar', plan: (id) => '/labors/' + id + '/plan', lector: () => '/library', remembrance: (id) => '/labors/' + id + '/chronicle',
  artifact: (id) => '/epiphany/' + id,
}
/** The room a thing the coordinator did lives in: its icon, and where its thread flies. */
const ACT_ROOM: Record<string, string> = { errand: 'errands', petition: 'altar', note: 'orison', lector: 'library', artifact: 'epiphany' }

type StudioTarget =
  | { kind: 'artifact'; id: string; title: string; pulse?: boolean }
  | { kind: 'app'; app: ConvActApp; title: string }

type ExtendedAct = NonNullable<ConvMessage['acts']>[number] & { app?: ConvActApp }

export function Voice() {
  const [, conv = 'voice'] = usePath()
  const convs = useHub((s) => s.convs)
  const current = convs.find((c) => c.id === conv)
  const [studioOpen, setStudioOpen] = useState(false)
  const phone = usePhone()
  const [picking, setPicking] = useState(false)
  return (
    <div className={`split voice-split ${studioOpen ? 'has-studio' : ''}`}>
      <aside className="list-pane">
        <PageHead icon="voice" title="Voice" term="voice" sub={<>One for the hub, one <Word id="senior" /> for each project.</>} />
        <ul className="rows">
          {(convs.length ? convs : [{ id: 'voice', title: 'The Voice', unread: 0 } as import('../api').ConvSummary]).map((c) => (
            <li key={c.id}>
              <a className={`row ${c.id === conv ? 'on' : ''}`} data-entity={c.project ? `project:${c.project}` : undefined} {...linkProps('/voice/' + encodeURIComponent(c.id))}>
                <Icon name={c.id === 'voice' ? 'voice' : 'labors'} size={18} />
                <div>
                  <b data-say>{c.title}</b>
                  <small>
                    {c.active?.active
                      ? (c.active.step || 'Working…')
                      : c.last
                        ? c.last.text.replace(/[#*`_>]/g, '').slice(0, 70)
                        : c.id === 'voice'
                          ? 'Owns the inbox. Routes to the Seniors.'
                          : 'Briefs errands. Has no hands.'}
                  </small>
                </div>
                {c.unread > 0 && <b className="count red">{c.unread}</b>}
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <Conversation
        key={conv}
        conv={conv}
        title={current?.title ?? (conv === 'voice' ? 'The Voice' : 'Senior')}
        project={current?.project}
        onStudioChange={setStudioOpen}
        onPick={phone ? () => setPicking(true) : undefined}
      />
      {picking && (
        <Sheet onClose={() => setPicking(false)} title="Who to talk to">
          {(convs.length ? convs : [{ id: 'voice', title: 'The Voice', unread: 0 } as import('../api').ConvSummary]).map((c) => (
            <SheetRow key={c.id} icon={c.id === 'voice' ? 'voice' : 'labors'} on={c.id === conv} hint={c.unread > 0 ? <b className="count red">{c.unread}</b> : c.id === conv ? 'here' : undefined}
              onClick={() => { setPicking(false); if (c.id !== conv) setTimeout(() => go('/voice/' + encodeURIComponent(c.id), true), 60) }}><span data-say>{c.title}</span></SheetRow>
          ))}
        </Sheet>
      )}
    </div>
  )
}

function StudioPane({
  target,
  wide,
  onToggleWide,
  onRefreshPulse,
  onClose,
}: {
  target: StudioTarget
  wide: boolean
  onToggleWide: () => void
  onRefreshPulse: () => void
  onClose: () => void
}) {
  const artTick = useHub((s) => s.tick.artifact ?? 0)
  const [reloadNonce, setReloadNonce] = useState(0)
  const appFrame = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    if (target.kind !== 'app') return
    let ctrl: { dispose: () => void } | undefined
    let off = false
    const { app } = target
    const mcpResult = app.result !== undefined
      ? { content: [{ type: 'text', text: typeof app.result === 'string' ? app.result : JSON.stringify(app.result) }] }
      : undefined
    void appHost().then((host) => {
      if (off || !appFrame.current) return
      ctrl = host.mount(appFrame.current, {
        pluginId: app.plugin,
        theme: getComputedStyle(document.documentElement).colorScheme.trim() === 'light' ? 'light' : 'dark',
        ...(app.input !== undefined ? { toolInput: { arguments: app.input } } : {}),
        ...(mcpResult ? { toolResult: mcpResult } : {}),
      })
    }).catch(() => {})
    return () => { off = true; ctrl?.dispose() }
  }, [target, reloadNonce])

  const eyebrow = target.kind === 'artifact'
    ? (target.pulse ? 'The Shewstone · Live Observatory' : 'Epiphany · Docked Glass')
    : `Host · ${target.app.plugin} Instrument`

  const artifactSrc = target.kind === 'artifact'
    ? `/a/${encodeURIComponent(target.id)}/?skin=${encodeURIComponent(skin)}&shade=${encodeURIComponent(shade())}`
    : ''

  return (
    <aside className="studio-pane" aria-label="The Shewstone Glass">
      <header className="studio-head">
        <span className="studio-mark">
          <Icon name={target.kind === 'artifact' ? (target.pulse ? 'seal' : 'epiphany') : 'terminal'} size={17} />
        </span>
        <div className="studio-titles">
          <span className="studio-eyebrow"><Rubric />{eyebrow}</span>
          <b data-own>{target.title}</b>
        </div>
        <span className="studio-live" title="Updates live as the Scroll turns">
          <i className="pulse-pip" />live
        </span>
        <div className="spacer" />
        <button
          className="chip"
          onClick={() => {
            if (target.kind === 'artifact' && target.pulse) onRefreshPulse()
            setReloadNonce((n) => n + 1)
          }}
          title="Refresh this view"
        >
          Refresh
        </button>
        <button
          className={`chip studio-wide-btn ${wide ? 'lit' : ''}`}
          onClick={onToggleWide}
          title={wide ? 'Return to balanced split' : 'Widen the glass'}
        >
          {wide ? 'Split' : 'Widen'}
        </button>
        {target.kind === 'artifact' && (
          <button className="chip" onClick={() => go('/epiphany/' + encodeURIComponent(target.id))} title="Open in Epiphany">
            Epiphany
          </button>
        )}
        <button className="ghost icon-btn" onClick={onClose} aria-label="Close glass" title="Close">
          <Icon name="x" size={15} />
        </button>
      </header>
      <div className="studio-bezel">
        <div className="studio-frame">
          {target.kind === 'artifact' ? (
            <iframe
              key={`${target.id}:${artTick}:${reloadNonce}`}
              src={artifactSrc}
              title={target.title}
              sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
            />
          ) : (
            <iframe
              key={`${target.app.plugin}/${target.app.name}:${reloadNonce}`}
              ref={appFrame}
              src={`/api/plugins/${encodeURIComponent(target.app.plugin)}/apps/${encodeURIComponent(target.app.name)}`}
              title={target.title}
              sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
            />
          )}
        </div>
      </div>
    </aside>
  )
}

export function Conversation({
  conv,
  title,
  project,
  compact,
  draft,
  onStudioChange,
  onPick,
}: {
  conv: string
  title: string
  project?: string
  compact?: boolean
  /** words put in the box from outside; a new `n` puts them there again */
  draft?: { text: string; n: number }
  onStudioChange?: (open: boolean) => void
  /** on a phone the list of conversations is a sheet; this opens it */
  onPick?: () => void
}) {
  const tick = useHub((s) => s.tick.conv ?? 0)
  const choir = useHub((s) => s.choir)
  const [msgs, setMsgs] = useState<ConvMessage[] | null>(null)
  const [text, setText] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [liveStep, setLiveStep] = useState<ConvLiveState | null>(null)
  const [studio, setStudio] = useState<StudioTarget | null>(null)
  const [wideStudio, setWideStudio] = useState(false)
  const [splitPct, setSplitPct] = useState<number | null>(null)
  const [draggingSash, setDraggingSash] = useState(false)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const seen = useRef<number | null>(null)
  const [fresh, setFresh] = useState<number | null>(null)

  useEffect(() => {
    onStudioChange?.(Boolean(!compact && studio))
    return () => onStudioChange?.(false)
  }, [studio, compact, onStudioChange])

  useEffect(() => {
    let live = true
    api.conv(conv).then((m) => {
      if (!live) return
      setMsgs(m); if (m.at(-1)?.role !== 'you') setWaiting(false)
      // A reply that arrives while you watch is marked fresh: its name resolves and its deeds fan out.
      const last = m.at(-1)
      if (seen.current !== null && last && last.role === 'coordinator' && last.id > seen.current) {
        setFresh(last.id)
        // Auto-dock newly created Artifacts or MCP Apps in the Shewstone glass when in the full Voice room!
        if (!compact && last.acts?.length) {
          const acts = last.acts as ExtendedAct[]
          const appAct = acts.find((a) => a.app)
          const artAct = acts.find((a) => a.kind === 'artifact' && a.id)
          if (appAct?.app) setStudio({ kind: 'app', app: appAct.app, title: appAct.label })
          else if (artAct?.id) setStudio({ kind: 'artifact', id: artAct.id, title: artAct.label, pulse: artAct.label.toLowerCase().includes('miracle pulse') })
        }
      }
      if (seen.current === null) useHub.getState().refresh('convs') // opening it reads it
      seen.current = last?.id ?? 0
    }).catch(() => live && setMsgs([]))
    return () => { live = false }
  }, [conv, tick, compact])

  // Real-time coordinator step stream (shows active tool execution & recovers mid-turn state on reload).
  useEffect(() => {
    if (transport.demo) return
    let closed = false
    api.convStatus(conv).then((st) => {
      if (!closed && st?.active) {
        setLiveStep(st)
        setWaiting(true)
      }
    }).catch(() => {})
    const es = new EventSource(`/api/conversations/${encodeURIComponent(conv)}/stream`)
    es.addEventListener('status', (ev) => {
      if (closed) return
      try {
        const st = JSON.parse((ev as MessageEvent).data) as ConvLiveState
        if (st.active) {
          setLiveStep(st)
          setWaiting(true)
        } else {
          setLiveStep(null)
          setWaiting(false)
        }
      } catch { /* ignore */ }
    })
    return () => { closed = true; es.close() }
  }, [conv])

  // Dragging the sash resizes the docked glass smoothly.
  useEffect(() => {
    if (!draggingSash) return
    const onMove = (ev: PointerEvent) => {
      const boxEl = workspaceRef.current?.getBoundingClientRect()
      if (!boxEl || boxEl.width < 480) return
      const fromRight = ((boxEl.right - ev.clientX) / boxEl.width) * 100
      setSplitPct(Math.min(72, Math.max(32, Math.round(fromRight * 10) / 10)))
    }
    const onUp = () => setDraggingSash(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [draggingSash])

  // A Senior has no hands: watch each thing it did leave the message for the room it changed.
  useEffect(() => {
    if (fresh === null) return
    cast({ verb: 'reveal', from: `.msg[data-id="${fresh}"] .who` })
    document.querySelectorAll<HTMLElement>(`.msg[data-id="${fresh}"] .acts .chip`).forEach((chip, i) => {
      const room = chip.dataset.room
      if (room) window.setTimeout(() => cast({ verb: 'send', from: chip, to: 'rail:' + room, silent: i > 0 }), 250 + i * 160)
    })
  }, [fresh])
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs?.length, waiting, liveStep?.step])
  useEffect(() => { if (!compact) box.current?.focus() }, [conv, compact])
  useEffect(() => { if (draft) { setText(draft.text); box.current?.focus() } }, [draft?.n])

  // Speaking: a recording goes to the hub, which writes it down and posts the words as your message.
  const ear = useWhisper()
  const rec = useRef<MediaRecorder | null>(null)
  const [recording, setRecording] = useState(false)
  const [hearing, setHearing] = useState(false)
  const heard = async (audio: Blob) => {
    setHearing(true)
    try {
      const m = await api.speak(conv, audio)
      setWaiting(true)
      setMsgs((l) => ((l ?? []).some((x) => x.id === m.id) ? l : [...(l ?? []), m]))
    } catch (e) {
      const st = (e as { status?: number }).status
      useHub.getState().toast(st === 422 ? 'Nothing was heard. Try again, a little closer to the microphone.' : errText(e), st === 422 ? 'info' : 'error')
    }
    setHearing(false)
  }
  const talk = async () => {
    if (rec.current) { rec.current.stop(); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const chunks: Blob[] = []
      const r = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm') ? { mimeType: 'audio/webm' } : undefined)
      r.ondataavailable = (e) => chunks.push(e.data)
      r.onstop = () => { stream.getTracks().forEach((t) => t.stop()); rec.current = null; setRecording(false); const type = (r.mimeType || 'audio/webm').split(';')[0]; if (chunks.some((c) => c.size)) void heard(new Blob(chunks, { type })) }
      r.start(); rec.current = r; setRecording(true)
    } catch { useHub.getState().toast('The microphone is not available here.', 'error') }
  }
  useEffect(() => () => { rec.current?.stop(); window.speechSynthesis?.cancel() }, [])
  // Reading aloud: the browser's own voice says a reply, from the hub's copy of it without markdown or code.
  const canSay = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [saying, setSaying] = useState<number | null>(null)
  const say = async (m: ConvMessage) => {
    window.speechSynthesis.cancel()
    if (saying === m.id) { setSaying(null); return }
    setSaying(m.id)
    const text = (await api.speechText(conv, m.id).catch(() => null))?.text ?? m.text.replace(/```[\s\S]*?```/g, ' ').replace(/[#*`_>\[\]]/g, '')
    const u = new SpeechSynthesisUtterance(text)
    u.onend = u.onerror = () => setSaying((x) => (x === m.id ? null : x))
    window.speechSynthesis.speak(u)
  }
  const [aloud, setAloud] = useState(() => localStorage.getItem('miracle.aloud') === '1')
  // With "read replies aloud" on, an answer that arrives while you watch is spoken; yours was probably spoken too.
  useEffect(() => { if (fresh === null || !aloud || !canSay) return; const m = msgs?.find((x) => x.id === fresh); if (m) void say(m) }, [fresh])

  const isPulseOpen = studio?.kind === 'artifact' && Boolean(studio.pulse)

  const togglePulseStudio = async () => {
    if (isPulseOpen) {
      setStudio(null)
      return
    }
    const b = await attempt(() => api.pulseBrief())
    if (b?.id) setStudio({ kind: 'artifact', id: b.id, title: b.title, pulse: true })
  }

  const refreshPulseStudio = async () => {
    const b = await attempt(() => api.pulseBrief())
    if (b?.id) setStudio({ kind: 'artifact', id: b.id, title: b.title, pulse: true })
  }

  const onActClick = (a: ExtendedAct) => {
    if (!compact && a.app) {
      setStudio({ kind: 'app', app: a.app, title: a.label })
      return
    }
    if (!compact && a.kind === 'artifact' && a.id) {
      setStudio({ kind: 'artifact', id: a.id, title: a.label, pulse: a.label.toLowerCase().includes('miracle pulse') })
      return
    }
    if (a.id) {
      go((ACT_ROUTE[a.kind] ?? (() => '/altar'))(a.kind === 'plan' || a.kind === 'remembrance' ? project ?? a.id : a.id))
    }
  }

  const send = async () => {
    const t = text.trim()
    if (!t) return
    setText(''); setWaiting(true)
    // Yours appears at once; the hub's copy replaces it when the Scroll says so.
    setMsgs((m) => [...(m ?? []), { id: -Date.now(), conv, ts: new Date().toISOString(), role: 'you', text: t }])
    requestAnimationFrame(() => cast({ verb: 'send', from: '.conv:not(.compact) .composer .primary, .conv .composer .primary', to: [...document.querySelectorAll('.conv-body .msg.you')].at(-1) }))
    const r = await attempt(() => api.say(conv, t))
    if (!r) { setWaiting(false); setText(t); setMsgs((m) => (m ?? []).filter((x) => x.id >= 0)) }
  }

  const providerLabel = choir
    ? `${choirSays(choir)}${choir.reachable ? '' : ' · not answering'}`
    : ''

  const customGrid = !compact && studio && splitPct !== null
    ? { gridTemplateColumns: `minmax(300px, ${(100 - splitPct).toFixed(1)}%) 7px minmax(340px, ${splitPct.toFixed(1)}%)` }
    : undefined

  return (
    <div
      ref={workspaceRef}
      style={customGrid}
      className={`conv-workspace ${!compact && studio ? 'has-studio' : ''} ${wideStudio ? 'wide-studio' : ''} ${draggingSash ? 'resizing' : ''}`}
    >
      <section className={`conv ${compact ? 'compact' : ''}`}>
        {!compact && (
          <header className="conv-head">
            {onPick ? <button className="conv-pick" onClick={onPick} aria-label="Choose who to talk to"><h2>{title}</h2><Icon name="down" size={16} /></button> : <h2>{title}</h2>}
            {project && <a className="chip" {...linkProps('/labors/' + project + '/plan')}><Icon name="ladder" size={13} /> the plan</a>}
            <button
              className={`chip pulse-btn ${isPulseOpen ? 'lit' : ''}`}
              aria-pressed={isPulseOpen}
              onClick={() => void togglePulseStudio()}
              title={isPulseOpen ? 'Close the Pulse observatory glass' : 'Open the self-feeding Pulse observatory beside this conversation'}
            >
              <i className="pulse-pip" />
              Pulse
            </button>
            <div className="spacer" />
            {canSay && <button className={`chip aloud ${aloud ? 'on' : ''}`} role="switch" aria-checked={aloud} title="Have this browser read each new reply aloud" onClick={() => { const on = !aloud; setAloud(on); localStorage.setItem('miracle.aloud', on ? '1' : '0'); if (!on) { window.speechSynthesis.cancel(); setSaying(null) } }}><Icon name="sound" size={13} />{aloud ? 'Reading replies aloud' : 'Read replies aloud'}</button>}
            <small className="dim">{providerLabel ? `speaks through ${providerLabel}` : ''}</small>
          </header>
        )}
        <div className="conv-body">
          {msgs && !msgs.length && <Empty title={conv === 'voice' ? 'Say anything.' : 'Ask your Senior.'} script="speak and it is heard"
            acts={(conv === 'voice' ? ['What needs me today?', 'Show this machine’s GPU & workspace vitals', 'Open Miracle Pulse'] : ['Interview me and draft a plan', 'Which rung is ready next?', 'Why is anything blocked?']).map((s) => <button key={s} className="chip" data-wakes onClick={() => { setText(s); box.current?.focus() }}>{s}</button>)}>
            {conv === 'voice' ? 'A half-formed thought is enough. The Voice remembers your preferences, calls your instruments, and opens live pages beside your words.' : 'It plans, briefs errands and brings you decisions. It never edits code itself.'}
          </Empty>}
          {msgs?.map((m) => (
            <div key={m.id} data-id={m.id} className={`msg ${m.role} ${m.id === fresh ? 'fresh' : ''}`}>
              {m.role === 'coordinator' && <span className="who">{title}</span>}
              <Md src={m.text} />
              {m.acts && m.acts.length > 0 && (
                <div className="acts">{(m.acts as ExtendedAct[]).map((a, i) => (
                  <button
                    key={i}
                    className={`chip ${a.app || a.kind === 'artifact' ? 'studio-chip' : ''}`}
                    data-room={a.app ? 'plugins' : (ACT_ROOM[a.kind] ?? 'labors')}
                    data-entity={a.id && (a.kind === 'errand' || a.kind === 'note' || a.kind === 'artifact') ? `${a.kind}:${a.id}` : undefined}
                    title={a.app ? `Open ${a.app.plugin} instrument beside this chat` : (a.kind === 'artifact' ? 'Open this artifact beside this chat' : undefined)}
                    onClick={() => onActClick(a)}
                  >
                    <Icon name={a.app ? 'terminal' : (ACT_ROOM[a.kind] ?? 'labors')} size={13} />
                    {a.label}
                    {(a.app || a.kind === 'artifact') && !compact ? <em className="studio-tag">glass</em> : null}
                  </button>
                ))}</div>
              )}
              <time>{m.spoken && <span className="spoken" title="You said this aloud, and the hub wrote it down"><Icon name="mic" size={11} /> spoken · </span>}{ago(m.ts)}{m.role === 'coordinator' && canSay && m.id > 0 && <button className={`say ${saying === m.id ? 'on' : ''}`} aria-pressed={saying === m.id} title={saying === m.id ? 'Stop reading' : 'Read this aloud'} aria-label={saying === m.id ? 'Stop reading' : 'Read this aloud'} onClick={() => void say(m)}><Icon name={saying === m.id ? 'x' : 'sound'} size={12} /></button>}</time>
            </div>
          ))}
          {hearing && <div className="msg you hearing"><Icon name="mic" size={14} /> Writing down what you said…</div>}
          {(waiting || liveStep?.active) && (
            <div className="msg coordinator thinking">
              <Eye busy queue={0} size={34} label="thinking" />
              <div className="thinking-detail">
                <span>{liveStep?.step || `${title} is considering…`}</span>
                {liveStep?.round && liveStep.maxRounds ? (
                  <small className="dim">step {liveStep.round} of {liveStep.maxRounds}</small>
                ) : null}
                {liveStep?.acts && liveStep.acts.length > 0 && (
                  <div className="acts live-acts">
                    {liveStep.acts.slice(-4).map((a, i) => (
                      <span key={i} className="chip dim"><Icon name={a.app ? 'terminal' : (ACT_ROOM[a.kind] ?? 'labors')} size={12} />{a.label}</span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          <div ref={end} />
        </div>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send() }}>
          {/* What you are saying, echoed in the script above the line as you say it. */}
          {text.trim() && <Script text={text.replace(/\s+/g, ' ').slice(-64)} size={13} className="echo" />}
          <textarea ref={box} rows={1} value={text} placeholder={conv === 'voice' ? 'Speak to the Voice…' : `Speak to ${title}…`}
            onChange={(e) => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 220) + 'px' }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
          {ear?.available && <button type="button" className={`icon-btn talk ${recording ? 'on' : ''}`} disabled={hearing} aria-pressed={recording} title={recording ? 'Stop, and send what you said' : 'Say it instead of typing it'} aria-label={recording ? 'Stop recording and send' : 'Speak'} onClick={() => void talk()}><Icon name="mic" size={18} /></button>}
          <button className="primary icon-btn" data-wakes disabled={!text.trim()} aria-label="Send"><Icon name="send" size={18} /></button>
        </form>
      </section>
      {!compact && studio && (
        <>
          <div
            className="studio-sash"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize the glass"
            onPointerDown={(e) => { e.preventDefault(); setDraggingSash(true) }}
            onDoubleClick={() => setSplitPct(null)}
          />
          <StudioPane
            target={studio}
            wide={wideStudio}
            onToggleWide={() => { setSplitPct(null); setWideStudio((w) => !w) }}
            onRefreshPulse={() => void refreshPulseStudio()}
            onClose={() => setStudio(null)}
          />
        </>
      )}
    </div>
  )
}
