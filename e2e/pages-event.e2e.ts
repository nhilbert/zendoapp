import type { Page } from '@playwright/test'
import { event, expect, project, test, today } from './fixtures.ts'

const dialog = (page: Page) => page.locator('form').filter({ has: page.getByRole('button', { name: 'Speichern' }) })

test('a meeting from Outlook: title and time are read there, the own choices are made here', async ({ page, zendo }) => {
  await zendo.change({
    projects: [project('Umbau')],
    events: [event('Jour fixe', today(), '09:00', '10:00', { source: 'm365', externalId: `x#${today()}`, location: 'Raum 3', availability: 'busy' })],
  })
  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: /Jour fixe/ }).click()
  const form = dialog(page)
  await expect(form.getByText('Aus Outlook – Titel und Zeit dort ändern')).toBeVisible()
  await expect(form.getByText('Raum 3')).toBeVisible()
  await expect(form.getByText('09:00–10:00')).toBeVisible()
  for (const label of ['Titel', 'Datum', 'Beginn', 'Ende', 'Ganztägig', 'Ortoptional', 'Besprechungslink']) await expect(form.getByLabel(label, { exact: true })).toHaveCount(0)
  await expect(form.getByRole('button', { name: 'Löschen' })).toHaveCount(0)

  await form.getByLabel('Projekt').selectOption('Umbau')
  await form.getByLabel('Notizen').fill('Zahlen mitbringen')
  await form.getByLabel('Blockiert Zeit').selectOption({ index: 1 })
  // the calendar moves the meeting while the dialog is open
  const [stored] = (await zendo.state()).events
  await zendo.change({ events: [{ ...stored, start: '11:00', end: '12:00' }] })
  await form.getByRole('button', { name: 'Speichern' }).click()
  await expect.poll(async () => (await zendo.state()).events[0]).toMatchObject({ title: 'Jour fixe', start: '11:00', projectId: 'Umbau', notes: 'Zahlen mitbringen', availability: 'free', ownAvailability: true })
})

test('an own meeting stays fully editable', async ({ page, zendo }) => {
  await zendo.change({ events: [event('Coaching', today(), '09:00', '10:00')] })
  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: /Coaching/ }).click()
  await dialog(page).getByLabel('Titel').fill('Coaching B')
  await dialog(page).getByRole('button', { name: 'Speichern' }).click()
  await expect.poll(async () => (await zendo.state()).events[0].title).toBe('Coaching B')
  await page.getByRole('button', { name: /Coaching B/ }).click()
  await dialog(page).getByRole('button', { name: 'Löschen' }).click()
  await expect.poll(async () => (await zendo.state()).events).toEqual([])
})

test('a meeting from a calendar file can be deleted here, and undone', async ({ page, zendo }) => {
  await zendo.change({ events: [event('Altbestand', today(), '09:00', '10:00', { source: 'ics', externalId: `x#${today()}`, notes: 'Absprachen' })] })
  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: /Altbestand/ }).click()
  await dialog(page).getByRole('button', { name: 'Löschen' }).click()
  await expect.poll(async () => (await zendo.state()).events).toEqual([])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await zendo.state()).events[0]?.notes).toBe('Absprachen')
})
