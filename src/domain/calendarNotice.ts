/** What Today and Week say about the age of the Outlook calendar; null: nothing, it is current or was never connected. */
export type CalendarNotice = 'signIn' | 'stale' | null

/** The server syncs every 15 minutes: after this long something is wrong, not just late. */
export const CALENDAR_STALE_MS = 2 * 60 * 60_000

export function calendarNotice(status: { connected: boolean; needsSignIn?: boolean; lastSync?: string | null }, connectedBefore: boolean, now: number): CalendarNotice {
  // Without an account there is nothing to sync; that is worth a word only if the owner had connected one.
  if (!status.connected) return connectedBefore ? 'signIn' : null
  if (status.needsSignIn) return 'signIn'
  return status.lastSync && now - Date.parse(status.lastSync) > CALENDAR_STALE_MS ? 'stale' : null
}
