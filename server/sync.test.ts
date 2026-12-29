import { beforeAll, describe, expect, it } from 'vitest'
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
