// What can be chosen as "the model for this kind of work", source by source. Shared by Settings › Models and
// the first-run walk, so both offer the same names and save the same ids.
import type { ChoirState, ModelSourceState } from '../../../shared/types'

export interface Pick { id: string; label: string; loaded: boolean; lane?: string }
export interface PickGroup { source: string; label: string; items: Pick[] }

export function modelPicks(choir: ChoirState | null): { picks: PickGroup[]; choosable: Pick[]; first: ModelSourceState | undefined } {
  const sources = choir?.sources ?? []
  const models = choir?.models ?? []
  const circuits = choir?.circuits ?? []
  const first = sources[0]
  // Circuits (seraph/<alias>) are chosen like any model; Seraph picks the hop that serves them.
  const picks: PickGroup[] = sources.map((src, i) => {
    // The source's own prefix is left off what is shown, since the group already names it; what is saved is the whole id.
    const mine: Pick[] = models.filter((m) => m.source === src.id && m.enabled !== false && !circuits.some((c) => c.id === m.id)).map((m) => { const bare = m.id.startsWith(src.id + ':') ? m.id.slice(src.id.length + 1) : m.id; return { id: m.id, label: m.label && m.label !== m.id && m.label !== bare ? (bare === 'local' ? m.label : `${m.label} (${bare})`) : bare, loaded: m.loaded, lane: m.lane } })
    // "local" is the first source's own model. A Seraph lists it itself; any other server is asked for the one it uses unless told otherwise.
    if (i === 0 && src.kind === 'openai' && !mine.some((m) => m.id === 'local')) mine.unshift({ id: 'local', label: `${src.label}'s usual${src.model ? ` (${src.model})` : ' model'}`, loaded: src.reachable, lane: 'local' })
    if (src.kind === 'seraph') mine.push(...circuits.map((c) => ({ id: c.id, label: `${c.name} (circuit, now ${c.where === 'local' ? 'on this machine' : c.where === 'cloud' ? `cloud: ${c.label ?? c.servedBy ?? ''}` : 'dark'})`, loaded: c.where === 'local' || c.where === 'cloud', lane: 'circuit' })))
    return { source: src.id, label: `${src.label}, ${src.where === 'cloud' ? 'cloud' : 'local'}`, items: mine }
  })
  // A hub that tells no sources (an older one, or a member's view) still lists what it has.
  if (!sources.length && models.length) picks.push({ source: '', label: 'Models', items: models.filter((m) => m.enabled !== false).map((m) => ({ id: m.id, label: m.label && m.label !== m.id ? m.label : m.id, loaded: m.loaded, lane: m.lane })) })
  return { picks, choosable: picks.flatMap((p) => p.items), first }
}
