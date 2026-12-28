// The yes to a finished errand. Work that changed files joins the project; work that made something else (a page, an
// answer) has nothing to add, so it is only looked at and put away.
import type { Seal } from '../api'
import { HoldSeal, type Target } from '../sigils'

export const noCode = (seal?: Seal): boolean => seal?.filesChanged === 0
export const keptWord = (seal?: Seal): string => (noCode(seal) ? 'Done.' : 'Kept. It is part of the project now.')

export function KeepWork({ seal, onKeep, to }: { seal?: Seal; onKeep: () => void; to?: Target }) {
  return noCode(seal) ? <button type="button" className="primary" onClick={onKeep}>Looks good</button> : <HoldSeal label="Keep this work" danger={false} to={to} onSeal={onKeep} />
}
export function KeepNote({ seal }: { seal?: Seal }) {
  return <small className="dim">{noCode(seal) ? 'It changed no files, so there is nothing to add to the project.' : 'Hold to add it to the project. History can take it back out.'}</small>
}
