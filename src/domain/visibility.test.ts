import { describe, expect, it } from 'vitest'
import type { CalendarEvent, PlanBlock, Project, Task } from './types'
import { DEFAULT_SETTINGS } from './types'
import { dayCapacity } from './selectors'
import { asChores, maskEvent, pickableProjects, visibleData } from './visibility'

const stamp = '2026-10-01T08:00:00.000Z'
const DAY = '2026-10-26'
const project = (id: string, over: Partial<Project> = {}): Project => ({ id, name: `Name ${id}`, status: 'active', color: 'sage', createdAt: stamp, updatedAt: stamp, ...over })
const task = (over: Partial<Task>): Task => ({ id: 't', title: 'Secret task', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 0, createdAt: stamp, updatedAt: stamp, ...over })
const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({ id: 'e', title: 'Secret meeting', date: DAY, start: '09:00', end: '10:00', kind: 'online', source: 'manual', ...over })
const projects = [project('work'), project('home', { private: true })]
const show = (hidePrivate: boolean, data: { tasks?: Task[]; events?: CalendarEvent[]; blocks?: PlanBlock[] }) =>
  visibleData({ projects, tasks: [], events: [], blocks: [], ...data }, { hidePrivate, maskTitle: 'Busy' })

describe('what counts as private', () => {
  // [flagged itself, project, private?]
  const table: [boolean | undefined, string | null, boolean][] = [
    [undefined, null, false],
    [undefined, 'work', false],
    [undefined, 'home', true],
    [false, null, false],
    [false, 'work', false],
    [false, 'home', true],
    [true, null, true],
    [true, 'work', true],
    [true, 'home', true],
    [undefined, 'unknown', false],
  ]
  for (const hidePrivate of [true, false]) {
    it.each(table)(`${hidePrivate ? 'hiding' : 'showing'}: flag %s, project %s`, (flag, projectId, isPrivate) => {
      const out = show(hidePrivate, { tasks: [task({ private: flag, projectId })], events: [event({ private: flag, projectId })] })
      const hidden = hidePrivate && isPrivate
      expect(out.tasks).toHaveLength(hidden ? 0 : 1)
      // a meeting is never removed: its time is taken
      expect(out.events).toHaveLength(1)
      expect(out.events[0].title).toBe(hidden ? 'Busy' : 'Secret meeting')
      expect(!!out.events[0].masked).toBe(hidden)
    })
    it(`${hidePrivate ? 'hiding' : 'showing'}: projects and blocks`, () => {
      const block = (projectId: string | null): PlanBlock => ({ id: `b-${projectId}`, date: DAY, projectId, size: 0.5 })
      const out = show(hidePrivate, { blocks: [block(null), block('work'), block('home')] })
      expect(out.projects.map((p) => p.id)).toEqual(hidePrivate ? ['work'] : ['work', 'home'])
      expect(out.blocks.map((b) => b.projectId)).toEqual(hidePrivate ? [null, 'work'] : [null, 'work', 'home'])
    })
  }
})

describe('masked meetings', () => {
  it('keep when they are and nothing else, whatever fields a meeting has', () => {
    const full = { ...event({ kind: 'coaching', projectId: 'home', location: 'Praxis', joinUrl: 'https://zoom.us/j/1', seriesId: 'S', externalId: 'X' }), notes: 'Diagnosis' }
    const text = JSON.stringify({ ...maskEvent(full, 'Busy'), cost: undefined })
    for (const secret of ['Secret', 'coaching', 'home', 'Praxis', 'zoom', '"S"', '"X"', 'Diagnosis']) expect(text).not.toContain(secret)
    expect(maskEvent(full, 'Busy')).toMatchObject({ date: DAY, start: '09:00', end: '10:00', kind: 'other', projectId: null })
  })

  it.each([
    ['a workshop, half a day at least', event({ kind: 'workshop', private: true }), []],
    ['a full-day workshop', event({ kind: 'workshop', private: true, start: '09:00', end: '17:00' }), []],
    ['a meeting inside its project’s block', event({ private: true, projectId: 'work' }), [{ id: 'b', date: DAY, projectId: 'work', size: 0.5 } as PlanBlock]],
    ['a free all-day entry', event({ private: true, allDay: true, availability: 'free' }), []],
  ])('cost the day the same as before: %s', (_, e, blocks) => {
    const capacity = (hide: boolean) => dayCapacity(DAY, DEFAULT_SETTINGS, show(hide, { events: [e] }).events, blocks, [])
    expect(capacity(true)).toEqual(capacity(false))
  })
})

describe('project pickers', () => {
  const all = [project('b'), project('a'), project('home', { private: true }), project('idea', { status: 'someday' }), project('old', { status: 'archived', private: true })]
  const ids = (current: string | null, hide: boolean) => pickableProjects(all, current, hide).map((x) => (x.masked ? `(${x.project.id})` : x.project.id))
  it('offer active and planned projects, the current one in any case', () => {
    expect(ids(null, false)).toEqual(['a', 'b', 'home'])
    expect(ids('idea', false)).toEqual(['a', 'b', 'home', 'idea'])
  })
  it('leave private ones out while hiding, except the current one, which is masked', () => {
    expect(ids('a', true)).toEqual(['a', 'b'])
    expect(ids('home', true)).toEqual(['a', 'b', '(home)'])
    expect(ids('old', true)).toEqual(['a', 'b', '(old)'])
  })
})

describe('tasks of a project that does not exist', () => {
  it('are chores and keep their status', () => {
    const all = [task({ id: 'lost', projectId: 'gone', status: 'next' }), task({ id: 'kept', projectId: 'work' })]
    expect(asChores(all, projects)).toEqual([{ ...all[0], projectId: null }, all[1]])
  })
})
