import type { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { COLLECTIONS, type Collection, TABLE, getMeta, setMeta, transaction } from './db.ts'
import { safetyCopy } from './backup.ts'
import { STORE_VERSION, migratePersisted } from '../src/domain/migrations.ts'
import { checkSettings, repairRecord } from '../src/domain/schema.ts'
import { type Lists, reconcile } from '../src/domain/snapshot.ts'
import { type Rec, sameValue } from '../src/domain/merge.ts'

/**
 * Brings the stored records up to date when the database is opened (server/db.ts):
 *  - records written by an earlier version get the current shape (migratePersisted, as in the browser);
 *  - records that could not be read are made readable (src/domain/schema.ts);
 *  - links to missing projects are dropped and several notes of one day joined (reconcile).
 * Running it again changes nothing. A copy of the database is written before anything is changed.
 */

/** The version of the record shapes, kept in meta. Databases from before it was kept count as the oldest. */
const DATA_VERSION = 'data_version'
export const dataVersion = (db: DatabaseSync): number => Number(getMeta(db, DATA_VERSION) ?? '1')

export const copyBeforeUpgrade = (db: DatabaseSync, file: string): string => {
  try {
    return safetyCopy(db, path.join(path.dirname(file), 'backups'), 'upgrade')
  } catch (err) {
    throw new Error(`The database has to be updated, but no copy of it could be written first (disk full?). Nothing was changed. ${err instanceof Error ? err.message : err}`)
  }
}

interface Plan {
  writes: { collection: Collection; id: string; record: Rec }[]
  deletes: { collection: Collection; id: string }[]
  settings?: Record<string, unknown>
  notes: string[]
}

function plan(db: DatabaseSync, version: number): Plan {
  const out: Plan = { writes: [], deletes: [], notes: [] }
  const stored = {} as Record<Collection, Map<string, unknown>>
  const lists = {} as Record<Collection, unknown[]>
  for (const c of COLLECTIONS) {
    stored[c] = new Map()
    for (const row of db.prepare(`SELECT id, data FROM ${TABLE[c]}`).all() as { id: string; data: string }[]) {
      try {
        const record = JSON.parse(row.data) as unknown
        stored[c].set(row.id, record)
      } catch {
        out.notes.push(`${c} ${row.id}: not readable, left out`)
      }
    }
    lists[c] = [...stored[c]].map(([id, r]) => ({ ...(r && typeof r === 'object' ? r : {}), id }))
  }
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'settings'`).get() as { value: string } | undefined
  const settings = row ? (JSON.parse(row.value) as Record<string, unknown>) : undefined

  const migrated = version < STORE_VERSION ? migratePersisted({ ...lists, settings } as Record<Collection, unknown[]> & { settings?: object }, version) : { ...lists, settings }
  const readable = {} as Lists
  for (const c of COLLECTIONS) {
    readable[c] = migrated[c].map((raw) => {
      const r = repairRecord(c, raw)!
      if (r.fields.length) out.notes.push(`${c} ${r.record.id}: ${r.fields.join(', ')} could not be used`)
      return r.record
    })
  }
  const { data, detached, removedBlocks, joinedReviews } = reconcile(readable)
  if (detached.length) out.notes.push(`${detached.length} tasks or meetings of missing projects now have none`)
  if (removedBlocks) out.notes.push(`${removedBlocks} plan blocks of missing projects removed`)
  if (joinedReviews) out.notes.push(`${joinedReviews} notes joined with another one of the same day or week`)
  for (const c of COLLECTIONS) {
    const keep = new Set<string>()
    for (const r of data[c]) {
      keep.add(r.id)
      if (!stored[c].has(r.id) || !sameValue(stored[c].get(r.id), r)) out.writes.push({ collection: c, id: r.id, record: r })
    }
    for (const id of stored[c].keys()) if (!keep.has(id)) out.deletes.push({ collection: c, id })
  }
  if (migrated.settings) {
    const checked = checkSettings(migrated.settings as Record<string, unknown>).settings
    if (!sameValue(checked, settings)) out.settings = checked
  }
  return out
}

/** `copied`: a copy was already written while opening. file: null for a database in memory. */
export function upgradeData(db: DatabaseSync, file: string | null, copied: boolean): void {
  const version = dataVersion(db)
  const first = plan(db, version)
  const changes = first.writes.length + first.deletes.length + (first.settings ? 1 : 0)
  if (!changes && version === STORE_VERSION) return
  if (changes && file && !copied) copyBeforeUpgrade(db, file)
  transaction(db, () => {
    const p = plan(db, dataVersion(db)) // again: another process (the stdio MCP server) may have written since
    for (const { collection, id, record } of p.writes) {
      const now = new Date().toISOString()
      db.prepare(
        `INSERT INTO ${TABLE[collection]}(id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, // the time of the last edit stays
      ).run(id, JSON.stringify(record), typeof record.updatedAt === 'string' ? record.updatedAt : now)
    }
    for (const { collection, id } of p.deletes) db.prepare(`DELETE FROM ${TABLE[collection]} WHERE id = ?`).run(id)
    if (p.settings) db.prepare(`UPDATE settings SET value = ? WHERE key = 'settings'`).run(JSON.stringify(p.settings))
    setMeta(db, DATA_VERSION, String(STORE_VERSION))
    // Browsers fetch the state again when this stamp moved.
    if (changes && getMeta(db, 'changed_at')) setMeta(db, 'changed_at', new Date(Math.max(Date.now(), Date.parse(getMeta(db, 'changed_at')!) + 1)).toISOString())
    for (const n of p.notes) console.warn(`Database repaired: ${n}`)
  })
}
