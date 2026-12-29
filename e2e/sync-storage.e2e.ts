import { expect, test } from './fixtures.ts'

test('with a full browser storage writing goes on, and the app asks to keep the window open', async ({ page, zendo }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await zendo.change({ inbox: [] })
  await page.goto(`${zendo.url}/inbox`)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('zendo.synced'))).not.toBeNull()
  await page.evaluate(() => {
    for (let size = 1 << 22, i = 0; size >= 1; i++) {
      try {
        localStorage.setItem(`fill${i}`, 'x'.repeat(size))
      } catch {
        size >>= 1
      }
    }
  })
  await zendo.stop()
  await page.keyboard.press('n')
  await page.getByRole('textbox').last().fill('Rückruf Müller')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Browserspeicher voll – Fenster offen lassen').first()).toBeVisible()
  await zendo.start()
  await expect.poll(async () => (await zendo.state()).inbox.map((i: { text: string }) => i.text), { timeout: 20_000 }).toEqual(['Rückruf Müller'])
  await expect(page.getByText('Browserspeicher voll – Fenster offen lassen')).toHaveCount(0)
  expect(errors).toEqual([])
})
