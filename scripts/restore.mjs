/**
 * Puts a backup in place of the current database. Stop Zendo first, and agents that use it through `npm run mcp`.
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
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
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

/**
 * Is another process using the database, e.g. an agent's MCP process? Each keeps a lock on the file, so an exclusive
 * one is refused. The attempt runs in a process of its own that is killed before it closes the file: closing would
 * write the log into a database that is to be set aside exactly as it is.
 */
const TRY = `
  const { DatabaseSync } = require('node:sqlite')
  let answer = 'free'
  try {
    const db = new DatabaseSync(process.argv[1])
    db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE')
    db.prepare('SELECT count(*) FROM sqlite_master').get()
  } catch (err) {
    if (/locked|busy/.test(err.message)) answer = 'in use' // anything else, e.g. a damaged file: it may be replaced
  }
  require('node:fs').writeSync(1, answer)
  process.kill(process.pid, 'SIGKILL')
`
if (existsSync(target)) {
  const { stdout } = spawnSync(process.execPath, ['--no-warnings', '-e', TRY, path.resolve(target)], { encoding: 'utf8' })
  if (stdout !== 'free') fail(`${target} is open in another program (Zendo itself, or an agent that uses Zendo through "npm run mcp"). Close it first. Nothing was changed.`)
}

mkdirSync(dir, { recursive: true })
const incoming = `${target}.restoring`
rmSync(incoming, { force: true })
try {
  // Through SQLite, not as a file: a copied database can have its last changes in the -wal file next to it.
  const db = new DatabaseSync(source, { readOnly: true })
  db.exec(`VACUUM INTO '${incoming.replace(/'/g, "''")}'`)
  db.close()
  content = check(incoming)
} catch (err) {
  rmSync(incoming, { force: true })
  fail(`The backup could not be copied: ${err.message}. Nothing was changed.`)
}

const files = ['', '-wal', '-shm'].map((s) => target + s).filter((f) => existsSync(f))
if (files.length) {
  const kept = path.join(dir, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  mkdirSync(kept)
  for (const f of files) renameSync(f, path.join(kept, path.basename(f)))
  console.log(`The previous database is in ${kept}`)
}
renameSync(incoming, target)
console.log(`Restored ${source}: ${content.projects} projects, ${content.tasks} tasks, ${content.inbox} inbox items. Start Zendo again.`)
