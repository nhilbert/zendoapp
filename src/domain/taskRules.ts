import type { ISODate, Project, ProjectColor, RegularDates, Task, TaskStatus } from './types.ts'
import { PROJECT_COLORS } from './types.ts'
import { addDaysISO, daysBetween, isPlausibleDay, nextOccurrenceFrom, todayISO } from './dates.ts'

/**
 * Task and project rules shared by the browser store and the server (MCP tools).
 * Pure: they return new arrays and keep unchanged records as the same objects.
 */

const now = () => new Date().toISOString()

export function nextColor(projects: Project[]): ProjectColor {
  const used = new Map<ProjectColor, number>()
  for (const p of projects) used.set(p.color, (used.get(p.color) ?? 0) + 1)
  return [...PROJECT_COLORS].sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0))[0]
}

/**
 * The id of the occurrence a completion creates: always the same for a task and a date, so two devices
 * that complete it before they sync create one record. Four 32-bit hashes, in the form of a UUID.
 */
function occurrenceId(originId: string, date: ISODate): string {
  const text = `${originId}@${date}`
  const hex = [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f]
    .map((seed) => {
      let h = seed
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
      h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
      return ((h ^ (h >>> 16)) >>> 0).toString(16).padStart(8, '0')
    })
    .join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** A date a series can go by; a year that was only half typed (0002) is none. */
const real = (d?: ISODate): ISODate | undefined => (d && isPlausibleDay(d) ? d : undefined)
const datesOf = (t: RegularDates): RegularDates => ({ dueDate: real(t.dueDate), plannedDate: real(t.plannedDate), plannedStart: t.plannedStart })
/** The date a series goes by: the deadline, or else the planned day. */
const baseOf = (t: RegularDates) => real(t.dueDate) ?? real(t.plannedDate)
/** The regular dates of an occurrence: the remembered ones if it was moved, or else its own. */
const regularOf = (t: Task): RegularDates => datesOf(movedOnce(t) ? t.regularDates! : t)

/** Whether this occurrence was moved just this once, away from its regular date. */
export const movedOnce = (t: Task): boolean => !!t.regularDates && !!baseOf(t.regularDates)

/** "From now on": the dates the occurrence has now set the rhythm. */
export function repeatFromHere(t: Task): Partial<Task> {
  return { regularDates: undefined, recurrenceAnchor: baseOf(t) }
}

/**
 * Keeps a recurring task's rhythm right after an edit. Changed dates apply to this occurrence only and the
 * regular ones are remembered, unless they are to count from now on (`always`); the first date a series
 * gets defines it. Another recurrence starts over from the current dates.
 */
export function withSeries(before: Task, after: Task, always = false): Task {
  if (!after.recurrence || after.recurrence !== before.recurrence) {
    return after.recurrenceAnchor || after.regularDates ? { ...after, recurrenceAnchor: undefined, regularDates: undefined } : after
  }
  if (always) return { ...after, ...repeatFromHere(after) }
  const same = (a: RegularDates, b: RegularDates) => a.dueDate === b.dueDate && a.plannedDate === b.plannedDate
  if (same(before, after)) return after
  const regular = regularOf(before)
  if (!baseOf(regular)) return { ...after, ...repeatFromHere(after) }
  return { ...after, regularDates: same(regular, after) ? undefined : regular }
}

/** Whether an occurrence that came from this task, directly or through others, is open. */
function hasOpenFollowUp(tasks: Task[], id: string): boolean {
  const seen = new Set([id])
  for (const from of seen) {
    for (const t of tasks) {
      if (t.spawnedFrom !== from || seen.has(t.id)) continue
      if (t.status !== 'done') return true
      seen.add(t.id)
    }
  }
  return false
}

/** Mark a task done; a recurring task spawns its next occurrence (dates shifted, kept in the future). */
export function completeWithRecurrence(tasks: Task[], target: Task): Task[] {
  const stamp = now()
  let result = tasks.map((t) =>
    t.id === target.id ? { ...t, status: 'done' as TaskStatus, statusBeforeDone: t.status === 'done' ? t.statusBeforeDone : t.status, completedAt: stamp, updatedAt: stamp } : t,
  )
  // completed before and reopened: a follow-up that is still open stays the next one
  if (target.recurrence && target.status !== 'done' && !hasOpenFollowUp(tasks, target.id)) {
    const today = todayISO()
    const regular = regularOf(target)
    const slot = baseOf(regular) ?? today
    const anchor = real(target.recurrenceAnchor) ?? slot
    // beyond its regular date, the date it was moved to, and today
    const next = nextOccurrenceFrom(anchor, target.recurrence, [slot, baseOf(target) ?? slot, today].sort().at(-1)!)
    const id = occurrenceId(target.id, next)
    // the same occurrence is there already, done
    if (result.some((t) => t.id === id)) return result
    const shift = daysBetween(slot, next)
    const clone: Task = {
      ...target,
      id,
      status: target.status,
      notes: [],
      order: Date.now(),
      createdAt: stamp,
      updatedAt: stamp,
      completedAt: undefined,
      statusBeforeDone: undefined,
      recurrenceAnchor: anchor,
      regularDates: undefined,
      spawnedFrom: target.id,
      dueDate: regular.dueDate ? addDaysISO(regular.dueDate, shift) : undefined,
      // a series without any date gets its rhythm as a planned day, so it does not come back at once
      plannedDate: regular.plannedDate ? addDaysISO(regular.plannedDate, shift) : regular.dueDate ? undefined : next,
      plannedStart: regular.plannedDate ? regular.plannedStart : undefined,
    }
    result = [...(clone.status === 'next' ? withSingleNext(result, clone.id, clone.projectId) : result), clone]
  }
  return result
}

/** A spawned occurrence nobody has edited since (no notes, never updated): undoing the completion may drop it. */
const untouched = (t: Task) => t.updatedAt === t.createdAt && !t.notes?.length

/** Undo a completion: drop the untouched occurrence it spawned (an edited one stays) and restore the previous status. */
export function uncomplete(tasks: Task[], target: Task, status?: TaskStatus): Task[] {
  const restored = status ?? target.statusBeforeDone ?? 'todo'
  let result = tasks
    .filter((t) => !(t.spawnedFrom === target.id && t.status !== 'done' && untouched(t)))
    .map((t) => (t.id === target.id ? { ...t, status: restored, completedAt: undefined, statusBeforeDone: undefined, updatedAt: now() } : t))
  if (restored === 'next') result = withSingleNext(result, target.id, target.projectId)
  return result
}

/**
 * The status a task gets when it moves to another project: assigning is filing, not promoting, so a
 * project that has an open next action keeps it and the task becomes a to-do. Otherwise unchanged.
 */
export function statusInProject(tasks: Task[], task: Task, projectId: string | null): TaskStatus {
  if (task.status !== 'next' || !projectId || projectId === task.projectId) return task.status
  return tasks.some((t) => t.id !== task.id && t.projectId === projectId && t.status === 'next') ? 'todo' : task.status
}

/**
 * Enforce: at most one task with status "next" per project. The one that gives way was not edited by
 * anyone, so its time stamp stays (see `untouched`).
 */
export function withSingleNext(tasks: Task[], promotedId: string, projectId: string | null): Task[] {
  if (projectId === null) return tasks
  return tasks.map((t) =>
    t.id !== promotedId && t.projectId === projectId && t.status === 'next'
      ? { ...t, status: 'todo' as TaskStatus }
      : t,
  )
}
