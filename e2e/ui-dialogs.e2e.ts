import type { Page } from '@playwright/test'
import { DEFAULT_SETTINGS } from '../src/domain/types.ts'
import { type Zendo, event, expect, task, test, today } from './fixtures.ts'

const settings = { ...DEFAULT_SETTINGS, locale: 'de' }
const focusIn = (page: Page, name: string) => page.getByRole('dialog', { name }).evaluate((d) => d.contains(d.ownerDocument.activeElement))

/** This browser holds data the server's new database does not know: Zendo asks which side to keep. */
async function conflict(page: Page, zendo: Zendo) {
  await zendo.change({ tasks: [task('a', { title: 'Offenes' }), task('b', { title: 'Geheimes', private: true })] }, { settings })
  await page.goto(`${zendo.url}/clarify`)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('zendo.db-id'))).toBeTruthy()
  await page.goto('about:blank')
  await zendo.stop()
  zendo.loseData()
  await zendo.start()
  await zendo.change({ inbox: [{ id: 'i1', text: 'Von außen', createdAt: '2026-01-01T08:00:00.000Z' }] })
  await page.goto(`${zendo.url}/inbox`)
  await expect(page.getByRole('dialog')).toBeVisible()
}
const CONFLICT = 'Welche Daten soll Zendo behalten?'

test('dialogs take the focus, keep it while Tab is pressed and give it back', async ({ page, zendo }) => {
  await zendo.change(
    { events: [event('Jour fixe', today(), '10:00', '11:00', { source: 'm365', externalId: 'x' }), event('Eigener', today(), '12:00', '13:00')], tasks: [task('Bericht', { plannedDate: today() })] },
    { settings },
  )
  await page.goto(`${zendo.url}/today`)
  for (const [opener, name] of [
    [page.getByRole('button', { name: 'Jour fixe' }), 'Jour fixe'],
    [page.getByRole('button', { name: 'Eigener' }), 'Eigener'],
    [page.getByRole('button', { name: 'Bericht' }).first(), 'Bericht'],
  ] as const) {
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name })).toHaveAttribute('aria-modal', 'true')
    await expect.poll(() => focusIn(page, name)).toBe(true)
    if (name === 'Eigener') await expect(page.getByLabel('Titel')).toBeFocused()
    for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      expect(await focusIn(page, name), `${name} ${key}`).toBe(true)
    }
    for (let i = 0; i < 40; i++) await page.keyboard.press('Tab')
    expect(await focusIn(page, name), name).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(opener).toBeFocused()
  }
})

test('quick capture over an open action gives the focus back to it', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Bericht', { plannedDate: today() })] }, { settings })
  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: 'Bericht' }).first().focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => focusIn(page, 'Bericht')).toBe(true)
  await page.keyboard.press('n')
  await expect(page.getByRole('dialog', { name: 'Erfassen' }).getByRole('textbox')).toBeFocused()
  await page.keyboard.press('Tab')
  expect(await focusIn(page, 'Erfassen')).toBe(true)
})

test('while the question which data to keep is open, no key reaches the page behind it', async ({ page, zendo }) => {
  await conflict(page, zendo)
  await expect.poll(() => focusIn(page, CONFLICT)).toBe(true)
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab')
    expect(await focusIn(page, CONFLICT)).toBe(true)
  }
  await page.getByRole('heading', { name: CONFLICT }).click()
  await page.keyboard.type('nix')
  await page.keyboard.press('g')
  await page.keyboard.press('t')
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.locator('main input').first()).toHaveValue('')
  // the second step replaces the buttons; the focus goes along
  await page.getByRole('button', { name: 'Daten dieses Browsers behalten' }).click()
  await expect(page.getByRole('button', { name: 'Server ersetzen', exact: true })).toBeVisible()
  await expect.poll(() => focusIn(page, CONFLICT)).toBe(true)
})

test('the question which data to keep names private items only while they are shown', async ({ page, zendo }) => {
  await conflict(page, zendo)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Geheimes')
  await page.keyboard.press('h')
  await expect(dialog).not.toContainText('Geheimes')
  await expect(dialog).toContainText('Offenes, 1 weitere')
})

test('on a phone the answers about which data to keep fit into their buttons', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await conflict(page, zendo)
  for (const name of [/^Daten des Servers/, /^Daten dieses Browsers/]) {
    const room = await page.getByRole('button', { name }).evaluate((b) => ({ over: b.scrollWidth - b.clientWidth, tall: b.scrollHeight - b.clientHeight }))
    expect(room.over).toBeLessThanOrEqual(0)
    expect(room.tall).toBeLessThanOrEqual(0)
  }
})
