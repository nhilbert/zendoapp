import type { Page } from '@playwright/test'
import { event, expect, project, task, test, today } from './fixtures.ts'

const item = (text: string, n: number) => ({ id: `i${n}`, text, createdAt: `2026-01-01T08:00:0${n}.000Z` })
const line = (page: Page, name: string) => page.getByRole('status').filter({ hasText: `Gelöscht: ${name}`, visible: true })

test('a trash key held down in Clarify drops one item, and undo brings it back', async ({ page, zendo }) => {
  await zendo.change({ inbox: ['eins', 'zwei', 'drei'].map(item) })
  await page.goto(`${zendo.url}/clarify`)
  await expect(page.getByText('1 von 3')).toBeVisible()
  await page.keyboard.down('6')
  await page.keyboard.down('6') // auto-repeat
  await page.keyboard.down('6')
  await page.keyboard.up('6')
  await expect(line(page, 'eins')).toBeVisible()
  await expect.poll(async () => (await zendo.state()).inbox.length).toBe(2)
  await page.keyboard.press('Control+z')
  await expect(line(page, 'eins')).toBeHidden()
  await expect.poll(async () => (await zendo.state()).inbox.length).toBe(3)
})

test('deleting a project says what goes with it; undo restores all of it on the server', async ({ page, zendo }) => {
  await zendo.change({
    projects: [project('Umbau')],
    tasks: [task('Schritt', { projectId: 'Umbau' }), task('Danach', { projectId: 'Umbau', status: 'todo' })],
    blocks: [{ id: 'b', date: today(), projectId: 'Umbau', size: 0.5 }],
    events: [event('Jour fixe', today(), '09:00', '10:00', { projectId: 'Umbau' })],
  })
  await page.goto(`${zendo.url}/projects/Umbau`)
  let question = ''
  page.on('dialog', (d) => {
    question = d.message()
    void d.accept()
  })
  await page.getByRole('button', { name: 'Projekt löschen' }).click()
  await expect(line(page, 'Umbau')).toBeVisible()
  for (const part of ['„Umbau“', '2 Aktionen', '1 Wochenblock', '1 Termin', 'Archiviert']) expect(question).toContain(part)
  await expect.poll(async () => (await zendo.state()).tasks.length).toBe(0)
  await line(page, 'Umbau').getByRole('button', { name: 'Rückgängig' }).click()
  await expect.poll(async () => (await zendo.state()).tasks.length).toBe(2)
  const state = await zendo.state()
  expect([state.projects[0].id, state.blocks[0].projectId, state.events[0].projectId]).toEqual(['Umbau', 'Umbau', 'Umbau'])
})

test('on a phone the line sits above the navigation, does not name private items and goes away', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.clock.install()
  await zendo.change({ tasks: [task('Arzt', { private: true, plannedDate: today() })] })
  await page.goto(`${zendo.url}/today`)
  await page.getByText('Arzt').first().click()
  page.on('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Löschen' }).click()
  await expect(line(page, 'Arzt')).toBeVisible()
  const box = await line(page, 'Arzt').boundingBox()
  const nav = await page.locator('nav').last().boundingBox()
  expect(box!.y + box!.height).toBeLessThanOrEqual(nav!.y)
  await page.keyboard.press('h')
  await expect(line(page, 'privater Eintrag')).toBeVisible()
  await page.clock.runFor(31_000)
  await expect(line(page, 'privater Eintrag')).toBeHidden()
})
