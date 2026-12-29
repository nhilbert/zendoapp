import type { Page } from '@playwright/test'
import { event, expect, project, task, test } from './fixtures.ts'

// A Sunday evening: the next day is also the next week.
const SUNDAY = '2026-11-15'
const MONDAY = '2026-11-16'
const lateSunday = (page: Page) => page.clock.install({ time: new Date(`${SUNDAY}T23:58:30+01:00`) })
/** The clock jumps: a request under way would run into its time limit, so the note is stored first. */
const stored = (zendo: { state: () => Promise<{ reviews: { notes: string }[] }> }, notes: string) => expect.poll(async () => (await zendo.state()).reviews.map((r) => r.notes)).toEqual([notes])
const pastMidnight = (page: Page) => page.clock.runFor(3 * 60_000)

test('Today left open over midnight becomes the new day', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Sonntagsaufgabe', { plannedDate: SUNDAY }), task('Montagsaufgabe', { plannedDate: MONDAY })] })
  await lateSunday(page)
  await page.goto(`${zendo.url}/today?date=${SUNDAY}`)
  await expect(page.getByText('Sonntag, 15. November')).toBeVisible()
  await page.getByLabel('Notizen').fill('Sonntagsnotiz')
  await page.getByLabel('Notizen').blur()
  await stored(zendo, 'Sonntagsnotiz')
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

test('a note being written over midnight stays with its day until the field is left', async ({ page, zendo }) => {
  await lateSunday(page)
  await page.goto(`${zendo.url}/today`)
  await page.getByLabel('Notizen').focus()
  await page.keyboard.type('Heute war')
  await stored(zendo, 'Heute war')
  await pastMidnight(page)
  await expect(page.getByText('Montag, 16. November')).toBeVisible()
  await page.keyboard.type(' schön, nichts fehlt')
  await expect(page.getByLabel('Notizen')).toHaveValue('Heute war schön, nichts fehlt')
  await expect(page.getByText('Notizen zum Tag · So')).toBeVisible()
  await page.getByLabel('Notizen').blur()
  await expect(page.getByLabel('Notizen')).toHaveValue('')
  await page.getByLabel('Notizen').fill('Montag')
  await page.clock.runFor(2_000)
  await expect.poll(async () => (await zendo.state()).reviews.map((r: { date: string; notes: string }) => [r.date, r.notes]).sort()).toEqual([
    [SUNDAY, 'Heute war schön, nichts fehlt'],
    [MONDAY, 'Montag'],
  ])
  expect((await zendo.state()).settings?.hidePrivate).toBeFalsy()
})

test('letters typed into a field that goes away do not act as shortcuts', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('Umbau')] })
  await page.goto(`${zendo.url}/today`)
  const field = page.getByPlaceholder('Nächsten Schritt anlegen…')
  await field.focus()
  await page.keyboard.type('Ange')
  await zendo.change({ tasks: [task('Schritt', { projectId: 'Umbau' })] })
  await page.locator('html').evaluate((el) => el.dispatchEvent(new Event('focus', { bubbles: true })))
  await expect(async () => {
    await page.keyboard.type('b')
    expect(await field.count()).toBe(0)
  }).toPass({ intervals: [50] })
  await page.keyboard.type('hn')
  await expect(page.getByRole('button', { name: 'Privates sichtbar' })).toBeVisible()
  await expect(page.locator('form textarea')).toHaveCount(0)
  await page.waitForTimeout(2_100)
  await page.keyboard.press('h')
  await expect(page.getByRole('button', { name: 'Privates sichtbar' })).toBeHidden()
})

test('project pages follow the clock, and Clarify left open suggests today for a meeting', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('p')], events: [event('Abendtermin', SUNDAY, '22:00', '23:59', { projectId: 'p' })], inbox: [{ id: 'i', text: 'Treffen', createdAt: '2026-01-01T08:00:00.000Z' }] })
  await lateSunday(page)
  for (const path of ['projects', 'projects/p']) {
    await page.goto(`${zendo.url}/${path}`)
    await expect(page.getByText(/22:00/).first()).toBeVisible()
    await pastMidnight(page)
    await expect(page.getByText(/22:00/)).toHaveCount(0)
    await page.clock.setSystemTime(new Date(`${SUNDAY}T23:58:30+01:00`))
  }
  await page.goto(`${zendo.url}/clarify`)
  await expect(page.getByText('Was ist das?')).toBeVisible()
  await pastMidnight(page)
  await page.keyboard.press('3')
  await expect(page.locator('input[type=date]')).toHaveValue(MONDAY)
})
