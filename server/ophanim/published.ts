// What an errand published in Miracle. A page leaves no trace in the git diff, so whoever judges the errand is shown it here.
import type { Core } from '../core/core.ts'

const PAGES = 4
const TEXT_CHARS = 6000

export interface PublishedPage {
  id: string
  title: string
  version: number
  /** The hub's own render check of that version; missing when it has not run. */
  check?: { ok: boolean; problems: string[] }
  text: string
}

/** The words of a page, as a reader gets them before any script runs. */
export function pageText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg|template|noscript|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(p|div|section|article|h[1-6]|li|tr|dt|dd|figcaption|br|header|footer|table|ul|ol|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&[mn]dash;/g, '-').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}

/** The pages this errand's worker made or changed, by the hub's own record. */
export function publishedBy(core: Core, errandId: string): PublishedPage[] {
  const worker = `worker:${errandId}`
  const ids = core.scroll.query({ errand: errandId, type: 'artifact.*', limit: 1000 })
    .filter((e) => (e.type === 'artifact.created' || e.type === 'artifact.updated') && e.actor?.id === worker)
    .map((e) => String(e.data?.artifact ?? ''))
  const out: PublishedPage[] = []
  for (const id of new Set(ids)) {
    const at = core.services.epiphany?.locate?.(id)
    if (!at) continue
    const checked = core.scroll.query({ type: 'artifact.checked', limit: 200 })
      .find((e) => e.data?.artifact === id && e.data?.version === at.latest)
    out.push({
      id,
      title: at.title,
      version: at.latest,
      ...(checked ? { check: { ok: checked.data?.ok === true, problems: ((checked.data?.problems ?? []) as string[]).slice(0, 5) } } : {}),
      text: pageText(core.services.epiphany.readHtml?.(id) ?? ''),
    })
    if (out.length === PAGES) break
  }
  return out
}

/** One plain line a page, for summaries. */
export function publishedLine(p: PublishedPage): string {
  const check = p.check ? (p.check.ok ? 'the hub’s render check passed' : `the hub’s render check found: ${p.check.problems.join('; ')}`) : 'not render checked'
  return `Published the page "${p.title}" (${p.id}, version ${p.version}; ${check}).`
}

/** The pages with their words, for a model that judges the errand. */
export function publishedBlock(pages: PublishedPage[]): string {
  return pages.map((p) => `${publishedLine(p)}\nWhat it says:\n${p.text.slice(0, TEXT_CHARS)}${p.text.length > TEXT_CHARS ? '\n[the rest is left out]' : ''}`).join('\n\n')
}
