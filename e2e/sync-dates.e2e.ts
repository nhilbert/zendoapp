import { expect, project, test } from './fixtures.ts'

test('a date takes a year of four digits, also when more are typed', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('Umbau')] })
  await page.goto(`${zendo.url}/projects/Umbau`)
  const due = page.locator('input[type="date"]').first()
  await due.click({ position: { x: 14, y: 14 } })
  await page.keyboard.type('05112026', { delay: 20 })
  await page.keyboard.type('7', { delay: 20 })
  await expect(due).toHaveValue(/^\d{4}-/)
  await expect.poll(async () => (await zendo.state()).projects[0].dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
})
