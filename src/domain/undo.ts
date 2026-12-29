/**
 * One level of undo for deletions: what was removed, kept in memory until the next deletion.
 * Pure. Restoring adds the records again and touches nothing else, so changes made since then stay.
 */
import { isPrivate, privateProjectIds } from './visibility.ts'
import type { CalendarEvent, InboxItem, PlanBlock, Project, ProjectGoal, Task } from './types.ts'

export interface Records {
  inbox: InboxItem[]
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  blocks: PlanBlock[]
}

type Placed<T> = { index: number; record: T }

export interface Deletion {
  kind: 'inbox' | 'task' | 'project' | 'event' | 'block' | 'goal'
  /** Names it for the undo line; a block carries its project's name, or nothing for chores. */
  label: string
  private: boolean
  records: { [C in keyof Records]?: Placed<Records[C][number]>[] }
  /** Meetings that were linked to the deleted project, with the private flag they had themselves. */
  linkedEvents?: Pick<CalendarEvent, 'id' | 'private'>[]
  goal?: Placed<ProjectGoal> & { projectId: string }
}

const take = <T extends { id: string }>(items: T[], gone: (x: T) => boolean): Placed<T>[] => items.map((record, index) => ({ record, index })).filter((x) => gone(x.record))

function putBack<T extends { id: string }>(items: T[], removed: Placed<T>[] = []): T[] {
  const missing = removed.filter((r) => !items.some((x) => x.id === r.record.id))
  if (!missing.length) return items
  const out = [...items]
  for (const { index, record } of missing) out.splice(Math.min(index, out.length), 0, record)
  return out
}

/** What deleting this record (a project: with everything in it) takes away. Null when there is no such record. */
export function deletionOf(s: Records, kind: Exclude<Deletion['kind'], 'goal'>, id: string): Deletion | null {
  const project = (pid?: string | null) => (pid ? s.projects.find((p) => p.id === pid) : undefined)
  const hidden = privateProjectIds(s.projects)
  const is = (x: { id: string }) => x.id === id
  switch (kind) {
    case 'inbox': {
      const item = s.inbox.find(is)
      return item ? { kind, label: item.text.trim().split('\n')[0], private: false, records: { inbox: take(s.inbox, is) } } : null
    }
    case 'task': {
      const task = s.tasks.find(is)
      return task ? { kind, label: task.title, private: isPrivate(task, hidden), records: { tasks: take(s.tasks, is) } } : null
    }
    case 'event': {
      const event = s.events.find(is)
      return event ? { kind, label: event.title, private: isPrivate(event, hidden), records: { events: take(s.events, is) } } : null
    }
    case 'block': {
      const block = s.blocks.find(is)
      const p = project(block?.projectId)
      return block ? { kind, label: p?.name ?? '', private: !!p?.private, records: { blocks: take(s.blocks, is) } } : null
    }
    case 'project': {
      const p = s.projects.find(is)
      const mine = (x: { projectId?: string | null }) => x.projectId === id
      if (!p) return null
      return {
        kind,
        label: p.name,
        private: !!p.private,
        records: { projects: take(s.projects, is), tasks: take(s.tasks, mine), blocks: take(s.blocks, mine) },
        linkedEvents: s.events.filter(mine).map((e) => ({ id: e.id, private: e.private })),
      }
    }
  }
}

export function goalDeletion(project: Project, goalId: string): Deletion | null {
  const index = (project.goals ?? []).findIndex((g) => g.id === goalId)
  if (index < 0) return null
  const record = project.goals![index]
  return { kind: 'goal', label: record.text, private: !!project.private, records: {}, goal: { projectId: project.id, index, record } }
}

export function restoreDeletion(s: Records, d: Deletion, now = new Date().toISOString()): Records {
  let projects = putBack(s.projects, d.records.projects)
  const exists = (id?: string | null) => !id || projects.some((p) => p.id === id)
  const { goal } = d
  if (goal) {
    projects = projects.map((p) => {
      if (p.id !== goal.projectId) return p
      const goals = putBack(p.goals ?? [], [goal])
      return goals === p.goals ? p : { ...p, goals, updatedAt: now }
    })
  }
  // The project may be gone, or have another next action by now.
  const tasks = (d.records.tasks ?? []).map(({ index, record }) => {
    const projectId = exists(record.projectId) ? record.projectId : null
    const taken = record.status === 'next' && !!projectId && s.tasks.some((t) => t.id !== record.id && t.projectId === projectId && t.status === 'next')
    return { index, record: projectId === record.projectId && !taken ? record : { ...record, projectId, status: taken ? ('todo' as const) : record.status, updatedAt: now } }
  })
  const linked = new Map(d.linkedEvents?.map((e) => [e.id, e.private]))
  const projectId = d.records.projects?.[0]?.record.id
  // Deleting a private project made its meetings private (withoutProject): back in it they have their own flag again.
  const flag = (e: CalendarEvent) => (d.private && e.private ? linked.get(e.id) : e.private)
  const events = linked.size && projectId ? s.events.map((e) => (linked.has(e.id) && !e.projectId ? { ...e, projectId, private: flag(e) } : e)) : s.events
  return {
    inbox: putBack(s.inbox, d.records.inbox),
    projects,
    tasks: putBack(s.tasks, tasks),
    events: putBack(events, (d.records.events ?? []).map(({ index, record }) => ({ index, record: exists(record.projectId) ? record : { ...record, projectId: null } }))),
    blocks: putBack(s.blocks, (d.records.blocks ?? []).filter((b) => exists(b.record.projectId))),
  }
}
