import { event, expect, task, test, today } from './fixtures.ts'

test('overlapping meetings and timed tasks lie side by side and can all be opened', async ({ page, zendo }) => {
  await zendo.change({
    events: [event('Jour fixe', today(), '10:00', '11:00'), event('Beratung', today(), '10:30', '11:30'), event('Danach', today(), '13:00', '14:00')],
    tasks: [task('Bericht', { plannedDate: today(), plannedStart: '10:00', estimateMinutes: 60 }), task('Rechnung', { plannedDate: today(), plannedStart: '10:15', estimateMinutes: 60 })],
  })
  await page.goto(`${zendo.url}/today`)
  const timeline = page.locator('section').first()
  const box = async (name: string) => (await timeline.locator('.absolute.rounded-md').filter({ hasText: name }).first().boundingBox())!
  for (const [left, right] of [['Jour fixe', 'Beratung'], ['Bericht', 'Rechnung']]) {
    const [a, b] = [await box(left), await box(right)]
    expect(a.x + a.width).toBeLessThanOrEqual(b.x)
  }
  expect((await box('Danach')).width).toBeGreaterThan((await box('Jour fixe')).width * 1.8)
  for (const name of ['Jour fixe', 'Beratung']) {
    await timeline.getByRole('button', { name }).click()
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('free time on today is what is left from now, and too much shows as too much', async ({ page, zendo }) => {
  const day = '2026-11-17' // a Tuesday
  await zendo.change({
    events: [event('Morgenrunde', day, '09:00', '10:00'), event('Beratung', day, '15:00', '16:00')],
    tasks: [task('Bericht', { plannedDate: day, estimateMinutes: 120 })],
  })
  await page.clock.install({ time: new Date(`${day}T07:30:00+01:00`) })
  await page.goto(`${zendo.url}/today`)
  await expect(page.getByText('2 h Termine · 2 h geplant · 6 h frei')).toBeVisible()
  await page.clock.setSystemTime(new Date(`${day}T14:00:00+01:00`))
  await page.clock.runFor(61_000)
  await expect(page.getByText(/^1 h Termine · 2 h geplant · 1 h frei/)).toBeVisible()
  await page.clock.setSystemTime(new Date(`${day}T17:00:00+01:00`))
  await page.clock.runFor(61_000)
  await expect(page.getByText(/^0 h Termine · 2 h geplant · 1 h zu viel/)).toBeVisible()
  await page.getByRole('button', { name: '›' }).click()
  await expect(page.getByText('0 h Termine · 0 h geplant · 10 h frei')).toBeVisible()
})
