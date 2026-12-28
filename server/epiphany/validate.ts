export const MAX_HTML_BYTES = 2 * 1024 * 1024

export const VALID_CAPABILITIES = new Set(['store', 'submit', 'ask', 'files', 'live', 'query'])

export type OnSubmitTarget =
  | { do: 'note'; notebook?: string; project?: string }
  | { do: 'resume'; errand: string }
  | { do: 'errand'; project: string; title: string; worker?: string }
  | { do: 'senior'; project: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: string[], reasons: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      reasons.push(`Unknown field "${key}" in onSubmit`)
    }
  }
}

function optionalNonEmptyString(val: unknown, name: string, reasons: string[]): string | undefined {
  if (val === undefined) return undefined
  if (typeof val !== 'string' || !val.trim()) {
    reasons.push(`onSubmit.${name} must be a non-empty string`)
    return undefined
  }
  return val.trim()
}

function requiredNonEmptyString(val: unknown, name: string, reasons: string[]): string {
  if (typeof val !== 'string' || !val.trim()) {
    reasons.push(`onSubmit.${name} is required and must be a non-empty string`)
    return ''
  }
  return val.trim()
}

export function validateOnSubmit(
  raw: unknown,
): { ok: true; onSubmit: OnSubmitTarget | undefined } | { ok: false; reasons: string[] } {
  if (raw === undefined || raw === null) return { ok: true, onSubmit: undefined }
  if (!isPlainObject(raw)) {
    return { ok: false, reasons: ['onSubmit must be an object'] }
  }
  const reasons: string[] = []
  const action = raw.do
  if (typeof action !== 'string') {
    return { ok: false, reasons: ['onSubmit.do is required (note, resume, errand, or senior)'] }
  }

  switch (action) {
    case 'note': {
      checkAllowedKeys(raw, ['do', 'notebook', 'project'], reasons)
      const notebook = optionalNonEmptyString(raw.notebook, 'notebook', reasons)
      const project = optionalNonEmptyString(raw.project, 'project', reasons)
      if (reasons.length > 0) return { ok: false, reasons }
      return {
        ok: true,
        onSubmit: {
          do: 'note',
          ...(notebook ? { notebook } : {}),
          ...(project ? { project } : {}),
        },
      }
    }
    case 'resume': {
      checkAllowedKeys(raw, ['do', 'errand'], reasons)
      const errand = requiredNonEmptyString(raw.errand, 'errand', reasons)
      if (reasons.length > 0) return { ok: false, reasons }
      return { ok: true, onSubmit: { do: 'resume', errand } }
    }
    case 'errand': {
      checkAllowedKeys(raw, ['do', 'project', 'title', 'worker'], reasons)
      const project = requiredNonEmptyString(raw.project, 'project', reasons)
      const title = requiredNonEmptyString(raw.title, 'title', reasons)
      const worker = optionalNonEmptyString(raw.worker, 'worker', reasons)
      if (reasons.length > 0) return { ok: false, reasons }
      return {
        ok: true,
        onSubmit: {
          do: 'errand',
          project,
          title,
          ...(worker ? { worker } : {}),
        },
      }
    }
    case 'senior': {
      checkAllowedKeys(raw, ['do', 'project'], reasons)
      const project = requiredNonEmptyString(raw.project, 'project', reasons)
      if (reasons.length > 0) return { ok: false, reasons }
      return { ok: true, onSubmit: { do: 'senior', project } }
    }
    default:
      return { ok: false, reasons: [`Unknown onSubmit.do: ${action} (expected note, resume, errand, or senior)`] }
  }
}

/** Wrap text in a backtick fence longer than any backtick run inside the content so data cannot break out. */
export function fenceBlock(lang: string, content: string): string {
  const runs = content.match(/`+/g)
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0
  const fence = '`'.repeat(Math.max(3, maxRun + 1))
  return `${fence}${lang}\n${content}\n${fence}`
}

function formatValue(val: unknown): string {
  if (val === null || val === undefined) return '_(empty)_'
  if (typeof val === 'string') return val.replace(/\s+/g, ' ').trim() || '_(empty)_'
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  return JSON.stringify(val)
}

/** Render submitted payload into readable markdown lines. */
export function renderReadableData(data: unknown): string {
  if (data === null || data === undefined) return '_(empty submission)_'
  if (typeof data === 'string') return data.trim() || '_(empty submission)_'
  if (typeof data === 'number' || typeof data === 'boolean') return String(data)
  if (Array.isArray(data)) {
    if (data.length === 0) return '_(empty list)_'
    return data.map((item) => `- ${formatValue(item)}`).join('\n')
  }
  if (isPlainObject(data)) {
    const entries = Object.entries(data)
    if (entries.length === 0) return '_(empty object)_'
    return entries.map(([k, v]) => `- **${k}**: ${formatValue(v)}`).join('\n')
  }
  return String(data)
}

export function formatSubmissionJson(data: unknown): string {
  return JSON.stringify(data ?? null, null, 2) ?? 'null'
}


function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, '')
}

function isCrossOriginSrc(rawSrc: string): boolean {
  const src = rawSrc.trim()
  if (!src) return false
  if (src.startsWith('//')) return true
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(src)) return true
  return false
}

export function validateLivePlugins(
  raw: unknown,
): { ok: true; livePlugins: string[] } | { ok: false; reasons: string[] } {
  if (raw === undefined || raw === null) return { ok: true, livePlugins: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, reasons: ['livePlugins must be an array of plugin ids'] }
  }
  const reasons: string[] = []
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.trim())) {
      reasons.push(`Invalid plugin id in livePlugins: ${String(item)}`)
    } else {
      const id = item.trim()
      if (!seen.has(id)) {
        seen.add(id)
        unique.push(id)
      }
    }
  }
  if (reasons.length > 0) return { ok: false, reasons }
  return { ok: true, livePlugins: unique }
}

export function validateCapabilities(caps: unknown): { ok: true; capabilities: string[] } | { ok: false; reasons: string[] } {
  if (caps === undefined) return { ok: true, capabilities: [] }
  if (!Array.isArray(caps)) {
    return { ok: false, reasons: ['capabilities must be an array of strings'] }
  }
  const reasons: string[] = []
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of caps) {
    if (typeof item !== 'string' || !VALID_CAPABILITIES.has(item)) {
      reasons.push(`Unknown capability: ${String(item)}`)
    } else if (!seen.has(item)) {
      seen.add(item)
      unique.push(item)
    }
  }
  if (reasons.length > 0) return { ok: false, reasons }
  return { ok: true, capabilities: unique }
}

export function validateAndPrepareHtml(
  rawHtml: unknown,
  title: string,
): { ok: true; html: string } | { ok: false; reasons: string[] } {
  const reasons: string[] = []

  if (typeof rawHtml !== 'string' || rawHtml.trim().length === 0) {
    return { ok: false, reasons: ['HTML content must be a non-empty string'] }
  }

  if (Buffer.byteLength(rawHtml, 'utf8') > MAX_HTML_BYTES) {
    reasons.push(`HTML content exceeds maximum size of ${MAX_HTML_BYTES} bytes (2 MB)`)
  }

  const stripped = stripHtmlComments(rawHtml)

  // Must parse as HTML: contain at least one HTML element tag.
  if (!/<[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?>/.test(stripped)) {
    reasons.push('Content does not appear to be valid HTML (no HTML element tags found)')
  }

  // Check balanced <script> and <style> tags (common broken-HTML failures from LLM output).
  const scriptOpens = (stripped.match(/<script\b[^>]*>/gi) ?? []).length
  const scriptCloses = (stripped.match(/<\/script\s*>/gi) ?? []).length
  if (scriptOpens !== scriptCloses) {
    reasons.push(`Unbalanced <script> tags (${scriptOpens} open, ${scriptCloses} close)`)
  }
  const styleOpens = (stripped.match(/<style\b[^>]*>/gi) ?? []).length
  const styleCloses = (stripped.match(/<\/style\s*>/gi) ?? []).length
  if (styleOpens !== styleCloses) {
    reasons.push(`Unbalanced <style> tags (${styleOpens} open, ${styleCloses} close)`)
  }

  // Disallow <script src="..."> pointing to another origin or external scheme.
  const scriptTagRe = /<script\b([^>]*)>/gi
  let m: RegExpExecArray | null
  while ((m = scriptTagRe.exec(stripped)) !== null) {
    const attrs = m[1]
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    if (srcMatch) {
      const src = srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? ''
      if (isCrossOriginSrc(src)) {
        reasons.push(`Cross-origin <script src> is not allowed: ${src}`)
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons }
  }

  // Ensure a <title> exists, injecting one from `title` if absent.
  let prepared = rawHtml
  if (!/<title\b[^>]*>[\s\S]*?<\/title\s*>/i.test(stripped)) {
    const titleTag = `<title>${escapeHtml(title || 'Artifact')}</title>`
    if (/<head\b[^>]*>/i.test(prepared)) {
      prepared = prepared.replace(/<head\b[^>]*>/i, (tag) => `${tag}\n${titleTag}`)
    } else if (/<html\b[^>]*>/i.test(prepared)) {
      prepared = prepared.replace(/<html\b[^>]*>/i, (tag) => `${tag}\n<head>${titleTag}</head>`)
    } else if (/^<!doctype\s+html[^>]*>/i.test(prepared.trimStart())) {
      prepared = prepared.replace(/<!doctype\s+html[^>]*>/i, (dt) => `${dt}\n<head>${titleTag}</head>`)
    } else {
      prepared = `<head>${titleTag}</head>\n${prepared}`
    }
  }

  return { ok: true, html: prepared }
}

/** The policy an artifact page is served under. `sandbox` gives the page an origin of its own, in a frame or a tab, so no sign-in travels with what it does. */
export function artifactCsp(origin?: string): string {
  const here = origin ? ` ${origin}` : ''
  return `default-src 'self'${here} 'unsafe-inline' data: blob:; connect-src 'self'${here}; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals`
}

export function injectBridgeScript(
  html: string,
  pass?: { id: string; t: string; base?: boolean; version?: number; subDir?: string; about?: Record<string, unknown> },
): string {
  // `about` is what the page may know of itself (hub.artifact): its title, version and what it was granted.
  const boot = pass ? `<script>window.__hub=${JSON.stringify({ id: pass.id, t: pass.t, ...(pass.about ? { about: pass.about } : {}) }).replace(/</g, '\\u003c')}</script>` : ''
  // Files beside the page are fetched without a sign-in too, so their address carries the pass (and version).
  const verSeg = pass?.version ? `~v${pass.version}/` : ''
  const subSeg = pass?.subDir
    ? `${pass.subDir.split('/').filter(Boolean).map(encodeURIComponent).join('/')}/`
    : ''
  const base = pass?.base
    ? `<base href="/a/${encodeURIComponent(pass.id)}/~${pass.t}/${verSeg}${subSeg}">`
    : ''
  const tag = `${boot}<script src="/a/_bridge.js"></script>`
  // The base goes first in the head, before any stylesheet or script address is read.
  if (base) html = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (open) => `${open}${base}`) : `${base}${html}`
  if (/<\/head\s*>/i.test(html)) {
    return html.replace(/<\/head\s*>/i, (close) => `${tag}\n${close}`)
  }
  if (/<body\b[^>]*>/i.test(html)) {
    return html.replace(/<body\b[^>]*>/i, (open) => `${tag}\n${open}`)
  }
  return `${tag}\n${html}`
}

/** Kinds of file that may sit beside a page. Text only: they arrive as strings. */
export const ASSET_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.txt'])
export const MAX_ASSET_FILES = 64
export const MAX_ASSETS_BYTES = 8 * 1024 * 1024

/**
 * Files beside the page (`assets: { 'style.css': '…' }`). They used to be written unchecked, after the page:
 * an asset named index.html replaced the validated page and ignored its size limit. Now each is named plainly,
 * is of a known kind, fits the limits, and a second HTML page is held to the same rules as the first.
 */
export function prepareAssets(raw: unknown): { ok: true; files: [string, string][] } | { ok: false; reasons: string[] } {
  if (raw === undefined || raw === null) return { ok: true, files: [] }
  if (!isPlainObject(raw)) return { ok: false, reasons: ['assets must be an object of { "path": "content" }'] }
  const reasons: string[] = []
  const files: [string, string][] = []
  let total = 0
  const entries = Object.entries(raw)
  if (entries.length > MAX_ASSET_FILES) reasons.push(`assets: at most ${MAX_ASSET_FILES} files`)
  for (const [rel, content] of entries.slice(0, MAX_ASSET_FILES)) {
    const segs = rel.split('/')
    const ext = (/\.[a-z0-9]+$/i.exec(rel)?.[0] ?? '').toLowerCase()
    if (typeof content !== 'string') { reasons.push(`assets["${rel}"]: content must be text`); continue }
    if (!rel || rel.length > 200 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0') || segs.length > 4
      || segs.some((s) => !s || s === '..' || s.startsWith('.') || s.startsWith('~'))) {
      reasons.push(`assets["${rel}"]: not a plain relative path`)
      continue
    }
    if (rel.toLowerCase() === 'index.html') { reasons.push('assets["index.html"]: the page itself goes in `html`, not in assets'); continue }
    if (rel.toLowerCase() === 'spec.json') { reasons.push('assets["spec.json"]: that name is kept for the blocks of a composed page'); continue }
    if (!ASSET_EXTENSIONS.has(ext)) { reasons.push(`assets["${rel}"]: files of kind "${ext || 'none'}" are not allowed (${[...ASSET_EXTENSIONS].join(' ')})`); continue }
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_HTML_BYTES) { reasons.push(`assets["${rel}"]: larger than ${MAX_HTML_BYTES} bytes (2 MB)`); continue }
    total += bytes
    if (ext === '.html' || ext === '.htm') {
      const check = validateAndPrepareHtml(content, rel)
      if (!check.ok) { reasons.push(...check.reasons.map((r) => `assets["${rel}"]: ${r}`)); continue }
    }
    files.push([rel, content])
  }
  if (total > MAX_ASSETS_BYTES) reasons.push(`assets: larger than ${MAX_ASSETS_BYTES} bytes (8 MB) together`)
  return reasons.length ? { ok: false, reasons } : { ok: true, files }
}
