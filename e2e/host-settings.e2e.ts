import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Page } from '@playwright/test'
import { expect, test, task } from './fixtures.ts'

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()

/** Answers the calendar routes as a server with Microsoft 365 configured would. */
async function calendar(page: Page, status: Record<string, unknown>) {
  const now = { connected: true, account: 'me@example.com', lastSync: minutesAgo(5), needsSignIn: false, lastError: null, pending: null, loginError: null, ...status }
  await page.route('**/api/calendar/status', (r) => r.fulfill({ json: now }))
  return now
}

test('Today and Week say how old the calendar is, and lead to the settings', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  const status = await calendar(page, { lastSync: minutesAgo(3 * 60) })
  const notice = page.getByTestId('calendar-notice')
  for (const p of ['/today', '/week']) {
    await page.goto(zendo.url + p)
    await expect(notice).toHaveText(/^Kalender: Stand (Mo|Di|Mi|Do|Fr|Sa|So) \d\d:\d\d$/)
  }
  Object.assign(status, { needsSignIn: true, lastError: { error: 'sign_in_expired', at: minutesAgo(3) } })
  await page.goto(`${zendo.url}/today`)
  await expect(notice).toHaveText('Kalender: Anmeldung abgelaufen')
  await notice.getByRole('link').click()
  await expect(page.getByRole('button', { name: 'Neu anmelden' })).toBeVisible()
})

test('a current calendar, or none at all, is not mentioned', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  const answered = page.waitForResponse('**/api/calendar/status')
  await page.goto(`${zendo.url}/today`) // this server has no Microsoft 365
  await answered
  await expect(page.getByTestId('calendar-notice')).toHaveCount(0)
  await calendar(page, {})
  const again = page.waitForResponse('**/api/calendar/status')
  await page.goto(`${zendo.url}/week`)
  await again
  await expect(page.getByTestId('calendar-notice')).toHaveCount(0)
})

test('signing in again needs no disconnect: code, wait, back to normal', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  const status = await calendar(page, { needsSignIn: true, lastError: { error: 'sign_in_expired', at: minutesAgo(3) } })
  const pending = { userCode: 'ABC-123', verificationUri: 'https://microsoft.com/devicelogin', expiresAt: minutesAgo(-10) }
  await page.route('**/api/calendar/connect', (r) => {
    Object.assign(status, { pending })
    return r.fulfill({ json: { connected: false, account: null, pending } })
  })
  await page.route('**/api/calendar/sync', (r) => r.fulfill({ json: { total: 3, kept: 3, removed: 0, account: 'me@example.com', lastSync: minutesAgo(0) } }))
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Die Anmeldung bei Microsoft ist abgelaufen.')).toBeVisible()
  await page.getByRole('button', { name: 'Neu anmelden' }).click()
  await expect(page.getByText('ABC-123')).toBeVisible()
  Object.assign(status, { pending: null, needsSignIn: false, lastError: null })
  await expect(page.getByText('3 Termine synchronisiert')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('Verbunden als me@example.com')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Jetzt synchronisieren' })).toBeVisible()
  await expect(page.getByText('Die Anmeldung bei Microsoft ist abgelaufen.')).toHaveCount(0)
})

test('a sync that finds the sign-in expired offers the new one at once', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  const status = await calendar(page, {})
  await page.route('**/api/calendar/sync', (r) => {
    Object.assign(status, { needsSignIn: true, lastError: { error: 'sign_in_expired', at: minutesAgo(0) } })
    return r.fulfill({ status: 401, json: { error: 'sign_in_expired' } })
  })
  await page.goto(`${zendo.url}/settings`)
  await page.getByRole('button', { name: 'Jetzt synchronisieren' }).click()
  await expect(page.getByRole('button', { name: 'Neu anmelden' })).toBeVisible()
  await expect(page.getByText('Die Anmeldung bei Microsoft ist abgelaufen.')).toHaveCount(1)
})

test('settings list the TRMNL displays and disconnect one', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  await zendo.stop()
  const db = new DatabaseSync(path.join(zendo.dataDir, 'zendo.db'))
  const add = db.prepare('INSERT INTO trmnl_connections(hash, view, user, account, active, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
  add.run('h1', 'week', 'local', 'eins@example.com', minutesAgo(900), minutesAgo(20))
  add.run('h2', 'todos', 'local', 'zwei@example.com', minutesAgo(800), null)
  db.close()
  await zendo.start({ ZENDO_TRMNL: '1' })
  await page.goto(`${zendo.url}/settings`)
  const first = page.getByRole('listitem').filter({ hasText: 'eins@example.com' })
  await expect(first).toContainText('Woche')
  await expect(first).toContainText('zuletzt abgerufen')
  page.on('dialog', (d) => void d.accept())
  await first.getByRole('button', { name: 'Trennen' }).click()
  await expect(first).toHaveCount(0)
  await expect(page.getByRole('listitem').filter({ hasText: 'zwei@example.com' })).toBeVisible()
})

test('settings show the last backup, and that one failed', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  await zendo.stop()
  await zendo.start() // the daily copy is written at start, once there is data
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByTestId('backup-status')).toContainText('Letzte Sicherungskopie:')
  await expect(page.getByTestId('backup-status')).not.toContainText('fehlgeschlagen')
  await page.route('**/api/backup', (r) => r.fulfill({ json: { lastBackup: minutesAgo(3000), lastError: 'disk full' } }))
  await page.reload()
  await expect(page.getByTestId('backup-status')).toContainText('fehlgeschlagen')
})
