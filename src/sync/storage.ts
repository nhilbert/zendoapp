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
