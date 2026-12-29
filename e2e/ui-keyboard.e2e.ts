import { expect, test, project, task, today } from './fixtures.ts'
import type { Locator, Page } from '@playwright/test'
import { DEFAULT_SETTINGS } from '../src/domain/types.ts'

const settings = { ...DEFAULT_SETTINGS, locale: 'de', workDays: [1, 2, 3, 4, 5, 6, 7] }
const live = (page: Page) => page.getByRole('status').filter({ hasText: /\S/ })
const drawer = (page: Page) => page.getByRole('combobox', { name: /^Projekt/ })

/** Holds the card with Space and moves it with an arrow until the announcement names the target. */
async function dragByKeyboard(page: Page, card: Locator, arrow: string, target: RegExp) {
  await card.focus()
  await page.keyboard.press('Space')
  await expect(live(page)).toContainText(/aufgenommen|über/) // the target below follows at once
  for (let i = 0; i < 60 && !target.test((await live(page).textContent()) ?? ''); i++) {
    await page.keyboard.press(arrow)
    await page.waitForTimeout(40) // the target is worked out after the next render
  }
  await expect(live(page)).toContainText(target)
}

test('Today: Space ticks off, Enter opens, Space on the row itself moves it', async ({ page, zendo }) => {
  const state = async () => (await zendo.state()).tasks.find((t: { id: string }) => t.id === 't1')
  await zendo.change({ tasks: [task('t1', { title: 'Angebot', plannedDate: today() })] }, { settings })
  await page.goto(`${zendo.url}/today`)
  const row = page.getByRole('button', { name: 'Angebot' })
  const check = row.getByRole('checkbox')
  await check.focus()
  await page.keyboard.press('Space')
  await expect(check).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Enter')
  await expect(check).toHaveAttribute('aria-checked', 'false')
  await expect(drawer(page)).toHaveCount(0)

  await row.focus()
  await page.keyboard.press('Enter')
  await expect(drawer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)

  await dragByKeyboard(page, row, 'ArrowDown', /Angebot über „Kandidaten/)
  expect(await live(page).textContent()).not.toMatch(/draggable|task:|t1/)
  await page.keyboard.press('Space')
  await expect.poll(async () => (await state()).plannedDate).toBeUndefined()
})

test('Board: Enter opens a card, a card can be dragged with keyboard and mouse', async ({ page, zendo }) => {
  const status = async () => (await zendo.state()).tasks[0].status
  await zendo.change({ tasks: [task('t1', { title: 'Angebot', status: 'next' })] }, { settings })
  await page.goto(`${zendo.url}/board`)
  const card = page.getByRole('button', { name: 'Angebot' })
  await card.focus()
  await page.keyboard.press('Enter')
  await expect(drawer(page)).toBeVisible()
  await page.keyboard.press('Escape')

  await dragByKeyboard(page, card, 'ArrowRight', /Angebot über „Zu tun/)
  await page.keyboard.press('Space')
  await expect.poll(status).toBe('todo')

  const from = (await card.boundingBox())!
  const to = (await page.getByText('Warten auf', { exact: true }).first().boundingBox())!
  await page.mouse.move(from.x + 60, from.y + 15)
  await page.mouse.down()
  await page.mouse.move(from.x + 90, from.y + 40, { steps: 5 })
  await page.mouse.move(to.x + 40, to.y + 80, { steps: 10 })
  await page.mouse.up()
  await expect.poll(status).toBe('waiting')
  await expect(drawer(page)).toHaveCount(0)
})

test('Week: resize and remove a block with the keyboard; Space on the block moves it', async ({ page, zendo }) => {
  const blocks = async () => (await zendo.state()).blocks
  await zendo.change({ projects: [project('p', { name: 'Nord' })], blocks: [{ id: 'b1', date: today(), projectId: 'p', size: 0.5 }] }, { settings })
  await page.goto(`${zendo.url}/week`)
  const size = page.getByRole('button', { name: '½', exact: true })
  await size.focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await blocks())[0].size).toBe(0.75)
  await page.keyboard.press('Space')
  await expect.poll(async () => (await blocks())[0].size).toBe(1)

  const chip = page.getByRole('button', { name: /^Nord ?1/ })
  const arrow = new Date(`${today()}T12:00`).getDay() === 0 ? 'ArrowUp' : 'ArrowDown' // stay within this week
  const ownDay = new Intl.DateTimeFormat('de', { day: 'numeric', month: 'short' }).format(new Date(`${today()}T12:00`))
  await dragByKeyboard(page, chip, arrow, new RegExp(`Nord über „(?!.* ${ownDay.replaceAll('.', '\\.')}“)`))
  await page.keyboard.press('Space')
  await expect.poll(async () => (await blocks())[0].date).not.toBe(today())

  const remove = page.getByRole('button', { name: 'Entfernen', exact: true })
  await remove.focus()
  await expect(remove).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await blocks()).length).toBe(0)
})

test('Projects: Enter opens, Space reorders', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('a', { name: 'Alpha', order: 1000 }), project('b', { name: 'Beta', order: 2000 })] }, { settings })
  await page.goto(`${zendo.url}/projects`)
  const alpha = page.getByRole('link', { name: /Alpha/ })
  await dragByKeyboard(page, alpha, 'ArrowDown', /Alpha über „Beta/)
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Space')
  await expect.poll(async () => (await page.getByRole('link', { name: /Alpha|Beta/ }).allTextContents()).map((s) => s.slice(0, 4))).toEqual(['Beta', 'Alph'])
  await page.waitForTimeout(350) // a click right after a drop is the drop's own
  await alpha.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/projects\/a$/)
})
