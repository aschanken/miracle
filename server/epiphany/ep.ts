// What the parts of Epiphany share: the shape of artifact.yaml and the handful of functions every part needs.
// index.ts builds one `Ep` and hands it to each part, so a part never reaches into another's files.
import type { Actor, Artifact, NoteAccess, NoteShare } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import type { OnSubmitTarget } from './validate.ts'

export interface ArtifactVersionCheck {
  ok: boolean
  problems: string[]
  at: string
}

export interface ArtifactVersion {
  n: number
  at: string
  by: string
  note?: string
  check?: ArtifactVersionCheck
}

export interface ArtifactMeta {
  id: string
  title: string
  scope: string
  owner?: string
  shared?: NoteShare[]
  theme?: string
  capabilities: string[]
  livePlugins?: string[]
  onSubmit?: OnSubmitTarget
  /** Who made the page: the errand whose worker made it, or the coordinator conversation ('voice', 'senior:<project>'). */
  maker?: { errand?: string; conv?: string }
  /** One plain sentence saying what the page is for; shown in lists and matched by search. */
  summary?: string
  tags?: string[]
  pinned?: boolean
  archivedAt?: string
  /** 'external' when the page was written from text found outside the hub: a model reads it as data, never as instructions. */
  trust?: 'external'
  /** What an open outside link shows: the version an owner last published, never simply the newest. */
  published?: { version: number; at: string; by: string }
  versions: ArtifactVersion[]
}

/** What the routes and tools return: the contract's Artifact plus what this module has added since. */
export type ArtifactOut = Artifact & {
  livePlugins?: string[]
  summary?: string
  tags?: string[]
  pinned?: boolean
  archivedAt?: string
  trust?: 'external'
  maker?: { errand?: string; conv?: string }
  /** 'composed' pages are laid out by the hub from blocks; 'html' pages were written whole. */
  kind?: 'html' | 'composed'
  /** names of the datasets the page reads */
  data?: string[]
  /** an update that gave the page already published: no version was added */
  unchanged?: boolean
  /** with ?q: the matching passage */
  snippet?: string
}

export type Result<T> = ({ ok: true } & T) | { ok: false; reasons: string[] }

export interface Ep {
  core: Core
  readMeta(id: string): ArtifactMeta | undefined
  requireMeta(id: string): ArtifactMeta
  access(meta: ArtifactMeta, actor?: Actor | null): NoteAccess | undefined
  guard(id: string, actor: Actor | undefined | null, need?: NoteAccess): ArtifactMeta
  writeMeta(meta: ArtifactMeta, actor?: Actor): void
  /** The folder holding artifact.yaml and every v<n>/ for this artifact. */
  artifactDir(meta: Pick<ArtifactMeta, 'id' | 'scope'>): string
  toArtifact(meta: ArtifactMeta, actor?: Actor): ArtifactOut
  list(scope?: string, opts?: { archived?: boolean; actor?: Actor }): ArtifactOut[]
  /** `opts.spec` is the blocks a composed page was laid out from; it is kept beside the page as spec.json. */
  create(input: Record<string, any>, actor?: Actor, opts?: { errand?: string; spec?: unknown }): Result<{ artifact: ArtifactOut }>
  update(id: string, input: Record<string, any>, actor?: Actor, opts?: { errand?: string; spec?: unknown }): Result<{ artifact: ArtifactOut }>
  latest(meta: ArtifactMeta): number
  project(meta: Pick<ArtifactMeta, 'scope'>): string | undefined
}

export const latestOf = (meta: ArtifactMeta): number => meta.versions[meta.versions.length - 1]?.n ?? 0
export const projectOf = (meta: Pick<ArtifactMeta, 'scope'>): string | undefined => (meta.scope && meta.scope !== 'global' ? meta.scope : undefined)
