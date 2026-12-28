// The first-run walk: four short steps a new owner takes before the hub is useful (models, agents, reaching it
// from other devices, the look). This file only remembers where the walk stands; views/FirstRun.tsx draws it.
// Kept by this browser: 'open' while it should be showing, 'done' once it was finished, skipped or closed,
// so it never comes back by itself. Settings can open it again at the step it was left on.
import { create } from 'zustand'

/** What the address asked for when the page loaded, kept because the router drops it: ?firstrun=1 and ?installed=1 are for the demo hub. */
export const ASKED = new URLSearchParams(location.search)
const KEY = 'miracle.firstrun', STEP = 'miracle.firstrun.step'
export const FIRST_STEPS = 4
const read = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private window */ } }

interface FirstRun {
  open: boolean
  step: number
  /** shown before, and ended one way or another */
  seen: boolean
  begin: () => void
  to: (step: number) => void
  /** put away for now: it does not come back by itself */
  close: () => void
  /** walked to the end */
  finish: () => void
}
const at = () => Math.min(FIRST_STEPS - 1, Math.max(0, Number(read(STEP)) || 0))

export const useFirstRun = create<FirstRun>((set) => ({
  open: false,
  step: at(),
  seen: read(KEY) === 'done',
  begin() { write(KEY, 'open'); set({ open: true, step: at() }) },
  to(step) { write(STEP, String(step)); set({ step }) },
  close() { write(KEY, 'done'); set({ open: false, seen: true }) },
  finish() { write(KEY, 'done'); write(STEP, '0'); set({ open: false, seen: true, step: 0 }) },
}))
/** The walk was left open (a new owner was just made, or the page reloaded to change the look). */
export const firstRunWaiting = () => read(KEY) === 'open'
/** The first owner was just created at the door: the walk opens as soon as they are in. */
export const firstRunAfterSetup = () => { write(KEY, 'open'); write(STEP, '0') }
