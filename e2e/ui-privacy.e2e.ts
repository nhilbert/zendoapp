import { expect, test, event, project, task, today } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { DEFAULT_SETTINGS } from '../src/domain/types.ts'

const settings = { ...DEFAULT_SETTINGS, locale: 'de' }
const SECRETS = /Geheim/
const addDays = (n: number) => new Date(Date.parse(today()) + n * 86_400_000).toISOString().slice(0, 10)

/** Everything a reader or a screen reader gets: text, titles, labels, field values and the options of pickers. */
const everything = (page: Page): Promise<string> =>
  page.evaluate(`[
    document.title,
    document.body.textContent,
    ...[...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => a.value)),
    ...[...document.querySelectorAll('input,textarea')].map((el) => el.value),
  ].join('\\n')`)

test('while hiding, no list or picker names anything private, by flag or by project', async ({ page, zendo }) => {
  const late = { start: '23:00', end: '23:30' } // still ahead at any time the test runs
  await zendo.change(
    {
      projects: [project('work', { name: 'Kundenprojekt', dueDate: today() }), project('home', { name: 'Geheimprojekt', private: true, dueDate: today() })],
      tasks: [
        task('w1', { title: 'Angebot', projectId: 'work', plannedDate: today() }),
        task('w2', { title: 'Geheimer Schritt', projectId: 'work', status: 'todo', private: true, plannedDate: today(), dueDate: today() }),
        task('h1', { title: 'Geheime Aufgabe', projectId: 'home', plannedDate: today() }),
        task('h2', { title: 'Geheim erledigt', projectId: 'home', status: 'done', completedAt: new Date().toISOString() }),
      ],
      events: [
        event('m1', today(), late.start, late.end, { title: 'Geheimtermin', projectId: 'home', location: 'Geheimort', joinUrl: 'https://zoom.us/j/Geheim' }),
        event('m2', addDays(1), '09:00', '10:00', { title: 'Geheimsprechstunde', private: true, projectId: 'work' }),
        event('m3', today(), late.start, late.end, { title: 'Kundentermin' }),
      ],
      blocks: [{ id: 'b1', date: today(), projectId: 'home', size: 0.5, note: 'Geheimnotiz' }],
      inbox: [{ id: 'i1', text: 'Notiz', createdAt: '2026-01-01T08:00:00.000Z' }],
    },
    { settings: { ...settings, hidePrivate: true } },
  )
  for (const path of ['/today', '/week', '/inbox', '/clarify', '/projects', '/projects/work', '/focus/work', '/board', '/review', `/review?mode=weekly`, '/settings']) {
    await page.goto(zendo.url + path)
    await expect(page.locator('main'), path).toBeVisible()
    if (path === '/today' || path === '/week') await expect(page.getByText('Privater Termin').first()).toBeVisible()
    if (path.endsWith('/work')) await expect(page.getByText('Angebot').first()).toBeVisible()
    expect(await everything(page), path).not.toMatch(SECRETS)
  }
  await page.goto(`${zendo.url}/board`)
  await page.getByTitle('Projekt wählen').click()
  await expect(page.getByRole('option', { name: 'Kundenprojekt' })).toBeVisible()
  expect(await everything(page), 'board scope').not.toMatch(SECRETS)

  await page.goto(`${zendo.url}/projects/work`)
  await page.getByRole('button', { name: 'Angebot' }).click()
  await expect(page.getByRole('combobox', { name: /^Projekt/ })).toHaveValue('work')
  expect(await everything(page), 'task drawer').not.toMatch(SECRETS)

  await page.goto(`${zendo.url}/today`)
  await page.getByRole('button', { name: /Kundentermin/ }).click()
  await expect(page.getByLabel('Titel')).toHaveValue('Kundentermin')
  expect(await everything(page), 'event dialog').not.toMatch(SECRETS)
})

test('a private item opened on purpose stays usable; its project is not named', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('home', { name: 'Geheimprojekt', private: true })], tasks: [task('h1', { title: 'Geheime Aufgabe', projectId: 'home' })] }, { settings: { ...settings, hidePrivate: true } })
  await page.goto(`${zendo.url}/projects/home`)
  await page.getByRole('button', { name: 'Geheime Aufgabe' }).click()
  const picker = page.getByRole('combobox', { name: /^Projekt/ })
  await expect(picker).toHaveValue('home')
  await expect(picker.locator('option:checked')).toHaveText('Privates Projekt')
})

test('a hidden private next action is reported without its title and not replaced by a new task', async ({ page, zendo }) => {
  await zendo.change({ projects: [project('work')], tasks: [task('s', { title: 'Geheimer Schritt', projectId: 'work', private: true })] }, { settings: { ...settings, hidePrivate: true } })
  await page.goto(`${zendo.url}/projects/work`)
  await expect(page.getByText('Ein privater nächster Schritt ist ausgeblendet.')).toBeVisible()
  await page.getByPlaceholder('Aktion hinzufügen').fill('Neu')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await zendo.state()).tasks.map((t: { status: string }) => t.status).sort()).toEqual(['next', 'todo'])
})

test('the list of replaced changes names no private item while hiding', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('p', { title: 'Geheime Aufgabe', private: true })] }, { settings })
  await page.goto(`${zendo.url}/board`)
  await page.getByText('Geheime Aufgabe').click()
  // another device renames the task just before this browser's own rename arrives
  let once = false
  await page.route('**/api/changes', async (route) => {
    if (!once) {
      once = true
      await zendo.change({ tasks: [task('p', { title: 'Geheim am Server', private: true })] })
    }
    await route.continue()
  })
  await page.locator('textarea').first().fill('Geheim im Browser')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /ersetzt – ansehen/ }).click()
  await expect(page.getByText('Ersetzte Änderungen')).toBeVisible()
  expect(await everything(page)).toMatch(SECRETS)
  await page.keyboard.press('Escape')
  await page.keyboard.press('h')
  await page.getByRole('button', { name: /ersetzt – ansehen/ }).click()
  await expect(page.getByText('Details stehen hier, sobald Privates sichtbar ist.')).toBeVisible()
  expect(await everything(page)).not.toMatch(SECRETS)
})

test('time blocked for a hidden private project stays in the day’s load, without a name or colour', async ({ page, zendo }) => {
  const block = (id: string, projectId: string) => ({ id, date: today(), projectId, size: 0.5 })
  const everyDay = { ...settings, workDays: [1, 2, 3, 4, 5, 6, 7] }
  await zendo.change({ projects: [project('home', { name: 'Geheimprojekt', color: 'sage', private: true })], blocks: [block('b1', 'home')] }, { settings: everyDay })
  await page.goto(`${zendo.url}/week`)
  const load = page.locator(`div:has(> a[href="/today?date=${today()}"]) > [data-testid="day-load"]`)
  await expect(page.getByText('Geheimprojekt').first()).toBeVisible()
  const text = await load.innerText()
  expect(await load.innerHTML()).toContain('--c-sage')
  await page.keyboard.press('h')
  await expect(page.getByText('Geheimprojekt')).toHaveCount(0)
  expect(await load.innerText()).toBe(text)
  expect(await load.innerHTML()).not.toContain('--c-')
})
