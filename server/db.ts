import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COLLECTIONS, type Collection } from '../src/domain/schema.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'
import { copyBeforeUpgrade, dataVersion, upgradeData } from './upgrade.ts'

export { COLLECTIONS, type Collection }
export const TABLE: Record<Collection, string> = {
  inbox: 'inbox_items',
  projects: 'projects',
  tasks: 'tasks',
  events: 'events',
  blocks: 'plan_blocks',
  reviews: 'reviews',
}

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'db', 'migrations')

/**
 * Opens the SQLite database, creates it when there is none, and brings an older one up to date: SQL migrations,
 * then the records (server/upgrade.ts), with a copy in <folder>/backups before the first change. Throws, without
 * having changed anything, when the database was written by a newer version. Use ':memory:' in tests.
 */
export function openDb(file: string): DatabaseSync {
  const onDisk = file !== ':memory:'
  const existed = onDisk && existsSync(file) && statSync(file).size > 0
  if (onDisk) mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  // The stdio MCP server (server/mcp-stdio.ts) may write from a second process: wait for its lock instead of failing.
  db.exec('PRAGMA busy_timeout = 5000')
  const pending = existed ? checkVersions(db, file) : false
  if (onDisk) db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = OFF')
  // stderr: stdout belongs to the protocol in server/mcp-stdio.ts
  if (onDisk && !existed) console.warn(`NEW DATABASE: there was none at ${path.resolve(file)}, an empty one was created. If Zendo already had data here, stop it and check the data folder (ZENDO_DATA_DIR, the mounted volume).`)
  if (pending) copyBeforeUpgrade(db, file)
  runMigrations(db)
  upgradeData(db, existed ? file : null, pending)
  // Tells browsers which database they talk to: a new one behind the same address must not overwrite what they hold.
  if (!getMeta(db, 'db_id')) setMeta(db, 'db_id', crypto.randomUUID())
  return db
}

const migrationFiles = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()
    .map((f) => ({ name: f, number: Number(f.slice(0, 4)) }))

/** Is there something to update? Older code must not write into a database a newer version has already changed. */
function checkVersions(db: DatabaseSync, file: string): boolean {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).get()) return false
  const schema = Number(getMeta(db, 'schema') ?? '0')
  const data = dataVersion(db)
  const newest = migrationFiles().at(-1)!.number
  if (schema > newest || data > STORE_VERSION) {
    db.close()
    throw new Error(
      `${file} was written by a newer version of Zendo (schema ${schema}, data ${data}; this version knows ${newest} and ${STORE_VERSION}). Nothing was changed. ` +
        `Start the newer version, or restore a copy from before the update (backups/zendo-before-upgrade-….db, npm run restore).`,
    )
  }
  return schema > 0 && (schema < newest || data < STORE_VERSION)
}

function runMigrations(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const applied = Number(getMeta(db, 'schema') ?? '0')
  for (const { name, number } of migrationFiles()) {
    if (number <= applied) continue
    const sql = readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8')
    db.exec('BEGIN')
    try {
      db.exec(sql)
      setMeta(db, 'schema', String(number))
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}

export function getMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

/** Writes everything into the main file and closes it, so no -wal/-shm files are left behind. */
export function closeDb(db: DatabaseSync): void {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.close()
}

/** Runs fn inside a transaction; rolls back on throw. Within another one it is part of that. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // SQLite already rolled back (e.g. disk full): the original error is the one to report.
    }
    throw err
  }
}
