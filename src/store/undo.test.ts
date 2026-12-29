import { beforeEach, describe, expect, it } from 'vitest'
import { addDaysISO, todayISO } from '@/domain/dates'
import { useStore } from './useStore'

const s = () => useStore.getState()
const data = () => {
  const { inbox, projects, tasks, events, blocks } = s()
  return { inbox, projects, tasks, events, blocks }
}
const event = (title: string, projectId: string | null = null) => s().addEvent({ title, date: todayISO(), start: '09:00', end: '10:00', kind: 'online', projectId })

beforeEach(() => s().clearAll())

describe('undoDeletion', () => {
  it('brings back an inbox item, a task, an event, a block at their places', () => {
    const items = ['a', 'b', 'c'].map((x) => s().addInboxItem(x))
    const task = s().addTask({ title: 'Aufgabe', status: 'next' })
    const ev = event('Termin')
    const block = s().addBlock(todayISO(), null, 0.5, 'Notiz')
    const before = data()
    for (const remove of [() => s().removeInboxItem(items[1].id), () => s().deleteTask(task.id), () => s().deleteEvent(ev.id), () => s().removeBlock(block.id)]) {
      remove()
      expect(data()).not.toEqual(before)
      s().undoDeletion()
      expect(data()).toEqual(before)
      expect(s().lastDeletion).toBeNull()
    }
  })

  it('brings back a project with its tasks, blocks and the links of its meetings', () => {
    const p = s().addProject({ name: 'Umbau', meetingSeries: ['serie'] })
    s().addTask({ title: 'Schritt', projectId: p.id, status: 'next' })
    s().addTask({ title: 'Routine' })
    s().addBlock(todayISO(), p.id)
    event('Jour fixe', p.id)
    event('anderes')
    const before = data()
    s().deleteProject(p.id)
    expect(s().tasks).toHaveLength(1)
    expect(s().lastDeletion).toMatchObject({ kind: 'project', label: 'Umbau' })
    s().undoDeletion()
    expect(data()).toEqual(before)
  })

  it('meetings of a private project stay private without it; undo gives each its own flag back', () => {
    const p = s().addProject({ name: 'Privates', private: true })
    const linked = event('Praxis', p.id)
    const flagged = event('Bank', p.id)
    s().updateEvent(flagged.id, { private: true })
    const open = event('Bahn', p.id)
    s().updateEvent(open.id, { private: false })
    const before = data()
    s().deleteProject(p.id)
    expect(s().events.map((e) => [e.projectId, e.private])).toEqual([[null, true], [null, true], [null, true]])
    s().undoDeletion()
    expect(data()).toEqual(before)
    // a flag set by hand after the deletion is the owner's
    s().deleteProject(p.id)
    s().updateEvent(linked.id, { private: false })
    s().undoDeletion()
    expect(s().events.map((e) => e.private)).toEqual([false, true, false])
  })

  it('meetings of a project that is not private keep their flag as it is', () => {
    const p = s().addProject({ name: 'Arbeit' })
    event('Jour fixe', p.id)
    s().deleteProject(p.id)
    expect(s().events[0].private).toBeFalsy()
    s().updateEvent(s().events[0].id, { private: true })
    s().undoDeletion()
    expect(s().events[0]).toMatchObject({ projectId: p.id, private: true })
  })

  it('leaves what changed since the deletion alone', () => {
    const p = s().addProject({ name: 'Alt' })
    const q = s().addProject({ name: 'Neu' })
    const ev = event('Jour fixe', p.id)
    const other = s().addTask({ title: 'Routine' })
    s().deleteProject(p.id)
    s().updateEvent(ev.id, { projectId: q.id })
    s().updateTask(other.id, { title: 'Routine 2' })
    s().undoDeletion()
    expect(s().events[0].projectId).toBe(q.id)
    expect(s().tasks[0].title).toBe('Routine 2')
    expect(s().projects.map((x) => x.name).sort()).toEqual(['Alt', 'Neu'])
  })

  it('does not overwrite a record that came back by itself, and keeps one next action', () => {
    const p = s().addProject({ name: 'P' })
    const first = s().addTask({ title: 'erste', projectId: p.id, status: 'next' })
    s().deleteTask(first.id)
    s().addTask({ title: 'zweite', projectId: p.id, status: 'next' })
    s().undoDeletion()
    expect(Object.fromEntries(s().tasks.map((t) => [t.title, t.status]))).toEqual({ erste: 'todo', zweite: 'next' })
    s().deleteTask(first.id)
    useStore.setState({ tasks: [...s().tasks, { ...first, title: 'anderswo geändert' }] })
    s().undoDeletion()
    expect(s().tasks.filter((t) => t.id === first.id).map((t) => t.title)).toEqual(['anderswo geändert'])
  })

  it('a task comes back as a chore, and a block not at all, when their project is gone', () => {
    const p = s().addProject({ name: 'P' })
    const task = s().addTask({ title: 'T', projectId: p.id })
    s().deleteTask(task.id)
    useStore.setState({ projects: [] })
    s().undoDeletion()
    expect(s().tasks).toMatchObject([{ title: 'T', projectId: null }])
    const block = s().addBlock(todayISO(), p.id)
    s().removeBlock(block.id)
    s().undoDeletion()
    expect(s().blocks).toEqual([])
  })

  it('brings back a goal between the current ones', () => {
    const goal = (id: string) => ({ id, text: id })
    const p = s().addProject({ name: 'P', goals: [goal('a'), goal('b'), goal('c')] })
    s().removeGoal(p.id, 'b')
    s().updateProject(p.id, { goals: [goal('a'), { id: 'c', text: 'c2' }] })
    s().undoDeletion()
    expect(s().projects[0].goals!.map((g) => g.text)).toEqual(['a', 'b', 'c2'])
  })

  it('remembers only the last deletion; filing an inbox item is none; private is marked', () => {
    const [a, b] = ['a', 'b'].map((x) => s().addInboxItem(x))
    s().removeInboxItem(a.id)
    s().fileInboxItem(b.id)
    expect(s().lastDeletion).toMatchObject({ kind: 'inbox', label: 'a', private: false })
    const p = s().addProject({ name: 'Privates', private: true })
    const t = s().addTask({ title: 'T', projectId: p.id, plannedDate: addDaysISO(todayISO(), 1) })
    s().deleteTask(t.id)
    expect(s().lastDeletion).toMatchObject({ kind: 'task', label: 'T', private: true })
    s().clearAll()
    expect(s().lastDeletion).toBeNull()
  })
})
