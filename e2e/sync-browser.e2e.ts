import { readFileSync, writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, project, task, test } from './fixtures.ts'

const capture = async (page: Page, text: string) => {
  await page.keyboard.press('n')
  await page.getByRole('textbox').last().fill(text)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
}
const inbox = (s: { inbox: { text: string }[] }) => s.inbox.map((i) => i.text).sort()

test('two windows note something while the server is away and both reload: both notes arrive', async ({ page, context, zendo }) => {
  await zendo.change({ inbox: [] })
  const second = await context.newPage()
  for (const p of [page, second]) {
    await p.goto(`${zendo.url}/inbox`)
    await expect.poll(() => p.evaluate(() => localStorage.getItem('zendo.synced'))).toBe('1')
  }
  await page.evaluate('navigator.serviceWorker.ready.then(() => undefined)')
  await zendo.stop()
  await capture(page, 'aus Fenster 1')
  await capture(second, 'aus Fenster 2')
  await expect(page.getByText('Server nicht erreichbar').first()).toBeVisible()
  await expect(second.getByText('Server nicht erreichbar').first()).toBeVisible()
  await page.reload()
  await second.reload()
  await expect(page.locator('main').getByText('aus Fenster 1')).toBeVisible()
  await zendo.start()
  await page.reload()
  await second.reload()
  await expect.poll(async () => inbox(await zendo.state())).toEqual(['aus Fenster 1', 'aus Fenster 2'])
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('zendo.pending')))).toEqual([])
})

test('a duplicated window has a queue of its own', async ({ page, context, zendo }) => {
  await zendo.change({ inbox: [] })
  await page.goto(`${zendo.url}/inbox`)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('zendo.synced'))).toBe('1')
  const [copy] = await Promise.all([context.waitForEvent('page'), page.evaluate('void window.open(location.href)')]) // copies sessionStorage
  await expect(copy.locator('main')).toBeVisible()
  await context.route('**/api/changes', (r) => r.abort())
  await capture(page, 'Original')
  await capture(copy, 'Kopie')
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('zendo.pending')).length)).toBe(2)
  await context.unroute('**/api/changes')
  await copy.close()
  await page.reload()
  await expect.poll(async () => inbox(await zendo.state())).toEqual(['Kopie', 'Original'])
})

test('the phone shows trouble without opening "Mehr", and that it is over', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await zendo.change({ inbox: [] })
  await page.goto(`${zendo.url}/inbox`)
  await expect(page.locator('main')).toBeVisible()
  const line = (text: string) => page.getByRole('status').filter({ hasText: text }).filter({ visible: true })
  await expect(line('gespeichert')).toHaveCount(0)
  await page.route('**/api/changes', (r) => r.fulfill({ status: 500, json: { error: 'internal_error' } }))
  await page.getByRole('button', { name: 'Erfassen' }).filter({ visible: true }).first().click()
  await page.getByRole('textbox').last().fill('unterwegs')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(line('Nicht gespeichert')).toBeVisible()
  await page.unroute('**/api/changes')
  await expect(line('Nicht gespeichert')).toHaveCount(0, { timeout: 10_000 })
  expect(inbox(await zendo.state())).toEqual(['unterwegs'])

  for (const [response, text] of [
    [{ status: 401, json: { error: 'login_required' } }, 'Erneut anmelden'],
    [{ status: 409, json: { error: 'outdated_client' } }, 'Neue Version'],
  ] as const) {
    await page.route('**/api/state', (r) => r.fulfill(response))
    // again until it shows: a focus before the page has its first answer changes nothing
    await expect(async () => {
      await page.evaluate("window.dispatchEvent(new Event('focus'))")
      await expect(line(text)).toBeVisible({ timeout: 500 })
    }).toPass()
    await page.unroute('**/api/state')
    await line(text).getByRole('button').click() // reloads
    await expect(line(text)).toHaveCount(0)
  }
})

test('a record the server refuses can be downloaded from Settings', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1', { title: 'Angebot' })] })
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Gespeichert auf dem Zendo-Server')).toBeVisible()
  await page.route('**/api/changes', async (r) => {
    const res = await r.fetch()
    await r.fulfill({ response: res, json: { ...(await res.json()), rejected: [{ collection: 'inbox', id: r.request().postDataJSON().upserts.inbox[0].id, fields: ['createdAt'] }] } })
  })
  await capture(page, 'Nicht speicherbar')
  await page.getByRole('link', { name: '1 Eintrag nicht gespeichert' }).filter({ visible: true }).click()
  await expect(page.locator('#refused')).toContainText('Nicht speicherbar (createdAt)')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Als JSON herunterladen' }).click()])
  expect(JSON.parse(readFileSync(await download.path(), 'utf8'))).toEqual([expect.objectContaining({ record: expect.objectContaining({ text: 'Nicht speicherbar' }) })])
  await page.locator('#refused').getByRole('button', { name: 'Entfernen' }).click()
  await expect(page.locator('#refused')).toHaveCount(0)
})

test('import: shows what is in the file, replaces only after confirming, says why a file is refused', async ({ page, zendo }, info) => {
  await zendo.change({ projects: [project('p1')], tasks: [task('t1', { title: 'Bestand', projectId: 'p1' })] })
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Gespeichert auf dem Zendo-Server')).toBeVisible()
  const choose = async (data: unknown) => {
    const file = info.outputPath('import.json')
    writeFileSync(file, JSON.stringify(data))
    await page.locator('input[accept="application/json"]').setInputFiles(file)
  }
  const good = { version: 4, exportedAt: '2026-10-01T08:00:00.000Z', inbox: [], projects: [], tasks: [task('n1', { title: 'Neu 1' }), task('n2', { title: 'Neu 2' })], events: [], blocks: [], reviews: [], settings: { locale: 'de' } }
  await choose({ ...good, tasks: [task('n1', { title: 'Kaputt', status: 'later' })] })
  await expect(page.getByText('Kaputt (status)')).toBeVisible()
  await choose({ hello: 1 })
  await expect(page.getByText('kein Zendo-Export')).toBeVisible()

  await choose(good)
  await expect(page.getByText('Datei vom 01.10.2026')).toBeVisible()
  await expect(page.getByText('0 Projekte · 2 Aktionen')).toBeVisible()
  await expect(page.getByText('1 Projekte · 1 Aktionen')).toBeVisible()
  await page.route('**/api/state', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, json: { error: 'backup_failed' } }) : r.fallback()))
  await page.getByRole('button', { name: 'Alles ersetzen' }).click()
  await expect(page.getByText('Es wurde nichts ersetzt')).toBeVisible()
  expect((await zendo.state()).tasks[0].title).toBe('Bestand')
  await page.unroute('**/api/state')

  await choose(good)
  await page.getByRole('button', { name: 'Alles ersetzen' }).click()
  await expect(page.getByText('Daten importiert.')).toBeVisible()
  expect((await zendo.state()).tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Neu 1', 'Neu 2'])
})

test('another database: the question names the differences, replacing the server needs a second step', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1', { title: 'Wichtig' })] })
  await page.goto(`${zendo.url}/today`)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('zendo.db-id'))).toBeTruthy()
  await page.goto('about:blank')
  await zendo.stop()
  zendo.loseData()
  await zendo.start()
  await zendo.change({ inbox: [{ id: 'i1', text: 'Von außen', createdAt: '2026-01-01T08:00:00.000Z' }] })
  await page.goto(`${zendo.url}/today`)
  await expect(page.getByText('Der Server hat eine andere Datenbank')).toBeVisible()
  await expect(page.getByText('Wichtig').last()).toBeVisible()
  await expect(page.getByText('Von außen')).toBeVisible()
  await page.getByRole('button', { name: 'Daten dieses Browsers behalten' }).click()
  expect((await zendo.state()).tasks).toEqual([])
  await page.getByRole('button', { name: 'Server ersetzen', exact: true }).click()
  await expect(page.getByText('Der Server hat eine andere Datenbank')).toHaveCount(0)
  expect((await zendo.state()).tasks.map((t: { title: string }) => t.title)).toEqual(['Wichtig'])
})

test('while private items are hidden, a refused private record is listed without its title', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('t1')] }, { settings: { locale: 'de', hidePrivate: true } })
  const record = task('x1', { title: 'Geheim', private: true })
  await page.addInitScript(`localStorage.setItem('zendo.quarantine', ${JSON.stringify(JSON.stringify([{ collection: 'tasks', id: 'x1', label: 'Geheim', fields: ['status'], record, at: '2026-10-01T08:00:00.000Z' }]))})`)
  await page.goto(`${zendo.url}/settings`)
  await expect(page.getByText('Gespeichert auf dem Zendo-Server')).toBeVisible()
  await expect(page.locator('#refused')).toContainText('Privat (status)')
  await expect(page.getByText('Geheim')).toHaveCount(0)
})

test('on the phone the undo line stays above the line that says changes are waiting', async ({ page, zendo }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await zendo.change({ inbox: [{ id: 'i1', text: 'Weg damit', createdAt: '2026-10-01T08:00:00.000Z' }] })
  await page.goto(`${zendo.url}/inbox`)
  await page.route('**/api/changes', (r) => r.fulfill({ status: 500, json: { error: 'internal_error' } }))
  await page.getByRole('button', { name: 'Löschen' }).filter({ visible: true }).first().click()
  await expect(page.getByRole('status').filter({ hasText: 'Nicht gespeichert', visible: true })).toBeVisible()
  await page.getByRole('button', { name: 'Rückgängig' }).filter({ visible: true }).click() // fails when something covers it
  await expect(page.locator('main').getByText('Weg damit')).toBeVisible()
})
