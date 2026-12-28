// A project's parts list: `.project/parts.yaml`, a YAML list. Unknown keys on a part are kept as they are.
import { existsSync, readFileSync } from 'node:fs'
import YAML from 'yaml'
import type { Part, PartStatus } from '../../shared/types.ts'
import { ToolError } from '../core/tools.ts'
import { slugify, writeFileAtomic } from './paths.ts'

export const PART_STATUSES = new Set<PartStatus>(['wanted', 'ordered', 'arrived', 'used'])

export interface PartInput {
  name?: unknown
  qty?: unknown
  price?: unknown
  link?: unknown
  source?: unknown
  status?: unknown
  note?: unknown
  step?: unknown
}

function toPart(item: Record<string, unknown>, fallbackId: string): Part | null {
  const name = typeof item.name === 'string' ? item.name.trim() : ''
  if (!name) return null
  const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : fallbackId
  const qty = typeof item.qty === 'number' && Number.isFinite(item.qty) && item.qty >= 0 ? item.qty : 1
  const status = PART_STATUSES.has(item.status as PartStatus) ? (item.status as PartStatus) : 'wanted'
  const part: Part = { id, name, qty, status }
  if (typeof item.price === 'number' && Number.isFinite(item.price) && item.price >= 0) part.price = item.price
  for (const key of ['link', 'source', 'note', 'step'] as const) {
    const v = item[key]
    if (v != null && String(v).trim()) part[key] = String(v).trim()
  }
  return part
}

export function parsePartsYaml(raw: string): Part[] {
  let data: unknown
  try {
    data = YAML.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const out: Part[] = []
  data.forEach((item, i) => {
    if (item && typeof item === 'object') {
      const p = toPart(item as Record<string, unknown>, `part-${i + 1}`)
      if (p) out.push(p)
    }
  })
  return out
}

function cleanText(v: unknown, key: string, max: number): string | null {
  if (v === null || v === '') return null
  if (typeof v !== 'string') throw new ToolError(`${key} must be a string`, 400)
  const s = v.replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, max) : null
}

function cleanNum(v: unknown, key: string): number | null {
  if (v === null || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new ToolError(`${key} must be a number, 0 or more`, 400)
  return n
}

/** Check a part's fields. `null` clears an optional field. */
export function cleanPartInput(input: PartInput, creating: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (input.name !== undefined || creating) {
    const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : ''
    if (!name) throw new ToolError('name is required', 400)
    out.name = name.slice(0, 200)
  }
  if (input.qty !== undefined) {
    const q = cleanNum(input.qty, 'qty')
    out.qty = q === null ? 1 : q
  }
  if (input.price !== undefined) out.price = cleanNum(input.price, 'price')
  if (input.link !== undefined) {
    const link = cleanText(input.link, 'link', 2000)
    if (link && !/^https?:\/\/[^\s]+$/i.test(link)) throw new ToolError('link must start with http:// or https://', 400)
    out.link = link
  }
  if (input.source !== undefined) out.source = cleanText(input.source, 'source', 200)
  if (input.note !== undefined) out.note = cleanText(input.note, 'note', 2000)
  if (input.step !== undefined) {
    const step = cleanText(input.step, 'step', 128)
    if (step && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(step)) throw new ToolError('step must be a plan step id', 400)
    out.step = step
  }
  if (input.status !== undefined && input.status !== null) {
    if (!PART_STATUSES.has(input.status as PartStatus)) {
      throw new ToolError('status must be wanted, ordered, arrived or used', 400)
    }
    out.status = input.status
  }
  return out
}

function readDoc(file: string): YAML.Document {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const doc = raw.trim() ? YAML.parseDocument(raw) : new YAML.Document([])
  if (doc.errors.length > 0 || !YAML.isSeq(doc.contents)) {
    throw new ToolError('.project/parts.yaml is not a YAML list the hub can read; fix it by hand first.', 409)
  }
  if (!raw.trim()) (doc.contents as YAML.YAMLSeq).flow = false
  return doc
}

function idsOf(doc: YAML.Document): string[] {
  return parsePartsYaml(doc.toString()).map((p) => p.id)
}

function applyFields(map: YAML.YAMLMap, fields: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) map.delete(k)
    else map.set(k, v)
  }
}

export function addPart(file: string, input: PartInput): Part {
  const fields = cleanPartInput(input, true)
  const doc = readDoc(file)
  const taken = new Set(idsOf(doc))
  const base = slugify(String(fields.name)).slice(0, 32).replace(/[-_.]+$/g, '') || 'part'
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  const map = doc.createNode({ id }) as YAML.YAMLMap
  applyFields(map, { name: fields.name, qty: 1, status: 'wanted', ...fields })
  const seq = doc.contents as YAML.YAMLSeq
  seq.add(map)
  writeFileAtomic(file, doc.toString())
  return parsePartsYaml(doc.toString()).find((p) => p.id === id)!
}

function findIndex(doc: YAML.Document, partId: string): number {
  const ids = (doc.contents as YAML.YAMLSeq).items.map((it, i) => {
    if (!YAML.isMap(it)) return undefined
    const id = it.get('id')
    return typeof id === 'string' && id.trim() ? id.trim() : `part-${i + 1}`
  })
  const idx = ids.indexOf(partId)
  if (idx === -1) throw new ToolError(`Part not found: ${partId}`, 404)
  return idx
}

export function updatePart(file: string, partId: string, input: PartInput): { before: Part; after: Part } {
  const fields = cleanPartInput(input, false)
  const doc = readDoc(file)
  const idx = findIndex(doc, partId)
  const before = parsePartsYaml(doc.toString()).find((p) => p.id === partId)!
  const map = (doc.contents as YAML.YAMLSeq).items[idx] as YAML.YAMLMap
  if (!map.has('id')) map.set('id', partId)
  applyFields(map, fields)
  writeFileAtomic(file, doc.toString())
  const after = parsePartsYaml(doc.toString()).find((p) => p.id === partId)!
  return { before, after }
}

export function removePart(file: string, partId: string): Part {
  const doc = readDoc(file)
  const idx = findIndex(doc, partId)
  const before = parsePartsYaml(doc.toString()).find((p) => p.id === partId)!
  ;(doc.contents as YAML.YAMLSeq).items.splice(idx, 1)
  writeFileAtomic(file, doc.toString())
  return before
}

/** A readable line for a part whose status changed: "WS2812B strip arrived". */
export function partStatusSummary(part: Part): string {
  switch (part.status) {
    case 'ordered': return `${part.name} ordered`
    case 'arrived': return `${part.name} arrived`
    case 'used': return `${part.name} used`
    default: return `${part.name} wanted again`
  }
}
