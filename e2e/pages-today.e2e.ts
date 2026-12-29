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
