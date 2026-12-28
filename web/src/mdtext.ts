// Markdown for notes, messages and cards: the Codex, with what a note needs on top of it.
// Checkboxes that can be tapped, #tags, [[links between notes]], and the pictures, recordings and papers kept with notes.
// Pure (no DOM), so the page and its tests share it. The component that draws it is in md.tsx.
import { esc, renderCodex, type CodexOpts } from './codex.ts'

const FILE = /^\/api\/notes\/files\/[\w.-]+$/
/** A line that holds a checkbox. The page and a tap on it count boxes by this one rule, so the nth box is the nth box. */
const TASK = /^((?:\s*>\s?)*\s*(?:[-*+]|\d{1,9}[.)])\s+\[)( |x|X)(\])(?=\s|$)/
const FENCE = /^\s*(```|~~~)/

/** Every checkbox line of a source, outside fenced code, in order. */
function taskLines(lines: string[]): { line: number; m: RegExpExecArray }[] {
  const out: { line: number; m: RegExpExecArray }[] = []
  let fenced = false
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) { fenced = !fenced; continue }
    if (fenced) continue
    const m = TASK.exec(lines[i])
    if (m) out.push({ line: i, m })
  }
  return out
}

const OPTS: CodexOpts = {
  wiki: true, tags: true, plainHeadings: true,
  // A picture, a recording or a paper kept with the notes. Nothing is ever loaded from another site unless you ask for it.
  media: (src, alt) => (!FILE.test(src) ? undefined
    : /\.(png|jpe?g|gif|webp)$/i.test(src) ? `<img src="${src}" alt="${esc(alt)}" loading="lazy" />`
    : /\.(webm|mp3|m4a)$/i.test(src) ? `<audio controls preload="none" src="${src}"></audio>`
    : `<a href="${src}" target="_blank" rel="noreferrer" class="file">${esc(alt) || 'file'}</a>`),
  image: () => null,
  link: (href, text) => (!FILE.test(href) ? undefined
    : /\.(png|jpe?g|gif|webp|webm|mp3|m4a)$/i.test(href) ? { href, html: OPTS.media!(href, text ?? '')! }
    : { href, cls: 'file', blank: true }),
}

export function renderMd(src: string): string {
  // Each checkbox is given its number before the page is set, so however the list is nested the number stays its own.
  const lines = (src ?? '').replace(/\r/g, '').split('\n')
  taskLines(lines).forEach(({ line, m }, n) => { lines[line] = `${m[0]} \uE000${n}\uE001${lines[line].slice(m[0].length)}` })
  return renderCodex(lines.join('\n'), OPTS).html
    .replace(/<i class="box" aria-hidden="true"><\/i>/g, '')
    .replace(/(<li class="task[^"]*")(>(?:(?!<li[ >])[\s\S])*?)\uE000(\d+)\uE001 ?/g, '$1 data-task="$3"$2')
    .replace(/ ?\uE000\d+\uE001/g, '')
}

/** Tick or untick the nth checkbox of a markdown source, counted the way renderMd counts them. */
export function toggleTask(src: string, n: number): string {
  const lines = src.split('\n')
  const hit = taskLines(lines)[n]
  if (hit) lines[hit.line] = hit.m[1] + (hit.m[2] === ' ' ? 'x' : ' ') + hit.m[3] + lines[hit.line].slice(hit.m[0].length)
  return lines.join('\n')
}

/** The first thing a piece of markdown says, as plain words on one line: for rows and captions, where there is no room to set it. */
export function gist(src: string | undefined): string {
  const first = (src ?? '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).find((b) => b && !/^(#{1,6}\s|```|~~~|[-*_]{3,}$)/.test(b)) ?? ''
  return first.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/gm, '').replace(/\*\*|~~|`/g, '').replace(/\s+/g, ' ').trim()
}
