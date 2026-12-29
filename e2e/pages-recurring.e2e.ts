import { addDaysISO } from '../src/domain/dates.ts'
import { expect, task, test, today } from './fixtures.ts'

test('a recurring task moved in the drawer: once by default, from now on when chosen', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Belege', { plannedDate: today(), recurrence: 'weekly' })] })
  const stored = async () => (await zendo.state()).tasks.find((t: { id: string }) => t.id === 'Belege')
  await page.goto(`${zendo.url}/today`)
  await page.getByText('Belege').first().click()
  await expect(page.getByText('nur diesmal')).toBeHidden()
  const moved = addDaysISO(today(), 2)
  await page.locator('aside').last().getByLabel('Geplant für', { exact: true }).fill(moved)
  await expect(page.getByText('nur diesmal')).toBeVisible()
  await expect.poll(async () => (await stored()).regularDates?.plannedDate).toBe(today())
  await page.getByRole('button', { name: 'ab jetzt immer' }).click()
  await expect.poll(async () => (await stored()).recurrenceAnchor).toBe(moved)
  expect((await stored()).regularDates).toBeUndefined()
  await page.getByRole('button', { name: 'nur diesmal' }).click()
  await expect.poll(async () => (await stored()).regularDates?.plannedDate).toBe(today())
})
