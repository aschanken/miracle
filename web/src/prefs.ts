// What this person has told this browser about how they like Miracle to behave.
// Kept in localStorage, mirrored onto <html> so CSS can answer to it.
import { create } from 'zustand'
import { rite, setRite } from './aether'
import { setSound, sound } from './sound'

interface Prefs {
  /** Show the plain word beside every esoteric name. On until you turn it off. */
  plain: boolean
  rite: 'full' | 'quiet'
  sound: boolean
  /** The first-visit walk has been taken or waved away. */
  initiated: boolean
  /** The walk is showing now. */
  touring: boolean
  setPlain: (on: boolean) => void
  setRite: (level: 'full' | 'quiet') => void
  setSound: (on: boolean) => void
  tour: (on: boolean) => void
}

const root = document.documentElement
const mirror = (plain: boolean, level: string) => { root.dataset.plain = plain ? 'on' : 'off'; root.dataset.rite = level }

export const usePrefs = create<Prefs>((set, get) => ({
  plain: localStorage.getItem('miracle.plain') !== 'off',
  rite: rite.level,
  sound: sound.on,
  initiated: localStorage.getItem('miracle.initiated') === 'yes',
  touring: false,
  setPlain(on) { localStorage.setItem('miracle.plain', on ? 'on' : 'off'); set({ plain: on }); mirror(on, get().rite) },
  setRite(level) { setRite(level); set({ rite: level }); mirror(get().plain, level) },
  setSound(on) { setSound(on); set({ sound: on }) },
  tour(on) { if (!on) localStorage.setItem('miracle.initiated', 'yes'); set({ touring: on, initiated: on ? get().initiated : true }) },
}))
mirror(usePrefs.getState().plain, usePrefs.getState().rite)
