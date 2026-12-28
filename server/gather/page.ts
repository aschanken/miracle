// The page a gathering becomes. Laid out by code, never by the model: every word the model or a source wrote is
// escaped, and the only markup is what this file adds. No scripts, no outside requests.
import type { Gathered } from './index.ts'

const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** Bold, italics, code and [n] citations inside one line of already-escaped text. */
function inline(text: string, max: number): string {
  return esc(text.replace(/(\d)\]\s*\[(?=\d)/g, '$1, '))
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\]/g, (whole, list: string) => {
      const ns = list.split(',').map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= max)
      return ns.length ? `<sup>${ns.map((n) => `<a href="#s${n}">${n}</a>`).join(' ')}</sup>` : whole
    })
}

/** The little markdown a model writes in a paragraph or two: paragraphs, lists, a sub-heading. */
export function prose(md: string, max: number): string {
  const out: string[] = []
  let list: string[] = []
  let ordered = false
  let para: string[] = []
  const flush = () => {
    if (para.length) { out.push(`<p>${inline(para.join(' '), max)}</p>`); para = [] }
    if (list.length) { out.push(`<${ordered ? 'ol' : 'ul'}>${list.map((l) => `<li>${inline(l, max)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); list = [] }
  }
  for (const raw of md.split('\n')) {
    const line = raw.trim()
    const item = line.match(/^(?:[-*•]|(\d+)[.)])\s+(.*)$/)
    if (!line) flush()
    else if (/^#{1,6}\s/.test(line)) { flush(); out.push(`<h3>${inline(line.replace(/^#+\s*/, ''), max)}</h3>`) }
    else if (item) { if (para.length) flush(); if (!list.length) ordered = !!item[1]; list.push(item[2]) }
    else { if (list.length) flush(); para.push(line) }
  }
  flush()
  return out.join('\n')
}

/** A seeded random stream from the title: the same topic always wears the same look and mark. */
function rng(seed: string): () => number {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0; return ((h ^= h >>> 16) >>> 0) / 4294967296 }
}

// Gathered pages are artifacts, not Miracle's chrome: each topic gets one of these looks (the owner, 2026-12-16:
// "interesting, intuitively crafted ... cool and fun; not linked to the gothic aesthetic"). Every look keeps
// body text 16px or more and AA contrast; --a is the text-safe accent, --a2 and --a3 are for shapes only.
interface Look {
  name: string
  vars: string
  css: string
  label: (i: number) => string
  mark: (r: () => number) => string
}

const svg = (body: string) => `<svg class="mark" viewBox="0 0 120 120" aria-hidden="true">${body}</svg>`
const f = (n: number) => n.toFixed(1)

const LOOKS: Look[] = [
  {
    name: 'swiss',
    vars: '--bg:#fbfbf8;--fg:#111;--dim:#5c5c58;--a:#d7201a;--a2:#d7201a;--a3:#111;--line:#111;--card:#fff;--body:"Helvetica Neue",Helvetica,Arial,system-ui,sans-serif;--head:"Helvetica Neue",Helvetica,Arial,system-ui,sans-serif;--mono:Menlo,ui-monospace,monospace',
    css: 'h1{font-weight:800;letter-spacing:-.035em;font-size:clamp(38px,8vw,68px);line-height:.95}header{border-bottom:8px solid var(--fg)}h2{font-weight:700;letter-spacing:-.02em}h2 small{font:800 2.6rem/1 var(--head);color:var(--a);letter-spacing:-.04em}.box{border:0;border-top:4px solid var(--fg);background:none;border-radius:0;padding:18px 0}.lede{font-weight:500}',
    label: (i) => String(i + 1).padStart(2, '0'),
    mark: (r) => { let b = ''; for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const on = r() > .55; b += `<rect x="${8 + x * 27}" y="${8 + y * 27}" width="23" height="23" fill="${on ? 'var(--a2)' : 'var(--fg)'}" opacity="${on ? 1 : f(.08 + r() * .2)}"/>` } return svg(b) },
  },
  {
    name: 'risograph',
    vars: '--bg:#f6efe3;--fg:#2b2233;--dim:#6b5f70;--a:#c0136f;--a2:#ff48b0;--a3:#00a99d;--line:#2b223333;--card:#ffe3f1;--body:"Avenir Next",Avenir,"Segoe UI",system-ui,sans-serif;--head:Futura,"Avenir Next","Century Gothic",system-ui,sans-serif;--mono:Menlo,ui-monospace,monospace',
    css: 'h1{font-weight:800;text-transform:uppercase;letter-spacing:.01em;text-shadow:3px 2px 0 var(--a3),-2px -1px 0 var(--a2)}h2{font-weight:700;text-transform:uppercase;letter-spacing:.02em}h2 small{background:#00786f;color:#fff;padding:5px 9px;border-radius:99px}.box{border:0;background:var(--card);box-shadow:6px 6px 0 var(--a3);border-radius:4px}',
    label: (i) => `Part ${i + 1}`,
    mark: (r) => svg(`<circle cx="${f(48 + r() * 8)}" cy="${f(52 + r() * 8)}" r="38" fill="#ff48b0" opacity=".85" style="mix-blend-mode:multiply"/><circle cx="${f(70 + r() * 8)}" cy="${f(66 + r() * 8)}" r="34" fill="#00a99d" opacity=".8" style="mix-blend-mode:multiply"/>`),
  },
  {
    name: 'terminal',
    vars: '--bg:#0c120e;--fg:#c9f5d3;--dim:#7fa88a;--a:#3cff8f;--a2:#3cff8f;--a3:#ffcc4d;--line:#2a4a35;--card:#101a14;--body:Menlo,"SF Mono",Consolas,"DejaVu Sans Mono",ui-monospace,monospace;--head:Menlo,"SF Mono",Consolas,ui-monospace,monospace;--mono:Menlo,ui-monospace,monospace',
    css: 'html{font-size:16px}h1{font-weight:700;font-size:clamp(24px,5vw,36px);color:var(--a)}h1::before{content:"$ ";color:var(--dim)}h1::after{content:"▍";margin-left:.1em;animation:blink 1.1s steps(1) infinite}@keyframes blink{50%{opacity:0}}@media (prefers-reduced-motion:reduce){h1::after{animation:none}}h2{font-size:1.2rem;color:var(--a)}h2 small{color:var(--dim)}.box{border:1px dashed var(--a);background:var(--card);border-radius:0}.box li::before{content:">";color:var(--a3)}nav li::before{color:var(--a3)}',
    label: (i) => `[${String(i + 1).padStart(2, '0')}]`,
    mark: (r) => { let b = ''; for (let i = 0; i < 10; i++) { const w = 12 + r() * 90; b += `<rect x="8" y="${f(8 + i * 10.5)}" width="${f(w)}" height="6" fill="var(--a2)" opacity="${f(.35 + r() * .65)}"/>` } return svg(b) },
  },
  {
    name: 'field-guide',
    vars: '--bg:#f3ecd8;--fg:#2f2a1f;--dim:#6d6450;--a:#9a3f22;--a2:#5b6b3a;--a3:#c9a227;--line:#2f2a1f40;--card:#fbf6e8;--body:Charter,"Iowan Old Style","Palatino Linotype",Georgia,serif;--head:"Iowan Old Style",Charter,Georgia,serif;--mono:Menlo,ui-monospace,monospace',
    css: 'h1{font-weight:700;font-variant:small-caps;letter-spacing:.04em}h2{font-variant:small-caps;letter-spacing:.03em}h2 small{font-style:italic;color:var(--a2);font-family:var(--body);font-size:14px;letter-spacing:.02em}.box{background:var(--card);border:1.5px solid var(--a2);border-radius:2px;box-shadow:0 1px 0 var(--line)}.lede{font-style:italic}nav{border-top-style:solid;border-bottom-style:solid}',
    label: (i) => `Plate ${i + 1}`,
    mark: (r) => { let b = ''; const cx = 60 + r() * 6, cy = 60 + r() * 6; for (let k = 0; k < 7; k++) { const rx = 10 + k * 7 + r() * 3, ry = rx * (.7 + r() * .25); b += `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" transform="rotate(${f(r() * 40 - 20)} 60 60)" fill="none" stroke="${k % 3 ? 'var(--a2)' : 'var(--a)'}" stroke-width="1.4"/>` } return svg(b) },
  },
  {
    name: 'blueprint',
    vars: '--bg:#0f3b6e;--fg:#eef6ff;--dim:#a9c8ea;--a:#8fdcff;--a2:#8fdcff;--a3:#ffffff;--line:#8fdcff55;--card:#0f3b6ecc;--body:"Avenir Next","Segoe UI",system-ui,sans-serif;--head:"Avenir Next Condensed","Arial Narrow","Avenir Next",system-ui,sans-serif;--mono:Menlo,ui-monospace,monospace',
    css: 'html{background-image:linear-gradient(#ffffff10 1px,transparent 1px),linear-gradient(90deg,#ffffff10 1px,transparent 1px),linear-gradient(#ffffff08 1px,transparent 1px),linear-gradient(90deg,#ffffff08 1px,transparent 1px);background-size:100px 100px,100px 100px,20px 20px,20px 20px}h1{font-weight:600;text-transform:uppercase;letter-spacing:.06em}h2{text-transform:uppercase;letter-spacing:.05em;font-weight:600}.box{border:1px solid var(--a);background:var(--card);border-radius:0}.box::after{content:"";position:absolute;inset:-6px;border:1px solid var(--line);pointer-events:none}',
    label: (i) => `DETAIL ${String.fromCharCode(65 + (i % 26))}`,
    mark: (r) => { const rr = 26 + r() * 14; return svg(`<g fill="none" stroke="var(--a2)" stroke-width="1.2"><circle cx="60" cy="60" r="${f(rr)}"/><circle cx="60" cy="60" r="${f(rr * .45)}" stroke-dasharray="3 3"/><path d="M60 4V116M4 60H116"/><path d="M${f(60 - rr)} 108H${f(60 + rr)}M${f(60 - rr)} 103v10M${f(60 + rr)} 103v10"/></g>`) },
  },
  {
    name: 'magazine',
    vars: '--bg:#ffffff;--fg:#141414;--dim:#5d5d5d;--a:#0040e0;--a2:#0040e0;--a3:#ffd23f;--line:#14141426;--card:#f4f6ff;--body:Georgia,"Iowan Old Style",serif;--head:Didot,"Bodoni 72","Bodoni MT","Playfair Display",Georgia,serif;--mono:Menlo,ui-monospace,monospace',
    css: 'h1{font-weight:700;font-size:clamp(40px,8vw,72px);line-height:.95;letter-spacing:-.01em}.lede{font-size:1.3rem}.lede::first-letter{font:700 3.6em/.8 var(--head);float:left;padding:.05em .08em 0 0;color:var(--a)}h2{font-size:1.9rem;font-weight:700}h2 small{font:600 12px/1 var(--body);letter-spacing:.18em;text-transform:uppercase}.box{border:0;border-left:6px solid var(--a);background:var(--card);border-radius:0}.box h2{font-style:italic}',
    label: (i) => `Chapter ${i + 1}`,
    mark: (r) => svg(`<rect x="10" y="10" width="100" height="100" fill="var(--a2)"/><rect x="${f(20 + r() * 40)}" y="${f(20 + r() * 40)}" width="40" height="40" fill="var(--a3)"/>`),
  },
  {
    name: 'bauhaus',
    vars: '--bg:#f2ede4;--fg:#1d1d1b;--dim:#5a574f;--a:#b81d16;--a2:#d7261e;--a3:#1f4e9e;--line:#1d1d1b;--card:#fff;--body:Futura,"Century Gothic","Avenir Next",system-ui,sans-serif;--head:Futura,"Century Gothic","Avenir Next",system-ui,sans-serif;--mono:Menlo,ui-monospace,monospace',
    css: 'h1{font-weight:800;text-transform:uppercase;letter-spacing:.02em}h2{font-weight:700;text-transform:uppercase}h2 small{display:grid;place-items:center;width:2.4em;height:2.4em;border-radius:50%;background:var(--a3);color:#fff;font-size:14px;letter-spacing:0}.box{border:3px solid var(--fg);background:var(--card);border-radius:0;box-shadow:10px 10px 0 #f2b705}nav li::before{color:var(--a3)}',
    label: (i) => String(i + 1),
    mark: (r) => { const o = Math.floor(r() * 3); const shapes = ['<circle cx="38" cy="40" r="28" fill="var(--a2)"/>', '<rect x="62" y="14" width="46" height="46" fill="var(--a3)"/>', '<path d="M18 108L48 58L78 108Z" fill="#f2b705"/>']; return svg(shapes.slice(o).concat(shapes.slice(0, o)).join('') + `<rect x="70" y="${f(70 + r() * 20)}" width="40" height="8" fill="var(--fg)"/>`) },
  },
  {
    name: 'pastel-ui',
    vars: '--bg:#f6f3ff;--fg:#25233a;--dim:#5f5b78;--a:#5636d6;--a2:#a78bfa;--a3:#5eead4;--line:#25233a1f;--card:#ffffffcc;--body:system-ui,"Segoe UI","Avenir Next",sans-serif;--head:"Avenir Next",system-ui,"Segoe UI",sans-serif;--mono:Menlo,ui-monospace,monospace',
    css: 'html{background:linear-gradient(160deg,#f6f3ff 0%,#eefbf7 55%,#fff4ec 100%) fixed}h1{font-weight:700;letter-spacing:-.02em}h2{font-weight:700;letter-spacing:-.01em}h2 small{background:#ede8ff;padding:5px 10px;border-radius:99px;letter-spacing:.06em}.box{border:1px solid #fff;background:var(--card);border-radius:22px;box-shadow:0 10px 30px #5636d61a}header{border-bottom:0}',
    label: (i) => `Step ${i + 1}`,
    mark: (r) => svg(`<defs><radialGradient id="g1"><stop offset="0" stop-color="#a78bfa"/><stop offset="1" stop-color="#a78bfa" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#5eead4"/><stop offset="1" stop-color="#5eead4" stop-opacity="0"/></radialGradient></defs><circle cx="${f(45 + r() * 10)}" cy="50" r="44" fill="url(#g1)"/><circle cx="${f(70 + r() * 10)}" cy="72" r="40" fill="url(#g2)"/>`),
  },
]

/** The names of the looks a gathered page can wear. */
export const GATHER_LOOKS = LOOKS.map((l) => l.name)

const BASE = `
*{box-sizing:border-box}
html{background:var(--bg);color:var(--fg);font:18px/1.65 var(--body);-webkit-text-size-adjust:100%}
body{margin:0;padding:0 20px 80px}
main{max-width:740px;margin:0 auto}
header{padding:56px 0 28px;border-bottom:1px solid var(--line);display:grid;grid-template-columns:1fr auto;gap:24px;align-items:end}
.eyebrow{font:600 12px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:var(--a);margin:0 0 18px}
h1{font:600 clamp(30px,6vw,50px)/1.08 var(--head);margin:0;text-wrap:balance}
.mark{width:104px;height:104px;display:block}
.lede{font-size:1.2rem;line-height:1.55;margin:30px 0 8px;text-wrap:pretty}
nav{margin:26px 0 0;padding:14px 0;border-top:1px dashed var(--line);border-bottom:1px dashed var(--line)}
nav ol{margin:0;padding:0;list-style:none;counter-reset:q}
nav li{counter-increment:q;padding:3px 0 3px 2.4em;position:relative}
nav li::before{content:counter(q,decimal-leading-zero);position:absolute;left:0;width:1.9em;text-align:right;color:var(--a);font:600 .8rem/2.1 var(--mono)}
a{color:inherit;text-decoration-color:var(--a);text-decoration-thickness:2px;text-underline-offset:.18em}
a:hover{color:var(--a)}
nav a{text-decoration:none}nav a:hover{text-decoration:underline}
section{padding-top:40px}
h2{font:600 1.55rem/1.22 var(--head);margin:0 0 12px;text-wrap:balance}
h2 small{display:block;width:max-content;font:600 12px/1 var(--mono);letter-spacing:.12em;color:var(--a);margin-bottom:10px}
h3{font:700 1.02rem/1.4 var(--head);margin:18px 0 6px}
p{margin:0 0 14px;text-wrap:pretty}ul,ol{padding-left:1.3em;margin:0 0 14px}li{margin:4px 0}
code{font:.86em var(--mono);background:color-mix(in srgb,var(--fg) 9%,transparent);padding:.1em .35em;border-radius:4px}
sup{font:700 .62em/1 var(--mono);margin-left:1px}
sup a{color:var(--a);text-decoration:none;padding:0 1px}sup a:hover{text-decoration:underline}
.box{margin-top:44px;padding:22px 24px;border:1px solid var(--line);background:var(--card);border-radius:12px;position:relative}
.box h2{font-size:1.2rem}.box ul{list-style:none;padding:0;margin:0}
.box li{padding:7px 0 7px 1.6em;position:relative}.box li::before{content:"✦";position:absolute;left:0;color:var(--a);font-size:.85em;top:.7em}
.threads li::before{content:"→"}
.sources ol{list-style:none;padding:0;margin:0;font-size:.92rem;line-height:1.45}
.sources li{display:grid;grid-template-columns:2.2em 1fr;gap:0 6px;padding:8px 0;border-top:1px solid var(--line);scroll-margin-top:16px}
.sources li:target{background:color-mix(in srgb,var(--a) 12%,transparent)}
.sources .n{color:var(--a);font:700 .8rem/1.9 var(--mono);text-align:right}
.sources small{display:block;color:var(--dim)}
.none{color:var(--dim);font-style:italic}
footer{margin-top:48px;padding-top:16px;border-top:1px solid var(--line);color:var(--dim);font:13px/1.6 var(--mono)}
@media (max-width:560px){html{font-size:17px}header{grid-template-columns:1fr;padding-top:36px}.mark{width:76px;height:76px;order:-1}.box{padding:18px}}
@media print{html{background:#fff!important;color:#111}.box{background:#fff;box-shadow:none}a{color:#111}}
`

export function renderPage(g: Gathered, lookName?: string): string {
  const max = g.sources.length
  const r = rng(`look:${g.title}`)
  const picked = LOOKS[Math.floor(r() * LOOKS.length)]
  const look = LOOKS.find((l) => l.name === lookName) ?? picked
  const safeUrl = (u?: string) => (u && /^https?:\/\//i.test(u) ? esc(u) : '')
  const when = new Date(g.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(g.title)}</title><style>:root{${look.vars}}${BASE}${look.css}</style></head>
<body class="look-${look.name}"><main>
<header><div><p class="eyebrow">Gathered · ${esc(when)}</p><h1>${esc(g.title)}</h1></div>${look.mark(r)}</header>
${g.lede ? `<p class="lede">${inline(g.lede, max)}</p>` : ''}
<nav aria-label="Questions"><ol>${g.sections.map((s, i) => `<li><a href="#q${i + 1}">${esc(s.question)}</a></li>`).join('')}</ol></nav>
${g.surprises.length ? `<div class="box"><h2>What you might not expect</h2><ul>${g.surprises.map((s) => `<li>${inline(s, max)}</li>`).join('')}</ul></div>` : ''}
${g.sections.map((s, i) => `<section id="q${i + 1}"><h2><small>${esc(look.label(i))}</small>${esc(s.question)}</h2>\n${prose(s.body, max)}</section>`).join('\n')}
${g.threads.length ? `<div class="box threads"><h2>Threads worth pulling next</h2><ul>${g.threads.map((s) => `<li>${inline(s, max)}</li>`).join('')}</ul></div>` : ''}
<section class="sources"><h2><small>Sources</small>Where this came from</h2>
${max ? `<ol>${g.sources.map((s) => { const u = safeUrl(s.url); return `<li id="s${s.n}"><span class="n">${s.n}</span><span>${u ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>` : esc(s.title)}<small>${esc(s.where ?? s.kind)}</small></span></li>` }).join('')}</ol>` : '<p class="none">No source could be reached, so this page rests on the note alone. Treat it as a sketch.</p>'}
</section>
<footer>Assembled by Miracle on ${esc(when)} with ${esc(g.model)}. A machine wrote this from the sources above: follow the numbers before you rely on a claim.</footer>
</main></body></html>`
}

/** The look a gathered page wears, chosen from its title, recorded as the artifact's theme. */
export function lookOf(title: string): string {
  return LOOKS[Math.floor(rng(`look:${title}`)() * LOOKS.length)].name
}
