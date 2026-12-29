import type { CalendarEvent, InboxItem, PlanBlock, Project, Review, Settings, Task } from '@/domain/types'
import { DEFAULT_SETTINGS } from '@/domain/types'
import { useStore } from '@/store/useStore'
import { useSync, type Conflict, type Quarantined, type Replaced, type Side, type SyncStatus } from '@/store/useSync'
import { looksLikeSample } from '@/domain/sample'
import { recordLabel, sameValue } from '@/domain/merge'
import { COLLECTIONS, type Collection } from '@/domain/schema'
import { type CheckedSnapshot, type Lists, compareSides, lastChangeOf, readSnapshot, sameContent, sharesHistory } from '@/domain/snapshot'
import { withSingleNext } from '@/domain/taskRules'
import { NotConfigured, OutdatedApp, RequestTimeout, ServiceUnavailable, SignInRequired, TooLarge, api, isRefusal } from './api'
import { type Changes, type Identified, type Packet, type Pending, addBeneath, addToQueue, combined, countQueue, newQueue, queueToChanges, takeFrom } from './queue'
import { TabQueue } from './tabs'
import { PRE_SYNC_BACKUP, storage } from './storage'

export { PRE_SYNC_BACKUP }

/**
 * Keeps the Zustand store and the local server in step.
 *  - On start: server state wins when the server has data; otherwise the local
 *    data (browser cache, sample or prototype data) is pushed as the initial state.
 *  - Afterwards every store change is diffed per collection and sent as
 *    upserts/deletes, debounced and merged, with retries while offline.
 *  - On window focus the state is refreshed when the server reports a change. Each send also says
 *    which stamp it replaced on the server: when that is not the state this browser holds, somebody
 *    else wrote in between (an agent, the calendar job, another device) and the state is pulled.
 *  - Pulled state never hides unconfirmed changes: they stay on top until the server has them. While the
 *    server cannot store anything (status error) it is still read.
 *  - Each changed record carries the version it started from (its base), so the server merges it with
 *    what changed there meanwhile (src/domain/merge.ts) instead of overwriting; what the merge decided
 *    against one side is kept in useSync.replaced until the user has looked at it.
 *  - Every send has a request id. When no answer comes, the same request is repeated until there is one, and the
 *    server carries it out once (Repo.once); edits made meanwhile start from what was sent.
 *  - Unconfirmed changes are stored per window (tabs.ts); a window takes over those of windows that are gone.
 *  - A record the server refuses is set aside (useSync.quarantine), the others go on.
 * The browser cache (zustand persist) stays as an offline fallback.
 */
export interface Collections {
  inbox: InboxItem[]
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  blocks: PlanBlock[]
  reviews: Review[]
}
interface ServerState extends Collections {
  version: number
  settings: Partial<Settings> | null
  initialized: boolean
  changedAt: string | null
  dbId?: string
}
interface Written {
  changedAt: string
  previousChangedAt?: string | null
  adjusted?: number
  /** this request had arrived before; the answer is the one given then */
  repeated?: true
  replaced?: Replaced[]
  rejected?: { collection: Collection | 'settings'; id: string; fields: string[] }[]
  dbId?: string
}

/** Reference-based diff: records are immutable in the store, so a changed reference means a changed record. */
export function diffCollections(prev: Collections, next: Collections): Changes | null {
  const upserts: Changes['upserts'] = {}
  const deletes: Changes['deletes'] = {}
  let any = false
  for (const c of COLLECTIONS) {
    const a = prev[c] as Identified[]
    const b = next[c] as Identified[]
    if (a === b) continue
    const prevById = new Map(a.map((x) => [x.id, x]))
    const nextIds = new Set<string>()
    const ups: Identified[] = []
    for (const item of b) {
      nextIds.add(item.id)
      if (prevById.get(item.id) !== item) ups.push(item)
    }
    const dels = a.filter((x) => !nextIds.has(x.id)).map((x) => x.id)
    if (ups.length) {
      upserts[c] = ups
      any = true
    }
    if (dels.length) {
      deletes[c] = dels
      any = true
    }
  }
  return any ? { upserts, deletes } : null
}

/** The bases of a change: each changed or deleted record as it was before (prev), edited now. */
export function basesFor(prev: Collections, ch: Changes, editedAt: string): Changes['bases'] {
  const out: NonNullable<Changes['bases']> = {}
  for (const c of COLLECTIONS) {
    const ids = [...(ch.upserts[c] ?? []).map((r) => r.id), ...(ch.deletes[c] ?? [])]
    if (!ids.length) continue
    const before = new Map((prev[c] as Identified[]).map((r) => [r.id, r]))
    out[c] = Object.fromEntries(ids.map((id) => [id, { record: before.get(id) ?? null, editedAt }]))
  }
  return out
}

/** The settings that differ, with their new values (null: gone). */
function changedSettings(prev: Settings, next: Settings): Record<string, unknown> | undefined {
  const [a, b] = [prev, next] as unknown as Record<string, unknown>[]
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !sameValue(a[k], b[k]))
  return keys.length ? Object.fromEntries(keys.map((k) => [k, b[k] ?? null])) : undefined
}

const RETRY_MS = [2000, 5000, 15000, 30000]
const DEBOUNCE_MS = 300
const HANDSHAKE_RETRY_MS = 15000
/** Characters left free in the browser storage when a copy is kept there. */
const ROOM_TO_WORK = 100_000
/** Set once this browser has agreed with the server; from then on the server wins on start. */
export const FLAG_SYNCED = 'zendo.synced'
/** The database this browser agreed with (Repo.dbId): another one behind the same address does not win by itself. */
export const DB_ID = 'zendo.db-id'
/** Set when main.tsx seeded the sample on a fresh browser; such a store never counts as the user's data. */
export const FLAG_FRESH = 'zendo.fresh'
/** Set by earlier versions while an imported file still had to replace the server's data. */
export const FULL_PUSH = 'zendo.full-push'

const lists = (s: Collections) => s as unknown as Lists
const side = (s: Collections, lastChange: string | null): Side => ({ projects: s.projects.length, tasks: s.tasks.length, inbox: s.inbox.length, lastChange })

/** The server's records with the unconfirmed changes on top (upserts replace or add, deletes remove). */
export function overlay<T extends Identified>(records: T[], upserts: Map<string, Identified> | undefined, deletes: Set<string> | undefined): T[] {
  if (!upserts?.size && !deletes?.size) return records
  const out = records.filter((r) => !deletes?.has(r.id)).map((r) => (upserts?.get(r.id) as T | undefined) ?? r)
  const known = new Set(records.map((r) => r.id))
  for (const [id, r] of upserts ?? []) if (!known.has(id)) out.push(r as T)
  return out
}

let resolver: ((choice: 'browser' | 'server') => Promise<void>) | null = null
/** Called by the conflict dialog. Rejects when it did not work: then nothing has changed and the question stays. */
export const resolveConflict = (choice: 'browser' | 'server'): Promise<void> => resolver?.(choice) ?? Promise.resolve()

let refresher: (() => Promise<void>) | null = null
/** Pull the server state now if it changed (used after server-side jobs such as a calendar sync). */
export const refreshNow = (): Promise<void> => refresher?.() ?? Promise.resolve()

let importer: ((snap: CheckedSnapshot) => Promise<void>) | null = null
/**
 * Replaces everything, here and on the server, with an imported file. Resolves once the server has confirmed it;
 * rejects when it did not, and then everything here is as it was.
 */
export const importSnapshot = (snap: CheckedSnapshot): Promise<void> => importer?.(snap) ?? Promise.reject(new ServiceUnavailable())

/**
 * A list kept in browser storage and mirrored in useSync. All windows share it, so it is read again before each
 * change. The oldest entries beyond `MAX_LISTED` go, and how many went is kept until the list is empty.
 */
const MAX_LISTED = 500
function storedList<T>(name: 'replaced' | 'quarantine', usable: (x: T) => boolean) {
  const key = `zendo.${name}`
  let unstored: T[] | null = null // what the storage had no room for
  const load = (): T[] => {
    if (unstored) return unstored
    try {
      const list = JSON.parse(storage.get(key) ?? '[]') as T[]
      return Array.isArray(list) ? list.filter((x) => !!x && usable(x)) : []
    } catch {
      return []
    }
  }
  const missing = () => Number(storage.get(`${key}-missing`)) || 0
  const show = () => useSync.getState().set({ [name]: load(), missing: { ...useSync.getState().missing, [name]: missing() } })
  const save = (all: T[]): boolean => {
    const list = all.slice(0, MAX_LISTED)
    if (!list.length) storage.remove(`${key}-missing`)
    else if (all.length > list.length) storage.set(`${key}-missing`, String(missing() + all.length - list.length))
    unstored = null
    if (!list.length) storage.remove(key)
    else if (!storage.set(key, JSON.stringify(list))) unstored = list
    show()
    return !unstored
  }
  return {
    load,
    show,
    /** Newest first; an entry with the same key replaces the older one. False: only this window knows them. */
    add: (incoming: T[], keyOf: (x: T) => string): boolean => {
      const fresh = new Set(incoming.map(keyOf))
      return save([...incoming, ...load().filter((x) => !fresh.has(keyOf(x)))])
    },
    remove: (entry: T) => save(load().filter((x) => !sameValue(x, entry))),
  }
}
const isCollection = (c: string) => (COLLECTIONS as readonly string[]).includes(c)

/** What merges decided against one side, until the user has looked at it (kept across reloads). */
export const REPLACED = 'zendo.replaced'
const replacedList = storedList<Replaced>('replaced', (r) => typeof r.id === 'string' && isCollection(r.collection))
const noteReplaced = (incoming: Replaced[]) => replacedList.add(incoming, (r) => `${r.collection}:${r.id}:${r.kind}:${(r.fields ?? []).join(',')}`)
/** "Fine": forget a report. */
export const dismissReplaced = (r: Replaced): void => void replacedList.remove(r)

/** Records the server refused, until the user has dealt with them (kept across reloads). */
export const QUARANTINE = 'zendo.quarantine'
const quarantine = storedList<Quarantined>('quarantine', (q) => typeof q.id === 'string' && (q.collection === 'settings' || isCollection(q.collection)))
const setAside = (incoming: Omit<Quarantined, 'at'>[]) => quarantine.add(incoming.map((q) => ({ ...q, at: new Date().toISOString() })), (q) => `${q.collection}:${q.id}`)
export const dismissQuarantine = (q: Quarantined): void => void quarantine.remove(q)

/** Undo a merge decision through the store, so it syncs like any edit: restore the replaced values, or delete the kept record. */
export function restoreReplaced(r: Replaced): void {
  const s = useStore.getState()
  if (r.kind !== 'field') {
    if (r.collection === 'inbox') s.removeInboxItem(r.id)
    else if (r.collection === 'projects') s.deleteProject(r.id)
    else if (r.collection === 'tasks') s.deleteTask(r.id)
    else if (r.collection === 'events') s.deleteEvent(r.id)
    else if (r.collection === 'blocks') s.removeBlock(r.id)
    else useStore.setState({ reviews: s.reviews.filter((x) => x.id !== r.id) })
  } else {
    const records = s[r.collection] as Identified[]
    const target = records.find((x) => x.id === r.id) as (Identified & Record<string, unknown>) | undefined
    if (target) {
      const next: Identified & Record<string, unknown> = { ...target }
      for (const f of r.fields ?? []) {
        const v = r.replaced?.[f]
        if (v === undefined) delete next[f]
        else next[f] = v
      }
      if ('updatedAt' in target) next.updatedAt = new Date().toISOString()
      let list = records.map((x) => (x.id === r.id ? next : x))
      if (r.collection === 'tasks' && next.status === 'next') {
        const task = next as unknown as Task
        list = withSingleNext(list as Task[], task.id, task.projectId)
      }
      useStore.setState({ [r.collection]: list } as Partial<Collections>)
    }
  }
  dismissReplaced(r)
}

export function startSync(): () => void {
  const sync = useSync.getState().set
  const tab = new TabQueue()
  let applying = false // true while server state is written into the store (no echo back)
  let flushRun: Promise<void> | null = null // the send in progress
  let ready = false // the first-contact decision is made; until then nothing is sent
  let timer: number | undefined
  let retries = 0
  let lastChangedAt: string | null = null // the server stamp of the state this browser holds
  let dbId = storage.get(DB_ID) // the database that state belongs to
  let pullWanted = false // somebody else wrote since: pull once the own changes are out
  let refreshRun: Promise<void> | null = null // the pull in progress
  let pullAgain = false // asked for while a pull ran: its state may predate the reason
  let writes = 0 // confirmed sends; a pull that overlaps one is discarded
  let stopped = false
  let queue = newQueue()
  let sent: Packet[] = [] // taken from the queue and sent, oldest first; not answered yet

  /** Everything unconfirmed: on its way and queued. */
  const unconfirmed = () => combined(sent, queue)
  const queued = () => countQueue(unconfirmed())

  /** Mirror of everything unconfirmed in browser storage, so a reload cannot lose it. */
  const persistPending = (): boolean => {
    const stored = tab.store(queued() ? { ...(queueToChanges(queue) ?? { upserts: {}, deletes: {} }), ...(sent.length ? { sent } : {}) } : null)
    if (useSync.getState().unstored === stored) sync({ unstored: !stored })
    return stored
  }

  const enqueue = (ch: Changes) => {
    addToQueue(queue, ch)
    persistPending()
    sync({ pending: queued() })
  }

  const clearQueue = () => {
    queue = newQueue()
    sent = []
    persistPending()
  }

  const drop = (packet: Packet) => {
    sent = sent.filter((p) => p !== packet)
  }
  /** The server has not carried it out: back into the queue, beneath anything changed meanwhile. */
  const putBack = (packet: Packet) => {
    drop(packet)
    addBeneath(queue, packet.changes)
    persistPending()
  }

  /**
   * Replaces everything on the server. What is unconfirmed here is part of the snapshot or replaced by it, and gone
   * once the server has confirmed; edits made meanwhile stay queued. Without an answer it asks whether the request arrived.
   */
  const putState = async (snapshot: unknown): Promise<Written> => {
    const id = crypto.randomUUID()
    const before = { sent, queue }
    // Still unconfirmed, and stored as such, while the request is on its way.
    const covered: Packet[] = [...sent, ...[queueToChanges(queue)].filter((ch) => ch !== null).map((changes) => ({ id: crypto.randomUUID(), changes }))]
    sent = covered
    queue = newQueue()
    let r: Written
    try {
      r = await api<Written>('/api/state', { method: 'PUT', body: JSON.stringify(snapshot), headers: { 'x-zendo-request': id }, timeoutMs: 60000 }).catch(async (err) => {
        if (isRefusal(err)) throw err
        const { answer } = await api<{ answer: Written | null }>(`/api/requests/${id}`, { timeoutMs: 5000 }).catch(() => ({ answer: null }))
        if (answer) return { ...answer, repeated: true as const }
        throw err
      })
    } catch (err) {
      const newer = queueToChanges(queue)
      sent = [...before.sent, ...sent.filter((p) => !covered.includes(p))]
      queue = before.queue
      if (newer) addToQueue(queue, newer)
      persistPending()
      throw err
    }
    sent = sent.filter((p) => !covered.includes(p))
    writes += 1
    persistPending()
    return r
  }

  /** Writes a state into the store, with the unconfirmed changes on top. */
  const show = (s: Collections & { settings: Partial<Settings> | null }) => {
    const mine = unconfirmed()
    const top = <T extends Identified>(c: Collection, records: T[]) => overlay(records, mine.upserts.get(c), mine.deletes.get(c))
    applying = true
    try {
      // A setting that is missing there was removed. Only the language stays as found in this browser until the server has one.
      const local = useStore.getState().settings
      const settings = { ...DEFAULT_SETTINGS, locale: local.locale, ...(s.settings ?? local), ...mine.settings, ...mine.settingsPatch } as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(settings)) if (v === null) delete settings[k]
      useStore.setState({
        inbox: top('inbox', s.inbox),
        projects: top('projects', s.projects),
        tasks: top('tasks', s.tasks),
        events: top('events', s.events),
        blocks: top('blocks', s.blocks),
        reviews: top('reviews', s.reviews),
        settings: settings as unknown as Settings,
        seeded: true,
      })
    } finally {
      applying = false
    }
  }

  const applyServerState = (s: ServerState) => {
    show(s)
    lastChangedAt = s.changedAt
  }

  /** Takes over the changes of a window that is gone; they show up here at once. Returns whether they are stored now. */
  const takeOver = (ch: Pending): boolean => {
    sent = [...sent, ...(ch.sent ?? []).filter((p) => !sent.some((x) => x.id === p.id))]
    const lost = addBeneath(queue, ch)
    if (lost.length) noteReplaced(lost)
    if (!queued()) return true
    show(useStore.getState())
    const stored = persistPending()
    sync({ pending: queued() })
    if (ready) schedule()
    return stored
  }

  const statusOf = (err: unknown): SyncStatus =>
    err instanceof SignInRequired
      ? 'signin'
      : err instanceof OutdatedApp
        ? 'outdated'
        : err instanceof ServiceUnavailable || err instanceof NotConfigured
          ? // A browser that has synced before (e.g. opened offline from the saved app) only waits for the server.
            storage.get(FLAG_SYNCED)
            ? 'offline'
            : 'local'
          : 'error'
  const report = (err: unknown) => sync({ status: statusOf(err), message: err instanceof Error ? err.message : String(err), pending: queued() })
  const reportOnline = () => sync({ status: 'online', lastSync: new Date().toISOString(), pending: queued(), message: undefined })

  const later = (fn: () => Promise<void>, ms: number) => {
    window.clearTimeout(timer)
    if (!stopped) timer = window.setTimeout(() => void fn(), ms)
  }
  const schedule = () => later(flush, DEBOUNCE_MS)
  const scheduleRetry = () => {
    later(flush, RETRY_MS[Math.min(retries, RETRY_MS.length - 1)])
    retries += 1
  }

  /** What the server says about a write: is the state held here still the server's, what was decided against one side? */
  const acknowledge = (r: Written, upToDate: boolean) => {
    if (upToDate && !r.adjusted && !r.repeated) lastChangedAt = r.changedAt
    else pullWanted = true
    if (r.replaced?.length) noteReplaced(r.replaced)
  }

  /** Replaces the server's data with this browser's. Edits made while it uploads stay queued for afterwards. */
  const pushSnapshot = async () => {
    const { snapshot, unusable } = readSnapshot(useStore.getState().exportData())
    // A cache can hold a record twice or an unusable one: neither may keep all others from being saved.
    const once = Object.fromEntries(COLLECTIONS.map((c) => [c, [...new Map(snapshot![c].map((r) => [r.id, r])).values()]]))
    const r = await putState({ ...snapshot, ...once })
    if (unusable.length) setAside(unusable)
    acknowledge(r, !unusable.length)
    return r
  }

  /** One send at a time; a call while one runs joins it (anything queued meanwhile follows afterwards). */
  const exclusive = (run: () => Promise<void>): Promise<void> => {
    flushRun = run().finally(() => {
      flushRun = null
      if (stopped || !ready) return
      if (queued() && retries === 0) schedule()
      else if (pullWanted && !refreshRun && !queued()) void refresh()
    })
    return flushRun
  }
  const flush = (): Promise<void> => {
    if (stopped || !ready) return Promise.resolve()
    return flushRun ?? exclusive(sendAll)
  }

  /** Moves what the server cannot store from a sent change to the list the user sees. False: that list could not be stored. */
  const refuse = (ch: Changes, rejected: NonNullable<Written['rejected']>): boolean => {
    const settings = { ...ch.settings, ...ch.settingsPatch } as Record<string, unknown>
    for (const { collection: c, id } of rejected) {
      // An edit made since started from a version the server does not have.
      const later = c === 'settings' ? undefined : queue.bases.get(c)?.get(id)
      if (later && c !== 'settings') later.record = ch.bases?.[c]?.[id]?.record ?? null
    }
    return setAside(
      rejected.map((x) => {
        const record = x.collection === 'settings' ? { [x.id]: settings[x.id] } : ch.upserts[x.collection]?.find((u) => u.id === x.id)
        const known = record ?? (x.collection === 'settings' ? undefined : ch.bases?.[x.collection]?.[x.id]?.record)
        return { ...x, label: x.collection === 'settings' ? x.id : recordLabel((known ?? { id: x.id }) as never), record }
      }),
    )
  }

  /** One change that is too large by itself would keep all others from being sent: it is set aside like one the server refuses. */
  const refuseTooLarge = ({ changes: ch }: Packet): boolean => {
    for (const c of COLLECTIONS) {
      const id = ch.upserts[c]?.[0]?.id ?? ch.deletes[c]?.[0]
      if (id === undefined) continue
      if (refuse(ch, [{ collection: c, id, fields: ['too_large'] }])) return true
      quarantine.remove(quarantine.load()[0]) // it would be gone after a reload: then rather keep trying
      return false
    }
    return false // all settings at once: nothing to show
  }

  const sendPacket = async (packet: Packet): Promise<void> => {
    const ch = packet.changes
    const r = await api<Written>('/api/changes', { method: 'POST', body: JSON.stringify(ch), headers: { 'x-zendo-request': packet.id } })
    const rejected = r.rejected ?? []
    if (rejected.length) refuse(ch, rejected)
    drop(packet)
    writes += 1
    persistPending()
    // Only this send since the state we hold, stored as sent: still up to date. Otherwise pull what the others wrote.
    acknowledge(r, r.previousChangedAt === lastChangedAt && !rejected.length)
  }

  /** The next request: one that got no answer yet comes first, unchanged. */
  const nextPacket = (limit: number): { packet: Packet; first: boolean } | null => {
    if (sent.length) return { packet: sent[0], first: false }
    const changes = takeFrom(queue, limit)
    if (!changes) return null
    const packet = { id: crypto.randomUUID(), changes }
    sent = [packet]
    persistPending() // with its id: also after a crash it is sent again as the same request
    return { packet, first: true }
  }

  const sendAll = async (): Promise<void> => {
    try {
      let limit = Infinity
      for (let next = nextPacket(limit); next; next = nextPacket(limit)) {
        const { packet, first } = next
        try {
          await sendPacket(packet)
        } catch (err) {
          const size = countQueue(combined([packet], newQueue()))
          // Too large is refused before it is read, every time. After an earlier send without an answer, other refusals say nothing about that one.
          const notDone = err instanceof TooLarge || (first && isRefusal(err))
          if (err instanceof TooLarge && size === 1 && refuseTooLarge(packet)) {
            drop(packet)
            persistPending()
            lastChangedAt = null // the record is shown again as the server has it
            pullWanted = true
            continue
          }
          if (notDone) putBack(packet)
          if (!(err instanceof TooLarge) || size < 2) throw err
          limit = Math.ceil(size / 2) // in smaller parts, until everything is through
          continue
        }
        if (first && limit === Infinity) break // edited meanwhile: collected and sent together (exclusive)
      }
      retries = 0
      reportOnline()
    } catch (err) {
      report(err)
      if (!(err instanceof OutdatedApp)) scheduleRetry()
    }
  }

  /** Does this browser hold data the user created (not an untouched sample, not a fresh seed)? */
  const localHasOwnData = (): boolean => {
    const s = useStore.getState()
    const records = s.projects.length + s.tasks.length + s.inbox.length + s.events.length + s.blocks.length
    if (!records) return false
    if (storage.get(FLAG_FRESH)) return false
    return !looksLikeSample(s.projects)
  }
  const agreed = (id: string | undefined) => {
    storage.set(FLAG_SYNCED, '1')
    storage.remove(FLAG_FRESH)
    storage.remove(FULL_PUSH)
    if (id) storage.set(DB_ID, (dbId = id))
  }
  /** False: no copy was kept, because it would take the room the data itself needs (the server's, once chosen, and new changes). */
  const keepCopy = (server?: ServerState): boolean => {
    storage.remove(PRE_SYNC_BACKUP)
    const mine = JSON.stringify(useStore.getState().exportData())
    const more = server ? Math.max(0, JSON.stringify(server).length - mine.length) : 0
    if (storage.set(PRE_SYNC_BACKUP, mine) && storage.hasRoom(more + ROOM_TO_WORK)) return true
    storage.remove(PRE_SYNC_BACKUP)
    return false
  }

  /** Why the server's data may not simply replace what this browser holds; null: it may. */
  const reasonToAsk = (server: ServerState): Conflict['reason'] | null => {
    if (!localHasOwnData() || sameContent(lists(useStore.getState()), lists(server))) return null
    if (!storage.get(FLAG_SYNCED)) return 'first'
    if (storage.get(FULL_PUSH)) return 'import'
    if (!server.dbId || server.dbId === dbId) return null
    // Records created here and not sent yet say nothing about the database, and are sent in any case.
    const mine = unconfirmed()
    const isNew = (c: Collection, id: string) => mine.upserts.get(c)?.has(id) && !mine.bases.get(c)?.get(id)?.record
    const held = Object.fromEntries(COLLECTIONS.map((c) => [c, lists(useStore.getState())[c].filter((r) => !isNew(c, r.id))])) as Lists
    if (COLLECTIONS.every((c) => !held[c].length)) return null
    // Synced before databases had an id: the same one when any record is known on both sides.
    if (!dbId && sharesHistory(held, lists(server))) return null
    return 'database'
  }

  const ask = (reason: Conflict['reason'], server: ServerState) => {
    const local = useStore.getState()
    const copied = keepCopy(server)
    ready = false
    resolver = async (choice) => {
      try {
        let id: string | undefined
        if (choice === 'browser') id = (await pushSnapshot()).dbId
        else {
          const fresh = await api<ServerState>('/api/state')
          clearQueue() // the user chose the server's data; this browser's unsent changes are dropped (they are in the copy)
          applyServerState(fresh)
          id = fresh.dbId
        }
        resolver = null
        ready = true
        agreed(id)
        retries = 0
        reportOnline()
        sync({ conflict: undefined })
        if (queued()) schedule()
        else if (pullWanted) void refresh()
      } catch (err) {
        if (err instanceof SignInRequired || err instanceof OutdatedApp) report(err) // only a reload helps; it asks again
        throw err
      }
    }
    sync({
      status: 'conflict',
      conflict: {
        reason,
        browser: side(local, lastChangeOf(lists(local))),
        server: side(server, server.changedAt),
        ...compareSides(lists(local), lists(server), !!local.settings.hidePrivate),
        copied,
      },
    })
  }

  /**
   * First contact. The server wins when it has data – except when this browser holds data that did not come
   * from it (reasonToAsk): then a copy is kept and the user decides (conflict dialog). An empty server
   * receives what this browser has.
   */
  const handshake = async (): Promise<void> => {
    try {
      await tab.adopt(takeOver)
      let server = await api<ServerState>('/api/state', { timeoutMs: 5000 })
      if (stopped) return
      if (server.initialized) {
        const reason = reasonToAsk(server)
        if (reason) return ask(reason, server)
        ready = true
        // Unsent changes (e.g. from before a reload) go out first; then the server state, which now includes them.
        let refused = false
        if (queued()) {
          await flush()
          const { status } = useSync.getState()
          // It answers but cannot store: show what it has, with the own changes on top; they are tried again.
          refused = status === 'error'
          if (status !== 'online' && !refused) {
            ready = false
            if (status !== 'outdated') later(handshake, HANDSHAKE_RETRY_MS)
            return
          }
          server = await api<ServerState>('/api/state', { timeoutMs: 5000 })
        }
        applyServerState(server)
        agreed(server.dbId)
        pullWanted = false
        if (refused) return
      } else {
        if (!storage.get(FLAG_SYNCED) && localHasOwnData() && !storage.get(PRE_SYNC_BACKUP)) keepCopy()
        const r = await pushSnapshot()
        ready = true
        agreed(r.dbId)
      }
      retries = 0
      reportOnline()
      if (queued()) schedule() // edits made during the handshake
      else if (pullWanted) void refresh()
    } catch (err) {
      ready = false
      report(err)
      if (!(err instanceof OutdatedApp)) later(handshake, HANDSHAKE_RETRY_MS)
    }
  }

  /** Pull the server state if it changed: own changes go out first, so the pulled state includes them. */
  const refresh = (): Promise<void> => {
    if (refreshRun) {
      pullAgain = true
      return refreshRun
    }
    refreshRun = pull().finally(() => (refreshRun = null))
    return refreshRun
  }

  const pull = async (): Promise<void> => {
    pullAgain = false
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { status } = useSync.getState()
        if (stopped || !ready || (status !== 'online' && status !== 'error')) return
        if (flushRun || queued()) {
          pullWanted = true
          await flush()
          // While the server cannot store, what the others wrote is still worth having.
          if (useSync.getState().status !== 'error') continue
        }
        const before = writes
        const server = await api<ServerState>('/api/state', { timeoutMs: 5000 })
        // A send confirmed meanwhile is not in this state, and an import must not be replaced by it: ask again.
        if (writes !== before || flushRun) {
          pullWanted = true
          continue
        }
        if (server.dbId && dbId && server.dbId !== dbId) {
          ready = false
          void handshake()
          return
        }
        pullWanted = false
        if (server.initialized && server.changedAt !== lastChangedAt) applyServerState(server)
        if (!pullAgain) return
        pullAgain = false
      }
    } catch (err) {
      // What needs a reload is shown right away (before the next edit); other problems surface with the next change.
      if (err instanceof SignInRequired || err instanceof OutdatedApp) {
        report(err)
        if (err instanceof SignInRequired) later(handshake, HANDSHAKE_RETRY_MS)
      }
    }
  }

  importer = async (snap) => {
    const settings = { ...DEFAULT_SETTINGS, ...snap.settings }
    const { status } = useSync.getState()
    if (!ready) {
      // Without a server so far: the browser is all there is. The first contact sends it, or asks.
      if (status !== 'local') throw status === 'signin' ? new SignInRequired() : status === 'outdated' ? new OutdatedApp() : new ServiceUnavailable()
      clearQueue()
      show({ ...(snap as unknown as Collections), settings })
      storage.remove(FLAG_FRESH)
      sync({ pending: 0 })
      return
    }
    while (flushRun) await flushRun
    await exclusive(async () => {
      try {
        const r = await putState({ ...snap, settings })
        show({ ...(snap as unknown as Collections), settings })
        acknowledge(r, true)
        retries = 0
        reportOnline()
      } catch (err) {
        if (isRefusal(err)) throw err
        pullWanted = true // it may have arrived: show what the server has
        throw new RequestTimeout()
      }
    })
  }

  // Store subscription: diff every change into the queue.
  const unsubscribe = useStore.subscribe((next, prev) => {
    if (applying) return
    const ch: Changes = diffCollections(prev, next) ?? { upserts: {}, deletes: {} }
    ch.settingsPatch = prev.settings === next.settings ? undefined : changedSettings(prev.settings, next.settings)
    if (!Object.keys(ch.upserts).length && !Object.keys(ch.deletes).length && !ch.settingsPatch) return
    const now = new Date().toISOString()
    ch.bases = basesFor(prev, ch, now)
    if (ch.settingsPatch) ch.settingsEditedAt = Object.fromEntries(Object.keys(ch.settingsPatch).map((k) => [k, now]))
    enqueue(ch)
    if (useSync.getState().status === 'online') schedule()
  })

  replacedList.show()
  quarantine.show()
  refresher = refresh
  const onFocus = () => void (ready ? tab.adopt(takeOver).then(refresh) : undefined)
  window.addEventListener('focus', onFocus)
  void handshake()

  return () => {
    stopped = true
    refresher = null
    importer = null
    unsubscribe()
    tab.close()
    window.removeEventListener('focus', onFocus)
    window.clearTimeout(timer)
  }
}
