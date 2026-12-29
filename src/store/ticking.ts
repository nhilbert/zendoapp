import { create } from 'zustand'
import type { Task } from '@/domain/types'
import { useStore } from './useStore'

/** How long an action that was ticked off stays where it is: time to see it, and to tap again if it was the wrong one. */
export const STAY_MS = 2000

/**
 * Ticking off takes effect at once, but lists keep showing the action in its place for a moment, struck through.
 * All go together, a moment after the last tick: no list moves under the finger while several are ticked off.
 */
export const useTicked = create<{ was: Record<string, Task> }>()(() => ({ was: {} }))
let timer: ReturnType<typeof setTimeout> | undefined

export function tick(id: string, done: boolean): void {
  const { tasks, completeTask } = useStore.getState()
  const task = tasks.find((t) => t.id === id)
  if (!task) return
  if (done && task.status !== 'done') {
    useTicked.setState((s) => ({ was: { ...s.was, [id]: task } }))
    clearTimeout(timer)
    timer = setTimeout(() => useTicked.setState({ was: {} }), STAY_MS)
  }
  completeTask(id, done)
}

/** As a list shows it: `ticked` is an action that is done already and about to leave its place. */
export type ListedTask = Task & { ticked?: true }
export const isTicked = (task: ListedTask): boolean => !!task.ticked || task.status === 'done'

/** The actions with those just ticked off still in their old place; what repeats comes back only when they have gone. */
export function withTicked(tasks: Task[], was: Record<string, Task>): ListedTask[] {
  if (!Object.keys(was).length) return tasks
  const staying = new Set(tasks.filter((t) => was[t.id] && t.status === 'done').map((t) => t.id))
  if (!staying.size) return tasks
  return tasks
    .filter((t) => !(t.spawnedFrom && staying.has(t.spawnedFrom) && t.status !== 'done'))
    .map((t) => (staying.has(t.id) ? { ...t, status: was[t.id].status, order: was[t.id].order, completedAt: undefined, ticked: true as const } : t))
}
