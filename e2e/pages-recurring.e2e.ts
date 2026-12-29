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

test('the first date of a series typed on the keyboard sets its rhythm', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Belege', { recurrence: 'weekly' })] })
  const all = async () => (await zendo.state()).tasks as { status: string; plannedDate?: string; regularDates?: unknown }[]
  await page.goto(`${zendo.url}/board`)
  await page.getByText('Belege').first().click()
  const drawer = page.locator('aside').last()
  const day = addDaysISO(today(), 1)
  const field = drawer.getByLabel('Geplant für', { exact: true })
  await field.focus()
  // month, day, year: the order of the test browser's date field
  await page.keyboard.type(`${day.slice(5, 7)}${day.slice(8)}${day.slice(0, 4)}`, { delay: 30 })
  await expect(field).toHaveValue(day)
  await expect(page.getByText('nur diesmal')).toBeHidden()
  await expect.poll(async () => (await all())[0]).toMatchObject({ plannedDate: day })
  expect((await all())[0].regularDates).toBeUndefined()
  await drawer.getByRole('checkbox').first().click()
  await expect.poll(async () => (await all()).find((t) => t.status !== 'done')?.plannedDate).toBe(addDaysISO(day, 7))
})
