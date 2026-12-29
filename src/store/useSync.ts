import { create } from 'zustand'
import type { Collection } from '@/domain/schema'
import type { TitleList } from '@/domain/snapshot'

/**
 * Status of the connection to the local server.
 *  connecting – first handshake in progress
 *  online     – server is the source of truth, changes are sent as they happen
 *  offline    – server was reachable before and is not now; changes queue up
 *  local      – server never reached this session; data lives in this browser only
 *  conflict   – this browser holds data that differs from the server; the user decides which side to keep
 *  signin     – hosted: the login in front of the server has expired; changes queue up until a reload signs in again
 *  error      – the server answers but cannot store changes (disk full, a fault); they queue up and are tried again
 *  outdated   – the server runs another version than this tab; changes queue up until a reload
 */
export type SyncStatus = 'connecting' | 'online' | 'offline' | 'local' | 'conflict' | 'signin' | 'error' | 'outdated'

/** One side of a conflict. */
export interface Side {
  projects: number
  tasks: number
  inbox: number
  lastChange: string | null
}

export interface Conflict {
  /**
   * first: this browser has data of its own and never synced. database: the server has another database than before
   * (e.g. it was started without its data). import: an import chosen in an earlier version was never sent.
   */
  reason: 'first' | 'database' | 'import'
  browser: Side
  server: Side
  onlyBrowser: TitleList
  onlyServer: TitleList
  different: TitleList
  /** a copy of this browser's data was kept (downloadable from Settings) */
  copied: boolean
}

/** A record or setting the server refused to store: taken out of the queue and kept here until the user has dealt with it. */
export interface Quarantined {
  collection: Collection | 'settings'
  id: string
  label: string
  /** what is wrong with it */
  fields: string[]
  record: unknown
  at: string
}

/** A merge decision against one side (from the server, see server/repo.ts Replaced); the user may undo it. */
export interface Replaced {
  collection: Collection
  id: string
  label: string
  /**
   * field: the later edit replaced these values. kept: a record deleted on one side stayed because the other side
   * changed it. detached: its project does not exist any more, so it now has none.
   */
  kind: 'field' | 'kept' | 'detached'
  /** whose value was replaced, or who deleted the record that was kept */
  from: 'browser' | 'server'
  fields?: string[]
  kept?: Record<string, unknown>
  replaced?: Record<string, unknown>
  replacedAt: string
}

interface SyncState {
  status: SyncStatus
  lastSync?: string
  pending: number
  message?: string
  conflict?: Conflict
  /** the browser had no room to store the changes that are not sent yet: they are lost when this window closes */
  unstored: boolean
  replaced: Replaced[]
  quarantine: Quarantined[]
  /** entries that were too many for these lists */
  missing: { replaced: number; quarantine: number }
  set: (patch: Partial<Omit<SyncState, 'set'>>) => void
}

export const useSync = create<SyncState>()((set) => ({
  status: 'connecting',
  pending: 0,
  unstored: false,
  replaced: [],
  quarantine: [],
  missing: { replaced: 0, quarantine: 0 },
  set: (patch) => set(patch),
}))
