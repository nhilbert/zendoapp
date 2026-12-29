import { describe, expect, it } from 'vitest'
import { buildSampleData } from './sample.ts'
import { COLLECTIONS, checkRecord, checkSettings, repairRecord } from './schema.ts'
import { DEFAULT_SETTINGS } from './types.ts'

const at = '2026-10-20T08:00:00.000Z'
const task = { id: 't', title: 'x', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 1, createdAt: at, updatedAt: at }
const event = { id: 'e', title: 'x', date: '2026-10-20', start: '09:00', end: '10:00', kind: 'online', source: 'manual' }

describe('checkRecord', () => {
  it('accepts the sample data in both languages unchanged', () => {
    for (const locale of ['de', 'en'] as const) {
      const data = JSON.parse(JSON.stringify(buildSampleData(locale)))
      for (const c of COLLECTIONS) for (const r of data[c]) expect(checkRecord(c, r), `${c} ${r.title ?? r.name ?? r.id}`).toEqual({ ok: true, record: r, completed: false })
    }
  })
  it('lets fields it does not know pass', () => {
    expect(checkRecord('tasks', { ...task, later: { a: 1 } })).toMatchObject({ ok: true, record: { later: { a: 1 } }, completed: false })
  })
  it('fills in what may be missing and drops empty optional fields', () => {
    expect(checkRecord('tasks', { id: 't', title: 'x', dueDate: '', plannedDate: null, estimateMinutes: null, waitingFor: '' })).toEqual({
      ok: true,
      completed: true,
      record: { id: 't', title: 'x', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', waitingFor: '' },
    })
    expect(checkRecord('events', { ...event, projectId: null })).toMatchObject({ ok: true, completed: false })
  })
  it('names the fields that cannot be stored', () => {
    const bad = (c: Parameters<typeof checkRecord>[0], r: unknown) => {
      const x = checkRecord(c, r)
      return x.ok ? [] : x.fields
    }
    expect(bad('tasks', { ...task, status: 'later', dueDate: '2026-02-31', plannedStart: '25:00' })).toEqual(['status', 'dueDate', 'plannedStart'])
    expect(bad('tasks', { ...task, title: undefined })).toEqual(['title'])
    expect(bad('tasks', { ...task, notes: 'text' })).toEqual(['notes'])
    expect(bad('tasks', { ...task, id: '' })).toEqual(['id'])
    expect(bad('events', { ...event, date: '20.10.2026' })).toEqual(['date'])
    expect(bad('blocks', { id: 'b', date: '2026-10-20', projectId: null, size: 0.3 })).toEqual(['size'])
    expect(bad('reviews', { id: 'r', kind: 'monthly', date: '2026-10-01', notes: '' })).toEqual(['kind'])
    expect(bad('inbox', null)).toEqual(['id'])
  })
  it('accepts a year that is still being typed into a date field', () => {
    expect(checkRecord('tasks', { ...task, dueDate: '0002-10-05' })).toMatchObject({ ok: true })
  })
})

describe('repairRecord', () => {
  it('keeps everything usable and makes the rest readable', () => {
    expect(repairRecord('tasks', { id: 't', title: 'x', status: 'later', dueDate: 'soon', extra: 1 })).toEqual({
      record: expect.objectContaining({ id: 't', title: 'x', status: 'todo', notes: [], extra: 1 }),
      fields: ['status', 'dueDate'],
    })
    expect(repairRecord('events', { id: 'e' })?.record).toMatchObject({ title: '', date: '1970-01-01', start: '00:00', kind: 'other' })
    expect(repairRecord('blocks', { id: 'b', date: 'x', size: 'half' })?.record).toMatchObject({ projectId: null })
    expect(repairRecord('tasks', { title: 'no id' })).toBeNull()
    expect(repairRecord('tasks', task)).toEqual({ record: task, fields: [] })
  })
})

describe('checkSettings', () => {
  it('keeps the usable keys and names the others', () => {
    expect(checkSettings({ ...DEFAULT_SETTINGS, hidePrivate: true, calendar: { account: null } }).invalid).toEqual([])
    expect(checkSettings({ locale: 'fr', workDays: null, workdayStart: '08:00', newer: 1 })).toEqual({ settings: { workdayStart: '08:00', newer: 1 }, invalid: ['locale'] })
    expect(checkSettings({ dayCapacityHours: 0, calendar: null })).toEqual({ settings: { calendar: null }, invalid: ['dayCapacityHours'] })
  })
})

describe('the regular dates of an occurrence moved once', () => {
  const moved = (regularDates: unknown) => ({ id: 't', title: 'T', recurrence: 'weekly', regularDates })
  it('are dates; a start-up repair drops unusable ones and keeps the task', () => {
    expect(checkRecord('tasks', moved({ dueDate: '2026-10-20' })).ok).toBe(true)
    expect(checkRecord('tasks', moved({ dueDate: 'soon' }))).toEqual({ ok: false, fields: ['regularDates'] })
    const repaired = repairRecord('tasks', moved({ dueDate: 'soon' }))!
    expect(repaired.record).toMatchObject({ title: 'T', recurrence: 'weekly' })
    expect(repaired.record).not.toHaveProperty('regularDates')
  })
})
