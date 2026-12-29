import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Backups, backupDaily, isUsableCopy, safetyCopy, writeCopy } from './backup.ts'
import { openDb, transaction } from './db.ts'
import { Repo } from './repo.ts'
import { createApp } from './app.ts'

const H = { 'x-zendo': '1', host: '127.0.0.1:5174', 'content-type': 'application/json' }
const EMPTY = { version: 4, inbox: [], projects: [], tasks: [], events: [], blocks: [], reviews: [] }

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'zendo-backup-'))
  const file = path.join(dir, 'zendo.db')
  const db = openDb(file)
  const repo = new Repo(db)
  repo.applyChanges({ upserts: { tasks: [{ id: 't', title: 'x' }] } })
  return { dir, file, db, repo, backups: path.join(dir, 'backups') }
}
const today = `zendo-${new Date().toISOString().slice(0, 10)}.db`

describe('daily backup', () => {
  it('writes one checked copy per day', () => {
    const { db, file, backups } = setup()
    const written = backupDaily(db, file, backups)
    expect(written).toBe(path.join(backups, today))
    expect(isUsableCopy(written!)).toBe(true)
    expect(backupDaily(db, file, backups)).toBeNull()
  })

  it('replaces an empty or broken file of today instead of taking it for a backup', () => {
    for (const content of ['', 'SQLite format 3\0 cut off']) {
      const { db, file, backups } = setup()
      mkdirSync(backups)
      writeFileSync(path.join(backups, today), content)
      expect(backupDaily(db, file, backups)).toBe(path.join(backups, today))
      expect(isUsableCopy(path.join(backups, today))).toBe(true)
    }
  })

  it('drops the oldest copies, never the newest', () => {
    const { db, file, backups } = setup()
    mkdirSync(backups)
    for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) writeFileSync(path.join(backups, `zendo-${d}.db`), 'x')
    backupDaily(db, file, backups, 2)
    expect(readdirSync(backups).sort()).toEqual(['zendo-2026-01-03.db', today].sort())
  })

  it('keeps the server running when it fails, leaves no partial file and reports it', () => {
    const { db, file, dir } = setup()
    writeFileSync(path.join(dir, 'blocked'), '')
    const b = new Backups(db, file, path.join(dir, 'blocked', 'backups'))
    expect(b.daily()).toBeNull()
    expect(b.status()).toEqual({ lastBackup: null, lastError: 'failed' })
    // a text kept by an earlier version is not handed out either
    new Repo(db).setMeta('backup_error', `EEXIST: ${dir}`)
    expect(b.status().lastError).toBe('failed')
    const good = new Backups(db, file, path.join(dir, 'backups'))
    expect(good.daily()).not.toBeNull()
    expect(good.status()).toMatchObject({ lastBackup: expect.any(String), lastError: null })
  })
})

describe('copy before everything is replaced', () => {
  const app = (s: ReturnType<typeof setup>, dir = s.backups) => createApp({ repo: s.repo, backups: new Backups(s.db, s.file, dir) })
  const put = (a: ReturnType<typeof createApp>, body: unknown) => a.request('/api/state', { method: 'PUT', headers: H, body: JSON.stringify(body) })

  it('PUT /api/state keeps the previous data in a copy', async () => {
    const s = setup()
    expect((await put(app(s), EMPTY)).status).toBe(200)
    expect(s.repo.loadState().tasks).toEqual([])
    const [copy] = readdirSync(s.backups)
    expect(copy).toMatch(/^zendo-before-replace-/)
    expect(new Repo(openDb(path.join(s.backups, copy))).loadState().tasks).toEqual([expect.objectContaining({ id: 't', title: 'x' })])
  })

  it('replaces nothing when the copy cannot be written', async () => {
    const s = setup()
    writeFileSync(path.join(s.dir, 'blocked'), '')
    const res = await put(app(s, path.join(s.dir, 'blocked', 'b')), EMPTY)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'backup_failed' })
    expect(s.repo.loadState().tasks).toHaveLength(1)
  })

  it('refuses incomplete snapshots, newer versions and double ids', async () => {
    const s = setup()
    const a = app(s)
    for (const body of [{}, { ...EMPTY, tasks: undefined }, { ...EMPTY, version: 99 }, { ...EMPTY, tasks: [{ id: 'a' }, { id: 'a' }] }]) expect((await put(a, body)).status).toBe(400)
    expect(s.repo.loadState().tasks).toHaveLength(1)
    // exports from before reviews existed
    expect((await put(a, { ...EMPTY, reviews: undefined })).status).toBe(200)
  })

  it('keeps the newest copies only', async () => {
    const s = setup()
    const made: string[] = []
    for (let i = 0; i < 4; i++) {
      made.push(path.basename(safetyCopy(s.db, s.backups, 'replace', 2)))
      await new Promise((r) => setTimeout(r, 3))
    }
    expect(readdirSync(s.backups).sort()).toEqual(made.slice(-2))
  })
})

/** The files as a hard stop leaves them, with the last writes only in the write-ahead log. */
function hardStop(file: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'zendo-stopped-'))
  for (const end of ['', '-wal']) copyFileSync(file + end, path.join(dir, `zendo.db${end}`))
  return path.join(dir, 'zendo.db')
}
const restore = (source: string, dir: string): string =>
  execFileSync(process.execPath, ['--no-warnings', 'scripts/restore.mjs', source], { env: { ...process.env, ZENDO_DATA_DIR: dir, ZENDO_PORT: '1' }, encoding: 'utf8', stdio: 'pipe' })
const failure = (fn: () => unknown): string => {
  try {
    fn()
  } catch (err) {
    return String((err as { stderr?: string }).stderr)
  }
  return ''
}

it('restore.mjs puts a backup in place although the old database left its write-ahead log behind', () => {
  const s = setup()
  backupDaily(s.db, s.file, s.backups)
  for (let i = 0; i < 50; i++) s.repo.addInboxItem(`later ${i}`)
  const stopped = hardStop(s.file)
  const before = readFileSync(stopped)
  const wal = readFileSync(`${stopped}-wal`)
  restore(path.join(s.backups, today), path.dirname(stopped))
  const kept = path.join(path.dirname(stopped), readdirSync(path.dirname(stopped)).find((f) => f.startsWith('before-restore-'))!)
  expect(readFileSync(path.join(kept, 'zendo.db')).equals(before)).toBe(true) // looking whether it is in use changes nothing
  expect(readFileSync(path.join(kept, 'zendo.db-wal')).equals(wal)).toBe(true)
  const restored = openDb(stopped)
  expect(restored.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  expect(new Repo(restored).loadState()).toMatchObject({ inbox: [], tasks: [{ id: 't', title: 'x' }] })
})

it('restore.mjs takes along what a copied database still has in its write-ahead log', () => {
  const s = setup()
  for (let i = 0; i < 50; i++) s.repo.addInboxItem(`late ${i}`)
  const copy = hardStop(s.file)
  const target = mkdtempSync(path.join(tmpdir(), 'zendo-restore-'))
  expect(restore(copy, target)).toContain('50 inbox items')
  const restored = openDb(path.join(target, 'zendo.db'))
  expect(new Repo(restored).loadState().inbox).toHaveLength(50)
  expect(existsSync(`${copy}-wal`)).toBe(true) // the source stays as it is
})

it('restore.mjs leaves a database alone that another program has open', () => {
  const s = setup()
  backupDaily(s.db, s.file, s.backups)
  s.repo.addInboxItem('still writing')
  const message = failure(() => restore(path.join(s.backups, today), s.dir))
  expect(message).toContain('open in another program')
  expect(readdirSync(s.dir).filter((f) => f.startsWith('before-restore-') || f.includes('restoring'))).toEqual([])
  s.repo.addInboxItem('goes on')
  expect(s.repo.loadState().inbox).toHaveLength(2)
})

it('restore.mjs replaces a database that is damaged', () => {
  const s = setup()
  backupDaily(s.db, s.file, s.backups)
  const dir = mkdtempSync(path.join(tmpdir(), 'zendo-restore-'))
  writeFileSync(path.join(dir, 'zendo.db'), 'x'.repeat(9000))
  restore(path.join(s.backups, today), dir)
  expect(new Repo(openDb(path.join(dir, 'zendo.db'))).loadState().tasks).toHaveLength(1)
})

it('two processes can write a copy under the same name at the same time', () => {
  const s = setup()
  const target = path.join(s.backups, 'zendo-before-upgrade-1.db')
  mkdirSync(s.backups, { recursive: true })
  writeFileSync(`${target}.tmp`, 'half of the copy another process is writing')
  writeCopy(s.db, target)
  expect(isUsableCopy(target)).toBe(true)
  expect(readFileSync(`${target}.tmp`, 'utf8')).toContain('half of the copy')
})

it('restore.mjs restores where the server reads: the data folder named in .env, whatever folder it is started from', () => {
  const s = setup()
  backupDaily(s.db, s.file, s.backups)
  s.repo.addInboxItem('later')
  s.db.close()
  const elsewhere = mkdtempSync(path.join(tmpdir(), 'zendo-elsewhere-'))
  const envFile = path.join(elsewhere, 'zendo.env')
  writeFileSync(envFile, `ZENDO_DATA_DIR=${s.dir}\nZENDO_PORT=1\n`)
  const env: NodeJS.ProcessEnv = { ...process.env, ZENDO_ENV_FILE: envFile }
  delete env.ZENDO_DATA_DIR
  delete env.ZENDO_PORT
  const said = execFileSync(process.execPath, ['--no-warnings', path.resolve('scripts/restore.mjs'), path.join(s.backups, today)], { env, cwd: elsewhere, encoding: 'utf8' })
  expect(said).toContain(s.file)
  expect(readdirSync(elsewhere)).toEqual(['zendo.env'])
  expect(new Repo(openDb(s.file)).loadState().inbox).toEqual([])
})

it('a failed transaction leaves nothing behind and reports the original error', () => {
  const db = openDb(':memory:')
  const repo = new Repo(db)
  expect(() =>
    transaction(db, () => {
      db.exec(`INSERT INTO tasks(id, data, updated_at) VALUES ('a', '{}', '')`)
      throw new Error('disk is full')
    }),
  ).toThrow('disk is full')
  expect(repo.loadState().tasks).toEqual([])
  // SQLite may have rolled back by itself (disk full): the cause must not be hidden by a failing ROLLBACK
  expect(() =>
    transaction(db, () => {
      db.exec('ROLLBACK')
      throw new Error('disk is full')
    }),
  ).toThrow('disk is full')
})
