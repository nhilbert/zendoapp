import { type Pending, readPending, serializePending } from './queue'
import { storage } from './storage'

/**
 * Changes the server has not confirmed yet (offline, expired sign-in), kept across reloads. Every open window has
 * its own queue under PENDING_CHANGES.<id>, so windows cannot overwrite each other's. The id is new on every load:
 * the queue of a closed or reloaded window has no owner any more, and an open window takes it over.
 *
 * Who is still open is told by Web Locks: each window holds one named by its id, and the browser frees it when the
 * window is gone. A browser without them (or a page without https) cannot tell. There every window takes over what
 * it finds at start, and an open one, which keeps its changes in memory, sends them as well. What was already on its
 * way carries its request id along and is carried out once. Edits never sent before get an id from each window: the
 * second send changes nothing as long as the record is still there, but brings back one deleted in between.
 */
export const PENDING_CHANGES = 'zendo.pending-changes'
const PREFIX = `${PENDING_CHANGES}.`
const LOCK = 'zendo-window.'

const webLocks = (): LockManager | undefined => (typeof navigator === 'undefined' ? undefined : navigator.locks)

export class TabQueue {
  private id = crypto.randomUUID()
  private key = PREFIX + this.id
  private closed = new AbortController()
  private release: () => void = () => {}
  /** queues of windows that are open now: taken over as soon as they close */
  private waiting = new Set<string>()

  constructor() {
    const held = new Promise<void>((resolve) => (this.release = resolve))
    void webLocks()?.request(LOCK + this.id, () => held)
  }

  /** false: the browser did not store it (full, blocked) */
  store(pending: Pending | null): boolean {
    if (pending) return storage.setFirst(this.key, serializePending(pending))
    storage.remove(this.key)
    return true
  }

  /**
   * Hands every queue without an owner to `take`, which returns whether it is stored in this window's queue now.
   * Only then the other one is removed, and only if nobody wrote to it meanwhile.
   */
  async adopt(take: (changes: Pending) => boolean): Promise<void> {
    const takeOver = (key: string) => {
      const raw = this.closed.signal.aborted ? null : storage.get(key)
      if (raw === null) return
      if (take(readPending(raw)) && storage.get(key) === raw) storage.remove(key)
    }
    const keys = storage.keys()
    // One key for all windows: how earlier versions stored them.
    if (keys.includes(PENDING_CHANGES)) takeOver(PENDING_CHANGES)
    const others = keys.filter((k) => k.startsWith(PREFIX) && k !== this.key)
    const locks = webLocks()
    if (!locks) return others.forEach(takeOver)
    await Promise.all(
      others.map((key) =>
        locks.request(LOCK + key.slice(PREFIX.length), { ifAvailable: true }, (lock) => {
          if (lock) takeOver(key)
          else this.waitFor(locks, key, takeOver)
        }),
      ),
    )
  }

  private waitFor(locks: LockManager, key: string, takeOver: (key: string) => void): void {
    if (this.waiting.has(key)) return
    this.waiting.add(key)
    locks
      .request(LOCK + key.slice(PREFIX.length), { signal: this.closed.signal }, () => takeOver(key))
      .catch(() => undefined) // this window closed first
      .finally(() => this.waiting.delete(key))
  }

  /** Lets go of the queue; what is stored stays for the next window. */
  close(): void {
    this.closed.abort()
    this.release()
  }
}

/** Everything stored by any window, for tests and support. */
export const storedPending = (): Pending[] =>
  storage
    .keys()
    .filter((k) => k === PENDING_CHANGES || k.startsWith(PREFIX))
    .map((k) => readPending(storage.get(k)))
