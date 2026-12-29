/** A signed-in owner has this long to finish the connection they started in Settings. */
export const ARM_TTL_MS = 10 * 60_000

/**
 * "Connect …" in Settings opens a window for exactly one new connection by that user (an agent in
 * server/oauth.ts, a display in server/trmnl.ts; each has its own). Hosted, a link that arrives without the
 * owner having started a connection leads to nothing. Kept in memory: a restart closes the window.
 */
export class Arming {
  private expires = new Map<string, number>()

  arm(user: string): number {
    const until = Date.now() + ARM_TTL_MS
    this.expires.set(user, until)
    return until
  }

  until(user: string): number | null {
    const until = this.expires.get(user)
    return until !== undefined && until > Date.now() ? until : null
  }

  /** Uses the window up; false when it is not (or no longer) open. */
  consume(user: string): boolean {
    const open = this.until(user) !== null
    this.expires.delete(user)
    return open
  }
}
