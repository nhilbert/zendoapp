/**
 * Several real sync clients against the real server, in one Node process (used by server/sync.test.ts).
 * A Browser owns a storage and its Web Locks; each Tab in it loads its own copy of the store and the sync
 * module (src/sync/server.ts), so nothing is shared except what tabs of one browser really share.
 * localStorage, fetch and window are globals: an AsyncLocalStorage tells them which tab is asking, also from
 * timers and promises that tab started.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { fileURLToPath } from 'node:url'
import { vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDb } from '../db.ts'
import { Repo } from '../repo.ts'
import { createApp } from '../app.ts'
import type { CalendarEvent, InboxItem, Project, Review, Settings, Task } from '../../src/domain/types.ts'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))
const current = new AsyncLocalStorage<Tab>()
const here = (): Tab => {
  const tab = current.getStore()
  if (!tab) throw new Error('browser API used outside a tab')
  return tab
}

/** The Zendo server behind fetch; it can be down, and can be swapped for one with another database. */
export class TestServer {
  up = true
  db!: DatabaseSync
  repo!: Repo
  app!: ReturnType<typeof createApp>
  /** answers a request instead of the server (e.g. a full disk), undefined: the server answers */
  intercept: ((method: string, path: string, body: string) => Response | undefined) | null = null
  /** so many answers to writes get lost on the way back, after the server has carried them out; 'proxy': a 502 arrives instead */
  loseAnswers = 0
  lostAs: 'network' | 'proxy' = 'network'
  constructor(file = ':memory:') {
    this.use(openDb(file))
  }
  use(db: DatabaseSync): void {
    this.db = db
    this.repo = new Repo(db)
    this.app = createApp({ repo: this.repo })
  }
}

interface Waiting {
  run: (lock: object | null) => void
}
/** Web Locks as far as the sync uses them: exclusive locks, ifAvailable, signal. */
class Locks {
  private held = new Map<string, Tab>()
  private queue = new Map<string, Waiting[]>()
  request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal } | ((l: object | null) => unknown), callback?: (l: object | null) => unknown): Promise<unknown> {
    const cb = (typeof options === 'function' ? options : callback)!
    const opts = typeof options === 'function' ? {} : options
    const tab = here()
    return new Promise((resolve, reject) => {
      const run = async (lock: object | null) => {
        if (lock) this.held.set(name, tab)
        try {
          resolve(await current.run(tab, () => cb(lock)))
        } catch (err) {
          reject(err as Error)
        } finally {
          if (lock && this.held.get(name) === tab) this.release(name)
        }
      }
      if (!this.held.has(name)) return void Promise.resolve().then(() => (this.held.has(name) ? (opts.ifAvailable ? run(null) : wait()) : run({ name })))
      if (opts.ifAvailable) return void Promise.resolve().then(() => run(null))
      const wait = () => {
        const w: Waiting = { run }
        this.queue.set(name, [...(this.queue.get(name) ?? []), w])
        opts.signal?.addEventListener('abort', () => {
          this.queue.set(name, (this.queue.get(name) ?? []).filter((x) => x !== w))
          reject(new Error('AbortError'))
        })
      }
      wait()
    })
  }
  private release(name: string): void {
    this.held.delete(name)
    const [next, ...rest] = this.queue.get(name) ?? []
    this.queue.set(name, rest)
    if (next) void next.run({ name })
  }
  /** The browser frees a closed tab's locks. */
  releaseAll(tab: Tab): void {
    for (const [name, owner] of [...this.held]) if (owner === tab) this.release(name)
  }
}

/** One browser profile: storage and locks shared by its tabs. */
export class Browser {
  readonly storage = new Map<string, string>()
  readonly locks = new Locks()
  readonly server: TestServer
  /** false: like a browser without Web Locks */
  hasLocks = true
  online = true
  /** characters the storage takes, as in a real browser (keys and values together) */
  quota = Infinity
  constructor(server: TestServer) {
    this.server = server
  }
  async open(): Promise<Tab> {
    const tab = new Tab(this)
    await tab.load()
    return tab
  }
}

interface Store {
  inbox: InboxItem[]
  projects: Project[]
  tasks: Task[]
  reviews: Review[]
  events: CalendarEvent[]
  settings: Settings
  fileInboxItem: (id: string) => void
  addInboxItem: (text: string) => InboxItem
  addTask: (input: Partial<Task> & { title: string }) => Task
  updateTask: (id: string, patch: Partial<Task>) => void
  deleteTask: (id: string) => void
  completeTask: (id: string, done?: boolean) => void
  deleteEvent: (id: string) => void
  undoDeletion: () => void
  addProject: (input: { name: string }) => Project
  deleteProject: (id: string) => void
  updateSettings: (patch: Partial<Settings>) => void
  saveReview: (kind: 'daily' | 'weekly', date: string, notes: string) => void
  exportData: () => Record<string, unknown>
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- modules of src are loaded untyped: this program has no DOM types
type Loose = any

/** One open window of a browser. */
export class Tab {
  readonly browser: Browser
  sync: Loose
  private useStore: Loose
  private useSync: Loose
  private stop: () => void = () => {}
  private listeners = new Map<string, Set<() => void>>()
  closed = false
  constructor(browser: Browser) {
    this.browser = browser
  }
  /** Runs fn as code of this tab. */
  run<T>(fn: () => T): T {
    return current.run(this, fn)
  }
  async load(): Promise<void> {
    await this.run(async () => {
      vi.resetModules()
      const src = (p: string) => import(/* @vite-ignore */ `${SRC}${p}`) as Promise<Loose>
      this.sync = await src('sync/server.ts')
      this.useStore = (await src('store/useStore.ts')).useStore
      this.useSync = (await src('store/useSync.ts')).useSync
      this.stop = this.sync.startSync()
    })
  }
  get store(): Store {
    const state = this.useStore.getState()
    // actions run as code of this tab
    return new Proxy(state, { get: (o, k) => (typeof o[k] === 'function' ? (...a: unknown[]) => this.run(() => o[k](...a)) : o[k]) }) as Store
  }
  get state(): { status: string; pending: number; message?: string; unstored?: boolean; missing?: { replaced: number; quarantine: number }; replaced: Loose[]; quarantine: Loose[]; conflict?: Loose } {
    return this.useSync.getState()
  }
  until(check: (tab: Tab) => boolean, what = String(check)): Promise<void> {
    return vi.waitFor(
      () => {
        if (!check(this)) throw new Error(`still waiting for ${what} (status ${this.state.status}, ${this.state.pending} pending, ${this.state.message ?? ''})`)
      },
      { timeout: 5000, interval: 20 },
    )
  }
  status(status: string): Promise<void> {
    return this.until((t) => t.state.status === status, `status ${status}`)
  }
  focus(): void {
    this.run(() => this.listeners.get('focus')?.forEach((fn) => fn()))
  }
  /** The window is gone, without a chance to do anything: no more answers, timers or locks. */
  close(): void {
    this.closed = true
    this.run(() => this.stop())
    this.browser.locks.releaseAll(this)
  }
  async reload(): Promise<Tab> {
    this.close()
    return this.browser.open()
  }
  listen(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
  }
  unlisten(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
}

export function installBrowserGlobals(): void {
  const storage = () => here().browser.storage
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage().get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (here().closed) return
      const used = [...storage()].reduce((n, [key, value]) => n + (key === k ? 0 : key.length + value.length), 0)
      if (used + k.length + String(v).length > here().browser.quota) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      storage().set(k, String(v))
    },
    removeItem: (k: string) => void (here().closed || storage().delete(k)),
    key: (i: number) => [...storage().keys()][i] ?? null,
    get length() {
      return storage().size
    },
  })
  vi.stubGlobal('navigator', {
    get locks() {
      return here().browser.hasLocks ? here().browser.locks : undefined
    },
  })
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, fn: () => void) => here().listen(type, fn),
    removeEventListener: (type: string, fn: () => void) => here().unlisten(type, fn),
  })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const tab = here()
    const { server, online } = tab.browser
    if (tab.closed) return new Promise(() => {})
    if (!server.up || !online) throw new TypeError('Failed to fetch')
    const instead = server.intercept?.(init.method ?? 'GET', path, String(init.body ?? ''))
    if (instead) return instead
    const answer = await server.app.request(path, { method: init.method, body: init.body, headers: { ...(init.headers as Record<string, string>), host: '127.0.0.1:5174' } })
    if (init.method && server.loseAnswers > 0) {
      server.loseAnswers -= 1
      if (server.lostAs === 'proxy') return new Response('<h1>Bad Gateway</h1>', { status: 502 })
      throw new TypeError('Failed to fetch')
    }
    return answer
  })
}
