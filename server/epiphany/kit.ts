// The kit: a page laid out by the hub from blocks a model names.
//
// Writing a whole HTML page is the hardest thing asked of a small local model, and the least reliable: one
// unclosed tag and the page is blank. Here the model says WHAT to show (a stat, a table, a chart, a form) and
// this file decides HOW: every word it was given is escaped, every chart is drawn here as SVG, and the only
// scripts are the two constants at the bottom. So a composed page cannot be broken by its author, is safe to
// build from text found outside the hub, and reads the same at 360px as on a desk.
//
// Looks follow the owner's rule for artifacts (2026-12-16): legible first, then its own look, never Miracle's.

export const esc = (t: unknown): string => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

// ── Looks ────────────────────────────────────────────────────────────────────
export interface Look {
  name: string
  paper: string
  card: string
  ink: string
  muted: string
  line: string
  accent: string
  /** text set on the accent colour (buttons, flags) */
  onAccent: string
  accent2: string
  /** chart series, in order */
  series: string[]
  body: string
  head: string
  mono: string
  radius: string
  /** what makes this look itself, beyond colour */
  css: string
}

const SANS = '"Avenir Next", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif'
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'

export const KIT_LOOKS: readonly Look[] = [
  {
    name: 'swiss', paper: '#ffffff', card: '#f3f3f1', ink: '#111111', muted: '#555555', line: '#111111', accent: '#d42b1e', onAccent: '#ffffff', accent2: '#1d4ed8',
    series: ['#d42b1e', '#111111', '#1d4ed8', '#7a7a7a', '#a66f00'],
    body: '"Helvetica Neue", Helvetica, Arial, sans-serif', head: '"Helvetica Neue", Helvetica, Arial, sans-serif', mono: MONO, radius: '0',
    css: 'h1{font-weight:800;letter-spacing:-.035em;text-transform:none;border-top:10px solid var(--accent);padding-top:.5rem}h2{letter-spacing:-.02em;border-top:2px solid var(--ink);padding-top:.4rem}.card{border:0;border-top:2px solid var(--ink);background:transparent;padding-left:0;padding-right:0}.stat .v{font-weight:800;letter-spacing:-.04em;font-size:clamp(2.2rem,7vw,3.6rem)}',
  },
  {
    name: 'risograph', paper: '#fbf3e4', card: '#fffaf0', ink: '#1f1b2e', muted: '#5a5368', line: '#1f1b2e', accent: '#c2255c', onAccent: '#ffffff', accent2: '#0b7a75',
    series: ['#c2255c', '#0b7a75', '#b07a00', '#3b5bdb', '#1f1b2e'],
    body: SANS, head: 'Futura, "Century Gothic", "Avenir Next", sans-serif', mono: MONO, radius: '12px',
    css: 'h1{color:var(--accent);text-shadow:3px 3px 0 color-mix(in srgb,var(--accent2) 55%,transparent);font-weight:800}.card{border:2px solid var(--ink);box-shadow:5px 5px 0 var(--accent2)}.callout{box-shadow:5px 5px 0 var(--accent)}button{box-shadow:3px 3px 0 var(--ink)}',
  },
  {
    name: 'terminal', paper: '#0b0f0c', card: '#101712', ink: '#c9f7d3', muted: '#86b894', line: '#2c4a35', accent: '#5dfc8a', onAccent: '#06210f', accent2: '#ffc857',
    series: ['#5dfc8a', '#ffc857', '#6ec5ff', '#ff7b9c', '#c9f7d3'],
    body: MONO, head: MONO, mono: MONO, radius: '0',
    css: 'body{font-size:16px}h1::before{content:"> ";color:var(--accent)}h1::after{content:"_";color:var(--accent);animation:blink 1.1s steps(1) infinite}h2::before{content:"## ";color:var(--muted)}.card{border:1px solid var(--line)}th{color:var(--accent)}@keyframes blink{50%{opacity:0}}@media (prefers-reduced-motion:reduce){h1::after{animation:none}}',
  },
  {
    name: 'field-guide', paper: '#f6f1e3', card: '#fbf8ef', ink: '#2b2a22', muted: '#5f5b4a', line: '#b8ae90', accent: '#55631f', onAccent: '#ffffff', accent2: '#9a3f1b',
    series: ['#55631f', '#9a3f1b', '#2f6f73', '#b0892b', '#5f5b4a'],
    body: '"Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif', head: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif', mono: MONO, radius: '4px',
    css: 'h1{font-style:italic;font-weight:600}h2{font-variant:small-caps;letter-spacing:.06em;border-bottom:1px solid var(--line);padding-bottom:.2rem}.card{border:1px solid var(--line);outline:1px solid var(--line);outline-offset:3px}.label{font-variant:small-caps;letter-spacing:.08em;text-transform:none}',
  },
  {
    name: 'blueprint', paper: '#0f2f5f', card: '#143a73', ink: '#eef6ff', muted: '#b4cdea', line: '#5d8fce', accent: '#8be9ff', onAccent: '#06223f', accent2: '#ffd166',
    series: ['#8be9ff', '#ffd166', '#ffffff', '#ff9ebb', '#9ef0b8'],
    body: SANS, head: MONO, mono: MONO, radius: '2px',
    css: 'body{background-image:linear-gradient(color-mix(in srgb,var(--line) 22%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--line) 22%,transparent) 1px,transparent 1px);background-size:24px 24px}h1,h2{text-transform:uppercase;letter-spacing:.08em}h1{border-bottom:1px solid var(--accent);padding-bottom:.4rem}.card{border:1px dashed var(--line)}.label{font-family:var(--mono)}',
  },
  {
    name: 'magazine', paper: '#fdfcfa', card: '#f3efe8', ink: '#1a1a1a', muted: '#5c5650', line: '#1a1a1a', accent: '#0f6b4f', onAccent: '#ffffff', accent2: '#a14a06',
    series: ['#0f6b4f', '#a14a06', '#1a1a1a', '#3b6fb5', '#857544'],
    body: 'Charter, "Iowan Old Style", Georgia, serif', head: 'Didot, "Bodoni MT", "Playfair Display", "Times New Roman", serif', mono: MONO, radius: '0',
    css: 'h1{font-weight:400;font-size:clamp(2.4rem,8vw,4.6rem);line-height:1;letter-spacing:-.01em}.intro{font-size:1.25rem}.intro>p:first-child::first-letter{float:left;font-family:var(--head);font-size:3.6em;line-height:.8;padding:.08em .1em 0 0;color:var(--accent)}h2{font-weight:400;font-style:italic;font-size:1.7rem}.card{border:0;border-top:1px solid var(--ink);background:transparent;padding-left:0;padding-right:0}.callout{border-left:6px solid var(--accent);background:var(--card);padding-left:1.1rem}',
  },
  {
    name: 'notebook', paper: '#fffdf5', card: '#fff6bf', ink: '#23324a', muted: '#55627a', line: '#c9d6ea', accent: '#2457b8', onAccent: '#ffffff', accent2: '#b83a4b',
    series: ['#2457b8', '#b83a4b', '#2f855a', '#b7791f', '#55627a'],
    body: SANS, head: '"Bradley Hand", "Segoe Print", "Marker Felt", "Comic Sans MS", cursive', mono: MONO, radius: '3px',
    css: 'body{background-image:linear-gradient(transparent 31px,var(--line) 32px);background-size:100% 32px}h1{color:var(--accent);font-size:clamp(2.2rem,7vw,3.4rem)}h2{background:linear-gradient(transparent 55%,#ffe066 55%);display:inline-block;padding:0 .2em}.card{box-shadow:2px 3px 0 rgba(35,50,74,.18);border:0}.stat:nth-child(odd),.callout{transform:rotate(-.4deg)}.stat:nth-child(even){transform:rotate(.35deg)}',
  },
  {
    name: 'pastel-ui', paper: '#f5f3ff', card: '#ffffff', ink: '#2b2540', muted: '#625b7a', line: '#ddd6fe', accent: '#6040e6', onAccent: '#ffffff', accent2: '#0b7f72',
    series: ['#6040e6', '#0b7f72', '#d9488b', '#d97706', '#3b82f6'],
    body: '"Avenir Next", "Nunito", "Segoe UI", system-ui, sans-serif', head: '"Avenir Next", "Nunito", "Segoe UI", system-ui, sans-serif', mono: MONO, radius: '18px',
    css: 'body{background-image:radial-gradient(60rem 30rem at 0% 0%,#ffe4f1 0%,transparent 60%),radial-gradient(50rem 30rem at 100% 10%,#dbeafe 0%,transparent 60%)}h1{font-weight:800;letter-spacing:-.02em}.card{border:1px solid var(--line);box-shadow:0 10px 30px rgba(96,64,230,.10)}button{border-radius:999px}',
  },
  {
    name: 'arcade', paper: '#140f24', card: '#1e1736', ink: '#f4f0ff', muted: '#b9b0db', line: '#4b3d85', accent: '#ff5fdc', onAccent: '#1b0a2a', accent2: '#2de2e6',
    series: ['#ff5fdc', '#2de2e6', '#ffe45e', '#8cff9b', '#b9b0db'],
    body: SANS, head: '"Arial Rounded MT Bold", "Avenir Next", system-ui, sans-serif', mono: MONO, radius: '14px',
    css: 'h1{color:var(--accent);text-shadow:0 0 18px color-mix(in srgb,var(--accent) 55%,transparent);text-transform:uppercase;letter-spacing:.04em}h2{color:var(--accent2)}.card{border:3px solid var(--line)}.stat .v{font-family:var(--mono);color:#ffe45e}button{transition:transform .12s}button:hover{transform:translateY(-2px)}@media (prefers-reduced-motion:reduce){button{transition:none}button:hover{transform:none}}',
  },
  {
    name: 'newsprint', paper: '#efece4', card: '#e6e2d8', ink: '#1b1b1b', muted: '#54524c', line: '#1b1b1b', accent: '#1d3557', onAccent: '#ffffff', accent2: '#7a4b00',
    series: ['#1d3557', '#7a4b00', '#1b1b1b', '#7a1f1f', '#4d6b4a'],
    body: 'Georgia, "Times New Roman", serif', head: '"Arial Narrow", "Helvetica Neue Condensed", "Roboto Condensed", Impact, sans-serif', mono: MONO, radius: '0',
    css: 'header{border-top:4px double var(--ink);border-bottom:1px solid var(--ink);padding:.6rem 0}h1{text-transform:uppercase;font-size:clamp(2.2rem,8vw,4.2rem);line-height:.95}h2{text-transform:uppercase;letter-spacing:.04em;border-bottom:1px solid var(--ink)}.card{border:0;border-top:1px solid var(--ink);background:transparent;padding-left:0;padding-right:0}@media (min-width:760px){.prose.long{columns:2;column-gap:2rem;column-rule:1px solid var(--line)}}',
  },
  {
    name: 'transit', paper: '#ffffff', card: '#f2f4f7', ink: '#101828', muted: '#475467', line: '#d0d5dd', accent: '#0057b8', onAccent: '#ffffff', accent2: '#c8102e',
    series: ['#0057b8', '#c8102e', '#00843d', '#b36b00', '#7b2d8e'],
    body: SANS, head: '"Arial Rounded MT Bold", "Avenir Next", "Segoe UI", system-ui, sans-serif', mono: MONO, radius: '10px',
    css: 'h1{border-left:14px solid var(--accent);padding-left:.7rem}h2{display:flex;align-items:center;gap:.6rem}h2::before{content:"";flex:none;width:.9rem;height:.9rem;border-radius:50%;border:4px solid var(--accent2);background:var(--paper)}.card{border:0;border-left:8px solid var(--accent)}.card:nth-child(3n+2){border-left-color:#00843d}.card:nth-child(3n){border-left-color:var(--accent2)}',
  },
]

export const KIT_LOOK_NAMES = KIT_LOOKS.map((l) => l.name)
export const lookNamed = (name: string | undefined): Look | undefined => KIT_LOOKS.find((l) => l.name === (name ?? '').trim().toLowerCase().replace(/\s+/g, '-'))

/** A look for this title that the last few pages did not wear. The same title always starts from the same place. */
export function pickLook(seed: string, recent: (string | undefined)[] = []): Look {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0
  const worn = new Set(recent.slice(0, 4).map((r) => lookNamed(r)?.name).filter(Boolean))
  for (let i = 0; i < KIT_LOOKS.length; i++) {
    const look = KIT_LOOKS[(h + i) % KIT_LOOKS.length]
    if (!worn.has(look.name)) return look
  }
  return KIT_LOOKS[h % KIT_LOOKS.length]
}

// ── The spec ─────────────────────────────────────────────────────────────────
export const BLOCK_TYPES = ['heading', 'text', 'callout', 'stats', 'table', 'chart', 'list', 'timeline', 'progress', 'facts', 'code', 'links', 'form', 'columns', 'divider'] as const
export type BlockType = (typeof BLOCK_TYPES)[number]
export const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'checks', 'range', 'rating'] as const
export const MAX_BLOCKS = 60

export interface Block { type: BlockType; [key: string]: unknown }
export interface Spec { title: string; intro?: string; look?: string; blocks: Block[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))

/** Check a spec and say exactly what is wrong, block by block, in words a model can act on. */
export function validateSpec(raw: unknown): { ok: true; spec: Spec } | { ok: false; reasons: string[] } {
  if (!isObj(raw)) return { ok: false, reasons: ['a composed page is { title, blocks: [...] }'] }
  const reasons: string[] = []
  const title = str(raw.title).trim()
  if (!title) reasons.push('title is required')
  if (raw.look !== undefined && raw.look !== null && raw.look !== '' && !lookNamed(str(raw.look))) reasons.push(`look "${str(raw.look)}" is not one of: ${KIT_LOOK_NAMES.join(', ')} (leave it out and one is chosen)`)
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0) return { ok: false, reasons: [...reasons, `blocks must be a non-empty list. Each block is { "type": one of ${BLOCK_TYPES.join(', ')}, ... }`] }
  let count = 0
  let forms = 0
  const check = (b: unknown, where: string, nested: boolean): void => {
    count++
    if (!isObj(b) || typeof b.type !== 'string') { reasons.push(`${where}: a block is { "type": ... }`); return }
    const t = b.type as BlockType
    const at = `${where} (${t})`
    if (!BLOCK_TYPES.includes(t)) { reasons.push(`${where}: unknown type "${b.type}". Use one of ${BLOCK_TYPES.join(', ')}`); return }
    const bound = typeof b.data === 'string' && b.data.trim() !== ''
    if (b.data !== undefined && !bound) reasons.push(`${at}: "data" is the name of a dataset, for example "sales" or "report.rows"`)
    const needsList = (key: string) => { if (!bound && !Array.isArray(b[key])) reasons.push(`${at}: give "${key}" (a list) or "data" (a dataset name)`) }
    switch (t) {
      case 'heading': case 'text': case 'code':
        if (!str(b.text).trim()) reasons.push(`${at}: "text" is required`)
        break
      case 'callout':
        if (!str(b.text).trim()) reasons.push(`${at}: "text" is required`)
        if (b.tone !== undefined && !['info', 'good', 'warn', 'bad'].includes(str(b.tone))) reasons.push(`${at}: tone is one of info, good, warn, bad`)
        break
      case 'stats': case 'list': case 'timeline': case 'progress': case 'links':
        needsList('items')
        break
      case 'facts':
        if (!bound && !Array.isArray(b.items) && !isObj(b.items)) reasons.push(`${at}: give "items" (a list of { label, value } or an object) or "data"`)
        break
      case 'table':
        needsList('rows')
        break
      case 'chart':
        needsList('rows')
        if (b.kind !== undefined && !['bar', 'line', 'area'].includes(str(b.kind))) reasons.push(`${at}: kind is one of bar, line, area`)
        if (!(typeof b.y === 'string' && b.y) && !(Array.isArray(b.y) && b.y.length && b.y.every((k) => typeof k === 'string' && k))) reasons.push(`${at}: "y" names the number to plot (a key of each row), or a list of up to 5 such keys`)
        else if (Array.isArray(b.y) && b.y.length > 5) reasons.push(`${at}: at most 5 series`)
        break
      case 'form': {
        forms++
        if (nested) reasons.push(`${at}: a form goes at the top level, not inside columns`)
        if (!Array.isArray(b.fields) || !b.fields.length) { reasons.push(`${at}: "fields" is a non-empty list of { name, label, type }`); break }
        const seen = new Set<string>()
        b.fields.forEach((f, i) => {
          const fa = `${at} fields[${i}]`
          if (!isObj(f)) { reasons.push(`${fa}: a field is { name, label?, type? }`); return }
          const name = str(f.name)
          if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name)) reasons.push(`${fa}: "name" is letters, digits and "_" (it becomes the key in the submitted data)`)
          else if (seen.has(name)) reasons.push(`${fa}: the name "${name}" is used twice`)
          seen.add(name)
          const ft = f.type === undefined ? 'text' : str(f.type)
          if (!(FIELD_TYPES as readonly string[]).includes(ft)) reasons.push(`${fa}: type is one of ${FIELD_TYPES.join(', ')}`)
          if (['select', 'radio', 'checks'].includes(ft) && !(Array.isArray(f.options) && f.options.length)) reasons.push(`${fa}: a ${ft} needs "options" (a list of choices)`)
        })
        break
      }
      case 'columns':
        if (nested) { reasons.push(`${at}: columns cannot sit inside columns`); break }
        if (!Array.isArray(b.columns) || b.columns.length < 2 || b.columns.length > 3 || !b.columns.every(Array.isArray)) { reasons.push(`${at}: "columns" is 2 or 3 lists of blocks`); break }
        b.columns.forEach((col, ci) => (col as unknown[]).forEach((nb, bi) => check(nb, `${where}.columns[${ci}][${bi}]`, true)))
        break
      case 'divider':
        break
    }
  }
  raw.blocks.forEach((b, i) => check(b, `blocks[${i}]`, false))
  if (count > MAX_BLOCKS) reasons.push(`at most ${MAX_BLOCKS} blocks on a page`)
  if (forms > 1) reasons.push('at most one form on a page')
  if (reasons.length) return { ok: false, reasons }
  return {
    ok: true,
    spec: {
      title,
      ...(str(raw.intro).trim() ? { intro: str(raw.intro).trim() } : {}),
      ...(lookNamed(str(raw.look)) ? { look: lookNamed(str(raw.look))!.name } : {}),
      blocks: raw.blocks as Block[],
    },
  }
}

export const specHasForm = (spec: Spec): boolean => spec.blocks.some((b) => b.type === 'form')
/** Dataset names a spec reads, so the page knows whether it is alive. */
export function specData(spec: Spec): string[] {
  const names = new Set<string>()
  const walk = (b: Block) => {
    if (typeof b.data === 'string' && b.data.trim()) names.add(b.data.trim().split('.')[0])
    if (b.type === 'columns' && Array.isArray(b.columns)) for (const col of b.columns as Block[][]) col.forEach(walk)
  }
  spec.blocks.forEach(walk)
  return [...names]
}

// ── Small pieces ─────────────────────────────────────────────────────────────
const safeHref = (raw: unknown): string | undefined => {
  const h = str(raw).trim()
  return /^(https?:\/\/|mailto:)[^\s"'<>]+$/i.test(h) || /^(\/a\/[A-Za-z0-9_-]+\/?|#[A-Za-z0-9_-]*)$/.test(h) ? h : undefined
}
const link = (href: string, label: string): string => {
  const outside = /^https?:/i.test(href)
  return `<a href="${esc(href)}"${outside ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`
}

/** Bold, italics, code and links inside one line. Escaped first; only this function's own tags are added. */
function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]{1,200})\]\(([^)\s]{1,500})\)/g, (whole, label: string, href: string) => {
      // The address was escaped with the rest; an escaped "&" is still a valid address once the browser reads it.
      const ok = safeHref(href.replace(/&amp;/g, '&'))
      return ok ? link(ok, label) : whole
    })
}

/** The little markdown a model writes: paragraphs, lists, a sub-heading. */
export function prose(md: string): string {
  const out: string[] = []
  let list: string[] = []
  let ordered = false
  let para: string[] = []
  const flush = () => {
    if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = [] }
    if (list.length) { out.push(`<${ordered ? 'ol' : 'ul'}>${list.map((l) => `<li>${inline(l)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); list = [] }
  }
  for (const raw of str(md).split('\n')) {
    const line = raw.trim()
    const item = line.match(/^(?:[-*•]|(\d+)[.)])\s+(.*)$/)
    if (!line) flush()
    else if (/^#{1,6}\s/.test(line)) { flush(); out.push(`<h3>${inline(line.replace(/^#+\s*/, ''))}</h3>`) }
    else if (item) { if (para.length) flush(); if (!list.length) ordered = !!item[1]; list.push(item[2]) }
    else { if (list.length) flush(); para.push(line) }
  }
  flush()
  return out.join('\n')
}

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim() !== '' && /^-?[\d,]*\.?\d+(e-?\d+)?%?$/i.test(v.trim())) { const n = Number(v.replace(/[,%]/g, '')); return Number.isFinite(n) ? n : undefined }
  return undefined
}
export const fmt = (n: number): string => (Math.abs(n) >= 1e15 ? n.toExponential(2) : n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : Math.abs(n) < 1000 ? 1 : 0 }))
const short = (n: number): string => {
  const a = Math.abs(n)
  if (a >= 1e9) return `${+(n / 1e9).toFixed(1)}B`
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${+(n / 1e3).toFixed(1)}k`
  return fmt(n)
}
const cell = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '<span class="none">—</span>'
  if (typeof v === 'boolean') return v ? '✓' : '<span class="none">—</span>'
  if (typeof v === 'number') return esc(fmt(v))
  if (typeof v === 'object') return `<code>${esc(JSON.stringify(v))}</code>`
  return inline(String(v))
}
const label = (key: string): string => key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

/** `"sales"` or `"report.rows"` looked up in the page's datasets. */
export function resolveData(path: string, datasets: Record<string, unknown>): unknown {
  let cur: unknown = datasets
  for (const part of path.trim().split('.')) {
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)]
    else if (isObj(cur) && Object.prototype.hasOwnProperty.call(cur, part)) cur = cur[part]
    else return undefined
  }
  return cur
}

// ── Charts ───────────────────────────────────────────────────────────────────
/** A round ceiling for an axis: 0..max in at most five even steps. */
export function niceScale(min: number, max: number): { lo: number; hi: number; step: number } {
  if (!(max > min)) { max = min + 1 }
  const span = max - min
  const raw = span / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  return { lo, hi, step }
}

/**
 * A chart whose words do not shrink. The plot is an SVG with no viewBox: bars are placed in percent across and
 * in pixels down, so it stretches to any width, while every label is real text at a fixed size (an SVG scaled
 * to fit a phone had axis labels 7px tall). Lines live in a stretched inner SVG with a non-scaling stroke.
 */
function chart(b: Block, rows: unknown[], look: Look): string {
  const kind = ['line', 'area'].includes(str(b.kind)) ? str(b.kind) : 'bar'
  const ys = (Array.isArray(b.y) ? b.y : [b.y]).map(str).slice(0, 5)
  const objs = rows.filter(isObj).slice(-500)
  const xKey = str(b.x) || (objs[0] ? Object.keys(objs[0]).find((k) => !ys.includes(k)) ?? '' : '')
  const pts = objs.map((r, i) => ({ x: xKey ? str(r[xKey]) : String(i + 1), ys: ys.map((k) => num(r[k])) }))
  const all = pts.flatMap((p) => p.ys).filter((v): v is number => v !== undefined)
  if (!pts.length || !all.length) return empty(`Nothing to plot yet${typeof b.data === 'string' ? ` (dataset “${b.data}”)` : ''}.`)
  const P = 230, T = 18
  const lowest = Math.min(...all), highest = Math.max(...all)
  // A line far from zero is drawn close up; bars and areas always start from zero, or they lie about size.
  const { lo, hi, step } = niceScale(kind === 'line' && lowest > 0 && lowest > (highest - lowest) * 2 ? lowest : Math.min(0, lowest), Math.max(highest, 0))
  const y = (v: number) => +(T + (P - T - 1) * (1 - (v - lo) / (hi - lo))).toFixed(1)
  const band = 100 / pts.length
  const mid = (i: number) => +(band * (i + 0.5)).toFixed(3)
  const unit = str(b.unit)
  const tip = (p: { x: string }, v: number, k: string) => esc(`${p.x}: ${fmt(v)}${unit ? ` ${unit}` : ''}${ys.length > 1 ? ` (${label(k)})` : ''}`)
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 1e6; v += step) ticks.push(+v.toPrecision(12))
  const svg: string[] = ticks.map((v) => `<line x1="0" x2="100%" y1="${y(v)}" y2="${y(v)}" class="grid${v === 0 ? ' zero' : ''}"/>`)
  const lines: string[] = []
  ys.forEach((k, s) => {
    const colour = look.series[s % look.series.length]
    if (kind === 'bar') {
      const fill = pts.length < 4 ? 0.45 : 0.72
      const w = (band * fill) / ys.length
      pts.forEach((p, i) => {
        const v = p.ys[s]
        if (v === undefined) return
        const x0 = band * i + (band * (1 - fill)) / 2 + w * s
        const top = Math.min(y(v), y(0)), h = Math.max(1, Math.abs(y(v) - y(0)))
        svg.push(`<rect x="${x0.toFixed(3)}%" y="${top}" width="${(w * 0.94).toFixed(3)}%" height="${h.toFixed(1)}" fill="${colour}" rx="2"><title>${tip(p, v, k)}</title></rect>`)
        if (ys.length === 1 && pts.length <= 12) svg.push(`<text x="${mid(i)}%" y="${(top - 5).toFixed(1)}" text-anchor="middle" class="val">${esc(short(v))}</text>`)
      })
    } else {
      const line = pts.map((p, i) => (p.ys[s] === undefined ? undefined : `${mid(i)},${y(p.ys[s]!)}`)).filter(Boolean) as string[]
      if (!line.length) return
      const floor = y(Math.max(lo, 0))
      if (kind === 'area') lines.push(`<polygon points="${line[0].split(',')[0]},${floor} ${line.join(' ')} ${line[line.length - 1].split(',')[0]},${floor}" fill="${colour}" opacity=".22"/>`)
      lines.push(`<polyline points="${line.join(' ')}" fill="none" stroke="${colour}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`)
      if (pts.length <= 40) pts.forEach((p, i) => { if (p.ys[s] !== undefined) svg.push(`<circle cx="${mid(i)}%" cy="${y(p.ys[s]!)}" r="4" fill="${colour}"><title>${tip(p, p.ys[s]!, k)}</title></circle>`) })
    }
  })
  // Under the plot: about eight labels at most, each given the room of the points it stands for.
  const every = Math.max(1, Math.ceil(pts.length / 8))
  const xs: string[] = []
  for (let i = 0; i < pts.length; i += every) xs.push(`<span style="flex:${Math.min(every, pts.length - i)}"${every > 1 ? ' class="l"' : ''}>${esc(pts[i].x)}</span>`)
  const yLabels = ticks.map((v) => short(v))
  const last = pts[pts.length - 1]
  const says = `${kind} chart of ${ys.map(label).join(', ')}${xKey ? ` by ${label(xKey)}` : ''}: ${pts.length} ${pts.length === 1 ? 'point' : 'points'}, latest ${last.x} ${ys.map((k, s) => `${ys.length > 1 ? `${label(k)} ` : ''}${last.ys[s] === undefined ? 'none' : fmt(last.ys[s]!)}`).join(', ')}`
  const legend = ys.length > 1 ? `<p class="legend">${ys.map((k, s) => `<span><i style="background:${look.series[s % look.series.length]}"></i>${esc(label(k))}</span>`).join('')}</p>` : ''
  return `<figure class="card chart">${b.title ? `<figcaption class="label">${esc(b.title)}${unit ? ` <span class="unit">(${esc(unit)})</span>` : ''}</figcaption>` : ''}<div class="plot" role="img" aria-label="${esc(says)}"><div class="ya" style="height:${P}px;width:${(Math.max(...yLabels.map((l) => l.length)) * 0.62 + 0.2).toFixed(2)}em" aria-hidden="true">${ticks.map((v, i) => `<span style="top:${y(v)}px">${esc(yLabels[i])}</span>`).join('')}</div><div class="pa"><svg width="100%" height="${P}" aria-hidden="true">${svg.slice(0, ticks.length).join('')}${lines.length ? `<svg width="100%" height="${P}" viewBox="0 0 100 ${P}" preserveAspectRatio="none">${lines.join('')}</svg>` : ''}${svg.slice(ticks.length).join('')}</svg><div class="xa" aria-hidden="true">${xs.join('')}</div></div></div>${legend}</figure>`
}

// ── Blocks ───────────────────────────────────────────────────────────────────
const empty = (why: string): string => `<p class="card empty">${esc(why)}</p>`

function listOf(b: Block, key: string, datasets: Record<string, unknown>): { rows: unknown[]; missing?: string } {
  if (typeof b.data === 'string' && b.data.trim()) {
    const v = resolveData(b.data, datasets)
    if (Array.isArray(v)) return { rows: v }
    if (isObj(v) && key === 'items') return { rows: Object.entries(v).map(([k, val]) => ({ label: label(k), value: val })) }
    return { rows: [], missing: v === undefined ? `No data yet (dataset “${b.data}”).` : `The dataset “${b.data}” is not a list.` }
  }
  return { rows: Array.isArray(b[key]) ? (b[key] as unknown[]) : [] }
}

function formBlock(b: Block): string {
  const fields = (b.fields as Record<string, unknown>[]).map((f) => {
    const name = esc(str(f.name))
    const t = f.type === undefined ? 'text' : str(f.type)
    const id = `f-${name}`
    const req = f.required === true ? ' required' : ''
    const help = f.help ? `<small id="${id}-h">${inline(str(f.help))}</small>` : ''
    const desc = f.help ? ` aria-describedby="${id}-h"` : ''
    const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''
    const val = f.value !== undefined ? esc(f.value) : ''
    const lab = esc(str(f.label) || label(str(f.name)))
    const mark = f.required === true ? ' <span class="req" aria-hidden="true">*</span>' : ''
    const range = `${num(f.min) !== undefined ? ` min="${num(f.min)}"` : ''}${num(f.max) !== undefined ? ` max="${num(f.max)}"` : ''}`
    const opts = (Array.isArray(f.options) ? f.options : []).map(str)
    const group = (inputs: string) => `<fieldset class="field"><legend>${lab}${mark}</legend>${help}<div class="choices">${inputs}</div></fieldset>`
    switch (t) {
      case 'textarea': return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<textarea id="${id}" name="${name}" rows="4"${ph}${req}${desc}>${val}</textarea></div>`
      case 'select': return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<select id="${id}" name="${name}"${req}${desc}><option value="">Choose…</option>${opts.map((o) => `<option${o === str(f.value) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`
      case 'radio': return group(opts.map((o) => `<label class="choice"><input type="radio" name="${name}" value="${esc(o)}"${o === str(f.value) ? ' checked' : ''}${req}> ${esc(o)}</label>`).join(''))
      case 'checks': return group(opts.map((o) => `<label class="choice"><input type="checkbox" name="${name}" value="${esc(o)}" data-many="1"> ${esc(o)}</label>`).join(''))
      case 'checkbox': return `<div class="field"><label class="choice"><input type="checkbox" name="${name}"${f.value === true ? ' checked' : ''}> ${lab}</label>${help}</div>`
      case 'rating': return group(Array.from({ length: Math.min(10, Math.max(2, Math.round(num(f.max) ?? 5))) }, (_, i) => i + 1).map((n) => `<label class="choice rate"><input type="radio" name="${name}" value="${n}" data-num="1"${req}> ${n}</label>`).join(''))
      case 'range': return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<input type="range" id="${id}" name="${name}" data-num="1"${range}${val ? ` value="${val}"` : ''}${desc}></div>`
      case 'number': return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<input type="number" id="${id}" name="${name}" data-num="1" step="any"${range}${ph}${val ? ` value="${val}"` : ''}${req}${desc}></div>`
      case 'date': return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<input type="date" id="${id}" name="${name}"${val ? ` value="${val}"` : ''}${req}${desc}></div>`
      default: return `<div class="field"><label for="${id}">${lab}${mark}</label>${help}<input type="text" id="${id}" name="${name}"${ph}${val ? ` value="${val}"` : ''}${req}${desc}></div>`
    }
  })
  return `<form id="hub-form" class="card form" novalidate>${fields.join('')}<p class="send"><button type="submit">${esc(str(b.submit) || 'Send')}</button> <span id="hub-form-say" role="status" aria-live="polite"></span></p><p id="hub-form-done" class="done" hidden>${inline(str(b.done) || 'Sent. Thank you.')}</p></form>`
}

function block(b: Block, datasets: Record<string, unknown>, look: Look, nested = false): string {
  switch (b.type) {
    case 'heading': return b.level === 3 ? `<h3>${inline(str(b.text))}</h3>` : `<h2>${inline(str(b.text))}</h2>`
    case 'text': { const t = str(b.text); return `<div class="prose${t.length > 900 ? ' long' : ''}">${prose(t)}</div>` }
    case 'divider': return '<hr>'
    case 'code': return `<pre class="card"><code>${esc(str(b.text))}</code></pre>`
    case 'callout': return `<aside class="card callout ${['good', 'warn', 'bad'].includes(str(b.tone)) ? str(b.tone) : 'info'}">${b.title ? `<p class="label">${esc(b.title)}</p>` : ''}${prose(str(b.text))}</aside>`
    case 'stats': {
      const { rows, missing } = listOf(b, 'items', datasets)
      if (missing || !rows.length) return empty(missing ?? 'Nothing to show yet.')
      return `<div class="stats">${rows.slice(0, 12).filter(isObj).map((s) => {
        const d = s.delta
        const dn = num(d)
        const tone = ['good', 'bad'].includes(str(s.tone)) ? str(s.tone) : dn === undefined || dn === 0 ? '' : dn > 0 ? 'good' : 'bad'
        const arrow = dn === undefined || dn === 0 ? '' : dn > 0 ? '▲ ' : '▼ '
        const v = num(s.value) !== undefined && typeof s.value === 'number' ? fmt(s.value) : str(s.value)
        return `<div class="card stat"><p class="label">${esc(s.label)}</p><p class="v">${esc(v)}${s.unit ? `<span class="unit">${esc(s.unit)}</span>` : ''}</p>${d !== undefined && d !== null && d !== '' ? `<p class="delta ${tone}">${arrow}${esc(typeof d === 'number' ? fmt(Math.abs(d)) : str(d).replace(/^[-+]/, ''))}</p>` : ''}${s.note ? `<p class="note">${inline(str(s.note))}</p>` : ''}</div>`
      }).join('')}</div>`
    }
    case 'table': {
      const { rows, missing } = listOf(b, 'rows', datasets)
      if (missing || !rows.length) return empty(missing ?? 'No rows yet.')
      const first = rows[0]
      const cols: { key: string | number; label: string }[] = Array.isArray(b.columns) && b.columns.length
        ? (b.columns as unknown[]).slice(0, 12).map((c, i) => (isObj(c) ? { key: str(c.key), label: str(c.label) || label(str(c.key)) } : { key: Array.isArray(first) ? i : str(c), label: Array.isArray(first) ? str(c) : label(str(c)) }))
        : Array.isArray(first) ? first.map((_, i) => ({ key: i, label: `Column ${i + 1}` })) : isObj(first) ? Object.keys(first).slice(0, 12).map((k) => ({ key: k, label: label(k) })) : [{ key: '', label: 'Value' }]
      const limit = Math.min(500, Math.max(1, num(b.limit) ?? 200))
      const get = (r: unknown, key: string | number) => (Array.isArray(r) ? r[Number(key)] : isObj(r) ? r[String(key)] : r)
      const numeric = cols.map((c) => rows.slice(0, 50).every((r) => { const v = get(r, c.key); return v === null || v === undefined || v === '' || typeof v === 'number' }))
      const body = rows.slice(0, limit).map((r) => `<tr>${cols.map((c, i) => `<td${numeric[i] ? ' class="n"' : ''}>${cell(get(r, c.key))}</td>`).join('')}</tr>`).join('')
      const more = rows.length > limit ? `<p class="more">… and ${fmt(rows.length - limit)} more ${rows.length - limit === 1 ? 'row' : 'rows'}</p>` : ''
      return `<div class="card scroll"${b.title ? ` aria-label="${esc(b.title)}"` : ''}>${b.title ? `<p class="label">${esc(b.title)}</p>` : ''}<table><thead><tr>${cols.map((c, i) => `<th scope="col"${numeric[i] ? ' class="n"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>${more}</div>`
    }
    case 'chart': {
      const { rows, missing } = listOf(b, 'rows', datasets)
      return missing ? empty(missing) : chart(b, rows, look)
    }
    case 'list': {
      const { rows, missing } = listOf(b, 'items', datasets)
      if (missing || !rows.length) return empty(missing ?? 'Nothing here yet.')
      const tag = b.ordered === true ? 'ol' : 'ul'
      const checks = rows.some((r) => isObj(r) && typeof r.done === 'boolean')
      return `<${tag} class="${checks ? 'checks' : 'plain'}">${rows.slice(0, 200).map((r) => (isObj(r)
        ? `<li${checks ? ` class="${r.done ? 'done' : 'todo'}"` : ''}>${checks ? `<span class="box" aria-hidden="true">${r.done ? '✓' : ''}</span><span class="sr">${r.done ? 'Done: ' : 'To do: '}</span>` : ''}<span>${inline(str(r.text ?? r.title ?? r.label))}${r.note ? ` <small>${inline(str(r.note))}</small>` : ''}</span></li>`
        : `<li>${inline(str(r))}</li>`)).join('')}</${tag}>`
    }
    case 'timeline': {
      const { rows, missing } = listOf(b, 'items', datasets)
      if (missing || !rows.length) return empty(missing ?? 'Nothing has happened yet.')
      return `<ol class="timeline">${rows.slice(0, 100).filter(isObj).map((r) => `<li>${r.at ? `<time>${esc(r.at)}</time>` : ''}<p class="t">${inline(str(r.title ?? r.text))}</p>${r.title && r.text ? `<div class="prose">${prose(str(r.text))}</div>` : ''}</li>`).join('')}</ol>`
    }
    case 'progress': {
      const { rows, missing } = listOf(b, 'items', datasets)
      if (missing || !rows.length) return empty(missing ?? 'Nothing to measure yet.')
      return `<div class="card bars">${rows.slice(0, 30).filter(isObj).map((r) => {
        const max = num(r.max) ?? 100, v = Math.max(0, Math.min(max, num(r.value) ?? 0))
        const pct = max > 0 ? Math.round((v / max) * 100) : 0
        return `<div class="bar"><p><span>${esc(r.label)}</span><span class="n">${esc(fmt(v))}${num(r.max) !== undefined ? ` / ${esc(fmt(max))}` : '%'}</span></p><div class="track" role="progressbar" aria-label="${esc(r.label)}" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${v}"><i style="width:${pct}%"></i></div></div>`
      }).join('')}</div>`
    }
    case 'facts': {
      const v = typeof b.data === 'string' && b.data.trim() ? resolveData(b.data, datasets) : b.items
      const pairs: [string, unknown][] = Array.isArray(v) ? v.filter(isObj).map((r) => [str(r.label ?? r.key), r.value]) : isObj(v) ? Object.entries(v).map(([k, val]) => [label(k), val]) : []
      if (!pairs.length) return empty(typeof b.data === 'string' ? `No data yet (dataset “${b.data}”).` : 'Nothing to show yet.')
      return `<dl class="card facts">${pairs.slice(0, 60).map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${cell(val)}</dd></div>`).join('')}</dl>`
    }
    case 'links': {
      const { rows, missing } = listOf(b, 'items', datasets)
      if (missing || !rows.length) return empty(missing ?? 'No links yet.')
      return `<ul class="links">${rows.slice(0, 60).filter(isObj).map((r) => { const h = safeHref(r.href ?? r.url); const l = esc(str(r.label ?? r.title) || str(r.href ?? r.url)); return `<li class="card">${h ? link(h, l) : `<span>${l}</span>`}${r.note ? `<small>${inline(str(r.note))}</small>` : ''}</li>` }).join('')}</ul>`
    }
    case 'form': return formBlock(b)
    case 'columns': return nested ? '' : `<div class="cols n${(b.columns as Block[][]).length}">${(b.columns as Block[][]).map((col) => `<div>${col.map((nb) => block(nb, datasets, look, true)).join('\n')}</div>`).join('')}</div>`
  }
}

// ── The page ─────────────────────────────────────────────────────────────────
const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background-color:var(--paper);color:var(--ink);font:17px/1.6 var(--body)}
.page{max-width:68rem;margin:0 auto;padding:clamp(1rem,4vw,3rem) clamp(1rem,4vw,2.5rem) 4rem}
h1,h2,h3{font-family:var(--head);line-height:1.15;margin:0;overflow-wrap:anywhere}
h1{font-size:clamp(2rem,6vw,3.2rem)}h2{font-size:1.5rem;margin-top:2.4rem}h3{font-size:1.15rem;margin-top:1.4rem}
header{margin-bottom:1.6rem}.intro{color:var(--muted);font-size:1.12rem;max-width:46rem;margin-top:.8rem}.intro p{margin:.4rem 0}
main>*{margin-top:1.2rem}main>*:first-child{margin-top:0}
p{margin:.7rem 0}a{color:var(--accent);text-underline-offset:.15em}a:hover{text-decoration-thickness:2px}
code{font-family:var(--mono);font-size:.9em}pre{overflow-x:auto;margin:0;font-size:.92rem;line-height:1.5}
hr{border:0;border-top:1px solid var(--line);margin:2rem 0}
.prose{max-width:46rem}.prose ul,.prose ol{padding-left:1.3rem}.prose li{margin:.3rem 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:1rem 1.15rem;margin-left:0;margin-right:0}
.label{font:600 .78rem/1.3 var(--body);letter-spacing:.07em;text-transform:uppercase;color:var(--muted);margin:0 0 .45rem}
.unit{font-size:.5em;font-weight:500;color:var(--muted);margin-left:.25em}.label .unit{font-size:1em;font-weight:inherit;margin-left:0}.none{color:var(--muted)}.n{text-align:right;font-variant-numeric:tabular-nums}
.empty{color:var(--muted);font-style:italic;border-style:dashed}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:1rem}
.stat .v{font:700 clamp(1.9rem,6vw,2.7rem)/1.05 var(--head);margin:0;overflow-wrap:anywhere}.stat .delta{margin:.35rem 0 0;font-weight:600;color:var(--muted)}.stat .note{margin:.3rem 0 0;color:var(--muted);font-size:.9rem}
.delta.good,.callout.good .label{color:var(--good)}.delta.bad,.callout.bad .label{color:var(--bad)}
.callout{border-left:6px solid var(--accent)}.callout.good{border-left-color:var(--good)}.callout.warn{border-left-color:var(--warn)}.callout.bad{border-left-color:var(--bad)}.callout>:last-child{margin-bottom:0}.callout>p:first-child,.callout .label+p{margin-top:0}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}table{border-collapse:collapse;width:100%;font-size:.97rem}
th,td{padding:.5rem .7rem;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}th{font:600 .78rem/1.3 var(--body);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
th.n,td.n{text-align:right}tbody tr:last-child td{border-bottom:0}.more{color:var(--muted);font-size:.9rem;margin:.6rem 0 0}
.chart{margin:0}.plot{display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 .5rem}.chart svg{display:block;overflow:visible}.chart .grid{stroke:var(--line);stroke-width:1;opacity:.55}.chart .grid.zero{opacity:1}
.ya{position:relative;font:12px/1 var(--body);color:var(--muted)}.ya span{position:absolute;right:0;transform:translateY(-50%);white-space:nowrap}
.xa{display:flex;margin-top:.4rem;font:12px/1.3 var(--body);color:var(--muted)}.xa span{min-width:0;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.xa span.l{text-align:left}.chart .val{fill:var(--ink);font:600 12px var(--body)}
.legend{display:flex;flex-wrap:wrap;gap:.3rem 1rem;margin:.6rem 0 0;font-size:.9rem;color:var(--muted)}.legend i{display:inline-block;width:.8rem;height:.8rem;border-radius:2px;margin-right:.35rem;vertical-align:-.05em}
ul.plain,ol{padding-left:1.3rem;max-width:46rem}ul.plain li,ol li{margin:.35rem 0}
.checks{list-style:none;padding:0;max-width:46rem}.checks li{display:flex;gap:.65rem;align-items:flex-start;margin:.45rem 0}.checks .box{flex:none;width:1.35rem;height:1.35rem;border:2px solid var(--ink);border-radius:4px;display:grid;place-items:center;font-size:.9rem;line-height:1;margin-top:.15rem}
.checks .done .box{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}.checks .done>span:last-child{color:var(--muted);text-decoration:line-through}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.timeline{list-style:none;padding:0;margin-left:.4rem;border-left:2px solid var(--line)}.timeline li{position:relative;padding:0 0 1.2rem 1.3rem;margin:0}
.timeline li::before{content:"";position:absolute;left:-.48rem;top:.45rem;width:.8rem;height:.8rem;border-radius:50%;background:var(--accent);border:2px solid var(--paper)}
.timeline time{display:block;font:600 .78rem/1.3 var(--body);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.timeline .t{margin:.1rem 0 0;font-weight:600}.timeline .prose{color:var(--muted)}.timeline .prose p{margin:.2rem 0}
.bars .bar+.bar{margin-top:.9rem}.bars p{display:flex;justify-content:space-between;gap:1rem;margin:0 0 .3rem}.track{height:.7rem;background:color-mix(in srgb,var(--line) 60%,transparent);border-radius:999px;overflow:hidden}.track i{display:block;height:100%;background:var(--accent);border-radius:inherit}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:.9rem 1.5rem;margin:0}.facts dt{font:600 .78rem/1.3 var(--body);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.facts dd{margin:.15rem 0 0;overflow-wrap:anywhere}
.links{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.8rem}.links a{font-weight:600;overflow-wrap:anywhere}.links small{display:block;color:var(--muted);margin-top:.2rem}
.cols{display:grid;gap:1.2rem;align-items:start}.cols>div{min-width:0}.cols>div>*+*{margin-top:1.2rem}@media (min-width:760px){.cols.n2{grid-template-columns:1fr 1fr}.cols.n3{grid-template-columns:1fr 1fr 1fr}}
.form{max-width:40rem}.field{border:0;padding:0;margin:0 0 1.1rem;min-width:0}.field>label,.field>legend{display:block;font-weight:600;margin-bottom:.3rem;padding:0}.field small{display:block;color:var(--muted);margin:0 0 .35rem}
input[type=text],input[type=number],input[type=date],select,textarea{width:100%;font:inherit;color:var(--ink);background:var(--paper);border:2px solid var(--line);border-radius:min(var(--radius),10px);padding:.6rem .7rem}
input[type=range]{width:100%;accent-color:var(--accent)}input[type=checkbox],input[type=radio]{width:1.15rem;height:1.15rem;accent-color:var(--accent);vertical-align:-.15em}
.choices{display:flex;flex-wrap:wrap;gap:.4rem 1.2rem}.choice{font-weight:400;display:inline-flex;align-items:center;gap:.4rem;min-height:2rem}.req{color:var(--bad)}
button{font:600 1rem var(--body);color:var(--on-accent);background:var(--accent);border:0;border-radius:min(var(--radius),10px);padding:.7rem 1.4rem;cursor:pointer}button[disabled]{opacity:.6;cursor:progress}
:focus-visible{outline:3px solid var(--accent2);outline-offset:2px}.send{display:flex;flex-wrap:wrap;align-items:center;gap:.8rem;margin:0}#hub-form-say{color:var(--bad)}.done{font-weight:600;margin:0}
.asof{color:var(--muted);font-size:.85rem;margin-top:2.5rem}
@media print{body{background:#fff!important;color:#000}.card{break-inside:avoid;box-shadow:none!important}button{display:none}}`

/** Collects the form and sends it through the bridge. Constant: no part of it comes from a model. */
const FORM_JS = `(function(){var f=document.getElementById('hub-form');if(!f)return;var say=document.getElementById('hub-form-say'),done=document.getElementById('hub-form-done');
f.addEventListener('submit',function(ev){ev.preventDefault();say.textContent='';
if(!f.checkValidity()){f.reportValidity&&f.reportValidity();say.textContent='Some answers are missing.';return}
var d={},els=f.elements;for(var i=0;i<els.length;i++){var e=els[i];if(!e.name)continue;
if(e.type==='checkbox'){if(e.dataset.many){d[e.name]=d[e.name]||[];if(e.checked)d[e.name].push(e.value)}else d[e.name]=e.checked}
else if(e.type==='radio'){if(e.checked)d[e.name]=e.dataset.num?Number(e.value):e.value;else if(!(e.name in d))d[e.name]=null}
else if(e.dataset.num)d[e.name]=e.value===''?null:Number(e.value);else d[e.name]=e.value}
if(!window.hub||!hub.submit){say.textContent='This page is not connected to the hub.';return}
var b=f.querySelector('button');b.disabled=true;
hub.submit(d).then(function(){var kids=f.children;for(var i=0;i<kids.length;i++)kids[i].hidden=true;done.hidden=false;done.focus&&done.focus()},
function(err){b.disabled=false;say.textContent=(err&&err.message)||'Could not send. Try again.'})})})();`

/** When a dataset changes, ask the hub for the page's body again and swap it in. The body is laid out by the hub. */
const LIVE_JS = `(function(){if(!window.hub||!hub.data||!window.__hub||!__hub.t)return;var m=document.getElementById('m'),timer=null,at=m.getAttribute('data-at')||'';
function pull(){fetch('/a/'+encodeURIComponent(__hub.id)+'/~'+encodeURIComponent(__hub.t)+'/~render'+location.search,{credentials:'omit'}).then(function(r){return r.ok?r.json():null}).then(function(j){
if(!j||typeof j.html!=='string')return;var f=document.getElementById('hub-form');if(f&&f.contains(document.activeElement))return;m.innerHTML=j.html;if(j.at)at=j.at;var a=document.getElementById('asof');if(a)a.textContent=j.asOf||''}).catch(function(){})}
hub.data.on('*',function(v,d){if(d&&d.updatedAt&&at&&d.updatedAt<=at)return;clearTimeout(timer);timer=setTimeout(pull,250)})})();`

export interface RenderOpts {
  /** dataset values by name */
  datasets?: Record<string, unknown>
  /** recently used looks, so an unchosen look differs from them */
  recentLooks?: (string | undefined)[]
  /** words for the "as of" line; left out when the page reads no dataset */
  asOf?: string
  /** an outside link shows what was published: it does not follow the hub */
  shared?: boolean
  /** when this was laid out (ISO); the live page asks again only for data newer than it */
  at?: string
  /** the look already chosen for this page */
  look?: Look
}

export function lookOf(spec: Spec, recent: (string | undefined)[] = []): Look {
  return lookNamed(spec.look) ?? pickLook(spec.title, recent)
}

/** Only the blocks: what the live page swaps in when its data changes. */
export function renderBody(spec: Spec, opts: RenderOpts = {}): string {
  const look = opts.look ?? lookOf(spec, opts.recentLooks)
  return spec.blocks.map((b) => block(b, opts.datasets ?? {}, look)).join('\n')
}

/** The whole page: one self-contained document. */
export function renderSpec(spec: Spec, opts: RenderOpts = {}): string {
  const look = lookOf(spec, opts.recentLooks)
  const dark = luminance(look.paper) < 0.35
  const vars = `--paper:${look.paper};--card:${look.card};--ink:${look.ink};--muted:${look.muted};--line:${look.line};--accent:${look.accent};--on-accent:${look.onAccent};--accent2:${look.accent2};--good:${dark ? '#7ee2a8' : '#16794a'};--warn:${dark ? '#ffd166' : '#8a5a00'};--bad:${dark ? '#ff9c9c' : '#b42318'};--body:${look.body};--head:${look.head};--mono:${look.mono};--radius:${look.radius}`
  const live = !opts.shared && specData(spec).length > 0
  return `<!doctype html>
<html lang="en" data-look="${look.name}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${dark ? 'dark' : 'light'}">
<title>${esc(spec.title)}</title>
<style>:root{${vars}}
${BASE_CSS}
${look.css}</style>
</head>
<body>
<div class="page">
<header><h1>${esc(spec.title)}</h1>${spec.intro ? `<div class="intro">${prose(spec.intro)}</div>` : ''}</header>
<main id="m" data-at="${esc(opts.at ?? '')}">
${renderBody(spec, { ...opts, look })}
</main>
${specData(spec).length ? `<p class="asof" id="asof">${esc(opts.asOf ?? '')}</p>` : ''}
</div>
${specHasForm(spec) ? `<script>${FORM_JS}</script>` : ''}${live ? `<script>${LIVE_JS}</script>` : ''}
</body>
</html>`
}

// ── Contrast, so a look can be held to the legibility rule by a test ─────────
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return 0
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => { const c = parseInt(h, 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
