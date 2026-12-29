/**
 * Puts a backup in place of the current database. Stop Zendo first.
 *
 *   node scripts/restore.mjs data/backups/zendo-2026-12-28.db
 *
 * Checks the backup, moves the current zendo.db together with its -wal and -shm files to
 * <data>/before-restore-<time>/ and copies the backup in. Never replace zendo.db alone by hand: SQLite would
 * replay the old write-ahead log into the restored file and corrupt it.
 * The data folder and the port are the server's own (server/config.ts): ZENDO_DATA_DIR and ZENDO_PORT from the
 * environment or .env, else data/ next to the program. In the container: docs/architecture.md, section 11.
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { dataDir, loadEnv } from '../server/config.ts'

const fail = (msg) => {
  console.error(msg)
  process.exit(1)
}
const source = process.argv[2]
if (!source) fail('Usage: node scripts/restore.mjs <backup.db>')
if (!existsSync(source)) fail(`Not found: ${source}`)

loadEnv()
const dir = path.resolve(dataDir(process.env))
const target = path.join(dir, 'zendo.db')
console.log(`Database: ${target}`)
if (path.resolve(source) === path.resolve(target)) fail('That is the current database, not a backup.')

const port = process.env.ZENDO_PORT || 5174
if (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) fail(`Zendo is still running on port ${port}. Stop it first.`)

const check = (file) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const { integrity_check: result } = db.prepare('PRAGMA integrity_check').get()
    if (result !== 'ok') throw new Error(result)
    return db.prepare('SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM tasks) AS tasks, (SELECT count(*) FROM inbox_items) AS inbox').get()
  } finally {
    db.close()
  }
}
let content
try {
  content = check(source)
} catch (err) {
  fail(`This backup cannot be used: ${err.message}`)
}

mkdirSync(dir, { recursive: true })
const incoming = `${target}.restoring`
copyFileSync(source, incoming)
check(incoming)

const files = ['', '-wal', '-shm'].map((s) => target + s).filter((f) => existsSync(f))
if (files.length) {
  const kept = path.join(dir, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  mkdirSync(kept)
  for (const f of files) renameSync(f, path.join(kept, path.basename(f)))
  console.log(`The previous database is in ${kept}`)
}
renameSync(incoming, target)
console.log(`Restored ${source}: ${content.projects} projects, ${content.tasks} tasks, ${content.inbox} inbox items. Start Zendo again.`)
