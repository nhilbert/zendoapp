import { describe, expect, it } from 'vitest'
import { calendarNotice } from './calendarNotice'

const NOW = Date.parse('2026-10-27T12:00:00Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

describe('calendarNotice', () => {
  it('stays quiet while the calendar is current or was never connected', () => {
    expect(calendarNotice({ connected: true, needsSignIn: false, lastSync: ago(119) }, true, NOW)).toBeNull()
    expect(calendarNotice({ connected: false, lastSync: null }, false, NOW)).toBeNull()
    // disconnected on purpose: an old sync time does not count
    expect(calendarNotice({ connected: false, lastSync: ago(9999) }, false, NOW)).toBeNull()
    // connected a moment ago, the first sync is still running
    expect(calendarNotice({ connected: true, lastSync: null }, false, NOW)).toBeNull()
  })
  it('names the age after two hours without a successful sync', () => {
    expect(calendarNotice({ connected: true, needsSignIn: false, lastSync: ago(121) }, true, NOW)).toBe('stale')
  })
  it('asks for a new sign-in at once, also when the account is gone', () => {
    expect(calendarNotice({ connected: true, needsSignIn: true, lastSync: ago(5) }, true, NOW)).toBe('signIn')
    expect(calendarNotice({ connected: false, lastSync: ago(5) }, true, NOW)).toBe('signIn')
  })
})
