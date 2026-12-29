import type { Page } from '@playwright/test'
import { event, expect, project, task, test } from './fixtures.ts'

// A Sunday evening: the next day is also the next week.
const SUNDAY = '2026-11-15'
const MONDAY = '2026-11-16'
const lateSunday = (page: Page) => page.clock.install({ time: new Date(`${SUNDAY}T23:58:30+01:00`) })
const pastMidnight = (page: Page) => page.clock.runFor(3 * 60_000)

test('Today left open over midnight becomes the new day', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Sonntagsaufgabe', { plannedDate: SUNDAY }), task('Montagsaufgabe', { plannedDate: MONDAY })] })
  await lateSunday(page)
  await page.goto(`${zendo.url}/today?date=${SUNDAY}`)
  await expect(page.getByText('Sonntag, 15. November')).toBeVisible()
  await page.getByLabel('Notizen').fill('Sonntagsnotiz')
  await pastMidnight(page)
  await expect(page.getByText('Montag, 16. November')).toBeVisible()
  await expect(page.getByText('Montagsaufgabe')).toBeVisible()
  await expect(page.getByText('Liegengeblieben')).toBeVisible()
  await expect(page.getByLabel('Notizen')).toHaveValue('')
  await page.getByLabel('Neue Aufgabe für heute…').fill('Neu am Montag')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await zendo.state()).tasks.find((x: { title: string }) => x.title === 'Neu am Montag')?.plannedDate).toBe(MONDAY)
  expect((await zendo.state()).reviews).toMatchObject([{ date: SUNDAY, notes: 'Sonntagsnotiz' }])
})

test('another day stays where it is over midnight', async ({ page, zendo }) => {
  await lateSunday(page)
  await page.goto(`${zendo.url}/today?date=2026-11-18`)
  await pastMidnight(page)
  await expect(page.getByRole('heading', { name: 'Mittwoch, 18. November' })).toBeVisible()
})

test('week, review and focus follow to the new day', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('p')], tasks: [task('Schritt', { projectId: 'p' })], events: [event('Kickoff', MONDAY, '09:00', '10:00', { projectId: 'p' })] })
  await lateSunday(page)
  await page.goto(`${zendo.url}/week`)
  await expect(page.getByText(/^KW 46/)).toBeVisible()
  await pastMidnight(page)
  await expect(page.getByText(/^KW 46/)).toBeHidden()

  await page.clock.setSystemTime(new Date(`${SUNDAY}T23:58:30+01:00`))
  await page.goto(`${zendo.url}/review`)
  await expect(page.getByText('Morgen · Mo 16. Nov.')).toBeVisible()
  await pastMidnight(page)
  await expect(page.getByText('Morgen · Di 17. Nov.')).toBeVisible()

  await page.clock.setSystemTime(new Date(`${SUNDAY}T23:58:30+01:00`))
  await page.goto(`${zendo.url}/focus/p`)
  await expect(page.getByText('Schritt').first()).toBeVisible()
  await expect(page.getByText('Kickoff')).toBeHidden()
  await pastMidnight(page)
  await expect(page.getByText('Kickoff')).toBeVisible()
})
