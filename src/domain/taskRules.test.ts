import { describe, expect, it } from 'vitest'
import type { Task } from './types'
import { statusInProject } from './taskRules'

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
