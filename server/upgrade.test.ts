import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDb, getMeta, openDb, setMeta } from './db.ts'
import { Repo } from './repo.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'
import { buildSampleData } from '../src/domain/sample.ts'

const folder = () => mkdtempSync(path.join(tmpdir(), 'zendo-upgrade-'))
const copies = (dir: string) => (existsSync(path.join(dir, 'backups')) ? readdirSync(path.join(dir, 'backups')) : [])
/** A database as the version before data_version and db_id left it, with these rows. */
function earlier(file: string, rows: { table: string; record: Record<string, unknown> }[], settings?: object) {
  closeDb(openDb(file))
  const db = new DatabaseSync(file)
  db.exec(`DELETE FROM meta WHERE key IN ('data_version', 'db_id')`)
  for (const { table, record } of rows) db.prepare(`INSERT INTO ${table}(id, data, updated_at) VALUES (?, ?, ?)`).run(record.id as string, JSON.stringify(record), '2026-01-01T00:00:00.000Z')
  if (settings) db.prepare(`INSERT INTO settings(key, value) VALUES ('settings', ?)`).run(JSON.stringify(settings))
  setMeta(db, 'initialized', '1')
  setMeta(db, 'changed_at', '2026-01-01T00:00:00.000Z')
  db.close()
}
const task = { id: 't', title: 'T', projectId: null, status: 'next', priority: 'normal', notes: [], order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
afterEach(() => void warn.mockClear())

describe('opening a database', () => {
  it('a new one says so and gets an id that stays', () => {
    const file = path.join(folder(), 'zendo.db')
    const db = openDb(file)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NEW DATABASE'))
    const id = new Repo(db).dbId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    closeDb(db)
    warn.mockClear()
    const again = openDb(file)
    expect(new Repo(again).dbId()).toBe(id)
    expect(warn).not.toHaveBeenCalled()
    closeDb(again)
  })

  it('migrates records of an earlier version once, after writing a copy', () => {
    const dir = folder()
    const file = path.join(dir, 'zendo.db')
    earlier(file, [{ table: 'projects', record: { id: 'p', name: 'P', status: 'on_hold', outcome: 'Goal', color: 'sage', createdAt: task.createdAt, updatedAt: task.updatedAt } }], { locale: 'de', workdayStart: '09:00' })
    const db = openDb(file)
    const s = new Repo(db).loadState()
    expect(s.projects[0]).toMatchObject({ status: 'planned', goals: [{ text: 'Goal' }] })
    expect(s.settings).toMatchObject({ locale: 'de', workdayStart: '09:00', budgetStart: '07:00' })
    expect(getMeta(db, 'data_version')).toBe(String(STORE_VERSION))
    expect(new Repo(db).changedAt()! > '2026-01-01T00:00:00.000Z').toBe(true) // browsers fetch it
    closeDb(db)
    const [copy, ...more] = copies(dir)
    expect(more).toEqual([])
    const before = new DatabaseSync(path.join(dir, 'backups', copy), { readOnly: true })
    expect((before.prepare('SELECT data FROM projects').get() as { data: string }).data).toContain('on_hold')
    before.close()
    closeDb(openDb(file))
    expect(copies(dir)).toHaveLength(1)
  })

  it('leaves current records exactly as they are, whatever version they claim', () => {
    const file = path.join(folder(), 'zendo.db')
    const data = JSON.parse(JSON.stringify(buildSampleData('de'))) as Record<string, { id: string }[]>
    const TABLES: Record<string, string> = { inbox: 'inbox_items', projects: 'projects', tasks: 'tasks', events: 'events', blocks: 'plan_blocks' }
    earlier(file, Object.entries(TABLES).flatMap(([c, table]) => data[c].map((record) => ({ table, record }))))
    const db = openDb(file)
    const s = new Repo(db).loadState() as unknown as typeof data
    for (const c of Object.keys(TABLES)) expect(s[c]).toEqual(data[c])
    expect(new Repo(db).changedAt()).toBe('2026-01-01T00:00:00.000Z')
    closeDb(db)
  })

  it('repairs what no page would show or could read, once', () => {
    const dir = folder()
    const file = path.join(dir, 'zendo.db')
    const note = (id: string, notes: string, updatedAt: string) => ({ table: 'reviews', record: { id, kind: 'daily', date: '2026-10-20', notes, updatedAt } })
    earlier(file, [
      { table: 'tasks', record: { ...task, projectId: 'gone' } },
      { table: 'tasks', record: { id: 'bad', title: 'Broken', status: 'later', dueDate: 'soon' } },
      { table: 'plan_blocks', record: { id: 'b', date: '2026-10-20', projectId: 'gone', size: 0.5 } },
      note('r1', 'evening', '2026-10-20T18:00:00.000Z'),
      note('r2', 'morning', '2026-10-20T08:00:00.000Z'),
    ])
    const db = openDb(file)
    const s = new Repo(db).loadState()
    expect(s.tasks.find((t) => t.id === 't')).toMatchObject({ projectId: null, status: 'next' })
    expect(s.tasks.find((t) => t.id === 'bad')).toMatchObject({ title: 'Broken', status: 'todo', notes: [] })
    expect(s.blocks).toEqual([])
    expect(s.reviews).toEqual([expect.objectContaining({ id: 'daily:2026-10-20', notes: 'morning\n\nevening' })])
    const stamp = new Repo(db).changedAt()
    closeDb(db)
    const again = openDb(file)
    expect(new Repo(again).changedAt()).toBe(stamp)
    expect(new Repo(again).loadState()).toEqual(s)
    closeDb(again)
    expect(copies(dir)).toHaveLength(1)
  })

  it('refuses one written by a newer version and leaves it untouched', () => {
    for (const key of ['schema', 'data_version']) {
      const dir = folder()
      const file = path.join(dir, 'zendo.db')
      const db = openDb(file)
      setMeta(db, key, '99')
      closeDb(db)
      expect(() => openDb(file)).toThrow(/newer version/)
      expect(copies(dir)).toEqual([])
      const raw = new DatabaseSync(file)
      expect(getMeta(raw, key)).toBe('99')
      raw.close()
    }
  })

  it('does not touch a database that cannot be copied first', () => {
    const dir = folder()
    const file = path.join(dir, 'zendo.db')
    earlier(file, [{ table: 'tasks', record: { ...task, projectId: 'gone' } }])
    writeFileSync(path.join(dir, 'backups'), 'a file where the folder should be')
    expect(() => openDb(file)).toThrow(/no copy/)
    const raw = new DatabaseSync(file)
    expect((raw.prepare('SELECT data FROM tasks').get() as { data: string }).data).toContain('gone')
    raw.close()
  })
})
