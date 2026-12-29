import { expect, test, project, task, today } from './fixtures.ts'

test('every page opens without an error', async ({ page, zendo }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await zendo.change({ projects: [project('p1')], tasks: [task('t1', { projectId: 'p1', plannedDate: today() })], inbox: [{ id: 'i1', text: 'Notiz', createdAt: '2026-01-01T08:00:00.000Z' }] })
  for (const path of ['/today', '/week', '/inbox', '/clarify', '/projects', '/projects/p1', '/focus/p1', '/board', '/review', '/settings']) {
    await page.goto(zendo.url + path)
    await expect(page.locator('main'), path).toBeVisible()
    await expect(page.getByText('Unexpected Application Error'), path).toHaveCount(0)
  }
  expect(errors).toEqual([])
})

test('capture, clarify, tick off on Today, reload: it is all on the server', async ({ page, zendo }) => {
  await zendo.change({ inbox: [] })
  await page.goto(`${zendo.url}/inbox`)
  await page.keyboard.press('n')
  await page.getByRole('textbox').last().fill('Angebot schreiben')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await zendo.state()).inbox.length).toBe(1)

  await page.goto(`${zendo.url}/clarify`)
  await expect(page.locator('main').getByText('Angebot schreiben').first()).toBeVisible()
  await page.keyboard.press('1')
  await page.getByRole('button', { name: 'Speichern & weiter' }).click()
  await expect.poll(async () => (await zendo.state()).tasks.map((t: { title: string }) => t.title)).toEqual(['Angebot schreiben'])
  expect((await zendo.state()).inbox).toEqual([])

  const [created] = (await zendo.state()).tasks
  await zendo.change({ tasks: [{ ...created, plannedDate: today() }] })
  await page.goto(`${zendo.url}/today`)
  await page.getByRole('listitem').filter({ hasText: 'Angebot schreiben' }).getByRole('checkbox').click()
  await expect.poll(async () => (await zendo.state()).tasks[0].status).toBe('done')
  await page.reload()
  await expect(page.getByText('Angebot schreiben').first()).toBeVisible()
})
