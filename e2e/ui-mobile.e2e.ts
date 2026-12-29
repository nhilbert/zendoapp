/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Browser, Locator, Page } from '@playwright/test'
import { event, expect, project, task, test, today, type Zendo } from './fixtures.ts'

/** The phone: ticking off, swipes and "back", with real touch events. */
const day = (offset: number) => {
  const d = new Date(`${today()}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

async function phone(browser: Browser, zendo: Zendo, path = '/today'): Promise<Page> {
  const context = await browser.newContext({ baseURL: zendo.url, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await page.goto(path)
  return page
}

type Point = [number, number]
/** A finger that goes down, moves through the points and lifts. */
async function finger(page: Page, points: Point[], opts: { hold?: number; pace?: number; before?: () => Promise<void> } = {}): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] })
  await send('touchStart', points[0])
  if (opts.hold) await page.waitForTimeout(opts.hold)
  for (const [i, to] of points.slice(1).entries()) {
    const from = points[i]
    for (let n = 1; n <= 8; n++) {
      await send('touchMove', [from[0] + ((to[0] - from[0]) * n) / 8, from[1] + ((to[1] - from[1]) * n) / 8])
      await page.waitForTimeout(opts.pace ?? 16)
    }
  }
  await opts.before?.()
  await send('touchEnd')
  await cdp.detach()
}
const middle = async (l: Locator): Promise<Point> => {
  const b = (await l.boundingBox())!
  return [b.x + b.width / 2, b.y + b.height / 2]
}
const box = (page: Page, title: string) => page.getByRole('checkbox', { name: `Erledigt: ${title}` })
const stored = async (zendo: Zendo, id: string) => (await zendo.state()).tasks.find((t: { id: string }) => t.id === id)
/** The history has caught up with what is open: that many panels. */
const settled = (page: Page, panels: number) => expect.poll(() => page.evaluate(() => (history.state as { panels?: number } | null)?.panels ?? 0)).toBe(panels)
const drawer = (page: Page) => page.locator('aside[role=dialog]')

test('ticking off: beside the circle, with a slide, or held a little long – it is the box that answers', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('one', { plannedDate: today() }), task('two', { plannedDate: today() }), task('three', { plannedDate: today() })] })
  const page = await phone(browser, zendo)
  const at = async (title: string) => middle(box(page, title))
  let [x, y] = await at('one')
  await page.touchscreen.tap(x + 18, y - 15)
  await expect(box(page, 'one')).toBeChecked()
  ;[x, y] = await at('two')
  await finger(page, [[x, y], [x + 17, y + 3]])
  await expect(box(page, 'two')).toBeChecked()
  ;[x, y] = await at('three')
  await finger(page, [[x, y]], { hold: 450 })
  await expect(box(page, 'three')).toBeChecked()
  await expect(drawer(page)).toHaveCount(0)
  await expect.poll(async () => (await Promise.all(['one', 'two', 'three'].map((id) => stored(zendo, id)))).map((t) => t.status)).toEqual(['done', 'done', 'done'])
})

test('a scroll that starts on the circle ticks nothing', async ({ browser, zendo }) => {
  await zendo.change({ tasks: Array.from({ length: 30 }, (_, i) => task(`t${i}`, { plannedDate: today(), order: i })) })
  const page = await phone(browser, zendo)
  await page.getByText('t29', { exact: true }).waitFor()
  const [x, y] = await middle(box(page, 't9'))
  await finger(page, [[x, y], [x, y - 200]])
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(80)
  await page.waitForTimeout(300)
  expect(await page.locator('[role=checkbox][aria-checked=true]').count()).toBe(0)
})

test('a ticked action stays a moment where it was: tapped again it is open, else it goes and can be undone', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('old one', { plannedDate: day(-1), order: 1 }), task('old two', { plannedDate: day(-1), order: 2 })] })
  const page = await phone(browser, zendo)
  const before = await box(page, 'old two').boundingBox()
  await box(page, 'old one').tap()
  await expect(box(page, 'old one')).toBeChecked()
  expect(await box(page, 'old two').boundingBox()).toEqual(before)
  await box(page, 'old one').tap()
  await expect(box(page, 'old one')).not.toBeChecked()
  await page.waitForTimeout(2300)
  await expect(box(page, 'old one')).toBeVisible()

  await box(page, 'old one').tap()
  await expect(box(page, 'old one')).toHaveCount(0)
  await expect(page.getByText('Erledigt: old one').last()).toBeVisible()
  await page.getByRole('button', { name: 'Rückgängig' }).last().tap()
  await expect(box(page, 'old one')).not.toBeChecked()
  await expect.poll(async () => (await stored(zendo, 'old one')).status).toBe('next')
})

test('swiping a planned action: a word says what happens, right is tomorrow, left is off the plan, undo brings it back', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('plan me', { plannedDate: today() }), task('left over', { plannedDate: day(-1) })] })
  const page = await phone(browser, zendo)
  const [x, y] = await middle(page.getByText('plan me'))
  await finger(page, [[120, y], [270, y]], { before: async () => void (await expect(page.getByText('Morgen', { exact: true })).toBeVisible()) })
  await expect.poll(async () => (await stored(zendo, 'plan me')).plannedDate).toBe(day(1))
  await expect(drawer(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Rückgängig' }).last().tap()
  await expect.poll(async () => (await stored(zendo, 'plan me')).plannedDate).toBe(today())

  const [, y2] = await middle(page.getByText('left over'))
  await finger(page, [[300, y2], [150, y2]], { before: async () => void (await expect(page.getByText('Aus dem Plan', { exact: true })).toBeVisible()) })
  await expect.poll(async () => (await stored(zendo, 'left over')).plannedDate ?? null).toBe(null)

  // taken back, started at the edge of the screen, or mostly downwards: nothing
  const [, y3] = await middle(page.getByText('plan me'))
  await finger(page, [[120, y3], [260, y3], [135, y3]])
  await finger(page, [[8, y3], [220, y3]])
  await finger(page, [[x, y3], [x + 60, y3 + 90]])
  await page.waitForTimeout(400)
  expect((await stored(zendo, 'plan me')).plannedDate).toBe(today())
  await expect(drawer(page)).toHaveCount(0)
})

test('"back" and a swipe to the right close an open action, and the page is where it was', async ({ browser, zendo }) => {
  await zendo.change({ tasks: Array.from({ length: 40 }, (_, i) => task(`t${i}`, { plannedDate: today(), order: i })) })
  const page = await phone(browser, zendo, '/inbox')
  await page.getByRole('link', { name: 'Heute' }).last().tap()
  await page.getByText('t30', { exact: true }).scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => window.scrollY)
  expect(scrolled).toBeGreaterThan(200)

  await page.getByText('t30', { exact: true }).tap()
  await expect(drawer(page)).toBeVisible()
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/today$/)
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)

  // also when the finger starts on a field
  await page.getByText('t30', { exact: true }).tap()
  const [, y] = await middle(drawer(page).getByRole('combobox').first())
  await finger(page, [[60, y], [260, y + 10]])
  await expect(drawer(page)).toHaveCount(0)

  // closed by its button: the next "back" leaves the page, with nothing in between
  await page.getByText('t30', { exact: true }).tap()
  await drawer(page).getByRole('button', { name: 'Schließen' }).tap()
  await expect(drawer(page)).toHaveCount(0)
  await settled(page, 0)
  await page.goBack()
  await expect(page).toHaveURL(/\/inbox$/)
  // and forward again to the page, at its place, without the panel
  await page.goForward()
  await expect(page).toHaveURL(/\/today$/)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrolled)
  await expect(drawer(page)).toHaveCount(0)
})

test('"back" after a reload with an action open does not need a second try', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('one', { plannedDate: today() })] })
  const page = await phone(browser, zendo, '/inbox')
  await page.getByRole('link', { name: 'Heute' }).last().tap()
  await page.getByText('one', { exact: true }).tap()
  await expect(drawer(page)).toBeVisible()
  await settled(page, 1)
  await page.reload()
  await expect(page.getByText('one', { exact: true })).toBeVisible()
  await settled(page, 0)
  await page.goBack()
  await expect(page).toHaveURL(/\/inbox$/)
})

test('the sheet "Mehr": back and a swipe down close it, a page chosen there is one step away from where one was', async ({ browser, zendo }) => {
  const page = await phone(browser, zendo)
  const sheet = page.getByRole('dialog', { name: 'Mehr' })
  const more = page.getByRole('button', { name: 'Mehr' })
  await more.tap()
  await expect(sheet).toBeVisible()
  await settled(page, 1)
  await page.goBack()
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/today$/)
  await more.tap()
  const [x, y] = await middle(sheet.getByRole('link', { name: 'Woche' }))
  await finger(page, [[x, y], [x + 5, y + 180]])
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/today$/)
  await more.tap()
  await sheet.getByRole('link', { name: 'Woche' }).tap()
  await expect(page).toHaveURL(/\/week$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/today$/)
  await expect(sheet).toHaveCount(0)
})

test('a meeting with changes asks before "back" or a swipe throws them away; a typed note is kept', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('one', { plannedDate: today() })], events: [event('Termin', today(), '10:00', '11:00')] })
  const page = await phone(browser, zendo, '/week')
  const dialog = page.getByRole('dialog', { name: 'Termin' })
  await page.getByRole('button', { name: /Termin/ }).first().tap()
  await settled(page, 1)
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: /Termin/ }).first().tap()
  await dialog.getByRole('textbox', { name: /Notizen/ }).fill('wichtig')
  await page.goBack()
  await expect(dialog.getByText('Änderungen verwerfen?')).toBeVisible()
  await dialog.getByRole('button', { name: 'Weiter bearbeiten' }).tap()
  await expect(dialog.getByRole('textbox', { name: /Notizen/ })).toHaveValue('wichtig')
  await page.goBack()
  await dialog.getByRole('button', { name: 'Verwerfen' }).tap()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/week$/)
  await settled(page, 0)

  await page.goto('/today')
  await page.getByText('one', { exact: true }).tap()
  await drawer(page).getByPlaceholder(/Notiz/).fill('nicht verlieren')
  await page.goBack()
  await expect.poll(async () => (await stored(zendo, 'one')).notes.map((n: { text: string }) => n.text)).toEqual(['nicht verlieren'])
})

test('from a project, "back" and the link above lead to the list where it was left', async ({ browser, zendo }) => {
  await zendo.change({ projects: Array.from({ length: 30 }, (_, i) => project(`p${i}`, { order: i })) })
  const page = await phone(browser, zendo, '/projects')
  const last = page.getByText('p25', { exact: true })
  await last.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => window.scrollY)
  await last.tap()
  await expect(page).toHaveURL(/\/projects\/p25$/)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.getByRole('main').getByRole('link', { name: 'Projekte' }).first().tap()
  await expect(page).toHaveURL(/\/projects$/)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrolled)
})

test('everything to tap answers on 44 px', async ({ browser, zendo }) => {
  await zendo.change({
    projects: [project('p1', { goals: [{ id: 'g1', text: 'Ziel eins' }, { id: 'g2', text: 'Ziel zwei' }] }), project('p2'), project('p3')],
    tasks: [
      task('plan a', { plannedDate: today(), dueDate: today() }), task('plan b', { plannedDate: today() }), task('old a', { plannedDate: day(-1) }), task('old b', { plannedDate: day(-1) }),
      task('block', { plannedDate: today(), plannedStart: '10:00', estimateMinutes: 30 }), task('next', { projectId: 'p1' }), task('todo', { projectId: 'p1', status: 'todo' }), task('other', { projectId: 'p2', status: 'todo' }),
    ],
    inbox: [{ id: 'i1', text: 'Notiz eins', createdAt: '2026-01-01T08:00:00.000Z' }, { id: 'i2', text: 'Notiz zwei', createdAt: '2026-01-01T08:00:00.000Z' }],
    events: [event('Termin', today(), '09:00', '09:30', { joinUrl: 'https://zoom.us/j/1' })],
    blocks: [{ id: 'b1', date: today(), projectId: 'p1', size: 0.5 }],
  })
  const page = await phone(browser, zendo)
  /** Goes from the middle of each control outwards until something else answers. A little is lost where rows meet. */
  const tooSmall = () =>
    page.evaluate(() => {
      const out: string[] = []
      for (const el of (document.querySelector('aside[role=dialog]') ?? document).querySelectorAll<HTMLElement>('button,a[href],input,select,summary')) {
        if (el.matches(':disabled') || !el.checkVisibility()) continue
        el.scrollIntoView({ block: 'center' })
        const b = el.getBoundingClientRect()
        const [cx, cy] = [b.left + b.width / 2, b.top + b.height / 2]
        const hits = (x: number, y: number) => {
          const at = document.elementFromPoint(x, y)
          return !!at && (el.contains(at) || !!at.closest('label')?.contains(el))
        }
        if (!b.width) continue
        if (!hits(cx, cy)) {
          out.push(`${location.pathname} covered ${el.getAttribute('aria-label') ?? el.textContent ?? el.tagName}`)
          continue
        }
        // what one sees of a control is its own, also where a neighbour's area is near
        for (const y of [b.top + 2, b.bottom - 2]) if (!hits(cx, y) && !el.matches('.rounded-full')) out.push(`${location.pathname} neighbour answers ${el.getAttribute('aria-label') ?? el.textContent ?? el.tagName}`)
        const reach = (dx: number, dy: number) => {
          let n = 0
          while (n < 30 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++
          return n
        }
        const [w, h] = [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1]
        if (w < 41 || h < 41) out.push(`${location.pathname} ${w}x${h} ${el.getAttribute('aria-label') ?? el.textContent ?? el.tagName}`)
      }
      return out
    })
  const found: string[] = []
  for (const path of ['/today', '/week', '/inbox', '/clarify', '/projects', '/projects/p1', '/board', '/review', '/review?mode=weekly', '/focus/p1', '/settings']) {
    await page.goto(path)
    await page.getByRole('main').locator('button,a,input').first().waitFor()
    found.push(...(await tooSmall()))
  }
  await page.goto('/today')
  await page.getByText('plan a').tap()
  await drawer(page).waitFor()
  found.push(...(await tooSmall()))
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Zeitplan' }).tap()
  await expect(box(page, 'block')).toBeVisible()
  found.push(...(await tooSmall()))
  expect(found).toEqual([])
})

test('what was just ticked off is left alone by "all to today", a swipe and the question for a next step', async ({ browser, zendo }) => {
  await zendo.change({
    projects: [project('p1')],
    tasks: [task('a', { plannedDate: day(-1), order: 1 }), task('b', { plannedDate: day(-1), order: 2 }), task('c', { plannedDate: day(-1), order: 3 }), task('nx', { projectId: 'p1', plannedDate: today() }), task('td', { projectId: 'p1', status: 'todo' })],
  })
  const page = await phone(browser, zendo)
  await box(page, 'a').tap()
  await page.getByRole('button', { name: 'Alle für heute' }).tap()
  await expect.poll(async () => (await stored(zendo, 'b')).plannedDate).toBe(today())
  expect(await stored(zendo, 'a')).toMatchObject({ status: 'done', plannedDate: day(-1) })

  await expect(box(page, 'a')).toHaveCount(0)
  const height = () => page.evaluate(() => document.documentElement.scrollHeight)
  const before = await height()
  const [, y] = await middle(page.getByText('nx', { exact: true }))
  await box(page, 'nx').tap()
  await finger(page, [[120, y], [270, y]])
  await expect(page.getByRole('button', { name: 'Wählen' })).toHaveCount(0)
  expect(await height()).toBe(before)
  await expect(page.getByRole('button', { name: 'Wählen' })).toHaveCount(1)
  expect(await stored(zendo, 'nx')).toMatchObject({ status: 'done', plannedDate: today() })
})

test('"Mehr" and the page one is on: only the sheet closes; "forward" gets past where a sheet was', async ({ browser, zendo }) => {
  const page = await phone(browser, zendo, '/inbox')
  const sheet = page.getByRole('dialog', { name: 'Mehr' })
  const more = page.getByRole('button', { name: 'Mehr' })
  await more.tap()
  await sheet.getByRole('link', { name: 'Woche' }).tap()
  await expect(page).toHaveURL(/\/week$/)
  await more.tap()
  await settled(page, 1)
  await sheet.getByRole('link', { name: 'Woche' }).tap()
  await expect(sheet).toHaveCount(0)
  await settled(page, 0)
  await more.tap()
  await settled(page, 1)
  await page.getByRole('link', { name: 'Heute' }).last().tap()
  await expect(page).toHaveURL(/\/today$/)
  await expect(sheet).toHaveCount(0)
  await settled(page, 0)
  await page.goBack()
  await expect(page).toHaveURL(/\/week$/)
  await page.goForward()
  await expect(page).toHaveURL(/\/today$/)
  await page.goBack()
  await page.goBack()
  await expect(page).toHaveURL(/\/inbox$/)
})

test('a note typed before its action was deleted comes back with it', async ({ browser, zendo }) => {
  await zendo.change({ tasks: [task('one', { plannedDate: today() })] })
  const page = await phone(browser, zendo)
  page.on('dialog', (d) => void d.accept())
  await page.getByText('one', { exact: true }).tap()
  await drawer(page).getByPlaceholder(/Notiz/).fill('mit')
  await drawer(page).getByRole('button', { name: 'Löschen' }).last().tap()
  await page.getByRole('button', { name: 'Rückgängig' }).last().tap()
  await expect.poll(async () => (await stored(zendo, 'one'))?.notes.map((n: { text: string }) => n.text)).toEqual(['mit'])
})

test('with the mouse: after a move the focus is not on "undo", so Space does not take it back', async ({ page, zendo }) => {
  await zendo.change({ tasks: [task('one', { plannedDate: today() })] })
  await page.goto(`${zendo.url}/today`)
  const row = page.getByText('one', { exact: true })
  const [x, y] = await middle(row)
  const [tx, ty] = await middle(page.locator('section').first())
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 30, y, { steps: 5 })
  await page.mouse.move(tx, ty, { steps: 10 })
  await page.mouse.up()
  await expect.poll(async () => !!(await stored(zendo, 'one')).plannedStart).toBe(true)
  await page.waitForTimeout(200)
  await page.keyboard.press('Space')
  await page.waitForTimeout(300)
  expect((await stored(zendo, 'one')).plannedStart).toBeTruthy()
})
