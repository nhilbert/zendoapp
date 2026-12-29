import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { getMeta, setMeta } from './db.ts'

/** A usable copy: opens, passes SQLite's check and is a Zendo database. An empty or cut-off file is not. */
export function isUsableCopy(file: string): boolean {
  try {
    if (statSync(file).size === 0) return false
    const copy = new DatabaseSync(file, { readOnly: true })
    try {
      const check = copy.prepare('PRAGMA quick_check').get() as { quick_check: string }
      copy.prepare('SELECT count(*) FROM tasks').get()
      return check.quick_check === 'ok'
    } finally {
      copy.close()
    }
  } catch {
    return false
  }
}

/**
 * Writes a consistent copy of the database to target. It gets its final name only once it is complete and
 * checked, so a file under that name is always a good backup. Throws when that is not possible (disk full …).
 */
export function writeCopy(db: DatabaseSync, target: string): void {
  mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp` // two processes may be writing the same copy (both update the database at start)
  rmSync(tmp, { force: true })
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`)
    if (!isUsableCopy(tmp)) throw new Error(`the copy ${tmp} did not pass its check`)
    renameSync(tmp, target)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

/** Keeps the newest `keep` files matching the pattern (their names sort by time). */
function rotate(dir: string, pattern: RegExp, keep: number): void {
  const old = readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort()
    .slice(0, -keep)
  for (const f of old) rmSync(path.join(dir, f), { force: true }) // another process may have been faster
}

/** One checked copy of the database per day in <dir>/zendo-YYYY-MM-DD.db; keeps the newest `keep`. Null: today's exists. */
export function backupDaily(db: DatabaseSync, dbFile: string, dir: string, keep = 14): string | null {
  if (dbFile === ':memory:' || !existsSync(dbFile)) return null
  const target = path.join(dir, `zendo-${new Date().toISOString().slice(0, 10)}.db`)
  // A broken file of today (an earlier attempt on a full disk) does not count: it is replaced.
  if (existsSync(target) && isUsableCopy(target)) return null
  writeCopy(db, target)
  rotate(dir, /^zendo-\d{4}-\d{2}-\d{2}\.db$/, keep)
  return target
}

/** A copy taken right before something replaces or rewrites the data: <dir>/zendo-before-<reason>-<time>.db. */
export function safetyCopy(db: DatabaseSync, dir: string, reason: string, keep = 5): string {
  const target = path.join(dir, `zendo-before-${reason}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
  writeCopy(db, target)
  rotate(dir, new RegExp(`^zendo-before-${reason}-\\d.*\\.db$`), keep)
  return target
}

export interface BackupStatus {
  /** when a daily copy was last written, null: never */
  lastBackup: string | null
  /** the last attempt failed with this; null once one worked again */
  lastError: string | null
}

const LAST = 'backup_last'
const ERROR = 'backup_error'

/** The server's backups: the daily one never throws, its outcome is kept for Settings. */
export class Backups {
  private db: DatabaseSync
  private file: string
  private dir: string
  constructor(db: DatabaseSync, file: string, dir: string) {
    this.db = db
    this.file = file
    this.dir = dir
  }

  daily(): string | null {
    try {
      const written = backupDaily(this.db, this.file, this.dir)
      if (written) {
        setMeta(this.db, LAST, new Date().toISOString())
        setMeta(this.db, ERROR, '')
      }
      return written
    } catch (err) {
      console.error('The daily backup failed:', err)
      try {
        setMeta(this.db, ERROR, err instanceof Error ? err.message : String(err))
      } catch {
        /* the disk may be full: the log has it */
      }
      return null
    }
  }

  /** Before everything is replaced. Throws when no copy could be written: then nothing may be replaced either. */
  before(reason: string): string {
    return safetyCopy(this.db, this.dir, reason)
  }

  status(): BackupStatus {
    return { lastBackup: getMeta(this.db, LAST) ?? null, lastError: getMeta(this.db, ERROR) || null }
  }
}
