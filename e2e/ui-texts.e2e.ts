import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { DEFAULT_SETTINGS } from '../src/domain/types.ts'
import { expect, project, task, test, today } from './fixtures.ts'

const settings = { ...DEFAULT_SETTINGS, locale: 'de' }
const refused = (page: Page, items: { label: string; fields: string[]; collection?: string }[]) =>
  page.addInitScript(
    `localStorage.setItem('zendo.quarantine', ${JSON.stringify(JSON.stringify(items.map((x, i) => ({ collection: 'tasks', id: `x${i}`, record: { id: `x${i}` }, at: '2026-10-01T08:00:00.000Z', ...x }))))})`,
  )

test('the line about records that were not saved leads to their list', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] }, { settings })
  await refused(page, [{ label: 'Kaputt', fields: ['status'] }])
  for (const height of [900, 600]) {
    await page.setViewportSize({ width: 1440, height })
    await page.goto(`${zendo.url}/today`)
    await page.getByRole('link', { name: '1 Eintrag nicht gespeichert' }).filter({ visible: true }).click()
    await expect(page.locator('#refused')).toBeInViewport({ ratio: 1 })
    // and again from the same page
    await page.evaluate('window.scrollTo(0, 0)')
    await page.getByRole('link', { name: '1 Eintrag nicht gespeichert' }).filter({ visible: true }).click()
    await expect(page.locator('#refused')).toBeInViewport({ ratio: 1 })
  }
})

test('what is wrong with a record is said in words and stays readable on a phone', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await zendo.change({ tasks: [task('t1')] }, { settings })
  await refused(page, [{ label: 'Angebot für die Supervisionsreihe mit Kostenaufstellung und Terminvorschlägen', fields: ['estimateMinutes', 'plannedStart'] }])
  await page.goto(`${zendo.url}/settings`)
  const why = page.locator('#refused').getByText('(Aufwand, Beginn)')
  await expect(why).toBeVisible()
  const box = (await why.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(await why.evaluate((e) => e.parentElement!.scrollWidth <= e.parentElement!.clientWidth)).toBe(true)
})

test('a file that cannot be imported names no private record while private items are hidden', async ({ page, zendo }, info) => {
  await zendo.change({ tasks: [task('t1')] }, { settings: { ...settings, hidePrivate: true } })
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Gespeichert auf dem Zendo-Server')).toBeVisible()
  const file = info.outputPath('import.json')
  const tasks = [task('a', { title: 'Offen', status: 'later' }), task('b', { title: 'Geheim eins', status: 'later', private: true }), task('c', { title: 'Geheim zwei', dueDate: 'bald', projectId: 'p' })]
  writeFileSync(file, JSON.stringify({ version: 4, inbox: [], projects: [project('p', { name: 'Geheimprojekt', private: true })], tasks, events: [], blocks: [], reviews: [], settings: { locale: 'de' } }))
  await page.locator('input[accept="application/json"]').setInputFiles(file)
  await expect(page.getByText('Offen (Status); Privat (Status); Privat (Fällig am)')).toBeVisible()
  await expect(page.getByText('Geheim')).toHaveCount(0)
  await page.keyboard.press('h')
  await expect(page.getByText('Offen (Status); Geheim eins (Status); Geheim zwei (Fällig am)')).toBeVisible()
})

test('one of something is said in the singular', async ({ page, zendo }) => {
  await zendo.change({ inbox: [] }, { settings })
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Gespeichert auf dem Zendo-Server')).toBeVisible()
  await page.route('**/api/changes', (r) => r.fulfill({ status: 500, json: { error: 'internal_error' } }))
  await page.keyboard.press('n')
  await page.getByRole('dialog').getByRole('textbox').fill('Notiz')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(page.getByText('1 Änderung wartet', { exact: false })).toBeVisible()
})

test('every box to tick off says what it is for', async ({ page, zendo }) => {
  const more = { plannedDate: today(), projectId: 'p' }
  await zendo.change(
    { projects: [project('p', { name: 'Umbau' })], tasks: [task('a', { title: 'Angebot', ...more }), task('b', { title: 'Bericht', status: 'todo', ...more, plannedStart: '10:00' }), task('c', { title: 'Rest', status: 'todo', projectId: 'p', plannedDate: '2026-01-02' })] },
    { settings },
  )
  for (const [path, names] of [
    ['/today', ['Angebot', 'Bericht', 'Rest']],
    ['/projects/p', ['Angebot', 'Bericht', 'Rest']],
    ['/focus/p', ['Angebot', 'Bericht', 'Rest']],
    ['/board', ['Angebot', 'Bericht', 'Rest']],
    ['/review', ['Angebot', 'Bericht']],
  ] as const) {
    await page.goto(zendo.url + path)
    if (path === '/board') await page.getByRole('button', { name: /^Nächstes Projekt/ }).click()
    for (const name of names) await expect(page.getByRole('checkbox', { name: `Erledigt: ${name}` }).first(), path).toBeVisible()
  }
  await page.getByRole('button', { name: 'Angebot' }).first().click()
  await expect(page.getByRole('dialog').getByRole('checkbox', { name: 'Erledigt: Angebot' })).toBeVisible()
})

test('on a phone long words and links break instead of widening the page', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const word = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenbestellungsformular'
  await zendo.change(
    { projects: [project('p', { name: word, goals: [{ id: 'g', text: word }] })], tasks: [task('a', { title: word, projectId: 'p', plannedDate: today() }), task('b', { title: word, projectId: 'p', status: 'todo' }), task('c', { title: word, projectId: 'p', status: 'done', completedAt: new Date().toISOString() })], inbox: [{ id: 'i', text: `https://example.com/${word}/${word}`, createdAt: '2026-10-01T08:00:00.000Z' }] },
    { settings },
  )
  for (const path of ['/inbox', '/clarify', '/focus/p', '/projects', '/projects/p', '/board', '/review', '/today']) {
    await page.goto(zendo.url + path)
    if (path === '/board') await page.getByRole('button', { name: /^Nächstes Projekt/ }).click()
    await expect(page.locator('main').getByText(/Donau/).or(page.locator('main input')).first()).toBeVisible()
    expect(await page.evaluate('document.documentElement.scrollWidth'), path).toBe(390)
    const wide = await page.evaluate(`[...document.querySelectorAll('main *')].filter((e) => e.children.length === 0 && e.textContent.includes('Donau') && !e.closest('.truncate') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').length`)
    expect(wide, path).toBe(0)
  }
})

test('focus mode speaks of the next step like the rest of the app', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('p', { name: 'Umbau' })] }, { settings })
  await page.goto(`${zendo.url}/focus/p`)
  await expect(page.getByText('Nächster Schritt', { exact: true })).toBeVisible()
  await expect(page.getByPlaceholder('Nächster Schritt …')).toBeVisible()
  await expect(page.getByText(/ächste Aktion/)).toHaveCount(0)
})
