import type { Settings } from '@/domain/types'
import { COLLECTIONS, type Collection } from '@/domain/schema'
import { STORE_VERSION, migratePersisted } from '@/domain/migrations'
import { mergeRecord, recordLabel, sameValue } from '@/domain/merge'
import { joinReviews } from '@/domain/snapshot'
import type { Replaced } from '@/store/useSync'

/** The changes the server has not confirmed yet: how they are collected, combined and kept in browser storage. */

export interface Identified {
  id: string
}
/** The record as this browser knew it before its first unconfirmed edit (null = created here), and the time of the last edit. */
export interface Base {
  record: Identified | null
  editedAt: string
}
export interface Changes {
  upserts: Partial<Record<Collection, Identified[]>>
  deletes: Partial<Record<Collection, string[]>>
  /** the settings that were changed; null: removed */
  settingsPatch?: Record<string, unknown>
  /** when each of them was changed: the later change of a setting wins, not the one that arrives later */
  settingsEditedAt?: Record<string, string>
  /** all settings, in a queue left by an earlier version */
  settings?: Settings
  bases?: Partial<Record<Collection, Record<string, Base>>>
}

/**
 * Changes on their way under a request id. Until the server has answered, nobody knows whether it has carried them
 * out: they are sent again as they are, with the same id, and later edits wait behind them (see Repo.once).
 */
export interface Packet {
  id: string
  changes: Changes
}
/** Everything a window has unconfirmed: the packets in the order they were sent, then the changes not sent yet. */
export interface Pending extends Changes {
  sent?: Packet[]
}

/** Pending changes merged per record: the latest upsert or delete of an id wins; its first base stays. */
export interface Queue {
  upserts: Map<Collection, Map<string, Identified>>
  deletes: Map<Collection, Set<string>>
  bases: Map<Collection, Map<string, Base>>
  settings?: Settings
  settingsPatch?: Record<string, unknown>
  settingsEditedAt?: Record<string, string>
}

export const newQueue = (): Queue => ({ upserts: new Map(), deletes: new Map(), bases: new Map() })
export const countQueue = (q: Queue): number =>
  [...q.upserts.values()].reduce((n, m) => n + m.size, 0) + [...q.deletes.values()].reduce((n, s) => n + s.size, 0) + (q.settings || q.settingsPatch ? 1 : 0)

function put(q: Queue, c: Collection, id: string, value: Identified | null, base?: Base): void {
  if (!q.upserts.has(c)) q.upserts.set(c, new Map())
  if (!q.deletes.has(c)) q.deletes.set(c, new Set())
  if (!q.bases.has(c)) q.bases.set(c, new Map())
  if (value) {
    q.upserts.get(c)!.set(id, value)
    q.deletes.get(c)!.delete(id)
  } else {
    q.deletes.get(c)!.add(id)
    q.upserts.get(c)!.delete(id)
  }
  if (base) q.bases.get(c)!.set(id, base)
}

const later = (a: string, b: string) => (a > b ? a : b)

/** The records a change is about, each with its new value (null: deleted) and its base. */
function* entries(ch: Changes): Generator<{ c: Collection; id: string; value: Identified | null; base?: Base }> {
  for (const c of COLLECTIONS) {
    for (const r of ch.upserts[c] ?? []) yield { c, id: r.id, value: r, base: ch.bases?.[c]?.[r.id] }
    for (const id of ch.deletes[c] ?? []) yield { c, id, value: null, base: ch.bases?.[c]?.[id] }
  }
}

/** Adds the newest edits of this window. */
export function addToQueue(q: Queue, ch: Changes): void {
  for (const { c, id, value, base } of entries(ch)) {
    const known = q.bases.get(c)?.get(id)
    put(q, c, id, value, base && known ? { record: known.record, editedAt: later(base.editedAt, known.editedAt) } : base)
  }
  if (ch.settings) {
    q.settings = ch.settings
    q.settingsPatch = q.settingsEditedAt = undefined
  }
  if (ch.settingsPatch) {
    if (q.settings) q.settings = { ...q.settings, ...ch.settingsPatch } as Settings
    else {
      q.settingsPatch = { ...q.settingsPatch, ...ch.settingsPatch }
      if (q.settingsEditedAt || ch.settingsEditedAt) q.settingsEditedAt = { ...q.settingsEditedAt, ...ch.settingsEditedAt }
    }
  }
}

/** Packets and queue as one: per record the newest value, and the base of the first change to it. */
export function combined(sent: Packet[], q: Queue): Queue {
  const all = newQueue()
  for (const p of sent) addToQueue(all, p.changes)
  const newest = queueToChanges(q)
  if (newest) addToQueue(all, newest)
  return all
}

/**
 * Adds changes from before those in the queue (a send that failed) or from beside them (another window's queue).
 * A record that is in both: when one edit started from the other, the later stands for both; when they were made
 * side by side, they are merged as the server would (src/domain/merge.ts). Returns the values that lost.
 */
export function addBeneath(q: Queue, other: Changes): Replaced[] {
  const lost: Replaced[] = []
  for (const { c, id, value: theirs, base: theirBase } of entries(other)) {
    const mine = q.upserts.get(c)?.get(id) ?? (q.deletes.get(c)?.has(id) ? null : undefined)
    if (mine === undefined) {
      put(q, c, id, theirs, theirBase)
      continue
    }
    const myBase = q.bases.get(c)?.get(id)
    if (!myBase || !theirBase) continue // nothing to tell them apart by: the queue's own is the newer one
    const editedAt = later(myBase.editedAt, theirBase.editedAt)
    if (sameValue(myBase.record, theirs)) put(q, c, id, mine, { record: theirBase.record, editedAt })
    else if (sameValue(theirBase.record, mine)) put(q, c, id, theirs, { record: myBase.record, editedAt })
    else if (!mine || !theirs) {
      // deleted in one window, changed in the other: it stays
      if (theirs) put(q, c, id, theirs, theirBase)
    } else if (!myBase.record || !theirBase.record) {
      const latest = myBase.editedAt >= theirBase.editedAt ? mine : theirs
      put(q, c, id, c === 'reviews' ? joinReviews([theirs, mine] as never) : latest, { record: null, editedAt })
    } else {
      const mineLater = myBase.editedAt >= theirBase.editedAt
      // The other edit as if made on the version mine started from: that one may hold changes already sent from here.
      const rebased = sameValue(myBase.record, theirBase.record) ? { record: theirs, conflicts: [] } : mergeRecord(c, theirBase.record as never, theirs as never, myBase.record as never, !mineLater)
      const { record, conflicts } = mergeRecord(c, myBase.record as never, mine as never, rebased.record as never, mineLater)
      put(q, c, id, record, { record: myBase.record, editedAt })
      for (const { fields, kept, replaced, from } of [...rebased.conflicts.map((x) => ({ ...x, from: x.from === 'browser' ? ('server' as const) : ('browser' as const) })), ...conflicts]) {
        lost.push({ collection: c, id, label: recordLabel(record), kind: 'field', from: 'browser', fields, kept, replaced, replacedAt: from === 'browser' ? myBase.editedAt : theirBase.editedAt })
      }
    }
  }
  const settings = other.settings || q.settings ? ({ ...other.settings, ...other.settingsPatch, ...q.settings, ...q.settingsPatch } as Settings) : undefined
  if (settings) {
    q.settings = settings
    q.settingsPatch = q.settingsEditedAt = undefined
  } else if (other.settingsPatch) {
    const mine = { patch: q.settingsPatch ?? {}, at: q.settingsEditedAt ?? {} }
    const at = other.settingsEditedAt ?? {}
    // the queue's own, unless the other window changed that setting later
    const theirs = Object.keys(other.settingsPatch).filter((k) => !(k in mine.patch) || (at[k] ?? '') > (mine.at[k] ?? '9'))
    const only = <T>(from: Record<string, T>) => Object.fromEntries(theirs.filter((k) => k in from).map((k) => [k, from[k]]))
    q.settingsPatch = { ...mine.patch, ...only(other.settingsPatch) }
    q.settingsEditedAt = { ...mine.at, ...only(at) }
  }
  return lost
}

export function queueToChanges(q: Queue): Changes | null {
  if (!countQueue(q)) return null
  const out: Changes = { upserts: {}, deletes: {} }
  for (const [c, m] of q.upserts) if (m.size) out.upserts[c] = [...m.values()]
  for (const [c, s] of q.deletes) if (s.size) out.deletes[c] = [...s]
  for (const [c, m] of q.bases) {
    const queued = (id: string) => q.upserts.get(c)?.has(id) || q.deletes.get(c)?.has(id)
    const used = [...m].filter(([id]) => queued(id))
    if (used.length) (out.bases ??= {})[c] = Object.fromEntries(used)
  }
  if (q.settings) out.settings = q.settings
  if (q.settingsPatch) out.settingsPatch = q.settingsPatch
  if (q.settingsEditedAt) out.settingsEditedAt = q.settingsEditedAt
  return out
}

/**
 * Takes up to `limit` changes out of the queue. In an order that keeps links whole when it takes several requests:
 * a project is there before its tasks, and gone only after them.
 */
export function takeFrom(q: Queue, limit = Infinity): Changes | null {
  const part = newQueue()
  const move = (c: Collection, id: string, value: Identified | null) => {
    if (countQueue(part) >= limit) return
    put(part, c, id, value, q.bases.get(c)?.get(id))
    q.upserts.get(c)?.delete(id)
    q.deletes.get(c)?.delete(id)
    q.bases.get(c)?.delete(id)
  }
  if (q.settings || q.settingsPatch) {
    part.settings = q.settings
    part.settingsPatch = q.settingsPatch
    part.settingsEditedAt = q.settingsEditedAt
    q.settings = q.settingsPatch = q.settingsEditedAt = undefined
  }
  for (const c of COLLECTIONS) for (const [id, r] of [...(q.upserts.get(c) ?? [])]) move(c, id, r)
  for (const c of [...COLLECTIONS].reverse()) for (const id of [...(q.deletes.get(c) ?? [])]) move(c, id, null)
  return queueToChanges(part)
}

/** How a queue is stored: with the version of its record shapes, so a later version of the app can migrate it. */
export const serializePending = (ch: Pending): string => JSON.stringify({ version: STORE_VERSION, ...ch })

const isRecord = (x: unknown): x is Identified => !!x && typeof x === 'object' && typeof (x as Identified).id === 'string' && (x as Identified).id !== ''
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** Stored pending changes, keeping only well-formed entries (records with a string id, string ids to delete), in the current shape. */
export function readPending(raw: string | null): Pending {
  let saved: (Partial<Pending> & { version?: number }) | null = null
  try {
    saved = raw ? (JSON.parse(raw) as Partial<Pending>) : null
  } catch {
    /* nothing usable */
  }
  if (!isObject(saved)) return { upserts: {}, deletes: {} }
  // Queues without a version are from version 4, the last one that did not write it.
  const version = typeof saved.version === 'number' ? saved.version : 4
  const read = (from: unknown) => {
    const ch = readChanges(isObject(from) ? from : {})
    return version < STORE_VERSION ? migrateChanges(ch, version) : ch
  }
  const out: Pending = read(saved)
  const sent = (Array.isArray(saved.sent) ? saved.sent : []).filter((p) => isObject(p) && typeof p.id === 'string' && isObject(p.changes)).map((p) => ({ id: p.id, changes: read(p.changes) }))
  if (sent.length) out.sent = sent
  return out
}

function readChanges(saved: Partial<Changes>): Changes {
  const out: Changes = { upserts: {}, deletes: {} }
  for (const c of COLLECTIONS) {
    const ups = saved.upserts?.[c]
    if (Array.isArray(ups)) {
      const ok = ups.filter(isRecord)
      if (ok.length) out.upserts[c] = ok
    }
    const dels = saved.deletes?.[c]
    if (Array.isArray(dels)) {
      const ok = dels.filter((id): id is string => typeof id === 'string')
      if (ok.length) out.deletes[c] = ok
    }
  }
  if (isObject(saved.settings)) out.settings = saved.settings
  if (isObject(saved.settingsPatch)) out.settingsPatch = saved.settingsPatch
  if (out.settingsPatch && isObject(saved.settingsEditedAt)) out.settingsEditedAt = Object.fromEntries(Object.entries(saved.settingsEditedAt).filter(([, at]) => !Number.isNaN(Date.parse(at))))
  // Bases are an optimisation for the merge: a malformed one is dropped and that record simply overwrites.
  for (const c of COLLECTIONS) {
    const byId = saved.bases?.[c]
    if (!byId || typeof byId !== 'object') continue
    const ok = Object.entries(byId).filter(([, b]) => !!b && typeof b === 'object' && !Number.isNaN(Date.parse(b.editedAt)) && (b.record === null || isRecord(b.record)))
    if (ok.length) (out.bases ??= {})[c] = Object.fromEntries(ok)
  }
  return out
}

function migrateChanges(ch: Changes, version: number): Changes {
  const lists = (from: Changes['upserts']) => {
    const migrated = migratePersisted({ ...from } as Record<string, unknown[]>, version)
    return Object.fromEntries(COLLECTIONS.filter((c) => from[c]).map((c) => [c, migrated[c]])) as Changes['upserts']
  }
  /** only what was in there: the defaults a migration adds are not the user's changes */
  const settings = (from: Record<string, unknown>) => {
    const migrated = (migratePersisted({ settings: { ...from } as Partial<Settings> }, version).settings ?? {}) as Record<string, unknown>
    return Object.fromEntries(Object.keys(from).filter((k) => k in migrated).map((k) => [k, migrated[k]]))
  }
  const out: Changes = { upserts: lists(ch.upserts), deletes: ch.deletes }
  if (ch.settings) out.settings = settings(ch.settings as unknown as Record<string, unknown>) as unknown as Settings
  if (ch.settingsPatch) out.settingsPatch = settings(ch.settingsPatch)
  if (ch.settingsEditedAt) out.settingsEditedAt = ch.settingsEditedAt
  for (const c of COLLECTIONS) {
    const bases = ch.bases?.[c]
    if (!bases) continue
    const records = Object.values(bases).flatMap((b) => (b.record ? [b.record] : []))
    const migrated = new Map((lists({ [c]: records })[c] ?? []).map((r) => [r.id, r]))
    ;(out.bases ??= {})[c] = Object.fromEntries(Object.entries(bases).map(([id, b]) => [id, { ...b, record: b.record && (migrated.get(b.record.id) ?? null) }]))
  }
  return out
}
