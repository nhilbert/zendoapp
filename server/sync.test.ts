import { beforeAll, describe, expect, it } from 'vitest'
import { openDb } from './db.ts'
import { Browser, TestServer, installBrowserGlobals } from './test/clients.ts'

/** Whole scenarios with several windows and devices; the details are covered in src/sync/pending.test.ts and repo.test.ts. */
beforeAll(installBrowserGlobals)

const titles = (xs: { title: string }[]) => xs.map((x) => x.title).sort()
const texts = (xs: { text: string }[]) => xs.map((x) => x.text).sort()

/** A server with one task and two devices that have both synced it. */
async function twoDevices() {
  const server = new TestServer()
  server.repo.applyChanges({ upserts: { tasks: [{ id: 't1', title: 'shared', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 1, createdAt: '2026-01-01T08:00:00.000Z', updatedAt: '2026-01-01T08:00:00.000Z' }] } })
  const laptop = await new Browser(server).open()
  const phone = await new Browser(server).open()
  await laptop.status('online')
  await phone.status('online')
  const stored = () => server.repo.loadState()
  return { server, laptop, phone, stored }
}

describe('two devices', () => {
  it('a change on one arrives on the other', async () => {
    const { laptop, phone, stored } = await twoDevices()
    laptop.store.addTask({ title: 'from the laptop' })
    await laptop.until((t) => t.state.pending === 0 && stored().tasks.length === 2)
    phone.focus()
    await phone.until((t) => t.store.tasks.length === 2)
    expect(titles(phone.store.tasks)).toEqual(['from the laptop', 'shared'])
    laptop.close()
    phone.close()
  })

  it('what was written offline is sent once the server is back, also after a reload', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    server.up = false
    phone.store.addInboxItem('on the train')
    await phone.status('offline')
    const again = await phone.reload()
    expect(texts(again.store.inbox)).toEqual(['on the train'])
    server.up = true
    const online = await again.reload()
    await online.status('online')
    expect(texts(stored().inbox as never)).toEqual(['on the train'])
    laptop.close()
    online.close()
  })
})

describe('two windows of one browser', () => {
  async function twoWindows(hasLocks = true) {
    const server = new TestServer()
    server.repo.applyChanges({ upserts: { inbox: [{ id: 'i0', text: 'first', createdAt: '2026-01-01T08:00:00.000Z' }] } })
    const browser = new Browser(server)
    browser.hasLocks = hasLocks
    const a = await browser.open()
    await a.status('online')
    const b = await browser.open()
    await b.status('online')
    return { server, browser, a, b, stored: () => texts(server.repo.loadState().inbox as never) }
  }

  for (const hasLocks of [true, false]) {
    it(`both keep what they wrote while the server was away, although both reload (${hasLocks ? 'with' : 'without'} Web Locks)`, async () => {
      const { server, a, b, stored } = await twoWindows(hasLocks)
      server.up = false
      a.store.addInboxItem('from window A')
      b.store.addInboxItem('from window B')
      await a.status('offline')
      await b.status('offline')
      const a2 = await a.reload()
      const b2 = await b.reload()
      await a2.until((t) => t.store.inbox.length >= 2, 'the own entry after the reload')
      server.up = true
      const a3 = await a2.reload()
      const b3 = await b2.reload()
      await a3.status('online')
      await b3.status('online')
      await a3.until(() => stored().length === 3)
      expect(stored()).toEqual(['first', 'from window A', 'from window B'])
      a3.close()
      b3.close()
    })
  }

  it('shows the entries of a closed window right away, even while the server is away', async () => {
    const { server, a, b } = await twoWindows()
    server.up = false
    a.store.addInboxItem('from window A')
    b.store.addInboxItem('from window B') // B writes the shared cache last, without A's entry
    a.close()
    b.close()
    const c = await a.browser.open()
    await c.until((t) => t.store.inbox.length === 3)
    expect(texts(c.store.inbox)).toEqual(['first', 'from window A', 'from window B'])
    c.close()
  })

  it('an open window takes over what another one could not send before it was closed', async () => {
    const { server, browser, a, b, stored } = await twoWindows()
    server.up = false
    a.store.addInboxItem('unsent')
    a.close()
    server.up = true
    b.focus()
    await b.until(() => stored().includes('unsent'))
    await b.until((t) => texts(t.store.inbox).includes('unsent'))
    await b.until(() => ![...browser.storage.keys()].some((k) => k.startsWith('zendo.pending')), 'no queue left behind')
    b.close()
  })

  it('leaves the queue of a window that is still open alone', async () => {
    const { server, browser, a, b } = await twoWindows()
    server.up = false
    a.store.addInboxItem('still mine')
    const before = [...browser.storage].filter(([k]) => k.startsWith('zendo.pending'))
    const c = await browser.open()
    await new Promise((r) => setTimeout(r, 100))
    expect([...browser.storage].filter(([k]) => k.startsWith('zendo.pending'))).toEqual(before)
    for (const t of [a, b, c]) t.close()
  })

  it('takes over the queue an earlier version left under the shared key', async () => {
    const server = new TestServer()
    server.repo.applyChanges({ upserts: { inbox: [{ id: 'i0', text: 'first', createdAt: '2026-01-01T08:00:00.000Z' }] } })
    const browser = new Browser(server)
    browser.storage.set('zendo.synced', '1')
    browser.storage.set('zendo.pending-changes', JSON.stringify({ upserts: { inbox: [{ id: 'i1', text: 'before the update', createdAt: '2026-01-02T08:00:00.000Z' }] }, deletes: {}, settings: { locale: 'de' } }))
    const t = await browser.open()
    await t.status('online')
    expect(texts(server.repo.loadState().inbox as never)).toEqual(['before the update', 'first'])
    expect(server.repo.loadState().settings).toMatchObject({ locale: 'de' })
    expect(browser.storage.has('zendo.pending-changes')).toBe(false)
    t.close()
  })

  it('two windows that edited different fields of the same record offline lose neither', async () => {
    const { server, laptop: first, phone, stored } = await twoDevices()
    phone.close()
    const second = await first.browser.open()
    await second.status('online')
    server.up = false
    first.store.updateTask('t1', { title: 'new title' })
    second.store.updateTask('t1', { priority: 'high' })
    first.close()
    second.close()
    server.up = true
    const again = await first.browser.open()
    await again.status('online')
    expect(stored().tasks[0]).toMatchObject({ title: 'new title', priority: 'high' })
    again.close()
  })
})

describe('the server cannot save', () => {
  const full = (method: string) => (method === 'POST' ? Response.json({ error: 'internal_error' }, { status: 500 }) : undefined)

  it('says so instead of "saved", keeps fetching what others wrote, and sends once it works again', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    server.intercept = full
    laptop.store.addTask({ title: 'not saved yet' })
    await laptop.status('error')
    expect(laptop.state.pending).toBe(1)
    server.repo.applyChanges({ upserts: { inbox: [{ id: 'x', text: 'by an agent', createdAt: '2026-01-02T08:00:00.000Z' }] } })
    laptop.focus()
    await laptop.until((t) => t.store.inbox.length === 1, 'the entry of the agent')
    expect(titles(laptop.store.tasks)).toEqual(['not saved yet', 'shared'])
    expect(laptop.state.status).toBe('error')

    const again = await laptop.reload()
    await again.status('error') // and not "server not reachable"
    expect(titles(again.store.tasks)).toEqual(['not saved yet', 'shared'])
    server.intercept = null
    await again.status('online')
    expect(titles(stored().tasks as never)).toEqual(['not saved yet', 'shared'])
    again.close()
    phone.close()
  })

  it('sets one record the server refuses aside, visibly, and sends the rest', async () => {
    const { laptop, phone, stored } = await twoDevices()
    laptop.store.addTask({ title: 'broken', dueDate: 'tomorrow' })
    laptop.store.addTask({ title: 'fine' })
    laptop.store.updateSettings({ workdayStart: 'early', workdayEnd: '17:00' })
    await laptop.until(() => stored().tasks.length === 2)
    await laptop.until((t) => t.state.status === 'online' && t.state.pending === 0)
    expect(titles(stored().tasks as never)).toEqual(['fine', 'shared'])
    expect(stored().settings).toMatchObject({ workdayEnd: '17:00' })
    expect(stored().settings).not.toHaveProperty('workdayStart')
    expect(laptop.state.quarantine).toEqual([
      expect.objectContaining({ collection: 'tasks', label: 'broken', fields: ['dueDate'], record: expect.objectContaining({ title: 'broken', dueDate: 'tomorrow' }) }),
      expect.objectContaining({ collection: 'settings', id: 'workdayStart', record: { workdayStart: 'early' } }),
    ])
    const again = await laptop.reload()
    expect(again.state.quarantine).toHaveLength(2)
    again.run(() => again.sync.dismissQuarantine(again.state.quarantine[0]))
    expect(again.state.quarantine).toHaveLength(1)
    again.close()
    phone.close()
  })

  it('sends a queue that is too big for one request in parts, projects before their tasks', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    const refused: number[] = []
    server.intercept = (m, _p, body) => (m === 'POST' && body.length > 2500 ? (refused.push(body.length), Response.json({ error: 'too_large' }, { status: 413 })) : undefined)
    const p = laptop.store.addProject({ name: 'Website' })
    for (let i = 0; i < 12; i++) laptop.store.addTask({ title: `task ${i}`, projectId: p.id })
    await laptop.until((t) => t.state.pending === 0 && stored().tasks.length === 13)
    expect(refused.length).toBeGreaterThan(0)
    expect(stored().tasks.filter((t) => t.projectId === p.id)).toHaveLength(12)
    expect(laptop.state).toMatchObject({ status: 'online', replaced: [] })

    // One change that is too big by itself is set aside, visibly; everything after it still arrives.
    const big = laptop.store.addTask({ title: 'x'.repeat(3000) })
    laptop.store.saveReview('daily', '2026-10-20', 'after it')
    await laptop.until((t) => t.state.pending === 0 && stored().reviews.length === 1)
    await laptop.until((t) => t.store.tasks.length === 13)
    expect(laptop.state.status).toBe('online')
    expect(laptop.state.quarantine).toEqual([expect.objectContaining({ id: big.id, fields: ['too_large'], record: expect.objectContaining({ title: big.title }) })])
    laptop.close()
    phone.close()
  })

  it('a tab from before an update keeps its changes and asks to reload', async () => {
    const { server, laptop, phone } = await twoDevices()
    server.intercept = (_m, path) => (path.startsWith('/api/') ? Response.json({ error: 'outdated_client' }, { status: 409 }) : undefined)
    laptop.store.addTask({ title: 'typed in the old tab' })
    await laptop.status('outdated')
    server.intercept = null
    const again = await laptop.reload()
    await again.status('online')
    expect(titles(server.repo.loadState().tasks as never)).toEqual(['shared', 'typed in the old tab'])
    again.close()
    phone.close()
  })
})

describe('deleted projects', () => {
  it('a task added elsewhere becomes a task without a project instead of vanishing, and is reported', async () => {
    const { laptop, phone, stored } = await twoDevices()
    const p = laptop.store.addProject({ name: 'Website' })
    await laptop.until((t) => t.state.pending === 0 && stored().projects.length === 1)
    phone.focus()
    await phone.until((t) => t.store.projects.length === 1)
    phone.browser.online = false
    phone.store.addTask({ title: 'Send offer', projectId: p.id, status: 'next' })
    laptop.store.deleteProject(p.id)
    await laptop.until((t) => t.state.pending === 0 && stored().projects.length === 0)
    phone.browser.online = true
    const again = await phone.reload()
    await again.status('online')
    const task = again.store.tasks.find((t) => t.title === 'Send offer')
    expect(task).toMatchObject({ projectId: null, status: 'next' })
    expect(again.state.replaced).toEqual([expect.objectContaining({ kind: 'detached', collection: 'tasks', id: task!.id, label: 'Send offer', from: 'server' })])
    laptop.close()
    again.close()
  })
})

describe('settings', () => {
  it('two devices change different settings without undoing each other', async () => {
    const { laptop, phone, stored } = await twoDevices()
    phone.browser.online = false
    phone.store.updateSettings({ workDays: [1, 2, 3, 4] })
    laptop.store.updateSettings({ hidePrivate: true, workdayStart: '10:00' })
    await laptop.until((t) => t.state.pending === 0 && !!stored().settings)
    phone.browser.online = true
    const again = await phone.reload()
    await again.status('online')
    expect(stored().settings).toMatchObject({ hidePrivate: true, workdayStart: '10:00', workDays: [1, 2, 3, 4] })
    expect(again.store.settings).toMatchObject({ hidePrivate: true, workdayStart: '10:00', workDays: [1, 2, 3, 4] })
    laptop.close()
    again.close()
  })
})

describe('daily notes', () => {
  it('begun on two devices, both texts end up in the one note of the day', async () => {
    const { laptop, phone, stored } = await twoDevices()
    phone.browser.online = false
    phone.store.saveReview('daily', '2026-10-20', 'written on the train')
    laptop.store.saveReview('daily', '2026-10-20', 'written at the desk')
    await laptop.until((t) => t.state.pending === 0 && stored().reviews.length === 1)
    phone.browser.online = true
    const again = await phone.reload()
    await again.status('online')
    laptop.focus()
    await laptop.until((t) => t.store.reviews[0].notes.includes('train'))
    for (const reviews of [stored().reviews as unknown as { notes: string }[], again.store.reviews, laptop.store.reviews]) {
      expect(reviews).toHaveLength(1)
      expect(reviews[0].notes).toContain('written at the desk')
      expect(reviews[0].notes).toContain('written on the train')
    }
    laptop.close()
    again.close()
  })
})

describe('another database behind the same address', () => {
  /** The server lost its data folder and got one capture from outside before the browser came back. */
  const replaceDatabase = (server: TestServer) => {
    server.use(openDb(':memory:'))
    server.repo.addInboxItem('captured from outside')
  }

  it('asks instead of overwriting this browser; keeping the browser puts its data back', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    laptop.store.addTask({ title: 'important' })
    await laptop.until((t) => t.state.pending === 0 && stored().tasks.length === 2)
    phone.close()
    replaceDatabase(server)
    laptop.focus() // the open window notices as well
    await laptop.status('conflict')
    const again = await laptop.reload()
    await again.status('conflict')
    expect(again.state.conflict.reason).toBe('database')
    expect(titles(again.store.tasks)).toEqual(['important', 'shared'])
    await again.run(() => again.sync.resolveConflict('browser'))
    expect(titles(stored().tasks as never)).toEqual(['important', 'shared'])
    const later = await again.reload()
    await later.status('online')
    later.close()
  })

  it('a browser from before the database had an id asks only when it shares nothing with the server', async () => {
    const { server, laptop, phone } = await twoDevices()
    laptop.browser.storage.delete('zendo.db-id')
    const known = await laptop.reload()
    await known.status('online') // same records: adopted silently
    phone.close()
    known.browser.storage.delete('zendo.db-id')
    replaceDatabase(server)
    known.close()
    const again = await known.browser.open()
    await again.status('conflict')
    expect(titles(again.store.tasks)).toEqual(['shared'])
    again.close()
  })
})

describe('choosing and importing', () => {
  async function conflict() {
    const { server, laptop, phone, stored } = await twoDevices()
    phone.close()
    laptop.browser.storage.delete('zendo.synced')
    server.repo.applyChanges({ upserts: { tasks: [{ ...stored().tasks[0], title: 'changed on the server' }], inbox: [{ id: 'only-server', text: 'only there', createdAt: '2026-01-01T08:00:00.000Z' }] } })
    laptop.store.addTask({ title: 'only here' })
    laptop.close()
    const t = await laptop.browser.open()
    await t.status('conflict')
    return { server, t, stored }
  }

  it('the conflict names the differences and the last change of each side', async () => {
    const { t, server } = await conflict()
    expect(t.state.conflict).toMatchObject({
      reason: 'first',
      onlyBrowser: { titles: ['only here'], count: 1 },
      onlyServer: { titles: ['only there'], count: 1 },
      different: { titles: ['shared'], count: 1 },
      server: { lastChange: server.repo.changedAt() },
    })
    expect(Date.parse(t.state.conflict.browser.lastChange)).toBeGreaterThan(0)
    t.close()
  })

  it('when the server cannot copy its data first, nothing changes and the question stays', async () => {
    const { t, server, stored } = await conflict()
    server.intercept = (m) => (m === 'PUT' ? Response.json({ error: 'backup_failed' }, { status: 500 }) : undefined)
    await expect(t.run(() => t.sync.resolveConflict('browser'))).rejects.toThrow('backup_failed')
    expect(t.state.status).toBe('conflict')
    expect(titles(stored().tasks as never)).toEqual(['changed on the server'])
    server.intercept = null
    await t.run(() => t.sync.resolveConflict('browser'))
    expect(titles(stored().tasks as never)).toEqual(['only here', 'shared'])
    t.close()
  })

  it('an import the server refuses leaves everything as it was; a confirmed one replaces both sides', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    const file = { ...laptop.store.exportData(), tasks: [{ ...laptop.store.tasks[0], id: 'i1', title: 'imported' }] }
    server.intercept = (m) => (m === 'PUT' ? Response.json({ error: 'backup_failed' }, { status: 500 }) : undefined)
    await expect(laptop.run(() => laptop.sync.importSnapshot(file))).rejects.toThrow('backup_failed')
    expect(titles(laptop.store.tasks)).toEqual(['shared'])
    expect(laptop.state.status).toBe('online')
    server.intercept = null
    await laptop.run(() => laptop.sync.importSnapshot(file))
    expect(titles(laptop.store.tasks)).toEqual(['imported'])
    expect(titles(stored().tasks as never)).toEqual(['imported'])
    server.up = false
    await expect(laptop.run(() => laptop.sync.importSnapshot(file))).rejects.toThrow()
    laptop.close()
    phone.close()
  })

  it('an import an earlier version never got through is offered, not carried out', async () => {
    const { server, laptop, phone } = await twoDevices()
    phone.close()
    laptop.close()
    laptop.browser.storage.set('zendo.full-push', '1')
    server.repo.applyChanges({ upserts: { inbox: [{ id: 'i', text: 'newer than the import', createdAt: '2026-01-02T08:00:00.000Z' }] } })
    const again = await laptop.browser.open()
    await again.status('conflict')
    expect(again.state.conflict.reason).toBe('import')
    await again.run(() => again.sync.resolveConflict('server'))
    expect(texts(again.store.inbox)).toEqual(['newer than the import'])
    expect(laptop.browser.storage.has('zendo.full-push')).toBe(false)
    again.close()
  })

  it('an unusable record in the browser does not keep the others from reaching an empty server', async () => {
    const { server, laptop, phone, stored } = await twoDevices()
    phone.close()
    laptop.store.addTask({ title: 'fine' })
    await laptop.until((t) => t.state.pending === 0 && stored().tasks.length === 2)
    laptop.close()
    const cache = JSON.parse(laptop.browser.storage.get('zendo.v1')!)
    cache.state.tasks.push({ ...cache.state.tasks[0], id: 'odd', title: 'odd', status: 'later' }, cache.state.tasks[0])
    laptop.browser.storage.set('zendo.v1', JSON.stringify(cache))
    server.use(openDb(':memory:'))
    const again = await laptop.browser.open()
    await again.status('online')
    expect(titles(stored().tasks as never)).toEqual(['fine', 'shared'])
    expect(again.state.quarantine).toEqual([expect.objectContaining({ id: 'odd', fields: ['status'] })])
    again.close()
  })
})
