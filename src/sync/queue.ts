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
  /** all settings, in a queue left by an earlier version */
  settings?: Settings
  bases?: Partial<Record<Collection, Record<string, Base>>>
}

/** Pending changes merged per record: the latest upsert or delete of an id wins; its first base stays. */
export interface Queue {
  upserts: Map<Collection, Map<string, Identified>>
  deletes: Map<Collection, Set<string>>
  bases: Map<Collection, Map<string, Base>>
  settings?: Settings
  settingsPatch?: Record<string, unknown>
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
    q.settingsPatch = undefined
  }
  if (ch.settingsPatch) {
    if (q.settings) q.settings = { ...q.settings, ...ch.settingsPatch } as Settings
    else q.settingsPatch = { ...q.settingsPatch, ...ch.settingsPatch }
  }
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
      const { record, conflicts } = mergeRecord(c, myBase.record as never, mine as never, theirs as never, myBase.editedAt >= theirBase.editedAt)
      put(q, c, id, record, { record: myBase.record, editedAt })
      for (const { fields, kept, replaced, from } of conflicts) {
        lost.push({ collection: c, id, label: recordLabel(record), kind: 'field', from: 'browser', fields, kept, replaced, replacedAt: from === 'browser' ? myBase.editedAt : theirBase.editedAt })
      }
    }
  }
  const settings = other.settings || q.settings ? ({ ...other.settings, ...other.settingsPatch, ...q.settings, ...q.settingsPatch } as Settings) : undefined
  if (settings) {
    q.settings = settings
    q.settingsPatch = undefined
  } else if (other.settingsPatch) q.settingsPatch = { ...other.settingsPatch, ...q.settingsPatch }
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
    q.settings = q.settingsPatch = undefined
  }
  for (const c of COLLECTIONS) for (const [id, r] of [...(q.upserts.get(c) ?? [])]) move(c, id, r)
  for (const c of [...COLLECTIONS].reverse()) for (const id of [...(q.deletes.get(c) ?? [])]) move(c, id, null)
  return queueToChanges(part)
}

/** How a queue is stored: with the version of its record shapes, so a later version of the app can migrate it. */
export const serializePending = (ch: Changes): string => JSON.stringify({ version: STORE_VERSION, ...ch })

const isRecord = (x: unknown): x is Identified => !!x && typeof x === 'object' && typeof (x as Identified).id === 'string' && (x as Identified).id !== ''
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** Stored pending changes, keeping only well-formed entries (records with a string id, string ids to delete), in the current shape. */
export function readPending(raw: string | null): Changes {
  const out: Changes = { upserts: {}, deletes: {} }
  let saved: (Partial<Changes> & { version?: number }) | null = null
  try {
    saved = raw ? (JSON.parse(raw) as Partial<Changes>) : null
  } catch {
    return out
  }
  if (!saved || typeof saved !== 'object') return out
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
  // Bases are an optimisation for the merge: a malformed one is dropped and that record simply overwrites.
  for (const c of COLLECTIONS) {
    const byId = saved.bases?.[c]
    if (!byId || typeof byId !== 'object') continue
    const ok = Object.entries(byId).filter(([, b]) => !!b && typeof b === 'object' && !Number.isNaN(Date.parse(b.editedAt)) && (b.record === null || isRecord(b.record)))
    if (ok.length) (out.bases ??= {})[c] = Object.fromEntries(ok)
  }
  // Queues without a version are from version 4, the last one that did not write it.
  const version = typeof saved.version === 'number' ? saved.version : 4
  return version < STORE_VERSION ? migrateChanges(out, version) : out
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
  for (const c of COLLECTIONS) {
    const bases = ch.bases?.[c]
    if (!bases) continue
    const records = Object.values(bases).flatMap((b) => (b.record ? [b.record] : []))
    const migrated = new Map((lists({ [c]: records })[c] ?? []).map((r) => [r.id, r]))
    ;(out.bases ??= {})[c] = Object.fromEntries(Object.entries(bases).map(([id, b]) => [id, { ...b, record: b.record && (migrated.get(b.record.id) ?? null) }]))
  }
  return out
}
