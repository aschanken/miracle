// Files kept with a project: `<path>/files/` for a project the hub keeps, `<path>/.project/files/` for any other.
// Every path is relative to that root, uses forward slashes, and is checked against the root (after symlinks too).
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readSync,
  openSync,
  closeSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import type { Actor, PlanNode, ProjectFile } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { ToolError } from '../core/tools.ts'
import { normalizeFilePath } from './steps.ts'

export const LIST_CAP = 2000
export const READ_CAP = 60 * 1024

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  stl: 'model/stl',
  '3mf': 'model/3mf',
  step: 'model/step',
  stp: 'model/step',
  gcode: 'text/plain; charset=utf-8',
  ino: 'text/plain; charset=utf-8',
  c: 'text/plain; charset=utf-8',
  h: 'text/plain; charset=utf-8',
  cpp: 'text/plain; charset=utf-8',
  py: 'text/plain; charset=utf-8',
  zip: 'application/zip',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
}

/** Files whose words `files.read` gives a model. */
const TEXT_EXTS = new Set(['txt', 'md', 'csv', 'json', 'yaml', 'yml', 'gcode', 'ino', 'c', 'h', 'cpp', 'py', 'toml', 'ini', 'log', 'xml', 'svg', 'html', 'htm', 'ts', 'js', 'sh'])

export const FOLDER_MIME = 'inode/directory'

export function mimeFor(name: string): string {
  return MIME[extname(name).slice(1).toLowerCase()] ?? 'application/octet-stream'
}

/** Pictures, PDFs, text, audio and video open in the browser; everything else downloads. */
export function isInline(mime: string): boolean {
  return /^(image|text|audio|video)\//.test(mime) || mime === 'application/pdf'
}

/** The CSP every served file carries, so an uploaded HTML or SVG page cannot run script on the hub's origin. */
export const FILE_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'"

/** Turn an uploaded name into one safe file name: no separators, no leading dots, no control characters. */
export function sanitizeName(raw: string): string {
  const last = String(raw ?? '').split(/[/\\]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  let name = last.replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/^[.\s]+/, '').trim()
  if (name.length > 180) {
    const ext = extname(name).slice(0, 20)
    name = name.slice(0, 180 - ext.length) + ext
  }
  return name || 'file'
}

function lexists(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}

function within(root: string, target: string): boolean {
  return target === root || target.startsWith(root + sep)
}

export interface ProjectFilesDeps {
  core: Core
  /** the project's files root (not yet made) and display name */
  rootOf(projectId: string): { root: string; name: string }
  plan(projectId: string): PlanNode[]
  /** write files/proof lists onto a step */
  patchStep(projectId: string, nodeId: string, patch: { files?: string[] | null; proof?: string[] | null }): void
  /** something under the files root changed */
  touched(projectId: string): void
  maxFileBytes(): number
}

export interface UploadInput {
  name: string
  data: Buffer
}

export function createProjectFiles(deps: ProjectFilesDeps) {
  const { core } = deps

  function rootDir(projectId: string, make = true): { root: string; name: string } {
    const r = deps.rootOf(projectId)
    if (make) mkdirSync(r.root, { recursive: true })
    return r
  }

  /** Resolve a relative path under the root; refuse `..`, absolute paths and anything a symlink takes outside. */
  function resolveIn(root: string, rel: string): string {
    const abs = resolve(root, ...rel.split('/'))
    if (!within(resolve(root), abs)) throw new ToolError('That path is outside the project\'s files.', 400)
    let probe = abs
    while (!existsSync(probe) && probe !== root && dirname(probe) !== probe) probe = dirname(probe)
    const realRoot = realpathSync(root)
    let realProbe: string
    try {
      realProbe = realpathSync(probe)
    } catch {
      throw new ToolError('That path is outside the project\'s files.', 400)
    }
    if (!within(realRoot, realProbe)) throw new ToolError('That path is outside the project\'s files.', 400)
    // A dangling symlink is not followed by existsSync; refuse it outright.
    if (!existsSync(abs) && lexists(abs)) throw new ToolError('That path is outside the project\'s files.', 400)
    return abs
  }

  function stepsByPath(projectId: string): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const n of deps.plan(projectId)) {
      for (const p of [...(n.files ?? []), ...(n.proof ?? [])]) {
        const list = out.get(p) ?? []
        if (!list.includes(n.id)) list.push(n.id)
        out.set(p, list)
      }
    }
    return out
  }

  function describe(rel: string, st: Stats, steps: Map<string, string[]>): ProjectFile {
    const dir = st.isDirectory()
    const name = rel.split('/').pop() ?? rel
    return {
      path: rel,
      name,
      dir,
      size: dir ? 0 : st.size,
      mtime: st.mtime.toISOString(),
      mime: dir ? FOLDER_MIME : mimeFor(name),
      steps: steps.get(rel) ?? [],
    }
  }

  function walk(root: string, cb: (rel: string, st: Stats) => boolean): void {
    const stack: string[] = ['']
    while (stack.length > 0) {
      const relDir = stack.pop()!
      let entries
      try {
        entries = readdirSync(relDir ? join(root, ...relDir.split('/')) : root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue
        if (!ent.isDirectory() && !ent.isFile()) continue
        const rel = relDir ? `${relDir}/${ent.name}` : ent.name
        let st: Stats
        try {
          st = statSync(join(root, ...rel.split('/')))
        } catch {
          continue
        }
        if (!cb(rel, st)) return
        if (ent.isDirectory()) stack.push(rel)
      }
    }
  }

  function list(projectId: string): ProjectFile[] {
    const { root } = rootDir(projectId, false)
    if (!existsSync(root)) return []
    const steps = stepsByPath(projectId)
    const out: ProjectFile[] = []
    walk(root, (rel, st) => {
      out.push(describe(rel, st, steps))
      return out.length < LIST_CAP
    })
    return out.sort((a, b) => (a.dir === b.dir ? a.path.localeCompare(b.path) : a.dir ? -1 : 1))
  }

  /** How many files (not folders) are kept, for the project's track. */
  function count(projectId: string): { files: number; mtimeMs: number } {
    const { root } = rootDir(projectId, false)
    let st: Stats
    try {
      st = statSync(root)
    } catch {
      return { files: 0, mtimeMs: 0 }
    }
    let files = 0
    walk(root, (_rel, s) => {
      if (s.isFile()) files++
      return files < 100_000
    })
    return { files, mtimeMs: st.mtimeMs }
  }

  function info(projectId: string, rel: string): ProjectFile {
    const { root } = rootDir(projectId)
    const abs = resolveIn(root, rel)
    return describe(rel, statSync(abs), stepsByPath(projectId))
  }

  function uniqueName(dirAbs: string, name: string): string {
    if (!lexists(join(dirAbs, name))) return name
    const ext = extname(name)
    const stem = ext && ext !== name ? name.slice(0, -ext.length) : name
    const suffix = ext && ext !== name ? ext : ''
    for (let n = 2; ; n++) {
      const candidate = `${stem} (${n})${suffix}`
      if (!lexists(join(dirAbs, candidate))) return candidate
    }
  }

  function attach(projectId: string, stepId: string, as: 'files' | 'proof', paths: string[]): void {
    const node = deps.plan(projectId).find((n) => n.id === stepId)
    if (!node) throw new ToolError(`Plan node not found: ${stepId}`, 404)
    const merged = [...new Set([...(node[as] ?? []), ...paths])]
    deps.patchStep(projectId, stepId, { [as]: merged })
  }

  function upload(
    projectId: string,
    files: UploadInput[],
    opts: { dir?: string; step?: string; as?: string },
    actor?: Actor,
  ): ProjectFile[] {
    if (files.length === 0) throw new ToolError('Send at least one file in the "file" field.', 400)
    const max = deps.maxFileBytes()
    for (const f of files) {
      if (f.data.length > max) {
        throw new ToolError(`${sanitizeName(f.name)} is too large (at most ${Math.round(max / (1024 * 1024))} MB a file).`, 413)
      }
    }
    const as = opts.as === undefined || opts.as === '' ? 'files' : opts.as
    if (as !== 'files' && as !== 'proof') throw new ToolError('as must be files or proof', 400)
    const step = opts.step ? String(opts.step).trim() : ''
    if (step && !deps.plan(projectId).some((n) => n.id === step)) {
      throw new ToolError(`Plan node not found: ${step}`, 404)
    }
    const { root, name: projectName } = rootDir(projectId)
    const dirRel = opts.dir && opts.dir.trim() ? normalizeFilePath(opts.dir, 'dir') : ''
    const dirAbs = dirRel ? resolveIn(root, dirRel) : root
    if (existsSync(dirAbs) && !statSync(dirAbs).isDirectory()) throw new ToolError(`${dirRel} is a file, not a folder`, 409)
    mkdirSync(dirAbs, { recursive: true })

    const written: string[] = []
    for (const f of files) {
      const name = uniqueName(dirAbs, sanitizeName(f.name))
      const abs = join(dirAbs, name)
      writeFileSync(abs, f.data, { flag: 'wx' })
      written.push(dirRel ? `${dirRel}/${name}` : name)
    }
    if (step) attach(projectId, step, as, written)
    deps.touched(projectId)
    const steps = stepsByPath(projectId)
    const out = written.map((rel) => describe(rel, statSync(resolveIn(root, rel)), steps))
    core.scroll.append({
      type: 'file.added',
      actor,
      project: projectId,
      summary: written.length === 1 ? `Added ${written[0]} to ${projectName}` : `Added ${written.length} files to ${projectName}`,
      data: { paths: written, ...(step ? { step, as } : {}) },
    })
    return out
  }

  function folder(projectId: string, rawPath: unknown, actor?: Actor): ProjectFile {
    const rel = normalizeFilePath(rawPath)
    const { root, name } = rootDir(projectId)
    const abs = resolveIn(root, rel)
    if (lexists(abs)) {
      if (statSync(abs).isDirectory()) return info(projectId, rel)
      throw new ToolError(`${rel} is already a file`, 409)
    }
    mkdirSync(abs, { recursive: true })
    deps.touched(projectId)
    core.scroll.append({
      type: 'file.added',
      actor,
      project: projectId,
      summary: `Made the folder ${rel} in ${name}`,
      data: { paths: [rel], folder: true },
    })
    return info(projectId, rel)
  }

  /** Rewrite every step's files/proof entries through `map` (null drops an entry). */
  function rewriteRefs(projectId: string, map: (p: string) => string | null): string[] {
    const changed: string[] = []
    for (const n of deps.plan(projectId)) {
      const patch: { files?: string[] | null; proof?: string[] | null } = {}
      for (const key of ['files', 'proof'] as const) {
        const list = n[key]
        if (!list || list.length === 0) continue
        const next = [...new Set(list.map(map).filter((p): p is string => p !== null))]
        if (next.length !== list.length || next.some((p, i) => p !== list[i])) patch[key] = next.length ? next : null
      }
      if (Object.keys(patch).length > 0) {
        deps.patchStep(projectId, n.id, patch)
        changed.push(n.id)
      }
    }
    return changed
  }

  function move(projectId: string, rawFrom: unknown, rawTo: unknown, actor?: Actor): ProjectFile {
    const from = normalizeFilePath(rawFrom, 'from')
    const to = normalizeFilePath(rawTo, 'to')
    const { root, name } = rootDir(projectId)
    const fromAbs = resolveIn(root, from)
    const toAbs = resolveIn(root, to)
    if (!lexists(fromAbs)) throw new ToolError(`No such file: ${from}`, 404)
    if (from === to) return info(projectId, to)
    if (lexists(toAbs)) throw new ToolError(`${to} already exists; choose another name.`, 409)
    if (to.startsWith(`${from}/`)) throw new ToolError('A folder cannot be moved inside itself.', 400)
    mkdirSync(dirname(toAbs), { recursive: true })
    resolveIn(root, to)
    renameSync(fromAbs, toAbs)
    const steps = rewriteRefs(projectId, (p) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p))
    deps.touched(projectId)
    core.scroll.append({
      type: 'file.moved',
      actor,
      project: projectId,
      summary: `Moved ${from} to ${to} in ${name}`,
      data: { from, to, ...(steps.length ? { steps } : {}) },
    })
    return info(projectId, to)
  }

  function remove(projectId: string, rawPath: unknown, actor?: Actor): { ok: true } {
    const rel = normalizeFilePath(rawPath)
    const { root, name } = rootDir(projectId)
    const abs = resolveIn(root, rel)
    if (!lexists(abs)) throw new ToolError(`No such file: ${rel}`, 404)
    const trash = join(root, '.trash')
    mkdirSync(trash, { recursive: true })
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const dest = join(trash, `${ts}-${basename(abs)}`)
    renameSync(abs, lexists(dest) ? `${dest}-${process.hrtime.bigint()}` : dest)
    const steps = rewriteRefs(projectId, (p) => (p === rel || p.startsWith(`${rel}/`) ? null : p))
    deps.touched(projectId)
    core.scroll.append({
      type: 'file.removed',
      actor,
      project: projectId,
      summary: `Put ${rel} in the bin of ${name}`,
      data: { path: rel, trash: `.trash/${basename(dest)}`, ...(steps.length ? { steps } : {}) },
    })
    return { ok: true }
  }

  /** Where a file is on disk, for serving it. */
  function open(projectId: string, rawPath: unknown): { abs: string; name: string; size: number; mime: string; mtime: Date } {
    const rel = normalizeFilePath(rawPath)
    const { root } = rootDir(projectId)
    const abs = resolveIn(root, rel)
    let st: Stats
    try {
      st = statSync(abs)
    } catch {
      throw new ToolError(`No such file: ${rel}`, 404)
    }
    if (!st.isFile()) throw new ToolError(`${rel} is a folder`, 400)
    const name = basename(abs)
    return { abs, name, size: st.size, mime: mimeFor(name), mtime: st.mtime }
  }

  /** A text file's words, at most 60 KB. */
  function readText(projectId: string, rawPath: unknown): { path: string; text: string; truncated: boolean } {
    const f = open(projectId, rawPath)
    const rel = normalizeFilePath(rawPath)
    if (!TEXT_EXTS.has(extname(f.name).slice(1).toLowerCase())) {
      throw new ToolError(`${rel} is not a text file; only its name and size can be read.`, 415)
    }
    const len = Math.min(f.size, READ_CAP)
    const buf = Buffer.alloc(len)
    const fd = openSync(f.abs, 'r')
    try {
      readSync(fd, buf, 0, len, 0)
    } finally {
      closeSync(fd)
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf)
    return { path: rel, text, truncated: f.size > READ_CAP }
  }

  function stream(abs: string, range?: { start: number; end: number }): ReadableStream {
    return Readable.toWeb(createReadStream(abs, range)) as unknown as ReadableStream
  }

  return { list, count, info, upload, folder, move, remove, open, readText, stream, attach }
}

export type ProjectFilesService = ReturnType<typeof createProjectFiles>
