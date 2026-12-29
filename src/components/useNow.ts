import { useSyncExternalStore } from 'react'
import { type HHMM, type ISODate } from '@/domain/types'
import { nowHHMM, todayISO } from '@/domain/dates'

/**
 * The clock of the pages: one timer on the full minute, plus a look whenever the app comes back to the
 * front (timers sleep with the computer or a hidden tab). Pages left open over midnight follow to the new day.
 */
const listeners = new Set<() => void>()
let timer = 0
const tell = () => listeners.forEach((l) => l())
const tick = () => {
  tell()
  timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20)
    document.addEventListener('visibilitychange', tell)
    window.addEventListener('focus', tell)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', tell)
    window.removeEventListener('focus', tell)
  }
}

/** Today's date; renders again only when the day changes. */
export const useToday = (): ISODate => useSyncExternalStore(subscribe, todayISO)

/** Today and the time of day, minute by minute. */
export function useNow(): { today: ISODate; now: HHMM } {
  return { today: useToday(), now: useSyncExternalStore(subscribe, nowHHMM) }
}
