/** A copy of this browser's data taken before the first sync, and whenever the user is asked which side to keep – downloadable from Settings. */
export const PRE_SYNC_BACKUP = 'zendo.pre-sync-backup'

/** localStorage that never throws (blocked, full). */
export const storage = {
  get: (k: string): string | null => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  /** false: not stored */
  set: (k: string, v: string): boolean => {
    try {
      localStorage.setItem(k, v)
      return true
    } catch {
      return false
    }
  },
  /** For what the app needs to go on: when there is no room, an old copy (PRE_SYNC_BACKUP) gives way. */
  setFirst: (k: string, v: string): boolean => {
    if (storage.set(k, v)) return true
    if (storage.get(PRE_SYNC_BACKUP) === null) return false
    storage.remove(PRE_SYNC_BACKUP)
    return storage.set(k, v)
  },
  /** Is there room for so many more characters? */
  hasRoom: (n: number): boolean => {
    const probe = 'zendo.probe'
    const ok = storage.set(probe, 'x'.repeat(n))
    storage.remove(probe)
    return ok
  },
  remove: (k: string): void => {
    try {
      localStorage.removeItem(k)
    } catch {
      /* ignore */
    }
  },
  keys: (): string[] => {
    try {
      return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => k !== null)
    } catch {
      return []
    }
  },
}
