import { addDaysISO } from '../src/domain/dates.ts'
import { expect, test, today } from './fixtures.ts'

const noteOf = async (zendo: { state(): Promise<{ reviews: { date: string; notes: string }[] }> }, date: string) => (await zendo.state()).reviews.find((r) => r.date === date)?.notes

test('the note on Today is saved while typing, not only when the field is left', async ({ page, zendo }) => {
  await page.goto(`${zendo.url}/today`)
  await page.getByLabel('Notizen').pressSequentially('Guter Tag')
  await expect.poll(() => noteOf(zendo, today())).toBe('Guter Tag')
})

test('a day change by keyboard or link keeps the note with its own day', async ({ page, zendo }) => {
  await page.goto(`${zendo.url}/today`)
  await page.getByLabel('Notizen').fill('für heute')
  // leaves the page without a blur of the field first
  await page.locator('a[href="/review"]').first().dispatchEvent('click')
  await expect(page.getByLabel('Journal')).toHaveValue('für heute')
  await expect.poll(() => noteOf(zendo, today())).toBe('für heute')
  await page.goto(`${zendo.url}/today?date=${addDaysISO(today(), 1)}`)
  await expect(page.getByLabel('Notizen')).toHaveValue('')
  expect((await zendo.state()).reviews).toHaveLength(1)
})

test('leaving the field without having typed does not take back a change made elsewhere', async ({ page, zendo }) => {
  await zendo.change({ reviews: [{ id: `daily:${today()}`, kind: 'daily', date: today(), notes: 'alt', updatedAt: '2026-01-01T08:00:00.000Z' }] })
  await page.goto(`${zendo.url}/today`)
  const field = page.getByLabel('Notizen')
  await expect(field).toHaveValue('alt')
  await field.focus()
  await zendo.change({ reviews: [{ id: `daily:${today()}`, kind: 'daily', date: today(), notes: 'neu', updatedAt: new Date().toISOString() }] })
  // the app asks the server again when its window gets the focus
  await page.locator('html').evaluate((el) => el.dispatchEvent(new Event('focus', { bubbles: true })))
  await expect(field).toHaveValue('neu')
  await field.blur()
  await page.waitForTimeout(1500)
  expect(await noteOf(zendo, today())).toBe('neu')
})
