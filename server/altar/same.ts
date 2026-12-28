// Whether an errand someone just started by hand is the one a waiting card asks to start.
import type { ScrollEvent } from '../../shared/types.ts'

const words = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

/** `created` is an `errand.created` event; `asked` is what the card would have started. */
export function sameErrand(asked: { project?: string; node?: string; title?: string } | undefined, created: ScrollEvent): boolean {
  if (!asked || asked.project !== created.project) return false
  if (asked.node && created.data?.node) return asked.node === created.data.node
  return words(asked.title) !== '' && words(asked.title) === words(created.data?.title)
}
