import type { Page } from '@playwright/test'
import { DEFAULT_SETTINGS } from '../src/domain/types.ts'
import { type Zendo, event, expect, project, task, test, today } from './fixtures.ts'

const settings = { ...DEFAULT_SETTINGS, locale: 'de' }
const focusIn = (page: Page, name: string) => page.getByRole('dialog', { name }).evaluate((d) => d.contains(d.ownerDocument.activeElement))
const focused = (page: Page) => page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent`)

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

test('on a phone everything in "Mehr" can be tapped while the undo line and trouble are shown', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await zendo.change({ inbox: [{ id: 'i1', text: 'Weg damit', createdAt: '2026-10-01T08:00:00.000Z' }] }, { settings })
  await page.addInitScript(`localStorage.setItem('zendo.quarantine', ${JSON.stringify(JSON.stringify([{ collection: 'tasks', id: 'x1', label: 'Alt', fields: ['status'], record: { id: 'x1' }, at: '2026-10-01T08:00:00.000Z' }]))})`)
  await page.goto(`${zendo.url}/inbox`)
  await page.route('**/api/changes', (r) => r.fulfill({ status: 500, json: { error: 'internal_error' } }))
  await page.getByRole('button', { name: 'Löschen' }).filter({ visible: true }).first().click()
  await expect(page.getByRole('status').filter({ hasText: 'Nicht gespeichert', visible: true })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Gelöscht', visible: true })).toBeVisible()
  await page.getByRole('button', { name: 'Mehr' }).click()
  await page.waitForTimeout(400) // the sheet fades in
  const toggle = page.getByRole('button', { name: /^Privates/ }).filter({ visible: true })
  const free = await toggle.evaluate((b) => {
    const r = b.getBoundingClientRect()
    return [r.top + 2, r.bottom - 2].every((y) => b.contains(b.ownerDocument.elementFromPoint(r.left + r.width / 2, y)))
  })
  expect(free).toBe(true)
  await toggle.click()
  await expect(page.getByRole('button', { name: 'Privates ausgeblendet' }).filter({ visible: true })).toBeVisible()
})

test('on a phone in focus mode the undo button stays on the screen, however long the name', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const long = 'Angebot für die Supervisionsreihe mit Kostenaufstellung und Terminvorschlägen'
  await zendo.change({ projects: [project('p', { name: 'Umbau' })], tasks: [task('t', { title: long, projectId: 'p' })] }, { settings })
  await page.goto(`${zendo.url}/focus/p`)
  await page.getByRole('button', { name: long }).click()
  page.on('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Aktion löschen' }).click()
  const box = (await page.getByRole('button', { name: 'Rückgängig' }).filter({ visible: true }).boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(390)
})

test('after a deletion with the keyboard the focus is on the next row, or on "Rückgängig" when none is left', async ({ page, zendo }) => {
  await zendo.change({ inbox: ['eins', 'zwei', 'drei'].map((text, n) => ({ id: `i${n}`, text, createdAt: `2026-01-01T08:00:0${n}.000Z` })), tasks: [task('Bericht', { plannedDate: today() })] }, { settings })
  await page.goto(`${zendo.url}/inbox`)
  await expect(page.locator('main').getByText('drei')).toBeVisible()
  // the undo line is announced because its region is there before the text
  expect(await page.locator('aside').getByRole('status').count()).toBe(2)
  const remove = (text: string) => page.getByRole('listitem').filter({ hasText: text }).getByRole('button', { name: 'Löschen' })
  await remove('zwei').focus()
  await page.keyboard.press('Enter')
  await expect(remove('eins')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(remove('drei')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => focused(page)).toBe('Rückgängig')

  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: 'Bericht' }).first().focus()
  await page.keyboard.press('Enter')
  page.on('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Aktion löschen' }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => focused(page)).toBe('Rückgängig')
})
