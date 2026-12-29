import type { Page } from '@playwright/test'
import { event, expect, project, task, test, today } from './fixtures.ts'

test('overlapping meetings and timed tasks lie side by side and can all be opened', async ({ page, zendo }) => {
  await zendo.change({
    events: [event('Jour fixe', today(), '10:00', '11:00'), event('Beratung', today(), '10:30', '11:30'), event('Danach', today(), '13:00', '14:00')],
    tasks: [task('Bericht', { plannedDate: today(), plannedStart: '10:00', estimateMinutes: 60 }), task('Rechnung', { plannedDate: today(), plannedStart: '10:15', estimateMinutes: 60 })],
  })
  await page.goto(`${zendo.url}/today`)
  const timeline = page.locator('section').first()
  const box = async (name: string) => (await timeline.locator('.absolute.rounded-md').filter({ hasText: name }).first().boundingBox())!
  for (const [left, right] of [['Jour fixe', 'Beratung'], ['Bericht', 'Rechnung']]) {
    const [a, b] = [await box(left), await box(right)]
    expect(a.x + a.width).toBeLessThanOrEqual(b.x)
  }
  expect((await box('Danach')).width).toBeGreaterThan((await box('Jour fixe')).width * 1.8)
  for (const name of ['Jour fixe', 'Beratung']) {
    await timeline.getByRole('button', { name }).click()
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('a meeting shown as free makes room for the others at the edge', async ({ page, zendo }) => {
  await zendo.change({ events: [event('Erinnerung', today(), '09:00', '12:00', { availability: 'free' }), event('Beratung', today(), '10:00', '11:00'), event('Feiertag', today(), '14:00', '15:00', { availability: 'free' })] })
  await page.goto(`${zendo.url}/today`)
  const timeline = page.locator('section').first()
  const box = async (name: string) => (await timeline.locator('.absolute.rounded-md').filter({ hasText: name }).first().boundingBox())!
  const [free, busy, alone] = [await box('Erinnerung'), await box('Beratung'), await box('Feiertag')]
  expect(busy.x + busy.width).toBeLessThanOrEqual(free.x)
  expect(busy.width).toBeGreaterThan(free.width * 3)
  expect(alone.width).toBeGreaterThan(busy.width)
  await timeline.getByRole('button', { name: 'Erinnerung' }).click()
  await expect(page.getByRole('heading', { name: 'Erinnerung' })).toBeVisible()
})

test('free time on today is what is left from now, and too much shows as too much', async ({ page, zendo }) => {
  const day = '2026-11-17' // a Tuesday
  await zendo.change({
    events: [event('Morgenrunde', day, '09:00', '10:00'), event('Beratung', day, '15:00', '16:00')],
    tasks: [task('Bericht', { plannedDate: day, estimateMinutes: 120 })],
  })
  await page.clock.install({ time: new Date(`${day}T07:30:00+01:00`) })
  await page.goto(`${zendo.url}/today`)
  await expect(page.getByText('2 h Termine · 2 h geplant · 6 h frei')).toBeVisible()
  await page.clock.setSystemTime(new Date(`${day}T14:00:00+01:00`))
  await page.clock.runFor(61_000)
  await expect(page.getByText(/^1 h Termine · 2 h geplant · 1 h frei/)).toBeVisible()
  await page.clock.setSystemTime(new Date(`${day}T17:00:00+01:00`))
  await page.clock.runFor(61_000)
  await expect(page.getByText(/^0 h Termine · 2 h geplant · 1 h zu viel/)).toBeVisible()
  await page.getByRole('button', { name: '›' }).click()
  await expect(page.getByText('0 h Termine · 0 h geplant · 10 h frei')).toBeVisible()
})

test('a next action that is only hidden is not called missing', async ({ page, zendo }) => {
  await zendo.change({
    projects: [project('Umbau')],
    tasks: [task('Geheim', { projectId: 'Umbau', private: true })],
    blocks: [{ id: 'b', date: today(), projectId: 'Umbau', size: 0.5 }],
  })
  await page.goto(`${zendo.url}/today`)
  await expect(page.getByText('Geheim')).toBeVisible()
  await page.keyboard.press('h')
  await expect(page.getByText('Geheim')).toBeHidden()
  await expect(page.getByText(/(braucht einen|ohne) nächsten Schritt/i)).toBeHidden()
  await page.goto(`${zendo.url}/projects`)
  await expect(page.getByText('Ein privater nächster Schritt ist ausgeblendet.')).toBeVisible()
})

/** Per item on the timeline: how many letters of its title can be seen. */
const visibleLetters = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(`Object.fromEntries([...document.querySelectorAll('section [data-title]')].map((el) => {
    const box = el.getBoundingClientRect()
    const text = el.firstChild
    let seen = 0
    for (let i = 0; i < text.length; i++) {
      const r = document.createRange()
      r.setStart(text, i)
      r.setEnd(text, i + 1)
      const c = r.getBoundingClientRect()
      if (c.right <= box.right + 1 && c.bottom <= box.bottom + 2) seen++
    }
    return [text.data, seen]
  }))`)

test('titles stay readable however many meetings and tasks lie side by side', async ({ page, zendo }) => {
  const names = ['Steuerungskreis', 'Jour fixe Website', 'Coaching Runde', 'Teambesprechung']
  const jobs = ['Angebot schreiben', 'Protokoll prüfen', 'Rückruf Finanzamt', 'Rechnung stellen']
  const at = { 2: '09:00', 3: '11:00', 4: '14:00' }
  const until = { 2: '10:00', 3: '12:00', 4: '15:00' }
  await zendo.change({
    events: ([2, 3, 4] as const).flatMap((n) => names.slice(0, n).map((x, i) => event(`${x} ${n}`, today(), at[n], until[n], { kind: 'online', joinUrl: i % 2 ? undefined : 'https://zoom.us/j/1' }))),
    tasks: ([2, 3, 4] as const).flatMap((n) => jobs.slice(0, n).map((x) => task(`${x} ${n}`, { plannedDate: today(), plannedStart: at[n], estimateMinutes: 60 }))),
  })
  for (const [width, two, more] of [
    [1360, 14, 10],
    [1024, 11, 6],
    [800, 5, 3],
    [390, 10, 6],
  ]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${zendo.url}/today`)
    if (width === 390) await page.getByRole('button', { name: 'Zeitplan' }).click()
    await expect(page.getByRole('button', { name: 'Steuerungskreis 2' }).first()).toBeVisible()
    await page.waitForTimeout(100)
    const letters = await visibleLetters(page)
    expect(Object.keys(letters)).toHaveLength(18)
    for (const [title, seen] of Object.entries(letters)) expect(seen, `${width}: ${title}`).toBeGreaterThanOrEqual(title.endsWith('2') ? two : more)
  }
  // cut or not, the whole title is there for the mouse and for screen readers
  await expect(page.getByTitle(/Coaching Runde 4/)).toHaveAccessibleName(/Coaching Runde 4/)
  await expect(page.getByTitle(/Rückruf Finanzamt 4/).first()).toBeAttached()
})

test('meetings use the whole width where no task is planned at the same time', async ({ page, zendo }) => {
  await zendo.change({ events: [event('Allein', today(), '09:00', '10:00'), event('Mit Aufgabe', today(), '11:00', '12:00')], tasks: [task('Bericht', { plannedDate: today(), plannedStart: '11:00', estimateMinutes: 60 })] })
  await page.goto(`${zendo.url}/today`)
  const width = async (name: string) => (await page.locator('section').first().getByRole('button', { name }).boundingBox())!.width
  expect(await width('Allein')).toBeGreaterThan((await width('Mit Aufgabe')) * 2)
})

test('a leftover keeps its title readable beside its date and deadline on a narrow window', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('Rechnung prüfen und ablegen', { plannedDate: '2026-01-05', dueDate: '2026-01-06' })] })
  for (const width of [1360, 1024, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${zendo.url}/today`)
    const title = page.getByRole('listitem').getByText('Rechnung prüfen und ablegen').first()
    await expect(title).toBeVisible()
    expect((await title.boundingBox())!.width, `${width}`).toBeGreaterThan(60)
  }
})
