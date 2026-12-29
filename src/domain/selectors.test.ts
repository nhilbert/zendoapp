import { describe, expect, it } from 'vitest'
import type { CalendarEvent, PlanBlock, Project, Settings, Task } from './types'
import { DEFAULT_SETTINGS } from './types'
import { candidatesForDay, dayCapacity, dayLoad, isOverplanned, leftoverTasks, sortForDay, upcomingMeetings, visibleBlocks } from './selectors'
import { maskEvent } from './visibility'
import { isHHMM, isISODate, nextOccurrence } from './dates'

const settings: Settings = { ...DEFAULT_SETTINGS, workdayStart: '08:00', workdayEnd: '18:00', dayCapacityHours: 8 }
const ev = (p: Partial<CalendarEvent>): CalendarEvent => ({ id: 'x', title: 't', date: '2026-10-20', start: '09:00', end: '10:00', kind: 'online', source: 'manual', ...p })
const DATE = '2026-10-20' // a Tuesday

describe('dayCapacity', () => {
  it('counts ordinary meetings by duration', () => {
    const c = dayCapacity(DATE, settings, [ev({ start: '09:00', end: '10:30' })], [], [])
    expect(c.meetingMinutes).toBe(90)
    expect(c.freeMinutes).toBe(600 - 90)
    expect(c.fullDay).toBe(false)
  })
  it('ignores events shown as free', () => {
    const c = dayCapacity(DATE, settings, [ev({ availability: 'free', allDay: true }), ev({ availability: 'free', start: '09:00', end: '12:00' })], [], [])
    expect(c.meetingMinutes).toBe(0)
    expect(c.fullDay).toBe(false)
  })
  it('a short workshop costs at least half a day', () => {
    const c = dayCapacity(DATE, settings, [ev({ kind: 'workshop', start: '09:00', end: '12:00' })], [], [])
    expect(c.meetingMinutes).toBe(300)
    expect(c.fullDay).toBe(false)
  })
  it('a long workshop or an all-day busy event blocks the whole day', () => {
    const a = dayCapacity(DATE, settings, [ev({ kind: 'workshop', start: '09:00', end: '15:00' })], [], [])
    expect(a.fullDay).toBe(true)
    expect(a.freeMinutes).toBe(0)
    const b = dayCapacity(DATE, settings, [ev({ allDay: true, availability: 'oof' })], [], [])
    expect(b.fullDay).toBe(true)
    expect(b.freeMinutes).toBe(0)
  })
  it('plan blocks reduce free time', () => {
    const c = dayCapacity(DATE, settings, [], [{ id: 'b', date: DATE, projectId: null, size: 0.5 }], [])
    expect(c.blockMinutes).toBe(240)
    expect(c.freeMinutes).toBe(360)
  })
})

describe('overlapping meetings', () => {
  const at = (start: string, end: string, projectId: string | null = null, p: Partial<CalendarEvent> = {}) => ev({ start, end, projectId, ...p })
  const cap = (events: CalendarEvent[]) => dayCapacity(DATE, settings, events, [], [])
  it('minutes shared by two meetings count once', () => {
    expect(cap([at('09:00', '10:00'), at('09:30', '10:30')]).meetingMinutes).toBe(90)
    expect(cap([at('09:00', '12:00'), at('10:00', '11:00')]).meetingMinutes).toBe(180)
    expect(cap([at('09:00', '10:00'), at('10:00', '11:00')]).meetingMinutes).toBe(120)
  })
  it('shared minutes belong to the project of the meeting that starts first', () => {
    const c = cap([at('09:30', '10:30', 'b'), at('09:00', '10:00', 'a'), at('09:15', '09:45', 'c')])
    expect(c.meetingsByProject).toEqual([
      { projectId: 'a', minutes: 60 },
      { projectId: 'b', minutes: 30 },
    ])
  })
  it('a free meeting shares nothing, and minutes outside the budget window neither', () => {
    expect(cap([at('09:00', '10:00', null, { availability: 'free' }), at('09:30', '10:30')]).meetingMinutes).toBe(60)
    expect(cap([at('06:00', '08:00'), at('06:30', '09:00')]).meetingMinutes).toBe(120)
  })
  it('a short workshop still costs half a day, plus what a meeting adds outside of it', () => {
    const w = { kind: 'workshop' as const }
    expect(cap([at('09:00', '11:00', null, w), at('10:00', '11:00')]).meetingMinutes).toBe(300)
    expect(cap([at('09:00', '11:00', null, w), at('10:30', '12:00')]).meetingMinutes).toBe(360)
    expect(cap([at('08:30', '09:30'), at('09:00', '11:00', null, w)]).meetingMinutes).toBe(330)
    expect(cap([at('08:30', '09:30'), at('09:00', '15:00', null, w)]).fullDay).toBe(true)
  })
})

describe('nextOccurrence', () => {
  it('handles month ends and quarters', () => {
    expect(nextOccurrence('2026-01-31', 'monthly')).toBe('2026-02-28')
    expect(nextOccurrence('2026-10-31', 'quarterly')).toBe('2027-01-31')
    expect(nextOccurrence('2026-10-19', 'biweekly')).toBe('2026-11-02')
    expect(nextOccurrence('2028-02-29', 'yearly')).toBe('2029-02-28')
  })
})

describe('budget window', () => {
  it('ignores evening events and clips events that cross the window edge', () => {
    const evening = dayCapacity(DATE, settings, [ev({ start: '19:30', end: '22:00' })], [], [])
    expect(evening.meetingMinutes).toBe(0)
    const crossing = dayCapacity(DATE, settings, [ev({ start: '17:00', end: '20:00' })], [], [])
    expect(crossing.meetingMinutes).toBe(120)
    const early = dayCapacity(DATE, { ...settings, budgetStart: '09:00' }, [ev({ start: '08:00', end: '10:00' })], [], [])
    expect(early.meetingMinutes).toBe(60)
  })
  it('private events still count', () => {
    const c = dayCapacity(DATE, settings, [ev({ start: '08:00', end: '08:45', private: true })], [], [])
    expect(c.meetingMinutes).toBe(45)
  })
})

describe('blocks absorb their project meetings', () => {
  const block = (projectId: string | null, size: 0.25 | 0.5 | 0.75 | 1) => ({ id: `b-${projectId}-${size}`, date: DATE, projectId, size })
  it('½ day + 1 h project meeting costs 4 h', () => {
    const c = dayCapacity(DATE, settings, [ev({ projectId: 'p1', start: '10:00', end: '11:00' })], [block('p1', 0.5)], [])
    expect(c.blockMinutes).toBe(240)
    expect(c.uncoveredMeetingMinutes).toBe(0)
    expect(c.absorbedMinutes).toBe(60)
    expect(c.freeMinutes).toBe(600 - 240)
    expect(c.meetingMinutes).toBe(60) // Today still sees the meeting
  })
  it('¼ day + 3 × 1 h project meetings costs 3 h', () => {
    const evs = [ev({ projectId: 'p1', start: '09:00', end: '10:00' }), ev({ projectId: 'p1', start: '11:00', end: '12:00' }), ev({ projectId: 'p1', start: '14:00', end: '15:00' })]
    const c = dayCapacity(DATE, settings, evs, [block('p1', 0.25)], [])
    expect(c.blockMinutes).toBe(180)
    expect(c.blocks[0]).toMatchObject({ minutes: 180, meetingMinutes: 120 })
    expect(c.freeMinutes).toBe(600 - 180)
  })
  it('meetings of other projects, unlinked meetings and chore blocks stay separate', () => {
    const evs = [ev({ projectId: 'p2', start: '09:00', end: '10:00' }), ev({ start: '13:00', end: '13:30' })]
    const c = dayCapacity(DATE, settings, evs, [block('p1', 0.5), block(null, 0.25)], [])
    expect(c.uncoveredMeetingMinutes).toBe(90)
    expect(c.blockMinutes).toBe(240 + 120)
    expect(c.absorbedMinutes).toBe(0)
    expect(c.freeMinutes).toBe(600 - 90 - 360)
  })
})

describe('anchored recurrence (no drift)', () => {
  it('returns to the 31st after February and handles quarters', async () => {
    const { nextOccurrenceFrom } = await import('./dates')
    expect(nextOccurrenceFrom('2026-01-31', 'monthly', '2026-01-31')).toBe('2026-02-28')
    expect(nextOccurrenceFrom('2026-01-31', 'monthly', '2026-02-28')).toBe('2026-03-31')
    expect(nextOccurrenceFrom('2026-10-31', 'quarterly', '2027-01-31')).toBe('2027-04-30')
    expect(nextOccurrenceFrom('2026-10-31', 'quarterly', '2027-04-30')).toBe('2027-07-31')
    expect(nextOccurrenceFrom('2026-10-19', 'weekly', '2026-11-30')).toBe('2026-12-07')
  })
  it('tolerates malformed settings times', () => {
    const c = dayCapacity(DATE, { ...settings, workdayStart: '', budgetEnd: 'x' as never }, [ev({ start: '09:00', end: '10:00' })], [], [])
    expect(Number.isNaN(c.freeMinutes)).toBe(false)
    expect(c.workMinutes).toBe(600)
  })
})

describe('leftoverTasks (rollover)', () => {
  const task = (p: Partial<Task>): Task => ({ id: p.id ?? 'x', title: 't', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '', updatedAt: '', ...p })
  it('offers open tasks planned for earlier days, oldest plan first', () => {
    const tasks = [
      task({ id: 'yesterday', plannedDate: '2026-10-19' }),
      task({ id: 'older', plannedDate: '2026-10-16' }),
      task({ id: 'today', plannedDate: '2026-10-20' }),
      task({ id: 'done', plannedDate: '2026-10-19', status: 'done' }),
      task({ id: 'someday', plannedDate: '2026-10-19', status: 'someday' }),
      task({ id: 'unplanned' }),
    ]
    expect(leftoverTasks(tasks, '2026-10-20').map((t) => t.id)).toEqual(['older', 'yesterday'])
  })
  it('puts high priority first and low last, whatever the day they were planned for', () => {
    const tasks = [
      task({ id: 'low', plannedDate: '2026-10-15', priority: 'low' }),
      task({ id: 'normal', plannedDate: '2026-10-16' }),
      task({ id: 'high', plannedDate: '2026-10-19', priority: 'high' }),
    ]
    expect(leftoverTasks(tasks, '2026-10-20').map((t) => t.id)).toEqual(['high', 'normal', 'low'])
  })
})

describe('day plan order', () => {
  const task = (p: Partial<Task>): Task => ({ id: p.id ?? 'x', title: 't', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '', updatedAt: '', ...p })
  it('sortForDay: by priority, done last, ties in the default order (status, then manual order)', () => {
    const tasks = [
      task({ id: 'low', priority: 'low', status: 'next' }),
      task({ id: 'done-high', priority: 'high', status: 'done' }),
      task({ id: 'normal-2', order: 2 }),
      task({ id: 'normal-1', order: 1 }),
      task({ id: 'normal-next', order: 5, status: 'next' }),
      task({ id: 'high', priority: 'high', order: 9 }),
    ]
    expect(tasks.sort(sortForDay).map((t) => t.id)).toEqual(['high', 'normal-next', 'normal-1', 'normal-2', 'low', 'done-high'])
  })
  it('candidatesForDay lists each group by priority and keeps exact ties stable', () => {
    const tasks = [
      task({ id: 'late-normal', dueDate: '2026-10-10' }),
      task({ id: 'late-high', dueDate: '2026-10-12', priority: 'high' }),
      task({ id: 'chore-low', status: 'next', priority: 'low' }),
      task({ id: 'chore-a', status: 'next' }),
      task({ id: 'chore-b', status: 'next' }),
      task({ id: 'chore-high', status: 'next', priority: 'high' }),
    ]
    const c = candidatesForDay('2026-10-20', tasks, [], [])
    expect(c.overdue.map((t) => t.id)).toEqual(['late-high', 'late-normal'])
    expect(c.chores.map((t) => t.id)).toEqual(['chore-high', 'chore-a', 'chore-b', 'chore-low'])
  })
})

// Regressions from the code review (numbers refer to its findings).
describe('selector review regressions', () => {
  const task = (p: Partial<Task>): Task => ({ id: p.id ?? 'x', title: 't', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '', updatedAt: '', ...p })
  const project = (p: Partial<Project>): Project => ({ id: 'p', name: 'P', status: 'active', color: 'sage', createdAt: '', updatedAt: '', ...p })

  it('#15 candidatesForDay leaves excluded tasks (the leftovers) out of every group', () => {
    const tasks = [
      task({ id: 'late', dueDate: '2026-10-19', plannedDate: '2026-10-19' }),
      task({ id: 'due', dueDate: '2026-10-20', plannedDate: '2026-10-19' }),
      task({ id: 'next', projectId: 'p', status: 'next', plannedDate: '2026-10-19' }),
      task({ id: 'chore', status: 'next', plannedDate: '2026-10-19' }),
      task({ id: 'other', dueDate: '2026-10-18' }),
    ]
    const blocks: PlanBlock[] = [{ id: 'b', date: '2026-10-20', projectId: 'p', size: 0.5 }]
    const all = candidatesForDay(DATE, tasks, blocks, [project({})])
    expect(all.overdue.map((t) => t.id)).toEqual(['late', 'other'])
    expect(all.fromBlocks.map((b) => b.task?.id)).toEqual(['next'])
    const c = candidatesForDay(DATE, tasks, blocks, [project({})], new Set(['late', 'due', 'next', 'chore']))
    expect(c.overdue.map((t) => t.id)).toEqual(['other'])
    expect(c.due).toEqual([])
    expect(c.fromBlocks).toEqual([])
    expect(c.chores).toEqual([])
  })

  it('candidatesForDay makes no placeholder for a chore block: its candidates are the chores themselves', () => {
    const tasks = [task({ id: 'chore', status: 'next' }), task({ id: 'next', projectId: 'p', status: 'next' })]
    const blocks: PlanBlock[] = [
      { id: 'c', date: '2026-10-20', projectId: null, size: 0.5 },
      { id: 'b', date: '2026-10-20', projectId: 'p', size: 0.5 },
    ]
    const c = candidatesForDay(DATE, tasks, blocks, [project({})])
    expect(c.fromBlocks.map((b) => [b.project.id, b.task?.id])).toEqual([['p', 'next']])
    expect(c.chores.map((t) => t.id)).toEqual(['chore'])
  })

  it('candidatesForDay offers a project once per day, and not again when it is due or waits for a later day', () => {
    const blocks: PlanBlock[] = [
      { id: 'b1', date: '2026-10-20', projectId: 'p', size: 0.5 },
      { id: 'b2', date: '2026-10-20', projectId: 'p', size: 0.5 },
    ]
    const twice = candidatesForDay(DATE, [task({ id: 'next', projectId: 'p', status: 'next' })], blocks, [project({})])
    expect(twice.fromBlocks.map((b) => b.task?.id)).toEqual(['next'])
    expect(candidatesForDay(DATE, [], blocks, [project({})]).fromBlocks.map((b) => b.project.id)).toEqual(['p'])

    const due = candidatesForDay(DATE, [task({ id: 'next', projectId: 'p', status: 'next', dueDate: '2026-10-20' })], blocks, [project({})])
    expect(due.due.map((t) => t.id)).toEqual(['next'])
    expect(due.fromBlocks).toEqual([])

    const later = candidatesForDay(DATE, [task({ id: 'next', projectId: 'p', status: 'next', plannedDate: '2026-10-26' })], blocks, [project({})])
    expect(later.fromBlocks).toEqual([])
  })

  it('candidatesForDay does not call a next action missing that is only hidden', () => {
    const blocks: PlanBlock[] = [{ id: 'b', date: DATE, projectId: 'p', size: 0.5 }]
    const hidden = task({ id: 'next', projectId: 'p', status: 'next', private: true })
    expect(candidatesForDay(DATE, [], blocks, [project({})], new Set(), [hidden]).fromBlocks).toEqual([])
    expect(candidatesForDay(DATE, [], blocks, [project({})], new Set(), [{ ...hidden, status: 'done' }]).fromBlocks).toHaveLength(1)
  })

  it('candidatesForDay does not offer a chore planned for a later day, but keeps its deadline', () => {
    const tasks = [
      task({ id: 'later', status: 'next', plannedDate: '2026-10-26' }),
      task({ id: 'undated', status: 'next' }),
      task({ id: 'laterButDue', status: 'next', plannedDate: '2026-10-26', dueDate: '2026-10-20' }),
    ]
    const c = candidatesForDay(DATE, tasks, [], [])
    expect(c.chores.map((t) => t.id)).toEqual(['undated'])
    expect(c.due.map((t) => t.id)).toEqual(['laterButDue'])
  })

  it('#15 dayCapacity reports meeting cost per project, workshop minimum included', () => {
    const c = dayCapacity(DATE, settings, [ev({ id: 'w', kind: 'workshop', start: '09:00', end: '11:00', projectId: 'a' }), ev({ id: 'm', start: '14:00', end: '15:00' })], [], [])
    expect(c.meetingsByProject).toEqual([
      { projectId: 'a', minutes: 300 },
      { projectId: null, minutes: 60 },
    ])
    expect(c.meetingsByProject.reduce((sum, m) => sum + m.minutes, 0)).toBe(c.meetingMinutes)
  })

  it('#8 visibleBlocks leaves out archived projects always and private ones only while hiding', () => {
    const projects = [project({ id: 'old', status: 'archived' }), project({ id: 'priv', private: true }), project({ id: 'p' })]
    const blocks: PlanBlock[] = ['old', 'priv', 'p', null, 'deleted'].map((projectId, i) => ({ id: String(i), date: DATE, projectId, size: 0.25 }))
    expect(visibleBlocks(blocks, projects, false).map((b) => b.projectId)).toEqual(['priv', 'p', null, 'deleted'])
    expect(visibleBlocks(blocks, projects, true).map((b) => b.projectId)).toEqual(['p', null, 'deleted'])
  })

  it('#7 isOverplanned is the one rule for "more planned than working time"', () => {
    const at = (end: string, size: 0.25 | 0.5 | 0.75 | 1) => dayCapacity(DATE, settings, [ev({ start: '09:00', end })], [{ id: 'b', date: DATE, projectId: null, size }], [])
    expect(isOverplanned(at('11:00', 1))).toBe(false) // 120 + 480 = 600
    expect(isOverplanned(at('11:10', 1))).toBe(true) // 130 + 480 = 610
    expect(isOverplanned(dayCapacity('2026-10-24', settings, [ev({ date: '2026-10-24', start: '09:00', end: '18:00' })], [], []))).toBe(false) // Saturday
  })

  it('#13 the shared validators reject impossible dates and times', () => {
    expect(isISODate('2026-02-28')).toBe(true)
    expect(isISODate('2028-02-29')).toBe(true)
    expect(isISODate('2026-02-31')).toBe(false)
    expect(isISODate('2026-13-01')).toBe(false)
    expect(isISODate('2026-1-01')).toBe(false)
    expect(isHHMM('23:59')).toBe(true)
    expect(isHHMM('99:99')).toBe(false)
  })
})

describe('upcomingMeetings', () => {
  it("lists a project's meetings from now on in time order, today's only until they end", () => {
    const events = [
      ev({ id: 'later', projectId: 'p', date: '2026-10-22', start: '09:00' }),
      ev({ id: 'ended', projectId: 'p', date: DATE, start: '08:00', end: '09:00' }),
      ev({ id: 'running', projectId: 'p', date: DATE, start: '09:30', end: '11:00' }),
      ev({ id: 'allDay', projectId: 'p', date: '2026-10-22', allDay: true, start: '00:00', end: '23:59' }),
      ev({ id: 'past', projectId: 'p', date: '2026-10-19' }),
      ev({ id: 'other', projectId: 'q', date: '2026-10-21' }),
      ev({ id: 'none', date: '2026-10-21' }),
    ]
    expect(upcomingMeetings(events, 'p', DATE, '10:00').map((e) => e.id)).toEqual(['running', 'allDay', 'later'])
    expect(upcomingMeetings(events, null, DATE, '10:00').map((e) => e.id)).toEqual(['none'])
  })
})

describe('dayLoad: what is left of the day', () => {
  const task = (p: Partial<Task>): Task => ({ id: p.id ?? 'x', title: 't', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '', updatedAt: '', plannedDate: DATE, ...p })
  const load = (now: string, events: CalendarEvent[] = [], tasks: Task[] = [], date = DATE) => dayLoad(date, { today: DATE, now }, settings, events, tasks)
  const meetings = [ev({ start: '09:00', end: '10:00' }), ev({ start: '14:00', end: '16:00' })]

  it('another day, or today before work, counts whole', () => {
    expect(load('15:00', meetings.map((e) => ({ ...e, date: '2026-10-21' })), [task({ plannedDate: '2026-10-21', estimateMinutes: 60 })], '2026-10-21')).toEqual({ meetings: 180, planned: 60, free: 360, over: 0 })
    expect(load('06:30', meetings, [task({ estimateMinutes: 60 })])).toEqual({ meetings: 180, planned: 60, free: 360, over: 0 })
  })
  it('today counts from now: past meetings are gone, a running one counts for its rest', () => {
    expect(load('12:00', meetings)).toEqual({ meetings: 120, planned: 0, free: 240, over: 0 })
    expect(load('15:00', meetings)).toEqual({ meetings: 60, planned: 0, free: 120, over: 0 })
    expect(load('19:30', meetings)).toEqual({ meetings: 0, planned: 0, free: 0, over: 0 })
  })
  it('ticking off gives back no more than what is left of the day', () => {
    const open = task({ estimateMinutes: 240 })
    expect(load('16:00', [], [open])).toEqual({ meetings: 0, planned: 240, free: 0, over: 120 })
    expect(load('16:00', [], [{ ...open, status: 'done' }])).toEqual({ meetings: 0, planned: 0, free: 120, over: 0 })
  })
  it('time never appears by a meeting or workshop ending', () => {
    const day = [ev({ kind: 'workshop', start: '09:00', end: '10:00' }), ev({ start: '09:30', end: '12:00' }), ev({ kind: 'workshop', start: '12:30', end: '13:00' })]
    let last = Infinity
    for (let m = 6 * 60; m <= 20 * 60; m += 5) {
      const { free } = load(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, day)
      expect(free).toBeLessThanOrEqual(last)
      last = free
    }
  })
  it('what a short workshop takes beyond its own time never makes the day too full', () => {
    const workshop = [ev({ kind: 'workshop', start: '15:00', end: '17:00' })]
    expect(load('08:00', workshop)).toEqual({ meetings: 300, planned: 0, free: 300, over: 0 })
    expect(load('14:00', workshop)).toEqual({ meetings: 240, planned: 0, free: 0, over: 0 })
    expect(load('15:00', workshop)).toEqual({ meetings: 180, planned: 0, free: 0, over: 0 })
    expect(load('17:00', workshop)).toEqual({ meetings: 60, planned: 0, free: 0, over: 0 })
    expect(load('18:10', workshop)).toEqual({ meetings: 0, planned: 0, free: 0, over: 0 })
    // only what really has to be done counts as too much
    expect(load('15:00', workshop, [task({ estimateMinutes: 60 })])).toMatchObject({ free: 0, over: 0 })
    expect(load('15:00', workshop, [task({ estimateMinutes: 90 })])).toMatchObject({ free: 0, over: 30 })
  })
  it('a masked private meeting costs the same', () => {
    const workshop = ev({ kind: 'workshop', start: '09:00', end: '10:00', private: true })
    for (const now of ['07:00', '09:30', '11:00']) expect(load(now, [maskEvent(workshop, 'privat')])).toEqual(load(now, [workshop]))
  })
  it('a fully booked day has nothing free; a day off is never too full', () => {
    expect(load('10:00', [ev({ allDay: true })])).toMatchObject({ free: 0, over: 0 })
    expect(load('10:00', [], [task({ plannedDate: '2026-10-24', estimateMinutes: 60 })], '2026-10-24')).toMatchObject({ planned: 60, free: 0, over: 0 })
  })
})

describe('DAY-11 candidate groups', () => {
  const task = (p: Partial<Task>): Task => ({ id: 'x', title: 't', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: '', updatedAt: '', ...p })
  it.each(['overdue', 'due', 'chores'] as const)('%s uses priority, then status and manual order, and excludes done', (group) => {
    const extra = group === 'chores' ? { status: 'next' as const } : { dueDate: group === 'due' ? DATE : '2026-10-19' }
    const input = [
      task({ ...extra, id: 'low', priority: 'low' }),
      task({ ...extra, id: 'normal-2', order: 2 }),
      task({ ...extra, id: 'done', priority: 'high', status: 'done' }),
      task({ ...extra, id: 'normal-1', order: 1 }),
      task({ ...extra, id: 'high', priority: 'high' }),
      ...(group === 'chores' ? [] : [task({ ...extra, id: 'normal-next', status: 'next', order: 9 })]),
    ]
    expect(candidatesForDay(DATE, input, [], [])[group].map((t) => t.id)).toEqual(['high', ...(group === 'chores' ? [] : ['normal-next']), 'normal-1', 'normal-2', 'low'])
  })
  it('sorts block suggestions by task priority and manual order, with missing-action hints last', () => {
    const ids = ['missing', 'low', 'normal-2', 'normal-1', 'high']
    const projects: Project[] = ids.map((id) => ({ id, name: id, status: 'active', color: 'sage', createdAt: '', updatedAt: '' }))
    const blocks: PlanBlock[] = ids.map((id) => ({ id, projectId: id, date: DATE, size: 0.25 }))
    const tasks = ids.slice(1).map((id) => task({ id, projectId: id, status: 'next', priority: id === 'high' ? 'high' : id === 'low' ? 'low' : 'normal', order: id === 'normal-2' ? 2 : 1 }))
    expect(candidatesForDay(DATE, tasks, blocks, projects).fromBlocks.map((x) => x.project.id)).toEqual(['high', 'normal-1', 'normal-2', 'low', 'missing'])
  })
})
