import type { CalendarEvent, PlanBlock, Project, Task } from './types.ts'
import { type CapacityEvent, compareProjects, isWorkable } from './selectors.ts'

/**
 * What "hide private" leaves of the data. One rule for the app, the agent's tools (server/ops.ts), the
 * TRMNL display and the AI prompts: a task, meeting or block is private if it is flagged itself or if its
 * project is. Tasks, projects and blocks disappear; meetings stay, because their time is taken, but masked.
 */
export type VisibleEvent = CapacityEvent & { masked?: boolean }

export function privateProjectIds(projects: Project[]): Set<string> {
  return new Set(projects.filter((p) => p.private).map((p) => p.id))
}

/** A task whose project does not exist here (deleted elsewhere, not repaired yet) is a chore, rather than nowhere to be found. */
export function asChores(tasks: Task[], projects: Project[]): Task[] {
  const known = new Set(projects.map((p) => p.id))
  return tasks.map((t) => (t.projectId && !known.has(t.projectId) ? { ...t, projectId: null } : t))
}

/** Flagged itself, or part of a private project. */
export function isPrivate(item: Pick<Task | CalendarEvent, 'private' | 'projectId'>, privateProjects: ReadonlySet<string>): boolean {
  return !!item.private || (!!item.projectId && privateProjects.has(item.projectId))
}

/** What is left of a deleted project. It was private through a private project, so from now on it is by itself. */
export const withoutProject = <T extends { id: string }>(item: T, privateProject: boolean): T => ({ ...item, projectId: null, ...(privateProject && { private: true }) })

/**
 * A private meeting as others may see it. Built from the fields that stay (when it is, whether it blocks
 * time), so a field added to CalendarEvent later is hidden until it is listed here. What the meeting costs
 * the day depends on its kind and project; that is kept in `cost`, which only the capacity rules read.
 */
export function maskEvent(e: CapacityEvent, title: string): VisibleEvent {
  return {
    id: e.id,
    title,
    date: e.date,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    availability: e.availability,
    source: e.source,
    kind: 'other',
    projectId: null,
    private: true,
    masked: true,
    cost: e.cost ?? { kind: e.kind, projectId: e.projectId ?? null },
  }
}

export interface PrivacyData {
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  blocks: PlanBlock[]
}

/** The data to show; unchanged while nothing is hidden. Archived projects are the caller's business. */
export function visibleData(data: PrivacyData, opts: { hidePrivate: boolean; maskTitle: string }): Omit<PrivacyData, 'events'> & { events: VisibleEvent[] } {
  if (!opts.hidePrivate) return data
  const ids = privateProjectIds(data.projects)
  return {
    projects: data.projects.filter((p) => !p.private),
    tasks: data.tasks.filter((t) => !isPrivate(t, ids)),
    events: data.events.map((e) => (isPrivate(e, ids) ? maskEvent(e, opts.maskTitle) : e)),
    blocks: data.blocks.filter((b) => !b.projectId || !ids.has(b.projectId)),
  }
}

/** The same for a single list: the app's pages read one collection at a time. */
export const visibleTasks = (tasks: Task[], projects: Project[], hidePrivate: boolean): Task[] => visibleData({ projects, tasks, events: [], blocks: [] }, { hidePrivate, maskTitle: '' }).tasks
export const visibleEvents = (events: CalendarEvent[], projects: Project[], hidePrivate: boolean, maskTitle: string): VisibleEvent[] => visibleData({ projects, tasks: [], events, blocks: [] }, { hidePrivate, maskTitle }).events

/**
 * Projects a picker offers: active and planned ones that are visible, plus the one set already. That one
 * is `masked` while hiding if it is private: the picker shows it without its name.
 */
export function pickableProjects(projects: Project[], current: string | null | undefined, hidePrivate: boolean): { project: Project; masked: boolean }[] {
  return projects
    .filter((p) => p.id === current || (isWorkable(p) && !(hidePrivate && p.private)))
    .sort(compareProjects)
    .map((project) => ({ project, masked: hidePrivate && !!project.private }))
}
