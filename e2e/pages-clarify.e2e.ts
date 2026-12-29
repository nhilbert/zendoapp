import type { Page } from '@playwright/test'
import { expect, test, today, type Zendo } from './fixtures.ts'

const LONG = 'Frau Beispiel hat angerufen und fragt nach einem Termin für den Workshop mit dem Leitungsteam, am liebsten Anfang März, Rückruf bitte vormittags unter der Nummer 0123 456789 oder per Mail'
const SHORT = 'Raum buchen\nZweite Zeile\nDritte Zeile'
const item = (text: string, id = 'i1') => ({ id, text, createdAt: '2026-01-01T08:00:00.000Z' })
const save = (page: Page) => page.getByRole('button', { name: 'Speichern & weiter' }).click()

async function clarify(page: Page, zendo: Zendo, text: string) {
  await zendo.change({ inbox: [item(text)] })
  await page.goto(`${zendo.url}/clarify`)
  await expect(page.getByText('Was ist das?')).toBeVisible()
}

for (const [name, text] of [['a long line', LONG], ['several lines', SHORT]] as const) {
  test(`clarifying ${name} keeps the whole text, whatever it becomes`, async ({ page, zendo }) => {
    const all = async () => JSON.stringify(await zendo.state()).replace(/\\n/g, '\n')
    for (const [key, list] of [['1', 'tasks'], ['2', 'projects'], ['3', 'events'], ['4', 'tasks'], ['5', 'tasks']] as const) {
      const before = (await zendo.state())[list].length
      await clarify(page, zendo, text)
      await page.keyboard.press(key)
      if (key !== '5') await save(page)
      await expect.poll(async () => (await zendo.state()).inbox.length, `key ${key}`).toBe(0)
      const state = await zendo.state()
      expect(state[list].length, `key ${key}`).toBeGreaterThan(before)
      const made = JSON.stringify(state[list].at(-1)) + JSON.stringify(list === 'projects' ? state.tasks.at(-1) : '')
      for (const line of text.split('\n')) expect(made, `key ${key}`).toContain(line)
    }
    expect(await all()).toContain(text.split('\n').at(-1))
  })
}

test('a proposal that rewords title and note leaves the original wording in the note; what is typed in the form wins', async ({ page, zendo }) => {
  await page.route('**/api/ai/clarify', (route) =>
    route.fulfill({ json: { kind: 'task', title: 'Jana anrufen', projectId: null, projectName: null, note: 'vor Freitag', reasoning: null, related: null } }),
  )
  await clarify(page, zendo, 'Rückruf Jana wg. Raum 3')
  await page.keyboard.press('a')
  const note = page.getByLabel('Notiz')
  await expect(note).toHaveValue('vor Freitag\n\nRückruf Jana wg. Raum 3')
  await save(page)
  await expect.poll(async () => (await zendo.state()).tasks[0]?.description).toBe('vor Freitag\n\nRückruf Jana wg. Raum 3')

  await zendo.change({ inbox: [item('Mail an Tom', 'i2')] })
  await page.reload()
  await expect(page.getByText('Mail an Tom').first()).toBeVisible()
  await page.keyboard.press('a')
  await page.getByLabel('Notiz').fill('nur das')
  await save(page)
  await expect.poll(async () => (await zendo.state()).tasks.find((t: { description: string }) => t.description === 'nur das')).toBeTruthy()
})

test('a meeting keeps its note; it can be read and changed in the dialog', async ({ page, zendo }) => {
  await clarify(page, zendo, SHORT)
  await page.keyboard.press('3')
  await expect(page.getByLabel('Notiz')).toHaveValue('Zweite Zeile\nDritte Zeile')
  await save(page)
  await expect.poll(async () => (await zendo.state()).events[0]?.notes).toBe('Zweite Zeile\nDritte Zeile')
  await page.goto(`${zendo.url}/today?date=${today()}`)
  await page.getByRole('button', { name: /Raum buchen/ }).click()
  await page.locator('form', { hasText: 'Blockiert Zeit' }).getByLabel('Notizen').fill('Beamer mitbringen')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect.poll(async () => (await zendo.state()).events[0].notes).toBe('Beamer mitbringen')
})

test('a proposal that arrives late leaves alone what was typed before', async ({ page, zendo }) => {
  let answer = () => {}
  const asked = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/api/ai/clarify', async (route) => {
    await asked
    await route.fulfill({ json: { kind: 'task', title: 'KI-Titel', projectId: null, projectName: null, note: 'KI-Notiz', estimateMinutes: 60, priority: 'high', dueDate: '2030-01-15', plannedDate: '2030-01-14', reasoning: null, related: null } })
  })
  await zendo.change({ inbox: [item('Jana anrufen\nwegen Raum')] }, { settingsPatch: { autoClarify: true } })
  await page.goto(`${zendo.url}/clarify`)
  const request = page.waitForRequest('**/api/ai/clarify')
  await request
  await page.keyboard.press('1')
  await page.getByLabel('Notiz').fill('meine Notiz')
  await page.getByRole('button', { name: '2 h', exact: true }).click()
  await page.getByLabel('Geplant für', { exact: true }).fill('2030-02-01')
  await page.keyboard.press('Escape')
  answer()
  await expect(page.getByText(/KI-Titel/)).toBeVisible()
  await page.keyboard.press('1')
  await expect(page.getByLabel('Notiz')).toHaveValue('meine Notiz')
  await save(page)
  await expect.poll(async () => (await zendo.state()).tasks[0]).toMatchObject({ title: 'Jana anrufen', description: 'meine Notiz', estimateMinutes: 120, plannedDate: '2030-02-01', priority: 'high', dueDate: '2030-01-15' })
})

test('a project without a name of its own: the note stays as it was edited, or cleared', async ({ page, zendo }) => {
  const notes = async (name: string) => (await zendo.state()).projects.find((p: { name: string }) => p.name === name)
  await clarify(page, zendo, 'Umzug planen\nzweite Zeile')
  await page.keyboard.press('2')
  await page.getByLabel('Notiz').fill('')
  await save(page)
  await expect.poll(() => notes('Umzug planen')).toBeTruthy()
  expect((await notes('Umzug planen')).notes ?? '').toBe('')
  await zendo.change({ inbox: [item('Fest planen\nBeamer bestelen', 'i2')] })
  await page.reload()
  await expect(page.getByText('Was ist das?')).toBeVisible()
  await page.keyboard.press('2')
  await page.getByLabel('Notiz').fill('Beamer bestellen')
  await save(page)
  await expect.poll(async () => (await notes('Fest planen'))?.notes).toBe('Beamer bestellen')
})
