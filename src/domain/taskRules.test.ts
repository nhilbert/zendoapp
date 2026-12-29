import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from './types'
import { completeWithRecurrence, movedOnce, repeatFromHere, statusInProject, uncomplete, withSeries, withSingleNext } from './taskRules'

let n = 0
const task = (over: Partial<Task> = {}): Task => ({
  id: `t${++n}`,
  title: 'Aufgabe',
  projectId: null,
  status: 'todo',
  priority: 'normal',
  notes: [],
  order: n,
  createdAt: '2026-01-01T08:00:00.000Z',
  updatedAt: '2026-01-01T08:00:00.000Z',
  ...over,
})

describe('statusInProject', () => {
  it('leaves the next action of a project alone when a chore is assigned to it', () => {
    const next = task({ projectId: 'p', status: 'next' })
    const chore = task({ status: 'next' })
    expect(statusInProject([next, chore], chore, 'p')).toBe('todo')
  })
  it('keeps the status where nothing is in the way', () => {
    const next = task({ projectId: 'p', status: 'next' })
    const done = task({ projectId: 'q', status: 'done', statusBeforeDone: 'next' })
    const chore = task({ status: 'next' })
    const all = [next, done, chore]
    expect(statusInProject(all, chore, 'q')).toBe('next')
    expect(statusInProject(all, next, null)).toBe('next')
    expect(statusInProject(all, next, 'p')).toBe('next')
    expect(statusInProject(all, task({ status: 'waiting' }), 'p')).toBe('waiting')
  })
})

describe('recurring tasks', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-02-02T09:00:00') }))
  afterEach(() => vi.useRealTimers())

  const edit = (t: Task, patch: Partial<Task>, always = false) => withSeries(t, { ...t, ...patch }, always)
  const followUp = (t: Task) => completeWithRecurrence([t], t).find((x) => x.id !== t.id)!
  const monthly = (over: Partial<Task> = {}) => task({ recurrence: 'monthly', dueDate: '2026-02-28', recurrenceAnchor: '2026-01-31', ...over })

  it('a date changed once does not bring a second occurrence into the same period', () => {
    const moved = edit(monthly(), { dueDate: '2026-02-15' })
    expect(followUp(moved)).toMatchObject({ dueDate: '2026-03-31', recurrenceAnchor: '2026-01-31' })
    expect(followUp(moved).regularDates).toBeUndefined()
  })
  it('moved once, a weekly task returns to its weekday, also from its very first occurrence', () => {
    const monday = task({ recurrence: 'weekly', plannedDate: '2026-02-02' })
    const later = edit(edit(monday, { plannedDate: '2026-02-03' }), { plannedDate: '2026-02-05', plannedStart: '10:00' })
    expect(followUp(later)).toMatchObject({ plannedDate: '2026-02-09' })
    expect(followUp(later).plannedStart).toBeUndefined()
    // moved past the next regular day: that one is not offered on top
    expect(followUp(edit(monday, { plannedDate: '2026-02-10' })).plannedDate).toBe('2026-02-16')
    // off the plan altogether
    expect(followUp(edit(monday, { plannedDate: undefined })).plannedDate).toBe('2026-02-09')
  })
  it('planning a task that has a deadline is for this time only; its usual lead time stays', () => {
    const t = task({ recurrence: 'weekly', dueDate: '2026-02-06', plannedDate: '2026-02-05' })
    expect(followUp(edit(t, { plannedDate: '2026-02-03' }))).toMatchObject({ dueDate: '2026-02-13', plannedDate: '2026-02-12' })
    const due = task({ recurrence: 'weekly', dueDate: '2026-02-06' })
    expect(followUp(edit(due, { plannedDate: '2026-02-03' })).plannedDate).toBeUndefined()
  })
  it('from now on: the new date sets the rhythm', () => {
    const monday = task({ recurrence: 'weekly', plannedDate: '2026-02-02', recurrenceAnchor: '2026-01-05' })
    expect(followUp(edit(monday, { plannedDate: '2026-02-05' }, true)).plannedDate).toBe('2026-02-12')
    const once = edit(monday, { plannedDate: '2026-02-05' })
    expect(followUp({ ...once, ...repeatFromHere(once) }).plannedDate).toBe('2026-02-12')
  })
  it('moving back to the regular date, or a first date, is no exception', () => {
    const t = monthly()
    expect(edit(edit(t, { dueDate: '2026-02-15' }), { dueDate: '2026-02-28' }).regularDates).toBeUndefined()
    const undated = task({ recurrence: 'weekly' })
    const dated = edit(undated, { plannedDate: '2026-02-04' })
    expect(dated.regularDates).toBeUndefined()
    expect(followUp(dated).plannedDate).toBe('2026-02-11')
  })
  it('a year half typed (0002, 0020, …) is no date of the series', () => {
    const typed = (t: Task, day: string) => ['0002', '0020', '0202', '2026'].reduce((x, y) => edit(x, { plannedDate: `${y}-${day}` }), t)
    const first = typed(task({ recurrence: 'weekly' }), '02-04')
    expect(first.regularDates).toBeUndefined()
    expect(followUp(first)).toMatchObject({ plannedDate: '2026-02-11', recurrenceAnchor: '2026-02-04' })
    // typed over a real date it is a move like any other
    expect(followUp(typed(task({ recurrence: 'weekly', plannedDate: '2026-02-02' }), '02-04')).plannedDate).toBe('2026-02-09')
  })
  it('a series stored with such a date goes by its real one', () => {
    const stored = task({ recurrence: 'weekly', plannedDate: '2026-02-04', recurrenceAnchor: '0002-02-04', regularDates: { plannedDate: '0002-02-04' } })
    expect(movedOnce(stored)).toBe(false)
    expect(followUp(stored)).toMatchObject({ plannedDate: '2026-02-11', recurrenceAnchor: '2026-02-04' })
    expect(followUp(edit(stored, { plannedDate: '2026-02-05' })).plannedDate).toBe('2026-02-11')
  })
  it('another recurrence starts from the current date', () => {
    const weekly = edit(monthly(), { recurrence: 'weekly' })
    expect(followUp(weekly).dueDate).toBe('2026-03-07')
    expect(edit(monthly(), { recurrence: undefined })).toMatchObject({ recurrenceAnchor: undefined, regularDates: undefined })
  })
  it('without any date the follow-up is planned for the next occurrence', () => {
    const next = followUp(task({ recurrence: 'weekly', status: 'next' }))
    expect(next).toMatchObject({ status: 'next', plannedDate: '2026-02-09' })
    expect(followUp(next).plannedDate).toBe('2026-02-16')
  })
  it('two devices completing the same task create the same record', () => {
    const t = monthly()
    expect(followUp(t).id).toBe(followUp(t).id)
    expect(followUp(t).id).not.toBe(followUp({ ...t, dueDate: '2026-05-31' }).id)
    expect(followUp(t).id).not.toBe(followUp({ ...t, id: 'other' }).id)
    expect(followUp(followUp(t)).id).toHaveLength(followUp(t).id.length)
  })
  it('completing again keeps an occurrence edited meanwhile, without a second one', () => {
    const t = monthly()
    const done = completeWithRecurrence([t], t).map((x) => (x.id === t.id ? x : { ...x, title: 'bearbeitet', updatedAt: '2026-02-02T10:00:00.000Z' }))
    const reopened = uncomplete(done, done[0])
    const again = completeWithRecurrence(reopened, reopened.find((x) => x.id === t.id)!)
    expect(again.map((x) => x.title)).toEqual(['Aufgabe', 'bearbeitet'])
  })
  it('completing again on a later day keeps the open follow-up instead of adding one', () => {
    const t = task({ recurrence: 'weekly', plannedDate: '2026-02-02' })
    const edited = completeWithRecurrence([t], t).map((x) => (x.id === t.id ? x : { ...x, title: 'bearbeitet', updatedAt: '2026-02-02T10:00:00.000Z' }))
    const again = (tasks: Task[]) => {
      vi.setSystemTime(new Date('2026-02-10T09:00:00'))
      const reopened = uncomplete(tasks, tasks.find((x) => x.id === t.id)!)
      return completeWithRecurrence(reopened, reopened.find((x) => x.id === t.id)!).filter((x) => x.status !== 'done')
    }
    expect(again(edited).map((x) => x.plannedDate)).toEqual(['2026-02-09'])
    // the same when the follow-up is done and its own follow-up is open
    vi.setSystemTime(new Date('2026-02-02T09:00:00'))
    const later = completeWithRecurrence(edited, edited.find((x) => x.id !== t.id)!)
    expect(again(later).map((x) => x.plannedDate)).toEqual(['2026-02-16'])
  })
  it('a follow-up that only lost its place as next action still goes when the completion is undone', () => {
    const t = task({ recurrence: 'weekly', plannedDate: '2026-02-02', projectId: 'p', status: 'next' })
    const other = task({ projectId: 'p' })
    const done = completeWithRecurrence([t, other], t)
    vi.setSystemTime(new Date('2026-02-02T09:05:00'))
    const chosen = withSingleNext(done.map((x) => (x.id === other.id ? { ...x, status: 'next' as const } : x)), other.id, 'p')
    expect(uncomplete(chosen, chosen.find((x) => x.id === t.id)!).map((x) => x.id)).toEqual([t.id, other.id])
  })
})
