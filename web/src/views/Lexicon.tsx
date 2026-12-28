// The Lexicon: every name in Miracle said plainly, with its sigil, and a way to go there.
// Also where you set how Miracle behaves for you: plain names, the rites, the bell.
import { useEffect, useState } from 'react'
import { cast } from '../aether'
import { KIND_TITLE, MOD, TERMS, type Term } from '../lexicon'
import { usePrefs } from '../prefs'
import { go, linkProps, useHash } from '../router'
import { plain } from '../skin'
import { PageHead } from '../shell'
import { Icon, Sigil } from '../sigils'
import { SIGNS } from '../signs'
import { armSigns, SignGlyph } from '../signing'

const KEYS: [string, string][] = [
  [`${MOD} K`, 'The invocation: say what you want, from anywhere'],
  ['g', 'The compass: then a room\'s letter takes you there'],
  ['c', 'Begin a new note'],
  ['s', 'Unroll the Scroll (the activity log)'],
  ['/', 'Search the library'],
  ['[  ]', 'In a book: the one before or after it on the shelf. Esc puts it back'],
  ['r  f  t', 'In a book: tie a ribbon, find a word, go to the top'],
  ['← →', 'In the Stacks: walk along a shelf; ↑ ↓ change shelf, Enter opens'],
  ['?', 'This Lexicon'],
  ['1 to 4', 'On the Altar: answer the first petition'],
  ['hold', 'Anything that cannot be undone: press and keep holding'],
  ['hold D', 'Trace a sign with the pointer and let go to cast it'],
  ['Shift', 'Hold it to read every Miracle word on the page plainly'],
  ['j  k', 'On a plan: walk the rungs. Enter opens one, n finds the next ready, m calls the Senior'],
  ['drag', 'On a plan: pull the diamond at a rung\'s right end onto a spec square to claim it'],
]

export function Lexicon() {
  const prefs = usePrefs()
  const [q, setQ] = useState('')
  const lit = useHash()
  useEffect(() => { if (lit) requestAnimationFrame(() => document.getElementById('lex-' + lit)?.scrollIntoView({ block: 'center' })) }, [lit])
  const match = (t: Term) => !q || (t.name + ' ' + t.plain + ' ' + t.what).toLowerCase().includes(q.toLowerCase())
  return (
    <div className="page lexicon">
      <PageHead icon="lexicon" title="Lexicon" sub="Every name here stands for something ordinary. This is the whole list." term={undefined}>
        <button onClick={() => { go('/altar'); prefs.tour(true) }}><Icon name="compass" size={15} /> Walk the initiation</button>
      </PageHead>

      <section className="manner plaque">
        {!plain && <label className="manner-row">
          <button role="switch" aria-checked={prefs.plain} className={`switch ${prefs.plain ? 'on' : ''}`} onClick={() => { cast({ verb: 'turn' }); prefs.setPlain(!prefs.plain) }}><i /></button>
          <div><b>Plain speech</b><small>Show the ordinary word beside each name. Turn it off once you know them.</small></div>
        </label>}
        <a className="manner-row manner-look" {...linkProps('/settings/look')}>
          <Icon name="settings" size={20} />
          <div><b>Look</b><small>{plain ? 'You are using the plain look. Miracle’s own look, with its own names, is one press away.' : 'Prefer ordinary names and a clean face? There is a plain look.'}</small></div>
        </a>
        <label className="manner-row">
          <button role="switch" aria-checked={prefs.rite === 'full'} className={`switch ${prefs.rite === 'full' ? 'on' : ''}`} onClick={() => { prefs.setRite(prefs.rite === 'full' ? 'quiet' : 'full'); cast({ verb: 'turn' }) }}><i /></button>
          <div><b>Full rites</b><small>Sigils, embers in flight and the darkening seal. Off keeps only a brief flare where things land.</small></div>
        </label>
        <label className="manner-row">
          <button role="switch" aria-checked={prefs.sound} className={`switch ${prefs.sound ? 'on' : ''}`} onClick={() => { prefs.setSound(!prefs.sound); cast({ verb: 'turn' }) }}><i /></button>
          <div><b>The bell</b><small>Quiet sounds when a spell leaves, lands or is sealed.</small></div>
        </label>
      </section>

      <div className="lib-search lex-search"><Icon name="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a name, or the plain word for it" aria-label="Filter the Lexicon" /></div>

      {(Object.keys(KIND_TITLE) as Term['kind'][]).map((kind) => {
        const list = TERMS.filter((t) => t.kind === kind && match(t))
        if (!list.length) return null
        return (
          <section key={kind}>
            <h2 className="rule">{plain ? <span>{KIND_TITLE[kind][1]}</span> : <><span>{KIND_TITLE[kind][0]}</span><small>{KIND_TITLE[kind][1]}</small></>}</h2>
            <div className="lex-grid">
              {list.map((t) => (
                <article key={t.id} id={'lex-' + t.id} className={`lex plaque ${lit === t.id ? 'lit' : ''}`}>
                  <Sigil name={t.name} size={54} />
                  <div>
                    <h3>{plain ? <><span data-own>{t.plain}</span><span className="plain-tag always" data-own>{t.name} in Miracle’s own look</span></> : <>{t.name}<span className="plain-tag always">{t.plain}</span></>}{t.key && <kbd title={`g then ${t.key}`}>g {t.key}</kbd>}</h3>
                    <p>{t.what}</p>
                    {t.to && <button className="chip" onClick={() => { cast({ verb: 'send', sigil: t.name, to: t.kind === 'room' ? 'rail:' + t.id : undefined }); go(t.to!) }}>{t.icon && <Icon name={t.icon} size={12} />}take me there</button>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )
      })}

      {!q && (
        <section id="lex-signs">
          <h2 className="rule"><span>Signs</span><small>Spells you cast by tracing them</small><button className="chip" onClick={armSigns}><Icon name="sign" size={12} />try one now</button></h2>
          <p className="dim signs-lede">Hold <kbd>D</kbd> and move the pointer: a thread follows your hand. Draw one of these figures anywhere, let go, and it is done. Each begins at its point. A stroke that is no sign falls slack and nothing happens.</p>
          <ul className="signs-grid">
            {SIGNS.map((sg) => <li key={sg.id} className="plaque"><SignGlyph sign={sg} size={46} /><div><b>{sg.name}</b><small>{sg.how}</small></div></li>)}
          </ul>
        </section>
      )}
      {!q && (
        <section>
          <h2 className="rule"><span>Keys and gestures</span><small>Faster ways to do the same things</small></h2>
          <dl className="keys plaque">{KEYS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
        </section>
      )}
    </div>
  )
}
