import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STAY_MS, isTicked, tick, useTicked, withTicked } from './ticking'
import { useStore } from './useStore'

const listed = () => withTicked(useStore.getState().tasks, useTicked.getState().was)
const byId = (id: string) => listed().find((t) => t.id === id)

beforeEach(() => {
  vi.useFakeTimers()
  useTicked.setState({ was: {} })
  useStore.setState({ tasks: [], projects: [], lastDeletion: null, deletionBefore: null })
})

describe('ticking off', () => {
  it('counts at once, but the lists keep the action in its place until a moment after the last tick', () => {
    const { addTask } = useStore.getState()
    const [a, b] = [addTask({ title: 'a', status: 'next' }), addTask({ title: 'b', status: 'todo' })]
    tick(a.id, true)
    expect(useStore.getState().tasks.find((t) => t.id === a.id)?.status).toBe('done')
    expect(byId(a.id)).toMatchObject({ status: 'next', ticked: true })
    vi.advanceTimersByTime(STAY_MS - 100)
    tick(b.id, true)
    vi.advanceTimersByTime(STAY_MS - 100)
    expect(byId(a.id)?.ticked).toBe(true)
    vi.advanceTimersByTime(200)
    expect(listed().map((t) => [t.status, t.ticked])).toEqual([['done', undefined], ['done', undefined]])
  })

  it('tapped again it is as before, also one that repeats', () => {
    const a = useStore.getState().addTask({ title: 'a', status: 'next', recurrence: 'daily', plannedDate: '2026-10-19' })
    tick(a.id, true)
    expect(listed()).toHaveLength(1) // the next one comes when this one has gone
    expect(useStore.getState().tasks).toHaveLength(2)
    tick(a.id, false)
    expect(isTicked(byId(a.id)!)).toBe(false)
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().lastDeletion).toBeNull()
  })
})

describe('undo of ticks and moves', () => {
  it('takes back the last one and then reaches the deletion before it', () => {
    const s = useStore.getState()
    const [gone, a] = [s.addTask({ title: 'gone' }), s.addTask({ title: 'a', status: 'waiting', plannedDate: '2026-10-19', plannedStart: '09:00' })]
    s.deleteTask(gone.id)
    s.rescheduleTasks([a.id], '2026-10-20')
    s.completeTask(a.id)
    s.undoDeletion()
    expect(useStore.getState().tasks.find((t) => t.id === a.id)?.status).toBe('waiting')
    s.undoDeletion()
    expect(useStore.getState().tasks.map((t) => t.title).sort()).toEqual(['a', 'gone'])
  })

  it('brings day and time back, unless it was planned differently since', () => {
    const s = useStore.getState()
    const a = s.addTask({ title: 'a', plannedDate: '2026-10-19', plannedStart: '09:00' })
    const now = () => useStore.getState().tasks[0]
    s.rescheduleTasks([a.id], undefined)
    expect(useStore.getState().lastDeletion?.kind).toBe('unplanned')
    s.undoDeletion()
    expect(now()).toMatchObject({ plannedDate: '2026-10-19', plannedStart: '09:00' })
    s.scheduleTask(a.id, '2026-10-21')
    s.updateTask(a.id, { plannedDate: '2026-10-25' })
    s.undoDeletion()
    expect(now().plannedDate).toBe('2026-10-25')
  })

  it('leaves another next action chosen since', () => {
    const s = useStore.getState()
    const p = s.addProject({ name: 'p' })
    const nx = s.addTask({ title: 'nx', projectId: p.id, status: 'next' })
    const td = s.addTask({ title: 'td', projectId: p.id, status: 'todo' })
    s.completeTask(nx.id)
    s.setTaskStatus(td.id, 'next')
    s.undoDeletion()
    expect(useStore.getState().tasks.map((t) => [t.title, t.status])).toEqual([['nx', 'todo'], ['td', 'next']])
  })
})
