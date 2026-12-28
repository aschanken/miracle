// Markdown wherever the hub shows someone's words: notes, messages, briefs, findings, cards.
// The setting is the Codex's (codex.ts), with what notes add (mdtext.ts). This file only draws it and answers presses on it.
import { useMemo } from 'react'
import { go } from './router'
import { gist, renderMd, toggleTask } from './mdtext'

export { gist, renderMd, toggleTask }

const ROOM = /^\/(altar|voice|orison|ladder|errands|library|epiphany|settings|lexicon|vigil)(\/|\?|#|$)|^\/plugins\/?$/

/** What can be pressed inside any page the Codex set: copy a block of code, show a picture kept on another site,
 *  follow a link to another room without leaving the app. True when the press was answered here. */
export function pressCodex(e: React.MouseEvent): boolean {
  const t = e.target as HTMLElement
  const copy = t.closest<HTMLElement>('[data-copy]')
  if (copy) {
    const code = copy.closest('figure')?.querySelector('pre')?.textContent ?? ''
    void navigator.clipboard?.writeText(code).then(() => { copy.textContent = 'copied'; copy.classList.add('done'); setTimeout(() => { copy.textContent = 'copy'; copy.classList.remove('done') }, 1600) })
    return true
  }
  const far = t.closest<HTMLElement>('.far-picture[data-src]')
  if (far) {
    const img = document.createElement('img')
    img.src = far.dataset.src!; img.alt = far.dataset.alt ?? ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'
    far.replaceWith(img)
    return true
  }
  return false
}

export function Md({ src, className = '', onClick }: { src: string; className?: string; onClick?: (e: React.MouseEvent<HTMLDivElement>) => void }) {
  const html = useMemo(() => renderMd(src ?? ''), [src])
  const press = (e: React.MouseEvent<HTMLDivElement>) => {
    if (pressCodex(e)) return
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href]')
    const href = a?.getAttribute('href') ?? ''
    if (a && !a.target && ROOM.test(href) && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); go(href); return }
    onClick?.(e)
  }
  return <div className={`md ${className}`} onClick={press} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).matches('.far-picture[data-src]')) { e.preventDefault(); (e.target as HTMLElement).click() } }} dangerouslySetInnerHTML={{ __html: html }} />
}
