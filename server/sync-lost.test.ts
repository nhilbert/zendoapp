import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { closeDb, openDb } from './db.ts'
import { Browser, type Tab, TestServer, installBrowserGlobals } from './test/clients.ts'

/** What can go wrong between "sent" and "answered", and with the browser's storage. */
beforeAll(installBrowserGlobals)

const T = '2026-01-01T08:00:00.000Z'
const task = (id: string, over = {}) => ({ id, title: id, projectId: null, status: 'todo', priority: 'normal', notes: [], order: 1, createdAt: T, updatedAt: T, ...over })
const event = { id: 'e', title: 'Meeting', date: '2026-10-20', start: '10:00', end: '11:00', kind: 'online', source: 'm365', externalId: 'x#2026-10-20' }

async function synced(file?: string) {
  const server = new TestServer(file)
  server.repo.applyChanges({ upserts: { tasks: [task('t')], events: [event] } })
  const browser = new Browser(server)
  const tab = await browser.open()
  await tab.status('online')
  const stored = () => server.repo.loadState()
  const first = () => stored().tasks.find((t) => t.id === 't')!
  /** everything is confirmed and nothing is left in storage */
  const settled = async (t: Tab) => {
    await t.until((x) => x.state.status === 'online' && x.state.pending === 0)
    await t.until(() => ![...browser.storage.keys()].some((k) => k.startsWith('zendo.pending')), 'an empty queue')
  }
  return { server, browser, tab, stored, first, settled }
}

describe('the answer to a send gets lost although the server has carried it out', () => {
  for (const lostAs of ['network', 'proxy'] as const) {
    it(`what the user takes back afterwards stays taken back (${lostAs})`, async () => {
      const { server, tab, first, settled } = await synced()
      server.lostAs = lostAs
      server.loseAnswers = 1
      tab.store.updateTask('t', { dueDate: '2027-01-05' })
      await tab.status('offline')
      expect(first().dueDate).toBe('2027-01-05')
      tab.store.updateTask('t', { dueDate: undefined })
      await settled(tab)
      expect(first()).not.toHaveProperty('dueDate')
      expect(tab.store.tasks[0].dueDate).toBeUndefined()
      expect(tab.state.replaced).toEqual([])
      tab.close()
    })
  }

  it('a completion undone, a deletion undone and a corrected note arrive as they are', async () => {
    const { server, tab, stored, first, settled } = await synced()
    server.loseAnswers = 1
    tab.run(() => {
      tab.store.completeTask('t')
      tab.store.deleteEvent('e')
      tab.store.saveReview('daily', '2026-10-20', 'Called Meyer')
    })
    await tab.status('offline')
    tab.store.completeTask('t', false)
    tab.store.undoDeletion()
    tab.store.saveReview('daily', '2026-10-20', 'Called Maier')
    await settled(tab)
    expect(first().status).toBe('todo')
    expect(stored().events).toHaveLength(1)
    expect(stored().reviews.map((r) => r.notes)).toEqual(['Called Maier'])
    expect(tab.state.replaced).toEqual([])
    tab.close()
  })

  it('also after a reload, and after another window took the queue over', async () => {
    const { server, browser, tab, first, settled } = await synced()
    server.loseAnswers = 1
    tab.store.updateTask('t', { description: 'typo' })
    await tab.status('offline')
    server.up = false
    const again = await tab.reload()
    await again.until((t) => t.store.tasks[0]?.description === 'typo')
    again.store.updateTask('t', { description: undefined })
    again.close()
    server.up = true
    const other = await browser.open()
    await other.status('online')
    await settled(other)
    expect(first()).not.toHaveProperty('description')
    other.close()
  })

  it('what the merge replaced is reported all the same', async () => {
    const { server, tab, first, settled } = await synced()
    server.repo.applyChanges({ upserts: { tasks: [task('t', { description: 'long text from the tablet' })] } })
    await new Promise((r) => setTimeout(r, 5))
    server.loseAnswers = 1
    tab.store.updateTask('t', { description: 'short' })
    await settled(tab)
    expect(first().description).toBe('short')
    expect(tab.state.replaced).toEqual([expect.objectContaining({ id: 't', kind: 'field', replaced: { description: 'long text from the tablet' } })])
    tab.close()
  })

  it('so is a record the server refused', async () => {
    const { server, tab, settled } = await synced()
    server.loseAnswers = 1
    tab.store.updateTask('t', { dueDate: 'soon' })
    await settled(tab)
    expect(tab.state.quarantine).toEqual([expect.objectContaining({ id: 't', fields: ['dueDate'], record: expect.objectContaining({ dueDate: 'soon' }) })])
    tab.close()
  })

  it('a record deleted elsewhere in the meantime does not come back', async () => {
    const { server, tab, stored, settled } = await synced()
    server.loseAnswers = 1
    const item = tab.store.addInboxItem('note')
    await tab.status('offline')
    server.repo.applyChanges({ deletes: { inbox: [item.id] } }) // clarified on the phone
    await settled(tab)
    await tab.until((t) => t.store.inbox.length === 0)
    expect(stored().inbox).toEqual([])
    tab.close()
  })

  it('the server remembers across a restart', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'zendo-lost-')), 'zendo.db')
    const { server, tab, first, settled } = await synced(file)
    server.loseAnswers = 1
    tab.store.updateTask('t', { description: 'typo' })
    await tab.status('offline')
    tab.store.updateTask('t', { description: undefined })
    closeDb(server.db)
    server.use(openDb(file))
    await settled(tab)
    expect(first()).not.toHaveProperty('description')
    tab.close()
    closeDb(server.db)
  })

  it('a refusal after it says nothing about the first send: the same request is repeated', async () => {
    const { server, tab, first, settled } = await synced()
    const ids: string[] = []
    server.loseAnswers = 1
    tab.store.updateTask('t', { description: 'typo' })
    await tab.status('offline')
    server.intercept = (method, path) => {
      if (method !== 'POST' || path !== '/api/changes') return undefined
      const { sent } = JSON.parse([...tab.browser.storage].find(([k]) => k.startsWith('zendo.pending'))![1]) as { sent: { id: string }[] }
      ids.push(sent[0].id)
      return ids.length < 2 ? Response.json({ error: 'disk full' }, { status: 500 }) : undefined
    }
    tab.store.updateTask('t', { description: undefined })
    await vi.waitFor(() => expect(ids.length).toBeGreaterThan(1), { timeout: 10_000 }) // the second retry comes after 5 s
    server.intercept = null
    await settled(tab)
    expect(ids[1]).toBe(ids[0])
    expect(first()).not.toHaveProperty('description')
    tab.close()
  }, 15_000)

  it('the server keeps a limited number of answers, and writes without an id as they come', () => {
    const { repo } = new TestServer()
    let runs = 0
    const write = (id?: string) => repo.once(id, () => ({ n: ++runs }))
    expect([write('a'), write('a'), write(), write()]).toEqual([{ n: 1 }, { n: 1, repeated: true }, { n: 2 }, { n: 3 }])
    for (let i = 0; i < 2000; i++) write(`x${i}`)
    expect(repo.answerTo('a')).toBeUndefined()
    expect(repo.answerTo('x0')).toEqual({ n: 4 })
    expect(() => repo.once('broken', () => { throw new Error('disk full') })).toThrow('disk full')
    expect(repo.answerTo('broken')).toBeUndefined()
  })

  it('an import that did arrive counts as imported', async () => {
    const { server, tab, stored, settled } = await synced()
    tab.store.updateTask('t', { title: 'edited just before' })
    server.loseAnswers = 1
    await tab.run(() => tab.sync.importSnapshot({ ...tab.store.exportData(), tasks: [task('imported')] }))
    await settled(tab)
    for (const tasks of [stored().tasks, tab.store.tasks]) expect(tasks.map((t) => t.id)).toEqual(['imported'])
    expect(tab.state.replaced).toEqual([])
    tab.close()
  })
})

describe('windows without Web Locks', () => {
  it('a change both windows send counts once', async () => {
    const { server, browser, tab: a, stored } = await synced()
    browser.hasLocks = false
    a.close()
    const one = await browser.open()
    await one.status('online')
    server.up = false
    const item = one.store.addInboxItem('note')
    await one.status('offline')
    const two = await browser.open() // takes over what it finds, although the first window is still open
    await two.until((t) => t.store.inbox.length === 1)
    server.up = true
    await one.status('online')
    one.store.fileInboxItem(item.id)
    await one.until((t) => t.state.pending === 0 && stored().inbox.length === 0)
    two.close()
    const three = await browser.open()
    await three.status('online')
    expect(stored().inbox).toEqual([])
    one.close()
    three.close()
  })
})

describe('the storage of the browser is full', () => {
  const fill = (b: Browser) => (b.quota = [...b.storage].reduce((n, [k, v]) => n + k.length + v.length, 0))

  it('writing goes on and reaches the server; what cannot be kept here is said', async () => {
    const { server, browser, tab, stored, settled } = await synced()
    fill(browser)
    server.up = false
    expect(() => tab.store.addInboxItem('call back')).not.toThrow()
    expect(tab.state.unstored).toBe(true)
    server.up = true
    await settled(tab)
    expect(tab.state.unstored).toBe(false)
    expect(stored().inbox.map((i) => i.text)).toEqual(['call back'])
    tab.close()
  })

  it('a window opened with it syncs as well', async () => {
    const { server, browser, tab, stored } = await synced()
    tab.close()
    fill(browser)
    server.repo.addInboxItem('from the phone')
    const again = await browser.open()
    await again.status('online')
    expect(again.store.inbox.map((i) => i.text)).toEqual(['from the phone'])
    again.store.addInboxItem('from here')
    await again.until(() => stored().inbox.length === 2)
    again.close()
  })

  it('an import bigger than it works', async () => {
    const { browser, tab, stored } = await synced()
    browser.quota = 50_000
    await tab.run(() => tab.sync.importSnapshot({ ...tab.store.exportData(), tasks: [task('big', { description: 'x'.repeat(60_000) })] }))
    expect(stored().tasks.map((t) => t.id)).toEqual(['big'])
    expect(tab.store.tasks.map((t) => t.id)).toEqual(['big'])
    const again = await tab.reload()
    await again.status('online')
    expect(again.store.tasks.map((t) => t.id)).toEqual(['big'])
    again.close()
  })

  it('the copy before a decision is left out, and said to be, when it would take the room of the data itself', async () => {
    const { server, browser, tab } = await synced()
    tab.store.addTask({ title: 'only here', description: 'x'.repeat(10_000) })
    await tab.until((t) => t.state.pending === 0)
    tab.close()
    browser.storage.delete('zendo.synced')
    server.use(openDb(':memory:'))
    server.repo.applyChanges({ upserts: { tasks: [task('s', { description: 'y'.repeat(10_000) })] } })
    browser.quota = 25_000 // the cache and its copy fit, but nothing else
    const again = await browser.open()
    await again.status('conflict')
    expect(again.state.conflict.copied).toBe(false)
    expect(browser.storage.has('zendo.pre-sync-backup')).toBe(false)
    again.close()
  })

  it('an old copy gives way to changes that are not sent yet', async () => {
    const { server, browser, tab } = await synced()
    browser.storage.set('zendo.pre-sync-backup', 'x'.repeat(5000))
    fill(browser)
    server.up = false
    tab.store.addInboxItem('call back')
    expect(tab.state.unstored).toBe(false)
    expect(browser.storage.has('zendo.pre-sync-backup')).toBe(false)
    tab.close()
  })
})

describe('settings', () => {
  it('one that was removed is gone on the other devices as well', async () => {
    const { server, tab } = await synced()
    tab.store.updateSettings({ autoClarify: true, hidePrivate: true })
    await tab.until((t) => t.state.pending === 0)
    const phone = await new Browser(server).open()
    await phone.until((t) => t.store.settings.autoClarify === true)
    tab.store.updateSettings({ autoClarify: undefined })
    await tab.until((t) => t.state.pending === 0 && !('autoClarify' in server.repo.loadState().settings!))
    phone.focus()
    await phone.until((t) => !t.store.settings.autoClarify)
    expect(phone.store.settings).toMatchObject({ hidePrivate: true, workdayStart: '08:00' })
    await tab.run(() => tab.sync.importSnapshot({ ...tab.store.exportData(), settings: { locale: 'de' } }))
    expect(tab.store.settings.hidePrivate).toBeUndefined()
    tab.close()
    phone.close()
  })

  it('the language found in the browser stays while the server has none', async () => {
    const { server, tab } = await synced()
    tab.store.updateSettings({ locale: 'de' })
    await tab.until((t) => t.state.pending === 0)
    server.db.exec(`UPDATE settings SET value = '{"hidePrivate":true}'`)
    server.repo.addInboxItem('x')
    tab.focus()
    await tab.until((t) => t.store.settings.hidePrivate === true)
    expect(tab.store.settings.locale).toBe('de')
    tab.close()
  })

  it('the later change of the same one wins, not the one that arrives later', async () => {
    const { server, browser, tab, settled } = await synced()
    const phone = await new Browser(server).open()
    await phone.status('online')
    phone.browser.online = false
    phone.store.updateSettings({ dayCapacityHours: 6, workdayStart: '07:00' })
    await phone.status('offline')
    await new Promise((r) => setTimeout(r, 5))
    tab.store.updateSettings({ dayCapacityHours: 4 })
    await settled(tab)
    phone.browser.online = true
    await phone.until((t) => t.state.status === 'online' && t.store.settings.dayCapacityHours === 4)
    expect(server.repo.loadState().settings).toMatchObject({ dayCapacityHours: 4, workdayStart: '07:00' })
    expect(browser.storage.size).toBeGreaterThan(0)
    tab.close()
    phone.close()
  })
})

describe('long lists', () => {
  it('up to 500 decisions are kept, beyond that their number is', async () => {
    const { server, tab } = await synced()
    const many = Array.from({ length: 510 }, (_, i) => task(`m${i}`))
    server.repo.applyChanges({ upserts: { tasks: many } })
    tab.focus()
    await tab.until((t) => t.store.tasks.length === 511)
    server.up = false
    tab.run(() => many.forEach((t) => tab.store.updateTask(t.id, { description: 'mine' })))
    await new Promise((r) => setTimeout(r, 5))
    server.repo.applyChanges({ upserts: { tasks: many.map((t) => ({ ...t, description: 'theirs' })) } })
    server.up = true
    await tab.until((t) => t.state.replaced.length > 0)
    expect(tab.state.replaced).toHaveLength(500)
    expect(tab.state.missing!.replaced).toBe(10)
    const again = await tab.reload()
    expect(again.state.missing!.replaced).toBe(10)
    again.close()
  })
})
