// A project's resources: `.project/resources.yaml`, a YAML list of links, commands, paths and notes to keep at hand.
// Unknown keys are kept as they are. Secrets are refused: they belong in the Ark.
import { existsSync, readFileSync } from 'node:fs'
import YAML from 'yaml'
import type { Resource, ResourceKind } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { redact } from '../scriptorium/redact.ts'
import { slugify, writeFileAtomic } from './paths.ts'

export const RESOURCE_KINDS = new Set<ResourceKind>(['link', 'command', 'path', 'note'])
const LINK_RE = /^https?:\/\/[^\s]+$/i
const SECRET = 'That looks like a secret. Keep it in the Ark and write down its name here.'

export interface ResourceInput {
  kind?: unknown
  label?: unknown
  value?: unknown
  note?: unknown
  group?: unknown
}

function inferKind(value: string): ResourceKind {
  if (LINK_RE.test(value)) return 'link'
  if (/^(\/|~\/)/.test(value) && !value.includes('\n')) return 'path'
  return 'note'
}

function labelFrom(value: string): string {
  if (LINK_RE.test(value)) {
    try { return new URL(value).host } catch { /* fall through */ }
  }
  return value.split('\n')[0].slice(0, 80)
}

function idsIn(data: unknown[]): (string | undefined)[] {
  return data.map((item, i) => {
    if (!item || typeof item !== 'object') return undefined
    const id = (item as Record<string, unknown>).id
    return (typeof id === 'string' || typeof id === 'number') && String(id).trim() ? String(id).trim() : `resource-${i + 1}`
  })
}

export function parseResourcesYaml(raw: string): Resource[] {
  let data: unknown
  try {
    data = YAML.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const ids = idsIn(data)
  const out: Resource[] = []
  data.forEach((item, i) => {
    if (!item || typeof item !== 'object') return
    const r = item as Record<string, unknown>
    const value = r.value === undefined || r.value === null || typeof r.value === 'object' ? '' : String(r.value).trim()
    if (!value) return
    let kind = RESOURCE_KINDS.has(r.kind as ResourceKind) ? (r.kind as ResourceKind) : inferKind(value)
    // a hand-written `javascript:` address is never offered as something to open
    if (kind === 'link' && !LINK_RE.test(value)) kind = 'note'
    const res: Resource = { id: ids[i]!, kind, label: String(r.label ?? '').trim() || labelFrom(value), value }
    for (const key of ['note', 'group'] as const) {
      const v = r[key]
      if (v != null && String(v).trim()) res[key] = String(v).trim()
    }
    out.push(res)
  })
  return out
}

function text(v: unknown, key: string, max: number, oneLine: boolean): string | null {
  if (v === null || v === '') return null
  if (typeof v !== 'string') throw new ToolError(`${key} must be text`, 400)
  const s = (oneLine ? v.replace(/\s+/g, ' ') : v.replace(/\r\n/g, '\n')).trim()
  if (s.length > max) throw new ToolError(`${key} is too long (at most ${max} characters).`, 400)
  if (s && redact(s).hidden > 0) throw new ToolError(SECRET, 400)
  return s || null
}

/** Check the fields sent. `null` clears `note` and `group`. */
function cleanResourceInput(input: ResourceInput): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  if (input.kind !== undefined && input.kind !== null && input.kind !== '') {
    if (!RESOURCE_KINDS.has(input.kind as ResourceKind)) throw new ToolError('kind must be link, command, path or note', 400)
    out.kind = input.kind as string
  }
  if (input.value !== undefined) {
    const value = text(input.value, 'value', 4000, false)
    if (!value) throw new ToolError('value is required: the address, command, path or words to keep', 400)
    out.value = value
  }
  if (input.label !== undefined) out.label = text(input.label, 'label', 200, true)
  if (input.note !== undefined) out.note = text(input.note, 'note', 2000, false)
  if (input.group !== undefined) out.group = text(input.group, 'group', 60, true)
  return out
}

function checkLink(kind: string | null | undefined, value: string): void {
  if (kind === 'link' && !LINK_RE.test(value)) throw new ToolError('A link must start with http:// or https://', 400)
}

function readDoc(file: string): YAML.Document {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const doc = raw.trim() ? YAML.parseDocument(raw) : new YAML.Document([])
  if (doc.errors.length > 0 || !YAML.isSeq(doc.contents)) {
    throw new ToolError('.project/resources.yaml is not a YAML list the hub can read; fix it by hand first.', 409)
  }
  if (!raw.trim()) (doc.contents as YAML.YAMLSeq).flow = false
  return doc
}

function indexOfId(doc: YAML.Document, id: string): number {
  const idx = idsIn(doc.toJS() as unknown[]).indexOf(id)
  if (idx === -1) throw new ToolError(`Resource not found: ${id}`, 404)
  return idx
}

export function addResource(file: string, input: ResourceInput): Resource {
  const fields = cleanResourceInput(input)
  const value = fields.value
  if (!value) throw new ToolError('value is required: the address, command, path or words to keep', 400)
  const kind = fields.kind ?? inferKind(value)
  checkLink(kind, value)
  const label = fields.label || labelFrom(value)
  const doc = readDoc(file)
  const taken = new Set(idsIn(doc.toJS() as unknown[]))
  const base = slugify(label).slice(0, 32).replace(/[-_.]+$/g, '') || 'resource'
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  const item: Record<string, string> = { id, kind, label, value }
  if (fields.note) item.note = fields.note
  if (fields.group) item.group = fields.group
  ;(doc.contents as YAML.YAMLSeq).add(doc.createNode(item))
  writeFileAtomic(file, doc.toString())
  return parseResourcesYaml(doc.toString()).find((r) => r.id === id)!
}

export function updateResource(file: string, id: string, input: ResourceInput): Resource {
  const fields = cleanResourceInput(input)
  const doc = readDoc(file)
  const idx = indexOfId(doc, id)
  const map = (doc.contents as YAML.YAMLSeq).items[idx]
  const before = parseResourcesYaml(doc.toString()).find((r) => r.id === id)
  if (!YAML.isMap(map) || (!before && !fields.value)) throw new ToolError(`Resource not found: ${id}`, 404)
  checkLink(fields.kind ?? before?.kind, fields.value ?? before!.value)
  if (!map.has('id')) map.set('id', id)
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) map.delete(k)
    else map.set(k, v)
  }
  writeFileAtomic(file, doc.toString())
  return parseResourcesYaml(doc.toString()).find((r) => r.id === id)!
}

export function removeResource(file: string, id: string): Resource | undefined {
  const doc = readDoc(file)
  const idx = indexOfId(doc, id)
  const before = parseResourcesYaml(doc.toString()).find((r) => r.id === id)
  ;(doc.contents as YAML.YAMLSeq).items.splice(idx, 1)
  writeFileAtomic(file, doc.toString())
  return before
}
